import GeoMath from "./GeoMath";
import { LUT_MAX_STEP_COUNT } from "./ShaderConstants";
import type Atmosphere from "./Atmosphere";


// 大気の品質 (Atmosphere.Quality) ごとの機能の可否と計算量。
//
// 品質は負荷の上限を決めるだけで見た目の値は書かない (水面の品質と同じ方針)。描画側は
// 品質名と比べず、この表を読む。PostProcessPipeline は大気を持たない Viewer でも
// 動くので、Atmosphere を import せずに引けるようここへ置く (Atmosphere → Viewer →
// PostProcessPipeline の循環を作らない)。


/**
 * 品質ごとの機能の可否と計算量。
 *
 * @internal
 */
export interface Features {

    /** HDR ポストプロセス (tonemap) を張るか。偽なら canvas へ直接描く。 */
    readonly hdr_pipeline: boolean;

    /** bloom と光芒のパスを走らせるか。 */
    readonly post_effects: boolean;

    /**
     * アンチエイリアスの方式が MSAA のときの、HDR シーンのサンプル数。0 は指定なしで、2 を使う。実際の値は実行環境の
     * MAX_SAMPLES との小さい方。4 より増やしても見た目の改善はわずかで、シーン FBO
     * (RGBA16F + D24S8) の帯域だけが線形に増える。
     */
    readonly msaa_samples: number;

    /** 地表・建物・点群・水面に大気ライティングを掛けるか。偽なら時刻非依存の固定ライティング。 */
    readonly mesh_lighting: boolean;

    /** 空気遠近を合成するか (AP LUT を生成するか)。 */
    readonly aerial_perspective: boolean;

    /** 地表の物理ライティングを許すか。 */
    readonly ground_physical_lighting: boolean;

    /** 宇宙視点で細かい AP アトラスへ切り替えるか。 */
    readonly aerial_space_profile: boolean;

    /** SkyView LUT の積分ステップ数。 */
    readonly skyview_step_count: number;

    /** AP LUT の積分ステップ数。 */
    readonly aerial_step_count: number;

    /** 動的 LUT を計算し直せる最短のフレーム間隔。 */
    readonly dynamic_lut_frame_stride: number;

    /** 動的 LUT を計算し直すカメラ移動量 (m)。 */
    readonly dynamic_cam_move_threshold_m: number;

    /** 動的 LUT を計算し直すカメラ回転角 (Degrees)。 */
    readonly dynamic_cam_angle_threshold_degree: number;

    /** 動的 LUT を計算し直す太陽の移動角 (Degrees)。 */
    readonly dynamic_sun_angle_threshold_degree: number;

    /** {@link dynamic_cam_angle_threshold_degree} の cos。 */
    readonly dynamic_cam_angle_threshold_cos: number;

    /** {@link dynamic_sun_angle_threshold_degree} の cos。 */
    readonly dynamic_sun_angle_threshold_cos: number;
}


/** 閾値の cos を表の構築時に 1 回だけ解く (LUT 側が毎フレーム Math.cos を呼ばない)。 */
function features( spec: Omit<Features, "dynamic_cam_angle_threshold_cos" | "dynamic_sun_angle_threshold_cos"> ): Features
{
    return Object.freeze( {
        ...spec,
        dynamic_cam_angle_threshold_cos: Math.cos( spec.dynamic_cam_angle_threshold_degree * GeoMath.DEGREE ),
        dynamic_sun_angle_threshold_cos: Math.cos( spec.dynamic_sun_angle_threshold_degree * GeoMath.DEGREE ),
    } );
}


/**
 * 品質ごとの値。
 *
 * @internal
 */
export const FEATURES: Readonly<Record<Atmosphere.Quality, Features>> = Object.freeze( {
    minimal: features( {
        // tonemap パスも省いて canvas へ直接描く。
        hdr_pipeline: false,
        // パイプライン自体が止まるので読まれないが、hdr_mode ON で張ったときは low と同じ。
        post_effects: false,
        msaa_samples: 0,
        mesh_lighting: false,
        aerial_perspective: false,
        ground_physical_lighting: false,
        aerial_space_profile: true,
        skyview_step_count: 12,
        // AP は生成しないので読まれない。
        aerial_step_count: 16,
        dynamic_lut_frame_stride: 8,
        dynamic_cam_move_threshold_m: 100.0,
        dynamic_cam_angle_threshold_degree: 0.50,
        dynamic_sun_angle_threshold_degree: 0.30,
    } ),
    low: features( {
        hdr_pipeline: true,
        post_effects: false,
        msaa_samples: 0,
        mesh_lighting: true,
        aerial_perspective: false,
        ground_physical_lighting: false,
        // 宇宙用の細かい AP アトラスを使わない。
        aerial_space_profile: false,
        skyview_step_count: 14,
        aerial_step_count: 16,
        dynamic_lut_frame_stride: 4,
        dynamic_cam_move_threshold_m: 50.0,
        dynamic_cam_angle_threshold_degree: 0.20,
        dynamic_sun_angle_threshold_degree: 0.15,
    } ),
    medium: features( {
        hdr_pipeline: true,
        post_effects: true,
        msaa_samples: 2,
        mesh_lighting: true,
        aerial_perspective: true,
        ground_physical_lighting: true,
        aerial_space_profile: true,
        skyview_step_count: 20,
        aerial_step_count: 24,
        dynamic_lut_frame_stride: 1,
        dynamic_cam_move_threshold_m: 10.0,
        dynamic_cam_angle_threshold_degree: 0.08,
        dynamic_sun_angle_threshold_degree: 0.05,
    } ),
    high: features( {
        hdr_pipeline: true,
        post_effects: true,
        msaa_samples: 4,
        mesh_lighting: true,
        aerial_perspective: true,
        ground_physical_lighting: true,
        aerial_space_profile: true,
        skyview_step_count: LUT_MAX_STEP_COUNT,
        aerial_step_count: LUT_MAX_STEP_COUNT,
        dynamic_lut_frame_stride: 1,
        dynamic_cam_move_threshold_m: 0.25,
        dynamic_cam_angle_threshold_degree: 0.02,
        dynamic_sun_angle_threshold_degree: 0.01,
    } ),
} );


/**
 * 品質の値を引く。表に無い品質は low として扱う。
 *
 * @internal
 */
export function featuresOf( quality: Atmosphere.Quality ): Features
{
    return FEATURES[quality] ?? FEATURES.low;
}
