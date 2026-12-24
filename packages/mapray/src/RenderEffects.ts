// PostProcessPipeline は型としてだけ参照する。PostProcessPipeline は RenderEffects を
// 参照しないので循環にはならない。
import PostProcessPipeline from "./PostProcessPipeline";
import { TonemapMode, checkTonemapMode } from "./TonemapMode";
import {
    AE_EV_RANGE, AE_SPEED_DEFAULT, BLOOM_INTENSITY_DEFAULT, BLOOM_RADIUS_DEFAULT, BLOOM_SOFT_KNEE_DEFAULT,
    SUN_SHAFTS_INTENSITY_DEFAULT, SUN_SHAFTS_DENSITY_DEFAULT, SUN_SHAFTS_DECAY_DEFAULT, SUN_SHAFTS_WEIGHT_DEFAULT,
} from "./ShaderConstants";
import { Enum, type EnumType } from "./util/type";


/**
 * 描画エフェクトの設定
 *
 * HDR パイプラインの有効化モード・トーンマップ・ブルーム・自動露出・サンシャフト・
 * 出力ガンマをまとめて保持する。{@link Viewer} は毎フレーム、この設定を内部の
 * HDR ポストプロセスパイプラインへ反映する。
 *
 * インスタンスは {@link Viewer} が常に 1 つ保持しており、{@link Viewer.render_effects}
 * から取得する。初期値は {@link Viewer.constructor} の `options.render_effects` に
 * {@link RenderEffects.Option} を渡して指定する。
 *
 * @example
 * ```ts
 * const viewer = new mapray.Viewer( "mapray-container", {
 *     atmosphere: new mapray.Atmosphere(),
 *     render_effects: { bloom_intensity: 1.0 },
 * } );
 * viewer.render_effects.setSunShaftsEnabled( true );
 * ```
 */
class RenderEffects {

    private _hdr_mode: RenderEffects.HDRMode;

    private _post_process_quality: RenderEffects.PostProcessQuality | undefined = undefined;

    private _tonemap_mode: TonemapMode;
    private _tonemap_exposure: number;

    private _bloom_threshold: number;
    private _bloom_intensity: number;
    private _bloom_radius: number;
    private _bloom_soft_knee: number;
    private _bloom_mode: RenderEffects.BloomMode = "compact";

    private _auto_exposure: boolean;
    private _auto_exposure_bias: number;
    private _auto_exposure_speed: number;
    private _auto_exposure_range: Readonly<[number, number]>;
    private _auto_exposure_highlight_protection: boolean;
    private _auto_exposure_dark_compensation: number;

    private _sun_shafts_enabled: boolean;
    private _sun_shafts_intensity: number;
    private _sun_shafts_density: number;
    private _sun_shafts_decay: number;
    private _sun_shafts_weight: number;

    private _apply_gamma: boolean;


    /**
     * @param options  各項目の初期値
     */
    constructor( options?: RenderEffects.Option )
    {
        this._hdr_mode = RenderEffects.HDRMode.AUTO;

        this._tonemap_mode     = TonemapMode.ACES;
        this._tonemap_exposure = 1.0;

        this._bloom_threshold = PostProcessPipeline.DEFAULT_BLOOM_THRESHOLD;
        this._bloom_intensity = BLOOM_INTENSITY_DEFAULT;
        this._bloom_radius    = BLOOM_RADIUS_DEFAULT;
        this._bloom_soft_knee = BLOOM_SOFT_KNEE_DEFAULT;

        this._auto_exposure       = false;
        this._auto_exposure_bias  = 0.0;
        this._auto_exposure_speed = AE_SPEED_DEFAULT;
        this._auto_exposure_range = Object.freeze( [ -AE_EV_RANGE, AE_EV_RANGE ] );
        this._auto_exposure_highlight_protection = false;
        this._auto_exposure_dark_compensation = 1.0;

        this._sun_shafts_enabled   = false;
        this._sun_shafts_intensity = SUN_SHAFTS_INTENSITY_DEFAULT;
        this._sun_shafts_density   = SUN_SHAFTS_DENSITY_DEFAULT;
        this._sun_shafts_decay     = SUN_SHAFTS_DECAY_DEFAULT;
        this._sun_shafts_weight    = SUN_SHAFTS_WEIGHT_DEFAULT;

        this._apply_gamma = true;

        this.__applyOptions( options );
    }


    /**
     * オプションの列挙値を検査する。
     *
     * Viewer は大気などを接続する前にこれを呼び、構築を中断しても外のオブジェクトを変えない。
     *
     * @param options  検査する項目
     *
     * @throws Error  `hdr_mode`・`tonemap_mode`・`bloom_mode` に定義されていない値を指定した場合
     *
     * @internal
     */
    static __checkOptions( options?: RenderEffects.Option ): void
    {
        if ( !options ) return;
        if ( options.hdr_mode     !== undefined ) checkHDRMode( options.hdr_mode );
        if ( options.tonemap_mode !== undefined ) checkTonemapMode( options.tonemap_mode );
        if ( options.bloom_mode   !== undefined ) checkBloomMode( options.bloom_mode );
    }


    /**
     * オプションの各項目を setter を通して書き込む (clamp を初期値にも効かせる)。
     *
     * Viewer は既定値で作ってから、大気・可視化クラスの保留を流した後にこれを呼ぶ。
     * constructor オプションを構築時点の書き込みとして、構築前のプリセットより後に置くため。
     *
     * @param options  書き込む項目。省略した項目は変えない
     * @internal
     */
    __applyOptions( options?: RenderEffects.Option ): void
    {
        if ( !options ) return;
        if ( options.hdr_mode             !== undefined ) this.setHDRMode( options.hdr_mode );
        if ( options.tonemap_mode         !== undefined ) this.setTonemapMode( options.tonemap_mode );
        if ( options.tonemap_exposure     !== undefined ) this.setTonemapExposure( options.tonemap_exposure );
        if ( options.bloom_threshold      !== undefined ) this.setBloomThreshold( options.bloom_threshold );
        if ( options.bloom_intensity      !== undefined ) this.setBloomIntensity( options.bloom_intensity );
        if ( options.bloom_radius         !== undefined ) this.setBloomRadius( options.bloom_radius );
        if ( options.bloom_soft_knee      !== undefined ) this.setBloomSoftKnee( options.bloom_soft_knee );
        if ( options.bloom_mode           !== undefined ) this.setBloomMode( options.bloom_mode );
        if ( options.auto_exposure        !== undefined ) this.setAutoExposureEnabled( options.auto_exposure );
        if ( options.auto_exposure_bias   !== undefined ) this.setAutoExposureBias( options.auto_exposure_bias );
        if ( options.auto_exposure_speed  !== undefined ) this.setAutoExposureSpeed( options.auto_exposure_speed );
        if ( options.auto_exposure_range  !== undefined ) this.setAutoExposureRange( options.auto_exposure_range[0], options.auto_exposure_range[1] );
        if ( options.auto_exposure_highlight_protection !== undefined ) {
            this.setAutoExposureHighlightProtection( options.auto_exposure_highlight_protection );
        }
        if ( options.auto_exposure_dark_compensation !== undefined ) {
            this.setAutoExposureDarkCompensation( options.auto_exposure_dark_compensation );
        }
        if ( options.sun_shafts_enabled   !== undefined ) this.setSunShaftsEnabled( options.sun_shafts_enabled );
        if ( options.sun_shafts_intensity !== undefined ) this.setSunShaftsIntensity( options.sun_shafts_intensity );
        if ( options.sun_shafts_density   !== undefined ) this.setSunShaftsDensity( options.sun_shafts_density );
        if ( options.sun_shafts_decay     !== undefined ) this.setSunShaftsDecay( options.sun_shafts_decay );
        if ( options.sun_shafts_weight    !== undefined ) this.setSunShaftsWeight( options.sun_shafts_weight );
        if ( options.apply_gamma          !== undefined ) this.setApplyGamma( options.apply_gamma );
    }


    /**
     * HDR パイプラインの有効化モードを取得する。
     *
     * @returns 現在の HDR パイプラインの有効化モード
     */
    get hdr_mode(): RenderEffects.HDRMode { return this._hdr_mode; }


    /**
     * HDR パイプラインの有効化モードを設定する。
     *
     * @param mode  HDR パイプラインの有効化モード
     *
     * @throws Error  {@link RenderEffects.HDRMode} に無い値を指定した場合
     *
     * @defaultValue {@link RenderEffects.HDRMode.AUTO}
     */
    setHDRMode( mode: RenderEffects.HDRMode ): void
    {
        checkHDRMode( mode );
        this._hdr_mode = mode;
    }


    /**
     * ポストプロセス (HDR・ブルーム・サンシャフト・トーンマップ) の品質を取得する。
     *
     * @returns 設定されている品質。未設定の場合は `undefined` (大気の品質に追従)
     */
    get post_process_quality(): RenderEffects.PostProcessQuality | undefined { return this._post_process_quality; }


    /**
     * ポストプロセス (HDR・ブルーム・サンシャフト・トーンマップ) の品質を設定する。
     *
     * {@link Viewer.applyDeviceProfile} は、プロファイルの値をここへ設定する。
     *
     * @param quality  品質。`undefined` の場合は大気の品質 ({@link Atmosphere.quality}) に追従する
     *
     * @throws Error  `undefined` でも {@link RenderEffects.PostProcessQuality} の値でもない場合
     *
     * @defaultValue undefined (大気の品質に追従)
     */
    setPostProcessQuality( quality: RenderEffects.PostProcessQuality | undefined ): void
    {
        if ( quality !== undefined && !POST_PROCESS_QUALITIES.includes( quality ) ) {
            throw new Error( "unknown post-process quality: " + String( quality ) );
        }
        this._post_process_quality = quality;
    }


    /**
     * 最終トーンマップの種類を取得する。
     *
     * @returns 現在のトーンマップの種類
     */
    get tonemap_mode(): TonemapMode { return this._tonemap_mode; }


    /**
     * 最終トーンマップの種類を設定する。
     *
     * - {@link TonemapMode.ACES}: ACES filmic 近似。フィルミック調の階調。
     * - {@link TonemapMode.EXPONENTIAL}: 指数（1-exp）圧縮。`oneil-classic` プリセットの発色カーブ。
     * - {@link TonemapMode.PBR_NEUTRAL}: Khronos PBR Neutral。表示域に収まる色をほぼ変えない。
     *
     * 組み込みのプリセットは {@link TonemapMode.ACES} で露出を較正してあるため、
     * 他の種類へ変更するとプリセットの明るさとルックが変化する。
     *
     * {@link Atmosphere.applyPreset} もプリセットに含まれるトーンマップをここへ
     * 書き込む。どちらも後から設定したほうが優先される。{@link Viewer} のコンストラクタより前に
     * 適用したプリセットは、`options.render_effects` より先に設定されたものとして扱う。
     *
     * HDR パイプラインを使用しないキャンバスへの直接描画でも、空・太陽・月・雲・水面と、
     * モデルの自己発光・局所光源・大気による照明の光には、シェーダー内で同一のトーンマップが掛かる。
     * 大気が無いときにモデルへ掛ける固定の陰影と、unlit のモデル・注釈エンティティの色はそのまま出力され、
     * トーンマップの影響を受けない。
     *
     * @param mode  トーンマップの種類
     *
     * @throws Error  {@link TonemapMode} に無い値を指定した場合
     *
     * @defaultValue {@link TonemapMode.ACES}
     */
    setTonemapMode( mode: TonemapMode ): void
    {
        checkTonemapMode( mode );
        this._tonemap_mode = mode;
    }


    /**
     * ブルームの広がり方を取得する。
     *
     * @returns 現在の広がり方
     */
    get bloom_mode(): RenderEffects.BloomMode { return this._bloom_mode; }


    /**
     * ブルームの広がり方を設定する。
     *
     * - {@link RenderEffects.BloomMode.COMPACT}: 明るい点のまわりに小さな暈が付く。
     * - {@link RenderEffects.BloomMode.WIDE}: 画面の広い範囲へ裾を引く。**描画が重くなる。**
     *
     * {@link RenderEffects.BloomMode.WIDE} の費用はシーンによって大きく違う。地形だけの
     * 場面ではほとんど増えないが、水面が画面を埋める場面では大きく重くなる。採用するなら
     * 実際の場面で計ること。
     *
     * @param mode  広がり方
     *
     * @throws Error  {@link RenderEffects.BloomMode} に無い値を指定した場合
     *
     * @defaultValue {@link RenderEffects.BloomMode.COMPACT}
     */
    setBloomMode( mode: RenderEffects.BloomMode ): void
    {
        checkBloomMode( mode );
        this._bloom_mode = mode;
    }


    /**
     * トーンマップ前の露出倍率を取得する。
     *
     * @returns 現在の露出倍率
     */
    get tonemap_exposure(): number { return this._tonemap_exposure; }


    /**
     * トーンマップ前の露出倍率を設定する。大きくすると画面全体が明るくなる。
     *
     * @param value  露出倍率。0.01 以上
     *
     * @defaultValue `1.0`
     */
    setTonemapExposure( value: number ): void { if ( !Number.isFinite( value ) ) return; this._tonemap_exposure = Math.max( 0.01, value ); }


    /**
     * ブルームを抽出する輝度の閾値を取得する。
     *
     * @returns 現在の閾値
     */
    get bloom_threshold(): number { return this._bloom_threshold; }


    /**
     * ブルームを抽出する輝度の閾値を設定する。この値を超えた部分がにじみの元になる。
     *
     * 単位は露出適用前のシーン輝度。既定値は基準露出で白になる輝度なので、
     * 露出を上げてもブルームの掛かる範囲は変わらない。
     *
     * @param value  輝度の閾値。0.0 以上
     *
     * @defaultValue `0.1`
     */
    setBloomThreshold( value: number ): void { if ( !Number.isFinite( value ) ) return; this._bloom_threshold = Math.max( 0.0, value ); }


    /**
     * ブルームの強さを取得する。
     *
     * @returns 現在のブルームの強さ
     */
    get bloom_intensity(): number { return this._bloom_intensity; }


    /**
     * ブルームの強さを設定する。0 でブルームのパスごと省略される。
     *
     * @param value  ブルームの強さ。0.0（無効）以上
     *
     * @defaultValue `0.02`
     */
    setBloomIntensity( value: number ): void { if ( !Number.isFinite( value ) ) return; this._bloom_intensity = Math.max( 0.0, value ); }


    /**
     * ブルームのぼかし半径を取得する。
     *
     * @returns 現在のぼかし半径
     */
    get bloom_radius(): number { return this._bloom_radius; }


    /**
     * ブルームのぼかし半径を設定する。大きくするとにじみが広がる。
     *
     * @param value  ぼかし半径。0.1 以上
     *
     * @defaultValue `1.0`
     */
    setBloomRadius( value: number ): void { if ( !Number.isFinite( value ) ) return; this._bloom_radius = Math.max( 0.1, value ); }


    /**
     * ブルーム抽出の閾値の柔らかさを取得する。
     *
     * @returns 現在の閾値の柔らかさ
     */
    get bloom_soft_knee(): number { return this._bloom_soft_knee; }


    /**
     * ブルーム抽出の閾値の柔らかさを設定する。
     * 0 で閾値をまたぐ境界が硬くなり、1 で最も滑らかに立ち上がる。
     *
     * @param value  閾値の柔らかさ。0.0〜1.0
     *
     * @defaultValue `0.5`
     */
    setBloomSoftKnee( value: number ): void { if ( !Number.isFinite( value ) ) return; this._bloom_soft_knee = Math.max( 0.0, Math.min( 1.0, value ) ); }


    /**
     * 自動露出が有効かどうかを取得する。
     *
     * 有効でも、HDR パイプラインが有効でなければ露出は変わらない。
     * 自動露出を使うには {@link RenderEffects.HDRMode.ON} にする
     * ({@link RenderEffects.setAutoExposureEnabled} を参照)。
     *
     * @returns 有効なら `true`
     */
    get auto_exposure(): boolean { return this._auto_exposure; }


    /**
     * 自動露出の有効/無効を設定する。
     *
     * 有効にすると露出がシーンの平均輝度（対数平均）に時間追従する。
     * 無効のときは {@link RenderEffects.tonemap_exposure} の固定露出になる。
     *
     * 自動露出は HDR パイプラインの中でしか動かない。自動露出を使うには、
     * {@link RenderEffects.setHDRMode} で {@link RenderEffects.HDRMode.ON} にする。
     * {@link RenderEffects.HDRMode.AUTO} では大気表示で HDR パイプラインが有効になるときだけ動き、
     * {@link RenderEffects.HDRMode.OFF} では動かない。
     *
     * @param enabled  有効にするなら `true`
     *
     * @defaultValue `false`
     */
    setAutoExposureEnabled( enabled: boolean ): void { this._auto_exposure = !!enabled; }


    /**
     * 自動露出の露出補正を取得する。
     *
     * @returns 現在の露出補正 [EV]
     */
    get auto_exposure_bias(): number { return this._auto_exposure_bias; }


    /**
     * 自動露出の露出補正を設定する。正の値で明るく、負の値で暗くなる。
     *
     * @param value  露出補正 [EV]
     *
     * @defaultValue `0.0`
     */
    setAutoExposureBias( value: number ): void { if ( !Number.isFinite( value ) ) return; this._auto_exposure_bias = value; }


    /**
     * 自動露出の適応速度を取得する。
     *
     * @returns 現在の適応速度 [1/s]
     */
    get auto_exposure_speed(): number { return this._auto_exposure_speed; }


    /**
     * 自動露出の適応速度を設定する。大きいほど明るさの変化に速く追従する。
     *
     * @param value  適応速度 [1/s]。0.01 以上
     *
     * @defaultValue `1.5`
     */
    setAutoExposureSpeed( value: number ): void { if ( !Number.isFinite( value ) ) return; this._auto_exposure_speed = Math.max( 0.01, value ); }


    /**
     * 自動露出の倍率の範囲を取得する。
     *
     * 返す配列は変更できない。範囲を変えるには {@link RenderEffects.setAutoExposureRange} を呼ぶ。
     *
     * @returns 倍率の範囲 [下限, 上限] [EV]
     */
    get auto_exposure_range(): Readonly<[number, number]> { return this._auto_exposure_range; }


    /**
     * 自動露出の倍率の範囲を設定する。
     *
     * 自動露出は {@link RenderEffects.tonemap_exposure} に 2^min_ev 〜 2^max_ev の倍率を掛ける。
     * 夜に強い局所光源を置く場面では、下限を大きく下げる (例: −16) と明るい被写体に合わせて
     * 露出が絞られ、白飛びが局所光源の近くだけになる。上限を大きくすると暗い場面で増感しすぎる。
     *
     * @param min_ev  倍率の下限 [EV] (0 以下)
     * @param max_ev  倍率の上限 [EV] (0 以上)
     *
     * @defaultValue min_ev = `-2`, max_ev = `2`
     */
    setAutoExposureRange( min_ev: number, max_ev: number ): void
    {
        this._auto_exposure_range = Object.freeze( [ min_ev, max_ev ] );
    }


    /**
     * 自動露出のハイライト保護が有効かどうかを取得する。
     *
     * @returns 有効なら `true`
     */
    get auto_exposure_highlight_protection(): boolean { return this._auto_exposure_highlight_protection; }


    /**
     * 自動露出のハイライト保護を設定する。
     *
     * 自動露出は画面全体の平均輝度に露出を合わせるため、夜の暗い街に局所光源を置くと
     * 増感して照らされた領域が白飛びしやすい。有効にすると、高輝度ピクセルの平均が白飛び手前に
     * 収まる露出を上限とする (高輝度領域が狭い場合は面積に応じて効果を弱める)。
     * 高輝度ピクセルの判定は、自動露出の倍率と {@link RenderEffects.tonemap_exposure} を掛ける前の
     * 輝度で行うため、増感した場面では表示色が白に近くても対象外となるピクセルがある。
     * 露出の引き下げ量は平均輝度に基づく露出から最大 1 EV までとし、{@link RenderEffects.setAutoExposureRange} で
     * 指定した下限より下にはならない。強い光源を近傍に配置した場合は、1 EV では白飛びが残ることがある。
     *
     * @param enabled  有効にするなら `true`
     *
     * @defaultValue `false`
     */
    setAutoExposureHighlightProtection( enabled: boolean ): void
    {
        this._auto_exposure_highlight_protection = !!enabled;
    }


    /**
     * 自動露出の暗部補償率を取得する。
     *
     * @returns 暗い場面を明るく補償する割合
     */
    get auto_exposure_dark_compensation(): number { return this._auto_exposure_dark_compensation; }


    /**
     * 自動露出の暗部補償率を設定する。
     *
     * 自動露出は画面の平均輝度を一定に保とうとするため、夜の街も昼のように明るく増感される。
     * 平均輝度が目標値より暗いとき、その差 (EV) のうちこの割合のみを補償する。
     * `1` で差をすべて補償し、`0` で暗い場面を増感しない (夜間シーンの暗さを維持する)。
     * 目標値より明るい場面を絞る側には影響しない。
     *
     * @param ratio  補償する割合 [0, 1]
     *
     * @defaultValue `1`
     */
    setAutoExposureDarkCompensation( ratio: number ): void
    {
        this._auto_exposure_dark_compensation = ratio;
    }


    /**
     * サンシャフト（太陽から放射状に伸びる光芒）が有効かどうかを取得する。
     *
     * @returns 有効なら `true`
     */
    get sun_shafts_enabled(): boolean { return this._sun_shafts_enabled; }


    /**
     * サンシャフト（太陽から放射状に伸びる光芒）の有効/無効を設定する。
     *
     * 太陽がカメラの背面にあるときは自動的に抑制される。
     *
     * @param enabled  有効にするなら `true`
     *
     * @defaultValue `false`
     */
    setSunShaftsEnabled( enabled: boolean ): void { this._sun_shafts_enabled = !!enabled; }


    /**
     * サンシャフトの強さを取得する。
     *
     * @returns 現在の強さ
     */
    get sun_shafts_intensity(): number { return this._sun_shafts_intensity; }


    /**
     * サンシャフトの強さを設定する。0 でサンシャフトのパスごと省略される。
     *
     * @param value  強さ。0.0（無効）以上
     *
     * @defaultValue `0.012`
     */
    setSunShaftsIntensity( value: number ): void { if ( !Number.isFinite( value ) ) return; this._sun_shafts_intensity = Math.max( 0.0, value ); }


    /**
     * サンシャフトの光芒の伸びを取得する。
     *
     * @returns 現在の光芒の伸び
     */
    get sun_shafts_density(): number { return this._sun_shafts_density; }


    /**
     * サンシャフトの光芒の伸びを設定する。大きくすると光芒が太陽から遠くまで伸びる。
     *
     * @param value  光芒の伸び。0.0 以上
     *
     * @defaultValue `1.0`
     */
    setSunShaftsDensity( value: number ): void { if ( !Number.isFinite( value ) ) return; this._sun_shafts_density = Math.max( 0.0, value ); }


    /**
     * サンシャフトの減衰率を取得する。
     *
     * @returns 現在の減衰率
     */
    get sun_shafts_decay(): number { return this._sun_shafts_decay; }


    /**
     * サンシャフトの減衰率を設定する。小さくすると光芒が太陽の近くで早く消える。
     *
     * @param value  減衰率。0.0〜1.0
     *
     * @defaultValue `0.71`
     */
    setSunShaftsDecay( value: number ): void { if ( !Number.isFinite( value ) ) return; this._sun_shafts_decay = Math.max( 0.0, Math.min( 1.0, value ) ); }


    /**
     * サンシャフトの各サンプルの重みを取得する。
     *
     * @returns 現在の重み
     */
    get sun_shafts_weight(): number { return this._sun_shafts_weight; }


    /**
     * サンシャフトの各サンプルの重みを設定する。大きくすると光芒全体が濃くなる。
     *
     * @param value  重み。0.0 以上
     *
     * @defaultValue `0.78`
     */
    setSunShaftsWeight( value: number ): void
    {
        if ( !Number.isFinite( value ) ) return;
        this._sun_shafts_weight = Math.max( 0.0, value );
    }


    /**
     * 出力ガンマを適用するかどうかを取得する。
     *
     * @returns 適用するなら `true`
     */
    get apply_gamma(): boolean { return this._apply_gamma; }


    /**
     * 出力ガンマ（2.2。トーンマップ後の値を 1/2.2 乗する）を適用するかどうかを設定する。
     *
     * sRGB の変換式（暗部が直線になる式）ではないので、暗い部分の表示色はそれとわずかに異なる。
     *
     * 無効にするとリニア輝度のままキャンバスへ出力するため、通常の表示環境では暗く沈んで見える。
     * 出力を外部のカラーマネジメント処理へ渡す場合にのみ無効にする。
     *
     * @param enabled  適用するなら `true`
     *
     * @defaultValue `true`
     */
    setApplyGamma( enabled: boolean ): void { this._apply_gamma = !!enabled; }


    /**
     * このフレームで HDR パイプラインを有効にするかどうかを判定する。
     *
     * @param atmosphere_required  大気が HDR パイプラインを要求しているか
     * @returns HDR パイプラインを有効にするなら `true`
     * @internal
     */
    __isPipelineRequired( atmosphere_required: boolean ): boolean
    {
        switch ( this._hdr_mode ) {
        case RenderEffects.HDRMode.ON:  return true;
        case RenderEffects.HDRMode.OFF: return false;
        default:                        return atmosphere_required;
        }
    }


    /**
     * 現在の設定を HDR ポストプロセスパイプラインへ反映する。
     *
     * Viewer が毎フレーム呼ぶ。パイプラインが遅延生成されても設定のタイミングを
     * 問わず反映されるよう、差分ではなく全項目を書き込む。
     *
     * @param pipeline  反映先のパイプライン
     * @internal
     */
    __syncToPipeline( pipeline: PostProcessPipeline ): void
    {
        pipeline.setTonemapMode( this._tonemap_mode );
        pipeline.setTonemapExposure( this._tonemap_exposure );
        pipeline.setBloomThreshold( this._bloom_threshold );
        pipeline.setBloomIntensity( this._bloom_intensity );
        pipeline.setBloomRadius( this._bloom_radius );
        pipeline.setBloomSoftKnee( this._bloom_soft_knee );
        pipeline.setBloomMode( this._bloom_mode );
        pipeline.setAutoExposureEnabled( this._auto_exposure );
        pipeline.setAutoExposureBias( this._auto_exposure_bias );
        pipeline.setAutoExposureSpeed( this._auto_exposure_speed );
        pipeline.setAutoExposureRange( this._auto_exposure_range[0], this._auto_exposure_range[1] );
        pipeline.setAutoExposureHighlightProtection( this._auto_exposure_highlight_protection );
        pipeline.setAutoExposureDarkCompensation( this._auto_exposure_dark_compensation );
        pipeline.setSunShaftsEnabled( this._sun_shafts_enabled );
        pipeline.setSunShaftsIntensity( this._sun_shafts_intensity );
        pipeline.setSunShaftsDensity( this._sun_shafts_density );
        pipeline.setSunShaftsDecay( this._sun_shafts_decay );
        pipeline.setSunShaftsWeight( this._sun_shafts_weight );
        pipeline.setApplyGamma( this._apply_gamma );
    }

}



namespace RenderEffects {


/**
 * @enum
 * ブルームの広がり方の列挙型
 *
 * {@link RenderEffects.setBloomMode} や {@link RenderEffects.bloom_mode} などで
 * 利用される値の型である。
 */
export const BloomMode = Enum({

    /**
     * 小さな暈 (既定値)
     *
     * 明るい点のまわりだけがにじむ。半解像度のぼかしを 1 往復するだけなので軽い。
     */
    COMPACT: "compact",


    /**
     * 広い裾
     *
     * にじみが画面の広い範囲へ薄く伸びる。逆光や夜景の華やかさが増す代わりに、
     * **描画が重くなる** ({@link RenderEffects.setBloomMode} 参照)。
     */
    WIDE: "wide",

});

/** @hidden */
export type BloomMode = EnumType<typeof BloomMode>;


/**
 * @enum
 * HDR パイプラインの有効化モードの列挙型
 *
 * {@link RenderEffects.setHDRMode} や {@link RenderEffects.hdr_mode} などで
 * 利用される値の型である。
 */
export const HDRMode = Enum({

    /**
     * 大気の状態に合わせて自動で切り替える (デフォルト)
     *
     * 大気の環境シェーダーが有効かつ品質プリセットが `minimal` 以外のときのみ
     * HDR パイプラインを有効にする。大気がない場合は無効となる。
     */
    AUTO: "auto",


    /**
     * 常に HDR パイプラインを有効にする
     *
     * 大気を持たない Viewer でもトーンマップ・ブルーム・自動露出・サンシャフトが
     * 利用できる。
     */
    ON: "on",


    /**
     * 常にキャンバスへ直接描画する (LDR 直描画)
     *
     * HDR フレームバッファおよびポストプロセスのオーバーヘッドがなくなる。空・太陽・月・雲・水面は
     * シェーダー内で同一のトーンマップ ({@link RenderEffects.tonemap_mode} と
     * {@link RenderEffects.apply_gamma}) および露出 ({@link RenderEffects.tonemap_exposure} ×
     * 大気の露出) を適用するため明るさの基準は保たれるが、ブルーム・自動露出・サンシャフトは
     * 無効となる。地表・建物・点群は大気ライティングを適用せず、大気を使用しない場合と同じ
     * 時刻非依存の固定ライティングで描画する。
     */
    OFF: "off",

});

/** @hidden */
export type HDRMode = EnumType<typeof HDRMode>;


/**
 * @enum
 * ポストプロセス (HDR・ブルーム・サンシャフト・トーンマップ) の品質
 *
 * 値は {@link Atmosphere.Quality} と対応し、未設定の場合は大気の品質に追従する。
 * @see {@link RenderEffects.setPostProcessQuality}
 */
export const PostProcessQuality = Enum({

    /** 低スペック GPU 向けの最も軽量な品質 */
    MINIMAL: "minimal",

    /** ポストプロセスの解像度と更新頻度を抑えた軽量な品質 */
    LOW: "low",

    /** 標準的な品質と負荷のバランス */
    MEDIUM: "medium",

    /** 最も高品質な設定 */
    HIGH: "high",
});

/** @hidden */
export type PostProcessQuality = EnumType<typeof PostProcessQuality>;


/**
 * {@link RenderEffects} の初期値を指定するオプションの型
 *
 * {@link Viewer.constructor} の `options.render_effects` パラメータに指定する
 * 値の型である。省略した項目はデフォルト値となる。
 */
export interface Option {

    /**
     * HDR パイプラインの有効化モード
     *
     * @defaultValue {@link RenderEffects.HDRMode.AUTO}
     */
    hdr_mode?: HDRMode;

    /**
     * 最終トーンマップの種類
     *
     * @defaultValue {@link TonemapMode.ACES}
     */
    tonemap_mode?: TonemapMode;

    /**
     * トーンマップ前の露出倍率 (0.01 以上)
     *
     * @defaultValue 1.0
     */
    tonemap_exposure?: number;

    /**
     * ブルームを抽出する輝度の閾値 (露出適用前のシーン輝度、0.0 以上)
     *
     * @defaultValue 0.1
     */
    bloom_threshold?: number;

    /**
     * ブルームの強さ (0.0 以上)
     *
     * @defaultValue 0.02
     */
    bloom_intensity?: number;

    /**
     * ブルームのぼかし半径 (0.1 以上)
     *
     * @defaultValue 1.0
     */
    bloom_radius?: number;

    /**
     * ブルーム抽出の閾値の柔らかさ (0.0〜1.0)
     *
     * @defaultValue 0.5
     */
    bloom_soft_knee?: number;

    /**
     * ブルームの広がり
     *
     * @defaultValue {@link RenderEffects.BloomMode.COMPACT}
     */
    bloom_mode?: BloomMode;

    /**
     * 自動露出の有効/無効
     *
     * @defaultValue false
     */
    auto_exposure?: boolean;

    /**
     * 自動露出の露出補正 [EV]
     *
     * @defaultValue 0.0
     */
    auto_exposure_bias?: number;

    /**
     * 自動露出の適応速度 [1/s] (0.01 以上)
     *
     * @defaultValue 1.5
     */
    auto_exposure_speed?: number;

    /**
     * 自動露出の倍率の範囲 [下限, 上限] [EV]。{@link RenderEffects.setAutoExposureRange}
     *
     * @defaultValue [-2, 2]
     */
    auto_exposure_range?: [number, number];

    /**
     * 自動露出のハイライト保護。{@link RenderEffects.setAutoExposureHighlightProtection}
     *
     * @defaultValue false
     */
    auto_exposure_highlight_protection?: boolean;

    /**
     * 自動露出が暗い場面を明るくする割合。{@link RenderEffects.setAutoExposureDarkCompensation}
     *
     * @defaultValue 1
     */
    auto_exposure_dark_compensation?: number;

    /**
     * サンシャフトの有効/無効
     *
     * @defaultValue false
     */
    sun_shafts_enabled?: boolean;

    /**
     * サンシャフトの強さ (0.0 以上)
     *
     * @defaultValue 0.012
     */
    sun_shafts_intensity?: number;

    /**
     * サンシャフトの光芒の伸び (0.0 以上)
     *
     * @defaultValue 1.0
     */
    sun_shafts_density?: number;

    /**
     * サンシャフトの減衰率 (0.0〜1.0)
     *
     * @defaultValue 0.71
     */
    sun_shafts_decay?: number;

    /**
     * サンシャフトの各サンプルの重み (0.0 以上)
     *
     * @defaultValue 0.78
     */
    sun_shafts_weight?: number;

    /**
     * 出力ガンマの適用
     *
     * @defaultValue true
     */
    apply_gamma?: boolean;

}


} // namespace RenderEffects


const POST_PROCESS_QUALITIES: readonly RenderEffects.PostProcessQuality[] = Object.values( RenderEffects.PostProcessQuality );
const HDR_MODES: readonly RenderEffects.HDRMode[] = Object.values( RenderEffects.HDRMode );
const BLOOM_MODES: readonly RenderEffects.BloomMode[] = Object.values( RenderEffects.BloomMode );


function checkHDRMode( mode: RenderEffects.HDRMode ): void
{
    if ( !HDR_MODES.includes( mode ) ) {
        throw new Error( "unknown HDR mode: " + String( mode ) );
    }
}

function checkBloomMode( mode: RenderEffects.BloomMode ): void
{
    if ( !BLOOM_MODES.includes( mode ) ) {
        throw new Error( "unknown bloom mode: " + String( mode ) );
    }
}



export default RenderEffects;
