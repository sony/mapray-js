// Mapray 共通 GLSL: 大気散乱 LUT 共通数学関数 (Hillaire 2020 / Bruneton 2017)
//
// LUT 生成シェーダー (multi_scattering / skyview / aerial_perspective /
// transmittance) が共有する純粋数学関数と uniform 宣言。
// 座標系: 惑星中心原点。内部単位はすべて km (LUT ファミリーの規約)。
//
// - ozone_density(h_km)                : オゾン tent 密度 (中心 25 km, 半幅 15 km)
// - calc_scatter_medium(h_km)          : 高度 h_km の散乱/消散係数 (ScatterMedium)
// - sample_transmittance_to_top(r, μ)  : 透過率 LUT 参照 (Bruneton 非線形 UV)
// - sample_multi_scattering(r, μ_s)    : 多重散乱 LUT の Ψ_ms 参照
// - ray_sphere_nearest(o, d, radius)   : レイ・球 最近交点距離 (なければ -1)
// - rayleigh_phase / cornette_shanks   : 位相関数
//
// 使い方 (各 LUT のパイプライン):
//    [プリアンブル]   "#version 300 es" とマクロ (RenderPipeline が付ける)
//    [このファイル]   ← 共通 uniform 宣言 + 関数定義
//    [利用側]       in/out、マテリアル固有 uniform、main()
//
// GLSL ES 3.00 専用。sample_transmittance_to_top は
// atmosphere_transmittance_lut.frag の transmittance_lut_decode (encode 側)
// と逆変換の対。パラメタ化を変更する場合は必ず両方を揃えること。
// 地表系シェーダー向けの同種関数は common/atmosphere_ground.glsl (mapray_*
// 接頭辞・m 単位系) が持つ。uniform 名 (_km 接尾辞) が異なるため統合しない。

#ifndef ATMOSPHERE_MATH_GLSL_INCLUDED
#define ATMOSPHERE_MATH_GLSL_INCLUDED

// 惑星スケールの積和 (r² ≈ 4e7 km²) を扱うため highp 必須。precision の
// 再宣言可能仕様を利用してここで既定にする (後続ファイルの宣言が優先される)。
precision highp float;

// Uniform 宣言（利用側で再宣言しない）
uniform sampler2D u_transmittance_lut;
uniform sampler2D u_multi_scattering_lut;

uniform float u_bottom_radius;          // km
uniform float u_top_radius;             // km
uniform vec3  u_rayleigh_scattering;    // /km
uniform float u_rayleigh_density_scale; // /km (negative; e.g. -1/8)
uniform vec3  u_mie_scattering;         // /km
uniform vec3  u_mie_extinction;         // /km
uniform float u_mie_density_scale;      // /km (negative; e.g. -1/1.2)
uniform vec3  u_absorption_extinction;  // /km (ozone)
uniform float u_multi_scattering_factor;  // MS 物理倍率。multi_scattering の値をそのまま渡す (既定 1.0)



// Bruneton 2017 の unit range ↔ テクスチャ座標 の対 (GetTextureCoordFromUnitRange /
// GetUnitRangeFromTextureCoord)。unit range の両端を最外テクセルの「中心」へ写す。
// 素の x をそのまま UV に使うと両端の半テクセルが clamp で飽和し、地平線すれすれ
// (x_mu → 1) の透過率が経路長にして半テクセル ≈ 2 km ぶん過大になる。
// 生成側 (atmosphere_transmittance_lut.frag) の復号と必ず対で使う。
// 他のシェーダーにある同一式の複製は shader_invariant_tests.js が突き合わせる。
vec2 transmittance_lut_uv( vec2 unit_range ) {
    return 0.5 / MAPRAY_TRANSMITTANCE_LUT_SIZE
         + unit_range * ( 1.0 - 1.0 / MAPRAY_TRANSMITTANCE_LUT_SIZE );
}

vec2 transmittance_lut_unit_range( vec2 uv ) {
    return ( uv - 0.5 / MAPRAY_TRANSMITTANCE_LUT_SIZE )
         / ( 1.0 - 1.0 / MAPRAY_TRANSMITTANCE_LUT_SIZE );
}

// オゾン tent 密度: 中心 25 km, 半幅 15 km (論文 Section 4)。
float ozone_density( float h_km ) {
    return clamp( 1.0 - abs( h_km - 25.0 ) / 15.0, 0.0, 1.0 );
}

struct ScatterMedium {
    vec3 scattering;
    vec3 extinction;
    vec3 mie_scattering;
    vec3 rayleigh_scattering;
};

ScatterMedium calc_scatter_medium( float h_km ) {
    float mie_density      = exp( u_mie_density_scale * h_km );
    float rayleigh_density = exp( u_rayleigh_density_scale * h_km );
    float ozone            = ozone_density( h_km );

    ScatterMedium s;
    s.mie_scattering      = mie_density * u_mie_scattering;
    s.rayleigh_scattering = rayleigh_density * u_rayleigh_scattering;
    s.scattering          = s.mie_scattering + s.rayleigh_scattering;
    s.extinction          = mie_density * u_mie_extinction
                          + s.rayleigh_scattering
                          + ozone * u_absorption_extinction;
    return s;
}

// Bruneton 2017 Table 4: (view_height_km, cos_view_zenith) → Transmittance LUT UV → テクスチャ参照。
vec3 sample_transmittance_to_top( float view_height_km, float cos_view_zenith ) {
    float bottom_sq      = u_bottom_radius * u_bottom_radius;
    float top_sq         = u_top_radius    * u_top_radius;
    float horizon_km     = sqrt( max( 0.0, top_sq - bottom_sq ) );                           // H
    float rho_km         = sqrt( max( 0.0, view_height_km * view_height_km - bottom_sq ) );  // ρ
    float discr          = view_height_km * view_height_km * ( cos_view_zenith * cos_view_zenith - 1.0 ) + top_sq;
    float dist_to_top_km = max( 0.0, -view_height_km * cos_view_zenith + sqrt( max( discr, 0.0 ) ) );
    float dist_min_km    = u_top_radius - view_height_km;
    float dist_max_km    = rho_km + horizon_km;
    float lut_u = ( dist_max_km - dist_min_km > 0.0 ) ? ( dist_to_top_km - dist_min_km ) / ( dist_max_km - dist_min_km ) : 0.0;
    float lut_v = ( horizon_km > 0.0 ) ? rho_km / horizon_km : 0.0;
    vec2 uv = transmittance_lut_uv( clamp( vec2( lut_u, lut_v ), 0.0, 1.0 ) );
    return texture( u_transmittance_lut, uv ).rgb;
}

vec3 sample_multi_scattering( float view_height, float cos_sun_zenith ) {
    float u = clamp( cos_sun_zenith * 0.5 + 0.5, 0.0, 1.0 );
    float v = clamp( ( view_height - u_bottom_radius ) / max( u_top_radius - u_bottom_radius, 1e-3 ), 0.0, 1.0 );
    return u_multi_scattering_factor * texture( u_multi_scattering_lut, vec2( u, v ) ).rgb;
}

float ray_sphere_nearest( vec3 origin, vec3 dir, float radius ) {
    float b = dot( dir, origin );
    float c = dot( origin, origin ) - radius * radius;
    float h = b * b - c;
    if ( h < 0.0 ) return -1.0;
    float sq = sqrt( h );
    float t0 = -b - sq;
    float t1 = -b + sq;
    if ( t0 < 0.0 && t1 < 0.0 ) return -1.0;
    if ( t0 < 0.0 ) return t1;
    if ( t1 < 0.0 ) return t0;
    return min( t0, t1 );
}

// dir は単位ベクトル。接線付近でカメラ距離の二乗同士を引かず、球の中心から視線までの距離で判定する。
vec2 ray_sphere_interval( vec3 origin, vec3 dir, float radius ) {
    float impact = length( cross( origin, dir ) );
    if ( impact >= radius ) return vec2( 0.0 );
    float half_chord = sqrt( ( radius - impact ) * ( radius + impact ) );
    float center = -dot( origin, dir );
    return vec2( max( center - half_chord, 0.0 ), center + half_chord );
}

// Rayleigh 位相関数 p_R(θ) = 3/(16π)(1+cos²θ)。
float rayleigh_phase( float cos_t ) {
    return ( 3.0 / ( 16.0 * MAPRAY_PI ) ) * ( 1.0 + cos_t * cos_t );
}

// Cornette-Shanks 位相関数 (Cornette & Shanks 1992 の近似式)。
float cornette_shanks( float cos_t, float g ) {
    float g2 = g * g;
    float k = ( 3.0 / ( 8.0 * MAPRAY_PI ) ) * ( 1.0 - g2 ) / ( 2.0 + g2 );
    float denom = pow( max( 1.0 + g2 - 2.0 * g * cos_t, 1e-3 ), 1.5 );
    return k * ( 1.0 + cos_t * cos_t ) / denom;
}

#endif // ATMOSPHERE_MATH_GLSL_INCLUDED
