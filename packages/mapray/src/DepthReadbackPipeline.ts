/**
 * 深度を読み出せる形へコピーする描画パイプラインのディスクリプタ
 *
 * コピー先のフォーマットがバックエンドで違う。WebGL2 は `R32F` へ float のまま書き、`readPixels( RED, FLOAT )`
 * で読む (`depth.frag`)。WebGPU は同期読み出しがキャンバス経由 (`Device.readTargetSync`) の
 * 8bit しか無いので、`RGBA8` へ 24bit 固定小数で詰める (`depth_readback.frag.wgsl`)。
 * 復元は `PickTool.readDepth`。
 *
 * @internal
 */

import BindGroupLayout from "./gpu/BindGroupLayout";
import RenderPass from "./gpu/RenderPass";
import RenderPipeline from "./gpu/RenderPipeline";
import RenderState from "./gpu/RenderState";
import PostProcessQuad from "./PostProcessQuad";

import vs_code from "./shader/depth.vert";
import fs_code from "./shader/depth.frag";
import vs_wgsl from "./shader/wgsl/depth.vert.wgsl";
import fs_wgsl from "./shader/wgsl/depth_readback.frag.wgsl";


namespace DepthReadbackPipeline {


/**
 * 読むテクスチャのバインディング
 *
 * uniform を持たないので、テクスチャがグループ 0 に来る。
 * 名前は `depth.frag` の `u_sampler` と同じ
 */
export const TEXTURE_BINDINGS = new BindGroupLayout( 0, [
    // **深度は `texture_depth_2d`。** `texture_2d<f32>` で束ねるとサンプルの種類が
    // 合わず、`aspect: "depth-only"` のビューも通らない
    ...BindGroupLayout.texturePair( "u_sampler", 0, {
        ...PostProcessQuad.FRAGMENT,
        texture: BindGroupLayout.TextureKind.DEPTH_2D,
        sampler: BindGroupLayout.SamplerKind.NON_FILTERING,
    } ),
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
    return PostProcessQuad.option( "depth-readback", pass, render_state, {
        textures: TEXTURE_BINDINGS,
        vertex:   { glsl: vs_code, wgsl: vs_wgsl },
        fragment: { glsl: fs_code, wgsl: fs_wgsl },
    } );
}


} // namespace DepthReadbackPipeline


export default DepthReadbackPipeline;
