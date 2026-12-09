/**
 * 太陽ディスクの描画パイプラインのディスクリプタ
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

import vs_code from "./shader/sun.vert";
import fs_code from "./shader/sun.frag";
import ldr_output_glsl from "./shader/LdrOutputGlsl";

import vs_wgsl from "./shader/wgsl/sun.vert.wgsl";
import fs_wgsl from "./shader/wgsl/sun.frag.wgsl";


namespace SunPipeline {


/** 描画ごとの uniform。`u_legacy_*` は大気なしの LDR 直描画の glow だけが読む */
export const DRAW_UNIFORMS = new UniformBufferFormat( vec3Last( [
    new UniformFormat( "u_billboard_matrix",       UniformBufferFormat.UniformType.MAT4 ),
    new UniformFormat( "u_disc_radiance",          UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_legacy_glow",            UniformBufferFormat.UniformType.BOOL ),
    new UniformFormat( "u_legacy_camera_position", UniformBufferFormat.UniformType.VEC3 ),
    new UniformFormat( "u_legacy_camera_height",   UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_kr",                     UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_km",                     UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_scale_depth",            UniformBufferFormat.UniformType.FLOAT ),
] ) );


/** uniform のバインディング。描画ごとの `u_draw` だけが動的オフセットで、他はパスに 1 つ */
export const DRAW_BINDINGS = new BindGroupLayout( 0, [
    { name: "u_draw", binding: 0, format: DRAW_UNIFORMS,
      kind: BindGroupLayout.Kind.UNIFORM_BUFFER, has_dynamic_offset: true },
    SHARED_BLOCK_ENTRIES.view,
    SHARED_BLOCK_ENTRIES.ldr_output,
    SHARED_BLOCK_ENTRIES.sun_disc,
] );


/** Transmittance LUT のバインディング。頂点ステージがサンプリングする。大気が無いときはサンプリングしないので既定は白 */
export const LUT_BINDINGS = new BindGroupLayout( 1, [
    ...BindGroupLayout.texturePair( "u_transmittance_lut", 0,
        { visibility: BindGroupLayout.Visibility.VERTEX, fallback: BindGroupLayout.Fallback.WHITE } ),
] );


/** バインドグループレイアウトの並び */
export const LAYOUTS: readonly BindGroupLayout[] = Object.freeze( [ DRAW_BINDINGS, LUT_BINDINGS ] );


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
        { name: "a_glow",     location: 1, format: "float32" },
    ],
} ];


/**
 * パイプラインの生成オプションを作る
 *
 * @param pass         - 描画先
 * @param render_state - レンダーステート
 */
export function option( pass:         RenderPass,
                        render_state: RenderState ): RenderPipeline.Option
{
    return RenderPipeline.describe( {
        label: "sun",
        glsl: {
            vertex:            vs_code,
            fragment:          fs_code,
            fragment_includes: [ ldr_output_glsl ],
        },
        wgsl: { vertex: vs_wgsl, fragment: fs_wgsl },
        vertex_buffers:     VERTEX_BUFFERS,
        bind_group_layouts: LAYOUTS,
        render_state,
        pass,
    } );
}


} // namespace SunPipeline


export default SunPipeline;
