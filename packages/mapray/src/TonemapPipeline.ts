/**
 * HDR を合成してトーンマップし、LDR へ出す描画パイプラインのディスクリプタ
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
import tonemap_composite_fs_code from "./shader/tonemap_composite.frag";
import tonemap_curve_glsl from "./shader/common/tonemap_curve.glsl";
import post_vs_wgsl from "./shader/wgsl/atmosphere_lut.vert.wgsl";
import fs_wgsl from "./shader/wgsl/tonemap_composite.frag.wgsl";


// 曲線は LDR 直描画と共有する tonemap_curve.glsl を #version の直後に連結して使う
const fs_code = tonemap_composite_fs_code.replace( /^#version[^\n]*\n/, version => version + tonemap_curve_glsl + "\n" );


namespace TonemapPipeline {


/** 描画ごとの uniform */
export const DRAW_UNIFORMS = new UniformBufferFormat( [
    new UniformFormat( "u_bloom_intensity",  UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_shafts_intensity", UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_exposure",         UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_tonemap_mode",     UniformBufferFormat.UniformType.INT ),
    new UniformFormat( "u_tonemap_gamma",    UniformBufferFormat.UniformType.BOOL ),
    new UniformFormat( "u_auto_exposure",    UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_ae_params",        UniformBufferFormat.UniformType.VEC3 ),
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
    ...BindGroupLayout.texturePair( "u_hdr_texture",    0, PostProcessQuad.FRAGMENT ),
    ...BindGroupLayout.texturePair( "u_bloom_texture",  2, PostProcessQuad.FRAGMENT ),
    ...BindGroupLayout.texturePair( "u_shafts_texture", 4, PostProcessQuad.FRAGMENT ),
    ...BindGroupLayout.texturePair( "u_adapted_lum",    6, PostProcessQuad.FRAGMENT ),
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
    return PostProcessQuad.option( "tonemap_composite", pass, render_state, {
        draw:     DRAW_BINDINGS,
        textures: TEXTURE_BINDINGS,
        vertex:   { glsl: post_vs_code, wgsl: post_vs_wgsl },
        fragment: { glsl: fs_code, wgsl: fs_wgsl },
    } );
}


} // namespace TonemapPipeline


export default TonemapPipeline;
