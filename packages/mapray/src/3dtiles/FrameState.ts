import GeoMath, { Vector3, Vector4 } from "../GeoMath";
import Camera from "../Camera";
import RenderStage from "../RenderStage";
import Tiles3DNode from "./Tiles3DNode";


class FrameState {

    private _render_stage: RenderStage;

    private _camera: Camera;

    private _camera_pos: Vector3;

    private _frustum_planes: Vector4[];

    private _sse_denominator: number;

    private _sse_threshold: number;

    private _frame_count: number;

    private _cache_delete_interval: number;

    private _min_distance: number;

    private _max_distance: number;

    private _vertical_offset: number;


    /**
     * @param volume_planes  走査する体積の平面 (視点空間)。省略時は stage の視体積。
     *     影キャスタの収集では光の方向へ広げた体積を渡す
     */
    constructor( scene: FrameState.SceneSettings, stage: RenderStage, frame_count: number, volume_planes?: readonly Vector4[] )
    {
        this._frame_count = frame_count;
        this._render_stage = stage;

        this._camera = stage.viewer.camera;
        this._camera_pos = GeoMath.transformPosition_A( stage.view_to_gocs, [0, 0, 0], GeoMath.createVector3() );

        this._frustum_planes = [];
        for ( const plane of ( volume_planes ?? stage.getVolumePlanes() ) ) {
            this._frustum_planes.push( GeoMath.transformPlane_A( stage.gocs_to_view, plane, GeoMath.createVector4() ) );
        }

        // camera.fov は対角の画角 (Camera の投影と同じ)。画面の高さと組むので縦の画角に直す
        const diagonal = Math.sqrt( stage.width * stage.width + stage.height * stage.height );
        this._sse_denominator = 2 * Math.tan( this._camera.fov * GeoMath.DEGREE / 2 ) * stage.height / diagonal;
        this._sse_threshold = scene.sse_threshold * scene.lod_factor;
        this._cache_delete_interval = scene.getCacheDeleteInterval();
        this._min_distance = scene.min_distance ?? 0;
        this._max_distance = scene.max_distance ?? Number.POSITIVE_INFINITY;
        this._vertical_offset = scene.vertical_offset ?? 0;
    }


    /**
     * ノードが絵に出うるか (視錐台の中で、シーンの表示距離の範囲に掛かり、カメラが viewerRequestVolume の中にある)
     *
     * 範囲外のノードは要求も描画も細分もしない。境界箱が範囲に一部でも掛かれば真。
     */
    isNodeVisible( node: Tiles3DNode ): boolean
    {
        return this._isNodeVisible( node, 0 );
    }


    /**
     * 子孫を探索するための可視判定。表示対象そのものの距離判定には使わない。
     */
    isNodeVisibleForTraversal( node: Tiles3DNode ): boolean
    {
        const implicit_info = node.getImplicitTileInfo();
        const may_have_descendants = node.children.length > 0 ||
                                     node.hasJsonContent() ||
                                     node.hasUnresolvedContent() ||
                                     ( implicit_info !== undefined &&
                                       ( implicit_info.expandable || implicit_info.subtree_indices.length > 0 ) );
        const margin = may_have_descendants ? 2 * Math.abs( this._vertical_offset ) : 0;
        return this._isNodeVisible( node, margin );
    }


    private _isNodeVisible( node: Tiles3DNode, descendant_offset_margin: number ): boolean
    {
        const box = node.getBoundingBox();
        // 箱を動かす代わりに、カメラと視錐台を逆向きに動かす
        const offset = this._getOffset( box, FrameState._tmp_offset );
        if ( !box.isVisible( this._getShiftedPlanes( offset, descendant_offset_margin ) ) ) {
            return false;
        }
        const camera_pos = this._getShiftedCameraPosition( offset );
        if ( !node.isInViewerRequestVolume( camera_pos ) ) {
            return false;
        }
        if ( this._max_distance !== Number.POSITIVE_INFINITY &&
             box.getDistance( camera_pos ) > this._max_distance + descendant_offset_margin ) {
            return false;
        }
        if ( this._min_distance > 0 ) {
            // 箱全体が近い側の範囲内なら、このシーンは描かない (近景用の別シーンに任せる)
            const size = box.getSize();
            const radius = 0.5 * Math.sqrt( size[0] * size[0] + size[1] * size[1] + size[2] * size[2] );
            const farthest = GeoMath.length3( GeoMath.sub3( box.getCenter(), camera_pos, FrameState._tmp_vec ) ) + radius;
            if ( farthest < this._min_distance - descendant_offset_margin ) {
                return false;
            }
        }
        return true;
    }


    /**
     * 描画で箱の中身に掛かる鉛直オフセット (GOCS)。描画 (TileRenderer) と同じく、地球の中心から外への向きを上とする
     */
    private _getOffset( box: Tiles3DNode.Box, dst: Vector3 ): Vector3 | undefined
    {
        if ( this._vertical_offset === 0 ) {
            return undefined;
        }
        const center = box.getCenter();
        const len = GeoMath.length3( center );
        // 中心が原点から 1 mm 未満だと、上方向が決まらない。描画もオフセットを掛けない。
        if ( len <= 1e-3 ) {
            return undefined;
        }
        return GeoMath.scale3( this._vertical_offset / len, center, dst );
    }


    /** オフセットの分だけ動かした箱を、元の箱で判定できるように平面を動かす */
    private _getShiftedPlanes( offset: Vector3 | undefined, margin: number ): Vector4[]
    {
        // 親子で中心方向が異なるため、祖先の箱だけを動かすと子孫の移動分を覆えない。
        // 2 つのオフセットベクトルの差は最大 2 * |vertical_offset| なので、
        // その分だけ平面を広げ、子孫が親の外へ出ても祖先判定で落とさない。
        if ( !offset && margin === 0 ) {
            return this._frustum_planes;
        }
        const planes = FrameState._tmp_planes;
        planes.length = this._frustum_planes.length;
        for ( let i = 0; i < this._frustum_planes.length; ++i ) {
            const src = this._frustum_planes[i];
            const dst = planes[i] ?? ( planes[i] = GeoMath.createVector4() );
            dst[0] = src[0];
            dst[1] = src[1];
            dst[2] = src[2];
            const shift = offset ? src[0] * offset[0] + src[1] * offset[1] + src[2] * offset[2] : 0;
            const normal_length = Math.sqrt( src[0] * src[0] + src[1] * src[1] + src[2] * src[2] );
            dst[3] = src[3] + shift + margin * normal_length;
        }
        return planes;
    }


    private _getShiftedCameraPosition( offset: Vector3 | undefined ): Vector3
    {
        if ( !offset ) {
            return this._camera_pos;
        }
        return GeoMath.sub3( this._camera_pos, offset, FrameState._tmp_camera_pos );
    }


    private static readonly _tmp_vec = GeoMath.createVector3();

    private static readonly _tmp_offset = GeoMath.createVector3();

    private static readonly _tmp_camera_pos = GeoMath.createVector3();

    private static readonly _tmp_planes: Vector4[] = [];


    /**
     * この状態を生成したレンダーステージを取得
     * @internal
     */
    getRenderStage()
    {
        return this._render_stage;
    }


    getFrustumPlanes()
    {
        return this._frustum_planes;
    }


    get sse_threshold(): number
    {
        return this._sse_threshold;
    }


    getScreenSpaceError( node: Tiles3DNode )
    {
        const geometric_error = node.getGeometricError();
        // 箱の中では距離が 0 なので、誤差 0 だと 0 / 0 の NaN になり、閾値の比較が偽になって細分してしまう
        if ( geometric_error <= 0 ) {
            return 0;
        }
        const box = node.getBoundingBox();
        const distance = box.getDistance( this._getShiftedCameraPosition( this._getOffset( box, FrameState._tmp_offset ) ) );
        return ( geometric_error * this._render_stage.height ) / ( distance * this._sse_denominator );
    }


    getFrameCount()
    {
        return this._frame_count;
    }


    getCacheDeleteInterval()
    {
        return this._cache_delete_interval;
    }

}



namespace FrameState {


/** フレームの走査が読むシーンの設定。実装は Tiles3DScene */
export interface SceneSettings {

    /** 画面上の許容誤差 (Pixels) */
    readonly sse_threshold: number;

    /** {@link sse_threshold} に掛ける倍率 (無次元) */
    readonly lod_factor: number;

    /** 描画する最小距離 (m) */
    readonly min_distance: number;

    /** 描画する最大距離 (m) */
    readonly max_distance: number;

    /** 描画でタイルを上へずらす量 (m) */
    readonly vertical_offset: number;

    /** タイルキャッシュの削除間隔 (フレーム数) */
    getCacheDeleteInterval(): number;

}


} // namespace FrameState



export default FrameState;
