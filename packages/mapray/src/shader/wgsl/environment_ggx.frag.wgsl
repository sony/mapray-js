// 各ミップレベルのテクセルの方向 N に対し、ラフネス roughness の GGX ローブ (V = N を仮定する split-sum 近似のプリフィルタ) で環境光を畳み込む。
// envMap はガウスブラー済みの全ミップレベル (レベル 0 = 元画像) を並べたアトラス

#include "util_cubemap.wgsl"
#include "util_reflection.wgsl"

// 各ミップレベルのガウスブラーの σ [rad] (レベル 0 は 0)。4 個ずつ vec4 に詰めてある
#define SOURCE_SIGMA( k ) u_draw.source_sigma[( k ) / 4][( k ) - 4 * ( ( k ) / 4 )]

// Hammersley 列の 2 番目の座標 (2 進表現を小数点以下へビット反転した Van der Corput 列)
fn radicalInverse( i : i32 ) -> f32
{
    var result : f32 = 0.0;
    var digit  : f32 = 0.5;
    var rest         = i;
    for ( var k : i32 = 0; k < GGX_SAMPLE_BITS; k = k + 1 ) {
        let half_rest = rest / 2;
        result += f32( rest - 2 * half_rest ) * digit;
        digit  *= 0.5;
        rest    = half_rest;
    }
    return result;
}

// 立体角 omega を担当するサンプルを取得する。ガウス分布の実効立体角 2πσ² が omega と一致する σ のミップレベルを、隣接する 2 レベルの線形補間で求める
fn sampleSource( L : vec3<f32>, omega : f32 ) -> vec3<f32>
{
    let sigma = sqrt( omega / ( 2.0 * MAPRAY_PI ) );
    var k_lo : f32;
    var f    : f32;
    if ( sigma < SOURCE_SIGMA( 1 ) ) {
        k_lo = 0.0;
        f    = sigma / SOURCE_SIGMA( 1 );
    }
    else if ( sigma < SOURCE_SIGMA( GGX_SHARP_LEVELS ) ) {
        let k = log2( sigma * GGX_SOURCE_SIZE );
        k_lo = floor( k );
        f    = k - k_lo;
    }
    else {
        k_lo = f32( GGX_LEVELS - 1 );
        f    = 0.0;
        for ( var k : i32 = GGX_SHARP_LEVELS; k < GGX_LEVELS - 1; k = k + 1 ) {
            if ( sigma >= SOURCE_SIGMA( k ) && sigma < SOURCE_SIGMA( k + 1 ) ) {
                k_lo = f32( k );
                f    = ( sigma - SOURCE_SIGMA( k ) ) / ( SOURCE_SIGMA( k + 1 ) - SOURCE_SIGMA( k ) );
            }
        }
    }
    let mip = GGX_SOURCE_MIP - k_lo;
    let c0  = textureSampleLevel( envMap, envMap_sampler, bilinearCubeUV( L, mip ), 0.0 ).rgb;
    if ( f == 0.0 ) { return c0; }
    return mix( c0, textureSampleLevel( envMap, envMap_sampler, bilinearCubeUV( L, mip - 1.0 ), 0.0 ).rgb, f );
}

@fragment
fn main( @location(0) vOutputDirection : vec3<f32> ) -> @location(0) vec4<f32>
{
    let N  = normalize( vOutputDirection );
    let up = select( vec3<f32>( 1.0, 0.0, 0.0 ), vec3<f32>( 0.0, 0.0, 1.0 ), abs( N.z ) < MAPRAY_POLE_REFERENCE_SWITCH_COS );
    let T  = normalize( cross( up, N ) );
    let B  = cross( N, T );
    let a2 = u_draw.roughness * u_draw.roughness * u_draw.roughness * u_draw.roughness;   // α = roughness²

    var sum    = vec3<f32>( 0.0 );
    var weight : f32 = 0.0;
    for ( var i : i32 = 0; i < GGX_SAMPLES; i = i + 1 ) {
        let u1    = ( f32( i ) + 0.5 ) / f32( GGX_SAMPLES );
        let u2    = radicalInverse( i );
        let phi   = 2.0 * MAPRAY_PI * u1;
        let cos_h = sqrt( ( 1.0 - u2 ) / ( 1.0 + ( a2 - 1.0 ) * u2 ) );
        let sin_h = sqrt( max( 1.0 - cos_h * cos_h, 0.0 ) );
        let H     = T * ( sin_h * cos( phi ) ) + B * ( sin_h * sin( phi ) ) + N * cos_h;
        let L     = 2.0 * cos_h * H - N;
        let NdotL = dot( N, L );
        if ( NdotL <= 0.0 ) { continue; }

        // V = N のため pdf(L) = D(H) (N·H) / (4 V·H) = D(H) / 4。サンプル 1 個あたりの立体角は 1 / (サンプル数 · pdf)
        let denom = cos_h * cos_h * ( a2 - 1.0 ) + 1.0;
        let pdf   = a2 / ( MAPRAY_PI * denom * denom ) / 4.0;
        sum    += sampleSource( L, 1.0 / ( f32( GGX_SAMPLES ) * pdf ) ) * NdotL;
        weight += NdotL;
    }
    return vec4<f32>( sum / weight, 1.0 );
}
