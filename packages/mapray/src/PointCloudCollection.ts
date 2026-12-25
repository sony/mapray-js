import Scene from "./Scene";
import PointCloud from "./PointCloud";
import PointCloudProvider from "./PointCloudProvider";
import type PointCloudComputeRaster from "./PointCloudComputeRaster";



/**
 * PointCloudを管理するクラス
 * @see Viewer.point_cloud_collection
 */
class PointCloudCollection {

    private _scene: Scene;

    private _items: PointCloud[];

    private _default_points_per_pixel: number | undefined = undefined;

    /**
     * 点群の compute ラスタの画面バッファ。WebGPU で点群を描いたときだけ立つ
     *
     * @internal
     */
    compute_raster?: PointCloudComputeRaster;


    /**
     * @param scene    所属するシーン
     */
    constructor( scene: Scene ) {
        this._scene = scene;
        this._items = [];
    }


    /**
     * 点群オブジェクト数
     */
    get length(): number { return this._items.length; }


    /**
     * 点群オブジェクトを取得
     *
     * @param index  番号
     */
    get( index: number ): PointCloud
    {
        return this._items[index];
    }


    /**
     * 1 画素あたりの点の数の既定値を設定する。既存の点群と、以後に追加する点群の両方に当てる。
     *
     * @see {@link Viewer.applyDeviceProfile}
     *
     * @internal
     */
    setDefaultPointsPerPixel( val: number ): void
    {
        this._default_points_per_pixel = val;
        for ( const point_cloud of this._items ) {
            point_cloud.setPointsPerPixel( val );
        }
    }


    /**
     * 点群オブジェクトを追加
     *
     * 点群の初期化に失敗したときは、追加した点群をコレクションから外して破棄し、その例外で拒否する。
     *
     * @param item 点群プロバイダ
     * @param options 追加のオプション
     * @return 追加された点群
     */
    async add( item: PointCloudProvider, options?: PointCloudCollection.AddOption ): Promise<PointCloud>
    {
        return await this.insert( this.length, item, options );
    }


    /**
     * 点群オブジェクトを指定した位置に追加
     *
     * 点群の初期化に失敗したときは、追加した点群をコレクションから外して破棄し、その例外で拒否する。
     *
     * @param index  番号
     * @param item 点群プロバイダ
     * @param options 追加のオプション
     * @return 追加された点群
     */
    async insert( index: number, item: PointCloudProvider, options?: PointCloudCollection.AddOption ): Promise<PointCloud>
    {
        const point_cloud = new PointCloud( this._scene, item, options );
        if ( this._default_points_per_pixel !== undefined ) {
            point_cloud.setPointsPerPixel( this._default_points_per_pixel );
        }
        this._items.splice( index, 0, point_cloud );
        try {
            await point_cloud.init();
        }
        catch ( error ) {
            const current_index = this._items.indexOf( point_cloud );
            if ( current_index !== -1 ) {
                this.removeByIndex( current_index );
            }
            throw error;
        }
        return point_cloud;
    }


    /**
     * 指定した位置の点群オブジェクトを削除
     *
     * @param  index  番号
     * @return 削除された点群
     */
    removeByIndex( index: number ): PointCloud
    {
        const removedItem = this._items.splice( index, 1 )[0];
        removedItem.destroy();
        return removedItem;
    }


    /**
     * 指定した点群オブジェクトを削除
     *
     * @param item 削除する点群
     */
    remove( item: PointCloud ): void
    {
        const index = this._items.indexOf(item);
        if (index === -1) {
            throw new Error("Couldn't find item: " + item);
        }
        this.removeByIndex(index);
    }
}



namespace PointCloudCollection {


/**
 * {@link PointCloudCollection.add} と {@link PointCloudCollection.insert} のオプション
 */
export interface AddOption {

    /**
     * プロバイダの出典を出典欄に出すか
     *
     * true のとき、点群を表示している間、プロバイダの出典を
     * {@link mapray.Viewer.attribution_controller} の出典欄に出し、非表示か削除で取り下げる。
     * ロゴは {@link mapray.Attribution.Json.logo_display} を持つ出典のものだけ画面に出す。
     * 出典ダイアログには、この値に関係なく出典を出す。
     *
     * @defaultValue false
     */
    show_attributions?: boolean;

}


} // namespace PointCloudCollection



export default PointCloudCollection
