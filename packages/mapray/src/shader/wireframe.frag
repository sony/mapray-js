#version 300 es
precision mediump float;

out vec4 o_color;

uniform bool u_inner_grid_visibility;
uniform vec3 u_color;
uniform float u_display_to_scene;
in vec2 v_uv;

void main()
{
    if (v_uv.x < 0.005 || v_uv.y < 0.005 || v_uv.x > 0.995 || v_uv.y > 0.995) {
        o_color = vec4( vec3( 1, 1, 0 ) * u_display_to_scene, 1 );
    }
    else {
        if ( !u_inner_grid_visibility ) {
            discard;
        }
        o_color = vec4( u_color * u_display_to_scene, 1 );
    }
}
