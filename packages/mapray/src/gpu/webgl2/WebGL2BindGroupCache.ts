/**
 * バインドグループのサンプラ uniform (WebGL2)
 *
 * サンプラ uniform に、{@link BindGroupLayout} が決めるユニット番号をプログラムごとに設定する。
 *
 * @internal
 */

import BindGroupLayout from "../BindGroupLayout";


class WebGL2BindGroupCache {

    /**
     * @param gl - WebGL2 コンテキスト
     */
    constructor( gl: WebGL2RenderingContext )
    {
        this._gl = gl;
    }


    /**
     * サンプラ uniform にユニット番号を設定する
     *
     * ユニットはレイアウトから決まるので、プログラムのリンク後に 1 回呼べばよい。
     * 事前に `gl.useProgram()` を実行しておくこと。
     *
     * @param program - リンク済みのプログラム
     * @param layout  - バインドグループのレイアウト
     */
    applyTextureUnits( program:   WebGLProgram,
                       layout:    BindGroupLayout,
                       unit_base: number = 0 ): void
    {
        const gl = this._gl;

        for ( const entry of layout.entries ) {
            if ( entry.kind !== BindGroupLayout.Kind.TEXTURE ) continue;

            const location = gl.getUniformLocation( program, entry.name );
            if ( location === null ) continue;   // 使われていない uniform は消える

            gl.uniform1i( location, unit_base + layout.textureUnitOf( entry.name ) );
        }
    }


    private readonly _gl: WebGL2RenderingContext;

}


export default WebGL2BindGroupCache;
