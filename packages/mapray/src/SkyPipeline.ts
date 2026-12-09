/**
 * 空の描画パイプラインのディスクリプタ
 *
 * WebGL2 と WebGPU の両方がここから `RenderPipeline` を作る。
 *
 * @internal
 */

import { vec3Last } from "./AtmosphereUniforms";
import { SHARED_BLOCK_ENTRIES } from "./StageBlocks";
import BindGroupLayout from "./gpu/BindGroupLayout";
import RenderPass from "./gpu/RenderPass";
import RenderPipeline from "./gpu/RenderPipeline";
import RenderState from "./gpu/RenderState";
import UniformBufferFormat, { UniformFormat } from "./gpu/UniformBufferFormat";

import vs_code from "./shader/atmosphere_fullscreen.vert";
import fs_code from "./shader/atmosphere.frag";
import ldr_output_glsl from "./shader/LdrOutputGlsl";

import vs_wgsl from "./shader/wgsl/atmosphere_fullscreen.vert.wgsl";
import fs_wgsl from "./shader/wgsl/atmosphere.frag.wgsl";


namespace SkyPipeline {


/**
 * 空の uniform
 *
 * 空には描画ごとに変わる値が無いが、エンコーダは描画ごとのブロックを要るので、フレーム単位の値もここに置く (1 パス 1 描画)。
 * LDR 出力だけは全マテリアルで同じ並びの `u_ldr` で送る。
 */
export const DRAW_UNIFORMS = new UniformBufferFormat( vec3Last( [
    new UniformFormat( "u_camera_position",   UniformBufferFormat.UniformType.VEC3 ),
    new UniformFormat( "u_camera_height",     UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_local_zenith",      UniformBufferFormat.UniformType.VEC3 ),
    new UniformFormat( "u_local_forward",     UniformBufferFormat.UniformType.VEC3 ),
    new UniformFormat( "u_local_right",       UniformBufferFormat.UniformType.VEC3 ),
    new UniformFormat( "u_view_height_km",    UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_bottom_radius_km",  UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_top_radius_km",     UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_viewport_size",     UniformBufferFormat.UniformType.VEC2 ),
    new UniformFormat( "u_corner_00",         UniformBufferFormat.UniformType.VEC3 ),
    new UniformFormat( "u_corner_10",         UniformBufferFormat.UniformType.VEC3 ),
    new UniformFormat( "u_corner_01",         UniformBufferFormat.UniformType.VEC3 ),
    new UniformFormat( "u_corner_11",         UniformBufferFormat.UniformType.VEC3 ),
    new UniformFormat( "u_sun_direction",     UniformBufferFormat.UniformType.VEC3 ),
    new UniformFormat( "u_sun_illuminance",   UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_moon_direction",    UniformBufferFormat.UniformType.VEC3 ),
    new UniformFormat( "u_moon_illuminance",  UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_mie_phase_g",       UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_mie_scattering",    UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_sun_aureole_intensity",  UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_moon_aureole_intensity", UniformBufferFormat.UniformType.FLOAT ),
] ) );


/** uniform のバインディング。描画ごとのブロックは動的オフセットで 1 本のページを共有し、`u_ldr` はパスに 1 つ */
export const DRAW_BINDINGS = new BindGroupLayout( 0, [
    { name: "u_draw", binding: 0, format: DRAW_UNIFORMS,
      kind: BindGroupLayout.Kind.UNIFORM_BUFFER, has_dynamic_offset: true },
    SHARED_BLOCK_ENTRIES.ldr_output,
] );


/** LUT のバインディング。マテリアルがバインドしなかった LUT は黒で埋める */
export const LUT_BINDINGS = new BindGroupLayout( 1, [
    ...BindGroupLayout.texturePair( "u_skyViewLUT", 0,
        { visibility: BindGroupLayout.Visibility.FRAGMENT, fallback: BindGroupLayout.Fallback.BLACK } ),
    ...BindGroupLayout.texturePair( "u_moonSkyViewLUT", 2,
        { visibility: BindGroupLayout.Visibility.FRAGMENT, fallback: BindGroupLayout.Fallback.BLACK } ),
    ...BindGroupLayout.texturePair( "u_transmittance_lut", 4,
        { visibility: BindGroupLayout.Visibility.FRAGMENT, fallback: BindGroupLayout.Fallback.BLACK } ),
] );


/** バインドグループレイアウトの並び */
export const LAYOUTS: readonly BindGroupLayout[] = Object.freeze( [ DRAW_BINDINGS, LUT_BINDINGS ] );


/** テクスチャの名前からユニット番号 */
export const TEXTURE_UNITS = RenderPipeline.textureUnits( LAYOUTS );


/**
 * 頂点属性。クリップ空間のフルスクリーン三角形
 *
 * ストライドとオフセットはメッシュの性質なので `Mesh.resolveOption` に実値で埋めさせる。
 */
export const VERTEX_BUFFERS: RenderPipeline.VertexBuffer[] = [ {
    attributes: [ { name: "a_position", location: 0, format: "float32x2" } ],
} ];


/** 空のバリアント */
export interface Variant {

    /** 星・天の川を隠すマスクを出す */
    mask?: boolean;

    /** 宇宙視点 (大気リムだけを描く) */
    space?: boolean;

}


/** バリアントの `#define` (GLSL と WGSL の両方) */
function definesOf( variant: Variant ): { [name: string]: string }
{
    const defines: { [name: string]: string } = {};
    if ( variant.mask )  defines.MASK_SKY = "";
    if ( variant.space ) defines.FROM_SPACE = "";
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
                        variant:      Variant = {} ): RenderPipeline.Option
{
    let label = "sky";
    if ( variant.mask )  label += "_mask";
    if ( variant.space ) label += "_space";

    return RenderPipeline.describe( {
        label,
        glsl: {
            vertex:            vs_code,
            fragment:          fs_code,
            fragment_includes: [ ldr_output_glsl ],
        },
        wgsl: {
            vertex:          vs_wgsl,
            fragment:        fs_wgsl,
            vertex_origin:   "atmosphere_fullscreen.vert.wgsl",
            fragment_origin: "atmosphere.frag.wgsl",
        },
        defines:            definesOf( variant ),
        vertex_buffers:     VERTEX_BUFFERS,
        bind_group_layouts: LAYOUTS,
        render_state,
        pass,
    } );
}


} // namespace SkyPipeline


export default SkyPipeline;
