// 幅のある線分 (頂点シェーダ、ボリューム用)。
// `u_start_arrow` / `u_end_arrow` は bool を持てないので u32。

#include "common/clip_space.wgsl"

struct Line2Vertex {
    @builtin(position) position            : vec4<f32>,
    @location(0)       start_normal        : vec4<f32>,
    @location(1)       end_normal          : vec4<f32>,
    @location(2)       right_normal        : vec4<f32>,
    @location(3)       start_aligne_normal : vec4<f32>,
    @location(4)       end_aligne_normal   : vec4<f32>,
    @location(5)       progress            : vec2<f32>,
    @location(6)       width               : f32,
    @location(7)       pixel_step          : f32,
#ifdef PATH
    @location(8)       length              : vec2<f32>,
#endif // PATH
};


#include "line2_plane.wgsl"


@vertex
fn main( @location(0) a_position     : vec4<f32>,
         @location(1) a_start_center : vec3<f32>,
         @location(2) a_end_center   : vec3<f32>,
         @location(3) a_start_normal : vec3<f32>,
         @location(4) a_end_normal   : vec3<f32>,
         @location(5) a_right_normal : vec3<f32>,
         @location(6) a_progress     : vec2<f32>,
         @location(7) a_line_side    : f32,
#ifdef PATH
         @location(8) a_length       : vec2<f32>,
#endif // PATH
         ) -> Line2Vertex
{
    var positionVC = u_draw.u_obj_to_view * a_position;

    let start_centerVC = u_draw.u_obj_to_view * vec4<f32>( a_start_center, 1.0 );
    let end_centerVC   = u_draw.u_obj_to_view * vec4<f32>( a_end_center, 1.0 );

    let start_normalVC = u_view.u_gocs_to_view * vec4<f32>( a_start_normal, 0.0 );
    let end_normalVC   = u_view.u_gocs_to_view * vec4<f32>( a_end_normal, 0.0 );
    let right_normalVC = u_view.u_gocs_to_view * vec4<f32>( a_right_normal, 0.0 );

    var out : Line2Vertex;
    out.start_normal = vec4<f32>( start_normalVC.xyz,
                                  -dot( start_normalVC.xyz, start_centerVC.xyz ) );
    out.end_normal   = vec4<f32>( end_normalVC.xyz,
                                  -dot( end_normalVC.xyz, end_centerVC.xyz ) );
    out.right_normal = vec4<f32>( right_normalVC.xyz,
                                  -dot( right_normalVC.xyz, start_centerVC.xyz ) );

    let start_aligne = normalize( cross( cross( out.right_normal.xyz, out.start_normal.xyz ),
                                         out.right_normal.xyz ) );
    let end_aligne   = normalize( cross( cross( out.right_normal.xyz, out.end_normal.xyz ),
                                         out.right_normal.xyz ) );
    out.start_aligne_normal = vec4<f32>( start_aligne, -dot( start_aligne, start_centerVC.xyz ) );
    out.end_aligne_normal   = vec4<f32>( end_aligne,   -dot( end_aligne,   end_centerVC.xyz ) );

    let start_distance = getPlaneDistance( out.start_normal, positionVC.xyz );
    let end_distance   = getPlaneDistance( out.end_normal,   positionVC.xyz );

    let n_dir = normalize( end_centerVC.xyz - start_centerVC.xyz );
    var correct = n_dir;
    if ( start_distance < end_distance ) { correct = -n_dir; }
    positionVC = vec4<f32>( positionVC.xyz + correct * abs( positionVC.z ) * u_draw.u_pixel_step,
                            positionVC.w );

    var face_normal = -out.end_normal.xyz;
    if ( start_distance < end_distance ) { face_normal = out.start_normal.xyz; }
    let width_dir = normalize( cross( face_normal, cross( out.right_normal.xyz, face_normal ) ) );

    out.width = u_draw.u_thickness.y;
    let meter_width = abs( positionVC.z ) * u_draw.u_pixel_step * out.width
                    / dot( width_dir, out.right_normal.xyz );
    var offset = normalize( width_dir ) * meter_width * a_line_side;

    if ( u_draw.u_start_arrow != 0u || u_draw.u_end_arrow != 0u ) {
        out.width *= 2.0;
        offset *= 2.0;
    }
    positionVC = vec4<f32>( positionVC.xyz + offset, positionVC.w );

    var plane = out.start_normal;
    if ( start_distance < end_distance ) { plane = out.end_normal; }
    let dist = getPlaneDistance( plane, positionVC.xyz );
    if ( dist < 0.0 ) {
        positionVC = vec4<f32>( positionVC.xyz + plane.xyz * -dist, positionVC.w );
    }

    out.position   = mapray_clip_space( u_view.u_view_to_clip * positionVC );
    out.progress   = a_progress;
    out.pixel_step = u_draw.u_pixel_step;
#ifdef PATH
    out.length     = a_length;
#endif // PATH
    return out;
}
