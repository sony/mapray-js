/**
 * ピンの描画パイプラインのディスクリプタ
 *
 * WebGL2 と WebGPU の両方がここから `RenderPipeline` を作る。
 *
 * @internal
 */

import RenderPass from "./gpu/RenderPass";
import RenderPipeline from "./gpu/RenderPipeline";
import EntityPipeline from "./EntityPipeline";
import RenderState from "./gpu/RenderState";
import TextPipeline from "./TextPipeline";

import vs_code from "./shader/pin.vert";
import fs_code from "./shader/pin.frag";

import vs_wgsl from "./shader/wgsl/pin.vert.wgsl";
import fs_wgsl from "./shader/wgsl/pin.frag.wgsl";
import pin_vertex_wgsl from "./shader/wgsl/pin_vertex.wgsl";


namespace PinPipeline {


/**
 * 頂点属性
 *
 * ストライドとオフセットはメッシュの性質なので `Mesh.resolveOption` に実値で埋めさせる。
 */
export const VERTEX_BUFFERS: RenderPipeline.VertexBuffer[] = [ {
    attributes: [
        { name: "a_position",     location: 0, format: "float32x3" },
        { name: "a_offset",       location: 1, format: "float32x2" },
        { name: "a_texcoord",     location: 2, format: "float32x2" },
        { name: "a_maskcoord",    location: 3, format: "float32x2" },
        { name: "a_edge_dist",    location: 4, format: "float32" },
        { name: "a_fg_color",     location: 5, format: "float32x3" },
        { name: "a_bg_color",     location: 6, format: "float32x3" },
        { name: "a_border_color", location: 7, format: "float32x3" },
    ],
} ];


/**
 * {@link option} に渡すバリアント
 */
export interface Variant {

    /** ピック ID を出力するパスかどうか。 */
    rid: boolean;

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
                        variant:      Variant ): RenderPipeline.Option
{
    return EntityPipeline.describe( {
        label: "pin",
        glsl: { vertex: vs_code, fragment: fs_code },
        wgsl: { vertex: vs_wgsl, fragment: fs_wgsl },
        includes:           { "pin_vertex.wgsl": pin_vertex_wgsl },
        vertex_buffers:     VERTEX_BUFFERS,
        bind_group_layouts: TextPipeline.LAYOUTS,
        render_state,
        pass,
    }, variant.rid, TextPipeline.RID_FRAGMENT );
}


} // namespace PinPipeline


export default PinPipeline;
