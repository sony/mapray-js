// B3D の立方体空間の表示 (頂点シェーダ)。

#include "common/clip_space.wgsl"

@vertex
fn main( @location(0) a_position : vec4<f32> ) -> @builtin(position) vec4<f32>
{
    return mapray_clip_space( u_draw.u_obj_to_clip * a_position );
}
