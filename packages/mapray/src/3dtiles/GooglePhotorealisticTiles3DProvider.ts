import { TileJson } from "./Tiles3DTypes";
import Tiles3DProvider from "./Tiles3DProvider";
import { Tiles3DNode } from "./Tiles3DNode";
import { MaprayError, LogCode } from "../MaprayError";
import { type Attribution, copyAttributionSource } from "../Attribution";

/**
 * Photorealistic 3D Tiles プロバイダ
 *
 * Google Map Tiles API の Photorealistic 3D Tiles を読み込むプロバイダ。
 * API キーが必要である。セッション ID の管理は内部で行われる。
 *
 * @see {@link mapray.Tiles3DScene}
 */
class GooglePhotorealisticTiles3DProvider extends Tiles3DProvider {

    /**
     * @param resource  API キーを含むリソース情報
     * @param options   プロバイダのオプション
     */
    constructor( resource: GooglePhotorealisticTiles3DProvider.ResourceInfo, options?: GooglePhotorealisticTiles3DProvider.Option )
    {
        super( new GooglePhotorealisticTiles3DProvider.Hook( resource, options?.attributions ), {
            relative_content_path: false
        } );
    }

}


// セッションは root 取得から少なくとも 3 時間有効 (Map Tiles API の "Photorealistic 3D Tiles")。
// 日次クォータは root 取得で数えるので、この間の 400 では取り直さない。
const SESSION_LIFETIME = 3 * 60 * 60 * 1000;

// 取り直しに失敗したときに、400 のたびに root を取りに行かないための間隔
const RENEW_RETRY_INTERVAL = 60 * 1000;



namespace GooglePhotorealisticTiles3DProvider {



/**
 * リソース情報
 */
export interface ResourceInfo {
    /** Google Map Tiles API の API キー */
    api_key: string;
}



/**
 * プロバイダのオプション
 */
export interface Option {
    /**
     * このデータセットの出典
     *
     * 形は {@link mapray.StandardTiles3DProvider.Option.attributions} と同じ。
     */
    attributions?: ( string | Attribution.Json )[];
}



/**
 * Photorealistic 3D Tiles プロバイダフックの実装
 */
export class Hook implements Tiles3DProvider.Hook {

    private _prefix: string;
    private _root_url: string;
    private _api_key: string;
    private _session_id: string;
    private _retired_sessions: Set<string>;
    private _renew_after: number;
    private _renewing: Promise<void> | null;
    private _attributions: readonly ( string | Attribution.Json )[];

    /**
     * @param resource      API キーを含むリソース情報
     * @param attributions  このデータセットの出典 ({@link GooglePhotorealisticTiles3DProvider.Option.attributions})
     */
    constructor( resource: GooglePhotorealisticTiles3DProvider.ResourceInfo, attributions?: readonly ( string | Attribution.Json )[] )
    {
        this._attributions = Object.freeze( ( attributions ?? [] ).map( copyAttributionSource ) );
        this._prefix = "https://tile.googleapis.com";
        this._root_url = "/v1/3dtiles/root.json";
        this._api_key = resource.api_key;
        this._session_id = "";
        this._retired_sessions = new Set();
        this._renew_after = 0;
        this._renewing = null;
    }


    /**
     * タイルプロバイダを初期化しルートタイルをリクエストする。
     *
     * - 初期化、リクエストに失敗した場合は reject する。中断された場合は null を返す。
     *
     * @param options  リクエストのオプション (中断信号など)
     * @returns       ルートタイルの情報 (中断された場合は null)
     */
    async init( options?: Tiles3DProvider.RequestOption ): Promise<Tiles3DProvider.RootInfo | null> {
        let root: { tile: TileJson, session_id: string };
        try {
            root = await this._fetchRoot( options );
        }
        catch ( error ) {
            // シーンを外したときなどの中断は失敗ではない
            if ( options?.signal?.aborted ) return null;
            throw error;
        }
        this._setSession( root.session_id );

        // root.json は完全な tileset なので、content_uri はセッション ID の取り出しにだけ使い、取得しない。
        return {
            tile_json: root.tile,
            attributions: [ ...this._attributions ]
        };
    }


    /**
     * 3D Tiles コンテンツをリクエストする。
     *
     * - リクエストに失敗した場合は reject する。中断された場合は null を返す。
     *
     * @param content_uri  タイルが持つ content uri
     * @param type  リクエストするファイルのタイプ
     * @param options  リクエストのオプション (中断信号など)
     * @returns           `type` が `"JSON"` なら tileset JSON、`"ARRAYBUFFER"` なら ArrayBuffer (中断された場合は null)
     */
    async requestContent( content_uri: string, type: Tiles3DProvider.ContentType, options?: Tiles3DProvider.RequestOption ): Promise<Tiles3DProvider.TileJson | ArrayBuffer | null>
    {
        try {
            return await this._requestContent( content_uri, type, options, true );
        }
        catch ( error ) {
            // シーンを外したときなどの中断は失敗ではない
            if ( options?.signal?.aborted ) return null;
            throw error;
        }
    }


    private async _requestContent( content_uri: string, type: Tiles3DProvider.ContentType, options: Tiles3DProvider.RequestOption | undefined, may_renew: boolean ): Promise<TileJson | ArrayBuffer>
    {
        const url = this._resolveUrl( content_uri );
        if ( !url ) {
            throw new MaprayError( LogCode.REJECTED_URL, "content uri is not on the Map Tiles API origin: " + content_uri, { url: content_uri } );
        }

        // content_uri に有効な session があればそれを使い、無いか退役済みなら今のセッションを付ける。
        const uri_session = url.searchParams.get( "session" );
        if ( ( uri_session === null || this._retired_sessions.has( uri_session ) ) && this._session_id ) {
            url.searchParams.set( "session", this._session_id );
        }
        url.searchParams.set( "key", this._api_key );
        const used_session = url.searchParams.get( "session" );

        const response = await fetch( url.toString(), options?.signal ? { signal: options.signal } : undefined );

        // セッションの期限切れは 400 で返る (Map Tiles API の "Handling errors")。
        // 取り直しても直らない 400 があるので、再試行は 1 回だけにする。
        if ( response.status === 400 && may_renew && used_session !== null && await this._renewSession( used_session ) ) {
            return this._requestContent( content_uri, type, options, false );
        }

        if ( !response.ok ) {
            throw new MaprayError( LogCode.FETCH_ERROR, "HTTP " + response.status + " " + response.statusText, { url: url.toString() } );
        }
        if ( type === "JSON" ) {
            return response.json() as Promise<TileJson>;
        }
        else if ( type === "ARRAYBUFFER" ) {
            return response.arrayBuffer();
        }
        else {
            throw new MaprayError( LogCode.INVALID_VALUE, "unsupported content type: " + String( type ), { feature: "content type" } );
        }
    }


    /**
     * `used_session` が期限切れなら root を取り直してセッションを切り替える。
     *
     * @returns 今のセッションが `used_session` と違う (再試行する価値がある) とき true
     */
    private async _renewSession( used_session: string ): Promise<boolean>
    {
        if ( used_session === this._session_id && !this._renewing && Date.now() >= this._renew_after ) {
            this._renewing = this._fetchRoot().then( root => {
                this._setSession( root.session_id );
            } ).catch( () => {
                // 取り直しの失敗は、元の要求の失敗として呼び出し元に届く
                this._renew_after = Date.now() + RENEW_RETRY_INTERVAL;
            } ).finally( () => {
                this._renewing = null;
            } );
        }
        if ( this._renewing ) {
            await this._renewing;
        }
        return this._session_id !== used_session;
    }


    private _setSession( session_id: string ): void
    {
        if ( this._session_id && this._session_id !== session_id ) {
            this._retired_sessions.add( this._session_id );
        }
        this._session_id = session_id;
        this._renew_after = Date.now() + SESSION_LIFETIME;
    }


    /**
     * root.json を取得し、そこからセッション ID を取り出す。
     *
     * 失敗したら reject する
     */
    private async _fetchRoot( options?: Tiles3DProvider.RequestOption ): Promise<{ tile: TileJson, session_id: string }>
    {
        const root_url = this._resolveUrl( this._root_url );
        if ( !root_url ) {
            throw new MaprayError( LogCode.REJECTED_URL, "root url is not on the Map Tiles API origin: " + this._root_url, { url: this._root_url } );
        }
        root_url.searchParams.set( "key", this._api_key );

        const response = await fetch( root_url.toString(), options?.signal ? { signal: options.signal } : undefined );
        if ( !response.ok ) {
            throw new MaprayError( LogCode.FETCH_ERROR, "HTTP " + response.status + " " + response.statusText + ": root.json", { url: root_url.toString() } );
        }
        const tile = await response.json() as TileJson;

        const content_uri = this._findContentUri( tile.root, 0 );
        if ( !content_uri ) {
            throw new MaprayError( LogCode.PARSE_ERROR, "root.json has no content uri to take the session from", { url: root_url.toString() } );
        }

        const session_id = this._getSessionID( content_uri );
        if ( !session_id ) {
            throw new MaprayError( LogCode.PARSE_ERROR, "the content uri in root.json has no session parameter", { url: root_url.toString() } );
        }

        return { tile, session_id };
    }


    /**
     * node の子孫から最初に見つかった content.uri を返す (node 自身は見ない)
     * @returns 見つからない、または深さ上限に達した場合は undefined
     */
    private _findContentUri( node: TileJson.Node, depth: number ) : string | undefined
    {
        // 壊れた JSON でスタックを溢れさせない (ツリー構築と同じ上限)
        if ( depth >= Tiles3DNode.MAX_NODE_DEPTH ) {
            return undefined;
        }

        for ( const child of node.children ?? [] ) {
            const content_uri = child.content?.uri;
            if ( content_uri ) {
                return content_uri;
            }

            if ( child.children ) {
                const result = this._findContentUri( child, depth + 1 );
                if ( result ) {
                    return result;
                }
            }
        }

        return undefined;
    }


    /**
     * uri から sessionID を取得
     */
    private _getSessionID( uri: string ): string | undefined
    {
        return this._resolveUrl( uri )?.searchParams.get( "session" ) ?? undefined;
    }


    /**
     * content_uri を this._prefix 基準の URL に解決する。外部データなので、別オリジンなら null を返す (呼び出し側が API キーを付ける)。
     */
    private _resolveUrl( content_uri: string ): URL | null
    {
        try {
            const url = new URL( content_uri, this._prefix );
            return url.origin === this._prefix ? url : null;
        }
        catch {
            return null;
        }
    }

}



} // namespace GooglePhotorealisticTiles3DProvider



export default GooglePhotorealisticTiles3DProvider;
