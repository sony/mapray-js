/**
 * 自動露出の縮小チェーンの 1 ステップ。対数輝度の平均を取る描画パイプラインのディスクリプタ
 *
 * uniform の並びは `PostProcessPipeline` が送っている順と同じ。
 *
 * @internal
 */

import BindGroupLayout from "./gpu/BindGroupLayout";
import RenderPass from "./gpu/RenderPass";
import RenderPipeline from "./gpu/RenderPipeline";
import RenderState from "./gpu/RenderState";
import UniformBufferFormat, { UniformFormat } from "./gpu/UniformBufferFormat";
import PostProcessQuad from "./PostProcessQuad";

import post_vs_code from "./shader/atmosphere_lut.vert";
import fs_code from "./shader/ae_downsample.frag";
import post_vs_wgsl from "./shader/wgsl/atmosphere_lut.vert.wgsl";
import fs_wgsl from "./shader/wgsl/ae_downsample.frag.wgsl";


namespace AeDownsamplePipeline {


/** 描画ごとの uniform */
export const DRAW_UNIFORMS = new UniformBufferFormat( [
    new UniformFormat( "u_source_texel", UniformBufferFormat.UniformType.VEC2 ),
    new UniformFormat( "u_dest_texel",   UniformBufferFormat.UniformType.VEC2 ),
    new UniformFormat( "u_first",        UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_meter_scale",  UniformBufferFormat.UniformType.FLOAT ),
] );


/** 描画ごとの uniform のバインディング。動的オフセットで 1 本のページを共有する */
export const DRAW_BINDINGS = new BindGroupLayout( 0, [
    { name: "u_post", binding: 0, format: DRAW_UNIFORMS,
      kind: BindGroupLayout.Kind.UNIFORM_BUFFER, has_dynamic_offset: true },
] );


/**
 * 読むテクスチャのバインディング
 *
 * WGSL の変数名は `<名前>` と `<名前>_sampler`。
 */
export const TEXTURE_BINDINGS = new BindGroupLayout( 1, [
    ...BindGroupLayout.texturePair( "u_source", 0, PostProcessQuad.FRAGMENT ),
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
    return PostProcessQuad.option( "ae_downsample", pass, render_state, {
        draw:     DRAW_BINDINGS,
        textures: TEXTURE_BINDINGS,
        vertex:   { glsl: post_vs_code, wgsl: post_vs_wgsl },
        fragment: { glsl: fs_code, wgsl: fs_wgsl },
    } );
}


} // namespace AeDownsamplePipeline


export default AeDownsamplePipeline;
