/**
 * 水面の描画パイプラインのディスクリプタ
 *
 * WebGL2 と WebGPU の両方がここから {@link RenderPipeline} を作る。
 *
 * @internal
 */

import { SHARED_BLOCK_ENTRIES } from "./StageBlocks";
import type * as WaterFeatures from "./WaterFeatures";
import FrameTextures from "./FrameTextures";
import ReceiverLighting from "./ReceiverLighting";
import BindGroupLayout from "./gpu/BindGroupLayout";
import RenderPass from "./gpu/RenderPass";
import RenderPipeline from "./gpu/RenderPipeline";
import RenderState from "./gpu/RenderState";
import UniformBufferFormat, { UniformFormat } from "./gpu/UniformBufferFormat";

import vs_code from "./shader/water.vert";
import fs_code from "./shader/water.frag";
import water_wave_glsl from "./shader/common/water_wave.glsl";
import atmosphere_ground_glsl from "./shader/common/atmosphere_ground.glsl";
import ldr_output_glsl from "./shader/LdrOutputGlsl";

import vs_wgsl from "./shader/wgsl/water.vert.wgsl";
import fs_wgsl from "./shader/wgsl/water.frag.wgsl";
import rid_fs_wgsl from "./shader/wgsl/rid.frag.wgsl";
import water_vertex_wgsl from "./shader/wgsl/water_vertex.wgsl";


namespace WaterPipeline {


/** 描画ごとの uniform。`water.vert` / `water.frag` / `common/water_wave` のうち大気ブロックに無いもの全部 */
export const DRAW_UNIFORMS = new UniformBufferFormat( [
    new UniformFormat( "u_obj_to_clip", UniformBufferFormat.UniformType.MAT4 ),
    new UniformFormat( "u_obj_to_view", UniformBufferFormat.UniformType.MAT4 ),
    new UniformFormat( "u_obj_to_gocs", UniformBufferFormat.UniformType.MAT4 ),
    new UniformFormat( "u_view_to_gocs", UniformBufferFormat.UniformType.MAT4 ),
    new UniformFormat( "u_view_to_align_gocs0", UniformBufferFormat.UniformType.MAT4 ),
    new UniformFormat( "u_rid", UniformBufferFormat.UniformType.VEC4 ),
    new UniformFormat( "u_light_dir", UniformBufferFormat.UniformType.VEC3 ),
    new UniformFormat( "u_wave_model", UniformBufferFormat.UniformType.VEC3 ),
    new UniformFormat( "u_water_sigma_a", UniformBufferFormat.UniformType.VEC3 ),
    new UniformFormat( "u_water_sigma_s", UniformBufferFormat.UniformType.VEC3 ),
    new UniformFormat( "u_water_sigma_bb", UniformBufferFormat.UniformType.VEC3 ),
    new UniformFormat( "u_seabed_sand", UniformBufferFormat.UniformType.VEC3 ),
    new UniformFormat( "u_seabed_rock", UniformBufferFormat.UniformType.VEC3 ),
    new UniformFormat( "u_foam_align_delta", UniformBufferFormat.UniformType.VEC3 ),
    new UniformFormat( "u_shore_origin_gocs", UniformBufferFormat.UniformType.VEC3 ),
    new UniformFormat( "u_shore_east_gocs", UniformBufferFormat.UniformType.VEC3 ),
    new UniformFormat( "u_shore_north_gocs", UniformBufferFormat.UniformType.VEC3 ),
    new UniformFormat( "u_current", UniformBufferFormat.UniformType.VEC2 ),
    new UniformFormat( "u_foam_patch_origin", UniformBufferFormat.UniformType.VEC2 ),
    new UniformFormat( "u_shore_wave_dir", UniformBufferFormat.UniformType.VEC2 ),
    new UniformFormat( "u_time", UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_noise_grad_scale", UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_align_size0", UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_wave_speed", UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_wave_cycle_sec", UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_wave_sharpness", UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_wave_height", UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_wave_steepness", UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_wave_normal_rotation_angle", UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_wave_partial_delta_angle", UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_sun_specular", UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_sun_specular_strength", UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_reflection_scale", UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_sun_angular_radius", UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_moon_angular_radius", UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_water_diffuse_min", UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_water_phase_g", UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_water_visibility_depth", UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_water_refraction", UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_water_caustics", UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_foam_strength", UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_foam_break_ratio", UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_foam_slope", UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_foam_crest", UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_foam_shore", UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_foam_albedo", UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_foam_group", UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_foam_patch_size", UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_shore_waves", UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_shore_tiles_per_side", UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_shore_tile_cells", UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_shore_inv_extent", UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_shore_max_dist", UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_shore_depth_scale", UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_shore_deff_scale", UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_wave_count", UniformBufferFormat.UniformType.INT ),
    new UniformFormat( "u_debug_view", UniformBufferFormat.UniformType.INT ),
    new UniformFormat( "u_ssr_steps", UniformBufferFormat.UniformType.INT ),
    new UniformFormat( "u_ssr_refine", UniformBufferFormat.UniformType.INT ),
    new UniformFormat( "u_wave_self_disp", UniformBufferFormat.UniformType.BOOL ),
    new UniformFormat( "u_use_shore_map", UniformBufferFormat.UniformType.BOOL ),
    new UniformFormat( "u_filtered_fresnel", UniformBufferFormat.UniformType.BOOL ),
    new UniformFormat( "u_use_ssr", UniformBufferFormat.UniformType.BOOL ),
    new UniformFormat( "u_use_depth_absorption", UniformBufferFormat.UniformType.BOOL ),
    new UniformFormat( "u_seabed_real", UniformBufferFormat.UniformType.BOOL ),
    new UniformFormat( "u_use_foam_map", UniformBufferFormat.UniformType.BOOL ),
] );


/** uniform のバインディング。`u_draw` は動的オフセットで 1 本のページを共有し、他はパスに 1 つ */
export const DRAW_BINDINGS = new BindGroupLayout( 0, [
    { name: "u_draw", binding: 0, format: DRAW_UNIFORMS,
      kind: BindGroupLayout.Kind.UNIFORM_BUFFER, has_dynamic_offset: true },
    SHARED_BLOCK_ENTRIES.view,
    SHARED_BLOCK_ENTRIES.atmosphere,
    SHARED_BLOCK_ENTRIES.ldr_output,
    SHARED_BLOCK_ENTRIES.sky_view,
] );


const FRAGMENT = BindGroupLayout.Visibility.FRAGMENT;


/**
 * 泡と汀線マップのバインディング。水域ごとに替わるので、フレームに 1 回しか変わらない {@link FRAME_BINDINGS} とは別のグループにする。
 * バインドグループはリソースを全部要求するので全部に `fallback`
 */
export const IMAGE_BINDINGS = new BindGroupLayout( 1, [
    ...BindGroupLayout.texturePair( "u_foam_texture", 0,
        { visibility: FRAGMENT, fallback: BindGroupLayout.Fallback.BLACK } ),
    ...BindGroupLayout.texturePair( "u_shore_index", 2,
        { visibility: FRAGMENT, texture: BindGroupLayout.TextureKind.UINT_2D,
          sampler: BindGroupLayout.SamplerKind.NON_FILTERING, fallback: BindGroupLayout.Fallback.BLACK } ),
    ...BindGroupLayout.texturePair( "u_shore_tiles", 4,
        { visibility: FRAGMENT, texture: BindGroupLayout.TextureKind.FLOAT_2D_ARRAY,
          fallback: BindGroupLayout.Fallback.BLACK } ),
    ...BindGroupLayout.texturePair( "u_shore_depth_map", 6,
        { visibility: FRAGMENT, fallback: BindGroupLayout.Fallback.BLACK } ),
] );


/** 水面だけが読むフレームのテクスチャ。不透明シーンのコピーの深度と色、波のノイズ */
const OWN_FRAME_ENTRIES = FrameTextures.entriesOfAll( [ "u_depth_texture", "u_scene_color_texture", "u_texture3D" ], 0 );


/** {@link OWN_FRAME_ENTRIES} と、大気 LUT・Sky-View LUT のバインディング。フレームに 1 回しか変わらない */
export const FRAME_BINDINGS = new BindGroupLayout( 2, [
    ...OWN_FRAME_ENTRIES,
    ...ReceiverLighting.frameEntries( { shadow: false, punctual: false, sky_view: true }, OWN_FRAME_ENTRIES.length ),
] );


/** RID のときのバインディング。`rid.frag` は読まないが `water.vert` が多重散乱 LUT をサンプリングする */
export const RID_IMAGE_BINDINGS = new BindGroupLayout( 1, FrameTextures.entriesOf( "u_multi_scattering_lut", 0 ) );


/** バインドグループレイアウトの並び */
export const LAYOUTS: readonly BindGroupLayout[] = Object.freeze( [ DRAW_BINDINGS, IMAGE_BINDINGS, FRAME_BINDINGS ] );


/** RID のバインドグループレイアウトの並び */
export const RID_LAYOUTS: readonly BindGroupLayout[] = Object.freeze( [ DRAW_BINDINGS, RID_IMAGE_BINDINGS ] );


/** テクスチャの名前からユニット番号。マテリアルがテクスチャをバインドするのは {@link LAYOUTS} のバリアントだけ */
export const TEXTURE_UNITS = RenderPipeline.textureUnits( LAYOUTS );


/**
 * 水面のメッシュは描画方法によって頂点属性の配置が変わるため、ストライドとオフセットは {@link Mesh.resolveOption} で確定する。
 */
export function vertexBuffersOf(): RenderPipeline.VertexBuffer[]
{
    return [ { attributes: [
        { name: "a_position", location: 0, format: "float32x3" },
        { name: "a_normal",   location: 1, format: "float32x3" },
    ] } ];
}


/**
 * {@link option} に渡すバリアント
 */
export interface Variant {

    /** ピック ID を出力するパスかどうか。 */
    rid?: boolean;

    /**
     * 品質と水域の種類で落とす機能 (`WaterFeatures.shaderVariant`)。無ければ全機能を持つ。
     *
     * GLSL・WGSL ともフラグメントステージだけに入る (`water.vert` は自前の `#version` を持ち、波の場もサンプリングしない)。
     */
    features?: WaterFeatures.ShaderVariant;

}


/** `rid.frag` の ES 3.00 用。`water.vert` は ES 3.00 なので ES 1.00 の `rid.frag` とはリンクできない */
const RID_FS_GLSL = `precision highp float;
uniform vec4 u_rid;
out vec4 FragColor;
void main()
{
    FragColor = u_rid;
}
`;


/** フラグメントの前に連結する GLSL */
const FRAGMENT_INCLUDES = [ ldr_output_glsl, atmosphere_ground_glsl, water_wave_glsl ];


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
    return RenderPipeline.describe( {
        label: "water",
        glsl: {
            vertex:            vs_code,
            fragment:          variant.rid ? RID_FS_GLSL : fs_code,
            // `water.vert` は自前の `#version` を持つ
            vertex_version:    null,
            fragment_includes: variant.rid ? [] : FRAGMENT_INCLUDES,
        },
        // `defines` は自前の `#version` を持つ `water.vert` の先頭にも入るので、フラグメントだけに渡す
        fragment_defines: variant.rid ? undefined : { ...variant.features?.defines, MAPRAY_USE_SKY_VIEW: "" },
        wgsl: {
            vertex:          vs_wgsl,
            fragment:        variant.rid ? rid_fs_wgsl : fs_wgsl,
            fragment_origin: variant.rid ? "rid.frag.wgsl" : "water.frag.wgsl",
        },
        includes:           { "water_vertex.wgsl": water_vertex_wgsl },
        vertex_buffers:     vertexBuffersOf(),
        bind_group_layouts: variant.rid ? RID_LAYOUTS : LAYOUTS,
        render_state,
        pass,
    } );
}


} // namespace WaterPipeline


export default WaterPipeline;
