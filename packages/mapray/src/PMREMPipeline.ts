/**
 * 環境マップ生成 ({@link PMREMGenerator}) のパイプラインのディスクリプタ
 *
 * 入力を atlas のレベル 0 へ描く 3 種 (RGBE の緯度経度画像・線形の緯度経度画像・大気の Sky-View LUT)、
 * ガウスブラー、GGX プリフィルタ、拡散イラディアンスの 2 パス。頂点ステージは面のメッシュ用と矩形用の 2 つ。
 *
 * @internal
 */

import BindGroupLayout from "./gpu/BindGroupLayout";
import RenderPass from "./gpu/RenderPass";
import RenderPipeline from "./gpu/RenderPipeline";
import RenderState from "./gpu/RenderState";
import UniformBufferFormat, { UniformFormat } from "./gpu/UniformBufferFormat";
import { PMREM_LOD_MIN } from "./ShaderConstants";
import vs_environment_body from "./shader/environment.vert";
import cube_face_direction from "./shader/cube_face_direction.glsl";
import vs_environment_irradiance from "./shader/environment_irradiance.vert";
import fs_environment_irradiance from "./shader/environment_irradiance.frag";
import fs_environment_ggx from "./shader/environment_ggx.frag";
import fs_environment_blur from "./shader/environment_blur.frag";
import fs_environment_render from "./shader/environment_render.frag";
import fs_atmosphere_cubemap from "./shader/atmosphere_cubemap_render.frag";
import util_cubemap from "./shader/util_cubemap.glsl";
import util_reflection from "./shader/util_reflection.glsl";
import vs_environment_wgsl from "./shader/wgsl/environment.vert.wgsl";
import vs_environment_irradiance_wgsl from "./shader/wgsl/environment_irradiance.vert.wgsl";
import fs_environment_render_wgsl from "./shader/wgsl/environment_render.frag.wgsl";
import fs_atmosphere_cubemap_wgsl from "./shader/wgsl/atmosphere_cubemap_render.frag.wgsl";
import fs_environment_blur_wgsl from "./shader/wgsl/environment_blur.frag.wgsl";
import fs_environment_ggx_wgsl from "./shader/wgsl/environment_ggx.frag.wgsl";
import fs_environment_irradiance_wgsl from "./shader/wgsl/environment_irradiance.frag.wgsl";
import cube_face_direction_wgsl from "./shader/wgsl/cube_face_direction.wgsl";
import util_cubemap_wgsl from "./shader/wgsl/util_cubemap.wgsl";
import util_reflection_wgsl from "./shader/wgsl/util_reflection.wgsl";


namespace PMREMPipeline {


/** どのパスか */
export type Kind = "render_rgbe" | "render_linear" | "atmosphere" | "blur" | "ggx" | "irradiance_partial" | "irradiance_resolve";


/** ジェネレータごとに決まる寸法。シェーダの定数になる */
export interface Config {

    /** atlas の幅と高さ (ピクセル) */
    atlas_width:  number;
    atlas_height: number;

    /** レベル 0 の立方体の一辺の log2 */
    lod_max: number;

    /** ブラーのレベル数 ({@link SIGMA_SLOTS} 以下) */
    levels: number;

    /** RGBE の入力画像の幅と高さ (ピクセル) */
    image_width:  number;
    image_height: number;

}


/** ブラーの 1 方向の最大サンプル数。少ない σ は途中で打ち切るので、シェーダは 1 つで済む */
export const BLUR_MAX_SAMPLES = 20;

/** 拡散イラディアンス LUT の解像度 (パディングを除いた幅・高さ [テクセル])。コサインローブは低周波のため低解像度で十分 */
export const IRRADIANCE_WIDTH  = 32;
export const IRRADIANCE_HEIGHT = 16;

/** 拡散イラディアンス計算でキューブマップの 1 面を分割するグリッド数。参照元のミップ (PMREM_LOD_MIN) はブラー済みで、コサインローブも低周波 */
export const IRRADIANCE_FACE_SAMPLES = 8;

/**
 * GGX プリフィルタの 1 テクセルあたりのサンプル数 (2 のべき乗)。
 * 各サンプルは担当する立体角に応じたガウスブラー済みミップから取得するため (Filtered Importance Sampling)、
 * ローブの広がりに依らず少数のサンプルで収束する
 */
export const GGX_SAMPLES = 64;

/** `source_sigma` のスロットの数。uniform ブロックの配列は vec4 単位なので 4 の倍数 */
export const SIGMA_SLOTS = 16;



/** float の配列を 4 個ずつ詰めた vec4 の配列 */
function packedFloats( name: string, count: number ): UniformFormat
{
    return new UniformFormat( name, UniformBufferFormat.UniformType.VEC4, Math.ceil( count / 4 ) );
}

export const BLUR_UNIFORMS = new UniformBufferFormat( [
    packedFloats( "weights", BLUR_MAX_SAMPLES ),
    new UniformFormat( "samples", UniformBufferFormat.UniformType.INT ),
    new UniformFormat( "latitudinal", UniformBufferFormat.UniformType.BOOL ),
    new UniformFormat( "dTheta", UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "mipInt", UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "poleAxis", UniformBufferFormat.UniformType.VEC3 ),
] );

export const GGX_UNIFORMS = new UniformBufferFormat( [
    packedFloats( "source_sigma", SIGMA_SLOTS ),
    new UniformFormat( "roughness", UniformBufferFormat.UniformType.FLOAT ),
] );

export const IRRADIANCE_PARTIAL_UNIFORMS = new UniformBufferFormat( [
    packedFloats( "cell_omega", IRRADIANCE_FACE_SAMPLES * IRRADIANCE_FACE_SAMPLES ),
    new UniformFormat( "origin", UniformBufferFormat.UniformType.VEC2 ),
    new UniformFormat( "table_stride", UniformBufferFormat.UniformType.VEC2 ),
] );

export const IRRADIANCE_RESOLVE_UNIFORMS = new UniformBufferFormat( [
    new UniformFormat( "origin", UniformBufferFormat.UniformType.VEC2 ),
    new UniformFormat( "partial_origin", UniformBufferFormat.UniformType.VEC2 ),
    new UniformFormat( "table_stride", UniformBufferFormat.UniformType.VEC2 ),
    new UniformFormat( "texel_size", UniformBufferFormat.UniformType.VEC2 ),
] );

export const ATMOSPHERE_UNIFORMS = new UniformBufferFormat( [
    new UniformFormat( "u_view_height_km", UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_bottom_radius_km", UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_sky_exposure", UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_local_zenith", UniformBufferFormat.UniformType.VEC3 ),
    new UniformFormat( "u_local_forward", UniformBufferFormat.UniformType.VEC3 ),
    new UniformFormat( "u_local_right", UniformBufferFormat.UniformType.VEC3 ),
] );


/** パスの描画ごとの uniform。入力をコピーするだけのパスは持たない */
export function uniformsOf( kind: Kind ): UniformBufferFormat | null
{
    switch ( kind ) {
    case "blur":               return BLUR_UNIFORMS;
    case "ggx":                return GGX_UNIFORMS;
    case "irradiance_partial": return IRRADIANCE_PARTIAL_UNIFORMS;
    case "irradiance_resolve": return IRRADIANCE_RESOLVE_UNIFORMS;
    case "atmosphere":         return ATMOSPHERE_UNIFORMS;
    default:                   return null;
    }
}


/** パスが読むテクスチャの名前 */
export function textureNameOf( kind: Kind ): string
{
    return kind === "atmosphere" ? "u_sky_view_lut" : "envMap";
}


const layout_lists = new Map<Kind, readonly BindGroupLayout[]>();

/** パスのバインドグループレイアウトの並び。uniform を持つパスは uniform が 0 番、テクスチャが 1 番 */
export function layoutsOf( kind: Kind ): readonly BindGroupLayout[]
{
    let layouts = layout_lists.get( kind );
    if ( layouts === undefined ) {
        const format = uniformsOf( kind );
        const texture = ( group: number ) => new BindGroupLayout( group, BindGroupLayout.texturePair(
            textureNameOf( kind ), 0, { visibility: BindGroupLayout.Visibility.FRAGMENT } ) );
        layouts = Object.freeze( format === null ? [ texture( 0 ) ] : [
            new BindGroupLayout( 0, [ { name: "u_draw", binding: 0, format,
                                        kind: BindGroupLayout.Kind.UNIFORM_BUFFER, has_dynamic_offset: true } ] ),
            texture( 1 ),
        ] );
        layout_lists.set( kind, layouts );
    }
    return layouts;
}

/** パスが読むテクスチャのユニット番号 (WebGL2) */
export function textureUnitOf( kind: Kind ): number
{
    return RenderPipeline.textureUnits( layoutsOf( kind ) ).require( textureNameOf( kind ) );
}


/** 面のメッシュ (`position`・`uv`・`faceIndex` が別のバッファ) と、イラディアンスの矩形 (`position` だけ) */
const FACE_VERTEX_BUFFERS: RenderPipeline.VertexBuffer[] = [
    { attributes: [ { name: "position",  location: 0 } ] },
    { attributes: [ { name: "uv",        location: 1 } ] },
    { attributes: [ { name: "faceIndex", location: 2 } ] },
];
const RECT_VERTEX_BUFFERS: RenderPipeline.VertexBuffer[] = [
    { attributes: [ { name: "position", location: 0 } ] },
];


/** レンダーステート。ブレンド・深度・カリングなし */
export const STATE = new RenderState( { blend: null, depth_write: false, depth_test: false, cull: RenderState.CullMode.NONE } );


function isRect( kind: Kind ): boolean
{
    return kind === "irradiance_partial" || kind === "irradiance_resolve";
}


/** `util_cubemap` と `util_reflection` を使うフラグメントステージの前置き。GLSL には `#include` が無いので連結する */
const CUBE_UV_GLSL = [
    "precision mediump float;",
    "precision mediump int;",
    util_cubemap,
    util_reflection,
].join( "\n" ) + "\n\n";


/**
 * パスの前処理の定義。GLSL と WGSL の両方へ同じ値で渡す
 *
 * @param kind   - どのパスか
 * @param config - ジェネレータの寸法
 */
export function definesOf( kind: Kind, config: Config ): { [name: string]: string }
{
    const cube_uv = {
        CUBEUV_TEXEL_WIDTH:  String( 1.0 / config.atlas_width ),
        CUBEUV_TEXEL_HEIGHT: String( 1.0 / config.atlas_height ),
        CUBEUV_MAX_MIP:      config.lod_max + ".0",
    };
    switch ( kind ) {
    case "render_rgbe":
        return { SOURCE_IS_RGBE: "",
                 RGBE_SOURCE_WIDTH:  config.image_width.toFixed( 1 ),
                 RGBE_SOURCE_HEIGHT: config.image_height.toFixed( 1 ) };
    case "render_linear":
    case "atmosphere":
        return {};
    case "blur":
        return { BLUR_MAX_SAMPLES: String( BLUR_MAX_SAMPLES ), ...cube_uv };
    case "ggx":
        return {
            ...cube_uv,
            GGX_SAMPLES:      String( GGX_SAMPLES ),
            GGX_SAMPLE_BITS:  String( Math.round( Math.log2( GGX_SAMPLES ) ) ),
            GGX_LEVELS:       String( config.levels ),
            GGX_SHARP_LEVELS: String( config.lod_max - PMREM_LOD_MIN ),
            GGX_SOURCE_SIZE:  Math.pow( 2, config.lod_max ) + ".0",
            GGX_SOURCE_MIP:   config.lod_max + ".0",
        };
    default:
        return {
            ...cube_uv,
            [kind === "irradiance_partial" ? "IRRADIANCE_PARTIAL" : "IRRADIANCE_RESOLVE"]: "",
            IRRADIANCE_WIDTH:        IRRADIANCE_WIDTH + ".0",
            IRRADIANCE_HEIGHT:       IRRADIANCE_HEIGHT + ".0",
            IRRADIANCE_SOURCE_MIP:   PMREM_LOD_MIN + ".0",
            IRRADIANCE_FACE_SAMPLES: String( IRRADIANCE_FACE_SAMPLES ),
        };
    }
}


/** パスの GLSL の本文。`#version` と {@link definesOf} のプリアンブルは付けていない */
function glslBody( kind: Kind ): { vertex: string, fragment: string }
{
    const face_vertex = cube_face_direction + vs_environment_body;
    switch ( kind ) {
    case "render_rgbe":
    case "render_linear":
        return { vertex: face_vertex, fragment: fs_environment_render };
    case "atmosphere":
        return { vertex: face_vertex, fragment: fs_atmosphere_cubemap };
    case "blur":
        return { vertex: face_vertex, fragment: CUBE_UV_GLSL + fs_environment_blur };
    case "ggx":
        return { vertex: face_vertex, fragment: CUBE_UV_GLSL + fs_environment_ggx };
    default:
        return { vertex: vs_environment_irradiance,
                 fragment: CUBE_UV_GLSL + cube_face_direction + fs_environment_irradiance };
    }
}


/** 共通の表 (`shader/wgsl/common`) に無い WGSL の `#include` の対応表 */
const WGSL_INCLUDES = {
    "cube_face_direction.wgsl": cube_face_direction_wgsl,
    "util_cubemap.wgsl":        util_cubemap_wgsl,
    "util_reflection.wgsl":     util_reflection_wgsl,
};


/**
 * パスの WGSL の本文。uniform の構造体とテクスチャの宣言は {@link layoutsOf} から `RenderPipeline.describe` が作る
 *
 * @param kind - どのパスか
 */
export function wgsl( kind: Kind ): RenderPipeline.Description["wgsl"]
{
    const face = { vertex: vs_environment_wgsl, vertex_origin: "environment.vert.wgsl" };
    switch ( kind ) {
    case "render_rgbe":
    case "render_linear":
        return { ...face, fragment: fs_environment_render_wgsl, fragment_origin: "environment_render.frag.wgsl" };
    case "atmosphere":
        return { ...face, fragment: fs_atmosphere_cubemap_wgsl, fragment_origin: "atmosphere_cubemap_render.frag.wgsl" };
    case "blur":
        return { ...face, fragment: fs_environment_blur_wgsl, fragment_origin: "environment_blur.frag.wgsl" };
    case "ggx":
        return { ...face, fragment: fs_environment_ggx_wgsl, fragment_origin: "environment_ggx.frag.wgsl" };
    default:
        return { vertex: vs_environment_irradiance_wgsl, vertex_origin: "environment_irradiance.vert.wgsl",
                 fragment: fs_environment_irradiance_wgsl, fragment_origin: "environment_irradiance.frag.wgsl" };
    }
}


/**
 * パイプラインの生成オプションを作る
 *
 * 呼ぶたびに新しいディスクリプタを作る。ジェネレータがパスごとに 1 つ覚える。
 *
 * @param kind   - どのパスか
 * @param config - ジェネレータの寸法
 * @param pass   - 描画先
 */
export function option( kind: Kind, config: Config, pass: RenderPass ): RenderPipeline.Option
{
    return RenderPipeline.describe( {
        label: `pmrem_${kind}`,
        glsl:  glslBody( kind ),
        wgsl:  wgsl( kind ),
        defines:            definesOf( kind, config ),
        includes:           WGSL_INCLUDES,
        vertex_buffers:     isRect( kind ) ? RECT_VERTEX_BUFFERS : FACE_VERTEX_BUFFERS,
        bind_group_layouts: layoutsOf( kind ),
        render_state:       STATE,
        pass,
    } );
}


} // namespace PMREMPipeline


export default PMREMPipeline;
