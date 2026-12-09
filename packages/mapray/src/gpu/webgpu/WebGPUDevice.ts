/**
 * WebGPU の環境
 *
 * `GPUDevice` とキャンバスの描画コンテキストを管理する。デバイスの取得には非同期の {@link WebGPUDevice.create} を使う。
 *
 * @internal
 */

import Device from "../Device";
import TextureFormat from "../TextureFormat";
import GpuBuffer from "../GpuBuffer";
import GpuTexture from "../GpuTexture";
import RenderPipeline from "../RenderPipeline";
import WebGPUBuffer from "./WebGPUBuffer";
import WebGPUTexture from "./WebGPUTexture";
import type WebGPUTextureView from "./WebGPUTextureView";
import WebGPUDynamicBuffers from "./WebGPUDynamicBuffers";
import WebGPUCanvasPresenter from "./WebGPUCanvasPresenter";
import WebGPUGpuTimings from "./WebGPUGpuTimings";
import WebGPUSamplerCache from "./WebGPUSamplerCache";
import WebGPUBindGroupCache from "./WebGPUBindGroupCache";
import type BindGroup from "../BindGroup";
import type BindGroupLayout from "../BindGroupLayout";
import RenderPass from "../RenderPass";
import type RenderPassEncoder from "../RenderPassEncoder";
import WebGPUBindGroup from "./WebGPUBindGroup";
import WebGPURenderPass from "./WebGPURenderPass";
import WebGPURenderPassEncoder from "./WebGPURenderPassEncoder";
import WebGPUMipmapGenerator from "./WebGPUMipmapGenerator";
import WebGPURenderPipeline from "./WebGPURenderPipeline";
import type ComputePassEncoder from "../ComputePassEncoder";
import type ComputePipeline from "../ComputePipeline";
import WebGPUComputePassEncoder from "./WebGPUComputePassEncoder";
import WebGPUComputePipeline from "./WebGPUComputePipeline";
import { captureValidation } from "./validationScope";


/** {@link WebGPUDevice.quantizeSampleCount} が保証するサンプル数。仕様上どのアダプタでも使える値だけ */
const WEBGPU_SAMPLE_COUNTS = [ 1, 4 ] as const;

/** `GPUSamplerDescriptor.maxAnisotropy` が受け付ける最大 */
const MAX_ANISOTROPY = 16;


/**
 * アダプタがサポートする場合に要求する機能と、対応する {@link Device.Feature}
 *
 * `indirect-first-instance` は、GpuLayer がコンピュートパスでまとめたインスタンスをグループごとの
 * `firstInstance` から描くために必要になる。WebGPU 専用の機能なので、共通の `Device.Feature` には含めない。
 * `depth32float-stencil8` は `TextureFormat.Format.DEPTH32F_STENCIL8` のテクスチャを作るのに要る。
 * `float32-filterable` は、R32F・RGBA32F のテクスチャのミップを線形フィルタで生成するのに要る。
 */
const OPTIONAL_FEATURES: readonly { name: GPUFeatureName, features: readonly Device.Feature[] }[] = [
    { name: "timestamp-query",          features: [ Device.Feature.TIMESTAMP_QUERY ] },
    { name: "indirect-first-instance",  features: [] },
    { name: "texture-compression-bc",   features: [ Device.Feature.TEXTURE_COMPRESSION_BC, Device.Feature.TEXTURE_COMPRESSION_BC_SRGB ] },
    { name: "texture-compression-etc2", features: [ Device.Feature.TEXTURE_COMPRESSION_ETC2 ] },
    { name: "depth32float-stencil8",    features: [] },
    { name: "float32-filterable",       features: [] },
];


class WebGPUDevice extends Device {

    /**
     * キャンバス描画でアンチエイリアスを使うときのサンプル数
     *
     * WebGPU のキャンバスは 1 サンプルしか持てないので、
     * 4 サンプルのカラーと深度に描き、パスの終了時にカラーをキャンバスへリゾルブする。
     */
    private static readonly _CANVAS_SAMPLE_COUNT = 4;

    /** GPU デバイス */
    readonly device: GPUDevice;

    /** キャンバスの描画コンテキスト */
    readonly context: GPUCanvasContext;

    /**
     * キャンバスのテクスチャフォーマット。`navigator.gpu.getPreferredCanvasFormat()` の値
     *
     * Firefox は `bgra8unorm` 以外のキャンバスを読み戻しで表示し、表示が次の送信か 100 ms のタイマーまで待たされる。
     */
    readonly canvas_format: GPUTextureFormat;

    /** サンプラーの共有キャッシュ */
    readonly sampler_cache: WebGPUSamplerCache;

    /** バインドグループのレイアウトのキャッシュ。`GPUBindGroup` の生成もここを通す */
    readonly bind_group_cache: WebGPUBindGroupCache;


    private constructor( canvas:        HTMLCanvasElement,
                         device:        GPUDevice,
                         context:       GPUCanvasContext,
                         canvas_format: GPUTextureFormat,
                         page_bytes:    number,
                         antialias:     Device.Antialias,
                         fit_canvas: ( max_canvas_dimension: number ) => void = () => {} )
    {
        super( canvas );

        this.device        = device;
        this.context       = context;
        this.canvas_format = canvas_format;
        this._canvas_texture_format = WebGPUDevice._canvasTextureFormat( canvas_format );

        // フレーム内の全パスで共有するため、クリアは Device.clearTargets() に任せる。
        // ステンシルは WebGL2 のコンテキスト属性 (stencil: true) に合わせる。
        // キャンバスへ 1 フレームに 1 回だけ描くブラウザは、マルチサンプルを使えないので FXAA にする
        const once = WebGPUDevice.presentsCanvasOnce();
        this._antialias = ( antialias === "msaa" && once ) ? "fxaa" : antialias;
        // FXAA は、代わりの描画先へ描いてから FXAA を掛けて写す。アンチエイリアスなしでも、1 回だけ描くブラウザではそのまま写す
        this._canvas_presenter = ( this._antialias === "fxaa" || once )
            ? new WebGPUCanvasPresenter( device, canvas_format, this._antialias === "fxaa" )
            : null;
        this._canvas_render_pass = new RenderPass( {
            color: [ { format: this._canvas_texture_format } ],
            depth_stencil: { format: TextureFormat.Format.DEPTH24_STENCIL8 },
            sample_count: this._antialias === "msaa" ? WebGPUDevice._CANVAS_SAMPLE_COUNT : 1,
        } );
        this._canvas_resolve_pass = new RenderPass( {
            color: [ { format: this._canvas_texture_format } ],
            sample_count: this._canvas_render_pass.sample_count,
        } );

        this._features = WebGPUDevice._buildFeatures( device.features );
        this._limits = Object.freeze( {
            max_texture_dimension_2d: device.limits.maxTextureDimension2D,
            max_canvas_dimension:     device.limits.maxTextureDimension2D,
            max_storage_buffer_size:  Math.min( device.limits.maxStorageBufferBindingSize, device.limits.maxBufferSize ),
            max_combined_textures:    Infinity,
            max_anisotropy:           MAX_ANISOTROPY,
        } );

        this.sampler_cache = new WebGPUSamplerCache( device );
        this.bind_group_cache = new WebGPUBindGroupCache( device );

        // 未送信のコンピュートパスが書き込んだ内容を使うため、ミップ生成はその後に記録する。
        this._mipmap_generator = new WebGPUMipmapGenerator( device, ( texture, retry ) => {
            if ( this._open_passes === 0 ) return this._encoder;
            // パスの最中に別のエンコーダで先に送ると、未送信のエンコーダの書き込みより前の内容からミップを作る
            if ( this._encoder_written.has( texture ) ) {
                this._deferred_mipmaps.push( retry );
                return false;
            }
            // キュー経由で書いたテクスチャは、別のエンコーダで先に送れば開いているパスからもミップが見える
            return null;
        } );

        this._dynamic_buffers = new WebGPUDynamicBuffers( device, {
            page_bytes,
            byte_alignment: device.limits.minUniformBufferOffsetAlignment,
        } );
        this._timings = new WebGPUGpuTimings( device, this._features.has( Device.Feature.TIMESTAMP_QUERY ) );

        this._encoder = null;
        fit_canvas( this._limits.max_canvas_dimension );
        this.configureCanvas();

        // WebGPU の検証エラーは例外として送出されない。利用者が onuncapturederror を設定しても
        // SDK 側で通知を受け取れるよう、イベントリスナーを登録する。
        this._uncaptured_error_handler = event => {
            const error = ( event as GPUUncapturedErrorEvent ).error;
            const kind = error instanceof GPUOutOfMemoryError ? Device.ErrorKind.OUT_OF_MEMORY
                : error instanceof GPUInternalError ? Device.ErrorKind.INTERNAL : Device.ErrorKind.VALIDATION;
            this.notifyError( error.message, kind );
        };
        device.addEventListener( "uncapturederror", this._uncaptured_error_handler );

        // `lost` はリスナーの有無によらず正しく返す。通知だけは setListener の後に送る (_watchLost)
        void device.lost.then( () => { this._lost = true; } );
    }


    /**
     * WebGPU API が利用可能かを調べる
     *
     * `navigator.gpu` はセキュアコンテキストでのみ利用できる。存在してもアダプタが見つからない場合があるため、
     * `true` でも {@link create} は失敗することがある。
     */
    static isSupported(): boolean
    {
        return typeof navigator !== "undefined" && !!navigator.gpu;
    }


    /**
     * アダプタを取得する。`navigator.gpu` が無い・アダプタが無いときは `null`
     *
     * @param power_preference - 電源の優先度 @defaultValue "high-performance"
     */
    static async requestAdapter( power_preference: GPUPowerPreference = "high-performance" ): Promise<GPUAdapter | null>
    {
        if ( !WebGPUDevice.isSupported() ) return null;
        return await navigator.gpu.requestAdapter( { powerPreference: power_preference } );
    }


    /**
     * アダプタが取得できるか。`requestAdapter()` が例外を投げたときも `false`
     *
     * `true` でもデバイスの取得 ({@link create}) が失敗することはある。
     */
    static async hasAdapter(): Promise<boolean>
    {
        try {
            return ( await WebGPUDevice.requestAdapter() ) !== null;
        }
        catch {
            return false;
        }
    }


    /**
     * キャンバスに描画するデバイスを取得する
     *
     * @param canvas  - レンダリングターゲットとするキャンバス
     * @param options - オプション
     *
     * @throws Error
     * WebGPU が使えないとき
     */
    static async create( canvas:  HTMLCanvasElement,
                         options: WebGPUDevice.Option = {} ): Promise<WebGPUDevice>
    {
        const resolved = Device.resolveOption( options );
        if ( !WebGPUDevice.isSupported() ) {
            throw new Error( "It doesn't appear your computer can support WebGPU." );
        }

        const adapter = await WebGPUDevice.requestAdapter( options.power_preference );
        if ( !adapter ) {
            throw new Error( "Failed to get a WebGPU adapter." );
        }

        const device = await adapter.requestDevice( {
            requiredFeatures: WebGPUDevice._buildRequiredFeatures( adapter.features ),
            requiredLimits: WebGPUDevice._buildRequiredLimits( adapter.limits ),
        } );

        // ここから先で失敗すると、取得した GPUDevice を誰も破棄しない
        const context = canvas.getContext( "webgpu" ) as GPUCanvasContext | null;
        if ( !context ) {
            device.destroy();
            throw new Error( "Failed to get a WebGPU canvas context." );
        }

        try {
            return new WebGPUDevice(
                canvas, device, context,
                navigator.gpu.getPreferredCanvasFormat(),
                resolved.uniform_page_bytes,
                resolved.antialias,
                resolved.fit_canvas );
        }
        catch ( error ) {
            device.destroy();
            throw error;
        }
    }


    /**
     * キャンバスの描画コンテキストを構成する
     *
     * キャンバスの寸法を変えた後に呼ぶ。
     *
     * @param alpha_mode - 合成モード。既定は WebGL2 のコンテキストの既定 (`alpha`・`premultipliedAlpha` が真) と同じで、
     *                     描画したアルファでページと合成する (`materialFinal` が書いた `alpha` も両方で同じ見え方になる)
     */
    configureCanvas( alpha_mode: GPUCanvasAlphaMode = "premultiplied" ): void
    {
        this.context.configure( {
            device: this.device,
            format: this.canvas_format,
            alphaMode: alpha_mode,
            // 水面のコピー (SnapshotPipeline) がキャンバス直描画の色を読む
            usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
        } );
    }


    /**
     * キャンバスの代わりのテクスチャへ描き、フレームの最後に 1 回だけキャンバスへ出力するか ({@link WebGPUCanvasPresenter})
     *
     * WebKit (Safari と、iOS・iPadOS のすべてのブラウザ) の WebGPU には、キャンバスへ直接描けない理由が 2 つある。
     * - マルチサンプルの描画先では、フラグメントシェーダをサンプルごとに実行する。4 サンプルで GPU 時間が約 4 倍になり、
     *   描画先の組み方では避けられない。アンチエイリアスは FXAA で掛ける。
     * - キャンバスのテクスチャを使うコマンドを送信した後は、同じフレームの中でも `getCurrentTexture()` が新しいテクスチャを返すことがある。
     *   フレームの途中から描いた分だけが表示され、黒いフレームになる。
     *
     * iOS の Chrome (`CriOS`) やアプリ内の WKWebView も WebKit で動く。Chromium 系 (Chrome・Edge・Opera など) も `AppleWebKit` を
     * 名乗るが、版が `537.36` で固定されているので、それで見分ける。
     */
    static presentsCanvasOnce(): boolean
    {
        const ua = ( typeof navigator !== "undefined" ) ? navigator.userAgent : "";
        return /AppleWebKit\/(?!537\.36)/.test( ua );
    }


    /** 常に {@link Device.Backend.WEBGPU} */
    override get backend(): Device.Backend { return Device.Backend.WEBGPU; }


    /** WebGPU は compute・storage バッファ・indirect を常に持つ。timestamp-query と圧縮テクスチャはアダプタ次第 */
    override get features(): ReadonlySet<Device.Feature> { return this._features; }


    /** `GPUDevice.limits` から読んだ値。`create` がアダプタの `maxTextureDimension2D` を要求するので、WebGL2 の `MAX_TEXTURE_SIZE` と同じくアダプタの上限になる */
    override get limits(): Device.Limits { return this._limits; }


    /** 作るときの方式。キャンバスへ 1 回だけ描くブラウザ ({@link presentsCanvasOnce}) では、`"msaa"` を `"fxaa"` にする */
    override get antialias(): Device.Antialias { return this._antialias; }


    /** サンプル数は、方式が `"msaa"` なら 4、それ以外は 1 */
    override get canvas_render_pass(): RenderPass { return this._canvas_render_pass; }


    /** `@interpolate(flat)` は三角形の最初の頂点の値を取る */
    override get provoking_vertex(): Device.ProvokingVertex { return Device.ProvokingVertex.FIRST; }


    /** {@link RenderPipeline.Attribute.format} のまま読む */
    override vertexFormatOf( attribute: RenderPipeline.Attribute ): string
    {
        return attribute.format!;
    }


    /** テクスチャとサンプラを、ステージごとに `maxSampledTexturesPerShaderStage`・`maxSamplersPerShaderStage` と比べる */
    override textureBudgetExcess( usage: Device.TextureUsage ): Device.TextureBudgetExcess | null
    {
        const { maxSampledTexturesPerShaderStage: max_textures, maxSamplersPerShaderStage: max_samplers } = this.device.limits;
        const checks = [
            { kind: "textures", stage: "fragment", used: usage.fragment_textures, limit: max_textures },
            { kind: "textures", stage: "vertex",   used: usage.vertex_textures,   limit: max_textures },
            { kind: "samplers", stage: "fragment", used: usage.fragment_samplers, limit: max_samplers },
            { kind: "samplers", stage: "vertex",   used: usage.vertex_samplers,   limit: max_samplers },
        ] as const;
        return checks.find( check => check.used > check.limit ) ?? null;
    }


    /**
     * `requestDevice` に要求する上限。単体テストがデバイスを作らず呼べるよう独立させる
     *
     * 既定の上限では、GpuLayer のストレージバッファは 1 バインディングあたり 128 MiB、
     * テクスチャは 1 辺 8192 テクセルに制限される。サポートされる範囲ではアダプタの上限を要求する。
     */
    private static _buildRequiredLimits( adapter_limits: GPUSupportedLimits ): Record<string, number>
    {
        return {
            maxStorageBufferBindingSize: adapter_limits.maxStorageBufferBindingSize,
            maxBufferSize:               adapter_limits.maxBufferSize,
            maxTextureDimension2D:       adapter_limits.maxTextureDimension2D,
        };
    }


    /** `getPreferredCanvasFormat()` が返すフォーマット (仕様では `rgba8unorm` か `bgra8unorm`) に対応する {@link TextureFormat.Format} */
    private static _canvasTextureFormat( format: GPUTextureFormat ): TextureFormat.Format
    {
        switch ( format ) {
            case "bgra8unorm": return TextureFormat.Format.BGRA8;
            case "rgba8unorm": return TextureFormat.Format.RGBA8;
            default: throw new Error( `mapray: unsupported canvas format: ${format}` );
        }
    }


    /** `requestDevice` に要求する feature。アダプタが持つ `OPTIONAL_FEATURES` だけ */
    private static _buildRequiredFeatures( adapter_features: GPUSupportedFeatures ): GPUFeatureName[]
    {
        return OPTIONAL_FEATURES.filter( entry => adapter_features.has( entry.name ) ).map( entry => entry.name );
    }


    /** {@link features} の組み立て。単体テストがコンストラクタを介さず呼べるよう独立させる */
    private static _buildFeatures( gpu_features: GPUSupportedFeatures ): ReadonlySet<Device.Feature>
    {
        return new Set( [
            Device.Feature.COMPUTE,
            Device.Feature.COLOR_BUFFER_FLOAT,
            Device.Feature.COLOR_BUFFER_HALF_FLOAT,
            ...OPTIONAL_FEATURES.filter( entry => gpu_features.has( entry.name ) ).flatMap( entry => entry.features ),
        ] );
    }


    /**
     * 仕様が保証するサンプル数 (1, 4) の中から、要求を下回らない最小のものへ丸める
     *
     * 2 または 3 サンプルの要求でもアンチエイリアスが有効になるよう、4 サンプルに切り上げる。
     */
    override quantizeSampleCount( requested: number ): number
    {
        for ( const n of WEBGPU_SAMPLE_COUNTS ) {
            if ( n >= requested ) return n;
        }
        return WEBGPU_SAMPLE_COUNTS[WEBGPU_SAMPLE_COUNTS.length - 1];
    }


    /** ページを GPU バッファへ転送する {@link WebGPUDynamicBuffers} */
    override get dynamic_buffers(): WebGPUDynamicBuffers { return this._dynamic_buffers; }


    /** パスの境界の timestamp で測る {@link WebGPUGpuTimings} */
    override get timings(): WebGPUGpuTimings { return this._timings; }


    /** キャッシュから `GPUBindGroup` を取得する {@link WebGPUBindGroup} を返す */
    override createBindGroup( layout:    BindGroupLayout,
                              resources: BindGroup.Resources ): BindGroup
    {
        return new WebGPUBindGroup( this.bind_group_cache, this.sampler_cache, layout, resources );
    }


    /** `copyTextureToTexture` をフレームのコマンド列へ積む。深度のコピーとマルチサンプルの解決はできない */
    protected override _copyTargets( source: RenderPass.Targets, target: RenderPass.Targets,
                                     x: number, y: number, width: number, height: number,
                                     color: boolean, depth: boolean ): void
    {
        if ( depth ) {
            throw new Error( "mapray: copyTargets cannot copy depth on WebGPU."
                           + " Branch on Device.features." );
        }
        if ( !color ) return;
        const from = source.color?.[0];
        const to   = target.color?.[0];
        if ( !( from instanceof WebGPUTexture ) || !( to instanceof WebGPUTexture ) ) {
            throw new Error( "mapray: copyTargets needs a color texture on both sides" );
        }
        if ( !from.usage.copy_src ) {
            throw new Error( "mapray: the source of copyTargets needs usage.copy_src" );
        }
        if ( from.sample_count > 1 ) {
            throw new Error( "mapray: copyTargets cannot resolve a multisampled source on WebGPU."
                           + " Branch on Device.features." );
        }
        this.command_encoder.copyTextureToTexture(
            { texture: from.handle, origin: { x, y } },
            { texture: to.handle,   origin: { x, y } },
            { width, height, depthOrArrayLayers: 1 } );
        this._encoder_written.add( to.handle );
    }


    /** アタッチメントがそのまま描画先なので、用意する物が無い。組の誤りは {@link beginRenderPass} の検証のエラーとして知らせる */
    override prepareTargets( _targets: RenderPass.Targets ): void {}


    /** アタッチメントがそのまま描画先なので、返す物が無い */
    override releaseTargets( _targets: RenderPass.Targets ): void {}


    /** アタッチメントを捨てるかはパスを閉じるときに決まるので、何もしない */
    override discardTargets( _targets: RenderPass.Targets, _option: Device.DiscardOption ): void {}


    /** `load_op` に `CLEAR` を立てたパスを 1 本開いて閉じる */
    override clearTargets( pass:     RenderPass,
                           targets:  RenderPass.Targets = {},
                           color?:   [ number, number, number, number ],
                           depth?:   number ): void
    {
        // 共有ディスクリプタを使う後続パスにクリアが適用されないよう、クリア専用のパスを使う。
        // 元のパスの保存操作 (DISCARD) と読み込み操作は引き継がず、消す物だけを消して残りは残す。
        // ステンシルを残すのは、WebGL2 の gl.clear( DEPTH_BUFFER_BIT ) が深度だけを消すため。
        const clearing = pass.with( {
            color: pass.color.map( a => ( color !== undefined
                ? { ...a, load_op: RenderPass.LoadOp.CLEAR, clear_value: color, store_op: RenderPass.StoreOp.STORE }
                : { ...a, load_op: RenderPass.LoadOp.LOAD, store_op: RenderPass.StoreOp.STORE } ) ),
            depth_stencil: pass.depth_stencil
                ? ( depth !== undefined
                    ? { ...pass.depth_stencil, depth_load_op: RenderPass.LoadOp.CLEAR,
                        depth_clear_value: depth, depth_store_op: RenderPass.StoreOp.STORE,
                        stencil_load_op: RenderPass.LoadOp.LOAD, stencil_store_op: RenderPass.StoreOp.STORE }
                    : { ...pass.depth_stencil, depth_load_op: RenderPass.LoadOp.LOAD,
                        depth_store_op: RenderPass.StoreOp.STORE,
                        stencil_load_op: RenderPass.LoadOp.LOAD, stencil_store_op: RenderPass.StoreOp.STORE } )
                : null,
        } );
        // クリア専用のパスでは計測予約を消費しない。
        this._beginRenderPass( clearing, targets, false ).end();
    }


    /** キャンバスへコピーして 2D コンテキストの `getImageData` で読む。float では読めない */
    protected override _readTargetSync( pass:        RenderPass,
                                        targets:     RenderPass.Targets,
                                        x:           number,
                                        y:           number,
                                        width:       number,
                                        height:      number,
                                        color_index: number,
                                        float:       boolean ): Uint8Array
    {
        if ( float ) {
            throw new Error( "mapray: readTargetSync cannot read floats on WebGPU" );
        }
        const source = targets.color?.[color_index];
        if ( source === undefined ) {
            throw new Error( "mapray: readTargetSync needs a color target on WebGPU" );
        }
        if ( !( source instanceof WebGPUTexture ) ) {
            throw new Error( "mapray: readTargetSync cannot read a texture view on WebGPU" );
        }
        if ( !source.usage.copy_src ) {
            throw new Error( "mapray: the source of readTargetSync needs usage.copy_src" );
        }
        // 読み戻し用のキャンバスは rgba8unorm で、copyTextureToTexture は sRGB の違いしか許さない
        if ( source.format !== TextureFormat.Format.RGBA8 && source.format !== TextureFormat.Format.RGBA8_SRGB ) {
            throw new Error( `mapray: readTargetSync reads only RGBA8 on WebGPU, but got ${source.format}` );
        }

        // 最新フレームのピクセルを読むため、未送信のパスを先に送信する。
        this.submit();

        // WebGPU はピクセルの同期読み出しに対応しない。キャンバスにコピーし、2D の `getImageData` で読み出す。
        const { canvas, context } = this._readbackCanvas( width, height );
        const encoder = this.device.createCommandEncoder();
        encoder.copyTextureToTexture(
            { texture: source.handle, origin: { x, y } },
            { texture: context.getCurrentTexture() },
            { width, height, depthOrArrayLayers: 1 } );
        this.device.queue.submit( [ encoder.finish() ] );

        const scratch = this._readbackScratch( width, height );
        scratch.clearRect( 0, 0, width, height );
        scratch.drawImage( canvas as unknown as CanvasImageSource, 0, 0 );
        return new Uint8Array( scratch.getImageData( 0, 0, width, height ).data );
    }


    /**
     * 同期読み出しのために使い回すキャンバス
     *
     * サイズが変わったら再生成する。フォーマットは `rgba8unorm` に固定する — `getPreferredCanvasFormat()` の
     * `bgra8unorm` だとコピー元とフォーマットが食い違い、テクスチャ間のコピーができない
     */
    private _readbackCanvas( width: number, height: number ):
        { canvas: OffscreenCanvas, context: GPUCanvasContext }
    {
        const held = this._readback;
        if ( held !== undefined && held.canvas.width === width
                                && held.canvas.height === height ) {
            return held;
        }
        held?.context.unconfigure?.();
        const canvas = new OffscreenCanvas( width, height );
        const context = canvas.getContext( "webgpu" ) as unknown as GPUCanvasContext | null;
        if ( context === null ) {
            throw new Error( "mapray: this browser cannot make a WebGPU canvas for readback" );
        }
        context.configure( {
            device: this.device,
            format: "rgba8unorm",
            alphaMode: "opaque",
            usage: GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
        } );
        this._readback = { canvas, context };
        return this._readback;
    }


    /** 同期読み出しの格納先。大きさが変わったら作り直す */
    private _readbackScratch( width: number, height: number ): OffscreenCanvasRenderingContext2D
    {
        const held = this._readback_scratch;
        if ( held !== undefined && held.canvas.width === width
                                && held.canvas.height === height ) {
            return held;
        }
        const scratch = new OffscreenCanvas( width, height );
        const ctx = scratch.getContext( "2d" ) as OffscreenCanvasRenderingContext2D | null;
        if ( ctx === null ) {
            throw new Error( "mapray: this browser cannot make a 2d canvas for readback" );
        }
        this._readback_scratch = ctx;
        return ctx;
    }


    /** `GPURenderPassEncoder` を包んだ {@link WebGPURenderPassEncoder} を返す */
    override beginRenderPass( pass:    RenderPass,
                              targets: RenderPass.Targets = {} ): RenderPassEncoder
    {
        return this._beginRenderPass( pass, targets, true );
    }


    /** {@link beginRenderPass} の実装。`timed` が偽なら GPU 時間の予約を消費しない */
    private _beginRenderPass( pass:    RenderPass,
                              targets: RenderPass.Targets,
                              timed:   boolean ): RenderPassEncoder
    {
        const encoder = this._commandEncoder();

        // キャンバスへ描くパスはマルチサンプルの色へ描く。キャンバスのテクスチャへのリゾルブはパスごとにせず、
        // 読まれる前に 1 回だけする (_resolveCanvas)。パスごとだと、全画面のリゾルブがパスの数だけ走る。
        // アタッチメントを 1 枚でも渡したらキャンバスではない。`color` だけで決めると深度だけの描画先がキャンバスの色を持つ
        const to_canvas = targets.color === undefined && targets.depth_stencil === undefined;
        const multisample_canvas = to_canvas && pass.sample_count > 1;
        const presented_canvas = to_canvas && this._canvas_presenter !== null;
        const color = !to_canvas
            ? ( targets.color ?? [] ).map( WebGPUDevice._attachmentView )
            : multisample_canvas ? [ this._canvasMultisampleColor( pass.sample_count ).view ]
            : presented_canvas   ? [ this._canvasPresentedColor().view ]
                                 : [ this.context.getCurrentTexture().createView() ];
        if ( presented_canvas ) this._canvas_unresolved = true;
        // submitIsolated のバッファは捨てられることがあるので、その中ではパスの中のリゾルブを引き受けない
        const resolve_in_pass = multisample_canvas && this._canvas_resolve_in_next_pass && !this._isolated;
        const resolve = resolve_in_pass
            ? [ this._canvasColor().attachment_view ]
            : targets.resolve?.map( t => t ? WebGPUDevice._attachmentView( t ) : undefined );
        if ( multisample_canvas ) this._canvas_unresolved = !resolve_in_pass;
        if ( resolve_in_pass ) this._canvas_resolve_in_next_pass = false;

        const depth_stencil = (
            targets.depth_stencil ? WebGPUDevice._attachmentView( targets.depth_stencil ) :
            // 明示の描画先に深度が足りないときは補わず、toDescriptor の例外で止める
            to_canvas && pass.depth_stencil ? this._canvasDepth( pass.depth_stencil.format, pass.sample_count ).view :
            undefined
        );

        const descriptor = WebGPURenderPass.toDescriptor( pass, {
            color,
            resolve,
            depth_stencil,
        } );

        if ( !to_canvas ) {
            for ( const target of targets.color ?? [] ) this._markWritten( target );
            for ( const target of targets.resolve ?? [] ) if ( target ) this._markWritten( target );
            if ( targets.depth_stencil ) this._markWritten( targets.depth_stencil );
        }

        if ( timed ) {
            descriptor.timestampWrites = this._timings.takePassWrites();
        }

        ++this._open_passes;
        return new WebGPURenderPassEncoder( encoder.beginRenderPass( descriptor ), this._passEnded );
    }


    /** 未送信のエンコーダが書くテクスチャとして記録する (ミップの生成の順序を決めるため) */
    private _markWritten( target: RenderPass.TargetTexture ): void
    {
        const texture = target instanceof WebGPUTexture ? target : ( target as WebGPUTextureView ).texture as WebGPUTexture;
        this._encoder_written.add( texture.handle );
    }


    /** 描画先に設定する `GPUTextureView`。テクスチャもビューも `attachment_view` に持っている */
    private static _attachmentView( target: RenderPass.TargetTexture ): GPUTextureView
    {
        return ( target as WebGPUTexture | WebGPUTextureView ).attachment_view;
    }


    /** `GPUComputePassEncoder` を包んだ {@link WebGPUComputePassEncoder} を返す */
    override beginComputePass( label?: string ): ComputePassEncoder
    {
        // コンピュートパスの書き込みを後続パスが参照できるよう、レンダーパスと同じエンコーダに記録する。
        const encoder = this._commandEncoder();

        const descriptor: GPUComputePassDescriptor = { label };

        // timestamp は compute パスの境界でも取れるので、レンダーパスと同じ予約を消費する
        descriptor.timestampWrites = this._timings.takePassWrites();

        ++this._open_passes;
        return new WebGPUComputePassEncoder( encoder.beginComputePass( descriptor ), this._passEnded );
    }


    /** `commandEncoder.clearBuffer` を積む */
    override clearBuffer( buffer: GpuBuffer, byte_offset: number = 0, byte_size?: number ): void
    {
        this._commandEncoder().clearBuffer(
            ( buffer as WebGPUBuffer ).handle, byte_offset, byte_size );
    }


    /**
     * `GpuLayer` に渡す現在のコマンドエンコーダ
     *
     * パスを開いていない時点でだけ使うこと。
     *
     * @internal
     */
    get command_encoder(): GPUCommandEncoder
    {
        return this._commandEncoder();
    }


    /** パスと `clearBuffer` が積む先。{@link submit} が送って捨てる */
    private _commandEncoder(): GPUCommandEncoder
    {
        this._resolveCanvasIfRead();
        if ( this._encoder === null ) {
            this._encoder = this.device.createCommandEncoder();
        }
        return this._encoder;
    }


    /**
     * 色はこのフレームのキャンバスのテクスチャを包んだもので、破棄しても実体は消えない。
     * キャンバスの代わりのテクスチャへ描くブラウザ ({@link presentsCanvasOnce}) では、そのテクスチャを返す。
     */
    override canvasTextures( read_color: boolean = true ): { color: GpuTexture, depth: GpuTexture | null }
    {
        const pass = this._canvas_render_pass;
        // 代わりのテクスチャはそのまま読めるので、リゾルブを待たない
        if ( read_color && this._canvas_presenter === null ) this._canvas_read_pending = true;
        return {
            color: this._canvasColor(),
            depth: pass.depth_stencil ? this._canvasDepth( pass.depth_stencil.format, pass.sample_count ) : null,
        };
    }


    /**
     * キャンバスへのマルチサンプルの描画を、キャンバスのテクスチャへリゾルブして送る
     *
     * {@link Device.resolveCanvas} を参照。{@link submitIsolated} の中では呼べない (積んだものが捨てられることがある)。
     */
    override resolveCanvas(): void
    {
        if ( this._isolated ) {
            throw new Error( "mapray: resolveCanvas cannot be called in submitIsolated" );
        }
        if ( this._open_passes !== 0 ) {
            throw new Error( `mapray: resolveCanvas needs every pass to be ended, but ${this._open_passes} pass(es) are open` );
        }
        if ( this._lost ) return;
        // 次のフレームへ持ち越さない
        this._canvas_read_pending = false;
        this._canvas_resolve_in_next_pass = false;
        this._resolveCanvas();
        this.submit();
    }


    override resolveCanvasInNextPass(): void
    {
        this._canvas_resolve_in_next_pass = true;
    }


    /** @internal */
    override beginFrame(): void
    {
    }


    /** このフレームのキャンバスのテクスチャを包んだもの。破棄しても実体は消えない */
    private _canvasColor(): WebGPUTexture
    {
        if ( this._canvas_presenter !== null ) return this._canvasPresentedColor();
        const texture = this.context.getCurrentTexture();
        if ( this._canvas_color === null || this._canvas_color.handle !== texture ) {
            this._canvas_color = new WebGPUTexture( this.device, {
                width: texture.width, height: texture.height,
                format: this._canvas_texture_format,
                usage: { sampled: true, render_target: true },
            }, null, texture );
        }
        return this._canvas_color;
    }


    /**
     * {@link canvasTextures} の後、エンコーダに最初に積む前に、キャンバスの色を読めるようにリゾルブする
     *
     * 読み手は `canvasTextures()` を呼んだ後、開いているパスを閉じてから読むパスを開くので、呼んだ時点ではなく次に積むものの前でリゾルブする。
     * {@link submitIsolated} の中 (そのバッファは捨てられることがある) と、パスが開いているとき (同じエンコーダにパスを開けない) は持ち越す。
     */
    private _resolveCanvasIfRead(): void
    {
        if ( !this._canvas_read_pending || this._isolated || this._open_passes !== 0 ) return;
        this._canvas_read_pending = false;
        this._resolveCanvas();
    }


    /**
     * リゾルブしていないキャンバスの描画があれば、描かない空のパスでキャンバスのテクスチャへリゾルブする
     *
     * キャンバスの代わりのテクスチャへ描くブラウザでは、そのテクスチャをキャンバスへ出力する。キャンバスのテクスチャを取るのはここだけ。
     */
    private _resolveCanvas(): void
    {
        if ( !this._canvas_unresolved ) return;
        this._canvas_unresolved = false;
        if ( this._canvas_presenter !== null ) {
            const target = this.context.getCurrentTexture().createView();
            this._canvas_presenter.present( this._commandEncoder(), this._canvasPresentedColor().handle, target, this._timings.takePassWrites() );
            return;
        }
        const pass = this._canvas_resolve_pass;
        this._beginRenderPass( pass, {
            color:   [ this._canvasMultisampleColor( pass.sample_count ) ],
            resolve: [ this._canvasColor() ],
        }, true ).end();
    }


    /**
     * キャンバスへ描くパスの深度アタッチメント
     *
     * WebGL2 の既定のフレームバッファと違い、WebGPU のキャンバスは色しか持たない。
     *
     * @param format       - パスが宣言しているフォーマット
     * @param sample_count - パスが宣言しているサンプル数
     */
    private _canvasDepth( format: TextureFormat.Format, sample_count: number ): WebGPUTexture
    {
        const width  = this.canvas.width;
        const height = this.canvas.height;

        if ( this._canvas_depth !== null ) {
            if ( this._canvas_depth.width  === width &&
                 this._canvas_depth.height === height &&
                 this._canvas_depth.format === format &&
                 this._canvas_depth.sample_count === sample_count ) {
                return this._canvas_depth;
            }
            this._retire( this._canvas_depth );
        }

        this._canvas_depth = new WebGPUTexture( this.device, {
            width, height, format, sample_count,
            usage: { sampled: false, render_target: true },
        }, this._mipmap_generator );
        return this._canvas_depth;
    }


    /**
     * キャンバスの代わりに描く 1 サンプルの色 ({@link presentsCanvasOnce})。{@link _resolveCanvas} がキャンバスへ出力する
     */
    private _canvasPresentedColor(): WebGPUTexture
    {
        const width  = this.canvas.width;
        const height = this.canvas.height;

        const current = this._canvas_presented_color;
        if ( current !== null ) {
            if ( current.width === width && current.height === height ) return current;
            this._retire( current );
        }

        this._canvas_presented_color = new WebGPUTexture( this.device, {
            width, height, format: this._canvas_texture_format,
            usage: { sampled: true, render_target: true },
        }, this._mipmap_generator );
        return this._canvas_presented_color;
    }


    /**
     * キャンバスへ描くパスのマルチサンプルの色。読まれる前に {@link _resolveCanvas} がキャンバスのテクスチャへリゾルブする
     *
     * @param sample_count - パスが宣言しているサンプル数
     */
    private _canvasMultisampleColor( sample_count: number ): WebGPUTexture
    {
        const width  = this.canvas.width;
        const height = this.canvas.height;

        const current = this._canvas_multisample_color;
        if ( current !== null ) {
            if ( current.width === width && current.height === height && current.sample_count === sample_count ) {
                return current;
            }
            this._retire( current );
        }

        this._canvas_multisample_color = new WebGPUTexture( this.device, {
            width, height, format: this._canvas_texture_format, sample_count,
            usage: { sampled: false, render_target: true },
        }, this._mipmap_generator );
        return this._canvas_multisample_color;
    }


    /** 積んだコマンドを `queue.submit` へ送り、GPU 時間の解決も済ませる */
    override submit(): void
    {
        // submitIsolated の中では、body が終わってから 1 回だけ送る
        if ( this._encoder === null || this._isolated ) return;
        // パスのコマンドを送信する前に uniform をキューへ書き込み、読み取りと書き込みの順序を保つ。
        if ( this.dynamic_buffers.num_allocations !== 0 ) {
            throw new Error(
                `mapray: ${this.dynamic_buffers.num_allocations} uniform allocation(s) were not`
                + " flushed before submit" );
        }
        this._timings.resolve( this._encoder );
        this.device.queue.submit( [ this._encoder.finish() ] );
        this._releaseEncoder();
    }


    /**
     * `body` が積むコマンドを、ほかと別のコマンドバッファにして送る
     *
     * 1 回の送信に無効なバッファが混じると、同じ送信の有効なバッファも実行されないため、ほかのコマンドと分けて送る。
     * 先に、それまでに積んだコマンドを送る。`body` の中の {@link submit} は送らず、`body` から戻った後に 1 回だけ送る。
     * `body` が投げたら、積んだコマンドを送らずに捨て、例外をそのまま投げる。
     * `body` の中で開いたパスは、`body` から戻った時点で閉じたものとして数える。閉じていなければ、このバッファだけが検証で失敗する。
     *
     * `body` が呼んだ `GPUDevice` のメソッドと、このバッファの `finish`・送信の検証エラーは、`source` を付けて
     * {@link Device.Listener.onError} に知らせる (後のフレームで届く)。`body` が投げたときも知らせる。
     *
     * @param source - 積むものの持ち主。{@link Device.Listener.onError} にそのまま渡す
     * @param body   - 積む処理
     */
    submitIsolated( source: object, body: () => void ): void
    {
        if ( this._isolated ) {
            throw new Error( "mapray: submitIsolated cannot be nested" );
        }
        // body のバッファは捨てられることがあるので、読み手のためのリゾルブは先に積んで送る
        this._resolveCanvasIfRead();
        this.dynamic_buffers.flush();
        this.submit();
        const open_passes = this._open_passes;
        try {
            captureValidation( this.device, () => {
                this._isolated = true;
                try {
                    body();
                    this._isolated = false;
                    this.submit();
                }
                catch ( error ) {
                    this._timings.discardUnsubmitted();
                    this._releaseEncoder();
                    throw error;
                }
                finally {
                    this._isolated = false;
                }
            }, validation => {
                void validation.then( message => {
                    if ( message !== null ) this.notifyError( message, Device.ErrorKind.VALIDATION, source );
                } );
            } );
        }
        finally {
            // 後回しのミップの生成は、パスの数が 0 に戻るときに _passEnded が走らせる。送信か破棄の後、
            // エラースコープの外で戻すので、ミップの生成はこのバッファにも、このスコープにも入らない
            while ( this._open_passes > open_passes ) this._passEnded();
        }
    }


    /** 送信したか捨てたエンコーダの後片付け。捨てたエンコーダのコマンドは走らないので、待たせたテクスチャもここで破棄してよい */
    private _releaseEncoder(): void
    {
        this._encoder = null;
        this._encoder_written.clear();
        if ( this._retired.length !== 0 ) {
            for ( const texture of this._retired ) texture.destroy();
            this._retired.length = 0;
        }
    }


    /** 未送信のコマンドが参照しているかもしれないテクスチャは、送信の後で破棄する */
    private _retire( texture: WebGPUTexture ): void
    {
        if ( this._encoder === null ) texture.destroy();
        else this._retired.push( texture );
    }


    /** `GPUBuffer` を包んだ {@link WebGPUBuffer} を返す。WebGPU に用途の目安は無いので `dynamic` は見ない */
    override createBuffer( byte_size: number, usage: GpuBuffer.Usage, dynamic?: boolean ): GpuBuffer
    {
        return new WebGPUBuffer( this.device, byte_size, usage );
    }


    /** `GPUTexture` を包んだ {@link WebGPUTexture} を返す */
    protected override _createTexture( option: GpuTexture.Option ): GpuTexture
    {
        return new WebGPUTexture( this.device, option, this._mipmap_generator );
    }


    /** WGSL のシェーダモジュールを組んだ {@link WebGPURenderPipeline} を返す */
    override createPipeline( option: RenderPipeline.Option ): WebGPURenderPipeline
    {
        return new WebGPURenderPipeline( this.device, this.bind_group_cache, option );
    }


    /** シェーダモジュールの解析の誤りは {@link pendingCompilationErrors} が返すので、エラースコープで捕まえて捨てる */
    protected override getCheckedPipeline( option: RenderPipeline.Option ): RenderPipeline
    {
        return captureValidation( this.device, () => this.getPipeline( option ), validation => void validation );
    }


    override get async_pipeline_checks(): boolean { return true; }


    /** WGSL の誤りはシェーダモジュールの生成の後に非同期で分かる */
    protected override pendingCompilationErrors( pipeline: RenderPipeline ): Promise<string[]>
    {
        return ( pipeline as WebGPURenderPipeline ).compilationErrors();
    }


    /** WGSL のシェーダモジュールを組んだ {@link WebGPUComputePipeline} を返す */
    override createComputePipeline( option: ComputePipeline.Option ): WebGPUComputePipeline
    {
        return new WebGPUComputePipeline( this.device, this.bind_group_cache, option );
    }


    /** 失ったことは `GPUDevice.lost` が知らせるので、調べない */
    override detectUnresponsive(): string | null
    {
        return null;
    }


    /** 同期に調べる手段が無いので、`GPUDevice.lost` が解決したら真にする */
    override get lost(): boolean
    {
        return this._lost;
    }


    /** `GPUDevice.lost` は Promise なので、既に失っていても届く */
    protected override _watchLost(): void
    {
        void this.device.lost.then( info => {
            this.notifyLost( `WebGPU device lost (${info.reason}): ${info.message}` );
        } );
    }


    /**
     * リソースを破棄
     *
     * `GPUDevice.destroy()` で `GPUDevice.lost` が解決するが、明示的な破棄の場合はコンテキスト喪失を通知しない。
     */
    protected override _dispose(): void
    {
        this._canvas_depth?.destroy();
        this._canvas_depth = null;
        this._canvas_multisample_color?.destroy();
        this._canvas_multisample_color = null;
        this._canvas_presented_color?.destroy();
        this._canvas_presented_color = null;
        this._canvas_presenter?.destroy();
        for ( const texture of this._retired ) texture.destroy();
        this._retired.length = 0;
        this.device.removeEventListener( "uncapturederror", this._uncaptured_error_handler );
        this._readback?.context.unconfigure?.();
        this._readback = undefined;
        this._readback_scratch = undefined;
        this._dynamic_buffers.dispose();
        this.sampler_cache.dispose();
        this.context.unconfigure();
        this.device.destroy();
    }


    private readonly _features: ReadonlySet<Device.Feature>;

    private readonly _limits: Device.Limits;

    /** {@link canvas_format} に対応するフォーマット。キャンバスへ描くパスと、その色のテクスチャが使う */
    private readonly _canvas_texture_format: TextureFormat.Format;

    private readonly _canvas_render_pass: RenderPass;

    private readonly _dynamic_buffers:   WebGPUDynamicBuffers;

    private readonly _timings: WebGPUGpuTimings;

    /** コンストラクタが `GPUDevice` に付けた `uncapturederror` の受け手 */
    private readonly _uncaptured_error_handler: ( event: Event ) => void;

    /** {@link beginRenderPass} が作り {@link submit} が送る */
    private _encoder: GPUCommandEncoder | null;

    /** 同期読み出しに使い回すキャンバス */
    private _readback?: { canvas: OffscreenCanvas, context: GPUCanvasContext };

    /** 同期読み出しの格納先 */
    private _readback_scratch?: OffscreenCanvasRenderingContext2D;

    private readonly _mipmap_generator: WebGPUMipmapGenerator;

    /** 開いているパスの数。0 でないあいだ、サブミットを待っているエンコーダへ別のパスを積めない */
    private _open_passes = 0;

    /** {@link submitIsolated} の `body` の中か。そのあいだ {@link submit} は送らない */
    private _isolated = false;
    private readonly _passEnded = (): void => {
        if ( --this._open_passes === 0 && this._deferred_mipmaps.length !== 0 ) {
            for ( const retry of this._deferred_mipmaps.splice( 0 ) ) retry();
        }
    };

    /** 未送信のエンコーダが書いたテクスチャ。送信で空にする */
    private readonly _encoder_written = new Set<GPUTexture>();

    /** パスを閉じた後に同じエンコーダへ積み直すミップの生成 */
    private readonly _deferred_mipmaps: ( () => void )[] = [];

    /** {@link _canvasDepth} が持つ。キャンバスのサイズが変わったら再生成する */
    private _canvas_depth: WebGPUTexture | null = null;

    /** {@link _canvasMultisampleColor} が持つ。キャンバスのサイズが変わったら再生成する */
    private _canvas_multisample_color: WebGPUTexture | null = null;

    private readonly _antialias: Device.Antialias;

    /** キャンバスへ 1 フレームに 1 回だけ写すもの。マルチサンプルでキャンバスへ描くときと、1 サンプルで直接描くときは `null` */
    private readonly _canvas_presenter: WebGPUCanvasPresenter | null;

    /** {@link _canvasPresentedColor} が持つ。キャンバスの寸法が変わったら作り直す */
    private _canvas_presented_color: WebGPUTexture | null = null;

    /** {@link _retire} が送信まで破棄を待たせているテクスチャ */
    private readonly _retired: WebGPUTexture[] = [];

    /** {@link _canvasColor} が包んだキャンバスのテクスチャ。フレームごとに替わる */
    private _canvas_color: WebGPUTexture | null = null;

    /** キャンバスのマルチサンプルの色を、キャンバスのテクスチャへリゾルブする空のパス (色だけ、LOAD・STORE) */
    private readonly _canvas_resolve_pass: RenderPass;

    /** キャンバスのマルチサンプルの色 (か、キャンバスの代わりの色) に、キャンバスのテクスチャへまだリゾルブして (写して) いない描画がある */
    private _canvas_unresolved = false;

    /** {@link canvasTextures} を呼んでから、まだ何も積んでいない ({@link _resolveCanvasIfRead}) */
    private _canvas_read_pending = false;

    /** {@link resolveCanvasInNextPass} を呼んでから、キャンバスへのマルチサンプルのパスをまだ開いていない */
    private _canvas_resolve_in_next_pass = false;

    /** {@link lost} */
    private _lost = false;


}


namespace WebGPUDevice {

/**
 * {@link WebGPUDevice.create} のオプション
 */
export interface Option extends Device.Option {

    /**
     * アダプタの選択方針
     *
     * @defaultValue `"high-performance"`
     */
    power_preference?: GPUPowerPreference;

}

} // namespace WebGPUDevice


export default WebGPUDevice;
