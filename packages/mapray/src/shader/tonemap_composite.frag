#version 300 es
precision highp float;

// Final tonemap composite — HDR compression + output gamma.
//
// 曲線は common/tonemap_curve.glsl の mapray_tonemap_curve (u_tonemap_mode は TonemapMode.ts の tonemapModeCode):
//   0: Hillaire 1-exp  pow(1.0 - exp(-rgb * exposure / white_point), 1.0/2.2)
//   1 (既定): ACES filmic (Stephen Hill fit)。深い中間調 + ハイライトの緩やかな白飛びと暖色化
//   2: Khronos PBR Neutral。表示域の色をほぼ変えない
//
// この pass が唯一の最終 tonemap + 出力ガンマ。

in vec2 v_texcoord;
layout(location = 0) out vec4 o_color;

uniform sampler2D u_hdr_texture;
uniform sampler2D u_bloom_texture;
uniform sampler2D u_shafts_texture;   // sun shafts (radial-blurred bloom)
uniform float u_bloom_intensity;
uniform float u_shafts_intensity;     // 0 で shafts 無効
uniform float u_exposure;
// 自動露出 (opt-in)。u_adapted_lum は 1×1 の適応済み平均対数輝度。
// u_ae_params: x = key×2^bias, y = 倍率下限, z = 倍率上限
uniform float u_auto_exposure;
uniform sampler2D u_adapted_lum;
uniform vec3 u_ae_params;

void
main()
{
    // ±inf のまま ACES の有理式に入ると NaN になる。下限は 0 にしない (表示色から戻した
    // 地図の色は ACES の逆写像で負の成分を持つ。common/ldr_output.glsl)。
    vec3 hdr    = clamp( texture( u_hdr_texture,    v_texcoord ).rgb, vec3( -MAPRAY_FP16_MAX ), vec3( MAPRAY_FP16_MAX ) );
    vec3 bloom  = clamp( texture( u_bloom_texture,  v_texcoord ).rgb, vec3( -MAPRAY_FP16_MAX ), vec3( MAPRAY_FP16_MAX ) );
    vec3 shafts = clamp( texture( u_shafts_texture, v_texcoord ).rgb, vec3( -MAPRAY_FP16_MAX ), vec3( MAPRAY_FP16_MAX ) );

    float ae_mult = 1.0;
    if ( u_auto_exposure > 0.5 ) {
        float avg_lum = exp( texture( u_adapted_lum, vec2( 0.5 ) ).r );
        ae_mult = clamp( u_ae_params.x / max( avg_lum, 1e-4 ), u_ae_params.y, u_ae_params.z );
    }

    vec3 combined = ( hdr
                    + bloom  * u_bloom_intensity
                    + shafts * u_shafts_intensity ) * ( u_exposure * ae_mult );

    // 曲線とガンマは LDR 直描画と共有 (common/tonemap_curve.glsl。TonemapPipeline が前に連結する)。
    vec3 ldr = mapray_tonemap_curve( combined );

    // 8bit 出力の量子化バンディング対策: ±0.5 LSB (1/255) の Bayer 4x4 順序ディザを加算する。
    // 振幅が 1/255 なのでノイズとして知覚されず、順序ディザなのでフレーム間で安定する。
    const float bayer4x4[16] = float[16](
         0.0,  8.0,  2.0, 10.0,
        12.0,  4.0, 14.0,  6.0,
         3.0, 11.0,  1.0,  9.0,
        15.0,  7.0, 13.0,  5.0 );
    ivec2 dp = ivec2( gl_FragCoord.xy ) & 3;
    float bayer = ( bayer4x4[ dp.y * 4 + dp.x ] + 0.5 ) / 16.0 - 0.5;  // -0.5..0.5
    ldr += bayer * ( 1.0 / 255.0 );

    o_color = vec4( ldr, 1.0 );
}
