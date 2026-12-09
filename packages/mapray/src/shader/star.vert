/**
 * 恒星 (頂点シェーダ)
 */

uniform mat4  u_gocs_to_clip;
uniform mat4  u_longitude_matrix;
uniform float u_scale;
uniform float u_inv_ldr_exposure;   // 表示輝度で決めた星色 → シーン単位 (= 1 / 露出。tonemap で元の表示輝度に戻る)


in vec3  a_position;
in vec3  a_color;
in float a_rank;

out vec3  v_color;


void
main()
{
    vec3 star_position = a_position * MAPRAY_PARSEC_M;

    gl_Position = u_gocs_to_clip * u_longitude_matrix * vec4( star_position, 1.0 );

    gl_PointSize = clamp ( a_rank * u_scale, 2.0, 100.0 );

    v_color = a_color * u_inv_ldr_exposure;
}
