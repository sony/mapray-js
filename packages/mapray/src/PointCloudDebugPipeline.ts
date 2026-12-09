/**
 * 点群のデバッグ表示 (箱・固有軸・楕円体・断面) の描画パイプラインのディスクリプタ
 *
 * WebGL2 と WebGPU の両方がここから {@link RenderPipeline} を作る。
 *
 * @internal
 */

import BindGroupLayout from "./gpu/BindGroupLayout";
import RenderPass from "./gpu/RenderPass";
import RenderPipeline from "./gpu/RenderPipeline";
import RenderState from "./gpu/RenderState";
import UniformBufferFormat, { UniformFormat } from "./gpu/UniformBufferFormat";

import wire_vs_code from "./shader/point_cloud_debug_wire.vert";
import wire_fs_code from "./shader/point_cloud_debug_wire.frag";
import face_vs_code from "./shader/point_cloud_debug_face.vert";
import face_fs_code from "./shader/point_cloud_debug_face.frag";

import wire_vs_wgsl from "./shader/wgsl/point_cloud_debug_wire.vert.wgsl";
import wire_fs_wgsl from "./shader/wgsl/point_cloud_debug_wire.frag.wgsl";
import face_vs_wgsl from "./shader/wgsl/point_cloud_debug_face.vert.wgsl";
import face_fs_wgsl from "./shader/wgsl/point_cloud_debug_face.frag.wgsl";


namespace PointCloudDebugPipeline {


/** 描画ごとの uniform。並びは `PointCloudDebugMaterial.setParameters` が送る順と同じ */
export const DRAW_UNIFORMS = new UniformBufferFormat( [
    new UniformFormat( "u_obj_to_clip", UniformBufferFormat.UniformType.MAT4 ),
    new UniformFormat( "u_color", UniformBufferFormat.UniformType.VEC4 ),
    new UniformFormat( "u_display_to_scene", UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_viewport_height", UniformBufferFormat.UniformType.FLOAT ),
] );


/** 描画ごとの uniform のバインディング。動的オフセットで 1 本のページを共有する */
export const DRAW_BINDINGS = new BindGroupLayout( 0, [
    { name: "u_draw", binding: 0, format: DRAW_UNIFORMS,
      kind: BindGroupLayout.Kind.UNIFORM_BUFFER, has_dynamic_offset: true },
] );


/**
 * 頂点属性
 *
 * ストライドとオフセットは書かない。並びはメッシュの性質なので
 * {@link Mesh.resolveOption} に実値で埋めさせる。
 */
export const VERTEX_BUFFERS: RenderPipeline.VertexBuffer[] = [ {
    attributes: [ { name: "a_position", location: 0, format: "float32x3" } ],
} ];


/**
 * {@link option} に渡すバリアント
 */
export interface Variant {

    /** 面 (楕円体・断面) を 3 ピクセルおきの点で塗る。無ければ線 (箱・固有軸) */
    face?: boolean;

}


/**
 * パイプラインの生成オプションを作る
 *
 * @param pass         - 描画先
 * @param render_state - レンダーステート
 * @param variant      - バリアント
 */
export function option( pass:         RenderPass,
                        render_state: RenderState,
                        variant:      Variant = {} ): RenderPipeline.Option
{
    const face = variant.face === true;
    return RenderPipeline.describe( {
        label: face ? "point_cloud_debug_face" : "point_cloud_debug_wire",
        glsl: {
            vertex:   face ? face_vs_code : wire_vs_code,
            fragment: face ? face_fs_code : wire_fs_code,
        },
        wgsl: {
            vertex:          face ? face_vs_wgsl : wire_vs_wgsl,
            fragment:        face ? face_fs_wgsl : wire_fs_wgsl,
            vertex_origin:   face ? "point_cloud_debug_face.vert.wgsl" : "point_cloud_debug_wire.vert.wgsl",
            fragment_origin: face ? "point_cloud_debug_face.frag.wgsl" : "point_cloud_debug_wire.frag.wgsl",
        },
        vertex_buffers:     VERTEX_BUFFERS,
        bind_group_layouts: [ DRAW_BINDINGS ],
        render_state,
        draw_mode:          face ? RenderPipeline.DrawMode.TRIANGLES : RenderPipeline.DrawMode.LINES,
        pass,
    } );
}


} // namespace PointCloudDebugPipeline


export default PointCloudDebugPipeline;
