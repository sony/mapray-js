/**
 * フラットシェーディングの描画パイプラインのディスクリプタ
 *
 * WebGL2 と WebGPU の両方がここから {@link RenderPipeline} を作る。
 *
 * @internal
 */

import type { Matrix, Vector4 } from "./GeoMath";
import BindGroupLayout from "./gpu/BindGroupLayout";
import RenderPass from "./gpu/RenderPass";
import RenderPipeline from "./gpu/RenderPipeline";
import RenderState from "./gpu/RenderState";
import UniformBufferFormat, { UniformFormat } from "./gpu/UniformBufferFormat";
import { SHARED_BLOCK_ENTRIES } from "./StageBlocks";

import flat_color_vs_code from "./shader/flat_color.vert";
import flat_color_scene_fs_code from "./shader/flat_color_scene.frag";

import flat_color_vs_wgsl from "./shader/wgsl/flat_color.vert.wgsl";
import flat_color_scene_fs_wgsl from "./shader/wgsl/flat_color_scene.frag.wgsl";


namespace FlatColorPipeline {


/** 描画ごとの uniform。並びは `FlatColorMaterial.setParameters` と同じ */
export const DRAW_UNIFORMS = new UniformBufferFormat( [
    new UniformFormat( "u_obj_to_view",  UniformBufferFormat.UniformType.MAT4 ),
    new UniformFormat( "u_color",        UniformBufferFormat.UniformType.VEC4 ),
    new UniformFormat( "u_opacity",      UniformBufferFormat.UniformType.FLOAT ),
] );


/** 描画ごとの uniform のバインディング。動的オフセットで 1 本のページを共有する */
export const DRAW_BINDINGS = new BindGroupLayout( 0, [
    { name: "u_draw", binding: 0, format: DRAW_UNIFORMS,
      kind: BindGroupLayout.Kind.UNIFORM_BUFFER, has_dynamic_offset: true },
    SHARED_BLOCK_ENTRIES.view,
] );


/**
 * 頂点属性。位置だけを読む
 *
 * ストライドとオフセットは `Mesh.resolveOption` に実値で埋めさせる。水面のメッシュは法線と UV も持つ。
 */
export const VERTEX_BUFFERS: RenderPipeline.VertexBuffer[] = [ {
    attributes: [
        { name: "a_position", location: 0, format: "float32x3" },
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
        label: "flat_color",
        glsl: {
            vertex:           flat_color_vs_code,
            fragment:         flat_color_scene_fs_code,
        },
        wgsl: {
            vertex:          flat_color_vs_wgsl,
            fragment:        flat_color_scene_fs_wgsl,
            fragment_origin: "flat_color_scene.frag.wgsl",
        },
        vertex_buffers:     VERTEX_BUFFERS,
        bind_group_layouts: [ DRAW_BINDINGS ],
        render_state,
        pass,
    } );
}


} // namespace FlatColorPipeline


export default FlatColorPipeline;
