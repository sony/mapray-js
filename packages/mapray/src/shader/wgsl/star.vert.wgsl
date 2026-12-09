// 恒星 (頂点シェーダ)
//
// star.vert の WGSL 実装。`gl_PointSize` の代わりに common/point_sprite で四角形へ展開する。

#include "common/point_sprite.wgsl"

struct StarVertex {
    @builtin(position) position : vec4<f32>,
    @location(0)       color    : vec3<f32>,
    @location(1)       coord    : vec2<f32>,   // gl_PointCoord 相当
};

@vertex
fn main( @builtin(vertex_index) vi : u32,
         @location(0) a_position : vec3<f32>,
         @location(1) a_color    : vec3<f32>,
         @location(2) a_rank     : f32 ) -> StarVertex
{
    let star_position = a_position * MAPRAY_PARSEC_M;
    let clip = u_draw.u_gocs_to_clip * u_draw.u_longitude_matrix * vec4<f32>( star_position, 1.0 );

    let size = clamp( a_rank * u_draw.u_scale, 2.0, 100.0 );
    let sprite = mapray_point_sprite( vi, clip, size, u_view.u_viewport_size );

    var out : StarVertex;
    out.position = sprite.position;
    out.coord    = sprite.coord;
    out.color    = a_color * u_ldr.u_inv_ldr_exposure;
    return out;
}
