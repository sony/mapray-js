// 計算式は bloom_extract.frag に合わせる。

@fragment
fn main( @location(0) v_texcoord : vec2<f32> ) -> @location(0) vec4<f32>
{
    // 無限大を有限値に丸め、後続の除算で NaN が発生するのを防ぐ。
    let color = clamp( textureSampleLevel( u_hdr_texture, u_hdr_texture_sampler, v_texcoord, 0.0 ).rgb,
                       vec3<f32>( -MAPRAY_FP16_MAX ), vec3<f32>( MAPRAY_FP16_MAX ) );
    let brightness = dot( color, MAPRAY_LUMA_WEIGHTS );

    // 閾値付近の輝度をなめらかに変化させる。
    let knee = u_post.u_threshold * u_post.u_soft_knee;
    var soft = brightness - u_post.u_threshold + knee;
    soft = clamp( soft, 0.0, 2.0 * knee );
    soft = soft * soft / ( 4.0 * knee + 1e-5 );

    let contribution = max( soft, brightness - u_post.u_threshold ) / max( brightness, 1e-5 );
    return vec4<f32>( color * ( max( contribution, 0.0 ) * u_post.u_output_scale ), 1.0 );
}
