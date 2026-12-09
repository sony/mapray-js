import GeoMath, { Vector3, Vector4, Matrix } from "./GeoMath";
import { createClipPlanes } from "./util/ClipPlanes";
import RenderStage from "./RenderStage";
import PointCloud from "./PointCloud";
import PointCloudFilter from "./PointCloudFilter";
import PointCloudBoxRenderObject from "./PointCloudBoxRenderObject";
import Device from "./gpu/Device";
import type PointCloudDebugPlugin from "./debug/PointCloudDebugPlugin";



/**
 * Boxを収集するツール
 * @internal
 */
class PointCloudBoxCollector {

    private _stage: RenderStage;

    private _filter?: PointCloudFilter;

    private _render_boxes: PointCloudBoxRenderObject[];

    private _render_boxes_map: Map<PointCloud.Box, PointCloudBoxRenderObject>;

    private _load_boxes: PointCloudBoxRenderObject[];

    private _load_limit: number;

    /**
     *  位置ベクトル Q
     */
    private _view_pos_Q!: Vector3;

    /**
     *  ベクトル w * U
     */
    private _view_dir_wU!: Vector3;

    /**
     *  near 平面上での ω
     */
    private _near_omega!: number;

    private _points_per_pixel!: number;

    /** 目標に近いレベルを選ぶか ({@link selectsNearestLevel}) */
    private _selects_nearest_level!: boolean;

    private _plane_threshold!: number;

    /** デバッグプラグインの統計。付いているときだけ LOD の内訳 (`PointCloud.lod_debug`) を書く */
    private _statistics?: PointCloudDebugPlugin.Statistics;

    /** 直前の `_calcPointsPerPixel` が実測点数と投影面積から見積もったか */
    private _last_measured: boolean = false;

    /** 直前の `_calcPointsPerPixel` の視軸方向の距離 [m] */
    private _last_depth: number = 0;

    /** 直前の `_calcPointsPerPixel` の格子による ppp (debug 時のみ) */
    private _last_ppp_grid: number = 0;

    /** 直前の `_calcPointsPerPixel` の実測による ppp (debug 時のみ) */
    private _last_ppp_measured: number = 0;

    private _clip_planes!: Vector4[];

    /**
     * 非表示Boxを破棄するかどうか
     * pick stageで1x1描画する場合に画面外のBoxがunloadされてしまうのを防ぐ
     */
    private _unloadInvisible: boolean;



    /**
     * @param stage   所有者である RenderStage
     * @param load_limit 読み込みが必要なBoxリストに保持する要素数の上限
     */
    constructor( stage: RenderStage, load_limit: number = 10 )
    {
        this._stage = stage;

        this._unloadInvisible = ( stage.getRenderTarget() === RenderStage.RenderTarget.SCENE );

        /**
         * 描画するBoxのリスト。
         * @private
         */
        this._render_boxes = [];

        /**
         * Box => PointCloudBoxRenderObject の辞書
         * @private
         */
        this._render_boxes_map = new Map();

        /**
         * 読み込みが必要なBoxリスト。常に優先度でソート済み。
         * @private
         */
        this._load_boxes = [];

        /**
         * 読み込みが必要なBoxリストの要素数の上限
         * @private
         */
        this._load_limit = load_limit;
    }


    /**
     */
    private _setupViewVectors( stage: RenderStage, view_to_obj: Matrix )
    {
        // @ts-ignore
        const   pixel_step = stage._pixel_step;
 
        const view_pos_Q  = GeoMath.createVector3();
        const view_dir_wU = GeoMath.createVector3();

        // 地表詳細レベル (LOD) 計算用の Q, w*U ベクトルを設定
        view_pos_Q[0] = view_to_obj[12];
        view_pos_Q[1] = view_to_obj[13];
        view_pos_Q[2] = view_to_obj[14];

        view_dir_wU[0] = -view_to_obj[ 8] * pixel_step;
        view_dir_wU[1] = -view_to_obj[ 9] * pixel_step;
        view_dir_wU[2] = -view_to_obj[10] * pixel_step;

        this._view_pos_Q  = view_pos_Q;

        this._view_dir_wU = view_dir_wU;

        const view_dir_sq = view_to_obj[8] * view_to_obj[8] + view_to_obj[9] * view_to_obj[9] + view_to_obj[10] * view_to_obj[10];
        this._near_omega = stage.camera.near * pixel_step * view_dir_sq;
    }


    /**
     * 切り取り平面を作る。地形 (FlakeCollector) と同じ手順だが、地表遮蔽平面は
     * 積まない。
     */
    private _setupClipPlanes( stage: RenderStage, view_to_obj: Matrix, obj_to_view: Matrix )
    {
        const root_flake = stage.viewer.globe.root_flake;
        this._clip_planes = createClipPlanes(
            stage.getVolumePlanes(), obj_to_view,
            [ view_to_obj[12], view_to_obj[13], view_to_obj[14] ],
            root_flake.height_min, root_flake.height_max, false );
    }


    /**
     * 点群Boxを収集する
     * @param point_cloud 点群
     * @return 収集された点群Boxの集合
     */
    traverse( point_cloud: PointCloud ): { visible_boxes: PointCloudBoxRenderObject[], load_boxes: PointCloudBoxRenderObject[] }
    {
        const inv_mat = GeoMath.inverse_A( point_cloud.getMatrix( MATRIX_BUF_1 ), MATRIX_BUF_1 );
        // @ts-ignore
        const view_to_obj = GeoMath.mul_AA( inv_mat, this._stage._view_to_gocs, MATRIX_BUF_1 );
        const obj_to_view = GeoMath.inverse_A( view_to_obj, MATRIX_BUF_2 );

        this._setupViewVectors( this._stage, view_to_obj );
        this._setupClipPlanes( this._stage, view_to_obj, obj_to_view );

        this._filter           = point_cloud.getFilter();
        this._points_per_pixel = point_cloud.getPointsPerPixel();
        this._selects_nearest_level = PointCloudBoxCollector.selectsNearestLevel(
            this._stage.glenv.backend, PointCloud.lod_mode );
        this._plane_threshold  = point_cloud.plane_threshold;

        // 描いた箱と点の数はプラグインが描画時に数える。ここは LOD の内訳だけ
        this._statistics = point_cloud.getDebugPlugin()?.statistics;
        if ( this._statistics && PointCloud.lod_debug ) this._statistics.lod = {};
        this._updateBox( point_cloud.root, 0 );
        return {
            visible_boxes: this._render_boxes,
            load_boxes: this._load_boxes,
        };
    }


    /**
     */
    private _updateBox( box: PointCloud.Box, parent_ppp: number, pass_all_descendants: boolean = false ) {
        let is_invisible = box.isInvisible( this._clip_planes );

        if ( this._filter && !pass_all_descendants && box.z > 0 ) {
            const filter_result = this._filter.filter( box );
            if ( filter_result === PointCloudFilter.Result.BLOCK ) {
                is_invisible = true;
            }
            else if ( filter_result === PointCloudFilter.Result.PASS ) {
                pass_all_descendants = true;
            }
        }

        if ( is_invisible ) {
            if ( this._unloadInvisible ) {
                box.disposeChildren();
            }
            return;
        }

        let box_ppp, lodStatus;
        if ( box.is_loaded ) {
            box_ppp = this._calcPointsPerPixel( box );
            lodStatus = box_ppp < this._points_per_pixel ? LodStatus.LOAD_NEXT_LEVEL : LodStatus.UNLOAD_NEXT_LEVEL;
            if ( lodStatus === LodStatus.LOAD_NEXT_LEVEL && this._selects_nearest_level &&
                 !this._descendsToNextLevel( box_ppp, this._childPointsPerPixel( box, box_ppp ) ) ) {
                // 子を捨てるとカメラが戻ったときに読み直しになるので、降りないだけにする
                lodStatus = LodStatus.KEEP_STATUS;
            }
        }
        else {
            lodStatus = LodStatus.KEEP_STATUS;
        }

        if ( lodStatus === LodStatus.LOAD_NEXT_LEVEL ) { // if more detaild data is required then load nextLevel
            // 子Boxを読み込む
            this._collectNextLevel( box, box_ppp as number, pass_all_descendants );

            // 子Boxがない領域を描画する
            //  [box]
            //    |--a1--[B]
            //    |--a2--[C]
            //    |--a3-- x
            //    `--a4-- x
            //    - boxは、8分割された領域のうち、a1, a2, a3、a4の領域に点が含まれている。
            //    - このうちa1, a2については子Box(B, C)があり、a3, a4は子Boxを持っていない。
            //    - この場合、a3, a4の領域についはAが描画する。（a1, a2の領域については、B, Cにより描画される）
            let point_count = 0;
            for ( let i=0; i<8; i++ ) {
                if ( box.cellPointsAvailable( i ) && !box.getChild( i ) ) {
                    point_count += this._pushBox( box, i, box_ppp as number, parent_ppp );
                }
            }
            if ( point_count > 0 ) this._recordLod( box, box_ppp as number, point_count );
            return;
        }
        else if ( lodStatus === LodStatus.UNLOAD_NEXT_LEVEL ) { // if more detaild data is not required then dispose children
            if ( this._unloadInvisible ) {
                box.disposeChildren();
            }
        }

        if ( box.status !== PointCloud.Box.Status.DESTROYED ) {
            // [parent]
            //    |--a1--[box]
            //    |--a2--[C]
            //    |--a3-- x
            //    `--a4-- x
            //    - box が読み込まれている場合 box を描画する。
            //    - box の読み込みが完了するまでは、Aがa1領域を描画する(読み込み中は枠のみ描画される場合があるため、box も描画する)。
            // @ts-ignore
            const point_count = this._pushBox( box, undefined, box_ppp, parent_ppp );
            if ( point_count > 0 ) this._recordLod( box, box_ppp as number, point_count );
            if ( box.status === PointCloud.Box.Status.LOADING || box.status === PointCloud.Box.Status.NOT_LOADED ) {
                const parent = box.parent;
                if ( parent ) {
                    this._pushBox( parent, parent.indexOf(box), parent_ppp, parent_ppp );
                }
            }
        }
    }


    /**
     * 目標を下回った箱で、目標に近いレベルを選ぶか (選ばなければ必ず 1 レベル降りる)
     *
     * 近い側を選ぶのは WebGPU で `NEAREST_LEVEL` を指定したときだけで、WebGL2 は指定を見ない。
     * @internal
     */
    static selectsNearestLevel( backend: Device.Backend, mode: PointCloud.LodMode ): boolean
    {
        return backend !== Device.Backend.WEBGL2 && mode === PointCloud.LodMode.NEAREST_LEVEL;
    }


    /**
     * 目標を下回ったこの箱から、1 レベル降りるかどうか (`NEAREST_LEVEL` のとき)
     *
     * 目標を挟む 2 レベルのうち目標に近い側を選ぶ (幾何平均が目標を超えるなら降りない)。
     * @param box_ppp   この箱の解像度 (points/pixel)
     * @param child_ppp 子Boxの解像度 (points/pixel)
     */
    private _descendsToNextLevel( box_ppp: number, child_ppp: number ): boolean {
        return box_ppp * child_ppp <= this._points_per_pixel * this._points_per_pixel;
    }


    /**
     * 子Boxの解像度。読み込み済みの子のうち最も細かい値。子が無ければ 1 レベル分 (2 倍) と見なす
     */
    private _childPointsPerPixel( box: PointCloud.Box, box_ppp: number ): number {
        const saved_measured = this._last_measured;
        const saved_depth    = this._last_depth;
        const saved_grid     = this._last_ppp_grid;
        const saved_ppp      = this._last_ppp_measured;
        let child_ppp = 0;
        for ( let i=0; i<8; i++ ) {
            const child = box.getChild( i );
            if ( child && child.is_loaded ) {
                const ppp = this._calcPointsPerPixel( child );
                if ( ppp > child_ppp ) child_ppp = ppp;
            }
        }
        this._last_measured      = saved_measured;
        this._last_depth         = saved_depth;
        this._last_ppp_grid      = saved_grid;
        this._last_ppp_measured  = saved_ppp;
        return child_ppp > 0 ? child_ppp : 2 * box_ppp;
    }


    /**
     * 描画した箱をレベルごとに数える (`PointCloud.lod_debug` が真のときだけ)
     */
    private _recordLod( box: PointCloud.Box, ppp: number, point_count: number ) {
        const lod = this._statistics?.lod;
        if ( !lod ) return;
        const e = lod[ box.level ] ?? ( lod[ box.level ] = {
            size: box.size, boxes: 0, points: 0, measured_boxes: 0,
            ppp_min: Number.POSITIVE_INFINITY, ppp_max: 0, ppp_weighted_sum: 0,
            ppp_grid_weighted_sum: 0, ppp_measured_weighted_sum: 0, ev0_ratio_sum: 0,
            depth_min: Number.POSITIVE_INFINITY, depth_max: 0,
        } );
        e.boxes++;
        e.points += point_count;
        if ( this._last_measured ) e.measured_boxes++;
        if ( ppp < e.ppp_min ) e.ppp_min = ppp;
        if ( ppp > e.ppp_max ) e.ppp_max = ppp;
        e.ppp_weighted_sum += ppp * point_count;
        e.ppp_grid_weighted_sum += this._last_ppp_grid * point_count;
        e.ppp_measured_weighted_sum += this._last_ppp_measured * point_count;
        e.ev0_ratio_sum += box.eigenVectorLength[0] / box.size;
        if ( this._last_depth < e.depth_min ) e.depth_min = this._last_depth;
        if ( this._last_depth > e.depth_max ) e.depth_max = this._last_depth;
    }


    /**
     * スクリーン１画素あたりの点の数[points/pixel]を計算する。
     * 例えば、2画素につき1点の間隔で並んでいる場合は 0.5 を返す。
     * @param box Box
     */
    private _calcPointsPerPixel( box: PointCloud.Box ) {
        const grid_density = 64 / box.size; // (128 / (2*box.size)) = 1セルの大きさ（点の間隔）
        const is_plane = box.eigenVectorLength[0] < box.size * this._plane_threshold;
        const measurable = box.eigenVectorLength[0] > 0;
        const measured_density = ( measurable && ( is_plane || PointCloud.lod_debug ) ?
                                   this._measuredDensity( box ) : 0 );
        let points_per_pixel;

        if ( measurable && is_plane ) {
            points_per_pixel = measured_density;
            this._last_measured = true;
        }
        else {
            points_per_pixel = grid_density;
            this._last_measured = false;
        }

        const diff = GeoMath.createVector3([
                box.gocs_center[0] + box.average[0] - this._view_pos_Q[0],
                box.gocs_center[1] + box.average[1] - this._view_pos_Q[1],
                box.gocs_center[2] + box.average[2] - this._view_pos_Q[2]
        ]);

        // ω スクリーン上の１画素の一辺の長さを、box.averageの位置に投影した長さ
        // 視点を含む Box では box.average が視点の後方になりうるので、ω に near 平面での値で下限を設ける
        const ω = Math.max( GeoMath.dot3( this._view_dir_wU, diff ), this._near_omega );
        if ( PointCloud.lod_debug ) {
            // @ts-ignore
            this._last_depth = ω / this._stage._pixel_step;
            this._last_ppp_grid = ω * grid_density;
            this._last_ppp_measured = ω * measured_density;
        }
        return ω * points_per_pixel;
    }


    /**
     * 実測点数と、点の分布 (楕円体) を視線方向へ落とした影の面積から出す点の間隔 [points/m]
     */
    private _measuredDensity( box: PointCloud.Box ): number {
        const dir = GeoMath.normalize3( this._view_dir_wU, GeoMath.createVector3f() );

        const [ ev1,  ev2,  ev3  ] = box.eigenVector;
        const [ ev1l, ev2l, ev3l ] = box.eigenVectorLength;
        const n = GeoMath.createVector3([
                GeoMath.dot3(ev2, dir),
                GeoMath.dot3(ev1, dir),
                GeoMath.dot3(ev3, dir)
        ]);
        const s = (n[0] * n[0]) / (ev2l * ev2l) + (n[2] * n[2]) / (ev3l * ev3l);
        const nn = GeoMath.createVector3([
                s * ev3l * ev1l / ev2l * n[0],
                s * ev2l * ev3l / ev1l * n[1],
                s * ev1l * ev2l / ev3l * n[2]
        ]);
        GeoMath.normalize3(nn, nn);
        const area_calc = (nn[0] * n[0] + nn[1] * n[1] + nn[2] * n[2]) * (
            Math.PI * ev1l * ev2l * ev3l /
            Math.sqrt(nn[0] * nn[0] * ev2l * ev2l + nn[1] * nn[1] * ev1l * ev1l + nn[2] * nn[2] * ev3l * ev3l)
        );
        const area = Math.min(Math.max(area_calc, 0.05 * box.proj_area), box.proj_area);
        return Math.sqrt( box.vertex_length / area );
    }


    /**
     * 描画対象を追加
     * 
     * @param box
     * @param targetChild cell領域を指定する場合は数字、全体を描画する場合はnullを指定する
     * @param ppp 描画時の解像度 (points per pixel)
     * @param parent_ppp 親Boxの描画時の解像度 (points per pixel)
     * @return 描画に加えた点の数 (LOD の内訳を数えるため)
     */
    private _pushBox( box: PointCloud.Box, target_child: number | undefined, ppp: number, parent_ppp: number ): number {
        let ro = this._render_boxes_map.get( box );
        if ( ro ) {
            if ( target_child === undefined ) {
                ro.setWholeRegion( ppp );
            }
            else {
                ro.pushRegion( target_child, ppp );
            }
        }
        else {
            const diff = GeoMath.createVector3(box.is_loaded ?
                [
                    box.gocs_center[0] + box.average[0] - this._view_pos_Q[0],
                    box.gocs_center[1] + box.average[1] - this._view_pos_Q[1],
                    box.gocs_center[2] + box.average[2] - this._view_pos_Q[2]
                ]:
                [
                    box.gocs_center[0] - this._view_pos_Q[0],
                    box.gocs_center[1] - this._view_pos_Q[1],
                    box.gocs_center[2] - this._view_pos_Q[2]
                ]
            );
            const distance = Math.sqrt(diff[0]*diff[0] + diff[1]*diff[1] + diff[2]*diff[2]);
            ro = new PointCloudBoxRenderObject( box, distance, parent_ppp );
            if ( target_child === undefined ) {
                ro.setWholeRegion( ppp );
            }
            else {
                ro.pushRegion( target_child, ppp );
            }
            this._render_boxes.push( ro );
            this._render_boxes_map.set( box, ro );

            if ( box.status === PointCloud.Box.Status.NOT_LOADED ) {
                this._pushLoadBox( ro );
            }
        }
        return target_child === undefined ? box.getNumPoints() : box.getNumPoints( target_child );
    }


    /**
     * 描画対象として追加
     */
    private _pushLoadBox( ro: PointCloudBoxRenderObject ) {
        const compareFunc = (ro1: PointCloudBoxRenderObject, ro2: PointCloudBoxRenderObject) => ro1.parent_points_per_pixel < ro2.parent_points_per_pixel;
        const index = this._binarySearch( this._load_boxes, ro, compareFunc );
        if ( index === -1) this._load_boxes.push(ro);
        else this._insert_with_limit( this._load_boxes, index, ro, this._load_limit );
    }


    /**
     */
    private _insert_with_limit( list: PointCloudBoxRenderObject[], index: number, item: PointCloudBoxRenderObject, limit: number ) {
        if ( limit === undefined || limit - list.length > 0) {
            list.splice( index, 0, item );
        }
        else {
            // we couldn't increase the size
            if (index === list.length) return;
            for ( let i=list.length-1; i>index; i-- ) {
                list[i] = list[i-1];
            }
            list[index] = item;
        }
    }


    /**
     * @param Array<T> sorted_list ソート済みリスト
     */
    private _binarySearch( sorted_list: PointCloudBoxRenderObject[], value: PointCloudBoxRenderObject, compareFunc: BSCompareFunc<PointCloudBoxRenderObject> ) {
        if ( sorted_list.length === 0 ) return -1;
        if ( compareFunc( value, sorted_list[ 0 ] ) ) return 0;
        if ( compareFunc( sorted_list[sorted_list.length - 1], value ) ) return sorted_list.length;
        if ( sorted_list.length === 1 ) return sorted_list.length;
        return this._binarySearchInner( sorted_list, value, compareFunc, 0, sorted_list.length - 1 );
    }


    /**
     */
    private _binarySearchInner( sorted_list: PointCloudBoxRenderObject[], value: PointCloudBoxRenderObject, compareFunc: BSCompareFunc<PointCloudBoxRenderObject>, min: number, max: number ): number {
        if ( max - min === 1 ) return max;
        const mid = 0.5 * (min + max) | 0;
        if ( compareFunc( sorted_list[mid], value ) ) min = mid;
        else max = mid;
        return this._binarySearchInner( sorted_list, value, compareFunc, min, max );
    }


    /**
     */
    private _collectNextLevel( box: PointCloud.Box, parent_ppp: number, pass_all_descendants: boolean ) {
        let child: PointCloud.Box | undefined;
        for ( let i=0; i<8; i++ ) {
            if ( child = box.newChild( i ) ) {
                this._updateBox( child, parent_ppp, pass_all_descendants );
            }
        }
    }
}



type BSCompareFunc<T> = (obj1: T, obj2: T) => boolean;

const MATRIX_BUF_1 = GeoMath.createMatrix();
const MATRIX_BUF_2 = GeoMath.createMatrix();



/**
 * Boxの解像度の状態を表す列挙型
 * @see PointCloud.Box.status
 */
export enum LodStatus {
    /**
     * 目標解像度に達しておらず、次のレベルのBoxを読み込む必要があることを示しす。
     */
    LOAD_NEXT_LEVEL,

    /**
     * 読み込み中などの理由で解像度が計算できないため、現状を維持することを示す。
     */
    KEEP_STATUS,

    /**
     * 目標解像度に達しており、次のレベルのBoxが必要ないことを示す。
     */
    UNLOAD_NEXT_LEVEL,
};



export default PointCloudBoxCollector;
