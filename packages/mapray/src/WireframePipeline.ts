/**
 * 地表ワイヤーフレームの描画パイプラインのディスクリプタ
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
import { vec3Last } from "./AtmosphereUniforms";

import wireframe_vs_code from "./shader/wireframe.vert";
import wireframe_fs_code from "./shader/wireframe.frag";

import wireframe_vs_wgsl from "./shader/wgsl/wireframe.vert.wgsl";
import wireframe_fs_wgsl from "./shader/wgsl/wireframe.frag.wgsl";


namespace WireframePipeline {


/** 描画ごとの uniform */
export const DRAW_UNIFORMS = new UniformBufferFormat( vec3Last( [
    new UniformFormat( "u_obj_to_clip", UniformBufferFormat.UniformType.MAT4 ),
    new UniformFormat( "u_color",       UniformBufferFormat.UniformType.VEC3 ),
    new UniformFormat( "u_inner_grid_visibility", UniformBufferFormat.UniformType.BOOL ),
] ) );


/** 描画の uniform のバインディング。描画ごとの `u_draw` だけが動的オフセットで、`u_view` はパスに 1 つ */
export const DRAW_BINDINGS = new BindGroupLayout( 0, [
    { name: "u_draw", binding: 0, format: DRAW_UNIFORMS,
      kind: BindGroupLayout.Kind.UNIFORM_BUFFER, has_dynamic_offset: true },
    SHARED_BLOCK_ENTRIES.view,
] );


/** 頂点属性。`FlakeMesh` のレイアウト (stride 28 byte) のうち位置と uv を読む */
export const VERTEX_BUFFERS: RenderPipeline.VertexBuffer[] = [ {
    byte_stride: 28,
    attributes: [
        { name: "a_position", location: 0, format: "float32x3", byte_offset: 0 },
        { name: "a_uv",       location: 1, format: "float32x2", byte_offset: 12 },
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
        label: "wireframe",
        glsl: {
            vertex:   wireframe_vs_code,
            fragment: wireframe_fs_code,
            // 両方のファイルが自前の `#version` を持つ。定数は読まない
            vertex_version:   null,
            fragment_version: null,
            shader_constants: false,
        },
        wgsl: { vertex: wireframe_vs_wgsl, fragment: wireframe_fs_wgsl },
        vertex_buffers:     VERTEX_BUFFERS,
        bind_group_layouts: [ DRAW_BINDINGS ],
        render_state,
        draw_mode:          RenderPipeline.DrawMode.LINES,
        pass,
    } );
}


} // namespace WireframePipeline


export default WireframePipeline;
