import GeoMath from "./GeoMath";


/**
 * 球面上の三角形を、辺が決めた長さ以下になるまで分ける。
 *
 * 経度・緯度・高さの頂点をそのまま 3 次元の点へ写して平らな三角形で描くと、頂点の
 * 間は球面から弦のぶん沈む (辺 L で L²/(8R)、13 km の辺で 3 m)。分けた点は経度・
 * 緯度の上で取るので、3 次元へ写すと球面に乗る。
 *
 * 長すぎる辺をその中点で切り、その辺を共有する三角形をすべて同時に 2 つに分ける。
 * 辺ごとに分け方が 1 つに決まるので、隣り合う三角形の間に T 字の継ぎ目 (ひび) が
 * できない。
 *
 * 元の頂点は先頭に同じ順で残し、足した頂点は後ろに並べる。
 *
 * @internal
 */
class SphericalSubdivider {

    /**
     * @param max_edge  辺の長さの上限 [m]
     */
    constructor( max_edge: number )
    {
        this._max_edge = max_edge;
    }


    /**
     * 分ける。
     *
     * @param points     頂点 [経度, 緯度, 高さ, ...] (度, 度, m)
     * @param triangles  三角形の頂点番号 (3 個ずつ)
     * @returns 分けた頂点と三角形。分ける辺が無ければ入力をそのまま返す
     */
    subdivide( points: ArrayLike<number>, triangles: ArrayLike<number> ): SphericalSubdivider.Result
    {
        const pts: number[] = Array.from( points );
        let tris: number[] = Array.from( triangles );
        const xyz: number[] = [];
        for ( let i = 0; i < pts.length; i += 3 ) {
            SphericalSubdivider._pushUnit( pts[i], pts[i + 1], xyz );
        }

        const limit2 = ( this._max_edge / GeoMath.EARTH_RADIUS ) ** 2;
        let split = false;

        for ( ;; ) {
            // この回で切る辺と、その中点の番号。
            const mid = new Map<number, number>();
            for ( let t = 0; t < tris.length; t += 3 ) {
                for ( let e = 0; e < 3; ++e ) {
                    const a = tris[t + e];
                    const b = tris[t + ( e + 1 ) % 3];
                    const key = SphericalSubdivider._edgeKey( a, b );
                    if ( mid.has( key ) ) continue;
                    if ( SphericalSubdivider._chord2( xyz, a, b ) > limit2 ) {
                        mid.set( key, SphericalSubdivider._addMidpoint( pts, xyz, a, b ) );
                    }
                }
            }
            if ( mid.size === 0 ) break;
            split = true;
            tris = SphericalSubdivider._splitTriangles( tris, mid );
        }

        if ( !split ) {
            return { points: Float64Array.from( points ), triangles: Uint32Array.from( triangles ) };
        }
        return { points: Float64Array.from( pts ), triangles: Uint32Array.from( tris ) };
    }


    /**
     * 切る辺を含む三角形を分ける。1 回に切れる辺の数で、1 つの三角形は 2〜4 個になる。
     * 向き (頂点の回り方) は元の三角形と同じに保つ。
     */
    private static _splitTriangles( tris: number[], mid: Map<number, number> ): number[]
    {
        const out: number[] = [];
        const key = SphericalSubdivider._edgeKey;
        for ( let t = 0; t < tris.length; t += 3 ) {
            const a = tris[t], b = tris[t + 1], c = tris[t + 2];
            const ab = mid.get( key( a, b ) );
            const bc = mid.get( key( b, c ) );
            const ca = mid.get( key( c, a ) );
            const n = ( ab !== undefined ? 1 : 0 ) + ( bc !== undefined ? 1 : 0 ) + ( ca !== undefined ? 1 : 0 );
            if ( n === 0 ) {
                out.push( a, b, c );
            }
            else if ( n === 3 ) {
                out.push( a, ab!, ca!,  ab!, b, bc!,  ca!, bc!, c,  ab!, bc!, ca! );
            }
            else if ( n === 1 ) {
                if ( ab !== undefined )      out.push( a, ab, c,  ab, b, c );
                else if ( bc !== undefined ) out.push( b, bc, a,  bc, c, a );
                else                         out.push( c, ca!, b,  ca!, a, b );
            }
            else {
                // 2 辺を切る。切らない辺の向かいの頂点から、切った 2 点を結ぶ。
                if ( ab === undefined )      SphericalSubdivider._splitTwo( c, a, b, ca!, bc!, out );
                else if ( bc === undefined ) SphericalSubdivider._splitTwo( a, b, c, ab, ca!, out );
                else                         SphericalSubdivider._splitTwo( b, c, a, bc, ab, out );
            }
        }
        return out;
    }


    /**
     * 三角形 (p, q, r) を、辺 pq の中点 m_pq と辺 rp の中点 m_rp で 3 つに分ける (辺 qr は切らない)。
     */
    private static _splitTwo( p: number, q: number, r: number, m_pq: number, m_rp: number, out: number[] ): void
    {
        out.push( p, m_pq, m_rp,  m_pq, q, r,  m_pq, r, m_rp );
    }


    /** 経度・緯度を単位球上の点にして xyz の末尾に足す。 */
    private static _pushUnit( lon: number, lat: number, xyz: number[] ): void
    {
        const lo = lon * GeoMath.DEGREE;
        const la = lat * GeoMath.DEGREE;
        const cl = Math.cos( la );
        xyz.push( cl * Math.cos( lo ), cl * Math.sin( lo ), Math.sin( la ) );
    }


    /** 単位球上の 2 点の弦の長さの 2 乗 (半径 1)。 */
    private static _chord2( xyz: number[], a: number, b: number ): number
    {
        const dx = xyz[3 * a] - xyz[3 * b];
        const dy = xyz[3 * a + 1] - xyz[3 * b + 1];
        const dz = xyz[3 * a + 2] - xyz[3 * b + 2];
        return dx * dx + dy * dy + dz * dz;
    }


    /**
     * 辺 ab の中点を足して番号を返す。
     *
     * 位置は球面上の大円の中点 (経度をそのまま平均すると日付変更線をまたぐ辺で反対側へ飛ぶ)。
     * 高さは両端の平均。
     */
    private static _addMidpoint( pts: number[], xyz: number[], a: number, b: number ): number
    {
        let x = xyz[3 * a] + xyz[3 * b];
        let y = xyz[3 * a + 1] + xyz[3 * b + 1];
        let z = xyz[3 * a + 2] + xyz[3 * b + 2];
        const len = Math.sqrt( x * x + y * y + z * z );
        x /= len; y /= len; z /= len;
        const index = pts.length / 3;
        pts.push( Math.atan2( y, x ) / GeoMath.DEGREE,
                  Math.asin( Math.max( -1.0, Math.min( 1.0, z ) ) ) / GeoMath.DEGREE,
                  0.5 * ( pts[3 * a + 2] + pts[3 * b + 2] ) );
        xyz.push( x, y, z );
        return index;
    }


    /** 向きに依らない辺の鍵。頂点番号は 2^26 未満を想定する。 */
    private static _edgeKey( a: number, b: number ): number
    {
        return a < b ? a * 67108864 + b : b * 67108864 + a;
    }


    private readonly _max_edge: number;

}


namespace SphericalSubdivider {

export interface Result {
    /** 頂点 [経度, 緯度, 高さ, ...]。元の頂点が先頭に同じ順で並ぶ。 */
    points: Float64Array;
    /** 三角形の頂点番号 */
    triangles: Uint32Array;
}

} // namespace SphericalSubdivider


export default SphericalSubdivider;
