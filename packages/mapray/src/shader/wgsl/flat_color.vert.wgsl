// フラットシェーダ (頂点シェーダ)
//
// uniform 構造体と `u_draw`・`u_view` の宣言は UniformBufferFormat.toWgslStruct() がプリアンブルに置く。

#include "common/clip_space.wgsl"

@vertex
fn main( @location(0) a_position : vec4<f32> ) -> @builtin(position) vec4<f32>
{
    let view_pos = u_draw.u_obj_to_view * a_position;
    return mapray_clip_space( u_view.u_view_to_clip * view_pos );
}
