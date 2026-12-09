// 雲 (頂点シェーダ)。

#include "common/clip_space.wgsl"
#include "common/sigmoid.wgsl"

const planet_factor = 637813.7;
const value_rate    = 255.0;

struct CloudVertex {
    @builtin(position) position : vec4<f32>,
    @location(0)       light    : f32,
    @location(1)       level    : f32,
};

@vertex
fn main( @location(0) a_position : vec3<f32>,
         @location(1) a_cloud    : vec2<f32> ) -> CloudVertex
{
    let atmosphere_position = a_position * planet_factor;

    var out : CloudVertex;
    out.position = mapray_clip_space( u_draw.u_gocs_to_clip * vec4<f32>( atmosphere_position, 1.0 ) );

    // 影面
    let cloud_vert_normal = normalize( atmosphere_position );
    let cloud_light = sigmoid( MAPRAY_TERMINATOR_SIGMOID_GAIN, dot( u_view.u_sun_direction, cloud_vert_normal ) );

    // from と to を合成
    let cloud_level1 = a_cloud.x / value_rate * ( 1.0 - u_draw.u_cloud_frame );
    let cloud_level2 = a_cloud.y / value_rate * u_draw.u_cloud_frame;
    let cloud_level  = clamp( cloud_level1 + cloud_level2, 0.0, 1.0 );

    // u_intensity で light の有無 (強度) を切り替え
    out.light = clamp( cloud_light + u_draw.u_intensity, 0.0, 1.0 );
    out.level = cloud_level * ( 1.0 - 2.0 * u_draw.u_margin ) + u_draw.u_margin;
    return out;
}
