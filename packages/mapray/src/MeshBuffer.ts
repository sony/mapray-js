import GpuBuffer from "./gpu/GpuBuffer";
import GLEnv from "./GLEnv";


/**
 * メッシュ用のバッファ
 *
 * @internal
 */
class MeshBuffer {

    /**
     * 注意: `ARRAY_BUFFER` へのバインドは `null` に設定される。
     *
     * @param glenv   - WebGL 環境
     * @param src     - 元データ
     * @param options - オプション
     */
    constructor( glenv:    GLEnv,
                 src:      ArrayBuffer | ArrayBufferView,
                 options?: Option )
    {
        this._glenv = glenv;

        const usage = ( options?.target === MeshBuffer.Target.INDEX )
            ? GpuBuffer.Usage.INDEX
            : GpuBuffer.Usage.VERTEX;
        const view = ( src instanceof ArrayBuffer ) ? new Uint8Array( src ) : src;

        // 分割数が 0 などで空のメッシュも作れるように、空のデータにも最小の確保をする (GpuBuffer は 0 バイトを拒む)
        this._buffer = glenv.device.createBuffer(
            GpuBuffer.alignedByteSize( Math.max( view.byteLength, 1 ) ), usage );
        this._buffer.write( view );
        this._byte_size = view.byteLength;
    }


    /** バッファ */
    get buffer(): GpuBuffer { return this._buffer; }


    /**
     * 生成時に渡したデータのバイト数
     *
     * GPU 上の確保は {@link buffer} の `byte_size` (4 の倍数へ切り上げた値) である。
     * {@link dispose} 後は 0 を返す。
     */
    get byte_size(): number { return this._byte_size; }


    /**
     * リソースを破棄
     */
    dispose(): void
    {
        this._buffer.destroy();
        this._byte_size = 0;
    }


    private readonly _glenv:  GLEnv;
    private readonly _buffer: GpuBuffer;

    /** 渡したデータのバイト数 */
    private _byte_size: number;

}


/**
 * {@link MeshBuffer.constructor} に与えるオプションの型
 *
 * @internal
 */
export interface Option {

    /**
     * バッファの使用目的
     *
     * @defaultValue {@link Target.ATTRIBUTE}
     */
    target?: MeshBuffer.Target;

}


namespace MeshBuffer {

/**
 * バッファの使用目的の型
 *
 * @internal
 */
export const enum Target {

    /**
     * 頂点属性
     */
    ATTRIBUTE = "@@_Target.ATTRIBUTE",

    /**
     * インデックス
     */
    INDEX = "@@_Target.INDEX",

}

} // namespace MeshBuffer


export default MeshBuffer;
