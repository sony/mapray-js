// 画像アイコン (頂点シェーダ)

#include "common/clip_space.wgsl"

#include "image_icon_vertex.wgsl"

@vertex
fn main( @location(0) a_position : vec4<f32>,
         @location(1) a_offset   : vec2<f32>,
         @location(2) a_texcoord : vec2<f32> ) -> IconVertex
{
    var clip = u_draw.u_obj_to_clip * a_position;
    clip = vec4<f32>( clip.xy + a_offset * u_draw.u_sparam * clip.w, clip.zw );

    var out : IconVertex;
    out.position = mapray_clip_space( clip );
    out.texcoord = a_texcoord;
    return out;
}
