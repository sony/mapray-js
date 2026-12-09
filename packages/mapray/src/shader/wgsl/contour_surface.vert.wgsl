// 等高線 (頂点シェーダ)

#include "common/clip_space.wgsl"

struct ContourVertex {
    @builtin(position) position   : vec4<f32>,
    @location(0)       height     : f32,
    @location(1)       pixel_rate : f32,
};

@vertex
fn main( @location(0) a_position : vec4<f32>,
         @location(1) a_height   : f32 ) -> ContourVertex
{
    let clip = u_draw.u_obj_to_clip * a_position;

    var out : ContourVertex;
    out.position = mapray_clip_space( clip );
    out.height   = a_height;
    // z は WebGL2 の範囲 [-1, 1] で使う。[0, 1] に変換した値では線幅が変わる。
    out.pixel_rate = clip.z / clip.w;
    return out;
}
