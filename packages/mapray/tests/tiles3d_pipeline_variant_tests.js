// 3D Tiles のバリアントのビット (Tiles3DPipeline) と GLSL のプリアンブルの対応

import Tiles3DPipeline from "../dist/es/3dtiles/Tiles3DPipeline";
import { PbrShaderBit } from "../dist/es/3dtiles/primitiveMaterial";
import { AtmosphereLightingMode } from "../dist/es/AtmosphereLighting";
import { RenderPass, RenderState, TextureFormat } from "../dist/es/gpu/index";
import ShaderPreprocessor from "../dist/es/gpu/ShaderPreprocessor";
import MaterialHook from "../dist/es/MaterialHook";


/** 名前の集合だけを持つメッシュ */
function meshWith( ...names )
{
    return { hasAttribute: name => names.includes( name ) };
}

const FULL_MESH = meshWith( "a_position", "a_normal", "a_texcoord", "a_texcoord1", "a_vertex_color", "a_feature_id" );


/** マテリアルの生成オプションとメッシュのバリアントの GLSL のプリアンブルの `#define` の名前 */
function definesOf( option, mesh = FULL_MESH )
{
    const material_bits = Tiles3DPipeline.materialBitsOf( option );
    const variant = Tiles3DPipeline.variantOf( material_bits | Tiles3DPipeline.meshBitsOf( Tiles3DPipeline.variantOf( material_bits ), mesh ) );
    const { vertex } = Tiles3DPipeline.glsl( variant );
    // プリアンブルは `#version` の行の後に続く `#define` の行
    const lines = vertex.split( "\n" ).slice( 1 );
    const preamble = lines.slice( 0, lines.findIndex( line => !line.startsWith( "#define " ) ) );
    return preamble.map( line => line.split( " " )[1] );
}


test( "each material option bit turns on its own define", () => {
    const base = { has_normal: true, atmosphere_lighting_mode: AtmosphereLightingMode.PHYSICAL };
    expect( definesOf( base ) ).toEqual( [ "MAPRAY_CSM_SHADOW_ENABLED", "ATMOSPHERE_PHYSICAL", "HAS_NORMAL" ] );
    expect( definesOf( { ...base, use_texture: true } ) ).toContain( "TEXTURE" );
    expect( definesOf( { ...base, use_vertex_color: true } ) ).toContain( "VERTEX_COLOR" );
    expect( definesOf( { ...base, use_feature_style: true, style_color_blend: "highlight" } ) )
        .toEqual( expect.arrayContaining( [ "FEATURE_STYLE", "FEATURE_STYLE_HIGHLIGHT" ] ) );
    expect( definesOf( { ...base, use_feature_style: true, style_color_blend: "mix" } ) ).toContain( "FEATURE_STYLE_MIX" );
    expect( definesOf( { ...base, use_punctual_grid: true } ) ).toContain( "HAS_PUNCTUAL" );
    expect( definesOf( { ...base, pbr_bits: PbrShaderBit.NORMAL_MAP | PbrShaderBit.OCCLUSION_UV1 | PbrShaderBit.FACTORS } ) )
        .toEqual( expect.arrayContaining( [ "NORMAL_MAP", "OCCLUSION_UV1", "PBR_FACTORS" ] ) );
} );


test( "the lighting bits follow the effective mode of the mesh normal", () => {
    expect( definesOf( { has_normal: false, atmosphere_lighting_mode: AtmosphereLightingMode.AUTO } ) ).toContain( "ATMOSPHERE_SIMPLE" );
    expect( definesOf( { has_normal: true, atmosphere_lighting_mode: AtmosphereLightingMode.AUTO } ) ).toContain( "ATMOSPHERE_PHYSICAL" );
    expect( definesOf( { has_normal: false, atmosphere_lighting_mode: AtmosphereLightingMode.OFF } ) ).toContain( "ATMOSPHERE_OFF" );
} );


test( "a mesh without feature ids selects TILES3D_NO_FEATURE_ID only where the shader reads them", () => {
    const no_feature_id = meshWith( "a_position", "a_normal" );
    const styled = { has_normal: true, use_feature_style: true };
    expect( definesOf( styled ) ).not.toContain( "TILES3D_NO_FEATURE_ID" );
    expect( definesOf( styled, no_feature_id ) ).toContain( "TILES3D_NO_FEATURE_ID" );
    expect( definesOf( { rid_material: true }, no_feature_id ) ).toContain( "TILES3D_NO_FEATURE_ID" );
    // スタイルの無い色のバリアントは a_feature_id を読まないのでバリアントが替わらない
    const plain = Tiles3DPipeline.materialBitsOf( { has_normal: true } );
    expect( Tiles3DPipeline.meshBitsOf( Tiles3DPipeline.variantOf( plain ), no_feature_id ) ).toBe( 0 );
} );


test( "the styled depth shader of a mesh without feature ids reads no a_feature_id", () => {
    const depth = Tiles3DPipeline.materialBitsOf( { depth_only: true, depth_feature_style: true } );
    const with_ids = Tiles3DPipeline.glsl( Tiles3DPipeline.variantOf( depth ) ).vertex;
    expect( with_ids ).toContain( "in float a_feature_id;" );
    expect( with_ids ).not.toContain( "#define TILES3D_NO_FEATURE_ID" );

    const no_feature_id = meshWith( "a_position" );
    const variant = Tiles3DPipeline.variantOf( depth | Tiles3DPipeline.meshBitsOf( Tiles3DPipeline.variantOf( depth ), no_feature_id ) );
    const { vertex, fragment } = Tiles3DPipeline.glsl( variant );
    expect( vertex ).toContain( "#define TILES3D_NO_FEATURE_ID" );
    // 属性の宣言と読み出しが前処理で消え、varying は feature 0 を渡す
    expect( vertex ).toMatch( /#ifndef TILES3D_NO_FEATURE_ID\nin float a_feature_id;\n#endif/ );
    expect( vertex ).toMatch( /#ifdef TILES3D_NO_FEATURE_ID\n\s*v_feature_id = 0\.0;\n#else\n\s*v_feature_id = a_feature_id;/ );
    expect( fragment ).toContain( "v_feature_id" );
} );


test( "a missing attribute the variant reads changes the variant but not the GLSL", () => {
    const material_bits = Tiles3DPipeline.materialBitsOf( { has_normal: true, use_texture: true } );
    const full = Tiles3DPipeline.variantOf( material_bits | Tiles3DPipeline.meshBitsOf( Tiles3DPipeline.variantOf( material_bits ), FULL_MESH ) );
    const bare = Tiles3DPipeline.variantOf( material_bits | Tiles3DPipeline.meshBitsOf( Tiles3DPipeline.variantOf( material_bits ), meshWith( "a_position", "a_normal" ) ) );
    expect( bare ).not.toBe( full );
    expect( bare.missing_attributes ).toEqual( [ "a_texcoord" ] );
    expect( Tiles3DPipeline.glsl( bare ) ).toEqual( Tiles3DPipeline.glsl( full ) );
} );


test( "the RID and depth variants build their own shaders", () => {
    expect( definesOf( { rid_material: true, rid_feature_style: true } ) ).toEqual( [ "RID_FEATURE_ID", "RID_FEATURE_STYLE" ] );
    const depth = Tiles3DPipeline.glsl( Tiles3DPipeline.variantOf( Tiles3DPipeline.materialBitsOf( { depth_only: true, depth_feature_style: true } ) ) );
    expect( depth.vertex.startsWith( "#version 300 es\n#define DEPTH_FEATURE_STYLE\n" ) ).toBe( true );
} );


test( "the shadow stub variant (the bounding box of TileRenderer) drops the shadow sampling from the GLSL and the WGSL", () => {
    const box = { has_normal: false, atmosphere_lighting_mode: AtmosphereLightingMode.OFF };
    const variantFor = option => {
        const bits = Tiles3DPipeline.materialBitsOf( option );
        return Tiles3DPipeline.variantOf( bits | Tiles3DPipeline.meshBitsOf( Tiles3DPipeline.variantOf( bits ), meshWith( "a_position" ) ) );
    };
    const stub = variantFor( { ...box, shadow_stub: true } );
    const plain = variantFor( box );
    expect( stub ).not.toBe( plain );
    expect( definesOf( { ...box, shadow_stub: true } ) ).toContain( "SHADOW_STUB" );
    expect( definesOf( box ) ).not.toContain( "SHADOW_STUB" );

    // 影のブロックの中だけが読むもの。境界箱は u_obj_to_gocs を送らないので、影をサンプリングする位置が決まらない
    const SHADOW_BLOCK_READS = [ /csmSampleVisibility\w*\(\s*(?:in\.)?v?_?view_position/, /csmCascadeDebugColor\(/, /u_shadowDebug ==/ ];
    const glslMain = variant => {
        // ShaderPreprocessor は `#error` を知らないので、その行だけ空にする
        const source = Tiles3DPipeline.glsl( variant ).fragment.replace( /^[ \t]*#[ \t]*error\b.*$/gm, "" );
        const fragment = new ShaderPreprocessor().process( source, "tiles3d" );
        return fragment.slice( fragment.indexOf( "void\nmain()" ) );
    };
    const pass  = new RenderPass( { color: [ { format: TextureFormat.Format.RGBA16F } ], depth: { format: TextureFormat.Format.DEPTH24_STENCIL8 } } );
    const wgslMain = variant => {
        const wgsl = Tiles3DPipeline.option( pass, new RenderState( {} ), variant ).shader.fragment_wgsl;
        return wgsl.slice( wgsl.lastIndexOf( "@fragment" ) );
    };
    for ( const pattern of SHADOW_BLOCK_READS ) {
        expect( glslMain( plain ) ).toMatch( pattern );
        expect( glslMain( stub ) ).not.toMatch( pattern );
        expect( wgslMain( plain ) ).toMatch( pattern );
        expect( wgslMain( stub ) ).not.toMatch( pattern );
    }
} );


test( "a WGSL tile hook with materialVertexMesh reads the tile box matrices from the draw block like the GLSL one", () => {
    const hook = new MaterialHook( {
        vertex_glsl: "void materialVertexMesh( inout VertexInputs v ) { v.position.z += 1.0; }",
        vertex_wgsl: "fn materialVertexMesh( v: ptr<function, VertexInputs> ) { (*v).position.z += 1.0; }",
    } );
    const variant = Object.freeze( { ...Tiles3DPipeline.variantOf( Tiles3DPipeline.materialBitsOf( { has_normal: true } ) ), hook } );
    const pass = new RenderPass( { color: [ { format: TextureFormat.Format.RGBA16F } ], depth: { format: TextureFormat.Format.DEPTH24_STENCIL8 } } );
    const wgsl = Tiles3DPipeline.option( pass, new RenderState( {} ), variant ).shader.vertex_wgsl;
    const glsl = Tiles3DPipeline.glsl( variant ).vertex;

    expect( glsl ).toMatch( /u_obj_to_tile \* a_position/ );
    expect( wgsl ).toMatch( /u_draw\.u_obj_to_tile \* a_position/ );
    expect( wgsl ).toMatch( /u_draw\.u_tile_to_obj_linear \* \( mapray_hook_vertex\.position - mapray_hook_tile \)/ );
} );
