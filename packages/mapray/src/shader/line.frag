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

out vec4 o_color;

void
main()
{
#ifdef PATH
    if ( u_lower_length <= v_length && v_length <= u_upper_length ) {
#endif // PATH

#ifdef RID
        o_color = u_rid;
#else // RID
        o_color = vec4( u_color.xyz * u_display_to_scene, u_color.w * u_trans_factor );
#endif // RID

#ifdef PATH
    }
    else {
        discard;  // フラグメントを破棄
    }
#endif // PATH
}
