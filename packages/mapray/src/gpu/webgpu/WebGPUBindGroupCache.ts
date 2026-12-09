/**
 * `GPUBindGroupLayout` のキャッシュ (WebGPU)
 *
 * キャッシュするのはレイアウトだけで、`GPUBindGroup` は要求のたびに作る。
 *
 * @internal
 */

import BindGroupLayout from "../BindGroupLayout";
import { lookup } from "../lookup";


function visibilityFlags( visibility: BindGroupLayout.Visibility | undefined ): GPUShaderStageFlags
{
    switch ( visibility ?? BindGroupLayout.Visibility.BOTH ) {
    case BindGroupLayout.Visibility.VERTEX:   return GPUShaderStage.VERTEX;
    case BindGroupLayout.Visibility.FRAGMENT: return GPUShaderStage.FRAGMENT;
    case BindGroupLayout.Visibility.BOTH:     return GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT;
    case BindGroupLayout.Visibility.COMPUTE:  return GPUShaderStage.COMPUTE;
    default:
        throw new Error( `mapray: unmapped visibility: ${visibility}` );
    }
}


const SAMPLE_TYPE: { [kind: string]: GPUTextureSampleType } = {
    "@@_BG_FLOAT_2D":       "float",
    "@@_BG_UNFILTERABLE_FLOAT_2D": "unfilterable-float",
    "@@_BG_FLOAT_2D_ARRAY": "float",
    "@@_BG_FLOAT_3D":       "float",
    "@@_BG_DEPTH_2D":       "depth",
    "@@_BG_DEPTH_2D_ARRAY": "depth",
    "@@_BG_UINT_2D":        "uint",
    "@@_BG_UINT_3D":        "uint",
    // マルチサンプルテクスチャは "float" サンプル型を使えない。
    "@@_BG_FLOAT_2D_MULTISAMPLED": "unfilterable-float",
    "@@_BG_DEPTH_2D_MULTISAMPLED": "depth",
};


const VIEW_DIMENSION: { [kind: string]: GPUTextureViewDimension } = {
    "@@_BG_FLOAT_2D":       "2d",
    "@@_BG_UNFILTERABLE_FLOAT_2D": "2d",
    "@@_BG_FLOAT_2D_ARRAY": "2d-array",
    "@@_BG_FLOAT_3D":       "3d",
    "@@_BG_DEPTH_2D":       "2d",
    "@@_BG_DEPTH_2D_ARRAY": "2d-array",
    "@@_BG_UINT_2D":        "2d",
    "@@_BG_UINT_3D":        "3d",
    "@@_BG_FLOAT_2D_MULTISAMPLED": "2d",
    "@@_BG_DEPTH_2D_MULTISAMPLED": "2d",
};


const MULTISAMPLED = new Set<string>( [
    "@@_BG_FLOAT_2D_MULTISAMPLED",
    "@@_BG_DEPTH_2D_MULTISAMPLED",
] );


const SAMPLER_TYPE: { [kind: string]: GPUSamplerBindingType } = {
    "@@_BG_FILTERING":     "filtering",
    "@@_BG_NON_FILTERING": "non-filtering",
    "@@_BG_COMPARISON":    "comparison",
};


class WebGPUBindGroupCache {

    /**
     * @param device - GPU デバイス
     */
    constructor( device: GPUDevice )
    {
        this._device  = device;
        this._layouts = new Map<string, GPUBindGroupLayout>();
    }


    /** 作成済みのレイアウト数 */
    get size(): number { return this._layouts.size; }


    /**
     * レイアウトを取得する
     *
     * 同じ内容なら同じインスタンスを返す。
     *
     * @param layout - バインドグループのレイアウト
     */
    getLayout( layout: BindGroupLayout ): GPUBindGroupLayout
    {
        let gpu_layout = this._layouts.get( layout.key );
        if ( !gpu_layout ) {
            gpu_layout = this._device.createBindGroupLayout( WebGPUBindGroupCache.toLayoutDescriptor( layout ) );
            this._layouts.set( layout.key, gpu_layout );
        }
        return gpu_layout;
    }


    /**
     * バインドグループを作る
     *
     * @param layout    - バインドグループのレイアウト
     * @param resources - 名前から実際のリソースを取得する辞書
     */
    create( layout:    BindGroupLayout,
            resources: WebGPUBindGroupCache.Resources ): GPUBindGroup
    {
        const entries: GPUBindGroupEntry[] = layout.entries.map( entry => {
            const resource = resources[entry.name];
            if ( resource === undefined ) {
                throw new Error( `mapray: no resource was given for '${entry.name}'` );
            }
            return { binding: entry.binding, resource: resource as GPUBindingResource };
        } );

        return this._device.createBindGroup( { layout: this.getLayout( layout ), entries } );
    }


    /**
     * レイアウトのディスクリプタへ変換する
     *
     * @param layout - バインドグループのレイアウト
     */
    static toLayoutDescriptor( layout: BindGroupLayout ): GPUBindGroupLayoutDescriptor
    {
        const entries: GPUBindGroupLayoutEntry[] = layout.entries.map( entry => {
            const base = { binding: entry.binding, visibility: visibilityFlags( entry.visibility ) };

            switch ( entry.kind ) {
            case BindGroupLayout.Kind.UNIFORM_BUFFER:
                return { ...base, buffer: {
                    type: "uniform" as GPUBufferBindingType,
                    hasDynamicOffset: entry.has_dynamic_offset ?? false,
                } };
            case BindGroupLayout.Kind.TEXTURE: {
                const kind = entry.texture ?? BindGroupLayout.TextureKind.FLOAT_2D;
                return { ...base, texture: {
                    sampleType:    lookup( SAMPLE_TYPE, kind, "texture kind" ),
                    viewDimension: lookup( VIEW_DIMENSION, kind, "texture kind" ),
                    multisampled:  MULTISAMPLED.has( kind ),
                } };
            }
            case BindGroupLayout.Kind.STORAGE_BUFFER:
                return { ...base, buffer: {
                    type: ( ( entry.storage ?? BindGroupLayout.StorageAccess.READ_ONLY )
                            === BindGroupLayout.StorageAccess.READ_WRITE
                        ? "storage" : "read-only-storage" ) as GPUBufferBindingType,
                } };
            case BindGroupLayout.Kind.SAMPLER: {
                const kind = entry.sampler ?? BindGroupLayout.SamplerKind.FILTERING;
                return { ...base, sampler: { type: lookup( SAMPLER_TYPE, kind, "sampler kind" ) } };
            }
            default:
                throw new Error( `mapray: unmapped binding kind: ${entry.kind}` );
            }
        } );

        return { entries };
    }


    private readonly _device:  GPUDevice;
    private readonly _layouts: Map<string, GPUBindGroupLayout>;

}


namespace WebGPUBindGroupCache {

/**
 * 名前から実際のリソースを取得する辞書
 */
export interface Resources {

    [name: string]: GPUBindingResource | undefined;

}

} // namespace WebGPUBindGroupCache


export default WebGPUBindGroupCache;
