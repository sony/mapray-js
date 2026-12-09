/**
 * 恒星の描画パイプラインのディスクリプタ
 *
 * WebGL2 と WebGPU の両方がここから `RenderPipeline` を作る。
 *
 * @internal
 */

import { SHARED_BLOCK_ENTRIES } from "./StageBlocks";
import BindGroupLayout from "./gpu/BindGroupLayout";
import RenderPass from "./gpu/RenderPass";
import RenderPipeline from "./gpu/RenderPipeline";
import RenderState from "./gpu/RenderState";
import UniformBufferFormat, { UniformFormat } from "./gpu/UniformBufferFormat";

import vs_code from "./shader/star.vert";
import fs_code from "./shader/star.frag";
import ldr_output_glsl from "./shader/LdrOutputGlsl";

import vs_wgsl from "./shader/wgsl/star.vert.wgsl";
import fs_wgsl from "./shader/wgsl/star.frag.wgsl";


namespace StarPipeline {


/** 描画ごとの uniform。並びは `StarMaterial.setParameter` が送る順と同じ */
export const DRAW_UNIFORMS = new UniformBufferFormat( [
    new UniformFormat( "u_gocs_to_clip",     UniformBufferFormat.UniformType.MAT4 ),
    new UniformFormat( "u_longitude_matrix", UniformBufferFormat.UniformType.MAT4 ),
    new UniformFormat( "u_scale",            UniformBufferFormat.UniformType.FLOAT ),
] );


/** uniform のバインディング。描画ごとの `u_draw` だけが動的オフセットで、他はパスに 1 つ */
export const DRAW_BINDINGS = new BindGroupLayout( 0, [
    { name: "u_draw", binding: 0, format: DRAW_UNIFORMS,
      kind: BindGroupLayout.Kind.UNIFORM_BUFFER, has_dynamic_offset: true },
    SHARED_BLOCK_ENTRIES.view,
    SHARED_BLOCK_ENTRIES.ldr_output,
] );


/**
 * 頂点属性
 *
 * ストライドとオフセットはメッシュの性質なので `Mesh.resolveOption` に実値で埋めさせる。
 */
export const VERTEX_BUFFERS: RenderPipeline.VertexBuffer[] = [ {
    attributes: [
        { name: "a_position", location: 0, format: "float32x3" },
        { name: "a_color",    location: 1, format: "float32x3" },
        { name: "a_rank",     location: 2, format: "float32" },
    ],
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
        label: "star",
        glsl: {
            vertex:            vs_code,
            fragment:          fs_code,
            fragment_includes: [ ldr_output_glsl ],
        },
        wgsl: { vertex: vs_wgsl, fragment: fs_wgsl },
        vertex_buffers:     VERTEX_BUFFERS,
        bind_group_layouts: [ DRAW_BINDINGS ],
        render_state,
        draw_mode:          RenderPipeline.DrawMode.POINTS,
        pass,
    } );
}


} // namespace StarPipeline


export default StarPipeline;
