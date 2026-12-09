import Util from "./util/Util";
import GeoRegion from "./GeoRegion";
import { cfa_assert } from "./util/assertion";
import { Attributions } from "./Attribution";



/**
 * 点群データプロバイダ
 *
 * レンダラーに点群データを与えるためのクラスです。
 * コンストラクタの引数によって実際の処理が決定されます。
 * 独自の点群プロバイダを作成する際は、通常このクラスを直接継承するのではなく {@link PointCloudProvider.Hook} を用いる方法で行います。
 *
 */
class PointCloudProvider {

    private _status = PointCloudProvider.Status.NOT_INITIALIZED;

    private readonly _init_resolvers = Util.withResolvers<Required<PointCloudProvider.Info>>();

    private readonly _hook: PointCloudProvider.Hook;

    protected _time_info_handler?: PointCloudProvider.TimeInfoHandler;

    // init 後に確定する値
    private _info!: Required<PointCloudProvider.Info>;

    /* init 後に確定する */
    private _version!: {
        major: number;
        minor: number;
    };

    private _bounds = new GeoRegion();

    private _attributions?: Attributions;

    private _requests: number;

    private _enable_cache: boolean;

    protected _cache?: PointCloudProvider.CacheManager;


    constructor( hook: PointCloudProvider.Hook, option: PointCloudProvider.Option = {} ) {
        this._hook = hook;
        this._enable_cache = option.cache ?? false;
        this._time_info_handler = option?.time_info_handler;
        this._requests = 0;
    }


    /**
     * 初期化します。
     *
     * @see {@link PointCloudProvider.Hook.init}
     */
    async init(): Promise<Required<PointCloudProvider.Info>>
    {
        if ( this._status !== PointCloudProvider.Status.NOT_INITIALIZED ) {
            return await this._init_resolvers.promise;
        }
        this._status = PointCloudProvider.Status.INITIALIZING;
        try {
            const info = PointCloudProvider.applyInfoWithDefaults( await this._hook.init() );
            const [ major, minor ] = info.version.split( "." ).map( str => parseInt( str ) );
            if ( major !== 0 || minor !== 0 ) {
                console.log("Warning: Unknown Version: " + major + "." + minor);
            }
            this._version = { major, minor };

            if ( this._enable_cache ) {
                this._cache = new PointCloudProvider.CacheManager( {
                    name: info.id ?? "tmp",
                    clear_on_start: info.id === null,
                    format: info.format,
                    layout: PointCloudProvider.getCacheLayout( info ),
                } );
                await this._cache.init();
            }

            this._bounds.setRegion( info.bbox );

            if ( info.attributions ) {
                this._attributions = Attributions.createFromJson( info.attributions );
            }

            this._info = info;
            this._status = PointCloudProvider.Status.INITIALIZED;
            this._init_resolvers.resolve( this._info );
            return this._info;
        }
        catch ( err ) {
            this._status = PointCloudProvider.Status.ERROR;
            this._init_resolvers.reject( err );
            // 待機中の呼び出しがなくても、共有 Promise の拒否は初回の呼び出しに伝える。
            return await this._init_resolvers.promise;
        }
    }


    getInfo(): Required<PointCloudProvider.Info>
    {
        switch ( this._status ) {
            case PointCloudProvider.Status.NOT_INITIALIZED:
            case PointCloudProvider.Status.INITIALIZING:    throw new Error( "info is missing: provider not loaded" );
            case PointCloudProvider.Status.ERROR:           throw new Error( "info is missing: provider failed to initialize" );
            default:                                        return this._info;
        }
    }


    getMetadata() /* auto-type */
    {
        return this.getInfo().metadata;
    }


    getBounds() /* auto-type */
    {
        return this._bounds;
    }


    getAttributions(): Attributions | undefined
    {
        return this._attributions;
    }


    setAttributions( attributions: Attributions | undefined )
    {
        this._attributions = attributions;
    }


    /**
     * データ全体を包含する最も細かいタイルを取得
     */
    getContentRoot(): [level: number, x: number, y: number, z: number]
    {
        return this._info.content_root;
    }


    /**
     * 初期化中かを返す
     * @internal
     */
    isInitializing(): boolean
    {
        return this._status === PointCloudProvider.Status.INITIALIZING;
    }


    /**
     * リクエスト可能な状態かを返す。
     * 初期化が完了しているかだけではなく、現在処理中のリクエスト数も考慮した上でリクエスト可能な状態か判断する。
     */
    isReady(): boolean {
        return this._status == PointCloudProvider.Status.INITIALIZED && this.getNumberOfRequests() < 10;
    }


    /**
     * タイル画像をリクエストする
     * 2回以上呼ばれた場合は、処理をスキップし初回と同様の値を返却する。
     * @param level レベル
     * @param x x
     * @param y y
     * @param z z
     * @param options.signal リクエストキャンセル用のシグナル
     * @see {@link PointCloudProvider.Hook.requestTile}
     */
    async requestTile( level: number, x: number, y: number, z: number, options?: { signal?: AbortSignal } ): Promise<PointCloudProvider.Data>
    {
        cfa_assert( this._status === PointCloudProvider.Status.INITIALIZED );
        this._requests++;

        try {

            if ( this._cache ) {
                const cached_data = await this._cache.get( level, x, y, z );
                if ( cached_data ) {
                    return cached_data;
                }
            }

            const start = Date.now();
            const ret = await this._hook.requestTile( level, x, y, z, options );
            if ( this._time_info_handler ) {
                const path = level + "/" + x + "/" + y + "/" + z;
                const end = Date.now();
                if ( ret.times ) {
                    ret.times.path = path;
                    ret.times.start = start;
                    ret.times.end = end;
                }
                else {
                    ret.times = { path, start, end };
                }
                this._time_info_handler( ret.times );
            }

            if ( this._cache ) {
                await this._cache.put( level, x, y, z, ret );
            }

            return ret;

        }
        finally {
            this._requests--;
        }
    }


    /**
     * ヘッダー部をパースする
     *
     * コピーの必要性について、WebWorkerへ転送する場合など、ArrayBuffer全体の所有権を失う場合は、
     * 第二引数のフラグを `true` にすることでコピーしたメモリーを返却する。
     *
     * @param buffer  パース対象
     * @param copy    コピーする
     */
    protected parseHeader( buffer: ArrayBuffer, copy: boolean = false ): { header: PointCloudProvider.DataHeader, byteLength: number }
    {
        return PointCloudProvider.readHeader( buffer, copy );
    }


    /**
     * ヘッダー部をパースする
     *
     * コピーの必要性について、WebWorkerへ転送する場合など、ArrayBuffer全体の所有権を失う場合は、
     * 第二引数のフラグを `true` にすることでコピーしたメモリーを返却する。
     *
     * @param buffer  パース対象
     * @param copy    コピーする
     */
    public static readHeader( buffer: ArrayBuffer, copy: boolean = false ): { header: PointCloudProvider.DataHeader, byteLength: number }
    {
        if ( copy ) {
            buffer = buffer.slice( 0, PointCloudProvider.DATA_HEADER_LENGTH );
        }

        let p = 0;

        const view = new DataView( buffer, 0, PointCloudProvider.DATA_HEADER_LENGTH );

        const childFlags           = view.getUint8( p );                p += 1;
        const debug1               = view.getInt8( p );                 p += 1;
        const numMeta              = view.getUint8( p );                p += 1;
        /* skip                                                     */  p += 1;
        const indices              = new Int32Array  (buffer, p, 8);    p += 32; //= 4bytes * 8
        const average              = new Float32Array(buffer, p, 3);    p += 12; //= 4bytes * 3
        const eigenVector0         = new Float32Array(buffer, p, 3);    p += 12; //= 4bytes * 3
        const eigenVectorLength0   = view.getFloat32(p, true);          p +=  4; //= 4bytes * 1
        const eigenVector1         = new Float32Array(buffer, p, 3);    p += 12; //= 4bytes * 3
        const eigenVectorLength1   = view.getFloat32(p, true);          p +=  4; //= 4bytes * 1
        const eigenVector2         = new Float32Array(buffer, p, 3);    p += 12; //= 4bytes * 3
        const eigenVectorLength2   = view.getFloat32(p, true);          p +=  4; //= 4bytes * 1

        console.assert( p === PointCloudProvider.DATA_HEADER_LENGTH );

        const numPoints = indices[7];

        return {
            header: {
                childFlags,
                debug1,
                numMeta,
                numPoints,
                indices,
                average,
                eigenVector: [
                    eigenVector0,
                    eigenVector1,
                    eigenVector2
                ],
                eigenVectorLength: [
                    eigenVectorLength0,
                    eigenVectorLength1,
                    eigenVectorLength2
                ],
            },
            byteLength: p,
        };
    }


    public static writeHeader( header: PointCloudProvider.DataHeader, buffer?: ArrayBuffer ): { buffer: ArrayBuffer, byteLength: number }
    {
        if ( !buffer ) buffer = new ArrayBuffer( PointCloudProvider.DATA_HEADER_LENGTH );

        const view = new DataView( buffer, 0, PointCloudProvider.DATA_HEADER_LENGTH );

        let p = 0;

        view.setUint8( p, header.childFlags );                           p += 1;
        view.setInt8(  p, header.debug1 );                               p += 1;
        view.setUint8( p, header.numMeta );                              p += 1;
        /* skip                                               */         p += 1;
        new Int32Array(   buffer, p, 8 ).set( header.indices );          p += 32; //= 4bytes * 8
        new Float32Array( buffer, p, 3 ).set( header.average );          p += 12; //= 4bytes * 3
        new Float32Array( buffer, p, 3 ).set( header.eigenVector[0] );   p += 12; //= 4bytes * 3
        view.setFloat32(  p, header.eigenVectorLength[0], true );        p +=  4; //= 4bytes * 1
        new Float32Array( buffer, p, 3 ).set( header.eigenVector[1] );   p += 12; //= 4bytes * 3
        view.setFloat32(  p, header.eigenVectorLength[1], true );        p +=  4; //= 4bytes * 1
        new Float32Array( buffer, p, 3 ).set( header.eigenVector[2] );   p += 12; //= 4bytes * 3
        view.setFloat32(  p, header.eigenVectorLength[2], true );        p +=  4; //= 4bytes * 1

        console.assert( p === PointCloudProvider.DATA_HEADER_LENGTH );

        return { buffer, byteLength: p };
    }


    flushQueue() {
    }


    toString() {
        return "PointCloudProvider";
    }


    /**
     * 読み込み情報のハンドラを指定する
     * @param time_info_handler 読み込み情報取得時のハンドラ
     */
    setTimeInfoHandler( time_info_handler: PointCloudProvider.TimeInfoHandler ): void
    {
        if ( this._time_info_handler === time_info_handler ) {
            return;
        }
        this._time_info_handler = time_info_handler;
        this.onChangeTimeInfoHandler( true );
    }


    /**
     * 読み込み情報のハンドラを破棄する
     */
    clearTimeInfoHandler(): void
    {
        if ( !this._time_info_handler ) {
            return;
        }
        this._time_info_handler = undefined;
        this.onChangeTimeInfoHandler( false );
    }


    /**
     * 読み込み情報のハンドラが変更されたことを通知します。
     */
    protected onChangeTimeInfoHandler( time_info_handler_available: boolean ): void
    {
    }


    /**
     * 読み込み情報のハンドラが指定されているかを取得します。
     */
    protected isTimeInfoHandlerAvailable(): boolean
    {
        return this._time_info_handler !== undefined;
    }


    /**
     * 実行中のリクエスト数を返す
     */
    getNumberOfRequests(): number
    {
        return this._requests;
    }


    /**
     * 破棄
     */
    destroy() {
        this._status = PointCloudProvider.Status.ERROR;
    }

}




namespace PointCloudProvider {



/**
 * 点群プロバイダフック
 *
 * 独自の点群プロバイダを作成する際に利用します。
 *
 * オブジェクトによる実装
 * 単純な動作の場合は下記のように簡易的に実装することができます。
 * @example
 * ```ts
 * viewer.point_cloud_collection.add(new PointCloudProvider({
 *     init: () => {
 *         // 必要に応じて初期化します。
 *     },
 *     requestTile: ( level, x, y, z ) => {
 *         // タイルを取得します。
 *     },
 * }));
 * ```
 *
 * クラスによる実装
 * 下記のように実装することで、複雑なプロバイダを記述することができます。
 * @example
 * ```ts
 * // クラスとして定義
 * class ProviderHook implements mapray.PointCloudProvider.Hook {
 *     constructor( id, option ) {
 *         // タイルへのアクセスに必要な情報などを受け取る
 *     }
 *     async init() {
 *         // 認証やログインなどを行い、アクセスできるようにする
 *     }
 *     async requestTile( level, x, y, z ) {
 *         // 実際にデータにアクセスする
 *     }
 * }
 *
 * // インスタンス化して利用します。
 * viewer.point_cloud_collection.add( new ProviderHook( "id", { token: "xxxxxx" } ) );
 * ```
 *
 */
export interface Hook {

    /**
     * タイルプロバイダを初期化しリクエストできる状態にします。
     *
     * - リクエストできる状態に遷移できなかった場合は必ず例外をスローします
     * - この関数は2回以上呼ばれることはありません
     *
     * @param signal 中断信号（可能であれば処理を中断する）
     * @returns タイルプロバイダの情報
     */
    init( options?: { signal?: AbortSignal } ): Promise<PointCloudProvider.Info>;


    /**
     * タイルをリクエストします。
     *
     * 座標が (level, x, y, z) のタイルデータを要求します。
     * {@link Hook.init} の呼び出しに成功した場合に、レンダラが必要なタイミングで何度も呼び出します。
     *
     * @param  level レベル
     * @param  x     X タイル座標
     * @param  y     Y タイル座標
     * @param  z     Z タイル座標
     * @param  signal  中断信号（可能であれば処理を中断する）
     *
     * @return リクエスト結果
     */
    requestTile( level: number, x: number, y: number, z: number, options?: { signal?: AbortSignal } ): Promise<PointCloudProvider.Data>;

}


export interface Data {
    header: DataHeader;

    /**
     * 点データ本体。
     *
     * 型は {@link Info.format} により決まり、{@link Format.RAW} では `Float32Array`、
     * {@link Format.QUANTIZED} では `Uint8Array` となる。
     */
    body: Float32Array | Uint8Array;

    times?: TimeInfo;
    metadata?: Float32Array;
}


export interface DataHeader {
    childFlags: number;
    debug1: number;
    numMeta: number;
    numPoints: number;
    indices: Int32Array;
    average: Float32Array;
    eigenVector: [ Float32Array, Float32Array, Float32Array ];
    eigenVectorLength: [ number, number, number ];
}


export const DATA_HEADER_LENGTH = 96;


/**
 * タイル本体のレコード形式
 *
 * @see {@link Info.format}
 */
export const enum Format {

    /**
     * 非圧縮形式
     *
     * | offset | 内容                       |
     * | -----: | -------------------------- |
     * |      0 | `float32` position × 3     |
     * |     12 | `float32` color × 3        |
     */
    RAW = "raw",

    /**
     * 量子化形式
     *
     * | offset | 内容                       |
     * | -----: | -------------------------- |
     * |      0 | `uint16` position × 3      |
     * |      6 | `uint8` color × 3          |
     * |      9 | `uint8` intensity          |
     * |  10-11 | `uint8` 予約(0)            |
     *
     * position は Box の範囲 `[center - size, center + size]` を `[0, 65535]` に正規化した値。
     * データが持たないチャネルは 0 で埋められ、レコード長は常に 12 バイトとなる。
     *
     * これは転送形式であり、頂点バッファに載せるレイアウトは異なる。
     * {@link packQuantizedForVertexBuffer} を参照。
     */
    QUANTIZED = "quantized",
}


/** {@link Format.RAW} の 1 点あたりのバイト数 */
export const RAW_STRIDE = 24;


/** {@link Format.QUANTIZED} の 1 点あたりのバイト数 */
export const QUANTIZED_STRIDE = 12;


/** {@link Format.QUANTIZED} のレコード内オフセット */
export const QUANTIZED_OFFSET = {
    POSITION:  0,
    COLOR:     6,
    INTENSITY: 9,
} as const;


/**
 * 1 点あたりのバイト数を返す
 */
export function getPointStride( format: string ): number
{
    return format === Format.QUANTIZED ? QUANTIZED_STRIDE : RAW_STRIDE;
}


/**
 * キャッシュしたタイルの解釈に影響する情報をまとめた文字列を返す
 *
 * 同じ id のまま format やメタデータ構成が変わると、保存済みの本体を別の
 * レイアウトとして読むことになる。quantized を raw として読む向きは長さが
 * 足りずに例外になるが、逆向きは長さが足りてしまうため静かに壊れる。
 */
export function getCacheLayout( info: Info ): string
{
    const entries = ( info.metadata?.entries ?? [] )
        .map( entry => `${entry.name}:${entry.type}:${entry.size}` )
        .join( "," );
    return [ info.format, info.version ?? "", entries ].join( "|" );
}


/**
 * 本体バッファを {@link Data.body} として解釈する
 *
 * @param buffer      タイル全体のバッファ
 * @param byte_offset 本体の開始位置
 * @param num_points  点数
 */
export function createBody( format: string, buffer: ArrayBuffer, byte_offset: number, num_points: number ): Float32Array | Uint8Array
{
    return (
        format === Format.QUANTIZED ?
        new Uint8Array( buffer, byte_offset, num_points * QUANTIZED_STRIDE ) :
        new Float32Array( buffer, byte_offset, num_points * 6 )
    );
}


/** {@link Format.QUANTIZED} を頂点バッファへ載せるときのレコード内オフセット */
export const QUANTIZED_GPU_OFFSET = {
    POSITION: 0,
    COLOR:    8,
} as const;


/**
 * {@link Format.QUANTIZED} のレコードを頂点バッファのレイアウトへ詰め替える
 *
 * D3D11 には 3 成分の 8bit / 16bit 正規化頂点フォーマットが無く、Metal は頂点属性の
 * オフセットに 4 バイト境界を要求する。転送形式のまま束縛すると ANGLE がタイルごとに
 * 全点を詰め替えて別バッファを持つため、転送量を削っても GPU 側のメモリと CPU 時間が
 * かえって増える。4 成分かつ 4 バイト境界に揃えて渡すことでこの経路を避ける。
 *
 * ```
 *  転送形式                             頂点バッファ
 *  0      6     9  10 11  12            0      6    8          12
 *  +------+-----+--+--+--+              +------+----+----------+
 *  | pos  | col |in|rs|rs|              | pos  |pad | col + in |
 *  +------+-----+--+--+--+              +------+----+----------+
 *   u16x3  u8x3  u8 u8 u8                u16x3  u16  u8x4
 * ```
 *
 * CPU から読む用途には転送形式のままの {@link Data.body} を使う。
 */
export function packQuantizedForVertexBuffer( values: Uint8Array, num_points: number ): Uint8Array
{
    // タイルごとに全点を走査するので 32bit 単位で動かす。
    const aligned = ( values.byteOffset & 3 ) === 0 ? values : new Uint8Array( values );
    const src = new Uint32Array( aligned.buffer, aligned.byteOffset, num_points * 3 );

    const packed = new Uint8Array( num_points * QUANTIZED_STRIDE );
    const dst = new Uint32Array( packed.buffer );

    for ( let i = 0; i < num_points * 3; i += 3 ) {
        const w0 = src[i];      // x, y
        const w1 = src[i + 1];  // z, r, g
        const w2 = src[i + 2];  // b, intensity, classification, 予約

        dst[i]     = w0;
        dst[i + 1] = w1 & 0xffff;                                // z, pad
        dst[i + 2] = ( w1 >>> 16 ) | ( ( w2 & 0xffff ) << 16 );  // r, g, b, intensity
    }

    return packed;
}


/** @internal */
export const enum Status {

    /**
     * 初期状態であり、読み込みが開始されていない状態。
     */
    NOT_INITIALIZED = "@@_PointCloudProvider.Status.NOT_INITIALIZED",

    /**
     * 読み込みが開始されたが、まだ完了していない状態。
     * 正常に処理が完了すると INITIALIZED 、何らかのエラーが発生した場合は ERROR となる。
     */
    INITIALIZING = "@@_PointCloudProvider.Status.INITIALIZING",

    /**
     * 読み込みが完了し、リクエストを処理できる状態。
     */
    INITIALIZED = "@@_PointCloudProvider.Status.INITIALIZED",

    /**
     * エラーが発生し、リクエストを処理できない状態。
     */
    ERROR = "@@_PointCloudProvider.Status.ERROR",
}


export interface Option {

    /**
     * キャッシュを利用するかを指定します。
     * IndexedDB を利用してキャッシュされます。
     * @experimental
     */
    cache?: boolean;

    time_info_handler?: TimeInfoHandler;
}

/**
 * 時間計測
 */
export interface TimeInfo {
    path: string;
    start: number;
    end: number;
}


/**
 * 時間計測終了時のコールバック関数定義
 */
export type TimeInfoHandler = ( time_info: TimeInfo ) => void;


export interface CloudInfo {
    id: string;
    url: string;
    fileinfo: Info;
    attributions: Attributions.Json;
}


export interface Info {
    id?: string | null;
    version?: string;
    format: string;
    metadata?: Metadata | null;
    url?: string | null;
    content_root: [level: number, x: number, y: number, z: number];
    bbox: [
        west: number, south: number, min_alt: number,
        east: number, north: number, max_alt: number
    ];
    attributions: Attributions.Json;
}


export function applyInfoWithDefaults( info: Info ): Required<Info>
{
    return {
        ...info,
        id: info.id ?? null,
        version: info.version ?? "0.0",
        format: info.format,
        metadata: info.metadata ?? null,
        url: info.url ?? null,
        content_root: info.content_root,
    };
}


export function isCloudInfo( info: CloudInfo | Info ): info is CloudInfo
{
    return "fileinfo" in info;
}


/**
 * 点ごとに持つメタデータの並び
 *
 * WebGL2 では、各エントリを同じ名前の頂点バッファとして登録する ({@link mapray.PointCloud.Box.registerFloatVertexBuffer})。
 * WebGPU では読み込まれない。点は描かれ、{@link mapray.Viewer.addEventListenerForLog} へ点群ごとに 1 回、
 * `unsupported_feature` の警告 (`feature` は `"point cloud metadata"`) が出る。
 */
export interface Metadata {
    entries: UniformEntry[];
}



export interface UniformEntry {
    name: string;
    type: UniformType;
    size: number;
}



type UniformType = "float32";



/**
 * @experimental
 */
export class CacheManager {

    private _store: LocalForage;

    private _clear_on_start: boolean;

    private _format: string;

    private _layout: string;

    constructor( option: { name: string, clear_on_start: boolean, format: string, layout: string } ) {
        this._store = Util.localforage.createInstance( {
            name: CACHE_ENTRY_NAME,
            storeName: option.name,
            driver: Util.localforage.INDEXEDDB,
        } );

        this._clear_on_start = option.clear_on_start ?? false;
        this._format = option.format;
        this._layout = option.layout;
    }


    async init(): Promise<void>
    {
        const stored = (
            this._clear_on_start ? null :
            (await this._store.getItem( CACHE_LAYOUT_KEY )) as string | null
        );
        if ( stored === this._layout ) {
            return;
        }
        await this._store.clear();
        await this._store.setItem( CACHE_LAYOUT_KEY, this._layout );
    }


    private _getPath( level: number, x: number, y: number, z: number ): string
    {
        return level + "/" + x + "/" + y + "/" + z;
    }


    async get( level: number, x: number, y: number, z: number ): Promise<PointCloudProvider.Data | undefined>
    {
        const path = this._getPath( level, x, y, z );
        const buffers = (await this._store.getItem( path )) as [ headerBuffer: ArrayBuffer, bodyBuffer: ArrayBuffer, metadataBuffer?: ArrayBuffer ];
        if ( !buffers ) return undefined;
        const [ headerBuffer, bodyBuffer, metadataBuffer ] = buffers;
        const { header } = PointCloudProvider.readHeader( headerBuffer );

        // init() で破棄しきれなかったエントリが残っていた場合の保険
        if ( bodyBuffer.byteLength !== header.numPoints * PointCloudProvider.getPointStride( this._format ) ) {
            return undefined;
        }

        const body = PointCloudProvider.createBody( this._format, bodyBuffer, 0, header.numPoints );
        const metadata = (
            header.numMeta === 0 ? undefined:
            new Float32Array(
                metadataBuffer ? new Float32Array( metadataBuffer ) :
                new Float32Array( header.numPoints * header.numMeta ).fill( 0 )
            )
        );
        return { header, body, metadata };
    }


    async put( level: number, x: number, y: number, z: number, data: PointCloudProvider.Data ): Promise<void>
    {
        const path = this._getPath( level, x, y, z );
        const { buffer: headerBuffer } = PointCloudProvider.writeHeader( data.header );

        const buffers = [
            headerBuffer,
            data.body.buffer.slice(
                data.body.byteOffset,
                data.body.byteOffset + data.body.byteLength
            ),
        ];

        if ( data.metadata ) {
            buffers.push( data.metadata.buffer.slice(
                data.metadata.byteOffset,
                data.metadata.byteOffset + data.metadata.byteLength
            ) );
        }

        await this._store.setItem( path, buffers );
    }


    static async getCacheEntries(): Promise<string[]>
    {
        const db = await new Promise<IDBDatabase>( ( resolve, reject ) => {
            const request = window.indexedDB.open( CACHE_ENTRY_NAME );
            request.onsuccess       = _event => { resolve( request.result ); };
            request.onerror         = error  => { reject( error ); };
        } );
        const storeNames = [];
        for ( const name of db.objectStoreNames ) {
            if ( name === "local-forage-detect-blob-support" ) continue;
            storeNames.push( name );
        }
        db.close();
        return storeNames;
    }


    static async clearCacheEntries() {
        return await Util.localforage.dropInstance( {
            name: CACHE_ENTRY_NAME,
        } );
    }
}


const CACHE_ENTRY_NAME = "mapray-point-cloud";


/** タイルのパスと衝突しないキー */
const CACHE_LAYOUT_KEY = "@@layout";



} // namespace PointCloudProvider



export default PointCloudProvider;
