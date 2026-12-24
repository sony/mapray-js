/**
 * 線の縁取り
 *
 * LINE_OUTLINE の線のフラグメントシェーダ (line.frag, line2.frag) の前、line_width.glsl の後に置く。
 */

precision mediump float;

uniform vec3  u_outline_color;  // 縁取りの色
uniform int   u_line_pass;      // 0: 全体を描く、1: 縁取りの帯だけを描く、2: 帯以外だけを描く


/**
 * 線の断面の色
 *
 * lat                横の距離 (画素)
 * h                  芯 (縁取りを除く線) の半分の太さ (画素)
 * ho                 縁取りの外形の半分の太さ (画素)
 * outer_is_geometry  ho が押し出した図形の縁か。縁の画素は MSAA で覆い方が決まるので ho で切らない
 * base, base_alpha   芯の色と不透明度 (破線の隙間の色を含む)
 * line_alpha         線の不透明度 (縁取りに使う)
 * gap_unfilled       塗らない破線の隙間か
 * band               縁取りの色で塗るか
 *
 * false を返したときは描かない。
 */
bool
sectionColor( highp float lat, highp float h, highp float ho, bool outer_is_geometry,
              vec3 base, float base_alpha, float line_alpha, bool gap_unfilled,
              out vec3 c, out float alpha, out bool band )
{
    c     = base;
    alpha = 0.0;
    band  = false;

    if ( !outer_is_geometry && lat > ho ) {
        return false;
    }

    band = u_outline_width > 0.0 && ( lat > h || gap_unfilled );

    if ( band ) {
        c     = u_outline_color;
        alpha = line_alpha;
        return true;
    }

    if ( gap_unfilled ) {
        return false;
    }

    alpha = base_alpha;
    return true;
}
