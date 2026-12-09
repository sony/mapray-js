#version 300 es

precision mediump float;

uniform lowp vec3 u_color;
uniform mediump float u_display_to_scene;

out vec4 frag_color;


void
main()
{
    frag_color = vec4( u_color * u_display_to_scene, 1.0 );
}
