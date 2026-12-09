// compute ラスタの結果を場面へ書き戻すフルスクリーントライアングル
//
// 頂点バッファを持たない。`@builtin(vertex_index)` だけで画面を覆う。

@vertex
fn main( @builtin(vertex_index) vi : u32 ) -> @builtin(position) vec4<f32>
{
    var corner = array<vec2<f32>, 3>( vec2<f32>( -1.0, -1.0 ),
                                      vec2<f32>(  3.0, -1.0 ),
                                      vec2<f32>( -1.0,  3.0 ) );
    return vec4<f32>( corner[vi], 0.0, 1.0 );
}
