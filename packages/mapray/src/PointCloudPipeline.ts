/**
 * 点群の描画パイプラインのディスクリプタ
 *
 * WebGL2 と WebGPU の両方がここから {@link RenderPipeline} を作る。
 *
 * @internal
 */

import { SHARED_BLOCK_ENTRIES } from "./StageBlocks";
import ReceiverLighting from "./ReceiverLighting";
import BindGroupLayout from "./gpu/BindGroupLayout";
import RenderPass from "./gpu/RenderPass";
import RenderPipeline from "./gpu/RenderPipeline";
import RenderState from "./gpu/RenderState";
import UniformBufferFormat, { UniformFormat } from "./gpu/UniformBufferFormat";

import point_sprite_wgsl from "./shader/wgsl/common/point_sprite.wgsl";


namespace PointCloudPipeline {


/**
 * 描画ごとの uniform のレイアウトを作る。
 * `UniformFormat` はオフセットを保持するため、{@link PointCloudComputePipeline} が uniform を追加する場合も新規に作る。
 */
export function drawUniformFormats(): UniformFormat[]
{
    return [
        new UniformFormat( "u_obj_to_clip",   UniformBufferFormat.UniformType.MAT4 ),
        new UniformFormat( "u_rid",           UniformBufferFormat.UniformType.VEC4 ),
        // 基準点 (GOCS) とスケール。raw フォーマットは箱の中心と 1、量子化フォーマットは箱の最小の角と一辺。
        // vec3 の直後にスカラーを詰めると ANGLE (Metal) で描画ごとに重くなるので、スカラーは末尾に置く
        new UniformFormat( "u_gocs_center",   UniformBufferFormat.UniformType.VEC3 ),
        new UniformFormat( "u_viewport_size", UniformBufferFormat.UniformType.VEC2 ),
        new UniformFormat( "u_point_size",    UniformBufferFormat.UniformType.FLOAT ),
        new UniformFormat( "u_debug",         UniformBufferFormat.UniformType.FLOAT ),
        new UniformFormat( "u_vertex_scale",  UniformBufferFormat.UniformType.FLOAT ),
    ];
}


/** 描画ごとの uniform */
export const DRAW_UNIFORMS = new UniformBufferFormat( drawUniformFormats() );


/** uniform のバインディング。`u_draw` は動的オフセットで 1 本のページを共有し、他はパスに 1 つ */
export const DRAW_BINDINGS = new BindGroupLayout( 0, [
    { name: "u_draw", binding: 0, format: DRAW_UNIFORMS,
      kind: BindGroupLayout.Kind.UNIFORM_BUFFER, has_dynamic_offset: true },
    SHARED_BLOCK_ENTRIES.atmosphere,
    SHARED_BLOCK_ENTRIES.ldr_output,
] );


/** 大気 LUT のバインディング */
export const IMAGE_BINDINGS = new BindGroupLayout( 1, ReceiverLighting.frameEntries( { shadow: false, punctual: false, sky_view: false }, 0 ) );


/** バインドグループレイアウトの並び */
export const LAYOUTS: readonly BindGroupLayout[] = Object.freeze( [ DRAW_BINDINGS, IMAGE_BINDINGS ] );


/** RID のバインドグループレイアウトの並び。RID は大気の LUT を読まない */
export const RID_LAYOUTS: readonly BindGroupLayout[] = Object.freeze( [ DRAW_BINDINGS ] );


/**
 * 頂点属性
 *
 * `DrawMode.POINTS` なので、インスタンス化するかはバックエンドが決める
 * (WebGPU は 1 点 = 1 インスタンス、WebGL2 は 1 点 1 頂点)。
 * **`instanced` を立ててはいけない。** WebGL2 で `vertexAttribDivisor` が設定され、
 * 全頂点がインスタンス 0 のデータを読んで点が消える。
 */
export const VERTEX_BUFFERS: RenderPipeline.VertexBuffer[] = [ {
    byte_stride: 24,
    attributes: [
        { name: "a_position", location: 0, format: "float32x3", byte_offset: 0 },
        { name: "a_color",    location: 1, format: "float32x3", byte_offset: 12 },
    ],
} ];


/**
 * 量子化フォーマット (`PointCloudProvider.Format.QUANTIZED`) の頂点属性
 *
 * `PointCloudProvider.packQuantizedForVertexBuffer` の並び (位置 u16x3 + 詰め物 u16、色 u8x3 + 強度 u8)。
 * 位置の w は詰め物なのでシェーダは `a_position.xyz` だけを使う。
 * 箱の範囲への復元は `u_obj_to_clip` と `u_vertex_scale` / `u_gocs_center` が担う
 */
export const QUANTIZED_VERTEX_BUFFERS: RenderPipeline.VertexBuffer[] = [ {
    byte_stride: 12,
    attributes: [
        { name: "a_position", location: 0, format: "unorm16x4", byte_offset: 0 },
        { name: "a_color",    location: 1, format: "unorm8x4",  byte_offset: 8 },
    ],
} ];


/**
 * {@link option} に渡すバリアント
 *
 * 名前は `PointCloudMaterial._getPreamble` が定義するマクロと同じ。
 */
export interface Variant {

    /** ピック ID を出力するパスかどうか。 */
    rid?: boolean;

    /** 点の形。`PointCloud.PointShapeType` の順と同じ */
    shape?: 0 | 1 | 2 | 3;

    /** 大気ライティングのモード */
    lighting?: "ATMOSPHERE_PHYSICAL" | "ATMOSPHERE_SIMPLE" | "ATMOSPHERE_OFF";

    /** 頂点バッファが量子化フォーマット (`PointCloudProvider.Format.QUANTIZED`) か */
    quantized?: boolean;

}


/**
 * マテリアルがフックから合成したシェーダ
 */
export interface Shaders {
    vertex:   { glsl: string, wgsl: string };
    fragment: { glsl: string, wgsl: string };
}


/**
 * パイプラインの生成オプションを作る
 *
 * @param pass         - 描画先
 * @param render_state - レンダーステート
 * @param variant      - バリアント
 * @param shaders      - マテリアルがフックから合成したシェーダ
 */
export function option( pass:         RenderPass,
                        render_state: RenderState,
                        variant:      Variant,
                        shaders:      Shaders ): RenderPipeline.Option
{
    // ピックでは大気の LUT を参照しないため、宣言もバインドも行わない。
    const bind_group_layouts = variant.rid ? RID_LAYOUTS : LAYOUTS;

    const option = RenderPipeline.describe( {
        label: "point_cloud",
        glsl: {
            vertex:           shaders.vertex.glsl,
            fragment:         shaders.fragment.glsl,
            vertex_version:   null,
            fragment_version: null,
        },
        wgsl: {
            // マテリアルが組む頂点の WGSL は `mapray_point_sprite` を呼ぶが取り込まないので、ここで前置する
            vertex:          point_sprite_wgsl + "\n\n" + shaders.vertex.wgsl,
            fragment:        shaders.fragment.wgsl,
            vertex_origin:   "point_cloud.vert (composed)",
            fragment_origin: "point_cloud.frag (composed)",
        },
        // 合成した GLSL はマテリアルが `#version` と `#define` を先頭に持つので、ここでプリアンブルを足すと
        // `#version` が先頭でなくなる。WGSL の合成文にもマクロは無い
        vertex_buffers: variant.quantized ? QUANTIZED_VERTEX_BUFFERS : VERTEX_BUFFERS,
        bind_group_layouts,
        render_state,
        draw_mode: RenderPipeline.DrawMode.POINTS,
        pass,
    } );
    // ピックの描画先は feature ID も持つが、点群は RID だけを書く (WebGL2 の drawBuffers の既定と同じ)
    return variant.rid ? { ...option, color_outputs: 1 } : option;
}


} // namespace PointCloudPipeline


export default PointCloudPipeline;
