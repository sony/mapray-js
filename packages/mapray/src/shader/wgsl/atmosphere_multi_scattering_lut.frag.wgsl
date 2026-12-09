// 多重散乱 LUT (Hillaire 2020 §5.5)。
// GLSL の `out` 引数は WGSL に無いので、パラメタ復元は構造体を返す。

#include "common/atmosphere_math.wgsl"

const SAMPLE_COUNT   : i32 = 20;   // ray march のステップ数
const SPHERE_SAMPLES : i32 = 64;   // 球面サンプル数 (Fibonacci 分布)

// 二次散乱の入射場は等方と仮定する。等方 (一様) 位相関数 p_u = 1/(4π)
const ISOTROPIC_PHASE = 1.0 / ( 4.0 * MAPRAY_PI );


// Fibonacci 球面サンプル
fn fibonacci_sphere_dir( idx : i32, n : i32 ) -> vec3<f32>
{
    let fi = f32( idx );
    let fn_ = f32( n );
    let GOLDEN = ( 1.0 + sqrt( 5.0 ) ) * 0.5;
    let theta = 2.0 * MAPRAY_PI * fi / GOLDEN;
    let phi   = acos( 1.0 - 2.0 * ( fi + 0.5 ) / fn_ );
    let sp = sin( phi );
    return vec3<f32>( cos( theta ) * sp, sin( theta ) * sp, cos( phi ) );
}


struct ScatterIntegral {
    luminance        : vec3<f32>,
    multi_scattering : vec3<f32>,
};


fn integrate_scatter_dir( world_pos : vec3<f32>,
                          world_dir : vec3<f32>,
                          sun_dir   : vec3<f32> ) -> ScatterIntegral
{
    var r : ScatterIntegral;
    r.luminance = vec3<f32>( 0.0 );
    r.multi_scattering = vec3<f32>( 0.0 );

    // 大気上端・地面までの距離
    let t_top = ray_sphere_nearest( world_pos, world_dir, u_draw.u_top_radius );
    let t_bot = ray_sphere_nearest( world_pos, world_dir, u_draw.u_bottom_radius );
    var t_max = 0.0;
    var hit_ground = false;
    if ( t_bot > 0.0 ) {
        if ( t_top > 0.0 ) { t_max = min( t_top, t_bot ); } else { t_max = t_bot; }
        hit_ground = ( t_top <= 0.0 || t_bot <= t_top );
    }
    else if ( t_top > 0.0 ) {
        t_max = t_top;
    }
    else {
        return r;
    }
    if ( t_max <= 0.0 ) { return r; }

    let dt = t_max / f32( SAMPLE_COUNT );
    var throughput = vec3<f32>( 1.0 );

    // 中点則: サンプル位置 (i+0.5)·dt × 重み dt
    for ( var i : i32 = 0; i < SAMPLE_COUNT; i = i + 1 ) {
        let t = ( f32( i ) + 0.5 ) * dt;

        let sample_pos = world_pos + t * world_dir;
        let r_km   = length( sample_pos );
        let h_km   = r_km - u_draw.u_bottom_radius;
        let zenith = sample_pos / r_km;

        let m = calc_scatter_medium( h_km );
        let sample_T = exp( -m.extinction * dt );

        let cos_sun_zenith = dot( sun_dir, zenith );
        let T_to_sun = sample_transmittance_to_top( r_km, cos_sun_zenith );

        // 惑星の影は、天頂角の余弦を地平線の値と比較して求める。これで r²−R² の桁落ちを避ける。
        let shadow_ratio    = u_draw.u_bottom_radius / max( r_km, 1e-3 );
        let cos_sun_horizon = -sqrt( max( 1.0 - shadow_ratio * shadow_ratio, 0.0 ) );
        var shadow = 1.0;
        if ( cos_sun_zenith < cos_sun_horizon ) { shadow = 0.0; }

        let scattered = shadow * T_to_sun * m.scattering * ISOTROPIC_PHASE;

        // 解析積分 (paper Eq.5,6)
        let inv_sigma = vec3<f32>( 1.0 ) / max( m.extinction, vec3<f32>( 1e-7 ) );
        r.multi_scattering += throughput * ( m.scattering - m.scattering * sample_T ) * inv_sigma;
        r.luminance        += throughput * ( scattered   - scattered   * sample_T ) * inv_sigma;
        throughput *= sample_T;
    }

    // 地面ヒット時: 一様入射場に対する地表ランバート反射
    if ( hit_ground ) {
        let ground_pos = world_pos + t_max * world_dir;
        let ground_r   = length( ground_pos );
        let up         = ground_pos / ground_r;
        let cos_sun    = dot( sun_dir, up );
        if ( cos_sun > 0.0 ) {
            let T_sun_ground = sample_transmittance_to_top( ground_r, cos_sun );
            r.luminance += throughput * T_sun_ground * ( MAPRAY_GROUND_ALBEDO / MAPRAY_PI ) * cos_sun;
        }
    }
    return r;
}


struct MultiScatteringCoord {
    view_height    : f32,
    cos_sun_zenith : f32,
};


fn uv_to_lut_params( uv : vec2<f32> ) -> MultiScatteringCoord
{
    var out : MultiScatteringCoord;
    out.cos_sun_zenith = uv.x * 2.0 - 1.0;
    out.view_height = u_draw.u_bottom_radius
                    + uv.y * ( u_draw.u_top_radius - u_draw.u_bottom_radius );
    return out;
}


@fragment
fn main( @location(0) v_texcoord : vec2<f32> ) -> @location(0) vec4<f32>
{
    let coord = uv_to_lut_params( v_texcoord );

    let sun_dir = vec3<f32>( 0.0,
                             sqrt( max( 1.0 - coord.cos_sun_zenith * coord.cos_sun_zenith, 0.0 ) ),
                             coord.cos_sun_zenith );
    let world_pos = vec3<f32>( 0.0, 0.0, coord.view_height );

    var sum_lum = vec3<f32>( 0.0 );
    var sum_ms  = vec3<f32>( 0.0 );
    let inv_n = 1.0 / f32( SPHERE_SAMPLES );

    for ( var i : i32 = 0; i < SPHERE_SAMPLES; i = i + 1 ) {
        let dir = fibonacci_sphere_dir( i, SPHERE_SAMPLES );
        let ir = integrate_scatter_dir( world_pos, dir, sun_dir );
        sum_lum += ir.luminance * inv_n;
        sum_ms  += ir.multi_scattering * inv_n;
    }

    // Ψ_ms = L₂ / (1 - f_ms)。f_ms が 1 を超えないよう clamp
    let ms = sum_lum / max( vec3<f32>( 1.0 ) - sum_ms, vec3<f32>( 1e-3 ) );
    return vec4<f32>( ms, 1.0 );
}
