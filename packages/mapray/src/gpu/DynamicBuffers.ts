/**
 * 描画ごとの uniform データをアップロードする一時バッファ群
 *
 * 同じマテリアルを使う描画でも uniform の値を上書きしないよう、描画ごとに別の領域を割り当てる。
 * {@link flush} を呼ぶと、使用した範囲を GPU へまとめて転送する。
 *
 * @internal
 */


function roundUp( value: number, alignment: number ): number
{
    return Math.ceil( value / alignment ) * alignment;
}


abstract class DynamicBuffers {

    /**
     * @param options - オプション
     */
    constructor( options: DynamicBuffers.Option )
    {
        if ( options.page_bytes <= 0 || options.byte_alignment <= 0 || options.byte_alignment % 4 !== 0 ) {
            throw new Error( "mapray: invalid DynamicBuffers option" );
        }

        this._page_bytes     = options.page_bytes;
        this._byte_alignment = options.byte_alignment;
        this._free_pages     = [];
        this._used_pages     = [];
        this._in_flight      = [];
        this._active_page    = null;
        this._active_bytes   = 0;
        this._num_allocs     = 0;
    }


    /** ページのバイト数 */
    get page_bytes(): number { return this._page_bytes; }


    /** 割り当てる領域のオフセットのアライメント */
    get byte_alignment(): number { return this._byte_alignment; }


    /** 前回の {@link flush} からの割り当て回数 */
    get num_allocations(): number { return this._num_allocs; }


    /** 確保済みページ数 (使用中 + 空き) */
    get num_pages(): number
    {
        return this._free_pages.length + this._used_pages.length + this._in_flight.length + ( this._active_page ? 1 : 0 );
    }


    /**
     * uniform データを書き込む領域を割り当てる
     *
     * @param byte_size - 必要なバイト数
     *
     * @throws Error
     * `byte_size` が 4 の正の倍数でないか、ページサイズを超える場合
     */
    alloc( byte_size: number ): DynamicBuffers.Allocation
    {
        if ( byte_size <= 0 ) {
            throw new Error( `mapray: invalid allocation size: ${byte_size}` );
        }
        if ( byte_size > this._page_bytes ) {
            throw new Error( `mapray: allocation of ${byte_size} bytes exceeds the page size of ${this._page_bytes}` );
        }
        // 32 ビットのビューで末尾までアクセスできるよう、バイト数を検証する。
        if ( byte_size % 4 !== 0 ) {
            throw new Error( `mapray: allocation size must be a multiple of 4: ${byte_size}` );
        }

        let start = this._active_page ? roundUp( this._active_bytes, this._byte_alignment ) : 0;

        if ( this._active_page && start + byte_size > this._page_bytes ) {
            this._retireActivePage();
            start = 0;
        }

        if ( !this._active_page ) {
            this._active_page  = this._free_pages.pop() ?? this._createPage( this._page_bytes );
            this._active_bytes = 0;
        }

        const page = this._active_page;
        this._active_bytes = start + byte_size;
        ++this._num_allocs;

        const f32 = new Float32Array( page.data, start, byte_size >> 2 );
        // 今回の描画で設定されない uniform に、再利用したページの値が残らないようにする。
        f32.fill( 0 );

        return {
            page,
            byte_offset: start,
            f32,
            i32: new Int32Array( page.data, start, byte_size >> 2 ),
            generation: 0,
        };
    }


    /**
     * 使用した範囲を GPU へ転送し、再利用できるページを回収する
     *
     * 描画コマンドを送信する前に 1 回だけ呼ぶ。
     */
    flush(): void
    {
        this._retireActivePage();

        for ( const used of this._used_pages ) {
            used.page.upload( used.byte_size );
        }

        // 前回までに返らなかったページも問い合わせ直す。返らないページを捨てると、二度と使えず破棄もされない
        const candidates = this._in_flight.concat( this._used_pages.map( used => used.page ) );
        const recycled = new Set( this._recyclePages( candidates ) );
        this._in_flight.length = 0;
        for ( const page of candidates ) {
            if ( recycled.has( page ) ) this._free_pages.push( page );
            else this._in_flight.push( page );
        }

        this._used_pages.length = 0;
        this._num_allocs = 0;
    }


    /**
     * すべてのページを破棄する
     */
    dispose(): void
    {
        this._retireActivePage();
        for ( const used of this._used_pages ) used.page.destroy();
        for ( const page of this._free_pages ) page.destroy();
        for ( const page of this._in_flight ) page.destroy();
        this._in_flight.length = 0;
        this._used_pages.length = 0;
        this._free_pages.length = 0;
    }


    /**
     * ページを生成する
     *
     * @param page_bytes - ページのバイト数
     */
    protected abstract _createPage( page_bytes: number ): DynamicBuffers.Page;


    /**
     * アップロード済みページのうち、再利用できるものを返す
     *
     * `queue.writeBuffer` は呼び出し時にデータをコピーするため、既定では全ページをすぐに返す。
     * 後で転送するバックエンドでは、転送が完了したページだけを返すようにオーバーライドする。
     * 返さなかったページは、次の {@link flush} で再び渡す。
     *
     * @param pages - アップロードを終えたページ
     * @return 再利用してよいページ
     */
    protected _recyclePages( pages: DynamicBuffers.Page[] ): DynamicBuffers.Page[]
    {
        return pages;
    }


    private _retireActivePage(): void
    {
        if ( this._active_page && this._active_bytes > 0 ) {
            this._used_pages.push( { page: this._active_page, byte_size: this._active_bytes } );
        }
        else if ( this._active_page ) {
            this._free_pages.push( this._active_page );
        }
        this._active_page  = null;
        this._active_bytes = 0;
    }


    private readonly _page_bytes:     number;
    private readonly _byte_alignment: number;
    private readonly _free_pages:     DynamicBuffers.Page[];
    private readonly _used_pages:     { page: DynamicBuffers.Page, byte_size: number }[];
    /** {@link _recyclePages} がまだ返していない (転送中の) ページ */
    private readonly _in_flight:      DynamicBuffers.Page[];
    private _active_page:             DynamicBuffers.Page | null;
    private _active_bytes:            number;
    private _num_allocs:              number;

}


namespace DynamicBuffers {

/**
 * {@link DynamicBuffers.constructor} のオプション
 */
export interface Option {

    /** ページのバイト数 */
    page_bytes: number;

    /**
     * 割り当てる領域のオフセットのアライメント。32 ビットのビューを使うため、4 バイトの正の倍数を指定する。
     *
     * WebGPU では `GPUSupportedLimits.minUniformBufferOffsetAlignment` を渡す。
     */
    byte_alignment: number;

}


/**
 * CPU から書き込めるページ
 */
export abstract class Page {

    /** CPU 側のストレージ */
    readonly data: ArrayBuffer;


    /**
     * @param byte_size - ページのバイト数
     */
    constructor( byte_size: number )
    {
        this.data = new ArrayBuffer( byte_size );
    }


    /**
     * 先頭から `byte_size` バイトを GPU へ送る
     *
     * @param byte_size - 使用したバイト数
     */
    abstract upload( byte_size: number ): void;


    /**
     * リソースを破棄
     */
    abstract destroy(): void;

}


/**
 * 割り当てられた領域
 */
export interface Allocation {

    /** 割り当て元のページ */
    page: Page;

    /** ページ先頭からのバイトオフセット */
    byte_offset: number;

    /** この領域の浮動小数点数ビュー */
    f32: Float32Array;

    /** この領域の整数ビュー */
    i32: Int32Array;

    /**
     * uniform データを書き込んだ回数。
     *
     * 同じ領域を続けてバインドするときに、uniform の再設定が必要かを判定するために使う。
     * データを書き込んだ側が更新する。
     */
    generation: number;

}

} // namespace DynamicBuffers


export default DynamicBuffers;
