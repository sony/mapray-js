/**
 * 雲 (フラグメントシェーダ)
 *
 * u_ldr_output と mapray_ldr_tonemap は、CloudMaterial が前置する common/ldr_output.glsl にある。
 */

precision mediump float;

out vec4 o_color;

uniform sampler2D u_image;      // contour画像
uniform float u_inv_ldr_exposure;   // 表示輝度で決めた雲色 → シーン単位 (露出は tonemap 側)

in float v_light;
in float v_level;

void
main()
{
    vec4 color = texture( u_image, vec2( v_level, 0.5 ) );
    // 透明テクセル (a=0) では 0 除算で NaN になり、ブレンド結果が GPU 依存で
    // 不定になる (空全体が黒く塗り潰される事例あり)。逆数をガードして NaN を断つ。
    float inv_a = ( color.a > 1e-4 ) ? 1.0 / color.a : 0.0;
    vec3 rgb = color.rgb * inv_a * v_light * u_inv_ldr_exposure;
    if ( u_ldr_output ) {
        rgb = mapray_ldr_tonemap( rgb );
    }
    o_color = vec4( rgb, color.a );
}
