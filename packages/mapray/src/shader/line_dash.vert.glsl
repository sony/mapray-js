/**
 * 破線の頂点シェーダの共通部分
 *
 * 線の頂点シェーダの本文の前に置く。
 */


/**
 * ピースの、近クリップ面の手前の部分の画面上の長さに最も近い整数の周期の数 (1 以上)
 *
 * 両端が近クリップ面の後ろにあるピースは弦の長さを測れないので 1 にする。
 *
 * @param s       ピースの始点のクリップ座標
 * @param e       ピースの終点のクリップ座標
 * @param sparam  {2/w, 2/h} (w, h は画面の画素数)
 * @param cycle   破線の 1 周期の長さ (画素)
 */
highp float
dashCycles( highp vec4 s, highp vec4 e, highp vec2 sparam, highp float cycle )
{
    highp float ds = s.z + s.w;
    highp float de = e.z + e.w;
    highp vec4  sc = ( ds < 0.0 ) ? mix( s, e, ds / ( ds - de ) ) : s;
    highp vec4  ec = ( de < 0.0 ) ? mix( e, s, de / ( de - ds ) ) : e;
    highp vec2  chord = ( ec.xy / ec.w - sc.xy / sc.w ) / sparam;
    return ( ds < 0.0 && de < 0.0 ) ? 1.0 : max( 1.0, floor( length( chord ) / cycle + 0.5 ) );
}
