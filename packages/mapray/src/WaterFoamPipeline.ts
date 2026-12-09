/**
 * 泡マップを更新するパイプラインのディスクリプタ。
 * 可視の水面と `common/water_wave` を共有する。WGSL では未使用の関数から参照する名前も宣言が必要なため、
 * 共通シェーダが参照する uniform とテクスチャをすべて宣言する。
 *
 * @internal
 */

import BindGroupLayout from "./gpu/BindGroupLayout";
import RenderPass from "./gpu/RenderPass";
import RenderPipeline from "./gpu/RenderPipeline";
import RenderState from "./gpu/RenderState";
import UniformBufferFormat, { UniformFormat } from "./gpu/UniformBufferFormat";
import { vec3Last } from "./AtmosphereUniforms";

import vs_code from "./shader/water_foam.vert";
import fs_code from "./shader/water_foam.frag";
import water_wave_glsl from "./shader/common/water_wave.glsl";

import vs_wgsl from "./shader/wgsl/water_foam.vert.wgsl";
import fs_wgsl from "./shader/wgsl/water_foam.frag.wgsl";
import water_foam_vertex_wgsl from "./shader/wgsl/water_foam_vertex.wgsl";


namespace WaterFoamPipeline {


/** 描画ごとの uniform。前半が `water_wave` の分、後半が `water_foam.frag` の分 */
export const DRAW_UNIFORMS = new UniformBufferFormat( vec3Last( [
    new UniformFormat( "u_time",                 UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_noise_grad_scale",     UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_align_size0",          UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_wave_speed",           UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_wave_cycle_sec",       UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_current",              UniformBufferFormat.UniformType.VEC2 ),
    new UniformFormat( "u_wave_sharpness",       UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_wave_height",          UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_wave_steepness",       UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_wave_count",           UniformBufferFormat.UniformType.INT ),
    new UniformFormat( "u_wave_self_disp",       UniformBufferFormat.UniformType.BOOL ),
    new UniformFormat( "u_use_shore_map",        UniformBufferFormat.UniformType.BOOL ),
    new UniformFormat( "u_shore_waves",          UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_shore_tiles_per_side", UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_shore_tile_cells",     UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_shore_origin_gocs",    UniformBufferFormat.UniformType.VEC3 ),
    new UniformFormat( "u_shore_east_gocs",      UniformBufferFormat.UniformType.VEC3 ),
    new UniformFormat( "u_shore_north_gocs",     UniformBufferFormat.UniformType.VEC3 ),
    new UniformFormat( "u_shore_inv_extent",     UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_shore_max_dist",       UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_shore_depth_scale",    UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_shore_deff_scale",     UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_shore_wave_dir",       UniformBufferFormat.UniformType.VEC2 ),

    new UniformFormat( "u_patch_origin",         UniformBufferFormat.UniformType.VEC2 ),
    new UniformFormat( "u_patch_size",           UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_prev_origin",          UniformBufferFormat.UniformType.VEC2 ),
    new UniformFormat( "u_prev_size",            UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_has_prev",             UniformBufferFormat.UniformType.BOOL ),
    new UniformFormat( "u_f_ag",                 UniformBufferFormat.UniformType.VEC3 ),
    new UniformFormat( "u_s_ag",                 UniformBufferFormat.UniformType.VEC3 ),
    new UniformFormat( "u_n_ag",                 UniformBufferFormat.UniformType.VEC3 ),
    new UniformFormat( "u_plane_offset",         UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_texel",                UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_dt",                   UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_flow",                 UniformBufferFormat.UniformType.VEC2 ),
    new UniformFormat( "u_foam_slope",           UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_foam_crest",           UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_foam_group",           UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_foam_life",            UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_foam_rise",            UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_foam_use_shore",       UniformBufferFormat.UniformType.BOOL ),
    new UniformFormat( "u_foam_seabed_real",     UniformBufferFormat.UniformType.BOOL ),
    new UniformFormat( "u_shore_rel_origin",     UniformBufferFormat.UniformType.VEC3 ),
    new UniformFormat( "u_foam_break_ratio",     UniformBufferFormat.UniformType.FLOAT ),
] ) );


/** 描画ごとの uniform のバインディング */
export const DRAW_BINDINGS = new BindGroupLayout( 0, [
    { name: "u_draw", binding: 0, format: DRAW_UNIFORMS,
      kind: BindGroupLayout.Kind.UNIFORM_BUFFER, has_dynamic_offset: true },
] );


const FRAGMENT = BindGroupLayout.Visibility.FRAGMENT;


/**
 * 読むテクスチャのバインディング
 *
 * 粗い水深は泡ではサンプリングしないが、`water_wave` の `sampleShore` が名前を参照するので黒で埋める。
 */
export const TEXTURE_BINDINGS = new BindGroupLayout( 1, [
    ...BindGroupLayout.texturePair( "u_texture3D", 0, {
        visibility: FRAGMENT, texture: BindGroupLayout.TextureKind.FLOAT_3D,
        fallback: BindGroupLayout.Fallback.BLACK } ),
    ...BindGroupLayout.texturePair( "u_prev", 2, {
        visibility: FRAGMENT, fallback: BindGroupLayout.Fallback.BLACK } ),
    ...BindGroupLayout.texturePair( "u_shore_index", 4, {
        visibility: FRAGMENT, texture: BindGroupLayout.TextureKind.UINT_2D,
        sampler: BindGroupLayout.SamplerKind.NON_FILTERING } ),
    ...BindGroupLayout.texturePair( "u_shore_tiles", 6, {
        visibility: FRAGMENT, texture: BindGroupLayout.TextureKind.FLOAT_2D_ARRAY } ),
    ...BindGroupLayout.texturePair( "u_shore_depth_map", 8, {
        visibility: FRAGMENT, fallback: BindGroupLayout.Fallback.BLACK } ),
] );


/** バインドグループレイアウトの並び */
export const LAYOUTS: readonly BindGroupLayout[] = Object.freeze( [ DRAW_BINDINGS, TEXTURE_BINDINGS ] );


/** テクスチャの名前からユニット番号 */
export const TEXTURE_UNITS = RenderPipeline.textureUnits( LAYOUTS );


/** 頂点属性。並びは `WaterBakeRenderer.createGridMesh` のメッシュが埋める */
export const VERTEX_BUFFERS: RenderPipeline.VertexBuffer[] = [ {
    attributes: [
        { name: "a_grid", location: 0, format: "float32x2" },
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
        label: "water_foam",
        glsl: {
            vertex:   vs_code,
            fragment: fs_code,
            // 波形はフラグメントシェーダで評価するため、共通の GLSL はフラグメント側に追加する。
            fragment_includes: [ "precision highp float;\n", water_wave_glsl ],
        },
        wgsl: {
            vertex:   vs_wgsl,
            fragment: fs_wgsl,
        },
        includes:           { "water_foam_vertex.wgsl": water_foam_vertex_wgsl },
        vertex_buffers:     VERTEX_BUFFERS,
        bind_group_layouts: LAYOUTS,
        render_state,
        pass,
    } );
}


} // namespace WaterFoamPipeline


export default WaterFoamPipeline;
