/**
 * uniform バッファを参照するバインドグループのキャッシュ
 *
 * 描画ごとに変わるバッファ内の位置は動的オフセットで指定する。同じバッファページ、レイアウト、
 * およびパス共通の uniform 領域を使う描画では、同じバインドグループを再利用できる。
 *
 * @internal
 */

import type BindGroup from "./BindGroup";
import type BindGroupLayout from "./BindGroupLayout";
import type Device from "./Device";
import type DynamicBuffers from "./DynamicBuffers";
import type UniformBufferFormat from "./UniformBufferFormat";


class UniformGroupCache {

    /**
     * @param device - グループを作るデバイス
     */
    constructor( device: Device )
    {
        this._device = device;
        this._shared = new Map();
        this._owned  = new Map();
    }


    /**
     * パス共通の uniform 領域を参照するバインドグループをキャッシュから削除する
     *
     * 動的バッファの領域を回収した後に呼ぶ。ページだけを参照するグループはパスをまたいで再利用する。
     */
    clearPassGroups(): void
    {
        this._owned.clear();
    }


    /**
     * uniform バッファ用のバインドグループを取得する
     *
     * `owner` に `null` を渡せるのは、すべてのエントリが動的オフセットを使う場合に限る。
     * パス共通の領域を参照する場合は、その領域が異なるグループを区別するために `owner` を指定する。
     *
     * @param layout     - バインドグループレイアウト
     * @param allocation - 動的オフセットを使うエントリの割り当て
     * @param uniforms   - 動的オフセットを使わないエントリの割り当て。フォーマットをキーとする。不要な場合は `null`
     * @param owner      - パス共通の uniform 領域を識別するオブジェクト。共通の領域を使わない場合は `null`
     */
    get( layout:     BindGroupLayout,
         allocation: DynamicBuffers.Allocation,
         uniforms:   ReadonlyMap<UniformBufferFormat, DynamicBuffers.Allocation> | null,
         owner:      object | null ): BindGroup
    {
        return owner === null ? this._sharedGroup( layout, allocation )
                              : this._ownedGroup( layout, allocation, uniforms, owner );
    }


    private _sharedGroup( layout:     BindGroupLayout,
                          allocation: DynamicBuffers.Allocation ): BindGroup
    {
        let by_layout = this._shared.get( allocation.page );
        if ( by_layout === undefined ) {
            by_layout = new WeakMap();
            this._shared.set( allocation.page, by_layout );
        }

        let group = by_layout.get( layout );
        if ( group === undefined ) {
            const resources: BindGroup.Resources = {};
            for ( const entry of layout.entries ) {
                if ( entry.has_dynamic_offset !== true ) {
                    throw new Error( `mapray: '${entry.name}' is not a dynamic offset block, so its group needs an owner` );
                }
                resources[entry.name] = allocation;
            }
            group = this._device.createBindGroup( layout, resources );
            by_layout.set( layout, group );
        }
        return group;
    }


    private _ownedGroup( layout:     BindGroupLayout,
                         allocation: DynamicBuffers.Allocation,
                         uniforms:   ReadonlyMap<UniformBufferFormat, DynamicBuffers.Allocation> | null,
                         owner:      object ): BindGroup
    {
        let by_layout = this._owned.get( allocation.page );
        if ( by_layout === undefined ) {
            by_layout = new Map();
            this._owned.set( allocation.page, by_layout );
        }
        let by_owner = by_layout.get( layout );
        if ( by_owner === undefined ) {
            by_owner = new Map();
            by_layout.set( layout, by_owner );
        }

        let group = by_owner.get( owner );
        if ( group === undefined ) {
            const resources: BindGroup.Resources = {};
            for ( const entry of layout.entries ) {
                const shared = entry.has_dynamic_offset ? allocation
                             : entry.format !== undefined ? uniforms?.get( entry.format ) : undefined;
                if ( shared === undefined ) {
                    throw new Error( `mapray: no uniform block was allocated for '${entry.name}'` );
                }
                resources[entry.name] = shared;
            }
            group = this._device.createBindGroup( layout, resources );
            by_owner.set( owner, group );
        }
        return group;
    }


    private readonly _device: Device;

    /** 不要になったレイアウトをキャッシュが保持しないよう、レイアウトを弱参照にする */
    private readonly _shared: Map<DynamicBuffers.Page, WeakMap<BindGroupLayout, BindGroup>>;

    /** パス共通の uniform 領域を参照するグループ。パスごとにキャッシュを消去する */
    private readonly _owned: Map<DynamicBuffers.Page, Map<BindGroupLayout, Map<object, BindGroup>>>;

}


export default UniformGroupCache;
