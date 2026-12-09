// 泡マップの更新パス (頂点シェーダ)
//
// WebGPU はフレームバッファも UV も原点が左上なので、位置はそのままに v を反転して
// 書いた行と後段 (前フレームの読み・水面) がサンプリングする行を揃える。

#include "water_foam_vertex.wgsl"

@vertex
fn main( @location(0) a_grid : vec2<f32> ) -> WaterFoamVertex
{
    var out : WaterFoamVertex;
    out.uv       = vec2<f32>( a_grid.x, 1.0 - a_grid.y );
    out.position = vec4<f32>( a_grid * 2.0 - 1.0, 0.0, 1.0 );
    return out;
}
