// 月 (フラグメントシェーダ)。
// マスク (MASK_MOON) は月の位置を黒で塗るだけなので、LDR 変換もしない。

#ifdef MASK_MOON
@fragment
fn main() -> @location(0) vec4<f32>
{
    return vec4<f32>( 0.0, 0.0, 0.0, 1.0 );
}
#else
#include "common/ldr_output.wgsl"

@fragment
fn main( @location(0) v_color    : vec4<f32>,
         @location(1) v_texcoord : vec2<f32> ) -> @location(0) vec4<f32>
{
    var color = v_color * textureSample( u_image, u_image_sampler, v_texcoord );
    if ( u_ldr.u_ldr_output != 0u ) {
        color = vec4<f32>( mapray_ldr_tonemap( color.rgb ), color.a );
    }
    return color;
}
#endif
