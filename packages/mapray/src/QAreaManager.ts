import Entity from "./Entity";
import { Area } from "./AreaUtil";


/**
 * 4分木ベースの領域管理
 *
 * Entity.FlakePrimitiveProducer の getAreaStatus() と createMesh()
 * メソッドを補助するためのクラスである。
 *
 * @typeParam Content  内容データの型
 *
 * @see {@link Entity.FlakePrimitiveProducer}
 *
 * @internal
 */
abstract class QAreaManager<Content> {

    private _tree_root: QAreaNode<Content> | QAreaManager.Status | null;


    constructor()
    {
        this._tree_root = null;
    }


    /**
     * 領域状態を取得
     *
     * area が示す領域の状態を取得する。
     *
     * @param area  確認する領域
     *
     * @return 領域の状態
     */
    getAreaStatus( area: Area ): Entity.AreaStatus
    {
        let node = this._get_area_node( area );

        if ( node === Entity.AreaStatus.EMPTY || node === Entity.AreaStatus.FULL ) {
            // Entity.AreaStatus のとき
            return node;
        }
        else {
            // QAreaNode のとき
            return Entity.AreaStatus.PARTIAL;
        }
    }


    /**
     * 内容データを取得
     *
     * @param area  対象領域
     *
     * @return area に対応する内容データ | AreaStatus.EMPTY | AreaStatus.FULL
     */
    getAreaContent( area: Area ): Content | QAreaManager.Status
    {
        let node = this._get_area_node( area );

        if ( node === Entity.AreaStatus.EMPTY || node === Entity.AreaStatus.FULL ) {
            // Entity.AreaStatus のとき
            return node;
        }
        else {
            // QAreaNode のとき
            return node.content;
        }
    }


    /**
     * 初めの内容データを取得
     *
     * 最上位領域の内容データを生成するための内容データを取得する。
     *
     * FlakePrimitiveProducer の実装者がこのメソッドを実装する。
     *
     * @return 内容データ
     */
    abstract getInitialContent(): Content;


    /**
     * 領域の内容データを生成
     *
     * 領域と parent_content から内容データを生成する。
     *
     * パラメータの座標系は正規化メルカトル座標系である。
     *
     * FlakePrimitiveProducer の実装者がこのメソッドを実装する。
     *
     * @param min_x           領域の最小 x 座標
     * @param min_y           領域の最小 y 座標
     * @param msize           領域の寸法
     * @param parent_content  親領域の内容データ
     *
     * @return 内容データ | AreaStatus.EMPTY | AreaStatus.FULL
     */
    abstract createAreaContent( min_x: number, min_y: number, msize: number, parent_content: Content ): Content | QAreaManager.Status;


    /**
     * 内容データが更新されたこと通知
     *
     * 内容データが更新されときに FlakePrimitiveProducer の実装者がこのメソッドを呼び出す。
     */
    notifyForUpdateContent(): void
    {
        this._tree_root = null;
    }


    /**
     * 領域のノードを生成
     *
     * @param min_x           領域の最小 x 座標
     * @param max_y           領域の最大 y 座標
     * @param msize           領域の寸法
     * @param parent_content  親領域の内容データ
     *
     * @return ノード | AreaStatus.EMPTY | AreaStatus.FULL
     */
    private _create_area_node( min_x: number, max_y: number, msize: number, parent_content: Content ): QAreaNode<Content> | QAreaManager.Status
    {
        let content = this.createAreaContent( min_x, max_y - msize, msize, parent_content );

        if ( content === Entity.AreaStatus.EMPTY || content === Entity.AreaStatus.FULL ) {
            return content as QAreaManager.Status;
        }
        else {
            return new QAreaNode( content );
        }
    }


    /**
     * 領域のノードを取得
     *
     * area に対応するノードを取得する。
     *
     * @param area  領域
     *
     * @return area に対応するノード | AreaStatus.EMPTY | AreaStatus.FULL
     */
    private _get_area_node( area: Area ): QAreaNode<Content> | QAreaManager.Status
    {
        let msize = 2;
        let min_x = -1;
        let max_y = 1;

        if ( this._tree_root === null ) {
            let content = this.getInitialContent();
            this._tree_root = this._create_area_node( min_x, max_y, msize, content );
        }

        let node = this._tree_root;

        let tsize = Math.round( Math.pow( 2, area.z ) );  // 現行レベルでの縦横タイル数
        let rx    = area.x;                               // 現行レベルでのタイル x 座標
        let ry    = area.y;                               // 現行レベルでのタイル y 座標

        while ( tsize != 1 && node !== Entity.AreaStatus.EMPTY && node !== Entity.AreaStatus.FULL ) {

            tsize /= 2;

            let u = (rx >= tsize) ? 1 : 0;
            let v = (ry >= tsize) ? 1 : 0;

            msize /= 2;
            min_x += u * msize;
            max_y -= v * msize;

            let index = u + 2*v;
            let child = node.children[index];

            if ( child === null ) {
                // 子ノードを生成して node に設定
                child = this._create_area_node( min_x, max_y, msize, node.content );
                node.children[index] = child;
            }

            rx -= u * tsize;
            ry -= v * tsize;
            node = child;
        }

        return node;
    }

}


/**
 * QAreaManager が管理するノード
 */
class QAreaNode<Content> {

    children: (QAreaNode<Content> | QAreaManager.Status | null)[];

    content: Content;


    /**
     * @param content  内容データ
     */
    constructor( content: Content )
    {
        this.children = [null, null, null, null];
        this.content  = content;
    }

}


/** @internal */
namespace QAreaManager {


/**
 * 内容データの代わりに返される領域の状態
 */
export type Status = Entity.AreaStatus.EMPTY | Entity.AreaStatus.FULL;


} // namespace QAreaManager


export default QAreaManager;
