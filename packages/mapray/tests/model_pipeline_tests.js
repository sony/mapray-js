// ModelPipeline のディスクリプタ (GLSL・uniform ブロック・バインドグループ・頂点属性) が、シェーダの宣言と食い違わないことのテスト
import { createGLStub, StubTexture, StubRenderbuffer, StubFramebuffer } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub } from "./mocks/glenv-stub.js";

global.WebGLTexture      = StubTexture;
global.WebGLRenderbuffer = StubRenderbuffer;
global.WebGLFramebuffer  = StubFramebuffer;

import crypto from "crypto";
import { RenderPass, RenderState, TextureFormat } from "../dist/es/gpu/index";
import BindGroupLayout from "../dist/es/gpu/BindGroupLayout";
import StageUniforms from "../dist/es/StageUniforms";
import ShaderPreprocessor from "../dist/es/gpu/ShaderPreprocessor";
import ModelMaterial from "../dist/es/ModelMaterial";
import ModelPipeline from "../dist/es/ModelPipeline";
import { ATMOSPHERE_BLOCK, LDR_OUTPUT_BLOCK, PUNCTUAL_BLOCK, SHADOW_BLOCK, SKY_VIEW_BLOCK, VIEW_BLOCK } from "../dist/es/AtmosphereUniforms";
import InstanceBuffer from "../dist/es/InstanceBuffer";
import { insertShaderConstantsPreamble } from "../dist/es/ShaderConstants";
import { MODEL_VARIANTS } from "./helpers/model_material_variants";
import GLSL_HASHES from "./model_material_glsl_hashes.json";


const PASS  = new RenderPass( { color: [ { format: TextureFormat.Format.RGBA16F } ], depth: { format: TextureFormat.Format.DEPTH24_STENCIL8 } } );
const STATE = new RenderState( {} );

const VARIANT_NAMES = Object.keys( MODEL_VARIANTS );

const SAMPLER_TYPES = new Set( [ "sampler2D", "sampler3D", "sampler2DArray", "sampler2DArrayShadow", "usampler2D", "usampler3D" ] );


function sha256( text )
{
    return crypto.createHash( "sha256" ).update( text ).digest( "hex" );
}


/** GLSL の前処理 (ShaderPreprocessor は `#error` を知らないので、その行だけ空にする) */
function preprocess( source )
{
    return new ShaderPreprocessor().process( source.replace( /^[ \t]*#[ \t]*error\b.*$/gm, "" ), "model" );
}


/** `#ifdef` で外れた宣言を除いた、有効な uniform の宣言 ([型, 名前]) */
function activeUniforms( source )
{
    const processed = preprocess( source );
    return [ ...processed.matchAll( /^\s*uniform\s+(?:highp\s+|mediump\s+|lowp\s+)?(\w+)\s+(\w+)\s*(?:\[[^\]]*\])?\s*;/gm ) ]
        .map( m => [ m[1], m[2] ] );
}


/** 有効な頂点属性の名前 */
function activeAttributes( source )
{
    const processed = preprocess( source );
    return [ ...processed.matchAll( /^\s*in\s+\w+\s+(\w+)\s*;/gm ) ].map( m => m[1] );
}


/** バリアントのディスクリプタが持つ、フォーマット付きの uniform ブロックとテクスチャのバインド */
function declaredBindings( option )
{
    const formats = [], textures = [];
    for ( const layout of option.bind_group_layouts ) {
        for ( const entry of layout.entries ) {
            if ( entry.kind === BindGroupLayout.Kind.UNIFORM_BUFFER && entry.format !== undefined ) formats.push( entry.format );
            if ( entry.kind === BindGroupLayout.Kind.TEXTURE ) textures.push( entry.name );
        }
    }
    return { formats, textures };
}


// 期待値は WebGL2 でコンパイルする GLSL の SHA-256
test.each( VARIANT_NAMES )( "the pipeline compiles the same GLSL as before for the %s variant", name => {
    const { vertex_glsl: vertex, fragment_glsl: fragment } = ModelPipeline.option( PASS, STATE, MODEL_VARIANTS[name] ).shader;
    expect( [ sha256( vertex ), sha256( fragment ) ] ).toEqual( GLSL_HASHES[name] );
} );


// 描く GL のプログラムはパイプラインがディスクリプタの GLSL から作るので、マテリアルは自分では作らない
test.each( VARIANT_NAMES )( "the material of the %s variant compiles and links no GL program", name => {
    const stub = createGLStub();
    const material = new ModelMaterial( createGLEnvStub( stub ), MODEL_VARIANTS[name] );

    expect( stub.of( "shaderSource" ) ).toHaveLength( 0 );
    expect( stub.of( "linkProgram" ) ).toHaveLength( 0 );
    expect( material._program ).toBeNull();
} );


test.each( VARIANT_NAMES )( "every active uniform of the %s variant is in exactly one block or is a texture binding", name => {
    const option = ModelPipeline.option( PASS, STATE, MODEL_VARIANTS[name] );
    const { formats, textures } = declaredBindings( option );
    const declared = [ ...activeUniforms( option.shader.vertex_glsl ), ...activeUniforms( option.shader.fragment_glsl ) ];
    expect( declared.length ).toBeGreaterThan( 0 );

    const uncovered = [];
    for ( const [ type, uniform ] of declared ) {
        const owners = SAMPLER_TYPES.has( type ) ? textures.filter( t => t === uniform )
                                                 : formats.filter( f => f.get( uniform ) !== undefined );
        if ( owners.length !== 1 ) uncovered.push( `${uniform} (${owners.length})` );
    }
    expect( uncovered ).toEqual( [] );

    // 型と配列の有無が通常の uniform の宣言と違えば外すときに例外になる。外した後に通常の uniform が残らない
    let vertex = option.shader.vertex_glsl, fragment = option.shader.fragment_glsl;
    for ( const format of formats ) {
        vertex   = format.stripGlslDeclarations( vertex );
        fragment = format.stripGlslDeclarations( fragment );
    }
    const loose = [ ...activeUniforms( vertex ), ...activeUniforms( fragment ) ].filter( ( [ type ] ) => !SAMPLER_TYPES.has( type ) );
    expect( loose ).toEqual( [] );
} );


test.each( VARIANT_NAMES )( "the texture bindings of the %s variant are the samplers it declares, in the material's unit order", name => {
    const options = MODEL_VARIANTS[name];
    const option = ModelPipeline.option( PASS, STATE, options );
    const glsl_samplers = [ ...activeUniforms( option.shader.vertex_glsl ), ...activeUniforms( option.shader.fragment_glsl ) ]
        .filter( ( [ type ] ) => SAMPLER_TYPES.has( type ) ).map( ( [ , uniform ] ) => uniform );

    const units = ModelMaterial.samplerListFor( options );
    expect( [ ...new Set( glsl_samplers ) ].sort() ).toEqual( [ ...units ].sort() );
    expect( declaredBindings( option ).textures.sort() ).toEqual( [ ...units ].sort() );
} );


test.each( VARIANT_NAMES )( "the vertex buffers of the %s variant declare the mesh attributes model.vert reads", name => {
    const variant = MODEL_VARIANTS[name];
    const option = ModelPipeline.option( PASS, STATE, variant );
    const mesh_buffers = option.vertex_buffers.filter( buffer => !buffer.instanced );
    const declared = mesh_buffers.flatMap( buffer => buffer.attributes.map( a => a.name ) );
    // メッシュに無い属性は GLSL が宣言しても頂点バッファに置かない (GL は無効な属性の 0 を読む)
    const absent = name => ( variant.flat_normal && name === "a_normal" ) || ( variant.no_texcoord && name === "a_texcoord" );
    const read = activeAttributes( option.shader.vertex_glsl ).filter( a => !a.startsWith( "a_instance_" ) && !absent( a ) );

    expect( [ ...declared ].sort() ).toEqual( [ ...read ].sort() );
    // glTF は属性ごとに別のバッファに置けるので、1 スロットに 1 属性
    expect( mesh_buffers.every( buffer => buffer.attributes.length === 1 ) ).toBe( true );
    const locations = option.vertex_buffers.flatMap( buffer => buffer.attributes.map( a => a.location ) );
    expect( new Set( locations ).size ).toBe( locations.length );
    // JOINTS_0 は整数のまま渡し、WebGL2 だけ浮動小数で読む
    for ( const attribute of mesh_buffers.flatMap( buffer => buffer.attributes ) ) {
        expect( [ attribute.name, attribute.gl_float ] ).toEqual( [ attribute.name, attribute.name === "a_joint" ] );
    }
} );


test.each( VARIANT_NAMES )( "the %s variant reads instance records only from one instanced slot laid out like InstanceBuffer", name => {
    const variant = MODEL_VARIANTS[name];
    const option = ModelPipeline.option( PASS, STATE, variant );
    const instanced = option.vertex_buffers.filter( buffer => buffer.instanced );
    const read = activeAttributes( option.shader.vertex_glsl ).filter( a => a.startsWith( "a_instance_" ) );
    if ( !variant.has_instancing ) {
        expect( instanced ).toEqual( [] );
        return;
    }
    expect( instanced ).toHaveLength( 1 );
    // ストライドは描くバッファが埋める
    expect( instanced[0].byte_stride ).toBeUndefined();
    const records = InstanceBuffer.vertexAttributes( variant.instance_layout ?? { slot_types: [], attributes: new Map() } );
    expect( instanced[0].attributes ).toEqual( records.map( r => ( { name: r.name, location: ModelPipeline.ATTRIBUTE_LOCATIONS[r.name],
                                                                    format: r.format, byte_offset: r.byte_offset } ) ) );
    const names = instanced[0].attributes.map( a => a.name );
    for ( const attribute of read ) expect( names ).toContain( attribute );
} );


test( "a mesh without TEXCOORD_0 keeps its GLSL and drops a_texcoord from the vertex buffers and the WGSL inputs", () => {
    const base = { atmosphere_lighting_mode: "off", has_normal: true };
    const with_uv = ModelPipeline.option( PASS, STATE, base );
    const without = ModelPipeline.option( PASS, STATE, { ...base, no_texcoord: true } );
    expect( without.shader.vertex_glsl ).toBe( with_uv.shader.vertex_glsl );
    expect( without.vertex_buffers.map( b => b.attributes[0].name ) ).not.toContain( "a_texcoord" );
    expect( with_uv.vertex_buffers.map( b => b.attributes[0].name ) ).toContain( "a_texcoord" );
    expect( without.shader.vertex_wgsl ).not.toMatch( /@location\(\s*3\s*\)\s*a_texcoord\b/ );
    expect( with_uv.shader.vertex_wgsl ).toMatch( /@location\(\s*3\s*\)\s*a_texcoord/ );
    expect( ModelMaterial.cacheKeyFor( { ...base, no_texcoord: true }, createGLEnvStub( createGLStub() ) ) )
        .not.toBe( ModelMaterial.cacheKeyFor( base, createGLEnvStub( createGLStub() ) ) );
} );


test( "the pick variant of a mesh without TEXCOORD_0 does not ask the mesh for a_texcoord either", () => {
    const rid = ModelMaterial.ridOptionsFor( { has_normal: true, no_texcoord: true } );
    expect( rid.no_texcoord ).toBe( true );
    expect( ModelPipeline.meshAttributesOf( rid ) ).not.toContain( "a_texcoord" );
    expect( ModelPipeline.meshAttributesOf( ModelMaterial.ridOptionsFor( { has_normal: true } ) ) ).toContain( "a_texcoord" );
} );


test( "a flat normal variant does not ask the mesh or the WGSL for a_normal", () => {
    const option = ModelPipeline.option( PASS, STATE, MODEL_VARIANTS.flat );
    expect( option.vertex_buffers.map( b => b.attributes[0].name ) ).not.toContain( "a_normal" );
    expect( option.shader.vertex_wgsl ).not.toMatch( /@location\(\s*1\s*\)\s*a_normal\b/ );
    expect( ModelPipeline.option( PASS, STATE, MODEL_VARIANTS.base ).shader.vertex_wgsl ).toMatch( /@location\(\s*1\s*\)\s*a_normal\b/ );
} );


test( "the bind group layouts sit at their group numbers and split the textures by where they come from", () => {
    const layouts = ModelPipeline.option( PASS, STATE, MODEL_VARIANTS.punctual ).bind_group_layouts;
    expect( layouts.map( l => l.group ) ).toEqual( layouts.map( ( _, i ) => i ) );
    const names = group => layouts[group].entries.filter( e => e.kind === BindGroupLayout.Kind.TEXTURE ).map( e => e.name );

    expect( names( ModelPipeline.FRAME_GROUP ) ).toEqual( expect.arrayContaining( [ "u_shadowMapArray", "u_punctual_cells", "u_punctual_list",
                                                                                    "u_transmittance_lut" ] ) );
    expect( layouts[ModelPipeline.FRAME_GROUP].get( "MaprayPunctualLights" ).whole_buffer ).toBe( true );
    // 整数テクスチャは textureLoad で読むのでサンプラを持たない
    expect( layouts[ModelPipeline.FRAME_GROUP].get( "u_punctual_cells" ).sampler_binding ).toBeUndefined();
    expect( layouts[ModelPipeline.FRAME_GROUP].get( "u_shadowMapArray" ).texture ).toBe( BindGroupLayout.TextureKind.DEPTH_2D_ARRAY );

    const morphed = ModelPipeline.option( PASS, STATE, MODEL_VARIANTS.morph8 ).bind_group_layouts;
    expect( morphed.length ).toBe( 4 );
    expect( morphed[ModelPipeline.VERTEX_GROUP].entries.map( e => [ e.name, e.texture, e.sampler_binding ] ) )
        .toEqual( [ [ "u_morph_targets", BindGroupLayout.TextureKind.UNFILTERABLE_FLOAT_2D, undefined ] ] );

    // マップの無いマテリアルでもグループ 1 は空で置く (インデックスがグループ番号)
    expect( names( ModelPipeline.MATERIAL_GROUP ) ).toEqual( [] );
    const textured = ModelPipeline.option( PASS, STATE, MODEL_VARIANTS.textured ).bind_group_layouts;
    expect( textured[ModelPipeline.MATERIAL_GROUP].entries.filter( e => e.kind === BindGroupLayout.Kind.TEXTURE ).map( e => e.name ) )
        .toEqual( [ "u_base_image", "u_metallic_roughness_texture", "u_normal_texture", "u_emissive_texture", "u_occlusion_texture" ] );
} );


test( "the RID and shadow depth variants carry only the per-draw block", () => {
    for ( const name of [ "rid", "rid_skin_instancing", "depth", "depth_skin_cutout" ] ) {
        const option = ModelPipeline.option( PASS, STATE, MODEL_VARIANTS[name] );
        expect( option.bind_group_layouts[0] ).toBe( ModelPipeline.DRAW_ONLY_BINDINGS );
        expect( StageUniforms.entriesOf( option.bind_group_layouts[0] ) ).toEqual( [] );
    }
    expect( StageUniforms.entriesOf( ModelPipeline.option( PASS, STATE, MODEL_VARIANTS.base ).bind_group_layouts[0] ).map( entry => entry.format ) ).toEqual( [ VIEW_BLOCK, ATMOSPHERE_BLOCK, LDR_OUTPUT_BLOCK, SHADOW_BLOCK, PUNCTUAL_BLOCK, SKY_VIEW_BLOCK ] );
} );


test( "no uniform name is in two blocks", () => {
    const names = [ ModelPipeline.DRAW_UNIFORMS, VIEW_BLOCK, ATMOSPHERE_BLOCK, LDR_OUTPUT_BLOCK, SHADOW_BLOCK, PUNCTUAL_BLOCK, SKY_VIEW_BLOCK ]
        .flatMap( format => format.uniforms.map( u => u.name ) );
    expect( names.filter( ( name, i ) => names.indexOf( name ) !== i ) ).toEqual( [] );
} );


test( "the GLSL for the pipeline includes the shader constants the material's Shader inserts", () => {
    const source = ModelPipeline.glsl( MODEL_VARIANTS.base );
    const shader = ModelPipeline.option( PASS, STATE, MODEL_VARIANTS.base ).shader;
    expect( shader.vertex_glsl ).toBe( insertShaderConstantsPreamble( source.vertex ) );
    expect( shader.fragment_glsl ).toBe( insertShaderConstantsPreamble( source.fragment ) );
} );
