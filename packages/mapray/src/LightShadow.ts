import GeoMath, { GeoPoint, Vector3, Matrix } from "./GeoMath";
import type GpuTexture from "./gpu/GpuTexture";
import RenderPass from "./gpu/RenderPass";
import RenderState from "./gpu/RenderState";
import SamplerState from "./gpu/SamplerState";
import TextureFormat from "./gpu/TextureFormat";
import GLEnv from "./GLEnv";
import type FrameTextures from "./FrameTextures";
import { CSM_CASCADE_COUNT } from "./ShaderConstants";
import { Enum, type EnumType } from "./util/type";
import { MaprayError, LogCode, LogLevel, LogSource, markOnce, forgetOnce } from "./MaprayError";
import type Viewer from "./Viewer";


/**
 * 太陽光によるカスケードシャドウマップ (CSM)
 *
 * アプリケーションはこのクラスを直接生成せず、{@link Viewer.light_shadow} 経由でパラメータを調整する。
 *
 * シャドウを有効にするまでは 1×1 のダミーテクスチャを保持し、有効化後の最初の描画時に {@link resolution} の解像度の
 * シャドウマップテクスチャ (2048 の場合は 64 MiB) を確保する。
 *
 * 既知の制限:
 *   - WebGL 2.0 (`Texture2DArray` + `sampler2DArrayShadow`) が必須。非対応環境では
 *     {@link Viewer.light_shadow} が `null` となり、シャドウ機能は自動的に無効化される。
 *   - {@link mapray.ModelEntity} のスキニング (glTF アニメーション) はバインドポーズでシャドウマップに描画される
 *     (シーングラフのスキニングはアニメーション適用後のポーズで描画される)。
 *   - マテリアルの `alphaMode` が `BLEND` のメッシュは不透明メッシュとしてシャドウを落とす (半透明の透過率はシャドウに反映されない)。
 *   - モーフターゲットを持つメッシュは、モーフ変形前の形状でシャドウを落とす。
 *
 * @hideconstructor
 */

/** シャドウマップの比較付きのサンプリング。WebGL2 ではテクスチャの設定にも当たる (サンプラをバインドしない GL を直接呼ぶ描画の受光) */
const SHADOW_MAP_SAMPLER = new SamplerState( {
    mag_filter: SamplerState.Filter.LINEAR,
    min_filter: SamplerState.Filter.LINEAR,
    mip_filter: SamplerState.MipFilter.NONE,
    address_u:  SamplerState.AddressMode.CLAMP_TO_EDGE,
    address_v:  SamplerState.AddressMode.CLAMP_TO_EDGE,
    compare:    RenderState.CompareFunc.LESS_EQUAL,
} );

class LightShadow {

    /** 固定のカスケード数 (`Texture2DArray` のレイヤ数) */
    public static readonly CASCADE_COUNT: number = CSM_CASCADE_COUNT;

    /** キャスタの深度を書き込むパス。色のアタッチメントは無く、開くたびにレイヤーを深度 1.0 (影なし) で消す @internal */
    public static readonly CASTER_PASS: RenderPass = new RenderPass( {
        color:         [],
        depth_stencil: { format: TextureFormat.Format.DEPTH32F, depth_load_op: RenderPass.LoadOp.CLEAR, depth_clear_value: 1.0 },
    } );

    /**
     * キャスタのレンダーステート
     *
     * 裏面を捨てない。cullFace(FRONT) で裏だけを描く形は閉じた立体にしか通用せず、開いた片面メッシュ (地形と建物が
     * 法線上向きの 1 枚の皮の 3D Tiles) では太陽に向いた面が捨てられて影が出ない。自己遮蔽は受光側のバイアスで抑える。
     * @internal
     */
    public static readonly CASTER_STATE: RenderState = new RenderState( {
        depth_func:  RenderState.CompareFunc.LESS_EQUAL,
        depth_write: true,
        cull:        RenderState.CullMode.NONE,
        color_write: false,
    } );

    /** Practical Split Scheme の λ の既定値 (1.0 = 対数分割、0.0 = 一様分割) @internal */
    public static readonly DEFAULT_SPLIT_LAMBDA: number = 0.85;

    /** カスケード境界をわずかに拡張して継ぎ目を緩和するオーバーラップ倍率の既定値 (1.0 = 拡張なし) @internal */
    public static readonly DEFAULT_CASCADE_OVERLAP: number = 1.02;

    /**
     * 分割の計算に使うオーバーラップ倍率の上限 (内部)
     *
     * カスケードの遠面 (分割点 × 倍率) は外接球の半径を出すときに 2 乗されるので、
     * 倍率が大きすぎると倍精度でも無限大になる。この上限なら分割点が 1e100 m でも 2 乗が有限に収まる
     */
    private static readonly _MAX_CASCADE_OVERLAP_USED: number = 1.0e6;

    /** シェーダ側 PCF のカーネル幅 (テクセル単位) の既定値 (`1` / `3` / `5` のいずれか) @internal */
    public static readonly DEFAULT_PCF_KERNEL: number = 3;

    /** シェーダ側の固定深度バイアスの既定値 (m) @internal */
    public static readonly DEFAULT_DEPTH_BIAS: number = 0.03;

    /** シェーダ側の法線オフセットバイアスの既定値 (カスケードの 1 テクセルのワールドサイズに対する倍率) @internal */
    public static readonly DEFAULT_NORMAL_BIAS: number = 2.0;

    /** カスケード境界クロスフェードの開始位置の既定値 (カスケード far 距離に対する比率) @internal */
    public static readonly DEFAULT_CASCADE_FADE_START: number = 0.85;

    /** シェーダ側の法線オフセットバイアスの上限距離の既定値 (m) @internal */
    public static readonly DEFAULT_NORMAL_OFFSET_MAX: number = 1.0;

    /**
     * シャドウマップのテクセルグリッド原点を更新するカメラの水平移動距離閾値 (m)。
     * 光源方向が角度 θ 変化すると、地表の点はグリッドに対して「原点からの距離 × θ」だけ移動する。原点を地球中心に置くと
     * この距離が地球半径となり、太陽方向が 0.001° 変化するだけでテクセル端数が毎フレーム大きく変動してシャドウエッジの揺れ (シマーリング) が生じる。
     * そのため原点をカメラ直下の地表に配置し、カメラがこの距離を超えて離れたときにのみ原点を更新する。
     * @internal
     */
    public static readonly GRID_ORIGIN_RADIUS: number = 1000;

    /** 可視シーンの深度範囲を量子化するステップ比 (0.5 オクターブ) @internal */
    public static readonly SCENE_RANGE_STEP: number = Math.SQRT2;

    /**
     * 可視シーンの深度範囲を縮小する方向の変化を採用するまでに必要な連続フレーム数。
     * カメラ移動中は毎フレーム候補値が変わるため縮小されず、カメラ停止後に採用される。
     * 小さすぎると減速中の微細なカメラ移動でカスケード分割が変動してシャドウエッジが揺れ、大きすぎると停止後に
     * シャドウ解像度が向上するまでの遅延が目立つ (8 フレームは 60 fps で約 0.13 秒)。
     * @internal
     */
    public static readonly SCENE_RANGE_HOLD_FRAMES: number = 8;

    /**
     * シャドウを生成する最大距離 (m、メインカメラのビュー空間)。
     * カスケード分割の far をこの値でクランプし、都市スケールにシャドウマップ解像度を集中させる。
     * `camera.far` (最大 1e9 m オーダー) をそのまま使用すると遠方に解像度が浪費され近景のシャドウが粗くなるため。
     * @internal
     */
    public static readonly DEFAULT_MAX_SHADOW_DISTANCE: number = 3000.0;

    /**
     * カスケード分割に使用する固定の near 距離 (m、メインカメラのビュー空間)。
     * カメラの動的 near に追従しない固定値とすることで、カメラ操作中のカスケード境界の変動 (シャドウのちらつき) を防ぐ。
     * @internal
     */
    public static readonly SHADOW_SPLIT_NEAR: number = 1.0;


    // ──────────────────────────────────────────────
    // 公開メンバ (シェーダ側へ転送する値)
    // ──────────────────────────────────────────────

    /**
     * GOCS → shadow texture space [0,1]^3 の 4 行列 (Float32Array, 16 elements each, 連結された 64 elements の Float32Array)
     * @internal
     */
    public readonly gocs_to_shadow_matrices: Float32Array;

    /**
     * GOCS → light clip space の 4 行列 (連結された 64 elements の Float32Array)
     *
     * 平行移動成分が 1e5 オーダーの値になるため、fp32 への丸めでシャドウマップ上の位置がテクセル単位でずれる。
     * 深度パスでキャスタを描く行列には {@link getCascadeLightViewProj} (f64) を使うこと。
     * @internal
     */
    public readonly cascade_light_view_proj_matrices: Float32Array;

    /** メインビュー空間での各カスケード遠面距離 (linear depth, Float32Array, length=4) @internal */
    public readonly cascade_split_distances: Float32Array;

    /** 各カスケードの 1 テクセルが覆うワールド距離 (m, Float32Array, length=4)。normal-offset bias のスケールに使う。 @internal */
    public readonly cascade_texel_world_sizes: Float32Array;

    /** 各カスケードの光の投影の奥行き (m, Float32Array, length=4)。深度バイアスを m から深度 [0,1] へ換算するのに使う。 @internal */
    public readonly cascade_depth_world_sizes: Float32Array;



    // ──────────────────────────────────────────────
    // 内部状態
    // ──────────────────────────────────────────────

    private readonly _glenv: GLEnv;

    /** {@link resolution} が返す、渡されたままの値 */
    private _requested_resolution: number;

    /** テクスチャの 1 辺 ({@link _requested_resolution} を {@link shadowMapSize} で丸めたもの) */
    private _resolution: number;

    /** カスケード分解能の逆数。テクセルスナップで使う。*/
    private _texel_size: number;

    /** シャドウマップ (DEPTH32F, 層 = CASCADE_COUNT)。最初に要るまで作らない */
    private _texture: GpuTexture | null = null;

    /** カスケードごとの描画先。{@link _texture} を作るときに作る */
    private readonly _cascade_targets: RenderPass.Targets[] = [];

    /** 今ある {@link _texture} の 1 辺。{@link _resolution} の大きさで確保する前は 1 */
    private _target_size: number;

    /** {@link _resolution} の大きさのテクスチャを確保したか */
    private _allocated: boolean;

    /** 1 カスケード分の作業領域: ライトビュー行列 / クロップ後の正射影行列 (Float64) */
    private readonly _lightView: Matrix;
    private readonly _lightProj: Matrix;
    private readonly _gocsToShadowTmp: Matrix;

    /** gocs_to_shadow_matrices の f64 原本 (view→shadow 行列の合成用) */
    private readonly _gocsToShadow64: Matrix[];
    private readonly _viewToShadowTmp: Matrix;

    /** メインカメラの逆行列 (view → GOCS) */
    private readonly _invMainView: Matrix;

    /** ライトビューの軸 (GOCS)。光の向きと up の選択だけで決まる */
    private readonly _lightAxisX: Vector3;
    private readonly _lightAxisY: Vector3;
    private readonly _lightAxisZ: Vector3;

    /** 焼いた側が up に {@link _ALT_UP} を使っているか (切替のヒステリシスの状態) */
    private _useAltUp: boolean;

    /** 影マップのテクセル格子の原点 (GOCS)。カメラの足元のローカル座標系 (mlocs) の原点 */
    private readonly _gridOrigin: Vector3 = GeoMath.createVector3();
    private _gridOriginValid: boolean = false;
    private readonly _gridOriginProbe: Vector3 = GeoMath.createVector3();
    private readonly _gridGeoPoint: GeoPoint = new GeoPoint();
    private readonly _gridMlocs: Matrix = GeoMath.createMatrix();

    /** メインカメラの錐台の角が視軸から離れる割合の 2 乗の最大 (視点距離 1 m あたり) */
    private _cornerSlope2: number;

    /** カスケードの近/遠 (メインビュー空間 linear depth) */
    private readonly _cascadeNear: Float64Array;
    private readonly _cascadeFar: Float64Array;

    /** ライト方向 (GOCS, ライトからオブジェクトへ向かう方向。length=1 を維持) */
    private readonly _lightDirection: Vector3;

    /** シャドウマップをベイクした光源 (受光側の `u_shadow_light_select`)。ベイクしないフレームは NONE */
    private _light: LightShadow.Light;
    private readonly _light_select: Float32Array;

    // update が解いた結果 (公開メンバに書く) と、computeCascadeLightViewProjs が解いた結果 (焼いた状態を変えない)
    private readonly _baked: CascadeOutputs;
    private readonly _probe: CascadeOutputs;

    // ──────────────────────────────────────────────
    // 実行時可変パラメータ (debug UI からも触る)
    // ──────────────────────────────────────────────

    /** 影レンダリング全体の ON/OFF。OFF のとき update() は skip され、サンプリングは可視性 1.0 を返す想定。*/
    private _enabled: boolean;

    /** Practical Split Scheme λ */
    private _splitLambda: number;

    /** カスケード遠面オーバラップ係数 */
    private _cascadeOverlap: number;

    /** 分割の計算に使う λ と遠面オーバラップ係数。setter で値域に収め、NaN は既定値にする */
    private _splitLambdaUsed: number;
    private _cascadeOverlapUsed: number;

    /** 深度バイアス (シェーダ uniform 用) */
    private _depthBias: number;

    /** 法線バイアス (シェーダ uniform 用) */
    private _normalBias: number;

    /** 法線オフセットの上限 (m、シェーダ uniform 用) */
    private _normalOffsetMax: number;

    /** PCF のカーネル幅 (テクセル。1 / 3 / 5) */
    private _pcfKernel: number;

    /** 可視なシーンの奥行きの範囲でカスケードの近距離・遠距離を決めるか */
    private _sceneDepthFit: boolean = true;

    /** 採用中の可視なシーンの奥行き (m、量子化済み)。NaN は範囲なし */
    private _sceneNear: number = NaN;
    private _sceneFar: number = NaN;

    /** 狭める向きの候補と、それが続いたフレーム数 */
    private _scenePendingNear: number = NaN;
    private _scenePendingFar: number = NaN;
    private _scenePendingFrames: number = 0;

    /** カスケードフェード開始 (split far に対する比率, シェーダ側で fadeStart = split * value 相当) */
    private _cascadeFadeStart: number;

    /** デバッグ可視化モード (0=通常, 1=visibility をグレースケール出力, 2=カスケードを色分け出力, 3=光の当たり方を出力) */
    private _shadowDebug: number;

    /** 影を生成する最大距離 (m)。カスケード分割の far をここにクランプする。 */
    private _maxShadowDistance: number;

    /** 描画に使う深度バイアス・法線バイアス・法線オフセットの上限と、影を打ち切る奥行き (m)。{@link update} が保存した値から決める */
    private _shaderDepthBias: number;
    private _shaderNormalBias: number;
    private _shaderNormalOffsetMax: number;
    private _shadowFar: number;

    /**
     * パラメータ世代カウンタ。いずれかの setter が値を実際に変更するたびに増える。
     * Viewer が「設定変更なし」を安価に検出してシャドウマップの焼き直しを
     * スキップするために使う (受光側のみのパラメータも保守的に含める)。
     */
    private _paramsRevision: number;


    /** ライトビューの up。ライト方向と平行に近づいたら {@link _ALT_UP} へ切り替える */
    private static readonly _DEFAULT_UP: Float64Array = new Float64Array( [ 0, 0, 1 ] );
    private static readonly _ALT_UP:     Float64Array = new Float64Array( [ 1, 0, 0 ] );

    /** |ライト方向・_DEFAULT_UP| がこれを超えたら _ALT_UP へ、_UP_RETURN_DOT を下回ったら戻す */
    private static readonly _UP_SWITCH_DOT: number = 0.99;
    private static readonly _UP_RETURN_DOT: number = 0.98;

    /** バイアス行列: NDC [-1,1] → texture/depth [0,1] */
    private static readonly _BIAS: Float64Array = new Float64Array( [
        0.5, 0.0, 0.0, 0.0,
        0.0, 0.5, 0.0, 0.0,
        0.0, 0.0, 0.5, 0.0,
        0.5, 0.5, 0.5, 1.0,
    ] );


    // ──────────────────────────────────────────────
    // 構築 / 破棄
    // ──────────────────────────────────────────────

    /**
     * アプリは生成しない ({@link Viewer} が生成する)。
     *
     * 主な設計:
     *   - 4 層の Texture2DArray (sampler2DArrayShadow) に全カスケードを置き、
     *     シェーダ側は単一 sampler でカスケードを切り替える。
     *   - DEPTH_COMPONENT32F + TEXTURE_COMPARE_MODE=COMPARE_REF_TO_TEXTURE により
     *     ハードウェア PCF を有効化。
     *   - Practical Split Scheme (Zhang et al.) を λ=0.85 で評価し、
     *     宇宙俯瞰 (far ~ 1e9 m) から地上 (near ~ 1 m) まで耐える分割を毎フレーム生成。
     *   - 各カスケードはメインカメラの分割錐台を囲む球で覆う。球は射影 (fov・aspect) と
     *     分割距離だけで決まるので、カメラの移動・回転で正射影の大きさ (= 1 テクセルの
     *     ワールド幅) が変わらない (Stable CSM)。
     *   - ライトビューの回転は光の向きだけで決め、正射影の中心をテクセル格子へ丸める。格子の原点は
     *     カメラの足元の地表に置き、カメラが {@link GRID_ORIGIN_RADIUS} を超えて離れたときだけ付け替える。
     *     カメラが動いても世界の点が乗るテクセルの端数は変わらず、影の縁がちらつかない
     *     (付け替えたときだけ影の縁が 1 回跳ねる)。
     *   - Z は球の受光側の端から、光源側へ球の直径ぶん先までを覆う。
     *   - カスケードの層ごとに描画先 ({@link cascadeTargets}) を持ち、色のアタッチメントの無いパス
     *     ({@link CASTER_PASS}) で深度のみを書き込む。
     *
     * 呼び出し側は毎フレーム、setSceneDepthRange() で見えているものの奥行きを、update() でメインカメラと
     * ライト方向を渡す。続いてカスケードごとに cascadeTargets(i) の描画先へ、getCascadeLightViewProj() の行列で
     * 深度を描く。受光側のマテリアルは
     * registerTo() でシャドウマップをバインドし、computeViewToShadowMatrices() の行列と
     * cascade_split_distances などを uniform に渡す。{@link Viewer} がこの手続きを内部で駆動する。
     *
     * @param glenv       描画環境。GPU のデバイスはマップを最初に作るときに使う
     * @param resolution  1 カスケードあたりのテクスチャ解像度 (Pixels)。数値の扱いは {@link setResolution} と同じ
     * @throws TypeError  `resolution` が数値でない場合
     * @internal
     */
    constructor( glenv: GLEnv, resolution: number = DEFAULT_RESOLUTION )
    {
        checkResolutionType( resolution, "LightShadow" );
        this._glenv = glenv;
        this._requested_resolution = resolution;
        this._resolution = shadowMapSize( resolution, this._maxResolution() );
        this._texel_size = 1.0 / this._resolution;

        this.gocs_to_shadow_matrices          = new Float32Array( 16 * LightShadow.CASCADE_COUNT );
        this.cascade_light_view_proj_matrices = new Float32Array( 16 * LightShadow.CASCADE_COUNT );
        this.cascade_split_distances          = new Float32Array( LightShadow.CASCADE_COUNT );
        this.cascade_texel_world_sizes        = new Float32Array( LightShadow.CASCADE_COUNT );
        this.cascade_depth_world_sizes        = new Float32Array( LightShadow.CASCADE_COUNT );

        this._lightView         = GeoMath.createMatrix();
        this._lightProj         = GeoMath.createMatrix();
        this._gocsToShadowTmp   = GeoMath.createMatrix();
        this._gocsToShadow64    = [];
        for ( let i = 0; i < LightShadow.CASCADE_COUNT; ++i ) {
            this._gocsToShadow64.push( GeoMath.createMatrix() );
        }
        this._viewToShadowTmp   = GeoMath.createMatrix();
        this._invMainView       = GeoMath.createMatrix();

        this._lightAxisX        = GeoMath.createVector3();
        this._lightAxisY        = GeoMath.createVector3();
        this._lightAxisZ        = GeoMath.createVector3();
        this._useAltUp          = false;
        this._cornerSlope2      = 0.0;

        this._cascadeNear       = new Float64Array( LightShadow.CASCADE_COUNT );
        this._cascadeFar        = new Float64Array( LightShadow.CASCADE_COUNT );

        this._lightDirection    = GeoMath.createVector3();
        this._lightDirection[0] = 0.0;
        this._lightDirection[1] = 0.0;
        this._lightDirection[2] = -1.0;
        this._light        = LightShadow.Light.NONE;
        this._light_select = new Float32Array( 2 );

        this._baked = {
            light_direction:   this._lightDirection,
            split_distances:   this.cascade_split_distances,
            texel_world_sizes: this.cascade_texel_world_sizes,
            depth_world_sizes: this.cascade_depth_world_sizes,
            light_view_proj:   createMatrices( LightShadow.CASCADE_COUNT ),
        };
        this._probe = {
            light_direction:   GeoMath.createVector3(),
            split_distances:   new Float32Array( LightShadow.CASCADE_COUNT ),
            texel_world_sizes: new Float32Array( LightShadow.CASCADE_COUNT ),
            depth_world_sizes: new Float32Array( LightShadow.CASCADE_COUNT ),
            light_view_proj:   createMatrices( LightShadow.CASCADE_COUNT ),
        };

        this._enabled           = false;
        this._splitLambda       = LightShadow.DEFAULT_SPLIT_LAMBDA;
        this._cascadeOverlap    = LightShadow.DEFAULT_CASCADE_OVERLAP;
        this._splitLambdaUsed    = LightShadow.DEFAULT_SPLIT_LAMBDA;
        this._cascadeOverlapUsed = LightShadow.DEFAULT_CASCADE_OVERLAP;
        this._depthBias         = LightShadow.DEFAULT_DEPTH_BIAS;
        this._normalBias        = LightShadow.DEFAULT_NORMAL_BIAS;
        this._normalOffsetMax   = LightShadow.DEFAULT_NORMAL_OFFSET_MAX;
        this._pcfKernel         = LightShadow.DEFAULT_PCF_KERNEL;
        this._cascadeFadeStart  = LightShadow.DEFAULT_CASCADE_FADE_START;
        this._shadowDebug       = 0;
        this._maxShadowDistance = LightShadow.DEFAULT_MAX_SHADOW_DISTANCE;
        this._shaderDepthBias   = LightShadow.DEFAULT_DEPTH_BIAS;
        this._shaderNormalBias  = LightShadow.DEFAULT_NORMAL_BIAS;
        this._shaderNormalOffsetMax = LightShadow.DEFAULT_NORMAL_OFFSET_MAX;
        this._shadowFar         = LightShadow.DEFAULT_MAX_SHADOW_DISTANCE;
        this._paramsRevision    = 0;

        this._target_size = 1;
        this._allocated   = false;
    }


    /**
     * GPU リソースを解放する。
     * @internal
     */
    dispose(): void
    {
        this._deleteTargets();
    }


    // ──────────────────────────────────────────────
    // アクセサ
    // ──────────────────────────────────────────────

    /**
     * バインドグループが参照するシャドウマップ (`DEPTH32F` の 2D 配列。レイヤー数は `CASCADE_COUNT`)。
     * {@link resolution} の解像度で確保されるまでは 1 × 1。再確保するとテクスチャの参照が変わる。
     *
     * @internal
     */
    get shadow_map_gpu_texture(): GpuTexture
    {
        this._ensureTargets();
        return this._texture!;
    }


    /** カスケード数 */
    get cascade_count(): number { return LightShadow.CASCADE_COUNT; }


    /** 1 カスケードあたりの解像度 (Pixels)。{@link setResolution} に渡した値をそのまま返す。既定値は 2048 */
    get resolution(): number { return this._requested_resolution; }


    /** 1 テクセルが shadow texture 空間で占める幅 (= 1 / {@link resolution}) @internal */
    get texel_size(): number { return this._texel_size; }


    /**
     * 1 カスケードあたりの解像度 (Pixels) を設定する。
     *
     * 値はそのまま保持され、{@link resolution} は渡した値を返す。シャドウマップは、小数点以下を切り捨て、1 から GPU の最大テクスチャサイズ
     * までに収めた大きさで確保する (NaN は既定値の 2048、+Infinity は上限、-Infinity は 1 になる)。
     * シャドウマップ確保済みで確保する大きさが変わる場合は、その大きさでシャドウマップと描画先を再生成する。
     * 描画先の生成に失敗した場合は元の解像度に復元したうえで例外を送出する。復元にも失敗した場合は、次の描画で元の解像度で確保し直す。
     *
     * @param resolution  解像度 (Pixels)。どんな数値でも渡した値のまま保持する (NaN・小数・範囲外も可)
     * @throws TypeError  `resolution` が数値でない場合
     */
    setResolution( resolution: number ): void
    {
        checkResolutionType( resolution, "LightShadow.setResolution" );
        const r = shadowMapSize( resolution, this._maxResolution() );
        if ( r === this._resolution ) {
            this._requested_resolution = resolution;
            return;
        }

        if ( this._allocated ) {
            const previous = this._resolution;
            this._deleteTargets();
            try {
                this._createTargets( r );
            }
            catch ( error ) {
                // 戻した (または次の描画で確保し直す) シャドウマップは空なので、焼き直させる
                this._restoreTargets( previous );
                ++this._paramsRevision;
                throw error;
            }
        }
        this._resolution = r;
        this._texel_size = 1.0 / r;
        this._requested_resolution = resolution;
        ++this._paramsRevision;
    }


    /**
     * シャドウマップをフレームテクスチャレジストリへ登録する (マテリアルは `shadow_map` の名前で参照する)。
     * @internal
     */
    registerTo( frame: FrameTextures ): void
    {
        frame.set( "shadow_map", this.shadow_map_gpu_texture );
    }


    // ──────────────────────────────────────────────
    // 実行時可変パラメータの getter / setter
    // ──────────────────────────────────────────────

    /** シャドウ機能の有効・無効 (`true` = 有効)。既定値は `false` */
    get enabled(): boolean { return this._enabled; }

    /**
     * シャドウ機能の有効・無効を設定する。
     *
     * 有効化後の最初の描画時に {@link resolution} の解像度のシャドウマップテクスチャを確保する。確保に失敗した場合はシャドウを無効に戻し、
     * その描画で例外を送出する。
     *
     * @param v  シャドウを有効にする場合は `true`
     * @throws TypeError  `v` が真偽値でない場合
     */
    setEnabled( v: boolean ): void {
        checkBoolean( v, "LightShadow.setEnabled" );
        if ( v === this._enabled ) return;
        this._enabled = v;
        ++this._paramsRevision;
    }

    /** Practical Split Scheme の λ (0〜1、大きいほど対数分割寄り)。既定値は 0.85 */
    get split_lambda(): number { return this._splitLambda; }

    /**
     * Practical Split Scheme の λ を設定する
     *
     * 範囲外の値は 0〜1 に収め、NaN は既定値として分割を計算する ({@link split_lambda} は渡した値を返す)。
     *
     * @param v  分割係数 (0〜1、大きいほど対数分割寄り)
     * @throws TypeError  `v` が数値でない場合
     */
    setSplitLambda( v: number ): void {
        checkNumber( v, "LightShadow.setSplitLambda" );
        if ( v === this._splitLambda ) return;
        this._splitLambda = v;
        this._splitLambdaUsed = Number.isNaN( v ) ? LightShadow.DEFAULT_SPLIT_LAMBDA : Math.max( 0.0, Math.min( 1.0, v ) );
        ++this._paramsRevision;
    }

    /** カスケード遠面のオーバーラップ倍率 (1 以上)。既定値は 1.02 */
    get cascade_overlap(): number { return this._cascadeOverlap; }

    /**
     * カスケード遠面のオーバーラップ倍率を設定する
     *
     * 分割の計算には 1〜1e6 に収めた値を使い、NaN と無限大は既定値として計算する
     * ({@link cascade_overlap} は渡した値を返す)。上限は内部の計算を有限に保つためのもので、
     * 隣のカスケードを丸ごと覆う倍率に意味は無い。
     *
     * @param v  オーバーラップ倍率 (1 以上、1 の場合はオーバーラップなし)
     * @throws TypeError  `v` が数値でない場合
     */
    setCascadeOverlap( v: number ): void {
        checkNumber( v, "LightShadow.setCascadeOverlap" );
        if ( v === this._cascadeOverlap ) return;
        this._cascadeOverlap = v;
        // +Infinity も遠面を無限にしてカスケードの行列を壊すので既定値にする
        this._cascadeOverlapUsed = Number.isFinite( v ) ?
            Math.min( Math.max( 1.0, v ), LightShadow._MAX_CASCADE_OVERLAP_USED ) : LightShadow.DEFAULT_CASCADE_OVERLAP;
        ++this._paramsRevision;
    }

    /** シェーダで使用する固定深度バイアス (m、目安: 0〜0.3、既定値: 0.03)。受光面の傾斜に応じたスロープスケールバイアスはシェーダ側でフラグメントごとに加算される */
    get depth_bias(): number { return this._depthBias; }

    /**
     * シェーダで使用する固定深度バイアスを設定する
     *
     * 値はそのまま保持し、{@link depth_bias} は渡した値を返す。NaN や、float32 で表せない大きさの値は、描画では既定値を使い、
     * `invalid_value` の warning を 1 回出す。
     *
     * @param v  深度バイアス (m、0 以上)
     * @throws TypeError  `v` が数値でない場合
     */
    setDepthBias( v: number ): void {
        checkNumber( v, "LightShadow.setDepthBias" );
        if ( v === this._depthBias ) return;
        this._depthBias = v;
        ++this._paramsRevision;
    }

    /** シェーダで使用する法線オフセットバイアス (カスケードの 1 テクセルあたりのワールドサイズに対する倍率、目安: 0〜5.0、既定値: 2) */
    get normal_bias(): number { return this._normalBias; }

    /**
     * シェーダで使用する法線オフセットバイアスを設定する
     *
     * 値はそのまま保持し、{@link normal_bias} は渡した値を返す。NaN や、float32 で表せない大きさの値は、描画では既定値を使い、
     * `invalid_value` の warning を 1 回出す。
     *
     * @param v  カスケードの 1 テクセルあたりのワールドサイズに対する倍率 (0 以上)
     * @throws TypeError  `v` が数値でない場合
     */
    setNormalBias( v: number ): void {
        checkNumber( v, "LightShadow.setNormalBias" );
        if ( v === this._normalBias ) return;
        this._normalBias = v;
        ++this._paramsRevision;
    }

    /** 法線オフセットバイアスの上限距離 (m、既定値: 1.0)。遠方カスケードでテクセルサイズに比例してオフセットが過大になり、接地部分の影が浮くのを抑える */
    get normal_offset_max(): number { return this._normalOffsetMax; }

    /**
     * 法線オフセットバイアスの上限距離を設定する
     *
     * 値はそのまま保持し、{@link normal_offset_max} は渡した値を返す。NaN や、float32 で表せない大きさの値 (±Infinity を含む) は、
     * 描画では既定値を使い、`invalid_value` の warning を 1 回出す。負の値もそのまま描画に使う。法線オフセットは
     * {@link normal_bias} から求めた値とこの値の小さい方なので、負の値では面の内側へずれる。
     *
     * @param v  上限距離 (m、0 以上)
     * @throws TypeError  `v` が数値でない場合
     */
    setNormalOffsetMax( v: number ): void {
        checkNumber( v, "LightShadow.setNormalOffsetMax" );
        if ( v === this._normalOffsetMax ) return;
        this._normalOffsetMax = v;
        ++this._paramsRevision;
    }

    /** シェーダの `u_shadowDepthBias` に渡す値 ({@link depth_bias} を描画できる値にしたもの) @internal */
    get shader_depth_bias(): number { return this._shaderDepthBias; }

    /** シェーダの `u_shadowNormalBias` に渡す値 ({@link normal_bias} を描画できる値にしたもの) @internal */
    get shader_normal_bias(): number { return this._shaderNormalBias; }

    /** シェーダの `u_shadowNormalOffsetMax` に渡す値 ({@link normal_offset_max} を描画できる値にしたもの) @internal */
    get shader_normal_offset_max(): number { return this._shaderNormalOffsetMax; }

    /**
     * シェーダの `u_shadowFar` に渡す、影を打ち切る奥行き (m、メインカメラのビュー空間)。
     * {@link max_shadow_distance} とカメラの far の小さい方
     * @internal
     */
    get shadow_far(): number { return this._shadowFar; }

    /**
     * ライトの進行方向ベクトル (光源 → 物体、GOCS、正規化済み)。
     * シェーダの法線オフセット計算用 (受光面の法線とのなす角から入射角を算出する)。
     * @internal
     */
    get light_direction(): Readonly<Vector3> { return this._lightDirection; }

    /**
     * シャドウマップをベイクした光源。受光側はこの光源の直接光にのみシャドウを適用する
     * @internal
     */
    get light(): LightShadow.Light { return this._light; }

    /**
     * シェーダの `u_shadow_light_select` に渡す値。(1,0) = 太陽、(0,1) = 月、(0,0) = 無し
     * @internal
     */
    get light_select(): Readonly<Float32Array> { return this._light_select; }

    /**
     * 受光側がシャドウマップを参照するか。有効であってもシャドウマップをベイクした光源が無いフレーム (太陽が地平線下で月光も無い場合) は false になり、
     * 受光側は PCF サンプリング自体を省略する
     * @internal
     */
    get active(): boolean { return this._enabled && this._light !== LightShadow.Light.NONE; }

    /**
     * シャドウマップをベイクする光源を記録する。{@link Viewer} がベイク直前に {@link LightShadow.selectLight} の結果を渡す
     * @internal
     */
    setLight( light: LightShadow.Light ): void
    {
        this._light = light;
        this._light_select[0] = ( light === LightShadow.Light.SUN )  ? 1.0 : 0.0;
        this._light_select[1] = ( light === LightShadow.Light.MOON ) ? 1.0 : 0.0;
    }

    /**
     * シャドウマップをベイクする光源を選択する。直接光が 0 の光源の影は不可視であるため、カメラ位置で太陽が地平線より上であれば太陽、
     * そうでなく月光が届く (照度が 0 でなく地平線より上) ならば月、いずれも無ければ NONE (ベイクしない)。
     * 太陽が出ている間の月光は太陽の影を受けない近似とする (月光は太陽光の 1e-5 以下)
     *
     * @param sin_sun_elevation   カメラ位置の天頂と太陽方向の内積
     * @param moon_illuminance    月光の実効照度 (E_sun = 1 の比。`AtmosphereLighting.resolveMoonIlluminance`)
     * @param sin_moon_elevation  カメラ位置の天頂と月方向の内積
     * @internal
     */
    static selectLight( sin_sun_elevation: number, moon_illuminance: number, sin_moon_elevation: number ): LightShadow.Light
    {
        if ( sin_sun_elevation > 0.0 ) return LightShadow.Light.SUN;
        if ( moon_illuminance > 0.0 && sin_moon_elevation > 0.0 ) return LightShadow.Light.MOON;
        return LightShadow.Light.NONE;
    }

    /** PCF のカーネル幅 (テクセル単位。1 = ハードウェアのバイリニア比較 1 回、3 = 3×3、5 = 5×5)。既定値は 3 */
    get pcf_kernel(): number { return this._pcfKernel; }

    /**
     * PCF のカーネル幅を設定する
     *
     * @param v  カーネル幅 (テクセル単位、`1` / `3` / `5` のいずれか)
     * @throws Error  `v` が `1` / `3` / `5` のいずれでもない場合
     */
    setPcfKernel( v: number ): void {
        if ( v !== 1 && v !== 3 && v !== 5 ) {
            throw new Error( `LightShadow.setPcfKernel: invalid pcf_kernel: ${v}` );
        }
        if ( v === this._pcfKernel ) return;
        this._pcfKernel = v;
        ++this._paramsRevision;
    }

    /** カスケードの近距離・遠距離を可視なシーンの奥行きの範囲に合わせるか @internal */
    get scene_depth_fit(): boolean { return this._sceneDepthFit; }

    /**
     * カスケードの近距離・遠距離を可視なシーンの奥行きの範囲に合わせるかを切り替える (費用と見た目の比較用)。
     * false にすると近距離 1 m・遠距離 max_shadow_distance の固定に戻る。
     * @throws TypeError  `enabled` が真偽値でない場合
     * @internal
     */
    setSceneDepthFit( enabled: boolean ): void {
        checkBoolean( enabled, "LightShadow.setSceneDepthFit" );
        if ( enabled === this._sceneDepthFit ) return;
        this._sceneDepthFit = enabled;
        this._scenePendingFrames = 0;
        ++this._paramsRevision;
    }

    /**
     * 採用中の可視なシーンの奥行きの範囲 [近, 遠] (m、量子化済み) を dst に書く。範囲が無いときは NaN
     *
     * @param dst  書き込み先 (長さ 2)
     * @return `dst`
     * @internal
     */
    getSceneDepthRange( dst: Float64Array ): Float64Array
    {
        dst[0] = this._sceneNear;
        dst[1] = this._sceneFar;
        return dst;
    }

    /**
     * 今フレームに見えているものの視線方向の奥行きの範囲 (m) を渡す。毎フレーム、{@link update} の前に呼ぶ。
     * 近距離は見えているものより手前に見積もること (奥に見積もると、その手前の受光面が全カスケードの外になり影が消える)。
     *
     * 範囲は {@link SCENE_RANGE_STEP} の刻みに量子化し (近距離は切り下げ、遠距離は切り上げ)、
     * 広げる向きはすぐに、狭める向きは同じ値が {@link SCENE_RANGE_HOLD_FRAMES} 続いてから採用する。
     * カメラの小さな動きで分割が動くと影の縁が毎フレーム変わって見えるため。
     * 無効な値 (NaN、near < 0、far <= near) は範囲なし。視点が境界箱の中にあると近距離は 0 になるが、
     * 近距離は {@link SHADOW_SPLIT_NEAR} で下を止めるので有効として扱う。
     * @internal
     */
    setSceneDepthRange( near: number, far: number ): void {
        const valid = isFinite( near ) && isFinite( far ) && near >= 0 && far > near;
        if ( !valid ) {
            this._scenePendingFrames = 0;
            this._setSceneRange( NaN, NaN );
            return;
        }
        const qNear = Math.max( LightShadow.SHADOW_SPLIT_NEAR, LightShadow._quantizeDown( near ) );
        const qFar  = LightShadow._quantizeUp( far );

        let nextNear = this._sceneNear;
        let nextFar  = this._sceneFar;
        // 広げる向き (NaN を含む) はすぐに
        if ( !( nextNear <= qNear ) ) nextNear = qNear;
        if ( !( nextFar  >= qFar  ) ) nextFar  = qFar;
        // 狭める向きは同じ候補が続いてから
        if ( qNear > nextNear || qFar < nextFar ) {
            if ( qNear === this._scenePendingNear && qFar === this._scenePendingFar ) {
                ++this._scenePendingFrames;
            }
            else {
                this._scenePendingNear = qNear;
                this._scenePendingFar  = qFar;
                this._scenePendingFrames = 1;
            }
            if ( this._scenePendingFrames >= LightShadow.SCENE_RANGE_HOLD_FRAMES ) {
                nextNear = qNear;
                nextFar  = qFar;
                this._scenePendingFrames = 0;
            }
        }
        else {
            this._scenePendingFrames = 0;
        }
        this._setSceneRange( nextNear, nextFar );
    }

    private _setSceneRange( near: number, far: number ): void {
        const same = ( a: number, b: number ) => a === b || ( isNaN( a ) && isNaN( b ) );
        if ( same( near, this._sceneNear ) && same( far, this._sceneFar ) ) return;
        this._sceneNear = near;
        this._sceneFar  = far;
        ++this._paramsRevision;
    }

    private static _quantizeDown( v: number ): number {
        const k = Math.log( LightShadow.SCENE_RANGE_STEP );
        return Math.exp( Math.floor( Math.log( v ) / k ) * k );
    }

    private static _quantizeUp( v: number ): number {
        const k = Math.log( LightShadow.SCENE_RANGE_STEP );
        return Math.exp( Math.ceil( Math.log( v ) / k ) * k );
    }

    /**
     * 視点からの距離の範囲 range = [最小, 最大] (m) に、GOCS の軸平行な境界箱 (中心 c、半分寸法 e) を加える。
     *
     * 最小は視点から箱までの距離 (箱の中なら 0)、最大は視点から最も遠い角までの距離。箱が実体より大きくても
     * (遠い粗い地形フレークの境界箱は曲率で大きい) 最小を小さく見積もるだけで、見えているものを範囲の外に出さない。
     *
     * @param eye    視点 (GOCS)
     * @param range  更新する範囲 (長さ 2。最小は小さく、最大は大きくなる)
     * @internal
     */
    static accumulateBoxDistance( eye: Vector3,
                                  cx: number, cy: number, cz: number,
                                  ex: number, ey: number, ez: number,
                                  range: Float64Array ): void
    {
        const dx = Math.abs( cx - eye[0] ), dy = Math.abs( cy - eye[1] ), dz = Math.abs( cz - eye[2] );
        const gx = Math.max( dx - ex, 0 ), gy = Math.max( dy - ey, 0 ), gz = Math.max( dz - ez, 0 );
        const near = Math.sqrt( gx * gx + gy * gy + gz * gz );
        const fx = dx + ex, fy = dy + ey, fz = dz + ez;
        const far = Math.sqrt( fx * fx + fy * fy + fz * fz );
        if ( near < range[0] ) range[0] = near;
        if ( far  > range[1] ) range[1] = far;
    }

    /** カスケード境界クロスフェードの開始位置 (カスケード far 距離に対する比率、0〜1)。既定値は 0.85 */
    get cascade_fade_start(): number { return this._cascadeFadeStart; }

    /**
     * カスケード境界クロスフェードの開始位置を設定する
     *
     * @param v  カスケード far 距離に対する比率 (0〜1)
     * @throws TypeError  `v` が数値でない場合
     */
    setCascadeFadeStart( v: number ): void {
        checkNumber( v, "LightShadow.setCascadeFadeStart" );
        if ( v === this._cascadeFadeStart ) return;
        this._cascadeFadeStart = v;
        ++this._paramsRevision;
    }

    /**
     * デバッグ可視化モード。受光マテリアルがシャドウサンプリング結果を画面に直接出力する。
     *
     * 既定値は {@link LightShadow.ShadowDebug.OFF}。
     */
    get shadow_debug(): LightShadow.ShadowDebug { return SHADOW_DEBUG_MODES[this._shadowDebug]; }

    /**
     * シェーダの `u_shadowDebug` に渡す {@link shadow_debug} の番号 (0 = OFF / 1 = VISIBILITY / 2 = CASCADE / 3 = LIGHTING)
     * @internal
     */
    get shadow_debug_index(): number { return this._shadowDebug; }

    /**
     * デバッグ可視化モードを設定する
     *
     * @param mode  {@link shadow_debug} のモード
     * @throws Error  `mode` が {@link LightShadow.ShadowDebug} の値でない場合
     */
    setShadowDebug( mode: LightShadow.ShadowDebug ): void {
        const index = SHADOW_DEBUG_MODES.indexOf( mode );
        if ( index < 0 ) {
            throw new Error( `LightShadow.setShadowDebug: invalid shadow_debug: ${mode}` );
        }
        if ( index === this._shadowDebug ) return;
        this._shadowDebug = index;
        ++this._paramsRevision;
    }

    /**
     * シャドウを生成する最大距離 (m)。カメラの向きに沿った奥行きがこれより遠いところには影を描かない。
     * 影が途切れる線が目立たないよう、最大距離に {@link cascade_fade_start} を掛けた奥行きから影を薄くしていく。
     * カスケード分割の far もこの値でクランプし、都市スケールへ解像度を集中させる
     * (`camera.far` より大きく設定しても `camera.far` が上限となる)。既定値は 3000 m。
     */
    get max_shadow_distance(): number { return this._maxShadowDistance; }

    /**
     * シャドウを生成する最大距離を設定する
     *
     * 値はそのまま保持し、{@link max_shadow_distance} は渡した値を返す。0 以下では影を描かない。
     * NaN は、描画では既定値を使い、`invalid_value` の warning を 1 回出す。
     *
     * @param v  最大距離 (m、正の値)
     * @throws TypeError  `v` が数値でない場合
     */
    setMaxShadowDistance( v: number ): void {
        checkNumber( v, "LightShadow.setMaxShadowDistance" );
        if ( v === this._maxShadowDistance ) return;
        this._maxShadowDistance = v;
        ++this._paramsRevision;
    }

    /**
     * パラメータ世代カウンタ。
     *
     * いずれかの setter が値を実際に変更するたびに単調増加する。
     * {@link Viewer} が「シャドウ設定に変更なし」を検出して静的シーンの
     * シャドウマップ焼き直しをスキップする判定に使う。
     * @internal
     */
    get params_revision(): number { return this._paramsRevision; }


    /**
     * 品質プリセットを適用する。
     *
     * PCF のカーネル幅・カスケード境界のクロスフェード開始位置・法線オフセットバイアスを一括設定する。
     * {@link LightShadow.QualityPreset.OFF} はシャドウを無効にし、それ以外はシャドウを有効にする。
     * 解像度・固定深度バイアス・分割係数・最大距離は変更しない。
     *
     *   OFF    : 無効化
     *   LOW    : 軽量設定 (1 サンプルのハードウェア PCF、狭いカスケード境界フェード)
     *   MEDIUM : 標準設定 (3×3 PCF)
     *   HIGH   : 高品質設定 (5×5 PCF、広いカスケード境界フェード)
     *
     * @param preset  品質プリセット
     * @throws Error  `preset` に未知のプリセットを指定した場合
     */
    setQualityPreset( preset: LightShadow.QualityPreset ): void
    {
        switch ( preset ) {
        case LightShadow.QualityPreset.OFF:
            this.setEnabled( false );
            return;
        case LightShadow.QualityPreset.LOW:
            this._applyQuality( 1, 0.95, 0.25 );
            return;
        case LightShadow.QualityPreset.MEDIUM:
            this._applyQuality( LightShadow.DEFAULT_PCF_KERNEL, LightShadow.DEFAULT_CASCADE_FADE_START, LightShadow.DEFAULT_NORMAL_BIAS );
            return;
        case LightShadow.QualityPreset.HIGH:
            this._applyQuality( 5, 0.75, LightShadow.DEFAULT_NORMAL_BIAS );
            return;
        default:
            throw new Error( `LightShadow.setQualityPreset: unknown quality preset: ${preset}` );
        }
    }

    private _applyQuality( pcf_kernel: number, cascade_fade_start: number, normal_bias: number ): void
    {
        this.setEnabled( true );
        this.setPcfKernel( pcf_kernel );
        this.setCascadeFadeStart( cascade_fade_start );
        this.setNormalBias( normal_bias );
    }


    // ──────────────────────────────────────────────
    // フレーム単位の準備
    // ──────────────────────────────────────────────

    /**
     * 毎フレームの先頭で呼び出すこと。カスケード分割・各カスケードのライト VP を計算する。
     * 有効にした後の最初の呼び出しで {@link resolution} の大きさのテクスチャを確保する。確保できなければ
     * 影を無効に戻して例外を投げる。
     *
     * @param mainView   メインカメラのビュー行列 (GOCS → view)
     * @param mainProj   メインカメラの射影行列 (view → clip)
     * @param mainNear   メインカメラの near 平面距離 (>0)
     * @param mainFar    メインカメラの far 平面距離 (>near)
     * @param lightDir   ライトから物体へ向かう GOCS ベクトル (正規化前でも可)
     * @param viewer     描画できない値を既定値に置き換えたことを知らせる先 (省略時は知らせない)
     * @internal
     */
    update( mainView: Matrix, mainProj: Matrix,
            mainNear: number, mainFar: number,
            lightDir: Vector3, viewer?: Viewer ): void
    {
        if ( !this._enabled ) {
            return;
        }
        if ( !this._allocated ) {
            this._allocateTargets();
        }
        this._shaderDepthBias = this._shaderValue( viewer, "LightShadow.setDepthBias()", "the shadow depth bias (m)",
                                                   this._depthBias, LightShadow.DEFAULT_DEPTH_BIAS );
        this._shaderNormalBias = this._shaderValue( viewer, "LightShadow.setNormalBias()", "the shadow normal bias",
                                                    this._normalBias, LightShadow.DEFAULT_NORMAL_BIAS );
        this._shaderNormalOffsetMax = this._shaderValue( viewer, "LightShadow.setNormalOffsetMax()", "the shadow normal offset limit (m)",
                                                         this._normalOffsetMax, LightShadow.DEFAULT_NORMAL_OFFSET_MAX );
        this._shadowFar = this._resolveShadowFar( mainFar );
        this._reportValue( viewer, "LightShadow.setMaxShadowDistance()", "the max shadow distance (m)", this._maxShadowDistance,
                           LightShadow._isShaderValue( Math.min( mainFar, Math.max( 0, this._maxShadowDistance ) ) ), LightShadow.DEFAULT_MAX_SHADOW_DISTANCE );
        const baked = this._baked;
        this._solveCascades( mainView, mainProj, mainNear, mainFar, lightDir, baked );

        // shadow 行列 (GOCS → texture [0,1]^3) = bias * lightViewProj。出力は Float32 で連結
        const dst = this.gocs_to_shadow_matrices;
        const lvpDst = this.cascade_light_view_proj_matrices;
        const T = this._gocsToShadowTmp;
        for ( let i = 0; i < LightShadow.CASCADE_COUNT; ++i ) {
            const VP = baked.light_view_proj[i];
            GeoMath.mul_GA( LightShadow._BIAS, VP, T );
            const off = i * 16;
            const dst64 = this._gocsToShadow64[i];
            for ( let k = 0; k < 16; ++k ) {
                dst[off + k]    = T[k];
                dst64[k]        = T[k];
                lvpDst[off + k] = VP[k];
            }
        }
    }


    /**
     * {@link update} と同じ計算で各カスケードのライト VP (GOCS → light clip) を求めて dst に書く
     *
     * 焼いた状態 ({@link cascade_light_view_proj_matrices}・{@link gocs_to_shadow_matrices}・分割距離など) は変えない。
     * 同じ引数で {@link update} を呼ぶ (有効なとき) と、{@link cascade_light_view_proj_matrices} は dst と同じ値になる。
     * 有効かどうか ({@link enabled}) によらず計算する。
     *
     * @param mainView   メインカメラのビュー行列 (GOCS → view)
     * @param mainProj   メインカメラの射影行列 (view → clip)
     * @param mainNear   メインカメラの near 平面距離 (m, >0)
     * @param mainFar    メインカメラの far 平面距離 (m, >near)
     * @param lightDir   ライトから物体へ向かう GOCS ベクトル (正規化前でも可)
     * @param dst        書き込み先 (16 × CASCADE_COUNT、列優先で連結)
     * @return `dst`
     * @internal
     */
    computeCascadeLightViewProjs( mainView: Matrix, mainProj: Matrix,
                                  mainNear: number, mainFar: number,
                                  lightDir: Vector3, dst: Float32Array ): Float32Array
    {
        const probe = this._probe;
        this._solveCascades( mainView, mainProj, mainNear, mainFar, lightDir, probe );
        for ( let i = 0; i < LightShadow.CASCADE_COUNT; ++i ) {
            const VP = probe.light_view_proj[i];
            const off = i * 16;
            for ( let k = 0; k < 16; ++k ) {
                dst[off + k] = VP[k];
            }
        }
        return dst;
    }


    /** 正規化したライト方向・カスケード分割・各カスケードのライト VP・1 テクセルの幅を求めて out に書く */
    private _solveCascades( mainView: Matrix, mainProj: Matrix,
                            mainNear: number, mainFar: number,
                            lightDir: Vector3, out: CascadeOutputs ): void
    {
        // ライト方向を正規化
        let dx = lightDir[0], dy = lightDir[1], dz = lightDir[2];
        const dlen = Math.sqrt( dx*dx + dy*dy + dz*dz );
        if ( !( dlen > 1.0e-30 ) || !Number.isFinite( dlen ) ) {
            dx = 0; dy = 0; dz = -1;
        } else {
            const inv = 1.0 / dlen;
            dx *= inv; dy *= inv; dz *= inv;
        }
        out.light_direction[0] = dx;
        out.light_direction[1] = dy;
        out.light_direction[2] = dz;

        // 焼いた側だけが切替の履歴を進める。computeCascadeLightViewProjs は次の update と同じ値を返す
        const useAltUp = LightShadow._chooseAltUp( this._useAltUp, dx, dy, dz );
        if ( out === this._baked ) {
            this._useAltUp = useAltUp;
        }
        this._setLightAxes( dx, dy, dz, useAltUp ? LightShadow._ALT_UP : LightShadow._DEFAULT_UP );

        GeoMath.inverse_A( mainView, this._invMainView );
        this._cornerSlope2 = LightShadow._maxCornerSlope2( mainProj );
        // 焼いた側だけが格子の原点を付け替える。computeCascadeLightViewProjs は次の update と同じ原点を使う
        this._activeGridOrigin = this._resolveGridOrigin( out === this._baked );

        // Practical Split Scheme でカスケード境界 (linear view depth) を計算。
        //
        // 【安定化】分割の near/far は **カメラの動的 near/far に追従させず固定する**。
        //   mapray は毎フレーム camera.near を動的調整するため、それを分割 near に使うと
        //   最近カスケードの開始位置がフレーム毎に動き、それより手前の建物が全カスケードの
        //   範囲外 (shadowUV 範囲外) になって影が消える = ドラッグ時の「影の点滅」になる。
        //   near を固定値、far を _maxShadowDistance にクランプすることでカスケードが安定する
        //   (stable cascades)。
        //   可視なシーンの奥行き (setSceneDepthRange、量子化とヒステリシス済み) があれば、その範囲に絞って
        //   テクセルを使い切る。上空から見るときの、何も無い近いカスケードを無くす
        let splitNear = LightShadow.SHADOW_SPLIT_NEAR;
        let splitFar  = this._resolveShadowFar( mainFar );
        if ( this._sceneDepthFit && isFinite( this._sceneNear ) ) {
            splitNear = Math.max( splitNear, this._sceneNear );
            splitFar  = Math.min( splitFar, this._sceneFar );
        }
        const effectiveFar = ( splitFar > splitNear ) ? splitFar : ( splitNear + 1.0 );
        this._computeSplits( splitNear, effectiveFar, out.split_distances );

        for ( let i = 0; i < LightShadow.CASCADE_COUNT; ++i ) {
            this._buildCascade( i, out );
        }
    }


    /**
     * 影を打ち切る奥行き (m) を、カメラの far から求める
     *
     * 影キャスタを集める側が、描画に使うのと同じ距離で体積を広げるために呼ぶ。{@link update} の前後どちらでも同じ値を返す。
     * @internal
     */
    resolveShadowFar( mainFar: number ): number
    {
        return this._resolveShadowFar( mainFar );
    }


    /**
     * 影を打ち切る奥行き (m)。最大距離 (負の値は 0) とカメラの far の小さい方で、それが float32 で有限でなければ (最大距離が NaN)
     * 既定の最大距離を使う。+Infinity はカメラの far になる
     */
    private _resolveShadowFar( mainFar: number ): number
    {
        // 負の値は 0 (影なし)。-Infinity や float32 で -Infinity になる値が既定の距離に戻らないようにする
        const far = Math.min( mainFar, Math.max( 0, this._maxShadowDistance ) );
        return LightShadow._isShaderValue( far ) ? far : Math.min( mainFar, LightShadow.DEFAULT_MAX_SHADOW_DISTANCE );
    }


    /** 保存した値 value をシェーダに渡せる値にする。float32 で有限でなければ fallback を使い、warning を出す */
    private _shaderValue( viewer: Viewer | undefined, feature: string, subject: string, value: number, fallback: number ): number
    {
        const valid = LightShadow._isShaderValue( value );
        this._reportValue( viewer, feature, subject, value, valid, fallback );
        return valid ? value : fallback;
    }


    private static _isShaderValue( value: number ): boolean
    {
        return Number.isFinite( Math.fround( value ) );
    }


    /**
     * 描画できない値を既定値に置き換えたことを、値 (subject) ごとに 1 回 `invalid_value` の warning で知らせる。
     * 値が直ったら記録を消し、また壊れたら知らせ直す。feature は値を決める setter
     */
    private _reportValue( viewer: Viewer | undefined, feature: string, subject: string, value: number, valid: boolean, fallback: number ): void
    {
        if ( valid ) {
            forgetOnce( this, subject );
            return;
        }
        if ( !viewer || !markOnce( this, subject ) ) return;
        viewer.log( new MaprayError( LogCode.INVALID_VALUE,
            subject + " is " + value + ", which rendering cannot compute; " + fallback + " is used instead",
            { level: LogLevel.WARNING, source: LogSource.RENDERING, feature, target: this } ) );
    }


    /**
     * view → shadow texture 空間 [0,1]^3 の 4 行列を `dst` (Float32Array, 64 要素) に合成する。
     *
     * 受光シェーダは位置を GOCS ではなく描画ステージの view 空間で受け取る。GOCS 位置
     * (~6.4e6 m) は fp32 の varying と行列積で数 texel・深度 1e-3 のオーダーに丸まり、
     * bias で覆えない自己遮蔽になるため。合成は f64 で行い、fp32 に落とすのは最後だけ。
     *
     * @param view_to_gocs  描画ステージの view → GOCS 行列
     * @param dst           書き込み先 (16 × CASCADE_COUNT)
     * @return `dst`
     * @internal
     */
    computeViewToShadowMatrices( view_to_gocs: Matrix, dst: Float32Array ): Float32Array
    {
        const tmp = this._viewToShadowTmp;
        for ( let i = 0; i < LightShadow.CASCADE_COUNT; ++i ) {
            GeoMath.mul_GA( this._gocsToShadow64[i], view_to_gocs, tmp );
            const off = i * 16;
            for ( let k = 0; k < 16; ++k ) {
                dst[off + k] = tmp[k];
            }
        }
        return dst;
    }


    // ──────────────────────────────────────────────
    // シャドウパス制御
    // ──────────────────────────────────────────────

    /**
     * カスケード 1 レイヤーを深度のアタッチメントにした描画先
     *
     * マップを確保するときにレイヤーごとに 1 つ作り、再生成するまで同じオブジェクトを返す。
     * @internal
     */
    cascadeTargets( layerIndex: number ): RenderPass.Targets
    {
        if ( layerIndex < 0 || layerIndex >= LightShadow.CASCADE_COUNT ) {
            throw new RangeError( `LightShadow.cascadeTargets: invalid layerIndex ${layerIndex}` );
        }
        this._ensureTargets();
        return this._cascade_targets[layerIndex];
    }


    /**
     * 全カスケードのレイヤーを depth=1.0 にクリアする。
     * 作った直後と解像度を変えた直後に呼び、最初の深度パスより前に受光側がサンプルしても
     * 「影なし (visibility=1.0)」になるようにする。
     * @internal
     */
    clearAllCascades(): void
    {
        const device = this._glenv.device;
        for ( const targets of this._cascade_targets ) {
            device.clearTargets( LightShadow.CASTER_PASS, targets, undefined, 1.0 );
        }
    }


    /**
     * 指定カスケードのライト・ビュー射影行列 (GOCS → light clip) を f64 のまま取得する。
     *
     * 深度パスはこれにオブジェクトの行列を f64 で掛けてから uniform に落とす。受光側の
     * {@link computeViewToShadowMatrices} と同じ f64 原本から作るので、焼いた位置と引く位置が一致する。
     * @internal
     */
    getCascadeLightViewProj( layerIndex: number, dst: Matrix ): Matrix
    {
        if ( layerIndex < 0 || layerIndex >= LightShadow.CASCADE_COUNT ) {
            throw new RangeError( `LightShadow.getCascadeLightViewProj: invalid layerIndex ${layerIndex}` );
        }
        return GeoMath.copyMatrix( this._baked.light_view_proj[layerIndex], dst );
    }


    // ──────────────────────────────────────────────
    // 内部: GPU リソース生成
    // ──────────────────────────────────────────────

    /** 解像度を丸める GPU の上限。WebGPU はデバイスが Viewer.init() で付くので、付く前は丸めず確保するときに丸める */
    private _maxResolution(): number
    {
        return this._glenv.has_device ? this._glenv.device.limits.max_texture_dimension_2d : Infinity;
    }


    /** マップをまだ作っていなければ 1×1 で作る。受光側は影が無効でもマップをバインドする */
    private _ensureTargets(): void
    {
        if ( this._texture === null ) this._createTargets( 1 );
    }


    /** 1×1 のマップを {@link resolution} を GPU の上限で丸めた大きさで再生成する。作れなければ 1×1 に戻し、シャドウを無効化して例外を送出する */
    private _allocateTargets(): void
    {
        const resolution = shadowMapSize( this._requested_resolution, this._maxResolution() );
        this._resolution = resolution;
        this._texel_size = 1.0 / resolution;
        this._deleteTargets();
        try {
            this._createTargets( resolution );
        }
        catch ( error ) {
            this._restoreTargets( 1 );
            this._enabled = false;
            ++this._paramsRevision;
            throw error;
        }
        this._allocated = true;
    }


    /**
     * 確保失敗後に指定の大きさで再生成する。これも失敗した場合は未確保状態に戻し、呼び出し側が元の例外を送出できるようにする
     * (未確保であれば {@link update} が次回の描画時に再確保を試みる)
     */
    private _restoreTargets( size: number ): void
    {
        try {
            this._createTargets( size );
        }
        catch {
            this._allocated = false;
        }
    }


    /** 1 辺 size のマップとレイヤーごとの描画先を作り、全レイヤーを影なしにする。描画先が組めなければ作ったものを捨てて例外を送出する */
    private _createTargets( size: number ): void
    {
        const texture = this._glenv.device.createTexture( {
            width:   size,
            height:  size,
            layers:  LightShadow.CASCADE_COUNT,
            format:  TextureFormat.Format.DEPTH32F,
            usage:   { render_target: true, sampled: true },
            sampler: SHADOW_MAP_SAMPLER,
        } );
        this._texture = texture;
        this._target_size = size;
        for ( let i = 0; i < LightShadow.CASCADE_COUNT; ++i ) {
            this._cascade_targets.push( { depth_stencil: texture.createView( { layer: i } ) } );
        }
        try {
            this.clearAllCascades();
        }
        catch ( error ) {
            this._deleteTargets();
            throw error;
        }
    }


    private _deleteTargets(): void
    {
        const texture = this._texture;
        if ( texture === null ) return;
        const device = this._glenv.device;
        for ( const targets of this._cascade_targets ) device.releaseTargets( targets );
        this._cascade_targets.length = 0;
        texture.destroy();
        this._texture = null;
        this._target_size = 1;
    }


    // ──────────────────────────────────────────────
    // 内部: 数値計算
    // ──────────────────────────────────────────────

    /**
     * Practical Split Scheme:
     *   uniform[i]   = near + (far - near) * (i / N)
     *   logarithmic[i] = near * (far / near)^(i / N)
     *   split[i]     = λ * log + (1 - λ) * uniform
     *
     * 結果は this._cascadeNear / this._cascadeFar と split_distances (シェーダへ渡す各カスケードの遠面) に書き込み、
     * メインビュー空間の正の距離 (linear) として保持する。
     */
    private _computeSplits( nearZ: number, farZ: number, split_distances: Float32Array ): void
    {
        const N = LightShadow.CASCADE_COUNT;
        const lambda = this._splitLambdaUsed;
        const overlap = this._cascadeOverlapUsed;
        const ratio = farZ / nearZ;
        const range = farZ - nearZ;

        // 内部分割点 (N+1 個ある境界のうち、i=0 は nearZ, i=N は farZ)
        const splits = LightShadow._splitScratch;
        splits[0] = nearZ;
        splits[N] = farZ;
        for ( let i = 1; i < N; ++i ) {
            const p = i / N;
            const logSplit = nearZ * Math.pow( ratio, p );
            const uniformSplit = nearZ + range * p;
            splits[i] = lambda * logSplit + (1.0 - lambda) * uniformSplit;
        }

        for ( let i = 0; i < N; ++i ) {
            this._cascadeNear[i] = splits[i];
            // わずかに遠面を伸ばしてカスケード境界の縫い目を緩和
            this._cascadeFar[i]  = splits[i + 1] * overlap;

            // シェーダ側で layer 選択用に渡す split 距離 (= cascade の far)
            split_distances[i] = splits[i + 1];
        }
    }


    /**
     * 単一カスケードのライト VP を組み立て、out.light_view_proj[index]・out.texel_world_sizes[index]・out.depth_world_sizes[index] に書き込む。
     *
     * カスケードの分割錐台を、視軸上に中心を置いた外接球 (半径 r) で覆う。正射影は X/Y が半幅 h = r (1 + 2 / 解像度) の正方形、
     * Z はライト方向に沿って球の中心から [-(r + Z_ext), 1.01 r] (Z_ext = r) を覆う。
     * 正射影の X/Y の中心は、格子の原点 (カメラの足元のローカル座標系の原点) を基準にしたライトビュー座標で 1 テクセル (2h / 解像度) の倍数に丸める。
     */
    private _buildCascade( index: number, out: CascadeOutputs ): void
    {
        const n = this._cascadeNear[index];
        const f = this._cascadeFar[index];
        const k2 = this._cornerSlope2;

        // 視点距離 d の断面の角は視軸から d·√k2 離れる。中心 (視点距離 zc) から近面と遠面の角までの距離を等しくする
        // zc が遠面を越えるとき (広角) は遠面の断面の中心が最小の球になる
        const zc = Math.min( 0.5 * ( f + n ) * ( 1.0 + k2 ), f );
        const r2 = Math.max( ( zc - n ) * ( zc - n ) + k2 * n * n,
                             ( f - zc ) * ( f - zc ) + k2 * f * f );
        const radius = Math.ceil( Math.sqrt( r2 ) * 16.0 ) / 16.0;
        // 中心の丸めで球が最大半テクセルずれても正射影からはみ出さないよう、半幅を 1 テクセルぶん広げる
        const half  = radius * ( 1.0 + 2.0 * this._texel_size );
        const texel = 2.0 * half * this._texel_size;

        // 球の中心 (GOCS) = view → GOCS で (0, 0, -zc) を写した点
        const IV = this._invMainView;
        const cx = IV[12] - zc * IV[ 8];
        const cy = IV[13] - zc * IV[ 9];
        const cz = IV[14] - zc * IV[10];

        const ax = this._lightAxisX;
        const ay = this._lightAxisY;
        const az = this._lightAxisZ;

        // 格子の原点 (カメラの足元) からの光空間の座標をテクセル幅で丸める
        const go = this._activeGridOrigin;
        const gx = ax[0] * go[0] + ax[1] * go[1] + ax[2] * go[2];
        const gy = ay[0] * go[0] + ay[1] * go[1] + ay[2] * go[2];
        const kx = Math.round( ( ax[0] * cx + ax[1] * cy + ax[2] * cz - gx ) / texel );
        const ky = Math.round( ( ay[0] * cx + ay[1] * cy + ay[2] * cz - gy ) / texel );
        const sx = gx + kx * texel;
        const sy = gy + ky * texel;

        // 視点は球の中心から光源側へ r + Z_ext。Z_ext は球の外で光源側にあるキャスタの分。
        // それより光源側のキャスタはキャスタ側の頂点シェーダが近面に潰す (クリップで影が消えないように)
        const zExt = radius;
        const eyeDist = radius + zExt;
        const eyeZ = az[0] * cx + az[1] * cy + az[2] * cz + eyeDist;

        // GOCS → light view: 回転は軸、平行移動は丸めた中心と視点の Z
        const LV = this._lightView;
        LV[ 0] = ax[0]; LV[ 1] = ay[0]; LV[ 2] = az[0]; LV[ 3] = 0;
        LV[ 4] = ax[1]; LV[ 5] = ay[1]; LV[ 6] = az[1]; LV[ 7] = 0;
        LV[ 8] = ax[2]; LV[ 9] = ay[2]; LV[10] = az[2]; LV[11] = 0;
        LV[12] = -sx;   LV[13] = -sy;   LV[14] = -eyeZ; LV[15] = 1;

        this._setOrtho( -half, half, -half, half, 0.0, eyeDist + radius * 1.01, this._lightProj );

        // lightViewProj = proj * view
        GeoMath.mul_GA( this._lightProj, LV, out.light_view_proj[index] );

        out.texel_world_sizes[index] = texel;
        out.depth_world_sizes[index] = eyeDist + radius * 1.01;
    }


    /**
     * ライトビューの軸を光の向き (dx, dy, dz) と up から求める (GeoMath.lookat_matrix と同じ向き)。
     *
     * 視点・注視点の差から向きを作ると、GOCS の大きな座標の桁落ちで軸がフレーム毎に揺れ、
     * 地球半径の距離でテクセルの端数が動く。軸は光の向きだけから作る。
     */
    private _setLightAxes( dx: number, dy: number, dz: number, up: Float64Array ): void
    {
        const z = this._lightAxisZ;
        z[0] = -dx; z[1] = -dy; z[2] = -dz;

        const x = this._lightAxisX;
        GeoMath.cross3( up, z, x );
        GeoMath.normalize3( x, x );

        GeoMath.cross3( z, x, this._lightAxisY );
    }


    /** 今のカスケードの構築で使う格子の原点 (_gridOrigin か _gridOriginProbe) */
    private _activeGridOrigin: Vector3 = this._gridOrigin;

    /**
     * 影マップのテクセル格子の原点 (GOCS) を決める。カメラの足元 (高さ 0) のローカル座標系 (mlocs) の原点を使い、
     * カメラが {@link GRID_ORIGIN_RADIUS} を超えて離れたときだけ付け替える (付け替えの瞬間だけ影の縁が 1 回跳ねる)。
     *
     * @param commit  true なら付け替えを状態に残す (焼く側)。false なら次に焼くときと同じ原点を返すだけ
     */
    private _resolveGridOrigin( commit: boolean ): Vector3
    {
        const IV = this._invMainView;
        const ex = IV[12], ey = IV[13], ez = IV[14];
        const o = this._gridOrigin;
        if ( this._gridOriginValid ) {
            const dx = ex - o[0], dy = ey - o[1], dz = ez - o[2];
            // 原点は地表にあるので、カメラの高さぶんは距離に入れない (上空でも付け替えが続かないように)
            const len = Math.sqrt( ex * ex + ey * ey + ez * ez );
            const up = ( dx * ex + dy * ey + dz * ez ) / len;
            const horizontal2 = dx * dx + dy * dy + dz * dz - up * up;
            if ( horizontal2 <= LightShadow.GRID_ORIGIN_RADIUS * LightShadow.GRID_ORIGIN_RADIUS ) {
                return o;
            }
        }
        const gp = this._gridGeoPoint;
        gp.setFromGocs( [ ex, ey, ez ] );
        gp.altitude = 0;
        const M = gp.getMlocsToGocsMatrix( this._gridMlocs );
        const dst = commit ? o : this._gridOriginProbe;
        dst[0] = M[12]; dst[1] = M[13]; dst[2] = M[14];
        if ( commit ) this._gridOriginValid = true;
        return dst;
    }


    /**
     * 影マップのテクセル格子の原点 (GOCS)。カメラの足元のローカル座標系の原点で、カメラが
     * {@link GRID_ORIGIN_RADIUS} を超えて離れたときだけ変わる。まだ焼いていなければ null
     * @internal
     */
    get grid_origin(): Readonly<Vector3> | null { return this._gridOriginValid ? this._gridOrigin : null; }


    /**
     * 次のフレームで up に {@link _ALT_UP} を使うかを、前回の選択と光の向き (正規化済み) から決める。
     */
    private static _chooseAltUp( prevAlt: boolean, dx: number, dy: number, dz: number ): boolean
    {
        const u = LightShadow._DEFAULT_UP;
        const dot = Math.abs( dx * u[0] + dy * u[1] + dz * u[2] );
        return prevAlt ? ( dot >= LightShadow._UP_RETURN_DOT ) : ( dot > LightShadow._UP_SWITCH_DOT );
    }


    /**
     * 透視射影 P の錐台の 4 隅について、(視軸からの距離 / 視点距離) の 2 乗の最大を返す。
     *
     * P は GeoMath.frustum_matrix の形 (P[0] = a, P[5] = b, P[8] = c, P[9] = e)。
     * 視点距離 t の断面は x ∈ t·[(c-1)/a, (c+1)/a], y ∈ t·[(e-1)/b, (e+1)/b]。
     */
    private static _maxCornerSlope2( P: Matrix ): number
    {
        const inv_a = P[0] !== 0 ? 1.0 / P[0] : 0.0;
        const inv_b = P[5] !== 0 ? 1.0 / P[5] : 0.0;
        const tx = Math.max( Math.abs( ( P[8] - 1.0 ) * inv_a ), Math.abs( ( P[8] + 1.0 ) * inv_a ) );
        const ty = Math.max( Math.abs( ( P[9] - 1.0 ) * inv_b ), Math.abs( ( P[9] + 1.0 ) * inv_b ) );
        return tx * tx + ty * ty;
    }


    /**
     * glOrtho 形式の正射影行列を構築する (列優先, OpenGL 規約 z ∈ [-1, 1])。
     */
    private _setOrtho( left: number, right: number,
                       bottom: number, top: number,
                       nearVal: number, farVal: number,
                       dst: Matrix ): void
    {
        const rl = right - left;
        const tb = top - bottom;
        const fn = farVal - nearVal;

        const inv_rl = rl !== 0 ? 1.0 / rl : 0.0;
        const inv_tb = tb !== 0 ? 1.0 / tb : 0.0;
        const inv_fn = fn !== 0 ? 1.0 / fn : 0.0;

        dst[ 0] = 2.0 * inv_rl;             dst[ 1] = 0;                       dst[ 2] = 0;                         dst[ 3] = 0;
        dst[ 4] = 0;                        dst[ 5] = 2.0 * inv_tb;            dst[ 6] = 0;                         dst[ 7] = 0;
        dst[ 8] = 0;                        dst[ 9] = 0;                       dst[10] = -2.0 * inv_fn;             dst[11] = 0;
        dst[12] = -(right + left) * inv_rl; dst[13] = -(top + bottom) * inv_tb; dst[14] = -(farVal + nearVal) * inv_fn; dst[15] = 1;
    }


    // ──────────────────────────────────────────────
    // 内部スクラッチ (毎フレーム使い回す)
    // ──────────────────────────────────────────────
    private static readonly _splitScratch: Float64Array = new Float64Array( LightShadow.CASCADE_COUNT + 1 );
}

Object.defineProperty( LightShadow, "CASCADE_COUNT", { writable: false, configurable: false } );


/** カスケードを解いた結果の書き込み先 */
interface CascadeOutputs {

    /** 正規化したライト方向 (GOCS、ライト → 物体) */
    readonly light_direction: Vector3;

    /** 各カスケード遠面の linear view depth (m) */
    readonly split_distances: Float32Array;

    /** 各カスケードの 1 テクセルが覆うワールド距離 (m) */
    readonly texel_world_sizes: Float32Array;

    /** 各カスケードの光の投影の奥行き (m) */
    readonly depth_world_sizes: Float32Array;

    /** 各カスケードのライト VP (GOCS → light clip) */
    readonly light_view_proj: Matrix[];

}


function createMatrices( count: number ): Matrix[]
{
    const matrices: Matrix[] = [];
    for ( let i = 0; i < count; ++i ) {
        matrices.push( GeoMath.createMatrix() );
    }
    return matrices;
}


namespace LightShadow {


/**
 * @enum
 * シャドウの品質プリセットの列挙型
 *
 * {@link LightShadow.setQualityPreset} に指定する値の型である。
 */
export const QualityPreset = Enum({

    /** シャドウを無効にする */
    OFF: "off",

    /** 軽量設定 (1 サンプルのハードウェア PCF、狭いカスケード境界ブレンドにより負荷を最小限に抑える) */
    LOW: "low",

    /** 標準設定 (3×3 PCF) */
    MEDIUM: "medium",

    /** 高品質設定 (5×5 PCF、滑らかなソフトシャドウと広いカスケード境界ブレンド) */
    HIGH: "high",

});

/** @hidden */
export type QualityPreset = EnumType<typeof QualityPreset>;


/**
 * {@link Viewer.constructor} の `options.light_shadow` に指定する、影の初期値
 */
export interface Option {

    /**
     * 影を描くか
     *
     * `true` と `quality` の {@link LightShadow.QualityPreset.OFF} は同時に指定できない。
     *
     * @defaultValue false
     */
    enabled?: boolean;

    /**
     * 品質のプリセット ({@link LightShadow.setQualityPreset} と同じ値)。影を描くかは `enabled` で決まる
     *
     * @defaultValue {@link LightShadow} の各設定の既定値
     */
    quality?: QualityPreset;

    /**
     * 1 カスケードあたりの解像度 (Pixels)。数値の扱いは {@link LightShadow.setResolution} と同じ
     *
     * @defaultValue 2048
     */
    resolution?: number;

}


/**
 * @enum
 * シャドウのデバッグ可視化モードの列挙型
 *
 * {@link LightShadow.setShadowDebug} に指定する値の型である。
 */
export const ShadowDebug = Enum({

    /** 通常描画 (シャドウを陰影として合成する) */
    OFF: "off",

    /** 可視性をグレースケールで出力する (白 = 日照領域 / 黒 = 影領域) */
    VISIBILITY: "visibility",

    /** 参照したカスケードを色分けで出力する (赤 = 0 / 緑 = 1 / 青 = 2 / 黄 = 3) */
    CASCADE: "cascade",

    /**
     * 地表・B3D・3D Tiles の空気遠近を合成する前の線形の照明値 (シーン単位) をそのまま出力する。
     * 影の中と日向の比を線形のまま読むためのもので、トーンマップは通常どおり掛かる
     */
    LIGHTING: "lighting",

});


/**
 * @enum
 * シャドウマップをベイクする光源の列挙型
 *
 * @internal
 */
export const Light = Enum({

    /** 太陽 */
    SUN: "sun",

    /** 月 (太陽が地平線下で、月光が届く場合) */
    MOON: "moon",

    /** 無し (太陽が地平線下で月光も無い。シャドウマップはベイクされず、受光側も参照しない) */
    NONE: "none",

});

/** @internal */
export type Light = EnumType<typeof Light>;

/** @hidden */
export type ShadowDebug = EnumType<typeof ShadowDebug>;


} // namespace LightShadow


/** 並びはシェーダの `u_shadowDebug` の番号 */
const SHADOW_DEBUG_MODES: readonly LightShadow.ShadowDebug[] = Object.freeze( [
    LightShadow.ShadowDebug.OFF, LightShadow.ShadowDebug.VISIBILITY, LightShadow.ShadowDebug.CASCADE,
    LightShadow.ShadowDebug.LIGHTING,
] );


const DEFAULT_RESOLUTION = 2048;


/** 解像度 resolution のシャドウマップとして確保するテクスチャの 1 辺 (max は MAX_TEXTURE_SIZE) */
function shadowMapSize( resolution: number, max: number ): number
{
    const size = Number.isNaN( resolution ) ? DEFAULT_RESOLUTION : Math.floor( resolution );
    return Math.min( Math.max( size, 1 ), max );
}


function checkResolutionType( resolution: number, where: string ): void
{
    if ( typeof resolution !== "number" ) {
        throw new TypeError( `${where}: resolution must be a number, not ${resolution === null ? "null" : typeof resolution}` );
    }
}


function checkNumber( value: number, where: string ): void
{
    if ( typeof value !== "number" ) {
        throw new TypeError( `${where}: the value must be a number, not ${value === null ? "null" : typeof value}` );
    }
}


function checkBoolean( value: boolean, where: string ): void
{
    if ( typeof value !== "boolean" ) {
        throw new TypeError( `${where}: the value must be a boolean, not ${value === null ? "null" : typeof value}` );
    }
}


export default LightShadow;
