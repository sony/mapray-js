// 深度を書くかは splat の重なりの不透明度で判断する。1 個ずつの不透明度で判断すると、薄い splat が重なってできた面 (草地など) に
// ほとんど深度が書かれない。u_splat_depth の (r, g) は (Σ 重み × w × MAPRAY_SPLAT_W_SCALE, Σ 重み)。
// 書くのは平均の距離なので、前後に離れた層が重なる所では、どちらの層も無い間の距離に書き、その間にあるエンティティや雲も隠れる。
// 調和平均では、カメラの近くの薄い splat に引かれて手前に書き、その奥の半透明の物まで隠れる。

#include "common/splat_depth.wgsl"

// 色は書かないが出力はする。WebKit は、色の描画先を持つパイプラインに色を出力しないシェーダを使うと、書き込みマスクが 0 でも作れない。
struct ResolveOutput {
    @location(0)         color : vec4<f32>,
    @builtin(frag_depth) depth : f32,
};

@fragment
fn main( @builtin(position) position : vec4<f32> ) -> ResolveOutput
{
    let acc = textureLoad( u_splat_depth, vec2<i32>( position.xy ), 0 );
    if ( acc.g < u_resolve.u_threshold ) {
        discard;
    }
    var out : ResolveOutput;
    out.color = vec4<f32>( 0.0 );
    out.depth = clamp( mapray_splat_depth( mapray_splat_mean_w( acc.rg ), u_resolve.u_projection ), 0.0, 1.0 );
    return out;
}
