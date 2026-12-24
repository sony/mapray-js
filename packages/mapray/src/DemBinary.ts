import { Area } from "./AreaUtil";
import GeoMath from "./GeoMath";
import DemSampler, { DemSamplerProvider, Quad, PixelInfo, NanState } from "./DemSampler";
import DemSamplerLinear from "./DemSamplerLinear";
import DemSamplerNearest from "./DemSamplerNearest";
import DemSamplerPixelInfo from "./DemSamplerPixelInfo";
import AvgHeightMaps from "./AvgHeightMaps";
import DemUtil from "./DemUtil";


/**
 * DEM バイナリーデータ
 *
 * @see DemSampler
 */
class DemBinary implements Area, DemSamplerProvider {

    // from Area
    readonly z: number;
    readonly x: number;
    readonly y: number;


    /**
     * 最小標高
     *
     * このタイルに対応する地表の領域で最も低い点の標高を返す。
     *
     * この値は this の葉タイルのデータに基づいているので、this の個々
     * のサンプル値の最小値よりも小さい値の可能性があることに注意され
     * たい。
     */
    readonly height_min: number;


    /**
     * 最大標高
     *
     * このタイルに対応する地表の領域で最も高い点の標高を返す。
     *
     * この値は this の葉タイルのデータに基づいているので、this の個々
     * のサンプル値の最大値よりも大きい値の可能性があることに注意され
     * たい。
     */
    readonly height_max: number;


    /**
     * 平均標高
     *
     * このタイルに対応する地表の領域の平均標高
     *
     * this の持つ全てのサンプルデータから平均値を算出している。
     *
     */
    readonly base_height: number;


    /**
     * NaN 含有状態
     *
     * このタイルに対応する地表の領域のデータにおける NaN の含有状態
     *
     * this の持つ全てのサンプルデータから NaN の含有状態を算出
     *
     */
    readonly nan_state: NanState;


    /**
     * Sampler Cache
     */
    private readonly _nearest_sampler_cache: DemSamplerNearest[] = [];
    private readonly _linear_sampler_cache: DemSamplerLinear[] = [];
    private readonly _pixel_info_sampler_cache: DemSamplerPixelInfo<PixelInfo>[] = [];


    /**
     * @param z      ズームレベル
     * @param x      X タイル座標
     * @param y      Y タイル座標
     * @param ρ     解像度の指数
     * @param array  DEM 配列データ
     */
    constructor( z:     number,
                 x:     number,
                 y:     number,
                 ρ:    number,
                 array: ArrayBuffer,
                 contains_nan: boolean,
                 version: { major: number, minor: number } )
    {
        this.z = z;
        this.x = x;
        this.y = y;

        this._ρ= ρ;
        this._version = version;

        // ヘッダー情報を取得
        const header = new DataView( array );
        this._qlevels = [
            header.getUint8( DemBinary.OFFSET_QLEVEL_00 ),              // 四分存在レベル (左上)
            header.getUint8( DemBinary.OFFSET_QLEVEL_10 ),              // 四分存在レベル (右上)
            header.getUint8( DemBinary.OFFSET_QLEVEL_01 ),              // 四分存在レベル (左下)
            header.getUint8( DemBinary.OFFSET_QLEVEL_11 )               // 四分存在レベル (右下)
        ];
        // 標高配列の 1 行の標高数
        this._size = (1 << ρ) + 1;

        if ( this._version.major === 1 ) {
            this._ω = this._createωArray( header, DemBinary.OFFSET_ω_V1 );               // 複雑度
            this.base_height = 0.0;
            this.height_min = header.getFloat32( DemBinary.OFFSET_DESC_HMIN_V1, true );  // 最小標高
            this.height_max = header.getFloat32( DemBinary.OFFSET_DESC_HMAX_V1, true );  // 最大標高
            const flags = header.getUint8( DemBinary.OFFSET_FLAGS );
            const ns = flags & 0x3;
            this.nan_state = (
                ns === 0 ? NanState.NO_NAN :
                ns === 1 ? NanState.ALL_NAN :
                NanState.PARTIAL_NAN
            );
            // 標高配列への参照を取得
            this._body = new DataView( array, DemBinary.HEADER_BYTES_V1, this._size * this._size * 2 );

            const tile_height_min = header.getFloat32( DemBinary.OFFSET_TILE_HMIN_V1, true );
            if ( isNaN( tile_height_min ) ) {
                this._sample_height_func = RETURN_NAN_FUNC;
            }
            else {
                const tile_height_max = header.getFloat32( DemBinary.OFFSET_TILE_HMAX_V1, true );
                const height_factor = ( tile_height_max - tile_height_min ) / DemBinary.HEIGHT16_MAX;
                this._sample_height_func = ( u, v ) => {
                    const index = ( this._size * v + u ) * 2; // 2 bytes/pixel
                    const value = this._body.getUint16( index, true );
                    return value === DemBinary.HEIGHT16_NAN ? NaN : value * height_factor + tile_height_min;
                };
            }

            const has_pixel_info = ( flags & 0x4 ) !== 0;
            if ( has_pixel_info ) {
                const offset_hmin_values = DemBinary.HEADER_BYTES_V1 + this._size * this._size * 2;
                const values_size = ( this._size - 1 ) * ( this._size - 1 );

                const hmin_values = new DataView( array, offset_hmin_values, values_size );
                const hmax_values = new DataView( array, offset_hmin_values + values_size, values_size );

                const factor = ( this.height_max - this.height_min ) / DemBinary.HEIGHT8_MAX;
                this._sample_pixel_info_func = ( u, v ) => {
                    const index = v * ( this._size - 1 ) + u;
                    const hmin = hmin_values.getUint8( index );
                    if ( hmin === DemBinary.HEIGHT8_NAN ) return null;
                    const hmax = hmax_values.getUint8( index );
                    return {
                        range: [
                            ( hmin & 0xFE ) * factor + this.height_min,
                            hmax * factor + this.height_min
                        ],
                        nan_state: hmin & 0x1 ? NanState.PARTIAL_NAN : NanState.NO_NAN,
                    };
                };
            }
            else {
                if (isNaN( this.height_min )) {
                    this._sample_pixel_info_func = RETURN_NULL_FUNC;
                }
                else {
                    this._sample_pixel_info_func = ( u, v ) => ({
                            range: [
                                this.height_min,
                                this.height_max
                            ],
                            nan_state: NanState.NO_NAN,
                    });
                }
            }
        }
        else if ( this._version.major === 0 ) {
            this._ω = this._createωArray( header, DemBinary.OFFSET_ω_V0 );               // 複雑度
            this.height_min = header.getFloat32( DemBinary.OFFSET_DESC_HMIN_V0, true );  // 最小標高
            this.height_max = header.getFloat32( DemBinary.OFFSET_DESC_HMAX_V0, true );  // 最大標高
            // 標高配列への参照を取得
            this._body = new DataView( array, DemBinary.HEADER_BYTES_V0 );
            if ( contains_nan ) {
                const data = this._calcBaseHeightAndNaNState();
                this.base_height = data.base_height;
                this.nan_state = data.nan_state;
            }
            else {
                this.base_height = ( this.height_min + this.height_max ) / 2;
                this.nan_state = NanState.NO_NAN;
            }

            this._sample_height_func = ( u, v ) => {
                const index = ( this._size * v + u ) * 4; // 4 bytes/pixel
                return this._body.getFloat32( index, true );
            };

            this._sample_pixel_info_func = RETURN_NULL_FUNC;
        }
        else {
            throw new Error( `Dem format version not supported: ${this._version.major}.${this._version.minor}` );
        }
    }


    /**
     * 地表断片に対して葉タイルか？
     *
     * 地表断片 [zg, xg, yg] に対して、this はサーバー内で最も詳細な
     * DEM データであるかどうかを返す。
     *
     * 制約: [zg, xg, yg] の領域は this と同じまたは包含されていること。
     *
     * @param zg  分割レベル
     * @param xg  X 座標
     * @param yg  Y 座標
     * @returns   葉タイルのとき true, それ以外は false
     */
    isLeaf( zg: number,
            xg: number,
            yg: number ): boolean
    {
        if ( zg > this.z ) {
            return this.getQuadLevel( zg, xg, yg ) == 0;
        }
        else {
            var q = this._qlevels;
            return ( q[0] == 0 ) && ( q[1] == 0 ) && ( q[2] == 0 ) && ( q[3] == 0 );
        }
    }


    /**
     * 四分存在レベルを取得
     *
     * 制約: zg > this.z かつ [zg, xg, yg] の領域は this に包含されて
     * いること。
     *
     * @param zg  分割レベル
     * @param xg  X 座標
     * @param yg  Y 座標
     * @returns   四分存在レベル
     */
    getQuadLevel( zg: number,
                  xg: number,
                  yg: number ): number
    {
        var pow = Math.pow( 2, this.z - zg );
        var   u = Math.floor( 2 * ((xg + 0.5) * pow - this.x) );
        var   v = Math.floor( 2 * ((yg + 0.5) * pow - this.y) );
        return this._qlevels[2*v + u];
    }


    /**
     * 四分存在レベルを取得
     *
     * 基底タイル座標 (左上(0, 0)、右下(1, 1)) [xt, yt] を含む領域の四
     * 分存在レベルを取得する。
     *
     * 制約: [xt, yt] の領域は this に包含されていること。
     *
     * @param xt - X 座標
     * @param yt - Y 座標
     *
     * @returns  四分存在レベル
     */
    getQuadLevelDirect( xt: number,
                        yt: number ): number
    {
        var pow = Math.round( Math.pow( 2, this.z + 1 ) );
        var   u = GeoMath.clamp( Math.floor( xt * pow ), 0, pow - 1 ) % 2;
        var   v = GeoMath.clamp( Math.floor( yt * pow ), 0, pow - 1 ) % 2;
        return this._qlevels[2*v + u];
    }


    /**
     * 標高点正方形の4隅の標高を取得
     *
     * 注意: 次の呼び出しで、結果配列は上書きされる。
     *
     * @param u - 水平方向の標高点正方形位置
     * @param v - 垂直方向の標高点正方形位置
     *
     * @returns  4隅の標高の配列 [左上, 右上, 左下, 右下]
     */
    getHeights( u: number, v: number ): [number, number, number, number]
    {
        var FLT_BYTES = 4;
        var    origin = FLT_BYTES * (v * this._size + u);
        var     pitch = FLT_BYTES * this._size;

        var h = DemBinary._getHeights_result;
        h[0] = this._body.getFloat32( origin,                     true );
        h[1] = this._body.getFloat32( origin + FLT_BYTES,         true );
        h[2] = this._body.getFloat32( origin + pitch,             true );
        h[3] = this._body.getFloat32( origin + pitch + FLT_BYTES, true );
        return h;
    }


    /**
     * 地表断片の分割指数を取得
     *
     * 注意: 次の呼び出しで、結果配列は上書きされる。
     *
     * @param flake_area  地表断片の領域
     * @param lod         地表詳細レベル (LOD)
     * @param cu          水平球面分割レベル (>= 0, 整数)
     * @param cv          垂直球面分割レベル (>= 0, 整数)
     *
     * @returns  [水平分割指数, 垂直分割指数]
     */
    getDivisionPowers( flake_area: Area,
                       lod:      number,
                       cu:       number,
                       cv:       number ): [number, number]
    {
        var zg = flake_area.z;
        var ze = this.z;
        var  b = GeoMath.LOG2PI - this._ρ + 1;  // b = log2π - ρ + 1
        var ω = this._getComplexity( zg, flake_area.x, flake_area.y );

        // {gu, gv} = max( {cu, cv}, min( ze + ρ, round( lod + b + ω ) ) − zg )
        var arg = Math.min( ze + this._ρ, Math.round( lod + b + ω ) ) - zg;

        var result = DemBinary._getDivisionPowers_result;
        result[0] = Math.max( cu, arg );  // 水平分割指数
        result[1] = Math.max( cv, arg );  // 垂直分割指数
        return result;
    }


    /**
     * DEM サンプラーを生成
     *
     * @param z Z レベル
     * @param cs 座標系
     *
     * @returns  DEM サンプラー
     */
    newSampler( z: number, cs: DemSampler.CoordinateSystem = DemSampler.CoordinateSystem.MERCATOR ): DemSampler
    {
        // 分割レベル が DEMの分割レベルと同じかそれ以上のとき、
        // 最近傍サンプラーでも結果が変わらないので、最適化のためにサンプラーを別けている
        if ( z > this.z + this._ρ ) {
            return this.newLinearSampler( cs );
        }
        else {
            return this.newNearestSampler( cs );
        }
    }


    /**
     * 最近傍 DEM サンプラーを生成
     *
     * @returns  DEM サンプラー
     */
    newNearestSampler( cs: DemSampler.CoordinateSystem = DemSampler.CoordinateSystem.MERCATOR ): DemSamplerNearest
    {
        const index = getSamplerCacheIndex( cs, DemSampler.NanInterpolationType.NONE );
        if ( this._nearest_sampler_cache[index] ) {
            return this._nearest_sampler_cache[index];
        }
        const sampler = new DemSamplerNearest( this, this._ρ, cs, this._sample_height_func );
        this._nearest_sampler_cache[index] = sampler;
        return sampler;
    }


    /**
     * 線形 DEM サンプラーを生成
     *
     * @returns  DEM サンプラー
     */
    newLinearSampler( cs: DemSampler.CoordinateSystem = DemSampler.CoordinateSystem.MERCATOR ): DemSamplerLinear
    {
        const nan_interpolation_type = this.nan_state === NanState.NO_NAN ? DemSampler.NanInterpolationType.NONE : DemSampler.NanInterpolationType.DIAGONAL;
        const index = getSamplerCacheIndex( cs, nan_interpolation_type );
        if ( this._linear_sampler_cache[index] ) {
            return this._linear_sampler_cache[index];
        }

        let linear_interpolation_func;
        if ( nan_interpolation_type === DemSampler.NanInterpolationType.DIAGONAL ) {
            linear_interpolation_func = ( quad: Quad<number>, u: number, v: number, m?: number ) => {
                const hs = DemUtil.fillNaNDiagonal( quad, u, v, m );
                return hs ? DemUtil.linearInterpolateHeights( hs, u, v ) : NaN;
            }
        }
        else {
            linear_interpolation_func = ( quad: Quad<number>, u: number, v: number, m?: number ) => {
                return DemUtil.linearInterpolateHeights( quad, u, v );
            }
        }

        const sampler = new DemSamplerLinear( this, this._ρ, cs, this._sample_height_func, linear_interpolation_func );
        this._linear_sampler_cache[index] = sampler;
        return sampler;
    }


    /**
     * PixelInfo DEM サンプラーを生成
     *
     * @returns  DEM サンプラー
     */
    newPixelInfoSampler( cs: DemSampler.CoordinateSystem = DemSampler.CoordinateSystem.MERCATOR ): DemSamplerPixelInfo<PixelInfo>
    {
        const index = getSamplerCacheIndex( cs, DemSampler.NanInterpolationType.NONE );
        if ( this._pixel_info_sampler_cache[index] ) {
            return this._pixel_info_sampler_cache[index];
        }
        const sampler = new DemSamplerPixelInfo( this, this._ρ, cs, this._sample_pixel_info_func );
        this._pixel_info_sampler_cache[index] = sampler;
        return sampler;
    }


    /**
     * 平均標高マップを生成
     *
     * @return  平均標高マップ
     */
    newAvgHeightMaps(): AvgHeightMaps
    {
        return new AvgHeightMaps( this._ρ, this._sample_height_func, this._sample_pixel_info_func );
    }


    private _createωArray( header: DataView, offset: number ): Float32Array[]
    {
        var FLT_BYTES = 4;

        var ωs: Float32Array[] = [];
        let index = offset;

        for ( var down = 0; down < 3; ++down ) {
            var count = 1 << (2 * down);
            var array = new Float32Array( count );
            for ( var i = 0; i < count; ++i ) {
                array[i] = header.getFloat32( index, true );
                index += FLT_BYTES;
            }
            ωs.push( array );
        }

        return ωs;
    }


    /**
     * 複雑度を取得
     *
     * @param zg  分割レベル
     * @param xg  X 座標
     * @param yg  Y 座標
     *
     * @returns  複雑度
     */
    private _getComplexity( zg: number,
                            xg: number,
                            yg: number ): number
    {
        var d = zg - this.z;
        var p = Math.round( Math.pow( 2, d ) );

        var dmax = 2;  // this._ω.length - 1
        var smax = 4;  // 2^c

        var u;
        var v;
        if ( d <= dmax ) {
            u = xg - p * this.x;
            v = yg - p * this.y;
        }
        else {
            u = Math.floor( smax * ((xg + 0.5) / p - this.x) );
            v = Math.floor( smax * ((yg + 0.5) / p - this.y) );
        }

        var index = Math.min( d, dmax );
        var array = this._ω[index];
        return Math.min( array[v * (1 << index) + u], DemBinary.ω_limit );
    }


    /**
     * データから平均標高を算出
     * また、データ数に対する NaN の含有状態を返す
     * 旧フォーマットでのみ使用する
     *
     * @return base_height 平均標高 nan_state NaN含有状態
     */
    private _calcBaseHeightAndNaNState(): { base_height: number, nan_state: NanState }
    {
        const FLT_BYTES = 4;

        const num_data = this._size * this._size;

        let sum_height = 0;
        let nan_count = 0;
        for ( let i = 0, offset = 0; i < num_data; i++, offset += FLT_BYTES ) {
            const height = this._body.getFloat32( offset, true );
            if ( isNaN( height ) ) {
                nan_count++;
            }
            else {
                sum_height += height;
            }
        }


        const base_height = sum_height / ( num_data - nan_count );
        const nan_state = nan_count === 0 ? NanState.NO_NAN :
                          nan_count === num_data ? NanState.ALL_NAN : NanState.PARTIAL_NAN;

        return  { base_height, nan_state };
    }

    private _ρ:      number;
    private _qlevels: number[];
    private _ω:      Float32Array[];
    private _body:    DataView;
    private _size:    number;
    private _version: { major: number, minor: number };
    private _sample_height_func: SampleFunc<number>;
    private _sample_pixel_info_func: SampleFunc<PixelInfo>;

    private static readonly OFFSET_QLEVEL_00 = 0;
    private static readonly OFFSET_QLEVEL_10 = 1;
    private static readonly OFFSET_QLEVEL_01 = 2;
    private static readonly OFFSET_QLEVEL_11 = 3;

    private static readonly OFFSET_DESC_HMIN_V0 = 4;
    private static readonly OFFSET_DESC_HMAX_V0 = 8;
    private static readonly OFFSET_ω_V0         = 12;
    private static readonly HEADER_BYTES_V0     = 96;

    private static readonly OFFSET_TILE_HMIN_V1 = 4;
    private static readonly OFFSET_TILE_HMAX_V1 = 8;
    private static readonly OFFSET_DESC_HMIN_V1 = 12;
    private static readonly OFFSET_DESC_HMAX_V1 = 16;
    private static readonly OFFSET_ω_V1         = 20;
    private static readonly OFFSET_FLAGS        = 104;
    private static readonly HEADER_BYTES_V1     = 105;

    private static readonly HEIGHT16_NAN = 65535;
    private static readonly HEIGHT16_MAX = 65534;

    private static readonly HEIGHT8_NAN = 255;
    private static readonly HEIGHT8_MAX = 254;

    static ω_limit = 6;

    private static readonly _getHeights_result: [number, number, number, number] = [0, 0, 0, 0];
    private static readonly _getDivisionPowers_result: [number, number] = [0, 0];

    /** @internal */
    static readonly SUPPORTED_DEM_VERSIONS = [0, 1];

}


const getSamplerCacheIndex = ( cs: DemSampler.CoordinateSystem, nan_interpolation_type: DemSampler.NanInterpolationType ) => {
    let flag = 0;
    flag |= cs === DemSampler.CoordinateSystem.ALCS ? 1 : 0;
    flag |= (
        nan_interpolation_type === DemSampler.NanInterpolationType.DIAGONAL   ? 0:
        nan_interpolation_type === DemSampler.NanInterpolationType.ORTHOGONAL ? 1:
        2
    ) << 1;
    return flag;
};



interface SampleFunc<T> {
    ( u: number, v: number ): T;
}

const RETURN_NAN_FUNC: SampleFunc<number> = ( u, v ) => NaN;

const RETURN_NULL_FUNC: SampleFunc<null> = ( u, v ) => null;



export default DemBinary;
