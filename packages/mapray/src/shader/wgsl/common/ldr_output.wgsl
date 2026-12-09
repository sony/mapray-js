// HDR のポスト処理を使わない場合の出力変換。式と定数は tonemap_composite と揃える。
// WGSL の uniform バッファには bool を格納できないため、u_ldr のフラグには u32 を使う。

// 白色点、ACES の行列、PBR Neutral の定数は ShaderConstants.wgslShaderConstants が供給する。


fn mapray_aces_rrt_odt_fit( v : vec3<f32> ) -> vec3<f32>
{
    let a = v * ( v + MAPRAY_ACES_FIT_A ) - MAPRAY_ACES_FIT_B;
    let b = v * ( MAPRAY_ACES_FIT_C * v + MAPRAY_ACES_FIT_D ) + MAPRAY_ACES_FIT_E;
    return a / b;
}


// 二次方程式の正の根を 2C / (-B + √D) の形で求め、cy - 1 が 0 に近い場合の桁落ちを避ける。
fn mapray_aces_rrt_odt_fit_inverse( y : vec3<f32> ) -> vec3<f32>
{
    let a = MAPRAY_ACES_FIT_C * y - 1.0;
    let b = MAPRAY_ACES_FIT_D * y - MAPRAY_ACES_FIT_A;
    let c = MAPRAY_ACES_FIT_E * y + MAPRAY_ACES_FIT_B;
    return 2.0 * c / ( sqrt( b * b - 4.0 * a * c ) - b );
}


// Khronos PBR Neutral。
// 帰属表示は third_party/LICENSES.md。


fn mapray_pbr_neutral( c_in : vec3<f32> ) -> vec3<f32>
{
    var c = c_in;
    let x = min( c.r, min( c.g, c.b ) );
    let offset = select( MAPRAY_PBR_NEUTRAL_OFFSET, x - MAPRAY_PBR_NEUTRAL_TOE_CURVE * x * x, x < MAPRAY_PBR_NEUTRAL_TOE );
    c -= vec3<f32>( offset );
    let peak = max( c.r, max( c.g, c.b ) );
    if ( peak < MAPRAY_PBR_NEUTRAL_START ) {
        return c;
    }
    let d = 1.0 - MAPRAY_PBR_NEUTRAL_START;
    let new_peak = 1.0 - d * d / ( peak + d - MAPRAY_PBR_NEUTRAL_START );
    c *= new_peak / peak;
    let g = 1.0 - 1.0 / ( MAPRAY_PBR_NEUTRAL_DESAT * ( peak - new_peak ) + 1.0 );
    return mix( c, vec3<f32>( new_peak ), g );
}


fn mapray_pbr_neutral_inverse( c_in : vec3<f32> ) -> vec3<f32>
{
    var c = c_in;
    let new_peak = max( c.r, max( c.g, c.b ) );
    if ( new_peak >= MAPRAY_PBR_NEUTRAL_START ) {
        let d = 1.0 - MAPRAY_PBR_NEUTRAL_START;
        let peak = MAPRAY_PBR_NEUTRAL_START - d + d * d / ( 1.0 - new_peak );
        let g = 1.0 - 1.0 / ( MAPRAY_PBR_NEUTRAL_DESAT * ( peak - new_peak ) + 1.0 );
        c = ( c - g * new_peak ) / ( 1.0 - g ) * ( peak / new_peak );
    }
    // 順方向は最小成分 x を 6.25x² (x < 0.08) か x - 0.04 へ変換する。
    let y = min( c.r, min( c.g, c.b ) );
    let offset = select( MAPRAY_PBR_NEUTRAL_OFFSET, sqrt( max( y, 0.0 ) / MAPRAY_PBR_NEUTRAL_TOE_CURVE ) - y,
                         y < MAPRAY_PBR_NEUTRAL_OFFSET );
    return c + vec3<f32>( offset );
}


// ディザを加える前の表示色を返す。
fn mapray_tonemap_curve( exposed : vec3<f32> ) -> vec3<f32>
{
    var ldr : vec3<f32>;
    if ( u_ldr.u_tonemap_mode == MAPRAY_TONEMAP_MODE_ACES ) {
        ldr = clamp( MAPRAY_ACES_OUTPUT_MAT * mapray_aces_rrt_odt_fit( MAPRAY_ACES_INPUT_MAT * exposed ),
                     vec3<f32>( 0.0 ), vec3<f32>( 1.0 ) );
    }
    else if ( u_ldr.u_tonemap_mode == MAPRAY_TONEMAP_MODE_PBR_NEUTRAL ) {
        ldr = clamp( mapray_pbr_neutral( exposed * MAPRAY_PBR_NEUTRAL_EXPOSURE_MATCH ),
                     vec3<f32>( 0.0 ), vec3<f32>( 1.0 ) );
    }
    else {
        ldr = vec3<f32>( 1.0 ) - exp( -exposed / MAPRAY_TONEMAP_WHITE_POINT );
    }
    if ( u_ldr.u_tonemap_gamma != 0u ) {
        // 1-exp は負の入力 (負の光度の局所光源など) で負を返す。WGSL の pow は底が負だと結果が不定なので、符号を保って変換する
        ldr = sign( ldr ) * pow( abs( ldr ), vec3<f32>( 1.0 / 2.2 ) );
    }
    return ldr;
}


// display_max は逆変換に渡す表示色の上限。
// ACES では彩度の高い色の逆変換で負の成分が生じる。順変換で元の色に戻せるよう、負の成分を保持する。
fn mapray_tonemap_curve_inverse( display_rgb : vec3<f32>, display_max : f32 ) -> vec3<f32>
{
    var l = clamp( display_rgb, vec3<f32>( 0.0 ), vec3<f32>( display_max ) );
    if ( u_ldr.u_tonemap_gamma != 0u ) {
        l = pow( l, vec3<f32>( 2.2 ) );
    }
    if ( u_ldr.u_tonemap_mode == MAPRAY_TONEMAP_MODE_ACES ) {
        return MAPRAY_ACES_INPUT_MAT_INV * mapray_aces_rrt_odt_fit_inverse( MAPRAY_ACES_OUTPUT_MAT_INV * l );
    }
    if ( u_ldr.u_tonemap_mode == MAPRAY_TONEMAP_MODE_PBR_NEUTRAL ) {
        return mapray_pbr_neutral_inverse( l ) / MAPRAY_PBR_NEUTRAL_EXPOSURE_MATCH;
    }
    return -log( vec3<f32>( 1.0 ) - l ) * MAPRAY_TONEMAP_WHITE_POINT;
}


fn mapray_ldr_tonemap( hdr_rgb : vec3<f32> ) -> vec3<f32>
{
    return mapray_tonemap_curve( max( hdr_rgb, vec3<f32>( 0.0 ) ) * u_ldr.u_ldr_exposure );
}


fn mapray_ldr_tonemap_inverse( display_rgb : vec3<f32> ) -> vec3<f32>
{
    return mapray_tonemap_curve_inverse( display_rgb, 0.9999 ) / max( u_ldr.u_ldr_exposure, 1e-4 );
}


// 大気を使わない HDR 描画では、LDR 描画と色が揃うようにトーンマップも逆変換する。
// 入力を 254/255 以下に抑え、白い地物がブルームで発光するのを防ぐ。
fn mapray_display_to_scene( display_srgb : vec3<f32>, linear : vec3<f32>, display_to_scene : f32 ) -> vec3<f32>
{
    if ( u_ldr.u_display_exact_inverse != 0u ) {
        return mapray_tonemap_curve_inverse( clamp( display_srgb, vec3<f32>( 0.0 ), vec3<f32>( 1.0 ) ), 254.0 / 255.0 )
             / max( u_ldr.u_ldr_exposure, 1e-4 );
    }
    return linear * display_to_scene;
}


// 照明の結果へ足す項 (表示色で決めた自己発光) 用の mapray_display_to_scene。表示色 0 を 0 へマッピングする。
//
// ACES の曲線は 0 を 0 へマッピングしない (有理式の定数項 MAPRAY_ACES_FIT_B のため) ので、厳密な逆変換は
// 表示色 0 からも正の値を返す。足す項にそれが残ると、自己発光の無いマテリアルまで明るくなり、暗い色ほど
// 浮く。足す項だけは黒の分を引いて、黒を足しても色が変わらないようにする。
fn mapray_display_to_scene_additive( display_srgb : vec3<f32>, linear : vec3<f32>, display_to_scene : f32 ) -> vec3<f32>
{
    var scene = mapray_display_to_scene( display_srgb, linear, display_to_scene );
    if ( u_ldr.u_display_exact_inverse != 0u ) {
        scene -= mapray_display_to_scene( vec3<f32>( 0.0 ), vec3<f32>( 0.0 ), display_to_scene );
    }
    return scene;
}
