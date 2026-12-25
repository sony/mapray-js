/**
 * 太さ付き線分のフラグメントシェーダ
 * RID描画に対応
 */

precision mediump float;



#ifdef PATH
uniform highp float u_lower_length; // 距離の下限値 (PathEntityのみ利用)
uniform highp float u_upper_length; // 距離の上限値 (PathEntityのみ利用)

in highp float  v_length;      // 始点からの距離 (PathEntityのみ利用)
#endif // PATH

#ifdef RID
uniform highp vec4 u_rid;           // rid
#else // RID
uniform vec4 u_color;               // 線の基本色と不透明度
uniform float u_display_to_scene;
uniform float u_trans_factor;       // 透明度
#endif // RID

#ifdef DASH
// 破線の uniform と関数は本文の前に置く line_dash.frag.glsl にある

flat in highp vec4  v_dash_start;   // 破線の周期を収めるピースの始点のクリップ座標
flat in highp vec4  v_dash_end;     // 破線の周期を収めるピースの終点のクリップ座標
flat in highp vec4  v_dash_cycles_dir;  // {ピースに収める周期の数, 描く線分の向きのクリップ座標 {x, y, w}}
in highp float v_dash_t;            // ピースの始点からの長さの、ピースの長さに対する割合
in highp vec3  v_dash_center;       // 中心線の点のクリップ座標 {x, y, w}
#endif // DASH


#ifdef LINE_OUTLINE
in highp float v_lat_num;
in highp float v_lat_den;
#endif // LINE_OUTLINE


out vec4 o_color;

void
main()
{
#ifdef PATH
    if ( u_lower_length <= v_length && v_length <= u_upper_length ) {
#endif // PATH

#ifdef LINE_OUTLINE
        // 断面の芯 h と外形 ho の半分の太さと、横の距離 lat (画素)
        highp float h   = u_core_half;
        highp float ho  = u_core_half + lineOuterMargin();
        highp float lat = abs( v_lat_num / v_lat_den );

        vec3  base         = u_color.xyz;
        float base_alpha   = u_color.w;
        bool  gap_unfilled = false;

#ifdef DASH
        if ( isDashGapAt( dashPhase( v_dash_start, v_dash_end, v_dash_cycles_dir.x, v_dash_t, v_dash_center, v_dash_cycles_dir.yzw ) ) ) {
            if ( u_dash_gap_fill ) {
                base       = u_dash_gap_color.xyz;
                base_alpha = u_color.w * u_dash_gap_color.w;
            }
            else {
                gap_unfilled = true;
            }
        }
#endif // DASH

        vec3  c;
        float alpha;
        bool  band;
        if ( !sectionColor( lat, h, ho, true, base, base_alpha, u_color.w, gap_unfilled, c, alpha, band ) ||
             ( u_line_pass == 1 && !band ) || ( u_line_pass == 2 && band ) ) {
            discard;
        }

        o_color = vec4( c * u_display_to_scene, alpha * u_trans_factor );
#else // LINE_OUTLINE
#ifdef RID
        o_color = u_rid;
#else // RID
        o_color = vec4( u_color.xyz * u_display_to_scene, u_color.w * u_trans_factor );
#endif // RID

#ifdef DASH
        if ( isDashGapAt( dashPhase( v_dash_start, v_dash_end, v_dash_cycles_dir.x, v_dash_t, v_dash_center, v_dash_cycles_dir.yzw ) ) ) {
            if ( !u_dash_gap_fill ) {
                discard;
            }
            o_color = vec4( u_dash_gap_color.xyz * u_display_to_scene, u_color.w * u_dash_gap_color.w * u_trans_factor );
        }
#endif // DASH
#endif // LINE_OUTLINE

#ifdef PATH
    }
    else {
        discard;  // フラグメントを破棄
    }
#endif // PATH
}
