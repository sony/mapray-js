/**
 * GPU バッファ (WebGPU)
 *
 * @internal
 */

import GpuBuffer from "../GpuBuffer";


const USAGE: { [usage: string]: GPUBufferUsageFlags } = {};


function usageFlags( usage: GpuBuffer.Usage ): GPUBufferUsageFlags
{
    // WebGPU 非対応環境でもモジュールを読み込めるよう、生成時に GPUBufferUsage を参照する。
    if ( Object.keys( USAGE ).length === 0 ) {
        USAGE["@@_GB_VERTEX"]  = GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST;
        USAGE["@@_GB_INDEX"]   = GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST;
        USAGE["@@_GB_UNIFORM"] = GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST;
        // ストレージバッファの結果を検証やピッキングで読み戻せるよう、COPY_SRC を指定する。
        USAGE["@@_GB_STORAGE"] = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
                               | GPUBufferUsage.COPY_SRC;
        USAGE["@@_GB_INDIRECT"] = GPUBufferUsage.INDIRECT | GPUBufferUsage.COPY_DST;
        USAGE["@@_GB_INDIRECT_STORAGE"] = GPUBufferUsage.INDIRECT | GPUBufferUsage.STORAGE
                                         | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC;
        USAGE["@@_GB_VERTEX_STORAGE"] = GPUBufferUsage.VERTEX | GPUBufferUsage.STORAGE
                                      | GPUBufferUsage.COPY_DST;
    }
    const flags = USAGE[usage];
    if ( flags === undefined ) {
        throw new Error( `mapray: unmapped buffer usage: ${usage}` );
    }
    return flags;
}


class WebGPUBuffer extends GpuBuffer {

    /**
     * @param device    - GPU デバイス
     * @param byte_size - バイト数 (4 の倍数)
     * @param usage     - 用途
     */
    constructor( device: GPUDevice, byte_size: number, usage: GpuBuffer.Usage )
    {
        super( byte_size, usage );

        this._device = device;
        this._buffer = device.createBuffer( {
            size:  byte_size,
            usage: usageFlags( usage ),
        } );
    }


    /** GPU バッファ */
    get handle(): GPUBuffer { return this._buffer; }


    /** `writeBuffer` で書き込む。4 byte に足りない分は詰めてから送る */
    write( data: ArrayBufferView, byte_offset: number = 0 ): void
    {
        // writeBuffer には 4 バイト単位で渡す。奇数個の uint16 インデックスなどは末尾を 0 で埋める。
        const remainder = data.byteLength % 4;
        if ( remainder === 0 ) {
            this._device.queue.writeBuffer(
                this._buffer, byte_offset, data.buffer, data.byteOffset, data.byteLength );
            return;
        }

        // パディングは直後の最大 3 バイトを 0 で埋めるため、先頭以外への書き込みは隣接データを破損する。4 の倍数でないときのみ通る
        if ( byte_offset !== 0 ) {
            throw new Error( "mapray: a write whose size is not a multiple of 4 must start at 0 on WebGPU" );
        }
        const padded = new Uint8Array( data.byteLength + 4 - remainder );
        padded.set( new Uint8Array( data.buffer, data.byteOffset, data.byteLength ) );
        this._device.queue.writeBuffer( this._buffer, byte_offset, padded );
    }


    /** `GPUBuffer.destroy` で破棄する */
    destroy(): void
    {
        this._buffer.destroy();
        this._destroyed = true;
    }


    private readonly _device: GPUDevice;
    private readonly _buffer: GPUBuffer;

}


export default WebGPUBuffer;
