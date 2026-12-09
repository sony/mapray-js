/**
 * テキスト (フラグメントシェーダ)
 */

precision mediump float;

out vec4 o_color;

in vec2 v_texcoord;       // テキストのテクスチャ座標
in vec4 v_color;          // テキストの色と不透明度

uniform sampler2D u_image;     // テキスト画像
uniform float u_trans_factor;  // 透明度
uniform float u_display_to_scene;


void
main()
{
    float level = texture( u_image, v_texcoord ).w;  // 輝度
    float alpha = v_color.w * level * u_trans_factor;
    o_color = vec4( v_color.xyz * u_display_to_scene, alpha );
}
