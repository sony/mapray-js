// 破線の共通部分
//
// line_dash.vert.glsl と line_dash.frag.glsl の WGSL 実装。線の頂点シェーダとフラグメントシェーダの両方が読み込む。

// ピースの、近クリップ面の手前の部分の画面上の長さに最も近い整数の周期の数 (1 以上)
//
// s, e はピースの始点と終点のクリップ座標。両端が近クリップ面の後ろにあるピースは弦の長さを測れないので 1 にする。
fn dashCycles( s : vec4<f32>, e : vec4<f32> ) -> f32
{
    let ds = s.z + s.w;
    let de = e.z + e.w;
    let sc = select( s, mix( s, e, ds / ( ds - de ) ), ds < 0.0 );
    let ec = select( e, mix( e, s, de / ( de - ds ) ), de < 0.0 );
    let chord = ( ec.xy / ec.w - sc.xy / sc.w ) / u_draw.u_sparam.xy;
    return select( max( 1.0, floor( length( chord ) / u_draw.u_dash_cycle + 0.5 ) ), 1.0, ds < 0.0 && de < 0.0 );
}

// 破線の位相 (画素)
//
// ピースに n 個の周期を収め、中心線の点 center で数える。両端が近クリップ面の手前にあれば、t を透視投影で画面上の割合に直す。
// 片方の端だけが手前にあるときは、手前の端から描く線分の向きに画面上の長さで数える。
// 位相は近い方の端から数え、終点の側では周期の整数倍だけずらした負の値にする。center が弦の上にあれば終点で 0 になり、丸めで隙間に転ばない。
// s・e はピースの始点・終点、t は始点からの長さの割合、center・dir は中心線の点と描く線分の向き (終点 - 始点) のクリップ座標 {x, y, w}。
fn dashPhase( s : vec4<f32>, e : vec4<f32>, n : f32, t : f32, center : vec3<f32>, dir : vec3<f32> ) -> f32
{
    let ds = s.z + s.w;
    let de = e.z + e.w;
    let c  = center.xy / max( center.z, 1e-30 );
    if ( ds >= 0.0 && de >= 0.0 ) {
        let a     = ( 1.0 - t ) * s.w;
        let b     = t * e.w;
        let chord = ( e.xy / e.w - s.xy / s.w ) / u_draw.u_sparam.xy;
        let len   = length( chord );
        let p     = mix( s, e, t );
        let shift = ( c - p.xy / p.w ) / u_draw.u_sparam.xy;
        return n * u_draw.u_dash_cycle * select( -a, b, a >= b ) / ( a + b ) + select( 0.0, dot( shift, chord ) / max( len, 1e-30 ), len > 0.0 );
    }
    if ( ds >= 0.0 || de >= 0.0 ) {
        // 弦は画面上で描く線と大きく向きが違うことがあるので、描く線分の向きに射影する
        let v     = select( e, s, ds >= 0.0 );
        let shift = ( c - v.xy / v.w ) / u_draw.u_sparam.xy;
        let d     = ( center.z * dir.xy - dir.z * center.xy ) / u_draw.u_sparam.xy;
        let dlen  = length( d );
        return select( select( -length( shift ), length( shift ), ds >= 0.0 ), dot( shift, d ) / max( dlen, 1e-30 ), dlen > 0.0 );
    }
    return n * u_draw.u_dash_cycle * select( t - 1.0, t, t <= 0.5 );
}

// 位相 q (画素) の位置が破線の隙間か
fn isDashGapAt( q : f32 ) -> bool
{
    // GLSL の mod と同じく負の値も [0, cycle) に収める。WGSL の % は被除数の符号になる
    let s = q - u_draw.u_dash_cycle * floor( q / u_draw.u_dash_cycle );
    for ( var i = 0; i < 2 * DASH_MAX_ELEMENTS; i++ ) {
        if ( i >= u_draw.u_dash_count ) {
            break;
        }
        if ( s < u_draw.u_dash_ends[i / 4][i % 4] ) {
            return i % 2 == 1;
        }
    }
    // 丸めで s が周期の長さになったときは次の周期の始め (描く部分)
    return false;
}
