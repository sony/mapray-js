// 3D Tiles の地物スタイルを RGBA8 のテクスチャから読み取る。アルファ値が 0 の地物は非表示にする。
// 地物 ID とテクセルの対応は StyleTexture.ts の配置と揃える。

fn mapray_feature_style( style : texture_2d<f32>, feature_id : f32 ) -> vec4<f32>
{
    let fid = i32( feature_id + 0.5 );
    let w   = i32( textureDimensions( style ).x );
    return textureLoad( style, vec2<i32>( fid % w, fid / w ), 0 );
}
