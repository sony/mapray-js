// 天の川 (フラグメントシェーダ)

#include "common/ldr_output.wgsl"

@fragment
fn main( @location(0) v_texcoord  : vec2<f32>,
         @location(1) v_intensity : vec4<f32> ) -> @location(0) vec4<f32>
{
    var color = textureSample( u_image, u_image_sampler, v_texcoord ) * v_intensity;
    if ( u_ldr.u_ldr_output != 0u ) {
        color = vec4<f32>( mapray_ldr_tonemap( color.rgb ), color.a );
    }
    return color;
}
