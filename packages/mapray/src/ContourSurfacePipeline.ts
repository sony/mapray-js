/**
 * 等高線の描画パイプラインのディスクリプタ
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
import { SHARED_BLOCK_ENTRIES } from "./StageBlocks";

import vs_code from "./shader/contour_surface.vert";
import fs_code from "./shader/contour_surface.frag";

import vs_wgsl from "./shader/wgsl/contour_surface.vert.wgsl";
import fs_wgsl from "./shader/wgsl/contour_surface.frag.wgsl";


namespace ContourSurfacePipeline {


/** 描画ごとの uniform。並びは `ContourSurfaceMaterial.setFlakeParameter` が送る順と同じ */
export const DRAW_UNIFORMS = new UniformBufferFormat( [
    new UniformFormat( "u_obj_to_clip", UniformBufferFormat.UniformType.MAT4 ),
    new UniformFormat( "u_color", UniformBufferFormat.UniformType.VEC4 ),
    new UniformFormat( "u_opacity", UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_interval", UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_width", UniformBufferFormat.UniformType.FLOAT ),
] );


/** 描画の uniform のバインディング。描画ごとの `u_draw` だけが動的オフセットで、`u_view` はパスに 1 つ */
export const DRAW_BINDINGS = new BindGroupLayout( 0, [
    { name: "u_draw", binding: 0, format: DRAW_UNIFORMS,
      kind: BindGroupLayout.Kind.UNIFORM_BUFFER, has_dynamic_offset: true },
    SHARED_BLOCK_ENTRIES.view,
] );


/** 頂点属性 */
export const VERTEX_BUFFERS: RenderPipeline.VertexBuffer[] = [ {
    byte_stride: 28,
    attributes: [
        { name: "a_position", location: 0, format: "float32x3", byte_offset: 0 },
        { name: "a_height",   location: 1, format: "float32",   byte_offset: 20 },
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
        label: "contour_surface",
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
        pass,
    } );
}


} // namespace ContourSurfacePipeline


export default ContourSurfacePipeline;
