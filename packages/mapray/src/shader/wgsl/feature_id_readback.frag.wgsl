// WebGPU 専用 (WebGL2 は feature ID の描画先を `readPixels` でそのまま読める)。
//
// キャンバス経由の同期読み出しではアルファ値が 255 に固定される。
// 24 ビットの feature ID を RGB に格納し、`PickTool.readFeatureId` で復元する。

@fragment
fn main( @builtin(position) position : vec4<f32> ) -> @location(0) vec4<f32>
{
    // 補間による ID の変化を防ぐため、ピクセル位置のテクセルを `textureLoad` で直接読む。
    return vec4<f32>( textureLoad( u_sampler, vec2<i32>( position.xy ), 0 ).rgb, 1.0 );
}
