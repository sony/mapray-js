import DemProvider from "./DemProvider";

/**
 * 標高0の地形を生成する DEM プロバイダ
 *
 * 標高が一定 (フラット) な地形を生成する {@link DemProvider} の実装である。
 *
 * 同一レベルのタイルは同じインスタンスを返却します。
 *
 * 標高は {@link constructor} の `options` で {@link Option.height} を指定する。
 */
class FlatDemProvider extends DemProvider {

    constructor( option?: FlatDemProvider.Option ) {
        super( new FlatDemProvider.Hook( option ) );
    }

}


const UINT16_BYTES = 2;


namespace FlatDemProvider {



export class Hook implements DemProvider.Hook {

    private readonly _buffers: ArrayBuffer[];

    /**
     * 配信を行う最大ズームレベル
     */
    private readonly _max_level: number;


    /**
     * 解像度の指数
     */
    private readonly _rho: number;


    private readonly _info: DemProvider.Info;


    /**
     * これは互換用の初期化で、{@link Option.max_level} プロパティ
     * を指定することと同じである。
     *
     * @param max_level - 最大レベル
     */
    constructor( max_level: number );


    /**
     * パラメータ `options` の内容に従って初期化する。
     *
     * @param options - 生成オプション
     */
    constructor( options?: FlatDemProvider.Option );


    constructor( max_level_or_options?: number | FlatDemProvider.Option )
    {
        let options: FlatDemProvider.Option;

        if ( max_level_or_options === undefined ) {
            options = {};
        }
        else if ( typeof max_level_or_options === 'number' ) {
            options = { max_level: max_level_or_options };
        }
        else {
            options = max_level_or_options;
        }

        this._max_level = options.max_level ?? 9;
        this._buffers = [];
        this._rho = options.rho ?? 8;

        // タイルデータのバイト数
        const tile_bytes = Hook.HEADER_BYTES + UINT16_BYTES * this._num_samples();

        const height = options.height ?? 0.0;

        for ( let i=0; i<=this._max_level; ++i ) {
            const buffer = new ArrayBuffer( tile_bytes );
            this._setTileData( buffer, i, height );
            this._buffers.push( buffer );
        }

        this._info = {
            version: "1.0",
            contains_nan: false,
            max_level: this._max_level,
            height_range: [ height, height ],
            bbox: [ -180, -90, 180, 90 ]
        }
    }


    init( _options?: { signal?: AbortSignal } ): Promise<DemProvider.Info>
    {
        return Promise.resolve( this._info );
    }


    requestTile( z: number, _x: number, _y: number, _options?: { signal?: AbortSignal } ): Promise<ArrayBuffer>
    {
        return Promise.resolve( this._buffers[z] );
    }


    private _setTileData( buffer: ArrayBuffer, z: number, height: number ): void
    {
        const view = new DataView( buffer );

        view.setUint8( Hook.OFFSET_QLEVEL_00, this._max_level - z );
        view.setUint8( Hook.OFFSET_QLEVEL_10, this._max_level - z );
        view.setUint8( Hook.OFFSET_QLEVEL_01, this._max_level - z );
        view.setUint8( Hook.OFFSET_QLEVEL_11, this._max_level - z );
        view.setFloat32( Hook.OFFSET_TILE_HMIN, height, true );
        view.setFloat32( Hook.OFFSET_TILE_HMAX, height, true );
        view.setFloat32( Hook.OFFSET_DESC_HMIN, height, true );
        view.setFloat32( Hook.OFFSET_DESC_HMAX, height, true );

        this._setOmegaArray( view );
    }


    private _setOmegaArray( view: DataView ): void
    {
        const FLT_BYTES = 4;

        let offset = Hook.OFFSET_ω;
        for ( let down = 0; down < 3; ++down ) {
            let count = 1 << (2 * down);
            for ( var i = 0; i < count; ++i ) {
                view.setFloat32( offset, Hook.OMEGA_VALUE, true );
                offset += FLT_BYTES;
            }
        }
    }


    /**
     * 標高配列のすべての標高数
     */
    private _num_samples(): number
    {
        // 標高配列の 1 行の標高数
        const size = (1 << this._rho) + 1;

        // 標高配列のすべての標高数
        return size * size;
    }


    private static readonly OFFSET_QLEVEL_00 = 0;
    private static readonly OFFSET_QLEVEL_10 = 1;
    private static readonly OFFSET_QLEVEL_01 = 2;
    private static readonly OFFSET_QLEVEL_11 = 3;
    private static readonly OFFSET_TILE_HMIN = 4;
    private static readonly OFFSET_TILE_HMAX = 8;
    private static readonly OFFSET_DESC_HMIN = 12;
    private static readonly OFFSET_DESC_HMAX = 16;
    private static readonly OFFSET_ω         = 20;
    private static readonly HEADER_BYTES     = 105;
    private static readonly OMEGA_VALUE = -99.0;

}



/**
 * 生成オプション
 *
 * @see {@link FlatDemProvider.constructor}
 */
export interface Option {

    /**
     * 最大レベル
     *
     * 地形との交点計算において誤差 1cm 未満を保証するには、レベル 9 以
     * 上を指定する必要がある。
     *
     * @defaultValue 9
     */
    max_level?: number;


    /**
     * 解像度の指数
     *
     * 一般的にこのプロパティの値は 8 または 9 である。
     *
     * @defaultValue 8
     *
     * @see {@link DemLayer.getResolutionPower}
     */
    rho?: number;


    /**
     * 標高 (メートル)
     *
     * @defaultValue 0.0
     */
    height?: number;

}

}


export default FlatDemProvider;
