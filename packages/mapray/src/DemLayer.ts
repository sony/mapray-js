import DemProvider from "./DemProvider";
import DemLayerCollection from "./DemLayerCollection";
import AvgHeightMaps from "./AvgHeightMaps";
import * as ViewerDefs from "./ViewerDefs";
import type { Attributions } from "./Attribution";



/**
 * Demレイヤー
 */
class DemLayer {

    private readonly _owner: DemLayerCollection;

    private _provider: DemProvider;

    private _num_requested: number;

    private _avg_height: AvgHeightMaps | null;

    private _visibility: boolean;

    private _root_status: DemLayer.RootState;

    private _info!: Required<DemProvider.Info>;


    private readonly _show_attributions: boolean;


    constructor( owner: DemLayerCollection, provider: DemProvider, options?: DemLayerCollection.AddOption )
    {
        this._owner = owner;
        this._show_attributions = options?.show_attributions ?? false;
        this._provider = provider;
        this._num_requested = 0;
        this._avg_height = null;
        this._visibility = true;
        this._root_status = DemLayer.RootState.NOT_READY;
    }


    async init(): Promise<void>
    {
        this._info = await this._provider.init();
    }


    get provider(): DemProvider
    {
        return this._provider;
    }


    isReady(): boolean {
        return this._provider.isReady();
    }


    /** @internal */
    dispose(): void
    {
        // @ts-ignore
        this._owner = null;
    }


    /** @internal */
    isDisposed() {
        return this._owner === null;
    }


    get visibility(): boolean
    {
        return this._visibility;
    }


    set visibility( visbility: boolean )
    {
        if ( this._visibility === visbility ) return;

        this._visibility = visbility;
        this._owner.onChangeLayerVisibility();
        this._owner.viewer.globe.onChangeDemLayerVisibility();
    }


    /**
     * 出典欄に出す出典 (`show_attributions` で、レイヤと地表を表示している間だけ)
     * @internal
     */
    getDisplayedAttributions(): Attributions | undefined
    {
        if ( !this._show_attributions || !this._visibility || !this.isReady() ||
             !this._owner.viewer.getVisibility( ViewerDefs.Category.GROUND ) ) {
            return undefined;
        }
        return this._provider.getAttributions();
    }


    set avg_height( avg_height: AvgHeightMaps )
    {
        this._avg_height = avg_height;
    }


    getAvgHeightMap( belt_y: number ): AvgHeightMaps | null
    {
        if ( belt_y === 0 ) return this._avg_height;
        else return null;
    }


    /**
     * 解像度の指数
     *
     * DEM タイルデータ解像度の 2 を底とする対数を取得する。DEM タイルデータの解像度は必ず 2 のべき乗である。
     * 現在は固定値として「8」を返す
     *
     * @return 8
     */
    getResolutionPower() {
        return DEFAULT_RESOLUTION_POWER;
    }


    containsNaN() {
        return this._info.contains_nan;
    }


    getVersion() {
        return this._provider.getVersion();
    }


    getBounds() {
        return this._provider.getBounds();
    }


    set root_status( root_status: DemLayer.RootState )
    {
        this._root_status = root_status;
    }


    get root_status(): DemLayer.RootState
    {
        return this._root_status;
    }


    increment_num_requested(): void
    {
        this._num_requested++;
    }


    decrement_num_requested(): void
    {
        this._num_requested--;
    }


    is_reached_limit_num_request(): boolean
    {
        return  this._num_requested >= MAX_REQUEST_COUNT;
    }

    /**
     * @internal
     */
    getNumRequested(): number
    {
        return this._num_requested;
    }
}


const MAX_REQUEST_COUNT = 10;

const DEFAULT_RESOLUTION_POWER = 8;



namespace DemLayer {



export const enum RootState {
    /**
     * Root DEM が存在しない
     */
    NOT_READY = "@@_NOT_READY",

    /**
     * Root DEM はロード完了
     */
    READY = "@@_READY",

    /**
     * Root DEM のリクエストに失敗
     */
    FAILED = "@@_FAILED",
}



}  // namespace DemLayer



export default DemLayer;
