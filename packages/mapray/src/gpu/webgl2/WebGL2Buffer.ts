/**
 * GPU バッファ (WebGL2)
 *
 * @internal
 */

import GpuBuffer from "../GpuBuffer";
import WebGL2UniformBlockBindings from "./WebGL2UniformBlockBindings";


class WebGL2Buffer extends GpuBuffer {

    /**
     * @param gl        - WebGL2 コンテキスト
     * @param byte_size - バイト数 (4 の倍数)
     * @param usage     - 用途
     * @param dynamic   - 書き換えを繰り返すか (`DYNAMIC_DRAW` で確保する) @defaultValue false
     */
    constructor( gl: WebGL2RenderingContext, byte_size: number, usage: GpuBuffer.Usage, dynamic: boolean = false )
    {
        super( byte_size, usage );

        // GL バッファを確保する前に用途を検証し、例外時のリソースリークを防ぐ。
        const target = WebGL2Buffer._targetOf( gl, usage );

        const buffer = gl.createBuffer();
        if ( buffer === null ) {
            throw new Error( "mapray: failed to create a buffer" );
        }

        this._gl     = gl;
        this._buffer = buffer;
        this._target = target;

        gl.bindBuffer( this._target, buffer );
        gl.bufferData( this._target, byte_size, dynamic ? gl.DYNAMIC_DRAW : gl.STATIC_DRAW );
        gl.bindBuffer( this._target, null );
    }


    /** GL バッファ */
    get handle(): WebGLBuffer { return this._buffer; }


    /** バインドポイント */
    get target(): GLenum { return this._target; }


    /** `bufferSubData` で書き込む */
    write( data: ArrayBufferView, byte_offset: number = 0 ): void
    {
        const gl = this._gl;
        gl.bindBuffer( this._target, this._buffer );
        gl.bufferSubData( this._target, byte_offset, data );
        gl.bindBuffer( this._target, null );
    }


    /**
     * `deleteBuffer` で破棄する
     *
     * WebGL は削除時にバッファをアンバインドするため、バインドのキャッシュからも取り除く。
     */
    destroy(): void
    {
        WebGL2UniformBlockBindings.of( this._gl ).forget( this._buffer );
        this._gl.deleteBuffer( this._buffer );
        this._destroyed = true;
    }


    private static _targetOf( gl: WebGL2RenderingContext, usage: GpuBuffer.Usage ): GLenum
    {
        switch ( usage ) {
        case GpuBuffer.Usage.VERTEX:  return gl.ARRAY_BUFFER;
        case GpuBuffer.Usage.INDEX:   return gl.ELEMENT_ARRAY_BUFFER;
        case GpuBuffer.Usage.UNIFORM: return gl.UNIFORM_BUFFER;
        // ストレージバッファとして使うのは WebGPU のみ。WebGL2 では頂点バッファとして確保する。
        case GpuBuffer.Usage.VERTEX_STORAGE: return gl.ARRAY_BUFFER;
        case GpuBuffer.Usage.STORAGE:
            throw new Error( "mapray: a storage buffer is not available on WebGL2."
                           + " Branch on Device.features." );
        case GpuBuffer.Usage.INDIRECT:
            throw new Error( "mapray: an indirect buffer is not available on WebGL2."
                           + " Branch on Device.features." );
        case GpuBuffer.Usage.INDIRECT_STORAGE:
            throw new Error( "mapray: an indirect storage buffer is not available on WebGL2."
                           + " Branch on Device.features." );
        default:
            throw new Error( `mapray: unmapped buffer usage: ${usage}` );
        }
    }


    private readonly _gl:     WebGL2RenderingContext;
    private readonly _buffer: WebGLBuffer;
    private readonly _target: GLenum;

}


export default WebGL2Buffer;
