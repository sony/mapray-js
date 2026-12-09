#version 300 es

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
// ============================================================================

precision mediump float;

// 太陽位置を中心とした放射状ブラー (sun shafts / crepuscular rays)。
// 入力 (u_source_texture) は bloom 抽出済みのテクスチャ。太陽 → 各画素の方向へ
// 減衰させながら加算する。太陽が画面外でも UV 計算は連続なので画面端に streak が残る。

in vec2 v_texcoord;
layout(location = 0) out vec4 o_color;

uniform sampler2D u_source_texture;
uniform vec2  u_sun_screen_pos;   // [0,1] 単位 (画面外も許容)
uniform float u_aspect;           // 画面の横 / 縦
uniform float u_density;          // サンプル間隔の密度 (典型 0.8 - 1.2)
uniform float u_decay;            // サンプル毎の減衰 (0.92 - 0.99)
uniform float u_weight;           // サンプル毎の重み
// 蓄積の増幅率 (1 + weight·Σdecay^i) の逆数。素の蓄積は fp16 FBO を溢れさせるので、
// ここで割って保存し tonemap 側で戻す (線形なので誤差は出ない)。
uniform float u_inv_gain;


// 光源とみなす太陽近傍の半径 (画面の縦を 1 とする単位、smoothstep の内/外)。
// 光線は光源からしか伸びないため、太陽から離れた明部 (水面のスペキュラ反射・
// 明るい建物など) をサンプルから除外する。窓が狭すぎると夕日の大きな円光を
// 切ってしまうため、内 0.12 / 外 0.25 とした。
const float SOURCE_RADIUS_INNER = 0.12;
const float SOURCE_RADIUS_OUTER = 0.25;

float source_mask( vec2 p )
{
    // 距離は画面比を補正してから測る。uv の距離をそのまま使うと、光源とみなす窓が
    // 画面比の分だけ横長の楕円になり (16:9 なら横 1.78 倍)、太陽が横へ外れたときだけ
    // 光芒が残る非対称が出る。横を縦の単位へ揃えて真円にする。
    vec2 d = ( p - u_sun_screen_pos ) * vec2( u_aspect, 1.0 );
    return 1.0 - smoothstep( SOURCE_RADIUS_INNER, SOURCE_RADIUS_OUTER, length( d ) );
}

void
main()
{
    vec2 uv = v_texcoord;
    vec2 dir = uv - u_sun_screen_pos;
    dir *= u_density / float( MAPRAY_SUN_SHAFTS_SAMPLES );

    vec3 base = texture( u_source_texture, uv ).rgb * source_mask( uv );

    // サンプル列の開始位置を IGN でピクセルごとに 1 ステップ分ずらす。
    // 固定間隔の櫛でコンパクトな明部を拾うと離散コピー (fence-post ゴースト) が
    // 並ぶため、位相を無相関化してなめらかなノイズへ分散する。決定的なので
    // 静止画でも安定する。
    float ign = fract( MAPRAY_IGN_COEFFS.z * fract( MAPRAY_IGN_COEFFS.x * gl_FragCoord.x
                                                  + MAPRAY_IGN_COEFFS.y * gl_FragCoord.y ) );
    uv -= dir * ign;

    // 増幅率の逆数は weight に畳んで蓄積の前に掛ける。後段でまとめて割ると、
    // mediump の途中結果が入力の gain 倍まで伸びて fp16 を溢れさせる。
    float weight = u_weight * u_inv_gain;

    float illumination_decay = 1.0;
    vec3  rays = vec3( 0.0 );

    // 太陽方向に向かってサンプリングを進めて累積。
    for ( int i = 0; i < MAPRAY_SUN_SHAFTS_SAMPLES; i++ ) {
        uv -= dir;
        vec3 sample_color = texture( u_source_texture, uv ).rgb * source_mask( uv );
        sample_color *= illumination_decay * weight;
        rays += sample_color;
        illumination_decay *= u_decay;
    }

    // 位相補正: 櫛を t ステップずらすと蓄積合計は decay^(-t) に比例して揺れる
    // (decay が小さいほど顕著で、強いグレア域では格子状の輝度リップルとして
    // 見えてしまう)。decay^t を掛けて一次の位相依存を打ち消す。
    rays *= pow( u_decay, ign );

    o_color = vec4( base * u_inv_gain + rays, 1.0 );
}
