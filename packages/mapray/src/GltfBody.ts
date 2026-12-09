import { resolveGltfUrl } from "./gltf/resolveGltfUrl";
import Resource, { URLResource } from "./Resource";
import HTTP from "./HTTP";
import { MaprayError, LogCode, LogLevel, LogSource } from "./MaprayError";
import type Scene from "./Scene";
import type ModelAsset from "./ModelAsset";


// glTF-Binary ヘッダ先頭の "glTF" (リトルエンディアンの UInt32)
const GLB_MAGIC = 0x46546C67;

const GLB_HEADER_BYTES = 12;


/** url の拡張子が .glb か (Tiles3DNodeContent と同じくクエリ・フラグメントを除いて判定) */
export function isGlbUrl( url: string ): boolean
{
    return url.split( "?" )[0].split( "#" )[0].toLowerCase().endsWith( ".glb" );
}


export function isGlbBody( body: unknown ): body is ArrayBuffer
{
    return body instanceof ArrayBuffer && body.byteLength >= GLB_HEADER_BYTES &&
           new DataView( body ).getUint32( 0, true ) === GLB_MAGIC;
}


function isAbortError( error: unknown ): boolean
{
    return ( error as Error )?.name === "AbortError" ||
           ( error instanceof HTTP.FetchError && error.is_aborted );
}


/**
 * glTF は JSON オブジェクト、glTF-Binary は `ArrayBuffer` として読み込む (`gltf.Tool.load` は双方を受け付ける)
 *
 * 失敗時は {@link MaprayError} をスローし、取得失敗時は `fetch_error`、取得できた内容が JSON でも GLB でもない場合は `parse_error` とする。
 * 拡張子が `.glb` でない URL はまず JSON として読み込み、通信エラー (`HTTP.FetchError`) の場合は再試行せず `fetch_error` とする。
 * それ以外の失敗 (内容が JSON でない場合の `SyntaxError` や、`Resource` サブクラスが JSON 変換失敗時にスローした例外など) では、同一 `resource` をバイナリとして 1 回だけ再読み込みする。
 * 取得自体が中断された場合 (`AbortError` または `HTTP.FetchError.is_aborted`) は、その例外をそのまま再スローする。
 */
export async function loadGltfBody( resource: Resource ): Promise<object | ArrayBuffer>
{
    const url = resource instanceof URLResource ? resource.url : undefined;
    if ( url !== undefined && isGlbUrl( url ) ) {
        try {
            return await resource.load( { type: Resource.Type.BINARY } );
        }
        catch ( error ) {
            if ( isAbortError( error ) ) throw error;
            throw new MaprayError( LogCode.FETCH_ERROR, MaprayError.messageOf( error ), { url } );
        }
    }

    try {
        return await resource.load( { type: Resource.Type.JSON } );
    }
    catch ( error ) {
        if ( isAbortError( error ) ) throw error;
        if ( error instanceof HTTP.FetchError ) {
            throw new MaprayError( LogCode.FETCH_ERROR, MaprayError.messageOf( error ), { url } );
        }
        // 拡張子が .glb でない URL で GLB が配信される場合や、Resource サブクラスが GLB を JSON として要求されて
        // SyntaxError 以外をスローする場合があるため、一度だけバイナリとして再読み込みする
        let body: unknown;
        try {
            body = await resource.load( { type: Resource.Type.BINARY } );
        }
        catch ( retry_error ) {
            if ( isAbortError( retry_error ) ) throw retry_error;
            throw new MaprayError( LogCode.FETCH_ERROR, MaprayError.messageOf( retry_error ), { url } );
        }
        if ( !isGlbBody( body ) ) {
            throw new MaprayError( LogCode.PARSE_ERROR, MaprayError.messageOf( error ), { url } );
        }
        return body;
    }
}


/**
 * glTF の読み込みの失敗を、理由コードとモデルの URL を持つ {@link MaprayError} にする (source は GLTF、level は ERROR)
 *
 * 理由コードを持たない失敗 (gltf/* の範囲外の索引で起きる TypeError など) は parse_error とみなす。
 *
 * @param error     失敗の原因
 * @param resource  glTF のリソース
 * @param target    ログの対象 (ModelAsset)。シーン全体の問題なら省く
 */
export function toGltfLoadError( error: unknown, resource: Resource, target?: ModelAsset ): MaprayError
{
    const cause = error instanceof MaprayError ? error : new MaprayError( LogCode.PARSE_ERROR, MaprayError.messageOf( error ) );
    return withGltfSource( cause, resource, target, LogLevel.ERROR );
}


/**
 * gltf.Tool.load の log。target と URL と source を付けて scene のログにする
 *
 * @param scene     ログの出力先
 * @param resource  glTF のリソース
 * @param target    ログの対象 (ModelAsset)。シーン全体の問題なら省く
 * @param canceled  読み込みを取り消したか。取り消した後の失敗 (取得の中断など) はログにしない
 */
export function createGltfLogger( scene: Scene, resource: Resource, target: ModelAsset | undefined,
                                  canceled: () => boolean ): MaprayError.Handler
{
    return ( error: MaprayError ) => {
        if ( !canceled() ) {
            scene.log( withGltfSource( error, resource, target, error.level ) );
        }
    };
}


/** glTF に書かれた相対の uri はモデルの URL で解決する。url の無い問題はモデルの URL を付ける */
function withGltfSource( error: MaprayError, resource: Resource, target: ModelAsset | undefined, level: LogLevel ): MaprayError
{
    const base = resource instanceof URLResource ? resource.url : undefined;
    const url = resolveGltfUrl( error.url, base );
    return new MaprayError( error.code, error.message, { level, source: LogSource.GLTF, feature: error.feature, url, target } );
}
