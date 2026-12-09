// 計算式は bloom_upsample.frag に合わせる。

@fragment
fn main( @location(0) v_texcoord : vec2<f32> ) -> @location(0) vec4<f32>
{
    let t = u_post.u_source_texel * u_post.u_radius;
    let uv = v_texcoord;

    var s = textureSampleLevel( u_source_texture, u_source_texture_sampler, uv, 0.0 ).rgb * 4.0;
    s += ( textureSampleLevel( u_source_texture, u_source_texture_sampler, uv + vec2<f32>( -t.x, 0.0 ), 0.0 ).rgb
         + textureSampleLevel( u_source_texture, u_source_texture_sampler, uv + vec2<f32>(  t.x, 0.0 ), 0.0 ).rgb
         + textureSampleLevel( u_source_texture, u_source_texture_sampler, uv + vec2<f32>( 0.0, -t.y ), 0.0 ).rgb
         + textureSampleLevel( u_source_texture, u_source_texture_sampler, uv + vec2<f32>( 0.0,  t.y ), 0.0 ).rgb ) * 2.0;
    s +=   textureSampleLevel( u_source_texture, u_source_texture_sampler, uv + vec2<f32>( -t.x, -t.y ), 0.0 ).rgb
         + textureSampleLevel( u_source_texture, u_source_texture_sampler, uv + vec2<f32>(  t.x, -t.y ), 0.0 ).rgb
         + textureSampleLevel( u_source_texture, u_source_texture_sampler, uv + vec2<f32>( -t.x,  t.y ), 0.0 ).rgb
         + textureSampleLevel( u_source_texture, u_source_texture_sampler, uv + vec2<f32>(  t.x,  t.y ), 0.0 ).rgb;

    return vec4<f32>( s * ( 1.0 / 16.0 ), 1.0 );
}
