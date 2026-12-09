// SymbolLayer の通常アイコン (フラグメントシェーダ)

#include "vectile/symbol_vertex.wgsl"

@fragment
fn main( in : SymbolVertex ) -> @location(0) vec4<f32>
{
    let color = textureSample( u_image, u_image_sampler, in.texcoord );

    // 混合は C = Cs + (1 - As) Cd を前提
    return vec4<f32>( color.rgb * color.a * u_view.u_display_to_scene, color.a ) * u_draw.u_opacity;
}
