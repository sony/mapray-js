/**
 * SymbolLayer の通常アイコン (フラグメントシェーダ)
 */

precision mediump float;

out vec4 o_color;

in vec2 v_texcoord;     // アイコン画像上での位置

uniform sampler2D u_image;   // アイコン画像

uniform float u_opacity;     // アイコン全体の不透明度
uniform float u_display_to_scene;


void main()
{
    vec4 color = texture( u_image, v_texcoord );

    // 混合は C = Cs + (1 - As) Cd を前提
    o_color = vec4( color.rgb * color.a * u_display_to_scene, color.a ) * u_opacity;
}
