// 計算式は bloom_blur.frag に合わせる。

// 13 タップのガウスフィルタの重み (σ ≈ 2)。合計は 1。
const BLOOM_WEIGHTS = array<f32,7>(
    0.1954178, 0.1735633, 0.1214094, 0.0665357, 0.0286285, 0.0097127, 0.0024282
);

@fragment
fn main( @location(0) v_texcoord : vec2<f32> ) -> @location(0) vec4<f32>
{
    var weights = BLOOM_WEIGHTS;
    let step_offset = u_post.u_texel_size * u_post.u_direction * u_post.u_radius;
    var result = textureSampleLevel( u_source_texture, u_source_texture_sampler,
                                     v_texcoord, 0.0 ).rgb * weights[0];

    for ( var i : i32 = 1; i < 7; i = i + 1 ) {
        let offset = step_offset * f32( i );
        result += textureSampleLevel( u_source_texture, u_source_texture_sampler,
                                      v_texcoord + offset, 0.0 ).rgb * weights[i];
        result += textureSampleLevel( u_source_texture, u_source_texture_sampler,
                                      v_texcoord - offset, 0.0 ).rgb * weights[i];
    }

    return vec4<f32>( result, 1.0 );
}
