// トーンマッピングと色変換を済ませた LDR の色を、キャンバスへそのままコピーする。

@fragment
fn main( @location(0) v_texcoord : vec2<f32> ) -> @location(0) vec4<f32>
{
    return textureSample( u_source_texture, u_source_texture_sampler, v_texcoord );
}
