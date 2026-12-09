// アイコン画像のピッキング用の ID 描画 (フラグメントシェーダ)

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

    return u_draw.u_rid;
}
