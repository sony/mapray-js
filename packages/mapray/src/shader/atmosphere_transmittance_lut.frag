// Transmittance LUT — Hillaire 2020 / Bruneton non-linear (x_mu, x_r) param.
// Output: T(x, x_top) for view height x = (μ, r) (= cos_view_zenith, view_height).
// 内部単位は km。論文 Table 1 と一致するため、全パラメタを km^-1 で受け取る。
//
// 共通の uniform と関数は common/atmosphere_math.glsl にある (AtmosphereLUT.ts が前に結合する)。
// transmittance_lut_decode は共通側 sample_transmittance_to_top (encode 側) と逆変換の対。
// 変更時は必ず両方を揃えること。

in vec2 v_texcoord;
layout(location = 0) out vec4 o_color;

// Transmittance LUT は大気パラメータが変わったときだけ焼き直す静的 LUT なので、
// 段数は品質プリセットに連動させず固定する。毎フレームのコストにはならない。
const int TRANSMITTANCE_SAMPLE_COUNT = 40;

vec3 sample_extinction( float h_km ) {
    float mie_density      = exp( u_mie_density_scale * h_km );
    float rayleigh_density = exp( u_rayleigh_density_scale * h_km );
    return mie_density * u_mie_extinction
         + rayleigh_density * u_rayleigh_scattering
         + ozone_density( h_km ) * u_absorption_extinction;
}

// Bruneton 2017 非線形 UV → (view_height_km, cos_view_zenith) 逆変換。
// 論文 Table 4: lut_u = x_μ (UV.x), lut_v = x_r (UV.y)。
// Ref: https://github.com/ebruneton/precomputed_atmospheric_scattering
void transmittance_lut_decode( vec2 uv, out float view_height, out float cos_view_zenith ) {
    // テクセル中心 → unit range。参照側 (atmosphere_math.glsl の
    // transmittance_lut_uv) と対になる Bruneton の半テクセル再マップ。
    vec2  unit_range = transmittance_lut_unit_range( uv );
    float lut_u      = unit_range.x;
    float lut_v      = unit_range.y;
    float bottom_sq  = u_bottom_radius * u_bottom_radius;
    float horizon_sq = u_top_radius * u_top_radius - bottom_sq;  // H²
    float horizon_km = sqrt( horizon_sq );                        // H: 大気上端-地表 弦長
    float rho_km     = horizon_km * lut_v;                        // ρ = H × lut_v
    view_height      = sqrt( rho_km * rho_km + bottom_sq );       // r

    float dist_min_km  = u_top_radius - view_height;              // D_min
    float dist_max_km  = rho_km + horizon_km;                     // D_max
    float dist_to_top  = dist_min_km + lut_u * ( dist_max_km - dist_min_km ); // D
    // cos θ = (H² - ρ² - D²) / (2rD)
    cos_view_zenith = ( dist_to_top == 0.0 ) ? 1.0
        : clamp( ( horizon_sq - rho_km * rho_km - dist_to_top * dist_to_top )
                 / ( 2.0 * view_height * dist_to_top ), -1.0, 1.0 );
}

float distance_to_top_atmosphere( float view_height, float cos_view_zenith ) {
    float discr = view_height * view_height * ( cos_view_zenith * cos_view_zenith - 1.0 )
                + u_top_radius * u_top_radius;
    return max( 0.0, -view_height * cos_view_zenith + sqrt( max( discr, 0.0 ) ) );
}

void main() {
    float view_height, cos_view_zenith;
    transmittance_lut_decode( v_texcoord, view_height, cos_view_zenith );

    float t_max = distance_to_top_atmosphere( view_height, cos_view_zenith );

    vec3 optical = vec3( 0.0 );
    if ( t_max > 0.0 ) {
        float dt = t_max / float( TRANSMITTANCE_SAMPLE_COUNT );
        // 2D 簡約: origin = (0, view_height); dir = (sin θ, cos θ)。
        // 高度は |origin + t·dir| の半径 - bottom_radius。
        vec2 origin = vec2( 0.0, view_height );
        vec2 dir    = vec2( sqrt( max( 1.0 - cos_view_zenith * cos_view_zenith, 0.0 ) ), cos_view_zenith );

        for ( int i = 0; i < TRANSMITTANCE_SAMPLE_COUNT; i++ ) {
            float t = ( float( i ) + 0.5 ) * dt;
            float r_km = length( origin + t * dir );
            float h_km = max( r_km - u_bottom_radius, 0.0 );
            optical += sample_extinction( h_km ) * dt;
        }
    }

    o_color = vec4( exp( -optical ), 1.0 );
}
