/**
 * 多重散乱 LUTの描画パイプラインのディスクリプタ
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
import UniformBufferFormat from "./gpu/UniformBufferFormat";

import atmosphere_math_glsl from "./shader/common/atmosphere_math.glsl";
import fs_code from "./shader/atmosphere_multi_scattering_lut.frag";
import fs_wgsl from "./shader/wgsl/atmosphere_multi_scattering_lut.frag.wgsl";


namespace MultiScatteringLutPipeline {


/** 描画ごとの uniform */
export const DRAW_UNIFORMS = new UniformBufferFormat( AtmosphereUniforms.vec3Last( [
    ...AtmosphereUniforms.atmosphereMath(),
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
    return AtmosphereLutQuad.option( "atmosphere_multi_scattering_lut", pass, {
        draw:     DRAW_BINDINGS,
        fragment: { glsl: atmosphere_math_glsl + fs_code, wgsl: fs_wgsl },
    } );
}


} // namespace MultiScatteringLutPipeline


export default MultiScatteringLutPipeline;
