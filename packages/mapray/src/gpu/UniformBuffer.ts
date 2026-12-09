import GpuBuffer from "./GpuBuffer";
import BindGroupLayout from "./BindGroupLayout";
import type Device from "./Device";
import type UniformBufferFormat from "./UniformBufferFormat";


/**
 * マテリアルやフックごとに保持する uniform バッファ
 *
 * フレームごとに確保し直す必要がない値を格納し、値のバージョンが変わったときだけ更新する。
 * バインドグループにはこのオブジェクトを渡す。バインド先は {@link BindGroupLayout.takesUniformBuffer} を満たす必要がある。
 */
class UniformBuffer {

    /** ブロックのフォーマット */
    readonly format: UniformBufferFormat;

    readonly buffer: GpuBuffer;

    /** 破棄済みか */
    get destroyed(): boolean { return this.buffer.destroyed; }


    /**
     * @param device - バッファを作るデバイス
     * @param format - ブロックのフォーマット
     */
    constructor( device: Device,
                 format: UniformBufferFormat )
    {
        this.format   = format;
        this.buffer   = device.createBuffer( format.byte_size, GpuBuffer.Usage.UNIFORM );
        const data    = new ArrayBuffer( format.byte_size );
        this._f32     = new Float32Array( data );
        this._i32     = new Int32Array( data );
        this._version = null;
    }


    /**
     * 値のバージョンが変わった場合にバッファを更新する
     *
     * @param version - 値のバージョン
     * @param source  - 値の書き込み元。浮動小数点数と整数のビューは同じバッファを参照する
     */
    update( version: number,
            source:  UniformBuffer.Source ): void
    {
        if ( version === this._version ) return;
        source.writeUniforms( this.format, this._f32, this._i32 );
        this.buffer.write( this._f32 );
        this._version = version;
    }


    /**
     * バインド先のエントリとバッファの互換性を検査する
     *
     * @param entry - バインド先のエントリ
     *
     * @throws Error
     * エントリが {@link BindGroupLayout.takesUniformBuffer} を満たさない場合、または {@link format} が一致しない場合
     */
    requireBindableTo( entry: BindGroupLayout.Entry ): void
    {
        if ( !BindGroupLayout.takesUniformBuffer( entry ) ) {
            throw new Error( `mapray: '${entry.name}' cannot take a UniformBuffer; it needs a formatted block without a dynamic offset` );
        }
        // レイアウトが異なるとシェーダが別の位置から値を読み出す。
        if ( entry.format !== this.format ) {
            throw new Error( `mapray: the UniformBuffer bound to '${entry.name}' has a different format` );
        }
    }


    /**
     * リソースを破棄
     */
    destroy(): void
    {
        this.buffer.destroy();
    }


    private readonly _f32: Float32Array;

    private readonly _i32: Int32Array;

    /** バッファに書き込んだ値のバージョン。書き込み前は `null` */
    private _version: number | null;

}


namespace UniformBuffer {

/** {@link UniformBuffer.update} で使うデータの書き込み元 */
export interface Source {

    /** 指定されたフォーマットに従い、各値を対応するビューに書き込む */
    writeUniforms( format: UniformBufferFormat, f32: Float32Array, i32: Int32Array ): void;

}

} // namespace UniformBuffer


export default UniformBuffer;
