/**
 * フラットシェーダ (頂点シェーダ)
 */

in vec4 a_position;      // 頂点位置 (モデル座標系)
uniform mat4 u_obj_to_view;     // モデル座標系からビュー座標系への変換
uniform mat4 u_view_to_clip;    // ビュー座標系からクリップ座標系への変換

void
main()
{
    // ビュー座標変換
    vec4 view_pos = u_obj_to_view * a_position;
    // クリップ座標変換
    gl_Position = u_view_to_clip * view_pos;
}
