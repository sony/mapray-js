import FrameState from "./FrameState";
import ImplicitTileTree from "./ImplicitTileTree";
import Tiles3DNode, { Tiles3DEmptyNode } from "./Tiles3DNode";
import TraverseTask from "./TraverseTask";


/**
 * 3D Tiles 1.1 ImplicitTiling トラバース処理クラス
 */
class ImplicitTileTraverseTask extends TraverseTask {

    private _tile_tree: ImplicitTileTree;


    constructor( tile_tree: ImplicitTileTree, frame_state: FrameState )
    {
        super( frame_state );
        this._tile_tree = tile_tree;
    }


    traverse()
    {
        const root_node = this._tile_tree.getRootNode();
        if ( !root_node ) {
            return;
        }

        this._selectNodes( root_node );
    }


    protected _getRootNode()
    {
        return this._tile_tree.getRootNode();
    }


    private _selectNodes( root_node: Tiles3DNode )
    {
        const render_nodes = this._findRenderNodes( root_node );
        for ( const render_node of render_nodes ) {
            this._render_nodes.add( render_node );

            // 子は親の _isChildMeshLoaded が要求する。ルートと SSE 確定ノードには要求元がいない。
            if ( !render_node.allContentSettled() ) {
                this._addRequestContent( render_node.contents );
            }

            const add_nodes = this._findAddRefinementNodes( render_node );
            for ( const add_node of add_nodes ) {
                this._render_nodes.add( add_node );
            }
        }
    }


    private _findRenderNodes( node: Tiles3DNode ): Tiles3DNode[]
    {
        if ( !this._frame_state.isNodeVisibleForTraversal( node ) ) {
            return [];
        }

        const children = node.children;

        // SSE を子リクエストより先に見る。閾値未満なら親だけで足り、子を 4-8 倍フェッチしない
        // 自身の content がすべて失敗したノードは描くものが無いので、SSE が低くても子で埋める (StandardTraverseTask と同じ)
        const sse = this._frame_state.getScreenSpaceError( node );
        if ( sse < this._frame_state.sse_threshold &&
             !node.hasOnlyFailedContent() &&
             this._frame_state.isNodeVisible( node ) ) {
            return [node];
        }

        const implicit_tile_info = node.getImplicitTileInfo();

        if ( children.length === 0 && implicit_tile_info ) {
            // expandable: 剪定前に子を持っていたノード。境界 (subtree_indices) と
            // 中間ノードのどちらも再構築できるかの判定は requestSubtree に委ねる
            if ( implicit_tile_info.subtree_indices.length > 0 || implicit_tile_info.expandable ) {
                this._tile_tree.requestSubtree( node );
            }

            return this._frame_state.isNodeVisible( node ) ? [node] : [];
        }

        const mesh_nodes = this._getMeshNodes( node );
        // ADD の splat の親は子を待たず、届いた子と一緒に描く。下の分岐は親を _post_render_nodes に回すので、splat が集められず描かれない
        const is_add_splat = node.getRefine() === "ADD" && node.hasLoadedSplat();
        if ( !this._isChildMeshLoaded( mesh_nodes ) && !is_add_splat ) {
            // splat は箱のステンシルで切り抜けず、届いた子と親を重ねると密度が倍になるので、子がそろうまで親だけを描く
            if ( node.hasLoadedSplat() && this._frame_state.isNodeVisible( node ) ) {
                return [node];
            }

            const result = [];
            // 直接の子でなく各枝の最初のメッシュを見る。content の無い子を返すと、その下のメッシュも親も描かれず穴になる
            for ( const child of mesh_nodes ) {
                // 画面外・表示距離外の子はリクエストしない (StandardTraverseTask と同方針)
                if ( !this._frame_state.isNodeVisibleForTraversal( child ) ) {
                    continue;
                }
                if ( !this._frame_state.isNodeVisible( child ) ) {
                    result.push( ...this._findRenderNodes( child ) );
                    continue;
                }
                if ( !child.allContentLoaded() || _isUnavailableSubtree( child ) ) {
                    this._empty_nodes.push( new Tiles3DEmptyNode( child, node ) );
                }
                else {
                    result.push( child );
                }
            }

            if ( this._frame_state.isNodeVisible( node ) ) {
                this._post_render_nodes.add( node );
            }

            return result;
        }

        const result: Tiles3DNode[] = [];
        for ( const child of children ) {
            result.push( ...this._findRenderNodes( child ) );
        }
        // ADD は細分しても自身を描く。親は子を選んだときと同じく子の後に置く
        if ( node.getRefine() === "ADD" && node.hasMeshContent() ) {
            if ( this._frame_state.isNodeVisible( node ) ) {
                result.push( node );
            }
        }

        return result;
    }


    /**
     * 子孫のメッシュが全て LOADED か。LOADED でない content はリクエストに登録する。失敗した子があるあいだは親を描き続ける
     */
    private _isChildMeshLoaded( mesh_nodes: Tiles3DNode[] )
    {
        let is_loaded = true;
        for ( const child of mesh_nodes ) {
            if ( !this._frame_state.isNodeVisibleForTraversal( child ) ) {
                continue;
            }
            if ( !this._frame_state.isNodeVisible( child ) ) {
                continue;
            }
            if ( _isUnavailableSubtree( child ) ) {
                is_loaded = false;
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
     * @returns 各枝で最初に見つかった、メッシュまたは形式未確定の content を持つノードか、取得できなかった子 subtree の代わりのノード。辿りながら touch する
     */
    private _getMeshNodes( node: Tiles3DNode )
    {
        const result: Tiles3DNode[] = [];
        for ( const child of node.children ) {
            child.touchNode( this._frame_state.getFrameCount() );
            // 形式が未確定の子も、取得して確定するまで細分を待たせる
            if ( child.hasMeshContent() || child.hasUnresolvedContent() || _isUnavailableSubtree( child ) ) {
                result.push( child );
            }
            else {
                result.push( ...this._getMeshNodes( child ) );
            }
        }

        return result;
    }

}


/**
 * 子 subtree を取得できなかった場所の代わりのノードか。親が穴埋めする
 */
function _isUnavailableSubtree( node: Tiles3DNode ): boolean
{
    return node.getImplicitTileInfo()?.unavailable === true;
}



export default ImplicitTileTraverseTask;
