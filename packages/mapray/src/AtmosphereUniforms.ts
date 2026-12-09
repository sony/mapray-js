/**
 * 複数のマテリアルで共有する uniform のレイアウト。
 *
 * {@link UniformFormat} の配置はブロックに追加するときに決まるため、
 * マテリアルごとに新しいインスタンスを作る。
 *
 * @internal
 */

import { UniformFormat } from "./gpu/UniformBufferFormat";
import UniformBufferFormat from "./gpu/UniformBufferFormat";
import { CSM_CASCADE_COUNT } from "./ShaderConstants";

/**
 * `common/ldr_output` が読む uniform
 *
 * ディスクリプタを持つマテリアルは {@link LDR_OUTPUT_BLOCK} として持つ。
 */
export function ldrOutput(): UniformFormat[]
{
    return [
        new UniformFormat( "u_ldr_exposure",          UniformBufferFormat.UniformType.FLOAT ),
        new UniformFormat( "u_inv_ldr_exposure",      UniformBufferFormat.UniformType.FLOAT ),
        new UniformFormat( "u_tonemap_mode",          UniformBufferFormat.UniformType.INT ),
        new UniformFormat( "u_ldr_output",            UniformBufferFormat.UniformType.BOOL ),
        new UniformFormat( "u_tonemap_gamma",         UniformBufferFormat.UniformType.BOOL ),
        new UniformFormat( "u_display_exact_inverse", UniformBufferFormat.UniformType.BOOL ),
    ];
}


/**
 * `AtmosphereLighting.sunDiscValues` が値を作る uniform
 *
 * 太陽と月の円盤に適用する透過率の計算に使う。カメラの位置は {@link VIEW_BLOCK} から読む。
 * 半径の uniform 名が {@link atmosphereGround} と重なるため、円盤の描画では `u_atmosphere` を使わない。
 */
export function sunDiscTransmittance(): UniformFormat[]
{
    return [
        new UniformFormat( "u_camera_height_km",  UniformBufferFormat.UniformType.FLOAT ),
        new UniformFormat( "u_bottom_radius_km",  UniformBufferFormat.UniformType.FLOAT ),
        new UniformFormat( "u_top_radius_km",     UniformBufferFormat.UniformType.FLOAT ),
        new UniformFormat( "u_atmosphere_lut_ready", UniformBufferFormat.UniformType.BOOL ),
    ];
}


/**
 * `common/atmosphere_ground` が読む uniform
 *
 * ディスクリプタを持つマテリアルは {@link ATMOSPHERE_BLOCK} として持つ。値は `AtmosphereLighting.atmosphereValues` が作る。`u_building_reflectance_limit` は
 * `b3d_basic` が参照するステージ共通の値。
 */
export function atmosphereGround(): UniformFormat[]
{
    return [
        new UniformFormat( "u_sun_dir_gocs",        UniformBufferFormat.UniformType.VEC3 ),
        new UniformFormat( "u_lut_camera_position", UniformBufferFormat.UniformType.VEC3 ),
        new UniformFormat( "u_moon_dir_gocs",       UniformBufferFormat.UniformType.VEC3 ),
        new UniformFormat( "u_ap_atlas",            UniformBufferFormat.UniformType.VEC4 ),
        new UniformFormat( "u_screen_size",         UniformBufferFormat.UniformType.VEC2 ),
        new UniformFormat( "u_shadow_light_select", UniformBufferFormat.UniformType.VEC2 ),
        new UniformFormat( "u_bottom_radius_km",    UniformBufferFormat.UniformType.FLOAT ),
        new UniformFormat( "u_top_radius_km",       UniformBufferFormat.UniformType.FLOAT ),
        new UniformFormat( "u_aerial_lut_blend",    UniformBufferFormat.UniformType.FLOAT ),
        new UniformFormat( "u_aerial_distance",     UniformBufferFormat.UniformType.FLOAT ),
        new UniformFormat( "u_sun_illuminance",     UniformBufferFormat.UniformType.FLOAT ),
        new UniformFormat( "u_ground_exposure",     UniformBufferFormat.UniformType.FLOAT ),
        new UniformFormat( "u_photometric_to_scene", UniformBufferFormat.UniformType.FLOAT ),
        new UniformFormat( "u_building_reflectance_limit", UniformBufferFormat.UniformType.FLOAT ),
        new UniformFormat( "u_ambient",             UniformBufferFormat.UniformType.FLOAT ),
        new UniformFormat( "u_moon_illuminance",    UniformBufferFormat.UniformType.FLOAT ),
        new UniformFormat( "u_multi_scattering_factor", UniformBufferFormat.UniformType.FLOAT ),
        new UniformFormat( "u_use_aerial_perspective_lut", UniformBufferFormat.UniformType.BOOL ),
        new UniformFormat( "u_atmosphere_active", UniformBufferFormat.UniformType.BOOL ),
        new UniformFormat( "u_atmosphere_lut_ready", UniformBufferFormat.UniformType.BOOL ),
    ];
}


/**
 * `AtmosphereLighting.skyViewValues` が値を作る uniform (`MAPRAY_USE_SKY_VIEW` を定義したマテリアル)
 *
 * ディスクリプタを持つマテリアルは {@link SKY_VIEW_BLOCK} として持つ。
 */
export function skyView(): UniformFormat[]
{
    return [
        new UniformFormat( "u_sky_view_zenith",     UniformBufferFormat.UniformType.VEC3 ),
        new UniformFormat( "u_sky_view_forward",    UniformBufferFormat.UniformType.VEC3 ),
        new UniformFormat( "u_sky_view_right",      UniformBufferFormat.UniformType.VEC3 ),
        new UniformFormat( "u_sky_view_height_km",  UniformBufferFormat.UniformType.FLOAT ),
        new UniformFormat( "u_sky_view_active",     UniformBufferFormat.UniformType.BOOL ),
        new UniformFormat( "u_moon_sky_view_active", UniformBufferFormat.UniformType.BOOL ),
    ];
}


/**
 * `common/atmosphere_math` が読む uniform
 *
 * `u_multi_scattering_factor` は共通シェーダが参照するため、透過率 LUT のパスでも宣言する。
 */
export function atmosphereMath(): UniformFormat[]
{
    return [
        new UniformFormat( "u_bottom_radius",          UniformBufferFormat.UniformType.FLOAT ),
        new UniformFormat( "u_top_radius",             UniformBufferFormat.UniformType.FLOAT ),
        new UniformFormat( "u_rayleigh_scattering",    UniformBufferFormat.UniformType.VEC3 ),
        new UniformFormat( "u_rayleigh_density_scale", UniformBufferFormat.UniformType.FLOAT ),
        new UniformFormat( "u_mie_scattering",         UniformBufferFormat.UniformType.VEC3 ),
        new UniformFormat( "u_mie_extinction",         UniformBufferFormat.UniformType.VEC3 ),
        new UniformFormat( "u_mie_density_scale",      UniformBufferFormat.UniformType.FLOAT ),
        new UniformFormat( "u_absorption_extinction",  UniformBufferFormat.UniformType.VEC3 ),
        new UniformFormat( "u_multi_scattering_factor", UniformBufferFormat.UniformType.FLOAT ),
    ];
}


/**
 * `common/atmosphere_ground` の uniform のブロック
 *
 * 各マテリアルで同じレイアウトを使い、`StageBlocks.SHARED_BLOCK_ENTRIES` の `u_atmosphere` として持つ。
 */
export const ATMOSPHERE_BLOCK = new UniformBufferFormat( vec3Last( atmosphereGround() ) );


/**
 * 太陽・月のディスクの uniform のブロック
 *
 * {@link sunDiscTransmittance} の全部を持つ。
 */
export const SUN_DISC_BLOCK = new UniformBufferFormat( vec3Last( sunDiscTransmittance() ) );


/**
 * `common/ldr_output` の uniform のブロック
 *
 * 各マテリアルで同じレイアウトを使い、`StageBlocks.SHARED_BLOCK_ENTRIES` の `u_ldr` として持つ。
 */
export const LDR_OUTPUT_BLOCK = new UniformBufferFormat( ldrOutput() );


/**
 * `common/csm_shadow` と、影を受けるマテリアル (地表・glTF・3D Tiles・B3D) の `u_shadow_enabled` が読む uniform
 *
 * ディスクリプタを持つマテリアルは {@link SHADOW_BLOCK} として持つ。
 */
export function csmShadow(): UniformFormat[]
{
    return [
        new UniformFormat( "u_viewToShadow",          UniformBufferFormat.UniformType.MAT4, CSM_CASCADE_COUNT ),
        new UniformFormat( "u_gocsToViewRot",         UniformBufferFormat.UniformType.MAT3 ),
        new UniformFormat( "u_cascadeSplits",         UniformBufferFormat.UniformType.VEC4 ),
        new UniformFormat( "u_shadowFar",             UniformBufferFormat.UniformType.FLOAT ),
        new UniformFormat( "u_cascadeDepthWorldSize", UniformBufferFormat.UniformType.VEC4 ),
        new UniformFormat( "u_cascadeTexelWorldSize", UniformBufferFormat.UniformType.VEC4 ),
        new UniformFormat( "u_shadowLightDir",        UniformBufferFormat.UniformType.VEC3 ),
        new UniformFormat( "u_shadowTexelSize",       UniformBufferFormat.UniformType.FLOAT ),
        new UniformFormat( "u_shadowDepthBias",       UniformBufferFormat.UniformType.FLOAT ),
        new UniformFormat( "u_shadowNormalBias",      UniformBufferFormat.UniformType.FLOAT ),
        new UniformFormat( "u_shadowNormalOffsetMax", UniformBufferFormat.UniformType.FLOAT ),
        new UniformFormat( "u_cascadeFadeStart",      UniformBufferFormat.UniformType.FLOAT ),
        new UniformFormat( "u_shadowPcfKernel",       UniformBufferFormat.UniformType.INT ),
        new UniformFormat( "u_shadowDebug",           UniformBufferFormat.UniformType.INT ),
        new UniformFormat( "u_shadow_enabled",        UniformBufferFormat.UniformType.BOOL ),
    ];
}


/**
 * `common/punctual` が読む uniform (ライトの値はブロック `MaprayPunctualLights`、ライトグリッドはテクスチャで渡す)
 *
 * `u_punctual_light_exclude` だけは描画ごとの値 (描くメッシュの受光チャンネル) なので、ディスクリプタを持つマテリアルは `u_draw` に置く。
 * ほかはフレーム内で共通で、{@link PUNCTUAL_BLOCK} として持つ。
 */
export function punctual(): UniformFormat[]
{
    return [
        new UniformFormat( "u_punctual_dir_dir",       UniformBufferFormat.UniformType.VEC3 ),
        new UniformFormat( "u_punctual_dir_color",     UniformBufferFormat.UniformType.VEC3 ),
        new UniformFormat( "u_punctual_inv_log_range", UniformBufferFormat.UniformType.FLOAT ),
        new UniformFormat( "u_punctual_dir_lux",       UniformBufferFormat.UniformType.FLOAT ),
        new UniformFormat( "u_punctual_dir_exclude",   UniformBufferFormat.UniformType.INT ),
        new UniformFormat( "u_punctual_light_exclude", UniformBufferFormat.UniformType.INT ),
    ];
}


/**
 * `common/csm_shadow` の uniform のブロック
 *
 * 各マテリアルで同じレイアウトを使い、`StageBlocks.SHARED_BLOCK_ENTRIES` の `u_shadow` として持つ。
 */
export const SHADOW_BLOCK = new UniformBufferFormat( vec3Last( csmShadow() ) );


/**
 * `common/punctual` のフレーム内で共通の uniform のブロック
 *
 * 各マテリアルで同じレイアウトを使い、`StageBlocks.SHARED_BLOCK_ENTRIES` の `u_punctual` として持つ。`u_punctual_light_exclude` は含めない。
 */
export const PUNCTUAL_BLOCK = new UniformBufferFormat( vec3Last(
    punctual().filter( u => u.name !== "u_punctual_light_exclude" ) ) );


/**
 * `common/atmosphere_ground` の Sky-View LUT の節の uniform のブロック
 *
 * 各マテリアルで同じレイアウトを使い、`StageBlocks.SHARED_BLOCK_ENTRIES` の `u_sky_view` として持つ。
 */
export const SKY_VIEW_BLOCK = new UniformBufferFormat( vec3Last( skyView() ) );


/**
 * ステージ内で共有するカメラの uniform ブロック。
 *
 * GLSL では各メンバーがグローバルに宣言されるため、同名の uniform を
 * `u_draw` に持つパイプラインではこのブロックを使わない。
 */
export const VIEW_BLOCK = new UniformBufferFormat( vec3Last( [
    new UniformFormat( "u_view_to_clip",              UniformBufferFormat.UniformType.MAT4 ),
    new UniformFormat( "u_gocs_to_view",              UniformBufferFormat.UniformType.MAT4 ),
    new UniformFormat( "u_view_to_gocs_rot",          UniformBufferFormat.UniformType.MAT3 ),
    new UniformFormat( "u_gocs_to_view_rot",          UniformBufferFormat.UniformType.MAT3 ),
    new UniformFormat( "u_sun_direction",             UniformBufferFormat.UniformType.VEC3 ),
    new UniformFormat( "u_moon_direction",            UniformBufferFormat.UniformType.VEC3 ),
    new UniformFormat( "u_camera_position",           UniformBufferFormat.UniformType.VEC3 ),
    new UniformFormat( "u_viewport_size",             UniformBufferFormat.UniformType.VEC2 ),
    new UniformFormat( "u_near_distance",             UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_far_distance",              UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_near_opacity",              UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_far_opacity",               UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_display_to_scene",          UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_sun_sin_radius",            UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_moon_sin_radius",           UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_pbr_debug",                 UniformBufferFormat.UniformType.INT ),
    new UniformFormat( "u_physical_lighting_enabled", UniformBufferFormat.UniformType.BOOL ),
    new UniformFormat( "u_use_envmap",                UniformBufferFormat.UniformType.BOOL ),
] ) );


/**
 * ほかのメンバーの順序を保ったまま vec3 を末尾に移す。
 *
 * std140 では vec3 の直後の 4 バイトにスカラーを配置できる。
 * ANGLE の Metal バックエンドでは、この配置で描画ごとの書き込みが遅くなる。
 *
 * @internal
 */
export function vec3Last( uniforms: UniformFormat[] ): UniformFormat[]
{
    const vec3 = ( u: UniformFormat ) => u.type === UniformBufferFormat.UniformType.VEC3 && u.count === 0;
    return [ ...uniforms.filter( u => !vec3( u ) ), ...uniforms.filter( vec3 ) ];
}
