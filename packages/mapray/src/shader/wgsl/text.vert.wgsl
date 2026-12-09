// テキスト (頂点シェーダ)

#include "common/clip_space.wgsl"

struct TextVertex {
    @builtin(position) position : vec4<f32>,
    @location(0)       texcoord : vec2<f32>,
};

@vertex
fn main( @location(0) a_position : vec4<f32>,
         @location(1) a_offset   : vec2<f32>,
         @location(2) a_texcoord : vec2<f32> ) -> TextVertex
{
    var clip = u_draw.u_obj_to_clip * a_position;
    clip = vec4<f32>( clip.xy + a_offset * u_draw.u_sparam * clip.w, clip.zw );

    var out : TextVertex;
    out.position = mapray_clip_space( clip );
    out.texcoord = a_texcoord;
    return out;
}
