// 地表の大気ライティングと空気遠近の合成。
// frag_coord には mapray_gl_frag_coord で左下原点に変換したピクセル座標を渡す。
//
// パイプラインが u_atmosphere と LUT の宣言を生成する。メンバー名は GLSL と揃える。
// WGSL の uniform バッファには bool を格納できないため、フラグには u32 を使う。

// MAPRAY_* 定数は ShaderConstants.wgslShaderConstants が供給する。


#include "common/transmittance_lut.wgsl"


// 視線が惑星に遮られるとき、透過率は 0 になる。
fn mapray_atmosphere_T_to_top( view_height_km : f32, cos_view_zenith : f32 ) -> vec3<f32>
{
    let h           = view_height_km;
    let ratio       = u_atmosphere.u_bottom_radius_km / max( h, 1e-3 );
    let cos_horizon = -sqrt( max( 1.0 - ratio * ratio, 0.0 ) );
    if ( cos_view_zenith < cos_horizon ) { return vec3<f32>( 0.0 ); }

    let bottom_sq = u_atmosphere.u_bottom_radius_km * u_atmosphere.u_bottom_radius_km;
    let top_sq    = u_atmosphere.u_top_radius_km * u_atmosphere.u_top_radius_km;
    let H         = sqrt( max( 0.0, top_sq - bottom_sq ) );
    let rho       = sqrt( max( 0.0, h * h - bottom_sq ) );
    let discr     = h * h * ( cos_view_zenith * cos_view_zenith - 1.0 ) + top_sq;
    let d         = max( 0.0, -h * cos_view_zenith + sqrt( max( discr, 0.0 ) ) );
    let d_min     = u_atmosphere.u_top_radius_km - h;
    let d_max     = rho + H;

    var x_mu = 0.0;
    if ( d_max - d_min > 0.0 ) { x_mu = ( d - d_min ) / ( d_max - d_min ); }
    var x_r = 0.0;
    if ( H > 0.0 ) { x_r = rho / H; }

    let uv = mapray_transmittance_lut_uv(
        clamp( vec2<f32>( x_mu, x_r ), vec2<f32>( 0.0 ), vec2<f32>( 1.0 ) ) );
    return textureSampleLevel( u_transmittance_lut, u_transmittance_lut_sampler, uv, 0.0 ).rgb;
}


// 透過光の赤みで月光の青みが失われないよう、透過率は輝度だけに適用する。
// 月光の色は MAPRAY_MOONLIGHT_TINT で決まる。
fn mapray_atmosphere_moon_T_to_top( view_height_km : f32, cos_moon_zenith : f32 ) -> vec3<f32>
{
    return vec3<f32>( dot( mapray_atmosphere_T_to_top( view_height_km, cos_moon_zenith ), MAPRAY_LUMA_WEIGHTS ) );
}


fn mapray_atmosphere_psi_ms( view_height_km : f32, cos_sun_zenith : f32 ) -> vec3<f32>
{
    let u = clamp( cos_sun_zenith * 0.5 + 0.5, 0.0, 1.0 );
    let v = clamp( ( view_height_km - u_atmosphere.u_bottom_radius_km )
                 / max( u_atmosphere.u_top_radius_km - u_atmosphere.u_bottom_radius_km, 1e-3 ), 0.0, 1.0 );
    return u_atmosphere.u_multi_scattering_factor
         * textureSampleLevel( u_multi_scattering_lut, u_multi_scattering_lut_sampler,
                               vec2<f32>( u, v ), 0.0 ).rgb;
}


// ランバート面が半球から受ける環境光の照度は π × Ψ_ms × u_ambient。
fn mapray_atmosphere_ambient( view_height_km : f32, cos_sun_zenith : f32 ) -> vec3<f32>
{
    return u_atmosphere.u_ambient * MAPRAY_PI
         * mapray_atmosphere_psi_ms( view_height_km, cos_sun_zenith );
}


struct MaprayAtmosphereLocal {
    view_height_km : f32,         // 地表より内側では惑星の半径を使う。
    zenith         : vec3<f32>,
    cos_sun_zenith : f32,
};


fn mapray_atmosphere_local( world_position : vec3<f32> ) -> MaprayAtmosphereLocal
{
    let pos_km = world_position * MAPRAY_METERS_TO_KILOMETERS;
    var local : MaprayAtmosphereLocal;
    local.view_height_km = max( length( pos_km ), u_atmosphere.u_bottom_radius_km );
    local.zenith         = pos_km / local.view_height_km;
    local.cos_sun_zenith = clamp( dot( local.zenith, u_atmosphere.u_sun_dir_gocs ), -1.0, 1.0 );
    return local;
}


// 太陽や月が地平線を通過するとき、寄与が急に切り替わらないようにする。
fn mapray_above_horizon( cos_zenith : f32 ) -> f32
{
    return smoothstep( -MAPRAY_HORIZON_FADE_COS, MAPRAY_HORIZON_FADE_COS, cos_zenith );
}


// 受光点に届く照度。太陽の照度を基準にしたシーン単位 (E_sun = 1) で、露出と遮蔽を含まない。
struct MaprayIrradiance {
    sun  : vec3<f32>,   // E_sun × T_sun × max(N·L, 0)
    moon : vec3<f32>,   // E_moon × T_moon × max(N·M, 0) × 月色 (u_moon_illuminance == 0 なら 0)
    sky  : vec3<f32>,   // E_sky = u_ambient × π × Ψ_ms × E_sun
};


fn mapray_irradiance( normal_gocs : vec3<f32>, world_position : vec3<f32> ) -> MaprayIrradiance
{
    let local = mapray_atmosphere_local( world_position );
    let T_sun = mapray_atmosphere_T_to_top( local.view_height_km, local.cos_sun_zenith );
    let NdotL = max( dot( normal_gocs, u_atmosphere.u_sun_dir_gocs ), 0.0 );

    var E : MaprayIrradiance;
    E.sun  = NdotL * T_sun * u_atmosphere.u_sun_illuminance;
    E.sky  = mapray_atmosphere_ambient( local.view_height_km, local.cos_sun_zenith ) * u_atmosphere.u_sun_illuminance;
    E.moon = vec3<f32>( 0.0 );

    if ( u_atmosphere.u_moon_illuminance > 0.0 ) {
        let cos_moon_zenith = clamp( dot( local.zenith, u_atmosphere.u_moon_dir_gocs ), -1.0, 1.0 );
        let T_moon          = mapray_atmosphere_moon_T_to_top( local.view_height_km, cos_moon_zenith );
        let NdotM           = max( dot( normal_gocs, u_atmosphere.u_moon_dir_gocs ), 0.0 );
        E.moon = NdotM * T_moon * u_atmosphere.u_moon_illuminance * MAPRAY_MOONLIGHT_TINT;
    }
    return E;
}


// V_shadow は u_shadow_light_select が選ぶ光源の直接光、V_sky は空からの間接光に適用する。
fn mapray_shadowed_irradiance( E : MaprayIrradiance, V_shadow : f32, V_sky : f32 ) -> vec3<f32>
{
    return E.sun  * mix( 1.0, V_shadow, u_atmosphere.u_shadow_light_select.x )
         + E.moon * mix( 1.0, V_shadow, u_atmosphere.u_shadow_light_select.y )
         + E.sky  * V_sky;
}


// 大気ライティングを使わない場合は、視点座標系の +Z 方向からの光にだけ影を適用する。
fn mapray_fixed_shading( normal_z : f32, shadow_vis : f32 ) -> f32
{
    return normal_z * MAPRAY_OFF_LIGHT_SHARE * shadow_vis + MAPRAY_OFF_AMBIENT_SHARE;
}


fn mapray_lambert( albedo_linear : vec3<f32>, irradiance : vec3<f32> ) -> vec3<f32>
{
    return ( albedo_linear / MAPRAY_PI ) * irradiance * u_atmosphere.u_ground_exposure;
}


fn mapray_atmosphere_physical_light( albedo_linear  : vec3<f32>,
                                     normal_gocs    : vec3<f32>,
                                     world_position : vec3<f32> ) -> vec3<f32>
{
    return mapray_lambert( albedo_linear,
                           mapray_shadowed_irradiance( mapray_irradiance( normal_gocs, world_position ), 1.0, 1.0 ) );
}


// Hillaire 2020 §5.3 に従い、空を v ∈ [0, 0.5)、地平線以下を v ∈ [0.5, 1] に割り当てる。
// clamp_below_horizon を指定すると、地平線より下の方向は地平線 (v = 0.5) に対応する。
fn mapray_atmosphere_sky_view_uv( dir : vec3<f32>, zenith : vec3<f32>, right : vec3<f32>, forward : vec3<f32>,
                                  view_height_km : f32, clamp_below_horizon : bool ) -> vec2<f32>
{
    let height_km            = max( view_height_km, 1e-3 );
    let horizon              = sqrt( max( height_km * height_km - u_atmosphere.u_bottom_radius_km * u_atmosphere.u_bottom_radius_km, 0.0 ) );
    let ground_to_horizon    = acos( clamp( horizon / height_km, -1.0, 1.0 ) );
    let zenith_horizon_angle = max( MAPRAY_PI - ground_to_horizon, 1e-3 );

    var view_zenith_angle = acos( clamp( dot( dir, zenith ), -1.0, 1.0 ) );
    if ( clamp_below_horizon ) { view_zenith_angle = min( view_zenith_angle, zenith_horizon_angle ); }

    var v : f32;
    if ( view_zenith_angle < zenith_horizon_angle || clamp_below_horizon ) {
        v = ( 1.0 - sqrt( max( 1.0 - view_zenith_angle / zenith_horizon_angle, 0.0 ) ) ) * 0.5;
    } else {
        let coord = ( view_zenith_angle - zenith_horizon_angle ) / max( ground_to_horizon, 1e-3 );
        v = sqrt( max( coord, 0.0 ) ) * 0.5 + 0.5;
    }
    let azimuth = atan2( dot( dir, right ), dot( dir, forward ) );
    return vec2<f32>( azimuth / ( 2.0 * MAPRAY_PI ) + 0.5, v );
}


#ifdef MAPRAY_USE_SKY_VIEW
// SkyView LUT の生成時と同じ基準で、視線方向を UV 座標に変換する。
fn mapray_atmosphere_sky_radiance( dir_gocs : vec3<f32> ) -> vec3<f32>
{
    if ( u_sky_view.u_sky_view_active == 0u ) { return vec3<f32>( 0.0 ); }

    let height_km  = max( u_sky_view.u_sky_view_height_km, 1e-3 );
    let horizon    = sqrt( max( height_km * height_km
                              - u_atmosphere.u_bottom_radius_km * u_atmosphere.u_bottom_radius_km, 0.0 ) );
    let to_horizon = acos( clamp( horizon / height_km, -1.0, 1.0 ) );
    let zenith_horizon_angle = max( MAPRAY_PI - to_horizon, 1e-3 );

    let cos_zenith = clamp( dot( dir_gocs, u_sky_view.u_sky_view_zenith ), -1.0, 1.0 );
    let angle      = min( acos( cos_zenith ), zenith_horizon_angle );

    let v = ( 1.0 - sqrt( max( 1.0 - angle / zenith_horizon_angle, 0.0 ) ) ) * 0.5;
    let azimuth = atan2( dot( dir_gocs, u_sky_view.u_sky_view_right ), dot( dir_gocs, u_sky_view.u_sky_view_forward ) );
    let u = azimuth / ( 2.0 * MAPRAY_PI ) + 0.5;

    var sky = textureSample( u_sky_view_lut, u_sky_view_lut_sampler, vec2<f32>( u, v ) ).rgb;
    if ( u_sky_view.u_moon_sky_view_active != 0u ) {
        sky += textureSample( u_moon_sky_view_lut, u_moon_sky_view_lut_sampler, vec2<f32>( u, v ) ).rgb
             * MAPRAY_MOONLIGHT_TINT;
    }
    return sky;
}
#endif // MAPRAY_USE_SKY_VIEW


// 空気遠近アトラスの RGB は散乱光、A は視線方向の透過率を表す。
fn mapray_atmosphere_sample_AP( frag_coord : vec2<f32>, world_position : vec3<f32> ) -> vec4<f32>
{
    if ( u_atmosphere.u_use_aerial_perspective_lut == 0u ) {
        return vec4<f32>( 0.0, 0.0, 0.0, 1.0 );
    }

    let LAYERS_F = max( u_atmosphere.u_ap_atlas.x, 1.0 );
    let TILE_W   = max( u_atmosphere.u_ap_atlas.y, 1.0 );
    let COLS_F   = max( u_atmosphere.u_ap_atlas.z, 1.0 );
    let ROWS_F   = max( u_atmosphere.u_ap_atlas.w, 1.0 );
    let PAD      = 1.0;
    let BLOCK_W  = TILE_W + 2.0 * PAD;
    let ATLAS_SIZE = vec2<f32>( COLS_F, ROWS_F ) * BLOCK_W;

    let view_vec = world_position - u_atmosphere.u_lut_camera_position;
    let dist     = length( view_vec );

    let top_radius_m = u_atmosphere.u_top_radius_km * 1000.0;
    let cam_dot_cam  = dot( u_atmosphere.u_lut_camera_position, u_atmosphere.u_lut_camera_position );
    let top_sq       = top_radius_m * top_radius_m;
    var t_into_m     = 0.0;
    if ( cam_dot_cam > top_sq && dist > 1e-3 ) {
        let ray_dir = view_vec * ( 1.0 / dist );
        let b       = dot( ray_dir, u_atmosphere.u_lut_camera_position );
        let c       = cam_dot_cam - top_sq;
        let h       = b * b - c;
        if ( h >= 0.0 ) { t_into_m = max( 0.0, -b - sqrt( h ) ); }
        else            { t_into_m = dist; }
    }
    let dist_in_atmo = max( 0.0, dist - t_into_m );
    let depth_t      = clamp( dist_in_atmo / max( u_atmosphere.u_aerial_distance, 1.0 ), 0.0, 1.0 );

    var slice_norm  = depth_t * LAYERS_F;
    var near_weight = 1.0;
    if ( slice_norm < 0.5 ) {
        near_weight = clamp( slice_norm * 2.0, 0.0, 1.0 );
        slice_norm  = 0.5;
    }
    let w = sqrt( slice_norm / LAYERS_F );
    var slice_f = clamp( w * LAYERS_F - 0.5, 0.0, LAYERS_F - 1.0 );

    // 宇宙プロファイルでは、スライスの境界を目立たなくするために IGN の三角分布ディザを加える。
    if ( LAYERS_F > f32( MAPRAY_AERIAL_PERSPECTIVE_LAYERS ) ) {
        let ign = fract( MAPRAY_IGN_COEFFS.z * fract( MAPRAY_IGN_COEFFS.x * frag_coord.x
                                                    + MAPRAY_IGN_COEFFS.y * frag_coord.y ) );
        var tri = 0.0;
        if ( ign < 0.5 ) { tri = sqrt( 2.0 * ign ) - 1.0; }
        else             { tri = 1.0 - sqrt( 2.0 - 2.0 * ign ); }
        slice_f = clamp( slice_f + MAPRAY_AERIAL_PERSPECTIVE_SLICE_DITHER * tri, 0.0, LAYERS_F - 1.0 );
    }
    let slice_lo = floor( slice_f );
    let slice_hi = min( slice_lo + 1.0, LAYERS_F - 1.0 );
    let frac     = slice_f - slice_lo;

    let screen_uv = frag_coord / max( u_atmosphere.u_screen_size, vec2<f32>( 1.0 ) );
    let row_lo    = floor( slice_lo / COLS_F );
    let row_hi    = floor( slice_hi / COLS_F );
    let base_lo   = vec2<f32>( slice_lo - row_lo * COLS_F, row_lo ) * BLOCK_W;
    let base_hi   = vec2<f32>( slice_hi - row_hi * COLS_F, row_hi ) * BLOCK_W;
    let in_tile   = vec2<f32>( PAD ) + screen_uv * TILE_W;
    let ap_lo = textureSampleLevel( u_aerial_perspective_lut, u_aerial_perspective_lut_sampler,
                                    ( base_lo + in_tile ) / ATLAS_SIZE, 0.0 );
    let ap_hi = textureSampleLevel( u_aerial_perspective_lut, u_aerial_perspective_lut_sampler,
                                    ( base_hi + in_tile ) / ATLAS_SIZE, 0.0 );
    var ap = mix( ap_lo, ap_hi, frac );

    return vec4<f32>( ap.rgb * near_weight, mix( 1.0, ap.a, near_weight ) );
}


// Hillaire の空気遠近の式に従い、線形 HDR で透過光と散乱光を合成する。
fn mapray_atmosphere_compose_AP_linear( frag_coord : vec2<f32>,
                                        base_linear : vec3<f32>,
                                        world_position : vec3<f32> ) -> vec3<f32>
{
    if ( u_atmosphere.u_aerial_lut_blend <= 0.0 ) {
        return base_linear;
    }

    let ap        = mapray_atmosphere_sample_AP( frag_coord, world_position );
    let trans     = clamp( ap.a, 0.0, 1.0 );
    let inscatter = ap.rgb;
    let composed  = base_linear * trans + inscatter;

    let r2             = dot( world_position, world_position );
    let inv_r          = inverseSqrt( max( r2, 1.0 ) );
    let cos_sun_zenith = dot( u_atmosphere.u_sun_dir_gocs, world_position ) * inv_r;
    let blend = u_atmosphere.u_aerial_lut_blend
              * smoothstep( MAPRAY_TERMINATOR_FADE_BEGIN_COS, MAPRAY_TERMINATOR_FADE_END_COS, cos_sun_zenith );

    return mix( base_linear, composed, blend );
}


fn mapray_atmosphere_compose_AP( frag_coord : vec2<f32>,
                                 base_srgb : vec3<f32>,
                                 world_position : vec3<f32> ) -> vec3<f32>
{
    let base_linear = pow( base_srgb, vec3<f32>( 2.2 ) ) * u_ldr.u_inv_ldr_exposure;
    return mapray_atmosphere_compose_AP_linear( frag_coord, base_linear, world_position );
}
