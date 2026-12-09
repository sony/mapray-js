// 大気散乱 LUT の共通関数 (Hillaire 2020、Bruneton 2017)。
// 位置は惑星の中心を原点とし、距離の単位は km。式と uniform のメンバー名は GLSL と揃える。

#include "common/transmittance_lut.wgsl"


// オゾンの密度は高度 25 km を頂点とする三角分布で、半幅は 15 km。
fn ozone_density( h_km : f32 ) -> f32
{
    return clamp( 1.0 - abs( h_km - 25.0 ) / 15.0, 0.0, 1.0 );
}


struct ScatterMedium {
    scattering          : vec3<f32>,
    extinction          : vec3<f32>,
    mie_scattering      : vec3<f32>,
    rayleigh_scattering : vec3<f32>,
};


fn calc_scatter_medium( h_km : f32 ) -> ScatterMedium
{
    let mie_density      = exp( u_draw.u_mie_density_scale * h_km );
    let rayleigh_density = exp( u_draw.u_rayleigh_density_scale * h_km );
    let ozone            = ozone_density( h_km );

    var s : ScatterMedium;
    s.mie_scattering      = mie_density * u_draw.u_mie_scattering;
    s.rayleigh_scattering = rayleigh_density * u_draw.u_rayleigh_scattering;
    s.scattering          = s.mie_scattering + s.rayleigh_scattering;
    s.extinction          = mie_density * u_draw.u_mie_extinction
                          + s.rayleigh_scattering
                          + ozone * u_draw.u_absorption_extinction;
    return s;
}


// Bruneton 2017 の表 4 に従い、高度と天頂角の余弦を透過率 LUT の UV 座標に変換する。
fn sample_transmittance_to_top( view_height_km : f32, cos_view_zenith : f32 ) -> vec3<f32>
{
    let bottom_sq      = u_draw.u_bottom_radius * u_draw.u_bottom_radius;
    let top_sq         = u_draw.u_top_radius    * u_draw.u_top_radius;
    let horizon_km     = sqrt( max( 0.0, top_sq - bottom_sq ) );
    let rho_km         = sqrt( max( 0.0, view_height_km * view_height_km - bottom_sq ) );
    let discr          = view_height_km * view_height_km * ( cos_view_zenith * cos_view_zenith - 1.0 ) + top_sq;
    let dist_to_top_km = max( 0.0, -view_height_km * cos_view_zenith + sqrt( max( discr, 0.0 ) ) );
    let dist_min_km    = u_draw.u_top_radius - view_height_km;
    let dist_max_km    = rho_km + horizon_km;

    var lut_u = 0.0;
    if ( dist_max_km - dist_min_km > 0.0 ) {
        lut_u = ( dist_to_top_km - dist_min_km ) / ( dist_max_km - dist_min_km );
    }
    var lut_v = 0.0;
    if ( horizon_km > 0.0 ) {
        lut_v = rho_km / horizon_km;
    }

    let uv = mapray_transmittance_lut_uv(
        clamp( vec2<f32>( lut_u, lut_v ), vec2<f32>( 0.0 ), vec2<f32>( 1.0 ) ) );
    return textureSampleLevel( u_transmittance_lut, u_transmittance_lut_sampler, uv, 0.0 ).rgb;
}


fn sample_multi_scattering( view_height : f32, cos_sun_zenith : f32 ) -> vec3<f32>
{
    let u = clamp( cos_sun_zenith * 0.5 + 0.5, 0.0, 1.0 );
    let v = clamp( ( view_height - u_draw.u_bottom_radius )
                 / max( u_draw.u_top_radius - u_draw.u_bottom_radius, 1e-3 ), 0.0, 1.0 );
    return u_draw.u_multi_scattering_factor
         * textureSampleLevel( u_multi_scattering_lut, u_multi_scattering_lut_sampler,
                               vec2<f32>( u, v ), 0.0 ).rgb;
}


fn ray_sphere_nearest( origin : vec3<f32>, dir : vec3<f32>, radius : f32 ) -> f32
{
    let b = dot( dir, origin );
    let c = dot( origin, origin ) - radius * radius;
    let h = b * b - c;
    if ( h < 0.0 ) { return -1.0; }
    let sq = sqrt( h );
    let t0 = -b - sq;
    let t1 = -b + sq;
    if ( t0 < 0.0 && t1 < 0.0 ) { return -1.0; }
    if ( t0 < 0.0 ) { return t1; }
    if ( t1 < 0.0 ) { return t0; }
    return min( t0, t1 );
}


// dir は単位ベクトル。接線付近でカメラ距離の二乗同士を引かず、球の中心から視線までの距離で判定する。
fn ray_sphere_interval( origin : vec3<f32>, dir : vec3<f32>, radius : f32 ) -> vec2<f32>
{
    let impact = length( cross( origin, dir ) );
    if ( impact >= radius ) { return vec2<f32>( 0.0 ); }
    let half_chord = sqrt( ( radius - impact ) * ( radius + impact ) );
    let center = -dot( origin, dir );
    return vec2<f32>( max( center - half_chord, 0.0 ), center + half_chord );
}


// Rayleigh 位相関数 p_R(θ) = 3/(16π)(1+cos²θ)
fn rayleigh_phase( cos_t : f32 ) -> f32
{
    return ( 3.0 / ( 16.0 * MAPRAY_PI ) ) * ( 1.0 + cos_t * cos_t );
}


// Cornette-Shanks 位相関数
fn cornette_shanks( cos_t : f32, g : f32 ) -> f32
{
    let g2 = g * g;
    let k = ( 3.0 / ( 8.0 * MAPRAY_PI ) ) * ( 1.0 - g2 ) / ( 2.0 + g2 );
    let denom = pow( max( 1.0 + g2 - 2.0 * g * cos_t, 1e-3 ), 1.5 );
    return k * ( 1.0 + cos_t * cos_t ) / denom;
}
