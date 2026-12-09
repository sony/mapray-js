// 雲 (フラグメントシェーダ)。

#include "common/ldr_output.wgsl"

@fragment
fn main( @location(0) v_light : f32,
         @location(1) v_level : f32 ) -> @location(0) vec4<f32>
{
    let color = textureSample( u_image, u_image_sampler, vec2<f32>( v_level, 0.5 ) );
    // 透明なテクセルではゼロ除算を避ける。NaN を渡すとブレンド結果が GPU によって変わる。
    var inv_a = 0.0;
    if ( color.a > 1e-4 ) { inv_a = 1.0 / color.a; }

    var rgb = color.rgb * inv_a * v_light * u_ldr.u_inv_ldr_exposure;
    if ( u_ldr.u_ldr_output != 0u ) {
        rgb = mapray_ldr_tonemap( rgb );
    }
    return vec4<f32>( rgb, color.a );
}
