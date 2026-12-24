import type { Vector2 } from "./GeoMath";
import AreaUtil from "./AreaUtil";
import DemBinary from "./DemBinary";
import type Globe from "./Globe";
import { DemState, type Quad } from "./Globe";
import { cfa_assert } from "./util/assertion";
import type DemLayer from "./DemLayer";
import DemLayerCollection from "./DemLayerCollection";
import GeoMath from "./GeoMath";
import DemSampler, { PixelInfo, NanState } from "./DemSampler";
import DemUtil from "./DemUtil";



/**
 * DemBinaryLayer の管理
 *
 * @internal
 */
class DemBinaryManager {

    private readonly _flake: Globe.Flake;

    private readonly _belt_y: number;

    private readonly _dem_layers: DemLayerCollection;

    private readonly _binary_layers: DemBinaryManager.DemBinaryLayer[];

    private _base_binary_layer: DemBinaryManager.DemBinaryLayer;

    private _prevent_split: boolean;


    constructor( flake: Globe.Flake )
    {
        this._flake = flake;
        this._belt_y = flake.belt.belt_y;
        this._dem_layers = flake.globe.dem_layers;
        this._binary_layers = [];
        const layer_id = DemLayerCollection.BASE_ID;
        this._base_binary_layer = new DemBinaryManager.DemBinaryLayer( layer_id, flake );
        this._binary_layers[layer_id] = this._base_binary_layer;
        this._prevent_split = true;
    }


    /**
     * Globeに登録された全てのレイヤIDを取得する
     *
     * この関数は DemBinaryManager 内のヘルパー関数である。
     * ~belt_y !== 0~ の場合には ~[DemLayerCollection.BASE_ID]~ を返す
     */
    getAllLayerIds(): number[]
    {
        return (
            this._belt_y !== 0 ? POLE_LAYER_IDS:
            this._dem_layers.all_layer_ids
        );
    }


    /**
     * Globeに登録された表示中のレイヤIDを取得する
     *
     * この関数は DemBinaryManager 内のヘルパー関数である。
     * ~belt_y !== 0~ の場合には ~[DemLayerCollection.BASE_ID]~ を返す
     */
    getVisibleLayerIds(): number[]
    {
        return (
            this._belt_y !== 0 ? POLE_LAYER_IDS:
            this._dem_layers.getVisibleLayerIds()
        );
    }


    /**
     * レイヤID に対応する DemLayer インスタンスを取得する。
     *
     * この関数は DemBinaryManager 内のヘルパー関数である。
     * ~belt_y !== 0~ の場合には DemLayer.NPoleLayer, DemLayer.SPoleLayer を返す
     */
    getDemLayer( layer_id: number ): DemLayer
    {
        return (
            this._belt_y < 0 ? this._dem_layers.getNPoleLayer():
            this._belt_y > 0 ? this._dem_layers.getSPoleLayer():
            this._dem_layers.getLayerById( layer_id )
        );
    }


    /**
     * root_flakeのベースdemBinaryLayerを作成し登録する
     * LOADEDのdemデータであること
     * @param layer_id レイヤーID
     * @param dem  ベース用のdemBinary
     */
    setupRootBinaryLayer( layer_id: number, data: DemBinary ): void
    {
        cfa_assert( this._flake.z === 0 );
        const binary_layer = this.newBinaryLayer( layer_id );
        binary_layer.data = data;
        binary_layer.state = DemState.LOADED;
        this.estimate();
        this.notifyChangeBbox();
    }


    /**
     * DemBinaryLayerを取得
     * @param layer_id 取得するLayer
     * @returns DemBinaryLayer
     */
    newBinaryLayer( layer_id: number ): DemBinaryManager.DemBinaryLayer
    {
        let binary_layer = this._binary_layers[layer_id];
        if ( !binary_layer ) {
            this._binary_layers[layer_id] = binary_layer = new DemBinaryManager.DemBinaryLayer( layer_id, this._flake );
            this.notifyChangeBbox();
        }
        return binary_layer;
    }


    /**
     * ベースdemBinaryを取得
     * Loadedの時はDemBianry, Requestedの時はunknown, それ以外の時がnullを返す
     * @return ベースのレイヤーが持つdemデータ
     */
    getBaseBinaryLayer(): DemBinaryManager.DemBinaryLayer
    {
        return this._base_binary_layer;
    }


    /**
     * bboxの変更フラグを伝える
     */
    notifyChangeBbox(): void
    {
        this._flake.belt.dem_area_updated.addTileArea( this._flake );
        this._flake.onChangeBbox();
    }


    /**
     * 次のレベルを読み進めるのを抑制すべきか
     */
    shouldPreventSplit()
    {
        return this._prevent_split;
    }


    /**
     * レイヤーを削除
     * DEMがリクエスト中であればキャンセルする
     * thisが所属するflakeの子孫flakeに対しても同様にレイヤーの削除を実行する
     * @param layer_id レイヤー識別用文字列
     */
    removeDemBinaryLayerFromList( layer_id: number ): void
    {
        const flake = this._flake;
        flake.binary_manager.cancelDemLayerRequest( layer_id );
        delete this._binary_layers[layer_id];
        this.notifyChangeBbox();

        const children = flake.children;
        for ( let i = 0; i < 4; ++i ) {
            const child = children[i];
            if ( child ) {
                child.binary_manager.removeDemBinaryLayerFromList( layer_id );
            }
        }
    }

    /**
     * 先祖 DEM タイルデータのリストを返却
     *
     * this が所属する flake 及びその祖先の visible なレイヤーで、それぞれ最も近い祖先の DEM タイルデータのリストを返す
     *
     * @returns DEM タイルデータのリスト
     */
    getNearestDemBinaries(): DemBinary[]
    {
        const visible_layer_ids = this.getVisibleLayerIds();
        const binaries: DemBinary[] = [];
        for ( const id of visible_layer_ids ) {
            const dem_binary = this.findNearestDemBinary( id );
            if ( dem_binary ) {
                binaries.push( dem_binary );
            }
        }

        return binaries;
    }


    getDemBinarySet( lod: number, cu: number, cv: number ): DemBinaryManager.DemBinarySet
    {
        const binaries: DemBinary[] = [];
        const dpows:[ number, number ] = [ 0, 0 ];
        let hash = "";
        let is_all_leaf = true;

        for ( const id of this.getVisibleLayerIds() ) {
            const dem_binary_layer = this._binary_layers[id];
            const dem_binary = this._getMeshDemBinary( id, lod );
            if ( dem_binary_layer && dem_binary ) {
                if ( dem_binary_layer.desc_nan_state === NanState.ALL_NAN ) continue;
                binaries.push( dem_binary );
                const layer_dpows = dem_binary.getDivisionPowers( this._flake, lod, cu, cv );
                hash += id + "/" + dem_binary.z + "/" + dem_binary.x + "/" + dem_binary.y + "/" + layer_dpows[0] + "/" + layer_dpows[1] + "/";
                if ( dem_binary_layer.desc_nan_state === NanState.NO_NAN ) {
                    dpows[0] = layer_dpows[0];
                    dpows[1] = layer_dpows[1];
                }
                else if( dem_binary_layer.desc_nan_state === NanState.PARTIAL_NAN ) {
                    dpows[0] = Math.max( dpows[0], layer_dpows[0], LOWER_LIMIT_DPOWS[0] );
                    dpows[1] = Math.max( dpows[1], layer_dpows[1], LOWER_LIMIT_DPOWS[1] );
                }
                is_all_leaf &&= dem_binary.isLeaf( this._flake.z, this._flake.x, this._flake.y );
            }
            else {
                console.log( `Cannot get dem_binary for ${id}` );
            }
        }

        return { binaries, dpows, hash, is_all_leaf };
    }


    /**
     * メッシュ用の DEM バイナリを取得
     * @param  lod        地表詳細レベル (LOD)
     * @param layer_id レイヤー識別用文字列。ベースのDemは[base]]
     * @return DEM タイルデータ
     */
    private _getMeshDemBinary( layer_id: number, lod: number ): DemBinary | null
    {
        const current_binary_layer = this.newBinaryLayer( layer_id );
        const zDesired = GeoMath.clamp( Math.round( lod + this._flake.belt.dem_zbias ), 0, current_binary_layer.dem_zlimit );

        const target_binary = this.findNearestDemBinary( layer_id, zDesired );
        if ( target_binary === null ) {
            return null;
        }

        // 上のレベルの DEM をリクエスト
        if ( target_binary.z < zDesired ) {
            const qlevel = target_binary.getQuadLevel( this._flake.z, this._flake.x, this._flake.y );
            if ( qlevel > 0 ) {
                this.requestAncestorDemTile( layer_id, Math.min( target_binary.z + qlevel, zDesired ) );
            }
        }

        return target_binary;
    }


    /**
     * 先祖 DEM タイルデータを検索
     *
     * this が所属する flake 及びその祖先の中で、現在キャッシュに存在する最大レベルの DEM タイルデータを検索する。
     *
     * @param layer_id レイヤー識別用文字列。ベースのDemは[base]
     * @param zlimit - 先祖レベルの上限(int) `0 <= zlimit <= this._flake.z`
     *
     * @returns 先祖 DEM タイルデータ
     */
    findNearestDemBinaryLayer( layer_id: number, zlimit: number = this._flake.z ): DemBinaryManager.DemBinaryLayer | null
    {
        let flake: Globe.Flake | null = this._flake;

        // zlimit の地表断片を検索
        for ( let z = flake.z; z > zlimit; --z ) {
            if ( flake.parent === null ) {
                return null;
            }
            flake = flake.parent;
        }

        // 次の DemBinary を持つ地表断片を検索
        while ( flake ) {
            const binary_layer = flake.binary_manager.newBinaryLayer( layer_id );
            if ( binary_layer.isLoaded() ) {
                return binary_layer;
            }
            flake = flake.parent;
        }

        return null;
    }


    /**
     * 先祖 DEM タイルデータを検索
     *
     * this が所属する flake 及びその祖先の中で、現在キャッシュに存在する最大レベルの DEM タイルデータを検索する。
     *
     * @param layer_id レイヤー識別用文字列。ベースのDemは[base]
     * @param zlimit - 先祖レベルの上限(int) `0 <= zlimit <= this._flake.z`
     *
     * @returns 先祖 DEM タイルデータ
     */
    findNearestDemBinary( layer_id: number, zlimit?: number ): DemBinary | null
    {
        const binary_layer = this.findNearestDemBinaryLayer( layer_id, zlimit );
        if ( binary_layer === null ) {
            return null;
        }
        return binary_layer.data;
    }


    /**
     * Flake 四隅の点について、最高精度の高さを取得する
     * @param dem_flake 指定された場合は、指定された Flake かその子孫のタイルデータに制限される
     * @return Flake 四隅の高さ
     */
    findHighestQuadHeights( dem_flake: Globe.Flake = this._flake ): [number, number, number, number]
    {
        const flake = this._flake;
        const heights: [number, number, number, number] = [NaN, NaN, NaN, NaN];
        for ( const id of this.getVisibleLayerIds() ) {
            const data = dem_flake.binary_manager.findNearestDemBinary( id );
            if ( data === null ) {
                continue;
            }
            cfa_assert( data instanceof DemBinary );

            const sampler = data.newSampler( flake.z, DemSampler.CoordinateSystem.ALCS );
            const pow = Math.pow( 2, -flake.z );
            const dataHeights = sampler.sampleQuad( flake.x * pow, flake.y * pow, pow, pow, HEIGHTS_BUF );
            for ( let i=0; i<4; i++ ) {
                if ( !isNaN( dataHeights[i] ) ) {
                    heights[i] = dataHeights[i];
                }
            }
        }

        cfa_assert(
            !isNaN( heights[0] ) &&
            !isNaN( heights[1] ) &&
            !isNaN( heights[2] ) &&
            !isNaN( heights[3] )
        );

        return heights;
    }


    /*
     * requestHighestAccuracy(), ensureStyleFlake()にて使用
     */
    requestBaseDemTile( ze: number )
    {
        this.requestAncestorDemTile( DemLayerCollection.BASE_ID, ze );
    }


    /**
     * 地表断片を包含する DEM タイルデータを要求
     *
     * this を包含または this と一致する、ズームレベル ze の DEM タイルをサーバーに要求する。
     *
     * ただしすでにキャッシュにその DEM タイルが存在、または REQUESTED 状態のときは要求しない。
     *
     * FAILED 状態かつ ze > 0 のときは、再帰的に ze - 1 を要求する。
     *
     * 要求が最大数に達しているときは無視する。
     *
     * @param layer_id レイヤーID。ベースのDemは0
     * @param ze - DEM ズームレベル (>= 0, int)
     */
    requestAncestorDemTile( layer_id: number, ze: number ): void
    {
        const dem_layer = this.getDemLayer( layer_id );

        if ( dem_layer.is_reached_limit_num_request() ) {
            // 要求が最大数に達しているので受け入れない
            return;
        }

        let flake: Globe.Flake | null = this._flake;

        // zlimit の地表断片を検索
        const count = flake.z - ze;
        for ( let i = 0; i < count; ++i ) {
            // count <= this.z なので、ここで flake は root_flake には
            // ならない -> flake には親が存在
            if ( flake.parent === null ) {
                return;
            }
            flake = flake.parent;
        }

        while ( flake ) {
            const binary_layer = flake.binary_manager.newBinaryLayer( layer_id );
            const state = binary_layer.state;
            if ( state === DemState.LOADED || state === DemState.REQUESTED ) {
                // 要求する必要がない
                break;
            }
            else if ( state === DemState.FAILED ) {
                // 親でリトライ
                flake = flake.parent;
                continue;
            }
            else {
                // DEM タイルデータを要求
                // assert: state === DemState.NONE
                const abortController = new AbortController();
                // @ts-ignore
                binary_layer.data = abortController;
                const request = dem_layer.provider.requestTile( flake.z, flake.x, flake.y, { signal: abortController.signal } );
                binary_layer.state = DemState.REQUESTED;

                dem_layer.increment_num_requested();

                // eslint-disable-next-line @typescript-eslint/no-floating-promises
                ( async() => {
                    try {
                        const data = await request;
                        if ( dem_layer.isDisposed() ) {
                            // リクエスト後にレイヤーが削除された
                            return;
                        }
                        binary_layer.state = DemState.LOADED;
                        binary_layer.data = new DemBinary( flake.z, flake.x, flake.y, flake.belt.rho, data, dem_layer.containsNaN(), dem_layer.getVersion()  );

                        flake.belt.dem_area_updated.addTileArea( flake );
                    }
                    catch ( err ) { // データ取得に失敗
                        binary_layer.state = DemState.FAILED;
                        binary_layer.data = null;
                    }
                    finally {
                        dem_layer.decrement_num_requested();
                    }
                } )();

                break;
            }
        }
    }


    /**
     * ベースを含む全てのレイヤーの標高代表値を計算する
     */
    estimate(): boolean
    {
        let updated = false;
        for ( const id of this.getVisibleLayerIds() ) {
            const flag = this.newBinaryLayer( id ).estimate();
            updated ||= flag;
        }
        return updated;
    }


    /**
     * ベースを含む全てのレイヤーの標高代表値から全体の標高代表値を計算
     * @return 標高代表値
     */
    getDemLayerRepresentative(): { base_height: number,  height_min: number, height_max: number }
    {
        let height_min  = +Number.MAX_VALUE;
        let height_max  = -Number.MAX_VALUE;
        const ids       = this.getVisibleLayerIds();

        let prevent_split = false;
        const heights = [ NaN, NaN, NaN, NaN ];
        for ( let i = ids.length - 1; i >= 0; i-- ) {
            const id = ids[i];
            const binary_layer = this.newBinaryLayer( id );

            if ( binary_layer.desc_nan_state === NanState.ALL_NAN ) {
                continue;
            }

            if ( binary_layer.prevent_split ) {
                prevent_split = true;
            }

            const hs = binary_layer.base_heights;
            for ( let j=0; j<4; j++ ) {
                if ( isNaN( heights[j] ) ) heights[j] = hs[j];
            }

            if ( height_max < binary_layer.height_max ) height_max = binary_layer.height_max;
            if ( height_min > binary_layer.height_min ) height_min = binary_layer.height_min;
            if ( binary_layer.desc_nan_state === NanState.NO_NAN ) {
                break;
            }
        }

        this._prevent_split = prevent_split;
        if ( height_min > height_max ) {
            // 見えている層が全部 ALL_NAN
            return DemUtil.getNoDataRepresentative();
        }
        const base_height = ( heights[0] + heights[1] + heights[2] + heights[3] ) * 0.25;

        return { base_height, height_min, height_max };
    }


    /**
     * ベースを含む全レイヤーでリクエスト中のものを破棄する
     */
    dispose(): void
    {
        for ( const id of this.getAllLayerIds() ) {
            this.cancelDemLayerRequest( id );
        }
    }


    /**
     * レイヤーを指定してリクエスト中のものをキャンセルする
     * @param layer_id レイヤー識別用文字列。ベースのDemは[base]
     */
    cancelDemLayerRequest( layer_id: number ) {

        if ( !this._demLayerExists( layer_id ) ) return;

        const dem_binary_layer = this._binary_layers[layer_id];
        if ( dem_binary_layer && dem_binary_layer.state === DemState.REQUESTED ) {
            const abortController: DemBinary | AbortController | null = dem_binary_layer.data;
            if ( abortController instanceof AbortController ) {
                abortController.abort();
            }
        }
    }


    /**
     * 子孫のflakeのdemBinaryManager内でレイヤーを指定してリクエスト中のものを全てキャンセルする
     * @param layer_id レイヤー識別用文字列。ベースのDemは[base]
     */
    cancelRequestDescendant( layer_id: number ): void
    {
        this._cancelRequestChild( this._flake, layer_id );
    }


    /**
     * 子flakeのdemBinaryManager内でレイヤーを指定してリクエスト中のものをキャンセルする
     * @param flake フレーク
     * @param layer_id レイヤー識別用文字列。ベースのDemは[base]
     */
    private _cancelRequestChild( flake: Globe.Flake, layer_id: number ): void
    {
        if ( !this._demLayerExists( layer_id ) ) return;

        const children = flake.children;
        for ( let i = 0; i < 4; ++i ) {
            const child = children[i];
            if ( child ) {
                child.binary_manager.cancelDemLayerRequest( layer_id );
                child.binary_manager._cancelRequestChild( child, layer_id );
            }
        }
    }


    /**
     * 全レイヤーがLOADEDの状態か
     * @return すべてLOADEDのとき'true', そうでないとき'false'
     */
    isAllLayerLoaded(): boolean
    {
        for ( const id of this.getVisibleLayerIds() ) {
            const binary_layer = this._binary_layers[id];
            if ( !binary_layer || !binary_layer.isLoaded() ) return false;
        }
        return true;
    }


    /**
     * ベースレイヤーを含めたlayer_idに対応したレイヤーが存在するか
     * @return 存在する場合'true', 存在しない場合は'false'
     */
    private _demLayerExists( layer_id: number ): boolean
    {
        return this.getAllLayerIds().indexOf( layer_id ) !== -1;
    }


    /**
     * 各レイヤーにおける最も詳細なDemBinaryのリストを返す
     * レイヤーの順番で格納される
     * @param ids 取得するレイヤIDのリスト
     * @param pos 基底タイル座標
     * @param request より確度が高いタイルを非同期に読み込むかを指定する (省略したら読み込まない)
     * @return ベースを含む最も詳細な DemBinary のリスト (idsと同じ順番)
     */
    findHighestDemList( ids: number[], pos: Vector2, request: boolean = false ): DemBinary[]
    {
        let flake: Globe.Flake | null = this._flake;

        let size = 2;  // 2^(flake.z + 1)
        let   xf = size * pos[0];
        let   yf = size * pos[1];
        const dem_binaries = new Array<DemBinary>( ids.length );

        while ( flake ) {
            for ( let i = 0; i < ids.length; i++ ) {
                const id = ids[i];
                const binary_layer = flake.binary_manager.newBinaryLayer( id );
                if ( binary_layer.isLoaded() ) {
                    dem_binaries[i] = binary_layer.data as DemBinary;
                    if ( request ) DemBinaryManager.requestHighestAccuracy( binary_layer.flake, pos, id );
                }
            }
            const u = GeoMath.clamp( Math.floor( xf ), 0, size - 1 ) % 2;
            const v = GeoMath.clamp( Math.floor( yf ), 0, size - 1 ) % 2;
            flake = flake.children[u + 2*v];
            size *= 2;
            xf   *= 2;
            yf   *= 2;
        }

        return dem_binaries;
    }


    /**
     * 指定位置(基底タイル座標)の標高を取得
     * DEM Layerの最後尾からBaseまで順に調べて四隅とも値が取れた(= not NaNである)時点で高さ算出する
     * visibilityがfalseのDEM Layerについては対象としない
     * @param pos 基底タイル座標
     * @param request より確度が高いタイルを非同期に読み込むかを指定する (省略したら読み込まない)
     * @returns 欠落していない4点から算出した高さ (全てサンプルできない場合は0を返す)
     */
    getElevation( pos: Vector2, request: boolean = false ): number
    {
        const data_list = this.findHighestDemList( this.getVisibleLayerIds(), pos, request );
        for ( let i = data_list.length - 1; i >= 0; i-- ) {
            // 標高をサンプル
            const data = data_list[i];
            const sampler = data.newLinearSampler( DemSampler.CoordinateSystem.ALCS );
            const v = sampler.sample( pos[0], pos[1] );
            if ( !isNaN( v ) ) return v;
        }
        return 0;
    }


    /**
     * 現存する最も詳細なDemデータが持つqlevel上のレベルのデータをリクエストする
     * また、そのレベルまでの子孫flakeを新たに作成する
     *
     * @param flake 最もzレベルの高いflake
     * @param pos 基底タイル座標
     * @param layer_id レイヤー識別用文字列。ベースのDemは[base]
     */
    static requestHighestAccuracy( flake: Globe.Flake, pos: Vector2, layer_id: number ): void
    {
        const binary_layer = flake.binary_manager.newBinaryLayer( layer_id );
        if ( !binary_layer.isLoaded() ) return;

        const data = binary_layer.data as DemBinary;
        const qlevel = data.getQuadLevelDirect( pos[0], pos[1] );
        if ( qlevel == 0 ) {
            // さらに正確度が高い DEM タイルデータは存在しない
            return;
        }

        let  size = Math.round( Math.pow( 2, flake.z + 1 ) );
        let    xf = size * pos[0];
        let    yf = size * pos[1];

        for ( let i = 0; i < qlevel; ++i ) {
            const u = GeoMath.clamp( Math.floor( xf ), 0, size - 1 ) % 2;
            const v = GeoMath.clamp( Math.floor( yf ), 0, size - 1 ) % 2;
            flake = flake.newChild( u, v );
            size *= 2;
            xf   *= 2;
            yf   *= 2;
        }

        flake.binary_manager.requestAncestorDemTile( layer_id, flake.z );
    }
}



const POLE_LAYER_IDS = [DemLayerCollection.BASE_ID];



/**
 * @internal
 */
namespace DemBinaryManager {


export class DemBinaryLayer {

    private _layer_id: number;

    private _state: DemState;

    private _flake: Globe.Flake;

    private _data: DemBinary | null;

    private _dem_zlimit: number;

    /**
     * 標高代表値
     *
     * 前回の Za (DemBinary) だだし、標高代表が決定しているときは
     * `this` である。
     *
     * 初期状態は `null` である。
     */
    private _prev_za_dem: DemBinary | DemBinaryLayer | null;

    /**
     * 標高代表値
     *
     * 前回の Zr (DemBinary) である。
     *
     * 初期状態は `null` である。
     */
    private _prev_zr_dem: DemBinary | null;

    private _desc_nan_state: NanState;

    private _base_heights: [ number, number, number, number ];

    private _height_min: number;

    private _height_max: number;

    /**
     * 次のレベルを読むべき状態か
     */
    private _prevent_split: boolean;


    constructor( layer_id: number, flake: Globe.Flake )
    {
        this._layer_id = layer_id;
        this._state = DemState.NONE;

        this._flake = flake;

        this._data = null;
        this._prev_za_dem = null;
        this._prev_zr_dem = null;

        this._base_heights = [0, 0, 0, 0];
        this._height_min  = 0;
        this._height_max  = 0;

        this._dem_zlimit = 0;     // メッシュ生成時の DEM Z レベル上限 (Zb)

        this._desc_nan_state = NanState.NO_NAN;

        this._prevent_split = true;
    }


    get layer_id(): number { return this._layer_id; }


    get flake(): Globe.Flake { return this._flake; }


    set state( state: DemState ) { this._state = state; } // @ToDo: remove


    get state(): DemState { return this._state; }


    isLoaded() {
        const is_loaded = this._state === DemState.LOADED;
        if ( is_loaded ) {
            cfa_assert( this._data instanceof DemBinary );
        }
        return is_loaded;
    }

    get height_min(): number { return this._height_min; }


    get height_max(): number { return this._height_max; }


    get base_heights(): [number, number, number, number] { return this._base_heights; }


    get dem_zlimit(): number { return this._dem_zlimit; }


    get desc_nan_state(): NanState { return this._desc_nan_state; }


    get data(): DemBinary | null
    {
        return this._data;
    }

    set data( data: DemBinary | null ) // @ToDo: remove
    {
        this._data = data;
    }


    get prevent_split()
    {
        return this._prevent_split;
    }


    estimate(): boolean
    {
        if ( this._prev_za_dem === this ) {
            // 代表値は決定済みなので何もしない
            return false;
        }

        const flake = this._flake;
        const zg = this._flake.z;
        let zr_dem: DemBinary | null;

        const manager = this._flake.binary_manager;

        if ( zg < flake.belt.rho ) {
            zr_dem = manager.findNearestDemBinary( this._layer_id, zg );
            if ( zr_dem === null || zr_dem === this._prev_zr_dem ) {
                // 前回と代表値が変わらないので何もしない
                return false;
            }
            this._prev_zr_dem = zr_dem;
            this._estimate_low( zr_dem );
            this._dem_zlimit = zg;
        }
        else {
            const za_dem = manager.findNearestDemBinary( this._layer_id, zg - flake.belt.rho );
            if ( za_dem === null ) return false;

            if ( za_dem.isLeaf( zg, this._flake.x, this._flake.y ) ) {
                this._estimate_leaf( za_dem );
                this._prev_zr_dem = za_dem;
            }
            else {
                zr_dem = manager.findNearestDemBinary( this._layer_id, za_dem.z + flake.belt.rho );
                if ( zr_dem === null || za_dem === this._prev_za_dem && zr_dem === this._prev_zr_dem ) {
                    // 前回と代表値が変わらないので何もしない
                    return false;
                }
                this._prev_za_dem = za_dem;
                this._prev_zr_dem = zr_dem;
                this._estimate_high( za_dem, zr_dem );
            }
            this._dem_zlimit = za_dem.z + flake.belt.rho;
        }

        return true;
    }


    /**
     * 標高代表値を計算 (Zg < ρ)
     *
     * @param zr_dem  レベルが Zr の DEM
     */
    private _estimate_low( zr_dem: DemBinary ): void
    {
        const flake = this._flake;
        cfa_assert( this._flake.z < flake.belt.rho );

        const zg = this._flake.z;
        const xg = this._flake.x;
        const yg = this._flake.y;

        // avg_height 用の領域 y 座標に変換
        // ya = yg - 2^zg Floor[yg / 2^zg]
        // zg は ρ 未満なのでシフト演算で十分
        const ya = yg - ( 1 << zg ) * Math.floor( yg / ( 1 << zg ) );

        const dem_layer = flake.globe.dem_layers.getLayerById( this._layer_id );
        const avg_height = dem_layer.getAvgHeightMap( flake.belt.belt_y );
        let base_height = avg_height ? avg_height.sampleHeight( zg, xg, ya ) : 0.0;

        const version = dem_layer.getVersion();
        if ( version.major === 1 ) {
            if ( isNaN( base_height ) ) base_height = ( zr_dem.height_min + zr_dem.height_max ) * 0.5;
            const pixel_info = (
              avg_height ? avg_height.samplePixelInfo( zg, xg, ya ) :
              {
                range: [ zr_dem.height_min, zr_dem.height_max ],
                nan_state: zr_dem.nan_state
              }
            );
            if ( pixel_info ) {
                [ this._height_min, this._height_max ] = zg === zr_dem.z ? [ zr_dem.height_min, zr_dem.height_max ] : pixel_info.range;
                this._desc_nan_state = pixel_info.nan_state;
            }
            else {
                this._desc_nan_state = NanState.ALL_NAN;
            }
        }
        else if ( version.major === 0 ) {
            if ( isNaN( base_height ) ) base_height = zr_dem.base_height;
            this._height_min = zr_dem.height_min;
            this._height_max = zr_dem.height_max;
            this._desc_nan_state = zr_dem.nan_state;
        }
        else {
          throw new Error( "Unsupported version: " + version );
        }

        this._base_heights = [base_height, base_height, base_height, base_height];

        if ( zr_dem.z == zg || zr_dem.isLeaf( zg, xg, yg ) ) {
            // 標高代表値が確定した
            this._prev_za_dem = this;
        }
        this._prevent_split = false;
    }


    /**
     * 標高代表値を計算 (Zg >= ρ && !L(Za))
     *
     * @param za_dem  レベルが Za の DEM
     * @param zr_dem  レベルが Zr の DEM
     */
    private _estimate_high( za_dem: DemBinary, zr_dem: DemBinary ): void
    {
        const flake = this._flake;
        const zg = flake.z;
        const xg = flake.x;
        const yg = flake.y;

        const ze = za_dem.z;  // -> za
        const rho = flake.belt.rho;

        this._getQuadHeights( za_dem, this._base_heights );

        const version = flake.globe.dem_layers.getLayerById( this._layer_id ).getVersion();
        if ( version.major === 1 ) {
            const pixel_info = this._getPixelInfo( za_dem );
            if ( pixel_info ) {
                [ this._height_min, this._height_max ] = zg === zr_dem.z ? [ zr_dem.height_min, zr_dem.height_max ] : pixel_info.range;
                this._desc_nan_state = pixel_info.nan_state;
            }
            else {
                this._desc_nan_state = NanState.ALL_NAN;
            }
        }
        else if ( version.major === 0 ) {
            if ( zg - zr_dem.z < rho ) {
                this._height_min = zr_dem.height_min;
                this._height_max = zr_dem.height_max;
                this._desc_nan_state = zr_dem.nan_state;
                if ( this._desc_nan_state === NanState.NO_NAN ) {
                    if ( isNaN( this._base_heights[0] ) ) this._base_heights[0] = zr_dem.base_height;
                    if ( isNaN( this._base_heights[1] ) ) this._base_heights[1] = zr_dem.base_height;
                    if ( isNaN( this._base_heights[2] ) ) this._base_heights[2] = zr_dem.base_height;
                    if ( isNaN( this._base_heights[3] ) ) this._base_heights[3] = zr_dem.base_height;
                }
            }
            else {
                const heights = this._getQuadHeights( zr_dem, HEIGHTS_BUF );
                let max = -Number.MAX_VALUE;
                let min = Number.MAX_VALUE;
                let count = 0;
                for ( const h of heights ) {
                    if ( isNaN( h ) ) continue;
                    max = Math.max( max, h );
                    min = Math.min( min, h );
                    count++;
                }

                if ( count === 0 ) {
                    this._height_min = zr_dem.height_min;
                    this._height_max = zr_dem.height_max;
                    this._desc_nan_state = (
                        isNaN( this._height_min ) ? NanState.ALL_NAN :
                        NanState.PARTIAL_NAN
                    );
                }
                else {
                    this._height_min = min;
                    this._height_max = max;
                    this._desc_nan_state = (
                        isNaN( this._height_min ) ? NanState.ALL_NAN :
                        count === 4 ? NanState.NO_NAN :
                        NanState.PARTIAL_NAN
                    );
                }
            }
        }
        else {
            throw new Error( "Unsupported version: " + version );
        }

        if ( ze < zg - rho ) {
            // 上のレベルの DEM をリクエスト
            const qlevel = za_dem.getQuadLevel( zg, xg, yg );
            // assert: qlevel > 0
            this._flake.binary_manager.requestAncestorDemTile( this._layer_id, Math.min( ze + qlevel, zg - rho ) );
        }
        else if ( zr_dem.z == zg || zr_dem.isLeaf( zg, xg, yg ) ) {
            // 標高代表値が確定した
            // assert: ze == zg - ρ
            this._prev_za_dem = this;
        }

        this._prevent_split = (
            ( za_dem.z !== zg - rho ) && // min and max is reliable
            this._height_max - this._height_min > 2 * AreaUtil.calcAlpha( flake ) // height of the bbox is low
        );
    }


    /**
     * 標高代表値を計算 (Zg >= ρ && L(Za))
     *
     * @param za_dem  レベルが Za の DEM
     */
    private _estimate_leaf( za_dem: DemBinary ): void
    {
        this._getQuadHeights( za_dem, this._base_heights );

        let max = -Number.MAX_VALUE;
        let min = Number.MAX_VALUE;
        let count = 0;
        for ( const h of this._base_heights ) {
            if ( isNaN( h ) ) continue;
            max = Math.max( max, h );
            min = Math.min( min, h );
            count++;
        }

        if ( count === 0 ) {
            this._height_min = za_dem.height_min;
            this._height_max = za_dem.height_max;
            this._desc_nan_state = NanState.ALL_NAN;
        }
        else {
            this._height_min = min;
            this._height_max = max;
            this._desc_nan_state = count === 4 ? NanState.NO_NAN : NanState.PARTIAL_NAN;
        }

        // 標高代表値が確定した
        this._prev_za_dem = this;
        this._prevent_split = false;
    }


    private _getQuadHeights( data: DemBinary, dst: Quad<number> ): Quad<number>
    {
        const { x, y, z } = this._flake;
        const pow = Math.pow( 2, -z );

        const sampler = data.newSampler( z, DemSampler.CoordinateSystem.ALCS );
        return sampler.sampleQuad( x * pow, y * pow, pow, pow, dst );
    }


    private _getPixelInfo( data: DemBinary ): PixelInfo
    {
        const { x, y, z } = this._flake;
        const pow = Math.pow( 2, -z );

        const sampler = data.newPixelInfoSampler( DemSampler.CoordinateSystem.ALCS );
        return sampler.sample( x * pow, y * pow );
    }
}



export interface DemBinarySet {
    binaries: DemBinary[];
    dpows:[ number, number ];
    hash: string;
    is_all_leaf: boolean;
}




} // namespace DemBinaryManager



const HEIGHTS_BUF: [number, number, number, number] = [0, 0, 0, 0];



const  LOWER_LIMIT_DPOWS: [ number, number ] = [ 6, 6 ];



export default DemBinaryManager;
