import SphericalSubdivider from "../dist/es/SphericalSubdivider";

const R = 6378137.0;
const D = Math.PI / 180;

const toXyz = ( pts, i, r = R ) => {
    const lon = pts[3 * i] * D, lat = pts[3 * i + 1] * D, h = pts[3 * i + 2];
    const k = r + h;
    return [ k * Math.cos( lat ) * Math.cos( lon ), k * Math.cos( lat ) * Math.sin( lon ), k * Math.sin( lat ) ];
};
const sub = ( a, b ) => [ a[0] - b[0], a[1] - b[1], a[2] - b[2] ];
const cross = ( a, b ) => [ a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0] ];
const dot = ( a, b ) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = a => Math.sqrt( dot( a, a ) );

/** 東京湾の水面と同じ大きさ (辺 13 km 級) の三角形 2 枚。反時計回り、高さ 0 m。 */
const BAY = {
    points: [ 139.72, 35.52, 0,   139.87, 35.52, 0,   139.87, 35.66, 0,   139.72, 35.66, 0 ],
    triangles: [ 0, 1, 2,   0, 2, 3 ],
};

const MAX_EDGE = Math.sqrt( 8 * R * 0.05 );    // 沈み込み 5 cm に対応する辺


describe( "SphericalSubdivider", () => {

    const r = new SphericalSubdivider( MAX_EDGE ).subdivide( BAY.points, BAY.triangles );
    const n = r.points.length / 3;

    test( "every edge is at most the limit", () => {
        let worst = 0;
        for ( let t = 0; t < r.triangles.length; t += 3 ) {
            for ( let e = 0; e < 3; ++e ) {
                const a = toXyz( r.points, r.triangles[t + e] );
                const b = toXyz( r.points, r.triangles[t + ( e + 1 ) % 3] );
                worst = Math.max( worst, len( sub( a, b ) ) );
            }
        }
        expect( worst ).toBeLessThanOrEqual( MAX_EDGE );
        expect( r.triangles.length / 3 ).toBeGreaterThan( 2 );
    } );


    test( "no triangle sags more than 5 cm below the set height", () => {
        let worst = 0;
        for ( let t = 0; t < r.triangles.length; t += 3 ) {
            const [ a, b, c ] = [ 0, 1, 2 ].map( k => toXyz( r.points, r.triangles[t + k] ) );
            const g = [ ( a[0] + b[0] + c[0] ) / 3, ( a[1] + b[1] + c[1] ) / 3, ( a[2] + b[2] + c[2] ) / 3 ];
            worst = Math.max( worst, R - len( g ) );
        }
        expect( worst ).toBeLessThan( 0.05 );
    } );


    test( "keeps the original vertices first and in order", () => {
        expect( Array.from( r.points.slice( 0, BAY.points.length ) ) ).toEqual( BAY.points );
    } );


    // 辺ごとに分け方が 1 つに決まっていれば、内側の辺はちょうど 2 枚で共有され、1 枚にしか
    // 使われない辺は元の外周の上に乗る。T 字の継ぎ目があると、内側に 1 枚だけの辺が残る。
    test( "leaves no crack between neighbouring triangles", () => {
        const uses = new Map();
        for ( let t = 0; t < r.triangles.length; t += 3 ) {
            for ( let e = 0; e < 3; ++e ) {
                const a = r.triangles[t + e], b = r.triangles[t + ( e + 1 ) % 3];
                const key = Math.min( a, b ) + ":" + Math.max( a, b );
                uses.set( key, ( uses.get( key ) ?? 0 ) + 1 );
            }
        }
        const on_outline = ( i ) => {
            const lon = r.points[3 * i], lat = r.points[3 * i + 1];
            const eps = 1e-9;
            return Math.abs( lon - 139.72 ) < eps || Math.abs( lon - 139.87 ) < eps
                || Math.abs( lat - 35.52 ) < 1e-3 || Math.abs( lat - 35.66 ) < 1e-3;
        };
        for ( const [ key, count ] of uses ) {
            expect( count === 1 || count === 2 ).toBe( true );
            if ( count === 1 ) {
                const [ a, b ] = key.split( ":" ).map( Number );
                expect( [ key, on_outline( a ) && on_outline( b ) ] ).toEqual( [ key, true ] );
            }
        }
        expect( n ).toBeGreaterThan( 4 );
    } );


    // 1 回に切る辺の数 (1〜3) で分け方が違うので、それぞれを必ず通る三角形で見る。
    // 頂点を回した並びも渡し、どの辺が長くても向きが保たれることを確かめる。
    test.each( [
        [ "one long edge",    [ 139.0, 35.0, 0,   139.03, 35.0, 0,    139.015, 35.001, 0 ] ],
        [ "two long edges",   [ 139.0, 35.0, 0,   139.03, 35.0, 0,    139.0,   35.001, 0 ] ],
        [ "three long edges", [ 139.0, 35.0, 0,   139.03, 35.0, 0,    139.015, 35.025, 0 ] ],
    ] )( "keeps the facing of every triangle (%s)", ( _label, pts ) => {
        for ( const tri of [ [ 0, 1, 2 ], [ 1, 2, 0 ], [ 2, 0, 1 ] ] ) {
            const s = new SphericalSubdivider( MAX_EDGE ).subdivide( pts, tri );
            expect( s.triangles.length / 3 ).toBeGreaterThan( 1 );
            for ( let t = 0; t < s.triangles.length; t += 3 ) {
                const [ a, b, c ] = [ 0, 1, 2 ].map( k => toXyz( s.points, s.triangles[t + k] ) );
                // 外向き (反時計回り) なら法線は地心から外を向く。
                expect( dot( cross( sub( b, a ), sub( c, a ) ), a ) ).toBeGreaterThan( 0 );
            }
        }
    } );


    test( "returns the input unchanged when no edge is too long", () => {
        const small = { points: [ 139.0, 35.0, 3,   139.001, 35.0, 3,   139.0, 35.001, 3 ], triangles: [ 0, 1, 2 ] };
        const s = new SphericalSubdivider( MAX_EDGE ).subdivide( small.points, small.triangles );
        expect( Array.from( s.points ) ).toEqual( small.points );
        expect( Array.from( s.triangles ) ).toEqual( small.triangles );
    } );


    test( "interpolates the height along a split edge", () => {
        const slope = { points: [ 139.0, 35.0, 0,   139.05, 35.0, 10,   139.0, 35.01, 0 ], triangles: [ 0, 1, 2 ] };
        const s = new SphericalSubdivider( MAX_EDGE ).subdivide( slope.points, slope.triangles );
        for ( let i = 3; i < s.points.length / 3; ++i ) {
            expect( s.points[3 * i + 2] ).toBeGreaterThanOrEqual( 0 );
            expect( s.points[3 * i + 2] ).toBeLessThanOrEqual( 10 );
        }
    } );

} );
