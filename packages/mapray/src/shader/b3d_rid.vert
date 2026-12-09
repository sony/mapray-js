// pick 専用 ES 3.0。#version は RenderPipeline.composeGlsl が前置。
// パレット index は float 属性 (ANGLE Metal は整数属性で type mismatch)。flat = 最後の頂点。

in vec4  a_position;       // 位置 (ALCS)
in float a_feature_index;  // 三角形の feature パレットインデックス (provoking 頂点に焼込み済み)

uniform mat4 u_obj_to_clip;  // ALCS からクリップ座標系への変換

flat out float v_feature_index;

void
main()
{
    gl_Position = u_obj_to_clip * a_position;
    v_feature_index = a_feature_index;
}
