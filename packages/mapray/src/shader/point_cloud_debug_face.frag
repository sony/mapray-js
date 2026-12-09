precision highp float;

out vec4 o_color;

uniform vec4 u_color;
uniform float u_display_to_scene;
in vec4 pos;

void main(void) {
    // gl_FragCoord.x, gl_FragCoord.y
    if (mod(gl_FragCoord.x, 3.0) < 1.0 && mod(gl_FragCoord.y, 3.0) < 1.0) {
        o_color = vec4(u_color.xyz * u_display_to_scene, 1.0);
    }
    else {
        discard;
    }
}
