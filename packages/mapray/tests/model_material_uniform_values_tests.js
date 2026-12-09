// ModelMaterial が描画時に使う uniform とテクスチャを、`model_material_uniform_values.json` の期待値と比較する。
// 期待値は、同じ描画手順で名前付きのセッターに渡された値を記録したもの。
// `u_morph_weights` の配置、配列インデックスを持たないメンバー名、大気の露出を使う 2 個目以降の `u_inv_ldr_exposure`、
// 比較対象外の値は補正または除外する。期待値がないメンバーは 0 を確認し、ビューのブロックは比較しない。
// 深度描画の `u_obj_to_clip` は、光源の行列と描画するオブジェクトの変換から期待値を求める。
import { StubTexture, StubRenderbuffer, StubFramebuffer } from "./mocks/webgl2-stub.cjs";

global.WebGLTexture      = StubTexture;
global.WebGLRenderbuffer = StubRenderbuffer;
global.WebGLFramebuffer  = StubFramebuffer;

import GeoMath from "../dist/es/GeoMath";
import { recordModelMaterialDraws, SHADOW_LIGHT_VIEW_PROJ, DEPTH_TRANSFORMS } from "./helpers/model_material_draws";
import EXPECTED from "./model_material_uniform_values.json";
import { VIEW_BLOCK } from "../dist/es/AtmosphereUniforms";


const MORPH_WEIGHTS = "u_morph_weights";

// ブロックのメンバ名には配列のインデックスが付かない
const RENAMED = { "u_morph_weights[0]": MORPH_WEIGHTS, "u_viewToShadow[0]": "u_viewToShadow" };

// マテリアルがテクスチャを記録する際のキーはユニット番号。テクスチャは uniform と分けて比較する。
const MATERIAL_SAMPLERS = [ "u_base_image", "u_metallic_roughness_texture", "u_normal_texture", "u_occlusion_texture", "u_emissive_texture", "u_joint_matrices", "u_morph_targets",
                             "u_clearcoat_texture", "u_clearcoat_roughness_texture", "u_clearcoat_normal_texture", "u_sheen_color_texture", "u_sheen_roughness_texture",
                             "u_iridescence_texture", "u_iridescence_thickness_texture", "u_anisotropy_texture", "u_transmission_texture", "u_thickness_texture",
                             "u_specular_texture", "u_specular_color_texture", "u_diffuse_roughness_texture" ];

// フレーム共通のテクスチャは FrameTextures のバインドグループに含まれるため、マテリアルの記録からは比較しない。
const FRAME_SAMPLERS = [ "u_shadowMapArray", "u_env_cubemap", "u_transmittance_lut", "u_multi_scattering_lut", "u_aerial_perspective_lut", "u_punctual_cells", "u_punctual_list",
                          "u_sky_view_lut", "u_moon_sky_view_lut", "u_scene_snapshot" ];

// 記録のブロックだけが持つメンバ。model.frag は読まず、b3d と 3D Tiles の frag が読む (AtmosphereLighting.ts が既定値 1 を書く)
const BLOCK_ONLY = [ "u_building_reflectance_limit" ];


/** 描画方法ごとの名前の違いと比較対象外のメンバーを調整した uniform の表。 */
function normalize( uniforms )
{
    const out = {};
    for ( const [ name, value ] of Object.entries( uniforms ) ) {
        if ( [ ...MATERIAL_SAMPLERS, ...FRAME_SAMPLERS, ...BLOCK_ONLY ].includes( name ) ) continue;
        out[RENAMED[name] ?? name] = value;
    }
    return out;
}


/**
 * 期待値が送らなかったメンバは、記録では 0 のままであること (GL は送らなかった uniform を 0 で読む)。表から除く
 *
 * ビューのブロックは、ほかのパイプラインと共有するので model.frag が宣言しないメンバを持ち、`u_gocs_to_view_rot` は
 * ライトグリッドが無くても書く (model.frag は HAS_PUNCTUAL のときだけ読む)。期待値が送ったメンバだけを比べる。
 */
function dropUnsent( recorded, expected )
{
    const out = {};
    for ( const [ name, value ] of Object.entries( recorded ) ) {
        if ( name in expected ) out[name] = value;
        else if ( VIEW_BLOCK.get( name ) === undefined ) {
            expect( { name, value: value.map( v => v === 0 || v === "-0" ? 0 : v ) } ).toEqual( { name, value: new Array( value.length ).fill( 0 ) } );
        }
    }
    return out;
}


/** 表から名前を除く */
function without( table, names )
{
    return Object.fromEntries( Object.entries( table ).filter( ( [ name ] ) => !names.includes( name ) ) );
}

const RECORDED = recordModelMaterialDraws();


/** vec4 2 本の重みを、前の実装が送った MORPH_TARGETS 個へ戻す。詰めた残りは 0 */
function unpackMorphWeights( uniforms, expected )
{
    const packed = uniforms[MORPH_WEIGHTS];
    if ( packed === undefined || expected[MORPH_WEIGHTS] === undefined ) return uniforms;
    const count = expected[MORPH_WEIGHTS].length;
    expect( packed ).toHaveLength( 8 );
    expect( packed.slice( count ) ).toEqual( new Array( 8 - count ).fill( 0 ) );
    return { ...uniforms, [MORPH_WEIGHTS]: packed.slice( 0, count ) };
}


/** 深度の variant の期待値に、光源の行列 × 描くものの変換の u_obj_to_clip を加える (記録と同じく f32 に丸め、-0 は文字列) */
function withObjToClip( scene, expected )
{
    if ( scene !== "depth" ) return expected;
    const obj_to_clip = GeoMath.mul_AA( SHADOW_LIGHT_VIEW_PROJ, DEPTH_TRANSFORMS[expected.label], GeoMath.createMatrix() );
    const u_obj_to_clip = Array.from( obj_to_clip, v => Math.fround( v ) ).map( v => Object.is( v, -0 ) ? "-0" : v );
    return { ...expected, uniforms: { ...expected.uniforms, u_obj_to_clip } };
}


test.each( Object.keys( EXPECTED ) )( "the %s scene draws with the same uniforms and textures as the named setters did", scene => {
    const draws = RECORDED[scene];
    expect( draws.map( d => d.label ) ).toEqual( EXPECTED[scene].map( d => d.label ) );
    draws.forEach( ( draw, i ) => {
        const expected = withObjToClip( scene, EXPECTED[scene][i] );
        const expected_uniforms = normalize( expected.uniforms );
        expect( { label: draw.label, uniforms: unpackMorphWeights( dropUnsent( normalize( draw.uniforms ), expected_uniforms ), expected_uniforms ) } )
            .toEqual( { label: expected.label, uniforms: expected_uniforms } );
        expect( { label: draw.label, textures: without( draw.textures, FRAME_SAMPLERS ) } )
            .toEqual( { label: expected.label, textures: without( expected.textures, FRAME_SAMPLERS ) } );
    } );
} );


test( "the recorded scenes cover the morph packing and the variants the encoder will describe", () => {
    expect( Object.keys( RECORDED ) ).toEqual( Object.keys( EXPECTED ) );
    // 8 個 (上限) の重みは詰めた 2 本を使い切る
    expect( RECORDED.morph8[0].uniforms[MORPH_WEIGHTS] ).toHaveLength( 8 );
    expect( EXPECTED.morph8[0].uniforms["u_morph_weights[0]"] ).toHaveLength( 8 );
} );
