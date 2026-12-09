#version 300 es
/**
 * Flakeの緯度経度高度によるBBOX(フラグメントシェーダ)
 */


precision highp float;

out vec4 o_color;

uniform float u_display_to_scene;

void main(void) {
    o_color = vec4( vec3( u_display_to_scene ), 1.0 );
}
