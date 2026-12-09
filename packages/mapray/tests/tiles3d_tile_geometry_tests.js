// ITRF と GOCS の変換と、region から ITRF box を作る計算 (TileGeometry)

import GeoMath, { GeoPoint } from "../dist/es/GeoMath";
import { getItrf, itrfToGocs, regionToItrfBox } from "../dist/es/3dtiles/TileGeometry";


/** WGS84 楕円体の赤道半径 / 極半径 (NIMA TR8350.2 の公表値。実装の定数から計算しない) */
const WGS84_A = 6378137;
const WGS84_B = 6356752.314245179;


/** ITRF 空間で判定する (GOCS だと Tiles3DNode.Box の軸ごとの近似誤差を拾う): region (度) の 8 隅すべてが ITRF box 12 要素の内側にあるか */
function regionCornersInsideItrfBox( box, west, south, east, north, min_height, max_height )
{
    const center = [box[0], box[1], box[2]];
    const half_vec = [
        [box[3], box[4], box[5]],
        [box[6], box[7], box[8]],
        [box[9], box[10], box[11]],
    ];

    for ( const longitude of [west, east] ) {
        for ( const latitude of [south, north] ) {
            for ( const height of [min_height, max_height] ) {
                const corner = getItrf( new GeoPoint( longitude, latitude, height ) );
                const delta = GeoMath.sub3( corner, center, GeoMath.createVector3() );

                for ( const half of half_vec ) {
                    const length = GeoMath.length3( half );
                    const axis = GeoMath.scale3( 1 / length, half, GeoMath.createVector3() );
                    // 1mm の余裕。境界上の点が丸めで外に落ちるのを避ける
                    if ( Math.abs( GeoMath.dot3( delta, axis ) ) > length + 0.001 ) {
                        return false;
                    }
                }
            }
        }
    }

    return true;
}


/** region (度) を経度・緯度とも `steps` 等分した格子点 (上下 2 面) が ITRF box の内側にあるか。隅だけだと、経度幅が広いとき辺の途中 (子午線の膨らみ・赤道) が box から出るのを見逃す */
function regionGridInsideItrfBox( box, west, south, east, north, min_height, max_height, steps )
{
    for ( let i = 0; i <= steps; ++i ) {
        for ( let j = 0; j <= steps; ++j ) {
            const longitude = west + ( east - west ) * i / steps;
            const latitude = south + ( north - south ) * j / steps;
            if ( !regionCornersInsideItrfBox( box, longitude, latitude, longitude, latitude, min_height, max_height ) ) {
                return false;
            }
        }
    }

    return true;
}


/** 辺中点だけから box を作る線形近似 (region 変換の比較対象) */
function midpointRegionBox( west, south, east, north, min_height, max_height )
{
    const center_height = ( min_height + max_height ) * 0.5;
    const center = getItrf( new GeoPoint( ( west + east ) * 0.5, ( south + north ) * 0.5, center_height ) );
    const x_pos = getItrf( new GeoPoint( west, ( south + north ) * 0.5, center_height ) );
    const y_pos = getItrf( new GeoPoint( ( west + east ) * 0.5, north, center_height ) );
    const z_pos = getItrf( new GeoPoint( ( west + east ) * 0.5, ( south + north ) * 0.5, max_height ) );

    const x_vec = GeoMath.sub3( x_pos, center, GeoMath.createVector3() );
    const y_vec = GeoMath.sub3( y_pos, center, GeoMath.createVector3() );
    const z_vec = GeoMath.sub3( z_pos, center, GeoMath.createVector3() );

    return [
        center[0], center[1], center[2],
        x_vec[0],  x_vec[1],  x_vec[2],
        y_vec[0],  y_vec[1],  y_vec[2],
        z_vec[0],  z_vec[1],  z_vec[2],
    ];
}


test( "getItrf returns WGS84 ellipsoid coordinates", () => {
    const on_equator = getItrf( new GeoPoint( 0, 0, 0 ) );
    expect( on_equator[0] ).toBeCloseTo( WGS84_A, 3 );
    expect( on_equator[1] ).toBeCloseTo( 0, 3 );
    expect( on_equator[2] ).toBeCloseTo( 0, 3 );

    const on_pole = getItrf( new GeoPoint( 0, 90, 0 ) );
    expect( on_pole[2] ).toBeCloseTo( WGS84_B, 3 );

    const with_height = getItrf( new GeoPoint( 0, 0, 100 ) );
    expect( with_height[0] ).toBeCloseTo( WGS84_A + 100, 3 );
} );


test( "getItrf and itrfToGocs use the same ellipsoid, so the round trip is exact to well under a millimetre", () => {
    // 順変換と逆変換の楕円体が食い違うと (例: 極半径だけ GRS80) 高緯度で 0.1 mm ずれる。
    for ( const lat of [ 0, 35.68, 60, 89.9 ] ) {
        for ( const alt of [ 0, 1000 ] ) {
            const gocs = itrfToGocs( getItrf( new GeoPoint( 139.75, lat, alt ) ) );
            const expected = GeoPoint.toGocsArray( [139.75, lat, alt], 1, GeoMath.createVector3() );
            const err = Math.hypot( gocs[0] - expected[0], gocs[1] - expected[1], gocs[2] - expected[2] );
            expect( { lat, alt, err_below_10um: err < 1e-5 } ).toEqual( { lat, alt, err_below_10um: true } );
        }
    }
} );


test( "itrfToGocs converts an ellipsoid position to mapray GOCS", () => {
    // 楕円体 (ITRF) 上の点を mapray の GOCS (真球 + 標高) に変換すると
    // GeoPoint.toGocsArray と同じ座標になる
    const cases = [ [139.75, 35.68, 100], [0, 0, 0], [-70, -45, 1000] ];
    for ( const [lon, lat, alt] of cases ) {
        const itrf = getItrf( new GeoPoint( lon, lat, alt ) );
        const gocs = itrfToGocs( itrf );
        const expected = GeoPoint.toGocsArray( [lon, lat, alt], 1, GeoMath.createVector3() );
        for ( let i = 0; i < 3; ++i ) {
            expect( gocs[i] ).toBeCloseTo( expected[i], 2 );
        }
    }
} );


// regionToItrfBox の OBB は region の全隅を含む。
test( "regionToItrfBox contains every corner of the region", () => {
    const to_radian = GeoMath.DEGREE;

    const cases = [
        // [west, south, east, north, min_h, max_h] (度)
        [139.7, 35.6, 139.8, 35.7, 0, 100],       // 小さな region
        [100, 10, 160, 50, 0, 5000],              // 経度 60 度 x 緯度 40 度
        [-180, -90, 180, 90, 0, 1000],            // 全球
    ];

    for ( const [west, south, east, north, min_h, max_h] of cases ) {
        const box = regionToItrfBox( [
            west * to_radian, south * to_radian, east * to_radian, north * to_radian, min_h, max_h
        ] );
        expect( regionCornersInsideItrfBox( box, west, south, east, north, min_h, max_h ) ).toBe( true );
    }
} );


// 辺中点だけの線形近似では広域 region の角が box から出る
test( "a box built from edge midpoints only does not contain the corners of a wide region", () => {
    expect( regionCornersInsideItrfBox(
        midpointRegionBox( 100, 10, 160, 50, 0, 5000 ), 100, 10, 160, 50, 0, 5000
    ) ).toBe( false );
} );


// box は region の全点を含む。隅だけでなく辺の途中 (赤道・子午線の膨らみ) も入る。
test( "regionToItrfBox contains every point of wide regions, not only the sampled ones", () => {
    const to_radian = GeoMath.DEGREE;

    const cases = [
        // [west, south, east, north, min_h, max_h] (度)。east > 180 は antimeridian 跨ぎ
        [139.7, 35.6, 139.8, 35.7, 0, 300],       // PLATEAU の市区町村規模
        [10, 75, 20, 85, 0, 1000],                // 高緯度
        [0, -10, 10, 30, 0, 1000],                // 赤道を中央から外して跨ぐ
        [-60, -50, -20, -5, -100, 9000],          // 南半球
        [100, 0, 190, 60, 0, 1000],               // 経度 90 度・antimeridian 跨ぎ
        [0, -30, 179, 30, 0, 1000],               // 経度 179 度
        [170, -5, 190, 5, 0, 100],                // antimeridian 近く
        [-180, 60, 180, 90, 0, 1000],             // 北極冠
        [-180, -90, 180, 90, 0, 1000],            // 全球
    ];

    for ( const [west, south, east, north, min_h, max_h] of cases ) {
        const wrapped_east = east > 180 ? east - 360 : east;
        const box = regionToItrfBox( [
            west * to_radian, south * to_radian, wrapped_east * to_radian, north * to_radian, min_h, max_h
        ] );
        expect( { west, south, east, north, inside: regionGridInsideItrfBox( box, west, south, east, north, min_h, max_h, 64 ) } )
            .toEqual( { west, south, east, north, inside: true } );
    }
} );


// west > east は antimeridian 跨ぎ。畳まないと (west+east)/2 が
// 地球の反対側に落ちて box ごと別の半球へ飛ぶ。
test( "regionToItrfBox folds an antimeridian crossing instead of jumping hemispheres", () => {
    const to_radian = GeoMath.DEGREE;
    // 経度 170 -> -170 (東回りで 20 度)
    const box = regionToItrfBox( [
        170 * to_radian, -5 * to_radian, -170 * to_radian, 5 * to_radian, 0, 100
    ] );

    // 畳めば中心は経度 180 度側 (太平洋)、畳まないと 0 度側 (アフリカ沖)。曲率で中心は地表から数十 km 下がるので、絶対距離ではなくどちら側かで判定する。
    const center = [box[0], box[1], box[2]];
    const to_folded = GeoMath.length3( GeoMath.sub3(
        center, getItrf( new GeoPoint( 180, 0, 50 ) ), GeoMath.createVector3()
    ) );
    const to_unfolded = GeoMath.length3( GeoMath.sub3(
        center, getItrf( new GeoPoint( 0, 0, 50 ) ), GeoMath.createVector3()
    ) );
    expect( to_folded ).toBeLessThan( to_unfolded / 100 );

    expect( regionCornersInsideItrfBox( box, 170, -5, 190, 5, 0, 100 ) ).toBe( true );
} );
