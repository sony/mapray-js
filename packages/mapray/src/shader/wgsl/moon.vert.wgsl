// 月 (頂点シェーダ)。
// 頂点シェーダでは画面座標の微分を使えないため、LUT のミップレベルを明示する。

#include "common/clip_space.wgsl"

#ifndef MASK_MOON
#include "common/disc_transmittance.wgsl"
#include "common/sigmoid.wgsl"
#endif


struct MoonVertex {
    @builtin(position) position : vec4<f32>,
#ifndef MASK_MOON
    @location(0)       color    : vec4<f32>,
    @location(1)       texcoord : vec2<f32>,
#endif
};

@vertex
fn main( @location(0) a_position : vec3<f32>,
         @location(1) a_texcoord : vec2<f32> ) -> MoonVertex
{
    let m = u_draw.u_moon_matrix;
    let moon = mat3x3<f32>( m[0].xyz, m[1].xyz, m[2].xyz ) * a_position;

    var out : MoonVertex;
    out.position = mapray_clip_space( u_draw.u_billboard_matrix * vec4<f32>( moon, 1.0 ) );

#ifndef MASK_MOON
    var t_moon = vec3<f32>( 1.0 );
    if ( u_sun_disc.u_atmosphere_lut_ready != 0u ) {
        let zenith      = normalize( u_view.u_camera_position );
        let view_height = max( u_sun_disc.u_camera_height_km, u_sun_disc.u_bottom_radius_km );
        let cos_zenith  = clamp( dot( zenith, u_view.u_moon_direction ), -1.0, 1.0 );
        t_moon = disc_transmittance( view_height, cos_zenith );
    }

    // lighting (月面の昼夜境界)
    let moon_light = sigmoid( MAPRAY_TERMINATOR_SIGMOID_GAIN, dot( u_view.u_sun_direction, normalize( moon ) ) );
    out.color    = vec4<f32>( t_moon * ( moon_light * u_draw.u_disc_radiance ), 1.0 );
    out.texcoord = a_texcoord;
#endif

    return out;
}
