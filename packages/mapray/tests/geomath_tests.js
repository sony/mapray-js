import GeoMath from "../dist/es/GeoMath";
import { DIGITS_TRIG } from "./helpers/numeric";


// 列優先の 4×4。要素 i に i + 1 を入れ、取り出した位置が値から分かるようにする。
//   列 0: 1  2  3  4
//   列 1: 5  6  7  8
//   列 2: 9 10 11 12
//   列 3: 13 14 15 16
function numberedMatrix()
{
    return Float64Array.from( { length: 16 }, ( _, i ) => i + 1 );
}


test( "GeoMath.upperLeft3x3Of copies the first three rows of the first three columns in column-major order", () => {
    const dst = new Float32Array( 9 );
    GeoMath.upperLeft3x3Of( numberedMatrix(), dst );
    // 各列の 4 行目 (4, 8, 12) と列 3 (13〜16) は入らない
    expect( Array.from( dst ) ).toEqual( [ 1, 2, 3, 5, 6, 7, 9, 10, 11 ] );
} );


test( "GeoMath.upperLeft3x3Of returns the destination it writes to", () => {
    const dst = new Float32Array( 9 );
    expect( GeoMath.upperLeft3x3Of( numberedMatrix(), dst ) ).toBe( dst );
} );


test( "GeoMath.equals3 compares the components with Object.is", () => {
    expect( GeoMath.equals3( [ 1, 2, 3 ], new Float64Array( [ 1, 2, 3 ] ) ) ).toBe( true );
    expect( GeoMath.equals3( [ 1, 2, 3 ], [ 1, 2, 4 ] ) ).toBe( false );
    expect( GeoMath.equals3( [ NaN, 0, 0 ], [ NaN, 0, 0 ] ) ).toBe( true );
    expect( GeoMath.equals3( [ 0, 0, 0 ], [ 0, -0, 0 ] ) ).toBe( false );
} );


describe( "GeoMath.frustumPlanes", () => {

    const planes = () => Array.from( { length: 6 }, () => GeoMath.createVector4() );
    const side = ( plane, p ) => plane[0] * p[0] + plane[1] * p[1] + plane[2] * p[2] + plane[3];

    test( "takes the six planes of the clip volume in the order left, right, bottom, top, near, far", () => {
        const identity = GeoMath.setIdentity( GeoMath.createMatrix() );
        expect( GeoMath.frustumPlanes( identity, planes() ).map( p => Array.from( p ) ) ).toEqual( [
            [ 1, 0, 0, 1 ], [ -1, 0, 0, 1 ], [ 0, 1, 0, 1 ], [ 0, -1, 0, 1 ], [ 0, 0, 1, 1 ], [ 0, 0, -1, 1 ],
        ] );
    } );

    test( "gives unit normals that are positive inside the frustum", () => {
        const view_to_clip = GeoMath.frustum_matrix( -1, 1, -1, 1, 1, 10, GeoMath.createMatrix() );
        const result = GeoMath.frustumPlanes( view_to_clip, planes() );
        for ( const plane of result ) {
            expect( Math.hypot( plane[0], plane[1], plane[2] ) ).toBeCloseTo( 1, DIGITS_TRIG );
            expect( side( plane, [ 0, 0, -5 ] ) ).toBeGreaterThan( 0 );
        }
        // 近い面の手前、遠い面の奥、左の面の外
        expect( side( result[4], [ 0, 0, -0.5 ] ) ).toBeLessThan( 0 );
        expect( side( result[5], [ 0, 0, -11 ] ) ).toBeLessThan( 0 );
        expect( side( result[0], [ -6, 0, -5 ] ) ).toBeLessThan( 0 );
        // 近い面は z = −1 を通る
        expect( side( result[4], [ 0, 0, -1 ] ) ).toBeCloseTo( 0, DIGITS_TRIG );
    } );

} );


describe( "GeoMath.nearlyEqualMatrices", () => {

    const translated = ( x, scale ) => {
        const m = GeoMath.setIdentity( GeoMath.createMatrix() );
        m[0] = m[5] = m[10] = scale;
        m[12] = x;
        return m;
    };

    test( "allows a difference relative to each component", () => {
        expect( GeoMath.nearlyEqualMatrices( translated( 1e6, 1 ), translated( 1e6 + 1e-4, 1 ), 1e-9 ) ).toBe( true );
        expect( GeoMath.nearlyEqualMatrices( translated( 0, 1 ), translated( 0, 1 + 1e-10 ), 1e-9 ) ).toBe( true );
    } );

    test( "tells scales apart even with a large translation", () => {
        expect( GeoMath.nearlyEqualMatrices( translated( 1e6, 0.001 ), translated( 1e6, 0.0015 ), 1e-9 ) ).toBe( false );
    } );

    test( "treats NaN as different", () => {
        expect( GeoMath.nearlyEqualMatrices( translated( NaN, 1 ), translated( NaN, 1 ), 1e-9 ) ).toBe( false );
    } );

} );


describe( "GeoMath.normalizeLatitude", () => {

    test( "keeps a latitude within 90°", () => {
        expect( Array.from( GeoMath.normalizeLatitude( 10, 45, GeoMath.createVector2() ) ) ).toEqual( [10, 45] );
    } );

    test( "puts a latitude beyond 90° over the pole", () => {
        expect( Array.from( GeoMath.normalizeLatitude( 10, 95, GeoMath.createVector2() ) ) ).toEqual( [-170, 85] );
    } );

    test( "returns the destination it writes to", () => {
        const dst = GeoMath.createVector2();
        expect( GeoMath.normalizeLatitude( 10, 95, dst ) ).toBe( dst );
    } );

} );
