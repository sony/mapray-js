/**
 * 天の川 (頂点シェーダ)
 */

uniform mat4  u_longitude_matrix;
uniform float u_intensity;

in vec3 a_position;
in vec2 a_texcoord;     // テクスチャ座標

out vec2 v_texcoord;       // テクスチャ座標
out vec4 v_intensity;


void
main()
{
    vec3 position = a_position * MAPRAY_PARSEC_M;

    gl_Position = u_longitude_matrix * vec4( position, 1.0 );

    v_texcoord = a_texcoord;

    v_intensity = vec4 ( vec3 ( u_intensity ), 1.0 );
}
