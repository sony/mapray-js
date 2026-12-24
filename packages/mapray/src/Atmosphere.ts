import Mesh from "./Mesh";
import { SKY_PLANET_RADIUS, SKY_ATMOSPHERE_TOP_RADIUS } from "./ShaderConstants";
import GeoMath, { Matrix, Vector3 } from "./GeoMath";
import GeoPoint from "./GeoPoint";
import ExtrasState from "./ExtrasState";
import SkyMaterial from "./SkyMaterial";
import AtmosphereLUT from "./AtmosphereLUT";
import type SurfaceMaterial from "./SurfaceMaterial";
import * as AtmosphereProfile from "./AtmosphereProfile";
import { TonemapMode, checkTonemapMode } from "./TonemapMode";
import * as ParameterRouting from "./ParameterRouting";

import Viewer from "./Viewer";
import GLEnv from "./GLEnv";
import RenderStage from "./RenderStage";
import { AtmosphereLightingMode, resolveMoonIlluminance,
         resolveSunGlowIntensity, resolveMoonGlowIntensity } from "./AtmosphereLighting";
import * as AtmosphereExposure from "./AtmosphereExposure";
import * as AtmosphereQuality from "./AtmosphereQuality";
import * as HDRPipelineDecision from "./HDRPipelineDecision";
import type RenderEffects from "./RenderEffects";
import { Enum, type EnumType } from "./util/type";
import { MaprayError, LogCode, LogLevel, LogSource } from "./MaprayError";


/** Viewer に接続していない大気が HDR の判定に使う {@link RenderEffects.hdr_mode} (AUTO)。 */
const AUTO_HDR_MODE: Pick<RenderEffects, "__isPipelineRequired"> = {
    __isPipelineRequired: ( atmosphere_required: boolean ) => atmosphere_required,
};


// 既定値は FILMIC_PHYSICAL プリセット準拠 (`new Atmosphere()` の素の見た目 =
// 既定プリセット)。ただし quality だけは負荷既定として "medium" を維持する
// (見た目は high と同等で、LUT 更新頻度・精度のみ異なる)。
//
// moon_illuminance / aureole_intensity は持ち主 (Moon / Sun) を読むアクセサで、
// constructor で足す。値を写すと、持ち主へ直接書かれたときに同期する口が要る。
const DEFAULT_PARAMETERS = Object.freeze( {
    g_kr: 0.0025,
    g_km: 0.001,
    g_exposure: -2.0,
    multi_scattering: 1.0,
    exposure_scale: 1.40,
    mie_g: 0.80,
    quality: "medium",
    // 距離系はすべて m (内部 LUT へ渡す境界で km へ換算する)。
    atmosphere_height: 60000.0,
    rayleigh_distribution: 8000.0,
    mie_distribution: 1200.0,
    aerial_perspective_blend: 1.0,
    aerial_perspective_distance: 278600.0,
    // 地表/建物/点群/水面に効く Lambertian 半球受光面係数 (u_ambient)。
    // Ψ_ms (Multi-Scattering LUT) に π とともに掛かり twilight ambient の明るさを決める。
    // 1.0 で物理中立 (Ψ_ms をそのまま使う)。
    ambient: 1.0,
    // ON/OFF の見え方の違いは setGroundPhysicalLighting の JSDoc。
    ground_physical_lighting: true,
    // 根拠は setGroundLightingExposure の JSDoc。
    ground_lighting_exposure: 0.45,
    // 建物の反射率の上限。根拠は setBuildingReflectanceLimit の JSDoc。
    building_reflectance_limit: 0.8,
} );


/**
 * 大気層を表現するクラス
 *
 * 同時に使えるのは 1 つの Viewer だけ。破棄されていない別の Viewer に渡すと、その Viewer の constructor が
 * 何も作らずに `Error` を throw する。Viewer を作り直して使い回すときは、前の Viewer の {@link Viewer.destroy} を先に呼ぶ
 * (トーンマップ・月光・円光は引き継がれない。{@link Atmosphere.destroy} を参照)。複数の Viewer を並べるときは Viewer ごとに作る。
 */
class Atmosphere {

    /** 大気 GOCS 正規化単位での大気上端半径。 */
    private static readonly ATMOSPHERE_TOP_ATMO = SKY_ATMOSPHERE_TOP_RADIUS;

    /**
     * シーン露出の基準値（既定 g_exposure=-2.0, exposure_scale=1.0 で 10）。
     *
     * 実体は {@link AtmosphereExposure} が持つ (循環参照を避けるため)。
     *
     * @internal
     */
    static readonly SCENE_BASE_EXPOSURE = AtmosphereExposure.SCENE_BASE_EXPOSURE;



    private _viewer?: Viewer;
    private _glenv!: GLEnv;
    private _sky_mesh!: Mesh;
    private _lut?: AtmosphereLUT;
    private _sky_material?: SkyMaterial;
    private _mask_sky_material?: SkyMaterial;
    private _sky_fromspace_material?: SkyMaterial;
    private _mask_sky_fromspace_material?: SkyMaterial;

    /** {@link Atmosphere.init init()} 済みかどうか（二重 init と多重 destroy のガード）。 */
    private _initialized: boolean = false;

    /**
     * RGBA16F を描画できる環境かどうか（`init()` で GLEnv から取得）。
     * `false` の環境では LUT (fp16 FBO) を作れないため、空の描画・空気遠近・
     * 地表物理ライティング・HDR パイプラインをまとめて無効化し、LDR で直接描く。
     */
    private _hdr_render_target_supported: boolean = true;

    private _visibility = {
        sky: true,
        ground: true,
    };

    /** 環境シェーダー（大気・空/地表の散乱）を有効にするか。OFF のときは常に space 用マテリアルを使用する。 */
    private _environment_enabled: boolean = true;

    /**
     * 大気ライティングモードの全体デフォルト。
     * AUTO の各 scene/material はこの値に追随するため、1 箇所変えると全大気メッシュの
     * ライティングを一斉に切り替えられる (= まとめ変更)。
     */
    private _default_lighting_mode: AtmosphereLightingMode = AtmosphereLightingMode.AUTO;

    private _star_mask: boolean = true;

    private readonly _parameters = { ...DEFAULT_PARAMETERS } as Atmosphere.Parameters;

    /** 描画の計算を壊す値を置き換えたと警告した項目 (feature)。値が直ったら消し、また壊れたら警告し直す。 */
    private readonly _reported_render_values = new Set<string>();

    /**
     * プリセットのトーンマップ・月光・円光を持ち主 (RenderEffects / Moon / Sun) へ書く口。
     * Viewer 接続前の書き込みはここに保留され、Viewer の constructor が流す。
     */
    private readonly _routing = new ParameterRouting.PendingWrites();


    // _draw() 用の使い回しバッファ（毎フレームの GC を回避）
    private _tmp_camera_position: Vector3 = GeoMath.createVector3();
    private _tmp_corner_00: Vector3 = GeoMath.createVector3();
    private _tmp_corner_10: Vector3 = GeoMath.createVector3();
    private _tmp_corner_01: Vector3 = GeoMath.createVector3();
    private _tmp_corner_11: Vector3 = GeoMath.createVector3();
    private _tmp_hdr_decision: HDRPipelineDecision.Decision = { enabled: false, quality: "medium", unsupported: false };


    constructor()
    {
        Object.defineProperty( this._parameters, "moon_illuminance", {
            enumerable: true,
            get: () => this.moon_illuminance,
        } );
        Object.defineProperty( this._parameters, "aureole_intensity", {
            enumerable: true,
            get: () => this._routing.read( "sun_glow_intensity" ),
        } );
    }


    /**
     * 初期化
     * Viewerのコンストラクタで呼び出されます。
     *
     * 二重呼び出しは no-op（LUT の FBO/テクスチャや空メッシュを作り直すことによる
     * GPU リソースリークを防ぐため）。初期化済みの状態から作り直したい場合は、
     * 先に {@link Atmosphere.destroy destroy()} を呼んでからこのメソッドを呼ぶこと
     * （destroy() 後の再 init は再利用パターンとしてサポートされる）。
     *
     * @param viewer 所属するViewer
     * @throws Error 別の Viewer に接続中のとき。初期化済みでも同じで、状態は変えない
     */
    init( viewer: Viewer )
    {
        this.checkAttachable( viewer );
        if ( this._initialized ) {
            // 既に初期化済み。FrameBuffer._initialize() 等と同じ
            // 「初期化済みなら黙って無視」流儀に合わせる。
            return;
        }
        if ( this._viewer !== viewer ) {
            // attach() を経ない呼び出し (Viewer 以外から直接 init した場合)
            ParameterRouting.connect( viewer, [ this.attach( viewer ) ] );
        }
        this._initialized = true;

        this._glenv = viewer.glenv;
        this._hdr_render_target_supported = viewer.glenv.supports_hdr_render_target;

        this._createSkyMesh();
        // RGBA16F を描画できない環境では LUT の fp16 FBO が framebuffer-incomplete に
        // なるため生成しない。大気表現は無効のまま地形・エンティティの描画だけが続く。
        if ( this._hdr_render_target_supported ) {
            this._lut = new AtmosphereLUT( viewer );
        }
        this._createMaterials();
    }


    /**
     * {@link attach} が受け付けるかを、状態を変えずに確かめる。Viewer の constructor が資源を作る前に呼ぶ
     * ({@link ParameterRouting.checkViewer})。
     *
     * @param viewer  接続する Viewer
     * @throws Error 別の Viewer に接続中のとき
     * @internal
     */
    checkAttachable( viewer: Viewer ): void
    {
        ParameterRouting.checkOwner( this._viewer, viewer, "Atmosphere" );
    }


    /**
     * Viewer に接続する。Viewer の constructor が同期的に呼ぶ ({@link ParameterRouting.connectViewer})。
     *
     * {@link init} は Viewer の非同期初期化の途中で走るため、そこで接続すると
     * `new Viewer` 直後に利用者が設定した月光・トーンマップを後から上書きする。
     *
     * @param viewer  接続する Viewer
     * @returns 保留を流す口。この Viewer に接続済みなら null
     * @throws Error 別の Viewer に接続中のとき。接続は変えない
     * @internal
     */
    attach( viewer: Viewer ): ParameterRouting.PendingWrites | null
    {
        this.checkAttachable( viewer );
        if ( this._viewer === viewer ) return null;
        this._viewer = viewer;
        return this._routing;
    }


    /**
     * 破棄
     *
     * LUT (fp16 FBO/テクスチャ)・空メッシュ・マテリアルキャッシュを解放し、Viewer との
     * 接続を切る。トーンマップ・月光・円光は Viewer 側が持つので、再利用先の Viewer には
     * 引き継がれない (その Viewer の既定値から始まる)。未初期化（init() 未実行）の状態では
     * 接続を切るだけで、多重呼び出しは no-op。
     * destroy() の後は別の Viewer に渡して再利用できる
     * （Viewer を作り直す SPA 等での再利用を想定）。
     */
    destroy( )
    {
        if ( this._initialized ) {
            this._initialized = false;

            this._lut?.dispose();
            this._lut = undefined;
            this._deleteMaterials();
            this._sky_mesh.dispose();
        }

        // 接続は init 前 (constructor) から張られるので、未初期化でも切る。
        this._viewer = undefined;
        this._routing.detach();
    }


    /**
     * 可視性フラグを取得
     * @readonly
     */
    get visibility(): Readonly<{ sky: boolean, ground: boolean }> { return this._visibility; }


    /**
     * 昼間の恒星表示マスクを取得
     * @readonly
     */
     get starMask() { return this._star_mask; }


     /**
     * 大気層可視性フラグを設定
     *
     * 空と地表の両方を非表示にすると {@link Atmosphere.setEnvironmentEnabled} を `false` に、
     * どちらかを表示にすると `true` にする。両方の非表示は大気なしと同じ描画になる。
     *
     * @param flag   可視性フラグ
     */
    setSkyVisibility( flag: boolean )
    {
        this._visibility.sky = flag;
        this._syncEnvironmentWithVisibility( flag );
    }


    /**
     * 地表大気表現可視性フラグを設定
     *
     * 空と地表の両方を非表示にすると {@link Atmosphere.setEnvironmentEnabled} を `false` に、
     * どちらかを表示にすると `true` にする。両方の非表示は大気なしと同じ描画になる。
     *
     * @param flag  可視性フラグ
     */
    setGroundVisibility( flag: boolean )
    {
        this._visibility.ground = flag;
        this._syncEnvironmentWithVisibility( flag );
    }


    private _syncEnvironmentWithVisibility( shown: boolean ): void
    {
        if ( shown ) {
            this.setEnvironmentEnabled( true );
        }
        else if ( !this._visibility.sky && !this._visibility.ground ) {
            this.setEnvironmentEnabled( false );
        }
    }


    /**
     * 大気散乱に基づく環境描画（空・地表・水面・建物への散乱光と空気遠近）の有効/無効を設定する。
     *
     * 無効にすると、カメラ高度に依らず散乱を含まない描画になり、大気の内部計算も停止するため
     * 描画負荷が下がる。大気表現が不要なシーンや、軽量化したい場合に無効化する。
     *
     * {@link Atmosphere.setSkyVisibility} / {@link Atmosphere.setGroundVisibility} もこの値を書く。
     * 後から呼んだほうが残る。
     *
     * @param flag  有効にするなら `true`
     *
     * @defaultValue `true`
     */
    setEnvironmentEnabled( flag: boolean ): void { this._environment_enabled = flag; }


    /**
     * 大気散乱に基づく環境描画が有効かどうか。
     *
     * @see {@link Atmosphere.setEnvironmentEnabled}
     * @readonly
     */
    get environment_enabled(): boolean { return this._environment_enabled; }


    /**
     * 昼間の恒星表示マスクを設定
     * @param flag  フラグ
     */
     setStarMask( flag: boolean ) { this._star_mask = flag; }


    /**
     * 大気パラメータの現在値をまとめて取得する。
     *
     * 読み出し専用。値を変えるときは対応する setter を使うこと。
     *
     * @return 大気パラメータ
     * @readonly
     */
    get parameters(): Readonly<Atmosphere.Parameters>
    {
        return this._parameters;
    }


    /**
     * 既定のパラメータ。描画の計算に渡す値が float32 で有限でないときに代わりに使う。
     *
     * @internal
     */
    get __default_parameters(): typeof DEFAULT_PARAMETERS
    {
        return DEFAULT_PARAMETERS;
    }


    /**
     * 描画の計算に渡す値を検査し、計算が壊れる値なら置き換えて返す。
     *
     * 止めるのは次の 2 つだけ。ほかの範囲外の値は、計算できるのでそのまま返す。
     * - float32 で有限でない値 (NaN、±Infinity、float32 に収まらない値)。`fallback` を返す
     * - `[lower, upper]` の外の値。式が NaN・負の輝度・0 除算になる符号の境界で、近い方の境界を返す
     *
     * 置き換えたときは、Viewer に接続していれば `invalid_value` の warning を 1 回出す。
     * 値が戻ったら印を消すので、また壊れたら出し直す。
     *
     * @param feature   ログの `feature` (値を決める setter、または複数の setter から決まる量の名前)
     * @param subject   ログの文で値を指す英語の名詞句
     * @param value     計算に渡す値
     * @param fallback  `value` が float32 で有限でないときに使う値
     * @param lower     式が壊れない下限 (既定は下限なし)
     * @param upper     式が壊れない上限 (既定は上限なし)
     * @param finite    `value` から導く描画の値も含めて float32 で有限か (既定は `value` 自身)
     * @returns 計算に渡す値
     * @internal
     */
    __guardRenderValue( feature: string, subject: string, value: number, fallback: number,
                        lower: number = -Infinity, upper: number = Infinity,
                        finite: boolean = Number.isFinite( Math.fround( value ) ) ): number
    {
        let used: number;
        if ( !finite ) {
            used = fallback;
        }
        else if ( value < lower ) {
            used = lower;
        }
        else if ( value > upper ) {
            used = upper;
        }
        else {
            if ( this._reported_render_values.size !== 0 ) {
                this._reported_render_values.delete( feature );
            }
            return value;
        }
        // 接続前は出し先が無い。印を付けずにおき、接続後の描画で出す。
        const viewer = this._viewer;
        if ( viewer && !this._reported_render_values.has( feature ) ) {
            this._reported_render_values.add( feature );
            viewer.log( new MaprayError( LogCode.INVALID_VALUE,
                subject + " is " + value + ", which rendering cannot compute; " + used + " is used instead",
                { level: LogLevel.WARNING, source: LogSource.RENDERING, feature, target: this } ) );
        }
        return used;
    }


    /**
     * 描画に使う Mie 散乱の位相関数の非対称パラメータ g。
     *
     * @internal
     */
    __getMiePhaseG(): number
    {
        // Cornette-Shanks の係数 (1 - g²) / (2 + g²) は |g| > 1 で負になり、空の輝度が負になる
        // (指数トーンマップのガンマで NaN)。|g| = 1 では係数が 0 で、分母は 1e-3 で止めてあるので計算できる。
        return this.__guardRenderValue( "Atmosphere.setMieG()", "the Mie phase g",
                                        this._parameters.mie_g, DEFAULT_PARAMETERS.mie_g, -1.0, 1.0 );
    }


    /**
     * 描画に使う空気遠近の最大距離 (m)。
     *
     * @internal
     */
    __getAerialPerspectiveDistance(): number
    {
        return this.__guardRenderValue( "Atmosphere.setAerialPerspectiveDistance()", "the aerial perspective distance (m)",
                                        this._parameters.aerial_perspective_distance,
                                        DEFAULT_PARAMETERS.aerial_perspective_distance );
    }


    /**
     * 地表レイリー係数を設定
     *
     * @param value  地表レイリー係数。0.0 以上。範囲外の値や NaN も検査せず、そのまま保持する
     */
    setGroundRayleigh( value: number )
    {
        this._parameters.g_kr = value;
    }


    /**
     * 地表レイリー係数。
     *
     * 想定する範囲は 0.0 以上。範囲外の値も設定されたまま返す。
     *
     * @see {@link Atmosphere.setGroundRayleigh}
     * @readonly
     */
    get ground_rayleigh(): number { return this._parameters.g_kr; }


    /**
     * 地表ミー係数を設定
     *
     * @param value  地表ミー係数。0.0 以上。範囲外の値や NaN も検査せず、そのまま保持する
     */
    setGroundMie( value: number )
    {
        this._parameters.g_km = value;
    }


    /**
     * 地表ミー係数。
     *
     * 想定する範囲は 0.0 以上。範囲外の値も設定されたまま返す。
     *
     * @see {@link Atmosphere.setGroundMie}
     * @readonly
     */
    get ground_mie(): number { return this._parameters.g_km; }


    /**
     * 地表大気の露光係数を設定する。
     * 絶対値が大きいほど、トーンマップ前の明るさが上がる（符号は無視される）。
     *
     * @param value  露光係数。有限値を想定する。範囲外の値や NaN も検査せず、そのまま保持する
     *
     * @defaultValue `-2.0`
     */
    setGroundExposure( value: number )
    {
        this._parameters.g_exposure = value;
    }


    /**
     * 地表大気露光係数。
     *
     * 想定する範囲は有限値 (符号は無視される)。範囲外の値も設定されたまま返す。
     *
     * @see {@link Atmosphere.setGroundExposure}
     * @readonly
     */
    get ground_exposure(): number { return this._parameters.g_exposure; }


    /**
     * 多重散乱の寄与の強さを設定する。
     * 大きくすると薄明時の空や日陰の明るさ（地表のアンビエント光）が増し、青みがより遠くまで回り込む。
     *
     * @param value  多重散乱係数。0.0（単一散乱のみ）〜 1.0（物理的に完全な多重散乱）。範囲外の数値や NaN もそのまま保持する
     *
     * @defaultValue `1.0`
     */
    setMultiScattering( value: number )
    {
        this._parameters.multi_scattering = value;
    }


    /**
     * 多重散乱の寄与の強さ。
     *
     * 想定する範囲は 0.0〜1.0。範囲外の値も設定されたまま返す。
     *
     * @see {@link Atmosphere.setMultiScattering}
     * @readonly
     */
    get multi_scattering(): number { return this._parameters.multi_scattering; }


    /**
     * 露光（トーンマッピング前の明るさ）に対する乗算スケールを設定する。
     * シーン全体の明暗を一括で微調整したいときに使う。
     *
     * @param value  露光の乗算係数（0.01 以上）。範囲外の値や NaN も検査せず、そのまま保持する
     *
     * @defaultValue `1.40`
     */
    setExposureScale( value: number )
    {
        this._parameters.exposure_scale = value;
    }


    /**
     * 露光（トーンマッピング前の明るさ）に対する乗算スケール。
     *
     * 想定する範囲は 0.01 以上。範囲外の値も設定されたまま返す。
     *
     * @see {@link Atmosphere.setExposureScale}
     * @readonly
     */
    get exposure_scale(): number { return this._parameters.exposure_scale; }


    /**
     * Mie 散乱（エアロゾル）の位相関数の非対称パラメータ g を設定する。
     * 0 に近いほど散乱が等方的になり、1 に近いほど太陽方向への前方散乱が強まって太陽周辺のグレアが大きくなる。
     *
     * @param value  非対称パラメータ g。0.0（等方）〜 0.999（強い前方散乱）。範囲外の値や NaN も検査せず、そのまま保持する
     *
     * @defaultValue `0.80`
     */
    setMieG( value: number )
    {
        this._parameters.mie_g = value;
    }


    /**
     * Mie 散乱の位相関数の非対称パラメータ g。
     *
     * 想定する範囲は 0.0〜0.999。範囲外の値も設定されたまま返す。
     *
     * @see {@link Atmosphere.setMieG}
     * @readonly
     */
    get mie_g(): number { return this._parameters.mie_g; }


    /**
     * 大気上端の高度を設定する。大気層全体の厚みを決める。
     *
     * 視覚的な厚みは {@link Atmosphere.setRayleighDistribution | Rayleigh 分布高度} の約 5 倍で頭打ちになる
     * （既定の 8000 m 分布なら約 40000 m）。それを超える値も指定できるが、密度が急速に 0 に近づくため見た目はほぼ変わらない。
     *
     * @param value  大気上端の高度 (m)。1000〜300000。範囲外の値や NaN も検査せず、そのまま保持する
     *
     * @defaultValue `60000.0`
     */
    setAtmosphereHeight( value: number )
    {
        this._parameters.atmosphere_height = value;
    }


    /**
     * 大気上端の高度 (m)。
     *
     * 想定する範囲は 1000〜300000 m。範囲外の値も設定されたまま返す。
     *
     * @see {@link Atmosphere.setAtmosphereHeight}
     * @readonly
     */
    get atmosphere_height(): number { return this._parameters.atmosphere_height; }


    /**
     * Rayleigh 散乱（空の青の主因）の密度が約 40% まで減衰する高度を設定する。
     * 小さくすると空の青みが地表近くに集中し、大きくすると上空まで青みが広がる。
     *
     * @param value  分布高度 (m)。100〜80000。範囲外の値や NaN も検査せず、そのまま保持する
     *
     * @defaultValue `8000.0`
     */
    setRayleighDistribution( value: number )
    {
        this._parameters.rayleigh_distribution = value;
    }


    /**
     * Rayleigh 散乱の分布高度 (m)。
     *
     * 想定する範囲は 100〜80000 m。範囲外の値も設定されたまま返す。
     *
     * @see {@link Atmosphere.setRayleighDistribution}
     * @readonly
     */
    get rayleigh_distribution(): number { return this._parameters.rayleigh_distribution; }


    /**
     * Mie 散乱（霞・もや）の密度が約 40% まで減衰する高度を設定する。
     * 大きくすると霞が高い高度まで広がり、地平線付近が白っぽくなる。
     *
     * @param value  分布高度 (m)。100〜32000。範囲外の値や NaN も検査せず、そのまま保持する
     *
     * @defaultValue `1200.0`
     */
    setMieDistribution( value: number )
    {
        this._parameters.mie_distribution = value;
    }


    /**
     * Mie 散乱の分布高度 (m)。
     *
     * 想定する範囲は 100〜32000 m。範囲外の値も設定されたまま返す。
     *
     * @see {@link Atmosphere.setMieDistribution}
     * @readonly
     */
    get mie_distribution(): number { return this._parameters.mie_distribution; }


    /**
     * 大気表現の品質を設定する。品質と描画負荷のトレードオフを切り替える。
     *
     * - `minimal`: 低スペック GPU 向け。空と太陽の大気減光のみ描画し、
     *   HDR ポストプロセスを使わず canvas に直接描画する。空気遠近・物理ライティング・
     *   bloom は無効。地表・建物・点群は時刻非依存の固定ライティングになる。
     * - `low`: 大気の内部計算の更新頻度と空気遠近の精度を抑え、軽量。
     * - `medium`: 標準的な品質と負荷のバランス。
     * - `high`: カメラや太陽のわずかな変化にも追従し、最も高品質だが負荷が高い。
     *
     * @param value  品質
     *
     * @throws Error  {@link Atmosphere.Quality} に無い値を指定した場合
     *
     * @defaultValue `"medium"`
     */
    setQuality( value: Atmosphere.Quality )
    {
        if ( !Object.values( Atmosphere.Quality ).includes( value ) ) {
            throw new Error( "unknown atmosphere quality: " + String( value ) );
        }
        this._parameters.quality = value;
    }


    /**
     * 大気表現の品質。
     *
     * @see {@link Atmosphere.setQuality}
     * @readonly
     */
    get quality(): Atmosphere.Quality { return this._parameters.quality; }


    /**
     * 現在の品質で使える機能と LUT の計算量。
     *
     * @internal
     */
    get quality_features(): Atmosphere.QualityFeatures
    {
        return AtmosphereQuality.featuresOf( this._parameters.quality );
    }


    /**
     * 大気ライティングモードの全体デフォルトを設定する。
     * {@link AtmosphereLightingMode.INHERIT | INHERIT}（scene / material の既定値）のままの
     * scene / material はこの値に追随するため、ここを変更するだけで対象すべての
     * ライティングモードを一括で切り替えられる。
     *
     * @param mode  全体デフォルトのライティングモード
     *
     * @throws Error
     *
     * - {@link AtmosphereLightingMode} に無い値を指定した場合
     *
     * - {@link AtmosphereLightingMode.INHERIT | INHERIT} を指定した場合
     *   （全体デフォルト自身に継承元は無い）
     *
     * @defaultValue {@link AtmosphereLightingMode.AUTO}
     */
    setDefaultLightingMode( mode: AtmosphereLightingMode ): void
    {
        if ( !Object.values( AtmosphereLightingMode ).includes( mode ) ) {
            throw new Error( "unknown atmosphere lighting mode: " + String( mode ) );
        }
        if ( mode === AtmosphereLightingMode.INHERIT ) {
            throw new Error( "AtmosphereLightingMode.INHERIT cannot be the global default" );
        }
        this._default_lighting_mode = mode;
    }


    /**
     * 大気ライティングモードの全体デフォルト。
     *
     * @see {@link Atmosphere.setDefaultLightingMode}
     * @readonly
     */
    get default_lighting_mode(): AtmosphereLightingMode { return this._default_lighting_mode; }


    /**
     * アンビエント（環境光）の強度を設定する。
     * 太陽が地平線下にある薄明時など、直達日光が届かない領域での地表・建物・点群・水面の明るさを決める。
     * 大きくすると日陰や薄明の暗部が持ち上がる。
     *
     * 影の中は空の光だけで照らされるので、影の明るさと日向の明るさの比はこの係数にほぼ比例する
     * (既定の 1.0 で晴天の実測の帯に入る)。1.0 以外は物理を離れる調整値である。
     *
     * @param ambient  アンビエント強度の係数。0.0 以上。範囲外の値や NaN も検査せず、そのまま保持する
     *
     * @defaultValue `1.0`
     */
    setAmbient( ambient: number ): void
    {
        this._parameters.ambient = ambient;
    }


    /**
     * アンビエント（環境光）の強度の係数。
     *
     * 想定する範囲は 0.0 以上。範囲外の値も設定されたまま返す。
     *
     * @see {@link Atmosphere.setAmbient}
     * @readonly
     */
    get ambient(): number { return this._parameters.ambient; }


    /**
     * 現在の設定で空気遠近の合成が行われるかどうかを取得する。
     * 環境シェーダーが無効、品質が `minimal`/`low`、または強さが 0 のときは `false` を返す。
     *
     * @returns 空気遠近が有効なら `true`
     */
    isAerialPerspectiveEnabled(): boolean
    {
        // LUT を更新しない状態では、残存テクスチャで AP を合成しない。
        if ( !this._hasLUTConsumer() ) {
            return false;
        }
        return this.quality_features.aerial_perspective && this._parameters.aerial_perspective_blend > 0.0;
    }


    /**
     * AP LUT を引く材質があるか。
     *
     * 参照するのは `AtmosphereLighting.atmosphereValues` の値を読むマテリアル (地表・B3D・点群・
     * 水面) だけで、どれも地表の大気表現が OFF なら AP を切る。地表・B3D・点群は
     * HDR パイプラインが張られないフレームでは固定ライティングになって AP を引かないので、
     * そのときは水面を描いたことがある Viewer だけが引く。この値が偽の間は
     * AtmosphereLUT が AP を計算しない。
     *
     * @internal
     */
    isAerialPerspectiveSampled(): boolean
    {
        if ( !this._visibility.ground || !this.isAerialPerspectiveEnabled() ) {
            return false;
        }
        return this.isHDRPipelineActive() || ( this._viewer?.has_water_material ?? false );
    }


    /**
     * 接続先の Viewer がこのフレームで HDR パイプラインを張るか。
     *
     * 地表・B3D・点群の大気ライティングはトーンマップ前の物理値を書くので、張られない
     * フレーム (`RenderEffects.hdr_mode` が OFF、品質 `minimal`、RGBA16F 非対応) では
     * 固定ライティングにフォールバックする。判定は Viewer と同じ {@link HDRPipelineDecision.decideHDRPipeline}
     * で、Viewer に接続していない間は `hdr_mode` を AUTO とみなす。
     *
     * @internal
     */
    isHDRPipelineActive(): boolean
    {
        const effects = this._viewer?.render_effects ?? AUTO_HDR_MODE;
        return HDRPipelineDecision.decideHDRPipeline( effects, this, this._hdr_render_target_supported,
                                                      this._tmp_hdr_decision ).enabled;
    }


    /**
     * 品質設定を加味した、実際に適用される空気遠近の強さ。
     * 空気遠近が無効な状態では 0 を返す。
     *
     * @returns 適用される空気遠近の強さ（0.0〜1.0）
     * @internal
     */
    getEffectiveAerialBlend(): number
    {
        const blend = this._parameters.aerial_perspective_blend;
        const feature = "Atmosphere.setAerialPerspectiveBlend()";
        if ( !this.isAerialPerspectiveEnabled() ) {
            // 0 は正常な無効値なので、次に不正値が設定されたら再び通知する。
            if ( blend === 0.0 ) {
                this._reported_render_values.delete( feature );
            }
            return 0.0;
        }
        // 1 を超えると合成の mix が外挿になり、地表の色の重み 1 - blend が負になって輝度が負になり得る
        // (指数トーンマップのガンマで NaN)。0 以下と NaN は isAerialPerspectiveEnabled が無効にする。
        return this.__guardRenderValue( feature, "the aerial perspective blend", blend,
                                        DEFAULT_PARAMETERS.aerial_perspective_blend, 0.0, 1.0 );
    }


    /**
     * 現在の設定で地表の物理ベースライティングが行われるかどうかを取得する。
     * 環境シェーダーが無効、地表の可視性が OFF、品質が `minimal`/`low`、
     * HDR パイプラインを使わない設定 ({@link RenderEffects.hdr_mode} が `off`)、
     * または明示的に無効化されているときは `false` を返す。
     *
     * @returns 地表物理ライティングが有効なら `true`
     */
    isGroundPhysicalLightingEnabled(): boolean
    {
        // 環境シェーダー OFF、または地表非表示のときは大気由来の物理ライティングも無効化する
        // (地表が見えないなら per-pixel の T_sun + Ψ_ms タップを払う理由が無い)。
        if ( !this.isEnvironmentActive() || !this._visibility.ground || !this.isHDRPipelineActive() ) {
            return false;
        }
        return this.quality_features.ground_physical_lighting && this._parameters.ground_physical_lighting;
    }


    /**
     * 大気表現が動作できる状態かどうか。
     *
     * 環境シェーダーが有効で、かつ RGBA16F を描画できる環境であること。
     * 描画できない環境では LUT (fp16 FBO) を持てないため、環境シェーダー OFF と
     * 同じく LDR で直接描く。
     *
     * 大気自身の状態だけを返す。「HDR パイプラインを張るか」「メッシュに大気
     * ライティングを効かせるか」といった描画方針は、この値と {@link Atmosphere.quality}
     * から描画側 (Viewer / material 層) が組み立てる。
     *
     * @internal
     */
    isEnvironmentActive(): boolean
    {
        return this._environment_enabled && this._hdr_render_target_supported;
    }


    /**
     * 焼いた LUT を読む相手が居るかどうか。
     *
     * 空と地表の可視性を両方 OFF にすると、Transmittance / Multi-Scattering /
     * SkyView / 空気遠近のどれも消費されない。ベイクだけが毎フレーム走るのを防ぐ。
     */
    private _hasLUTConsumer(): boolean
    {
        return this.isEnvironmentActive() && ( this._visibility.sky || this._visibility.ground );
    }


    /**
     * SkyView LUT を計算し続けているかどうか。
     *
     * 計算をやめてもテクスチャは残るので、水面の反射のように LUT を読むだけの
     * 消費者はこれで判定する (残りを読むと止まった時刻の空が映り続ける)。
     *
     * @internal
     */
    isSkyViewLUTUpdating(): boolean
    {
        return this._hasLUTConsumer();
    }


    /**
     * 空気遠近（遠方の地形・建物が大気の散乱で霞んで青みがかる効果）の強さを設定する。
     * 0 で無効、大きくするほど遠景が大気の色に強くなじむ。
     *
     * @param value  空気遠近の強さ。0.0（無効）〜 1.0。範囲外の値や NaN も検査せず、そのまま保持する
     *
     * @defaultValue `1.0`
     */
    setAerialPerspectiveBlend( value: number )
    {
        this._parameters.aerial_perspective_blend = value;
    }


    /**
     * 空気遠近の強さ（設定値）。品質設定による無効化は反映しない。
     *
     * 想定する範囲は 0.0〜1.0。範囲外の値も設定されたまま返す。
     *
     * @see {@link Atmosphere.setAerialPerspectiveBlend}
     * @see {@link Atmosphere.isAerialPerspectiveEnabled}
     * @readonly
     */
    get aerial_perspective_blend(): number { return this._parameters.aerial_perspective_blend; }


    /**
     * 空気遠近が最大に達する距離を設定する。この距離で最も霞んだ状態になる。
     * シーンの広がりに合わせて調整する（広いシーンほど大きめ）。
     * 宇宙視点では大気路長をカバーする下限まで自動拡大される (バンディング防止)。
     *
     * @param value  最大距離 [m]。5000 以上。範囲外の値や NaN も検査せず、そのまま保持する
     *
     * @defaultValue `278600.0`
     */
    setAerialPerspectiveDistance( value: number )
    {
        this._parameters.aerial_perspective_distance = value;
    }


    /**
     * 空気遠近が最大に達する距離 [m]（設定値）。
     *
     * 想定する範囲は 5000 m 以上。範囲外の値も設定されたまま返す。
     *
     * @see {@link Atmosphere.setAerialPerspectiveDistance}
     * @readonly
     */
    get aerial_perspective_distance(): number { return this._parameters.aerial_perspective_distance; }


    /**
     * 地表（地形）の物理ベースライティングの有効/無効を設定する。
     *
     * - 有効（既定）: 太陽光の直達成分とアンビエント光、地形の法線を考慮して陰影を付ける。
     *   山岳の立体感が増す。
     * - 無効: 陰影を付けず空気遠近の合成のみ行う。地形タイル境界での濃淡差を抑えたい場合に使う。
     *
     * @param enabled  有効にするなら `true`
     *
     * @defaultValue `true`
     */
    setGroundPhysicalLighting( enabled: boolean )
    {
        this._parameters.ground_physical_lighting = !!enabled;
    }


    /**
     * 地表の物理ベースライティングが設定上有効か。品質設定による無効化は反映しない。
     *
     * @see {@link Atmosphere.setGroundPhysicalLighting}
     * @see {@link Atmosphere.isGroundPhysicalLightingEnabled}
     * @readonly
     */
    get ground_physical_lighting(): boolean { return this._parameters.ground_physical_lighting; }


    /**
     * 地表物理ライティングの露出補正係数を設定する。
     *
     * 地表テクスチャ（衛星写真等）は撮影時の照明が焼き込まれているため、
     * 太陽照度をフルに掛けると白飛びする。この係数で物理ライティングの明るさを補正する。
     * 地表・建物 (B3D)・点群・ラスタタイルに効き、空・太陽・空気遠近・水面には効かない。
     *
     * @param value  補正係数。0.0 以上。範囲外の値や NaN も検査せず、そのまま保持する
     *
     * @defaultValue `0.45`
     */
    setGroundLightingExposure( value: number )
    {
        this._parameters.ground_lighting_exposure = value;
    }


    /**
     * 地表物理ライティングの露出補正係数。
     *
     * 想定する範囲は 0.0 以上。範囲外の値も設定されたまま返す。
     *
     * @see {@link Atmosphere.setGroundLightingExposure}
     * @readonly
     */
    get ground_lighting_exposure(): number { return this._parameters.ground_lighting_exposure; }


    /**
     * 大気が照らす建物 (B3D) の反射率の上限を設定する。
     *
     * 物理量ではなく、データの欠陥を補う例外の係数である。テクスチャを持たない B3D の面は
     * タイルテクスチャの純白 (sRGB 255) を引くので、線形の反射率が 1.0 (入射光をすべて返す)
     * になる。屋根の写真はおおむね 0.05〜0.2 なので、太陽に照らされた白い面だけがシーン輝度で
     * 1 桁明るくなり、bloom を強めると光源のように光る。反射率 1.0 は配信データ
     * (国土交通省のサーバーとタイル化) が持つ値で、ライブラリからは直せないため、
     * 描画時にこの値で頭打ちにする。
     *
     * 既定の 0.8 は、同じ建物を 3D Tiles で配信している PLATEAU のデータが、テクスチャの無い
     * 建物に頂点色 0.8 (線形) を与えていることに合わせた値。
     *
     * 大気ライティングで照らす建物 (PHYSICAL / SIMPLE) だけに掛かる。大気が無い・環境シェーダー
     * OFF・`minimal`・HDR パイプラインが張られないフレームなど固定ライティングの建物には
     * 掛からない (固定ライティングの色は変えない)。プリセット ({@link Atmosphere.applyPreset}) は変更しない。
     *
     * @param value  反射率の上限 (単位なしの線形反射率)。0.0〜1.0。1.0 で無効。範囲外の値や NaN も検査せず、そのまま保持する
     *
     * @defaultValue `0.8`
     */
    setBuildingReflectanceLimit( value: number )
    {
        this._parameters.building_reflectance_limit = value;
    }


    /**
     * 大気が照らす建物の反射率の上限 (単位なしの線形反射率、[0.0, 1.0])。
     *
     * 想定する範囲は 0.0〜1.0。範囲外の値も設定されたまま返す。
     *
     * @see {@link Atmosphere.setBuildingReflectanceLimit}
     * @readonly
     */
    get building_reflectance_limit(): number { return this._parameters.building_reflectance_limit; }


    /**
     * 月光の照度。{@link Moon.illuminance} と同値 (Viewer に接続する前は、この大気が
     * 保留している値か既定値)。
     *
     * @see {@link Moon.setIlluminance}
     * @readonly
     */
    get moon_illuminance(): number
    {
        return this._routing.read( "moon_illuminance" );
    }


    /**
     * {@link Atmosphere.PresetValues} の各フィールドを、持ち主へ振り分ける表。
     *
     * 大気自身が持つ値は public setter へ、他の持ち主の値は経路
     * ({@link ParameterRouting}) へ送る。型が全フィールドの網羅を強制するため、
     * フィールドを増やしたときに {@link Atmosphere.applyPreset} からの取りこぼしが起きない。
     */
    private static readonly PRESET_VALUE_APPLIERS: {
        [K in keyof Atmosphere.PresetValues]-?:
            ( atmosphere: Atmosphere, value: NonNullable<Atmosphere.PresetValues[K]> ) => void
    } = {
        ground_rayleigh:             ( a, v ) => a.setGroundRayleigh( v ),
        ground_mie:                  ( a, v ) => a.setGroundMie( v ),
        ground_exposure:             ( a, v ) => a.setGroundExposure( v ),
        multi_scattering:            ( a, v ) => a.setMultiScattering( v ),
        exposure_scale:              ( a, v ) => a.setExposureScale( v ),
        mie_g:                       ( a, v ) => a.setMieG( v ),
        atmosphere_height:           ( a, v ) => a.setAtmosphereHeight( v ),
        rayleigh_distribution:       ( a, v ) => a.setRayleighDistribution( v ),
        mie_distribution:            ( a, v ) => a.setMieDistribution( v ),
        aerial_perspective_blend:    ( a, v ) => a.setAerialPerspectiveBlend( v ),
        aerial_perspective_distance: ( a, v ) => a.setAerialPerspectiveDistance( v ),
        ambient:                     ( a, v ) => a.setAmbient( v ),
        ground_lighting_exposure:    ( a, v ) => a.setGroundLightingExposure( v ),
        moon_illuminance:            ( a, v ) => a._routing.write( "moon_illuminance", v ),
        aureole_intensity:           ( a, v ) => {
            a._routing.write( "sun_glow_intensity", v );
            a._routing.write( "moon_glow_intensity", v );
        },
        tonemap_mode:                ( a, v ) => a._routing.write( "tonemap_mode", v ),
    };


    /**
     * 見た目プリセットを適用する。
     *
     * 色味・露出・空気遠近など見た目全体の組み合わせを、対応する既存の public setter
     * 経由でまとめて適用する。
     *
     * 描画品質 ({@link Atmosphere.setQuality}) は見た目とは別の軸なので、見た目プリセットは
     * これを変更しない。
     *
     * 大気のパラメータでない値は持ち主へ書き込む: トーンマップは
     * {@link Viewer.render_effects}、月光は {@link Viewer.moon}、円光は太陽と月
     * ({@link SunVisualizer.glow_intensity} / {@link MoonVisualizer.glow_intensity})。
     * この大気がまだ {@link Viewer} に接続されていない場合（`new Atmosphere()` の直後など）は
     * 保留し、接続時に書いた順で書き込む。どの値も、後から別の窓口で書けばそちらが残る。
     *
     * @param preset  見た目プリセット
     *
     * @throws Error  未知のプリセットを指定した場合
     */
    applyPreset( preset: Atmosphere.Preset ): void;

    /**
     * 任意の設定値をまとめて適用する。
     *
     * 省略したフィールドや `undefined` を指定したフィールドは、現在値のまま変わらない。
     * その他のフィールドは、対応する setter を通して適用される。
     *
     * @param values  適用する設定値
     *
     * @throws Error  `tonemap_mode` に {@link TonemapMode} に無い値を指定した場合。どの値も適用しない
     */
    applyPreset( values: Atmosphere.PresetValues ): void;

    applyPreset( preset: Atmosphere.Preset | Atmosphere.PresetValues ): void
    {
        let values: Atmosphere.PresetValues;
        if ( typeof preset === "string" ) {
            values = Atmosphere.PRESETS[preset];
            if ( !values ) {
                throw new Error( "unknown atmosphere preset: " + preset );
            }
        }
        else {
            values = preset;
        }
        // 未接続なら書き込みは保留されて new Viewer まで投げず、接続後は前のキーを適用してから投げるので、先に弾く
        if ( values.tonemap_mode !== undefined ) checkTonemapMode( values.tonemap_mode );

        for ( const key of Object.keys( values ) as ( keyof Atmosphere.PresetValues )[] ) {
            const applier = Atmosphere.PRESET_VALUE_APPLIERS[key];
            const value   = values[key];
            // 表に無いキー (quality など) は無視する。
            if ( applier === undefined || value === undefined ) continue;
            ( applier as ( a: Atmosphere, v: unknown ) => void )( this, value );
        }
    }


    /**
     * 空描画用 clip 空間三角形（ドーム未カバー穴を避ける）。
     *
     * @internal
     */
    private _createSkyMesh()
    {
        const mesh_data = {
            vtype: [
                { name: "a_position", size: 2 },
            ],
            vertices: [
                -1.0, -1.0,
                 3.0, -1.0,
                -1.0,  3.0,
            ],
        };

        this._sky_mesh = new Mesh( this._glenv, mesh_data );
    }


    private _createMaterials() {
        const viewer = this._viewer!;
        this._sky_material      = new SkyMaterial( viewer );
        this._mask_sky_material = new SkyMaterial( viewer, { mask: true } );
        // 宇宙視点用 (FROM_SPACE)。大気内と同じ atmosphere.frag を #define FROM_SPACE
        // 付きで使い、大気リムを通る方向だけ SkyView LUT を可視化し他は透明にする。
        this._sky_fromspace_material      = new SkyMaterial( viewer, { space: true } );
        this._mask_sky_fromspace_material = new SkyMaterial( viewer, { space: true, mask: true } );
    }

    private _deleteMaterials() {
        this._sky_material?.dispose();
        this._mask_sky_material?.dispose();
        this._sky_fromspace_material?.dispose();
        this._mask_sky_fromspace_material?.dispose();
        this._sky_material                = undefined;
        this._mask_sky_material           = undefined;
        this._sky_fromspace_material      = undefined;
        this._mask_sky_fromspace_material = undefined;
    }


    /**
     * 大気層を描画する。
     *
     * @param render_stage レンダリングステージ
     * @param gocs_to_clip gocs_to_clip
     * @param view_to_gocs view_to_gocs
     */
    draw( render_stage: RenderStage, gocs_to_clip: Matrix, view_to_gocs: Matrix ): void
    {
        this._draw( render_stage, gocs_to_clip, view_to_gocs, false );
    }


    /**
     * 大気層Maskを描画する。
     *
     * @param render_stage レンダリングステージ
     * @param gocs_to_clip gocs_to_clip
     * @param view_to_gocs view_to_gocs
     */
    drawMask( render_stage: RenderStage, gocs_to_clip: Matrix, view_to_gocs: Matrix ): void
    {
        this._draw( render_stage, gocs_to_clip, view_to_gocs, true );
    }


    /**
     * view_to_gocs 行列とカメラ視錐情報から LUT を更新する（RenderStage 不要）。
     * @param view_to_gocs      view→GOCS 変換行列
     * @param fov_diag_radians  対角全画角 (radians)。`Camera.fov` を radians 化した値
     * @param aspect            高さ／幅比 (canvas.height / canvas.width)
     * @internal
     */
    updateLUTWithMatrix( view_to_gocs: Matrix, fov_diag_radians: number = Math.PI / 4, aspect: number = 0.5625 ): void
    {
        // 環境シェーダー OFF (または HDR 非対応) なら LUT はそもそも持てない。
        if ( !this.isEnvironmentActive() || !this._lut ) {
            // 環境 OFF では AP を誰も引かないので AP アトラスを手放す (宇宙の精細まで持つと 15 MB 超)。
            this._lut?.releaseAerialPerspectiveBuffers();
            return;
        }

        // SkyView / Moon SkyView / 空気遠近はフレームごとの高コストなベイクなので、
        // 消費者が居ない (空と地表がどちらも非可視) ときはスキップする。
        // 再表示時は AtmosphereLUT 側が未ベイク状態を検出して焼き直す。
        //
        // Transmittance / Multi-Scattering は太陽の大気減光が sky/ground の可視性と
        // 無関係に読むため、消費者が居なくても最新化する
        // (dirty フラグが立っているときだけ計算する軽量な bake)。
        // updateSkyViewLUTWithMatrix もパラメータ同期とこの 2 枚の更新を含むので、両方は呼ばない。
        if ( !this._hasLUTConsumer() ) {
            this._lut.updateStaticLUT();
            return;
        }
        // 宇宙視点でも sky dome は SkyView LUT を消費するため、高度に依らず常に更新する
        // （フレーム間引きは AtmosphereLUT 側で行う）。
        this._lut.updateSkyViewLUTWithMatrix( view_to_gocs, fov_diag_radians, aspect );
    }


    /**
     * この大気が保持する LUT。
     *
     * LUT が焼く値（テクスチャ・大気半径・太陽照度・AP アトラスの構成・実効視程）は
     * すべてここから直接読む。個別の pass-through を Atmosphere に生やすと、
     * LUT の内部表現を変えるたびに転送メソッドの同期漏れが起きるため置かない。
     *
     * @returns LUT。環境シェーダー無効時や fp16 非対応環境では `undefined`
     * @internal
     */
    getLUT(): AtmosphereLUT | undefined
    {
        return this._lut;
    }


    /**
     * 大気 LUT 更新の診断統計を取得する（デバッグ・プロファイリング用）。
     *
     * 各 LUT の生成時間やフレーム間引きの状況を返す。描画ロジックの判断には使わないこと。
     * 内訳は将来変更される可能性がある。
     *
     * @returns LUT 更新の診断統計。利用できない場合は `null`
     * @internal
     */
    getDebugStats(): AtmosphereLUT.DebugStats | null
    {
        return this._lut?.getDebugStats() ?? null;
    }


    /**
     * Multi-Scattering の物理倍率 (UI 値を校正定数で正規化した値、既定 1.0)。
     * SkyView/AP LUT と地表 ambient で共通に使う。
     *
     * LUT ではなくパラメータから決まるので LUT 未生成でも答えられる。
     *
     * @returns MS 物理倍率
     * @internal
     */
    getMultiScatteringFactorPhysical(): number
    {
        // 負だと多重散乱の光が負になる (指数トーンマップのガンマで NaN)。
        return this.__guardRenderValue( "Atmosphere.setMultiScattering()", "the multiple scattering factor",
                                        this._parameters.multi_scattering / AtmosphereLUT.MS_FACTOR_CALIBRATION,
                                        DEFAULT_PARAMETERS.multi_scattering / AtmosphereLUT.MS_FACTOR_CALIBRATION,
                                        0.0 );
    }


    private _draw( render_stage: RenderStage, _gocs_to_clip: Matrix, view_to_gocs: Matrix, isMask: boolean ) {
        // 環境シェーダー OFF のときは空 (sky/mask) を描画しない。
        // OFF 時は LUT 更新も停止しているため stale な SkyView LUT の消費を防ぎ、
        // フルスクリーンパスのコストもゼロにする。
        // RGBA16F を描画できない環境も同じ経路で空を落とす。
        // 環境が有効なら RGBA16F 対応が保証され、init で LUT が作られている。
        const lut = this._lut;
        if ( !this.isEnvironmentActive() || !lut ) {
            return;
        }

        // 大気座標系でのカメラ位置 (惑星半径を SKY_PLANET_RADIUS に正規化)
        const adjusted_radius = GeoMath.EARTH_RADIUS / SKY_PLANET_RADIUS;
        const cx = view_to_gocs[12] / adjusted_radius;
        const cy = view_to_gocs[13] / adjusted_radius;
        const cz = view_to_gocs[14] / adjusted_radius;

        const camera_position = this._tmp_camera_position;
        camera_position[0] = cx;
        camera_position[1] = cy;
        camera_position[2] = cz;
        const camera_height_atmo = Math.sqrt( cx*cx + cy*cy + cz*cz );

        // 大気外（宇宙）でも、大気リム (atmosphere top を貫く視線) は FROM_SPACE マテリアルで描く。
        const in_space = camera_height_atmo > Atmosphere.ATMOSPHERE_TOP_ATMO;

        // 視線は AP LUT と同じ frustum 4 コーナー補間で GOCS 方向を再構成する。
        const camera = this._viewer!.camera;
        const canvas = this._viewer!.canvas_element;
        const fov_diag_radians = camera.fov * GeoMath.DEGREE;
        const aspect = canvas.height / Math.max( canvas.width, 1 );
        Atmosphere._computeFrustumCornerDirs(
            view_to_gocs, fov_diag_radians, aspect,
            this._tmp_corner_00, this._tmp_corner_10, this._tmp_corner_01, this._tmp_corner_11 );

        // SkyView LUT と basis 情報は AtmosphereLUT 側で更新済みのものを再利用する。
        const sky_view_lut = lut.getSkyViewLUTTexture();
        const moon_sky_view_lut = lut.getMoonSkyViewLUTTexture();
        const transmittance_lut = lut.getTransmittanceLUTTexture();
        const sun_direction = this._viewer!.sun.sun_direction;
        const sun_illuminance = lut.getSunIlluminance();
        const mie_phase_g = this.__getMiePhaseG();
        const sun_glow_intensity  = resolveSunGlowIntensity( this._viewer! );
        const moon_glow_intensity = resolveMoonGlowIntensity( this._viewer! );
        const moon_direction = this._viewer!.moon.moon_direction;
        const moon_illuminance = resolveMoonIlluminance( this._viewer );
        const mie_scattering = lut.getMieScattering();
        const local_zenith  = lut.getLocalZenith();
        const local_forward = lut.getLocalForward();
        const local_right   = lut.getLocalRight();
        const view_height_km = lut.getViewHeightKm();
        const bottom_radius_km = lut.getBottomRadiusKm();
        const top_radius_km    = lut.getTopRadiusKm();

        // 大気内は SkyView LUT を全天ドームとして消費する通常マテリアル、
        // 宇宙視点は同 LUT を大気リムマスク付きで消費する FROM_SPACE マテリアルを使う。
        const material = in_space
            ? ( isMask ? this._mask_sky_fromspace_material! : this._sky_fromspace_material! )
            : ( isMask ? this._mask_sky_material!           : this._sky_material! );

        render_stage.extras_pass.encodeMesh( material, this._sky_mesh, isMask ? ExtrasState.ALPHA_BOTH : ExtrasState.ADD_ALPHA_BOTH, () =>
            material.setParameter( render_stage, camera_position, camera_height_atmo,
                                   sky_view_lut, moon_sky_view_lut, transmittance_lut,
                                   sun_direction, sun_illuminance, mie_phase_g,
                                   mie_scattering, sun_glow_intensity, moon_glow_intensity,
                                   moon_direction, moon_illuminance,
                                   local_zenith, local_forward, local_right,
                                   view_height_km, bottom_radius_km, top_radius_km,
                                   this._tmp_corner_00, this._tmp_corner_10,
                                   this._tmp_corner_01, this._tmp_corner_11 ) );
    }


    /**
     * AP LUT と同じ frustum 4 コーナーから GOCS 視線方向を求める。
     */
    private static _computeFrustumCornerDirs(
        view_to_gocs: Matrix, fov_diag_radians: number, aspect: number,
        corner_00: Vector3, corner_10: Vector3, corner_01: Vector3, corner_11: Vector3 ): void
    {
        const far_m = 1.0;
        const hfov  = 0.5 * fov_diag_radians;
        const gx    = far_m * Math.tan( hfov ) / Math.sqrt( 1.0 + aspect * aspect );
        const gy    = gx * aspect;

        Atmosphere._mulViewToGocsDir( view_to_gocs, -gx, -gy, -far_m, corner_00 );
        Atmosphere._mulViewToGocsDir( view_to_gocs, +gx, -gy, -far_m, corner_10 );
        Atmosphere._mulViewToGocsDir( view_to_gocs, -gx, +gy, -far_m, corner_01 );
        Atmosphere._mulViewToGocsDir( view_to_gocs, +gx, +gy, -far_m, corner_11 );
    }


    private static _mulViewToGocsDir(
        view_to_gocs: Matrix, vx: number, vy: number, vz: number, dst: Vector3 ): void
    {
        dst[0] = view_to_gocs[0] * vx + view_to_gocs[4] * vy + view_to_gocs[8]  * vz;
        dst[1] = view_to_gocs[1] * vx + view_to_gocs[5] * vy + view_to_gocs[9]  * vz;
        dst[2] = view_to_gocs[2] * vx + view_to_gocs[6] * vy + view_to_gocs[10] * vz;
    }


    /**
     * カメラ高度から、Ground用シェーダを選択する。
     *
     * @param _view_to_gocs ビュー→GOCS 変換行列（現在の実装では未使用）
     */
    selectGroundShader( _view_to_gocs: Matrix ): SurfaceMaterial
    {
        const material_cache = this._viewer!.material_cache;

        // 環境シェーダー OFF のとき（RGBA16F 非対応で LDR 直描画になるときを含む）は
        // space 用マテリアル（大気散乱なし）を使用する。
        if ( !this.isEnvironmentActive() ) {
            return material_cache.surface_ground_space_material!;
        } else {
            return material_cache.surface_ground_atmosphere_material!;
        }
    }

}



namespace Atmosphere {


/**
 * {@link Atmosphere.parameters} で読み出せる、大気の現在値をまとめた型。
 *
 * これは読み出し専用のライブ状態のスナップショットであり、書き込みは対応する
 * 各 setter（{@link Atmosphere.setGroundRayleigh} 等）を経由する。フィールド名は
 * setter 名と対応しないものを含む（例: `g_kr` は {@link Atmosphere.setGroundRayleigh}
 * に対応。詳細は各フィールドの `@see` を辿ること）。
 *
 * {@link Atmosphere.applyPreset} に渡す設定値は、この型ではなく setter 名の語彙で
 * 揃えた {@link Atmosphere.PresetValues} を使う。
 */
export interface Parameters {
    g_kr: number,
    g_km: number,
    g_exposure: number,
    multi_scattering: number,
    exposure_scale: number,
    mie_g: number,
    quality: Quality,

    /** 大気上端の高度 (m)。@see {@link Atmosphere.setAtmosphereHeight} */
    atmosphere_height: number,

    /** Rayleigh 散乱の分布高度 (m)。@see {@link Atmosphere.setRayleighDistribution} */
    rayleigh_distribution: number,

    /** Mie 散乱の分布高度 (m)。@see {@link Atmosphere.setMieDistribution} */
    mie_distribution: number,

    aerial_perspective_blend: number,

    /** 空気遠近が最大に達する距離 (m)。@see {@link Atmosphere.setAerialPerspectiveDistance} */
    aerial_perspective_distance: number,
    ambient: number,
    ground_physical_lighting: boolean,
    ground_lighting_exposure: number,

    /** 建物の反射率の上限 (線形、[0, 1])。@see {@link Atmosphere.setBuildingReflectanceLimit} */
    building_reflectance_limit: number,
    moon_illuminance: number,
    aureole_intensity: number,
}

/**
 * @enum
 * 大気表現の品質の列挙型
 *
 * {@link Atmosphere.setQuality} や {@link Atmosphere.quality} などで
 * 利用される値の型である。
 *
 * アンチエイリアスの方式は {@link Viewer.Option.antialias} が決める。方式がマルチサンプルのとき、HDR の描画で使うサンプル数は
 * 後処理の品質 ({@link RenderEffects.setPostProcessQuality}) が決め、後処理の品質を設定していなければこの品質が決める。
 */
export const Quality = Enum({

    /**
     * 低スペック GPU 向け。空と太陽の大気減光のみ描画する
     */
    MINIMAL: "minimal",


    /**
     * 大気の内部計算の更新頻度と空気遠近の精度を抑えた軽量な品質
     */
    LOW: "low",


    /**
     * 標準的な品質と負荷のバランス (既定値)
     */
    MEDIUM: "medium",


    /**
     * カメラや太陽のわずかな変化にも追従する最も高品質な設定
     */
    HIGH: "high",

});

/** @hidden */
export type Quality = EnumType<typeof Quality>;


/**
 * @see {@link Atmosphere.quality_features}
 * @internal
 */
export type QualityFeatures = AtmosphereQuality.Features;


/**
 * @enum
 * 見た目プリセットの列挙型
 *
 * {@link Atmosphere.applyPreset} に指定する値の型である。
 */
export const Preset = Enum({

    /**
     * 澄んだ快晴。もや最少で遠景まで抜ける
     */
    CLEAR_BLUE_SKY: "clear-blue-sky",


    /**
     * 濃紺の深い青。露出と MS を絞り暗く濃い
     */
    VIVID_DEEP_BLUE: "vivid-deep-blue",


    /**
     * 都市の建物がはっきり見えるハイキー (遠景シャープ)
     */
    CITYSCAPE_BRIGHT: "cityscape-bright",


    /**
     * 論文準拠の物理リファレンス (基準)
     */
    PHYSICAL_REFERENCE: "physical-reference",


    /**
     * ACES filmic 調の物理リファレンス (参照定数を厳密使用)
     */
    FILMIC_PHYSICAL: "filmic-physical",


    /**
     * 日本的な少し霞のある空 (既定は FILMIC_PHYSICAL)
     */
    HAZY: "hazy",


    /**
     * GPU Gems 2 の O'Neil 方式の見た目に寄せた移行用 (非物理)
     *
     * {@link Atmosphere.Quality.HIGH | HIGH} 品質との併用を推奨する。`low` / `minimal` では
     * 空気遠近と地表の物理ライティングが無効になり、宇宙視点で昼夜境界が消えて全球が
     * 常に昼の見た目になる。
     */
    ONEIL_CLASSIC: "oneil-classic",

});

/** @hidden */
export type Preset = EnumType<typeof Preset>;


/**
 * {@link Atmosphere.applyPreset} に渡せる見た目の設定値。
 *
 * {@link Atmosphere.Parameters} とは独立した、setter/property と同じ語彙で揃えた
 * バンドル用の型である（全フィールド optional）。指定したフィールドだけが、
 * 対応する setter を通して適用される。省略した
 * フィールドは現在値のまま変わらない。
 *
 * ライブラリ組み込みの {@link Atmosphere.PRESETS} だけでなく、利用者が自作した
 * バンドルを {@link Atmosphere.applyPreset} に直接渡す用途も想定している。
 */
export interface PresetValues {

    /** @see {@link Atmosphere.setGroundRayleigh} */
    ground_rayleigh?: number,

    /** @see {@link Atmosphere.setGroundMie} */
    ground_mie?: number,

    /** @see {@link Atmosphere.setGroundExposure} */
    ground_exposure?: number,

    /** @see {@link Atmosphere.setMultiScattering} */
    multi_scattering?: number,

    /** @see {@link Atmosphere.setExposureScale} */
    exposure_scale?: number,

    /** @see {@link Atmosphere.setMieG} */
    mie_g?: number,

    /** 分布高度 (m)。@see {@link Atmosphere.setRayleighDistribution} */
    rayleigh_distribution?: number,

    /** 分布高度 (m)。@see {@link Atmosphere.setMieDistribution} */
    mie_distribution?: number,

    /** 大気上端の高度 (m)。@see {@link Atmosphere.setAtmosphereHeight} */
    atmosphere_height?: number,

    /** @see {@link Atmosphere.setAmbient} */
    ambient?: number,

    /** @see {@link Atmosphere.setAerialPerspectiveBlend} */
    aerial_perspective_blend?: number,

    /** 最大距離 (m)。@see {@link Atmosphere.setAerialPerspectiveDistance} */
    aerial_perspective_distance?: number,

    /** @see {@link Atmosphere.setGroundLightingExposure} */
    ground_lighting_exposure?: number,

    /**
     * 円光の強さ。太陽と月の両方 ({@link SunVisualizer.setGlowIntensity} /
     * {@link MoonVisualizer.setGlowIntensity}) へ書き込まれる。
     */
    aureole_intensity?: number,

    /** 月光の照度。{@link Viewer.moon} の {@link Moon.setIlluminance} へ書き込まれる。 */
    moon_illuminance?: number,

    /**
     * トーンマップ。大気のパラメータではなく {@link Viewer.render_effects} の
     * {@link RenderEffects.setTonemapMode} へ書き込まれる。
     */
    tonemap_mode?: TonemapMode,

}

/**
 * 見た目プリセット ({@link Atmosphere.Preset}) ごとの適用値。
 *
 * 凍結済みの読み出し専用テーブル。
 */
export const PRESETS: Readonly<Record<Preset, Readonly<PresetValues>>> = AtmosphereProfile.PRESETS;


} // namespace Atmosphere


export default Atmosphere;
