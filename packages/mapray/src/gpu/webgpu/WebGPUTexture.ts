/**
 * GPU テクスチャ (WebGPU)
 *
 * @internal
 */

import GpuTexture from "../GpuTexture";
import type GpuTextureView from "../GpuTextureView";
import TextureFormat from "../TextureFormat";
import WebGPUMipmapGenerator from "./WebGPUMipmapGenerator";
import WebGPUTextureView from "./WebGPUTextureView";


class WebGPUTexture extends GpuTexture {

    /**
     * @param device    - GPU デバイス
     * @param option    - 生成オプション
     * @param generator - ミップジェネレータ。ミップを使うときに必要
     * @param adopt     - 既存のテクスチャ。渡すと確保せずそれを使い、{@link destroy} でも消さない
     */
    constructor( device:    GPUDevice,
                 option:    GpuTexture.Option,
                 generator: WebGPUMipmapGenerator | null = null,
                 adopt?:    GPUTexture )
    {
        super( option );

        this._device    = device;
        this._generator = generator;
        this._owned     = adopt === undefined;

        if ( adopt !== undefined ) {
            this._texture = adopt;
            return;
        }

        let usage = 0;
        // 水面のスナップショットで深度を参照するため、描画先にもテクスチャバインディングを許可する。
        if ( this.usage.sampled || this.usage.render_target ) usage |= GPUTextureUsage.TEXTURE_BINDING;
        if ( this.usage.copy_src )      usage |= GPUTextureUsage.COPY_SRC;
        // 圧縮フォーマットは RENDER_ATTACHMENT を付けると生成が検証エラーになる
        if ( TextureFormat.isRenderable( this.format ) ) usage |= GPUTextureUsage.RENDER_ATTACHMENT;
        // writeImage() に必要な COPY_DST を指定する。ただしマルチサンプルテクスチャはコピー先にできない。
        if ( this.sample_count === 1 ) usage |= GPUTextureUsage.COPY_DST;

        this._texture = device.createTexture( {
            size:      [ this.width, this.height, this.is_array ? this.layers : this.depth ],
            dimension: this.depth > 1 ? "3d" : "2d",
            format:    TextureFormat.toWebGPU( this.format ),
            mipLevelCount: this.mip_level_count,
            sampleCount:   this.sample_count,
            usage,
        } );
    }


    /** テクスチャ */
    get handle(): GPUTexture { return this._texture; }


    /**
     * 既定のビュー
     *
     * バインディングのたびに `createView()` すると割り当てが増えるので 1 つを使い回す。
     */
    get view(): GPUTextureView
    {
        if ( this._view === undefined ) {
            // 既定のビューはレイヤーが 1 枚だと "2d" になり、texture_2d_array にバインドできない
            this._view = this._texture.createView( this.is_array ? { dimension: "2d-array" } : undefined );
        }
        return this._view;
    }


    /**
     * 描画先に設定するビュー
     *
     * アタッチメントのビューは 1 ミップでなければならないので、ミップを持つテクスチャはレベル 0 だけを見せる。
     */
    get attachment_view(): GPUTextureView
    {
        if ( this.mip_level_count === 1 ) {
            return this.view;
        }
        if ( this._attachment_view === undefined ) {
            this._attachment_view = this._texture.createView( { baseMipLevel: 0, mipLevelCount: 1 } );
        }
        return this._attachment_view;
    }


    /**
     * 読むためのビュー
     *
     * 深度・ステンシルを持つテクスチャの描画先には `aspect: "all"` が必要になる。
     * 深度だけをサンプリングする場合に使うビューは {@link view} と分けて保持する。
     */
    get sample_view(): GPUTextureView
    {
        if ( !TextureFormat.hasStencil( this.format ) ) {
            return this.view;
        }
        if ( this._depth_view === undefined ) {
            this._depth_view = this._texture.createView(
                this.is_array ? { aspect: "depth-only", dimension: "2d-array" } : { aspect: "depth-only" } );
        }
        return this._depth_view;
    }


    /** 描画先に設定する `GPUTextureView` を持つ `WebGPUTextureView` を返す */
    override createView( option: GpuTextureView.Option ): WebGPUTextureView
    {
        return new WebGPUTextureView( this, option );
    }


    /**
     * `writeTexture` で書き込む
     *
     * 圧縮フォーマットの大きさはブロックの倍数へ切り上げる。`writeTexture` はコピーの幅と高さにブロックの倍数を求め、
     * ブロックの倍数へ切り上げたミップレベルの大きさの中にあるかで検証する。
     */
    writeData( data: ArrayBufferView, option: GpuTexture.WriteOption = {} ): void
    {
        const [ width, height ] = this._checkWrite( data, option );
        const [ copy_width, copy_height ] = TextureFormat.roundUpToBlock( this.format, width, height );
        const depth  = this._writeDepth( option );

        this._device.queue.writeTexture(
            {
                texture:  this._texture,
                mipLevel: option.mip_level ?? 0,
                origin:   [ option.x ?? 0, option.y ?? 0, option.z ?? 0 ],
            },
            // TypeScript の ArrayBufferView は SharedArrayBuffer 由来も含むが、
            // WebGPU はそれを受け付けない。mapray は共有バッファを使わない
            data as GPUAllowSharedBufferSource,
            {
                bytesPerRow:  option.bytes_per_row ?? TextureFormat.rowByteSize( this.format, width ),
                rowsPerImage: TextureFormat.rowCount( this.format, height ),
            },
            [ copy_width, copy_height, depth ] );
    }


    /** `copyExternalImageToTexture` で書き込む */
    protected _writeImage( source: GpuTexture.ImageSource, option: GpuTexture.ImageOption = {} ): void
    {
        const flip_y = option.flip_y ?? false;

        // 元画像とコピー先のミップレベルの両方に収まる範囲をコピーする。
        const mip_level = option.mip_level ?? 0;
        const [ src_width, src_height ] = GpuTexture.sizeOf( source );
        const [ level_width, level_height ] = this.mipLevelSize( mip_level );
        this._device.queue.copyExternalImageToTexture(
            { source: source as GPUCopyExternalImageSource, flipY: flip_y },
            { texture: this._texture, mipLevel: mip_level },
            [ Math.min( src_width, level_width ), Math.min( src_height, level_height ) ] );
    }


    /** ミップジェネレータに描かせる。1 レベルなら何もしない */
    protected _generateMipmaps(): void
    {
        if ( this.mip_level_count <= 1 ) return;
        if ( !this._generator ) {
            throw new Error( "mapray: no mipmap generator was given to this texture" );
        }
        // 生成のシェーダは texture_2d<f32> を読む
        if ( this.is_array || this.depth > 1 ) {
            throw new Error( "mapray: WebGPU generates mipmaps only for a 2D texture" );
        }
        this._generator.generate( this._texture, TextureFormat.toWebGPU( this.format ), this.mip_level_count );
    }


    /** 自分で作ったものだけ `GPUTexture.destroy` で破棄する */
    destroy(): void
    {
        this._destroyed = true;
        if ( this._owned ) {
            this._texture.destroy();
        }
    }


    private readonly _device:    GPUDevice;
    private readonly _texture:   GPUTexture;
    private readonly _owned:     boolean;

    /** {@link view} が遅延生成する */
    private _view?: GPUTextureView;

    private _depth_view?: GPUTextureView;

    private _attachment_view?: GPUTextureView;
    private readonly _generator: WebGPUMipmapGenerator | null;

}


export default WebGPUTexture;
