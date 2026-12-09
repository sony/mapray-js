import FrameState from "./FrameState";
import Tiles3DNode, { Tiles3DEmptyNode } from "./Tiles3DNode";
import Tiles3DNodeContent from "./Tiles3DNodeContent";


/**
 * 3D Tiles トラバース処理の基底クラス
 *
 * 描画ノードの選び方 ({@link traverse}) だけを派生クラスが決める。
 */
abstract class TraverseTask {

    protected _frame_state: FrameState;

    protected _render_nodes: Set<Tiles3DNode>;

    protected _post_render_nodes: Set<Tiles3DNode>;

    protected _empty_nodes: Tiles3DEmptyNode[];

    protected _request_contents: Set<Tiles3DNodeContent>;


    protected constructor( frame_state: FrameState )
    {
        this._frame_state = frame_state;
        this._render_nodes = new Set();
        this._post_render_nodes = new Set();
        this._empty_nodes = [];
        this._request_contents = new Set();
    }


    abstract traverse(): void;


    /**
     * @returns 走査の起点 (まだ無ければ undefined)
     */
    protected abstract _getRootNode(): Tiles3DNode | undefined;


    /**
     * 長く参照されておらず、データも持たない部分木を木から外す
     */
    deleteCache()
    {
        const root_node = this._getRootNode();
        if ( !root_node ) {
            return;
        }

        const base_nodes = this._findBaseMeshNodes( root_node, false );
        for ( const node of base_nodes ) {
            for ( const child of node.children ) {
                this._deleteNodeCache( child );
            }
        }
    }


    /**
     * @returns 現在のフレームで描画するノード (読込に失敗した content しか持たないノードは描くものが無いので除く)
     */
    getRenderNodes(): Tiles3DNode[]
    {
        return Array.from( this._render_nodes ).filter( node => !node.hasOnlyFailedContent() );
    }


    /**
     * @returns 穴埋め描画用ノード (除くノードは {@link getRenderNodes} と同じ)
     */
    getPostRenderNodes(): Tiles3DNode[]
    {
        return Array.from( this._post_render_nodes ).filter( node => !node.hasOnlyFailedContent() );
    }


    /**
     * @returns 選択されたが、メッシュが読み込まれていないノード
     */
    getEmptyNodes(): Tiles3DEmptyNode[]
    {
        return this._empty_nodes;
    }


    /**
     * @returns リクエストが必要なコンテンツ
     */
    getRequestContents(): Tiles3DNodeContent[]
    {
        return Array.from( this._request_contents );
    }


    /**
     * @returns 指定したノードの子から最初に見つかった、メッシュを持つノード
     *
     * @param node  探索の起点
     * @param for_render  描画のための探索か。true なら視錐台外の枝は辿らず、
     *                   未ロードの content をリクエスト対象に登録する。
     *                   キャッシュ削除の探索 (false) では画面外の枝こそ削除対象
     *                   なのでカリングせず、探索がフェッチを誘発することもない。
     */
    protected _findBaseMeshNodes( node: Tiles3DNode, for_render: boolean ): Tiles3DNode[]
    {
        if ( for_render && !this._frame_state.isNodeVisibleForTraversal( node ) ) {
            return [];
        }

        if ( node.hasMeshContent() ) {
            if ( node.allContentSettled() ) {
                return [node];
            }
        }

        if ( node.hasValidContent() && !node.allContentSettled() ) {
            if ( for_render ) {
                this._addRequestContent( node.contents );
            }
            return [];
        }

        const result: Tiles3DNode[] = [];
        for ( const child of node.children ) {
            result.push( ...this._findBaseMeshNodes( child, for_render ) );
        }

        return result;
    }


    /**
     * リクエストが必要なノードを登録する
     */
    protected _addRequestContent( contents: Tiles3DNodeContent[] )
    {
        for ( const content of contents ) {
            if ( content.getStatus() !== "NONE" ) {
                continue;
            }

            this._request_contents.add( content );
        }
    }


    /**
     * @returns refine が ADD の親ノード
     */
    protected _findAddRefinementNodes( node: Tiles3DNode )
    {
        const result = [];

        let current_node: Tiles3DNode | undefined = node;
        while ( current_node ) {
            const parent: Tiles3DNode | undefined = current_node.parent;
            if ( parent && parent.getRefine() === "ADD" ) {
                if ( this._frame_state.isNodeVisible( parent ) ) {
                    result.push( parent );
                }
                current_node = parent;
                continue;
            }

            break;
        }

        for ( const add_node of result ) {
            if ( this._frame_state.isNodeVisible( add_node ) && !add_node.allContentSettled() ) {
                this._addRequestContent( add_node.contents );
            }
        }

        return result;
    }


    /**
     * 長く参照されておらず、データも持たない部分木を木から外す
     *
     * ロード済み・ロード中のタイルは外さない。解放すると再取得が要るので、
     * 捨てるかどうかは上限 (TileTree.reduceCacheIfNecessary) だけが決める。
     */
    private _deleteNodeCache( node: Tiles3DNode )
    {
        const delete_interval = this._frame_state.getCacheDeleteInterval();
        const frame_count = this._frame_state.getFrameCount();

        if ( frame_count - node.getTouchNodeIndex() > delete_interval && !this._holdsData( node ) ) {
            for ( const content of node.contents ) {
                content.setStatus( "NONE" );
            }
            node.clearChildNode();
            return;
        }

        for ( const child of node.children ) {
            this._deleteNodeCache( child );
        }
    }


    /**
     * node 配下 (自身を含む) に、常駐データかロード中の content があるか
     */
    private _holdsData( node: Tiles3DNode ): boolean
    {
        for ( const content of node.contents ) {
            if ( content.getResidentBytes() > 0 || content.getStatus() === "LOADING" ) {
                return true;
            }
        }
        for ( const child of node.children ) {
            if ( this._holdsData( child ) ) {
                return true;
            }
        }
        return false;
    }

}



export default TraverseTask;
