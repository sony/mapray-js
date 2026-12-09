// テキスト (フラグメントシェーダ、頂点色つき)

@fragment
fn main( @location(0) v_texcoord : vec2<f32>,
         @location(1) v_color    : vec4<f32> ) -> @location(0) vec4<f32>
{
    let level = textureSample( u_image, u_image_sampler, v_texcoord ).w;   // 輝度
    let alpha = v_color.w * level * u_draw.u_trans_factor;
    return vec4<f32>( v_color.xyz * u_view.u_display_to_scene, alpha );
}
