// tonemap_composite のトーンマップ曲線と固定露出を逆変換する。
// トーンマップの設定と逆変換関数を使うため、common/ldr_output.wgsl の後にインクルードする。

// 8 ビットの最大値より 1 段階低い値を上限にして、白の逆変換が発散するのを防ぐ。
const MAPRAY_TONEMAP_INVERSE_MAX = 254.0 / 255.0;


fn mapray_tonemap_inverse( display_rgb : vec3<f32> ) -> vec3<f32>
{
    if ( u_ldr.u_ldr_output != 0u ) {
        return display_rgb;
    }
    return mapray_tonemap_curve_inverse( display_rgb, MAPRAY_TONEMAP_INVERSE_MAX ) / max( u_ldr.u_ldr_exposure, 1e-4 );
}
