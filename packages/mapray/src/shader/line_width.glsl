/**
 * 線の太さ
 *
 * 矢印か縁取りのある線の頂点シェーダとフラグメントシェーダの本文の前に置く。
 * 本文の precision より前に入ることがあるので、精度はすべて明示する。
 */

uniform highp float u_core_half;      // 芯 (縁取りを除く線) の太さの半分 (画素)
uniform highp float u_outline_width;  // 片側の縁取りの幅 (画素)


/**
 * 線の外形を芯の外へ広げる幅 (画素)
 */
highp float
lineOuterMargin()
{
    return u_outline_width;
}


// 矢じりの斜辺を外へ m だけ広げると、軸から横の縁までの距離は m × この値だけ増える
// 斜辺は軸に対して tan = 1/2 で傾くので、値は 1/cos = √5/2
const highp float ARROW_SIDE_MARGIN_SCALE = 1.118034;
