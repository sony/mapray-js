/**
 * GPU テクスチャ (WebGL2)
 *
 * サンプラをバインドしない描画でも指定どおりにサンプリングできるよう、テクスチャ側にも設定する。
 *
 * @internal
 */

import GpuTexture from "../GpuTexture";
import TextureFormat from "../TextureFormat";
import type WebGL2SamplerCache from "./WebGL2SamplerCache";
import WebGL2TextureBinder from "./WebGL2TextureBinder";


class WebGL2Texture extends GpuTexture {

    /**
     * @param gl                      - WebGL2 コンテキスト
     * @param option                  - 生成オプション
     * @param sampler_cache           - サンプリング設定をテクスチャへ適用するキャッシュ
     * @param with_framebuffer_upload - 内部の転送に必要なフレームバッファ操作を許可する
     */
    constructor( gl:                      WebGL2RenderingContext,
                 option:                  GpuTexture.Option,
                 sampler_cache:           WebGL2SamplerCache,
                 with_framebuffer_upload: ( upload: () => void ) => void )
    {
        super( option );

        const texture = gl.createTexture();
        if ( texture === null ) {
            throw new Error( "mapray: failed to create a texture" );
        }

        this._gl      = gl;
        this._binder  = WebGL2TextureBinder.of( gl );
        this._texture = texture;
        this._with_framebuffer_upload = with_framebuffer_upload;
        this._target  = this.is_array  ? gl.TEXTURE_2D_ARRAY
                      : this.depth > 1 ? gl.TEXTURE_3D : gl.TEXTURE_2D;

        const internal = TextureFormat.toWebGL2Internal( this.format );

        this._binder.bindForUpload( this._target, texture );
        if ( this._target === gl.TEXTURE_3D ) {
            gl.texStorage3D( this._target, this.mip_level_count, internal, this.width, this.height, this.depth );
        }
        else if ( this._target === gl.TEXTURE_2D_ARRAY ) {
            gl.texStorage3D( this._target, this.mip_level_count, internal, this.width, this.height, this.layers );
        }
        else {
            gl.texStorage2D( this._target, this.mip_level_count, internal, this.width, this.height );
        }
        sampler_cache.applyToBoundTexture( this._target, this.sampler_state );
    }


    /** テクスチャ */
    get handle(): WebGLTexture { return this._texture; }


    /** バインドポイント */
    get target(): GLenum { return this._target; }


    /** `texSubImage2D` / `texSubImage3D` で書き込む。2D 配列の `z` はレイヤー番号。圧縮フォーマットは `compressedTexSubImage2D` */
    writeData( data: ArrayBufferView, option: GpuTexture.WriteOption = {} ): void
    {
        const gl = this._gl;
        const [ width, height ] = this._checkWrite( data, option );

        if ( TextureFormat.compressionOf( this.format ) !== null ) {
            this._binder.bindForUpload( this._target, this._texture );
            // 大きさはブロックの倍数へ切り上げない。S3TC の拡張は、4 の倍数でない幅と高さをミップレベルの大きさと等しいときだけ受け付ける
            gl.compressedTexSubImage2D( this._target, option.mip_level ?? 0, 0, 0, width, height,
                                        TextureFormat.toWebGL2Internal( this.format ), data );
            return;
        }

        const [ , format, type ] = TextureFormat.toWebGL2( this.format );
        // 行にパディングがあるときはピクセル数で指定する。GL の ROW_LENGTH はピクセル単位
        const byte_size = TextureFormat.byteSize( this.format );
        const row_length = option.bytes_per_row !== undefined
                         ? option.bytes_per_row / byte_size : 0;
        if ( row_length !== 0 && !Number.isInteger( row_length ) ) {
            throw new Error( `mapray: bytes_per_row ${option.bytes_per_row} is not a multiple of the texel size ${byte_size}` );
        }
        this._binder.bindForUpload( this._target, this._texture );
        // 1 バイトフォーマットは既定の 4 バイト整列だと行がずれる。
        gl.pixelStorei( gl.UNPACK_ALIGNMENT, 1 );
        try {
            gl.pixelStorei( gl.UNPACK_ROW_LENGTH, row_length );
            if ( this._target === gl.TEXTURE_3D || this._target === gl.TEXTURE_2D_ARRAY ) {
                gl.texSubImage3D( this._target, option.mip_level ?? 0,
                                  option.x ?? 0, option.y ?? 0, option.z ?? 0,
                                  width, height, this._writeDepth( option ),
                                  format, type, data );
            }
            else {
                gl.texSubImage2D( this._target, option.mip_level ?? 0,
                                  option.x ?? 0, option.y ?? 0,
                                  width, height, format, type, data );
            }
        }
        finally {
            gl.pixelStorei( gl.UNPACK_ROW_LENGTH, 0 );
            gl.pixelStorei( gl.UNPACK_ALIGNMENT, 4 );
        }
    }


    /** `UNPACK_FLIP_Y_WEBGL` を当ててから `texSubImage2D` で書き込む */
    protected _writeImage( source: GpuTexture.ImageSource, option: GpuTexture.ImageOption = {} ): void
    {
        const gl = this._gl;
        if ( this._target !== gl.TEXTURE_2D ) {
            throw new Error( "mapray: WebGL2 writeImage supports only 2D textures" );
        }
        const flip_y = option.flip_y ?? false;
        const level = option.mip_level ?? 0;

        if ( flip_y && typeof ImageBitmap !== "undefined" && source instanceof ImageBitmap ) {
            this._with_framebuffer_upload( () => this._blitImageBitmapFlipped( source, level ) );
            return;
        }

        const [ , format, type ] = TextureFormat.toWebGL2( this.format );
        this._binder.bindForUpload( this._target, this._texture );
        gl.pixelStorei( gl.UNPACK_FLIP_Y_WEBGL, flip_y );
        try {
            gl.texSubImage2D( this._target, level, 0, 0, format, type, source as TexImageSource );
        }
        finally {
            // close() 済みの ImageBitmap などで texSubImage2D が投げても、転送設定を残さない
            gl.pixelStorei( gl.UNPACK_FLIP_Y_WEBGL, false );
        }
    }


    /**
     * ImageBitmap を上下反転してミップレベル `level` へ書く
     *
     * WebGL は ImageBitmap からの転送に UNPACK_FLIP_Y_WEBGL を適用しない (WebGL 仕様の texImage2D の項)。
     * readPixels で読み戻すと GPU の完了を待つため、反転なしでアップロードした作業用テクスチャから blit で上下を逆にコピーする。
     * 作業用テクスチャはこのテクスチャと同じ内部フォーマットにする (sRGB の読み書きの変換が往復で打ち消し合うように)。
     */
    private _blitImageBitmapFlipped( image: ImageBitmap, level: number ): void
    {
        const gl = this._gl;
        const { width, height } = image;
        const [ internal, format, type ] = TextureFormat.toWebGL2( this.format );
        const prev_read = gl.getParameter( gl.READ_FRAMEBUFFER_BINDING ) as WebGLFramebuffer | null;
        const prev_draw = gl.getParameter( gl.DRAW_FRAMEBUFFER_BINDING ) as WebGLFramebuffer | null;
        // blit は scissor と rasterizer discard の影響を受ける
        const scissor = gl.isEnabled( gl.SCISSOR_TEST );
        const discard = gl.isEnabled( gl.RASTERIZER_DISCARD );
        const scratch = gl.createTexture();
        const read_fb = gl.createFramebuffer();
        const draw_fb = gl.createFramebuffer();
        if ( scratch === null || read_fb === null || draw_fb === null ) {
            if ( scratch !== null ) this._binder.deleteTexture( scratch );
            if ( read_fb !== null ) gl.deleteFramebuffer( read_fb );
            if ( draw_fb !== null ) gl.deleteFramebuffer( draw_fb );
            throw new Error( scratch === null ? "Failed to create texture" : "Failed to create framebuffer" );
        }
        try {
            this._binder.bindForUpload( gl.TEXTURE_2D, scratch );
            gl.pixelStorei( gl.UNPACK_FLIP_Y_WEBGL, false );
            gl.texImage2D( gl.TEXTURE_2D, 0, internal, format, type, image );

            gl.bindFramebuffer( gl.READ_FRAMEBUFFER, read_fb );
            gl.framebufferTexture2D( gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, scratch, 0 );
            gl.bindFramebuffer( gl.DRAW_FRAMEBUFFER, draw_fb );
            gl.framebufferTexture2D( gl.DRAW_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, this._target, this._texture, level );
            if ( scissor ) gl.disable( gl.SCISSOR_TEST );
            if ( discard ) gl.disable( gl.RASTERIZER_DISCARD );
            gl.blitFramebuffer( 0, 0, width, height, 0, height, width, 0, gl.COLOR_BUFFER_BIT, gl.NEAREST );
        }
        finally {
            try {
                if ( scissor ) gl.enable( gl.SCISSOR_TEST );
                if ( discard ) gl.enable( gl.RASTERIZER_DISCARD );
                gl.bindFramebuffer( gl.READ_FRAMEBUFFER, prev_read );
                gl.bindFramebuffer( gl.DRAW_FRAMEBUFFER, prev_draw );
            }
            finally {
                gl.deleteFramebuffer( read_fb );
                gl.deleteFramebuffer( draw_fb );
                this._binder.deleteTexture( scratch );
            }
        }
    }


    /** `generateMipmap` で生成する。1 レベルなら何もしない */
    protected _generateMipmaps(): void
    {
        if ( this.mip_level_count <= 1 ) return;
        const gl = this._gl;
        this._binder.bindForUpload( this._target, this._texture );
        gl.generateMipmap( this._target );
    }


    /** `deleteTexture` で破棄する */
    destroy(): void
    {
        this._destroyed = true;
        this._binder.deleteTexture( this._texture );
    }


    private readonly _gl:      WebGL2RenderingContext;
    private readonly _binder:  WebGL2TextureBinder;
    private readonly _texture: WebGLTexture;
    private readonly _target:  GLenum;
    private readonly _with_framebuffer_upload: ( upload: () => void ) => void;

}


export default WebGL2Texture;
