// ============================================================================
// Copyright (c) 2007 NVIDIA Corporation. All rights reserved.
//
// Originates from GPU Gems 3, Chapter 13 "Volumetric Light Scattering as a
// Post-Process" by Kenny Mitchell.
//
// The source code provided is freely distributable, so long as the NVIDIA
// header remains unaltered and user modifications are detailed.
//
// Modified by Mapray:
// - Ported to GLSL ES / WebGL.
// - Variable renaming to snake_case.
// - Per-pixel IGN jitter of the sample comb (removes fence-post ghosting).
// - Radial source mask around the sun position (excludes bright non-sun
//   sources such as specular reflections on water).
// - Ported to WGSL.
// ============================================================================


// 光源とみなす太陽近傍の半径 (画面の縦を 1 とする単位)
const SOURCE_RADIUS_INNER = 0.12;
const SOURCE_RADIUS_OUTER = 0.25;


// `u_sun_screen_pos` は 左下原点の UV 座標 (`Viewer` が `( ndc.y + 1 ) * 0.5` で作る)。
// 頂点ステージが v を反転して上原点で渡すので、サンプリングする前に同じ向きへ揃える
fn sun_uv() -> vec2<f32>
{
    return vec2<f32>( u_post.u_sun_screen_pos.x, 1.0 - u_post.u_sun_screen_pos.y );
}


fn source_mask( p : vec2<f32> ) -> f32
{
    // 距離は画面比を補正してから測る (窓を真円にする)
    let d = ( p - sun_uv() ) * vec2<f32>( u_post.u_aspect, 1.0 );
    return 1.0 - smoothstep( SOURCE_RADIUS_INNER, SOURCE_RADIUS_OUTER, length( d ) );
}


@fragment
fn main( @builtin(position) frag_coord : vec4<f32>,
         @location(0) v_texcoord : vec2<f32> ) -> @location(0) vec4<f32>
{
    var uv = v_texcoord;
    var dir = uv - sun_uv();
    dir *= u_post.u_density / f32( MAPRAY_SUN_SHAFTS_SAMPLES );

    let base = textureSampleLevel( u_source_texture, u_source_texture_sampler, uv, 0.0 ).rgb
             * source_mask( uv );

    // サンプル列の開始位置を IGN でピクセルごとに 1 ステップ分ずらす
    let ign = fract( MAPRAY_IGN_COEFFS.z * fract( MAPRAY_IGN_COEFFS.x * frag_coord.x
                                                + MAPRAY_IGN_COEFFS.y * frag_coord.y ) );
    uv -= dir * ign;

    var illumination_decay = 1.0;
    var rays = vec3<f32>( 0.0 );

    // 増幅率の逆数は weight に畳んで蓄積の前に掛ける (後段でまとめて割ると fp16 を溢れる)
    let weight = u_post.u_weight * u_post.u_inv_gain;
    // 太陽方向に向かってサンプリングを進めて累積
    for ( var i : i32 = 0; i < MAPRAY_SUN_SHAFTS_SAMPLES; i = i + 1 ) {
        uv -= dir;
        var sample_color = textureSampleLevel( u_source_texture, u_source_texture_sampler, uv, 0.0 ).rgb
                         * source_mask( uv );
        sample_color *= illumination_decay * weight;
        rays += sample_color;
        illumination_decay *= u_post.u_decay;
    }

    // 位相補正: 櫛を t ステップずらすと蓄積合計が decay^(-t) に比例して揺れる
    rays *= pow( u_post.u_decay, ign );

    return vec4<f32>( base * u_post.u_inv_gain + rays, 1.0 );
}
