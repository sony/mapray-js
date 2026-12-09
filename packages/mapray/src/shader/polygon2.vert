/**
 * 多角形の頂点シェーダ
 */

in vec4 a_position;   // 位置 (モデル座標系)
in vec3 a_normal;     // 法線 (モデル座標系)
in vec2 a_uv;
in float a_top_or_bottom;

uniform mat4 u_obj_to_clip;  // モデル座標系からクリップ座標系への変換
uniform mat4 u_obj_to_view;  // モデル座標系から視点座標系への変換
uniform bool u_lighting;     // 照光の有無
uniform vec3 u_light_dir;    // ライト逆方向 (視点座標系) と強さ

uniform mat4 u_obj_to_gocs;
uniform mat4 u_gocs_to_view;
uniform mat4 u_view_to_clip;
uniform float u_pixel_step;

uniform bool u_clamp_mode;

out vec3 v_lit_diffuse;  // 拡散光ライト


void
main()
{
    vec4 view_pos = u_obj_to_view * a_position;


    if ( u_clamp_mode ) {
        vec4 gocs_extrude_dir = vec4 ( -normalize( vec4( u_obj_to_gocs * a_position ).xyz ), 0.0 );
        vec4 extrude_dir = mix(vec4(0.0), u_gocs_to_view * gocs_extrude_dir, a_top_or_bottom );
        float meter_per_pixel = u_pixel_step * abs( view_pos.z );
        view_pos.xyz += meter_per_pixel * extrude_dir.xyz;
    }
    gl_Position = u_view_to_clip * view_pos;

    if ( u_lighting ) {
        // 法線 (視点座標系)
        vec3 normal = normalize( vec3( u_obj_to_view * vec4( a_normal, 0.0 ) ) );

        // 拡散光の強さ
        v_lit_diffuse = vec3( dot( normal, u_light_dir ) );
    }
    else {
        // 照光なしのときは 1 に固定
        v_lit_diffuse = vec3( 1 );
    }
}
