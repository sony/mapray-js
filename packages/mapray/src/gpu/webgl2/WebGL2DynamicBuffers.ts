/**
 * 描画ごとの uniform をアップロードする一時バッファ (WebGL2)
 *
 * 各ページの変更範囲を `flush()` で `UNIFORM_BUFFER` にまとめて転送する。描画はブロックを
 * `bindBufferRange` でバインドし、パスの `end()` で実行されるので、送った後の中身を読む。
 *
 * @internal
 */

import DynamicBuffers from "../DynamicBuffers";


/**
 * uniform 用のページ
 */
class WebGL2UniformPage extends DynamicBuffers.Page {

    /**
     * @param gl        - WebGL2 コンテキスト
     * @param byte_size - ページのバイト数
     */
    constructor( gl: WebGL2RenderingContext, byte_size: number )
    {
        super( byte_size );

        this._gl     = gl;
        this._bytes  = new Uint8Array( this.data );
        this._buffer = gl.createBuffer();
        gl.bindBuffer( gl.UNIFORM_BUFFER, this._buffer );
        gl.bufferData( gl.UNIFORM_BUFFER, byte_size, gl.DYNAMIC_DRAW );
        gl.bindBuffer( gl.UNIFORM_BUFFER, null );
    }


    /** ページの GPU バッファ */
    get buffer(): WebGLBuffer { return this._buffer; }


    /**
     * バッファ領域を再確保（orphaning）しながら、先頭から `byte_size` バイトを転送する
     *
     * 再確保せずに上書きすると、前フレームの描画が参照中のバッファに対する同期待ちが発生し、
     * 描画性能が大幅に低下する。
     *
     * 再確保と転送は 1 回の `bufferData` で行い、大きさは使用した分だけにする。ページ全体を再確保してから
     * `bufferSubData` で転送すると、ページ全体の確保が毎フレーム発生する（M3・ANGLE Metal の地表のみの場面で、
     * 1 フレームの時間が 1.7 ms から 2.4 ms に増えた）。
     */
    upload( byte_size: number ): void
    {
        const gl = this._gl;
        gl.bindBuffer( gl.UNIFORM_BUFFER, this._buffer );
        gl.bufferData( gl.UNIFORM_BUFFER, this._bytes, gl.DYNAMIC_DRAW, 0, byte_size );
        gl.bindBuffer( gl.UNIFORM_BUFFER, null );
    }


    destroy(): void
    {
        this._gl.deleteBuffer( this._buffer );
    }


    private readonly _gl:     WebGL2RenderingContext;
    private readonly _bytes:  Uint8Array;
    private readonly _buffer: WebGLBuffer;

}


class WebGL2DynamicBuffers extends DynamicBuffers {

    /**
     * @param gl      - WebGL2 コンテキスト
     * @param options - オプション
     */
    constructor( gl: WebGL2RenderingContext, options: DynamicBuffers.Option )
    {
        super( options );
        this._gl = gl;
    }


    protected _createPage( page_bytes: number ): DynamicBuffers.Page
    {
        return new WebGL2UniformPage( this._gl, page_bytes );
    }


    private readonly _gl: WebGL2RenderingContext;

}


export { WebGL2UniformPage };
export default WebGL2DynamicBuffers;
