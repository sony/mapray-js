import FrameState from "./FrameState";
import TraverseTask from "./TraverseTask";
import Tiles3DNode, { Tiles3DEmptyNode } from "./Tiles3DNode";


/**
 * 標準 3D Tiles トラバース処理クラス
 */
class StandartTraverseTask extends TraverseTask {

    private _root_nodes: Tiles3DNode;


    constructor( root_nodes: Tiles3DNode, frame_state: FrameState )
    {
        super( frame_state );
        this._root_nodes = root_nodes;
    }


    traverse()
    {
        const base_nodes = this._findBaseMeshNodes( this._root_nodes, true );
        for ( const node of base_nodes ) {
            this._selectNodes( node );
        }
    }


    protected _getRootNode()
    {
        return this._root_nodes;
    }


    private _selectNodes( node: Tiles3DNode )
    {
        const render_nodes = this._findRenderMeshNode( node );
        if ( render_nodes.length === 0 ) {
            // 探索結果が空でも、視錐台内なら自身を描く
            if ( this._frame_state.isNodeVisible( node ) ) {
                this._addRenderNode( node );
            }
            return;
        }

        for ( const render_node of render_nodes ) {
            this._addRenderNode( render_node );
        }
    }


    private _addRenderNode( node: Tiles3DNode )
    {
        this._render_nodes.add( node );
        const add_node = this._findAddRefinementNodes( node );
        for ( const parent_node of add_node ) {
            this._render_nodes.add( parent_node );
        }
    }


    private _findRenderMeshNode( node: Tiles3DNode )
    {
        const frame_count = this._frame_state.getFrameCount();
        // 視錐台判定より前に touch する。画面境界の 1 リング (直後にカリングされる
        // 兄弟) を「訪問済み」として残し、キャッシュ管理が境界で振動しないようにする。
        node.touchNode( frame_count );

        // 画面外・表示距離外の枝は絵に出ないので、フェッチも再帰もしない
        if ( !this._frame_state.isNodeVisibleForTraversal( node ) ) {
            return [];
        }

        if ( !node.allContentSettled() ) {
            this._addRequestContent( node.contents );
            return [];
        }

        // 自身の content がすべて失敗したノードは描くものが無いので、SSE が低くても子で埋める
        if ( !node.hasJsonContent() && node.hasMeshContent() && !node.hasOnlyFailedContent() ) {
            const sse = this._frame_state.getScreenSpaceError( node );
            if ( node.children.length === 0 ) {
                return this._frame_state.isNodeVisible( node ) ? [node] : [];
            }
            if ( sse < this._frame_state.sse_threshold && this._frame_state.isNodeVisible( node ) ) {
                return [node];
            }
        }

        // 部分木の走査は 1 回だけ。ロード判定・リクエスト登録・再帰先を同じ結果から導く
        const mesh_nodes = this._getMeshNodes( node, frame_count );
        // ADD の子は親に足す中身なので、そろうのを待たずロード済みの子から出す (未ロードの子は下の再帰で要求する)
        if ( !this._isChildMeshLoaded( mesh_nodes ) && node.getRefine() !== "ADD" ) {
            if ( !node.hasMeshContent() || node.hasOnlyFailedContent() ) {
                // json content のノード自身は絵を持たないので、子がそろうまで何も描かない
                return node.hasJsonContent() || !this._frame_state.isNodeVisible( node ) ? [] : [node];
            }
            return this._selectLoadedChildren( node, mesh_nodes );
        }

        const result: Tiles3DNode[] = [];
        for ( const child of mesh_nodes ) {
            result.push( ...this._findRenderMeshNode( child ) );
        }
        // ADD は細分しても自身を描く。親は子を選んだときと同じく子の後に置く
        if ( node.getRefine() === "ADD" &&
             node.hasMeshContent() &&
             this._frame_state.isNodeVisible( node ) ) {
            result.push( node );
        }

        return result;
    }

    /**
     * 届いた子は描き続け、届いていない子の箱の中だけを親で描く ({@link Tiles3DEmptyNode})
     *
     * 親だけに戻すと、パンや回転で未ロードの子が 1 枚入るたびに、読み込み済みの兄弟ごと粗い絵へ戻ってちらつく。
     *
     * @param node        メッシュを持つ REPLACE の親
     * @param mesh_nodes  _getMeshNodes() の結果
     */
    private _selectLoadedChildren( node: Tiles3DNode, mesh_nodes: Tiles3DNode[] ): Tiles3DNode[]
    {
        const loaded: Tiles3DNode[] = [];
        const empty: Tiles3DNode[] = [];
        for ( const child of mesh_nodes ) {
            // 走査の対象は _isChildMeshLoaded と同じ。絵に出ない子の箱は埋めない
            if ( !this._frame_state.isNodeVisibleForTraversal( child ) ) {
                continue;
            }
            const is_loaded = child.contents.every( content => content.getType() === "NONE" || content.getStatus() === "LOADED" );
            if ( is_loaded ) {
                loaded.push( child );
            }
            else if ( this._frame_state.isNodeVisible( child ) ) {
                empty.push( child );
            }
        }
        // 親は、それ自身が絵に出るときだけ描く (走査の対象でも、絵に出ないノードがある)
        const draws_parent = this._frame_state.isNodeVisible( node );

        // splat は箱のステンシルで切り抜けず、届いた子と親を重ねると密度が倍になるので、子がそろうまで親だけを描く
        if ( empty.length > 0 && draws_parent && node.hasLoadedSplat() ) {
            return [node];
        }

        // 届いた子が無ければ、箱で切り抜くより親をそのまま描くほうが安い
        if ( loaded.length === 0 ) {
            return draws_parent ? [node] : [];
        }

        const result: Tiles3DNode[] = [];
        for ( const child of loaded ) {
            result.push( ...this._findRenderMeshNode( child ) );
        }
        if ( draws_parent ) {
            for ( const child of empty ) {
                this._empty_nodes.push( new Tiles3DEmptyNode( child, node ) );
            }
            this._post_render_nodes.add( node );
        }
        return result;
    }


    /**
     * 子孫のメッシュが全て LOADED か。LOADED でない content はリクエストに登録する。失敗した子は LOADED にならないので、その場所は親で埋め続ける
     *
     * @param mesh_nodes  _getMeshNodes() の結果
     */
    private _isChildMeshLoaded( mesh_nodes: Tiles3DNode[] )
    {
        let is_loaded = true;
        for ( const child of mesh_nodes ) {
            // 画面外・表示距離外の子はフェッチしない (細分時の過剰リクエスト防止)
            if ( !this._frame_state.isNodeVisibleForTraversal( child ) ) {
                continue;
            }
            for ( const content of child.contents ) {
                // 未対応形式 (種別 NONE) は要求しても状態が変わらないので、待つと親から切り替わらない
                if ( content.getType() === "NONE" ) {
                    continue;
                }
                if ( content.getStatus() !== "LOADED" ) {
                    this._addRequestContent( [content] );
                    is_loaded = false;
                }
            }
        }

        return is_loaded;
    }


    /**
     * @returns 各枝で最初に見つかった、メッシュ・外部 tileset・形式未確定のノード。辿りながら touch し、可視で未ロードの外部 tileset は要求に登録する
     */
    private _getMeshNodes( node: Tiles3DNode, frame_count: number )
    {
        const result: Tiles3DNode[] = [];
        for ( const child of node.children ) {
            child.touchNode( frame_count );
            if ( child.hasJsonContent() ) {
                let loaded = true;
                for ( const content of child.contents ) {
                    if ( content.getType() === "TILE" && content.getStatus() !== "LOADED" ) {
                        loaded = false;
                    }
                }

                if ( child.hasMeshContent() ) {
                    result.push( child );
                }

                if ( loaded ) {
                    if ( this._frame_state.isNodeVisibleForTraversal( child ) ) {
                        result.push( ...this._getMeshNodes( child, frame_count ) );
                    }
                }
                else {
                    // 画面外の子はフェッチしない (細分時の過剰リクエスト防止)
                    if ( this._frame_state.isNodeVisibleForTraversal( child ) ) {
                        this._addRequestContent( child.contents );
                    }
                    result.push( child );
                }
            }
            else if ( child.hasMeshContent() || child.hasUnresolvedContent() ) {
                // 形式が未確定の子も、取得して確定するまで細分を待たせる
                result.push( child );
            }
            else if ( this._frame_state.isNodeVisibleForTraversal( child ) ) {
                // content の無い中間ノードでも viewerRequestVolume の外なら細分しない (仕様)。子孫は中間ノードの箱に収まるので視錐台・表示距離の外も同じ
                result.push( ...this._getMeshNodes( child, frame_count ) );
            }
        }

        return result;
    }

}



export default StandartTraverseTask;
