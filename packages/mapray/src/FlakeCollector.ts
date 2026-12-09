import type { Vector3, Vector4 } from "./GeoMath";
import GeoMath from "./GeoMath";
import { createClipPlanes } from "./util/ClipPlanes";
import RenderFlake from "./RenderFlake";
import RenderStage from "./RenderStage";
import Globe, { BboxVisibilityState } from "./Globe";
import AreaUtil from "./AreaUtil";
import type ImageProvider from "./ImageProvider";
import type DebugStats from "./DebugStats";


/**
 * 描画地表断片を収集するツール
 *
 * {@link RenderStage} の一部
 */
class FlakeCollector {

    /**
     */
    private readonly _globe: Globe;


    /**
     * 位置ベクトル Q
     */
    private readonly _view_pos_Q: Vector3;


    /**
     * ベクトル w * U
     */
    private readonly _view_dir_wU: Vector3;


    /**
     * 視体積カリング平面と地表遮蔽カリング平面 (GOCS)
     */
    private readonly _clip_planes: Vector4[];

    /**
     * シャドウキャスタの収集で、視野の円錐の外にある点の LOD を距離で決めるための係数 w cos(半画角)。
     * 視体積を光の方向へ広げると視点の後方や側方の断片も入り、視線方向の深度 (w U.V) が
     * 0 以下になって最高 LOD まで分割されてしまう。メインカラーパスの通常の走査では 0。
     */
    private readonly _w_cone: number;

    /** 処理中の断片に適用する {@link _w_cone} (メインカラーパスの視体積に掛かる断片では 0 にしてメインカラーパスと同じ断片に揃える) */
    private _w_cone_active: number = 0;

    /** シャドウキャスタの収集で、メインカラーパスの視体積に掛かるかを判定する平面 (GOCS)。通常の走査では null */
    private readonly _view_clip_planes: Vector4[] | null;


    /**
     * 地図画像タイルのズームレベル
     */
    private readonly _image_zrange: ImageProvider.Range;


    /**
     * LOD からテクスチャの Z レベルを計算するバイアス値
     *
     * 地図画像タイルと DEM タイルで値が大きい方のバイアス値である。
     */
    private readonly _zbias: number;


    private readonly _rflake_list: RenderFlake[];
    private readonly _debug_stats: DebugStats | undefined;

    // デバッグ統計
    private _num_procA_flakes: number;
    private _num_procB_flakes: number;

    // 事前生成オブジェクト
    private readonly _view_dir_N: Vector3;
    private readonly _view_dir_V: Vector3;

    private readonly _near_wUV: number;

    private _calc_height: ( flake: Globe.Flake ) => number;


    /**
     * @param stage - 所有者である {@link RenderStage} インスタンス
     * @param volume_planes - 走査する体積の平面 (視点空間)。省略時は stage の視体積。
     *     影キャスタの収集では光の方向へ広げた体積を渡す
     */
    constructor( stage: RenderStage, volume_planes?: readonly Vector4[] )
    {
        this._globe = stage.viewer.globe;

        const { view_pos_Q, view_dir_wU } = FlakeCollector._createViewVectors( stage );
        this._view_pos_Q  = view_pos_Q;
        this._view_dir_wU = view_dir_wU;
        this._clip_planes = FlakeCollector._createClipPlanes( stage, this._globe, volume_planes ?? stage.getVolumePlanes() );
        this._w_cone = volume_planes ? GeoMath.length3( view_dir_wU ) * Math.cos( stage.camera.fov * GeoMath.DEGREE / 2 ) : 0;
        this._view_clip_planes = volume_planes ? FlakeCollector._createClipPlanes( stage, this._globe, stage.getVolumePlanes() ) : null;

        const viewer = stage.viewer;
        const tile_texture_cache = viewer.tile_texture_cache;

        this._image_zrange = tile_texture_cache.getZoomLevelRange();

        const dem_zbias = GeoMath.LOG2PI - viewer.dem_layers.getResolutionPower() + 1; // b = log2π - ρ + 1
        this._zbias = Math.max( tile_texture_cache.getImageZBias(), dem_zbias );

        this._rflake_list = [];

        // デバッグ統計
        this._debug_stats = viewer.debug_stats;
        this._num_procA_flakes = 0;
        this._num_procB_flakes = 0;

        // 事前生成オブジェクト
        this._view_dir_N = GeoMath.createVector3();
        this._view_dir_V = GeoMath.createVector3();

        this._near_wUV = stage.pixel_step / stage.viewer.getDotsPerPixel() * stage.camera.near;

        if ( this._globe.dem_layers.contains_v0 ) {
            this._calc_height = flake => flake.base_height;
        }
        else {
            const near = stage.camera.near;
            const view_to_gocs = stage.view_to_gocs;
            const near_center_pos = GeoMath.createVector3([
                    -view_to_gocs[ 8] * near + view_to_gocs[12],
                    -view_to_gocs[ 9] * near + view_to_gocs[13],
                    -view_to_gocs[10] * near + view_to_gocs[14]
            ]);
            this._calc_height = flake => {
                if ( flake.z < 2 ) {
                    return 0.5 * ( flake.height_min + flake.height_max );
                }
                else {
                    const height = GeoMath.dot3( near_center_pos, flake.center_unit_vector ) - GeoMath.EARTH_RADIUS;
                    return GeoMath.clamp( height, flake.height_min, flake.height_max ) ;
                }
            };
        }
    }


    /**
     * see {@link _view_pos_Q}, {@link _view_dir_wU}
     */
    private static _createViewVectors( stage: RenderStage )
    {
        var view_to_gocs = stage.view_to_gocs;
        var   dot_step = stage.pixel_step / stage.viewer.getDotsPerPixel();

        var view_pos_Q  = GeoMath.createVector3();
        var view_dir_wU = GeoMath.createVector3();

        // 地表詳細レベル (LOD) 計算用の Q, w*U ベクトルを設定
        view_pos_Q[0] = view_to_gocs[12];
        view_pos_Q[1] = view_to_gocs[13];
        view_pos_Q[2] = view_to_gocs[14];

        view_dir_wU[0] = -view_to_gocs[ 8] * dot_step;
        view_dir_wU[1] = -view_to_gocs[ 9] * dot_step;
        view_dir_wU[2] = -view_to_gocs[10] * dot_step;

        return {
            view_pos_Q,
            view_dir_wU
        };
    }


    /**
     * see {@link _clip_planes}
     */
    private static _createClipPlanes( stage: RenderStage,
                                      globe: Globe,
                                      volume_planes: readonly Vector4[] )
    {
        const elev_range = globe.getElevationRange();
        const view_to_gocs = stage.view_to_gocs;
        return createClipPlanes(
            volume_planes, stage.gocs_to_view,
            [ view_to_gocs[12], view_to_gocs[13], view_to_gocs[14] ],
            elev_range.min, elev_range.max, true );
    }


    /**
     * 描画地表断片を収集
     *
     * @returns  収集され描画地表断片の集合
     */
    traverse(): RenderFlake[]
    {
        const range = this._globe.getRootYRange();

        for ( let y = range.lower; y <= range.upper; ++y ) {
            // 領域 0/0/y を最上位とする地表断片を収集
            const root_flake = this._globe.getRootFlake( y );
            this._collectFlakes( root_flake, BboxVisibilityState.PARTIALLY_VISIBLE,
                                 this._view_clip_planes ? BboxVisibilityState.PARTIALLY_VISIBLE : BboxVisibilityState.FULLY_VISIBLE );
        }

        this._rflake_list.sort( ( a, b ) => { return a.distance_from_camera - b.distance_from_camera; } );

        // デバッグ統計
        if ( this._debug_stats ) {
            this._debug_stats.num_procA_flakes = this._num_procA_flakes;
            this._debug_stats.num_procB_flakes = this._num_procB_flakes;
        }

        return this._rflake_list;
    }


    /**
     */
    private _collectFlakes( flake: Globe.Flake, parent_visibility: BboxVisibilityState.PARTIALLY_VISIBLE | BboxVisibilityState.FULLY_VISIBLE,
                            parent_view_visibility: BboxVisibilityState = BboxVisibilityState.FULLY_VISIBLE ): void
    {
        if ( this._debug_stats !== null ) {
            this._num_procA_flakes += 1;
        }

        let visibility_state: BboxVisibilityState.PARTIALLY_VISIBLE | BboxVisibilityState.FULLY_VISIBLE;
        if ( parent_visibility === BboxVisibilityState.PARTIALLY_VISIBLE ) {
            const vs = flake.getGeoBboxVisibilityState( this._clip_planes );
            if ( vs === BboxVisibilityState.INVISIBLE ) {
                // 地表タイルが見えないので描画しない
                return;
            }
            visibility_state = vs;
        }
        else {
            visibility_state = BboxVisibilityState.FULLY_VISIBLE;
        }

        // シャドウキャスタの収集: メインカラーパスの視体積に掛かる断片はメインカラーパスと同じ LOD にして同じ断片に揃える
        // (受光側と同じメッシュでないとセルフシャドウがずれる)。掛からない断片は距離で決める
        let view_visibility = parent_view_visibility;
        if ( this._view_clip_planes !== null ) {
            if ( parent_view_visibility === BboxVisibilityState.PARTIALLY_VISIBLE ) {
                view_visibility = flake.getGeoBboxVisibilityState( this._view_clip_planes );
            }
            this._w_cone_active = ( view_visibility === BboxVisibilityState.INVISIBLE ) ? this._w_cone : 0;
        }

        if ( flake.z < this._image_zrange.min ) {
            // 地表タイルより小さな画像タイルしかない
            this._collectNextLevelFlakes( flake, visibility_state, view_visibility );   // 地表タイルを分割
            return;
        }

        if ( this._debug_stats !== null ) {
            this._num_procB_flakes += 1;
        }

        // 地表断片の詳細レベルの範囲
        const lod_range = this._getLevelOfDetailRange( flake );
        const entity_range = flake.getEntityZlevelRange();

        if ( flake.binary_manager.shouldPreventSplit() ) {
            this._addRenderFlake( flake, lod_range );
            return;
        }

        if ( lod_range.max + this._zbias < 0 ) {
            // 領域内で LOD が最も高い部分でも、どの種別のタイルの理想
            // レベルも 0 未満となる。これ以上分割しても見える結果に影
            // 響は与えられないと考えられるので分割を止める
        }
        // @ToDo: temporary code
        else if ( ( flake.height_max - flake.height_min ) > FLAKE_LIMIT_FACTOR * AreaUtil.calcAlpha( flake ) ) {
            // この地表断片を描画するが、これ以上詳細レベルを探索しない
        }
        else if ( entity_range && entity_range.max < flake.z ) {
            // Flake に Entity が重畳されている時はパフォーマンスの観点でデータの粒度以上に分割しない
        }
        else if ( lod_range.max - lod_range.min > FlakeCollector.MAX_LOD_INTERVAL || lod_range.mid + this._zbias > flake.z ) {
            //    地表断片の LOD 幅が閾値より大きい
            // or 最大タイルレベル > 地表断片レベル
            this._collectNextLevelFlakes( flake, visibility_state, view_visibility );   // 地表断片を分割
            return;
        }

        // リストに RenderFlake を追加
        this._addRenderFlake( flake, lod_range );
    }


    /**
     */
    private _collectNextLevelFlakes( flake: Globe.Flake, visibility_state: BboxVisibilityState.PARTIALLY_VISIBLE | BboxVisibilityState.FULLY_VISIBLE,
                                     view_visibility: BboxVisibilityState ): void
    {
        for ( let v = 0; v < 2; ++v ) {
            for ( let u = 0; u < 2; ++u ) {
                this._collectFlakes( flake.newChild( u, v ), visibility_state, view_visibility );
            }
        }
    }


    /**
     * 地表断片の詳細レベルの範囲を取得
     */
    private _getLevelOfDetailRange( flake: Globe.Flake ): LodRange
    {
        var pi = Math.PI;
        var  z = flake.z;
        var  x = flake.x;
        var  y = flake.y;

        // 座標範囲 (単位球メルカトル座標系)
        var  msize = Math.pow( 2, 1 - z ) * pi;
        var mx_min = -pi + x * msize;
        var my_min =  pi - (y + 1) * msize;

        var max_mstep = pi / 32;
        var    mcount = Math.ceil( msize / max_mstep );
        var    mstep  = msize / mcount;

        const r = this._calc_height( flake ) + GeoMath.EARTH_RADIUS;

        var  Q = this._view_pos_Q;
        var wU = this._view_dir_wU;

        var N = this._view_dir_N;
        var V = this._view_dir_V;
        var dMin =  Number.MAX_VALUE;
        var dMax = -Number.MAX_VALUE;

        for ( var iy = 0, my = my_min; iy < mcount + 1; ++iy, my += mstep ) {
            var ey    = Math.exp( my );
            var ey2   = ey * ey;
            var sinφ = (ey2 - 1) / (ey2 + 1);
            var cosφ =   2 * ey  / (ey2 + 1);
            var denom = 1 / (r * cosφ);
            for ( var ix = 0, mx = mx_min; ix < mcount + 1; ++ix, mx += mstep ) {
                var sinλ = Math.sin( mx );
                var cosλ = Math.cos( mx );

                // N
                N[0] = cosφ * cosλ;
                N[1] = cosφ * sinλ;
                N[2] = sinφ;

                // V = r N - Q
                V[0] = r * N[0] - Q[0];
                V[1] = r * N[1] - Q[1];
                V[2] = r * N[2] - Q[2];

                // w U.V
                var wUV = Math.max( GeoMath.dot3( wU, V ), this._w_cone_active * GeoMath.length3( V ) );

                //      w U.(r N - Q)
                // d = ---------------
                //        r Cos[φ]
                var deriv = Math.max( wUV, this._near_wUV ) * denom;

                // 最大最小を更新
                dMin = Math.min( dMin, deriv );
                dMax = Math.max( dMax, deriv );
            }
        }

        var lodMin = -GeoMath.maprayLog2( dMax );  // Log2[1/dMax]
        var lodMax = -GeoMath.maprayLog2( dMin );  // Log2[1/dMin]

        return {
            min: lodMin,
            max: lodMax,
            mid: (lodMin + lodMax) / 2
        };
    }


    /**
     * 単位球メルカトル座標 x, y の地表詳細レベルとカメラからの距離を計算
     *
     * 以下の値が設定されていなければならない。
     *
     * - this._view_pos_Q
     * - this._view_dir_wU
     *
     * @param x  X 座標
     * @param y  Y 座標
     * @param r  GOGS 原点からの距離 (Meters)
     *
     * @return 地表詳細レベルとカメラからの距離
     */
    private _calcLODAndDistance( x: number,
                                 y: number,
                                 r: number ): [ lod: number, distance: number ]
    {
        var sinλ = Math.sin( x );
        var cosλ = Math.cos( x );
        var ey    = Math.exp( y );
        var ey2   = ey * ey;
        var sinφ = (ey2 - 1) / (ey2 + 1);
        var cosφ =   2 * ey  / (ey2 + 1);

        // N
        var N = this._view_dir_N;
        N[0] = cosφ * cosλ;
        N[1] = cosφ * sinλ;
        N[2] = sinφ;

        // V = r N - Q
        var V = this._view_dir_V;
        var Q = this._view_pos_Q;
        V[0] = r * N[0] - Q[0];
        V[1] = r * N[1] - Q[1];
        V[2] = r * N[2] - Q[2];

        // w U.V
        var  wU = this._view_dir_wU;
        var wUV = Math.max( GeoMath.dot3( wU, V ), this._w_cone_active * GeoMath.length3( V ) );  // メインカラーパスでは > 0 (表示される Flake 前提)

        //          r Cos[φ]
        // 1/d = ---------------
        //        w U.(r N - Q)
        var inv_d = r * cosφ / Math.max( wUV, this._near_wUV );

        // Distance from camera
        const distance = GeoMath.length3( V );

        // Log2[1/d]
        const lod = GeoMath.maprayLog2( inv_d );

        return [ lod, distance ];
    }


    /**
     * 四隅の LOD とカメラからの距離を設定
     *
     * rflake に以下のプロパティを設定する。
     *
     * - rflake.lod_00
     * - rflake.lod_10
     * - rflake.lod_01
     * - rflake.lod_11
     */
    private _setCornerLODsAndDistances( rflake: RenderFlake ): void
    {
        var pi = Math.PI;
        var flake = rflake.flake;
        var     z = flake.z;
        var     x = flake.x;
        var     y = flake.y;

        // 座標範囲 (単位球メルカトル座標系)
        var  msize = Math.pow( 2, 1 - z ) * pi;
        var mx_min = -pi + x * msize;
        var mx_max = -pi + (x + 1) * msize;
        var my_min =  pi - (y + 1) * msize;
        var my_max =  pi - y * msize;

        // GOCS 原点からの距離
        const r = this._calc_height( flake ) + GeoMath.EARTH_RADIUS;

        // 四隅の地表詳細レベルとカメラからの距離
        [ rflake.lod_00, rflake.distance_00 ] = this._calcLODAndDistance( mx_min, my_min, r );
        [ rflake.lod_10, rflake.distance_10 ] = this._calcLODAndDistance( mx_max, my_min, r );
        [ rflake.lod_01, rflake.distance_01 ] = this._calcLODAndDistance( mx_min, my_max, r );
        [ rflake.lod_11, rflake.distance_11 ] = this._calcLODAndDistance( mx_max, my_max, r );

        // Flakeのカメラ距離の決定
        rflake.distance_from_camera = Math.min( rflake.distance_00, rflake.distance_10, rflake.distance_01, rflake.distance_11 );
    }


    /**
     * 描画地表断片を追加
     */
    private _addRenderFlake( flake: Globe.Flake, lod_range: LodRange ): void
    {
        var rflake = new RenderFlake( flake );

        rflake.lod = lod_range.mid;
        this._setCornerLODsAndDistances( rflake );

        this._rflake_list.push( rflake );
    }


    /**
     * Flake に対する LOD の許容幅
     *
     * 1つの Flake 全体に対する最小 LOD と最大 LOD の間の最大幅である。
     *
     * 有効な範囲は 0.0 < MAX_LOD_INTERVAL < 1.0 である。
     */
    private static readonly MAX_LOD_INTERVAL = 0.5;

}


/**
 * {@link FlakeCollector._getLevelOfDetailRange} の戻り値の型
 */
interface LodRange {

    min: number;
    max: number;
    mid: number;

}


/**
 * 無限に分割される問題を回避するため α に対する高さの制限
 */
const FLAKE_LIMIT_FACTOR: number = 64;


export default FlakeCollector;
