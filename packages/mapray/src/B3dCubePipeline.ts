/**
 * B3D の立方体空間の表示 (デバッグ) の描画パイプラインのディスクリプタ
 *
 * `B3dCubeMaterial` が使う。
 *
 * @internal
 */
import BindGroupLayout from "./gpu/BindGroupLayout";
import RenderPass from "./gpu/RenderPass";
import RenderPipeline from "./gpu/RenderPipeline";
import RenderState from "./gpu/RenderState";
import UniformBufferFormat, { UniformFormat } from "./gpu/UniformBufferFormat";
import { SHARED_BLOCK_ENTRIES } from "./StageBlocks";
import vs_code from "./shader/b3d_cube.vert";
import fs_code from "./shader/b3d_cube.frag";
import vs_wgsl from "./shader/wgsl/b3d_cube.vert.wgsl";
import fs_wgsl from "./shader/wgsl/b3d_cube.frag.wgsl";


namespace B3dCubePipeline {


/** 描画ごとの uniform。vec3 は末尾に置く (直後にスカラーを詰める並びは ANGLE (Metal) で描画ごとの書き込みが重い) */
export const DRAW_UNIFORMS = new UniformBufferFormat( [
    new UniformFormat( "u_obj_to_clip",      UniformBufferFormat.UniformType.MAT4 ),
    new UniformFormat( "u_color",            UniformBufferFormat.UniformType.VEC3 ),
] );


/** 描画の uniform のバインディング */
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
        label: "b3d_cube",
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


} // namespace B3dCubePipeline


export default B3dCubePipeline;
