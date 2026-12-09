// MaterialHook のユニットテスト。
//
// 検査するのは variant キー (フック無しの完全不変 / ハッシュの付与)、
// フック共有でのプログラム単一性、uniform 宣言の生成、テクスチャ 2 枚制限、
// コンパイル失敗時のフック無しフォールバック (warn 一度)。
import { recordDraw, recordDrawOverSentinel } from "./helpers/shadow_stage";
import { createGLStub, StubTexture, StubRenderbuffer, StubFramebuffer } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub } from "./mocks/glenv-stub.js";

global.WebGLTexture      = StubTexture;
global.WebGLRenderbuffer = StubRenderbuffer;
global.WebGLFramebuffer  = StubFramebuffer;

import GeoMath from "../dist/es/GeoMath";
import FrameTextures from "../dist/es/FrameTextures";
import Scene from "../dist/es/Scene";
import Node from "../dist/es/Node";
import MeshNode from "../dist/es/MeshNode";
import InstancedMeshNode from "../dist/es/InstancedMeshNode";
import PointLight from "../dist/es/PointLight";
import PbrMaterial from "../dist/es/PbrMaterial";
import MaterialHook, { STAGE_FRAGMENT, STAGE_VERTEX, hookBindingEntries } from "../dist/es/MaterialHook";
import ModelMaterial from "../dist/es/ModelMaterial";
import ModelPipeline from "../dist/es/ModelPipeline";
import { BindGroupLayout, RenderPass, RenderState, TextureFormat } from "../dist/es/gpu/index";
import Device from "../dist/es/gpu/Device";
import Tiles3DScene from "../dist/es/3dtiles/Tiles3DScene";
import Tiles3DMaterial from "../dist/es/3dtiles/Tiles3DMaterial";
import TileRenderer from "../dist/es/3dtiles/TileRenderer";
import StyleApplier from "../dist/es/3dtiles/style/StyleApplier";
import { AtmosphereLightingMode } from "../dist/es/AtmosphereLighting";
import { MaprayError } from "../dist/es/MaprayError";
import { withLogger, collectLogs } from "./helpers/logs";
import { pipelineGlslOf } from "./helpers/pipeline_glsl";
import { drawCollected, emitTileDraw } from "./helpers/hook_draws";
import * as MeshPrimitives from "../dist/es/MeshPrimitives";


// --- ヘルパー ---------------------------------------------------------

const FRAGMENT_HOOK = `
void material( inout MaterialInputs m ) {
    m.baseColor.rgb = vec3( 1.0, 0.0, 0.0 );
}`;

const VERTEX_HOOK = `
void materialVertex( inout VertexInputs v ) {
    v.position.z += 1.0;
}`;

// フックの番号は GLEnv ごとに振られる。番号と variant キーだけを見るテストは、この 1 つの GLEnv で比べる
const GLENV = {};


/** Scene の構築に必要な分だけの viewer / glenv モックで実 Scene を作る */
function createScene( stub = createGLStub(), glenv_extra = {} )
{
    const viewer = withLogger( {
        // updateNodeFrame は主カメラの姿勢と視体積 (と影のカスケード) から判定のビューを作る
        camera: {
            canvas_size: { width: 4, height: 4 },
            getFocalLength: () => 4,
            view_to_gocs: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
            volume_planes: [],
            createRenderInfo() { return { volume_planes: this.volume_planes }; },
        },
        computeShadowCascadeViewProjs: () => false,
        frame_number: 1,
        getElevation: () => 0,
        getVisibility: () => true,
    } );
    const scene = new Scene( viewer, createGLEnvStub( stub, glenv_extra ) );
    return { scene, viewer, stub };
}


/** root から辿れる値 (オブジェクトのプロパティ・配列・Map・Set) に target があるか。WeakMap は中を辿れず、鍵を生かさない */
function reaches( root, target, seen = new Set() )
{
    if ( root === target ) return true;
    if ( root === null || typeof root !== "object" || seen.has( root ) ) return false;
    seen.add( root );
    const children = root instanceof Map ? [ ...root.keys(), ...root.values() ]
                   : root instanceof Set ? [ ...root ]
                   : Object.values( root );
    return children.some( child => reaches( child, target, seen ) );
}


/** フックがその GLEnv で束縛するテクスチャ "mask" のハンドル */
function hookTexture( hook, glenv )
{
    const out = new Map();
    hook.collectTextures( glenv, out );
    return out.get( "mask" )?.handle.handle;
}


function deletedTextures( stub )
{
    return stub.of( "deleteTexture" ).map( call => call.args[0] );
}


/** マテリアルがバインドするテクスチャの数。解放済みのフックは 0 */
function boundTextureCount( hook, glenv )
{
    const out = new Map();
    hook.collectTextures( glenv, out );
    return [ ...out.values() ].filter( texture => texture !== undefined ).length;
}


/** updateNodeFrame に必要な分だけの RenderStage モック */
function createStage( viewer )
{
    return {
        viewer,
        getRenderTarget: () => "SCENE",
        display_to_scene: 1.0,
        getVolumePlanes: () => [],
        gocs_to_view: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
        _view_to_clip: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
        view_to_gocs: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
        onPushPrimitive() {},
    };
}


function createMeshNode( scene, material_options = {} )
{
    return new MeshNode( scene.createBoxMesh(), new PbrMaterial( material_options ) );
}


/** 指定マーカーを含むシェーダーソースだけコンパイル失敗させる GL スタブ。失敗したコンパイルの数を `failed_compiles` に数える */
function createFailingGLStub( marker, info_log = "0:1: 'material' : test compile error" )
{
    const stub = createGLStub();
    const sources = new Map();
    stub.failed_compiles = 0;
    stub.gl.shaderSource = ( shader, source ) => { sources.set( shader, source ); };
    stub.gl.getShaderParameter = ( shader ) => {
        const ok = !( sources.get( shader ) ?? "" ).includes( marker );
        if ( !ok ) ++stub.failed_compiles;
        return ok;
    };
    stub.gl.getShaderInfoLog = () => info_log;
    return stub;
}


/** _ensureMaterialsForCurrentMode を単体で動かす scene と renderer の最小組 (renderer はフックを scene から読む) */
function createTilesFixture( stub = createGLStub(), glenv_extra = {} )
{
    const viewer = withLogger( { glenv: createGLEnvStub( stub, glenv_extra ), atmosphere: undefined } );
    const scene = Object.create( Tiles3DScene.prototype );
    scene._owner = { viewer };
    const style_applier = new StyleApplier( scene, viewer.glenv );
    style_applier._style_color_blend = "replace";
    style_applier._style_color_blend_amount = 0.5;
    const renderer = Object.create( TileRenderer.prototype );
    renderer._viewer = viewer;
    renderer._scene = scene;
    renderer._shader_cache = {};
    renderer._atm_mode = AtmosphereLightingMode.INHERIT;
    renderer._style_applier = style_applier;
    return { scene, renderer };
}


// --- variant キー -------------------------------------------------------

test( "the model variant key without a hook is byte-identical to the legacy key", () => {
    expect( ModelMaterial.cacheKeyFor( {}, GLENV ) )
        .toBe( "n0t0T0M0N0E0O0C0U0X0x0y0z0S0s0r0I0i0j0P0K0d0aOmA" );
    expect( ModelMaterial.cacheKeyFor( { has_normal: true, double_sided: true, alpha_mode: "MASK" }, GLENV ) )
        .toBe( "n1t0T0M0N0E0O0C0U0X0x0y0z0S0s0r0I0i0j0P0K0d1aMmA" );
} );


test( "the model variant key carries the hook hash", () => {
    const hook = new MaterialHook( { fragment_glsl: FRAGMENT_HOOK } );
    const base = ModelMaterial.cacheKeyFor( {}, GLENV );
    expect( ModelMaterial.cacheKeyFor( { hook }, GLENV ) ).toBe( base + "H" + hook.hashFor( GLENV ) );

    // 同一ソースの別インスタンスは同じハッシュ (プログラム共有の根拠)
    const same_source = new MaterialHook( { fragment_glsl: FRAGMENT_HOOK } );
    expect( same_source.hashFor( GLENV ) ).toBe( hook.hashFor( GLENV ) );

    // ソースが違えば別ハッシュ
    const other = new MaterialHook( { fragment_glsl: FRAGMENT_HOOK + " " } );
    expect( other.hashFor( GLENV ) ).not.toBe( hook.hashFor( GLENV ) );
} );


test( "sources of the same length whose 32-bit FNV-1a values are equal get different hashes", () => {
    // 2 つのコメントは長さが同じで、32 bit の FNV-1a の値 (e73027a0) も同じ
    const a = new MaterialHook( { fragment_glsl: "// jgfdaa\n" + FRAGMENT_HOOK } );
    const b = new MaterialHook( { fragment_glsl: "// ssjeaa\n" + FRAGMENT_HOOK } );
    expect( a.hashFor( GLENV ) ).not.toBe( b.hashFor( GLENV ) );
    expect( ModelMaterial.cacheKeyFor( { hook: a }, GLENV ) ).not.toBe( ModelMaterial.cacheKeyFor( { hook: b }, GLENV ) );
    expect( new MaterialHook( { fragment_glsl: "// jgfdaa\n" + FRAGMENT_HOOK } ).hashFor( GLENV ) ).toBe( a.hashFor( GLENV ) );
} );


test( "registering a uniform changes the hash but updating its value does not", () => {
    const hook = new MaterialHook( { fragment_glsl: FRAGMENT_HOOK } );
    const before = hook.hashFor( GLENV );

    hook.setFloat( "blend", 0.25 );
    const declared = hook.hashFor( GLENV );
    expect( declared ).not.toBe( before );

    hook.setFloat( "blend", 0.75 );
    expect( hook.hashFor( GLENV ) ).toBe( declared );
} );


test( "declared instance attributes add struct fields and change the hash", () => {
    const plain = new MaterialHook( { vertex_glsl: VERTEX_HOOK } );
    const declared = new MaterialHook( { vertex_glsl: VERTEX_HOOK, instance_attributes: [ { name: "speed", size: 1 }, { name: "tint", size: 3 } ] } );
    expect( declared.hashFor( GLENV ) ).not.toBe( plain.hashFor( GLENV ) );
    expect( new MaterialHook( { vertex_glsl: VERTEX_HOOK, instance_attributes: [ { name: "speed", size: 1 }, { name: "tint", size: 3 } ] } ).hashFor( GLENV ) ).toBe( declared.hashFor( GLENV ) );
    expect( new MaterialHook( { vertex_glsl: VERTEX_HOOK, instance_attributes: [ { name: "speed", size: 2 }, { name: "tint", size: 3 } ] } ).hashFor( GLENV ) ).not.toBe( declared.hashFor( GLENV ) );
    expect( declared.instance_attributes ).toEqual( [ [ "speed", 1 ], [ "tint", 3 ] ] );

    for ( const block of [ declared.vertexShaderBlock(), declared.fragmentShaderBlock() ] ) {
        expect( block ).toContain( "    float instance_speed;\n    vec3 instance_tint;\n};" );
    }
    expect( declared.vertexShaderBlock() ).toContain(
        " s.custom1 = vec4( 0.0 ); s.instance_speed = MAPRAY_INSTANCE_ATTR_speed; s.instance_tint = MAPRAY_INSTANCE_ATTR_tint;\n" );
    // 宣言が無ければ属性を埋めない
    expect( plain.vertexShaderBlock() ).toContain( "#define MAPRAY_HOOK_FILL_VERTEX_INPUTS( s ) s.screen_error = MAPRAY_HOOK_LOD_screen_error; s.lod_blend = MAPRAY_HOOK_LOD_lod_blend; s.level = MAPRAY_HOOK_LOD_level; s.fade = MAPRAY_HOOK_LOD_fade; s.custom0 = vec4( 0.0 ); s.custom1 = vec4( 0.0 );\n" );
    expect( plain.fragmentShaderBlock() ).toContain( "#define MAPRAY_HOOK_FILL_MATERIAL_INPUTS( s ) s.frag_coord = vec2( gl_FragCoord.x, u_screen_size.y - gl_FragCoord.y );"
        + " s.screen_error = MAPRAY_HOOK_LOD_screen_error; s.lod_blend = MAPRAY_HOOK_LOD_lod_blend; s.fade = MAPRAY_HOOK_LOD_fade; s.custom0 = vec4( 0.0 ); s.custom1 = vec4( 0.0 );\n" );
} );


test( "instance attribute names and sizes are validated at construction", () => {
    const make = attributes => () => new MaterialHook( { vertex_glsl: VERTEX_HOOK, instance_attributes: attributes } );
    for ( const name of [ "Speed", "1st", "_a", "a-b", "a__b", "a_", "color", "transform", "screen_error", "lod_blend", "level", "fade", "", undefined, 1 ] ) {
        expect( make( [ { name, size: 1 } ] ) ).toThrow( /instance attribute name/ );
    }
    for ( const size of [ 0, 5, 1.5, "2", undefined ] ) {
        expect( make( [ { name: "a", size } ] ) ).toThrow( /1 to 4 components/ );
    }
    expect( make( [ { name: "a", size: 1 }, { name: "a", size: 2 } ] ) ).toThrow( /declared twice/ );
    expect( make( { a: 1 } ) ).toThrow( /must be an array/ );
    expect( make( [ { name: "a1", size: 1 }, { name: "b_2", size: 4 }, { name: "c", size: 2 } ] ) ).not.toThrow();
} );


test( "instance_attributes null throws like any other value that is not an array", () => {
    expect( () => new MaterialHook( { vertex_glsl: VERTEX_HOOK, instance_attributes: null } ) ).toThrow( /must be an array/ );
    expect( () => MaterialHook.lodFade( { instance_attributes: null } ) ).toThrow( /must be an array/ );
} );


test( "omitted instance_attributes declare no instance attribute", () => {
    expect( new MaterialHook( { vertex_glsl: VERTEX_HOOK } ).instance_attributes ).toEqual( [] );
    expect( new MaterialHook( { vertex_glsl: VERTEX_HOOK, instance_attributes: undefined } ).instance_attributes ).toEqual( [] );
} );


test.each( [
    [ "fragment_glsl", null ],
    [ "fragment_glsl", 1 ],
    [ "vertex_glsl",   null ],
    [ "vertex_glsl",   false ],
] )( "a %s source of %p throws a TypeError in the constructor and in lodFade", ( key, value ) => {
    expect( () => new MaterialHook( { [key]: value } ) ).toThrow( TypeError );
    expect( () => MaterialHook.lodFade( { [key]: value } ) ).toThrow( TypeError );
} );


test( "fragment and vertex sources given as undefined are taken as omitted", () => {
    expect( new MaterialHook( { fragment_glsl: undefined, vertex_glsl: undefined } ).hashFor( GLENV ) ).toBe( new MaterialHook().hashFor( GLENV ) );
    expect( MaterialHook.lodFade( { fragment_glsl: undefined, vertex_glsl: undefined } ).hashFor( GLENV ) ).toBe( MaterialHook.lodFade().hashFor( GLENV ) );
} );


test( "the attributes array of an InstancedMeshNode can be passed to the hook as it is", () => {
    const attributes = [ { name: "tint", size: 3, type: "unorm8", default: [ 1, 1, 1 ] }, { name: "speed", size: 1 } ];
    const hook = new MaterialHook( { vertex_glsl: VERTEX_HOOK, instance_attributes: attributes } );
    expect( hook.instance_attributes ).toEqual( [ [ "tint", 3 ], [ "speed", 1 ] ] );
} );


test( "reads_lod finds member references to screen_error, lod_blend, level and fade in either source", () => {
    expect( new MaterialHook( { vertex_glsl: "void materialVertex( inout VertexInputs v ) { v.position.z += v.lod_blend; }" } ).reads_lod ).toBe( true );
    expect( new MaterialHook( { fragment_glsl: "void materialFinal( inout FinalInputs f ) { f.alpha = f.fade; }" } ).reads_lod ).toBe( true );
    expect( new MaterialHook( { fragment_glsl: "void material( inout MaterialInputs input ) { input.baseColor.r = input . screen_error; }" } ).reads_lod ).toBe( true );
    expect( new MaterialHook( { vertex_glsl: "void materialVertex( inout VertexInputs v ) { v.position.z += float( v.level ); }" } ).reads_lod ).toBe( true );
    // 名前が同じ uniform やメンバでない識別子は数えない
    expect( new MaterialHook( { vertex_glsl: "void materialVertex( inout VertexInputs v ) { v.position.z += level + lod_blend_scale; }" } ).reads_lod ).toBe( false );
    expect( new MaterialHook( { vertex_glsl: "void materialVertex( inout VertexInputs v ) { v.position.z += v.levels; }" } ).reads_lod ).toBe( false );
} );


test( "reads_fade finds only member references to fade, in either source", () => {
    expect( new MaterialHook( { vertex_glsl: "void materialVertex( inout VertexInputs v ) { v.position.z += v . fade; }" } ).reads_fade ).toBe( true );
    expect( new MaterialHook( { fragment_glsl: "void material( inout MaterialInputs m ) { m.baseColor.a *= abs( m.fade ); }" } ).reads_fade ).toBe( true );
    expect( new MaterialHook( { fragment_glsl: "void materialFinal( inout FinalInputs f ) { f.alpha = f.lod_blend; }" } ).reads_fade ).toBe( false );
    expect( new MaterialHook( { fragment_glsl: "void materialFinal( inout FinalInputs f ) { f.alpha = fade + f.fades; }" } ).reads_fade ).toBe( false );
} );


const MESH_POINT  = "void materialVertexMesh( inout VertexInputs v ) { v.position.x += 1.0; }";
const NODE_POINT  = "void materialVertex( inout VertexInputs v ) { v.position.x += 1.0; }";
const WORLD_POINT = "void materialVertexWorld( inout VertexInputs v ) { v.position.x += 1.0; }";
const POINT_DEFINES = [ "HAS_MATERIAL_HOOK_VERTEX_MESH", "HAS_MATERIAL_HOOK_VERTEX_NODE", "HAS_MATERIAL_HOOK_VERTEX_WORLD" ];

/** vertexShaderBlock が定義する差し込み点の define の名前 */
function pointDefines( hook )
{
    const block = hook.vertexShaderBlock();
    return POINT_DEFINES.filter( name => block.includes( "#define " + name + "\n" ) );
}


test( "each vertex insertion point is detected from its function definition", () => {
    const cases = [
        [ MESH_POINT,  [ "HAS_MATERIAL_HOOK_VERTEX_MESH" ] ],
        [ NODE_POINT,  [ "HAS_MATERIAL_HOOK_VERTEX_NODE" ] ],
        [ WORLD_POINT, [ "HAS_MATERIAL_HOOK_VERTEX_WORLD" ] ],
        [ MESH_POINT + "\n" + NODE_POINT + "\n" + WORLD_POINT, POINT_DEFINES ],
        [ "void  materialVertexWorld\n( inout VertexInputs v ) {}\n" + MESH_POINT, [ "HAS_MATERIAL_HOOK_VERTEX_MESH", "HAS_MATERIAL_HOOK_VERTEX_WORLD" ] ],
    ];
    for ( const [ vertex, defines ] of cases ) {
        const hook = new MaterialHook( { vertex_glsl: vertex } );
        expect( pointDefines( hook ) ).toEqual( defines );
        expect( hook.has_vertex ).toBe( true );
        expect( hook.has_vertex_world ).toBe( defines.includes( "HAS_MATERIAL_HOOK_VERTEX_WORLD" ) );
        expect( hook.has_vertex_local ).toBe( defines.includes( "HAS_MATERIAL_HOOK_VERTEX_MESH" ) || defines.includes( "HAS_MATERIAL_HOOK_VERTEX_NODE" ) );
    }
} );


test( "a vertex source without an insertion point still calls materialVertex, and a fragment-only hook has no vertex stage", () => {
    // 呼び出し先が無いのでコンパイルに失敗し、フック無しへフォールバックする (名前の誤りが warn に出る)
    const misspelled = new MaterialHook( { vertex_glsl: "void materialvertex( inout VertexInputs v ) { v.position.x += materialVertexScale; }" } );
    expect( misspelled.has_vertex ).toBe( true );
    expect( misspelled.has_vertex_world ).toBe( false );
    expect( pointDefines( misspelled ) ).toEqual( [ "HAS_MATERIAL_HOOK_VERTEX_NODE" ] );

    const fragment_only = new MaterialHook( { fragment_glsl: FRAGMENT_HOOK } );
    expect( fragment_only.has_vertex ).toBe( false );
    expect( fragment_only.has_vertex_world ).toBe( false );
    expect( pointDefines( fragment_only ) ).toEqual( [] );
} );


test( "each GLEnv numbers the hook sources it is asked for from 0 in its own table", () => {
    const glenv_a = {};
    const glenv_b = {};
    const first = new MaterialHook( { fragment_glsl: FRAGMENT_HOOK } );
    const second = new MaterialHook( { fragment_glsl: FRAGMENT_HOOK + "\n" } );

    expect( first.hashFor( glenv_a ) ).toBe( "0" );
    expect( second.hashFor( glenv_a ) ).toBe( "1" );
    expect( second.hashFor( glenv_b ) ).toBe( "0" );
    expect( first.hashFor( glenv_b ) ).toBe( "1" );
    // 直前に引いた GLEnv と違う GLEnv では、その GLEnv の番号を返す
    expect( first.hashFor( glenv_a ) ).toBe( "0" );
    expect( second.hashFor( glenv_a ) ).toBe( "1" );
    expect( new MaterialHook( { fragment_glsl: FRAGMENT_HOOK } ).hashFor( glenv_b ) ).toBe( "1" );
} );


test( "verified stages are shared by hooks of the same source in the same GLEnv only", () => {
    const glenv_a = {};
    const glenv_b = {};
    const first = new MaterialHook( { fragment_glsl: FRAGMENT_HOOK } );
    const second = new MaterialHook( { fragment_glsl: FRAGMENT_HOOK } );
    const other = new MaterialHook( { fragment_glsl: FRAGMENT_HOOK + "\n" } );

    first.markStagesVerified( glenv_a, STAGE_FRAGMENT );
    expect( second.areStagesVerified( glenv_a, STAGE_FRAGMENT ) ).toBe( true );
    expect( second.areStagesVerified( glenv_a, STAGE_FRAGMENT | STAGE_VERTEX ) ).toBe( false );
    expect( other.areStagesVerified( glenv_a, STAGE_FRAGMENT ) ).toBe( false );
    expect( second.areStagesVerified( glenv_b, STAGE_FRAGMENT ) ).toBe( false );
    expect( first.areStagesVerified( glenv_a, STAGE_FRAGMENT ) ).toBe( true );

    second.setFloat( "extra", 1.0 );
    expect( second.areStagesVerified( glenv_a, STAGE_FRAGMENT ) ).toBe( false );
    expect( first.areStagesVerified( glenv_a, STAGE_FRAGMENT ) ).toBe( true );
} );


test( "registering a uniform gives the hook a new number in every GLEnv that numbered it", () => {
    const glenv_a = {};
    const glenv_b = {};
    const hook = new MaterialHook( { fragment_glsl: FRAGMENT_HOOK } );
    const before = [ hook.hashFor( glenv_a ), hook.hashFor( glenv_b ) ];

    hook.setFloat( "blend", 0.5 );

    expect( hook.hashFor( glenv_a ) ).not.toBe( before[0] );
    expect( hook.hashFor( glenv_b ) ).not.toBe( before[1] );
    const declared = new MaterialHook( { fragment_glsl: FRAGMENT_HOOK } );
    declared.setFloat( "blend", 0.25 );
    expect( declared.hashFor( glenv_b ) ).toBe( hook.hashFor( glenv_b ) );
} );


test( "hooks with different sets of vertex insertion points get different hashes and model variant keys", () => {
    const sets = [ [ NODE_POINT ], [ MESH_POINT ], [ WORLD_POINT ], [ MESH_POINT, NODE_POINT ], [ NODE_POINT, WORLD_POINT ] ];
    const hooks = sets.map( set => new MaterialHook( { vertex_glsl: set.join( "\n" ) } ) );
    expect( new Set( hooks.map( h => h.hashFor( GLENV ) ) ).size ).toBe( sets.length );
    expect( new Set( hooks.map( hook => ModelMaterial.cacheKeyFor( { hook }, GLENV ) ) ).size ).toBe( sets.length );
} );


test( "custom varyings are declared only for the members the fragment reads, and only with a vertex insertion point", () => {
    const vertex = "void materialVertex( inout VertexInputs v ) { v.custom0 = vec4( 1.0 ); v.custom1 = vec4( 2.0 ); }";
    const defines = block => [ "MAPRAY_HOOK_CUSTOM0", "MAPRAY_HOOK_CUSTOM1" ].filter( name => block.includes( "#define " + name + "\n" ) );
    const cases = [
        [ { vertex_glsl: vertex, fragment_glsl: "void material( inout MaterialInputs m ) { m.baseColor = m.custom0; }" }, [ "MAPRAY_HOOK_CUSTOM0" ] ],
        [ { vertex_glsl: vertex, fragment_glsl: "void material( inout MaterialInputs m ) { m.baseColor = m . custom1; }" }, [ "MAPRAY_HOOK_CUSTOM1" ] ],
        [ { vertex_glsl: vertex, fragment_glsl: "void material( inout MaterialInputs m ) { m.baseColor = m.custom0 + m.custom1; }" }, [ "MAPRAY_HOOK_CUSTOM0", "MAPRAY_HOOK_CUSTOM1" ] ],
        // fragment が読まない・名前が違う・頂点の差し込み点が無い
        [ { vertex_glsl: vertex, fragment_glsl: FRAGMENT_HOOK }, [] ],
        [ { vertex_glsl: vertex, fragment_glsl: "void material( inout MaterialInputs m ) { m.baseColor = m.custom01 + vec4( custom0 ); }" }, [] ],
        [ { fragment_glsl: "void material( inout MaterialInputs m ) { m.baseColor = m.custom0; }" }, [] ],
    ];
    for ( const [ source, expected ] of cases ) {
        const hook = new MaterialHook( source );
        expect( defines( hook.fragmentShaderBlock() ) ).toEqual( expected );
        expect( defines( hook.vertexShaderBlock() ) ).toEqual( hook.has_vertex ? expected : [] );
    }
    const hook = new MaterialHook( cases[0][0] );
    expect( hook.vertexShaderBlock() ).toContain( "    int   level;\n    float fade;\n    vec4  custom0;\n    vec4  custom1;\n" );
    expect( hook.fragmentShaderBlock() ).toContain( "    float lod_blend;\n    float fade;\n    vec4  custom0;\n    vec4  custom1;\n" );
} );


test( "insertion points and member reads inside comments are not detected", () => {
    const hook = new MaterialHook( {
        fragment_glsl: "// m.custom0 f.fade\n/* void materialFinal( inout FinalInputs f ) { f.alpha = f.lod_blend; } */\n" + FRAGMENT_HOOK,
        vertex_glsl: "/* void materialVertexWorld( inout VertexInputs v ) { v.position.x += float( v.level ); } */\n" + VERTEX_HOOK,
    } );
    expect( [ hook.has_final, hook.has_vertex_world, hook.reads_lod, hook.reads_fade ] ).toEqual( [ false, false, false, false ] );
    expect( pointDefines( hook ) ).toEqual( [ "HAS_MATERIAL_HOOK_VERTEX_NODE" ] );
    expect( hook.fragmentShaderBlock() ).toContain( "#define HAS_MATERIAL_HOOK_MATERIAL\n" );
    expect( hook.fragmentShaderBlock() ).not.toContain( "#define HAS_MATERIAL_HOOK_FINAL" );
    expect( hook.fragmentShaderBlock() ).not.toContain( "#define MAPRAY_HOOK_CUSTOM0" );

    const fade = MaterialHook.lodFade( { fragment_glsl: "// void materialFinal( inout FinalInputs f ) {}\n" + FRAGMENT_HOOK } );
    expect( [ fade.has_final, fade.reads_fade ] ).toEqual( [ true, true ] );
} );


test( "value_version advances when a uniform value or a texture image changes, and not when the same value is set again", () => {
    const hook = new MaterialHook( { vertex_glsl: VERTEX_HOOK } );
    const v0 = hook.value_version;
    hook.setFloat( "amp", 1 );
    const v1 = hook.value_version;
    expect( v1 ).toBeGreaterThan( v0 );
    hook.setFloat( "amp", 1 );
    expect( hook.value_version ).toBe( v1 );
    hook.setFloat( "amp", 2 );
    expect( hook.value_version ).toBeGreaterThan( v1 );
    hook.setVector3( "dir", [ 1, 0, 0 ] );
    const v2 = hook.value_version;
    expect( v2 ).toBeGreaterThan( v1 );
    hook.setVector3( "dir", [ 1, 0, 0 ] );
    expect( hook.value_version ).toBe( v2 );
    hook.setVector3( "dir", [ 1, 0, 1 ] );
    const v3 = hook.value_version;
    expect( v3 ).toBeGreaterThan( v2 );
    const image = { width: 1, height: 1 };
    hook.setTexture( "bumps", image );
    const v4 = hook.value_version;
    expect( v4 ).toBeGreaterThan( v3 );
    hook.setTexture( "bumps", image );
    expect( hook.value_version ).toBe( v4 );
    hook.setTexture( "bumps", { width: 1, height: 1 } );
    expect( hook.value_version ).toBeGreaterThan( v4 );
} );


// --- uniform 宣言の生成 ---------------------------------------------------

test( "uniform declarations are generated from the registrations", () => {
    const hook = new MaterialHook( { fragment_glsl: FRAGMENT_HOOK, vertex_glsl: VERTEX_HOOK } );
    hook.setFloat( "blend", 0.5 );
    hook.setVector3( "tint", [1, 0, 0] );
    hook.setVector4( "quad", [0, 0, 0, 1] );
    hook.setTexture( "mask", {} );

    for ( const block of [hook.fragmentShaderBlock(), hook.vertexShaderBlock()] ) {
        expect( block ).toContain( "uniform float blend;" );
        expect( block ).toContain( "uniform vec3 tint;" );
        expect( block ).toContain( "uniform vec4 quad;" );
        expect( block ).toContain( "uniform sampler2D mask;" );
    }
    expect( hook.fragmentShaderBlock() ).toContain( "struct MaterialInputs" );
    expect( hook.fragmentShaderBlock() ).toContain( "void material( inout MaterialInputs m )" );
    expect( hook.vertexShaderBlock() ).toContain( "struct VertexInputs" );
    expect( hook.vertexShaderBlock() ).toContain( "void materialVertex( inout VertexInputs v )" );
} );


test( "invalid or reserved uniform names throw and keep the hook unchanged", () => {
    const hook = new MaterialHook( { fragment_glsl: FRAGMENT_HOOK } );
    const before = hook.hashFor( GLENV );

    expect( () => hook.setFloat( "2bad", 1 ) ).toThrow( /MaterialHook: uniform name "2bad" is not a usable GLSL identifier/ );
    expect( () => hook.setFloat( "u_reserved", 1 ) ).toThrow( /MaterialHook: uniform name "u_reserved" is not a usable GLSL identifier/ );
    expect( () => hook.setVector3( "mapray_x", [0, 0, 0] ) ).toThrow( /MaterialHook: uniform name "mapray_x" is not a usable GLSL identifier/ );
    expect( () => hook.setFloat( "gl_x", 1 ) ).toThrow( /MaterialHook: uniform name "gl_x" is not a usable GLSL identifier/ );
    expect( () => hook.setFloat( "a__b", 1 ) ).toThrow( /MaterialHook: uniform name "a__b" is not a usable GLSL identifier/ );
    // WebGL が予約する接頭辞。通すと描画のときにコンパイルに失敗してフック無しに戻る
    expect( () => hook.setFloat( "webgl_scale", 1 ) ).toThrow( /MaterialHook: uniform name "webgl_scale" is not a usable GLSL identifier/ );
    expect( () => hook.setTexture( "_webgl_tex", {} ) ).toThrow( /MaterialHook: uniform name "_webgl_tex" is not a usable GLSL identifier/ );

    expect( hook.hashFor( GLENV ) ).toBe( before );
    expect( hook.fragmentShaderBlock() ).not.toContain( "uniform" );

    // 大文字と末尾・単独の _ は GLSL の識別子として使える
    hook.setFloat( "Blend_", 1 );
    hook.setFloat( "a_b", 1 );
    hook.setFloat( "my_webgl_scale", 1 );
    expect( hook.fragmentShaderBlock() ).toContain( "uniform float Blend_;" );
    expect( hook.fragmentShaderBlock() ).toContain( "uniform float my_webgl_scale;" );
    expect( hook.fragmentShaderBlock() ).toContain( "uniform float a_b;" );
} );


test( "GLSL reserved words throw as uniform names", () => {
    const hook = new MaterialHook( { fragment_glsl: FRAGMENT_HOOK } );
    const before = hook.hashFor( GLENV );

    expect( () => hook.setFloat( "float", 1 ) ).toThrow( /MaterialHook: uniform name "float" is not a usable GLSL identifier/ );
    expect( () => hook.setVector4( "sampler2D", [0, 0, 0, 0] ) ).toThrow( /MaterialHook: uniform name "sampler2D" is not a usable GLSL identifier/ );
    expect( () => hook.setTexture( "input", {} ) ).toThrow( /MaterialHook: uniform name "input" is not a usable GLSL identifier/ );

    expect( hook.hashFor( GLENV ) ).toBe( before );
    expect( hook.texture_count ).toBe( 0 );

    // 予約語を含むだけの名前と、予約語の一部だけの名前は使える
    hook.setFloat( "float_scale", 1 );
    hook.setFloat( "sampler", 1 );
    expect( hook.fragmentShaderBlock() ).toContain( "uniform float float_scale;" );
    expect( hook.fragmentShaderBlock() ).toContain( "uniform float sampler;" );
} );


describe( "WGSL keywords and reserved words throw as value names only for a hook given WGSL source", () => {

    // GLSL の予約語の一覧に無い語から選ぶ
    const WGSL_ONLY_WORDS = [ "target", "fn", "var", "final", "type", "let", "_" ];
    const WGSL_HOOK = "fn material( m: ptr<function, MaterialInputs> ) {}";
    const WGSL_VERTEX = "fn materialVertex( v: ptr<function, VertexInputs> ) {}";
    const VALUE_SETTERS = [
        [ "setFloat",   ( hook, name ) => hook.setFloat( name, 1 ) ],
        [ "setVector3", ( hook, name ) => hook.setVector3( name, [0, 0, 0] ) ],
        [ "setVector4", ( hook, name ) => hook.setVector4( name, [0, 0, 0, 0] ) ],
    ];
    const WGSL_HOOKS = [
        [ "fragment_wgsl", () => new MaterialHook( { fragment_wgsl: WGSL_HOOK } ) ],
        [ "vertex_wgsl", () => new MaterialHook( { vertex_wgsl: WGSL_VERTEX } ) ],
        [ "lodFade with fragment_wgsl", () => MaterialHook.lodFade( { fragment_wgsl: WGSL_HOOK } ) ],
        [ "lodFade with vertex_wgsl", () => MaterialHook.lodFade( { vertex_glsl: VERTEX_HOOK, vertex_wgsl: WGSL_VERTEX } ) ],
    ];
    const GLSL_HOOKS = [
        [ "fragment_glsl", () => new MaterialHook( { fragment_glsl: FRAGMENT_HOOK } ) ],
        [ "lodFade with vertex_glsl", () => MaterialHook.lodFade( { vertex_glsl: VERTEX_HOOK } ) ],
        [ "lodFade without source", () => MaterialHook.lodFade() ],
    ];
    const cases = hooks => hooks.flatMap( ( [ hook_name, create ] ) =>
        VALUE_SETTERS.flatMap( ( [ setter, apply ] ) => WGSL_ONLY_WORDS.map( word => [ hook_name, setter, word, create, apply ] ) ) );

    test.each( cases( WGSL_HOOKS ) )( "a hook with %s throws on %s( %s ) and keeps the hook unchanged", ( _hook, _setter, word, create, apply ) => {
        const hook = create();
        const before = hook.hashFor( GLENV );
        expect( () => apply( hook, word ) )
            .toThrow( `MaterialHook: uniform name "${word}" is a WGSL keyword or reserved word and cannot be used by a hook with WGSL source` );
        expect( hook.hashFor( GLENV ) ).toBe( before );
        expect( hook.uniform_format ).toBeNull();
    } );

    test.each( cases( GLSL_HOOKS ) )( "a hook with %s accepts %s( %s )", ( _hook, _setter, word, create, apply ) => {
        const hook = create();
        apply( hook, word );
        expect( hook.uniform_format.uniforms.map( u => u.name ) ).toEqual( [ word ] );
    } );

    test( "texture names are not checked against WGSL words", () => {
        const hook = new MaterialHook( { fragment_wgsl: WGSL_HOOK } );
        hook.setTexture( "let", {} );
        hook.setTexture( "type", {} );
        expect( hook.texture_names ).toEqual( [ "let", "type" ] );
    } );

} );


describe( "names of the macros and structs the engine generates throw as uniform names", () => {

    const SETTERS = [
        [ "setFloat",   ( hook, name ) => hook.setFloat( name, 1 ) ],
        [ "setVector3", ( hook, name ) => hook.setVector3( name, [0, 0, 0] ) ],
        [ "setVector4", ( hook, name ) => hook.setVector4( name, [0, 0, 0, 0] ) ],
        [ "setTexture", ( hook, name ) => hook.setTexture( name, {} ) ],
    ];
    const NAMES = [ "MAPRAY_HOOK_CUSTOM0", "MAPRAY_INSTANCE_ATTR_tint", "MAPRAY_X", "HAS_MATERIAL_HOOK", "HAS_MATERIAL_HOOK_FINAL",
                    "MaterialInputs", "VertexInputs", "FinalInputs" ];

    test.each( SETTERS.flatMap( ( [ setter, apply ] ) => NAMES.map( name => [ setter, name, apply ] ) ) )(
        "%s throws on %s and keeps the hook unchanged", ( _setter, name, apply ) => {
        const hook = new MaterialHook( { fragment_glsl: FRAGMENT_HOOK, instance_attributes: [ { name: "tint", size: 3 } ] } );
        const before = hook.hashFor( GLENV );
        const fragment = hook.fragmentShaderBlock();

        expect( () => apply( hook, name ) ).toThrow( `MaterialHook: uniform name "${name}" is not a usable GLSL identifier` );
        expect( hook.hashFor( GLENV ) ).toBe( before );
        expect( hook.fragmentShaderBlock() ).toBe( fragment );
        expect( hook.texture_count ).toBe( 0 );
    } );

    test( "names that only resemble them are usable", () => {
        const hook = new MaterialHook( { fragment_glsl: FRAGMENT_HOOK } );
        hook.setFloat( "Mapray_scale", 1 );
        hook.setFloat( "HAS_MATERIAL", 1 );
        hook.setFloat( "MaterialInput", 1 );
        expect( hook.fragmentShaderBlock() ).toContain( "uniform float Mapray_scale;" );
        expect( hook.fragmentShaderBlock() ).toContain( "uniform float HAS_MATERIAL;" );
        expect( hook.fragmentShaderBlock() ).toContain( "uniform float MaterialInput;" );
    } );

} );


test( "a name registered as a value cannot be registered as a texture, and the reverse", () => {
    const hook = new MaterialHook( { fragment_glsl: FRAGMENT_HOOK } );
    hook.setFloat( "blend", 0.5 );
    hook.setTexture( "map", {} );
    const declared = hook.hashFor( GLENV );

    expect( () => hook.setTexture( "blend", {} ) ).toThrow( "already registered as a value" );
    expect( () => hook.setVector3( "map", [1, 0, 0] ) ).toThrow( "already registered as a texture" );

    expect( hook.hashFor( GLENV ) ).toBe( declared );
    expect( hook.texture_names ).toEqual( [ "map" ] );
    const block = hook.fragmentShaderBlock();
    expect( block.match( /uniform \w+ blend;/g ) ).toEqual( [ "uniform float blend;" ] );
    expect( block.match( /uniform \w+ map;/g ) ).toEqual( [ "uniform sampler2D map;" ] );

    // 同じ種類の登録はそのまま値を変えられる
    hook.setFloat( "blend", 0.75 );
} );


// --- テクスチャ 2 枚制限 ---------------------------------------------------

test( "textures beyond the limit throw and keep the registered textures unchanged", () => {
    const hook = new MaterialHook( { fragment_glsl: FRAGMENT_HOOK } );
    hook.setTexture( "tex_a", {} );
    hook.setTexture( "tex_b", {} );
    expect( () => hook.setTexture( "tex_c", {} ) ).toThrow( /MaterialHook supports up to 2 textures: "tex_c"/ );
    expect( () => hook.setTexture( "tex_d", {} ) ).toThrow( /MaterialHook supports up to 2 textures: "tex_d"/ );

    const block = hook.fragmentShaderBlock();
    expect( block ).toContain( "uniform sampler2D tex_a;" );
    expect( block ).toContain( "uniform sampler2D tex_b;" );
    expect( block ).not.toContain( "tex_c" );
    expect( block ).not.toContain( "tex_d" );
} );


test( "dispose releases the hook textures and locks setTexture", () => {
    const hook = new MaterialHook( { fragment_glsl: FRAGMENT_HOOK } );
    hook.setTexture( "mask", {} );
    hook.setTexture( "ramp", {} );

    const stub = createGLStub();
    const glenv = createGLEnvStub( stub );
    expect( boundTextureCount( hook, glenv ) ).toBe( 2 );
    expect( stub.of( "deleteTexture" ) ).toHaveLength( 0 );

    hook.dispose();
    expect( stub.of( "deleteTexture" ) ).toHaveLength( 2 );

    // 二重呼び出しは無視する
    hook.dispose();
    expect( stub.of( "deleteTexture" ) ).toHaveLength( 2 );

    // dispose 後は再バインドで作り直さない
    expect( boundTextureCount( hook, glenv ) ).toBe( 0 );
    expect( stub.of( "createTexture" ) ).toHaveLength( 2 );

    expect( () => hook.setTexture( "mask", {} ) ).toThrow( /disposed/ );
} );


test( "dispose lets go of the hook images", () => {
    const hook = new MaterialHook( { fragment_glsl: FRAGMENT_HOOK } );
    const image = {};
    hook.setTexture( "mask", image );
    boundTextureCount( hook, createGLEnvStub( createGLStub() ) );

    hook.dispose();
    expect( reaches( hook, image ) ).toBe( false );
} );


test( "a cached 3D Tiles material keeps the texture declaration without retaining the image", () => {
    const hook = new MaterialHook( { fragment_glsl: FRAGMENT_HOOK } );
    const image = {};
    hook.setTexture( "mask", image );
    const material = new Tiles3DMaterial( createGLEnvStub( createGLStub() ), { hook } );

    hook.dispose();

    expect( material.pipeline_variant.hook.texture_names ).toEqual( [ "mask" ] );
    expect( reaches( material, image ) ).toBe( false );
} );


test( "a hook shared by two contexts keeps a texture for each and releases both on replace and dispose", () => {
    const hook = new MaterialHook( { fragment_glsl: FRAGMENT_HOOK } );
    hook.setTexture( "mask", {} );

    const stub_a = createGLStub();
    const stub_b = createGLStub();
    const glenv_a = createGLEnvStub( stub_a );
    const glenv_b = createGLEnvStub( stub_b );

    // 2 つの Viewer が交互に描く
    for ( let frame = 0; frame < 3; ++frame ) {
        boundTextureCount( hook, glenv_a );
        boundTextureCount( hook, glenv_b );
    }
    expect( stub_a.of( "createTexture" ) ).toHaveLength( 1 );
    expect( stub_b.of( "createTexture" ) ).toHaveLength( 1 );
    expect( stub_a.of( "deleteTexture" ) ).toHaveLength( 0 );
    expect( stub_b.of( "deleteTexture" ) ).toHaveLength( 0 );

    hook.setTexture( "mask", {} );
    expect( stub_a.of( "deleteTexture" ) ).toHaveLength( 1 );
    expect( stub_b.of( "deleteTexture" ) ).toHaveLength( 1 );

    boundTextureCount( hook, glenv_a );
    boundTextureCount( hook, glenv_b );
    hook.dispose();
    expect( stub_a.of( "deleteTexture" ) ).toHaveLength( 2 );
    expect( stub_b.of( "deleteTexture" ) ).toHaveLength( 2 );
} );


test( "disposing a scene releases the hook textures of its context and leaves the hook holding no reference to its GLEnv", () => {
    const { scene, viewer, stub } = createScene();
    const hook = new MaterialHook( { fragment_glsl: FRAGMENT_HOOK } );
    hook.setTexture( "mask", {} );
    const node = createMeshNode( scene );
    node.setMaterialHook( hook );
    scene.addNode( node );
    scene.updateNodeFrame( createStage( viewer ) );
    boundTextureCount( hook, scene.glenv );
    expect( hook.isBrokenFor( scene.glenv ) ).toBe( false );
    expect( reaches( hook, scene.glenv ) ).toBe( true );
    const mask = hookTexture( hook, scene.glenv );

    scene.dispose();

    expect( deletedTextures( stub ) ).toContain( mask );
    expect( reaches( hook, scene.glenv ) ).toBe( false );
} );


test.each( [
    [ "numbers the hook", ( hook, glenv ) => hook.hashFor( glenv ) ],
    [ "asks whether the hook is usable", ( hook, glenv ) => hook.isBrokenFor( glenv ) ],
    [ "collects the hook textures", ( hook, glenv ) => boundTextureCount( hook, glenv ) ],
] )( "a hook stops holding the GLEnv of a disposed scene when the scene only %s", ( _, use ) => {
    const { scene } = createScene();
    const hook = new MaterialHook( { fragment_glsl: FRAGMENT_HOOK } );
    hook.setTexture( "mask", {} );
    use( hook, scene.glenv );
    expect( reaches( hook, scene.glenv ) ).toBe( true );

    scene.dispose();

    expect( reaches( hook, scene.glenv ) ).toBe( false );
} );


test.each( [
    [ "last", true ],
    [ "not last", false ],
] )( "a hook shared by two scenes keeps the textures, numbers and failures of the other scene when the scene it used %s is disposed", ( _, disposed_is_last ) => {
    const first = createScene();
    const second = createScene();
    const hook = new MaterialHook( { fragment_glsl: FRAGMENT_HOOK } );
    hook.setTexture( "mask", {} );
    hook.markCompileFailed( second.scene.glenv, new Error( "in second" ) );
    const [ kept, disposed ] = [ second, first ];
    const order = disposed_is_last ? [ kept, disposed ] : [ disposed, kept ];
    const masks = new Map();
    let hash;
    for ( const { scene } of order ) {
        masks.set( scene, hookTexture( hook, scene.glenv ) );
        const h = hook.hashFor( scene.glenv );
        if ( scene === kept.scene ) hash = h;
        hook.isBrokenFor( scene.glenv );
    }

    disposed.scene.dispose();

    expect( deletedTextures( disposed.stub ) ).toContain( masks.get( disposed.scene ) );
    expect( deletedTextures( kept.stub ) ).not.toContain( masks.get( kept.scene ) );
    expect( reaches( hook, disposed.scene.glenv ) ).toBe( false );
    expect( hookTexture( hook, kept.scene.glenv ) ).toBe( masks.get( kept.scene ) );
    expect( hook.hashFor( kept.scene.glenv ) ).toBe( hash );
    expect( hook.compileErrorFor( kept.scene.glenv ) ).toBe( "in second" );
} );


// --- setMaterialHook の引数 ------------------------------------------------

const HOOK_TARGETS = [
    [ "MeshNode",     () => createMeshNode( createScene().scene ) ],
    [ "Tiles3DScene", () => createTilesFixture().scene ],
];

// 受け付けると、描画のたびに hook.isBrokenFor が無いという TypeError で Viewer 全体が止まる
const NOT_A_HOOK = [
    [ "an empty object",                 () => ( {} ) ],
    [ "undefined",                       () => undefined ],
    [ "an object with the hook options", () => ( { fragment_glsl: FRAGMENT_HOOK } ) ],
];

test.each( HOOK_TARGETS.flatMap( ( [ target_name, create ] ) =>
    NOT_A_HOOK.map( ( [ value_name, makeValue ] ) => [ target_name, value_name, create, makeValue ] ) ) )(
    "%s.setMaterialHook throws on %s and keeps the current hook", ( _target_name, _value_name, create, makeValue ) => {
        const target = create();
        const hook = new MaterialHook( { fragment_glsl: FRAGMENT_HOOK } );
        target.setMaterialHook( hook );

        expect( () => target.setMaterialHook( makeValue() ) ).toThrow( TypeError );
        expect( target.material_hook ).toBe( hook );
    } );


test.each( HOOK_TARGETS )( "%s.setMaterialHook( null ) clears the hook", ( _target_name, create ) => {
    const target = create();
    target.setMaterialHook( new MaterialHook( { fragment_glsl: FRAGMENT_HOOK } ) );

    target.setMaterialHook( null );
    expect( target.material_hook ).toBeNull();
} );


// --- プログラム共有 (MeshNode) --------------------------------------------

test( "mesh nodes sharing a hook share one hooked program", () => {
    const { scene, viewer } = createScene();
    const stage = createStage( viewer );

    const hook = new MaterialHook( { fragment_glsl: FRAGMENT_HOOK } );
    const hooked_a = createMeshNode( scene );
    const hooked_b = createMeshNode( scene );
    const plain    = createMeshNode( scene );
    hooked_a.setMaterialHook( hook );
    hooked_b.setMaterialHook( hook );
    scene.addNode( hooked_a );
    scene.addNode( hooked_b );
    scene.addNode( plain );

    scene.updateNodeFrame( stage );
    const [a, b, c] = scene._renderables;

    expect( a.model_material ).toBe( b.model_material );
    expect( a.model_material ).not.toBe( c.model_material );

    // fragment だけのフックは RID variant を共有のままにする
    expect( a.rid_material ).toBe( c.rid_material );
} );


test( "a hook shared by two scenes on different GLEnvs draws with its own program in each across alternating frames", () => {
    const first = createScene();
    const second = createScene();
    const hook = new MaterialHook( { fragment_glsl: FRAGMENT_HOOK } );
    const other = new MaterialHook( { fragment_glsl: FRAGMENT_HOOK + " " } );

    const in_first = createMeshNode( first.scene );
    in_first.setMaterialHook( hook );
    first.scene.addNode( in_first );
    // 2 つ目の GLEnv では other が先に番号を取るので、hook の番号は 1 つ目の GLEnv と違う
    const other_node = createMeshNode( second.scene );
    other_node.setMaterialHook( other );
    second.scene.addNode( other_node );
    const in_second = createMeshNode( second.scene );
    in_second.setMaterialHook( hook );
    second.scene.addNode( in_second );

    const programs = [];
    for ( let frame = 1; frame <= 2; ++frame ) {
        for ( const { scene, viewer } of [ first, second ] ) {
            viewer.frame_number = frame;
            scene.updateNodeFrame( createStage( viewer ) );
        }
        const [ other_renderable, second_renderable ] = second.scene._renderables;
        expect( first.scene._renderables[0].hook ).toBe( hook );
        expect( second_renderable.hook ).toBe( hook );
        expect( other_renderable.hook ).toBe( other );
        programs.push( [ first.scene._renderables[0].model_material, second_renderable.model_material ] );
    }
    expect( programs[1][0] ).toBe( programs[0][0] );
    expect( programs[1][1] ).toBe( programs[0][1] );
} );


test( "a vertex hook is shared with the RID variant", () => {
    const { scene, viewer } = createScene();
    const stage = createStage( viewer );

    const hook = new MaterialHook( { vertex_glsl: VERTEX_HOOK } );
    const hooked = createMeshNode( scene );
    const plain  = createMeshNode( scene );
    hooked.setMaterialHook( hook );
    scene.addNode( hooked );
    scene.addNode( plain );

    scene.updateNodeFrame( stage );
    const [a, b] = scene._renderables;

    expect( a.rid_material ).not.toBe( b.rid_material );
    expect( a.rid_material.options.hook.hashFor( scene.glenv ) ).toBe( hook.hashFor( scene.glenv ) );
    expect( a.rid_material._options.rid_material ).toBe( true );
} );


test( "mesh nodes with hooks of the same source share the variants but each draws with its own uniform values", () => {
    const { scene, viewer } = createScene( createGLStub( { resolve_uniforms: true } ) );
    const source = {
        vertex_glsl:   "void materialVertex( inout VertexInputs v ) { v.position.z += amp; }",
        fragment_glsl: "void material( inout MaterialInputs m ) { m.baseColor.r = amp; }",
    };
    const hooks = [ 1, 2 ].map( amp => {
        const hook = new MaterialHook( source );
        hook.setFloat( "amp", amp );
        const node = createMeshNode( scene );
        node.setMaterialHook( hook );
        scene.addNode( node );
        return hook;
    } );
    scene.updateNodeFrame( createStage( viewer ) );
    const [ a, b ] = scene._renderables;
    // RID の描画は採番済みの rid を前提にする (RenderStage.onPushPrimitive の代わり)
    a.rid = 1;
    b.rid = 2;
    expect( b.model_material ).toBe( a.model_material );
    expect( b.rid_material ).toBe( a.rid_material );
    expect( a.hook ).toBe( hooks[0] );
    expect( b.hook ).toBe( hooks[1] );

    const identity = GeoMath.setIdentity( GeoMath.createMatrix() );
    const scene_stage = {
        getRenderTarget: () => "SCENE", display_to_scene: 1.0, gocs_to_clip: identity, gocs_to_view: identity, view_to_gocs: identity, _view_to_clip: identity,
        getTranslucentAlpha: () => 1.0, getTranslucentMode: () => false, ldr_output: false,
        viewer: { atmosphere: undefined, canvas_element: { width: 4, height: 4 }, sun: undefined, moon: undefined },
        frame_textures: new FrameTextures(),
    };
    const rid_stage = { getRenderTarget: () => "RID", gocs_to_clip: identity, gocs_to_view: identity };
    for ( const [ material, stage ] of [ [ a.model_material, scene_stage ], [ a.rid_material, rid_stage ] ] ) {
        const buffers = [ a, b ].map( renderable =>
            recordDraw( material, material.draw_uniforms, () => material.bindDraw( stage, renderable ) ).uniform_buffers.get( "u_hook" ) );
        expect( buffers ).toEqual( hooks.map( hook => hook.uniformBufferFor( material.glenv ) ) );
        expect( buffers[0] ).not.toBe( buffers[1] );
    }
} );


test( "the lit and RID variants of a world-point hook bind the inverse linear part of the world matrix, and other hooks do not", () => {
    // mat3 の列は vec4 に詰める
    const columns = m => [ 0, 1, 2, 4, 5, 6, 8, 9, 10 ].map( i => m[i] );
    const linearOf = vertex => {
        const { scene, viewer } = createScene();
        const node = createMeshNode( scene );
        node.setMaterialHook( new MaterialHook( { vertex_glsl: vertex } ) );
        node.setLocalScale( [ 2, 4, 8 ] );
        scene.addNode( node );
        scene.updateNodeFrame( createStage( viewer ) );
        const [ r ] = scene._renderables;
        r.rid = 1;

        const identity = GeoMath.setIdentity( GeoMath.createMatrix() );
        const scene_stage = {
            getRenderTarget: () => "SCENE", display_to_scene: 1.0, gocs_to_clip: identity, gocs_to_view: identity, view_to_gocs: identity, _view_to_clip: identity,
            getTranslucentAlpha: () => 1.0, getTranslucentMode: () => false, ldr_output: false,
            viewer: { atmosphere: undefined, canvas_element: { width: 4, height: 4 }, sun: undefined, moon: undefined },
            frame_textures: new FrameTextures(),
        };
        const rid_stage = { getRenderTarget: () => "RID", gocs_to_clip: identity, gocs_to_view: identity };
        return [ [ r.model_material, scene_stage ], [ r.rid_material, rid_stage ] ].map( ( [ material, stage ] ) => {
            const draw = recordDrawOverSentinel( material, material.draw_uniforms, () => material.bindDraw( stage, r ) );
            return { sent: columns( draw.uniform( "u_gocs_to_obj_linear" ) ), unwritten: columns( draw.unwritten( "u_gocs_to_obj_linear" ) ) };
        } );
    };
    const expected = [ 0.5, 0, 0,  0, 0.25, 0,  0, 0, 0.125 ];
    expect( linearOf( "void materialVertexWorld( inout VertexInputs v ) { v.position.z += 1.0; }" ).map( draw => draw.sent ) ).toEqual( [ expected, expected ] );
    const others = linearOf( VERTEX_HOOK );
    expect( others ).toHaveLength( 2 );
    for ( const draw of others ) {
        expect( draw.sent ).toEqual( draw.unwritten );
    }
} );


test( "adding a uniform re-resolves the variant on the next frame", () => {
    const { scene, viewer } = createScene();
    const stage = createStage( viewer );

    const hook = new MaterialHook( { fragment_glsl: FRAGMENT_HOOK } );
    const node = createMeshNode( scene );
    node.setMaterialHook( hook );
    scene.addNode( node );

    scene.updateNodeFrame( stage );
    const first = scene._renderables[0].model_material;

    hook.setFloat( "blend", 0.5 );
    viewer.frame_number = 2;
    scene.updateNodeFrame( stage );
    expect( scene._renderables[0].model_material ).not.toBe( first );
} );


// --- コンパイル失敗のフォールバック ----------------------------------------

test( "a hook that fails to compile falls back to the plain variant with one warn", () => {
    const stub = createFailingGLStub( "MAPRAY_TEST_FAIL" );
    const { scene, viewer } = createScene( stub );
    const stage = createStage( viewer );

    const warn = jest.spyOn( console, "warn" ).mockImplementation( () => {} );
    try {
        const hook = new MaterialHook( { fragment_glsl: "/*MAPRAY_TEST_FAIL*/" + FRAGMENT_HOOK } );
        const hooked = createMeshNode( scene );
        const plain  = createMeshNode( scene );
        hooked.setMaterialHook( hook );
        scene.addNode( hooked );
        scene.addNode( plain );

        // 解決ではコンパイルしないので、最初の描画はフック付きの variant で描こうとする
        scene.updateNodeFrame( stage );
        let [a, b] = scene._renderables;
        expect( a.hook ).toBe( hook );
        expect( a.model_material ).not.toBe( b.model_material );

        // 描くときのパイプラインの検証でコンパイルに失敗し、その描画だけ積まない
        const first = drawCollected( scene );
        expect( first.unready ).toBe( 1 );
        expect( first.encoded ).toHaveLength( 1 );
        expect( first.encoded[0].renderable ).toBe( b );
        expect( hook.isBrokenFor( scene.glenv ) ).toBe( true );
        expect( hook.compileErrorFor( scene.glenv ) ).toContain( "test compile error" );
        expect( stub.failed_compiles ).toBe( 1 );

        // 次の収集でフック無しの variant へフォールバックし、両方を描く
        viewer.frame_number = 2;
        scene.updateNodeFrame( stage );
        [a, b] = scene._renderables;
        expect( a.model_material ).toBe( b.model_material );
        expect( a.hook ).toBeUndefined();
        const second = drawCollected( scene );
        expect( second.unready ).toBe( 0 );
        expect( second.encoded.map( draw => draw.renderable === a || draw.renderable === b ) ).toEqual( [ true, true ] );

        // warn は一度だけ (エラー全文を含む)
        expect( warn ).toHaveBeenCalledTimes( 1 );
        expect( String( warn.mock.calls[0][0] ) ).toContain( "test compile error" );

        // 以降のフレームで再試行も再 warn もしない
        viewer.frame_number = 3;
        scene.updateNodeFrame( stage );
        drawCollected( scene );
        expect( warn ).toHaveBeenCalledTimes( 1 );
        expect( stub.failed_compiles ).toBe( 1 );
    }
    finally {
        warn.mockRestore();
    }
} );


test( "a mesh node hook whose uniform has the name of a material macro is drawn without the hook from the first frame", () => {
    const { scene, viewer } = createScene();
    const stage = createStage( viewer );

    const warn = jest.spyOn( console, "warn" ).mockImplementation( () => {} );
    try {
        const hook = new MaterialHook( { fragment_glsl: FRAGMENT_HOOK } );
        hook.setFloat( "HAS_NORMAL", 1 );
        const hooked = createMeshNode( scene );
        const plain  = createMeshNode( scene );
        hooked.setMaterialHook( hook );
        scene.addNode( hooked );
        scene.addNode( plain );

        // 名前の衝突は variant を解決するときに分かるので、コンパイルを待たずにフック無しの variant になる
        scene.updateNodeFrame( stage );
        const [a, b] = scene._renderables;
        expect( hook.isBrokenFor( scene.glenv ) ).toBe( true );
        expect( hook.compileErrorFor( scene.glenv ) ).toContain( "HAS_NORMAL" );
        expect( a.hook ).toBeUndefined();
        expect( a.model_material ).toBe( b.model_material );

        const drawn = drawCollected( scene );
        expect( drawn.unready ).toBe( 0 );
        expect( drawn.encoded ).toHaveLength( 2 );
        expect( warn ).toHaveBeenCalledTimes( 1 );
    }
    finally {
        warn.mockRestore();
    }
} );


test( "a hook that failed to compile is compiled again when its uniform declarations change, and not when only a value changes", () => {
    const stub = createGLStub();
    const sources = new Map();
    stub.gl.shaderSource = ( shader, source ) => { sources.set( shader, source ); };
    // tint を読むソースは、tint を宣言するまでコンパイルできない。WebGL2 のパイプラインはフックの uniform を uniform ブロックのメンバとして宣言する
    stub.gl.getShaderParameter = ( shader ) => {
        const source = sources.get( shader ) ?? "";
        return !source.includes( "MAPRAY_TEST_READS_TINT" ) || /\bvec3 tint;/.test( source );
    };
    stub.gl.getShaderInfoLog = () => "0:1: 'tint' : undeclared identifier";
    const { scene, viewer } = createScene( stub );
    const received = collectLogs( viewer );
    const stage = createStage( viewer );

    const hook = new MaterialHook( { fragment_glsl: "/*MAPRAY_TEST_READS_TINT*/" + FRAGMENT_HOOK } );
    const node = createMeshNode( scene );
    node.setMaterialHook( hook );
    scene.addNode( node );

    scene.updateNodeFrame( stage );
    expect( drawCollected( scene ).unready ).toBe( 1 );
    expect( hook.isBrokenFor( scene.glenv ) ).toBe( true );
    viewer.frame_number = 2;
    scene.updateNodeFrame( stage );
    expect( scene._renderables[0].hook ).toBeUndefined();

    hook.setVector3( "tint", [1, 0, 0] );
    expect( hook.isBrokenFor( scene.glenv ) ).toBe( false );
    viewer.frame_number = 3;
    scene.updateNodeFrame( stage );
    expect( scene._renderables[0].hook ).toBe( hook );
    // 宣言を追加した GLSL で描き直すと、コンパイルが通ってフック付きで積む
    const drawn = drawCollected( scene );
    expect( drawn.unready ).toBe( 0 );
    expect( drawn.encoded.map( draw => draw.material === scene._renderables[0].model_material ) ).toEqual( [ true ] );
    expect( scene._renderables[0].hook ).toBe( hook );
    expect( hook.isBrokenFor( scene.glenv ) ).toBe( false );
    viewer.frame_number = 4;
    scene.updateNodeFrame( stage );
    expect( scene._renderables[0].hook ).toBe( hook );
    expect( received.filter( item => item.code === "shader_error" ) ).toHaveLength( 1 );

    // 値だけの変更では失敗の記録を消さない。宣言が変わって再び失敗したら、もう一度ログに出す
    const plain = new MaterialHook( { fragment_glsl: FRAGMENT_HOOK } );
    plain.setFloat( "blend", 0.5 );
    plain.markCompileFailed( GLENV, new Error( "first" ) );
    plain.setFloat( "blend", 0.25 );
    expect( plain.isBrokenFor( GLENV ) ).toBe( true );
    plain.setFloat( "scale", 2 );
    expect( plain.isBrokenFor( GLENV ) ).toBe( false );
    plain.markCompileFailed( GLENV, new Error( "second" ) );
    expect( plain.logsFor( GLENV ).map( item => item.message ) ).toEqual( [
        "MaterialHook shader compile failed; drawing without the hook: first",
        "MaterialHook shader compile failed; drawing without the hook: second",
    ] );
} );


test( "markCompileFailed records the failure for the given GLEnv only and keeps the first error of each", () => {
    const a = {}, b = {};
    const hook = new MaterialHook( { fragment_glsl: FRAGMENT_HOOK } );
    expect( hook.isBrokenFor( a ) ).toBe( false );

    hook.markCompileFailed( a, new Error( "in a" ) );
    expect( hook.isBrokenFor( a ) ).toBe( true );
    expect( hook.isBrokenFor( b ) ).toBe( false );
    expect( hook.compileErrorFor( a ) ).toBe( "in a" );
    expect( hook.compileErrorFor( b ) ).toBeUndefined();

    hook.markCompileFailed( b, new Error( "in b" ) );
    expect( hook.compileErrorFor( a ) ).toBe( "in a" );
    expect( hook.compileErrorFor( b ) ).toBe( "in b" );

    hook.markCompileFailed( a, new Error( "again" ) );
    expect( hook.compileErrorFor( a ) ).toBe( "in a" );
    expect( hook.compileErrorFor( b ) ).toBe( "in b" );
} );


test( "each context's compile failure is logged once for that context, and a repeated failure in the same context is not logged again", () => {
    const a = {}, b = {};
    const hook = new MaterialHook( { fragment_glsl: FRAGMENT_HOOK } );

    hook.markCompileFailed( a, new Error( "in a" ) );
    hook.markCompileFailed( a, new Error( "again in a" ) );
    hook.markCompileFailed( b, new Error( "in b" ) );

    expect( hook.logsFor( a ).map( item => [ item.code, item.message ] ) ).toEqual( [
        [ "shader_error", expect.stringContaining( "in a" ) ],
    ] );
    expect( hook.logsFor( b ).map( item => [ item.code, item.message ] ) ).toEqual( [
        [ "shader_error", expect.stringContaining( "in b" ) ],
    ] );
    expect( hook.logsFor( {} ) ).toEqual( [] );
} );


test( "the log items of a hook do not hold the GLEnv they were recorded for", () => {
    const a = {}, b = {};
    const hook = new MaterialHook( { fragment_glsl: FRAGMENT_HOOK } );

    hook.markCompileFailed( a, new Error( "in a" ) );
    hook.markCompileFailed( b, new MaprayError( "missing_capability", "no texture units in b", { feature: "MaterialHook texture units" } ) );

    const items = [ ...hook.logsFor( a ), ...hook.logsFor( b ) ];
    expect( items ).toHaveLength( 2 );
    for ( const item of items ) {
        expect( item ).not.toHaveProperty( "glenv" );
        expect( Object.values( item ) ).not.toContain( a );
        expect( Object.values( item ) ).not.toContain( b );
    }
} );


test( "two viewers whose contexts fail to compile a shared hook with different errors each receive their own error once", () => {
    const a = createScene( createFailingGLStub( "MAPRAY_TEST_FAIL", "0:1: 'material' : error in context A" ) );
    const b = createScene( createFailingGLStub( "MAPRAY_TEST_FAIL", "0:1: 'material' : error in context B" ) );
    const received = { a: collectLogs( a.viewer ), b: collectLogs( b.viewer ) };
    const hook = new MaterialHook( { fragment_glsl: "/*MAPRAY_TEST_FAIL*/" + FRAGMENT_HOOK } );
    for ( const { scene } of [ a, b ] ) {
        const node = createMeshNode( scene );
        node.setMaterialHook( hook );
        scene.addNode( node );
    }

    // 失敗は描くときに分かり、ログは次の収集で出る
    for ( let frame = 1; frame <= 3; ++frame ) {
        for ( const { scene, viewer } of [ a, b ] ) {
            viewer.frame_number = frame;
            scene.updateNodeFrame( createStage( viewer ) );
            drawCollected( scene );
        }
    }
    expect( hook.compileErrorFor( a.scene.glenv ) ).toContain( "error in context A" );
    expect( hook.compileErrorFor( b.scene.glenv ) ).toContain( "error in context B" );

    const shader_errors = items => items.filter( item => item.code === "shader_error" ).map( item => item.message );
    expect( shader_errors( received.a ) ).toEqual( [ expect.stringContaining( "error in context A" ) ] );
    expect( shader_errors( received.b ) ).toEqual( [ expect.stringContaining( "error in context B" ) ] );
    expect( shader_errors( received.a )[0] ).not.toContain( "context B" );
} );


test( "a hook that fails to compile in one context is compiled on its own in another, and a declaration change clears both", () => {
    const failing = createScene( createFailingGLStub( "MAPRAY_TEST_FAIL" ) );
    const working = createScene();
    const warn = jest.spyOn( console, "warn" ).mockImplementation( () => {} );
    try {
        const hook = new MaterialHook( { fragment_glsl: "/*MAPRAY_TEST_FAIL*/" + FRAGMENT_HOOK } );
        for ( const { scene } of [ failing, working ] ) {
            const node = createMeshNode( scene );
            node.setMaterialHook( hook );
            scene.addNode( node );
        }

        // 収集と描画を 1 フレーム進め、描いた数と積まなかった数を返す
        const frame = ( { scene, viewer }, number ) => {
            viewer.frame_number = number;
            scene.updateNodeFrame( createStage( viewer ) );
            const { encoded, unready } = drawCollected( scene );
            return { encoded: encoded.length, unready };
        };

        expect( frame( failing, 1 ) ).toEqual( { encoded: 0, unready: 1 } );
        expect( hook.isBrokenFor( failing.scene.glenv ) ).toBe( true );
        expect( hook.isBrokenFor( working.scene.glenv ) ).toBe( false );
        expect( frame( failing, 2 ) ).toEqual( { encoded: 1, unready: 0 } );
        expect( failing.scene._renderables[0].hook ).toBeUndefined();

        // もう一方のコンテキストは自分でコンパイルし、フック付きで描く
        expect( frame( working, 1 ) ).toEqual( { encoded: 1, unready: 0 } );
        expect( hook.isBrokenFor( working.scene.glenv ) ).toBe( false );
        expect( working.scene._renderables[0].hook ).toBe( hook );
        expect( working.scene._renderables[0].model_material.options.hook.hashFor( working.scene.glenv ) ).toBe( hook.hashFor( working.scene.glenv ) );
        expect( hook.isBrokenFor( failing.scene.glenv ) ).toBe( true );
        expect( hook.compileErrorFor( failing.scene.glenv ) ).toContain( "test compile error" );
        expect( hook.compileErrorFor( working.scene.glenv ) ).toBeUndefined();

        // 宣言が変わると両方の記録が消え、次の描画でそれぞれコンパイルし直す
        hook.setFloat( "blend", 0.5 );
        expect( hook.isBrokenFor( failing.scene.glenv ) ).toBe( false );
        expect( hook.isBrokenFor( working.scene.glenv ) ).toBe( false );
        expect( frame( failing, 3 ) ).toEqual( { encoded: 0, unready: 1 } );
        expect( frame( working, 2 ) ).toEqual( { encoded: 1, unready: 0 } );
        expect( hook.isBrokenFor( failing.scene.glenv ) ).toBe( true );
        expect( hook.isBrokenFor( working.scene.glenv ) ).toBe( false );
        expect( frame( failing, 4 ) ).toEqual( { encoded: 1, unready: 0 } );
        expect( frame( working, 3 ) ).toEqual( { encoded: 1, unready: 0 } );
        expect( failing.scene._renderables[0].hook ).toBeUndefined();
        expect( working.scene._renderables[0].hook ).toBe( hook );
    }
    finally {
        warn.mockRestore();
    }
} );


test( "a mesh node logs the hook problems of its own context once across frames and only the new ones when the hook gains more", () => {
    const { scene, viewer } = createScene();
    const received = collectLogs( viewer );
    const stage = createStage( viewer );

    const hook = new MaterialHook( { fragment_glsl: FRAGMENT_HOOK } );
    // 別のコンテキストの理由は、このシーンのノードからは出ない
    hook.markCompileFailed( {}, new MaprayError( "missing_capability", "no texture units in the other context",
                                                  { feature: "MaterialHook texture units" } ) );
    hook.markCompileFailed( scene.glenv, new Error( "compile error" ) );

    const node = createMeshNode( scene );
    node.setMaterialHook( hook );
    scene.addNode( node );

    for ( let frame = 1; frame <= 3; ++frame ) {
        viewer.frame_number = frame;
        scene.updateNodeFrame( stage );
    }
    expect( received.map( item => [ item.code, item.feature, item.target ] ) )
        .toEqual( [ [ "shader_error", "MaterialHook shader", node ] ] );
    expect( received[0].message ).toContain( "node '" );
    expect( received[0].message ).toContain( "compile error" );

    // 宣言が変わると記録が消え、その後の失敗だけが新しく出る
    hook.setFloat( "blend", 0.5 );
    hook.markCompileFailed( scene.glenv, new Error( "compile error after the change" ) );
    viewer.frame_number = 4;
    scene.updateNodeFrame( stage );
    expect( received.map( item => item.feature ) ).toEqual( [ "MaterialHook shader", "MaterialHook shader" ] );
    expect( received[1].message ).toContain( "after the change" );
} );


// --- 3D Tiles の variant ---------------------------------------------------

test.each( [
    [ "fragment", { fragment_glsl: FRAGMENT_HOOK } ],
    [ "vertex", { vertex_glsl: VERTEX_HOOK } ],
] )( "a tile hook with a %s macro name collision logs a shader error and draws without the hook", ( stage, source ) => {
    const { scene, renderer } = createTilesFixture();
    const glenv = renderer._viewer.glenv;
    const hook = new MaterialHook( source );
    hook.setFloat( "FEATURE_STYLE", 1 );
    scene.setMaterialHook( hook );
    const materialOf = () => renderer._getOrCreateMaterial( "basic", AtmosphereLightingMode.PHYSICAL, {
        hook: renderer._effectiveHook(), use_feature_style: true,
    } );

    // 衝突はバリアントを作るときに分かるので、最初の解決からフック無しで描く
    const plain = materialOf();
    expect( plain._options.hook ).toBeUndefined();
    expect( hook.isBrokenFor( glenv ) ).toBe( true );
    expect( hook.logsFor( glenv ) ).toEqual( [ expect.objectContaining( {
        code: "shader_error",
        message: expect.stringContaining( stage + " shader" ),
    } ) ] );
    expect( emitTileDraw( renderer, plain, MeshPrimitives.createBoxMesh( glenv ) ) ).toEqual( { encoded: [ expect.anything() ], unready: 0 } );
    expect( materialOf() ).toBe( plain );
    expect( hook.logsFor( glenv ) ).toHaveLength( 1 );
} );


test( "tile variants carry the hook hash in the cache key and revert on release", () => {
    const { scene, renderer } = createTilesFixture();

    renderer._ensureMaterialsForCurrentMode( false );
    const plain_basic = renderer._basic_material;
    const plain_keys = Object.keys( renderer._shader_cache ).sort();

    const hook = new MaterialHook( { fragment_glsl: FRAGMENT_HOOK } );
    scene.setMaterialHook( hook );
    renderer._ensureMaterialsForCurrentMode( false );

    expect( renderer._basic_material ).not.toBe( plain_basic );
    expect( renderer._basic_material.pipeline_variant.hook.hashFor( renderer._viewer.glenv ) ).toBe( hook.hashFor( renderer._viewer.glenv ) );
    expect( renderer._shader_cache[`tiles3d_basic_${AtmosphereLightingMode.PHYSICAL}_H${hook.hashFor( renderer._viewer.glenv )}`] )
        .toBe( renderer._basic_material );

    // fragment だけのフックは RID を共有のままにする
    expect( renderer._rid_material._options.hook ).toBeUndefined();

    // 解除でフック無しの variant の同一インスタンスに戻る (フック無しのキーは元のまま)
    scene.setMaterialHook( null );
    renderer._ensureMaterialsForCurrentMode( false );
    expect( renderer._basic_material ).toBe( plain_basic );
    const keys_after = Object.keys( renderer._shader_cache ).sort();
    for ( const key of plain_keys ) {
        expect( keys_after ).toContain( key );
    }
    // 追加されたのはフック付きキーだけ
    for ( const key of keys_after ) {
        if ( !plain_keys.includes( key ) ) {
            expect( key ).toContain( `_H${hook.hashFor( GLENV )}` );
        }
    }
} );


test( "a vertex hook produces a hook-keyed tile RID variant", () => {
    const { scene, renderer } = createTilesFixture();
    const hook = new MaterialHook( { vertex_glsl: VERTEX_HOOK } );
    scene.setMaterialHook( hook );
    renderer._ensureMaterialsForCurrentMode( false );

    expect( renderer._rid_material.pipeline_variant.hook.hashFor( renderer._viewer.glenv ) ).toBe( hook.hashFor( renderer._viewer.glenv ) );
    expect( renderer._shader_cache[`tiles3d_rid_H${hook.hashFor( renderer._viewer.glenv )}`] ).toBe( renderer._rid_material );

    scene.setMaterialHook( null );
    renderer._ensureMaterialsForCurrentMode( false );
    expect( renderer._rid_material._options.hook ).toBeUndefined();
    expect( renderer._shader_cache["tiles3d_rid"] ).toBe( renderer._rid_material );
} );


test( "a tile hook that fails to compile falls back to the plain variants and is reported to the tiles scene once", () => {
    const stub = createFailingGLStub( "MAPRAY_TEST_FAIL" );
    const { scene, renderer } = createTilesFixture( stub );
    const glenv = renderer._viewer.glenv;
    const reported = [];
    scene.log = error => { reported.push( error.toLogItem( "rendering" ) ); };
    // 主描画とピックの variant を、TileRenderer の描画の入口で 1 つずつ積む
    const drawFrame = () => {
        renderer._ensureMaterialsForCurrentMode( false );
        return [ renderer._basic_material, renderer._rid_material ].map( material => {
            const { encoded, unready } = emitTileDraw( renderer, material, MeshPrimitives.createBoxMesh( glenv ) );
            return { encoded: encoded.length, unready };
        } );
    };

    const hook = new MaterialHook( { fragment_glsl: "/*MAPRAY_TEST_FAIL*/" + FRAGMENT_HOOK } );
    scene.setMaterialHook( hook );

    // 解決ではコンパイルしない。描くときの検証で失敗し、フック付きの描画は積まない (fragment だけのフックは RID に入らない)
    expect( drawFrame() ).toEqual( [ { encoded: 0, unready: 1 }, { encoded: 1, unready: 0 } ] );
    expect( hook.isBrokenFor( glenv ) ).toBe( true );
    expect( stub.failed_compiles ).toBe( 1 );
    expect( reported ).toEqual( [] );

    // 次のフレームは最初からフック無しで解決して描き (再試行しない)、前のフレームの失敗を通知する
    expect( drawFrame() ).toEqual( [ { encoded: 1, unready: 0 }, { encoded: 1, unready: 0 } ] );
    expect( renderer._basic_material._options.hook ).toBeUndefined();
    drawFrame();
    expect( stub.failed_compiles ).toBe( 1 );
    expect( reported.map( info => [ info.code, info.feature, info.target, info.level, info.source ] ) ).toEqual( [
        [ "shader_error", "MaterialHook shader", undefined, "warning", "rendering" ],
    ] );
    expect( reported[0].message ).toContain( "MaterialHook shader compile failed" );
} );


test( "tile variants run the vertex insertion points in order, and the tile RID variant binds the world matrix only for materialVertexWorld", () => {
    const vertex = "void materialVertexMesh( inout VertexInputs v ) { v.position.x += 1.0; }\n"
                 + "void materialVertex( inout VertexInputs v ) { v.position.y += 1.0; }\n"
                 + "void materialVertexWorld( inout VertexInputs v ) { v.position.z += 1.0; v.custom0 = vec4( 1.0 ); }";
    const fragment = "void material( inout MaterialInputs m ) { m.baseColor = m.custom0; }";
    const build = ( hook, options ) => {
        const material = new Tiles3DMaterial( createGLEnvStub( createGLStub() ), { ...options, hook } );
        const { vertex, fragment } = pipelineGlslOf( material );
        return { material, vs: vertex, fs: fragment };
    };
    const hook = new MaterialHook( { vertex_glsl: vertex, fragment_glsl: fragment } );
    for ( const options of [ { rid_material: true }, { has_normal: true } ] ) {
        const { vs } = build( hook, options );
        const calls = [ "materialVertexMesh( mapray_hook_vertex );", "materialVertex( mapray_hook_vertex );", "materialVertexWorld( mapray_hook_vertex );" ]
            .map( call => vs.indexOf( call ) );
        expect( calls.every( i => i > 0 ) ).toBe( true );
        expect( [ ...calls ].sort( ( a, b ) => a - b ) ).toEqual( calls );
        expect( vs ).toContain( "#define MAPRAY_HOOK_CUSTOM0\n" );
    }
    expect( build( hook, { has_normal: true } ).fs ).toContain( "#define MAPRAY_HOOK_CUSTOM0\n" );

    const to_gocs = GeoMath.setIdentity( GeoMath.createMatrix() );
    to_gocs[12] = 4000000;
    const identity = GeoMath.setIdentity( GeoMath.createMatrix() );
    // 書かなかった uniform は記録先を埋めた値のまま残る
    const bound = ( rid_hook, options = { rid_material: true } ) => {
        const { material } = build( rid_hook, options );
        const draw = recordDrawOverSentinel( material, material.draw_uniforms, () => material.setParameters( identity, identity, to_gocs ) );
        const written = name => !draw.uniform( name ).every( ( value, i ) => value === draw.unwritten( name )[i] );
        return {
            translation: written( "u_obj_to_gocs" ) ? [ draw.uniform( "u_obj_to_gocs" )[12] ] : [],
            linear: written( "u_gocs_to_obj_linear" ) ? 1 : 0,
        };
    };
    expect( bound( hook ) ).toEqual( { translation: [ 4000000 ], linear: 1 } );
    expect( bound( hook, { has_normal: true } ) ).toEqual( { translation: [ 4000000 ], linear: 1 } );
    expect( bound( new MaterialHook( { vertex_glsl: VERTEX_HOOK } ) ) ).toEqual( { translation: [], linear: 0 } );
    expect( bound( new MaterialHook( { vertex_glsl: VERTEX_HOOK } ), { has_normal: true } ) ).toEqual( { translation: [ 4000000 ], linear: 0 } );
} );


// --- materialFinal と lodFade ---------------------------------------------

const FINAL_HOOK = "void materialFinal( inout FinalInputs f ) { f.color = vec3( 0.0, 1.0, 0.0 ); }";
const FRAGMENT_POINT_DEFINES = [ "HAS_MATERIAL_HOOK_MATERIAL", "HAS_MATERIAL_HOOK_FINAL" ];

/** fragmentShaderBlock が定義するフラグメントの差し込み点の define の名前 */
function fragmentPointDefines( hook )
{
    const block = hook.fragmentShaderBlock();
    return FRAGMENT_POINT_DEFINES.filter( name => block.includes( "#define " + name + "\n" ) );
}


test( "each fragment insertion point is detected from its function definition, and a source without one calls material", () => {
    const cases = [
        [ FRAGMENT_HOOK, [ "HAS_MATERIAL_HOOK_MATERIAL" ] ],
        [ FINAL_HOOK, [ "HAS_MATERIAL_HOOK_FINAL" ] ],
        [ FRAGMENT_HOOK + "\n" + FINAL_HOOK, FRAGMENT_POINT_DEFINES ],
        [ "void  materialFinal\n( inout FinalInputs f ) {}", [ "HAS_MATERIAL_HOOK_FINAL" ] ],
        // 名前の誤りは material の呼び出しのコンパイルエラーとして報告させる
        [ "void materialfinal( inout FinalInputs f ) {}", [ "HAS_MATERIAL_HOOK_MATERIAL" ] ],
    ];
    for ( const [ fragment, defines ] of cases ) {
        const hook = new MaterialHook( { fragment_glsl: fragment, instance_attributes: [ { name: "speed", size: 1 } ] } );
        expect( fragmentPointDefines( hook ) ).toEqual( defines );
        const final = defines.includes( "HAS_MATERIAL_HOOK_FINAL" );
        expect( hook.has_final ).toBe( final );
        const block = hook.fragmentShaderBlock();
        expect( block.includes( "struct FinalInputs {\n    vec3  color;\n    float alpha;\n" ) ).toBe( final );
        if ( final ) {
            expect( block ).toContain( "    int   level;\n    float fade;\n    vec3  position;\n    vec2  frag_coord;\n    vec4  custom0;\n    vec4  custom1;\n    float instance_speed;\n};" );
        }
    }
    expect( fragmentPointDefines( new MaterialHook( { vertex_glsl: VERTEX_HOOK } ) ) ).toEqual( [] );
    expect( new MaterialHook( { vertex_glsl: VERTEX_HOOK } ).has_final ).toBe( false );
    // FinalInputs のメンバ参照も LOD の入力として数える
    expect( new MaterialHook( { fragment_glsl: "void materialFinal( inout FinalInputs f ) { if ( f.level == 1 ) discard; }" } ).reads_lod ).toBe( true );
} );


test( "hooks with different sets of fragment insertion points get different hashes and model variant keys", () => {
    const sets = [ [ FRAGMENT_HOOK ], [ FINAL_HOOK ], [ FRAGMENT_HOOK, FINAL_HOOK ] ];
    const hooks = sets.map( set => new MaterialHook( { fragment_glsl: set.join( "\n" ) } ) );
    expect( new Set( hooks.map( h => h.hashFor( GLENV ) ) ).size ).toBe( sets.length );
    expect( new Set( hooks.map( hook => ModelMaterial.cacheKeyFor( { hook }, GLENV ) ) ).size ).toBe( sets.length );
    expect( new Set( hooks.map( hook => ModelMaterial.cacheKeyFor( { hook, is_unlit: true }, GLENV ) ) ).size ).toBe( sets.length );
} );


test( "a materialFinal hook is linked into unlit variants, and a hook with only material is not", () => {
    const { scene, viewer } = createScene();
    const stage = createStage( viewer );
    const final = new MaterialHook( { fragment_glsl: FRAGMENT_HOOK + "\n" + FINAL_HOOK } );
    const material_only = new MaterialHook( { fragment_glsl: FRAGMENT_HOOK } );
    const nodes = [ final, material_only, null ].map( hook => {
        const node = createMeshNode( scene, { unlit: true } );
        if ( hook ) node.setMaterialHook( hook );
        scene.addNode( node );
        return node;
    } );
    scene.updateNodeFrame( stage );
    const [ a, b, c ] = scene._renderables;
    expect( a.model_material._options.is_unlit ).toBe( true );
    expect( a.model_material.options.hook.hashFor( scene.glenv ) ).toBe( final.hashFor( scene.glenv ) );
    expect( a.model_material ).not.toBe( c.model_material );
    // material だけのフックは unlit に介入しない
    expect( b.model_material ).toBe( c.model_material );
    expect( nodes.length ).toBe( 3 );

    const [ hooked, plain ] = [ a, c ].map( r => pipelineGlslOf( r.model_material ).fragment );
    for ( const fragment of [ hooked, plain ] ) {
        expect( fragment ).toContain( "out vec4 frag_color;" );
        expect( fragment ).toContain( "#define UNLIT" );
    }
    expect( hooked ).toContain( "#define HAS_MATERIAL_HOOK_FINAL\n" );
    expect( hooked ).toContain( "#define HAS_MATERIAL_HOOK\n" );
    expect( hooked ).toContain( "materialFinal( f );" );
    expect( plain ).not.toContain( "#define HAS_MATERIAL_HOOK" );
} );


test( "materialFinal runs only in the main pass: the RID and shadow depth variants leave it out", () => {
    const hook = new MaterialHook( { vertex_glsl: VERTEX_HOOK, fragment_glsl: FINAL_HOOK } );
    for ( const extra of [ {}, { has_instancing: true }, { is_unlit: true } ] ) {
        const main = { has_normal: true, ...extra, hook };
        const { vertex: main_vs, fragment: main_fs } = ModelPipeline.glsl( main );
        expect( main_fs ).toContain( "#define HAS_MATERIAL_HOOK_FINAL\n" );
        expect( main_fs ).toContain( "materialFinal( f );" );
        expect( main_vs ).toContain( "materialVertex( mapray_hook_vertex );" );
        for ( const options of [ ModelMaterial.ridOptionsFor( main ), ModelMaterial.depthOptionsFor( main ) ] ) {
            const { vertex: vs, fragment: fs } = ModelPipeline.glsl( options );
            // 頂点フックはピックと影にも入る
            expect( vs ).toContain( "materialVertex( mapray_hook_vertex );" );
            expect( vs + fs ).not.toContain( "materialFinal" );
        }
    }
} );


test( "the fragment reads the level of an instance from the LOD varying and of a single node from a uniform", () => {
    const hook = new MaterialHook( { fragment_glsl: "void materialFinal( inout FinalInputs f ) { f.color.r = float( f.level ); }" } );
    const { vertex: instanced_vs, fragment: instanced_fs } = ModelPipeline.glsl( { has_normal: true, has_instancing: true, hook } );
    expect( instanced_vs ).toContain( "    v_instance_lod = a_instance_lod;\n" );
    expect( instanced_fs ).toContain( "flat in vec3 v_instance_lod;" );
    // 3 番目の値は 4 · level + 2 + fade (InstanceBuffer の encodeLevelFade)
    expect( instanced_fs ).toContain( "#define MAPRAY_HOOK_LOD_level int( v_instance_lod.z ) / 4\n" );
    expect( instanced_fs ).toContain( "#define MAPRAY_HOOK_LOD_fade v_instance_lod.z - float( 4 * ( int( v_instance_lod.z ) / 4 ) + 2 )\n" );
    expect( instanced_fs ).toMatch( /#define MAPRAY_HOOK_FILL_FINAL_INPUTS\( s \).* s\.level = MAPRAY_HOOK_LOD_level;/ );
    const { fragment: single_fs } = ModelPipeline.glsl( { has_normal: true, hook } );
    expect( single_fs ).toContain( "uniform highp int u_level;" );
} );


test( "tile variants call materialFinal in the main variant only", () => {
    const build = options => pipelineGlslOf( new Tiles3DMaterial( createGLEnvStub( createGLStub() ), options ) ).fragment;
    const hook = new MaterialHook( { vertex_glsl: VERTEX_HOOK, fragment_glsl: FINAL_HOOK } );
    const main = build( { has_normal: true, hook } );
    expect( main ).toContain( "#define HAS_MATERIAL_HOOK_FINAL\n" );
    expect( main ).toContain( "frag_color = tiles3d_hookFinal( vec4( out_color, color.a ) );" );
    expect( build( { rid_material: true, hook } ) ).not.toContain( "materialFinal" );
} );


test( "lodFade builds a materialFinal hook that reads fade and not lod_blend, combined with the given source", () => {
    const fade = MaterialHook.lodFade();
    expect( fragmentPointDefines( fade ) ).toEqual( [ "HAS_MATERIAL_HOOK_FINAL" ] );
    expect( [ fade.has_final, fade.has_vertex, fade.reads_lod, fade.reads_fade ] ).toEqual( [ true, false, true, true ] );
    // 4×4 の Bayer 行列の閾値 b について、切り替えた後のレベル (fade > 0) は b >= fade を、前のレベル (fade < 0) は b < -fade を捨てる
    const block = fade.fragmentShaderBlock();
    expect( block ).toContain( "int[16]( 0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5 )" );
    expect( block ).toContain( "if ( f.fade > 0.0 ? threshold >= f.fade : threshold < -f.fade ) discard;" );
    expect( block.slice( block.indexOf( "void materialFinal" ) ) ).not.toContain( "lod_blend" );
    // 呼ぶたびに新しいフックで、シェーダーは共有する
    const other = MaterialHook.lodFade();
    expect( other ).not.toBe( fade );
    expect( other.hashFor( GLENV ) ).toBe( fade.hashFor( GLENV ) );

    const combined = MaterialHook.lodFade( { fragment_glsl: FRAGMENT_HOOK, vertex_glsl: VERTEX_HOOK, instance_attributes: [ { name: "speed", size: 1 } ] } );
    expect( fragmentPointDefines( combined ) ).toEqual( FRAGMENT_POINT_DEFINES );
    expect( combined.has_vertex ).toBe( true );
    expect( combined.instance_attributes ).toEqual( [ [ "speed", 1 ] ] );
    expect( combined.hashFor( GLENV ) ).not.toBe( fade.hashFor( GLENV ) );

    expect( () => MaterialHook.lodFade( { fragment_glsl: FINAL_HOOK } ) ).toThrow( "must not define materialFinal" );
    expect( () => MaterialHook.lodFade( { instance_attributes: [ { name: "level", size: 1 } ] } ) ).toThrow( /instance attribute name/ );
} );


// --- WGSL の実装 ---------------------------------------------------------

const WGSL_FRAGMENT_HOOK = `
fn material( m: ptr<function, MaterialInputs> ) {
    (*m).baseColor = vec4<f32>( 1.0, 0.0, 0.0, (*m).baseColor.a );
}`;

const WGSL_FINAL_HOOK = "fn materialFinal( f: ptr<function, FinalInputs> ) { (*f).color = vec3<f32>( 0.0, 1.0, 0.0 ); }";

const WGSL_VERTEX_HOOK = `
fn materialVertex( v: ptr<function, VertexInputs> ) {
    (*v).position.z += 1.0;
}`;

// クラスの JSDoc の表のメンバー [名前, GLSL の型, WGSL の型] (宣言の順)
const MATERIAL_INPUTS_MEMBERS = [
    [ "baseColor", "vec4", "vec4<f32>" ], [ "metallic", "float", "f32" ], [ "roughness", "float", "f32" ],
    [ "emissive", "vec3", "vec3<f32>" ], [ "normal", "vec3", "vec3<f32>" ], [ "occlusion", "float", "f32" ],
    [ "position", "vec3", "vec3<f32>" ], [ "altitude", "float", "f32" ], [ "texcoord", "vec2", "vec2<f32>" ],
    [ "frag_coord", "vec2", "vec2<f32>" ], [ "screen_error", "float", "f32" ], [ "lod_blend", "float", "f32" ],
    [ "fade", "float", "f32" ], [ "custom0", "vec4", "vec4<f32>" ], [ "custom1", "vec4", "vec4<f32>" ],
];
const FINAL_INPUTS_MEMBERS = [
    [ "color", "vec3", "vec3<f32>" ], [ "alpha", "float", "f32" ], [ "screen_error", "float", "f32" ],
    [ "lod_blend", "float", "f32" ], [ "level", "int", "i32" ], [ "fade", "float", "f32" ],
    [ "position", "vec3", "vec3<f32>" ], [ "frag_coord", "vec2", "vec2<f32>" ],
    [ "custom0", "vec4", "vec4<f32>" ], [ "custom1", "vec4", "vec4<f32>" ],
];
const VERTEX_INPUTS_MEMBERS = [
    [ "position", "vec3", "vec3<f32>" ], [ "normal", "vec3", "vec3<f32>" ], [ "texcoord", "vec2", "vec2<f32>" ],
    [ "screen_error", "float", "f32" ], [ "lod_blend", "float", "f32" ], [ "level", "int", "i32" ],
    [ "fade", "float", "f32" ], [ "custom0", "vec4", "vec4<f32>" ], [ "custom1", "vec4", "vec4<f32>" ],
];
// instance_attributes: [ { name: "speed", size: 1 }, { name: "dir", size: 3 } ] が足すメンバー
const INSTANCE_MEMBERS = [ [ "instance_speed", "float", "f32" ], [ "instance_dir", "vec3", "vec3<f32>" ] ];


/** block の中の struct name のメンバー [名前, 型] (宣言の順)。GLSL は "型 名前;"、WGSL は "名前 : 型," */
function structMembers( block, name, wgsl )
{
    const begin = block.indexOf( "struct " + name + " {\n" );
    if ( begin < 0 ) return null;
    const body = block.slice( block.indexOf( "\n", begin ) + 1, block.indexOf( "\n}", begin ) );
    return body.split( "\n" ).map( line => {
        const m = wgsl ? line.match( /^\s*(\w+)\s*:\s*([\w<>]+),$/ ) : line.match( /^\s*(\w+)\s+(\w+);$/ );
        return wgsl ? [ m[1], m[2] ] : [ m[2], m[1] ];
    } );
}


function createBothLanguageHook( extra = {} )
{
    return new MaterialHook( { fragment_glsl: FRAGMENT_HOOK + "\n" + FINAL_HOOK, vertex_glsl: VERTEX_HOOK,
                               fragment_wgsl: WGSL_FRAGMENT_HOOK + "\n" + WGSL_FINAL_HOOK, vertex_wgsl: WGSL_VERTEX_HOOK,
                               instance_attributes: [ { name: "speed", size: 1 }, { name: "dir", size: 3 } ], ...extra } );
}


test( "the WGSL blocks declare the input structs with the same members in the same order as the GLSL blocks", () => {
    const hook = createBothLanguageHook();
    const cases = [
        [ "MaterialInputs", MATERIAL_INPUTS_MEMBERS, language => hook.fragmentShaderBlock( language ) ],
        [ "FinalInputs",    FINAL_INPUTS_MEMBERS,    language => hook.fragmentShaderBlock( language ) ],
        [ "VertexInputs",   VERTEX_INPUTS_MEMBERS,   language => hook.vertexShaderBlock( language ) ],
    ];
    for ( const [ name, members, blockOf ] of cases ) {
        const expected = [ ...members, ...INSTANCE_MEMBERS ];
        expect( structMembers( blockOf( "glsl" ), name, false ) ).toEqual( expected.map( ( [ n, glsl ] ) => [ n, glsl ] ) );
        expect( structMembers( blockOf( "wgsl" ), name, true ) ).toEqual( expected.map( ( [ n, , wgsl ] ) => [ n, wgsl ] ) );
    }
    // 引数を省くと GLSL
    expect( hook.fragmentShaderBlock() ).toBe( hook.fragmentShaderBlock( "glsl" ) );
    expect( hook.vertexShaderBlock() ).toBe( hook.vertexShaderBlock( "glsl" ) );
} );


test( "the WGSL blocks hold the defines, the attribute defaults, the constant and the user source, and declare no uniform or texture", () => {
    const hook = createBothLanguageHook();
    hook.setFloat( "blend", 0.5 );
    hook.setVector3( "tint", [1, 0, 0] );
    hook.setTexture( "mask", {} );
    const fragment = hook.fragmentShaderBlock( "wgsl" );
    const vertex   = hook.vertexShaderBlock( "wgsl" );
    expect( fragment.startsWith( "#define HAS_MATERIAL_HOOK_MATERIAL\n#define HAS_MATERIAL_HOOK_FINAL\n" ) ).toBe( true );
    expect( vertex.startsWith( "#define HAS_MATERIAL_HOOK_VERTEX_NODE\n" ) ).toBe( true );
    for ( const block of [ fragment, vertex ] ) {
        expect( block ).toContain( "#ifndef MAPRAY_INSTANCE_ATTR_speed\n#define MAPRAY_INSTANCE_ATTR_speed f32( 0.0 )\n#endif\n" );
        expect( block ).toContain( "#define MAPRAY_INSTANCE_ATTR_dir vec3<f32>( 0.0 )\n" );
        expect( block ).not.toMatch( /uniform|\bblend\b|\btint\b|\bmask\b/ );
    }
    expect( fragment ).toContain( "#define MAPRAY_HOOK_FILL_MATERIAL_INPUTS( s ) s.frag_coord = mapray_frag_position.xy;" );
    expect( fragment ).toContain( " s.custom1 = vec4<f32>( 0.0 ); s.instance_speed = MAPRAY_INSTANCE_ATTR_speed; s.instance_dir = MAPRAY_INSTANCE_ATTR_dir;\n" );
    expect( vertex ).toContain( "#define MAPRAY_HOOK_FILL_VERTEX_INPUTS( s ) s.screen_error = MAPRAY_HOOK_LOD_screen_error; s.lod_blend = MAPRAY_HOOK_LOD_lod_blend; s.level = MAPRAY_HOOK_LOD_level; s.fade = MAPRAY_HOOK_LOD_fade; s.custom0 = vec4<f32>( 0.0 ); s.custom1 = vec4<f32>( 0.0 );"
        + " s.instance_speed = MAPRAY_INSTANCE_ATTR_speed; s.instance_dir = MAPRAY_INSTANCE_ATTR_dir;\n" );
    expect( fragment ).toContain( "const mapray_hook_earth_radius : f32 = 6378137.0;\n" );
    expect( fragment.endsWith( WGSL_FRAGMENT_HOOK + "\n" + WGSL_FINAL_HOOK + "\n" ) ).toBe( true );
    expect( vertex.endsWith( WGSL_VERTEX_HOOK + "\n" ) ).toBe( true );
    // GLSL のブロックは今までどおり uniform を宣言する
    expect( hook.fragmentShaderBlock( "glsl" ) ).toContain( "uniform float blend;\nuniform vec3 tint;\nuniform sampler2D mask;\n" );
} );


test( "insertion points, custom varyings and member reads are detected in each language's own source", () => {
    const hook = new MaterialHook( {
        fragment_glsl: "void materialFinal( inout FinalInputs f ) { f.alpha = f.custom1.x + f.fade; }",
        vertex_glsl:   "void materialVertexWorld( inout VertexInputs v ) {}",
        fragment_wgsl: "fn materialFinal( f: ptr<function, FinalInputs> ) { (*f).alpha = (*f).custom1.x + (*f).fade; }",
        vertex_wgsl:   "fn materialVertexWorld( v: ptr<function, VertexInputs> ) {} // void materialVertex(",
    } );
    const defines = block => block.split( "\n" ).filter( line => line.startsWith( "#define HAS_MATERIAL_HOOK" ) || line.startsWith( "#define MAPRAY_HOOK_CUSTOM" ) );
    for ( const language of [ "glsl", "wgsl" ] ) {
        expect( defines( hook.fragmentShaderBlock( language ) ) ).toEqual( [ "#define HAS_MATERIAL_HOOK_FINAL", "#define MAPRAY_HOOK_CUSTOM1" ] );
        expect( defines( hook.vertexShaderBlock( language ) ) ).toEqual( [ "#define HAS_MATERIAL_HOOK_VERTEX_WORLD", "#define MAPRAY_HOOK_CUSTOM1" ] );
        expect( hook.fragmentShaderBlock( language ) ).toContain( "struct FinalInputs" );
    }
    expect( [ hook.has_fragment, hook.has_final, hook.has_vertex, hook.has_vertex_world, hook.reads_lod, hook.reads_fade ] )
        .toEqual( [ true, true, true, true, true, true ] );

    // GLSL の書き方の定義は WGSL の差し込み点にならない (定義が無いソースは material・materialVertex を呼ぶ)
    const glsl_style = new MaterialHook( { fragment_wgsl: FINAL_HOOK, vertex_wgsl: "void materialVertexWorld( inout VertexInputs v ) {}" } );
    expect( defines( glsl_style.fragmentShaderBlock( "wgsl" ) ) ).toEqual( [ "#define HAS_MATERIAL_HOOK_MATERIAL" ] );
    expect( defines( glsl_style.vertexShaderBlock( "wgsl" ) ) ).toEqual( [ "#define HAS_MATERIAL_HOOK_VERTEX_NODE" ] );
    expect( [ glsl_style.has_final, glsl_style.has_vertex_world ] ).toEqual( [ false, false ] );
    // 一方の言語だけのフックの他方のブロックはフックポイントを持たない
    expect( defines( glsl_style.fragmentShaderBlock( "glsl" ) ) ).toEqual( [] );

    // コメントの中の定義と参照は数えない
    const commented = new MaterialHook( { fragment_wgsl: "/* fn materialFinal( */ fn material( m: ptr<function, MaterialInputs> ) {} // (*m).fade" } );
    expect( defines( commented.fragmentShaderBlock( "wgsl" ) ) ).toEqual( [ "#define HAS_MATERIAL_HOOK_MATERIAL" ] );
    expect( [ commented.has_final, commented.reads_lod ] ).toEqual( [ false, false ] );
} );


const AGREEMENT_ERROR = "MaterialHook: the GLSL and WGSL sources of a stage must define the same hook points and read the same inputs: ";

/** [has_fragment, has_final, has_vertex, has_vertex_world, reads_lod, reads_fade] */
function features( hook )
{
    return [ hook.has_fragment, hook.has_final, hook.has_vertex, hook.has_vertex_world, hook.reads_lod, hook.reads_fade ];
}


test( "GLSL and WGSL sources that agree on each stage make a hook", () => {
    const hook = new MaterialHook( {
        fragment_glsl: FRAGMENT_HOOK + "\nvoid materialFinal( inout FinalInputs f ) { f.alpha = f.custom0.x * f.screen_error; }",
        vertex_glsl:   "void materialVertexMesh( inout VertexInputs v ) {}\nvoid materialVertexWorld( inout VertexInputs v ) { v.position.z += v.fade; }",
        fragment_wgsl: WGSL_FRAGMENT_HOOK + "\nfn materialFinal( f: ptr<function, FinalInputs> ) { (*f).alpha = (*f).custom0.x * (*f).screen_error; }",
        vertex_wgsl:   "fn materialVertexMesh( v: ptr<function, VertexInputs> ) {}\nfn materialVertexWorld( v: ptr<function, VertexInputs> ) { (*v).position.z += (*v).fade; }",
    } );
    expect( features( hook ) ).toEqual( [ true, true, true, true, true, true ] );
    // 定義が見つからないソースは既定のフックポイント (material・materialVertex) として比べる (名前の誤りはコンパイルで報告する)
    expect( () => new MaterialHook( { fragment_glsl: FRAGMENT_HOOK, fragment_wgsl: "fn materail( m: ptr<function, MaterialInputs> ) {}",
                                      vertex_glsl: VERTEX_HOOK, vertex_wgsl: "fn materialVertx( v: ptr<function, VertexInputs> ) {}" } ) ).not.toThrow();
    // lodFade は materialFinal を両方の言語に足す
    expect( features( MaterialHook.lodFade( { fragment_glsl: FRAGMENT_HOOK, fragment_wgsl: WGSL_FRAGMENT_HOOK } ) ) )
        .toEqual( [ true, true, false, false, true, true ] );
} );


test( "a fragment hook point that differs between the languages throws", () => {
    expect( () => new MaterialHook( { fragment_glsl: FRAGMENT_HOOK + "\n" + FINAL_HOOK, fragment_wgsl: WGSL_FRAGMENT_HOOK } ) )
        .toThrow( new Error( AGREEMENT_ERROR + "options.fragment_glsl uses the hook point materialFinal but options.fragment_wgsl does not" ) );
    expect( () => new MaterialHook( { fragment_glsl: FRAGMENT_HOOK, fragment_wgsl: WGSL_FINAL_HOOK } ) )
        .toThrow( new Error( AGREEMENT_ERROR + "options.fragment_glsl uses the hook point material but options.fragment_wgsl does not; "
                                             + "options.fragment_wgsl uses the hook point materialFinal but options.fragment_glsl does not" ) );
} );


test( "a vertex hook point that differs between the languages throws", () => {
    expect( () => new MaterialHook( { vertex_glsl: VERTEX_HOOK, vertex_wgsl: WGSL_VERTEX_HOOK + "\nfn materialVertexWorld( v: ptr<function, VertexInputs> ) {}" } ) )
        .toThrow( new Error( AGREEMENT_ERROR + "options.vertex_wgsl uses the hook point materialVertexWorld but options.vertex_glsl does not" ) );
    expect( () => new MaterialHook( { fragment_glsl: FRAGMENT_HOOK, fragment_wgsl: WGSL_FRAGMENT_HOOK,
                                      vertex_glsl: "void materialVertexMesh( inout VertexInputs v ) {}", vertex_wgsl: WGSL_VERTEX_HOOK } ) )
        .toThrow( new Error( AGREEMENT_ERROR + "options.vertex_glsl uses the hook point materialVertexMesh but options.vertex_wgsl does not; "
                                             + "options.vertex_wgsl uses the hook point materialVertex but options.vertex_glsl does not" ) );
} );


test( "a custom varying read that differs between the languages throws", () => {
    const reads_custom0 = "void material( inout MaterialInputs m ) { m.metallic = m.custom0.x; }";
    expect( () => new MaterialHook( { fragment_glsl: reads_custom0, fragment_wgsl: WGSL_FRAGMENT_HOOK, vertex_glsl: VERTEX_HOOK, vertex_wgsl: WGSL_VERTEX_HOOK } ) )
        .toThrow( new Error( AGREEMENT_ERROR + "options.fragment_glsl reads .custom0 but options.fragment_wgsl does not" ) );
    // 頂点フックが無くても比べる
    expect( () => new MaterialHook( { fragment_glsl: reads_custom0, fragment_wgsl: WGSL_FRAGMENT_HOOK } ) ).toThrow( "reads .custom0" );
    // LOD フェードを使う場合は、`materialFinal` を追加した後のソースを比較する。
    expect( () => MaterialHook.lodFade( { fragment_glsl: reads_custom0, fragment_wgsl: WGSL_FRAGMENT_HOOK } ) )
        .toThrow( new Error( AGREEMENT_ERROR + "options.fragment_glsl reads .custom0 but options.fragment_wgsl does not" ) );
} );


test( "a fade read that differs between the languages throws", () => {
    expect( () => new MaterialHook( { fragment_glsl: "void material( inout MaterialInputs m ) { m.metallic = m.lod_blend; }",
                                      fragment_wgsl: "fn material( m: ptr<function, MaterialInputs> ) { (*m).metallic = (*m).fade; }" } ) )
        .toThrow( new Error( AGREEMENT_ERROR + "options.fragment_wgsl reads .fade but options.fragment_glsl does not" ) );
    expect( () => new MaterialHook( { vertex_glsl: "void materialVertex( inout VertexInputs v ) { v.position.z += v.fade; }", vertex_wgsl: WGSL_VERTEX_HOOK } ) )
        .toThrow( new Error( AGREEMENT_ERROR + "options.vertex_glsl reads a LOD input but options.vertex_wgsl does not; "
                                             + "options.vertex_glsl reads .fade but options.vertex_wgsl does not" ) );
} );


test( "a stage given in one language does not throw and the getters report that language's result", () => {
    const fragment_glsl_vertex_wgsl = new MaterialHook( {
        fragment_glsl: FRAGMENT_HOOK + "\n" + FINAL_HOOK,
        vertex_wgsl:   "fn materialVertexWorld( v: ptr<function, VertexInputs> ) { (*v).position.z += (*v).fade; }",
    } );
    expect( features( fragment_glsl_vertex_wgsl ) ).toEqual( [ true, true, true, true, true, true ] );
    const fragment_wgsl_vertex_glsl = new MaterialHook( {
        fragment_wgsl: "fn materialFinal( f: ptr<function, FinalInputs> ) { (*f).alpha = (*f).lod_blend; }",
        vertex_glsl:   VERTEX_HOOK,
    } );
    expect( features( fragment_wgsl_vertex_glsl ) ).toEqual( [ true, true, true, false, true, false ] );
    // 空のソースは省略と同じ
    expect( features( new MaterialHook( { fragment_glsl: "", fragment_wgsl: WGSL_FINAL_HOOK } ) ) ).toEqual( [ true, true, false, false, false, false ] );
    expect( features( new MaterialHook( { vertex_glsl: VERTEX_HOOK, vertex_wgsl: "" } ) ) ).toEqual( [ false, false, true, false, false, false ] );
} );


test( "the getters of hooks given only in GLSL", () => {
    const cases = [
        [ { fragment_glsl: FRAGMENT_HOOK },                                         [ true,  false, false, false, false, false ] ],
        [ { fragment_glsl: FINAL_HOOK },                                            [ true,  true,  false, false, false, false ] ],
        [ { fragment_glsl: "void materail( inout MaterialInputs m ) {}" },          [ true,  false, false, false, false, false ] ],
        [ { vertex_glsl: VERTEX_HOOK },                                             [ false, false, true,  false, false, false ] ],
        [ { vertex_glsl: "void materialVertx( inout VertexInputs v ) {}" },         [ false, false, true,  false, false, false ] ],
        [ { vertex_glsl: "void materialVertexWorld( inout VertexInputs v ) { v.position.z += float( v.level ); }" },
                                                                                    [ false, false, true,  true,  true,  false ] ],
        [ { fragment_glsl: "void material( inout MaterialInputs m ) { m.metallic = m.fade; }", vertex_glsl: VERTEX_HOOK },
                                                                                    [ true,  false, true,  false, true,  true  ] ],
        [ { fragment_glsl: "void material( inout MaterialInputs m ) { m.roughness = m.screen_error; }" },
                                                                                    [ true,  false, false, false, true,  false ] ],
        [ { fragment_glsl: FRAGMENT_HOOK, vertex_glsl: "void materialVertex( inout VertexInputs v ) { v.position.z += v.lod_blend; }" },
                                                                                    [ true,  false, true,  false, true,  false ] ],
    ];
    for ( const [ options, expected ] of cases ) {
        expect( features( new MaterialHook( options ) ) ).toEqual( expected );
    }
    expect( features( MaterialHook.lodFade() ) ).toEqual( [ true, true, false, false, true, true ] );
    expect( features( MaterialHook.lodFade( { fragment_glsl: FRAGMENT_HOOK, vertex_glsl: VERTEX_HOOK } ) ) ).toEqual( [ true, true, true, false, true, true ] );
} );


test( "the hash changes with either WGSL source and stays with the same sources", () => {
    const base = { fragment_glsl: FRAGMENT_HOOK, vertex_glsl: VERTEX_HOOK };
    const hashes = [
        base,
        { ...base, fragment_wgsl: WGSL_FRAGMENT_HOOK },
        { ...base, vertex_wgsl: WGSL_VERTEX_HOOK },
        { ...base, fragment_wgsl: WGSL_FRAGMENT_HOOK, vertex_wgsl: WGSL_VERTEX_HOOK },
        // 同じ文字列を他方のフィールドへ置いても別のフック
        { ...base, vertex_wgsl: WGSL_FRAGMENT_HOOK },
    ].map( options => new MaterialHook( options ).hashFor( GLENV ) );
    expect( new Set( hashes ).size ).toBe( hashes.length );
    expect( new MaterialHook( { ...base, fragment_wgsl: WGSL_FRAGMENT_HOOK } ).hashFor( GLENV ) ).toBe( hashes[1] );
    expect( ModelMaterial.cacheKeyFor( { hook: new MaterialHook( { ...base, fragment_wgsl: WGSL_FRAGMENT_HOOK } ) }, GLENV ) )
        .not.toBe( ModelMaterial.cacheKeyFor( { hook: new MaterialHook( base ) }, GLENV ) );
} );


test( "the uniform format puts the vec3 values last, is shared by hooks with the same declarations and receives the values by name", () => {
    const make = () => {
        const hook = new MaterialHook( { fragment_glsl: FRAGMENT_HOOK } );
        hook.setVector3( "tint", [1, 2, 3] );
        hook.setFloat( "blend", 0.5 );
        hook.setVector4( "quad", [4, 5, 6, 7] );
        hook.setFloat( "gain", 8 );
        hook.setTexture( "mask", {} );
        return hook;
    };
    const hook = make();
    const format = hook.uniform_format;
    // std140: float は 4 バイト境界、vec3・vec4 は 16 バイト境界。テクスチャは入らない
    expect( format.uniforms.map( u => [ u.name, u.byte_offset ] ) ).toEqual( [ [ "blend", 0 ], [ "quad", 16 ], [ "gain", 32 ], [ "tint", 48 ] ] );
    expect( format.byte_size ).toBe( 64 );
    expect( make().uniform_format ).toBe( format );

    const buffer = new ArrayBuffer( format.byte_size );
    const f32 = new Float32Array( buffer );
    hook.writeUniforms( format, f32, new Int32Array( buffer ) );
    expect( Array.from( f32 ) ).toEqual( [ 0.5, 0, 0, 0, 4, 5, 6, 7, 8, 0, 0, 0, 1, 2, 3, 0 ] );
    hook.setFloat( "gain", 9 );
    hook.writeUniforms( format, f32, new Int32Array( buffer ) );
    expect( f32[8] ).toBe( 9 );
    expect( hook.uniform_format ).toBe( format );

    // 宣言が変わると別のフォーマット
    hook.setFloat( "extra", 1 );
    const extended = hook.uniform_format;
    expect( extended ).not.toBe( format );
    expect( extended.uniforms.map( u => u.name ) ).toEqual( [ "blend", "quad", "gain", "extra", "tint" ] );

    // 数値の uniform が無ければ null
    const textures_only = new MaterialHook( { fragment_glsl: FRAGMENT_HOOK } );
    textures_only.setTexture( "mask", {} );
    expect( textures_only.uniform_format ).toBeNull();
} );


test.each( [
    // [ オプション, GLSL で例外になるステージ, WGSL で例外になるステージ ]
    [ { fragment_glsl: FRAGMENT_HOOK }, null, "fragment" ],
    [ { vertex_glsl: VERTEX_HOOK }, null, "vertex" ],
    [ { fragment_wgsl: WGSL_FRAGMENT_HOOK }, "fragment", null ],
    [ { vertex_wgsl: WGSL_VERTEX_HOOK }, "vertex", null ],
    [ { fragment_glsl: FRAGMENT_HOOK, fragment_wgsl: WGSL_FRAGMENT_HOOK }, null, null ],
    [ { fragment_glsl: FRAGMENT_HOOK, fragment_wgsl: WGSL_FRAGMENT_HOOK, vertex_glsl: VERTEX_HOOK }, null, "vertex" ],
    [ { fragment_glsl: FRAGMENT_HOOK, vertex_wgsl: WGSL_VERTEX_HOOK }, "vertex", "fragment" ],
    [ { instance_attributes: [] }, null, null ],
] )( "requireSourceFor throws when the given language lacks a stage the other language has: %j", ( options, glsl, wgsl ) => {
    const hook = new MaterialHook( options );
    const { GLSL, WGSL } = Device.ShaderLanguage;
    for ( const [ language, stage, own, other, name ] of [ [ GLSL, glsl, "glsl", "wgsl", "GLSL" ], [ WGSL, wgsl, "wgsl", "glsl", "WGSL" ] ] ) {
        if ( stage === null ) {
            expect( () => hook.requireSourceFor( language ) ).not.toThrow();
        }
        else {
            expect( () => hook.requireSourceFor( language ) ).toThrow( `MaterialHook: options.${stage}_${own} is required because the viewer draws with ${name} shaders and options.${stage}_${other} is given` );
        }
    }
} );


test( "lodFade adds the WGSL materialFinal to the WGSL source and only to the languages the given fragment source is written in", () => {
    const final_of = block => block.slice( block.indexOf( "fn materialFinal" ) );

    const fade = MaterialHook.lodFade();
    fade.requireSourceFor( Device.ShaderLanguage.GLSL );
    fade.requireSourceFor( Device.ShaderLanguage.WGSL );
    const wgsl = fade.fragmentShaderBlock( "wgsl" );
    expect( wgsl ).toContain( "#define HAS_MATERIAL_HOOK_FINAL\n" );
    expect( wgsl ).not.toContain( "#define HAS_MATERIAL_HOOK_MATERIAL\n" );
    // GLSL と同じ 4×4 の Bayer 行列を、GL の gl_FragCoord と同じ向きのピクセル座標でルックアップする (ディザの並びを WebGL2 にそろえる)
    expect( final_of( wgsl ) ).toContain( "array<i32, 16>( 0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5 )" );
    expect( final_of( wgsl ) ).toContain( "vec2<i32>( mapray_gl_frag_coord( mapray_frag_position, u_atmosphere.u_screen_size.y ) ) & vec2<i32>( 3 )" );
    expect( final_of( wgsl ) ).toContain( "let threshold = ( f32( mapray_lod_fade_bayer[p.y * 4 + p.x] ) + 0.5 ) / 16.0;" );
    expect( final_of( wgsl ) ).toContain( "if ( select( ( threshold < -(*f).fade ), ( threshold >= (*f).fade ), (*f).fade > 0.0 ) ) {\n        discard;" );
    expect( final_of( wgsl ) ).not.toContain( "lod_blend" );

    const both = MaterialHook.lodFade( { fragment_glsl: FRAGMENT_HOOK, fragment_wgsl: WGSL_FRAGMENT_HOOK } );
    expect( both.fragmentShaderBlock( "wgsl" ) ).toContain( "#define HAS_MATERIAL_HOOK_MATERIAL\n#define HAS_MATERIAL_HOOK_FINAL\n" );
    expect( both.fragmentShaderBlock( "wgsl" ) ).toContain( WGSL_FRAGMENT_HOOK + "\nfn materialFinal" );
    expect( both.fragmentShaderBlock( "glsl" ) ).toContain( FRAGMENT_HOOK + "\nconst int mapray_lod_fade_bayer" );

    // material を GLSL だけに書いたフックは WGSL の実装を持たない (materialFinal だけの WGSL で material を落として描かない)
    const glsl_only = MaterialHook.lodFade( { fragment_glsl: FRAGMENT_HOOK } );
    expect( glsl_only.fragmentShaderBlock( "glsl" ) ).toContain( "#define HAS_MATERIAL_HOOK_FINAL\n" );
    expect( glsl_only.fragmentShaderBlock( "wgsl" ) ).not.toContain( "materialFinal" );
    expect( () => glsl_only.requireSourceFor( Device.ShaderLanguage.WGSL ) ).toThrow( "options.fragment_wgsl is required" );
    const wgsl_only = MaterialHook.lodFade( { fragment_wgsl: WGSL_FRAGMENT_HOOK } );
    expect( wgsl_only.fragmentShaderBlock( "glsl" ) ).not.toContain( "materialFinal" );
    expect( () => wgsl_only.requireSourceFor( Device.ShaderLanguage.GLSL ) ).toThrow( "options.fragment_glsl is required" );
    // 頂点だけを渡したときは両方の言語に materialFinal を足す
    const vertex_only = MaterialHook.lodFade( { vertex_glsl: VERTEX_HOOK, vertex_wgsl: WGSL_VERTEX_HOOK } );
    vertex_only.requireSourceFor( Device.ShaderLanguage.GLSL );
    vertex_only.requireSourceFor( Device.ShaderLanguage.WGSL );
    expect( vertex_only.fragmentShaderBlock( "wgsl" ) ).toContain( "fn materialFinal" );

    expect( () => MaterialHook.lodFade( { fragment_wgsl: WGSL_FINAL_HOOK } ) ).toThrow( "options.fragment_wgsl must not define materialFinal" );
    expect( () => MaterialHook.lodFade( { fragment_wgsl: FINAL_HOOK } ) ).not.toThrow();
    expect( () => MaterialHook.lodFade( { fragment_wgsl: 1 } ) ).toThrow( TypeError );
} );


test( "the hooked model and tile fragments fill frag_coord with the top-left origin drawing buffer position before calling the hook", () => {
    // gl_FragCoord は左下原点 (ピクセルの中心は +0.5)。左上原点の y は描画バッファの高さから引く。WGSL の @builtin(position) は左上原点
    const GLSL_FILL = "#define MAPRAY_HOOK_FILL_MATERIAL_INPUTS( s ) s.frag_coord = vec2( gl_FragCoord.x, u_screen_size.y - gl_FragCoord.y );";
    const hook = new MaterialHook( { fragment_glsl: FRAGMENT_HOOK + "\n" + FINAL_HOOK, fragment_wgsl: WGSL_FRAGMENT_HOOK + "\n" + WGSL_FINAL_HOOK, vertex_glsl: VERTEX_HOOK } );
    expect( hook.fragmentShaderBlock() ).toContain( GLSL_FILL );
    expect( hook.fragmentShaderBlock( "wgsl" ) ).toContain( "#define MAPRAY_HOOK_FILL_MATERIAL_INPUTS( s ) s.frag_coord = mapray_frag_position.xy;" );
    expect( hook.fragmentShaderBlock() ).toMatch( /#define MAPRAY_HOOK_FILL_FINAL_INPUTS\( s \).* s\.frag_coord = vec2\( gl_FragCoord\.x, u_screen_size\.y - gl_FragCoord\.y \);/ );
    // VertexInputs に frag_coord は無い
    expect( hook.vertexShaderBlock() ).not.toContain( "frag_coord" );

    // u_screen_size の宣言の後に置かれ、両方の差し込み点でフックの呼び出しの前に展開される
    const expectFilled = fragment => {
        const declared = fragment.indexOf( "uniform vec2      u_screen_size;" );
        expect( declared ).toBeGreaterThanOrEqual( 0 );
        expect( fragment.indexOf( GLSL_FILL ) ).toBeGreaterThan( declared );
        for ( const [ macro, inputs, call ] of [ [ "FINAL", "f", "materialFinal( f );" ], [ "MATERIAL", "mapray_hook_inputs", "material( mapray_hook_inputs );" ] ] ) {
            const fill = fragment.indexOf( "    MAPRAY_HOOK_FILL_" + macro + "_INPUTS( " + inputs + " );\n" );
            expect( fill ).toBeGreaterThan( fragment.indexOf( GLSL_FILL ) );
            expect( fragment.indexOf( "    " + call, fill ) ).toBeGreaterThan( fill );
        }
    };
    for ( const extra of [ {}, { has_instancing: true } ] ) {
        expectFilled( ModelPipeline.glsl( { has_normal: true, ...extra, hook } ).fragment );
    }
    const build = options => pipelineGlslOf( new Tiles3DMaterial( createGLEnvStub( createGLStub() ), options ) ).fragment;
    expectFilled( build( { has_normal: true, hook } ) );
} );


/** フックのエントリだけのレイアウト */
function hookLayout( hook )
{
    return new BindGroupLayout( 1, hookBindingEntries( hook, STAGE_FRAGMENT, 0 ) );
}


test( "a hook texture is declared in WGSL as u_hook_texture_<name> and u_hook_sampler_<name> and keeps its name as the key", () => {
    const hook = new MaterialHook( { fragment_wgsl: WGSL_FRAGMENT_HOOK } );
    hook.setTexture( "albedo", {} );
    const layout = hookLayout( hook );

    expect( layout.toWgslDeclarations().split( "\n" ) ).toEqual( [
        "@group(1) @binding(0) var u_hook_texture_albedo : texture_2d<f32>;",
        "@group(1) @binding(1) var u_hook_sampler_albedo : sampler;",
    ] );
    expect( layout.entries.map( entry => entry.name ) ).toEqual( [ "albedo", "u_hook_sampler_albedo" ] );
    expect( layout.textureUnitOf( "albedo" ) ).toBe( 0 );
} );


test( "hook textures named X and X_sampler make a layout whose names and WGSL variables do not collide", () => {
    const hook = new MaterialHook( { fragment_wgsl: WGSL_FRAGMENT_HOOK } );
    hook.setTexture( "mask", {} );
    hook.setTexture( "mask_sampler", {} );
    const layout = hookLayout( hook );

    expect( layout.entries.map( entry => entry.name ) ).toEqual( [ "mask", "u_hook_sampler_mask", "mask_sampler", "u_hook_sampler_mask_sampler" ] );
    expect( layout.toWgslDeclarations() ).toMatch( /var u_hook_texture_mask : .*\n.*var u_hook_sampler_mask : .*\n.*var u_hook_texture_mask_sampler : .*\n.*var u_hook_sampler_mask_sampler : / );
} );


test.each( [ "sampler", "f32", "Draw" ] )( "a hook texture named %s does not appear as a WGSL variable by itself", name => {
    const hook = new MaterialHook( { fragment_wgsl: WGSL_FRAGMENT_HOOK } );
    hook.setTexture( name, {} );
    const variables = [ ...hookLayout( hook ).toWgslDeclarations().matchAll( /var (\w+) :/g ) ].map( m => m[1] );
    expect( variables ).toEqual( [ `u_hook_texture_${name}`, `u_hook_sampler_${name}` ] );
} );


// --- 描画するバックエンドの言語のソースが無いフック -----------------------------

const WGSL_ONLY_ERROR = "MaterialHook: options.fragment_glsl is required because the viewer draws with GLSL shaders and options.fragment_wgsl is given";

const wgslOnlyHook = () => new MaterialHook( { fragment_wgsl: "fn material( m: ptr<function, MaterialInputs> ) {}" } );


test( "a hook without the source of the backend's language throws when set on a node in a scene and keeps the previous hook", () => {
    const { scene } = createScene();
    const node = createMeshNode( scene );
    const previous = new MaterialHook( { fragment_glsl: FRAGMENT_HOOK } );
    node.setMaterialHook( previous );
    scene.addNode( node );

    expect( () => node.setMaterialHook( wgslOnlyHook() ) ).toThrow( WGSL_ONLY_ERROR );
    expect( node.material_hook ).toBe( previous );

    const both = new MaterialHook( { fragment_glsl: FRAGMENT_HOOK, fragment_wgsl: "fn material( m: ptr<function, MaterialInputs> ) {}" } );
    node.setMaterialHook( both );
    expect( node.material_hook ).toBe( both );
    node.setMaterialHook( null );
    expect( node.material_hook ).toBeNull();
} );


describe( "adding a subtree with a hook without the source of the backend's language throws and leaves the tree as it was", () => {
    const cases = [
        [ "a mesh node",              ( scene, hook ) => { const n = createMeshNode( scene ); n.setMaterialHook( hook ); return n; } ],
        [ "a grandchild mesh node",   ( scene, hook ) => {
            const top = new Node(), middle = new Node(), leaf = createMeshNode( scene );
            leaf.setMaterialHook( hook );
            top.addChild( new PointLight() );
            top.addChild( middle );
            middle.addChild( leaf );
            return top;
        } ],
        [ "an instanced part",        ( scene, hook ) => new InstancedMeshNode( 1, { levels: [ { geometric_error: 0,
            parts: [ { mesh: scene.createBoxMesh(), material: new PbrMaterial(), material_hook: hook } ] } ] } ) ],
    ];
    test.each( cases )( "%s", ( _name, build ) => {
        const { scene } = createScene();
        const parent = new Node();
        parent.addChild( new Node() );
        scene.addNode( parent );
        const subtree = build( scene, wgslOnlyHook() );
        const lights = parent._light_count;
        const root_lights = scene.root._light_count;

        expect( () => parent.addChild( subtree ) ).toThrow( WGSL_ONLY_ERROR );
        expect( parent.children.length ).toBe( 1 );
        expect( subtree._parent ).toBeNull();
        expect( subtree._scene ).toBeNull();
        expect( parent._light_count ).toBe( lights );
        expect( scene.root._light_count ).toBe( root_lights );
    } );
} );


test( "a part hook without the source of the backend's language throws in addLevel only when the node is in a scene", () => {
    const { scene } = createScene();
    const node = new InstancedMeshNode( 1 );
    const level = () => ( { geometric_error: 0, parts: [ { mesh: scene.createBoxMesh(), material: new PbrMaterial(), material_hook: wgslOnlyHook() } ] } );
    node.addLevel( level() );
    node.removeLevel( 0 );
    scene.addNode( node );
    expect( () => node.addLevel( level() ) ).toThrow( WGSL_ONLY_ERROR );
    expect( node.levels.length ).toBe( 0 );
} );


test( "Tiles3DScene.setMaterialHook throws for a hook without the source of the backend's language and keeps the hook", () => {
    const { scene } = createTilesFixture();
    const previous = new MaterialHook( { fragment_glsl: FRAGMENT_HOOK } );
    scene.setMaterialHook( previous );
    expect( () => scene.setMaterialHook( wgslOnlyHook() ) ).toThrow( WGSL_ONLY_ERROR );
    expect( scene.material_hook ).toBe( previous );
    scene.setMaterialHook( null );
    expect( scene.material_hook ).toBeNull();
} );


test( "on the WebGPU backend, a hook with only the GLSL source throws for the WGSL source on nodes, instanced parts and tiles", () => {
    const GLSL_ONLY_ERROR = "MaterialHook: options.fragment_wgsl is required because the viewer draws with WGSL shaders and options.fragment_glsl is given";
    const glslOnlyHook = () => new MaterialHook( { fragment_glsl: FRAGMENT_HOOK } );
    const webgpu = { backend: Device.Backend.WEBGPU };

    const { scene } = createScene( createGLStub(), webgpu );
    const node = createMeshNode( scene );
    scene.addNode( node );
    expect( () => node.setMaterialHook( glslOnlyHook() ) ).toThrow( GLSL_ONLY_ERROR );
    node.setMaterialHook( wgslOnlyHook() );

    const instanced = new InstancedMeshNode( 1 );
    scene.addNode( instanced );
    const level = hook => ( { geometric_error: 0, parts: [ { mesh: scene.createBoxMesh(), material: new PbrMaterial(), material_hook: hook } ] } );
    expect( () => instanced.addLevel( level( glslOnlyHook() ) ) ).toThrow( GLSL_ONLY_ERROR );
    instanced.addLevel( level( wgslOnlyHook() ) );

    const { scene: tiles } = createTilesFixture( createGLStub(), webgpu );
    expect( () => tiles.setMaterialHook( glslOnlyHook() ) ).toThrow( GLSL_ONLY_ERROR );
    tiles.setMaterialHook( wgslOnlyHook() );
} );


test( "a tile variant asks checkPipeline only when it links the hook, and a failed check marks the hook once", () => {
    const glenv = createGLEnvStub( createGLStub() );
    const hook = new MaterialHook( { fragment_glsl: FRAGMENT_HOOK } );
    let answer = null;
    const check = jest.spyOn( glenv.device, "checkPipeline" ).mockImplementation( () => answer );
    const option = {};

    expect( new Tiles3DMaterial( glenv, { has_normal: true } ).isPipelineReady( option ) ).toBe( true );
    expect( new Tiles3DMaterial( glenv, { depth_only: true, hook } ).isPipelineReady( option ) ).toBe( true );
    expect( check ).not.toHaveBeenCalled();

    const material = new Tiles3DMaterial( glenv, { has_normal: true, hook } );
    expect( material.isPipelineReady( option, hook ) ).toBe( false );
    answer = [];
    expect( material.isPipelineReady( option, hook ) ).toBe( true );
    answer = [ "fragment 1:1 test error" ];
    expect( material.isPipelineReady( option, hook ) ).toBe( false );
    expect( material.isPipelineReady( option, hook ) ).toBe( false );
    expect( check ).toHaveBeenCalledTimes( 4 );
    expect( hook.isBrokenFor( glenv ) ).toBe( true );
    expect( hook.logsFor( glenv ).map( item => [ item.code, item.message ] ) ).toEqual( [
        [ "shader_error", "MaterialHook shader compile failed; drawing without the hook: fragment 1:1 test error" ],
    ] );
} );



describe( "a variant keeps the hook declarations it was keyed with when the representative hook gains a uniform", () => {
    const make = () => {
        const hook = new MaterialHook( { fragment_glsl: FRAGMENT_HOOK, fragment_wgsl: WGSL_FRAGMENT_HOOK } );
        hook.setFloat( "gain", 1 );
        return hook;
    };

    test( "ModelMaterial", () => {
        const glenv = createGLEnvStub( createGLStub( { resolve_uniforms: true } ) );
        const representative = make();
        const other          = make();
        const key = ModelMaterial.cacheKeyFor( { hook: representative }, glenv );
        const material = new ModelMaterial( glenv, { hook: representative } );
        representative.setFloat( "extra", 2 );

        // `other` still finds this material by the old key
        expect( ModelMaterial.cacheKeyFor( { hook: other }, glenv ) ).toBe( key );
        const block = ModelPipeline.bindGroupLayouts( material.options )[ModelPipeline.MATERIAL_GROUP].entries.find( entry => entry.name === "u_hook" );
        expect( block.format ).toBe( other.uniform_format );
        expect( ModelPipeline.wgsl( material.options ) ).toEqual( ModelPipeline.wgsl( { hook: other } ) );
    } );

    test( "Tiles3DMaterial, for a variant made after the change", () => {
        const glenv = createGLEnvStub( createGLStub( { resolve_uniforms: true } ) );
        const pass  = new RenderPass( { color: [ { format: TextureFormat.Format.RGBA16F } ],
                                        depth: { format: TextureFormat.Format.DEPTH24_STENCIL8 } } );
        const state = new RenderState( {} );
        const representative = make();
        const other          = make();
        const material = new Tiles3DMaterial( glenv, { has_normal: true, hook: representative } );
        const reference = new Tiles3DMaterial( glenv, { has_normal: true, hook: other } );
        representative.setFloat( "extra", 2 );

        // 法線のないメッシュを使い、マテリアルのキャッシュにないバリアントを要求する。
        const mesh = { hasAttribute: name => name === "a_position" };
        material.setMeshContents( mesh, other );
        reference.setMeshContents( mesh, other );
        const option   = material.pipelineOption( pass, state );
        const expected = reference.pipelineOption( pass, state );
        expect( option ).not.toBe( expected );
        expect( option.glsl ).toEqual( expected.glsl );
        expect( option.wgsl ).toEqual( expected.wgsl );
        const block = option.bind_group_layouts.flatMap( layout => layout.entries ).find( entry => entry.name === "u_hook" );
        expect( block.format ).toBe( other.uniform_format );
    } );
} );


test( "LOD fade preserves a GLSL uniform name reserved by WGSL in the generated shaders", () => {
    const hook = MaterialHook.lodFade( {
        vertex_glsl: "void materialVertex( inout VertexInputs v ) { v.position.z += type; }",
    } );
    hook.setFloat( "type", 1 );
    const pass = new RenderPass( { color: [ { format: TextureFormat.Format.RGBA16F } ] } );
    const option = ModelPipeline.option( pass, new RenderState( {} ), { hook } );

    expect( option.shader.vertex_glsl ).toContain( "v.position.z += type" );
    expect( option.shader.fragment_wgsl ).toMatch( /u_hook_unused_type\s*:/ );
    expect( option.shader.fragment_wgsl ).not.toMatch( /\btype\s*:/ );
} );


test.each( [ "RID", "shadow" ] )( "a triangle without normals with a vertex hook keeps the %s vertex layout without a normal", target => {
    const hook = new MaterialHook( { vertex_glsl: VERTEX_HOOK, vertex_wgsl: WGSL_VERTEX_HOOK } );
    const main = { hook, has_normal: false, flat_normal: true };
    const variant = target === "RID" ? ModelMaterial.ridOptionsFor( main ) : ModelMaterial.depthOptionsFor( main );
    const pass = new RenderPass( { color: [ { format: TextureFormat.Format.RGBA16F } ], depth: { format: TextureFormat.Format.DEPTH24_STENCIL8 } } );
    const option = ModelPipeline.option( pass, new RenderState( {} ), variant );

    expect( option.vertex_buffers.flatMap( layout => layout.attributes.map( attribute => attribute.name ) ) ).not.toContain( "a_normal" );
} );
