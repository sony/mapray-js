import Content from "./Content";
import Animation from "./Animation";
import Skin from "./Skin";
import Scene from "./Scene";
import BufferEntry from "./BufferEntry";
import ImageEntry from "./ImageEntry";
import Buffer from "./Buffer";
import BufferView from "./BufferView";
import Image from "./Image";
import Sampler from "./Sampler";
import { invalidGltfSamplerValues } from "./gltfSamplerState";
import DracoDecoder from "./DracoDecoder";
import { validateGlbHeader } from "./validateGlbHeader";
import { LogCode, LogLevel, MaprayError } from "../MaprayError";


// 部分一致 (path.includes("base64,")) だと "base64," を含むだけの外部 URL が
// _base_resource (URL フィルタ) を経ずに素の fetch へ落ちる。スキームの前方一致に限定する。
const DATA_URI_SCHEME = /^data:/i;

// 1 ピクセルの画像で createImageBitmap の対応状況をプローブする。デコードできない拡張は glTF 仕様に従いコアのテクスチャソースへフォールバックする
const CODEC_PROBE_IMAGES = {
    "image/webp": "UklGRhoAAABXRUJQVlA4TA4AAAAvAAAAAAcQEf0PRET/Aw==",
    "image/avif": "AAAAIGZ0eXBhdmlmAAAAAGF2aWZtaWYxbWlhZk1BMUIAAADrbWV0YQAAAAAAAAAhaGRscgAAAAAAAAAAcGljdAAAAAAAAAAAAAAAAAAAAAAOcGl0bQAAAAAAAQAAAB5pbG9jAAAAAEQAAAEAAQAAAAEAAAETAAAAFwAAAChpaW5mAAAAAAABAAAAGmluZmUCAAAAAAEAAGF2MDFDb2xvcgAAAABqaXBycAAAAEtpcGNvAAAAFGlzcGUAAAAAAAAAAQAAAAEAAAAQcGl4aQAAAAADCAgIAAAADGF2MUOBAAwAAAAAE2NvbHJuY2x4AAEADQAGgAAAABdpcG1hAAAAAAAAAAEAAQQBAoMEAAAAH21kYXQSAAoFGAAGBCAyDBgACiiihAAAsBNL2A==",
};
const CODEC_EXTENSIONS = { EXT_texture_webp: "image/webp", EXT_texture_avif: "image/avif" };
// KTX2 のマジックバイト «KTX 20»\r\n\x1A\n (URI に拡張子が無い場合や data URI が octet-stream の場合の判定用)
const KTX2_SIGNATURE = [0xAB, 0x4B, 0x54, 0x58, 0x20, 0x32, 0x30, 0xBB, 0x0D, 0x0A, 0x1A, 0x0A];
// トランスコーダ → 出力済みの環境起因ログの feature 集合。トランスコーダは WebGL コンテキストごとに 1 つのため、環境起因のログはコンテキストごとに 1 回出力される
const _ktx2_environment_notices = new WeakMap();
let _codec_support = null;

function probeImageCodecs()
{
    if ( _codec_support === null ) {
        _codec_support = ( async () => {
            const support = {};
            for ( const [ mime_type, base64 ] of Object.entries( CODEC_PROBE_IMAGES ) ) {
                try {
                    const bytes = Uint8Array.from( atob( base64 ), c => c.charCodeAt( 0 ) );
                    await createImageBitmap( new Blob( [ bytes ], { type: mime_type } ) );
                    support[mime_type] = true;
                }
                catch ( e ) {
                    support[mime_type] = false;
                }
            }
            return support;
        } )();
    }
    return _codec_support;
}


const MIME_TYPE_OF_EXTENSION = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", avif: "image/avif", ktx2: "image/ktx2" };

/** URI の拡張子から画像の mimeType を推定する (判定できなければ空文字列。createImageBitmap が中身で判定する) */
function _mimeTypeFromPath( path )
{
    const m = /\.([a-zA-Z0-9]+)(?:[?#].*)?$/.exec( path );
    return ( m && MIME_TYPE_OF_EXTENSION[m[1].toLowerCase()] ) || "";
}
const DATA_URI_BASE64 = /^data:([^;,]*);base64,/i;

// 公開 PLATEAU の Draco glb に accessor.count が展開後の点数より小さいものがある。
// タイル数が多いと溢れるので、log が無いときの警告は 1 度だけ出す。
let _warned_draco_count_mismatch = false;


// ローダー自身が処理する拡張のみを列挙する。消費側 (ModelContainer や 3D Tiles) にしか実装の無い拡張を
// ここに含めると、それ以外の経路で未対応の必須拡張を拒否できなくなる。
// EXT_meshopt_compression と KHR_texture_basisu は、デコーダ / トランスコーダが渡されたときだけ _getSupportedExtensionNames で追加する
const DEFAULT_SUPPORTED_EXTENSIONS = ["KHR_draco_mesh_compression", "EXT_texture_webp", "EXT_texture_avif"];


/**
 * data: URI を base64 デコードする。
 *
 * fetch() に投げず atob() で自前デコードする。data: は常にページ内完結でネットワークに
 * 出ないため fetch を経由する必要が無く、worker・jest どちらでも fetch の有無に挙動が
 * 依存しなくなる (WasmTool._createArrayBuffer と同じ方式)。
 *
 * @param {string} uri
 * @return {{ mimeType: string, bytes: Uint8Array }}
 */
function _decodeDataUri( uri )
{
    const match = DATA_URI_BASE64.exec( uri );
    if ( !match ) {
        throw new Error( "unsupported data URI (expected base64): " + uri );
    }

    const binary = atob( uri.slice( match[0].length ) );
    const bytes = Uint8Array.from( binary, c => c.charCodeAt( 0 ) );

    return { mimeType: match[1] || "application/octet-stream", bytes };
}


/**
 * glTF 読込みコンテキスト
 *
 * @memberof mapray.gltf
 * @private
 */
class Context {

    /**
     * @param  {object} body       Tool.load() の同名パラメータを参照
     * @param  {object} [options]  Tool.load() の同名パラメータを参照
     */
    constructor( body, options )
    {
        var opts = options || {};

        this._binaries = [];

        this._glb_error = null;  // glb の分割に失敗したときのエラー (load() で reject する)

        if ( body instanceof ArrayBuffer ) {
            try {
                this._splitGlbFile( body );
            }
            catch ( error ) {
                // Tool.load() を常に Promise で失敗させる (同期例外は呼び出し側の catch に乗らない)
                this._glb_error = error instanceof Error ? error : new Error( String( error ) );
            }
        }
        else {
            this._gjson = body;
        }

        this._base_resource = opts.base_resource;
        this._binary_type = opts.binary_type;
        this._image_type = opts.image_type;
        this._supported_extensions = opts.supported_extensions || [];
        // accessor.count の合計の上限 (省略時は無制限)。Draco 展開後に数える
        this._max_accessor_count = opts.max_accessor_count ?? Number.POSITIVE_INFINITY;
        // data: URI の画像は base_resource を通らないので、デコード前の検査を挟みたい呼び出し側はここで差し替える
        this._decode_data_image = opts.decode_data_image;
        // 3D Tiles のワーカは bufferView のバイト列をそのまま扱うので、既定では解釈しない
        this._decode_buffer_view_image = opts.decode_buffer_view_image || false;
        this._scene_from_nodes = opts.scene_from_nodes ?? false;
        // 渡した呼び出し側だけが EXT_meshopt_compression に対応する (3D Tiles のワーカーは渡さない)
        this._meshopt_decoder = opts.meshopt_decoder || null;
        // 渡した呼び出し側だけが KHR_texture_basisu に対応する
        this._ktx2_transcoder = opts.ktx2_transcoder || null;
        this._image_codecs = null;
        this._log = opts.log || null;

        this._resolve  = null;  // Promise の resolve() 関数
        this._reject   = null;  // Promise の reject() 関数

        this._used_extensions     = new Set();  // コンテンツが使用する拡張機能名の集合
        this._scenes              = [];
        this._default_scene_index = -1;
        this._animations          = [];
        this._skins               = [];

        this._buffer_entries = [];  // 共有用バッファの管理 (疎配列)
        this._dense_views    = new Map();  // accessor 索引 → { view, fill } (Accessor の合成バッファ)
        this._image_entries  = [];  // 共有用イメージの管理 (疎配列)
        this._samplers       = new Map();  // sampler インデックス → gltf.Sampler

        this._body_finished = false;  // body の解析を終えたか？
        this._load_count    = 0;      // 現在リクエスト中のオブジェクト数
        this._load_error    = null;   // エラーが発生したときのエラーオブジェクト
        this._settled       = false;  // Promise の状態が Fulfilled または Rejected か？

        this._draco_decoder = null;
    }


    /**
     * @summary glTF の読込みと解析
     *
     * @return {Promise}  読込み Promise (mapray.gltf.Content)
     */
    load()
    {
        return new Promise( (resolve, reject) => {
            this._resolve = resolve;
            this._reject  = reject;

            if ( this._glb_error ) {
                reject( this._glb_error );
                return;
            }

            // glTF バージョンを確認
            var version = this._loadVersion();
            if ( version.major < 2 ) {
                reject( new Error( "glTF version error" ) );
                return;
            }

            // コンテンツに必須の拡張機能をサポートしているかを確認
            const supported_ext = this._getSupportedExtensionNames();
            for ( const required_ext of this._enumRequiredExtensionNames() ) {
                if ( !supported_ext.has( required_ext ) ) {
                    // 3D Tiles 側 (worker postMessage 経由) が理由コード付きでログに出す。
                    // message は変えない (他の呼び出し側の catch を壊さない)。
                    reject( new MaprayError( LogCode.UNSUPPORTED_EXTENSION, "glTF extension error: " + required_ext, {
                        feature: required_ext,
                    } ) );
                    return;
                }
            }

            this._loadExtensionsUsed().then(() => {
                this._checkAccessorCount();
                this._loadAnimationsAndSkins();
                this._loadScenes();
                this._loadDefaultSceneIndex();
                this._onFinishLoadBody();
            } )
            .catch( ( error ) => {
                reject( error instanceof Error ? error : new Error( String( error ) ) );
            } );
        } );
    }


    /**
     * glTF バージョンを解析
     *
     * @return {object}  { major: major_version, minor: minor_version }
     * @private
     */
    _loadVersion()
    {
        // asset.schema

        var   asset = this._gjson.asset;  // 必須
        var version = asset.version;      // 必須

        var version_array = /^(\d+)\.(\d+)/.exec( version );
        var major_version = Number( version_array[1] );
        var minor_version = Number( version_array[2] );

        return { major: major_version,
                 minor: minor_version };
    }


    /**
     * @summary 必須の拡張機能の名前を列挙
     *
     * @desc
     * <p>glTF アセットから必須の拡張機能を解析して、
     *    その拡張機能の名前を列挙する。</p>
     *
     * @return {iterable.<string>}  拡張機能名の列挙
     *
     * @private
     */
    _enumRequiredExtensionNames()
    {
        return this._gjson.extensionsRequired || [];
    }


    /**
     * @summary 対応可能な拡張機能の名前の集合を取得
     *
     * @desc
     * <p>glTF のローダーとクライアントが対応できる拡張機能の
     *    名前の集合を取得する。</p>
     *
     * @return {Set.<string>}  拡張機能名の集合
     *
     * @private
     */
    _getSupportedExtensionNames()
    {
        // ローダー自身が対応できる拡張機能 (呼び出し側が渡せば対応表の一元管理に乗る)
        const supported_extensions_by_loader = DEFAULT_SUPPORTED_EXTENSIONS;

        // ローダーを呼び出す側が対応できる拡張機能
        const supported_extensions_by_client = this._supported_extensions;

        const names = new Set( supported_extensions_by_loader.concat( supported_extensions_by_client ) );
        // デコーダ / トランスコーダが渡された場合のみ対応できる拡張機能
        if ( this._meshopt_decoder?.supported ) {
            names.add( "EXT_meshopt_compression" );
        }
        if ( this._ktx2_transcoder?.supported ) {
            names.add( "KHR_texture_basisu" );
        }
        return names;
    }


    /**
     * @summary コンテンツが使用する拡張機能を読み込む
     *
     * @desc
     * <p>extensionsUsed プロパティを読み込み this._used_extensions を設定する。
     *    続けて、Accessor を生成する前に完了しておく必要がある bufferView の展開
     *    (Draco と meshopt のデコード) を行う。sparse accessor は Accessor 側で合成バッファに展開して読み込む。</p>
     *
     * @private
     */
    async _loadExtensionsUsed()
    {
        const extensions_used = this._gjson.extensionsUsed || [];
        this._used_extensions = new Set( extensions_used );
        // 必須の拡張は load() が拒否済み。非対応の拡張は読み飛ばし、ここでログに出す
        for ( const name of this._used_extensions ) {
            if ( this.isUnsupportedExtension( name ) ) {
                this.log( LogCode.UNSUPPORTED_FEATURE, `glTF extension ${name} is not supported; it is ignored`,
                          { feature: name, url: "#/extensionsUsed/" + extensions_used.indexOf( name ) } );
            }
        }

        // extensionsUsed を書き忘れた実モデルがあるので、texture 側の拡張キーで判定する
        if ( ( this._gjson.textures || [] ).some( t => t.extensions && Object.keys( CODEC_EXTENSIONS ).some( name => name in t.extensions ) ) ) {
            this._image_codecs = await probeImageCodecs();
        }

        if ( this._used_extensions.has( "KHR_draco_mesh_compression" ) ) {

            this._draco_decoder = new DracoDecoder();
            try {
                await this._draco_decoder.init();
            }
            catch ( error ) {
                throw new MaprayError( LogCode.UNSUPPORTED_EXTENSION, MaprayError.messageOf( error ), {
                    feature: "KHR_draco_mesh_compression",
                } );
            }

            try {
                await this._loadDracoSourceBuffers();
                this._decompressDracoBuffer();
            }
            finally {
                // Decoder はタイル毎に作るので、展開後に必ず破棄する
                this._draco_decoder.dispose();
                this._draco_decoder = null;
            }
        }

        if ( this._used_extensions.has( "EXT_meshopt_compression" ) && this._hasMeshoptBufferViews() ) {
            if ( this._meshopt_decoder?.supported ) {
                await this._preloadBuffers( this._enumMeshoptBufferIndices() );
                await this._meshopt_decoder.ready;
                this._decodeMeshoptBufferViews();
            }
            else if ( !this._hasMeshoptFallbackData() ) {
                // 必須拡張でなくても、フォールバック用バッファに実体が無ければデコーダなしでは読み込めない
                throw new MaprayError( LogCode.UNSUPPORTED_EXTENSION, "glTF extension error: EXT_meshopt_compression", {
                    feature: "EXT_meshopt_compression",
                } );
            }
            else {
                this.log( LogCode.UNSUPPORTED_FEATURE, "EXT_meshopt_compression cannot be decoded; the uncompressed fallback buffers are read", {
                    feature: "EXT_meshopt_compression",
                } );
            }
        }
    }


    /**
     * uri 付きバッファを事前に読み込んで _binaries に格納する (GLB の BIN チャンクは _splitGlbFile で格納済み)
     *
     * 圧縮データの展開結果は _binaries の末尾に追記するため、.gltf (外部 .bin・data URI) でも GLB と同様に
     * _binaries に実体が必要になる。uri を削除し、後続の Buffer が展開済みの _binaries を参照するようにする。
     *
     * @param {Iterable.<number>} indices  読み込む buffer のインデックス
     * @private
     */
    async _preloadBuffers( indices )
    {
        const buffers = this._gjson.buffers || [];
        await Promise.all( [ ...indices ].map( async index => {
            const jbuffer = buffers[index];
            if ( this._binaries[index] !== undefined || jbuffer?.uri === undefined ) {
                return;
            }
            const binary = await this.loadBinary( jbuffer.uri );
            // 仕様 (Buffers): 参照先のバイト長は byteLength 以上でなければならない
            if ( !( binary instanceof ArrayBuffer ) || binary.byteLength < jbuffer.byteLength ) {
                throw new Error( `glTF buffer ${index}: ${binary?.byteLength} bytes is shorter than byteLength ${jbuffer.byteLength}` );
            }
            // 展開結果は末尾に足すので、GLB の BIN chunk と同じく 4 バイト境界まで埋める (Float32Array の境界)
            const padded = new Uint8Array( Math.ceil( binary.byteLength / 4 ) * 4 );
            padded.set( new Uint8Array( binary ) );
            this._binaries[index] = padded.buffer;
            delete jbuffer.uri;
        } ) );
    }


    _hasMeshoptBufferViews()
    {
        return ( this._gjson.bufferViews || [] ).some( view => view.extensions?.EXT_meshopt_compression );
    }


    /** デコーダなしで拡張を無視して読み込めるか (圧縮された bufferView の参照元バッファすべてに uri または GLB チャンクが存在するか) */
    _hasMeshoptFallbackData()
    {
        const buffers = this._gjson.buffers || [];
        return ( this._gjson.bufferViews || [] ).every( view =>
            !view.extensions?.EXT_meshopt_compression
            || buffers[view.buffer].uri !== undefined || this._binaries[view.buffer] !== undefined );
    }


    /** デコード前にプリロードしておく uri 付きバッファのインデックス (圧縮データの格納先 buffer) */
    _enumMeshoptBufferIndices()
    {
        const indices = new Set();
        for ( const view of this._gjson.bufferViews || [] ) {
            const ext = view.extensions?.EXT_meshopt_compression;
            if ( ext ) {
                indices.add( ext.buffer );
            }
        }
        return indices;
    }


    /**
     * EXT_meshopt_compression の bufferView をデコードし、圧縮元バッファの末尾に追記した展開済みデータを指すよう書き換える
     *
     * 元の bufferView.buffer は読み込まないフォールバック用バッファの場合があるため、以後は参照しない。
     * 呼び出し前に _preloadBuffers で圧縮元バッファを読み込んでおくこと。
     */
    _decodeMeshoptBufferViews()
    {
        const decoder = this._meshopt_decoder;
        const views = this._gjson.bufferViews;
        const appended = new Map();

        for ( const view of views ) {
            const ext = view.extensions?.EXT_meshopt_compression;
            if ( !ext ) {
                continue;
            }
            const binary = this._binaries[ext.buffer];
            const byteOffset = ext.byteOffset ?? 0;
            const byteLength = ext.byteLength;
            const count = ext.count;
            const byteStride = ext.byteStride;
            const filter = ext.filter ?? "NONE";
            if ( !( binary instanceof ArrayBuffer )
                 || !Number.isSafeInteger( byteOffset ) || byteOffset < 0
                 || !Number.isSafeInteger( byteLength ) || byteLength <= 0 || byteOffset + byteLength > binary.byteLength
                 || !Number.isSafeInteger( count ) || count <= 0 || count > this._max_accessor_count
                 || !Number.isSafeInteger( byteStride ) || byteStride < 2 || byteStride > 256 ) {
                throw new MaprayError( LogCode.PARSE_ERROR, "invalid EXT_meshopt_compression bufferView", {
                    feature: "EXT_meshopt_compression",
                } );
            }
            const source = new Uint8Array( binary, byteOffset, byteLength );
            let data;
            try {
                data = new Uint8Array( count * byteStride );
                decoder.decodeGltfBuffer( data, count, byteStride, source, ext.mode, filter );
            }
            catch ( error ) {
                throw new MaprayError( LogCode.PARSE_ERROR, MaprayError.messageOf( error ), {
                    feature: "EXT_meshopt_compression",
                } );
            }
            delete view.extensions.EXT_meshopt_compression;
            view.buffer = ext.buffer;
            view.byteOffset = this._appendBinary( appended, ext.buffer, data );
            view.byteLength = data.byteLength;
        }

        this._flushAppendedBinaries( appended );
    }


    /**
     * @summary すべての animation と skin を読み込む
     *
     * @desc
     * 完了処理より前に Accessor を作る。Accessor が参照する buffer (sparse の indices・values を含む) が
     * 読み込み待ちに入り、sparse や bufferView の無い accessor の合成バッファも完了処理で埋まる。
     * 解析の失敗は load() の reject になる。
     *
     * @private
     */
    _loadAnimationsAndSkins()
    {
        const num_animations = ( this._gjson.animations || [] ).length;
        for ( let i = 0; i < num_animations; ++i ) {
            this._animations.push( new Animation( this, i ) );
        }

        const num_skins = ( this._gjson.skins || [] ).length;
        for ( let i = 0; i < num_skins; ++i ) {
            this._skins.push( new Skin( this, i ) );
        }
    }


    /**
     * accessor.count の合計が上限を超えていれば失敗させる
     *
     * count は範囲検査で buffer の大きさに縛られるが、Draco 展開後の count は圧縮データの
     * 何倍にもなるので、展開後の合計で見る。
     * @private
     */
    _checkAccessorCount()
    {
        let total = 0;
        for ( const accessor of this._gjson.accessors || [] ) {
            // 無い・負の count を足すと合計が NaN や小さな値になって上限をすり抜ける。
            // 読み込みは拒否しない (参照される accessor の不正な count は Accessor が弾く)
            const count = accessor.count;
            if ( Number.isSafeInteger( count ) && count > 0 ) {
                total += count;
            }
        }
        if ( total > this._max_accessor_count ) {
            throw new MaprayError( LogCode.EXCEEDED_LIMIT, `glTF accessor count ${total} exceeds the limit ${this._max_accessor_count}`, {
                feature: "accessor_count",
            } );
        }
    }


    /**
     * @summary すべてのシーンを読み込む
     *
     * <p>シーンを読み込み、オブジェクトを this._scenes の配列に設定する。</p>
     *
     * @private
     */
    _loadScenes()
    {
        const num_scenes = (this._gjson.scenes || []).length;
        const     scenes = [];

        for ( let index = 0; index < num_scenes; ++index ) {
            scenes.push( new Scene( this, index ) );
        }
        if ( num_scenes === 0 && this._scene_from_nodes && ((this._gjson.nodes ?? []).length > 0 || (this._gjson.meshes ?? []).length > 0) ) {
            scenes.push( new Scene( this, -1 ) );
        }

        this._scenes = scenes;
    }


    /**
     * @summary 既定シーンの索引を読み込む
     *
     * <p>既定のシーン索引を解析し、this._default_scene_index に設定する。</p>
     *
     * @private
     */
    _loadDefaultSceneIndex()
    {
        if ( typeof this._gjson.scene == 'number' ) {
            this._default_scene_index = this._gjson.scene;
        }
    }


    /**
     * glTF 最上位オブジェクト
     * @type {object}
     * @readonly
     */
    get gjson() { return this._gjson; }


    /**
     * bufferView の画像をデコードするか？
     * @type {boolean}
     * @readonly
     */
    get decode_buffer_view_image() { return this._decode_buffer_view_image; }


    /**
     * @summary 拡張機能の抽出
     *
     * @desc
     * <p>拡張機能固有オブジェクト extensions から extensionsUsed
     *    に存在するものだけを抽出する。</p>
     *
     * @param {object} extensions
     *
     * @return {object}
     */
    extractUsedExtensions( extensions )
    {
        let dict = {};

        for ( let key in extensions ) {
            if ( this._used_extensions.has( key ) ) {
                dict[key] = extensions[key];
            }
        }

        return dict;
    }


    /**
     * バッファデータの読み込みを開始
     * @param {mapray.gltf.Context} ctx  読み込みコンテキスト
     * @param {string}              url  バッファデータの URL
     * @private
     */
    async loadBinary( path )
    {
        if ( DATA_URI_SCHEME.test( path ) ) {
            return _decodeDataUri( path ).bytes.buffer;
        }

        return this._loadSubResource( path, this._binary_type );
    }


    /**
     * 外部の buffer・画像を取得する。失敗は fetch_error にする (url は glTF に書かれたままの uri)
     * @private
     */
    async _loadSubResource( path, type )
    {
        try {
            return await this._base_resource.loadSubResource( path, { type } );
        }
        catch ( error ) {
            throw new MaprayError( LogCode.FETCH_ERROR, MaprayError.messageOf( error ), { url: path } );
        }
    }


    /**
     * 読み込みを続けられる問題を呼び出し側の log へ渡す。log が無いときは、代わりに fallback を呼ぶ (省略すると何も出さない)
     *
     * @param {mapray.LogCode} code
     * @param {string}         message
     * @param {object}         [options]  {@link mapray.MaprayError} の options
     * @param {function}       [fallback] log が無いときに呼ぶ関数 (console へ出す)
     */
    log( code, message, options, fallback )
    {
        if ( this._log ) {
            this._log( new MaprayError( code, message, options ) );
        }
        else if ( fallback ) {
            fallback();
        }
    }


    /**
     * 呼び出し側が log を渡したか (渡していなければ console へ出す)
     * @type {boolean}
     * @readonly
     */
    get has_logger() { return this._log !== null; }


    /**
     * パースを通過させるが処理は行わない未対応拡張かどうかを判定する (対応表に含まれず、デコーダも渡されていない拡張)
     *
     * @param  {string} name  拡張名
     * @return {boolean}
     */
    isUnsupportedExtension( name )
    {
        if ( name === "EXT_meshopt_compression" ) {
            // 圧縮された bufferView があれば _loadExtensionsUsed が知らせる
            return false;
        }
        if ( name === "KHR_texture_basisu" && this._ktx2_transcoder ) {
            return false;
        }
        return !this._getSupportedExtensionNames().has( name );
    }


    /** @private ユニットテストでプローブ結果をリセットする */
    static resetImageCodecProbe()
    {
        _codec_support = null;
    }


    /**
     * 指定したテクスチャ拡張がこの環境で利用可能か (対応拡張に含まれ、ブラウザまたはトランスコーダでデコードできるか)
     *
     * @param  {string} name  拡張名 (KHR_texture_basisu / EXT_texture_webp / EXT_texture_avif)
     * @return {boolean}
     */
    canUseTextureExtension( name )
    {
        if ( !this._getSupportedExtensionNames().has( name ) ) {
            return false;
        }
        if ( name === "KHR_texture_basisu" ) {
            return this._ktx2_transcoder?.supported === true;
        }
        const mime_type = CODEC_EXTENSIONS[name];
        return mime_type !== undefined
            && this._image_codecs !== null && this._image_codecs[mime_type] === true;
    }


    /**
     * 画像を読み込む (image_type がバイナリならデコードした ImageBitmap / テクスチャデータ、そうでなければ Resource が返す画像)
     *
     * @param  {string}  path         画像の URI
     * @param  {string} [mime_type]   glTF に指定された mimeType (省略時は拡張子から推定)
     * @return {Promise}  画像
     */
    async loadImage( path, mime_type )
    {
        if ( DATA_URI_SCHEME.test( path ) ) {
            const { mimeType, bytes } = _decodeDataUri( path );
            if ( this._decode_data_image ) {
                return this._decode_data_image( new Blob( [ bytes ], { type: mimeType } ) );
            }
            return this.decodeImage( bytes, mimeType );
        }

        const loaded = await this._loadSubResource( path, this._image_type );
        // HTMLImageElement 経由では埋め込みガンマや ICC プロファイルが適用されるため、バイナリ取得時は bufferView と同じ経路でデコードする
        if ( loaded instanceof ArrayBuffer || ArrayBuffer.isView( loaded ) ) {
            const bytes = loaded instanceof ArrayBuffer ? new Uint8Array( loaded ) : new Uint8Array( loaded.buffer, loaded.byteOffset, loaded.byteLength );
            return this.decodeImage( bytes, mime_type || _mimeTypeFromPath( path ) );
        }
        return loaded;
    }


    /**
     * バイナリの画像データをデコード
     *
     * @param  {Uint8Array} bytes      画像データ
     * @param  {string}     mime_type  画像の mimeType
     * @return {Promise}  デコード Promise (ImageBitmap)
     */
    async decodeImage( bytes, mime_type )
    {
        if ( mime_type === "image/ktx2" || KTX2_SIGNATURE.every( ( byte, i ) => bytes[i] === byte ) ) {
            if ( !this._ktx2_transcoder ) {
                throw new MaprayError( LogCode.UNSUPPORTED_EXTENSION, "glTF KTX2 image needs a ktx2_transcoder (KHR_texture_basisu)", {
                    feature: "KHR_texture_basisu",
                } );
            }
            const transcoder = this._ktx2_transcoder;
            const image = await transcoder.transcode( bytes );
            if ( image.compression === undefined ) {
                if ( !transcoder.compresses ) {
                    this._logKtx2EnvironmentOnce( "KTX2 GPU compression", LogLevel.WARNING,
                                                  "KTX2 images are uploaded as uncompressed RGBA8 because " + transcoder.no_compression_cause );
                }
                else {
                    this.log( LogCode.INVALID_VALUE,
                              `a KTX2 image of ${image.width}x${image.height} is uploaded as uncompressed RGBA8 because its size is not a multiple of 4`,
                              { feature: "KTX2 image size" } );
                }
            }
            if ( transcoder.transcodes_on_main_thread ) {
                this._logKtx2EnvironmentOnce( "KTX2 transcoder worker", LogLevel.WARNING,
                                              "KTX2 images are transcoded on the main thread because a Worker cannot be used" );
            }
            return image;
        }
        // glTF のテクスチャは非乗算アルファで、埋め込みのガンマ・ICC は無視する規約。
        // 既定では Chromium が乗算済みアルファで作り、WebGL はそのまま載せるので半透明の色が暗くなる
        return createImageBitmap( new Blob( [bytes], { type: mime_type } ),
                                  { premultiplyAlpha: "none", colorSpaceConversion: "none" } );
    }


    /** @private log を渡していない読み込みは数えない (後で log を渡した読み込みに届かなくなる) */
    _logKtx2EnvironmentOnce( feature, level, message )
    {
        if ( !this._log ) {
            return;
        }
        let notices = _ktx2_environment_notices.get( this._ktx2_transcoder );
        if ( notices === undefined ) {
            notices = new Set();
            _ktx2_environment_notices.set( this._ktx2_transcoder, notices );
        }
        if ( !notices.has( feature ) ) {
            notices.add( feature );
            this.log( LogCode.MISSING_CAPABILITY, message, { feature, level } );
        }
    }


    /**
     * バッファを検索
     * @param  {number} index        バッファ索引
     * @return {mapray.gltf.Buffer}  gltf.Buffer オブジェクト
     */
    findBuffer( index )
    {
        if ( this._buffer_entries[index] === undefined ) {
            this._buffer_entries[index] = new BufferEntry( new Buffer( this, index ) );
        }

        return this._buffer_entries[index].buffer;
    }


    /**
     * 作成済みのバッファを取得 ({@link findBuffer} と違い、無ければ作らず読み込みも始めない)
     * @param  {number} index                   バッファ索引
     * @return {mapray.gltf.Buffer|undefined}
     */
    peekBuffer( index )
    {
        return this._buffer_entries[index]?.buffer;
    }


    /**
     * accessor の値を密に詰める合成バッファの BufferView を取得する (同じ accessor 索引には同じものを返す)
     *
     * 合成バッファは 0 で初期化され、すべてのバッファを読み終えた後、バイトオーダーを書き換える前に `fill` で埋める。
     *
     * @param  {number}               accessor_index  アクセサ索引
     * @param  {number}               byte_length     バイト数
     * @param  {function(ArrayBuffer)} fill           合成バッファを埋める関数 (同じ索引の 2 回目以降は使わない)
     * @return {mapray.gltf.BufferView}
     */
    findDenseBufferView( accessor_index, byte_length, fill )
    {
        let dense = this._dense_views.get( accessor_index );
        if ( dense === undefined ) {
            // glTF の buffers の索引と重ならない索引で BufferEntry に載せ、バイトオーダー変換と分割を通常のバッファと共有する
            const buffer_index = ( this._gjson.buffers || [] ).length + this._dense_views.size;
            const buffer = Buffer.createZeroFilled( buffer_index, byte_length );
            this._buffer_entries[buffer_index] = new BufferEntry( buffer );
            dense = { view: BufferView.createWhole( buffer ), fill };
            this._dense_views.set( accessor_index, dense );
        }
        return dense.view;
    }


    /**
     * サンプラーを検索
     *
     * 同じインデックスには同じ gltf.Sampler を返し、glTF が許さない値は作るときに 1 回だけ知らせる。
     * テクスチャの共有の判定とは関係なく知らせるので、正しい値の sampler とテクスチャを共有しても抜けない。
     *
     * @param  {number|undefined} index  サンプラーインデックス (非数の場合は既定値サンプラー)
     * @return {mapray.gltf.Sampler}     gltf.Sampler オブジェクト
     */
    findSampler( index )
    {
        let sampler = this._samplers.get( index );
        if ( sampler === undefined ) {
            sampler = new Sampler( this, index );
            this._samplers.set( index, sampler );
            const values = { mag_filter: sampler.magFilter, min_filter: sampler.minFilter, wrap_s: sampler.wrapS, wrap_t: sampler.wrapT };
            const bad = invalidGltfSamplerValues( values );
            if ( bad.length > 0 ) {
                const message = "glTF sampler " + index + " has values that WebGL does not accept (" + bad.join( ", " ) + "); the default values are used";
                this.log( LogCode.INVALID_VALUE, message, { feature: "sampler", url: "#/samplers/" + index } );
            }
        }
        return sampler;
    }


    /**
     * イメージを検索
     * @param  {number} index       イメージ索引
     * @return {mapray.gltf.Image}  gltf.Image オブジェクト
     */
    findImage( index )
    {
        if ( this._image_entries[index] === undefined ) {
            this._image_entries[index] = new ImageEntry( new Image( this, index ) );
        }

        return this._image_entries[index].image;
    }


    /**
     * gltf.Accessor を追加
     *
     * @param {mapray.gltf.Accessor} accessor  アクセサオブジェクト
     * @param {string}               usage     用途 ("ATTRIBUTE" | "INDEX" | "CPU")。"CPU" は TypedArray で読む accessor で、
     *                                         バイトオーダーの書き換えだけを受け、頂点・インデックスのバッファ分割は受けない
     */
    addAccessor( accessor, usage )
    {
        var entry = this._buffer_entries[accessor.bufferView.buffer.index];

        switch ( usage ) {
        case "ATTRIBUTE":
            entry.addAttributeAccessor( accessor );
            break;
        case "INDEX":
            entry.addIndexAccessor( accessor );
            break;
        case "CPU":
            entry.addCpuAccessor( accessor );
            break;
        }
    }


    /**
     * gltf.TextureInfo を追加
     *
     * @param {mapray.gltf.TextureInfo} info  テクスチャ情報
     */
    addTextureInfo( info )
    {
        var image = info.texture.source;
        if ( image === undefined ) {
            // 画像がない場合は登録を省く。描画時はこのテクスチャを使わず、マテリアルの値だけを使う。
            return;
        }
        var entry = this._image_entries[image.index];
        entry.addTextureInfo( info );
    }


    /**
     * バイナリを読み込み始めたときの処理
     */
    onStartLoadBuffer()
    {
        this._load_count += 1;
    }


    /**
     * バイナリを読み込み終わったときの処理
     *
     * @param {Error} [error]  失敗したときのエラーオブジェクト
     */
    onFinishLoadBuffer( error )
    {
        if ( error ) {
            this._setLoadError( error );
        }
        this._load_count -= 1;
        this._onFinishLoadSomething();
    }


    /**
     * 画像を読み込み始めたときの処理
     */
    onStartLoadImage()
    {
        this._load_count += 1;
    }


    /**
     * 画像を読み込み終わったときの処理
     *
     * 読めなかった画像は load() を失敗させず、使う側のテクスチャを core の画像へ切り替えるか、画像なしにする。
     *
     * @param {Error}             [error]  失敗したときのエラーオブジェクト
     * @param {mapray.gltf.Image} [image]  失敗した画像
     */
    onFinishLoadImage( error, image )
    {
        if ( error ) {
            if ( image !== undefined ) {
                this._replaceFailedImage( error, image );
            }
            else {
                this._setLoadError( error );
            }
        }
        this._load_count -= 1;
        this._onFinishLoadSomething();
    }


    /**
     * load() を失敗させる理由を設定する。load() が reject するのは最初の 1 件なので、2 件目からは log へ渡す
     *
     * load() が resolve か reject を終えたあとの失敗も log へ渡す。
     *
     * @param {Error} error
     * @private
     */
    _setLoadError( error )
    {
        if ( this._load_error === null && !this._settled ) {
            this._load_error = error;
            return;
        }
        this.log( MaprayError.codeOf( error, LogCode.PARSE_ERROR ), MaprayError.messageOf( error ), {
            feature: error instanceof MaprayError ? error.feature : undefined,
            url:     error instanceof MaprayError ? error.url : undefined,
            level:   LogLevel.ERROR,
        } );
    }


    /**
     * 読めなかった画像を使うテクスチャを、core の画像があればそちらへ切り替え、無ければ画像なしにする
     *
     * 白などの代わりの画像は使わない (法線・metallicRoughness・発光の値として読まれて見た目が壊れる)。
     *
     * @param {Error}             error  読めなかった理由 (取得の失敗は fetch_error、それ以外は復号の失敗として parse_error)
     * @param {mapray.gltf.Image} image  読めなかった画像
     * @private
     */
    _replaceFailedImage( error, image )
    {
        const entry = this._image_entries[image.index];
        entry.markFailed();
        const infos = entry.takeTextureInfos();
        const fallen_extensions = new Set();
        let dropped = false;
        // 代わりの読み込みを数えてから失敗した分を引くので、読み込み数が途中で 0 にならない
        for ( const texture of new Set( infos.map( info => info.texture ) ) ) {
            const extension = texture.fallback_extension;
            if ( texture.fallback_source !== undefined ) {
                texture.fallBackToCoreImage( this );
                if ( !this._image_entries[texture.source.index].failed ) {
                    fallen_extensions.add( extension );
                    continue;
                }
            }
            texture.dropImage();
            dropped = true;
        }
        infos.forEach( info => this.addTextureInfo( info ) );

        const code = MaprayError.codeOf( error, LogCode.PARSE_ERROR );
        const what = `images[${image.index}] could not be read (${MaprayError.messageOf( error )})`;
        const url = "#/images/" + image.index;
        for ( const extension of fallen_extensions ) {
            this.log( code, `${extension}: ${what}; the core image is used instead`, { feature: extension, url } );
        }
        if ( dropped ) {
            this.log( code, `${what}; the textures using it are drawn without an image`, { feature: "texture image", url } );
        }
    }


    /**
     * バイナリ取得
     */
    getBinary( index )
    {
        return this._binaries[index];
    }


    /**
     * glTF 本体を読み込み終わったときの処理
     * @private
     */
    _onFinishLoadBody()
    {
        this._body_finished = true;
        this._onFinishLoadSomething();
    }


    /**
     * 何かを読み込み終わったときの処理
     * @private
     */
    _onFinishLoadSomething()
    {
        if ( this._settled ) {
            // すでに Promise に結果を設定しているので何もしない
        }
        else if ( this._load_error !== null ) {
            // どこかで失敗した
            this._reject(  this._load_error );
            this._settled = true;
        }
        else if ( this._body_finished && (this._load_count == 0) ) {
            // 外部ファイルも含めて、すべて読み込み終わった
            this._settled = true;
            let content;
            try {
                this._fillDenseBuffers();
                this._rewriteBuffersForByteOrder();
                this._splitBuffersAndRebuildAccessors();
                this._rebuildTextureInfo();
                content = new Content( this, this._scenes, this._default_scene_index, this._animations, this._skins );
            }
            catch ( error ) {
                this._reject( error );
                return;
            }
            this._resolve( content );
        }
    }


    /**
     * accessor の合成バッファを埋める (元のバッファはまだリトルエンディアン)
     * @private
     */
    _fillDenseBuffers()
    {
        for ( const dense of this._dense_views.values() ) {
            dense.fill( dense.view.buffer.binary );
        }
    }


    /**
     * すべてのバッファのバイトオーダーを書き換える
     * @private
     */
    _rewriteBuffersForByteOrder()
    {
        for ( const entry of this._buffer_entries ) {
            if ( entry !== undefined ) {
                entry.rewriteByteOrder();
            }
        }
    }


    /**
     * バッファを分割し、Accessor を再構築
     * @private
     */
    _splitBuffersAndRebuildAccessors()
    {
        for ( const entry of this._buffer_entries ) {
            if ( entry !== undefined ) {
                entry.splitBufferAndRebuildAccessors();
            }
        }
    }


    /**
     * テクスチャ情報を再構築
     * @private
     */
    _rebuildTextureInfo()
    {
        for ( const entry of this._image_entries ) {
            if ( entry !== undefined ) {
                entry.rebuildTextureInfo();
            }
        }
    }

    /**
     * glbをjsonとbinaryに分割して設定
     * @param {ArrayBuffer} glb
     * @private
     */
    _splitGlbFile( glb )
    {
        // 長さの食い違う glb は RangeError や黙った誤読になるので、chunk を読む前に退ける
        const header_error = validateGlbHeader( glb );
        if ( header_error !== undefined ) {
            throw new Error( header_error );
        }

        const dataView = new DataView( glb );
        const decoder = new TextDecoder();

        const little_endian = true;

        let fileSize = 0;
        let byteOffset = 0;

        byteOffset += 8;
        // glb のサイズフィールドは UInt32。Int32 で読むと 2GiB 以上で負値となり Chunk ループが破綻する。
        fileSize = dataView.getUint32( byteOffset, little_endian );
        byteOffset += 4;

        while ( byteOffset < fileSize ) {
            const chunkSize = dataView.getUint32( byteOffset, little_endian );
            byteOffset += 4;
            const chunkType = decoder.decode( new Uint8Array( glb, byteOffset, 4 ) );
            byteOffset += 4;

            if ( chunkType == "JSON" ) {
                // JSON チャンクは最初の 1 つだけ読む
                if ( !this._gjson ) {
                    const str = decoder.decode( new Uint8Array( glb, byteOffset, Number(chunkSize) ) );
                    this._gjson = JSON.parse( str );
                }
            }
            else if ( chunkType == "BIN\0" ) {
                this._binaries.push( glb.slice( byteOffset, Number(chunkSize) + byteOffset ) );
            }
            // 種類の分からない chunk は読み飛ばす (glTF 2.0「Chunks」)

            byteOffset += chunkSize;
        }
    }


    /**
     * Draco の圧縮データを持つ外部 (uri) の buffer を先に読み込んで _binaries に入れる ({@link _preloadBuffers})
     * @private
     */
    async _loadDracoSourceBuffers()
    {
        const buffer_indices = new Set();
        for ( const mesh of this._gjson.meshes ?? [] ) {
            for ( const primitive of mesh.primitives ) {
                const draco_extention = primitive.extensions?.KHR_draco_mesh_compression;
                if ( draco_extention ) {
                    buffer_indices.add( this._gjson.bufferViews[draco_extention.bufferView].buffer );
                }
            }
        }
        await this._preloadBuffers( buffer_indices );
    }


    /**
     * draco圧縮されたバッファを解凍して、gltf形式に変換する
     */
    _decompressDracoBuffer()
    {
        const decoder = this._draco_decoder;
        let buffer_views = this._gjson.bufferViews;
        // 足すたびに確保し直すと全体のコピーが二乗で増えるので、チャンクを集めて最後に 1 回で詰める
        const appended = new Map();

        const meshes = this._gjson.meshes;
        for ( let mesh_index = 0; mesh_index < meshes.length; ++mesh_index ) {

            const mesh = meshes[mesh_index];
            for ( let primitive_index = 0; primitive_index < mesh.primitives.length; ++primitive_index ) {

                let primitive = mesh.primitives[primitive_index];

                const draco_extention = primitive.extensions?.KHR_draco_mesh_compression;
                if ( !draco_extention ) {
                    continue;
                }

                let decompress_buffer = [];

                const view_index = draco_extention.bufferView;
                const buffer_index = buffer_views[view_index].buffer;
                // gltf 仕様で bufferView.byteOffset は省略可 (省略時 0)。Google 3D Tiles の
                // glb は省略形を返すケースがあり、undefined のままだと slice() が NaN になる。
                const byte_offset = buffer_views[view_index].byteOffset ?? 0;
                const byte_length = buffer_views[view_index].byteLength;

                const draco_buffer = this._binaries[buffer_index].slice( byte_offset, byte_offset + byte_length );
                const geometry = decoder.createGeometry( draco_buffer );

                if ( geometry == undefined ) {
                    const failure = decoder.last_failure;
                    if ( !this.has_logger && failure.console_text !== undefined ) {
                        console.error( failure.console_text );
                    }
                    const where = `KHR_draco_mesh_compression: mesh ${mesh_index} primitive ${primitive_index}`;
                    // bufferView の無い accessor は 0 埋めとして読まれる。非圧縮の代替データが無ければ黙って通さない
                    const accessor_indices = Object.keys( draco_extention.attributes ).map( name => primitive.attributes[name] );
                    if ( primitive.indices !== undefined ) {
                        accessor_indices.push( primitive.indices );
                    }
                    if ( accessor_indices.some( index => this._gjson.accessors[index]?.bufferView === undefined ) ) {
                        const message = `${where} could not be decoded (${failure.message})`;
                        throw failure.unsupported ? new MaprayError( LogCode.UNSUPPORTED_FEATURE, message, { feature: "KHR_draco_mesh_compression point cloud" } )
                                                  : new Error( message );
                    }
                    this.log( failure.unsupported ? LogCode.UNSUPPORTED_FEATURE : LogCode.PARSE_ERROR,
                              `${where} could not be decoded (${failure.message}); the uncompressed data is used`,
                              { feature: failure.unsupported ? "KHR_draco_mesh_compression point cloud" : "KHR_draco_mesh_compression" } );
                    continue;
                }

                // Draco モジュールはワーカ内で使い回すので、例外で抜けたときも解放しないとヒープに残り続ける
                try {
                    const attributes = draco_extention.attributes;
                    for ( const name in attributes ) {
                        const id = attributes[name];
                        const attribute_buffer = decoder.decodeVertexAttribute( geometry, id );

                        decompress_buffer[name] = attribute_buffer;
                    }

                    const num_points = decoder.numPoints( geometry );
                    for ( const attribute_name in decompress_buffer ) {
                        const accessor_index = primitive.attributes[attribute_name];
                        const accessor = this._gjson.accessors[accessor_index];
                        const attribute_buffer = decompress_buffer[attribute_name];

                        if ( accessor.count !== num_points ) {
                            const message = `KHR_draco_mesh_compression: accessor.count (${accessor.count}) does not match the decoded point count (${num_points}); using the decoded count`;
                            this.log( LogCode.INVALID_VALUE, message, { feature: "KHR_draco_mesh_compression accessor.count" }, () => {
                                if ( !_warned_draco_count_mismatch ) {
                                    _warned_draco_count_mismatch = true;
                                    console.warn( "mapray: " + message );
                                }
                            } );
                            accessor.count = num_points;
                        }

                        accessor.bufferView = buffer_views.length;
                        // 差し替え先の bufferView は展開データだけなので、代替データ用の byteOffset が残ると範囲外になる
                        delete accessor.byteOffset;

                        buffer_views.push( {
                            buffer: buffer_index,
                            byteOffset: this._appendBinary( appended, buffer_index, attribute_buffer ),
                            byteLength: attribute_buffer.byteLength,
                        } );
                    }

                    // 非インデックスの draco (primitive.indices 省略) は書き換える accessor が無く、
                    // 代入すると TypeError になるのでインデックス変換を飛ばす。
                    const index_accessor = ( primitive.indices !== undefined )
                        ? this._gjson.accessors[primitive.indices]
                        : undefined;

                    if ( index_accessor ) {
                        const index_buffer = decoder.decodeIndices( geometry, primitive.mode );

                        index_accessor.bufferView = buffer_views.length;
                        delete index_accessor.byteOffset;
                        index_accessor.componentType = 5125; // UNSIGNED_INT
                        // edgebreaker は縮退した三角形を落とすので、エンコード前の数を書いた count は展開結果より大きいことがある
                        index_accessor.count = index_buffer.byteLength / 4;

                        buffer_views.push( {
                            buffer: buffer_index,
                            byteOffset: this._appendBinary( appended, buffer_index, index_buffer ),
                            byteLength: index_buffer.byteLength,
                        } );
                    }
                }
                finally {
                    decoder.destroyResource( geometry );
                }
            }
        }

        this._flushAppendedBinaries( appended );
    }


    /**
     * 指定したbinaryの末尾に足すArrayBufferを appended に積み、その byteOffset を返す
     *
     * 実際の確保とコピーは _flushAppendedBinaries() で行う。
     * @param {Map<number, {length: number, chunks: Array<{offset: number, buffer: ArrayBuffer}>}>} appended
     * @param {number} buffer_index
     * @param {ArrayBuffer} buffer
     * @return {number}
     */
    _appendBinary( appended, buffer_index, buffer )
    {
        let entry = appended.get( buffer_index );
        if ( !entry ) {
            // accessor の byteOffset は成分サイズの倍数でなければならないので、追加の開始位置を 4 バイトに揃える
            // & ~3 は符号付き 32 bit に変換するので、2 GiB 以上の buffer で負になる
            entry = { length: Math.ceil( this._binaries[buffer_index].byteLength / 4 ) * 4, chunks: [] };
            appended.set( buffer_index, entry );
        }

        const offset = entry.length;
        const buffer_len = offset + buffer.byteLength;
        const pad = buffer_len % 4 !== 0 ? 4 - buffer_len % 4 : 0;

        entry.chunks.push( { offset, buffer } );
        entry.length = buffer_len + pad;

        return offset;
    }


    /**
     * _appendBinary() で積んだチャンクを、binary ごとに 1 回の確保で末尾に詰める
     * @param {Map<number, {length: number, chunks: Array<{offset: number, buffer: ArrayBuffer}>}>} appended
     */
    _flushAppendedBinaries( appended )
    {
        for ( const [buffer_index, entry] of appended ) {
            // 埋めの部分は Uint8Array の初期値 0 のまま残る
            const new_buffer = new Uint8Array( entry.length );
            new_buffer.set( new Uint8Array( this._binaries[buffer_index] ), 0 );

            for ( const { offset, buffer } of entry.chunks ) {
                new_buffer.set( new Uint8Array( buffer ), offset );
            }

            this._binaries[buffer_index] = new_buffer.buffer;
            // 伸ばした分を宣言にも反映する (bufferView の範囲検査は buffers[].byteLength と比べる)
            const jbuffer = this._gjson.buffers?.[buffer_index];
            if ( jbuffer ) {
                jbuffer.byteLength = new_buffer.byteLength;
            }
        }
    }

}



export default Context;
