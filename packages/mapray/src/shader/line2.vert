/**
 * 太さ付き線分の頂点シェーダ
 */

in vec4 a_position;      // 頂点位置 (モデル座標系)

in vec3 a_start_center; //底面の始点側の辺の中央の値
in vec3 a_end_center; //底面の終点側の辺の中央の値

in vec3 a_start_normal; //始点の面方向
in vec3 a_end_normal; //終点の面方向
in vec3 a_right_normal; //線の右方向

in vec2 a_progress; //線の進行度
in float a_line_side; //線の右側か左側か(右: 1.0, 左: -1.0)
in vec2 a_length; //pathEntity用

out vec4 v_start_normal;
out vec4 v_end_normal;
out vec4 v_right_normal;

out vec4 v_start_aligne_normal;
out vec4 v_end_aligne_normal;

out vec2 v_progress;

out highp float v_width;
out highp float v_pixel_step;


out vec2 v_length;      // 始点からの距離 (PathEntityのみ利用)

uniform mat4 u_obj_to_clip;     // モデル座標系からクリップ座標系への変換

#ifdef DASH
in vec3 a_dash_start;   // 破線の周期を収めるピースの始点 (モデル座標系)
in vec3 a_dash_end;     // 破線の周期を収めるピースの終点 (モデル座標系)
in vec2 a_dash_range;   // プリズムの始端と終端の、ピースの始点からの長さのピースの長さに対する割合

uniform vec3 u_sparam;             // 画面パラメータ: {2/w, 2/h, h/w}
uniform highp float u_dash_cycle;  // 破線の 1 周期の長さ (画素)

// プリズムの頂点はすべて同じ破線の頂点属性を持つので、補間しない値もプリズムの中で揃う
flat out highp vec4 v_dash_start;  // ピースの始点のクリップ座標
flat out highp vec4 v_dash_end;    // ピースの終点のクリップ座標
flat out highp vec3 v_dash_param;  // {ピースに収める周期の数, a_dash_range}
flat out highp vec3 v_dash_center_start;  // 中心線の始点と終点の視点座標
flat out highp vec3 v_dash_center_end;
#endif // DASH

uniform mat4 u_obj_to_view;
uniform mat4 u_gocs_to_view;
uniform mat4 u_view_to_clip;

uniform float u_pixel_step;
uniform vec2 u_thickness;  // 芯 (縁取りを除く線) の太さの半分: {u, v}

#ifdef LINE_OUTLINE
out highp float v_extent;  // 縁取りの外形の半分の太さ (画素)
#endif // LINE_OUTLINE

#ifdef ARROW
void arrowWiden( inout highp float width, inout highp vec3 offset );
highp float arrowOuterExtent( highp float width );
#endif // ARROW

float getPlaneDistance( vec4 plane_normal, vec3 position ) {
    return dot( plane_normal.xyz, position ) + plane_normal.w;
}


void
main()
{

    vec4 positionVC = u_obj_to_view * a_position;

    vec4 start_centerVC = u_obj_to_view * vec4( a_start_center, 1.0 );
    vec4 end_centerVC = u_obj_to_view * vec4( a_end_center, 1.0 );

    vec4 start_normalVC = u_gocs_to_view * vec4( a_start_normal, 0.0);
    vec4 end_normalVC = u_gocs_to_view * vec4( a_end_normal, 0.0);
    vec4 right_normalVC = u_gocs_to_view * vec4( a_right_normal, 0.0);

    v_start_normal.xyz = start_normalVC.xyz;
    v_end_normal.xyz = end_normalVC.xyz;
    v_right_normal.xyz = right_normalVC.xyz;

    v_start_normal.w = -dot( start_normalVC.xyz, start_centerVC.xyz );
    v_end_normal.w = -dot( end_normalVC.xyz, end_centerVC.xyz );
    v_right_normal.w = -dot( right_normalVC.xyz, start_centerVC.xyz );

    v_start_aligne_normal.xyz = normalize( cross( cross( v_right_normal.xyz, v_start_normal.xyz ), v_right_normal.xyz ) );
    v_end_aligne_normal.xyz = normalize( cross( cross( v_right_normal.xyz, v_end_normal.xyz ),  v_right_normal.xyz ) );
    v_start_aligne_normal.w = -dot( v_start_aligne_normal.xyz, start_centerVC.xyz );
    v_end_aligne_normal.w = -dot( v_end_aligne_normal.xyz, end_centerVC.xyz );

    float start_distance = getPlaneDistance( v_start_normal, positionVC.xyz );
    float end_distance = getPlaneDistance( v_end_normal, positionVC.xyz );

    vec3 n_dir = normalize( end_centerVC.xyz - start_centerVC.xyz );
    vec3 correct = start_distance < end_distance ? -n_dir : n_dir;
    positionVC.xyz += correct * abs( positionVC.z ) * u_pixel_step;

    vec3 face_normal = start_distance < end_distance ? v_start_normal.xyz : -v_end_normal.xyz;
    vec3 width_dir = normalize( cross( face_normal, cross( v_right_normal.xyz, face_normal.xyz ) ) );

    v_width = u_thickness[1];
    float z = -positionVC.z > 0.0 ? -positionVC.z : 0.0;
    float meter_width = abs( positionVC.z ) * u_pixel_step * v_width / dot( width_dir, v_right_normal.xyz );
    vec3 offset =  normalize( width_dir ) * meter_width * a_line_side;

#ifdef ARROW
    arrowWiden( v_width, offset );
#endif // ARROW
#ifdef LINE_OUTLINE
#ifdef ARROW
    v_extent = arrowOuterExtent( v_width );
#else // ARROW
    v_extent = v_width + lineOuterMargin();
#endif // ARROW
    offset *= v_extent / v_width;
#endif // LINE_OUTLINE
    positionVC.xyz += offset;

    vec4 plane = start_distance < end_distance ? v_end_normal : v_start_normal;
    float dist = getPlaneDistance( plane, positionVC.xyz );
    if ( dist < 0.0 ) {
        positionVC.xyz += plane.xyz * -dist;
    }

    gl_Position = u_view_to_clip * positionVC;

    v_progress = a_progress;
    v_pixel_step = u_pixel_step;
    v_length = a_length;

#ifdef DASH
    v_dash_start = u_obj_to_clip * vec4( a_dash_start, 1.0 );
    v_dash_end   = u_obj_to_clip * vec4( a_dash_end, 1.0 );
    v_dash_param = vec3( dashCycles( v_dash_start, v_dash_end, u_sparam.xy, u_dash_cycle ), a_dash_range );
    v_dash_center_start = start_centerVC.xyz;
    v_dash_center_end   = end_centerVC.xyz;
#endif // DASH

}
