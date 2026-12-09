// glTF の読み込みの問題を Viewer.addEventListenerForLog と load() の失敗で受け取る操作のテスト
//
// 実ローダ (gltf/Context) で壊れた glTF を読み、load() の失敗の理由コードと、同じ問題の通知
// (code・feature・url・target・level) を確かめる。jest は gltf/Primitive.js をスタブに差し替えるので、
// 素材はメッシュを持たない glTF にし、accessor と buffer はアニメーションから参照させる。
import { createGLStub, StubTexture, StubRenderbuffer, StubFramebuffer } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub } from "./mocks/glenv-stub.js";

global.WebGLTexture      = StubTexture;
global.WebGLRenderbuffer = StubRenderbuffer;
global.WebGLFramebuffer  = StubFramebuffer;

import Scene from "../dist/es/Scene";
import Resource, { URLResource } from "../dist/es/Resource";
import ModelAsset from "../dist/es/ModelAsset";
import Context from "../dist/es/gltf/Context";
import ModelContainer from "../dist/es/ModelContainer";
import { createGltfLogger } from "../dist/es/GltfBody";
import { MaprayError } from "../dist/es/MaprayError";
import { withLogger } from "./helpers/logs";


// --- ヘルパー ---------------------------------------------------------

function createScene()
{
    const stub = createGLStub();
    const viewer = withLogger( {
        camera: { canvas_size: { width: 4, height: 4 } },
        frame_number: 1,
        getElevation: () => 0,
        getVisibility: () => true,
    } );
    const scene = new Scene( viewer, createGLEnvStub( stub ) );
    const received = [];
    scene.viewer.addEventListenerForLog( info => { received.push( info ); } );
    return { scene, received };
}


/** 本体は body を返し、外部リソースは resources にあるものだけを返す (無ければ 404 相当で失敗する) URL のリソース */
class MemoryURLResource extends URLResource {
    constructor( url, body, resources = {} ) { super( url ); this._body = body; this._resources = resources; }
    async load() { return this._body; }
    async _loadSubResource( url ) {
        if ( !( url in this._resources ) ) throw new Error( "404 Not Found" );
        return this._resources[url];
    }
}


const MODEL_URL = "https://example.com/models/car.gltf";

const summary = received => received.map( info => [ info.code, info.feature, info.target, info.level ] );


/** 12 バイトヘッダ + JSON チャンク + BIN チャンクの glb を組み立てる */
function buildGlb( json, binary )
{
    const json_bytes = new TextEncoder().encode( JSON.stringify( json ) );
    const json_len = ( json_bytes.length + 3 ) & ~3;
    const bin_len = ( binary.byteLength + 3 ) & ~3;
    const total = 12 + 8 + json_len + 8 + bin_len;

    const buffer = new ArrayBuffer( total );
    const view = new DataView( buffer );
    const bytes = new Uint8Array( buffer );
    view.setUint32( 0, 0x46546C67, true );  // "glTF"
    view.setUint32( 4, 2, true );
    view.setUint32( 8, total, true );
    view.setUint32( 12, json_len, true );
    view.setUint32( 16, 0x4E4F534A, true );  // "JSON"
    bytes.fill( 0x20, 20 + json_bytes.length, 20 + json_len );
    bytes.set( json_bytes, 20 );
    const bin_offset = 20 + json_len;
    view.setUint32( bin_offset, bin_len, true );
    view.setUint32( bin_offset + 4, 0x004E4942, true );  // "BIN\0"
    bytes.set( new Uint8Array( binary.buffer, binary.byteOffset, binary.byteLength ), bin_offset + 8 );
    return buffer;
}


/** ノード 1 つと、そのノードの translation を動かすアニメーション 1 つの glTF (buffer は呼び出し側が渡す) */
function animatedGltf( { buffer, input_count = 2, extra = {} } )
{
    return {
        asset: { version: "2.0" },
        scene: 0,
        scenes: [ { nodes: [ 0 ] } ],
        nodes: [ {} ],
        buffers: [ buffer ],
        bufferViews: [ { buffer: 0, byteOffset: 0, byteLength: 8 }, { buffer: 0, byteOffset: 8, byteLength: 24 } ],
        accessors: [
            { bufferView: 0, componentType: 5126, count: input_count, type: "SCALAR" },
            { bufferView: 1, componentType: 5126, count: 2, type: "VEC3" },
        ],
        animations: [ { channels: [ { sampler: 0, target: { node: 0, path: "translation" } } ],
                        samplers: [ { input: 0, output: 1 } ] } ],
        ...extra,
    };
}


const ANIMATION_BYTES = new Float32Array( [ 0, 1,  0, 0, 0,  1, 0, 0 ] );


async function loadFailure( asset )
{
    return asset.load().then( () => { throw new Error( "load() must fail" ); }, error => error );
}


// --- 読み込みの失敗 -----------------------------------------------------

test( "an accessor beyond its bufferView fails the load with parse_error, and the same problem is reported", async () => {
    const { scene, received } = createScene();
    const glb = buildGlb( animatedGltf( { buffer: { byteLength: 32 }, input_count: 5 } ), ANIMATION_BYTES );
    const asset = new ModelAsset( scene, new MemoryURLResource( "https://example.com/models/car.glb", glb ) );

    const error = await loadFailure( asset );
    expect( error ).toMatchObject( { name: "Error", code: "parse_error", url: "https://example.com/models/car.glb", target: asset, level: "error" } );
    expect( error.message ).toMatch( /accessor 0 .* exceeds bufferView 0/ );
    expect( summary( received ) ).toEqual( [ [ "parse_error", undefined, asset, "error" ] ] );
    expect( received[0] ).toMatchObject( { url: "https://example.com/models/car.glb", message: error.message } );
} );


test( "an accessor error in a glTF with an external buffer fails the load with parse_error, and the same problem is reported", async () => {
    const { scene, received } = createScene();
    const json = animatedGltf( { buffer: { byteLength: 32, uri: "anim.bin" }, input_count: 5 } );
    const asset = new ModelAsset( scene, new MemoryURLResource( MODEL_URL, json, { "anim.bin": ANIMATION_BYTES.buffer.slice( 0 ) } ) );

    const error = await loadFailure( asset );
    expect( error ).toMatchObject( { code: "parse_error", url: MODEL_URL, target: asset, level: "error" } );
    expect( error.message ).toMatch( /accessor 0 .* exceeds bufferView 0/ );
    expect( summary( received ) ).toEqual( [ [ "parse_error", undefined, asset, "error" ] ] );
} );


test( "a missing external buffer fails the load with fetch_error and the url of the buffer", async () => {
    const { scene, received } = createScene();
    const json = animatedGltf( { buffer: { byteLength: 32, uri: "anim.bin" } } );
    const asset = new ModelAsset( scene, new MemoryURLResource( MODEL_URL, json ) );

    const error = await loadFailure( asset );
    expect( error ).toMatchObject( { code: "fetch_error", message: "404 Not Found", url: "https://example.com/models/anim.bin", level: "error" } );
    expect( summary( received ) ).toEqual( [ [ "fetch_error", undefined, asset, "error" ] ] );
    expect( received[0].url ).toBe( "https://example.com/models/anim.bin" );
} );


test( "the same glTF with the external buffer present loads without reports", async () => {
    const { scene, received } = createScene();
    const json = animatedGltf( { buffer: { byteLength: 32, uri: "anim.bin" } } );
    const asset = new ModelAsset( scene, new MemoryURLResource( MODEL_URL, json, { "anim.bin": ANIMATION_BYTES.buffer.slice( 0 ) } ) );

    await asset.load();
    expect( asset.animation_names ).toEqual( [ "0" ] );
    expect( asset.getAnimationDuration( "0" ) ).toBe( 1 );
    expect( received ).toEqual( [] );
} );


test( "a missing external image is rejected with fetch_error and the uri as written", async () => {
    const base_resource = new MemoryURLResource( MODEL_URL, {} );
    const ctx = new Context( { asset: { version: "2.0" } }, { base_resource, image_type: Resource.Type.BINARY } );

    await expect( ctx.loadImage( "textures/missing.png", "image/png" ) ).rejects.toMatchObject( {
        name: "Error", code: "fetch_error", message: "404 Not Found", url: "textures/missing.png",
    } );
} );


test( "an unsupported required extension fails the load with unsupported_extension and the extension name", async () => {
    const { scene, received } = createScene();
    const json = { asset: { version: "2.0" }, scenes: [ { nodes: [] } ], extensionsUsed: [ "KHR_unknown" ], extensionsRequired: [ "KHR_unknown" ] };
    const asset = new ModelAsset( scene, new MemoryURLResource( MODEL_URL, json ) );

    const error = await loadFailure( asset );
    expect( error ).toMatchObject( { code: "unsupported_extension", feature: "KHR_unknown", target: asset, level: "error" } );
    expect( summary( received ) ).toEqual( [ [ "unsupported_extension", "KHR_unknown", asset, "error" ] ] );
} );


test( "KHR_mesh_quantization as a required extension loads instead of failing with unsupported_extension", async () => {
    const { scene, received } = createScene();
    const json = { asset: { version: "2.0" }, scenes: [ { nodes: [] } ], extensionsUsed: [ "KHR_mesh_quantization" ], extensionsRequired: [ "KHR_mesh_quantization" ] };
    const asset = new ModelAsset( scene, new MemoryURLResource( MODEL_URL, json ) );

    await asset.load();
    expect( received ).toEqual( [] );
} );


test( "a broken glb header fails the load with parse_error", async () => {
    const header = new ArrayBuffer( 12 );
    new DataView( header ).setUint32( 0, 0x46546C67, true );  // "glTF"
    new DataView( header ).setUint32( 4, 1, true );           // version 1
    new DataView( header ).setUint32( 8, 12, true );

    const { scene, received } = createScene();
    const asset = new ModelAsset( scene, new MemoryURLResource( "https://example.com/models/car.glb", header ) );
    const error = await loadFailure( asset );
    expect( error ).toMatchObject( { code: "parse_error", level: "error" } );
    expect( summary( received ) ).toEqual( [ [ "parse_error", undefined, asset, "error" ] ] );
} );


test( "an empty glb body fails the load with parse_error", async () => {
    const { scene, received } = createScene();
    const asset = new ModelAsset( scene, new MemoryURLResource( "https://example.com/models/car.glb", new ArrayBuffer( 0 ) ) );
    const error = await loadFailure( asset );
    expect( error ).toMatchObject( { code: "parse_error", level: "error" } );
    expect( summary( received ) ).toEqual( [ [ "parse_error", undefined, asset, "error" ] ] );
} );


// --- 読み込みを続けられる問題 -------------------------------------------------

test( "optional extensions the loader does not implement are reported once each and the model still loads", async () => {
    const { scene, received } = createScene();
    const json = { asset: { version: "2.0" }, scene: 0, scenes: [ { nodes: [ 0 ] } ], nodes: [ {} ],
                   extensionsUsed: [ "KHR_materials_subsurface", "KHR_materials_pbrSpecularGlossiness", "KHR_materials_unlit" ] };
    const asset = new ModelAsset( scene, new MemoryURLResource( MODEL_URL, json ) );

    await asset.load();
    expect( asset.createInstance().children ).toHaveLength( 1 );
    expect( summary( received ) ).toEqual( [
        [ "unsupported_feature", "KHR_materials_subsurface", asset, "warning" ],
        [ "unsupported_feature", "KHR_materials_pbrSpecularGlossiness", asset, "warning" ],
    ] );
    expect( received[0].url ).toBe( MODEL_URL + "#/extensionsUsed/0" );
} );


test( "a default scene index out of range uses scenes[0] and is reported", async () => {
    const { scene, received } = createScene();
    const json = { asset: { version: "2.0" }, scene: 3, scenes: [ { nodes: [ 0 ] } ], nodes: [ { name: "only" } ] };
    const asset = new ModelAsset( scene, new MemoryURLResource( MODEL_URL, json ) );

    await asset.load();
    expect( asset.getNode( asset.createInstance(), "only" ) ).not.toBeNull();
    expect( summary( received ) ).toEqual( [ [ "invalid_value", "default scene", asset, "warning" ] ] );
} );


test( "extensions that scene file models and ModelEntity read but do not apply are reported for the scene", () => {
    const { scene, received } = createScene();
    new ModelContainer( scene, { scenes: [], default_scene_index: -1,
                                 gjson: { extensionsUsed: [ "KHR_lights_punctual", "KHR_materials_unlit", "EXT_mesh_gpu_instancing" ] } } );
    expect( summary( received ) ).toEqual( [
        [ "unsupported_feature", "EXT_mesh_gpu_instancing", undefined, "warning" ],
        [ "unsupported_feature", "KHR_lights_punctual", undefined, "warning" ],
    ] );
} );


test( "without log the loader reads past the same problems silently", async () => {
    const warn = jest.spyOn( console, "warn" ).mockImplementation( () => {} );
    try {
        const json = { asset: { version: "2.0" }, scenes: [ { nodes: [] } ], extensionsUsed: [ "KHR_materials_subsurface" ] };
        await new Context( json, {} ).load();
        expect( warn ).not.toHaveBeenCalled();
    }
    finally {
        warn.mockRestore();
    }
} );


test( "problems in elements of one model are located by a JSON pointer on the model url and delivered every time", () => {
    const { scene, received } = createScene();
    const resource = new MemoryURLResource( MODEL_URL, {} );
    const report = createGltfLogger( scene, resource, undefined, () => false );

    for ( const index of [ 1, 3, 1 ] ) {
        report( new MaprayError( "parse_error", "images[" + index + "] could not be read", { feature: "KHR_texture_basisu", url: "#/images/" + index } ) );
    }

    expect( received.map( info => info.url ) ).toEqual( [ MODEL_URL + "#/images/1", MODEL_URL + "#/images/3", MODEL_URL + "#/images/1" ] );
    expect( received[0] ).toMatchObject( { level: "warning", source: "gltf" } );
} );


test( "a JSON pointer is joined to a relative model url", () => {
    const { scene, received } = createScene();
    // URL() は相対の base では作れないので、断片はモデルの URL に繋ぐ
    const resource = new MemoryURLResource( "/data/bad-ref.gltf", {} );
    const report = createGltfLogger( scene, resource, undefined, () => false );

    report( new MaprayError( "missing_reference", "a glTF primitive refers to material 5, which does not exist",
                             { feature: "material", url: "#/materials/5" } ) );

    expect( received.map( info => info.url ) ).toEqual( [ "/data/bad-ref.gltf#/materials/5" ] );
} );


test( "a JSON pointer replaces the fragment of a relative model url", () => {
    const { scene, received } = createScene();
    const resource = new MemoryURLResource( "/data/bad-ref.gltf#/scenes/0", {} );
    const report = createGltfLogger( scene, resource, undefined, () => false );

    report( new MaprayError( "missing_reference", "a glTF primitive refers to material 5, which does not exist",
                             { feature: "material", url: "#/materials/5" } ) );

    expect( received.map( info => info.url ) ).toEqual( [ "/data/bad-ref.gltf#/materials/5" ] );
} );


test( "a relative uri written in a glTF is left as written when the model url is relative", () => {
    const { scene, received } = createScene();
    // URL() が作れないので繋ぎ先が決まらない。JSON ポインタと違い、書かれたままにする
    const resource = new MemoryURLResource( "/data/bad-ref.gltf", {} );
    const report = createGltfLogger( scene, resource, undefined, () => false );

    report( new MaprayError( "fetch_error", "the image could not be read", { feature: "image", url: "textures/body.png" } ) );

    expect( received.map( info => info.url ) ).toEqual( [ "textures/body.png" ] );
} );
