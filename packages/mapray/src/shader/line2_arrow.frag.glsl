/**
 * BAKE の線のフラグメントシェーダの矢印の部分
 *
 * BAKE の線のフラグメントシェーダ (line2.frag) の本文の後に置く。本文の宣言と precision を使い、本文は呼ぶ関数を前方宣言する。
 * 矢じりは線の全長に対する比で決め、太さを倍にして押し出したボリュームの中に描く。
 */

uniform float u_all_distance;
uniform bool u_start_arrow;
uniform bool u_end_arrow;


/**
 * 縁取りの無い線を矢じりの形で削る
 *
 * texcoord は {押し出した太さの中の横の位置, 始点からの全長に対する割合} で、どちらも 0〜1。
 * 矢じりの外の画素と、矢じりの無い所で本体の太さの外の画素を捨てる。矢じりの中なら true を返す。
 */
bool
arrowCut( vec2 texcoord, float meter_per_pixel )
{
        float x = texcoord.x * 2.0 - 1.0;
        float y = texcoord.y * 2.0 - 1.0;
        float p = meter_per_pixel * v_width * 4.0 / u_all_distance;
        float p_tip = 1.0 - p;

        float arrow_tip = mix ( mix( mix( 0.0, -y, float( u_start_arrow ) ), y, float( u_end_arrow ) ), abs(y), float( u_start_arrow && u_end_arrow ) );
        if ( arrow_tip > p_tip ) {
                float arrow = ( arrow_tip - p_tip ) / p + abs(x);
                if ( arrow > 1.0 ) {
                        discard;
                }
                return true;
        } else if ( abs(x) > 0.5 ) {
                discard;
        }
        return false;
}


/**
 * 縁取りのある線の矢じりの芯 h と外形 ho の半分の太さ (画素)
 *
 * progress は始点からの全長に対する割合。矢じりの中では芯と外形を矢じりの形に細め、矢じりの根元の後ろでは
 * 外形を矢じりの外形まで広げる。矢じりの外形の範囲 (根元の後ろを含む) なら true を返す。
 */
bool
arrowOutlineSection( highp float progress, highp float meter_per_pixel, out highp float h, out highp float ho )
{
        // v_width は倍にした太さなので、本体の芯はその半分
        h  = 0.5 * v_width;
        ho = h + lineOuterMargin();

        highp float y = progress * 2.0 - 1.0;
        highp float p = meter_per_pixel * v_width * 4.0 / u_all_distance;
        highp float p_tip = 1.0 - p;
        highp float arrow_tip = mix ( mix( mix( 0.0, -y, float( u_start_arrow ) ), y, float( u_end_arrow ) ), abs(y), float( u_start_arrow && u_end_arrow ) );
        // 先端から線に沿った長さ (画素)。矢じりの長さは 2 * v_width
        highp float e = 2.0 * v_width * ( 1.0 - arrow_tip ) / p;
        if ( arrow_tip > p_tip ) {
                // arrowCut() の矢じりの判定 ( arrow_tip - p_tip ) / p + abs(x) <= 1.0 と同じ芯の範囲
                h  = v_width * ( 1.0 - ( arrow_tip - p_tip ) / p );
                ho = h + lineOuterMargin() * ARROW_SIDE_MARGIN_SCALE;
        }
        else if ( e < 2.0 * v_width + lineOuterMargin() ) {
                // 矢じりの根元の後ろも矢じりの外形で囲む
                ho = v_width + lineOuterMargin();
        }
        return e < 2.0 * v_width + lineOuterMargin();
}
