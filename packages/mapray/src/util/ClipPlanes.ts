import GeoMath, { Vector3, Vector4, Matrix } from "../GeoMath";


/**
 * 視体積から切り取り平面を作る。
 *
 * 地形と点群が同じ手順で切り取り平面を作るので 1 箇所へ集めてある。遠方平面の
 * 切り詰めを直すときに両方を直す必要がない。
 *
 * @param volume_planes  視体積の 6 平面 (添字 1 が遠方平面)
 * @param to_view        対象の座標系から視点座標系への変換
 * @param eye            対象の座標系での視点位置
 * @param elev_min       地表の最小標高 [m]
 * @param elev_max       地表の最大標高 [m]
 * @param push_occlusion 地表遮蔽平面を先頭に積むか
 *
 * @internal
 */
export function createClipPlanes( volume_planes: readonly Vector4[], to_view: Matrix,
                                  eye: Vector3, elev_min: number, elev_max: number,
                                  push_occlusion: boolean ): Vector4[]
{
    const clip_planes: Vector4[] = [];

    const rmin = GeoMath.EARTH_RADIUS + elev_min;
    const rmax = GeoMath.EARTH_RADIUS + elev_max;

    // q = √[(P.P - rmin^2)(rmax^2 - rmin^2)] - rmin^2
    const px = eye[0], py = eye[1], pz = eye[2];
    const    p2 = px*px + py*py + pz*pz;
    const rmin2 = rmin*rmin;
    const rmax2 = rmax*rmax;
    const     q = Math.sqrt( (p2 - rmin2) * (rmax2 - rmin2) ) - rmin2;

    if ( push_occlusion ) {
        // L = <P, q> / ‖P‖
        const plane = GeoMath.createVector4();
        const recip = 1 / Math.sqrt( p2 );
        plane[0] = px * recip;
        plane[1] = py * recip;
        plane[2] = pz * recip;
        plane[3] =  q * recip;
        clip_planes.push( plane );
    }

    // L を基とした遠方距離
    const far_dist = Math.sqrt( p2 + rmax2 + 2*q );

    // 視体積平面を対象の座標系へ変換する (直交変換なので x, y, z は正規化されている)
    for ( let i = 0; i < 6; ++i ) {
        let   src_plane = volume_planes[i];
        const dst_plane = GeoMath.createVector4();

        if ( i === 1 && src_plane[3] > far_dist ) {
            // 遠方平面が必要以上に遠いとき far_dist に置き換える
            src_plane    = GeoMath.createVector4( src_plane );
            src_plane[3] = far_dist;
        }

        GeoMath.transformPlane_A( to_view, src_plane, dst_plane );

        clip_planes.push( dst_plane );
    }

    return clip_planes;
}
