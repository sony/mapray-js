/**
 * バインドされているフレームバッファを追跡する (WebGL2)
 *
 * フレームバッファのバインドを一元管理する。入れ子の描画が終わると、スタックから呼び出し元の描画先を復元する。
 *
 * スタックが空になった場合は、キャンバス (`null`) を描画先に戻す。
 * 呼び出し元の読み取り先と描画先の両方を復元する必要がある場合だけ、{@link pushPreservingCaller} で WebGL の状態を取得する。
 *
 * @internal
 */

import type RenderPass from "../RenderPass";


class WebGL2Framebuffers {

    /**
     * @param gl - WebGL2 コンテキスト
     */
    constructor( gl: WebGL2RenderingContext )
    {
        this._gl    = gl;
        this._stack = [];
    }


    /**
     * 描画先をバインドして積む
     *
     * @param framebuffer - 描画先。`null` は既定のフレームバッファ
     */
    push( framebuffer: WebGLFramebuffer | null ): void
    {
        this._gl.bindFramebuffer( this._gl.FRAMEBUFFER, framebuffer );
        this._stack.push( { read: framebuffer, draw: framebuffer, restore: null } );
    }


    /**
     * いまの `READ_FRAMEBUFFER` と `DRAW_FRAMEBUFFER` を GL から読んでから、描画先をバインドして積む
     *
     * 対応する {@link pop} で、読み取り先と描画先のバインドを個別に復元する。
     *
     * @param framebuffer - 描画先。`null` は既定のフレームバッファ
     */
    pushPreservingCaller( framebuffer: WebGLFramebuffer | null ): void
    {
        const gl = this._gl;
        const restore = {
            read: gl.getParameter( gl.READ_FRAMEBUFFER_BINDING ) as WebGLFramebuffer | null,
            draw: gl.getParameter( gl.DRAW_FRAMEBUFFER_BINDING ) as WebGLFramebuffer | null,
        };
        gl.bindFramebuffer( gl.FRAMEBUFFER, framebuffer );
        this._stack.push( { read: framebuffer, draw: framebuffer, restore } );
    }


    /**
     * 直前の描画先へ戻す
     *
     * @throws Error
     * {@link push} と対応していないとき
     */
    pop(): void
    {
        if ( this._stack.length === 0 ) {
            throw new Error( "mapray: framebuffer pop without push" );
        }
        const popped = this._stack.pop()!;
        this._bindPair( popped.restore ?? this._top() );
    }


    /**
     * 読み出し元と書き込み先を設定して `body` を実行し、追跡しているバインディングへ戻す
     *
     * `READ_FRAMEBUFFER` と `DRAW_FRAMEBUFFER` は `FRAMEBUFFER` とは別のバインドポイントで、
     * 個別に `null` へ戻すと `FRAMEBUFFER` でバインドしていた描画先が実質外れる。
     *
     * @param read - 読み出し元。`null` は既定のフレームバッファ
     * @param draw - 書き込み先。`null` は既定のフレームバッファ
     * @param body - `gl.blitFramebuffer` を呼ぶ処理。複数回呼んでよい
     */
    blit( read: WebGLFramebuffer | null,
          draw: WebGLFramebuffer | null,
          body: () => void ): void
    {
        const gl = this._gl;
        // body の中の push / pop がこの組へ戻れるよう、組のまま積む
        this._stack.push( { read, draw, restore: null } );
        try {
            gl.bindFramebuffer( gl.READ_FRAMEBUFFER, read );
            gl.bindFramebuffer( gl.DRAW_FRAMEBUFFER, draw );
            body();
        }
        finally {
            this._stack.pop();
            this._bindPair( this._top() );
        }
    }


    /**
     * 表示と後処理のため、既定のフレームバッファへ切り替える。
     * 入れ子の呼び出しでは外側の描画先を復元できるように積む。戻り値が true のときは呼び出し元で pop する。
     */
    beginCanvasPresentation(): boolean
    {
        this._canvas.read = this._canvas.draw = null;
        if ( this._stack.length > 0 ) {
            this.push( null );
            return true;
        }
        this._bindPair( this._canvas );
        return false;
    }


    /**
     * キャンバスの代わりの描画先。`null` なら既定のフレームバッファがキャンバス
     *
     * 何も積んでいないときに、ここへ描く。何も積んでいなければ、設定と同時にバインドする。
     */
    get canvas(): WebGLFramebuffer | null { return this._canvas.draw; }

    set canvas( framebuffer: WebGLFramebuffer | null )
    {
        if ( this._canvas.draw === framebuffer ) return;
        this._canvas.read = this._canvas.draw = framebuffer;
        if ( this._stack.length === 0 ) this._bindPair( this._canvas );
    }


    /**
     * 追跡している描画先
     *
     * 何も積んでいなければキャンバス ({@link canvas})。
     */
    get current(): WebGLFramebuffer | null
    {
        return this._top().draw;
    }


    /** 一番上の組。無ければキャンバス */
    private _top(): { read: WebGLFramebuffer | null, draw: WebGLFramebuffer | null }
    {
        return this._stack.length > 0 ? this._stack[this._stack.length - 1] : this._canvas;
    }


    /** READ と DRAW が同じなら `FRAMEBUFFER` へ 1 回、違えばそれぞれへバインドする */
    private _bindPair( pair: { read: WebGLFramebuffer | null, draw: WebGLFramebuffer | null } ): void
    {
        const gl = this._gl;
        if ( pair.read === pair.draw ) {
            gl.bindFramebuffer( gl.FRAMEBUFFER, pair.draw );
        }
        else {
            gl.bindFramebuffer( gl.READ_FRAMEBUFFER, pair.read );
            gl.bindFramebuffer( gl.DRAW_FRAMEBUFFER, pair.draw );
        }
    }


    /** 積まれている数。フレームの終わりに 0 でなければ push と pop が対応していない */
    get depth(): number { return this._stack.length; }


    /**
     * アタッチメントの組に対応するフレームバッファ
     *
     * 数が少ないので線形に探す。
     *
     * @param targets - アタッチメントの組
     */
    forTargets( targets: RenderPass.Targets ): WebGLFramebuffer | undefined
    {
        const color = targets.color ?? [];
        const depth = targets.depth_stencil;
        for ( const entry of this._by_targets ) {
            if ( entry.depth !== depth ) continue;
            if ( entry.color.length !== color.length ) continue;
            if ( entry.color.every( ( t, i ) => t === color[i] ) ) return entry.framebuffer;
        }
        return undefined;
    }


    /**
     * アタッチメントの組とフレームバッファの対応をキャッシュする
     *
     * `FrameBuffer` のように自前で組んだものも登録する。登録しないと同じアタッチメントに
     * 対して 2 つ目を作ってしまう。
     *
     * @param targets     - アタッチメントの組
     * @param framebuffer - そのアタッチメントを設定したフレームバッファ
     * @param owned       - この管理オブジェクトが破棄時に削除する場合に `true`
     */
    register( targets: RenderPass.Targets, framebuffer: WebGLFramebuffer, owned: boolean = false ): void
    {
        this._by_targets.push( {
            color: [ ...( targets.color ?? [] ) ],
            depth: targets.depth_stencil,
            framebuffer,
            owned,
        } );
    }


    /**
     * {@link register} の対応を外す
     *
     * @param framebuffer - 登録したフレームバッファ
     * @return 解除したフレームバッファがデバイスの所有なら true
     */
    unregister( framebuffer: WebGLFramebuffer ): boolean
    {
        const index = this._by_targets.findIndex( e => e.framebuffer === framebuffer );
        if ( index < 0 ) return false;
        const [ entry ] = this._by_targets.splice( index, 1 );
        return entry.owned;
    }


    /** 登録を解除し、このデバイスが確保したフレームバッファを削除する */
    dispose(): void
    {
        for ( const entry of this._by_targets ) {
            if ( entry.owned ) this._gl.deleteFramebuffer( entry.framebuffer );
        }
        this._by_targets.length = 0;
        this._stack.length = 0;
    }


    private readonly _gl: WebGL2RenderingContext;

    /** 何も積んでいないときの組 ({@link canvas}) */
    private readonly _canvas: { read: WebGLFramebuffer | null, draw: WebGLFramebuffer | null } = { read: null, draw: null };

    /** 積んだ READ と DRAW の組。`restore` は {@link pushPreservingCaller} が読んだ、降ろすときの戻し先 */
    private readonly _stack: { read: WebGLFramebuffer | null, draw: WebGLFramebuffer | null,
                               restore: { read: WebGLFramebuffer | null, draw: WebGLFramebuffer | null } | null }[];

    /** アタッチメントの組ごとのフレームバッファ */
    private readonly _by_targets: {
        color: RenderPass.TargetTexture[], depth: RenderPass.TargetTexture | undefined,
        framebuffer: WebGLFramebuffer, owned: boolean }[] = [];

}


export default WebGL2Framebuffers;
