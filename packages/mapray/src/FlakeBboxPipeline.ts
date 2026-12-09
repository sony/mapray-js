/**
 * 地表断片の BBOX の描画パイプラインのディスクリプタ
 *
 * `GlobeDebugPlugin` の境界箱のマテリアルが使う。
 *
 * @internal
 */

import BindGroupLayout from "./gpu/BindGroupLayout";
import RenderPass from "./gpu/RenderPass";
import RenderPipeline from "./gpu/RenderPipeline";
import RenderState from "./gpu/RenderState";
import UniformBufferFormat, { UniformFormat } from "./gpu/UniformBufferFormat";
import { SHARED_BLOCK_ENTRIES } from "./StageBlocks";

import vs_code from "./shader/flake_bbox.vert";
import fs_code from "./shader/flake_bbox.frag";

import vs_wgsl from "./shader/wgsl/flake_bbox.vert.wgsl";
import fs_wgsl from "./shader/wgsl/flake_bbox.frag.wgsl";


namespace FlakeBboxPipeline {


/** 描画ごとの uniform。並びは `FlakeBboxMaterial.setFlakeParameter` が送る順と同じ */
export const DRAW_UNIFORMS = new UniformBufferFormat( [
    new UniformFormat( "u_obj_to_clip", UniformBufferFormat.UniformType.MAT4 ),
] );


/** 描画の uniform のバインディング。描画ごとの `u_draw` だけが動的オフセットで、`u_view` はパスに 1 つ */
export const DRAW_BINDINGS = new BindGroupLayout( 0, [
    { name: "u_draw", binding: 0, format: DRAW_UNIFORMS,
      kind: BindGroupLayout.Kind.UNIFORM_BUFFER, has_dynamic_offset: true },
    SHARED_BLOCK_ENTRIES.view,
] );


/**
 * 頂点属性
 *
 * ストライドとオフセットはメッシュの性質なので `Mesh.resolveOption` に実値で埋めさせる。
 */
export const VERTEX_BUFFERS: RenderPipeline.VertexBuffer[] = [ {
    attributes: [ { name: "a_position", location: 0, format: "float32x3" } ],
} ];


/**
 * パイプラインの生成オプションを作る
 *
 * @param pass         - 描画先
 * @param render_state - レンダーステート
 */
export function option( pass:         RenderPass,
                        render_state: RenderState ): RenderPipeline.Option
{
    return RenderPipeline.describe( {
        label: "flake_bbox",
        glsl: {
            vertex:   vs_code,
            fragment: fs_code,
            // 両方のファイルが自前の `#version` を持つ。定数は読まない
            vertex_version:   null,
            fragment_version: null,
            shader_constants: false,
        },
        wgsl: { vertex: vs_wgsl, fragment: fs_wgsl },
        vertex_buffers:     VERTEX_BUFFERS,
        bind_group_layouts: [ DRAW_BINDINGS ],
        render_state,
        draw_mode:          RenderPipeline.DrawMode.LINES,
        pass,
    } );
}


} // namespace FlakeBboxPipeline


export default FlakeBboxPipeline;
