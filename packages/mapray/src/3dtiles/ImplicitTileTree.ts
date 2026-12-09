import GeoMath, { Matrix } from "../GeoMath";
import { TileJson } from "./Tiles3DTypes";
import Tiles3DNode from "./Tiles3DNode";
import Tiles3DProvider from "./Tiles3DProvider";
import type { Tiles3DLoadScene } from "./Tiles3DLoadContext";
import { MaprayError, LogCode, LogLevel } from "../MaprayError";
import Tiles3DTileset from "./Tiles3DTileset";
import Subtree from "./Subtree";
import { expandTemplateUri } from "./ContentUri";
import { TileBox, implicitCellOf } from "./TileGeometry";


/**
 * 1 つの subtree から一度に作るノード数の上限。
 *
 * `subtreeLevels` はリモートの tileset.json 由来で、ノード数は
 * `child_max_count ^ subtreeLevels` で増える。上限が無いと悪意ある値
 * (あるいは単に大きすぎる値) で {@link ImplicitTileTree._createNodeTree} の
 * 同期ループがタブごと固まる。
 *
 * 実データの範囲 (QUADTREE で subtreeLevels 10、OCTREE で 7) は収まる。
 */
const MAX_SUBTREE_NODES = 500000;


/**
 * morton index に使えるビット数。
 *
 * morton index は `<<` で 1 段ずつ組み立てるので 32bit 符号付きに収まらないと
 * 別のタイルを指す値へ化ける。最深段で `bit_shift * (subtreeLevels - 1)` ビット使う。
 */
const MAX_MORTON_BITS = 31;


/**
 * 3D Tiles 1.1 ImplicitTiling 管理クラス
 */
class ImplicitTileTree {

    private _provider: Tiles3DProvider;

    private _scene: Tiles3DLoadScene;

    private _tileset: Tiles3DTileset;

    private _root_json: TileJson;

    /** 子の box を分割する元。タイル局所 (Tiles3DNode がタイル transform を掛ける) */
    private _root_box!: TileBox;

    /** root が region のときの範囲 (radian、antimeridian 跨ぎは east に 2π 足して連続化) */
    private _root_region?: number[];

    private _content_uri!: string;

    private _subtree!: Subtree;

    private _root_node: Tiles3DNode | undefined;

    /** subtree リクエストの中断信号 (シーン破棄で発火する) */
    private _signal?: AbortSignal;


    constructor( scene: Tiles3DLoadScene, tileset: Tiles3DTileset, root_json: TileJson, signal?: AbortSignal )
    {
        this._scene = scene;
        this._tileset = tileset;
        this._provider = scene.provider;
        this._root_json = root_json;
        this._signal = signal;
    }


    /**
     * @returns ルートノード
     */
    createTree(): Promise<Tiles3DNode | undefined>
    {
        return new Promise( ( resolve ) => {
            const json = this._root_json.root;
            if ( !json.implicitTiling ) {
                // implicitTiling を持たない root はこのクラスの対象外
                resolve( undefined );
                return;
            }

            // geometricError: 0 は仕様上正当な値 (それ以上細分しないタイル) なので、未定義だけを弾く。
            if ( json.geometricError === undefined ) {
                this._scene.log( new MaprayError( LogCode.PARSE_ERROR,
                    "Implicit tiling not loaded: root tile has no geometricError", { level: LogLevel.ERROR } ) );
                resolve( undefined );
                return;
            }

            // content テンプレートが無い implicit タイルセットは仕様上あり得る
            // (bounding volume だけの骨組み)。細分はできるので木は作る。
            this._content_uri = json.content?.uri ?? "";

            if ( json.contents && json.contents.length > 0 ) {
                this._scene.log( new MaprayError( LogCode.UNSUPPORTED_FEATURE,
                    "Unsupported feature: implicitTiling contents (multiple contents); the contents templates are not loaded",
                    { feature: "implicitTiling contents" } ) );
            }

            // tile transform / scene_transform はどちらも Tiles3DNode 側が
            // 1 回だけ掛ける。ここで掛けると root box JSON 経由で二重適用になる。
            const transform: Matrix = json.transform
                ? GeoMath.createMatrix( json.transform as Matrix )
                : GeoMath.setIdentity( GeoMath.createMatrix() );

            const root_box = this._createRootBox( json.boundingVolume, transform );
            if ( !root_box ) {
                // box/region/sphere 以外は非対応 (S2 等)
                this._scene.log( new MaprayError( LogCode.PARSE_ERROR,
                    "Implicit tiling not loaded: unsupported root boundingVolume (box / region / sphere only)", { level: LogLevel.ERROR } ) );
                resolve( undefined );
                return;
            }

            this._root_box = root_box;

            const region = json.boundingVolume.region;
            if ( region ) {
                this._root_region = region.slice();
                if ( this._root_region[2] < this._root_region[0] ) {
                    this._root_region[2] += 2 * Math.PI;
                }
            }

            let root_coords;
            if ( json.implicitTiling.subdivisionScheme === "OCTREE" ) {
                root_coords = { x: 0, y: 0, z: 0 };
            }
            else {
                root_coords = { x: 0, y: 0 };
            }

            this._subtree = new Subtree( this._provider, json.implicitTiling, 0, root_coords, 0, this._signal );

            // subtreeLevels は root を作る前に検証する。後で拒否すると root だけ読み込まれて描かれてしまう。
            const subtree = this._subtree;
            if ( !this._isExpandableSubtree( subtree.getSubtreeLevels(), subtree.getChildNodeMaxCount(), subtree.getMortonIndexBitShiftNum() ) ) {
                resolve( undefined );
                return;
            }

            this._subtree.requestSubtree( 0, root_coords ).then( ( loaded ) => {
                // シーンを外した後は木を作らず、中断による失敗もログに出さない
                if ( this._signal?.aborted ) {
                    resolve( undefined );
                    return;
                }

                if ( !loaded ) {
                    // 取得に失敗した subtree には availability が無いので、木を作らずログに出す。
                    // provider が null を返した (返すデータが無い) ときは、木を作らずログにも出さない
                    const error = this._subtree.getLastError();
                    if ( error === undefined ) {
                        resolve( undefined );
                        return;
                    }
                    this._scene.log( new MaprayError( MaprayError.codeOf( error, LogCode.FETCH_ERROR ),
                        "Failed to load implicit tiling root subtree: " + MaprayError.messageOf( error ),
                        { feature: "subtree", level: LogLevel.ERROR } ) );
                    resolve( undefined );
                    return;
                }

                const root_node_json = this._createRootNode();

                const root_node = this._createImplicitNode( root_node_json, undefined, 0, this._subtree, root_coords, 0 );
                const root_info = root_node.getImplicitTileInfo() as Tiles3DNode.ImplicitTileInfo;

                this._root_node = root_node;

                this._createNodeTree( root_node, this._subtree );
                root_info.expandable = root_node.children.length > 0 || root_info.subtree_indices.length > 0;

                resolve( root_node );
            } )
            .catch( ( error ) => {
                if ( this._signal?.aborted ) {
                    resolve( undefined );
                    return;
                }

                this._scene.log( new MaprayError( MaprayError.codeOf( error, LogCode.FETCH_ERROR ),
                    "Failed to load implicit tiling root subtree: " + MaprayError.messageOf( error ),
                    { feature: "subtree", level: LogLevel.ERROR } ) );
                resolve( undefined );
            } );
        } );
    }


    getRootNode()
    {
        if ( !this._root_node ) {
            return undefined;
        }

        return this._root_node;
    }


    /**
     * subtree キャッシュを解放する。
     *
     * シーン破棄から呼ばれる。呼ばないと subtree の availability バイト列が
     * シーンの寿命を越えて残る。
     * @internal
     */
    dispose(): void
    {
        if ( this._subtree ) {
            this._subtree.dispose();
        }
        this._root_node = undefined;
    }


    /**
     * 子を持たないノードの子を (再) 構築する。
     * 剪定後の再訪では、境界ノード (`subtree_indices` が非空) は子 subtree を要求し直し、中間ノードは `info.subtree` に availability が残っているので {@link _createNodeTree} を再実行するだけでよい。
     */
    requestSubtree( node: Tiles3DNode )
    {
        const info = node.getImplicitTileInfo();
        if ( !info || node.children.length !== 0 || info.requesting ) {
            return;
        }

        if ( info.subtree_indices.length > 0 ) {
            this._requestChildSubtrees( node, info );
            return;
        }

        if ( info.expandable ) {
            this._createNodeTree( node, info.subtree );
        }
    }


    /**
     * 境界ノードが持つ `subtree_indices` の子 subtree をすべて要求する。
     * 子はすべてそろってから足す。走査は今ある子を全部の子として扱うので、届いた子から足すと、届いていない子の場所が穴になる。
     */
    private _requestChildSubtrees( node: Tiles3DNode, info: Tiles3DNode.ImplicitTileInfo )
    {
        const subtree = info.subtree;
        const shift_num = subtree.getMortonIndexBitShiftNum();
        const is_octree = subtree.getSubdivisionScheme() === "OCTREE";
        const level = info.level + 1;

        const pending: Array<Promise<Tiles3DNode | undefined>> = [];

        for ( let i = 0; i < subtree.getChildNodeMaxCount(); ++i ) {
            const morton_index = ( info.morton_index << shift_num ) | i;

            if ( !info.subtree_indices.includes( morton_index ) ) {
                continue;
            }

            const coords = this._childCoords( info.coords, i, is_octree );

            pending.push(
                subtree.addChildSubtree( level, coords ).then( ( result ) => {
                    if ( this._signal?.aborted ) {
                        return undefined;
                    }

                    if ( result.status === "EMPTY" ) {
                        return this._createUnavailableNode( node, level, coords );
                    }

                    if ( result.status === "FAILED" ) {
                        // FAILED はログに出し、unavailable のノードを置く。他の枝は続けるので warning。
                        this._scene.log( new MaprayError( MaprayError.codeOf( result.error, LogCode.FETCH_ERROR ),
                            "Failed to load implicit tiling child subtree: level " + level + " (" + coords.x + ", " + coords.y +
                            ( coords.z === undefined ? "" : ", " + coords.z ) + ")" + ( result.error !== undefined ? ": " + MaprayError.messageOf( result.error ) : "" ),
                            { feature: _subtreeCoordsKey( level, coords ) } ) );
                        return this._createUnavailableNode( node, level, coords );
                    }

                    const child_subtree = result.subtree;
                    if ( !child_subtree ) {
                        return undefined;
                    }

                    // child_subtree は自身の root を offset=level として作られているので
                    // offset_level=0 に畳まれ、渡す局所 morton の値は常に自身の root を指す
                    const has_content = child_subtree.getContentAvailability( level, 0 );
                    const json = this._createChildNode( node, level, coords, has_content );
                    const new_child = this._createImplicitNode( json, node, level, child_subtree, coords, 0 );
                    const child_info = new_child.getImplicitTileInfo() as Tiles3DNode.ImplicitTileInfo;

                    this._createNodeTree( new_child, child_subtree );
                    child_info.expandable = new_child.children.length > 0 || child_info.subtree_indices.length > 0;
                    return new_child;
                } )
                .catch( ( error ) => {
                    if ( this._signal?.aborted ) {
                        return undefined;
                    }

                    this._scene.log( new MaprayError( MaprayError.codeOf( error, LogCode.FETCH_ERROR ),
                        "Failed to load implicit tiling child subtree: " + MaprayError.messageOf( error ),
                        { feature: _subtreeCoordsKey( level, coords ) } ) );
                    return this._createUnavailableNode( node, level, coords );
                } )
            );
        }

        info.requesting = true;
        Promise.all( pending ).then( ( children ) => {
            info.requesting = false;
            if ( this._signal?.aborted ) {
                return;
            }

            for ( const child of children ) {
                if ( child ) {
                    node.children.push( child );
                }
            }
        } );
    }


    /**
     * 取得できなかった子 subtree の場所に置く、content も子も持たないノード。
     * 走査は親で穴埋めする。ノードがあるので毎フレーム取り直さず、親の子と一緒に剪定されたら次の要求で取り直す (FAILED の content が剪定で NONE に戻るのと同じ)。
     */
    private _createUnavailableNode( parent_node: Tiles3DNode, level: number, coords: ImplicitTileTree.Coords ): Tiles3DNode
    {
        const json = this._createChildNode( parent_node, level, coords, false );
        const node = this._createImplicitNode( json, parent_node, level, parent_node.getImplicitTileInfo()?.subtree ?? this._subtree, coords, 0 );
        ( node.getImplicitTileInfo() as Tiles3DNode.ImplicitTileInfo ).unavailable = true;
        return node;
    }


    /**
     * 子タイルのグローバル座標。{@link Subtree.getChildNodeMaxCount} の子インデックスの
     * ビット割付 (x, y, z の順) に合わせる。
     */
    private _childCoords( parent_coords: ImplicitTileTree.Coords, child_index: number, is_octree: boolean ): ImplicitTileTree.Coords
    {
        const coords: ImplicitTileTree.Coords = {
            x: 2 * parent_coords.x + ( child_index & 1 ),
            y: 2 * parent_coords.y + ( ( child_index >> 1 ) & 1 ),
        };

        if ( is_octree ) {
            coords.z = 2 * ( parent_coords.z ?? 0 ) + ( ( child_index >> 2 ) & 1 );
        }

        return coords;
    }


    private _createRootNode()
    {
        const json = this._root_json.root;

        let root_content_uri = "";
        if ( this._subtree.getContentAvailability( 0, { x: 0, y: 0, z: 0 } ) ) {
            root_content_uri = expandTemplateUri( this._content_uri, 0, { x: 0, y: 0, z: 0 } );
        }

        // 元の boundingVolume を書き換えるとタイルセット JSON 自体を汚すので新しく作る。
        const bounding_volume: TileJson.BoundingVolume = json.boundingVolume.region
            ? { region: json.boundingVolume.region.slice() }
            : { box: this._root_box.toArray() };

        return {
            boundingVolume: bounding_volume,
            children: [],
            content: { uri: root_content_uri },
            geometricError: json.geometricError,
            refine: json.refine,
            // タイル transform はコンテンツ (glb 頂点) にも効くので、implicit ノードにも渡す。
            transform: json.transform,
            viewerRequestVolume: json.viewerRequestVolume,
        } as TileJson.Node;
    }


    /**
     * この subtree を展開してよいか判定する。
     * 段数を途中で打ち切ると、最深段にだけ張る `subtree_indices` が存在しない子 subtree を指すので、超過分だけ捨てず subtree ごと拒否する。
     * subtreeLevels はタイルセット全体で共通なので、どの subtree で拒否しても error としてログに出す。
     *
     * @returns 展開してよければ true。拒否時は理由をログ出力済み
     */
    private _isExpandableSubtree( subtree_levels: number, child_max_count: number, shift_num: number ): boolean
    {
        if ( !Number.isInteger( subtree_levels ) || subtree_levels < 1 ) {
            this._scene.log( new MaprayError( LogCode.PARSE_ERROR,
                `Implicit tiling not loaded: invalid subtreeLevels (${subtree_levels})`, { level: LogLevel.ERROR } ) );
            return false;
        }

        // 最深段 (subtreeLevels-1) 自身に加えて、その先の子 subtree 候補を指す
        // 1 段余分な morton (_createNodeTree の subtree_indices 収集) も同じ bit 幅に収める
        const morton_bits = shift_num * subtree_levels;
        if ( morton_bits > MAX_MORTON_BITS ) {
            this._scene.log( new MaprayError( LogCode.EXCEEDED_LIMIT,
                `Implicit tiling not loaded: subtreeLevels ${subtree_levels} needs ${morton_bits} morton bits (max ${MAX_MORTON_BITS})`,
                { level: LogLevel.ERROR } ) );
            return false;
        }

        let node_count = 0;
        let row_count = 1;
        for ( let level = 1; level < subtree_levels; ++level ) {
            row_count *= child_max_count;
            node_count += row_count;
            if ( node_count > MAX_SUBTREE_NODES ) {
                this._scene.log( new MaprayError( LogCode.EXCEEDED_LIMIT,
                    `Implicit tiling not loaded: subtreeLevels ${subtree_levels} expands to more than ${MAX_SUBTREE_NODES} nodes`,
                    { level: LogLevel.ERROR } ) );
                return false;
            }
        }

        return true;
    }


    /**
     * サブツリーの情報からノードツリーを作成する。
     *
     * `root_node` は subtree の境界 (初回構築) に限らない: 境界ではない中間ノードの
     * 子が剪定されたときの再構築 ({@link requestSubtree}) も、同じ `subtree` を渡して
     * `root_node.getImplicitTileInfo().level` から続きを作り直すことでここを通る。
     */
    private _createNodeTree( root_node: Tiles3DNode, subtree: Subtree )
    {
        const root_info = root_node.getImplicitTileInfo();
        if ( !root_info ) {
            return;
        }

        const subtree_levels = subtree.getSubtreeLevels();
        const child_max_count = subtree.getChildNodeMaxCount();
        const shift_num = subtree.getMortonIndexBitShiftNum();
        const is_octree = subtree.getSubdivisionScheme() === "OCTREE";

        if ( !this._isExpandableSubtree( subtree_levels, child_max_count, shift_num ) ) {
            return;
        }

        const offset = subtree.getSubtreeLevelOffset();
        const created: Tiles3DNode[] = [];

        // subtreeLevels が 1 だと root 自身が最深段で、下のループは 1 回も回らない
        if ( root_info.level + 1 === offset + subtree_levels && root_info.subtree_indices.length === 0 ) {
            this._collectChildSubtreeIndices( subtree, root_info, child_max_count, shift_num );
        }

        let parents: Array<Tiles3DNode | undefined> = [root_node];
        let current_row: Array<Tiles3DNode | undefined> = [];

        for ( let level = root_info.level + 1; level < offset + subtree_levels; ++level ) {
            for ( const parent of parents ) {
                if ( !parent ) {
                    continue;
                }

                const parent_info = parent.getImplicitTileInfo();
                if ( !parent_info ) {
                    continue;
                }

                for ( let child_index = 0; child_index < child_max_count; ++child_index ) {
                    const morton_index = ( parent_info.morton_index << shift_num ) | child_index;
                    const coords = this._childCoords( parent_info.coords, child_index, is_octree );

                    if ( !subtree.getTileAvailability( level, morton_index ) ) {
                        current_row.push( undefined );
                        continue;
                    }

                    const has_content = subtree.getContentAvailability( level, morton_index );

                    const child = this._createChildNode( parent, level, coords, has_content );
                    const child_node = this._createImplicitNode( child, parent, level, subtree, coords, morton_index );
                    const child_info = child_node.getImplicitTileInfo() as Tiles3DNode.ImplicitTileInfo;

                    // サブツリーの最深段では、さらに先にある子 subtree のインデックスを集める
                    if ( level + 1 === offset + subtree_levels ) {
                        this._collectChildSubtreeIndices( subtree, child_info, child_max_count, shift_num );
                    }

                    parent.children.push( child_node );
                    current_row.push( child_node );
                    created.push( child_node );
                }
            }

            parents = current_row;
            current_row = [];
        }

        // children はこの後の階層で追加されるので、全階層を作り終えてから確定する
        for ( const node of created ) {
            const info = node.getImplicitTileInfo();
            if ( info ) {
                info.expandable = node.children.length > 0 || info.subtree_indices.length > 0;
            }
        }
    }


    /**
     * subtree の最深段のノードについて、その先にある子 subtree のインデックスを `info.subtree_indices` に集める
     */
    private _collectChildSubtreeIndices( subtree: Subtree, info: Tiles3DNode.ImplicitTileInfo, child_max_count: number, shift_num: number ): void
    {
        for ( let i = 0; i < child_max_count; ++i ) {
            const subtree_index = ( info.morton_index << shift_num ) | i;
            const subtree_coords = subtree.getTileCoords( subtree_index );
            if ( subtree.getChildSubtreeAvailability( subtree_coords ) ) {
                info.subtree_indices.push( subtree_index );
            }
        }
    }


    /**
     * subtree 上の位置を持つノードを作る (子は持たない)
     */
    private _createImplicitNode( json: TileJson.Node, parent: Tiles3DNode | undefined, level: number,
                                 subtree: Subtree, coords: ImplicitTileTree.Coords, morton_index: number ): Tiles3DNode
    {
        const node = new Tiles3DNode( this._scene, this._tileset, json, parent );
        node.setImplicitTileInfo( {
            level: level,
            subtree: subtree,
            coords: coords,
            morton_index: morton_index,
            subtree_indices: [],
            expandable: false,
        } );
        return node;
    }


    /**
     * root boundingVolume をタイル局所の細分用 box にする。
     * region は仕様上絶対座標なので `inv(transform)` で局所へ落とし、Tiles3DNode 側の適用と打ち消す。
     */
    private _createRootBox( bounding_volume: TileJson.BoundingVolume, transform: Matrix ): TileBox | undefined
    {
        if ( bounding_volume.box ) {
            return TileBox.fromArray( bounding_volume.box );
        }

        if ( bounding_volume.region ) {
            return TileBox.fromRegion( bounding_volume.region ).transform( GeoMath.inverse_A( transform, GeoMath.createMatrix() ) );
        }

        if ( bounding_volume.sphere ) {
            return TileBox.fromSphere( bounding_volume.sphere );
        }

        return undefined;
    }


    private _createChildNode( parent_node: Tiles3DNode, level: number, coords: ImplicitTileTree.Coords, has_content: boolean ): TileJson.Node
    {
        const bounding_volume: TileJson.BoundingVolume = this._root_region
            ? { region: this._createChildRegion( this._root_region, level, coords ) }
            : { box: this._root_box.subdivide( level, coords ).toArray() };

        // getGeometricError() はスケール後。親から引き継ぐと Tiles3DNode でもう一度掛かり累乗する。
        const root_geometric_error = this._root_json.root.geometricError ?? 0;
        const geometric_error = root_geometric_error / Math.pow( 2, level );

        return {
            boundingVolume: bounding_volume,
            children: [],
            geometricError: geometric_error,
            content: { uri: has_content ? expandTemplateUri( this._content_uri, level, coords ) : "" },
            refine: parent_node.getRefine(),
        };
    }


    /**
     * region の子は経度・緯度・高さを等分した region になる (直交 box の分割とは一致しない)。
     *
     * @param root_region  root の region (west, south, east, north, min height, max height)
     */
    private _createChildRegion( root_region: number[], level: number, coords: ImplicitTileTree.Coords ): number[]
    {
        // 経度, 緯度, 高さの順に {@link implicitCellOf} の 3 軸を当てる
        const { min: box_min, size: box_size } = implicitCellOf( level, coords );

        const lower = [root_region[0], root_region[1], root_region[4]];
        const upper = [root_region[2], root_region[3], root_region[5]];

        const child_lower: number[] = [];
        const child_upper: number[] = [];
        for ( let i = 0; i < 3; ++i ) {
            const extent = upper[i] - lower[i];
            child_lower.push( lower[i] + extent * box_min[i] );
            child_upper.push( lower[i] + extent * ( box_min[i] + box_size[i] ) );
        }

        // 経度は π を超えたままでよい。regionToItrfBox は west < east を連続区間として扱う
        return [
            child_lower[0], child_lower[1],
            child_upper[0], child_upper[1],
            child_lower[2], child_upper[2],
        ];
    }

}



namespace ImplicitTileTree {



export type Coords = Subtree.Coords;



} // namespace ImplicitTileTree


/**
 * subtree 1 個を指す安定な識別子。ログの feature に使う。
 */
function _subtreeCoordsKey( level: number, coords: ImplicitTileTree.Coords ): string
{
    return "level " + level + " (" + coords.x + "," + coords.y + ( coords.z === undefined ? "" : "," + coords.z ) + ")";
}


export default ImplicitTileTree;
