import Material, { registerBuiltinMaterial } from "./Material";
import type GpuTexture from "./gpu/GpuTexture";
import GeoMath, { Vector2, Vector3 } from "./GeoMath";

import Viewer from "./Viewer";
import RenderStage from "./RenderStage";
import * as AtmosphereLighting from "./AtmosphereLighting";
import SkyPipeline from "./SkyPipeline";
import type UniformBufferFormat from "./gpu/UniformBufferFormat";
import type RenderPass from "./gpu/RenderPass";
import type RenderPipeline from "./gpu/RenderPipeline";
import type RenderState from "./gpu/RenderState";


/**
 * 空ドームを描くマテリアル (Hillaire 2020 SkyView LUT ベース)。
 * 線形 HDR 出力一択。最終 tonemap は PostProcessPipeline で 1 回だけ実施される。
 *
 * - 既定 (大気内): SkyView LUT を全天ドームとして消費する。
 * - `space` オプション (宇宙視点): 同じ atmosphere.frag を `#define FROM_SPACE` 付きで
 *   使い、大気リムを通る視線方向だけ LUT を可視化し、それ以外 (宇宙) は透明にする。
 *   SkyView LUT は宇宙視点でも builder/consumer のパラメタ化が一致するため再利用できる。
 *
 * @internal
 */
class SkyMaterial extends Material {

    private readonly _tmp_viewport_size: Vector2 = GeoMath.createVector2();

    private readonly _variant: SkyPipeline.Variant;

    constructor( viewer: Viewer, options: SkyMaterial.Options = {} )
    {
        super( viewer.glenv );
        this._variant = { mask: options.mask, space: options.space };
    }


    // from Material
    override get draw_uniforms(): UniformBufferFormat { return SkyPipeline.DRAW_UNIFORMS; }


    // from Material
    protected override describePipeline( pass:         RenderPass,
                                         render_state: RenderState ): RenderPipeline.Option
    {
        return SkyPipeline.option( pass, render_state, this._variant );
    }


    /**
     * パラメータを設定。
     *
     * SkyView LUT は AtmosphereLUT が出力する HDR 線形 luminance。
     * basis (local_zenith / forward / right) と view_height_km は LUT 生成側と
     * 同じ値を渡す必要がある。top_radius_km は FROM_SPACE の大気リムマスクに使う
     * (大気内では未使用)。
     */
    setParameter( stage: RenderStage, camera_position: Vector3, camera_height: number,
                  sky_view_lut: GpuTexture | null, moon_sky_view_lut: GpuTexture | null, transmittance_lut: GpuTexture | null,
                  sun_direction: Vector3, sun_illuminance: number, mie_phase_g: number,
                  mie_scattering: number, sun_aureole_intensity: number, moon_aureole_intensity: number,
                  moon_direction: Vector3, moon_illuminance: number,
                  local_zenith: Vector3, local_forward: Vector3, local_right: Vector3,
                  view_height_km: number, bottom_radius_km: number, top_radius_km: number,
                  corner_00: Vector3, corner_10: Vector3, corner_01: Vector3, corner_11: Vector3 )
    {
        const viewport_size = this._tmp_viewport_size;
        viewport_size[0] = stage.width;
        viewport_size[1] = stage.height;
        this.sendUniforms( SkyPipeline.DRAW_UNIFORMS, {
            u_camera_position:  camera_position,
            u_camera_height:    camera_height,
            u_local_zenith:     local_zenith,
            u_local_forward:    local_forward,
            u_local_right:      local_right,
            u_view_height_km:   view_height_km,
            u_bottom_radius_km: bottom_radius_km,
            u_top_radius_km:    top_radius_km,
            u_viewport_size:    viewport_size,
            u_corner_00:        corner_00,
            u_corner_10:        corner_10,
            u_corner_01:        corner_01,
            u_corner_11:        corner_11,
        } );

        if ( sky_view_lut ) {
            this.bindGpuTexture( UNIT_SKYVIEWLUT, sky_view_lut );
        }

        // 月の SkyView LUT (夜空の月光散乱・月暈)。太陽 SkyView と同じ basis/座標系で
        // 引けるよう、消費側 atmosphere.frag は同じ (u, v) でサンプルする。
        if ( moon_sky_view_lut ) {
            this.bindGpuTexture( UNIT_MOONSKYVIEWLUT, moon_sky_view_lut );
        }

        // 光源オーラ (aureole): 太陽/月 方向・照度・Mie g・Mie散乱係数(もや量)・光源ごとの強さ + Transmittance LUT。
        // 円光強度は σ_s^Mie(もや量) が物理的に駆動。intensity はアート補正で、非表示なら 0 にした後の値
        // (AtmosphereLighting.resolveSunGlowIntensity)。
        this.sendUniforms( SkyPipeline.DRAW_UNIFORMS, {
            u_sun_direction:          sun_direction,
            u_sun_illuminance:        sun_illuminance,
            u_moon_direction:         moon_direction,
            u_moon_illuminance:       moon_illuminance,
            u_mie_phase_g:            mie_phase_g,
            u_mie_scattering:         mie_scattering,
            u_sun_aureole_intensity:  sun_aureole_intensity,
            u_moon_aureole_intensity: moon_aureole_intensity,
        } );
        if ( transmittance_lut ) {
            this.bindGpuTexture( UNIT_TRANSMITTANCE_LUT, transmittance_lut );
        }
    }
}


namespace SkyMaterial {

export interface Options {
    /** SkyView LUT の alpha mask 出力にする (sun/moon 描画用)。 */
    mask?: boolean;

    /** 宇宙視点 (FROM_SPACE): 大気リムのみ可視・他は透明にする。 */
    space?: boolean;
}

}


const UNIT_SKYVIEWLUT        = SkyPipeline.TEXTURE_UNITS.require( "u_skyViewLUT" );
const UNIT_MOONSKYVIEWLUT    = SkyPipeline.TEXTURE_UNITS.require( "u_moonSkyViewLUT" );
const UNIT_TRANSMITTANCE_LUT = SkyPipeline.TEXTURE_UNITS.require( "u_transmittance_lut" );


export default SkyMaterial;


registerBuiltinMaterial( SkyMaterial );
