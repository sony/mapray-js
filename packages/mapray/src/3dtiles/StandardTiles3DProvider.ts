import Tiles3DProvider from "./Tiles3DProvider";
import { TileJson } from "./Tiles3DTypes";
import Resource, { URLResource } from "../Resource";
import { MaprayError, LogCode } from "../MaprayError";
import { type Attribution, copyAttributionSource, dropLogoDisplay } from "../Attribution";


/**
 * 標準 3D Tiles プロバイダ
 *
 * tileset.json の URL を指定して OGC 3D Tiles データセットを読み込む標準的なプロバイダ。
 *
 * ```ts
 * const provider = new mapray.StandardTiles3DProvider( { url: "https://example.com/tileset.json" } );
 * const scene = viewer.b3d_collection.createTiles3DScene( provider );
 * ```
 *
 * tileset や glTF が出典を持たないデータは、{@link StandardTiles3DProvider.Option.attributions} で出典を与える。
 *
 * ```ts
 * const provider = new mapray.StandardTiles3DProvider( { url }, {
 *     attributions: [ "出典：「3D都市モデル（Project PLATEAU）港区（2023年度）」（国土交通省）" ]
 * } );
 * const scene = viewer.b3d_collection.createTiles3DScene( provider, { show_attributions: true } );
 * ```
 *
 * @see {@link mapray.Tiles3DScene}
 */
class StandardTiles3DProvider extends Tiles3DProvider {

    /**
     * @param resource  ルートタイルのリソース情報
     * @param options  プロバイダオプション
     */
    constructor( resource: Resource | StandardTiles3DProvider.ResourceInfo, options?: StandardTiles3DProvider.Option )
    {
        const { attributions, ...provider_options } = options ?? {};
        super( new StandardTiles3DProvider.Hook( resource, attributions ), provider_options );
    }

}



namespace StandardTiles3DProvider {



/**
 * ルートタイルのリソース情報
 */
export interface ResourceInfo {
    /** tileset.json の URL */
    url: string;

    /** リソースのオプション */
    option?: Resource.Option;
}



/**
 * 標準 3D Tiles プロバイダのオプション
 */
export interface Option extends Tiles3DProvider.Option {

    /**
     * このデータセットの出典
     *
     * 文字列か {@link mapray.Attribution.Json} を並べる。文字列は `{ display: 文字列 }` と同じ。
     * tileset や glTF が出典を持たないデータ (PLATEAU など) で指定する。
     * 出し方は {@link mapray.Tiles3DScene.Option.show_attributions} を参照。
     * 配列は構築時に複製するため、後から書き換えても変わらない。
     */
    attributions?: ( string | Attribution.Json )[];
}



/**
 * 標準 3D Tiles プロバイダフックの実装
 */
export class Hook implements Tiles3DProvider.Hook {

    /** コンストラクタに渡されたリソース (tileset か cloud info)。init() のたびにここから読む */
    private _info_resource: Resource;

    private _resource: Resource;

    private _attributions: readonly ( string | Attribution.Json )[];


    /**
     * @param resource  ルートタイルのリソース
     * @param attributions  このデータセットの出典 ({@link StandardTiles3DProvider.Option.attributions})
     */
    constructor( resource: Resource | StandardTiles3DProvider.ResourceInfo, attributions?: readonly ( string | Attribution.Json )[] )
    {
        if ( resource instanceof Resource ) {
            this._info_resource = resource;
        }
        else if ( resource.url ) {
            this._info_resource = new URLResource( resource.url, resource.option );
        }
        else {
            throw new Error( "unsupported resource" );
        }
        this._resource = this._info_resource;
        this._attributions = Object.freeze( ( attributions ?? [] ).map( copyAttributionSource ) );
    }


    /**
     * タイルプロバイダを初期化しルートタイルをリクエストする。
     *
     * - 初期化、リクエストに失敗した場合は reject する。中断された場合は null を返す。
     *
     * @param options  リクエストのオプション (中断信号など)
     * @returns       ルートタイルの情報 (中断された場合は null)
     */
    async init( options?: Tiles3DProvider.RequestOption ): Promise<Tiles3DProvider.RootInfo | null>
    {
        try {
            return await this._loadRootInfo( options );
        }
        catch ( error ) {
            // 中断は失敗ではない
            if ( options?.signal?.aborted ) return null;
            throw error;
        }
    }


    private async _loadRootInfo( options?: Tiles3DProvider.RequestOption ): Promise<Tiles3DProvider.RootInfo>
    {
        const load_opts = options?.signal ? { signal: options.signal } : undefined;
        const json = await this._info_resource.loadAsJson( load_opts );

        if ( !Tiles3DProvider.isCloudInfo( json ) ) {
            this._resource = this._info_resource;
            return {
                tile_json: json as TileJson,
                attributions: [ ...this._attributions ]
            };
        }

        const attributions: ( string | Attribution.Json )[] = [ ...this._attributions ];

        // logo_display は Mapray Cloud から読んだときだけ使う
        const trusted = this._info_resource.isFromMaprayCloud();
        for ( const attribution of json.attributions ) {
            // 形が合わない要素は捨てる。文字列はそのまま、オブジェクトは Attribution.createFromJson() が項目をそろえる
            if ( typeof attribution !== "string" && ( attribution === null || typeof attribution !== "object" ) ) {
                continue;
            }
            const copy = copyAttributionSource( attribution as string | Attribution.Json );
            attributions.push( trusted || typeof copy === "string" ? copy : dropLogoDisplay( [ copy ] )[0] );
        }

        this._resource = this._info_resource.resolveResource( json.url );

        const tile_json = await this._resource.loadAsJson( load_opts );
        return {
            tile_json: tile_json as TileJson,
            attributions: attributions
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
        // 空・`?q`・`#f` は root tileset の文書そのものを指す (RFC 3986 5.2.2)。URLResource はディレクトリと連結するので、文書の URL から作る
        if ( ( content_uri === "" || content_uri[0] === "?" || content_uri[0] === "#" ) && this._resource instanceof URLResource ) {
            const url = this._resource.url;
            const end = url.search( content_uri[0] === "?" ? /[?#]/ : /#/ );
            content_uri = ( end < 0 ? url : url.slice( 0, end ) ) + content_uri;
        }
        const load_opts = options?.signal ? { signal: options.signal } : {};
        try {
            if ( type === "JSON" ) {
                return await this._resource.loadSubResourceAsJson( content_uri, load_opts ) as TileJson;
            }
            if ( type === "ARRAYBUFFER" ) {
                return await this._resource.loadSubResourceAsBinary( content_uri, load_opts );
            }
            throw new MaprayError( LogCode.INVALID_VALUE, "unsupported content type: " + String( type ), { feature: "content type" } );
        }
        catch ( error ) {
            // シーンを外したときなどの中断は失敗ではない
            if ( options?.signal?.aborted ) return null;
            throw error;
        }
    }

}



} // namespace StandardTiles3DProvider



export default StandardTiles3DProvider;
