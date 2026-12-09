#version 300 es
precision highp float;

// 自動露出: 時間適応パス (1×1)。
// u_current は縮小チェーンの (重み付き log 輝度, 重み) ペア。弱事前分布 MAPRAY_AE_PRIOR_WEIGHT ×
// 中立値 u_neutral_loglum とブレンドして重み付き平均を確定させる (ほぼ全画面が
// 測光除外 = 漆黒のときは中立露出へ滑らかに退避)。その値へ前フレームの適応値
// (u_previous) から指数平滑で追従する。u_blend = 1 - exp(-dt * speed)。
// 有効化直後は 1.0 で即応。
//
// ハイライト保護 (u_highlight_protection = 1): 明るい画素 (縮小チェーンの B/A) の平均を
// MAPRAY_AE_HIGHLIGHT_LEVEL へ合わせる露出を上限にする。夜の暗い街で平均だけを見ると増感して
// 局所光源の照らす所が白飛びするので、そのときは明るい所に合わせて絞る。平均に合わせた露出で
// 明るい画素の平均が LEVEL を超えない場面では何もしない。明るい画素の面積が
// MAPRAY_AE_HIGHLIGHT_FULL_COVERAGE 未満なら面積に比例して弱める (太陽の円盤・鏡面の点を無視)。
// 絞る量は MAPRAY_AE_HIGHLIGHT_MAX_PULL_EV まで (近くの強い光源で周囲が真っ黒にならないように)。
//
// 暗部補償 (u_dark_compensation): 平均が中立より暗いとき、その差のうちこの割合だけ増感する。
// 1 で差を全部補償し、0 なら暗い場面は増感しない (夜の街を昼の明るさまで持ち上げない)。

in vec2 v_texcoord;
layout(location = 0) out vec4 o_color;

uniform sampler2D u_current;
uniform sampler2D u_previous;
uniform float u_blend;
uniform float u_neutral_loglum;  // 倍率 1 に相当する対数輝度 (= log(key))
uniform float u_highlight_protection;  // 1.0 = ハイライト保護を使う
uniform float u_dark_compensation;     // [0, 1]

void main()
{
    vec4  cw   = texture( u_current, vec2( 0.5 ) );
    float cur  = ( cw.x + MAPRAY_AE_PRIOR_WEIGHT * u_neutral_loglum ) / ( cw.y + MAPRAY_AE_PRIOR_WEIGHT );
    cur = u_neutral_loglum + ( cur - u_neutral_loglum ) * ( cur < u_neutral_loglum ? u_dark_compensation : 1.0 );
    if ( u_highlight_protection > 0.5 && cw.w > 0.0 ) {
        // 明るい画素の平均が LEVEL になる倍率 = key / exp(hl) と同じ倍率を与える平均対数輝度
        float hl      = cw.z / cw.w + u_neutral_loglum - log( MAPRAY_AE_HIGHLIGHT_LEVEL );
        float weight  = clamp( cw.w / MAPRAY_AE_HIGHLIGHT_FULL_COVERAGE, 0.0, 1.0 );
        cur += weight * clamp( hl - cur, 0.0, MAPRAY_AE_HIGHLIGHT_MAX_PULL_EV * log( 2.0 ) );
    }
    float prev = texture( u_previous, vec2( 0.5 ) ).r;
    // 前フレームが inf / NaN なら持ち越さずに今の値から始め直す (NaN との比較は偽)。
    float adapted = ( abs( prev ) <= MAPRAY_FP16_MAX ) ? mix( prev, cur, u_blend ) : cur;
    o_color = vec4( adapted, 0.0, 0.0, 1.0 );
}
