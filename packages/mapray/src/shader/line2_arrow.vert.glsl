/**
 * BAKE の線の頂点シェーダの矢印の部分
 *
 * BAKE の線の頂点シェーダ (line2.vert) の本文の後に置く。本文は呼ぶ関数を前方宣言する。
 */

/**
 * 矢じりを収めるように、押し出す半分の太さ width と押し出す量 offset を倍にする
 */
void
arrowWiden( inout highp float width, inout highp vec3 offset )
{
    width  *= 2.0;
    offset *= 2.0;
}


/**
 * 倍にした太さ width の矢印線の外形の半分の太さ (画素)
 *
 * 矢じりの斜辺 (傾き 1/2) から垂直に lineOuterMargin() だけ離れた外形まで覆う。
 */
highp float
arrowOuterExtent( highp float width )
{
    return width + lineOuterMargin() * ARROW_SIDE_MARGIN_SCALE;
}
