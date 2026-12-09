// ModelMaterial の instancing variant のユニットテスト。
//
// has_instancing で HAS_INSTANCING が preamble に入り、無いときとのソースの差分が
// define 1 行だけであること、variant キーと RID variant の
// キャッシュに反映されること、フックが読むインスタンス属性と LOD の入力の前文と variant キー、
// 影の深度 variant に頂点フックが入ること、RID variant がスキンと頂点フックの法線を主描画に揃えることを固定する。
import { recordDraw, recordDrawOverSentinel } from "./helpers/shadow_stage";
import { pipelineGlslOf } from "./helpers/pipeline_glsl";
import { createGLStub, StubTexture, StubRenderbuffer, StubFramebuffer } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub } from "./mocks/glenv-stub.js";

global.WebGLTexture      = StubTexture;
global.WebGLRenderbuffer = StubRenderbuffer;
global.WebGLFramebuffer  = StubFramebuffer;

import GeoMath from "../dist/es/GeoMath";
import PbrMaterial from "../dist/es/PbrMaterial";
import Scene from "../dist/es/Scene";
import ModelMaterial from "../dist/es/ModelMaterial";
import MaterialHook from "../dist/es/MaterialHook";
import ResourceCache from "../dist/es/ResourceCache";
import InstanceBuffer from "../dist/es/InstanceBuffer";
import ModelPipeline from "../dist/es/ModelPipeline";
import { RenderPass, RenderState, TextureFormat } from "../dist/es/gpu/index";
import { AtmosphereLightingMode } from "../dist/es/AtmosphereLighting";


// --- ヘルパー ---------------------------------------------------------

/** ModelMaterial を作り、パイプラインのディスクリプタが持つ GLSL を { vs, fs } で返す */
function shaderSources( material_options = {}, stub = createGLStub() )
{
    const material = new ModelMaterial( createGLEnvStub( stub ), {
        atmosphere_lighting_mode: AtmosphereLightingMode.OFF,
        has_normal: true,
        ...material_options,
    } );
    const { vertex: vs, fragment: fs } = pipelineGlslOf( material );
    return { vs, fs };
}


/**
 * バリアントの `#define HAS_*` の行を除いたソース
 *
 * ディスクリプタは頂点とフラグメントに同じバリアントのマクロを入れる。深度のフラグメントはマクロを読まないので、
 * 頂点の形が違うバリアントのフラグメントは、この行を除くと同じになる。
 */
function withoutVariantDefines( source )
{
    return source.replace( /^#define HAS_\w+\n/gm, "" );
}


/** Scene の構築に必要な分だけの viewer / glenv モックで実 Scene を作る */
function createScene()
{
    const stub = createGLStub();
    const viewer = {
        camera: { canvas_size: { width: 4, height: 4 } },
        frame_number: 1,
        getElevation: () => 0,
        getVisibility: () => true,
    };
    return new Scene( viewer, createGLEnvStub( stub ) );
}


const VERTEX_HOOK = `
void materialVertex( inout VertexInputs v ) {
    v.position.z += v.instance_value.x;
}`;


/** 名前付き属性 [名前, 成分数, unorm8] のレイアウト */
function layoutOf( ...declarations )
{
    return InstanceBuffer.createLayout( declarations.map( ( [ name, size, unorm8 = false ] ) => ( { name, size, unorm8, default: new Array( size ).fill( 0 ) } ) ) );
}


const VALUE_LAYOUT = layoutOf( [ "value", 4 ] );

// フックの番号は GLEnv ごとに振られる。variant キーだけを見るテストは、この 1 つの GLEnv で比べる
const GLENV = {};


/** instance_value (vec4) を読む頂点フック */
function valueHook( extra = {} )
{
    return new MaterialHook( { vertex_glsl: VERTEX_HOOK, instance_attributes: [ { name: "value", size: 4 } ], ...extra } );
}


/** ModelPipeline のディスクリプタが宣言するインスタンス属性の名前 */
function instancedAttributeNames( variant )
{
    const pass = new RenderPass( { color: [ { format: TextureFormat.Format.RGBA16F } ], depth_stencil: { format: TextureFormat.Format.DEPTH24_STENCIL8 } } );
    const option = ModelPipeline.option( pass, new RenderState( {} ), variant );
    return option.vertex_buffers.filter( buffer => buffer.instanced ).flatMap( buffer => buffer.attributes.map( attribute => attribute.name ) );
}


// --- シェーダーソース -----------------------------------------------------

test( "has_instancing adds HAS_INSTANCING and the instance attributes to the lit variant", () => {
    const plain = shaderSources();
    const instanced = shaderSources( { has_instancing: true } );

    expect( instanced.vs ).toContain( "#define HAS_INSTANCING" );
    expect( instanced.fs ).toContain( "#define HAS_INSTANCING" );
    for ( const name of [ "a_instance_row0", "a_instance_row1", "a_instance_row2", "a_instance_color" ] ) {
        expect( instanced.vs ).toContain( `in vec4 ${name};` );
    }
    expect( instanced.fs ).toContain( "base *= v_instance_color;" );

    // 無いときは define が入らず、ソースの差分は define 1 行だけ
    expect( plain.vs ).not.toContain( "#define HAS_INSTANCING" );
    expect( plain.fs ).not.toContain( "#define HAS_INSTANCING" );
    expect( instanced.vs.replace( "#define HAS_INSTANCING\n", "" ) ).toBe( plain.vs );
    expect( instanced.fs.replace( "#define HAS_INSTANCING\n", "" ) ).toBe( plain.fs );
} );


test( "the RID variant takes HAS_INSTANCING alongside the vertex hook define", () => {
    const plain = shaderSources( { rid_material: true } );
    const instanced = shaderSources( { rid_material: true, has_instancing: true } );
    expect( plain.vs ).not.toContain( "#define HAS_INSTANCING" );
    expect( instanced.vs ).toContain( "#define HAS_INSTANCING" );
    expect( instanced.vs.replace( "#define HAS_INSTANCING\n", "" ) ).toBe( plain.vs );

    const hook = valueHook();
    const hooked = shaderSources( ModelMaterial.ridOptionsFor( { has_normal: true, has_instancing: true, hook, instance_layout: VALUE_LAYOUT } ) );
    expect( hooked.vs ).toContain( "#define HAS_MATERIAL_HOOK_VERTEX\n#define HAS_INSTANCING\n#define HAS_NORMAL\n#define HAS_INSTANCE_SLOT0" );
    expect( hooked.vs ).toContain( "#define MAPRAY_INSTANCE_ATTR_value a_instance_slot0.xyzw" );
    expect( hooked.vs ).toContain( "vec4 instance_value;" );
} );


test( "the depth-only + has_instancing variant places vertices with the instance rows and u_instance_pre", () => {
    const plain = shaderSources( { depth_only: true } );
    const instanced = shaderSources( { depth_only: true, has_instancing: true } );

    for ( const name of [ "a_instance_row0", "a_instance_row1", "a_instance_row2" ] ) {
        expect( instanced.vs ).toContain( `in vec4 ${name};` );
    }
    expect( instanced.vs ).toContain( "uniform mat4 u_instance_pre;" );
    expect( instanced.vs ).toContain( "uniform mat4 u_obj_to_clip;" );
    // フックの無い深度パスは色・LOD・名前付き属性を読まない
    expect( instanced.vs ).not.toContain( "a_instance_color" );
    expect( instanced.vs ).not.toContain( "a_instance_lod" );
    expect( instanced.vs ).not.toContain( "a_instance_slot" );
    // 合成順は model.vert の HAS_INSTANCING と同一 (u_instance_pre → インスタンス行 → u_obj_to_clip)
    expect( instanced.vs ).toContain( "vec4 obj_pos = u_instance_pre * a_position;" );
    expect( instanced.vs ).toContain( "dot( a_instance_row0, obj_pos ), dot( a_instance_row1, obj_pos ), dot( a_instance_row2, obj_pos ), 1.0" );
    expect( instanced.vs ).toContain( "gl_Position = u_obj_to_clip * obj_pos;" );

    // 非 instanced の深度ソースは不変
    expect( plain.vs ).not.toContain( "a_instance_" );
    expect( plain.vs ).not.toContain( "u_instance_pre" );
    expect( plain.vs ).toContain( "gl_Position = u_obj_to_clip * a_position;" );
    expect( instanced.fs ).toContain( "#define HAS_INSTANCING\n" );
    expect( withoutVariantDefines( instanced.fs ) ).toBe( withoutVariantDefines( plain.fs ) );
} );


// --- variant キー -------------------------------------------------------

test( "the variant key appends I only for instancing and keeps legacy keys byte-identical", () => {
    const legacy = "n0t0T0M0N0E0O0C0U0X0x0y0z0S0s0r0I0i0j0P0K0d0aOmA";
    expect( ModelMaterial.cacheKeyFor( {}, GLENV ) ).toBe( legacy );
    expect( ModelMaterial.cacheKeyFor( { has_instancing: false }, GLENV ) ).toBe( legacy );
    expect( ModelMaterial.cacheKeyFor( { has_instancing: true }, GLENV ) ).toBe( legacy + "I" );

    const hook = new MaterialHook( { vertex_glsl: VERTEX_HOOK } );
    expect( ModelMaterial.cacheKeyFor( { has_instancing: true, hook }, GLENV ) ).toBe( legacy + "I" + "H" + hook.hashFor( GLENV ) );
    // 属性を読まないフックは、レイアウトがあってもキーが変わらない
    expect( ModelMaterial.cacheKeyFor( { has_instancing: true, hook, instance_layout: VALUE_LAYOUT }, GLENV ) ).toBe( legacy + "I" + "H" + hook.hashFor( GLENV ) );
} );


// --- インスタンス属性と LOD の入力 -------------------------------------------

test( "each stage defines the declared attributes as swizzles of its own slot variable and leaves undeclared ones at 0", () => {
    const layout = layoutOf( [ "speed", 1 ], [ "tint", 3, true ], [ "offset", 2 ], [ "wrong", 1 ] );
    const hook = new MaterialHook( {
        vertex_glsl:   "void materialVertex( inout VertexInputs v ) { v.position.z += v.instance_speed + v.instance_offset.y; }",
        fragment_glsl: "void material( inout MaterialInputs m ) { m.baseColor.rgb = m.instance_tint + vec3( m.instance_missing.x ) + vec3( m.instance_wrong ); }",
        instance_attributes: [ { name: "speed", size: 1 }, { name: "tint", size: 3 }, { name: "offset", size: 2 }, { name: "missing", size: 2 }, { name: "wrong", size: 2 } ],
    } );
    const { vs, fs } = shaderSources( { has_instancing: true, instance_layout: layout, hook } );

    // float の区画 0 に speed (x) と offset (yz)、unorm8 の区画 1 に tint (xyz)
    expect( vs ).toContain( "#define HAS_INSTANCE_SLOT0\n#define HAS_INSTANCE_SLOT1\n" );
    expect( vs ).toContain( "#define MAPRAY_INSTANCE_ATTR_speed a_instance_slot0.x\n"
                          + "#define MAPRAY_INSTANCE_ATTR_tint a_instance_slot1.xyz\n"
                          + "#define MAPRAY_INSTANCE_ATTR_offset a_instance_slot0.yz\n" );
    expect( fs ).toContain( "#define MAPRAY_INSTANCE_ATTR_speed v_instance_slot0.x\n"
                          + "#define MAPRAY_INSTANCE_ATTR_tint v_instance_slot1.xyz\n"
                          + "#define MAPRAY_INSTANCE_ATTR_offset v_instance_slot0.yz\n" );
    // ノードに無い属性と、成分数の違う属性は定義せず、構造体のブロックが 0 にする
    for ( const src of [ vs, fs ] ) {
        expect( src ).not.toMatch( /#define MAPRAY_INSTANCE_ATTR_(missing|wrong) [av]_/ );
        expect( src ).toContain( "#ifndef MAPRAY_INSTANCE_ATTR_missing\n#define MAPRAY_INSTANCE_ATTR_missing vec2( 0.0 )\n#endif" );
        expect( src ).toContain( "#ifndef MAPRAY_INSTANCE_ATTR_wrong\n#define MAPRAY_INSTANCE_ATTR_wrong vec2( 0.0 )\n#endif" );
    }
    expect( vs ).toMatch( /#define MAPRAY_HOOK_FILL_VERTEX_INPUTS\( s \).* s\.instance_speed = MAPRAY_INSTANCE_ATTR_speed;/ );
    expect( fs ).toMatch( /#define MAPRAY_HOOK_FILL_MATERIAL_INPUTS\( s \) s\.frag_coord = vec2\( gl_FragCoord\.x, u_screen_size\.y - gl_FragCoord\.y \);.* s\.instance_speed = MAPRAY_INSTANCE_ATTR_speed;/ );
    // インスタンシングでなければ区画を使わない
    const plain = shaderSources( { instance_layout: layout, hook } );
    expect( plain.vs ).not.toContain( "#define HAS_INSTANCE_SLOT" );
    expect( plain.vs ).not.toMatch( /#define MAPRAY_INSTANCE_ATTR_\w+ a_/ );
} );


test( "the variant key carries where the hook's attributes are placed, so different layouts never share a program", () => {
    const hook = valueHook();
    const key = layout => ModelMaterial.cacheKeyFor( { has_instancing: true, hook, instance_layout: layout }, GLENV );
    const first = key( VALUE_LAYOUT );
    const base = ModelMaterial.cacheKeyFor( { has_instancing: true, hook }, GLENV );
    expect( first ).toBe( base + "Avalue0xyzw" );
    // value が区画 1 に入るレイアウト
    expect( key( layoutOf( [ "a", 4 ], [ "value", 4 ] ) ) ).toBe( base + "Avalue1xyzw" );
    // フックが読まない属性だけが違うレイアウトは同じ program
    expect( key( layoutOf( [ "value", 4 ], [ "other", 2 ] ) ) ).toBe( first );
    // インスタンシングでない variant は置き場所を持たない
    expect( ModelMaterial.cacheKeyFor( { hook, instance_layout: VALUE_LAYOUT }, GLENV ) ).toBe( ModelMaterial.cacheKeyFor( { hook }, GLENV ) );
} );


test( "the variant key marks a unorm8 slot the hook reads, so a float slot and a unorm8 slot never share a vertex format", () => {
    const hook = valueHook();
    const key = layout => ModelMaterial.cacheKeyFor( { has_instancing: true, hook, instance_layout: layout }, GLENV );
    expect( key( layoutOf( [ "value", 4, true ] ) ) ).toBe( key( VALUE_LAYOUT ) + "U0" );
} );


test.each( [
    [ "no hook",                     {} ],
    [ "a hook that reads no slot",   { hook: new MaterialHook( { vertex_glsl: VERTEX_HOOK } ) } ],
] )( "an instanced descriptor with %s declares no slot attributes, so it fits a node whose records have no slots", ( _, extra ) => {
    const names = instancedAttributeNames( { has_normal: true, has_instancing: true, instance_layout: layoutOf( [ "value", 4 ] ), ...extra } );
    expect( names ).toEqual( [ "a_instance_row0", "a_instance_row1", "a_instance_row2", "a_instance_color", "a_instance_lod" ] );
} );


test( "an instanced descriptor declares the slot the hook reads", () => {
    const names = instancedAttributeNames( { has_normal: true, has_instancing: true, instance_layout: VALUE_LAYOUT, hook: valueHook() } );
    expect( names ).toContain( "a_instance_slot0" );
} );


test( "internRidVariant keys the instanced vertex hook by the attribute placement too", () => {
    const scene = createScene();
    const hook = valueHook();
    const rid = instance_layout => ModelMaterial.internRidVariant( scene, { hook, has_instancing: true, instance_layout } );
    const a = rid( VALUE_LAYOUT );
    const b = rid( layoutOf( [ "a", 4 ], [ "value", 4 ] ) );
    expect( b ).not.toBe( a );
    expect( rid( layoutOf( [ "value", 4 ], [ "c", 1 ] ) ) ).toBe( a );
    expect( a._options.instance_layout ).toBe( VALUE_LAYOUT );
} );


test( "a hook that reads screen_error, lod_blend or level turns on the LOD inputs in the lit, RID and depth variants", () => {
    const lod = new MaterialHook( {
        vertex_glsl:   "void materialVertex( inout VertexInputs v ) { v.position.z += v.screen_error * v.lod_blend + float( v.level ); }",
        fragment_glsl: "void material( inout MaterialInputs m ) { m.baseColor.r = m.lod_blend; }",
    } );
    const plain_hook = new MaterialHook( { vertex_glsl: VERTEX_HOOK, fragment_glsl: "void material( inout MaterialInputs m ) { m.baseColor.r = 1.0; }" } );
    const variants = hook => [
        shaderSources( { hook } ),
        shaderSources( { hook, has_instancing: true } ),
        shaderSources( { rid_material: true, hook } ),
        shaderSources( { rid_material: true, hook, has_instancing: true } ),
        shaderSources( ModelMaterial.depthOptionsFor( { has_normal: true, hook } ) ),
        shaderSources( ModelMaterial.depthOptionsFor( { has_normal: true, hook, has_instancing: true } ) ),
    ];
    for ( const { vs } of variants( lod ) ) {
        expect( vs ).toContain( "#define MAPRAY_HOOK_READS_LOD" );
        expect( vs ).toContain( "    float screen_error;\n    float lod_blend;\n    int   level;\n" );
    }
    for ( const { vs } of variants( plain_hook ) ) {
        expect( vs ).not.toContain( "#define MAPRAY_HOOK_READS_LOD" );
    }
    const lit = shaderSources( { hook: lod } );
    expect( lit.fs ).toContain( "#define MAPRAY_HOOK_READS_LOD" );
    expect( lit.fs ).toContain( "    float screen_error;\n    float lod_blend;\n" );
} );


test( "the depth variant of a vertex hook runs model.vert with the hook, and a fragment-only hook leaves the depth variant as it is", () => {
    const hook = valueHook();
    const depth = shaderSources( ModelMaterial.depthOptionsFor( { has_normal: true, hook, has_instancing: true, instance_layout: VALUE_LAYOUT } ) );
    expect( depth.vs ).toContain( "v.position.z += v.instance_value.x;" );
    expect( depth.vs ).toContain( "materialVertex( mapray_hook_vertex );" );
    expect( depth.vs ).toContain( "#define HAS_MATERIAL_HOOK_VERTEX\n#define HAS_INSTANCING\n#define HAS_NORMAL\n#define HAS_INSTANCE_SLOT0\n" );
    expect( depth.vs ).toContain( "#define MAPRAY_INSTANCE_ATTR_value a_instance_slot0.xyzw" );
    expect( withoutVariantDefines( depth.fs ) ).toBe( withoutVariantDefines( shaderSources( { depth_only: true } ).fs ) );

    const fragment_only = new MaterialHook( { fragment_glsl: "void material( inout MaterialInputs m ) { m.baseColor.r = 0.0; }" } );
    expect( ModelMaterial.depthOptionsFor( { has_normal: true, hook: fragment_only, has_instancing: true } ) ).toEqual( { depth_only: true, has_instancing: true } );
    expect( shaderSources( ModelMaterial.depthOptionsFor( { hook: fragment_only, has_instancing: true } ) ) )
        .toEqual( shaderSources( { depth_only: true, has_instancing: true } ) );
    // スキンはインスタンシングより優先し、フックと一緒に入る
    const skinned = shaderSources( ModelMaterial.depthOptionsFor( { has_normal: true, hook, has_skin: true } ) );
    expect( skinned.vs ).toContain( "#define HAS_MATERIAL_HOOK_VERTEX\n#define HAS_SKIN\n#define HAS_NORMAL\n" );
} );


test( "the lit, RID and depth variants run the same vertex insertion points of a hook", () => {
    const hook = new MaterialHook( {
        vertex_glsl: "void materialVertexMesh( inout VertexInputs v ) { v.position.x += 1.0; }\n"
              + "void materialVertexWorld( inout VertexInputs v ) { v.position.x += 2.0; v.custom1 = vec4( 1.0 ); }",
        fragment_glsl: "void material( inout MaterialInputs m ) { m.baseColor = m.custom1; }",
    } );
    const variants = [
        shaderSources( { hook } ),
        shaderSources( { hook, has_instancing: true } ),
        shaderSources( { hook, has_skin: true } ),
        shaderSources( ModelMaterial.ridOptionsFor( { has_normal: true, hook } ) ),
        shaderSources( ModelMaterial.ridOptionsFor( { has_normal: true, hook, has_instancing: true } ) ),
        shaderSources( ModelMaterial.depthOptionsFor( { has_normal: true, hook } ) ),
        shaderSources( ModelMaterial.depthOptionsFor( { has_normal: true, hook, has_instancing: true } ) ),
    ];
    for ( const { vs } of variants ) {
        expect( vs ).toContain( "#define HAS_MATERIAL_HOOK_VERTEX_MESH\n#define HAS_MATERIAL_HOOK_VERTEX_WORLD\n#define MAPRAY_HOOK_CUSTOM1\n" );
        expect( vs ).not.toContain( "#define HAS_MATERIAL_HOOK_VERTEX_NODE" );
        expect( vs ).toContain( "materialVertexMesh( mapray_hook_vertex );" );
        expect( vs ).toContain( "materialVertexWorld( mapray_hook_vertex );" );
    }
    expect( variants[0].fs ).toContain( "#define MAPRAY_HOOK_CUSTOM1\n" );
} );


test( "bindDraw of a depth variant binds the world matrix and its inverse linear part for a hook with materialVertexWorld and leaves them to others", () => {
    // Float64Array は共有の一時配列へ写してから送られるので、記録した引数が後の呼び出しで書き換わらない Float32Array で渡す
    const world = GeoMath.setIdentity( new Float32Array( 16 ) );
    world[0] = 2; world[5] = 4; world[10] = 8;
    world[12] = 4000000;
    // mat3 の列は vec4 に詰める
    const columns = m => [ 0, 1, 2, 4, 5, 6, 8, 9, 10 ].map( i => m[i] );
    const bound = vertex => {
        const hook = new MaterialHook( { vertex_glsl: vertex } );
        const material = new ModelMaterial( createGLEnvStub( createGLStub() ), ModelMaterial.depthOptionsFor( { has_normal: true, hook, has_instancing: true } ) );
        const draw = recordDrawOverSentinel( material, material.draw_uniforms, () =>
            material.bindDraw( { shadow_light_view_proj: GeoMath.setIdentity( GeoMath.createMatrix() ) }, { hook, world_matrix: world } ) );
        return {
            sent:      { obj_to_gocs: draw.uniform( "u_obj_to_gocs" ), linear: columns( draw.uniform( "u_gocs_to_obj_linear" ) ) },
            unwritten: { obj_to_gocs: draw.unwritten( "u_obj_to_gocs" ), linear: columns( draw.unwritten( "u_gocs_to_obj_linear" ) ) },
        };
    };
    expect( bound( "void materialVertexWorld( inout VertexInputs v ) { v.position.z += 1.0; }" ).sent )
        .toEqual( { obj_to_gocs: Array.from( world ), linear: [ 0.5, 0, 0,  0, 0.25, 0,  0, 0, 0.125 ] } );
    const vertex_only = bound( "void materialVertex( inout VertexInputs v ) { v.position.z += 1.0; }" );
    expect( vertex_only.sent ).toEqual( vertex_only.unwritten );
} );


test( "bindDraw of a depth variant binds the hook's uniforms, textures and the joint texture", () => {
    const stub = createGLStub( { resolve_uniforms: true } );
    const hook = new MaterialHook( { vertex_glsl: "void materialVertex( inout VertexInputs v ) { v.position.z += amp * texture( bumps, v.texcoord ).r; }" } );
    hook.setFloat( "amp", 2.5 );
    hook.setTexture( "bumps", { width: 1, height: 1 } );
    const material = new ModelMaterial( createGLEnvStub( stub ), ModelMaterial.depthOptionsFor( { has_normal: true, hook, has_skin: true } ) );
    expect( ModelMaterial.samplerListFor( material._options ) ).toEqual( [ "bumps", "u_joint_matrices" ] );
    const joints = { gpu_texture: {} };
    const draw = recordDraw( material, material.draw_uniforms, () => material.bindDraw(
        { shadow_light_view_proj: GeoMath.setIdentity( GeoMath.createMatrix() ) }, { skin: joints, hook, world_matrix: GeoMath.setIdentity( GeoMath.createMatrix() ) } ) );
    expect( draw.uniform_buffers.get( "u_hook" ) ).toBe( hook.uniformBufferFor( material.glenv ) );
    // ユニット 0 にフックのテクスチャ、1 にジョイント行列
    expect( [ ...material._draw_resources ].filter( ( [ key ] ) => typeof key === "number" ) ).toEqual( [ [ 0, hook._textures.get( "bumps" ).texture.handle ], [ 1, joints.gpu_texture ] ] );
} );


test( "internRidVariant caches the instanced RID program separately from the plain one", () => {
    const scene = createScene();

    const plain = ModelMaterial.internRidVariant( scene );
    const instanced = ModelMaterial.internRidVariant( scene, { has_instancing: true } );
    expect( instanced ).not.toBe( plain );
    expect( instanced._options.has_instancing ).toBe( true );
    expect( instanced._options.rid_material ).toBe( true );

    expect( ModelMaterial.internRidVariant( scene, { has_instancing: true } ) ).toBe( instanced );
    expect( ModelMaterial.internRidVariant( scene ) ).toBe( plain );
} );


test( "the RID variant takes the skin and, with a vertex hook, the normal of the main variant", () => {
    const hook = valueHook();
    expect( ModelMaterial.ridOptionsFor( { has_normal: true, has_texture: true, has_skin: true, hook } ) )
        .toEqual( { rid_material: true, has_skin: true, hook, has_normal: true } );
    expect( ModelMaterial.ridOptionsFor( { has_normal: false, flat_normal: true, hook } ).has_normal ).toBe( true );
    expect( ModelMaterial.ridOptionsFor( { has_normal: false, hook } ).has_normal ).toBe( false );
    const fragment_only = new MaterialHook( { fragment_glsl: "void material( inout MaterialInputs m ) {}" } );
    expect( ModelMaterial.ridOptionsFor( { has_normal: true, hook: fragment_only, has_skin: true } ) ).toEqual( { rid_material: true, has_skin: true } );

    const rid = main => shaderSources( { has_normal: undefined, ...ModelMaterial.ridOptionsFor( main ) } ).vs;
    expect( rid( { has_normal: true, hook, has_skin: true } ) ).toContain( "#define HAS_MATERIAL_HOOK_VERTEX\n#define HAS_SKIN\n#define HAS_NORMAL\n" );
    expect( rid( { has_normal: false, hook } ) ).not.toContain( "#define HAS_NORMAL" );
    const skin_only = rid( { has_normal: true, has_skin: true } );
    expect( skin_only ).toContain( "#define HAS_SKIN\n" );
    expect( skin_only ).not.toContain( "#define HAS_NORMAL" );
} );


test( "internRidVariant keys the RID program by the skin and the normal of a vertex hook", () => {
    const scene = createScene();
    const hook = valueHook();
    const plain = ModelMaterial.internRidVariant( scene );
    const skinned = ModelMaterial.internRidVariant( scene, { has_skin: true } );
    expect( skinned ).not.toBe( plain );
    expect( skinned._options.has_skin ).toBe( true );
    expect( ModelMaterial.internRidVariant( scene, { has_skin: true, has_texture: true } ) ).toBe( skinned );

    const with_normal = ModelMaterial.internRidVariant( scene, { has_normal: true, hook } );
    expect( ModelMaterial.internRidVariant( scene, { has_normal: false, hook } ) ).not.toBe( with_normal );
    expect( ModelMaterial.internRidVariant( scene, { has_normal: false, flat_normal: true, hook } ) ).not.toBe( with_normal );
    expect( ModelMaterial.internRidVariant( scene, { has_normal: true, has_skin: true, hook } ) ).not.toBe( with_normal );
} );


test( "the skinned RID variant binds the joint matrices of the renderable", () => {
    const stub = createGLStub();
    const material = new ModelMaterial( createGLEnvStub( stub ), ModelMaterial.ridOptionsFor( { has_skin: true } ) );
    expect( ModelMaterial.samplerListFor( material._options ) ).toEqual( [ "u_joint_matrices" ] );
    stub.clear();
    const identity = GeoMath.setIdentity( GeoMath.createMatrix() );
    const joints = { gpu_texture: { handle: {} } };
    const draw = recordDraw( material, material.draw_uniforms, () =>
        material.bindDraw( { getRenderTarget: () => "RID", gocs_to_clip: identity, gocs_to_view: identity },
                           { world_matrix: identity, material: new PbrMaterial(), rid: 1, skin: joints } ) );
    expect( [ ...draw.textures ] ).toEqual( [ [ material._units[0], joints.gpu_texture ] ] );
    // テクスチャはエンコーダがバインドする
    expect( stub.of( "bindTexture" ) ).toEqual( [] );
} );


test( "the punctual variant derived from an instanced program keeps instancing", () => {
    const stub = createGLStub();
    const material = new ModelMaterial( createGLEnvStub( stub ), {
        atmosphere_lighting_mode: AtmosphereLightingMode.OFF,
        has_normal: true,
        has_instancing: true,
    } );
    const scene = {
        glenv: createGLEnvStub( createGLStub() ),
        pbr_quality: "full",
        resource_cache: new ResourceCache(),
    };
    const punctual = material.selectDrawMaterial( { punctual_grid: { enabled: true }, viewer: { scene } } );
    expect( punctual ).not.toBe( material );
    expect( punctual._options.has_punctual ).toBe( true );
    expect( punctual._options.has_instancing ).toBe( true );
} );


test( "the depth-only + has_instancing variant is untouched by the shadow texunit gate", () => {
    // 深度 variant はテクスチャを持たないため、影サンプラ unit 19 が範囲外の GPU でもソースは同じ
    const build = ( max_texture_image_units ) => {
        const { vs, fs } = shaderSources( { depth_only: true, has_instancing: true, has_normal: undefined, atmosphere_lighting_mode: undefined },
                                          createGLStub( { max_texture_image_units } ) );
        return [ vs, fs ];
    };
    const warn = jest.spyOn( console, "warn" ).mockImplementation( () => {} );
    try {
        expect( build( 16 ) ).toEqual( build( 32 ) );
        expect( build( 16 ).join( "\n" ) ).toContain( "a_instance_row0" );
        expect( build( 16 ).join( "\n" ) ).not.toContain( "sampler" );
        expect( warn ).not.toHaveBeenCalled();
    }
    finally {
        warn.mockRestore();
    }
} );
