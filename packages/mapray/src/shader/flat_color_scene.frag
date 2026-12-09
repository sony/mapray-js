/**
 * フラットシェーダ (フラグメントシェーダ)
 */

precision mediump float;

out vec4 o_color;

uniform vec4 u_color;           // 色
uniform float u_opacity;        // 不透明度
uniform float u_display_to_scene;

void main()
{
    o_color = vec4( u_color.xyz * u_display_to_scene, u_opacity );
}
