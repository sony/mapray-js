import Camera from "./Camera";
import GLEnv from "./GLEnv";
import Device from "./gpu/Device";
import WebGPUDevice from "./gpu/webgpu/WebGPUDevice";
import isBackendSupported from "./gpu/isBackendSupported";
import createDevice, { resolveAntialias } from "./gpu/createDevice";
import type GpuLayer from "./GpuLayer";
import PerformanceMonitor from "./PerformanceMonitor";
import Ray from "./Ray";
import Entity from "./Entity";
import DebugStats, { type WritableDebugStats } from "./DebugStats";
import RenderCallback from "./RenderCallback";
import NullRenderCallback from "./NullRenderCallback";
import RenderStage from "./RenderStage";
import FlakeCollector from "./FlakeCollector";
import PostProcessPipeline from "./PostProcessPipeline";
import RenderEffects from "./RenderEffects";
import * as HDRPipelineDecision from "./HDRPipelineDecision";
import * as AtmosphereExposure from "./AtmosphereExposure";
import * as AtmosphereLighting from "./AtmosphereLighting";
import * as ParameterRouting from "./ParameterRouting";
import StandardImageProvider from "./StandardImageProvider";
import FlatDemProvider from "./FlatDemProvider";
import Layer from "./Layer";
import ImageLayer from "./ImageLayer";
import ContourLayer from "./ContourLayer";
import LayerCollection from "./LayerCollection";
import Globe from "./Globe";
import DemProvider from "./DemProvider";
import ImageProvider from "./ImageProvider";
import PointCloudCollection from "./PointCloudCollection";
import GaussianSplatCollection from "./splat/GaussianSplatCollection";
import type GaussianSplat from "./splat/GaussianSplat";
import PointCloud from "./PointCloud";
import TileTextureCache from "./TileTextureCache";
import GeoMath, { Vector2, Vector3, Vector4, Matrix } from "./GeoMath";
import GeoPoint from "./GeoPoint";
import Scene from "./Scene";
import MaterialCache from "./MaterialCache";
import PunctualGrid from "./PunctualGrid";
import FrameTextures from "./FrameTextures";
import B3dCollection from "./B3dCollection";
import B3dScene from "./B3dScene";
import { StyleManager } from "./vectile/style_manager";
import { registerLayerTypes } from "./vectile/style_layers/_register";
import { Feature } from "./vectile/expression";
import { StyleLayer } from "./vectile/style_layer";
import EasyBindingBlock from "./animation/EasyBindingBlock";
import BindingBlock from "./animation/BindingBlock";
import Util from "./util/Util";
import Color from "./util/Color";
import Sun from "./Sun";
import Atmosphere from "./Atmosphere";
import LightShadow from "./LightShadow";
import WaterPolygonEntityVisualizer from "./WaterPolygonEntityVisualizer";
import ShadowDepthFlakeMaterial from "./ShadowDepthFlakeMaterial";
import FlakeMesh from "./FlakeMesh";
import ShadowDirtyState from "./ShadowDirtyState";
import ShadowCasterCulling from "./ShadowCasterCulling";
import ModelEntity from "./ModelEntity";
import ModelMaterial from "./ModelMaterial";
import type Primitive from "./Primitive";
import { MaprayError, LogCode, LogLevel, LogSource, markOnce, forgetOnce } from "./MaprayError";
import type { Renderable } from "./MeshNode";
import DeviceProfile from "./DeviceProfile";
import SunVisualizer from "./SunVisualizer";
import Moon from "./Moon";
import MoonVisualizer from "./MoonVisualizer";
import CloudVisualizer from "./CloudVisualizer";
import StarVisualizer from "./StarVisualizer";
import WireframeMaterial from "./WireframeMaterial";
import { Enum, type EnumType } from "./util/type";
import * as ViewerDefs from "./ViewerDefs";
import type DrawPass from "./DrawPass";

// マウス・Attribution開発
import LogoController from "./LogoController";
import AttributionController from "./AttributionController";
import ContainerController from "./ContainerController";
import Capture from "./Capture";

import type { Area } from "./AreaUtil";
import RenderFlake from "./RenderFlake";
import DemLayerCollection from "./DemLayerCollection";
import DemBinaryManager from "./DemBinaryManager";

import { ExtraRenderer } from "./ExtraRenderer";
import Tiles3DContent from "./3dtiles/Tiles3DContent";
import type Tiles3DScene from "./3dtiles/Tiles3DScene";
import type B3dSceneBase from "./B3dSceneBase";
import type GlobalClock from "./scenev2/GlobalClock";
import type SceneAnimation from "./scenev2/SceneAnimation";
import type Node from "./Node";
import type ModelAsset from "./ModelAsset";
import WaterResource from "./WaterResource";
import type GpuTexture from "./gpu/GpuTexture";
import type Material from "./Material";
import { nextWaterQualityStamp, type WaterQualityDefault } from "./WaterQualityDefault";
import * as MaprayErrorDefs from "./MaprayError";
import Logger from "./Logger";


/**
 * すべての `StyleLayer` の型を登録する。
 */
registerLayerTypes();


/**
 * 表示管理
 *
 * mapray の表示を管理するクラスである。
 */
class Viewer {

    private _container_element: HTMLElement;

    /** このビューアが作ったロゴ・著作権表示用コンテナ。destroy() で消すために保持する */
    private readonly _logo_attribution_containers: HTMLElement[] = [];

    private _canvas_element: HTMLCanvasElement;

    private _glenv: GLEnv;

    private readonly _backend: Viewer.Backend;

    private readonly _antialias: Exclude<Viewer.Antialias, "auto">;

    /** 取得が非同期のデバイスを取得する関数。`init()` が呼んで接続するまで保持する */
    private _device_request: Device.Request | null = null;

    private _camera: Camera;

    private _animation: BindingBlock;

    private _image_provider: ImageProvider;

    private _pending_image_provider_changes = 0;

    /**
     * 北側と南側の極地に関する情報
     */
    private _pole_info: Viewer.PoleInfo;

    private _layers: LayerCollection;

    private _dem_layers: DemLayerCollection;

    private _globe: Globe;

    private _tile_texture_cache: TileTextureCache;

    private _b3d_collection: B3dCollection;

    private _vectile_manager: StyleManager | null;

    private _scene: Scene;

    private readonly _material_cache = new MaterialCache();

    // RenderStage はフレームごとに作られるため、フレームをまたいで使うライトグリッドは Viewer が持つ
    private _punctual_grid?: PunctualGrid;

    private _ground_visibility: boolean;

    private _ground_back_side_visibility: boolean;

    private _ground_edge_visibility: boolean;

    private _entity_visibility: boolean;

    private _point_cloud_visibility: boolean;

    private _b3d_scene_visibility: boolean;

    private _tiles3d_scene_visibility: boolean;

    private _vectile_visibility: boolean;

    private _node_visibility: boolean;

    private _gpu_layer_visibility: boolean = true;

    private _gaussian_splat_visibility: boolean = true;

    private readonly _gaussian_splat_collection = new GaussianSplatCollection( error => this.log( error, LogSource.GAUSSIAN_SPLAT ) );

    private readonly _gpu_layers: GpuLayer[] = [];

    /** onAttach を済ませたレイヤー。デバイスの準備前に足されたレイヤーは init の後で付ける */
    private readonly _gpu_layers_attached = new Set<GpuLayer>();

    /** Cached snapshot of attached GpuLayers in registration order. */
    private _gpu_layers_attached_list: readonly GpuLayer[] = Viewer.EMPTY_GPU_LAYERS;

    private readonly _gpu_layers_attaching = new Map<GpuLayer, { removed: boolean }>();

    private _gpu_layers_attach_pending = false;

    private _ground_opacity: number | Viewer.GroundOpacityByDistance;

    private _background_color: Vector3;

    private _render_mode: Viewer.RenderMode;

    /**
     * 直近フレームでエンティティをエンコーダへ積んだ数と、積めずに描かなかった数
     *
     * 積んだかどうかは絵からは分からないので、テストはここを見て確かめる。
     *
     * @internal
     */
    entity_draw_counts: ViewerDefs.DrawCounts = { encoded: 0, immediate: 0 };

    /**
     * {@link entity_draw_counts} のうち、地表に沿う NORMAL エンティティの数。
     *
     * @internal
     */
    clamped_draw_counts: ViewerDefs.DrawCounts = { encoded: 0, immediate: 0 };

    /**
     * 地表テクスチャへベイクした BAKE エンティティの数。通常のエンティティとは別に数える。
     *
     * @internal
     */
    clamped_bake_draw_counts: ViewerDefs.DrawCounts = { encoded: 0, immediate: 0 };

    /**
     * {@link entity_draw_counts} のうち、ベクトルタイルの数
     *
     * @internal
     */
    vectile_draw_counts: ViewerDefs.DrawCounts = { encoded: 0, immediate: 0 };

    /**
     * 点群をエンコーダで描いた数と GL を直接呼ぶ描画で描いた数
     *
     * @internal
     */
    point_cloud_draw_counts: ViewerDefs.DrawCounts = { encoded: 0, immediate: 0 };

    /**
     * フレーム内で描画対象とした点の数。クアッドとコンピュートシェーダの両方を、負荷調整で間引く前に数える。
     *
     * @internal
     */
    point_cloud_point_count: number = 0;

    /**
     * コンピュートシェーダで描画した点群のボックスと点の数。
     * `point_cloud_draw_counts.encoded` では、クアッド描画とコンピュート描画の両方を数える。
     *
     * @internal
     */
    point_cloud_compute_counts: { boxes: number, points: number, drawn_points: number, point_stride: number }
        = { boxes: 0, points: 0, drawn_points: 0, point_stride: 1 };

    /**
     * 点群の描画にコンピュートシェーダを使うか。無効にすると、対象のボックスもクアッドで描画する。
     * WebGL2 の点群描画には影響しない。
     *
     * @internal
     */
    point_cloud_compute_enabled: boolean = true;

    /**
     * コンピュートシェーダで点群を描画する密度のしきい値 (前フレームの描画対象の点数 ÷ 描画先のピクセル数)。
     * 0 を指定すると密度によらずコンピュートシェーダを使う。クアッドの処理量は点数に、
     * コンピュートシェーダの処理量はピクセル数に比例するため、密度が低いときはクアッドで描画する。
     *
     * @internal
     */
    point_cloud_compute_density: number = 1.27;

    /**
     * 前フレームの画面バッファを再投影してコンピュート描画に再利用するか。
     * 無効な場合はボックス内の全点を描画し、点数の上限も適用しない。
     *
     * @internal
     */
    point_cloud_reprojection_enabled: boolean = true;

    /**
     * 直近のフレームでエンコーダに記録した B3D と 3D Tiles の描画数。数え方は {@link entity_draw_counts} と同じ。
     *
     * @internal
     */
    b3d_draw_counts: ViewerDefs.DrawCounts = { encoded: 0, immediate: 0 };

    /**
     * 直近のフレームでエンコーダに記録した空・太陽・月・星の描画数。
     *
     * @internal
     */
    extras_draw_counts: DrawPass.Counts = { encoded: 0 };

    /**
     * 不透明シーンのコピーを強制するか。コピーを参照するエンティティがないフレームでもエンティティ描画前に作成する。
     *
     * @internal
     */
    force_scene_snapshot: boolean = false;

    /**
     * compute ラスタが 1 フレームに描く点数の予算。0 で無制限
     *
     * 全部の箱を毎フレーム描くが、点は ceil(総点数 ÷ 予算) 個おき。描かない点は前フレームの
     * 再投影が肩代わりし、静止していればその数のフレームで全点描画と同じ絵になる。再投影が無効なら効かない。
     *
     * @internal
     */
    point_cloud_point_budget: number = 10_000_000;

    /**
     * 予算を GPU 時間で自動調整するか
     *
     * 深度 + 色パスの GPU 時間 (点数に比例する部分) が 6ms を超えたら半減、4ms 未満なら倍にする
     * (下限は予算の 1/16、上限は 4 倍)。GPU タイマーが無ければ固定。
     *
     * @internal
     */
    point_cloud_budget_adaptive: boolean = true;

    /**
     * 点群の再投影が有効だったか
     *
     * 振り分けが効いているかを機械的に確かめるためのもの。
     *
     * @internal
     */
    point_cloud_reprojection_counts: { enabled: boolean } = { enabled: false };

    /**
     * 直近のステージがエンコーダへ含められなかった描画対象
     *
     * 含まれなかった対象は、WebGL2 の点群を除いて描かれない。ピックのステージはその場で
     * 捨てられ {@link RenderStage.skipped_categories} からは見えないので、同じ配列をここに持つ
     *
     * @internal
     */
    skipped_draw_targets: readonly string[] = [];

    private _debug_stats?: DebugStats;

    private _point_cloud_collection: PointCloudCollection;

    private _render_callback: RenderCallback;

    private _frame_req_id: number = 0;

    // レンダリングフレームの通し番号 (Scene.updateNodeFrame の冪等化に使う)
    private _frame_number: number = 0;

    private _previous_time?: number;

    private _is_destroyed: boolean = false;
    private _is_destroying = false;

    private _rendering_lost: boolean = false;

    private _rendering_lost_listeners: Set<( info: Viewer.RenderingLostInfo ) => void> = new Set();

    // Scene などはコンストラクタの途中で作るので、フィールドの初期化で先に用意する
    private readonly _logger = new Logger();

    private _rendering_lost_info?: Viewer.RenderingLostInfo;

    private _frames_since_gpu_check: number = 0;

    private _sun: Sun;

    private _moon: Moon;

    private _postProcesses: { process: Viewer.PostProcess, cancel?: () => void }[] = [];

    private _post_process_pipeline: PostProcessPipeline | null = null;

    /** {@link _decideHDRPipeline} の結果の書き込み先。 */
    private readonly _hdr_decision: HDRPipelineDecision.Decision = {
        enabled: false,
        quality: HDRPipelineDecision.NO_ATMOSPHERE_QUALITY,
        unsupported: false,
    };

    private _render_effects: RenderEffects;

    private _perf_monitor: PerformanceMonitor;

    private _logo_controller: LogoController;

    private _attribution_controller: AttributionController;

    private _atmosphere?: Atmosphere;

    private _device_profile: DeviceProfile.ProfileOverride | null = null;

    private _water_quality: WaterQualityDefault | undefined = undefined;

    private _device_capabilities: DeviceProfile.Capabilities;

    private _sunVisualizer?: SunVisualizer;

    private _moonVisualizer?: MoonVisualizer;

    private _cloudVisualizer?: CloudVisualizer;

    private _load_status: Viewer.LoadStatus;

    private _starVisualizer?: StarVisualizer;

    private _ω_limit: number;

    private _init_promise; /* auto-type */

    private _showVolume: boolean = false;

    private _anchor_alpha: number = 0.5;

    private _dots_per_pixel: number;

    private _pixel_ratio: number;

    /** キャンバスに使う比。{@link _pixel_ratio} を GPU の上限に収めたもの */
    private _canvas_pixel_ratio: number;


    /**
     * 表示中（直前の描画）の Flake リスト。
     * @experimental
     */
    private _flake_list: RenderFlake[] = [];

    private _extra_renderers?: ExtraRenderer[];
    private _water_resource?: WaterResource;

    /**
     * Cascaded Shadow Maps コントローラ。コンストラクタで生成。
     *
     * Viewer は毎フレーム update() を呼んで分割・ライト VP を更新し、{@link _renderShadowCasters} でキャスタの深度を書き込む。
     *
     * 影サンプリング側は `Viewer.light_shadow.computeViewToShadowMatrices()` 等をマテリアル uniform に
     * 流し込む。Viewer は影レンダリングそのものに関与しないシンプルな依存関係に留める。
     */
    private _light_shadow: LightShadow | null = null;
    private _light_shadow_resolution: number = 2048;

    /** ライト方向 (GOCS, ライト→物体)。未設定なら _sun.sun_direction の逆を使う。*/
    private _light_shadow_direction_override: Float64Array | null = null;

    /** B3D・3D Tiles・地形の影キャスタを、光の方向へ広げた視体積の走査で集めるか (false なら主描画の可視一覧) */
    private _shadow_caster_traversal: boolean = true;

    /** 今フレームの影のベイクで焼く地形フレーク */
    private _shadow_flake_list: RenderFlake[] = [];

    /** 影キャスタの収集で見込む建物の最大の高さ (m)。視体積を光の方へ広げる距離 = 高さ / tan(光の高度) */
    private static readonly SHADOW_CASTER_MAX_HEIGHT = 300;

    private readonly _shadow_caster_planes: Vector4[] = [0, 1, 2, 3, 4, 5].map( () => GeoMath.createVector4() );
    private readonly _shadow_caster_dir_tmp: Vector3 = GeoMath.createVector3();


    /**
     * container コンテナ (ID または要素)
     * options   生成オプション
     *
     * @throws Error
     * - `options.atmosphere`・`options.sun_visualizer`・`options.moon_visualizer`・`options.cloud_visualizer`・
     *   `options.star_visualizer`・`options.logo_controller`・`options.attribution_controller` のどれかが、
     *   破棄されていない別の Viewer に渡されているとき。canvas などは何も作らない
     * - `options.light_shadow` の `enabled` が true で `quality` が {@link LightShadow.QualityPreset.OFF} のとき
     * - `options.render_effects` の `hdr_mode`・`tonemap_mode`・`bloom_mode` に定義されていない値を指定したとき
     * - container に ID を指定して、その ID の要素が無いとき
     */
    constructor( container: string | HTMLElement, options: Viewer.Option = {} )
    {
        // canvas や GL の資源を作った後に投げると、利用者は destroy() を呼べず資源が残る。
        ParameterRouting.checkViewer( this, options );

        // GL の資源を作る前に契約違反を投げる
        if ( options.light_shadow?.enabled === true && options.light_shadow.quality === LightShadow.QualityPreset.OFF ) {
            throw new Error( "Viewer: options.light_shadow.enabled is true but options.light_shadow.quality is \"off\"" );
        }
        const backend = options.backend ?? Viewer.Backend.WEBGL2;
        const device_backend = Viewer._toDeviceBackend( backend );
        if ( options.log_listener ) {
            this._logger.addListener( options.log_listener );
        }

        var container_element: HTMLElement;
        if ( typeof container === "string" ) {
            // コンテナを ID 指定したとき
            const tmp = document.getElementById( container );
            if ( tmp ) {
                container_element = tmp;
            }
            else {
                throw new Error( "element couldn't be found: " + container );
            }
        }
        else if ( container instanceof HTMLElement ) {
            // コンテナを直接要素で指定のとき
            container_element = container;
        }
        else {
            throw new Error( "unsupported type: " + container );
        }
        // 大気などの外のオブジェクトを接続した後に投げると、その接続が残る
        RenderEffects.__checkOptions( options.render_effects );

        this._ω_limit = 6;  // default omega limit

        this._pixel_ratio = (
            typeof options.pixel_ratio === "number" ? options.pixel_ratio:
            options.pixel_ratio === "device" ? window.devicePixelRatio:
            1
        );

        var canvas = this._createCanvas( container_element );
        this._canvas_element      = canvas;
        this._canvas_pixel_ratio  = this._pixel_ratio;
        // WebGPU の上限はデバイスを作るまで分からないので、作るときに fit_canvas で収め直す
        this._fitCanvas( Infinity );

        const pole_info = new Viewer.PoleInfo( options.pole );

        // インスタンス変数
        this._container_element  = container_element;
        this._backend            = backend;
        this._antialias          = resolveAntialias( device_backend, Viewer._toAntialias( options.antialias ) );
        this._glenv              = new GLEnv( canvas, device_backend );
        const created            = createDevice( device_backend, canvas, {
            antialias: this._antialias,
            fit_canvas: max_canvas_dimension => this._fitCanvas( max_canvas_dimension ),
        } );
        if ( created instanceof Device ) {
            this._attachDevice( created );
        }
        else {
            this._device_request = created;
        }
        // UA / GPU の能力は生成時の値のまま固定する (毎フレーム呼ばない)。WebGPU のデバイスはまだ付いていないので UA だけで判定する
        this._device_capabilities = DeviceProfile.detectCapabilities( this._glenv.has_device ? this._glenv.device : undefined );
        this._perf_monitor       = new PerformanceMonitor( this._glenv );
        this._camera             = new Camera( canvas, this._canvas_pixel_ratio );
        this._animation          = this._createAnimationBindingBlock();
        this._image_provider     = this._createImageProvider( options );
        this._pole_info          = pole_info;
        this._tile_texture_cache = new TileTextureCache( this._glenv, this._image_provider, { pole_info } );
        this._layers             = this._createLayerCollection( options );
        const dem_provider       = this._createDemProvider( options );
        this._dem_layers         = new DemLayerCollection( this, { base_provider: dem_provider, pole_info } );
        this._globe              = new Globe( this._glenv, this._dem_layers, { pole_info } );
        this._b3d_collection     = new B3dCollection( this );
        this._vectile_manager    = null;
        this._scene              = new Scene( this, this._glenv );
        this._ground_visibility  = options.ground_visibility ?? true;
        this._ground_back_side_visibility = options.ground_back_side_visibility ?? false;
        this._ground_edge_visibility = options.ground_edge_visibility ?? true;
        this._entity_visibility  = options.entity_visibility ?? true;
        this._point_cloud_visibility = options.point_cloud_visibility ?? true;
        this._b3d_scene_visibility = options.b3d_scene_visibility ?? true;
        this._tiles3d_scene_visibility = options.tiles3d_scene_visibility ?? true;
        this._vectile_visibility = options.vectile_visibility ?? true;
        this._node_visibility    = true;
        this._ground_opacity     = options.ground_opacity ?? 1.0;
        this._background_color   = Color.createOpaqueColor( options.background_color );
        this._render_mode        = options.render_mode || Viewer.RenderMode.SURFACE;
        this._debug_stats        = options.debug_stats;
        this._point_cloud_collection = this._createPointCloudCollection( options );
        this._render_callback    = this._createRenderCallback( options );
        this._sun                = new Sun();
        this._moon               = new Moon();
        this._load_status        = {
            dem_loading: 0,
            img_loading: 0,
            b3d_loading: 0,
            tiles3d_loading: 0,
            pc_loading: 0,
            entity_loading: 0,
            vectile_loading: 0,
            entity_baking: 0,
            splat_loading: 0,
            total_loading: 0,
        };

        this._atmosphere = options.atmosphere;
        this._render_effects = new RenderEffects();
        this._sunVisualizer = options.sun_visualizer;
        this._moonVisualizer = options.moon_visualizer;
        this._cloudVisualizer = options.cloud_visualizer;
        this._starVisualizer = options.star_visualizer;
        // 大気・太陽・月の窓口の接続は init() (非同期) を待たずここで張る。init で張ると、
        // new Viewer の直後に利用者が設定した値を後から上書きする。
        ParameterRouting.connectViewer( this, options );

        this._createLightShadow( options.light_shadow );

        this._dots_per_pixel = options.dots_per_pixel ?? 1.0;

        // マウス・Attribution開発
        this._logo_controller = options.logo_controller ?? new LogoController();
        // Viewer にデフォルトで生成される著作権情報コンテナ
        this._attribution_controller = options.attribution_controller ?? new AttributionController({
            position: AttributionController.ContainerPosition.BOTTOM_RIGHT
        });
        // 2 つの Viewer で使うと、雲と星は GL の資源、ロゴと著作権表示は DOM が後の Viewer へ移り、一方の
        // destroy() が他方の表示を壊す。init() (非同期) で登録すると、その前に作った 2 つ目の Viewer が検査を通る。
        for ( const obj of [ this._cloudVisualizer, this._starVisualizer, this._logo_controller, this._attribution_controller ] ) {
            obj?.attach( this );
        }

        this._init_promise = this.init();
    }


    /**
     * 初期化
     */
    protected async init(): Promise<void> {
        const promises: Promise<void>[] = [];

        if ( this._device_request !== null ) {
            const request = this._device_request;
            this._device_request = null;
            let device: Device;
            try {
                device = await request();
            }
            catch ( error ) {
                // 指定されたバックエンドで初期化できない場合は、そのエラーを利用者に返す。
                const reason = "WebGPU is not available: " + MaprayError.messageOf( error );
                this.log( new MaprayError( LogCode.MISSING_CAPABILITY, reason, { level: LogLevel.ERROR, feature: "WebGPU" } ) );
                throw new Error( "mapray: " + reason );
            }
            // デバイスの取得中に `destroy()` が呼ばれた場合は、取得したデバイスをここで解放する。
            if ( this._is_destroyed ) {
                device.dispose();
                return;
            }
            this._attachDevice( device );
        }

        await this._layers.init();
        await this._dem_layers.init();

        await this._tile_texture_cache.init();
        await this._globe.init();

        if ( this._is_destroyed ) {
            return;
        }

        if ( this._atmosphere ) {
            this._atmosphere.init( this );
            if ( !this._glenv.supports_hdr_render_target ) {
                this._logHDRUnsupported();
            }
        }

        if ( this._sunVisualizer ) this._sunVisualizer.init( this );
        if ( this._moonVisualizer ) this._moonVisualizer.init( this );
        if ( this._cloudVisualizer ) this._cloudVisualizer.init( this );
        if ( this._starVisualizer ) promises.push( this._starVisualizer.init( this ) );

        // ロゴ・著作権表示用コンテナの作成
        this._createLogoAttributionContainer();
        this._logo_controller.init( this );
        this._attribution_controller.init( this );

        // 並列実行した処理の完了を待つ
        await Promise.all( promises );

        // 最初のフレームの準備
        this._requestNextFrame();
        this._updateCanvasSize();
    }


    /**
     * 初期化処理の Promise です。
     *
     * 初期化処理の完了を待機する際に利用することができます。
     * WebGPU では、これを待った後でシーンを組む必要があります ({@link Viewer.Option.backend} を参照)。
     *
     * @example
     * ```ts
     * try {
     *     const viewer = new Viewer( ... );
     *     await viewer.init_promise;
     *     // viewer の機能にアクセスします。
     * }
     * catch( err ) {
     *     console.error( err );
     * }
     * ```
     */
    public get init_promise(): Promise<void> {
        return this._init_promise;
    }


    /**
     * {@link Viewer.Option.backend} で指定した GPU バックエンド。
     * WebGPU を初期化できず {@link init_promise} が失敗した場合も、指定された値を返す。
     */
    get backend(): Viewer.Backend { return this._backend; }


    /**
     * 表示する絵に掛けるアンチエイリアスの方式。{@link Viewer.Option.antialias} から、Viewer の生成時に決まる。
     *
     * {@link Viewer.Antialias.AUTO} を指定した (または省略した) ときは、実際に選ばれた方式を返す。
     * WebKit のブラウザの WebGPU で {@link Viewer.Antialias.MSAA} を指定したときは、{@link Viewer.Antialias.FXAA} を返す。
     */
    get antialias(): Exclude<Viewer.Antialias, "auto"> { return this._antialias; }


    /** {@link Viewer.Option.antialias} の値を確かめる。省略時は `"auto"` */
    private static _toAntialias( antialias: Viewer.Antialias | undefined ): Viewer.Antialias
    {
        if ( antialias === undefined ) return Viewer.Antialias.AUTO;
        if ( !Object.values<string>( Viewer.Antialias ).includes( antialias ) ) {
            throw new Error( "unknown antialias: " + String( antialias ) );
        }
        return antialias;
    }


    /**
     * `Viewer.Backend` に対応する gpu レイヤーのバックエンド
     *
     * @throws Error  知らない値のとき
     */
    private static _toDeviceBackend( backend: Viewer.Backend ): Device.Backend
    {
        const device_backend = DEVICE_BACKEND_OF.get( backend );
        if ( device_backend === undefined ) {
            throw new Error( "Viewer: unknown backend: " + backend );
        }
        return device_backend;
    }


    /**
     * Viewer を作る前に、指定したバックエンドを利用できるかを調べる。
     * WebGPU は GPU アダプタを取得できるか、WebGL2 はキャンバスから WebGL2 コンテキストを取得できるかを調べる。
     * WebGPU では、アダプタを取得できてもデバイスの取得に失敗し、{@link Viewer.init_promise} が拒否される場合がある。
     *
     * @param backend - 確かめるバックエンド。{@link Viewer.Option.backend} に渡す値
     *
     * @return 使えそうなら `true`。`navigator.gpu` が無い・アダプタが取得できない・`requestAdapter()` が例外を投げる環境では、WebGPU は `false`
     *
     * @throws Error  {@link Viewer.Backend} に無い値のとき (同期的に投げる)
     */
    static isBackendSupported( backend: Viewer.Backend ): Promise<boolean>
    {
        return isBackendSupported( Viewer._toDeviceBackend( backend ) );
    }


    /**
     * デバイスを `GLEnv` に登録する。デバイスの喪失は {@link addEventListenerForRenderingLost} の
     * リスナーに通知し、非同期エラーはログに記録する。
     */
    private _attachDevice( device: Device ): void
    {
        this._glenv.attachDevice( device );
        device.setListener( {
            onLost: detail => {
                this._notifyRenderingLost( Viewer.RenderingLostReason.CONTEXT_LOST, detail );
            },
            onError: ( message, kind, source ) => {
                // 持ち主を付けて送るのは GpuLayer のコマンドだけ。取り外した後に届いたものは出さない
                if ( source !== undefined ) {
                    const layer = source as GpuLayer;
                    if ( this._gpu_layers.includes( layer ) ) this.logGpuLayerFailure( layer, { gpu_error: message } );
                    return;
                }
                const out_of_memory = kind === Device.ErrorKind.OUT_OF_MEMORY;
                const code = out_of_memory ? LogCode.INSUFFICIENT_MEMORY : LogCode.DRAW_ERROR;
                const prefix = out_of_memory ? "GPU out of memory: " : "GPU error: ";
                this.log( new MaprayError( code, prefix + message, { level: LogLevel.ERROR } ) );
            },
        } );
    }


    /**
     * インスタンスを破棄
     *
     * 次の順番で処理を行い、インスタンスを破棄する。
     *
     * 1. アニメーションフレームを止める。({@link render_callback} の {@link RenderCallback.onUpdateFrame onUpdateFrame()} が呼び出されなくなる)
     * 2. {@link render_callback} の {@link RenderCallback.onStop onStop()} を呼び出す。({@link RenderCallback.onStart onStart()} がすでに呼び出されている場合)
     * 3. {@link RenderCallback} インスタンスを this から切り離す。({@link RenderCallback.viewer} プロパティは null を返すようになる)
     * 4. {@link canvas_element} を {@link container_element} から取り外す。(キャンバスは表示されなくなる)
     * 5. データプロバイダのリクエスト、シーンデータのロードの取り消しを試みる。
     *
     * このメソッドを呼び出した後は this に直接的または間接的にアクセスすることはできない。ただし {@link destroy destroy()} の呼び出しは除く。
     * このメソッドは {@link RenderCallback} のメソッドから呼び出してはならない。
     */
    destroy()
    {
        if ( this._is_destroyed || this._is_destroying ) return;
        this._is_destroying = true;
        try {
            this._destroy();
        }
        finally {
            this._is_destroying = false;
        }
    }


    private _destroy(): void
    {
        // フレームを止める
        if ( this._frame_req_id != 0 ) {
            Util.maprayCancelAnimationFrame( this._frame_req_id );
            this._frame_req_id = 0;
        }

        // 1 つのレイヤーの例外で残りの破棄 (デバイスの解放など) を飛ばさない
        for ( const layer of [ ...this._gpu_layers ] ) {
            try {
                this.removeGpuLayer( layer );
            }
            catch ( error ) {
                const message = "GpuLayer.onDetach() threw an exception: " + MaprayError.stringOf( error );
                this.log( new MaprayError( LogCode.CALLBACK_ERROR, message,
                                           { level: LogLevel.ERROR, feature: "GpuLayer.onDetach()", target: layer } ) );
            }
        }

        this._gaussian_splat_collection.dispose();

        // RenderCallback の取り外し
        this._render_callback.detach();
        this._render_callback = this._createRenderCallback( {} );  // NullRenderCallback

        // キャンバスをコンテナから外す
        this._container_element.removeChild( this._canvas_element );

        // ベクトルタイルの後処理
        this._vectile_manager?.__cancel( this._globe );

        // DemProvider のリクエストを取り消す
        this._globe.dispose();

        // ImageProvider のリソースを破棄
        this._tile_texture_cache.dispose();

        // 各レイヤーのリソースを破棄
        this._layers.dispose();

        // すべての B3dScene インスタンスを削除
        this._b3d_collection.clearScenes();

        // 各 SceneLoader の読み込みを取り消す
        this._scene.cancelLoaders();

        // エンティティを外し、Visualizer が抱えた GPU リソースを解放させる
        this._scene.clearEntities();

        this._water_resource?.dispose();

        this._scene.dispose();

        this._material_cache.dispose();

        this._punctual_grid?.dispose();
        this._punctual_grid = undefined;

        // マウス・Attribution開発
        this._logo_controller.destroy();
        this._attribution_controller.destroy();
        // @ts-ignore
        this._attribution_controller = null;

        this._atmosphere?.destroy();
        this._sunVisualizer?.detach( this );
        this._moonVisualizer?.detach( this );
        this._cloudVisualizer?.destroy();
        this._starVisualizer?.destroy();

        // CSM 影 (シャドウマップの FBO/テクスチャと深度パスのマテリアル) のリソースを破棄
        this._light_shadow?.dispose();
        this._light_shadow = null;
        this._shadow_depth_flake_material?.dispose();
        this._shadow_depth_flake_material = null;
        for ( const material of this._shadow_depth_materials.values() ) {
            material.dispose();
        }
        this._shadow_depth_materials.clear();
        this._shadow_depth_of.clear();
        this._shadow_depth_of_entity.clear();

        // HDR パイプライン
        if ( this._post_process_pipeline ) {
            this._post_process_pipeline.dispose();
            this._post_process_pipeline = null;
        }

        this._perf_monitor.dispose();

        // 取得済みの GPU デバイス。取得に失敗した場合は未設定。
        if ( this._glenv?.has_device ) {
            this._glenv.device.dispose();
        }

        // ロゴ・著作権用コンテナの削除
        this._deleteLogoAttributionContainer();

        // 破棄確定
        this._is_destroyed = true;

        this._cancelPostProcesses();
    }


    /**
     * キャンバス要素を生成
     * @param  container
     */
    private _createCanvas( container: Element ): HTMLCanvasElement
    {
        var canvas = document.createElement( "canvas" );
        canvas.className = "mapray-canvas";
        canvas.style.width = "100%";
        canvas.style.height = "100%";
        container.appendChild( canvas );
        return canvas;
    }


    /**
     * DemProvider を生成
     */
    private _createDemProvider( options: Viewer.Option ): DemProvider
    {
        if ( options.dem_provider )
            return options.dem_provider;
        else
            return new FlatDemProvider();
    }


    /**
     * animation.BindingBlock を生成
     */
    private _createAnimationBindingBlock(): BindingBlock
    {
        let abb = new EasyBindingBlock();
        abb.addDescendantUnbinder( () => { this._unbindDescendantAnimations(); } );
        return abb;
    }


    /**
     * ImageProvider を生成
     */
    private _createImageProvider( options: Viewer.Option ): ImageProvider
    {
        if ( options.image_provider )
            return options.image_provider;
        else {
            return new StandardImageProvider( { url: "http://cyberjapandata.gsi.go.jp/xyz/std/", min_level: 0, max_level: 18 } );
        }
    }


    /**
     * LayerCollection を生成
     */
    private _createLayerCollection( options: Viewer.Option )
    {
        var layers = (options.layers) ? options.layers : undefined;
        return new LayerCollection( this, layers );
    }


    /**
     * PointCloudCollection を生成
     */
    private _createPointCloudCollection( options: Viewer.Option )
    {
        // const point_cloud_providers = (options.point_cloud_providers) ? options.point_cloud_providers : {};
        return new PointCloudCollection( this._scene );
    }


    /**
     * RenderCallback を生成
     */
    private _createRenderCallback( options: Viewer.Option )
    {
        var callback;
        if ( options && options.render_callback )
            callback = options.render_callback;
        else
            callback = new NullRenderCallback();

        callback.attach( this );

        return callback;
    }


    /**
     * ロゴ・著作権表示用コンテナの作成
     */
    private _createLogoAttributionContainer()
    {
        for ( const position of Viewer._positions )
        {
            const container = document.createElement( "div" );
            container.className = position;
            this._container_element.appendChild( container );
            this._logo_attribution_containers.push( container );
        }
    }


    /**
     * ロゴ・著作権表示用コンテナの削除
     */
    private _deleteLogoAttributionContainer()
    {
        for ( const container of this._logo_attribution_containers )
        {
            container.remove();
        }
        this._logo_attribution_containers.length = 0;
    }


    /**
     * コンテナ要素 (キャンバス要素を保有する)
     */
    get container_element(): HTMLElement { return this._container_element; }


    /**
     * キャンバス要素
     */
    get canvas_element(): HTMLCanvasElement { return this._canvas_element; }


    /**
     * CSSピクセルの解像度とキャンバスピクセルの解像度の比
     *
     * {@link setPixelRatio} または {@link Viewer.Option.pixel_ratio} で指定した値を返す。
     */
    get pixel_ratio() { return this._pixel_ratio; }


    /**
     * CSSピクセルの解像度とキャンバスピクセルの解像度の比を設定する。
     *
     * キャンバスのバッキング解像度と HDR パイプラインのフレームバッファを
     * 新しい比で作り直す。1 未満にすると描画負荷を大きく減らせる。
     *
     * キャンバスの 1 辺が GPU の上限 (WebGPU の `maxTextureDimension2D`) を超える場合は、縦横を同じ比で縮めて描画し、
     * `exceeded_limit` の warning を 1 回通知する。{@link pick} の座標は縮めた後も CSS ピクセルで渡す。
     *
     * @param pixel_ratio  比 (CSS ピクセル 1 つあたりのキャンバスピクセル数)
     */
    setPixelRatio( pixel_ratio: number ): void
    {
        this._pixel_ratio = pixel_ratio;
        if ( this._rendering_lost ) {
            // キャンバスは触らないが、Camera.getRay の座標の変換は新しい比に合わせる
            this._canvas_pixel_ratio = pixel_ratio;
            this._camera.setCanvasPixelRatio( pixel_ratio );
        }
        this._updateCanvasSize();
    }


    /**
     * キャンバスピクセルの数を CSS ピクセルの数で割った比。
     *
     * 通常は {@link pixel_ratio} と同じ。キャンバスの 1 辺が GPU の上限を超える場合は、縦横を同じ比で縮めた値になる。
     *
     * @internal
     */
    get canvas_pixel_ratio(): number { return this._canvas_pixel_ratio; }


    /**
     * アニメーションパラメータ設定
     */
    get animation(): BindingBlock { return this._animation; }


    /**
     * DEM データプロバイダ
     */
    get dem_provider(): DemProvider { return this._dem_layers.getBaseLayer().provider; }


    /**
     * 画像プロバイダ
     */
    get image_provider(): ImageProvider { return this._image_provider; }


    /**
     * 地図レイヤー管理
     */
    get layers(): LayerCollection { return this._layers; }


    /**
     * DEM レイヤーコレクションを取得
     */
    get dem_layers(): DemLayerCollection { return this._dem_layers; }


    /**
     * 点群管理
     */
    get point_cloud_collection(): PointCloudCollection { return this._point_cloud_collection; }


    /**
     * 3D Gaussian Splatting のデータの集まり
     *
     * WebGPU バックエンドでだけ描かれる。
     *
     * @experimental
     */
    get gaussian_splat_collection(): GaussianSplatCollection { return this._gaussian_splat_collection; }


    /**
     * B3dScene 管理
     */
    get b3d_collection(): B3dCollection { return this._b3d_collection; }


    /**
     * レンダリングコールバック
     */
    get render_callback(): RenderCallback { return this._render_callback; }


    /**
     * レンダリングモード
     */
    get render_mode(): Viewer.RenderMode { return this._render_mode; }


    /**
     * レンダリングモードを設定
     */
    set render_mode( val: Viewer.RenderMode ) { this._render_mode = val; }


    /**
     * デバッグ統計オブジェクト
     */
    get debug_stats(): DebugStats | undefined { return this._debug_stats; }


    /**
     * カメラ
     */
    get camera(): Camera { return this._camera; }


    /**
     * ベクトルタイルを管理するオブジェクト
     *
     * @defaultValue `null`
     *
     * @see {@link setVectileManager},
     *      {@link Viewer.Category.VECTILE}
     */
    get vectile_manager(): StyleManager | null
    { return this._vectile_manager; }


    /**
     * モデルシーン
     */
    get scene(): Scene { return this._scene; }


    /**
     * 内部的に実装で使用される WebGL レンダリングコンテキスト情報
     * @internal
     */
    get glenv(): GLEnv { return this._glenv; }


    /**
     * GPU デバイス
     * @internal
     */
    get device(): Device { return this._glenv.device; }


    /**
     * WebGPU に描画レイヤーを追加する。レイヤーは追加順に描画する。
     * デバイスの準備前に追加した場合は、{@link init_promise} が解決した後に {@link GpuLayer.onAttach} を呼ぶ。
     * WebGL2 ではレイヤーを登録せず、{@link addEventListenerForLog} に登録したリスナーに警告を送る。
     *
     * @throws デバイスの準備が完了した後に追加したレイヤーの {@link GpuLayer.onAttach} が投げた例外。レイヤーは取り除かれ、例外はそのまま投げ直される。
     *         準備の前に追加したレイヤーの例外は投げられず、レイヤーを取り除いたうえで {@link addEventListenerForLog} に登録したリスナーへ通知される。
     *
     * @experimental
     */
    addGpuLayer( layer: GpuLayer ): void
    {
        if ( this._is_destroyed || this._is_destroying ) return;
        if ( this._glenv.backend !== Device.Backend.WEBGPU ) {
            this.log( new MaprayError( LogCode.UNSUPPORTED_FEATURE,
                "GpuLayer is available only on the WebGPU backend; the layer is not drawn",
                { level: LogLevel.WARNING, feature: "GpuLayer" } ) );
            return;
        }
        if ( this._gpu_layers.includes( layer ) ) return;
        this._gpu_layers.push( layer );
        if ( !this._gpu_layers_attach_pending ) {
            const failure = this._attachGpuLayer( layer );
            if ( failure !== undefined ) throw failure.error;
        }
        if ( this._gpu_layers_attached.has( layer ) || this._gpu_layers_attach_pending ) return;

        // 初期化中の登録は完了時点の追加順で処理する。削除済みのレイヤーを Promise に残さない。
        this._gpu_layers_attach_pending = true;
        void this._init_promise.then( () => {
            this._gpu_layers_attach_pending = false;
            for ( const pending of [ ...this._gpu_layers ] ) {
                const late = this._attachGpuLayer( pending );
                if ( late ) {
                    const message = "GpuLayer.onAttach() threw an exception: " + MaprayError.stringOf( late.error ) + "; the layer is removed";
                    this.log( new MaprayError( LogCode.CALLBACK_ERROR, message,
                                               { level: LogLevel.ERROR, feature: "GpuLayer.onAttach()", target: pending } ) );
                }
            }
        }, () => { this._gpu_layers_attach_pending = false; } );
    }


    /**
     * GPU レイヤーを取り除く。接続済みなら {@link GpuLayer.onDetach} を呼ぶ。
     * 接続中なら、{@link GpuLayer.onAttach} が正常に戻った時点で解放する。
     *
     * @throws {@link GpuLayer.onDetach} が投げた例外。レイヤーは取り除かれた後に投げ直される。
     *         {@link destroy} の中と接続完了まで解放を待った場合は、例外をログに出す。
     *
     * @experimental
     */
    removeGpuLayer( layer: GpuLayer ): void
    {
        const i = this._gpu_layers.indexOf( layer );
        if ( i < 0 ) return;
        this._gpu_layers.splice( i, 1 );
        const attaching = this._gpu_layers_attaching.get( layer );
        if ( attaching ) attaching.removed = true;
        if ( this._gpu_layers_attached.delete( layer ) ) {
            this._rebuildAttachedGpuLayers();
            layer.onDetach?.();
        }
    }


    /**
     * GPU レイヤーのその回の失敗を、レイヤーと失敗の種類ごとに 1 回だけ、レイヤーを `target` にしてログに出す
     *
     * 失敗したレイヤーは、その回だけ描かれない (ほかのレイヤーは描かれる)。
     *
     * @param layer - 失敗したレイヤー
     * @param cause - コールバックの例外 (`callback_error`) か、レイヤーが積んだコマンドの GPU のエラー (`draw_error`)
     *
     * @internal
     */
    logGpuLayerFailure( layer: GpuLayer,
                        cause: { callback: "GpuLayer.onCompute()" | "GpuLayer.onDraw()", error: unknown } | { gpu_error: string } ): void
    {
        const skipped = "; the layer is not drawn in this frame or pick, and the other layers are drawn";
        if ( "callback" in cause ) {
            if ( !markOnce( layer, cause.callback ) ) return;
            const message = cause.callback + " threw an exception: " + MaprayError.stringOf( cause.error ) + skipped;
            this.log( new MaprayError( LogCode.CALLBACK_ERROR, message, { level: LogLevel.ERROR, feature: cause.callback, target: layer } ) );
        }
        else {
            if ( !markOnce( layer, LogCode.DRAW_ERROR ) ) return;
            // スコープには、レイヤーを描くために mapray が積むコマンド (描画先・GPU 時間の解決) も入る
            const message = "GPU error while drawing a GpuLayer: " + cause.gpu_error + skipped;
            this.log( new MaprayError( LogCode.DRAW_ERROR, message, { level: LogLevel.ERROR, feature: "GpuLayer", target: layer } ) );
        }
    }


    /**
     * 描く準備のできた GPU レイヤー (追加順)
     *
     * @internal
     */
    get gpu_layers(): readonly GpuLayer[]
    {
        return this._gpu_layers_attached_list ?? Viewer.EMPTY_GPU_LAYERS;
    }

    private _rebuildAttachedGpuLayers(): void
    {
        this._gpu_layers_attached_list = this._gpu_layers_attached.size === 0
            ? Viewer.EMPTY_GPU_LAYERS
            : Object.freeze( this._gpu_layers.filter( layer => this._gpu_layers_attached.has( layer ) ) );
    }

    private static readonly EMPTY_GPU_LAYERS: readonly GpuLayer[] = Object.freeze( [] );


    /** 登録済みのレイヤーを接続し、onAttach の例外があれば登録から外して返す。 */
    private _attachGpuLayer( layer: GpuLayer ): { error: unknown } | undefined
    {
        if ( this._is_destroyed || this._is_destroying || !this._glenv.has_device ) return undefined;
        if ( this._gpu_layers_attached.has( layer ) || this._gpu_layers_attaching.has( layer ) ||
             !this._gpu_layers.includes( layer ) ) return undefined;
        const device = this._glenv.device;
        if ( !( device instanceof WebGPUDevice ) ) return undefined;

        const attaching = { removed: false };
        this._gpu_layers_attaching.set( layer, attaching );
        try {
            layer.onAttach?.( { device: device.device } );
        }
        catch ( error ) {
            if ( !attaching.removed ) this.removeGpuLayer( layer );
            return { error };
        }
        finally {
            this._gpu_layers_attaching.delete( layer );
        }

        if ( attaching.removed ) {
            // 接続中に取り除かれた登録は、onAttach が返るまで解放できない。
            try {
                layer.onDetach?.();
            }
            catch ( error ) {
                const message = "GpuLayer.onDetach() threw an exception: " + MaprayError.stringOf( error );
                this.log( new MaprayError( LogCode.CALLBACK_ERROR, message,
                                           { level: LogLevel.ERROR, feature: "GpuLayer.onDetach()", target: layer } ) );
            }
        }
        else {
            this._gpu_layers_attached.add( layer );
            this._rebuildAttachedGpuLayers();
        }
        return undefined;
    }


    /**
     * Engine performance monitor (CPU sections + GPU timer queries).
     * @internal
     */
    get performance_monitor(): PerformanceMonitor { return this._perf_monitor; }


    /**
     * @internal
     */
    get globe(): Globe { return this._globe; }


    /**
     * 内部的に実装で使用される地図画像タイル管理
     * @internal
     */
    get tile_texture_cache(): TileTextureCache { return this._tile_texture_cache; }


    /**
     * 地表・レイヤー・エンティティが共有するマテリアル
     * @internal
     */
    get material_cache(): MaterialCache { return this._material_cache; }


    /**
     * 局所光源のライトグリッド。最初に参照したときに作る
     * @internal
     */
    get punctual_grid(): PunctualGrid { return this._punctual_grid ??= new PunctualGrid( this._glenv ); }


    /**
     * フレーム内で共有するテクスチャの表
     * @internal
     */
    get frame_textures(): FrameTextures { return this._glenv.frame_textures; }


    /**
     *
     */
    get logo_controller(): LogoController { return this._logo_controller; }


    /**
     *
     */
    get attribution_controller(): AttributionController { return this._attribution_controller; }


    /**
     */
    get load_status(): Viewer.LoadStatus { return this._load_status; }


    /**
     * 描画できなくなったかどうか
     *
     * `true` になると以後は描画しない。理由は {@link addEventListenerForRenderingLost} で受け取る。
     */
    get rendering_lost(): boolean { return this._rendering_lost; }


    /**
     * 描画できなくなったときに 1 回だけ呼ばれるイベントを登録
     *
     * 描画は再開しないので、利用者へのメッセージ表示などに使う。
     * 通知の後も {@link RenderCallback.onUpdateFrame onUpdateFrame()} は呼ばれ続ける。
     * 既に描画不能になっている場合は、登録した直後 (非同期) に 1 回だけ呼ばれる。
     * WebGL コンテキストがロストしたときは `webglcontextlost` を受け取った時点で呼ばれる。
     * WebGPU のデバイスを失ったときは `GPUDevice.lost` が解決した時点で呼ばれる。
     * ロストの通知はブラウザから遅れて届くため、届く前の描画で例外が出たり、通知されなかったりすることがある。
     */
    addEventListenerForRenderingLost( listener: ( info: Viewer.RenderingLostInfo ) => void ): void
    {
        this._rendering_lost_listeners.add( listener );
        const info = this._rendering_lost_info;
        if ( info ) {
            // 予約から呼ぶまでの間に remove されたら呼ばない
            queueMicrotask( () => this._callRenderingLostListener( listener, info ) );
        }
    }


    /**
     * {@link addEventListenerForRenderingLost} で登録したイベントを削除
     */
    removeEventListenerForRenderingLost( listener: ( info: Viewer.RenderingLostInfo ) => void ): void
    {
        this._rendering_lost_listeners.delete( listener );
    }


    /**
     * Mapray のログ (データ読み込みや描画に関するエラー・警告) を受け取るリスナーを登録する。
     *
     * シーングラフ、glTF、シーンファイル、3D Tiles、B3D、点群で発生した問題を、エラーコード ({@link Viewer.LogItem.code})・
     * ログレベル ({@link Viewer.LogItem.level})・発生元サブシステム ({@link Viewer.LogItem.source}) 付きで受け取る。
     * 発生元のオブジェクトやリソースは {@link Viewer.LogItem.target} および {@link Viewer.LogItem.url} で特定できる。
     *
     * - フレーム描画ごとに発生しうる問題は、同一要因につき初回のみ通知される。
     * - リソース読み込みの失敗は、試行が失敗するたびに通知される (キャンセルによる中断は通知されない)。
     * - 3D Tiles において tileset 内の全タイルに共通する glTF の問題は、tileset ごとに初回のみ通知される。
     * - フレーム描画中に発生した問題は当該フレームの描画完了後に、{@link pick} の実行中に発生した問題はピック結果の確定後に、まとめて通知される。
     * - Scene ファイル v2 の時計とアニメーションの `seek()` で発生した問題は、トラックの値をすべて反映した後、`seek()` から戻る前にまとめて通知される。
     * - リスナー実行中に発生したログは、現在配信中のログが全リスナーへ通知された後に配信される。リスナー内でのログ出力が連鎖した場合、再帰深度が 16 段を超えた分は破棄される。
     * - リスナーが 1 つも登録されていない場合は、`level` に応じて `console.error` / `console.warn` / `console.info` へ出力される。
     * - `Viewer` コンストラクタの初期化中に発生するログも受け取る場合は、{@link Viewer.Option.log_listener} で指定する。
     */
    addEventListenerForLog( listener: ( item: Viewer.LogItem ) => void ): void
    {
        this._logger.addListener( listener );
    }


    /**
     * {@link addEventListenerForLog} で登録したリスナーを解除する。
     */
    removeEventListenerForLog( listener: ( item: Viewer.LogItem ) => void ): void
    {
        this._logger.removeListener( listener );
    }


    /**
     * ログを記録する ({@link addEventListenerForLog})。
     *
     * @param error   記録するエラー・警告
     * @param source  `error.source` が未指定の場合に適用する発生元サブシステム
     * @internal
     */
    log( error: MaprayError, source: LogSource = LogSource.RENDERING ): void
    {
        this._logger.log( error.toLogItem( source ) );
    }


    /**
     * `action` の実行中に記録されたログを、`action` の終了後に配信する
     *
     * @internal
     */
    runLogBuffered<T>( action: () => T ): T
    {
        return this._logger.runBuffered( action );
    }


    /**
     * 読み込み中のもの ({@link load_status}) も、初期化中のプロバイダも無いかを取得
     *
     * プロバイダの初期化は {@link load_status} に数えないので、ここで別に見る。
     * 読み込みの数は直前のフレームの終わりの値。
     * @internal
     */
    get isIdle(): boolean { return this._load_status.total_loading === 0 && !this._isInitializing(); }


    private _isInitializing(): boolean
    {
        if ( this._globe.status === Globe.Status.NOT_READY || this._dem_layers.isInitializing() ) return true;
        if ( this._pending_image_provider_changes > 0 ) return true;
        if ( this._tile_texture_cache.isInitializing() || this._layers.isInitializing() ) return true;
        for ( const it = this._b3d_collection.getIterator(); it.value; it.next() ) {
            if ( it.value.isInitializing() ) return true;
        }
        for ( let i = 0; i < this._point_cloud_collection.length; ++i ) {
            if ( this._point_cloud_collection.get( i ).provider.isInitializing() ) return true;
        }
        return false;
    }


    /** @internal */
    waitForIdle( stable_frames: number = 1 ): Promise<void>
    {
        return new Promise<void>( resolve => {
            let counter = 0;
            this.addPostProcess( () => {
                if ( !this.isIdle ) {
                    counter = 0;
                    return true;
                }
                if ( ++counter >= stable_frames ) {
                    resolve();
                    return false;
                }
                return true;
            } );
        } );
    }


    /**
     */
    get sun(): Sun { return this._sun; }


    /**
     */
    get moon(): Moon { return this._moon; }


    /**
     */
    get atmosphere() { return this._atmosphere; }


    /**
     * 描画エフェクトの設定を取得
     *
     * トーンマップ・ブルーム・自動露出・サンシャフト・出力ガンマ、および
     * HDR パイプラインの張り方を保持する。インスタンスは常に存在し、
     * 設定を変更すると次のフレームの描画から反映される。
     *
     * 初期値は {@link Viewer.constructor} の `options.render_effects` で指定する。
     */
    get render_effects(): RenderEffects { return this._render_effects; }


    /**
     * HDR ポストプロセスパイプライン。有効な HDR フレームでのみ存在する。
     * @internal
     */
    get post_process_pipeline(): PostProcessPipeline | null { return this._post_process_pipeline; }


    /**
     * カスケードシャドウマップの設定 ({@link LightShadow})
     *
     * コンストラクタで作られる。初期値は {@link Viewer.constructor} の `options.light_shadow` で指定する。
     * 作れなかった場合 (WebGL2 の機能が足りないなど) は `null` を返す。
     */
    get light_shadow(): LightShadow | null { return this._light_shadow; }


    /**
     * シャドウを投影する光源方向を太陽の位置とは独立に指定する (シェーディング自体の太陽方向は変わらない)
     *
     * @param dir  GOCS における光源から被照面へ向かう方向ベクトル (非正規化可)。`null` で太陽の方向に戻る
     */
    setLightShadowDirection( dir: Vector3 | null ): void
    {
        if ( dir === null ) {
            this._light_shadow_direction_override = null;
            return;
        }
        if ( !this._light_shadow_direction_override ) {
            this._light_shadow_direction_override = new Float64Array( 3 );
        }
        this._light_shadow_direction_override[0] = dir[0];
        this._light_shadow_direction_override[1] = dir[1];
        this._light_shadow_direction_override[2] = dir[2];
    }


    /**
     */
    get sunVisualizer() { return this._sunVisualizer; }


    /**
     */
    get moonVisualizer() { return this._moonVisualizer; }


    /**
     */
    get cloudVisualizer() { return this._cloudVisualizer; }


    /**
     * 現在適用中の {@link DeviceProfile.Profile} (適用していなければ null)。
     *
     * {@link applyDeviceProfile} で渡したプロファイルに、{@link overrideDeviceProfile} で変えた項目を重ねた値。
     * {@link applyDeviceProfile} を呼ばずに {@link overrideDeviceProfile} だけを呼んだ場合は、上書きした項目だけを持つ。
     * 各オブジェクトの API ({@link Atmosphere.setQuality} 等) で個別に変えた値は入らない。
     */
    get device_profile(): Readonly<DeviceProfile.ProfileOverride> | null { return this._device_profile; }


    /**
     * この端末の能力の判定材料。
     *
     * {@link Viewer} の生成時に 1 回だけ判定し、以後は同じ値を返す (毎フレーム判定し直さない)。
     * {@link init_promise} を待たずに読める。
     *
     * WebGL2 では、UserAgent と、生成時に取得した GPU の上限・能力から判定する。
     * WebGPU では、生成時に GPU のデバイスがまだ無いので UserAgent だけで判定する。
     * iPhone と iPad 以外では {@link DeviceProfile.Capabilities.tier} が `"unknown"`、
     * {@link DeviceProfile.Capabilities.confidence} が `"low"` になり、デバイスを取得した後も値は変わらない。
     *
     * 3D Tiles 等を使うかどうかの判断はこの値を見てアプリが行う
     * (SDK 側で例外や自動無効化は行わない)。
     */
    get device_capabilities(): Readonly<DeviceProfile.Capabilities> { return this._device_capabilities; }


    /**
     * UserAgent と GPU の上限・能力 (WebGPU では UserAgent だけ) から自動判定したプロファイルを適用する。
     * {@link device_capabilities} の {@link DeviceProfile.Capabilities.suggested_profile}
     * を {@link applyDeviceProfile} に渡す薄いラッパ。
     *
     * {@link device_capabilities} は {@link Viewer} の生成時に決まるので、{@link init_promise} を待たずに呼べる。
     *
     * @returns 適用されたプロファイル
     */
    applyAutoDeviceProfile(): DeviceProfile.Profile
    {
        const profile = this._device_capabilities.suggested_profile;
        this.applyDeviceProfile( profile );
        return profile;
    }


    /**
     * デバイス / 用途別の描画品質プロファイルを一括適用する。
     *
     * 大気・後処理・水面・PBR・局所光源・影・雲・動的 cubemap・解像度・既存の 3D Tiles・B3D・地形・点群・
     * シーングラフが、渡したプロファイルの値になる。
     * 水面だけは次に描くフレームから変わる。以後に作る 3D Tiles・B3D・点群も、この値で作られる
     * (3D Tiles のシーンのオプションに書いた項目は、そちらの値になる)。
     * そのあと {@link Atmosphere.setQuality} や {@link Tiles3DScene.setSseThreshold} などで
     * 1 つだけ変えると、変えたものだけがその値になる。
     * もう一度このメソッドを呼ぶと、その変更は捨てられ、プロファイルの値に戻る。
     *
     * 引数は全項目を書く。1 項目だけ変えるときは {@link overrideDeviceProfile} を使う。
     *
     * プロファイルは、各機能が有効なときの品質・設定だけを決め、機能の有効・無効は変えない
     * (影の {@link LightShadow.setEnabled}、雲の {@link CloudVisualizer.setVisibility} などはアプリが決める)。
     * 無効な機能には効かず、後で有効にするとプロファイルの品質で動く。
     *
     * 通常は {@link DeviceProfile.IOS_MOBILE} 等の既製プロファイルを渡せばよい。
     * 端末から自動で選んだプロファイルを当てるときは {@link applyAutoDeviceProfile} を使う。
     *
     * @example
     * ```ts
     * viewer.applyDeviceProfile( mapray.DeviceProfile.IOS_MOBILE );
     * ```
     *
     * @throws TypeError   項目が欠けている、知らない項目がある、型が違うとき。何も当てずに投げる
     * @throws RangeError  列挙に無い値のとき。何も当てずに投げる
     */
    applyDeviceProfile( profile: DeviceProfile.Profile ): void
    {
        // 当てる前に全項目を確かめる。欠けた項目を飛ばすと、前のプロファイルの値が残って
        // どちらのプロファイルでもない状態になる。途中で投げると前半だけが当たる
        assertProfile( profile, true );
        this._device_profile = freezeProfileCopy( profile );
        this._applyProfileFields( profile );
    }


    /**
     * 現在のデバイスプロファイルに部分的な上書きを適用する。
     *
     * 指定したフィールドだけを対応するオブジェクトへ反映し、未指定のフィールド
     * には何も適用しない (プロファイル全体を再適用しないため、適用後にアプリ
     * ケーションが個別に変更した状態を上書きしない)。オブジェクトごとの項目
     * (`tiles3d` 等) は 1 段だけ合成するので、`{ tiles3d: { sse_threshold: 30 } }` は他の `tiles3d` の項目を残す。
     * 上書き結果は {@link device_profile} に反映される。プロファイル未適用の場合は、
     * 何も当てていない状態を基準にする ({@link device_profile} は上書きした項目だけを持つ)。
     *
     * @example
     * ```ts
     * viewer.overrideDeviceProfile( { tiles3d: { sse_threshold: 30 } } );
     * ```
     *
     * 値が `undefined` の項目は、指定しなかったものとして扱う。
     *
     * @throws TypeError   知らない項目がある、型が違うとき。何も当てずに投げる
     * @throws RangeError  列挙に無い値のとき。何も当てずに投げる
     */
    overrideDeviceProfile( overrides: DeviceProfile.ProfileOverride ): void
    {
        assertProfile( overrides, false );
        overrides = withoutUndefined( overrides );
        const base: DeviceProfile.ProfileOverride = this._device_profile ?? {};
        this._device_profile = freezeProfileCopy( {
            ...base,
            ...overrides,
            pbr:         mergeSettings( base.pbr,         overrides.pbr ),
            punctual:    mergeSettings( base.punctual,    overrides.punctual ),
            shadow:      mergeSettings( base.shadow,      overrides.shadow ),
            tiles3d:     mergeSettings( base.tiles3d,     overrides.tiles3d ),
            b3d:         mergeSettings( base.b3d,         overrides.b3d ),
            terrain:     mergeSettings( base.terrain,     overrides.terrain ),
            point_cloud: mergeSettings( base.point_cloud, overrides.point_cloud ),
            scene_graph: mergeSettings( base.scene_graph, overrides.scene_graph ),
        } );
        this._applyProfileFields( overrides );
    }


    /**
     * LightShadow を作り、`options.light_shadow` を当てる。作れなければログを出して影なしにする。
     */
    private _createLightShadow( option?: LightShadow.Option ): void
    {
        try {
            this._light_shadow = new LightShadow( this._glenv, this._light_shadow_resolution );
        } catch ( e ) {
            this.log( new MaprayError( LogCode.MISSING_CAPABILITY,
                "the scene is drawn without shadows because LightShadow could not be created: "
                + MaprayError.messageOf( e ), { feature: "LightShadow" } ) );
            this._light_shadow = null;
            return;
        }
        const light_shadow = this._light_shadow;
        if ( option?.resolution !== undefined ) {
            light_shadow.setResolution( option.resolution );
        }
        if ( option?.quality !== undefined ) {
            light_shadow.setQualityPreset( option.quality );
        }
        light_shadow.setEnabled( option?.enabled ?? false );
    }


    /**
     * プロファイルの影の項目を LightShadow に当てる。undefined の項目は変えない。有効・無効は変えない。
     */
    private _applyShadowProfile( light_shadow: LightShadow, shadow: Partial<DeviceProfile.ShadowSettings> ): void
    {
        if ( shadow.quality !== undefined ) {
            // setQualityPreset() は影を有効にするので、当てる前の状態に戻す
            const enabled = light_shadow.enabled;
            light_shadow.setQualityPreset( shadow.quality );
            light_shadow.setEnabled( enabled );
        }
        if ( shadow.resolution !== undefined ) {
            light_shadow.setResolution( shadow.resolution );
        }
    }


    /**
     * プロファイルの各フィールドをサブシステムへ反映する。
     * undefined のフィールドには何も適用しない (現在の設定を維持する)。
     */
    private _applyProfileFields( profile: DeviceProfile.ProfileOverride ): void
    {
        if ( profile.atmosphere !== undefined && this._atmosphere ) {
            this._atmosphere.setQuality( profile.atmosphere );
        }

        // pipeline は遅延生成なので、品質は render_effects に持たせ、_updateFrame() が生成時と毎フレームに読む
        if ( profile.post_process !== undefined ) {
            this._render_effects.setPostProcessQuality( profile.post_process );
        }

        if ( profile.water !== undefined ) {
            this._water_quality = { quality: profile.water, stamp: nextWaterQualityStamp() };
        }

        // PBR モデル: ModelContainer が Scene 経由で参照する quality を更新
        if ( profile.pbr?.quality !== undefined ) {
            this._scene.setPbrQuality( profile.pbr.quality );
        }

        if ( profile.punctual?.distance !== undefined ) {
            this._scene.setPunctualDistance( profile.punctual.distance );
        }

        if ( profile.shadow !== undefined && this._light_shadow ) {
            this._applyShadowProfile( this._light_shadow, profile.shadow );
        }

        if ( profile.cloud !== undefined && this._cloudVisualizer ) {
            // setQualityPreset() は表示・非表示も変えるので、当てる前の状態に戻す
            const visible = this._cloudVisualizer.visibility === true;
            this._cloudVisualizer.setQualityPreset( profile.cloud );
            this._cloudVisualizer.setVisibility( visible );
        }

        // 動的 cubemap (mapray_generated) の自動再焼成間隔の下限。アプリが有効化した
        // bake の更新間隔をこの値以上に抑制する。
        if ( profile.pbr?.env_map_stride !== undefined ) {
            this._scene.setAtmosphereDrivenStrideCap( profile.pbr.env_map_stride, this._atmosphere );
        }

        if ( profile.pixel_ratio !== undefined ) {
            this.setPixelRatio( profile.pixel_ratio );
        }

        // 既存の全シーンに適用し、以後 b3d_collection が生成するシーンの既定値にもなる
        const tiles3d = profile.tiles3d;
        if ( tiles3d?.max_texture_size !== undefined ) {
            this._b3d_collection.setDefaultMaxTextureSize( tiles3d.max_texture_size );
        }
        if ( tiles3d?.sse_threshold !== undefined ) {
            this._b3d_collection.setDefaultSseThreshold( tiles3d.sse_threshold );
        }
        if ( tiles3d?.max_cache_bytes !== undefined ) {
            this._b3d_collection.setDefaultMaxCacheBytes( tiles3d.max_cache_bytes );
        }
        if ( tiles3d?.max_content_bytes !== undefined ) {
            this._b3d_collection.setDefaultMaxContentBytes( tiles3d.max_content_bytes );
        }
        if ( tiles3d?.loader_threads !== undefined ) {
            this._b3d_collection.setDefaultLoaderThreads( tiles3d.loader_threads );
        }
        if ( profile.b3d?.lod_factor !== undefined ) {
            this._b3d_collection.setDefaultB3dLodFactor( profile.b3d.lod_factor );
        }

        if ( profile.terrain?.omega_limit !== undefined ) {
            this.setOmegaLimit( profile.terrain.omega_limit );
        }
        if ( profile.terrain?.dots_per_pixel !== undefined ) {
            this.setDotsPerPixel( profile.terrain.dots_per_pixel );
        }

        if ( profile.point_cloud?.points_per_pixel !== undefined ) {
            this._point_cloud_collection.setDefaultPointsPerPixel( profile.point_cloud.points_per_pixel );
        }

        if ( profile.scene_graph?.lod_factor !== undefined ) {
            this._scene.setDefaultLodFactor( profile.scene_graph.lod_factor );
        }
    }


    /**
     * プロファイルが決めた水面の既定の品質と、それを決めた順番 (水面の setQuality と比べて新しい方が効く)。
     * プロファイルで決めていなければ undefined。
     *
     * @internal
     */
    get __water_quality(): WaterQualityDefault | undefined { return this._water_quality; }


    /**
     */
     get starVisualizer() { return this._starVisualizer; }

     get showVolume() { return this._showVolume; }
     set showVolume( show: boolean ) { this._showVolume = show; }


     /**
     * 可視性を設定
     *
     * `target` に属するオブジェクトを表示するかどうかを指定する。
     *
     * 可視性は {@link Viewer.constructor} のオプションでも指定することができる。
     *
     * @param target      表示対象
     * @param visibility  表示するとき true, 表示しないとき false
     */
    setVisibility( target: Viewer.Category, visibility: boolean ): void
    {
        switch ( target ) {
        case Viewer.Category.GROUND:
            this._ground_visibility = visibility;
            break;
        case Viewer.Category.ENTITY:
            this._entity_visibility = visibility;
            break;
        case Viewer.Category.POINT_CLOUD:
            this._point_cloud_visibility = visibility;
            break;
        case Viewer.Category.B3D_SCENE:
            this._b3d_scene_visibility = visibility;
            break;
        case Viewer.Category.TILES_3D:
            this._tiles3d_scene_visibility = visibility;
            break;
        case Viewer.Category.VECTILE:
            this._vectile_visibility = visibility;
            break;
        case Viewer.Category.NODE:
            this._node_visibility = visibility;
            break;
        case Viewer.Category.GPU_LAYER:
            this._gpu_layer_visibility = visibility;
            break;
        case Viewer.Category.GAUSSIAN_SPLAT:
            this._gaussian_splat_visibility = visibility;
            break;
        default:
            throw new Error( "invalid target: " + target );
        }
    }


    /**
     * 可視性を取得
     *
     * target に属するオブジェクトを表示するかどうかを取得する。
     *
     * @param  target  表示対象
     * @return 表示するとき true, 表示しないとき false
     */
    getVisibility( target: Viewer.Category ): boolean
    {
        switch ( target ) {
        case Viewer.Category.GROUND:
            return this._ground_visibility;
        case Viewer.Category.ENTITY:
            return this._entity_visibility;
        case Viewer.Category.POINT_CLOUD:
            return this._point_cloud_visibility;
        case Viewer.Category.B3D_SCENE:
            return this._b3d_scene_visibility;
        case Viewer.Category.TILES_3D:
            return this._tiles3d_scene_visibility;
        case Viewer.Category.VECTILE:
            return this._vectile_visibility;
        case Viewer.Category.NODE:
            return this._node_visibility;
        case Viewer.Category.GPU_LAYER:
            return this._gpu_layer_visibility;
        case Viewer.Category.GAUSSIAN_SPLAT:
            return this._gaussian_splat_visibility;
        default:
            throw new Error( "invalid target: " + target );
        }
    }


    /**
     * レンダリングフレームの通し番号
     * @internal
     */
    get frame_number(): number { return this._frame_number; }


    /**
     * アンカーモード。
     * @internal
     */
    get anchor_alpha(): number { return this._anchor_alpha; }


    /**
     * アンカーモードを設定。
     * @experimental
     */
    setAnchorAlpha( anchor_alpha: number )
    {
        this._anchor_alpha = anchor_alpha;
    }


    /**
     * FlakeMeshのEdgeの可視性を取得
     *
     * @return  表示するとき true, 表示しないとき false
     * @experimental
     */
    getGroundEdgeVisibility(): boolean
    {
        return this._ground_edge_visibility;
    }


    /**
     * FlakeMeshのEdgeの可視性を設定
     *
     * 可視性は {@link Viewer.constructor} のオプションでも指定することができる。
     *
     * @param visibility  表示するとき true, 表示しないとき false
     * @experimental
     */
    setGroundEdgeVisibility( visibility: boolean )
    {
        this._ground_edge_visibility = visibility;
    }


    /**
     * 地面裏の可視性を取得
     *
     * @return  表示するとき true, 表示しないとき false
     * @experimental
     */
    getGroundBackSideVisibility(): boolean
    {
        return this._ground_back_side_visibility;
    }


    /**
     * 地面裏の可視性を設定
     *
     * 可視性は {@link Viewer.constructor} の オプションでも指定することができる。
     *
     * @param visibility  表示するとき true, 表示しないとき false
     * @experimental
     */
    setGroundBackSideVisibility( visibility: boolean )
    {
        this._ground_back_side_visibility = visibility;
    }


    /**
     * ベクトルタイルの管理オブジェクトを設定
     *
     * `StyleManager` インスタンス `manager` を設定し、そのベクトルタ
     * イルをレンダリングできるようにする。
     *
     * 以前に別の `StyleManager` インスタンスを設定していた場合は、そ
     * のベクトルタイルはレンダリングされなくなる。
     *
     * `manager` に `null` を指定したとき、ベクトルタイルはレンダリン
     * グされなくなる。
     *
     * 設定された値は {@link vectile_manager} により参照することができる。
     *
     * @see {@link vectile_manager},
     *      {@link Viewer.Category.VECTILE},
     *      {@link StyleManager.viewer}
     */
    setVectileManager( manager: StyleManager | null ): void
    {
        if ( manager === this._vectile_manager ) {
            // オブジェクトが変更されないときは何もしない
            return;
        }

        if ( manager && manager.viewer !== this ) {
            // manager は this のために生成されたインスタンスではない
            throw new Error( "The given StyleManager instance was not created for this Viewer instance" );
        }

        // 以前のオブジェクトは、処理を停止する
        this._vectile_manager?.__cancel( this._globe );

        // 新しいオブジェクトに切り替える
        this._vectile_manager = manager;
    }


    /**
     * 指定位置の標高を取得
     *
     * 現在メモリに存在する DEM データの中で最も正確度が高いデータから標高を計算する。
     * さらに正確度が高い DEM データがサーバーに存在すれば、それを非同期に読み込む。そのため時間を置いてこのメソッドを呼び出すと、さらに正確な値が取得できることがある。
     * @param  position  位置
     * @param  request  より確度が高いタイルを非同期に読み込むかを指定する (省略したら読み込まない)
     * @return           標高 (Meters)
     */
    getElevation( position: GeoPoint, request?: boolean ): number
    {
        // 正確度が最も高い DEM タイルの取得
        const globe = this._globe;

        if ( globe.status !== Globe.Status.READY ) {
            // まだ標高を取得することができない
            return 0;
        }

        return globe.getElevation( position, request );
    }


    /**
     * 指定位置の標高 (複数) を取得
     *
     * 現在メモリーにある最高精度の標高値を一括で取得する。
     * まだ DEM データが存在しない、または経度, 緯度が範囲外の場所は標高を 0 とする。
     *
     * このメソッドは DEM のリクエストは発生しない。また DEM のキャッシュには影響を与えない。
     *
     * 一般的に画面に表示されていない場所は標高の精度が低い。
     *
     * @param  num_points  入出力データ数
     * @param  src_array   入力配列 (経度, 緯度, ...)
     * @param  src_offset  入力データの先頭インデックス
     * @param  src_stride  入力データのストライド
     * @param  dst_array   出力配列 (標高, ...)
     * @param  dst_offset  出力データの先頭インデックス
     * @param  dst_stride  出力データのストライド
     * @return             dst_array
     *
     * @see {@link getElevation}
     */
    getElevations<T extends Float64Array|number[]>( num_points: number, src_array: Float64Array|number[], src_offset: number, src_stride: number, dst_array: T, dst_offset: number, dst_stride: number ): T
    {
        return this._globe.getElevations( num_points, src_array, src_offset, src_stride, dst_array, dst_offset, dst_stride );
    }


    /**
     * レイとの交点情報を取得 (CPU レイキャスト)
     *
     * 地表・B3D・3D Tiles のうち ray に最も近いものとの交点の情報を取得する。ただし交差が存在しない場合は
     *    undefined を返す。エンティティとシーングラフのノードは判定しない。
     *
     * 画面座標からの pick には {@link Viewer#pick} を使う (feature も GPU で特定する)。
     * b3dtile の feature_id は [lo, hi] で返す。
     *
     * @param ray    レイ (GOCS)
     * @param opts   オプション
     *
     * @return 交点情報または undefined
     */
    pickWithRay( ray: Ray, opts: Viewer.PickOption = {} ):  Viewer.PickResult | undefined
    {
        const limit      = (opts.limit      !== undefined) ? opts.limit      : Number.MAX_VALUE;

        let category;
        let distance = limit;
        let b3d_info: Viewer.B3dRayIntersection | undefined;

        const exclude = opts.exclude_category;
        const accept_b3d    = (exclude?.indexOf( Viewer.Category.B3D_SCENE ) ?? -1) === -1;
        const accept_tiles3d = (exclude?.indexOf( Viewer.Category.TILES_3D ) ?? -1) === -1;

        if ( accept_b3d || accept_tiles3d ) {
            // b3dtile / 3D Tiles (除外されたカテゴリのシーンは判定しない)
            b3d_info = this._b3d_collection.getRayIntersection( ray, distance,
                ( scene: B3dSceneBase ) => (
                    scene.pick_category === Viewer.Category.TILES_3D ? accept_tiles3d : accept_b3d
                ) ) as Viewer.B3dRayIntersection | undefined;

            if ( b3d_info ) {
                category = b3d_info.b3d_scene.pick_category;
                distance = b3d_info.distance;
            }
        }


        // 地表
        // ignore this._ground_visibility at this version.
        // if ( this._ground_visibility && (this._globe.status === Globe.Status.READY) ) {
        if ( (opts.exclude_category?.indexOf( Viewer.Category.GROUND ) ?? -1) === -1 ) {
            if ( this._globe.status === Globe.Status.READY ) {
                const globe_dist = this._globe.findRayDistance( ray, distance, opts.both_sides );
                if ( globe_dist !== distance  ) {
                    // 地表と交差した
                    category = Viewer.Category.GROUND;
                    distance = globe_dist;
                }
            }
        }


        // 交差の有無を確認
        if ( category === undefined ) {
            // 交差なし
            return undefined;
        }

        // 位置 P = Q + distance V
        const p = GeoMath.createVector3();
        const q = ray.position;
        const v = ray.direction;

        for ( let i = 0; i < 3; ++i ) {
            p[i] = q[i] + distance * v[i];
        }

        // 結果を返す
        const ex_info: Viewer.PickResultBase = {
            category,
            distance,
            position: p
        };

        if ( b3d_info ) {
            if ( category === Viewer.Category.TILES_3D ) {
                ex_info.tiles3d_scene   = b3d_info.b3d_scene as Tiles3DScene;
                ex_info.tile_feature_id = b3d_info.tile_feature_id;
                ex_info.tile_content    = b3d_info.tile_content;
            }
            else if ( category === Viewer.Category.B3D_SCENE ) {
                ex_info.b3d_scene  = b3d_info.b3d_scene as B3dScene;
                ex_info.feature_id = b3d_info.feature_id;
            }
        }

        return ex_info as Viewer.PickResult;
    }


    /**
     * _postProcessesに実行する処理を追加
     *
     * @param process  描画の直後に毎フレーム呼ぶ処理
     * @param cancel   {@link destroy} または {@link rendering_lost} で `process` がもう呼ばれなくなったときに 1 回呼ぶ
     *
     * @internal
     */
    addPostProcess( process: Viewer.PostProcess, cancel?: () => void )
    {
        this._postProcesses.push( { process, cancel } );
    }


    /**
     * 登録中のポストプロセスをすべて外し、それぞれの cancel を呼ぶ
     */
    private _cancelPostProcesses(): void
    {
        const entries = this._postProcesses;
        this._postProcesses = [];
        for ( const entry of entries ) {
            entry.cancel?.();
        }
    }


    /**
     * Canvas画面のキャプチャ
     *
     * @param  {object}  options  オプション
     * @return {blob}             キャプチャ画像Blob。{@link rendering_lost} の後は reject する
     */
    async capture( options: Capture.Option ): Promise<Blob>
    {
        const capture = new Capture( this, options );
        return await capture.shoot();
    }


    /**
     * 画像プロバイダを設定
     *
     * `clear_cache` を指定することで、切り替え時に画像キャッシュをクリアするかを指定することができます。
     * 切り替え時に画像キャッシュをクリアすると瞬間的に画面全体が無地になります。
     * キャッシュをクリアしない場合は、画像を入手するまでは切り替え前の画像が表示されます。
     *
     * @param provider          画像プロバイダ
     * @param clear_cache       切り替え時にキャッシュをクリアするか
     */
    async setImageProvider( provider: ImageProvider, clear_cache: boolean = true ): Promise<void>
    {
        if ( this._image_provider === provider ) {
            return;
        }

        ++this._pending_image_provider_changes;
        try {
            await provider.init();

            this._image_provider = provider;
            if ( clear_cache ) {
                this._tile_texture_cache.dispose();
            }
            await this.tile_texture_cache.setProvider( provider );
            this.layers.dirtyDrawingLayers();
        }
        finally {
            --this._pending_image_provider_changes;
        }
    }


    /**
     * 北極・南極情報を設定
     *
     * @param pole_option       極地オプション
     */
    setPole( pole_option?: Viewer.PoleOption ): void
    {
        const prev_pole_info = this._pole_info;
        this._pole_info = new Viewer.PoleInfo( pole_option );

        if ( !prev_pole_info.imageEquals( this._pole_info ) ) {
            this.tile_texture_cache.setPole( this._pole_info );
        }

        if ( !prev_pole_info.demEquals( this._pole_info ) ) {
            this.dem_layers.setPole( this._pole_info );
        }
    }


    /**
     * 地表の不透明度を取得
     * @internal
     */
    getGroundOpacity(): number | Viewer.GroundOpacityByDistance
    {
        return this._ground_opacity;
    }


    /**
     * 地表の不透明度を設定
     *
     * `opacity` に `number` を指定したとき地表全体の不透明度を変化させる
     *
     * `opacity` に `GroundOpacityByDistance` に指定したとき、
     * - 視点と地表の距離 < near_distance のとき near_opacity
     * - far_distance < 視点と地表の距離 のとき far_opacity
     * となるように地表の不透明度を変化させる
     *
     * opacityが 1 より小さい時、または`GroundOpacityByDistance`の時に
     * 地表のレンダリング順が変更されて、半透明として描画される
     * 一部制約が発生する
     * - 描画処理の負荷が高い
     * - Atmosphere 使用時は非対応 (星が表示されない、大気表示が乱れる可能性がある)
     * - 視点を離したときにb3dや点群にCLAMPしたプリミティブの描画の影響が出ることがある
     * - 半透明のPolygonEntityの描画がB3D・点群の描画に影響することがある
     *
     * @param opacity 地表の不透明度
     *
     * @see {@link Viewer.GroundOpacityByDistance}, {@link Viewer.constructor}
     */
    setGroundOpacity( opacity: number | Viewer.GroundOpacityByDistance ): void
    {
        this._ground_opacity = ( typeof opacity === "number" ) ? GeoMath.clamp( opacity, 0.0, 1.0 ) : opacity;
    }


    /**
     * 背景色を取得
     *
     * @return 背景色 (RGB)
     */
    getBackgroundColor(): Vector3
    {
        return this._background_color;
    }


    /**
     * 背景色を設定
     *
     * @param color 背景色 (RGB)
     */
    setBackgroundColor( color: Vector3 ): void
    {
        Color.copyOpaqueColor( color, this._background_color );
    }


    /**
     * 次のフレーム更新を要求する。
     */
    private _requestNextFrame()
    {
        if ( this._is_destroyed ) {
            // rendering_lost リスナーが _notifyRenderingLost() の中から destroy() を呼んでも、破棄後にフレームを予約しない
            return;
        }
        this._frame_req_id = Util.maprayRequestAnimationFrame( () => this._updateFrame() );
    }


    /**
     * このフレームで HDR ポストプロセスパイプラインを張るかどうかと、その品質。
     * 判定は {@link HDRPipelineDecision.decideHDRPipeline}。結果は使い回しの
     * バッファに書くので、次の呼び出しまでに読むこと。
     */
    private _decideHDRPipeline(): HDRPipelineDecision.Decision
    {
        const decision = HDRPipelineDecision.decideHDRPipeline(
            this._render_effects, this._atmosphere, this._glenv.supports_hdr_render_target,
            this._hdr_decision );
        if ( decision.unsupported ) {
            this._logHDRUnsupported();
        }
        return decision;
    }


    /**
     * RGBA16F が使えず、HDR を止めて LDR で描くことをログに出す (毎フレーム呼ばれるので、2 回目からは出さない)。
     */
    private _logHDRUnsupported(): void
    {
        if ( !markOnce( this, "HDR rendering" ) ) return;
        this.log( new MaprayError( LogCode.MISSING_CAPABILITY,
            Device.NO_HDR_RENDER_TARGET_CAUSE + ". " +
            "The HDR post-process pipeline and the atmosphere are disabled; the scene is rendered directly in LDR.",
            { feature: "HDR rendering" } ) );
    }


    /**
     * エンティティのマテリアルがパイプラインのディスクリプタを持たず (GLSL だけで書かれていて)、描かないことをログに出す
     *
     * どちらのバックエンドでも描かない。ログはマテリアルのクラスごとに 1 回だけ出す。
     *
     * @param material - 描かれなかったプリミティブのマテリアル
     *
     * @internal
     */
    logGlslMaterialNotDrawn( material: Material ): void
    {
        const material_class = material.constructor;
        if ( !markOnce( this, material_class ) ) return;

        this.log( new MaprayError( LogCode.UNSUPPORTED_FEATURE,
            "the material " + material_class.name + " is written only in GLSL and has no pipeline descriptor, " +
            "which neither the WebGL2 nor the WebGPU backend can draw; the primitives that use it are not drawn.",
            { level: LogLevel.ERROR, feature: "GLSL material" } ) );
    }


    /**
     * 描画できなくなっていれば true を返す。GPU が応答しているかは 30 フレームごとに調べる。
     */
    private _checkRenderingLost(): boolean
    {
        if ( this._rendering_lost ) {
            return true;
        }

        // 重いことがあるので毎フレームは呼ばない
        if ( this._glenv.has_device && ++this._frames_since_gpu_check >= GPU_CHECK_INTERVAL ) {
            this._frames_since_gpu_check = 0;
            const detail = this._glenv.device.detectUnresponsive();
            if ( detail !== null ) {
                this._notifyRenderingLost( Viewer.RenderingLostReason.GPU_UNRESPONSIVE, detail );
            }
        }

        return this._rendering_lost;
    }


    /**
     * 描画不能を 1 回だけ通知する。
     */
    private _notifyRenderingLost( reason: Viewer.RenderingLostReason, detail: string ): void
    {
        if ( this._rendering_lost ) {
            return;
        }
        this._rendering_lost = true;
        this._rendering_lost_info = { reason, detail };

        this._cancelPostProcesses();

        // リスナーの中で自分や他を remove しても残りを飛ばさないように、写しを回す
        for ( const listener of [ ...this._rendering_lost_listeners ] ) {
            this._callRenderingLostListener( listener, this._rendering_lost_info );
        }
    }


    /**
     * 登録中なら 1 回だけ呼ぶ。例外はフレームループやイベントハンドラの外へ出さず、後のリスナーへの通知も止めない。
     */
    private _callRenderingLostListener( listener: ( info: Viewer.RenderingLostInfo ) => void, info: Viewer.RenderingLostInfo ): void
    {
        if ( !this._rendering_lost_listeners.delete( listener ) ) {
            return;
        }
        try {
            listener( info );
        }
        catch ( error ) {
            console.error( error );
        }
    }


    /**
     * フレーム更新のときに呼び出される。
     * @see {@link RenderStage}
     */
    private _updateFrame()
    {
        if ( this._is_destroyed ) {
            // destroy() は保留中のフレーム要求を取り消すので通常は到達しない。念のため破棄済みなら何もせず抜ける
            return;
        }

        if ( this._checkRenderingLost() ) {
            // Viewer からは GL を呼ばず、アプリの onUpdateFrame だけ回し続ける
            const delta_time = this._updateTime();
            this._requestNextFrame();
            this._render_callback.onUpdateFrameInner( delta_time );
            return;
        }

        ++this._frame_number;

        // 描画が例外で終わっても、そのフレームで出たログをすぐ届けるために finally で endFrame を呼ぶ
        this._logger.beginFrame();
        try {
            this._drawFrame();
        }
        finally {
            this._logger.endFrame();
        }
    }


    private _drawFrame(): void
    {
        const monitor = this._perf_monitor;
        monitor.beginFrame();

        var delta_time = this._updateTime();
        this._requestNextFrame();

        this._updateCanvasSize();

        this._scene.updateGlobalClock( delta_time );

        this._render_callback.onUpdateFrameInner( delta_time );

        // 喪失の通知は後で届くため、コールバック中の消失はここで検知する。
        if ( this._glenv.device.lost ) {
            monitor.endFrame();
            return;
        }

        // アプリケーションの onUpdateFrame やフレーム間の処理で WebGL API が直接呼び出されても不整合が起きないよう、描画開始前にステートキャッシュを無効化する
        this._glenv.invalidateStateCache();
        this._glenv.device.beginFrame();

        if ( this._debug_stats ) {
            this._debug_stats.clearStats();
        }

        this._water_resource?.updateCurrentTime();

        // LUT をフレーム冒頭で1回だけ更新（FBO 競合回避 + 重複計算排除）。
        // AP LUT は Hillaire 2020 に基づく視錐スライス方式で生成されるため、
        // カメラ fov / aspect も渡す必要がある。
        monitor.beginCpu( "atmosphere_update" );
        if ( this._atmosphere ) {
            const atmosphere = this._atmosphere;
            const canvas = this._canvas_element;
            const fov_diag_radians = this._camera.fov * GeoMath.DEGREE;
            const aspect = canvas.height / Math.max( canvas.width, 1 );
            atmosphere.updateLUTWithMatrix( this._camera.view_to_gocs, fov_diag_radians, aspect );
            // Atmosphere LUT 連動の PBR IBL cubemap (mapray_generated) を
            // 登録済みなら焼き直す。未初期化なら no-op。
            this._scene.tickAtmosphereDrivenEnvironmentMaps( atmosphere );
        }
        monitor.endCpu( "atmosphere_update" );

        // HDR パイプラインを張らないフレームは canvas 直描画 (LDR) になり、各マテリアルが
        // u_ldr_output で sRGB に再エンコードする。張る条件は _decideHDRPipeline() 参照。
        // _extra_render も AtmosphereLighting.isLDROutput を見るので、必ずその前に決める。
        // 後に置くと、切替フレームで追加パスと本シーンのエンコードが食い違う。
        // パイプラインは必要になった最初のフレームで生成し、不要なままならシェーダーを
        // コンパイルしない。
        const hdr_decision = this._decideHDRPipeline();
        if ( hdr_decision.enabled ) {
            // 後処理の品質を設定していなければ、大気の品質に合わせる
            const quality = this._render_effects.post_process_quality ?? hdr_decision.quality;
            if ( !this._post_process_pipeline ) {
                const canvas = this._canvas_element;
                this._post_process_pipeline = new PostProcessPipeline(
                    this._glenv, canvas.width, canvas.height,
                    { perf_monitor: monitor, quality_preset: quality,
                      log: error => this.log( error ) } );
            }
            // 品質は FBO の構成 (MSAA) を決めるので、以後の HDR FBO への接触 (_extra_render を含む) より先に渡す。
            this._post_process_pipeline.setQualityPreset( quality );
            this._post_process_pipeline.setEnabled( true );
            // 露出はシーンではなく tonemap で掛ける。大気由来の係数はここで渡す。
            this._post_process_pipeline.setSceneExposure(
                AtmosphereExposure.resolveSceneExposure( this._atmosphere ) );
            // 各設定は RenderEffects が持ち、毎フレーム同期する。パイプラインが
            // 遅延生成でも設定のタイミングを問わず反映される。
            this._render_effects.__syncToPipeline( this._post_process_pipeline );
        }
        else if ( this._post_process_pipeline ) {
            this._post_process_pipeline.setEnabled( false );
        }

        const stage = new RenderStage.SceneRenderStage( this );

        // CSM 影は主パスより先に、今フレームのカメラ・光・キャスタの姿勢で焼く (動くキャスタの影を遅らせない)。
        // 追加レンダラーは 3D Tiles の描画一覧を自分のカメラで作り直すので、その前に焼く。
        if ( this._light_shadow && this._light_shadow.enabled ) {
            this._bakeShadowMaps( stage );
        }

        monitor.beginCpu( "extra_render" );
        this._extra_render();
        monitor.endCpu( "extra_render" );

        if ( this._post_process_pipeline?.enabled ) {
            monitor.beginCpu( "hdr_begin" );
            this._post_process_pipeline.beginScene();
            monitor.endCpu( "hdr_begin" );
        }

        monitor.beginCpu( "scene_render" );
        // performance 計測中は RenderStage 側で scene 内訳を計測する。
        // `EXT_disjoint_timer_query_webgl2` はネストできないため、外側の scene GPU timer は使わない。
        stage.render();
        this._flake_list = stage.flake_list;
        monitor.endCpu( "scene_render" );

        // 0×0 のキャンバス (display:none のコンテナなど) へ出すと、WebGPU は空のテクスチャの検証エラーを出す
        if ( this._post_process_pipeline?.enabled && stage.width > 0 && stage.height > 0 ) {
            // 十分遠方に置いた太陽を投影する。画面外でも UV を渡せば光条は画面端まで伸びる。
            // 太陽を隠している間は光条も出さない (隠した太陽から光が伸びて見える)。
            if ( this._post_process_pipeline.sun_shafts_enabled && !AtmosphereLighting.isSunShown( this ) ) {
                this._post_process_pipeline.setSunScreenPosition( 0.5, 0.5, false );
            }
            else if ( this._post_process_pipeline.sun_shafts_enabled ) {
                const sun_dir = this._sun.sun_direction;
                const view_to_gocs = this._camera.view_to_gocs;
                const VERY_FAR = 1.0e9;
                const sun_x = view_to_gocs[12] + sun_dir[0] * VERY_FAR;
                const sun_y = view_to_gocs[13] + sun_dir[1] * VERY_FAR;
                const sun_z = view_to_gocs[14] + sun_dir[2] * VERY_FAR;
                const m = stage.gocs_to_clip;
                const cx = m[ 0]*sun_x + m[ 4]*sun_y + m[ 8]*sun_z + m[12];
                const cy = m[ 1]*sun_x + m[ 5]*sun_y + m[ 9]*sun_z + m[13];
                const cw = m[ 3]*sun_x + m[ 7]*sun_y + m[11]*sun_z + m[15];
                if ( cw > 0.0 ) {
                    const ndc_x = cx / cw;
                    const ndc_y = cy / cw;
                    const u = ( ndc_x + 1.0 ) * 0.5;
                    const v = ( ndc_y + 1.0 ) * 0.5;
                    this._post_process_pipeline.setSunScreenPosition( u, v, true );
                }
                else {
                    // 太陽がカメラ背面 → shafts 無効。
                    this._post_process_pipeline.setSunScreenPosition( 0.5, 0.5, false );
                }
            }
            monitor.beginCpu( "postprocess" );
            this._post_process_pipeline.endScene(
                stage.has_deferred_entity_draws ? ( target ) => stage.flushEntityDraws( target ) : undefined );
            monitor.endCpu( "postprocess" );
        }

        // addPostProcess のコールバック (Capture) はキャンバスを読むので、その前にリゾルブする。
        // 描画が例外で抜けたフレームはリゾルブしない (開いたままのパスと未送信の uniform で、元の例外を上書きしないため)
        monitor.gpu.begin( "canvas.resolve" );
        this._glenv.device.resolveCanvas();
        monitor.gpu.end( "canvas.resolve" );

        monitor.beginCpu( "legacy_postprocess" );
        this._postProcess();
        monitor.endCpu( "legacy_postprocess" );

        this._updateLoadStatus();

        // 描画で決まった表示中のタイルを見るので、描画の後に集める
        this._attribution_controller.updateDataAttributions();

        monitor.endFrame();
        this._finishDebugStats();
    }


    /**
     * B3D・3D Tiles・地形の影キャスタを集める体積 (視点空間の平面 6 枚) を求める。
     *
     * 視体積の遠面を影の最大距離に置き換え、全体を光源の方向へ
     * 「建物の最大の高さ / tan(光の高度)」だけ押し出した凸体積の外接 (側面は省く)。
     * 画面の外にあって画面内へ影を落とす建物をこの体積で拾う。
     */
    private _computeShadowCasterVolume( stage: RenderStage ): Vector4[]
    {
        const light_dir = this._resolveShadowLightDir();   // GOCS、光源 → 物体
        const m = this._camera.view_to_gocs;

        // 光源へ向かう単位ベクトル (視点空間)。view_to_gocs の回転部の転置が gocs_to_view の回転
        const s = this._shadow_caster_dir_tmp;
        s[0] = -( m[0] * light_dir[0] + m[1] * light_dir[1] + m[2]  * light_dir[2] );
        s[1] = -( m[4] * light_dir[0] + m[5] * light_dir[1] + m[6]  * light_dir[2] );
        s[2] = -( m[8] * light_dir[0] + m[9] * light_dir[1] + m[10] * light_dir[2] );

        // 光の高度 (視点位置の局所鉛直に対する)
        const ex = m[12], ey = m[13], ez = m[14];
        const sin_elev = -( ex * light_dir[0] + ey * light_dir[1] + ez * light_dir[2] ) / Math.sqrt( ex * ex + ey * ey + ez * ez );

        // 保存値をそのまま渡すと、NaN で遠面の判定が通らずシーン全体を毎フレーム走査し、
        // +Infinity では描画が使う距離と集める範囲が食い違う。描画と同じ実効距離を使う
        const max_distance = this._light_shadow!.resolveShadowFar( this._camera.far );
        return ShadowCasterCulling.expandCasterVolume( stage.getVolumePlanes(), max_distance,
                                                       s, sin_elev, Viewer.SHADOW_CASTER_MAX_HEIGHT, this._shadow_caster_planes );
    }


    /**
     * B3D・3D Tiles・地形の影キャスタの集め方を切り替える (費用の比較用)。
     * true: 光の方向へ広げた視体積の走査で集める (画面外の建物や地形の影が落ちる)。
     * false: 主描画でカメラに見えたものだけ。
     * @internal
     */
    setShadowCasterTraversal( enabled: boolean ): void
    {
        if ( this._shadow_caster_traversal === enabled ) return;
        this._shadow_caster_traversal = enabled;
        if ( !enabled ) {
            this._b3d_collection.resetShadowCasters();
        }
    }


    /** @internal */
    get shadow_caster_traversal(): boolean { return this._shadow_caster_traversal; }


    private readonly _shadow_distance_range: Float64Array = new Float64Array( 2 );
    private readonly _shadow_eye_tmp: Vector3 = GeoMath.createVector3();
    private readonly _shadow_box_tmp: Float64Array = new Float64Array( 6 );

    /**
     * 前フレームの主描画で見えていたもの (地形フレーク、B3D、3D Tiles、木の Renderable) と今の ModelEntity の視点からの距離の範囲から、
     * 影のカスケードの奥行きの範囲を LightShadow に渡す。
     * 奥行き (視線方向) は距離 × cos(視野の対角の半角) 以上なので、近距離はそれで手前に見積もる。
     * 木の Renderable は今フレームの収集がこの範囲のカスケードを使うので、前フレームの収集の境界球で加える。境界球の無いノードは加えない。
     *
     * @param stage  今フレームの主パスのステージ (ModelEntity のプリミティブを取る)
     */
    private _updateShadowSceneDepthRange( stage: RenderStage ): void
    {
        const ls = this._light_shadow!;
        const m = this._camera.view_to_gocs;
        const eye = this._shadow_eye_tmp;
        eye[0] = m[12]; eye[1] = m[13]; eye[2] = m[14];

        const range = this._shadow_distance_range;
        range[0] = Number.POSITIVE_INFINITY;
        range[1] = Number.NEGATIVE_INFINITY;

        if ( this._ground_visibility ) {
            const box = this._shadow_box_tmp;
            for ( const rflake of this._flake_list ) {
                rflake.flake.getGocsBoundsCenterExtent( box, 0 );
                LightShadow.accumulateBoxDistance( eye, box[0], box[1], box[2], box[3], box[4], box[5], range );
            }
        }
        this._b3d_collection.accumulateViewDistanceRange( eye, range );

        if ( this._entity_visibility ) {
            const scene = this._scene;
            for ( let i = 0, n = scene.num_entities; i < n; ++i ) {
                const entity = scene.getEntity( i );
                if ( !( entity instanceof ModelEntity ) || !entity.visibility ) continue;
                const producer = entity.getPrimitiveProducer();
                if ( !producer ) continue;
                for ( const prim of producer.getPrimitives( stage ) ) {
                    if ( prim.bbox ) accumulateTransformedBoxDistance( eye, prim.transform, prim.bbox[0], prim.bbox[1], range );
                }
            }
        }
        if ( this._node_visibility ) {
            for ( const renderable of this._scene.node_renderables ) {
                if ( renderable.cast_shadows === false ) continue;
                const bounds = renderable.node.bounds;
                if ( !bounds ) continue;
                const c = bounds.center, r = bounds.radius;
                LightShadow.accumulateBoxDistance( eye, c[0], c[1], c[2], r, r, r, range );
            }
        }

        const cos_half_fov = Math.cos( this._camera.fov * GeoMath.DEGREE / 2 );
        ls.setSceneDepthRange( range[0] * cos_half_fov, range[1] );
    }


    /**
     * CSM のシャドウマップを焼く。入力が前回焼いたときから変わっていなければ焼かない。
     *
     * 木の Renderable は今フレームの分を収集してから焼く。地形と B3D / 3D Tiles のキャスタは、既定では光の方向へ広げた視体積で
     * 今フレームの分を集める。{@link shadow_caster_traversal} が false のときは前フレームの主パスの一覧を使うので、
     * タイルの読み込み・LOD の切り替えの境目で影が 1 フレーム遅れる。
     *
     * @param stage  今フレームの主パスのステージ (描画前)
     */
    private _bakeShadowMaps( stage: RenderStage ): void
    {
        // 描画先の幅か高さが 0 のフレームは視体積の平面が無く、キャスタを集められない。前回のシャドウマップを残す
        if ( stage.width === 0 || stage.height === 0 ) return;

        const monitor = this._perf_monitor;
        monitor.beginCpu( "shadow_casters" );

        // 前フレームの一覧なので、その後に極域の帯の作り直しで破棄された断片を含みうる。破棄した断片は親を外す (根は親を持たない)
        const flakes = this._flake_list;
        let kept = 0;
        for ( const rflake of flakes ) {
            const { flake } = rflake;
            if ( flake.parent !== null || flake.z === 0 ) {
                flakes[kept++] = rflake;
            }
        }
        flakes.length = kept;

        if ( this._shadow_caster_traversal ) {
            const volume = this._computeShadowCasterVolume( stage );
            this._b3d_collection.collectShadowCasters( stage, volume );
            this._shadow_flake_list = this._ground_visibility ? new FlakeCollector( stage, volume ).traverse() : [];
        }
        else {
            this._shadow_flake_list = flakes;
        }

        // 木の Renderable の収集が、今フレームの範囲のカスケードで影の bit を決めるように先に範囲を決める
        this._updateShadowSceneDepthRange( stage );

        if ( this._node_visibility ) {
            this._scene.updateNodeFrame( stage );
        }

        // 焼く光源 (太陽 / 月 / 無し)。無しのフレームは焼かず、受光側も地図を参照しない
        // (LightShadow.active が偽)。前回の地図はそのまま残り、光源が戻って入力が同じなら焼き直さない。
        const light = this._resolveShadowLight();
        this._light_shadow!.setLight( light );

        // 静的シーン最適化: シャドウマップの入力 (カメラ / ライト方向 / 設定 /
        // キャスタ集合) が前回ベイクから変わっていなければ焼き直しをスキップする。
        // スキップ時はテクスチャと行列 (gocs_to_shadow_matrices 等) が前回の
        // 内容のまま維持され、受光側は同一の結果をサンプルする。
        if ( light !== LightShadow.Light.NONE && this._checkShadowBakeRequired( stage ) ) {
            monitor.gpu.begin( "shadow.casters" );
            stage.num_unready_draws = 0;
            const shadow_caster_draws = this._updateLightShadow() ? this._renderShadowCasters( stage ) : 0;
            // 確かめている途中で描かなかったキャスタは、次のフレームで描き直して入れる
            if ( stage.num_unready_draws > 0 ) this._shadow_dirty_state.invalidate();
            monitor.gpu.end( "shadow.casters" );
            if ( this._debug_stats ) {
                const stats = this._debug_stats as WritableDebugStats;
                stats.num_shadow_caster_draws  = shadow_caster_draws;
                stats.num_shadow_casters_culled = this._shadow_pass_counters.culled;
                const by_cascade = stats.num_shadow_caster_draws_by_cascade;
                for ( let ci = 0; ci < by_cascade.length; ++ci ) {
                    by_cascade[ci] = this._shadow_cascade_draws[ci] ?? 0;
                }
            }
        }
        // スキップしたフレームでは dirty 判定コストのみが計上される
        monitor.endCpu( "shadow_casters" );
    }


    /**
     * 読み込み状況を集計
     */
    private _updateLoadStatus() {
        const load_status = this._load_status;

        load_status.dem_loading = this._globe.getNumRequested();
        load_status.img_loading = this._tile_texture_cache.getNumRequested() + this._layers.getNumRequested();

        load_status.b3d_loading = 0;
        load_status.tiles3d_loading = 0;
        const it = this._b3d_collection.getIterator();
        while ( it.value ) {
            const num_requested = Math.max( 0, it.value.getNumRequested() );
            if ( it.value instanceof B3dScene ) {
                load_status.b3d_loading += num_requested;
            }
            else {
                load_status.tiles3d_loading += num_requested;
            }
            it.next();
        }

        load_status.pc_loading = 0;
        for ( let i = 0; i < this._point_cloud_collection.length; ++i ) {
            load_status.pc_loading += Math.max( 0, this._point_cloud_collection.get( i ).provider.getNumberOfRequests() );
        }

        // Aggregate per-entity tile caches (e.g. RastermapTilesPolygonEntity heightmap/colormap).
        // Duck-typed to avoid circular imports between Viewer and entity modules.
        //
        // 読み込みだけでなく、届いたデータから何かを作っている最中も数える。水面の
        // 汀線マップは DEM が細かくなるたびに作り直し、その処理をフレームに分割する
        // ので、通信が終わった時点ではまだ絵が変わり続けている。
        let entity_loading = 0;
        let entity_baking = 0;
        const num_entities = this._scene.num_entities;
        const seen_visualizers = new Set<unknown>();
        for ( let i = 0; i < num_entities; ++i ) {
            const e = this._scene.getEntity( i ) as unknown as {
                getPendingTileRequests?: () => number;
                getVisualizer?: () => { getPendingBakes?: () => number };
            };
            if ( typeof e.getPendingTileRequests === "function" ) {
                entity_loading += Math.max( 0, e.getPendingTileRequests() );
            }
            // Visualizer は複数のエンティティで共有されるので 1 回だけ数える。
            const vis = typeof e.getVisualizer === "function" ? e.getVisualizer() : undefined;
            if ( vis && !seen_visualizers.has( vis ) ) {
                seen_visualizers.add( vis );
                if ( typeof vis.getPendingBakes === "function" ) {
                    entity_baking += Math.max( 0, vis.getPendingBakes() );
                }
            }
        }
        load_status.entity_loading = entity_loading;
        load_status.entity_baking  = entity_baking;

        // ベクトルタイル (StyleManager は Viewer あたり最大 1 個)
        load_status.vectile_loading = Math.max( 0, this._vectile_manager?.__getNumTilesRequested() ?? 0 );

        load_status.splat_loading = this._gaussian_splat_collection.getNumLoading();

        load_status.total_loading = (
            load_status.dem_loading +
            load_status.img_loading +
            load_status.b3d_loading +
            load_status.tiles3d_loading +
            load_status.pc_loading +
            load_status.entity_loading +
            load_status.entity_baking +
            load_status.vectile_loading +
            load_status.splat_loading
        );
    }

    /**
     * 現在のビューにおいて指定されたスクリーン位置の情報を取得します
     *
     * @param screen_position スクリーン位置（キャンバス左上を原点とした CSS ピクセルの座標 (Pixels)）。`x` と `y` は有限の数値であること。
     *                        {@link pixel_ratio} を掛けたキャンバスピクセルではない
     * @param pickOption ピックオプション
     * @return ピック結果。{@link rendering_lost} の後、または `x` か `y` が有限の数値でないときは undefined
     */
    pick( screen_position: Vector2, pickOption: Viewer.PickOption = {} ): Viewer.PickResult | undefined
    {
        if ( this._rendering_lost ) {
            return undefined;
        }

        // 座標が有限でないとピック用のカメラの行列と LOD が NaN になり、地表タイルの検索が終わらなくなる。
        if ( !Number.isFinite( screen_position[0] ) || !Number.isFinite( screen_position[1] ) ) {
            this.log( new MaprayError( LogCode.INVALID_VALUE,
                `pick screen_position must be [x, y] with finite numbers; nothing is picked`,
                { feature: "Viewer.pick()" } ) );
            return undefined;
        }

        // アプリケーションから直接呼び出されるため、直前までに WebGL API が直接操作されていても不整合が起きないようステートキャッシュを無効化する
        this._glenv.invalidateStateCache();
        // リスナーがエンティティやカメラを変えても描画と地物の詳細の取得が同じ状態で行われるよう、結果の確定後に届ける
        return this._logger.runBuffered( () => this._pickByRender( screen_position, pickOption ) );
    }


    private _pickByRender( screen_position: Vector2, pickOption: Viewer.PickOption ): Viewer.PickResult | undefined
    {
        const stage = new RenderStage.PickRenderStage( this, screen_position, pickOption );
        stage.render();
        const pick_result = stage.pick_result;

        if ( pick_result &&
             ( pick_result.category === Viewer.Category.B3D_SCENE ||
               pick_result.category === Viewer.Category.TILES_3D ) ) {
            // シーン未設定は予約 rid のフォールバック (RID 16bit 溢れ / feature 属性なし) で、レイで feature を取る。
            const need_cpu_detail = pick_result.b3d_scene === undefined
                && pick_result.tiles3d_scene === undefined
                && ( pickOption.get_b3d_detail === undefined || pickOption.get_b3d_detail === true );
            if ( need_cpu_detail ) {
                const ray = this._camera.getRay( screen_position );
                const b3d_info = this.pickWithRay( ray, pickOption );
                // b3dtile は feature_id ([lo, hi])、3D Tiles は tile_feature_id (単一 number) を
                // 返す (排他)。0 は有効な id なので真偽値判定にしない。
                if ( b3d_info && b3d_info.category === Viewer.Category.B3D_SCENE &&
                     b3d_info.b3d_scene && b3d_info.feature_id != null ) {
                    const b3d_result = pick_result as Viewer.B3dScenePickResult;
                    b3d_result.category   = Viewer.Category.B3D_SCENE;
                    b3d_result.b3d_scene  = b3d_info.b3d_scene;
                    b3d_result.feature_id = b3d_info.feature_id;
                }
                else if ( b3d_info && b3d_info.category === Viewer.Category.TILES_3D &&
                          b3d_info.tiles3d_scene && b3d_info.tile_feature_id != null ) {
                    const tiles3d_result = pick_result as Viewer.Tiles3DPickResult;
                    tiles3d_result.category        = Viewer.Category.TILES_3D;
                    tiles3d_result.tiles3d_scene   = b3d_info.tiles3d_scene;
                    tiles3d_result.tile_feature_id = b3d_info.tile_feature_id;
                    tiles3d_result.tile_content    = b3d_info.tile_content;
                }
            }
        }

        return pick_result;
    }


    /** @internal */
    get wireframe_inner_grid_visibility() { return WireframeMaterial.inner_grid_visibility; }

    /** @internal */
    set wireframe_inner_grid_visibility( visibility: boolean ) {
        WireframeMaterial.inner_grid_visibility = visibility;
    }


    /**
     * 指定した緯度経度に該当する、表示中のFlake座標を返す
     * @param point 緯度経度
     * @return 画面上にあるflakeのタイル座標 画面外または存在しない場合はnull
     * @experimental
     * @internal
     */
    getFlakeAreaAt( point: GeoPoint ): Area | null
    {
        const flake = this._getFlakeAt( point );
        return flake ? { z: flake.z, x: flake.x, y: flake.y } : null;
    }


    /**
     * 指定した緯度経度に該当する、表示中のFlakeを返す
     * @param point 緯度経度
     * @experimental
     * @internal
     */
    private _getFlakeAt( point: GeoPoint ): Globe.Flake | null
    {
        if ( this._flake_list.length === 0 ) return null;

        const tile_pos = this._globe.getTilePos( point );

        for ( const { flake } of this._flake_list ) {
            const size = Math.pow( 2, flake.z );
            const x = Math.floor( tile_pos[0] * size );
            const y = Math.floor( tile_pos[1] * size );
            if ( flake.x === x && flake.y === y ) {
                return flake;
            }
        }
        return null;
    }


    /**
     * ω limitの設定
     * @param val  0 から 6 の値が設定できる
     */
    setOmegaLimit( val: number )
    {
        this._ω_limit = Math.max( 0, Math.min( 6, Math.max( 0, Math.floor( val ) ) ) );
    }


    /**
     * ω limitの取得
     */
    getOmegaLimit(): number
    {
        return this._ω_limit;
    }


    /**
     * 画面1ピクセルあたりの平均頂点数を設定
     *
     * 0.1 〜 4.0 の範囲
     */
    setDotsPerPixel( val: number )
    {
        this._dots_per_pixel = Math.min( Math.max( val, 0.1 ), 4.0 );
    }


    /**
     * 画面1ピクセルあたりの平均頂点数を取得
     */
    getDotsPerPixel(): number
    {
        return this._dots_per_pixel;
    }


    /**
     * 時間の更新
     * @return 前フレームからの経過時間 (秒)
     */
    private _updateTime(): number
    {
        // @ts-ignore
        var   now_time = Util.maprayNow();
        var delta_time = (this._previous_time !== undefined) ? (now_time - this._previous_time) / 1000 : 0;
        this._previous_time = now_time;

        return delta_time;
    }


    /**
     * Canvas サイズを更新
     *
     * {@link rendering_lost} の後は何もしない (canvas 寸法も HDR パイプラインも触らない)。
     */
    private _updateCanvasSize()
    {
        if ( this._rendering_lost ) {
            return;
        }

        const canvas = this._canvas_element;
        this._fitCanvas( this._glenv.has_device ? this._glenv.device.limits.max_canvas_dimension : Infinity );

        if ( this._post_process_pipeline ) {
            this._post_process_pipeline.resize( canvas.width, canvas.height );
        }
    }


    /**
     * キャンバスの寸法を、要素の寸法 × {@link pixel_ratio} にする
     *
     * 長い辺が `max_canvas_dimension` を超える場合は、縦横を同じ比で縮めて収め、`exceeded_limit` の warning を 1 回出す。
     * 縮めた比はカメラとピックにも使う。
     *
     * @param max_canvas_dimension - キャンバスの 1 辺の上限 (ピクセル)
     */
    private _fitCanvas( max_canvas_dimension: number ): void
    {
        const canvas      = this._canvas_element;
        const pixel_ratio = this._pixel_ratio;
        const long_side   = Math.max( canvas.clientWidth, canvas.clientHeight ) * pixel_ratio;
        // WebGL2 の上限は Infinity なので、比は pixel_ratio のまま変わらない
        const ratio = long_side > max_canvas_dimension ? pixel_ratio * max_canvas_dimension / long_side : pixel_ratio;

        if ( ratio !== this._canvas_pixel_ratio ) {
            this._canvas_pixel_ratio = ratio;
            this._camera.setCanvasPixelRatio( ratio );
            if ( ratio === pixel_ratio ) {
                forgetOnce( this, "pixel_ratio" );
            }
            else if ( markOnce( this, "pixel_ratio" ) ) {
                this.log( new MaprayError( LogCode.EXCEEDED_LIMIT,
                    `pixel_ratio ${pixel_ratio} makes the canvas ${Math.floor( long_side )} pixels long, over the GPU limit of ${max_canvas_dimension}; ` +
                    `the canvas is rendered with pixel_ratio ${ratio}`,
                    { feature: "pixel_ratio" } ) );
            }
        }

        // 寸法は整数なので小数のまま比べると毎フレーム代入になり、描画バッファが作り直される
        const width  = Math.floor( canvas.clientWidth  * ratio );
        const height = Math.floor( canvas.clientHeight * ratio );
        if ( canvas.width !== width ) {
            canvas.width = width;
        }
        if ( canvas.height !== height ) {
            canvas.height = height;
        }
    }


    /**
     * ポストプロセスを実行
     */
    private _postProcess()
    {
        if ( this._postProcesses.length === 0 ) {
            return;
        }
        const nextProcesses: { process: Viewer.PostProcess, cancel?: () => void }[] = [];
        this._postProcesses.forEach( item => {
                if ( item.process() ) {
                    nextProcesses.push( item );
                }
        });
        this._postProcesses = nextProcesses;
    }


    /**
     * デバッグ統計の最終処理
     */
    private _finishDebugStats()
    {
        var stats = this._debug_stats;
        if ( !stats ) {
            // 統計オブジェクトは指定されていない
            return;
        }

        const load_status = this._load_status;

        // 統計値の取得
        stats.num_wait_reqs_dem = load_status.dem_loading;
        stats.num_wait_reqs_img = load_status.img_loading;

        // 統計の更新を通知
        stats.onUpdate();
    }


    /**
     * EasyBindingBlock.DescendantUnbinder 処理
     */
    private _unbindDescendantAnimations()
    {
        this._scene.animation.unbindAllRecursively();
    }


    /**
     * 追加レンダリング用 追加レンダラーの追加
     *
     * @internal
     */
    addExtraRenderer( renderer: ExtraRenderer ): void
    {
        if ( !this._extra_renderers ) {
            this._extra_renderers = [];
        }

        if ( this._extra_renderers.includes( renderer ) ) {
            return;
        }

        this._extra_renderers.push( renderer );

        // order : n, n-1, ... 0
        this._extra_renderers.sort( ( a, b ) => b.getPriority() - a.getPriority() );
    }


    /**
     * 追加レンダリング用 追加レンダラーの除去
     *
     * @internal
     */
    removeExtraRenderer( renderer: ExtraRenderer ): void
    {
        if ( !this._extra_renderers ) {
            return;
        }

        const idx = this._extra_renderers.indexOf( renderer );
        if ( idx !== -1 ) {
            this._extra_renderers.splice( idx, 1 );
        }
    }


    /** _updateLightShadow 用の作業領域 */
    private _light_shadow_view_tmp: Matrix = GeoMath.createMatrix();
    private _light_shadow_dir_tmp: Float64Array = new Float64Array( 3 );

    /**
     * メインカメラ状態とライト方向を CSM コントローラに流し込む。
     *
     * 影方向の決定優先順位:
     *   1. setLightShadowDirection() で明示指定された方向
     *   2. _sun.sun_direction の逆ベクトル (太陽光が物体に当たる方向)
     *
     * @return 影を焼くとき true。影のテクスチャを確保できなかったときはログを出して false
     */
    private _updateLightShadow(): boolean
    {
        const light_shadow = this._light_shadow;
        if ( !light_shadow ) return false;

        // view = inverse(view_to_gocs)
        GeoMath.inverse_A( this._camera.view_to_gocs, this._light_shadow_view_tmp );

        try {
            light_shadow.update(
                this._light_shadow_view_tmp,
                this._computeProjForShadow(),
                this._camera.near,
                this._camera.far,
                this._resolveShadowLightDir(),
                this
            );
        }
        catch ( e ) {
            // 影のテクスチャを確保できなかった LightShadow は、影を無効にしてから投げる。それ以外の例外はそのまま投げる
            if ( light_shadow.enabled ) throw e;
            this.log( new MaprayError( LogCode.MISSING_CAPABILITY,
                "the scene is drawn without shadows because the shadow map could not be allocated: "
                + MaprayError.messageOf( e ), { feature: "LightShadow" } ) );
            return false;
        }
        return true;
    }

    /**
     * 今のカメラと光の向きで影の各カスケードのライト VP (GOCS → light clip) を求めて dst に書く
     *
     * 同じカメラ・光の向きで {@link _updateLightShadow} が焼く {@link LightShadow.cascade_light_view_proj_matrices} と同じ値になる。
     * 焼いた状態 (受光側がサンプルする行列) は変えない。
     *
     * @param dst  書き込み先 (16 × {@link LightShadow.CASCADE_COUNT})
     * @return     影を描かないとき false (dst は書かない)
     * @internal
     */
    computeShadowCascadeViewProjs( dst: Float32Array ): boolean
    {
        const ls = this._light_shadow;
        if ( ls === null || !this._castsShadows() ) return false;

        GeoMath.inverse_A( this._camera.view_to_gocs, this._light_shadow_view_tmp );
        ls.computeCascadeLightViewProjs(
            this._light_shadow_view_tmp,
            this._computeProjForShadow(),
            this._camera.near,
            this._camera.far,
            this._resolveShadowLightDir(),
            dst
        );
        return true;
    }


    /**
     * 影を描くときの光の進む向き (GOCS、ライト → 物体)。影を描かないときは null
     *
     * {@link computeShadowCascadeViewProjs} が使う向きで、焼いた {@link LightShadow.light_direction} とは違うことがある。
     * @internal
     */
    get shadow_light_direction(): Vector3 | null
    {
        return this._castsShadows() ? this._resolveShadowLightDir() : null;
    }


    /** 今フレームの姿勢で影を焼くか (影が有効で、焼く光源がある) */
    private _castsShadows(): boolean
    {
        const ls = this._light_shadow;
        return ls !== null && ls.enabled && this._resolveShadowLight() !== LightShadow.Light.NONE;
    }


    /**
     * 影を焼く光源を選ぶ ({@link LightShadow.selectLight})。
     *
     * setLightShadowDirection() の明示指定は太陽の影として扱う。月光の照度は描画が読む実効値
     * (大気が無ければ 0) なので、大気の無い Viewer は太陽だけで決まる。
     */
    private _resolveShadowLight(): LightShadow.Light
    {
        if ( this._light_shadow_direction_override ) return LightShadow.Light.SUN;
        const moon_illuminance = this._atmosphere ? AtmosphereLighting.resolveMoonIlluminance( this ) : 0.0;
        return LightShadow.selectLight( AtmosphereLighting.sinElevationAt( this, this._sun.sun_direction ),
                                        moon_illuminance,
                                        AtmosphereLighting.sinElevationAt( this, this._moon.moon_direction ) );
    }


    /**
     * 影の光源方向 (GOCS, ライト→物体) を決定する。
     *
     * 優先順位: setLightShadowDirection() の明示指定 > 選んだ光源 ({@link _resolveShadowLight}) の方向の逆ベクトル。
     * sun_direction / moon_direction は物体から光源へ向かう方向 (= L) なので符号反転する。
     * 焼く光源が無いフレームも太陽の逆ベクトルを返す (キャスタの収集など、方向を要する処理の入力を途切れさせない)。
     */
    private _resolveShadowLightDir(): Vector3
    {
        let dir = this._light_shadow_direction_override;
        if ( !dir ) {
            const light_dir = ( this._resolveShadowLight() === LightShadow.Light.MOON ) ? this._moon.moon_direction : this._sun.sun_direction;
            this._light_shadow_dir_tmp[0] = -light_dir[0];
            this._light_shadow_dir_tmp[1] = -light_dir[1];
            this._light_shadow_dir_tmp[2] = -light_dir[2];
            dir = this._light_shadow_dir_tmp;
        }
        return dir as unknown as Vector3;
    }

    /** シャドウマップ再ベイク要否の判定状態 */
    private _shadow_dirty_state = new ShadowDirtyState();
    private _shadow_caster_hasher = new ShadowDirtyState.CasterHasher();

    /**
     * シャドウマップの焼き直しが必要かどうかを判定する。
     *
     * 前回ベイク時からカメラ (view/near/far/fov/キャンバスサイズ)・ライト方向・
     * シャドウ設定 (LightShadow のパラメータ世代)・キャスタ集合 (地形フレーク /
     * 3DTiles / B3D / glTF モデル) のいずれかが変化していれば true を返し、
     * 内部スナップショットを更新する。判定に確信が持てない変化は dirty 側に倒す。
     */
    private _checkShadowBakeRequired( stage: RenderStage ): boolean
    {
        const ls = this._light_shadow;
        if ( !ls ) return false;

        const dir = this._resolveShadowLightDir();
        const caster_hash = this._computeShadowCasterHash( stage );
        const canvas = this._canvas_element;

        return this._shadow_dirty_state.checkAndUpdate(
            this._camera.view_to_gocs,
            this._camera.near, this._camera.far, this._camera.fov,
            canvas.width, canvas.height,
            dir,
            ls.params_revision,
            caster_hash
        );
    }

    /**
     * キャスタ集合のハッシュを計算する。
     *
     * _renderShadowCasters が描画するもの (地形フレークの base mesh、B3D /
     * 3DTiles の可視タイル、glTF モデルのプリミティブとトランスフォーム、
     * 木の Renderable) の同一性を {@link ShadowDirtyState.CasterHasher} で
     * 畳み込む。タイルのロード/解放、エンティティの追加/削除、トランスフォーム
     * 変更 (アニメーションによる変化を含む)、DEM 更新によるフレークメッシュ
     * 再生成、インスタンスの更新やレベルの詰め直し、頂点フックの uniform・テクスチャの変更と
     * LOD の入力の変化 (インスタンス描画を除く) などで値が変化する。
     */
    private _computeShadowCasterHash( stage: RenderStage ): number
    {
        const h = this._shadow_caster_hasher;
        h.reset();

        // 地形フレーク: caster は base mesh を焼くので mesh の同一性を畳み込む。
        // DEM 更新でメッシュノードが再生成されると識別子が変わる。
        const terrain_on = this._ground_visibility && this._shadow_flake_list.length > 0;
        h.addNumber( terrain_on ? 1 : 0 );
        if ( terrain_on ) {
            h.addNumber( this._shadow_flake_list.length );
            for ( const rflake of this._shadow_flake_list ) {
                h.addObject( rflake.getRenderObject().getBaseMesh() );
            }
        }

        // 建物 (3D Tiles / B3D)
        this._b3d_collection.hashShadowCasters( h );

        // glTF モデル (_encodeModelShadowCasters と同じ列挙)
        const scene = this._scene;
        const n = this._entity_visibility ? scene.num_entities : 0;
        h.addNumber( n );
        for ( let i = 0; i < n; ++i ) {
            const entity = scene.getEntity( i );
            if ( !( entity instanceof ModelEntity ) || !entity.visibility ) continue;
            const producer = entity.getPrimitiveProducer();
            if ( !producer ) continue;
            h.addObject( entity );
            for ( const prim of producer.getPrimitives( stage ) ) {
                if ( !prim.mesh ) continue;
                h.addObject( prim.mesh );
                const t = prim.transform;
                for ( let k = 0; k < 16; ++k ) {
                    h.addNumber( t[k] );
                }
            }
        }

        // 木の Renderable (_encodeNodeShadowCasters と同じ列挙)。skinned はジョイント
        // 行列の内容も畳み込む (ポーズが変われば再ベイク = アニメ中は毎フレーム焼く)
        const node_renderables = this._node_visibility ? scene.node_renderables : null;
        h.addNumber( node_renderables ? node_renderables.length : 0 );
        if ( node_renderables ) {
            for ( const renderable of node_renderables ) {
                if ( renderable.cast_shadows === false ) continue;
                h.addObject( renderable.mesh );
                // 影は主カメラの bit 0 によらない
                h.addNumber( renderable.view_mask & ~1 );
                const w = renderable.world_matrix;
                for ( let k = 0; k < 16; ++k ) {
                    h.addNumber( w[k] );
                }
                const skin = renderable.skin;
                if ( skin ) {
                    const m = skin.matrices;
                    h.addNumber( m.length );
                    for ( let k = 0; k < m.length; ++k ) {
                        h.addNumber( m[k] );
                    }
                }
                // 深度パスで走る頂点フックの uniform・テクスチャの世代と、インスタンス描画でないときの LOD の入力 (インスタンス描画の LOD の値は詰め直したレコードにあり、version が変わる)
                const hook = renderable.hook;
                if ( hook?.has_vertex ) {
                    h.addNumber( hook.value_version );
                    if ( hook.reads_lod && !renderable.instance_buffer ) {
                        h.addNumber( renderable.screen_error );
                        h.addNumber( renderable.lod_blend ?? 0 );
                        h.addNumber( renderable.lod_level ?? 0 );
                        h.addNumber( renderable.lod_fade ?? 0 );
                    }
                }
                // instanced は per-instance 行列を畳み込まず世代で代表する (数万行列の畳み込みは判定がベイクより高くつく)
                const instance_buffer = renderable.instance_buffer;
                if ( instance_buffer ) {
                    h.addNumber( instance_buffer.version );
                    h.addNumber( renderable.instance_bucket ?? -1 );
                    h.addNumber( renderable.instance_count ?? 0 );
                    h.addNumber( renderable.instance_shadow_count ?? 0 );
                    const pre = renderable.instance_pre;
                    if ( pre ) {
                        for ( let k = 0; k < 16; ++k ) {
                            h.addNumber( pre[k] );
                        }
                    }
                }
            }
        }

        return h.value;
    }

    /** Camera が getProjectionMatrix を持たない場合のフォールバック (frustum_matrix で再構築) */
    private _light_shadow_proj_tmp: Matrix = GeoMath.createMatrix();
    private _computeProjForShadow(): Matrix
    {
        const camera = this._camera;
        const canvas = this._canvas_element;
        const sx = canvas.width;
        const sy = Math.max( canvas.height, 1 );
        const aspect = sy / sx;
        const hfov = camera.fov * GeoMath.DEGREE / 2.0;
        const n = camera.near;
        const f = camera.far;
        const gx = n * Math.tan( hfov ) / Math.sqrt( 1 + aspect * aspect );
        const gy = gx * aspect;
        GeoMath.frustum_matrix( -gx, gx, -gy, gy, n, f, this._light_shadow_proj_tmp );
        return this._light_shadow_proj_tmp;
    }

    /**
     * CSM 影キャスタ深度パス。
     *
     * 各カスケードの層を順に描画先にし ({@link RenderStage.runShadowCascade})、影を落とすジオメトリ
     * (3D Tiles / B3D 建物・地形フレーク・glTF) を depth-only で書き込む。
     * 焼かれた深度を受光マテリアルが {@link LightShadow.computeViewToShadowMatrices} 経由でサンプルする。
     *
     * - {@link LightShadow.CASTER_PASS} が各レイヤを depth=1.0 にクリアするので、
     *   キャスタが無いカスケードは「影なし」になる。
     * - 3D Tiles / B3D 建物と地形フレークのキャスタは対象カスケードの光空間錐台 (光源側に開放) に対してバウンディングを
     *   判定し、そのカスケードのマップに寄与しないものは描画をスキップする
     *   ({@link ShadowCasterCulling})。近カスケードは範囲が狭いため大半のキャスタが
     *   スキップされる。カリングは draw call の削減のみで影の出力は変化しない。
     * - シーングラフの Renderable のキャスタは、フレーム収集時に算出した `view_mask` により対象カスケードの視体積に入るもののみを描画する。
     * - 再ベイクのスキップ判定用のキャスタハッシュはカリング前の全リストで計算するが、シーングラフの Renderable の `view_mask` のカスケードビットおよび
     *   `instance_shadow_count` も畳み込むため、カスケードのカリング結果が変化するフレームでは確実に再ベイクされる。
     *   シーングラフの Renderable の頂点フックの uniform・テクスチャ世代および (非インスタンス描画時は) LOD 入力も畳み込む。
     *
     * @returns 発行した draw call 数 (全カスケード合計、DebugStats 用)
     */
    private _renderShadowCasters( stage: RenderStage ): number
    {
        const ls = this._light_shadow;
        if ( !ls ) return 0;

        // 地形 (Globe フレーク) もキャスタにする場合は depth-only マテリアルを用意。
        const terrain_caster = this._ground_visibility && this._shadow_flake_list.length > 0
            ? this._getShadowDepthFlakeMaterial()
            : null;

        // フレークの base mesh 解決はカスケード間で不変なので、ループ外で 1 回だけ行う
        // (getRenderObject はラッパを生成するため、カスケード毎の再解決は無駄な割当になる)。
        // 同時にカリング判定用の GOCS 境界箱 (中心 + 半分寸法) もスクラッチへ書き出す。
        const flake_meshes = this._shadow_flake_mesh_scratch;
        flake_meshes.length = 0;
        let flake_bounds = this._shadow_flake_bounds_scratch;
        if ( terrain_caster ) {
            const need = this._shadow_flake_list.length * 6;
            if ( flake_bounds.length < need ) {
                flake_bounds = this._shadow_flake_bounds_scratch = new Float64Array( Math.max( need, 96 ) );
            }
            let bo = 0;
            for ( const rflake of this._shadow_flake_list ) {
                flake_meshes.push( rflake.getRenderObject().getBaseMesh() );
                rflake.flake.getGocsBoundsCenterExtent( flake_bounds, bo );
                bo += 6;
            }
        }

        const counters = this._shadow_pass_counters;
        counters.culled = 0;

        const b3d    = this._b3d_collection;
        const light_vp = stage.shadow_light_view_proj as Matrix;

        let draws = 0;
        const count = ls.cascade_count;
        for ( let i = 0; i < count; ++i ) {
            let cascade_draws = 0;
            stage.runShadowCascade( ls, i, () => {
                // 地形 (Globe フレーク) のキャスタ。可視フレークを depth-only で描く。
                if ( terrain_caster !== null ) {
                    const rflakes = this._shadow_flake_list;
                    let bo = 0;
                    for ( let k = 0; k < flake_meshes.length; ++k ) {
                        if ( ShadowCasterCulling.aabbAffectsCascade( light_vp,
                                                                     flake_bounds[bo    ], flake_bounds[bo + 1], flake_bounds[bo + 2],
                                                                     flake_bounds[bo + 3], flake_bounds[bo + 4], flake_bounds[bo + 5] ) ) {
                            // スカートは影の偽の輪郭になるので描かない
                            if ( stage.encodeFlake( stage.shadow_pass, terrain_caster, rflakes[k], flake_meshes[k], 0, true,
                                                    LightShadow.CASTER_STATE ) ) ++cascade_draws;
                        }
                        else {
                            ++counters.culled;
                        }
                        bo += 6;
                    }
                }

                // B3D 建物と 3D Tiles のキャスタ
                cascade_draws += b3d.encodeShadowCasters( stage, counters );

                // glTF モデル (`ModelEntity`) 自身と地表への影を描画するキャスタ。
                cascade_draws += this._encodeModelShadowCasters( stage, light_vp, counters );

                // 木の Renderable (MeshNode / SkinnedMeshNode / InstancedMeshNode) のキャスタ
                cascade_draws += this._encodeNodeShadowCasters( stage, i, counters );
            } );

            this._shadow_cascade_draws[i] = cascade_draws;
            draws += cascade_draws;
        }
        flake_meshes.length = 0;
        return draws;
    }


    /** _renderShadowCasters 用のフレーク base mesh 作業配列 (フレーム毎に使い回す) */
    private _shadow_flake_mesh_scratch: FlakeMesh[] = [];

    /** _renderShadowCasters 用のフレーク GOCS 境界箱スクラッチ (中心 xyz + 半分寸法 xyz × フレーク数) */
    private _shadow_flake_bounds_scratch: Float64Array = new Float64Array( 0 );

    /** カスケード錐台カリングの件数集計 (DebugStats 用、フレーム毎に使い回す) */
    private readonly _shadow_pass_counters: ShadowCasterCulling.Counters = { culled: 0 };

    /** カスケード別 draw call 数 (DebugStats 用、フレーム毎に使い回す) */
    private readonly _shadow_cascade_draws: number[] = new Array( LightShadow.CASCADE_COUNT ).fill( 0 );

    /** 地形キャスト用 depth-only FlakeMaterial (遅延生成・キャッシュ) */
    private _shadow_depth_flake_material: ShadowDepthFlakeMaterial | null = null;
    private _getShadowDepthFlakeMaterial(): ShadowDepthFlakeMaterial
    {
        if ( !this._shadow_depth_flake_material ) {
            this._shadow_depth_flake_material = new ShadowDepthFlakeMaterial( this );
        }
        return this._shadow_depth_flake_material;
    }


    /**
     * シャドウ深度バリアント (`ModelMaterial.internDepthVariant` のキー → バリアント) と、メインカラーパスのバリアント → シャドウ深度バリアント
     * (シーングラフの Renderable 用と、スキン・頂点フックを引き継がない ModelEntity 用)
     */
    private readonly _shadow_depth_materials = new Map<string, ModelMaterial>();
    private readonly _shadow_depth_of = new Map<ModelMaterial, ModelMaterial>();
    private readonly _shadow_depth_of_entity = new Map<ModelMaterial, ModelMaterial>();

    /** モデルのシャドウキャスタをカリングするときの一時行列。 */
    private _shadow_model_clip_tmp: Matrix = GeoMath.createMatrix();

    /**
     * glTF モデル (ModelEntity) のプリミティブを depth-only で影のパスへ積む ({@link RenderStage.encodePrimitive})。
     * obj_to_clip = light_view_proj * primitive.transform (= obj→gocs)。
     * skinning は bind pose で描画する (簡易)。
     *
     * プリミティブのバウンディングボックス (モデル座標系) が対象カスケードのライト空間錐台
     * (光源側に開放) の外にあるものは描画をスキップする。バウンディングボックスを持たない
     * プリミティブは保守的に常に描画する。
     *
     * @returns 積んだ draw call 数
     */
    private _encodeModelShadowCasters( stage: RenderStage, light_vp: Matrix, counters?: ShadowCasterCulling.Counters ): number
    {
        if ( !this._entity_visibility ) return 0;
        const scene = this._scene;
        const n = scene.num_entities;
        if ( n === 0 ) return 0;

        let draws = 0;
        for ( let i = 0; i < n; ++i ) {
            const entity = scene.getEntity( i );
            if ( !( entity instanceof ModelEntity ) || !entity.visibility ) continue;
            const producer = entity.getPrimitiveProducer();
            if ( !producer ) continue;

            for ( const prim of producer.getPrimitives( stage ) ) {
                if ( !prim.mesh ) continue;
                // obj_to_clip = light_vp(ortho, affine) * transform(affine)
                const obj_to_clip = GeoMath.mul_AA( light_vp, prim.transform, this._shadow_model_clip_tmp );

                // カスケード錐台カリング (モデル座標系の AABB で判定)
                const bbox = prim.bbox;
                if ( bbox ) {
                    const bmin = bbox[0];
                    const bmax = bbox[1];
                    if ( !ShadowCasterCulling.aabbAffectsCascade( obj_to_clip,
                                                                  0.5 * ( bmin[0] + bmax[0] ),
                                                                  0.5 * ( bmin[1] + bmax[1] ),
                                                                  0.5 * ( bmin[2] + bmax[2] ),
                                                                  0.5 * ( bmax[0] - bmin[0] ),
                                                                  0.5 * ( bmax[1] - bmin[1] ),
                                                                  0.5 * ( bmax[2] - bmin[2] ) ) ) {
                        if ( counters ) ++counters.culled;
                        continue;
                    }
                }

                if ( stage.encodePrimitive( stage.shadow_pass, this._getShadowDepthEntityMaterial( prim ), prim, LightShadow.CASTER_STATE ) ) ++draws;
            }
        }
        return draws;
    }

    /**
     * ModelEntity のプリミティブのシャドウ深度バリアント (メインカラーパスのバリアントごとに 1 回だけ解決する)
     *
     * スキン・頂点フックは引き継がず、alphaMode MASK のアルファカットアウトだけを引き継ぐ。
     * プリミティブの material は ModelContainer が生成する ModelMaterial、properties はその PbrMaterial。
     */
    private _getShadowDepthEntityMaterial( prim: Primitive ): ModelMaterial
    {
        const main = prim.material as ModelMaterial;
        let material = this._shadow_depth_of_entity.get( main );
        if ( material === undefined ) {
            material = ModelMaterial.internDepthVariant( this._shadow_depth_materials, this._glenv, ModelMaterial.depthOptionsFor( main.options, false ) );
            this._shadow_depth_of_entity.set( main, material );
        }
        return material;
    }


    /** シーングラフの Renderable のシャドウ深度バリアント (メインカラーパスのバリアントごとに 1 回だけ解決する) */
    private _getShadowDepthMaterial( renderable: Renderable ): ModelMaterial
    {
        const main = renderable.model_material;
        let material = this._shadow_depth_of.get( main );
        if ( material === undefined ) {
            material = ModelMaterial.internDepthVariant( this._shadow_depth_materials, this._glenv, ModelMaterial.depthOptionsFor( main.options ) );
            this._shadow_depth_of.set( main, material );
        }
        return material;
    }


    /**
     * シーングラフの Renderable (`MeshNode` / `SkinnedMeshNode` / `InstancedMeshNode`) を depth-only で
     * 影のパスへ積む ({@link RenderStage.encodeRenderable})。`obj_to_clip = light_view_proj * world_matrix`。スキニングは
     * メインカラーパスで合成済みのジョイント行列 (`renderable.skin`) をそのまま深度バリアントへ渡し、
     * ポーズにシャドウが追従する (バインドポーズでベイクする `ModelEntity` 経路とは異なる)。インスタンシングは
     * メインカラーパスと同じ `InstanceBuffer` とレベル領域をインスタンシング深度バリアントで描画する。頂点フックはメインカラーパスと同じ uniform で深度バリアントでも実行される
     * (フラグメントフックは実行されない)。
     * `cast_shadows` が false の Renderable は描画しない。
     *
     * フレーム収集時にカスケード `cascade` のビューに入らなかった Renderable (`view_mask` の bit `1 + cascade` が立っていないもの) は
     * 描画しない。インスタンシングはメインカラーパス分とシャドウ専用分を合わせた `instance_shadow_count` 個を描画する。
     * 同一メッシュ・マテリアルの `MeshNode` は `Scene.renderable_merger` で 1 回のインスタンス描画に統合する。
     *
     * @param stage     影のパスを開いているステージ
     * @param cascade   カスケード番号
     * @param counters  `view_mask` によりカリングされた Renderable 数を `culled` に加算する集計先 (省略可)
     * @returns 描く Renderable の数
     */
    private _encodeNodeShadowCasters( stage: RenderStage, cascade: number, counters?: ShadowCasterCulling.Counters ): number
    {
        if ( !this._node_visibility ) return 0;
        const renderables = this._scene.node_renderables;
        if ( renderables.length === 0 ) return 0;

        const bit = 2 << cascade;
        const merger = this._scene.renderable_merger;
        merger.beginShadow();
        for ( const renderable of renderables ) {
            if ( renderable.cast_shadows === false ) continue;
            if ( ( renderable.view_mask & bit ) === 0 ) {
                if ( counters ) ++counters.culled;
                continue;
            }
            merger.addShadow( renderable );
        }
        // endShadow が生成するインスタンシングのバリアントは生の GL でプログラムをバインドする。WebGL2 のパスは閉じるときにトラッカーを捨ててから描くので食い違わない
        const items = merger.endShadow();
        for ( const renderable of items ) {
            stage.encodeRenderable( stage.shadow_pass, this._getShadowDepthMaterial( renderable ), renderable, LightShadow.CASTER_STATE,
                                    0, renderable.instance_shadow_count ?? 0 );
        }
        return items.length;
    }


    /**
     * 追加レンダリング用 追加レンダリング
     *
     * @internal
     */
    _extra_render()
    {
        if ( !this._extra_renderers ) {
            return;
        }

        for ( const extra_renderer of this._extra_renderers )
        {
            if ( extra_renderer.isInvisible() ) {
                continue;
            }

            if ( extra_renderer.isSkipFrame( this ) ) {
                continue;
            }

            extra_renderer.renderPrepare( this );

            extra_renderer.beforeExtraRender( this );
            extra_renderer.extraRender( this );
            extra_renderer.afterExtraRender( this );
        }
    }


    /**
     * 水シェーダー用 水リソースの取得
     *
     * @internal
     */
    get water_resource(): WaterResource
    {
        if ( !this._water_resource ) {
            this._water_resource = new WaterResource();
        }
        return this._water_resource;
    }


    /**
     * 水シェーダー用 3D ノイズテクスチャをフレームの表の `noise_3d` へ登録する (水マテリアルが無ければ外す)
     *
     * @internal
     */
    registerNoiseTextureTo( frame: FrameTextures ): void
    {
        const noise = this.has_water_material ? this.water_resource.getNoise3DTexture( this._glenv ) : null;
        if ( noise ) {
            frame.set( "noise_3d", noise );
        }
        else {
            frame.delete( "noise_3d" );
        }
    }


    /**
     * 水面を描いたことがあるか (水マテリアルを作ったか)。
     *
     * 大気が空気遠近 LUT を計算するかの判定に使う。LDR 直描画では地表・B3D・点群が
     * AP を引かず、水面だけが引く。
     *
     * @internal
     */
    get has_water_material(): boolean
    {
        return this._water_resource?.has_water_material ?? false;
    }

}


/**
 * GPU が応答しているかを調べる間隔 (フレーム数)。60fps で約 0.5 秒ごと
 */
const GPU_CHECK_INTERVAL = 30;



/**
 * モデル座標の軸平行な箱 [bmin, bmax] を変換 m (アフィン) で GOCS へ移した箱を囲む軸平行な箱を、視点からの距離の範囲 range に加える
 * ({@link LightShadow.accumulateBoxDistance})
 */
function accumulateTransformedBoxDistance( eye: Vector3, m: Matrix, bmin: Vector3, bmax: Vector3, range: Float64Array ): void
{
    const cx = 0.5 * ( bmin[0] + bmax[0] ), cy = 0.5 * ( bmin[1] + bmax[1] ), cz = 0.5 * ( bmin[2] + bmax[2] );
    const ex = 0.5 * ( bmax[0] - bmin[0] ), ey = 0.5 * ( bmax[1] - bmin[1] ), ez = 0.5 * ( bmax[2] - bmin[2] );
    LightShadow.accumulateBoxDistance( eye,
        m[0] * cx + m[4] * cy + m[ 8] * cz + m[12],
        m[1] * cx + m[5] * cy + m[ 9] * cz + m[13],
        m[2] * cx + m[6] * cy + m[10] * cz + m[14],
        Math.abs( m[0] ) * ex + Math.abs( m[4] ) * ey + Math.abs( m[ 8] ) * ez,
        Math.abs( m[1] ) * ex + Math.abs( m[5] ) * ey + Math.abs( m[ 9] ) * ez,
        Math.abs( m[2] ) * ex + Math.abs( m[6] ) * ey + Math.abs( m[10] ) * ez,
        range );
}

namespace Viewer {


export import LogCode = MaprayErrorDefs.LogCode;


export import LogLevel = MaprayErrorDefs.LogLevel;


export import LogSource = MaprayErrorDefs.LogSource;


/**
 * {@link Viewer.addEventListenerForLog} に渡される 1 件のログエントリ
 */
export interface LogItem {

    /** ログレベル (深刻度) */
    readonly level: LogLevel;

    /** 発生元サブシステム */
    readonly source: LogSource;

    /** エラー・警告コード */
    readonly code: LogCode;

    /** 人間向けの説明文 (プログラムによる分岐判定には {@link code} を使用すること) */
    readonly message: string;

    /**
     * 該当する機能・拡張・形式・設定項目の名前 (例: `"3DTILES_bounding_volume_S2"`, `"pnts"`, `"KHR_texture_basisu"`, `"global_clock.start"`)
     *
     * 同じ {@link code} の問題を見分ける名前。API の呼び出しや機能を指すときはデータの id を含まない (id は {@link message} で分かる)。
     * シーンファイルの中の位置を指すときは、そのエントリの id を含む (例: `"source 'osm'.url"`)。
     * 3D Tiles の feature (地物、{@link Tiles3DScene.setFeatureState} の feature ID) とは別のもの。
     */
    readonly feature?: string;

    /**
     * 該当する URL。クエリパラメータ等の認証情報 (`key` / `session` / `token` 等) は除去される。
     * glTF 内部の要素に関する問題では、モデルの URL に該当要素の JSON Pointer がフラグメントとして付加される (例: `model.glb#/images/3`)
     */
    readonly url?: string;

    /**
     * 問題が発生した対象オブジェクト (特定のオブジェクトに紐づかない場合は省略)。点群の問題では、その {@link PointCloud}。
     * {@link GpuLayer} のコールバックの例外と、レイヤーが積んだコマンドの GPU のエラーでは、そのレイヤー。
     * Gaussian splat の問題では、その {@link GaussianSplat}
     */
    readonly target?:
        Node |
        ModelAsset |
        Entity |
        B3dSceneBase |
        PointCloud |
        LightShadow |
        Atmosphere |
        GpuLayer |
        GlobalClock |
        SceneAnimation |
        GaussianSplat;

}


export interface Option {
    /**
     * 画面1ピクセルあたりの平均頂点数を設定
     *
     * 0.1 〜 4.0 の範囲
     * @defaultValue 1.0
     */
    dots_per_pixel?: number;

     /** DEMプロバイダ */
    dem_provider?: DemProvider;

    /** 画像プロバイダ */
    image_provider?: ImageProvider;

    /** 地図レイヤー情報の配列 */
    layers?: ( ImageLayer.Option | ContourLayer.Option | ImageProvider )[];

    /** 地表の可視性 */
    ground_visibility?: boolean;

    /** 地面裏の可視性 */
    ground_back_side_visibility?: boolean;

    /** 折り返しの可視性 */
    ground_edge_visibility?: boolean;

    /** 点群の可視性 */
    point_cloud_visibility?: boolean;

    /** エンティティの可視性 */
    entity_visibility?: boolean;

    /** B3D シーンの可視性 */
    b3d_scene_visibility?: boolean;

    /** 3D Tiles シーンの可視性 */
    tiles3d_scene_visibility?: boolean;

    /** ベクトルタイルの可視性 */
    vectile_visibility?: boolean;

    /** 地表の不透明度 */
    ground_opacity?: number | GroundOpacityByDistance;

    /**
     * 背景色 (RGB)
     *
     * @defaultValue `[0, 0, 0]`
     */
    background_color?: Vector3;

    /**
     * 極地に関連するオプション
     *
     * オプションを指定すると、北側と南側の極地に関する、地表の表示と交差判定の有効性が有効となり、通常領域以外に北側と南側の極地を表示することができる。
     * 省略時は極地に関する表示と交差判定は無効となる。
     *
     * ただし現在は、{@link LayerCollection} のレイヤー画像、高度モード
     * ({@link Entity.altitude_mode}) が {@link mapray.AltitudeMode.ABSOLUTE | AltitudeMode.ABSOLUTE} 以外の
     * エンティティは、通常領域にしか表示することができない。
     */
    pole?: PoleOption;

    /** レンダリングコールバック */
    render_callback?: RenderCallback;

    /**
     * ログを受け取るリスナー関数 ({@link Viewer.addEventListenerForLog} と同等)。
     *
     * `Viewer` コンストラクタの初期化中に発生するログも受け取ることができる。
     */
    log_listener?: ( item: LogItem ) => void;

    /** レンダリングモード */
    render_mode?: RenderMode;

    /** デバッグ統計オブジェクト */
    debug_stats?: DebugStats;

    /**
     * ロゴ表示制御オブジェクト。同時に使えるのは 1 つの Viewer だけ。破棄されていない別の Viewer に渡すと、
     * その Viewer の constructor が何も作らずに `Error` を throw する
     */
    logo_controller?: LogoController;

    /**
     * Mapray デフォルトの著作権表示制御オブジェクト。同時に使えるのは 1 つの Viewer だけ。破棄されていない
     * 別の Viewer に渡すと、その Viewer の constructor が何も作らずに `Error` を throw する
     */
    attribution_controller?: AttributionController;

    /**
     * 大気。同時に使えるのは 1 つの Viewer だけ ({@link Atmosphere} を参照)。
     */
    atmosphere?: Atmosphere;

    /**
     * 太陽。同時に使えるのは 1 つの Viewer だけ ({@link SunVisualizer} を参照)。
     */
    sun_visualizer?: SunVisualizer;

    /**
     * 月。同時に使えるのは 1 つの Viewer だけ ({@link MoonVisualizer} を参照)。
     */
    moon_visualizer?: MoonVisualizer;

    /**
     * 雲。同時に使えるのは 1 つの Viewer だけ ({@link CloudVisualizer} を参照)。
     */
    cloud_visualizer?: CloudVisualizer;

    /**
     * 星・星座・天の川。同時に使えるのは 1 つの Viewer だけ ({@link StarVisualizer} を参照)。
     */
    star_visualizer?: StarVisualizer;

    /**
     * 描画エフェクト ({@link Viewer.render_effects}) の初期値
     *
     * 省略した項目は既定値になる。構築時点の書き込みとして扱うので、`new Viewer` より前に
     * {@link Atmosphere.applyPreset} で適用したプリセットのトーンマップより優先され、
     * 構築後の setter やプリセットの適用で上書きされる。
     *
     * @defaultValue すべて既定値
     */
    render_effects?: RenderEffects.Option;

    /**
     * 影 ({@link Viewer.light_shadow}) の初期値
     *
     * 省略した項目は既定値になる。影は `enabled` を true にしたときだけ描く。
     *
     * @defaultValue 影を描かない。品質と解像度は {@link LightShadow} の既定値
     */
    light_shadow?: LightShadow.Option;

    /**
     * 描画に使う GPU バックエンド。
     *
     * {@link Viewer.Backend.WEBGPU} では、{@link Viewer.init_promise} の完了後にエンティティ、ノード、3D Tiles、点群などを追加する。
     * {@link Viewer.Backend.WEBGL2} では、初期化の完了を待たずにシーンを組み立てられる。
     *
     * WebGPU のデバイスが利用できる前に次の操作を行うと、例外が発生する。
     * 一覧にない操作も、初期化が完了してから行う。
     *
     * - {@link mapray.B3dCollection.createTiles3DScene}
     * - {@link mapray.Scene.createMesh}、{@link mapray.Scene.createBoxMesh}、{@link mapray.Scene.createPlaneMesh}、{@link mapray.Scene.createSphereMesh}、
     *   {@link mapray.Scene.createCylinderMesh}、{@link mapray.Scene.createConeMesh}、{@link mapray.Scene.createTorusMesh}
     * - {@link mapray.Scene.createTexture}
     * - {@link mapray.Scene.enableAtmosphereDrivenEnvironmentMap} ({@link Viewer} に {@link mapray.Atmosphere} があるとき)
     * - {@link mapray.Viewer.pick}
     * - {@link mapray.RastermapTilesPolygonEntity} と {@link mapray.RastermapTilesPolygonAnimationEntity} のコンストラクタ
     * - {@link mapray.MeshNode.setMaterialHook} (ノードが {@link mapray.Scene} に接続されていて、`null` 以外を渡すとき)
     * - {@link mapray.Scene.addNode} と {@link mapray.Node.addChild} (追加する部分木に、{@link mapray.MaterialHook} を設定した {@link mapray.MeshNode} または
     *   {@link mapray.InstancedMeshNode} があるとき。接続済みの {@link mapray.InstancedMeshNode.addLevel} も、{@link mapray.MaterialHook} を持つパーツを渡すと同じ)
     *
     * 利用できる機能や動作上の違いは {@link Viewer.Backend.WEBGPU} を参照。
     *
     * {@link Viewer} を作る前に {@link Viewer.isBackendSupported} で対応状況を確認できる。
     *
     * @defaultValue {@link Viewer.Backend.WEBGL2}
     */
    backend?: Viewer.Backend;

    /**
     * 表示する絵に掛けるアンチエイリアスの方式。Viewer の生成時に指定する。
     *
     * HDR の経路では、浮動小数点の色のマルチサンプルを使えないときに {@link Viewer.Antialias.MSAA} から FXAA に切り替える。
     * WebGL2 でキャンバスへ直接描くとき、MSAA が掛かるかはブラウザによる。詳しくは {@link Viewer.Antialias.MSAA} を参照。
     * 省略したときは {@link Viewer.Antialias.AUTO} になり、実行環境に合わせて選ぶ。選ばれた方式は {@link Viewer.antialias} で分かる。
     *
     * @defaultValue {@link Viewer.Antialias.AUTO}
     */
    antialias?: Viewer.Antialias;

    /**
     * Canvas のレンダリング解像度を論理ピクセルに対するスケールで指定します。
     *
     * - `number` — 指定値をそのままスケールとして使用します（例: `2` で常に 2x）。
     * - `"device"` — `window.devicePixelRatio` を使用します（Retina / HiDPI ネイティブ解像度）。
     *
     * キャンバスの 1 辺が GPU の上限を超える場合の扱いは {@link Viewer.setPixelRatio} を参照してください。
     *
     * @defaultValue 1
     *
     */
    pixel_ratio?: number | PixelRatioType;
}


export type PixelRatioType = "device";


/**
 * 表示する絵に掛けるアンチエイリアスの方式
 *
 * @see {@link Viewer.Option.antialias}
 */
export const Antialias = Enum({

    /**
     * 実行環境に合わせて選ぶ (デフォルト)
     *
     * マルチサンプルの描画が重い環境では {@link FXAA}、それ以外は {@link MSAA} にする。
     * {@link FXAA} になるのは、WebKit で動くブラウザ (Safari と、iOS・iPadOS のすべてのブラウザ) の
     * {@link Viewer.Backend.WEBGPU}。
     */
    AUTO: "auto",

    /**
     * マルチサンプル
     *
     * 輪郭をサンプルごとに描くので、細い線や文字が最もきれいに出る。
     * キャンバスへ直接描く経路では、WebGL2 はブラウザのマルチサンプルを使う。ブラウザがマルチサンプルを提供しないときは
     * アンチエイリアスが掛からない。WebGPU は 4 サンプルで描く。
     * HDR の経路では、シーンの描画先をマルチサンプルにする。サンプル数は後処理の品質
     * ({@link RenderEffects.setPostProcessQuality}。設定していなければ大気の品質) が決め、品質が指定しないとき (`low` 以下) は
     * 2 にする。WebGPU は 1 と 4 だけを使えるので、2 は 4 になる。
     * HDR の経路で、実行環境が浮動小数点の色のマルチサンプルに対応しないときは、代わりに FXAA でならす。このときも
     * {@link Viewer.antialias} は `"msaa"` を返す。
     *
     * WebKit で動くブラウザの {@link Viewer.Backend.WEBGPU} は、マルチサンプルの描画が数倍重いので、{@link FXAA} として扱う。
     */
    MSAA: "msaa",

    /**
     * FXAA
     *
     * 描き終えた絵の輪郭を、表示の前に 1 回の処理でならす。負荷が小さく、画面の解像度が高い端末に向く。
     * マルチサンプルに比べて、細い線や文字がわずかに甘くなる。
     */
    FXAA: "fxaa",

    /** アンチエイリアスを掛けない */
    NONE: "none",

});


export type Antialias = EnumType<typeof Antialias>;


/**
 * 描画に使う GPU バックエンド
 *
 * どちらのバックエンドでも、Viewer の WebGL のコンテキストを取り出して直接描画する方法はサポートしない。
 * 例外は WebGL2 で {@link mapray.PointCloudMaterial} を継承したマテリアルで、その中では WebGL2 のコンテキストを使える。
 * アプリケーションが GPU で描画・計算するには、WebGPU で {@link mapray.GpuLayer} を使う。
 *
 * @see {@link Viewer.Option.backend}
 */
export const Backend = Enum({

    /** WebGL2 で描画する */
    WEBGL2: "webgl2",

    /**
     * WebGPU で描画する。
     * デバイスを取得できない場合、{@link Viewer.init_promise} が拒否され、
     * {@link Viewer.addEventListenerForLog} のリスナーに `missing_capability` のエラーログが届く。
     * Viewer の生成前に {@link Viewer.isBackendSupported} で利用できるかを確認できる。
     *
     * - シーンのセットアップは {@link Viewer.init_promise} が完了してから行う。準備前に使えない API は {@link Viewer.Option.backend} を参照。
     * - {@link Viewer.device_capabilities} の判定には、GPU の上限や機能ではなくユーザーエージェントを使う。
     * - HDR シーンの MSAA には 1 または 4 サンプルを使う。品質 `medium` が指定する 2 サンプルは 4 サンプルで描画する
     *   (WebKit ベースのブラウザでは MSAA を使わず FXAA を適用する。詳細は {@link Viewer.Option.antialias} を参照)。
     * - {@link mapray.MaterialHook} は WGSL のソースを使い、シェーダの検証が済むまで対象の描画が数フレーム遅れる場合がある。
     * - {@link mapray.PointCloudMaterial} を継承したマテリアルを {@link mapray.PointCloud} に渡すと例外を投げる。
     * - 点群の頂点バッファを実行時に追加・更新・削除するメソッド ({@link mapray.PointCloud.Box.registerFloatVertexBuffer} など) は例外を投げる。
     * - {@link mapray.PointCloudProvider.Metadata} は読み込まずに点群を描画する。点群ごとに一度 `unsupported_feature` の警告を通知する。
     *
     * {@link mapray.GpuLayer} は WebGPU で利用できる。WebGL2 では {@link Viewer.addGpuLayer} が `unsupported_feature` の警告を通知する。
     */
    WEBGPU: "webgpu",

});

/** @hidden */
export type Backend = EnumType<typeof Backend>;


export import PoleOption = ViewerDefs.PoleOption;

export import PoleInfo = ViewerDefs.PoleInfo;


/**
 * 読み込み状況を格納する型
 */
export interface LoadStatus {
    dem_loading: number;
    img_loading: number;
    /**
     * B3D のシーンが読み込み中のタイルの数。3D Tiles のシーンは {@link tiles3d_loading} に数える。
     */
    b3d_loading: number;
    /**
     * 3D Tiles のシーンが読み込み中のタイルの数。
     *
     * tileset.json などを読み込んで初期化している間のシーンは 1 として数える。
     */
    tiles3d_loading: number;
    pc_loading: number;
    /** Pending tile requests owned by individual entities (e.g. RastermapTilesPolygon heightmap/colormap caches). */
    entity_loading: number;
    /** Number of MVT tiles currently requested by vector tiles (StyleManager). */
    vectile_loading: number;
    /**
     * 取得済みデータから GPU リソースやテクスチャを生成・更新しているエンティティの数。
     *
     * 通信完了後も描画結果の更新が続く処理を対象とする (水面の汀線マップのベイク処理など)。
     */
    entity_baking: number;
    /**
     * 読み込み中の {@link mapray.GaussianSplat} の数。3D Tiles の splat のタイルは {@link tiles3d_loading} に数える。
     *
     * @experimental
     */
    splat_loading: number;
    total_loading: number;
}



/**
 * {@link mapray.Viewer.addEventListenerForRenderingLost} に渡される情報
 *
 * どちらの理由でも描画は再開しない。
 */
export interface RenderingLostInfo {
    /** 描画できなくなった理由 */
    readonly reason: RenderingLostReason;

    /** 調査用の補足 (ブラウザのメッセージや検出の根拠) */
    readonly detail: string;
}


/**
 * 描画できなくなった理由
 *
 * @see {@link RenderingLostInfo.reason}
 */
export const RenderingLostReason = Enum({

    /**
     * ブラウザが WebGL コンテキストを破棄した (`webglcontextlost`)。
     * GPU のリセットやメモリ不足などで起きる。WebGPU のデバイスを失ったとき (`GPUDevice.lost`) もこの理由で通知する。
     */
    CONTEXT_LOST: "context_lost",

    /**
     * コンテキストは失われていない扱いのまま、GPU が描画の命令を受け付けなくなった。
     * iOS / iPadOS の Safari で GPU プロセスが描画面を確保できなくなったときに起きる。
     * ページを読み込み直しても戻らないので、Safari を完全に終了してから開き直すよう利用者に伝える。
     */
    GPU_UNRESPONSIVE: "gpu_unresponsive",
});

/** @hidden */
export type RenderingLostReason = EnumType<typeof RenderingLostReason>;



/**
 * レンダリング直後に実行する処理を表現する型です。
 * 戻り値により、処理を完了するか次のフレームでも実行するかを制御します。
 * @return 処理を引き続き実行する場合 `true` を返却する
 * @internal
 */
export type PostProcess = () => boolean;


/**
 * ピックオプション
 * 
 * {@link mapray.Viewer.pick} の引数として設定し、ピックする対象を指定する場合に使用する。
 */
export interface PickOption {
    /** 制限距離 (ray.direction の長さが単位 / pick の時はm) */
    limit?: number;

    /** pick対象外とするCategory pickWithRayでは一部Categoryのみ対象*/
    exclude_category?: Viewer.Category[];

    /**
     * 表面・裏面両方の交差判定を行う。
     * カメラが地表より下にある場合に、地表を裏面からもピックできるようにするためのオプション。
     * @default false
     * @experimental
     */
    both_sides?: boolean;


    /**
     * pick で GPU が feature を特定できなかったとき (RID の採番溢れ、feature ID の属性が無いタイルなど) に、
     * CPU のレイで b3dtile / 3D Tiles の情報 (シーンと feature ID) を補うか。
     * false でも、GPU で特定できたときはシーンと feature ID が返る。
     * @default true
     * @experimental
     */
    get_b3d_detail?: boolean;
}



/**
 * {@link mapray.B3dCollection.getRayIntersection} の戻り値
 *
 * feature ID は形式ごとに別のプロパティで返る (b3dtile は `feature_id`、
 * 3D Tiles は `tile_feature_id` と `tile_content`)。
 *
 * @internal
 */
export interface B3dRayIntersection {
    b3d_scene: B3dSceneBase;
    distance: number;
    feature_id?: [number, number];
    tile_feature_id?: number;
    tile_content?: Tiles3DContent;
}


/**
 * ピック結果
 *
 * 関数型 {@link mapray.Viewer.pick} の戻り値のオブジェクト構造である。
 * @hidden
 */
export interface PickResultBase {
    /**
     * ピックしたオブジェクトの種類
     */
    category:   Viewer.Category,

    /** ピックした位置 (GOCS) */
    position:   Vector3,

    /** ピックした位置までの距離 (ray.direction の長さが単位 / pick の時はm) */
    distance:   number,

    /**
     * ピックしたエンティティ。ピック位置にエンティティがない場合は `undefined` になります。
     */
    entity?: Entity,

    /**
     * ピックした点群。
     * ピック位置に点群がない場合は `undefined` になります。
     */
    point_cloud?: PointCloud,

    /**
     * ピックしたB3dオブジェクトのインスタンス
     * (種類が Viewer.Category.B3D_SCENE のとき、追加されるプロパティ)
     * ピック位置にB3dがない場合は `undefined` になります。
     *
     * 3D Tiles のシーンは {@link tiles3d_scene} に入る。両者が同時に入ることはない。
     */
    b3d_scene?:  B3dScene,

    /**
     * ピックした 3D Tiles シーンのインスタンス
     * (種類が Viewer.Category.TILES_3D のとき、追加されるプロパティ)
     * ピック位置に 3D Tiles がない場合は `undefined` になる。
     *
     * b3dtile のシーンは {@link b3d_scene} に入る。両者が同時に入ることはない。
     *
     * @experimental
     */
    tiles3d_scene?: Tiles3DScene,

    /** b3dtile ({@link mapray.B3dScene}) の feature ID (uint32 は 0 から 2^32 - 1 の整数値)
     * (種類が Viewer.Category.B3D_SCENE のとき、追加されるプロパティ)
     *
     * 3D Tiles の feature ID は {@link tile_feature_id} に入る。両者が同時に入ることはない。
     *
     * @internal
     * @experimental
     */
    feature_id?: [number, number],

    /**
     * 3D Tiles ({@link mapray.Tiles3DScene}) の feature ID
     * (種類が Viewer.Category.TILES_3D のとき、追加されるプロパティ)
     *
     * glTF の `_FEATURE_ID_*` / `_BATCHID` の値で、{@link tile_content} と対にして
     * {@link mapray.Tiles3DScene.setFeatureState} へそのまま渡せる。
     * b3dtile の場合は代わりに {@link feature_id} に入る。
     *
     * @experimental
     */
    tile_feature_id?: number,

    /**
     * ピックした 3D Tiles のコンテンツインスタンス
     * (種類が Viewer.Category.TILES_3D のとき、追加されるプロパティ)
     * ピック位置に 3D Tiles コンテンツがない場合は `undefined` になる。
     */
    tile_content?: Tiles3DContent,

    /**
     * ピックした VecTile オブジェクトのインスタンス
     * (種類が Viewer.Category.VECTILE のとき、追加されるプロパティ)
     * ピック位置に VecTile オブジェクトがない場合は `undefined` になります。
     */
    vectile?: {
        layer: StyleLayer;
        feature: Feature;
    },

    /**
     * ピックされたシーングラフのノード
     * (`category` が {@link Viewer.Category.NODE} のときに設定されるプロパティ)
     * ピック位置にノードが存在しない場合は `undefined` となる。
     */
    node?: Node,

    /**
     * ピックされたインスタンスのインデックス
     * (`category` が {@link Viewer.Category.NODE} であり、かつ `node` が {@link mapray.InstancedMeshNode} のときに設定されるプロパティ)
     * 直前のフレーム収集で描画されたインスタンスのうち、ヒット位置に最も近いインスタンスのインデックスが格納される。
     */
    instance_index?: number,

    /**
     * ピックした GPU レイヤー
     * (種類が Viewer.Category.GPU_LAYER のとき、追加されるプロパティ)
     *
     * @experimental
     */
    gpu_layer?: GpuLayer,

    /**
     * ピックした Gaussian splat のデータ
     * (種類が Viewer.Category.GAUSSIAN_SPLAT のとき、追加されるプロパティ)
     *
     * @experimental
     */
    gaussian_splat?: GaussianSplat,
}


/**
 * ピック結果（地面）
 */
export interface GroundPickResult extends PickResultBase {
    /** @inheritdoc */
    category: typeof Viewer.Category.GROUND;
}


/**
 * ピック結果（エンティティ）
 */
export interface EntityPickResult<T extends Entity = Entity> extends PickResultBase {
    /** @inheritdoc */
    category: typeof Viewer.Category.ENTITY;

    /** @inheritdoc */
    entity: T;
}


/**
 * ピック結果（点群）
 */
export interface PointCloudPickResult extends PickResultBase {
    /** @inheritdoc */
    category: typeof Viewer.Category.POINT_CLOUD;

    /** @inheritdoc */
    point_cloud: PointCloud;
}


/**
 * ピック結果（B3d）
 */
export interface B3dScenePickResult extends PickResultBase {
    /** @inheritdoc */
    category: typeof Viewer.Category.B3D_SCENE;

    /** @inheritdoc */
    b3d_scene?: B3dScene;

    /** @inheritdoc */
    feature_id?: [number, number];

    /** 3D Tiles 専用のプロパティなので、この種類では常に `undefined` */
    tiles3d_scene?: undefined;

    /** 3D Tiles 専用のプロパティなので、この種類では常に `undefined` */
    tile_feature_id?: undefined;

    /** 3D Tiles 専用のプロパティなので、この種類では常に `undefined` */
    tile_content?: undefined;
}


/**
 * ピック結果（3D Tiles）
 *
 * @experimental
 */
export interface Tiles3DPickResult extends PickResultBase {
    /** @inheritdoc */
    category: typeof Viewer.Category.TILES_3D;

    /** @inheritdoc */
    tiles3d_scene?: Tiles3DScene;

    /** @inheritdoc */
    tile_content?: Tiles3DContent;

    /** @inheritdoc */
    tile_feature_id?: number;

    /** b3dtile 専用のプロパティなので、この種類では常に `undefined` */
    b3d_scene?: undefined;

    /** b3dtile 専用のプロパティなので、この種類では常に `undefined` */
    feature_id?: undefined;
}


/**
 * ピック結果（ベクトルタイル）
 */
export interface VectilePickResult extends PickResultBase {
    /** @inheritdoc */
    category: typeof Viewer.Category.VECTILE,

    /** @inheritdoc */
    vectile: {
        layer: StyleLayer;
        feature: Feature;
    },
}


/**
 * ピック結果（シーングラフのノード）
 */
export interface NodePickResult extends PickResultBase {
    /** @inheritdoc */
    category: typeof Viewer.Category.NODE;

    /**
     * ヒットしたノード
     *
     * {@link mapray.InstancedMeshNode} の場合、どの LOD レベルやパーツが描画されていてもその `InstancedMeshNode` 自身が設定される。
     */
    node: Node;

    /** @inheritdoc */
    instance_index?: number;
}


/**
 * ピック結果（Gaussian splat）
 *
 * @experimental
 */
export interface GaussianSplatPickResult extends PickResultBase {
    /** @inheritdoc */
    category: typeof Viewer.Category.GAUSSIAN_SPLAT;
    /**
     * @inheritdoc
     *
     * @experimental
     */
    gaussian_splat: GaussianSplat;
}


/**
 * ピック結果（GPU レイヤー）
 *
 * @experimental
 */
export interface GpuLayerPickResult extends PickResultBase {
    /** @inheritdoc */
    category: typeof Viewer.Category.GPU_LAYER;
    /**
     * @inheritdoc
     *
     * @experimental
     */
    gpu_layer: GpuLayer;
}


/**
 * ピック結果
 */
export type PickResult = (
    GroundPickResult |
    EntityPickResult |
    PointCloudPickResult |
    B3dScenePickResult |
    Tiles3DPickResult |
    VectilePickResult |
    NodePickResult |
    GpuLayerPickResult |
    GaussianSplatPickResult
);



export import Category = ViewerDefs.Category;


export import RenderMode = ViewerDefs.RenderMode;


/**
 * 視点と地表の距離の閾値と、そのときの不透明度を格納する型
 *
 * {@link Viewer.constructor} の `options.ground_opacity` パラメータ、または
 * {@link Viewer.setGroundOpacity} に指定する値の型である。
 */
export interface GroundOpacityByDistance {

    /** 視点と地表の近距離の閾値(m) */
    near_distance: number;

    /** 視点と地表の遠距離の閾値(m) */
    far_distance: number;

    /** near_distance 以下のときの不透明度 */
    near_opacity: number;

    /** far_distance 以上のときの不透明度 */
    far_opacity: number;

}


/** マウス・Attribution開発 */
export const ContainerPosition = ContainerController.ContainerPosition;

/** ロゴ・著作権表示用コンテナ名称 */
export const _positions = ["control-top-left", "control-top-right", "control-bottom-left", "control-bottom-right"];


} // namespace Viewer


/** プロファイルのオブジェクトごとの項目を 1 段だけ合成する (どちらも無ければ undefined) */
function mergeSettings<T extends object>( base: T | undefined, overrides: T | undefined ): T | undefined
{
    if ( base === undefined && overrides === undefined ) {
        return undefined;
    }
    return { ...base, ...overrides } as T;
}

// 呼び出し側が後から書き換えても device_profile が変わらないよう、凍結した複製を持つ (既製プロファイルは凍結済みなのでそのまま)
const PROFILE_GROUP_KEYS = [ "pbr", "punctual", "shadow", "tiles3d", "b3d", "terrain", "point_cloud", "scene_graph" ] as const;

type ProfileCheck = ( value: unknown ) => "type" | "range" | null;

const oneOf = ( values: readonly unknown[] ): ProfileCheck => value => values.includes( value ) ? null : ( typeof value === typeof values[0] ? "range" : "type" );
// 数値は型のみを検証し、範囲は検証しない (適用先の setter と同じく、値はそのまま保持する)
const number: ProfileCheck = value => typeof value === "number" ? null : "type";
const withoutOff = ( values: Record<string, string> ): string[] => Object.values( values ).filter( value => value !== "off" );

// 型および列挙値の検証を適用前に一括で行う (途中で例外を送出すると一部のみが適用されてしまうため)。
// Scene などとは循環 import になるため、テーブルはモジュール読み込み時ではなく初回検証時に生成する
let profile_checks: Record<string, ProfileCheck | Record<string, ProfileCheck>> | undefined;

function getProfileChecks(): Record<string, ProfileCheck | Record<string, ProfileCheck>>
{
    return profile_checks ??= { ...profileFieldChecks(), ...profileGroupChecks() };
}

const profileFieldChecks = (): Record<string, ProfileCheck> => ( {
    pixel_ratio:  number,
    atmosphere:   oneOf( Object.values( Atmosphere.Quality ) ),
    post_process: oneOf( Object.values( RenderEffects.PostProcessQuality ) ),
    water:        oneOf( Object.values( WaterPolygonEntityVisualizer.Quality ) ),
    cloud:        oneOf( [ "low", "medium", "high" ] ),
} );

const profileGroupChecks = (): Record<typeof PROFILE_GROUP_KEYS[number], Record<string, ProfileCheck>> => ( {
    pbr:         { quality: oneOf( withoutOff( Scene.PbrQuality ) ), env_map_stride: oneOf( [ 1, 4, 16 ] ) },
    punctual:    { distance: number },
    shadow:      { quality: oneOf( withoutOff( LightShadow.QualityPreset ) ), resolution: number },
    tiles3d:     { sse_threshold: number, max_texture_size: number, max_cache_bytes: number, max_content_bytes: number, loader_threads: number },
    b3d:         { lod_factor: number },
    terrain:     { omega_limit: number, dots_per_pixel: number },
    point_cloud: { points_per_pixel: number },
    scene_graph: { lod_factor: number },
} );

/**
 * プロファイルの形と値を確かめる。complete が true なら全項目を要求する。undefined の項目は無いものとして扱う
 */
function assertProfile( profile: unknown, complete: boolean ): void
{
    const assertObject = ( value: unknown, name: string ): Record<string, unknown> => {
        if ( typeof value !== "object" || value === null || Array.isArray( value ) ) {
            throw new TypeError( `${name} must be an object, not ${value === null ? "null" : Array.isArray( value ) ? "an array" : typeof value}` );
        }
        return value as Record<string, unknown>;
    };
    const assertFields = ( object: Record<string, unknown>, checks: Record<string, ProfileCheck | Record<string, ProfileCheck>>, name: string ): void => {
        for ( const key of Object.keys( object ) ) {
            if ( !( key in checks ) ) {
                throw new TypeError( `${name}.${key} is not a DeviceProfile field` );
            }
        }
        for ( const [ key, check ] of Object.entries( checks ) ) {
            const value = object[key];
            if ( value === undefined ) {
                if ( complete ) throw new TypeError( `${name}.${key} is required` );
                continue;
            }
            if ( typeof check === "function" ) {
                const error = check( value );
                if ( error === "type" ) throw new TypeError( `${name}.${key} has the wrong type: ${String( value )}` );
                if ( error === "range" ) throw new RangeError( `${name}.${key} is out of range: ${String( value )}` );
            }
            else {
                assertFields( assertObject( value, `${name}.${key}` ), check, `${name}.${key}` );
            }
        }
    };
    assertFields( assertObject( profile, "DeviceProfile" ), getProfileChecks(), "DeviceProfile" );
}


/** 値が undefined の項目を除いた複製 (オブジェクトごとの項目も 1 段だけ) */
function withoutUndefined( profile: DeviceProfile.ProfileOverride ): DeviceProfile.ProfileOverride
{
    const copy: Record<string, unknown> = {};
    for ( const [ key, value ] of Object.entries( profile ) ) {
        if ( value === undefined ) continue;
        copy[key] = ( typeof value === "object" && value !== null )
            ? Object.fromEntries( Object.entries( value ).filter( ( [ , v ] ) => v !== undefined ) )
            : value;
    }
    return copy as DeviceProfile.ProfileOverride;
}

function freezeProfileCopy( profile: DeviceProfile.ProfileOverride ): DeviceProfile.ProfileOverride
{
    const frozen = Object.isFrozen( profile ) && PROFILE_GROUP_KEYS.every( key => profile[key] === undefined || Object.isFrozen( profile[key] ) );
    if ( frozen ) {
        return profile;
    }

    const copy = { ...profile };
    for ( const key of PROFILE_GROUP_KEYS ) {
        const value = copy[key];
        if ( value ) {
            Object.freeze( copy[key] = { ...value } as any );
        }
    }
    return Object.freeze( copy );
}


// namespace Viewer の評価より後に置く (前に置くと Viewer.Backend がまだ無い)
const DEVICE_BACKEND_OF: ReadonlyMap<Viewer.Backend, Device.Backend> = new Map( [
    [ Viewer.Backend.WEBGL2, Device.Backend.WEBGL2 ],
    [ Viewer.Backend.WEBGPU, Device.Backend.WEBGPU ],
] );



export default Viewer;
