/**
 * 星座の描画パイプラインのディスクリプタ
 *
 * WebGL2 と WebGPU の両方がここから `RenderPipeline` を作る。
 *
 * @internal
 */

import BindGroupLayout from "./gpu/BindGroupLayout";
import RenderPass from "./gpu/RenderPass";
import RenderPipeline from "./gpu/RenderPipeline";
import RenderState from "./gpu/RenderState";
import UniformBufferFormat, { UniformFormat } from "./gpu/UniformBufferFormat";

import vs_code from "./shader/constellation.vert";
import fs_code from "./shader/constellation.frag";

import vs_wgsl from "./shader/wgsl/constellation.vert.wgsl";
import fs_wgsl from "./shader/wgsl/constellation.frag.wgsl";


namespace ConstellationPipeline {


/** 描画ごとの uniform。並びは `ConstellationMaterial.setParameter` が送る順と同じ */
export const DRAW_UNIFORMS = new UniformBufferFormat( [
    new UniformFormat( "u_longitude_matrix", UniformBufferFormat.UniformType.MAT4 ),
    new UniformFormat( "u_line_color",       UniformBufferFormat.UniformType.VEC3 ),
] );


/** uniform のバインディング */
export const DRAW_BINDINGS = new BindGroupLayout( 0, [
    { name: "u_draw", binding: 0, format: DRAW_UNIFORMS,
      kind: BindGroupLayout.Kind.UNIFORM_BUFFER, has_dynamic_offset: true },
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
        label: "constellation",
        glsl: {
            vertex:           vs_code,
            fragment:         fs_code,
        },
        wgsl: { vertex: vs_wgsl, fragment: fs_wgsl },
        vertex_buffers:     VERTEX_BUFFERS,
        bind_group_layouts: [ DRAW_BINDINGS ],
        render_state,
        draw_mode:          RenderPipeline.DrawMode.LINES,
        pass,
    } );
}


} // namespace ConstellationPipeline


export default ConstellationPipeline;
