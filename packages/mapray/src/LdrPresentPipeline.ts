/**
 * トーンマップ済みの LDR をキャンバスへ転送する描画パイプラインのディスクリプタ
 *
 * `PostProcessPipeline` が `ldr_present.frag` で描くパス。頂点ステージはフルスクリーンクアッド
 * (`atmosphere_lut.vert`) で、ポストプロセスのすべてのパスが共有する。
 *
 * @internal
 */

import BindGroupLayout from "./gpu/BindGroupLayout";
import RenderPass from "./gpu/RenderPass";
import RenderPipeline from "./gpu/RenderPipeline";
import RenderState from "./gpu/RenderState";
import PostProcessQuad from "./PostProcessQuad";

import post_vs_code from "./shader/atmosphere_lut.vert";
import fs_code from "./shader/ldr_present.frag";
import post_vs_wgsl from "./shader/wgsl/atmosphere_lut.vert.wgsl";
import fs_wgsl from "./shader/wgsl/ldr_present.frag.wgsl";


namespace LdrPresentPipeline {


/**
 * 読むテクスチャのバインディング
 *
 * uniform を持たないので、テクスチャがグループ 0 に来る
 * (`RenderPipeline.Option.bind_group_layouts` はインデックスがグループ番号)。
 */
export const TEXTURE_BINDINGS = new BindGroupLayout( 0, [
    ...BindGroupLayout.texturePair( "u_source_texture", 0, PostProcessQuad.FRAGMENT ),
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
    return PostProcessQuad.option( "ldr_present", pass, render_state, {
        textures: TEXTURE_BINDINGS,
        vertex:   { glsl: post_vs_code, wgsl: post_vs_wgsl },
        fragment: { glsl: fs_code, wgsl: fs_wgsl },
    } );
}


} // namespace LdrPresentPipeline


export default LdrPresentPipeline;
