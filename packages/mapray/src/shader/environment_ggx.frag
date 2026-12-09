// 各ミップレベルのテクセルの方向 N に対し、ラフネス roughness の GGX ローブ (V = N を仮定する split-sum 近似のプリフィルタ) で環境光を畳み込む。
// サンプル列は GGX の重点サンプリング (Karis 2013)。各サンプルは担当する立体角に応じたガウスブラー済みミップから取得する
// (Filtered Importance Sampling: Colbert & Křivánek 2007, GPU Gems 3 Chapter 20)。

precision highp float;

in vec3 vOutputDirection;
layout( location = 0 ) out vec4 fragColor;

uniform sampler2D envMap;                     // ガウスブラー済みの全ミップレベル (レベル 0 = 元画像) を並べたアトラス
uniform float     roughness;
uniform vec4      source_sigma[( GGX_LEVELS + 3 ) / 4];   // 各ミップレベルのガウスブラーの σ [rad] (レベル 0 は 0)。4 個ずつ vec4 に詰めてある
#define SOURCE_SIGMA( k ) source_sigma[( k ) / 4][( k ) - 4 * ( ( k ) / 4 )]

// Hammersley 列の 2 番目の座標 (2 進表現を小数点以下へビット反転した Van der Corput 列)。GLSL ES 1.00 にはビット演算がないため除算で計算する
float radicalInverse( int i )
{
    float result = 0.0;
    float digit  = 0.5;
    int   rest   = i;
    for ( int k = 0; k < GGX_SAMPLE_BITS; ++k ) {
        int half_rest = rest / 2;
        result += float( rest - 2 * half_rest ) * digit;
        digit  *= 0.5;
        rest    = half_rest;
    }
    return result;
}

// 立体角 omega を担当するサンプルを取得する。ガウス分布の実効立体角 2πσ² が omega と一致する σ のミップレベルを、隣接する 2 レベルの線形補間で求める。
// 高解像度側のレベル 1〜GGX_SHARP_LEVELS は σ = 2^k / GGX_SOURCE_SIZE (1 テクセル相当) のため log2 で直接求まる
vec3 sampleSource( vec3 L, float omega )
{
    float sigma = sqrt( omega / ( 2.0 * MAPRAY_PI ) );
    float k_lo;
    float f;
    if ( sigma < SOURCE_SIGMA( 1 ) ) {
        k_lo = 0.0;
        f    = sigma / SOURCE_SIGMA( 1 );
    }
    else if ( sigma < SOURCE_SIGMA( GGX_SHARP_LEVELS ) ) {
        float k = log2( sigma * GGX_SOURCE_SIZE );
        k_lo = floor( k );
        f    = k - k_lo;
    }
    else {
        k_lo = float( GGX_LEVELS - 1 );
        f    = 0.0;
        for ( int k = GGX_SHARP_LEVELS; k < GGX_LEVELS - 1; ++k ) {
            if ( sigma >= SOURCE_SIGMA( k ) && sigma < SOURCE_SIGMA( k + 1 ) ) {
                k_lo = float( k );
                f    = ( sigma - SOURCE_SIGMA( k ) ) / ( SOURCE_SIGMA( k + 1 ) - SOURCE_SIGMA( k ) );
            }
        }
    }
    // ミップ番号は高解像度側で GGX_SOURCE_MIP − k、低解像度側も同様に 1 レベルごとに 1 減少する
    float mip = GGX_SOURCE_MIP - k_lo;
    vec3  c0  = texture( envMap, bilinearCubeUV( L, mip ) ).rgb;
    if ( f == 0.0 ) return c0;
    return mix( c0, texture( envMap, bilinearCubeUV( L, mip - 1.0 ) ).rgb, f );
}

void main()
{
    vec3  N  = normalize( vOutputDirection );
    vec3  up = abs( N.z ) < MAPRAY_POLE_REFERENCE_SWITCH_COS ? vec3( 0.0, 0.0, 1.0 ) : vec3( 1.0, 0.0, 0.0 );
    vec3  T  = normalize( cross( up, N ) );
    vec3  B  = cross( N, T );
    float a2 = roughness * roughness * roughness * roughness;   // α = roughness²

    vec3  sum    = vec3( 0.0 );
    float weight = 0.0;
    for ( int i = 0; i < GGX_SAMPLES; ++i ) {
        float u1    = ( float( i ) + 0.5 ) / float( GGX_SAMPLES );
        float u2    = radicalInverse( i );
        float phi   = 2.0 * MAPRAY_PI * u1;
        float cos_h = sqrt( ( 1.0 - u2 ) / ( 1.0 + ( a2 - 1.0 ) * u2 ) );
        float sin_h = sqrt( max( 1.0 - cos_h * cos_h, 0.0 ) );
        vec3  H     = T * ( sin_h * cos( phi ) ) + B * ( sin_h * sin( phi ) ) + N * cos_h;
        vec3  L     = 2.0 * cos_h * H - N;
        float NdotL = dot( N, L );
        if ( NdotL <= 0.0 ) continue;

        // V = N のため pdf(L) = D(H) (N·H) / (4 V·H) = D(H) / 4。サンプル 1 個あたりの立体角は 1 / (サンプル数 · pdf)
        float denom = cos_h * cos_h * ( a2 - 1.0 ) + 1.0;
        float pdf   = a2 / ( MAPRAY_PI * denom * denom ) / 4.0;
        sum    += sampleSource( L, 1.0 / ( float( GGX_SAMPLES ) * pdf ) ) * NdotL;
        weight += NdotL;
    }
    fragColor = vec4( sum / weight, 1.0 );
}
