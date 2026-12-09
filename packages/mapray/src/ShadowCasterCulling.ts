import type { Vector3, Vector4, Matrix } from "./GeoMath";


/**
 * シャドウキャスタが各カスケードのシャドウマップに寄与しうるかのカリング判定
 *
 * 判定はライトクリップ空間 (NDC) で行う。`to_clip` はキャスタのローカル座標系からライトクリップ空間への変換行列
 * (`lightViewProj`、または `lightViewProj * local_to_gocs`) である。正射影とアフィン変換の合成もアフィン変換 (最下行が `0, 0, 0, 1`) となるため、
 * AABB および OBB の中心とハーフエクステント (半サイズ) をそのまま線形変換できる。カスケードの視体積は NDC の `[-1, 1]^3` に対応する。
 *
 * 光源は平行光であり、ライトクリップ空間では +Z 方向 (NDC の `z = -1` が光源側、`+1` が受光側) に進む。
 * カスケードの視体積より光源側にあるオブジェクトも視体積内へ影を落とすため、X・Y は視体積の範囲で判定し、Z は光源側 (`z < -1`) を開放して
 * 受光側 (`z > +1`) へ完全に外れたオブジェクトのみをカリングする。これによりシャドウマップへの描画結果を変えることなく不要なドローコールを省く。
 *
 * @internal
 */
namespace ShadowCasterCulling {

/**
 * カリング境界のマージン (NDC 単位)。
 *
 * カスケードの `lightViewProj` は `Float32Array` で保持され (GPU uniform と同一値)、
 * GOCS の大きな座標値との積で境界近傍に微小な浮動小数点丸め誤差が生じうる。判定境界を
 * わずかに外側へ広げることで、GPU 上では描画されるオブジェクトが誤ってカリングされるのを防ぐ。
 */
export const NDC_MARGIN = 1.0e-3;

/**
 * AABB がカスケードのシャドウマップに寄与しうるかを判定する。
 *
 * @param to_clip  AABB の座標系 → ライトクリップ空間のアフィン変換行列 (列優先)
 * @param cx  AABB の中心 X
 * @param cy  AABB の中心 Y
 * @param cz  AABB の中心 Z
 * @param ex  AABB のハーフエクステント X (>= 0)
 * @param ey  AABB のハーフエクステント Y (>= 0)
 * @param ez  AABB のハーフエクステント Z (>= 0)
 *
 * @returns 寄与しうる場合は `true` (描画が必要)、寄与しない場合は `false`
 */
export function aabbAffectsCascade( to_clip: Matrix,
                                    cx: number, cy: number, cz: number,
                                    ex: number, ey: number, ez: number ): boolean
{
    const m = to_clip;

    // NDC での中心座標 (アフィン変換のため w = 1)
    const nx = m[0]*cx + m[4]*cy + m[ 8]*cz + m[12];
    const ny = m[1]*cx + m[5]*cy + m[ 9]*cz + m[13];
    const nz = m[2]*cx + m[6]*cy + m[10]*cz + m[14];

    // NDC 各軸での投影半径 (絶対値行列 × ハーフエクステント)
    const rx = Math.abs( m[0] )*ex + Math.abs( m[4] )*ey + Math.abs( m[ 8] )*ez;
    const ry = Math.abs( m[1] )*ex + Math.abs( m[5] )*ey + Math.abs( m[ 9] )*ez;
    const rz = Math.abs( m[2] )*ex + Math.abs( m[6] )*ey + Math.abs( m[10] )*ez;

    const limit = 1.0 + NDC_MARGIN;

    // X/Y: カスケード視体積の範囲外なら寄与しない (平行光のため光線は Z 軸に平行)
    if ( nx - rx > limit || nx + rx < -limit ) return false;
    if ( ny - ry > limit || ny + ry < -limit ) return false;

    // Z: 受光側 (far, NDC z = +1) を完全に超えたもののみ除外する。
    //    光源側 (NDC z < -1) は視体積内へ影を落とすためカリングしない。
    if ( nz - rz > limit ) return false;

    return true;
}


/**
 * OBB (中心 + 3 本のハーフ軸ベクトル) がカスケードのシャドウマップに寄与しうるかを判定する。
 *
 * 3D Tiles のバウンディングボリューム (GOCS の OBB) 用。判定条件は
 * {@link aabbAffectsCascade} と同じ。
 *
 * @param to_clip  OBB の座標系 → ライトクリップ空間のアフィン変換行列 (列優先)
 * @param cx  OBB の中心 X
 * @param cy  OBB の中心 Y
 * @param cz  OBB の中心 Z
 * @param h0  ハーフ軸ベクトル 0
 * @param h1  ハーフ軸ベクトル 1
 * @param h2  ハーフ軸ベクトル 2
 *
 * @returns 寄与しうる場合は `true` (描画が必要)、寄与しない場合は `false`
 */
export function obbAffectsCascade( to_clip: Matrix,
                                   cx: number, cy: number, cz: number,
                                   h0: Vector3, h1: Vector3, h2: Vector3 ): boolean
{
    const m = to_clip;

    // NDC での中心座標 (アフィン変換のため w = 1)
    const nx = m[0]*cx + m[4]*cy + m[ 8]*cz + m[12];
    const ny = m[1]*cx + m[5]*cy + m[ 9]*cz + m[13];
    const nz = m[2]*cx + m[6]*cy + m[10]*cz + m[14];

    // NDC 各軸での投影半径 = Σ |NDC 軸の行ベクトル · ハーフ軸ベクトル|
    const rx = Math.abs( m[0]*h0[0] + m[4]*h0[1] + m[ 8]*h0[2] )
             + Math.abs( m[0]*h1[0] + m[4]*h1[1] + m[ 8]*h1[2] )
             + Math.abs( m[0]*h2[0] + m[4]*h2[1] + m[ 8]*h2[2] );
    const ry = Math.abs( m[1]*h0[0] + m[5]*h0[1] + m[ 9]*h0[2] )
             + Math.abs( m[1]*h1[0] + m[5]*h1[1] + m[ 9]*h1[2] )
             + Math.abs( m[1]*h2[0] + m[5]*h2[1] + m[ 9]*h2[2] );
    const rz = Math.abs( m[2]*h0[0] + m[6]*h0[1] + m[10]*h0[2] )
             + Math.abs( m[2]*h1[0] + m[6]*h1[1] + m[10]*h1[2] )
             + Math.abs( m[2]*h2[0] + m[6]*h2[1] + m[10]*h2[2] );

    const limit = 1.0 + NDC_MARGIN;

    if ( nx - rx > limit || nx + rx < -limit ) return false;
    if ( ny - ry > limit || ny + ry < -limit ) return false;
    if ( nz - rz > limit ) return false;

    return true;
}


/**
 * 視錐台外から視錐台内へ影を落とすシャドウキャスタを包含するよう拡張した視体積 (ビュー空間の 6 平面) を求める。
 *
 * カメラ視錐台の far 平面をシャドウの最大距離に置き換え、視体積全体を光源方向へ
 * `max_height / tan(太陽高度角)` (上限 `far`) だけスイープした凸多面体の外接平面を求める。
 * スイープによって新たに生じる側面は省略するため、厳密なスイープ体積より広い保守的な判定体積となる。
 *
 * @param planes      カメラ視錐台の平面配列 `[near, far, left, right, bottom, top]` (ビュー空間、内向き単位法線)
 * @param far         シャドウの最大描画距離 (m)
 * @param to_light    光源方向の単位ベクトル (ビュー空間)
 * @param sin_elev    視点位置の局所水平面に対する太陽高度角の正弦 (0 以下の場合はスイープ距離を `far` とする)
 * @param max_height  想定するシャドウキャスタの最大高さ (m)
 * @param dst         書き込み先の平面配列 (6 枚)
 * @returns `dst`
 */
export function expandCasterVolume( planes: readonly Vector4[], far: number, to_light: Vector3,
                                    sin_elev: number, max_height: number, dst: Vector4[] ): Vector4[]
{
    for ( let i = 0; i < 6; ++i ) {
        const p = planes[i], q = dst[i];
        q[0] = p[0]; q[1] = p[1]; q[2] = p[2]; q[3] = p[3];
    }
    dst[1][0] = 0; dst[1][1] = 0; dst[1][2] = 1; dst[1][3] = far;

    const tan_elev = sin_elev / Math.sqrt( Math.max( 1 - sin_elev * sin_elev, 1e-12 ) );
    const sweep = ( sin_elev <= 0 ) ? far : Math.min( max_height / tan_elev, far );

    // 内向き法線 n の平面は、スイープ方向 s に対して n·s < 0 のとき、スイープによって平面の表側から裏側へ張り出す分だけ外側へ移動する
    for ( let i = 0; i < 6; ++i ) {
        const q = dst[i];
        const ns = q[0] * to_light[0] + q[1] * to_light[1] + q[2] * to_light[2];
        if ( ns < 0 ) q[3] -= sweep * ns;
    }
    return dst;
}


/**
 * カリング件数の集計先 (DebugStats 可視化用)
 */
export interface Counters {

    /** カスケード錐台カリングでスキップされた draw 数 */
    culled: number;

}

}


export default ShadowCasterCulling;
