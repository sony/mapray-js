import GeoMath, { Matrix, Vector3, GeoPoint } from "../GeoMath";
import type Subtree from "./Subtree";
import { EARTH_RADIUS_M, EARTH_FLATTENING, EARTH_POLAR_RADIUS_M } from "../ShaderConstants";


/**
 * タイルの空間情報の変換 (boundingVolume から ITRF の box、ITRF から GOCS)
 */


/**
 * 緯度経度からitrfを取得
 */
export function getItrf( point: GeoPoint ): Vector3
{
    const a = EARTH_RADIUS_M;
    const f = EARTH_FLATTENING;
    const e2 = f * ( 2 - f );

    const latitude = point.latitude * GeoMath.DEGREE;
    const longitude = point.longitude * GeoMath.DEGREE;

    const n = a / Math.sqrt( 1 - e2 * Math.pow( Math.sin( latitude ), 2 ) );
    return [
        ( n + point.altitude ) * Math.cos( latitude ) * Math.cos( longitude ),
        ( n + point.altitude ) * Math.cos( latitude ) * Math.sin( longitude ),
        ( n * ( 1 - e2 ) + point.altitude ) * Math.sin( latitude )
    ];
}

/**
 * region (radian の west/south/east/north + 高さ) を ITRF の box 12 要素へ変換する。
 *
 * 返り値は `[center(3), x_half(3), y_half(3), z_half(3)]`。
 *
 * region 中心の ENU 軸を張り、各軸への射影が region 全体で最大・最小になる点を
 * 解析的に求めて、region 全点を含む最小の OBB を作る。
 *
 * 軸 u への射影は、高さについて線形、経度について `atan2(u_y, u_x)` (とその対蹠) で極値、
 * 経度を固定すると緯度について `tan φ = u_z / (u_x cos λ + u_y sin λ)` で極値になる
 * (測地緯度の子午線接線が `(-sin φ cos λ, -sin φ sin λ, cos φ)` なので楕円体でも厳密)。
 * 端と、範囲内に入るこれらの極値点だけを調べれば足りる。
 *
 * antimeridian を跨ぐ region (west > east) は east に 360 度足して連続区間として
 * 扱う。畳まないと中心が地球の反対側に飛ぶ。
 */
export function regionToItrfBox( region: number[] ): number[]
{
    const to_degree = 180 / Math.PI;

    const west = region[0] * to_degree;
    const south = region[1] * to_degree;
    let east = region[2] * to_degree;
    const north = region[3] * to_degree;
    const min_height = region[4];
    const max_height = region[5];

    if ( east < west ) {
        east += 360;
    }

    const center_longitude = ( west + east ) * 0.5;
    const center_latitude = ( south + north ) * 0.5;
    const center_height = ( min_height + max_height ) * 0.5;

    const origin = getItrf( new GeoPoint( center_longitude, center_latitude, center_height ) );

    const lam = center_longitude * GeoMath.DEGREE;
    const phi = center_latitude * GeoMath.DEGREE;

    const axes: Vector3[] = [
        [-Math.sin( lam ), Math.cos( lam ), 0],
        [-Math.sin( phi ) * Math.cos( lam ), -Math.sin( phi ) * Math.sin( lam ), Math.cos( phi )],
        [Math.cos( phi ) * Math.cos( lam ), Math.cos( phi ) * Math.sin( lam ), Math.sin( phi )],
    ];

    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];

    const longitudes = [west, east];
    for ( const axis of axes ) {
        const critical_longitude = Math.atan2( axis[1], axis[0] ) * to_degree;
        for ( const candidate of [critical_longitude, critical_longitude + 180] ) {
            const longitude = west + _positiveModulo( candidate - west, 360 );
            if ( longitude < east && longitudes.indexOf( longitude ) < 0 ) {
                longitudes.push( longitude );
            }
        }
    }

    // 1 点をすべての軸へ射影する。別の軸の極値点を足しても region 内の点なので箱は緩まない
    const delta = GeoMath.createVector3();

    for ( const longitude of longitudes ) {
        const longitude_rad = longitude * GeoMath.DEGREE;

        const latitudes = [south, north];
        for ( const axis of axes ) {
            const horizontal = axis[0] * Math.cos( longitude_rad ) + axis[1] * Math.sin( longitude_rad );
            const critical_latitude = Math.atan( axis[2] / horizontal ) * to_degree;
            if ( south < critical_latitude && critical_latitude < north ) {
                latitudes.push( critical_latitude );
            }
        }

        for ( const latitude of latitudes ) {
            for ( const height of [min_height, max_height] ) {
                const point = getItrf( new GeoPoint( longitude, latitude, height ) );
                GeoMath.sub3( point, origin, delta );

                for ( let i = 0; i < 3; ++i ) {
                    const projection = GeoMath.dot3( delta, axes[i] );
                    min[i] = Math.min( min[i], projection );
                    max[i] = Math.max( max[i], projection );
                }
            }
        }
    }

    const center = GeoMath.createVector3( origin );
    const half_vec: Vector3[] = [];

    for ( let i = 0; i < 3; ++i ) {
        const half = ( max[i] - min[i] ) * 0.5;
        const offset = ( max[i] + min[i] ) * 0.5;

        GeoMath.add3( center, GeoMath.scale3( offset, axes[i], GeoMath.createVector3() ), center );
        half_vec.push( GeoMath.scale3( half, axes[i], GeoMath.createVector3() ) );
    }

    return new TileBox( center, half_vec ).toArray();
}


/**
 * implicit tiling で `level` 段目の `coords` が占める範囲
 *
 * root を各軸 0..1 としたときの、子の最小端 `min` と大きさ `size`。3 軸を `2^level` 等分し、
 * `coords.z` が無い (QUADTREE) ときは 3 軸目を分けない。
 */
export function implicitCellOf( level: number, coords: Subtree.Coords ): { min: number[], size: number[] }
{
    const size = Math.pow( 2, -level );
    return {
        min: [coords.x * size, coords.y * size, coords.z === undefined ? 0 : coords.z * size],
        size: [size, size, coords.z === undefined ? 1 : size],
    };
}


/**
 * boundingVolume を表す有向 box (タイル局所または ITRF)
 *
 * 中心と、中心から各面へのベクトル 3 本 (boundingVolume.box と同じ形) で持つ。
 * GOCS へ写して描画の判定に使う形は `Tiles3DNode.Box`。
 */
export class TileBox {

    readonly center: Vector3;

    readonly half_axes: readonly Vector3[];


    constructor( center: Vector3, half_axes: readonly Vector3[] )
    {
        this.center = center;
        this.half_axes = half_axes;
    }


    /**
     * boundingVolume.box の 12 要素から作る
     */
    static fromArray( box: readonly number[] ): TileBox
    {
        return new TileBox( [box[0], box[1], box[2]], [
            [box[3], box[4], box[5]],
            [box[6], box[7], box[8]],
            [box[9], box[10], box[11]],
        ] );
    }


    /**
     * boundingVolume.sphere を外接する軸平行の box にする
     */
    static fromSphere( sphere: readonly number[] ): TileBox
    {
        const radius = sphere[3];
        return new TileBox( [sphere[0], sphere[1], sphere[2]], [
            [radius, 0, 0],
            [0, radius, 0],
            [0, 0, radius],
        ] );
    }


    /**
     * boundingVolume.region (radian と m) を ITRF の box にする ({@link regionToItrfBox})
     */
    static fromRegion( region: number[] ): TileBox
    {
        return TileBox.fromArray( regionToItrfBox( region ) );
    }


    /**
     * boundingVolume.box の 12 要素に並べる
     */
    toArray(): number[]
    {
        return [ ...this.center, ...this.half_axes[0], ...this.half_axes[1], ...this.half_axes[2] ];
    }


    /**
     * アフィン変換を掛けた box (中心は位置、半軸は方向として変換する)
     */
    transform( matrix: Matrix ): TileBox
    {
        return new TileBox(
            GeoMath.transformPosition_A( matrix, this.center, GeoMath.createVector3() ),
            this.half_axes.map( axis => GeoMath.transformDirection_A( matrix, axis, GeoMath.createVector3() ) )
        );
    }


    /**
     * implicit tiling で `level` 段目の `coords` が占める子の box ({@link implicitCellOf})
     */
    subdivide( level: number, coords: Subtree.Coords ): TileBox
    {
        const cell = implicitCellOf( level, coords );

        const half_axes = this.half_axes.map( ( axis, i ) => GeoMath.scale3( cell.size[i], axis, GeoMath.createVector3() ) );

        // 親の最小の隅から、子の最小の隅を経て子の中心へ進む
        const center = GeoMath.createVector3( this.center );
        for ( const axis of this.half_axes ) {
            GeoMath.sub3( center, axis, center );
        }
        for ( let i = 0; i < 3; ++i ) {
            const offset = GeoMath.scale3( 2, this.half_axes[i], GeoMath.createVector3() );
            GeoMath.add3( center, GeoMath.scale3( cell.min[i], offset, offset ), center );
        }
        for ( const axis of half_axes ) {
            GeoMath.add3( center, axis, center );
        }

        return new TileBox( center, half_axes );
    }

}

/**
 * itrfからGOCSを取得
 */
export function itrfToGocs( pos: Vector3 )
{
    const φh = _itrfToφh( pos[0], pos[1], pos[2], 0.001 );   // 収束判定 (m)
    const sp = [φh.φ, Math.atan2( pos[1], pos[0] ), φh.h];
    const dst = GeoMath.createVector3();
    GeoPoint.toGocsArray( [sp[1] / GeoMath.DEGREE, sp[0] / GeoMath.DEGREE, sp[2]], 1, dst );
    return dst;
}

/**
 * @internal
 */
function _itrfToφh( qx: number, qy: number, qz: number, tolerance: number )
{
    const iteration_limit = 10;   // 最大反復回数
    const a = EARTH_RADIUS_M;
    const b = EARTH_POLAR_RADIUS_M;

    const a2 = a * a;
    const a4 = a * a * a * a;
    const b2 = b * b;
    const b4 = b * b * b * b;

    const qw = Math.sqrt( qx * qx + qy * qy );
    const φ0 = Math.atan( ( a2 * qz ) / ( b2 * qw ) );

    const qw2 = qw * qw;
    const qz2 = qz * qz;

    const h0 = ( b2 * qw2 + a2 * qz2 ) / Math.sqrt( b4 * qw2 + a4 * qz2 ) *
               ( 1 - ( a * b ) / Math.sqrt( b2 * qw2 + a2 * qz2 ) );

    let φ = φ0;
    let h = h0;

    for ( let i = 0; i < iteration_limit; ++i ) {
        const cosφ = Math.cos( φ );
        const sinφ = Math.sin( φ );
        const cosφ2 = cosφ * cosφ;
        const sinφ2 = sinφ * sinφ;

        const d = 1 / Math.sqrt( a2 * cosφ2 + b2 * sinφ2 );
        const fw = ( a2 * d + h ) * cosφ - Math.sqrt( qx * qx + qy * qy );
        const fz = ( b2 * d + h ) * sinφ - qz;

        if ( Math.abs( fw ) <= tolerance && Math.abs( fz ) <= tolerance ) {
            return { φ: φ, h: h };
        }

        const c = h + ( 2 * Math.sqrt( 2 ) * a2 * b2 ) /
                  Math.pow( a2 + b2 + ( a2 - b2 ) * Math.cos( 2 * φ ), 1.5 );

        const δφ = ( fw * sinφ - fz * cosφ ) / c;
        const δh = -fw * cosφ - fz * sinφ;

        φ += δφ;
        h += δh;
    }

    return { φ: φ, h: h };
}


function _positiveModulo( value: number, divisor: number ): number
{
    return ( ( value % divisor ) + divisor ) % divisor;
}
