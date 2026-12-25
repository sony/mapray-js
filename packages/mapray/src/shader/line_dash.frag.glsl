/**
 * 破線のフラグメントシェーダの共通部分
 *
 * 線のフラグメントシェーダの本文の前に置く。本文の precision より前に入るので、ここで precision を宣言する。
 */

precision highp float;

uniform highp float u_dash_cycle;     // 破線の 1 周期の長さ (画素)
uniform highp vec4  u_dash_ends[DASH_MAX_ELEMENTS / 2];  // 周期の始めから各要素の終わりまでの長さ (画素) を 4 個ずつ詰める
uniform int         u_dash_count;     // 破線の配列の要素数 (偶数)
uniform bool        u_dash_gap_fill;  // 隙間を塗るか
uniform highp vec4  u_dash_gap_color; // 隙間の色と不透明度
uniform highp vec3  u_sparam;         // 画面パラメータ: {2/w, 2/h, h/w}


/**
 * 破線の位相 (画素)
 *
 * ピースに n 個の周期を収め、中心線の点 center で数える。両端が近クリップ面の手前にあれば、t を透視投影で画面上の割合に直す。
 * 片方の端だけが手前にあるときは、手前の端から描く線分の向きに画面上の長さで数える。
 * 位相は近い方の端から数え、終点の側では周期の整数倍だけずらした負の値にする。center が弦の上にあれば終点で 0 になり、丸めで隙間に転ばない。
 *
 * @param s       ピースの始点のクリップ座標
 * @param e       ピースの終点のクリップ座標
 * @param n       ピースに収める周期の数
 * @param t       ピースの始点からの長さの、ピースの長さに対する割合
 * @param center  中心線の点のクリップ座標 {x, y, w}
 * @param dir     描く線分の向き (終点 - 始点) のクリップ座標 {x, y, w}
 */
highp float
dashPhase( highp vec4 s, highp vec4 e, highp float n, highp float t, highp vec3 center, highp vec3 dir )
{
    highp float ds = s.z + s.w;
    highp float de = e.z + e.w;
    highp vec2  c  = center.xy / max( center.z, 1e-30 );
    if ( ds >= 0.0 && de >= 0.0 ) {
        highp float a     = ( 1.0 - t ) * s.w;
        highp float b     = t * e.w;
        highp vec2  chord = ( e.xy / e.w - s.xy / s.w ) / u_sparam.xy;
        highp float len   = length( chord );
        highp vec4  p     = mix( s, e, t );
        highp vec2  shift = ( c - p.xy / p.w ) / u_sparam.xy;
        return n * u_dash_cycle * ( ( a >= b ) ? b : -a ) / ( a + b ) + ( ( len > 0.0 ) ? dot( shift, chord ) / max( len, 1e-30 ) : 0.0 );
    }
    if ( ds >= 0.0 || de >= 0.0 ) {
        // 弦は画面上で描く線と大きく向きが違うことがあるので、描く線分の向きに射影する
        highp vec4  v     = ( ds >= 0.0 ) ? s : e;
        highp vec2  shift = ( c - v.xy / v.w ) / u_sparam.xy;
        highp vec2  d     = ( center.z * dir.xy - dir.z * center.xy ) / u_sparam.xy;
        highp float dlen  = length( d );
        return ( dlen > 0.0 ) ? dot( shift, d ) / max( dlen, 1e-30 ) : ( ( ds >= 0.0 ) ? length( shift ) : -length( shift ) );
    }
    return n * u_dash_cycle * ( ( t <= 0.5 ) ? t : t - 1.0 );
}


/**
 * 位相 q (画素) の位置が破線の隙間か
 */
bool
isDashGapAt( highp float q )
{
    highp float s = mod( q, u_dash_cycle );
    for ( int i = 0; i < 2 * DASH_MAX_ELEMENTS; ++i ) {
        if ( i >= u_dash_count ) {
            break;
        }
        if ( s < u_dash_ends[i / 4][i % 4] ) {
            return i % 2 == 1;
        }
    }
    // mod の丸めで s が周期の長さになったときは次の周期の始め (描く部分)
    return false;
}
