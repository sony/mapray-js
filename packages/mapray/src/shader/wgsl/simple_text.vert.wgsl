// テキスト (頂点シェーダ、頂点色つき)

#include "common/clip_space.wgsl"

struct SimpleTextVertex {
    @builtin(position) position : vec4<f32>,
    @location(0)       texcoord : vec2<f32>,
    @location(1)       color    : vec4<f32>,
};

@vertex
fn main( @location(0) a_position : vec4<f32>,
         @location(1) a_offset   : vec2<f32>,
         @location(2) a_texcoord : vec2<f32>,
         @location(3) a_color    : vec4<f32> ) -> SimpleTextVertex
{
    var clip = u_draw.u_obj_to_clip * a_position;
    clip = vec4<f32>( clip.xy + a_offset * u_draw.u_sparam * clip.w, clip.zw );

    var out : SimpleTextVertex;
    out.position = mapray_clip_space( clip );
    out.texcoord = a_texcoord;
    out.color    = a_color;
    return out;
}
