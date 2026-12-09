/**
 * WebGPU 用のバインドグループ
 *
 * 同じページ内の uniform ブロックを参照する場合は、動的オフセットだけを変えて `GPUBindGroup` を再利用できる。
 *
 * @internal
 */

import BindGroup from "../BindGroup";
import BindGroupLayout from "../BindGroupLayout";
import type DynamicBuffers from "../DynamicBuffers";
import type { WebGPUUniformPage } from "./WebGPUDynamicBuffers";
import type SamplerState from "../SamplerState";
import UniformBuffer from "../UniformBuffer";
import WebGPUBindGroupCache from "./WebGPUBindGroupCache";
import WebGPUBuffer from "./WebGPUBuffer";
import type WebGPUSamplerCache from "./WebGPUSamplerCache";
import WebGPUTexture from "./WebGPUTexture";


class WebGPUBindGroup extends BindGroup {

    /**
     * @param cache         - バインドグループレイアウトのキャッシュ
     * @param sampler_cache - サンプラの共有キャッシュ
     * @param layout        - バインドグループのレイアウト
     * @param resources     - 名前からリソースを取得する辞書
     */
    constructor( cache:         WebGPUBindGroupCache,
                 sampler_cache: WebGPUSamplerCache,
                 layout:        BindGroupLayout,
                 resources:     BindGroup.Resources )
    {
        super( layout );

        const entries: WebGPUBindGroupCache.Resources = {};

        for ( const entry of layout.entries ) {
            const resource = resources[entry.name];
            if ( resource === undefined ) {
                throw new Error( `mapray: no resource was given for '${entry.name}'` );
            }

            switch ( entry.kind ) {

            case BindGroupLayout.Kind.TEXTURE:
                entries[entry.name] = ( resource as WebGPUTexture ).sample_view;
                break;

            case BindGroupLayout.Kind.SAMPLER:
                entries[entry.name] = sampler_cache.get( resource as SamplerState );
                break;

            case BindGroupLayout.Kind.STORAGE_BUFFER:
                // バッファ全体。動的オフセットは持たないので長さも宣言しない
                entries[entry.name] = { buffer: ( resource as WebGPUBuffer ).handle };
                break;

            case BindGroupLayout.Kind.UNIFORM_BUFFER: {
                if ( resource instanceof UniformBuffer ) {
                    resource.requireBindableTo( entry );
                    entries[entry.name] = {
                        buffer: ( resource.buffer as WebGPUBuffer ).handle,
                        offset: 0,
                        size:   resource.format.byte_size,
                    };
                    break;
                }
                if ( entry.whole_buffer === true ) {
                    entries[entry.name] = { buffer: ( resource as WebGPUBuffer ).handle };
                    break;
                }
                const format = entry.format;
                if ( format === undefined ) {
                    throw new Error( `mapray: '${entry.name}' has no uniform block format` );
                }
                const allocation = resource as DynamicBuffers.Allocation;
                const page = allocation.page as WebGPUUniformPage;
                entries[entry.name] = {
                    buffer: page.buffer,
                    // 位置は動的オフセットで決めるので、ここでは長さだけ宣言する
                    offset: entry.has_dynamic_offset ? 0 : allocation.byte_offset,
                    size:   format.byte_size,
                };
                break;
            }

            }
        }

        this._handle = cache.create( layout, entries );
    }


    /** `GPUBindGroup` */
    get handle(): GPUBindGroup { return this._handle; }


    /** `GPUBindGroup` を明示的に破棄する API が WebGPU に無いので、何もしない */
    override destroy(): void {}


    private readonly _handle: GPUBindGroup;

}


export default WebGPUBindGroup;
