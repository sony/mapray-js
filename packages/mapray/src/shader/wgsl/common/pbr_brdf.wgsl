// PBR の鏡面 BRDF。式は glTF 2.0 付録 B と Khronos glTF-Sample-Renderer の brdf.glsl に基づく。
// MAPRAY_* 定数は ShaderConstants.wgslShaderConstants が供給する。

// GGX (Trowbridge-Reitz) の法線分布 D。χ⁺(N·H) により裏向きの半角ベクトルの寄与は 0 になる。
fn mapray_D_GGX( alpha : f32, NdotH : f32 ) -> f32
{
    let a2    = alpha * alpha;
    let denom = NdotH * NdotH * ( a2 - 1.0 ) + 1.0;
    return select( 0.0, a2 / ( MAPRAY_PI * denom * denom ), NdotH > 0.0 );
}

// 高さの相関を考慮した Smith の可視性項 V = G / (4 N·L N·V) (Heitz 2014)。
fn mapray_V_GGX( alpha : f32, NdotL : f32, NdotV : f32 ) -> f32
{
    let a2  = alpha * alpha;
    let gv  = NdotL * sqrt( NdotV * NdotV * ( 1.0 - a2 ) + a2 );
    let gl  = NdotV * sqrt( NdotL * NdotL * ( 1.0 - a2 ) + a2 );
    let sum = gv + gl;
    return select( 0.0, 0.5 / sum, sum > 0.0 );
}

// Schlick のフレネル近似。
fn mapray_F_schlick( f0 : vec3<f32>, f90 : f32, VdotH : f32 ) -> vec3<f32>
{
    let m  = 1.0 - VdotH;
    let m2 = m * m;
    return f0 + ( vec3<f32>( f90 ) - f0 ) * ( m2 * m2 * m );
}

// split-sum 近似の第 2 項 (A, B) を LUT を使わずに求める (Karis 2014, Physically Based Shading on Mobile)。
fn mapray_env_brdf_approx( NdotV : f32, roughness : f32 ) -> vec2<f32>
{
    let r    = roughness * MAPRAY_ENV_BRDF_APPROX_C0 + MAPRAY_ENV_BRDF_APPROX_C1;
    let a004 = min( r.x * r.x, exp2( MAPRAY_ENV_BRDF_APPROX_NDOTV_EXP * NdotV ) ) * r.x + r.y;
    // すれすれの角度では近似値が A < 0、B > 1 になるため、[0, 1] に収める。
    return clamp( MAPRAY_ENV_BRDF_APPROX_AB_SCALE * a004 + r.zw, vec2<f32>( 0.0 ), vec2<f32>( 1.0 ) );
}
