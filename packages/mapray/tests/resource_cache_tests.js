// PbrMaterial の intern 経路のユニットテスト。
//
// glTF モデルの material 値は (コンテナ, material 索引) 単位で Scene の
// ResourceCache に intern され、shader variant のプログラムはキー文字列単位で
// Scene 全体で共有される。この同一性が壊れると、値の共有 (メモリ) と
// プログラムの使い回し (コンパイル回数) の両方が静かに退行する。
import { createGLStub, StubTexture, StubRenderbuffer, StubFramebuffer } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub } from "./mocks/glenv-stub.js";

global.WebGLTexture      = StubTexture;
global.WebGLRenderbuffer = StubRenderbuffer;
global.WebGLFramebuffer  = StubFramebuffer;

import PbrMaterial from "../dist/es/PbrMaterial";
import ResourceCache from "../dist/es/ResourceCache";
import ModelContainer from "../dist/es/ModelContainer";
import ModelPipeline from "../dist/es/ModelPipeline";
import Material from "../dist/es/gltf/Material";
import { RenderPass, RenderState, TextureFormat } from "../dist/es/gpu/index";


// --- ヘルパー ---------------------------------------------------------

/** gltf.Material 構築用の最小 Context モック */
function createContextMock( gjson )
{
    return {
        gjson,
        addTextureInfo() {},
        extractUsedExtensions( extensions ) { return extensions; },
    };
}


/** POSITION だけを持つ最小のアクセサ (gltf.Accessor 相当) */
function positionAccessor()
{
    return {
        normalized: false,
        byteOffset: 0,
        componentType: 5126,   // FLOAT
        type: "VEC3",
        count: 3,
        min: [0, 0, 0],
        max: [1, 1, 1],
        bufferView: {
            byteOffset: 0,
            byteStride: 12,
            buffer: { binary: new ArrayBuffer( 36 ) },
        },
    };
}


/** 3 頂点の FLOAT の accessor。位置以外の属性に使う (境界を持たない) */
function floatAccessor( type, components )
{
    return {
        normalized: false,
        byteOffset: 0,
        componentType: 5126,   // FLOAT
        type,
        count: 3,
        min: null,
        max: null,
        bufferView: {
            byteOffset: 0,
            byteStride: 4 * components,
            buffer: { binary: new ArrayBuffer( 12 * components ) },
        },
    };
}


/** gltf.Primitive 相当 (Builder が読む分だけ) */
function gltfPrimitive( material )
{
    return {
        mode: 4,   // TRIANGLES
        attributes: { POSITION: positionAccessor() },
        indices: null,
        material,
    };
}


/** gltf.Content 相当。primitives を 1 ノードのシーンに包む */
function gltfContent( primitives )
{
    return {
        scenes: [ {
            name: "scene",
            root_nodes: [ {
                matrix: null,
                children: [],
                mesh: { primitives },
            } ],
        } ],
        default_scene_index: 0,
    };
}


/** ModelContainer が要求する分だけの Scene モック (resource_cache は共有できる) */
function createSceneMock( resource_cache = new ResourceCache() )
{
    const stub = createGLStub();
    return {
        glenv: createGLEnvStub( stub ),
        viewer: {},
        pbr_quality: "full",
        resource_cache,
    };
}


// --- PbrMaterial の既定値 ----------------------------------------------

test( "PbrMaterial defaults match the glTF 2.0 material defaults", () => {
    const mat = new PbrMaterial();

    expect( Array.from( mat.base_color ) ).toEqual( [1, 1, 1, 1] );
    expect( mat.metallic ).toBe( 1.0 );
    expect( mat.roughness ).toBe( 1.0 );
    expect( Array.from( mat.emissive ) ).toEqual( [0, 0, 0] );
    expect( mat.alpha_mode ).toBe( PbrMaterial.AlphaMode.OPAQUE );
    expect( mat.alpha_cutoff ).toBe( 0.5 );
    expect( mat.double_sided ).toBe( false );

    expect( mat.base_color_texture ).toBeNull();
    expect( mat.metallic_roughness_texture ).toBeNull();
    expect( mat.normal_texture ).toBeNull();
    expect( mat.occlusion_texture ).toBeNull();
    expect( mat.emissive_texture ).toBeNull();

    expect( mat.unlit ).toBe( false );
    expect( mat.emissive_strength ).toBe( 1.0 );
    expect( mat.emissive_exposure_weight ).toBe( 0.0 );
    expect( mat.ior ).toBe( 1.5 );
    expect( mat.specular ).toBe( 1.0 );
    expect( Array.from( mat.specular_color ) ).toEqual( [1, 1, 1] );

    expect( mat.clearcoat ).toBeUndefined();
    expect( mat.sheen ).toBeUndefined();
    expect( mat.iridescence ).toBeUndefined();
} );


test( "PbrMaterial setters update values and copy vectors", () => {
    const mat = new PbrMaterial();

    const color = [0.5, 0.25, 0.125, 1.0];
    mat.setBaseColor( color );
    expect( Array.from( mat.base_color ) ).toEqual( color );
    expect( mat.base_color ).not.toBe( color );   // 参照を持ち込まない

    mat.setMetallic( 0.25 );
    mat.setRoughness( 0.75 );
    mat.setAlphaMode( PbrMaterial.AlphaMode.MASK );
    mat.setAlphaCutoff( 0.75 );
    mat.setDoubleSided( true );

    expect( mat.metallic ).toBe( 0.25 );
    expect( mat.roughness ).toBe( 0.75 );
    expect( mat.alpha_mode ).toBe( "MASK" );
    expect( mat.alpha_cutoff ).toBe( 0.75 );
    expect( mat.double_sided ).toBe( true );
} );


// --- ResourceCache -----------------------------------------------------

test( "internPbrMaterial returns one instance per (container, index)", () => {
    const cache = new ResourceCache();
    const container_a = {};
    const container_b = {};

    let calls = 0;
    const factory = () => { ++calls; return new PbrMaterial(); };

    const a0 = cache.internPbrMaterial( container_a, 0, factory );
    expect( cache.internPbrMaterial( container_a, 0, factory ) ).toBe( a0 );
    expect( calls ).toBe( 1 );   // 2 回目は factory を呼ばない

    // 別 index / 別 container は別インスタンス
    expect( cache.internPbrMaterial( container_a, 1, factory ) ).not.toBe( a0 );
    expect( cache.internPbrMaterial( container_b, 0, factory ) ).not.toBe( a0 );
    expect( calls ).toBe( 3 );
} );


test( "internProgram returns one instance per key", () => {
    const cache = new ResourceCache();

    let calls = 0;
    const factory = () => { ++calls; return { program: calls }; };

    const p = cache.internProgram( "key_a", factory );
    expect( cache.internProgram( "key_a", factory ) ).toBe( p );
    expect( calls ).toBe( 1 );

    expect( cache.internProgram( "key_b", factory ) ).not.toBe( p );
    expect( calls ).toBe( 2 );
} );


test( "internProgram remembers a failing key and rethrows without calling the factory again", () => {
    const cache = new ResourceCache();

    let calls = 0;
    const error = new Error( "Failed to link shader objects" );
    const factory = () => { ++calls; throw error; };

    const caught = [];
    for ( let i = 0; i < 2; ++i ) {
        try { cache.internProgram( "bad", factory ); }
        catch ( e ) { caught.push( e ); }
    }
    expect( caught.length ).toBe( 2 );
    expect( caught[0] ).toBe( error );   // 同じ例外オブジェクト
    expect( caught[1] ).toBe( error );
    expect( calls ).toBe( 1 );           // 2 回目は factory (= link) を呼ばない

    // 別 key は影響を受けない
    let good_calls = 0;
    const good = cache.internProgram( "good", () => { ++good_calls; return {}; } );
    expect( cache.internProgram( "good", () => { ++good_calls; return {}; } ) ).toBe( good );
    expect( good_calls ).toBe( 1 );
} );


// --- ModelContainer 経由の intern --------------------------------------

test( "primitives sharing a glTF material index share one PbrMaterial", () => {
    const gjson = {
        materials: [
            { pbrMetallicRoughness: { metallicFactor: 0.25, roughnessFactor: 0.75 } },
            { alphaMode: "MASK", alphaCutoff: 0.75, doubleSided: true },
        ],
    };
    const ctx = createContextMock( gjson );

    // 実際のローダと同様、同じ索引でも primitive ごとに別の gltf.Material が作られる
    const content = gltfContent( [
        gltfPrimitive( new Material( ctx, 0 ) ),
        gltfPrimitive( new Material( ctx, 0 ) ),
        gltfPrimitive( new Material( ctx, 1 ) ),
        gltfPrimitive( null ),
        gltfPrimitive( null ),
    ] );

    const scene = createSceneMock();
    const container = new ModelContainer( scene, content );
    const prims = container.createPrimitives();

    expect( prims ).toHaveLength( 5 );

    // 同じ material 索引 → 同一 PbrMaterial インスタンス
    expect( prims[0].properties ).toBeInstanceOf( PbrMaterial );
    expect( prims[1].properties ).toBe( prims[0].properties );
    expect( prims[0].properties.metallic ).toBe( 0.25 );
    expect( prims[0].properties.roughness ).toBe( 0.75 );

    // 別の material 索引 → 別インスタンス
    expect( prims[2].properties ).not.toBe( prims[0].properties );
    expect( prims[2].properties.alpha_mode ).toBe( "MASK" );
    expect( prims[2].properties.double_sided ).toBe( true );

    // material 未指定は glTF の既定マテリアルとしてコンテナ内で共有
    expect( prims[3].properties ).toBe( prims[4].properties );
    expect( prims[3].properties.metallic ).toBe( 1.0 );

    // createPrimitives を呼び直しても同じインスタンスを参照する
    expect( container.createPrimitives()[0].properties ).toBe( prims[0].properties );
} );


test( "another container gets its own PbrMaterial but shares the shader program", () => {
    const gjson = { materials: [ { pbrMetallicRoughness: { metallicFactor: 0.25 } } ] };

    const make_content = () =>
        gltfContent( [ gltfPrimitive( new Material( createContextMock( gjson ), 0 ) ) ] );

    const scene = createSceneMock();
    const prims_a = new ModelContainer( scene, make_content() ).createPrimitives();
    const prims_b = new ModelContainer( scene, make_content() ).createPrimitives();

    // 値は container 単位 (共有すると片方の setXxx がもう片方に波及する)
    expect( prims_b[0].properties ).not.toBe( prims_a[0].properties );

    // プログラムは variant キー単位で Scene 全体共有
    expect( prims_b[0].material ).toBe( prims_a[0].material );
} );


test( "one program per shader variant and one shared RID program", () => {
    const gjson = {
        materials: [
            { pbrMetallicRoughness: { metallicFactor: 0.25 } },
            { alphaMode: "MASK", doubleSided: true },
        ],
    };
    const ctx = createContextMock( gjson );
    const content = gltfContent( [
        gltfPrimitive( new Material( ctx, 0 ) ),
        gltfPrimitive( new Material( ctx, 1 ) ),
        gltfPrimitive( null ),
    ] );

    const scene = createSceneMock();
    const container = new ModelContainer( scene, content );

    const prims = container.createPrimitives();

    // 索引 0 と既定マテリアルは同じ variant (テクスチャ無し / OPAQUE) → 同一プログラム
    expect( prims[2].material ).toBe( prims[0].material );

    // MASK + doubleSided は別 variant → 別プログラム
    expect( prims[1].material ).not.toBe( prims[0].material );

    // RID プログラムは全プリミティブで 1 個
    const picks = container.createPrimitives( undefined, { ridMaterial: true } );
    expect( picks[1].material ).toBe( picks[0].material );
    expect( picks[2].material ).toBe( picks[0].material );

    // RID パスも properties は同じ PbrMaterial を参照する (半透明判定に使う)
    expect( picks[0].properties ).toBe( prims[0].properties );
} );


test( "the pick primitives of glTF primitives with and without TEXCOORD_0 resolve their pipeline against their own meshes", () => {
    const ctx = createContextMock( { materials: [ {} ] } );
    const with_uv = gltfPrimitive( new Material( ctx, 0 ) );
    with_uv.attributes = { POSITION: positionAccessor(), NORMAL: floatAccessor( "VEC3", 3 ), TEXCOORD_0: floatAccessor( "VEC2", 2 ) };
    const without_uv = gltfPrimitive( new Material( ctx, 0 ) );
    without_uv.attributes = { POSITION: positionAccessor(), NORMAL: floatAccessor( "VEC3", 3 ) };

    const container = new ModelContainer( createSceneMock(), gltfContent( [ with_uv, without_uv ] ) );
    const picks = container.createPrimitives( undefined, { ridMaterial: true } );
    expect( picks ).toHaveLength( 2 );

    const pass = new RenderPass( { color: [ { format: TextureFormat.Format.RGBA8 } ], depth: { format: TextureFormat.Format.DEPTH24_STENCIL8 } } );
    const resolvedNames = pick => pick.mesh.resolveOption( ModelPipeline.option( pass, new RenderState( {} ), pick.material.options ) )
        .vertex_buffers.flatMap( buffer => buffer.attributes.map( attribute => attribute.name ) );
    expect( resolvedNames( picks[0] ) ).toContain( "a_texcoord" );
    expect( resolvedNames( picks[1] ) ).not.toContain( "a_texcoord" );
    expect( picks[1].material ).not.toBe( picks[0].material );
} );


test( "ModelContainer skips the primitives of a node hidden by KHR_node_visibility, including its children", () => {
    const ctx = createContextMock( { materials: [ {} ] } );
    const prim = () => gltfPrimitive( new Material( ctx, 0 ) );
    const node = ( fields ) => ( { matrix: null, children: [], mesh: null, visible: true, ...fields } );
    const content = {
        scenes: [ { name: "scene", root_nodes: [
            node( { mesh: { primitives: [ prim() ] } } ),
            node( { visible: false, mesh: { primitives: [ prim() ] }, children: [ node( { mesh: { primitives: [ prim() ] } } ) ] } ),
            node( { children: [ node( { visible: false, mesh: { primitives: [ prim(), prim() ] } } ) ] } ),
        ] } ],
        default_scene_index: 0,
    };
    const container = new ModelContainer( createSceneMock(), content );
    expect( container.createPrimitives().length ).toBe( 1 );
    expect( container.createPrimitives( undefined, { ridMaterial: true } ).length ).toBe( 1 );
} );


test( "ResourceCache.dispose disposes every interned program once and forgets them", () => {
    const cache = new ResourceCache();
    const a = { dispose: jest.fn() }, b = { dispose: jest.fn() };
    cache.internProgram( "a", () => a );
    cache.internProgram( "b", () => b );
    expect( () => cache.internProgram( "broken", () => { throw new Error( "link" ); } ) ).toThrow( "link" );
    cache.dispose();

    expect( a.dispose ).toHaveBeenCalledTimes( 1 );
    expect( b.dispose ).toHaveBeenCalledTimes( 1 );
    const again = { dispose: jest.fn() };
    expect( cache.internProgram( "a", () => again ) ).toBe( again );
    expect( cache.internProgram( "broken", () => again ) ).toBe( again );
} );
