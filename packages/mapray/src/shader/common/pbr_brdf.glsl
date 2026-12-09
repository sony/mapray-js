// PBR の鏡面 BRDF の共有部品 (fragment 共有 include)。glTF 2.0 Appendix B と Khronos glTF-Sample-Renderer brdf.glsl の式。
// 数値は ShaderConstants の MAPRAY_ マクロで入る。利用側は precision を先に宣言しておくこと。

// GGX / Trowbridge-Reitz の法線分布 D。χ⁺(N·H) で裏向きの半ベクトルを 0 にする (仕様の式)
float mapray_D_GGX( float alpha, float NdotH )
{
    float a2    = alpha * alpha;
    float denom = NdotH * NdotH * ( a2 - 1.0 ) + 1.0;
    return NdotH > 0.0 ? a2 / ( MAPRAY_PI * denom * denom ) : 0.0;
}

// 高さ相関 Smith の visibility V = G / (4 N·L N·V) (Heitz 2014。仕様の式)
float mapray_V_GGX( float alpha, float NdotL, float NdotV )
{
    float a2  = alpha * alpha;
    float gv  = NdotL * sqrt( NdotV * NdotV * ( 1.0 - a2 ) + a2 );
    float gl  = NdotV * sqrt( NdotL * NdotL * ( 1.0 - a2 ) + a2 );
    float sum = gv + gl;
    return sum > 0.0 ? 0.5 / sum : 0.0;
}

// Schlick の Fresnel (仕様の式)。5 乗は pow (exp2・log2 の 2 回) でなく乗算 3 回で取る
vec3 mapray_F_schlick( vec3 f0, float f90, float VdotH )
{
    float m  = 1.0 - VdotH;
    float m2 = m * m;
    return f0 + ( vec3( f90 ) - f0 ) * ( m2 * m2 * m );
}

// split-sum 第 2 項 (A, B) の解析近似 (Karis 2014 "Physically Based Shading on Mobile")。LUT の代わり
vec2 mapray_env_brdf_approx( float NdotV, float roughness )
{
    vec4  r    = roughness * MAPRAY_ENV_BRDF_APPROX_C0 + MAPRAY_ENV_BRDF_APPROX_C1;
    float a004 = min( r.x * r.x, exp2( MAPRAY_ENV_BRDF_APPROX_NDOTV_EXP * NdotV ) ) * r.x + r.y;
    // 近似は grazing で A < 0・B > 1 へはみ出す (物理の値ではない)
    return clamp( MAPRAY_ENV_BRDF_APPROX_AB_SCALE * a004 + r.zw, 0.0, 1.0 );
}
