import { Enum, EnumType } from "./util/type";
import { sanitizeUrlForNotification, sanitizeTextForNotification } from "./3dtiles/Utility";
import type Viewer from "./Viewer";


/**
 * @enum
 * ログのエラー・警告コード
 *
 * `message` は人間向けの説明文であるため、アプリケーション側で種別に応じた分岐処理を行う場合はこのコードを参照する。
 *
 * @see {@link Viewer.addEventListenerForLog}
 */
export const LogCode = Enum( {

    /** `extensionsRequired` に未対応の拡張が含まれている (`tileset.json` と glTF のどちらで発生したかは `source` で判別可能)。`feature` には拡張名が設定される */
    UNSUPPORTED_EXTENSION: "unsupported_extension",

    /** `pnts` / `i3dm` / `cmpt` や拡張子のない glTF JSON など、未対応のファイル形式。`feature` には形式名が設定される */
    UNSUPPORTED_FORMAT: "unsupported_format",

    /**
     * 仕様上の機能のうち未対応のものをスキップした。`feature` には機能名が設定される。
     * 例: ルート以外のタイルや外部 tileset における implicit tiling、`TEXCOORD_2` 以降を参照するテクスチャ
     */
    UNSUPPORTED_FEATURE: "unsupported_feature",

    /**
     * データ内の URI へのリクエストを拒否した。許可されていない URI スキーム (スキームなしの相対 URL および `data:`・`http:`・`https:`・`blob:` 以外:
     * コンテンツ・外部 tileset・subtree・`schemaUri`・glTF 外部リソース)、外部 tileset の循環参照やネスト深度超過、
     * Google Photorealistic 3D Tiles における許可オリジン外の URI が該当する。
     *
     * {@link Resource.setFilter} が拒否した URL は、どこで拒否されたかで分かれる。
     * - シーンファイル内の URL (モデル・データファイル・取得元・帰属表示のロゴ) を、シーンファイルを読んだ Resource のフィルタが拒否し、
     *   フォールバックリソースも無い場合は `rejected_url`
     * - プロバイダが読むタイルなどの URL を拒否した場合は、プロバイダ側でリクエスト失敗として reject されるため `fetch_error`
     */
    REJECTED_URL: "rejected_url",

    /** 値が期待される型や範囲を満たさないため無視、またはデフォルト値にフォールバックした。`feature` には対象の項目名が設定される */
    INVALID_VALUE: "invalid_value",

    /** オブジェクトの状態が不正なため操作を実行できなかった (realtime モードのクロックに対する `seek()` など) */
    INVALID_STATE: "invalid_state",

    /** シーンファイル内の未知のプロパティキーを無視した。`feature` にはキーのパスが設定される */
    UNKNOWN_KEY: "unknown_key",

    /** ID が重複しているため一方を破棄した */
    DUPLICATE_ID: "duplicate_id",

    /** 参照先 (モデル・データセット・アニメーションのバインディング対象・頂点属性・画像など) が存在しないため、該当要素をスキップした */
    MISSING_REFERENCE: "missing_reference",

    /** 必要なオプション (`cloudApi`、`atmosphere`、`SceneLoader.Option.camera` など) が指定されていない */
    MISSING_OPTION: "missing_option",

    /**
     * 実行環境 (GPU またはブラウザ) が必要な機能に対応していない。`feature` はその機能名。
     * 代替手段があれば描画を続ける。たとえば {@link Viewer.Option.backend} で指定した WebGPU の
     * デバイスを取得できない場合は、Viewer の初期化が失敗する。
     */
    MISSING_CAPABILITY: "missing_capability",

    /** フィーチャー数・画像解像度・ノード数・glTF の accessor 数・タイルコンテンツのファイルサイズ・テクスチャサンプラー数などの上限を超過した */
    EXCEEDED_LIMIT: "exceeded_limit",

    /**
     * GPU のメモリが足りず、テクスチャやバッファなどのリソースを確保できなかった (WebGPU の `GPUOutOfMemoryError`)。
     * 確保できなかったリソースを使うサブミット (多くはフレーム全体) は描画されず、続けて `draw_error` が出ることがある。
     * WebGL2 バックエンドでは出ない (WebGL2 のメモリ不足は、ブラウザがコンテキストを破棄したときに
     * {@link Viewer.RenderingLostReason.CONTEXT_LOST} として通知される)
     */
    INSUFFICIENT_MEMORY: "insufficient_memory",

    /** アプリケーション側の設定 (`pbr_quality` など) により機能を無効化した */
    DISABLED_FEATURE: "disabled_feature",

    /** ネットワークエラーや HTTP エラー (404 など) によりリソースを取得できなかった (キャンセルによる中断は含まない) */
    FETCH_ERROR: "fetch_error",

    /** ヘッダ長や要素数の検証失敗など、データのパースに失敗した */
    PARSE_ERROR: "parse_error",

    /** シェーダのコンパイルまたはリンクに失敗した */
    SHADER_ERROR: "shader_error",

    /** 描画処理中に例外が発生し、対象の描画を中断した。WebGPU で非同期に届いた GPU のエラー (検証のエラーなど) にも使う */
    DRAW_ERROR: "draw_error",

    /** アプリケーションが登録したコールバック関数内で例外が発生した */
    CALLBACK_ERROR: "callback_error",

} );

/** @hidden */
export type LogCode = EnumType<typeof LogCode>;


/**
 * @enum
 * ログレベル (深刻度)
 *
 * @see {@link Viewer.addEventListenerForLog}
 */
export const LogLevel = Enum( {

    /** 対象の描画・読み込み、または要求された操作を完了できなかった */
    ERROR: "error",

    /** 一部の要素のスキップやデフォルト値へのフォールバック、または GPU・実行環境の制約による縮退運転を行った */
    WARNING: "warning",

    /** 情報通知 (現在はエンジン内部からは使用せず、将来の拡張用に予約) */
    INFO: "info",

} );

/** @hidden */
export type LogLevel = EnumType<typeof LogLevel>;


/**
 * @enum
 * ログの発生元サブシステム
 *
 * @see {@link Viewer.addEventListenerForLog}
 */
export const LogSource = Enum( {

    /** 描画パイプライン (シェーダ・マテリアル・ライト・シャドウ・HDR・環境マップ) */
    RENDERING: "rendering",

    /** シーングラフの問題 (ModelEntity の座標変換モードの不整合・アニメーションのバインド先・スキニングのジョイント接続・インスタンス属性の不一致など、描画時および API 呼び出し時の双方で発生) */
    SCENE_GRAPH: "scene_graph",

    /** glTF コンテンツ (読み込み元がモデル・シーンファイル・3D Tiles のいずれであっても対象) */
    GLTF: "gltf",

    /** シーンファイル (v1 / v2) およびその実行時 API */
    SCENE_FILE: "scene_file",

    /** 3D Tiles */
    TILES_3D: "tiles_3d",

    /** B3D */
    B3D: "b3d",

    /** 点群 */
    POINT_CLOUD: "point_cloud",

    /** エンティティ */
    ENTITY: "entity",

    /**
     * 3D Gaussian Splatting のデータ ({@link GaussianSplat})
     *
     * @experimental
     */
    GAUSSIAN_SPLAT: "gaussian_splat",

} );

/** @hidden */
export type LogSource = EnumType<typeof LogSource>;


export type LogItem = Viewer.LogItem;


/**
 * 独自の変換メソッドを呼ばず、ログやエラーの文に使う値の説明を返す。
 *
 * @internal
 */
export function describeValue(value: unknown): string {
    if (value === null) return "null";
    switch (typeof value) {
        case "string":
            return JSON.stringify(value);
        case "number":
        case "boolean":
        case "bigint":
            return String(value);
        case "object":
            return Array.isArray(value) ? "array" : "object";
        default:
            return typeof value;
    }
}


/**
 * エラーコード付きの例外クラス
 *
 * {@link SceneLoader.load} および {@link ModelAsset.load} は、読み込みに失敗するとこの例外で reject し、同一の内容を {@link Viewer.addEventListenerForLog} にも通知する。
 * エラーコードの特定できない失敗は `parse_error` となる。
 * キャンセル時の `Error( "canceled" )`、2 回目の `load()` 呼び出し時の `Error( "Illegal Status: …" )`、`onLoad` コールバックがスローした例外は、この例外クラス以外の値で reject される。
 */
export class MaprayError extends Error {

    /** エラー・警告コード */
    readonly code: LogCode;

    /** ログレベル (深刻度)。デフォルトは `warning` */
    readonly level: LogLevel;

    /** 発生元サブシステム。スロー元で特定できない場合はローダや `Tiles3DScene` 側で付与される */
    readonly source?: LogSource;

    /** 該当する機能・拡張・形式・設定項目の名前 ({@link LogItem.feature} と同じ) */
    readonly feature?: string;

    /** 該当する URL。userinfo とクエリ・フラグメント内の認証情報は生成時に除去される */
    readonly url?: string;

    /** 問題が発生した対象オブジェクト */
    readonly target?: LogItem["target"];


    /** @internal */
    constructor( code: LogCode, message: string, options?: MaprayError.Option )
    {
        // name は "Error" のまま変更しない (ログメッセージに含まれる String( error ) のプレフィックスを維持するため)
        // reject された例外をアプリがそのままログに出しても認証情報が漏れないよう、生成時に除去する
        super( sanitizeTextForNotification( message ) );
        this.code = code;
        this.level = options?.level ?? LogLevel.WARNING;
        this.source = options?.source;
        this.feature = options?.feature;
        this.url = sanitizeUrlForNotification( options?.url );
        this.target = options?.target;
    }


    /**
     * {@link Viewer.addEventListenerForLog} に渡す {@link LogItem} 形式へ変換する。未定義のプロパティは省略する。
     *
     * @param source  `this.source` が未指定の場合に適用する発生元サブシステム
     * @internal
     */
    toLogItem( source: LogSource ): LogItem
    {
        return {
            level: this.level,
            source: this.source ?? source,
            code: this.code,
            message: this.message,
            ...( this.feature !== undefined ? { feature: this.feature } : {} ),
            ...( this.url !== undefined ? { url: this.url } : {} ),
            ...( this.target !== undefined ? { target: this.target } : {} ),
        };
    }


    /**
     * 指定した項目を上書きした新しいインスタンスを返す (省略した項目は元の値を維持する)
     * @internal
     */
    with( options: MaprayError.Option ): MaprayError
    {
        return new MaprayError( this.code, this.message, {
            level: options.level ?? this.level,
            source: options.source ?? this.source,
            feature: options.feature ?? this.feature,
            url: options.url ?? this.url,
            target: options.target ?? this.target,
        } );
    }


    /**
     * 例外からエラーコードを取得する。{@link MaprayError} でなければ `fallback` を返す
     * @internal
     */
    static codeOf( error: unknown, fallback: LogCode ): LogCode
    {
        return error instanceof MaprayError ? error.code : fallback;
    }


    /**
     * 例外からメッセージ文字列を取得する。`Error` インスタンスでなければ `String( error )`、文字列化できないオブジェクトの場合は定型文を返す
     * @internal
     */
    static messageOf( error: unknown ): string
    {
        if ( error instanceof Error ) return error.message;
        return MaprayError.stringOf( error );
    }


    /**
     * `String( error )` を安全に評価する。`{ toString: null }` のように文字列化できない値では、catch ブロック内で二次例外を起こさないよう定型文を返す。
     * `Error` のプレフィックス (`Error: ...`) は維持される。
     * @internal
     */
    static stringOf( error: unknown ): string
    {
        try {
            return String( error );
        }
        catch {
            return "a non-Error object was thrown";
        }
    }


    /**
     * Web Worker からメインスレッドへ転送可能なプレーンオブジェクトに変換する (`postMessage` の structured clone ではカスタムクラス情報が失われるため)。
     *
     * @param fallback  `error` が {@link MaprayError} でない場合のフォールバック用エラーコード
     * @internal
     */
    static toPlain( error: unknown, fallback: LogCode ): MaprayError.Plain
    {
        const mapray_error = error instanceof MaprayError ? error : undefined;
        return {
            code: MaprayError.codeOf( error, fallback ),
            level: mapray_error?.level ?? LogLevel.WARNING,
            source: mapray_error?.source,
            feature: mapray_error?.feature,
            message: MaprayError.stringOf( error ),
        };
    }

}


export namespace MaprayError {


/**
 * {@link MaprayError} を受け取るログの出力先
 *
 * `scenev2/diagnostics.ts` の `LogSink` は、`MaprayError` ではなく文と code などを別々の引数で受け取る。
 * @internal
 */
export type Handler = ( error: MaprayError ) => void;


/** @internal */
export interface Option {

    /** ログレベル (デフォルトは `warning`) */
    level?: LogLevel;

    /** 発生元サブシステム */
    source?: LogSource;

    /** 該当する機能・拡張・形式・設定項目の名前 */
    feature?: string;

    /** 該当する URL (認証情報を含んでいてもよい) */
    url?: string;

    /** 問題が発生した対象オブジェクト */
    target?: LogItem["target"];

}


/**
 * {@link MaprayError.toPlain} が返すシリアライズ用オブジェクト型
 * @internal
 */
export interface Plain {

    code: LogCode;

    /** 元の例外が {@link MaprayError} でない場合は `warning` */
    level: LogLevel;

    /** 元の例外が保持する `source`。受信側では上書きしない */
    source?: LogSource;

    feature?: string;

    /** glTF 要素の JSON Pointer フラグメントなど。受信側でモデルのベース URL に対して解決する */
    url?: string;

    /** 元の例外の `String( error )` */
    message: string;

}


} // namespace MaprayError



/**
 * 同じ問題を 1 回だけ知らせるための記録
 *
 * key ごとに id を記録する。key をキーにするので、key が回収されると記録も消える。オブジェクトの id は弱参照で持つ。
 * ふつうはモジュールが 1 つ持つ記録 ({@link markOnce}・{@link forgetOnce}) を使う。
 * 単位が 3 階層になる所 (グリッド × 光源 × 値の名前) は、1 階層目のオブジェクトが自分の記録を 1 つ持つ。
 *
 * @internal
 */
export class OnceRecord {

    private readonly _marks = new WeakMap<object, { strings?: Set<string>, objects?: WeakSet<object> }>();


    /**
     * key について id を記録する
     *
     * @param key  1 回の単位にするオブジェクト (ノード、tileset、Viewer、光源など)
     * @param id   key の中で問題を見分ける値 (feature の名前、光源、マテリアルのクラスなど)
     * @return 初めての id なら `true`。記録済みなら `false`
     */
    mark( key: object, id: string | object ): boolean
    {
        let marks = this._marks.get( key );
        if ( marks === undefined ) {
            marks = {};
            this._marks.set( key, marks );
        }
        if ( typeof id === "string" ) {
            const strings = ( marks.strings ??= new Set() );
            if ( strings.has( id ) ) return false;
            strings.add( id );
        }
        else {
            const objects = ( marks.objects ??= new WeakSet() );
            if ( objects.has( id ) ) return false;
            objects.add( id );
        }
        return true;
    }


    /**
     * {@link mark} の通知済みの記録を 1 件削除する。有効に戻った値が再び無効になったときに通知できるようにする。
     */
    forget( key: object, id: string | object ): void
    {
        const marks = this._marks.get( key );
        if ( marks === undefined ) return;
        if ( typeof id === "string" ) {
            marks.strings?.delete( id );
        }
        else {
            marks.objects?.delete( id );
        }
    }

}


const _once = new OnceRecord();


/**
 * 同じ問題を 1 回だけ知らせるために、key について id を記録する ({@link OnceRecord.mark})
 *
 * 初めての id なら記録して `true` を返す。エラーを作らずに判定できるので、
 * 描画のたびに通る所は `if ( markOnce( … ) ) log( new MaprayError( … ) )` と書く。
 *
 * @internal
 */
export function markOnce( key: object, id: string | object ): boolean
{
    return _once.mark( key, id );
}


/**
 * {@link markOnce} の記録を 1 つ消す ({@link OnceRecord.forget})
 *
 * @internal
 */
export function forgetOnce( key: object, id: string | object ): void
{
    _once.forget( key, id );
}


/**
 * 同じ code と feature の問題を、key ごとに 1 回だけログに出す
 *
 * `markOnce( key, code と feature )` の短い書き方。呼ぶたびに `error` を作るので、描画のたびに通る所では {@link markOnce} を使う。
 *
 * @param key    1 回の単位にするオブジェクト
 * @param error  出す問題
 * @param log    出力先
 *
 * @internal
 */
export function logOnce( key: object, error: MaprayError, log: MaprayError.Handler ): void
{
    // markOnce に直接渡す id は改行を含まないので、この id と重ならない
    if ( markOnce( key, error.code + "\n" + ( error.feature ?? "" ) ) ) {
        log( error );
    }
}
