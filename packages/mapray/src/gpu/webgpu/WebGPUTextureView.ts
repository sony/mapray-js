/**
 * テクスチャの 1 層・1 ミップを指すビュー (WebGPU)
 *
 * @internal
 */

import GpuTextureView from "../GpuTextureView";
import type WebGPUTexture from "./WebGPUTexture";


class WebGPUTextureView extends GpuTextureView {

    /**
     * 描画先に設定するビュー
     *
     * `WebGPUTexture.attachment_view` と同じ名前にして、`WebGPUDevice` がテクスチャとビューを分けずに設定できるようにする。
     */
    readonly attachment_view: GPUTextureView;


    /**
     * @param texture - 元のテクスチャ
     * @param option  - 対象のレイヤーとミップレベル
     */
    constructor( texture: WebGPUTexture, option: GpuTextureView.Option )
    {
        super( texture, option );

        this.attachment_view = texture.handle.createView( {
            dimension:       "2d",
            baseArrayLayer:  this.layer,
            arrayLayerCount: 1,
            baseMipLevel:    this.level,
            mipLevelCount:   1,
        } );
    }

}


export default WebGPUTextureView;
