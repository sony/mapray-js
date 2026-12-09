import type BindGroup from "./BindGroup";
import type ComputePipeline from "./ComputePipeline";
import type GpuBuffer from "./GpuBuffer";


/**
 * コンピュートパスのコマンドを記録するエンコーダ (WebGPU 専用)
 *
 * ディスパッチ間には暗黙のバリアが入るため、まとめて処理できるデータは同じディスパッチに渡す。
 */
abstract class ComputePassEncoder {

    /**
     * 以降のディスパッチに使うパイプラインを設定する
     *
     * @param pipeline - パイプライン
     */
    abstract setPipeline( pipeline: ComputePipeline ): void;


    /**
     * バインドグループをバインドする
     *
     * @param index                - グループ番号。{@link BindGroupLayout.group} と同じ
     * @param group                - バインドグループ
     * @param dynamic_byte_offsets - 動的オフセットを持つバインディングの位置 (番号の昇順)
     */
    abstract setBindGroup( index:                 number,
                           group:                 BindGroup,
                           dynamic_byte_offsets?: readonly number[] ): void;


    /**
     * 指定した数のワークグループをディスパッチする
     *
     * @param x - 1 次元目の数
     * @param y - 2 次元目の数 @defaultValue 1
     * @param z - 3 次元目の数 @defaultValue 1
     */
    abstract dispatchWorkgroups( x: number, y?: number, z?: number ): void;


    /**
     * GPU バッファからワークグループ数を読み取り、ディスパッチする
     *
     * バッファには `x`、`y`、`z` の順に 3 つの `u32` を格納する。
     *
     * @param buffer      - {@link GpuBuffer.Usage.INDIRECT} または {@link GpuBuffer.Usage.INDIRECT_STORAGE} のバッファ
     * @param byte_offset - 引数のバイトオフセット (4 の倍数)
     */
    abstract dispatchWorkgroupsIndirect( buffer: GpuBuffer, byte_offset?: number ): void;


    /** パスを終える */
    abstract end(): void;

}


export default ComputePassEncoder;
