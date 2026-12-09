import type Material from "./Material";
import type BindGroup from "./gpu/BindGroup";
import type BindGroupLayout from "./gpu/BindGroupLayout";
import type GpuBuffer from "./gpu/GpuBuffer";
import type GpuTexture from "./gpu/GpuTexture";
import type UniformBuffer from "./gpu/UniformBuffer";


/**
 * 描画対象ごとに持つバインドグループのキャッシュ
 *
 * マテリアルとレイアウトの組ごとに保持する。リソースの組が同じならグループを再利用できる。
 * リソースは同一性で比較する。渡されたリソースに破棄済みのものがあれば、グループは再利用しない。
 *
 * @internal
 */
class BindGroupSlots {

    /**
     * 前回と同じリソースの組なら、そのときのグループを返す
     *
     * @param material  - マテリアル
     * @param layout    - レイアウト
     * @param resources - マテリアルが値を供給するエントリだけを対象とし、レイアウトと同じ順序で並べる。
     * マテリアルが値を渡さなかった位置は `null`。その位置にはグループの作成時に既定値が入ることがある。
     */
    find( material:  Material,
          layout:    BindGroupLayout,
          resources: readonly BindGroupSlots.Resource[] ): BindGroup | null
    {
        const slot = this._slots.get( material )?.get( layout );
        if ( slot === undefined || slot.resources.length !== resources.length ) return null;
        for ( let i = 0; i < resources.length; ++i ) {
            const resource = resources[i];
            if ( slot.resources[i] !== resource ) return null;
            if ( resource !== null && resource.destroyed ) return null;
        }
        return slot.group;
    }


    /**
     * リソースの組とグループをキャッシュに登録する
     *
     * @param material  - マテリアル
     * @param layout    - レイアウト
     * @param resources - {@link find} と同じ順序のリソース。配列はコピーして保持する
     * @param group     - そのリソースで作ったグループ
     */
    keep( material:  Material,
          layout:    BindGroupLayout,
          resources: readonly BindGroupSlots.Resource[],
          group:     BindGroup ): void
    {
        let by_layout = this._slots.get( material );
        if ( by_layout === undefined ) {
            by_layout = new Map();
            this._slots.set( material, by_layout );
        }
        let slot = by_layout.get( layout );
        if ( slot === undefined ) {
            slot = { resources: [], group };
            by_layout.set( layout, slot );
        }
        slot.resources.length = 0;
        for ( const resource of resources ) slot.resources.push( resource );
        slot.group = group;
    }


    private readonly _slots = new WeakMap<Material, Map<BindGroupLayout, { resources: BindGroupSlots.Resource[], group: BindGroup }>>();

}


/** @internal */
namespace BindGroupSlots {

/** マテリアルから受け取るリソース。マテリアルが値を渡さなかった位置は `null` */
export type Resource = GpuTexture | GpuBuffer | UniformBuffer | null;

}


/** @internal */
export default BindGroupSlots;
