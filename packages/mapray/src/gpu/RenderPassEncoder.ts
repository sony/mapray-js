import type BindGroup from "./BindGroup";
import type GpuBuffer from "./GpuBuffer";
import type RenderPipeline from "./RenderPipeline";


/**
 * レンダーパスに描画コマンドを記録するエンコーダ
 *
 * WebGL2 では、記録したコマンドを {@link end} でまとめて実行する。
 * レンダーステートは {@link setPipeline} で設定する。パスの途中で WebGL2 の状態を直接変更しないこと。
 */
abstract class RenderPassEncoder {

    /**
     * 以降の描画に使うパイプラインを決める
     *
     * @param pipeline - パイプライン
     */
    abstract setPipeline( pipeline: RenderPipeline ): void;


    /**
     * バインドグループをバインドする
     *
     * @param index                 - グループ番号。{@link BindGroupLayout.group} と同じ
     * @param group                 - バインドグループ
     * @param dynamic_byte_offsets  - レイアウトの宣言順に並べた動的オフセット (バイト単位)
     */
    abstract setBindGroup( index:                 number,
                           group:                 BindGroup,
                           dynamic_byte_offsets?: readonly number[] ): void;


    /**
     * 頂点バッファをバインドする
     *
     * バッファ内の属性の位置には、レイアウトの `byte_base` と属性の `byte_offset` も加算される。
     *
     * @param slot        - {@link RenderPipeline.vertex_buffers} のインデックス
     * @param buffer      - バッファ
     * @param byte_offset - レイアウトの `byte_base` に加えるオフセット (4 バイトの倍数) @defaultValue 0
     */
    abstract setVertexBuffer( slot: number, buffer: GpuBuffer, byte_offset?: number ): void;


    /**
     * インデックスバッファをバインドする
     *
     * @param buffer - バッファ
     * @param format - インデックスのフォーマット
     */
    abstract setIndexBuffer( buffer: GpuBuffer,
                             format: RenderPassEncoder.IndexFormat ): void;


    /**
     * インデックスなしで描く
     *
     * @param vertex_count   - 頂点数
     * @param instance_count - インスタンス数 @defaultValue 1
     */
    abstract draw( vertex_count: number, instance_count?: number ): void;


    /**
     * インデックスありで描く
     *
     * @param index_count    - インデックスの数
     * @param instance_count - インスタンス数 @defaultValue 1
     * @param first_index    - 描画を始めるインデックスバッファ内の位置 (要素単位) @defaultValue 0
     */
    abstract drawIndexed( index_count: number, instance_count?: number, first_index?: number ): void;


    /**
     * 点スプライトを描く
     *
     * {@link RenderPipeline.DrawMode.POINTS} を指定したパイプラインを使用する。
     *
     * @param point_count - 点の数
     * @param first_point - 描画を始める点のインデックス @defaultValue 0
     */
    abstract drawPoints( point_count: number, first_point?: number ): void;


    /**
     * GPU バッファから引数を読み、インデックスを使わずに描画する
     *
     * WebGPU 専用。バッファには `vertex_count`、`instance_count`、`first_vertex`、`first_instance` を
     * この順に `u32` で格納する。
     *
     * @param buffer      - {@link GpuBuffer.Usage.INDIRECT} で作ったバッファ
     * @param byte_offset - 引数の位置 (4 の倍数)
     */
    abstract drawIndirect( buffer: GpuBuffer, byte_offset?: number ): void;


    /**
     * GPU バッファから引数を読み、インデックスを使って描画する
     *
     * WebGPU 専用。バッファには `index_count`、`instance_count`、`first_index`、`base_vertex`、`first_instance` を
     * この順に格納する。`base_vertex` は `i32`、残りは `u32`。
     *
     * @param buffer      - {@link GpuBuffer.Usage.INDIRECT} で作ったバッファ
     * @param byte_offset - 引数の位置 (4 の倍数)
     */
    abstract drawIndexedIndirect( buffer: GpuBuffer, byte_offset?: number ): void;


    /**
     * 以降の描画のビューポートを変える
     *
     * 描画先のテクセル座標で指定する。Y 座標の原点は `v = 0` の行 (WebGL2 では下端、WebGPU では上端)。
     * パスを終了すると、ビューポートは描画先全体に戻る。
     *
     * @param x      - 左端の列
     * @param y      - 先頭の行 (v = 0 の側の端)
     * @param width  - 幅
     * @param height - 高さ
     */
    abstract setViewport( x: number, y: number, width: number, height: number ): void;


    /**
     * 以降の描画に適用するシザー矩形を設定する
     *
     * 座標系は {@link setViewport} と同じ。設定はパスの終了時に解除される。
     *
     * @param x      - 左端の列
     * @param y      - 先頭の行 (v = 0 の側の端)
     * @param width  - 幅
     * @param height - 高さ
     */
    abstract setScissorRect( x: number, y: number, width: number, height: number ): void;


    /** パスを終える */
    abstract end(): void;


    /**
     * `group` を `index` にバインドできるかを検査する
     *
     * WebGL2 で、パイプラインにないグループが別のグループのテクスチャユニットを上書きするのを防ぐ。
     *
     * @param pipeline - 現在のパイプライン。未設定の場合は `null` を渡すとグループ番号だけを検査する
     * @param index    - グループ番号
     * @param group    - バインドグループ
     *
     * @throws Error
     * グループ番号が一致しない場合、またはパイプラインに指定した番号のレイアウトがない場合
     *
     * @internal
     */
    protected requireBindable( pipeline: RenderPipeline | null, index: number, group: BindGroup ): void
    {
        if ( group.layout.group !== index ) {
            throw new Error(
                `mapray: the group is declared at ${group.layout.group} but was set at ${index}` );
        }
        if ( pipeline !== null && index >= pipeline.bind_group_layouts.length ) {
            throw new Error( `mapray: the pipeline has no bind group layout at ${index}` );
        }
    }


    /**
     * 同じグループが同じ動的オフセットでバインドされているか
     */
    protected isBound( index: number, group: BindGroup, dynamic_byte_offsets: readonly number[] ): boolean
    {
        const bound = this._bound[index];
        if ( bound === undefined || bound.group !== group || bound.offsets.length !== dynamic_byte_offsets.length ) return false;
        for ( let i = 0; i < dynamic_byte_offsets.length; ++i ) {
            if ( bound.offsets[i] !== dynamic_byte_offsets[i] ) return false;
        }
        return true;
    }


    /** {@link isBound} が見る記録を更新する */
    protected noteBound( index: number, group: BindGroup, dynamic_byte_offsets: readonly number[] ): void
    {
        let bound = this._bound[index];
        if ( bound === undefined ) bound = this._bound[index] = { group, offsets: [] };
        bound.group = group;
        bound.offsets.length = 0;
        for ( const offset of dynamic_byte_offsets ) bound.offsets.push( offset );
    }


    /** {@link isBound} の記録を捨てる */
    protected forgetBound(): void
    {
        this._bound.length = 0;
    }


    private readonly _bound: ( { group: BindGroup, offsets: number[] } | undefined )[] = [];

}


namespace RenderPassEncoder {

/** インデックスのフォーマット */
export const enum IndexFormat {

    UINT16 = "@@_IF_UINT16",
    UINT32 = "@@_IF_UINT32",

}

} // namespace RenderPassEncoder


export default RenderPassEncoder;
