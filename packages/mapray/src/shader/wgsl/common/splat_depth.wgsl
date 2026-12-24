// splat の距離 (クリップの w) とシーンの深度の変換

/**
 * 距離を f16 の描画先へ重ねるときに w へ掛ける倍率
 *
 * f16 の上限 65504 をそのまま距離にすると 65 km より遠い splat の深度が手前に書かれる。f16 は浮動小数点なので
 * 2 の冪を掛けても相対精度は変わらず、1/256 なら地球の直径を超える約 16,000 km まで収まる。
 */
const MAPRAY_SPLAT_W_SCALE : f32 = 1.0 / 256.0;


/**
 * 距離の逆数を f16 の描画先へ重ねるときに 1/w へ掛ける倍率を、射影の z・w の行 p から求める
 *
 * 描く splat は w >= near なので、near / w は 1 を超えない。32768 を掛けると f16 の上限に収まり、
 * 薄く遠い splat でも f16 が相対精度を保つ 2^-14 を下回りにくい。
 */
fn mapray_splat_inv_w_scale( p : vec4<f32> ) -> f32
{
    let near = ( p.y + p.w ) / ( p.x + p.z );
    return near * 32768.0;
}


/**
 * w から深度 [0, 1] を求める
 *
 * p は射影の z・w の行 (z' = p.x·z + p.y、w = p.z·z + p.w)。ビューの z を戻し、GL 流の NDC の z を経て求める。
 */
fn mapray_splat_depth( w : f32, p : vec4<f32> ) -> f32
{
    let z_view = ( w - p.w ) / p.z;
    return ( ( p.x * z_view + p.y ) / w + 1.0 ) * 0.5;
}


/** 重ねた距離 (Σ 重み × w × MAPRAY_SPLAT_W_SCALE, Σ 重み) から、w の平均を求める */
fn mapray_splat_mean_w( acc : vec2<f32> ) -> f32
{
    return acc.x / acc.y / MAPRAY_SPLAT_W_SCALE;
}


/**
 * 重ねた距離の逆数 (Σ 重み / w × mapray_splat_inv_w_scale, Σ 重み) から、w の調和平均を求める
 *
 * 平均より手前の層に寄る。w の平均は、手前の層がほぼ不透明でも、透けて混ざる遠くの層に引かれて奥へずれる。
 */
fn mapray_splat_harmonic_w( acc : vec2<f32>, p : vec4<f32> ) -> f32
{
    // f16 の非正規化数を 0 にする GPU では、薄く遠い splat だけの画素で acc.x が 0 になりうる
    return acc.y * mapray_splat_inv_w_scale( p ) / max( acc.x, 1e-7 );
}
