/**
 * 太さ付き線分の描画パイプラインのディスクリプタ
 *
 * 線は 2 系統ある。`line` は画面空間で太らせる平板、`line2` は地表へベイクする
 * ボリューム。uniform ブロックは 2 つの和で、使わない側はプログラムに現れない。
 * 破線・矢印・縁取りの uniform も同じブロックに置き、それを使わないバリアントのシェーダは参照しない。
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
import { MAX_DASH_ELEMENTS } from "./LineDash";

import vs_code from "./shader/line.vert";
import fs_code from "./shader/line.frag";
import dash_vs_code from "./shader/line_dash.vert.glsl";
import dash_fs_code from "./shader/line_dash.frag.glsl";
import vs_code2 from "./shader/line2.vert";
import fs_code2 from "./shader/line2.frag";
import width_code from "./shader/line_width.glsl";
import outline_code from "./shader/line_outline.glsl";
import arrow_vs_code2 from "./shader/line2_arrow.vert.glsl";
import arrow_fs_code2 from "./shader/line2_arrow.frag.glsl";

import vs_wgsl from "./shader/wgsl/line.vert.wgsl";
import fs_wgsl from "./shader/wgsl/line.frag.wgsl";
import vs_wgsl2 from "./shader/wgsl/line2.vert.wgsl";
import fs_wgsl2 from "./shader/wgsl/line2.frag.wgsl";
import line2_plane_wgsl from "./shader/wgsl/line2_plane.wgsl";
import line_dash_wgsl from "./shader/wgsl/line_dash.wgsl";
import line_width_wgsl from "./shader/wgsl/line_width.wgsl";
import line_outline_wgsl from "./shader/wgsl/line_outline.wgsl";
import line2_arrow_vs_wgsl from "./shader/wgsl/line2_arrow.vert.wgsl";
import line2_arrow_fs_wgsl from "./shader/wgsl/line2_arrow.frag.wgsl";


/** @internal */
namespace LinePipeline {


/** 描画ごとの uniform */
export const DRAW_UNIFORMS = new UniformBufferFormat( [
    new UniformFormat( "u_obj_to_clip",      UniformBufferFormat.UniformType.MAT4 ),
    new UniformFormat( "u_obj_to_view",      UniformBufferFormat.UniformType.MAT4 ),
    new UniformFormat( "u_color",            UniformBufferFormat.UniformType.VEC4 ),
    new UniformFormat( "u_rid",              UniformBufferFormat.UniformType.VEC4 ),
    new UniformFormat( "u_clip_param",       UniformBufferFormat.UniformType.VEC4 ),
    new UniformFormat( "u_pick_param",       UniformBufferFormat.UniformType.VEC4 ),
    new UniformFormat( "u_sparam",           UniformBufferFormat.UniformType.VEC3 ),
    new UniformFormat( "u_thickness",        UniformBufferFormat.UniformType.VEC2 ),
    new UniformFormat( "u_lower_length",     UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_upper_length",     UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_pixel_step",       UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_all_distance",     UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_start_arrow",      UniformBufferFormat.UniformType.BOOL ),
    new UniformFormat( "u_end_arrow",        UniformBufferFormat.UniformType.BOOL ),
    new UniformFormat( "u_show_volume",      UniformBufferFormat.UniformType.BOOL ),
    new UniformFormat( "u_trans_factor",     UniformBufferFormat.UniformType.FLOAT ),
    // 破線の要素の終わりの位置を 4 個ずつ詰める (uniform ブロックの配列は要素ごとに 16 バイト)
    new UniformFormat( "u_dash_ends",        UniformBufferFormat.UniformType.VEC4, 2 * MAX_DASH_ELEMENTS / 4 ),
    new UniformFormat( "u_dash_gap_color",   UniformBufferFormat.UniformType.VEC4 ),
    new UniformFormat( "u_dash_cycle",       UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_dash_count",       UniformBufferFormat.UniformType.INT ),
    new UniformFormat( "u_dash_gap_fill",    UniformBufferFormat.UniformType.BOOL ),
    new UniformFormat( "u_core_half",        UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_outline_width",    UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_line_pass",        UniformBufferFormat.UniformType.INT ),
    new UniformFormat( "u_outline_color",    UniformBufferFormat.UniformType.VEC3 ),
] );


/** 描画ごとの uniform のバインディング。動的オフセットで 1 本のページを共有する */
export const DRAW_BINDINGS = new BindGroupLayout( 0, [
    { name: "u_draw", binding: 0, format: DRAW_UNIFORMS,
      kind: BindGroupLayout.Kind.UNIFORM_BUFFER, has_dynamic_offset: true },
    SHARED_BLOCK_ENTRIES.view,
] );


/** ボリューム線が地表と構造物を分けて読む深度。`texelFetch` で読むのでサンプラは持たない。深度の無いフレームは、GL を直接呼ぶ描画が未バインドのユニットから読む値と同じ 0 で埋める */
export const DEPTH_BINDINGS = new BindGroupLayout( 1, [
    { name: "u_ground_texture", binding: 0, kind: BindGroupLayout.Kind.TEXTURE,
      texture: BindGroupLayout.TextureKind.UNFILTERABLE_FLOAT_2D,
      visibility: BindGroupLayout.Visibility.FRAGMENT, fallback: BindGroupLayout.Fallback.BLACK },
    { name: "u_structure_texture", binding: 1, kind: BindGroupLayout.Kind.TEXTURE,
      texture: BindGroupLayout.TextureKind.UNFILTERABLE_FLOAT_2D,
      visibility: BindGroupLayout.Visibility.FRAGMENT, fallback: BindGroupLayout.Fallback.BLACK },
] );


/** 地表と構造物の両方へベイクするときの深度。バインドグループは宣言したリソースを全部要求するのでバリアントで分ける */
export const DEPTH_BINDINGS_COMBINED = new BindGroupLayout( 1, [
    { name: "u_ground_and_structure_texture", binding: 0, kind: BindGroupLayout.Kind.TEXTURE,
      texture: BindGroupLayout.TextureKind.UNFILTERABLE_FLOAT_2D,
      visibility: BindGroupLayout.Visibility.FRAGMENT, fallback: BindGroupLayout.Fallback.BLACK },
] );


/** バインドグループレイアウトの並び。ボリュームでない線 */
const LAYOUTS: readonly BindGroupLayout[] = Object.freeze( [ DRAW_BINDINGS ] );

/** バインドグループレイアウトの並び。地表と構造物を分けて読むボリューム線 */
const DEPTH_LAYOUTS: readonly BindGroupLayout[] = Object.freeze( [ DRAW_BINDINGS, DEPTH_BINDINGS ] );

/** バインドグループレイアウトの並び。地表と構造物の両方へベイクするボリューム線 */
const COMBINED_DEPTH_LAYOUTS: readonly BindGroupLayout[] = Object.freeze( [ DRAW_BINDINGS, DEPTH_BINDINGS_COMBINED ] );


/** 地表と構造物を分けて読む深度の、テクスチャの名前からユニット番号 */
export const DEPTH_TEXTURE_UNITS = RenderPipeline.textureUnits( DEPTH_LAYOUTS );


/** 地表と構造物の両方へベイクするときの深度の、テクスチャの名前からユニット番号 */
export const COMBINED_DEPTH_TEXTURE_UNITS = RenderPipeline.textureUnits( COMBINED_DEPTH_LAYOUTS );


/**
 * {@link option} に渡すバリアント
 */
export interface Variant {

    /** ピック ID を出力するパスかどうか。 */
    rid: boolean;

    /** `PathEntity` を始点からの距離で切り抜くかどうか。 */
    path: boolean;

    /** 地表へベイクするボリューム。`line2` を使う。ベイク先を持たないものは `undefined` */
    bake?: BakeTargetVariant.Name;

    /** 破線で描くかどうか。ピックでない描画に限る */
    dash?: boolean;

    /** 縁取りのシェーダで描くかどうか */
    outline?: boolean;

    /** 矢じりを描くかどうか。ボリュームの線に限る */
    arrow?: boolean;

    /**
     * 押し出した頂点の深さを、その画面上の位置の真下にある地表の接平面の深さまで手前へ寄せるかどうか
     *
     * 地表断片のメッシュで描く `AltitudeMode.CLAMP` の線のうち、`bake` を持たないものに限る。
     */
    ground_plane_depth?: boolean;

}


/**
 * 頂点属性
 *
 * ストライドとオフセットは `Mesh.resolveOption` に実値で埋めさせる。
 *
 * @param variant - バリアント
 */
function vertexBuffersOf( variant: Variant ): RenderPipeline.VertexBuffer[]
{
    const attributes: RenderPipeline.Attribute[] = variant.bake !== undefined
        ? [
            { name: "a_position",     location: 0, format: "float32x3" },
            { name: "a_start_center", location: 1, format: "float32x3" },
            { name: "a_end_center",   location: 2, format: "float32x3" },
            { name: "a_start_normal", location: 3, format: "float32x3" },
            { name: "a_end_normal",   location: 4, format: "float32x3" },
            { name: "a_right_normal", location: 5, format: "float32x3" },
            { name: "a_progress",     location: 6, format: "float32x2" },
            { name: "a_line_side",    location: 7, format: "float32" },
        ]
        : [
            { name: "a_position",  location: 0, format: "float32x3" },
            { name: "a_direction", location: 1, format: "float32x3" },
            { name: "a_where",     location: 2, format: "float32x2" },
        ];
    // a_length は PathEntity のメッシュにしか無い。WGSL も `#ifdef PATH` で入力を落とす
    if ( variant.path ) {
        attributes.push( { name: "a_length", location: variant.bake !== undefined ? 8 : 3, format: "float32x2" } );
    }
    if ( variant.dash ) {
        if ( variant.bake !== undefined ) {
            attributes.push( { name: "a_dash_start", location: 9,  format: "float32x3" } );
            attributes.push( { name: "a_dash_end",   location: 10, format: "float32x3" } );
            attributes.push( { name: "a_dash_range", location: 11, format: "float32x2" } );
        }
        else {
            attributes.push( { name: "a_dash_start", location: 4, format: "float32x3" } );
            attributes.push( { name: "a_dash_end",   location: 5, format: "float32x3" } );
            attributes.push( { name: "a_dash_t",     location: 6, format: "float32" } );
        }
    }
    if ( variant.ground_plane_depth ) {
        attributes.push( { name: "a_up", location: 11, format: "float32x3" } );
    }
    return [ { attributes } ];
}


/** バリアントの `#define` (GLSL と WGSL の両方) */
function definesOf( variant: Variant ): { [name: string]: string }
{
    const defines: { [name: string]: string } = {};
    if ( variant.rid )  defines.RID = "";
    if ( variant.path ) defines.PATH = "";
    if ( variant.bake !== undefined ) defines[variant.bake] = "";
    if ( variant.dash ) {
        defines.DASH = "";
        defines.DASH_MAX_ELEMENTS = String( MAX_DASH_ELEMENTS );
    }
    if ( variant.outline ) defines.LINE_OUTLINE = "";
    if ( variant.arrow ) defines.ARROW = "";
    if ( variant.ground_plane_depth ) defines.GROUND_PLANE_DEPTH = "";
    return defines;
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
    const volume = variant.bake !== undefined;
    const layouts = variant.bake === undefined ? LAYOUTS
        : BakeTargetVariant.readsCombinedDepth( variant.bake ) ? COMBINED_DEPTH_LAYOUTS : DEPTH_LAYOUTS;
    const width = !!variant.arrow || !!variant.outline;
    // 平板の縁取りの頂点シェーダは、縁取りを含めた太さ u_thickness で押し出すので線の太さを読まない
    const vertex_width = !!variant.arrow || ( !!variant.outline && volume );
    const vertex   = volume ? vs_code2 : vs_code;
    const fragment = volume ? fs_code2 : fs_code;
    // 矢印の部分は本文の宣言を使うので、本文の後に置く
    const arrow_vertex   = variant.arrow ? arrow_vs_code2 : "";
    const arrow_fragment = variant.arrow ? arrow_fs_code2 : "";
    const glsl = {
        vertex:   ( variant.dash ? dash_vs_code : "" ) + ( vertex_width ? width_code : "" ) + vertex + arrow_vertex,
        fragment: fragment + arrow_fragment,
        fragment_includes: [
            ...( variant.dash ? [ dash_fs_code ] : [] ), ...( width ? [ width_code ] : [] ), ...( variant.outline ? [ outline_code ] : [] ),
        ],
    };
    return EntityPipeline.describe( {
        label: "line",
        glsl,
        wgsl: {
            vertex:          volume ? vs_wgsl2 : vs_wgsl,
            fragment:        volume ? fs_wgsl2 : fs_wgsl,
            vertex_origin:   volume ? "line2.vert.wgsl" : "line.vert.wgsl",
            fragment_origin: volume ? "line2.frag.wgsl" : "line.frag.wgsl",
        },
        defines:            definesOf( variant ),
        includes:           {
            "line2_plane.wgsl": line2_plane_wgsl, "line_dash.wgsl": line_dash_wgsl, "line_width.wgsl": line_width_wgsl, "line_outline.wgsl": line_outline_wgsl,
            "line2_arrow.vert.wgsl": line2_arrow_vs_wgsl, "line2_arrow.frag.wgsl": line2_arrow_fs_wgsl,
        },
        vertex_buffers:     vertexBuffersOf( variant ),
        bind_group_layouts: layouts,
        render_state,
        pass,
    } );
}


} // namespace LinePipeline


/** @internal */
export default LinePipeline;
