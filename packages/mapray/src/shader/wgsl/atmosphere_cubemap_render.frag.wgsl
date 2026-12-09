// 大気の SkyView LUT を PMREM アトラスのレベル 0 にベイクする。出力方向はモデルのローカル座標 (Y-up) で指定する。
// u_local_zenith / forward / right は SkyView LUT をベイクしたときのカメラの基底 (GOCS)。u_sky_exposure は LUT の値に掛ける倍率

@fragment
fn main( @location(0) vOutputDirection : vec3<f32> ) -> @location(0) vec4<f32>
{
    // 出力方向を GOCS のカメラの基底へ変換して SkyView LUT をサンプリングする (model_sample_envmap の GOCS → Y-up の回転の逆)
    let dir = normalize( vOutputDirection );
    let dir_gocs = u_draw.u_local_right   * dir.x
                 + u_draw.u_local_zenith  * dir.y
                 + u_draw.u_local_forward * dir.z;

    // 地平線より下の方向には、SkyView LUT の下半分を使う。
    let cos_view_zenith = clamp( dot( dir_gocs, u_draw.u_local_zenith ), -1.0, 1.0 );
    let view_zenith_angle = acos( cos_view_zenith );

    let v_horizon_sq = max( u_draw.u_view_height_km * u_draw.u_view_height_km - u_draw.u_bottom_radius_km * u_draw.u_bottom_radius_km, 0.0 );
    let v_horizon = sqrt( v_horizon_sq );
    let ground_to_horizon = acos( clamp( v_horizon / max( u_draw.u_view_height_km, 1e-3 ), -1.0, 1.0 ) );
    let zenith_horizon_angle = MAPRAY_PI - ground_to_horizon;

    var v : f32;
    if ( view_zenith_angle < zenith_horizon_angle ) {
        let coord = 1.0 - sqrt( max( 1.0 - view_zenith_angle / zenith_horizon_angle, 0.0 ) );
        v = coord * 0.5;
    } else {
        let coord = ( view_zenith_angle - zenith_horizon_angle ) / max( ground_to_horizon, 1e-3 );
        v = sqrt( max( coord, 0.0 ) ) * 0.5 + 0.5;
    }

    let azimuth = atan2( dot( dir_gocs, u_draw.u_local_right ), dot( dir_gocs, u_draw.u_local_forward ) );
    let u = azimuth / ( 2.0 * MAPRAY_PI ) + 0.5;

    let sky_color = textureSample( u_sky_view_lut, u_sky_view_lut_sampler, vec2<f32>( u, v ) ).rgb;
    return vec4<f32>( sky_color * u_draw.u_sky_exposure, 1.0 );
}
