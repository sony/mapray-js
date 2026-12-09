// FXAA (Fast approXimate Anti-Aliasing)
//
// FXAA の手順に基づく独自実装。計算式は fxaa.frag に合わせる。

// エッジ探索のステップ幅 [テクセル]
const SEARCH_STEPS : i32 = 12;


fn searchStep( i : i32 ) -> f32
{
    if ( i <  5 ) { return 1.0; }
    if ( i == 5 ) { return 1.5; }
    if ( i < 10 ) { return 2.0; }
    if ( i == 10 ) { return 4.0; }
    return 8.0;
}


fn lumaOf( color : vec3<f32> ) -> f32
{
    return dot( color, vec3<f32>( 0.299, 0.587, 0.114 ) );
}


fn lumaAt( uv : vec2<f32> ) -> f32
{
    return lumaOf( textureSampleLevel( u_source_texture, u_source_texture_sampler, uv, 0.0 ).rgb );
}


@fragment
fn main( @location(0) v_texcoord : vec2<f32> ) -> @location(0) vec4<f32>
{
    let uv    = v_texcoord;
    let texel = u_post.u_texel_size;

    let center = textureSampleLevel( u_source_texture, u_source_texture_sampler, uv, 0.0 );
    let lM = lumaOf( center.rgb );
    let lN = lumaAt( uv + vec2<f32>(     0.0,  texel.y ) );
    let lS = lumaAt( uv + vec2<f32>(     0.0, -texel.y ) );
    let lE = lumaAt( uv + vec2<f32>( texel.x,      0.0 ) );
    let lW = lumaAt( uv + vec2<f32>(-texel.x,      0.0 ) );

    let luma_min = min( lM, min( min( lN, lS ), min( lE, lW ) ) );
    let luma_max = max( lM, max( max( lN, lS ), max( lE, lW ) ) );
    let range    = luma_max - luma_min;

    // --- 1. 輝度差が小さいピクセルは補正を省く ---
    if ( range < max( MAPRAY_FXAA_EDGE_THRESHOLD_MIN, luma_max * MAPRAY_FXAA_EDGE_THRESHOLD ) ) {
        return center;
    }

    let lNW = lumaAt( uv + vec2<f32>(-texel.x,  texel.y ) );
    let lNE = lumaAt( uv + vec2<f32>( texel.x,  texel.y ) );
    let lSW = lumaAt( uv + vec2<f32>(-texel.x, -texel.y ) );
    let lSE = lumaAt( uv + vec2<f32>( texel.x, -texel.y ) );

    let lNS = lN + lS;
    let lWE = lW + lE;

    // --- 2. 二階差分でエッジの向きを決める ---
    let edge_h = abs( -2.0 * lW + lNW + lSW )
               + abs( -2.0 * lM + lNS ) * 2.0
               + abs( -2.0 * lE + lNE + lSE );
    let edge_v = abs( -2.0 * lS + lSW + lSE )
               + abs( -2.0 * lM + lWE ) * 2.0
               + abs( -2.0 * lN + lNW + lNE );
    let horizontal = ( edge_h >= edge_v );

    // 中心から見て輝度差が大きい方の隣接ピクセル側をエッジとする。
    var luma1 = lW;
    var luma2 = lE;
    if ( horizontal ) { luma1 = lS; luma2 = lN; }
    let grad1 = luma1 - lM;
    let grad2 = luma2 - lM;
    let toward_negative = ( abs( grad1 ) >= abs( grad2 ) );

    // 探索の打ち切り基準
    let gradient_scaled = 0.25 * max( abs( grad1 ), abs( grad2 ) );

    var step_length = texel.x;
    if ( horizontal ) { step_length = texel.y; }
    var luma_local = 0.0;
    if ( toward_negative ) {
        step_length = -step_length;
        luma_local  = 0.5 * ( luma1 + lM );
    }
    else {
        luma_local  = 0.5 * ( luma2 + lM );
    }

    // 中心からエッジ側に半テクセルずらして探索を始める。
    var current = uv;
    if ( horizontal ) { current.y += step_length * 0.5; }
    else              { current.x += step_length * 0.5; }

    // --- 3. エッジに沿って両方向へ端を探す ---
    var offset = vec2<f32>( 0.0, texel.y );
    if ( horizontal ) { offset = vec2<f32>( texel.x, 0.0 ); }
    var uv1 = current - offset;
    var uv2 = current + offset;

    var delta1 = lumaAt( uv1 ) - luma_local;
    var delta2 = lumaAt( uv2 ) - luma_local;
    var done1  = ( abs( delta1 ) >= gradient_scaled );
    var done2  = ( abs( delta2 ) >= gradient_scaled );
    if ( !done1 ) { uv1 -= offset * searchStep( 1 ); }
    if ( !done2 ) { uv2 += offset * searchStep( 1 ); }

    if ( !done1 || !done2 ) {
        for ( var i : i32 = 2; i < SEARCH_STEPS; i = i + 1 ) {
            if ( !done1 ) { delta1 = lumaAt( uv1 ) - luma_local; }
            if ( !done2 ) { delta2 = lumaAt( uv2 ) - luma_local; }
            done1 = ( abs( delta1 ) >= gradient_scaled );
            done2 = ( abs( delta2 ) >= gradient_scaled );
            if ( done1 && done2 ) { break; }
            if ( !done1 ) { uv1 -= offset * searchStep( i ); }
            if ( !done2 ) { uv2 += offset * searchStep( i ); }
        }
    }

    var dist1 = uv.y - uv1.y;
    var dist2 = uv2.y - uv.y;
    if ( horizontal ) { dist1 = uv.x - uv1.x; dist2 = uv2.x - uv.x; }
    let nearer1  = ( dist1 < dist2 );
    let dist_min = min( dist1, dist2 );
    let span     = dist1 + dist2;

    // 端に近いピクセルほど大きくずらす (中央で 0、端で 0.5)
    let pixel_offset = -dist_min / span + 0.5;

    // 近い端の輝度が中心と同じ側にある場合は、段差を補正しない。
    let center_is_darker = ( lM < luma_local );
    var nearer_delta = delta2;
    if ( nearer1 ) { nearer_delta = delta1; }
    let edge_matches = ( ( nearer_delta < 0.0 ) != center_is_darker );
    var final_offset = 0.0;
    if ( edge_matches ) { final_offset = pixel_offset; }

    // --- 4. subpixel 成分 ---
    let luma_avg = ( 1.0 / 12.0 ) * ( 2.0 * ( lNS + lWE ) + lNW + lNE + lSW + lSE );
    var sub = clamp( abs( luma_avg - lM ) / range, 0.0, 1.0 );
    sub = ( -2.0 * sub + 3.0 ) * sub * sub;
    final_offset = max( final_offset, sub * sub * MAPRAY_FXAA_SUBPIX );

    // --- 5. ずらした位置を 1 回だけサンプルする ---
    var final_uv = uv;
    if ( horizontal ) { final_uv.y += final_offset * step_length; }
    else              { final_uv.x += final_offset * step_length; }

    return vec4<f32>( textureSampleLevel( u_source_texture, u_source_texture_sampler,
                                          final_uv, 0.0 ).rgb, center.a );
}
