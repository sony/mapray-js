/**
 * 星座 (頂点シェーダ)
 */

uniform mat4  u_longitude_matrix;
uniform vec3  u_line_color;

in vec3  a_position;

out vec3  v_color;


void
main()
{
    vec3 position = a_position * MAPRAY_PARSEC_M;

    gl_Position = u_longitude_matrix * vec4( position, 1.0 );

    v_color = u_line_color;
}
