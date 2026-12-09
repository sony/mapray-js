// 描き終えた不透明シーンのコピー (頂点シェーダ)
//
// `@builtin(vertex_index)` から、画面全体を覆う三角形の頂点を求める。

@vertex
fn main( @builtin(vertex_index) vi : u32 ) -> @builtin(position) vec4<f32>
{
    var corner = array<vec2<f32>, 3>( vec2<f32>( -1.0, -1.0 ),
                                      vec2<f32>(  3.0, -1.0 ),
                                      vec2<f32>( -1.0,  3.0 ) );
    return vec4<f32>( corner[vi], 0.0, 1.0 );
}
