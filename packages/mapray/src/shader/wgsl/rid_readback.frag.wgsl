// WebGPU 専用 (WebGL2 は RID の描画先を `readPixels` でそのまま読める)。
//
// キャンバス経由の同期読み出しではアルファ値が 255 に固定される。RID の下位 4 ビットを失わないよう、
// R に上位 8 ビット、G に下位 8 ビットを格納する。`PickTool.readRid` で復元する。

@fragment
fn main( @builtin(position) position : vec4<f32> ) -> @location(0) vec4<f32>
{
    // 隣の RID と補間されないよう、ピクセル位置のテクセルを `textureLoad` で直接読む。
    let c = textureLoad( u_sampler, vec2<i32>( position.xy ), 0 );

    // `Material._ridVector` が正規化した 4 ビット値を各成分から取り出す。
    let n = floor( vec4<f32>( c ) * 15.0 + 0.5 );
    let id = n.x * 4096.0 + n.y * 256.0 + n.z * 16.0 + n.w;

    let hi = floor( id / 256.0 );
    let lo = id - hi * 256.0;
    return vec4<f32>( hi / 255.0, lo / 255.0, 0.0, 1.0 );
}
