import GLEnv from "./GLEnv";
import RenderPass from "./gpu/RenderPass";
import TextureFormat from "./gpu/TextureFormat";
import GpuTexture from "./gpu/GpuTexture";
import SamplerState from "./gpu/SamplerState";
import Device from "./gpu/Device";



/**
 * フレームバッファ
 * @internal
 */
class FrameBuffer {

    private _glenv: GLEnv;

    private _width: number;

    private _height: number;

    private readonly _color_container_options: FrameBuffer.ColorContainerOption[];
    private readonly _depth_container_option?: FrameBuffer.DepthContainerOption;

    private _samples: number;

    private _dither: boolean;


    /** カラーアタッチメント。確保も破棄も {@link GpuTexture} を通す */
    private _color_containers: GpuTexture[];

    /** 深度アタッチメント。`adopt` で他のフレームバッファのものを設定することもある */
    private _depth_container?: GpuTexture;

    /** 深度アタッチメントを自分で確保したか。`adopt` したものは破棄しない */
    private _depth_owned: boolean = true;

    private _initialized: boolean;

    /** アタッチメントから組んだ描画先のディスクリプタ。{@link render_pass} が遅延生成する */
    private _render_pass?: RenderPass;


    /**
     * @param glenv     WebGL 環境
     * @param width     幅
     * @param height    高さ
     * @param options   オプション
     */
    constructor( glenv: GLEnv, width: number, height: number, option: FrameBuffer.Option ) {
        this._glenv = glenv;
        this._width = width;
        this._height = height;
        this._color_container_options = option.color_containers ?? [];
        this._depth_container_option = option.depth_container;
        this._samples = option.samples ?? 0;
        this._dither = option.dither ?? true;
        this._color_containers = [];
        this._initialized = false;
    }


    /**
     * 深度アタッチメントを {@link GpuTexture} として取得する
     *
     * レンダーバッファのアタッチメントも返る (`usage.sampled` が `false` ならシェーダからサンプリングできない)。
     * 実体はこのフレームバッファが持っているので返り値を破棄してはいけない。
     */
    depthAttachment(): GpuTexture | null
    {
        this._initialize();
        return this._depth_container ?? null;
    }


    /**
     * カラーアタッチメントを {@link GpuTexture} として取得する
     *
     * レンダーバッファのアタッチメントも返る (`usage.sampled` が `false` ならシェーダからサンプリングできない)。
     * 実体はこのフレームバッファが持っているので返り値を破棄してはいけない。
     *
     * @param index - アタッチメントの番号
     */
    colorAttachment( index: number = 0 ): GpuTexture | null
    {
        this._initialize();
        return this._color_containers[index] ?? null;
    }


    /**
     * 深度アタッチメントを、シェーダからサンプリングできるときだけ返す
     *
     * 呼び出し側は `null` を「深度を読めない」として扱う。
     */
    depthTexture(): GpuTexture | null
    {
        return this._sampleable( this.depthAttachment() );
    }


    /**
     * カラーアタッチメントを、シェーダからサンプリングできるときだけ返す
     *
     * @param index - アタッチメントの番号
     */
    colorTexture( index: number = 0 ): GpuTexture | null
    {
        return this._sampleable( this.colorAttachment( index ) );
    }


    /**
     * アタッチメントを確保する
     *
     * 読まないアタッチメントとマルチサンプルはレンダーバッファに、読むアタッチメントはテクスチャに
     * なるが、その振り分けは {@link WebGL2Device.createTexture} が行う。
     *
     * @param format          - フォーマット
     * @param type            - コンテナの種別
     * @param sampler         - サンプリングするときのサンプラ
     * @param copy_src        - コピー元にできるようにするか
     * @param mip_level_count - ミップレベル数
     */
    private _allocAttachment( format:          TextureFormat.Format,
                              type:            FrameBuffer.ContainerType,
                              sampler:         SamplerState,
                              copy_src:        boolean = false,
                              mip_level_count: number = 1 ): GpuTexture
    {
        const sampled = ( type === FrameBuffer.ContainerType.TEXTURE );
        const sample_count = this._samples > 0 ? this._samples : 1;

        if ( sampled && sample_count > 1 ) {
            // WebGL2 にマルチサンプルテクスチャは無い
            throw new Error( "FrameBuffer: multisample requires RENDER_BUFFER containers" );
        }

        const attachment = this._glenv.device.createTexture( {
            width:  this._width,
            height: this._height,
            format,
            mip_level_count,
            sample_count,
            usage:  { sampled, render_target: true, copy_src },
            sampler,
        } );

        return attachment;
    }


    /** サンプルできるアタッチメントだけを通す */
    private _sampleable( attachment: GpuTexture | null ): GpuTexture | null
    {
        return ( attachment !== null && attachment.usage.sampled ) ? attachment : null;
    }


    /**
     * このフレームバッファのアタッチメントに対応するレンダーパスのディスクリプタ。
     * パイプラインは描画先のフォーマットを参照するため、`*Pipeline.option()` に渡す。
     *
     * @throws Error
     * アタッチメントのフォーマットが {@link TextureFormat} の表に無いとき
     */
    get render_pass(): RenderPass
    {
        if ( this._render_pass !== undefined ) {
            return this._render_pass;
        }

        this._render_pass = new RenderPass( {
            color: this._color_container_options.map(
                option => ( { format: option.option.format } ) ),
            depth_stencil: this._depth_container_option
                ? { format: this._depth_container_option.option.format }
                : null,
            // 実際の値を持たせる。丸めると描画先と食い違う
            sample_count: this._samples > 0 ? this._samples : 1,
            dither:       this._dither,
        } );
        return this._render_pass;
    }


    /**
     * バッファの生成
     */
    private _initialize(): void
    {
        if ( this._initialized ) {
            return;
        }

        // 生成は getter 経由でも走るので、呼び出し側が生の gl でバインドしたレンダーバッファを
        // 確保の bind が踏み潰さないよう戻す (WebGL2 だけが持つ状態)
        const gl = ( this._glenv.backend === Device.Backend.WEBGL2 ) ? this._glenv.context : null;
        const prev_renderbuffer = gl ? gl.getParameter( gl.RENDERBUFFER_BINDING ) as WebGLRenderbuffer | null : null;
        try {
            this._create();
        }
        catch ( e ) {
            // 初期化に失敗したときは、再試行前に確保済みのアタッチメントを解放する。
            this._release();
            throw e;
        }
        finally {
            if ( gl ) {
                gl.bindRenderbuffer( gl.RENDERBUFFER, prev_renderbuffer );
            }
        }

        this._initialized = true;
    }


    /**
     * アタッチメントを確保する。確保したものはその場で記録し、途中で失敗したとき {@link _release} が拾えるようにする
     */
    private _create(): void
    {
        this._color_containers = [];
        for ( const color_container of this._color_container_options ?? [] ) {
            const type = color_container.type || FrameBuffer.ContainerType.RENDER_BUFFER;
            const c_option = color_container.option;
            this._color_containers.push( this._allocAttachment(
                c_option.format, type, c_option.sampler ?? SamplerState.LINEAR_REPEAT,
                c_option.copy_src ?? false,
                c_option.mipmap ? GpuTexture.mipLevelCount( this._width, this._height ) : 1 ) );
        }

        this._depth_owned = true;
        if ( this._depth_container_option ) {
            const type = this._depth_container_option.type || FrameBuffer.ContainerType.RENDER_BUFFER;
            const d_option = this._depth_container_option.option;
            const adopt = this._depth_container_option.adopt;
            if ( adopt !== undefined ) {
                // 他のフレームバッファの深度を設定する。実体は持ち主が消す
                this._depth_owned = false;
                this._depth_container = adopt;
            }
            else {
                // 深度は NEAREST / CLAMP でサンプリングする (読むのは texelFetch なので実質使わない)
                this._depth_container = this._allocAttachment(
                    d_option.format, type, SamplerState.NEAREST_CLAMP );
            }
        }

        // 不完全な組み合わせは、最初のパスを待たずにここで投げる
        this._glenv.device.prepareTargets( this._targetsOrEmpty() );
    }


    /**
     * リソースを破棄する
     */
    dispose(): void
    {
        if ( !this._initialized ) return;
        if ( active_frame_buffer === this ) {
            throw new Error("Invalid status: cannot dispose active frame buffer");
        }
        this._release();
    }


    /** 持っているアタッチメントを破棄して未初期化へ戻す */
    private _release(): void
    {
        this._glenv.device.releaseTargets( this._targetsOrEmpty() );
        this._color_containers.forEach( attachment => attachment.destroy() );
        this._color_containers = [];
        if ( this._depth_container ) {
            // `adopt` した深度は持ち主が消す
            if ( this._depth_owned ) this._depth_container.destroy();
            this._depth_container = undefined;
        }
        this._initialized = false;
    }


    /** いま持っているアタッチメントの組。{@link targets} と違って確保を始めない (作りかけの解放に使う) */
    private _targetsOrEmpty(): RenderPass.Targets
    {
        return { color: this._color_containers.slice(), depth_stencil: this._depth_container };
    }


    /**
     * このフレームバッファのアタッチメントを {@link RenderPass.Targets} として取得する
     *
     * {@link Device.beginRenderPass} へ渡す。実体は登録済みなので、エンコーダは
     * ここが持っているのと同じフレームバッファへ描く。
     *
     * @throws Error
     * アタッチメントを {@link GpuTexture} で包めないとき
     */
    get targets(): RenderPass.Targets
    {
        this._initialize();

        const color: GpuTexture[] = [];
        for ( let i = 0; i < this._color_containers.length; ++i ) {
            const attachment = this.colorAttachment( i );
            if ( attachment === null ) {
                throw new Error( `mapray: color attachment ${i} cannot be described` );
            }
            color.push( attachment );
        }
        return { color, depth_stencil: this.depthAttachment() ?? undefined };
    }


    get width(): number { return this._width; }

    get height(): number { return this._height; }

    /** マルチサンプル数。0 なら単一サンプル */
    get samples(): number { return this._samples; }

    /**
     * フレームバッファをバインドする。
     * 呼び出し側がバインド・アンバインドが対応するように使用する。
     *
     * WebGL2 では実際に描画先を切り替える。点群の GL を直接呼ぶ描画 (`RenderStage.withLegacyState`) が、パスの外でこのバインドへ描くため。
     * WebGPU には描画先の状態が無いので {@link getActiveFrameBuffer} の記録だけを行い、
     * エンコーダはそこから {@link render_pass} と {@link targets} を取得する。
     */
    bind(): void
    {
        this._initialize();
        if ( this._glenv.backend === Device.Backend.WEBGL2 ) {
            // 入れ子は許す。外側の描画先は unbind で戻る
            const device = this._glenv.webgl2_device;
            device.framebuffers.push( device.framebufferFor( this.targets ) );
        }
        binding_stack.push( this );
        active_frame_buffer = this;
    }


    /**
     * フレームバッファをアンバインドする。
     * 呼び出し側がバインド・アンバインドが対応するように使用する。
     */
    unbind(): void
    {
        if ( active_frame_buffer !== this ) {
            throw new Error("Invalid status");
        }
        if ( this._glenv.backend === Device.Backend.WEBGL2 ) {
            this._glenv.webgl2_device.framebuffers.pop();
        }
        binding_stack.pop();
        active_frame_buffer = binding_stack[binding_stack.length - 1];
    }


    /**
     * フレームバッファのサイズを変更します
      
     * この関数がバインド中に呼ばれると例外がスローされます。
     * この関数が呼ばれた時点で現在のリソースは破棄され、次回リソースが取得される時点で再生成されます。
     */
    setSize( width: number, height: number ): void
    {
        if ( this._width === width && this._height === height && this._initialized ) return;

        this.dispose();

        this._width = width;
        this._height = height;
    }
}



/** @internal */
namespace FrameBuffer {


export interface ColorContainerOption {
    type: FrameBuffer.ContainerType;
    option: {
        /** アタッチメントのフォーマット。GL の 3 つ組は {@link TextureFormat.toWebGL2} が導く */
        format: TextureFormat.Format;

        /**
         * サンプラ
         *
         * {@link mipmap} を立てても、縮小はレベル 0 だけをサンプリングするので、ミップフィルタは
         * {@link SamplerState.MipFilter.NONE} のものを渡す。
         *
         * @defaultValue {@link SamplerState.LINEAR_REPEAT}
         */
        sampler?: SamplerState;

        /**
         * コピー元にできるようにするか
         *
         * `Device.readTargetSync` は WebGPU でこのアタッチメントをキャンバスへコピーするので、同期で読む
         * 描画先はこれを立てる。WebGL2 では意味を持たない (`readPixels` はフレームバッファから読む)。
         */
        copy_src?: boolean;

        /**
         * 寸法に応じた全ミップレベルを持たせる。省略時はレベル 0 だけ
         *
         * 描き込むのはレベル 0 だけ。残りは読む側が {@link GpuTexture.generateMipmaps} で作る。
         */
        mipmap?: boolean;
    };
}


export interface DepthContainerOption {
    type: FrameBuffer.ContainerType;
    option: {
        /** アタッチメントのフォーマット。GL の 3 つ組は {@link TextureFormat.toWebGL2} が導く */
        format: TextureFormat.Format;
    }

    /**
     * 他のフレームバッファが持つ深度アタッチメントを設定する
     *
     * 渡すと確保せずそれを設定し、{@link dispose} でも消さない。深度テストを共有する描画先のため。
     * `option.format` と `samples` は設定する側と一致させること。
     */
    adopt?: GpuTexture;
}


export interface Option {

    /** テクスチャオプションの配列 */
    color_containers?: ColorContainerOption[];

    /** 深度テクスチャオプション */
    depth_container?: DepthContainerOption;

    /**
     * マルチサンプル数。0 (既定) なら単一サンプル。
     *
     * 1 以上を指定するときは、すべてのコンテナが RENDER_BUFFER でなければ
     * ならない (WebGL2 にマルチサンプルテクスチャは無い)。内容を読むには
     * `blitFramebuffer` で単一サンプルのフレームバッファへ解決する。
     */
    samples?: number;

    /** このフレームバッファへ描くパスでディザリングをするか ({@link RenderPass.dither})。省略時は `true` */
    dither?: boolean;
}



/**
 * 要素型の列挙型
 */
export const enum ContainerType {
    RENDER_BUFFER = "@@_FrameBuffer.ContainerType.RENDER_BUFFER",
    TEXTURE       = "@@_FrameBuffer.ContainerType.TEXTURE",
}



export function getActiveFrameBuffer() {
    return active_frame_buffer;
}



} // FrameBuffer



let active_frame_buffer: FrameBuffer | undefined;

/**
 * {@link FrameBuffer.bind} で積まれたものだけを持つ
 *
 * GL のバインディングは `WebGL2Framebuffers` が持つ。こちらは {@link getActiveFrameBuffer} 用で、
 * レンダーパスが積んだ描画先は入らない。
 */
const binding_stack: FrameBuffer[] = [];



export default FrameBuffer;
