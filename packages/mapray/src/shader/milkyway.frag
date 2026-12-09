/**
 * 天の川 (フラグメントシェーダ)
 *
 * u_ldr_output と mapray_ldr_tonemap は、MilkyWayMaterial が前置する common/ldr_output.glsl にある。
 */

precision mediump float;

out vec4 o_color;

uniform sampler2D u_image;      // 画像

in vec2 v_texcoord;        // テクスチャ座標
in vec4 v_intensity;

void
main()
{
    vec4 color = texture( u_image, v_texcoord ) * v_intensity;
    if ( u_ldr_output ) {
        color.rgb = mapray_ldr_tonemap( color.rgb );
    }
    o_color = color;
}
