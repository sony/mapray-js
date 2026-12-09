/**
 * 多角形の描画パイプラインのディスクリプタ
 *
 * 多角形は 2 系統ある。`polygon` は通常の面、`polygon2` は地表へベイクする面。
 * uniform ブロックは 2 つの和で、使わない側はプログラムに現れない。
 *
 * @internal
 */

import BakeTargetVariant from "./BakeTargetVariant";
import BindGroupLayout from "./gpu/BindGroupLayout";
import RenderPass from "./gpu/RenderPass";
import RenderPipeline from "./gpu/RenderPipeline";
import EntityPipeline from "./EntityPipeline";
import RenderState from "./gpu/RenderState";
import UniformBufferFormat, { UniformFormat } from "./gpu/UniformBufferFormat";
import { SHARED_BLOCK_ENTRIES } from "./StageBlocks";
import { vec3Last } from "./AtmosphereUniforms";

import vs_code from "./shader/polygon.vert";
import fs_code from "./shader/polygon.frag";
import vs_code2 from "./shader/polygon2.vert";
import fs_code2 from "./shader/polygon2.frag";

import vs_wgsl from "./shader/wgsl/polygon.vert.wgsl";
import fs_wgsl from "./shader/wgsl/polygon.frag.wgsl";
import vs_wgsl2 from "./shader/wgsl/polygon2.vert.wgsl";
import fs_wgsl2 from "./shader/wgsl/polygon2.frag.wgsl";
import polygon2_vertex_wgsl from "./shader/wgsl/polygon2_vertex.wgsl";


namespace PolygonPipeline {


/** 描画ごとの uniform */
export const DRAW_UNIFORMS = new UniformBufferFormat( vec3Last( [
    new UniformFormat( "u_obj_to_clip",      UniformBufferFormat.UniformType.MAT4 ),
    new UniformFormat( "u_obj_to_view",      UniformBufferFormat.UniformType.MAT4 ),
    new UniformFormat( "u_color",            UniformBufferFormat.UniformType.VEC4 ),
    new UniformFormat( "u_rid",              UniformBufferFormat.UniformType.VEC4 ),
    new UniformFormat( "u_obj_to_gocs",      UniformBufferFormat.UniformType.MAT4 ),
    new UniformFormat( "u_light_dir",        UniformBufferFormat.UniformType.VEC3 ),
    new UniformFormat( "u_pixel_step",       UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_lighting",         UniformBufferFormat.UniformType.BOOL ),
    new UniformFormat( "u_clamp_mode",       UniformBufferFormat.UniformType.BOOL ),
] ) );


/** 描画ごとの uniform のバインディング。動的オフセットで 1 本のページを共有する */
export const DRAW_BINDINGS = new BindGroupLayout( 0, [
    { name: "u_draw", binding: 0, format: DRAW_UNIFORMS,
      kind: BindGroupLayout.Kind.UNIFORM_BUFFER, has_dynamic_offset: true },
    SHARED_BLOCK_ENTRIES.view,
] );


/**
 * 地表または構造物だけにベイクするとき、前後関係の判定に使う深度。
 * `texelFetch` で読むためサンプラは不要。深度がない場合は、WebGL で未バインドのユニットを読んだ場合と同じ 0 を使う。
 */
export const DEPTH_BINDINGS = new BindGroupLayout( 1, [
    { name: "u_ground_texture", binding: 0, kind: BindGroupLayout.Kind.TEXTURE,
      texture: BindGroupLayout.TextureKind.UNFILTERABLE_FLOAT_2D,
      visibility: BindGroupLayout.Visibility.FRAGMENT, fallback: BindGroupLayout.Fallback.BLACK },
    { name: "u_structure_texture", binding: 1, kind: BindGroupLayout.Kind.TEXTURE,
      texture: BindGroupLayout.TextureKind.UNFILTERABLE_FLOAT_2D,
      visibility: BindGroupLayout.Visibility.FRAGMENT, fallback: BindGroupLayout.Fallback.BLACK },
] );


/** バインドグループレイアウトの並び。深度を読まないバリアント */
const LAYOUTS: readonly BindGroupLayout[] = Object.freeze( [ DRAW_BINDINGS ] );

/** バインドグループレイアウトの並び。地表だけ・構造物だけへベイクするバリアント */
const DEPTH_LAYOUTS: readonly BindGroupLayout[] = Object.freeze( [ DRAW_BINDINGS, DEPTH_BINDINGS ] );


/** 地表だけ・構造物だけへベイクするときの深度の、テクスチャの名前からユニット番号 */
export const DEPTH_TEXTURE_UNITS = RenderPipeline.textureUnits( DEPTH_LAYOUTS );


/**
 * 頂点属性の宣言。ストライドとオフセットは `Mesh.resolveOption` で確定する。
 * メッシュに必要な属性がなければ例外を投げる。
 */
const VERTEX_BUFFERS: RenderPipeline.VertexBuffer[] = [ {
    attributes: [
        { name: "a_position", location: 0, format: "float32x3" },
        { name: "a_normal",   location: 1, format: "float32x3" },
    ],
} ];

const VERTEX_BUFFERS2: RenderPipeline.VertexBuffer[] = [ {
    attributes: [
        { name: "a_position",      location: 0, format: "float32x3" },
        { name: "a_normal",        location: 1, format: "float32x3" },
        { name: "a_uv",            location: 2, format: "float32x2" },
        { name: "a_top_or_bottom", location: 3, format: "float32" },
    ],
} ];


/**
 * {@link option} に渡すバリアント
 */
export interface Variant {

    /** ピック ID を出力するパスかどうか。 */
    rid: boolean;

    /** 地表にベイクするときのモード。ベイクしない場合は `undefined`。ベイク時は `polygon2` を使う。 */
    bake?: BakeTargetVariant.Name;

    /**
     * メッシュが押し出しの向き (`a_top_or_bottom`) を持つ
     *
     * WGSL は入力を宣言と一致させるのでバリアントで分ける。GLSL は属性が無ければ既定値 0 を読む。
     */
    prism: boolean;

}


/** バリアントのマクロ。押し出しの向きの有無は WGSL だけが読む */
function definesOf( variant: Variant ): Pick<RenderPipeline.Description, "defines" | "wgsl_defines">
{
    const defines: { [name: string]: string } = {};
    if ( variant.rid ) defines.RID = "";
    if ( variant.bake !== undefined ) defines[variant.bake] = "";
    return { defines, wgsl_defines: variant.prism ? { PRISM: "" } : {} };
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
    const bake        = variant.bake !== undefined;
    const reads_depth = variant.bake !== undefined && !BakeTargetVariant.readsCombinedDepth( variant.bake );
    return EntityPipeline.describe( {
        label: "polygon",
        glsl: { vertex: bake ? vs_code2 : vs_code, fragment: bake ? fs_code2 : fs_code },
        wgsl: {
            vertex:          bake ? vs_wgsl2 : vs_wgsl,
            fragment:        bake ? fs_wgsl2 : fs_wgsl,
            vertex_origin:   bake ? "polygon2.vert.wgsl" : "polygon.vert.wgsl",
            fragment_origin: bake ? "polygon2.frag.wgsl" : "polygon.frag.wgsl",
        },
        ...definesOf( variant ),
        includes:           { "polygon2_vertex.wgsl": polygon2_vertex_wgsl },
        vertex_buffers:     bake ? VERTEX_BUFFERS2 : VERTEX_BUFFERS,
        bind_group_layouts: reads_depth ? DEPTH_LAYOUTS : LAYOUTS,
        render_state,
        pass,
    } );
}


} // namespace PolygonPipeline


export default PolygonPipeline;
