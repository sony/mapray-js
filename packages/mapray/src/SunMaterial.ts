import Material, { registerBuiltinMaterial } from "./Material";
import GeoMath, { Vector3, Matrix } from "./GeoMath";
import {
    ASTRONOMICAL_UNIT_M, LEGACY_SUN_LENGTH_SCALE, LEGACY_SUN_KR, LEGACY_SUN_KM, LEGACY_SUN_SCALE_DEPTH,
    HDR_FP16_SAFE_MAX,
} from "./ShaderConstants";

import Viewer from "./Viewer";
import RenderStage from "./RenderStage";
import Sun from "./Sun";
import * as AtmosphereLighting from "./AtmosphereLighting";
import SunPipeline from "./SunPipeline";
import type UniformBufferFormat from "./gpu/UniformBufferFormat";
import type RenderPass from "./gpu/RenderPass";
import type RenderPipeline from "./gpu/RenderPipeline";
import type RenderState from "./gpu/RenderState";

/**
 * 太陽表現マテリアル
 * @internal
 */
class SunMaterial extends Material {

    /**
     * ディスク輝度を HDR FBO へ書くときの上限。fp16 の最大有限値 65504 の約半分。
     *
     * `L = E_sun / Ω_sun` は視直径を縮めると Ω に反比例して増え、既定の照度なら
     * 視直径 0.25° で RGBA16F の表現範囲を出る。inf になると bloom 抽出の
     * `(L - threshold) / L` が inf/inf = NaN になり、ぼかしで四角く広がる。
     *
     * 65504 ちょうどだと、MSAA の解決やテクスチャの補間を fp16 のまま行う GPU で丸めが
     * 上に振れて inf になる。既定の視直径と照度 (L ≈ 14690) には掛からない。
     */
    static readonly HDR_FP16_SAFE_MAX = HDR_FP16_SAFE_MAX;

    private _viewer: Viewer;

    private _matrix: Matrix;


    /**
     * @param  viewer   所有者である Viewer
     */
    constructor( viewer: Viewer )
    {
        super( viewer.glenv );

        this._viewer = viewer;

        this._matrix = GeoMath.createMatrix();
    }


    // from Material
    override get draw_uniforms(): UniformBufferFormat { return SunPipeline.DRAW_UNIFORMS; }


    // from Material
    protected override describePipeline( pass:         RenderPass,
                                         render_state: RenderState ): RenderPipeline.Option
    {
        return SunPipeline.option( pass, render_state );
    }


    /**
     * パラメータを設定
     *
     * @param  render_stage     呼び出し側オブジェクト
     * @param  gocs_to_clip     gocs_to_clip
     * @param  view_to_gocs     view_to_gocs
     * @param  sun              Sun  Class
     * @return                  描画の有無
     */
    setParameter( render_stage: RenderStage, gocs_to_clip: Matrix, view_to_gocs: Matrix, sun: Sun ): boolean
    {
        const camMat = view_to_gocs;
        const camera_pos = GeoMath.createVector3([ view_to_gocs[12], view_to_gocs[13], view_to_gocs[14] ]);
        const camera_dir = GeoMath.createVector3([ view_to_gocs[ 8], view_to_gocs[ 9], view_to_gocs[10] ]);
        const tmp_vec = GeoMath.createVector3();

        const array = GeoMath.createMatrix([
                camMat[ 0], camMat[ 1], camMat[ 2], 0,
                camMat[ 4], camMat[ 5], camMat[ 6], 0,
                camMat[ 8], camMat[ 9], camMat[10], 0,
                         0,          0,          0, 1
        ]);

        // 物理 disc 輝度 (Hillaire 2020 reference 整合): L_sun = E_sun / Ω_sun。
        // 露出は tonemap 側で掛かるので、ここでは物理輝度を HDR FBO へ書き、
        // bloom + tonemap に任せる (上限は HDR_FP16_SAFE_MAX)。
        // 視直径を広げると Ω が増えてディスクは暗くなる (総フラックスは照度が担う)。
        //
        // 大気なし (環境 OFF を含む) の LDR 直描画は bloom が無く、物理輝度の核は白い点に
        // しかならない。そこでは表示色の glow を描き、輝度には Sun.illuminance をそのまま使う
        // (大きさは下の radius。視直径を広げても暗くしない)。
        const legacy_glow = render_stage.ldr_output && !this._viewer.atmosphere?.isEnvironmentActive();
        if ( legacy_glow ) {
            const camera_scaled = GeoMath.scale3( LEGACY_SUN_LENGTH_SCALE, camera_pos, tmp_vec );
            this.sendUniforms( SunPipeline.DRAW_UNIFORMS, {
                u_legacy_glow:            1,
                u_disc_radiance:          sun.illuminance,
                u_legacy_camera_position: camera_scaled,
                u_legacy_camera_height:   GeoMath.length3( camera_scaled ),
                u_kr:                     LEGACY_SUN_KR,
                u_km:                     LEGACY_SUN_KM,
                u_scale_depth:            LEGACY_SUN_SCALE_DEPTH,
            } );
        }
        else {
            const illuminance = AtmosphereLighting.resolveSunIlluminance( this._viewer );
            this.sendUniforms( SunPipeline.DRAW_UNIFORMS, {
                u_legacy_glow:   0,
                u_disc_radiance: Math.min( illuminance / sun.solid_angle, SunMaterial.HDR_FP16_SAFE_MAX ),
            } );
        }
        AtmosphereLighting.bindSunDiscTransmittanceTo( this, this._viewer.atmosphere, UNIT_TRANSMITTANCE_LUT );

        const camera_dist = (this._viewer.camera.far + this._viewer.camera.near) / 2.0;
        const camera_vec = GeoMath.scale3( camera_dist, camera_dir, GeoMath.createVector3() );
        const pos = GeoMath.add3( camera_pos, camera_vec, GeoMath.createVector3() );

        // sun
        // 視直径に比例してスプライトを拡縮する (既定の視直径で倍率 1)。
        const radius = sun.angular_diameter_degree / Sun.DEFAULT_ANGULAR_DIAMETER_DEGREE;
        const sun_dist = ASTRONOMICAL_UNIT_M;
        const sun_pos = GeoMath.scale3( sun_dist, sun.sun_direction, GeoMath.createVector3() );
        const sun_vec = GeoMath.sub3( sun_pos, pos, GeoMath.createVector3() );

        let pan = GeoMath.dot3( camera_vec, camera_dir );
        let pbn = GeoMath.dot3( sun_vec, camera_dir );

        if ( Math.abs( pan ) < 0.000001 ) { pan = 0.0; }
        if ( Math.abs( pbn ) < 0.000001 ) { pbn = 0.0; }

        if ( ! ( ( pan >= 0 && pbn <= 0 ) ||
                 ( pan <= 0 && pbn >= 0 ) ) ) {
            // カメラの背面
            return false;
        }

        const apan = Math.abs(pan);
        const apbn = Math.abs(pbn);

        const vec_ab = GeoMath.sub3( sun_pos, camera_pos, tmp_vec );
        const ratio = apan / ( apan + apbn );
        const cpos = GeoMath.add3( camera_pos, GeoMath.scale3( ratio, vec_ab, tmp_vec ), GeoMath.createVector3() );

        const tmp_mat = this._matrix;

        const sun_distance = GeoMath.length3( GeoMath.sub3( cpos, camera_pos, tmp_vec ) );
        const sun_scale = sun_distance / 2.5 * radius;

        // billboard
        const billboard_mat = array;
        billboard_mat[  0 ] *= sun_scale;
        billboard_mat[  1 ] *= sun_scale;
        billboard_mat[  2 ] *= sun_scale;
        billboard_mat[  4 ] *= sun_scale;
        billboard_mat[  5 ] *= sun_scale;
        billboard_mat[  6 ] *= sun_scale;
        billboard_mat[  8 ] *= sun_scale;
        billboard_mat[  9 ] *= sun_scale;
        billboard_mat[ 10 ] *= sun_scale;
        billboard_mat[ 12 ] = cpos[ 0 ];
        billboard_mat[ 13 ] = cpos[ 1 ];
        billboard_mat[ 14 ] = cpos[ 2 ];
        const gocs_to_billboard_mat = GeoMath.mul_GA( gocs_to_clip, billboard_mat, tmp_mat );
        this.sendUniforms( SunPipeline.DRAW_UNIFORMS, { u_billboard_matrix: gocs_to_billboard_mat } );

        return true;
    }
}


const UNIT_TRANSMITTANCE_LUT = SunPipeline.TEXTURE_UNITS.require( "u_transmittance_lut" );


export default SunMaterial;


registerBuiltinMaterial( SunMaterial );
