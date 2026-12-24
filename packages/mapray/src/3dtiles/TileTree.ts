import type RenderStage from "../RenderStage";
import { TileJson } from "./Tiles3DTypes";
import FrameState from "./FrameState";
import RequestManager from "./RequestManager";
import Ray from "../Ray";
import ImplicitTileTree from "./ImplicitTileTree";
import StandartTraverseTask from "./StandardTraverseTask";
import TraverseTask from "./TraverseTask";
import ImplicitTileTraverseTask from "./ImplicitTileTraverseTask";
import type Tiles3DScene from "./Tiles3DScene";
import type { Tiles3DLoadContext, Tiles3DLoadScene } from "./Tiles3DLoadContext";
import { MaprayError, LogCode, LogLevel } from "../MaprayError";
import Tiles3DNode, { Tiles3DEmptyNode } from "./Tiles3DNode";
import Tiles3DNodeContent, { collectMeshTextures } from "./Tiles3DNodeContent";
import type TileSplat from "./TileSplat";
import Tiles3DTileset from "./Tiles3DTileset";
import Texture from "../Texture";
import { normalizeTilesetJson } from "./normalizeTilesetJson";
import Tiles3DProvider from "./Tiles3DProvider";
import { Attribution } from "../Attribution";
import * as Tiles3DSupport from "./Tiles3DSupport";
import { isAllowedContentUri, normalizeContentUri } from "./ContentUri";


/**
 * eviction 後に目指す残量 (上限に対する比)
 *
 * 上限ちょうどまでしか解放しないと、次のロード 1 件で再び超過して毎フレーム
 * 解放が走る。低水位まで下げて発火頻度を落とす。
 */
const EVICT_LOW_WATER_RATIO = 0.9;


/**
 * 解放してよくなるまでの未訪問フレーム数 (約 10 秒 @60fps)
 *
 * 直近に訪問したノードは「絵に効いている集合」(描画・中間祖先・穴埋め・
 * 画面境界の 1 リング) なので解放しない。3D Tiles は解放すると再取得が要る
 * (親タイルから作り直せない) ので、カメラの往復で画面境界を
 * 出入りするタイルを守るには秒のオーダーの窓が要る。
 */
const EVICT_PROTECT_FRAMES = 600;


/** 解放候補 1 件 (LRU 順に並べるため訪問フレームを持つ) */
interface EvictCandidate {
    content: Tiles3DNodeContent;

    /** 所属ノードが最後に訪問されたフレーム番号 */
    touch_index: number;
}


class TileTree {

    private _scene: Tiles3DLoadScene;

    private _root_node: Tiles3DNode | null;

    private _initializing: boolean;

    private _render_nodes: Tiles3DNode[];

    private _post_render_nodes: Tiles3DNode[];

    private _empty_nodes: Tiles3DEmptyNode[];

    private _cache_delete_index: number;

    private _frame_state?: FrameState;

    private _implicit_tile_tree?: ImplicitTileTree;

    /**
     * 最後に traversal を実行したレンダーステージ
     *
     * 同一ステージ内の複数パス (structure FBO パスと main パス等) では
     * カメラとタイルのロード状態が変化しないため、traversal 結果を再利用する。
     */
    private _traversal_stage: RenderStage | null;

    private _render_tile_list: Tiles3DNodeContent.TileMeshData[] | null;

    /** 影キャスタ用の走査 ({@link collectShadowCasters}) の結果 */
    private _shadow_tile_list: Tiles3DNodeContent.TileMeshData[] = [];

    /**
     * tileset 構築に伴うリクエスト (tileset.json / schema / subtree) の中断信号
     *
     * これらは RequestManager を通らないため、シーン破棄で中断できる経路を
     * ここに持つ。
     */
    private _abort_controller: AbortController;

    /**
     * ロード済みタイルデータの常駐バイト数
     *
     * content が load / unload のたびに差分を通知する増分カウンタ。
     * 毎フレームの上限判定を O(1) にするためで、ツリー走査は超過時だけ行う。
     */
    private _cache_bytes: number;

    /** provider がルートで返した出典。ルートを読み終えるまで空 */
    private _root_attributions: readonly Attribution[] = [];


    constructor( scene: Tiles3DLoadScene )
    {
        this._scene = scene;
        this._cache_bytes = 0;
        this._render_nodes = [];
        this._post_render_nodes = [];
        this._empty_nodes = [];

        this._traversal_stage = null;
        this._render_tile_list = null;

        this._root_node = null;
        this._initializing = true;
        this._cache_delete_index = 0;
        this._abort_controller = new AbortController();

        const provider = scene.provider;

        const signal = this._abort_controller.signal;
        let fetching = true;

        provider.init( { signal } ).then( async ( root_info ) => {
            fetching = false;
            // null は中断 (シーンを外した) か、返す tileset が無いという provider の答え。どちらも失敗ではないので、木を作らずログにも出さない
            if ( !root_info ) {
                return;
            }

            const tile = normalizeTilesetJson( root_info.tile_json );

            // 必須拡張の判定はネットワーク要求より前に行う (読めないと判っている
            // tileset の schema や子タイルを取りに行かない)。
            const unsupported = this._checkRequiredExtensions( tile );

            // tileset.json を読み終えた時点で tileset_info を確定する (未対応でも読んではいる)。
            scene.initTilesetInfo( tile.asset.version, tile.extensionsUsed ?? [], tile.extensionsRequired ?? [], unsupported );

            if ( unsupported.length > 0 ) {
                for ( const error of unsupported ) {
                    scene.log( error );
                }
                return;
            }

            await _loadSchemaUri( scene, provider, tile, signal );
            if ( signal.aborted ) return;

            const tileset = new Tiles3DTileset( tile );

            RequestManager.reportValidationErrors( scene, tile );

            if ( tile.asset.version === "1.1" && tile.root.implicitTiling ) {
                this._implicit_tile_tree = new ImplicitTileTree( scene, tileset, tile, signal );
                await this._implicit_tile_tree.createTree().then( ( node ) => {
                    if ( node ) {
                        this._root_node = node;
                    }
                } ).catch( ( error ) => {
                    // ImplicitTileTree.createTree() は、自分でログに出した失敗では undefined を返す。ここに来るのは想定外の例外
                    scene.log( new MaprayError( MaprayError.codeOf( error, LogCode.PARSE_ERROR ),
                        "Failed to create implicit tile tree: " + MaprayError.messageOf( error ),
                        { feature: "subtree", level: LogLevel.ERROR } ) );
                } );
            }
            else {
                this._root_node = new Tiles3DNode( scene, tileset, tile.root, undefined, {
                    relative_content_path: provider.options.relative_content_path
                } );
                // 仕様上は正しい tileset なので error にはしないが、何も描かれないまま読み込みに成功したように見える。
                // URL にはクエリの資格情報が入りうるので、メッセージに含めない
                if ( !_mayHaveContent( tile.root ) ) {
                    scene.log( new MaprayError( LogCode.MISSING_REFERENCE,
                        "the 3D Tiles tileset has no tile content, so nothing will be drawn", { feature: "content" } ) );
                }
            }

            this._root_attributions = Object.freeze( root_info.attributions.map( attribution =>
                typeof attribution === "string" ? new Attribution( attribution ) : Attribution.createFromJson( attribution ) ) );
        } )
        .catch( ( error ) => {
            if ( signal.aborted ) return;
            scene.log( new MaprayError( MaprayError.codeOf( error, fetching && !( error instanceof SyntaxError ) ? LogCode.FETCH_ERROR : LogCode.PARSE_ERROR ),
                "Failed to load tileset: " + MaprayError.messageOf( error ),
                { level: LogLevel.ERROR, url: error instanceof MaprayError ? error.url : undefined } ) );
        } )
        .finally( () => {
            this._initializing = false;
        } );
    }


    /**
     * tileset.json (と schema、implicit tiling の最初の subtree) を読んで木を作っている途中か
     *
     * この間の取得は RequestManager を通らないので、読み込み中の数に別に足す。
     */
    get initializing(): boolean
    {
        return this._initializing;
    }


    update( frame_state: FrameState, request_manager: RequestManager )
    {
        if ( this._traversal_stage === frame_state.getRenderStage() ) {
            return;
        }

        this._traversal_stage = frame_state.getRenderStage();
        this._render_tile_list = null;

        this._frame_state = frame_state;

        const task = this._traverse( frame_state, request_manager );
        if ( !task ) {
            return;
        }

        this._render_nodes = task.getRenderNodes();
        this._post_render_nodes = task.getPostRenderNodes();
        this._empty_nodes = task.getEmptyNodes();

        // 間隔ごとに、データを持たない部分木だけを木から外す (JSON ノードの増え続け対策)。
        // データを持つタイルの解放は上限 (reduceCacheIfNecessary) だけが決める。
        if ( frame_state.getFrameCount() - this._cache_delete_index > frame_state.getCacheDeleteInterval() ) {
            this._cache_delete_index = frame_state.getFrameCount();

            task.deleteCache();
        }
    }


    /**
     * 影キャスタ用の走査
     *
     * frame_state の体積 (光の方向へ広げた視体積) で走査し、結果を {@link getShadowTileList} に置く。
     * 描画用の走査結果 ({@link update}) とそのパス間再利用には触れない。
     *
     * 走査範囲は {@link LightShadow.max_shadow_distance} と光源方向への押し出し上限
     * (`Viewer.SHADOW_CASTER_MAX_HEIGHT`) で制限され、画面外タイルの取得要求数および常駐量は
     * {@link RequestManager} の同時取得上限と {@link reduceCacheIfNecessary} (`max_cache_bytes`) の予算内に収まる。
     * @internal
     */
    collectShadowCasters( frame_state: FrameState, request_manager: RequestManager )
    {
        const task = this._traverse( frame_state, request_manager );
        this._shadow_tile_list = task ? this._createTileList( task.getRenderNodes() ) : [];
    }


    /**
     * 保持している影キャスタ一覧を空にする
     * @internal
     */
    clearShadowCasters(): void
    {
        this._shadow_tile_list = [];
    }


    /**
     * 直近の {@link collectShadowCasters} で集めたメッシュ情報
     * @internal
     */
    getShadowTileList()
    {
        return this._shadow_tile_list;
    }


    /** 走査して、読み込みが要るノードを request_manager に登録する。根が無ければ null */
    private _traverse( frame_state: FrameState, request_manager: RequestManager ): TraverseTask | null
    {
        if ( !this._root_node ) {
            return null;
        }

        let task: TraverseTask;
        if ( this._implicit_tile_tree ) {
            task = new ImplicitTileTraverseTask( this._implicit_tile_tree, frame_state );
        }
        else {
            task = new StandartTraverseTask( this._root_node, frame_state );
        }

        task.traverse();

        const request_nodes = task.getRequestContents();
        for ( const node of request_nodes ) {
            request_manager.requestContent( node );
        }

        return task;
    }


    /**
     * traversal 結果のパス間再利用を打ち切る
     *
     * フレーム終了時に呼び出す。次の {@link update} は必ず traversal を実行する。
     * @internal
     */
    resetTraversalReuse()
    {
        this._traversal_stage = null;
    }


    getRenderTileList()
    {
        if ( !this._render_tile_list ) {
            this._render_tile_list = this._createTileList( this._render_nodes );
        }

        return this._render_tile_list;
    }


    /**
     * 描くと選んだタイルの splat を out に足す
     * @internal
     */
    collectRenderSplats( out: TileSplat[] ): void
    {
        for ( const node of this._render_nodes ) {
            for ( const content of node.contents ) {
                const splat = content.getLoadedSplat();
                if ( splat !== null ) out.push( splat );
            }
        }
    }


    private _createTileList( nodes: Tiles3DNode[] )
    {
        const render_meshes = [];

        for ( const node of nodes ) {
            for ( const content of node.contents ) {
                for ( const data of content.getLoadedMeshData() ) {
                    render_meshes.push( data );
                }
            }
        }

        return render_meshes;
    }


    /**
     * @internal
     */
    forEachContent( callback: ( content: Tiles3DNodeContent ) => void )
    {
        if ( this._root_node ) {
            this._visitContents( this._root_node, callback );
        }
    }


    private _visitContents( node: Tiles3DNode, callback: ( content: Tiles3DNodeContent ) => void )
    {
        for ( const content of node.contents ) {
            callback( content );
        }

        for ( const child of node.children ) {
            this._visitContents( child, callback );
        }
    }


    /**
     * 常駐バイト数の増減を記録する
     *
     * {@link Tiles3DNodeContent} からシーン経由で通知される。
     * @internal
     */
    addCacheBytes( delta: number )
    {
        this._cache_bytes += delta;
    }


    /**
     * ロード済みタイルデータの常駐バイト数を取得する
     * @internal
     */
    getCacheBytes(): number
    {
        return this._cache_bytes;
    }


    /**
     * 常駐量が上限を超えていたら、現在の絵に寄与していないデータから解放する。
     * 対象は直近 {@link EVICT_PROTECT_FRAMES} フレーム訪問されていないノードのデータだけなので、解放しても絵は変わらない。枝ごとに最初にメッシュを持つノード (base) は解放しない。直近に訪問したデータだけで上限を超えるときは、上限を守らない。
     *
     * @param max_bytes  上限 (バイト)。`Number.POSITIVE_INFINITY` (既定) で無効
     * @param frame_count  現在のフレーム番号
     * @param request_manager  送信中リクエストの中断に使う
     * @internal
     */
    reduceCacheIfNecessary( max_bytes: number, frame_count: number, request_manager: RequestManager )
    {
        // NaN / Infinity はこの比較で偽になり、解放は行われない
        if ( !this._root_node || !( this._cache_bytes > max_bytes ) ) {
            return;
        }

        const candidates: EvictCandidate[] = [];
        this._collectEvictCandidates( this._root_node, frame_count, false, candidates );

        // 訪問が古い順に解放する
        candidates.sort( ( a, b ) => a.touch_index - b.touch_index );

        const low_water = max_bytes * EVICT_LOW_WATER_RATIO;
        let evicted = false;

        // evictLoadedData が途中で投げても、解放済みの TileMeshData への参照は必ず捨てる
        try {
            for ( const candidate of candidates ) {
                if ( this._cache_bytes <= low_water ) {
                    break;
                }

                const content = candidate.content;

                if ( content.getStatus() === "LOADING" ) {
                    // 解放するものはまだ無い。fetch 中なら中断して流入を止める
                    // (ワーカ解析中は中断できないので完了を待つ)
                    request_manager.abortRequest( content );
                    continue;
                }

                evicted = true;
                content.evictLoadedData();
            }
        }
        finally {
            if ( evicted ) {
                // 解放済みの TileMeshData への参照を残さない
                this._render_tile_list = null;
                this._shadow_tile_list = [];
            }
        }
    }


    /**
     * 解放候補の content を集める
     *
     * @param node  探索の起点
     * @param frame_count  現在のフレーム番号 (最終訪問からの経過を測る)
     * @param has_mesh_ancestor  祖先にメッシュを持つノードがあるか
     *                          (false のうちの最初のメッシュノードが base)
     * @param out  候補の出力先
     */
    private _collectEvictCandidates(
        node: Tiles3DNode,
        frame_count: number,
        has_mesh_ancestor: boolean,
        out: EvictCandidate[]
    )
    {
        const has_mesh = node.hasMeshContent();
        const is_base = has_mesh && !has_mesh_ancestor;
        const touch_index = node.getTouchNodeIndex();

        if ( !is_base && frame_count - touch_index > EVICT_PROTECT_FRAMES ) {
            for ( const content of node.contents ) {
                if ( content.getResidentBytes() > 0 || content.getStatus() === "LOADING" ) {
                    out.push( { content: content, touch_index: touch_index } );
                }
            }
        }

        for ( const child of node.children ) {
            this._collectEvictCandidates( child, frame_count, has_mesh_ancestor || has_mesh, out );
        }
    }


    /**
     * tileset 構築に伴う送信中リクエストを中断する
     *
     * シーン破棄 ({@link Tiles3DScene.cancel}) から呼び出される。
     * @internal
     */
    cancel()
    {
        this._abort_controller.abort();

        // subtree キャッシュは push しか無いので、破棄しないとシーンを作り直す
        // たびに availability のバイト列が積み上がる
        if ( this._implicit_tile_tree ) {
            this._implicit_tile_tree.dispose();
            this._implicit_tile_tree = undefined;
        }
    }


    /**
     * ツリー上の全メッシュデータを破棄し、GPU リソースを解放する
     *
     * シーン破棄 ({@link Tiles3DScene.cancel}) から呼び出される。
     * @internal
     */
    disposeAllMeshData()
    {
        this._render_tile_list = null;
        this._shadow_tile_list = [];
        this.forEachContent( content => {
            if ( content.getType() === "MESH" ) {
                content.disposeMeshData();
            }
        } );
    }


    /**
     * ロード済みメッシュの GPU リソース量を集計する
     *
     * テクスチャはメッシュ間で共有されることがあるため、同一のものは
     * 1 枚として数える。
     * @internal
     */
    collectGpuResourceInfo(): Tiles3DScene.GpuResourceInfo
    {
        const counted_textures = new Set<Texture>();
        let texture_bytes = 0;
        let buffer_bytes = 0;
        let mesh_count = 0;

        this.forEachContent( content => {
            for ( const data of content.getLoadedMeshData() ) {
                ++mesh_count;

                collectMeshTextures( data, counted_textures );

                for ( const buffer of data.mesh_buffers ) {
                    buffer_bytes += buffer.byte_size;
                }
            }
        } );

        for ( const texture of counted_textures ) {
            texture_bytes += texture.byte_size;
        }

        return {
            texture_bytes: texture_bytes,
            buffer_bytes: buffer_bytes,
            texture_count: counted_textures.size,
            mesh_count: mesh_count,
        };
    }


    getRenderNodes()
    {
        return this._render_nodes;
    }


    /**
     * provider がルートで返した出典 (ルートを読み終えるまで空)
     */
    get root_attributions(): readonly Attribution[]
    {
        return this._root_attributions;
    }


    getPostRenderNodes()
    {
        return this._post_render_nodes;
    }


    /**
     * @returns 選択されたが、メッシュが読み込まれていないノード
     */
    getEmptyNodes()
    {
        return  this._empty_nodes;
    }


    /**
     * 表示されているノードとの交差判定
     * @param ray        レイ
     * @param limit      レイの最大距離
     * @param is_hidden  スタイルで隠れた三角形か。隠れた三角形は素通りして奥を探す
     * @returns 交差情報 交差しない場合は null を返す
     */
    getRayIntersection( ray: Ray, limit: number, is_hidden?: TileTree.TriangleHiddenTest ): object | null
    {
        if ( !this._frame_state ) {
            return null;
        }

        if ( this._render_nodes.length === 0 ) {
            return null;
        }

        const hit_nodes = [];

        for ( const node of this._render_nodes ) {
            const result = node.getRayIntersection( ray, limit );
            if ( result ) {
                hit_nodes.push( result );
            }
        }

        for ( const empty_node of this._empty_nodes ) {
            const result = empty_node.node.getRayIntersection( ray, limit );
            if ( result ) {
                result.node = empty_node.post_render_node;
                hit_nodes.push( result );
            }
        }

        if ( hit_nodes.length == 0 ) {
            return null;
        }

        let tmin = limit;
        let pick_content = null;
        let tile_feature_id = null;
        for ( const hit_node of hit_nodes ) {
            const result = this._findRayDistanceForTriangles( ray, tmin, hit_node, is_hidden );
            if ( tmin > result.tmin ) {
                tmin = result.tmin;
                pick_content = result.content;
                tile_feature_id = result.tile_feature_id;
            }
        }

        if ( pick_content ) {
            return { distance: tmin, tile_feature_id: tile_feature_id, tile_content: pick_content };
        }

        return null;
    }


    /**
     * `tileset.extensionsRequired` に未対応の拡張があるかを判定する。許可リストには読み取り実装があるものだけを載せる。
     * 複数の未対応拡張は 1 件にまとめる (呼び出し側が 1 回だけログに出す)。
     *
     * @returns 未対応なら 1 件の失敗を含む配列、対応していれば空配列
     */
    private _checkRequiredExtensions( tile: TileJson ): MaprayError[]
    {
        const unsupported = Tiles3DSupport.findUnsupportedTilesetExtensions( tile.extensionsRequired );

        if ( unsupported.length === 0 ) {
            return [];
        }

        return [ new MaprayError( LogCode.UNSUPPORTED_EXTENSION,
            "Tileset not loaded: unsupported required extension(s): " + unsupported.join( ", " ),
            { feature: unsupported.join( ", " ), level: LogLevel.ERROR } ) ];
    }

    /**
     * ノード内の全三角形とレイの交差距離を求める
     *
     * positions / indices の typed array を直接走査し、三角形毎の
     * オブジェクト生成を行わない (pick は hover で毎 mousemove 呼ばれ得る)。
     */
    private _findRayDistanceForTriangles( ray: Ray, limit: number, intersection_info: Tiles3DNode.IntersectionInfo,
                                          is_hidden: TileTree.TriangleHiddenTest | undefined )
    {
        let tmin = limit;
        let pick_content = undefined;

        // 最近傍三角形の feature_id 参照 (返却用の配列はループ外で 1 回だけ生成する)
        let hit_feature_ids: Tiles3DNodeContent.MeshAttributeTypedArray | undefined = undefined;
        let hit_v0 = 0;
        let hit_v1 = 0;
        let hit_v2 = 0;

        const rx = ray.position[0], ry = ray.position[1], rz = ray.position[2];
        const dx = ray.direction[0], dy = ray.direction[1], dz = ray.direction[2];

        const info_tmin = intersection_info.tmin;
        const info_tmax = intersection_info.tmax;

        for ( const content of intersection_info.node.contents ) {
            for ( const mesh of content.getLoadedMeshData() ) {
                const positions = Tiles3DNodeContent.createTypedArray( mesh.positions );

                const feature_ids = mesh.feature_ids ? Tiles3DNodeContent.createTypedArray( mesh.feature_ids ) : undefined;

                let indices: Tiles3DNodeContent.MeshAttributeTypedArray | undefined = undefined;
                let triangle_count: number;
                if ( mesh.triangle_indices ) {
                    indices = Tiles3DNodeContent.createTypedArray( mesh.triangle_indices );
                    triangle_count = indices.length / 3;
                }
                else {
                    triangle_count = positions.length / 3 / 3;
                }

                const m = mesh.gocs_matrix;
                const m00 = m[0], m01 = m[4], m02 = m[8],  m03 = m[12];
                const m10 = m[1], m11 = m[5], m12 = m[9],  m13 = m[13];
                const m20 = m[2], m21 = m[6], m22 = m[10], m23 = m[14];

                let cx = 0;
                let cy = 0;
                let cz = 0;

                // 描画経路と一致させる: 箱の中心の上方向へ vertical_offset を適用する
                const vertical_offset = this._scene.vertical_offset;
                if ( vertical_offset !== 0.0 ) {
                    const c = mesh.box_center;
                    const len = Math.sqrt( c[0] * c[0] + c[1] * c[1] + c[2] * c[2] );
                    // 箱の中心が原点付近 (1 mm 未満) だと上方向が定まらないので、鉛直オフセットは掛けない。
                    if ( len > 1e-3 ) {
                        const k = vertical_offset / len;
                        cx = c[0] * k;
                        cy = c[1] * k;
                        cz = c[2] * k;
                    }
                }

                for ( let tid = 0; tid < triangle_count; ++tid ) {
                    let v0: number, v1: number, v2: number;
                    if ( indices ) {
                        v0 = indices[tid * 3];
                        v1 = indices[tid * 3 + 1];
                        v2 = indices[tid * 3 + 2];
                    }
                    else {
                        v0 = tid * 3;
                        v1 = v0 + 1;
                        v2 = v0 + 2;
                    }

                    let lx = positions[v0 * 3];
                    let ly = positions[v0 * 3 + 1];
                    let lz = positions[v0 * 3 + 2] ?? 0.0;
                    const p0x = lx * m00 + ly * m01 + lz * m02 + m03 + cx;
                    const p0y = lx * m10 + ly * m11 + lz * m12 + m13 + cy;
                    const p0z = lx * m20 + ly * m21 + lz * m22 + m23 + cz;

                    lx = positions[v1 * 3];
                    ly = positions[v1 * 3 + 1];
                    lz = positions[v1 * 3 + 2] ?? 0.0;
                    const p1x = lx * m00 + ly * m01 + lz * m02 + m03 + cx;
                    const p1y = lx * m10 + ly * m11 + lz * m12 + m13 + cy;
                    const p1z = lx * m20 + ly * m21 + lz * m22 + m23 + cz;

                    lx = positions[v2 * 3];
                    ly = positions[v2 * 3 + 1];
                    lz = positions[v2 * 3 + 2] ?? 0.0;
                    const p2x = lx * m00 + ly * m01 + lz * m02 + m03 + cx;
                    const p2y = lx * m10 + ly * m11 + lz * m12 + m13 + cy;
                    const p2z = lx * m20 + ly * m21 + lz * m22 + m23 + cz;

                    const a1x = p1x - p0x, a1y = p1y - p0y, a1z = p1z - p0z;
                    const a2x = p2x - p0x, a2y = p2y - p0y, a2z = p2z - p0z;
                    const qx = rx - p0x, qy = ry - p0y, qz = rz - p0z;

                    // n = a1 x a2
                    const nx = a1y * a2z - a1z * a2y;
                    const ny = a1z * a2x - a1x * a2z;
                    const nz = a1x * a2y - a1y * a2x;

                    const d_n = dx * nx + dy * ny + dz * nz;

                    if ( d_n >= 0 ) {
                        continue;
                    }

                    const q_n = qx * nx + qy * ny + qz * nz;
                    const t = -q_n / d_n;

                    if ( t < info_tmin || t > info_tmax ) {
                        continue;
                    }

                    if ( t <= 0 || t >= limit ) {
                        continue;
                    }

                    const a1_a1 = a1x * a1x + a1y * a1y + a1z * a1z;
                    const a1_a2 = a1x * a2x + a1y * a2y + a1z * a2z;
                    const a2_a2 = a2x * a2x + a2y * a2y + a2z * a2z;

                    const ka = 1 / ( a1_a1 * a2_a2 - a1_a2 * a1_a2 );

                    // kq = q - d * (q . n) / (d . n)
                    const ks = q_n / d_n;
                    const kqx = qx - dx * ks;
                    const kqy = qy - dy * ks;
                    const kqz = qz - dz * ks;

                    const kc0 = a1x * kqx + a1y * kqy + a1z * kqz;
                    const kc1 = a2x * kqx + a2y * kqy + a2z * kqz;

                    const mu1 = ka * ( a2_a2 * kc0 + -a1_a2 * kc1 );
                    const mu2 = ka * ( -a1_a2 * kc0 + a1_a1 * kc1 );

                    if ( mu1 < 0 || mu2 < 0 || 1 - mu1 - mu2 < 0 ) {
                        continue;
                    }

                    if ( tmin > t ) {
                        if ( is_hidden && is_hidden( mesh, feature_ids ? feature_ids[v0] : 0, feature_ids ? feature_ids[v2] : 0 ) ) {
                            continue;
                        }
                        tmin = t;
                        pick_content = content;
                        hit_feature_ids = feature_ids;
                        hit_v0 = v0;
                        hit_v1 = v1;
                        hit_v2 = v2;
                    }
                }
            }
        }

        // 当たった三角形の 3 頂点の feature_id から単一値を決める (flat 補間ではないので
        // 境界三角形では頂点ごとに fid が異なり得る)。詳細は _majorityFeatureId 参照。
        let tile_feature_id: number | undefined = undefined;
        if ( pick_content && hit_feature_ids ) {
            tile_feature_id = _majorityFeatureId(
                hit_feature_ids[hit_v0], hit_feature_ids[hit_v1], hit_feature_ids[hit_v2] );
        }

        return { tmin: tmin, tile_feature_id: tile_feature_id, content: pick_content };
    }

}


/**
 * 当たった三角形の 3 頂点の feature_id から単一の feature_id を決める。
 *
 * 決定規則: 3 頂点が同じならその値。2 頂点が一致する (2:1) なら多数側。
 * 3 つとも異なるなら先頭頂点 (v0) の値を採る。
 */
function _majorityFeatureId( a: number, b: number, c: number ): number
{
    if ( a === b || a === c ) {
        return a;
    }
    if ( b === c ) {
        return b;
    }
    return a;
}


/**
 * schema が無い場合に schemaUri を読み込み tile.schema へ格納する。
 */
async function _loadSchemaUri( context: Tiles3DLoadContext, provider: Tiles3DProvider, tile: TileJson, signal: AbortSignal ): Promise<void>
{
    if ( tile.schema || !tile.schemaUri ) {
        return;
    }

    if ( !isAllowedContentUri( tile.schemaUri ) ) {
        context.log( new MaprayError( LogCode.REJECTED_URL,
            "Rejected schemaUri with a disallowed scheme: " + tile.schemaUri, { url: tile.schemaUri } ) );
        return;
    }

    try {
        const schema_json = await provider.requestContent( normalizeContentUri( tile.schemaUri ), "JSON", { signal } );
        if ( schema_json === null ) {
            // provider は中断とデータ無しの両方で null を返す。成功として扱うと、schemaUri の指す先が無いときに黙って進む
            if ( signal.aborted ) {
                return;
            }
            throw new MaprayError( LogCode.FETCH_ERROR, "the schemaUri was not found" );
        }
        if ( typeof schema_json === "object" && !( schema_json instanceof ArrayBuffer ) ) {
            tile.schema = schema_json as unknown as TileJson.TilesetSchema;
        }
    }
    catch ( error ) {
        // schema 無しでもタイルセットの読み込みは続ける (feature プロパティの取得は制限され得る)
        if ( !signal.aborted ) {
            context.log( new MaprayError( MaprayError.codeOf( error, error instanceof SyntaxError ? LogCode.PARSE_ERROR : LogCode.FETCH_ERROR ),
                "Failed to load schemaUri: " + MaprayError.messageOf( error ),
                { feature: "schema", url: tile.schemaUri } ) );
        }
    }
}



/**
 * tileset JSON のタイル `node` かその子孫のどれかが、content を持ちうるか
 *
 * 組み立てた木は、展開できない implicit tiling と深さの上限より先を捨てるので、JSON を見る。
 */
function _mayHaveContent( node: TileJson.Node ): boolean
{
    const stack = [ node ];
    for ( let top = stack.pop(); top; top = stack.pop() ) {
        if ( top.content || ( top.contents && top.contents.length > 0 ) ||
             top.implicitTiling || top.extensions?.["3DTILES_implicit_tiling"] ) {
            return true;
        }
        // push( ...children ) は、子が非常に多いと引数の数の上限で例外になる
        if ( Array.isArray( top.children ) ) {
            for ( const child of top.children ) {
                stack.push( child );
            }
        }
    }
    return false;
}



namespace TileTree {

/**
 * 三角形がスタイルで隠れているか
 *
 * 表示は flat 補間の feature_id で三角形を捨てる。flat の値を取るのが最初と最後のどちらの頂点かはデバイスで違うので、両方を渡す。
 * feature_id を持たないメッシュでは、どちらも 0。
 */
export type TriangleHiddenTest = ( mesh: Tiles3DNodeContent.TileMeshData, first_feature_id: number, last_feature_id: number ) => boolean;

} // namespace TileTree



export default TileTree;
