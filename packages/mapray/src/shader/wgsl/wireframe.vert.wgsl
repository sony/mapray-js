// ワイヤーフレーム (頂点シェーダ)

#include "common/clip_space.wgsl"

struct WireframeVertex {
    @builtin(position) position : vec4<f32>,
    @location(0)       uv       : vec2<f32>,
};

@vertex
fn main( @location(0) a_position : vec4<f32>,
         @location(1) a_uv       : vec2<f32> ) -> WireframeVertex
{
    var out : WireframeVertex;
    out.position = mapray_clip_space( u_draw.u_obj_to_clip * a_position );
    out.uv       = a_uv;
    return out;
}
