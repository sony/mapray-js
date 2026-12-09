/**
 * uniform 書き出しの共有キャッシュ (WebGL2)
 *
 * 描画のたびに同期的な `getUniformLocation` を呼ばずに済むよう、{@link WebGL2UniformWriter} を
 * プログラムと uniform ブロックの組ごとにキャッシュする。
 *
 * @internal
 */

import UniformBufferFormat from "../UniformBufferFormat";
import WebGL2UniformWriter from "./WebGL2UniformWriter";


class WebGL2UniformWriterCache {

    /**
     * @param gl - WebGL2 コンテキスト
     */
    constructor( gl: WebGL2RenderingContext )
    {
        this._gl      = gl;
        this._writers = new WeakMap<WebGLProgram, Map<UniformBufferFormat, WebGL2UniformWriter>>();
    }


    /**
     * ブロックに対応するライターを取得する
     *
     * @param program - リンク済みのプログラム
     * @param format  - uniform ブロックのレイアウト
     */
    get( program: WebGLProgram, format: UniformBufferFormat ): WebGL2UniformWriter
    {
        let by_format = this._writers.get( program );
        if ( by_format === undefined ) {
            by_format = new Map<UniformBufferFormat, WebGL2UniformWriter>();
            this._writers.set( program, by_format );
        }
        let writer = by_format.get( format );
        if ( writer === undefined ) {
            // 同じ名前の uniform を 2 つのライターが送ると、前回値の記録がずれて送り忘れる
            for ( const other of by_format.keys() ) {
                const shared = format.uniforms.find( u => other.uniforms.some( o => o.name === u.name ) );
                if ( shared !== undefined ) {
                    throw new Error( `mapray: '${shared.name}' is in two uniform formats of the same program` );
                }
            }
            writer = new WebGL2UniformWriter( this._gl, program, format );
            by_format.set( format, writer );
        }
        return writer;
    }


    private readonly _gl:      WebGL2RenderingContext;
    private readonly _writers: WeakMap<WebGLProgram, Map<UniformBufferFormat, WebGL2UniformWriter>>;

}


export default WebGL2UniformWriterCache;
