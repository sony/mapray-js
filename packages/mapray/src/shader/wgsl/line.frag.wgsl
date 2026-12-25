// 幅のある線分 (フラグメントシェーダ)
//
// line.frag の WGSL 実装。ピッキング時は RID を出力する。

#ifdef DASH
#include "line_dash.wgsl"
#endif // DASH

#ifdef LINE_OUTLINE
#include "line_width.wgsl"
#include "line_outline.wgsl"
#endif // LINE_OUTLINE

@fragment
fn main(
#ifdef PATH
         @location(0) v_length : f32,
#endif // PATH
#ifdef DASH
         @location(1) @interpolate(flat) v_dash_start  : vec4<f32>,
         @location(2) @interpolate(flat) v_dash_end    : vec4<f32>,
         @location(3) @interpolate(flat) v_dash_cycles_dir : vec4<f32>,
         @location(4) v_dash_t_center : vec4<f32>,
#endif // DASH
#ifdef LINE_OUTLINE
         @location(5) v_lat_num : f32,
         @location(6) v_lat_den : f32,
#endif // LINE_OUTLINE
       ) -> @location(0) vec4<f32>
{
#ifdef PATH
    if ( v_length < u_draw.u_lower_length || u_draw.u_upper_length < v_length ) {
        discard;
    }
#endif

#ifdef RID
    return u_draw.u_rid;
#elif defined(LINE_OUTLINE)
    // 断面の芯 h と外形 ho の半分の太さと、横の距離 lat (画素)
    let h   = u_draw.u_core_half;
    let ho  = u_draw.u_core_half + lineOuterMargin();
    let lat = abs( v_lat_num / v_lat_den );

    var base         = u_draw.u_color.xyz;
    var base_alpha   = u_draw.u_color.w;
    var gap_unfilled = false;
#ifdef DASH
    if ( isDashGapAt( dashPhase( v_dash_start, v_dash_end, v_dash_cycles_dir.x, v_dash_t_center.x, v_dash_t_center.yzw, v_dash_cycles_dir.yzw ) ) ) {
        if ( u_draw.u_dash_gap_fill != 0u ) {
            base       = u_draw.u_dash_gap_color.xyz;
            base_alpha = u_draw.u_color.w * u_draw.u_dash_gap_color.w;
        }
        else {
            gap_unfilled = true;
        }
    }
#endif // DASH

    let section = sectionColor( lat, h, ho, true, base, base_alpha, u_draw.u_color.w, gap_unfilled );
    // u_line_pass は 0: 全体を描く、1: 縁取りの帯だけを描く、2: 帯以外だけを描く
    if ( !section.ok || ( u_draw.u_line_pass == 1 && !section.band ) || ( u_draw.u_line_pass == 2 && section.band ) ) {
        discard;
    }
    return vec4<f32>( section.c * u_view.u_display_to_scene, section.alpha * u_draw.u_trans_factor );
#else
#ifdef DASH
    if ( isDashGapAt( dashPhase( v_dash_start, v_dash_end, v_dash_cycles_dir.x, v_dash_t_center.x, v_dash_t_center.yzw, v_dash_cycles_dir.yzw ) ) ) {
        if ( u_draw.u_dash_gap_fill == 0u ) {
            discard;
        }
        return vec4<f32>( u_draw.u_dash_gap_color.xyz * u_view.u_display_to_scene,
                          u_draw.u_color.w * u_draw.u_dash_gap_color.w * u_draw.u_trans_factor );
    }
#endif // DASH
    return vec4<f32>( u_draw.u_color.xyz * u_view.u_display_to_scene, u_draw.u_color.w * u_draw.u_trans_factor );
#endif
}
