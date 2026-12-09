// テキスト (フラグメントシェーダ)

@fragment
fn main( @location(0) v_texcoord : vec2<f32> ) -> @location(0) vec4<f32>
{
    let color = textureSample( u_image, u_image_sampler, v_texcoord );
    return vec4<f32>( color.xyz * u_view.u_display_to_scene, color.w * u_draw.u_trans_factor );
}
