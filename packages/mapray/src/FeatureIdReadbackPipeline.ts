/**
 * feature ID を読み出せる形へリパックする描画パイプラインのディスクリプタ (WebGPU 専用)
 *
 * WebGL2 は feature ID の描画先をそのまま `readPixels( RGBA, UNSIGNED_BYTE )` で読むので使わない。
 * WebGPU の `Device.readTargetSync` はキャンバスを経由して α を失うのでリパックする。
 * 詰め方は `feature_id_readback.frag.wgsl`、復元は `PickTool.readFeatureId`。
 *
 * @internal
 */

import BindGroupLayout from "./gpu/BindGroupLayout";
import RenderPass from "./gpu/RenderPass";
import RenderPipeline from "./gpu/RenderPipeline";
import RenderState from "./gpu/RenderState";
import PostProcessQuad from "./PostProcessQuad";

import fs_code from "./shader/feature_id_readback.frag";
import vs_code from "./shader/depth.vert";
import fs_wgsl from "./shader/wgsl/feature_id_readback.frag.wgsl";
import vs_wgsl from "./shader/wgsl/depth.vert.wgsl";


namespace FeatureIdReadbackPipeline {


/** 読むテクスチャのバインディング。名前は `feature_id_readback.frag` と同じ */
export const TEXTURE_BINDINGS = new BindGroupLayout( 0, [
    ...BindGroupLayout.texturePair( "u_sampler", 0, PostProcessQuad.FRAGMENT ),
] );


/**
 * パイプラインの生成オプションを作る
 *
 * @param pass         - 描画先
 * @param render_state - レンダーステート
 */
export function option( pass:         RenderPass,
                        render_state: RenderState ): RenderPipeline.Option
{
    return PostProcessQuad.option( "feature-id-readback", pass, render_state, {
        textures: TEXTURE_BINDINGS,
        vertex:   { glsl: vs_code, wgsl: vs_wgsl },
        fragment: { glsl: fs_code, wgsl: fs_wgsl },
    } );
}


} // namespace FeatureIdReadbackPipeline


export default FeatureIdReadbackPipeline;
