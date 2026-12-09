import type BindGroupLayout from "./BindGroupLayout";
import type DynamicBuffers from "./DynamicBuffers";
import type GpuBuffer from "./GpuBuffer";
import type GpuTexture from "./GpuTexture";
import type SamplerState from "./SamplerState";
import type UniformBuffer from "./UniformBuffer";


/**
 * バインドグループ
 *
 * WebGPU では `GPUBindGroup` を再利用する。WebGL2 では
 * {@link RenderPassEncoder.setBindGroup} でテクスチャユニットを割り当てる。
 */
abstract class BindGroup {

    /** バインドグループのレイアウト */
    readonly layout: BindGroupLayout;


    /**
     * @param layout - バインドグループのレイアウト
     */
    protected constructor( layout: BindGroupLayout )
    {
        this.layout = layout;
    }


    /** リソースを破棄する */
    abstract destroy(): void;

}


namespace BindGroup {

/**
 * 名前にバインドされるリソース
 *
 * uniform ブロックは {@link DynamicBuffers.Allocation} で渡す。WebGPU はページのバッファを
 * 動的オフセットでバインドし、WebGL2 は CPU 側のページのデータを `gl.uniform*` で設定する。
 * ストレージバッファは {@link GpuBuffer} で渡す (バッファ全体。動的オフセットは持たない)。
 * 長期間保持する uniform ブロックには {@link UniformBuffer} を使う。対応するエントリには
 * フォーマットが必要で、動的オフセットは指定できない。
 */
export type Resource = GpuTexture | SamplerState | DynamicBuffers.Allocation | GpuBuffer | UniformBuffer;


/**
 * 名前からリソースを取得する辞書
 *
 * {@link BindGroupLayout} のエントリ名をキーにする。uniform の動的バイトオフセットは
 * {@link RenderPassEncoder.setBindGroup} に渡す。
 */
export interface Resources {

    [name: string]: Resource | undefined;

}

} // namespace BindGroup


export default BindGroup;
