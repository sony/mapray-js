// 全画面に大気を描く。Z は遠クリップ面に固定する。
// 遠クリップ面は WebGL2 と WebGPU のどちらでも z = w になる。

@vertex
fn main( @location(0) a_position : vec2<f32> ) -> @builtin(position) vec4<f32>
{
    return vec4<f32>( a_position, 1.0, 1.0 );
}
