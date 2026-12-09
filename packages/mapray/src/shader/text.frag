/**
 * テキスト (フラグメントシェーダ)
 */

precision mediump float;

out vec4 o_color;

in vec2 v_texcoord;        // テクスチャ座標
uniform sampler2D u_image;      // 画像
uniform float u_trans_factor;   // 透明度
uniform float u_display_to_scene;

void
main()
{
    vec4 color = texture( u_image, v_texcoord );
    o_color = vec4( color.xyz * u_display_to_scene, color.w * u_trans_factor );
}
