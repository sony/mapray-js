// Hillaire 2020 SkyView LUT 消費用スカイ FS。
// 非一様な分岐からも LUT を参照できるよう、ミップレベル 0 を明示する。

#include "common/ldr_output.wgsl"
#include "common/frag_coord.wgsl"
#include "common/transmittance_lut.wgsl"


// Cornette-Shanks Mie 位相 (atmosphere_skyview_lut と同一式)
fn mapray_cornette_shanks( cos_t : f32, g : f32 ) -> f32
{
    let g2 = g * g;
    let k = ( 3.0 / ( 8.0 * MAPRAY_PI ) ) * ( 1.0 - g2 ) / ( 2.0 + g2 );
    let denom = pow( max( 1.0 + g2 - 2.0 * g * cos_t, 1e-3 ), 1.5 );
    return k * ( 1.0 + cos_t * cos_t ) / denom;
}


// Bruneton 2017 Table 4: (view_height_km, cos_zenith) → Transmittance LUT (aureole の T_sun 用)
fn mapray_T_to_top( view_height_km : f32, cos_zenith : f32 ) -> vec3<f32>
{
    let bottom_sq      = u_draw.u_bottom_radius_km * u_draw.u_bottom_radius_km;
    let top_sq         = u_draw.u_top_radius_km    * u_draw.u_top_radius_km;
    let horizon_km     = sqrt( max( 0.0, top_sq - bottom_sq ) );
    let rho_km         = sqrt( max( 0.0, view_height_km * view_height_km - bottom_sq ) );
    let discr          = view_height_km * view_height_km * ( cos_zenith * cos_zenith - 1.0 ) + top_sq;
    let dist_to_top_km = max( 0.0, -view_height_km * cos_zenith + sqrt( max( discr, 0.0 ) ) );
    let dist_min_km    = u_draw.u_top_radius_km - view_height_km;
    let dist_max_km    = rho_km + horizon_km;

    var lut_u = 0.0;
    if ( dist_max_km - dist_min_km > 0.0 ) { lut_u = ( dist_to_top_km - dist_min_km ) / ( dist_max_km - dist_min_km ); }
    var lut_v = 0.0;
    if ( horizon_km > 0.0 ) { lut_v = rho_km / horizon_km; }

    let uv = mapray_transmittance_lut_uv(
        clamp( vec2<f32>( lut_u, lut_v ), vec2<f32>( 0.0 ), vec2<f32>( 1.0 ) ) );
    return textureSampleLevel( u_transmittance_lut, u_transmittance_lut_sampler, uv, 0.0 ).rgb;
}


// 太陽や月の周囲に見える円光は、Mie 前方散乱によって生じる。
fn mapray_light_aureole( view_dir : vec3<f32>, light_dir : vec3<f32>,
                         circum_radiance : vec3<f32>, intensity : f32 ) -> vec3<f32>
{
    let cos_vl = clamp( dot( view_dir, light_dir ), -1.0, 1.0 );
    if ( cos_vl <= MAPRAY_AUREOLE_COS_CUT ) { return vec3<f32>( 0.0 ); }
    let pm     = mapray_cornette_shanks( cos_vl,  u_draw.u_mie_phase_g );
    let pm_cut = mapray_cornette_shanks( MAPRAY_AUREOLE_COS_CUT, u_draw.u_mie_phase_g );
    let peak   = max( pm - pm_cut, 0.0 );

    let raw  = MAPRAY_AUREOLE_MIE_ALBEDO * u_draw.u_mie_scattering * MAPRAY_AUREOLE_PATH_KM * intensity * peak;
    let mult = raw / ( 1.0 + raw / MAPRAY_AUREOLE_MAX_MULT );
    return circum_radiance * mult;
}


@fragment
fn main( @builtin(position) position : vec4<f32> ) -> @location(0) vec4<f32>
{
    // u_corner_00 / _10 は下端の視線なので、GL と同じ左下原点のピクセル座標で補間する
    let uv = mapray_gl_frag_coord( position, u_draw.u_viewport_size.y ) / u_draw.u_viewport_size;
    let dir_bot = mix( u_draw.u_corner_00, u_draw.u_corner_10, uv.x );
    let dir_top = mix( u_draw.u_corner_01, u_draw.u_corner_11, uv.x );
    let dir     = normalize( mix( dir_bot, dir_top, uv.y ) );

#ifdef FROM_SPACE
    // 宇宙視点: 視線レイが大気上端球に当たらない方向は透明にして背景を素通しする
    {
        let atmo_top = MAPRAY_SKY_PLANET_RADIUS * ( u_draw.u_top_radius_km / max( u_draw.u_bottom_radius_km, 1e-3 ) );
        let b = dot( dir, u_draw.u_camera_position );
        let c = dot( u_draw.u_camera_position, u_draw.u_camera_position ) - atmo_top * atmo_top;
        let disc = b * b - c;
        let hits_atmo = ( disc >= 0.0 ) && ( ( -b - sqrt( disc ) >= 0.0 ) || ( -b + sqrt( disc ) >= 0.0 ) );
        if ( !hits_atmo ) {
            return vec4<f32>( 0.0 );
        }
    }
#endif

    let nadir       = u_draw.u_camera_position * ( -1.0 / max( u_draw.u_camera_height, 1e-6 ) );
    let cos_vert    = dot( dir, nadir );
    let ratio       = MAPRAY_SKY_PLANET_RADIUS / max( u_draw.u_camera_height, MAPRAY_SKY_PLANET_RADIUS + 0.001 );
    let cos_horizon = sqrt( max( 1.0 - ratio * ratio, 0.0 ) );

    // 幾何地平線より下は horizon LUT に clamp (後段 depth で地表を上書き)
    let below_geom_horizon = ( cos_vert > cos_horizon );

    // atmosphere_skyview_lut の compute_world_dir の逆変換
    let cos_view_zenith = clamp( dot( dir, u_draw.u_local_zenith ), -1.0, 1.0 );
    var view_zenith_angle = acos( cos_view_zenith );

    let v_horizon_sq = max( u_draw.u_view_height_km * u_draw.u_view_height_km
                          - u_draw.u_bottom_radius_km * u_draw.u_bottom_radius_km, 0.0 );
    let v_horizon = sqrt( v_horizon_sq );
    let ground_to_horizon = acos( clamp( v_horizon / max( u_draw.u_view_height_km, 1e-3 ), -1.0, 1.0 ) );
    let zenith_horizon_angle = MAPRAY_PI - ground_to_horizon;

    if ( below_geom_horizon || view_zenith_angle > zenith_horizon_angle ) {
        view_zenith_angle = zenith_horizon_angle;
    }

    var v = 0.0;
    if ( view_zenith_angle < zenith_horizon_angle ) {
        let coord = 1.0 - sqrt( max( 1.0 - view_zenith_angle / zenith_horizon_angle, 0.0 ) );
        v = coord * 0.5;
    }
    else {
        let coord = ( view_zenith_angle - zenith_horizon_angle ) / max( ground_to_horizon, 1e-3 );
        v = sqrt( max( coord, 0.0 ) ) * 0.5 + 0.5;
    }

    let azimuth = atan2( dot( dir, u_draw.u_local_right ), dot( dir, u_draw.u_local_forward ) );
    let u = azimuth / ( 2.0 * MAPRAY_PI ) + 0.5;

    var sky_color = textureSampleLevel( u_skyViewLUT, u_skyViewLUT_sampler, vec2<f32>( u, v ), 0.0 ).rgb;

    // 月光散乱 (夜空の月暈)。月 SkyView LUT は太陽と同じ basis・同じ (u, v) でベイクされている
    var moon_sky = textureSampleLevel( u_moonSkyViewLUT, u_moonSkyViewLUT_sampler, vec2<f32>( u, v ), 0.0 ).rgb;

    // 円光は大気内視点のみ。大気上端手前 MAPRAY_AUREOLE_TOP_FADE_KM でフェードする
    let aureole_fade = smoothstep( 0.0, MAPRAY_AUREOLE_TOP_FADE_KM, u_draw.u_top_radius_km - u_draw.u_view_height_km );
    if ( aureole_fade > 0.0 ) {
        if ( u_draw.u_sun_aureole_intensity > 0.0 ) {
            let cos_sun_zenith = clamp( dot( u_draw.u_sun_direction, u_draw.u_local_zenith ), -1.0, 1.0 );
            let circum_sun = u_draw.u_sun_illuminance * mapray_T_to_top( u_draw.u_view_height_km, cos_sun_zenith );
            sky_color += mapray_light_aureole( dir, u_draw.u_sun_direction, circum_sun,
                                               u_draw.u_sun_aureole_intensity ) * aureole_fade;
        }

        if ( u_draw.u_moon_aureole_intensity > 0.0 && u_draw.u_moon_illuminance > 0.0 ) {
            let cos_moon_zenith = clamp( dot( u_draw.u_moon_direction, u_draw.u_local_zenith ), -1.0, 1.0 );
            let circum_moon = u_draw.u_moon_illuminance * mapray_T_to_top( u_draw.u_view_height_km, cos_moon_zenith );
            moon_sky += mapray_light_aureole( dir, u_draw.u_moon_direction, circum_moon,
                                              u_draw.u_moon_aureole_intensity ) * aureole_fade;
        }
    }

    var exposed = sky_color + moon_sky * MAPRAY_MOONLIGHT_TINT;

#ifdef MASK_SKY
    // 係数は露出後の輝度に対して決めてある。ここの exposed は露出前なので u_ldr_exposure を掛けてから判定する
    let lum = dot( exposed * u_ldr.u_ldr_exposure, MAPRAY_LUMA_WEIGHTS );
    let mask_alpha = clamp( 1.0 - exp( -lum * MAPRAY_STAR_MASK_GAIN ), 0.0, 1.0 );
    return vec4<f32>( vec3<f32>( 0.0 ), mask_alpha );
#else
    // LDR 直描画時は tonemap パスが無いのでここで適用する
    if ( u_ldr.u_ldr_output != 0u ) {
        exposed = mapray_ldr_tonemap( exposed );
    }
    return vec4<f32>( exposed, 1.0 );
#endif
}
