/**
 * 月の描画パイプラインのディスクリプタ (本体とマスク)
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

import vs_code from "./shader/moon.vert";
import fs_code from "./shader/moon.frag";
import ldr_output_glsl from "./shader/LdrOutputGlsl";

import vs_wgsl from "./shader/wgsl/moon.vert.wgsl";
import fs_wgsl from "./shader/wgsl/moon.frag.wgsl";


namespace MoonPipeline {


/** 描画ごとの uniform。並びは `MoonMaterial.setParameter` が送る順と同じ。マスクは `u_disc_radiance` を読まない */
export const DRAW_UNIFORMS = new UniformBufferFormat( [
    new UniformFormat( "u_moon_matrix",      UniformBufferFormat.UniformType.MAT4 ),
    new UniformFormat( "u_billboard_matrix", UniformBufferFormat.UniformType.MAT4 ),
    new UniformFormat( "u_disc_radiance",    UniformBufferFormat.UniformType.FLOAT ),
] );


/** uniform のバインディング。描画ごとの `u_draw` だけが動的オフセットで、他はパスに 1 つ */
export const DRAW_BINDINGS = new BindGroupLayout( 0, [
    { name: "u_draw", binding: 0, format: DRAW_UNIFORMS,
      kind: BindGroupLayout.Kind.UNIFORM_BUFFER, has_dynamic_offset: true },
    SHARED_BLOCK_ENTRIES.view,
    SHARED_BLOCK_ENTRIES.ldr_output,
    SHARED_BLOCK_ENTRIES.sun_disc,
] );


/** 本体のテクスチャ。月面の画像は読み込みまで白、Transmittance LUT は大気が無いときはサンプリングしないので白 */
export const IMAGE_BINDINGS = new BindGroupLayout( 1, [
    ...BindGroupLayout.texturePair( "u_image", 0,
        { visibility: BindGroupLayout.Visibility.FRAGMENT, fallback: BindGroupLayout.Fallback.WHITE } ),
    ...BindGroupLayout.texturePair( "u_transmittance_lut", 2,
        { visibility: BindGroupLayout.Visibility.VERTEX, fallback: BindGroupLayout.Fallback.WHITE } ),
] );


/** バインドグループレイアウトの並び */
export const LAYOUTS: readonly BindGroupLayout[] = Object.freeze( [ DRAW_BINDINGS, IMAGE_BINDINGS ] );


/** マスクのバインドグループレイアウトの並び。テクスチャを読まない */
export const MASK_LAYOUTS: readonly BindGroupLayout[] = Object.freeze( [ DRAW_BINDINGS ] );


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
        { name: "a_texcoord", location: 1, format: "float32x2" },
    ],
} ];


/**
 * パイプラインの生成オプションを作る
 *
 * @param pass         - 描画先
 * @param render_state - レンダーステート
 * @param mask         - マスクか
 */
export function option( pass:         RenderPass,
                        render_state: RenderState,
                        mask:         boolean = false ): RenderPipeline.Option
{
    return RenderPipeline.describe( {
        label: mask ? "moon_mask" : "moon",
        glsl: {
            vertex:            vs_code,
            fragment:          fs_code,
            fragment_includes: [ ldr_output_glsl ],
        },
        wgsl: {
            vertex:          vs_wgsl,
            fragment:        fs_wgsl,
            vertex_origin:   "moon.vert.wgsl",
            fragment_origin: "moon.frag.wgsl",
        },
        defines:            mask ? { MASK_MOON: "" } : {},
        vertex_buffers:     VERTEX_BUFFERS,
        bind_group_layouts: mask ? MASK_LAYOUTS : LAYOUTS,
        render_state,
        pass,
    } );
}


} // namespace MoonPipeline


export default MoonPipeline;
