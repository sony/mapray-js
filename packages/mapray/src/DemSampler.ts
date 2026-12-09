import { Area } from "./AreaUtil";


/**
 * DEM サンプラー
 */
interface DemSampler<T = number>  {

    /**
     * 標高値をサンプル
     *
     * @param x - X 座標
     * @param y - Y 座標
     *
     * @returns  標高値 (メートル)
     */
    sample( x: number, y: number ): T;


    /**
     * 連続する4つの標高値をサンプル
     *
     * @param x - X 座標
     * @param y - Y 座標
     * @param w - X 座標幅
     * @param h - Y 座標幅
     *
     * @returns  標高値 (メートル)の配列
     */
    sampleQuad( x: number, y: number, w: number, h: number, dst: Quad<T> ): Quad<T>;

}



/**
 * DEM Binary サンプラー
 *
 * DEM Binary のデータをサンプルするために使用する。
 *
 * インスタンスは {@link DemBinary.newSampler} により作成する。
 *
 * @see {@link DemBinary}, {@link DemSamplerLinear}, {@link DemSamplerNearest}
 */
abstract class DemBinarySampler<T> implements DemSampler<T> {

    protected _sx: number;
    protected _sy: number;

    protected _ox: number;
    protected _oy: number;

    protected _get_value_func: ( u: number, v: number ) => T;
    protected _max:   number;


    /**
     * @param area  DEM 領域
     * @param ρ    DEM バイナリの解像度の指数
     * @param get_value_func 値を取得するためのコールバック関数
     */
    protected constructor( area: Area, ρ: number,
                           cs: DemSampler.CoordinateSystem,
                           get_value_func: ( u: number, v: number ) => T )
    {
        this._get_value_func = get_value_func;

        const c = 1 << ρ;                     // 画素数
        this._max   = c;

        switch ( cs ) {
            case DemSampler.CoordinateSystem.MERCATOR: {
                const p = Math.pow( 2, area.z - 1 );  // 2^(ze-1)
                this._sx    =  p / Math.PI * c;
                this._sy    = -this._sx;
                this._ox    = ( p - area.x ) * c;
                this._oy    = ( p - area.y ) * c;
                break;
            }
            case DemSampler.CoordinateSystem.ALCS: {
                const p = Math.pow( 2, area.z );  // 2^(z)
                this._sx    = p * c;
                this._sy    = this._sx;
                this._ox    = -area.x * c;
                this._oy    = -area.y * c;
                break;
            }
        }
    }


    protected getValue( u: number, v: number ): T
    {
        return this._get_value_func( u, v );
    }


    abstract sample( x: number, y: number ): T;


    abstract sampleQuad( x: number, y: number, w: number, h: number, dst: Quad<T> ): Quad<T>;

}


/**
 * DemSampler を取得することができるオブジェクト。
 */
interface DemSamplerProvider {

    /**
     * 最適なサンプラーを取得
     *
     * 指定した間隔の格子点でのみ値にアクセスする場合に、線形補間サンプラー、最近傍サンプラーのうちより適切なサンプラーを返します。
     * `z` を指定した場合、全体を `2^z` 分割した間隔の値にしかアクセスしないことを意味する。
     *
     * @param z Z レベル（分割数）
     * @param cs 座標系
     */
    newSampler( z: number, cs?: DemSampler.CoordinateSystem ): DemSampler;

    /**
     * 線形補間を行うサンプラーを取得
     * @param cs 座標系
     */
    newLinearSampler( cs?: DemSampler.CoordinateSystem ): DemSampler;
}


namespace DemSampler {


/**
 * 座標系
 */
export const enum CoordinateSystem {

    /**
     * 単位球メルカトル図法
     */
    MERCATOR = "@@_DemSampler.CoordinateSystem.MERCATOR",

    /**
     * タイル座標
     */
    ALCS = "@@_DemSampler.CoordinateSystem.ALCS",
}


/**
 * Nan値の補間方法
 */
export const enum NanInterpolationType {

    /**
     * NaN値を考慮しない
     *
     * NaN値が含まれない場合に利用する。
     */
    NONE = "@@_DemSampler.NanInterpolationType.NONE",

    /**
     * 境界線を斜め方向にする
     *
     * ```text
     * n---*---v
     * | .'    |
     * *'      |
     * |       |
     * v-------v
     * ```
     */
    DIAGONAL = "@@_DemSampler.NanInterpolationType.DIAGONAL",

    /**
     * 境界線を直交方向にする
     *
     * ```text
     * n---*---v
     * |   |   |
     * *---'   |
     * |       |
     * v-------v
     * ```
     */
    ORTHOGONAL = "@@_DemSampler.NanInterpolationType.ORTHOGONAL",
}


} // namespace DemSampler


/**
 * Quad タイプ
 */
export type Quad<T> = [top_left: T, top_right: T, bottom_left: T, bottom_right: T];


/**
 * Rangeタイプ
 */
export type Range<T = number> = [min: T, max: T];


/**
 * NaN 含有状態
 *
 * 領域のサンプルデータにおける NaN の含有状態を表す。
 */
export enum NanState {

    /**
     * 全点が通常の値
     */
    NO_NAN,

    /**
     * 全点が NaN の値
     */
    ALL_NAN,

    /**
     * 通常の値と NaN が混ざった状態
     */
    PARTIAL_NAN
}


/**
 * PixelInfo
 */
export type PixelInfo = { range: Range, nan_state: NanState } | null;



export default DemSampler;
export { DemBinarySampler, DemSamplerProvider };
