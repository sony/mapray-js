/**
 * ベクトルタイル symbol レイヤーの描画パイプラインのディスクリプタ
 *
 * WebGL2 と WebGPU の両方がここから `RenderPipeline` を作る。
 *
 * @internal
 */

import BindGroupLayout from "../gpu/BindGroupLayout";
import RenderPass from "../gpu/RenderPass";
import RenderPipeline from "../gpu/RenderPipeline";
import EntityPipeline from "../EntityPipeline";
import RenderState from "../gpu/RenderState";
import UniformBufferFormat, { UniformFormat } from "../gpu/UniformBufferFormat";
import { SHARED_BLOCK_ENTRIES } from "../StageBlocks";
import { DIST_FACTOR, DIST_LOWER } from "./sdfield";

import vs_code from "../shader/vectile/symbol.vert";
import color_fs_code from "../shader/vectile/symbol_color.frag";
import color_rid_fs_code from "../shader/vectile/symbol_color_rid.frag";
import sdfield_fs_code from "../shader/vectile/symbol_sdfield.frag";
import sdfield_rid_fs_code from "../shader/vectile/symbol_sdfield_rid.frag";

import vs_wgsl from "../shader/wgsl/vectile/symbol.vert.wgsl";
import color_fs_wgsl from "../shader/wgsl/vectile/symbol_color.frag.wgsl";
import color_rid_fs_wgsl from "../shader/wgsl/vectile/symbol_color_rid.frag.wgsl";
import sdfield_fs_wgsl from "../shader/wgsl/vectile/symbol_sdfield.frag.wgsl";
import sdfield_rid_fs_wgsl from "../shader/wgsl/vectile/symbol_sdfield_rid.frag.wgsl";
import symbol_vertex_wgsl from "../shader/wgsl/vectile/symbol_vertex.wgsl";
import symbol_sdfield_coverage_wgsl from "../shader/wgsl/vectile/symbol_sdfield_coverage.wgsl";


namespace SymbolPipeline {


/** 描画ごとの uniform */
export const DRAW_UNIFORMS = new UniformBufferFormat( [
    new UniformFormat( "u_obj_to_view",      UniformBufferFormat.UniformType.MAT4 ),
    new UniformFormat( "u_position",         UniformBufferFormat.UniformType.VEC3 ),
    new UniformFormat( "u_sparam",           UniformBufferFormat.UniformType.VEC3 ),
    new UniformFormat( "u_img_psize",        UniformBufferFormat.UniformType.VEC2 ),
    new UniformFormat( "u_color",            UniformBufferFormat.UniformType.VEC4 ),
    new UniformFormat( "u_halo_color",       UniformBufferFormat.UniformType.VEC4 ),
    new UniformFormat( "u_rid",              UniformBufferFormat.UniformType.VEC4 ),
    new UniformFormat( "u_opacity",          UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_halo_width",       UniformBufferFormat.UniformType.FLOAT ),
] );


/** 描画ごとの uniform のバインディング。動的オフセットで 1 本のページを共有する */
export const DRAW_BINDINGS = new BindGroupLayout( 0, [
    { name: "u_draw", binding: 0, format: DRAW_UNIFORMS,
      kind: BindGroupLayout.Kind.UNIFORM_BUFFER, has_dynamic_offset: true },
    SHARED_BLOCK_ENTRIES.view,
] );


/** シンボル画像のバインディング。GLSL の `sampler2D` 1 つが WGSL の texture + sampler に割れる */
export const IMAGE_BINDINGS = new BindGroupLayout( 1, [
    ...BindGroupLayout.texturePair( "u_image", 0, { visibility: BindGroupLayout.Visibility.FRAGMENT } ),
] );


/** バインドグループレイアウトの並び */
export const LAYOUTS: readonly BindGroupLayout[] = Object.freeze( [ DRAW_BINDINGS, IMAGE_BINDINGS ] );


/** テクスチャの名前からユニット番号 */
export const TEXTURE_UNITS = RenderPipeline.textureUnits( LAYOUTS );


/** 頂点属性。ストライドとオフセットは `Mesh.resolveOption` に実値で埋めさせる */
export const VERTEX_BUFFERS: RenderPipeline.VertexBuffer[] = [ {
    attributes: [
        { name: "a_offset",   location: 0, format: "float32x3" },
        { name: "a_texcoord", location: 1, format: "float32x2" },
    ],
} ];


/**
 * {@link option} に渡すバリアント
 */
export interface Variant {

    /** シンボルの種類 */
    stype: "sdf" | "color";

    /** ピック ID を出力するパスかどうか。 */
    rid: boolean;

}


/**
 * シェーダの定数のマクロ
 *
 * GLSL は `float` の式、WGSL は値を直に置く。
 */
const DEFINES: Pick<RenderPipeline.Description, "defines" | "wgsl_defines"> = Object.freeze( {
    defines:      { _DIST_FACTOR_: `(float(${DIST_FACTOR}))`, _DIST_LOWER_: `(float(${DIST_LOWER}))` },
    wgsl_defines: { _DIST_FACTOR_: String( DIST_FACTOR ),     _DIST_LOWER_: String( DIST_LOWER ) },
} );


/** シンボルの種類ごとのフラグメントシェーダ。RID のバリアントも画像を読んで抜くかを決めるので、レイアウトは同じ */
const FRAGMENTS: { [stype in Variant["stype"]]: { glsl: string, wgsl: string, wgsl_origin: string, rid: EntityPipeline.RidFragment } } = Object.freeze( {
    sdf: {
        glsl: sdfield_fs_code, wgsl: sdfield_fs_wgsl, wgsl_origin: "symbol_sdfield.frag.wgsl",
        rid:  { glsl: sdfield_rid_fs_code, wgsl: sdfield_rid_fs_wgsl, wgsl_origin: "symbol_sdfield_rid.frag.wgsl" },
    },
    color: {
        glsl: color_fs_code, wgsl: color_fs_wgsl, wgsl_origin: "symbol_color.frag.wgsl",
        rid:  { glsl: color_rid_fs_code, wgsl: color_rid_fs_wgsl, wgsl_origin: "symbol_color_rid.frag.wgsl" },
    },
} );


/** 共通の表 (`shader/wgsl/common`) に無い WGSL の `#include` の対応表 */
const WGSL_INCLUDES = {
    "vectile/symbol_vertex.wgsl":           symbol_vertex_wgsl,
    "vectile/symbol_sdfield_coverage.wgsl": symbol_sdfield_coverage_wgsl,
};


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
    const fragment = FRAGMENTS[variant.stype];
    return EntityPipeline.describe( {
        label: "vectile_symbol",
        glsl: { vertex: vs_code, fragment: fragment.glsl },
        wgsl: {
            vertex:          vs_wgsl,
            fragment:        fragment.wgsl,
            vertex_origin:   "symbol.vert.wgsl",
            fragment_origin: fragment.wgsl_origin,
        },
        ...DEFINES,
        includes:           WGSL_INCLUDES,
        vertex_buffers:     VERTEX_BUFFERS,
        bind_group_layouts: LAYOUTS,
        render_state,
        pass,
    }, variant.rid, fragment.rid );
}


} // namespace SymbolPipeline


export default SymbolPipeline;
