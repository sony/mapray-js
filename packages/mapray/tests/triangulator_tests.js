import Triangulator from "../dist/es/Triangulator";
import vertical_geojson from "./triangulator_tests/vertical.json";
import vertical2_geojson from "./triangulator_tests/vertical2.json";
import horizontal_geojson from "./triangulator_tests/horizontal.json";
import horizontal2_geojson from "./triangulator_tests/horizontal2.json";
import shared_diagonal_test_geojson from "./triangulator_tests/shared_diagonal_9_453_202.json";
import merge_left_shared_y_geojson from "./triangulator_tests/merge_left_shared_y.json";
import test_diagonal_v1_v2_5_28_12_geojson from "./triangulator_tests/test_diagonal_v1_v2_5_28_12.json";
import test_diagonal_v1next_v2_geojson from "./triangulator_tests/test_diagonal_v1next_v2.json";

const make_serial_indices = ( start, count ) => {
    let array = new Uint32Array( count );
    for ( let i = 0; i < count; ++i ) {
        array[i] = start + i;
    }
    return array;
}


/** 符号付き三角形面積の 2 倍 */
const cross2 = ( ax, ay, bx, by, cx, cy ) => (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);


/**
 * 領域 (境界の偶奇で決まる内側) の各点を、ちょうど 1 枚の三角形が覆うことを見る。
 * 枚数と面積の和だけでは、重なりと隙間が同じ面積なら見分けられない。
 */
const expect_covers = ( points, indices, rings ) => {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for ( let i = 0; i < points.length; i += 2 ) {
        x0 = Math.min( x0, points[i] ); x1 = Math.max( x1, points[i] );
        y0 = Math.min( y0, points[i+1] ); y1 = Math.max( y1, points[i+1] );
    }
    const inside = ( px, py ) => {
        let odd = false;
        for ( const ring of rings ) {
            for ( let k = 0, j = ring.length - 1; k < ring.length; j = k++ ) {
                const xa = points[2*ring[k]], ya = points[2*ring[k]+1];
                const xb = points[2*ring[j]], yb = points[2*ring[j]+1];
                if ( ( ya > py ) !== ( yb > py ) && px < ( xb - xa ) * ( py - ya ) / ( yb - ya ) + xa ) odd = !odd;
            }
        }
        return odd;
    };
    const covering = ( px, py ) => {
        let count = 0;
        for ( let i = 0; i < indices.length; i += 3 ) {
            const [ a, b, c ] = [ indices[i], indices[i+1], indices[i+2] ];
            const s = Math.sign( cross2( points[2*a], points[2*a+1], points[2*b], points[2*b+1], points[2*c], points[2*c+1] ) );
            if ( s * cross2( points[2*a], points[2*a+1], points[2*b], points[2*b+1], px, py ) > 0 &&
                 s * cross2( points[2*b], points[2*b+1], points[2*c], points[2*c+1], px, py ) > 0 &&
                 s * cross2( points[2*c], points[2*c+1], points[2*a], points[2*a+1], px, py ) > 0 ) ++count;
        }
        return count;
    };
    // 辺や頂点の上を避けるため、無理数比でずらした点を使う。
    const N = 40;
    for ( let n = 1; n <= N * N; ++n ) {
        const px = x0 + ( x1 - x0 ) * ( ( n * 0.7548776662 ) % 1 );
        const py = y0 + ( y1 - y0 ) * ( ( n * 0.5698402909 ) % 1 );
        expect( [ px, py, covering( px, py ) ] ).toEqual( [ px, py, inside( px, py ) ? 1 : 0 ] );
    }
};


/**
 * 単一境界の分割結果を検証する。
 *
 * run() の戻り値を捨てると、空の索引配列を返すようになっても通ってしまう。
 * 面積の一致と三角形の枚数の両方を見る。
 */
const expect_valid_triangulation = ( points, indices ) => {
    const n = points.length / 2;

    expect(indices).not.toBeNull();
    expect(indices.length).toBe( 3 * (n - 2) );

    let poly_area = 0;
    for ( let i = 1; i < n - 1; ++i ) {
        poly_area += cross2( points[0], points[1],
                             points[2*i], points[2*i+1],
                             points[2*i+2], points[2*i+3] );
    }

    let tri_area = 0;
    for ( let i = 0; i < indices.length; i += 3 ) {
        const i0 = indices[i], i1 = indices[i+1], i2 = indices[i+2];
        for ( const idx of [ i0, i1, i2 ] ) {
            expect(idx).toBeGreaterThanOrEqual( 0 );
            expect(idx).toBeLessThan( n );
        }
        const a = cross2( points[2*i0], points[2*i0+1],
                          points[2*i1], points[2*i1+1],
                          points[2*i2], points[2*i2+1] );
        expect(Math.abs( a )).toBeGreaterThan( 0 );
        tri_area += a;
    }

    expect(tri_area).toBeCloseTo( poly_area, 9 );
    expect_covers( points, indices, [ Array.from( { length: n }, ( _, i ) => i ) ] );
};


test('empty', () => {
    let points = [];
    let tr = new Triangulator( points, 0, 2, points.length / 2 );
    expect(tr.run().length).toBe( 0 );
});


test('triangle', () => {
    let points = [
        0, 0,
        1, 0,
        0, 1
    ];
    let tr = new Triangulator( points, 0, 2, points.length / 2 );
    tr.addBoundary( make_serial_indices( 0, points.length / 2 ) );
    expect_valid_triangulation( points, tr.run() );

});


test('triangle_error', () => {
    expect.assertions(1);
    let points = [
        // 穴のみ
        0, 0,
        0, 1,
        1, 0
    ];
    let tr = new Triangulator( points, 0, 2, points.length / 2 );
    tr.addBoundary( make_serial_indices( 0, points.length / 2 ) );

    try {
        tr.run();
    }
    catch ( e ) {
        expect(e.message).toMatch('Probably a degenerate polygon');
    }
});

test('square', () => {
    let points = [
        0, 0,
        1, 0,
        1, 1,
        0, 1
    ];
    let tr = new Triangulator( points, 0, 2, points.length / 2 );
    tr.addBoundary( make_serial_indices( 0, points.length / 2 ) );
    expect_valid_triangulation( points, tr.run() );

});


test('pentagon_1', () => {
    let points = [
        0, 0,
        -1, 1,
        -1, -1,
        1, -1,
        1, 1
    ];
    let tr = new Triangulator( points, 0, 2, points.length / 2 );
    tr.addBoundary( make_serial_indices( 0, points.length / 2 ) );
    expect_valid_triangulation( points, tr.run() );

});


test('polygon_N', () => {
    let points = [
        0.241667, 0.741667,
        0.319444, 0.133333,
        0.552778, 0.572222,
        0.838889, 0.186111,
        0.605556, 0.888889,
        0.4, 0.466667
    ];
    let tr = new Triangulator( points, 0, 2, points.length / 2 );
    tr.addBoundary( make_serial_indices( 0, points.length / 2 ) );
    expect_valid_triangulation( points, tr.run() );

});

test('polygon_8', () => {
    let points = [
        0, 4,
        -3, 0,
        -2, 1,
        -1, 0,
        0, 2,  // この頂点から 3 対角線
        1, 0,
        2, 1,
        3, 0
    ];
    let tr = new Triangulator( points, 0, 2, points.length / 2 );
    tr.addBoundary( make_serial_indices( 0, points.length / 2 ) );
    expect_valid_triangulation( points, tr.run() );

});

test('polygon_swirl', () => {
    let points = [
        0.31944444444444453, 0.8055555555555558,
        0.21111111111111117, 0.7055555555555557,
        0.17222222222222225, 0.536111111111111,
        0.22500000000000006,  0.3583333333333334,
        0.3222222222222223, 0.20833333333333348,
        0.4583333333333335, 0.13888888888888884,
        0.6166666666666668, 0.11944444444444446,
        0.8000000000000002, 0.1499999999999999,
        0.8916666666666668, 0.20000000000000018,
        0.9694444444444446, 0.2694444444444444,
        0.9833333333333336,  0.38611111111111107,
        0.9916666666666669, 0.5805555555555557,
        0.963888888888889, 0.7694444444444444,
        0.8250000000000002, 0.8722222222222222,
        0.6000000000000001, 0.9055555555555557,
        0.44444444444444453, 0.8805555555555558,
        0.4944444444444446, 0.8222222222222224,
        0.5750000000000002,  0.8333333333333335,
        0.6472222222222224, 0.8416666666666668,
        0.7361111111111113, 0.8222222222222224,
        0.8333333333333335, 0.7861111111111114,
        0.8861111111111113, 0.7333333333333334,
        0.916666666666667, 0.6055555555555556,
        0.9055555555555557, 0.5138888888888888,
        0.8972222222222224,  0.4083333333333332,
        0.8916666666666668, 0.3305555555555557,
        0.8888888888888891, 0.2944444444444443,
        0.8472222222222223, 0.25555555555555554,
        0.7805555555555558, 0.22222222222222232,
        0.7166666666666668, 0.21388888888888902,
        0.6666666666666669, 0.2055555555555557,
        0.5722222222222224,  0.22222222222222232,
        0.4833333333333334, 0.23888888888888893,
        0.44166666666666676, 0.26111111111111107,
        0.33333333333333337, 0.36111111111111116,
        0.2861111111111112, 0.49444444444444446,
        0.2694444444444445, 0.6277777777777778,
        0.3416666666666668, 0.6888888888888891,
        0.44166666666666676,  0.6916666666666669,
        0.5472222222222224, 0.7055555555555557,
        0.6833333333333335, 0.7111111111111112,
        0.8111111111111113, 0.6138888888888889,
        0.8083333333333335, 0.5416666666666665,
        0.8000000000000002, 0.4416666666666669,
        0.738888888888889, 0.3916666666666666,
        0.6555555555555557,  0.3833333333333333,
        0.5833333333333335, 0.39722222222222214,
        0.5083333333333334, 0.45277777777777795,
        0.4722222222222223, 0.5194444444444444,
        0.40833333333333344, 0.5555555555555558,
        0.3944444444444446, 0.5027777777777778,
        0.45000000000000007, 0.36388888888888893,
        0.7888888888888891,  0.2694444444444444,
        0.8611111111111114, 0.4083333333333332,
        0.8638888888888892, 0.552777777777778,
        0.8527777777777779, 0.6861111111111113,
        0.6805555555555557, 0.7972222222222225,
        0.48611111111111127, 0.7666666666666666
    ];
    let tr = new Triangulator( points, 0, 2, points.length / 2 );
    tr.addBoundary( make_serial_indices( 0, points.length / 2 ) );
    expect_valid_triangulation( points, tr.run() );

});

test('triangle_hole', () => {
    let points = [
        // 外側
        0, 1,
        -1, 0,
        1, 0,
        // 内側
        0, 0.7,
        0.5, 0.3,
        -0.5, 0.3
    ];
    let tr = new Triangulator( points, 0, 2, points.length / 2 );
    tr.addBoundary( make_serial_indices( 0, 3 ) );
    tr.addBoundary( make_serial_indices( 3, 3 ) );
    const indices = tr.run();
    // 穴が 1 つある n 頂点の多角形は n + 2 - 2 枚。
    expect(indices.length).toBe( 3 * 6 );
    expect_covers( points, indices, [ [ 0, 1, 2 ], [ 3, 4, 5 ] ] );
});


/**
 * Triangulator を起動して、分割前と分割後の面積の差がないことを確認する。
 */
class TriangulatorChecker {

    constructor()
    {
        this._points_array = []  // number[][] : 境界頂点配列の配列
    }

    /**
     * 境界頂点配列の追加 + x, y 座標のシリアライズ
     */
    add_points( points /* number[][2] : GeoJson 頂点配列 */ )
    {
        let temp_points = [];
        for ( const point of points ) {
            temp_points.push( point[0] );
            temp_points.push( point[1] );
        }
        this._points_array.push( temp_points );
    }

    /**
     * 三角板面積の計算
     */
    calc_triangle_area( p0x, p0y, p1x, p1y, p2x, p2y )
    {
        const p01x = p1x - p0x;
        const p01y = p1y - p0y;
        const p02x = p2x - p0x;
        const p02y = p2y - p0y;

        return p01x * p02y - p01y * p02x;
    }

    /**
     * 多角形面積の計算
     */
    calc_polygon_area( points_serial_array, index_array )
    {
        let area = 0;
        const idx0 = 2 * index_array[0];
        const p0x = points_serial_array[idx0];
        const p0y = points_serial_array[idx0+1];
        
        for ( let i = 1; i < index_array.length-1; ++i ) {
            const idx1 = 2 * index_array[i];
            const idx2 = 2 * index_array[i+1];
            const p1x = points_serial_array[idx1];
            const p1y = points_serial_array[idx1+1];
            const p2x = points_serial_array[idx2];
            const p2y = points_serial_array[idx2+1];
            area += this.calc_triangle_area( p0x, p0y, p1x, p1y, p2x, p2y );
        }
        return area;
    }

    /**
     * 三角形分割後の三角板総面積の計算
     */
    calc_triangles_area( points_serial_array, index_array )
    {
        let area = 0;
        for ( let i = 0; i < index_array.length; i += 3 ) {
            const idx0 = 2 * index_array[i];
            const idx1 = 2 * index_array[i+1];
            const idx2 = 2 * index_array[i+2];
            const p0x = points_serial_array[idx0];
            const p0y = points_serial_array[idx0+1];
            const p1x = points_serial_array[idx1];
            const p1y = points_serial_array[idx1+1];
            const p2x = points_serial_array[idx2];
            const p2y = points_serial_array[idx2+1];
            area += this.calc_triangle_area( p0x, p0y, p1x, p1y, p2x, p2y );
        }
        return area;
    }

    /**
     * 三角形分割の実行 + 実行後の面積変化のテスト
     */
    test_triangulate()
    {
        let points_serial_array = [];
        for ( let points of this._points_array ) {
            Array.prototype.push.apply( points_serial_array, points );
        }

        const triangulator = new Triangulator( points_serial_array, 0, 2, points_serial_array.length );
        let index_offset = 0;
        let polygon_area = 0;
        for ( let points of this._points_array ) {
            let index_array = [];
            const point_count = points.length / 2;
            for ( let i = 0; i < point_count; ++i ) {
                index_array.push( i + index_offset );
            }
            triangulator.addBoundary( index_array );
            polygon_area += this.calc_polygon_area( points_serial_array, index_array );
            index_offset += point_count;
        }

        const tri_index_array = triangulator.run();
        const tri_area = this.calc_triangles_area( points_serial_array, tri_index_array );
        const diff_area = Math.abs( polygon_area - tri_area );

        // テスト結果の確認
        expect( polygon_area / 1000000 > diff_area ).toBeTruthy()
    }

    clean()
    {
        this._points_array = []  // number[][]
    }

};


/**
 * geo json の読み込み
 */
function read_geo_json( data /* geojson */, tri_checker /* TriangulatorChecker */ )
{
    const features = data["features"];
    const geometry = features[0]["geometry"];
    const points = geometry["coordinates"];

    for ( let i = 0; i < points.length; ++i ) {
        const point = points[i];
        tri_checker.add_points( point );
    }
}


/**
 * 外側境界と内側境界の共有頂点のテスト
 * 外側境界内や内側境界内での共有頂点は許していないです。
 */
test('shared_vertex_test', () => {
    const tri_checker = new TriangulatorChecker();

    // 縦に長い長方形の内部に１つ穴があり、上、左、右が共有頂点
    read_geo_json( vertical_geojson, tri_checker );
    tri_checker.test_triangulate();
    tri_checker.clean();

    // 縦に長い長方形の内部に２つ穴があり、上、下、左、右が共有頂点
    read_geo_json( vertical2_geojson, tri_checker );
    tri_checker.test_triangulate();
    tri_checker.clean();

    // 横に長い長方形の内部に１つ穴があり、上、下、左が共有頂点
    read_geo_json( horizontal_geojson, tri_checker );
    tri_checker.test_triangulate();
    tri_checker.clean();

    // 横に長い長方形の内部に２つ穴があり、上、下、左、右が共有頂点
    read_geo_json( horizontal2_geojson, tri_checker );
    tri_checker.test_triangulate();
    tri_checker.clean();

    // 共有頂点から二つの対角線が出ている場合
    read_geo_json( shared_diagonal_test_geojson, tri_checker );
    tri_checker.test_triangulate();
    tri_checker.clean();

    // 統合点 (merge vertex) の左に同じ y 座標で共有頂点が存在していて対角線が引かれる場合
    read_geo_json( merge_left_shared_y_geojson, tri_checker );
    tri_checker.test_triangulate();
    tri_checker.clean();

    // DiagonalManager::_testDiagonal() で v1 と v2 が同じになる場合
    read_geo_json( test_diagonal_v1_v2_5_28_12_geojson, tri_checker );
    tri_checker.test_triangulate();
    tri_checker.clean();

    // DiagonalManager::_testDiagonal() で v1.next と v2 が同じになる場合
    read_geo_json( test_diagonal_v1next_v2_geojson, tri_checker );
    tri_checker.test_triangulate();
    tri_checker.clean();

});
