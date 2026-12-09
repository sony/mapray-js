/**
 * 雲の描画パイプラインのディスクリプタ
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

import vs_code from "./shader/cloud.vert";
import fs_code from "./shader/cloud.frag";
import ldr_output_glsl from "./shader/LdrOutputGlsl";

import vs_wgsl from "./shader/wgsl/cloud.vert.wgsl";
import fs_wgsl from "./shader/wgsl/cloud.frag.wgsl";


namespace CloudPipeline {


/** 描画ごとの uniform。雲は 1 パスに 1 描画なので、パス共有のブロックを別に持たない */
export const DRAW_UNIFORMS = new UniformBufferFormat( [
    new UniformFormat( "u_gocs_to_clip",     UniformBufferFormat.UniformType.MAT4 ),
    new UniformFormat( "u_intensity",        UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_margin",           UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_cloud_frame",      UniformBufferFormat.UniformType.FLOAT ),
] );


/** uniform のバインディング。描画ごとの `u_draw` だけが動的オフセット */
export const DRAW_BINDINGS = new BindGroupLayout( 0, [
    { name: "u_draw", binding: 0, format: DRAW_UNIFORMS,
      kind: BindGroupLayout.Kind.UNIFORM_BUFFER, has_dynamic_offset: true },
    SHARED_BLOCK_ENTRIES.view,
    SHARED_BLOCK_ENTRIES.ldr_output,
] );


/** 色の表のテクスチャ */
export const IMAGE_BINDINGS = new BindGroupLayout( 1, [
    ...BindGroupLayout.texturePair( "u_image", 0, { visibility: BindGroupLayout.Visibility.FRAGMENT } ),
] );


/** バインドグループレイアウトの並び */
export const LAYOUTS: readonly BindGroupLayout[] = Object.freeze( [ DRAW_BINDINGS, IMAGE_BINDINGS ] );


/** テクスチャの名前からユニット番号 */
export const TEXTURE_UNITS = RenderPipeline.textureUnits( LAYOUTS );


/**
 * 頂点属性
 *
 * ストライドとオフセットはメッシュの性質なので `Mesh.resolveOption` に実値で埋めさせる。
 */
export const VERTEX_BUFFERS: RenderPipeline.VertexBuffer[] = [ {
    attributes: [
        { name: "a_position", location: 0, format: "float32x3" },
        { name: "a_cloud",    location: 1, format: "float32x2" },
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
        label: "cloud",
        glsl: {
            vertex:            vs_code,
            fragment:          fs_code,
            fragment_includes: [ ldr_output_glsl ],
        },
        wgsl: { vertex: vs_wgsl, fragment: fs_wgsl },
        vertex_buffers:     VERTEX_BUFFERS,
        bind_group_layouts: LAYOUTS,
        render_state,
        pass,
    } );
}


} // namespace CloudPipeline


export default CloudPipeline;
