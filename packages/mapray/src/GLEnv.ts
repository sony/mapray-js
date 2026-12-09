import FrameTextures from "./FrameTextures";
import Device from "./gpu/Device";
import WebGL2Device from "./gpu/webgl2/WebGL2Device";
import { MaprayError, LogCode } from "./MaprayError";


/**
 * WebGL の環境
 *
 * 接続したデバイス ({@link GLEnv.attachDevice}) と、WebGL2 のときはそのコンテキストに関連する
 * 情報を提供する。
 *
 * `glenv` が `GLEnv` インスタンスのとき、`glenv.context` により
 * `WebGL2RenderingContext` インタフェースを得ることができる。
 *
 * @internal
 */
class GLEnv {

    private _canvas: HTMLCanvasElement;

    /**
     * GPU デバイス
     *
     * WebGL2 のときは、デバイスが取得した `webgl2` コンテキストをこのクラスと共有する ({@link context})。
     * {@link attachDevice} で接続するまで、`invalid_state` の {@link MaprayError} を投げる。
     *
     * @internal
     */
    get device(): Device
    {
        if ( this._device === null ) {
            throw new MaprayError( LogCode.INVALID_STATE, "the GPU device is not ready yet; wait for Viewer.init_promise before creating GPU resources" );
        }
        return this._device;
    }


    /**
     * {@link device} を取得できるか
     *
     * @internal
     */
    get has_device(): boolean { return this._device !== null; }


    /**
     * どちらのバックエンドで描くか
     *
     * WebGPU のデバイスが取れなかったときも、要求されたバックエンドを返す。
     *
     * @internal
     */
    get backend(): Device.Backend { return this._backend; }


    /**
     * バックエンドが読むシェーダの言語 (WebGL2 は GLSL、WebGPU は WGSL)
     *
     * デバイスを接続する前も読める。
     *
     * @internal
     */
    get shader_language(): Device.ShaderLanguage { return Device.shaderLanguageOf( this._backend ); }


    /**
     * WebGL2 でだけ使える機能を WebGPU で使ったときに例外を投げる
     *
     * エラーを出さずに無視すると絵が変わった理由が分からなくなるので例外にする。
     *
     * @param what   - 使えない機能。例外の文の主語になる
     * @param reason - WebGPU で使えない理由。例外の文の 2 文目になる
     *
     * @throws Error  WebGPU のとき
     *
     * @internal
     */
    assertWebGL2Only( what: string, reason: string ): void
    {
        if ( this.backend !== Device.Backend.WEBGL2 ) {
            throw GLEnv.webgl2OnlyError( what, reason );
        }
    }


    /**
     * WebGL2 でだけ使える機能を WebGPU で使ったときの例外を作る
     *
     * 投げるときにだけ呼ぶ。判定は呼び手が書く。
     *
     * @param what   - 使えない機能。例外の文の主語になる
     * @param reason - WebGPU で使えない理由。例外の文の 2 文目になる
     *
     * @internal
     */
    static webgl2OnlyError( what: string, reason: string ): Error
    {
        return new Error( `mapray: ${what} is not available on the WebGPU backend. ${reason}` );
    }


    /**
     * WebGL2 専用のデバイス
     *
     * `framebuffers`、`render_state`、`vertex_attribs` の状態はこのデバイスが管理する。
     *
     * @internal
     */
    get webgl2_device(): WebGL2Device
    {
        if ( this._backend !== Device.Backend.WEBGL2 ) {
            throw GLEnv.webgl2OnlyError( "glenv.webgl2_device", "Read glenv.device for the device of either backend." );
        }
        return this.device as WebGL2Device;
    }


    /**
     * `WebGL2RenderingContext` インタフェースを取得
     *
     * WebGPU のときは例外を投げる。
     */
    get context(): GLEnv.CustomWebGL2RenderingContext
    {
        if ( this._backend !== Device.Backend.WEBGL2 ) {
            // 触った名前を言う。「WebGL2 専用」だけでは毎フレーム出る例外の出所を追えない
            throw GLEnv.webgl2OnlyError( "glenv.context", "The canvas has no WebGL2RenderingContext." );
        }
        return this.webgl2_device.context as GLEnv.CustomWebGL2RenderingContext;
    }


    /** `OES_element_index_uint`。WebGPU では `null` */
    get OES_element_index_uint(): OES_element_index_uint | null { return this._gl_extensions?.OES_element_index_uint ?? null; }

    /** `EXT_texture_filter_anisotropic` (接頭辞つきの名前を含む)。WebGPU では `null` */
    get EXT_texture_filter_anisotropic(): EXT_texture_filter_anisotropic | null { return this._gl_extensions?.EXT_texture_filter_anisotropic ?? null; }

    /** `EXT_color_buffer_float`。WebGPU では `null` */
    get EXT_color_buffer_float(): EXT_color_buffer_float | null { return this._gl_extensions?.EXT_color_buffer_float ?? null; }

    /**
     * RGBA16F を描画可能なカラーアタッチメントにするための拡張。WebGPU では `null`
     *
     * iOS/iPadOS Safari は {@link EXT_color_buffer_float} (FP32 レンダーターゲット) を
     * 公開しない代わりにこちらを公開する。これを取得しないと HDR パイプライン・大気 LUT の
     * RGBA16F FBO が framebuffer-incomplete になる。
     */
    get EXT_color_buffer_half_float(): EXT_color_buffer_half_float | null { return this._gl_extensions?.EXT_color_buffer_half_float ?? null; }

    /** `WEBGL_compressed_texture_s3tc` (接頭辞つきの名前を含む)。WebGPU では `null` */
    get WEBGL_compressed_texture_s3tc(): WEBGL_compressed_texture_s3tc | null { return this._gl_extensions?.WEBGL_compressed_texture_s3tc ?? null; }

    /** `WEBGL_compressed_texture_s3tc_srgb`。WebGPU では `null` */
    get WEBGL_compressed_texture_s3tc_srgb(): WEBGL_compressed_texture_s3tc_srgb | null { return this._gl_extensions?.WEBGL_compressed_texture_s3tc_srgb ?? null; }

    /** `WEBGL_compressed_texture_etc`。WebGPU では `null` */
    get WEBGL_compressed_texture_etc(): WEBGL_compressed_texture_etc | null { return this._gl_extensions?.WEBGL_compressed_texture_etc ?? null; }

    /** WebGL2 のデバイスが取得した拡張。WebGPU では、デバイスを接続する前も後も `null` */
    private get _gl_extensions(): WebGL2Device.Extensions | null { return this._device instanceof WebGL2Device ? this._device.extensions : null; }

    private readonly _backend: Device.Backend;


    private _device: Device | null;

    /**
     * フレームのテクスチャの表。描画の記録 (`DrawRecorder`) がフレームのグループを取得する
     * @internal
     */
    readonly frame_textures = new FrameTextures();


    /**
     * WebGL ステートキャッシュ (デバイスの差分トラッカー) を無効化する。無効化後の設定時は必ず WebGL API が発行される。
     *
     * アプリケーション側で継承したカスタムマテリアルやコールバック関数では、`context` の WebGL API が直接呼び出される可能性がある。
     * その場合、キャッシュと WebGL の実ステートが不整合になり、冗長呼び出しの省略によって以降のエンジン描画でテクスチャ欠落などが発生する。
     * これを防ぐため、フレーム描画の開始時およびアプリケーション側のコードが実行されうる箇所の前後で呼び出す。
     */
    invalidateStateCache(): void
    {
        // WebGPU は状態をパイプラインが運び、捨てる記録が無い
        if ( this._backend !== Device.Backend.WEBGL2 ) return;
        this.webgl2_device.invalidateStateTracking();
    }


    /**
     * マテリアルを呼び出す前後で、ステートキャッシュを無効にする。
     *
     * 組み込みマテリアル ({@link Material.is_builtin}) はWebGL の VAO、divisor、uniform ブロックのバインドポイントを直接変更しないため、それらをキャッシュに残す。
     * アプリのマテリアルでは {@link invalidateStateCache} と同様にキャッシュをすべて無効にする。
     *
     * @internal
     */
    invalidateStateCacheAround( builtin: boolean ): void
    {
        if ( !builtin ) {
            this.invalidateStateCache();
            return;
        }
        this.invalidateStateCacheForBuiltin();
    }


    /**
     * 組み込みマテリアルが変更しない divisor、VAO、uniform ブロックのバインドポイントを除き、ステートキャッシュを無効にする。
     *
     * @internal
     */
    invalidateStateCacheForBuiltin(): void
    {
        if ( this._backend !== Device.Backend.WEBGL2 ) return;
        this.webgl2_device.invalidateStateTracking( true );
    }


    /**
     * ステートキャッシュを介さずに WebGL を直接呼び出す描画を実行する。
     *
     * 描画前にサンプラのバインドを解除し、描画後に {@link invalidateStateCacheForBuiltin} でキャッシュを無効にする。
     * (中は mapray の経路だけなので、divisor・VAO・uniform ブロックのバインドポイントの記録は残す)。
     *
     * @param body - `context` を受け取って生の GL で状態を立て、描く処理
     *
     * @throws Error  WebGPU のとき ({@link webgl2_device})
     *
     * @internal
     */
    withLegacyState( body: ( gl: GLEnv.CustomWebGL2RenderingContext ) => void ): void
    {
        // サンプラはテクスチャ側の設定に勝つので、バインドしたまま入ると GL を直接呼ぶ描画が前のマテリアルのフィルタでサンプリングする
        this.webgl2_device.sampler_cache.unbindAll();
        try {
            body( this.context );
        }
        finally {
            // 独自の点群マテリアルを実行する場合は、呼び出し元が前後でステートキャッシュ全体を無効にする。
            this.invalidateStateCacheForBuiltin();
        }
    }

    /**
     * デバイスは {@link attachDevice} で接続する。
     *
     * @param canvas  レンダリングターゲットとするキャンバス
     * @param backend どちらのバックエンドで描くか
     */
    constructor( canvas: HTMLCanvasElement,
                 backend: Device.Backend = Device.Backend.WEBGL2 )
    {
        this._canvas  = canvas;
        this._backend = backend;
        this._device  = null;
    }


    /**
     * デバイスを接続する
     *
     * WebGL2 は `Viewer` のコンストラクタが、WebGPU は取得が非同期なので `Viewer.init()` が待ってから呼ぶ。
     *
     * @internal
     */
    attachDevice( device: Device ): void
    {
        if ( this._device !== null || device.backend !== this._backend ) {
            throw new Error( "mapray: attachDevice needs a " + this._backend + " GLEnv without a device" );
        }
        this._device = device;
    }


    /**
     * レンダリングターゲットとするキャンバス
     */
    get canvas(): HTMLCanvasElement { return this._canvas; }


    /**
     * RGBA16F テクスチャをカラーアタッチメントとして描画できるか ({@link Device.supports_hdr_render_target})
     *
     * @internal
     */
    get supports_hdr_render_target(): boolean { return this.device.supports_hdr_render_target; }


    /**
     * VertexAttribの有効・無効の切り替えを一括で行います
     *
     * この関数は、前回の設定状況を保持し必要最低限の処理のみを行うように動作します。
     *
     * 通常は、下記関数を直接呼び出す代わりにこの関数を利用してください。
     * - `gl.enableVertexAttribArray( location );`
     * - `gl.disableVertexAttribArray( location );`
     *
     * @param required_locations 有効にするlocation番号（昇順）
     */
    enableAndDisableVertexAttribArray( required_locations: GLuint[] ) {
        this.webgl2_device.vertex_attribs.set( required_locations );
    }
}



namespace GLEnv {



type OmitMembers = (
    "enableVertexAttribArray" |
    "disableVertexAttribArray" |
    "vertexAttribDivisor" |
    "bindVertexArray"
);


export type CustomWebGL2RenderingContext = Omit<WebGL2RenderingContext, OmitMembers> & {

    /**
     * @deprecated GLEnv.enableAndDisableVertexAttribArray() を使ってください。
     */
    enableVertexAttribArray( index: GLuint ): string;

    /**
     * @deprecated GLEnv.enableAndDisableVertexAttribArray() を使ってください。
     */
    disableVertexAttribArray( index: GLuint ): string;

    /**
     * @deprecated divisor は mapray が追跡しているので、直接設定しないでください。
     */
    vertexAttribDivisor( index: never, divisor: never ): void;

    /**
     * @deprecated 頂点配列オブジェクトのバインドは mapray が追跡しているので、直接バインドしないでください。
     */
    bindVertexArray( array: never ): void;
}



} // namespace GLEnv



export default GLEnv;
