// 幅のある線分 (頂点シェーダ)
//

#include "common/clip_space.wgsl"

struct LineVertex {
    @builtin(position) position : vec4<f32>,
#ifdef PATH
    @location(0)       length   : f32,
#endif // PATH
};

fn offset( cpos : vec4<f32>, a_direction : vec3<f32>, a_where : vec2<f32> ) -> vec2<f32>
{
    var p = cpos;
    p.y *= u_draw.u_sparam.z;   // 画面空間に変換
    var d = u_draw.u_obj_to_clip * vec4<f32>( a_direction, 0.0 );
    d.y *= u_draw.u_sparam.z;   // 画面空間に変換

    let ds = normalize( p.w * d.xy - d.w * p.xy );
    let wt = a_where * u_draw.u_thickness;
    return mat2x2<f32>( vec2<f32>( ds.x, ds.y ), vec2<f32>( -ds.y, ds.x ) ) * wt;
}

@vertex
fn main( @location(0) a_position  : vec4<f32>,
         @location(1) a_direction : vec3<f32>,
         @location(2) a_where     : vec2<f32>,
#ifdef PATH
         @location(3) a_length    : f32,
#endif // PATH
         ) -> LineVertex
{
    var clip = u_draw.u_obj_to_clip * a_position;
    clip = vec4<f32>( clip.xy + offset( clip, a_direction, a_where ) * u_draw.u_sparam.xy * clip.w,
                      clip.zw );

    var out : LineVertex;
    out.position = mapray_clip_space( clip );
#ifdef PATH
    out.length   = a_length;
#endif // PATH
    return out;
}
