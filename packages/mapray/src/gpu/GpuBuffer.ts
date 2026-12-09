/**
 * GPU バッファ。用途は生成時に固定する。
 *
 * @internal
 */


/** WebGPU の書き込み時の制約に合わせ、バッファサイズを 4 バイト単位にそろえる。 */
const BUFFER_ALIGNMENT = 4;


abstract class GpuBuffer {

    /** バッファのバイト数 */
    readonly byte_size: number;

    /** 用途 */
    readonly usage: GpuBuffer.Usage;

    /** 破棄済みか */
    get destroyed(): boolean { return this._destroyed; }


    /**
     * @param byte_size - バイト数
     * @param usage     - 用途
     */
    protected constructor( byte_size: number, usage: GpuBuffer.Usage )
    {
        if ( byte_size <= 0 ) {
            throw new Error( `mapray: invalid buffer size: ${byte_size}` );
        }
        if ( byte_size % BUFFER_ALIGNMENT !== 0 ) {
            throw new Error(
                `mapray: buffer size must be a multiple of ${BUFFER_ALIGNMENT}, got ${byte_size}. ` +
                `Use GpuBuffer.alignedByteSize().` );
        }

        this.byte_size = byte_size;
        this.usage     = usage;
    }


    /**
     * 内容を書き込む
     *
     * WebGPU は 4 バイト単位でしか書けないので、`data` のバイト数が 4 の倍数でないと、直後の最大 3 バイトを 0 にする。
     * 途中の範囲を書き換えるときは、4 の倍数のバイト数で書く。
     *
     * @param data        - 書き込むデータ
     * @param byte_offset - バッファ先頭からのバイトオフセット
     */
    abstract write( data: ArrayBufferView, byte_offset?: number ): void;


    /**
     * リソースを破棄する
     *
     * 実装では {@link _destroyed} を `true` にする。
     */
    abstract destroy(): void;


    /**
     * 4 バイトの倍数へ切り上げたバイト数
     *
     * @param byte_size - 元のバイト数
     */
    static alignedByteSize( byte_size: number ): number
    {
        return Math.ceil( byte_size / BUFFER_ALIGNMENT ) * BUFFER_ALIGNMENT;
    }


    protected _destroyed: boolean = false;

}


namespace GpuBuffer {

/**
 * バッファの用途
 */
export const enum Usage {

    VERTEX  = "@@_GB_VERTEX",
    INDEX   = "@@_GB_INDEX",
    UNIFORM = "@@_GB_UNIFORM",

    /**
     * コンピュートシェーダから読み書きするバッファ
     *
     * WebGPU 専用。WebGL2 では生成時に例外を送出する。利用できるかどうかは {@link Device.supports_compute} で確認できる。
     */
    STORAGE = "@@_GB_STORAGE",

    /**
     * 間接描画や間接ディスパッチの引数を格納するバッファ
     *
     * WebGPU 専用。WebGL2 では生成時に例外になる。
     */
    INDIRECT = "@@_GB_INDIRECT",

    /**
     * コンピュートシェーダが書き込んだワークグループ数を {@link ComputePassEncoder.dispatchWorkgroupsIndirect} に渡すバッファ。
     *
     * WebGPU 専用。WebGL2 では生成時に例外を送出する。
     */
    INDIRECT_STORAGE = "@@_GB_INDIRECT_STORAGE",

    /**
     * コンピュートシェーダからも読み出せる頂点バッファ。
     *
     * WebGL2 では頂点バッファとして使える。
     */
    VERTEX_STORAGE = "@@_GB_VERTEX_STORAGE",

}

} // namespace GpuBuffer


export default GpuBuffer;
