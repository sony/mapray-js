#version 300 es
precision highp float;

// FXAA (Fast approXimate Anti-Aliasing)
//
// トーンマップ後の表示色を入力に、輝度のコントラストが立つ画素だけをエッジと
// みなして 1 パスでならす。MSAA と違いフレームバッファのサンプル数を増やさない
// ため、medium 品質の既定のアンチエイリアスとして使う。
//
// 手順は Timothy Lottes の FXAA (2009) と同じ:
//   1. 中心と上下左右の輝度からコントラストを求め、平坦な画素は即座に打ち切る
//   2. 3x3 の輝度の二階差分から、水平エッジか垂直エッジかを判定する
//   3. エッジに沿って両方向へ端まで探索し、端までの距離から移動量を決める
//   4. 3x3 平均と中心の差から subpixel 成分を求め、大きい方を採用する
//   5. 決めた移動量だけずらした位置を線形補間で 1 回サンプルする
//
// NVIDIA の Fxaa3_11.h などの配布コードは取り込んでおらず、上記の手順から
// 書き起こした独自実装である。

in vec2 v_texcoord;
layout(location = 0) out vec4 o_color;

uniform sampler2D u_source_texture;
uniform vec2 u_texel_size;    // 1.0 / 出力解像度

// エッジ探索の歩幅 [texel]。遠いほど粗く跳んで、長いエッジを少ない tap で追う。
// 配列に置いて添字で引くと、添字がループ変数のため実装がスクラッチメモリへ
// 置くことがある。同じ数列 (1,1,1,1,1,1.5,2,2,2,2,4,8) を選択の連鎖で返す。
const int SEARCH_STEPS = 12;

float
searchStep( int i )
{
    return ( i <  5 ) ? 1.0 :
           ( i == 5 ) ? 1.5 :
           ( i < 10 ) ? 2.0 :
           ( i == 10 ) ? 4.0 : 8.0;
}


float
lumaOf( vec3 color )
{
    return dot( color, vec3( 0.299, 0.587, 0.114 ) );
}


// 入力にミップマップは無く MIN フィルタも LINEAR なので、暗黙の LOD 計算
// (= 微分) は結果に効かない。分岐の中から呼ぶ tap もあるため textureLod で
// 明示的に 0 段目を読む。
float
lumaAt( vec2 uv )
{
    return lumaOf( textureLod( u_source_texture, uv, 0.0 ).rgb );
}


void
main()
{
    vec2 uv    = v_texcoord;
    vec2 texel = u_texel_size;

    vec4  center = textureLod( u_source_texture, uv, 0.0 );
    float lM = lumaOf( center.rgb );
    float lN = lumaAt( uv + vec2(     0.0,  texel.y ) );
    float lS = lumaAt( uv + vec2(     0.0, -texel.y ) );
    float lE = lumaAt( uv + vec2( texel.x,      0.0 ) );
    float lW = lumaAt( uv + vec2(-texel.x,      0.0 ) );

    float luma_min = min( lM, min( min( lN, lS ), min( lE, lW ) ) );
    float luma_max = max( lM, max( max( lN, lS ), max( lE, lW ) ) );
    float range    = luma_max - luma_min;

    // --- 1. 平坦な画素は素通し (暗部で過剰に反応しないよう、相対と絶対のしきい値の大きい方) ---
    if ( range < max( MAPRAY_FXAA_EDGE_THRESHOLD_MIN, luma_max * MAPRAY_FXAA_EDGE_THRESHOLD ) ) {
        o_color = center;
        return;
    }

    float lNW = lumaAt( uv + vec2(-texel.x,  texel.y ) );
    float lNE = lumaAt( uv + vec2( texel.x,  texel.y ) );
    float lSW = lumaAt( uv + vec2(-texel.x, -texel.y ) );
    float lSE = lumaAt( uv + vec2( texel.x, -texel.y ) );

    float lNS = lN + lS;
    float lWE = lW + lE;

    // --- 2. 縦方向・横方向の二階差分を 3 列 (3 行) 分たしてエッジの向きを決める ---
    float edge_h = abs( -2.0 * lW + lNW + lSW )
                 + abs( -2.0 * lM + lNS ) * 2.0
                 + abs( -2.0 * lE + lNE + lSE );
    float edge_v = abs( -2.0 * lS + lSW + lSE )
                 + abs( -2.0 * lM + lWE ) * 2.0
                 + abs( -2.0 * lN + lNW + lNE );
    bool horizontal = ( edge_h >= edge_v );   // エッジが横に走る = ずらすのは縦

    // 中心を挟む 2 つの隣のうち、輝度差が大きい側に本当の境界がある
    float luma1 = horizontal ? lS : lW;
    float luma2 = horizontal ? lN : lE;
    float grad1 = luma1 - lM;
    float grad2 = luma2 - lM;
    bool  toward_negative = ( abs( grad1 ) >= abs( grad2 ) );

    // 探索の打ち切り基準。境界の勾配の 1/4 を下回ったらエッジが途切れたとみなす。
    float gradient_scaled = 0.25 * max( abs( grad1 ), abs( grad2 ) );

    float step_length = horizontal ? texel.y : texel.x;
    float luma_local;
    if ( toward_negative ) {
        step_length = -step_length;
        luma_local  = 0.5 * ( luma1 + lM );
    }
    else {
        luma_local  = 0.5 * ( luma2 + lM );
    }

    // 境界の真上 (半 texel ずらした位置) から探索を始める
    vec2 current = uv;
    if ( horizontal ) current.y += step_length * 0.5;
    else              current.x += step_length * 0.5;

    // --- 3. エッジに沿って両方向へ端を探す ---
    vec2 offset = horizontal ? vec2( texel.x, 0.0 ) : vec2( 0.0, texel.y );
    vec2 uv1 = current - offset;
    vec2 uv2 = current + offset;

    float delta1 = lumaAt( uv1 ) - luma_local;
    float delta2 = lumaAt( uv2 ) - luma_local;
    bool  done1  = ( abs( delta1 ) >= gradient_scaled );
    bool  done2  = ( abs( delta2 ) >= gradient_scaled );
    if ( !done1 ) uv1 -= offset * searchStep( 1 );
    if ( !done2 ) uv2 += offset * searchStep( 1 );

    if ( !done1 || !done2 ) {
        for ( int i = 2; i < SEARCH_STEPS; ++i ) {
            if ( !done1 ) delta1 = lumaAt( uv1 ) - luma_local;
            if ( !done2 ) delta2 = lumaAt( uv2 ) - luma_local;
            done1 = ( abs( delta1 ) >= gradient_scaled );
            done2 = ( abs( delta2 ) >= gradient_scaled );
            if ( done1 && done2 ) break;
            if ( !done1 ) uv1 -= offset * searchStep( i );
            if ( !done2 ) uv2 += offset * searchStep( i );
        }
    }

    float dist1 = horizontal ? ( uv.x - uv1.x ) : ( uv.y - uv1.y );
    float dist2 = horizontal ? ( uv2.x - uv.x ) : ( uv2.y - uv.y );
    bool  nearer1  = ( dist1 < dist2 );
    float dist_min = min( dist1, dist2 );
    float span     = dist1 + dist2;

    // 端に近い画素ほど大きくずらす (中央で 0、端で 0.5)
    float pixel_offset = -dist_min / span + 0.5;

    // 近い方の端の輝度が中心と同じ側なら、そのエッジは中心の階段ではない
    bool  center_is_darker = ( lM < luma_local );
    bool  edge_matches     = ( ( ( nearer1 ? delta1 : delta2 ) < 0.0 ) != center_is_darker );
    float final_offset     = edge_matches ? pixel_offset : 0.0;

    // --- 4. subpixel 成分 (1 画素幅の輝点・細線むけ) ---
    float luma_avg = ( 1.0 / 12.0 ) * ( 2.0 * ( lNS + lWE ) + lNW + lNE + lSW + lSE );
    float sub = clamp( abs( luma_avg - lM ) / range, 0.0, 1.0 );
    sub = ( -2.0 * sub + 3.0 ) * sub * sub;     // なめらかな立ち上がり
    final_offset = max( final_offset, sub * sub * MAPRAY_FXAA_SUBPIX );

    // --- 5. ずらした位置を 1 回だけサンプルする ---
    vec2 final_uv = uv;
    if ( horizontal ) final_uv.y += final_offset * step_length;
    else              final_uv.x += final_offset * step_length;

    o_color = vec4( textureLod( u_source_texture, final_uv, 0.0 ).rgb, center.a );
}
