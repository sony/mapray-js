import BindingBlock from "./animation/BindingBlock";
import EasyBindingBlock from "./animation/EasyBindingBlock";
import RenderStage, { facedState } from "./RenderStage";
import CullViews from "./CullViews";
import CullGrid from "./CullGrid";
import RenderableMerger from "./RenderableMerger";
import LodHistogram from "./LodHistogram";
import Viewer from "./Viewer";
import GLEnv from "./GLEnv";
import GeoMath, { Matrix, Vector3, Vector4 } from "./GeoMath";
import Primitive from "./Primitive";
import Entity from "./Entity";
import EntityRegion from "./EntityRegion";
import ModelMaterial from "./ModelMaterial";
import { setPbrDebugMode } from "./StageBlocks";
import SurfaceMaterial from "./SurfaceMaterial";
import { DEFAULT_INFLUENCE_DISTANCE_M } from "./PunctualGrid";
import Loader from "./Loader";
import FrameBuffer from "./FrameBuffer";
import TextureFormat from "./gpu/TextureFormat";
import SamplerState from "./gpu/SamplerState";
import Device from "./gpu/Device";
import RenderState from "./gpu/RenderState";
import { ExtraRenderer } from "./ExtraRenderer";
import PMREMGenerator from "./PMREMGenerator";
import RGBELoader from "./RGBELoader";
import type Resource from "./Resource";
import { URLResource } from "./Resource";
import type FrameTextures from "./FrameTextures";
import type GpuTexture from "./gpu/GpuTexture";
import ResourceCache from "./ResourceCache";
import MaterialHook from "./MaterialHook";
import Node from "./Node";
import Mesh, { MeshData } from "./Mesh";
import type PbrMaterial from "./PbrMaterial";
import Texture, { SourceImage, PixelData } from "./Texture";
import type ModelTexture from "./ModelTexture";
import type ModelMesh from "./ModelMesh";
import * as MeshPrimitives from "./MeshPrimitives";
import type { Renderable, PipelineCheckPart } from "./MeshNode";
import type InstancedMeshNode from "./InstancedMeshNode";
import type LightShadow from "./LightShadow";
import type GeospatialAnchor from "./GeospatialAnchor";
import type Light from "./Light";
import type Atmosphere from "./Atmosphere";
import type DeviceProfile from "./DeviceProfile";
import type V2SceneBuilder from "./scenev2/V2SceneBuilder";
import type SceneDataset from "./scenev2/SceneDataset";
import type GlobalClock from "./scenev2/GlobalClock";
import type SceneAnimation from "./scenev2/SceneAnimation";
import type ModelContainer from "./ModelContainer";
import { MaprayError, LogCode, LogSource } from "./MaprayError";
import { Enum, type EnumType } from "./util/type";
import type { WritableDebugStats } from "./DebugStats";


/** すべてのライトチャンネル (Light.ALL_LIGHT_CHANNELS と同値。Light を値として import すると循環するため複製) */
const ALL_LIGHT_CHANNELS = 0xFFFFFFFF;


/**
 * エンティティのレンダーステート
 *
 * エンコーダはパイプラインを作るときにこれが要る。書いていないエントリは {@link RenderState} の既定の値になる。
 */
const ENTITY_STATE = ( () => {
    /** ステンシルの片面。前後で `depth_fail_op` だけが違う。モデル・水面のマーク (0x80) があるピクセルでは数えない */
    const face = ( depth_fail_op: RenderState.StencilOp ) => ( {
        compare:       RenderState.CompareFunc.EQUAL,
        fail_op:       RenderState.StencilOp.KEEP,
        depth_fail_op,
        pass_op:       RenderState.StencilOp.KEEP,
    } );
    /** 色を塗る側。前後で同じ */
    const mark_face = {
        compare:       RenderState.CompareFunc.ALWAYS,
        fail_op:       RenderState.StencilOp.KEEP,
        depth_fail_op: RenderState.StencilOp.KEEP,
        pass_op:       RenderState.StencilOp.REPLACE,
    };
    const zero_face = {
        compare:       RenderState.CompareFunc.NOT_EQUAL,
        fail_op:       RenderState.StencilOp.ZERO,
        depth_fail_op: RenderState.StencilOp.ZERO,
        pass_op:       RenderState.StencilOp.ZERO,
    };

    return {
        /** 不透明プリミティブ */
        opaque: new RenderState( {
            blend: null, depth_write: true,
        } ),
        /** 半透明プリミティブ (SCENE) */
        translucent: new RenderState( {
            blend: RenderState.ALPHA_BLEND, depth_write: false,
        } ),
        /** 半透明プリミティブ (RID)。ブレンドしない */
        translucent_rid: new RenderState( {
            blend: null, depth_write: false,
        } ),
        /** アンカーの隠れる部分。深度テストを切って半透明で出す */
        anchor_hidden: new RenderState( {
            blend: RenderState.ALPHA_BLEND, depth_test: false, depth_write: false,
        } ),
        /** アンカーの隠れる部分 (RID)。強制的に描く */
        anchor_hidden_rid: new RenderState( {
            blend: null, depth_test: false, depth_write: false,
        } ),
        /**
         * アンカーのそれ以外の部分。通常の描画
         *
         * `_draw_anchor_primitives` は同じプリミティブを 2 度描く。ブレンドは
         * 隠れる部分から引き継いだまま有効で、深度だけが戻る
         */
        anchor_visible: new RenderState( {
            blend: RenderState.ALPHA_BLEND, depth_write: true,
        } ),
        /** アンカーのそれ以外の部分 (RID) */
        anchor_visible_rid: new RenderState( {
            blend: null, depth_write: true,
        } ),
        /** クランプの下準備。色を書かず、表裏で増減を分けてステンシルへ積む */
        stencil_setup: new RenderState( {
            blend: null, depth_write: false, color_write: false,
            cull: RenderState.CullMode.NONE,
            stencil: {
                front:     face( RenderState.StencilOp.DECREMENT_WRAP ),
                back:      face( RenderState.StencilOp.INCREMENT_WRAP ),
                reference: 0,
                read_mask: 0x80,
                write_mask: 0x7f,
            },
        } ),
        /** モデル・水面の不透明面。BAKE が上に塗らないようマークのビットを立てる */
        opaque_marked: new RenderState( {
            blend: null, depth_write: true,
            stencil: {
                front: mark_face, back: mark_face,
                reference: 0x80, read_mask: 0x80, write_mask: 0x80,
            },
        } ),
        /** クランプの色塗り (SCENE)。深度テストを切ってステンシルだけで抜く。`draw_with_stencil` は両面を描く */
        stencil_color: new RenderState( {
            blend: RenderState.ALPHA_BLEND, depth_test: false, depth_write: false,
            cull: RenderState.CullMode.NONE,
            stencil: { front: zero_face, back: zero_face, reference: 0, read_mask: 0x0f, write_mask: 0x7f },
        } ),
        /** クランプの色塗り (RID) */
        stencil_color_rid: new RenderState( {
            blend: null, depth_test: false, depth_write: false,
            cull: RenderState.CullMode.NONE,
            stencil: { front: zero_face, back: zero_face, reference: 0, read_mask: 0x0f, write_mask: 0x7f },
        } ),
    };
} )();


/**
 * モデルシーン
 *
 * 表示するエンティティを管理するクラスである。
 * インスタンスは {@link mapray.Viewer.scene} から得ることができる。
 *
 */
class Scene {

    private _viewer: Viewer;

    private _glenv: GLEnv;


    private _enode_list: Scene.ENode[];

    private _loaders: Loader[];

    private _animation: BindingBlock;

    private readonly _root: Node;

    // シーンに接続された GeospatialAnchor (毎フレームの標高再評価用)
    private readonly _anchors: Set<GeospatialAnchor> = new Set();

    // 木から収集した Renderable (フレーム毎に再利用する事前確保配列)
    private readonly _renderables: Renderable[] = [];

    // 木から収集した Light (フレーム毎に再利用する事前確保配列)
    private readonly _lights: Light[] = [];

    // ライトの追加/削除/パラメータ変更/移動で増加 (PunctualGrid の dirty skip 用)
    private _light_version: number = 0;

    // シーンに接続されている Light の数
    private _num_connected_lights: number = 0;

    // 描画前にパイプラインの検証を開始するノード ({@link requestPipelineCheck})。
    private readonly _pipeline_checks = new Set<Node>();

    private readonly _pipeline_check_parts: PipelineCheckPart[] = [];

    // updateNodeFrame を実行したフレーム番号 (フレーム内の再実行を防ぐ)
    private _node_frame_stamp: number = -1;

    // ノードが木の形・位置・描く物を変えるたびに進める番号と、updateNodeFrame が最後に木を収集したときの値
    private _tree_version: number = 0;
    private _node_tree_stamp: number = -1;

    // 今フレームの主カメラの位置 (GOCS)。InstancedMeshNode のレベルの選択用
    private readonly _frame_camera_position: Vector3 = GeoMath.createVector3();

    // 今フレームの可視性を判定するビュー (視点空間) と GOCS → 視点空間、影のカスケードのライト VP の作業領域
    private readonly _frame_views: CullViews = CullViews.create();
    private readonly _frame_gocs_to_view: Matrix = GeoMath.createMatrix();
    private readonly _frame_cascade_vp: Float32Array = new Float32Array( 16 * ( CullViews.MAX_VIEWS - 1 ) );

    // 今フレームの収集で、境界球が主カメラのビューに入らなかったインスタンスの群の数
    private _frame_culled_groups: number = 0;

    // 判定のビューを作ったときの入力 (主カメラ・キャンバス・カリング・影)。同じフレームで変われば、ビューに依る部分だけをやり直す
    private readonly _frame_view_key: Float64Array = new Float64Array( VIEW_KEY_LENGTH );
    private _frame_view_shadow: LightShadow | null = null;

    // 今フレームに収集した InstancedMeshNode と、そのレベルの Renderable が _renderables で始まる位置 (ビューだけのやり直し用)
    private readonly _frame_instanced: InstancedMeshNode[] = [];
    private readonly _frame_instanced_starts: number[] = [];
    private readonly _renderables_prev: Renderable[] = [];
    // 不透明の Renderable を群にまとめる整列の作業域 (variant・マテリアル・メッシュ → 鍵の順の番号と、現れたものの一覧)
    private readonly _draw_ranks: Map<object, number> = new Map();
    private readonly _draw_programs: ModelMaterial[] = [];
    private readonly _draw_materials: PbrMaterial[] = [];
    private readonly _draw_meshes: Mesh[] = [];
    // 現れたセルの順の鍵 ({@link cellOrder}) → 鍵の順の番号と、現れたものの一覧
    private readonly _draw_cell_ranks: Map<number, number> = new Map();
    private readonly _draw_cells: number[] = [];
    private readonly _merger: RenderableMerger = new RenderableMerger( this );

    private _culling: boolean = true;

    // 単独の Renderable の平面の判定を区画ごとに先に行う格子と、それを使うか
    private readonly _cull_grid: CullGrid = new CullGrid();
    private _cull_grid_enabled: boolean = true;

    // 画面誤差の許容値の係数 ({@link lod_factor}) と、undefined を設定したときに戻る DeviceProfile の値。_used は選択に使う値 (validLodFactor)
    private _lod_factor: number = 1;
    private _lod_factor_default: number = 1;
    private _lod_factor_used: number = 1;
    private _lod_fade_frames: number = 12;
    private _lod_fade_frames_used: number = 12;

    // 主描画の三角形数の予算 (無ければ undefined)、選択に使う三角形数 (範囲外なら undefined)、予算を求める収集で作る許容値ごとの三角形数の表と、表を作っている収集中か
    private _lod_budget: Readonly<Scene.LodBudget> | undefined = undefined;
    private _lod_budget_used: number | undefined = undefined;
    private readonly _lod_histogram: LodHistogram = new LodHistogram();
    private _lod_measuring: boolean = false;

    // 今の収集の許容値 τ' (Pixels)、それを表の番号で表したもの (予算で求めていなければ NaN) と番号の基準の τ
    private _lod_effective: number = LOD_PIXELS;
    private _lod_effective_index: number = NaN;
    private _lod_effective_base: number = NaN;

    // 予算に収まる許容値で選び直す収集のときの、予算を求めた収集の番号 (選び直していなければ -1)
    private _lod_basis_serial: number = -1;

    // 収集中に辿っている LodNode の選んだレベルの入れ子の深さと、LodNode の選んだレベルから出た Renderable (添字) の印
    private _lod_level_depth: number = 0;
    private _lod_covered: Uint8Array = new Uint8Array( 0 );

    // 今フレームの主カメラの焦点距離 K (Pixels) と近面距離 (m)。画面誤差に使う
    private _frame_focal_length: number = NaN;
    private _frame_near: number = NaN;

    // 木を収集するたびに増える番号 (Node の読み出し用の値の有効判定) と、今の収集で辿った LodNode の数
    private _collect_serial: number = 0;
    private _frame_lod_nodes: number = 0;
    /** Scene ファイル v2 の状態 */
    private _v2?: V2SceneBuilder;


    // BAKE エンティティが種別判定に読む深度。地表 / 構造物 / 両方の 3 枚。
    private _frame_buffer_for_ground_texture : FrameBuffer | undefined;
    private _frame_buffer_for_structure_texture: FrameBuffer | undefined;
    private _frame_buffer_for_ground_and_structure_texture: FrameBuffer | undefined;

    // PBR モデル IBL specular 用 prefiltered cubemap 生成器。
    // {@link loadEnvironmentMap} が HDR file を読んだ際にここへ登録される。
    private _environment_map_generator?: PMREMGenerator;

    private _environment_map: string | null = null;

    private readonly _env_map_loading = new Map<string, Promise<void>>();
    // 読み込まれていないことをログにした environment_map の id
    private _reported_environment_map: string | null = null;

    /**
     * atmosphere-driven bake の再焼成間隔の下限。
     * 生成器の遅延初期化より前に設定された場合に備えて保持する。
     */
    private _env_map_stride_cap?: 1 | 4 | 16 | "off";

    // PBR の機能 tier。ModelMaterial.optionsFor が読み、clearcoat / sheen / iridescence / anisotropy と specular / diffuse roughness のテクスチャを抑止する。
    private _pbr_quality: Scene.PbrQuality = "full";

    // 局所光源 (ライトグリッド) の描画品質
    private _punctual_quality: Scene.PunctualQuality = "standard";

    // 局所光源が届く最大距離 (m)。{@link Scene.setPunctualDistance}。
    private _punctual_distance: number = DEFAULT_INFLUENCE_DISTANCE_M;
    private _ground_punctual: boolean = true;
    private _ground_light_receive_mask: number = ALL_LIGHT_CHANNELS;

    private readonly _resource_cache: ResourceCache = new ResourceCache();

    // 水面などが読む「描き終えた不透明シーン」のカラーと深度。コピー元と同じ形式で
    // 持つ: HDR FBO (RGBA16F、線形) と、表示色のバッファ (RGBA8、LDR 直描画のキャンバス)。
    private _frame_buffer_for_scene_snapshot_hdr: FrameBuffer | undefined;
    private _frame_buffer_for_scene_snapshot_ldr: FrameBuffer | undefined;


    /**
     * @param viewer  Viewer インスタンス (未構築)
     * @param glenv   GLEnv インスタンス
     * @internal
     */
    constructor( viewer: Viewer, glenv: GLEnv )
    {
        this._viewer     = viewer;
        this._glenv      = glenv;
        this._enode_list = [];  // ENode のリスト
        this._loaders    = [];  // 現在読み込み中の SceneLoader (取り消し用)

        const animation = new EasyBindingBlock();
        animation.addDescendantUnbinder( () => { this._unbindDescendantAnimations(); } );
        // @ts-ignore
        this._animation = animation;

        this._root = new Node();
        this._root._setScene( this );

        // 深度はシーン FBO と同じ DEPTH24_STENCIL8。blitFramebuffer は深度の内部形式が
        // 一致しないと INVALID_OPERATION になる。
        const depth_option: FrameBuffer.DepthContainerOption = {
            type: FrameBuffer.ContainerType.TEXTURE,
            option: {
                format: TextureFormat.Format.DEPTH24_STENCIL8,
            },
        };

        const width = this._viewer.camera.canvas_size.width;
        const height = this._viewer.camera.canvas_size.height;
        const depth_only = () => new FrameBuffer( this._glenv, width, height, { depth_container: depth_option } );

        this._frame_buffer_for_ground_texture = depth_only();
        this._frame_buffer_for_structure_texture = depth_only();
        this._frame_buffer_for_ground_and_structure_texture = depth_only();

        // blit はマルチサンプルのコピー元に内部形式の一致を要求するので、コピー元ごとに
        // 同じ形式の 1 枚を持つ。FrameBuffer は遅延初期化なので、使わない側は確保されない。
        // 透過マテリアルはコピーをミップマップで読む (RenderStage.beginSnapshotMipmaps) ので全レベルを持たせる。
        const snapshot = ( format: TextureFormat.Format ) =>
            new FrameBuffer( this._glenv, width, height, {
                color_containers: [{
                    type: FrameBuffer.ContainerType.TEXTURE,
                    option: { format, sampler: SamplerState.LINEAR_CLAMP, mipmap: true },
                }],
                depth_container: depth_option,
            } );
        this._frame_buffer_for_scene_snapshot_hdr = snapshot( TextureFormat.Format.RGBA16F );
        this._frame_buffer_for_scene_snapshot_ldr = snapshot( TextureFormat.Format.RGBA8 );
    }


    /**
     * WebGL レンダリングコンテキスト情報
     * @internal
     */
    get glenv(): GLEnv { return this._glenv; }


    /**
     * this を保有する親オブジェクト
     */
    get viewer(): Viewer { return this._viewer; }


    /**
     * ログを出す ({@link Viewer.addEventListenerForLog})。
     *
     * @param error   出す内容
     * @param source  `error` に出どころが無いときの出どころ
     * @internal
     */
    log( error: MaprayError, source: LogSource = LogSource.RENDERING ): void
    {
        this._viewer.log( error, source );
    }


    /**
     * 環境マップ生成器 (遅延初期化)。
     * 初回呼び出しで PMREMGenerator を構築し、以降キャッシュした同じインスタンスを返す。
     * HDR ファイル読み込みが行われないシーン (= PBR モデルが env_register を使わない) では
     * インスタンスは構築されず GPU リソースを浪費しない。
     *
     * @internal
     */
    get environment_map_generator(): PMREMGenerator
    {
        if ( !this._environment_map_generator ) {
            this._environment_map_generator = new PMREMGenerator( this._glenv, error => this.log( error ) );
            // 生成前に設定された再焼成間隔の下限を引き継ぐ
            if ( this._env_map_stride_cap !== undefined ) {
                this._environment_map_generator.setAtmosphereDrivenStrideCap( this._env_map_stride_cap );
            }
        }
        return this._environment_map_generator;
    }


    /**
     * 指定 ID の環境マップが登録済みかどうかを取得する
     *
     * @param id  環境マップの ID
     */
    hasEnvironmentMap( id: string ): boolean
    {
        return !!this._environment_map_generator && this._environment_map_generator.checkEnvironmentMap( id );
    }


    /**
     * スペキュラ IBL に使用する環境マップの ID (未設定時は `null`)
     *
     * `null` のとき、または選んだ環境マップがまだ読み込み中か読み込みに失敗したとき、PBR モデルは大気 LUT から算出した IBL を使用する。
     */
    get environment_map(): string | null { return this._environment_map; }


    /**
     * スペキュラ IBL に使用する環境マップを選択する
     *
     * 読み込み中の ID も選べる。読み込みに失敗したときは、描画時にログを出して大気ベースの IBL を使う。
     *
     * @param id  {@link loadEnvironmentMap} または {@link enableAtmosphereDrivenEnvironmentMap} で登録した環境マップの ID (`null` で大気ベースの IBL に戻す)
     * @throws Error  `id` が登録済みでも読み込み中でもない場合 (選択は変わらない)
     */
    setEnvironmentMap( id: string | null ): void
    {
        if ( id !== null && !this.hasEnvironmentMap( id ) && !this._env_map_loading.has( id )
             && !this._environment_map_generator?.isAtmosphereDrivenBake( id ) ) {
            throw new Error( `[Scene] environment map '${id}' is neither registered nor loading` );
        }
        this._environment_map = id;
    }


    /**
     * 使う環境マップのテクスチャ。選択が無いか、選択した id がまだ登録されていなければ `undefined`
     *
     * @internal
     */
    environmentTexture(): GpuTexture | undefined
    {
        const id = this._environment_map;
        return id && this.hasEnvironmentMap( id )
            ? this._environment_map_generator!.getEnvironmentMap( id )?.colorTexture() ?? undefined
            : undefined;
    }


    /**
     * 選択中の環境マップをフレーム資源表の `env_cubemap` へ登録する (使えなければ外す)
     *
     * @internal
     */
    registerEnvironmentTextureTo( frame: FrameTextures ): void
    {
        const id = this._environment_map;
        const target = this.environmentTexture();
        // 読み込み中の id は、読み終えれば使われる。ここに来る未登録の id は読み込みに失敗したもの。
        // 毎フレーム呼ばれるので同じ id は 1 回だけログを作る
        if ( id && !this.hasEnvironmentMap( id ) && !this._env_map_loading.has( id ) && id !== this._reported_environment_map ) {
            this._reported_environment_map = id;
            this.log( new MaprayError( LogCode.MISSING_REFERENCE,
                `environment map '${id}' is not loaded; image based lighting uses the atmosphere`, { feature: "environment map" } ) );
        }
        if ( target ) {
            frame.set( "env_cubemap", target );
        }
        else {
            frame.delete( "env_cubemap" );
        }
    }


    /**
     * Radiance HDR (`.hdr`) ファイルを読み込み、環境マップとして `id` で登録する
     *
     * 実際に使用するには {@link setEnvironmentMap} で選択する。同じ `id` の読み込み中に呼んだ場合は、その読み込みの Promise を返す。
     * 入力画像は 1024×512 の正距円筒図法 (Equirectangular) である必要があり、異なる解像度の場合はエラーログを出力して登録しない。
     *
     * @param id        環境マップの ID
     * @param resource  HDR ファイルの URL または {@link Resource}
     * @throws Error    `id` の環境マップがすでに登録されている場合 (Promise を返す前に投げる)
     */
    loadEnvironmentMap( id: string, resource: string | Resource ): Promise<void>
    {
        if ( this.hasEnvironmentMap( id ) ) {
            throw new Error( `[Scene] environment map '${id}' is already registered` );
        }
        // 同じ id の同時呼び出しは進行中の読み込みを共有する
        const pending = this._env_map_loading.get( id );
        if ( pending ) {
            return pending;
        }
        const loader: RGBELoader = new RGBELoader( this, resource, {
            onData: ( buffer: RGBELoader.HDRData ) => {
                if ( buffer.width !== PMREMGenerator.IMAGE_WIDTH || buffer.height !== PMREMGenerator.IMAGE_HEIGHT ) {
                    const message = `HDR image '${id}' must be ${PMREMGenerator.IMAGE_WIDTH}×${PMREMGenerator.IMAGE_HEIGHT} (got ${buffer.width}×${buffer.height})`;
                    // 空のデータは RGBELoader が読めなかった理由をログ済み
                    if ( buffer.byte_buffer ) {
                        const url = loader.resource instanceof URLResource ? loader.resource.url : undefined;
                        // load() の失敗として RGBELoader がログにする
                        throw new MaprayError( LogCode.INVALID_VALUE, message, { feature: "environment map size", url } );
                    }
                    throw new Error( "[Scene] " + message );
                }
                const byte_buffer = buffer.byte_buffer;
                if ( byte_buffer ) {
                    this.environment_map_generator.fromHDRImage( id, byte_buffer );
                }
            },
        } );
        const promise = loader.load().finally( () => { this._env_map_loading.delete( id ); } );
        this._env_map_loading.set( id, promise );
        return promise;
    }


    /**
     * Atmosphere LUT 更新後に Viewer から呼ばれ、登録済み env_id を自動 bake する。
     * PMREMGenerator が未初期化なら no-op (GPU リソースを浪費しない)。
     * @internal
     */
    tickAtmosphereDrivenEnvironmentMaps( atmosphere: Atmosphere ): void
    {
        this._environment_map_generator?.tickAtmosphereDrivenBakes( atmosphere );
    }


    /**
     * 大気 SkyView LUT から環境マップを生成して `id` で登録し、以後 `interval` フレームごとに再ベイクする
     *
     * 時刻や大気パラメータの変化が PBR モデルの環境反射に動的に反映される。使用する環境マップの選択は {@link setEnvironmentMap} で行う。
     * 登録時点で即座に初回ベイクを実行し、登録済みの `id` で再度呼び出した場合は更新間隔のみを変更する。
     * 更新間隔は {@link Viewer.applyDeviceProfile} で設定された `pbr.env_map_stride` の下限より短くはならない。
     *
     * @param id        環境マップの ID
     * @param interval  再ベイク間隔 (フレーム数、1 以上の整数)
     * @throws Error    `Viewer` に `Atmosphere` が設定されていない場合
     */
    enableAtmosphereDrivenEnvironmentMap( id: string, interval: number ): void
    {
        const atmosphere = this._viewer.atmosphere;
        if ( !atmosphere ) {
            throw new Error( "[Scene] enableAtmosphereDrivenEnvironmentMap needs a viewer with an atmosphere" );
        }
        this.environment_map_generator.enableAtmosphereDrivenBake( id, atmosphere, interval );
    }


    /**
     * {@link enableAtmosphereDrivenEnvironmentMap} による環境マップの自動再ベイクを停止する
     *
     * 最後に生成された環境マップ自体は登録されたまま保持される。
     *
     * @param id  環境マップの ID
     */
    disableAtmosphereDrivenEnvironmentMap( id: string ): void
    {
        this._environment_map_generator?.disableAtmosphereDrivenBake( id );
    }


    /**
     * atmosphere-driven 環境マップの自動再焼成間隔の下限を一括設定する。
     * (DeviceProfile.PbrSettings.env_map_stride 連動用)
     *
     * `"off"` は自動再焼成を停止し、atmosphere 指定時は現在の大気で 1 回だけ
     * 焼き直す (1-shot)。生成器が未初期化でも設定は保持され、遅延生成時に
     * 引き継がれる。
     *
     * @internal
     */
    setAtmosphereDrivenStrideCap( cap: 1 | 4 | 16 | "off", atmosphere?: Atmosphere ): void
    {
        this._env_map_stride_cap = cap;
        this._environment_map_generator?.setAtmosphereDrivenStrideCap( cap, atmosphere );
    }


    /**
     * 登録済の atmosphere-driven 環境マップを一括解除する。
     *
     * @internal
     */
    disableAllAtmosphereDrivenEnvironmentMaps(): void
    {
        this._environment_map_generator?.disableAllAtmosphereDrivenBakes();
    }


    /**
     * PBR モデルの描画品質ティア (既定値: `"full"`)。{@link Scene.PbrQuality} を参照。
     *
     * クリアコート・シーン・イリデッセンス・異方性・透過の各拡張レイヤ、およびスペキュラ・ディフューズラフネスのテクスチャを有効にするかを制御する。
     */
    get pbr_quality(): Scene.PbrQuality { return this._pbr_quality; }


    /**
     * PBR モデルの描画品質ティアを設定する。{@link Viewer.applyDeviceProfile} 経由でも、
     * 直接呼び出してもよい。設定後にシェーダバリアントを解決するモデル (新規に読み込む `ModelEntity`、
     * 初回描画またはマテリアル構成が変化したシーングラフノード) から反映され、すでにバリアント解決済みのモデルには影響しない。
     *
     * @param quality  描画品質ティア
     *
     * @throws Error  `quality` が {@link Scene.PbrQuality} の値でない場合
     */
    setPbrQuality( quality: Scene.PbrQuality ): void
    {
        if ( !PBR_QUALITIES.includes( quality ) ) {
            throw new Error( "unknown PBR quality: " + String( quality ) );
        }
        this._pbr_quality = quality;
    }


    /**
     * シーングラフのライトの描画品質 (既定値: `"standard"`)。{@link Scene.PunctualQuality} を参照。
     *
     * `"off"` のとき、シーングラフのライト ({@link PointLight}・{@link SpotLight}・{@link DirectionalLight})
     * によるライティングを行わない。
     */
    get punctual_quality(): Scene.PunctualQuality { return this._punctual_quality; }


    /**
     * シーングラフのライトの描画品質を設定する。{@link Viewer.applyDeviceProfile} 経由でも、
     * 直接呼び出してもよい。次フレームから反映される。
     *
     * @param quality  描画品質
     *
     * @throws Error  `quality` が {@link Scene.PunctualQuality} の値でない場合
     */
    setPunctualQuality( quality: Scene.PunctualQuality ): void
    {
        if ( !PUNCTUAL_QUALITIES.includes( quality ) ) {
            throw new Error( "unknown punctual quality: " + String( quality ) );
        }
        const was_off = this._punctual_quality === "off";
        this._punctual_quality = quality;
        if ( was_off && quality !== "off" && this._num_connected_lights > 0 ) {
            this._precompilePunctualVariants();
        }
    }


    /**
     * 局所光源 ({@link PointLight}・{@link SpotLight}) の最大影響距離 (単位: メートル、既定値: 200)
     *
     * 各ライトの `range` はこの距離でクランプされ、カメラからの距離がこの値の 0.85 倍を超えると終端に向かってフェードアウトする。
     * {@link setPunctualDistance} に渡した値をそのまま返す (1 m 以下・有限でない値のときも描画は 200 m で行う)。
     */
    get punctual_distance(): number { return this._punctual_distance; }


    /**
     * 局所光源の最大影響距離を設定する。{@link Viewer.applyDeviceProfile} 経由でも、
     * 直接呼び出してもよい。次フレームから反映される。
     *
     * 値を大きくするとライトグリッドの深度スライスが粗くなり、遠方の局所光源もライティング計算の対象となるため描画負荷が増加する。
     *
     * 値はそのまま保持する。1 m 以下 (ライトグリッドの最前面の深度スライスの境界) と有限でない値では、既定値の 200 m で描画する。
     * 距離を置き換えたときは {@link Viewer.addEventListenerForLog} に `invalid_value` の warning を出す。有効な値で描画するまで、同じ警告は繰り返さない。
     *
     * @param meters  最大影響距離 (単位: メートル、1 m より大きい有限値)
     *
     * @throws TypeError  `meters` が数値でない場合
     */
    setPunctualDistance( meters: number ): void
    {
        if ( typeof meters !== "number" ) {
            throw new TypeError( "Scene.setPunctualDistance: meters must be a number" );
        }
        this._punctual_distance = meters;
    }


    /**
     * 地表がシーングラフのライト ({@link PointLight}・{@link SpotLight}・{@link DirectionalLight}) を受光するか (既定値: `true`)
     *
     * 地表は拡散反射 (Lambert) で受光する。受光するライトチャンネルは {@link ground_light_receive_mask} で選択できる。
     * {@link punctual_quality} が `"off"` の場合は無効となる。
     * シーン内にライトが存在しない場合は描画負荷は増えないが、ライトが画面上の広い範囲の地表を照らすほど地表の描画負荷が高くなる。
     */
    get ground_punctual_enabled(): boolean { return this._ground_punctual; }


    /**
     * 地表がシーングラフのライトを受光するかを設定する。{@link Viewer.applyDeviceProfile} 経由でも、
     * 直接呼び出してもよい。次フレームから反映される。
     *
     * @param enabled  受光する場合は `true`、受光しない場合は `false`
     */
    setGroundPunctualEnabled( enabled: boolean ): void
    {
        const was_enabled = this._ground_punctual;
        this._ground_punctual = enabled;
        if ( !was_enabled && enabled && this.punctual_ready ) {
            SurfaceMaterial.precompilePunctualVariants( this._viewer.material_cache );
            this._glenv.device.precompilePunctualPipelines( true, true );
        }
    }


    /**
     * 地表が受光するライトチャンネル (32 bit のビットマスク)
     *
     * {@link Light.light_mask} とのビット論理積が 0 となるライトからは地表が照らされない (ライトリンキング)。
     * {@link MeshNode.light_receive_mask} の地表版であり、既定値は全ビット有効 ({@link Light.ALL_LIGHT_CHANNELS})。
     */
    get ground_light_receive_mask(): number { return this._ground_light_receive_mask; }


    /**
     * 地表が受光するライトチャンネルを設定する
     *
     * @param mask  32 bit のビットマスク (符号なし 32 bit 整数に正規化される)
     */
    setGroundLightReceiveMask( mask: number ): void
    {
        this._ground_light_receive_mask = mask >>> 0;
    }


    /**
     * シーン単位のレンダリング資源キャッシュ
     * @internal
     */
    get resource_cache(): ResourceCache { return this._resource_cache; }


    /**
     * アニメーションパラメータ設定
     */
    get animation(): BindingBlock { return this._animation; }


    /**
     * シーングラフのルートノード
     *
     * 単位変換の無名ノードで、シーンの生成時に作られる。
     */
    get root(): Node { return this._root; }


    /**
     * ノードをシーングラフに追加
     *
     * node を {@link root} の子として追加する。`scene.root.addChild( node )` と同じで、node がすでに親を持つ場合は、
     * その親から取り除いてから追加する。
     *
     * @param node  追加するノード
     *
     * @throws Error  {@link Node.addChild} が追加できないノード (別のシーンのノード、シーンの root、別の Viewer の Scene が生成したメッシュを持つノードなど) を与えたとき
     */
    addNode( node: Node ): void
    {
        this._root.addChild( node );
    }


    /**
     * ノードをシーングラフから削除
     *
     * {@link root} の直下から node を取り除く。取り除かれた部分木は
     * シーンから切り離される。node が {@link root} の子でないときは何もしない。
     *
     * @param node  削除するノード
     */
    removeNode( node: Node ): void
    {
        this._root.removeChild( node );
    }


    /**
     * {@link MeshNode} に設定するメッシュを生成する (単位: メートル)
     *
     * - {@link MeshData.compute_bounding_sphere} を省略した場合は `true` となり、頂点位置からバウンディングスフィアを自動計算する。
     * - {@link MeshData.morph_targets} を指定すると、モーフターゲット付きのメッシュとして生成される。
     *
     * @param data メッシュデータ
     * @return 生成されたメッシュ
     *
     * @throws TypeError  `data.morph_targets` が配列でない場合、または `position` が欠損しているターゲットがある場合
     * @throws RangeError 以下のいずれかに該当する場合:
     * - ターゲット数が 9 個以上
     * - メッシュが頂点を持たない (`data.morph_targets` を指定した場合)
     * - `vertices` の長さが頂点要素数で割り切れない (`data.morph_targets` を指定した場合)
     * - 差分配列の長さが `頂点数 × 3` でない
     * @throws Error      以下のいずれかに該当する場合:
     * - 頂点情報に存在しない法線・接線の差分が指定されている
     * - 差分データが GPU のテクスチャサイズ制限を超えている
     */
    createMesh( data: MeshData ): ModelMesh
    {
        return new Mesh( this._glenv, data, true );
    }


    /**
     * テクスチャを生成
     *
     * {@link PbrMaterial} のテクスチャ参照に設定するテクスチャを生成する。
     * 基本色・自己発光・鏡面反射色・光沢色のテクスチャは `options.srgb` を `true` にする (シェーダはテクセルを線形として読む)。
     *
     * @param image    元画像、またはピクセルデータ
     * @param options  オプション
     * @return         テクスチャ
     */
    createTexture( image: SourceImage | PixelData, options?: ModelTexture.Option ): ModelTexture
    {
        return new Texture( this._glenv, image, { srgb: options?.srgb, flip_y: options?.flip_y } );
    }


    /**
     * 直方体メッシュを生成
     *
     * 原点を中心とする直方体を生成する。寸法の単位はメートル。
     *
     * @param options  オプション
     * @return         メッシュ
     */
    createBoxMesh( options?: Scene.BoxMeshOption ): ModelMesh
    {
        return MeshPrimitives.createBoxMesh( this._glenv, options );
    }


    /**
     * 平面メッシュを生成
     *
     * 原点を中心とし XY 平面に置かれた平面 (法線 +Z) を生成する。
     * 寸法の単位はメートル。
     *
     * @param options  オプション
     * @return         メッシュ
     */
    createPlaneMesh( options?: Scene.PlaneMeshOption ): ModelMesh
    {
        return MeshPrimitives.createPlaneMesh( this._glenv, options );
    }


    /**
     * 球メッシュを生成
     *
     * 原点を中心とする球 (極は Y 軸) を生成する。半径の単位はメートル。
     *
     * @param options  オプション
     * @return         メッシュ
     */
    createSphereMesh( options?: Scene.SphereMeshOption ): ModelMesh
    {
        return MeshPrimitives.createSphereMesh( this._glenv, options );
    }


    /**
     * 円柱メッシュを生成
     *
     * 原点を中心とし軸を Y 軸とする円柱を生成する。寸法の単位はメートル。
     *
     * @param options  オプション
     * @return         メッシュ
     */
    createCylinderMesh( options?: Scene.CylinderMeshOption ): ModelMesh
    {
        return MeshPrimitives.createCylinderMesh( this._glenv, options );
    }


    /**
     * 円錐メッシュを生成
     *
     * 原点を中心とし軸を Y 軸、頂点を +Y 側とする円錐を生成する。
     * 寸法の単位はメートル。
     *
     * @param options  オプション
     * @return         メッシュ
     */
    createConeMesh( options?: Scene.ConeMeshOption ): ModelMesh
    {
        return MeshPrimitives.createConeMesh( this._glenv, options );
    }


    /**
     * トーラスメッシュを生成
     *
     * 原点を中心とし XY 平面に置かれたトーラス (穴の軸は Z 軸) を生成する。
     * 寸法の単位はメートル。
     *
     * @param options  オプション
     * @return         メッシュ
     */
    createTorusMesh( options?: Scene.TorusMeshOption ): ModelMesh
    {
        return MeshPrimitives.createTorusMesh( this._glenv, options );
    }


    /**
     * ライト状態の世代番号 (追加/削除/パラメータ変更/移動で増加)
     * @internal
     */
    get light_version(): number { return this._light_version; }


    /**
     * シーングラフから収集したライト (updateNodeFrame 後に有効)
     * @internal
     */
    get punctual_lights(): readonly Light[] { return this._lights; }


    /**
     * シーングラフから収集した Renderable (updateNodeFrame 後に有効)
     * @internal
     */
    get node_renderables(): readonly Renderable[] { return this._renderables; }


    /**
     * 同一メッシュ・マテリアルの Renderable を 1 回のインスタンス描画に統合する (メインカラーパスの不透明リストおよびシャドウ深度パス)
     * @internal
     */
    get renderable_merger(): RenderableMerger { return this._merger; }


    /**
     * 今フレームの収集で使用するカメラ位置 (GOCS)。メインカメラの値
     * @internal
     */
    get frame_camera_position(): Vector3 { return this._frame_camera_position; }


    /**
     * 今フレームの可視性を判定するビュー (メインカメラの視点空間)
     *
     * ビュー 0 はメインカメラの視体積、シャドウを描画する場合はビュー 1 + i がカスケード i のライト空間 AABB (光源側は開放)。
     * どのステージが先に収集してもメインカメラから構築するため、ピックが先に収集したフレームもメインカラーパスと同一の判定になる。
     * カリングを行わない場合、またはキャンバスが 0 サイズの場合は平面を持たない (全空間)。
     * @internal
     */
    get frame_views(): Readonly<CullViews> { return this._frame_views; }


    /**
     * 今フレームの収集で使用する GOCS から視点空間への変換 (メインカメラ)
     * @internal
     */
    get frame_gocs_to_view(): Matrix { return this._frame_gocs_to_view; }


    /**
     * シーングラフのカリングを行うかどうか
     *
     * `true` の場合は、フレーム収集時に各 Renderable (`InstancedMeshNode` はインスタンス単位) が入りうるビューを判定し、
     * メインカメラの視体積に入らないものをメインカラーパスで描画せず、シャドウのカスケード i のライト空間 AABB に入らないキャスタをそのカスケードのシャドウに描画しない。
     * メインカメラの視錐台外でカスケード内にあるキャスタは、シャドウパスのみに描画される。ピックパスはメインカメラの視体積に入るものを、さらにピックの視体積で絞り込む。
     * 既定値は `true`。3D Tiles・B3D・地形のカリングには影響しない。
     */
    get culling(): boolean { return this._culling; }


    /**
     * シーングラフのカリングを行うかどうかを設定
     *
     * `false` にすると、すべてのノードとインスタンスを描画する。描画結果はカリング有効時と変わらないため、
     * カリングの効果測定や、表示不具合がカリングに起因するかの切り分けに使用する。
     *
     * @param enabled  カリングを行うとき true、行わないとき false
     * @see {@link culling}
     */
    setCulling( enabled: boolean ): void { this._culling = enabled; }


    /**
     * PBR のデバッグ表示を設定
     *
     * すべてのシーンの PBR マテリアルに適用される。0 は通常表示で、1〜15 は UV・法線・メタリック・ラフネスなどの中間値を色として出力する
     * (割り当ては `shader/model.frag`)。開発用。
     *
     * @param mode  表示モード番号 (0〜15)
     * @internal
     */
    setPbrDebugMode( mode: number ): void { setPbrDebugMode( mode ); }


    /**
     * 単体の Renderable の視錐台平面判定を、グリッドセル単位で事前枝刈りするかどうかを設定 (既定値は true)
     *
     * 判定結果は同一であり、処理コストのみが変わる。グリッドの効果測定や、結果の一致確認に使用する。
     *
     * @param enabled  グリッドセルで判定するとき true
     * @internal
     */
    _setCullGridEnabled( enabled: boolean ): void { this._cull_grid_enabled = enabled; }


    /**
     * スクリーン空間誤差の許容係数 (0 より大きい有限値、既定値: 1。{@link Viewer.applyDeviceProfile} で `scene_graph.lod_factor` が適用された場合はその値)
     *
     * {@link setLodFactor} に渡した値をそのまま返す。0 以下・有限でない値のときは、係数 1 として LOD を選択する。
     *
     * シーングラフの LOD 選択では、スクリーン空間誤差 ρ (`Node.screen_error`、Pixels) が `1 × lod_factor` Pixels (描画バッファのピクセル単位) 以下となる
     * 最も粗いレベルを選択する ({@link LodNode}、および {@link InstancedMeshNode} の各インスタンス)。値が大きいほど粗いレベルが選択される (`B3dScene`・`Tiles3DScene` の係数と同じ向き)。
     * {@link LodNode} のレベル配下になくバウンディングスフィアを持つ単体の {@link MeshNode} は、マージン込みの投影半径 (`Node.screen_error`) がこの閾値以下の場合、
     * メインカラーパス・ピックパス・シャドウ深度パスのいずれにも描画されない ({@link culling} が `false` の場合は描画される)。
     * {@link lod_budget} が設定されている場合は、`1 × lod_factor` を起点としてトライアングルバジェット内に収まるまで引き上げられた実効許容誤差 τ' が閾値となる。
     */
    get lod_factor(): number { return this._lod_factor; }


    /**
     * スクリーン空間誤差の許容係数を設定する
     *
     * 次回のフレーム収集から反映される。`undefined` を指定した場合は、最後に適用したプロファイルの値
     * ({@link Viewer.applyDeviceProfile} の {@link DeviceProfile.SceneGraphSettings.lod_factor}、未適用時は `1`) に戻す。
     *
     * 値はそのまま保持する。0 以下・有限でない値では、係数 1 として LOD を選択する。
     *
     * @param factor  許容係数 (0 より大きい有限値)、または `undefined`
     *
     * @throws TypeError  `factor` が数値でも `undefined` でもない場合
     * @see {@link lod_factor}
     */
    setLodFactor( factor: number | undefined ): void
    {
        if ( factor !== undefined && typeof factor !== "number" ) {
            throw new TypeError( "Scene.setLodFactor: factor must be a number or undefined" );
        }
        this._lod_factor = factor ?? this._lod_factor_default;
        this._lod_factor_used = validLodFactor( this._lod_factor );
    }


    /**
     * DeviceProfile の lod_factor を、{@link setLodFactor} に undefined を与えたときの値にし、今の値にもする
     * @internal
     */
    setDefaultLodFactor( factor: number ): void
    {
        if ( typeof factor !== "number" ) {
            throw new TypeError( "Scene.setDefaultLodFactor: factor must be a number" );
        }
        this._lod_factor_default = this._lod_factor = factor;
        this._lod_factor_used = validLodFactor( factor );
    }


    /**
     * シーングラフのメインカラーパスにおけるトライアングルバジェット (既定値: `undefined` (制限なし)、`triangles` は 0 より大きい有限値)
     *
     * バジェットが設定されている場合、フレーム収集のたびにスクリーン空間誤差の許容値を `1 ×` {@link lod_factor} Pixels (描画バッファのピクセル単位) から、
     * メインカラーパスの三角形数がバジェット内に収まる最小の値 τ' まで引き上げ、
     * τ' を {@link LodNode} のレベル選択・{@link InstancedMeshNode} のインスタンス単位のレベル選択・単体の {@link MeshNode} の小サイズカリングのすべてに適用する。
     * スクリーン空間誤差が大きいオブジェクトほど詳細なレベルが維持される。`LodNode` の管理外にある単体の `MeshNode` は、マージン込みの投影半径 (`Node.screen_error`) が τ' 以下になると
     * メインカラーパス・ピックパス・シャドウ深度パスのいずれにも描画されなくなる ({@link culling} が `false` の場合やバウンディングスフィアを持たないメッシュは除外されない)。LOD レベルを持つノードは最粗レベルまで遷移する。
     * τ' は `τ · 2^(k / 4)` (`k = 1〜64`) のステップで探索され、`τ · 2^16` でもバジェットに収まらない場合は `+Infinity` となる (LOD レベルを持つノードは最粗レベル (カメラがバウンディングスフィア内部にある場合は最高詳細レベル)、
     * 単体のメッシュはカメラがバウンディングスフィア内部にあるもののみが残る)。現在の収集入力に対して直前の収集の τ' を適用したときの三角形数がバジェットの 0.9 倍以上かつバジェット以下であれば、
     * τ' は直前の値を維持する (バジェット境界付近での LOD レベルのハンチングを防ぐため)。
     *
     * 集計対象はメインカメラのメインカラーパスで描画されるシーングラフメッシュの三角形数のみであり、地表・B3D・3D Tiles・エンティティ・点群・シャドウ深度パス・ピックパスは含まれない。
     * 各レベルの三角形数はサブツリー内のメッシュの三角形数の合計であり、サブツリー内の `LodNode`・`InstancedMeshNode` は最大三角形数のレベルを上界として含める。
     * 見積もりは実際の描画三角形数以上になりうるため、このバジェットは目標値であり厳密な上限保証ではない。実際にメインカラーパスへ出力された三角形数と実効許容誤差 τ' は {@link getLodStatistics} で取得できる。
     *
     * 設定時にコピーして凍結 (freeze) したオブジェクトを返す。`triangles` は {@link setLodBudget} に渡した値のままで、0 以下・有限でない値のときはバジェットなしとして LOD を選択する。
     */
    get lod_budget(): Readonly<Scene.LodBudget> | undefined { return this._lod_budget; }


    /**
     * シーングラフのメインカラーパスにおけるトライアングルバジェットを設定する
     *
     * 次回のフレーム収集 (同一フレーム内の後続ステージを含む) から反映される。値が変化した場合は直前の実効許容誤差 τ' の保持をリセットし、基準の許容値から再計算する。
     * 同一の値であれば何もしない。引数の内容はコピーして保持される。`triangles` が 0 以下・有限でない値のときは、バジェットなしとして LOD を選択する。
     *
     * @param budget  トライアングルバジェット (`triangles` は 0 より大きい有限値)、または `undefined` (制限なし)
     *
     * @throws TypeError  `budget` がオブジェクトでも `undefined` でもない場合、または `budget.triangles` が数値でない場合
     * @see {@link lod_budget}
     */
    setLodBudget( budget: Scene.LodBudget | undefined ): void
    {
        if ( budget === undefined ) {
            if ( this._lod_budget === undefined ) return;
            this._lod_budget = undefined;
            this._lod_budget_used = undefined;
        }
        else {
            if ( typeof budget !== "object" || budget === null ) {
                throw new TypeError( "Scene.setLodBudget: budget must be an object or undefined" );
            }
            const triangles = budget.triangles;
            if ( typeof triangles !== "number" ) {
                throw new TypeError( "Scene.setLodBudget: triangles must be a number" );
            }
            if ( this._lod_budget !== undefined && Object.is( this._lod_budget.triangles, triangles ) ) return;
            this._lod_budget = Object.freeze( { triangles } );
            this._lod_budget_used = ( Number.isFinite( triangles ) && triangles > 0 ) ? triangles : undefined;
        }
        this._lod_effective_index = NaN;
    }


    /**
     * LOD レベル切り替え時のクロスフェード期間 (フレーム数、0 以上の整数、既定値: 12 (60 Hz で約 0.2 秒)、0 はフェードなし)
     *
     * {@link LodNode} のレベルまたは {@link InstancedMeshNode} のインスタンスのレベルが切り替わったフレームからこのフレーム数の間、`fade` を参照するシェーダフック
     * ({@link MaterialHook.lodFade} など) を持つメッシュは遷移前の旧レベルもメインカラーパスで描画され、フックの `fade` 入力が遷移後の新レベルでは `1 / lod_fade_frames` から `1` へ、
     * 遷移前の旧レベルでは `−1 / lod_fade_frames` から `−1` へと変化する ({@link MaterialHook} の「LOD の入力」を参照)。この期間中、遷移中の対象は新旧 2 つのレベルが描画される。
     * `fade` を参照するフックを持たない場合は通常どおり即座に切り替わる。トライアングルバジェット ({@link lod_budget}) の集計には遷移後の新レベルのみが含まれる。
     *
     * {@link setLodFadeFrames} に渡した値をそのまま返す。0 以上の整数でない値のときのフェードの長さは {@link setLodFadeFrames} を参照。
     */
    get lod_fade_frames(): number { return this._lod_fade_frames; }


    /**
     * LOD レベル切り替え時のクロスフェード期間 (フレーム数) を設定する
     *
     * 次回のフレーム収集から反映される。進行中のフェードは新しいフレーム数に基づいて進行し、経過フレーム数が新しいフレーム数以上であれば終了する。
     *
     * 値はそのまま保持する。0 以上の有限値の小数部は切り捨ててフェードし、負の値・有限でない値ではフェードしない (0 と同じ)。
     *
     * @param frames  フレーム数 (0 以上の整数、0 はフェードなし)
     *
     * @throws TypeError  `frames` が数値でない場合
     * @see {@link lod_fade_frames}
     */
    setLodFadeFrames( frames: number ): void
    {
        if ( typeof frames !== "number" ) {
            throw new TypeError( "Scene.setLodFadeFrames: frames must be a number" );
        }
        this._lod_fade_frames = frames;
        this._lod_fade_frames_used = ( Number.isFinite( frames ) && frames >= 0 ) ? Math.floor( frames ) : 0;
    }


    /**
     * LOD のクロスフェードに使うフレーム数 ({@link lod_fade_frames} を 0 以上の整数にしたもの)
     * @internal
     */
    get lod_fade_length(): number { return this._lod_fade_frames_used; }


    /**
     * 直前のフレーム収集でメインカラーパスに出力された三角形数と、LOD 選択に使用された実効許容誤差を `dst` に書き込む
     *
     * `triangles` はメインカメラのメインカラーパスに出力されたシーングラフの描画単位のメッシュ三角形数の合計である (インスタンス描画ではメインカメラに入るインスタンス数を乗算し、
     * LOD クロスフェード ({@link lod_fade_frames}) で描画される遷移前の旧レベルも含める。
     * {@link culling} が `false` の場合は視錐台外も含まれる)。`tolerance` は {@link lod_budget} 設定時にはバジェット内に収まるよう引き上げられた実効許容誤差 τ'、
     * 未設定時には `1 ×` {@link lod_factor} (Pixels、描画バッファのピクセル単位) となる (バジェットに収まる値が存在しない場合は `+Infinity`)。
     * 初回収集前は `triangles` が `0`、`tolerance` が `1` となる。{@link setLodFactor}・{@link setLodBudget} による変更は次回の収集まで反映されない。
     *
     * @param dst  書き込み先オブジェクト
     * @return     `dst`
     */
    getLodStatistics( dst: Scene.LodStatistics ): Scene.LodStatistics
    {
        let triangles = 0;
        for ( const renderable of this._renderables ) {
            if ( ( renderable.view_mask & 1 ) === 0 ) continue;
            const count = ( renderable.instance_buffer !== undefined ) ? ( renderable.instance_count ?? 0 ) + ( renderable.instance_fade_count ?? 0 ) : 1;
            triangles += renderable.mesh.triangle_count * count;
        }
        dst.triangles = triangles;
        dst.tolerance = this._lod_effective;
        return dst;
    }


    /**
     * 収集したフレームの番号 (Viewer のフレーム番号)
     * @internal
     */
    get node_frame(): number { return this._node_frame_stamp; }


    /**
     * シーンごとに違う番号。{@link node_frame} と {@link collect_serial} はシーンごとに数えるので、ノードが記録した値がどのシーンのものかをこれで見分ける
     * @internal
     */
    readonly scene_id: number = ++scene_id_counter;


    /**
     * シーングラフを収集するたびに増加するシリアル番号 (同一フレーム内でビューが変化して再収集した際にも増加する)
     * @internal
     */
    get collect_serial(): number { return this._collect_serial; }


    /**
     * GOCS の球 (中心 x, y, z、半径 radius (m)) の、幾何誤差 geometric_error (m) に対するスクリーン空間誤差 (Pixels)
     *
     * メインカメラから中心までの距離から半径を減じた距離 D が 0 以下 (カメラが球の内部) なら +Infinity、
     * それ以外は `geometric_error · K / max( D, near )`。
     * @internal
     */
    screenErrorOfSphere( x: number, y: number, z: number, radius: number, geometric_error: number ): number
    {
        const cam = this._frame_camera_position;
        const dx = x - cam[0], dy = y - cam[1], dz = z - cam[2];
        return screenError( Math.sqrt( dx * dx + dy * dy + dz * dz ), radius, geometric_error, this._frame_focal_length, this._frame_near );
    }


    /**
     * GOCS の球 (中心 x, y, z、半径 radius (m)) が入りうるビューのマスク。カリングしないときは全部の bit
     * @internal
     */
    viewMaskOfSphere( x: number, y: number, z: number, radius: number ): number
    {
        const views = this._frame_views;
        if ( !this._culling || CullViews.isUnbounded( views ) ) {
            return CullViews.ALL_MASK;
        }
        const m = this._frame_gocs_to_view;
        return CullViews.sphereMask( views,
                                     m[0] * x + m[4] * y + m[ 8] * z + m[12],
                                     m[1] * x + m[5] * y + m[ 9] * z + m[13],
                                     m[2] * x + m[6] * y + m[10] * z + m[14], radius );
    }


    /**
     * 今フレームのメインカメラの焦点距離 K (Pixels、描画バッファのピクセル単位)
     * @internal
     */
    get frame_focal_length(): number { return this._frame_focal_length; }


    /**
     * 今フレームのメインカメラの near 距離 (m)
     * @internal
     */
    get frame_near(): number { return this._frame_near; }


    /**
     * 現在の収集におけるスクリーン空間誤差の許容値 (Pixels、描画バッファのピクセル単位)
     *
     * `1 ×` {@link lod_factor}。{@link lod_budget} がある場合は、バジェット集計用の 1 回目の収集では前回の収集の τ'、再選択後はバジェット内に収まる τ'。収集前は 1。
     * @internal
     */
    get lod_tolerance(): number { return this._lod_effective; }


    /**
     * バジェット集計用の収集であれば許容値ごとの三角形数ヒストグラム、それ以外は null
     * @internal
     */
    get lod_histogram(): LodHistogram | null { return this._lod_measuring ? this._lod_histogram : null; }


    /**
     * バジェット内に収まる許容値で再選択する収集であれば、バジェットを集計した収集のシリアル番号 ({@link collect_serial})。それ以外は -1
     *
     * 再選択時は、バジェットを集計した収集でヒステリシス基準としたレベルを再度基準とする (ヒストグラムはそのレベルを基準としたときの三角形数であるため)。
     * @internal
     */
    get lod_basis_serial(): number { return this._lod_basis_serial; }


    /**
     * LodNode で選択されたレベルのサブツリーを収集している最中か
     *
     * レベル内の要素 (メッシュ・LodNode・InstancedMeshNode) はそのレベルの三角形数に含めて集計し、個々の要素からはヒストグラムへ加算しない。
     * @internal
     */
    get lod_covering(): boolean { return this._lod_level_depth > 0; }


    /**
     * LodNode が選択したレベルのサブツリーの収集を開始する ({@link endLodLevel} と対で呼び出す)
     * @internal
     */
    beginLodLevel(): void
    {
        ++this._lod_level_depth;
    }


    /**
     * LodNode が選択したレベルのサブツリーの収集を終了し、そこから出力された Renderable (`[start, end)` のインデックス) にマークを付ける
     *
     * マークされた Renderable は投影半径によるメインカラーパスからの小サイズカリングを行わず、三角形数は LodNode のレベルの三角形数に含めて集計する。
     * @internal
     */
    endLodLevel( start: number, end: number ): void
    {
        --this._lod_level_depth;
        if ( start >= end ) return;
        let covered = this._lod_covered;
        if ( covered.length < end ) {
            const grown = new Uint8Array( Math.max( end, 2 * covered.length ) );
            grown.set( covered );
            covered = this._lod_covered = grown;
        }
        covered.fill( 1, start, end );
    }


    /**
     * near 距離における幾何誤差 geometric_error (m) のスクリーン空間誤差 (Pixels)。`geometric_error · K / near`
     * @internal
     */
    screenErrorAtNear( geometric_error: number ): number
    {
        return geometric_error * this._frame_focal_length / this._frame_near;
    }


    /**
     * 現在の収集で LodNode を 1 つ走査したことをカウントする
     *
     * 同一フレーム内でビューのみが変化した際、LodNode が存在すればレベルを再選択するためにシーングラフを再収集する。
     * @internal
     */
    countLodNode(): void { ++this._frame_lod_nodes; }


    /**
     * バウンディングスフィアがメインカメラのビューに入らなかったインスタンスグループを 1 つカウントする
     *
     * {@link _classify_renderables} はインスタンスの Renderable をカウントしないため、レベル数やパーツ数によらずノード 1 つを 1 としてカウントさせる。
     * @internal
     */
    countCulledGroup(): void { ++this._frame_culled_groups; }


    /**
     * 収集した InstancedMeshNode と、そのレベルの Renderable の出力開始位置 (`out` の長さ) を記録する
     *
     * 同一フレーム内でビューのみが変化した際、記録した順にレベルの Renderable を再出力させる。
     * @internal
     */
    recordInstancedNode( node: InstancedMeshNode, start: number ): void
    {
        this._frame_instanced.push( node );
        this._frame_instanced_starts.push( start );
    }


    /**
     * ライトグリッドが動作しうる状態か (quality が off でなく、接続ライトがある)
     * @internal
     */
    get punctual_ready(): boolean
    {
        return this._punctual_quality !== "off" && this._num_connected_lights > 0;
    }


    /**
     * ライト状態の世代番号を進める (Light / Node の変更ハンドラから呼ばれる)
     * @internal
     */
    _bumpLightVersion(): void
    {
        ++this._light_version;
    }


    /**
     * シーングラフの世代番号を進める (Node の変更ハンドラから呼ばれる)
     * @internal
     */
    _bumpTreeVersion(): void
    {
        ++this._tree_version;
    }


    /**
     * 次の主描画でノードのフックを含むパイプラインの検証を開始する。
     * WebGL2 では最初の描画時に検証が同期で完了するため、非同期のデバイスでだけ予約する。
     *
     * @internal
     */
    requestPipelineCheck( node: Node ): void
    {
        if ( this._glenv.device.async_pipeline_checks ) this._pipeline_checks.add( node );
    }


    /** 主描画で予約済みのパイプラインを検証する。検証済みかシーンから削除されたノードは予約を解除する。 */
    private _startPipelineChecks( stage: RenderStage, opaque_state: RenderState ): void
    {
        if ( this._pipeline_checks.size === 0 || stage.getRenderTarget() !== RenderStage.RenderTarget.SCENE ) return;
        const parts = this._pipeline_check_parts;
        for ( const node of this._pipeline_checks ) {
            let done = true;
            if ( node._scene === this ) {
                parts.length = 0;
                node._pipelineCheckParts( this, parts );
                for ( const part of parts ) {
                    const material = part.model_material.selectDrawMaterial( stage );
                    if ( !stage.checkRenderablePipeline( material, part, part.blend ? ENTITY_STATE.translucent : opaque_state ) ) done = false;
                }
            }
            if ( done ) this._pipeline_checks.delete( node );
        }
    }


    /**
     * ライトの接続を登録 (Light._setScene から呼ばれる)
     * @internal
     */
    _onLightAttached( _light: Light ): void
    {
        ++this._num_connected_lights;
        this._bumpLightVersion();
        if ( this._num_connected_lights === 1 && this._punctual_quality !== "off" ) {
            // 最初のライトで受光 variant を先行コンパイルする (描画フレームでの一斉コンパイル回避)
            this._precompilePunctualVariants();
        }
    }


    /** 受光するマテリアルのシェーダバリアントを先行コンパイルする */
    private _precompilePunctualVariants(): void
    {
        ModelMaterial.precompilePunctualVariants( this );
        this._viewer.b3d_collection.precompilePunctualVariants();
        if ( this._ground_punctual ) {
            SurfaceMaterial.precompilePunctualVariants( this._viewer.material_cache );
        }
        this._glenv.device.precompilePunctualPipelines( this._ground_punctual );
    }


    /**
     * ライトの切断を登録
     * @internal
     */
    _onLightDetached( _light: Light ): void
    {
        --this._num_connected_lights;
        this._bumpLightVersion();
    }


    /**
     * アンカーを登録 (GeospatialAnchor._setScene から呼ばれる)
     * @internal
     */
    _addAnchor( anchor: GeospatialAnchor ): void
    {
        this._anchors.add( anchor );
    }


    /**
     * アンカーの登録を解除
     * @internal
     */
    _removeAnchor( anchor: GeospatialAnchor ): void
    {
        this._anchors.delete( anchor );
    }


    /**
     * エンティティ数
     */
    get num_entities(): number { return this._enode_list.length; }


    /**
     * トーンマップの後に描くエンティティがあるか。
     *
     * 物理輝度で描く面 (水面・3D モデル) は {@link drawPbrMeshes} がトーンマップ前に描くので
     * 数えない。これしか無いフレームで描画を遅らせると、何も描かない後段のパスが残る。
     *
     * @internal
     */
    hasPostTonemapEntities(): boolean
    {
        for ( const { entity } of this._enode_list ) {
            if ( !entity.visibility ) continue;
            if ( entity.render_type === Entity.RenderType.NORMAL && entity.scene_referred ) continue;
            return true;
        }
        return false;
    }


    /** @internal */
    get frame_buffer_for_ground_texture(): FrameBuffer | undefined
    {
        return this._frame_buffer_for_ground_texture;
    }

    /** @internal */
    get frame_buffer_for_structure_texture(): FrameBuffer | undefined
    {
        return this._frame_buffer_for_structure_texture;
    }

    /** @internal */
    get frame_buffer_for_ground_and_structure_texture(): FrameBuffer | undefined
    {
        return this._frame_buffer_for_ground_and_structure_texture;
    }

    /** HDR FBO (RGBA16F、線形) のコピー先。 @internal */
    get frame_buffer_for_scene_snapshot_hdr(): FrameBuffer | undefined
    {
        return this._frame_buffer_for_scene_snapshot_hdr;
    }

    /** 表示色のバッファ (RGBA8) のコピー先。 @internal */
    get frame_buffer_for_scene_snapshot_ldr(): FrameBuffer | undefined
    {
        return this._frame_buffer_for_scene_snapshot_ldr;
    }


    /**
     * 補助フレームバッファ (BAKE 用の深度 3 枚とスナップショット)、環境マップの生成器、モデルの variant のプログラムが持つ資源と、
     * この GLEnv で使った {@link MaterialHook} のテクスチャを解放する。
     *
     * {@link Viewer.destroy} から呼ぶ。未使用のものは確保されていないので何もしない。
     *
     * @internal
     */
    dispose(): void
    {
        this.cancelLoaders();
        this._frame_buffer_for_ground_texture?.dispose();
        this._frame_buffer_for_structure_texture?.dispose();
        this._frame_buffer_for_ground_and_structure_texture?.dispose();
        this._frame_buffer_for_scene_snapshot_hdr?.dispose();
        this._frame_buffer_for_scene_snapshot_ldr?.dispose();
        this._merger.dispose();
        this._environment_map_generator?.dispose();
        this._environment_map_generator = undefined;
        this._resource_cache.dispose();
        MaterialHook.releaseContext( this._glenv );
    }



    /**
     * すべてのエンティティを削除
     */
    clearEntities()
    {
        // removeEntity と同じく Visualizer へ外れたことを伝える。伝えないと
        // Visualizer が抱えた GPU リソースが誰にも解放されない。
        for ( const { entity } of this._enode_list ) {
            entity.onDetach();
        }
        this._enode_list = [];
    }


    /**
     * エンティティを末尾に追加
     * @param entity  エンティティ
     */
    addEntity( entity: Entity )
    {
        if ( entity.scene !== this ) {
            throw new Error( "invalid entity" );
        }
        this._enode_list.push( new Scene.ENode( entity ) );
        entity.onAttach();
    }


    /**
     * エンティティを削除
     * @param entity  エンティティ
     */
    removeEntity( entity: Entity )
    {
        var array = this._enode_list;

        for ( var i = 0; i < array.length; ++i ) {
            if ( array[i].entity === entity ) {
                entity.onDetach();
                array.splice( i, 1 );
                break;
            }
        }
    }


    /**
     * エンティティを取得
     * @param  index    インデックス
     * @return エンティティ
     */
    getEntity( index: number ): Entity
    {
        return this._enode_list[index].entity;
    }


    /**
     * シーングラフのフレーム処理
     *
     * 主カメラと影のカスケードから判定のビュー ({@link frame_views}) を作る → clamp / relative アンカーの標高再評価 →
     * world 行列の top-down 確定 → 可視ノードからの Renderable 収集 (InstancedMeshNode は詰め直しでインスタンスのマスクを求める) →
     * 他の Renderable の view_mask の設定、の順に行う。ビューは引数のステージでなく Viewer の主カメラ (viewer.camera) から作る。
     *
     * フレーム内で複数のステージから呼ばれても、world 行列の確定とアンカーの標高再評価はフレームに 1 回だけで、
     * 収集もビューの入力が変わったときにだけやり直す (Viewer のフレーム番号で冪等)。
     * ただし、前回の後にノードの追加・削除・位置・表示・メッシュ・インスタンスの数と行列が変わっていれば、同じフレームでも最初からやり直す
     * (描いた後にアプリが木を変えてすぐピックしても、今の木で当てるため)。
     * ただし、同じフレームで前回から主カメラ・キャンバスの大きさ・カリング・影の入力・{@link lod_factor}・{@link lod_budget} が変わっていれば、
     * ビューを作り直し、InstancedMeshNode の詰め直しと view_mask の設定をやり直す。
     * LodNode を辿っていたときは、レベルが変わりうるので詰め直しの代わりに木を収集し直す (world 行列の確定とアンカーは除く)。
     * {@link lod_budget} があれば、前の収集の許容値で選びながら予算に収まる許容値 τ' を次の規則で求め、τ' が違えば τ' で同じように選び直す:
     * - 前の τ' の三角形数 T が予算の 0.9 倍以上・予算以下なら前の τ'
     * - そうでなく、基準の許容値 τ で T ≤ 予算なら τ
     * - そうでなければ T ≤ 予算になる最も小さい τ · 2^(k / 4) (k = 1〜64)
     * - それも無ければ +Infinity
     *
     * @param stage  レンダリングステージ
     * @internal
     */
    updateNodeFrame( stage: RenderStage ): void
    {
        const viewer = stage.viewer;
        const view_changed = this._storeViewKey( viewer );
        if ( viewer.frame_number === this._node_frame_stamp && this._tree_version === this._node_tree_stamp ) {
            if ( view_changed ) {
                this._updateViews( viewer );
                // LodNode のレベルはカメラで変わり、レベルの部分木の Renderable とライトが入れ替わる
                this._select( this._frame_lod_nodes > 0 );
            }
            return;
        }
        this._node_frame_stamp = viewer.frame_number;

        this._updateViews( viewer );

        for ( const anchor of this._anchors ) {
            anchor.updateElevation( viewer );
        }
        this._root.updateWorldMatrices();
        this._select( true );
        // アンカーの標高の再評価も番号を進めるので、終わった後の値を覚える
        this._node_tree_stamp = this._tree_version;
    }


    /**
     * レベルを選んで Renderable を集め (full なら木を収集し、そうでなければ InstancedMeshNode だけを詰め直す)、view_mask を決める
     *
     * 予算があれば、前の収集の許容値 τ' (無ければ基準の許容値 τ) で選びながら許容値ごとの三角形数の表を作り、
     * 予算に収まる τ' がそれと違えば τ' で選び直す (LodNode を辿っていれば木を収集し直す)。
     */
    private _select( full: boolean ): void
    {
        const tau = LOD_PIXELS * this._lod_factor_used;
        const budget = this._lod_budget_used;
        if ( budget === undefined ) {
            this._lod_effective = tau;
            this._lod_effective_index = NaN;
            this._gather( full );
            return;
        }

        const histogram = this._lod_histogram;
        if ( this._lod_effective_base !== tau ) {
            this._lod_effective_base = tau;
            this._lod_effective_index = NaN;
        }
        const previous = this._lod_effective_index;
        histogram.begin( tau );
        this._lod_effective = ( previous === previous ) ? histogram.toleranceAt( previous ) : tau;
        this._lod_measuring = true;
        this._gather( full );
        this._lod_measuring = false;

        const index = histogram.solve( budget, previous );
        this._lod_effective_index = index;
        const effective = histogram.toleranceAt( index );
        if ( effective !== this._lod_effective ) {
            this._lod_effective = effective;
            this._lod_basis_serial = this._collect_serial;
            this._gather( full || this._frame_lod_nodes > 0 );
            this._lod_basis_serial = -1;
        }
    }


    private _gather( full: boolean ): void
    {
        if ( full ) {
            this._collect();
        }
        else {
            this._recollectInstanced();
        }
        this._updateViewMasks();
    }


    private _collect(): void
    {
        ++this._collect_serial;
        this._renderables.length = 0;
        this._frame_culled_groups = 0;
        this._frame_lod_nodes = 0;
        this._frame_instanced.length = 0;
        this._frame_instanced_starts.length = 0;
        this._lights.length = 0;
        this._lod_level_depth = 0;
        this._lod_covered.fill( 0 );
        const lights = this.punctual_ready ? this._lights : null;
        this._root._collectRenderables( this._renderables, lights );
    }


    /** 判定のビューの入力を記録し、前回の記録から変わったとき true を返す */
    private _storeViewKey( viewer: Viewer ): boolean
    {
        const key = this._frame_view_key;
        const camera = viewer.camera;
        const size = camera.canvas_size;
        const shadow = viewer.light_shadow ?? null;
        const dir = viewer.shadow_light_direction ?? null;
        let changed = shadow !== this._frame_view_shadow;
        this._frame_view_shadow = shadow;

        const view_to_gocs = camera.view_to_gocs;
        for ( let k = 0; k < 16; ++k ) {
            changed = storeKey( key, k, view_to_gocs[k] ) || changed;
        }
        changed = storeKey( key, 16, camera.fov ) || changed;
        changed = storeKey( key, 17, camera.near ) || changed;
        changed = storeKey( key, 18, camera.far ) || changed;
        changed = storeKey( key, 19, size.width ) || changed;
        changed = storeKey( key, 20, size.height ) || changed;
        changed = storeKey( key, 21, this._culling ? 1 : 0 ) || changed;
        changed = storeKey( key, 22, dir !== null ? 1 : 0 ) || changed;
        changed = storeKey( key, 23, shadow !== null ? shadow.params_revision : 0 ) || changed;
        changed = storeKey( key, 24, dir !== null ? dir[0] : 0 ) || changed;
        changed = storeKey( key, 25, dir !== null ? dir[1] : 0 ) || changed;
        changed = storeKey( key, 26, dir !== null ? dir[2] : 0 ) || changed;
        changed = storeKey( key, 27, this._lod_factor_used ) || changed;
        changed = storeKey( key, 28, this._lod_budget_used ?? 0 ) || changed;
        return changed;
    }


    /** 主カメラの位置・GOCS → 視点空間と {@link frame_views} を、主カメラと影のカスケードから作る */
    private _updateViews( viewer: Viewer ): void
    {
        const camera = viewer.camera;
        const view_to_gocs = camera.view_to_gocs;
        const camera_position = this._frame_camera_position;
        camera_position[0] = view_to_gocs[12];
        camera_position[1] = view_to_gocs[13];
        camera_position[2] = view_to_gocs[14];
        GeoMath.inverse_A( view_to_gocs, this._frame_gocs_to_view );
        this._frame_focal_length = camera.getFocalLength();
        this._frame_near = camera.near;

        const views = this._frame_views;
        views.counts.fill( 0 );
        const size = camera.canvas_size;
        if ( !this._culling || size.width === 0 || size.height === 0 ) {
            // 平面を持たないビューは全空間なので、全カスケードに入る
            views.count = CullViews.MAX_VIEWS;
            return;
        }
        const cascade_vp = this._frame_cascade_vp;
        const cascades = viewer.computeShadowCascadeViewProjs( cascade_vp ) ? CullViews.MAX_VIEWS - 1 : 0;
        views.count = 1 + cascades;
        CullViews.setMainView( views, camera.createRenderInfo().volume_planes );
        for ( let i = 0; i < cascades; ++i ) {
            CullViews.setCascadeView( views, 1 + i, cascade_vp, i * 16, view_to_gocs );
        }
    }


    /**
     * 収集した InstancedMeshNode を今のビューで詰め直し、レベルの Renderable を収集したときと同じ位置に出し直す
     *
     * 他の Renderable は順序を保って残す。
     */
    private _recollectInstanced(): void
    {
        const nodes = this._frame_instanced;
        const starts = this._frame_instanced_starts;
        const prev = this._renderables_prev;
        const out = this._renderables;
        prev.length = 0;
        for ( const renderable of out ) {
            prev.push( renderable );
        }
        out.length = 0;
        this._frame_culled_groups = 0;

        let g = 0;
        for ( let i = 0; i <= prev.length; ++i ) {
            for ( ; g < nodes.length && starts[g] === i; ++g ) {
                starts[g] = out.length;
                nodes[g]._recollectForViews( this, out );
            }
            if ( i < prev.length && prev[i].instance_buffer === undefined ) {
                out.push( prev[i] );
            }
        }
        prev.length = 0;
    }


    /**
     * 収集した Renderable の主カメラの視点空間の境界球・sort_z・画面誤差と view_mask を、境界球とビューから決め、
     * Renderable のノードの読み出し用の値に写す
     *
     * 境界球の半径には Renderable の bounds_margin を足し、画面誤差の幾何誤差はその半径とする。
     * カリングするとき、LodNode のレベルから出ていない Renderable の画面誤差 (投影した半径) が {@link lod_tolerance} 以下なら、全部の bit を落とす
     * (主描画・ピック・影のどれにも出さない。カメラが球の中 (+Infinity) なら落とさない)。
     * 単独の Renderable の平面の判定は、平面を持つビューが 2 つ以上 (主カメラと影のカスケード) あれば、区画で外・内側と決まる平面を省く
     * ({@link CullGrid}。結果は省かないときと同じ)。
     * InstancedMeshNode の Renderable の view_mask は、詰め直しで求めたインスタンスのマスクの和を書いてあり、
     * ノードの値も詰め直しで書いてあるので触らない。
     * 予算を求める収集なら、主カメラに入る単独の Renderable (LodNode のレベルから出たものと InstancedMeshNode を除く) の三角形数を、
     * screen_error を階段の位置 (その許容値から落ちる) として表へ足す。
     */
    private _updateViewMasks(): void
    {
        const views = this._frame_views;
        const test = this._culling && !CullViews.isUnbounded( views );
        const gocs_to_view = this._frame_gocs_to_view;
        const matrix = TEMP_OBJ_TO_VIEW;
        const focal_length = this._frame_focal_length;
        const near = this._frame_near;
        const tolerance = this.lod_tolerance;
        const histogram = this.lod_histogram;
        const covered = this._lod_covered;
        const renderables = this._renderables;
        const grid = this._cull_grid;
        // ビューが 1 つ (6 平面) だと外のものは最初の平面で判定が終わり、区画の手間を取り戻せない (20000 個で +0.2〜+0.8 ms、
        // 影のカスケード 4 つでは −0.3〜−1.7 ms)。平面を持つビューが 2 つ以上のときだけ区画を使う
        const use_grid = test && this._cull_grid_enabled && CullViews.boundedCount( views ) >= 2;
        const cells = use_grid && grid.prepare( renderables, views, gocs_to_view, this._node_frame_stamp );
        // 区画で判定しないフレームも、収集に現れなくなった Renderable の番号を空ける (取り除いたノードを持ち続けない)
        if ( !use_grid ) grid.release( this._node_frame_stamp );
        const cell_out = grid.item_out;
        const cell_planes = grid.item_planes;
        const every = ( 1 << views.count ) - 1;

        for ( let i = 0; i < renderables.length; ++i ) {
            const renderable = renderables[i];
            const world = renderable.world_matrix;
            GeoMath.mul_AA( gocs_to_view, world, matrix );
            const view_sphere = renderable.view_sphere;
            const sphere = renderable.bounding_sphere;
            if ( sphere === undefined ) {
                view_sphere[0] = matrix[12];
                view_sphere[1] = matrix[13];
                view_sphere[2] = matrix[14];
                view_sphere[3] = -1;
                renderable.screen_error = NaN;
            }
            else {
                const c = sphere.center;
                const x = view_sphere[0] = matrix[0]*c[0] + matrix[4]*c[1] + matrix[ 8]*c[2] + matrix[12];
                const y = view_sphere[1] = matrix[1]*c[0] + matrix[5]*c[1] + matrix[ 9]*c[2] + matrix[13];
                const z = view_sphere[2] = matrix[2]*c[0] + matrix[6]*c[1] + matrix[10]*c[2] + matrix[14];
                // GOCS から視点空間への変換は剛体なので、半径の倍率は world 行列だけから決まる
                const radius = view_sphere[3] = sphere.radius * GeoMath.maxAxisScale( world ) + renderable.bounds_margin;
                renderable.screen_error = screenError( Math.sqrt( x * x + y * y + z * z ), radius, radius, focal_length, near );
            }
            renderable.sort_z = view_sphere[2];

            if ( renderable.instance_buffer !== undefined ) continue;
            const error = renderable.screen_error;
            // LodNode のレベルのメッシュは LodNode がレベルで減らす。最も粗いレベルも落とさない
            const in_level = covered[i] > 0;
            if ( !test || sphere === undefined ) {
                renderable.view_mask = CullViews.ALL_MASK;
                if ( histogram !== null && !in_level ) {
                    histogram.addConstant( renderable.mesh.triangle_count );
                }
            }
            else {
                let mask: number;
                if ( cells ) {
                    const out = cell_out[i];
                    mask = ( out === every ) ? 0 : CullViews.sphereMaskPlanes( views, out, view_sphere[0], view_sphere[1], view_sphere[2], view_sphere[3], cell_planes[i] );
                }
                else {
                    mask = CullViews.sphereMask( views, view_sphere[0], view_sphere[1], view_sphere[2], view_sphere[3] );
                }
                // 許容値が +Infinity (予算に収まらない) でも、カメラが中にある球は落とさない
                renderable.view_mask = ( !in_level && error <= tolerance && error < Infinity ) ? 0 : mask;
                if ( histogram !== null && !in_level && ( mask & 1 ) !== 0 ) {
                    const triangles = renderable.mesh.triangle_count;
                    histogram.addConstant( triangles );
                    histogram.addStep( error, -triangles );
                }
            }
            // LodNode の切り替える前のレベルは主描画だけで描く
            if ( ( renderable.lod_fade ?? 0 ) < 0 ) renderable.view_mask &= 1;

            const node = renderable.node;
            node._record_view_mask = renderable.view_mask;
            if ( sphere !== undefined ) {
                const c = sphere.center;
                node._recordBounds( world[0]*c[0] + world[4]*c[1] + world[ 8]*c[2] + world[12],
                                    world[1]*c[0] + world[5]*c[1] + world[ 9]*c[2] + world[13],
                                    world[2]*c[0] + world[6]*c[1] + world[10]*c[2] + world[14],
                                    view_sphere[3], error );
            }
        }
    }


    /**
     * 光を計算するメッシュを描画する (HDR パイプラインのフレーム用)
     *
     * エンティティ描画をトーンマップ後へ遅延するフレームで RenderStage から呼ばれ、
     * トーンマップ前の HDR FBO に描く。シーン輝度で陰影を計算する面 (水面・3D モデル・
     * 木の Renderable) は、表示色 (sRGB) の注釈エンティティと違い二重圧縮の対象ではない
     * ため、地表と同じトーンマップに乗せて継ぎ目を消す。水面が読むスナップショットも線形になる。
     * モデルと木は水面より先に描き、反射・屈折に映す。
     * エンティティには ENTITY、木には NODE の可視性を掛ける。
     * 呼ばれなかったステージでは {@link draw} がエンティティと同一パスで描く。
     *
     * @param stage  レンダリングステージ
     * @internal
     */
    drawPbrMeshes( stage: RenderStage ): void
    {
        this._prepare_entities();

        const prims: Scene.PrimitiveLists = {
            opaque:      [],
            snapshot:    [],
            translucent: [],
            anchor:      {},
        };

        if ( this._viewer.getVisibility( Viewer.Category.ENTITY ) ) {
            for ( const { entity } of this._enode_list ) {
                if ( !entity.visibility || entity.render_type !== Entity.RenderType.NORMAL ) continue;
                if ( !entity.scene_referred ) continue;
                this._add_primitives( stage, entity, prims );
            }
        }

        const op_renderables: Renderable[] = [];
        const tr_renderables: Renderable[] = [];
        if ( this._viewer.getVisibility( NODE_CATEGORY ) ) {
            this._classify_renderables( stage, op_renderables, tr_renderables, prims.translucent );
            this._startPipelineChecks( stage, ENTITY_STATE.opaque_marked );
        }

        // 不透明の面にステンシルのマークを付ける (`opaque_marked`)。BAKE エンティティはトーンマップ後に深度テスト
        // なしで重ねるので、印が無いとモデルと水面の上に塗られる。
        // RenderStage.draw_clamped_entities と draw_with_stencil が読む。
        // 深度・ステンシルはトーンマップ後の LDR FBO と共有。
        // 半透明は深度を書かず後ろの BAKE が透けて見えるべきなので、マークを付けない。
        this._draw_primitive_lists( stage, prims, op_renderables, tr_renderables, ENTITY_STATE.opaque_marked );
    }


    /**
     * {@link drawPbrMeshes} が不透明の面に立てるステンシルのビット。
     *
     * 下位ビットは {@link draw_with_stencil} の体積カウンタが使う。そちらは書き込みを下位 7 ビット
     * (`ENTITY_STATE.stencil_setup`・`stencil_color` の `write_mask`) に限るので、このビットはフレームの終わりまで残る。
     * @internal
     */
    static readonly SCENE_REFERRED_STENCIL_BIT = 0x80;


    /**
     * バケツを描く順番と、スナップショットを取る位置。
     *
     * 「不透明 → コピーを取る → コピーを読む面 → 半透明」の順は画面空間反射が正しく
     * 映るための条件そのものなので、パスごとに書き写さず 1 箇所に置く。
     * 木の不透明 Renderable はコピーより前 (反射に映す)、透過の Renderable は水面の後
     * (コピーをミップマップで読む)、半透明の Renderable は prims.translucent に混ざっている。
     */
    private _draw_primitive_lists( stage: RenderStage, prims: Scene.PrimitiveLists, op_renderables: Renderable[],
                                   tr_renderables: Renderable[],
                                   opaque_state: RenderState = ENTITY_STATE.opaque ): void
    {
        stage.encodeOpaquePrimitives( prims.opaque, opaque_state );
        this._draw_opaque_renderables( stage, op_renderables, true, opaque_state );
        // 水面が読むコピーに映るよう、コピーより前
        stage.drawPendingGaussianSplats();
        if ( prims.snapshot.length > 0 || tr_renderables.length > 0 || this._viewer.force_scene_snapshot ) {
            stage.captureSceneSnapshot();
            stage.encodeOpaquePrimitives( prims.snapshot, opaque_state );
        }
        if ( tr_renderables.length > 0 ) {
            stage.beginSnapshotMipmaps();
            this._draw_opaque_renderables( stage, tr_renderables, false, opaque_state );
        }
        this._draw_translucent_primitives( stage, prims.translucent );
    }


    /**
     * シーンを描画
     *
     * @param stage  レンダリングステージ
     * @param func   フレーク上のプリミティブレンダリング関数
     * @param skip_scene_referred
     *   物理輝度のエンティティ (モデル・水面) を除く。呼び出し側が
     *   {@link drawPbrMeshes} で既に描いたフレームで真にする。二重に描かないための
     *   指定で、偽のまま両方呼ぶと同じプリミティブが 2 回出る。
     * @param entity_visible
     *   偽ならエンティティ (func と注釈を含む) を描かない。木の Renderable は
     *   ENTITY と独立に NODE の可視性と node_visible で決まる。
     * @param node_visible
     *   偽なら木の Renderable を描かない (ピックで NODE を除外したとき)。
     * @internal
     */
    draw( stage: RenderStage, func?: () => void, skip_scene_referred: boolean = false, entity_visible: boolean = true,
          node_visible: boolean = true )
    {
        // drawPbrMeshes が同じフレームで全エンティティの標高を更新済み。DEM の更新領域は
        // フレームの間変わらないので、2 度目は同じ領域の再計算になるだけ。
        if ( !skip_scene_referred && entity_visible ) {
            this._prepare_entities();
        }

        // プリミティブの配列を生成
        const prims: Scene.PrimitiveLists = {
            opaque:      [],
            snapshot:    [],
            translucent: [],
            anchor:      {},
        };

        for ( let {entity} of this._enode_list ) {
            if ( !entity_visible ) break;
            if ( !entity.visibility || entity.render_type !== Entity.RenderType.NORMAL ) continue;
            if ( skip_scene_referred && entity.scene_referred ) continue;

            // 選択対象で無い場合は描画しない
            if ( stage.getRenderTarget() === RenderStage.RenderTarget.RID && !entity.isPickable() ) {
                continue;
            }
            this._add_primitives( stage, entity, prims );
        }

        // 木の Renderable (drawPbrMeshes が描いていないとき)
        const op_renderables: Renderable[] = [];
        const tr_renderables: Renderable[] = [];
        if ( !skip_scene_referred && node_visible && this._viewer.getVisibility( NODE_CATEGORY ) ) {
            this._classify_renderables( stage, op_renderables, tr_renderables, prims.translucent );
            this._startPipelineChecks( stage, ENTITY_STATE.opaque );
        }

        this._draw_primitive_lists( stage, prims, op_renderables, tr_renderables );
        if ( entity_visible ) {
            if ( func ) func();
            this._draw_anchor_primitives( stage, prims.anchor );
        }
    }


    /**
     * bake用entityを描画
     * @param stage  レンダリングステージ
     * @internal
     */
    draw_bake_entity( stage: RenderStage )
    {
        for ( let enode of this._enode_list ) {
            const entity = enode.entity;
            let producer = entity.getPrimitiveProducer();
            if ( !producer || !entity.visibility || entity.render_type !== Entity.RenderType.BAKE ) {
                continue;
            }

            if ( stage.getRenderTarget() === RenderStage.RenderTarget.RID && !entity.isPickable() ) {
                continue;
            }

            let draw_primitives: Primitive[] = [];
            for ( let primitive of producer.getPrimitives( stage ) ) {
                if ( primitive.isVisible( stage ) ) {
                    stage.onPushPrimitive( primitive, entity );
                    draw_primitives.push( primitive );
                }
            }

            if ( entity.stencil_flag ) {
                this.draw_with_stencil( stage, draw_primitives );
            }
        }
    }



    /**
     * bake用entityを描画
     * @param stage  レンダリングステージ
     * @param primitives  プリミティブのリスト
     * @internal
     */
    draw_with_stencil( stage: RenderStage, primitives: Primitive[])
    {
        for ( var i = 0; i < primitives.length; ++i ) {
            stage.encodeOrSkipPrimitive( primitives[i], ENTITY_STATE.stencil_setup );
        }

        const scene_render = stage.getRenderTarget() === RenderStage.RenderTarget.SCENE;
        // 色を塗る描画のステンシルの操作 ZERO が、数えたピクセルの下位ビットを 0 へ戻す
        const color_state = scene_render ? ENTITY_STATE.stencil_color
                                         : ENTITY_STATE.stencil_color_rid;
        for ( var i = 0; i < primitives.length; ++i ) {
            stage.encodeOrSkipPrimitive( primitives[i], color_state );
        }
    }

    /**
     * 描画前のエンティティの準備
     */
    private _prepare_entities()
    {
        var dem_area_updated = this._viewer.globe.dem_area_updated;

        for ( let enode of this._enode_list ) {
            let producer = enode.entity.getPrimitiveProducer();

            if ( !producer || !producer.needsElevation() ) {
                // producer が存在しないとき、または
                // producer が標高を必要としないときは何もしない
                continue;
            }

            if ( producer.checkToCreateRegions() || !enode.regions ) {
                // 領域情報が分からない、または領域情報が変化した可能性があるとき
                enode.regions = producer.createRegions();
                if ( enode.regions.length > 0 ) {
                    enode.regions.forEach( region => { region.compile(); } );
                    producer.onChangeElevation( enode.regions );
                }
            }
            else {
                if ( dem_area_updated.isEmpty() ) {
                    // 更新された DEM 領域は存在しない
                    // 標高の変化はないので以下の処理を省く
                    continue;
                }

                var regions: EntityRegion[] = [];  // 標高に変化があった領域

                enode.regions.forEach( region => {
                    if ( region.intersectsWith( dem_area_updated ) ) {
                        // 領域の標高に変化があった
                        regions.push( region );
                    }
                } );

                if ( regions.length > 0 ) {
                    // 標高が変化した可能性がある領域を通知
                    producer.onChangeElevation( regions );
                }
            }
        }
    }


    /**
     * 視体積に含まれるプリミティブを、描く順序ごとの配列へ振り分ける
     */
    private _add_primitives( stage: RenderStage, entity: Entity, prims: Scene.PrimitiveLists )
    {
        let producer = entity.getPrimitiveProducer();
        if ( !producer ) return;

        for ( let primitive of producer.getPrimitives( stage ) ) {
            if ( primitive.isVisible( stage ) ) {
                const anchor = prims.anchor;
                let dst_prims = (
                  entity.anchor_mode ? (anchor[entity.z_index] ?? (anchor[entity.z_index] = [])):
                  primitive.isTranslucent( stage ) ? prims.translucent :
                  entity.needs_scene_snapshot ? prims.snapshot :
                  prims.opaque
                );
                stage.onPushPrimitive( primitive, entity );
                dst_prims.push( primitive );
            }
        }
    }


    /**
     * 半透明プリミティブを整列してから描画
     *
     * 木の BLEND Renderable もこのリストに混ぜ、エンティティと同じ sort_z で整列する。
     */
    private _draw_translucent_primitives( stage: RenderStage, primitives: (Primitive | Renderable)[] )
    {
        // 半透明プリミティブの整列: 遠方 -> 近接 (Z 昇順)
        primitives.sort( function( a, b ) { return a.sort_z - b.sort_z; } );

        const state = stage.getRenderTarget() === RenderStage.RenderTarget.SCENE
                    ? ENTITY_STATE.translucent : ENTITY_STATE.translucent_rid;
        let last: ModelMaterial | null = null;
        for ( var i = 0; i < primitives.length; ++i ) {
            const item = primitives[i];
            if ( item instanceof Primitive ) {
                stage.encodeOrSkipPrimitive( item, state );
                // エンティティは自分の program を結ぶ
                last = null;
            }
            else {
                last = this._encodeRenderable( stage, item, state, last );
            }
        }
    }


    /**
     * 木の Renderable を不透明・透過 (コピーを読む)・半透明に振り分ける
     *
     * 主カメラのビュー (view_mask の bit 0) に入らないものは描かない。RID ステージではさらにピックの狭い視体積で判定し、
     * 描画対象の node を rid に採番して登録する。sort_z と視点空間の境界球は収集のときに決めてある。
     */
    private _classify_renderables( stage: RenderStage, op_out: Renderable[], tr_out: Renderable[], tp_out: (Primitive | Renderable)[] ): void
    {
        const is_rid = stage.getRenderTarget() === RenderStage.RenderTarget.RID;
        const stats  = is_rid ? undefined : this._viewer.debug_stats as WritableDebugStats | undefined;
        if ( stats ) stats.num_scene_renderables_culled += this._frame_culled_groups;
        const pick_planes = ( is_rid && this._culling ) ? stage.getVolumePlanes() : null;

        for ( const renderable of this._renderables ) {
            // ピックは同じフレームの収集を使い回すので、収集の後に木から外したノードが残っている
            if ( is_rid && renderable.node._scene !== this ) continue;
            if ( ( renderable.view_mask & 1 ) === 0 || ( pick_planes !== null && !sphereInPlanes( renderable.view_sphere, pick_planes ) ) ) {
                // インスタンスの群は countCulledGroup で群として数えてある
                if ( stats && renderable.instance_buffer === undefined ) ++stats.num_scene_renderables_culled;
                continue;
            }
            // LodNode の切り替える前のレベルはピックに当てない
            if ( is_rid && ( renderable.lod_fade ?? 0 ) < 0 ) continue;
            if ( stats ) ++stats.num_scene_renderables_drawn;
            if ( is_rid ) {
                // Renderable は @internal 型のため公開シグネチャに出さない (rid の書き込みだけを受ける)
                stage.onPushPrimitive( renderable as unknown as Primitive, renderable.node );
            }
            ( renderable.blend ? tp_out : renderable.transmission ? tr_out : op_out ).push( renderable );
        }
    }


    /**
     * 不透明の Renderable を整列してから描画
     *
     * @param merge  整列で続いた同じメッシュ・マテリアルの Renderable を 1 回のインスタンス描画にまとめる ({@link RenderableMerger.mergeRuns})。
     *               RID のステージではまとめない
     */
    private _draw_opaque_renderables( stage: RenderStage, renderables: Renderable[], merge: boolean = false,
                                      state: RenderState = ENTITY_STATE.opaque ): void
    {
        if ( renderables.length === 0 ) return;

        const is_rid = stage.getRenderTarget() === RenderStage.RenderTarget.RID;
        this._sort_opaque_renderables( renderables, is_rid );
        const items = ( merge && !is_rid ) ? this._merger.mergeRuns( renderables ) : renderables;

        let last: ModelMaterial | null = null;
        for ( const renderable of items ) {
            last = this._encodeRenderable( stage, renderable, state, last );
        }
    }


    /**
     * Renderable を 1 つエンコーダへ積む
     *
     * @param state  リストのレンダーステート
     * @param last   直前にこのリストで積んだバリアント
     * @return 積んだバリアント
     */
    private _encodeRenderable( stage: RenderStage, renderable: Renderable, state: RenderState,
                               last: ModelMaterial | null ): ModelMaterial
    {
        const is_rid = stage.getRenderTarget() === RenderStage.RenderTarget.RID;
        const material = ( is_rid ? renderable.rid_material : renderable.model_material ).selectDrawMaterial( stage );
        const stats = is_rid ? undefined : this._viewer.debug_stats as WritableDebugStats | undefined;
        // レベルを切り替えたインスタンスの切り替える前のレベルのレコードは主描画だけで描く
        const lead  = is_rid ? 0 : ( renderable.instance_fade_count ?? 0 );
        const faced = facedState( state, renderable.mirrored, renderable.material.double_sided );
        if ( stage.encodeRenderable( stage.entity_pass, material, renderable, faced, lead, ( renderable.instance_count ?? 0 ) + lead )
             && stats && material !== last ) ++stats.num_scene_program_binds;
        return material;
    }


    /**
     * 不透明の Renderable を shader variant・マテリアル・メッシュ・巻き順・位置のセルの群にまとめ、群の中を近接 -> 遠方 (Z 降順) に並べる
     *
     * 群は variant ({@link ModelMaterial.order_key})、マテリアルとメッシュ (生成の順)、巻き順、セル ({@link RenderableMerger.prepare} が書く x, y, z) の順に比べる。
     * どれも内容だけから決まるので、群の順はカメラやカリングで残った集合に依らない (深度の分解能より近い 2 面は後に描いた方が勝つので、
     * 順が変わると絵が変わる)。セルを最後に比べるので、{@link RenderableMerger} がまとめる 1 つのセルの Renderable は続けて並ぶ。
     *
     * @param is_rid  RID のステージ (rid_material で描く) か
     */
    private _sort_opaque_renderables( renderables: Renderable[], is_rid: boolean ): void
    {
        renderables.sort( function( a, b ) { return b.sort_z - a.sort_z; } );

        // 現れた variant・マテリアル・メッシュを集め、それぞれを鍵の順に並べた位置を番号にする
        const ranks = this._draw_ranks;
        const programs = this._draw_programs;
        const materials = this._draw_materials;
        const meshes = this._draw_meshes;
        const cell_ranks = this._draw_cell_ranks;
        const cells = this._draw_cells;
        let mirrored = 0;
        this._merger.prepare();
        for ( const renderable of renderables ) {
            const program = is_rid ? renderable.rid_material : renderable.model_material;
            if ( !ranks.has( program ) ) { ranks.set( program, 0 ); programs.push( program ); }
            if ( !ranks.has( renderable.material ) ) { ranks.set( renderable.material, 0 ); materials.push( renderable.material ); }
            if ( !ranks.has( renderable.mesh ) ) { ranks.set( renderable.mesh, 0 ); meshes.push( renderable.mesh ); }
            if ( renderable.mirrored ) ++mirrored;
            const cell = cellOrder( renderable );
            if ( !cell_ranks.has( cell ) ) { cell_ranks.set( cell, 0 ); cells.push( cell ); }
        }
        const windings = ( mirrored > 0 && mirrored < renderables.length ) ? 2 : 1;
        if ( programs.length > 1 || materials.length > 1 || meshes.length > 1 || windings > 1 || cells.length > 1 ) {
            programs.sort( ( a, b ) => a.order_key < b.order_key ? -1 : a.order_key > b.order_key ? 1 : 0 );
            materials.sort( ( a, b ) => a.creation_serial - b.creation_serial );
            meshes.sort( ( a, b ) => a.creation_serial - b.creation_serial );
            programs.forEach( ( program, i ) => ranks.set( program, i ) );
            materials.forEach( ( material, i ) => ranks.set( material, i ) );
            meshes.forEach( ( mesh, i ) => ranks.set( mesh, i ) );
            // 有限でない位置のセル (NaN) は順が決まらないので等しいとみなす
            cells.sort( ( a, b ) => ( a - b ) || 0 );
            cells.forEach( ( cell, i ) => cell_ranks.set( cell, i ) );
            const num_materials = materials.length, num_meshes = meshes.length, num_cells = cells.length;
            for ( const renderable of renderables ) {
                const program = is_rid ? renderable.rid_material : renderable.model_material;
                const group = ( ( ranks.get( program ) as number ) * num_materials + ( ranks.get( renderable.material ) as number ) ) * num_meshes
                            + ( ranks.get( renderable.mesh ) as number );
                const winding = group * windings + ( windings > 1 && renderable.mirrored ? 1 : 0 );
                renderable.draw_group = winding * num_cells + ( cell_ranks.get( cellOrder( renderable ) ) as number );
            }
            // 安定な整列なので群の中は近接 -> 遠方のまま
            renderables.sort( function( a, b ) { return a.draw_group - b.draw_group; } );
        }
        ranks.clear();
        cell_ranks.clear();
        programs.length = 0;
        materials.length = 0;
        meshes.length = 0;
        cells.length = 0;
    }


    /**
     * アンカープリミティブを整列してから描画。
     * {@link RenderStage.getRenderTarget} が {@link RenderStage.RenderTarget.SCENE} の場合は、
     *   隠面処理で隠れる部分は半透明で描画し、それ以外の部分は通常の描画を行う。結果的にアンカーオブジェクトが隠面において重なった場合は色が混ざった表示となる</p>
     * {@link RenderStage.getRenderTarget} が {@link RenderStage.RenderTarget.RID} の場合は、
     *   隠面処理で隠れる部分は強制的に描画し、それ以外の部分は通常の描画を行う。結果的にアンカーオブジェクトが隠面において重なった場合はzソートした順番でRIDが上書きされる
     * @see {@link mapray.Entity.anchor_mode}
     */
    private _draw_anchor_primitives( stage: RenderStage, primitiveMap: { [z_index: number]: Primitive[] } )
    {
        const z_indices = Object.keys( primitiveMap ).map( str => parseInt( str ) );
        z_indices.sort( ( a, b ) => a - b );

        for ( const z_index of z_indices ) {
            const primitives = primitiveMap[z_index] as Primitive[];

            // 不透明プリミティブの整列: 近接 -> 遠方 (Z 降順)
            primitives.sort( function( a, b ) { return b.sort_z - a.sort_z; } );

            const is_scene = stage.getRenderTarget() === RenderStage.RenderTarget.SCENE;
            if ( is_scene ) {
                stage.setTranslucentMode( true );
            }
            // 遠方 -> 近接 (Z 昇順)
            const hidden_state = is_scene ? ENTITY_STATE.anchor_hidden
                                          : ENTITY_STATE.anchor_hidden_rid;
            for ( var i = primitives.length-1; i >= 0; --i ) {
                stage.encodeOrSkipPrimitive( primitives[i], hidden_state );
            }

            stage.setTranslucentMode( false );
            // 近接 -> 遠方 (Z 降順)
            const visible_state = is_scene ? ENTITY_STATE.anchor_visible
                                           : ENTITY_STATE.anchor_visible_rid;
            for ( var i = 0; i < primitives.length; ++i ) {
                stage.encodeOrSkipPrimitive( primitives[i], visible_state );
            }
        }
    }


    /**
     * すべての SceneLoader の読み込みを取り消す
     * @internal
     */
    cancelLoaders()
    {
        var loaders = this._loaders.concat();  // 複製

        for ( var i = 0; i < loaders.length; ++i ) {
            loaders[i].cancel();
        }
    }

    /**
     * Scene ファイル v2 の状態を設定する。
     * @internal
     */
    setSceneV2( v2: V2SceneBuilder | undefined ): void
    {
        this._v2 = v2;
    }


    /**
     * Scene ファイル v2 を読み込んだか。
     * @internal
     */
    get has_scene_v2(): boolean { return this._v2 !== undefined; }

    /**
     * Scene ファイル v2 のグローバル時計。
     *
     * v2 の load() が完了するまでは undefined。v1 のシーンでも undefined。
     * Viewer が毎フレーム進める。
     */
    get global_clock(): GlobalClock | undefined { return this._v2?.global_clock; }

    /**
     * Scene ファイル v2 の JSON の id でエンティティを取得する。
     * 存在期間の外にあるものも返す。点群、B3D、未登録の id は null。
     * データセットのエンティティは `<データセットの id>/<エンティティ id>` で指定する。
     */
    getEntityById( id: string ): Entity | null { return this._v2?.getEntityById( id ) ?? null; }

    /**
     * エンティティから Scene ファイル v2 の JSON の id を取得する。
     * id が省略されたものと、v2 で登録されていないものは undefined。
     */
    getEntityId( entity: Entity ): string | undefined { return this._v2?.getEntityId( entity ); }

    /**
     * Scene ファイル v2 のモデルを名前で取得する。未登録の名前は null。
     * データセットのモデルは `<データセットの id>/<名前>` で指定する。
     */
    getModel( name: string ): ModelContainer | null { return this._v2?.getModel( name ) ?? null; }

    /** Scene ファイル v2 のアニメーションを id で取得する。未登録の id は undefined。 */
    getAnimation( id: string ): SceneAnimation | undefined { return this._v2?.getAnimation( id ); }

    /** Scene ファイル v2 のデータセットを取得する。未登録の id は undefined。 */
    getDataset( id: string ): SceneDataset | undefined { return this._v2?.getDataset( id ); }

    /**
     * データセットを足す。データファイルの取得と宣言のパケットの反映が終わると、SceneDataset で解決する。
     *
     * 条件: source はオブジェクトである。source の id は使わず、第 1 引数の id を使う。
     *
     * データファイルを読み込めない場合は、警告して、空のデータセットで解決する。
     * 取得中に同じ id のデータセットが登録された場合は、返す Promise を reject する。
     * 取得中か反映中に removeDataset で外した場合は、データセットを登録せず、undefined で解決する。
     * @param id データセットの id。
     * @param source url、packets、visibility の宣言。相対 URL は Scene ファイルが基点。
     * @throws Error
     * - Scene ファイル v2 の load() が完了していないとき
     * - id が名前の規則に合わないとき
     * - id のデータセットが既にあるとき
     */
    addDataset( id: string, source: SceneDataset.Source ): Promise<SceneDataset | undefined> {
        if (!this._v2) throw new Error("Scene file v2 has not been loaded; addDataset() cannot be used");
        return this._v2.addDataset(id, source);
    }

    /**
     * データセットを外し、id を空ける。エンティティ、点群、B3D、サンプル、モデルがすべて外れる。
     *
     * 反映中と待機中のパケットは以後反映されず、その Promise は解決する。
     * データファイルを取得中のデータセットは、取得が終わっても登録されない。
     * 外したあとの SceneDataset の setVisibility と applyData は例外を投げる。
     * @param id 外すデータセットの id。その id のデータセットが無ければ何もしない。
     * @throws Error  Scene ファイル v2 の load() が完了していないとき
     */
    removeDataset( id: string ): void {
        if (!this._v2) throw new Error("Scene file v2 has not been loaded; removeDataset() cannot be used");
        this._v2.removeDataset(id);
    }


    /**
     * グローバル時計を進める。
     * @param delta_time 前のフレームからの経過時間 [秒]
     * @internal
     */
    updateGlobalClock( delta_time: number ): void
    {
        this.global_clock?.update( delta_time );
    }


    /**
     * 読み込み中の SceneLoader を登録
     * @param loader  登録するローダー
     * @internal
     */
    addLoader( loader: Loader )
    {
        this._loaders.push( loader );
    }


    /**
     * 読み込み中の SceneLoader を削除
     * @param loader  削除するローダー
     * @internal
     */
    removeLoader( loader: Loader )
    {
        var index = this._loaders.indexOf( loader );
        if ( index >= 0 ) {
            this._loaders.splice( index, 1 );
        }
    }


    /**
     * FlakePrimitiveProducer の反復可能オブジェクトを取得
     *
     * @internal
     */
    getFlakePrimitiveProducers(): Entity.FlakePrimitiveProducer[]
    {
        let producers = [];

        for ( let {entity} of this._enode_list ) {
            if ( !entity.visibility ) continue;
            let prod = entity.getFlakePrimitiveProducer();
            if ( prod ) {
                producers.push( prod );
            }
        }

        return producers;
    }



    usingBakeTarget(): { ground:boolean, structure: boolean, ground_and_structure: boolean }
    {
        let ground = false;
        let structure = false;
        let ground_and_structure = false;

        for ( let {entity} of this._enode_list ) {
            if ( entity.render_type !== Entity.RenderType.BAKE ) {
                continue;
            }
            const bake_target = entity.bake_target;
            ground = ground || bake_target === Entity.BakeTarget.GROUND;
            structure = structure || bake_target === Entity.BakeTarget.STRUCTURE;
            ground_and_structure = ground_and_structure || bake_target === Entity.BakeTarget.GROUND_AND_STRUCTURE;
        }

        return { ground, structure, ground_and_structure };
    }


    /**
     * EasyBindingBlock.DescendantUnbinder 処理
     */
    private _unbindDescendantAnimations()
    {
        // すべてのエンティティを解除
        for ( let {entity} of this._enode_list ) {
            entity.animation.unbindAllRecursively();
        }
    }


    /**
     * @internal
     */
    addExtraRenderer( extra_renderer: ExtraRenderer )
    {
        this.viewer.addExtraRenderer( extra_renderer );
    }


    /**
     * @internal
     */
    removeExtraRenderer( extra_renderer: ExtraRenderer )
    {
        this.viewer.removeExtraRenderer( extra_renderer );
    }

}



/**
 * 視点空間の球 [x, y, z, 半径] が planes のどれの完全な外にもないか。半径が負 (境界球なし) なら常に true
 */
function sphereInPlanes( sphere: Vector4, planes: Vector4[] ): boolean
{
    const radius = sphere[3];
    if ( radius < 0 ) return true;
    for ( const plane of planes ) {
        if ( sphere[0]*plane[0] + sphere[1]*plane[1] + sphere[2]*plane[2] + plane[3] < -radius ) {
            return false;
        }
    }
    return true;
}


/** key[index] に value を書き、前の値と違えば true (NaN 同士は同じとする) */
function storeKey( key: Float64Array, index: number, value: number ): boolean
{
    const prev = key[index];
    key[index] = value;
    const now = key[index];
    return prev !== now && !( prev !== prev && now !== now );
}


// 画面誤差の許容値の基準 (Pixels)。lod_factor を掛ける
const LOD_PIXELS = 1;


// Scene._frame_view_key の長さ (view_to_gocs 16・fov・near・far・幅・高さ・カリング・影の有無・影の世代・光の向き 3・lod_factor・予算)
const VIEW_KEY_LENGTH = 29;


/**
 * 中心までの距離 center_distance (m)、半径 radius (m) の球の、幾何誤差 geometric_error (m) の画面上の誤差 (Pixels)
 *
 * カメラが球の中 (center_distance − radius ≤ 0) なら +Infinity。それ以外は球の面までの距離を近面距離 near で下から抑えて投影する。
 */
function screenError( center_distance: number, radius: number, geometric_error: number, focal_length: number, near: number ): number
{
    const d = center_distance - radius;
    if ( d <= 0 ) return Infinity;
    return geometric_error * focal_length / Math.max( d, near );
}


/**
 * Renderable の位置のセル (RenderableMerger.prepare が書く cell_x, cell_y, cell_z) を x, y, z の辞書式の順に並ぶ 1 つの数にする
 *
 * セルの番号は GOCS (地球の半径 6,400 km 程度) を 2048 m で割ったものなので ±2^15 に収まり、和は 2^48 未満で double で厳密。
 */
function cellOrder( renderable: Renderable ): number
{
    return ( ( renderable.cell_x + 32768 ) * 65536 + ( renderable.cell_y + 32768 ) ) * 65536 + ( renderable.cell_z + 32768 );
}


/** LOD の選択に使う lod_factor。0 以下・有限でない値は既定値 1 */
function validLodFactor( factor: number ): number
{
    return ( Number.isFinite( factor ) && factor > 0 ) ? factor : 1;
}


// _updateViewMasks 用の一時領域
const TEMP_OBJ_TO_VIEW = GeoMath.createMatrix();


// Scene.scene_id の最後に振った番号
let scene_id_counter = 0;


// Viewer.Category.NODE の値 (Viewer を実行時 import すると循環になるため、型で検証した文字列を使う)
const NODE_CATEGORY: Viewer.Category = "node";



namespace Scene {



/**
 * PBR モデルの描画品質ティア ({@link Scene.setPbrQuality})
 *
 * 拡張マテリアル機能はサンプラ数とシェーダの評価コストを増加させるため、軽量ティアでは無効化される。
 */
export const PbrQuality = Enum({

    /** {@link ESSENTIAL} と同等 */
    OFF: "off",

    /** ベースカラー・metallic-roughness・法線・オクルージョン・エミッシブのみを使用する (最軽量) */
    ESSENTIAL: "essential",

    /** `ESSENTIAL` に加え、クリアコート・シーン、およびディフューズラフネス・スペキュラの各テクスチャを有効にする */
    STANDARD: "standard",

    /** `STANDARD` に加え、イリデッセンス・異方性・透過・ボリューム・分散を有効にする */
    FULL: "full",

});
export type PbrQuality = EnumType<typeof PbrQuality>;


/**
 * シーングラフのライトの描画品質 ({@link Scene.setPunctualQuality})
 */
export const PunctualQuality = Enum({

    /** シーングラフのライト ({@link PointLight}・{@link SpotLight}・{@link DirectionalLight}) によるライティングを行わない */
    OFF: "off",

    /** ライトグリッドによるライティングを行う */
    STANDARD: "standard",

});
export type PunctualQuality = EnumType<typeof PunctualQuality>;




/**
 * シーングラフのメインカラーパスにおけるトライアングルバジェット ({@link Scene.setLodBudget})
 */
export interface LodBudget {

    /** メインカラーパスに出力する三角形数の目標上限 (0 より大きい有限値。目標値であり厳密な上限保証ではない) */
    triangles: number;

}


/**
 * 直前のフレーム収集における LOD 統計情報 ({@link Scene.getLodStatistics})
 */
export interface LodStatistics {

    /** メインカラーパスに出力された三角形数 (シーングラフのメッシュのみ) */
    triangles: number;

    /** LOD レベルの選択に使用されたスクリーン空間誤差の実効許容値 (Pixels、描画バッファのピクセル単位)。バジェット内に収まる値が存在しない場合は `+Infinity` */
    tolerance: number;

}


/**
 * 直方体メッシュの生成オプション。既定値は Three.js の BoxGeometry と同じ。
 */
export interface BoxMeshOption {

    /** X 方向の寸法 (単位メートル、既定値 1) */
    width?: number;

    /** Y 方向の寸法 (単位メートル、既定値 1) */
    height?: number;

    /** Z 方向の寸法 (単位メートル、既定値 1) */
    depth?: number;

}


/**
 * 平面メッシュの生成オプション。既定値は Three.js の PlaneGeometry と同じ。
 */
export interface PlaneMeshOption {

    /** X 方向の寸法 (単位メートル、既定値 1) */
    width?: number;

    /** Y 方向の寸法 (単位メートル、既定値 1) */
    height?: number;

}


/**
 * 球メッシュの生成オプション。既定値は Three.js の SphereGeometry と同じ。
 */
export interface SphereMeshOption {

    /** 半径 (単位メートル、既定値 1) */
    radius?: number;

    /** 経度方向の分割数 (既定値 32)。条件: 3 以上の整数 */
    width_segments?: number;

    /** 緯度方向の分割数 (既定値 16)。条件: 2 以上の整数 */
    height_segments?: number;

}


/**
 * 円柱メッシュの生成オプション。既定値は Three.js の CylinderGeometry と同じ。
 */
export interface CylinderMeshOption {

    /** 上面の半径 (単位メートル、既定値 1) */
    radius_top?: number;

    /** 底面の半径 (単位メートル、既定値 1) */
    radius_bottom?: number;

    /** 高さ (単位メートル、既定値 1) */
    height?: number;

    /** 円周方向の分割数 (既定値 32)。条件: 3 以上の整数 */
    radial_segments?: number;

}


/**
 * 円錐メッシュの生成オプション。既定値は Three.js の ConeGeometry と同じ。
 */
export interface ConeMeshOption {

    /** 底面の半径 (単位メートル、既定値 1) */
    radius?: number;

    /** 高さ (単位メートル、既定値 1) */
    height?: number;

    /** 円周方向の分割数 (既定値 32)。条件: 3 以上の整数 */
    radial_segments?: number;

}


/**
 * トーラスメッシュの生成オプション。既定値は Three.js の TorusGeometry と同じ。
 */
export interface TorusMeshOption {

    /** トーラス中心から管の中心までの半径 (単位メートル、既定値 1) */
    radius?: number;

    /** 管の半径 (単位メートル、既定値 0.4) */
    tube?: number;

    /** 管の円周方向の分割数 (既定値 12)。条件: 3 以上の整数 */
    radial_segments?: number;

    /** トーラスの円周方向の分割数 (既定値 48)。条件: 3 以上の整数 */
    tubular_segments?: number;

}

/**
 * 描く順序ごとに振り分けたプリミティブ
 * @internal
 */
export interface PrimitiveLists {
    /** 不透明。近接 -> 遠方 */
    opaque: Primitive[];
    /** 不透明で、描き終えた不透明シーンを読む (水面)。opaque の後 */
    snapshot: Primitive[];
    /** 半透明。遠方 -> 近接 */
    translucent: Primitive[];
    /** アンカー。z_index ごと */
    anchor: { [z_index: number]: Primitive[] };
}


/**
 * エンティティ管理用ノード
 * @internal
 */
export class ENode {

    entity: Entity;

    regions?: EntityRegion[];

    /**
     * @param {mapray.Entity} entity  管理対象のエンティティ
     */
    constructor( entity: Entity )
    {
        /**
         * 管理対象のエンティティ
         * @member mapray.Scene.ENode#entity
         * @type {mapray.Entity}
         * @readonly
         */
        this.entity = entity;

        this.regions = undefined;
    }

}



} // namespace Scene


const PBR_QUALITIES: readonly Scene.PbrQuality[] = Object.values( Scene.PbrQuality );

const PUNCTUAL_QUALITIES: readonly Scene.PunctualQuality[] = Object.values( Scene.PunctualQuality );



export default Scene;
