/**
 * GPU デバイス (WebGL2)
 *
 * {@link Device} の WebGL2 実装。WebGL2 コンテキストと拡張を取得し、描画リソースを管理する。
 *
 * @internal
 */

import Device from "../Device";
import GpuBuffer from "../GpuBuffer";
import GpuTexture from "../GpuTexture";
import GpuTextureView from "../GpuTextureView";
import WebGL2Renderbuffer from "./WebGL2Renderbuffer";
import RenderPipeline from "../RenderPipeline";
import WebGL2Buffer from "./WebGL2Buffer";
import WebGL2Texture from "./WebGL2Texture";
import WebGL2DynamicBuffers from "./WebGL2DynamicBuffers";
import WebGL2GpuTimings from "./WebGL2GpuTimings";
import WebGL2SamplerCache from "./WebGL2SamplerCache";
import WebGL2BindGroupCache from "./WebGL2BindGroupCache";
import WebGL2UniformWriterCache from "./WebGL2UniformWriterCache";
import WebGL2RenderState from "./WebGL2RenderState";
import WebGL2VertexAttribs from "./WebGL2VertexAttribs";
import WebGL2Framebuffers from "./WebGL2Framebuffers";
import WebGL2TextureBinder from "./WebGL2TextureBinder";
import WebGL2UniformBlockBindings from "./WebGL2UniformBlockBindings";
import type BindGroup from "../BindGroup";
import type BindGroupLayout from "../BindGroupLayout";
import RenderPass from "../RenderPass";
import type RenderState from "../RenderState";
import type RenderPassEncoder from "../RenderPassEncoder";
import type ComputePassEncoder from "../ComputePassEncoder";
import type ComputePipeline from "../ComputePipeline";
import TextureFormat from "../TextureFormat";
import WebGL2BindGroup from "./WebGL2BindGroup";
import WebGL2RenderPass from "./WebGL2RenderPass";
import WebGL2RenderPassEncoder from "./WebGL2RenderPassEncoder";
import WebGL2RenderPipeline from "./WebGL2RenderPipeline";
import WebGL2CanvasPresenter from "./WebGL2CanvasPresenter";


/**
 * uniform バッファの動的オフセットに使う最小アライメント
 *
 * ブロックの大きさは 16 の倍数なので、デバイスのアライメントが 16 バイト未満でも、ブロックを 16 バイト境界にそろえる。
 */
const MIN_UNIFORM_BYTE_ALIGNMENT = 16;


/** IEEE 754 binary16 のビット列を number にする */
function halfToFloat( h: number ): number
{
    const sign = ( h & 0x8000 ) ? -1 : 1;
    const exp  = ( h >> 10 ) & 0x1F;
    const frac = h & 0x3FF;
    if ( exp === 0 )  return sign * frac * 2 ** -24;
    if ( exp === 31 ) return frac ? NaN : sign * Infinity;
    return sign * ( 1 + frac / 1024 ) * 2 ** ( exp - 15 );
}


/** パスの記録の間にパスの外から呼ぶと順序が入れ替わる GL 呼び出し ({@link WebGL2Device._guardPassOrder}) */
const PASS_ORDERED_CALLS = [
    "drawArrays", "drawElements", "drawArraysInstanced", "drawElementsInstanced", "drawRangeElements",
    "clear", "clearBufferfv", "clearBufferiv", "clearBufferuiv", "clearBufferfi",
    "readPixels", "bindFramebuffer", "blitFramebuffer", "drawBuffers",
];


class WebGL2Device extends Device {

    /** `WebGL2RenderingContext` インタフェース */
    readonly context: WebGL2RenderingContext;

    /** サンプラーの共有キャッシュ */
    readonly sampler_cache: WebGL2SamplerCache;

    /** {@link create} が取得した拡張。無い拡張は `null` */
    readonly extensions: Readonly<WebGL2Device.Extensions>;

    /** テクスチャユニットへのバインド */
    readonly bind_group_cache: WebGL2BindGroupCache;

    /**
     * uniform 書き出しの共有キャッシュ
     *
     * GL を直接呼ぶ描画のマテリアル (`Material.sendUniforms`) が使う。ライターを作ると同期問い合わせの
     * `getUniformLocation` が走るので、(プログラム, ブロック) ごとに 1 回だけ作る
     */
    readonly uniform_writer_cache: WebGL2UniformWriterCache;

    /** レンダーステートの適用。`gl.enable` を直接呼ぶとキャッシュと一致しなくなる */
    readonly render_state: WebGL2RenderState;

    /** 有効な頂点属性配列。`gl.enableVertexAttribArray` を直接呼ぶとキャッシュと一致しなくなる */
    readonly vertex_attribs: WebGL2VertexAttribs;

    /** フレームバッファのバインド管理。直接 `gl.bindFramebuffer` を呼ぶとキャッシュと一致しなくなる */
    readonly framebuffers: WebGL2Framebuffers;

    /** テクスチャユニットのバインド。`gl.bindTexture` を直接呼ぶとキャッシュと一致しなくなる */
    readonly texture_binder: WebGL2TextureBinder;

    /** uniform ブロックのバインドポイントにバインドしたバッファ。`gl.bindBufferBase` を直接呼ぶとキャッシュと一致しなくなる */
    readonly uniform_block_bindings: WebGL2UniformBlockBindings;


    private constructor( canvas:     HTMLCanvasElement,
                         context:    WebGL2RenderingContext,
                         page_bytes: number,
                         extensions: WebGL2Device.Extensions,
                         antialias:  Device.Antialias = "msaa" )
    {
        super( canvas );

        this.extensions = Object.freeze( extensions );

        this._features = new Set( [
            Device.Feature.MULTISAMPLE_COPY,
            Device.Feature.DIRECT_READ,
            ...( extensions.EXT_color_buffer_float ? [ Device.Feature.COLOR_BUFFER_FLOAT ] : [] ),
            ...( extensions.EXT_color_buffer_half_float ? [ Device.Feature.COLOR_BUFFER_HALF_FLOAT ] : [] ),
            ...( extensions.WEBGL_compressed_texture_s3tc ? [ Device.Feature.TEXTURE_COMPRESSION_BC ] : [] ),
            ...( extensions.WEBGL_compressed_texture_s3tc_srgb ? [ Device.Feature.TEXTURE_COMPRESSION_BC_SRGB ] : [] ),
            ...( extensions.WEBGL_compressed_texture_etc ? [ Device.Feature.TEXTURE_COMPRESSION_ETC2 ] : [] ),
            ...( extensions.EXT_disjoint_timer_query_webgl2 ? [ Device.Feature.TIMESTAMP_QUERY ] : [] ),
        ] );

        this.context       = context;
        this._guardPassOrder( context );
        this.sampler_cache = new WebGL2SamplerCache( context, extensions.EXT_texture_filter_anisotropic );
        this.bind_group_cache = new WebGL2BindGroupCache( context );
        this.uniform_writer_cache = new WebGL2UniformWriterCache( context );
        this.render_state  = new WebGL2RenderState( context );
        this.vertex_attribs = new WebGL2VertexAttribs( context );
        this.framebuffers   = new WebGL2Framebuffers( context );
        this.texture_binder = WebGL2TextureBinder.of( context );
        this.uniform_block_bindings = WebGL2UniformBlockBindings.of( context );
        this.texture_binder.setSamplerCache( this.sampler_cache );

        const aniso_ext = extensions.EXT_texture_filter_anisotropic;
        this._limits = Object.freeze( {
            max_texture_dimension_2d: context.getParameter( context.MAX_TEXTURE_SIZE ) as number,
            max_canvas_dimension:     Infinity,
            max_storage_buffer_size:  0,
            max_combined_textures:    this.texture_binder.max_units,
            max_anisotropy:           aniso_ext ? context.getParameter( aniso_ext.MAX_TEXTURE_MAX_ANISOTROPY_EXT ) as number : 1,
        } );
        this._max_fragment_textures = context.getParameter( context.MAX_TEXTURE_IMAGE_UNITS ) as number;
        this._max_vertex_textures   = context.getParameter( context.MAX_VERTEX_TEXTURE_IMAGE_UNITS ) as number;
        this._max_msaa_samples      = WebGL2Device._maxMsaaSamples( context );
        this._canvas_render_pass    = WebGL2Device._canvasRenderPass( context );
        this._render_pass  = new WebGL2RenderPass( context, this.framebuffers );

        this._dynamic_buffers = new WebGL2DynamicBuffers( context, {
            page_bytes,
            byte_alignment: Math.max( context.getParameter( context.UNIFORM_BUFFER_OFFSET_ALIGNMENT ) as number,
                                      MIN_UNIFORM_BYTE_ALIGNMENT ),
        } );
        this._timings = new WebGL2GpuTimings( context, extensions.EXT_disjoint_timer_query_webgl2 );

        this._antialias = antialias;
        this._canvas_presenter = antialias === "fxaa" ? new WebGL2CanvasPresenter( context ) : null;
        // 点群の GL を直接呼ぶ描画は、パスを開かずに追跡中の描画先へ描く。最初のパスより前に代わりの描画先を据える
        this.beginFrame();
    }


    /** キャンバスから WebGL2 のコンテキストを取得する。取れなければ `null` */
    private static _getContext( canvas: HTMLCanvasElement,
                                attributes?: WebGLContextAttributes ): WebGL2RenderingContext | null
    {
        return canvas.getContext( "webgl2", attributes ) as WebGL2RenderingContext | null;
    }


    /**
     * WebGL2 のコンテキストが取れるか
     *
     * 確かめるために作ったコンテキストはすぐ解放する。
     */
    static isSupported(): boolean
    {
        if ( typeof document === "undefined" ) return false;
        const context = WebGL2Device._getContext( document.createElement( "canvas" ) );
        if ( !context ) return false;
        context.getExtension( "WEBGL_lose_context" )?.loseContext();
        return true;
    }


    /**
     * 指定のキャンバスに描画するデバイスを生成する
     *
     * @param canvas  - 描画先のキャンバス
     * @param options - オプション
     *
     * @throws Error
     * WebGL2 が使えないとき
     */
    static create( canvas:  HTMLCanvasElement,
                   options: Device.Option = {} ): WebGL2Device
    {
        const resolved = Device.resolveOption( options );
        resolved.fit_canvas( Infinity );
        // ブラウザのマルチサンプルは MSAA のときだけ使う。FXAA は代わりの描画先へ描いてから写す ({@link WebGL2CanvasPresenter})
        const context = WebGL2Device._getContext( canvas, { depth: true, antialias: resolved.antialias === "msaa", stencil: true } );
        if ( !context ) {
            throw new Error( "It doesn't appear your computer can support WebGL2." );
        }

        return new WebGL2Device( canvas, context,
                                 resolved.uniform_page_bytes,
                                 WebGL2Device._getExtensions( context ),
                                 resolved.antialias );
    }


    /**
     * 使う拡張を取得する
     *
     * WebGL の拡張は `getExtension()` を呼ぶまで有効にならない。接頭辞つきの名前は、古いブラウザが公開する名前。
     */
    private static _getExtensions( gl: WebGL2RenderingContext ): WebGL2Device.Extensions
    {
        return {
            OES_element_index_uint: gl.getExtension( "OES_element_index_uint" ),
            EXT_texture_filter_anisotropic:
                gl.getExtension( "EXT_texture_filter_anisotropic" ) ||
                gl.getExtension( "WEBKIT_EXT_texture_filter_anisotropic" ) ||
                gl.getExtension( "MOZ_EXT_texture_filter_anisotropic" ),
            // RGBA16F を描画できるようにする拡張は 2 つある。iOS Safari は half だけを公開する
            EXT_color_buffer_float: gl.getExtension( "EXT_color_buffer_float" ),
            EXT_color_buffer_half_float: gl.getExtension( "EXT_color_buffer_half_float" ),
            WEBGL_compressed_texture_s3tc:
                gl.getExtension( "WEBGL_compressed_texture_s3tc" ) ||
                gl.getExtension( "WEBKIT_WEBGL_compressed_texture_s3tc" ),
            WEBGL_compressed_texture_s3tc_srgb: gl.getExtension( "WEBGL_compressed_texture_s3tc_srgb" ),
            WEBGL_compressed_texture_etc: gl.getExtension( "WEBGL_compressed_texture_etc" ),
            EXT_disjoint_timer_query_webgl2: gl.getExtension( "EXT_disjoint_timer_query_webgl2" ),
        };
    }


    /** 常に {@link Device.Backend.WEBGL2} */
    override get backend(): Device.Backend { return Device.Backend.WEBGL2; }


    /** WebGL2 に compute・storage バッファ・indirect は無い。`blitFramebuffer` は深度もマルチサンプルもコピーでき、`readPixels` は描画先を直接読む。色・圧縮テクスチャ・GPU 時間の計測は拡張の有無で決まる */
    override get features(): ReadonlySet<Device.Feature> { return this._features; }


    /** 生成時に読んだ `MAX_TEXTURE_SIZE`・`MAX_TEXTURE_MAX_ANISOTROPY_EXT` と、{@link texture_binder} が読んだ `MAX_COMBINED_TEXTURE_IMAGE_UNITS` */
    override get limits(): Device.Limits { return this._limits; }


    override get antialias(): Device.Antialias { return this._antialias; }


    /** 生成時に読んだコンテキストの属性 (深度とステンシルの有無) と、既定のフレームバッファの `SAMPLES` から作ったもの */
    override get canvas_render_pass(): RenderPass { return this._canvas_render_pass; }


    /** GL は三角形の最後の頂点の値を取る */
    override get provoking_vertex(): Device.ProvokingVertex { return Device.ProvokingVertex.LAST; }


    /** {@link WebGL2RenderPipeline.vertexFormatOf} */
    override vertexFormatOf( attribute: RenderPipeline.Attribute ): string
    {
        return WebGL2RenderPipeline.vertexFormatOf( attribute );
    }


    /**
     * テクスチャの数だけを見る (サンプラはテクスチャのユニットに含まれる)
     *
     * 合計の上限は、作業用のユニット ({@link WebGL2TextureBinder.work_unit}) を除いた数。
     */
    override textureBudgetExcess( usage: Device.TextureUsage ): Device.TextureBudgetExcess | null
    {
        const kind = "textures";
        if ( usage.fragment_textures > this._max_fragment_textures ) {
            return { kind, stage: "fragment", used: usage.fragment_textures, limit: this._max_fragment_textures };
        }
        if ( usage.vertex_textures > this._max_vertex_textures ) {
            return { kind, stage: "vertex", used: usage.vertex_textures, limit: this._max_vertex_textures };
        }
        const combined = usage.fragment_textures + usage.vertex_textures;
        if ( combined > this.texture_binder.work_unit ) {
            return { kind, stage: "combined", used: combined, limit: this.texture_binder.work_unit };
        }
        return null;
    }


    /**
     * 生成時に読んだ `MAX_SAMPLES` と RGBA16F のマルチサンプル対応数で丸める
     *
     * WebGL2 は `MAX_SAMPLES` 以下の任意の値を受け付けるが、シーンの色は RGBA16F なので
     * そのマルチサンプル対応も問い合わせる (`EXT_color_buffer_float` があっても保証されない)。
     */
    override quantizeSampleCount( requested: number ): number
    {
        return Math.min( requested, this._max_msaa_samples );
    }


    /** {@link quantizeSampleCount} の上限。2 未満は 0 (マルチサンプルにできない) */
    private static _maxMsaaSamples( gl: WebGL2RenderingContext ): number
    {
        const max_samples = Number( gl.getParameter( gl.MAX_SAMPLES ) );

        // 対応サンプル数が降順で返る。空 (または null) なら RGBA16F はマルチサンプルにできない
        const supported = gl.getInternalformatParameter( gl.RENDERBUFFER, gl.RGBA16F, gl.SAMPLES );
        const fp16_samples = ( supported && supported.length > 0 ) ? Number( supported[0] ) : 0;

        const samples = Math.min(
            Number.isFinite( max_samples ) ? max_samples : 0,
            Number.isFinite( fp16_samples ) ? fp16_samples : 0 );
        return ( samples >= 2 ) ? samples : 0;
    }


    /** 既定のフレームバッファ (キャンバス) へ描くパス。コンテキストを作った直後に呼ぶ */
    private static _canvasRenderPass( gl: WebGL2RenderingContext ): RenderPass
    {
        const attributes = gl.getContextAttributes();
        const has_depth   = attributes?.depth   ?? true;
        const has_stencil = attributes?.stencil ?? false;
        const samples = gl.getParameter( gl.SAMPLES ) as number;

        return new RenderPass( {
            color: [ { format: TextureFormat.Format.RGBA8 } ],
            depth_stencil: has_depth
                ? { format: has_stencil ? TextureFormat.Format.DEPTH24_STENCIL8
                                        : TextureFormat.Format.DEPTH24 }
                : null,
            // 実際の値を持たせる。丸めると描画先と食い違う
            sample_count: samples > 0 ? samples : 1,
        } );
    }


    /**
     * WebGL のステートキャッシュを無効化する
     *
     * WebGL の状態がキャッシュを経由せずに変更された可能性がある場合に呼ぶ。
     * 描画先 ({@link framebuffers}) は毎回設定する。有効な頂点属性の記録は
     * {@link WebGL2VertexAttribs.invalidate} のとおり維持する。
     *
     * @param for_builtin - `true` の場合、組み込みマテリアルが変更しない divisor、VAO、uniform ブロックのバインドを保持する
     */
    invalidateStateTracking( for_builtin: boolean = false ): void
    {
        this.render_state.invalidate( for_builtin );
        this.texture_binder.invalidateAll();
        this.sampler_cache.forgetBindings();
        if ( !for_builtin ) {
            this.render_state.forgetScissor();
            this.render_state.forgetOutsidePass();
            this.vertex_attribs.invalidate();
            this.uniform_block_bindings.invalidate();
        }
    }


    /**
     * パス外で直接描画するときのレンダーステートとビューポートを設定する
     *
     * 設定時はキャッシュを無効化し、すべての項目を `state` の値にそろえる。
     * ビューポートは、同じ描画先へパスを開くときと同じ値にする。
     *
     * 同じ描画先とレンダーステートで直接描画を繰り返す間は、最初の 1 回だけ設定する。
     * パスの開始やクリアで状態が変わった場合は設定し直す。詳細は {@link WebGL2RenderState.applyOutsidePass} を参照。
     *
     * @param state   - レンダーステート
     * @param targets - 描画先のアタッチメント
     */
    applyStateOutsidePass( state: RenderState, targets: RenderPass.Targets ): void
    {
        this.render_state.restoreScissor();
        if ( !this.render_state.applyOutsidePass( state, this._framebufferOf( targets ) ) ) return;
        const { width, height } = this.extentOf( targets );
        this.context.viewport( 0, 0, width, height );
    }


    /** ページごとに `UNIFORM_BUFFER` を持つ {@link WebGL2DynamicBuffers} */
    override get dynamic_buffers(): WebGL2DynamicBuffers { return this._dynamic_buffers; }


    /** `TIME_ELAPSED_EXT` のクエリで測る {@link WebGL2GpuTimings} */
    override get timings(): WebGL2GpuTimings { return this._timings; }


    /** {@link WebGL2BindGroup} を生成する。 */
    override createBindGroup( layout:    BindGroupLayout,
                              resources: BindGroup.Resources ): BindGroup
    {
        return new WebGL2BindGroup( this.context, this.sampler_cache, layout, resources );
    }


    /** `gl.clear()` で消す。閉じたマスクは開いてから使い、後でステートキャッシュを捨てる */
    override clearTargets( pass:     RenderPass,
                           targets:  RenderPass.Targets = {},
                           color?:   [ number, number, number, number ],
                           depth?:   number ): void
    {
        const gl = this.context;
        const framebuffer = this._framebufferOf( targets );
        this.render_state.restoreScissor();
        // クリアもディザリングされる
        this.render_state.applyDither( pass.dither );
        this.framebuffers.push( framebuffer );
        try {
            let mask = color === undefined ? 0 : WebGL2RenderPass.clearColors( gl, framebuffer, pass.color, color );
            if ( depth !== undefined ) {
                gl.depthMask( true );
                gl.clearDepth( depth );
                mask |= gl.DEPTH_BUFFER_BIT;
            }
            if ( mask !== 0 ) gl.clear( mask );
        }
        finally {
            // クリアのために変更した書き込みマスクを、次の描画で設定し直す。
            this.render_state.invalidate( true );
            this.render_state.forgetOutsidePass();
            this.framebuffers.pop();
        }
    }


    /**
     * `gl.readPixels` で読み、行を上から下へ並べ替える
     *
     * float は `EXT_color_buffer_float` があれば `FLOAT` で読む。無ければ `HALF_FLOAT` で読んで変換する
     * (RGBA16F を `FLOAT` で読めるのはその拡張があるときだけ)。
     */
    protected override _readTargetSync( pass:        RenderPass,
                                        targets:     RenderPass.Targets,
                                        x:           number,
                                        y:           number,
                                        width:       number,
                                        height:      number,
                                        color_index: number,
                                        float:       boolean ): Uint8Array | Float32Array
    {
        const gl = this.context;
        const attachment = targets.color?.[color_index];
        if ( attachment !== undefined ) {
            if ( TextureFormat.isUnsignedInteger( attachment.format ) ) {
                throw new Error( "mapray: WebGL2 readTargetSync does not support integer color attachments" );
            }
            const texture = attachment instanceof GpuTextureView ? attachment.texture : attachment;
            if ( texture.sample_count > 1 ) {
                throw new Error( "mapray: WebGL2 readTargetSync requires a resolved color attachment" );
            }
        }
        const length = width * height * 4;
        const half = float && !this.features.has( Device.Feature.COLOR_BUFFER_FLOAT );
        const out = float ? new Float32Array( length ) : new Uint8Array( length );
        const read = half ? new Uint16Array( length ) : out;
        // `readPixels` の y は下端から数える
        const gl_y = this.extentOf( targets ).height - y - height;

        // キャンバスの表示結果は resolveCanvas が既定のフレームバッファに書く。
        const framebuffer = targets.color === undefined && targets.depth_stencil === undefined
                          ? null : this._framebufferOf( targets );
        this.framebuffers.push( framebuffer );
        try {
            if ( color_index !== 0 ) {
                gl.readBuffer( gl.COLOR_ATTACHMENT0 + color_index );
            }
            try {
                gl.readPixels( x, gl_y, width, height, gl.RGBA,
                               float ? ( half ? gl.HALF_FLOAT : gl.FLOAT ) : gl.UNSIGNED_BYTE, read );
            }
            finally {
                if ( color_index !== 0 ) gl.readBuffer( gl.COLOR_ATTACHMENT0 );
            }
        }
        finally {
            this.framebuffers.pop();
        }
        if ( half ) {
            for ( let i = 0; i < length; ++i ) out[i] = halfToFloat( read[i] );
        }
        // `readPixels` の 1 行目は下端。行の並びを WebGPU 側 (上端が 1 行目) へ揃える
        WebGL2Device._flipRows( out, width, height );
        return out;
    }


    /**
     * ピクセルの行を上下反転する
     *
     * @param pixels - RGBA のピクセルデータ
     * @param width  - 幅
     * @param height - 高さ
     */
    private static _flipRows( pixels: Uint8Array | Float32Array, width: number, height: number ): void
    {
        const row_length = width * 4;
        const row = pixels.slice( 0, row_length );

        for ( let y = 0; y < height >> 1; ++y ) {
            const top    = y * row_length;
            const bottom = ( height - 1 - y ) * row_length;
            row.set( pixels.subarray( top, top + row_length ) );
            pixels.set( pixels.subarray( bottom, bottom + row_length ), top );
            pixels.set( row, bottom );
        }
    }


    /** コマンドを記録し、`end()` でまとめて実行する {@link WebGL2RenderPassEncoder} を返す */
    override beginRenderPass( pass:    RenderPass,
                              targets: RenderPass.Targets = {} ): RenderPassEncoder
    {
        const resolve_targets = targets.resolve;
        if ( resolve_targets !== undefined ) this._validateResolveTargets( targets.color, resolve_targets );

        // アタッチメントを省略したらキャンバス。自前で組んだフレームバッファへ描くときは
        // `framebuffers.register` で登録しておけば同じものが返る
        const framebuffer = this._framebufferOf( targets );
        const resolve = resolve_targets !== undefined && framebuffer !== null
            ? this._resolvesFor( resolve_targets, framebuffer ) : [];

        const viewport = this.extentOf( targets );
        ++this._pass_scope.open;
        return new WebGL2RenderPassEncoder( this.context, this._render_pass,
                                            this.render_state, this.vertex_attribs,
                                            pass, framebuffer, resolve,
                                            this.sampler_cache, viewport, this._pass_scope );
    }


    /** パスのコマンドは各エンコーダの `end()` で実行し終えているので何もしない */
    override submit(): void
    {
    }


    /**
     * 描画先に対応するフレームバッファ
     *
     * 深度アタッチメントだけを指定した場合も、専用のフレームバッファを使う。
     *
     * @param targets - アタッチメントの組
     *
     * @throws Error
     * カラーアタッチメントが空で、深度アタッチメントもない場合。WebGL では不完全なフレームバッファになる
     */
    private _framebufferOf( targets: RenderPass.Targets ): WebGLFramebuffer | null
    {
        const has_color = targets.color !== undefined;
        const has_depth = targets.depth_stencil !== undefined;
        if ( !has_color && !has_depth ) return this.framebuffers.canvas;
        if ( !has_depth && targets.color!.length === 0 ) {
            throw new Error( "mapray: the render targets have no attachment" );
        }
        return this.framebufferFor( targets );
    }


    /**
     * 解決先を全て検証してからフレームバッファを確保する。
     * マルチサンプルの読み出しでは `blitFramebuffer` の矩形が一致していなければならない。
     */
    private _validateResolveTargets( color: RenderPass.Targets["color"],
                                     resolve: NonNullable<RenderPass.Targets["resolve"]> ): void
    {
        for ( let i = 0; i < resolve.length; ++i ) {
            const target = resolve[i];
            if ( target === undefined ) continue;

            const source = color?.[i];
            if ( source === undefined ) {
                throw new Error( `mapray: resolve target ${i} has no color attachment` );
            }
            if ( source.width !== target.width || source.height !== target.height ) {
                throw new Error(
                    `mapray: resolve target ${i} is ${target.width}x${target.height}, ` +
                    `but the attachment is ${source.width}x${source.height}` );
            }
        }
    }


    /** 解決先を色アタッチメント1枚のフレームバッファに割り当てる。 */
    private _resolvesFor( resolve: NonNullable<RenderPass.Targets["resolve"]>,
                          framebuffer: WebGLFramebuffer ): WebGL2RenderPass.Resolve[]
    {
        const list: WebGL2RenderPass.Resolve[] = [];
        for ( let i = 0; i < resolve.length; ++i ) {
            const target = resolve[i];
            if ( target === undefined ) continue;
            list.push( {
                color_index: i,
                framebuffer: this._resolveFramebuffer( framebuffer, target ),
                width:       target.width,
                height:      target.height,
            } );
        }
        return list;
    }


    private _resolveFramebuffer( source: WebGLFramebuffer, target: RenderPass.TargetTexture ): WebGLFramebuffer
    {
        const targets = { color: [ target ] };
        const regular = this.framebuffers.forTargets( targets );
        if ( regular !== undefined ) return regular;

        let by_target = this._resolve_framebuffers.get( source );
        if ( by_target === undefined ) {
            by_target = new Map();
            this._resolve_framebuffers.set( source, by_target );
        }
        const known = by_target.get( target );
        if ( known !== undefined ) return known;

        const framebuffer = this._createFramebuffer( targets );
        by_target.set( target, framebuffer );
        return framebuffer;
    }


    private _releaseResolveFramebuffers( source: WebGLFramebuffer ): void
    {
        const resolved = this._resolve_framebuffers.get( source );
        if ( resolved === undefined ) return;
        for ( const framebuffer of resolved.values() ) this.context.deleteFramebuffer( framebuffer );
        this._resolve_framebuffers.delete( source );
    }


    /**
     * 描画先の組に対応するフレームバッファ
     *
     * 同じアタッチメントの組には同じフレームバッファを返す。`FrameBuffer` も同じキャッシュを経由して取得する。
     *
     * @throws Error
     * アタッチメントの組が不完全なとき (例: `EXT_color_buffer_half_float` を取らずに RGBA16F を設定する)
     *
     * @internal
     */
    framebufferFor( targets: RenderPass.Targets ): WebGLFramebuffer
    {
        const known = this.framebuffers.forTargets( targets );
        if ( known !== undefined ) return known;

        const framebuffer = this._createFramebuffer( targets );
        this.framebuffers.register( targets, framebuffer, true );
        return framebuffer;
    }


    private _createFramebuffer( targets: RenderPass.Targets ): WebGLFramebuffer
    {
        const gl = this.context;
        const color = targets.color ?? [];
        const depth = targets.depth_stencil;

        const framebuffer = gl.createFramebuffer();
        if ( framebuffer === null ) {
            throw new Error( "mapray: failed to create a framebuffer" );
        }
        try {
            this.framebuffers.pushPreservingCaller( framebuffer );
            try {
                color.forEach( ( texture, i ) => this._attach( gl.COLOR_ATTACHMENT0 + i, texture ) );
                if ( depth !== undefined ) {
                    this._attach( TextureFormat.hasStencil( depth.format )
                                  ? gl.DEPTH_STENCIL_ATTACHMENT : gl.DEPTH_ATTACHMENT, depth );
                }
                // 色が複数でも drawBuffers は先頭だけに書く既定値のままにする。
                const status = gl.checkFramebufferStatus( gl.FRAMEBUFFER );
                if ( status !== gl.FRAMEBUFFER_COMPLETE ) {
                    throw new Error( `mapray: the framebuffer is incomplete (0x${status.toString( 16 )})` );
                }
            }
            finally {
                this.framebuffers.pop();
            }
        }
        catch ( error ) {
            gl.deleteFramebuffer( framebuffer );
            throw error;
        }

        return framebuffer;
    }


    /**
     * `blitFramebuffer` でコピーする。ウィンドウ座標の行 0 が v = 0 の行なので矩形はそのまま渡す
     *
     * 元がマルチサンプルなら、同じ呼び出しが 1 サンプルの先へ解決する。マルチサンプルから読む `blitFramebuffer` は
     * 元と先の矩形が同じでなければならないが、ここでは常に同じ矩形を渡す。
     */
    protected override _copyTargets( source: RenderPass.Targets, target: RenderPass.Targets,
                                     x: number, y: number, width: number, height: number,
                                     color: boolean, depth: boolean ): void
    {
        const gl = this.context;
        const mask = ( color ? gl.COLOR_BUFFER_BIT : 0 ) | ( depth ? gl.DEPTH_BUFFER_BIT : 0 );
        if ( mask === 0 ) return;

        this.render_state.restoreScissor();
        this.framebuffers.blit( this._framebufferOf( source ), this._framebufferOf( target ), () => {
            gl.blitFramebuffer( x, y, x + width, y + height, x, y, x + width, y + height,
                                mask, gl.NEAREST );
        } );
    }


    /** `invalidateFramebuffer` で捨てる */
    override discardTargets( targets: RenderPass.Targets, option: Device.DiscardOption ): void
    {
        const framebuffer = this._framebufferOf( targets );
        const depth = targets.depth_stencil;
        // キャンバス (既定のフレームバッファか、その代わりの描画先) は色を 1 枚と、深度とステンシルを持つ。
        // 既定のフレームバッファは、深度とステンシルが無くても列挙してよい (無いものは GL が無視する)
        const to_canvas = targets.color === undefined && depth === undefined;
        const colors  = to_canvas ? 1 : ( targets.color?.length ?? 0 );
        const drop_depth   = option.depth === true && ( to_canvas || depth !== undefined );
        const drop_stencil = drop_depth && ( to_canvas || TextureFormat.hasStencil( depth!.format ) );

        this.framebuffers.push( framebuffer );
        try {
            WebGL2RenderPass.invalidate( this.context, framebuffer,
                                         new Array<boolean>( colors ).fill( option.color === true ),
                                         drop_depth, drop_stencil );
        }
        finally {
            this.framebuffers.pop();
        }
    }


    override canvasTextures( _read_color?: boolean ): { color: null, depth: null }
    {
        return { color: null, depth: null };
    }


    /**
     * FXAA のときは、キャンバスの代わりの描画先を、FXAA を掛けて既定のフレームバッファへ写す。
     * それ以外は、既定のフレームバッファをブラウザがリゾルブするので、何もしない
     */
    override resolveCanvas(): void
    {
        const presenter = this._canvas_presenter;
        const targets   = this._canvas_targets;
        if ( presenter === null || targets === null ) return;
        const color = targets.color[0] as WebGL2Texture;
        const restore = this.framebuffers.beginCanvasPresentation();
        try {
            presenter.present( color.handle, color.width, color.height, this.texture_binder );
        }
        finally {
            if ( restore ) this.framebuffers.pop();
            // 生の gl で描いたので、ステートキャッシュを捨てる
            this.invalidateStateTracking();
        }
    }


    /**
     * FXAA の中間フレームバッファを、このフレームのキャンバス描画先にする。
     * 表示後の処理は次のフレームが始まるまで既定のフレームバッファを使う。
     *
     * @internal
     */
    override beginFrame(): void
    {
        if ( this._canvas_presenter === null ) return;
        const width  = this.canvas.width;
        const height = this.canvas.height;

        let targets = this._canvas_targets;
        if ( targets === null || targets.color[0].width !== width || targets.color[0].height !== height ) {
            this._releaseCanvasTargets();
            if ( width === 0 || height === 0 ) return;
            const color = this.createTexture( { width, height, format: TextureFormat.Format.RGBA8, usage: { sampled: true, render_target: true } } );
            const depth = this.createTexture( { width, height, format: TextureFormat.Format.DEPTH24_STENCIL8, usage: { render_target: true } } );
            targets = { color: [ color ], depth_stencil: depth };
            this._canvas_targets = targets;
        }
        this.framebuffers.canvas = this.framebufferFor( targets );
    }


    /** キャンバスの代わりの描画先を破棄する */
    private _releaseCanvasTargets(): void
    {
        const targets = this._canvas_targets;
        if ( targets === null ) return;
        this._canvas_targets = null;
        this.framebuffers.canvas = null;
        this.releaseTargets( targets );
        targets.color[0].destroy();
        targets.depth_stencil.destroy();
    }


    /** 既定のフレームバッファはブラウザがリゾルブするので、何もしない */
    override resolveCanvasInNextPass(): void {}


    /** アタッチメントの組に対応するフレームバッファを組んで、完全かを確かめる ({@link framebufferFor}) */
    override prepareTargets( targets: RenderPass.Targets ): void
    {
        this.framebufferFor( targets );
    }


    /** アタッチメントの組に対応するフレームバッファを消す。無ければ何もしない */
    override releaseTargets( targets: RenderPass.Targets ): void
    {
        const framebuffer = this.framebuffers.forTargets( targets );
        if ( framebuffer === undefined ) return;

        this._releaseResolveFramebuffers( framebuffer );
        if ( this.framebuffers.unregister( framebuffer ) ) this.context.deleteFramebuffer( framebuffer );
    }


    /**
     * アタッチメントを設定する
     *
     * ビューは 2D 配列の 1 レイヤー・1 ミップを `framebufferTextureLayer` で設定する。
     * WebGL2 のマルチサンプルアタッチメントはレンダーバッファで、`framebufferTexture2D`
     * では設定できない。どちらかは `usage.sampled` で決まる。
     *
     * @param attachment - アタッチメントポイント
     * @param texture    - アタッチするリソース
     */
    private _attach( attachment: GLenum, texture: RenderPass.TargetTexture ): void
    {
        const gl = this.context;
        if ( texture instanceof GpuTextureView ) {
            gl.framebufferTextureLayer( gl.FRAMEBUFFER, attachment, ( texture.texture as WebGL2Texture ).handle,
                                        texture.level, texture.layer );
        }
        else if ( texture.usage.sampled ) {
            gl.framebufferTexture2D( gl.FRAMEBUFFER, attachment, gl.TEXTURE_2D,
                                     ( texture as WebGL2Texture ).handle, 0 );
        }
        else {
            gl.framebufferRenderbuffer( gl.FRAMEBUFFER, attachment, gl.RENDERBUFFER,
                                        ( texture as WebGL2Renderbuffer ).handle );
        }
    }


    /** GL バッファを包んだ {@link WebGL2Buffer} を返す */
    override createBuffer( byte_size: number, usage: GpuBuffer.Usage, dynamic: boolean = false ): GpuBuffer
    {
        return new WebGL2Buffer( this.context, byte_size, usage, dynamic );
    }


    /**
     * シェーダからサンプリングしないアタッチメントとマルチサンプルは {@link WebGL2Renderbuffer} になる
     */
    protected override _createTexture( option: GpuTexture.Option ): GpuTexture
    {
        // `usage.sampled` の既定は true なので、用途を指定しない呼び出しはテクスチャになる
        const sampled = option.usage?.sampled ?? true;
        if ( !sampled || ( option.sample_count ?? 1 ) > 1 ) {
            return new WebGL2Renderbuffer( this.context, option );
        }
        return new WebGL2Texture( this.context, option, this.sampler_cache, this._withFramebufferUpload );
    }


    /** GLSL のプログラムを組んだ {@link WebGL2RenderPipeline} を返す */
    override createPipeline( option: RenderPipeline.Option ): WebGL2RenderPipeline
    {
        return new WebGL2RenderPipeline( this.context, this.bind_group_cache, option, this.render_state );
    }


    /** WebGL2 に compute は無い */
    override createComputePipeline( option: ComputePipeline.Option ): ComputePipeline
    {
        throw new Error( "mapray: a compute pipeline is not available on WebGL2."
                       + " Branch on Device.features." );
    }


    /** WebGL2 に compute は無い */
    override beginComputePass( label?: string ): ComputePassEncoder
    {
        throw new Error( "mapray: a compute pass is not available on WebGL2."
                       + " Branch on Device.features." );
    }


    /** WebGL2 にバッファの一括クリアは無い */
    override clearBuffer( buffer: GpuBuffer, byte_offset?: number, byte_size?: number ): void
    {
        throw new Error( "mapray: clearBuffer is not available on WebGL2."
                       + " Branch on Device.features." );
    }


    /**
     * iOS Safari 16 では GPU プロセスが描画面を確保できなくても、コンテキスト喪失が通知されない場合がある。
     * この状態では、通常 2048 以上の `MAX_TEXTURE_SIZE` が 0 になる。呼び出し時に実際の値を取得して判定する。
     */
    override detectUnresponsive(): string | null
    {
        const gl = this.context;
        return !gl.isContextLost() && !gl.getParameter( gl.MAX_TEXTURE_SIZE ) ? "MAX_TEXTURE_SIZE is 0 while isContextLost() is false" : null;
    }


    override get lost(): boolean
    {
        return this.context.isContextLost();
    }


    /** 復帰は扱わないので `preventDefault()` しない */
    protected override _watchLost(): void
    {
        const handler = ( event: Event ) => {
            const message = ( event as WebGLContextEvent ).statusMessage;
            this.notifyLost( message ? message : "webglcontextlost" );
        };
        this.canvas.addEventListener( "webglcontextlost", handler );
        this._context_lost_handler = handler;
    }


    /** キャッシュとフレームバッファを破棄する */
    protected override _dispose(): void
    {
        for ( const source of this._resolve_framebuffers.keys() ) this._releaseResolveFramebuffers( source );
        this._releaseCanvasTargets();
        this._canvas_presenter?.dispose();
        this.framebuffers.dispose();
        this._dynamic_buffers.dispose();
        this.sampler_cache.dispose();
        this.texture_binder.dispose();
        if ( this._context_lost_handler !== null ) {
            this.canvas.removeEventListener( "webglcontextlost", this._context_lost_handler );
            this._context_lost_handler = null;
        }
    }


    private readonly _dynamic_buffers: WebGL2DynamicBuffers;

    private readonly _timings: WebGL2GpuTimings;

    /** パスの開始と終了 */
    private readonly _render_pass: WebGL2RenderPass;

    /** リゾルブにしか使わないフレームバッファは、元の描画先と一緒に解放する。 */
    private readonly _resolve_framebuffers = new Map<WebGLFramebuffer, Map<RenderPass.TargetTexture, WebGLFramebuffer>>();

    private readonly _features: ReadonlySet<Device.Feature>;

    private readonly _limits: Device.Limits;

    /** `MAX_TEXTURE_IMAGE_UNITS` */
    private readonly _max_fragment_textures: number;

    /** `MAX_VERTEX_TEXTURE_IMAGE_UNITS` */
    private readonly _max_vertex_textures: number;

    /** {@link quantizeSampleCount} の上限 */
    private readonly _max_msaa_samples: number;

    private readonly _canvas_render_pass: RenderPass;

    private readonly _antialias: Device.Antialias;

    /** FXAA のときの、キャンバスへ写す処理。それ以外は `null` */
    private readonly _canvas_presenter: WebGL2CanvasPresenter | null;

    /** FXAA のときの、キャンバスの代わりの描画先 ({@link beginFrame})。まだ作っていなければ `null` */
    private _canvas_targets: { color: [ GpuTexture ], depth_stencil: GpuTexture } | null = null;

    /** {@link _watchLost} がキャンバスに登録したイベントリスナー */
    private _context_lost_handler: ( ( event: Event ) => void ) | null = null;

    /** 開いているパス。{@link _guardPassOrder} が見る */
    private readonly _pass_scope: WebGL2RenderPassEncoder.Scope = { open: 0, executing: false };

    private _uploading_texture = false;

    // ImageBitmap の反転転送は同期処理で、フレームバッファを復元してから戻る。
    private readonly _withFramebufferUpload = ( upload: () => void ): void => {
        const previous = this._uploading_texture;
        this._uploading_texture = true;
        try {
            upload();
        }
        finally {
            this._uploading_texture = previous;
        }
    };


    /**
     * パスが開いている間は、パス外からの描画、クリア、読み戻し、描画先の変更を禁止する
     *
     * パスのコマンドは `end()` で実行されるので、直接 WebGL を呼ぶと、記録したコマンドより先に実行される。
     * リソースの作成と書き込みは、それを読む描画より前に実行されるので止めない (WebGPU の `writeBuffer` と同じ)。
     * 実体は呼ぶたびにプロトタイプから取得する。呼び出しの計測でプロトタイプを差し替えた場合でも、そのメソッドを呼ぶため。
     */
    private _guardPassOrder( gl: WebGL2RenderingContext ): void
    {
        if ( typeof WebGL2RenderingContext === "undefined" || !( gl instanceof WebGL2RenderingContext ) ) return;
        const proto = WebGL2RenderingContext.prototype as unknown as { [name: string]: ( ...args: unknown[] ) => unknown };
        const scope = this._pass_scope;
        const device = this;
        for ( const name of PASS_ORDERED_CALLS ) {
            const used_for_upload = name === "bindFramebuffer" || name === "blitFramebuffer";
            ( gl as unknown as { [name: string]: unknown } )[name] = function ( this: WebGL2RenderingContext, ...args: unknown[] ) {
                if ( scope.open > 0 && !scope.executing && !( used_for_upload && device._uploading_texture ) ) {
                    throw new Error( `mapray: gl.${name} was called while a WebGL2 render pass is open` );
                }
                return proto[name].apply( this, args );
            };
        }
    }

}


namespace WebGL2Device {

/**
 * {@link WebGL2Device.create} が取得する拡張。無い拡張は `null`
 */
export interface Extensions {
    OES_element_index_uint: OES_element_index_uint | null;
    EXT_texture_filter_anisotropic: EXT_texture_filter_anisotropic | null;
    EXT_color_buffer_float: EXT_color_buffer_float | null;
    EXT_color_buffer_half_float: EXT_color_buffer_half_float | null;
    WEBGL_compressed_texture_s3tc: WEBGL_compressed_texture_s3tc | null;
    WEBGL_compressed_texture_s3tc_srgb: WEBGL_compressed_texture_s3tc_srgb | null;
    WEBGL_compressed_texture_etc: WEBGL_compressed_texture_etc | null;
    EXT_disjoint_timer_query_webgl2: EXT_disjoint_timer_query_webgl2 | null;
}


/**
 * `EXT_disjoint_timer_query_webgl2` のうち、{@link WebGL2GpuTimings} が使う定数 (TypeScript の DOM の型に無い)
 */
export interface EXT_disjoint_timer_query_webgl2 {
    readonly TIME_ELAPSED_EXT: GLenum;
    readonly GPU_DISJOINT_EXT: GLenum;
}

} // namespace WebGL2Device


export default WebGL2Device;
