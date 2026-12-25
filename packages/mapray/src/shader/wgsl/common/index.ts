/**
 * RenderPipeline.describe() で使う WGSL の既定のインクルード。
 *
 * @internal
 */

import atmosphere_ground_wgsl from "./atmosphere_ground.wgsl";
import atmosphere_math_wgsl from "./atmosphere_math.wgsl";
import clip_space_wgsl from "./clip_space.wgsl";
import csm_shadow_wgsl from "./csm_shadow.wgsl";
import disc_transmittance_wgsl from "./disc_transmittance.wgsl";
import feature_id_wgsl from "./feature_id.wgsl";
import feature_style_wgsl from "./feature_style.wgsl";
import frag_coord_wgsl from "./frag_coord.wgsl";
import ldr_output_wgsl from "./ldr_output.wgsl";
import packed_normal_wgsl from "./packed_normal.wgsl";
import pbr_brdf_wgsl from "./pbr_brdf.wgsl";
import point_sprite_wgsl from "./point_sprite.wgsl";
import punctual_wgsl from "./punctual.wgsl";
import shadow_caster_wgsl from "./shadow_caster.wgsl";
import sigmoid_wgsl from "./sigmoid.wgsl";
import splat_depth_wgsl from "./splat_depth.wgsl";
import tiles3d_uv_transform_wgsl from "./tiles3d_uv_transform.wgsl";
import tonemap_inverse_wgsl from "./tonemap_inverse.wgsl";
import transmittance_lut_wgsl from "./transmittance_lut.wgsl";
import water_wave_wgsl from "./water_wave.wgsl";


export const WGSL_INCLUDES: { [path: string]: string } = {
    "common/atmosphere_ground.wgsl":  atmosphere_ground_wgsl,
    "common/atmosphere_math.wgsl":    atmosphere_math_wgsl,
    "common/clip_space.wgsl":         clip_space_wgsl,
    "common/csm_shadow.wgsl":         csm_shadow_wgsl,
    "common/disc_transmittance.wgsl": disc_transmittance_wgsl,
    "common/feature_id.wgsl":         feature_id_wgsl,
    "common/feature_style.wgsl":      feature_style_wgsl,
    "common/frag_coord.wgsl":         frag_coord_wgsl,
    "common/ldr_output.wgsl":         ldr_output_wgsl,
    "common/packed_normal.wgsl":      packed_normal_wgsl,
    "common/pbr_brdf.wgsl":           pbr_brdf_wgsl,
    "common/point_sprite.wgsl":       point_sprite_wgsl,
    "common/punctual.wgsl":           punctual_wgsl,
    "common/shadow_caster.wgsl":      shadow_caster_wgsl,
    "common/sigmoid.wgsl":            sigmoid_wgsl,
    "common/splat_depth.wgsl":        splat_depth_wgsl,
    "common/tiles3d_uv_transform.wgsl": tiles3d_uv_transform_wgsl,
    "common/tonemap_inverse.wgsl":    tonemap_inverse_wgsl,
    "common/transmittance_lut.wgsl":  transmittance_lut_wgsl,
    "common/water_wave.wgsl":         water_wave_wgsl,
};
