#version 300 es
precision highp float;

// 自動露出: 縮小平均パス (重み付き測光)。
// u_first = 1.0 のパスは HDR RGB から対数輝度 log(lum) と測光重みを計算しつつ縮小し、
// 以降のパスは前段の (重み付き log 輝度, 重み) ペアを 4 タップの箱平均でさらに縮小する。
// 最終的に 1×1 の (Σw·log(lum)/N, Σw/N) になり、比 R/G が重み付き平均対数輝度
// (= 幾何平均、写真的メータリング) を与える。B/A は明るい画素だけの同じ集計で、
// 比 B/A が明るい画素の平均対数輝度、A が明るい画素の面積の割合になる。
//
// 重み: 輝度が MAPRAY_AE_LUM_THRESHOLD 未満のピクセルは 0 (測光から除外)。宇宙視点では画面の
// 大半が漆黒で、全画面平均だと平均対数輝度が急落して露出が上限まで振れてしまう。
// 近黒を除外することで「明るい被写体 (地球ディスク) だけを測る」挙動になる。

in vec2 v_texcoord;
layout(location = 0) out vec4 o_color;

uniform sampler2D u_source;
uniform vec2  u_source_texel;  // 1.0 / source_size
uniform vec2  u_dest_texel;    // 1.0 / dest_size (= 出力 1 テクセルが覆う source uv 範囲)
uniform float u_first;         // 1.0 = HDR から対数輝度を計算する初段
// 初段で輝度に掛ける係数 (= シーン露出)。HDR FBO はシーン単位で、露出はトーンマップが掛ける。
// 下の MAPRAY_AE_LUM_THRESHOLD と tonemap の key 0.5 は露出込みの値で調整したので、測る側で揃える。
uniform float u_meter_scale;

// 初段の測光タップ格子 (FIRST_TAPS × FIRST_TAPS)。
//
// 2 段目以降は 4:1 縮小なので、source テクセル 1 個分のオフセットに置いた 4 タップが
// bilinear と合わさって 4×4 の箱平均になる。初段だけは縮小率が桁違いに大きく
// (1920×1080 → 64×64 なら 1 出力テクセルが 30×17 テクセルを覆う)、同じオフセットでは
// その中心 2×2 近傍しか読まない = 画面の 3% しか測光しない規則格子の点サンプルになる。
// 夜間都市の点光源や水面スペキュラのような高周波が格子点に乗った瞬間だけ平均対数輝度が
// 跳ね、露出が明滅する。
//
// そこで初段は「出力テクセルが覆う範囲」(u_dest_texel) を 4×4 に等分し、各小区画の
// 中心を読む層化サンプリングにする。タップは範囲全体へ広がり、bilinear の 2×2 と
// 合わせて 64 テクセル相当を拾う。
const int FIRST_TAPS = 4;

// (重み付き log 輝度, 重み, 明るい画素の log 輝度, 明るい画素の数)。
// 明るい画素 (自動露出の倍率を掛ける前の輝度が MAPRAY_AE_HIGHLIGHT_LEVEL 以上) はハイライト保護
// (ae_adapt.frag) が使う。倍率を掛けた後で選ぶと、選び方と露出が互いに依存して露出が行き来する。
vec4 log_lum_w( vec2 uv )
{
    vec3 c = texture( u_source, uv ).rgb;
    float lum = dot( c, MAPRAY_LUMA_WEIGHTS ) * u_meter_scale;
    // inf / NaN の画素は測光から外す。平均に入ると ae_adapt が持ち越して露出が戻らない。
    // 成分ごとに比べる。NaN との比較は偽になるが、max は NaN を伝えるとは限らない。
    bool finite = all( lessThanEqual( abs( c ), vec3( MAPRAY_FP16_MAX ) ) );
    if ( !finite || lum < MAPRAY_AE_LUM_THRESHOLD ) return vec4( 0.0 );
    float l = log( max( lum, 1e-4 ) );
    float hi = lum >= MAPRAY_AE_HIGHLIGHT_LEVEL ? 1.0 : 0.0;
    return vec4( l, 1.0, l * hi, hi );
}

vec4 avg_rgba( vec2 uv )
{
    return texture( u_source, uv );
}

// 初段: 出力テクセルが覆う範囲を FIRST_TAPS² に等分し、各小区画の中心で測光する。
vec4 metered_average()
{
    vec4 sum = vec4( 0.0 );
    for ( int y = 0; y < FIRST_TAPS; ++y ) {
        for ( int x = 0; x < FIRST_TAPS; ++x ) {
            // 小区画の中心 (出力テクセル中心からの相対位置、-0.5 〜 +0.5 の範囲)
            vec2 offset = ( ( vec2( float( x ), float( y ) ) + 0.5 ) / float( FIRST_TAPS ) - 0.5 )
                        * u_dest_texel;
            sum += log_lum_w( v_texcoord + offset );
        }
    }
    return sum / float( FIRST_TAPS * FIRST_TAPS );
}

void main()
{
    vec4 v;
    if ( u_first > 0.5 ) {
        v = metered_average();
    }
    else {
        vec2 o = u_source_texel;
        v = 0.25 * ( avg_rgba( v_texcoord + vec2( -o.x, -o.y ) )
                   + avg_rgba( v_texcoord + vec2(  o.x, -o.y ) )
                   + avg_rgba( v_texcoord + vec2( -o.x,  o.y ) )
                   + avg_rgba( v_texcoord + vec2(  o.x,  o.y ) ) );
    }

    o_color = v;
}
