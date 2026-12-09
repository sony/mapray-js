// 天の川 (頂点シェーダ)

#include "common/clip_space.wgsl"

struct MilkyWayVertex {
    @builtin(position) position  : vec4<f32>,
    @location(0)       texcoord  : vec2<f32>,
    @location(1)       intensity : vec4<f32>,
};

@vertex
fn main( @location(0) a_position : vec3<f32>,
         @location(1) a_texcoord : vec2<f32> ) -> MilkyWayVertex
{
    let position = a_position * MAPRAY_PARSEC_M;

    var out : MilkyWayVertex;
    out.position  = mapray_clip_space( u_draw.u_longitude_matrix * vec4<f32>( position, 1.0 ) );
    out.texcoord  = a_texcoord;
    out.intensity = vec4<f32>( vec3<f32>( u_draw.u_intensity ), 1.0 );
    return out;
}
