/**
 * 有効な頂点属性配列を追跡する (WebGL2)
 *
 * 頂点属性のキャッシュと WebGL の状態がずれると、エラーが出ないまま頂点属性が既定値になる。
 * 直接描画とエンコーダの両方で、このクラスを経由して頂点属性を設定する。
 *
 * @internal
 */

class WebGL2VertexAttribs {

    /**
     * @param gl - WebGL2 コンテキスト
     */
    constructor( gl: WebGL2RenderingContext )
    {
        this._gl = gl;
        this._enabled = [];
        this._divisors = [];
    }


    /**
     * 指定したロケーションの頂点属性配列だけを有効にする
     *
     * @param required - 有効にするロケーション。重複を除き、昇順に並べる
     */
    set( required: readonly number[] ): void
    {
        this._requireDefaultVertexArray();
        const gl = this._gl;
        const current = this._enabled;

        let ri = 0, ci = 0;
        while ( ci < current.length && ri < required.length ) {
            const r = required[ri];
            const c = current[ci];
            if ( c === r ) {
                ++ci;
                ++ri;
            }
            else if ( c < r ) {
                gl.disableVertexAttribArray( c );
                ++ci;
            }
            else {
                gl.enableVertexAttribArray( r );
                ++ri;
            }
        }

        while ( ci < current.length ) gl.disableVertexAttribArray( current[ci++] );
        while ( ri < required.length ) gl.enableVertexAttribArray( required[ri++] );

        // 描画ごとに呼ばれるので配列を作り直さない
        this._enabled.length = 0;
        for ( let k = 0; k < required.length; ++k ) this._enabled.push( required[k] );
    }


    /**
     * 頂点属性の divisor を設定する
     *
     * @param location - 頂点属性の位置
     * @param divisor  - divisor。インスタンス描画でないなら 0
     */
    setDivisor( location: number, divisor: number ): void
    {
        this._requireDefaultVertexArray();
        if ( this._divisors[location] === divisor ) return;
        this._divisors[location] = divisor;
        this._gl.vertexAttribDivisor( location, divisor );
    }


    /**
     * VAO をバインドする
     *
     * 追跡しているのは既定の VAO (`null`) の状態だけなので、既定以外をバインドしている間は
     * {@link set} / {@link setDivisor} が例外を投げる。
     *
     * @param vao - バインドする VAO。`null` は既定の VAO
     */
    bindVertexArray( vao: WebGLVertexArrayObject | null ): void
    {
        this._vao = vao;
        this._gl.bindVertexArray( vao );
    }


    /**
     * divisor の記録を不明にし、既定の VAO をバインドし直す
     *
     * 生の `gl` で頂点属性や VAO を触ったかもしれない区間の後に呼ぶ。有効な location の記録は
     * 捨てない (`enableVertexAttribArray` は `GLEnv.CustomWebGL2RenderingContext` の型で禁じている)。
     */
    invalidate(): void
    {
        this._divisors.length = 0;
        this.bindVertexArray( null );
    }


    /** 追跡している divisor。WebGL の実際の値との照合に使う。一度も送っていなければ `undefined` */
    divisorOf( location: number ): number | undefined { return this._divisors[location]; }


    /** 追跡している location。WebGL の実際の値との照合に使う */
    get enabled_locations(): readonly number[] { return this._enabled; }


    private _requireDefaultVertexArray(): void
    {
        if ( this._vao !== null ) {
            throw new Error( "mapray: vertex attribute tracking requires the default VAO" );
        }
    }


    private readonly _gl: WebGL2RenderingContext;

    private readonly _enabled: number[];

    /** location ごとに最後に送った divisor。未設定は不明 */
    private readonly _divisors: number[];

    /** バインドしている VAO。`null` は既定の VAO */
    private _vao: WebGLVertexArrayObject | null = null;

}


export default WebGL2VertexAttribs;
