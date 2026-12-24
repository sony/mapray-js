// BAKE の線のフラグメントシェーダの矢印の部分
//
// line2_arrow.frag.glsl の WGSL 実装。line2.frag.wgsl が読み込む。

// 縁取りの無い線を矢じりの形で削る
//
// texcoord は {押し出した太さの中の横の位置, 始点からの全長に対する割合} で、どちらも 0〜1。
// 矢じりの外の画素と、矢じりの無い所で本体の太さの外の画素を捨てる。矢じりの中なら true を返す。
fn arrowCut( in : Line2Vertex, texcoord : vec2<f32>, meter_per_pixel : f32 ) -> bool
{
    let start_arrow = ( u_draw.u_start_arrow != 0u );
    let end_arrow   = ( u_draw.u_end_arrow   != 0u );
    let x = texcoord.x * 2.0 - 1.0;
    let y = texcoord.y * 2.0 - 1.0;
    let p = meter_per_pixel * in.width * 4.0 / u_draw.u_all_distance;
    let p_tip = 1.0 - p;

    let arrow_tip = mix( mix( mix( 0.0, -y, f32( start_arrow ) ), y, f32( end_arrow ) ),
                         abs( y ), f32( start_arrow && end_arrow ) );
    if ( arrow_tip > p_tip ) {
        let arrow = ( arrow_tip - p_tip ) / p + abs( x );
        if ( arrow > 1.0 ) {
            discard;
        }
        return true;
    }
    else if ( abs( x ) > 0.5 ) {
        discard;
    }
    return false;
}


// arrowOutlineSection の結果
struct ArrowOutlineSection {
    h       : f32,   // 芯の半分の太さ (画素)
    ho      : f32,   // 外形の半分の太さ (画素)
    in_head : bool,  // 矢じりの外形の範囲 (根元の後ろを含む) か
};


// 縁取りのある線の矢じりの芯と外形の半分の太さ
//
// progress は始点からの全長に対する割合。矢じりの中では芯と外形を矢じりの形に細め、矢じりの根元の後ろでは
// 外形を矢じりの外形まで広げる。
fn arrowOutlineSection( in : Line2Vertex, progress : f32, meter_per_pixel : f32 ) -> ArrowOutlineSection
{
    var r : ArrowOutlineSection;
    // in.width は倍にした太さなので、本体の芯はその半分
    r.h  = 0.5 * in.width;
    r.ho = r.h + lineOuterMargin();

    let start_arrow = ( u_draw.u_start_arrow != 0u );
    let end_arrow   = ( u_draw.u_end_arrow   != 0u );
    let y = progress * 2.0 - 1.0;
    let p = meter_per_pixel * in.width * 4.0 / u_draw.u_all_distance;
    let p_tip = 1.0 - p;
    let arrow_tip = mix( mix( mix( 0.0, -y, f32( start_arrow ) ), y, f32( end_arrow ) ),
                         abs( y ), f32( start_arrow && end_arrow ) );
    // 先端から線に沿った長さ (画素)。矢じりの長さは 2 * in.width
    let e = 2.0 * in.width * ( 1.0 - arrow_tip ) / p;
    if ( arrow_tip > p_tip ) {
        // arrowCut() の矢じりの判定 ( arrow_tip - p_tip ) / p + abs(x) <= 1.0 と同じ芯の範囲
        r.h  = in.width * ( 1.0 - ( arrow_tip - p_tip ) / p );
        r.ho = r.h + lineOuterMargin() * ARROW_SIDE_MARGIN_SCALE;
    }
    else if ( e < 2.0 * in.width + lineOuterMargin() ) {
        // 矢じりの根元の後ろも矢じりの外形で囲む
        r.ho = in.width + lineOuterMargin();
    }
    r.in_head = e < 2.0 * in.width + lineOuterMargin();
    return r;
}
