import GeoMath, { Matrix, Vector3, Vector4 } from "./GeoMath";
import Ray from "./Ray";
import Mesh, { MeshData } from "./Mesh";
import type GLEnv from "./GLEnv";
import type Texture from "./Texture";
import type Viewer from "./Viewer";
import * as ViewerDefs from "./ViewerDefs";
import B3dNative from "./B3dNative";
import B3dBinary from "./B3dBinary";
import B3dMaterial from "./B3dMaterial";
import B3dCubeMaterial from "./B3dCubeMaterial";
import type B3dCollection from "./B3dCollection";
import type B3dProvider from "./B3dProvider";
import * as AtmosphereLighting from "./AtmosphereLighting";
import { AtmosphereLightingMode } from "./AtmosphereLighting";
import WasmTool from "./WasmTool";
import b3dtile_factory from "./wasm/b3dtile.js";
import RenderStage, { B3D_STATE } from "./RenderStage";
import B3dSceneBase from "./B3dSceneBase";
import { RESERVED_RID } from "./PickFeatureId";
import ShadowCasterCulling from "./ShadowCasterCulling";
import LightShadow from "./LightShadow";
import type ShadowDirtyState from "./ShadowDirtyState";
import type { Attributions } from "./Attribution";
import { cfa_assert } from "./util/assertion";
import { MaprayError, LogCode, LogLevel, LogSource } from "./MaprayError";


/**
 * 特定の {@link B3dProvider} インスタンスに対応するシーンデータを表示する。
 *
 * このクラスのインスタンスは {@link B3dCollection.createScene}
 * メソッドにより生成する。
 *
 * {@link B3dScene.visibility} プロパティが false のときは、this
 * のシーンは表示せず、交差は判定されない。
 *
 * @see {@link B3dProvider}
 * @see {@link B3dCollection.createScene}
 *
 * @hideconstructor
 */
class B3dScene extends B3dSceneBase {

    /**
     * {@link B3dScene.lod_factor} の既定値
     */
    static readonly DEFAULT_LOD_FACTOR = 2.0;

    /** @internal */
    static readonly MIN_LOD_FACTOR = 0.5;

    /** @internal */
    static readonly RADIUS_FACTOR = Math.sqrt( 3 );

    // LEVEL_INTERVAL が小さいとタイル分割が増え、大きいとレベルの誤差が増える。誤差は最大 (LEVEL_INTERVAL + 1) / 2。
    /** @internal */
    static readonly LEVEL_INTERVAL = 0.5;

    /** B3dCube 削減閾値 @internal */
    static readonly CUBE_REDUCE_THRESH = 1.5;

    /** B3dCube 削減係数 @internal */
    static readonly CUBE_REDUCE_FACTOR = 1.2;

    /** この個数以下なら MeshNode を削減しない @internal */
    static readonly MESH_REDUCE_LOWER = 300;

    /** MeshNode 削減閾値 @internal */
    static readonly MESH_REDUCE_THRESH = 1.5;

    /** MeshNode 削減係数 @internal */
    static readonly MESH_REDUCE_FACTOR = 1.2;

    /** リクエスト中のリクエスト数の最大値 @internal */
    static readonly MAX_TILE_REQUESTEDS = 15;

    // 現在読み込まれているレベルと次に読み込むレベルの差を制限する
    // 1は強制的に次のレベルを読み込むように制限することを意味する
    /** @internal */
    static readonly MAX_SKIP_NODES = 1;

    /** @internal */
    _owner: B3dCollection;

    /** @internal */
    _provider: B3dProvider;

    /** @internal */
    _glenv: GLEnv;

    private _status: TreeState;

    /** @internal */
    _native: B3dNative | null;

    /** @internal */
    _root_cube: B3dCube | null;

    // 幾何計算関連 (_setupMetadata() で設定)

    /** @internal */
    _rho!: number;

    /** @internal */
    _a0cs_to_gocs!: Matrix;

    private _gocs_to_a0cs!: Matrix;

    private _lod_factor: number;

    /**
     * 大気ライティングモード (既定 INHERIT = viewer.atmosphere の全体デフォルトに追随)
     *
     * @internal
     */
    _atm_mode: AtmosphereLightingMode;

    // キャッシュ処理関連

    /**
     * 現行フレーム番号
     *
     * @internal
     */
    _frame_counter: number;

    /**
     * ツリー上の B3dCube インスタンス数
     *
     * @internal
     */
    _num_tree_cubes: number;

    /**
     * 現行フレームでのアクセス B3dCube 数 (祖先含む)
     *
     * @internal
     */
    _num_touch_cubes: number;

    /** _num_touch_cubes の履歴 */
    private _hist_stats: HistStats;

    /**
     * ツリー上の MeshNode インスタンス数
     *
     * @internal
     */
    _num_tree_meshes: number;

    /**
     * 現行フレームでのアクセス MeshNode 数
     *
     * @internal
     */
    _num_touch_meshes: number;

    /**
     * 現在の REQUESTED 状態の数
     *
     * @internal
     */
    _num_tile_requesteds: number;

    /** @internal */
    _num_cube_createds: number;

    // 初期用の特殊プロパティ
    private _b3d_req_id: AbortController | undefined;

    /**
     * リクエストキュー
     * - 常にPriority順にソート済み
     * - サイズは B3dScene.MAX_TILE_REQUESTEDS を超えない
     *
     * @internal
     */
    _request_queue: RequestQueueItem[];

    // 同一レンダーステージ内の再描画パスで再利用するトラバース結果
    private _traversal_pstage: RenderStage | null;
    private _traversal_mesh_node_list: MeshNode[] | null;

    /**
     * true のときシャドウキャスタの一覧は collectShadowCasters() の走査で構築する
     * (メインカラーパスの可視一覧だけでは、画面外にある建物の影が落ちない)
     *
     * @internal
     */
    _shadow_casters_from_traversal: boolean;

    /**
     * encodeShadowCasters() が積むメッシュの一覧
     *
     * @internal
     */
    _shadow_mesh_node_list: MeshNode[] | null;

    /**
     * accumulateViewDistanceRange() が参照する、前フレームのメインカラーパスの可視一覧
     *
     * endFrame() で消去しない。参照するのは cube の領域だけで、メッシュが破棄されても残る。
     *
     * @internal
     */
    _view_mesh_node_list: MeshNode[] | null;

    // カスケードごとに `encodeShadowCasters` を呼ぶため、行列の一時領域を再利用する。
    private _shadow_lclip_scratch: Matrix | undefined;
    private _shadow_clip_scratch: Matrix | undefined;

    /**
     * シーンのイベント
     *
     * B3dCube と MeshNode が読み込み失敗とメッシュの生成・破棄を通知する。
     *
     * @internal
     */
    declare readonly _event_emitter: B3dSceneBase.SceneEventEmitter;

    private _custom_attribute_info: B3dScene.CustomAttributeInfo[];

    /**
     * タイルデータの形式 (メタデータの tile_format)
     *
     * B3dCube がタイルのデコードに使う。
     *
     * @internal
     */
    _tile_format: number;

    private _options: B3dScene.Option;


    /**
     * アプリは生成しない ({@link B3dCollection.createScene} が生成する)。
     *
     * @param owner  this の所有者
     * @param provider  B3D データプロバイダ
     * @param options  シーンオプション
     * @internal
     */
    constructor( owner: B3dCollection, provider: B3dProvider, options?: B3dScene.Option )
    {
        super();

        this._owner      = owner;
        this._provider   = provider;
        this._glenv      = owner.viewer.glenv;
        this._status     = TreeState.NOT_READY;
        this._native     = null;
        this._root_cube  = null;

        this._lod_factor   = B3dScene.DEFAULT_LOD_FACTOR;

        this._atm_mode     = options?.atmosphere_lighting_mode ?? AtmosphereLightingMode.INHERIT;

        this._frame_counter   = 0;

        this._num_tree_cubes  = 0;
        this._num_touch_cubes = 0;
        this._hist_stats = new HistStats();

        this._num_tree_meshes  = 0;
        this._num_touch_meshes = 0;

        this._num_tile_requesteds = 0;

        this._num_cube_createds = 0;

        this._b3d_req_id = undefined;

        this._request_queue = [];

        this._traversal_pstage = null;
        this._traversal_mesh_node_list = null;

        this._shadow_casters_from_traversal = false;
        this._shadow_mesh_node_list = null;
        this._view_mesh_node_list = null;
        this._shadow_lclip_scratch = undefined;
        this._shadow_clip_scratch = undefined;

        this._custom_attribute_info = [];
        this._tile_format = 1;

        // load_feature_id_attribute は既定 OFF (ON で clip ベイクと頂点あたり 4 バイトが増える)。
        this._options = { ...( options ?? {} ) };

        // ライト接続後に生成されたシーンも受光 variant を先行コンパイルする
        if ( owner.viewer.scene.punctual_ready ) {
            this.precompilePunctualVariants();
        }

        const wa_module = owner.getWasmModule();
        if ( wa_module ) {
            this._startInitialization( wa_module );
        }
    }


    /**
     * B3D データプロバイダ
     */
    get provider(): B3dProvider { return this._provider; }


    /**
     * pick カテゴリ
     *
     * @internal
     */
    override get pick_category(): ViewerDefs.Category { return ViewerDefs.Category.B3D_SCENE; }


    /** @internal */
    protected override get _log_source(): LogSource { return LogSource.B3D; }


    /**
     * 表示詳細度のためのパラメータ
     *
     * @defaultValue 2.0
     *
     * @see {@link B3dScene.setLodFactor}
     */
    get lod_factor(): number { return this._lod_factor; }


    /**
     * カスタム頂点情報
     *
     * @internal
     */
    get custom_attribute_info(): readonly B3dScene.CustomAttributeInfo[] { return this._custom_attribute_info; }


    /**
     * シーンオプション
     *
     * @internal
     */
    get options(): Readonly<B3dScene.Option> { return this._options; }


    /**
     * 大気ライティングモード
     *
     * 既定は {@link AtmosphereLightingMode.INHERIT}。
     *
     * @see {@link B3dScene.setAtmosphereLightingMode}
     */
    get atmosphere_lighting_mode(): AtmosphereLightingMode { return this._atm_mode; }


    /**
     * 表示詳細度のためのパラメータを設定
     *
     * このパラメータの値は、小さいと表示の詳細度が高くなり、大きいと低くなる。
     *
     * 注意: 現在は実験的なパラメータである。
     *
     * @param lod_factor  パラメータ値
     *
     * @see {@link B3dScene.lod_factor}
     */
    override setLodFactor( lod_factor: number ): void
    {
        this._lod_factor = lod_factor;
    }


    /**
     * 大気ライティングモードを設定
     *
     * - {@link AtmosphereLightingMode.INHERIT} (既定): viewer.atmosphere の全体デフォルトに追随。
     * - AUTO: エンジンが自動判定する。B3D は常に法線を持つので PHYSICAL に解決される。
     * - PHYSICAL / SIMPLE / OFF: この scene を強制的にそのモードにする。
     * マテリアルは実効モード別にキャッシュされ、次フレームから反映される。
     *
     * @param mode  ライティングモード
     */
    setAtmosphereLightingMode( mode: AtmosphereLightingMode ): void
    {
        this._atm_mode = mode;
    }


    /**
     * ライトグリッド受光 variant を先行コンパイル
     *
     * Scene に最初のライトが接続された時点で B3dCollection 経由で呼ばれ、描画
     * フレームでの初回コンパイルを避ける。
     *
     * @internal
     */
    precompilePunctualVariants(): void
    {
        this._getSceneMaterial( true );
    }


    /**
     * SCENE 用マテリアルを取得
     *
     * B3D は常に DEM 由来の法線を持つので has_normal = true で解決する (AUTO は PHYSICAL になる)。
     * shader_cache は owner 共有なので、モードと受光 variant の有無をキーに含めて分離キャッシュする。
     *
     * @param use_grid  ライトグリッド受光 variant か
     *
     * @internal
     */
    _getSceneMaterial( use_grid: boolean ): B3dMaterial
    {
        const cache = this._owner.shader_cache;
        const effective = AtmosphereLighting.resolveEffectiveMode( this._atm_mode, true, this._owner.viewer );
        const key = "_B3dMaterial:" + effective + ( use_grid ? "_pg" : "" );
        if ( cache[key] === undefined ) {
            cache[key] = new B3dMaterial( this._glenv, { ...this._owner.$debug, ridMaterial: false,
                                                         atmosphere_lighting_mode: effective,
                                                         use_punctual_grid: use_grid } );
        }
        return cache[key] as B3dMaterial;
    }


    /**
     * wasm モジュールがロードされたことを通知
     *
     * this._owner の wasm モジュールがロードされたときに呼び出される。
     *
     * @internal
     */
    override onLoadWasmModule(): void
    {
        if ( this._status === TreeState.FAILED ) {
            return;
        }

        const wa_module = this._owner.getWasmModule();
        cfa_assert( wa_module !== null );
        this._startInitialization( wa_module );
    }


    /**
     * 出典ダイアログに出す出典
     *
     * @internal
     */
    override getAttributions(): Attributions | undefined
    {
        return this._provider.getAttributions();
    }


    /**
     * @internal
     */
    override getDisplayedAttributions(): Attributions | undefined
    {
        // 初期化に失敗したシーンは何も描かない
        if ( !this._options.show_attributions || !this._visibility || this._status === TreeState.FAILED ||
             !this._owner.viewer.getVisibility( ViewerDefs.Category.B3D_SCENE ) ) {
            return undefined;
        }
        return this._provider.getAttributions();
    }


    /**
     * レスポンス待ちのタイル数を取得
     *
     * @internal
     */
    override getNumRequested(): number
    {
        return this._num_tile_requesteds;
    }


    /**
     * @internal
     */
    override isInitializing(): boolean
    {
        return this._status === TreeState.NOT_READY;
    }


    /**
     * リクエストの取り消しを試みる
     *
     * @internal
     */
    override cancel(): void
    {
        if ( this._status === TreeState.NOT_READY ) {
            // 準備中のリクエストを取り消す
            if ( this._b3d_req_id ) {
                this._b3d_req_id.abort( "cancel" );
                this._b3d_req_id = undefined;
            }
        }
        else if ( this._status === TreeState.READY ) {
            // ツリー上の REQUESTED をキャンセル
            cfa_assert( this._root_cube !== null );
            for ( let cube of this._root_cube.getCubesFlattened() ) {
                cube.cancelTileRequest();
            }
        }

        cfa_assert( this._num_tile_requesteds == 0 );

        this._status = TreeState.FAILED;
    }


    /**
     * 描画処理
     *
     * @internal
     */
    override draw( stage: RenderStage ): void
    {
        if ( this._status !== TreeState.READY ) {
            // 描画できる状態ではない
            return;
        }

        if ( !this._visibility || !this._owner.viewer.getVisibility( ViewerDefs.Category.B3D_SCENE ) ) {
            // 可視性が false のときは表示しない
            return;
        }

        const sub_stage = new B3dStage( this, stage );

        if ( this._traversal_pstage === stage && this._traversal_mesh_node_list !== null ) {
            // 同一レンダーステージ内の再描画パス (structure FBO パスと main パス等) では
            // カメラとタイル状態が変化しないため、トラバース結果を再利用する
            sub_stage.render( this._traversal_mesh_node_list );
        }
        else {
            sub_stage.render();
            this._traversal_pstage = stage;
            this._traversal_mesh_node_list = sub_stage._mesh_node_list;
        }
    }


    /**
     * CSM シャドウキャスタの収集
     *
     * メインカラーパスの視体積とは別の体積 (光の方向へ拡張した視体積) でタイルを走査し、
     * encodeShadowCasters() が積むメッシュの一覧を構築する。メインカラーパスと同じフレームの
     * シャドウマップ描画の前に Viewer が呼ぶ。読み込み要求もメインカラーパスと同じ仕組みで発行する。
     *
     * @param pstage         親レンダリングステージ
     * @param volume_planes  走査する体積の平面 (視点空間)
     *
     * @internal
     */
    collectShadowCasters( pstage: RenderStage, volume_planes: Vector4[] ): void
    {
        this._shadow_casters_from_traversal = true;
        if ( !this._isDisplayed() ) {
            this._shadow_mesh_node_list = null;
            return;
        }
        const sub_stage = new B3dStage( this, pstage, volume_planes );
        sub_stage.traverseOnly();
        this._shadow_mesh_node_list = sub_stage._mesh_node_list;
    }


    /**
     * シャドウキャスタの一覧をメインカラーパスの可視一覧に戻す
     *
     * @internal
     */
    resetShadowCasters(): void
    {
        this._shadow_casters_from_traversal = false;
    }


    /**
     * メインカラーパスで可視だったメッシュの、視点からの距離範囲を range に統合する
     *
     * シャドウカスケードの近距離・遠距離を決めるのに使う。前フレームの可視一覧 (cube の A0CS のバウンディングボックスを GOCS へ変換したもの)。
     *
     * @param eye    視点 (GOCS)
     * @param range  視点からの距離の [最小, 最大] (m)
     *
     * @internal
     */
    accumulateViewDistanceRange( eye: Vector3, range: Float64Array ): void
    {
        const nodes = this._view_mesh_node_list;
        const M = this._a0cs_to_gocs;
        if ( !this._isDisplayed() || !nodes || !M ) return;
        // 立方体の半分寸法 h は、回転後の各軸で h × (その行の絶対値の和)
        const sx = Math.abs( M[0] ) + Math.abs( M[4] ) + Math.abs( M[8] );
        const sy = Math.abs( M[1] ) + Math.abs( M[5] ) + Math.abs( M[9] );
        const sz = Math.abs( M[2] ) + Math.abs( M[6] ) + Math.abs( M[10] );
        for ( const mesh_node of nodes ) {
            const cube = mesh_node._cube;
            const h = cube.area_size * 0.5;
            const o = cube.area_origin;
            const ax = o[0] + h, ay = o[1] + h, az = o[2] + h;
            const cx = M[0] * ax + M[4] * ay + M[8]  * az + M[12];
            const cy = M[1] * ax + M[5] * ay + M[9]  * az + M[13];
            const cz = M[2] * ax + M[6] * ay + M[10] * az + M[14];
            LightShadow.accumulateBoxDistance( eye, cx, cy, cz, h * sx, h * sy, h * sz, range );
        }
    }


    /**
     * CSM 影キャスタ深度パス
     *
     * 影キャスタの一覧 (collectShadowCasters() の走査結果。収集していなければ draw() 時に退避した
     * 今フレームの可視メッシュ) を depth-only で開いているカスケードの影のパスへ積む ({@link RenderStage.shadow_pass})。
     * これにより B3D 建物が 3D Tiles / 地表 / glTF モデルに影を落とす。光源の行列は {@link RenderStage.shadow_light_view_proj} を読む。
     *
     * メッシュノードの領域立方体 (メインパスの視錐台カリングと同じ A0CS AABB) が
     * 対象カスケードの光空間錐台 (光源側に開放) の外にあるノードは、
     * シャドウマップに寄与しないため描画をスキップする
     * (ShadowCasterCulling.aabbAffectsCascade)。
     *
     * @param stage     影のパスを開いているレンダリングステージ
     * @param counters  カリング件数の集計先
     *
     * @returns 積んだメッシュ数
     *
     * @internal
     */
    encodeShadowCasters( stage: RenderStage, counters?: { culled: number } ): number
    {
        if ( !this._isDisplayed() ) {
            return 0;
        }
        const nodes = this._shadow_mesh_node_list;
        if ( !nodes || nodes.length === 0 || !this._a0cs_to_gocs ) {
            return 0;
        }

        const mat = this._getShadowDepthMaterial();

        if ( !this._shadow_lclip_scratch || !this._shadow_clip_scratch ) {
            this._shadow_lclip_scratch = GeoMath.createMatrix();
            this._shadow_clip_scratch  = GeoMath.createMatrix();
        }

        // a0cs → light clip = light_view_proj * a0cs_to_gocs (どちらも affine)
        const a0cs_to_lclip = GeoMath.mul_AA( stage.shadow_light_view_proj as Matrix, this._a0cs_to_gocs, this._shadow_lclip_scratch );
        const obj_to_clip   = this._shadow_clip_scratch;

        let drawn = 0;
        for ( const mesh_node of nodes ) {
            const mesh = mesh_node.getTileMesh();

            // カスケード錐台カリング: メッシュは所有 cube の領域にクリップされているので、
            // cube の A0CS AABB (メインパスの _isInvisible と同じ箱) で判定できる。
            const cube = mesh_node._cube;
            const h = cube.area_size * 0.5;
            const o = cube.area_origin;
            if ( !ShadowCasterCulling.aabbAffectsCascade( a0cs_to_lclip,
                                                          o[0] + h, o[1] + h, o[2] + h,
                                                          h, h, h ) ) {
                if ( counters ) ++counters.culled;
                continue;
            }

            if ( stage.shadow_pass.encodeMesh( mat, mesh, LightShadow.CASTER_STATE, () => {
                mat.setShadowCasterParameters( GeoMath.mul_AA( a0cs_to_lclip, mesh_node.getTransform(), obj_to_clip ) );
            } ) ) ++drawn;
        }
        return drawn;
    }


    /**
     * CSM 影キャスタ集合のハッシュへの畳み込み
     *
     * encodeShadowCasters() の描画内容を決める状態を hasher に畳み込む。
     * MeshNode は B3dCube にキャッシュされた永続オブジェクトのため、
     * タイルのロード/解放/LOD 切替で識別子が変わり、ハッシュ値が変化する。
     *
     * @internal
     */
    hashShadowCasters( hasher: ShadowDirtyState.CasterHasher ): void
    {
        if ( !this._isDisplayed() || !this._a0cs_to_gocs ) {
            hasher.addNumber( 0 );
            return;
        }
        const nodes = this._shadow_mesh_node_list;
        hasher.addNumber( nodes ? nodes.length : 0 );
        if ( nodes ) {
            for ( const mesh_node of nodes ) {
                hasher.addObject( mesh_node );
            }
        }
    }


    /** draw() と同じ表示の条件。影の走査・深度・範囲・ハッシュもこれで判定する */
    private _isDisplayed(): boolean
    {
        return this._status === TreeState.READY && this._visibility
            && this._owner.viewer.getVisibility( ViewerDefs.Category.B3D_SCENE );
    }


    /**
     * 影キャスタ深度パス用 depth-only B3dMaterial (遅延生成・キャッシュ)
     */
    private _getShadowDepthMaterial(): B3dMaterial
    {
        const cache = this._owner.shader_cache;
        if ( cache._B3dShadowDepthMaterial === undefined ) {
            cache._B3dShadowDepthMaterial = new B3dMaterial( this._owner.viewer.glenv, { ...this._owner.$debug, ridMaterial: false, depth_only: true } );
        }
        return cache._B3dShadowDepthMaterial as B3dMaterial;
    }


    /**
     * フレーム終了処理
     *
     * @internal
     */
    override endFrame(): void
    {
        // トラバース結果の再利用はフレームを跨がない
        // (この後の削減処理でメッシュが破棄され得るため参照も残さない)
        this._traversal_pstage = null;
        this._traversal_mesh_node_list = null;

        if ( this._num_touch_cubes == 0 ) {
            // 描画時にトラバースされなかった、理由は以下のどれか
            //
            // - B3dScene の状態が TreeState.READY でない
            // - B3dScene の可視性が無効
            // - Viewer の B3D_SCENE の可視性が無効
            return;
        }

        cfa_assert( this._num_tree_cubes >= this._num_touch_cubes );
        cfa_assert( this._num_tree_meshes >= this._num_touch_meshes );

        this._reduceCubesIfNecessary();
        this._reduceMeshesIfNecessary();

        // 次のフレームのカウンターを準備
        this._num_touch_cubes  = 0;
        this._num_touch_meshes = 0;
        this._num_cube_createds = 0;
        this._request_queue = [];
        ++this._frame_counter;
    }


    /**
     * B3D シーンとレイとの交点を探す
     *
     * 線分 (ray.position を始点とし、そこから ray.direction 方向に limit 距離
     * 未満にある点) と this 全体の三角形との交点の中で、始点から最も近い交点の情
     * 報を返す。ただし線分と交差する三角形が見つからないときは null を返す。
     *
     * 戻り値のオブジェクトと、そこから参照できるオブジェクトは変更しても問
     * 題ない。
     *
     * @param ray  半直線を表すレイ (GOCS)
     * @param limit  制限距離 (ray.direction の長さを単位)
     *
     * @return 交点の情報
     *
     * @internal
     */
    override getRayIntersection( ray: Ray, limit: number ): B3dScene.RayIntersection | null
    {
        if ( this._status !== TreeState.READY ) {
            // 準備ができていないときは見つけられない
            return null;
        }

        if ( !this._visibility ) {
            // 可視性が false のときは交差しない仕様
            return null;
        }

        const ray_a0cs = Ray.transform_A( this._gocs_to_a0cs, ray, new Ray() );

        cfa_assert( this._root_cube !== null );
        if ( this._root_cube.isAreaCross( ray_a0cs, limit ) ) {
            return this._root_cube.getRayIntersectionOnTree( ray_a0cs, limit );
        }
        else {
            // 最上位タイルの空間全体と交差しない
            return null;
        }
    }


    /**
     * 初期化を開始
     */
    private async _startInitialization( wa_module: WebAssembly.Module ): Promise<void>
    {
        // cancel() はこの abort で知らせる。取得の完了後に取り消されても、READY にせずログにも出さない
        const abortController = new AbortController();
        const signal = abortController.signal;
        this._b3d_req_id = abortController;

        // provider の取得の失敗だけを fetch_error にする。取得の後の失敗 (メタデータの解析・wasm の生成・タイルの解読) は parse_error
        let fetch_failed = false;
        const fetching = <T>( promise: Promise<T> ): Promise<T> => promise.catch( ( e: unknown ) => {
            fetch_failed = true;
            throw e;
        } );
        try {
            const meta_data = await fetching( this._provider.init( { signal } ) );
            if ( signal.aborted ) return;
            this._setupMetadata( meta_data );

            this._tile_format = meta_data.tile_format;

            const [tile_data,
                   em_module] = await Promise.all( [fetching( this._provider.requestTile( 0, 0, 0, 0, { signal } ) ),
                                                    WasmTool.createEmObjectByModule( wa_module,
                                                                                     b3dtile_factory )] );
            if ( signal.aborted ) return;

            this._native = new B3dNative( em_module );

            // 基底 Cube のタイルを設定
            const b3d_binary = await B3dBinary.create( this._glenv, this._native, tile_data, this._tile_format );
            if ( signal.aborted ) {
                b3d_binary.dispose();
                return;
            }
            this._root_cube = new B3dCube( null, -1 );
            this._root_cube.$$setupRootNode( this, b3d_binary );

            this._status = TreeState.READY;
        }
        catch ( e ) {
            if ( signal.aborted ) return;
            this._status = TreeState.FAILED;
            this.log( new MaprayError( MaprayError.codeOf( e, fetch_failed && !( e instanceof SyntaxError ) ? LogCode.FETCH_ERROR : LogCode.PARSE_ERROR ),
                "B3D scene cannot be initialized: " + MaprayError.messageOf( e ),
                { feature: "b3d scene", level: LogLevel.ERROR } ) );
        }
        finally {
            if ( this._b3d_req_id === abortController ) {
                this._b3d_req_id = undefined;
            }
        }
    }


    /**
     * メタデータの設定
     *
     * @param metadata  "tile-index.json" の内容
     */
    private _setupMetadata( metadata: B3dMetadata ): void
    {
        let tile_format = 1;

        if ( (metadata.format === undefined) || (metadata.format > 3) ) {
            // 認識できないメタデータ形式
            throw Error( "unrecognized b3dtile metadata format" );
        }

        // タイルデータの形式
        if ( metadata.tile_format !== undefined ) {
            tile_format = metadata.tile_format;
        }

        if ( tile_format <= 1 ) {
            throw Error( "tile_format " + tile_format + " is no longer supported" );
        }
        else if ( tile_format > 3 ) {
            throw Error( "tile_format " + tile_format + " is unrecognized" );
        }

        // メタデータを取得
        this._rho          = metadata.rho;
        this._a0cs_to_gocs = GeoMath.createMatrix( metadata.transform );
        this._gocs_to_a0cs = GeoMath.inverse_A( this._a0cs_to_gocs, GeoMath.createMatrix() );

        if ( tile_format === 3 && metadata.custom_attributes ) {
            for ( const attribute of metadata.custom_attributes ) {
                this._custom_attribute_info.push( attribute );
            }
        }
    }


    /**
     * 必要なら B3dCube インスタンスを削減
     */
    private _reduceCubesIfNecessary(): void
    {
        const max_touch_cubes = this._hist_stats.getMaxValue( this._num_touch_cubes );
        if ( this._num_tree_cubes <= B3dScene.CUBE_REDUCE_THRESH * max_touch_cubes ) {
            // 最近使用した cube 数に対してツリー上の cube 数はそれほど
            // 多くないので、まだ削減しない
            return;
        }

        // B3dCube を集めて、優先度で整列
        cfa_assert( this._root_cube !== null );
        const tree_cubes = this._root_cube.getCubesFlattened();
        cfa_assert( tree_cubes.length == this._num_tree_cubes );

        tree_cubes.sort( (a, b) => a.compareForReduce( b ) );

        // 優先度の低い B3dCube を削除
        const num_tree_cubes = Math.floor( B3dScene.CUBE_REDUCE_FACTOR * max_touch_cubes );

        for ( let cube of tree_cubes.slice( num_tree_cubes ) ) {
            cube.dispose();
        }
        cfa_assert( this._num_tree_cubes == num_tree_cubes );
    }


    /**
     * 必要なら MeshNode インスタンスを削減
     */
    private _reduceMeshesIfNecessary(): void
    {
        if ( this._num_tree_meshes <= B3dScene.MESH_REDUCE_LOWER ) {
            // ツリー上のメッシュの絶対数がそれほど多くないので、
            // まだ削減しない
            return;
        }

        const num_touch_meshes = this._num_touch_meshes;
        if ( this._num_tree_meshes <= B3dScene.MESH_REDUCE_THRESH * num_touch_meshes ) {
            // 現行フレームで使用したメッシュ数に対してツリー上のメッシュは
            // それほど多くないので、まだ削減しない
            return;
        }

        // MeshNode を集めて、優先度で整列
        cfa_assert( this._root_cube !== null );
        const tree_meshes = this._root_cube.getMeshesFlattened();
        cfa_assert( tree_meshes.length == this._num_tree_meshes );
        tree_meshes.sort( (a, b) => a.compareForReduce( b ) );

        // 優先度の低い MeshNode を削除
        const num_tree_meshes = Math.floor( B3dScene.MESH_REDUCE_FACTOR * num_touch_meshes );

        for ( let mesh_node of tree_meshes.slice( num_tree_meshes ) ) {
            mesh_node.dispose();
        }
        cfa_assert( this._num_tree_meshes == num_tree_meshes );
    }

}


namespace B3dScene {



/**
 * {@link B3dScene.getRayIntersection} が返す交点の情報
 *
 * @internal
 */
export interface RayIntersection {

    /** 始点から交点までの距離 (ray.direction の長さを単位) */
    distance: number;

    /** feature ID (各要素は 0 から 2^32 - 1 の整数値) */
    feature_id: [number, number];
}


/**
 * {@link B3dCollection.createScene} のオプション
 */
export interface Option {

    /**
     * カスタム頂点属性を読み込むか
     *
     * @defaultValue false
     *
     * @internal
     */
    load_custom_attribute?: boolean;

    /**
     * feature ID 頂点属性を読み込むか
     *
     * GPU の feature pick を使うときだけ true にする。頂点あたり 4 バイトと palette が増える。
     *
     * @defaultValue false
     */
    load_feature_id_attribute?: boolean;

    /**
     * 大気ライティングモードの初期値
     *
     * @defaultValue {@link AtmosphereLightingMode.INHERIT}
     *
     * @internal
     */
    atmosphere_lighting_mode?: AtmosphereLightingMode;

    /**
     * プロバイダの出典を出典欄に出すか
     *
     * true のとき、シーンを表示している間、プロバイダの出典を
     * {@link mapray.Viewer.attribution_controller} の出典欄に出し、非表示か削除で取り下げる。
     * ロゴは {@link mapray.Attribution.Json.logo_display} を持つ出典のものだけ画面に出す。
     * 出典ダイアログには、この値に関係なく出典を出す。
     *
     * @defaultValue false
     */
    show_attributions?: boolean;
}


/**
 * カスタム頂点属性の宣言 (tile_format 3 のメタデータの custom_attributes の要素)
 *
 * @internal
 */
export interface CustomAttributeInfo {

    /** 頂点属性名 */
    name: string;

    /** 0-3 = float 1〜4 成分、4-7 = int 1〜4 成分、8-11 = uint 1〜4 成分 */
    type: number;

    /** 頂点あたりのバイト数 */
    stride: number;
}



} // namespace B3dScene



/**
 * "tile-index.json" の内容
 *
 * B3dProvider.Info に無い custom_attributes は tile_format 3 だけが持つ。
 */
interface B3dMetadata extends B3dProvider.Info {
    custom_attributes?: B3dScene.CustomAttributeInfo[];
}


/**
 * リクエストの優先度
 */
interface RequestPriority {
    diff: number;
    level: number;
}


/**
 * リクエストキューの要素
 */
interface RequestQueueItem {
    node: B3dCube;
    priority: RequestPriority;
}


/**
 * 立方体の領域
 */
interface CubeArea {

    /** 立方体の原点 (A0CS) */
    area_origin: Vector3;

    /** 立方体の寸法 (A0CS) */
    area_size: number;
}


/**
 * 幾何を持たない MeshNode の目印
 */
interface EmptyTileMesh {
    readonly id: "EMPTY_TILE_MESH";
}


/**
 * B3dScene のレンダリングサブステージ
 *
 * ※ B3dMaterial と B3dCubeMaterial が _ 付きのフィールドを直接読む。
 *
 * @internal
 */
export class B3dStage {

    private _provider: B3dProvider;
    private _client: B3dScene;
    _pstage: RenderStage;
    private _glenv: GLEnv;
    private _native: B3dNative | null;
    private _debug: B3dCollection.Debug;
    private _shader_cache: B3dCollection.ShaderCache;
    private _render_target: RenderStage.RenderTarget;
    // ライトグリッド (SceneRenderStage の main パスのみ。Pick / Mirror / structure FBO パスは null)
    _punctual_grid: RenderStage["punctual_grid"];
    _ldr_output: boolean;
    _a0cs_to_view: Matrix;
    _a0cs_to_clip: Matrix;
    private _volume_planes: Vector4[];
    private _depth_plane: Vector4;
    // 視点の位置 (A0CS)。シャドウの体積で走査するときだけ保持し、メインカラーパスの視体積外の cube の LOD を視点からの距離で決める
    private _eye_a0cs: Vector3 | null;
    // メインカラーパスの視体積の平面 (A0CS)。シャドウの体積で走査するときだけ保持する
    private _main_planes: Vector4[];
    private _min_lod_depth: number;
    private _lod_offset: number;
    _a0cs_to_gocs: Matrix;
    _viewer: Viewer;
    _view_to_gocs: Matrix;
    _gocs_to_view: Matrix;
    // CSM 影キャスタが今フレームの可視メッシュを再利用するための参照
    private _tree: B3dScene;
    private _atm_mode: AtmosphereLightingMode;
    private _root_cube: B3dCube;
    // B3dScene がトラバース結果を同一ステージの次のパスで再利用するために読む
    _mesh_node_list: MeshNode[];
    _clip_flag!: boolean;


    /**
     * @param tree    クライアント B3dScene
     * @param pstage  親レンダリングステージ
     * @param volume_planes  走査に使う視体積の平面 (視点空間)。
     *     省略時は pstage の視体積。指定時 (影キャスタの収集) は、pstage の視体積の外の cube の LOD を視点からの距離で決める
     */
    constructor( tree: B3dScene, pstage: RenderStage, volume_planes?: Vector4[] )
    {
        this._provider = tree._provider;
        this._client   = tree;      // 所有 B3dScene (pick 登録エントリの b3d_scene)
        this._pstage   = pstage;    // 親ステージ (pick で registerPickTile を呼ぶ)
        this._glenv    = pstage.glenv;
        this._native   = tree._native;
        this._debug    = tree._owner.$debug;
        this._shader_cache = tree._owner.shader_cache;
        this._render_target = pstage.getRenderTarget();
        this._punctual_grid = pstage.punctual_grid;

        // 親ステージの LDR 直描画フラグ。viewer から解決すると
        // (AtmosphereLighting.isLDROutput) ステージの override を素通りし、
        // 中間 FBO へ描くときに b3d だけ sRGB でエンコードされる。
        this._ldr_output = pstage.ldr_output;

        // 変換行列
        this._a0cs_to_view = GeoMath.mul_AA( pstage.gocs_to_view, tree._a0cs_to_gocs, GeoMath.createMatrix() );
        this._a0cs_to_clip = GeoMath.mul_PzA( pstage._view_to_clip, this._a0cs_to_view, GeoMath.createMatrix() );

        // 視体積の平面ベクトル配列 (A0CS)
        const toA0cs = ( view_planes: Vector4[] ) => view_planes.map( view_plane => GeoMath.transformPlane_A( this._a0cs_to_view, view_plane, GeoMath.createVector4() ) );
        this._volume_planes = toA0cs( volume_planes ?? pstage.getVolumePlanes() );
        this._main_planes = volume_planes ? toA0cs( pstage.getVolumePlanes() ) : [];

        // 深度距離を計算するための平面
        this._depth_plane = GeoMath.transformPlane_A( this._a0cs_to_view, [0, 0, -1, 0], GeoMath.createVector4() );
        GeoMath.normalizePlane( this._depth_plane, this._depth_plane );

        // 視体積が光の方向へ拡張されたもののときは cube が視点の後方にもあり得て
        // 深度距離が負になるため、メインカラーパスの視体積外の cube の LOD は視点からの距離で決める
        this._eye_a0cs = null;
        this._min_lod_depth = 0;
        if ( volume_planes ) {
            const view_to_a0cs = GeoMath.inverse_A( this._a0cs_to_view, GeoMath.createMatrix() );
            this._eye_a0cs = [view_to_a0cs[12], view_to_a0cs[13], view_to_a0cs[14]];
            const m = this._a0cs_to_view;
            this._min_lod_depth = pstage.camera.near / Math.hypot( m[0], m[1], m[2] );
        }

        // レベル計算のための基準 LOD
        //
        // level = -log2(lod_factor * pixel_step * depth) - rho
        //       = lod_offset - log2(depth)
        //
        const lod_factor = Math.max( tree.lod_factor, B3dScene.MIN_LOD_FACTOR );
        this._lod_offset = -Math.log2( lod_factor * pstage.pixel_step ) - tree._rho;

        // Aerial Perspective LUT 用の情報
        this._a0cs_to_gocs = tree._a0cs_to_gocs;
        this._viewer = tree._owner.viewer;
        this._view_to_gocs = pstage.view_to_gocs;
        this._gocs_to_view = pstage.gocs_to_view;

        // この scene の大気ライティングモード (実効モードの解決に使う)
        this._atm_mode = tree._atm_mode;

        // トラバース用の情報
        cfa_assert( tree._root_cube !== null );
        this._root_cube  = tree._root_cube;
        this._mesh_node_list = [];

        this._tree = tree;
    }


    /**
     * レンダリング処理
     *
     * @param reuse_mesh_node_list  同一フレーム・同一カメラの先行パスで得られた
     *     トラバース結果。指定するとトラバースを省略してこれを描画する。
     */
    render( reuse_mesh_node_list?: MeshNode[] ): void
    {
        if ( reuse_mesh_node_list ) {
            this._mesh_node_list = reuse_mesh_node_list;
        }
        else {
            this._traverse();
        }

        // CSM 影キャスタ用に今フレームの可視メッシュリストを B3dScene 側へ退避
        // (SCENE パスのみ。caster は Viewer が次フレームの主パスの前に B3dScene.encodeShadowCasters で再利用)。
        if ( this._render_target === RenderStage.RenderTarget.SCENE ) {
            this._tree._view_mesh_node_list = this._mesh_node_list;
            if ( !this._tree._shadow_casters_from_traversal ) {
                this._tree._shadow_mesh_node_list = this._mesh_node_list;
            }
        }

        this._draw_meshes();
    }


    /**
     * 描画せずにトラバースだけする (影キャスタの収集)
     *
     * this._mesh_node_list に MeshNode インスタンスを追加する。
     */
    traverseOnly(): void
    {
        this._traverse();
    }


    /**
     * 全体ををトラバース
     *
     * this._mesh_node_list に MeshNode インスタンスを追加する。
     */
    private _traverse(): void
    {
        const scene = this._root_cube._owner;

        this._mesh_node_list = [];
        this._traverse_recur( this._root_cube );

        // traverse中に追加されたリクエストを実行する
        for ( const request of scene._request_queue ) {
            if ( scene._num_tile_requesteds > B3dScene.MAX_TILE_REQUESTEDS ) {
                break;
            }
            const node = request.node;
            if ( node._b3d_state === B3dState.NONE ) {
                node._requestTile();
            }
        }

        // console.log( "B3dCube.created: " + scene._num_cube_createds + "  Tile.Requested: " + scene._num_tile_requesteds );
    }


    /**
     * cube とその子孫をトラバース
     */
    private _traverse_recur( cube: B3dCube ): void
    {
        // cube を使ったことにする
        cube.touch();

        if ( this._isInvisible( cube ) ) {
            // 視体積に入らないので無視
            return;
        }

        const target_level = this._get_tile_target_level( cube );

        if ( target_level < 0 ) {
            const tile_data = cube.getTileData();

            for ( let which = 0; which < 8; ++which ) {
                if ( (tile_data !== null) && tile_data.isVoidArea( which ) ) {
                    // 何もない子領域なので描画をスキップ
                    continue;
                }

                this._traverse_recur( cube.newChild( which ) );
            }
        }
        else {
            // cube に対応するメッシュ情報を取得
            const mesh_node = cube.getMeshNode( target_level );

            // メッシュ情報をリストに追加
            if ( mesh_node.hasGeometry() ) {
                this._mesh_node_list.push( mesh_node );
            }
        }
    }


    /**
     * cube の領域の可視性を検査
     *
     * cube の領域が画面上に現れるか不明のときは false, そうでないときは
     * true を返す。
     */
    private _isInvisible( cube: B3dCube ): boolean
    {
        return this._isOutside( cube, this._volume_planes );
    }


    /**
     * cube の角がすべて planes のどれか 1 つの裏側にあるとき true を返す
     */
    private _isOutside( cube: B3dCube, planes: Vector4[] ): boolean
    {
        const s = cube.area_size;
        const c = cube.area_origin;

        for ( let plane of planes ) {
            let is_invisible = true;

            for ( let i = 0; i < 8; ++i ) {
                // ある角の座標 (A0CS)
                const p0 = c[0] + s * (i        & 1);
                const p1 = c[1] + s * ((i >> 1) & 1);
                const p2 = c[2] + s * ((i >> 2) & 1);

                // 平面からの符号付き距離
                const dist = p0*plane[0] + p1*plane[1] + p2*plane[2] + plane[3];

                // 位置の判定
                if ( dist >= 0 ) {
                    // plane に対して表側に点があるので不可視でないかも知れない
                    is_invisible = false;
                    break;
                }
            }

            if ( is_invisible ) {
                // 角がすべて plane の裏側にあるので不可視が確定
                return true;
            }
        }

        // 不明
        return false;
    }


    /**
     * 現在の視点で cube に適したタイルのレベルを取得
     *
     * cube に適したタイルの整数レベル (>= 0) を返す。
     * ただし分割が必要なときは負数を返す。
     *
     * 常に (戻り値) <= cube.level が成り立つ。
     */
    private _get_tile_target_level( cube: B3dCube ): number
    {
        const h = cube.area_size / 2;  // 半分の寸法
        const c = cube.area_origin;

        // cube の中心位置 (A0CS)
        const p0 = c[0] + h;
        const p1 = c[1] + h;
        const p2 = c[2] + h;

        // 視点から cube の中心までの深度距離 (A0CS)。メインカラーパスが描画する cube はメインカラーパスと同じ深度距離で決め、
        // 影を落とす面と受ける面が同じレベルのメッシュになるようにする
        const e = ( this._eye_a0cs && this._isOutside( cube, this._main_planes ) ) ? this._eye_a0cs : null;
        let depth: number;
        if ( e ) {
            depth = Math.sqrt( (p0 - e[0])**2 + (p1 - e[1])**2 + (p2 - e[2])**2 );
        }
        else {
            const plane = this._depth_plane;
            depth = p0*plane[0] + p1*plane[1] + p2*plane[2] + plane[3];
        }

        // cube を内包する球の半径 (A0CS)
        const radius = h * B3dScene.RADIUS_FACTOR;

        // 視点から cube までの最小深度距離 (A0CS)
        // 押し広げた影の体積には視点自身も入る。近面より細かく分割すると、
        // 視点を含む cube の距離が 0 のままになり、再帰が止まらない。
        const min_depth = e
            ? Math.max( depth - radius, this._min_lod_depth )
            : depth - radius;

        if ( min_depth <= 0 ) {
            // 視点と同じか後方に cube の点が存在する可能性がある
            // LOD が計算できないので分割
            return -1;
        }

        // cube 内のタイルのレベルの最小値と最大値 (連続値)
        const min_level = this._lod_offset - GeoMath.maprayLog2( Math.max( depth + radius, min_depth ) );
        const max_level = this._lod_offset - GeoMath.maprayLog2( min_depth );

        if ( max_level - min_level >= B3dScene.LEVEL_INTERVAL ) {
            // cube 内のレベルの差が大きすぎるので cube を分割
            return -1;
        }

        // cube に対するタイルの代表レベル (整数値 >= 0)
        const tile_level = Math.max( Math.round( (min_level + max_level) / 2 ), 0 );

        // タイルの寸法のほうが小さいとき、cube を分割
        return (tile_level <= cube.level) ? tile_level : -1;
    }


    /**
     * すべてのメッシュを描画
     *
     * this._mesh_node_list のメッシュを描画する。
     */
    private _draw_meshes(): void
    {
        const material = this._getMaterial( this._render_target );

        const gpu_feature = this._render_target === RenderStage.RenderTarget.RID
            && this._pstage && typeof this._pstage.registerPickTile === "function";

        this._encodeMeshNodes( material, gpu_feature );

        if ( this._debug.render_mode == 1 && this._render_target == RenderStage.RenderTarget.SCENE ) {
            // 立方体空間の表示
            const cube_mtl = this._getCubeMaterial();
            const area_color: Vector3 = [1, 0, 0];
            for ( const mesh_node of this._mesh_node_list ) {
                this._pstage.entity_pass.encodeMesh( cube_mtl, mesh_node.getAreaMesh( this._glenv ), B3D_STATE, () => {
                    cube_mtl.setParameters( this, mesh_node.getTransform(), area_color );
                } );
            }
        }
    }


    /**
     * メッシュノード列をエンコーダへ積む
     *
     * @param gpu_feature  GPU から feature を解決する RID パスか
     */
    private _encodeMeshNodes( material: B3dMaterial, gpu_feature: boolean ): void
    {
        for ( const mesh_node of this._mesh_node_list ) {
            const mesh = mesh_node.getTileMesh();

            // 頂点の配置はディスクリプタを取得する前に決める
            material.setMeshContents( mesh );

            this._pstage.entity_pass.encodeMesh( material, mesh, B3D_STATE, () => {
                this._clip_flag = mesh_node.isClipped();
                material.setParameters( this, mesh_node.getTransform(), mesh_node.getTileTexture() );

                if ( gpu_feature ) {
                    // パレットがあれば tile を登録し rid を採番、なければ予約 rid (RESERVED_RID.B3D_SCENE) 固定
                    // (feature 属性なし → CPU レイへフォールバック)。
                    const palette = mesh.b3d_feature_palette ?? null;
                    const rid = palette
                        ? this._pstage.registerPickTile( this._client, undefined, true, palette )
                        : RESERVED_RID.B3D_SCENE;
                    material.setRenderId( rid );
                }
            } );
        }
    }


    /**
     * マテリアルを取得
     */
    private _getMaterial( render_target: RenderStage.RenderTarget ): B3dMaterial
    {
        let cache = this._shader_cache;
        if ( render_target === RenderStage.RenderTarget.SCENE ) {
            // ライトグリッドの有効なフレームだけ受光 variant で描く
            return this._tree._getSceneMaterial( this._punctual_grid?.enabled === true );
        }
        else if ( render_target === RenderStage.RenderTarget.RID ) {
            // RID は rid.frag で大気ライティング無関係なのでモード別に分けない。
            if ( cache._B3dPickMaterial === undefined ) {
                cache._B3dPickMaterial = new B3dMaterial( this._glenv, { ...this._debug, ridMaterial: true } );
            }
            return cache._B3dPickMaterial as B3dMaterial;
        }
        else {
            throw new Error("unknown render target: " + render_target);
        }
    }


    /**
     * マテリアルを取得
     */
    private _getCubeMaterial(): B3dCubeMaterial
    {
        let cache = this._shader_cache;

        if ( cache._B3dCubeMaterial === undefined ) {
            cache._B3dCubeMaterial = new B3dCubeMaterial( this._glenv );
        }

        return cache._B3dCubeMaterial as B3dCubeMaterial;
    }

}


/**
 * B3dScene の立方体ノード
 */
class B3dCube {

    // 最上位ノードは $$setupRootNode() で設定
    _owner!: B3dScene;

    private _parent: B3dCube | null;

    // 配列は必要になってから生成
    private _children: (B3dCube | null)[] | null;

    _b3d_state: B3dState;

    // B3dBinary または cancel ID または null
    _b3d_data: B3dBinary | AbortController | null;

    _mesh_nodes: Map<number, MeshNode> | null;

    // ある子孫ノードが B3dBinary インスタンスを持っているか？
    private _has_tile_in_descendants: boolean;

    private _aframe: number;

    /**
     * 領域の原点 (A0CS)
     *
     * ※ 誤差なしの厳密値を想定している。
     */
    readonly area_origin: Vector3;

    /**
     * 領域の寸法 (A0CS)
     *
     * ※ 誤差なしの厳密値を想定している。
     */
    readonly area_size: number;

    /**
     * レベル
     *
     * 最上位を 0 とする整数レベルを表す。
     *
     * 実際には -log2( this.area_size ) と同じだが、
     * 利便性のためにプロパティとしている。
     */
    readonly level: number;


    /**
     * @param parent  親ノード (最上位の場合は null)
     * @param which   子インデックス (最上位の場合は無視)
     */
    constructor( parent: B3dCube | null, which: number )
    {
        this._parent     = parent;
        this._children   = null;
        this._b3d_state  = B3dState.NONE;
        this._b3d_data   = null;
        this._mesh_nodes = null;
        this._has_tile_in_descendants = false;
        this._aframe     = -1;

        if ( parent === null ) {
            /* 最上位の領域 */

            // this._owner は $$setupRootNode() で設定

            this.area_size   = 1;
            this.area_origin = [0, 0, 0];
            this.level       = 0;

            // this._owner._num_tree_cubes は $$setupRootNode() でカウント
        }
        else {
            this._owner = parent._owner;

            this.area_size   = parent.area_size / 2;
            this.area_origin = new Array( 3 ) as Vector3;

            for ( let i = 0; i < 3; ++i ) {
                // which == u + 2*v + 4*w
                const d = (which >> i) & 1;
                this.area_origin[i] = parent.area_origin[i] + d * this.area_size;
            }

            this.level = parent.level + 1;

            ++this._owner._num_tree_cubes;
        }
    }


    /**
     * 子ノードを生成または取得
     *
     * @param which  子インデックス (u + 2*v + 4*w)
     */
    newChild( which: number ): B3dCube
    {
        if ( this._children === null ) {
            this._children = new Array( 8 );
            this._children.fill( null );
        }

        let child = this._children[which];

        if ( child === null ) {
            // 子供がいなければ新規に生成
            child = new B3dCube( this, which );
            this._owner._num_cube_createds++;
            this._children[which] = child;
        }

        return child;
    }


    /**
     * タイルデータを取得
     *
     * @return B3dBinary インスタンス、存在しなければ null
     */
    getTileData(): B3dBinary | null
    {
        return (this._b3d_state === B3dState.LOADED) ? this._b3d_data as B3dBinary : null;
    }


    /**
     * メッシュ情報を取得
     *
     * @pre tile_level <= this.level
     *
     * @param tile_level  希望のタイルのレベル
     *
     * @return メッシュ情報
     */
    getMeshNode( tile_level: number ): MeshNode
    {
        cfa_assert( tile_level <= this.level );

        // このノードのタイルを使えるのが理想
        const target_node = this._find_target_node( tile_level );

        // いくつかの直近ノードを検索 (tile_level のノードとその祖先の中から)
        let loaded_node: B3dCube | null = null;  // B3dState.LOADED
        let failed_node: B3dCube | null = null;  // B3dState.FAILED ノード (B3dState.LOADED までで)

        for ( let node: B3dCube | null = target_node; node !== null; node = node._parent ) {
            if ( node._b3d_state === B3dState.LOADED ) {
                loaded_node = node;
                break;
            }
            else if ( node._b3d_state === B3dState.FAILED ) {
                if ( failed_node === null ) {
                    failed_node = node;
                }
            }
        }

        // loaded_node に実際に使えるタイルがある
        cfa_assert( loaded_node !== null );

        // すでにキャッシュにメッシュ情報が存在すれば取得
        if ( this._mesh_nodes === null ) {
            this._mesh_nodes = new Map();  // Map<int, MeshNode>
        }
        let mesh_node = this._mesh_nodes.get( loaded_node.level );

        // キャッシュに存在しなければ、メッシュ情報を生成して登録
        if ( mesh_node === undefined ) {
            mesh_node = new MeshNode( this, loaded_node );
            this._mesh_nodes.set( loaded_node.level, mesh_node );
        }

        // タイルのリクエストを試みる
        target_node._tryRequestTile( loaded_node, failed_node, tile_level );

        // メッシュを使ったことにする
        mesh_node.touch();

        return mesh_node;
    }


    /**
     * getMeshNode() のサブルーチン
     */
    private _find_target_node( target_level: number ): B3dCube
    {
        let node: B3dCube = this;

        // tile_level のノードを検索
        for ( let i = 0; i < this.level - target_level; ++i ) {
            const parent = node._parent;
            cfa_assert( parent !== null );
            node = parent;
        }
        cfa_assert( node.level == target_level );

        return node;
    }


    /**
     * タイルのリクエストを試みる
     *
     * それぞれのパラメータの意味は getMeshNode() の実装を参照のこと。
     *
     * loaded_node, failed_node は this または this の祖先で、次の条件が成り立つ。
     *
     *  - loaded_node.level <= this.level
     *  - failed_node == null || loaded_node.level < failed_node.level
     *
     * @param loaded_node  現状で this に最も近い (タイルを持つ) ノード
     */
    private _tryRequestTile( loaded_node: B3dCube,
                             failed_node: B3dCube | null,
                             tile_level: number ): void
    {
        if ( this === loaded_node ) {
            // this 自身が loaded_node なのでリクエストは不要
            return;
        }

        cfa_assert( loaded_node.level < this.level );

        if ( (loaded_node._b3d_data as B3dBinary).isLeaf() ) {
            // 子孫タイルは存在しないのでリクエストは不要
            return;
        }

        // 世代順のノード配列 (loaded_node, this]
        const node_routes = this._create_node_routes( loaded_node );
        cfa_assert( node_routes.length >= 1 );

        // loaded_node._b3d_data の既知の子孫タイルで、最も高いレベルのタイルと
        // 一致するノードを (loaded_node, this] から検索
        let cand_node = B3dCube._find_request_candidate_node( loaded_node, node_routes );
        if ( cand_node === null ) {
            // this を包含する子タイルがプロバイダに存在しない
            // リクエストするタイルがないので終了
            return;
        }

        cand_node = selectRequestNode( node_routes, cand_node, failed_node );
        if ( cand_node === null ) {
            return;
        }

        if ( cand_node._b3d_state === B3dState.REQUESTED ) {
            // 最終的な候補がすでにリクエスト中なので何もしない
            return;
        }
        cfa_assert( cand_node._b3d_state === B3dState.NONE );

        // 最終候補ノードのタイルをリクエスト
        this._push_request_queue( cand_node, { diff: tile_level - loaded_node.level, level: loaded_node.level });
    }


    /**
     * リクエストキューに追加する
     */
    private _push_request_queue( node: B3dCube, priority: RequestPriority ): void {
        const isAscendingDirection = (a: RequestPriority, b: RequestPriority) => (
            a.diff > b.diff ? true:
            a.diff < b.diff ? false:
            a.level < b.level // ascending order by level if diff is the same
        );
        let index = -1;
        let old_node: RequestQueueItem | null = null;
        const request_queue = this._owner._request_queue;
        for ( let i=request_queue.length-1; i>=0; i-- ) {
            const request = request_queue[i];
            const hasHigherPriority = isAscendingDirection( priority, request.priority );
            if ( hasHigherPriority ) {
                index = i;
            }
            if ( request.node === node ) { // the node is already queued
                if ( hasHigherPriority ) {
                    // remove the older node from the queue and update priority value
                    old_node = request_queue.splice( i, 1 )[0];
                    old_node.priority = priority;
                }
                else {
                    // newer node has lower priority
                    return;
                }
            }
        }

        if ( index === -1 ) {
            if ( B3dScene.MAX_TILE_REQUESTEDS < request_queue.length ) {
                return;
            }
            request_queue.push( old_node ?? { node, priority });
        }
        else {
            if ( B3dScene.MAX_TILE_REQUESTEDS <= index ) {
                return;
            }
            // insert the node at index
            request_queue.splice( index, 0, old_node ?? { node, priority });
        }
    }


    /**
     * _tryRequestTile() のサブルーチン
     */
    private _create_node_routes( loaded_node: B3dCube ): B3dCube[]
    {
        // 世代順ノード配列 (loaded_node, this]
        const node_routes = new Array<B3dCube>( this.level - loaded_node.level );

        let node: B3dCube = this;
        for ( let i = node_routes.length - 1; i >= 0; --i ) {
            node_routes[i] = node;
            const parent = node._parent;
            cfa_assert( parent !== null );
            node = parent;
        }

        return node_routes;
    }


    /**
     * _tryRequestTile() のサブルーチン
     *
     * @param loaded_node  タイルデータを持つノード
     * @param node_routes  (loaded_node, this]
     */
    private static
    _find_request_candidate_node( loaded_node: B3dCube,
                                  node_routes: B3dCube[] ): B3dCube | null
    {
        const tgt_node = node_routes[node_routes.length - 1];

        // tgt_node.area_origin (A0CS) を loaded_node の座標系 (ALCS) の位置 Pa に変換
        //
        // Pa = 2^L Po - C
        //    = (1 / loaded_node.area_size) tgt_node.area_origin - loaded_node.area_origin / loaded_node.area_size
        //    = (tgt_node.area_origin - loaded_node.area_origin) / loaded_node.area_size
        //
        // ここで
        //   Po = tgt_node.area_origin
        //   L  = loaded_node.level
        //   C  = loaded_node.area_origin / loaded_node.area_size
        //
        // 文献 LargeScale3DScene の「A0CS と ALCS との間の座標変換」を参照

        const tgt_Pa = GeoMath.createVector3();

        for ( let i = 0; i < 3; ++i ) {
            tgt_Pa[i] = (tgt_node.area_origin[i] - loaded_node.area_origin[i]) / loaded_node.area_size;
        }

        // tgt_node 領域を包含する、loaded_node タイルの子孫タイルの深さ (既知の最大深度)
        const depth = (loaded_node._b3d_data as B3dBinary).getDescendantDepth( tgt_Pa, node_routes.length );

        if ( depth > 0 ) {
            // tgt_node 以下のレベルのタイルの子孫が存在
            const index = depth - 1;
            return node_routes[Math.min( index, B3dScene.MAX_SKIP_NODES )];
        }
        else {
            // tgt_node の位置に子孫タイルは存在しない
            return null;
        }
    }


    /**
     * タイルをプロバイダにリクエスト
     */
    async _requestTile(): Promise<void>
    {
        cfa_assert( this._b3d_state === B3dState.NONE );

        const tree = this._owner;

        const x = this.area_origin[0] / this.area_size;
        const y = this.area_origin[1] / this.area_size;
        const z = this.area_origin[2] / this.area_size;

        ++tree._num_tile_requesteds;
        this._b3d_state = B3dState.REQUESTED;

        const abortController = new AbortController();
        this._b3d_data = abortController;
        let fetched = false;
        try {
            const data = await tree._provider.requestTile( this.level, x, y, z, { signal: abortController.signal } );
            fetched = true;

            // 取り消し (cancelTileRequest) は REQUESTED の数をその場で減らしている
            if ( abortController.signal.aborted ) return;

            cfa_assert( tree._native !== null );
            const b3d_binary = await B3dBinary.create( tree._glenv, tree._native, data, tree._tile_format );

            if ( abortController.signal.aborted ) {
                b3d_binary.dispose();
                return;
            }

            --tree._num_tile_requesteds;
            this._b3d_state = B3dState.LOADED;
            this._b3d_data  = b3d_binary;
            this._update_tile_in_descendants_for_load();
        }
        catch ( err ) {
            if ( abortController.signal.aborted ) return;

            --tree._num_tile_requesteds;
            this._b3d_state = B3dState.FAILED;
            this._b3d_data  = null;
            const tile = this.level + "/" + x + "/" + y + "/" + z;
            // タイル 1 枚の失敗なので warning
            tree.log( new MaprayError( fetched ? LogCode.PARSE_ERROR : LogCode.FETCH_ERROR,
                "B3D tile " + tile + " cannot be loaded: " + MaprayError.messageOf( err ),
                { feature: "b3d tile " + tile } ) );
            throw err;
        }
    }


    /**
     * タイルのリクエストを取り消す
     *
     * リクエスト中ならリクエストを取り消し、状態を B3dState.NONE にする。
     */
    cancelTileRequest(): void
    {
        if ( this._b3d_state === B3dState.REQUESTED ) {
            const tree = this._owner;

            // abort() は中断リスナを同期で呼ぶので、provider 側から removeScene() や cancel() を経由して
            // ここへ再入できる。REQUESTED のまま abort すると、内側と外側の両方が数を減らして負になる。
            // 状態と件数を先に確定し、退避した controller を最後に abort する
            const controller = this._b3d_data as AbortController;
            this._b3d_state = B3dState.NONE;
            this._b3d_data  = null;
            cfa_assert( tree._num_tile_requesteds > 0 );
            --tree._num_tile_requesteds;
            controller.abort( "cancel" );
        }
    }


    /**
     * アクセスフレームを更新
     */
    touch(): void
    {
        const owner = this._owner;

        if ( this._aframe !== owner._frame_counter ) {
            this._aframe = owner._frame_counter;
            ++owner._num_touch_cubes;
        }
    }


    /**
     * 立方体とレイとの交差の有無
     *
     * this の立方体と線分 (ray.position を始点とし、そこから ray.direction
     * 方向に limit 距離未満にある点) が交差するかどうかを返す。
     *
     * @param ray  半直線を表すレイ (A0CS)
     * @param limit  制限距離
     *
     * @return 交差の有無
     */
    isAreaCross( ray: Ray, limit: number ): boolean
    {
        const distance = findCubeRayDistance( this.area_origin, this.area_size, ray, limit );

        return distance != limit;
    }


    /**
     * B3dCube ツリーとレイとの交点を探す
     *
     * 仕様は基本的に B3dScene.getRayIntersection() と同じである。
     *
     * ただし ray の座標系は A0CS で、this の立方体と線分 [ray, limit] は必ず
     * 交差していることが前提になっている。
     */
    getRayIntersectionOnTree( ray: Ray, limit: number ): B3dScene.RayIntersection | null
    {
        if ( this._has_tile_in_descendants ) {
            for ( let cinfo of this._children_in_crossing_order( ray, limit ) ) {
                let xinfo: B3dScene.RayIntersection | null;  // 交差情報

                if ( cinfo instanceof B3dCube ) {
                    // 交差する子ノードがある場合は再帰する
                    xinfo = cinfo.getRayIntersectionOnTree( ray, limit );
                }
                else {
                    // そうでない場合は、自己または祖先のタイルとの交点を探す
                    xinfo = this._getRayIntersectionByPath( ray, limit, cinfo );
                }

                if ( xinfo !== null ) {
                    // 交点が見つかったので、全体の処理を終了
                    return xinfo;
                }
            }

            return null;  // 交差はなかった
        }
        else {
            /* this は末端のタイルを持か、子孫も含めてタイルを持たない */
            return this._getRayIntersectionByPath( ray, limit, this );
        }
    }


    /**
     * getRayIntersectionOnTree() のサブルーチン
     *
     * this または this の祖先ノードで this に最も近くの (タイルを保有する) ノー
     * ドを N とする。
     *
     * ノード N のタイルとレイとの最も近い交点の情報を返す。ただし交点が見つから
     *  なければ null を返す。
     *
     * 戻り値のオブジェクトは B3dScene.getRayIntersection() と同じ形式である。
     *
     * 以上の交点検索の範囲は rect の領域に制限される。
     *
     * @param ray  半直線を表すレイ (A0CS)
     * @param limit  制限距離
     * @param rect  制限立方体
     *
     * @return 交点の情報
     */
    private _getRayIntersectionByPath( ray: Ray, limit: number, rect: CubeArea ): B3dScene.RayIntersection | null
    {
        let tnode: B3dCube;  // タイルを持つ直近ノード
        for ( tnode = this; tnode.getTileData() === null; ) {
            const parent = tnode._parent;
            cfa_assert( parent !== null );
            tnode = parent;
        }

        cfa_assert( tnode !== null && tnode.getTileData() !== null );

        // ray を A0CS から tnode での ALCS に変換 -> tray
        const tray = new Ray();
        for ( let i = 0; i < 3; ++i ) {
            tray.position[i]  = (ray.position[i] - tnode.area_origin[i]) / tnode.area_size;
            tray.direction[i] = ray.direction[i] / tnode.area_size;
        }

        // rect を A0CS から tnode での ALCS に変換 -> trect_*
        const trect_origin = GeoMath.createVector3();
        const trect_size   = rect.area_size / tnode.area_size;
        for ( let i = 0; i < 3; ++i ) {
            trect_origin[i] = (rect.area_origin[i] - tnode.area_origin[i]) / tnode.area_size;
        }

        // タイルに処理を任せる
        const tile = tnode.getTileData();
        cfa_assert( tile !== null );
        return tile.getRayIntersection( tray, limit, trect_origin, trect_size );
    }


    /**
     * レイと交差する this の子領域情報の列挙可能オブジェクトを取得する。
     *
     * 子領域情報はレイの視点から交差する位置が近い順に列挙される。
     *
     * 子領域情報は B3dCube インスタンスまたは、立方体情報オブジェクトのどちらか
     * である。
     *
     * 立方体情報オブジェクトはその子領域を表す area_origin プロパティと
     * area_size プロパティを持つ (このプロパティは B3dCube インスタンスも持つ)。
     *
     * @param ray  半直線を表すレイ (A0CS)
     * @param limit  制限距離
     */
    private _children_in_crossing_order( ray: Ray, limit: number ): (B3dCube | CubeArea)[]
    {
        const child_origin = GeoMath.createVector3();
        const   child_size = this.area_size / 2;

        const order_list: { distance: number, cinfo: B3dCube | CubeArea }[] = [];

        for ( let w = 0; w < 8; ++w ) {
            // 子領域の原点を設定
            for ( let i = 0; i < 3; ++i ) {
                child_origin[i] = this.area_origin[i] + child_size * ((w >> i) & 1);
            }

            const distance = findCubeRayDistance( child_origin, child_size, ray, limit );

            if ( distance != limit ) {
                // w の子領域が交差するので order_list に情報を追加
                let cinfo: B3dCube | CubeArea | null = (this._children !== null) ? this._children[w] : null;

                if ( cinfo === null ) {
                    cinfo = {
                        area_origin: GeoMath.createVector3( child_origin ),
                        area_size:   child_size
                    };
                }

                order_list.push( { distance, cinfo } );
            }
        }

        // 最低 1 つの子領域が交差するはず
        cfa_assert( order_list.length >= 1 );

        // ノードを視点から近い順に並び替える
        order_list.sort( (a, b) => a.distance - b.distance );

        // order_list から反復可能オブジェクトを生成
        const children = new Array<B3dCube | CubeArea>( order_list.length );

        for ( let i = 0; i < order_list.length; ++i ) {
            children[i] = order_list[i].cinfo;
        }

        return children;
    }


    /**
     * 自己と子孫を破棄
     *
     * this と this の子孫を破棄し、this の親から this を削除する。
     *
     * ※ このメソッドを呼び出した後は、他のメソッドを呼び出すことはできない。
     */
    dispose(): void
    {
        cfa_assert( this.level != 0 ); // 最上位ノードは破棄されない

        if ( this._parent === null ) {
            // すでに破棄済み
            return;
        }

        if ( this._b3d_state === B3dState.REQUESTED ) {
            this.cancelTileRequest();
        }
        else if ( this._b3d_state === B3dState.LOADED ) {
            (this._b3d_data as B3dBinary).dispose();
        }

        this._b3d_state = B3dState.NONE;
        this._b3d_data  = null;

        // メッシュを破棄
        if ( this._mesh_nodes !== null ) {
            for ( let mesh_node of Array.from( this._mesh_nodes.values() ) ) {
                mesh_node.dispose();
            }
            cfa_assert( this._mesh_nodes === null || this._mesh_nodes.size == 0 );
        }

        // 子孫を破棄
        if ( this._children !== null ) {
            for ( let child of this._children ) {
                if ( child !== null ) {
                    child.dispose();
                }
            }
            this._children = null;
        }

        // 子孫にタイルが存在しないことにする
        // 上の処理により this 自体にもタイルは存在しない
        this._has_tile_in_descendants = false;

        if ( this._parent !== null ) {
            this._parent._update_tile_in_descendants_for_kill();
        }

        // 親ノードから this を削除
        const siblings = this._parent._children;
        cfa_assert( siblings !== null );
        const my_index = siblings.indexOf( this );
        siblings[my_index] = null;
        this._parent = null;

        // B3dCube 数を減らす
        --this._owner._num_tree_cubes;
    }


    /**
     * タイル読み込み時の _has_tile_in_descendants プロパティ更新
     *
     * これは this が B3dBinary インスタンスを所有したことによる、祖先ノードの
     * 状態変化である。
     */
    private _update_tile_in_descendants_for_load(): void
    {
        for ( let cube = this._parent; cube !== null; cube = cube._parent ) {
            if ( cube._has_tile_in_descendants ) {
                // すでに子孫がタイルデータを持っていることになっている
                // cube の祖先もそうなっているはずなので、ここで終了する
                break;
            }
            else {
                // 子孫がタイルデータを持っていることにする
                cube._has_tile_in_descendants = true;
            }
        }
    }


    /**
     * Cube インスタンス破棄時の _has_tile_in_descendants プロパティ更新
     *
     * これは this が破棄されたことによる、祖先ノードの状態変化である。
     */
    private _update_tile_in_descendants_for_kill(): void
    {
        if ( !this._has_tile_in_descendants ) {
            // すでに this の子孫にタイルが存在しないことになっている。そのため this も
            // this の祖先も変更しない。
            return;
        }

        // this の子ノードが削除されたので this._has_tile_in_descendants を true から
        // false に変えなければならない可能性がある。そして this が変われば this の
        // 親も変えなければならない可能性がある。これが最上位ノードまで続く可能性が
        // ある。

        for ( let cube: B3dCube | null = this; cube !== null; cube = cube._parent ) {
            // cube のある子ノード child が child._has_tile_in_tree() なら、cube とその
            // 祖先を変える必要はない。そうでなければ cube を変える必要がある。

            cfa_assert( cube._has_tile_in_descendants );

            cfa_assert( cube._children !== null );
            for ( let child of cube._children ) {
                if ( child !== null && child._has_tile_in_tree() ) {
                    // cube の子孫にタイルが存在することが分かったので、cube とその祖先は
                    // 変更しない
                    return;
                }
            }

            // cube の子孫にタイルが存在しなくなったことが分かったので、cube を変更する
            cube._has_tile_in_descendants = false;
        }
    }


    /**
     * 自己または子孫にタイルデータは存在するか？
     */
    private _has_tile_in_tree(): boolean
    {
        return (this.getTileData() !== null) || this._has_tile_in_descendants;
    }


    /**
     * 自己と子孫の平坦化リストを取得
     */
    getCubesFlattened(): B3dCube[]
    {
        const list: B3dCube[] = [];

        this._flattenCubesRecur( list );

        return list;
    }


    /**
     * 自己と子孫に存在する MeshNode インスタンスを取得
     */
    getMeshesFlattened(): MeshNode[]
    {
        const list: MeshNode[] = [];

        this._flattenMeshesRecur( list );

        return list;
    }


    /**
     * 削減優先順位のための比較
     *
     * @param other  比較対象
     * @return 比較値
     */
    compareForReduce( other: B3dCube ): number
    {
        // 最近アクセスしたものを優先
        // 同じならレベルが小さい方を優先

        let a = this;
        let b = other;
        let aframe = b._aframe - a._aframe;

        return (aframe !== 0) ? aframe : a.level - b.level;
    }


    private _flattenCubesRecur( list: B3dCube[] ): void
    {
        list.push( this );

        if ( this._children !== null ) {
            for ( let child of this._children ) {
                if ( child !== null ) {
                    child._flattenCubesRecur( list );
                }
            }
        }
    }


    private _flattenMeshesRecur( list: MeshNode[] ): void
    {
        if ( this._mesh_nodes !== null ) {
            for ( let mesh_node of this._mesh_nodes.values() ) {
                list.push( mesh_node );
            }
        }

        if ( this._children !== null ) {
            for ( let child of this._children ) {
                if ( child !== null ) {
                    child._flattenMeshesRecur( list );
                }
            }
        }
    }


    /**
     * 最上位 Cube 専用の設定
     *
     * 最上位 Cube を外部から B3dState.LOADED 状態に設定する。
     *
     * ※ B3dScene のみが使用
     *
     * @param owner  ツリーを所有するオブジェクト
     * @param b3d_binary  B3dBinary インスタンス
     */
    $$setupRootNode( owner: B3dScene, b3d_binary: B3dBinary ): void
    {
        cfa_assert( b3d_binary instanceof B3dBinary );

        this._owner     = owner;
        this._b3d_state = B3dState.LOADED;
        this._b3d_data  = b3d_binary;

        ++owner._num_tree_cubes;
    }

}


/**
 * B3dScene のメッシュ情報
 */
class MeshNode {

    /** B3dScene の影の処理が cube の領域を読む @internal */
    _cube: B3dCube;

    // owner._mesh_nodes での this のキー
    private _key: number;

    private _mesh_to_a0cs: Matrix;

    // クリップ立方体の寸法 (メッシュ座標系)
    private _clip_size: number;

    // クリップ立方体の原点 (メッシュ座標系)
    private _clip_origin: Vector3;

    private _aframe: number;

    private _tile_mesh: Mesh | EmptyTileMesh | null;

    private _tile_texture: Texture | null;

    // 立方体ワイヤーフレームメッシュ
    private _area_mesh: Mesh | null;

    static readonly EMPTY_TILE_MESH: EmptyTileMesh = { id: "EMPTY_TILE_MESH" };


    /**
     * @param owner      this を所有するノード
     * @param tile_cube  タイルを持つノード
     */
    constructor( owner: B3dCube,
                 tile_cube: B3dCube )
    {
        this._cube = owner;
        this._key  = tile_cube.level;

        this._mesh_to_a0cs = MeshNode._get_area_to_a0cs( tile_cube );

        this._clip_size = owner.area_size / tile_cube.area_size;

        cfa_assert( Number.isSafeInteger( 1 / this._clip_size ) );
        cfa_assert( 0 < this._clip_size && this._clip_size <= 1 );

        this._clip_origin = GeoMath.createVector3();
        for ( let i = 0; i < 3; ++i ) {
            this._clip_origin[i] = (owner.area_origin[i] - tile_cube.area_origin[i]) / tile_cube.area_size;

            cfa_assert( Number.isSafeInteger( this._clip_origin[i] / this._clip_size ) );
            cfa_assert( 0 <= this._clip_origin[i] && this._clip_origin[i] < 1 );
        }

        // キャッシュ関連
        this._aframe = -1;

        const tree = owner._owner;
        ++tree._num_tree_meshes;

        const event_emitter = tree._event_emitter;

        // メッシュを生成
        const b3d_binary = tile_cube._b3d_data as B3dBinary;
        this._tile_mesh = b3d_binary.clip( this._clip_origin, this._clip_size, tree ) || MeshNode.EMPTY_TILE_MESH;
        this._tile_texture = b3d_binary.getTexture();
        this._area_mesh = null;

        if ( this._tile_mesh !== MeshNode.EMPTY_TILE_MESH ) {
            event_emitter.emit( "meshLoaded", { meshes: [this._tile_mesh as Mesh], metadata: { custom_json_map: b3d_binary?._custom_json_map } } );
        }
    }


    /**
     * メッシュはクリップされているか？
     */
    isClipped(): boolean
    {
        return this._clip_size != 1;
    }


    /**
     * Mesh は幾何を持っているか？
     */
    hasGeometry(): boolean
    {
        return this._tile_mesh !== MeshNode.EMPTY_TILE_MESH;
    }


    /**
     * メッシュを取得
     *
     * hasGeometry() == false のとき、動作は不定である。
     */
    getTileMesh(): Mesh
    {
        cfa_assert( this.hasGeometry() );

        return this._tile_mesh as Mesh;
    }


    /**
     * テクスチャを取得
     */
    getTileTexture(): Texture | null
    {
        return this._tile_texture;
    }


    /**
     * メッシュの位置座標から A0CS への変換行列を取得
     */
    getTransform(): Matrix
    {
        return this._mesh_to_a0cs;
    }


    /**
     * 領域メッシュ (ワイヤーフレーム) を取得
     */
    getAreaMesh( glenv: GLEnv ): Mesh
    {
        if ( this._area_mesh === null ) {
            // メッシュ生成
            const mesh_data: MeshData = {
                vtype: [
                    { name: "a_position", size: 3 }
                ],
                ptype:    "lines",
                vertices: this._createCubeVertices( this._clip_origin, this._clip_size ),
                indices:  this._createCubeIndices()
            };

            this._area_mesh = new Mesh( glenv, mesh_data );
        }

        return this._area_mesh;
    }


    /**
     * 削減優先順位のための比較
     *
     * @param other  比較対象
     * @return 比較値
     */
    compareForReduce( other: MeshNode ): number
    {
        // 最近アクセスしたものを優先
        const a = this;
        const b = other;
        return b._aframe - a._aframe;
    }


    /**
     * アクセスフレームを更新
     */
    touch(): void
    {
        const tree = this._cube._owner;

        if ( this._aframe !== tree._frame_counter ) {
            this._aframe = tree._frame_counter;
            ++tree._num_touch_meshes;
        }
    }


    /**
     * インスタンスを破棄
     *
     * this のリソースを破棄し、this を所有する B3dCube インスタンスから this
     * を削除する。
     *
     * ※ このメソッドを呼び出した後は、他のメソッドを呼び出すことはできない。
     */
    dispose(): void
    {
        const event_emitter = this._cube._owner._event_emitter;
        if ( event_emitter && this._tile_mesh !== MeshNode.EMPTY_TILE_MESH ) {
            event_emitter.emit( "meshUnloaded", { meshes: [this._tile_mesh as Mesh] } );
        }

        if ( this._tile_mesh !== null && this._tile_mesh !== MeshNode.EMPTY_TILE_MESH ) {
            (this._tile_mesh as Mesh).dispose();
            this._tile_mesh = null;
        }

        this._tile_texture = null;

        if ( this._area_mesh !== null ) {
            this._area_mesh.dispose();
            this._area_mesh = null;
        }

        const cube = this._cube;  // this の所有者
        cfa_assert( cube._mesh_nodes !== null );
        cfa_assert( cube._mesh_nodes.get( this._key ) === this );

        // cube から this を削除
        cube._mesh_nodes.delete( this._key );
        if ( cube._mesh_nodes.size == 0 ) {
            cube._mesh_nodes = null;
        }

        // キャッシュ用カウント
        const tree = cube._owner;
        --tree._num_tree_meshes;
    }


    private _createCubeVertices( origin: Vector3, size: number ): Float32Array
    {
        let vertices = new Float32Array( 3 * 8 );

        for ( let i = 0; i < 8; ++i ) {
            vertices[3*i    ] = origin[0] + size * (i        & 1);
            vertices[3*i + 1] = origin[1] + size * ((i >> 1) & 1);
            vertices[3*i + 2] = origin[2] + size * ((i >> 2) & 1);
        }

        return vertices;
    }


    private _createCubeIndices(): Uint16Array
    {
        let indices = new Uint16Array( 12 * 2 );

        indices[ 0] = 0;
        indices[ 1] = 1;
        indices[ 2] = 2;
        indices[ 3] = 3;
        indices[ 4] = 4;
        indices[ 5] = 5;
        indices[ 6] = 6;
        indices[ 7] = 7;

        indices[ 8] = 0;
        indices[ 9] = 2;
        indices[10] = 1;
        indices[11] = 3;
        indices[12] = 4;
        indices[13] = 6;
        indices[14] = 5;
        indices[15] = 7;

        indices[16] = 0;
        indices[17] = 4;
        indices[18] = 1;
        indices[19] = 5;
        indices[20] = 2;
        indices[21] = 6;
        indices[22] = 3;
        indices[23] = 7;

        return indices;
    }


    /**
     * cube から A0CS への変換行列を取得
     */
    private static
    _get_area_to_a0cs( cube: B3dCube ): Matrix
    {
        const matrix = GeoMath.setIdentity( GeoMath.createMatrix() );

        matrix[ 0] = cube.area_size;
        matrix[ 5] = cube.area_size;
        matrix[10] = cube.area_size;

        for ( let i = 0; i < 3; ++i ) {
            matrix[12 + i] = cube.area_origin[i];
        }

        return matrix;
    }

}


/**
 * 履歴統計
 *
 * todo: Globe.js と共通化
 */
class HistStats {

    private _max_value: number;
    private _history: Float64Array;
    private _bindex: number;
    private _eindex: number;
    private _length: number;


    constructor( hsize = 200 )
    {
        cfa_assert( hsize >= 3 );

        this._max_value = -Number.MAX_VALUE;

        this._history = new Float64Array( hsize );
        this._history.fill( this._max_value );

        this._bindex = 0;
        this._eindex = 0;
        this._length = hsize;
    }


    /**
     * 最大値を取得
     */
    getMaxValue( value: number ): number
    {
        const old_max = this._max_value;

        if ( value >= old_max ) {
            // 最大値は value に変わる
            this._max_value = value;
            this._pop_front();
        }
        else if ( this._get_front() < old_max ) {
            // 最大値は変わらず
            this._pop_front();
        }
        else {
            // 最大値は変わる可能性がある
            this._pop_front();
            this._max_value = this._find_max();
        }

        this._push_back( value );

        return this._max_value;
    }


    private _get_front(): number
    {
        cfa_assert( this._length > 0 );

        return this._history[this._bindex];
    }


    private _push_back( value: number ): void
    {
        cfa_assert( this._length < this._history.length );

        this._history[this._eindex] = value;

        if ( ++this._eindex == this._history.length ) {
            this._eindex = 0;
        }

        ++this._length;
    }


    private _pop_front(): void
    {
        cfa_assert( this._length > 0 );

        if ( ++this._bindex == this._history.length ) {
            this._bindex = 0;
        }

        --this._length;
    }


    private _find_max(): number
    {
        cfa_assert( this._length > 0 );

        const history = this._history;
        let     index = this._bindex;

        let max_value = history[index];

        for ( let i = 1; i < this._length; ++i ) {
            if ( ++index == history.length ) {
                index = 0;
            }

            if ( history[index] > max_value ) {
                max_value = history[index];
            }
        }

        return max_value;
    }

}


/**
 * B3dScene 状態の列挙型
 */
const TreeState = {

    /**
     * 準備中 (初期状態)
     */
    NOT_READY: { id: "NOT_READY" },

    /**
     * 準備完了
     */
    READY: { id: "READY" },

    /**
     * 失敗状態
     *
     * 初期化に失敗またはキャンセルされた。
     */
    FAILED: { id: "FAILED" }

} as const;

type TreeState = typeof TreeState[keyof typeof TreeState];


/**
 * B3D タイルの状態の列挙型
 */
const B3dState = {

    /**
     * B3D タイルが存在しない
     */
    NONE: { id: "NONE" },

    /**
     * B3D タイルが存在する
     */
    LOADED: { id: "LOADED" },

    /**
     * B3D タイルをリクエスト中
     */
    REQUESTED: { id: "REQUESTED" },

    /**
     * B3D タイルのリクエストに失敗
     */
    FAILED: { id: "FAILED" }

} as const;

type B3dState = typeof B3dState[keyof typeof B3dState];


/**
 * 失敗したタイルを避けて、リクエストするノードを決める。
 *
 * 失敗したタイルの子孫は、その情報がなくなるまで取得しない方針。(loaded_node, cand_node]
 * の途中に failed_node があれば、その親を候補にする。
 *
 * @param node_routes  世代順のノード配列 (loaded_node, this]
 * @param cand_node    node_routes の中の候補
 * @param failed_node  node_routes の中の失敗したノード
 *
 * @return リクエストするノード。リクエストしないときは null
 *
 * @internal
 */
export function selectRequestNode( node_routes: B3dCube[],
                                   cand_node: B3dCube,
                                   failed_node: B3dCube | null ): B3dCube | null
{
    if ( failed_node === null ) {
        return cand_node;
    }

    if ( node_routes[0] === failed_node ) {
        // (loaded_node, cand_node] の先頭が failed_node なら何もしない
        return null;
    }

    // 残りから failed_node の親を探しそれを候補とする
    // 見つからなければ候補はそのまま
    for ( let i = 1; i < node_routes.length; ++i ) {
        const node = node_routes[i];
        if ( node === failed_node ) {
            // failed_node の親を候補に変更
            return node_routes[i - 1];
        }
        else if ( node === cand_node ) {
            // 候補はそのまま
            break;
        }
    }

    return cand_node;
}


/**
 * 立方体とレイとの交点を探す
 *
 * 立方体 (原点 が origin で寸法 size) と線分 (ray.position を始点とし、そこ
 * から ray.direction 方向に limit 距離未満にある点) との交点の中で、始点か
 * ら最も近い交点までの距離を返す。ただし立方体と線分が交差しないときは
 * limit を返す。
 *
 * @param origin  立方体の原点
 * @param size  立方体の寸法
 * @param ray  半直線を表すレイ
 * @param limit  制限距離
 *
 * @return 交点までの距離
 *
 * @see 文献 LargeScale3DScene の「レイと直方体の交差」
 */
function
findCubeRayDistance( origin: Vector3, size: number, ray: Ray, limit: number ): number
{
    // P_0 = origin
    // P_1 = origin + size
    //   q = ray.position
    //   r = ray.direction

    let tmin = 0;
    let tmax = limit;

    for ( let i = 0; i < 3; ++i ) {
        const rni = ray.direction[i];  // r . n_i

        if ( rni != 0 ) {
            // tA = ((P_0 - q) . n_i) / (r . n_i)
            // tB = ((P_1 - q) . n_i) / (r . n_i)
            const tA = (origin[i]        - ray.position[i]) / rni;
            const tB = (origin[i] + size - ray.position[i]) / rni;

            const t0 = (rni > 0) ? tA : tB;
            const t1 = (rni > 0) ? tB : tA;
            cfa_assert( t0 < t1 );

            tmin = Math.max( t0, tmin );
            tmax = Math.min( t1, tmax );

            if ( tmin >= tmax ) {
                // 共通区間が存在しないので交差しない
                return limit;
            }
        }
        else { // rni == 0
            if ( (ray.position[i] - origin[i]        <  0) ||
                 (ray.position[i] - origin[i] - size >= 0) ) {
                // すべての i において、以下が満たされないので交差しない
                // (q - P_0) . n_i >= 0
                // (q - P_1) . n_i < 0
                return limit;
            }
        }
    }

    cfa_assert( tmin < tmax );
    return tmin;
}


export default B3dScene;
