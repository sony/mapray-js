// 計算式は bloom_downsample.frag に合わせる。

@fragment
fn main( @location(0) v_texcoord : vec2<f32> ) -> @location(0) vec4<f32>
{
    let t = u_post.u_source_texel;
    let uv = v_texcoord;

    let a = textureSampleLevel( u_source_texture, u_source_texture_sampler, uv + t * vec2<f32>( -2.0,  2.0 ), 0.0 ).rgb;
    let b = textureSampleLevel( u_source_texture, u_source_texture_sampler, uv + t * vec2<f32>(  0.0,  2.0 ), 0.0 ).rgb;
    let c = textureSampleLevel( u_source_texture, u_source_texture_sampler, uv + t * vec2<f32>(  2.0,  2.0 ), 0.0 ).rgb;
    let d = textureSampleLevel( u_source_texture, u_source_texture_sampler, uv + t * vec2<f32>( -2.0,  0.0 ), 0.0 ).rgb;
    let e = textureSampleLevel( u_source_texture, u_source_texture_sampler, uv, 0.0 ).rgb;
    let f = textureSampleLevel( u_source_texture, u_source_texture_sampler, uv + t * vec2<f32>(  2.0,  0.0 ), 0.0 ).rgb;
    let g = textureSampleLevel( u_source_texture, u_source_texture_sampler, uv + t * vec2<f32>( -2.0, -2.0 ), 0.0 ).rgb;
    let h = textureSampleLevel( u_source_texture, u_source_texture_sampler, uv + t * vec2<f32>(  0.0, -2.0 ), 0.0 ).rgb;
    let i = textureSampleLevel( u_source_texture, u_source_texture_sampler, uv + t * vec2<f32>(  2.0, -2.0 ), 0.0 ).rgb;
    let j = textureSampleLevel( u_source_texture, u_source_texture_sampler, uv + t * vec2<f32>( -1.0,  1.0 ), 0.0 ).rgb;
    let k = textureSampleLevel( u_source_texture, u_source_texture_sampler, uv + t * vec2<f32>(  1.0,  1.0 ), 0.0 ).rgb;
    let l = textureSampleLevel( u_source_texture, u_source_texture_sampler, uv + t * vec2<f32>( -1.0, -1.0 ), 0.0 ).rgb;
    let m = textureSampleLevel( u_source_texture, u_source_texture_sampler, uv + t * vec2<f32>(  1.0, -1.0 ), 0.0 ).rgb;

    let down = e * 0.125
             + ( a + c + g + i ) * 0.03125
             + ( b + d + f + h ) * 0.0625
             + ( j + k + l + m ) * 0.125;

    return vec4<f32>( down, 1.0 );
}
