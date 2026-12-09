import HTTP from "./HTTP";
import Dom from "./util/Dom";
import CredentialMode from "./CredentialMode";
import { MaprayError, LogCode } from "./MaprayError";



/**
 * リソースを表現するクラスです。
 * URLやキャッシュ、クラウドサービス等、各種リソースへのアクセス（認証処理含む）を同一インターフェースで提供することを目的とした抽象クラスです。
 *
 * 基本機能:
 *
 * - コンストラクタ等によりあらかじめURLやデータの位置を示すプロパティを設定
 * - load() によりメインリソースを読み込む
 * - loadSubResource(url) によりサブリソースを読み込む
 * - resolveResource(url) により、関連リソースを作成する。
 *
 * Filter:
 *
 * - loadSubResourceSupported(url) により、サブリソースを読み込むことができるか判定する
 * - resolveResourceSupported(url) により、関連リソースを作成できるか判定する
 * - Resource.setFilter(filter) により、上記判定を行うフィルタを設定する
 * - Resource.setFallbackResource(resource) により、このリソースが処理できない場合に、処理を代替するリソースを指定する
 * - URLResource.resolveResource(url) で作成した関連リソースには、作成した時点のフィルタとフォールバックリソースを写す
 *
 * デフォルトの動作は、フィルタは全ての url を許可し `fallback_resource` は指定されていない。
 *
 * 派生クラスでの実装:
 * - サブリソースの取得処理は `_loadSubResource(url, options)` に実装する。
 * - フィルタ処理は基底クラスの `loadSubResource(url)` が担い、検証を通過した URL のみを `_loadSubResource` に渡す。
 *   `loadSubResource` をオーバーライドするとフィルタが無効化されるため、オーバーライドしてはならない。
 *
 * セキュリティ上の注意:
 * デフォルトのフィルタは URL を制限しない。タイルセット JSON やシーンファイルなど、
 * 外部データが URL を指定する経路では、悪意あるデータによって任意のホストへリクエストが送信され、
 * 社内ネットワークの走査といった踏み台攻撃に悪用される恐れがある。
 * 信頼できないデータを扱うアプリケーションは、{@link Resource.setFilter} で許可するオリジンを明示すること。
 * （※後方互換性を維持し、既存環境の動作破損を防ぐため、デフォルトは「全許可」としている）
 * 標準のプロバイダは cloud info などから resolveResource() でリソースを差し替えるので、Resource を自作する場合は、
 * resolveResource() で作成したリソースに `_inheritFilter()` でフィルタとフォールバックを写すこと。
 *
 */
abstract class Resource {

    protected _filter: Resource.FilterFunc = DEFAULT_FILTER;

    private _fallback_resource?: Resource;


    /**
     * リソースを読み込みます。
     */
    async load( options: Resource.Option = {} ): Promise<any> {
        throw new Error( "Not Implemented" );
    }

    /**
     * Jsonリソースを読み込みます。
     */
    async loadAsJson( options: Resource.Option = {} ): Promise<object> {
        return await this.load({ ...options, type: Resource.Type.JSON }) as object;
    }

    /**
     * バイナリリソースを読み込みます。
     */
    async loadAsBinary( options: Resource.Option = {} ): Promise<ArrayBuffer> {
        return await this.load({ ...options, type: Resource.Type.BINARY }) as ArrayBuffer;
    }

    /**
     * イメージリソースを読み込みます。
     */
    async loadAsImage( options: Resource.Option = {} ): Promise<HTMLImageElement> {
        return await this.load({ ...options, type: Resource.Type.IMAGE }) as HTMLImageElement;
    }

    /**
     * テキストリソースを読み込みます。
     */
    async loadAsText( options: Resource.Option = {} ): Promise<string> {
        return await this.load({ ...options, type: Resource.Type.TEXT }) as string;
    }


    /**
     * リソースの読み込みをキャンセルできる場合はキャンセルします。
     */
    cancel() {
    }

    loadSubResourceSupported( url: string ): boolean {
        // パフォーマンスを優先するため相対パスは無条件で許可する
        if ( Dom.isSafeRelativeUrl( url ) ) {
            return true;
        }
        return this._filter( this._resolveUrlForFilter( url ) );
    }

    /**
     * フィルタに渡す url。基準の url を持つ派生クラスは、実際に要求する url に直して返す。
     *
     * @internal
     */
    protected _resolveUrlForFilter( url: string ): string {
        return url;
    }

    /**
     * サブリソースを読み込みます。
     *
     * {@link loadSubResourceSupported} が許可した url は {@link _loadSubResource} へ渡す。
     * 許可しない url はフォールバックリソースの loadSubResource に委ね、
     * フォールバックリソースが無ければ例外を投げる。
     * @param url     URL
     * @param options
     * @return `options.type` に応じた型で返却されます。
     * @see {@link loadSubResourceSupported}
     */
    async loadSubResource( url: string, options: Resource.Option = {} ): Promise<any> {
        if ( this.loadSubResourceSupported( url ) ) {
            return await this._loadSubResource( url, options );
        }
        else if ( this._fallback_resource ) {
            return await this._fallback_resource.loadSubResource( url, options );
        }
        else {
            throw new Error( "Cannot load sub url: " + url );
        }
    }

    /**
     * サブリソースを取得する。サブリソースを持つ派生クラスが実装する。
     *
     * {@link loadSubResource} がフィルタを通した url だけが渡されるので、ここでフィルタを掛け直す必要はない。
     * このクラスでの実装は例外を投げる。
     * @param url  URL (相対 url はこのリソースを基準に解決する)
     * @param options
     * @return `options.type` に応じた型
     */
    protected async _loadSubResource( url: string, options: Resource.Option ): Promise<any> {
        throw new Error( "Not Supported" );
    }

    /**
     * Jsonリソースを読み込みます。
     */
    async loadSubResourceAsJson( url: string, options: Resource.Option = {} ): Promise<object> {
        return await this.loadSubResource( url, { ...options, type: Resource.Type.JSON } ) as object;
    }

    /**
     * バイナリリソースを読み込みます。
     */
    async loadSubResourceAsBinary( url: string, options: Resource.Option = {} ): Promise<ArrayBuffer> {
        return await this.loadSubResource( url, { ...options, type: Resource.Type.BINARY } ) as ArrayBuffer;
    }

    /**
     * イメージリソースを読み込みます。
     */
    async loadSubResourceAsImage( url: string, options: Resource.Option = {} ): Promise<HTMLImageElement> {
        return await this.loadSubResource( url, { ...options, type: Resource.Type.IMAGE } ) as HTMLImageElement;
    }

    /**
     * テキストリソースを読み込みます。
     */
    async loadSubResourceAsText( url: string, options: Resource.Option = {} ): Promise<string> {
        return await this.loadSubResource( url, { ...options, type: Resource.Type.TEXT } ) as string;
    }


    /**
     * 関連リソース(url)を作成可能かを判定します。
     */
    resolveResourceSupported( url: string ): boolean {
        return this._filter( this._resolveUrlForFilter( url ) );
    }

    /**
     * 関連リソースを読み込みます。
     *
     * 作成したリソースにこのリソースのフィルタ ({@link setFilter}) とフォールバックリソース
     * ({@link setFallbackResource}) を引き継ぐかは、具象クラスが決める。
     *
     * このクラスでの実装は例外を投げる。フォールバックリソースへの委託は safeResolveResource が行う。
     *
     * @see {@link resolveResourceSupported}
     */
    resolveResource( url: string ): Resource {
        throw new Error( "Not Supported" );
    }

    /**
     * 関連リソースを作成する。このリソースのフィルタが拒否した url はフォールバックリソースに委託する
     *
     * @throws MaprayError  フィルタが拒否し、フォールバックリソースも無い場合。`code` は {@link LogCode.REJECTED_URL}
     *
     * @internal
     */
    safeResolveResource( url: string ): Resource {
        return this._safeResolveResource( url, null );
    }

    /**
     * {@link safeResolveResource} と同じく解決し、フォールバックリソースが解決したかを添えて返す
     *
     * 経路を {@link resolveResourceSupported} で別に判定すると、状態を持つフィルタでは解決した経路と食い違う。
     *
     * @throws MaprayError  フィルタが拒否し、フォールバックリソースも無い場合。`code` は {@link LogCode.REJECTED_URL}
     *
     * @internal
     */
    safeResolveResourceRoute( url: string ): { resource: Resource; fallback: boolean } {
        const route = { resource: this as Resource, fallback: false };
        route.resource = this._safeResolveResource( url, route );
        return route;
    }

    /**
     * @param route  フォールバックリソースが解決したとき `fallback` を true にする。null なら何もしない
     *
     * @internal
     */
    private _safeResolveResource( url: string, route: { fallback: boolean } | null ): Resource {
        if ( this.resolveResourceSupported( url ) ) {
            return this.resolveResource( url );
        }
        else if ( this._fallback_resource ) {
            if ( route !== null ) {
                route.fallback = true;
            }
            return this._fallback_resource.resolveResource( url );
        }
        else {
            throw new MaprayError( LogCode.REJECTED_URL, "Cannot resolve url: " + url );
        }
    }

    /**
     * このリソースにおいて、サブリソースの読み込みおよび関連リソースの作成が可能な url であるかを判別する filter を設定します。
     *
     * URLResource では、フィルタは transform を掛ける前の url を、fetch が要求する形に正規化して受け取る。
     * 相対 url は絶対 url に、ホストは小文字になり、`..` は畳まれ、既定のポートは消え、非 ASCII 文字の
     * percent-encode だけは戻る。文字列は前方一致で比べ、http / https の接頭辞だけ同じ規則で正規化する
     * (ホストだけなら末尾に `/` が付く)。`"/data/"` のような相対の接頭辞は、URLResource では一致しない。
     *
     * @see {@link resolveResourceSupported}
     */
    setFilter( filter: Resource.Filter ) {
        if ( typeof filter === "string" ) {
            // 片方だけ正規化すると、url を正規化せずに渡す自作の Resource で一致しない
            const normalize = ( url: string ) => _decodeNonAsciiPercentEncoding( _normalizeHttpUrl( url ) );
            const prefix = normalize( filter );
            this._filter = url => normalize( url ).startsWith( prefix );
        }
        else if ( filter instanceof RegExp ) {
            this._filter = url => filter.test( url );
        }
        else {
            this._filter = filter;
        }
    }

    /**
     * このリソースが読むデータが、Mapray Cloud (CloudApi が信頼する宛先) から来るか
     *
     * データの中の出典のうち、画面の表示を変える設定 ({@link mapray.Attribution.Json.logo_display}) は、
     * これが真のリソースから読んだときだけ使う。
     * @internal
     */
    isFromMaprayCloud(): boolean
    {
        return false;
    }

    /**
     * フォールバックリソースを設定します。
     *
     * このリソースで処理できない url については、フォールバックリソースによって処理されます。
     *
     * @see {@link resolveResourceSupported}
     */
    setFallbackResource( resource?: Resource ) {
        this._fallback_resource = resource;
    }

    /**
     * このリソースのフィルタとフォールバックリソースを、{@link resolveResource} で作成したリソースに設定する
     */
    protected _inheritFilter( resource: Resource ): Resource {
        resource._filter = this._filter;
        resource._fallback_resource = this._fallback_resource;
        return resource;
    }

    /**
     * リソースのテキスト表現
     */
    toString() {
        return "Resource";
    }
}


/**
 * 既定フィルタ: url を一切制限しない。
 *
 * データ由来の url (タイルセット JSON の content.uri など) もそのまま通るので、
 * 信頼できないデータを読むアプリは {@link Resource.setFilter} で絞ること。
 * 既定を「同一オリジンのみ」に変えると既存アプリの外部 CDN 参照が壊れる。
 */
const DEFAULT_FILTER: Resource.FilterFunc = url => true;


/** フィルタに渡す前に正規化する絶対 url のスキーム */
const HTTP_URL_PATTERN = /^https?:/i;

/** WHATWG URL が url の先頭から除く C0 制御文字と空白 (スキームの判定には先頭だけ要る) */
// eslint-disable-next-line no-control-regex
const URL_LEADING_SPACES = /^[\u0000-\u0020]+/;


/** fetch が相対参照の基準にする url */
function _documentBaseUrl(): string | undefined
{
    if ( typeof document !== "undefined" ) {
        return document.baseURI;
    }
    return typeof location !== "undefined" ? location.href : undefined;
}


/**
 * http / https の url を、fetch が要求する形に正規化する
 *
 * "https://example.com" のままだと {@link Dom.getBaseUrl} が "https://" を返し、相対パスが別のホストを指す。
 */
function _normalizeHttpUrl( url: string ): string
{
    // URL は前後の空白・制御文字と途中のタブ・改行を消してからスキームを読む。消さずに判定すると、" https://host" を
    // 正規化せずに残し、基底が " https://" になる
    if ( !HTTP_URL_PATTERN.test( url.replace( URL_LEADING_SPACES, "" ).replace( /[\t\n\r]/g, "" ) ) ) {
        return url;
    }
    try {
        return new URL( url, _documentBaseUrl() ).href;
    }
    catch {
        return url;
    }
}


/**
 * url の基底を、綴りを変えずに取り出す (正規化すると、transform が受け取る綴りがルートの url と食い違う)
 *
 * URL パーサは http / https の `\` を `/` と読むので、`\` でも切る。`/` だけで切ると "https://host/data\a.json" の基底が
 * "https://host/" になり、相対パスが許可したディレクトリの外を指す。パスの無い "https://host" は正規化してから切る
 */
function _getBaseUrl( url: string ): string
{
    const stripped = url.replace( URL_LEADING_SPACES, "" ).replace( /[\t\n\r]/g, "" );
    if ( Dom.isAbsoluteUrl( stripped ) && !HTTP_URL_PATTERN.test( stripped ) ) {
        return Dom.getBaseUrl( url );
    }
    // 置き換えても長さは変わらないので、区切りの位置だけを写しで求める
    const base_url = Dom.getBaseUrl( url.replace( /\\/g, "/" ) );
    return base_url.endsWith( "//" ) ? Dom.getBaseUrl( _normalizeHttpUrl( url ) ) : url.slice( 0, base_url.length );
}


/**
 * 非 ASCII 文字の percent-encode だけを戻す
 *
 * ASCII まで戻すと、"%252e" が "%2e" になり、url を解析し直す関数のフィルタが `..` と読む。
 */
function _decodeNonAsciiPercentEncoding( href: string ): string
{
    return href.replace( /(?:%[89A-Fa-f][0-9A-Fa-f])+/g, sequence => {
        try {
            return decodeURIComponent( sequence );
        }
        catch {
            // 壊れたバイトを含む列は、正しい部分も含めてそのまま残す
            return sequence;
        }
    } );
}


/**
 * リクエストヘッダを伴う Resource.TransformResult かを判定する
 */
function hasRequestHeaders( tr: Resource.TransformResult ): boolean
{
    if ( tr.headers === undefined ) {
        return false;
    }
    if ( tr.headers instanceof Headers ) {
        return !tr.headers.keys().next().done;
    }
    return Object.keys( tr.headers ).length > 0;
}


/**
 * IMAGE 用の Resource.TransformResult から fetch 用の資格情報を解決する
 */
function resolveImageCredentials( tr: Resource.TransformResult ): Resource.TransformResult
{
    if ( tr.credentials !== undefined || tr.crossOrigin !== "use-credentials" ) {
        return tr;
    }
    return { ...tr, credentials: CredentialMode.INCLUDE };
}


namespace Resource {


export interface Option {
    /**
     * 返却するタイプを指定します。
     */
    type?: Resource.Type;

    /**
     *
     */
    transform?: Resource.TransformCallback;

    /**
     *
     */
    signal?: AbortSignal;
}



/**
 * リソース要求変換関数
 *
 * リソースのリクエスト時に URL などを変換する関数の型である。
 *
 * ```ts
 * function( url, type ) {
 *     return {
 *         url:         url,
 *         credentials: mapray.CredentialMode.SAME_ORIGIN,
 *         headers: {
 *             'Header-Name': 'Header-Value'
 *         }
 *     };
 * }
 * ```
 *
 * @param  url   変換前のリソース URL
 * @param  type  リソースの種類
 * @return       変換結果を表すオブジェクト
 */
export type TransformCallback = ( url: string, type: any ) => Resource.TransformResult;


/**
 * @todo
 */
export type FilterFunc = ( url: string ) => boolean;


/**
 * @todo
 */
export type Filter = FilterFunc | string | RegExp;



/**
 * リソース要求変換関数の変換結果
 *
 * 関数型 [@link Loader.TransformCallback} の戻り値のオブジェクト構造である。
 */
export interface TransformResult {
    /**
     * 変換後のリソース URL
     */
    url: string;

    /**
     * クレデンシャルモード
     */
    credentials?: CredentialMode;

    /**
     * クロスオリジン IMAGE Type時に利用されます。
     */
    crossOrigin?: "use-credentials" | "anonymous";

    /**
     * リクエストに追加するヘッダーの辞書 (キーがヘッダー名、値がヘッダー値)
     */
    headers?: object;
}



export function defaultTransformCallback( url: string, type: Resource.Type ) {
    return { url: url };
}



/**
 * リソースの種類
 */
export enum Type {

    /**
     * JSON
     */
    JSON,

    /**
     * バイナリ(ArrayBuffer)
     */
    BINARY,

    /**
     * 画像（Image）
     */
    IMAGE,

    /**
     * テキスト
     */
    TEXT,
};



/**
 * Concat
 */
export function concat( ...resources: Resource[] ) {
    const len = resources.length - 1;
    for ( let i=0; i<len; i++ ) {
        resources[i].setFallbackResource( resources[i+1] );
    }
    return resources[0];
}



}
// namespace Resource



/**
 * HTTPサーバなどで配信されるリソースを表現します。
 * ベースとなるリソースがサブリソースを持つようなリソースを想定したクラスです。
 *
 * 例としてhtmlの場合について説明します。
 * htmlファイルは画像やcssなど様々なサブリソースを持つことができます。
 * htmlファイルをベースとなるリソースと呼び、それ以外のファイルをサブリソースと呼びます。
 * サブリソースはベースとなるリソースからの相対パスで表現されることや、絶対パスで表現されることがあります。
 * また、htmlファイルには、別のhtmlファイルへのリンクが記述されることがあり、別のhtmlファイルはさらに画像やcssなどのファイルを持ちます。
 * このクラスは上記のような状況を表現することができます。
 *
 * - {@link load} はベースとなるリソースの内容を読み込みます。
 * - {@link loadSubResource} は、ベースとなるリソースからの相対パスを指定してサブリソースの内容を読み込みます（絶対パスを指定すると指定したURLへ直接アクセスします）。
 * - {@link resolveResource} は、別のhtmlファイルへのリンクをたどるような状況を表現する場合に利用します。相対パスや絶対パスを指定すると、新たな Resource を得ることができます。
 *
 * 下記に使用例を示します。
 * ```ts
 * // https://.../test.html を起点とするリソースを定義します。
 * const resource = new URLResource("https://.../test.html");
 * // test.html の内容を読み込みます。
 *
 * const html = await resource.load({ type: Resource.ResourceType.TEXT });
 * // test.html と同一パスにある画像を読み込みます。
 *
 * const image = await resource.loadSubResource("image.png",
 *   { type: Resource.ResourceType.IMAGE });
 *
 * // test.html からの相対パス(sub) にある 別のhtml(other.html) を起点とするリソースを定義します。
 * const otherResource = resource.resolveResource("sub/other.html");
 *
 * // other.htmlの内容を読み込みます。
 * const otherHtml = await otherResource.load({ type: Resource.ResourceType.TEXT });
 *
 * // other.htmlと同一パスにあるの画像を読み込みます。
 * const otherImage = await otherResource.loadSubResource("image.png",
 *   { type: Resource.ResourceType.IMAGE });
 * ```
 */
class URLResource extends Resource {

    private _url: string;

    private _base_url: string;

    private _type: Resource.Type;

    private _transform: Resource.TransformCallback;

    private _abort_ctrl: AbortController;

    /**
     * @param url
     * @param options
     */
    constructor( url?: string, options: Resource.Option = {} ) {
        super();
        if ( url ) {
            this._url = url;
            this._base_url = _getBaseUrl( url );
        }
        else {
            this._url = document.location.href;
            this._base_url = Dom.getBaseUrl( document.baseURI );
        }
        this._type = options.type || Resource.Type.JSON;
        this._transform = options.transform || Resource.defaultTransformCallback;
        this._abort_ctrl = new AbortController();
    }

    /**
     * リソースのurl
     */
    get url(): string {
        return this._url;
    }

    /**
     * このリソースを読み込みます。
     * @param options
     */
    override async load( options: Resource.Option = {} ): Promise<any> {
        return await this._loadURLResource( this._url, options.type || this._type, options );
    }

    /**
     * リソースの読み込みをキャンセルします。
     */
    cancel() {
        this._abort_ctrl.abort();
    }

    /**
     * 読み込み・関連リソースの作成・フィルタに渡す url は、必ずここで解決する (別々に解決すると要求先とずれる)
     */
    private _resolveRequestUrl( sub_url: string ): string {
        return Dom.resolveUrl( this._base_url, sub_url );
    }

    /**
     * fetch が要求するのと同じ url を返す (規則は {@link Resource.setFilter})
     *
     * @internal
     */
    protected override _resolveUrlForFilter( url: string ): string {
        if ( Dom.isAbsoluteUrl( url ) && !HTTP_URL_PATTERN.test( url ) ) {
            return url;
        }
        let href: string;
        try {
            // 基底 url が無いと、"https:host/a" (同じスキームなら相対参照) の解釈が fetch とずれる
            href = new URL( this._resolveRequestUrl( url ), _documentBaseUrl() ).href;
        }
        catch {
            // 解析できない url は fetch も要求できない (transform が書き換えない限り)
            return url;
        }
        return _decodeNonAsciiPercentEncoding( href );
    }

    protected override async _loadSubResource( sub_url: string, options: Resource.Option ): Promise<any> {
        return await this._loadURLResource( this._resolveRequestUrl( sub_url ), options.type, options );
    }

    /**
     * 関連リソースを読み込みます。
     * @param sub_url
     * @return
     * @throws MaprayError  フィルタが拒否した場合。`code` は {@link LogCode.REJECTED_URL}
     */
    override resolveResource( sub_url: string ): Resource {
        // safeResolveResource の事前判定とずれると、フォールバックに回らない
        if ( this.resolveResourceSupported( sub_url ) ) {
            return this._inheritFilter( new URLResource( this._resolveRequestUrl( sub_url ), {
                    transform: this._transform
            }) );
        }
        else {
            throw new MaprayError( LogCode.REJECTED_URL, "Cannot resolve url: " + sub_url );
        }
    }


    /**
     * @param url
     * @param type
     */
    private async _loadURLResource( url: string, type?: Resource.Type, options: Resource.Option = {} ) {
        const tr = this._transform( url, type );
        const is_image = type === Resource.Type.IMAGE;

        // Image の anonymous は same-origin のため、omit や任意のヘッダには fetch が必要
        if ( is_image && tr.credentials !== CredentialMode.OMIT && !hasRequestHeaders( tr ) ) {
            return await Dom.loadImage( tr.url, tr );
        }

        const http_option = this._make_fetch_params( is_image ? resolveImageCredentials( tr ) : tr ) || {};
        if ( options.signal ) http_option.signal = options.signal;

        const response = await HTTP.get( tr.url, undefined, http_option );
        if ( !response.ok ) throw new Error( response.statusText );

        return (
            type === Resource.Type.JSON   ? await response.json():
            type === Resource.Type.TEXT   ? await response.text():
            type === Resource.Type.BINARY ? await response.arrayBuffer():
            type === Resource.Type.IMAGE  ? await Dom.loadImage( await response.blob() ):
            response
        );
    }

    /**
     * fetch() の init 引数に与えるオブジェクトを生成
     */
    private _make_fetch_params( tr: Resource.TransformResult ): RequestInit {
        var init: RequestInit = {
            signal:      this._abort_ctrl.signal,
            credentials: tr.credentials || CredentialMode.SAME_ORIGIN,
        };

        if ( tr.headers ) {
            // @ts-ignore
            init.headers = tr.headers;
        }

        return init;
    }


    /**
     * ベースURLを基準とするリソースを作成する
     */
    static getBaseResource( options?: Resource.Option ): URLResource
    {
        return new URLResource( undefined, options );
    }


    override toString() {
        return "URLResource(" + this.url + ")";
    }
}



export { URLResource };
export default Resource;
