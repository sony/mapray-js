// 太陽と月の円盤に適用する大気の透過率。

#include "common/transmittance_lut.wgsl"


// Bruneton 2017 の表 4 に従って透過率 LUT を参照する。
// 惑星と大気の半径が有効になる u_atmosphere_lut_ready の分岐内から呼ぶ。
fn disc_transmittance( view_height_km : f32, cos_zenith : f32 ) -> vec3<f32>
{
    let bottom_sq = u_sun_disc.u_bottom_radius_km * u_sun_disc.u_bottom_radius_km;
    let top_sq    = u_sun_disc.u_top_radius_km * u_sun_disc.u_top_radius_km;
    let horizon   = sqrt( max( 0.0, top_sq - bottom_sq ) );
    let rho       = sqrt( max( 0.0, view_height_km * view_height_km - bottom_sq ) );
    let discr     = view_height_km * view_height_km * ( cos_zenith * cos_zenith - 1.0 ) + top_sq;
    let d_top     = max( 0.0, -view_height_km * cos_zenith + sqrt( max( discr, 0.0 ) ) );
    let d_min     = u_sun_disc.u_top_radius_km - view_height_km;
    let d_max     = rho + horizon;

    var lut_u = 0.0;
    if ( d_max - d_min > 0.0 ) { lut_u = ( d_top - d_min ) / ( d_max - d_min ); }
    var lut_v = 0.0;
    if ( horizon > 0.0 ) { lut_v = rho / horizon; }

    let uv = mapray_transmittance_lut_uv(
        clamp( vec2<f32>( lut_u, lut_v ), vec2<f32>( 0.0 ), vec2<f32>( 1.0 ) ) );
    return textureSampleLevel( u_transmittance_lut, u_transmittance_lut_sampler, uv, 0.0 ).rgb;
}
