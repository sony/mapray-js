// 箱の範囲を 1 回の描画へつなげる条件。直後に続き、描画ごとの uniform が同じ区画だけをつなげる。
import PointCloudBoxRenderObject from "../dist/es/PointCloudBoxRenderObject";


/** 範囲 [ offset, length, size, ppp ] を順に流し、描いたまとまり [ first, count ] を返す */
function merge( regions, debug = false ) {
    const drawn = [];
    const range = { first: 0, count: 0, size: 0, ppp: 0 };
    const flush = () => { if ( range.count > 0 ) drawn.push( [ range.first, range.count ] ); };
    for ( const [ offset, length, size, ppp ] of regions ) {
        if ( !PointCloudBoxRenderObject.extendRange( range, offset, length, size, ppp, debug ) ) {
            flush();
            Object.assign( range, { first: offset, count: length, size, ppp } );
        }
    }
    flush();
    return drawn;
}


test( "adjacent regions with the same point size are drawn once", () => {
    expect( merge( [ [ 0, 10, 4, 0.5 ], [ 10, 5, 4, 0.7 ], [ 15, 3, 4, 0.5 ] ] ) ).toEqual( [ [ 0, 18 ] ] );
} );


test( "a different point size starts a new draw", () => {
    expect( merge( [ [ 0, 10, 4, 0.5 ], [ 10, 5, 6, 0.5 ], [ 15, 3, 6, 0.5 ] ] ) ).toEqual( [ [ 0, 10 ], [ 10, 8 ] ] );
} );


test( "regions that are not adjacent are not joined", () => {
    expect( merge( [ [ 0, 10, 4, 0.5 ], [ 12, 5, 4, 0.5 ] ] ) ).toEqual( [ [ 0, 10 ], [ 12, 5 ] ] );
} );


test( "with the debug view the points per pixel must also match", () => {
    // u_debug は点の細かさから出るので、大きさが同じでも細かさが違えば分ける
    const regions = [ [ 0, 10, 4, 0.5 ], [ 10, 5, 4, 0.7 ], [ 15, 3, 4, 0.7 ] ];
    expect( merge( regions, true ) ).toEqual( [ [ 0, 10 ], [ 10, 8 ] ] );
} );


test( "an empty range never absorbs a region", () => {
    const range = { first: 0, count: 0, size: 4, ppp: 0.5 };
    expect( PointCloudBoxRenderObject.extendRange( range, 0, 10, 4, 0.5, false ) ).toBe( false );
    expect( range.count ).toBe( 0 );
} );
