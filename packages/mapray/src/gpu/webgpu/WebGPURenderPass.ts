/**
 * レンダーパスを WebGPU のディスクリプタへ変換する
 *
 * @internal
 */

import RenderPass from "../RenderPass";
import { lookup } from "../lookup";


const LOAD_OP: { [op: string]: GPULoadOp } = {
    "@@_RP_LOAD":  "load",
    "@@_RP_CLEAR": "clear",
};


const STORE_OP: { [op: string]: GPUStoreOp } = {
    "@@_RP_STORE":   "store",
    "@@_RP_DISCARD": "discard",
};


class WebGPURenderPass {

    // インスタンスは生成できない
    private constructor() {}


    /**
     * `beginRenderPass()` に渡すディスクリプタを作る
     *
     * @param pass    - パスの内容
     * @param targets - 実際の描画先
     */
    static toDescriptor( pass:    RenderPass,
                         targets: WebGPURenderPass.Targets ): GPURenderPassDescriptor
    {
        if ( targets.color.length !== pass.color.length ) {
            throw new Error(
                `mapray: the pass declares ${pass.color.length} color attachment(s) ` +
                `but ${targets.color.length} view(s) were given` );
        }

        const colorAttachments: GPURenderPassColorAttachment[] = pass.color.map( ( a, i ) => {
            const attachment: GPURenderPassColorAttachment = {
                view:    targets.color[i],
                loadOp:  lookup( LOAD_OP, a.load_op, "load op" ),
                storeOp: lookup( STORE_OP, a.store_op, "store op" ),
            };
            if ( a.load_op === RenderPass.LoadOp.CLEAR ) {
                const [ r, g, b, alpha ] = a.clear_value;
                attachment.clearValue = { r, g, b, a: alpha };
            }
            if ( targets.resolve?.[i] ) {
                attachment.resolveTarget = targets.resolve[i];
            }
            return attachment;
        } );

        const descriptor: GPURenderPassDescriptor = { colorAttachments };

        const ds = pass.depth_stencil;
        if ( ds ) {
            if ( !targets.depth_stencil ) {
                throw new Error( "mapray: the pass declares a depth attachment but no view was given" );
            }
            const attachment: GPURenderPassDepthStencilAttachment = {
                view:          targets.depth_stencil,
                depthLoadOp:   lookup( LOAD_OP, ds.depth_load_op, "load op" ),
                depthStoreOp:  lookup( STORE_OP, ds.depth_store_op, "store op" ),
            };
            if ( ds.depth_load_op === RenderPass.LoadOp.CLEAR ) {
                attachment.depthClearValue = ds.depth_clear_value;
            }
            // 深度だけのフォーマットにステンシルの指定を付けると検証で弾かれる
            if ( ds.has_stencil ) {
                attachment.stencilLoadOp  = lookup( LOAD_OP, ds.stencil_load_op, "load op" );
                attachment.stencilStoreOp = lookup( STORE_OP, ds.stencil_store_op, "store op" );
                if ( ds.stencil_load_op === RenderPass.LoadOp.CLEAR ) {
                    attachment.stencilClearValue = ds.stencil_clear_value;
                }
            }
            descriptor.depthStencilAttachment = attachment;
        }

        return descriptor;
    }

}


namespace WebGPURenderPass {

/**
 * {@link WebGPURenderPass.toDescriptor} に渡す描画先
 */
export interface Targets {

    /** カラーアタッチメント。{@link RenderPass.color} と同じ数 */
    color: GPUTextureView[];

    /** マルチサンプルの解決先 */
    resolve?: ( GPUTextureView | undefined )[];

    /** 深度・ステンシルアタッチメント */
    depth_stencil?: GPUTextureView;

}

} // namespace WebGPURenderPass


export default WebGPURenderPass;
