// BAKE の線の頂点シェーダの矢印の部分
//
// line2_arrow.vert.glsl の WGSL 実装。line2.vert.wgsl が読み込む。

// 矢じりを収めるように、押し出す半分の太さ width と押し出す量 offset を倍にする
fn arrowWiden( width : ptr<function, f32>, offset : ptr<function, vec3<f32>> )
{
    *width  *= 2.0;
    *offset *= 2.0;
}


// 倍にした太さ width の矢印線の外形の半分の太さ (画素)
//
// 矢じりの斜辺 (傾き 1/2) から垂直に lineOuterMargin() だけ離れた外形まで覆う。
fn arrowOuterExtent( width : f32 ) -> f32
{
    return width + lineOuterMargin() * ARROW_SIDE_MARGIN_SCALE;
}
