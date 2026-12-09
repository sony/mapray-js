// KHR_texture_transform の UV 変換。2×2 の行列と平行移動量は呼び出し側で計算する。

fn tiles3d_transform_uv( uv : vec2<f32>, xform : vec4<f32>, offset : vec2<f32> ) -> vec2<f32>
{
    return vec2<f32>( dot( xform.xy, uv ), dot( xform.zw, uv ) ) + offset;
}
