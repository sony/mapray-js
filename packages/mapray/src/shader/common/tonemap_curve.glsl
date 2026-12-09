// トーンマップカーブ (ACES / Khronos PBR Neutral / 1-exp) と厳密な逆写像。最終 tonemap と LDR 直描画が共有する。
// GLSL ES 1.0 / 3.0 両対応。precision は再宣言可能なためここで highp をデフォルトにする (後続の宣言が優先)。

precision highp float;

// トーンマップの設定 (RenderEffects.tonemap_mode / apply_gamma)。パイプラインへは HDR の
// フレームでしか同期されないため、Viewer.render_effects から読んだ値をバインドする。
// u_tonemap_mode は MAPRAY_TONEMAP_MODE_* (TonemapMode.ts の tonemapModeCode と同じ定数)。
uniform int   u_tonemap_mode;
uniform bool  u_tonemap_gamma;

// ACES filmic fit (Stephen Hill による近似、MJP "BakingLab" 収載・MIT License。帰属表示は third_party/LICENSES.md)。
// RRT+ODT を入出力行列 (MAPRAY_ACES_*_MAT) と有理式 y = (v(v+a) - b) / (v(cv+d) + e) で近似する。
vec3 mapray_aces_rrt_odt_fit( vec3 v )
{
    vec3 a = v * ( v + MAPRAY_ACES_FIT_A ) - MAPRAY_ACES_FIT_B;
    vec3 b = v * ( MAPRAY_ACES_FIT_C * v + MAPRAY_ACES_FIT_D ) + MAPRAY_ACES_FIT_E;
    return a / b;
}

// aces_rrt_odt_fit の逆関数 (成分ごと)。y = (v(v+a) - b) / (v(cv+d) + e) を v の 2 次方程式
// (cy-1)v² + (dy-a)v + (ey+b) = 0 として解き、正の根を取る。2C / (-B + √D) の形は
// cy-1 → 0 付近で桁落ちしない。y は [0, 1/c) にあればよい (出力行列の逆は係数が全て正で
// 行和 1 なので、入力が 1 未満なら満たす)。
vec3 mapray_aces_rrt_odt_fit_inverse( vec3 y )
{
    vec3 a = MAPRAY_ACES_FIT_C * y - 1.0;
    vec3 b = MAPRAY_ACES_FIT_D * y - MAPRAY_ACES_FIT_A;
    vec3 c = MAPRAY_ACES_FIT_E * y + MAPRAY_ACES_FIT_B;
    return 2.0 * c / ( sqrt( b * b - 4.0 * a * c ) - b );
}

// Khronos PBR Neutral。帰属表示は third_party/LICENSES.md。
vec3 mapray_pbr_neutral( vec3 c )
{
    float x = min( c.r, min( c.g, c.b ) );
    float offset = x < MAPRAY_PBR_NEUTRAL_TOE ? x - MAPRAY_PBR_NEUTRAL_TOE_CURVE * x * x : MAPRAY_PBR_NEUTRAL_OFFSET;
    c -= offset;
    float peak = max( c.r, max( c.g, c.b ) );
    if ( peak < MAPRAY_PBR_NEUTRAL_START ) return c;
    const float d = 1.0 - MAPRAY_PBR_NEUTRAL_START;
    float new_peak = 1.0 - d * d / ( peak + d - MAPRAY_PBR_NEUTRAL_START );
    c *= new_peak / peak;
    float g = 1.0 - 1.0 / ( MAPRAY_PBR_NEUTRAL_DESAT * ( peak - new_peak ) + 1.0 );
    return mix( c, vec3( new_peak ), g );
}

// mapray_pbr_neutral の逆。順方向は最大成分を圧縮してから白へ寄せるので、
// 先に白寄せと圧縮を戻し、そのあと暗部のオフセットを戻す。
vec3 mapray_pbr_neutral_inverse( vec3 c )
{
    float new_peak = max( c.r, max( c.g, c.b ) );
    if ( new_peak >= MAPRAY_PBR_NEUTRAL_START ) {
        const float d = 1.0 - MAPRAY_PBR_NEUTRAL_START;
        float peak = MAPRAY_PBR_NEUTRAL_START - d + d * d / ( 1.0 - new_peak );
        float g = 1.0 - 1.0 / ( MAPRAY_PBR_NEUTRAL_DESAT * ( peak - new_peak ) + 1.0 );
        c = ( c - g * new_peak ) / ( 1.0 - g ) * ( peak / new_peak );
    }
    // 順方向は最小成分 x を TOE_CURVE·x² (x < TOE) か x - OFFSET へ写す。境目 TOE で両者は OFFSET に一致する。
    float y = min( c.r, min( c.g, c.b ) );
    float offset = y < MAPRAY_PBR_NEUTRAL_OFFSET ? sqrt( max( y, 0.0 ) / MAPRAY_PBR_NEUTRAL_TOE_CURVE ) - y : MAPRAY_PBR_NEUTRAL_OFFSET;
    return c + offset;
}

// 露出を掛けた値 → 表示色 (tonemap_composite.frag もこの関数を使う。ディザは含まない)。
// 選択は uniform の if で書く。三項演算子は両辺を計算して選ぶコードになりやすく、
// LDR 直描画 (低スペック GPU 向け) で使わない側の曲線まで毎画素払う。
vec3 mapray_tonemap_curve( vec3 exposed )
{
    vec3 ldr;
    if ( u_tonemap_mode == MAPRAY_TONEMAP_MODE_ACES ) {
        ldr = clamp( MAPRAY_ACES_OUTPUT_MAT * mapray_aces_rrt_odt_fit( MAPRAY_ACES_INPUT_MAT * exposed ), 0.0, 1.0 );
    }
    else if ( u_tonemap_mode == MAPRAY_TONEMAP_MODE_PBR_NEUTRAL ) {
        ldr = clamp( mapray_pbr_neutral( exposed * MAPRAY_PBR_NEUTRAL_EXPOSURE_MATCH ), 0.0, 1.0 );
    }
    else {
        ldr = vec3( 1.0 ) - exp( -exposed / MAPRAY_TONEMAP_WHITE_POINT );
    }
    if ( u_tonemap_gamma ) {
        // 1-exp は負の入力 (負の光度の局所光源など) で負を返す。pow の底が負だと GLSL では未定義なので、符号を保って写す
        ldr = sign( ldr ) * pow( abs( ldr ), vec3( 1.0 / 2.2 ) );
    }
    return ldr;
}

// mapray_tonemap_curve の逆 (表示色 → 露出を掛けた値)。display_max は入力の上限
// (1.0 では元の値が定まらないので手前で止める)。
// ACES の逆は彩度の高い色で負の成分を返す。そのまま書けば順写像で元の表示色に戻る
// (入力行列を掛けた時点で非負に戻る) ので、0 で切らない。
vec3 mapray_tonemap_curve_inverse( vec3 display_rgb, float display_max )
{
    vec3 l = clamp( display_rgb, 0.0, display_max );
    if ( u_tonemap_gamma ) {
        l = pow( l, vec3( 2.2 ) );
    }
    if ( u_tonemap_mode == MAPRAY_TONEMAP_MODE_ACES ) {
        return MAPRAY_ACES_INPUT_MAT_INV * mapray_aces_rrt_odt_fit_inverse( MAPRAY_ACES_OUTPUT_MAT_INV * l );
    }
    if ( u_tonemap_mode == MAPRAY_TONEMAP_MODE_PBR_NEUTRAL ) {
        return mapray_pbr_neutral_inverse( l ) / MAPRAY_PBR_NEUTRAL_EXPOSURE_MATCH;
    }
    return -log( vec3( 1.0 ) - l ) * MAPRAY_TONEMAP_WHITE_POINT;
}
