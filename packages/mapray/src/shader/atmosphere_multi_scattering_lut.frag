// Multi-Scattering LUT — Hillaire 2020 Section 5.5.
// 球面上 N 方向 (Fibonacci) でレイマーチして
//   L₂  : 二次散乱光ルミナンス
//   f_ms: 等方単散乱の透過率積分
// を求め、Ψ_ms = L₂ / (1 - f_ms) を出力する。
//
// LUT パラメタ:
//   u (= x_mu):   cos_sun_zenith ∈ [-1, 1]  (uv.x * 2 - 1)
//   v (= x_r):    view_height_normalized ∈ [0, 1]  (bottom..top)
// 太陽方位は対称性により無視 → 太陽は (0, sin, cos_zenith) に固定。
//
// 共通の uniform と関数は common/atmosphere_math.glsl にある (AtmosphereLUT.ts が前に結合する)。

in vec2 v_texcoord;
layout(location = 0) out vec4 o_color;

const int   MS_SAMPLE_COUNT = 20;          // ray march 段数 (多重散乱は低周波成分で少段でも収束する)
const int   SPHERE_SAMPLES = 64;        // 球面サンプル数 (Fibonacci 分布。品質とコストで選定)
// 二次散乱の入射場は等方と仮定する (Hillaire 2020 5.5 節)。等方 (一様) 位相関数 p_u = 1/(4π)。
const float ISOTROPIC_PHASE = 1.0 / ( 4.0 * MAPRAY_PI );

// Fibonacci 球面サンプル。
vec3 fibonacci_sphere_dir( int idx, int n ) {
    float fi = float( idx );
    float fn = float( n );
    float GOLDEN = ( 1.0 + sqrt( 5.0 ) ) * 0.5;
    float theta = 2.0 * MAPRAY_PI * fi / GOLDEN;
    float phi   = acos( 1.0 - 2.0 * ( fi + 0.5 ) / fn );
    float sp = sin( phi );
    return vec3( cos( theta ) * sp, sin( theta ) * sp, cos( phi ) );
}

struct ScatterIntegral {
    vec3 luminance;
    vec3 multi_scattering;
};

ScatterIntegral integrate_scatter_dir( vec3 world_pos, vec3 world_dir, vec3 sun_dir ) {
    ScatterIntegral r;
    r.luminance = vec3( 0.0 );
    r.multi_scattering = vec3( 0.0 );

    float t_top = ray_sphere_nearest( world_pos, world_dir, u_top_radius );
    float t_bot = ray_sphere_nearest( world_pos, world_dir, u_bottom_radius );
    float t_max;
    bool  hit_ground = false;
    if ( t_bot > 0.0 ) {
        t_max = ( t_top > 0.0 ) ? min( t_top, t_bot ) : t_bot;
        hit_ground = ( t_top <= 0.0 || t_bot <= t_top );
    }
    else if ( t_top > 0.0 ) {
        t_max = t_top;
    }
    else {
        return r;
    }
    if ( t_max <= 0.0 ) return r;

    float dt = t_max / float( MS_SAMPLE_COUNT );
    vec3 throughput = vec3( 1.0 );

    for ( int i = 0; i < MS_SAMPLE_COUNT; i++ ) {
        float t = ( float( i ) + 0.5 ) * dt;

        vec3 sample_pos = world_pos + t * world_dir;
        float r_km = length( sample_pos );
        float h_km = r_km - u_bottom_radius;
        vec3 zenith = sample_pos / r_km;

        ScatterMedium m = calc_scatter_medium( h_km );
        vec3 sample_T = exp( -m.extinction * dt );

        float cos_sun_zenith = dot( sun_dir, zenith );
        vec3 T_to_sun = sample_transmittance_to_top( r_km, cos_sun_zenith );

        // 惑星影。判定の形は atmosphere_skyview_lut.frag を参照。
        float shadow_ratio    = u_bottom_radius / max( r_km, 1e-3 );
        float cos_sun_horizon = -sqrt( max( 1.0 - shadow_ratio * shadow_ratio, 0.0 ) );
        float shadow = ( cos_sun_zenith < cos_sun_horizon ) ? 0.0 : 1.0;
        // 単一散乱の入射輝度 L₁。散乱イベントの等方位相 p_u = 1/(4π) は L₁ の一部なので
        // ここで掛ける。球面積分の外側の 1/(4π) だけがサンプル pdf (=1/4π) と相殺し、
        // main() の単純平均 (1/N) になる (Hillaire 2020 5.5 節の参照実装と同じ規約)。
        // 地表反射項 (下の hit_ground) は Lambert BRDF ρ/π であって位相を含まないため、
        // ここでのみ掛ける = 体積散乱項と地表反射項の相対スケールが論文と一致する。
        vec3 scattered = shadow * T_to_sun * m.scattering * ISOTROPIC_PHASE;

        // 解析積分 (paper Eq.5,6) — sigma で除算して transmittance 残差で重み。
        vec3 inv_sigma = 1.0 / max( m.extinction, vec3( 1e-7 ) );
        r.multi_scattering += throughput * ( m.scattering - m.scattering * sample_T ) * inv_sigma;
        r.luminance        += throughput * ( scattered  - scattered  * sample_T ) * inv_sigma;
        throughput *= sample_T;
    }

    // 地面ヒット時: 一様入射場に対する地表ランバート反射 (Hillaire 5.5 節)。
    // E_sun は consumer 側で掛かるためここでは省く。法線 = 天頂方向。
    if ( hit_ground ) {
        vec3  ground_pos = world_pos + t_max * world_dir;
        float ground_r   = length( ground_pos );
        vec3  up         = ground_pos / ground_r;
        float cos_sun    = dot( sun_dir, up );
        if ( cos_sun > 0.0 ) {
            vec3 T_sun_ground = sample_transmittance_to_top( ground_r, cos_sun );
            r.luminance += throughput * T_sun_ground * ( MAPRAY_GROUND_ALBEDO / MAPRAY_PI ) * cos_sun;
        }
    }
    return r;
}

void uv_to_lut_params( vec2 uv, out float view_height, out float cos_sun_zenith ) {
    cos_sun_zenith = uv.x * 2.0 - 1.0;
    view_height = u_bottom_radius + uv.y * ( u_top_radius - u_bottom_radius );
}

void main() {
    float view_height, cos_sun_zenith;
    uv_to_lut_params( v_texcoord, view_height, cos_sun_zenith );

    vec3 sun_dir = vec3( 0.0,
                         sqrt( max( 1.0 - cos_sun_zenith * cos_sun_zenith, 0.0 ) ),
                         cos_sun_zenith );
    vec3 world_pos = vec3( 0.0, 0.0, view_height );

    vec3 sum_lum = vec3( 0.0 );
    vec3 sum_ms  = vec3( 0.0 );
    float inv_n = 1.0 / float( SPHERE_SAMPLES );

    for ( int i = 0; i < SPHERE_SAMPLES; i++ ) {
        vec3 dir = fibonacci_sphere_dir( i, SPHERE_SAMPLES );
        ScatterIntegral ir = integrate_scatter_dir( world_pos, dir, sun_dir );
        sum_lum += ir.luminance * inv_n;
        sum_ms  += ir.multi_scattering * inv_n;
    }

    // Ψ_ms = L₂ / (1 - f_ms)。f_ms が 1 を超えないよう clamp。
    // 生の Ψ_ms を出力する (E_sun と multi-scattering factor はともに consumer 側で適用)。
    vec3 ms = sum_lum / max( vec3( 1.0 ) - sum_ms, vec3( 1e-3 ) );
    o_color = vec4( ms, 1.0 );
}
