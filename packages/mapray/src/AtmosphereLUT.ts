import FrameBuffer from "./FrameBuffer";
import type GpuTexture from "./gpu/GpuTexture";
import TextureFormat from "./gpu/TextureFormat";
import SamplerState from "./gpu/SamplerState";
import { TRANSMITTANCE_LUT_SIZE, ATMOSPHERE_BOTTOM_RADIUS_KM, ATMOSPHERE_TOP_RADIUS_KM,
         AERIAL_PERSPECTIVE_LAYERS, AERIAL_PERSPECTIVE_LAYERS_SPACE } from "./ShaderConstants";
import Material from "./Material";
import GeoMath, { Vector3, Matrix } from "./GeoMath";
import Viewer from "./Viewer";
import GLEnv from "./GLEnv";
import PerformanceMonitor from "./PerformanceMonitor";

import RenderPass from "./gpu/RenderPass";
import RenderPipeline from "./gpu/RenderPipeline";
import UniformBufferFormat from "./gpu/UniformBufferFormat";
import PipelineOptionCache from "./gpu/PipelineOptionCache";
import DrawPass from "./DrawPass";
import PostProcessQuad from "./PostProcessQuad";
import AtmosphereLutQuad from "./AtmosphereLutQuad";
import TransmittanceLutPipeline from "./TransmittanceLutPipeline";
import MultiScatteringLutPipeline from "./MultiScatteringLutPipeline";
import SkyViewLutPipeline from "./SkyViewLutPipeline";
import AerialPerspectiveLutPipeline from "./AerialPerspectiveLutPipeline";
import * as AtmosphereLighting from "./AtmosphereLighting";


/** `*LutPipeline.option` の形。{@link AtmosphereLUT._lutOption} のキーになる */
type LutOptionFactory = ( pass: RenderPass ) => RenderPipeline.Option;


/** LUT を読むパスの、テクスチャの名前からユニット番号。パイプラインと同じレイアウトの並びから取得する */
const MULTI_SCATTERING_UNITS = RenderPipeline.textureUnits(
    AtmosphereLutQuad.layoutsOf( "atmosphere_multi_scattering_lut", MultiScatteringLutPipeline.DRAW_BINDINGS ) );
const SKY_VIEW_UNITS = RenderPipeline.textureUnits(
    AtmosphereLutQuad.layoutsOf( "atmosphere_skyview_lut", SkyViewLutPipeline.DRAW_BINDINGS ) );
const AERIAL_PERSPECTIVE_UNITS = RenderPipeline.textureUnits(
    AtmosphereLutQuad.layoutsOf( "atmosphere_aerial_perspective_lut", AerialPerspectiveLutPipeline.DRAW_BINDINGS ) );

const UNIT_MULTI_SCATTERING_TRANSMITTANCE      = MULTI_SCATTERING_UNITS.require( "u_transmittance_lut" );
const UNIT_SKY_VIEW_TRANSMITTANCE              = SKY_VIEW_UNITS.require( "u_transmittance_lut" );
const UNIT_SKY_VIEW_MULTI_SCATTERING           = SKY_VIEW_UNITS.require( "u_multi_scattering_lut" );
const UNIT_AERIAL_PERSPECTIVE_TRANSMITTANCE    = AERIAL_PERSPECTIVE_UNITS.require( "u_transmittance_lut" );
const UNIT_AERIAL_PERSPECTIVE_MULTI_SCATTERING = AERIAL_PERSPECTIVE_UNITS.require( "u_multi_scattering_lut" );


/**
 * 大気散乱 LUT を生成・管理するクラス。
 * Hillaire 2020 (EGSR) "A Scalable and Production Ready Sky and Atmosphere
 * Rendering Technique" 準拠。LUT 内部はすべて km 単位で処理する。
 *
 * - Transmittance LUT (256 × 64): T(view → top), Bruneton 2017 非線形 (lut_u, lut_v) パラメタ。
 *   lut_u = x_μ, lut_v = x_r (論文 Table 4 記法)。
 * - Multi-Scattering LUT (32 × 32): Ψ_ms = L₂ / (1 - f_ms), Fibonacci 球面サンプル。
 * - Sky-View LUT (192 × 108): カメラ basis に対する uniform azimuth + 非線形 horizon。
 * - Aerial Perspective LUT (32 layer × 32 × 32, 横タイルアトラス): squared depth distribution。
 *
 * @internal
 */
class AtmosphereLUT {

    constructor( viewer: Viewer )
    {
        this._viewer = viewer;
        this._glenv = viewer.glenv;

        // LUT の fp16 (RGBA16F) FBO はここでは確保しない。環境シェーダー OFF や
        // 品質 minimal/low では焼かれない LUT があり (AP は minimal/low で不生成、
        // SkyView は消費者が居ないフレームで不生成)、init 時に一括確保すると
        // 使われない fp16 テクスチャが常駐する。各 bake の入口で遅延確保する
        // (_ensure*FrameBuffer)。宇宙用 AP と精細アトラスも同じく遅延確保する。

        this._transmittance_material      = new PostProcessQuad.QuadMaterial( this._glenv );
        this._multi_scattering_material   = new PostProcessQuad.QuadMaterial( this._glenv );
        this._skyview_material            = new PostProcessQuad.QuadMaterial( this._glenv );
        this._aerial_perspective_material = new PostProcessQuad.QuadMaterial( this._glenv );

        this._transmittance_dirty    = true;
        this._multi_scattering_dirty = true;

        this._quad      = new PostProcessQuad.QuadGeometry( this._glenv.device );
        this._quad_draw = new PostProcessQuad.QuadDrawSource( this._quad );
        this._lut_pass  = new DrawPass( this._glenv );
    }


    dispose(): void
    {
        this._transmittance_frame_buffer?.dispose();
        this._multi_scattering_frame_buffer?.dispose();
        this._skyview_frame_buffer?.dispose();
        this._moon_skyview_frame_buffer?.dispose();
        this._ap_fbo_ground?.dispose();
        this._ap_fbo_space?.dispose();
        this._ap_fbo_space_refined?.dispose();
        this._transmittance_material.dispose();
        this._multi_scattering_material.dispose();
        this._skyview_material.dispose();
        this._aerial_perspective_material.dispose();

        this._quad.destroy();
    }


    /**
     * Transmittance / Multi-Scattering LUT を dirty フラグに応じて更新する（軽量・パラメータ変更時のみ）。
     *
     * SkyView / Moon SkyView / 空気遠近 (このクラスの他の bake) と異なり、太陽の大気減光が
     * この2枚だけを sky/ground の可視性と無関係に読むため、
     * 消費者ゲート ({@link Atmosphere["_hasLUTConsumer"]}) の外側から独立に呼べるようにする。
     *
     * @internal
     */
    updateStaticLUT(): void
    {
        this._syncLUTParameters();
        this._updateTransmittanceLUT();
        this._updateMultiScatteringLUT();
    }


    updateSkyViewLUTWithMatrix( view_to_gocs: Matrix, fov_diag_radians: number, aspect: number ): void
    {
        // AP 最大距離はカメラ半径で決まる (computeAerialDistanceM) ので、それを読む
        // _syncLUTParameters より先にこのフレームの値を確定させる。_view_height_km は
        // _updateCameraBasis が後から書くため、この時点では 1 フレーム古い。
        this._ap_camera_radius_km = Math.sqrt(
            view_to_gocs[12] * view_to_gocs[12] +
            view_to_gocs[13] * view_to_gocs[13] +
            view_to_gocs[14] * view_to_gocs[14] ) * 0.001;

        this._syncLUTParameters();

        // AP プロファイル (地上/宇宙) の切替。切替時は atlas 内容が無効になるので
        // 動的 LUT 更新を強制する。
        const ap_profile_changed = this._syncAerialProfile();

        const need_dynamic_lut_update = ap_profile_changed
            || this._needsDynamicLUTUpdate( view_to_gocs, fov_diag_radians, aspect );
        if ( !need_dynamic_lut_update || ( !ap_profile_changed && !this._canUpdateDynamicLUTThisFrame() ) ) {
            this._updateTransmittanceLUT();
            this._updateMultiScatteringLUT();
            this._debug_stats.skyview_ms = 0.0;
            this._debug_stats.aerial_ms  = 0.0;
            // 完全静止 (更新不要) の間も、宇宙・静止時の精細アトラスが未完成なら
            // 1 グループ/フレームで構築を続ける (静止ビューこそ縞が見える場面のため)。
            // カメラ・パラメータが全量ベイク時から不変であることは
            // _canPartialAerialUpdate が保証する。
            if ( this._aerial_generation_enabled && this._ap_space_profile &&
                 !this._ap_consume_refined &&
                 this._canPartialAerialUpdate( view_to_gocs, fov_diag_radians, aspect, false ) ) {
                this._drawAerialPerspectiveLUT( fov_diag_radians, aspect, true );
            }
            this._debug_stats.total_ms   = this._debug_stats.transmittance_ms
                                         + this._debug_stats.multi_scattering_ms;
            this._debug_stats.skipped_dynamic_frames += 1;
            this._debug_stats.frame_index += 1;
            return;
        }

        // 部分更新可否は _rememberDynamicLUTState で状態が上書きされる前に判定する
        const ap_partial = this._canPartialAerialUpdate( view_to_gocs, fov_diag_radians, aspect, ap_profile_changed );

        for ( let i = 0; i < 16; i++ ) this._cached_view_to_gocs[i] = view_to_gocs[i];

        // Sky-View の方位基準 (_local_forward) は計算した時点で凍結され、消費側も同じ値を
        // 読むので、Sky-View はカメラの回転に対して不変。回転・fov だけが理由なら AP だけ
        // 計算する。基準を動かすと計算し直していない Sky-View と消費側がずれるので
        // _updateCameraBasis も呼ばない (AP のカメラ位置の古さはしきい値未満に収まる)。
        if ( !ap_profile_changed && !this._needsSkyViewUpdate( view_to_gocs ) ) {
            this._updateTransmittanceLUT();
            this._updateMultiScatteringLUT();
            this._debug_stats.skyview_ms = 0.0;
            this._debug_stats.skyview_reused_frames += 1;
            if ( this._aerial_generation_enabled ) {
                this._drawAerialPerspectiveLUT( fov_diag_radians, aspect, ap_partial );
            }
            else {
                this._debug_stats.aerial_ms = 0.0;
            }
            this._rememberDynamicLUTState( view_to_gocs, fov_diag_radians, aspect );
            this._last_dynamic_lut_update_frame = this._debug_stats.frame_index;
            this._debug_stats.frame_index += 1;
            return;
        }

        this._updateCameraBasis( view_to_gocs );
        this._updateTransmittanceLUT();
        this._updateMultiScatteringLUT();
        this._drawSkyViewLUT();
        this._drawMoonSkyViewLUT();
        this._rememberSkyViewState( view_to_gocs );
        this._sky_view_generation = ++AtmosphereLUT._sky_view_generations;
        if ( !this._aerial_generation_enabled ) {
            // AP を誰も消費しない設定 (minimal / low / blend=0) では生成自体をスキップ。
            // 有効化への遷移は dynamic signature の変化で検出され、次の更新で再生成される。
            this._debug_stats.aerial_ms = 0.0;
            // total_ms は計測有効時のみ更新する (無効時は per-pass 値が古いままのため、
            // 合算すると stale な値を毎フレーム書き込んでしまう。_drawAerialPerspectiveLUT
            // 側の measure_performance ガードと同じ扱い)。
            if ( this._viewer.performance_monitor.enabled ) {
                this._debug_stats.total_ms = this._debug_stats.transmittance_ms
                                           + this._debug_stats.multi_scattering_ms
                                           + this._debug_stats.skyview_ms;
            }
        }
        else {
            this._drawAerialPerspectiveLUT( fov_diag_radians, aspect, ap_partial );
        }
        this._rememberDynamicLUTState( view_to_gocs, fov_diag_radians, aspect );
        this._last_dynamic_lut_update_frame = this._debug_stats.frame_index;
        this._debug_stats.frame_index += 1;
    }


    // 未ベイクの LUT は FBO 自体が無い (遅延確保) ため null を返す。消費側は
    // null を「LUT 無し」として扱い、フォールバック値で描画する。
    getTransmittanceLUTTexture(): GpuTexture | null
    {
        return AtmosphereLUT._colorTextureOf( this._transmittance_frame_buffer );
    }


    /** 多重散乱 LUT のテクスチャ。未ベイクなら `null` */
    getMultiScatteringLUTTexture(): GpuTexture | null
    {
        return AtmosphereLUT._colorTextureOf( this._multi_scattering_frame_buffer );
    }


    /** 空の見え方 LUT のテクスチャ。未ベイクなら `null` */
    getSkyViewLUTTexture(): GpuTexture | null
    {
        return AtmosphereLUT._colorTextureOf( this._skyview_frame_buffer );
    }


    /** 月用の空の見え方 LUT のテクスチャ。未ベイクなら `null` */
    getMoonSkyViewLUTTexture(): GpuTexture | null
    {
        return AtmosphereLUT._colorTextureOf( this._moon_skyview_frame_buffer );
    }


    /** Sky-View LUT の更新世代番号 (LUT を作り直しても戻らない単調増加の通し番号)。大気から焼く環境マップは、これが変わったときだけ焼き直せばよい @internal */
    get sky_view_generation(): number { return this._sky_view_generation; }


    /**
     * 受光側が読む LUT (空気遠近・透過率・多重散乱) の更新世代番号
     *
     * LUT を作り直すたびに進み、戻らない。散乱の係数を変えたときのように、大気の光の値が変わらなくても進む
     *
     * @internal
     */
    get receiver_generation(): number { return this._receiver_generation; }


    /** 月の SkyView LUT が黒のままか (月光の寄与がゼロ)。読む側が引くのを省ける @internal */
    get moon_sky_view_lut_black(): boolean { return this._moon_skyview_lut_black || !this._moon_skyview_frame_buffer; }


    /** 空気遠近 LUT のテクスチャ。未ベイクなら `null` */
    getAerialPerspectiveLUTTexture(): GpuTexture | null
    {
        // 静止時に精細アトラスが完成していればそちらを消費する
        const fbo = ( this._ap_consume_refined && this._ap_fbo_space_refined )
                  ? this._ap_fbo_space_refined
                  : this._aerial_perspective_frame_buffer;
        return AtmosphereLUT._colorTextureOf( fbo );
    }


    private static _colorTextureOf( fbo: FrameBuffer | undefined ): GpuTexture | null
    {
        return fbo?.colorTexture() ?? null;
    }


    /**
     * Transmittance LUT の FBO を (未確保なら確保して) 返す。
     * @internal
     */
    private _ensureTransmittanceFrameBuffer(): FrameBuffer
    {
        return this._transmittance_frame_buffer ??= new FrameBuffer(
            this._glenv,
            AtmosphereLUT.TRANSMITTANCE_WIDTH,
            AtmosphereLUT.TRANSMITTANCE_HEIGHT,
            { color_containers: [this._createRGBA16FColorTexture()] }
        );
    }


    /**
     * Multi-Scattering LUT の FBO を (未確保なら確保して) 返す。
     */
    private _ensureMultiScatteringFrameBuffer(): FrameBuffer
    {
        return this._multi_scattering_frame_buffer ??= new FrameBuffer(
            this._glenv,
            AtmosphereLUT.MULTI_SCATTERING_WIDTH,
            AtmosphereLUT.MULTI_SCATTERING_HEIGHT,
            { color_containers: [this._createRGBA16FColorTexture()] }
        );
    }


    /**
     * Sky-View LUT の FBO を (未確保なら確保して) 返す。
     */
    private _ensureSkyViewFrameBuffer(): FrameBuffer
    {
        return this._skyview_frame_buffer ??= new FrameBuffer(
            this._glenv,
            AtmosphereLUT.SKYVIEW_WIDTH,
            AtmosphereLUT.SKYVIEW_HEIGHT,
            { color_containers: [this._createSkyViewColorTexture()] }
        );
    }


    /**
     * 月の Sky-View LUT の FBO を (未確保なら確保して) 返す。
     *
     * 太陽用と同じ生成器 (skyview_material) を、光源方向 = 月方向・照度 = 月照度で
     * 評価して別テクスチャに焼く。夜空の月光散乱 (月暈) 用。
     */
    private _ensureMoonSkyViewFrameBuffer(): FrameBuffer
    {
        return this._moon_skyview_frame_buffer ??= new FrameBuffer(
            this._glenv,
            AtmosphereLUT.SKYVIEW_WIDTH,
            AtmosphereLUT.SKYVIEW_HEIGHT,
            { color_containers: [this._createSkyViewColorTexture()] }
        );
    }


    /**
     * 地上プロファイル用 AP アトラスの FBO を (未確保なら確保して) 返す。
     */
    private _ensureAerialGroundFrameBuffer(): FrameBuffer
    {
        return this._ap_fbo_ground ??= this._createAerialPerspectiveFrameBuffer();
    }


    /**
     * 現在のプロファイルで消費する AP アトラスの FBO を (未確保なら確保して) 返す。
     * 宇宙プロファイルへは `_syncAerialProfile` が切り替える。
     */
    private _ensureActiveAerialFrameBuffer(): FrameBuffer
    {
        return this._aerial_perspective_frame_buffer ??= this._ap_space_profile
            ? ( this._ap_fbo_space ??= this._createAerialPerspectiveFrameBuffer() )
            : this._ensureAerialGroundFrameBuffer();
    }


    /**
     * AP アトラスの FBO (地上・宇宙・宇宙の精細) をすべて解放する。
     *
     * AP を誰もサンプルしなくなった (品質を下げた・blend 0・地表の大気表現 OFF・
     * 環境 OFF) ときに呼ぶ。宇宙の精細アトラスまで持つと fp16 で 15 MB を超える。
     * 再び有効になったときは署名の変化で全量ベイクが走り、そこで確保し直す。
     *
     * @internal
     */
    releaseAerialPerspectiveBuffers(): void
    {
        if ( !this._ap_fbo_ground && !this._ap_fbo_space && !this._ap_fbo_space_refined ) return;
        this._ap_fbo_ground?.dispose();
        this._ap_fbo_space?.dispose();
        this._ap_fbo_space_refined?.dispose();
        this._ap_fbo_ground = undefined;
        this._ap_fbo_space = undefined;
        this._ap_fbo_space_refined = undefined;
        this._aerial_perspective_frame_buffer = undefined;
        this._ap_atlas_full_valid = false;
        this._ap_consume_refined = false;
        this._ap_refined_built_groups = 0;
        // 環境 OFF の経路は署名を更新せずに解放するので、署名が変わらなくても次の更新で計算し直させる。
        this._has_dynamic_lut_state = false;
    }


    getDebugStats(): AtmosphereLUT.DebugStats
    {
        return { ...this._debug_stats };
    }


    private _createRGBA16FColorTexture()
    {
        return {
            type: FrameBuffer.ContainerType.TEXTURE,
            option: {
                format: TextureFormat.Format.RGBA16F,
                sampler: SamplerState.LINEAR_CLAMP,
            },
        };
    }


    /**
     * Sky-View LUT 用のカラーテクスチャ。
     *
     * 横 (u) はカメラ basis に対する方位で、u=0 と u=1 が方位 ∓π（カメラ後方）として
     * 一周してつながる。CLAMP_TO_EDGE では端の 2 テクセル (0 と W-1) の間が補間されず、
     * カメラ後方の方位に段差が残る。S 軸だけ REPEAT にすると u<0.5/W と u>1-0.5/W の
     * 参照が反対側の端へ回り込み、継ぎ目が連続になる。縦 (v) は天頂〜天底で
     * 周期性が無いので CLAMP_TO_EDGE のまま。
     */
    private _createSkyViewColorTexture()
    {
        const container = this._createRGBA16FColorTexture();
        return {
            ...container,
            option: { ...container.option,
                      sampler: SamplerState.LINEAR_CLAMP.with( { address_u: SamplerState.AddressMode.REPEAT } ) },
        };
    }


    /**
     * 現在の AP プロファイル (layer 数 / tile 解像度) で atlas FBO を生成する。
     */
    private _createAerialPerspectiveFrameBuffer( layers: number = this._ap_layer_count,
                                                  tile: number = this._ap_tile_size,
                                                  cols: number = this._ap_cols ): FrameBuffer
    {
        const block = tile + 2 * AtmosphereLUT.AERIAL_PERSPECTIVE_PAD;
        const rows  = layers / cols;
        return new FrameBuffer(
            this._glenv,
            cols * block,
            rows * block,
            { color_containers: [this._createRGBA16FColorTexture()] }
        );
    }


    /**
     * カメラ高度に応じて AP atlas のプロファイルを切り替える。
     *
     * 宇宙視点では地表 disk 全面が AP の消費対象になるが、地上向けの
     * 32 layer × 32×32 ではスクリーン方向 / 深度方向とも解像度不足で、
     * disk に同心縞・パッチ状のアーティファクトが出る。大気上端より十分高い視点では
     * 96 layer × 64×64 に引き上げる。境界はヒステリシス付き (頻繁な
     * FBO 再生成を防ぐ)。low プリセットは AP 合成自体をスキップするため
     * 地上プロファイルのまま。
     *
     * ここで切り替えるのは atlas の解像度だけで、AP 最大距離 (物理量) は含まない。
     * 距離までヒステリシス付きのこのフラグに束ねると、同じ高度の絵が到達経路で
     * 変わる (`computeAerialDistanceM` 参照)。
     *
     * @returns プロファイルが切り替わったら true (atlas 再描画が必要)
     */
    private _syncAerialProfile(): boolean
    {
        const cam_h_km = this._ap_camera_radius_km;

        // ヒステリシス: 上端 +50 km で宇宙プロファイルへ、+10 km を下回ったら地上へ。
        const enter_km = this._top_radius_km + 50.0;
        const exit_km  = this._top_radius_km + 10.0;
        let want_space = this._ap_space_profile
                       ? ( cam_h_km > exit_km )
                       : ( cam_h_km > enter_km );
        if ( this._viewer.atmosphere?.quality_features.aerial_space_profile === false ) {
            want_space = false;
        }

        if ( want_space === this._ap_space_profile ) return false;

        this._ap_space_profile = want_space;
        this._ap_layer_count = want_space
            ? AtmosphereLUT.AERIAL_PERSPECTIVE_LAYERS_SPACE
            : AtmosphereLUT.AERIAL_PERSPECTIVE_LAYERS;
        this._ap_tile_size = want_space
            ? AtmosphereLUT.AERIAL_PERSPECTIVE_TILE_SPACE
            : AtmosphereLUT.AERIAL_PERSPECTIVE_TILE_W;
        this._ap_cols = want_space
            ? AtmosphereLUT.AERIAL_PERSPECTIVE_COLS_SPACE
            : AtmosphereLUT.AERIAL_PERSPECTIVE_COLS;

        // プロファイル切替で精細アトラスは無効 (地上に降りたら 64² 経路も使わない)
        this._ap_consume_refined = false;
        this._ap_refined_built_groups = 0;

        // FBO は dispose せず両プロファイル分を保持する (再生成によるフレームヒッチ防止)。
        // 宇宙用は初回到達時に lazy 生成。追加メモリは fp16 で 64² 計 ~3.3 MB
        // (+ 静止時precision用 128² ~13 MB、これも lazy)。
        // 確保は AP を計算するとき (_ensureActiveAerialFrameBuffer) に行う。AP を生成しない
        // 設定のままプロファイルを跨いでも確保しない。
        this._aerial_perspective_frame_buffer = want_space ? this._ap_fbo_space : this._ap_fbo_ground;
        return true;
    }


    /**
     * AP 最大距離のポリシーを計算する (純関数、テスト対象)。
     *
     * - カメラが大気殻の中 (entry ≈ camera): ユーザー設定の飽和距離をそのまま使う。
     *   これを超えた遠景は最終スライスに飽和する
     *   (= setAerialPerspectiveDistance の意味論)。
     * - カメラが大気殻の外 (entry = 大気上端): 大気弦長 × 1.05 を下限にする。limb 越しの
     *   路長全体をスライスに分布させないとバンディングが再発するため、ユーザー値では不足する。
     *
     * 判定はカメラ半径だけで決まる物理条件で、AP アトラスの解像度プロファイル
     * (`_syncAerialProfile` のヒステリシス付きフラグ) からは独立させている。両者を
     * 束ねると同じ高度・同じ構図の絵が到達経路で変わる。消費側
     * (`atmosphere_ground.glsl` の `t_into`) も `cam_dot_cam > top_sq` という
     * 同じ物理条件で分岐している。
     *
     * 殻上端で距離が不連続に 6.6 倍になるのを避けるため、上端の下側
     * {@link AERIAL_DISTANCE_FADE_KM} の帯で smoothstep 補間する。
     *
     * @param user_distance_m  ユーザー設定の飽和距離 [m]
     * @param camera_radius_km 地心からのカメラ距離 [km]
     * @param bottom_radius_km 大気下端半径 [km]
     * @param top_radius_km    大気上端半径 [km]
     */
    static computeAerialDistanceM( user_distance_m: number, camera_radius_km: number,
                                   bottom_radius_km: number, top_radius_km: number ): number
    {
        const atmo_chord_km = 2.0 * Math.sqrt( Math.max( 0.0,
            top_radius_km * top_radius_km - bottom_radius_km * bottom_radius_km ) );
        const outside_m = Math.max( user_distance_m, atmo_chord_km * 1000.0 * 1.05 );  // 5% margin

        if ( camera_radius_km >= top_radius_km ) return outside_m;

        // 大気が薄い設定でも帯が地表を割らないよう clamp。
        const fade_km = Math.min( AtmosphereLUT.AERIAL_DISTANCE_FADE_KM,
                                  Math.max( 0.0, top_radius_km - bottom_radius_km ) );
        const fade_bottom_km = top_radius_km - fade_km;
        if ( camera_radius_km <= fade_bottom_km ) return user_distance_m;

        const x = ( camera_radius_km - fade_bottom_km ) / fade_km;
        return user_distance_m + ( outside_m - user_distance_m ) * x * x * ( 3.0 - 2.0 * x );
    }


    /**
     * AP 最大距離を現在のカメラ半径に応じて確定する。カメラ半径 (`_ap_camera_radius_km`)
     * が確定した後の `_syncLUTParameters` から毎フレーム呼ばれる。値の変化は
     * `_dynamic_lut_signature` 経由で AP 再ベイクを誘発する。
     */
    private _resolveAerialDistanceM(): void
    {
        // fade 帯では距離が高度に連続依存するので、カメラ半径をそのまま渡すと
        // 0.1 mm のドリフトでも署名 (signature[9]) が動き、動的 LUT のスキップ判定
        // (_needsDynamicLUTUpdate) が二度と成立しなくなる。カメラ移動しきい値
        // (AP を消費する品質で最大 10 m) 以上の幅で量子化し、距離由来の再ベイクを
        // カメラ由来の再ベイクの部分集合にする。量子化の段差は最大距離の 1e-3 で
        // 知覚されない。
        const q_km = AtmosphereLUT.AERIAL_DISTANCE_QUANTUM_M * 0.001;
        const radius_km = Math.round( this._ap_camera_radius_km / q_km ) * q_km;

        this._lut_aerial_distance_m = AtmosphereLUT.computeAerialDistanceM(
            this._ap_user_aerial_distance_m, radius_km,
            this._bottom_radius_km, this._top_radius_km );
    }


    /**
     * パイプラインのディスクリプタ
     *
     * @param build - ディスクリプタを作る関数。これ自身がバリアントのキーになる
     * @param pass  - 描画先
     */
    private _lutOption( build: LutOptionFactory, pass: RenderPass ): RenderPipeline.Option
    {
        return PipelineOptionCache.get( build, pass, AtmosphereLutQuad.BAKE_STATE, build );
    }


    /**
     * LUT を 1 枚ベイクする
     *
     * WebGPU にはフレーム途中のクリアが無いので、`gl.clear` はパス開始時の `loadOp` で表す。
     * ビューポートは描画先の寸法から決まるので `gl.viewport` も要らない。
     *
     * @param pass          - 描画先のパス。クリアするかはこのパスの `loadOp` で決まる
     * @param option        - パイプラインのディスクリプタ
     * @param uniforms      - 描画ごとの uniform の並び
     * @param fbo           - 描画先
     * @param material      - uniform とテクスチャの格納先
     * @param setParameters - 値をマテリアルへ送る処理
     * @param scissor       - 描く範囲。`null` なら描画先の全面
     */
    private _encodeLut( pass:          RenderPass,
                        option:        RenderPipeline.Option,
                        uniforms:      UniformBufferFormat,
                        fbo:           FrameBuffer,
                        material:      Material,
                        setParameters: () => void,
                        scissor:       { x: number, y: number, width: number, height: number } | null = null ): void
    {
        const draw = this._quad_draw;
        draw.send = setParameters;
        this._lut_pass.run( pass, fbo.targets, encoder => {
            if ( scissor !== null ) {
                encoder.setScissorRect( scissor.x, scissor.y, scissor.width, scissor.height );
            }
            this._lut_pass.recorder.encode( encoder, material, option, uniforms, draw );
        } );
    }


    /**
     * UI スライダー値 → 物理パラメタ (Hillaire 論文 Table 1, km 単位)。
     *
     * 既定値 `g_kr=0.0025`, `g_km=0.001`
     * を「論文デフォルト = 1.0」に正規化することで、UI スライダー値から
     * 物理的に正しい LUT を生成する。密度分布と大気高度は一般的な
     * sky-atmosphere renderer の Distribution / Atmosphere Height に相当する
     * Mapray 独自パラメータとして扱う。
     */
    private _syncLUTParameters(): void
    {
        const atmosphere = this._viewer.atmosphere;
        if ( !atmosphere ) return;
        const params = atmosphere.parameters;
        const defaults = atmosphere.__default_parameters;

        // Slider → multiplier
        // 散乱係数が負だと散乱光が負になる (指数トーンマップのガンマで NaN)。
        const rayleigh_mul = Math.max( 0.0001, atmosphere.__guardRenderValue(
            "Atmosphere.setGroundRayleigh()", "the Rayleigh scattering scale",
            params.g_kr / 0.0025, defaults.g_kr / 0.0025, 0.0 ) );
        const mie_mul      = Math.max( 0.0001, atmosphere.__guardRenderValue(
            "Atmosphere.setGroundMie()", "the Mie scattering scale",
            params.g_km / 0.001, defaults.g_km / 0.001, 0.0 ) );
        const sun_lum      = AtmosphereLighting.resolveSunIlluminance( this._viewer );
        // 公開 API の距離系は m。LUT の内部計算・uniform は km のままなので、
        // この入力境界だけで換算する (内部表現は不変)。
        // 厚みが負だと透過率 LUT の sqrt( top² - bottom² ) が NaN になる。
        // 厚みが float32 に収まっても、大気の外での空気遠近の最大距離 (computeAerialDistanceM の弦長) が
        // u_aerial_distance で溢れることがあるので、その値でも判定する。
        const height_km = params.atmosphere_height / 1000.0;
        const outside_distance_m = AtmosphereLUT.computeAerialDistanceM(
            0.0, Infinity, AtmosphereLUT.BOTTOM_RADIUS_KM, AtmosphereLUT.BOTTOM_RADIUS_KM + height_km );
        const atmosphere_height = atmosphere.__guardRenderValue(
            "Atmosphere.setAtmosphereHeight()", "the atmosphere height (km)",
            height_km, defaults.atmosphere_height / 1000.0, 0.0, Infinity,
            Number.isFinite( Math.fround( height_km ) ) && Number.isFinite( Math.fround( outside_distance_m ) ) );

        this._bottom_radius_km = AtmosphereLUT.BOTTOM_RADIUS_KM;
        this._top_radius_km = this._bottom_radius_km + atmosphere_height;

        // Rayleigh/Mie 既定散乱係数 (km^-1, Hillaire 論文 Section 4)
        // density_scale は密度分布 density(h) = exp(density_scale · h) の指数係数。
        // 高度とともに減衰するので符号は負で、絶対値の逆数がスケールハイト (km)。
        this._lut_rayleigh_scattering[0] = 0.005802 * rayleigh_mul;
        this._lut_rayleigh_scattering[1] = 0.013558 * rayleigh_mul;
        this._lut_rayleigh_scattering[2] = 0.033100 * rayleigh_mul;
        // 分布高度 0 では係数が無限大になり、高度 0 で 0 × 無限大 = NaN になる。
        this._lut_rayleigh_density_scale = atmosphere.__guardRenderValue(
            "Atmosphere.setRayleighDistribution()", "the Rayleigh density exponent (1/km)",
            -1000.0 / params.rayleigh_distribution,
            -1000.0 / defaults.rayleigh_distribution );

        this._lut_mie_scattering[0] = 0.003996 * mie_mul;
        this._lut_mie_scattering[1] = 0.003996 * mie_mul;
        this._lut_mie_scattering[2] = 0.003996 * mie_mul;
        this._lut_mie_extinction[0] = 0.004440 * mie_mul;
        this._lut_mie_extinction[1] = 0.004440 * mie_mul;
        this._lut_mie_extinction[2] = 0.004440 * mie_mul;
        this._lut_mie_density_scale = atmosphere.__guardRenderValue(
            "Atmosphere.setMieDistribution()", "the Mie density exponent (1/km)",
            -1000.0 / params.mie_distribution,
            -1000.0 / defaults.mie_distribution );

        // 既定の ozone 吸収係数 (Hillaire 論文 Section 4)
        this._lut_absorption_extinction[0] = 0.000650;
        this._lut_absorption_extinction[1] = 0.001881;
        this._lut_absorption_extinction[2] = 0.000085;

        // 再ベイク判定用の署名。項ごとに重みを掛けた値を「並べて」保持し、比較は
        // 要素単位で行う (AtmosphereLUT._signatureChanged)。1 本のスカラーへ合算すると
        // 2 つのパラメータを逆方向へ同時に動かしたときに変化が相殺し、再ベイクを
        // 取りこぼす。重みは項ごとの検出感度 (SIGNATURE_EPSILON / 重み が最小検出量)
        // を揃えるためのもので、合算はしない。
        const signature = this._dynamic_lut_signature;
        signature[0] = this._lut_rayleigh_scattering[0] * 31.0;
        signature[1] = this._lut_mie_extinction[0]      * 17.0;
        signature[2] = this._lut_rayleigh_density_scale * 7.0;
        signature[3] = this._lut_mie_density_scale      * 5.0;
        signature[4] = this._top_radius_km              * 0.001;
        if ( AtmosphereLUT._signatureChanged( signature, this._last_extinction_signature,
                                              AtmosphereLUT.EXTINCTION_SIGNATURE_LENGTH ) ) {
            this._transmittance_dirty    = true;
            this._multi_scattering_dirty = true;
            AtmosphereLUT._copySignature( signature, this._last_extinction_signature,
                                          AtmosphereLUT.EXTINCTION_SIGNATURE_LENGTH );
        }

        // multi_scattering_factor は consumer 側 (SkyView/AP/地表) で適用されるため、
        // 値変更で MS LUT の再構築は不要。
        this._lut_multi_scattering_factor = atmosphere.getMultiScatteringFactorPhysical();

        this._lut_sun_illuminance   = sun_lum;
        // 月照度は太陽照度と同一スケール (地表シェーダで同じ単位で加算)。月 SkyView LUT に
        // 渡す。moon 未設定時は 0 (月暈なし)。
        // 太陽仰角で連続に下がる実効値なので、そのまま署名に入れると薄明の間は太陽が
        // しきい値未満しか動かなくても毎フレーム署名が動き、stride も AP の部分更新も
        // 効かず全量ベイクが続く。対数で量子化し、LUT の計算と署名の両方に使う。
        this._lut_moon_illuminance  = AtmosphereLUT.quantizeIlluminance(
            AtmosphereLighting.resolveMoonIlluminance( this._viewer ) );
        this._lut_mie_phase_g       = atmosphere.__getMiePhaseG();

        // AP LUT の layer i は atmosphere entry を起点とした路長。
        // カメラ起点だと宇宙視点で squared depth が潰れバンディングする。
        // 最大距離のポリシーは computeAerialDistanceM 参照 (殻の中: ユーザー値 / 外: 弦長下限)。
        this._ap_user_aerial_distance_m = atmosphere.__getAerialPerspectiveDistance();
        this._resolveAerialDistanceM();

        // 計算量と再描画の閾値は品質の表 (Atmosphere.quality_features) から写す。
        const features = atmosphere.quality_features;
        this._skyview_step_count = features.skyview_step_count;
        this._aerial_step_count  = features.aerial_step_count;
        this._dynamic_lut_frame_stride = features.dynamic_lut_frame_stride;
        this._dynamic_cam_move_threshold_m    = features.dynamic_cam_move_threshold_m;
        this._dynamic_cam_angle_threshold_cos = features.dynamic_cam_angle_threshold_cos;
        this._dynamic_sun_angle_threshold_cos = features.dynamic_sun_angle_threshold_cos;

        // AP LUT は消費されるときだけ生成する (minimal / low / blend=0 / 地表の大気表現 OFF では
        // 誰もサンプルしないため生成自体をスキップ)。有効化への遷移は下の dynamic
        // signature の変化で検出され、次の動的更新で AP が再生成される。
        this._aerial_generation_enabled = atmosphere.isAerialPerspectiveSampled();
        if ( !this._aerial_generation_enabled ) {
            this.releaseAerialPerspectiveBuffers();
        }

        this._debug_stats.skyview_step_count = this._skyview_step_count;
        this._debug_stats.aerial_step_count  = this._aerial_generation_enabled ? this._aerial_step_count : 0;
        this._debug_stats.dynamic_lut_frame_stride = this._dynamic_lut_frame_stride;

        // 動的 LUT は消費側の物理パラメータにも依存するため、消散係数の署名 (先頭 5 要素)
        // に続けて残りの項を書き込み、全体を動的 LUT の署名として扱う。AP 生成有効フラグも
        // 含め、無効→有効への遷移 (preset/blend 変更) でスキップしていた AP LUT が
        // 確実に再生成されるようにする。
        signature[5]  = this._lut_sun_illuminance         * 41.0;
        signature[6]  = this._lut_moon_illuminance        * 43.0;
        signature[7]  = this._lut_mie_phase_g             * 37.0;
        signature[8]  = this._lut_multi_scattering_factor * 29.0;
        signature[9]  = this._lut_aerial_distance_m       * 0.00013;
        signature[10] = this._skyview_step_count          * 0.017;
        signature[11] = this._aerial_step_count           * 0.019;
        signature[12] = this._dynamic_lut_frame_stride    * 0.023;
        signature[13] = this._aerial_generation_enabled ? 0.31 : 0.0;
    }


    /**
     * この更新を AP アトラスの部分更新 (1/AERIAL_PERSPECTIVE_PARTIAL_GROUPS ずつ) で
     * 済ませてよいかを判定する。
     *
     * 条件: アトラス全面が最後の全量ベイクの状態で有効で、カメラ・fov・LUT パラメータが
     * その全量ベイク時から実質不変 (= 更新理由が太陽/月の小さな動きだけ)、かつ
     * フレーム間の太陽/月ステップが _AP_PARTIAL_STEP_COS 以内であること。
     * カメラ基準を「前フレーム」でなく「最後の全量ベイク」に取るのは、しきい値未満の
     * ドリフトが周回をまたいで蓄積し、アトラス内に複数のカメラ状態が混在するのを防ぐため。
     */
    private _canPartialAerialUpdate( view_to_gocs: Matrix, fov_diag_radians: number, aspect: number, ap_profile_changed: boolean ): boolean
    {
        if ( ap_profile_changed || !this._ap_atlas_full_valid || !this._has_dynamic_lut_state ) {
            return false;
        }
        if ( AtmosphereLUT._signatureChanged( this._dynamic_lut_signature, this._ap_full_lut_signature ) ) {
            return false;
        }
        if ( Math.abs( this._ap_full_fov_diag_radians - fov_diag_radians ) > 1e-5 ||
             Math.abs( this._ap_full_aspect - aspect ) > 1e-5 ) {
            return false;
        }

        const full = this._ap_full_view_to_gocs;
        const dx = view_to_gocs[12] - full[12];
        const dy = view_to_gocs[13] - full[13];
        const dz = view_to_gocs[14] - full[14];
        const move_th = this._dynamic_cam_move_threshold_m;
        if ( dx*dx + dy*dy + dz*dz > move_th * move_th ) {
            return false;
        }
        const angle_th = this._dynamic_cam_angle_threshold_cos;
        if ( this._matrixColumnDot( view_to_gocs, full, 0 ) < angle_th ||
             this._matrixColumnDot( view_to_gocs, full, 1 ) < angle_th ||
             this._matrixColumnDot( view_to_gocs, full, 2 ) < angle_th ) {
            return false;
        }

        // フレーム間の太陽ステップ (this._last_sun_direction は前回更新時の値)
        const sun_dir = this._viewer.sun.sun_direction;
        const sun_dot = sun_dir[0] * this._last_sun_direction[0]
                      + sun_dir[1] * this._last_sun_direction[1]
                      + sun_dir[2] * this._last_sun_direction[2];
        if ( sun_dot < AtmosphereLUT._AP_PARTIAL_STEP_COS ) {
            return false;
        }
        if ( this._lut_moon_illuminance > 0.0 ) {
            const moon_dir = this._viewer.moon.moon_direction;
            const moon_dot = moon_dir[0] * this._last_moon_direction[0]
                           + moon_dir[1] * this._last_moon_direction[1]
                           + moon_dir[2] * this._last_moon_direction[2];
            if ( moon_dot < AtmosphereLUT._AP_PARTIAL_STEP_COS ) {
                return false;
            }
        }
        return true;
    }


    /**
     * 動的 LUT (SkyView×2 + AP) の再生成が必要か判定する。
     *
     * 全プリセット共通のしきい値判定。しきい値自体はプリセット依存の定数で
     * `_syncLUTParameters` が解決する (AtmosphereQuality の FEATURES)。
     * 初回 (`_has_dynamic_lut_state` 未設定) と署名変化 (パラメータ・プリセット変更は
     * step 数/stride を通じて署名に含まれる) では必ず true を返す。
     */
    private _needsDynamicLUTUpdate( view_to_gocs: Matrix, fov_diag_radians: number, aspect: number ): boolean
    {
        if ( !this._has_dynamic_lut_state ) {
            return true;
        }

        if ( AtmosphereLUT._signatureChanged( this._dynamic_lut_signature, this._last_dynamic_lut_signature ) ) {
            return true;
        }

        if ( Math.abs( this._last_fov_diag_radians - fov_diag_radians ) > 1e-5 ||
             Math.abs( this._last_aspect - aspect ) > 1e-5 ) {
            return true;
        }

        const dx = view_to_gocs[12] - this._last_camera_position_m[0];
        const dy = view_to_gocs[13] - this._last_camera_position_m[1];
        const dz = view_to_gocs[14] - this._last_camera_position_m[2];
        const camera_move_threshold = this._dynamic_cam_move_threshold_m;
        if ( dx*dx + dy*dy + dz*dz > camera_move_threshold * camera_move_threshold ) {
            return true;
        }

        const camera_cos_threshold = this._dynamic_cam_angle_threshold_cos;
        if ( this._matrixColumnDot( view_to_gocs, this._last_view_to_gocs, 0 ) < camera_cos_threshold ||
             this._matrixColumnDot( view_to_gocs, this._last_view_to_gocs, 1 ) < camera_cos_threshold ||
             this._matrixColumnDot( view_to_gocs, this._last_view_to_gocs, 2 ) < camera_cos_threshold ) {
            return true;
        }

        const sun_dir = this._viewer.sun.sun_direction;
        const sun_dot = sun_dir[0] * this._last_sun_direction[0]
                      + sun_dir[1] * this._last_sun_direction[1]
                      + sun_dir[2] * this._last_sun_direction[2];
        if ( sun_dot < this._dynamic_sun_angle_threshold_cos ) {
            return true;
        }

        // 月光散乱が有効なときは月の移動 (時刻連動など) でも月 SkyView LUT を更新する。
        if ( this._lut_moon_illuminance > 0.0 ) {
            const moon_dir = this._viewer.moon.moon_direction;
            const moon_dot = moon_dir[0] * this._last_moon_direction[0]
                           + moon_dir[1] * this._last_moon_direction[1]
                           + moon_dir[2] * this._last_moon_direction[2];
            if ( moon_dot < this._dynamic_sun_angle_threshold_cos ) {
                return true;
            }
        }

        return false;
    }


    /**
     * Sky-View を計算し直す理由があるか (カメラの回転・fov・aspect は理由にならない)。
     *
     * 基準は前フレームでも最後の動的更新でもなく「最後に Sky-View を計算したとき」。
     * AP だけ計算するフレームで基準を進めると、しきい値未満の移動が積もって Sky-View が
     * 古いまま残る。
     */
    private _needsSkyViewUpdate( view_to_gocs: Matrix ): boolean
    {
        if ( !this._has_skyview_state ) {
            return true;
        }
        if ( AtmosphereLUT._signatureChanged( this._dynamic_lut_signature, this._last_dynamic_lut_signature ) ) {
            return true;
        }

        const ref = this._skyview_camera_position_m;
        const dx = view_to_gocs[12] - ref[0];
        const dy = view_to_gocs[13] - ref[1];
        const dz = view_to_gocs[14] - ref[2];
        const move = this._dynamic_cam_move_threshold_m;
        if ( dx*dx + dy*dy + dz*dz > move * move ) {
            return true;
        }

        if ( GeoMath.dot3( this._viewer.sun.sun_direction, this._skyview_sun_direction ) < this._dynamic_sun_angle_threshold_cos ) {
            return true;
        }
        if ( this._lut_moon_illuminance > 0.0 &&
             GeoMath.dot3( this._viewer.moon.moon_direction, this._skyview_moon_direction ) < this._dynamic_sun_angle_threshold_cos ) {
            return true;
        }
        return false;
    }


    private _rememberSkyViewState( view_to_gocs: Matrix ): void
    {
        this._skyview_camera_position_m[0] = view_to_gocs[12];
        this._skyview_camera_position_m[1] = view_to_gocs[13];
        this._skyview_camera_position_m[2] = view_to_gocs[14];
        GeoMath.copyVector3( this._viewer.sun.sun_direction, this._skyview_sun_direction );
        GeoMath.copyVector3( this._viewer.moon.moon_direction, this._skyview_moon_direction );
        this._has_skyview_state = true;
    }


    private _rememberDynamicLUTState( view_to_gocs: Matrix, fov_diag_radians: number, aspect: number ): void
    {
        for ( let i = 0; i < 16; i++ ) this._last_view_to_gocs[i] = view_to_gocs[i];
        this._last_camera_position_m[0] = view_to_gocs[12];
        this._last_camera_position_m[1] = view_to_gocs[13];
        this._last_camera_position_m[2] = view_to_gocs[14];
        this._last_sun_direction[0] = this._viewer.sun.sun_direction[0];
        this._last_sun_direction[1] = this._viewer.sun.sun_direction[1];
        this._last_sun_direction[2] = this._viewer.sun.sun_direction[2];
        this._last_moon_direction[0] = this._viewer.moon.moon_direction[0];
        this._last_moon_direction[1] = this._viewer.moon.moon_direction[1];
        this._last_moon_direction[2] = this._viewer.moon.moon_direction[2];
        this._last_fov_diag_radians = fov_diag_radians;
        this._last_aspect = aspect;
        AtmosphereLUT._copySignature( this._dynamic_lut_signature, this._last_dynamic_lut_signature );
        this._has_dynamic_lut_state = true;
    }


    private _canUpdateDynamicLUTThisFrame(): boolean
    {
        if ( AtmosphereLUT._signatureChanged( this._dynamic_lut_signature, this._last_dynamic_lut_signature ) ) {
            return true;
        }

        const frame_delta = this._debug_stats.frame_index - this._last_dynamic_lut_update_frame;
        return frame_delta >= this._dynamic_lut_frame_stride;
    }


    private _matrixColumnDot( lhs: Matrix, rhs: Matrix, column: number ): number
    {
        const i = column * 4;
        return lhs[i] * rhs[i] + lhs[i + 1] * rhs[i + 1] + lhs[i + 2] * rhs[i + 2];
    }


    /**
     * 再ベイク判定の署名が前回から変化したか。
     *
     * 要素ごとに独立して比べる。合算値ひとつで比べると、複数のパラメータを同一
     * フレームで逆方向に動かしたときに変化が打ち消し合い、再ベイクを取りこぼす。
     * 前回値の初期状態は NaN なので、比較は必ず「変化あり」になる。
     *
     * @param current   今回の署名
     * @param previous  前回の署名
     * @param length    比較する要素数 (省略時は署名全体)
     */
    private static _signatureChanged( current: Float64Array, previous: Float64Array,
                                      length: number = AtmosphereLUT.SIGNATURE_LENGTH ): boolean
    {
        for ( let i = 0; i < length; ++i ) {
            // NaN は「未初期化 = 変化あり」として扱いたいので、否定形で判定する。
            if ( !( Math.abs( current[i] - previous[i] ) <= AtmosphereLUT.SIGNATURE_EPSILON ) ) {
                return true;
            }
        }
        return false;
    }


    /** 署名を前回値へ退避する。@see {@link AtmosphereLUT._signatureChanged} */
    private static _copySignature( source: Float64Array, dest: Float64Array,
                                   length: number = AtmosphereLUT.SIGNATURE_LENGTH ): void
    {
        for ( let i = 0; i < length; ++i ) {
            dest[i] = source[i];
        }
    }


    /**
     * GOCS 行列からカメラ位置 (km) と local basis を計算する。
     *
     * SkyView LUT の方位/仰角 parameterization は **planet local zenith** を
     * 基準にする (カメラ basis (right/up/forward) はカメラの姿勢で傾くので
     * 基準にできない)。ここで:
     *
     *   local_zenith  = normalize(camera_position)
     *   local_forward = horizontal projection of camera forward
     *   local_right   = cross(forward, zenith)
     *
     * を計算して LUT 生成側 / 消費側 (atmosphere.frag) で共有させる。
     */
    private _updateCameraBasis( view_to_gocs: Matrix ): void
    {
        const cam_x_m = view_to_gocs[12];
        const cam_y_m = view_to_gocs[13];
        const cam_z_m = view_to_gocs[14];
        this._camera_position_km[0] = cam_x_m * 0.001;
        this._camera_position_km[1] = cam_y_m * 0.001;
        this._camera_position_km[2] = cam_z_m * 0.001;
        this._camera_position_m[0] = cam_x_m;
        this._camera_position_m[1] = cam_y_m;
        this._camera_position_m[2] = cam_z_m;

        const view_height_km = Math.sqrt(
            this._camera_position_km[0] ** 2 +
            this._camera_position_km[1] ** 2 +
            this._camera_position_km[2] ** 2
        );
        if ( view_height_km > 1e-6 ) {
            this._local_zenith[0] = this._camera_position_km[0] / view_height_km;
            this._local_zenith[1] = this._camera_position_km[1] / view_height_km;
            this._local_zenith[2] = this._camera_position_km[2] / view_height_km;
        } else {
            this._local_zenith[0] = 0; this._local_zenith[1] = 0; this._local_zenith[2] = 1;
        }

        // forward (GOCS) = -view_to_gocs の col 2
        const cam_fwd_x = -view_to_gocs[8];
        const cam_fwd_y = -view_to_gocs[9];
        const cam_fwd_z = -view_to_gocs[10];

        const dot = cam_fwd_x * this._local_zenith[0] + cam_fwd_y * this._local_zenith[1] + cam_fwd_z * this._local_zenith[2];
        let fx = cam_fwd_x - dot * this._local_zenith[0];
        let fy = cam_fwd_y - dot * this._local_zenith[1];
        let fz = cam_fwd_z - dot * this._local_zenith[2];
        let flen = Math.sqrt( fx*fx + fy*fy + fz*fz );
        if ( flen < 1e-4 ) {
            // forward が zenith とほぼ平行 → 適当な horizontal 軸 (X 軸を投影)
            fx = 1.0 - this._local_zenith[0] * this._local_zenith[0];
            fy =      -this._local_zenith[0] * this._local_zenith[1];
            fz =      -this._local_zenith[0] * this._local_zenith[2];
            flen = Math.sqrt( fx*fx + fy*fy + fz*fz );
            if ( flen < 1e-4 ) { fx = 0; fy = 1; fz = 0; flen = 1.0; }
        }
        this._local_forward[0] = fx / flen;
        this._local_forward[1] = fy / flen;
        this._local_forward[2] = fz / flen;

        this._local_right[0] = this._local_forward[1] * this._local_zenith[2] - this._local_forward[2] * this._local_zenith[1];
        this._local_right[1] = this._local_forward[2] * this._local_zenith[0] - this._local_forward[0] * this._local_zenith[2];
        this._local_right[2] = this._local_forward[0] * this._local_zenith[1] - this._local_forward[1] * this._local_zenith[0];
        // forward と zenith は直交単位ベクトルなので正規化不要

        this._view_height_km = view_height_km;
    }


    /**
     * 共通の大気パラメータをブロックで送る
     *
     * **渡さなかった項は動的バッファの前の内容が残る**ので、`u_multi_scattering_factor` を
     * 使わないパスでも 0 を送る。
     */
    private _sendCommonAtmosphereUniforms( m: Material, format: UniformBufferFormat ): void
    {
        m.sendUniforms( format, {
            u_bottom_radius:          this._bottom_radius_km,
            u_top_radius:             this._top_radius_km,
            u_rayleigh_scattering:    this._lut_rayleigh_scattering,
            u_rayleigh_density_scale: this._lut_rayleigh_density_scale,
            u_mie_scattering:         this._lut_mie_scattering,
            u_mie_extinction:         this._lut_mie_extinction,
            u_mie_density_scale:      this._lut_mie_density_scale,
            u_absorption_extinction:  this._lut_absorption_extinction,
            u_multi_scattering_factor: 0.0,
        } );
    }


    private _updateTransmittanceLUT(): void
    {
        if ( !this._transmittance_dirty ) {
            this._debug_stats.transmittance_ms = 0.0;
            return;
        }

        const monitor = this._viewer.performance_monitor;
        const measure_performance = monitor.enabled;
        const begin = measure_performance ? performance.now() : 0.0;
        this._gpuBegin( "lut.transmittance" );
        this._receiver_generation = ++AtmosphereLUT._receiver_generations;

        const transmittance_fbo = this._ensureTransmittanceFrameBuffer();
        const pass = AtmosphereLutQuad.clearingPass( transmittance_fbo );
        const m = this._transmittance_material;
        this._encodeLut( pass, this._lutOption( TransmittanceLutPipeline.option, pass ),
                         TransmittanceLutPipeline.DRAW_UNIFORMS, transmittance_fbo, m,
                         () => { this._sendCommonAtmosphereUniforms( m, TransmittanceLutPipeline.DRAW_UNIFORMS ); } );

        this._gpuEnd( "lut.transmittance" );
        this._transmittance_dirty = false;
        if ( measure_performance ) this._debug_stats.transmittance_ms = performance.now() - begin;
    }


    private _updateMultiScatteringLUT(): void
    {
        if ( !this._multi_scattering_dirty ) {
            this._debug_stats.multi_scattering_ms = 0.0;
            return;
        }

        const transmittance_tex = this.getTransmittanceLUTTexture();
        if ( !transmittance_tex ) return;

        const monitor = this._viewer.performance_monitor;
        const measure_performance = monitor.enabled;
        const begin = measure_performance ? performance.now() : 0.0;
        this._gpuBegin( "lut.multi" );
        this._receiver_generation = ++AtmosphereLUT._receiver_generations;

        const multi_scattering_fbo = this._ensureMultiScatteringFrameBuffer();
        const pass = AtmosphereLutQuad.clearingPass( multi_scattering_fbo );
        const m = this._multi_scattering_material;
        this._encodeLut( pass, this._lutOption( MultiScatteringLutPipeline.option, pass ),
                         MultiScatteringLutPipeline.DRAW_UNIFORMS, multi_scattering_fbo, m, () => {
            this._sendCommonAtmosphereUniforms( m, MultiScatteringLutPipeline.DRAW_UNIFORMS );
            // 生の Ψ_ms を bake (multi-scattering factor は consumer 側で適用)
            m.bindGpuTexture( UNIT_MULTI_SCATTERING_TRANSMITTANCE, transmittance_tex );
        } );

        this._gpuEnd( "lut.multi" );
        this._multi_scattering_dirty = false;
        if ( measure_performance ) this._debug_stats.multi_scattering_ms = performance.now() - begin;
    }


    private _drawSkyViewLUT(): void
    {
        const transmittance_tex = this.getTransmittanceLUTTexture();
        const ms_tex            = this.getMultiScatteringLUTTexture();
        if ( !transmittance_tex || !ms_tex ) return;

        const monitor = this._viewer.performance_monitor;
        const measure_performance = monitor.enabled;
        const begin = measure_performance ? performance.now() : 0.0;
        this._gpuBegin( "lut.skyview" );

        const skyview_fbo = this._ensureSkyViewFrameBuffer();
        this._encodeSkyView( skyview_fbo, this._viewer.sun.sun_direction, this._lut_sun_illuminance,
                             transmittance_tex, ms_tex );

        this._gpuEnd( "lut.skyview" );
        if ( measure_performance ) this._debug_stats.skyview_ms = performance.now() - begin;
    }


    /**
     * 月 SkyView LUT をスキップできる月天頂角 cos のしきい値を計算する。
     *
     * SkyView LUT のレイマーチが直達月光を受け得る幾何条件から保守的に導出する:
     *
     * - サンプル点 (大気 shell 内) が直達光を受けるのは、光源がサンプル点の
     *   局所地平線 (最深で大気上端における伏角 `horizon_at_top`) より上のとき
     *   (シェーダーの planet shadow 判定)。
     * - サンプル点の天頂方向はカメラ天頂から最大 `gamma_max` (接線レイの中心角) ずれる。
     *
     * よって月天頂角 (カメラ基準) が `90° + horizon_at_top + gamma_max` を超えると
     * 全サンプルで直達項が 0 になる。多重散乱項は幾何遮蔽されないため、さらに
     * {@link MOON_SKYVIEW_SKIP_MARGIN_RAD} の余裕を加えたしきい値より月が低い場合のみ
     * スキップを許す (このとき LUT 内容は fp16 で実質ゼロ)。
     *
     * しきい値が定義できない場合 (宇宙遠方視点など) は -2.0 を返す
     * (cos は常に -1 以上なのでスキップは発生しない)。
     *
     * @internal
     */
    static computeMoonSkipCosThreshold( view_height_km: number, bottom_radius_km: number, top_radius_km: number ): number
    {
        const horizon_at_top = Math.acos( Math.min( 1.0, bottom_radius_km / top_radius_km ) );

        let gamma_max;
        if ( view_height_km > top_radius_km ) {
            // 宇宙視点: 大気入射点のずれ (上端球への接線) + shell 貫通の最大中心角
            gamma_max = Math.acos( Math.min( 1.0, top_radius_km / view_height_km ) )
                      + 2.0 * horizon_at_top;
        }
        else {
            // 大気内: カメラからの接線レイの中心角 + 接点から大気出口までの中心角
            const r_cam = Math.max( view_height_km, bottom_radius_km );
            gamma_max = Math.acos( Math.min( 1.0, bottom_radius_km / r_cam ) ) + horizon_at_top;
        }

        const zenith_limit = Math.PI * 0.5 + horizon_at_top + gamma_max
                           + AtmosphereLUT.MOON_SKYVIEW_SKIP_MARGIN_RAD;
        return ( zenith_limit >= Math.PI ) ? -2.0 : Math.cos( zenith_limit );
    }


    /**
     * 太陽が十分高く、月 SkyView の寄与が画面に出ないか判定する (ヒステリシス付き)。
     *
     * 空の輝度は光源の照度に比例するので、月照度が太陽照度の
     * {@link MOON_SKYVIEW_DAYLIGHT_ILLUMINANCE_RATIO} 以下であれば、日中の空では
     * 月の散乱光はトーンマップ後の階調差に埋もれる。太陽仰角のしきい値は
     * 入り {@link MOON_SKYVIEW_DAYLIGHT_SKIP_SUN_ELEVATION_RAD} /
     * 戻り {@link MOON_SKYVIEW_DAYLIGHT_RESUME_SUN_ELEVATION_RAD} の
     * ヒステリシスにして、薄明の境界で LUT の ON/OFF が振動しないようにする。
     *
     * このしきい値を超える太陽高度では、月の寄与はトーンマップ後で最大 4/255 にとどまる。
     *
     * @param sin_sun_elevation - 太陽仰角の sin (= カメラ天頂と太陽方向の内積)
     * @param currently_skipped - 直前のフレームでスキップしていたか
     *
     * @internal
     */
    static isMoonNegligibleInDaylight( sin_sun_elevation: number,
                                       moon_illuminance: number,
                                       sun_illuminance: number,
                                       currently_skipped: boolean ): boolean
    {
        if ( sun_illuminance <= 0.0 ||
             moon_illuminance > sun_illuminance * AtmosphereLUT.MOON_SKYVIEW_DAYLIGHT_ILLUMINANCE_RATIO ) {
            return false;
        }
        const limit_rad = currently_skipped ?
            AtmosphereLUT.MOON_SKYVIEW_DAYLIGHT_RESUME_SUN_ELEVATION_RAD :
            AtmosphereLUT.MOON_SKYVIEW_DAYLIGHT_SKIP_SUN_ELEVATION_RAD;
        return sin_sun_elevation > Math.sin( limit_rad );
    }


    /**
     * 月 SkyView LUT の寄与が確実にゼロとみなせるか判定する。
     *
     * 月光無効 (moon 未設定 / 照度 0) に加え、次のいずれかでも寄与ゼロとみなす。
     *
     * - 月が地平線より {@link computeMoonSkipCosThreshold} のしきい値
     *   (余裕マージン付き) を超えて低い (幾何条件)。
     * - 太陽が十分高く月照度が相対的に小さい ({@link isMoonNegligibleInDaylight})。
     *
     * どちらにも当てはまらない状況 (夜・薄明・月が地平線付近〜上空) では常に false。
     * ヒステリシス状態を更新する副作用があるため、
     * 判定は 1 フレームにつき 1 回だけ呼ぶこと。
     *
     * `_updateCameraBasis` で `_local_zenith` / `_view_height_km` が更新済みであること。
     */
    private _isMoonContributionZero(): boolean
    {
        const moon = this._viewer.moon;
        if ( this._lut_moon_illuminance <= 0.0 ) {
            return true;
        }

        const sun_dir = this._viewer.sun.sun_direction;
        const sin_sun_elevation = sun_dir[0] * this._local_zenith[0] +
                                  sun_dir[1] * this._local_zenith[1] +
                                  sun_dir[2] * this._local_zenith[2];
        this._moon_skipped_by_daylight = AtmosphereLUT.isMoonNegligibleInDaylight(
            sin_sun_elevation, this._lut_moon_illuminance, this._lut_sun_illuminance,
            this._moon_skipped_by_daylight );
        if ( this._moon_skipped_by_daylight ) {
            return true;
        }

        const dir = moon.moon_direction;
        const len = Math.sqrt( dir[0] * dir[0] + dir[1] * dir[1] + dir[2] * dir[2] );
        if ( len < 1e-6 ) {
            return true;
        }
        const cos_moon_zenith = ( dir[0] * this._local_zenith[0] +
                                  dir[1] * this._local_zenith[1] +
                                  dir[2] * this._local_zenith[2] ) / len;

        const threshold = AtmosphereLUT.computeMoonSkipCosThreshold(
            this._view_height_km, this._bottom_radius_km, this._top_radius_km );
        return cos_moon_zenith < threshold;
    }


    /**
     * 月の Sky-View LUT を描画する。
     *
     * 太陽用 SkyView (`_drawSkyViewLUT`) と同じ生成器・同じカメラ basis で、光源を
     * 月方向 (`viewer.moon.moon_direction`) ・照度を月照度 (`Atmosphere.moon_illuminance`) に
     * 差し替えて評価する。月照度は太陽照度と同一スケール (地表シェーダで
     * `u_sun_illuminance` / `u_moon_illuminance` を同じ単位で加算しているのと同じ) なので、
     * `u_sun_illuminance` にそのまま月照度を渡せば物理的に整合した月光散乱が得られる。
     *
     * 月暈の青白さ (Purkinje) は知覚効果なので LUT には焼かず、消費側 (atmosphere.frag)
     * で地表と同じ MOONLIGHT_TINT を掛ける。
     *
     * 月光無効 (照度 0 / moon 未設定)、または月が地平線より十分下で寄与が確実に
     * ゼロのとき (`_isMoonContributionZero`) は黒クリアのみ行い、前フレームの月暈が
     * 残らないようにする。スキップ解除 (月の上昇など) は月方向の変化が動的 LUT 更新を
     * 誘発するため、次の動的更新で必ず再生成される。
     */
    private _drawMoonSkyViewLUT(): void
    {
        const transmittance_tex = this.getTransmittanceLUTTexture();
        const ms_tex            = this.getMultiScatteringLUTTexture();
        if ( !transmittance_tex || !ms_tex ) return;

        const moon = this._viewer.moon;
        if ( this._isMoonContributionZero() ) {
            // 月光無効または寄与ゼロ (月が地平線より十分下) → 黒のまま (月暈なし)。
            // 既に黒クリア済みなら FBO bind + clear (= 1 renderpass) 自体を省略する。
            if ( !this._moon_skyview_lut_black ) {
                // 何も符号化しないパス。開始時の `loadOp` が黒で塗る
                const moon_fbo = this._ensureMoonSkyViewFrameBuffer();
                this._lut_pass.run( AtmosphereLutQuad.clearingPass( moon_fbo ), moon_fbo.targets, () => {} );
                this._moon_skyview_lut_black = true;
            }
            return;
        }

        const moon_skyview_fbo = this._ensureMoonSkyViewFrameBuffer();
        this._encodeSkyView( moon_skyview_fbo, moon.moon_direction, this._lut_moon_illuminance,
                             transmittance_tex, ms_tex );

        this._moon_skyview_lut_black = false;
    }


    /**
     * SkyView LUT を 1 枚ベイクする
     *
     * 太陽と月で同じディスクリプタを使う。違うのは光源の方向と照度だけ。
     */
    private _encodeSkyView( fbo:               FrameBuffer,
                            light_direction:   Vector3,
                            light_illuminance: number,
                            transmittance_tex: GpuTexture,
                            ms_tex:            GpuTexture ): void
    {
        const pass = AtmosphereLutQuad.clearingPass( fbo );
        const m = this._skyview_material;
        this._encodeLut( pass, this._lutOption( SkyViewLutPipeline.option, pass ),
                         SkyViewLutPipeline.DRAW_UNIFORMS, fbo, m, () => {
            this._sendCommonAtmosphereUniforms( m, SkyViewLutPipeline.DRAW_UNIFORMS );
            m.sendUniforms( SkyViewLutPipeline.DRAW_UNIFORMS, {
                u_multi_scattering_factor: this._lut_multi_scattering_factor,
                u_sun_direction:           light_direction,
                u_sun_illuminance:         light_illuminance,
                u_view_position_km:        this._camera_position_km,
                u_local_zenith:            this._local_zenith,
                u_local_forward:           this._local_forward,
                u_local_right:             this._local_right,
                u_mie_phase_g:             this._lut_mie_phase_g,
                u_step_count:              this._skyview_step_count,
            } );
            m.bindGpuTexture( UNIT_SKY_VIEW_TRANSMITTANCE, transmittance_tex );
            m.bindGpuTexture( UNIT_SKY_VIEW_MULTI_SCATTERING, ms_tex );
        } );
    }


    /**
     * Aerial Perspective LUT: 現在のプロファイルの layer 数 (地上 32 / 宇宙 96) の
     * タイルを横タイルアトラスに格納。
     * 各 layer i は w_i = (i + 0.5)/LAYERS のテクセル位置にあり、
     * t_far_i = w_i² × max_distance_km の squared depth を覆う。
     */
    private _drawAerialPerspectiveLUT( fov_diag_radians: number, aspect: number, partial: boolean ): void
    {
        const transmittance_tex = this.getTransmittanceLUTTexture();
        const ms_tex            = this.getMultiScatteringLUTTexture();
        if ( !transmittance_tex || !ms_tex ) return;
        this._receiver_generation = ++AtmosphereLUT._receiver_generations;

        // 視錐台四隅方向 (GOCS, m 単位。正規化はシェーダー側)
        // Mapray Camera.fov は対角全画角 (radians)。半対角 = fov/2。
        // aspect = h/w, gx = far·tan(fov/2)/sqrt(1+aspect²), gy = gx·aspect。
        const far_m = this._lut_aerial_distance_m;
        const hfov  = 0.5 * fov_diag_radians;
        const gx    = far_m * Math.tan( hfov ) / Math.sqrt( 1.0 + aspect * aspect );
        const gy    = gx * aspect;

        // view_to_gocs は引数で持ち回さず _cached_view_to_gocs (前回 _updateCameraBasis 時点の値) を使う
        const m = this._aerial_perspective_material;
        const v = this._cached_view_to_gocs;

        const computeCornerDir = ( vx: number, vy: number, vz: number, out: Vector3 ): void => {
            out[0] = v[0] * vx + v[4] * vy + v[8]  * vz;
            out[1] = v[1] * vx + v[5] * vy + v[9]  * vz;
            out[2] = v[2] * vx + v[6] * vy + v[10] * vz;
        };
        // screen_uv は (0,0)=左下, (1,1)=右上
        computeCornerDir( -gx, -gy, -far_m, this._tmp_corner_00 );
        computeCornerDir( +gx, -gy, -far_m, this._tmp_corner_10 );
        computeCornerDir( -gx, +gy, -far_m, this._tmp_corner_01 );
        computeCornerDir( +gx, +gy, -far_m, this._tmp_corner_11 );

        const monitor = this._viewer.performance_monitor;
        const measure_performance = monitor.enabled;
        const begin = measure_performance ? performance.now() : 0.0;
        this._gpuBegin( "lut.aerial" );

        const ap_layers = this._ap_layer_count;
        const ap_cols   = this._ap_cols;
        const groups    = AtmosphereLUT.AERIAL_PERSPECTIVE_PARTIAL_GROUPS;

        // ベイク対象の選択 (プログレッシブ精細化)
        // 静止中 (partial) の宇宙ビューは精細アトラス (128²) 側を 1 グループずつ構築し、
        // 完成後はそちらを巡回更新する。それ以外はベース (64²/32²) を対象にする。
        // group !== null のとき、その行バンドだけを scissor で描く。
        let target_fbo  = this._ensureActiveAerialFrameBuffer();
        let target_tile = this._ap_tile_size;
        let group: number | null = null;
        if ( partial && this._ap_space_profile ) {
            if ( !this._ap_fbo_space_refined ) {
                this._ap_fbo_space_refined = this._createAerialPerspectiveFrameBuffer(
                    ap_layers, AtmosphereLUT.AERIAL_PERSPECTIVE_TILE_SPACE_REFINED, ap_cols );
            }
            target_fbo  = this._ap_fbo_space_refined;
            target_tile = AtmosphereLUT.AERIAL_PERSPECTIVE_TILE_SPACE_REFINED;
            if ( !this._ap_consume_refined ) {
                // 構築フェーズ: グループ 0..N-1 を順に焼き、完成したら消費を切り替える。
                // 構築中の消費はベース側のまま (数フレームの太陽ずれは知覚されない)。
                group = this._ap_refined_built_groups;
                this._ap_refined_built_groups += 1;
                if ( this._ap_refined_built_groups >= groups ) {
                    this._ap_consume_refined = true;
                    this._ap_partial_cursor = 0;
                }
            }
            else {
                group = this._ap_partial_cursor;
                this._ap_partial_cursor = ( this._ap_partial_cursor + 1 ) % groups;
            }
        }
        else if ( partial ) {
            // 地上プロファイル: ベースアトラスを巡回部分更新
            group = this._ap_partial_cursor;
            this._ap_partial_cursor = ( this._ap_partial_cursor + 1 ) % groups;
        }
        else {
            // 全量ベイク (カメラ移動など)。精細アトラスは無効化して 64² へすぐに復帰する
            this._ap_consume_refined = false;
            this._ap_refined_built_groups = 0;
        }

        const ap_block  = target_tile + 2 * AtmosphereLUT.AERIAL_PERSPECTIVE_PAD;
        const ap_rows   = ap_layers / ap_cols;
        const atlas_w   = ap_cols * ap_block;

        // アトラス全面 1 パスで描き scissor で絞る — レイヤ番号はシェーダが
        // `gl_FragCoord.xy` から導くので、描画範囲を狭めると逆算が変わる
        const scissor = group !== null
            ? ( () => {
                  const band = ( ap_rows / groups ) * ap_block;
                  return { x: 0, y: group! * band, width: atlas_w, height: band };
              } )()
            : null;

        const pass = scissor !== null ? target_fbo.render_pass
                                      : AtmosphereLutQuad.clearingPass( target_fbo );
        this._encodeLut( pass, this._lutOption( AerialPerspectiveLutPipeline.option, pass ),
                         AerialPerspectiveLutPipeline.DRAW_UNIFORMS, target_fbo, m, () => {
            this._sendCommonAtmosphereUniforms( m, AerialPerspectiveLutPipeline.DRAW_UNIFORMS );
            m.sendUniforms( AerialPerspectiveLutPipeline.DRAW_UNIFORMS, {
                u_multi_scattering_factor: this._lut_multi_scattering_factor,
                u_sun_direction:    this._viewer.sun.sun_direction,
                u_view_position_km: this._camera_position_km,
                u_corner_00:        this._tmp_corner_00,
                u_corner_10:        this._tmp_corner_10,
                u_corner_01:        this._tmp_corner_01,
                u_corner_11:        this._tmp_corner_11,
                u_mie_phase_g:      this._lut_mie_phase_g,
                u_sun_illuminance:  this._lut_sun_illuminance,
                u_max_distance_km:  this._lut_aerial_distance_m * 0.001,
                u_block_width:      ap_block,
                u_tile_width:       target_tile,
                u_pad_pixels:       AtmosphereLUT.AERIAL_PERSPECTIVE_PAD,
                u_layer_count:      ap_layers,
                u_cols:             ap_cols,
                u_step_count:       this._aerial_step_count,
            } );
            m.bindGpuTexture( UNIT_AERIAL_PERSPECTIVE_TRANSMITTANCE, transmittance_tex );
            m.bindGpuTexture( UNIT_AERIAL_PERSPECTIVE_MULTI_SCATTERING, ms_tex );
        }, scissor );

        if ( group === null ) {
            // 全量ベイク完了 → 部分更新の基準状態を記録する
            for ( let i = 0; i < 16; i++ ) this._ap_full_view_to_gocs[i] = this._cached_view_to_gocs[i];
            this._ap_full_fov_diag_radians = fov_diag_radians;
            this._ap_full_aspect = aspect;
            AtmosphereLUT._copySignature( this._dynamic_lut_signature, this._ap_full_lut_signature );
            this._ap_atlas_full_valid = true;
            this._ap_partial_cursor = 0;
        }

        this._gpuEnd( "lut.aerial" );
        if ( measure_performance ) {
            this._debug_stats.aerial_ms = performance.now() - begin;
            this._debug_stats.total_ms = this._debug_stats.transmittance_ms
                                       + this._debug_stats.multi_scattering_ms
                                       + this._debug_stats.skyview_ms
                                       + this._debug_stats.aerial_ms;
        }
    }


    /**
     * GPU 計測区間を開始する。
     *
     * 計測が無効なとき・入れ子になったときは GPU タイマー側が弾くため、呼び出し側は
     * 結果を保持しなくてよい。ラベルは PerformanceMonitor.GPU_LABELS に登録された
     * ものだけを受け付ける (RenderStage / PostProcessPipeline と同じ扱い)。
     */
    private _gpuBegin( label: PerformanceMonitor.GpuLabel ): void
    {
        this._viewer.performance_monitor.gpu.begin( label );
    }


    /**
     * GPU 計測区間を終了する。開始できていなければ何もしない。
     */
    private _gpuEnd( label: PerformanceMonitor.GpuLabel ): void
    {
        this._viewer.performance_monitor.gpu.end( label );
    }


    // Atmosphere.ts から参照される内部アクセサ
    public getViewHeightKm(): number { return this._view_height_km; }
    public getLocalZenith(): Vector3 { return this._local_zenith; }
    public getLocalForward(): Vector3 { return this._local_forward; }
    public getLocalRight(): Vector3 { return this._local_right; }
    public getBottomRadiusKm(): number { return this._bottom_radius_km; }
    public getTopRadiusKm(): number { return this._top_radius_km; }
    public getSunIlluminance(): number { return this._lut_sun_illuminance; }
    /** Mie 散乱係数 σ_s^Mie (km^-1)。円光 (aureole) の物理強度を駆動する (= もや量)。 */
    public getMieScattering(): number { return this._lut_mie_scattering[0]; }
    public getMaxDistanceM(): number { return this._lut_aerial_distance_m; }
    public getAPLayerCount(): number { return this._ap_layer_count; }
    public getAPTileWidth(): number {
        return this._ap_consume_refined
             ? AtmosphereLUT.AERIAL_PERSPECTIVE_TILE_SPACE_REFINED
             : this._ap_tile_size;
    }
    public getAPCols(): number { return this._ap_cols; }
    public getAPRows(): number { return this._ap_layer_count / this._ap_cols; }


    private readonly _viewer: Viewer;
    private readonly _glenv: GLEnv;

    // LUT の FBO はすべて遅延確保 (未ベイクなら undefined)。確保は各 bake の
    // 入口の _ensure*FrameBuffer() だけが行う。
    private _transmittance_frame_buffer?: FrameBuffer;
    private _multi_scattering_frame_buffer?: FrameBuffer;
    private _skyview_frame_buffer?: FrameBuffer;
    private _moon_skyview_frame_buffer?: FrameBuffer;
    // AP atlas はプロファイル切替 (_syncAerialProfile) で参照を差し替えるため readonly でない。
    // 実体は地上用 (_ap_fbo_ground) / 宇宙用 (_ap_fbo_space, lazy 生成) を両持ちする。
    private _aerial_perspective_frame_buffer?: FrameBuffer;
    private _ap_fbo_ground?: FrameBuffer;
    private _ap_fbo_space?: FrameBuffer;

    // AP プロファイル (地上: 32 layer × 32×32 / 宇宙: 96 layer × 64×64)
    private _ap_layer_count = AtmosphereLUT.AERIAL_PERSPECTIVE_LAYERS;
    private _ap_tile_size   = AtmosphereLUT.AERIAL_PERSPECTIVE_TILE_W;
    private _ap_cols        = AtmosphereLUT.AERIAL_PERSPECTIVE_COLS;
    private _ap_space_profile = false;

    // このフレームの地心からのカメラ距離 [km]。updateSkyViewLUTWithMatrix の先頭で
    // 確定させ、AP プロファイル判定と AP 最大距離 (computeAerialDistanceM) が共有する。
    private _ap_camera_radius_km = 0.0;

    // AP 部分更新 (temporal split) の状態
    // カメラ・パラメータが「最後の全量ベイク」から実質不変で、太陽/月の小さな
    // 変化だけが更新理由のとき、アトラスを AERIAL_PERSPECTIVE_PARTIAL_GROUPS 分割で
    // 1 グループずつ再ベイクする (ベイク GPU コストが 1/groups になる)。
    // AP はカメラ視錐台でパラメータ化されるため、カメラが動く更新では新旧の画面
    // マッピングが混在してしまい部分更新できない → その場合は全量ベイクする。
    private _ap_partial_cursor = 0;
    // 宇宙・静止時のプログレッシブ精細化
    // 静止判定 (_canPartialAerialUpdate) が続く間、精細アトラス (128²) を 1 グループ/
    // フレームで構築し、完成したら消費を切り替える。カメラが動いたら即 64² へ戻す。
    private _ap_fbo_space_refined?: FrameBuffer;
    private _ap_refined_built_groups = 0;
    private _ap_consume_refined = false;
    /** アトラス全面が _ap_full_* の状態で有効か (部分更新の前提条件) */
    private _ap_atlas_full_valid = false;
    private readonly _ap_full_view_to_gocs: Matrix = GeoMath.createMatrix();
    private _ap_full_fov_diag_radians = -1;
    private _ap_full_aspect = -1;
    private readonly _ap_full_lut_signature = new Float64Array( AtmosphereLUT.SIGNATURE_LENGTH ).fill( Number.NaN );

    /** LUT をベイクするフルスクリーンクアッド */
    private readonly _quad: PostProcessQuad.QuadGeometry;

    /** {@link _encodeLut} の描画の中身 */
    private readonly _quad_draw: PostProcessQuad.QuadDrawSource;

    /** LUT をベイクするパス */
    private readonly _lut_pass: DrawPass;

    private readonly _transmittance_material: Material;
    private readonly _multi_scattering_material: Material;
    private readonly _skyview_material: Material;
    private readonly _aerial_perspective_material: Material;

    private _transmittance_dirty: boolean;
    private _multi_scattering_dirty: boolean;


    private readonly _camera_position_km: Vector3 = GeoMath.createVector3();
    private readonly _camera_position_m:  Vector3 = GeoMath.createVector3();
    private readonly _local_zenith:       Vector3 = GeoMath.createVector3();
    private readonly _local_forward:      Vector3 = GeoMath.createVector3();
    private readonly _local_right:        Vector3 = GeoMath.createVector3();
    private _view_height_km = 0.0;

    private readonly _cached_view_to_gocs: Matrix = GeoMath.createMatrix();
    private readonly _last_view_to_gocs: Matrix = GeoMath.createMatrix();
    private readonly _last_camera_position_m: Vector3 = GeoMath.createVector3();

    private _has_skyview_state = false;
    private readonly _skyview_camera_position_m: Vector3 = GeoMath.createVector3();
    private readonly _skyview_sun_direction:     Vector3 = GeoMath.createVector3();
    private readonly _skyview_moon_direction:    Vector3 = GeoMath.createVector3();
    private readonly _last_sun_direction: Vector3 = GeoMath.createVector3();
    private readonly _last_moon_direction: Vector3 = GeoMath.createVector3();
    private _last_fov_diag_radians = Number.NaN;
    private _last_aspect = Number.NaN;
    private _has_dynamic_lut_state = false;

    // 月 SkyView LUT が黒クリア済みかどうか。true の間は寄与ゼロ時の
    // bind + clear を省略できる (_drawMoonSkyViewLUT 参照)。初期テクスチャは
    // 未クリア (alpha=0) のため false で開始し、初回は必ずクリアする。
    private _moon_skyview_lut_black = false;
    private _sky_view_generation = 0;
    private static _sky_view_generations = 0;
    private _receiver_generation = 0;
    private static _receiver_generations = 0;

    // 日中スキップ (isMoonNegligibleInDaylight) のヒステリシス状態。
    private _moon_skipped_by_daylight = false;

    private readonly _tmp_corner_00: Vector3 = GeoMath.createVector3();
    private readonly _tmp_corner_10: Vector3 = GeoMath.createVector3();
    private readonly _tmp_corner_01: Vector3 = GeoMath.createVector3();
    private readonly _tmp_corner_11: Vector3 = GeoMath.createVector3();

    private readonly _lut_rayleigh_scattering:   Vector3 = GeoMath.createVector3();
    private          _lut_rayleigh_density_scale = 0.0;
    private readonly _lut_mie_scattering:        Vector3 = GeoMath.createVector3();
    private readonly _lut_mie_extinction:        Vector3 = GeoMath.createVector3();
    private          _lut_mie_density_scale      = 0.0;
    private readonly _lut_absorption_extinction: Vector3 = GeoMath.createVector3();
    private          _lut_mie_phase_g            = 0.8;
    private          _lut_sun_illuminance        = 1.0;
    private          _lut_moon_illuminance       = 0.0;
    private          _lut_multi_scattering_factor = 1.0;
    private          _lut_aerial_distance_m       = 278600.0;
    // ユーザー設定の飽和距離。_resolveAerialDistanceM がカメラ半径に応じて
    // _lut_aerial_distance_m へ確定する (ポリシーは computeAerialDistanceM)。
    private          _ap_user_aerial_distance_m   = 278600.0;
    private          _bottom_radius_km            = AtmosphereLUT.BOTTOM_RADIUS_KM;
    private          _top_radius_km               = AtmosphereLUT.TOP_RADIUS_KM;

    // 再ベイク判定の署名 (要素の意味は _syncLUTParameters を参照)。前回値は NaN 初期化で、
    // 最初の比較が必ず「変化あり」になる。
    private readonly _dynamic_lut_signature      = new Float64Array( AtmosphereLUT.SIGNATURE_LENGTH );
    private readonly _last_extinction_signature  = new Float64Array( AtmosphereLUT.EXTINCTION_SIGNATURE_LENGTH ).fill( Number.NaN );
    private readonly _last_dynamic_lut_signature = new Float64Array( AtmosphereLUT.SIGNATURE_LENGTH ).fill( Number.NaN );
    private _last_dynamic_lut_update_frame = -1;

    private _skyview_step_count = 14;
    private _aerial_step_count  = 16;
    private _dynamic_lut_frame_stride = 4;

    // AP LUT を生成するか (= 消費者がいるか)。_syncLUTParameters が
    // Atmosphere.isAerialPerspectiveEnabled() から毎フレーム解決する。
    private _aerial_generation_enabled = false;

    // 動的 LUT 再描画判定のしきい値 (品質プリセットで _syncLUTParameters が解決・キャッシュ)。
    // 初期値は default (low) プリセット相当 — atmosphere 未設定フレームでは
    // _syncLUTParameters が解決しないので、この初期値のまま使われる。
    private _dynamic_cam_move_threshold_m    = 50.0;
    private _dynamic_cam_angle_threshold_cos = Math.cos( 0.20 * GeoMath.DEGREE );
    private _dynamic_sun_angle_threshold_cos = Math.cos( 0.15 * GeoMath.DEGREE );

    private _debug_stats: AtmosphereLUT.DebugStats = {
        transmittance_ms: 0,
        multi_scattering_ms: 0,
        skyview_ms: 0,
        aerial_ms: 0,
        total_ms: 0,
        frame_index: 0,
        skipped_dynamic_frames: 0,
        skyview_reused_frames: 0,
        skyview_step_count: 14,
        aerial_step_count: 16,
        dynamic_lut_frame_stride: 4,
    };

    // MS factor の UI 値 → 物理倍率の校正定数。
    // MS LUT は Hillaire 2020 と同じスケールの Ψ_ms を出すため、UI 値
    // multi_scattering ∈ [0,1] をそのまま「物理 MS の割合」として扱う
    // (1.0 = 完全な多重散乱)。この定数で見た目を調整してはならない。
    // 調整はプリセット側 (AtmosphereProfile.ts の exposure_scale / ambient) で行う。
    static readonly MS_FACTOR_CALIBRATION = 1.0;

    // 再ベイク判定の署名の要素数。先頭 EXTINCTION_SIGNATURE_LENGTH 個は Transmittance /
    // Multi-Scattering LUT の再ベイク判定にも単独で使う (消散係数まわりの項)。
    static readonly EXTINCTION_SIGNATURE_LENGTH = 5;
    static readonly SIGNATURE_LENGTH = 14;
    // 署名 1 要素あたりの許容差。各項の重みと合わせて「どれだけ動いたら焼き直すか」を決める
    // (例: 重み 31 の項なら 1e-6 / 31 ≒ 3.2e-8 の変化で再ベイク)。
    static readonly SIGNATURE_EPSILON = 1e-6;

    // 月 SkyView LUT スキップ判定の余裕マージン (rad)。直達光の幾何限界に加算する。
    // 多重散乱項は幾何遮蔽されないため、この余裕でその減衰域 (深い薄明) を吸収する。
    static readonly MOON_SKYVIEW_SKIP_MARGIN_RAD = 10.0 * GeoMath.DEGREE;

    // 日中スキップの太陽仰角しきい値 (rad)。太陽がこれより高いと空が明るく、
    // 月の散乱光はトーンマップ後の階調差に埋もれる。ヒステリシス付き
    // (SKIP で入り RESUME で戻る) にして薄明の境界での ON/OFF 振動を防ぐ。
    static readonly MOON_SKYVIEW_DAYLIGHT_SKIP_SUN_ELEVATION_RAD   = 6.0 * GeoMath.DEGREE;
    static readonly MOON_SKYVIEW_DAYLIGHT_RESUME_SUN_ELEVATION_RAD = 4.0 * GeoMath.DEGREE;

    // 日中スキップを許す月照度の上限 (太陽照度に対する比)。空の輝度は光源の照度に
    // 比例するので、この比を超える月照度 (演出目的で強くした場合) は日中でも
    // 画面に出る可能性があるためスキップしない。
    static readonly MOON_SKYVIEW_DAYLIGHT_ILLUMINANCE_RATIO = 0.1;

    // 物理半径 (km)。Hillaire 論文では 6360/6460 km だが、Mapray の GeoMath.EARTH_RADIUS
    // (6378.137 km) と整合させて 6378.137 / 6478.137 km を採用。
    static readonly BOTTOM_RADIUS_KM = ATMOSPHERE_BOTTOM_RADIUS_KM;
    static readonly TOP_RADIUS_KM    = ATMOSPHERE_TOP_RADIUS_KM;

    static readonly TRANSMITTANCE_WIDTH = TRANSMITTANCE_LUT_SIZE[0];
    static readonly TRANSMITTANCE_HEIGHT = TRANSMITTANCE_LUT_SIZE[1];
    static readonly MULTI_SCATTERING_WIDTH = 32;
    static readonly MULTI_SCATTERING_HEIGHT = 32;
    static readonly SKYVIEW_WIDTH = 192;
    static readonly SKYVIEW_HEIGHT = 108;

    // AP LUT 地上プロファイル: 32 layer × 32 × 32 (1 px padding 両側)。
    // 各 layer は squared depth distribution: w_i = (i+0.5)/LAYERS, t_far_i = w_i² × max_distance。
    static readonly AERIAL_PERSPECTIVE_LAYERS = AERIAL_PERSPECTIVE_LAYERS;
    static readonly AERIAL_PERSPECTIVE_TILE_W = 32;
    /** 地上プロファイルの格子列数 (32 layer → 8×4)。行数 = layers / cols */
    static readonly AERIAL_PERSPECTIVE_COLS   = 8;
    /**
     * 各タイルの外周パディング (px)。アトラスは 1 枚のテクスチャなので、
     * タイル端をバイリニアで読むと隣の layer の値が滲む。1 px あれば
     * バイリニアの参照範囲 (±0.5 テクセル) が隣タイルへ届かない。
     */
    static readonly AERIAL_PERSPECTIVE_PAD    = 1;
    // 宇宙プロファイル: 96 layer × 64 × 64 (_syncAerialProfile 参照)。
    // 64 layer では区分線形補間の折れ目 (~2 LSB) が太陽角によっては disk 同心縞として
    // 知覚される。96 layer で折れ目を ~0.9 LSB に抑え、残差は
    // 利用側 (atmosphere_ground.glsl) の宇宙プロファイル限定 slice ディザで分散する。
    // アトラスは 12×8 格子で 792×528 px (タイル 64+2 px)。
    static readonly AERIAL_PERSPECTIVE_LAYERS_SPACE = AERIAL_PERSPECTIVE_LAYERS_SPACE;
    /** 宇宙プロファイルの格子列数 (96 layer → 12×8) */
    static readonly AERIAL_PERSPECTIVE_COLS_SPACE    = 12;
    /**
     * 宇宙・静止時の精細タイルサイズ。64² ではリム付近の急勾配がテクセルで
     * アンダーサンプリングされ、軸平行の縞になる。128² で ~1/4 に。
     * カメラ移動中の全量ベイクは 4 倍 (~13 ms) になるため常用せず、静止時に
     * プログレッシブに焼いて切り替える (_drawAerialPerspectiveLUT 参照)。
     * 格子アトラス 12×8 × 130px = 1560×1040 (fp16 ~13 MB、lazy 生成)。
     */
    static readonly AERIAL_PERSPECTIVE_TILE_SPACE_REFINED = 128;

    /** AP 部分更新の分割数。レイヤ数 (32 / 96) を割り切る値にする */
    static readonly AERIAL_PERSPECTIVE_PARTIAL_GROUPS = 4;

    /**
     * AP 最大距離をユーザー値から弦長政策へ渡す高度フェード幅 [km] (大気上端の下側)。
     *
     * fade 無しでは上端の跨ぎが画面全体の目立つ段差になる。幅は高度 100 m 差の
     * 絵の変化で決めた。15 km で帯の最急点の変化が距離一定区間の自然な勾配の
     * 1.7 倍まで下がり、これ以上広げても改善は小さい一方、aerial_perspective_distance を
     * ユーザー値から外す高度帯が広がる。
     * 円光 fade (atmosphere.frag の TOP_FADE_KM) と違い差分画素数で判定しないのは、
     * この段差が広く薄い変化で、画素数では幅の違いを区別できないため。
     */
    static readonly AERIAL_DISTANCE_FADE_KM = 15.0;

    /** AP 最大距離を解決するときのカメラ半径の量子化幅 [m]。@see _resolveAerialDistanceM */
    static readonly AERIAL_DISTANCE_QUANTUM_M = 10.0;

    /**
     * LUT の計算に使う照度の量子化の比 (1 段の相対変化)。薄明の月光散乱は太陽の散乱より
     * 桁違いに暗く、1% の段差は見分けられない。
     */
    static readonly ILLUMINANCE_QUANTUM_RATIO = 1.01;
    private static readonly _ILLUMINANCE_LOG_STEP = Math.log( AtmosphereLUT.ILLUMINANCE_QUANTUM_RATIO );

    /**
     * 照度を対数で量子化する ({@link ILLUMINANCE_QUANTUM_RATIO} 刻み)。0 以下と非有限値は 0。
     *
     * @internal
     */
    static quantizeIlluminance( value: number ): number
    {
        if ( !( value > 0.0 ) || !Number.isFinite( value ) ) return 0.0;
        const step = AtmosphereLUT._ILLUMINANCE_LOG_STEP;
        return Math.exp( Math.round( Math.log( value ) / step ) * step );
    }

    /**
     * 部分更新を許す太陽/月のフレーム間ステップ上限 (cos)。
     * 1.6°/frame は Clock 6h/s 再生 (60fps で 1.5°/frame) をカバーする値。
     * 周回中の最大時差は (groups-1) ステップ = 約 4.8° で、低周波な空気遠近では
     * 深度グループ間の時差として知覚されない。
     */
    private static readonly _AP_PARTIAL_STEP_COS = Math.cos( 1.6 * Math.PI / 180.0 );
    static readonly AERIAL_PERSPECTIVE_TILE_SPACE   = 64;
}


namespace AtmosphereLUT {

export interface DebugStats {
    transmittance_ms: number;
    multi_scattering_ms: number;
    skyview_ms: number;
    aerial_ms: number;
    total_ms: number;
    frame_index: number;
    skipped_dynamic_frames: number;
    /** カメラの回転だけで Sky-View を計算せず AP だけを計算したフレーム数。 */
    skyview_reused_frames: number;
    skyview_step_count: number;
    aerial_step_count: number;
    dynamic_lut_frame_stride: number;
}

}


export default AtmosphereLUT;
