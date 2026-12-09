/**
 * 月 (フラグメントシェーダ)
 *
 * v_color は大気透過率を掛けた HDR 物理輝度。HDR パイプラインではこの値がそのまま
 * HDR FBO へ加算合成され、PostProcess の tonemap が最終変換を行う。
 * u_ldr_output と mapray_ldr_tonemap は、MoonMaterial が前置する common/ldr_output.glsl にある。
 * マスクモード (MASK_MOON) は色を出力しないため LDR 変換を適用しない。
 */

precision highp float;

out vec4 o_color;

#ifndef MASK_MOON
uniform sampler2D u_image;      // 月面テクスチャ (アルベド模様)

in vec4 v_color;
in vec2 v_texcoord;        // テクスチャ座標
#endif

void
main()
{
#ifdef MASK_MOON
    o_color = vec4( 0.0, 0.0, 0.0, 1.0 );
#else
    vec4 color = v_color * texture( u_image, v_texcoord );
    if ( u_ldr_output ) {
        color.rgb = mapray_ldr_tonemap( color.rgb );
    }
    o_color = color;
#endif
}
