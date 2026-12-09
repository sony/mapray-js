// 多角形 (頂点シェーダ)
//
// polygon.vert の WGSL 実装。`u_lighting` は bool を持てないので u32。

#include "common/clip_space.wgsl"

struct PolygonVertex {
    @builtin(position) position    : vec4<f32>,
    @location(0)       lit_diffuse : vec3<f32>,
};

@vertex
fn main( @location(0) a_position : vec4<f32>,
         @location(1) a_normal   : vec3<f32> ) -> PolygonVertex
{
    var out : PolygonVertex;
    out.position = mapray_clip_space( u_draw.u_obj_to_clip * a_position );

    if ( u_draw.u_lighting != 0u ) {
        let normal = normalize( ( u_draw.u_obj_to_view * vec4<f32>( a_normal, 0.0 ) ).xyz );
        out.lit_diffuse = vec3<f32>( dot( normal, u_draw.u_light_dir ) );
    }
    else {
        out.lit_diffuse = vec3<f32>( 1.0 );
    }
    return out;
}
