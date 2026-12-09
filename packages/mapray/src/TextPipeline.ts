/**
 * 文字の描画パイプラインのディスクリプタ
 *
 * WebGL2 と WebGPU の両方がここから `RenderPipeline` を作る。
 *
 * @internal
 */

import BindGroupLayout from "./gpu/BindGroupLayout";
import EntityPipeline from "./EntityPipeline";
import RenderPass from "./gpu/RenderPass";
import RenderPipeline from "./gpu/RenderPipeline";
import RenderState from "./gpu/RenderState";
import UniformBufferFormat, { UniformFormat } from "./gpu/UniformBufferFormat";
import { SHARED_BLOCK_ENTRIES } from "./StageBlocks";

import vs_code from "./shader/text.vert";
import fs_code from "./shader/text.frag";
import rid_fs_code from "./shader/rid.frag";

import vs_wgsl from "./shader/wgsl/text.vert.wgsl";
import fs_wgsl from "./shader/wgsl/text.frag.wgsl";
import rid_fs_wgsl from "./shader/wgsl/rid.frag.wgsl";


namespace TextPipeline {


/** 描画ごとの uniform。文字・SimpleText・ピンが同じものを使う */
export const DRAW_UNIFORMS = new UniformBufferFormat( [
    new UniformFormat( "u_obj_to_clip",      UniformBufferFormat.UniformType.MAT4 ),
    new UniformFormat( "u_rid",              UniformBufferFormat.UniformType.VEC4 ),
    new UniformFormat( "u_sparam",           UniformBufferFormat.UniformType.VEC2 ),
    new UniformFormat( "u_trans_factor",     UniformBufferFormat.UniformType.FLOAT ),
] );


/** 描画ごとの uniform のバインディング。動的オフセットで 1 本のページを共有する */
export const DRAW_BINDINGS = new BindGroupLayout( 0, [
    { name: "u_draw", binding: 0, format: DRAW_UNIFORMS,
      kind: BindGroupLayout.Kind.UNIFORM_BUFFER, has_dynamic_offset: true },
    SHARED_BLOCK_ENTRIES.view,
] );


/** 画像のバインディング。文字・SimpleText・ピン・画像アイコンが共有する。GLSL の `sampler2D` 1 つが WGSL の texture + sampler に割れる */
export const IMAGE_BINDINGS = new BindGroupLayout( 1, [
    ...BindGroupLayout.texturePair( "u_image", 0, { visibility: BindGroupLayout.Visibility.FRAGMENT } ),
] );


/** バインドグループレイアウトの並び */
export const LAYOUTS: readonly BindGroupLayout[] = Object.freeze( [ DRAW_BINDINGS, IMAGE_BINDINGS ] );


/** RID のバインドグループレイアウトの並び */
export const RID_LAYOUTS: readonly BindGroupLayout[] = Object.freeze( [ DRAW_BINDINGS ] );


/** テクスチャの名前からユニット番号。テクスチャを読むのは {@link LAYOUTS} のバリアントだけ */
export const TEXTURE_UNITS = RenderPipeline.textureUnits( LAYOUTS );


/** 文字・SimpleText・ピンが RID のバリアントで描くフラグメントシェーダ */
export const RID_FRAGMENT: EntityPipeline.RidFragment = Object.freeze( {
    glsl:               rid_fs_code,
    wgsl:               rid_fs_wgsl,
    wgsl_origin:        "rid.frag.wgsl",
    bind_group_layouts: RID_LAYOUTS,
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
        label: "text",
        glsl: { vertex: vs_code, fragment: fs_code },
        wgsl: { vertex: vs_wgsl, fragment: fs_wgsl },
        vertex_buffers:     VERTEX_BUFFERS,
        bind_group_layouts: LAYOUTS,
        render_state,
        pass,
    }, variant.rid, RID_FRAGMENT );
}


} // namespace TextPipeline


export default TextPipeline;
