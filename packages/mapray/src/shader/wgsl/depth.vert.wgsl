// 手前のクリップ面 (z = 0) にフルスクリーンクアッドを描く。
// WGSL の頂点属性はバッファのフォーマットに合わせ、a_position を 2 成分で受け取る。

@vertex
fn main( @location(0) a_position : vec2<f32> ) -> @builtin(position) vec4<f32>
{
    return vec4<f32>( a_position, 0.0, 1.0 );
}
