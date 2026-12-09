/**
 * テキスト (頂点シェーダ)
 */

in vec4 a_position;     // 頂点位置 (モデル座標系)
in vec2 a_offset;       // 頂点変位 (スクリーン座標系)
in vec2 a_texcoord;     // テクスチャ座標
in vec2 a_maskcoord;    // テクスチャ座標
in float a_edge_dist;   // エッジ距離
in vec3 a_fg_color;     // 前景色
in vec3 a_bg_color;     // 背景色
in vec3 a_border_color; // ボーダー色

uniform mat4 u_obj_to_clip;    // モデル座標系からクリップ座標系への変換
uniform vec2 u_sparam;         // 画面パラメータ: {2/w, 2/h}

out vec2 v_texcoord;       // テクスチャ座標
out vec2 v_maskcoord;      // テクスチャ座標
out float v_edge_dist;     // エッジ距離
out vec3 v_fg_color;       // 前景色
out vec3 v_bg_color;       // 背景色
out vec3 v_border_color;   // ボーダー色

void
main()
{
    gl_Position = u_obj_to_clip * a_position;
    gl_Position.xy += a_offset * u_sparam * gl_Position.w;
    v_texcoord = a_texcoord;
    v_maskcoord = a_maskcoord;
    v_edge_dist = a_edge_dist;
    v_fg_color = a_fg_color;
    v_bg_color = a_bg_color;
    v_border_color = a_border_color;
}
