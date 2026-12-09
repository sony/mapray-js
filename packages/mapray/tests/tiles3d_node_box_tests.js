// タイルの bounding box の可視判定と距離 (Tiles3DNode.Box)

import { TileBox } from "../dist/es/3dtiles/TileGeometry";
import Tiles3DNode from "../dist/es/3dtiles/Tiles3DNode";
import GeoMath from "../dist/es/GeoMath";
import { DIGITS_FLAT_TILE_BOX_LENGTH, DIGITS_GOCS_DISTANCE_DIFFERENCE, DIGITS_TILE_BOX_POSITION } from "./helpers/numeric";


test( "Box.isVisible culls against frustum planes", () => {
    const box = new Tiles3DNode.Box( TileBox.fromArray( [ 0, 0, 0, 10, 0, 0, 0, 10, 0, 0, 0, 10 ] ) );

    // 平面 x >= -20 (box は内側)
    expect( box.isVisible( [ [1, 0, 0, 20] ] ) ).toBe( true );
    // 平面 x >= 100 (box は完全に外側)
    expect( box.isVisible( [ [1, 0, 0, -100] ] ) ).toBe( false );
    // box 半径ぶんの余裕を見て境界付近は可視
    expect( box.isVisible( [ [1, 0, 0, -5] ] ) ).toBe( true );
} );


test( "Box.getDistance returns 0 inside and the shortest distance outside", () => {
    const box = new Tiles3DNode.Box( TileBox.fromArray( [ 0, 0, 0, 10, 0, 0, 0, 10, 0, 0, 0, 10 ] ) );

    expect( box.getDistance( [0, 0, 0] ) ).toBeCloseTo( 0, DIGITS_GOCS_DISTANCE_DIFFERENCE );
    expect( box.getDistance( [5, 5, 5] ) ).toBeCloseTo( 0, DIGITS_GOCS_DISTANCE_DIFFERENCE );
    expect( box.getDistance( [30, 0, 0] ) ).toBeCloseTo( 20, DIGITS_GOCS_DISTANCE_DIFFERENCE );
    expect( box.getDistance( [0, -50, 0] ) ).toBeCloseTo( 40, DIGITS_GOCS_DISTANCE_DIFFERENCE );
} );


// 高さ 0 の box (平らなデータ) でも、法線方向に離れた点までの距離を返す
test( "Box.getDistance keeps the normal distance of a flat box", () => {
    // 長さ 0 の軸の端点を GOCS へ写すので、変換が退化する原点を避ける。GOCS の軸は ITRF からわずかに回るので精度は粗く見る
    const box = new Tiles3DNode.Box( TileBox.fromArray( [ -3978000, 3370000, 3662000, 10, 0, 0, 0, 10, 0, 0, 0, 0 ] ) );
    const at = ( offset ) => box.getCenter().map( ( value, i ) => value + offset[i] );

    expect( box.getDistance( at( [0, 0, 100] ) ) ).toBeCloseTo( 100, DIGITS_FLAT_TILE_BOX_LENGTH );
    expect( box.getDistance( at( [13, 0, 4] ) ) ).toBeCloseTo( 5, DIGITS_FLAT_TILE_BOX_LENGTH );
} );


// 頂点フックに渡す位置: 正規化した頂点から、箱の中心を原点・箱の 3 軸を軸にした m の座標へ
describe( "Box.getTileMatrix", () => {
    const tileCoordinates = ( box, offset ) => {
        const axes = box.getAxisMatrix( true, GeoMath.createMatrix() );
        const gocs = GeoMath.transformPosition_A( axes, offset, GeoMath.createVector3() );
        const normalized = GeoMath.transformPosition_A( GeoMath.inverse_A( box.getGOCSMatrix(), GeoMath.createMatrix() ), gocs, GeoMath.createVector3() );
        return GeoMath.transformPosition_A( box.getTileMatrix( GeoMath.createMatrix() ), normalized, GeoMath.createVector3() );
    };

    test( "measures metres along the box axes from the box centre, even when the axes are turned against GOCS", () => {
        const s = Math.SQRT1_2 * 10;
        const box = new Tiles3DNode.Box( TileBox.fromArray( [ -3978000, 3370000, 3662000, s, s, 0, -s, s, 0, 0, 0, 20 ] ) );
        const local = tileCoordinates( box, [ 3, 2, -4 ] );
        [ 3, 2, -4 ].forEach( ( value, i ) => expect( local[i] ).toBeCloseTo( value, DIGITS_TILE_BOX_POSITION ) );
    } );

    test( "takes the missing axis of a flat box from the other two", () => {
        const box = new Tiles3DNode.Box( TileBox.fromArray( [ -3978000, 3370000, 3662000, 10, 0, 0, 0, 10, 0, 0, 0, 0 ] ) );
        const m = box.getTileMatrix( GeoMath.createMatrix() );
        expect( Array.from( m ).every( Number.isFinite ) ).toBe( true );
        // 正規化した点を GOCS へ移し、中心からの差を箱の 2 軸とその外積へ射影したものが、箱の空間の座標になる。
        // GOCS の軸は ITRF からわずかに回り、箱の 2 軸は厳密には直交しないので精度は粗く見る
        const normalized = [ 0.3, 0.8, 0.6 ];
        const gocs = GeoMath.transformPosition_A( box.getGOCSMatrix(), normalized, GeoMath.createVector3() );
        const offset = GeoMath.sub3( gocs, box.getCenter(), GeoMath.createVector3() );
        const half = box.getAxisMatrix( false, GeoMath.createMatrix() );
        const u0 = GeoMath.normalize3( [ half[0], half[1], half[2] ], GeoMath.createVector3() );
        const u1 = GeoMath.normalize3( [ half[4], half[5], half[6] ], GeoMath.createVector3() );
        const u2 = GeoMath.cross3( u0, u1, GeoMath.createVector3() );
        const local = GeoMath.transformPosition_A( m, normalized, GeoMath.createVector3() );
        [ u0, u1, u2 ].forEach( ( u, i ) => expect( local[i] ).toBeCloseTo( GeoMath.dot3( u, offset ), DIGITS_FLAT_TILE_BOX_LENGTH ) );
    } );
} );
