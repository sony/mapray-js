/**
 * ステージごとの uniform ブロックの一覧
 *
 * グループ 0 のエントリと、値を作る関数の登録 ({@link StageUniforms.register}) をここだけに置く。パイプラインはここから
 * エントリを読み込んでレイアウトに並べるので、エントリを使えば登録は済んでいる。
 *
 * パイプライン・マテリアル・`Scene`・`RenderStage` は型としてだけ読む (値として読み込むと、パイプラインからこのモジュールを経て
 * パイプラインへ戻る循環になる)。
 *
 * @internal
 */

import type RenderStage from "./RenderStage";
import type UniformBufferFormat from "./gpu/UniformBufferFormat";
import BindGroupLayout from "./gpu/BindGroupLayout";
import GeoMath from "./GeoMath";
import StageUniforms from "./StageUniforms";
import { ATMOSPHERE_BLOCK, LDR_OUTPUT_BLOCK, SHADOW_BLOCK, PUNCTUAL_BLOCK, SKY_VIEW_BLOCK, SUN_DISC_BLOCK, VIEW_BLOCK } from "./AtmosphereUniforms";
import { atmosphereValues, ldrOutputValues, skyViewValues, sunDiscValues, cameraPositionOf } from "./AtmosphereLighting";


/**
 * ステージごとのブロックのバインド (グループ 0)
 *
 * 名前と番号は全マテリアルで同じにし、マテリアルは持つものだけを並べる。番号 0 は描画ごとの `u_draw`。
 * GLSL では無名ブロックのメンバーがグローバルの名前になるので、1 つのパイプラインが持つブロックどうしでメンバーの名前が重ならないこと。
 */
export const SHARED_BLOCK_ENTRIES: Readonly<{
    view:       Readonly<StageUniforms.Entry>;
    atmosphere: Readonly<StageUniforms.Entry>;
    ldr_output: Readonly<StageUniforms.Entry>;
    shadow:     Readonly<StageUniforms.Entry>;
    punctual:   Readonly<StageUniforms.Entry>;
    sky_view:   Readonly<StageUniforms.Entry>;
    sun_disc:   Readonly<StageUniforms.Entry>;
}> = Object.freeze( {
    view:       stageEntry( "u_view",       1, VIEW_BLOCK ),
    atmosphere: stageEntry( "u_atmosphere", 2, ATMOSPHERE_BLOCK ),
    ldr_output: stageEntry( "u_ldr",        3, LDR_OUTPUT_BLOCK ),
    shadow:     stageEntry( "u_shadow",     4, SHADOW_BLOCK ),
    punctual:   stageEntry( "u_punctual",   5, PUNCTUAL_BLOCK ),
    sky_view:   stageEntry( "u_sky_view",   6, SKY_VIEW_BLOCK ),
    sun_disc:   stageEntry( "u_sun_disc",   7, SUN_DISC_BLOCK ),
} );


/** パスに 1 つの (動的オフセットを持たない) uniform バッファのエントリ */
function stageEntry( name: string, binding: number, format: UniformBufferFormat ): Readonly<StageUniforms.Entry>
{
    return Object.freeze( { name, binding, format, kind: BindGroupLayout.Kind.UNIFORM_BUFFER } );
}


/**
 * glTF の PBR のデバッグ表示のモード (0 は通常の表示)
 *
 * 全部のビューアの全部のシーンに効く。
 *
 * @param mode - `model.frag` の `u_pbr_debug` の値
 *
 * @internal
 */
export function setPbrDebugMode( mode: number ): void
{
    pbr_debug_mode = mode;
}


/**
 * ビューのブロック (`AtmosphereUniforms.VIEW_BLOCK`) の値
 *
 * ステージとビューアの状態だけから作る。フレームのテクスチャの登録もライトグリッドも読まないので、ステージがそれらを
 * 用意する前 (太陽・月・星、影のベイク) にも計算してよい。
 *
 * @internal
 */
export function viewValues( stage: RenderStage ): UniformBufferFormat.Values
{
    const viewer = stage.viewer;
    const sun    = viewer.sun;
    const moon   = viewer.moon;
    const viewport_size = _viewport_size;
    viewport_size[0] = stage._width;
    viewport_size[1] = stage._height;
    const values: UniformBufferFormat.Values = {
        u_view_to_clip:     stage._view_to_clip,
        u_gocs_to_view:     stage.gocs_to_view,
        u_view_to_gocs_rot: GeoMath.upperLeft3x3Of( stage.view_to_gocs, _view_to_gocs_rot ),
        u_gocs_to_view_rot: GeoMath.upperLeft3x3Of( stage.gocs_to_view, _gocs_to_view_rot ),
        u_sun_direction:    sun.sun_direction,
        u_moon_direction:   moon.moon_direction,
        u_camera_position:  cameraPositionOf( stage.view_to_gocs, _camera_position ),
        u_viewport_size:    viewport_size,
        u_display_to_scene: stage.display_to_scene,
        // 鏡面を円盤の光源として評価する
        u_sun_sin_radius:   sinAngularRadiusOf( sun.angular_diameter_degree ),
        u_moon_sin_radius:  sinAngularRadiusOf( moon.angular_diameter_degree ),
        u_pbr_debug:        pbr_debug_mode,
        // 大気が無いときは LUT がダミーで太陽方向も既定値なので、物理ライティングを掛けない
        u_physical_lighting_enabled: viewer.atmosphere?.isGroundPhysicalLightingEnabled() ? 1 : 0,
        // 環境マップの読み込みは非同期で、描画の途中では替わらない
        u_use_envmap:       viewer.scene.environmentTexture() !== undefined ? 1 : 0,
    };
    const ground_opacity = viewer.getGroundOpacity();
    if ( typeof ground_opacity !== "number" ) {
        values.u_near_distance = ground_opacity.near_distance;
        values.u_far_distance  = ground_opacity.far_distance;
        values.u_near_opacity  = ground_opacity.near_opacity;
        values.u_far_opacity   = ground_opacity.far_opacity;
    }
    return values;
}


/** 視直径 (Degrees) の半分の正弦 */
function sinAngularRadiusOf( angular_diameter_degree: number ): number
{
    return Math.sin( 0.5 * angular_diameter_degree * GeoMath.DEGREE );
}


/**
 * 影のブロック (`AtmosphereUniforms.SHADOW_BLOCK`) の値
 *
 * 影が無効か、シャドウマップをベイクした光源が無いフレームは `u_shadow_enabled` を偽にしてサンプリングを飛ばす。
 * `u_gocsToViewRot` は地表の点光源も読むので、影が無効でも返す。
 */
function shadowValues( stage: RenderStage ): UniformBufferFormat.Values
{
    const ls = stage.viewer.light_shadow;
    const values: UniformBufferFormat.Values = {
        u_shadow_enabled: !!ls && ls.active ? 1 : 0,
        u_gocsToViewRot:  GeoMath.upperLeft3x3Of( stage.gocs_to_view, _shadow_gocs_to_view_rot ),
    };
    if ( !ls ) return values;

    values.u_viewToShadow          = ls.computeViewToShadowMatrices( stage.view_to_gocs, _view_to_shadow );
    values.u_cascadeSplits         = ls.cascade_split_distances;
    values.u_shadowFar             = ls.shadow_far;
    values.u_cascadeTexelWorldSize = ls.cascade_texel_world_sizes;
    values.u_shadowLightDir        = ls.light_direction;
    values.u_shadowTexelSize       = ls.texel_size;
    values.u_shadowDepthBias       = ls.shader_depth_bias;
    values.u_shadowNormalBias      = ls.shader_normal_bias;
    values.u_shadowNormalOffsetMax = ls.shader_normal_offset_max;
    values.u_cascadeDepthWorldSize = ls.cascade_depth_world_sizes;
    values.u_shadowPcfKernel       = ls.pcf_kernel;
    values.u_cascadeFadeStart      = ls.cascade_fade_start;
    values.u_shadowDebug           = ls.shadow_debug_index;
    return values;
}


/**
 * 点光源のブロック (`AtmosphereUniforms.PUNCTUAL_BLOCK`) の値
 *
 * structure FBO パスの間も、ステージが持つ格子 (`RenderStage.owned_punctual_grid`) を読む。格子を読まないバリアントには値が入っていてよい。
 */
function punctualValues( stage: RenderStage ): UniformBufferFormat.Values
{
    const grid = stage.owned_punctual_grid;
    return grid?.enabled ? grid.uniformValues() : NO_VALUES;
}


let pbr_debug_mode = 0;

const _viewport_size            = new Float32Array( 2 );
const _view_to_gocs_rot         = new Float32Array( 9 );
const _gocs_to_view_rot         = new Float32Array( 9 );
const _camera_position          = GeoMath.createVector3();
const _view_to_shadow           = new Float32Array( 64 );
const _shadow_gocs_to_view_rot  = new Float32Array( 9 );
const NO_VALUES: UniformBufferFormat.Values = Object.freeze( {} );


StageUniforms.register( VIEW_BLOCK,       viewValues );
StageUniforms.register( ATMOSPHERE_BLOCK, atmosphereValues );
StageUniforms.register( LDR_OUTPUT_BLOCK, ldrOutputValues );
StageUniforms.register( SHADOW_BLOCK,     shadowValues );
StageUniforms.register( PUNCTUAL_BLOCK,   punctualValues, true );
StageUniforms.register( SKY_VIEW_BLOCK,   skyViewValues );
StageUniforms.register( SUN_DISC_BLOCK,   sunDiscValues );
