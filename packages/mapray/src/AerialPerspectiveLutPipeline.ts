/**
 * 空気遠近 LUTの描画パイプラインのディスクリプタ
 *
 * 頂点ステージと共通数学関数は {@link AtmosphereLutQuad} が持つ。
 *
 * @internal
 */

import AtmosphereLutQuad from "./AtmosphereLutQuad";
import * as AtmosphereUniforms from "./AtmosphereUniforms";
import BindGroupLayout from "./gpu/BindGroupLayout";
import RenderPass from "./gpu/RenderPass";
import RenderPipeline from "./gpu/RenderPipeline";
import UniformBufferFormat, { UniformFormat } from "./gpu/UniformBufferFormat";

import atmosphere_math_glsl from "./shader/common/atmosphere_math.glsl";
import fs_code from "./shader/atmosphere_aerial_perspective_lut.frag";
import fs_wgsl from "./shader/wgsl/atmosphere_aerial_perspective_lut.frag.wgsl";


namespace AerialPerspectiveLutPipeline {


/** 描画ごとの uniform */
export const DRAW_UNIFORMS = new UniformBufferFormat( AtmosphereUniforms.vec3Last( [
    ...AtmosphereUniforms.atmosphereMath(),
    new UniformFormat( "u_sun_direction", UniformBufferFormat.UniformType.VEC3 ),
    new UniformFormat( "u_view_position_km", UniformBufferFormat.UniformType.VEC3 ),
    new UniformFormat( "u_corner_00", UniformBufferFormat.UniformType.VEC3 ),
    new UniformFormat( "u_corner_10", UniformBufferFormat.UniformType.VEC3 ),
    new UniformFormat( "u_corner_01", UniformBufferFormat.UniformType.VEC3 ),
    new UniformFormat( "u_corner_11", UniformBufferFormat.UniformType.VEC3 ),
    new UniformFormat( "u_mie_phase_g", UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_sun_illuminance", UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_max_distance_km", UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_block_width", UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_tile_width", UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_pad_pixels", UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_layer_count", UniformBufferFormat.UniformType.INT ),
    new UniformFormat( "u_cols", UniformBufferFormat.UniformType.INT ),
    new UniformFormat( "u_step_count", UniformBufferFormat.UniformType.INT ),
] ) );


/** uniform のバインディング。動的オフセットで 1 本のページを共有する */
export const DRAW_BINDINGS = new BindGroupLayout( 0, [
    { name: "u_draw", binding: 0, format: DRAW_UNIFORMS,
      kind: BindGroupLayout.Kind.UNIFORM_BUFFER, has_dynamic_offset: true },
] );


/**
 * パイプラインの生成オプションを作る
 *
 * @param pass - 描画先
 */
export function option( pass: RenderPass ): RenderPipeline.Option
{
    return AtmosphereLutQuad.option( "atmosphere_aerial_perspective_lut", pass, {
        draw:     DRAW_BINDINGS,
        fragment: { glsl: atmosphere_math_glsl + fs_code, wgsl: fs_wgsl },
    } );
}


} // namespace AerialPerspectiveLutPipeline


export default AerialPerspectiveLutPipeline;
