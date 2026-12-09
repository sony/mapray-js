import { RenderPass, RenderState, TextureFormat } from "../dist/es/gpu/index";
import SurfacePipeline from "../dist/es/SurfacePipeline";
import FrameTextures from "../dist/es/FrameTextures";
import { punctualShaderDefines } from "../dist/es/PunctualGrid";
import { insertShaderConstantsPreamble } from "../dist/es/ShaderConstants";
import surface_vs_code from "../dist/es/shader/surface.vert";
import surface_fs_code from "../dist/es/shader/surface.frag";
import surface_rid_fs_code from "../dist/es/shader/surface_rid.frag";
import atmosphere_ground_glsl from "../dist/es/shader/common/atmosphere_ground.glsl";
import ldr_output_glsl from "../dist/es/shader/LdrOutputGlsl";
import csm_shadow_glsl from "../dist/es/shader/common/csm_shadow.glsl";
import punctual_glsl from "../dist/es/shader/common/punctual.glsl";
import { textureUnitNames } from "./helpers/texture";


const OPTION_NAMES = [
    "ridMaterial", "nightMaterial", "atmosphereMaterial", "atmosphereFromSpaceMaterial",
    "groundOpacityByDistanceMaterial", "punctualMaterial",
];

// 6 個の真偽の全組み合わせ
const ALL_OPTIONS = Array.from( { length: 1 << OPTION_NAMES.length }, ( _, bits ) =>
    Object.fromEntries( OPTION_NAMES.map( ( name, i ) => [ name, ( bits >> i & 1 ) === 1 ] ) ) );

const PASS  = new RenderPass( { color: [ { format: TextureFormat.Format.RGBA16F } ], depth: { format: TextureFormat.Format.DEPTH24_STENCIL8 } } );
const STATE = new RenderState( {} );


/** マテリアルのオプションのバリアントで、パイプラインのディスクリプタが WebGL2 でコンパイルするソース (頂点, フラグメント) */
function compiledSources( options )
{
    const shader = SurfacePipeline.option( PASS, STATE, SurfacePipeline.fromMaterialOption( options ) ).shader;
    return { vertex: shader.vertex_glsl, fragment: shader.fragment_glsl };
}


/** マクロと連結の順を、マテリアルの仕様から独立に組み立てたもの */
function referenceSources( options )
{
    const lit = !options.ridMaterial && !options.nightMaterial;
    const punctual = options.punctualMaterial && lit;
    const lines = [ "#version 300 es" ];
    if ( options.nightMaterial ) lines.push( "#define NIGHTIMAGE" );
    if ( lit ) lines.push( "#define USE_SMOOTH_NORMAL" );
    if ( options.atmosphereMaterial || options.atmosphereFromSpaceMaterial ) lines.push( "#define ATMOSPHERE" );
    if ( options.groundOpacityByDistanceMaterial ) lines.push( "#define OPACITY_BY_DISTANCE" );
    if ( punctual ) {
        lines.push( "#define HAS_PUNCTUAL", ...Object.entries( punctualShaderDefines() ).filter( ( [ name ] ) => name !== "HAS_PUNCTUAL" ).map( ( [ name, value ] ) => `#define ${name} ${value}` ) );
    }
    const preamble = lines.join( "\n" ) + "\n";

    const fragment = options.ridMaterial
        ? surface_rid_fs_code
        : csm_shadow_glsl + ldr_output_glsl + atmosphere_ground_glsl + ( punctual ? punctual_glsl : "" ) + surface_fs_code;

    return {
        vertex:   insertShaderConstantsPreamble( preamble + surface_vs_code ),
        fragment: insertShaderConstantsPreamble( preamble + fragment ),
    };
}


test.each( ALL_OPTIONS )( "the pipeline GLSL follows the macro and chunk order for %o", options => {
    const compiled  = compiledSources( options );
    const reference = referenceSources( options );

    expect( compiled.vertex ).toBe( reference.vertex );
    expect( compiled.fragment ).toBe( reference.fragment );
} );


test( "the variants produce distinct GLSL", () => {
    // 全バリアントが同じ文字列なら上の比較は何も見ていない
    const distinct = new Set( ALL_OPTIONS.map( options => {
        const { vertex, fragment } = compiledSources( options );
        return vertex + "\0" + fragment;
    } ) );
    // 大気は 2 通り (宇宙から見る大気も同じシェーダ)。点光源は RID でも夜間でもないときだけ効く
    // RID 8 (夜間 2 × 大気 2 × 距離 2) + 夜間 4 + 照明あり 8 (大気 2 × 距離 2 × 点光源 2)
    expect( distinct.size ).toBe( 20 );
} );


test( "only the punctual variant declares the punctual bindings", () => {
    const names = variant => SurfacePipeline.option( PASS, STATE, variant ).bind_group_layouts
        .flatMap( layout => layout.entries.map( entry => entry.name ) );

    expect( names( { punctual: true } ) ).toEqual( expect.arrayContaining( [ "u_punctual_cells", "u_punctual_list", "MaprayPunctualLights" ] ) );
    expect( names( {} ) ).not.toContain( "MaprayPunctualLights" );
    expect( names( {} ) ).toContain( "u_shadowMapArray" );
    expect( names( { rid: true } ) ).not.toContain( "u_shadowMapArray" );
} );


test( "every texture unit the material binds names a binding of its pipeline", () => {
    // 番号はマテリアルが画像をバインドするユニット (0-2)。名前に戻せないバインドは記録しても捨てられる
    const units = [ 0, 1, 2 ];
    for ( const options of [ {}, { punctualMaterial: true } ] ) {
        const variant = SurfacePipeline.fromMaterialOption( options );
        const declared = SurfacePipeline.option( PASS, STATE, variant ).bind_group_layouts
            .flatMap( layout => layout.entries.map( entry => entry.name ) );
        const table = SurfacePipeline.textureUnitsOf( variant );
        const name_of = new Map( textureUnitNames( table ).map( name => [ table.require( name ), name ] ) );
        expect( units.filter( u => !declared.includes( name_of.get( u ) ) ) ).toEqual( [] );
    }
} );


test( "the LUT, shadow and punctual bindings sit in frame layouts and at no material unit", () => {
    const frame_names = [ "u_aerial_perspective_lut", "u_transmittance_lut", "u_multi_scattering_lut",
                          "u_shadowMapArray", "u_punctual_cells", "u_punctual_list", "MaprayPunctualLights" ];
    const layouts = SurfacePipeline.option( PASS, STATE, { punctual: true } ).bind_group_layouts;
    for ( const name of frame_names ) {
        const layout = layouts.find( l => l.entries.some( entry => entry.name === name ) );
        expect( FrameTextures.isFrameLayout( layout ) ).toBe( true );
    }
    const units = SurfacePipeline.textureUnitsOf( { punctual: true } );
    const image_units = [ "u_image_hi", "u_image_lo", "u_image_mask" ].map( name => units.get( name ) );
    for ( const name of frame_names.filter( name => units.get( name ) !== undefined ) ) {
        expect( image_units ).not.toContain( units.get( name ) );
    }
} );
