import type { Vector3 } from "./GeoMath";


/**
 * 破線の配列の要素数の上限
 * @internal
 */
export const MAX_DASH_ELEMENTS = 16;


/**
 * 破線の模様として有効な配列か
 *
 * 要素数が上限以下で、要素が 0 以上の数であり、空か、正規化した配列の 1 周期の長さが float32 で正の有限の数なら有効。
 *
 * @internal
 */
export function isValidDash( value: unknown ): boolean
{
    if ( !Array.isArray( value ) || value.length > MAX_DASH_ELEMENTS ) {
        return false;
    }
    let sum = 0;
    for ( const v of value as unknown[] ) {
        if ( typeof v !== "number" || !( v >= 0 ) ) {
            return false;
        }
        sum += v;
    }
    if ( value.length === 0 ) {
        return true;
    }
    const cycle = Math.fround( value.length % 2 === 1 ? 2 * sum : sum );
    return cycle > 0 && Number.isFinite( cycle );
}


/**
 * 破線で描く配列か
 *
 * 空でない有効な配列なら破線で描く。空の配列は実線である。
 *
 * @internal
 */
export function isDashedPattern( dash: readonly number[] ): boolean
{
    return dash.length > 0 && isValidDash( dash );
}


/**
 * 描ける破線の配列を正規化する
 *
 * 奇数個の配列は 2 回繰り返して偶数個にする。
 *
 * @internal
 */
export function normalizeDash( dash: readonly number[] ): number[]
{
    return ( dash.length % 2 === 1 ) ? [ ...dash, ...dash ] : [ ...dash ];
}


/**
 * 正規化した破線の配列の、周期の始めから各要素の終わりまでの長さ
 *
 * シェーダの vec4[8] に渡すので、要素数は 2 * MAX_DASH_ELEMENTS に揃え、余りは周期の長さで埋める。
 *
 * @internal
 */
export function dashEnds( dash: readonly number[] ): Float32Array
{
    const ends = new Float32Array( 2 * MAX_DASH_ELEMENTS );
    let sum = 0;
    for ( let i = 0; i < dash.length; ++i ) {
        sum += dash[i];
        ends[i] = sum;
    }
    ends.fill( sum, dash.length );
    return ends;
}


/**
 * 破線の 1 周期の長さ
 *
 * @internal
 */
export function dashCycle( dash: readonly number[] ): number
{
    return dash.reduce( ( sum, v ) => sum + v, 0 );
}


/**
 * 破線を描くときのプリミティブのプロパティ
 *
 * @internal
 */
export interface DashProperties {
    dash_ends: Float32Array;
    dash_cycle: number;
    dash_count: number;
    dash_gap_color: Vector3 | null;
    dash_gap_opacity: number;
}
