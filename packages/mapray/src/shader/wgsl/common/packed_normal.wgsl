// WebGPU の頂点フォーマットには符号付き 10_10_10_2 がない。
// INT_2_10_10_10_REV の 4 バイトを uint32 で受け取り、FlakeMesh.unpackNormal と同じ式で展開する。

fn mapray_unpack_normal( packed : u32 ) -> vec3<f32>
{
    // 10 ビットの値を最上位ビットまで移動し、算術右シフトで符号拡張する。
    let qx = i32( packed << 22u ) >> 22u;
    let qy = i32( packed << 12u ) >> 22u;
    let qz = i32( packed <<  2u ) >> 22u;

    return max( vec3<f32>( f32( qx ), f32( qy ), f32( qz ) ) / 511.0, vec3<f32>( -1.0 ) );
}
