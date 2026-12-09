import FrameBuffer from "./FrameBuffer";
import GpuTexture from "./gpu/GpuTexture";
import TextureFormat from "./gpu/TextureFormat";
import SamplerState from "./gpu/SamplerState";
import RenderState from "./gpu/RenderState";
import Material from "./Material";
import GLEnv from "./GLEnv";
import PerformanceMonitor from "./PerformanceMonitor";
import { TonemapMode, tonemapModeCode } from "./TonemapMode";
import type Device from "./gpu/Device";
import BindGroupLayout from "./gpu/BindGroupLayout";
import RenderPass from "./gpu/RenderPass";
import RenderPipeline from "./gpu/RenderPipeline";
import type UniformBufferFormat from "./gpu/UniformBufferFormat";
import PipelineOptionCache from "./gpu/PipelineOptionCache";
import DrawPass from "./DrawPass";
import DrawRecorder from "./DrawRecorder";
import PostProcessQuad from "./PostProcessQuad";
import TonemapPipeline from "./TonemapPipeline";
import LdrPresentPipeline from "./LdrPresentPipeline";
import BloomExtractPipeline from "./BloomExtractPipeline";
import BloomBlurPipeline from "./BloomBlurPipeline";
import BloomDownsamplePipeline from "./BloomDownsamplePipeline";
import BloomUpsamplePipeline from "./BloomUpsamplePipeline";
import SunShaftsPipeline from "./SunShaftsPipeline";
import AeDownsamplePipeline from "./AeDownsamplePipeline";
import AeAdaptPipeline from "./AeAdaptPipeline";
import FxaaPipeline from "./FxaaPipeline";
import * as AtmosphereExposure from "./AtmosphereExposure";
import * as AtmosphereQuality from "./AtmosphereQuality";
import {
    AE_KEY, AE_EV_RANGE, AE_DT_CAP_S, AE_SPEED_DEFAULT,
    BLOOM_THRESHOLD_DEFAULT, BLOOM_INTENSITY_DEFAULT, BLOOM_RADIUS_DEFAULT, BLOOM_SOFT_KNEE_DEFAULT,
    SUN_SHAFTS_INTENSITY_DEFAULT, SUN_SHAFTS_DENSITY_DEFAULT, SUN_SHAFTS_DECAY_DEFAULT, SUN_SHAFTS_WEIGHT_DEFAULT,
    SUN_SHAFTS_SAMPLES,
} from "./ShaderConstants";
import { MaprayError, LogCode, markOnce } from "./MaprayError";


// 各パスの uniform ベクトルは、配列を毎フレーム作らず事前確保バッファへ書き込んで
// 渡す。uniform*fv は呼び出し時に値を読むので、バッファを共有してよい。Float32Array
// なら Material 側の Float64 → Float32 コピーも省ける。
const _tmp_texel_size    = new Float32Array( 2 );
const _tmp_sun_screen_pos = new Float32Array( 2 );
const _tmp_ae_params     = new Float32Array( 3 );
const _tmp_source_texel  = new Float32Array( 2 );
const _tmp_dest_texel    = new Float32Array( 2 );

// ガウスブラーの走査方向。水平 → 垂直の 2 パスで固定。
/**
 * 品質プリセットが MSAA のサンプル数を指定しないとき (`low` / `minimal`) に、MSAA の方式で使うサンプル数。
 * WebGPU は 1 と 4 だけを使えるので、4 になる。
 */
const MIN_MSAA_SAMPLES = 2;

const BLUR_DIRECTION_H = new Float32Array( [ 1.0, 0.0 ] );
const BLUR_DIRECTION_V = new Float32Array( [ 0.0, 1.0 ] );


type Variant = PostProcessQuad.Variant;


/** パスの uniform ブロックの並び。持たないパス (`ldr_present`) は `null` */
function uniformsOf( variant: Variant ): UniformBufferFormat | null
{
    const pass = PASS[variant];
    return "DRAW_UNIFORMS" in pass ? pass.DRAW_UNIFORMS : null;
}


/** パスごとのディスクリプタ。`Variant` からルックアップする唯一の表 */
const PASS = {
    "tonemap_composite": TonemapPipeline,
    "ldr_present":       LdrPresentPipeline,
    "bloom_extract":     BloomExtractPipeline,
    "bloom_blur":        BloomBlurPipeline,
    "bloom_downsample":  BloomDownsamplePipeline,
    "bloom_upsample":    BloomUpsamplePipeline,
    "sun_shafts":        SunShaftsPipeline,
    "ae_downsample":     AeDownsamplePipeline,
    "ae_adapt":          AeAdaptPipeline,
    "fxaa":              FxaaPipeline,
} as const;


/** パスごとの、テクスチャの名前からユニット番号。パイプラインと同じレイアウトの並びから取得する */
const TEXTURE_UNITS = Object.fromEntries( ( Object.keys( PASS ) as Variant[] ).map( variant => {
    const pass = PASS[variant];
    const draw = "DRAW_BINDINGS" in pass ? pass.DRAW_BINDINGS : undefined;
    return [ variant, RenderPipeline.textureUnits( PostProcessQuad.layoutsOf( draw, pass.TEXTURE_BINDINGS ) ) ];
} ) ) as { readonly [V in Variant]: RenderPipeline.TextureUnits };


/** `Material.bindGpuTexture` へ渡すテクスチャユニット番号 */
function unitOf( variant: Variant, name: string ): number
{
    return TEXTURE_UNITS[variant].require( name );
}


/**
 * アタッチメントを黒でクリアして始まるパスのディスクリプタ
 *
 * WebGPU ではフレーム途中のクリアができないので、パスを切り直して開始時の `loadOp` で表す。
 */
function clearingPass( fbo: FrameBuffer ): RenderPass
{
    const base = fbo.render_pass;

    // 描画ごとに再生成すると `Device.getPipeline` の同一性キャッシュを外し、
    // シェーダ全文のキーを組み直すことになる
    const known = _clearing_passes.get( base );
    if ( known !== undefined ) return known;

    const pass = base.with( {
        color: base.color_formats.map( format => ( {
            format, load_op: RenderPass.LoadOp.CLEAR, clear_value: CLEAR_BLACK,
        } ) ),
    } );
    _clearing_passes.set( base, pass );
    return pass;
}


const _clearing_passes = new WeakMap<RenderPass, RenderPass>();


/**
 * Clear pass for HDR scene FBO (color + depth + stencil).
 */
function sceneClearPass( fbo: FrameBuffer ): RenderPass
{
    const base = fbo.render_pass;
    const known = _scene_clear_passes.get( base );
    if ( known !== undefined ) return known;

    const depth_format = base.depth_format;
    const pass = base.with( {
        color: base.color_formats.map( format => ( {
            format, load_op: RenderPass.LoadOp.CLEAR, clear_value: CLEAR_BLACK,
        } ) ),
        depth_stencil: depth_format === null ? null : {
            format:              depth_format,
            depth_load_op:       RenderPass.LoadOp.CLEAR,
            depth_clear_value:   1,
            stencil_load_op:     RenderPass.LoadOp.CLEAR,
            stencil_clear_value: 0,
        },
    } );
    _scene_clear_passes.set( base, pass );
    return pass;
}


const _scene_clear_passes = new WeakMap<RenderPass, RenderPass>();


const CLEAR_BLACK: [ number, number, number, number ] = [ 0, 0, 0, 1 ];


// 毎フレーム作らない
const DISCARD_COLOR: Device.DiscardOption = { color: true };
const DISCARD_DEPTH: Device.DiscardOption = { depth: true };


/** キャンバスへの全画面転送。深度もカリングも使わない */
const PRESENT_STATE = new RenderState( {
    depth_test: false, depth_write: false, cull: RenderState.CullMode.NONE } );


/** bloom のミップ連鎖の上り。書き込み先 (下りの結果) へ加算する */
const BLOOM_UPSAMPLE_STATE = PRESENT_STATE.with( {
    blend: {
        src_color: RenderState.BlendFactor.ONE,
        dst_color: RenderState.BlendFactor.ONE,
        src_alpha: RenderState.BlendFactor.ONE,
        dst_alpha: RenderState.BlendFactor.ONE,
    },
} );


/**
 * HDR ポストプロセス・パイプライン
 *
 * シーン全体を RGBA16F FBO に描画し、Bloom 抽出 → ガウスぼかし →
 * ACES filmic tone mapping の統一パイプラインでキャンバスに出力する。
 *
 * @internal
 */
class PostProcessPipeline {

    /**
     * bloom 閾値の既定 [シーン輝度]。基準露出 ({@link AtmosphereExposure.SCENE_BASE_EXPOSURE})
     * で白になる輝度で、「白より明るい画素だけがブルームする」。
     */
    static readonly DEFAULT_BLOOM_THRESHOLD = BLOOM_THRESHOLD_DEFAULT;

    /** ミップ連鎖の bloom の段数 (抽出した半解像度を含む)。 */
    static readonly BLOOM_MIP_LEVELS = 6;

    /**
     * bloom 抽出が書く値に掛ける倍率。トーンマップでこの逆数を掛けて戻す。
     *
     * ミップ連鎖の上りは加算ブレンドなので、最上段には全段の和 (入力の最大値の
     * {@link BLOOM_MIP_LEVELS} 倍まで) が残り、fp16 を溢れ得る。段数以上の 2 の冪で割る。
     */
    static readonly BLOOM_STORAGE_SCALE = 1.0 / 8.0;

    /** 光芒の放射ブラーのサンプル数 (ShaderConstants.SUN_SHAFTS_SAMPLES)。 */
    static readonly SUN_SHAFTS_SAMPLES = SUN_SHAFTS_SAMPLES;

    /** 光芒に渡す太陽の画面座標の、画面中心からの最大距離 ([0,1] 単位)。 */
    static readonly SUN_SCREEN_POS_LIMIT = 100.0;

    /**
     * entity pass の無いフレームがこれだけ続いたら LDR FBO を解放する (60 fps で約 2 秒)。
     * @internal
     */
    static readonly LDR_RELEASE_UNUSED_FRAMES = 120;

    private _glenv: GLEnv;
    private _perf_monitor?: PerformanceMonitor;
    private _enabled: boolean;
    private _width: number;
    private _height: number;

    // FBOs (遅延確保。無効時は null)
    // _scene_fbo は RenderStage が描く先。MSAA のときだけ _hdr_fbo と別物になり、
    // マルチサンプルのレンダーバッファを持つ。ポストプロセスの各パスが読むのは
    // つねに単一サンプルの _hdr_fbo のカラーテクスチャ。
    private _scene_fbo: FrameBuffer | null = null;
    private _hdr_fbo: FrameBuffer | null = null;
    // bloom/shafts の半解像度中間 FBO。確保と解放は _ensureBloomBuffers() が決める。
    private _bloom_extract_fbo: FrameBuffer | null = null;
    private _bloom_blur_fbo: FrameBuffer | null = null;
    private _sun_shafts_fbo: FrameBuffer | null = null;
    // ミップ連鎖の bloom の 1/4 以下の段 (1 段目は _bloom_extract_fbo)。bloom_mode が
    // "wide" のときだけ確保し、そのときは _bloom_blur_fbo を持たない。
    private _bloom_mip_fbos: FrameBuffer[] = [];
    // FXAA の入力 (トーンマップの出力先)。medium 品質のときだけ確保する。
    private _fxaa_fbo: FrameBuffer | null = null;

    // エンティティをトーンマップ後に描くための LDR (表示色空間) FBO。
    // 深度はシーン FBO のレンダーバッファを adopt して共有する。
    // エンティティを描くフレームでのみ確保する (endScene に entity_pass あり)。
    private _ldr_frame_buffer: FrameBuffer | null = null;
    private _ldr_width: number = 0;
    private _ldr_height: number = 0;
    /** 共有している深度アタッチメント。設定し直すとラッパーが入れ替わるのでキャッシュのキーになる */
    private _ldr_depth_ref: GpuTexture | null = null;
    // MSAA のときのエンティティ描画先。canvas 転送の前に _ldr_frame_buffer へ解決する。
    private _ldr_ms_frame_buffer: FrameBuffer | null = null;

    private _tonemap_material: Material;
    private _ldr_present_material: Material;
    private _ae_downsample_material!: Material;
    private _ae_adapt_material!: Material;
    private _bloom_extract_material: Material;
    private _bloom_blur_material: Material;
    private _bloom_downsample_material: Material;
    private _bloom_upsample_material: Material;
    private _sun_shafts_material: Material;
    private _fxaa_material: Material;
    /** 無効な効果の代わりに tonemap へバインドする黒。デバイスが持つ */
    private readonly _black_texture: GpuTexture;

    // Screen quad
    /** フルスクリーンクアッド */
    private readonly _quad: PostProcessQuad.QuadGeometry;

    /** {@link _encodeQuad} の描画の中身 */
    private readonly _quad_draw: PostProcessQuad.QuadDrawSource;

    /** {@link _encodeQuad} がパスを開く前に記録した結果 */
    private readonly _quad_recorded = DrawRecorder.createRecorded();

    /** フルスクリーンクアッドを描くパス */
    private readonly _quad_pass: DrawPass;

    /** 描かずに消す・解決するだけのパス */
    private readonly _plain_pass: DrawPass;

    private _bloom_threshold: number;
    private _bloom_intensity: number;
    private _bloom_radius: number;
    private _bloom_soft_knee: number;
    private _bloom_mode: PostProcessPipeline.BloomMode = "compact";
    private _tonemap_exposure: number;
    private _scene_exposure: number;
    private _tonemap_mode: TonemapMode;
    private _apply_gamma: boolean;
    // 自動露出 (opt-in)。シーン平均対数輝度 (幾何平均) に露出を追従させる。
    private _auto_exposure: boolean;
    private _ae_bias: number;          // 露出補正 [EV]
    private _ae_speed: number;         // 適応速度 [1/s]
    private _ae_min_ev: number;        // 倍率の下限 [EV] (暗くする側)
    private _ae_max_ev: number;        // 倍率の上限 [EV] (明るくする側)
    private _ae_highlight_protection: boolean;  // 明るい画素が白飛びしない露出を上限にする
    private _ae_dark_compensation: number;      // 暗い場面を中立へ持ち上げる割合 [0, 1]
    private _ae_fbos?: FrameBuffer[];  // 縮小チェーン 64/16/4/1
    private _ae_adapt_fbos?: [FrameBuffer, FrameBuffer];  // 1×1 ping-pong
    private _ae_adapt_index = 0;
    private _ae_last_ms: number | null = null;

    // entity pass を渡されなかった連続フレーム数。LDR FBO の解放判定に使う。
    private _ldr_unused_frames = 0;
    private _quality_preset: PostProcessPipeline.QualityPreset;
    private _quality_features: AtmosphereQuality.Features;

    // アンチエイリアス。品質プリセットから決まる内部状態で、公開 API は持たない。
    // _aa_mode は「いま確保してある FBO 構成」で、_ensureBuffers() が
    // _resolveAntialiasMode() の結果とずれたときに張り直す。
    private _aa_mode: PostProcessPipeline.AntialiasMode = "none";
    private _aa_samples: number = 0;        // いま確保してある FBO のサンプル数
    private readonly _log?: MaprayError.Handler;

    // Sun shafts (オプション post-process パス)
    private _sun_shafts_enabled: boolean;
    private _sun_shafts_intensity: number;
    private _sun_shafts_density: number;
    private _sun_shafts_decay: number;
    private _sun_shafts_weight: number;
    private _sun_screen_pos_x: number = 0.5;
    private _sun_screen_pos_y: number = 0.5;
    private _sun_visible: boolean = false;

    private _debug_stats: PostProcessPipeline.DebugStats = {
        total_ms: 0,
        bloom_extract_ms: 0,
        bloom_blur_ms: 0,
        sun_shafts_ms: 0,
        tonemap_ms: 0,
        fxaa_ms: 0,
        resolve_ms: 0,
        entity_pass_ms: 0,
        present_ms: 0,
    };


    constructor( glenv: GLEnv, width: number, height: number, options?: PostProcessPipeline.Option )
    {
        this._glenv = glenv;
        this._perf_monitor = options?.perf_monitor;
        this._log = options?.log;
        this._enabled = true;
        this._width = Math.max( 1, width );
        this._height = Math.max( 1, height );

        // 閾値は HDR FBO と同じシーン単位 (露出適用前) の線形輝度 (Rec.709 加重)。
        this._bloom_threshold = options?.bloom_threshold ?? PostProcessPipeline.DEFAULT_BLOOM_THRESHOLD;
        // 0.02 はレンズが halo へ散乱させる光の割合 (実レンズで数 %) に基づく。
        // 太陽ディスクは物理輝度 (E_sun/Ω_sun ≈ 14706) なので、これより大きいと
        // ディスク由来のグレアだけで画面が飽和する。
        this._bloom_intensity = options?.bloom_intensity ?? BLOOM_INTENSITY_DEFAULT;
        this._bloom_radius = options?.bloom_radius ?? BLOOM_RADIUS_DEFAULT;
        this._bloom_soft_knee = options?.bloom_soft_knee ?? BLOOM_SOFT_KNEE_DEFAULT;
        this._tonemap_exposure = options?.exposure ?? 1.0;
        this._scene_exposure = AtmosphereExposure.SCENE_BASE_EXPOSURE;
        this._tonemap_mode = options?.tonemap_mode ?? TonemapMode.ACES;
        this._apply_gamma = options?.apply_gamma ?? true;
        this._auto_exposure = options?.auto_exposure ?? false;
        this._ae_bias = options?.auto_exposure_bias ?? 0.0;
        // 適応速度 [1/s]。_runAutoExposure の blend = 1 - exp(-dt · speed) に入るので、
        // 1.5 は残差が 1 秒で約 22%、2 秒で約 5% になる速さ (時定数 0.67 秒)。
        this._ae_speed = options?.auto_exposure_speed ?? AE_SPEED_DEFAULT;
        this._ae_min_ev = -AE_EV_RANGE;
        this._ae_max_ev = AE_EV_RANGE;
        this.setAutoExposureRange( options?.auto_exposure_min_ev ?? -AE_EV_RANGE,
                                   options?.auto_exposure_max_ev ??  AE_EV_RANGE );
        this._ae_highlight_protection = options?.auto_exposure_highlight_protection ?? false;
        this._ae_dark_compensation = 1.0;
        this.setAutoExposureDarkCompensation( options?.auto_exposure_dark_compensation ?? 1.0 );
        this._quality_preset = options?.quality_preset ?? "medium";
        this._quality_features = AtmosphereQuality.featuresOf( this._quality_preset );

        this._sun_shafts_enabled   = options?.sun_shafts_enabled   ?? false;
        // 光芒は物理モデルではないので絵作り値。入力が太陽ディスクの物理輝度
        // なので bloom_intensity と同じ桁へ揃える。
        this._sun_shafts_intensity = options?.sun_shafts_intensity ?? SUN_SHAFTS_INTENSITY_DEFAULT;
        this._sun_shafts_density   = options?.sun_shafts_density   ?? SUN_SHAFTS_DENSITY_DEFAULT;
        // decay / weight は見た目で決めた調整値で、sun_shafts.frag が u_decay の典型として
        // 書く 0.92〜0.99 より短く切っている。
        this._sun_shafts_decay     = options?.sun_shafts_decay     ?? SUN_SHAFTS_DECAY_DEFAULT;
        this._sun_shafts_weight    = Math.max( 0.0, options?.sun_shafts_weight ?? SUN_SHAFTS_WEIGHT_DEFAULT );

        // FBOs は _ensureBuffers() で遅延確保。コンストラクタでは生成しない。

        // Materials
        this._tonemap_material       = new PostProcessQuad.QuadMaterial( glenv );
        this._ldr_present_material   = new PostProcessQuad.QuadMaterial( glenv );
        this._bloom_extract_material = new PostProcessQuad.QuadMaterial( glenv );
        this._bloom_blur_material    = new PostProcessQuad.QuadMaterial( glenv );
        this._bloom_downsample_material = new PostProcessQuad.QuadMaterial( glenv );
        this._bloom_upsample_material   = new PostProcessQuad.QuadMaterial( glenv );
        this._sun_shafts_material    = new PostProcessQuad.QuadMaterial( glenv );
        this._fxaa_material          = new PostProcessQuad.QuadMaterial( glenv );
        this._ae_downsample_material = new PostProcessQuad.QuadMaterial( glenv );
        this._ae_adapt_material      = new PostProcessQuad.QuadMaterial( glenv );

        this._black_texture = glenv.device.fallbackTexture( BindGroupLayout.Fallback.BLACK );

        this._quad      = new PostProcessQuad.QuadGeometry( glenv.device );
        this._quad_draw = new PostProcessQuad.QuadDrawSource( this._quad );
        this._quad_pass   = new DrawPass( glenv );
        this._plain_pass  = new DrawPass( glenv );
    }


    dispose(): void
    {
        this._disposeBuffers();

        this._tonemap_material.dispose();
        this._ldr_present_material.dispose();
        this._bloom_extract_material.dispose();
        this._bloom_blur_material.dispose();
        this._bloom_downsample_material.dispose();
        this._bloom_upsample_material.dispose();
        this._sun_shafts_material.dispose();
        this._fxaa_material.dispose();
        this._ae_downsample_material.dispose();
        this._ae_adapt_material.dispose();
        this._quad.destroy();
    }


    get enabled(): boolean { return this._enabled; }

    /**
     * パイプラインの有効/無効を切り替える。
     *
     * false にすると HDR / bloom / shafts の FBO をすべて解放してメモリを返す
     * (マテリアル・シェーダーは保持し、再有効時の再コンパイルを避ける)。
     * true にすると次の _ensureBuffers() 呼び出し時に現在サイズで再確保する。
     */
    setEnabled( flag: boolean ): void
    {
        if ( this._enabled === flag ) return;
        this._enabled = flag;
        if ( !flag ) {
            this._disposeBuffers();
        }
    }

    /**
     * シーンの描画先。RenderStage がバインドして地表・建物・点群を描く。
     * MSAA のときはマルチサンプルの FBO を返す。
     */
    get hdr_frame_buffer(): FrameBuffer
    {
        this._ensureBuffers();
        // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
        return this._scene_fbo!;
    }


    /**
     * このフレームで効いているアンチエイリアスの種類。
     * 品質プリセットと実行環境から決まる。
     */
    get antialias_mode(): PostProcessPipeline.AntialiasMode
    {
        return this._resolveAntialiasMode();
    }


    /** MSAA のサンプル数。MSAA でないときは 0 */
    get antialias_samples(): number
    {
        return this._resolveMsaaSamples();
    }


    getDebugStats(): PostProcessPipeline.DebugStats
    {
        return { ...this._debug_stats };
    }


    // --- Parameters ---
    //
    // 利用者向けの入口は {@link RenderEffects} で、値域・既定値・単位の説明はそちらの
    // JSDoc が持つ。ここは実装側の受け口なので、クランプの範囲だけを各 setter に記す。

    /** Bloom を抽出する輝度の閾値 (HDR FBO と同じシーン単位の線形輝度)。 */
    get bloom_threshold(): number { return this._bloom_threshold; }
    /** @param threshold  0 未満は 0 にクランプする */
    setBloomThreshold( threshold: number ) { this._bloom_threshold = Math.max( 0.0, threshold ); }

    /** Bloom を最終画像へ加算する強さ。 */
    get bloom_intensity(): number { return this._bloom_intensity; }
    /** @param intensity  0 未満は 0 にクランプする */
    setBloomIntensity( intensity: number ) { this._bloom_intensity = Math.max( 0.0, intensity ); }

    /** Bloom のぼかし半径 (半解像度バッファ上のテクセル数)。 */
    get bloom_radius(): number { return this._bloom_radius; }
    /** @param radius  0.1 未満は 0.1 にクランプする (0 だとぼかしが成立しない) */
    setBloomRadius( radius: number ) { this._bloom_radius = Math.max( 0.1, radius ); }

    /** Bloom 抽出の閾値の柔らかさ。0 で硬い閾値、1 で最も滑らかに立ち上がる。 */
    get bloom_soft_knee(): number { return this._bloom_soft_knee; }
    /** @param soft_knee  0〜1 にクランプする */
    setBloomSoftKnee( soft_knee: number ) { this._bloom_soft_knee = Math.max( 0.0, Math.min( 1.0, soft_knee ) ); }

    /** bloom のぼかし方。"compact" (既定) か "wide"。 */
    get bloom_mode(): PostProcessPipeline.BloomMode { return this._bloom_mode; }

    setBloomMode( mode: PostProcessPipeline.BloomMode ) { this._bloom_mode = mode; }

    /** トーンマップ前に線形輝度へ掛ける露出 (利用者指定分)。 */
    get tonemap_exposure(): number { return this._tonemap_exposure; }
    /** @param exposure  0.01 未満は 0.01 にクランプする (0 で全黒になるのを防ぐ) */
    setTonemapExposure( exposure: number ) { this._tonemap_exposure = Math.max( 0.01, exposure ); }

    /** 大気パラメータ由来のシーン露出。Viewer が毎フレーム渡す。 */
    get scene_exposure(): number { return this._scene_exposure; }
    /** @param exposure  0.01 未満は 0.01 にクランプする */
    setSceneExposure( exposure: number ) { this._scene_exposure = Math.max( 0.01, exposure ); }

    /**
     * トーンマップで実際に掛かる露出。HDR FBO はシーン単位 (露出適用前) なので、
     * 利用者指定分と大気由来分の積をここで一本化する。
     */
    get effective_exposure(): number { return this._tonemap_exposure * this._scene_exposure; }

    /**
     * HDR FBO (トーンマップ前の線形シーン値) の画素を RGBA の float で読む。
     *
     * デバッグ出力 ({@link LightShadow.ShadowDebug.LIGHTING} など) の比を線形のまま検証するためのもので、
     * フレームの描画が終わった後 ({@link Viewer.addPostProcess} の中) で呼ぶ。読み出しは GPU と同期する。
     * WebGL2 だけで使える ({@link Device.readTargetSync} は WebGPU で float を読めない)。
     *
     * @param x,y    左下を原点とする画素の位置
     * @param dst    長さ `width × height × 4` 以上。行は下から並ぶ
     * @returns dst。HDR FBO が無いフレームは null
     * @internal
     */
    readLinearPixels( x: number, y: number, width: number, height: number, dst: Float32Array ): Float32Array | null
    {
        if ( !this._enabled || !this._hdr_fbo ) return null;
        const fbo = this._hdr_fbo;
        const pixels = this._glenv.device.readTargetSync( fbo.render_pass, fbo.targets, width, height, {
            x, y: fbo.height - y - height, float: true } );
        // readTargetSync の行は上から並ぶので、下からの並びへ戻す
        const row_length = width * 4;
        for ( let row = 0; row < height; ++row ) {
            const src = ( height - 1 - row ) * row_length;
            dst.set( pixels.subarray( src, src + row_length ), row * row_length );
        }
        return dst;
    }

    /**
     * 光芒の放射ブラーが取り得る増幅率の上限 (= 1 + weight·Σdecay^i)。
     * 蓄積は fp16 FBO に収まらないので、この値で割って保存し合成時に戻す。
     */
    get sun_shafts_gain(): number
    {
        const n = PostProcessPipeline.SUN_SHAFTS_SAMPLES;
        const d = this._sun_shafts_decay;
        const series = ( d >= 1.0 ) ? n : ( 1.0 - Math.pow( d, n ) ) / ( 1.0 - d );
        return 1.0 + this._sun_shafts_weight * series;
    }

    /**
     * 最終トーンマップの種類。
     * - {@link TonemapMode.ACES} (既定): ACES filmic 近似 (Stephen Hill fit)。フィルミック調の階調。
     * - {@link TonemapMode.EXPONENTIAL}: 指数（1-exp）圧縮。`oneil-classic` プリセットで使う。
     */
    get tonemap_mode(): TonemapMode { return this._tonemap_mode; }
    /** @param mode  {@link PostProcessPipeline.tonemap_mode} 参照 */
    setTonemapMode( mode: TonemapMode ) { this._tonemap_mode = mode; }

    /**
     * トーンマップ後に出力ガンマを適用するか。
     * false にすると線形値のままキャンバスへ出力する。
     */
    get apply_gamma(): boolean { return this._apply_gamma; }
    /** @param apply_gamma  {@link PostProcessPipeline.apply_gamma} 参照 */
    setApplyGamma( apply_gamma: boolean ) { this._apply_gamma = !!apply_gamma; }

    /**
     * 自動露出の有効/無効。有効にすると露出がシーン平均輝度 (対数平均) に
     * 時間追従する。既定は無効 (固定露出)。
     */
    get auto_exposure(): boolean { return this._auto_exposure; }
    /**
     * 無効から有効へ切り替えたときは適応の履歴を捨て、次のフレームで測光値へ即座に合わせる。
     *
     * @param enabled  自動露出を有効にするなら `true`
     */
    setAutoExposureEnabled( enabled: boolean ) {
        if ( enabled && !this._auto_exposure ) this._ae_last_ms = null;  // 有効化時は即応させる
        if ( !enabled && this._auto_exposure ) this._disposeAeBuffers();
        this._auto_exposure = enabled;
    }

    /** 自動露出の露出補正 [EV]。正で明るく。既定 0。 */
    get auto_exposure_bias(): number { return this._ae_bias; }
    /** @param bias  露出補正 [EV]。クランプしない */
    setAutoExposureBias( bias: number ) { this._ae_bias = bias; }

    /** 自動露出の適応速度 [1/s]。大きいほど速く追従。既定 1.5。 */
    get auto_exposure_speed(): number { return this._ae_speed; }
    /** @param speed  0.01 未満は 0.01 にクランプする (0 だと永久に追従しない) */
    setAutoExposureSpeed( speed: number ) { this._ae_speed = Math.max( 0.01, speed ); }

    /** 自動露出の倍率の下限 [EV]。既定 −{@link AE_EV_RANGE}。 */
    get auto_exposure_min_ev(): number { return this._ae_min_ev; }
    /** 自動露出の倍率の上限 [EV]。既定 +{@link AE_EV_RANGE}。 */
    get auto_exposure_max_ev(): number { return this._ae_max_ev; }
    /**
     * 自動露出の倍率の範囲 [EV] を設定する。min_ev ≤ 0 ≤ max_ev にクランプする
     * (倍率 1 = 中立露出を必ず含める)。非有限値は無視する。
     */
    setAutoExposureRange( min_ev: number, max_ev: number )
    {
        if ( !Number.isFinite( min_ev ) || !Number.isFinite( max_ev ) ) return;
        this._ae_min_ev = Math.min( 0, min_ev );
        this._ae_max_ev = Math.max( 0, max_ev );
    }

    /** 自動露出のハイライト保護 (明るい画素の平均を白飛び手前に収める露出を上限にする)。既定 false。 */
    get auto_exposure_highlight_protection(): boolean { return this._ae_highlight_protection; }
    /** @param enabled  ハイライト保護を使うなら `true` */
    setAutoExposureHighlightProtection( enabled: boolean ) { this._ae_highlight_protection = !!enabled; }

    /** 自動露出が暗い場面を中立へ持ち上げる割合 [0, 1]。1 で完全に補償、0 で暗い場面は増感しない。既定 1。 */
    get auto_exposure_dark_compensation(): number { return this._ae_dark_compensation; }
    /** @param ratio  [0, 1] にクランプ。非有限値は無視 */
    setAutoExposureDarkCompensation( ratio: number )
    {
        if ( !Number.isFinite( ratio ) ) return;
        this._ae_dark_compensation = Math.min( 1, Math.max( 0, ratio ) );
    }

    /** どのポストプロセスを走らせるかを決める品質ティア。 */
    get quality_preset(): PostProcessPipeline.QualityPreset { return this._quality_preset; }
    /** @param preset  Viewer が {@link Atmosphere.Quality} をそのまま渡す */
    setQualityPreset( preset: PostProcessPipeline.QualityPreset )
    {
        this._quality_preset   = preset;
        this._quality_features = AtmosphereQuality.featuresOf( preset );
    }

    // Sun shafts (radial light scatter, opt-in)

    /** 光芒 (sun shafts) パスを走らせるか。 */
    get sun_shafts_enabled(): boolean { return this._sun_shafts_enabled; }
    /** @param enabled  光芒を有効にするなら `true` */
    setSunShaftsEnabled( enabled: boolean ) { this._sun_shafts_enabled = !!enabled; }

    /** 光芒を最終画像へ加算する強さ。 */
    get sun_shafts_intensity(): number { return this._sun_shafts_intensity; }
    /** @param intensity  0 未満は 0 にクランプする */
    setSunShaftsIntensity( intensity: number ) { this._sun_shafts_intensity = Math.max( 0.0, intensity ); }

    /** 光芒の放射方向サンプル間隔の密度。大きいほど光条が太陽から遠くまで伸びる。 */
    get sun_shafts_density(): number { return this._sun_shafts_density; }
    /** @param density  0 未満は 0 にクランプする */
    setSunShaftsDensity( density: number ) { this._sun_shafts_density = Math.max( 0.0, density ); }

    /** 光芒のサンプルごとの減衰率。小さいほど早く消える。 */
    get sun_shafts_decay(): number { return this._sun_shafts_decay; }
    /** @param decay  0〜1 にクランプする (1 を超えるとサンプルが発散する) */
    setSunShaftsDecay( decay: number ) { this._sun_shafts_decay = Math.max( 0.0, Math.min( 1.0, decay ) ); }

    /** 光芒のサンプル 1 つあたりの重み。 */
    get sun_shafts_weight(): number { return this._sun_shafts_weight; }
    /** @param weight  0 未満は 0 にクランプする */
    setSunShaftsWeight( weight: number )
    {
        this._sun_shafts_weight = Math.max( 0.0, weight );
    }

    /**
     * 太陽のスクリーン位置を設定 (UV 単位 [0,1]、画面外も許容)。
     * Viewer._render() から毎フレーム呼ばれる前提。`visible` が false の場合は
     * shafts の効果を抑える (太陽が完全に視界外/反対側など)。
     */
    setSunScreenPosition( x: number, y: number, visible: boolean ): void
    {
        // sun_shafts.frag は mediump なので、太陽が視線から 90° 近くで発散した座標は fp16 で
        // inf になる。画面中心からの向きを保って縮める (この距離ならマスクは画面に掛からない)。
        const dx = x - 0.5;
        const dy = y - 0.5;
        const extent = Math.max( Math.abs( dx ), Math.abs( dy ) );
        const scale = ( extent > PostProcessPipeline.SUN_SCREEN_POS_LIMIT )
                    ? PostProcessPipeline.SUN_SCREEN_POS_LIMIT / extent : 1.0;
        this._sun_screen_pos_x = 0.5 + dx * scale;
        this._sun_screen_pos_y = 0.5 + dy * scale;
        this._sun_visible = visible;
    }


    /**
     * Canvas リサイズ時に呼び出す。
     *
     * FBO が確保済みの場合は即座にリサイズする。
     * FBO が未確保 (無効化中) の場合はサイズを記録するだけで、
     * 次の _ensureBuffers() 呼び出し時にそのサイズが使われる。
     */
    resize( width: number, height: number ): void
    {
        width = Math.max( 1, width );
        height = Math.max( 1, height );
        if ( width === this._width && height === this._height ) return;

        this._width = width;
        this._height = height;

        if ( !this._hdr_fbo ) return;

        this._hdr_fbo.setSize( width, height );
        if ( this._scene_fbo && this._scene_fbo !== this._hdr_fbo ) {
            this._scene_fbo.setSize( width, height );
        }
        this._fxaa_fbo?.setSize( width, height );
        const half_w = Math.max( 1, Math.floor( width / 2 ) );
        const half_h = Math.max( 1, Math.floor( height / 2 ) );
        // 未確保の中間 FBO は次の _ensureBloomBuffers() が現在サイズで確保する。
        this._bloom_extract_fbo?.setSize( half_w, half_h );
        this._bloom_blur_fbo?.setSize( half_w, half_h );
        this._sun_shafts_fbo?.setSize( half_w, half_h );
        // 段ごとに寸法が違うので張り直す。次の _ensureBloomBuffers() が確保する。
        this._disposeBloomMipBuffers();

        // シーン FBO の setSize は既存リソースを破棄するため、共有していた深度
        // レンダーバッファも失われる。LDR FBO は次の _ensureLdrBuffers() で
        // 新しいサイズ・新しい深度に張り直す。
        this._disposeLdrBuffer();
    }


    /**
     * シーンを描画する前にフレームバッファをクリアする。
     *
     * `FrameBuffer.bind()` で先にバインドすると、LUT の更新時に
     * `active_frame_buffer` のアサーションと衝突する。描画命令を記録しないパスを開き、`loadOp` でクリアする。
     * LUT の更新後に `_render()` でバインドする。
     */
    beginScene(): void
    {
        if ( !this._enabled ) return;

        this._ensureBuffers();

        // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
        const fbo = this._scene_fbo!;
        this._plain_pass.run( sceneClearPass( fbo ), fbo.targets, () => {} );
    }


    /**
     * シーン描画後: HDR FBO をアンバインドし、ポストプロセスパスを実行
     *
     * @param entity_pass  トーンマップ後に描くエンティティ描画。渡された場合は
     *   トーンマップの出力先を LDR FBO に切り替え、その FBO をバインドした状態で
     *   呼び出してから、キャンバスへ全画面転送する。渡されない場合は
     *   トーンマップがキャンバスへ直接出力する。引数にはバインドした LDR FBO を
     *   渡す (描画側がスナップショットのコピー元に使う)。
     */
    endScene( entity_pass?: ( target: FrameBuffer ) => void ): void
    {
        if ( !this._enabled || !this._hdr_fbo || !this._scene_fbo ) return;

        const measure_performance = !!this._perf_monitor?.enabled;
        const total_begin = measure_performance ? performance.now() : 0.0;
        this._debug_stats.bloom_extract_ms = 0.0;
        this._debug_stats.bloom_blur_ms    = 0.0;
        this._debug_stats.sun_shafts_ms    = 0.0;
        this._debug_stats.tonemap_ms       = 0.0;
        this._debug_stats.fxaa_ms          = 0.0;
        this._debug_stats.resolve_ms       = 0.0;
        this._debug_stats.entity_pass_ms   = 0.0;
        this._debug_stats.present_ms       = 0.0;

        // 深度はもう読まれないので、render pass が終わる unbind の前に破棄を宣言する。
        // bake 用の深度 blit はシーン描画中に済んでいる。entity_pass があるときは
        // LDR FBO が同じ深度で深度テストを続けるので、宣言は _runEntityPass() で行う。
        //
        // 中止されたフレーム (rendering_cancel / globe 未 READY / 0 サイズ canvas) は
        // HDR FBO を bind しないまま来る。無条件に unbind すると FrameBuffer が
        // "Invalid status" を投げるので、bind 済みのときだけ解除する。
        if ( FrameBuffer.getActiveFrameBuffer() === this._scene_fbo ) {
            if ( !entity_pass ) {
                this._discardDepth( this._scene_fbo );
            }
            this._scene_fbo.unbind();
        }

        // MSAA: 以降のパスはテクスチャとして読むので、まず単一サンプルへ解決する。
        if ( this._aa_mode === "msaa" ) {
            const resolve_begin = measure_performance ? performance.now() : 0.0;
            this._gpuBegin( "post.resolveScene" );
            this._resolveSceneColor();
            this._gpuEnd( "post.resolveScene" );
            if ( measure_performance ) this._debug_stats.resolve_ms = performance.now() - resolve_begin;
        }

        const hdr_texture = this._hdr_fbo.colorTexture();
        if ( !hdr_texture ) {
            if ( measure_performance ) this._debug_stats.total_ms = performance.now() - total_begin;
            return;
        }

        // bloom / shafts を持たない品質ではパスごとスキップする。
        const effects_quality = this._quality_features.post_effects;
        const bloom_enabled  = effects_quality && this._bloom_intensity > 0.0;
        const shafts_enabled = effects_quality && this._sun_shafts_enabled && this._sun_visible && this._sun_shafts_intensity > 0.0;

        let bloom_texture: GpuTexture = this._black_texture;
        let shafts_texture: GpuTexture = this._black_texture;

        if ( bloom_enabled || shafts_enabled ) {
            // --- Bloom Extract ---
            let begin = measure_performance ? performance.now() : 0.0;
            this._gpuBegin( "post.bloomExtract" );
            const extract_texture = this._runBloomExtract( hdr_texture );
            this._gpuEnd( "post.bloomExtract" );
            if ( measure_performance ) this._debug_stats.bloom_extract_ms = performance.now() - begin;

            // --- Sun Shafts (オプション) ---
            // bloom-extract の輝点を入力に放射状ブラー。bloom blur より前に
            // 走らせることで 「rays + soft halo」 の組み合わせが得られる。
            if ( shafts_enabled ) {
                begin = measure_performance ? performance.now() : 0.0;
                this._gpuBegin( "post.sunShafts" );
                shafts_texture = this._runSunShafts( extract_texture );
                this._gpuEnd( "post.sunShafts" );
                if ( measure_performance ) this._debug_stats.sun_shafts_ms = performance.now() - begin;
            }

            // --- Bloom Blur (H → V) ---
            if ( bloom_enabled ) {
                begin = measure_performance ? performance.now() : 0.0;
                this._gpuBegin( "post.bloomBlur" );
                bloom_texture = ( this._bloom_mip_fbos.length > 0 )
                              ? this._runBloomMipChain()
                              : this._runBloomBlur( extract_texture );
                this._gpuEnd( "post.bloomBlur" );
                if ( measure_performance ) this._debug_stats.bloom_blur_ms = performance.now() - begin;
            }
        }

        // --- Auto Exposure (opt-in、全パス極小 64²以下) ---
        let adapted_lum_texture: GpuTexture = this._black_texture;
        if ( this._auto_exposure ) {
            adapted_lum_texture = this._runAutoExposure( hdr_texture );
        }

        // --- Tonemap Composite → Canvas (または FXAA 入力 / LDR FBO) ---
        const use_fxaa = ( this._aa_mode === "fxaa" );
        this._trackLdrUsage( !!entity_pass );
        // エンティティの描画先。MSAA ではマルチサンプルの FBO になる。
        const entity_fb = entity_pass ? this._ensureLdrBuffers() : null;
        // FXAA を掛けるフレームは、トーンマップを一度 FXAA 入力へ書き出す。
        // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
        const tonemap_target = use_fxaa ? this._fxaa_fbo! : entity_fb;
        const tonemap_begin = measure_performance ? performance.now() : 0.0;
        this._gpuBegin( "post.tonemap" );
        this._runTonemapComposite( hdr_texture, bloom_texture, shafts_texture, adapted_lum_texture, tonemap_target );
        this._gpuEnd( "post.tonemap" );
        if ( measure_performance ) this._debug_stats.tonemap_ms = performance.now() - tonemap_begin;

        // --- FXAA (トーンマップ後・エンティティ描画前) ---
        if ( use_fxaa ) {
            const fxaa_begin = measure_performance ? performance.now() : 0.0;
            this._gpuBegin( "post.fxaa" );
            this._runFxaa( entity_fb );
            this._gpuEnd( "post.fxaa" );
            if ( measure_performance ) this._debug_stats.fxaa_ms = performance.now() - fxaa_begin;
        }

        // --- Entity Pass (LDR FBO) → Present (Canvas) ---
        // エンティティ描画は自前で GPU timer を張るため、ここでは包まない
        // (EXT_disjoint_timer_query_webgl2 はネストできない)。
        if ( entity_pass && entity_fb ) {
            const entity_begin = measure_performance ? performance.now() : 0.0;
            this._runEntityPass( entity_fb, entity_pass );
            if ( measure_performance ) this._debug_stats.entity_pass_ms = performance.now() - entity_begin;

            if ( this._aa_mode === "msaa" ) {
                const resolve_begin = measure_performance ? performance.now() : 0.0;
                this._gpuBegin( "post.resolveLdr" );
                this._resolveLdrColor();
                this._gpuEnd( "post.resolveLdr" );
                if ( measure_performance ) this._debug_stats.resolve_ms += performance.now() - resolve_begin;
            }

            const present_begin = measure_performance ? performance.now() : 0.0;
            this._gpuBegin( "post.present" );
            this._runPresent();
            this._gpuEnd( "post.present" );
            if ( measure_performance ) this._debug_stats.present_ms = performance.now() - present_begin;
        }

        // 半解像度の中間バッファの最後の読み手は tonemap。
        if ( bloom_enabled || shafts_enabled ) {
            // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
            this._discardColor( this._bloom_extract_fbo! );
            // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
            if ( shafts_enabled ) this._discardColor( this._sun_shafts_fbo! );
            for ( const fbo of this._bloom_mip_fbos ) this._discardColor( fbo );
        }

        if ( measure_performance ) this._debug_stats.total_ms = performance.now() - total_begin;
    }


    // --- Internal ---

    /**
     * GPU 計測区間を開始する。成否を保持しなくてよい理由は `GpuTimer.end` を参照。
     */
    private _gpuBegin( label: PerformanceMonitor.GpuLabel ): void
    {
        this._perf_monitor?.gpu.begin( label );
    }


    /**
     * GPU 計測区間を終了する。開始できていなければ何もしない。
     */
    private _gpuEnd( label: PerformanceMonitor.GpuLabel ): void
    {
        this._perf_monitor?.gpu.end( label );
    }


    /**
     * FBO が未確保なら現在の _width/_height で確保する。
     * 有効化直後・beginScene・hdr_frame_buffer getter から呼ばれる。
     *
     * bloom / shafts の中間 FBO は、scene/hdr FBO や AA とは独立に
     * {@link _ensureBloomBuffers} が毎回見直す。
     */
    private _ensureBuffers(): void
    {
        const aa_mode = this._resolveAntialiasMode();
        const aa_samples = this._resolveMsaaSamples();
        if ( this._scene_fbo && ( this._aa_mode !== aa_mode || this._aa_samples !== aa_samples ) ) {
            // サンプル数だけが変わる場合 (medium ⇄ high) も含め、シーン FBO は
            // 張り直す。AA に依存しない FBO はここでは解放しない。
            this._disposeSceneBuffersForAntialiasChange( aa_mode );
        }

        if ( !this._scene_fbo ) {
            this._aa_mode = aa_mode;
            this._aa_samples = aa_samples;

            const width = this._width;
            const height = this._height;

            if ( !this._hdr_fbo ) {
                this._hdr_fbo = this._createHDRFrameBuffer( width, height, aa_mode !== "msaa" );
            }
            this._scene_fbo = ( aa_mode === "msaa" ) ?
                this._createMultisampleSceneFrameBuffer( width, height, aa_samples ) :
                this._hdr_fbo;

            if ( aa_mode === "fxaa" && !this._fxaa_fbo ) {
                this._fxaa_fbo = this._createLdrFrameBuffer( width, height );
            }
        }

        this._ensureBloomBuffers();
    }


    /**
     * アンチエイリアス構成が変わったときに、新しい構成で使い回せない FBO だけを
     * 解放する。品質プリセットを跨ぐたびに全画面の FBO をすべて捨てて確保し直すと、
     * 切替のたびにフレームが飛ぶ。
     *
     * 解放するもの / しないもの:
     * - シーン FBO: 必ず解放。サンプル数とコンテナ種別 (レンダーバッファ/テクスチャ)
     *   が AA 構成そのものなので使い回せない
     * - 解決先の HDR FBO: 深度を持つかどうかだけが AA に依存する。MSAA の有無が
     *   変わらない切替 (medium ⇄ high のサンプル数変更、none ⇄ fxaa) では維持する
     * - FXAA の中間 FBO: fxaa を続けるなら維持
     * - bloom / shafts の半解像度 FBO: AA 非依存。要否の見直しは
     *   {@link _ensureBloomBuffers} が行うのでここでは触らない
     * - LDR FBO: シーン FBO の深度レンダーバッファを共有するので必ず張り直す
     *
     * サイズ変更は {@link resize} が setSize で追随するため、この経路には来ない。
     *
     * @param next_aa_mode  これから確保するアンチエイリアスの種類
     */
    private _disposeSceneBuffersForAntialiasChange( next_aa_mode: PostProcessPipeline.AntialiasMode ): void
    {
        const msaa_now  = ( this._aa_mode  === "msaa" );
        const msaa_next = ( next_aa_mode === "msaa" );

        if ( this._scene_fbo && this._scene_fbo !== this._hdr_fbo ) {
            this._scene_fbo.dispose();
        }
        this._scene_fbo = null;

        if ( msaa_now !== msaa_next ) {
            this._hdr_fbo?.dispose();
            this._hdr_fbo = null;
        }

        if ( next_aa_mode !== "fxaa" ) {
            this._fxaa_fbo?.dispose();
            this._fxaa_fbo = null;
        }

        this._disposeLdrBuffer();
    }


    /**
     * bloom / sun shafts の半解像度中間 FBO を、使う機能が有効なときだけ確保する。
     * 呼ばれるたびに品質プリセット・bloom_intensity・sun_shafts_enabled を見直し、
     * 不要になった FBO はここで解放する。プリセットを変えずに機能だけを OFF にしても
     * 確保し続けない。
     *
     * - bloom_extract: shafts の入力も兼ねるので、bloom か shafts のどちらかで必要
     * - bloom_blur: compact のぼかしパスでだけ使う (wide はミップ連鎖の FBO を使う)
     * - sun_shafts: sun_shafts_enabled だけで決める。sun_visible や intensity 0 は毎フレーム
     *   変わり得るので、条件に入れると太陽が画面の縁を出入りするたびに確保と解放を繰り返す
     *
     * endScene は対応する機能が有効なフレームでだけ各パスを呼ぶので、パスの中では
     * これらの FBO を確保済みとして non-null アサーションで扱う。
     */
    private _ensureBloomBuffers(): void
    {
        const effects_quality = this._quality_features.post_effects;
        const wants_bloom   = effects_quality && this._bloom_intensity > 0.0;
        const wants_shafts  = effects_quality && this._sun_shafts_enabled;
        const wants_extract = wants_bloom || wants_shafts;
        const wants_mip     = wants_bloom && this._bloom_mode === "wide";

        const half_w = Math.max( 1, Math.floor( this._width / 2 ) );
        const half_h = Math.max( 1, Math.floor( this._height / 2 ) );

        if ( wants_extract ) {
            if ( !this._bloom_extract_fbo ) {
                this._bloom_extract_fbo = this._createBloomFrameBuffer( half_w, half_h );
            }
        }
        else if ( this._bloom_extract_fbo ) {
            this._bloom_extract_fbo.dispose();
            this._bloom_extract_fbo = null;
        }

        if ( wants_bloom && !wants_mip ) {
            if ( !this._bloom_blur_fbo ) {
                this._bloom_blur_fbo = this._createBloomFrameBuffer( half_w, half_h );
            }
        }
        else if ( this._bloom_blur_fbo ) {
            this._bloom_blur_fbo.dispose();
            this._bloom_blur_fbo = null;
        }

        if ( wants_shafts ) {
            if ( !this._sun_shafts_fbo ) {
                this._sun_shafts_fbo = this._createBloomFrameBuffer( half_w, half_h );
            }
        }
        else if ( this._sun_shafts_fbo ) {
            this._sun_shafts_fbo.dispose();
            this._sun_shafts_fbo = null;
        }

        if ( wants_mip ) {
            if ( this._bloom_mip_fbos.length === 0 ) {
                let w = half_w;
                let h = half_h;
                for ( let i = 1; i < PostProcessPipeline.BLOOM_MIP_LEVELS; ++i ) {
                    w = Math.max( 1, w >> 1 );
                    h = Math.max( 1, h >> 1 );
                    this._bloom_mip_fbos.push( this._createBloomFrameBuffer( w, h ) );
                    if ( w === 1 && h === 1 ) break;
                }
            }
        }
        else {
            this._disposeBloomMipBuffers();
        }
    }


    private _disposeBloomMipBuffers(): void
    {
        for ( const fbo of this._bloom_mip_fbos ) fbo.dispose();
        this._bloom_mip_fbos.length = 0;
    }


    /**
     * MSAA のサンプル数の要求。品質プリセットが指定しないとき (0) は {@link MIN_MSAA_SAMPLES}
     */
    private _requestedMsaaSamples(): number
    {
        return Math.max( this._quality_features.msaa_samples, MIN_MSAA_SAMPLES );
    }


    /**
     * HDR シーンに掛けるアンチエイリアスの種類を、デバイスの方式 ({@link Device.antialias}) から決める。
     *
     * - `"msaa"`: シーンの描画先をマルチサンプルにする。サンプル数は品質プリセットが決める
     *   (`high` は 4、`medium` は 2、指定しない `low` / `minimal` は {@link MIN_MSAA_SAMPLES})。
     *   実行環境が RGBA16F のマルチサンプルに対応しないときは、代わりにここで FXAA を掛ける
     * - `"fxaa"`: ここでは掛けない。キャンバスへ写すときにデバイスが掛けるので、二重にならず、後から描くエンティティにも掛かる
     * - `"none"`: 掛けない
     */
    private _resolveAntialiasMode(): PostProcessPipeline.AntialiasMode
    {
        if ( this._glenv.device.antialias !== "msaa" ) return "none";
        if ( this._quantizeSamples( this._requestedMsaaSamples() ) >= 2 ) return "msaa";
        this._reportMsaaUnsupported();
        return "fxaa";
    }


    /** 実際に使う MSAA のサンプル数。MSAA でないときは 0 */
    private _resolveMsaaSamples(): number
    {
        if ( this._resolveAntialiasMode() !== "msaa" ) return 0;
        return this._quantizeSamples( this._requestedMsaaSamples() );
    }


    /**
     * 実際に使えるサンプル数へ丸める
     *
     * WebGL2 は `MAX_SAMPLES` 以下、WebGPU は仕様が保証する 1 と 4 だけに丸める。
     *
     * @param requested - プリセットが要求するサンプル数
     */
    private _quantizeSamples( requested: number ): number
    {
        return this._glenv.device.quantizeSampleCount( requested );
    }


    /** RGBA16F のマルチサンプルが使えず MSAA の代わりに FXAA を使うことをログに出す (毎フレーム呼ばれるので、2 回目からは出さない)。 */
    private _reportMsaaUnsupported(): void
    {
        const log = this._log;
        if ( !log || !markOnce( this, "MSAA" ) ) return;
        log( new MaprayError( LogCode.MISSING_CAPABILITY,
            "multisample RGBA16F render buffers are not available. " +
            "MSAA is disabled for the medium and high quality presets; FXAA is used instead.", { feature: "MSAA" } ) );
    }


    /**
     * FBO をすべて解放して null 化する。
     * マテリアル・シェーダーは保持し、再有効時の再コンパイルを回避する。
     */
    private _disposeBuffers(): void
    {
        if ( this._scene_fbo && this._scene_fbo !== this._hdr_fbo ) {
            this._scene_fbo.dispose();
        }
        this._scene_fbo = null;
        this._hdr_fbo?.dispose();
        this._hdr_fbo = null;
        this._fxaa_fbo?.dispose();
        this._fxaa_fbo = null;
        this._bloom_extract_fbo?.dispose();
        this._bloom_extract_fbo = null;
        this._bloom_blur_fbo?.dispose();
        this._bloom_blur_fbo = null;
        this._sun_shafts_fbo?.dispose();
        this._sun_shafts_fbo = null;
        this._disposeBloomMipBuffers();
        this._disposeAeBuffers();
        // 露出の設定を再適用した直後に過去の値が混ざらないよう、時間適応の履歴も消去する。
        this._ae_last_ms = null;
        this._disposeLdrBuffer();
    }


    /**
     * LDR FBO を現在サイズで確保する (サイズか共有深度が変わっていれば張り直す)。
     * 返値はエンティティの描画先。
     *
     * カラーは RGBA8 (トーンマップ済みの表示色)、深度はシーン FBO の
     * レンダーバッファを共有する。共有により、トーンマップ後に描く
     * エンティティがシーンの深度に対して正しく遮蔽される。
     *
     * MSAA のときはエンティティの輪郭もならすため、描画先をマルチサンプルの
     * FBO にする。キャンバスへ転送する前に _resolveLdrColor() で
     * 単一サンプルのテクスチャへ解決する。
     */
    private _ensureLdrBuffers(): FrameBuffer
    {
        const msaa = ( this._aa_mode === "msaa" );

        // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
        const scene_fbo = this._scene_fbo!;
        // レンダーバッファの深度だけ共有できる。テクスチャの深度は
        // `framebufferRenderbuffer` で設定できないので触らない
        const depth = scene_fbo.depthAttachment();
        const depth_ref = ( depth !== null && !depth.usage.sampled ) ? depth : null;

        if ( this._ldr_frame_buffer &&
             this._ldr_width === this._width &&
             this._ldr_height === this._height &&
             this._ldr_depth_ref === depth_ref &&
             ( msaa === !!this._ldr_ms_frame_buffer ) ) {
            // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
            return msaa ? this._ldr_ms_frame_buffer! : this._ldr_frame_buffer;
        }

        this._disposeLdrBuffer();

        // 転送用の単一サンプル。MSAA では解決先になるだけなので深度は設定しない
        this._ldr_frame_buffer = new FrameBuffer( this._glenv, this._width, this._height, {
            color_containers: [ this._ldrColorContainerOption() ],
            depth_container: ( depth_ref && !msaa )
                ? this._sharedDepthContainerOption( depth_ref ) : undefined,
        } );

        this._ldr_width     = this._width;
        this._ldr_height    = this._height;
        this._ldr_depth_ref = depth_ref;

        if ( !msaa ) return this._ldr_frame_buffer;

        // マルチサンプルはテクスチャにできないのでレンダーバッファで持つ
        this._ldr_ms_frame_buffer = new FrameBuffer( this._glenv, this._width, this._height, {
            color_containers: [ {
                type:   FrameBuffer.ContainerType.RENDER_BUFFER,
                option: { format: TextureFormat.Format.RGBA8 },
            } ],
            depth_container: depth_ref ? this._sharedDepthContainerOption( depth_ref ) : undefined,
            samples: scene_fbo.samples,
        } );

        return this._ldr_ms_frame_buffer;
    }


    /** 転送元にする LDR カラー。`_runPresent` がテクスチャとして読む */
    private _ldrColorContainerOption(): FrameBuffer.ColorContainerOption
    {
        return {
            type:   FrameBuffer.ContainerType.TEXTURE,
            option: { format: TextureFormat.Format.RGBA8, sampler: SamplerState.LINEAR_CLAMP },
        };
    }


    /**
     * シーン FBO の深度を設定する指定
     *
     * 共有する深度は DEPTH24_STENCIL8。クランプ用ポリゴンのステンシルテストが
     * LDR パスでも効くよう深度と一緒に設定する。
     *
     * @param depth - シーン FBO の深度アタッチメント
     */
    private _sharedDepthContainerOption( depth: GpuTexture ): FrameBuffer.DepthContainerOption
    {
        return { ...this._createDepthContainerOption(), adopt: depth };
    }


    /** LDR FBO を解放する。深度はシーン FBO の所有物なのでここでは削除しない。 */
    private _disposeLdrBuffer(): void
    {
        this._ldr_frame_buffer?.dispose();
        this._ldr_frame_buffer = null;
        this._ldr_ms_frame_buffer?.dispose();
        this._ldr_ms_frame_buffer = null;
        this._ldr_width = 0;
        this._ldr_height = 0;
        this._ldr_depth_ref = null;
    }


    /**
     * マルチサンプルのシーンカラーを単一サンプルの HDR FBO へ解決する。
     * bloom / sun shafts / 自動露出 / トーンマップはこの結果を読む。
     */
    private _resolveSceneColor(): void
    {
        // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
        this._resolveColor( this._scene_fbo!, this._hdr_fbo! );
    }


    /** エンティティを描き終えたマルチサンプル LDR を、転送用テクスチャへ解決する。 */
    private _resolveLdrColor(): void
    {
        if ( !this._ldr_ms_frame_buffer || !this._ldr_frame_buffer ) return;

        this._resolveColor( this._ldr_ms_frame_buffer, this._ldr_frame_buffer );

        // マルチサンプル側はここで読み終わり、次フレームはトーンマップの
        // フルスクリーンの上書きで始まる
        this._discardColor( this._ldr_ms_frame_buffer );
    }


    /**
     * マルチサンプルのカラーを単一サンプルへ解決する
     *
     * 描画を積まないパスで 1 回だけ解決する。描画したパスの終端に付けると、
     * 同じアタッチメントへ描くパスの数だけ解決してしまう。
     *
     * @throws Error
     * どちらかのカラーアタッチメントが無いとき
     */
    private _resolveColor( source: FrameBuffer, destination: FrameBuffer ): void
    {
        const target = destination.colorAttachment();
        if ( target === null ) {
            throw new Error( "mapray: cannot resolve without a color attachment" );
        }

        // resolve 元のディスクリプタとアタッチメントをそのまま使う。別に組むと WebGL2 が同じアタッチメントに対して
        // 2 つ目のフレームバッファを作ってしまう
        this._plain_pass.run( source.render_pass, { ...source.targets, resolve: [ target ] }, () => {} );
    }


    /**
     * FXAA を 1 パス掛ける。入力はトーンマップ済みの表示色。
     *
     * @param target  出力先。null なら既定フレームバッファ (キャンバス)
     */
    private _runFxaa( target: FrameBuffer | null ): void
    {
        // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
        const fxaa_fbo = this._fxaa_fbo!;
        const source   = fxaa_fbo.colorTexture()!;
        const material = this._fxaa_material;

        _tmp_texel_size[0] = 1.0 / this._width;
        _tmp_texel_size[1] = 1.0 / this._height;

        this._encodeQuad( "fxaa", material, this._passFor( target ), this._targetsFor( target ), () => {
            material.bindGpuTexture( unitOf( "fxaa", "u_source_texture" ), source );
            material.sendUniforms( FxaaPipeline.DRAW_UNIFORMS, {
                u_texel_size: _tmp_texel_size,
            } );
        } );

        // FXAA の入力はここで読み終わり、次フレームはトーンマップの全画面
        // 上書きで始まるため破棄を宣言する
        this._discardColor( fxaa_fbo );
    }


    private _runBloomExtract( hdr_texture: GpuTexture ): GpuTexture
    {
        // 呼び出し元 (endScene) が bloom_enabled||shafts_enabled のときだけ呼ぶため
        // _ensureBloomBuffers() が確保済み。non-null アサーション使用
        const fbo = this._bloom_extract_fbo!;
        const material = this._bloom_extract_material;

        this._encodeQuad( "bloom_extract", material, clearingPass( fbo ), fbo.targets, () => {
            material.bindGpuTexture( unitOf( "bloom_extract", "u_hdr_texture" ), hdr_texture );
            material.sendUniforms( BloomExtractPipeline.DRAW_UNIFORMS, {
                u_threshold: this._bloom_threshold,
                u_soft_knee: this._bloom_soft_knee,
                u_output_scale: PostProcessPipeline.BLOOM_STORAGE_SCALE,
            } );
        } );

        return fbo.colorTexture()!;
    }


    private _runBloomBlur( source_texture: GpuTexture ): GpuTexture
    {
        // 呼び出し元 (endScene) が bloom_enabled のときだけ呼ぶため
        // _ensureBloomBuffers() が確保済み。non-null アサーション使用
        const blur_fbo    = this._bloom_blur_fbo!;
        const extract_fbo = this._bloom_extract_fbo!;
        const material    = this._bloom_blur_material;
        const unit        = unitOf( "bloom_blur", "u_source_texture" );

        _tmp_texel_size[0] = 1.0 / blur_fbo.width;
        _tmp_texel_size[1] = 1.0 / blur_fbo.height;

        // --- Horizontal blur → bloom_blur_fbo ---
        this._encodeQuad( "bloom_blur", material, clearingPass( blur_fbo ), blur_fbo.targets, () => {
            material.bindGpuTexture( unit, source_texture );
            material.sendUniforms( BloomBlurPipeline.DRAW_UNIFORMS, {
                u_texel_size: _tmp_texel_size,
                u_direction:  BLUR_DIRECTION_H,
                u_radius:     this._bloom_radius,
            } );
        } );

        // --- Vertical blur → bloom_extract_fbo (ping-pong) ---
        const h_texture = blur_fbo.colorTexture()!;
        this._encodeQuad( "bloom_blur", material, clearingPass( extract_fbo ), extract_fbo.targets, () => {
            material.bindGpuTexture( unit, h_texture );
            material.sendUniforms( BloomBlurPipeline.DRAW_UNIFORMS, {
                u_texel_size: _tmp_texel_size,
                u_direction:  BLUR_DIRECTION_V,
                u_radius:     this._bloom_radius,
            } );
        } );

        // 水平ブラー結果はここで読み終わり、フレーム内で再利用されない
        // (次フレームは clear から始まる)
        this._discardColor( blur_fbo );

        return extract_fbo.colorTexture()!;
    }


    /**
     * ミップ連鎖で抽出をぼかす。
     *
     * 下りで 1/2 ずつ縮め、上りで粗い段を 1 つ上の段へ加算する。抽出の FBO が
     * 最上段を兼ね、全段の和がそこに残る。sun shafts は抽出を読むので、このパスより
     * 前に走らせること (endScene の順序)。
     */
    private _runBloomMipChain(): GpuTexture
    {
        // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
        const chain = [ this._bloom_extract_fbo!, ...this._bloom_mip_fbos ];

        // 下りは書き込み先を全画面で上書きするのでクリアしない
        const down      = this._bloom_downsample_material;
        const down_unit = unitOf( "bloom_downsample", "u_source_texture" );
        for ( let i = 1; i < chain.length; ++i ) {
            const src = chain[i - 1];
            const dst = chain[i];
            this._encodeQuad( "bloom_downsample", down, dst.render_pass, dst.targets, () => {
                down.bindGpuTexture( down_unit, src.colorTexture()! );
                _tmp_source_texel[0] = 1.0 / src.width;
                _tmp_source_texel[1] = 1.0 / src.height;
                down.sendUniforms( BloomDownsamplePipeline.DRAW_UNIFORMS, {
                    u_source_texel: _tmp_source_texel,
                } );
            } );
        }

        // 上りは下りの結果を残したまま加算する (BLOOM_UPSAMPLE_STATE)
        const up      = this._bloom_upsample_material;
        const up_unit = unitOf( "bloom_upsample", "u_source_texture" );
        for ( let i = chain.length - 1; i > 0; --i ) {
            const src = chain[i];
            const dst = chain[i - 1];
            this._encodeQuad( "bloom_upsample", up, dst.render_pass, dst.targets, () => {
                up.bindGpuTexture( up_unit, src.colorTexture()! );
                _tmp_source_texel[0] = 1.0 / src.width;
                _tmp_source_texel[1] = 1.0 / src.height;
                up.sendUniforms( BloomUpsamplePipeline.DRAW_UNIFORMS, {
                    u_source_texel: _tmp_source_texel,
                    u_radius:       this._bloom_radius,
                } );
            } );
        }

        return chain[0].colorTexture()!;
    }


    /**
     * bloom テクスチャに掛けるトーンマップ側の倍率の補正。ミップ連鎖は全段の和が
     * 残るので段数で割り、ガウスと同じく重みの合計を 1 にそろえる。
     */
    private get _bloom_normalization(): number
    {
        const levels = this._bloom_mip_fbos.length;
        return levels > 0 ? 1.0 / ( levels + 1 ) : 1.0;
    }


    private _runSunShafts( source_texture: GpuTexture ): GpuTexture
    {
        // 呼び出し元 (endScene) が shafts_enabled のときだけ呼ぶため
        // _ensureBloomBuffers() が確保済み。non-null アサーション使用
        const fbo      = this._sun_shafts_fbo!;
        const material = this._sun_shafts_material;

        _tmp_sun_screen_pos[0] = this._sun_screen_pos_x;
        _tmp_sun_screen_pos[1] = this._sun_screen_pos_y;

        this._encodeQuad( "sun_shafts", material, clearingPass( fbo ), fbo.targets, () => {
            material.bindGpuTexture( unitOf( "sun_shafts", "u_source_texture" ), source_texture );
            material.sendUniforms( SunShaftsPipeline.DRAW_UNIFORMS, {
                u_sun_screen_pos: _tmp_sun_screen_pos,
                // 光源マスクの半径は画面の縦を 1 とする単位で定義されている (sun_shafts.frag)
                u_aspect:         this._width / Math.max( this._height, 1 ),
                u_density:        this._sun_shafts_density,
                u_decay:          this._sun_shafts_decay,
                u_weight:         this._sun_shafts_weight,
                // 蓄積が fp16 FBO を溢れさせるので増幅率で割って保存し、tonemap で戻す
                u_inv_gain:       1.0 / this.sun_shafts_gain,
            } );
        } );

        return fbo.colorTexture()!;
    }


    private _runTonemapComposite( hdr_texture:         GpuTexture,
                                  bloom_texture:       GpuTexture,
                                  shafts_texture:      GpuTexture,
                                  adapted_lum_texture: GpuTexture,
                                  target:              FrameBuffer | null ): void
    {
        // target が null なら既定フレームバッファ (キャンバス) へ直接描画。
        // 非 null (= トーンマップ後にエンティティを描くフレーム) なら LDR FBO へ。
        const m = this._tonemap_material;

        // key 0.5 は組み込みプリセットの昼シーンで倍率 ≈ 1 になる中庸値。
        // 写真的な 0.18 を使うと有効化しただけで全体が暗くなるため採らない。
        _tmp_ae_params[0] = AE_KEY * Math.pow( 2.0, this._ae_bias );
        _tmp_ae_params[1] = Math.pow( 2.0, this._ae_min_ev );
        _tmp_ae_params[2] = Math.pow( 2.0, this._ae_max_ev );
        // bloom と shafts はどちらも BLOOM_STORAGE_SCALE を掛けた抽出結果から作られている
        const storage_inv = 1.0 / PostProcessPipeline.BLOOM_STORAGE_SCALE;

        this._encodeQuad( "tonemap_composite", m, this._passFor( target ),
                          this._targetsFor( target ), () => {
            m.bindGpuTexture( unitOf( "tonemap_composite", "u_hdr_texture" ),    hdr_texture );
            m.bindGpuTexture( unitOf( "tonemap_composite", "u_bloom_texture" ),  bloom_texture );
            m.bindGpuTexture( unitOf( "tonemap_composite", "u_shafts_texture" ), shafts_texture );
            m.bindGpuTexture( unitOf( "tonemap_composite", "u_adapted_lum" ),    adapted_lum_texture );
            m.sendUniforms( TonemapPipeline.DRAW_UNIFORMS, {
                u_bloom_intensity:  this._bloom_intensity * this._bloom_normalization * storage_inv,
                // shafts テクスチャは増幅率で割って保存されている (_runSunShafts)
                u_shafts_intensity: ( this._sun_shafts_enabled && this._sun_visible )
                                    ? this._sun_shafts_intensity * this.sun_shafts_gain * storage_inv : 0.0,
                u_exposure:         this.effective_exposure,
                u_tonemap_mode:     tonemapModeCode( this._tonemap_mode ),
                u_tonemap_gamma:    this._apply_gamma ? 1 : 0,
                u_auto_exposure:    this._auto_exposure ? 1.0 : 0.0,
                u_ae_params:        _tmp_ae_params,
            } );
        } );
    }


    /**
     * トーンマップ済みの LDR FBO にエンティティを描く。
     *
     * 深度は HDR パスの内容がそのまま残っている (LDR FBO が同じ深度
     * レンダーバッファを共有している) ため、エンティティは地形・建物・
     * 点群に対して遮蔽される。
     */
    private _runEntityPass( ldr_fb: FrameBuffer, entity_pass: ( target: FrameBuffer ) => void ): void
    {
        // push ではなく bind。エンコーダは `getActiveFrameBuffer` から描画先の
        // アタッチメントとフォーマットを取得するので、生のハンドルを積むと描画先を見失う
        ldr_fb.bind();

        entity_pass( ldr_fb );

        // 深度の最後の読み手はここ。次フレームは beginScene() の clear で始まるため
        // 破棄を宣言し、TBDR GPU の深度 store と次回 load を省略させる
        this._discardDepth( ldr_fb );

        ldr_fb.unbind();
    }


    /**
     * LDR FBO をキャンバスへ全画面 quad で転送する。
     *
     * WebGL2 ではキャンバスが MSAA (アンチエイリアスの方式が `"msaa"`) で確保されるため、
     * blitFramebuffer はサンプル数不一致で INVALID_OPERATION になる。
     * WebGPU でも方式が `"msaa"` ならキャンバスへ描くパスはマルチサンプルなので、同じ quad の描画で転送する。
     */
    private _runPresent(): void
    {
        // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
        const ldr_fbo  = this._ldr_frame_buffer!;
        const material = this._ldr_present_material;

        this._encodeQuad( "ldr_present", material, this._passFor( null ), this._targetsFor( null ), () => {
            material.bindGpuTexture( unitOf( "ldr_present", "u_source_texture" ),
                                    ldr_fbo.colorTexture()! );
        } );

        // LDR カラーはここで読み終わり、次フレームは tonemap のフルスクリーンの上書きで始まる
        this._discardColor( ldr_fbo );
    }


    /**
     * LDR FBO (+ MSAA のカラー) を、entity pass の無いフレームが続いたら解放する。
     *
     * 1080p・MSAA×4 で約 41 MB ある。遅延エンティティが一時的に消えただけ (カメラを
     * 振って画面外に出た等) で解放すると、戻るたびに作り直すことになるので猶予を置く。
     */
    private _trackLdrUsage( used: boolean ): void
    {
        if ( used ) {
            this._ldr_unused_frames = 0;
        }
        else if ( this._ldr_frame_buffer &&
                  ++this._ldr_unused_frames >= PostProcessPipeline.LDR_RELEASE_UNUSED_FRAMES ) {
            this._disposeLdrBuffer();
            this._ldr_unused_frames = 0;
        }
    }


    /** 自動露出用の FBO 群を解放する。 */
    private _disposeAeBuffers(): void
    {
        this._ae_fbos?.forEach( f => f.dispose() );
        this._ae_adapt_fbos?.forEach( f => f.dispose() );
        this._ae_fbos = undefined;
        this._ae_adapt_fbos = undefined;
    }


    /** 自動露出用の極小 FBO 群 (縮小チェーン 64/16/4/1 と 1×1 ping-pong) を遅延生成 */
    private _ensureAeBuffers(): void
    {
        if ( this._ae_fbos ) return;
        const make = ( size: number ) => {
            return new FrameBuffer( this._glenv, size, size, {
                color_containers: [{
                    type: FrameBuffer.ContainerType.TEXTURE,
                    option: {
                        format: TextureFormat.Format.RGBA16F,
                        sampler: SamplerState.LINEAR_CLAMP,
                    },
                }],
            } );
        };
        this._ae_fbos = [ make( 64 ), make( 16 ), make( 4 ), make( 1 ) ];
        this._ae_adapt_fbos = [ make( 1 ), make( 1 ) ];
    }


    /**
     * 自動露出: HDR → 対数輝度の縮小チェーン (64→16→4→1) → 1×1 時間適応。
     * 返値はこのフレームの適応済み平均対数輝度テクスチャ (1×1)。
     */
    private _runAutoExposure( hdr_texture: GpuTexture ): GpuTexture
    {
        this._ensureAeBuffers();
        const fbos = this._ae_fbos!;
        const adapt = this._ae_adapt_fbos!;

        // 縮小チェーン
        let source: GpuTexture = hdr_texture;
        let source_w = this._width, source_h = this._height;
        for ( let i = 0; i < fbos.length; ++i ) {
            const fbo = fbos[i];
            const m   = this._ae_downsample_material;
            const bound_source = source;
            const bound_w = source_w, bound_h = source_h;

            this._encodeQuad( "ae_downsample", m, fbo.render_pass, fbo.targets, () => {
                m.bindGpuTexture( unitOf( "ae_downsample", "u_source" ), bound_source );
                _tmp_source_texel[0] = 1.0 / bound_w;
                _tmp_source_texel[1] = 1.0 / bound_h;
                // 最初のステップは出力 1 テクセルが覆う source uv 範囲でタップを広げる (被覆率が
                // source テクセル間隔では足りない。ae_downsample.frag の FIRST_TAPS 参照)
                _tmp_dest_texel[0] = 1.0 / fbo.width;
                _tmp_dest_texel[1] = 1.0 / fbo.height;
                m.sendUniforms( AeDownsamplePipeline.DRAW_UNIFORMS, {
                    u_source_texel: _tmp_source_texel,
                    u_dest_texel:   _tmp_dest_texel,
                    u_first:        i === 0 ? 1.0 : 0.0,
                    // 利用者の tonemap 露出は含めない。自動露出の倍率の上に別に掛かる値なので
                    // (合成で u_exposure × 倍率)、測光に入れると打ち消し合って効かなくなる
                    u_meter_scale:  this._scene_exposure,
                } );
            } );

            source = fbo.colorTexture()!;
            source_w = fbo.width; source_h = fbo.height;
        }

        // 時間適応 (1×1 ping-pong)。有効化直後 (_ae_last_ms === null) は即応する。
        const now = performance.now();
        const dt = ( this._ae_last_ms === null ) ? null : Math.min( ( now - this._ae_last_ms ) / 1000.0, AE_DT_CAP_S );
        this._ae_last_ms = now;
        const blend = ( dt === null ) ? 1.0 : 1.0 - Math.exp( -dt * this._ae_speed );

        const prev = adapt[this._ae_adapt_index];
        const next = adapt[1 - this._ae_adapt_index];
        this._ae_adapt_index = 1 - this._ae_adapt_index;

        const am = this._ae_adapt_material;
        this._encodeQuad( "ae_adapt", am, next.render_pass, next.targets, () => {
            am.bindGpuTexture( unitOf( "ae_adapt", "u_current" ),  source );
            am.bindGpuTexture( unitOf( "ae_adapt", "u_previous" ), prev.colorTexture()! );
            am.sendUniforms( AeAdaptPipeline.DRAW_UNIFORMS, {
                u_blend:          blend,
                // 中立フォールバック (倍率 1 に相当する対数輝度)。tonemap 側の
                // key×2^bias と一致させ、ほぼ全画面が測光除外のとき倍率が 2^0 に収束する
                u_neutral_loglum: Math.log( AE_KEY * Math.pow( 2.0, this._ae_bias ) ),
                u_highlight_protection: this._ae_highlight_protection ? 1.0 : 0.0,
                u_dark_compensation:    this._ae_dark_compensation,
            } );
        } );

        return next.colorTexture()!;
    }


    /**
     * ポストプロセスが読む単一サンプルの HDR FBO を作る。
     *
     * @param with_depth  深度を持たせるか。MSAA のときはシーンをマルチサンプルの
     *   FBO へ描き、ここへはカラーだけを解決するので深度は要らない。
     */
    private _createHDRFrameBuffer( width: number, height: number, with_depth: boolean ): FrameBuffer
    {
        return new FrameBuffer( this._glenv, width, height, {
            color_containers: [{
                type: FrameBuffer.ContainerType.TEXTURE,
                option: {
                    format: TextureFormat.Format.RGBA16F,
                    sampler: SamplerState.LINEAR_CLAMP,
                },
            }],
            depth_container: with_depth ? this._createDepthContainerOption() : undefined,
        });
    }


    /**
     * MSAA のシーン FBO を作る。マルチサンプルテクスチャは WebGL2 に無く、FrameBuffer は
     * どちらのバックエンドでも受けないので、カラーも深度もレンダーバッファで確保し、endScene でカラーを
     * {@link _resolveColor} のリゾルブにより単一サンプルの HDR FBO へ解決する。
     */
    private _createMultisampleSceneFrameBuffer( width: number, height: number, samples: number ): FrameBuffer
    {
        return new FrameBuffer( this._glenv, width, height, {
            samples,
            color_containers: [{
                type: FrameBuffer.ContainerType.RENDER_BUFFER,
                option: {
                    format: TextureFormat.Format.RGBA16F,
                },
            }],
            depth_container: this._createDepthContainerOption(),
        });
    }


    /**
     * シーン FBO の深度の指定。
     *
     * 深度は 24bit + ステンシル 8bit で確保する。深度の精度は DEPTH_COMPONENT24 と
     * 同じで、ステンシルが加わるだけ。
     *   - クランプ用ポリゴン (Scene.draw_with_stencil) はステンシルを使う。
     *     深度のみの FBO にシーンを描くとステンシルテストが常に通り、
     *     ポリゴンが領域外へはみ出す。
     *   - RenderStage は BAKE エンティティ用に、この FBO から ground / structure の
     *     FBO (Scene.ts、DEPTH24_STENCIL8) へ深度を blit する。blitFramebuffer は
     *     深度の内部形式が一致しないと INVALID_OPERATION になる。
     */
    private _createDepthContainerOption(): FrameBuffer.DepthContainerOption
    {
        return {
            type: FrameBuffer.ContainerType.RENDER_BUFFER,
            option: {
                format: TextureFormat.Format.DEPTH24_STENCIL8,
            },
        };
    }


    /** 表示色 (RGBA8) の中間 FBO。FXAA の入力に使う。 */
    private _createLdrFrameBuffer( width: number, height: number ): FrameBuffer
    {
        return new FrameBuffer( this._glenv, width, height, {
            color_containers: [{
                type: FrameBuffer.ContainerType.TEXTURE,
                option: {
                    format: TextureFormat.Format.RGBA8,
                    sampler: SamplerState.LINEAR_CLAMP,
                },
            }],
        });
    }


    private _createBloomFrameBuffer( width: number, height: number ): FrameBuffer
    {
        return new FrameBuffer( this._glenv, width, height, {
            color_containers: [{
                type: FrameBuffer.ContainerType.TEXTURE,
                option: {
                    format: TextureFormat.Format.RGBA16F,
                    sampler: SamplerState.LINEAR_CLAMP,
                },
            }],
        });
    }


    /**
     * 描画先のパスのディスクリプタ。`null` はキャンバス
     *
     * どのパスも全画面を上書きするのでクリアしない (`LoadOp.LOAD`)。
     */
    private _passFor( target: FrameBuffer | null ): RenderPass
    {
        return target !== null ? target.render_pass : this._glenv.device.canvas_render_pass;
    }


    /**
     * 描画先のアタッチメント。`null` はキャンバスなので空で、次に開くキャンバスへのパスの中でリゾルブさせる。パスを開く直前にだけ呼ぶ
     *
     * キャンバスへのパスは、そのフレームでキャンバスへ描く最後のパスなので、パスの中でリゾルブさせる
     * ({@link Device.resolveCanvasInNextPass})。別にリゾルブのパスを開くと、マルチサンプルの色を読み直す分だけ重い。
     */
    private _targetsFor( target: FrameBuffer | null ): RenderPass.Targets
    {
        if ( target !== null ) return target.targets;
        this._glenv.device.resolveCanvasInNextPass();
        return {};
    }


    /** カラーの内容を捨てると宣言する */
    private _discardColor( fbo: FrameBuffer ): void
    {
        this._glenv.device.discardTargets( fbo.targets, DISCARD_COLOR );
    }


    /** 深度とステンシルの内容を捨てると宣言する */
    private _discardDepth( fbo: FrameBuffer ): void
    {
        this._glenv.device.discardTargets( fbo.targets, DISCARD_DEPTH );
    }


    /**
     * フルスクリーンクアッドを 1 枚、エンコーダへ積んで描く
     *
     * @param variant       - どのパスか
     * @param material      - そのパスのマテリアル
     * @param pass          - 描画先のディスクリプタ。クリアは開始時の `loadOp` で表す
     * @param targets       - 描画先のアタッチメント
     * @param setParameters - uniform とテクスチャをマテリアルへ送る処理
     */
    private _encodeQuad( variant:       Variant,
                         material:      Material,
                         pass:          RenderPass,
                         targets:       RenderPass.Targets,
                         setParameters: () => void ): void
    {
        const option   = this._optionFor( variant, pass );
        const draw     = this._quad_draw;
        const recorded = this._quad_recorded;

        // 送る処理は FrameBuffer のアタッチメントを遅延生成することがある (colorTexture)。WebGL2 でパスを開いた後に
        // 記録すると自動露出のパスの絵が変わる (どの GL 呼び出しかは特定していない) ので、開く前に記録する
        draw.send = setParameters;
        const recorder = this._quad_pass.recorder;
        recorder.record( material, option.bind_group_layouts, uniformsOf( variant ), draw, recorded );
        this._quad_pass.run( pass, targets, encoder => recorder.emit( encoder, option, recorded, draw ) );
    }


    /**
     * パイプラインのディスクリプタ
     *
     * @param variant - どのパスか
     * @param pass    - 描画先
     */
    private _optionFor( variant: Variant, pass: RenderPass ): RenderPipeline.Option
    {
        const pipeline = PASS[variant];
        return PipelineOptionCache.get( pipeline, pass, variant === "bloom_upsample" ? BLOOM_UPSAMPLE_STATE : PRESENT_STATE,
                                        pipeline.option );
    }


}


namespace PostProcessPipeline {

/**
 * bloom のぼかし方。{@link RenderEffects.BloomMode} と同じ値で、循環参照を避けるため
 * 型だけこちらに置く。
 * @see {@link PostProcessPipeline.setBloomMode}
 */
export type BloomMode = "compact" | "wide";

export interface Option {
    bloom_threshold?: number;
    bloom_intensity?: number;
    bloom_radius?: number;
    bloom_soft_knee?: number;
    exposure?: number;
    tonemap_mode?: TonemapMode;
    auto_exposure?: boolean;
    auto_exposure_bias?: number;
    auto_exposure_speed?: number;
    auto_exposure_min_ev?: number;
    auto_exposure_max_ev?: number;
    auto_exposure_highlight_protection?: boolean;
    auto_exposure_dark_compensation?: number;
    apply_gamma?: boolean;
    sun_shafts_enabled?: boolean;
    sun_shafts_intensity?: number;
    sun_shafts_density?: number;
    sun_shafts_decay?: number;
    sun_shafts_weight?: number;
    quality_preset?: QualityPreset;
    perf_monitor?: PerformanceMonitor;
    /** ログの出力先 (Viewer が Viewer.log を渡す) */
    log?: MaprayError.Handler;
}

// Viewer は Atmosphere.Quality をそのまま渡す。bloom / shafts と MSAA の可否は
// AtmosphereQuality の表が持つ (大気の品質と同じ 1 枚)。
export type QualityPreset = "minimal" | "low" | "medium" | "high";

/**
 * アンチエイリアスの種類。{@link QualityPreset} と実行環境から決まる内部状態。
 *
 * - `none`: なし (`low` / `minimal`)
 * - `msaa`: シーンをマルチサンプルで描き、ポストプロセスの前に解決する
 * - `fxaa`: トーンマップ後に 1 パスの後処理でエッジをならす。ティアではなく、
 *   実行環境が RGBA16F のマルチサンプルに対応しないときに、msaa の代わりに使う。
 */
export type AntialiasMode = "none" | "fxaa" | "msaa";

export interface DebugStats {
    total_ms: number;
    bloom_extract_ms: number;
    bloom_blur_ms: number;
    sun_shafts_ms: number;
    tonemap_ms: number;
    /** FXAA パス。FXAA でないフレームは 0 */
    fxaa_ms: number;
    /** MSAA の解決 (シーン + LDR)。MSAA でないフレームは 0 */
    resolve_ms: number;
    /** トーンマップ後の LDR FBO へのエンティティ描画。エンティティが無いフレームは 0 */
    entity_pass_ms: number;
    /** LDR FBO からキャンバスへの全画面転送。エンティティが無いフレームは 0 */
    present_ms: number;
}

}


export default PostProcessPipeline;
