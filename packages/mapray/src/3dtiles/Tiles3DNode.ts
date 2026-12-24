import GeoMath, { GeoPoint, Matrix, Vector3, Vector4 } from "../GeoMath";
import { TileJson } from "./Tiles3DTypes";
import { resolveContentUri, ROOT_TILESET_BASE_URL } from "./ContentUri";
import { getItrf, itrfToGocs, TileBox } from "./TileGeometry";
import Ray from "../Ray";
import Tiles3DTile from "./Tiles3DTile";
import Tiles3DNodeContent from "./Tiles3DNodeContent";
import type { Tiles3DLoadScene } from "./Tiles3DLoadContext";
import { MaprayError, LogCode, markOnce } from "../MaprayError";
import Tiles3DTileset from "./Tiles3DTileset";
import Tiles3DMetadata from "./Tiles3DMetadata";
import Subtree from "./Subtree";


export class Tiles3DNode implements Tiles3DTile
{
    /** ルートからの深さ (0 = ルート) */
    private _depth: number;

    private _parent?: Tiles3DNode;

    private _children: Tiles3DNode[];

    private _geometric_error: number;

    private _refine: Tiles3DNode.TileRefine;

    private _bounding_box: Tiles3DNode.Box;

    private _touch_node_index: number;

    private _transform: Matrix;

    /** このノードの content の uri を解決する基準。直近の祖先の外部 tileset の URL ({@link Tiles3DNode.Option.relative_content_path}) */
    private _content_base_url: string;

    private _relative_content_path: boolean;

    private _implicit_tile_info?: Tiles3DNode.ImplicitTileInfo;

    private _tileset: Tiles3DTileset;

    private _scene: Tiles3DLoadScene;

    private _contents: Tiles3DNodeContent[];

    private _metadata?: Tiles3DMetadata;

    private _loaded_tileset_root: boolean;

    private _viewer_request_volume?: Tiles3DNode.RequestVolume;


    constructor( scene: Tiles3DLoadScene, tileset: Tiles3DTileset, tile_node: TileJson.Node, parent?: Tiles3DNode, options?: Tiles3DNode.Option )
    {
        this._tileset = tileset;
        this._scene = scene;
        this._parent = parent;
        this._touch_node_index = 0;
        this._depth = parent ? parent._depth + 1 : 0;

        this._transform = this._createTransform( tile_node, parent );
        const scene_transform = scene.getSceneTransform( GeoMath.createMatrix() );
        const node_transform = GeoMath.mul_AA( this._transform, scene_transform, GeoMath.createMatrix() );

        this._geometric_error = tile_node.geometricError ?? 0;

        const scale_x = GeoMath.length3( [node_transform[0], node_transform[1], node_transform[2]] );
        const scale_y = GeoMath.length3( [node_transform[4], node_transform[5], node_transform[6]] );
        const scale_z = GeoMath.length3( [node_transform[8], node_transform[9], node_transform[10]] );

        this._geometric_error *= Math.max( scale_x, scale_y, scale_z );

        this._refine = Tiles3DNode._normalizeRefine( tile_node.refine ) ?? parent?._refine ?? "REPLACE";
        this._bounding_box = this._createBoundingBox( tile_node.boundingVolume, this._transform, scene_transform );
        this._viewer_request_volume = Tiles3DNode.RequestVolume.create( tile_node.viewerRequestVolume, this._transform, scene_transform );

        this._loaded_tileset_root = false;
        this._contents = [];

        this._relative_content_path = options?.relative_content_path ?? false;
        this._content_base_url = this._relative_content_path && parent ? parent._getChildContentBaseUrl() : ROOT_TILESET_BASE_URL;

        // implicit tiling はルート tileset の root の implicitTiling だけを ImplicitTileTree が展開する。
        // それ以外で content を読むとテンプレート URI のまま取得してしまう。
        const implicit_tiling = Tiles3DNode._findImplicitTiling( tile_node );
        if ( implicit_tiling ) {
            this._logUnsupportedImplicitTiling( implicit_tiling, tile_node );
        }
        else {
            this._createContent( tile_node );
        }

        const metadata = tile_node.metadata;
        if ( metadata ) {
            this._metadata = tileset.createMetadata( metadata );
        }

        this._children = [];
        if ( tile_node.children && tile_node.children.length > 0 ) {
            // 深いネストでコンストラクタ再帰がスタック溢れするので、深さ上限で子の構築を打ち切る。
            if ( this._depth >= Tiles3DNode.MAX_NODE_DEPTH ) {
                this._logDepthLimit();
            }
            else {
                for ( const child of tile_node.children ) {
                    this._children.push( new Tiles3DNode( scene, tileset, child, this, options ) );
                }
            }
        }
    }


    getScene()
    {
        return this._scene;
    }


    get tileset(): Tiles3DTileset
    {
        return this._tileset;
    }


    /**
     * カメラが viewerRequestVolume の中にあるか。指定が無いタイルは常に真
     *
     * 仕様: 外にある間は content を要求せず、geometricError による細分もしない。
     *
     * @param camera_position  カメラの位置 (GOCS)
     * @internal
     */
    isInViewerRequestVolume( camera_position: Vector3 ): boolean
    {
        return this._viewer_request_volume?.contains( camera_position ) ?? true;
    }


    get parent(): Tiles3DNode | undefined
    {
        return this._parent;
    }


    get children(): Tiles3DNode[]
    {
        return this._children;
    }


    getGeometricError()
    {
        return this._geometric_error;
    }


    getBoundingBox()
    {
        return this._bounding_box;
    }


    /**
     * タイルの累積 transform を取得する。
     *
     * region の BoundingBox は絶対座標のため Box.getTransform() が単位行列でも、
     * コンテンツ (glb 等) はタイル transform 基準の局所座標のままなので、メッシュ化ではこちらを使う。
     */
    getTransform(): Matrix
    {
        return this._transform;
    }


    getRefine()
    {
        return this._refine;
    }


    get contents(): Tiles3DNodeContent[]
    {
        return this._contents;
    }


    get metadata(): Tiles3DMetadata | undefined
    {
        return this._metadata;
    }


    /**
     * このノードの content の uri を解決する基準の URL
     *
     * @see {@link resolveContentUri}
     */
    getContentBaseUrl(): string
    {
        return this._content_base_url;
    }


    getImplicitTileInfo()
    {
        return this._implicit_tile_info;
    }


    setImplicitTileInfo( info: Tiles3DNode.ImplicitTileInfo )
    {
        this._implicit_tile_info = info;
    }


    allContentLoaded()
    {
        return this._contents.find( ( content ) => {
            return content.getType() !== "NONE" && content.getStatus() !== "LOADED";
        } ) === undefined;
    }


    /**
     * 全 content の読込が終わったか (失敗も終わりに含める。{@link Tiles3DNodeContent.isSettled})。
     * 自身の content が失敗したノードでも子へ降りるための判定で、子の読込を待つ判定には {@link allContentLoaded} を使う
     */
    allContentSettled()
    {
        return this._contents.find( ( content ) => {
            return content.getType() !== "NONE" && !Tiles3DNodeContent.isSettled( content.getStatus() );
        } ) === undefined;
    }


    /**
     * content を持ち、そのすべての読込に失敗したか
     */
    hasOnlyFailedContent()
    {
        const contents = this._contents.filter( content => content.getType() !== "NONE" );
        return contents.length > 0 && contents.every( content => content.getStatus() === "FAILED" );
    }


    /**
     * 読み込み済みの splat を持つか
     * @internal
     */
    hasLoadedSplat()
    {
        return this._contents.some( content => content.getLoadedSplat() !== null );
    }


    hasValidContent()
    {
        return this._contents.some( content => content.getType() !== "NONE" );
    }


    hasJsonContent()
    {
        return this._hasContentOfType( "TILE" );
    }


    /**
     * 形式が取得後まで決まらない content ("UNKNOWN") を持つか
     */
    hasUnresolvedContent()
    {
        return this._hasContentOfType( "UNKNOWN" );
    }


    hasMeshContent()
    {
        return this._hasContentOfType( "MESH" );
    }


    private _hasContentOfType( type: Tiles3DNodeContent.Type ): boolean
    {
        return this._contents.some( content => content.getType() === type );
    }


    touchNode( frame_count: number )
    {
        this._touch_node_index = frame_count;
    }


    getTouchNodeIndex()
    {
        return this._touch_node_index;
    }


    /**
     * 子ノードを捨てる (キャッシュ削除)。捨てるのは読み直せる子 (外部 tileset の根と implicit の子) だけで、tileset JSON が children に直書きした子は glb を読み直しても戻らない。
     * 捨てた部分木の content を鍵にする feature-state も捨てる。残すと content と Batch Table / StructuralMetadata のデコード済み行が GC されず、ナビゲーションを続けるほど増える。
     */
    clearChildNode()
    {
        const kept: Tiles3DNode[] = [];

        for ( const child of this._children ) {
            if ( child._isReloadableRoot() ) {
                child._pruneFeatureStates();
                // 外部 tileset の根を外したら JSON を読み直させる。LOADED のままだと走査が子の無いノードとして降り、その枝が戻らない
                if ( child._loaded_tileset_root ) {
                    for ( const content of this._contents ) {
                        if ( content.getType() === "TILE" ) {
                            content.setStatus( "NONE" );
                        }
                    }
                }
            }
            else {
                child.clearChildNode();
                kept.push( child );
            }
        }

        this._children = kept;
    }


    /**
     * 外部タイルセット JSON の根として作られたことを記録する。
     *
     * @internal
     */
    markAsLoadedTilesetRoot(): void
    {
        this._loaded_tileset_root = true;
    }


    /** 親の content か subtree を読み直せば同じ部分木が戻るか。 */
    private _isReloadableRoot(): boolean
    {
        return this._loaded_tileset_root || this._implicit_tile_info !== undefined;
    }


    /** 自身と子孫の content の feature-state をシーンから外す。 */
    private _pruneFeatureStates()
    {
        for ( const content of this._contents ) {
            this._scene.pruneFeatureStates( content );
        }
        for ( const child of this._children ) {
            child._pruneFeatureStates();
        }
    }


    /**
     * ノードが持つBoundingBoxと交差判定
     * @returns 交差情報 交差しない場合は null を返す
     */
    getRayIntersection( ray: Ray, limit: number ): Tiles3DNode.IntersectionInfo | null
    {
        const size = this._bounding_box.getSize();
        const aabb_min = GeoMath.scale3( -0.5, size, GeoMath.createVector3() );
        const aabb_max = GeoMath.scale3( 0.5, size, GeoMath.createVector3() );

        const mat = this._bounding_box.getAxisMatrix( true, GeoMath.createMatrix() );

        const inverse_mat = GeoMath.inverse_A( mat, GeoMath.createMatrix() );

        const local_ray = new Ray();
        local_ray.position = GeoMath.transformPosition_A( inverse_mat, ray.position, GeoMath.createVector3() );
        local_ray.direction = GeoMath.normalize3( GeoMath.transformDirection_A( inverse_mat, ray.direction, GeoMath.createVector3() ), GeoMath.createVector3() );

        let tmin = -limit;
        let tmax = limit;

        const inv_dir = GeoMath.createVector3();
        inv_dir[0] = 1 / local_ray.direction[0];
        inv_dir[1] = 1 / local_ray.direction[1];
        inv_dir[2] = 1 / local_ray.direction[2];

        for ( let i = 0; i < 3; ++i ) {
            let t0: number;
            let t1: number;

            if ( inv_dir[i] >= 0 ) {
                t0 = ( aabb_min[i] - local_ray.position[i] ) * inv_dir[i];
                t1 = ( aabb_max[i] - local_ray.position[i] ) * inv_dir[i];
            }
            else {
                t0 = ( aabb_max[i] - local_ray.position[i] ) * inv_dir[i];
                t1 = ( aabb_min[i] - local_ray.position[i] ) * inv_dir[i];
            }

            if ( ( tmin > t1 ) || ( t0 > tmax ) ) {
                return null;
            }

            if ( t0 > tmin ) {
                tmin = t0;
            }

            if ( t1 < tmax ) {
                tmax = t1;
            }
        }

        if ( tmax < 0 ) {
            return null;
        }

        if ( tmin > limit ) {
            return null;
        }

        return { tmin: tmin, tmax: tmax, node: this };
    }


    private _createContent( node: TileJson.Node )
    {
        for ( const content of node.content ? [ node.content ] : node.contents ?? [] ) {
            const node_content = new Tiles3DNodeContent( this, content );
            this._contents.push( node_content );

            this._setGroupMetadata( content, node_content );
        }
    }


    private _setGroupMetadata( content_json: TileJson.Content, content: Tiles3DNodeContent )
    {
        const group_index = content_json.group;
        if ( group_index !== undefined ) {
            content.setGroupMetadata( this._tileset.getGroupMetadata( group_index ) );
        }
    }


    /**
     * content の種別が後から TILE に確定したとき、子孫の content の基準を作り直す
     * @internal
     */
    updateChildContentBaseUrl()
    {
        const base_url = this._getChildContentBaseUrl();

        for ( const child of this._children ) {
            if ( child._relative_content_path ) {
                child._content_base_url = base_url;
                child.updateChildContentBaseUrl();
            }
        }
    }


    /**
     * 子の content の基準。外部 tileset を content に持つなら、その中の uri はその tileset の URL が基準になる
     */
    private _getChildContentBaseUrl(): string
    {
        const tile_content = this._contents.find( content => content.getType() === "TILE" );
        return tile_content ? resolveContentUri( this._content_base_url, tile_content.uri ) : this._content_base_url;
    }


    /**
     * 3D Tiles の BoundingVolume から Box を作成
     *
     * box/region/sphere 以外（S2 等）や欠落時は EmptyBox を返し、後段の TypeError を防ぐ。
     */
    private _createBoundingBox( bounding_volume: TileJson.BoundingVolume | undefined, transform: Matrix, scene_transform: Matrix )
    {
        if ( bounding_volume?.box ) {
            return new Tiles3DNode.Box( TileBox.fromArray( bounding_volume.box ), transform, scene_transform );
        }
        else if ( bounding_volume?.region ) {
            // region は仕様上 tile transform を受けない絶対座標。
            // scene_transform だけはメッシュと同じ「tile 局所右乗算」になるよう共役で world へ写す。
            return this._convertRegionBoundingVolume( bounding_volume.region, transform, scene_transform );
        }
        else if ( bounding_volume?.sphere ) {
            return this._convertSphereBoundingVolume( bounding_volume.sphere, transform, scene_transform );
        }

        // EmptyBox は常に不可視なので、このタイルは恒久的に出ない。
        // 黙って消すとアプリ側が「タイルセットが空」と区別できない。
        this._logUnsupportedBoundingVolume( bounding_volume );

        return new Tiles3DNode.EmptyBox();
    }


    /**
     * 非対応 boundingVolume で恒久非表示になることをログに出す。
     */
    private _logUnsupportedBoundingVolume( bounding_volume: TileJson.BoundingVolume | undefined ): void
    {
        // S2 の tileset は全ノードが該当するので、ノードごとに出すとタイル数だけ同じログが出る。拡張の種類にかかわらず scene につき 1 回
        if ( !markOnce( this._scene, "unsupported boundingVolume" ) ) {
            return;
        }

        const found = bounding_volume ? Object.keys( bounding_volume ).join( ", " ) : "none";
        const volume_extensions = ( bounding_volume as { extensions?: object } | undefined )?.extensions;
        const extensions = volume_extensions ? Object.keys( volume_extensions ) : [];

        this._scene.log( new MaprayError( LogCode.PARSE_ERROR,
            "Tiles are permanently hidden: boundingVolume must be box, region or sphere (found: " + found + ")",
            { feature: extensions.length !== 0 ? extensions.join( ", " ) : undefined } ) );
    }


    /**
     * 深さ上限でツリー構築を打ち切ったことをログに出す。
     */
    private _logDepthLimit(): void
    {
        this._scene.log( new MaprayError( LogCode.EXCEEDED_LIMIT,
            "Tile tree truncated at depth " + Tiles3DNode.MAX_NODE_DEPTH + ": deeper children are not loaded" ) );
    }


    /**
     * 展開しない implicit tiling をログに出す。content は読まず bounding volume だけのタイルとして扱う。
     */
    private _logUnsupportedImplicitTiling( feature: string, tile_node: TileJson.Node ): void
    {
        // url はタイルを見分けるための未展開のテンプレート (取得はしない)
        const template = tile_node.content?.uri ?? tile_node.contents?.[0]?.uri ?? Tiles3DNode._subtreesUri( tile_node );
        const url = template ? resolveContentUri( this._content_base_url, template ) : undefined;

        const where = feature === "implicitTiling" ? " outside the root tile of a 3D Tiles 1.1 root tileset" : "";
        this._scene.log( new MaprayError( LogCode.UNSUPPORTED_FEATURE,
            "Unsupported feature: " + feature + where + "; the tile content is not loaded" + ( url ? ": " + url : "" ),
            { feature, url } ) );
    }


    /**
     * このノードで展開できない implicit tiling の指定
     *
     * @returns 1.1 の `implicitTiling` なら "implicitTiling"、1.0 の拡張なら "3DTILES_implicit_tiling"、無ければ undefined
     */
    private static _findImplicitTiling( tile_node: TileJson.Node ): string | undefined
    {
        if ( tile_node.implicitTiling ) {
            return "implicitTiling";
        }
        if ( tile_node.extensions?.["3DTILES_implicit_tiling"] ) {
            return "3DTILES_implicit_tiling";
        }
        return undefined;
    }


    private static _subtreesUri( tile_node: TileJson.Node ): string | undefined
    {
        const extension = tile_node.extensions?.["3DTILES_implicit_tiling"] as { subtrees?: { uri?: unknown } } | undefined;
        const uri = tile_node.implicitTiling?.subtrees?.uri ?? extension?.subtrees?.uri;
        return typeof uri === "string" ? uri : undefined;
    }


    /**
     * refine を ADD/REPLACE に正規化する。pre-1.0 の小文字は大文字にして受け付け、未知値は親から継承する。
     */
    private static _normalizeRefine( refine: string | undefined ): Tiles3DNode.TileRefine | undefined
    {
        if ( refine === undefined ) {
            return undefined;
        }

        const upper = refine.toUpperCase();
        if ( upper === "ADD" || upper === "REPLACE" ) {
            return upper;
        }

        return undefined;
    }


    /**
     * 3D Tiles の region から Box を作成
     *
     * region 自体には tile transform を掛けない (3D Tiles 仕様)。
     * scene_transform は `tile * scene * inv(tile)` として world へ写し、
     * box/mesh の `tile * scene` 右乗算と同じ向きに動かす。
     */
    private _convertRegionBoundingVolume( region: number[], tile_transform: Matrix, scene_transform: Matrix )
    {
        const world_scene = _sceneTransformAsWorld( tile_transform, scene_transform );

        return new Tiles3DNode.Box( TileBox.fromRegion( region ), undefined, world_scene );
    }


    private _convertSphereBoundingVolume( sphere: number[], transform: Matrix, scene_transform: Matrix )
    {
        return new Tiles3DNode.Box( TileBox.fromSphere( sphere ), transform, scene_transform );
    }


    private _createTransform( tile_node: TileJson.Node, parent?: Tiles3DNode ): Matrix
    {
        // tile_node.transform は JSON の配列なのでコピーして使う。書き戻すと再構築で親が二重に掛かる。
        const transform = tile_node.transform
            ? GeoMath.createMatrix( tile_node.transform as Matrix )
            : GeoMath.setIdentity( GeoMath.createMatrix() );

        if ( !parent ) {
            return transform;
        }

        return GeoMath.mul_AA( parent._transform, transform, transform );
    }

}



/**
 * tile 局所の scene_transform を world 作用へ共役変換する。
 * `tile * scene * inv(tile)`。tile / scene が単位なら入力をそのまま返す。
 */
function _sceneTransformAsWorld( tile_transform: Matrix, scene_transform: Matrix ): Matrix
{
    if ( _isIdentityMatrix( scene_transform ) ) {
        return scene_transform;
    }
    if ( _isIdentityMatrix( tile_transform ) ) {
        return scene_transform;
    }

    const inv_tile = GeoMath.inverse_A( tile_transform, GeoMath.createMatrix() );
    const scene_inv_tile = GeoMath.mul_AA( scene_transform, inv_tile, GeoMath.createMatrix() );
    return GeoMath.mul_AA( tile_transform, scene_inv_tile, GeoMath.createMatrix() );
}


function _isIdentityMatrix( m: Matrix ): boolean
{
    return (
        m[0] === 1 && m[1] === 0 && m[2] === 0 && m[3] === 0 &&
        m[4] === 0 && m[5] === 1 && m[6] === 0 && m[7] === 0 &&
        m[8] === 0 && m[9] === 0 && m[10] === 1 && m[11] === 0 &&
        m[12] === 0 && m[13] === 0 && m[14] === 0 && m[15] === 1
    );
}



export class Tiles3DEmptyNode {
    public node: Tiles3DNode;

    public post_render_node: Tiles3DNode;

    constructor( node: Tiles3DNode, post_render_node: Tiles3DNode )
    {
        this.node = node;
        this.post_render_node = post_render_node;
    }
}



export namespace Tiles3DNode {



export type TileRefine = "REPLACE" | "ADD";


/**
 * ノードツリーの最大深さ。
 *
 * 実在するタイルセットの深さは高々数十段。これを超えるのは壊れた JSON か
 * 悪意ある入力なので、構築時に打ち切ってスタック溢れを防ぐ。
 */
export const MAX_NODE_DEPTH = 512;



export interface Option {
    relative_content_path?: boolean;
}



export interface IntersectionInfo {
    tmin: number;

    tmax: number;

    node: Tiles3DNode;
}



export interface ImplicitTileInfo {
    level: number;

    /** この tile を含む subtree への参照。剪定後に再取得なしで子を作り直すのに使う */
    subtree: Subtree;

    /** tileset root を基準にしたグローバル座標 (bbox 配置・content/subtree URI に使う) */
    coords: Subtree.Coords;

    /** 属する subtree に対して局所な Morton index (subtree 境界ごとに 0 から数え直す) */
    morton_index: number;

    /**
     * この subtree の最深段でのみ非空: さらに先にある子 subtree の局所 Morton index。
     * requestSubtree が消費しても消さない (剪定後に再要求できる不変の境界情報)
     */
    subtree_indices: number[];

    /** availability 上、子を持ちうるか (剪定後に再構築する価値があるかのキャッシュ) */
    expandable: boolean;

    /** subtree_indices への要求が進行中か。多重要求を防ぐための一時状態 (subtree_indices 自体とは別に持つ) */
    requesting?: boolean;

    /** 子 subtree を取得できなかった場所の代わりのノードか。content も子も持たず、親が穴埋めする。剪定で親の子と一緒に外れ、次に要求するとき取り直す */
    unavailable?: boolean;
}




// Box.getDistance() 用スクラッチバッファ (毎フレーム大量に呼ばれるため使い回す)
const DIST_ACC_SCRATCH = GeoMath.createVector3();
const DIST_POS_SCRATCH = GeoMath.createVector3();
const DIST_NORM_SCRATCH = GeoMath.createVector3();
const DIST_SCALED_SCRATCH = GeoMath.createVector3();
const DIST_OFF_SCRATCH = GeoMath.createVector3();


export class Box {

    private readonly _center: Vector3;

    /**
     * 中心からxyz方向へのベクトル
     */
    private readonly _half_vec: Vector3[];

    private readonly _box_size: Vector3;

    private readonly _transform: Matrix;


    /**
     * @param volume  タイル局所の box (region は ITRF)
     * @param transform  タイルの累積 transform ({@link getTransform})
     * @param scene_transform  シーンの transform。transform の右から掛ける
     */
    constructor( volume: TileBox, transform?: Matrix, scene_transform?: Matrix )
    {
        this._transform = transform ?? GeoMath.setIdentity( GeoMath.createMatrix() );

        const node_transform = GeoMath.mul_AA( this._transform, scene_transform ?? GeoMath.setIdentity( GeoMath.createMatrix() ), GeoMath.createMatrix() );
        const itrf_box = volume.transform( node_transform );
        const itrf_center = itrf_box.center;

        let gocs_center: Vector3 = [0, 0, 0];
        if ( itrf_center[0] != 0 || itrf_center[1] != 0 || itrf_center[2] != 0 ) {
            gocs_center = itrfToGocs( itrf_center );
        }

        this._half_vec = itrf_box.half_axes.map( axis => {
            const gocs_pos = itrfToGocs( GeoMath.add3( itrf_center, axis, GeoMath.createVector3() ) );
            return GeoMath.sub3( gocs_pos, gocs_center, GeoMath.createVector3() );
        } );

        this._center = gocs_center;
        this._box_size = [GeoMath.length3( this._half_vec[0] ) * 2, GeoMath.length3( this._half_vec[1] ) * 2, GeoMath.length3( this._half_vec[2] ) * 2];
    }


    /**
     * 中心座標を取得
     *
     * 返却値は内部バッファのため、内容を変更してはならない。
     */
    getCenter(): Vector3
    {
        return this._center;
    }


    getSize(): Vector3
    {
        return this._box_size;
    }


    getHalfVec(): Vector3[]
    {
        return this._half_vec;
    }


    getTransform(): Matrix
    {
        return this._transform;
    }


    /**
     * 3 軸を列、中心 (オフセット適用済み) を平行移動に持つ行列
     *
     * @param normalize  軸を単位ベクトルにするか (false なら中心から面までのベクトル)
     */
    getAxisMatrix( normalize: boolean, dst: Matrix ): Matrix
    {
        GeoMath.setIdentity( dst );
        for ( let i = 0; i < 3; ++i ) {
            const axis = normalize ? GeoMath.normalize3( this._half_vec[i], GeoMath.createVector3() ) : this._half_vec[i];
            dst[i * 4]     = axis[0];
            dst[i * 4 + 1] = axis[1];
            dst[i * 4 + 2] = axis[2];
        }

        const center = this.getCenter();
        dst[12] = center[0];
        dst[13] = center[1];
        dst[14] = center[2];

        return dst;
    }


    isVisible( clip_planes: Vector4[] ): boolean
    {
        const hv0 = this._half_vec[0];
        const hv1 = this._half_vec[1];
        const hv2 = this._half_vec[2];
        const center = this._center;

        for ( const plane of clip_planes ) {
            const nx = plane[0];
            const ny = plane[1];
            const nz = plane[2];

            let r = Math.abs( nx * hv0[0] + ny * hv0[1] + nz * hv0[2] );
            r += Math.abs( nx * hv1[0] + ny * hv1[1] + nz * hv1[2] );
            r += Math.abs( nx * hv2[0] + ny * hv2[1] + nz * hv2[2] );

            const distance = nx * center[0] + ny * center[1] + nz * center[2] + plane[3];

            if ( distance <= -r ) {
                return false;
            }
        }

        return true;
    }


    getGOCSMatrix(): Matrix
    {
        const matrix = GeoMath.createMatrix();

        matrix[0] = this._box_size[0];
        matrix[5] = this._box_size[1];
        matrix[10] = this._box_size[2];

        const center = GeoMath.createVector3( this.getCenter() );
        GeoMath.sub3( center, this._half_vec[0], center );
        GeoMath.sub3( center, this._half_vec[1], center );
        GeoMath.sub3( center, this._half_vec[2], center );

        matrix[12] = center[0];
        matrix[13] = center[1];
        matrix[14] = center[2];

        matrix[15] = 1;

        return matrix;
    }


    /**
     * 頂点 (getGOCSMatrix の逆で正規化した座標) から、箱の空間 (原点は箱の中心、軸は 3 つの半軸の向き、m) への行列
     *
     * 長さ 0 の半軸 (厚みの無い箱) の向きは、残りの 2 軸の外積で補う。
     */
    getTileMatrix( dst: Matrix ): Matrix
    {
        const axes = this._half_vec.map( v => {
            const length = GeoMath.length3( v );
            return length > 0 ? GeoMath.scale3( 1 / length, v, GeoMath.createVector3() ) : undefined;
        } );
        for ( let i = 0; i < 3; ++i ) {
            const a = axes[( i + 1 ) % 3], b = axes[( i + 2 ) % 3];
            if ( !axes[i] && a && b ) {
                axes[i] = GeoMath.normalize3( GeoMath.cross3( a, b, GeoMath.createVector3() ), GeoMath.createVector3() );
            }
        }
        const tile_to_gocs = GeoMath.setIdentity( GeoMath.createMatrix() );
        for ( let i = 0; i < 3; ++i ) {
            const axis = axes[i] ?? [ i === 0 ? 1 : 0, i === 1 ? 1 : 0, i === 2 ? 1 : 0 ];
            tile_to_gocs[i * 4]     = axis[0];
            tile_to_gocs[i * 4 + 1] = axis[1];
            tile_to_gocs[i * 4 + 2] = axis[2];
        }
        tile_to_gocs[12] = this._center[0];
        tile_to_gocs[13] = this._center[1];
        tile_to_gocs[14] = this._center[2];
        const gocs_to_tile = GeoMath.inverse_A( tile_to_gocs, GeoMath.createMatrix() );
        return GeoMath.mul_AA( gocs_to_tile, this.getGOCSMatrix(), dst );
    }


    getDistance( target: Vector3 ): number
    {
        const vec = DIST_ACC_SCRATCH;
        vec[0] = 0;
        vec[1] = 0;
        vec[2] = 0;

        const pos = GeoMath.sub3( target, this._center, DIST_POS_SCRATCH );

        let axis_count = 0;
        let axis_a: Vector3 | undefined;
        let axis_b: Vector3 | undefined;
        for ( const half_vec of this._half_vec ) {
            const len = GeoMath.length3( half_vec );
            if ( len <= 0 ) {
                continue;
            }
            ++axis_count;
            if ( axis_a ) {
                axis_b = half_vec;
            }
            else {
                axis_a = half_vec;
            }

            const norm_vec = GeoMath.normalize3( half_vec, DIST_NORM_SCRATCH );
            const s = Math.abs( GeoMath.dot3( pos, norm_vec ) / len );
            if ( s > 1 ) {
                GeoMath.add3( vec, GeoMath.scale3( ( 1 - s ) * len, norm_vec, DIST_SCALED_SCRATCH ), vec );
            }
        }

        // 長さ 0 の軸 (平らな box の法線) 方向の距離は上の和に出ないので、残りの軸が張る空間の外の成分を足す。
        // 3 軸そろうときは足さない (GOCS の半軸はわずかに直交しないので、残差を取ると面上でも 0 にならない)
        if ( axis_count < 3 ) {
            const off = GeoMath.sub3( target, this._center, DIST_OFF_SCRATCH );
            if ( axis_a && axis_b ) {
                const normal = GeoMath.normalize3( GeoMath.cross3( axis_a, axis_b, DIST_NORM_SCRATCH ), DIST_NORM_SCRATCH );
                GeoMath.scale3( GeoMath.dot3( pos, normal ), normal, off );
            }
            else if ( axis_a ) {
                const dir = GeoMath.normalize3( axis_a, DIST_NORM_SCRATCH );
                GeoMath.sub3( off, GeoMath.scale3( GeoMath.dot3( pos, dir ), dir, DIST_SCALED_SCRATCH ), off );
            }
            GeoMath.add3( vec, off, vec );
        }

        return GeoMath.length3( vec );
    }
}


/**
 * viewerRequestVolume の内外判定
 *
 * boundingVolume と同じく box / sphere は tile transform を受け、region は絶対座標のまま扱う。
 */
export class RequestVolume {

    /** ITRF からタイル局所の box / sphere の単位座標 ([-1, 1]^3 または単位球) への変換 */
    private readonly _itrf_to_unit?: Matrix;

    private readonly _is_sphere: boolean;

    /** west, south, east, north, 下端, 上端 (radian と m)。日付変更線をまたぐなら east は west より小さい */
    private readonly _region?: number[];

    /** ITRF から region の座標への変換 (scene_transform の逆)。単位行列なら undefined */
    private readonly _itrf_to_region?: Matrix;


    private constructor( is_sphere: boolean, itrf_to_unit?: Matrix, region?: number[], itrf_to_region?: Matrix )
    {
        this._is_sphere = is_sphere;
        this._itrf_to_unit = itrf_to_unit;
        this._region = region;
        this._itrf_to_region = itrf_to_region;
    }


    /**
     * @param volume  tile の viewerRequestVolume
     * @param transform  タイルの累積 transform
     * @param scene_transform  シーンの transform
     * @returns box / region / sphere のどれも無ければ undefined (要求を制限しない)
     */
    static create( volume: TileJson.BoundingVolume | undefined, transform: Matrix, scene_transform: Matrix ): RequestVolume | undefined
    {
        if ( volume?.box || volume?.sphere ) {
            const is_sphere = !volume.box;
            const tile_box = volume.box ? TileBox.fromArray( volume.box ) : TileBox.fromSphere( volume.sphere as number[] );
            const unit_to_local = GeoMath.setIdentity( GeoMath.createMatrix() );
            for ( let i = 0; i < 3; ++i ) {
                unit_to_local[i * 4]     = tile_box.half_axes[i][0];
                unit_to_local[i * 4 + 1] = tile_box.half_axes[i][1];
                unit_to_local[i * 4 + 2] = tile_box.half_axes[i][2];
                unit_to_local[12 + i]    = tile_box.center[i];
            }
            const node_transform = GeoMath.mul_AA( transform, scene_transform, GeoMath.createMatrix() );
            const unit_to_itrf = GeoMath.mul_AA( node_transform, unit_to_local, GeoMath.createMatrix() );
            return new RequestVolume( is_sphere, GeoMath.inverse_A( unit_to_itrf, GeoMath.createMatrix() ) );
        }

        if ( volume?.region ) {
            const region = volume.region.slice();
            if ( region[2] < region[0] ) {
                region[2] += 2 * Math.PI;
            }
            const world_scene = _sceneTransformAsWorld( transform, scene_transform );
            const itrf_to_region = _isIdentityMatrix( world_scene ) ? undefined : GeoMath.inverse_A( world_scene, GeoMath.createMatrix() );
            return new RequestVolume( false, undefined, region, itrf_to_region );
        }

        return undefined;
    }


    /**
     * @param position  判定する位置 (GOCS)
     */
    contains( position: Vector3 ): boolean
    {
        const point = new GeoPoint().setFromGocs( position );

        if ( this._itrf_to_unit ) {
            const unit = GeoMath.transformPosition_A( this._itrf_to_unit, getItrf( point ), GeoMath.createVector3() );
            if ( this._is_sphere ) {
                return GeoMath.dot3( unit, unit ) <= 1;
            }
            return Math.abs( unit[0] ) <= 1 && Math.abs( unit[1] ) <= 1 && Math.abs( unit[2] ) <= 1;
        }

        const region = this._region as number[];
        if ( this._itrf_to_region ) {
            const itrf = GeoMath.transformPosition_A( this._itrf_to_region, getItrf( point ), GeoMath.createVector3() );
            point.setFromGocs( itrfToGocs( itrf ) );
        }

        let longitude = point.longitude * GeoMath.DEGREE;
        if ( longitude < region[0] ) {
            longitude += 2 * Math.PI;
        }
        const latitude = point.latitude * GeoMath.DEGREE;
        return (
            longitude <= region[2] &&
            latitude >= region[1] && latitude <= region[3] &&
            point.altitude >= region[4] && point.altitude <= region[5]
        );
    }
}


/**
 * 未対応 / 欠落 boundingVolume 用。常に非可視で後段の TypeError を防ぐ。
 */
export class EmptyBox extends Box {

    constructor()
    {
        super( TileBox.fromArray( [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] ) );
    }


    override isVisible( _clip_planes: Vector4[] ): boolean
    {
        return false;
    }
}



} // namespace Tiles3DNode



export default Tiles3DNode;
