// 画像アイコン (フラグメントシェーダ)

#include "image_icon_vertex.wgsl"

@fragment
fn main( in : IconVertex ) -> @location(0) vec4<f32>
{
    let tex_color = textureSample( u_image, u_image_sampler, in.texcoord );

    if ( tex_color.a <= u_draw.u_alpha_clip_threshold ) {
        discard;
    }

    if ( all( abs( tex_color.rgb - u_draw.u_mask_color ) < vec3<f32>( 0.00196078431 ) ) ) {
        discard;
    }

    return vec4<f32>( tex_color.xyz * u_view.u_display_to_scene, tex_color.w * u_draw.u_trans_factor );
}
