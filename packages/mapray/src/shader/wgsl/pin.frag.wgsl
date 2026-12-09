// ピン (フラグメントシェーダ)

#include "pin_vertex.wgsl"

@fragment
fn main( in : PinVertex ) -> @location(0) vec4<f32>
{
    // textureSample は uniform control flow でしか呼べないので、分岐の前でサンプリングする
    let alpha = textureSample( u_image, u_image_sampler, in.texcoord ).w;   // 輝度

    if ( in.edge_dist < 0.0 ) {
        return vec4<f32>( in.border_color * u_view.u_display_to_scene, u_draw.u_trans_factor );
    }

    if ( in.maskcoord.x < 0.0 || 1.0 < in.maskcoord.x ) {
        return vec4<f32>( in.bg_color * u_view.u_display_to_scene, u_draw.u_trans_factor );
    }
    if ( in.maskcoord.y < 0.0 || 1.0 < in.maskcoord.y ) {
        return vec4<f32>( in.bg_color * u_view.u_display_to_scene, u_draw.u_trans_factor );
    }

    return vec4<f32>( ( in.fg_color * alpha + in.bg_color * ( 1.0 - alpha ) ) * u_view.u_display_to_scene,
                      u_draw.u_trans_factor );
}
