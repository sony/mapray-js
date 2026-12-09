import Util from "./util/Util";
import type { Matrix } from "./GeoMath";
import { Attributions } from "./Attribution";



/**
 * B3D データプロバイダ
 *
 * レンダラーに B3D データを与えるためのクラスである。
 * コンストラクタの引数によって実際の処理が決定されます。
 * 独自のB3dプロバイダを作成する際は、通常このクラスを直接継承するのではなく {@link B3dProvider.Hook} を用いる方法で行います。
 *
 * @see {@link mapray.StandardB3dProvider}
 * @see {@link mapray.Viewer}
 */
class B3dProvider {

    private _status = B3dProvider.Status.NOT_INITIALIZED;

    private readonly _init_resolvers = Util.withResolvers<Required<B3dProvider.Info>>();

    private _hook: B3dProvider.Hook;

    // init 後に確定する値
    private _info!: Required<B3dProvider.Info>;

    private _attributions?: Attributions;


    constructor( hook: B3dProvider.Hook ) {
        this._hook = hook;
    }


    /**
     * 初期化します。
     *
     * @see {@link B3dProvider.Hook.init}
     */
    async init( options?: { signal?: AbortSignal } ): Promise<Required<B3dProvider.Info>>
    {
        if ( this._status !== B3dProvider.Status.NOT_INITIALIZED ) {
            return await this._init_resolvers.promise;
        }
        this._status = B3dProvider.Status.INITIALIZING;
        try {
            const info = B3dProvider.applyInfoWithDefaults( await this._hook.init( options ) );
            this._info = info;
            if ( info.attributions ) {
                this._attributions = Attributions.createFromJson( info.attributions );
            }
            this._status = B3dProvider.Status.INITIALIZED;
            this._init_resolvers.resolve( this._info );
            return this._info;
        }
        catch ( err ) {
            this._status = B3dProvider.Status.ERROR;
            this._init_resolvers.reject( err );
            throw err;
        }
    }


    getInfo(): Required<B3dProvider.Info>
    {
        switch ( this._status ) {
            case B3dProvider.Status.NOT_INITIALIZED:
            case B3dProvider.Status.INITIALIZING:    throw new Error( "info is missing: provider not loaded" );
            case B3dProvider.Status.ERROR:           throw new Error( "info is missing: provider failed to initialize" );
            default:                                 return this._info;
        }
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
     * リクエスト可能な状態かを返す。
     */
    isReady(): boolean {
        return this._status == B3dProvider.Status.INITIALIZED;
    }


    /**
     * B3D タイルデータを要求
     *
     * @param level  タイルのレベル
     * @param x      タイルの x 座標
     * @param y      タイルの y 座標
     * @param z      タイルの z 座標
     * @param options.signal  リクエストキャンセル用のシグナル
     *
     * @return {@link B3dProvider.Hook.requestTile}
     */
    requestTile( level: number, x: number, y: number, z: number, options?: { signal?: AbortSignal } ): Promise<ArrayBuffer>
    {
        return this._hook.requestTile( level, x, y, z, options );
    }

}



namespace B3dProvider {



/**
 * B3D データプロバイダフック
 *
 * 独自のB3Dプロバイダを作成する際に利用します。
 */
export interface Hook {

    /**
     * タイルプロバイダを初期化しリクエストできる状態にします。
     *
     * - リクエストできる状態に遷移できなかった場合は必ず例外をスローします
     * - この関数は2回以上呼ばれることはありません
     *
     * @param options.signal 中断信号（可能であれば処理を中断する）
     * @returns タイルプロバイダの情報
     */
    init( options?: { signal?: AbortSignal } ): Promise<B3dProvider.Info>;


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
     * @param  options.signal  中断信号（可能であれば処理を中断する）
     *
     * @return リクエスト結果
     */
    requestTile( level: number, x: number, y: number, z: number, options?: { signal?: AbortSignal } ): Promise<ArrayBuffer>;
}



export interface CloudInfo {
    url: string;
    fileinfo: Info;
    attributions: Attributions.Json;
}


/**
 * B3d データプロバイダの
 */
export interface Info {
    format: number;
    rho: number;
    tile_format: number;
    transform: Matrix;
    url?: string | null;
    attributions: Attributions.Json;
}


export function applyInfoWithDefaults( info: Info ): Required<Info>
{
    return { ...info,
        url: info.url ?? null,
    };
}


export function isCloudInfo( info: CloudInfo | Info ): info is CloudInfo
{
    return "fileinfo" in info;
}



/** @internal */
export const enum Status {

    /**
     * 初期状態であり、読み込みが開始されていない状態。
     */
    NOT_INITIALIZED = "@@_B3dProvider.Status.NOT_INITIALIZED",

    /**
     * 読み込みが開始されたが、まだ完了していない状態。
     * 正常に処理が完了すると INITIALIZED 、何らかのエラーが発生した場合は ERROR となる。
     */
    INITIALIZING = "@@_B3dProvider.Status.INITIALIZING",

    /**
     * 読み込みが完了し、リクエストを処理できる状態。
     */
    INITIALIZED = "@@_B3dProvider.Status.INITIALIZED",

    /**
     * エラーが発生し、リクエストを処理できない状態。
     */
    ERROR = "@@_B3dProvider.Status.ERROR",
}



} // namespace B3dProvider



export default B3dProvider;
