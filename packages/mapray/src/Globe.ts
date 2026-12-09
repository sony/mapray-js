import type GpuTexture from "./gpu/GpuTexture";
import GeoMath, { Vector2, Vector3, Vector4 } from "./GeoMath";
import GeoPoint from "./GeoPoint";
import GLEnv from "./GLEnv";
import Ray from "./Ray";
import DemLayer from "./DemLayer";
import DemBinary from "./DemBinary";
import FlakeMesh from "./FlakeMesh";
import FlakeRenderObject from "./FlakeRenderObject";
import UpdatedTileArea from "./UpdatedTileArea";
import Mesh from "./Mesh";
import Entity from "./Entity";
import AreaUtil, { Area } from "./AreaUtil";
import type * as ViewerDefs from "./ViewerDefs";
import { StyleFlake } from "./vectile/style_flake";
import type { StyleManager } from "./vectile/style_manager";
import Util from "./util/Util";
import { cfa_assert } from "./util/assertion";
import DemLayerCollection from "./DemLayerCollection";
import DemBinaryManager from "./DemBinaryManager";
import DemSamplerMixer from "./DemSamplerMixer";
import DemSampler, { DemSamplerProvider, NanState } from "./DemSampler";
import GeoRegion from "./GeoRegion";
import ImageProvider from "./ImageProvider";

import type GlobeDebugPlugin from "./debug/GlobeDebugPlugin";


/**
 * 地表形状の管理
 * @internal
 */
class Globe {

    public readonly glenv: GLEnv;

    /**
     * Globe の状態
     */
    private _status: Globe.Status;

    /**
     * 準備が整った Belt インスタンス数
     */
    private _num_ready_belts: number;

    /**
     * Belt の Y 座標の下限
     */
    private _belt_lower_y: number;

    /**
     * Belt の Y 座標の上限
     */
    private _belt_upper_y: number;

    /**
     * すべての Belt インスタンス
     */
    private readonly _belts: Belt[];

    /**
     * DemLayerCollection インスタンス
     */
    private readonly _dem_layers: DemLayerCollection;

    private _debug_plugin?: GlobeDebugPlugin;

    private readonly _init = Util.withResolvers<void>();

    /**
     * @internal
     */
    private readonly cache: object = {};


    /**
     * @param glenv        - WebGL 環境
     * @param dem_provider - DEM プロバイダ
     * @param options      - 生成オプション
     */
    constructor( glenv: GLEnv,
                 dem_layers: DemLayerCollection,
                 options?: Option )
    {
        // 極地オプション
        const pole_opts = options?.pole_info;

        this.glenv        = glenv;
        this._dem_layers  = dem_layers;
        this._status      = Globe.Status.NOT_READY;
        this._num_ready_belts = 0;

        const pole_enabled = pole_opts?.enabled ?? false;
        this._belt_lower_y = pole_enabled ? GLOBE_BELT_LOWER_Y : 0;
        this._belt_upper_y = pole_enabled ? GLOBE_BELT_UPPER_Y : 0;

        this._belts = [];
        for ( let y = this._belt_lower_y; y <= this._belt_upper_y; ++y ) {
            this._belts.push( new Belt( this, y ) );
        }
    }


    async init() {
        await Promise.all( this._belts.map( belt => belt.init() ) );
    }


    get dem_layers(): DemLayerCollection
    {
        return this._dem_layers;
    }


    /**
     * Pole を切り替える
     *
     * @param pole_info Pole情報
     * @internal
     */
    async onPoleInfoChanged( pole_info: ViewerDefs.PoleInfo ): Promise<void>
    {
        const pole_enabled = pole_info?.enabled ?? false;
        this._belt_lower_y = pole_enabled ? GLOBE_BELT_LOWER_Y : 0;
        this._belt_upper_y = pole_enabled ? GLOBE_BELT_UPPER_Y : 0;

        // delete unnecessarily belts
        for ( let i = 0; this._belts[i].belt_y < this._belt_lower_y; ) {
            this._belts[i].dispose();
            this._belts.splice( i, 1 );
        }
        for ( let i = this._belts.length - 1; this._belt_upper_y < this._belts[i].belt_y; --i ) {
            this._belts[i].dispose();
            this._belts.splice( i, 1 );
        }

        // insert or replace belts
        for ( let y = this._belt_lower_y; y <= this._belt_upper_y; ++y ) {
            if ( y === 0 ) continue; // keep the main belt
            const belt = new Belt( this, y );
            await belt.init();
            // switch after initialization is complete
            const index = y - this._belt_lower_y;
            if ( this._belts[index] && this._belts[index].belt_y === y ) { // replace old belt
                if ( this._belts[index] ) this._belts[index].dispose();
                this._belts[index] = belt;
            }
            else {
                this._belts.splice( index, 0, belt ); // insert
            }
        }
    }


    /**
     * 領域 0/0/y に対応する `Belt` インスタンスを取得
     *
     * @param y - y 座標 (整数 [_belt_lower_y, _belt_upper_y])
     */
    private _belt( y: number ): Belt
    {
        cfa_assert( this._belt_lower_y <= y && y <= this._belt_upper_y );

        return this._belts[y - this._belt_lower_y];
    }


    /**
     * すべてのリクエストを取り消す
     */
    dispose()
    {
        this.setDebugPlugin( undefined );

        for ( let belt of this._belts ) {
            belt.dispose();
        }

        FlakeMesh.disposeCache( this, this.glenv );
    }

    /**
     * Globe 状態を取得
     */
    get status(): Globe.Status
    {
        return this._status;
    }

    /**
     * DEM が更新された領域を取得
     */
    get dem_area_updated(): UpdatedTileArea
    {
        // エンティティが対象の機能は、まだ中心 Belt のみ対応
        return this._belt( 0 ).dem_area_updated;
    }

    /**
     * 領域 0/0/0 に対応する基底 Flake を取得
     */
    get root_flake(): Globe.Flake
    {
        return this.getRootFlake( 0 );
    }

    /**
     * 領域 0/0/y に対応する基底 Flake を取得
     *
     * @param y - 領域 0/0/y の y にあたる値 (整数)
     *
     * @remarks
     *
     * `y` に指定できる範囲は {@link getRootYRange} により取得することがで
     * きる。
     */
    getRootFlake( y: number ): Globe.Flake
    {
        return this._belt( y ).root_flake;
    }

    /**
     * {@link getRootFlake} に指定できる `y` の範囲を取得
     *
     * `this` の有効期間は一定の範囲を返す。
     */
    getRootYRange(): { lower: number, upper: number }
    {
        return { lower: this._belt_lower_y, upper: this._belt_upper_y };
    }


    /**
     * @internal
     */
    async addLayer( layer_id: number ): Promise<void> {
        await this._belt( 0 ).addLayer( layer_id );
    }


    /**
     * @internal
     */
    onChangeDemLayerVisibility(): void
    {
        this._belt( 0 ).root_flake.onChangeDemLayerVisibility();
    }


    /**
     * 緯度経度に対応する基底タイル座標を取得する
     *
     * @param point: 変換する位置
     * @param dst: 結果を代入するベクトル
     * @return 基底タイル座標
     * @internal
     */
    getTilePos( point: GeoPoint, dst?: Vector2 ): Vector2
    {
        if ( !dst ) dst = GeoMath.createVector2();

        const lon = point.longitude;
        const lat = point.latitude;

        // 正規化緯経度 (Degrees)
        const _lon = lon + 180 * Math.floor( (90 - lat) / 360 + Math.floor( (90 + lat) / 360 ) );
        const nlat = 90 - Math.abs( 90 - lat + 360 * Math.floor( (90 + lat) / 360 ) );  // 正規化緯度 [-90,90]
        const nlon = _lon - 360 - 360 * Math.floor( (_lon - 180) / 360 );               // 正規化緯度 [-180,180)

        // 単位球メルカトル座標
        const mx = nlon * GeoMath.DEGREE;
        const my = GeoMath.invGudermannian( nlat * GeoMath.DEGREE );

        // 基底タイル座標 (左上(0, 0)、右下(1, 1))
        const dPI = 2 * Math.PI;
        dst[0] = mx / dPI + 0.5;
        dst[1] = 0.5 - my / dPI;

        return dst;
    }


    /**
     * 基底タイル座標に対応する緯度経度を取得する
     *
     * @param pos: 変換する基底タイル座標
     * @param dst: 結果を代入するGeoPoint
     * @return 緯度経度
     * @internal
     */
    getPointFromTilePos( pos: Vector2, dst?: GeoPoint ): GeoPoint
    {
        if ( !dst ) dst = new GeoPoint();

        // Mercator
        const mx = ( 2 * pos[0] - 1 ) * Math.PI;
        const my = ( 1 - 2 * pos[1] ) * Math.PI;

        // Lon,Lat (Degree)
        dst.longitude = mx / GeoMath.DEGREE;
        dst.latitude  = GeoMath.gudermannian( my ) / GeoMath.DEGREE;
        dst.altitude  = 0;

        return dst;
    }


    /**
     * 指定位置の標高を取得
     *
     * 指定した位置の標高を返す。
     * 現在メモリに存在する DEM データの中で最も正確度が高いデータから標高を計算する。
     * 引数を適切に指定すると、さらに正確度が高い DEM データがサーバーに存在すれば、それを非同期に読み込む。
     * そのため時間を置いてこのメソッドを呼び出すと、さらに正確な値が取得できることがある。
     * @param  point  位置
     * @param  request  より確度が高いタイルを非同期に読み込むかを指定する (省略したら読み込まない)
     * @return      標高 (Meters)
     */
    getElevation( point: GeoPoint, request: boolean = false ): number
    {
        const pos = this.getTilePos( point );
        if ( pos[1] < 0 || 1 < pos[1] ) {
            // @ToDo: 各 Belt の処理
            return 0;
        }
        return this._belt( 0 ).root_flake.binary_manager.getElevation( pos, request );
    }


    /**
     * 決まった細かさの DEM で標高を引く読み手を作る
     *
     * 計算結果が DEM の届き方に依ってはいけないとき (水面の汀線マップ) に使う。
     * @see {@link Globe.FixedDemReader}
     * @internal
     */
    createFixedDemReader(): Globe.FixedDemReader
    {
        return new Globe.FixedDemReader( this );
    }


    /**
     * 地球全体の標高の範囲を取得
     */
    getElevationRange(): { min: number, max: number }
    {
        cfa_assert( this.status === Globe.Status.READY );

        let min =  Number.MAX_VALUE;
        let max = -Number.MAX_VALUE;

        for ( const belt of this._belts ) {
            min = Math.min( belt.root_flake.height_min, min );
            max = Math.max( belt.root_flake.height_max, max );
        }

        return { min, max };
    }

    /**
     * エンティティ情報を更新
     *
     * getRenderObject() の前にエンティティの情報を更新する。
     *
     * @param producers
     */
    putNextEntityProducers( producers: Iterable<Entity.FlakePrimitiveProducer> ): void
    {
        // エンティティが対象の機能は、まだ中心 Belt のみ対応
        return this._belt( 0 ).putNextEntityProducers( producers );
    }

    /**
     * レスポンス待ちのリクエスト数を取得
     *
     * @return  レスポンス待ちのリクエスト数
     * @internal
     */
    getNumRequested(): number
    {
        let count = 0;

        for ( const belt of this._belts ) {
            count += belt.getNumRequested();
        }

        return count;
    }


    /**
     * キャッシュ内にあるFlakeのうち、該当する位置に対応した最も詳細なレベルのFlakeを返す
     *
     * 基底タイル座標 (左上(0, 0)、右下(1, 1)) [xt, yt] の位置を含むflakeの最もzレベルが高いflakeを検索して返す。
     *
     * @param  xt  X 座標 (基底タイル座標系)
     * @param  yt  Y 座標 (基底タイル座標系)
     * @param  touch  アクセスフレームを更新
     * @param  limit_level  探索するレベル上限
     * @return キャッシュ内にある最も詳細なレベルのFlake
     */
    findHighestAccuracy( xt: number, yt: number, touch: boolean = true, limit_level: number = 1000 ): Globe.Flake | null
    {
        const yp = Math.floor( yt );  // 対象の Belt を選択

        if ( yp < this._belt_lower_y || yp > this._belt_upper_y ) {
            // yt は範囲外
            return null;
        }

        return this._belt( yp ).findHighestAccuracy( xt, yt, touch, limit_level );
    }


    /**
     * 指定した Region を包含する最も粗いレベルの DEMを探索し、その標高値の 最小、最大 を返す
     * max には Region範囲の矢高が加算される
     * @param region GeoRegion
     * @internal
     */
    findRegionHeightsWithArcHeight( region: GeoRegion ): { min: number, max: number } | null
    {
        if ( region.is_empty ) {
            return null;
        }

        const southWest = region.getSouthWest();
        const northEast = region.getNorthEast();

        const swPos = this.getTilePos( southWest );
        const nePos = this.getTilePos( northEast );

        const pitch = Math.max(
            Math.abs( nePos[0] - swPos[0] ),
            Math.abs( nePos[1] - swPos[1] )
        );
        let level_pitch = 0;
        let limit_level = 0;
        for ( let i = 0; i < 40; ++i ) {
            const p = Math.pow( 2, -i );
            if ( p < pitch ) break;
            level_pitch = p;
            limit_level = i;
        }
        const swLonIndex = Math.floor( swPos[0] / level_pitch );
        const neLonIndex = Math.floor( nePos[0] / level_pitch );
        const swLatIndex = Math.floor( swPos[1] / level_pitch );
        const neLatIndex = Math.floor( nePos[1] / level_pitch );

        const xt_list = [];
        const yt_list = [];

        xt_list.push( swPos[0] );
        yt_list.push( swPos[1] );

        if ( swLonIndex !== neLonIndex ) xt_list.push( nePos[0] );
        if ( swLatIndex !== neLatIndex ) yt_list.push( nePos[1] );

        let max: number | undefined;
        let min: number | undefined;

        for ( const xt of xt_list ) {
            for ( const yt of yt_list ) {
                const flake = this.findHighestAccuracy( xt, yt, false, limit_level );
                if ( flake ) {
                    if ( max === undefined || max < flake.height_max ) max = flake.height_max;
                    if ( min === undefined || min > flake.height_min ) min = flake.height_min;
                }
            }
        }

        if ( max === undefined || min === undefined ) {
            return null;
        }

        // add arc height
        max += Globe.getArcHeight( northEast, southWest ); // @ToDo: remove this

        return { min, max };
    }


    /**
     * 地表面(高度0)での2地点間の円弧高さを算出
     *
     * 円弧の矢高（2地点を結ぶ線分と円弧において、線分上の任意の点pにおいて線分に垂直な方向に伸ばした直線と円弧の交点との距離をdとした時dの最大値）
     * GeoMath.DEGREE を半径とする真球として計算する。
     * @internal
     * @param  from
     * @param  to
     * @return arc 高さ(m)
     */
    static getArcHeight( from: GeoPoint, to: GeoPoint ): number
    {
        const from_vec = from.getAsGocs( GeoMath.createVector3() );
        const   to_vec = to.getAsGocs( GeoMath.createVector3() );
        const cross = GeoMath.cross3( from_vec, to_vec, GeoMath.createVector3() );
        const theta = Math.atan2( GeoMath.length3( cross ), GeoMath.dot3( from_vec, to_vec ) );
        return GeoMath.EARTH_RADIUS * ( 1.0 - Math.cos( theta / 2.0 ) );
    }


    /**
     * 現行の標高 (複数) を取得
     *
     * 現在メモリーにある最高精度の標高値を一括で取得する。
     *
     * まだ DEM データが存在しない、または経度, 緯度が範囲外の場所は標高を 0 とする。
     *
     * このメソッドは DEM のリクエストは発生しない。また DEM のキャッシュには影響を与えない。
     *
     * 一般的に画面に表示されていない場所は標高の精度が低い。
     *
     * @param  num_points  入出力データ数
     * @param  src_array   入力配列 (経度, 緯度, ...)
     * @param  src_offset  入力データの先頭インデックス
     * @param  src_stride  入力データのストライド
     * @param  dst_array   出力配列 (標高, ...)
     * @param  dst_offset  出力データの先頭インデックス
     * @param  dst_stride  出力データのストライド
     * @return dst_array
     *
     * @see {@link Viewer.getElevations}
     */
    getElevations<T extends Float64Array|number[]>( num_points: number, src_array: Float64Array|number[], src_offset: number, src_stride: number, dst_array: T, dst_offset: number, dst_stride: number ): T
    {
        const root_binary_manager = this._belt( 0 ).root_flake.binary_manager;
        let src_index = src_offset;
        let dst_index = dst_offset;

        if ( this._status !== Globe.Status.READY ) {
            for ( let i = 0; i < num_points; ++i ) {
                dst_array[dst_index] = 0;
                dst_index += dst_stride;
            }
            return dst_array;
        }

        for ( let i = 0; i < num_points; ++i ) {
            // 経緯度 (Degrees)
            const lon = src_array[src_index];
            const lat = src_array[src_index + 1];

            const pos = this.getTilePos( GEO_POINT_BUF.setFromArray( [lon, lat] ) );
            if ( pos[1] < 0 || 1 < pos[1] ) {
                // @ToDo: 各 Belt の処理
                dst_array[dst_index] = 0;
            }
            else {
                dst_array[dst_index] = root_binary_manager.getElevation( pos );
            }

            src_index += src_stride;
            dst_index += dst_stride;
        }

        return dst_array;
    }

    /**
     * 地表断片とレイの交点までの距離を検索
     *
     * 地球全体 `this` と線分 (`ray.position` を始点とし、そこから
     * `ray.direction` 方向に `limit` 距離未満にある点) との交点の中で、
     * 始点から最も近い交点までの距離を返す。
     *
     * ただし地球全体と線分が交差しないときは `limit` を返す。
     *
     * 事前条件: `this.status` === `Status.READY`
     *
     * @param ray   - `ray.position` を始点として `ray.direction` 方向に伸びる半直線
     * @param limit - この距離までの交点を検索
     * @param both_sides - 表面、裏面両方の交差判定を行うか
     *
     * @returns `ray.position` から交点までの距離、ただし交差しなかったときは `limit`
     */
    findRayDistance( ray: Ray, limit: number, both_sides: boolean = false ): number
    {
        let dmin = limit;

        for ( const belt of this._belts ) {
            dmin = belt.root_flake.findRayDistance( ray, dmin, both_sides );
        }

        return dmin;
    }


    /**
     * フレームの最後の処理
     */
    endFrame(): void
    {
        for ( const belt of this._belts ) {
            belt.endFrame();
        }
    }

    /**
     * Globe の状態を更新
     *
     * @internal
     */
    public updateStatus( status: Globe.Status, err: unknown | null ): void
    {
        if ( this._status !== Globe.Status.NOT_READY ) {
            // 状態は決定済みなので無視
            // _num_ready_belts も数えない
            return;
        }

        if ( status === Globe.Status.READY ) {
            ++this._num_ready_belts;
            if ( this._num_ready_belts === this._belts.length ) {
                // 状態は READY に決定
                this._status = status;
                this._init.resolve();
            }
        }
        else if ( status === Globe.Status.FAILED ) {
            // 状態は FAILED に決定
            this._status = status;
            let message = "Failed to load globe";
            if ( err ) {
                message += ": " + (err instanceof Error ? err.message : err);
            }
            this._init.reject( new Error( message ) );
        }
    }


    /**
     * @internal
     */
    public get init_promise() {
        return this._init.promise;
    }


    /**
     * デバッグ表示プラグインを装着する
     *
     * `undefined` を指定すると取り外し、プラグインが確保した GL リソースを破棄する。
     *
     * @internal
     */
    setDebugPlugin( plugin: GlobeDebugPlugin | undefined ): void
    {
        if ( this._debug_plugin === plugin ) return;

        this._debug_plugin?._detach();
        this._debug_plugin = plugin;
        plugin?._attach( this );
    }


    /**
     * 装着中のデバッグ表示プラグイン
     *
     * @internal
     */
    get debug_plugin(): GlobeDebugPlugin | undefined
    {
        return this._debug_plugin;
    }
}


/**
 * {@link Globe} の生成オプションの型
 *
 * @see {@link Globe.constructor}
 */
export interface Option {

    /**
     * 極地情報
     *
     * @defaultValue {@link Viewer.PoleOption} の既定値
     */
    pole_info?: ViewerDefs.PoleInfo;

}


/**
 * 地球のベルト単位の管理
 *
 * このインスタンスは地球の領域 0/0/`y_coord` を管理する。
 */
class Belt {

    public readonly globe: Globe;

    public readonly glenv: GLEnv;

    public dem_layer!: DemLayer; // init 後に確定する

    public readonly belt_y: number;

    private _status: Globe.Status;

    private _dem_area_updated: UpdatedTileArea;

    private _prev_producers: Set<Entity.FlakePrimitiveProducer>;

    public rho!: number; // init 後に確定する

    public dem_zbias!: number; // init 後に確定する

    private _hist_stats: HistStats;

    private _flake_reduce_thresh: number;

    private _flake_reduce_factor: number;

    private _num_cache_flakes: number;

    private _num_touch_flakes: number;

    private _mesh_reduce_lower: number;

    private _mesh_reduce_thresh: number;

    private _mesh_reduce_factor: number;

    private _num_cache_meshes: number;

    private _num_touch_meshes: number;

    private _frame_counter: number;

    private readonly _root_flake: Globe.Flake;

    private _root_cancel_id: AbortController | undefined;

    /**
     * @param globe  - 親 Globe インスタンス
     * @param belt_y - Belt の y 座標 (整数)
     */
    constructor( globe: Globe,
                 belt_y: number )
    {
        this.globe  = globe;
        this.glenv  = globe.glenv;
        this.belt_y = belt_y;
        this._root_flake = new Flake( this, 0, 0, belt_y );

        this._status = Globe.Status.NOT_READY;
        this._dem_area_updated = new UpdatedTileArea();
        this._prev_producers = new Set();

        this._hist_stats = new HistStats();

        this._flake_reduce_thresh = 1.5;  // Flake 削減比率閾値
        this._flake_reduce_factor = 1.2;  // Flake 削減比率係数
        this._num_cache_flakes    = 1;    // キャッシュ内の Flake 数 (_root_flake と子孫の数)
        this._num_touch_flakes    = 0;    // 現行フレームでのアクセス Flake 数

        this._mesh_reduce_lower  = 300;   // Mesh 削減下限値
        this._mesh_reduce_thresh = 1.5;   // Mesh 削減比率閾値
        this._mesh_reduce_factor = 1.2;   // Mesh 削減比率係数
        this._num_cache_meshes   = 0;     // キャッシュ内の Mesh 数
        this._num_touch_meshes   = 0;     // 現行フレームでのアクセス Mesh 数

        this._frame_counter = 0;  // 現行フレーム番号

        this._root_cancel_id = undefined;
    }


    async init() {
        await this._setupRoot();
    }


    /**
     * すべてのリクエストを取り消す
     */
    dispose()
    {
        if ( this._status === Globe.Status.READY ) {
            // root の真子孫を破棄 (リクエストをキャンセル)

            // Status.READY のときは root_flake が存在する
            cfa_assert( this._root_flake !== null );

            for ( const child of this._root_flake.children ) {
                if ( child !== null ) {
                    child.dispose();
                }
            }

            // root 自身の StyleFlake リクエストをキャンセル
            this._root_flake.cancelStyleFlake();
        }
        else if ( this._status === Globe.Status.NOT_READY ) {
            // リクエスト中の root をキャンセル
            const request = this._root_cancel_id;
            if ( request ) {
                request.abort( "Globe disposed" );
            }
            this._root_cancel_id = undefined;
        }

    }

    /**
     * DEM が更新された領域を取得
     */
    get dem_area_updated(): UpdatedTileArea
    {
        return this._dem_area_updated;
    }

    /**
     * 基底 Flake を取得
     */
    get root_flake(): Globe.Flake
    {
        const flake = this._root_flake;
        flake.touch();
        return flake;
    }

    /**
     * フレーム番号
     * @internal
     */
    get frame_counter(): number
    {
        return this._frame_counter;
    }

    /** num_touch_flakes を増加 */
    increment_touch_flakes(): void
    {
        ++this._num_touch_flakes;
    }

    /** num_cache_flakes を増加 */
    increment_cache_flakes(): void
    {
        ++this._num_cache_flakes;
    }

    /** num_cache_flakes を減少 */
    decrement_cache_flakes(): void
    {
        --this._num_cache_flakes;
    }

    /** num_cache_meshes を増加 */
    increment_cache_meshes(): void
    {
        ++this._num_cache_meshes;
    }

    /** num_cache_meshes を減少 */
    decrement_cache_meshes(): void
    {
        --this._num_cache_meshes;
    }

    /** num_touch_meshes を増加 */
    increment_touch_meshes(): void
    {
        ++this._num_touch_meshes;
    }

    /**
     * エンティティ情報を更新
     *
     * getRenderObject() の前にエンティティの情報を更新する。
     *
     * @param producers
     */
    putNextEntityProducers( producers: Iterable<Entity.FlakePrimitiveProducer> ): void
    {
        let next_producers = new Set<Entity.FlakePrimitiveProducer>();

        // 追加、削除、更新のリストを作成
        let   added_producers = [];
        let updated_producers = [];

        for ( let prod of producers ) {
            let updated = prod.checkForUpdate();  // 更新チェックとクリア

            if ( this._prev_producers.has( prod ) ) {
                if ( updated ) {
                    // 更新された
                    updated_producers.push( prod );
                }
                this._prev_producers.delete( prod );
            }
            else {
                // 新規追加
                added_producers.push( prod );
            }

            next_producers.add( prod );
        }

        let removed_producers = this._prev_producers;

        // ツリーを更新
        for ( let prod of removed_producers ) {
            this._root_flake.removeEntityProducer( prod );
        }
        for ( let prod of added_producers ) {
            this._root_flake.addEntityProducer( prod );
        }
        for ( let prod of updated_producers ) {
            this._root_flake.updateEntityProducer( prod );
        }

        // 次の prev_producers を設定
        this._prev_producers = next_producers;
    }

    /**
     * リクエスト待ちの DEM タイルの個数を取得
     *
     * @return  リクエスト待ちの DEM タイルの個数
     * @internal
     */
    getNumRequested(): number
    {
        return this.globe.dem_layers.getNumRequested();
    }


    /**
     * 詳細は {@link Globe.findHighestAccuracy} を参照
     */
    findHighestAccuracy( xt: number, yt: number, touch: boolean, limit_level: number ): Globe.Flake | null
    {
        let flake = this._root_flake;
        if ( !flake ) {
            // まだ基底タイルが読み込まれていない
            return null;
        }

        let      size = 2;  // 2^(flake.z + 1)
        let        xf = size * xt;
        let        yf = size * yt;
        for ( let lv = 0; ; ++lv ) {
            const     u = GeoMath.clamp( Math.floor( xf ), 0, size - 1 ) % 2;
            const     v = GeoMath.clamp( Math.floor( yf ), 0, size - 1 ) % 2;
            const child = flake.children[u + 2*v];

            if ( touch ) flake.touch();

            if ( !child || lv === limit_level ) {
                // これ以上のレベルは存在しない
                break;
            }

            flake = child;
            size *= 2;
            xf   *= 2;
            yf   *= 2;
        }

        return flake;
    }


    /**
     * フレームの最後の処理
     */
    endFrame(): void
    {
        const max_touch_flakes = this._hist_stats.getMaxValue( this._num_touch_flakes );
        if ( this._num_cache_flakes > this._flake_reduce_thresh * max_touch_flakes ) {
            this._reduceFlakes( max_touch_flakes );
        }

        if ( this._num_cache_meshes > this._mesh_reduce_lower &&
            this._num_cache_meshes > this._mesh_reduce_thresh * this._num_touch_meshes ) {
            this._reduceMeshes();
        }

        this._dem_area_updated.clear();

        this._num_touch_flakes = 0;
        this._num_touch_meshes = 0;
        ++this._frame_counter;
    }

    /**
     * _root_flake, _avg_height, _status を設定するためのリクエスト
     */
    private async _setupRoot(): Promise<void>
    {
        try {
            const { binary_manager } = this._root_flake;
            const dem_layer = binary_manager.getDemLayer( DemLayerCollection.BASE_ID );
            await dem_layer.init();
            this.rho = dem_layer.getResolutionPower();
            this.dem_zbias = GeoMath.LOG2PI - this.rho + 1;  // b = log2(π) - ρ + 1
            await this._loadRootFlake( DemLayerCollection.BASE_ID );
            this._status = Globe.Status.READY;
            // @ts-ignore
            this._root_flake._createBbox();
            this.globe.updateStatus( this._status, null );
        }
        catch ( err ) {
            this._status = Globe.Status.FAILED;
            this.globe.updateStatus( this._status, err );
        }
    }


    /**
     * @internal
     */
    async addLayer( layer_id: number ): Promise<void>
    {
        cfa_assert( this.belt_y === 0 );
        try {
            await this.globe.init_promise;
            await this._loadRootFlake( layer_id );
        }
        catch ( err ) { // データ取得に失敗
            this._root_flake.binary_manager.removeDemBinaryLayerFromList( layer_id );
            throw err;
        }
    }


    private async _loadRootFlake( layer_id: number ): Promise<DemLayer>
    {
        const { z, x, y, binary_manager } = this._root_flake;

        const dem_layer = binary_manager.getDemLayer( layer_id );
        try {
            await dem_layer.init();
            const version = dem_layer.getVersion();
            if ( !DemBinary.SUPPORTED_DEM_VERSIONS.includes( version.major ) ) {
                throw new Error( `This DEM format version is not supported: ${version.major}.${version.minor}` );
            }
            const abortController = new AbortController();
            this._root_cancel_id = abortController;
            dem_layer.increment_num_requested();
            const data = await dem_layer.provider.requestTile( z, x, y, { signal: abortController.signal } );
            if ( dem_layer.isDisposed() ) {
                // リクエスト中に削除
                throw new Error( "disposed" );
            }
            const bin = new DemBinary( z, x, y, dem_layer.getResolutionPower(), data, dem_layer.containsNaN(), version );
            dem_layer.avg_height = bin.newAvgHeightMaps();
            binary_manager.setupRootBinaryLayer( layer_id, bin );
            dem_layer.root_status = DemLayer.RootState.READY;
            this._root_flake.onChangeDemLayerVisibility();
        }
        catch ( err ) {
            dem_layer.root_status = DemLayer.RootState.FAILED;
            throw err;
        }
        finally {
            dem_layer.decrement_num_requested();
            this._root_cancel_id = undefined;
        }

        return dem_layer;
    }


    private _reduceFlakes( max_touch_flakes: number ): void
    {
        // Flake を集めて、優先度で整列
        var flat_flakes = this._root_flake.flattenFlakes();
        // assert: flat_flakes.length == this._num_cache_flakes
        flat_flakes.sort( (a, b) => a.compareForReduce( b ) );

        // 優先度の低い Flake を削除
        var num_cache_flakes = Math.floor( this._flake_reduce_factor * max_touch_flakes );
        flat_flakes.slice( num_cache_flakes ).forEach( flake => flake.dispose() );
        // assert: this._num_cache_flakes == num_cache_flakes
    }


    private _reduceMeshes(): void
    {
        var flat_meshes = this._root_flake.flattenMeshes();
        // assert: flat_meshes.length == this._num_cache_meshes
        flat_meshes.sort( (a, b) => a.compareForReduce( b ) );

        var num_cache_meshes = Math.floor( this._mesh_reduce_factor * this._num_touch_meshes );
        flat_meshes.slice( num_cache_meshes ).forEach( mnode => mnode.dispose() );
        // assert: this._num_cache_meshes == num_cache_meshes
    }

}


/**
 * @internal
 */
namespace Globe {


/**
 * Globe 状態の列挙型
 *
 * @see {@link Globe.status}
 */
export const enum Status {

    /**
     * 準備中 (初期状態)
     */
    NOT_READY = '@@_NOT_READY',

    /**
     * 準備完了
     */
    READY = '@@_READY',

    /**
     * 失敗状態
     */
    FAILED = '@@_FAILED',

}


/**
 * 地表断片
 */
export class Flake implements Area {

    // from Area
    readonly z: number;
    readonly x: number;
    readonly y: number;

    private readonly _parent: Flake | null;

    readonly children: [Flake | null, Flake | null, Flake | null, Flake | null];

    /** @internal */
    public readonly belt: Belt;

    /** エンティティ辞書 */
    private _entity_map: Map<Entity.FlakePrimitiveProducer, boolean> | null;

    private _meshes: MeshNode[];

    private _style_flake: StyleFlake | null;

    private _base_height: number;

    private _height_dem_min: number;

    private _height_dem_max: number;

    private _height_entity_min?: number;

    private _height_entity_max?: number;

    private _entity_zlevel_range?: { min: number, max: number };

    private _quad_unit_vectors: Quad<Vector3>;
    private _center_unit_vector: Vector3;

    private _gocs_x_min: number;
    private _gocs_x_max: number;
    private _gocs_y_min: number;
    private _gocs_y_max: number;
    private _gocs_z_min: number;
    private _gocs_z_max: number;

    private _geo_min: Quad<Vector3>;
    private _geo_max: Quad<Vector3>;

    private _geo_bbox_planes:[ Vector4, Vector4, Vector4, Vector4, Vector4, Vector4 ]; // top, bottom, left, right, front, back

    private _aframe: number;

    readonly binary_manager: DemBinaryManager;

    private _bbox_changed: boolean;

    public mask: { texture: GpuTexture | null, isDirty: boolean, isCommonData?: boolean } | null = null;


    constructor( parent: Flake | Belt, z: number, x: number, y: number )
    {
        // 地表領域
        this.z = z;
        this.x = x;
        this.y = y;

        this.children = [null, null, null, null];

        // 起源 Globe
        if ( parent instanceof Flake ) {
            this._parent = parent;
            this.belt = parent.belt;
            this._entity_map = null;
        }
        else {
            this._parent = null;
            this.belt = parent;
            this._entity_map = new Map();
        }

        this.binary_manager = new DemBinaryManager( this );

        this._bbox_changed = false;

        // MeshNode
        this._meshes = [];

        // ベクトルタイル
        this._style_flake = null;

        this._base_height = 0;     // 平均標高 (h~)
        this._height_dem_min = 0;  // 最小標高 (h⇓)
        this._height_dem_max = 0;  // 最大標高 (h⇑)
        this._height_entity_min = undefined;
        this._height_entity_max = undefined;

        this._quad_unit_vectors = Flake._getQuadUnitVectors( this, [ GeoMath.createVector3(), GeoMath.createVector3(), GeoMath.createVector3(), GeoMath.createVector3() ] );
        this._center_unit_vector = Flake._getCenterUnitVector( this, GeoMath.createVector3() );

        // 境界箱 (AABB)
        this._gocs_x_min = 0;
        this._gocs_x_max = 0;
        this._gocs_y_min = 0;
        this._gocs_y_max = 0;
        this._gocs_z_min = 0;
        this._gocs_z_max = 0;

        // 境界箱 (Geo)
        this._geo_min = [ GeoMath.createVector3(), GeoMath.createVector3(), GeoMath.createVector3(), GeoMath.createVector3() ];
        this._geo_max = [ GeoMath.createVector3(), GeoMath.createVector3(), GeoMath.createVector3(), GeoMath.createVector3() ];
        this._geo_bbox_planes = [
            GeoMath.createVector4(),
            GeoMath.createVector4(),
            GeoMath.createVector4(),
            GeoMath.createVector4(),
            GeoMath.createVector4(),
            GeoMath.createVector4()
        ];

        this._bbox_changed = true;

        // キャッシュ管理
        this._aframe = -1;
        if ( this.belt ) {
            this.belt.increment_cache_flakes();
        }
    }


    get globe(): Globe
    {
        return this.belt.globe;
    }

    get bbox_min(): Vector3
    {
        return [ this._gocs_x_min, this._gocs_y_min, this._gocs_z_min ];
    }

    get bbox_max(): Vector3
    {
        return [ this._gocs_x_max, this._gocs_y_max, this._gocs_z_max ];
    }

    /**
     * GOCS 境界箱の中心と半分寸法を書き込む
     *
     * 影キャスタのカスケード錐台カリングなど、毎フレーム多数の断片を
     * 割当なしで判定したい呼び出し用。`dst[offset+0..2]` に中心 xyz、
     * `dst[offset+3..5]` に半分寸法 xyz を書き込む。
     *
     * @internal
     */
    getGocsBoundsCenterExtent( dst: Float64Array, offset: number ): void
    {
        dst[offset    ] = 0.5 * ( this._gocs_x_min + this._gocs_x_max );
        dst[offset + 1] = 0.5 * ( this._gocs_y_min + this._gocs_y_max );
        dst[offset + 2] = 0.5 * ( this._gocs_z_min + this._gocs_z_max );
        dst[offset + 3] = 0.5 * ( this._gocs_x_max - this._gocs_x_min );
        dst[offset + 4] = 0.5 * ( this._gocs_y_max - this._gocs_y_min );
        dst[offset + 5] = 0.5 * ( this._gocs_z_max - this._gocs_z_min );
    }

    get geo_bbox_min(): Quad<Vector3>
    {
        return this._geo_min;
    }

    get geo_bbox_max(): Quad<Vector3>
    {
        return this._geo_max;
    }

    /**
     * @internal
     */
    get center_unit_vector(): Vector3
    {
        return this._center_unit_vector;
    }

    get parent(): Flake | null
    {
        return this._parent;
    }

    /**
     * 基準の標高
     */
    get base_height(): number
    {
        return this._base_height;
    }

    /**
     * 最小の標高
     */
    get height_min(): number
    {
        if ( this._height_entity_min && this._height_entity_min < this._height_dem_min ) {
            return this._height_entity_min;
        }
        else {
            return this._height_dem_min;
        }
    }

    /**
     * 最大の標高
     */
    get height_max(): number
    {
        if ( this._height_entity_max && this._height_entity_max > this._height_dem_max ) {
            return this._height_entity_max;
        }
        else {
            return this._height_dem_max;
        }
    }



    /**
     * Flake中央における鉛直上向ベクトルを取得する
     * @param buf 値を格納するバッファ
     * @return Flake中央における鉛直上向ベクトル
     */
    getUpperDirection( buf: Vector3 ): Vector3
    {
        const pos = AreaUtil.getCenter( this, buf );
        return GeoMath.normalize3( pos, buf );
    }

    /**
     * 子 Flake を取得または生成
     * @param  u 子 Flake U 座標 (0 または 1)
     * @param  v 子 Flake V 座標 (0 または 1)
     * @return 子 Flake インスタンス
     */
    newChild( u: number, v: number ): Globe.Flake
    {
        var index = u + 2*v;
        var child = this.children[index];

        if ( !child ) {
            // 存在しないときは Flake を生成する
            child = new Flake( this, this.z + 1, 2*this.x + u, 2*this.y + v );
            this.children[index] = child;
        }

        const updated = (
            child.binary_manager.estimate() ||
            child._estimateFromEntity()
        );
        if ( updated || child._bbox_changed ) {
            child._bbox_changed = false;
            child._createBbox();
        }
        child.touch();
        return child;
    }

    /**
     * レンダリングオブジェクトを検索
     *
     * @param lod  地表詳細レベル (LOD)
     */
    getRenderObject( lod: number ): FlakeRenderObject
    {
        var η = Math.pow( 2, -lod ) * Flake.ε;  // 2^-lod ε

        var cu;  // 水平球面分割レベル
        if ( η <= 2 ) {
            cu = Math.max( Math.ceil( GeoMath.LOG2PI - this.z - GeoMath.maprayLog2( Math.acos( 1 - η ) ) ), 0 );
        }
        else {
            cu = 0;
        }

        var cosφ = this._getCosφ();
        var cv;  // 垂直球面分割レベル
        if ( η * cosφ <= 2 ) {
            cv = Math.max( Math.ceil( GeoMath.LOG2PI - this.z + GeoMath.maprayLog2( cosφ / Math.acos( 1 - η * cosφ ) ) ), 0 );
        }
        else {
            cv = 0;
        }

        var node = this._getMeshNode( lod, cu, cv );
        node.touch();

        return node.getRenderObject();
    }

    /**
     *this と交差する FlakePrimitiveProducer インスタンスの列挙子を取得
     */
    getEntityProducers(): Iterable<Entity.FlakePrimitiveProducer>
    {
        let entity_map = this._getEntityMap();
        return entity_map.keys();
    }

    /**
     * Flake ツリーに producer を追加
     *
     * 事前条件:
     *   - this._entity_map !== null
     *   - this と this の子孫に producer が存在しない
     *
     * @param producer
     */
    addEntityProducer( producer: Entity.FlakePrimitiveProducer ): void
    {
        cfa_assert( this._entity_map !== null );
        if ( this.mask ) {
            this.mask.isDirty = true;
        }

        switch ( producer.getAreaStatus( this ) ) {

        case Entity.AreaStatus.PARTIAL: {
            // エントリに producer を追加
            this._entity_map.set( producer, false );

            // 標高代表値を計算
            this._estimateFromEntity();

            // this の子孫も同様の処理
            for ( let child of this.children ) {
                if ( child && child._entity_map !== null ) {
                    child.addEntityProducer( producer );
                }
            }
        } break;

        case Entity.AreaStatus.FULL: {
            this._addEntityFullProducer( producer );
        } break;

        default: // Entity.AreaStatus.EMPTY
            break;
        }
    }

    /**
     * Flake ツリーに producer を追加
     *
     * 事前条件:
     *   - producer.getAreaStatus( this ) === Entity.AreaStatus.FULL
     *   - this._entity_map !== null
     *   - this と this の子孫に producer が存在しない
     *
     * @param producer
     */
    private _addEntityFullProducer( producer: Entity.FlakePrimitiveProducer ): void
    {
        cfa_assert( this._entity_map !== null );
        if ( this.mask ) {
            this.mask.isDirty = true;
        }

        // エントリに producer を追加
        this._entity_map.set( producer, true );

        // 標高代表値を計算
        this._estimateFromEntity();

        // this の子孫も同様の処理
        for ( let child of this.children ) {
            if ( child && child._entity_map !== null ) {
                child._addEntityFullProducer( producer );
            }
        }
    }

    /**
     * Flake ツリーから producer を削除
     *
     * 事前条件:
     *   - this._entity_map !== null
     * 事後条件:
     *   - this と this の子孫に producer が存在しない
     *
     * @param producer
     */
    removeEntityProducer( producer: Entity.FlakePrimitiveProducer ): void
    {
        cfa_assert( this._entity_map !== null );

        if ( !this._entity_map.has( producer ) ) {
            // もともと producer は this と this の子孫に存在しない
            return;
        }
        if ( this.mask ) {
            this.mask.isDirty = true;
        }

        // エントリから producer を削除
        this._entity_map.delete( producer );

        // 標高代表値を計算
        this._estimateFromEntity();

        // this に producer に対応するメッシュが存在すれば削除
        this._removeEntityMeshes( producer );

        // this の子孫も同様の処理
        for ( let child of this.children ) {
            if ( child && child._entity_map !== null ) {
                child.removeEntityProducer( producer );
            }
        }
    }

    /**
     * Flake ツリーの producer を更新
     *
     * 事前条件:
     *   - this._entity_map !== null
     *
     * @param producer
     */
    updateEntityProducer( producer: Entity.FlakePrimitiveProducer ): void
    {
        this.removeEntityProducer( producer );
        this.addEntityProducer( producer );
    }


    /**
     * thisを所持するflakeより子孫Flakeにレイヤー情報の変更を伝える
     */
    onChangeDemLayerVisibility(): void
    {
        this.onChangeBbox();
        for ( let i = 0; i < 4; ++i ) {
            const child = this.children[i];
            if ( child ) {
                child.onChangeDemLayerVisibility();
            }
        }
    }


    onChangeBbox()
    {
        this._bbox_changed = true;
    }


    /**
     * 地表断片とレイの交点までの距離を検索
     *
     * 地表断片 this と線分 (ray.position を始点とし、そこから ray.direction 方向に limit 距離未満にある点) との交点の中で、始点から最も近い交点までの距離を返す。
     *
     * ただし地表断片と線分が交差しないときは limit を返す。
     *
     * 事前条件: this.belt.status === Status.READY
     *
     * @param  ray    ray.position を始点として ray.direction 方向に伸びる半直線
     * @param  limit  この距離までの交点を検索
     * @param  both_sides  表面、裏面両方の交差判定を行うか
     * @return ray.position から交点までの距離、ただし交差しなかったときは limit
     */
    findRayDistance( ray: Ray, limit: number, both_sides: boolean = false ): number
    {
        const isInvisible = !( this.z > 1 ?
            this._hasIntersectionWithGeoBbox( ray, limit ):
            this._hasIntersectionWithGocsBbox( ray, limit )
        );

        if ( isInvisible ) {
            return limit;
        }

        const ids = this.binary_manager.getVisibleLayerIds();
        // eslint-disable-next-line consistent-this
        let dem_flake: Flake = this;
        FIND_DEM_FLAKE: while ( true ) {
            for ( let i = ids.length - 1; i > -1; i-- ) {
                const binary_layer = dem_flake.binary_manager.newBinaryLayer( ids[i] );
                if ( binary_layer.isLoaded() ) {
                    const data = binary_layer.data as DemBinary;
                    if ( data.nan_state !== NanState.ALL_NAN ) {
                        break FIND_DEM_FLAKE;
                    }
                }
            }

            // At least base layer of the root flake must be loaded.
            cfa_assert( dem_flake._parent !== null );

            dem_flake = dem_flake._parent;
        }

        if ( this.z - dem_flake.z === this.belt.rho ) {
            return this._findQuadRayDistance( ray, limit, dem_flake, both_sides );
        }
        else {
            let dmin = limit;
            for ( let v = 0; v < 2; ++ v ) {
                for ( let u = 0; u < 2; ++ u ) {
                    dmin = this.newChild( u, v ).findRayDistance( ray, dmin, both_sides );
                }
            }
            return dmin;
        }
    }


    /**
     * DemSampler を生成する
     * @returns DemSampler
     */
    private _newDemSampler(): DemSampler
    {
        const dem_binaries = this.binary_manager.getNearestDemBinaries();
        return new DemSamplerMixer( dem_binaries.map( dem_binary => dem_binary.newSampler( this.z, DemSampler.CoordinateSystem.MERCATOR ) ) );
    }


    /**
     * {@link StyleFlake} インスタンスを用意する。
     *
     * 対応する DEM データが存在しないときは `null` を返し、必要なら
     * DEM データをリクエストする。
     */
    ensureStyleFlake( style_manager: StyleManager ): StyleFlake | null
    {
        if ( this._style_flake !== null ) {
            // すでに持っている StyleFlake インスタンスを返す
            return this._style_flake;
        }

        // 直近の非 DemState.NONE の Flake インスタンスを検索
        let near_flake: Flake = this;

        while ( near_flake.binary_manager.getBaseBinaryLayer().state === DemState.NONE ) {
            // root_flake は常に DemState.LOADED なので、ここで
            // near_flake は root_flake ではない -> 親が存在する
            cfa_assert( near_flake._parent !== null );
            near_flake = near_flake._parent;
        }

        const near_layer = near_flake.binary_manager.getBaseBinaryLayer();
        if ( near_layer.state === DemState.FAILED ||
             near_layer.state === DemState.REQUESTED ) {
            // - DemState.FAILED のときは諦めて null を返す
            // - DemState.REQUESTED のときは一旦 null を返し、そのタイ
            //   ルを取得してから改めて判断する
            return null;
        }

        cfa_assert( near_layer.state === DemState.LOADED );
        const near_dem = near_layer.data as DemBinary;

        if ( near_dem.z === this.z ) {
            // near_dem は自身に完全に一致するので
            cfa_assert( near_flake === this );
            this._style_flake = new StyleFlake( style_manager, this._newDemSampler() );
        }
        else {
            cfa_assert( near_flake !== this );
            cfa_assert( near_dem.z < this.z );

            const qlevel = near_dem.getQuadLevel( this.z, this.x, this.y );
            if ( qlevel > 0 ) {
                // near_dem より相応しい DEM データがプロバイダに存在
                // するのでリクエスト
                this.binary_manager.requestBaseDemTile( Math.min( near_dem.z + qlevel, this.z ) );

                // 一旦 null を返し、リクエストしたタイルを取得してか
                // ら改めて判断する
                return null;
            }
            else {
                // near_dem は自身に一致しないが、葉タイルなので使用する
                this._style_flake = new StyleFlake( style_manager, near_flake._newDemSampler() );
            }
        }

        return this._style_flake;
    }

    /**
     * {@link StyleFlake} のリクエストを取り消してから、`StyleFlake` イン
     * スタンスを消去する。
     *
     * {@link StyleManager.__cancel} または {@link Globe.cancel} から呼び出される。
     */
    cancelStyleFlake(): void
    {
        if ( this._style_flake === null ) {
            // StyleFlake インスタンスが存在しないので何もしない
            return;
        }

        this._style_flake.cancelRequest();
        this._style_flake.dispose();
        this._style_flake = null;
    }

    /**
     * 自己と子孫を破棄
     */
    dispose(): void
    {
        var i;

        var parent = this._parent;
        if ( !parent ) {
            // すでに破棄済み
            return;
        }

        const belt = this.belt;

        // StyleFlake インスタンスを破棄
        if ( this._style_flake !== null ) {
            this._style_flake.dispose();
            this._style_flake = null;
        }

        // メッシュを破棄
        var meshes = this._meshes;
        while ( meshes.length > 0 ) {
            meshes[0].dispose();
        }

        // 子孫 Flake を破棄
        var children = this.children;
        for ( i = 0; i < 4; ++i ) {
            var child = children[i];
            if ( child ) {
                child.dispose();
            }
        }

        // 親 Flake から this を削除
        var pchildren = parent.children;
        for ( i = 0; i < 4; ++i ) {
            if ( pchildren[i] === this ) {
                pchildren[i] = null;
                break;
            }
        }

        // @ts-ignore
        this._parent = null;

        // DEM リクエストの取り消し
        this.binary_manager.dispose();

        // StyleFlake インスタンスの消去
        this.cancelStyleFlake();

        // Flake 数を減らす
        belt.decrement_cache_flakes();
    }

    /**
     * 指定した MeshNode インスタンスを削除
     */
    removeMeshNode( node: MeshNode ): void
    {
        // Flake から node ノードを削除
        const length = this._meshes.length;

        for ( let i = 0; i < length; ++i ) {
            if ( this._meshes[i] === node ) {
                this._meshes.splice( i, 1 );
                break;
            }
        }
    }

    /**
     * 自己と子孫の Flake リストを取得
     * @internal
     */
    flattenFlakes(): Flake[]
    {
        const list: Flake[] = [];
        this._flattenFlakes( list );
        return list;
    }

    /**
     * 自己と子孫の MeshNode リストを取得
     * @internal
     */
    flattenMeshes(): MeshNode[]
    {
        const list: MeshNode[] = [];
        this._flattenMeshes( list );
        return list;
    }

    /**
     * 削減用の Flake 比較
     * @param  other  比較対象
     * @return 比較値
     * @package
     */
    compareForReduce( other: Globe.Flake ): number
    {
        // 最近アクセスしたものを優先
        // 同じなら Z レベルが小さい方を優先
        var a = this;
        var b = other;
        var aframe = b._aframe - a._aframe;
        return (aframe !== 0) ? aframe : a.z - b.z;
    }

    private _flattenFlakes( list: Flake[] ): void
    {
        list.push( this );
        var children = this.children;
        for ( var i = 0; i < 4; ++i ) {
            var child = children[i];
            if ( child ) {
                child._flattenFlakes( list );
            }
        }
    }

    private _flattenMeshes( list: MeshNode[] ): void
    {
        Array.prototype.push.apply( list, this._meshes );
        var children = this.children;
        for ( var i = 0; i < 4; ++i ) {
            var child = children[i];
            if ( child ) {
                child._flattenMeshes( list );
            }
        }
    }

    /**
     * アクセスフレームを更新
     * @package
     */
    touch(): void
    {
        const belt = this.belt;
        if ( this._aframe !== belt.frame_counter ) {
            this._aframe = belt.frame_counter;
            belt.increment_touch_flakes();
        }
    }

    /**
     * this と先祖のアクセスフレームを更新
     *
     * 先祖が追い出されると子孫も一緒に消えるので、描画が辿らない Flake を残したいときは
     * 先祖まで触る。このフレームで触り済みの先祖に当たったら、そこから上も触り済み。
     * @package
     */
    touchUpward(): void
    {
        const frame = this.belt.frame_counter;
        for ( let flake: Flake | null = this; flake !== null && flake._aframe !== frame; flake = flake._parent ) {
            flake.touch();
        }
    }

    /**
     * メッシュノードを取得
     *
     * @param lod  地表詳細レベル (LOD)
     * @param cu   水平球面分割レベル
     * @param cv   垂直球面分割レベル
     *
     * @return メッシュノード
     */
    private _getMeshNode( lod: number, cu: number, cv: number ): MeshNode
    {
        const { binaries, dpows, hash, is_all_leaf } = this.binary_manager.getDemBinarySet( lod, cu, cv );

        // キャッシュに存在すれば、それを返す
        const meshes = this._meshes;
        for ( const mesh of meshes ) {
            if ( mesh.match( hash ) ) {
                return mesh;
            }
        }

        // キャッシュに存在しないので新規に生成
        const node = new MeshNode( this, dpows, binaries, hash );

        if ( this.z > 1 && is_all_leaf ) {
            // FlakeMesh 生成時に計算した min_height, max_height, base_height を Bbox 値として利用する
            this._base_height = node.base_mesh.base_height;
            this._height_dem_min = node.base_mesh.height_min;
            this._height_dem_max = node.base_mesh.height_max;
            this._updateBoundingBox_N();
            this._updateGeoBbox();
        }

        meshes.unshift( node );  // 検索効率のため先頭に追加
        return node;
    }


    /**
     * 画面上のFlakeのBboxの表示状態を取得する。
     *
     * @param clip_planes - クリップ平面配列
     */
    public getGocsBboxVisibilityState( clip_planes: Vector4[] ): BboxVisibilityState
    {
        const xmin = this._gocs_x_min;
        const xmax = this._gocs_x_max;
        const ymin = this._gocs_y_min;
        const ymax = this._gocs_y_max;
        const zmin = this._gocs_z_min;
        const zmax = this._gocs_z_max;

        let fully_visible = true;

        for ( let i = 0; i < clip_planes.length; ++i ) {
            const  p = clip_planes[i];
            const px = p[0];
            const py = p[1];
            const pz = p[2];
            const pw = p[3];

            // 以下がすべて成り立つとボックス全体は平面の裏側にある
            //   px*xmin + py*ymin + pz*zmin + pw < 0
            //   px*xmax + py*ymin + pz*zmin + pw < 0
            //   px*xmin + py*ymax + pz*zmin + pw < 0
            //   px*xmax + py*ymax + pz*zmin + pw < 0
            //   px*xmin + py*ymin + pz*zmax + pw < 0
            //   px*xmax + py*ymin + pz*zmax + pw < 0
            //   px*xmin + py*ymax + pz*zmax + pw < 0
            //   px*xmax + py*ymax + pz*zmax + pw < 0

            const c0 =  px*xmin + py*ymin;
            const c1 =  px*xmax + py*ymin;
            const c2 =  px*xmin + py*ymax;
            const c3 =  px*xmax + py*ymax;
            const c4 = -pz*zmin - pw;
            const c5 = -pz*zmax - pw;

            if ( c0 < c4 && c1 < c4 && c2 < c4 && c3 < c4 &&
                 c0 < c5 && c1 < c5 && c2 < c5 && c3 < c5 ) {
                // ボックス全体が平面の裏側にあるので見えない
                return BboxVisibilityState.INVISIBLE;
            }
            else if ( c0 >= c4 && c1 >= c4 && c2 >= c4 && c3 >= c4 &&
                      c0 >= c5 && c1 >= c5 && c2 >= c5 && c3 >= c5 ) {
                // ボックス全体が平面の表側にある
            }
            else {
                // ボックスが平面の表側、裏側に跨っている
                fully_visible = false;
            }
        }

        return fully_visible ? BboxVisibilityState.FULLY_VISIBLE : BboxVisibilityState.PARTIALLY_VISIBLE;
    }


    /**
     * 画面上のFlakeのBboxの表示状態を取得する。
     *
     * @param clip_planes - クリップ平面配列
     */
    public getGeoBboxVisibilityState( clip_planes: Vector4[] ): BboxVisibilityState
    {
        let min, max: Quad<Vector3>;

        if ( this.z < 2 ) {
            min = [
                GeoMath.createVector3([ this._gocs_x_min, this._gocs_y_min, this._gocs_z_min ]),
                GeoMath.createVector3([ this._gocs_x_max, this._gocs_y_min, this._gocs_z_min ]),
                GeoMath.createVector3([ this._gocs_x_max, this._gocs_y_max, this._gocs_z_min ]),
                GeoMath.createVector3([ this._gocs_x_min, this._gocs_y_max, this._gocs_z_min ])
            ];
            max = [
                GeoMath.createVector3([ this._gocs_x_min, this._gocs_y_min, this._gocs_z_max ]),
                GeoMath.createVector3([ this._gocs_x_max, this._gocs_y_min, this._gocs_z_max ]),
                GeoMath.createVector3([ this._gocs_x_max, this._gocs_y_max, this._gocs_z_max ]),
                GeoMath.createVector3([ this._gocs_x_min, this._gocs_y_max, this._gocs_z_max ])
            ];
        }
        else {
            min = this._geo_min;
            max = this._geo_max;
        }

        let completely_in_view = true;

        for ( let i = 1; i < clip_planes.length; ++i ) {
            const [ px, py, pz, pw ] = clip_planes[i];
            let bits = 0;
            for ( let j=0; j<4; j++ ) {
                if ( px * min[j][0] + py * min[j][1] + pz * min[j][2] + pw < 0 ) bits |= 1 << j;
                if ( px * max[j][0] + py * max[j][1] + pz * max[j][2] + pw < 0 ) bits |= 1 << j + 4;
            }
            if ( bits === 0xff ) {
                return BboxVisibilityState.INVISIBLE;
            }
            else if ( completely_in_view ) {
                if ( bits !== 0x00 ) {
                    completely_in_view = false;
                }
            }
        }

        return completely_in_view ? BboxVisibilityState.FULLY_VISIBLE : BboxVisibilityState.PARTIALLY_VISIBLE;
    }


    /**
     * Flake 4隅の Gocs 位置を計算する
     *
     * @param heights 4隅の標高
     */
    getQuadGocsPositions( heights: Quad<number>, dst: Quad<Vector3> ): Quad<Vector3>
    {
        for ( let i = 0; i < 4; i++ ) {
            const radius = GeoMath.EARTH_RADIUS + heights[i];
            GeoMath.scale3( radius, this._quad_unit_vectors[i], dst[i] );
        }
        return dst;
    }


    /**
     * Flake 4隅の Gocs 位置を計算する
     *
     * @param area 対象Area
     * @param heights 4隅の標高
     * @param dst 結果代入
     */
    private static _getQuadGocsPositions( area: Area, heights: Quad<number>, dst: Quad<Vector3> ) {
        Flake._getQuadUnitVectors( area, dst );
        for ( let i = 0; i < 4; i++ ) {
            const radius = GeoMath.EARTH_RADIUS + heights[i];
            GeoMath.scale3( radius, dst[i], dst[i] );
        }
        return dst;
    }


    private static _getGocsCenter( area: Area, height: number, dst: Vector3 ) {
        Flake._getCenterUnitVector( area, dst );
        return GeoMath.scale3( GeoMath.EARTH_RADIUS + height, dst, dst );
    }


    private static _getQuadUnitVectors( area: Area, dst: Quad<Vector3> ) {
        const msize = Math.pow( 2, 1 - area.z ) * Math.PI;
        const   mx0 = area.x * msize - Math.PI;
        const   my0 = Math.PI - area.y * msize;

        let index = 0;
        for ( let iv = 0, my = my0; iv < 2; ++iv, my -= msize ) {
            const ey    = Math.exp( my );
            const ey2   = ey * ey;
            const sinφ = (ey2 - 1) / (ey2 + 1);
            const cosφ =   2 * ey  / (ey2 + 1);
            for ( let iu = 0, mx = mx0; iu < 2; ++iu, mx += msize ) {
                const sinλ = Math.sin( mx );
                const cosλ = Math.cos( mx );

                const pos = dst[index];
                pos[0] = cosφ * cosλ;
                pos[1] = cosφ * sinλ;
                pos[2] = sinφ;

                index++;
            }
        }

        return dst;
    }


    private static _getCenterUnitVector( area: Area, dst: Vector3 ) {
        const msize = Math.pow( 2, 1 - area.z ) * Math.PI;
        const mx = (area.x + 0.5) * msize - Math.PI;
        const my = Math.PI - (area.y + 0.5) * msize;

        const ey = Math.exp( my );
        const ey2 = ey * ey;
        const sinφ = (ey2 - 1) / (ey2 + 1);
        const cosφ =   2 * ey  / (ey2 + 1);

        const sinλ = Math.sin( mx );
        const cosλ = Math.cos( mx );

        dst[0] = cosφ * cosλ;
        dst[1] = cosφ * sinλ;
        dst[2] = sinφ;
        return dst;
    }


    /**
     * 矢高の概算値を計算
     *
     * @internal
     */
    getSphericalHeightError(): number
    {
        if ( this.z === 0 ) return 2 * GeoMath.EARTH_RADIUS;
        let value = Flake._max_spherical_height_error[this.z];
        if ( value === undefined ) {
            const area = {
                z: this.z,
                x: 1 << ( this.z - 1 ),
                y: 1 << ( this.z - 1 ),
            };
            const [top_left, top_right, bottom_left, bottom_right] = Flake._getQuadGocsPositions( area, ZERO_HEIGHTS, VECTOR3_BUF );
            const sum = GeoMath.add3( top_left, top_right, top_left ); // re-use top_left for the sum
            GeoMath.add3( sum, bottom_left,  sum );
            GeoMath.add3( sum, bottom_right, sum );
            value = Flake._max_spherical_height_error[this.z] = GeoMath.EARTH_RADIUS - 0.25 * GeoMath.length3( sum );
        }
        return value;
    }


    /**
     * 領域内で絶対値が最小の緯度に対する余弦
     */
    private _getCosφ(): number
    {
        const z = this.z;
        const y = this.y;
        if ( z === 0 && y === 0 ) {
            // 0/x/0 は唯一赤道を跨ぐ領域なので
            // 絶対値が最小の緯度を 0 とする
            return 1;  // Cos[0]
        }
        else {
            const  p = Math.pow( 2, 1 - z );
            const y0 = Math.abs( 1 - p *  y      );
            const y1 = Math.abs( 1 - p * (y + 1) );
            const ey = Math.exp( Math.PI * Math.min( y0, y1 ) );
            return 2 * ey / (ey*ey + 1);  // Cos[φ] == Cos[gd[y]] == Sech[y]
        }
    }


    /**
     * 地表断片上の Entity のズームレベルの範囲
     */
    getEntityZlevelRange(): { min: number, max: number } | undefined
    {
        return this._entity_zlevel_range;
    }


    /**
     * this に交差する FlakePrimitiveProducer から標高代表値を計算する
     */
    private _estimateFromEntity(): boolean
    {
        let height_min = undefined;
        let height_max = undefined;
        let min: number | undefined = undefined;
        let max: number | undefined = undefined;
        let updated = false;

        const getZoomLevelRange = ( provider: ImageProvider ) => {
            const range = provider.getInfo().zoom_level_range;
            min = min ? Math.min( min, range.min ) : range.min;
            max = max ? Math.max( max, range.max ) : range.max;
        };

        for ( const producer of this.getEntityProducers() ) {
            // @ts-ignore
            const props = producer._properties as {
                height_min?: number;
                height_max?: number;
                base_colormap?: { provider: ImageProvider };
                colormaps?:     { provider: ImageProvider }[];
                heightmaps?:    { provider: ImageProvider }[];
            } | undefined;

            if ( !props ) continue;
            if ( props.height_min ) height_min = height_min ? Math.min( height_min, props.height_min ) : props.height_min;
            if ( props.height_max ) height_max = height_max ? Math.max( height_max, props.height_max ) : props.height_max;

            if ( props.base_colormap ) {
                getZoomLevelRange( props.base_colormap.provider );
            }
            if ( props.colormaps ) {
                for ( const colormap of props.colormaps ) {
                    getZoomLevelRange( colormap.provider );
                }
            }
            if ( props.heightmaps ) {
                for ( const heightmap of props.heightmaps ) {
                    getZoomLevelRange( heightmap.provider );
                }
            }
        }

        if ( this._height_entity_min !== height_min || this._height_entity_max !== height_max ) {
            this._height_entity_min = height_min;
            this._height_entity_max = height_max;
            updated = true;
        }
        const zlevel_range = min !== undefined && max !== undefined ? { min, max } : undefined;
        if ( this._entity_zlevel_range !== zlevel_range ) {
            this._entity_zlevel_range = zlevel_range;
        }
        return updated;
    }


    /**
     * 標高代表値を基に境界箱を更新
     */
    private _createBbox(): void
    {
        const { base_height, height_min, height_max } = this.binary_manager.getDemLayerRepresentative();
        cfa_assert( !isNaN( base_height ) );
        this._base_height = base_height;
        this._height_dem_min = height_min;
        this._height_dem_max = height_max;

        switch ( this.z ) {
            case 0:  this._updateBoundingBox_0(); break;
            case 1:  this._updateBoundingBox_1(); break;
            default: this._updateBoundingBox_N(); break;
        }

        this._updateGeoBbox();
    }


    /**
     * 境界箱を更新 (Z == 0)
     */
    private _updateBoundingBox_0(): void
    {
        // 条件: r_max >= r_min > 0
        //       -π/2 < φ_min < φ_max < π/2
        //
        // 範囲: r: [r_min, r_max]
        //      λ: [-π, π]
        //      φ: [φ_min, φ_max]
        //
        // 緯度 φ, 経度 λ, 地心距離 r に対する GOCS 座標の計算
        //
        //   gx = r Cos[φ] Cos[λ]
        //   gy = r Cos[φ] Sin[λ]
        //   gz = r Sin[φ]
        //
        // φ_min >= 0 のとき
        //
        //   gz_min = r_min Sin[φ_min]
        //   gz_max = r_max Sin[φ_max]
        //
        // φ_max <= 0 のとき
        //
        //   gz_min = r_max Sin[φ_min]
        //   gz_max = r_min Sin[φ_max]
        //
        // φ_min < 0 < φ_max のとき
        //
        //   gz_min = r_max Sin[φ_min]
        //   gz_max = r_max Sin[φ_max]
        //
        // Cos[λ] と Sin[λ] の範囲は [-1, 1] で、Cos[φ] > 0、さらに
        // r_max >= r_min > 0 より
        //
        //   gx_min = gy_min = -r_max Cos[φ]
        //   gx_max = gy_max =  r_max Cos[φ]
        //
        // φ の絶対値が小さいほど Cos[φ] は大きくなるので
        //
        // φ_min < 0 < φ_max のとき
        //
        //   gx_min = gy_min = -r_max
        //   gx_max = gy_max =  r_max
        //
        // φ_min >= 0 のとき
        //
        //   gx_min = gy_min = -r_max Cos[φ_min]
        //   gx_max = gy_max =  r_max Cos[φ_min]
        //
        // φ_max <= 0 のとき
        //
        //   gx_min = gy_min = -r_max Cos[φ_max]
        //   gx_max = gy_max =  r_max Cos[φ_max]

        cfa_assert( this.z === 0 && this.x === 0 );

        const pi = Math.PI;

        // 座標範囲 (単位球メルカトル座標系)
        const  msize = 2 * pi;
        const my_min = pi - (this.y + 1) * msize;
        const my_max = pi - this.y * msize;

        // 事前計算変数
        const  emin = Math.exp( my_min );   // Exp[my_min]
        const  emax = Math.exp( my_max );   // Exp[my_max]
        const e2min = emin * emin;          // Exp[my_min]^2
        const e2max = emax * emax;          // Exp[my_max]^2

        const cosφmin = 2 * emin / (e2min + 1);
        const cosφmax = 2 * emax / (e2max + 1);
        const sinφmin = (e2min - 1) / (e2min + 1);
        const sinφmax = (e2max - 1) / (e2max + 1);

        // 地心からの距離範囲
        const r_min = GeoMath.EARTH_RADIUS + this._height_dem_min;
        const r_max = GeoMath.EARTH_RADIUS + this._height_dem_max;

        if ( this.y < 0 ) {
            // φ_min >= 0

            this._gocs_x_min = -r_max * cosφmin;
            this._gocs_x_max =  r_max * cosφmin;

            this._gocs_y_min = -r_max * cosφmin;
            this._gocs_y_max =  r_max * cosφmin;

            this._gocs_z_min = r_min * sinφmin;
            this._gocs_z_max = r_max * sinφmax;
        }
        else if ( this.y > 0 ) {
            // φ_max <= 0

            this._gocs_x_min = -r_max * cosφmax;
            this._gocs_x_max =  r_max * cosφmax;

            this._gocs_y_min = -r_max * cosφmax;
            this._gocs_y_max =  r_max * cosφmax;

            this._gocs_z_min = r_max * sinφmin;
            this._gocs_z_max = r_min * sinφmax;
        }
        else {
            // φ_min < 0 < φ_max
            cfa_assert( this.y === 0 );

            this._gocs_x_min = -r_max;
            this._gocs_x_max =  r_max;

            this._gocs_y_min = -r_max;
            this._gocs_y_max =  r_max;

            this._gocs_z_min = r_max * sinφmin;
            this._gocs_z_max = r_max * sinφmax;
        }
    }

    /**
     * 境界箱を更新 (Z == 1)
     */
    private _updateBoundingBox_1(): void
    {
        // 条件: r_max >= r_min > 0
        //       -π/2 < φ_min < φ_max < π/2
        //       φ_min >= 0 || φ_max <= 0
        //
        // 範囲: r: [r_min, r_max]
        //      λ: [-π, 0] または [0, π]
        //      φ: [φ_min, φ_max]
        //
        // 緯度 φ, 経度 λ, 地心距離 r に対する GOCS 座標の計算
        //
        //   gx = r Cos[φ] Cos[λ]
        //   gy = r Cos[φ] Sin[λ]
        //   gz = r Sin[φ]
        //
        // --------------------------------------------------
        //
        // φ_max > 0 のとき
        //
        //   gz_min = r_min Sin[φ_min]
        //   gz_max = r_max Sin[φ_max]
        //
        // φ_min < 0 のとき
        //
        //   gz_min = r_max Sin[φ_min]
        //   gz_max = r_min Sin[φ_max]
        //
        // --------------------------------------------------
        //
        // this.x == 0 のとき λ の範囲は [-π, 0] なので、Cos[λ] の
        // 範囲は [-1, 1]で、Sin[λ] の範囲は [-1, 0] となる。
        //
        // Cos[φ] > 0、さらに r_max >= r_min > 0 より
        //
        //   gx_min = -r_max Cos[φ]
        //   gx_max =  r_max Cos[φ]
        //   gy_min = -r_max Cos[φ]
        //   gy_max =  0
        //
        // φ の絶対値が小さいほど Cos[φ] は大きくなるので
        //
        // φ_max > 0 のとき
        //
        //   gx_min = -r_max Cos[φ_min]
        //   gx_max =  r_max Cos[φ_min]
        //   gy_min = -r_max Cos[φ_min]
        //   gy_max =  0
        //
        // φ_min < 0 のとき
        //
        //   gx_min = -r_max Cos[φ_max]
        //   gx_max =  r_max Cos[φ_max]
        //   gy_min = -r_max Cos[φ_max]
        //   gy_max =  0
        //
        // --------------------------------------------------
        //
        // this.x == 1 のとき λ の範囲は [0, π] なので、Cos[λ] の
        // 範囲は [-1, 1]で、Sin[λ] の範囲は [0, 1] となる。
        //
        // Cos[φ] > 0、さらに r_max >= r_min > 0 より
        //
        //   gx_min = -r Cos[φ]
        //   gx_max =  r Cos[φ]
        //   gy_min =  0
        //   gy_max =  r Cos[φ]
        //
        // φ の絶対値が小さいほど Cos[φ] は大きくなるので
        //
        // φ_max > 0 のとき
        //
        //   gx_min = -r_max Cos[φ_min]
        //   gx_max =  r_max Cos[φ_min]
        //   gy_min =  0
        //   gy_max =  r_max Cos[φ_min]
        //
        // φ_min < 0 のとき
        //
        //   gx_min = -r_max Cos[φ_max]
        //   gx_max =  r_max Cos[φ_max]
        //   gy_min =  0
        //   gy_max =  r_max Cos[φ_max]

        cfa_assert( this.z === 1 );

        const pi = Math.PI;

        // 座標範囲 (単位球メルカトル座標系)
        const  msize = pi;
        const my_min = pi - (this.y + 1) * msize;
        const my_max = pi - this.y * msize;

        // 事前計算変数
        const  emin = Math.exp( my_min );   // Exp[my_min]
        const  emax = Math.exp( my_max );   // Exp[my_max]
        const e2min = emin * emin;          // Exp[my_min]^2
        const e2max = emax * emax;          // Exp[my_max]^2

        const cosφmin = 2 * emin / (e2min + 1);
        const cosφmax = 2 * emax / (e2max + 1);
        const sinφmin = (e2min - 1) / (e2min + 1);
        const sinφmax = (e2max - 1) / (e2max + 1);

        // 地心からの距離範囲
        const r_min = GeoMath.EARTH_RADIUS + this._height_dem_min;
        const r_max = GeoMath.EARTH_RADIUS + this._height_dem_max;

        if ( my_min + my_max < 0 ) {
            // φ_min < 0  (南半球側)

            if ( this.x === 0 ) {
                // 西半球
                this._gocs_x_min = -r_max * cosφmax;
                this._gocs_x_max =  r_max * cosφmax;
                this._gocs_y_min = -r_max * cosφmax;
                this._gocs_y_max =  0
            }
            else {
                // 東半球
                cfa_assert( this.x === 1 );
                this._gocs_x_min = -r_max * cosφmax;
                this._gocs_x_max =  r_max * cosφmax;
                this._gocs_y_min =  0;
                this._gocs_y_max =  r_max * cosφmax;
            }

            this._gocs_z_min = r_max * sinφmin;
            this._gocs_z_max = r_min * sinφmax;
        }
        else {
            // φ_max > 0  (北半球側)

            if ( this.x === 0 ) {
                // 西半球
                this._gocs_x_min = -r_max * cosφmin;
                this._gocs_x_max =  r_max * cosφmin;
                this._gocs_y_min = -r_max * cosφmin;
                this._gocs_y_max =  0;
            }
            else {
                // 東半球
                cfa_assert( this.x === 1 );
                this._gocs_x_min = -r_max * cosφmin;
                this._gocs_x_max =  r_max * cosφmin;
                this._gocs_y_min =  0;
                this._gocs_y_max =  r_max * cosφmin;
            }

            this._gocs_z_min = r_min * sinφmin;
            this._gocs_z_max = r_max * sinφmax;
        }
    }

    /**
     * 境界箱を更新 (Z >= 2)
     */
    private _updateBoundingBox_N(): void
    {
        var pi = Math.PI;
        var z = this.z;
        var x = this.x;
        var y = this.y;

        // 座標範囲 (単位球メルカトル座標系)
        var  msize = Math.pow( 2, 1 - z ) * pi;
        var mx_min = -pi + x * msize;
        var mx_max = -pi + (x + 1) * msize;
        var my_min =  pi - (y + 1) * msize;
        var my_max =  pi - y * msize;

        // 事前計算変数
        var λmin = mx_min;
        var λmax = mx_max;
        var  emin = Math.exp( my_min );   // Exp[my_min]
        var  emax = Math.exp( my_max );   // Exp[my_max]
        var e2min = emin * emin;          // Exp[my_min]^2
        var e2max = emax * emax;          // Exp[my_max]^2

        // 座標範囲 (地心直交座標系)
        //
        // z >= 2 のとき、λとφの範囲は以下の区間のどれかに入る
        //   φ:                (-π/2, 0] [0, π/2)
        //   λ:   [-π, -π/2] [-π/2, 0] [0, π/2] [π/2, π]
        //
        // 区間ごとの関数の変化 (各区間で単調増加または単調減少)
        //   Sin[φ]:            (-1 → 0] [0 → 1)
        //   Cos[φ]:            ( 0 → 1] [1 → 0)
        //   Sin[λ]: [ 0 → -1] [-1 → 0] [0 → 1] [1 →  0]
        //   Cos[λ]: [-1 →  0] [ 0 → 1] [1 → 0] [0 → -1]

        var     rmin = GeoMath.EARTH_RADIUS + this.height_min;
        var     rmax = GeoMath.EARTH_RADIUS + this.height_max;
        var cosφmin = 2 * emin / (e2min + 1);
        var cosφmax = 2 * emax / (e2max + 1);

        // gx = r Cos[φ] Cos[λ]
        // gy = r Cos[φ] Sin[λ]
        // gz = r Sin[φ]
        if ( my_min + my_max < 0 ) {
            // φ : (-π/2, 0]

            if ( λmin + λmax < -pi ) {
                // λ : [-π, -π/2]

                this._gocs_x_min = rmax * cosφmax * Math.cos( λmin );
                this._gocs_x_max = rmin * cosφmin * Math.cos( λmax );

                this._gocs_y_min = rmax * cosφmax * Math.sin( λmax );
                this._gocs_y_max = rmin * cosφmin * Math.sin( λmin );
            }
            else if ( λmin + λmax < 0 ) {
                // λ : [-π/2, 0]

                this._gocs_x_min = rmin * cosφmin * Math.cos( λmin );
                this._gocs_x_max = rmax * cosφmax * Math.cos( λmax );

                this._gocs_y_min = rmax * cosφmax * Math.sin( λmin );
                this._gocs_y_max = rmin * cosφmin * Math.sin( λmax );
            }
            else if ( λmin + λmax < pi ) {
                // λ : [0, π/2]

                this._gocs_x_min = rmin * cosφmin * Math.cos( λmax );
                this._gocs_x_max = rmax * cosφmax * Math.cos( λmin );

                this._gocs_y_min = rmin * cosφmin * Math.sin( λmin );
                this._gocs_y_max = rmax * cosφmax * Math.sin( λmax );
            }
            else {
                // λ : [π/2, π]

                this._gocs_x_min = rmax * cosφmax * Math.cos( λmax );
                this._gocs_x_max = rmin * cosφmin * Math.cos( λmin );

                this._gocs_y_min = rmin * cosφmin * Math.sin( λmax );
                this._gocs_y_max = rmax * cosφmax * Math.sin( λmin );
            }

            this._gocs_z_min = rmax * (e2min - 1) / (e2min + 1);
            this._gocs_z_max = rmin * (e2max - 1) / (e2max + 1);
        }
        else {
            // φ : [0, π/2)

            if ( λmin + λmax < -pi ) {
                // λ : [-π, -π/2]

                this._gocs_x_min = rmax * cosφmin * Math.cos( λmin );
                this._gocs_x_max = rmin * cosφmax * Math.cos( λmax );

                this._gocs_y_min = rmax * cosφmin * Math.sin( λmax );
                this._gocs_y_max = rmin * cosφmax * Math.sin( λmin );
            }
            else if ( λmin + λmax < 0 ) {
                // λ : [-π/2, 0]

                this._gocs_x_min = rmin * cosφmax * Math.cos( λmin );
                this._gocs_x_max = rmax * cosφmin * Math.cos( λmax );

                this._gocs_y_min = rmax * cosφmin * Math.sin( λmin );
                this._gocs_y_max = rmin * cosφmax * Math.sin( λmax );
            }
            else if ( λmin + λmax < pi ) {
                // λ : [0, π/2]

                this._gocs_x_min = rmin * cosφmax * Math.cos( λmax );
                this._gocs_x_max = rmax * cosφmin * Math.cos( λmin );

                this._gocs_y_min = rmin * cosφmax * Math.sin( λmin );
                this._gocs_y_max = rmax * cosφmin * Math.sin( λmax );
            }
            else {
                // λ : [π/2, π]

                this._gocs_x_min = rmax * cosφmin * Math.cos( λmax );
                this._gocs_x_max = rmin * cosφmax * Math.cos( λmin );

                this._gocs_y_min = rmin * cosφmax * Math.sin( λmax );
                this._gocs_y_max = rmax * cosφmin * Math.sin( λmin );
            }

            this._gocs_z_min = rmin * (e2min - 1) / (e2min + 1);
            this._gocs_z_max = rmax * (e2max - 1) / (e2max + 1);
        }
    }


    /**
     * 境界箱(GeoBbox)を更新
     */
    private _updateGeoBbox(): void
    {
        const positions = this.getQuadGocsPositions( ZERO_HEIGHTS, VECTOR3_BUF );

        // 北半球か南半球かで補正する辺が変わる
        const is_north = positions[0][2] + positions[2][2] > 0;
        const side = is_north ? [ positions[2], positions[3] ] : [ positions[0], positions[1] ];

        const geo = new GeoPoint().setFromGocs( side[0] );
        const half_lon = Math.PI * Math.pow( 2, -this.z );

        const α = Math.abs( geo.latitude * GeoMath.DEGREE );
        const L = GeoMath.EARTH_RADIUS * Math.cos( α );
        const M = GeoMath.EARTH_RADIUS * Math.sin( α );
        const S = L / Math.cos( half_lon );
        const P = Math.sqrt( M * M + S * S );
        const β = Math.acos( M / P );
        const ω = β + α - Math.PI / 2;
        const lat_ω = ω / GeoMath.DEGREE;

        // 経線方向の角度
        const lon1 = GeoMath.normalize3( side[0], GeoMath.createVector3() );
        const lon2 = GeoMath.normalize3( side[1], GeoMath.createVector3() );
        const dot_lon = GeoMath.clamp( GeoMath.dot3( lon1, lon2 ), -1.0, 1.0 );
        const theta_lon = Math.acos( dot_lon );
        const val_lon = 1 / Math.cos( theta_lon / 2 );

        // 緯線方向の角度
        const lat1 = GeoMath.normalize3( positions[0], GeoMath.createVector3() );
        const lat2 = GeoMath.normalize3( positions[2], GeoMath.createVector3() );
        const dot_lat = GeoMath.clamp( GeoMath.dot3( lat1, lat2 ), -1.0, 1.0 );
        const theta_lat = Math.acos( dot_lat );
        const val_lat = 1 / Math.cos( ( theta_lat + ω ) / 2 );

        // 緯線方向の補正
        const correct_h = this.z < 2 ? 0.0 : (val_lat * val_lon - 1.0) * GeoMath.EARTH_RADIUS;

        const gp = GeoMath.createVector3();
        for ( const param of [{ height: this.height_min, bbox: this._geo_min }, { height: this.height_max + correct_h, bbox: this._geo_max }] ) {
            for ( let i = 0; i < positions.length; i++ ) {
                geo.setFromGocs( positions[i] );
                geo.altitude = param.height;
                if ( is_north && i > 1 ) {
                    geo.latitude -= lat_ω;
                }
                else if ( !is_north && i < 2 ) {
                    geo.latitude += lat_ω;
                }
                geo.getAsGocs( gp );
                GeoMath.copyVector3( gp, param.bbox[i] );
            }
        }

        // 各面の法線ベクトルと内積値を算出
        const surfaces: [ Vector3, Vector3, Vector3 ][] = [
            [ this._geo_max[0], this._geo_max[1], this._geo_max[2] ], // top
            [ this._geo_min[1], this._geo_min[0], this._geo_min[3] ], // bottom
            [ this._geo_max[0], this._geo_max[2], this._geo_min[0] ], // left
            [ this._geo_max[3], this._geo_max[1], this._geo_min[3] ], // right
            [ this._geo_max[2], this._geo_max[3], this._geo_min[2] ], // front
            [ this._geo_max[1], this._geo_max[0], this._geo_min[1] ]  // back
        ];

        const [ v1, v2, normal ] = VECTOR3_BUF;
        for ( let i = 0; i < surfaces.length; i++ ) {
            const [ p1, p2, p3 ] = surfaces[i];
            GeoMath.normalize3( GeoMath.cross3( GeoMath.sub3( p3, p1, v2 ), GeoMath.sub3( p2, p1, v1 ), normal ), normal );
            this._geo_bbox_planes[i] = GeoMath.createVector4( [ normal[0], normal[1], normal[2], GeoMath.dot3( normal, p1 ) ] );
        }
    }


    /**
     * 地表断片とレイの交点までの距離を検索
     *
     * 地表断片 this と線分 (ray.position を始点とし、そこから ray.direction 方向に limit 距離未満にある点) との交点までの距離を返す。
     *
     * ただし地表断片と線分が交差しないときは limit を返す。
     */
    private _findQuadRayDistance( ray: Ray, limit: number, dem_flake: Flake, both_sides: boolean = false ): number
    {
        const heights = this.binary_manager.findHighestQuadHeights( dem_flake );
        const pts = this.getQuadGocsPositions( heights, VECTOR3_BUF );

        let dist: number;
        if ( ( dist = Flake._findTriRayDistance( ray, limit, pts[0], pts[2], pts[1] ) ) !== limit ) return dist;
        if ( ( dist = Flake._findTriRayDistance( ray, limit, pts[1], pts[2], pts[3] ) ) !== limit ) return dist;
        if ( !both_sides ) return dist;
        if ( ( dist = Flake._findTriRayDistance( ray, limit, pts[0], pts[1], pts[2] ) ) !== limit ) return dist;
        return Flake._findTriRayDistance( ray, limit, pts[1], pts[3], pts[2] );
    }


    /**
     * 三角形とレイの交点までの距離を検索
     *
     * 三角形 p0, p1, p2 と線分 (ray.position を始点とし、そこから
     * ray.direction 方向に limit 距離未満にある点) との交点までの距離
     * を返す。
     *
     * ただし地表断片と線分が交差しないときは limit を返す。
     */
    private static _findTriRayDistance( ray: Ray, limit: number, p0: Vector3, p1: Vector3, p2: Vector3 ): number
    {
        var v = ray.direction;

        // P1 - P0
        var p1_p0 = Flake._temp_ray_1;
        p1_p0[0] = p1[0] - p0[0];
        p1_p0[1] = p1[1] - p0[1];
        p1_p0[2] = p1[2] - p0[2];

        // P2 - P0
        var p2_p0 = Flake._temp_ray_2;
        p2_p0[0] = p2[0] - p0[0];
        p2_p0[1] = p2[1] - p0[1];
        p2_p0[2] = p2[2] - p0[2];

        // N = (P1 − P0) × (P2 − P0)
        var n = GeoMath.cross3( p1_p0, p2_p0, Flake._temp_ray_3 );
        // N . V
        var nv = GeoMath.dot3( n, v );

        if ( nv < 0 ) {
            var q = ray.position;

            // P0 - Q
            var p0_q = Flake._temp_ray_4;
            p0_q[0] = p0[0] - q[0];
            p0_q[1] = p0[1] - q[1];
            p0_q[2] = p0[2] - q[2];

            //      N . (P0 - Q)
            // t = --------------
            //         N . V
            var t = GeoMath.dot3( n, p0_q ) / nv;
            if ( t >= 0 && t < limit ) {
                // P = Q + t V
                var p = Flake._temp_ray_5;
                p[0] = q[0] + t * v[0];
                p[1] = q[1] + t * v[1];
                p[2] = q[2] + t * v[2];

                // P0 - P
                var p0_p = Flake._temp_ray_6;
                p0_p[0] = p0[0] - p[0];
                p0_p[1] = p0[1] - p[1];
                p0_p[2] = p0[2] - p[2];

                // P1 - P
                var p1_p = Flake._temp_ray_7;
                p1_p[0] = p1[0] - p[0];
                p1_p[1] = p1[1] - p[1];
                p1_p[2] = p1[2] - p[2];

                // P2 - P
                var p2_p = Flake._temp_ray_8;
                p2_p[0] = p2[0] - p[0];
                p2_p[1] = p2[1] - p[1];
                p2_p[2] = p2[2] - p[2];

                // ((P0 - P) × (P1 - P)) . N >= 0
                // ((P1 - P) × (P2 - P)) . N >= 0
                // ((P2 - P) × (P0 - P)) . N >= 0
                if ( GeoMath.dot3( GeoMath.cross3( p0_p, p1_p, Flake._temp_ray_9  ), n ) >= 0 &&
                     GeoMath.dot3( GeoMath.cross3( p1_p, p2_p, Flake._temp_ray_10 ), n ) >= 0 &&
                     GeoMath.dot3( GeoMath.cross3( p2_p, p0_p, Flake._temp_ray_11 ), n ) >= 0 ) {
                    return t;
                }
            }
        }

        return limit;
    }


    /**
     * 地表断片の GOCS Bounding Box と レイが交点を持つかを計算する
     * @return 交点を持つ場合に true となる
     */
    private _hasIntersectionWithGocsBbox( ray: Ray, limit: number ): boolean
    {
        const [qx, qy, qz] = ray.position;

        const xmin = this._gocs_x_min;
        const xmax = this._gocs_x_max;
        const ymin = this._gocs_y_min;
        const ymax = this._gocs_y_max;
        const zmin = this._gocs_z_min;
        const zmax = this._gocs_z_max;

        if ( xmin <= qx && qx <= xmax &&
             ymin <= qy && qy <= ymax &&
             zmin <= qz && qz <= zmax ) {
            // ray の始点が AABB の表面または内部
            return true;
        }

        const [vx, vy, vz] = ray.direction;

        let t: number;
        let px: number;
        let py: number;
        let pz: number;

        // yz
        if ( qx < xmin && vx > 0 ) {
            t = (xmin - qx) / vx;
            if ( t < limit ) {
                py = qy + t * vy;
                pz = qz + t * vz;
                if ( ymin <= py && py <= ymax &&
                     zmin <= pz && pz <= zmax ) {
                    // ray 線分は AABB の xmin 面内で交差
                    return true;
                }
            }
        }
        else if ( qx > xmax && vx < 0 ) {
            t = (xmax - qx) / vx;
            if ( t < limit ) {
                py = qy + t * vy;
                pz = qz + t * vz;
                if ( ymin <= py && py <= ymax &&
                     zmin <= pz && pz <= zmax ) {
                    // ray 線分は AABB の xmax 面内で交差
                    return true;
                }
            }
        }

        // xz
        if ( qy < ymin && vy > 0 ) {
            t = (ymin - qy) / vy;
            if ( t < limit ) {
                px = qx + t * vx;
                pz = qz + t * vz;
                if ( xmin <= px && px <= xmax &&
                     zmin <= pz && pz <= zmax ) {
                    // ray 線分は AABB の ymin 面内で交差
                    return true;
                }
            }
        }
        else if ( qy > ymax && vy < 0 ) {
            t = (ymax - qy) / vy;
            if ( t < limit ) {
                px = qx + t * vx;
                pz = qz + t * vz;
                if ( xmin <= px && px <= xmax &&
                     zmin <= pz && pz <= zmax ) {
                    // ray 線分は AABB の ymax 面内で交差
                    return true;
                }
            }
        }

        // xy
        if ( qz < zmin && vz > 0 ) {
            t = (zmin - qz) / vz;
            if ( t < limit ) {
                px = qx + t * vx;
                py = qy + t * vy;
                if ( xmin <= px && px <= xmax &&
                     ymin <= py && py <= ymax ) {
                    // ray 線分は AABB の zmin 面内で交差
                    return true;
                }
            }
        }
        else if ( qz > zmax && vz < 0 ) {
            t = (zmax - qz) / vz;
            if ( t < limit ) {
                px = qx + t * vx;
                py = qy + t * vy;
                if ( xmin <= px && px <= xmax &&
                     ymin <= py && py <= ymax ) {
                    // ray 線分は AABB の zmax 面内で交差
                    return true;
                }
            }
        }

        // ray 線分と AABB は交差しない
        return false;
    }


    /**
     * 地表断片の GEO Bounding Box と レイが交点を持たないかを計算する
     * @return 交点を持たない場合に true となる
     */
    private _hasIntersectionWithGeoBbox( ray: Ray, limit: number ): boolean
    {
        CHECK_RAY_ORIGIN_IS_IN_BBOX: {
            for ( const plane of this._geo_bbox_planes ) {
                const d = GeoMath.dot3( plane as Vector3, ray.position ) - plane[3];
                if ( d > 0 ) {
                    break CHECK_RAY_ORIGIN_IS_IN_BBOX;
                }
            }
            return true;
        }

        const plane_verts = [
            this._geo_max, // top
            [ this._geo_min[1], this._geo_min[0], this._geo_min[3], this._geo_min[2] ], // bottom
            [ this._geo_max[0], this._geo_max[2], this._geo_min[0], this._geo_min[2] ], // left
            [ this._geo_max[3], this._geo_max[1], this._geo_min[3], this._geo_min[1] ], // right
            [ this._geo_max[2], this._geo_max[3], this._geo_min[2], this._geo_min[3] ], // front
            [ this._geo_max[1], this._geo_max[0], this._geo_min[1], this._geo_min[0] ], // back
        ];

        const [ s1, s2, s3, s4 ] = VECTOR3_BUF;

        for ( let i = 0; i < plane_verts.length; i++ ) {
            const [p1, p2, p3, p4] = plane_verts[i];
            const plane = this._geo_bbox_planes[i];

            const normal = GeoMath.createVector3( plane as Vector3 );
            const denom = GeoMath.dot3( normal, ray.direction );
            if ( denom === 0 ) continue;

            const t = ( plane[3] - GeoMath.dot3( normal, ray.position ) ) / denom;
            if ( t < 0 || t > limit ) continue;

            const p = ray.getPoint( t, s1 );
            const flag = (
                GeoMath.dot3( normal, GeoMath.cross3( GeoMath.sub3( p, p1, s3 ), GeoMath.sub3( p2, p1, s2 ), s4 ) ) >= 0 &&
                GeoMath.dot3( normal, GeoMath.cross3( GeoMath.sub3( p, p2, s3 ), GeoMath.sub3( p4, p2, s2 ), s4 ) ) >= 0 &&
                GeoMath.dot3( normal, GeoMath.cross3( GeoMath.sub3( p, p3, s3 ), GeoMath.sub3( p1, p3, s2 ), s4 ) ) >= 0 &&
                GeoMath.dot3( normal, GeoMath.cross3( GeoMath.sub3( p, p4, s3 ), GeoMath.sub3( p3, p4, s2 ), s4 ) ) >= 0
            );
            if ( flag ) {
                return true;
            }
        }

        return false;

    }


    /**
     * エンティティのメッシュを削除
     *
     * @param producer
     */
    private _removeEntityMeshes( producer: Entity.FlakePrimitiveProducer ): void
    {
        for ( let node of this._meshes ) {
            node.removeEntityMesh( producer );
        }
    }


    /**
     * エンティティ辞書を取得
     */
    private _getEntityMap(): Map<Entity.FlakePrimitiveProducer, boolean>
    {
        if ( this._entity_map === null ) {
            // 存在しないので新たに生成する

            // root_flake には常に this._entity_map が存在する ->
            // this は root_flake ではない -> this には親が存在
            cfa_assert( this._parent !== null );

            let parent_map = this._parent._getEntityMap();  // 親の辞書
            let entity_map = new Map();

            for ( let [producer, isfull] of parent_map ) {
                if ( isfull ) {
                    // 親が FULL なので、子も FULL
                    entity_map.set( producer, true );
                }
                else {
                    switch ( producer.getAreaStatus( this ) ) {
                    case Entity.AreaStatus.PARTIAL:
                        entity_map.set( producer, false );
                        break;
                    case Entity.AreaStatus.FULL:
                        entity_map.set( producer, true );
                        break;
                    default: // Entity.AreaStatus.EMPTY
                        break;
                    }
                }
            }

            this._entity_map = entity_map;
        }

        return this._entity_map;
    }


    /**
     * 球面分割数の係数
     */
    private static readonly ε = 0.0625;


    /**
     * 標高下限係数
     */
    static readonly Fm = -2.0;


    /**
     * 標高上限係数
     */
    static readonly Fp = 2.0;


    /**
     * zレベルごとに、矢高による誤差値が最大となるタイルの誤差値を記憶する
     */
    private static readonly _max_spherical_height_error: number[] = [];

    private static readonly _temp_ray_1  = GeoMath.createVector3();
    private static readonly _temp_ray_2  = GeoMath.createVector3();
    private static readonly _temp_ray_3  = GeoMath.createVector3();
    private static readonly _temp_ray_4  = GeoMath.createVector3();
    private static readonly _temp_ray_5  = GeoMath.createVector3();
    private static readonly _temp_ray_6  = GeoMath.createVector3();
    private static readonly _temp_ray_7  = GeoMath.createVector3();
    private static readonly _temp_ray_8  = GeoMath.createVector3();
    private static readonly _temp_ray_9  = GeoMath.createVector3();
    private static readonly _temp_ray_10 = GeoMath.createVector3();
    private static readonly _temp_ray_11 = GeoMath.createVector3();

}


/**
 * 決まった細かさの DEM で標高を引く読み手
 *
 * {@link Globe.getElevation} は今メモリにある最も細かい DEM を使うので、同じ点でも
 * タイルの届き方とキャッシュの追い出しで値が変わる。こちらは求める細かさから DEM の
 * レベルを決め、それより細かいタイルは読まない。そのレベルのタイル (DEM がそこまで
 * 無い点では最も細かいタイル) が揃えば、値は読み込みの順序に依らない。
 *
 * 揃っていない点では今ある DEM の値を返し、足りないタイルを要求して覚えておく。
 * 読んだタイルは {@link hold} を呼ぶ間キャッシュに残す。テクスチャを作る処理はタイル数百枚を
 * 数秒かけて読むので、描画が辿らないタイルは読み終わる前に追い出され、読み直すと
 * また足りなくなる。
 *
 * @internal
 */
export class FixedDemReader {

    constructor( globe: Globe )
    {
        this._globe = globe;
    }


    /**
     * 標高を引く
     *
     * @param point       位置 (高さは見ない)
     * @param resolution  求める細かさ (m)。DEM の標高点の間隔がこれに最も近いレベルを読む
     * @return  標高 (m)
     */
    getElevation( point: GeoPoint, resolution: number ): number
    {
        const globe = this._globe;
        if ( globe.status !== Globe.Status.READY ) {
            this._globe_waiting = true;
            return 0;
        }
        const pos = globe.getTilePos( point, this._pos );
        if ( pos[1] < 0 || 1 < pos[1] ) {
            return 0;   // Globe.getElevation と同じく、中央の Belt の外は扱わない
        }
        const width = 2.0 * Math.PI * GeoMath.EARTH_RADIUS * Math.cos( point.latitude * GeoMath.DEGREE );
        const rho = globe.root_flake.belt.rho;
        const z = GeoMath.clamp( Math.round( Math.log2( width / resolution ) ) - rho, 0, FixedDemReader.MAX_LEVEL );
        return this._read( pos[0], pos[1], isFinite( z ) ? z : FixedDemReader.MAX_LEVEL );
    }


    /**
     * 前回の {@link reset} から読んだ点のすべてで、決まったレベルのタイルが揃っていたか
     */
    get complete(): boolean
    {
        return !this._globe_waiting && this._missing.size === 0;
    }


    /**
     * 揃っていなかった点を読み直し、まだ足りないタイルを要求し直す
     *
     * 一度に出せる DEM の要求には上限があり、超えたぶんは捨てられるので、揃うまで
     * 繰り返し呼ぶ。
     *
     * @return  すべて揃ったら true
     */
    refresh(): boolean
    {
        if ( this._globe_waiting ) {
            if ( this._globe.status !== Globe.Status.READY ) {
                return false;
            }
            // Globe が使えなかった間に読んだ点は覚えていない。呼び出し側は読み直す。
            this._globe_waiting = false;
        }
        // 読み直すと、同じ点がより細かい Flake を鍵にして入り直す。
        for ( const [ flake, p ] of Array.from( this._missing ) ) {
            this._missing.delete( flake );
            this._read( p[0], p[1], p[2] );
        }
        return this._missing.size === 0;
    }


    /**
     * 読んだタイルと要求中のタイルを、このフレームでキャッシュから追い出されないようにする
     */
    hold(): void
    {
        for ( const flake of this._held ) {
            if ( flake.parent === null && flake.z > 0 ) {
                this._held.delete( flake );     // 破棄済み
                continue;
            }
            flake.touchUpward();
        }
    }


    /**
     * {@link complete} を数え直す
     *
     * 読んだタイルの保持は残す。読み直しの間に追い出されると、また足りなくなる。
     */
    reset(): void
    {
        this._missing.clear();
        this._globe_waiting = false;
    }


    /**
     * 保持も含めてすべて手放す
     */
    clear(): void
    {
        this.reset();
        this._held.clear();
        this._last_held = null;
    }


    /**
     * 基底タイル座標 [xt, yt] の標高を、レベル z_fixed までの DEM から引く
     */
    private _read( xt: number, yt: number, z_fixed: number ): number
    {
        const root = this._globe.root_flake;
        const ids = root.binary_manager.getVisibleLayerIds();
        const n = ids.length;
        const data = this._data;
        const holders = this._holders;
        data.length = n;
        holders.length = n;
        for ( let i = 0; i < n; ++i ) {
            data[i] = null;
            holders[i] = null;
        }

        // DemBinaryManager.findHighestDemList と同じ辿り方で、z_fixed で止める。
        let flake: Flake | null = root;
        let size = 2;  // 2^(flake.z + 1)
        let xf = size * xt;
        let yf = size * yt;
        while ( flake !== null && flake.z <= z_fixed ) {
            for ( let i = 0; i < n; ++i ) {
                const binary_layer = flake.binary_manager.newBinaryLayer( ids[i] );
                if ( binary_layer.isLoaded() ) {
                    data[i] = binary_layer.data;
                    holders[i] = flake;
                }
            }
            const u = GeoMath.clamp( Math.floor( xf ), 0, size - 1 ) % 2;
            const v = GeoMath.clamp( Math.floor( yf ), 0, size - 1 ) % 2;
            flake = flake.children[u + 2*v];
            size *= 2;
            xf   *= 2;
            yf   *= 2;
        }

        for ( let i = 0; i < n; ++i ) {
            const bin = data[i];
            const holder = holders[i];
            if ( bin === null || holder === null ) {
                continue;
            }
            this._hold( holder );
            if ( bin.z >= z_fixed ) {
                continue;
            }
            const qlevel = bin.getQuadLevelDirect( xt, yt );
            if ( qlevel === 0 ) {
                continue;   // これより細かい DEM は存在しない
            }
            const target = FixedDemReader._request( holder, xt, yt, ids[i], Math.min( bin.z + qlevel, z_fixed ) );
            if ( target.binary_manager.newBinaryLayer( ids[i] ).state === DemState.FAILED ) {
                continue;   // 届かないタイルを待ち続けない
            }
            this._hold( target );
            if ( !this._missing.has( target ) ) {
                this._missing.set( target, [ xt, yt, z_fixed ] );
            }
        }

        for ( let i = n - 1; i >= 0; --i ) {
            const bin = data[i];
            if ( bin === null ) {
                continue;
            }
            const value = bin.newLinearSampler( DemSampler.CoordinateSystem.ALCS ).sample( xt, yt );
            if ( !isNaN( value ) ) {
                return value;
            }
        }
        return 0;
    }


    private _hold( flake: Flake ): void
    {
        // 格子の標本は隣どうしで同じタイルを読むことが多い。
        if ( flake !== this._last_held ) {
            this._held.add( flake );
            this._last_held = flake;
        }
    }


    /**
     * flake の子孫でレベル ze のタイルを要求する。要求した Flake を返す
     *
     * DemBinaryManager.requestHighestAccuracy と同じだが、DEM が持つ最も細かいレベルではなく
     * ze で止める。
     */
    private static _request( flake: Flake, xt: number, yt: number, layer_id: number, ze: number ): Flake
    {
        let size = Math.round( Math.pow( 2, flake.z + 1 ) );
        let   xf = size * xt;
        let   yf = size * yt;
        while ( flake.z < ze ) {
            const u = GeoMath.clamp( Math.floor( xf ), 0, size - 1 ) % 2;
            const v = GeoMath.clamp( Math.floor( yf ), 0, size - 1 ) % 2;
            flake = flake.newChild( u, v );
            size *= 2;
            xf   *= 2;
            yf   *= 2;
        }
        flake.binary_manager.requestAncestorDemTile( layer_id, flake.z );
        return flake;
    }


    private readonly _globe: Globe;

    /** 読んだ Flake と要求した Flake。{@link hold} で触る。 */
    private readonly _held = new Set<Flake>();

    private _last_held: Flake | null = null;

    /** 揃っていない点。要求した Flake ごとに 1 点 ([xt, yt, z_fixed])。 */
    private readonly _missing = new Map<Flake, [number, number, number]>();

    /** Globe がまだ使えないときに読んだか。 */
    private _globe_waiting: boolean = false;

    private readonly _pos: Vector2 = GeoMath.createVector2();
    private readonly _data: ( DemBinary | null )[] = [];
    private readonly _holders: ( Flake | null )[] = [];

    /**
     * レベルの上限。細かさ 0 や極端に小さい値で Flake を際限なく作らないため。
     * DEM がそこまで無い点では qlevel で止まるので、実際に読むのはもっと浅い。
     */
    private static readonly MAX_LEVEL = 24;

}


} // namespace Globe


/**
 * 履歴統計
 */
class HistStats {

    private _history: number[];
    private _max_value: number;
    private _hsize: number;

    constructor()
    {
        this._history   = [];
        this._max_value = 0;
        this._hsize     = 200;  // >= 3
    }

    /**
     * 最大値を取得
     */
    getMaxValue( value: number ): number
    {
        var history = this._history;
        var old_max = this._max_value;

        if ( history.length < this._hsize ) {
            // 追加のみ
            if ( value > old_max ) {
                this._max_value = value;
            }
        }
        else {
            // 追加と削除
            if ( value >= old_max ) {
                // 最大値は value に変わる
                this._max_value = value;
                history.shift();
            }
            else if ( history[0] < old_max ) {
                // 最大値は変わらず
                history.shift();
            }
            else {
                // 最大値は変わる可能性がある
                history.shift();
                this._max_value = HistStats._find_max( history );
            }
        }

        history.push( value );

        return this._max_value;
    }


    private static _find_max( history: number[] ): number
    {
        let max_value = history[0];

        const length = history.length;
        for ( let i = 1; i < length; ++i ) {
            const value = history[i];
            if ( value > max_value ) {
                max_value = value;
            }
        }

        return max_value;
    }

}


/**
 * メッシュ管理ノード
 */
class MeshNode {

    private _flake: Globe.Flake;

    private _dpows: [number, number];

    private _aframe: number;

    private _base_mesh: FlakeMesh;

    private _entity_meshes: Map<Entity.FlakePrimitiveProducer, Mesh | 'CACHED_EMPTY_MESH'>;

    private _sampler_provider: DemSamplerProvider;

    private _hash: string;



    /**
     * 初期化
     * @param flake  所有者
     * @param dem    DEM バイナリ
     * @param dpows  分割指数
     */
    constructor( flake: Globe.Flake, dpows: [number, number], binaries: DemBinary[], hash: string )
    {
        this._flake  = flake;
        this._dpows  = [...dpows];
        this._hash   = hash;
        this._aframe = -1;

        let linear_sampler: DemSamplerMixer;
        this._sampler_provider = {
            newSampler: ( z: number, cs: DemSampler.CoordinateSystem = DemSampler.CoordinateSystem.MERCATOR ) => {
                return new DemSamplerMixer( binaries.map( dem_binary => dem_binary.newSampler( z, cs ) ) );
            },
            newLinearSampler: ( cs: DemSampler.CoordinateSystem = DemSampler.CoordinateSystem.MERCATOR ) => {
                return linear_sampler ?? ( linear_sampler = new DemSamplerMixer( binaries.map( dem_binary => dem_binary.newLinearSampler( cs ) ) ) );
            },
        };

        // 地表のメッシュ
        this._base_mesh = new FlakeMesh( flake.globe.glenv, flake, dpows, this._sampler_provider );

        // エンティティのメッシュ
        this._entity_meshes = new Map();

        // メッシュ数をカウントアップ
        flake.belt.increment_cache_meshes();
    }


    get base_mesh(): FlakeMesh {
        return this._base_mesh;
    }


    /**
     * FlakeRenderObject インスタンスを取得
     */
    getRenderObject(): FlakeRenderObject
    {
        let flake = this._flake;
        let   fro = new FlakeRenderObject( flake, flake.globe.glenv, this._base_mesh );

        // fro にエンティティ毎のデータを追加
        for ( let producer of flake.getEntityProducers() ) {
            // producer に対応するキャッシュされた Mesh
            let mesh = this._getEntityMesh( producer );

            if ( mesh === 'CACHED_EMPTY_MESH' ) {
                // mesh は空メッシュとしてキャッシュされている --> fro に追加しない
                continue;
            }

            if ( mesh === undefined ) {
                // メッシュがキャッシュに存在しないので、メッシュを生成してキャッシュする
                mesh = producer.createMesh( flake, this._dpows, this._sampler_provider, this._base_mesh ) ?? 'CACHED_EMPTY_MESH';
                this._setEntityMesh( producer, mesh );

                if ( mesh === 'CACHED_EMPTY_MESH' ) {
                    // mesh は空メッシュとしてキャッシュされた --> fro に追加しない
                    continue;
                }
            }

            // fro にエンティティを追加
            fro.addEntityData( mesh, producer );
        }

        return fro;
    }

    /**
     * 複数のdemBinaryからなるハッシュ値を比較する
     * @param  hash DEM Sampler合成用オブジェクト
     * @return 一致するとき true, 一致しないとき false
     */
    match( hash: string ): boolean
    {
        return  this._hash === hash;
    }

    /**
     * アクセスフレームを更新
     */
    touch(): void
    {
        const belt = this._flake.belt;
        if ( this._aframe !== belt.frame_counter ) {
            this._aframe = belt.frame_counter;
            belt.increment_touch_meshes();
        }
    }

    /**
     * ノードを破棄
     */
    dispose(): void
    {
        if ( !this._base_mesh ) {
            // すでに破棄されている
            return;
        }

        const flake = this._flake;

        // 起源の Flake から自己を削除
        flake.removeMeshNode( this );

        // メッシュを破棄
        this._base_mesh.dispose();
        // @ts-ignore
        this._base_mesh = null;

        for ( let mesh of this._entity_meshes.values() ) {
            if ( mesh instanceof Mesh ) {
                mesh.dispose();
            }
        }

        // メッシュ数をカウントダウン
        flake.belt.decrement_cache_meshes();
    }

    /**
     * 削減用の MeshNode 比較
     * @param  other  比較対象
     * @return 比較値
     * @internal
     */
    compareForReduce( other: MeshNode ): number
    {
        // 最近アクセスしたものを優先
        var a = this;
        var b = other;
        return b._aframe - a._aframe;
    }


    /**
     * エンティティのメッシュを削除
     *
     * producer に対応するメッシュが存在すれば削除する。
     *
     * @param  producer
     */
    removeEntityMesh( producer: Entity.FlakePrimitiveProducer ): void
    {
        this._entity_meshes.delete( producer );
    }


    /**
     * エンティティのメッシュを取得
     *
     * `producer` に対応するメッシュを取得する。
     *
     * ただし存在しないとき `undefined`, 空メッシュが設定されているとき
     * は `"CACHED_EMPTY_MESH"` を返す。
     */
    private _getEntityMesh( producer: Entity.FlakePrimitiveProducer ): Mesh | 'CACHED_EMPTY_MESH' | undefined
    {
        return this._entity_meshes.get( producer );
    }


    /**
     * エンティティのメッシュを設定
     *
     * `producer` に対応するメッシュを設定する。
     *
     * 空メッシュを設定するときは `mesh` に `"CACHED_EMPTY_MESH"` を指定する。
     */
    private _setEntityMesh( producer: Entity.FlakePrimitiveProducer,
                            mesh: Mesh | 'CACHED_EMPTY_MESH' ): void
    {
        this._entity_meshes.set( producer, mesh );
    }

}


/**
 * DEM 状態の列挙型
 */
export const enum DemState {
    /**
     * DEM タイルが存在しない
     */
    NONE = '@@_NONE',

    /**
     * DEM タイルが存在する
     */
    LOADED = '@@_LOADED',

    /**
     * DEM タイルをリクエスト中
     */
    REQUESTED = '@@_REQUESTED',

    /**
     * DEM タイルのリクエストに失敗
     */
    FAILED = '@@_FAILED',
};


export const enum BboxVisibilityState {
    /**
     * FlakeのBboxが全て画面外
     */
    INVISIBLE = '@@_INVISIBLE',

    /**
     * FlakeのBboxが全て画面内
     */
    FULLY_VISIBLE = '@@_FULLY_VISIBLE',

    /**
     * FlakeのBboxが一部画面内
     */
    PARTIALLY_VISIBLE = '@@_PARTIALLY_VISIBLE',
}


/**
 * 可能な Belt の Y 座標の下限
 *
 * 0 または 0 以下の整数
 */
export const GLOBE_BELT_LOWER_Y = -3;


/**
 * 可能な Belt の Y 座標の上限
 *
 * 0 または 0 以上の整数
 */
export const GLOBE_BELT_UPPER_Y = +3;


const VECTOR3_BUF: Quad<Vector3> = [
    GeoMath.createVector3(),
    GeoMath.createVector3(),
    GeoMath.createVector3(),
    GeoMath.createVector3(),
];

const GEO_POINT_BUF: GeoPoint = new GeoPoint();

const ZERO_HEIGHTS: Quad<number> = [0, 0, 0, 0];

/**
 * Quad タイプ
 */
export type Quad<T> = [top_left: T, top_right: T, bottom_left: T, bottom_right: T];


const Flake = Globe.Flake;
export default Globe;
