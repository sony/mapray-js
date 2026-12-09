// ModelAsset のユニットテスト。
//
// gltf.Content 相当の最小オブジェクト (resource_cache_tests と同じ流儀) を
// Tool.load 境界のスタブから返し、インスタンス間の Mesh / PbrMaterial 共有・
// 名前辞書・アニメーション接続を検証する。アニメーションの期待値
// (線形補間・slerp) はテスト内で独立に計算する。
import { createGLStub, StubTexture, StubRenderbuffer, StubFramebuffer } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub } from "./mocks/glenv-stub.js";

global.WebGLTexture      = StubTexture;
global.WebGLRenderbuffer = StubRenderbuffer;
global.WebGLFramebuffer  = StubFramebuffer;

// gltf の解析は境界 (Tool.load) でスタブし、リソースの JSON を
// gltf.Content 相当としてそのまま返す (jest は gltf/Primitive.js を
// moduleNameMapper で別スタブに差し替えるため、実ローダは jest では動かない。
// 実ローダ経由の読み込みは browser-test で検証する)
jest.mock( "../dist/es/gltf/Tool.js", () => ( {
    __esModule: true,
    default: { load: jest.fn( async ( body ) => body ) },
} ) );

import GltfTool from "../dist/es/gltf/Tool";
import GeoMath from "../dist/es/GeoMath";
import Scene from "../dist/es/Scene";
import Resource, { URLResource } from "../dist/es/Resource";
import HTTP from "../dist/es/HTTP";
import { loadGltfBody } from "../dist/es/GltfBody";
import ModelAsset from "../dist/es/ModelAsset";
import Node from "../dist/es/Node";
import MeshNode from "../dist/es/MeshNode";
import Mesh from "../dist/es/Mesh";
import SkinnedMeshNode from "../dist/es/SkinnedMeshNode";
import InstancedMeshNode from "../dist/es/InstancedMeshNode";
import PbrMaterial from "../dist/es/PbrMaterial";
import PointLight from "../dist/es/PointLight";
import SpotLight from "../dist/es/SpotLight";
import DirectionalLight from "../dist/es/DirectionalLight";
import CameraNode from "../dist/es/CameraNode";
import Updater from "../dist/es/animation/Updater";
import Time from "../dist/es/animation/Time";
import { MaprayError } from "../dist/es/MaprayError";
import GLEnv from "../dist/es/GLEnv";
import Device from "../dist/es/gpu/Device";
import { withLogger } from "./helpers/logs";


// --- ヘルパー ---------------------------------------------------------

function createScene()
{
    const stub = createGLStub();
    const viewer = withLogger( {
        // updateNodeFrame は主カメラの姿勢と視体積 (と影のカスケード) から判定のビューを作る
        camera: {
            canvas_size: { width: 4, height: 4 },
            getFocalLength: () => 4,
            view_to_gocs: GeoMath.setIdentity( GeoMath.createMatrix() ),
            volume_planes: [],
            createRenderInfo() { return { volume_planes: this.volume_planes }; },
        },
        computeShadowCascadeViewProjs: () => false,
        frame_number: 1,
        getElevation: () => 0,
        getVisibility: () => true,
    } );
    const scene = new Scene( viewer, createGLEnvStub( stub ) );
    return { scene, viewer, stub };
}


/** メモリ上のオブジェクトをそのまま返すリソース */
class JsonResource extends Resource {
    constructor( json ) { super(); this._json = json; }
    async load() { return this._json; }
}


/** URL を持たず、load に要求された Resource.Type を記録する Resource */
class SpyResource extends Resource {
    constructor( bodies ) { super(); this._bodies = bodies; this.types = []; }
    async load( options = {} ) {
        this.types.push( options.type );
        const body = this._bodies[options.type];
        if ( body instanceof Error ) throw body;
        return body;
    }
}


/** load に要求された Resource.Type を記録する URLResource */
class SpyURLResource extends URLResource {
    constructor( url, bodies ) { super( url ); this._bodies = bodies; this.types = []; }
    async load( options = {} ) {
        this.types.push( options.type );
        const body = this._bodies[options.type];
        if ( body instanceof Error ) throw body;
        return body;
    }
}


/** load が cancel() まで終わらず、cancel() で fetch と同じ AbortError で失敗する URLResource */
class AbortableURLResource extends URLResource {
    constructor( url ) { super( url ); this.types = []; this._rejects = []; }
    load( options = {} ) {
        this.types.push( options.type );
        return new Promise( ( _resolve, reject ) => { this._rejects.push( reject ); } );
    }
    cancel() {
        const error = new Error( "The operation was aborted." );
        error.name = "AbortError";
        for ( const reject of this._rejects ) reject( error );
    }
}


/** 12 バイトヘッダ + JSON チャンク + BIN チャンクの最小 glb を組み立てる */
function buildGlb( json, binary = new Uint8Array( [1, 2, 3, 4] ) )
{
    const json_bytes = new TextEncoder().encode( JSON.stringify( json ) );
    const json_len = ( json_bytes.length + 3 ) & ~3;
    const bin_len = ( binary.length + 3 ) & ~3;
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
    bytes.set( binary, bin_offset + 8 );

    return buffer;
}


/** gltf.Accessor 相当 (型配列の内容をそのまま参照する) */
function accessor( typed_array, type, num_components, component_type = 5126 )
{
    return {
        normalized: false,
        byteOffset: 0,
        componentType: component_type,
        type,
        count: typed_array.length / num_components,
        min: null,
        max: null,
        bufferView: {
            byteOffset: 0,
            byteStride: 0,
            buffer: { binary: typed_array.buffer },
        },
    };
}


/** gltf.Node 相当 */
function fakeNode( index, name, fields = {} )
{
    return {
        index,
        commonData: { getName: () => name },
        children: [],
        matrix: null,
        translation: null,
        rotation: null,
        scale: null,
        mesh: null,
        skin: -1,
        light: -1,
        camera: -1,
        instancing: null,
        visible: true,
        ...fields,
    };
}


/** POSITION だけの gltf.Mesh 相当 (mesh_index は共有キー) */
function fakeMesh( mesh_index, material, extra_attributes = {} )
{
    const positions = new Float32Array( [ 0, 0, 0,  1, 0, 0,  0, 0, 4 ] );
    return {
        index: mesh_index,
        primitives: [ {
            mode: 4,
            attributes: {
                POSITION: accessor( positions, "VEC3", 3 ),
                ...extra_attributes,
            },
            indices: null,
            material,
            variant_materials: new Map(),
            targets: [],
        } ],
    };
}


/** gltf.Material 相当 (createPbrMaterialFromGltf が読む分だけ) */
function fakeGltfMaterial( index )
{
    return {
        index,
        pbrMetallicRoughness: {
            baseColorFactor: [1, 0, 0, 1],
            metallicFactor: 1.0,
            roughnessFactor: 0.5,
            baseColorTexture: null,
            metallicRoughnessTexture: null,
        },
        emissiveFactor: [0, 0, 0],
        alphaMode: "OPAQUE",
        alphaCutoff: 0.5,
        doubleSided: false,
        normalTexture: null,
        occlusionTexture: null,
        emissiveTexture: null,
        commonData: { getExtensions: () => null },
        emissiveStrength: 1.0,
        ior: 1.5,
        specularFactor: 1.0,
        specularColorFactor: [1, 1, 1],
        specularTexture: null,
        specularColorTexture: null,
        diffuseRoughnessFactor: 0.0,
        diffuseRoughnessTexture: null,
        clearcoatFactor: 0.0,
        sheenColorFactor: [0, 0, 0],
        iridescenceFactor: 0.0,
        anisotropyStrength: 0.0,
        anisotropyRotation: 0.0,
        anisotropyTexture: null,
        transmissionFactor: 0.0,
        transmissionTexture: null,
        thicknessFactor: 0.0,
        thicknessTexture: null,
        attenuationDistance: Infinity,
        attenuationColor: [1.0, 1.0, 1.0],
        dispersion: 0.0,
    };
}


/**
 * アニメーション付き 2 ノード階層の gltf.Content 相当
 *
 * base (mesh) -> arm / arm (同名 2 個)。クリップ "spin" が最初の arm の
 * translation ([0,0,0] -> [10,0,0] -> [10,10,0]) と rotation (Z 軸 0 -> 90 ->
 * 180 度) を時刻 0 / 1 / 2 で駆動する。
 */
function buildAnimContent()
{
    const times = new Float32Array( [ 0, 1, 2 ] );
    const translations = new Float32Array( [ 0, 0, 0,  10, 0, 0,  10, 10, 0 ] );
    const rotations = new Float32Array( [
        0, 0, 0, 1,
        0, 0, Math.SQRT1_2, Math.SQRT1_2,
        0, 0, 1, 0,
    ] );

    const arm  = fakeNode( 1, "arm", { translation: [0, 0, 5] } );
    const arm2 = fakeNode( 2, "arm", { translation: [100, 0, 0] } );
    const base = fakeNode( 0, "base", {
        translation: [1, 2, 3],
        mesh: fakeMesh( 0, fakeGltfMaterial( 0 ) ),
        children: [arm, arm2],
    } );

    return {
        scenes: [ { root_nodes: [base] } ],
        default_scene_index: 0,
        animations: [ {
            name: "spin",
            channels: [
                { target: 1, transform: "translation", interpolation: "LINEAR", pointer: null,
                  time: accessor( times, "SCALAR", 1 ), value_data: accessor( translations, "VEC3", 3 ) },
                { target: 1, transform: "rotation", interpolation: "LINEAR", pointer: null,
                  time: accessor( times, "SCALAR", 1 ), value_data: accessor( rotations, "VEC4", 4 ) },
            ],
        } ],
        skins: [],
        lights: [],
        material_variants: [],
    };
}


/** 2 ジョイントの最小 skin の gltf.Content 相当 */
function buildSkinContent()
{
    const weights = new Float32Array( [ 1, 0, 0, 0,  1, 0, 0, 0,  0, 1, 0, 0 ] );
    const joints  = new Uint8Array( [ 0, 0, 0, 0,  0, 0, 0, 0,  1, 0, 0, 0 ] );
    const ibm = new Float32Array( 32 );
    ibm[0] = ibm[5] = ibm[10] = ibm[15] = 1;
    ibm[16] = ibm[21] = ibm[26] = ibm[31] = 1;
    ibm[30] = -4;  // joint1 の inverse bind = translate(0, 0, -4)

    const j1 = fakeNode( 2, "j1", { translation: [0, 0, 4] } );
    const j0 = fakeNode( 1, "j0", { children: [j1] } );
    const skinned = fakeNode( 0, "skinned", {
        mesh: fakeMesh( 0, null, {
            JOINTS_0:  accessor( joints, "VEC4", 4, 5121 ),
            WEIGHTS_0: accessor( weights, "VEC4", 4 ),
        } ),
        skin: 0,
    } );

    return {
        scenes: [ { root_nodes: [skinned, j0] } ],
        default_scene_index: 0,
        animations: [],
        skins: [ { inverse_bind_matrices: accessor( ibm, "MAT4", 16 ), joints: [1, 2] } ],
        lights: [],
        material_variants: [],
    };
}


/** Viewer.addEventListenerForLog に届いた通知を集める */
function listenErrors( scene )
{
    const received = [];
    scene.viewer.addEventListenerForLog( info => { received.push( info ); } );
    return received;
}


const summary = received => received.map( info => [ info.code, info.feature, info.target, info.level ] );


async function loadAsset( scene, content )
{
    const asset = new ModelAsset( scene, new JsonResource( content ) );
    await asset.load();
    return asset;
}


/** 部分木から MeshNode (派生を含む) を集める */
function collectMeshNodes( node, out = [] )
{
    if ( node instanceof MeshNode ) out.push( node );
    for ( const child of node.children ) collectMeshNodes( child, out );
    return out;
}


// --- 読み込みとインスタンス生成 ------------------------------------------

test( "instances share Mesh and PbrMaterial but not nodes", async () => {
    const { scene } = createScene();
    const asset = await loadAsset( scene, buildAnimContent() );

    const a = asset.createInstance();
    const b = asset.createInstance();
    expect( a ).not.toBe( b );

    const a_meshes = collectMeshNodes( a );
    const b_meshes = collectMeshNodes( b );
    expect( a_meshes.length ).toBe( 1 );
    expect( b_meshes.length ).toBe( 1 );

    // GPU 資源とマテリアル値はアセット内共有、ノードは別インスタンス
    expect( a_meshes[0] ).not.toBe( b_meshes[0] );
    expect( a_meshes[0].mesh ).toBe( b_meshes[0].mesh );
    expect( a_meshes[0].material ).toBe( b_meshes[0].material );

    // マテリアル値は glTF から構築される
    expect( Array.from( a_meshes[0].material.base_color ) ).toEqual( [1, 0, 0, 1] );
    expect( a_meshes[0].material.roughness ).toBe( 0.5 );
} );


test( "instance nodes keep glTF names and TRS", async () => {
    const { scene } = createScene();
    const asset = await loadAsset( scene, buildAnimContent() );
    const instance = asset.createInstance();

    const base = asset.getNode( instance, "base" );
    expect( base ).not.toBeNull();
    expect( base.name ).toBe( "base" );
    expect( Array.from( base.getLocalPosition( GeoMath.createVector3() ) ) ).toEqual( [1, 2, 3] );

    // 同名ノードは glTF ノード階層で最初のもの
    const arm = asset.getNode( instance, "arm" );
    expect( Array.from( arm.getLocalPosition( GeoMath.createVector3() ) ) ).toEqual( [0, 0, 5] );

    expect( asset.getNode( instance, "no-such-node" ) ).toBeNull();
} );


test( "createInstance before load and foreign instances are rejected", async () => {
    const { scene } = createScene();

    const unloaded = new ModelAsset( scene, new JsonResource( buildAnimContent() ) );
    expect( () => unloaded.createInstance() ).toThrow( "not loaded" );

    const asset = await loadAsset( scene, buildAnimContent() );
    expect( () => asset.getNode( scene.root, "base" ) ).toThrow( "not an instance" );
} );


test( "a matrix node is decomposed into TRS", async () => {
    const { scene } = createScene();
    const content = buildAnimContent();
    // 最初の arm を matrix 指定へ変更 (Z 軸 90 度回転 + 平行移動 [5, 6, 7])
    const base = content.scenes[0].root_nodes[0];
    base.children[0] = fakeNode( 1, "arm", { matrix: [
        0, 1, 0, 0,
        -1, 0, 0, 0,
        0, 0, 1, 0,
        5, 6, 7, 1,
    ] } );
    const asset = await loadAsset( scene, content );
    const instance = asset.createInstance();

    const arm = asset.getNode( instance, "arm" );
    expect( Array.from( arm.getLocalPosition( GeoMath.createVector3() ) ) ).toEqual( [5, 6, 7] );
    const quat = arm.getLocalQuaternion( GeoMath.createVector4() );
    expect( quat[2] ).toBeCloseTo( Math.SQRT1_2, 12 );
    expect( quat[3] ).toBeCloseTo( Math.SQRT1_2, 12 );
} );


test( "a glTF without scenes or nodes loads as an empty model", async () => {
    const { scene } = createScene();
    const received = listenErrors( scene );
    const asset = await loadAsset( scene, {
        scenes: [], default_scene_index: -1, animations: [], skins: [], lights: [], material_variants: [],
    } );

    const instance = asset.createInstance();
    expect( instance ).toBeInstanceOf( Node );
    expect( instance.children.length ).toBe( 0 );
    expect( () => asset.createParts() ).toThrow( /no mesh primitives/ );
    expect( received ).toEqual( [] );
} );


test( "a default scene that does not exist is reported, and scenes[0] is used or the model is empty", async () => {
    const { scene } = createScene();
    const received = listenErrors( scene );
    const content = buildAnimContent();
    content.default_scene_index = 3;
    const asset = await loadAsset( scene, content );
    expect( asset.getNode( asset.createInstance(), "base" ) ).not.toBeNull();
    expect( summary( received ) ).toEqual( [ [ "invalid_value", "default scene", asset, "warning" ] ] );
    expect( received[0].message ).toMatch( /scenes\[0\] is used/ );

    const empty = await loadAsset( scene, { scenes: [], default_scene_index: 0, animations: [], skins: [], lights: [], material_variants: [] } );
    expect( empty.createInstance().children.length ).toBe( 0 );
    expect( summary( received.slice( 1 ) ) ).toEqual( [ [ "invalid_value", "default scene", empty, "warning" ] ] );
    expect( received[1].message ).toMatch( /the model is empty/ );
} );


test( "a glTF node with two parents is reported once however many instances are made", async () => {
    const { scene } = createScene();
    const received = listenErrors( scene );
    const shared = fakeNode( 2, "shared", { mesh: fakeMesh( 0, null ) } );
    const left = fakeNode( 0, "left", { children: [ shared ] } );
    const right = fakeNode( 1, "right", { children: [ shared ] } );
    const asset = await loadAsset( scene, {
        scenes: [ { root_nodes: [ left, right ] } ], default_scene_index: 0, animations: [], skins: [], lights: [], material_variants: [],
    } );
    asset.createInstance();
    asset.createInstance();

    expect( summary( received ) ).toEqual( [ [ "invalid_value", "node parent", asset, "warning" ] ] );
    expect( received[0].message ).toMatch( /glTF node 2 has more than one parent/ );
} );


test( "two glTF nodes with two parents are reported once each, under the same feature", async () => {
    const { scene } = createScene();
    const received = listenErrors( scene );
    const shared_a = fakeNode( 2, "shared_a", { mesh: fakeMesh( 0, null ) } );
    const shared_b = fakeNode( 3, "shared_b", { mesh: fakeMesh( 0, null ) } );
    const left = fakeNode( 0, "left", { children: [ shared_a, shared_b ] } );
    const right = fakeNode( 1, "right", { children: [ shared_a, shared_b ] } );
    const asset = await loadAsset( scene, {
        scenes: [ { root_nodes: [ left, right ] } ], default_scene_index: 0, animations: [], skins: [], lights: [], material_variants: [],
    } );
    asset.createInstance();

    expect( summary( received ) ).toEqual( [
        [ "invalid_value", "node parent", asset, "warning" ], [ "invalid_value", "node parent", asset, "warning" ],
    ] );
    expect( received.map( info => info.message.match( /glTF node (\d+)/ )[1] ) ).toEqual( [ "2", "3" ] );
} );


// WebGPU ではデバイスを非同期に取得する。原因はファイルの中身ではなく、init_promise を待たずに読んだこと
test( "a model loaded before the GPU device is attached fails with invalid_state, and the same problem is logged", async () => {
    const { scene } = createScene();
    const received = listenErrors( scene );
    const not_ready = new GLEnv( {}, Device.Backend.WEBGPU );
    Object.defineProperty( scene.glenv, "device", { get: () => not_ready.device } );

    const asset = new ModelAsset( scene, new JsonResource( buildAnimContent() ) );
    const error = await asset.load().then( () => { throw new Error( "load() must fail" ); }, e => e );

    expect( error ).toBeInstanceOf( MaprayError );
    expect( error.code ).toBe( "invalid_state" );
    expect( error.message ).toMatch( /wait for Viewer.init_promise/ );
    expect( summary( received ) ).toEqual( [ [ "invalid_state", undefined, asset, "error" ] ] );
} );


// --- glTF (.gltf) と glTF-Binary (.glb) の読み分け -------------------------

test( "a .glb url is read as binary and reaches the loader as an ArrayBuffer", async () => {
    const { scene } = createScene();
    const glb = buildGlb( { asset: { version: "2.0" } } );
    const resource = new SpyURLResource( "http://localhost/Model.GLB?v=2#frag",
                                         { [Resource.Type.BINARY]: glb } );

    GltfTool.load.mockClear();
    GltfTool.load.mockImplementationOnce( async () => buildAnimContent() );

    const asset = new ModelAsset( scene, resource );
    await asset.load();

    expect( resource.types ).toEqual( [ Resource.Type.BINARY ] );
    expect( GltfTool.load.mock.calls[0][0] ).toBe( glb );
    expect( asset.animation_names ).toEqual( ["spin"] );
} );


// glTF の仕様では scenes の無いファイルの描き方は読み込み側が決める。ModelAsset はノードをすべて読む
test( "ModelAsset asks the glTF loader to build a scene from the nodes of a file without scenes", async () => {
    const { scene } = createScene();
    GltfTool.load.mockClear();
    await loadAsset( scene, buildAnimContent() );

    expect( GltfTool.load.mock.calls[0][1].scene_from_nodes ).toBe( true );
} );


test( "a .gltf url is read as JSON", async () => {
    const { scene } = createScene();
    const content = buildAnimContent();
    const resource = new SpyURLResource( "http://localhost/model.gltf",
                                         { [Resource.Type.JSON]: content } );

    GltfTool.load.mockClear();
    const asset = new ModelAsset( scene, resource );
    await asset.load();

    expect( resource.types ).toEqual( [ Resource.Type.JSON ] );
    expect( GltfTool.load.mock.calls[0][0] ).toBe( content );
} );


test( "a glb served from a url without the extension is retried as binary", async () => {
    const { scene } = createScene();
    const glb = buildGlb( { asset: { version: "2.0" } } );
    const resource = new SpyURLResource( "http://localhost/models/1234", {
        [Resource.Type.JSON]:   new SyntaxError( "Unexpected token g in JSON at position 0" ),
        [Resource.Type.BINARY]: glb,
    } );

    GltfTool.load.mockClear();
    GltfTool.load.mockImplementationOnce( async () => buildAnimContent() );

    const asset = new ModelAsset( scene, resource );
    await asset.load();

    expect( resource.types ).toEqual( [ Resource.Type.JSON, Resource.Type.BINARY ] );
    expect( GltfTool.load.mock.calls[0][0] ).toBe( glb );
} );


test( "the JSON error is reported as parse_error when the retried body is not a glb", async () => {
    const { scene } = createScene();
    const received = listenErrors( scene );
    const resource = new SpyURLResource( "http://localhost/models/1234", {
        [Resource.Type.JSON]:   new SyntaxError( "Unexpected token <" ),
        [Resource.Type.BINARY]: new TextEncoder().encode( "<html>404</html>" ).buffer,
    } );

    const asset = new ModelAsset( scene, resource );
    await expect( asset.load() ).rejects.toThrow( expect.objectContaining( {
        name: "Error", message: "Unexpected token <", code: "parse_error", url: "http://localhost/models/1234", target: asset, level: "error",
    } ) );
    expect( resource.types ).toEqual( [ Resource.Type.JSON, Resource.Type.BINARY ] );
    expect( summary( received ) ).toEqual( [ [ "parse_error", undefined, asset, "error" ] ] );
    expect( received[0].url ).toBe( "http://localhost/models/1234" );
} );


test( "a model whose JSON cannot be fetched is reported as fetch_error without fetching it again as binary", async () => {
    const { scene } = createScene();
    const received = listenErrors( scene );
    const not_found = new HTTP.FetchError( "Failed to fetch: Not Found", "http://localhost/models/car.gltf" );
    const resource = new SpyURLResource( "http://localhost/models/car.gltf", {
        [Resource.Type.JSON]:   not_found,
        [Resource.Type.BINARY]: buildGlb( { asset: { version: "2.0" } } ),
    } );

    const asset = new ModelAsset( scene, resource );
    await expect( asset.load() ).rejects.toThrow( expect.objectContaining( { message: not_found.message, code: "fetch_error" } ) );
    expect( resource.types ).toEqual( [ Resource.Type.JSON ] );
    expect( summary( received ) ).toEqual( [ [ "fetch_error", undefined, asset, "error" ] ] );
} );


test( "a resource without a url that fails to read a glb as JSON with a plain Error is retried as binary", async () => {
    const { scene } = createScene();
    const glb = buildGlb( { asset: { version: "2.0" } } );
    const resource = new SpyResource( {
        [Resource.Type.JSON]:   new Error( "glb is binary" ),
        [Resource.Type.BINARY]: glb,
    } );

    GltfTool.load.mockClear();
    GltfTool.load.mockImplementationOnce( async () => buildAnimContent() );

    const asset = new ModelAsset( scene, resource );
    await asset.load();

    expect( resource.types ).toEqual( [ Resource.Type.JSON, Resource.Type.BINARY ] );
    expect( GltfTool.load.mock.calls[0][0] ).toBe( glb );
    expect( asset.animation_names ).toEqual( ["spin"] );
} );


test( "a resource without a url whose retried body is not a glb is reported as parse_error with the JSON error", async () => {
    const { scene } = createScene();
    const received = listenErrors( scene );
    const resource = new SpyResource( {
        [Resource.Type.JSON]:   new Error( "glb is binary" ),
        [Resource.Type.BINARY]: new TextEncoder().encode( "not a glb" ).buffer,
    } );

    const asset = new ModelAsset( scene, resource );
    await expect( asset.load() ).rejects.toThrow( expect.objectContaining( { message: "glb is binary", code: "parse_error" } ) );
    expect( resource.types ).toEqual( [ Resource.Type.JSON, Resource.Type.BINARY ] );
    expect( summary( received ) ).toEqual( [ [ "parse_error", undefined, asset, "error" ] ] );
} );


test( "a JSON load aborted with AbortError is rethrown as is without a binary retry", async () => {
    const aborted = new Error( "The operation was aborted." );
    aborted.name = "AbortError";
    const resource = new SpyResource( {
        [Resource.Type.JSON]:   aborted,
        [Resource.Type.BINARY]: buildGlb( { asset: { version: "2.0" } } ),
    } );

    await expect( loadGltfBody( resource ) ).rejects.toBe( aborted );
    expect( resource.types ).toEqual( [ Resource.Type.JSON ] );
} );


test( "a .glb load aborted with AbortError or an aborted FetchError is rethrown as is", async () => {
    const aborted = new Error( "The operation was aborted." );
    aborted.name = "AbortError";
    const resource = new SpyURLResource( "http://localhost/model.glb", {
        [Resource.Type.BINARY]: aborted,
    } );
    await expect( loadGltfBody( resource ) ).rejects.toBe( aborted );

    const fetch_aborted = new HTTP.FetchError(
        "Failed to fetch", "http://localhost/model.glb", undefined, new Error( "The user aborted a request." )
    );
    const resource2 = new SpyURLResource( "http://localhost/model.glb", {
        [Resource.Type.BINARY]: fetch_aborted,
    } );
    await expect( loadGltfBody( resource2 ) ).rejects.toBe( fetch_aborted );
} );


test( "a binary retry that cannot be fetched is reported as fetch_error with the retry's message", async () => {
    const { scene } = createScene();
    const received = listenErrors( scene );
    const resource = new SpyURLResource( "http://localhost/models/1234", {
        [Resource.Type.JSON]:   new SyntaxError( "Unexpected token g in JSON at position 0" ),
        [Resource.Type.BINARY]: new TypeError( "Failed to fetch" ),
    } );

    const asset = new ModelAsset( scene, resource );
    await expect( asset.load() ).rejects.toThrow( expect.objectContaining( { message: "Failed to fetch", code: "fetch_error" } ) );
    expect( resource.types ).toEqual( [ Resource.Type.JSON, Resource.Type.BINARY ] );
    expect( summary( received ) ).toEqual( [ [ "fetch_error", undefined, asset, "error" ] ] );
} );


// --- 読み込みの失敗と通知 --------------------------------------------------

test( "a glTF loader failure without a code is rejected and reported as parse_error of the asset", async () => {
    const { scene } = createScene();
    const received = listenErrors( scene );
    GltfTool.load.mockImplementationOnce( async () => { throw new TypeError( "Cannot read properties of undefined (reading 'byteLength')" ); } );

    const asset = new ModelAsset( scene, new JsonResource( {} ) );
    const error = await asset.load().catch( e => e );
    expect( error ).toMatchObject( { name: "Error", code: "parse_error", target: asset, level: "error",
                                     message: "Cannot read properties of undefined (reading 'byteLength')" } );
    expect( received ).toHaveLength( 1 );
    expect( received[0] ).toMatchObject( { code: "parse_error", target: asset, level: "error", message: error.message } );
} );


test( "a coded glTF loader failure keeps its code and feature", async () => {
    const { scene } = createScene();
    const received = listenErrors( scene );
    GltfTool.load.mockImplementationOnce( async () => {
        throw new MaprayError( "unsupported_extension", "glTF extension error: KHR_unknown", { feature: "KHR_unknown" } );
    } );

    const asset = new ModelAsset( scene, new JsonResource( {} ) );
    await expect( asset.load() ).rejects.toThrow( expect.objectContaining( { code: "unsupported_extension", feature: "KHR_unknown", level: "error" } ) );
    expect( summary( received ) ).toEqual( [ [ "unsupported_extension", "KHR_unknown", asset, "error" ] ] );
} );


test( "a load canceled while fetching the JSON rejects with canceled, is not retried as binary and is not reported", async () => {
    const { scene } = createScene();
    const received = listenErrors( scene );
    const resource = new AbortableURLResource( "http://localhost/models/car.gltf" );
    const asset = new ModelAsset( scene, resource );
    const loading = asset.load().catch( e => e );
    await new Promise( resolve => setTimeout( resolve, 0 ) );
    expect( resource.types ).toEqual( [ Resource.Type.JSON ] );

    asset.cancel();
    const error = await loading;
    expect( error.message ).toBe( "canceled" );
    expect( error.code ).toBeUndefined();
    expect( resource.types ).toEqual( [ Resource.Type.JSON ] );
    expect( received ).toEqual( [] );
} );


test( "a canceled load is rejected but not reported", async () => {
    const { scene } = createScene();
    const received = listenErrors( scene );
    const asset = new ModelAsset( scene, new JsonResource( buildAnimContent() ) );
    const loading = asset.load();
    asset.cancel();
    await expect( loading ).rejects.toThrow( "canceled" );
    expect( received ).toEqual( [] );
} );


test( "problems the glTF loader reads past are reported for the asset, with uris resolved against the model url", async () => {
    const { scene } = createScene();
    const received = listenErrors( scene );
    const resource = new SpyURLResource( "https://example.com/models/car.gltf", { [Resource.Type.JSON]: buildAnimContent() } );
    const asset = new ModelAsset( scene, resource );
    await asset.load();

    const log = GltfTool.load.mock.calls.at( -1 )[1].log;
    log( new MaprayError( "fetch_error", "Not Found", { url: "textures/a.png", level: "error" } ) );
    log( new MaprayError( "unsupported_feature", "glTF extension KHR_x is not supported; it is ignored", { feature: "KHR_x" } ) );

    expect( summary( received ) ).toEqual( [ [ "fetch_error", undefined, asset, "error" ], [ "unsupported_feature", "KHR_x", asset, "warning" ] ] );
    expect( received.map( info => info.source ) ).toEqual( [ "gltf", "gltf" ] );
    expect( received.map( info => info.url ) ).toEqual( [ "https://example.com/models/textures/a.png", "https://example.com/models/car.gltf" ] );
} );


// --- dispose ---------------------------------------------------------------

/** 2 つのプリミティブが 1 つの buffer を共有し、色 (sRGB) とデータ (線形) のテクスチャを持つモデルの gltf.Content 相当 */
function buildTexturedContent()
{
    const material = fakeGltfMaterial( 0 );
    const texture = index => ( {
        texture: { source: { index, image: { width: 4, height: 4 } },
                   sampler: { magFilter: 9729, minFilter: 9729, wrapS: 10497, wrapT: 10497 } },
        texCoord: 0,
        hasUvTransform: false,
    } );
    material.pbrMetallicRoughness.baseColorTexture = texture( 0 );
    material.pbrMetallicRoughness.metallicRoughnessTexture = texture( 1 );
    const uv = accessor( new Float32Array( 6 ), "VEC2", 2 );
    const mesh = fakeMesh( 0, material, { TEXCOORD_0: uv } );
    mesh.primitives.push( { ...mesh.primitives[0] } );
    const node = fakeNode( 0, "body", { mesh } );
    return { scenes: [ { root_nodes: [ node ] } ], default_scene_index: 0, animations: [], skins: [], lights: [], material_variants: [] };
}


test( "dispose deletes the buffers and textures the model created and makes createInstance throw", async () => {
    const { scene } = createScene();
    const gl = scene.glenv.context;
    const create_buffer = jest.spyOn( gl, "createBuffer" );
    const create_texture = jest.spyOn( gl, "createTexture" );
    const delete_buffer = jest.spyOn( gl, "deleteBuffer" );
    const delete_texture = jest.spyOn( gl, "deleteTexture" );
    const asset = await loadAsset( scene, buildTexturedContent() );
    const instance = asset.createInstance();
    const buffers = create_buffer.mock.results.map( r => r.value );
    const textures = create_texture.mock.results.map( r => r.value );
    expect( buffers.length ).toBeGreaterThan( 0 );
    expect( textures.length ).toBe( 2 );
    expect( collectMeshNodes( instance ).length ).toBe( 2 );

    asset.dispose();
    const deleted = delete_buffer.mock.calls.map( c => c[0] );
    expect( deleted.length ).toBe( buffers.length );
    expect( buffers.every( buffer => deleted.includes( buffer ) ) ).toBe( true );
    const deleted_textures = delete_texture.mock.calls.map( c => c[0] );
    expect( deleted_textures.length ).toBe( 2 );
    expect( textures.every( texture => deleted_textures.includes( texture ) ) ).toBe( true );
    expect( () => asset.createInstance() ).toThrow( /not loaded/ );
    expect( () => asset.createInstancedNode( 4 ) ).toThrow( /not loaded/ );

    asset.dispose();
    expect( delete_buffer.mock.calls.length ).toBe( buffers.length );
    expect( delete_texture.mock.calls.length ).toBe( 2 );
} );


test( "dispose while loading cancels the load and leaves nothing to delete", async () => {
    const { scene } = createScene();
    const received = listenErrors( scene );
    const delete_buffer = jest.spyOn( scene.glenv.context, "deleteBuffer" );
    const resource = new JsonResource( buildTexturedContent() );
    const cancel = jest.spyOn( resource, "cancel" );
    const asset = new ModelAsset( scene, resource );
    const loading = asset.load();
    asset.dispose();
    await expect( loading ).rejects.toThrow( "canceled" );
    expect( delete_buffer ).not.toHaveBeenCalled();
    expect( () => asset.createInstance() ).toThrow( /not loaded/ );
    expect( received ).toEqual( [] );
    expect( cancel ).toHaveBeenCalledTimes( 1 );
} );


test( "dispose before load makes load reject with invalid_state and create nothing", async () => {
    const { scene } = createScene();
    const received = listenErrors( scene );
    const create_buffer = jest.spyOn( scene.glenv.context, "createBuffer" );
    const create_texture = jest.spyOn( scene.glenv.context, "createTexture" );
    const asset = new ModelAsset( scene, new JsonResource( buildTexturedContent() ) );
    asset.dispose();
    await expect( asset.load() ).rejects.toThrow( expect.objectContaining( { code: "invalid_state", target: asset } ) );
    expect( create_buffer ).not.toHaveBeenCalled();
    expect( create_texture ).not.toHaveBeenCalled();
    expect( () => asset.createInstance() ).toThrow( /not loaded/ );
    expect( received ).toEqual( [] );
} );


test( "dispose after load does not cancel the resource, so another ModelAsset sharing it can still load", async () => {
    // Resource はコンストラクタ引数として外から渡せ、複数の ModelAsset で共有できる。
    // dispose() 済みの ModelAsset がリソースを abort すると、まだ使っている側の読み込みまで巻き込んで失敗する。
    const { scene } = createScene();
    const resource = new JsonResource( buildTexturedContent() );
    const cancel = jest.spyOn( resource, "cancel" );
    const asset = new ModelAsset( scene, resource );
    await asset.load();

    asset.dispose();
    expect( cancel ).not.toHaveBeenCalled();

    const other = new ModelAsset( scene, resource );
    await expect( other.load() ).resolves.toBeUndefined();
} );


// --- アニメーション --------------------------------------------------------

test( "animation names come from the glTF clips", async () => {
    const { scene } = createScene();
    const asset = await loadAsset( scene, buildAnimContent() );
    expect( asset.animation_names ).toEqual( ["spin"] );

    const unloaded = new ModelAsset( scene, new JsonResource( buildAnimContent() ) );
    expect( unloaded.animation_names ).toEqual( [] );

    // 名前の無いクリップは索引の 10 進文字列
    const content = buildAnimContent();
    content.animations[0].name = undefined;
    const unnamed = await loadAsset( scene, content );
    expect( unnamed.animation_names ).toEqual( ["0"] );
} );


test( "getAnimationDuration returns the last keyframe time of the clip", async () => {
    const { scene } = createScene();
    const asset = await loadAsset( scene, buildAnimContent() );
    expect( asset.getAnimationDuration( "spin" ) ).toBe( 2 );
} );


test( "getAnimationDuration throws for an unknown clip name", async () => {
    const { scene } = createScene();
    const asset = await loadAsset( scene, buildAnimContent() );
    expect( () => asset.getAnimationDuration( "missing" ) ).toThrow( "unknown animation name" );
} );


test( "getAnimationDuration ignores channels that cannot be used", async () => {
    const { scene } = createScene();
    const content = buildAnimContent();
    // rotation に VEC3 の出力を持つチャネルは読み飛ばされるので、その時刻は長さに含めない
    content.animations[0].channels.push( {
        target: 2, transform: "rotation", interpolation: "LINEAR", pointer: null,
        time: accessor( new Float32Array( [ 0, 50 ] ), "SCALAR", 1 ),
        value_data: accessor( new Float32Array( 6 ), "VEC3", 3 ),
    } );
    const received = listenErrors( scene );
    const asset = await loadAsset( scene, content );
    expect( asset.getAnimationDuration( "spin" ) ).toBe( 2 );
    expect( summary( received ) ).toEqual( [ [ "parse_error", "animation output type", asset, "warning" ] ] );
} );


test( "a bound clip drives node TRS deterministically by updater time", async () => {
    const { scene } = createScene();
    const asset = await loadAsset( scene, buildAnimContent() );
    const instance = asset.createInstance();
    const arm = asset.getNode( instance, "arm" );

    const updater = new Updater();
    asset.bindAnimation( instance, "spin", updater );

    // t = 0.5: translation は [0,0,0] と [10,0,0] の線形補間
    updater.update( Time.fromNumber( 0.5 ) );
    const pos = arm.getLocalPosition( GeoMath.createVector3() );
    expect( pos[0] ).toBeCloseTo( 5, 12 );
    expect( pos[1] ).toBeCloseTo( 0, 12 );
    expect( pos[2] ).toBeCloseTo( 0, 12 );

    // rotation は恒等と Z90 度の slerp = Z45 度 (独立計算: sin/cos 22.5 度。キー値は f32 なので精度 6 桁)
    const quat = arm.getLocalQuaternion( GeoMath.createVector4() );
    expect( quat[0] ).toBeCloseTo( 0, 12 );
    expect( quat[1] ).toBeCloseTo( 0, 12 );
    expect( quat[2] ).toBeCloseTo( Math.sin( Math.PI / 8 ), 6 );
    expect( quat[3] ).toBeCloseTo( Math.cos( Math.PI / 8 ), 6 );

    // t = 1.5: 2 番目の区間
    updater.update( Time.fromNumber( 1.5 ) );
    const pos2 = arm.getLocalPosition( GeoMath.createVector3() );
    expect( pos2[0] ).toBeCloseTo( 10, 12 );
    expect( pos2[1] ).toBeCloseTo( 5, 12 );
    const quat2 = arm.getLocalQuaternion( GeoMath.createVector4() );
    expect( quat2[2] ).toBeCloseTo( Math.sin( 3 * Math.PI / 8 ), 6 );
    expect( quat2[3] ).toBeCloseTo( Math.cos( 3 * Math.PI / 8 ), 6 );

    // 範囲外は端の値で一定
    updater.update( Time.fromNumber( 100 ) );
    expect( arm.getLocalPosition( GeoMath.createVector3() )[1] ).toBeCloseTo( 10, 12 );
} );


test( "a STEP rotation channel holds the previous keyframe instead of slerping", async () => {
    const content = buildAnimContent();
    content.animations[0].channels[1].interpolation = "STEP";
    const { scene } = createScene();
    const asset = await loadAsset( scene, content );
    const instance = asset.createInstance();
    const arm = asset.getNode( instance, "arm" );

    const updater = new Updater();
    asset.bindAnimation( instance, "spin", updater );

    // t = 0.5: 次のキー (t=1) まで最初のキー (恒等) を保持する
    updater.update( Time.fromNumber( 0.5 ) );
    const quat = arm.getLocalQuaternion( GeoMath.createVector4() );
    expect( quat[0] ).toBeCloseTo( 0, 12 );
    expect( quat[1] ).toBeCloseTo( 0, 12 );
    expect( quat[2] ).toBeCloseTo( 0, 12 );
    expect( quat[3] ).toBeCloseTo( 1, 12 );

    // t = 1.5: 次のキー (t=2) まで 2 番目のキー (Z90 度) を保持する
    updater.update( Time.fromNumber( 1.5 ) );
    const quat2 = arm.getLocalQuaternion( GeoMath.createVector4() );
    expect( quat2[2] ).toBeCloseTo( Math.SQRT1_2, 6 );
    expect( quat2[3] ).toBeCloseTo( Math.SQRT1_2, 6 );
} );


test( "clips can be bound to two instances with independent updaters", async () => {
    const { scene } = createScene();
    const asset = await loadAsset( scene, buildAnimContent() );
    const a = asset.createInstance();
    const b = asset.createInstance();
    const updater_a = new Updater();
    const updater_b = new Updater();
    asset.bindAnimation( a, "spin", updater_a );
    asset.bindAnimation( b, "spin", updater_b );

    updater_a.update( Time.fromNumber( 0.5 ) );
    updater_b.update( Time.fromNumber( 2.0 ) );

    expect( asset.getNode( a, "arm" ).getLocalPosition( GeoMath.createVector3() )[0] ).toBeCloseTo( 5, 12 );
    expect( asset.getNode( b, "arm" ).getLocalPosition( GeoMath.createVector3() )[1] ).toBeCloseTo( 10, 12 );
} );


test( "unbindAnimation detaches all channels bound with the updater", async () => {
    const { scene } = createScene();
    const asset = await loadAsset( scene, buildAnimContent() );
    const instance = asset.createInstance();
    const arm = asset.getNode( instance, "arm" );

    const updater = new Updater();
    asset.bindAnimation( instance, "spin", updater );
    expect( arm.animation.isBound( "position" ) ).toBe( true );
    expect( arm.animation.isBound( "orientation" ) ).toBe( true );

    updater.update( Time.fromNumber( 0.5 ) );
    asset.unbindAnimation( instance, updater );
    expect( arm.animation.isBound( "position" ) ).toBe( false );
    expect( arm.animation.isBound( "orientation" ) ).toBe( false );

    // 解除後は時刻を進めても値が変わらない
    const before = Array.from( arm.getLocalPosition( GeoMath.createVector3() ) );
    updater.update( Time.fromNumber( 2 ) );
    expect( Array.from( arm.getLocalPosition( GeoMath.createVector3() ) ) ).toEqual( before );
} );


test( "binding an unknown clip name throws", async () => {
    const { scene } = createScene();
    const asset = await loadAsset( scene, buildAnimContent() );
    const instance = asset.createInstance();
    expect( () => asset.bindAnimation( instance, "walk", new Updater() ) )
        .toThrow( "unknown animation" );
} );


/** node の局所行列の計算に使われる単位四元数 */
function normalizedLocalQuaternion( node )
{
    const q = node.getLocalQuaternion( GeoMath.createVector4() );
    return GeoMath.normalize4( q, q );
}


// glTF 2.0 Appendix C: 3 次エルミート補間は、キーに 3 次多項式の値と微分を与えると多項式そのものを再現する
test( "CUBICSPLINE channels interpolate with the Hermite basis and rotations are normalized for drawing", async () => {
    const { scene } = createScene();
    const warn = jest.spyOn( console, "warn" ).mockImplementation( () => {} );

    // キーは 0, 2, 4 秒 (接線は秒あたりなのでキー間隔を掛ける)。キーごとに [入接線, 値, 出接線]。
    // translation.x は 0〜2 秒が t³、2〜4 秒が 8 + (t - 2)。最初の入接線と最後の出接線は使われない (999)
    const times = new Float32Array( [ 0, 2, 4 ] );
    const translations = new Float32Array( [ 999, 0, 0,  0, 0, 0,   0, 0, 0,
                                             12, 0, 0,   8, 0, 0,   1, 0, 0,
                                             1, 0, 0,    10, 0, 0,  999, 0, 0 ] );
    // 接線 0 の中点は値の平均: 恒等と Z90 度の平均を正規化すると Z45 度
    const Z = Math.SQRT1_2;
    const rotations = new Float32Array( [ 0, 0, 0, 0,  0, 0, 0, 1,  0, 0, 0, 0,
                                          0, 0, 0, 0,  0, 0, Z, Z,  0, 0, 0, 0,
                                          0, 0, 0, 0,  0, 0, 1, 0,  0, 0, 0, 0 ] );
    const content = buildAnimContent();
    const [ translation, rotation ] = content.animations[0].channels;
    Object.assign( translation, { interpolation: "CUBICSPLINE", time: accessor( times, "SCALAR", 1 ), value_data: accessor( translations, "VEC3", 3 ) } );
    Object.assign( rotation, { interpolation: "CUBICSPLINE", time: accessor( times, "SCALAR", 1 ), value_data: accessor( rotations, "VEC4", 4 ) } );
    const asset = await loadAsset( scene, content );
    const instance = asset.createInstance();
    const updater = new Updater();
    asset.bindAnimation( instance, "spin", updater );
    const arm = asset.getNode( instance, "arm" );

    updater.update( Time.fromNumber( 0.5 ) );
    expect( arm.getLocalPosition( GeoMath.createVector3() )[0] ).toBeCloseTo( 0.125, 5 );
    // s = 0.25 で値の重みは 27/32 と 5/32
    // Node は四元数を渡されたまま保持し、局所行列の計算で正規化する (Node.setLocalQuaternion)
    const quarter = normalizedLocalQuaternion( arm );
    const [ w0, w1 ] = [ 27 / 32, 5 / 32 ], length = Math.hypot( w1 * Z, w0 + w1 * Z );
    expect( quarter[2] ).toBeCloseTo( w1 * Z / length, 6 );
    expect( quarter[3] ).toBeCloseTo( ( w0 + w1 * Z ) / length, 6 );

    updater.update( Time.fromNumber( 1 ) );
    expect( arm.getLocalPosition( GeoMath.createVector3() )[0] ).toBeCloseTo( 1, 5 );
    const quat = normalizedLocalQuaternion( arm );
    expect( quat[2] ).toBeCloseTo( Math.sin( Math.PI / 8 ), 6 );
    expect( quat[3] ).toBeCloseTo( Math.cos( Math.PI / 8 ), 6 );

    updater.update( Time.fromNumber( 3 ) );
    expect( arm.getLocalPosition( GeoMath.createVector3() )[0] ).toBeCloseTo( 9, 5 );

    // 範囲外は端のキーの値 (接線ではない)
    updater.update( Time.fromNumber( 100 ) );
    expect( arm.getLocalPosition( GeoMath.createVector3() )[0] ).toBeCloseTo( 10, 5 );
    updater.update( Time.fromNumber( -1 ) );
    expect( arm.getLocalPosition( GeoMath.createVector3() )[0] ).toBeCloseTo( 0, 6 );

    expect( warn ).not.toHaveBeenCalled();
    warn.mockRestore();
} );


test( "clips whose names repeat are reported, and the names keep the glTF order", async () => {
    const { scene } = createScene();
    const received = listenErrors( scene );
    const content = buildAnimContent();
    const spin = content.animations[0];
    content.animations = [ spin, { name: "2", channels: [] }, { name: undefined, channels: [] }, { ...spin } ];
    const asset = await loadAsset( scene, content );

    expect( asset.animation_names ).toEqual( [ "spin", "2", "2", "spin" ] );
    expect( asset.getAnimationDuration( "spin" ) ).toBe( 2 );
    expect( summary( received ) ).toEqual( [ [ "invalid_value", "animation name", asset, "warning" ],
                                             [ "invalid_value", "animation name", asset, "warning" ] ] );
    expect( received.map( info => info.message ) ).toEqual( [
        expect.stringMatching( /^animation 2 has the name "2"/ ),
        expect.stringMatching( /^animation 3 has the name "spin"/ ),
    ] );
} );


// --- skin ------------------------------------------------------------------

test( "a glTF skin instantiates a SkinnedMeshNode with resolved joints", async () => {
    const { scene } = createScene();
    const asset = await loadAsset( scene, buildSkinContent() );
    const instance = asset.createInstance();

    const mesh_nodes = collectMeshNodes( instance );
    expect( mesh_nodes.length ).toBe( 1 );
    const skinned = mesh_nodes[0];
    expect( skinned ).toBeInstanceOf( SkinnedMeshNode );

    // joints はこのインスタンスのノードを glTF の並びで参照する
    expect( skinned.joints.length ).toBe( 2 );
    expect( skinned.joints[0] ).toBe( asset.getNode( instance, "j0" ) );
    expect( skinned.joints[1] ).toBe( asset.getNode( instance, "j1" ) );

    // インスタンス間で joints は共有しない
    const other = asset.createInstance();
    expect( collectMeshNodes( other )[0].joints[0] ).not.toBe( skinned.joints[0] );
} );


test( "a skin without inverseBindMatrices uses identity matrices", async () => {
    const { scene } = createScene();
    const received = listenErrors( scene );
    const content = buildSkinContent();
    content.skins[0].inverse_bind_matrices = null;
    const asset = await loadAsset( scene, content );
    const skinned = collectMeshNodes( asset.createInstance() )[0];

    expect( skinned ).toBeInstanceOf( SkinnedMeshNode );
    const identity = Array.from( GeoMath.setIdentity( GeoMath.createMatrix() ) );
    expect( skinned._inverse_bind_matrices.map( m => Array.from( m ) ) ).toEqual( [ identity, identity ] );
    expect( received ).toEqual( [] );
} );


test( "skin joint matrices stay at identity in bind pose", async () => {
    const { scene, viewer } = createScene();
    const asset = await loadAsset( scene, buildSkinContent() );
    const instance = asset.createInstance();
    scene.addNode( instance );

    const stage = {
        viewer,
        getRenderTarget: () => "SCENE",
        getVolumePlanes: () => [],
        gocs_to_view: GeoMath.setIdentity( GeoMath.createMatrix() ),
        view_to_gocs: GeoMath.setIdentity( GeoMath.createMatrix() ),
        onPushPrimitive() {},
    };
    scene.updateNodeFrame( stage );

    const renderable = scene._renderables.find( r => r.node instanceof SkinnedMeshNode );
    expect( renderable.skin.matrices.length ).toBe( 32 );
    // bind pose では joint world × inverse bind が恒等になる
    for ( let i = 0; i < 2; ++i ) {
        for ( let k = 0; k < 16; ++k ) {
            const expected = ( k % 5 === 0 ) ? 1 : 0;  // 対角 1
            expect( renderable.skin.matrices[i * 16 + k] ).toBeCloseTo( expected, 6 );
        }
    }
} );


// --- EXT_mesh_gpu_instancing ---------------------------------------------

/**
 * 2 インスタンスの EXT_mesh_gpu_instancing ノードの gltf.Content 相当
 *
 * 1 個目は単位行列、2 個目は Z 軸 90 度回転・スケール (2, 3, 4)・平行移動 (-4, 0, 8)。
 * 色は VEC3 の正規化 UNSIGNED_BYTE、任意値は SCALAR の float。
 */
const INSTANCING_T = [ 1, 2, 3,  -4, 0, 8 ];
const INSTANCING_Q = [ 0, 0, 0, 1,  0, 0, Math.SQRT1_2, Math.SQRT1_2 ];
const INSTANCING_S = [ 1, 1, 1,  2, 3, 4 ];

function buildInstancingContent( { rotation_type = 5126, skin = false, mismatch = false, override = {} } = {} )
{
    const rotation = rotation_type === 5126
        ? accessor( new Float32Array( INSTANCING_Q ), "VEC4", 4 )
        : { ...accessor( Int16Array.from( INSTANCING_Q, v => Math.round( v * 32767 ) ), "VEC4", 4, 5122 ), normalized: true };
    const mesh = fakeMesh( 0, fakeGltfMaterial( 0 ) );
    mesh.primitives[0].attributes.POSITION.min = [ 0, 0, 0 ];
    mesh.primitives[0].attributes.POSITION.max = [ 1, 0, 4 ];
    const instanced = fakeNode( 0, "instanced", {
        translation: [ 100, 0, 0 ],
        mesh,
        skin: skin ? 0 : -1,
        instancing: {
            TRANSLATION: accessor( new Float32Array( mismatch ? INSTANCING_T.slice( 0, 3 ) : INSTANCING_T ), "VEC3", 3 ),
            ROTATION: rotation,
            SCALE: accessor( new Float32Array( INSTANCING_S ), "VEC3", 3 ),
            _COLOR_0: { ...accessor( new Uint8Array( [ 255, 0, 0,  0, 128, 255 ] ), "VEC3", 3, 5121 ), normalized: true },
            _ID: accessor( new Float32Array( [ 7, 9 ] ), "SCALAR", 1 ),
            ...override,
        },
    } );
    const skins = skin ? [ { inverse_bind_matrices: accessor( new Float32Array( 16 ), "MAT4", 16 ), joints: [1] } ] : [];
    const roots = skin ? [ instanced, fakeNode( 1, "joint" ) ] : [ instanced ];
    return { scenes: [ { root_nodes: roots } ], default_scene_index: 0, animations: [], skins, lights: [], material_variants: [] };
}


/** T · R · S を列優先 4×4 で組む (テスト側の独立な計算) */
function expectedInstanceMatrix( i, quat = INSTANCING_Q.slice( i * 4, i * 4 + 4 ) )
{
    const [ x, y, z, w ] = quat;
    const [ sx, sy, sz ] = INSTANCING_S.slice( i * 3, i * 3 + 3 );
    const [ tx, ty, tz ] = INSTANCING_T.slice( i * 3, i * 3 + 3 );
    const r = [
        1 - 2 * ( y * y + z * z ), 2 * ( x * y + z * w ),     2 * ( x * z - y * w ),
        2 * ( x * y - z * w ),     1 - 2 * ( x * x + z * z ), 2 * ( y * z + x * w ),
        2 * ( x * z + y * w ),     2 * ( y * z - x * w ),     1 - 2 * ( x * x + y * y ),
    ];
    return [
        r[0] * sx, r[1] * sx, r[2] * sx, 0,
        r[3] * sy, r[4] * sy, r[5] * sy, 0,
        r[6] * sz, r[7] * sz, r[8] * sz, 0,
        tx, ty, tz, 1,
    ];
}


/** InstanceBuffer の行優先 3×4 を列優先 4×4 へ読み出す */
function storedInstanceMatrix( node, i )
{
    const d = node._instance_buffer.data;
    const b = i * node._instance_buffer.float_stride;
    const m = [ 0, 0, 0, 0,  0, 0, 0, 0,  0, 0, 0, 0,  0, 0, 0, 1 ];
    for ( let r = 0; r < 3; ++r ) {
        for ( let c = 0; c < 4; ++c ) m[c * 4 + r] = d[b + r * 4 + c];
    }
    return m;
}


test( "an EXT_mesh_gpu_instancing node becomes an InstancedMeshNode with T·R·S matrices, colours and values", async () => {
    const { scene } = createScene();
    const asset = await loadAsset( scene, buildInstancingContent() );
    const instance = asset.createInstance();

    const parent = asset.getNode( instance, "instanced" );
    expect( parent.children.length ).toBe( 1 );
    const node = parent.children[0];
    expect( node ).toBeInstanceOf( InstancedMeshNode );
    expect( node.count ).toBe( 2 );
    expect( node.capacity ).toBe( 2 );
    for ( let i = 0; i < 2; ++i ) {
        const stored = storedInstanceMatrix( node, i );
        const expected = expectedInstanceMatrix( i );
        for ( let k = 0; k < 16; ++k ) expect( stored[k] ).toBeCloseTo( expected[k], 6 );
    }

    // 色は RGBA8、VEC3 は alpha 255 に補われる
    const bytes = new Uint8Array( node._instance_buffer.data.buffer );
    const stride = node._instance_buffer.float_stride;
    const color = i => Array.from( bytes.subarray( ( i * stride + 12 ) * 4, ( i * stride + 12 ) * 4 + 4 ) );
    expect( color( 0 ) ).toEqual( [ 255, 0, 0, 255 ] );
    expect( color( 1 ) ).toEqual( [ 0, 128, 255, 255 ] );

    // 名前付き属性 value (vec4) は SCALAR を x に置き、残りは 0
    expect( node.attributes ).toEqual( [ { name: "value", size: 4, type: "float", default: [ 0, 0, 0, 0 ] } ] );
    expect( Array.from( node.getInstanceAttribute( "value", 0, new Float32Array( 4 ) ) ) ).toEqual( [ 7, 0, 0, 0 ] );
    expect( Array.from( node.getInstanceAttribute( "value", 1, new Float32Array( 4 ) ) ) ).toEqual( [ 9, 0, 0, 0 ] );

    // プリミティブは幾何誤差 0 の 1 つの段の部品で、部品の配置はインスタンス行列だけ (transform 無し)
    expect( node.levels.map( level => [ level.geometric_error, level.parts.length, level.parts[0].transform ] ) ).toEqual( [ [ 0, 1, undefined ] ] );
    expect( node.levels[0].parts[0].mesh ).toBeInstanceOf( Mesh );
    expect( node.children.length ).toBe( 0 );

    // 群はインスタンス間で共有しない
    const other = asset.createInstance();
    expect( asset.getNode( other, "instanced" ).children[0] ).not.toBe( node );
} );


test( "a normalized SHORT ROTATION is dequantized", async () => {
    const { scene } = createScene();
    const asset = await loadAsset( scene, buildInstancingContent( { rotation_type: 5122 } ) );
    const node = asset.getNode( asset.createInstance(), "instanced" ).children[0];
    const stored = storedInstanceMatrix( node, 1 );
    const expected = expectedInstanceMatrix( 1 );
    for ( let k = 0; k < 16; ++k ) expect( stored[k] ).toBeCloseTo( expected[k], 3 );
} );


test( "normalized SHORT components are divided by 32767 and -32768 is clamped to -1", async () => {
    const { scene } = createScene();
    const rotation = { ...accessor( new Int16Array( [ 0, 32767, 0, 0,  0, 0, -32768, 0 ] ), "VEC4", 4, 5122 ), normalized: true };
    const asset = await loadAsset( scene, buildInstancingContent( { override: { ROTATION: rotation } } ) );
    const node = asset.getNode( asset.createInstance(), "instanced" ).children[0];
    const quats = [ [ 0, 1, 0, 0 ], [ 0, 0, -1, 0 ] ];
    for ( let i = 0; i < 2; ++i ) {
        const stored = storedInstanceMatrix( node, i );
        const expected = expectedInstanceMatrix( i, quats[i] );
        for ( let k = 0; k < 16; ++k ) expect( stored[k] ).toBeCloseTo( expected[k], 6 );
    }
} );


test( "interleaved attributes (byteStride, bufferView offset) and truncated buffers are handled", async () => {
    // 8 バイトの前置き + [vec3, 4 バイト詰め物] × 2
    const bytes = new ArrayBuffer( 8 + 16 * 2 );
    const f32 = new Float32Array( bytes, 8 );
    f32.set( INSTANCING_T.slice( 0, 3 ), 0 );
    f32.set( INSTANCING_T.slice( 3, 6 ), 4 );
    const interleaved = { ...accessor( f32, "VEC3", 3 ), count: 2, bufferView: { byteOffset: 8, byteStride: 16, buffer: { binary: bytes } } };

    const { scene } = createScene();
    const asset = await loadAsset( scene, buildInstancingContent( { override: { TRANSLATION: interleaved } } ) );
    const node = asset.getNode( asset.createInstance(), "instanced" ).children[0];
    for ( let i = 0; i < 2; ++i ) {
        expect( storedInstanceMatrix( node, i ).slice( 12, 15 ) ).toEqual( INSTANCING_T.slice( i * 3, i * 3 + 3 ) );
    }

    // バッファが足りないアクセサは例外ではなく 1 回描画への退避
    const other_scene = createScene().scene;
    const received = listenErrors( other_scene );
    const truncated = { ...interleaved, bufferView: { byteOffset: 8, byteStride: 16, buffer: { binary: bytes.slice( 0, 30 ) } } };
    const other = await loadAsset( other_scene, buildInstancingContent( { override: { TRANSLATION: truncated } } ) );
    const mesh_nodes = collectMeshNodes( other.createInstance() );
    expect( mesh_nodes.length ).toBe( 1 );
    expect( mesh_nodes[0] ).not.toBeInstanceOf( InstancedMeshNode );
    expect( summary( received ) ).toEqual( [ [ "parse_error", "EXT_mesh_gpu_instancing attribute data", other, "warning" ] ] );
} );


test( "mismatched attribute counts and skinned nodes fall back to one plain mesh and are reported", async () => {
    const expected = [ [ { mismatch: true }, "parse_error", "EXT_mesh_gpu_instancing attribute count" ],
                       [ { skin: true }, "unsupported_feature", "EXT_mesh_gpu_instancing with skin" ] ];
    for ( const [ options, code, feature ] of expected ) {
        const { scene } = createScene();
        const received = listenErrors( scene );
        const asset = await loadAsset( scene, buildInstancingContent( options ) );
        const mesh_nodes = collectMeshNodes( asset.createInstance() );
        expect( mesh_nodes.length ).toBe( 1 );
        expect( mesh_nodes[0] ).not.toBeInstanceOf( InstancedMeshNode );
        expect( summary( received ).filter( r => r[1].startsWith( "EXT_mesh_gpu_instancing" ) ) ).toEqual( [ [ code, feature, asset, "warning" ] ] );
    }
} );


// 拡張が認めない accessor でも readAccessor は足りない成分を 0 で埋めて読めてしまうので、読む前の検査が要る
test.each( [
    [ "TRANSLATION as VEC2", { TRANSLATION: accessor( new Float32Array( [ 1, 2,  -4, 0 ] ), "VEC2", 2 ) }, "TRANSLATION" ],
    [ "TRANSLATION as UNSIGNED_INT", { TRANSLATION: accessor( new Uint32Array( INSTANCING_T ), "VEC3", 3, 5125 ) }, "TRANSLATION" ],
    [ "ROTATION as VEC3", { ROTATION: accessor( new Float32Array( [ 0, 0, 0,  0, 0, 1 ] ), "VEC3", 3 ) }, "ROTATION" ],
    [ "SCALE as VEC2", { SCALE: accessor( new Float32Array( [ 1, 1,  2, 3 ] ), "VEC2", 2 ) }, "SCALE" ],
    [ "ROTATION as a SHORT that is not normalized",
      { ROTATION: accessor( Int16Array.from( INSTANCING_Q, v => Math.round( v * 32767 ) ), "VEC4", 4, 5122 ) }, "ROTATION" ],
] )( "an EXT_mesh_gpu_instancing accessor with %s falls back to one plain mesh and is reported", async ( _label, override, attribute ) => {
    const { scene } = createScene();
    const received = listenErrors( scene );
    const asset = await loadAsset( scene, buildInstancingContent( { override } ) );
    const mesh_nodes = collectMeshNodes( asset.createInstance() );

    expect( mesh_nodes.length ).toBe( 1 );
    expect( mesh_nodes[0] ).not.toBeInstanceOf( InstancedMeshNode );
    expect( summary( received ).filter( r => r[1].startsWith( "EXT_mesh_gpu_instancing" ) ) )
        .toEqual( [ [ "parse_error", "EXT_mesh_gpu_instancing attribute " + attribute, asset, "warning" ] ] );
} );


test( "a normalized BYTE ROTATION is accepted by EXT_mesh_gpu_instancing", async () => {
    const { scene } = createScene();
    const received = listenErrors( scene );
    const rotation = { ...accessor( Int8Array.from( INSTANCING_Q, v => Math.round( v * 127 ) ), "VEC4", 4, 5120 ), normalized: true };
    const asset = await loadAsset( scene, buildInstancingContent( { override: { ROTATION: rotation } } ) );
    const instance = asset.createInstance();

    const node = asset.getNode( instance, "instanced" ).children[0];
    expect( node ).toBeInstanceOf( InstancedMeshNode );
    expect( node.count ).toBe( 2 );
    expect( summary( received ).filter( r => r[1].startsWith( "EXT_mesh_gpu_instancing" ) ) ).toEqual( [] );
} );


// 鏡像の個体では片面材質の表の面が裏としてカリングされる。見た目だけでは気付けないので通知する
test.each( [
    [ "one instance", [ 1, 1, 1,  -2, 3, 4 ] ],
    [ "every instance", [ -1, 1, 1,  -2, 3, 4 ] ],
] )( "mirrored scaling on %s is reported once for the node", async ( _label, scale ) => {
    const { scene } = createScene();
    const received = listenErrors( scene );
    const asset = await loadAsset( scene, buildInstancingContent( { override: { SCALE: accessor( new Float32Array( scale ), "VEC3", 3 ) } } ) );
    collectMeshNodes( asset.createInstance() );

    expect( summary( received ).filter( r => r[1].startsWith( "EXT_mesh_gpu_instancing" ) ) )
        .toEqual( [ [ "unsupported_feature", "EXT_mesh_gpu_instancing mirrored instance", asset, "warning" ] ] );
} );


test( "a SCALE with two negative components is not reported as a mirrored instance", async () => {
    const { scene } = createScene();
    const received = listenErrors( scene );
    const scale = accessor( new Float32Array( [ 1, 1, 1,  -2, -3, 4 ] ), "VEC3", 3 );
    const asset = await loadAsset( scene, buildInstancingContent( { override: { SCALE: scale } } ) );
    collectMeshNodes( asset.createInstance() );

    expect( summary( received ).filter( r => r[1].startsWith( "EXT_mesh_gpu_instancing" ) ) ).toEqual( [] );
} );


test( "a mirrored instance is reported once however many instances the asset creates", async () => {
    const { scene } = createScene();
    const received = listenErrors( scene );
    const scale = accessor( new Float32Array( [ 1, 1, 1,  -2, 3, 4 ] ), "VEC3", 3 );
    const asset = await loadAsset( scene, buildInstancingContent( { override: { SCALE: scale } } ) );
    asset.createInstance();
    asset.createInstance();
    asset.createInstance();

    expect( summary( received ).filter( r => r[1].startsWith( "EXT_mesh_gpu_instancing" ) ).length ).toBe( 1 );
} );


test( "mirrored instances in two glTF nodes are reported once each", async () => {
    const { scene } = createScene();
    const received = listenErrors( scene );
    const content = buildInstancingContent( { override: { SCALE: accessor( new Float32Array( [ 1, 1, 1,  -2, 3, 4 ] ), "VEC3", 3 ) } } );
    // 同じ形の 2 つ目のノードを索引 1 で足す
    const first = content.scenes[0].root_nodes[0];
    const second = fakeNode( 1, "instanced2", {
        translation: [ 200, 0, 0 ],
        mesh: first.mesh,
        instancing: { ...first.instancing },
    } );
    content.scenes[0].root_nodes = [ first, second ];
    const asset = await loadAsset( scene, content );
    asset.createInstance();

    const warnings = received.filter( error => error.feature === "EXT_mesh_gpu_instancing mirrored instance" );
    expect( warnings.map( error => error.message.match( /glTF node \d+/ )?.[0] ) )
        .toEqual( [ "glTF node 0", "glTF node 1" ] );
} );


test( "createInstancedNode rejects a model that already uses EXT_mesh_gpu_instancing", async () => {
    const { scene } = createScene();
    const asset = await loadAsset( scene, buildInstancingContent() );
    expect( () => asset.createInstancedNode( 4 ) ).toThrow( /EXT_mesh_gpu_instancing/ );
} );


test( "an EXT_mesh_gpu_instancing node with zero instances draws nothing and is not reported", async () => {
    const { scene } = createScene();
    const received = listenErrors( scene );
    const empty = accessor( new Float32Array( 0 ), "VEC3", 3 );
    const asset = await loadAsset( scene, buildInstancingContent( { override: {
        TRANSLATION: empty, ROTATION: accessor( new Float32Array( 0 ), "VEC4", 4 ), SCALE: empty,
        _COLOR_0: accessor( new Float32Array( 0 ), "VEC3", 3 ), _ID: accessor( new Float32Array( 0 ), "SCALAR", 1 ),
    } } ) );

    expect( collectMeshNodes( asset.createInstance() ) ).toEqual( [] );
    expect( summary( received ) ).toEqual( [] );
} );


// --- KHR_lights_punctual ----------------------------------------------------

/** 点・スポット・平行の 3 光源と不明な種別 1 つを持つ gltf.Content 相当 (lamp ノードは mesh も持つ) */
function buildLightsContent()
{
    const lamp  = fakeNode( 0, "lamp", { translation: [1, 2, 3], light: 0, mesh: fakeMesh( 0, fakeGltfMaterial( 0 ) ) } );
    const spot  = fakeNode( 1, "spot", { light: 1 } );
    const sun   = fakeNode( 2, "sun", { light: 2 } );
    const weird = fakeNode( 3, "weird", { light: 3 } );
    const none  = fakeNode( 4, "none", { light: 9 } );
    const bare  = fakeNode( 5, "bare", { light: 4 } );
    const times = new Float32Array( [ 0, 1 ] );
    const moves = new Float32Array( [ 1, 2, 3,  11, 2, 3 ] );
    return {
        scenes: [ { root_nodes: [ lamp, spot, sun, weird, none, bare ] } ],
        default_scene_index: 0,
        animations: [ {
            name: "slide",
            channels: [ { target: 0, transform: "translation", interpolation: "LINEAR", pointer: null,
                          time: accessor( times, "SCALAR", 1 ), value_data: accessor( moves, "VEC3", 3 ) } ],
        } ],
        skins: [],
        lights: [
            { type: "point", color: [ 1, 0.5, 0.25 ], intensity: 15, range: 12 },
            { type: "spot", intensity: 80, spot: { innerConeAngle: Math.PI / 8, outerConeAngle: Math.PI / 3 } },
            { type: "directional", color: [ 0.2, 0.6, 1 ], intensity: 100000 },
            { type: "area" },
            { type: "spot", color: [ 1, 1 ] },
        ],
        material_variants: [],
    };
}


test( "KHR_lights_punctual nodes become light nodes with the glTF values (radians to degrees, defaults filled)", async () => {
    {
        const { scene } = createScene();
        const received = [];
        scene.viewer.addEventListenerForLog( info => { received.push( info ); } );
        const asset = await loadAsset( scene, buildLightsContent() );
        const instance = asset.createInstance();

        const lamp = asset.getNode( instance, "lamp" );
        expect( lamp ).toBeInstanceOf( PointLight );
        expect( Array.from( lamp.color ) ).toEqual( [ 1, 0.5, 0.25 ] );
        expect( lamp.luminous_intensity ).toBe( 15 );
        expect( lamp.range ).toBe( 12 );
        expect( lamp.getLocalPosition( GeoMath.createVector3() ) ).toEqual( GeoMath.createVector3( [ 1, 2, 3 ] ) );
        expect( collectMeshNodes( lamp ).length ).toBe( 1 );

        const spot = asset.getNode( instance, "spot" );
        expect( spot ).toBeInstanceOf( SpotLight );
        expect( Array.from( spot.color ) ).toEqual( [ 1, 1, 1 ] );
        expect( spot.luminous_intensity ).toBe( 80 );
        expect( spot.range ).toBe( Infinity );
        expect( spot.inner_cone_angle ).toBeCloseTo( 22.5, 9 );
        expect( spot.outer_cone_angle ).toBeCloseTo( 60, 9 );

        const sun = asset.getNode( instance, "sun" );
        expect( sun ).toBeInstanceOf( DirectionalLight );
        expect( sun.illuminance ).toBe( 100000 );

        // 省略した色・光度・spot は仕様の既定値 (壊れた色は無視)
        const bare = asset.getNode( instance, "bare" );
        expect( bare ).toBeInstanceOf( SpotLight );
        expect( Array.from( bare.color ) ).toEqual( [ 1, 1, 1 ] );
        expect( bare.luminous_intensity ).toBe( 1 );
        expect( bare.inner_cone_angle ).toBe( 0 );
        expect( bare.outer_cone_angle ).toBeCloseTo( 45, 9 );

        expect( asset.getNode( instance, "weird" ).constructor ).toBe( Node );
        expect( asset.getNode( instance, "none" ).constructor ).toBe( Node );
        // 未知の種別・無い索引・壊れた色は、それぞれモデルを対象にして通知する
        expect( received.map( info => [ info.code, info.feature, info.target, info.level ] ) ).toEqual( [
            [ "unsupported_feature", 'KHR_lights_punctual type "area"', asset, "warning" ],
            [ "missing_reference", "KHR_lights_punctual light", asset, "warning" ],
            [ "invalid_value", "KHR_lights_punctual color", asset, "warning" ],
        ] );

        // 光源はインスタンス毎に別で、ノードとしてアニメーションに接続できる
        expect( asset.getNode( asset.createInstance(), "lamp" ) ).not.toBe( lamp );
        const updater = new Updater();
        asset.bindAnimation( instance, "slide", updater );
        updater.update( Time.fromNumber( 1 ) );
        expect( lamp.getLocalPosition( GeoMath.createVector3() ) ).toEqual( GeoMath.createVector3( [ 11, 2, 3 ] ) );
    }
} );


test( "vertex attributes the shader does not read and textures WebGL cannot sample are reported for the model", async () => {
    const { scene } = createScene();
    const received = [];
    scene.viewer.addEventListenerForLog( info => { received.push( info ); } );
    const material = fakeGltfMaterial( 0 );
    material.pbrMetallicRoughness.baseColorTexture = {
        texture: { source: { index: 3, image: { width: 4096, height: 16 } },
                   sampler: { magFilter: 1234, minFilter: undefined, wrapS: 10497, wrapT: 10497 } },
        texCoord: 0,
        hasUvTransform: false,
    };
    const uv = accessor( new Float32Array( 6 ), "VEC2", 2 );
    const node = fakeNode( 0, "body", { mesh: fakeMesh( 0, material, { TEXCOORD_0: uv, TEXCOORD_2: uv, _BATCHID: accessor( new Float32Array( 3 ), "SCALAR", 1 ) } ) } );
    const asset = await loadAsset( scene, {
        scenes: [ { root_nodes: [ node ] } ], default_scene_index: 0,
        animations: [], skins: [], lights: [], material_variants: [],
    } );

    expect( received.map( info => [ info.code, info.feature, info.target, info.level ] ) ).toEqual( [
        [ "unsupported_feature", "TEXCOORD_2", asset, "warning" ],
        [ "unsupported_feature", "_BATCHID", asset, "warning" ],
        [ "exceeded_limit", "MAX_TEXTURE_SIZE", asset, "warning" ],
    ] );
    expect( received[2].message ).toContain( "4096x16" );
} );


// 不正な値を知らせるのは glTF を読む gltf.Context (gltf_pbr_material_tests)。ここの glTF は Context を通らない
test( "a glTF sampler with values WebGL does not accept loads with the default sampler", async () => {
    const { scene } = createScene();
    const gl = scene.glenv.context;
    const tex_parameteri = jest.spyOn( gl, "texParameteri" );
    const material = fakeGltfMaterial( 0 );
    material.pbrMetallicRoughness.baseColorTexture = {
        texture: { source: { index: 0, image: { width: 4, height: 4 } },
                   sampler: { magFilter: 1234, minFilter: 5678, wrapS: 42, wrapT: 43 } },
        texCoord: 0,
        hasUvTransform: false,
    };
    const uv = accessor( new Float32Array( 6 ), "VEC2", 2 );
    const node = fakeNode( 0, "body", { mesh: fakeMesh( 0, material, { TEXCOORD_0: uv } ) } );
    await loadAsset( scene, {
        scenes: [ { root_nodes: [ node ] } ], default_scene_index: 0,
        animations: [], skins: [], lights: [], material_variants: [],
    } );

    const params = new Map( tex_parameteri.mock.calls.map( args => [ args[1], args[2] ] ) );
    expect( params.get( gl.TEXTURE_MAG_FILTER ) ).toBe( gl.LINEAR );
    expect( params.get( gl.TEXTURE_MIN_FILTER ) ).toBe( gl.LINEAR_MIPMAP_LINEAR );
    expect( params.get( gl.TEXTURE_WRAP_S ) ).toBe( gl.REPEAT );
    expect( params.get( gl.TEXTURE_WRAP_T ) ).toBe( gl.REPEAT );
} );


test( "MAX_TEXTURE_SIZE is not read from GL while a model loads (Device.limits holds the value read at device creation)", async () => {
    const { scene } = createScene();
    const gl = scene.glenv.context;
    const get_parameter = jest.spyOn( gl, "getParameter" );
    const texture = index => ( {
        texture: { source: { index, image: { width: 4, height: 4 } },
                   sampler: { magFilter: 9729, minFilter: 9729, wrapS: 10497, wrapT: 10497 } },
        texCoord: 0,
        hasUvTransform: false,
    } );
    const material = fakeGltfMaterial( 0 );
    material.pbrMetallicRoughness.baseColorTexture = texture( 0 );
    material.pbrMetallicRoughness.metallicRoughnessTexture = texture( 1 );
    material.emissiveTexture = texture( 2 );
    const uv = accessor( new Float32Array( 6 ), "VEC2", 2 );
    const node = fakeNode( 0, "body", { mesh: fakeMesh( 0, material, { TEXCOORD_0: uv } ) } );
    await loadAsset( scene, {
        scenes: [ { root_nodes: [ node ] } ], default_scene_index: 0,
        animations: [], skins: [], lights: [], material_variants: [],
    } );

    const reads = get_parameter.mock.calls.filter( ( [ name ] ) => name === gl.MAX_TEXTURE_SIZE );
    expect( reads.length ).toBe( 0 );
} );


test( "a texture without an available image is drawn white and reported for the asset", async () => {
    const { scene } = createScene();
    const received = listenErrors( scene );
    const material = fakeGltfMaterial( 0 );
    material.pbrMetallicRoughness.baseColorTexture = {
        // source の無いテクスチャは読み込み側がログに出すので、ここでは画像の中身が無い source にする
        texture: { source: { index: 0, image: null }, sampler: { magFilter: 9729, minFilter: 9729, wrapS: 10497, wrapT: 10497 } },
        texCoord: 0,
        hasUvTransform: false,
    };
    const uv = accessor( new Float32Array( 6 ), "VEC2", 2 );
    const node = fakeNode( 0, "body", { mesh: fakeMesh( 0, material, { TEXCOORD_0: uv } ) } );
    const asset = await loadAsset( scene, {
        scenes: [ { root_nodes: [ node ] } ], default_scene_index: 0,
        animations: [], skins: [], lights: [], material_variants: [],
    } );

    expect( summary( received ) ).toEqual( [ [ "missing_reference", "white texture", asset, "warning" ] ] );
} );


test( "different problems of one asset are each reported, and a repeated problem only the first time", async () => {
    const { scene } = createScene();
    const received = listenErrors( scene );
    const content = buildAnimContent();
    const bogus = { ...content.animations[0].channels[0], transform: "bogus" };
    content.animations[0].channels.push( bogus, bogus );
    content.scenes[0].root_nodes.push( fakeNode( 9, "ortho", { camera: 0 } ) );
    content.cameras = [ { type: "orthographic", orthographic: { xmag: 1, ymag: 1, znear: 0.1, zfar: 10 } } ];
    const asset = await loadAsset( scene, content );
    asset.createInstance();
    asset.createInstance();

    // 同じ code と feature の問題は、アセットにつき 1 回だけログになる
    expect( summary( received ) ).toEqual( [
        [ "unsupported_feature", "animation path bogus", asset, "warning" ],
        [ "unsupported_feature", "camera type orthographic", asset, "warning" ],
    ] );
} );


test( "lights: false keeps KHR_lights_punctual nodes as plain nodes without reporting them", async () => {
    const { scene } = createScene();
    const received = listenErrors( scene );
    const asset = new ModelAsset( scene, new JsonResource( buildLightsContent() ), { lights: false } );
    await asset.load();
    const instance = asset.createInstance();
    expect( asset.getNode( instance, "lamp" ).constructor ).toBe( Node );
    expect( asset.getNode( instance, "spot" ).constructor ).toBe( Node );
    expect( received ).toEqual( [] );
} );


// --- cameras ---------------------------------------------------------------

test( "glTF perspective camera nodes become CameraNode with the glTF values (radians to degrees, infinite far)", async () => {
    const { scene } = createScene();
    const received = listenErrors( scene );
    const nodes = [
        fakeNode( 0, "finite", { translation: [ 1, 2, 3 ], camera: 0 } ),
        fakeNode( 1, "infinite", { camera: 1 } ),
        fakeNode( 2, "ortho", { camera: 2 } ),
        fakeNode( 3, "none", { camera: 9 } ),
    ];
    const asset = await loadAsset( scene, {
        scenes: [ { root_nodes: nodes } ], default_scene_index: 0, animations: [], skins: [], material_variants: [],
        lights: [],
        cameras: [
            { type: "perspective", perspective: { yfov: Math.PI / 3, aspectRatio: 1.5, znear: 0.1, zfar: 500 } },
            { type: "perspective", perspective: { yfov: Math.PI / 4, znear: 2 } },
            { type: "orthographic", orthographic: { xmag: 1, ymag: 1, znear: 0.1, zfar: 10 } },
        ],
    } );
    const instance = asset.createInstance();

    const finite = asset.getNode( instance, "finite" );
    expect( finite ).toBeInstanceOf( CameraNode );
    expect( finite.vertical_fov ).toBeCloseTo( 60, 9 );
    expect( [ finite.aspect_ratio, finite.near, finite.far ] ).toEqual( [ 1.5, 0.1, 500 ] );
    expect( finite.getLocalPosition( GeoMath.createVector3() ) ).toEqual( GeoMath.createVector3( [ 1, 2, 3 ] ) );

    const infinite = asset.getNode( instance, "infinite" );
    expect( infinite.vertical_fov ).toBeCloseTo( 45, 9 );
    expect( [ infinite.aspect_ratio, infinite.near, infinite.far ] ).toEqual( [ undefined, 2, Infinity ] );

    expect( asset.getNode( instance, "ortho" ).constructor ).toBe( Node );
    expect( asset.getNode( instance, "none" ).constructor ).toBe( Node );
    expect( summary( received ) ).toEqual( [ [ "unsupported_feature", "camera type orthographic", asset, "warning" ] ] );
    expect( received[0].message ).toMatch( /orthographic.*not supported/ );

    // カメラはインスタンス毎に別
    expect( asset.getNode( asset.createInstance(), "finite" ) ).not.toBe( finite );

    received.length = 0;
    const lit = await loadAsset( scene, {
        scenes: [ { root_nodes: [ fakeNode( 0, "lit", { camera: 0, light: 0 } ) ] } ], default_scene_index: 0,
        animations: [], skins: [], material_variants: [], lights: [ { type: "point" } ],
        cameras: [ { type: "perspective", perspective: { yfov: 1, znear: 1 } } ],
    } );
    expect( lit.getNode( lit.createInstance(), "lit" ) ).toBeInstanceOf( PointLight );
    expect( summary( received ) ).toEqual( [ [ "unsupported_feature", "KHR_lights_punctual with a camera", lit, "warning" ] ] );
} );


// KHR_animation_pointer の /cameras/{i}/perspective/*: yfov はラジアン → 度。既定値の無い aspectRatio / zfar は glTF に無ければ仕様で無効
test( "KHR_animation_pointer camera channels drive the CameraNode, and aspectRatio / zfar the glTF does not define are ignored", async () => {
    const { scene } = createScene();
    const times = accessor( new Float32Array( [ 0, 1 ] ), "SCALAR", 1 );
    const pointer = ( ptr, values ) => ( { target: undefined, transform: "pointer", interpolation: "LINEAR", pointer: ptr,
                                           time: times, value_data: accessor( new Float32Array( values ), "SCALAR", 1 ) } );
    const content = {
        scenes: [ { root_nodes: [ fakeNode( 0, "finite", { camera: 0 } ), fakeNode( 1, "infinite", { camera: 1 } ), fakeNode( 2, "crossing", { camera: 2 } ) ] } ],
        default_scene_index: 0,
        animations: [ { name: "zoom", channels: [
            pointer( "/cameras/0/perspective/yfov", [ Math.PI / 3, Math.PI / 6 ] ),
            pointer( "/cameras/0/perspective/aspectRatio", [ 1, 2 ] ),
            pointer( "/cameras/0/perspective/znear", [ 0.1, 0.5 ] ),
            pointer( "/cameras/0/perspective/zfar", [ 100, 300 ] ),
            pointer( "/cameras/1/perspective/zfar", [ 100, 300 ] ),
            pointer( "/cameras/1/perspective/aspectRatio", [ 1, 2 ] ),
            // 別々のチャネルの near と far が途中で前後しても、それぞれの値が届く
            pointer( "/cameras/2/perspective/znear", [ 1, 40 ] ),
            pointer( "/cameras/2/perspective/zfar", [ 10, 100 ] ),
        ] } ],
        skins: [], lights: [], material_variants: [],
        cameras: [ { type: "perspective", perspective: { yfov: 1, aspectRatio: 1, znear: 0.1, zfar: 100 } },
                   { type: "perspective", perspective: { yfov: 1, znear: 0.1 } },
                   { type: "perspective", perspective: { yfov: 1, znear: 1, zfar: 10 } } ],
    };
    const asset = await loadAsset( scene, content );
    const instance = asset.createInstance();
    const finite = asset.getNode( instance, "finite" );
    const infinite = asset.getNode( instance, "infinite" );
    const updater = new Updater();
    asset.bindAnimation( instance, "zoom", updater );

    updater.update( Time.fromNumber( 0.5 ) );
    expect( finite.vertical_fov ).toBeCloseTo( 45, 5 );
    expect( finite.aspect_ratio ).toBeCloseTo( 1.5, 6 );
    expect( finite.near ).toBeCloseTo( 0.3, 6 );
    expect( finite.far ).toBeCloseTo( 200, 4 );
    expect( infinite.far ).toBe( Infinity );
    expect( infinite.animation.isBound( "far" ) ).toBe( false );
    expect( infinite.aspect_ratio ).toBeUndefined();
    expect( infinite.animation.isBound( "aspect_ratio" ) ).toBe( false );

    // t = 0.5 で near 20.5、far 55
    const crossing = asset.getNode( instance, "crossing" );
    expect( crossing.near ).toBeCloseTo( 20.5, 4 );
    expect( crossing.far ).toBeCloseTo( 55, 4 );
} );


// --- KHR_materials_variants --------------------------------------------------

/**
 * unlit-test-variants fixture と同じ構成の gltf.Content 相当
 *
 * mesh 0 は材質 0 (橙)、mesh 1 は材質 1 (青)。variant "swapped" は両方を入れ替え、
 * "all-orange" は mesh 1 だけ橙にする (mesh 0 は対応無し)。
 */
function buildVariantsContent()
{
    const orange = fakeGltfMaterial( 0 );
    const blue = fakeGltfMaterial( 1 );
    blue.pbrMetallicRoughness.baseColorFactor = [ 0, 0, 1, 1 ];
    const mesh0 = fakeMesh( 0, orange );
    const mesh1 = fakeMesh( 1, blue );
    mesh0.primitives[0].variant_materials = new Map( [ [ 0, blue ] ] );
    mesh1.primitives[0].variant_materials = new Map( [ [ 0, orange ], [ 1, orange ] ] );
    // mesh 1 は 2 プリミティブ (2 つ目も青 → swapped で橙)
    mesh1.primitives.push( { ...mesh1.primitives[0], variant_materials: new Map( [ [ 0, orange ] ] ) } );
    return {
        scenes: [ { root_nodes: [ fakeNode( 0, "a", { mesh: mesh0 } ), fakeNode( 1, "b", { mesh: mesh1 } ) ] } ],
        default_scene_index: 0,
        animations: [],
        skins: [],
        lights: [],
        material_variants: [ "swapped", "all-orange" ],
    };
}


test( "setMaterialVariant applies the mapped materials, keeps unmapped primitives, and null restores the defaults", async () => {
    const { scene } = createScene();
    const asset = await loadAsset( scene, buildVariantsContent() );
    expect( asset.material_variant_names ).toEqual( [ "swapped", "all-orange" ] );

    const instance = asset.createInstance();
    const a = collectMeshNodes( asset.getNode( instance, "a" ) )[0];
    const [ b, b2 ] = collectMeshNodes( asset.getNode( instance, "b" ) );
    const colour = node => Array.from( node.material.base_color );
    expect( colour( a ) ).toEqual( [ 1, 0, 0, 1 ] );
    expect( colour( b ) ).toEqual( [ 0, 0, 1, 1 ] );
    expect( colour( b2 ) ).toEqual( [ 0, 0, 1, 1 ] );
    const orange = a.material, blue = b.material;

    asset.setMaterialVariant( instance, "swapped" );
    expect( colour( a ) ).toEqual( [ 0, 0, 1, 1 ] );
    expect( colour( b ) ).toEqual( [ 1, 0, 0, 1 ] );
    expect( colour( b2 ) ).toEqual( [ 1, 0, 0, 1 ] );
    // 同じ材質索引は PbrMaterial を共有する (resource_cache で intern)
    expect( a.material ).toBe( blue );
    expect( b.material ).toBe( orange );

    asset.setMaterialVariant( instance, "all-orange" );
    expect( colour( a ) ).toEqual( [ 1, 0, 0, 1 ] );
    expect( colour( b ) ).toEqual( [ 1, 0, 0, 1 ] );
    expect( colour( b2 ) ).toEqual( [ 0, 0, 1, 1 ] );

    asset.setMaterialVariant( instance, null );
    expect( a.material ).toBe( orange );
    expect( b.material ).toBe( blue );
    expect( b2.material ).toBe( blue );

    const other = asset.createInstance();
    asset.setMaterialVariant( instance, "swapped" );
    expect( collectMeshNodes( asset.getNode( other, "a" ) )[0].material ).toBe( orange );
    expect( collectMeshNodes( asset.getNode( other, "b" ) )[1].material ).toBe( blue );
} );


test( "an unknown variant name, a foreign instance and an instanced group are rejected", async () => {
    const { scene } = createScene();
    const asset = await loadAsset( scene, buildVariantsContent() );
    const instance = asset.createInstance();
    expect( () => asset.setMaterialVariant( instance, "winter" ) ).toThrow( /unknown material variant/ );
    expect( () => asset.setMaterialVariant( new Node(), "swapped" ) ).toThrow( /not an instance/ );
    expect( () => asset.setMaterialVariant( asset.createInstancedNode( 2 ), "swapped" ) ).toThrow( /material variants are not supported for instanced models/ );
} );


test( "variants switch the materials of skinned and glTF-instanced mesh nodes too", async () => {
    const skinned = buildSkinContent();
    const orange = fakeGltfMaterial( 0 );
    skinned.scenes[0].root_nodes[0].mesh.primitives[0].variant_materials = new Map( [ [ 0, orange ] ] );
    skinned.material_variants = [ "painted" ];
    const { scene } = createScene();
    const asset = await loadAsset( scene, skinned );
    const instance = asset.createInstance();
    const node = collectMeshNodes( instance )[0];
    expect( node ).toBeInstanceOf( SkinnedMeshNode );
    const plain = node.material;
    asset.setMaterialVariant( instance, "painted" );
    expect( Array.from( node.material.base_color ) ).toEqual( [ 1, 0, 0, 1 ] );
    expect( node.material ).not.toBe( plain );

    const instanced = buildInstancingContent();
    instanced.scenes[0].root_nodes[0].mesh.primitives[0].variant_materials = new Map( [ [ 0, fakeGltfMaterial( 7 ) ] ] );
    instanced.material_variants = [ "painted" ];
    const asset2 = await loadAsset( createScene().scene, instanced );
    const instance2 = asset2.createInstance();
    const instanced_node = asset2.getNode( instance2, "instanced" ).children[0];
    const materialOf = () => instanced_node.levels[0].parts[0].material;
    const before = materialOf();
    asset2.setMaterialVariant( instance2, "painted" );
    expect( Array.from( materialOf().base_color ) ).toEqual( [ 1, 0, 0, 1 ] );
    expect( materialOf() ).not.toBe( before );
    expect( instanced_node._levels[0].slots[0].renderable.material ).toBe( materialOf() );
    asset2.setMaterialVariant( instance2, null );
    expect( materialOf() ).toBe( before );
} );


test( "a variant leaves a glTF-instanced node alone once the level it was made with has been removed", async () => {
    const instanced = buildInstancingContent();
    instanced.scenes[0].root_nodes[0].mesh.primitives[0].variant_materials = new Map( [ [ 0, fakeGltfMaterial( 7 ) ] ] );
    instanced.material_variants = [ "painted" ];
    const { scene } = createScene();
    const asset = await loadAsset( scene, instanced );
    const instance = asset.createInstance();
    const node = asset.getNode( instance, "instanced" ).children[0];

    // 利用者の段を後ろに足してから glTF の段を外すと、利用者の段が段 0 になる
    const own = new PbrMaterial();
    node.addLevel( { geometric_error: 5, parts: [ { mesh: scene.createBoxMesh(), material: own } ] } );
    node.removeLevel( 0 );
    const levels = node.levels;
    asset.setMaterialVariant( instance, "painted" );
    expect( node.levels[0].parts[0].material ).toBe( own );
    expect( node._levels[0].slots[0].renderable.material ).toBe( own );
    expect( node.levels ).toBe( levels );
} );


// --- KHR_animation_pointer ----------------------------------------------------

/** 材質・光源・ノードを pointer で駆動するクリップ "pulse" と、非対応の pointer 1 本を持つ gltf.Content 相当 */
function buildPointerContent()
{
    const times = new Float32Array( [ 0, 1 ] );
    const pointer = ( ptr, values, type, n ) => ( {
        target: undefined, transform: "pointer", interpolation: "LINEAR", pointer: ptr,
        time: accessor( times, "SCALAR", 1 ), value_data: accessor( new Float32Array( values ), type, n ),
    } );
    const lamp = fakeNode( 0, "lamp", { light: 0, mesh: fakeMesh( 0, fakeGltfMaterial( 0 ) ) } );
    const spot = fakeNode( 1, "spot", { light: 1 } );
    return {
        scenes: [ { root_nodes: [ lamp, spot ] } ],
        default_scene_index: 0,
        animations: [ {
            name: "pulse",
            channels: [
                pointer( "/materials/0/pbrMetallicRoughness/baseColorFactor", [ 1, 0, 0, 1,  0, 1, 0, 1 ], "VEC4", 4 ),
                pointer( "/materials/0/pbrMetallicRoughness/roughnessFactor", [ 0.5, 0.1 ], "SCALAR", 1 ),
                pointer( "/extensions/KHR_lights_punctual/lights/0/intensity", [ 10, 30 ], "SCALAR", 1 ),
                pointer( "/extensions/KHR_lights_punctual/lights/1/spot/outerConeAngle", [ Math.PI / 4, Math.PI / 2 ], "SCALAR", 1 ),
                pointer( "/nodes/1/translation", [ 0, 0, 0,  4, 0, 0 ], "VEC3", 3 ),
                pointer( "/materials/0/normalTexture/scale", [ 1, 2 ], "SCALAR", 1 ),
            ],
        } ],
        skins: [],
        lights: [ { type: "point", intensity: 10 }, { type: "spot" } ],
        material_variants: [],
    };
}


test( "KHR_animation_pointer channels drive the shared material, the instance's lights and nodes", async () => {
    const warn = jest.spyOn( console, "warn" ).mockImplementation( () => {} );
    try {
        const { scene } = createScene();
        const asset = await loadAsset( scene, buildPointerContent() );
        expect( warn ).toHaveBeenCalledTimes( 1 );
        expect( warn.mock.calls[0][0] ).toMatch( /normalTexture\/scale/ );

        const instance = asset.createInstance();
        const other = asset.createInstance();
        const lamp = asset.getNode( instance, "lamp" );
        const spot = asset.getNode( instance, "spot" );
        const material = collectMeshNodes( lamp )[0].material;

        const updater = new Updater();
        asset.bindAnimation( instance, "pulse", updater );
        updater.update( Time.fromNumber( 0.5 ) );

        // 材質は線形補間、共有なので他のインスタンスにも効く
        expect( Array.from( material.base_color ).map( v => Math.round( v * 1000 ) / 1000 ) ).toEqual( [ 0.5, 0.5, 0, 1 ] );
        expect( material.roughness ).toBeCloseTo( 0.3, 6 );
        expect( collectMeshNodes( asset.getNode( other, "lamp" ) )[0].material ).toBe( material );

        // 光源は接続したインスタンスのものだけ。角度はラジアンから度へ
        expect( lamp.luminous_intensity ).toBeCloseTo( 20, 6 );
        expect( asset.getNode( other, "lamp" ).luminous_intensity ).toBe( 10 );
        expect( spot.outer_cone_angle ).toBeCloseTo( 67.5, 4 );
        expect( spot.getLocalPosition( GeoMath.createVector3() ) ).toEqual( GeoMath.createVector3( [ 2, 0, 0 ] ) );

        asset.unbindAnimation( instance, updater );
        expect( material.animation.getBoundUpdater( "base_color" ) ).toBeUndefined();
        expect( lamp.animation.getBoundUpdater( "luminous_intensity" ) ).toBeUndefined();
    }
    finally {
        warn.mockRestore();
    }
} );


test( "unbinding one instance keeps the shared material bound to the other instance's updater", async () => {
    const warn = jest.spyOn( console, "warn" ).mockImplementation( () => {} );
    try {
        const { scene } = createScene();
        const asset = await loadAsset( scene, buildPointerContent() );
        const a = asset.createInstance();
        const b = asset.createInstance();
        const material = collectMeshNodes( asset.getNode( a, "lamp" ) )[0].material;
        const updater_a = new Updater();
        const updater_b = new Updater();
        asset.bindAnimation( a, "pulse", updater_a );
        asset.bindAnimation( b, "pulse", updater_b );
        expect( material.animation.getBoundUpdater( "base_color" ) ).toBe( updater_b );

        asset.unbindAnimation( a, updater_a );
        expect( material.animation.getBoundUpdater( "base_color" ) ).toBe( updater_b );
        expect( asset.getNode( b, "lamp" ).animation.getBoundUpdater( "luminous_intensity" ) ).toBe( updater_b );

        // 2 インスタンスを updater_a で接続した後、一方だけを updater_b に再接続して updater_b を解除しても updater_a が残る
        asset.bindAnimation( a, "pulse", updater_a );
        asset.bindAnimation( b, "pulse", updater_a );
        asset.bindAnimation( a, "pulse", updater_b );
        expect( material.animation.getBoundUpdater( "base_color" ) ).toBe( updater_b );
        asset.unbindAnimation( a, updater_b );
        expect( material.animation.getBoundUpdater( "base_color" ) ).toBe( updater_a );
        asset.unbindAnimation( b, updater_a );
        expect( material.animation.getBoundUpdater( "base_color" ) ).toBeUndefined();
    }
    finally {
        warn.mockRestore();
    }
} );


test( "every supported pointer binds and interpolates its parameter (table-driven, midpoint of the keyframes)", async () => {
    const DEG = Math.PI / 180;
    // [pointer, キーフレーム 0 と 1 の値, accessor 型, 読み出し, 期待値 (時刻 0.5)]
    const cases = [
        [ "/materials/0/pbrMetallicRoughness/baseColorFactor", [ 1, 0, 0, 1,  0, 0, 1, 1 ], "VEC4", m => Array.from( m.material.base_color ), [ 0.5, 0, 0.5, 1 ] ],
        [ "/materials/0/pbrMetallicRoughness/metallicFactor", [ 0, 1 ], "SCALAR", m => m.material.metallic, 0.5 ],
        [ "/materials/0/pbrMetallicRoughness/roughnessFactor", [ 1, 0 ], "SCALAR", m => m.material.roughness, 0.5 ],
        [ "/materials/0/emissiveFactor", [ 0, 0, 0,  1, 2, 3 ], "VEC3", m => Array.from( m.material.emissive ), [ 0.5, 1, 1.5 ] ],
        [ "/materials/0/alphaCutoff", [ 0.5, 0.9 ], "SCALAR", m => m.material.alpha_cutoff, 0.7 ],
        [ "/materials/0/extensions/KHR_materials_emissive_strength/emissiveStrength", [ 1, 5 ], "SCALAR", m => m.material.emissive_strength, 3 ],
        [ "/materials/0/extensions/KHR_materials_ior/ior", [ 1.5, 2.5 ], "SCALAR", m => m.material.ior, 2 ],
        [ "/materials/0/extensions/KHR_materials_specular/specularFactor", [ 1, 0 ], "SCALAR", m => m.material.specular, 0.5 ],
        [ "/materials/0/extensions/KHR_materials_specular/specularColorFactor", [ 1, 1, 1,  0, 0, 0 ], "VEC3", m => Array.from( m.material.specular_color ), [ 0.5, 0.5, 0.5 ] ],
        [ "/materials/0/extensions/KHR_materials_diffuse_roughness/diffuseRoughnessFactor", [ 0, 1 ], "SCALAR", m => m.material.diffuse_roughness, 0.5 ],
        [ "/materials/0/extensions/KHR_materials_transmission/transmissionFactor", [ 0, 1 ], "SCALAR", m => m.material.transmission, 0.5 ],
        [ "/materials/0/extensions/KHR_materials_dispersion/dispersion", [ 0, 1 ], "SCALAR", m => m.material.dispersion, 0.5 ],
        [ "/extensions/KHR_lights_punctual/lights/0/color", [ 1, 1, 1,  0, 0, 0 ], "VEC3", m => Array.from( m.point.color ), [ 0.5, 0.5, 0.5 ] ],
        [ "/extensions/KHR_lights_punctual/lights/0/intensity", [ 0, 100 ], "SCALAR", m => m.point.luminous_intensity, 50 ],
        [ "/extensions/KHR_lights_punctual/lights/0/range", [ 10, 30 ], "SCALAR", m => m.point.range, 20 ],
        [ "/extensions/KHR_lights_punctual/lights/1/spot/innerConeAngle", [ 0, 20 * DEG ], "SCALAR", m => m.spot.inner_cone_angle, 10 ],
        [ "/extensions/KHR_lights_punctual/lights/1/spot/outerConeAngle", [ 40 * DEG, 80 * DEG ], "SCALAR", m => m.spot.outer_cone_angle, 60 ],
        [ "/extensions/KHR_lights_punctual/lights/2/intensity", [ 0, 1000 ], "SCALAR", m => m.sun.illuminance, 500 ],
        [ "/nodes/0/translation", [ 0, 0, 0,  2, 4, 6 ], "VEC3", m => Array.from( m.lamp.getLocalPosition( GeoMath.createVector3() ) ), [ 1, 2, 3 ] ],
        [ "/nodes/0/scale", [ 1, 1, 1,  3, 3, 3 ], "VEC3", m => Array.from( m.lamp.getLocalScale( GeoMath.createVector3() ) ), [ 2, 2, 2 ] ],
        [ "/nodes/0/rotation", [ 0, 0, 0, 1,  0, 0, 1, 0 ], "VEC4", m => Array.from( m.lamp.getLocalQuaternion( GeoMath.createVector4() ) ), [ 0, 0, Math.SQRT1_2, Math.SQRT1_2 ] ],
    ];
    for ( const [ ptr, values, type, read, expected ] of cases ) {
        const content = buildPointerContent();
        content.animations[0].channels = [ {
            target: undefined, transform: "pointer", interpolation: "LINEAR", pointer: ptr,
            time: accessor( new Float32Array( [ 0, 1 ] ), "SCALAR", 1 ),
            value_data: accessor( new Float32Array( values ), type, values.length / 2 ),
        } ];
        content.scenes[0].root_nodes.push( fakeNode( 2, "sun", { light: 2 } ) );
        content.lights.push( { type: "directional" } );
        const { scene } = createScene();
        const asset = await loadAsset( scene, content );
        const instance = asset.createInstance();
        const lamp = asset.getNode( instance, "lamp" );
        const model = { lamp, point: lamp, spot: asset.getNode( instance, "spot" ), sun: asset.getNode( instance, "sun" ),
                        material: collectMeshNodes( lamp )[0].material };
        const updater = new Updater();
        asset.bindAnimation( instance, "pulse", updater );
        updater.update( Time.fromNumber( 0.5 ) );
        const actual = read( model );
        if ( Array.isArray( expected ) ) {
            expected.forEach( ( v, i ) => expect( [ ptr, actual[i] ] ).toEqual( [ ptr, expect.closeTo( v, 4 ) ] ) );
        }
        else {
            expect( [ ptr, actual ] ).toEqual( [ ptr, expect.closeTo( expected, 4 ) ] );
        }
    }
} );


test( "pointers that do not fit the target are skipped: wrong accessor type, and spot angles on a point light", async () => {
    const warn = jest.spyOn( console, "warn" ).mockImplementation( () => {} );
    try {
        const content = buildPointerContent();
        content.animations[0].channels = [
            { target: undefined, transform: "pointer", interpolation: "LINEAR", pointer: "/materials/0/pbrMetallicRoughness/baseColorFactor",
              time: accessor( new Float32Array( [ 0, 1 ] ), "SCALAR", 1 ), value_data: accessor( new Float32Array( [ 1, 0, 0,  0, 1, 0 ] ), "VEC3", 3 ) },
            { target: undefined, transform: "pointer", interpolation: "LINEAR", pointer: "/extensions/KHR_lights_punctual/lights/0/spot/outerConeAngle",
              time: accessor( new Float32Array( [ 0, 1 ] ), "SCALAR", 1 ), value_data: accessor( new Float32Array( [ 0, 1 ] ), "SCALAR", 1 ) },
        ];
        const { scene } = createScene();
        const asset = await loadAsset( scene, content );
        expect( warn ).toHaveBeenCalledTimes( 1 );
        expect( warn.mock.calls[0][0] ).toMatch( /accessor type/ );

        const instance = asset.createInstance();
        const lamp = asset.getNode( instance, "lamp" );
        const material = collectMeshNodes( lamp )[0].material;
        const updater = new Updater();
        asset.bindAnimation( instance, "pulse", updater );
        updater.update( Time.fromNumber( 1 ) );
        expect( Array.from( material.base_color ) ).toEqual( [ 1, 0, 0, 1 ] );
        expect( lamp.animation.isBound( "luminous_intensity" ) ).toBe( false );
    }
    finally {
        warn.mockRestore();
    }
} );


// 角度は値と接線の両方を度へ換算する。真偽値は 3 つ組の値だけを段階で使う (接線の 255 は無視される)
test( "CUBICSPLINE pointer channels convert the tangents of angles and step booleans on the key values", async () => {
    const { scene } = createScene();
    const times = accessor( new Float32Array( [ 0, 1 ] ), "SCALAR", 1 );
    const spot = fakeNode( 1, "spot", { light: 0 } );
    const content = {
        scenes: [ { root_nodes: [ spot ] } ],
        default_scene_index: 0,
        animations: [ {
            name: "cubic",
            channels: [
                // outerConeAngle = (π/2) t³ ラジアン: キー 0 は値 0・出接線 0、キー 1 は入接線 3π/2・値 π/2
                { target: undefined, transform: "pointer", interpolation: "CUBICSPLINE", pointer: "/extensions/KHR_lights_punctual/lights/0/spot/outerConeAngle",
                  time: times, value_data: accessor( new Float32Array( [ 0, 0, 0,  3 * Math.PI / 2, Math.PI / 2, 0 ] ), "SCALAR", 1 ) },
                { target: undefined, transform: "pointer", interpolation: "CUBICSPLINE", pointer: "/nodes/1/extensions/KHR_node_visibility/visible",
                  time: times, value_data: accessor( new Uint8Array( [ 255, 0, 255,  0, 255, 0 ] ), "SCALAR", 1, 5121 ) },
            ],
        } ],
        skins: [], lights: [ { type: "spot" } ], material_variants: [],
    };
    const warn = jest.spyOn( console, "warn" ).mockImplementation( () => {} );
    const asset = await loadAsset( scene, content );
    expect( warn ).not.toHaveBeenCalled();
    warn.mockRestore();
    const instance = asset.createInstance();
    const light = asset.getNode( instance, "spot" );
    const updater = new Updater();
    asset.bindAnimation( instance, "cubic", updater );

    updater.update( Time.fromNumber( 0.5 ) );
    expect( light.outer_cone_angle ).toBeCloseTo( 90 / 8, 4 );
    expect( light.visible ).toBe( false );
    updater.update( Time.fromNumber( 1 ) );
    expect( light.outer_cone_angle ).toBeCloseTo( 90, 4 );
    expect( light.visible ).toBe( true );
} );


test( "the shared material stays bound until every instance bound with the same updater is unbound", async () => {
    const warn = jest.spyOn( console, "warn" ).mockImplementation( () => {} );
    try {
        const { scene } = createScene();
        const asset = await loadAsset( scene, buildPointerContent() );
        const a = asset.createInstance();
        const b = asset.createInstance();
        const material = collectMeshNodes( asset.getNode( a, "lamp" ) )[0].material;
        const updater = new Updater();
        asset.bindAnimation( a, "pulse", updater );
        asset.bindAnimation( b, "pulse", updater );

        asset.unbindAnimation( a, updater );
        expect( material.animation.getBoundUpdater( "base_color" ) ).toBe( updater );
        expect( material.animation.getBoundUpdater( "roughness" ) ).toBe( updater );
        expect( asset.getNode( a, "lamp" ).animation.getBoundUpdater( "luminous_intensity" ) ).toBeUndefined();
        expect( asset.getNode( b, "lamp" ).animation.getBoundUpdater( "luminous_intensity" ) ).toBe( updater );

        asset.unbindAnimation( b, updater );
        expect( material.animation.getBoundUpdater( "base_color" ) ).toBeUndefined();
        expect( material.animation.getBoundUpdater( "roughness" ) ).toBeUndefined();

        // 数え終わった後にもう一度接続して外すと、1 回で外れる
        asset.bindAnimation( a, "pulse", updater );
        asset.unbindAnimation( a, updater );
        expect( material.animation.getBoundUpdater( "base_color" ) ).toBeUndefined();
    }
    finally {
        warn.mockRestore();
    }
} );


// --- KHR_node_visibility ----------------------------------------------------

test( "a node with KHR_node_visibility visible: false becomes a hidden scene node, so its subtree is not drawn", async () => {
    const { scene } = createScene();
    const shown = fakeNode( 0, "shown", { mesh: fakeMesh( 0, fakeGltfMaterial( 0 ) ) } );
    const hidden_child = fakeNode( 2, "hidden-child", { mesh: fakeMesh( 1, fakeGltfMaterial( 0 ) ) } );
    const hidden = fakeNode( 1, "hidden", { visible: false, children: [ hidden_child ] } );
    const asset = await loadAsset( scene, { scenes: [ { root_nodes: [ shown, hidden ] } ], default_scene_index: 0, animations: [], skins: [], lights: [], material_variants: [] } );
    const instance = asset.createInstance();
    expect( asset.getNode( instance, "shown" ).visible ).toBe( true );
    expect( asset.getNode( instance, "hidden" ).visible ).toBe( false );
    // 子は自分のフラグは真のまま、親が非表示なので描かれない
    expect( asset.getNode( instance, "hidden-child" ).visible ).toBe( true );
    expect( asset.getNode( instance, "hidden-child" ).getWorldVisible() ).toBe( false );
    scene.addNode( instance );
    const renderables = [];
    instance._collectRenderables( renderables, null );
    expect( renderables.length ).toBe( 1 );
} );


test( "a KHR_animation_pointer channel on visible steps the node between hidden and shown (unsigned byte output)", async () => {
    const { scene } = createScene();
    const times = new Float32Array( [ 0, 1 ] );
    const blue = fakeNode( 1, "blue", { visible: false, mesh: fakeMesh( 0, fakeGltfMaterial( 0 ) ) } );
    const content = {
        scenes: [ { root_nodes: [ fakeNode( 0, "orange" ), blue ] } ],
        default_scene_index: 0,
        animations: [ {
            name: "blink",
            channels: [ {
                target: undefined, transform: "pointer", interpolation: "STEP", pointer: "/nodes/1/extensions/KHR_node_visibility/visible",
                time: accessor( times, "SCALAR", 1 ), value_data: accessor( new Uint8Array( [ 0, 255 ] ), "SCALAR", 1, 5121 ),
            } ],
        }, {
            // 仕様違反の LINEAR 宣言でも真偽値は段階で切り替える
            name: "linear",
            channels: [ {
                target: undefined, transform: "pointer", interpolation: "LINEAR", pointer: "/nodes/1/extensions/KHR_node_visibility/visible",
                time: accessor( times, "SCALAR", 1 ), value_data: accessor( new Uint8Array( [ 1, 0 ] ), "SCALAR", 1, 5121 ),
            } ],
        } ],
        skins: [], lights: [], material_variants: [],
    };
    const warn = jest.spyOn( console, "warn" ).mockImplementation( () => {} );
    const asset = await loadAsset( scene, content );
    expect( warn.mock.calls.map( c => c[0] ) ).toEqual( [] );
    warn.mockRestore();
    const instance = asset.createInstance();
    const node = asset.getNode( instance, "blue" );
    expect( node.visible ).toBe( false );

    const updater = new Updater();
    asset.bindAnimation( instance, "blink", updater );
    updater.update( Time.fromNumber( 0.5 ) );
    expect( node.visible ).toBe( false );
    updater.update( Time.fromNumber( 1 ) );
    expect( node.visible ).toBe( true );
    updater.update( Time.fromNumber( 2 ) );
    expect( node.visible ).toBe( true );
    updater.update( Time.fromNumber( 0 ) );
    expect( node.visible ).toBe( false );
    asset.unbindAnimation( instance, updater );
    expect( node.animation.getBoundUpdater( "visible" ) ).toBeUndefined();

    const linear = new Updater();
    asset.bindAnimation( instance, "linear", linear );
    linear.update( Time.fromNumber( 0.5 ) );
    expect( node.visible ).toBe( true );
    linear.update( Time.fromNumber( 1 ) );
    expect( node.visible ).toBe( false );
} );


test( "a rotation channel with normalized short output (KHR_mesh_quantization) is decoded to unit quaternions", async () => {
    const { scene } = createScene();
    const content = buildAnimContent();
    // Z 軸 0 度 → 90 度を SHORT normalized で: (0, 0, sin45, cos45) ≈ 0.7071 → 23170 / 32767
    const q = Math.round( Math.SQRT1_2 * 32767 );
    const rotations = { ...accessor( new Int16Array( [ 0, 0, 0, 32767,  0, 0, q, q ] ), "VEC4", 4, 5122 ), normalized: true };
    const times = accessor( new Float32Array( [ 0, 1 ] ), "SCALAR", 1 );
    content.animations[0].channels = [ { target: 1, transform: "rotation", interpolation: "LINEAR", pointer: null, time: times, value_data: rotations } ];
    const asset = await loadAsset( scene, content );
    const instance = asset.createInstance();
    const updater = new Updater();
    asset.bindAnimation( instance, "spin", updater );
    updater.update( Time.fromNumber( 1 ) );
    const quat = asset.getNode( instance, "arm" ).getLocalQuaternion( GeoMath.createVector4() );
    expect( quat[2] ).toBeCloseTo( Math.SQRT1_2, 4 );
    expect( quat[3] ).toBeCloseTo( Math.SQRT1_2, 4 );
} );


test( "glTF light and camera values outside the schema keep the defaults and are reported as invalid_value", async () => {
    const { scene } = createScene();
    const received = listenErrors( scene );
    const asset = await loadAsset( scene, {
        scenes: [ { root_nodes: [ fakeNode( 0, "lamp", { light: 0 } ), fakeNode( 1, "spot", { light: 1 } ), fakeNode( 2, "cam", { camera: 0 } ) ] } ],
        default_scene_index: 0, animations: [], skins: [], material_variants: [],
        lights: [
            { type: "point", intensity: -1, range: 0 },
            { type: "spot", intensity: "bright", spot: { innerConeAngle: 1, outerConeAngle: 2 } },
        ],
        cameras: [ { type: "perspective", perspective: { aspectRatio: -1, znear: 0, zfar: -5 } } ],
    } );
    const instance = asset.createInstance();

    const lamp = asset.getNode( instance, "lamp" );
    expect( [ lamp.luminous_intensity, lamp.range ] ).toEqual( [ 1, Infinity ] );
    const spot = asset.getNode( instance, "spot" );
    expect( spot.luminous_intensity ).toBe( 1 );
    // outer (2 rad) は π/2 を超えるので既定の π/4。inner (1 rad) はその outer 以上になるので既定の 0
    expect( spot.outer_cone_angle ).toBeCloseTo( 45, 9 );
    expect( spot.inner_cone_angle ).toBe( 0 );
    const cam = asset.getNode( instance, "cam" );
    expect( [ cam.vertical_fov, cam.aspect_ratio, cam.near, cam.far ] ).toEqual( [ 46, undefined, 1, Infinity ] );

    expect( summary( received ) ).toEqual( [
        [ "invalid_value", "KHR_lights_punctual intensity", asset, "warning" ],
        [ "invalid_value", "KHR_lights_punctual range", asset, "warning" ],
        [ "invalid_value", "KHR_lights_punctual intensity", asset, "warning" ],
        [ "invalid_value", "KHR_lights_punctual spot.outerConeAngle", asset, "warning" ],
        [ "invalid_value", "KHR_lights_punctual spot.innerConeAngle", asset, "warning" ],
        [ "invalid_value", "camera yfov", asset, "warning" ],
        [ "invalid_value", "camera znear", asset, "warning" ],
        [ "invalid_value", "camera zfar", asset, "warning" ],
        [ "invalid_value", "camera aspectRatio", asset, "warning" ],
    ] );
} );


test( "after dispose, the methods that use the model throw and unbindAnimation still detaches the clip", async () => {
    const { scene } = createScene();
    const asset = await loadAsset( scene, buildLightsContent() );
    const instance = asset.createInstance();
    const updater = new Updater();
    asset.bindAnimation( instance, "slide", updater );

    asset.dispose();

    expect( () => asset.getAnimationDuration( "slide" ) ).toThrow( "disposed" );
    expect( () => asset.setMaterialVariant( instance, null ) ).toThrow( "disposed" );
    expect( () => asset.getNode( instance, "lamp" ) ).toThrow( "disposed" );
    expect( () => asset.bindAnimation( instance, "slide", new Updater() ) ).toThrow( "disposed" );
    expect( () => asset.unbindAnimation( instance, updater ) ).not.toThrow();
} );


test( "8-bit glTF indices are widened to 16 bits once per accessor and the mesh draws them from the start", async () => {
    const { scene, stub } = createScene();
    const indices = accessor( new Uint8Array( [ 2, 1, 0, 0, 1, 2 ] ), "SCALAR", 1, 5121 );
    const mesh = fakeMesh( 0, null );
    mesh.primitives[0].indices = indices;
    const content = { scenes: [ { root_nodes: [ fakeNode( 0, "tri", { mesh } ) ] } ], default_scene_index: 0,
                      animations: [], skins: [], lights: [], material_variants: [] };
    const asset = await loadAsset( scene, content );
    const node = collectMeshNodes( asset.createInstance() )[0];

    const index_data = node.mesh._index_data;
    expect( index_data.type ).toBe( Mesh.ComponentType.UNSIGNED_SHORT );
    expect( index_data.num_indices ).toBe( 6 );
    expect( index_data.byte_offset ).toBe( 0 );
    // 値は元の 8 bit のインデックスのまま
    const upload = stub.calls.filter( c => c.name === "bufferSubData" || c.name === "bufferData" )
                             .map( c => c.args.find( a => a instanceof Uint16Array ) ).find( a => a !== undefined );
    expect( Array.from( upload ) ).toEqual( [ 2, 1, 0, 0, 1, 2 ] );
} );


/** body を待つ間に、8 bit の配列から 16 bit の配列を作った (インデックスを広げた) 回数 */
async function countWidenings( body )
{
    const Original = globalThis.Uint16Array;
    let count = 0;
    globalThis.Uint16Array = class extends Original {
        constructor( ...args ) { super( ...args ); if ( args[0] instanceof Uint8Array ) ++count; }
    };
    try {
        const result = await body();
        return { result, count };
    }
    finally {
        globalThis.Uint16Array = Original;
    }
}


/** device が作るバッファへ最後に書いた値 */
function recordBufferWrites( device )
{
    const written = new Map();
    const create = device.createBuffer.bind( device );
    device.createBuffer = ( ...args ) => {
        const buffer = create( ...args );
        const write = buffer.write.bind( buffer );
        buffer.write = ( data, ...rest ) => { written.set( buffer, Array.from( data ) ); write( data, ...rest ); };
        return buffer;
    };
    return written;
}


/** 同じ 8 bit のインデックスのアクセサ [2, 0, 1] を、modes の描画モードのプリミティブで順に読む */
async function loadSharedByteIndices( scene, modes )
{
    const indices = accessor( new Uint8Array( [ 2, 0, 1 ] ), "SCALAR", 1, 5121 );
    const mesh = fakeMesh( 0, null );
    mesh.primitives = modes.map( mode => ( { ...mesh.primitives[0], mode, indices } ) );
    const content = { scenes: [ { root_nodes: [ fakeNode( 0, "shared", { mesh } ) ] } ], default_scene_index: 0,
                      animations: [], skins: [], lights: [], material_variants: [] };
    const asset = await loadAsset( scene, content );
    return collectMeshNodes( asset.createInstance() ).map( node => node.mesh );
}


test( "a second TRIANGLES primitive on the same 8-bit index accessor reuses the widened indices without widening again", async () => {
    const { scene } = createScene();
    const { result: meshes, count } = await countWidenings( () => loadSharedByteIndices( scene, [ 4, 4 ] ) );
    expect( meshes ).toHaveLength( 2 );
    expect( meshes[1]._index_data.mesh_buffer ).toBe( meshes[0]._index_data.mesh_buffer );
    expect( count ).toBe( 1 );
} );


test( "an 8-bit indexed LINE_LOOP draws the LINE_STRIP that closes its indices, also when the accessor was widened before", async () => {
    const { scene } = createScene();
    const written = recordBufferWrites( scene.glenv.device );
    const { result: meshes, count } = await countWidenings( () => loadSharedByteIndices( scene, [ 4, 2 ] ) );
    const loop = meshes[1];
    expect( loop._draw_mode ).toBe( Mesh.DrawMode.LINE_STRIP );
    expect( loop._index_data.type ).toBe( Mesh.ComponentType.UNSIGNED_SHORT );
    expect( written.get( loop._index_data.mesh_buffer.buffer ) ).toEqual( [ 2, 0, 1, 2 ] );
    // TRIANGLES の分と、LINE_LOOP が並べ直すために読む分
    expect( count ).toBe( 2 );
} );
