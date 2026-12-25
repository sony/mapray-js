/**
 * 地表領域ユーティリティー
 */
class DemUtil
{
    private constructor() {}


    /**
     * 有効な標高が 1 つも無い領域の標高代表値を返す。
     *
     * 境界箱と LOD に使う代表値は、DEM の無い所では 0 とする。地表メッシュの頂点の標高は NaN のまま残る。
     * 範囲を ±MAX_VALUE、平均を NaN のまま残すと、境界箱と LOD の計算が壊れる。
     */
    static getNoDataRepresentative(): { base_height: number, height_min: number, height_max: number }
    {
        return { base_height: 0, height_min: 0, height_max: 0 };
    }


    /**
     * ( u, v ) 位置の標高を四点から線形補間して返す。
     * 四点のいずれかに NaN が含まれる場合 ( u, v ) 位置によって返す値が変わる。
     * @return 線形補間された標高値
     */
    static linearInterpolateHeights( heights: [ number, number, number, number ] | null, u: number, v: number ): number
    {
        if ( heights ) {
            const [ h00, h10, h01, h11 ] = heights;
            return (
                ( h00 * ( 1 - u ) + h10 * u ) * ( 1 - v ) +
                ( h01 * ( 1 - u ) + h11 * u ) * v
            );
        }
        else {
            return NaN;
        }
    }


    /**
     * ( u, v ) 位置の標高を四点から線形補間して返す。
     * 四点のいずれかに NaN が含まれる場合 ( u, v ) 位置によって返す値が変わる。
     * @return 線形補間された標高値
     */
    static fillNaNDiagonal( heights: [ number, number, number, number ], u: number, v: number, m: number = 0 ): [ number, number, number, number ] | null
    {
        const nan_state = (
            (isNaN( heights[0] ) ? 1 : 0) |
            (isNaN( heights[1] ) ? 2 : 0) |
            (isNaN( heights[2] ) ? 4 : 0) |
            (isNaN( heights[3] ) ? 8 : 0)
        );

        if ( nan_state === 15 ) return null;
        if ( nan_state ===  0 ) return heights;

        // h0:1 ------ h1:2 -->
        //   |           |    u
        //   |           |
        //   |           |
        // h2:4 ------ h3:8
        //   |
        //   v v
        let [ h0, h1, h2, h3 ] = heights;

        switch ( nan_state ) {
            // 3 points are NaN                                               // 0 1 2 3
            case 14: return (  u + v > 0.5 + m ) ? null : [ h0, h0, h0, h0 ]; // v n n n :   u +   v < 0.5 - m
            case 13: return (  u - v < 0.5 - m ) ? null : [ h1, h1, h1, h1 ]; // n v n n : 1-u +   v > 0.5 - m
            case 11: return ( -u + v < 0.5 - m ) ? null : [ h2, h2, h2, h2 ]; // n n v n :   u + 1-v > 0.5 - m
            case  7: return (  u + v < 1.5 - m ) ? null : [ h3, h3, h3, h3 ]; // n n n v : 1-u + 1-v > 0.5 - m

            // 1 point is NaN
            case  1: return (  u + v < 0.5 - m ) ? null : [ ( h1 + h2 ) / 2, h1, h2, h3 ]; // n v v v :   u +   v < 0.5 - m
            case  2: return (  u - v > 0.5 + m ) ? null : [ h0, ( h0 + h3 ) / 2, h2, h3 ]; // v n v v : 1-u +   v < 0.5 - m
            case  4: return ( -u + v > 0.5 + m ) ? null : [ h0, h1, ( h0 + h3 ) / 2, h3 ]; // v v n v :   u + 1-v < 0.5 - m
            case  8: return (  u + v > 1.5 + m ) ? null : [ h0, h1, h2, ( h1 + h2 ) / 2 ]; // v v v n : 1-u + 1-v < 0.5 - m

            // 2 points (diagonal) are NaN
            case  6: if ( u - v > 0.5 + m || -u + v > 0.5 + m ) return null; h2 = h1 = ( h0 + h3 ) / 2; break; // v n n v : 1-u + v < 0.5 + m ||   u + 1-v < 0.5 + margin
            case  9: if ( u + v < 0.5 - m ||  u + v > 1.5 + m ) return null; h0 = h3 = ( h1 + h2 ) / 2; break; // n v v n :   u + v < 0.5 - m || 1-u + 1-v < 0.5 - margin

            // 2 points (not diagonal) are NaN
            case  3: if ( v < 0.5 - m ) return null; h0 = h1 = ( h2 + h3 ) / 2; break; // n n v v
            case 12: if ( v > 0.5 + m ) return null; h2 = h3 = ( h0 + h1 ) / 2; break; // v v n n
            case  5: if ( u < 0.5 - m ) return null; h0 = h2 = ( h1 + h3 ) / 2; break; // n v n v
            case 10: if ( u > 0.5 + m ) return null; h1 = h3 = ( h0 + h2 ) / 2; break; // v n v n
        }

        return [ h0, h1, h2, h3 ];
    }


    static fillNaNOrthogonal( heights: [ number, number, number, number ], u: number, v: number, m: number = 0 ):  [ number, number, number, number ] | null
    {
        const nan_state = (
            (isNaN( heights[0] ) ? 1 : 0) |
            (isNaN( heights[1] ) ? 2 : 0) |
            (isNaN( heights[2] ) ? 4 : 0) |
            (isNaN( heights[3] ) ? 8 : 0)
        );

        if ( nan_state === 15 ) return null;
        if ( nan_state ===  0 ) return heights;

        // h0:1 ------ h1:2 -->
        //   |           |    u
        //   |           |
        //   |           |
        // h2:4 ------ h3:8
        //   |
        //   v v
        let [ h0, h1, h2, h3 ] = heights;

        switch ( nan_state ) {
            // 3 points are NaN                                                         // 0 1 2 3
            case 14: return ( u > 0.5 + m || v > 0.5 + m ) ? null : [ h0, h0, h0, h0 ]; // v n n n
            case 13: return ( u < 0.5 - m || v > 0.5 + m ) ? null : [ h1, h1, h1, h1 ]; // n v n n
            case 11: return ( u > 0.5 + m || v < 0.5 - m ) ? null : [ h2, h2, h2, h2 ]; // n n v n
            case  7: return ( u < 0.5 - m || v < 0.5 - m ) ? null : [ h3, h3, h3, h3 ]; // n n n v

            // 1 point is NaN
            case  1: return ( u < 0.5 - m && v < 0.5 - m ) ? null : [ ( h1 + h2 ) / 2, h1, h2, h3 ]; // n v v v
            case  2: return ( u > 0.5 + m && v < 0.5 - m ) ? null : [ h0, ( h0 + h3 ) / 2, h2, h3 ]; // v n v v
            case  4: return ( u < 0.5 - m && v > 0.5 + m ) ? null : [ h0, h1, ( h0 + h3 ) / 2, h3 ]; // v v n v
            case  8: return ( u > 0.5 + m && v > 0.5 + m ) ? null : [ h0, h1, h2, ( h1 + h2 ) / 2 ]; // v v v n

            // 2 points (diagonal) are NaN
            case  6: if ( ( u > 0.5 + m && v < 0.5 - m ) || ( u < 0.5 - m && v > 0.5 + m ) ) return null; h1 = h2 = ( h0 + h3 ) / 2; break; // v n n v
            case  9: if ( ( u < 0.5 - m && v < 0.5 - m ) || ( u > 0.5 + m && v > 0.5 + m ) ) return null; h0 = h3 = ( h2 + h1 ) / 2; break; // n v v n

            // 2 points (not diagonal) are NaN
            case  3: if ( v < 0.5 - m ) return null; h0 = h1 = ( h2 + h3 ) / 2; break; // n n v v
            case 12: if ( v > 0.5 + m ) return null; h2 = h3 = ( h0 + h1 ) / 2; break; // v v n n
            case  5: if ( u < 0.5 - m ) return null; h0 = h2 = ( h1 + h3 ) / 2; break; // n v n v
            case 10: if ( u > 0.5 + m ) return null; h1 = h3 = ( h0 + h2 ) / 2; break; // v n v n
        }

        return [ h0, h1, h2, h3 ];
    }
}


export default DemUtil;
