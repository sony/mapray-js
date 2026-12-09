// 多角形 (頂点シェーダ、地表クランプ対応)
//
// polygon2.vert の WGSL 実装。`u_lighting` / `u_clamp_mode` は bool を持てないので u32。

#include "common/clip_space.wgsl"

#include "polygon2_vertex.wgsl"

@vertex
fn main( @location(0) a_position      : vec4<f32>,
         @location(1) a_normal        : vec3<f32>,
         @location(2) a_uv            : vec2<f32>,
#ifdef PRISM
         @location(3) a_top_or_bottom : f32,
#endif // PRISM
         ) -> Polygon2Vertex
{
    var view_pos = u_draw.u_obj_to_view * a_position;

    if ( u_draw.u_clamp_mode != 0u ) {
        let gocs_extrude_dir = vec4<f32>(
            -normalize( ( u_draw.u_obj_to_gocs * a_position ).xyz ), 0.0 );
#ifdef PRISM
        let extrude_dir = mix( vec4<f32>( 0.0 ),
                               u_view.u_gocs_to_view * gocs_extrude_dir,
                               vec4<f32>( a_top_or_bottom ) );
#else // PRISM
        // 角柱でないメッシュは押し出しの向きを持たない
        let extrude_dir = vec4<f32>( 0.0 );
#endif // PRISM
        let meter_per_pixel = u_draw.u_pixel_step * abs( view_pos.z );
        view_pos = vec4<f32>( view_pos.xyz + meter_per_pixel * extrude_dir.xyz, view_pos.w );
    }

    var out : Polygon2Vertex;
    out.position = mapray_clip_space( u_view.u_view_to_clip * view_pos );

    if ( u_draw.u_lighting != 0u ) {
        let normal = normalize( ( u_draw.u_obj_to_view * vec4<f32>( a_normal, 0.0 ) ).xyz );
        out.lit_diffuse = vec3<f32>( dot( normal, u_draw.u_light_dir ) );
    }
    else {
        out.lit_diffuse = vec3<f32>( 1.0 );
    }
    return out;
}
