/**
 * 画像アイコンの描画パイプラインのディスクリプタ
 *
 * WebGL2 と WebGPU の両方がここから `RenderPipeline` を作る。
 *
 * @internal
 */

import BindGroupLayout from "./gpu/BindGroupLayout";
import RenderPass from "./gpu/RenderPass";
import RenderPipeline from "./gpu/RenderPipeline";
import EntityPipeline from "./EntityPipeline";
import TextPipeline from "./TextPipeline";
import RenderState from "./gpu/RenderState";
import UniformBufferFormat, { UniformFormat } from "./gpu/UniformBufferFormat";
import { SHARED_BLOCK_ENTRIES } from "./StageBlocks";
import { vec3Last } from "./AtmosphereUniforms";

import vs_code from "./shader/image_icon.vert";
import fs_code from "./shader/image_icon.frag";
import rid_fs_code from "./shader/image_icon_rid.frag";

import vs_wgsl from "./shader/wgsl/image_icon.vert.wgsl";
import fs_wgsl from "./shader/wgsl/image_icon.frag.wgsl";
import rid_fs_wgsl from "./shader/wgsl/image_icon_rid.frag.wgsl";
import image_icon_vertex_wgsl from "./shader/wgsl/image_icon_vertex.wgsl";


namespace ImageIconPipeline {


/** 描画ごとの uniform */
export const DRAW_UNIFORMS = new UniformBufferFormat( vec3Last( [
    new UniformFormat( "u_obj_to_clip",          UniformBufferFormat.UniformType.MAT4 ),
    new UniformFormat( "u_mask_color",           UniformBufferFormat.UniformType.VEC3 ),
    new UniformFormat( "u_alpha_clip_threshold", UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_rid",                  UniformBufferFormat.UniformType.VEC4 ),
    new UniformFormat( "u_sparam",               UniformBufferFormat.UniformType.VEC2 ),
    new UniformFormat( "u_trans_factor",         UniformBufferFormat.UniformType.FLOAT ),
] ) );


/** 描画ごとの uniform のバインディング。動的オフセットで 1 本のページを共有する */
export const DRAW_BINDINGS = new BindGroupLayout( 0, [
    { name: "u_draw", binding: 0, format: DRAW_UNIFORMS,
      kind: BindGroupLayout.Kind.UNIFORM_BUFFER, has_dynamic_offset: true },
    SHARED_BLOCK_ENTRIES.view,
] );


/** バインドグループレイアウトの並び。画像のバインディングは文字と同じ */
export const LAYOUTS: readonly BindGroupLayout[] = Object.freeze( [ DRAW_BINDINGS, TextPipeline.IMAGE_BINDINGS ] );


/** RID のバリアントのフラグメントシェーダ。RID も画像の α とマスク色で抜くので、画像を読む */
const RID_FRAGMENT: EntityPipeline.RidFragment = Object.freeze( {
    glsl:        rid_fs_code,
    wgsl:        rid_fs_wgsl,
    wgsl_origin: "image_icon_rid.frag.wgsl",
} );


/**
 * 頂点属性
 *
 * ストライドとオフセットはメッシュの性質なので `Mesh.resolveOption` に実値で埋めさせる。
 */
export const VERTEX_BUFFERS: RenderPipeline.VertexBuffer[] = [ {
    attributes: [
        { name: "a_position", location: 0, format: "float32x3" },
        { name: "a_offset",   location: 1, format: "float32x2" },
        { name: "a_texcoord", location: 2, format: "float32x2" },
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
        label: "image_icon",
        glsl: { vertex: vs_code, fragment: fs_code },
        wgsl: { vertex: vs_wgsl, fragment: fs_wgsl },
        includes:           { "image_icon_vertex.wgsl": image_icon_vertex_wgsl },
        vertex_buffers:     VERTEX_BUFFERS,
        bind_group_layouts: LAYOUTS,
        render_state,
        pass,
    }, variant.rid, RID_FRAGMENT );
}


} // namespace ImageIconPipeline


export default ImageIconPipeline;
