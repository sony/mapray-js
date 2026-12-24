// 線の太さ
//
// line_width.glsl の WGSL 実装。矢印か縁取りのある線の頂点シェーダとフラグメントシェーダの両方が読み込む。

// 線の外形を芯の外へ広げる幅 (画素)
fn lineOuterMargin() -> f32
{
    return u_draw.u_outline_width;
}

// 矢じりの斜辺を外へ m だけ広げると、軸から横の縁までの距離は m × この値だけ増える
// 斜辺は軸に対して tan = 1/2 で傾くので、値は 1/cos = √5/2
const ARROW_SIDE_MARGIN_SCALE: f32 = 1.118034;
