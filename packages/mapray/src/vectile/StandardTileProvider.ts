import { TileProvider } from "./TileProvider";
import Resource, { URLResource } from "../Resource";
import { RequestResult } from "../RequestResult";
import { Json, isObject, isArray } from "../util/json_type";
import CredentialMode from "../CredentialMode";

type Area     = TileProvider.Area;
type MetaData = TileProvider.MetaData;


/**
 * ベクトルタイルのための汎用的なプロバイダ実装である。
 *
 * {@link constructor} の第一引数でデータを指定する。
 * 指定可能なオブジェクトは下記
 *
 * - (a) {@link mapray.cloud.CloudApi CloudApi} から取得した `VectileDatasetResource`
 * - (b) 任意の {@link mapray.Resource} オブジェクト
 * - (c) 任意の {@link ResourceInfo} オブジェクト
 *
 * このうち (a) については、MaprayCloud 仕様に基づきアクセスを行う。
 * (b), (c) については、それぞれのオブジェクトが示す場所を基準とし、下記2種類の相対パスに対してアクセスを行う。
 *
 * {@link requestMeta | requestMeta()} は次の URL のオブジェクトを要求する。
 * ```
 * `${resource}/${options.metadata_path}`
 * ```
 *
 * {@link requestTile | requestTile( area )} は次の URL のオブジェクトを要求する。
 * ```
 * `${resource}/${area.z}/${area.x}/${area.y}${options.tile_suffix}
 * ```
 *
 * @see {@link constructor}, {@link Option}
 */
class StandardTileProvider extends TileProvider {

    /**
     * @param resource - Vectileデータセット か データの場所
     * @param options - オプション辞書
     */
    constructor( resource: Resource | StandardTileProvider.ResourceInfo, options: StandardTileProvider.Option = {} )
    {
        super();

        if ( !options.metadata && !options.metadata_path ) {
            throw new Error( "either metadata or metadata_path is required" );
        }
        this._metadata = options.metadata;
        this._metadata_path = options.metadata_path;

        if ( options.tile_url_pattern ) {
            const tile_url_pattern = options.tile_url_pattern;
            this._create_tile_path = ( area: Area ) => {
                return (
                    tile_url_pattern
                    .replace( "{x}", area.x.toString() )
                    .replace( "{y}", area.y.toString() )
                    .replace( "{z}", area.z.toString() )
                );
            };
        }
        else {
            const tile_suffix = options.tile_suffix ?? ".pbf";
            this._create_tile_path = ( area: Area ) => {
                return area.z + "/" + area.x + "/" + area.y + tile_suffix;
            }
        }

        if ( resource instanceof Resource ) {
            this._resource = resource;
        }
        else {
            const meta_credentials = resource.meta_credentials ?? CredentialMode.SAME_ORIGIN;
            const meta_headers     = Object.assign( {}, resource.meta_headers );

            const tile_credentials = resource.tile_credentials ?? CredentialMode.SAME_ORIGIN;
            const tile_headers     = Object.assign( {}, resource.tile_headers );
            this._resource = new URLResource( resource.url, {
                    transform: ( url: string, type: any ) => {
                        if ( url === this._metadata_path ) {
                            return {
                                url,
                                credentials: meta_credentials,
                                headers: meta_headers,
                            };
                        }
                        else {
                            return {
                                url,
                                credentials: tile_credentials,
                                headers: tile_headers,
                            };
                        }
                    },
            });
        }
    }


    // from TileProvider
    override requestMeta(): RequestResult<MetaData>
    {
        const controller = new AbortController();
        return {
            promise: this._getMetaData( controller.signal ),
            canceller: () => { controller.abort(); },
        };
    }


    // from TileProvider
    override requestTile( area: Area ): RequestResult<ArrayBuffer>
    {
        const controller = new AbortController();

        return {
            promise: this._resource.loadSubResourceAsBinary( this._create_tile_path( area ), { signal: controller.signal } ),
            canceller: () => { controller.abort(); },
        };
    }


    /**
     * `MetaData` インスタンスを取得 (Promise)
     */
    private async _getMetaData( signal: AbortSignal ): Promise<MetaData>
    {
        let attributions = this._metadata?.attributions;
        let min_level: number;
        let max_level: number;

        if ( this._metadata_path ) {
            const json_meta = await this._resource.loadSubResourceAsJson( this._metadata_path, { signal } ) as Json;

            if ( !isObject( json_meta ) ) {
                // 予期しないデータ形式
                throw new SyntaxError( "invalid meta data" );
            }

            if ( isArray( json_meta.vector_layers ) ) { // Mapray Cloud Format
                const vector_layer = json_meta.vector_layers[0];
                if ( !isObject( vector_layer ) ) throw new SyntaxError( "invalid meta data: vector_layers" );
                if ( typeof vector_layer.minzoom !== "number" ) throw new SyntaxError( "invalid meta data: minzoom" );
                if ( typeof vector_layer.maxzoom !== "number" ) throw new SyntaxError( "invalid meta data: maxzoom" );
                min_level = vector_layer.minzoom;
                max_level = vector_layer.maxzoom;
            }
            else { // Tippecanoe format
                if ( typeof json_meta.minzoom !== "string" ) throw new SyntaxError( "invalid meta data: minzoom" );
                if ( typeof json_meta.maxzoom !== "string" ) throw new SyntaxError( "invalid meta data: maxzoom" );
                min_level = parseInt( json_meta.minzoom );
                max_level = parseInt( json_meta.maxzoom );
            }
            if ( this._metadata ) { // merge regions
                min_level = Math.max( min_level, this._metadata.min_level );
                max_level = Math.min( max_level, this._metadata.max_level );
            }
        }
        else if ( this._metadata ) {
            min_level = this._metadata.min_level;
            max_level = this._metadata.max_level;
        }
        else {
            throw new Error( "either metadata or metadata_path is required" );
        }

        // メタデータを返す
        return { min_level, max_level, attributions };
    }


    private _resource!: Resource;

    private readonly _metadata?: MetaData;
    private readonly _metadata_path?: string;
    private readonly _create_tile_path: ( area: Area ) => string;

}

const STANDARD_TILE_URL_PATTERN = new RegExp( "^(.+)\\{z\\}/\\{x\\}/\\{y\\}(.*)$" ); // [...]{z}/{x}/{y}[...] : url, suffix

const HTML_LINK_PATTERN          = new RegExp("(.*)<a([^>]*)>([^<]*)</a>(.*)");                // [...]<a[...]>[...]</a>[...] : prev, attributes, inner, next
const HTML_LINK_HREF_PATTERN     = new RegExp(".*\\shref\\s*=\\s*('([^']+)'|\"([^\"]+)\").*"); // ... href = [["..."]|['...']] ...
const HTML_IMG_PATTERN           = new RegExp("(.*)<img([^>]*)/?\\s*>(.*)");                   // [...]<img[...]>[...] : prev, attributes, next
const HTML_IMG_SRC_PATTERN       = new RegExp(".*\\ssrc\\s*=\\s*('([^']+)'|\"([^\"]+)\").*");  // ... src = [["..."]|['...']] ... : src



namespace StandardTileProvider {


export interface ResourceInfo {

    /**
     * URL の先頭文字列
     */
    url: string;

    /**
     * メタデータ用のクレデンシャルモード
     *
     * @defaultValue {@link CredentialMode.SAME_ORIGIN}
     */
    meta_credentials?: CredentialMode;


    /**
     * メタデータのリクエストに追加するヘッダーの辞書
     *
     * @defaultValue `{}`
     */
    meta_headers?: Headers;


    /**
     * タイルデータ用のクレデンシャルモード
     *
     * @defaultValue {@link CredentialMode.SAME_ORIGIN}
     */
    tile_credentials?: CredentialMode;


    /**
     * タイルデータのリクエストに追加するヘッダーの辞書
     *
     * @defaultValue `{}`
     */
    tile_headers?: Headers;

}


/**
 * {@link StandardTileProvider.constructor} に与えるオプションの型である。
 *
 * Metadata
 *
 * `metadata` か `metadata_path` のうち少なくとも一方は値を指定しなければならない。
 * `metadata` と `metadata_path` の両方が指定された場合は両方の値が考慮される。
 */
export interface Option {

    /**
     * メタデータのパス
     */
    metadata_path?: string;

    /**
     * メタデータ
     */
    metadata?: MetaData;

    /**
     * タイルデータパスの末尾
     */
    tile_suffix?: string;

    /**
     * タイルデータパスのパターン
     */
    tile_url_pattern?: string;

}


/**
 * リクエストに追加するヘッダーの辞書
 *
 * @see {@link ResourceInfo.meta_headers}, {@link ResourceInfo.tile_headers}
 */
export interface Headers {

    /**
     * ヘッダー名とその値
     */
    [name: string]: string;

}

} // namespace StandardTileProvider


export { StandardTileProvider };
