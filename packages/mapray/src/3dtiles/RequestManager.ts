import Tiles3DProvider from "./Tiles3DProvider";
import { TileJson } from "./Tiles3DTypes";
import { Vector3 } from "../GeoMath";
import type { Tiles3DLoadContext, Tiles3DLoadScene } from "./Tiles3DLoadContext";
import { MaprayError, LogCode } from "../MaprayError";
import { validateTiles3DJson } from "./Tiles3DValidator";
import Tiles3DNode from "./Tiles3DNode";
import Tiles3DNodeContent from "./Tiles3DNodeContent";
import Tiles3DTileset from "./Tiles3DTileset";
import { normalizeTilesetJson } from "./normalizeTilesetJson";
import { isAllowedContentUri, resolveContentUri } from "./ContentUri";
import * as Tiles3DSupport from "./Tiles3DSupport";
import { validateB3dmHeader } from "./validateTileHeader";
import { validateGlbHeader } from "../gltf/validateGlbHeader";


class RequestManager {

    private _provider: Tiles3DProvider;

    private _request_contents: Set<Tiles3DNodeContent>;

    private _request_priorities: RequestManager.NodePriority[];

    private _requested_mesh_contents: Tiles3DNodeContent[];

    private _frame_request_count: number;

    private _max_frame_request_count: number;

    private _request_count: number;

    private _max_request_count: number;

    private _canceled: boolean;

    /** 送信中リクエストの中断信号 (content 単位) */
    private _abort_controllers: Map<Tiles3DNodeContent, AbortController>;

    private _scene: Tiles3DLoadScene;

    constructor( scene: Tiles3DLoadScene, max_request_count: number, max_frame_request_count: number )
    {
        this._scene = scene;
        this._provider = scene.provider;
        this._request_contents = new Set();
        this._request_priorities = [];
        this._requested_mesh_contents = [];
        this._frame_request_count = 0;
        this._max_frame_request_count = max_frame_request_count;
        this._request_count = 0;
        this._max_request_count = max_request_count;
        this._canceled = false;
        this._abort_controllers = new Map();
    }


    /**
     * リクエストを取り消す
     *
     * 送信中のリクエストは AbortSignal で中断する (中断を実装しない
     * provider では通信は続くが、完了通知は破棄される)。
     * @internal
     */
    cancel()
    {
        this._canceled = true;
        this._request_contents.clear();
        this._request_priorities = [];
        this._requested_mesh_contents = [];

        for ( const controller of this._abort_controllers.values() ) {
            controller.abort();
        }
        this._abort_controllers.clear();
    }


    /**
     * 指定した content の送信中リクエストを中断する
     *
     * 中断は失敗ではないので status は "NONE" に戻し、再訪時に
     * 通常のリクエストとして出し直せるようにする。
     * @returns 中断したら true
     * @internal
     */
    abortRequest( content: Tiles3DNodeContent ): boolean
    {
        const controller = this._abort_controllers.get( content );
        if ( !controller ) {
            return false;
        }

        this._abort_controllers.delete( content );
        this._request_contents.delete( content );
        content.setStatus( "NONE" );
        controller.abort();

        return true;
    }


    update( camera_pos: Vector3 )
    {
        if ( this._canceled ) {
            return;
        }

        this._requested_mesh_contents = [];

        const request_contents = Array.from( this._request_contents );

        this._updatePriority( camera_pos, request_contents );

        this._frame_request_count = 0;
        for ( const request_info of this._request_priorities ) {
            const request_content = request_contents[request_info.src_index];

            if ( this._request_count >= this._max_request_count ) {
                break;
            }

            this._startRequest( request_content );

            if ( this._frame_request_count >= this._max_frame_request_count ) {
                break;
            }
        }

        for ( const content of request_contents ) {
            if ( content.getRequestedMeshBuffer() ) {
                this._requested_mesh_contents.push( content );
            }
        }

        this._requested_mesh_contents.sort( ( a, b ) => {
            const node_a = a.getNode();
            const node_b = b.getNode();
            const priority_a = node_a.getBoundingBox().getDistance( camera_pos ) - node_a.getGeometricError();
            const priority_b = node_b.getBoundingBox().getDistance( camera_pos ) - node_b.getGeometricError();

            return priority_a - priority_b;
        } );

        this._request_contents.clear();
        this._request_priorities  = [];
    }


    /**
     * リクエスト候補として登録
     * 優先度が低いものはリクエストされない場合がある
     */
    requestContent( content: Tiles3DNodeContent )
    {
        this._request_contents.add( content );
    }


    /**
     * リクエストが成功したメッシュコンテンツを取得
     */
    getRequestedMeshContents()
    {
        return this._requested_mesh_contents;
    }


    /**
     * 取得中のリクエストと、取得済みでメッシュ化を待つコンテンツの数
     */
    getNumLoading(): number
    {
        return this._request_count + this._requested_mesh_contents.length;
    }


    private _updatePriority( camera_pos: Vector3, request_contents: Tiles3DNodeContent[] )
    {
        // 外部 tileset (TILE) は配下のメッシュを決めるので、メッシュ (MESH) より常に先に取る。値は TILE を先頭に出すための印。
        const tile_priority_offset = 100000;

        for ( let i = 0; i < request_contents.length; ++i ) {
            const content = request_contents[i];
            const node = request_contents[i].getNode();
            const distance = node.getBoundingBox().getDistance( camera_pos );

            this._request_priorities.push( { content: content, distance: distance, src_index: i } );
        }

        this._request_priorities.sort( ( a, b ) => {
            const priority_a = ( a.content.getType() === "TILE" ? tile_priority_offset : 0 );
            const priority_b = ( b.content.getType() === "TILE" ? tile_priority_offset : 0 );

            if ( priority_a === priority_b ) {
                return ( a.distance - a.content.getNode().getGeometricError() ) - ( b.distance - b.content.getNode().getGeometricError() );
            }

            return priority_b - priority_a;
        } );
    }


    private _startRequest( content: Tiles3DNodeContent )
    {
        const request_url = resolveContentUri( content.getNode().getContentBaseUrl(), content.uri );

        if ( content.getType() === "TILE" ) {
            this._loadTile( content, request_url );
        }
        else if ( content.getType() === "MESH" ) {
            this._loadMesh( content, request_url );
        }
        else if ( content.getType() === "UNKNOWN" ) {
            this._loadUnknown( content, request_url );
        }
    }


    /**
     * タイル(json)をリクエストし、子ノードに設定
     */
    private _loadTile( content: Tiles3DNodeContent, request_url: string )
    {
        if ( content.getStatus() !== "NONE" || this._rejectUnsafeUri( content ) ) {
            return;
        }

        // 自己参照 / 深さ超過は fetch 前に落とす (ノード・メッシュの際限ない増殖を防ぐ)
        if ( this._rejectUnsafeExternalTileset( content, request_url ) ) {
            return;
        }

        content.setRequestUrl( request_url );
        content.setStatus( "LOADING" );

        // BOM 付きや JSON でない中身を見分けるため、provider に JSON として解釈させずバイト列で受け取る
        this._fetchContent( content, request_url, "external tileset", ( buffer ) => {
            const json = RequestManager.parseJsonContent( buffer );
            if ( json === undefined || !RequestManager.isTilesetJson( json ) ) {
                content.resolveType( "NONE" );
                content.setStatus( "NONE" );
                this._scene.log( new MaprayError( LogCode.PARSE_ERROR,
                    "External tileset is not a tileset JSON (UTF-8 without BOM, with asset and root): " + request_url,
                    { url: request_url, feature: "json" } ) );
                return;
            }

            this._addExternalTileset( content, json, request_url );
        } );
    }


    /**
     * 取得した外部 tileset の root を content のノードの子に加える
     */
    private _addExternalTileset( content: Tiles3DNodeContent, json: TileJson, request_url: string )
    {
        const node = content.getNode();

        const tile = normalizeTilesetJson( json );

        // root と同じ許可リストを外部 tileset にも効かせる。未対応ならこの
        // tileset は読まない (root 全体は続くので warning)。
        const unsupported = Tiles3DSupport.findUnsupportedTilesetExtensions( tile.extensionsRequired );

        const unsupported_errors = unsupported.length === 0 ? [] : [ new MaprayError( LogCode.UNSUPPORTED_EXTENSION,
            "External tileset not loaded: unsupported required extension(s): " + unsupported.join( ", " ) + ": " + request_url,
            { feature: unsupported.join( ", " ), url: request_url } ) ];

        this._scene.mergeExternalTilesetInfo( tile.extensionsUsed ?? [], tile.extensionsRequired ?? [], unsupported_errors );

        if ( unsupported_errors.length > 0 ) {
            content.setStatus( "FAILED" );
            for ( const error of unsupported_errors ) {
                this._scene.log( error );
            }
            return;
        }

        RequestManager.reportValidationErrors( this._scene, tile, request_url );

        // geometricError のスケーリングは Tiles3DNode が tile transform から掛けるので、ここでは掛けない。

        const loaded_node = new Tiles3DNode(
            node.getScene(), new Tiles3DTileset( tile, node.tileset ), tile.root, node, {
                relative_content_path: this._provider.options.relative_content_path
            }
        );

        loaded_node.markAsLoadedTilesetRoot();
        node.children.push( loaded_node );
        content.setStatus( "LOADED" );
    }


    /**
     * 拡張子で形式が決まらない content を取得し、中身で形式を決める
     *
     * 仕様 (Tile JSON の content): 形式は header の magic で、JSON なら外部 tileset と判定する。
     */
    private _loadUnknown( content: Tiles3DNodeContent, request_url: string )
    {
        if ( content.getStatus() !== "NONE" || this._rejectUnsafeUri( content ) ) {
            return;
        }

        content.setStatus( "LOADING" );
        content.setRequestUrl( request_url );

        this._fetchContent( content, request_url, "3D Tiles content", ( buffer ) => {
            const magic = RequestManager.readContentMagic( buffer );
            if ( magic === "glTF" || magic === "b3dm" ) {
                const file_type = magic === "glTF" ? "glb" : "b3dm";
                if ( this._rejectInvalidHeader( content, file_type, buffer, request_url ) ) {
                    return;
                }
                content.resolveType( "MESH", file_type );
                content.setStatus( "NONE" );
                content.setRequestedMeshBuffer( buffer );
                this._requested_mesh_contents.push( content );
                return;
            }

            const json = magic === undefined ? RequestManager.parseJsonContent( buffer ) : undefined;
            if ( json === undefined || !RequestManager.isTilesetJson( json ) ) {
                // 拡張子で未対応と分かる形式 (pnts 等) と同じく、読まずにログに出す。glTF の JSON もここに来る
                const feature = magic ?? ( json ? "json" : "unknown" );
                content.resolveType( "NONE" );
                content.setStatus( "NONE" );
                this._scene.log( new MaprayError( LogCode.UNSUPPORTED_FORMAT,
                    "Unsupported content format" + ( feature !== "unknown" ? " (" + feature + ")" : "" ) + ": " + request_url,
                    { url: request_url, feature: feature } ) );
                return;
            }

            content.resolveType( "TILE" );
            content.getNode().updateChildContentBaseUrl();

            if ( this._rejectUnsafeExternalTileset( content, request_url ) ) {
                return;
            }

            this._addExternalTileset( content, json, request_url );
        } );
    }


    /**
     * content のバイト列を取得し、届いたものを `on_loaded` へ渡す
     *
     * 枠の確保と返却、中断、空応答、{@link _rejectOversized} はここで扱う。
     * @param request_url  provider へ渡し、失敗の通知にも載せる URL
     * @param kind         失敗の通知の文に入れる content の種類
     */
    private _fetchContent( content: Tiles3DNodeContent, request_url: string,
                           kind: string, on_loaded: ( buffer: ArrayBuffer ) => void )
    {
        ++this._request_count;
        ++this._frame_request_count;

        const release = this._createRequestSlotRelease();
        const controller = this._createAbortController( content );
        let fetched = false;

        // @ts-ignore: requestContent の戻り値は TileJson | ArrayBuffer | null の和で、"ARRAYBUFFER" 要求でも型では ArrayBuffer に絞れない
        this._provider.requestContent( request_url, "ARRAYBUFFER", { signal: controller.signal } ).then( ( buffer: ArrayBuffer | null ) => {
            if ( this._canceled ) {
                // 破棄済みシーンにはノードもメッシュも積まない
                return;
            }

            release();

            if ( controller.signal.aborted ) {
                // 中断済み: content の状態は abortRequest が戻している。届いたバッファは捨てる (常駐量に数えない)
                return;
            }

            this._abort_controllers.delete( content );

            if ( !buffer ) {
                // 中断済みなら上で戻っているので、ここの null は返すデータが無いという provider の答えで、失敗ではないのでログに出さない。
                // FAILED にすると、ノードが剪定されて NONE に戻るまで取り直さず、走査は中身の無いタイルとして親で穴埋めする
                content.setStatus( "FAILED" );
                return;
            }

            if ( this._rejectOversized( content, buffer, request_url ) ) {
                return;
            }

            fetched = true;
            on_loaded( buffer );
        } )
        .catch( ( error: unknown ) => {
            release();
            // on_loaded の例外は取得の後に起きるので、取得の失敗ではなく中身を読めなかったものとして出す
            this._onRequestRejected( content, controller, error,
                                     fetched ? "Failed to read " + kind + ": " : "Failed to fetch " + kind + ": ",
                                     fetched ? LogCode.PARSE_ERROR : LogCode.FETCH_ERROR );
        } );
    }


    /**
     * 循環参照または深さ上限超えの external tileset を、取得せずに報告する
     * @returns 退けたら true
     */
    private _rejectUnsafeExternalTileset( content: Tiles3DNodeContent, request_url: string ): boolean
    {
        if ( !this._isUnsafeExternalTileset( content, request_url ) ) {
            return false;
        }
        content.setStatus( "FAILED" );
        this._scene.log( new MaprayError( LogCode.REJECTED_URL,
            "Rejected external tileset (cycle or depth limit): " + request_url, { url: request_url } ) );
        return true;
    }


    /**
     * external tileset の循環参照または深さ上限超えか
     */
    private _isUnsafeExternalTileset( content: Tiles3DNodeContent, request_url: string ): boolean
    {
        let depth = 0;
        let node: Tiles3DNode | undefined = content.getNode();

        while ( node ) {
            let counts_for_depth = false;

            for ( const ancestor_content of node.contents ) {
                if ( ancestor_content.getType() !== "TILE" ) {
                    continue;
                }

                if ( ancestor_content !== content &&
                     ancestor_content.getRequestUrl() === request_url ) {
                    return true;
                }

                // ノードあたり 1 段として数える (自身またはロード済み TILE)
                if ( ancestor_content === content ||
                     ancestor_content.getRequestUrl() !== undefined ) {
                    counts_for_depth = true;
                }
            }

            if ( counts_for_depth ) {
                ++depth;
                if ( depth > RequestManager.MAX_EXTERNAL_TILESET_DEPTH ) {
                    return true;
                }
            }

            node = node.parent;
        }

        return false;
    }


    /**
     * メッシュをリクエストし、ノードに設定
     */
    private _loadMesh( content: Tiles3DNodeContent, request_url: string )
    {
        if ( content.getStatus() !== "NONE" || content.getRequestedMeshBuffer() || this._rejectUnsafeUri( content ) ) {
            return;
        }

        content.setStatus( "LOADING" );
        // glTF (gltf・glb・b3dm の glb) の外部 buffers[].uri / images[].uri はこの URL を基準に解決する (MeshLoader 側)
        content.setRequestUrl( request_url );

        this._fetchContent( content, request_url, "mesh content", ( buffer ) => {
            const file_type = content.getMeshFileType();
            const found = RequestManager.findContentMismatch( file_type, buffer );
            if ( found !== undefined ) {
                // 拡張子を信じて解析器へ渡さない。NONE にして細分は止めない
                content.resolveType( "NONE" );
                content.setStatus( "NONE" );
                this._scene.log( new MaprayError( LogCode.PARSE_ERROR,
                    "Content does not match its file extension (." + file_type + ", found " + found + "): " + request_url,
                    { url: request_url, feature: file_type } ) );
                return;
            }

            if ( this._rejectInvalidHeader( content, file_type, buffer, request_url ) ) {
                return;
            }

            content.setStatus( "NONE" );
            content.setRequestedMeshBuffer( buffer );

            this._requested_mesh_contents.push( content );
        } );
    }


    /**
     * 許可しないスキームの URI を持つ content を、provider へ渡さずに報告する
     *
     * 仕様 (URIs) が必須とするのは相対参照と data: だけで、file: 等を読む理由が無い。
     * FAILED にして再要求もしない (URI は変わらない)。
     * @returns 退けたら true
     */
    private _rejectUnsafeUri( content: Tiles3DNodeContent ): boolean
    {
        if ( isAllowedContentUri( content.uri ) ) {
            return false;
        }
        content.setStatus( "FAILED" );
        this._scene.log( new MaprayError( LogCode.REJECTED_URL,
            "Rejected content uri with a disallowed scheme: " + content.uri, { url: content.uri } ) );
        return true;
    }


    /**
     * {@link Tiles3DScene.max_content_bytes} を超えたバイト列を解析せずに捨てる
     *
     * provider は全体を 1 つの ArrayBuffer で返すので、判定できるのは取得後になる。
     * FAILED にして再要求しない (同じファイルは同じ大きさで返る)。
     * @returns 退けたら true
     */
    private _rejectOversized( content: Tiles3DNodeContent, buffer: ArrayBuffer, url: string | undefined ): boolean
    {
        const limit = this._scene.max_content_bytes ?? Number.POSITIVE_INFINITY;
        if ( buffer.byteLength <= limit ) {
            return false;
        }
        content.setStatus( "FAILED" );
        this._scene.log( new MaprayError( LogCode.EXCEEDED_LIMIT,
            "Content of " + buffer.byteLength + " bytes exceeds max_content_bytes (" + limit + "): " + url,
            { url: url, feature: "content_bytes" } ) );
        return true;
    }


    /**
     * glb / b3dm のヘッダと長さが食い違う content を、解析器へ渡さずにログに出す
     *
     * ワーカで落としても結果は同じ (FAILED) だが、ここで止めれば壊れたバッファを転送しない。
     * @returns 退けたら true
     */
    private _rejectInvalidHeader( content: Tiles3DNodeContent, file_type: string | undefined, buffer: ArrayBuffer, url: string | undefined ): boolean
    {
        const error = RequestManager.findHeaderError( file_type, buffer );
        if ( error === undefined ) {
            return false;
        }
        content.setStatus( "FAILED" );
        this._scene.log( new MaprayError( LogCode.PARSE_ERROR,
            "Content header is inconsistent (" + error + "): " + url, { url: url, feature: file_type } ) );
        return true;
    }


    /**
     * content のリクエスト用 AbortController を作って登録する
     */
    private _createAbortController( content: Tiles3DNodeContent ): AbortController
    {
        const controller = new AbortController();
        this._abort_controllers.set( content, controller );

        return controller;
    }


    /**
     * リクエストが reject したときの後始末
     *
     * 中断済みなら状態は {@link abortRequest} が戻しているので触らない。
     */
    private _onRequestRejected( content: Tiles3DNodeContent, controller: AbortController, error: unknown,
                                message_prefix: string, default_code: LogCode )
    {
        if ( controller.signal.aborted ) {
            // abort は正常系 (キャッシュ eviction 等) なのでログに出さない
            return;
        }

        this._abort_controllers.delete( content );

        if ( content.getStatus() === "LOADING" ) {
            this._scene.log( new MaprayError( MaprayError.codeOf( error, default_code ),
                message_prefix + content.getRequestUrl() + ": " + MaprayError.messageOf( error ),
                { url: content.getRequestUrl(), feature: error instanceof MaprayError ? error.feature : undefined } ) );
        }

        this._setFailedIfLoading( content );
    }


    /**
     * in-flight 枠を返す関数を作る
     *
     * リクエスト 1 件につき 1 回だけ減算する (成功ハンドラ内の例外で
     * catch も走った場合に二重減算しないため)。
     */
    private _createRequestSlotRelease(): () => void
    {
        let released = false;

        return () => {
            if ( released ) {
                return;
            }

            released = true;
            --this._request_count;
        };
    }


    /**
     * 読み込みが完了しなかったコンテンツを FAILED にする
     *
     * FAILED は NONE ではないため、トラバースは再リクエストしない (キャッシュ削除で NONE に戻るまで保留)。
     */
    private _setFailedIfLoading( content: Tiles3DNodeContent )
    {
        if ( content.getStatus() === "LOADING" ) {
            content.setStatus( "FAILED" );
        }
    }
}



namespace RequestManager {


/** external tileset のネスト上限 (循環参照とは別に深さでも止める) */
export const MAX_EXTERNAL_TILESET_DEPTH = 32;


/**
 * tileset JSON の検証結果をログに出す (読み込みは続くので warning)
 *
 * @param url  tileset の URL。root (省略) はログに url を載せない
 * @internal
 */
export function reportValidationErrors( context: Tiles3DLoadContext, tile: TileJson, url?: string ): void
{
    const where = url ?? "root JSON";
    const report = ( code: LogCode, message: string, feature: string ) =>
        context.log( new MaprayError( code, message, { feature: feature, url: url } ) );

    const validate_result = validateTiles3DJson( tile );
    for ( const format_error of validate_result.format_error ) {
        report( LogCode.PARSE_ERROR, format_error + " in " + where, "geometricError" );
    }
    for ( const file of validate_result.unsupported_file ) {
        report( LogCode.UNSUPPORTED_FORMAT, "Unsupported file type: " + file + " referenced in " + where, file );
    }
}


/** 3D Tiles の tile format が header 先頭に置く magic */
const CONTENT_MAGICS = [ "glTF", "b3dm", "i3dm", "pnts", "cmpt" ];


/**
 * @returns 先頭 4 バイトが tile format の magic ならその文字列
 * @internal
 */
export function readContentMagic( buffer: ArrayBuffer ): string | undefined
{
    if ( buffer.byteLength < 4 ) {
        return undefined;
    }
    const magic = String.fromCharCode( ...new Uint8Array( buffer, 0, 4 ) );
    return CONTENT_MAGICS.includes( magic ) ? magic : undefined;
}


/**
 * 拡張子で決めた形式と、取得した中身が食い違うかを調べる
 *
 * glb / b3dm は header の magic で、gltf は JSON のオブジェクトで始まるかで見る
 * (gltf の BOM は glTF 2.0「JSON Encoding」が RFC 8259 8.1 に委ねており、無視してよい)。
 * @returns 食い違えば中身から分かった形式 (分からなければ "unknown")、一致すれば undefined
 * @internal
 */
export function findContentMismatch( file_type: string | undefined, buffer: ArrayBuffer ): string | undefined
{
    const magic = readContentMagic( buffer );
    if ( file_type === "glb" && magic === "glTF" ) {
        return undefined;
    }
    if ( file_type === "b3dm" && magic === "b3dm" ) {
        return undefined;
    }
    if ( magic === undefined && startsWithJsonObject( buffer ) ) {
        return file_type === "gltf" ? undefined : "json";
    }
    return magic ?? "unknown";
}


/**
 * glb / b3dm のヘッダと本体の長さの食い違いを調べる (gltf の JSON は対象外)
 * @returns 食い違いの説明。問題なければ undefined
 * @internal
 */
export function findHeaderError( file_type: string | undefined, buffer: ArrayBuffer ): string | undefined
{
    if ( file_type === "glb" ) {
        return validateGlbHeader( buffer );
    }
    if ( file_type === "b3dm" ) {
        return validateB3dmHeader( buffer );
    }
    return undefined;
}


/**
 * 先頭 (BOM と JSON の空白を除く) が "{" か
 */
function startsWithJsonObject( buffer: ArrayBuffer ): boolean
{
    const bytes = new Uint8Array( buffer );
    let i = ( bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF ) ? 3 : 0;
    while ( i < bytes.length && ( bytes[i] === 0x20 || bytes[i] === 0x09 || bytes[i] === 0x0A || bytes[i] === 0x0D ) ) {
        ++i;
    }
    return bytes[i] === 0x7B;
}


/**
 * 仕様 (JSON encoding) は「UTF-8 encoding without BOM」なので、BOM 付きは JSON として読まない
 * @returns UTF-8 の JSON オブジェクトとして読めればその値
 * @internal
 */
export function parseJsonContent( buffer: ArrayBuffer ): object | undefined
{
    try {
        const json: unknown = JSON.parse( new TextDecoder( "utf-8", { fatal: true, ignoreBOM: true } ).decode( buffer ) );
        return isPlainObject( json ) ? json : undefined;
    }
    catch {
        return undefined;
    }
}


/**
 * tileset.schema.json の required のうち asset と root を持つか
 *
 * geometricError も required だが、無いものは tile と同じく報告だけして読む ({@link reportValidationErrors})。
 * @internal
 */
export function isTilesetJson( json: unknown ): json is TileJson
{
    if ( !isPlainObject( json ) ) {
        return false;
    }
    const tileset = json as Record<string, unknown>;
    return isPlainObject( tileset.asset ) && isPlainObject( tileset.root );
}


function isPlainObject( value: unknown ): value is object
{
    return typeof value === "object" && value !== null && !Array.isArray( value );
}



export interface NodePriority {

    content: Tiles3DNodeContent;

    /**
     * カメラまでの距離
     */
    distance: number;

    /**
     * 元の配列へのインデックス
     */
    src_index: number;
}



} //namespace RequestManager




export default RequestManager;
