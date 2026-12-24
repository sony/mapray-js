import RenderStage from "../RenderStage";
import type Viewer from "../Viewer";
import * as ViewerDefs from "../ViewerDefs";
import Tiles3DProvider from "./Tiles3DProvider";
import TileTree from "./TileTree";
import B3dCollection from "../B3dCollection";
import B3dSceneBase from "../B3dSceneBase";
import Ray from "../Ray";
import GeoMath, { Matrix, Vector3, Vector4 } from "../GeoMath";
import Tiles3DStyle from "./style/Tiles3DStyle";
import StyleApplier from "./style/StyleApplier";
import MeshLoader from "./MeshLoader";
import FrameState from "./FrameState";
import LightShadow from "../LightShadow";
import RequestManager from "./RequestManager";
import Mesh from "../Mesh";
import EventEmitter from "../EventEmitter";
import { Attributions } from "../Attribution";
import AttributionTracker from "./AttributionTracker";
import TileRenderer from "./TileRenderer";
import DatasetSummary from "./DatasetSummary";
import Tiles3DNodeContent from "./Tiles3DNodeContent";
import type Tiles3DContent from "./Tiles3DContent";
import MaterialHook from "../MaterialHook";
import type ShadowCasterCulling from "../ShadowCasterCulling";
import type ShadowDirtyState from "../ShadowDirtyState";
import { AtmosphereLightingMode } from "../AtmosphereLighting";
import Device from "../gpu/Device";
import type TextureCompression from "../gpu/TextureCompression";
import { Enum, EnumType } from "../util/type";
import { MAX_SH_DEGREE } from "../splat/SplatData";
import { MaprayError, LogCode, LogLevel, LogSource, markOnce, forgetOnce, logOnce } from "../MaprayError";
import type { Tiles3DLoadSink } from "./Tiles3DLoadContext";
import type TileSplat from "./TileSplat";


const ORIGIN_VECTOR: [ number, number, number ] = [0, 0, 0];



/**
 * OGC 3D Tiles シーン
 *
 * 1 つの 3D Tiles データセット (tileset.json) の表示を管理するクラス。
 * このクラスの生成には {@link mapray.B3dCollection.createTiles3DScene} を使用する。
 *
 * ```ts
 * const provider = new mapray.StandardTiles3DProvider( { url: "https://example.com/tileset.json" } );
 * const scene = viewer.b3d_collection.createTiles3DScene( provider );
 * ```
 *
 * Gaussian splat (`KHR_gaussian_splatting`) のタイルの描く数は、{@link mapray.GaussianSplatCollection.splat_budget} と
 * {@link mapray.GaussianSplatCollection.target_frame_rate} の上限と自動調整を受ける。
 *
 * @see {@link mapray.StandardTiles3DProvider}
 * @see {@link mapray.GooglePhotorealisticTiles3DProvider}
 */
class Tiles3DScene extends B3dSceneBase {

    /** @internal */
    readonly _owner: B3dCollection;

    private _tile_tree: TileTree;

    private _lod_factor: number;

    private _sse_threshold: number;

    private _mesh_loader: MeshLoader;

    /** タイルのテクスチャの 1 辺の上限 (画素)。0 はアプリ側の上限なし (GPU の MAX_TEXTURE_SIZE は常に効く) */
    private _max_texture_size: number = 0;

    private _texture_compression: boolean;

    private _texture_compression_format?: TextureCompression;

    private _min_distance: number;

    private _max_distance: number;

    private _dataset_summary: DatasetSummary = new DatasetSummary();

    private _request_manager: RequestManager;

    private _frame_count: number;

    private _camera_pos: Vector3;

    private _cache_delete_interval: number;

    /** ロード済みタイルデータの保持量上限 (バイト) */
    private _max_cache_bytes: number;

    /** content 1 ファイルのサイズ上限 (バイト)。@see setMaxContentBytes */
    private _max_content_bytes: number;

    private _style_applier: StyleApplier;

    private _frame_state?: FrameState;

    private _provider: Tiles3DProvider;

    /** @internal */
    protected declare readonly _event_emitter: Tiles3DScene.SceneEventEmitter;


    /** true 以後は draw() も pick 用の描画も飛ばす ({@link Viewer.LogCode.DRAW_ERROR}) */
    private _draw_failed: boolean = false;

    private _attribution: AttributionTracker;

    private readonly _show_attributions: boolean;

    private _scene_transform: Matrix;

    private _renderer: TileRenderer;

    private _load_mesh_set : Set<Mesh>;

    /**
     * シーンが破棄済みか ({@link cancel} 済みか)
     */
    private _canceled: boolean;

    /**
     * 鉛直オフセット (メートル)。3D Tiles の楕円体高 → Mapray 標高への補正用。
     * 正: 高くなる方向、負: 低くなる方向。地点の local up (= 地球中心からの方向) に沿って per-vertex で適用。
     */
    private _vertical_offset: number = 0.0;

    private _splat_sh_degree: number;

    private readonly _splat_max_sh_degree: number;

    /** 読み込んだ content にメッシュがあったか。一度立てたら戻さない */
    private _has_mesh_content: boolean = false;

    /** 読み込んだ content に splat があったか。一度立てたら戻さない */
    private _has_splat_content: boolean = false;

    /** true のとき影キャスタの一覧は {@link collectShadowCasters} の走査結果 */
    private _shadow_casters_from_traversal: boolean = false;

    // タイルは匿名のストリーミング形状なので、フックはシーン単位で持つ
    private _material_hook?: MaterialHook;

    /**
     * @param owner  このシーンを保有するコレクション
     * @param provider  3D Tiles プロバイダ
     * @param mesh_loader  メッシュローダー
     * @param options  シーンオプション
     * @internal
     */
    constructor( owner: B3dCollection, provider: Tiles3DProvider, mesh_loader: MeshLoader, options?: Tiles3DScene.Option )
    {
        super();

        this._provider = provider;

        this._load_mesh_set = new Set<Mesh>();
        this._canceled = false;

        this._style_applier = new StyleApplier( this, owner.viewer.glenv );

        // 呼び出し側が後から書き換えても内部状態が変わらないよう複製する
        this._scene_transform = options?.scene_transform
            ? GeoMath.copyMatrix( options.scene_transform, GeoMath.createMatrix() )
            : GeoMath.setIdentity( GeoMath.createMatrix() );

        this._vertical_offset = options?.vertical_offset ?? 0.0;
        this._splat_sh_degree = options?.splat_sh_degree ?? MAX_SH_DEGREE;
        this._splat_max_sh_degree = options?.splat_max_sh_degree ?? MAX_SH_DEGREE;

        this._owner = owner;
        this._mesh_loader = mesh_loader;
        // eslint-disable-next-line
        this._tile_tree = new TileTree( this );
        this._attribution = new AttributionTracker( this, this._tile_tree, this._event_emitter );
        this._show_attributions = options?.show_attributions ?? false;
        this._lod_factor = 1;
        this._sse_threshold = options?.sse_threshold ?? Tiles3DScene.DEFAULT_SSE_THRESHOLD;
        this._frame_count = 0;
        this._camera_pos = GeoMath.createVector3();
        this._cache_delete_interval = Tiles3DScene.DEFAULT_CACHE_DELETE_INTERVAL;
        this._max_cache_bytes = options?.max_cache_bytes ?? Tiles3DScene.DEFAULT_MAX_CACHE_BYTES;
        this._max_content_bytes = options?.max_content_bytes ?? Tiles3DScene.DEFAULT_MAX_CONTENT_BYTES;
        this._texture_compression = options?.texture_compression ?? true;
        this._min_distance = options?.min_distance ?? 0;
        this._max_distance = options?.max_distance ?? Number.POSITIVE_INFINITY;

        // 同時要求の上限はシーンごと。シーンが増えると合計も増える。
        const max_request_count = 40;
        const max_frame_request_count = mesh_loader.getThreadCount();
        this._request_manager = new RequestManager( this, max_request_count, max_frame_request_count );

        this._renderer = new TileRenderer( this, owner.viewer, owner.shader_cache, this._style_applier,
                                           options?.atmosphere_lighting_mode ?? AtmosphereLightingMode.INHERIT );

        // ライトの接続よりあとに作ったシーンも、受光の variant を先にコンパイルしておく
        // eslint-disable-next-line
        if ( owner.viewer.scene.punctual_ready ) {
            this.precompilePunctualVariants();
        }
    }


    /**
     * 描画処理 ({@link mapray.B3dCollection} が毎フレーム呼ぶ)
     * @internal
     */
    override draw( stage: RenderStage, translucent?: boolean )
    {
        if ( this._canceled || this._draw_failed ) {
            // 破棄済み、または描画失敗で諦めたシーン (他のシーン・地形は継続する)
            return;
        }

        if ( !this.isDisplayed() ) {
            return;
        }

        // 例外の原因は tileset のデータで、次のフレームも同じ例外になる。1 回だけログに出して、この scene の draw を止める。
        try {
            this._drawUnsafe( stage, translucent );
        }
        catch ( error ) {
            this._markDrawFailed( error );
        }
    }


    /**
     * {@link draw} の本体。例外はここから {@link draw} の catch へ抜ける。
     */
    private _drawUnsafe( stage: RenderStage, translucent?: boolean ): void
    {
        // 半透明パスは、不透明パスで走査したタイル集合をそのまま使う。
        if ( translucent !== true ) {
            // 同一フレームの複数パス (structure / main / pick) で同じ番号を使う
            this._frame_state = new FrameState( this, stage, this._frame_count );

            // pick は 11x11 切り出しで SSE が約 1/65 に崩れる。本描画のタイル集合を再利用する。
            if ( stage.getRenderTarget() !== RenderStage.RenderTarget.RID ) {
                this._tile_tree.update( this._frame_state, this._request_manager );
            }
        }

        this._renderer.draw( stage, this._tile_tree, translucent );
    }


    /** 描画中の例外を 1 回だけログに出し、以後このシーンの draw を飛ばす (復帰は試みない) */
    private _markDrawFailed( error: unknown ): void
    {
        this._draw_failed = true;
        this._tile_tree?.clearShadowCasters?.();
        this.log( new MaprayError( LogCode.DRAW_ERROR,
            "3D Tiles scene draw failed; this scene will no longer be drawn: " + MaprayError.messageOf( error ),
            { level: LogLevel.ERROR } ) );
    }


    /**
     * このフレームの描画で選んだタイルの splat を out に足す
     *
     * splat は他のデータの splat と 1 つの列にまとめて並べて描くので、タイルのメッシュとは別に集める。
     * このフレームで {@link draw} が走査した後に呼ぶこと。
     *
     * @internal
     */
    collectRenderSplats( out: TileSplat[] ): void
    {
        if ( !this.isDisplayed() ) return;
        this._tile_tree.collectRenderSplats( out );
    }


    /**
     * フレーム終了処理 ({@link mapray.B3dCollection} が毎フレーム呼ぶ)
     * @internal
     */
    override endFrame()
    {
        if ( this._canceled ) {
            return;
        }

        this._tile_tree.resetTraversalReuse();

        this._tile_tree.reduceCacheIfNecessary( this._max_cache_bytes, this._frame_count, this._request_manager );

        // デバッグ統計へ GPU リソース量を出力 (統計が有効な場合のみ走査する)
        // eslint-disable-next-line
        const debug_stats = this._owner.viewer.debug_stats;
        if ( debug_stats ) {
            const info = this.getGpuResourceInfo();
            debug_stats.num_3dtiles_meshes        += info.mesh_count;
            debug_stats.num_3dtiles_textures      += info.texture_count;
            debug_stats.num_3dtiles_texture_bytes += info.texture_bytes;
            debug_stats.num_3dtiles_buffer_bytes  += info.buffer_bytes;
        }

        if ( !this._frame_state ) {
            return;
        }

        // eslint-disable-next-line
        const camera_pos = GeoMath.transformPosition_A( this._owner.viewer.camera.view_to_gocs, ORIGIN_VECTOR, this._camera_pos );

        this._request_manager.update( camera_pos );
        this._mesh_loader.update( this, this._request_manager.getRequestedMeshContents() );

        this._attribution.update();

        // 実フレームで 1 つ進める。訪問・保護・剪定の窓はこの単位
        ++this._frame_count;
    }


    /**
     * 直近の endFrame で見たカメラ位置 (GOCS)
     *
     * MeshLoader が GPU 転送の順序を決めるのに使う。
     * @internal
     */
    get camera_position(): Vector3
    {
        return this._camera_pos;
    }


    /**
     * endFrame ごとに 1 つ進むフレーム番号
     * @internal
     */
    get frame_count(): number
    {
        return this._frame_count;
    }


    /**
     * この圧縮の種類だけを試す (テスト用)。GPU が対応しなければ非圧縮。undefined なら TileMeshBuilder が対応から選ぶ
     * @internal
     */
    get texture_compression_format(): TextureCompression | undefined
    {
        return this._texture_compression_format;
    }

    /** @internal */
    set texture_compression_format( format: TextureCompression | undefined )
    {
        this._texture_compression_format = format;
    }


    /**
     * シーンの後処理を行う
     *
     * {@link B3dCollection.removeScene} から呼び出され、この後このシーンは
     * 描画されない。保持している GPU リソースを解放する。
     * @internal
     */
    override cancel()
    {
        if ( this._canceled ) {
            return;
        }

        this._canceled = true;

        this._tile_tree.disposeAllMeshData();

        this._style_applier.cancel();

        // AbortSignal で中断。中断を実装しない provider では完了通知が来るので、完了時の _canceled ガードで捨てる。
        this._request_manager.cancel();
        this._tile_tree.cancel();

        this._renderer.dispose();
    }


    /**
     * 読み込みが終わっていないものの数
     *
     * 取得中・メッシュ化待ち・GPU 転送待ちのタイルの数に、tileset の初期化中は 1 を足す。
     *
     * @internal
     */
    getNumRequested(): number
    {
        return ( this._tile_tree.initializing ? 1 : 0 ) + this._request_manager.getNumLoading() + this._mesh_loader.getNumPending( this );
    }


    /**
     * シーンが破棄済みかを取得
     * @internal
     */
    isCanceled()
    {
        return this._canceled;
    }


    /**
     * シーンを描く状態か (破棄・描画失敗しておらず、シーンの可視性と viewer の 3D Tiles 表示が有効)
     * @internal
     */
    isDisplayed(): boolean
    {
        // eslint-disable-next-line
        return !this._canceled && !this._draw_failed && this._visibility && this._owner.viewer.getVisibility( ViewerDefs.Category.TILES_3D );
    }


    /** @internal */
    override getRayIntersection( ray: Ray, limit: number )
    {
        if ( !this.isDisplayed() ) {
            return null;
        }

        // デバイスは三角形を調べるときに読む。TileTree は描いたフレームの後にしか三角形を調べないので、WebGPU のデバイスが付く前には読まない
        return this._tile_tree.getRayIntersection( ray, limit, ( mesh, first_feature_id, last_feature_id ) => {
            const first = this._owner.viewer.glenv.device.provoking_vertex === Device.ProvokingVertex.FIRST;
            return this._style_applier.isFeatureHidden( mesh, first ? first_feature_id : last_feature_id );
        } );
    }


    /**
     * 表示詳細度のためのパラメータを設定
     *
     * ScreenSpaceError の閾値に乗算される係数。値が大きいほど閾値が上がり、
     * 粗いタイルが選ばれやすくなる。最小値は
     * {@link Tiles3DScene.MIN_LOD_FACTOR}。
     *
     * @param lod_factor  詳細度係数 (無次元、デフォルトは 1)。{@link Tiles3DScene.MIN_LOD_FACTOR} 未満は MIN_LOD_FACTOR に丸められる
     */
    override setLodFactor( lod_factor: number )
    {
        this._lod_factor = Math.max( lod_factor, Tiles3DScene.MIN_LOD_FACTOR );
    }


    /**
     * 表示詳細度のためのパラメータ (無次元、下限は {@link Tiles3DScene.MIN_LOD_FACTOR})
     */
    get lod_factor(): number
    {
        return this._lod_factor;
    }


    /**
     * ScreenSpaceError の閾値を設定
     *
     * ScreenSpaceError は、タイルの geometricError が画面に占める縦のピクセル数。カメラの縦の画角
     * (`Camera.fov` は対角の画角なので、画面の縦横比から求める) と描画先の高さで測る。
     * 値が大きいほど粗いタイルで細分を打ち切るため、表示の詳細度が低くなる
     * (デフォルトは {@link Tiles3DScene.DEFAULT_SSE_THRESHOLD})。
     *
     * @param sse_threshold  閾値 (ピクセル)
     */
    setSseThreshold( sse_threshold: number )
    {
        this._sse_threshold = sse_threshold;
    }


    /**
     * ScreenSpaceError の閾値 (ピクセル)
     */
    get sse_threshold(): number
    {
        return this._sse_threshold;
    }


    /**
     * タイルのテクスチャの 1 辺の最大解像度を設定する (ピクセル)。
     *
     * タイルに含まれる画像がこの値より大きい場合、アスペクト比を保ったまま収まるように
     * 縮小してから GPU へ転送する。`0` はアプリケーション側の上限なし (デフォルト)。
     * GPU の最大テクスチャサイズ (`MAX_TEXTURE_SIZE`) は常に適用され、実効上限はこの値と GPU 上限の小さい方となる。
     *
     * PLATEAU の LOD2 テクスチャ付きデータセットには 4096×4096 の画像が含まれることがあるが、
     * 建物 1 棟がこの解像度を必要とすることはまれであり、上限を設けることで
     * 読み込み時間と GPU メモリ使用量の双方を削減できる。
     * 既に GPU へ転送済みのタイルには適用されない (次回読み込むタイルから有効)。
     *
     * @param max_texture_size  1 辺の最大解像度 (ピクセル)。0 はアプリケーション側の上限なし (GPU 上限は常に適用)
     */
    setMaxTextureSize( max_texture_size: number )
    {
        this._max_texture_size = max_texture_size;
    }


    /**
     * タイルのテクスチャの 1 辺の最大解像度 (ピクセル)。0 はアプリケーション側の上限なし (GPU 上限は常に適用)。
     */
    get max_texture_size(): number
    {
        return this._max_texture_size;
    }


    /**
     * タイルのテクスチャに GPU 圧縮テクスチャ形式を使用するかを設定する。
     *
     * `true` (デフォルト) の場合、GPU メモリ使用量が非圧縮時の約 1/8 になる。写真テクスチャではほぼ見分けがつかないが、
     * 単色に近い平坦な領域ではわずかに階調差が生じることがある。アルファチャンネルを持つ画像および PBR の各テクスチャマップ
     * (metallic-roughness・法線・オクルージョン) は圧縮しない。GPU が圧縮テクスチャ形式をサポートしない環境では
     * 設定に関わらず非圧縮で転送する。既に転送済みのタイルには適用されない。
     *
     * @param enabled  圧縮テクスチャを使用するか
     */
    setTextureCompression( enabled: boolean )
    {
        this._texture_compression = enabled;
    }


    /**
     * タイルのテクスチャに GPU 圧縮テクスチャ形式を使用するか。
     */
    get texture_compression(): boolean
    {
        return this._texture_compression;
    }


    /**
     * このシーンを描画するカメラ距離の範囲（メートル）を設定する。
     *
     * カメラからタイルのバウンディングボックスまでの距離が範囲外のタイルは、リクエストおよび描画を行わない。
     * 広域データセットで遠方のタイルを読み込まないようにする用途や、近景と遠景で別のシーンを切り替える用途に使用する。
     * 判定はタイル単位で行われるため、同一の建物を含む 2 つのシーンを距離範囲で重ねると Z ファイティングが生じる場合がある。
     *
     * @param min_distance  バウンディングボックス全体がこの距離より内側にあるタイルを描画しない最小距離（メートル、既定値は 0）
     * @param max_distance  バウンディングボックスまでの最短距離がこの値を超えるタイルを描画しない最大距離（メートル、既定値は上限なし）
     */
    setDistanceRange( min_distance: number, max_distance: number )
    {
        this._min_distance = min_distance;
        this._max_distance = max_distance;
    }


    /** このシーンを描画する最小距離（メートル）。詳細は {@link setDistanceRange} を参照。 */
    get min_distance(): number
    {
        return this._min_distance;
    }


    /** このシーンを描画する最大距離（メートル）。詳細は {@link setDistanceRange} を参照。 */
    get max_distance(): number
    {
        return this._max_distance;
    }


    /**
     * 読み込み済みタイルに含まれるテクスチャ解像度の統計情報を取得する。
     *
     * {@link setMaxTextureSize} の上限値を決定するための診断情報。データセット内の画像解像度は
     * `tileset.json` には記載されないため、実際にタイルを読み込みながら観測した集計結果を返す。
     *
     * **これまでに読み込んだタイルの範囲のみが集計対象となる。** カメラが向いていない領域のタイルは
     * 含まれないため、データセット全体の最大値とは限らない。
     *
     * `sizes` の解像度は**ダウンスケール前**の値であり、`downscaled_count` は
     * 実効上限（{@link setMaxTextureSize} と GPU 上限の小さい方）を超えて縮小された枚数を表す。
     *
     * @returns 観測した解像度の一覧（枚数の多い順）と最大辺長
     */
    getTextureSizeInfo(): Tiles3DScene.TextureSizeInfo
    {
        return this._dataset_summary.getTextureSizeInfo();
    }


    /**
     * ロード済みタイルが使用している GPU リソース量を取得する。
     *
     * ロード済みのメッシュについて、テクスチャと頂点・インデックスバッファの
     * 合計バイト数と個数を集計する。共有されているテクスチャは 1 枚として数える。
     *
     * テクスチャのバイト数は GPU 上の形式での推定値 (圧縮テクスチャは圧縮後、それ以外は RGBA 8bit)。
     * 集計に時間がかかるため、毎フレーム呼び出す用途は想定していない。
     *
     * @returns GPU リソースの集計結果
     */
    getGpuResourceInfo(): Tiles3DScene.GpuResourceInfo
    {
        return this._tile_tree.collectGpuResourceInfo();
    }


    /**
     * ロード済みタイルデータのキャッシュ保持量上限（バイト）を設定する。
     *
     * 既定値は上限なし（{@link Tiles3DScene.DEFAULT_MAX_CACHE_BYTES}）であり、一度読み込んだタイルは
     * 再び視界に入った際の再取得を省くため保持し続ける。
     *
     * 上限を設定すると、保持量がこの値を超えた際に、現在表示に使われていないタイルデータを
     * 最終使用フレームが古い順に解放する。表示中のタイルおよび直近のフレームで使用されたタイルは保護されるため、
     * 解放によって現在の表示が欠けることはない（再びその領域に近づいた際に再取得される）。
     *
     * 表示中のタイルだけで上限を超える場合（高精細な視点に対して上限が小さすぎる場合）は表示維持が優先される。
     * 上限には表示範囲の常駐量に対して十分な余裕（目安として 1.5 倍以上）を持たせること。
     *
     * 集計対象はロード済みのメッシュ・テクスチャおよびタイルデータであり、上限はシーン単位で管理される。
     *
     * @param bytes  キャッシュ保持量の上限（バイト）。`Number.POSITIVE_INFINITY` で上限なし
     */
    setMaxCacheBytes( bytes: number )
    {
        this._max_cache_bytes = bytes;
    }


    /**
     * ロード済みタイルデータのキャッシュ保持量上限（バイト）。
     */
    get max_cache_bytes(): number
    {
        return this._max_cache_bytes;
    }


    /**
     * タイルコンテンツ 1 ファイルあたりのサイズ上限（バイト）を設定する。
     *
     * タイル（glb / b3dm / gltf）、外部 tileset JSON、または glTF の外部リソース（buffers / images）の
     * 1 ファイルがこの上限を超えていた場合、パースせずに破棄して `exceeded_limit` をログに出力する
     * （{@link Viewer.LogCode.EXCEEDED_LIMIT}、`feature: "content_bytes"`）。
     * 外部配信データに極端に巨大なファイルが含まれていた場合に、メモリ制約の厳しい端末でブラウザタブが
     * クラッシュするのを防ぐための安全上限。
     *
     * サイズ判定はレスポンス取得後に行われるため、ネットワーク通信量は削減されない（subtree ファイルは対象外）。
     *
     * @param bytes  1 ファイルあたりのサイズ上限（バイト）。`Number.POSITIVE_INFINITY` で上限なし
     */
    setMaxContentBytes( bytes: number )
    {
        this._max_content_bytes = bytes;
    }


    /**
     * content 1 ファイルのサイズ上限 (バイト)。
     */
    get max_content_bytes(): number
    {
        return this._max_content_bytes;
    }


    /**
     * 常駐バイト数の増減を TileTree の会計へ伝える。
     * @internal
     */
    addCacheBytes( delta: number )
    {
        this._tile_tree.addCacheBytes( delta );
    }


    /**
     * 読み込んだ content の中身の種類を記録する
     * @internal
     */
    noteLoadedContent( kind: "mesh" | "splat" ): void
    {
        if ( kind === "mesh" ) this._has_mesh_content = true;
        else this._has_splat_content = true;
    }


    /**
     * ワーカから受け取ったテクスチャの寸法を記録する。
     * @internal
     */
    addTextureSizeInfo( info: readonly Tiles3DLoadSink.TextureSize[] )
    {
        this._dataset_summary.addTextureSizeInfo( info );
    }


    /**
     * タイルキャッシュの削除間隔 (フレーム数) を取得
     * @internal
     */
    getCacheDeleteInterval()
    {
        return this._cache_delete_interval;
    }


    /** この tileset が使う拡張・形式と未対応分。tileset.json を読み終えるまで `undefined` (外部 tileset を読むたびに合算) */
    get tileset_info(): Readonly<Tiles3DScene.TilesetInfo> | undefined
    {
        return this._dataset_summary.tileset_info;
    }


    /**
     * root tileset.json を読み終えた時点の {@link tileset_info} を設定する。
     * @internal
     */
    initTilesetInfo( version: string, extensions_used: readonly string[], extensions_required: readonly string[],
                     unsupported: readonly MaprayError[] ): void
    {
        // ログと同じく target を tileset にする
        this._dataset_summary.initTilesetInfo( version, extensions_used, extensions_required, unsupported.map( error => error.with( { target: error.target ?? this } ) ) );
    }


    /**
     * 外部 tileset を読むたびに {@link tileset_info} へ合算する。
     * @internal
     */
    mergeExternalTilesetInfo( extensions_used: readonly string[], extensions_required: readonly string[],
                              unsupported: readonly MaprayError[] ): void
    {
        this._dataset_summary.mergeExternalTilesetInfo( extensions_used, extensions_required, unsupported.map( error => error.with( { target: error.target ?? this } ) ) );
    }


    /**
     * pick カテゴリ
     * @internal
     */
    override get pick_category(): ViewerDefs.Category
    {
        return ViewerDefs.Category.TILES_3D;
    }


    /** @internal */
    protected override get _log_source(): LogSource
    {
        return LogSource.TILES_3D;
    }


    /**
     * 3D Tiles プロバイダ
     */
    get provider(): Tiles3DProvider
    {
        return this._provider;
    }


    /**
     * 座標オフセット行列を取得
     *
     * @param dst  結果を格納するバッファ
     * @returns dst
     */
    getSceneTransform( dst: Matrix ): Matrix
    {
        return GeoMath.copyMatrix( this._scene_transform, dst );
    }

    /**
     * ロード済みメッシュ追加 (meshLoaded を発火してから登録する)
     * @internal
     */
    addLoadMesh( meshes: Mesh[], metadata?: object )
    {
        this._event_emitter.emit( "meshLoaded", { meshes: meshes, metadata: metadata } );
        for ( const mesh of meshes ) {
            this._load_mesh_set.add( mesh );
        }
    }

    /**
     * ロード済みメッシュ削除 (meshUnloaded を発火してから登録を外す)
     * @internal
     */
    removeLoadMesh( meshes: Mesh[] )
    {
        this._event_emitter.emit( "meshUnloaded", { meshes: meshes } );
        for ( const mesh of meshes ) {
            this._load_mesh_set.delete( mesh );
        }
    }


    /**
     * 出典ダイアログに出す出典
     * @internal
     */
    override getAttributions(): Attributions | undefined
    {
        return this._attribution.getAttributions();
    }


    /**
     * @internal
     */
    override getDisplayedAttributions(): Attributions | undefined
    {
        // 描画に失敗したシーンは、その後タイルを描かない
        return this._show_attributions && !this._draw_failed ? this._attribution.getAttributions() : undefined;
    }


    /**
     * OGC 3D Tiles Style (feature 単位の宣言的スタイル) を設定する。
     *
     * feature のプロパティ (Batch Table / EXT_structural_metadata) に基づき色・表示を
     * 切り替える。`null` で解除。スタイル JSON をそのまま渡すこともできる。
     * feature を持たないタイルは属性の無い 1 つの feature として評価し、その `show` / `color` を
     * タイル全体に掛ける。
     *
     * 描画に適用されるのはスタイルの `color` と `show` だけで、`pointSize` / `meta` は
     * 評価されても描画には反映されない ({@link mapray.Tiles3DStyle} を参照)。
     *
     * ```ts
     * scene.setStyle( {
     *     color: "(${bldg:measuredHeight} >= 60) ? color('red') : color('#8fb7d6')",
     *     show:  "${bldg:measuredHeight} > 0",
     * } );
     * ```
     */
    setStyle( style: Tiles3DStyle | Tiles3DStyle.StyleJson | null ): void
    {
        this._style_applier.setStyle( style );
    }


    /**
     * 現在設定されている feature style (未設定なら `null`)。
     *
     * {@link setStyle} に JSON を渡した場合は変換後の {@link Tiles3DStyle} を返す。
     */
    get style(): Tiles3DStyle | null
    {
        return this._style_applier.style ?? null;
    }


    /**
     * スタイルの色と、タイルの元の色 (テクスチャ × 頂点色 × baseColorFactor) の合成方法を設定する。
     * 既定は {@link Tiles3DScene.StyleColorBlendMode.HIGHLIGHT}。
     *
     * どの方法でも、スタイルの `show` が偽の feature は描かない。HIGHLIGHT / MIX ではスタイルの
     * アルファを元のアルファに掛ける (REPLACE はスタイルのアルファで置き換える)。
     *
     * @param mode  合成方法
     * @throws Error 未知の合成方法を指定した場合
     */
    setStyleColorBlendMode( mode: Tiles3DScene.StyleColorBlendMode ): void
    {
        if ( !Object.values( Tiles3DScene.StyleColorBlendMode ).includes( mode ) ) {
            throw new Error( `Unknown 3D Tiles style color blend mode: ${String( mode )}` );
        }
        this._style_applier.setStyleColorBlendMode( mode );
    }


    /**
     * スタイルの色の合成方法。既定は {@link Tiles3DScene.StyleColorBlendMode.HIGHLIGHT}。
     * 詳細は {@link Tiles3DScene.setStyleColorBlendMode}
     */
    get style_color_blend_mode(): Tiles3DScene.StyleColorBlendMode
    {
        return this._style_applier.style_color_blend_mode;
    }


    /**
     * {@link Tiles3DScene.StyleColorBlendMode.MIX} で混ぜる割合を設定する。
     *
     * 0 で元の色、1 でスタイルの色になる。既定は 0.5。[0, 1] にクランプする。
     *
     * @param amount  混ぜる割合
     */
    setStyleColorBlendAmount( amount: number ): void
    {
        this._style_applier.setStyleColorBlendAmount( amount );
    }


    /**
     * {@link Tiles3DScene.StyleColorBlendMode.MIX} で混ぜる割合。0 で元の色、1 でスタイルの色。
     * 値域は [0, 1]、既定は 0.5。
     */
    get style_color_blend_amount(): number
    {
        return this._style_applier.style_color_blend_amount;
    }


    /**
     * feature-state (hover/select 等) を設定する。
     *
     * style の式から `${state.NAME}` で参照され、動的なハイライトに使う。設定すると
     * 該当 feature だけを更新するので、毎フレームの hover でも軽い。
     * `setStyle` で state を参照するスタイルを適用しておくこと (適用していないと
     * 見た目に反映されない)。
     *
     * ```ts
     * scene.setStyle( { color: "${state.hover} === true ? color('yellow') : color('#8fb7d6')" } );
     * // pick 結果に対して
     * const result = viewer.pick( screen_position );
     * if ( result?.category === mapray.Viewer.Category.TILES_3D &&
     *      result.tile_content && result.tile_feature_id !== undefined ) {
     *     scene.setFeatureState( result.tile_content, result.tile_feature_id, { hover: true } );
     * }
     * ```
     *
     * `viewer.rendering_lost` の後は何もしない。
     *
     * @param content  pick 結果の `tile_content` (所属 content)
     * @param feature_id  feature ID
     * @param state  状態 (既存値へマージ)。`null` で当該 feature の state を解除。
     * @throws Error  `content` が pick 結果の `tile_content` でない場合、別の `Tiles3DScene` の content の場合、
     *                または `feature_id` が 0 以上の整数でない場合
     */
    setFeatureState( content: Tiles3DContent, feature_id: number, state: Tiles3DStyle.State | null ): void
    {
        if ( !( content instanceof Tiles3DNodeContent ) ) {
            throw new Error( "setFeatureState: content must be the tile_content of a pick result" );
        }
        if ( content.getNode().getScene() !== this ) {
            throw new Error( "setFeatureState: content belongs to another Tiles3DScene" );
        }
        if ( !Number.isInteger( feature_id ) || feature_id < 0 ) {
            throw new Error( "setFeatureState: feature_id must be a non-negative integer" );
        }
        if ( this._owner.viewer.rendering_lost ) {
            return;
        }

        this._style_applier.setFeatureState( content, feature_id, state );
    }


    /**
     * ノードキャッシュから外された content の feature-state を捨てる。
     * @internal
     */
    pruneFeatureStates( content: Tiles3DNodeContent ): void
    {
        this._style_applier.pruneFeatureStates( content );
    }


    /**
     * すべての feature-state を解除し、state 抜きの色へ戻す。
     */
    clearFeatureStates(): void
    {
        this._style_applier.clearFeatureStates();
    }


    /**
     * 大気ライティングモードを設定する。
     *
     * `INHERIT` の場合は `viewer.atmosphere` の全体デフォルトに追随し、
     * `PHYSICAL` / `SIMPLE` / `OFF` を指定した場合はそのモードに固定する。
     */
    setAtmosphereLightingMode( mode: AtmosphereLightingMode ): void
    {
        this._renderer.setAtmosphereLightingMode( mode );
    }


    /**
     * 現在設定されている大気ライティングモード（`INHERIT` / `AUTO` を含む設定値）。
     * 実効モードは描画時に決定される。
     */
    get atmosphere_lighting_mode(): AtmosphereLightingMode
    {
        return this._renderer.atmosphere_lighting_mode;
    }


    /**
     * 鉛直オフセット（メートル）を設定する。
     *
     * 多くの 3D Tiles データセットは WGS84 楕円体高で配置されている一方、Mapray の地形は
     * 標高（ジオイド高基準）であるため、両者を整合させるにはジオイド高 N の分だけ 3D Tiles 側をオフセットする必要がある。
     *
     * 例: 日本付近ではジオイド高 N が約 +37 m であるため、`setVerticalOffset(-37)` で地形と概ね一致する。
     *
     * タイルごとにバウンディングボックス中心の鉛直上方向（地心から外向き）へ平行移動する。
     * 隣接タイル間で鉛直方向がわずかに異なるため、タイル境界には「オフセット × タイル間距離 ÷ 地球半径」程度の
     * 段差が生じる（-37 m・1 km 間隔で約 6 mm）。
     *
     * オフセット値はシーン全体に一律で適用される。ジオイド高が大きく変化する広域を跨ぐ場合は地域ごとにシーンを分割すること。
     *
     * @param meters  鉛直オフセット（メートル。正で上方向、負で下方向）
     */
    setVerticalOffset( meters: number ): void
    {
        this._vertical_offset = meters;
    }


    /**
     * 現在の鉛直オフセット（メートル）。
     */
    get vertical_offset(): number
    {
        return this._vertical_offset;
    }


    /**
     * Gaussian splat のタイルで評価する SH の次数を設定する。
     *
     * 読み込み済みのタイルにも次のフレームから効く。
     *
     * @param degree  SH の次数 ({@link splat_sh_degree})。0 で視線方向による色の変化なし
     *
     * @experimental
     */
    setSplatShDegree( degree: number ): void
    {
        this._splat_sh_degree = degree;
    }


    /**
     * Gaussian splat のタイルで評価する SH の次数
     *
     * 0 以上の値をとり、小数は切り捨てる。タイルのデータが持つ次数を超える値は、データの次数として扱う。
     * 負の値のときは 0、NaN のときは 3 として描き、警告のログを出す。
     *
     * @defaultValue 3
     *
     * @experimental
     */
    get splat_sh_degree(): number
    {
        return this._splat_sh_degree;
    }


    /**
     * 描くときの {@link splat_sh_degree}。使えない値なら警告のログを 1 回出し、代わりの値を返す
     *
     * @internal
     */
    splatShDegreeToDraw(): number
    {
        const degree = this._splat_sh_degree;
        if ( degree >= 0 ) {
            forgetOnce( this, SPLAT_SH_DEGREE_FEATURE );
            return Math.floor( degree );
        }
        const used = Number.isNaN( degree ) ? MAX_SH_DEGREE : 0;
        if ( markOnce( this, SPLAT_SH_DEGREE_FEATURE ) ) {
            this.log( new MaprayError( LogCode.INVALID_VALUE, `splat SH degree ${degree} is not a number from 0; using ${used}`,
                                       { level: LogLevel.WARNING, feature: SPLAT_SH_DEGREE_FEATURE } ) );
        }
        return used;
    }


    /**
     * Gaussian splat のタイルを読むときの SH の次数の上限。これを超える次数の係数は読み捨てる。
     *
     * 詳細は {@link Tiles3DScene.Option.splat_max_sh_degree} を参照。
     *
     * @experimental
     */
    get splat_max_sh_degree(): number
    {
        return this._splat_max_sh_degree;
    }


    /**
     * 読むときの {@link splat_max_sh_degree}。使えない値なら警告のログを 1 回出し、代わりの値を返す
     *
     * @internal
     */
    splatMaxShDegreeToLoad(): number
    {
        const degree = this._splat_max_sh_degree;
        if ( degree >= 0 ) return Math.min( MAX_SH_DEGREE, Math.floor( degree ) );
        const used = Number.isNaN( degree ) ? MAX_SH_DEGREE : 0;
        logOnce( this, new MaprayError( LogCode.INVALID_VALUE, `splat max SH degree ${degree} is not a number from 0; using ${used}`,
                                        { level: LogLevel.WARNING, feature: SPLAT_MAX_SH_DEGREE_FEATURE } ), error => this.log( error ) );
        return used;
    }


    /**
     * マテリアルフックを設定する。
     *
     * このシーンの全タイルの描画に {@link mapray.MaterialHook} を適用する。`null` で解除する。
     * タイルは動的にストリーミングされるため、フックはシーン単位で設定する（{@link mapray.MeshNode.setMaterialHook} はノード単位）。
     *
     * 3D Tiles では LOD 入力およびインスタンス属性は常に 0 となり、`KHR_materials_unlit` タイルに対しても `material()` が呼ばれる。
     * 法線を持たないタイルでは、フラグメントフックの `m.normal` は地心から外向きの方向、頂点フックの `v.normal` は `(0, 0, 0)` となる。
     * シャドウ深度パスでは頂点フックを実行せず、タイルの走査も変位前のバウンディングボックスでカリングするため、
     * 頂点変位フックによる変位は影の形状には反映されない。
     *
     * @param hook  適用するマテリアルフック、または解除する場合は `null`
     *
     * @throws TypeError  `hook` が {@link mapray.MaterialHook} でも `null` でもない場合
     * @throws Error  描画するバックエンドの言語のソースが無いステージを `hook` が持つとき (設定は変わらない)
     */
    setMaterialHook( hook: MaterialHook | null ): void
    {
        if ( hook !== null && !( hook instanceof MaterialHook ) ) {
            throw new TypeError( "Tiles3DScene.setMaterialHook: hook must be a MaterialHook or null" );
        }
        hook?.requireSourceFor( this._owner.viewer.glenv.shader_language );
        this._material_hook = hook ?? undefined;
    }


    /**
     * 現在設定されているマテリアルフック（未設定時は `null`）。
     */
    get material_hook(): MaterialHook | null
    {
        return this._material_hook ?? null;
    }


    /**
     * CSM シャドウキャスタの収集。
     *
     * 光の方向へ拡張した視体積で再トラバースし、{@link encodeShadowCasters} が積むタイルの一覧を構築する
     * (メインカラーパスの可視一覧だけでは、画面外にある建物の影が落ちない)。
     * シャドウマップの描画前に Viewer が毎フレーム呼ぶ。
     *
     * @param stage          親レンダリングステージ
     * @param volume_planes  走査する体積の平面 (視点空間)
     * @internal
     */
    collectShadowCasters( stage: RenderStage, volume_planes: readonly Vector4[] ): void
    {
        this._shadow_casters_from_traversal = true;
        // splat は影を落とさない。splat だけの tileset で影のために走査すると、画面外のタイルを読んで通信と GPU のメモリを使うだけになる
        if ( !this.isDisplayed() || ( this._has_splat_content && !this._has_mesh_content ) ) {
            this._tile_tree.clearShadowCasters();
            return;
        }
        try {
            const frame_state = new FrameState( this, stage, this._frame_count, volume_planes );
            this._tile_tree.collectShadowCasters( frame_state, this._request_manager );
        }
        catch ( error ) {
            this._markDrawFailed( error );
        }
    }


    /**
     * シャドウキャスタの一覧をメインカラーパスの可視一覧に戻す
     * @internal
     */
    resetShadowCasters(): void
    {
        this._shadow_casters_from_traversal = false;
    }


    /**
     * メインカラーパスで可視だったタイルの、視点からの距離範囲を range に統合する (シャドウカスケードの範囲算出用)。
     * タイルのバウンディングボックスは中心と外接球の半径で評価する。
     * @internal
     */
    accumulateViewDistanceRange( eye: Vector3, range: Float64Array ): void
    {
        if ( !this.isDisplayed() ) return;
        for ( const render_tile of this._tile_tree.getRenderTileList() ) {
            const node = render_tile.node;
            if ( !node ) continue;
            const box = node.getBoundingBox();
            const c = box.getCenter();
            const size = box.getSize();
            const r = 0.5 * Math.sqrt( size[0] * size[0] + size[1] * size[1] + size[2] * size[2] );
            LightShadow.accumulateBoxDistance( eye, c[0], c[1], c[2], r, r, r, range );
        }
    }


    private _getShadowCasterTileList(): Tiles3DNodeContent.TileMeshData[]
    {
        return this._shadow_casters_from_traversal ? this._tile_tree.getShadowTileList()
                                                   : this._tile_tree.getRenderTileList();
    }


    /**
     * CSM シャドウキャスタ深度パス。
     *
     * シャドウキャスタの一覧 ({@link collectShadowCasters} の結果。収集していなければメインカラーパスの可視一覧)
     * を、開いているカスケードの影のパスへ深度だけで積む。
     *
     * @param stage     影のパスを開いているレンダリングステージ
     * @param counters  カリング件数の集計先 (省略可)
     * @returns 積んだタイル数
     *
     * @internal
     */
    encodeShadowCasters( stage: RenderStage, counters?: ShadowCasterCulling.Counters ): number
    {
        if ( !this.isDisplayed() ) {
            return 0;
        }
        return this._renderer.encodeShadowCasters( stage, this._getShadowCasterTileList(), counters );
    }


    /**
     * CSM 影キャスタ集合のハッシュへの畳み込み。
     *
     * {@link encodeShadowCasters} の描画内容を決める状態を hasher に畳み込む。
     * TileMeshData はコンテンツ側にキャッシュされた永続オブジェクトのため、
     * タイルのロード/解放/LOD 切替で識別子が変わり、ハッシュ値が変化する。
     *
     * @param hasher  キャスタハッシュビルダ
     *
     * @internal
     */
    hashShadowCasters( hasher: ShadowDirtyState.CasterHasher ): void
    {
        if ( !this.isDisplayed() ) {
            hasher.addNumber( 0 );
            return;
        }
        const render_tile_list = this._getShadowCasterTileList();
        hasher.addNumber( render_tile_list.length );
        hasher.addNumber( this._vertical_offset );
        // スタイルで隠した feature は影を落とさないので、スタイルと feature-state の変化でも焼き直す
        hasher.addNumber( this._style_applier.revision );
        for ( const render_tile of render_tile_list ) {
            hasher.addObject( render_tile );
            hasher.addNumber( render_tile.style_texture_version ?? -1 );
        }
    }


    /**
     * ライトグリッド受光 variant を先行コンパイルする。
     *
     * Scene に最初のライトが接続された時点で B3dCollection 経由で呼ばれ、描画
     * フレームでの一斉初回コンパイルを避ける。
     *
     * @internal
     */
    precompilePunctualVariants(): void
    {
        this._renderer.precompilePunctualVariants();
    }
}



namespace Tiles3DScene {


/**
 * @enum
 * スタイル色とタイルの元の色（テクスチャ × 頂点カラー × `baseColorFactor`）の合成モード。
 *
 * @see {@link Tiles3DScene.setStyleColorBlendMode}
 */
export const StyleColorBlendMode = Enum( {

    /** スタイル色で置き換える */
    REPLACE: "replace",

    /** 元の色にスタイル色を乗算する（白の場合は元の見た目のまま、既定値） */
    HIGHLIGHT: "highlight",

    /** 元の色とスタイル色を {@link Tiles3DScene.setStyleColorBlendAmount} の割合で線形補間する */
    MIX: "mix",

} );

/** @hidden */
export type StyleColorBlendMode = EnumType<typeof StyleColorBlendMode>;


/**
 * {@link Tiles3DScene.tileset_info} の型。
 */
export interface TilesetInfo {

    /** `tileset.json` の `asset.version`（`"1.0"` または `"1.1"`） */
    readonly version: string;

    /** 使用している拡張名の一覧（ルートおよび読み込み済みの外部 tileset の合算） */
    extensions_used: readonly string[];

    /** 必須の拡張名の一覧（ルートおよび読み込み済みの外部 tileset の合算） */
    extensions_required: readonly string[];

    /**
     * 読み込めなかった tileset のエラー情報。`extensionsRequired` に未対応の拡張が含まれるルートまたは外部 tileset ごとに、
     * `code` が `unsupported_extension` のログ項目が 1 件格納される（すべて対応している場合は空配列）
     */
    unsupported: readonly Viewer.LogItem[];

    /** 読み込まれた外部 tileset の数 */
    readonly external_tilesets: number;

}


/**
 * データセットに含まれていたテクスチャ 1 解像度分の統計情報。
 *
 * 解像度はダウンスケール ({@link Tiles3DScene.setMaxTextureSize} および GPU 上限による縮小) 前の値。
 */
export interface TextureSizeEntry {
    /** 画像の幅 (ピクセル) */
    width: number;

    /** 画像の高さ (ピクセル) */
    height: number;

    /** この解像度の画像を読み込んだ枚数 */
    count: number;
}


/**
 * {@link Tiles3DScene.getTextureSizeInfo} の戻り値型。
 */
export interface TextureSizeInfo {
    /** 観測した解像度の一覧 (枚数の多い順) */
    sizes: TextureSizeEntry[];

    /** 観測した最大辺長 (ピクセル)。1 枚も読み込んでいない場合は 0 */
    longest_side: number;

    /** 上限 ({@link Tiles3DScene.setMaxTextureSize} と GPU 上限の小さい方) を超えてダウンスケールした枚数 */
    downscaled_count: number;
}


/**
 * {@link Tiles3DScene.getGpuResourceInfo} の結果。
 */
export interface GpuResourceInfo {
    /** テクスチャの合計バイト数 (GPU 上の形式での推定値。圧縮テクスチャは圧縮後、それ以外は RGBA 8bit) */
    readonly texture_bytes: number;

    /** 頂点・インデックスバッファの合計バイト数 */
    readonly buffer_bytes: number;

    /** テクスチャ枚数 (共有されるものは 1 枚として数える) */
    readonly texture_count: number;

    /** ロード済みメッシュ数 */
    readonly mesh_count: number;
}


/**
 * ScreenSpaceError 閾値のデフォルト値 (ピクセル、縦の画角で測る。{@link Tiles3DScene.setSseThreshold})
 */
export const DEFAULT_SSE_THRESHOLD: number = 19;



/**
 * タイルキャッシュ削除間隔 (フレーム数) のデフォルト値
 * @internal
 */
export const DEFAULT_CACHE_DELETE_INTERVAL: number = 600;



/**
 * ロード済みタイルデータの保持量上限 (バイト) のデフォルト値 (上限なし)
 *
 * 詳細は {@link Tiles3DScene.setMaxCacheBytes}
 */
export const DEFAULT_MAX_CACHE_BYTES: number = Number.POSITIVE_INFINITY;



/**
 * content 1 ファイルのサイズ上限 (バイト) のデフォルト値 (上限なし)
 *
 * 詳細は {@link Tiles3DScene.setMaxContentBytes}
 */
export const DEFAULT_MAX_CONTENT_BYTES: number = Number.POSITIVE_INFINITY;



/**
 * {@link Tiles3DScene.setLodFactor} に設定できる最小値
 */
export const MIN_LOD_FACTOR: number = 0.5;



/**
 * シーンのイベントエミッタ型
 * @internal
 */
export type SceneEventEmitter = EventEmitter<B3dSceneBase.SceneEventMap>;



export interface Option {

    /**
     * 出典情報を画面上の出典表示欄に表示するかどうか。
     *
     * `true` のとき、タイルを描画している間はプロバイダの出典および描画中タイルの glTF の `asset.copyright` を
     * {@link mapray.Viewer.attribution_controller} の出典表示欄に表示し、非表示時または {@link mapray.B3dCollection.removeScene} 時に取り下げる。
     * ロゴ画像は {@link mapray.Attribution.Json.logo_display} を持つ出典のみ画面上に表示される。
     * 出典ダイアログにはこの値に関わらず出典が表示される。
     * `false` の場合でも、出典の更新は {@link mapray.B3dSceneBase.addEventListenerForUpdateAttributions} で受け取ることができる。
     *
     * @defaultValue false
     */
    show_attributions?: boolean;

    /**
     * タイルの変換に適用する座標オフセット行列（GOCS、メートル。既定値は単位行列）
     *
     * 詳細は {@link Tiles3DScene.getSceneTransform} を参照。
     */
    scene_transform?: Matrix;

    /**
     * Screen Space Error の閾値（ピクセル、既定値は {@link Tiles3DScene.DEFAULT_SSE_THRESHOLD}）
     *
     * 詳細は {@link Tiles3DScene.setSseThreshold} を参照。
     */
    sse_threshold?: number;

    /**
     * ロード済みタイルデータのキャッシュ保持量上限（バイト）
     *
     * 省略時は上限なし（{@link Tiles3DScene.DEFAULT_MAX_CACHE_BYTES}）。
     * 詳細は {@link Tiles3DScene.setMaxCacheBytes} を参照。
     */
    max_cache_bytes?: number;

    /**
     * タイルコンテンツ 1 ファイルあたりのサイズ上限（バイト）
     *
     * 省略時は上限なし（{@link Tiles3DScene.DEFAULT_MAX_CONTENT_BYTES}）。
     * 詳細は {@link Tiles3DScene.setMaxContentBytes} を参照。
     */
    max_content_bytes?: number;

    /**
     * タイルのテクスチャを GPU 圧縮形式で保持するかどうか（既定値は `true`）
     *
     * 詳細は {@link Tiles3DScene.setTextureCompression} を参照。
     */
    texture_compression?: boolean;

    /**
     * このシーンを描画する最小距離（メートル、既定値は 0）。詳細は {@link Tiles3DScene.setDistanceRange} を参照。
     */
    min_distance?: number;

    /**
     * このシーンを描画する最大距離（メートル、既定値は上限なし）。詳細は {@link Tiles3DScene.setDistanceRange} を参照。
     */
    max_distance?: number;

    /**
     * 大気ライティングモード（既定値は {@link AtmosphereLightingMode.INHERIT}）。
     *
     * - `INHERIT`: `viewer.atmosphere` の全体デフォルトに追随
     * - `AUTO`: 法線属性（`NORMAL`）を持つタイルは `PHYSICAL`、持たないタイルは `SIMPLE`（Google Photorealistic 3D Tiles 等）
     * - `PHYSICAL`: `PHYSICAL` を強制（法線属性を持たないタイルは `SIMPLE` にフォールバック）
     * - `SIMPLE`: 全タイルで `SIMPLE` を強制（空気遠近なし。法線属性を持たないタイルは天頂方向を法線として代用）
     * - `OFF`: 大気ライティング無効
     *
     * Gaussian splat のタイルは天頂方向を法線として代用し、`AUTO` と `PHYSICAL` では空気遠近も重ねる。
     */
    atmosphere_lighting_mode?: AtmosphereLightingMode;

    /**
     * 鉛直オフセット（メートル）。3D Tiles の楕円体高から Mapray の標高への補正値。
     *
     * 例: 日本付近ではジオイド高が約 +37 m であるため、`-37` を指定すると地形と概ね一致する。
     * 0（既定値）で補正なし。
     *
     * 詳細は {@link Tiles3DScene.setVerticalOffset} を参照。
     */
    vertical_offset?: number;

    /**
     * Gaussian splat のタイルで評価する SH の次数。既定値は 3
     *
     * 詳細は {@link Tiles3DScene.splat_sh_degree} を参照。
     *
     * @experimental
     */
    splat_sh_degree?: number;

    /**
     * Gaussian splat のタイルを読むときの SH の次数の上限。既定値は 3
     *
     * これを超える次数の係数は読み込み時に捨て、GPU メモリを減らす。捨てた係数は後から戻せないので、シーンを作るときにだけ指定できる。
     *
     * 0 以上の値をとり、小数は切り捨てる。3 を超える値は 3 として扱う。負の値のときは 0、NaN のときは 3 として読み、警告のログを出す。
     *
     * @experimental
     */
    splat_max_sh_degree?: number;
}



} // namespace Tiles3DScene


const SPLAT_SH_DEGREE_FEATURE     = "Tiles3DScene.setSplatShDegree()";
const SPLAT_MAX_SH_DEGREE_FEATURE = "Tiles3DScene.Option.splat_max_sh_degree";


export default Tiles3DScene;
