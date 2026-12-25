import { resolveGltfUrl } from "../gltf/resolveGltfUrl";
import MeshBinary from "../worker/3dtiles/MeshBinary";
import GLEnv from "../GLEnv";
import GeoMath, { Matrix, Vector3 } from "../GeoMath";
import type { Tiles3DLoadScene } from "./Tiles3DLoadContext";
import { MaprayError, LogCode, LogSource, LogLevel, logOnce } from "../MaprayError";
import Tiles3DNodeContent from "./Tiles3DNodeContent";
import StructuralMetadata, { featureIdAttributeName, resolveFeatureIdBinding } from "./StructuralMetadata";
import { packVertexAttribute } from "./packVertexAttribute";
import { widenIndexBuffer } from "./sliceIndexAccessor";
import { isAllowedContentUri, resolveContentUri } from "./ContentUri";
import { validateB3dmHeader, b3dmGlbRange } from "./validateTileHeader";
import MeshWorkerPool from "./MeshWorkerPool";
import TileMeshBuilder from "./TileMeshBuilder";
import TileSplat from "./TileSplat";
import { splat_worker_client } from "../splat/SplatWorkerClient";


/** GLB の先頭マジック "glTF" と、最初のチャンク種別 "JSON" (glTF 2.0) */
const GLB_MAGIC = 0x46546C67;
const GLB_CHUNK_JSON = 0x4E4F534A;

/** `"uri"` の UTF-8 */
const URI_KEY_BYTES = [ 0x22, 0x75, 0x72, 0x69, 0x22 ];

/** `"KHR_gaussian_splatting` の UTF-8 (閉じの引用符を含めず、圧縮の拡張の名前にも当たる) */
const SPLAT_EXTENSION_BYTES = Array.from( "\"KHR_gaussian_splatting", c => c.charCodeAt( 0 ) );

const SPLAT_EXTENSIONS: readonly string[] = [ "KHR_gaussian_splatting", "KHR_gaussian_splatting_compression_spz_2" ];


/**
 * glb の `extensionsUsed` に `KHR_gaussian_splatting` があるか
 *
 * 全タイルをメインスレッドでパースしないよう、拡張の名前をバイト列のまま探し、見つかったものだけをパースする。
 * 名前は copyright などの文字列にも現れるので、バイト列で見つかっただけでは splat と決めない。
 */
export function isSplatGlb( buffer: ArrayBuffer ): boolean
{
    if ( buffer.byteLength < 20 ) {
        return false;
    }
    const view = new DataView( buffer );
    if ( view.getUint32( 0, true ) !== GLB_MAGIC || view.getUint32( 16, true ) !== GLB_CHUNK_JSON ) {
        return false;
    }
    const length = Math.min( view.getUint32( 12, true ), buffer.byteLength - 20 );
    const json_bytes = new Uint8Array( buffer, 20, length );
    if ( !_containsBytes( json_bytes, SPLAT_EXTENSION_BYTES ) ) {
        return false;
    }
    try {
        const json = JSON.parse( new TextDecoder().decode( json_bytes ) ) as { extensionsUsed?: unknown };
        return Array.isArray( json.extensionsUsed ) && json.extensionsUsed.some( ext => SPLAT_EXTENSIONS.includes( ext as string ) );
    }
    catch ( _error ) {
        // 壊れた JSON はメッシュのワーカのヘッダ検査が報告する
        return false;
    }
}

/**
 * glb (b3dm なら中の glb) の JSON に "uri" があるときだけ読んで返す。
 *
 * 全タイルをメインスレッドでパースしない。"uri" が無ければ undefined。
 * 壊れていても undefined。エラーはワーカのヘッダ検査が報告する。
 */
function _readGlbJsonWithUri( buffer: ArrayBuffer, is_b3dm: boolean ): object | undefined
{
    try {
        if ( is_b3dm && validateB3dmHeader( buffer ) !== undefined ) {
            return undefined;
        }
        const start = is_b3dm ? b3dmGlbRange( buffer ).start : 0;
        const view = new DataView( buffer );
        if ( view.getUint32( start, true ) !== GLB_MAGIC || view.getUint32( start + 16, true ) !== GLB_CHUNK_JSON ) {
            return undefined;
        }
        const json_bytes = new Uint8Array( buffer, start + 20, view.getUint32( start + 12, true ) );
        if ( !_containsBytes( json_bytes, URI_KEY_BYTES ) ) {
            return undefined;
        }
        return JSON.parse( new TextDecoder().decode( json_bytes ) ) as object;
    }
    catch ( _error ) {
        return undefined;
    }
}


function _containsBytes( haystack: Uint8Array, needle: readonly number[] ): boolean
{
    const last = haystack.length - needle.length;
    outer: for ( let i = 0; i <= last; ++i ) {
        for ( let j = 0; j < needle.length; ++j ) {
            if ( haystack[i + j] !== needle[j] ) {
                continue outer;
            }
        }
        return true;
    }
    return false;
}


class MeshLoader {

    /**
     * ワーカと同じ、頂点属性の詰め方。
     * クラスから参照しておかないと es ビルドで消える。unit test からも使う。
     * @internal
     */
    static readonly packVertexAttribute = packVertexAttribute;

    /** @internal @see MeshLoader.packVertexAttribute */
    static readonly widenIndexBuffer = widenIndexBuffer;

    /**
     * ワーカと同じ、feature ID の属性の選び方と propertyTable の対応。
     * クラスから参照しておかないと es ビルドで消える。unit test からも使う。
     * @internal
     */
    static readonly featureIdAttributeName = featureIdAttributeName;

    /** @internal @see MeshLoader.featureIdAttributeName */
    static readonly resolveFeatureIdBinding = resolveFeatureIdBinding;


    private _pool: MeshWorkerPool;

    private _builder: TileMeshBuilder;

    private _glenv: GLEnv;

    /**
     * ワーカの解析は終わって、GPU へ上げる前。届いた分を一度に上げると、
     * テクスチャの多いタイルで 1 フレームが数百 ms 伸びる。
     * 毎フレーム {@link MeshLoader.UPLOAD_BUDGET_MS} まで進め、残りは捨てずに持ち越す。
     */
    private _pending: MeshLoader.PendingResult[];

    /**
     * 読み込み待ち。ローダはシーン間で共有するので、content とシーンを組で持つ。
     */
    private _queue: { content: Tiles3DNodeContent, scene: Tiles3DLoadScene }[];

    /**
     * splat の worker が読んでいるタイルのシーン (タイル 1 つにつき 1 つ)
     *
     * LOADING の content は要求の一覧に戻らないので、ここで数えないと読み終わる前に読み込み数が 0 になる。
     */
    private _splat_scenes: Tiles3DLoadScene[];

    /** dispose したあとは、転送もワーカも動かさない */
    private _disposed: boolean;

    private _raf_id: number | undefined;

    /** 描画できないあいだは、新しく GPU へ上げない。@see Viewer.rendering_lost */
    private _is_rendering_lost: () => boolean;


    constructor( glenv: GLEnv, thread_count: number, is_rendering_lost: () => boolean = () => false )
    {
        this._queue = [];
        this._pending = [];
        this._splat_scenes = [];
        this._builder = new TileMeshBuilder( glenv );
        this._glenv = glenv;
        this._disposed = false;
        this._raf_id = undefined;
        this._is_rendering_lost = is_rendering_lost;

        // 描画とは別に、毎フレーム、予算の分だけ GPU へ上げる。
        if ( typeof requestAnimationFrame === "function" ) {
            const pump = () => {
                if ( this._disposed ) {
                    return;
                }
                try {
                    this.__consumePendingResults( MeshLoader.UPLOAD_BUDGET_MS );
                }
                catch ( error ) {
                    // 失敗しても次のフレームの転送は続ける。
                    console.error( "mapray: 3D Tiles GPU upload failed", error );
                }
                this._raf_id = requestAnimationFrame( pump );
            };
            this._raf_id = requestAnimationFrame( pump );
        }

        this._pool = new MeshWorkerPool( thread_count, task => this._startNextTask( task ) );
    }


    /**
     * ワーカと毎フレームの転送を止め、上げかけの GPU 資源を放す。
     *
     * 所有者は B3dCollection。Viewer.destroy と clearScenes から呼ぶ。
     */
    dispose()
    {
        if ( this._disposed ) {
            return;
        }
        this._disposed = true;

        if ( this._raf_id !== undefined && typeof cancelAnimationFrame === "function" ) {
            cancelAnimationFrame( this._raf_id );
            this._raf_id = undefined;
        }

        this._pool.dispose();

        this._queue = [];
        this._splat_scenes = [];
        for ( const pending of this._pending ) {
            this._disposePartial( pending );
        }
        this._pending = [];
    }


    update( scene: Tiles3DLoadScene, requested_mesh_contents: Tiles3DNodeContent[] )
    {
        if ( this._disposed ) {
            return;
        }

        // このシーンの待ちだけ入れ替える。他のシーンはそのまま。
        this._queue = this._queue.filter( entry => entry.scene !== scene );
        for ( const content of requested_mesh_contents ) {
            this._queue.push( { content, scene } );
        }

        this._pool.assignIdle();
    }


    /**
     * 待ちから、今始められる要求を task に渡す。
     *
     * @returns 渡せたら true
     */
    private _startNextTask( task: MeshWorkerPool.Task ): boolean
    {
        while ( this._queue.length > 0 ) {
            const entry = this._queue.shift();
            if ( !entry || entry.scene.isCanceled() ) {
                continue;
            }
            if ( this._startTask( task, entry.content, entry.scene ) ) {
                return true;
            }
        }
        return false;
    }


    /**
     * ワーカの解析が終わり、GPU へ上げる前の、このシーンのメッシュ数と、splat の worker が読んでいるこのシーンのタイル数
     */
    getNumPending( scene: Tiles3DLoadScene ): number
    {
        let count = 0;
        for ( const pending of this._pending ) {
            if ( pending.scene === scene ) {
                ++count;
            }
        }
        for ( const splat_scene of this._splat_scenes ) {
            if ( splat_scene === scene ) {
                ++count;
            }
        }
        return count;
    }


    /**
     * @returns 使うスレッド数。目標の値で、減らした直後にまだ動いているワーカは含まない
     */
    getThreadCount()
    {
        return this._pool.getThreadCount();
    }


    /**
     * 使うスレッド数を変える。
     *
     * 増やした分はすぐに読み込みを始める。減らした分のうち、空いているワーカはすぐに止める。
     * 作業中のワーカは手元の要求を終えてから止める。作業中の要求は捨てない。
     *
     * @param count  スレッド数。1 未満は 1 にする
     */
    setThreadCount( count: number )
    {
        if ( this._disposed ) {
            return;
        }

        this._pool.setThreadCount( count );
    }


    /**
     * @returns 実際にワーカへ処理を投げたら true
     */
    private _startTask( task: MeshWorkerPool.Task, content: Tiles3DNodeContent, scene: Tiles3DLoadScene ): boolean
    {
        const mesh_buffer = content.getRequestedMeshBuffer();

        if ( content.getStatus() !== "NONE" || !mesh_buffer ) {
            return false;
        }

        if ( mesh_buffer.byteLength === 0 ) {
            // 転送済みのバッファは長さが 0。もう一度 postMessage すると DataCloneError になり、ワーカが戻ってこない。
            content.setRequestedMeshBuffer( undefined );
            return false;
        }

        content.setStatus( "LOADING" );

        this._pool.begin( task, data => {
            // eslint-disable-next-line
            if ( data.error ) {
                // 壊れたタイルで読み込み全体は止めない。FAILED にして、ワーカを次へ回す。
                // 失敗の前に読み飛ばした問題と、同時に失敗した 2 件目以降も届ける
                // eslint-disable-next-line
                if ( !scene.isCanceled() ) MeshLoader._logGltfErrors( content, scene, data.gltf_errors );
                // eslint-disable-next-line
                this._failTask( task, content, scene, data.error );
                return;
            }

            // GPU へ上げるのはあと。ワーカは次の解析へ回す。シーンが消えていたら、上げるときに捨てる。
            // eslint-disable-next-line
            this._pending.push( { content, scene, data } );
            content.setRequestedMeshBuffer( undefined );
            this._pool.release( task );
        }, () => {
            // ワーカ内の例外では応答が来ない。ここで枠を戻す。
            // 同じタイルを繰り返さないよう、content は FAILED にする。
            this._failTask( task, content, scene, {
                code: LogCode.PARSE_ERROR, level: LogLevel.WARNING, message: "the mesh worker stopped with an uncaught exception",
            } );
        } );

        const node = content.getNode();

        const gocs_mat = node.getBoundingBox().getGOCSMatrix();
        const box_center: Vector3 = [gocs_mat[12], gocs_mat[13], gocs_mat[14]];
        const box_size = [gocs_mat[0], gocs_mat[5], gocs_mat[10]];

        // region の境界は絶対座標なので、箱の transform が単位行列でも頂点はタイルの局所座標。
        // ノードまでの transform を使う。
        const transform = GeoMath.copyMatrix( node.getTransform(), GeoMath.createMatrix() );
        GeoMath.mul_AA( transform, scene.getSceneTransform( GeoMath.createMatrix() ), transform );

        const mesh_type = content.getMeshFileType();
        if ( mesh_type === "glb" && isSplatGlb( mesh_buffer ) ) {
            return this._startSplatTask( task, content, scene, mesh_buffer, transform );
        }

        const message = {
            buffer: mesh_buffer,
            box_center: box_center,
            box_size: box_size,
            transform: transform,
            mesh_type: mesh_type,
            // テクスチャの縮小と GPU 圧縮はワーカでやる。メインスレッドの texImage2D を軽くするため。
            max_texture_size: this._builder.effectiveMaxTextureSize( scene.max_texture_size ),
            compress_format: this._builder.selectCompressFormat( scene ),
        };

        // glb と b3dm は、外の uri があるときだけ取りに行く。無いものはその場で投げる。
        const glb_json = ( mesh_type === "glb" || mesh_type === "b3dm" ) ? _readGlbJsonWithUri( mesh_buffer, mesh_type === "b3dm" ) : undefined;
        if ( mesh_type === "gltf" || glb_json !== undefined ) {
            this._dispatchGltfTask( task, content, scene, mesh_buffer, glb_json, message );
        }
        else {
            this._pool.post( task, message, [mesh_buffer] );
        }

        return true;
    }


    /**
     * splat の glb を splat の読み込み worker で読み、GPU へ送る
     *
     * splat の worker は 1 本だけなので、メッシュのワーカの枠は読み終わるまで押さえておく。
     * 押さえないと、splat の tileset では要求が一度に splat の worker へ積まれ、近いタイルが後回しになる。
     * そのため、次のことが起きる。
     *
     * - splat の worker は `GaussianSplat` の読み込みと共有なので、大きなファイルを読んでいる間はタイルも後ろで待つ
     * - その間はメッシュのワーカの枠も返らないので、メッシュの tileset の読み込みも待つ
     * - シーンを取り消したり、タイルが要らなくなったりしても、送った要求は worker が最後まで解析する
     *
     * @returns 読み込みを始めたら true
     */
    private _startSplatTask( task: MeshWorkerPool.Task, content: Tiles3DNodeContent, scene: Tiles3DLoadScene,
                             mesh_buffer: ArrayBuffer, transform: Matrix ): boolean
    {
        const device = this._glenv.device;
        if ( !device.supports_compute ) {
            content.setStatus( "FAILED" );
            content.setRequestedMeshBuffer( undefined );
            logOnce( scene, new MaprayError( LogCode.MISSING_CAPABILITY,
                "Gaussian splats in 3D Tiles need compute shaders, which this device does not have; the splat tiles are not loaded",
                { level: LogLevel.WARNING, feature: "compute shader", url: content.getRequestUrl() } ), e => scene.log( e ) );
            return false;
        }

        this._pool.begin( task, () => {}, () => {} );
        this._splat_scenes.push( scene );
        const finish = () => {
            const index = this._splat_scenes.indexOf( scene );
            if ( index >= 0 ) this._splat_scenes.splice( index, 1 );
        };
        splat_worker_client.load( "glb", mesh_buffer, scene.splatMaxShDegreeToLoad() ).then( data => {
            finish();
            if ( this._disposed ) {
                return;
            }
            try {
                content.setRequestedMeshBuffer( undefined );
                if ( !scene.isCanceled() && content.getStatus() === "LOADING" ) {
                    if ( this._is_rendering_lost() ) {
                        content.setStatus( "FAILED" );
                    }
                    else {
                        content.setLoadedSplat( new TileSplat( device, content, data, transform ) );
                        if ( data.copyright !== null ) {
                            content.setAttribution( data.copyright );
                        }
                        content.setStatus( "LOADED" );
                        scene.noteLoadedContent( "splat" );
                    }
                }
            }
            catch ( error ) {
                this._failTask( task, content, scene, MaprayError.toPlain( error, LogCode.DRAW_ERROR ) );
                return;
            }
            this._pool.release( task );
        }, error => {
            finish();
            if ( this._disposed ) {
                return;
            }
            this._failTask( task, content, scene, MaprayError.toPlain( error, LogCode.PARSE_ERROR ) );
        } );
        return true;
    }


    /**
     * glTF の外の参照を取ってからワーカへ投げる。data: URI は Context が自分で読むので、ここは対象外。
     * 取れなかったときは、ワーカがエラーを返したときと同じにする。
     */
    private async _dispatchGltfTask(
        task: MeshWorkerPool.Task, content: Tiles3DNodeContent, scene: Tiles3DLoadScene,
        mesh_buffer: ArrayBuffer, glb_json: object | undefined, message: object
    ): Promise<void>
    {
        let external_resources: Record<string, ArrayBuffer>;
        try {
            external_resources = await this._fetchGltfExternalResources( content, scene, mesh_buffer, glb_json );
        }
        catch ( error ) {
            this._failTask( task, content, scene, MaprayError.toPlain( error, LogCode.FETCH_ERROR ) );
            return;
        }

        this._pool.post(
            task,
            { ...message, external_resources },
            [ mesh_buffer, ...Object.values( external_resources ) ]
        );
    }


    /**
     * ワーカが読み込みを続けて積んだ glTF の問題をログに出す
     *
     * glTF の内容の問題なので source は GLTF (target は Tiles3DScene.log が tileset にする)。
     * glTF が付けた url (JSON ポインタの断片や相対の uri) は content の URL で解決する。
     */
    private static _logGltfErrors( content: Tiles3DNodeContent, scene: Tiles3DLoadScene, gltf_errors: MaprayError.Plain[] | undefined )
    {
        const content_url = content.getRequestUrl();
        for ( const error of gltf_errors ?? [] ) {
            const item = new MaprayError( error.code, `${content.uri}: ${error.message}`,
                { level: error.level, feature: error.feature, source: LogSource.GLTF, url: resolveGltfUrl( error.url, content_url ) } );
            // extensionsUsed の未対応の拡張と不正な sampler の値 (gltf/Context.js が url をこの断片にする) は、
            // tileset の全タイルが同じものを持つ
            if ( error.url?.startsWith( "#/extensionsUsed/" ) || error.url?.startsWith( "#/samplers/" ) ) {
                logOnce( scene, item, e => scene.log( e ) );
            }
            else {
                scene.log( item );
            }
        }
    }


    /**
     * 読めなかった content を FAILED にしてログに出し、ワーカを次の要求へ回す。
     * シーンが外されていたら、ログには出さない。
     *
     * @param cause  失敗の原因。ワーカの応答もこの形
     */
    private _failTask( task: MeshWorkerPool.Task, content: Tiles3DNodeContent, scene: Tiles3DLoadScene, cause: MaprayError.Plain )
    {
        content.setStatus( "FAILED" );
        content.setRequestedMeshBuffer( undefined );
        if ( !scene.isCanceled() ) scene.log( new MaprayError( cause.code, `3D Tiles mesh load failed: ${content.uri}: ${cause.message}`, {
            level: cause.level,
            source: cause.source,
            feature: cause.feature,
            url: content.getRequestUrl(),
        } ) );
        this._pool.release( task );
    }


    /**
     * glTF が参照する buffers と images の uri を取る。
     * ワーカは資格情報も URL のフィルタも持たないので、タイル本体と同じ {@link Tiles3DScene.provider} を通す。
     */
    private async _fetchGltfExternalResources(
        content: Tiles3DNodeContent, scene: Tiles3DLoadScene, mesh_buffer: ArrayBuffer, glb_json: object | undefined
    ): Promise<Record<string, ArrayBuffer>>
    {
        // glb_json が無いときは、mesh_buffer が .gltf の JSON そのもの。
        const gltf = ( glb_json ?? JSON.parse( new TextDecoder().decode( mesh_buffer ) ) ) as
            { buffers?: { uri?: string }[], images?: { uri?: string }[] };

        const uris = new Set<string>();
        for ( const entry of [ ...( gltf.buffers ?? [] ), ...( gltf.images ?? [] ) ] ) {
            if ( typeof entry.uri !== "string" || /^data:/i.test( entry.uri ) ) {
                continue;
            }
            // glTF が必須にしているのは data: と相対パス。file: などは取らない。
            if ( !isAllowedContentUri( entry.uri ) ) {
                throw new MaprayError( LogCode.REJECTED_URL, `external glTF resource uri has a disallowed scheme: ${entry.uri}` );
            }
            uris.add( entry.uri );
        }

        if ( uris.size === 0 ) {
            return {};
        }

        // uri の基準は、この glTF ファイルの場所。tileset の root ではない。
        const base_url = content.getRequestUrl() ?? content.uri;

        const resources: Record<string, ArrayBuffer> = {};
        await Promise.all( [ ...uris ].map( async ( uri ) => {
            const resolved = resolveContentUri( base_url, uri );
            const buffer = await scene.provider.requestContent( resolved, "ARRAYBUFFER" );
            if ( !( buffer instanceof ArrayBuffer ) ) {
                // null は中断か、返すデータが無いとき。どちらでも、このタイルは読めないので失敗にする
                throw new MaprayError( LogCode.FETCH_ERROR, `external glTF resource was not fetched: ${uri}`, { url: resolved } );
            }
            // タイル本体と同じ、1 ファイルの上限。RequestManager が大きすぎる応答を捨てるのと同じ。
            const limit = scene.max_content_bytes ?? Number.POSITIVE_INFINITY;
            if ( buffer.byteLength > limit ) {
                throw new MaprayError( LogCode.EXCEEDED_LIMIT,
                    `external glTF resource of ${buffer.byteLength} bytes exceeds max_content_bytes (${limit}): ${uri}`, { feature: "content_bytes" } );
            }
            resources[uri] = buffer;
        } ) );

        return resources;
    }


    /**
     * 待ちを、予算の時間だけ GPU へ上げる。1 回に最低 1 primitive は進め、超えた分は次のフレームへ残す。
     * 完成するまで content は LOADING なので、途中のメッシュは出ない。
     * シーンが消えているものや、もう要らないものは作りかけごと捨てる。描画できないあいだ ({@link Viewer.rendering_lost}) は上げず、待ちをすべて FAILED にする。
     * @internal
     */
    __consumePendingResults( budget_ms: number )
    {
        if ( this._is_rendering_lost() ) {
            // 新しくは上げない。LOADING のまま放置せず、失敗として捨てる。
            while ( this._pending.length > 0 ) {
                const head = this._pending.shift() as MeshLoader.PendingResult;
                this._disposePartial( head );
                head.content.setStatus( "FAILED" );
            }
            return;
        }

        const t0 = performance.now();
        let processed = 0;

        this._prioritizePending();

        while ( this._pending.length > 0 ) {
            const head = this._pending[0];

            if ( head.scene.isCanceled() || head.content.getStatus() !== "LOADING" ) {
                this._disposePartial( head );
                this._pending.shift();
                continue;
            }

            if ( !head.state ) {
                head.state = {
                    meshes: [],
                    // 同じ画像、同じ sampler のテクスチャは、この content の中で共有する。
                    texture_cache: new Map(),
                    index: 0,
                };
            }

            // eslint-disable-next-line
            const binaries: MeshBinary[] = head.data.model_data;
            try {
                while ( head.state.index < binaries.length ) {
                    if ( processed > 0 && performance.now() - t0 > budget_ms ) {
                        return;
                    }
                    head.state.meshes.push(
                        this._builder.createMesh( head.content, binaries[head.state.index], head.state.texture_cache, head.scene ) );
                    head.state.index++;
                    processed++;
                }

                this._finalizeResult( head );
                this._pending.shift();
            }
            catch ( error ) {
                // 1 タイルの GPU アップロード失敗で残りのタイルとフレーム描画を止めない。
                this._disposePartial( head );
                head.content.setStatus( "FAILED" );
                this._pending.shift();
                head.scene.log( new MaprayError(
                    LogCode.DRAW_ERROR,
                    `failed to build tile mesh: ${head.content.uri}: ${MaprayError.messageOf( error )}`,
                    {
                        level: LogLevel.WARNING,
                        source: LogSource.TILES_3D,
                        url: head.content.getRequestUrl(),
                    }
                ) );
            }

            if ( processed > 0 && performance.now() - t0 > budget_ms ) {
                return;
            }
        }
    }


    /**
     * GPU へ上げる順を、カメラに近い順にする。
     *
     * 着いた順のままだと、前の視点で頼んだタイルが、今見ている近くより先に上がる。
     * 作りかけは先頭に残す。途中のものを後ろへ回さない。
     */
    private _prioritizePending()
    {
        if ( this._pending.length < 2 ) {
            return;
        }

        const distance = ( entry: MeshLoader.PendingResult ) => {
            if ( entry.state ) {
                return -1;
            }
            return entry.content.getNode().getBoundingBox().getDistance( entry.scene.camera_position );
        };

        this._pending.sort( ( a, b ) => distance( a ) - distance( b ) );
    }


    /**
     * primitive が全部揃った結果を content に反映する
     */
    private _finalizeResult( head: MeshLoader.PendingResult )
    {
        const { content, scene, data, state } = head;

        // テクスチャの寸法を記録する。Tiles3DScene.getTextureSizeInfo が出す。
        // eslint-disable-next-line
        if ( data.texture_info ) {
            // eslint-disable-next-line
            scene.addTextureSizeInfo( data.texture_info );
        }

        content.setLoadedMeshData( state ? state.meshes : [] );
        content.setStatus( "LOADED" );
        if ( content.getLoadedMeshData().length > 0 ) {
            scene.noteLoadedContent( "mesh" );
        }

        const meshes = [];
        for ( const loaded_mesh of content.getLoadedMeshData() ) {
            meshes.push( loaded_mesh.mesh );
        }

        // eslint-disable-next-line
        scene.addLoadMesh( meshes, data.properties?.json );

        // eslint-disable-next-line
        if ( data.properties ) {
            // eslint-disable-next-line
            if ( data.properties.json ) {
                // eslint-disable-next-line
                content.setBatchTable( data.properties.json );
            }

            // eslint-disable-next-line
            if ( data.properties.binary ) {
                // eslint-disable-next-line
                content.setBatchTableBinary( data.properties.binary, data.properties.batch_length );
            }
        }

        // eslint-disable-next-line
        if ( data.structural_metadata ) {
            // eslint-disable-next-line
            const transferred = data.structural_metadata;
            content.setStructuralMetadata(
                StructuralMetadata.fromTransferable( transferred ),
                // eslint-disable-next-line
                transferred.default_property_table_index ?? 0
            );
        }

        // eslint-disable-next-line
        const unsupported_features: string[] = data.unsupported_features ?? [];
        for ( const feature of unsupported_features ) {
            logOnce( scene, new MaprayError( LogCode.UNSUPPORTED_FEATURE,
                `Unsupported feature: ${feature} in ${content.uri}`, { feature, url: content.getRequestUrl() } ), e => scene.log( e ) );
        }

        // eslint-disable-next-line -- data は worker からの応答で型が無い
        MeshLoader._logGltfErrors( content, scene, data.gltf_errors );

        // eslint-disable-next-line
        const copyright: string | undefined = data.copyright;
        if ( copyright ) {
            content.setAttribution( copyright );
        }
    }


    /** 作りかけの GPU 資源を捨てる。結果が要らなくなったときだけ呼ぶ */
    private _disposePartial( head: MeshLoader.PendingResult )
    {
        if ( !head.state ) {
            return;
        }
        this._builder.discard( head.state.meshes, head.state.texture_cache );
        head.state = undefined;
    }

}



namespace MeshLoader {


/**
 * 1 フレームで GPU への転送に使ってよい時間 (ms)。
 *
 * 上限 1024 のタイルでの実測では、primitive 1 個が 1〜3 ms。
 * 3 ms なら毎フレーム 1〜3 個進む。フレームを止めないためのペースで、結果は捨てない。
 */
export const UPLOAD_BUDGET_MS = 3;


/** ワーカの解析が終わり、GPU へ上げる前の結果 */
export interface PendingResult {
    content: Tiles3DNodeContent;
    scene: Tiles3DLoadScene;
    /** ワーカからの受信。model_data、texture_info、properties、copyright */
    // eslint-disable-next-line
    data: any;
    /** どこまで上げたか。まだなら undefined */
    state?: {
        meshes: Tiles3DNodeContent.TileMeshData[];
        texture_cache: TileMeshBuilder.TextureCache;
        index: number;
    };
}



} // namespace MeshLoader



export default MeshLoader;
