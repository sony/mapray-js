// 星座 (頂点シェーダ)

#include "common/clip_space.wgsl"

struct ConstellationVertex {
    @builtin(position) position : vec4<f32>,
    @location(0)       color    : vec3<f32>,
};

@vertex
fn main( @location(0) a_position : vec3<f32> ) -> ConstellationVertex
{
    let position = a_position * MAPRAY_PARSEC_M;

    var out : ConstellationVertex;
    out.position = mapray_clip_space( u_draw.u_longitude_matrix * vec4<f32>( position, 1.0 ) );
    out.color    = u_draw.u_line_color;
    return out;
}
