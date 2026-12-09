// ModelMaterial の影の深度 variant の切り抜き (alphaMode MASK) のユニットテスト。
//
// 主描画の variant から深度 variant の options を作るときに MASK・baseColorTexture・TEXCOORD_1 の有無だけを引き継ぐこと、
// 切り抜きの深度シェーダが UV とインスタンス色を受け取り α で discard すること、切り抜き無しの深度シェーダは変わらないこと、
// sampler の宣言、intern のキー、描画ごとの α の入力の束縛を固定する。
import { createGLStub, StubTexture, StubRenderbuffer, StubFramebuffer } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub } from "./mocks/glenv-stub.js";

global.WebGLTexture      = StubTexture;
global.WebGLRenderbuffer = StubRenderbuffer;
global.WebGLFramebuffer  = StubFramebuffer;

import GeoMath from "../dist/es/GeoMath";
import ModelMaterial from "../dist/es/ModelMaterial";
import MaterialHook from "../dist/es/MaterialHook";
import PbrMaterial from "../dist/es/PbrMaterial";
import ModelPipeline from "../dist/es/ModelPipeline";
import { buildMeshForPrimitive } from "../dist/es/ModelContainer";
import Device from "../dist/es/gpu/Device";
import { RenderPass, RenderState, TextureFormat } from "../dist/es/gpu/index";
import { fakeTexture } from "./helpers/texture";
import { pipelineGlslOf } from "./helpers/pipeline_glsl";
import { recordDrawOverSentinel } from "./helpers/shadow_stage";


/** 深度 variant を作り、パイプラインのディスクリプタが持つ GLSL を { vs, fs } で返す */
function depthSources( options )
{
    const { vertex: vs, fragment: fs } = pipelineGlslOf( new ModelMaterial( createGLEnvStub( createGLStub() ), { depth_only: true, ...options } ) );
    return { vs, fs };
}

const MASK = { alpha_mode: "MASK", has_texture: true };
const VERTEX_HOOK = "void materialVertex( inout VertexInputs v ) { v.position.z += 1.0; }";


/** 3 頂点の FLOAT の glTF の accessor 相当 */
function floatAccessor( type, components )
{
    return {
        normalized: false, byteOffset: 0, componentType: 5126, type, count: 3, min: null, max: null,
        bufferView: { byteOffset: 0, byteStride: 4 * components, buffer: { binary: new ArrayBuffer( 12 * components ) } },
    };
}


test( "depthOptionsFor carries the MASK cutout with its texture and TEXCOORD_1 flags and nothing of OPAQUE or BLEND", () => {
    const masked = ModelMaterial.depthOptionsFor( { has_normal: true, alpha_mode: "MASK", has_texture: true, has_texcoord_1: true, has_normal_map: true } );
    expect( masked ).toEqual( { depth_only: true, alpha_mode: "MASK", has_texture: true, has_texcoord_1: true } );

    expect( ModelMaterial.depthOptionsFor( { alpha_mode: "MASK" } ) ).toEqual( { depth_only: true, alpha_mode: "MASK" } );
    expect( ModelMaterial.depthOptionsFor( { alpha_mode: "OPAQUE", has_texture: true, has_texcoord_1: true } ) ).toEqual( { depth_only: true } );
    expect( ModelMaterial.depthOptionsFor( { alpha_mode: "BLEND", has_texture: true } ) ).toEqual( { depth_only: true } );
} );


test( "depthOptionsFor without the shape keeps the cutout but drops skin, instancing and the vertex hook", () => {
    const hook = new MaterialHook( { vertex_glsl: VERTEX_HOOK } );
    const main = { has_normal: true, alpha_mode: "MASK", has_texture: true, has_skin: true, has_instancing: true, hook };

    expect( ModelMaterial.depthOptionsFor( main ) ).toEqual( { depth_only: true, alpha_mode: "MASK", has_texture: true, has_skin: true, hook, has_normal: true } );
    expect( ModelMaterial.depthOptionsFor( main, false ) ).toEqual( { depth_only: true, alpha_mode: "MASK", has_texture: true } );
    expect( ModelMaterial.depthOptionsFor( { has_skin: true, hook }, false ) ).toEqual( { depth_only: true } );
} );


test( "the plain depth shaders read no UV and never discard", () => {
    for ( const options of [ {}, { has_skin: true }, { has_instancing: true } ] ) {
        const { vs, fs } = depthSources( options );
        expect( vs ).not.toContain( "a_texcoord" );
        expect( vs ).not.toContain( "a_instance_color" );
        expect( fs ).not.toContain( "discard" );
        expect( fs ).not.toContain( "u_alpha_cutoff" );
        expect( fs ).toContain( "void main() {}" );
    }
} );


test( "the MASK depth shaders pass the UV to the fragment stage and discard below u_alpha_cutoff", () => {
    for ( const options of [ {}, { has_skin: true }, { has_instancing: true } ] ) {
        const { vs, fs } = depthSources( { ...MASK, ...options } );
        expect( vs ).toContain( "#define ALPHA_CUTOFF" );
        expect( vs ).toContain( "in vec2 a_texcoord;" );
        expect( vs ).toContain( "v_texcoord = a_texcoord;" );
        expect( fs ).toContain( "uniform float u_alpha_cutoff;" );
        expect( fs ).toContain( "uniform vec4  u_base_color;" );
        expect( fs ).toContain( "uniform sampler2D u_base_image;" );
        expect( fs ).toContain( "if ( alpha < u_alpha_cutoff ) discard;" );
        // 頂点色は α に掛けない (model.frag と同じ)
        expect( fs ).not.toContain( "v_vertex_color" );
    }
} );


test( "the MASK depth shaders read the instance color only when instanced and the texture only when the material has one", () => {
    const instanced = depthSources( { ...MASK, has_instancing: true } );
    expect( instanced.vs ).toContain( "in vec4 a_instance_color;" );
    expect( instanced.vs ).toContain( "v_instance_color = a_instance_color;" );
    expect( instanced.fs ).toContain( "alpha *= v_instance_color.a;" );

    const single = depthSources( MASK );
    expect( single.vs ).not.toContain( "a_instance_color" );
    expect( single.fs ).toContain( "#ifdef HAS_INSTANCING" );
    expect( single.fs ).not.toContain( "#define HAS_INSTANCING" );

    const untextured = depthSources( { alpha_mode: "MASK" } );
    expect( untextured.vs ).not.toContain( "#define TEXTURE" );
    expect( untextured.fs ).not.toContain( "#define TEXTURE" );
    expect( untextured.fs ).toContain( "uniform float u_alpha_cutoff;" );
} );


test( "TEXCOORD_1 of a MASK depth variant is declared in both stages", () => {
    const { vs, fs } = depthSources( { ...MASK, has_texcoord_1: true } );
    expect( vs ).toContain( "#define HAS_TEXCOORD_1" );
    expect( vs ).toContain( "in vec2 a_texcoord1;" );
    expect( fs ).toContain( "vec2 uv = u_base_uv_set == 1 ? v_texcoord1 : v_texcoord;" );
    expect( depthSources( MASK ).vs ).not.toContain( "#define HAS_TEXCOORD_1" );
} );


test( "a MASK depth variant with a vertex hook runs the hook in model.vert and discards in the cutout fragment shader", () => {
    const hook = new MaterialHook( { vertex_glsl: VERTEX_HOOK } );
    const { vs, fs } = depthSources( { ...MASK, hook, has_normal: true } );
    expect( vs ).toContain( "#define HAS_MATERIAL_HOOK_VERTEX" );
    expect( vs ).toContain( "#define ALPHA_CUTOFF" );
    expect( vs ).toContain( "materialVertex( inout VertexInputs v )" );
    expect( fs ).toContain( "if ( alpha < u_alpha_cutoff ) discard;" );
} );


test( "samplerListFor declares u_base_image for a textured MASK depth variant before the joint texture", () => {
    const names = options => ModelMaterial.samplerListFor( { depth_only: true, ...options } );
    expect( names( MASK ) ).toEqual( [ "u_base_image" ] );
    expect( names( { alpha_mode: "MASK" } ) ).toEqual( [] );
    expect( names( { ...MASK, has_skin: true } ) ).toEqual( [ "u_base_image", "u_joint_matrices" ] );
    expect( names( { has_texture: true } ) ).toEqual( [] );
} );


test( "internDepthVariant keys the cutout, its texture and TEXCOORD_1 apart from the plain variants", () => {
    const stub = createGLStub();
    const cache = new Map();
    const glenv = createGLEnvStub( stub );
    const intern = options => ModelMaterial.internDepthVariant( cache, glenv, { depth_only: true, ...options } );

    const plain = intern( {} );
    const masked = intern( { alpha_mode: "MASK" } );
    const textured = intern( MASK );
    const two_sets = intern( { ...MASK, has_texcoord_1: true } );
    const instanced = intern( { has_instancing: true } );
    const instanced_textured = intern( { ...MASK, has_instancing: true } );
    expect( new Set( [ plain, masked, textured, two_sets, instanced, instanced_textured ] ).size ).toBe( 6 );

    expect( intern( MASK ) ).toBe( textured );
    expect( intern( { ...MASK, has_instancing: true } ) ).toBe( instanced_textured );
    expect( textured.options.alpha_mode ).toBe( "MASK" );
    expect( textured.options.has_texture ).toBe( true );
} );


/** 穴の開いたテクスチャを持つ MASK の材質 */
function maskedMaterial( extra = {} )
{
    return new PbrMaterial( {
        base_color: [ 1, 1, 1, 0.75 ], alpha_mode: "MASK", alpha_cutoff: 0.3,
        base_color_texture: { texture: fakeTexture( { handle: { name: "fence" } } ), tex_coord: 1, transform: { offset: [ 0.5, 0 ] } },
        ...extra,
    } );
}

/** 切り抜きの入力として 1 描画で記録した値。`unwritten` はマテリアルが書かなかったときの値 */
function cutoutInputsOf( material, draw )
{
    const recorded = recordDrawOverSentinel( material, material.draw_uniforms, () => draw( material ) );
    const read = ( { uniform } ) => ( {
        cutoff:     uniform( "u_alpha_cutoff" ),
        uv_set:     uniform( "u_base_uv_set", "i32" ),
        base_alpha: [ uniform( "u_base_color" )[3] ],
        // mat3 の列は vec4 に詰めるので、3 列目の x は 8 番目
        uv_offset:  [ uniform( "u_base_uv_xform" )[8] ],
    } );
    return {
        sent:      { ...read( recorded ), textures: [ ...recorded.textures.values() ] },
        unwritten: { ...read( { uniform: recorded.unwritten } ), textures: [] },
    };
}


const SHADOW_STAGE = { shadow_light_view_proj: GeoMath.setIdentity( GeoMath.createMatrix() ) };
const IDENTITY = GeoMath.setIdentity( GeoMath.createMatrix() );


test( "bindDraw of a MASK depth variant sends the cutoff, the base color alpha, the UV set and transform, and binds the base texture", () => {
    const material = new ModelMaterial( createGLEnvStub( createGLStub() ), ModelMaterial.depthOptionsFor( { has_normal: true, ...MASK, has_texcoord_1: true } ) );
    const pbr = maskedMaterial();
    const { sent } = cutoutInputsOf( material, m => m.bindDraw( SHADOW_STAGE, { material: pbr, world_matrix: IDENTITY } ) );

    expect( sent.cutoff ).toEqual( [ Math.fround( 0.3 ) ] );
    expect( sent.base_alpha ).toEqual( [ 0.75 ] );
    expect( sent.uv_set ).toEqual( [ 1 ] );
    expect( sent.uv_offset ).toEqual( [ 0.5 ] );
    expect( sent.textures ).toEqual( [ pbr.base_color_texture.texture.handle ] );
} );


test( "setParameters of a MASK depth variant sends the same cutout inputs for a ModelEntity primitive and a plain depth variant sends none", () => {
    const masked = new ModelMaterial( createGLEnvStub( createGLStub() ), ModelMaterial.depthOptionsFor( { has_normal: true, ...MASK, has_skin: true }, false ) );
    expect( masked.options.has_skin ).toBeUndefined();
    const pbr = maskedMaterial( { base_color_texture: { texture: fakeTexture( { handle: { name: "fence" } } ) } } );
    const { sent } = cutoutInputsOf( masked, m => m.setParameters( SHADOW_STAGE, { transform: IDENTITY, properties: pbr } ) );
    expect( sent.cutoff ).toEqual( [ Math.fround( 0.3 ) ] );
    expect( sent.uv_set ).toEqual( [ 0 ] );
    expect( sent.uv_offset ).toEqual( [ 0 ] );
    expect( sent.textures ).toEqual( [ pbr.base_color_texture.texture.handle ] );

    const plain = new ModelMaterial( createGLEnvStub( createGLStub() ), { depth_only: true } );
    for ( const draw of [ m => m.setParameters( SHADOW_STAGE, { transform: IDENTITY, properties: pbr } ),
                          m => m.bindDraw( SHADOW_STAGE, { material: pbr, world_matrix: IDENTITY } ) ] ) {
        const { sent: plain_sent, unwritten } = cutoutInputsOf( plain, draw );
        expect( plain_sent ).toEqual( unwritten );
    }
} );


test.each( [ Device.Backend.WEBGL2, Device.Backend.WEBGPU ] )( "the depth variants of a mesh with only positions and normals resolve against it on %s", backend => {
    const glenv = createGLEnvStub( createGLStub(), { backend } );
    const mesh = buildMeshForPrimitive( glenv, new Map(), {
        mode: 4, indices: null, attributes: { POSITION: floatAccessor( "VEC3", 3 ), NORMAL: floatAccessor( "VEC3", 3 ) },
    } );
    const pass  = new RenderPass( { color: [], depth_stencil: { format: TextureFormat.Format.DEPTH24_STENCIL8 } } );
    const state = new RenderState( {} );
    const main  = { has_normal: true, no_texcoord: true };
    const hook  = new MaterialHook( { vertex_glsl: VERTEX_HOOK } );

    for ( const options of [ ModelMaterial.depthOptionsFor( { ...main, ...MASK } ),
                             ModelMaterial.depthOptionsFor( { ...main, ...MASK }, false ),
                             ModelMaterial.depthOptionsFor( { ...main, hook } ) ] ) {
        const option = ModelPipeline.option( pass, state, options );
        const names = mesh.resolveOption( option ).vertex_buffers.flatMap( buffer => buffer.attributes.map( attribute => attribute.name ) );
        expect( names ).toContain( "a_position" );
        expect( names ).not.toContain( "a_texcoord" );
        expect( option.shader.vertex_wgsl ).not.toMatch( /@location\(\s*3\s*\)\s*a_texcoord\b/ );
    }
} );
