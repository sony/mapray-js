// GLSL ES 3.0。`#version` は RenderPipeline.composeGlsl が前置。

in vec4 a_position;  // 位置 (ALCS)
in vec3 a_normal;    // 法線 (ALCS)
in vec2 a_texcoord;  // テクスチャ座標

uniform mat4 u_obj_to_clip;  // ALCS からクリップ座標系への変換
uniform mat4 u_obj_to_view;  // ALCS から視点座標系への変換
uniform mat4 u_obj_to_gocs;  // ALCS から GOCS への変換

out vec3 v_normal;       // 法線 (視点座標系)
out vec3 v_gocs_normal;
out vec2 v_texcoord;     // テクスチャ座標
// GOCS 座標は地球半径オーダー (6.37e6) なので highp 必須。
// fragment 側 default が mediump になっても highp に揃うよう明示する。
out highp vec3 v_gocs_position;
out highp vec3 v_view_position;  // 視点座標 (CSM 影のサンプル位置・ライトグリッド用)


void
main()
{
    gl_Position = u_obj_to_clip * a_position;

    v_texcoord = a_texcoord;

    v_gocs_position = ( u_obj_to_gocs * a_position ).xyz;

    v_view_position = ( u_obj_to_view * a_position ).xyz;

#ifndef B3D_NO_NORMAL
    v_normal      = normalize( vec3( u_obj_to_view * vec4( a_normal, 0.0 ) ) );
    v_gocs_normal = normalize( vec3( u_obj_to_gocs * vec4( a_normal, 0.0 ) ) );
#else
    // 属性の既定値 0 を normalize すると NaN になるので、カメラへ向く面・GOCS では鉛直上向きにする
    v_normal      = vec3( 0.0, 0.0, 1.0 );
    v_gocs_normal = normalize( v_gocs_position );
#endif
}
