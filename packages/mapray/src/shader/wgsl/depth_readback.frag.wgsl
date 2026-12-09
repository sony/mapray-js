// 同期読み出し用に深度を RGB に詰める。
//
// キャンバス経由の同期読み出し用に、深度を 24 ビット固定小数点で RGB の各 8 ビットに格納する。
// `PickTool.readDepth` で元の深度へ変換する。

@fragment
fn main() -> @location(0) vec4<f32>
{
    let fdepth = textureSampleLevel( u_sampler, u_sampler_sampler, vec2<f32>( 0.5, 0.5 ), 0 );

    // f32 の刻みが 1.0 になる範囲では、0.5 を加えると次の整数に丸められる場合がある。
    // 1 LSB の誤差を避けるため、直接 round() を使う。
    let scaled = round( clamp( fdepth, 0.0, 1.0 ) * 16777215.0 );
    let r = floor( scaled / 65536.0 );
    let g = floor( ( scaled - r * 65536.0 ) / 256.0 );
    let b = scaled - r * 65536.0 - g * 256.0;

    return vec4<f32>( r / 255.0, g / 255.0, b / 255.0, 1.0 );
}
