import Viewer from "./Viewer";
import DemProvider from "./DemProvider";
import DemLayer from "./DemLayer";
import FlatDemProvider from "./FlatDemProvider";
import { cfa_assert } from "./util/assertion";


/**
 * Demレイヤー管理
 *
 * Demレイヤーを管理するオブジェクトである。
 * インスタンスは {@link mapray.Viewer#layers} から得ることができる。
 */
class DemLayerCollection {

    private _viewer: Viewer;

    private _layer_ids: number[];

    private _layers: Map<number, DemLayer>;

    private _base_layer: DemLayer;

    private _resolution_power!: number; // init 後に確定する

    private _npole_height: number;
    private _npole_layer!: DemLayer; // init 後に確定する

    private _spole_height: number;
    private _spole_layer!: DemLayer; // init 後に確定する

    private _layer_id_counter: number;

    private _pending_additions = 0;

    private _contains_v0: boolean;


    /**
     * @param viewer  Viewer
     */
    constructor( viewer: Viewer, options: { base_provider: DemProvider, pole_info: Viewer.PoleInfo } )
    {
        this._viewer = viewer;
        this._npole_height = options.pole_info.north_height ?? 0.0;
        this._spole_height = options.pole_info.south_height ?? 0.0;

        this._layer_id_counter = 0;
        this._layer_ids = [];

        this._base_layer = new DemLayer( this, options.base_provider );

        this._layers = new Map<number, DemLayer>();
        this._layers.set( DemLayerCollection.BASE_ID, this._base_layer );

        this._contains_v0 = false;
    }


    async init()
    {
        await this._base_layer.init();
        this._resolution_power = this._base_layer.getResolutionPower();

        // 極地オプション
        this._npole_layer = new DemLayer( this, new FlatDemProvider( { rho: this._resolution_power, height: this._npole_height } ) );
        await this._npole_layer.init();
        this._spole_layer = new DemLayer( this, new FlatDemProvider( { rho: this._resolution_power, height: this._spole_height } ) );
        await this._spole_layer.init();

        const base_layer_version = this._base_layer.getVersion();
        if ( base_layer_version.major === 0 ) {
            console.warn( "A legacy DEM format has been added. This may affect display and performance." );
            this._contains_v0 = true;
        }
    }


    get viewer(): Viewer
    {
        return this._viewer;
    }


    /**
     * @internal
     */
    get layer_ids(): number[]
    {
        return this._layer_ids;
    }


    /**
     * @internal
     */
    get all_layer_ids(): number[]
    {
        return [DemLayerCollection.BASE_ID, ...this._layer_ids];
    }


    /**
     * DemLayerの数 (ベースレイヤーは含まれません)
     */
    get num_layers(): number
    {
        return this._layer_ids.length; // @ToDo: BaseLayer入れない?
    }


    /**
     * @internal
     */
    get contains_v0(): boolean
    {
        return this._contains_v0;
    }


    /** @internal */
    isInitializing(): boolean { return this._pending_additions > 0; }


    /**
     * DemLayerを追加
     *
     * root_flakeが未生成の場合は無効(Promise)
     * @param dem_provider DEM プロバイダ
     * @param options      追加のオプション
     */
    async add( dem_provider: DemProvider, options?: DemLayerCollection.AddOption ): Promise<DemLayer>
    {
        const layer_id = ++this._layer_id_counter;
        const dem_layer = new DemLayer( this, dem_provider, options );
        ++this._pending_additions;
        try {
            await dem_layer.init();
            this._layer_ids.push( layer_id );
            this._layers.set( layer_id, dem_layer );
            await this.viewer.globe.addLayer( layer_id );

            this.onChangeLayerVisibility();
            const version = dem_layer.getVersion();
            if ( version.major === 0 ) {
                console.warn( "A legacy DEM format has been added. This may affect display and performance." );
                this._contains_v0 = true;
            }

            return dem_layer;
        }
        catch ( exc ) {
            this._layers.delete( layer_id );
            const index = this._layer_ids.indexOf( layer_id );
            // init() で失敗したときは、まだ _layer_ids に入っていない
            if ( index !== -1 ) {
                this._layer_ids.splice( index, 1 );
            }
            dem_layer.dispose();
            throw exc;
        }
        finally {
            --this._pending_additions;
        }
    }


    /**
     * レイヤーのインデックスを検索
     *
     * @param layer レイヤー
     * @return インデックス（レイヤーがコレクションに含まれない場合は `-1` ）
     */
    indexOf( layer: DemLayer ): number
    {
        for ( const [id, l] of this._layers.entries() ) {
            if ( layer === l ) {
                return this._layer_ids.indexOf( id );
            }
        }
        return -1;
    }


    /**
     * DemLayerを削除
     *
     * @param indexOrLayer 削除対象か削除対象のインデックス
     */
    remove( indexOrLayer: number | DemLayer ): DemLayer | null
    {
        let index: number;
        let layer_id: number;
        let layer: DemLayer;

        FIND_LAYER: {
            if ( typeof indexOrLayer === "number" ) {
                index = indexOrLayer;
                if ( index < 0 || index >= this._layer_ids.length ) {
                    return null;
                }
                layer_id = this._layer_ids[index];
                const l = this._layers.get( layer_id );
                cfa_assert( l );
                layer = l;
            }
            else {
                layer = indexOrLayer;
                for ( const [id, l] of this._layers.entries() ) {
                    if ( layer === l ) {
                        index = this._layer_ids.indexOf( id );
                        layer_id = id;
                        break FIND_LAYER;
                    }
                }
                return null;
            }
        }

        // remove from data model
        this._layer_ids.splice( index, 1 );
        this._layers.delete( layer_id );

        // dispose and notify
        layer.dispose();
        const root_flake = this._viewer.globe.root_flake;
        root_flake.binary_manager.removeDemBinaryLayerFromList( layer_id );

        return layer;
    }


    /**
     * Pole を切り替える
     *
     * @param pole_info Pole情報
     */
    setPole( pole_info: Viewer.PoleInfo ): void
    {
        // すべての DEM の ρ を合わせる
        const rho = this._resolution_power;

        this._npole_height = pole_info?.north_height ?? 0.0;
        this._spole_height = pole_info?.south_height ?? 0.0;

        // 極地オプション
        this._npole_layer = new DemLayer( this, new FlatDemProvider( { rho, height: this._npole_height } ) );
        this._spole_layer = new DemLayer( this, new FlatDemProvider( { rho, height: this._spole_height } ) );

        this.viewer.globe.onPoleInfoChanged( pole_info );
    }


    /** @internal */
    getResolutionPower(): number
    {
        return this._resolution_power;
    }


    getBaseLayer(): DemLayer {
        return this._base_layer;
    }


    getNPoleLayer(): DemLayer {
        return this._npole_layer;
    }


    getSPoleLayer(): DemLayer {
        return this._spole_layer;
    }


    /**
     * ID を指定して DemLayer を取得
     * @internal
     */
    getLayerById( layer_id: number ): DemLayer
    {
        const layer = this._layers.get( layer_id );
        cfa_assert( layer );
        return layer;
    }


    /**
     * 番号を指定して DemLayer を取得
     */
    getLayer( index: number ): DemLayer
    {
        if ( index < 0 || this._layer_ids.length <= index ) {
            throw new Error( "Out of bounds: " + index );
        }
        const layer_id = this._layer_ids[index];
        cfa_assert( layer_id );
        return this.getLayerById( layer_id );
    }


    /**
     * 可視状態のレイヤーの IDリスト を取得
     */
    getVisibleLayerIds(): number[]
    {
        const visible_ids: number[] = [];
        if ( this._base_layer.visibility ) {
            visible_ids.push( DemLayerCollection.BASE_ID );
        }
        for ( const id of this._layer_ids ) {
            const layer = this.getLayerById( id );
            if ( layer.visibility && layer.root_status === DemLayer.RootState.READY ) {
                visible_ids.push( id );
            }
        }
        return visible_ids;
    }


    /**
     * (BASE 含む)全レイヤーのレスポンス待ちのリクエスト数を取得
     *
     * @return  レスポンス待ちのリクエスト数
     * @internal
     */
    getNumRequested(): number
    {
        let num_requested = 0;
        for( const id of this.all_layer_ids ) {
            num_requested += this.getLayerById( id ).getNumRequested();
        }
        return num_requested;
    }


    /**
     * DemLayer の表示状態が変更された時に呼び出される。
     * 
     * @internal
     */
    onChangeLayerVisibility(): void
    {
        let contains_v0 = false;
        const base_layer_version = this._base_layer.getVersion();
        if ( base_layer_version.major === 0 ) {
            contains_v0 = true;
        }
        for ( const id of this._layer_ids ) {
            const layer = this.getLayerById( id );
            if ( layer.visibility ) {
                const version = layer.getVersion();
                if ( version.major === 0 ) {
                    contains_v0 = true;
                    break;
                }
            }
        }

        this._contains_v0 = contains_v0;
    }


    // BaseレイヤーID
    static readonly BASE_ID: number = 0;
}



namespace DemLayerCollection {


/**
 * {@link DemLayerCollection.add} のオプション
 */
export interface AddOption {

    /**
     * プロバイダの出典を出典欄に出すか
     *
     * true のとき、レイヤと地表を表示している間、プロバイダの出典を
     * {@link mapray.Viewer.attribution_controller} の出典欄に出し、非表示か削除で取り下げる。
     * ロゴは {@link mapray.Attribution.Json.logo_display} を持つ出典のものだけ画面に出す。
     * 出典ダイアログには、この値に関係なく出典を出す。
     *
     * @defaultValue false
     */
    show_attributions?: boolean;

}


} // namespace DemLayerCollection



export default DemLayerCollection;
