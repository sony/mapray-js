/**
 * サンプラの共有キャッシュ (WebGPU)
 *
 * 同じ {@link SamplerState} を使うテクスチャ間で、サンプラを共有する。
 *
 * @internal
 */

import SamplerState from "../SamplerState";
import { lookup } from "../lookup";
import { COMPARE_FUNC } from "./WebGPURenderState";


const FILTER: { [filter: string]: GPUFilterMode } = {
    "@@_SS_NEAREST": "nearest",
    "@@_SS_LINEAR":  "linear",
};


const MIP_FILTER: { [filter: string]: GPUMipmapFilterMode } = {
    // ミップレベルが 1 つだけの場合、レベル間の補間は生じない。
    "@@_SS_MIP_NONE":    "nearest",
    "@@_SS_MIP_NEAREST": "nearest",
    "@@_SS_MIP_LINEAR":  "linear",
};


const ADDRESS_MODE: { [mode: string]: GPUAddressMode } = {
    "@@_SS_CLAMP_TO_EDGE": "clamp-to-edge",
    "@@_SS_REPEAT":        "repeat",
    "@@_SS_MIRROR_REPEAT": "mirror-repeat",
};


class WebGPUSamplerCache {

    /**
     * @param device - GPU デバイス
     */
    constructor( device: GPUDevice )
    {
        this._device   = device;
        this._samplers = new Map<string, GPUSampler>();
    }


    /** 作成済みのサンプラ数 */
    get size(): number { return this._samplers.size; }


    /**
     * 状態に対応するサンプラを取得する
     *
     * 同じ状態なら同じインスタンスを返す。
     *
     * @param state - サンプラの状態
     */
    get( state: SamplerState ): GPUSampler
    {
        let sampler = this._samplers.get( state.key );
        if ( !sampler ) {
            sampler = this._device.createSampler( WebGPUSamplerCache.toDescriptor( state ) );
            this._samplers.set( state.key, sampler );
        }
        return sampler;
    }


    /**
     * WebGPU のディスクリプタへ変換する
     *
     * @param state - サンプラの状態
     */
    static toDescriptor( state: SamplerState ): GPUSamplerDescriptor
    {
        const descriptor: GPUSamplerDescriptor = {
            magFilter:    lookup( FILTER, state.mag_filter, "filter" ),
            minFilter:    lookup( FILTER, state.min_filter, "filter" ),
            // 異方性は mipmapFilter = linear を要求する。ミップが 1 枚なら結果は変わらない
            mipmapFilter: state.max_anisotropy > 1
                ? "linear"
                : lookup( MIP_FILTER, state.mip_filter, "mip filter" ),
            addressModeU: lookup( ADDRESS_MODE, state.address_u, "address mode" ),
            addressModeV: lookup( ADDRESS_MODE, state.address_v, "address mode" ),
            addressModeW: lookup( ADDRESS_MODE, state.address_w, "address mode" ),
        };

        if ( state.max_anisotropy > 1 ) {
            descriptor.maxAnisotropy = state.max_anisotropy;
        }
        if ( state.compare !== null ) {
            descriptor.compare = lookup( COMPARE_FUNC, state.compare, "compare function" );
        }
        // mip_filter が NONE でも lodMaxClamp は設定しない。lodMaxClamp = 0 は縮小時に mag
        // フィルタを使わせ、GL の非ミップ min フィルタ (縮小は min) と食い違う

        return descriptor;
    }


    /**
     * リソースを破棄
     */
    dispose(): void
    {
        this._samplers.clear();
    }


    private readonly _device:   GPUDevice;
    private readonly _samplers: Map<string, GPUSampler>;

}


export default WebGPUSamplerCache;
