/**
 * レンダーパスを WebGL2 で開始・終了する
 *
 * クリアはマスクの影響を受ける (深度を書けない状態では深度クリアが、カラーマスクが閉じていれば
 * 色クリアが効かない)。開始時にマスクを開けてからクリアし、レンダーステートは無効化して次の適用でやり直させる。
 *
 * @internal
 */

import RenderPass from "../RenderPass";
import TextureFormat from "../TextureFormat";
import WebGL2RenderState from "./WebGL2RenderState";
import type WebGL2Framebuffers from "./WebGL2Framebuffers";


class WebGL2RenderPass {

    /**
     * @param gl           - WebGL2 コンテキスト
     * @param framebuffers - バインドされている描画先のトラッカー
     */
    constructor( gl: WebGL2RenderingContext, framebuffers: WebGL2Framebuffers )
    {
        this._gl = gl;
        this._framebuffers = framebuffers;
    }


    /**
     * パスを開始する
     *
     * WebGL のビューポートはパスをまたいで残る。アタッチメント全体を描く場合は、その寸法を指定する。
     *
     * @param pass         - パスの内容
     * @param framebuffer  - 描画先。`null` は既定のフレームバッファ
     * @param render_state - パスの境界でステートキャッシュを捨てるレンダーステート。生の `gl` が状態を
     *                       触っていても、次の `apply` が全部設定し直す
     * @param viewport     - アタッチメントの寸法。省略するとビューポートを触らない
     *
     * @throws Error
     * `viewport` に寸法がない場合
     */
    begin( pass:          RenderPass,
           framebuffer:   WebGLFramebuffer | null,
           render_state?: WebGL2RenderState,
           viewport?:     { width: number, height: number } ): void
    {
        const gl = this._gl;

        if ( viewport !== undefined ) {
            if ( !Number.isFinite( viewport.width ) || !Number.isFinite( viewport.height ) ) {
                throw new Error( "mapray: the viewport needs a numeric width and height" );
            }
        }

        this._framebuffers.push( framebuffer );
        try {
            render_state?.invalidate( true );
            render_state?.forgetOutsidePass();
            render_state?.restoreScissor();
            // クリアもディザリングされるので、クリアより前に合わせる。
            render_state?.applyDither( pass.dither );
            if ( viewport !== undefined ) gl.viewport( 0, 0, viewport.width, viewport.height );

            let mask = WebGL2RenderPass.clearColors( gl, framebuffer, pass.color );
            const ds = pass.depth_stencil;
            if ( ds && ds.depth_load_op === RenderPass.LoadOp.CLEAR ) {
                // 深度マスクが閉じていると深度クリアは効かない。
                gl.depthMask( true );
                gl.clearDepth( ds.depth_clear_value );
                mask |= gl.DEPTH_BUFFER_BIT;
            }
            if ( ds && ds.has_stencil && ds.stencil_load_op === RenderPass.LoadOp.CLEAR ) {
                gl.stencilMask( 0xff );
                gl.clearStencil( ds.stencil_clear_value );
                mask |= gl.STENCIL_BUFFER_BIT;
            }
            if ( mask !== 0 ) gl.clear( mask );
        }
        catch ( error ) {
            this.abort();
            throw error;
        }
    }


    /**
     * カラーアタッチメントをクリアする
     *
     * @param gl - WebGL2 コンテキスト
     * @param framebuffer - 現在の描画先。`null` は既定フレームバッファ
     * @param colors - アタッチメントごとの指定
     * @param override - 指定時は load_op に関わらずすべて同じ値でクリアする
     * @return `gl.clear` と一緒にクリアする場合は `COLOR_BUFFER_BIT`、それ以外は 0
     */
    static clearColors( gl: WebGL2RenderingContext,
                        framebuffer: WebGLFramebuffer | null,
                        colors: readonly RenderPass.ColorAttachment[],
                        override?: [ number, number, number, number ] ): number
    {
        if ( framebuffer === null && override !== undefined ) {
            gl.colorMask( true, true, true, true );
            gl.clearColor( override[0], override[1], override[2], override[3] );
            return gl.COLOR_BUFFER_BIT;
        }

        const count = framebuffer === null ? Math.min( colors.length, 1 ) : colors.length;
        let last = count - 1;
        if ( override === undefined ) {
            while ( last >= 0 && colors[last].load_op !== RenderPass.LoadOp.CLEAR ) --last;
        }
        if ( last < 0 ) return 0;

        gl.colorMask( true, true, true, true );
        if ( count === 1 && !TextureFormat.isUnsignedInteger( colors[0].format ) ) {
            const [ r, g, b, a ] = override ?? colors[0].clear_value;
            gl.clearColor( r, g, b, a );
            return gl.COLOR_BUFFER_BIT;
        }

        // DRAW_BUFFERi が NONE のままでは、clearBuffer はアタッチメント i をクリアできない。
        if ( count > 1 ) {
            const buffers: GLenum[] = [];
            for ( let i = 0; i <= last; ++i ) buffers.push( gl.COLOR_ATTACHMENT0 + i );
            gl.drawBuffers( buffers );
        }
        try {
            for ( let i = 0; i <= last; ++i ) {
                const color = colors[i];
                if ( override === undefined && color.load_op !== RenderPass.LoadOp.CLEAR ) continue;
                const value = override ?? color.clear_value;
                if ( TextureFormat.isUnsignedInteger( color.format ) ) gl.clearBufferuiv( gl.COLOR, i, value );
                else gl.clearBufferfv( gl.COLOR, i, value );
            }
        }
        finally {
            if ( count > 1 ) gl.drawBuffers( [ gl.COLOR_ATTACHMENT0 ] );
        }
        return 0;
    }


    /**
     * パスを終了する
     *
     * リゾルブ元のデータを使い終えてから、`DISCARD` のアタッチメントを破棄する。
     *
     * @param pass        - パスの内容
     * @param framebuffer - 描画先。`null` は既定のフレームバッファ
     * @param resolve     - マルチサンプルのリゾルブ先。空の場合はリゾルブしない
     */
    end( pass:        RenderPass,
         framebuffer: WebGLFramebuffer | null,
         resolve:     readonly WebGL2RenderPass.Resolve[] = [] ): void
    {
        const gl = this._gl;

        try {
            for ( const target of resolve ) {
                this._framebuffers.blit( framebuffer, target.framebuffer, () => {
                    // リゾルブ先はアタッチメント 0 に固定されているため、読み取り元だけを切り替える。
                    if ( target.color_index !== 0 ) gl.readBuffer( gl.COLOR_ATTACHMENT0 + target.color_index );
                    try {
                        gl.blitFramebuffer( 0, 0, target.width, target.height,
                                            0, 0, target.width, target.height,
                                            gl.COLOR_BUFFER_BIT, gl.NEAREST );
                    }
                    finally {
                        if ( target.color_index !== 0 ) gl.readBuffer( gl.COLOR_ATTACHMENT0 );
                    }
                } );
            }

            const ds = pass.depth_stencil;
            WebGL2RenderPass.invalidate( gl, framebuffer,
                                         pass.color.map( a => a.store_op === RenderPass.StoreOp.DISCARD ),
                                         ds !== null && ds.depth_store_op === RenderPass.StoreOp.DISCARD,
                                         ds !== null && ds.has_stencil && ds.stencil_store_op === RenderPass.StoreOp.DISCARD );
        }
        finally {
            this._framebuffers.pop();
        }
    }


    /** 失敗したパスから、リゾルブや破棄を行わず呼び出し元の描画先に戻る */
    abort(): void
    {
        this._framebuffers.pop();
    }


    /**
     * アタッチメントの内容を `invalidateFramebuffer` で捨てる。捨てるものが無ければ何もしない
     *
     * 描画先は呼び出し側がバインドしておく。既定のフレームバッファはアタッチメントの列挙値が別。
     *
     * @param gl          - WebGL2 コンテキスト
     * @param framebuffer - バインドしてある描画先。`null` は既定のフレームバッファ
     * @param color       - 色のアタッチメントごとに、捨てるか
     * @param depth       - 深度を捨てるか
     * @param stencil     - ステンシルを捨てるか
     */
    static invalidate( gl:          WebGL2RenderingContext,
                       framebuffer: WebGLFramebuffer | null,
                       color:       readonly boolean[],
                       depth:       boolean,
                       stencil:     boolean ): void
    {
        const attachments: GLenum[] = [];

        color.forEach( ( drop, i ) => {
            if ( drop ) attachments.push( framebuffer ? gl.COLOR_ATTACHMENT0 + i : gl.COLOR );
        } );

        if ( framebuffer ) {
            if ( depth && stencil ) attachments.push( gl.DEPTH_STENCIL_ATTACHMENT );
            else if ( depth )       attachments.push( gl.DEPTH_ATTACHMENT );
            else if ( stencil )     attachments.push( gl.STENCIL_ATTACHMENT );
        }
        else {
            if ( depth )   attachments.push( gl.DEPTH );
            if ( stencil ) attachments.push( gl.STENCIL );
        }

        if ( attachments.length > 0 ) {
            gl.invalidateFramebuffer( gl.FRAMEBUFFER, attachments );
        }
    }


    private readonly _gl: WebGL2RenderingContext;
    private readonly _framebuffers: WebGL2Framebuffers;

}


namespace WebGL2RenderPass {

/**
 * マルチサンプルのリゾルブ先 1 つ
 *
 * `gl.blitFramebuffer` はアタッチメントを 1 組ずつコピーするため、リゾルブ先ごとにフレームバッファを
 * 1 枚持ち、その `COLOR_ATTACHMENT0` に設定する。
 */
export interface Resolve {

    /** 読み出し元の色アタッチメントの番号 */
    color_index: number;

    /** 解決先を `COLOR_ATTACHMENT0` に設定したフレームバッファ */
    framebuffer: WebGLFramebuffer;

    /** 解決する矩形の幅 */
    width: number;

    /** 解決する矩形の高さ */
    height: number;

}

} // namespace WebGL2RenderPass


export default WebGL2RenderPass;
