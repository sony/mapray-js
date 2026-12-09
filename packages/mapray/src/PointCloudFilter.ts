import GeoMath from "./GeoMath";

import PointCloud from "./PointCloud";
import GeoPoint from "./GeoPoint";
import GeoRegion from "./GeoRegion";

import { Enum, type EnumType } from "./util/type";



/**
 * 点群フィルタ
 * 点群データのうち指定した領域以外は読み込まれなくなります。
 * @see {@link PointCloud.setFilter}
 */
interface PointCloudFilter {

    /**
     * 指定された Box にフィルタを適用します
     * 全ての点が表示状態、全ての点が非表示状態、一部の点が表示状態 のいずれかをリターンします。
     */
    filter: ( box: PointCloud.Box ) => PointCloudFilter.Result;

}



namespace PointCloudFilter {



export const Result = Enum({

    /**
     * 非表示（非対象）
     * Box 全体が完全に表示対象ではない。このBoxの子孫も全て表示対象でないことを意味する。
     */
    BLOCK: "block",

    /**
     * 部分的に表示（部分的に対象）
     * 部分的に表示対象である。
     */
    PARTIAL: "partial",

    /**
     * 表示（対象）
     * Box 全体が完全に表示対象である。このBoxの子孫も全て表示対象であることを意味する。
     */
    PASS: "pass",

});

/** @hidden */
export type Result = EnumType<typeof Result>;



/**
 * 全ての点が非表示となるフィルタ
 */
export class AllBlockFilter implements PointCloudFilter {

    filter( box: PointCloud.Box ): Result
    {
        return PointCloudFilter.Result.BLOCK;
    }

}



/**
 * 全ての点が表示となるフィルタ
 */
export class AllPassFilter implements PointCloudFilter {

    filter( box: PointCloud.Box ): Result
    {
        return PointCloudFilter.Result.PASS;
    }

}



/**
 * GeoRetion リストにより表示領域を定義するフィルタ
 * リスト要素のうち1つでも領域が重なる場合は表示する。
 */
export class GeoRegionListFilter implements PointCloudFilter {

    private _entries: GeoRegionListFilterEntry[] = [];

    constructor( entries: GeoRegionListFilterEntry[] )
    {
        this._entries = entries;
    }

    filter( box: PointCloud.Box ): PointCloudFilter.Result
    {
        if ( box.z < 2 ) return PointCloudFilter.Result.PARTIAL;

        const v3 = GeoMath.createVector3();
        const gp = new GeoPoint();
        const box_bbox = new GeoRegion();
        for ( const z of [box.gocs_min[2], box.gocs_max[2]] )
        for ( const y of [box.gocs_min[1], box.gocs_max[1]] )
        for ( const x of [box.gocs_min[0], box.gocs_max[0]] )
        {
            v3[0] = x, v3[1] = y, v3[2] = z;
            gp.setFromGocs( v3 );
            box_bbox.addPoint( gp );
        }

        for ( const entry of this._entries ) {
            if ( box_bbox.intersects2D( entry.region ) ) {
                return PointCloudFilter.Result.PARTIAL;
            }
        }

        return PointCloudFilter.Result.BLOCK;
    }
}

export interface GeoRegionListFilterEntry {
    region: GeoRegion;
}






} // namespace PointCloudFilter



export default PointCloudFilter;
