/**
 * 描画ごとの uniform をアップロードする一時バッファ (WebGPU)
 *
 * ページを参照するバインドグループは `UniformGroupCache` がページとレイアウトの組ごとに使い回し、
 * 描画ごとに変えるのは dynamic offset だけにする。
 *
 * @internal
 */

import DynamicBuffers from "../DynamicBuffers";


/**
 * uniform 用のページ
 */
class WebGPUUniformPage extends DynamicBuffers.Page {

    /**
     * @param device    - GPU デバイス
     * @param byte_size - ページのバイト数
     */
    constructor( device: GPUDevice, byte_size: number )
    {
        super( byte_size );

        this._device = device;
        this._buffer = device.createBuffer( {
            label: "mapray uniform page",
            size:  byte_size,
            usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
        } );
    }


    /** ページの GPU バッファ */
    get buffer(): GPUBuffer { return this._buffer; }


    /**
     * 書き込んだ範囲を GPU へ送る
     *
     * `queue.writeBuffer` はキュー上で順序が保たれるので、後にサブミットするコマンドは転送後の内容を読む。
         */
    upload( byte_size: number ): void
    {
        this._device.queue.writeBuffer( this._buffer, 0, this.data, 0, byte_size );
    }


    /** `GPUBuffer.destroy` で破棄する */
    destroy(): void
    {
        this._buffer.destroy();
    }


    private readonly _device: GPUDevice;
    private readonly _buffer: GPUBuffer;

}


class WebGPUDynamicBuffers extends DynamicBuffers {

    /**
     * @param device  - GPU デバイス
     * @param options - オプション
     */
    constructor( device: GPUDevice, options: DynamicBuffers.Option )
    {
        super( options );
        this._device = device;
    }


    protected _createPage( page_bytes: number ): DynamicBuffers.Page
    {
        return new WebGPUUniformPage( this._device, page_bytes );
    }


    private readonly _device: GPUDevice;

}


export { WebGPUUniformPage };
export default WebGPUDynamicBuffers;
