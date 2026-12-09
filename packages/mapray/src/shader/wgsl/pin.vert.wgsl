// ピン (頂点シェーダ)

#include "common/clip_space.wgsl"

#include "pin_vertex.wgsl"

@vertex
fn main( @location(0) a_position     : vec4<f32>,
         @location(1) a_offset       : vec2<f32>,
         @location(2) a_texcoord     : vec2<f32>,
         @location(3) a_maskcoord    : vec2<f32>,
         @location(4) a_edge_dist    : f32,
         @location(5) a_fg_color     : vec3<f32>,
         @location(6) a_bg_color     : vec3<f32>,
         @location(7) a_border_color : vec3<f32> ) -> PinVertex
{
    var clip = u_draw.u_obj_to_clip * a_position;
    clip = vec4<f32>( clip.xy + a_offset * u_draw.u_sparam * clip.w, clip.zw );

    var out : PinVertex;
    out.position     = mapray_clip_space( clip );
    out.texcoord     = a_texcoord;
    out.maskcoord    = a_maskcoord;
    out.edge_dist    = a_edge_dist;
    out.fg_color     = a_fg_color;
    out.bg_color     = a_bg_color;
    out.border_color = a_border_color;
    return out;
}
