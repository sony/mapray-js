/**
 * 地表の影のキャスタ (影のマップへ深度だけを書く地表断片) の描画パイプラインのディスクリプタ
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
import ShadowCasterShader from "./shader/ShadowCasterShader";


namespace ShadowDepthFlakePipeline {


/** 描画ごとの uniform。`ShadowDepthFlakeMaterial.setFlakeParameter` が送る */
export const DRAW_UNIFORMS = new UniformBufferFormat( [
    new UniformFormat( "u_obj_to_clip", UniformBufferFormat.UniformType.MAT4 ),
] );


/** 描画の uniform のバインディング。描画ごとの `u_draw` だけで、動的オフセット */
export const DRAW_BINDINGS = new BindGroupLayout( 0, [
    { name: "u_draw", binding: 0, format: DRAW_UNIFORMS,
      kind: BindGroupLayout.Kind.UNIFORM_BUFFER, has_dynamic_offset: true },
] );


/** 頂点属性。`FlakeMesh` のレイアウト (stride 28 byte) のうち位置だけを読む */
export const VERTEX_BUFFERS: RenderPipeline.VertexBuffer[] = [ {
    byte_stride: 28,
    attributes: [
        { name: "a_position", location: 0, format: "float32x3", byte_offset: 0 },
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
        label: "shadow_depth_flake",
        // 定数は読まない
        glsl:               { ...ShadowCasterShader.GLSL, shader_constants: false },
        wgsl:               ShadowCasterShader.WGSL,
        vertex_buffers:     VERTEX_BUFFERS,
        bind_group_layouts: [ DRAW_BINDINGS ],
        render_state,
        pass,
    } );
}


} // namespace ShadowDepthFlakePipeline


export default ShadowDepthFlakePipeline;
