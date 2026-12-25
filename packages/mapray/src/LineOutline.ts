import type { Vector3 } from "./GeoMath";


/**
 * 描画用の線の縁取り
 *
 * 値は {@link normalizeLineOutline} で描ける値にしたもの。
 *
 * @internal
 */
export interface LineOutlineProperties {

    /** 片側の縁取りの幅 (画素)。0 以上 */
    readonly outline_width: number;

    readonly outline_color: Vector3;
}


/**
 * 線の縁取りを描ける値にする
 *
 * float32 で有限でない値と負の縁取りの幅は 0 (縁取りなし) として扱う。縁取りが無いときは undefined を返す。
 *
 * シェーダの variant とパスの数は、この結果で決める。
 *
 * @internal
 */
export function normalizeLineOutline( outline_width: number, outline_color: Vector3 ): LineOutlineProperties | undefined
{
    if ( !( Number.isFinite( Math.fround( outline_width ) ) && outline_width > 0 ) ) {
        return undefined;
    }

    return {
        outline_width,
        outline_color,
    };
}


/**
 * 縁取りの帯だけを描くパス (`line_pass` プロパティの値)
 *
 * `line_pass` が無いときは 1 パスで全体を描く。
 *
 * @internal
 */
export const LINE_PASS_BAND = 1;


/**
 * 縁取りの帯以外だけを描くパス (`line_pass` プロパティの値)
 *
 * @internal
 */
export const LINE_PASS_CORE = 2;
