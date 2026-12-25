import GeoMath, { Vector2, Vector4, Matrix } from "./GeoMath";
import Globe from "./Globe";
import GLEnv from "./GLEnv";
import TileTextureCache from "./TileTextureCache";
import Entity from "./Entity";
import Scene from "./Scene";
import Camera from "./Camera";
import FlakeCollector from "./FlakeCollector";
import DrawPass from "./DrawPass";
import StageUniforms from "./StageUniforms";
import { FlakeDrawSource, PrimitiveDrawSource, RenderableDrawSource, PointsDrawSource } from "./DrawSources";
import FlakeMesh from "./FlakeMesh";
import type EntityMaterial from "./EntityMaterial";
import ModelMaterial from "./ModelMaterial";
import type { Renderable, PipelineCheckPart } from "./MeshNode";
import LightShadow from "./LightShadow";
import Material from "./Material";
import * as AtmosphereLighting from "./AtmosphereLighting";
import SurfaceMaterial from "./SurfaceMaterial";
import WireframeMaterial from "./WireframeMaterial";
import PointCloudBoxCollector from "./PointCloudBoxCollector";
import PointCloud from "./PointCloud";
import PointCloudCollection from "./PointCloudCollection";
import PointCloudComputeEncoder from "./PointCloudComputeEncoder";
import PointCloudComputePipeline from "./PointCloudComputePipeline";
import PointCloudComputeRaster from "./PointCloudComputeRaster";
import type PointCloudMaterial from "./PointCloudMaterial";
import type Viewer from "./Viewer";
import * as ViewerDefs from "./ViewerDefs";
import PickTool from "./PickTool";
import Primitive from "./Primitive";
import FlakeRenderObject from "./FlakeRenderObject";
import RenderFlake from "./RenderFlake";
import DebugStats, { type WritableDebugStats } from "./DebugStats";
import PerformanceMonitor from "./PerformanceMonitor";
import FlakeMaterial from "./FlakeMaterial";
import DemBinary from "./DemBinary";
import FrameBuffer from "./FrameBuffer";
import SnapshotPipeline from "./SnapshotPipeline";
import type WebGPUDevice from "./gpu/webgpu/WebGPUDevice";
import type WebGPURenderPassEncoder from "./gpu/webgpu/WebGPURenderPassEncoder";
import type WebGPUComputePassEncoder from "./gpu/webgpu/WebGPUComputePassEncoder";
import TextureFormat from "./gpu/TextureFormat";
import GpuLayer from "./GpuLayer";
import GaussianSplat from "./splat/GaussianSplat";
import SplatRenderer from "./splat/SplatRenderer";
import type { SplatSource } from "./splat/SplatSource";
import type TileSplat from "./3dtiles/TileSplat";
import { MaprayError, LogCode, LogLevel, LogSource, markOnce } from "./MaprayError";
import type GpuTexture from "./gpu/GpuTexture";
import Device from "./gpu/Device";
import ExtrasState from "./ExtrasState";
import RenderPass from "./gpu/RenderPass";
import type RenderPipeline from "./gpu/RenderPipeline";
import RenderState from "./gpu/RenderState";
import type GpuBuffer from "./gpu/GpuBuffer";
import AltitudeMode from "./AltitudeMode";
import { LayerFeature } from "./vectile/style_layer";



/**
 * 地表に沿うエンティティのレンダーステート。
 * WebGL を直接呼び出す `draw_clamped_entities` と `_draw_anchor_entites_on_flake` に揃える。
 * 深度関数、カリング、ブレンド式はフレーム初期化時の既定値を使う。
 */
const CLAMP_STATE = ( () => {
    // 地表の深度を保持し、同じ深度でもポリゴンが地表に隠れないようオフセットを設定する。
    const clamp = ( blend: RenderState.Blend | null ) =>
        new RenderState( { blend, depth_write: false, depth_bias: -8, depth_bias_slope_scale: -8 } );

    // 地表そのものとして描くもの (draws_as_ground_surface)。深度を書き、オフセットを掛けない
    const surface = ( blend: RenderState.Blend | null ) =>
        new RenderState( { blend } );

    // 地表テクスチャへベイクする側。深度テストを切り、両面を描く
    const bake = ( blend: RenderState.Blend | null ) =>
        new RenderState( { blend, depth_test: false, depth_write: false, depth_bias: -8, depth_bias_slope_scale: -8,
                           cull: RenderState.CullMode.NONE } );

    // 地表断片に沿うアンカーは、地表に隠れないよう深度テストを無効にする。
    const anchor = ( blend: RenderState.Blend | null ) =>
        new RenderState( { blend, depth_test: false, depth_write: false } );

    return {
        opaque:              clamp( null ),
        translucent:         clamp( RenderState.ALPHA_BLEND ),
        surface_opaque:      surface( null ),
        surface_translucent: surface( RenderState.ALPHA_BLEND ),
        bake_opaque:         bake( null ),
        bake_translucent:    bake( RenderState.ALPHA_BLEND ),
        anchor_opaque:       anchor( null ),
        anchor_translucent:  anchor( RenderState.ALPHA_BLEND ),
    };
} )();


/**
 * `state` に、モデルと水面のマーク (`Scene.SCENE_REFERRED_STENCIL_BIT`) が立つピクセルを塗らないステンシルを追加する
 *
 * `Scene` とは互いに import しているので、表を作るときには参照できない。最初に使うときに作る。
 */
function maskSceneReferred( state: RenderState ): RenderState
{
    let masked = scene_referred_masked.get( state );
    if ( masked === undefined ) {
        const keep = {
            compare:       RenderState.CompareFunc.EQUAL,
            fail_op:       RenderState.StencilOp.KEEP,
            depth_fail_op: RenderState.StencilOp.KEEP,
            pass_op:       RenderState.StencilOp.KEEP,
        };
        masked = state.with( { stencil: { front: keep, back: keep, reference: 0,
                                          read_mask: Scene.SCENE_REFERRED_STENCIL_BIT } } );
        scene_referred_masked.set( state, masked );
    }
    return masked;
}

const scene_referred_masked = new Map<RenderState, RenderState>();


/** RenderStage._submit_entity_draw が積む描画の種別。 */
const EntityDraw = {
    /** 地表に張り付く NORMAL エンティティ */
    CLAMPED_NORMAL: 0,
    /** ベクトルタイル・BAKE エンティティ・モデルシーン */
    ANNOTATIONS: 1,
} as const;
type EntityDraw = typeof EntityDraw[keyof typeof EntityDraw];


/** 失敗をログに出すときの、{@link GpuLayer} のコールバックの名前 ({@link Viewer.logGpuLayerFailure}) */
type GpuLayerCallback = "GpuLayer.onCompute()" | "GpuLayer.onDraw()";

import { RESERVED_RID } from "./PickFeatureId";

import Node from "./Node";
import PunctualGrid from "./PunctualGrid";
import FrameTextures from "./FrameTextures";
// pick 対象タイルの型。型のみの import なので実行時の循環参照は作らない。
import type B3dScene from "./B3dScene";
import type B3dSceneBase from "./B3dSceneBase";
import type Tiles3DScene from "./3dtiles/Tiles3DScene";
import type Tiles3DContent from "./3dtiles/Tiles3DContent";


/**
 * {@link RenderStage.registerPickTile} にタイルを登録するシーンの型
 *
 * @internal
 */
export type PickTileScene = B3dScene | Tiles3DScene;


/**
 * タイル単位に rid を採番できないときの予約 rid (カテゴリだけを伝える)。
 */
function _fallbackRid( scene: PickTileScene ): number
{
    return scene.pick_category === ViewerDefs.Category.TILES_3D ?
           RESERVED_RID.TILES_3D : RESERVED_RID.B3D_SCENE;
}


const faced_states = new WeakMap<RenderState, RenderState[]>();


/** マテリアルのディスクリプタの未設定のフィールドを、メッシュとインスタンスの並びで埋める */
function renderableOption( part: PipelineCheckPart, declared: RenderPipeline.Option ): RenderPipeline.Option
{
    const option = part.mesh.resolveOption( declared );
    return part.instance_buffer ? part.instance_buffer.resolveOption( option ) : option;
}


/**
 * 鏡像 (巻き順が時計回り) と両面 (裏面を除かない) を重ねたレンダーステート
 *
 * 描画ごとに作るとディスクリプタのキャッシュ (レンダーステートの同一性でルックアップする) が外れるので、元の状態ごとに覚える。
 *
 * @internal
 */
export function facedState( base: RenderState, mirrored: boolean, double_sided: boolean ): RenderState
{
    if ( !mirrored && !double_sided ) return base;
    let made = faced_states.get( base );
    if ( made === undefined ) {
        made = [];
        faced_states.set( base, made );
    }
    const k = ( mirrored ? 1 : 0 ) + ( double_sided ? 2 : 0 );
    return made[k] ??= base.with( { front_face: mirrored ? RenderState.FrontFace.CW : base.front_face,
                                    cull:       double_sided ? RenderState.CullMode.NONE : base.cull } );
}


/**
 * 地表のレンダーステート
 *
 * 一番下の地表 (不透明・透過処理中) とレイヤーの 3 通り × 裏面表示の有無。ブレンドはフレームバッファのα値を変えない組み合わせ。
 */
const GROUND_STATE = ( () => {
    const set = ( cull: RenderState.CullMode ) => {
        const make = ( blend: RenderState.Blend | null, depth_write: boolean ) =>
            new RenderState( { blend, depth_write, cull,
                               depth_func: RenderState.CompareFunc.LESS_EQUAL } );
        return {
            /** 一番下の不透明地表 */
            opaque:      make( null, true ),
            /** 一番下の地表 (地表の透過処理中) */
            translucent: make( RenderState.ALPHA_BLEND, true ),
            /** レイヤーの地表。深度は書かない */
            layer:       make( RenderState.ALPHA_BLEND, false ),
        };
    };
    return { front: set( RenderState.CullMode.BACK ),
             both:  set( RenderState.CullMode.NONE ) };
} )();


/**
 * B3D の建物のレンダーステート。ブレンドなし・深度を書く・バックフェースカリング
 *
 * @internal
 */
export const B3D_STATE = new RenderState( {} );


/**
 * 1フレーム分のレンダリングを実行
 *
 * {@link Viewer} インスタンスはフレーム毎にこのクラスのインスタンスを生成
 * してレンダリングを実行する。
 *
 * 点群のマテリアルの継承に使う ({@link mapray.PointCloudMaterial})。
 * @experimental
 */

/**
 * ピックのステージが {@link RenderStage._render} で作り直しても、本描画の値を残す Viewer の診断値
 * (`skipped_draw_targets` はピックの分も載せる約束なので含めない)
 */
const PICK_PRESERVED_COUNTS = [
    "entity_draw_counts", "clamped_draw_counts", "clamped_bake_draw_counts", "vectile_draw_counts",
    "point_cloud_draw_counts", "point_cloud_compute_counts", "point_cloud_reprojection_counts",
    "point_cloud_point_count", "b3d_draw_counts", "extras_draw_counts",
] as const;


abstract class RenderStage {

    protected _viewer: Viewer;

    protected _glenv: GLEnv;

    protected _camera: Camera;

    /**
     * ビューポートの水平ピクセル数
     *
     * @internal
     */
    public readonly _width: number;

    /**
     * ビューポートの垂直ピクセル数
     *
     * @internal
     */
    public readonly _height: number;

    protected _rendering_cancel: boolean;

    // カメラ情報
    private _volume_planes: Vector4[];

    private _pixel_step: number;

    // モデルシーン
    protected _scene: Scene;

    protected _globe: Globe;

    // リソースキャッシュ
    protected _tile_texture_cache: TileTextureCache;

    protected _point_cloud_collection: PointCloudCollection;

    // デバッグ統計
    protected _debug_stats?: DebugStats;

    /**
     * 性能計測。
     *
     * `scene.*` のラベルを張るのは基底の `_render()` なので、それを共有する
     * {@link PickRenderStage} では設定しない (pick のパスの値が `scene.*` に
     * 混ざる)。
     *
     * @internal
     */
    protected _perf_monitor?: PerformanceMonitor;

    protected _flake_material!: FlakeMaterial;

    // 地形
    protected _flake_list: RenderFlake[];

    public readonly _view_to_clip: Matrix;  // 互換性のため名前は変更しない

    protected _gocs_to_view: Matrix;

    protected _gocs_to_clip: Matrix;

    protected _view_to_gocs: Matrix;

    /** {@link _gpuLayerPass} が描画先のパスごとに作った、1 枚目の色と深度だけのパス */
    private readonly _gpu_layer_passes = new WeakMap<RenderPass, RenderPass>();

    /** {@link GpuLayer.FrameState} へ渡す行列のコピー (view_to_gocs・gocs_to_view・view_to_clip・gocs_to_clip の順) */
    private readonly _gpu_layer_matrices: Matrix[] = [ GeoMath.createMatrix(), GeoMath.createMatrix(), GeoMath.createMatrix(), GeoMath.createMatrix() ];

    // 半透明化モード
    private _translucent_mode: boolean;
    private _translucent_alpha: number;

    private _tmp_tile_cache1: unknown[] = [];
    private _tmp_tile_cache2: unknown[] = [];

    /** @internal */
    protected _frame_buffer: FrameBuffer | null;

    /** @internal */
    protected _frame_buffer_ground: FrameBuffer;
    /** @internal */
    protected _frame_buffer_structure: FrameBuffer;
    /** @internal */
    protected _frame_buffer_ground_and_structure: FrameBuffer;

    /** 描き終えた不透明シーンのコピー。このフレームでコピーした先で、{@link captureSceneSnapshot} がコピー元の形式で選ぶ。 */
    private _frame_buffer_snapshot: FrameBuffer;
    private _frame_buffer_snapshot_hdr: FrameBuffer;
    private _frame_buffer_snapshot_ldr: FrameBuffer;
    private _snapshot_taken: boolean = false;

    /**
     * トーンマップ後のエンティティ描画先 ({@link flushEntityDraws} の実行中だけ有効)。
     * スナップショットのコピー元として保持する。
     */
    private _entity_draw_target: FrameBuffer | null = null;

    protected normal_list: RenderStage.ClampEntityData[] = [];
    protected bake_list: RenderStage.ClampEntityData[] = [];
    protected stencil_bake_list: RenderStage.ClampEntityData[] = [];

    /**
     * structure FBO パスの実行中か (このパスは常に非グリッドで描く)。
     * @internal
     */
    protected _structure_fbo_active: boolean = false;

    /**
     * エンティティ描画をトーンマップ後まで遅らせるフレームか。
     * _render() が HDR パイプラインの状態を見て決める。
     */
    private _defer_entity_draws: boolean = false;

    /**
     * このフレームで {@link Scene.drawPbrMeshes} を通したか。`_draw_entity` が二重描画を避ける。
     * @internal
     */
    protected _pbr_meshes_drawn: boolean = false;

    /** このフレームの splat をまだ描いていないか */
    private _splats_pending: boolean = false;


    /** トーンマップ後の LDR FBO へ描いている最中か ({@link flushEntityDraws} の実行中)。 */
    private _post_tonemap_draws: boolean = false;

    /**
     * 遅延したエンティティ描画 ({@link EntityDraw} の値)。flushEntityDraws() が順に実行する。
     * 描画をクロージャで積むと毎フレーム確保になるので、種別と引数 (下の 2 つ) で持つ。
     */
    private _entity_draw_queue: EntityDraw[] = [];
    private _clamped_normal_subset: "all" | "other" = "all";
    private _entity_draw_vis_entity: boolean = false;
    private readonly _draw_anchor_entities_fn = () => this._draw_anchor_entites_on_flake( this );

    /** エンティティのパス。区間の中で最初に積む描画が開き、生の GL の前で閉じる */
    private readonly _entity_pass: DrawPass<ViewerDefs.DrawCounts>;

    /** 地表のパス */
    private readonly _ground_pass: DrawPass;

    /** 空・天体 (extras) のパス */
    private readonly _extras_pass: DrawPass;

    /** 描画命令の記録先。描画方法ごとに一つを再利用する。 */
    private readonly _flake_draw     = new FlakeDrawSource();
    private readonly _primitive_draw = new PrimitiveDrawSource();
    private readonly _renderable_draw = new RenderableDrawSource();

    private readonly _points_draw    = new PointsDrawSource();

    /** エンコーダへ直に描くパス (WebGPU)。描画中の色と深度のコピーと、GPU レイヤーの描画が使う */
    private readonly _direct_pass: DrawPass;

    /** 点群のパス。{@link _withPointCloudPass} の中で最初の描画が開き、GL を直接呼ぶ描画の前で閉じる */
    private readonly _point_cloud_pass: DrawPass;

    private readonly _splat_timer: SplatRenderer.Timer = {
        begin: label => this._gpuBegin( label ),
        end:   label => this._gpuEnd( label ),
    };

    /** 影のマップのカスケード 1 層へキャスタの深度を書き込むパス。{@link runShadowCascade} が開閉する */
    private readonly _shadow_pass: DrawPass;

    /** `ldr_output` が偽のときと真のときの、ステージごとの uniform ブロックの値の表 */
    private readonly _stage_uniforms: readonly [ StageUniforms, StageUniforms ];

    /** {@link shadow_light_view_proj} の中身 */
    private readonly _shadow_light_view_proj: Matrix = GeoMath.createMatrix();


    /** このパスが compute ラスタへ回す積み。compute を使わないパスでは `null` */
    private _point_cloud_raster: PointCloudComputeRaster | null = null;

    private _point_cloud_compute: PointCloudComputeEncoder | null = null;

    /** このステージが描かなかった描画対象の名前。{@link noteSkippedTarget} が足す */
    private readonly _skipped: string[] = [];

    /**
     * ディスクリプタでまだ描けなかった ({@link Material.isPipelineReady}) 描画の数。呼び手が 0 に戻して数える
     *
     * @internal
     */
    num_unready_draws = 0;

    /**
     * @param viewer      所有者である Viewer
     * @param camera      カメラ
     * @param renderInfo  レンダリング領域
     */
    protected constructor( viewer: Viewer, camera:Camera, renderInfo: Camera.RenderInfo )
    {
        this._viewer = viewer;
        this._glenv  = viewer.glenv;
        this._entity_pass          = new DrawPass( this._glenv, this );
        this._ground_pass          = new DrawPass( this._glenv, this );
        this._extras_pass          = new DrawPass( this._glenv, this );
        this._point_cloud_pass     = new DrawPass( this._glenv, this );
        this._direct_pass          = new DrawPass( this._glenv );
        this._shadow_pass          = new DrawPass( this._glenv, this, LightShadow.CASTER_PASS );
        this._stage_uniforms       = [ new StageUniforms( this, false ), new StageUniforms( this, true ) ];
        this._camera = camera;

        this._width = camera.canvas_size.width;
        this._height = camera.canvas_size.height;

        this._scene = viewer.scene;

        this._globe                  = viewer.globe;
        this._tile_texture_cache     = viewer.tile_texture_cache;
        this._point_cloud_collection = viewer.point_cloud_collection;

        this._translucent_mode = false;
        this._translucent_alpha = viewer.anchor_alpha;

        this._debug_stats = viewer.debug_stats;

        this._flake_list = [];

        this._frame_buffer = null;

        this._frame_buffer_ground = this._scene.frame_buffer_for_ground_texture as FrameBuffer;
        this._frame_buffer_structure = this._scene.frame_buffer_for_structure_texture as FrameBuffer;
        this._frame_buffer_ground_and_structure = this._scene.frame_buffer_for_ground_and_structure_texture as FrameBuffer;
        this._frame_buffer_snapshot_hdr = this._scene.frame_buffer_for_scene_snapshot_hdr as FrameBuffer;
        this._frame_buffer_snapshot_ldr = this._scene.frame_buffer_for_scene_snapshot_ldr as FrameBuffer;
        this._frame_buffer_snapshot = this._frame_buffer_snapshot_ldr;

        if ( this._width === 0 || this._height === 0 ) {
            // ピクセルがないのでレンダリングを省略
            this._rendering_cancel = true;

            this._view_to_gocs = RenderStage.IDENTITY;
            this._gocs_to_view = RenderStage.IDENTITY;
            this._view_to_clip = RenderStage.IDENTITY;
            this._gocs_to_clip = RenderStage.IDENTITY;

            this._pixel_step = 0;
            this._volume_planes = [];
            return;
        }

        this._rendering_cancel = false;

        const { view_to_gocs,
                gocs_to_view,
                view_to_clip,
                gocs_to_clip } = RenderStage._createBasicMatrices( renderInfo, camera );

        this._view_to_gocs = view_to_gocs;
        this._gocs_to_view = gocs_to_view;
        this._view_to_clip = view_to_clip;
        this._gocs_to_clip = gocs_to_clip;

        this._volume_planes = renderInfo.volume_planes;  // 視体積の平面ベクトル配列 (視点空間)
        this._pixel_step    = renderInfo.pixel_step;     // ピクセルの変化量 (視点空間)

        const material_cache = viewer.material_cache;
        material_cache.surface_material                   ??= new SurfaceMaterial( viewer );
        material_cache.wireframe_material                 ??= new WireframeMaterial( viewer );
        material_cache.surface_pick_material              ??= new SurfaceMaterial( viewer, { ridMaterial: true } );
        material_cache.surface_ground_space_material      ??= new SurfaceMaterial( viewer, { atmosphereFromSpaceMaterial: true } );
        material_cache.surface_ground_atmosphere_material ??= new SurfaceMaterial( viewer, { atmosphereMaterial: true } );
    }

    /** @internal */
    get viewer(): Viewer
    {
        return this._viewer;
    }


    /** @internal */
    get glenv(): GLEnv
    {
        return this._glenv;
    }


    /** @internal */
    get camera(): Camera
    {
        return this._camera;
    }


    /** @internal */
    get width(): number
    {
        return this._width;
    }


    /** @internal */
    get height(): number
    {
        return this._height;
    }


    /** @internal */
    get pixel_step(): number
    {
        return this._pixel_step;
    }


    /** @internal */
    get gocs_to_clip(): Matrix
    {
        return this._gocs_to_clip;
    }


    /**
     * 直近に {@link runShadowCascade} が開いたカスケードの、GOCS から光源のクリップ座標への変換行列
     *
     * 影のキャスタの深度のマテリアルとカリングが読む。
     *
     * @internal
     */
    get shadow_light_view_proj(): Readonly<Matrix>
    {
        return this._shadow_light_view_proj;
    }


    /** @internal */
    get flake_list(): RenderFlake[]
    {
        return this._flake_list;
    }


    /**
     * 視点座標系から GOCS へ座標変換するための行列
     */
    get view_to_gocs(): Matrix
    {
        return this._view_to_gocs;
    }


    /**
     * GOCS から視点座標系へ座標変換するための行列
     */
    get gocs_to_view(): Matrix
    {
        return this._gocs_to_view;
    }

    /**
     * 地表の深度テクスチャ
     *
     * @internal
     */
    get ground_depth_texture(): GpuTexture | null
    {
        return this._frame_buffer_ground.depthTexture();
    }


    /**
     * 描き終えた不透明シーンのコピー。このフレームでまだ取っていなければ null。
     *
     * {@link Entity.needs_scene_snapshot} を返すエンティティ (水面) が、画面空間反射・
     * 屈折・水深のために読む。コピーする時点は「そのエンティティより前の不透明物を描き終えた
     * ところ」なので、地形・B3D・点群・他のエンティティが色と深度の両方に入っている。
     *
     * color はコピー元と同じ形式。HDR パス (RGBA16F) なら線形のシーン輝度、表示色の
     * バッファ (LDR 直描画のキャンバス、RGBA8) なら表示色。読む側は {@link ldr_output}
     * で区別する (水面は u_ldr_output で tonemap の逆写像を掛けるかを決める)。
     *
     * @internal
     */
    get scene_snapshot(): RenderStage.SceneSnapshot | null
    {
        if ( !this._snapshot_taken ) {
            return null;
        }
        const depth = this._frame_buffer_snapshot.depthAttachment();
        const color = this._frame_buffer_snapshot.colorAttachment();
        if ( depth === null || color === null ) return null;
        return { depth, color };
    }


    /**
     * 描き終えた不透明シーンを {@link scene_snapshot} へコピーする。
     *
     * 1 フレームに 1 回だけコピーする。呼び出し側 (Scene.draw)
     * が、スナップショットを読む最初のプリミティブの直前で呼ぶ。読む面が見えて
     * いないフレームは呼ばれないので、コピーの費用も掛からない。
     *
     * @internal
     */
    captureSceneSnapshot(): void
    {
        if ( this._snapshot_taken || this.getRenderTarget() !== RenderStage.RenderTarget.SCENE ) {
            return;
        }
        // 地表の透過処理中は写さない。この経路は地表を 2 度描いて重ねるので、
        // コピーを取れる時点にはまだ地形が入っておらず、映り込みが地形抜きになる。
        // コピーが無ければ読む側 (水面) が反射と深度吸光を自分で切る。
        if ( this._viewer.getGroundOpacity() !== 1.0 ) {
            return;
        }

        // マルチサンプルのコピー元からの解決はフォーマットの一致を要求するので、コピー元と同じフォーマットの 1 枚へコピーする。
        this._frame_buffer_snapshot = this.ldr_output ? this._frame_buffer_snapshot_ldr
                                                      : this._frame_buffer_snapshot_hdr;
        // HDR ↔ LDR を切り替えると、使わなくなった側の全画面バッファがリサイズまで残る。
        // 未確保なら何もせず、要るようになればコピーの前に確保し直す。
        ( this.ldr_output ? this._frame_buffer_snapshot_hdr : this._frame_buffer_snapshot_ldr ).dispose();
        this._gpuBegin( "scene.framebuffer.snapshot" );
        this._snapshot_taken = this._copySceneTargets( this._frame_buffer_snapshot, true );
        this._gpuEnd( "scene.framebuffer.snapshot" );
        if ( this._snapshot_taken ) this._registerSceneSnapshot();
    }


    /** コピーの色と深度を、読めるアタッチメントだけ {@link frame_textures} へ登録する */
    private _registerSceneSnapshot(): void
    {
        const frame = this.frame_textures;
        const color = this._frame_buffer_snapshot.colorTexture();
        const depth = this._frame_buffer_snapshot.depthTexture();
        if ( color !== null ) frame.set( "scene_snapshot",       color );
        if ( depth !== null ) frame.set( "scene_snapshot_depth", depth );
    }


    /**
     * 現在描画中のフレームバッファのカラーと深度。未バインドならキャンバスが描画先となる。
     *
     * @param read_color - カラーを読むか ({@link Device.canvasTextures})
     */
    private _sceneDrawTextures( read_color: boolean ): { color: GpuTexture | null, depth: GpuTexture | null }
    {
        const active = FrameBuffer.getActiveFrameBuffer();
        return active
            ? { color: active.colorAttachment( 0 ), depth: active.depthAttachment() }
            : this._glenv.device.canvasTextures( read_color );
    }


    /**
     * 描画中の深度を、`color` なら色も `target` へコピーする
     *
     * コピー元は開いているエンティティのパスの描画先。そのパスは閉じ、次の描画が開き直す。
     * WebGPU は `depth24plus` とマルチサンプルの元をコピーできないので、{@link SnapshotPipeline} で描く。
     *
     * @param target - コピー先
     * @param color  - 色もコピーするか。`false` なら `target` は深度だけを持つ描画先
     * @param depth_farthest - 深度だけをマルチサンプルの元からコピーするとき、サンプルの平均ではなく最も奥の値にするか
     *
     * @return コピーしたか。描画でコピーするときは、描画先がコピーするアタッチメントを持たなければコピーしない
     */
    private _copySceneTargets( target: RenderStage.CopyTarget, color: boolean, depth_farthest: boolean = false ): boolean
    {
        const device = this._glenv.device;
        if ( device.features.has( Device.Feature.MULTISAMPLE_COPY ) ) {
            this._closeEntityPass();
            device.copyTargets( this.render_targets, target.targets, 0, 0, target.width, target.height,
                                { color, depth: true } );
            return true;
        }

        const textures = this._sceneDrawTextures( color );
        const depth    = textures.depth;
        const source   = color ? textures.color : null;
        if ( depth === null || ( color && source === null ) ) return false;

        const variant = source !== null ? { color_msaa: source.sample_count > 1, depth_msaa: depth.sample_count > 1 }
                                        : { color_msaa: false, depth_msaa: depth.sample_count > 1, depth_only: true, depth_farthest };
        const layout  = SnapshotPipeline.bindings( variant );
        const option  = SnapshotPipeline.optionFor( target.render_pass, variant );
        const resources = source !== null ? { u_scene_color: source, u_scene_depth: depth } : { u_scene_depth: depth };

        this._closeEntityPass();
        this._direct_pass.run( target.render_pass, target.targets, encoder => {
            encoder.setPipeline( device.getPipeline( option ) );
            encoder.setBindGroup( layout.group, device.getBindGroup( layout, resources ) );
            encoder.draw( 3 );
        } );
        return true;
    }


    /**
     * 描画中の深度を `target` へコピーする。マルチサンプルなら、画素ごとに最も奥のサンプルの値にする
     *
     * @param target - 深度だけを持つ描画先
     *
     * @return コピーしたか。描画先が深度を持たなければコピーしない
     *
     * @internal
     */
    copySceneDepth( target: RenderStage.CopyTarget ): boolean
    {
        return this._copySceneTargets( target, false, true );
    }


    /**
     * 透過マテリアル (KHR_materials_transmission) がコピーを粗さに応じてぼかしてサンプルできるようミップマップを生成する。
     *
     * ミップを読むかはバインドするサンプラが決める。透過マテリアルはミップを補間するサンプラで読み、水面はコピー自身の
     * サンプリングの設定 (ミップを使わない) で読む。コピーが無いフレームは何もしない。
     * @internal
     */
    beginSnapshotMipmaps(): void
    {
        const texture = this._snapshot_taken ? this._frame_buffer_snapshot.colorTexture() : null;
        if ( texture === null ) return;
        // 積んだ描画より前に作らないよう、エンティティのパスを閉じる
        this._closeEntityPass();
        this._gpuBegin( "scene.framebuffer.snapshot.mipmaps" );
        texture.generateMipmaps();
        this._gpuEnd( "scene.framebuffer.snapshot.mipmaps" );
    }


    /** このフレームで不透明シーンのコピーを取得したか (マテリアルが描画ごとに参照する。{@link scene_snapshot} は確保を伴う) @internal */
    get has_scene_snapshot(): boolean
    {
        return this._snapshot_taken;
    }


    /**
     * 構造物の深度テクスチャ
     *
     * @internal
     */
    get structure_depth_texture(): GpuTexture | null
    {
        return this._frame_buffer_structure.depthTexture();
    }

    /**
     * 地表と構造物の深度テクスチャ
     *
     * @internal
     */
    get ground_and_structure_depth_texture(): GpuTexture | null
    {
        return this._frame_buffer_ground_and_structure.depthTexture();
    }


    /**
     * 視体積の平面ベクトル配列 (視点空間)
     */
    getVolumePlanes(): Vector4[]
    {
        return this._volume_planes;
    }

    /**
     * 半透明化モードを取得。エンティティモデルを半透明化して描画する。
     * Sceneがエンティティへ"半透明化モード"を伝達するのに用いる。
     * @see mapray.Entity#anchor_mode
     */
    getTranslucentMode(): boolean {
        return this._translucent_mode;
    }

    /**
     * 半透明化モードを設定。
     *
     * @see getTranslucentMode()
     */
    setTranslucentMode( translucent_mode: boolean ): void {
        this._translucent_mode = translucent_mode;
    }

    getTranslucentAlpha(): number
    {
        return this._translucent_alpha;
    }

    setTranslucentAlpha( translucent_alpha: number ): void
    {
        this._translucent_alpha = translucent_alpha;
    }

    /**
     */
    private static _createBasicMatrices( renderInfo: Camera.RenderInfo,
                                         camera:     Camera )
    {
        const view_to_gocs = camera.view_to_gocs;

        const gocs_to_view = GeoMath.createMatrix();
        GeoMath.inverse_A( view_to_gocs, gocs_to_view );

        const view_to_clip = renderInfo.view_to_clip;

        const gocs_to_clip = GeoMath.createMatrix();
        GeoMath.mul_PzA( view_to_clip, gocs_to_view, gocs_to_clip );

        return {
            view_to_gocs,
            gocs_to_view,
            view_to_clip,
            gocs_to_clip,
        }
    }


    /**
     */
    abstract getRenderTarget(): RenderStage.RenderTarget;


    /**
     * この stage の最終出力が LDR (sRGB) かどうか。
     *
     * canvas 直描画 (HDR パイプラインを張らないフレーム。条件は HDRPipelineDecision.decideHDRPipeline)
     * とトーンマップ後の描画のときに true。各マテリアルは u_ldr_output のバインドに
     * この値を使い、自分で判定しない。中間 FBO へ描く stage は、消費側シェーダーが
     * linear 入力を前提とするため常に false。
     * @internal
     */
    get ldr_output(): boolean
    {
        // トーンマップ後に描くパスは tonemap を通らないので、HDR パイプラインが
        // 有効でも material 側で露光と sRGB エンコードを行う必要がある。
        return this._post_tonemap_draws || AtmosphereLighting.isLDROutput( this._viewer );
    }

    /**
     * LDR 直描画時に material が使う tonemap 露光。
     *
     * `PostProcessPipeline.effective_exposure` と同値 (利用者指定分 ×
     * 大気由来のシーン露出)。HDR パイプラインが無いときは tonemap パスが走らないため、
     * 各マテリアルが u_ldr_exposure にこの値をバインドして shader 側で同じ
     * tonemap を適用する。{@link ldr_output} と同じく stage 単位で解決し、
     * material 層が Viewer のパイプライン所有状況を直接見ないようにする。
     * @internal
     */
    get ldr_exposure(): number
    {
        return AtmosphereLighting.resolveLDRExposure( this._viewer );
    }

    /**
     * ライトグリッド。{@link SceneRenderStage} だけが所有し、Pick は
     * null を返すことで構造的に非対応になる。
     * @internal
     */
    get punctual_grid(): PunctualGrid | null
    {
        return null;
    }

    /**
     * ステージが持つライトグリッド
     *
     * {@link punctual_grid} と違い、structure FBO パスの間も `null` にならない。ステージごとの uniform ブロックの値が読む。
     * @internal
     */
    get owned_punctual_grid(): PunctualGrid | null
    {
        return null;
    }


    /**
     * 現在の {@link ldr_output} に対応するステージ共通の uniform 値。
     * エンティティ描画の途中で、トーンマップ後に `ldr_output` が真になるため、両方の値を保持する。
     *
     * @internal
     */
    get stage_uniforms(): StageUniforms
    {
        return this._stage_uniforms[this.ldr_output ? 1 : 0];
    }


    /**
     * 共有テクスチャの表
     *
     * 登録するのは {@link SceneRenderStage} だけで、ピックのステージは直前のシーンのステージが登録したものを読む。
     * @internal
     */
    get frame_textures(): FrameTextures
    {
        return this._viewer.frame_textures;
    }


    /** 共有テクスチャの所有者が、マテリアルが名前で引くテーブルを更新する */
    private _registerFrameTextures(): void
    {
        if ( this.getRenderTarget() !== RenderStage.RenderTarget.SCENE ) return;
        const frame = this.frame_textures;

        // コピーはフレームの途中で取るので、取ったフレームだけ captureSceneSnapshot が登録し直す
        frame.delete( "scene_snapshot" );
        frame.delete( "scene_snapshot_depth" );
        const punctual_grid = this.punctual_grid;
        if ( punctual_grid ) {
            punctual_grid.registerTo( frame );
        }
        const light_shadow = this.viewer.light_shadow;
        if ( light_shadow ) {
            light_shadow.registerTo( frame );
        }
        else {
            frame.delete( "shadow_map" );
        }
        this._scene.registerEnvironmentTextureTo( frame );
        AtmosphereLighting.registerAtmosphereTexturesTo( this.viewer, frame );
        this.viewer.registerNoiseTextureTo( frame );
    }


    /**
     * 表示色で定義されたマテリアルが `u_display_to_scene` として読む係数 (`StageBlocks.viewValues` が `u_view` に書く)。
     *
     * トーンマップ前の HDR FBO へ描画するときは露出の逆数 (トーンマップの ×露出で表示値へ
     * 戻る)、表示色のバッファ ({@link ldr_output}) へ描画するときは 1。
     * @internal
     */
    get display_to_scene(): number
    {
        return this.ldr_output ? 1.0 : 1.0 / this.ldr_exposure;
    }

    /**
     * トーンマップ後に描くエンティティが積まれているか。
     *
     * true のとき、Viewer は `PostProcessPipeline.endScene` に
     * {@link flushEntityDraws} を渡してトーンマップ後の LDR FBO へ描かせる。
     * @internal
     */
    get has_deferred_entity_draws(): boolean
    {
        return this._entity_draw_queue.length > 0;
    }


    /**
     * エンティティ描画を登録する。
     *
     * 遅延フレームなら待ち行列に積み、そうでなければその場で実行する。
     * 待ち行列は {@link flushEntityDraws} が登録順に実行する。
     */
    private _submit_entity_draw( draw: EntityDraw ): void
    {
        if ( this._defer_entity_draws ) {
            this._entity_draw_queue.push( draw );
        }
        else {
            this._run_entity_draw( draw );
        }
    }


    private _run_entity_draw( draw: EntityDraw ): void
    {
        switch ( draw ) {
        case EntityDraw.CLAMPED_NORMAL:
            this._gpuBegin( "scene.clamped.normal" );
            this.draw_clamped_entities( Entity.RenderType.NORMAL, this._clamped_normal_subset );
            this._gpuEnd( "scene.clamped.normal" );
            break;

        case EntityDraw.ANNOTATIONS:
            // ベクトルタイルのスタイルレイヤーを描画
            if ( this._viewer.getVisibility( ViewerDefs.Category.VECTILE ) ) {
                this._gpuBegin( "scene.vectile" );
                const vectile_manager = this._viewer.vectile_manager;
                if ( vectile_manager ) {
                    this._countEntityDraws( this._viewer.vectile_draw_counts, () =>
                        this._withEntityPass( this._viewer.entity_draw_counts,
                                              () => vectile_manager.draw( this, this._globe ) ) );
                }
                this._gpuEnd( "scene.vectile" );
            }

            this._gpuBegin( "scene.clamped.bake" );
            this.draw_clamped_entities( Entity.RenderType.BAKE );
            this._gpuEnd( "scene.clamped.bake" );

            // モデルシーン描画。木は ENTITY と独立なので Scene.draw には常に入る
            this._gpuBegin( "scene.entities" );
            if ( this._entity_draw_vis_entity ) {
                this._countEntityDraws( this._viewer.clamped_bake_draw_counts, () => this._draw_bake_entity() );
            }
            this._draw_entity( this._draw_anchor_entities_fn );
            this._gpuEnd( "scene.entities" );
            break;
        }
    }


    /**
     * 遅延したエンティティ描画を実行する。
     *
     * @param target  バインド済みの描画先 (トーンマップ後の LDR FBO)
     * @internal
     */
    flushEntityDraws( target: FrameBuffer | null ): void
    {
        const queue = this._entity_draw_queue;
        this._defer_entity_draws = false;
        this._post_tonemap_draws = true;
        this._entity_draw_target = target;
        try {
            for ( let i = 0; i < queue.length; ++i ) {
                this._run_entity_draw( queue[i] );
            }
        }
        finally {
            queue.length = 0;
            this._post_tonemap_draws = false;
            this._entity_draw_target = null;
        }
    }


    /**
     * 現在の描画先に対応するレンダーパスのディスクリプタ。
     * パイプラインは描画先のフォーマットに依存するため、`*Pipeline.option()` に渡す。
     *
     * @internal
     */
    get render_pass(): RenderPass
    {
        return FrameBuffer.getActiveFrameBuffer()?.render_pass ?? this._glenv.device.canvas_render_pass;
    }


    /** {@link render_pass} と対になる実際の描画先。キャンバスへ描くときは空 @internal */
    get render_targets(): RenderPass.Targets
    {
        return FrameBuffer.getActiveFrameBuffer()?.targets ?? {};
    }


    /**
     * このステージで {@link noteSkippedTarget} / {@link noteSkippedPrimitive} が残した名前
     *
     * 名前は `<種別>` か `<種別>:<マテリアルクラス名>` の形 (`ground:` / `entity:` など)。
     *
     * @internal
     */
    get skipped_categories(): readonly string[] { return this._skipped; }


    /**
     * パイプラインのディスクリプタを持たない点群マテリアルを、WebGL の直接呼び出しで描画する。
     * 開いているエンティティと点群のパスを閉じ、現在の描画先に `render_state` とビューポートを設定して
     * {@link GLEnv.withLegacyState} 内で `body` を呼ぶ。描画先は `FrameBuffer.bind` がバインドした
     * フレームバッファかキャンバス。同じ状態で連続して呼び出す場合、設定は最初の一度だけ行う。
     *
     * @param body         - 生の GL で描く処理
     * @param render_state - `body` が描くレンダーステート
     *
     * @throws Error  WebGPU のとき ({@link GLEnv.webgl2_device})
     *
     * @internal
     */
    withLegacyState( body:         ( gl: GLEnv.CustomWebGL2RenderingContext ) => void,
                     render_state: RenderState ): void
    {
        // WebGL2 のエンコーダは閉じるまで描かないので、開いたまま生の GL で描くと描く順序が入れ替わる
        this._closeEntityPass();
        this._closePointCloudPass();
        this._glenv.webgl2_device.applyStateOutsidePass( render_state, this.render_targets );
        this._glenv.withLegacyState( body );
    }


    /**
     * エンコーダに含められなかった描画対象を名前で記録する
     *
     * @param what - 対象の名前
     *
     * @internal
     */
    noteSkippedTarget( what: string ): void
    {
        if ( !this._skipped.includes( what ) ) this._skipped.push( what );
    }


    /**
     * エンコーダに記録できなかったエンティティを、マテリアル名で記録する。
     * 現在開いているパスの `immediate` に数える。
     *
     * @param primitive - 対象のプリミティブ
     *
     * @internal
     */
    noteSkippedPrimitive( primitive: Primitive ): void
    {
        const counts = this._entity_pass.counts;
        if ( counts !== null ) ++counts.immediate;
        this.noteSkippedTarget( `entity:${primitive.material.constructor.name}` );
    }


    /**
     * エンティティのパスにプリミティブの描画を記録する。
     * {@link _withEntityPass} の外か、マテリアルがディスクリプタを持たない場合は記録しない。
     * ディスクリプタがない場合は {@link Viewer.logGlslMaterialNotDrawn} で通知する。
     *
     * @param primitive    - プリミティブ
     * @param render_state - 呼び出し側が選ぶレンダーステート。鏡像と両面はここで重ねる
     *
     * @internal
     */
    encodeOrSkipPrimitive( primitive: Primitive, render_state: RenderState ): void
    {
        if ( this._entity_pass.in_section ) {
            // ライトグリッドが有効なフレームの glTF は受光のバリアントで描く
            const material = primitive.material.selectDrawMaterial( this );
            if ( material.draw_uniforms !== null ) {
                // ディスクリプタを訊く前に更新する。ディスクリプタがプリミティブごとに変わるマテリアル
                // (glTF は頂点の形がモデルごとに違う) は、ここでバリアントを決める
                material.updateMaterial( this, primitive );
                const state = facedState( render_state, GeoMath.isMirrored( primitive.transform ), material.isDoubleSided( primitive ) );
                if ( this.encodePrimitive( this._entity_pass, material, primitive, state ) ) return;
            }
        }

        if ( primitive.material.draw_uniforms === null ) {
            this._viewer.logGlslMaterialNotDrawn( primitive.material );
        }
        this.noteSkippedPrimitive( primitive );
    }


    /**
     * 不透明のプリミティブを近接 → 遠方 (Z 降順) に整列してから、{@link encodeOrSkipPrimitive} で積む
     *
     * @param primitives   - プリミティブ。この中で並べ替える
     * @param render_state - 積むときのレンダーステート
     *
     * @internal
     */
    encodeOpaquePrimitives( primitives: Primitive[], render_state: RenderState ): void
    {
        primitives.sort( function( a, b ) { return b.sort_z - a.sort_z; } );

        for ( let i = 0; i < primitives.length; ++i ) {
            this.encodeOrSkipPrimitive( primitives[i], render_state );
        }
    }


    /**
     * プリミティブを `pass` へ積む
     *
     * まだ描けるかを確かめない。プリミティブの glTF のマテリアルは、描くフックを答えないため。
     *
     * @param pass         - 積む先
     * @param material     - マテリアル
     * @param primitive    - プリミティブ
     * @param render_state - レンダーステート
     *
     * @return 積んだとき `true`。マテリアルがディスクリプタを持たないときは `false`
     *
     * @internal
     */
    encodePrimitive( pass:         DrawPass,
                     material:     EntityMaterial,
                     primitive:    Primitive,
                     render_state: RenderState ): boolean
    {
        const declared = material.pipelineOption( pass.render_pass, render_state );
        if ( declared === null || material.draw_uniforms === null ) return false;

        const source = this._primitive_draw;
        source.stage     = this;
        source.primitive = primitive;
        source.material  = material;
        // 頂点の並びはメッシュの性質なので、ディスクリプタの未設定のフィールドをメッシュが埋める
        source.option    = primitive.mesh.resolveOption( declared );
        return pass.encode( material, source.option, source, null );
    }


    /**
     * シーングラフの Renderable の描画を `pass` に記録する。
     * インスタンスが空の場合や、{@link Material.isPipelineReady} が偽の場合は記録しない。
     *
     * @param pass           - 積む先
     * @param material       - 描くバリアント
     * @param renderable     - 描く Renderable
     * @param render_state   - レンダーステート
     * @param instance_lead  - インスタンス描画で、レベル領域の先頭手前から描くレコード数
     * @param instance_count - インスタンス描画で描くインスタンス数
     *
     * @return マテリアルがディスクリプタを持たないとき `false`
     *
     * @internal
     */
    encodeRenderable( pass:           DrawPass,
                      material:       ModelMaterial,
                      renderable:     Renderable,
                      render_state:   RenderState,
                      instance_lead:  number,
                      instance_count: number ): boolean
    {
        const declared = material.pipelineOption( pass.render_pass, render_state );
        if ( declared === null ) return false;

        const source = this._renderable_draw;
        source.instances = undefined;
        const instance_buffer = renderable.instance_buffer;
        if ( instance_buffer ) {
            const binding = instance_count > 0
                ? instance_buffer.vertexBinding( renderable.instance_bucket, instance_lead, renderable.instance_first ) : null;
            if ( binding === null ) return true;
            source.useInstances( binding.buffer, binding.byte_offset, instance_count );
        }
        source.stage      = this;
        source.material   = material;
        source.renderable = renderable;
        source.option     = renderableOption( renderable, declared );
        pass.encode( material, source.option, source, renderable.hook );
        return true;
    }


    /**
     * 主描画で使うパイプラインの検証を、描画せずに開始する ({@link Material.isPipelineReady})。
     * この呼び出しは `num_unready_draws` に数えない。
     *
     * @param material     - `selectDrawMaterial` が選んだバリアント
     * @param part         - 描く物
     * @param render_state - リストのレンダーステート
     *
     * @return 確認が済んだ (合格・失敗) か、ディスクリプタを持たないとき `true`
     *
     * @internal
     */
    checkRenderablePipeline( material: ModelMaterial, part: PipelineCheckPart, render_state: RenderState ): boolean
    {
        const state = facedState( render_state, part.mirrored, part.material.double_sided );
        const declared = material.pipelineOption( this.render_pass, state );
        if ( declared === null ) return true;
        return material.isPipelineReady( renderableOption( part, declared ), part.hook )
            || part.hook?.isBrokenFor( this.glenv ) === true;
    }


    /**
     * エンティティを描画する間、`body` を実行する。
     * 最初に描画命令を記録するときにパスを開く。WebGL2 のパスは閉じるときに命令を実行するため、
     * WebGL を直接呼ぶ前に {@link withLegacyState} でパスを閉じ、次の命令の記録時に開き直す。
     *
     * @param counts - この区間が数える先
     * @param body   - 描画本体
     *
     * @internal
     */
    protected _withEntityPass( counts: ViewerDefs.DrawCounts, body: () => void ): void
    {
        this._entity_pass.runDeferred( counts, body );
    }


    /** エンティティのパス。{@link _withEntityPass} の区間の中で積む @internal */
    get entity_pass(): DrawPass
    {
        return this._entity_pass;
    }


    /** 開いていればエンティティのパスを閉じる */
    private _closeEntityPass(): void
    {
        this._entity_pass.close();
    }


    /**
     * Sceneがレンダリングを確定したことを通知
     *
     * pick_objectは、primitiveがpickされたときに返却すべきオブジェクトを指定する。
     * シーングラフの Renderable も同じ経路で rid を採番する。
     *
     * @virtual
     */
    onPushPrimitive( primitive: Primitive, pick_object: Entity | Node ): void {
    }

    /**
     * RID パスで 3D Tiles / b3dtile のタイルを pick 対象として登録し、割り当てた render id を返す。
     * pick ステージ以外ではカテゴリだけを伝える予約 rid を返し、CPU レイ経路に委ねる。
     *
     * `feature_palette` を渡すと (b3dtile)、読み戻したインデックス i を
     * `[palette[2i], palette[2i+1]]` に変換して `feature_id` を復元する。
     * 省略時 (3D Tiles) は 2 枚目アタッチメントの値をそのまま `tile_feature_id` (単一 number) にする。
     * @virtual
     * @internal
     */
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    registerPickTile( scene: PickTileScene, tile_content: Tiles3DContent | undefined, has_feature: boolean, feature_palette?: Uint32Array | null ): number {
        return _fallbackRid( scene );
    }

    /**
     * 1フレームのレンダリングを実行
     */
    abstract render(): void

    /**
     * 1フレームのレンダリングを実行
     */
    protected _render(): void
    {
        this._viewer.skipped_draw_targets = this._skipped;
        this._viewer.entity_draw_counts = { encoded: 0, immediate: 0 };
        this._viewer.clamped_draw_counts = { encoded: 0, immediate: 0 };
        this._viewer.clamped_bake_draw_counts = { encoded: 0, immediate: 0 };
        this._viewer.vectile_draw_counts = { encoded: 0, immediate: 0 };
        this._viewer.point_cloud_draw_counts = { encoded: 0, immediate: 0 };
        this._viewer.point_cloud_compute_counts = { boxes: 0, points: 0, drawn_points: 0, point_stride: 1 };
        this._viewer.point_cloud_reprojection_counts = { enabled: this._viewer.point_cloud_reprojection_enabled };
        this._viewer.point_cloud_point_count = 0;
        this._viewer.b3d_draw_counts = { encoded: 0, immediate: 0 };
        this._viewer.extras_draw_counts = { encoded: 0 };

        this._pbr_meshes_drawn = false;
        this._splats_pending   = false;

        // HDR パイプライン (SceneRenderStage) は beginScene() で既にクリア済みのためスキップ。
        // PickRenderStage 等の _frame_buffer 利用者はクリアが必要なのでターゲット種別で判別。
        const hdr_active = this._frame_buffer
            && this.getRenderTarget() === RenderStage.RenderTarget.SCENE;

        if ( this._rendering_cancel )
            return;

        // 地表を描けないフレームも背景色で消す。ここで消す描画先 (キャンバスか、ピックの呼び手がバインドした
        // フレームバッファ) は、下の bind で変わらない
        if ( !hdr_active ) {
            this._glenv.device.clearTargets( this.render_pass, this.render_targets, this._clearColor(), 1 );
        }

        // 地表断片データの収集
        if ( this._globe.status !== Globe.Status.READY ) {
            // まだ基底タイルデータが読み込まれていないので地表をレンダリングできない
            this._rendering_cancel = true;
            // 上のクリアは未送信のエンコーダに積んだだけ。次のフレームまで残すと、表示済みのキャンバスの
            // テクスチャを参照して WebGPU の送信が検証エラーになる (WebGL2 の submit は何もしない)
            const device = this._glenv.device;
            device.dynamic_buffers.flush();
            device.submit();
            return;
        }

        // beginScene() はクリアだけで bind しない (PostProcessPipeline.beginScene 参照)。
        if ( this._frame_buffer && !FrameBuffer.getActiveFrameBuffer() ) {
            this._frame_buffer.bind();
        }

        this._gpuBegin( "scene.extras" );
        this._draw_extras();
        this._gpuEnd( "scene.extras" );

        const collector = new FlakeCollector( this );
        this._flake_list = collector.traverse();

        let vis_ground = this._viewer.getVisibility( ViewerDefs.Category.GROUND );
        let vis_entity = this._viewer.getVisibility( ViewerDefs.Category.ENTITY );

        // 補助フレームバッファの消費者 (BAKE エンティティ) の有無
        const { ground, structure, ground_and_structure} = this._scene.usingBakeTarget();
        const use_either_texture = ( ground || structure ) && vis_entity;
        const use_both_texture = ground_and_structure && vis_entity;

        if ( this.getRenderTarget() === RenderStage.RenderTarget.SCENE ) {
            this._update_framebuffer_texture_size();
        }

        // 直接描き込む structure だけはクリアが要る。ground / ground_and_structure /
        // snapshot は全面をコピーで埋めるので要らない。
        if ( use_either_texture ) {
            this._gpuBegin( "scene.framebuffer.clear" );
            const structure = this._frame_buffer_structure;
            this._glenv.device.clearTargets( structure.render_pass, structure.targets, undefined, 1 );
            this._gpuEnd( "scene.framebuffer.clear" );
        }

        const use_ground_alpha = this.viewer.getGroundOpacity() !== 1.0;    // 地表の透過処理

        // エンティティは表示色 (sRGB) で作られているため、HDR FBO に描くと最終
        // トーンマップで二重に圧縮されて色が沈む。HDR パイプライン有効時は描画を
        // トーンマップ後 (LDR FBO) まで遅らせ、キャンバス直描画時と同じ色にする。
        // 物理量を計算する PBR メッシュは対象外で、下の drawPbrMeshes がトーンマップ前に描く。
        //
        // 遅延しない条件:
        // - トーンマップ後に描くエンティティもベクトルタイルも無い: LDR FBO と転送パスの固定費を払わない
        //   (水面と 3D モデルだけならトーンマップ前に描き終わる)
        // - 地表の透過処理中: 地表をエンティティの上に重ねる手法が前提になっており、
        //   分離すると重なり順が変わる。この経路のエンティティは HDR パスで描く
        const has_entity_work = (
            ( vis_entity && this._scene.hasPostTonemapEntities() ) ||
            ( this._viewer.getVisibility( ViewerDefs.Category.VECTILE ) && !!this._viewer.vectile_manager )
        );
        this._defer_entity_draws = !!hdr_active && has_entity_work && !use_ground_alpha;

        // ライトグリッドは受光するすべての描画 (地表・B3D・3D Tiles・モデル) より先に構築する
        this._scene.updateNodeFrame( this );
        const punctual_grid = this.punctual_grid;
        if ( punctual_grid ) {
            punctual_grid.build( this, this._scene.punctual_lights );
        }
        if ( this._scene.ground_punctual_enabled && this.punctual_grid?.enabled &&
             this._flake_material instanceof SurfaceMaterial ) {
            this._flake_material = this._flake_material.getPunctualVariant();
        }
        // 地表が最初にフレームのグループを読むので、格子を組んだ直後に登録する
        this._registerFrameTextures();
        for ( const values of this._stage_uniforms ) values.allowFrameTextureValues();

        // すべての地表断片を描画
        this._prepare_draw_flake();
        this._updateClampEntityList()

        const vis_back_side = this._viewer.getGroundBackSideVisibility();
        const vis_ground_edge = this._viewer.getGroundEdgeVisibility();

        this._gpuBegin( "scene.ground.draw" );
        this._withGroundPass( () => {
            for ( let rflake of this._flake_list ) {
                const fro = rflake.getRenderObject();
                if ( vis_ground && this._draw_flake_base_rid_check() ) {
                    this._encode_flake_base( rflake, fro.getBaseMesh(), vis_back_side, vis_ground_edge );
                    if ( this.getRenderTarget() === RenderStage.RenderTarget.SCENE ) {
                        this._globe.debug_plugin?._drawFlakeBbox( this, rflake, fro.getBaseMesh() );
                    }
                }
                else {
                    this._setup_flake_mask( rflake, fro.getBaseMesh() );
                }
                if ( vis_entity && this._draw_entities_on_flake_rid_check() ) {
                    this._add_clamped_entities( rflake, fro );
                }
            }
        } );
        this._gpuEnd( "scene.ground.draw" );

        if ( use_ground_alpha ) {
            this._glenv.device.clearTargets( this.render_pass, this.render_targets, this._clearColor() );
        }
        else {
            // 地表として描くエンティティは変位させた深度を書き、線形 HDR の大気シェーディングを使うので、
            // 残りの LDR エンティティを遅らせるときも地表のパスで描く。
            if ( this._defer_entity_draws ) {
                this.draw_clamped_entities( Entity.RenderType.NORMAL, "ground_surface" );
            }
            this._clamped_normal_subset = this._defer_entity_draws ? "other" : "all";
            this._submit_entity_draw( EntityDraw.CLAMPED_NORMAL );
        }

        if ( use_either_texture ) {
            this._gpuBegin( "scene.framebuffer.copyGround" );
            this._copySceneTargets( this._frame_buffer_ground, false );
            this._gpuEnd( "scene.framebuffer.copyGround" );
        }

        if ( use_ground_alpha ) {
            this._glenv.device.clearTargets( this.render_pass, this.render_targets, undefined, 1 );
        }

        if ( use_either_texture ) {
            // 入れ子で積むので、unbind でシーンの描画先へ戻る
            this._structure_fbo_active = true;
            this._frame_buffer_structure.bind();
            // すべての B3D タイルの描画
            if ( this._isAnyB3dCategoryVisible() ) {
                this._gpuBegin( "scene.b3d.structure" );
                this._draw_b3d();
                this._gpuEnd( "scene.b3d.structure" );
            }

            // ポイントクラウドを描画
            if ( this._viewer.getVisibility( ViewerDefs.Category.POINT_CLOUD ) ) {
                this._gpuBegin( "scene.pointCloud.structure" );
                this._withPointCloudPass( () => this._draw_point_cloud() );
                this._gpuEnd( "scene.pointCloud.structure" );
            }

            this._frame_buffer_structure.unbind();
            this._structure_fbo_active = false;
        }

        // すべての B3D タイルの描画
        if ( this._isAnyB3dCategoryVisible() ) {
            this._gpuBegin( "scene.b3d" );
            this._draw_b3d();
            this._gpuEnd( "scene.b3d" );
        }

        // ポイントクラウドを描画
        if ( this._viewer.getVisibility( ViewerDefs.Category.POINT_CLOUD ) ) {
            this._gpuBegin( "scene.pointCloud" );
            // ピックのステージで compute ラスタを取ると、本描画と共有する画面バッファをピックの大きさで作り直し、
            // 次の本描画の経路もピックの密度で決めてしまう。RID の点はもともと四角形で描くので、本描画だけで使う
            this._withPointCloudPass( () => this._draw_point_cloud(),
                                      this.getRenderTarget() === RenderStage.RenderTarget.SCENE );
            this._gpuEnd( "scene.pointCloud" );
        }

        // 深度が地表・B3D・点群でそろった後、エンティティより前 (水面の反射・屈折が読むコピーに映る)
        this._encodeGpuLayers();

        // 半透明なので不透明なものを全部描いた後。不透明なモデルはこの後に描かれるので、それまで遅らせる。
        // 深度は、後から描く半透明物のために描き終えてから書く
        this._splats_pending = true;

        if ( use_ground_alpha ) {
            // モデルシーン描画
            this._gpuBegin( "scene.entities.alpha" );
            this._draw_entity();
            this._gpuEnd( "scene.entities.alpha" );

            // 二度目の地表描画
            this._gpuBegin( "scene.ground.drawAlpha" );
            this._withGroundPass( () => {
                for ( const rflake of this._flake_list ) {
                    const fro = rflake.getRenderObject();
                    if ( vis_ground && this._draw_flake_base_rid_check() ) {
                        this._encode_flake_base( rflake, fro.getBaseMesh(), vis_back_side, vis_ground_edge );
                    }
                }
            } );
            this._gpuEnd( "scene.ground.drawAlpha" );

            this._gpuBegin( "scene.clamped.alpha" );
            this.draw_clamped_entities( Entity.RenderType.NORMAL );
            this._gpuEnd( "scene.clamped.alpha" );
        }

        if ( use_both_texture ) {
            this._gpuBegin( "scene.framebuffer.copyGroundStructure" );
            this._copySceneTargets( this._frame_buffer_ground_and_structure, false );
            this._gpuEnd( "scene.framebuffer.copyGroundStructure" );
        }

        this._entity_draw_vis_entity = vis_entity;
        this._submit_entity_draw( EntityDraw.ANNOTATIONS );

        if ( this._defer_entity_draws ) {
            // 3D モデル・水面・シーングラフの Renderable はトーンマップ前に描画する (表示色の注釈エンティティと
            // 同じ LDR 遅延に乗せない)。モデルが水面より先に描画されるため反射・屈折に映り込む。
            // ENTITY と NODE の可視性は drawPbrMeshes の中でそれぞれに掛ける。
            //
            // 条件を _defer_entity_draws と共有するのは、注釈の遅延と同源ではなく、
            // 偽になる経路がどれも別の場所でエンティティを描くため。地表の不透明度を
            // 使う経路は上で _draw_entity() を自前で呼んでいるので、ここで描くと二重になる。
            this._withEntityPass( this._viewer.entity_draw_counts,
                                  () => this._scene.drawPbrMeshes( this ) );
            this._pbr_meshes_drawn = true;
        }

        // 不透明なモデルを描かなかったフレームでは、ここで描く
        this.drawPendingGaussianSplats();

        // 上空レイヤを描画。雲は HDR 輝度なのでトーンマップ前に描く。
        // 遅延フレームでは雲がエンティティより先になり、エンティティは雲の上に重なる
        // (雲の半透明合成はエンティティに掛からない)。
        this._gpuBegin( "scene.skyLayer" );
        this._draw_sky_layer();
        this._gpuEnd( "scene.skyLayer" );
    }


    /** レンダリングターゲットに応じたクリア色 ({@link Device.clearTargets} へ渡す形) */
    private _clearColor(): [ number, number, number, number ]
    {
        if ( this.getRenderTarget() !== RenderStage.RenderTarget.SCENE ) {
            return [ 0, 0, 0, 0 ];
        }
        if ( this._viewer.atmosphere?.visibility.sky ) {
            return [ 0, 0, 0, 1 ];
        }
        const bg = this._viewer.getBackgroundColor();
        return [ bg[0], bg[1], bg[2], 1 ];
    }


    /**
     * GPU 計測区間を開始する。
     *
     * 計測対象でないステージ (pick) では `_perf_monitor` が未設定なので
     * 何もしない。成否を保持しなくてよい理由は `GpuTimer.end` を参照。
     *
     * @internal
     */
    protected _gpuBegin( label: PerformanceMonitor.GpuLabel ): void
    {
        this._perf_monitor?.gpu.begin( label );
    }


    /**
     * GPU 計測区間を終了する。開始できていなければ何もしない。
     *
     * @internal
     */
    protected _gpuEnd( label: PerformanceMonitor.GpuLabel ): void
    {
        this._perf_monitor?.gpu.end( label );
    }


    /**
     * 補助フレームバッファの寸法を更新する。
     * `FrameBuffer.setSize()` は未確保のアタッチメントを生成しないため、後から初期化するバッファの寸法もここで指定できる。
     */
    private _update_framebuffer_texture_size()
    {
        this._frame_buffer_ground.setSize( this._width, this._height );
        this._frame_buffer_structure.setSize( this._width, this._height );
        this._frame_buffer_ground_and_structure.setSize( this._width, this._height );
        this._frame_buffer_snapshot_hdr.setSize( this._width, this._height );
        this._frame_buffer_snapshot_ldr.setSize( this._width, this._height );
    }

    /**
     * 地表断片を描画する前の準備
     */
    protected _prepare_draw_flake(): void
    {
        // RenderFlake#getRenderObject() の前に必要な処理
        let producers = this._scene.getFlakePrimitiveProducers();
        this._globe.putNextEntityProducers( producers );
        DemBinary.ω_limit = this._viewer.getOmegaLimit();
    }


    private _setup_flake_mask( rflake: RenderFlake, mesh: FlakeMesh ): void
    {
        const flakeMaterial = this._flake_material;
        if ( flakeMaterial instanceof SurfaceMaterial ) {
            flakeMaterial.setupMaskImageParameter( this, rflake );
        }
    }


    /**
     * 地表の描画パスを開いて `body` を実行する。
     *
     * 例外が発生してもパスを閉じ、動的バッファを送信してフレームバッファのスタックを戻す。
     *
     * @param body - 描画本体
     */
    private _withGroundPass( body: () => void ): void
    {
        this._ground_pass.run( this.render_pass, this.render_targets, body );
    }


    /**
     * 地表のパス。地表の断片に添えて描くもの (デバッグの境界箱) は、断片と同じ順で描かれるようにこのパスへ積む
     *
     * @internal
     */
    get ground_pass(): DrawPass
    {
        return this._ground_pass;
    }


    /**
     * シャドウマップのカスケード 1 レイヤーを描画する。
     *
     * パスを開く前に対象カスケードの行列を {@link shadow_light_view_proj} に設定し、深度を 1.0 (影なし) にクリアする。
     * `body` は {@link LightShadow.CASTER_STATE} で {@link shadow_pass} に描画を記録する。例外が発生してもパスを閉じる。
     *
     * @param light_shadow - シャドウマップを管理するオブジェクト
     * @param cascade      - カスケード番号
     * @param body         - 描画本体
     *
     * @internal
     */
    runShadowCascade( light_shadow: LightShadow, cascade: number, body: () => void ): void
    {
        light_shadow.getCascadeLightViewProj( cascade, this._shadow_light_view_proj );
        this._shadow_pass.run( LightShadow.CASTER_PASS, light_shadow.cascadeTargets( cascade ), body );
    }


    /**
     * 影のマップのカスケード 1 層へキャスタの深度を書き込むパス。{@link runShadowCascade} の `body` の中で積む
     *
     * @internal
     */
    get shadow_pass(): DrawPass
    {
        return this._shadow_pass;
    }


    /**
     * extras のパスを開いて `body` を実行する
     *
     * 例外が出てもパスは必ず閉じる。
     *
     * @param body - 描画本体。{@link extras_pass} へ積む
     */
    private _withExtrasPass( body: () => void ): void
    {
        this._extras_pass.run( this.render_pass, this.render_targets, body, this._viewer.extras_draw_counts );
    }


    /** 空・天体 (extras) のパス。{@link _withExtrasPass} の `body` の中で積む @internal */
    get extras_pass(): DrawPass
    {
        return this._extras_pass;
    }


    /**
     * 雲のレンダーステート
     *
     * 遅延フレームでは後から描くエンティティが LDR FBO で同じ深度を共有する。雲殻 (高度約 10 km の全球) が深度を書くと、
     * 雲より上から見たとき地表付近のエンティティが深度テストで除外される。遅延しないフレームは雲が最後の描画なので深度を書き、殻の自己遮蔽に使う。
     *
     * @internal
     */
    get sky_layer_state(): RenderState
    {
        return ExtrasState.skyLayer( !this._defer_entity_draws );
    }


    /**
     * {@link GpuLayer} の compute と描画を積む
     *
     * レイヤーごとに、compute と、シーンの描画先を読み込む専用のパスでの描画を、別のコマンドバッファにして送る
     * ({@link WebGPUDevice.submitIsolated})。描画先の色・深度・ステンシルは LOAD で引き継がれる。
     * レイヤーのコールバックが投げるか、積んだコマンドが検証で失敗すると、そのレイヤーのその回の描画だけが失われる。
     */
    private _encodeGpuLayers(): void
    {
        if ( this._glenv.backend !== Device.Backend.WEBGPU ) return;
        if ( !this._viewer.getVisibility( ViewerDefs.Category.GPU_LAYER ) || !this._isGpuLayerPickable() ) return;
        const attached = this._viewer.gpu_layers;
        if ( attached.length === 0 ) return;
        const rid = this.getRenderTarget() === RenderStage.RenderTarget.RID;
        const layers = rid ? attached.filter( layer => layer.pickable === true ) : attached;
        if ( layers.length === 0 ) return;

        const device = this._glenv.device as WebGPUDevice;
        const { pass, targets } = this._gpuLayerPass();
        const frame: { -readonly [K in keyof GpuLayer.FrameState]: GpuLayer.FrameState[K] } = this._gpuLayerFrameState( device, pass, rid );
        // レイヤーごとの RID はピックの stage でだけ割り当てる (compute と描画で同じ値を渡す)
        const rids = rid ? layers.map( layer => {
            const id = this._ridOfGpuLayer( layer );
            return id > 0 ? Material.ridColor( id, GeoMath.createVector4() ) : null;
        } ) : null;

        for ( let i = 0; i < layers.length; ++i ) {
            const layer = layers[i];
            if ( rids !== null && rids[i] === null ) continue;
            frame.rid = rids ? rids[i] : null;
            // レイヤーのコールバックが投げたものだけをレイヤーの失敗にする。mapray 自身の例外はそのまま投げる
            let thrown: { callback: GpuLayerCallback, error: unknown } | null = null;
            const call = ( callback: GpuLayerCallback, body: () => void ): void => {
                try {
                    body();
                }
                catch ( error ) {
                    thrown = { callback, error };
                    throw error;
                }
            };
            try {
                device.submitIsolated( layer, () => {
                    const compute = layer.onCompute;
                    if ( compute !== undefined ) {
                        this._gpuBegin( "scene.gpuLayer.compute" );
                        try {
                            // エンコーダはレイヤーごとに替わるので、レイヤーごとに作る
                            const context: GpuLayer.ComputeContext = {
                                encoder:          device.command_encoder,
                                beginComputePass: label => ( device.beginComputePass( label ) as WebGPUComputePassEncoder ).handle,
                            };
                            call( "GpuLayer.onCompute()", () => compute.call( layer, frame, context ) );
                        }
                        finally {
                            this._gpuEnd( "scene.gpuLayer.compute" );
                        }
                    }
                    this._gpuBegin( "scene.gpuLayer.draw" );
                    try {
                        this._direct_pass.run( pass, targets, encoder => {
                            const handle = ( encoder as WebGPURenderPassEncoder ).handle;
                            call( "GpuLayer.onDraw()", () => layer.onDraw( frame, handle ) );
                        } );
                    }
                    finally {
                        this._gpuEnd( "scene.gpuLayer.draw" );
                    }
                } );
            }
            catch ( error ) {
                // 代入はクロージャの中なので、ここでの型は宣言のものに戻す
                const failure = thrown as { callback: GpuLayerCallback, error: unknown } | null;
                if ( failure === null || failure.error !== error ) throw error;
                this._viewer.logGpuLayerFailure( layer, failure );
            }
        }
    }


    /**
     * このフレームの splat を、まだ描いていなければ描く
     *
     * @internal
     */
    drawPendingGaussianSplats(): void
    {
        if ( !this._splats_pending ) return;
        this._splats_pending = false;
        this._encodeGaussianSplats();
    }


    private _encodeGaussianSplats(): void
    {
        const target = this.getRenderTarget();
        const rid = target === RenderStage.RenderTarget.RID;
        if ( target !== RenderStage.RenderTarget.SCENE && !rid ) return;
        const viewer = this._viewer;
        const collection = viewer.gaussian_splat_collection;
        // 描く splat は下で数え直す。描かない splat (非表示など) に前のフレームの数を残さない
        if ( !rid ) collection.resetDrawnCounts();

        const splats: SplatSource[] = [];
        const rids = new Map<GaussianSplat, number>();
        if ( viewer.getVisibility( ViewerDefs.Category.GAUSSIAN_SPLAT ) && ( !rid || this._isGaussianSplatPickable() ) ) {
            for ( let i = 0; i < collection.length; ++i ) {
                const splat = collection.get( i );
                if ( !splat.visibility || splat.status !== GaussianSplat.Status.READY ) continue;
                if ( rid ) {
                    // RID を割り当てられないデータをピックの描画から外す。RID 0 で深度だけを書くと、奥のものがピックされなくなる
                    const id = this._ridOfGaussianSplat( splat );
                    if ( id === 0 ) continue;
                    rids.set( splat, id );
                }
                splats.push( splat );
            }
        }
        // 3D Tiles の splat は、ピックではタイルの単位で返す
        const tile_scenes = new Map<SplatSource, Tiles3DScene>();
        if ( !rid || this._isTiles3DPickable() ) {
            viewer.b3d_collection.collectRenderSplats( ( scene, splat ) => {
                tile_scenes.set( splat, scene );
                splats.push( splat );
            } );
        }
        if ( splats.length === 0 ) return;

        const device = this._glenv.device;
        if ( !device.supports_compute ) {
            if ( markOnce( collection, "unsupported" ) ) {
                viewer.log( new MaprayError( LogCode.MISSING_CAPABILITY,
                    "GaussianSplat needs compute shaders, which this device does not have; the splats are not drawn",
                    { level: LogLevel.WARNING, feature: "compute shader" } ), LogSource.GAUSSIAN_SPLAT );
            }
            return;
        }
        const ridOf = ( splat: SplatSource ): number => {
            if ( splat instanceof GaussianSplat ) return rids.get( splat )!;
            const scene = tile_scenes.get( splat );
            return scene !== undefined ? this.registerPickTile( scene, ( splat as TileSplat ).content, false ) : 0;
        };

        const renderer = ( collection.renderer ??= new SplatRenderer( device ) );
        // splat を描くパスは別に開く。描くものが無いフレームでエンティティのパスを分けないよう、ここで閉じる
        this._closeEntityPass();
        // splat も feature ID のアタッチメントへは書かない
        const { pass, targets } = this._gpuLayerPass();
        this._gpuBegin( "scene.gaussianSplat" );
        try {
            const canvas = viewer.camera.canvas_size;
            const screen: [ number, number ] = rid ? [ canvas.width, canvas.height ] : [ this._width, this._height ];
            renderer.encode( this, splats, this._width, this._height, screen, pass, targets,
                             rid ? ridOf : null,
                             this._splat_timer, collection );
        }
        finally {
            this._gpuEnd( "scene.gaussianSplat" );
        }
    }


    /**
     * GPU レイヤーを描くパス
     *
     * ピックの描画先は 2 枚目に feature ID のアタッチメントを持つ。レイヤーのシェーダはそこへ書かないので、1 枚目と深度だけのパスで描く
     * (出力の無いアタッチメントをパイプラインに並べると WebGPU の検証エラーになる)。
     */
    private _gpuLayerPass(): { pass: RenderPass, targets: RenderPass.Targets }
    {
        const pass = this.render_pass;
        const targets = this.render_targets;
        if ( pass.color.length <= 1 ) return { pass, targets };
        let first = this._gpu_layer_passes.get( pass );
        if ( first === undefined ) {
            first = new RenderPass( { color: [ pass.color[0] ], depth_stencil: pass.depth_stencil,
                                      sample_count: pass.sample_count } );
            this._gpu_layer_passes.set( pass, first );
        }
        return { pass: first, targets: { color: targets.color?.slice( 0, 1 ), resolve: targets.resolve?.slice( 0, 1 ),
                                         depth_stencil: targets.depth_stencil } };
    }


    private _gpuLayerFrameState( device: WebGPUDevice, pass: RenderPass, rid: boolean ): GpuLayer.FrameState
    {
        let target = _gpu_layer_targets.get( pass );
        if ( target === undefined ) {
            const depth = pass.depth_format;
            target = Object.freeze( {
                color_formats: Object.freeze( pass.color_formats.map( f => TextureFormat.toWebGPU( f ) ) ),
                depth_stencil_format: depth === null ? null : TextureFormat.toWebGPU( depth ),
                sample_count: pass.sample_count,
                key: pass.key,
            } );
            _gpu_layer_targets.set( pass, target );
        }
        const sun = GPU_LAYER_SUN_BUF;
        this._viewer.sun.getSunDirection( sun );
        return {
            device: device.device,
            target,
            width: this._width,
            height: this._height,
            // 描画とピックが使う行列をアプリから変更できないよう、コピーを渡す。
            view_to_gocs: GeoMath.copyMatrix( this._view_to_gocs, this._gpu_layer_matrices[0] ),
            gocs_to_view: GeoMath.copyMatrix( this._gocs_to_view, this._gpu_layer_matrices[1] ),
            view_to_clip: GeoMath.copyMatrix( this._view_to_clip, this._gpu_layer_matrices[2] ),
            gocs_to_clip: GeoMath.copyMatrix( this._gocs_to_clip, this._gpu_layer_matrices[3] ),
            sun_direction: sun,
            ldr_output: this.ldr_output,
            display_to_scene: this.display_to_scene,
            render_target: rid ? GpuLayer.RenderTarget.RID : GpuLayer.RenderTarget.SCENE,
            rid: null,
            scene_referred_stencil_bit: Scene.SCENE_REFERRED_STENCIL_BIT,
        };
    }


    /** 除外指定を考慮して、ピック時に GPU レイヤーを描画するか返す。 @internal */
    protected _isGpuLayerPickable(): boolean
    {
        return true;
    }


    /** ピックで Gaussian splat を描くか (除外の指定を見る) */
    protected _isGaussianSplatPickable(): boolean
    {
        return true;
    }


    /** ピックで 3D Tiles を描くか (除外の指定を見る) */
    protected _isTiles3DPickable(): boolean
    {
        return true;
    }


    /** Gaussian splat のデータに RID を割り当てる。ピックの stage だけが番号を持つ */
    protected _ridOfGaussianSplat( _splat: GaussianSplat ): number
    {
        return 0;
    }


    /** GPU レイヤーに RID を割り当てる。ピックの stage だけが番号を持つ。 @internal */
    protected _ridOfGpuLayer( _layer: GpuLayer ): number
    {
        return 0;
    }


    /**
     * 点群を描く区間を開いて `body` を実行する
     *
     * パスは最初の描画が開く。ディスクリプタを持たないマテリアルの GL を直接呼ぶ描画は {@link withLegacyState} が閉じてから描く。
     * compute ラスタを使うパスでは、受け持った箱を区間の終わりにまとめて描く (WebGPU のみ)。
     *
     * @param body        - 描画本体
     * @param use_compute - compute ラスタを使うか
     */
    private _withPointCloudPass( body: () => void, use_compute: boolean = false ): void
    {
        const raster = use_compute ? this._acquirePointCloudRaster() : null;
        const threshold = this._viewer.point_cloud_compute_density;
        // 構造パスも同じ箱を描いて数えるので、このパスの分だけを差で取る
        const points_before = this._viewer.point_cloud_point_count;
        const active = ( raster !== null && ( threshold <= 0 || raster.uses_compute ) ) ? raster : null;
        this._point_cloud_raster = active;
        try {
            if ( active !== null ) this._gpuBegin( "scene.pointCloud.quads" );
            try {
                this._point_cloud_pass.runDeferred( this._viewer.point_cloud_draw_counts, body );
            }
            finally {
                if ( active !== null ) this._gpuEnd( "scene.pointCloud.quads" );
            }

            // compute パスは描画パスと入れ子にできないので、四角形の箱を描き終えてからまとめて積む。
            // リプロジェクションが有効なら、箱が無いフレームも前フレームの画面バッファを引き継ぐために回す
            if ( active !== null
                 && ( active.num_entries > 0
                      || ( this._viewer.point_cloud_reprojection_enabled && this._viewer.point_cloud_compute_enabled ) ) ) {
                this._point_cloud_compute ??= new PointCloudComputeEncoder(
                    this, label => this._gpuBegin( label ), label => this._gpuEnd( label ),
                    () => this._perf_monitor?.gpu.getDebugStats().labels );
                this._point_cloud_compute.encode( active );
            }
        }
        finally {
            if ( raster !== null ) {
                // 四角形で描いたフレームも点は数えている。戻ったときの古い複製は箱が今も見えていれば
                // 前回の原点から正しく写るので、リプロジェクションの履歴は捨てない
                const points = this._viewer.point_cloud_point_count - points_before;
                raster.choosePath( points / Math.max( 1, this._width * this._height ), threshold );
                if ( !raster.uses_compute ) raster.releaseDestroyedBoxes();
                raster.reset();
            }
            this._point_cloud_raster = null;
        }
    }


    /**
     * 点群の compute ラスタを取得する
     *
     * 画面バッファはフレームをまたいで生きるので点群のコレクションが持つ。compute が無いバックエンドでは `null`。
     */
    private _acquirePointCloudRaster(): PointCloudComputeRaster | null
    {
        const device = this._glenv.device;
        if ( !device.supports_compute ) return null;

        const collection = this._point_cloud_collection;
        const raster = ( collection.compute_raster ??= new PointCloudComputeRaster( device, device.limits.max_storage_buffer_size ) );
        raster.setSize( this._width, this._height );
        raster.reset();
        if ( raster.width <= 0 || raster.height <= 0 ) {
            raster.releaseDestroyedBoxes();
            return null;
        }
        return raster;
    }


    /** 点群のパスを閉じる。次の描画が開き直す */
    private _closePointCloudPass(): void
    {
        this._point_cloud_pass.close();
    }


    /** 点群のパス。{@link _withPointCloudPass} の区間の中で積む @internal */
    get point_cloud_pass(): DrawPass
    {
        return this._point_cloud_pass;
    }


    /**
     * 点群の 1 まとまりを `pass` へ積む
     *
     * 箱の一部だけを描くことがあり `u_point_size` と `u_debug` がまとまりごとに変わるので、
     * まとまりごとに動的 uniform を積む。マテリアルがディスクリプタを持たないときは `false`。
     *
     * @param pass          - 積む先
     * @param material      - マテリアル
     * @param buffer        - 箱の頂点バッファ
     * @param first_point   - 何番目の点から
     * @param point_count   - 点の数
     * @param render_state  - レンダーステート
     * @param setParameters - uniform とテクスチャをマテリアルへ送る処理
     *
     * @return 積んだとき `true`
     *
     * @internal
     */
    encodePoints( pass:          DrawPass,
                  material:      Material,
                  buffer:        GpuBuffer,
                  first_point:   number,
                  point_count:   number,
                  render_state:  RenderState,
                  setParameters: () => void ): boolean
    {
        const option = material.pipelineOption( pass.render_pass, render_state );
        if ( option === null || material.draw_uniforms === null ) return false;

        const source = this._points_draw;
        source.buffer      = buffer;
        source.first_point = first_point;
        source.point_count = point_count;
        source.send        = setParameters;
        pass.encode( material, option, source );
        return true;
    }


    /**
     * 点のまとまりを compute ラスタへ回す
     *
     * 回せないとき (compute のパスでない・点の形や大きさが受け持ちの外・点群の行列が単位行列でない・マテリアルが
     * compute のディスクリプタを持たない) は `false` を返す。呼び出し側は {@link encodePoints} へ落とす。
     *
     * @param material      - マテリアル
     * @param box           - 箱
     * @param buffer        - 箱の頂点バッファ
     * @param first_point   - 何番目の点から
     * @param point_count   - 点の数
     * @param point_size    - `u_point_size` に入れる値
     * @param setParameters - uniform とテクスチャをマテリアルへ送る処理
     *
     * @return 回したとき `true`
     *
     * @internal
     */
    encodePointsCompute( material:      PointCloudMaterial,
                         box:           PointCloud.Box,
                         buffer:        GpuBuffer,
                         first_point:   number,
                         point_count:   number,
                         point_size:    number,
                         setParameters: () => void ): boolean
    {
        const raster = this._point_cloud_raster;
        if ( raster === null || !raster.canBindStorage( buffer.byte_size ) ) return false;
        if ( !PointCloudComputePipeline.accepts( box.owner.getPointShape(), point_size ) ) return false;
        if ( !box.owner.isMatrixIdentity() ) return false;
        if ( material.computePipelineOptions() === null ) return false;

        raster.push( material, box, buffer, first_point, point_count, setParameters );

        // コンピュートシェーダで描画した点は `encoded` に含めつつ、コンピュート描画の件数も別に記録する。
        ++this._viewer.point_cloud_draw_counts.encoded;
        const counts = this._viewer.point_cloud_compute_counts;
        ++counts.boxes;
        counts.points += point_count;
        return true;
    }


    /**
     * @summary 地表とレイヤーを描画
     *
     * @param rflake  地表断片データ
     * @param mesh    地表断片メッシュ
     */
    private _encode_flake_base( rflake: RenderFlake, mesh: FlakeMesh, vis_back_side: boolean, vis_edge: boolean ): void
    {
        const states  = vis_back_side ? GROUND_STATE.both : GROUND_STATE.front;
        const pass    = this._ground_pass;
        const no_edge = !vis_edge;

        const flakeMaterial = this._flake_material;
        const opaque = ( this.viewer.getGroundOpacity() === 1.0 ) || ( this.getRenderTarget() === RenderStage.RenderTarget.RID );
        this.encodeFlake( pass, flakeMaterial, rflake, mesh, 0, no_edge, opaque ? states.opaque : states.translucent );

        if ( this.getRenderTarget() === RenderStage.RenderTarget.SCENE ) {
            // @ts-ignore
            const num_drawings = flakeMaterial.numDrawings();
            for ( let i = 1; i < num_drawings; ++i ) {
                const layer = this._viewer.layers.getDrawingLayer( i - 1 ).getMateral();
                this.encodeFlake( pass, layer, rflake, mesh, i, no_edge, states.layer );
            }
        }

        // 描画地表断頂点数を記録
        var stats = this._debug_stats;
        if ( stats ) {
            // @ts-ignore
            stats.num_drawing_flake_vertices += mesh.num_vertices;
        }
    }


    /**
     * 地表断片の 1 描画を `pass` へ積む
     *
     * @param pass         - 積む先
     * @param material     - マテリアル。パイプラインのディスクリプタを持つこと
     * @param rflake       - 地表断片
     * @param mesh         - 地表断片のメッシュ
     * @param index        - 描画インデックス。0 が地表、1 以降がレイヤー
     * @param no_edge      - スカートを描かないか
     * @param render_state - レンダーステート
     *
     * @return 積んだとき `true`
     *
     * @internal
     */
    encodeFlake( pass:         DrawPass,
                 material:     FlakeMaterial,
                 rflake:       RenderFlake,
                 mesh:         FlakeMesh,
                 index:        number,
                 no_edge:      boolean,
                 render_state: RenderState ): boolean
    {
        const option = pass.optionFor( material, render_state );
        const source = this._flake_draw;
        source.stage    = this;
        source.material = material;
        source.rflake   = rflake;
        source.mesh     = mesh;
        source.index    = index;
        source.no_edge  = no_edge;
        return pass.encode( material, option, source );
    }





    private _draw_anchor_entites_on_flake( stage: RenderStage ): void
    {
        const scene = stage.getRenderTarget() === RenderStage.RenderTarget.SCENE;
        if ( scene ) {
            stage.setTranslucentMode( true );
        }
        for ( const { entity, primitives } of this.normal_list ) {
            if ( !entity.anchor_mode ) continue;
            for (const [ primitive, rflake ] of primitives ) {
                this.onPushPrimitive( primitive, entity );
                // RID でもマテリアルの半透明でブレンドを切り替える
                const translucent = primitive.isTranslucent( this );
                this.encodeOrSkipPrimitive( primitive, translucent ? CLAMP_STATE.anchor_translucent : CLAMP_STATE.anchor_opaque );
            }
        }
        stage.setTranslucentMode( false );
    }


    private draw_clamped_entities( renderType: Entity.RenderType,
                                   subset: "all" | "ground_surface" | "other" = "all" ) {
        if ( renderType === Entity.RenderType.NORMAL && this.normal_list.length == 0 ) return;
        if ( renderType === Entity.RenderType.BAKE && this.bake_list.length + this.stencil_bake_list.length == 0 ) return;

        const breakdown = renderType === Entity.RenderType.BAKE ? this._viewer.clamped_bake_draw_counts
                                                                : this._viewer.clamped_draw_counts;
        this._countEntityDraws( breakdown, () =>
            this._withEntityPass( this._viewer.entity_draw_counts, () => this._draw_clamped_entities( renderType, subset ) ) );
    }


    /**
     * `body` が {@link Viewer.entity_draw_counts} へ数えた描画を `breakdown` へも足す
     *
     * エンティティの描画はすべて `entity_draw_counts` へ数える。種類ごとの数は、別の種類の描画で 0 を超えて検査が素通りしないよう分けて持つ。
     */
    private _countEntityDraws( breakdown: ViewerDefs.DrawCounts, body: () => void ): void
    {
        const total = this._viewer.entity_draw_counts;
        const encoded = total.encoded;
        const immediate = total.immediate;
        try {
            body();
        }
        finally {
            breakdown.encoded   += total.encoded - encoded;
            breakdown.immediate += total.immediate - immediate;
        }
    }


    private _draw_clamped_entities( renderType: Entity.RenderType,
                                    subset: "all" | "ground_surface" | "other" ) {
        // 透明色のマテリアルであっても、RID描画時はブレンドしない。
        const scene = this.getRenderTarget() === RenderStage.RenderTarget.SCENE;
        const stateOf = ( primitive: Primitive, opaque: RenderState, translucent: RenderState ) =>
            ( scene && primitive.isTranslucent( this ) ) ? translucent : opaque;

        if ( renderType === Entity.RenderType.NORMAL ) {
            const ground_surface_list = [];
            for ( const { entity, primitives } of this.normal_list ) {
                if ( entity.draws_as_ground_surface ) {
                    ground_surface_list.push( { entity, primitives } );
                    continue;
                }
                if ( subset === "ground_surface" ) continue;
                const base_properties = primitives[0]?.[0].properties;
                const pass_properties = base_properties ? entity.getFlakePrimitiveProducer()?.getDrawPassProperties( this, base_properties ) : undefined;
                if ( pass_properties === undefined ) {
                    for ( const [ primitive, rflake ] of primitives ) {
                        this.onPushPrimitive( primitive, entity );
                        // @ts-ignore
                        this.current_render_object = rflake;
                        this.encodeOrSkipPrimitive( primitive, stateOf( primitive, CLAMP_STATE.opaque, CLAMP_STATE.translucent ) );
                    }
                    continue;
                }
                // 積むときにマテリアルがプロパティを読み終えるので、パスごとに差し替えてから戻す
                for ( const properties of pass_properties ) {
                    for ( const [ primitive, rflake ] of primitives ) {
                        primitive.properties = properties;
                        this.onPushPrimitive( primitive, entity );
                        // @ts-ignore
                        this.current_render_object = rflake;
                        this.encodeOrSkipPrimitive( primitive, stateOf( primitive, CLAMP_STATE.opaque, CLAMP_STATE.translucent ) );
                    }
                }
                for ( const [ primitive ] of primitives ) {
                    primitive.properties = base_properties;
                }
            }
            if ( subset !== "other" ) {
                for ( const { entity, primitives } of ground_surface_list ) {
                    for ( const [ primitive, rflake ] of primitives ) {
                        // @Todo Need to refactor for masks later
                        if ( this._flake_material instanceof WireframeMaterial && entity.needs_flake_mask ) {
                            // マスクのテクスチャを書き換えるので、それを読む積んだ描画を先に描き終える
                            this._closeEntityPass();
                            this._viewer.material_cache.surface_material!.setupMaskImageParameter( this, rflake );
                        }
                        this.onPushPrimitive( primitive, entity );
                        // @ts-ignore
                        this.current_render_object = rflake;
                        this.encodeOrSkipPrimitive( primitive, stateOf( primitive, CLAMP_STATE.surface_opaque, CLAMP_STATE.surface_translucent ) );
                    }
                }
            }
        }
        else {
            for ( const { entity, primitives } of this.stencil_bake_list ) {
                for (const [ primitive, rflake ] of primitives ) {
                    this.onPushPrimitive( primitive, entity );
                }
                this._scene.draw_with_stencil( this, primitives.map(item=>item[0]) );
            }

            // 深度テストなしで重ねるので、先に描いたモデルと水面 (Scene.drawPbrMeshes) の
            // 上には塗らない。印の無いフレームでは全ピクセルが 0 なので常に通る。
            const mask_scene_referred = this._pbr_meshes_drawn;
            for ( const { entity, primitives } of this.bake_list ) {
                for ( const [ primitive, rflake ] of primitives ) {
                    this.onPushPrimitive( primitive, entity );
                    const state = stateOf( primitive, CLAMP_STATE.bake_opaque, CLAMP_STATE.bake_translucent );
                    this.encodeOrSkipPrimitive( primitive, mask_scene_referred ? maskSceneReferred( state ) : state );
                }
            }
        }
    }


    protected _updateClampEntityList() {
        for ( let i = 0; i < this._scene.num_entities; ++i ) {
            const entity = this._scene.getEntity(i);
            if ( !entity.getFlakePrimitiveProducer() ) continue;
            if ( this.getRenderTarget() == RenderStage.RenderTarget.RID && !entity.isPickable() ) continue;

            const dst = (
                entity.render_type === Entity.RenderType.NORMAL ? this.normal_list :
                entity.use_stencil() ? this.stencil_bake_list :
                this.bake_list
            );
            dst.push( {
                entity: entity,
                primitives: []
            } );
        }
    }

    private _add_clamped_entities( rflake: RenderFlake, fro: FlakeRenderObject ) {

        const num_entities = fro.num_entities;

        if ( num_entities == 0 ) {
            // エンティティなし
            return;
        }

        for ( let i = 0; i < num_entities; ++i ) {
            const { primitive, entity } = fro.getEntityPrimitive( i, this );
            const dst = (
                entity.render_type === Entity.RenderType.NORMAL ? this.normal_list :
                entity.use_stencil() ? this.stencil_bake_list :
                this.bake_list
            );
            for ( const data of dst ) {
                if ( entity === data.entity ) {
                    data.primitives.push( [primitive, rflake] );
                    break;
                }
            }
        }
    }


    // check need draw for rid
    protected _draw_flake_base_rid_check()
    {
        return true;
    }

    // check need draw for rid
    protected _draw_entities_on_flake_rid_check()
    {
        return true;
    }

    protected _draw_entity( func?: () => void )
    {
    }

    protected _draw_point_cloud()
    {
    }

    protected _draw_b3d()
    {
    }


    /**
     * b3dtile / 3D Tiles のどちらかが可視かどうか。
     *
     * {@link mapray.B3dCollection} は両形式のシーンを 1 つの反復で描くため、
     * 外側のゲートは「どちらかが可視」で判定し、形式ごとの可否は各シーンの
     * `draw()` が自分のカテゴリで見る。
     */
    private _isAnyB3dCategoryVisible(): boolean
    {
        return this._viewer.getVisibility( ViewerDefs.Category.B3D_SCENE )
            || this._viewer.getVisibility( ViewerDefs.Category.TILES_3D );
    }

    protected _draw_extras()
    {
        const atmosphere      = this._viewer.atmosphere;
        const star_visualizer = this._viewer.starVisualizer;
        const sun_visualizer  = this._viewer.sunVisualizer;
        const moon_visualizer = this._viewer.moonVisualizer;
        const sky  = atmosphere !== undefined && atmosphere.visibility.sky;
        const moon = moon_visualizer !== undefined && moon_visualizer.visibility;

        this._withExtrasPass( () => {
            if ( star_visualizer && star_visualizer.visibility ) {
                star_visualizer.draw( this, this._width, this._height, this._gocs_to_view );
            }
            if ( sky && atmosphere!.starMask ) {
                atmosphere!.drawMask( this, this._gocs_to_clip, this._view_to_gocs );
            }
            if ( sun_visualizer && sun_visualizer.visibility ) {
                sun_visualizer.draw( this, this._gocs_to_clip, this._view_to_gocs );
            }
            if ( moon ) {
                moon_visualizer!.drawMask( this, this._gocs_to_clip, this._view_to_gocs );
            }
            if ( sky ) {
                atmosphere!.draw( this, this._gocs_to_clip, this._view_to_gocs );
            }
            // 月のマスクが月の位置を黒で塗って背後の星を消し、空が inscatter を加算した上に
            // 月の放射輝度を重ねる (L = L_moon・T + L_sky)
            if ( moon ) {
                moon_visualizer!.draw( this, this._gocs_to_clip, this._view_to_gocs );
            }
        } );
    }

    protected _draw_sky_layer()
    {
        const cloud_visualizer = this._viewer.cloudVisualizer;
        if ( cloud_visualizer && cloud_visualizer.visibility ) {
            this._withExtrasPass( () => cloud_visualizer.draw( this, this._gocs_to_clip, this._view_to_gocs ) );
        }
    }

    protected _draw_bake_entity()
    {
    }


    private static readonly IDENTITY = GeoMath.setIdentity( GeoMath.createMatrix() );

}



namespace RenderStage {



/**
 * 1フレーム分のレンダリングを実行
 *
 * {@link Viewer} インスタンスはフレーム毎にこのクラスのインスタンスを生成
 * してレンダリングを実行する。
 */
export class SceneRenderStage extends RenderStage {

    /** @internal */
    private readonly _punctual_grid: PunctualGrid;

    /**
     * @param viewer 所有者である Viewer
     */
    constructor( viewer: Viewer )
    {
        super( viewer, viewer.camera, viewer.camera.createRenderInfo() );

        this._perf_monitor = viewer.performance_monitor;

        this._punctual_grid = viewer.punctual_grid;

        // 補助フレームバッファへのコピーが読む HDR FBO をここで確定する
        const post_process_pipeline = viewer.post_process_pipeline;
        if ( post_process_pipeline?.enabled ) {
            this._frame_buffer = post_process_pipeline.hdr_frame_buffer;
        }

        const material_cache = viewer.material_cache;

        // 地表マテリアルの選択
        this._flake_material = (
            viewer.render_mode === ViewerDefs.RenderMode.WIREFRAME ? material_cache.wireframe_material! :
            viewer.atmosphere && viewer.atmosphere.visibility.ground ? viewer.atmosphere.selectGroundShader( this._view_to_gocs ) :
            typeof viewer.getGroundOpacity() !== "number" ? (
                material_cache.translucent_surface_material ??= new SurfaceMaterial( viewer, { groundOpacityByDistanceMaterial: true } )
            ) :
            material_cache.surface_material!
        );
    }


    override getRenderTarget(): RenderTarget {
        return RenderTarget.SCENE;
    }


    /** structure FBO パスは常に非グリッドで描く @internal */
    override get punctual_grid(): PunctualGrid | null
    {
        return this._structure_fbo_active ? null : this._punctual_grid;
    }


    /** @internal */
    override get owned_punctual_grid(): PunctualGrid | null
    {
        return this._punctual_grid;
    }


    /**
     * 1フレームのレンダリングを実行
     */
    override render()
    {
        this._render();
        if ( this._rendering_cancel ) return;

        // 描画地表断片数を記録
        var stats = this._debug_stats;
        if ( stats ) {
            stats.num_drawing_flakes = this._flake_list.length;
            ( stats as WritableDebugStats ).num_punctual_cell_overflow = this._punctual_grid.cell_overflow_count;
            ( stats as WritableDebugStats ).num_punctual_list_overflow = this._punctual_grid.list_overflow_count;
        }

        // エンティティをトーンマップ後に描くフレームでは、フレーム終了処理を
        // flushEntityDraws() の後まで遅らせる。endFrame() は地表断片メッシュを
        // キャッシュ削減で破棄することがあり、CLAMP エンティティの
        // プリミティブがそれを参照しているため。
        if ( !this.has_deferred_entity_draws ) {
            this._endFrame();
        }
    }


    /**
     * 遅延したエンティティ描画を実行し、フレーム終了処理を行う。
     * @internal
     */
    override flushEntityDraws( target: FrameBuffer | null ): void
    {
        if ( !this.has_deferred_entity_draws ) return;  // render() で処理済み
        super.flushEntityDraws( target );
        this._endFrame();
    }


    /**
     * フレーム終了処理
     */
    private _endFrame(): void
    {
        this._globe.endFrame();
        this._viewer.b3d_collection.endFrame();
        this._tile_texture_cache.endFrame();
        this._viewer.layers.endFrame();

        // @ts-ignore
        this._tmp_tile_cache1?.forEach(item => item.endFrame());

        // @ts-ignore
        this._tmp_tile_cache2?.forEach(item => item.endFrame());
    }


    /**
     * @summary エンティティを描画
     */
    protected _draw_entity( func?: () => void ) {
        this._withEntityPass( this._viewer.entity_draw_counts, () =>
            this._scene.draw( this, func, this._pbr_meshes_drawn, this._viewer.getVisibility( ViewerDefs.Category.ENTITY ) ) );
    }


    protected _draw_bake_entity() {
        this._withEntityPass( this._viewer.entity_draw_counts, () => this._scene.draw_bake_entity( this ) );
    }


    /**
     * @summary 点群を描画
     */
    protected _draw_point_cloud() {
        for ( let i=0; i<this._point_cloud_collection.length; ++i ) {
            const point_cloud = this._point_cloud_collection.get( i );
            if ( !point_cloud.getVisibility() ) {
                continue;
            }
            const load_limit = Math.max(0, 30 - point_cloud.provider.getNumberOfRequests());

            const pcb_collector = new PointCloudBoxCollector( this, load_limit );
            const traverse_result = pcb_collector.traverse( point_cloud );

            if (point_cloud.provider.isReady()) {
                // @ts-ignore
                for ( const ro of traverse_result.load_boxes ) {
                    ro.box.load();
                }
            }

            const mat = point_cloud.getMatrix( MATRIX_BUF_1 );
            const obj_to_clip = GeoMath.mul_GA( this.gocs_to_clip, mat, mat );
            // フレーム不変 uniform / LUT のバインドはこのパスの最初のボックスで 1 回だけ
            // 行う。テクスチャユニットは WebGL コンテキスト全体の状態であり、点群のマテリアルには
            // アプリケーション定義のマテリアルも指定されうるため、パスの先頭でステートキャッシュを無効化する
            const builtin = point_cloud.getMaterial().is_builtin;
            this._glenv.invalidateStateCacheAround( builtin );
            point_cloud.getMaterial().invalidateFrameParameters();
            this._glenv.invalidateStateCacheAround( builtin );
            // @ts-ignore
            for ( const ro of traverse_result.visible_boxes ) {
                ro.draw( this, obj_to_clip );
            }

            point_cloud.provider.flushQueue();
        }
    }

    /**
     * @summary B3Dを描画
     */
    protected _draw_b3d()
    {
        this._withEntityPass( this._viewer.b3d_draw_counts, () => this._viewer.b3d_collection.draw( this ) );
    }
}



/** RID パスで登録した 3D Tiles / b3dtile タイルの pick エントリ (rid → tile 情報)。
 *  b3dtile は feature_palette ([lo,hi] × N) を持ち、読み戻したインデックスを [lo,hi] に復元する。
 *  3D Tiles は palette=null で、2 枚目アタッチメントの値をそのまま tile_feature_id (number) にする。 */
class PickTileEntry {
    constructor( readonly scene: PickTileScene, readonly tile_content: Tiles3DContent | undefined,
                 readonly has_feature: boolean,
                 readonly feature_palette: Uint32Array | null = null ) {}
}


/**
 * マウスピック用に1フレーム分のレンダリングを実行
 *
 * {@link Viewer} のpick関数内でインスタンスが生成されレンダリングが実行される。
 */
export class PickRenderStage extends RenderStage {

    private _rid_map: ( Entity | PointCloud | LayerFeature | PickTileEntry | Node | null )[];

    private readonly _gpu_layer_rids = new Map<number, GpuLayer>();

    private readonly _gaussian_splat_rids = new Map<number, GaussianSplat>();

    private _pick_tool: PickTool;

    private _pick_result?: Viewer.PickResult;

    /** ピック対象の指定など */
    private _pickOption: Viewer.PickOption;

    private _org_camera: Camera;
    private _org_volume_planes: Vector4[];

    /**
     * @param viewer  所有者である Viewer
     * @param screen_pos スクリーン上のピクセル位置
     * @param pickOption ピックオプション
     */
    constructor( viewer: Viewer, screen_pos: Vector2, pickOption: Viewer.PickOption )
    {
        const pick_tool = PickRenderStage._preparePickTool( viewer, pickOption );
        const camera = pick_tool.pickCamera( viewer.camera );
        const renderInfo = camera.createRenderInfo(
            +screen_pos[0] * viewer.canvas_pixel_ratio - viewer.camera.canvas_size.width  / 2,
            -screen_pos[1] * viewer.canvas_pixel_ratio + viewer.camera.canvas_size.height / 2
        );

        super( viewer, camera, renderInfo );

        // 地表マテリアルの選択
        this._flake_material = viewer.material_cache.surface_pick_material!;

        this._pick_tool = pick_tool;
        // 先頭は予約値 (RESERVED_RID)。動的な rid は NUM_RESERVED から採番する
        this._rid_map = new Array( RESERVED_RID.NUM_RESERVED ).fill( null );

        this._pick_result = undefined;

        this._pickOption = pickOption;

        this._frame_buffer = this._pick_tool.getFrameBuffer();

        this._frame_buffer_ground = this._pick_tool.frame_buffer_for_ground_texture;
        this._frame_buffer_structure = this._pick_tool.frame_buffer_for_structure_texture;
        this._frame_buffer_ground_and_structure = this._pick_tool.frame_buffer_for_ground_and_structure_texture;

        this._org_camera = viewer.camera;
        this._org_volume_planes = viewer.camera.createRenderInfo().volume_planes;
    }


    static _preparePickTool( viewer: Viewer, pickOption: Viewer.PickOption ) {
        const render_vectile = (
            viewer.vectile_manager &&
            ( pickOption.exclude_category?.indexOf( ViewerDefs.Category.VECTILE ) ?? -1 ) === -1
        );
        if ( render_vectile ) {
            let [ width, height ] = viewer.vectile_manager.getMinimumViewportSizeForPick( viewer.globe );
            // Viewport size needs to be expanded for VECTILE.
            if ( width > 0 && height > 0 ) {
                if ( width  < 11 ) width  = 11;
                if ( height < 11 ) height = 11;
                // @ts-ignore
                const cache: PickTool | undefined = viewer.pick_tool_cache as PickTool;
                if ( cache ) {
                    // A wider viewport size is required.
                    const requireResize = (
                        cache.width < width      || cache.height < height      || // larger case
                        cache.width > width + 20 || cache.height > height + 20    // smaller case
                    );
                    if ( requireResize ) {
                        cache.dispose();
                        // @ts-ignore
                        return viewer.pick_tool_cache = new PickTool( viewer.glenv, { width, height } );
                    }
                }
                else {
                    // @ts-ignore
                    return viewer.pick_tool_cache = new PickTool( viewer.glenv, { width, height } );
                }
            }
        }
        // @ts-ignore
        return viewer.pick_tool_cache as PickTool || ( viewer.pick_tool_cache = new PickTool( viewer.glenv ) );
    }


    /**
     */
    override onPushPrimitive( primitive: Primitive, pick_object: Entity | LayerFeature | Node ) {
        // @ts-ignore
        primitive.rid = this._rid_map.length;
        this._rid_map.push(pick_object);
    }

    /** @internal */
    override registerPickTile( scene: PickTileScene, tile_content: Tiles3DContent | undefined, has_feature: boolean, feature_palette: Uint32Array | null = null ): number {
        const rid = this._rid_map.length;
        // RID は 16bit (ニブル 4ch) までしか表現できない。超えるタイルは安全側に倒し、
        // カテゴリだけを伝える予約 rid を返して CPU レイ経路に委ねる (誤ピック防止)。
        if ( rid > 0xFFFF ) {
            // eslint-disable-next-line no-console
            console.warn( "[PickRenderStage] pick RID exceeded 16-bit; falling back to CPU pick for this tile" );
            return _fallbackRid( scene );
        }
        this._rid_map.push( new PickTileEntry( scene, tile_content, has_feature, feature_palette ) );
        return rid;
    }

    /** @internal */
    protected override _ridOfGpuLayer( layer: GpuLayer ): number
    {
        const rid = this._rid_map.length;
        // RID は 16bit までしか表現できないため、超過時は誤ピックを防ぐため割り当てない。
        if ( rid > 0xFFFF ) {
            if ( markOnce( layer, LogCode.EXCEEDED_LIMIT ) ) {
                const message = "pick RID exceeded 16-bit; skipping pick for this GpuLayer";
                this._viewer.log( new MaprayError( LogCode.EXCEEDED_LIMIT, message,
                                                   { level: LogLevel.WARNING, feature: "GpuLayer", target: layer } ) );
            }
            return 0;
        }
        this._rid_map.push( null );
        this._gpu_layer_rids.set( rid, layer );
        return rid;
    }


    protected override _ridOfGaussianSplat( splat: GaussianSplat ): number
    {
        const rid = this._rid_map.length;
        if ( rid > 0xFFFF ) {
            if ( markOnce( splat, LogCode.EXCEEDED_LIMIT ) ) {
                const message = "pick RID exceeded 16-bit; skipping pick for this GaussianSplat";
                this._viewer.log( new MaprayError( LogCode.EXCEEDED_LIMIT, message,
                                                   { level: LogLevel.WARNING, feature: "GaussianSplat", target: splat } ),
                                  LogSource.GAUSSIAN_SPLAT );
            }
            return 0;
        }
        this._rid_map.push( null );
        this._gaussian_splat_rids.set( rid, splat );
        return rid;
    }


    protected override _isGaussianSplatPickable(): boolean
    {
        return ( this._pickOption.exclude_category?.indexOf( ViewerDefs.Category.GAUSSIAN_SPLAT ) ?? -1 ) === -1;
    }


    protected override _isTiles3DPickable(): boolean
    {
        return ( this._pickOption.exclude_category?.indexOf( ViewerDefs.Category.TILES_3D ) ?? -1 ) === -1;
    }


    /** @internal */
    protected override _isGpuLayerPickable(): boolean
    {
        return ( this._pickOption.exclude_category?.indexOf( ViewerDefs.Category.GPU_LAYER ) ?? -1 ) === -1;
    }


    /**
     * RID Mapに点群を追加する
     * @param pointCloud 追加する点群
     */
    private _pushPointCloudToRidMap( pointCloud: PointCloud ) {
        const rid = this._rid_map.length;
        pointCloud.setRenderId( rid );
        this._rid_map.push( pointCloud );
    }


    override getRenderTarget(): RenderTarget {
        return RenderTarget.RID;
    }


    /**
     * スクリーンの任意の点における三次元位置や描画対象に関する情報を取得します。
     */
    override render() {
        const pick_tool = this._pick_tool;

        let is_pick_fb_bound = false;

        try {
            pick_tool.beforeRender();
            is_pick_fb_bound = true;

            // 描画数の診断値は「直近のフレーム」の値なので、ピックの数で上書きしない
            const viewer = this._viewer;
            const kept: Partial<Viewer> = {};
            for ( const key of PICK_PRESERVED_COUNTS ) Object.assign( kept, { [key]: viewer[key] } );
            try {
                this._render();
            }
            finally {
                Object.assign( viewer, kept );
            }

            if ( this._rendering_cancel ) {
                pick_tool.renderCanceled();
                is_pick_fb_bound = false;
                return;
            }

            pick_tool.afterRender();
            is_pick_fb_bound = false;

            const position = pick_tool.readDepth( this._view_to_clip, this._view_to_gocs );
            if ( !position ) {
                return;
            }
            const view_to_gocs = this._camera.view_to_gocs;
            const distance = GeoMath.length3( [
                    position[0] - view_to_gocs[12],
                    position[1] - view_to_gocs[13],
                    position[2] - view_to_gocs[14]
            ] );

            const limit = this._pickOption.limit ?? Number.MAX_VALUE;
            if ( distance > limit ) return;

            const rid = pick_tool.readRid();
            if ( rid === RESERVED_RID.NONE ) {
                return;
            }

            if ( rid === RESERVED_RID.GROUND ) {
                this._pick_result = { position, distance, category: ViewerDefs.Category.GROUND };
            }
            else if ( rid === RESERVED_RID.B3D_SCENE ) {
                this._pick_result = { position, distance, category: ViewerDefs.Category.B3D_SCENE };
            }
            else if ( rid === RESERVED_RID.TILES_3D ) {
                this._pick_result = { position, distance, category: ViewerDefs.Category.TILES_3D };
            }
            else if ( this._gpu_layer_rids.has( rid ) ) {
                // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
                const gpu_layer = this._gpu_layer_rids.get( rid )!;
                this._pick_result = { position, distance, category: ViewerDefs.Category.GPU_LAYER, gpu_layer };
            }
            else if ( this._gaussian_splat_rids.has( rid ) ) {
                // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
                const gaussian_splat = this._gaussian_splat_rids.get( rid )!;
                this._pick_result = { position, distance, category: ViewerDefs.Category.GAUSSIAN_SPLAT, gaussian_splat };
            }
            else {
                const target = this._rid_map[ rid ];
                if ( target instanceof PickTileEntry ) {
                    // b3dtile は feature_id、3D Tiles は tile_feature_id を埋め、同時には立たない。
                    let feature_id: [ number, number ] | undefined = undefined;
                    let tile_feature_id: number | undefined = undefined;
                    if ( target.has_feature ) {
                        const index = pick_tool.readFeatureId();
                        if ( target.feature_palette ) {
                            // 範囲外の index は未解決 (feature_id なし) にする。
                            if ( index >= 0 && index * 2 + 1 < target.feature_palette.length ) {
                                feature_id = [ target.feature_palette[ index * 2 ], target.feature_palette[ index * 2 + 1 ] ];
                            }
                        }
                        else {
                            // 3D Tiles: 2 枚目アタッチメントの値がそのまま feature ID (単一 number)。
                            tile_feature_id = index;
                        }
                    }
                    // シーンの形式ごとに別のカテゴリ・別のプロパティで返す
                    // (b3d_scene に Tiles3DScene を入れない)。
                    this._pick_result = target.scene.pick_category === ViewerDefs.Category.TILES_3D ? {
                        position, distance,
                        category: ViewerDefs.Category.TILES_3D,
                        tiles3d_scene: target.scene as Tiles3DScene,
                        tile_content: target.tile_content,
                        tile_feature_id,
                    } : {
                        position, distance,
                        category: ViewerDefs.Category.B3D_SCENE,
                        b3d_scene: target.scene as B3dScene,
                        feature_id,
                    };
                }
                else if ( target instanceof Entity ) {
                    this._pick_result = { position, distance, category: ViewerDefs.Category.ENTITY, entity: target };
                }
                else if ( target instanceof Node ) {
                    // RID はノード 1 個なので、インスタンスはヒット位置から CPU で絞り込む
                    const instance_index = target._pickInstance( position );
                    this._pick_result = ( instance_index === undefined )
                        ? { position, distance, category: ViewerDefs.Category.NODE, node: target }
                        : { position, distance, category: ViewerDefs.Category.NODE, node: target, instance_index };
                }
                else if ( target instanceof PointCloud ) {
                    this._pick_result = { position, distance, category: ViewerDefs.Category.POINT_CLOUD, point_cloud: target };
                }
                else if ( target instanceof LayerFeature ) {
                    this._pick_result = { position, distance,
                        category: ViewerDefs.Category.VECTILE,
                        vectile: {
                            layer: target.layer_flake.style_layer,
                            feature: target.feature,
                        },
                    };
                }
                else {
                    console.log("unknown target");
                    return;
                }
            }
        }
        finally {
            if ( is_pick_fb_bound ) {
                pick_tool.renderCanceled();
            }
        }
    }

    protected _draw_flake_base_rid_check()
    {
        if ( (this._pickOption.exclude_category?.indexOf( ViewerDefs.Category.GROUND ) ?? -1) !== -1 ) {
            return false;
        }
        return true;
    }

    protected _draw_entities_on_flake_rid_check()
    {
        if ( (this._pickOption.exclude_category?.indexOf( ViewerDefs.Category.ENTITY ) ?? -1) !== -1 ) {
            return false;
        }
        return true;
    }

    /**
     * @summary エンティティを描画
     */
    protected _draw_entity( func?: () => void ) {
        const exclude = this._pickOption.exclude_category;
        const entity_visible = this._viewer.getVisibility( ViewerDefs.Category.ENTITY ) &&
                               ( exclude?.indexOf( ViewerDefs.Category.ENTITY ) ?? -1 ) === -1;
        const node_visible = ( exclude?.indexOf( ViewerDefs.Category.NODE ) ?? -1 ) === -1;
        this._withEntityPass( this._viewer.entity_draw_counts,
                              () => this._scene.draw( this, func, false, entity_visible, node_visible ) );
    }

    protected _draw_bake_entity() {
        if ( (this._pickOption.exclude_category?.indexOf( ViewerDefs.Category.ENTITY ) ?? -1) !== -1 ) {
            return;
        }
        this._withEntityPass( this._viewer.entity_draw_counts, () => this._scene.draw_bake_entity( this ) );
    }

    /**
     * @summary 点群を描画
     */
    protected _draw_point_cloud() {
        const is_excluded = (
            this._pickOption.exclude_category &&
            this._pickOption.exclude_category.indexOf( ViewerDefs.Category.POINT_CLOUD ) !== -1
        );
        if ( is_excluded ) {
            return;
        }

        for ( let i=0; i<this._point_cloud_collection.length; ++i ) {

            const point_cloud = this._point_cloud_collection.get( i );
            if ( !point_cloud.getVisibility() ) {
                continue;
            }

            const pcb_collector = new PointCloudBoxCollector( this, 0 );
            const traverse_result = pcb_collector.traverse( point_cloud );

            if ( traverse_result.visible_boxes.length > 0 ) {
                this._pushPointCloudToRidMap( point_cloud );
            }

            const mat = point_cloud.getMatrix( MATRIX_BUF_1 );
            const obj_to_clip = GeoMath.mul_GA( this.gocs_to_clip, mat, mat );
            const builtin = point_cloud.getMaterial().is_builtin;
            this._glenv.invalidateStateCacheAround( builtin );
            point_cloud.getMaterial().invalidateFrameParameters();
            this._glenv.invalidateStateCacheAround( builtin );
            for ( const ro of traverse_result.visible_boxes ) {
                ro.draw( this, obj_to_clip );
            }

            point_cloud.provider.flushQueue();
        }
    }

    /**
     * @summary B3Dを描画
     */
    protected _draw_b3d()
    {
        const exclude = this._pickOption.exclude_category;
        // 除外されたカテゴリのシーンは RID を書かない (書くと誤ピックになる)
        const accept = exclude ? ( scene: B3dSceneBase ) => exclude.indexOf( scene.pick_category ) === -1 : undefined;
        this._withEntityPass( this._viewer.b3d_draw_counts, () => this._viewer.b3d_collection.draw( this, accept ) );
    }

    protected _draw_extras()
    {
    }

    protected _draw_sky_layer()
    {
    }

    /**
     */
    get pick_result(): Viewer.PickResult | undefined {
        return this._pick_result;
    }


    getOriginalCamera(): Camera
    {
        return this._org_camera;
    }


    getOriginalVolumePlanes(): Vector4[]
    {
        return this._org_camera.createRenderInfo().volume_planes;
    }

}


/**
 * 描画対象
 */
export const enum RenderTarget {

    /**
     * 通常のシーン描画
     */
    SCENE = "SCENE",

    /**
     * マウスピックなど、RID取得を目的とした描画
     */
    RID = "RID",

};



export const ListOfRenderTarget = [
    RenderTarget.SCENE,
    RenderTarget.RID,
];


export interface ClampEntityData {
    entity: Entity,
    primitives: [primitive: Primitive, rflake: RenderFlake][]
}


/**
 * 描画中のシーンのコピー先 ({@link FrameBuffer} もこの形を持つ)
 *
 * @internal
 */
export interface CopyTarget {
    readonly render_pass: RenderPass;
    readonly targets:     RenderPass.Targets;
    readonly width:       number;
    readonly height:      number;
}


/**
 * 描き終えた不透明シーンのコピー。画面解像度。
 *
 * @internal
 */
export interface SceneSnapshot {
    /** 深度 (DEPTH24_STENCIL8)。地形・B3D・点群・エンティティが入る */
    depth: GpuTexture;
    /** カラー。HDR パスでは線形 (RGBA16F)、表示色のバッファからは表示色 (RGBA8) */
    color: GpuTexture;
}


} // namespace RenderStage



const MATRIX_BUF_1 = GeoMath.createMatrix();
const GPU_LAYER_SUN_BUF = GeoMath.createVector3();
const _gpu_layer_targets = new WeakMap<RenderPass, GpuLayer.Target>();



export default RenderStage;
