/**
 * 太陽 (フラグメントシェーダ)
 */

precision highp float;

centroid in vec4 v_color;   // centroid の理由は sun.vert

// 太陽 disc の HDR 物理輝度。= (E_sun/Ω_sun) × user_intensity。露出は tonemap 側。
// HDR FBO に書かれ PostProcess の bloom + tonemap で飽和白核 + halo になる (Hillaire 2020 互換)。
uniform float u_disc_radiance;

// 大気なしの LDR 直描画で表示色の glow を描くか (sun.vert と共有)。v_color は表示色で、
// u_disc_radiance には Sun.illuminance が入る。
uniform bool u_legacy_glow;

// u_ldr_output と mapray_ldr_tonemap は、SunMaterial が前置する common/ldr_output.glsl にある。
// 出力は HDR 物理輝度のため、LDR でも tonemap を掛けて白クリップを防ぐ。

layout(location = 0) out vec4 o_color;

void
main()
{
    vec4 color = vec4( v_color.rgb * u_disc_radiance, v_color.a );
    if ( u_ldr_output && !u_legacy_glow ) {
        color.rgb = mapray_ldr_tonemap( color.rgb );
    }
    o_color = color;
}
