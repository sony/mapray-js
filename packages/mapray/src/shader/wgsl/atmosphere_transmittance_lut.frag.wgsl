// 透過率 LUT (Hillaire 2020、Bruneton 2017)。距離の単位は km。
// GLSL の `out` 引数は WGSL に無いので、decode は構造体を返す。

#include "common/atmosphere_math.wgsl"

// 大気パラメータが変わったときだけベイクし直す静的 LUT なので、ステップ数は品質プリセットに
// 連動させず固定する。
const SAMPLE_COUNT : i32 = 40;


fn sample_extinction( h_km : f32 ) -> vec3<f32>
{
    let mie_density      = exp( u_draw.u_mie_density_scale * h_km );
    let rayleigh_density = exp( u_draw.u_rayleigh_density_scale * h_km );
    return mie_density * u_draw.u_mie_extinction
         + rayleigh_density * u_draw.u_rayleigh_scattering
         + ozone_density( h_km ) * u_draw.u_absorption_extinction;
}


struct TransmittanceCoord {
    view_height     : f32,
    cos_view_zenith : f32,
};


// Bruneton 2017 非線形 UV → (view_height_km, cos_view_zenith) 逆変換
fn transmittance_lut_decode( uv : vec2<f32> ) -> TransmittanceCoord
{
    let unit_range = transmittance_lut_unit_range( uv );
    let lut_u      = unit_range.x;
    let lut_v      = unit_range.y;
    let bottom_sq  = u_draw.u_bottom_radius * u_draw.u_bottom_radius;
    let horizon_sq = u_draw.u_top_radius * u_draw.u_top_radius - bottom_sq;
    let horizon_km = sqrt( horizon_sq );
    let rho_km     = horizon_km * lut_v;

    var out : TransmittanceCoord;
    out.view_height = sqrt( rho_km * rho_km + bottom_sq );

    let dist_min_km = u_draw.u_top_radius - out.view_height;
    let dist_max_km = rho_km + horizon_km;
    let dist_to_top = dist_min_km + lut_u * ( dist_max_km - dist_min_km );

    // cos θ = (H² - ρ² - D²) / (2rD)
    if ( dist_to_top == 0.0 ) {
        out.cos_view_zenith = 1.0;
    }
    else {
        out.cos_view_zenith = clamp(
            ( horizon_sq - rho_km * rho_km - dist_to_top * dist_to_top )
            / ( 2.0 * out.view_height * dist_to_top ), -1.0, 1.0 );
    }
    return out;
}


fn distance_to_top_atmosphere( view_height : f32, cos_view_zenith : f32 ) -> f32
{
    let discr = view_height * view_height * ( cos_view_zenith * cos_view_zenith - 1.0 )
              + u_draw.u_top_radius * u_draw.u_top_radius;
    return max( 0.0, -view_height * cos_view_zenith + sqrt( max( discr, 0.0 ) ) );
}


@fragment
fn main( @location(0) v_texcoord : vec2<f32> ) -> @location(0) vec4<f32>
{
    let coord = transmittance_lut_decode( v_texcoord );
    let t_max = distance_to_top_atmosphere( coord.view_height, coord.cos_view_zenith );

    var optical = vec3<f32>( 0.0 );
    if ( t_max > 0.0 ) {
        let dt = t_max / f32( SAMPLE_COUNT );
        // 2D 簡約: origin = (0, view_height); dir = (sin θ, cos θ)
        let origin = vec2<f32>( 0.0, coord.view_height );
        let dir    = vec2<f32>( sqrt( max( 1.0 - coord.cos_view_zenith * coord.cos_view_zenith, 0.0 ) ),
                                coord.cos_view_zenith );

        // 中点則: サンプル位置 (i+0.5)·dt × 重み dt
        for ( var i : i32 = 0; i < SAMPLE_COUNT; i = i + 1 ) {
            let t = ( f32( i ) + 0.5 ) * dt;
            let r_km = length( origin + t * dir );
            let h_km = max( r_km - u_draw.u_bottom_radius, 0.0 );
            optical += sample_extinction( h_km ) * dt;
        }
    }

    return vec4<f32>( exp( -optical ), 1.0 );
}
