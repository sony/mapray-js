/**
 * レンダーバッファを {@link GpuTexture} として見せるラッパー (WebGL2)
 *
 * WebGL2 にマルチサンプルのテクスチャは無いので、MSAA のアタッチメントはレンダーバッファになる。
 * サンプルできないため `usage.sampled` は `false` に固定し、バインドグループへ渡すと
 * {@link WebGL2BindGroup} が弾く。
 *
 * 呼び出し側は両バックエンドで `GpuTexture.Option.sample_count` を指定するだけで、
 * どちらで確保されるかを意識しない (WebGPU では `sampleCount` を持つテクスチャになる)。
 *
 * @internal
 */

import GpuTexture from "../GpuTexture";
import TextureFormat from "../TextureFormat";


class WebGL2Renderbuffer extends GpuTexture {

    /**
     * @param gl     - WebGL2 コンテキスト
     * @param option - 生成オプション。`usage.sampled` は無視して `false` にする
     *
     * @throws Error
     * ミップレベルを要求したとき。レンダーバッファはミップを持てない
     */
    constructor( gl: WebGL2RenderingContext, option: GpuTexture.Option )
    {
        super( { ...option, usage: { ...option.usage, sampled: false, render_target: true } } );

        if ( this.mip_level_count !== 1 ) {
            throw new Error( "mapray: a renderbuffer cannot have mip levels" );
        }

        this._gl = gl;

        const renderbuffer = gl.createRenderbuffer();
        if ( renderbuffer === null ) {
            throw new Error( "mapray: failed to create a renderbuffer" );
        }
        this._renderbuffer = renderbuffer;

        const [ internal ] = TextureFormat.toWebGL2( this.format );
        gl.bindRenderbuffer( gl.RENDERBUFFER, renderbuffer );
        if ( this.sample_count > 1 ) {
            gl.renderbufferStorageMultisample(
                gl.RENDERBUFFER, this.sample_count, internal, this.width, this.height );
        }
        else {
            gl.renderbufferStorage( gl.RENDERBUFFER, internal, this.width, this.height );
        }
        gl.bindRenderbuffer( gl.RENDERBUFFER, null );
    }


    /** レンダーバッファ */
    get handle(): WebGLRenderbuffer { return this._renderbuffer; }


    /** レンダーバッファには書き込めない */
    override writeData(): never
    {
        throw new Error( "mapray: cannot write to a renderbuffer" );
    }


    /** レンダーバッファには画像を書き込めない */
    protected override _writeImage(): never
    {
        throw new Error( "mapray: cannot write an image to a renderbuffer" );
    }


    /** レンダーバッファはミップレベルを持てない */
    protected override _generateMipmaps(): never
    {
        throw new Error( "mapray: a renderbuffer cannot have mip levels" );
    }


    /** `deleteRenderbuffer` で破棄する */
    override destroy(): void
    {
        this._destroyed = true;
        this._gl.deleteRenderbuffer( this._renderbuffer );
    }


    private readonly _gl: WebGL2RenderingContext;

    private readonly _renderbuffer: WebGLRenderbuffer;

}


export default WebGL2Renderbuffer;
