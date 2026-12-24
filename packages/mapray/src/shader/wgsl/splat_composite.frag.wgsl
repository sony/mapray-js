// splat の色は透明で消した描画先へ乗算済みアルファで重ねてあるので、そのままシーンへ乗算済みアルファで重ねれば、
// シーンへ直接重ねたのと同じ色になる。
//
// シーンの物の縁では、画素の中のサンプルごとに手前の物が違う。splat の深度を出してサンプルごとに深度テストし、
// splat より手前の物が覆うサンプルには重ねない。
// 重なった splat をまとめて 1 つの深度で判定するので、物の前後の両方に splat がある縁では、手前の splat まで消えるか、
// 奥の splat まで重なることがある。

#include "common/splat_depth.wgsl"

/**
 * splat を手前へ寄せる割合
 *
 * 重ねた距離の平均は f16 の丸めで誤差を持つ。寄せないと、地表に沿った splat が地表の奥と判定されて欠ける。
 */
const NEARER : f32 = 1.0 / 256.0;

/**
 * シーンの深度のコピーと元の値の、丸めによる差を吸収する幅 (24 bit の深度で 2 段)
 *
 * 遠くでは深度の 1 段が表す距離が長く、広げると画素の中の手前の物を追い越す。
 */
const DEPTH_ROUNDING : f32 = 1.0 / 8388608.0;

struct CompositeOutput {
    @location(0)         color : vec4<f32>,
    @builtin(frag_depth) depth : f32,
};

@fragment
fn main( @builtin(position) position : vec4<f32> ) -> CompositeOutput
{
    let at = vec2<i32>( position.xy );
    let color = textureLoad( u_splat_color, at, 0 );
    let acc = textureLoad( u_splat_depth, at, 0 ).bg;
    if ( color.a <= 0.0 || acc.g <= 0.0 ) {
        discard;
    }
    let w = mapray_splat_harmonic_w( acc, u_resolve.u_projection ) * ( 1.0 - NEARER );
    let depth = mapray_splat_depth( w, u_resolve.u_projection );
    // 描いた splat はどれも、画素の中で最も奥のシーンの深度より手前にある
    let farthest = textureLoad( u_scene_depth, at, 0 ) - DEPTH_ROUNDING;

    var out : CompositeOutput;
    out.color = color;
    out.depth = clamp( min( depth, farthest ), 0.0, 1.0 );
    return out;
}
