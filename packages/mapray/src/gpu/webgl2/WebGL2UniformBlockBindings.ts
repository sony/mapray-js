/**
 * GLSL の uniform ブロックのバインドポイントを管理するクラス
 *
 * ブロック名からバインドポイントへの対応表 ({@link WebGL2UniformBlockBindings.POINTS}) をこのクラスだけが持ち、
 * GL を直接呼ぶ描画のマテリアルと gpu レイヤーのパイプラインはリンクのとき、ここからブロックをバインドポイントへ関連付ける。
 * バインドポイントごとにバインドしたバッファを記録し、同じバッファへの `bindBufferBase` を省く。
 *
 * WebGL コンテキストごとに 1 インスタンス存在し ({@link WebGL2UniformBlockBindings.of})、そのコンテキストの
 * {@link WebGL2Device} が持つ。
 *
 * @internal
 */
/** `bindBufferBase` でバッファ全体をバインドしたことを表す値 */
const WHOLE = -1;

/** グループ 0 の生成ブロックのスロット。描画ごとのブロックと、パスで共有するブロックが並ぶ */
const GROUP0_BLOCKS = 8;

/** グループ 1〜3 の生成ブロックのスロット */
const GROUP_BLOCKS = 4;


class WebGL2UniformBlockBindings {

    /**
     * ブロック名からバインドポイント
     *
     * 番号はどれも別にする。同じ番号の 2 つのブロックは同じバッファを読む
     */
    static readonly POINTS: Readonly<{ [name: string]: number }> = Object.freeze( {
        MaprayPunctualLights: 0,
    } );


    /**
     * {@link UniformBufferFormat} から生成したブロックのバインドポイント
     *
     * {@link POINTS} の後ろに、グループ 0 は 8 つ、グループ 1〜3 は 4 つずつ並べる。
     * 最大 20 で、`MAX_UNIFORM_BUFFER_BINDINGS` の最小保証 (24) に収まる。
     *
     * @param group   - バインドグループ番号 (0〜3)
     * @param ordinal - そのグループでフォーマットを持つ uniform バッファのエントリの順 (グループ 0 は 0〜7、ほかは 0〜3)
     *
     * @throws Error
     * グループかエントリの順が範囲の外のとき
     */
    static generatedPointOf( group: number, ordinal: number ): number
    {
        const slots = ( group === 0 ) ? GROUP0_BLOCKS : GROUP_BLOCKS;
        if ( group < 0 || group >= 4 || ordinal < 0 || ordinal >= slots ) {
            throw new Error( `mapray: no uniform block binding point for group ${group}, block ${ordinal}` );
        }
        return ( group === 0 ) ? 1 + ordinal : 1 + GROUP0_BLOCKS + ( group - 1 ) * GROUP_BLOCKS + ordinal;
    }


    /**
     * WebGL コンテキストに対応するインスタンスを取得する (未生成の場合は新規生成)
     *
     * @param gl - WebGL コンテキスト
     */
    static of( gl: WebGL2RenderingContext ): WebGL2UniformBlockBindings
    {
        let bindings = WebGL2UniformBlockBindings._instances.get( gl );
        if ( bindings === undefined ) {
            bindings = new WebGL2UniformBlockBindings( gl );
            WebGL2UniformBlockBindings._instances.set( gl, bindings );
        }
        return bindings;
    }


    /**
     * ブロックのバインドポイント
     *
     * @param name - GLSL のブロック名
     *
     * @throws Error
     * 対応表に無い名前のとき
     */
    static pointOf( name: string ): number
    {
        const point = WebGL2UniformBlockBindings.POINTS[name];
        if ( point === undefined ) {
            throw new Error( `mapray: the uniform block '${name}' has no binding point` );
        }
        return point;
    }


    /**
     * 対応表のブロックのうち、プログラムが宣言しているものをバインドポイントへ関連付ける
     *
     * @param gl      - WebGL コンテキスト
     * @param program - リンク済みのプログラム
     */
    static linkDeclaredBlocks( gl: WebGL2RenderingContext, program: WebGLProgram ): void
    {
        for ( const [ name, point ] of Object.entries( WebGL2UniformBlockBindings.POINTS ) ) {
            const index = gl.getUniformBlockIndex( program, name );
            if ( index !== gl.INVALID_INDEX ) {
                gl.uniformBlockBinding( program, index, point );
            }
        }
    }


    /**
     * ブロックをバインドポイントへ関連付ける
     *
     * @param gl      - WebGL コンテキスト
     * @param program - リンク済みのプログラム
     * @param name    - GLSL のブロック名
     *
     * @throws Error
     * 対応表に無い名前のとき
     */
    static linkBlock( gl: WebGL2RenderingContext, program: WebGLProgram, name: string ): void
    {
        const point = WebGL2UniformBlockBindings.pointOf( name );
        const index = gl.getUniformBlockIndex( program, name );
        // 最適化で消えたブロックはバインド先が無い
        if ( index !== gl.INVALID_INDEX ) {
            gl.uniformBlockBinding( program, index, point );
        }
    }


    private constructor( gl: WebGL2RenderingContext )
    {
        this._gl      = gl;
        this._bound   = [];
        this._offsets = [];
        this._sizes   = [];
    }


    /**
     * バインドポイントへバッファをバインドする。前回と同じバッファなら何もしない
     *
     * @param point  - バインドポイント
     * @param buffer - uniform バッファ
     */
    bind( point: number, buffer: WebGLBuffer ): void
    {
        if ( this._bound[point] === buffer && this._offsets[point] === WHOLE ) return;
        const gl = this._gl;
        gl.bindBufferBase( gl.UNIFORM_BUFFER, point, buffer );
        this._bound[point]   = buffer;
        this._offsets[point] = WHOLE;
        this._sizes[point]   = WHOLE;
    }


    /**
     * バインドポイントへバッファの一部をバインドする。前回と同じバッファ・位置・大きさなら何もしない
     *
     * 異なるサイズのブロックを同じバインドポイントとオフセットで使うパイプラインがあるため、範囲のサイズも比較する。
     *
     * @param point       - バインドポイント
     * @param buffer      - uniform バッファ
     * @param byte_offset - 先頭のバイト位置 (`UNIFORM_BUFFER_OFFSET_ALIGNMENT` の倍数)
     * @param byte_size   - バイト数
     */
    bindRange( point: number, buffer: WebGLBuffer, byte_offset: number, byte_size: number ): void
    {
        if ( this._bound[point] === buffer && this._offsets[point] === byte_offset && this._sizes[point] === byte_size ) return;
        const gl = this._gl;
        gl.bindBufferRange( gl.UNIFORM_BUFFER, point, buffer, byte_offset, byte_size );
        this._bound[point]   = buffer;
        this._offsets[point] = byte_offset;
        this._sizes[point]   = byte_size;
    }


    /**
     * バインドポイントの記録
     *
     * @param point - バインドポイント
     *
     * @returns バインドしたバッファ。記録が無ければ `null`
     */
    boundAt( point: number ): WebGLBuffer | null
    {
        return this._bound[point] ?? null;
    }


    /**
     * バインドのキャッシュを無効化する。次の {@link bind} で実際のバインドを設定し直す
     */
    invalidate(): void
    {
        this._bound.length   = 0;
        this._offsets.length = 0;
        this._sizes.length   = 0;
    }


    /**
     * 削除するバッファの記録を捨てる
     *
     * @param buffer - 削除するバッファ
     */
    forget( buffer: WebGLBuffer ): void
    {
        for ( let point = 0; point < this._bound.length; ++point ) {
            if ( this._bound[point] === buffer ) this._bound[point] = undefined;
        }
    }


    private readonly _gl: WebGL2RenderingContext;

    private readonly _bound: ( WebGLBuffer | undefined )[];

    /** バインドポイントごとにバインドした位置。`bindBufferBase` で丸ごとバインドしたものは {@link WHOLE} */
    private readonly _offsets: number[];

    /** バインドポイントごとにバインドした大きさ。丸ごとバインドしたものは {@link WHOLE} */
    private readonly _sizes: number[];


    private static readonly _instances = new WeakMap<WebGL2RenderingContext, WebGL2UniformBlockBindings>();

}


export default WebGL2UniformBlockBindings;
