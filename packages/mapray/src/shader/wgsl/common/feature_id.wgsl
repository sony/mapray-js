// ピック時に、地物 ID を下位バイトから順に RGBA8 に格納する。
// 入力が f32 のため、連続する整数を正確に表せる範囲は 2^24 まで。

fn mapray_encode_feature_id( id : f32 ) -> vec4<f32>
{
    let i = u32( round( id ) );
    return vec4<f32>( f32( i & 0xFFu ), f32( ( i >> 8u ) & 0xFFu ),
                      f32( ( i >> 16u ) & 0xFFu ), f32( ( i >> 24u ) & 0xFFu ) ) / 255.0;
}
