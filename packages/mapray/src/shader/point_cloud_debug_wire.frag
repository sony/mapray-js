precision highp float;

out vec4 o_color;

uniform vec4 u_color;
uniform float u_display_to_scene;

void main(void) {
    o_color = vec4(u_color.xyz * u_display_to_scene, 1.0);
}
