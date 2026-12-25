import { subdivideLine, normalizeLatitudes, MAX_DIVISIONS_PER_SEGMENT, MAX_LIFTED_TURN_ANGLE } from "../dist/es/LineSubdivision";
import GeoMath from "../dist/es/GeoMath";
import { DIGITS_COMPUTED_DEGREES, DIGITS_UNIT_VECTOR, DIGITS_SUB_CENTIMETER } from "./helpers/numeric";


const Degree = GeoMath.DEGREE;

const TOKYO         = [139.77, 35.68];
const LONDON        = [-0.13, 51.51];
const SAN_FRANCISCO = [-122.42, 37.77];


function subdivide( points, arc_type, granularity, { attributes, lift } = {} )
{
    return subdivideLine( new Float64Array( points ), points.length / 3,
                          attributes && new Float64Array( attributes ),
                          arc_type, granularity * Degree, lift );
}


function pointsOf( line )
{
    const result = [];
    for ( let i = 0; i < line.num_points; ++i ) {
        result.push( [line.points[3 * i], line.points[3 * i + 1], line.points[3 * i + 2]] );
    }
    return result;
}


function unitVector( [lon, lat] )
{
    return [Math.cos( lat * Degree ) * Math.cos( lon * Degree ),
            Math.cos( lat * Degree ) * Math.sin( lon * Degree ),
            Math.sin( lat * Degree )];
}


function dot( a, b )
{
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}


function cross( a, b )
{
    return [a[1] * b[2] - a[2] * b[1],
            a[2] * b[0] - a[0] * b[2],
            a[0] * b[1] - a[1] * b[0]];
}


function angleBetween( a, b )
{
    const c = cross( a, b );
    return Math.atan2( Math.sqrt( dot( c, c ) ), dot( a, b ) );
}


function adjacentAngles( line )
{
    const vectors = pointsOf( line ).map( unitVector );
    return vectors.slice( 1 ).map( ( v, i ) => angleBetween( vectors[i], v ) );
}


function hasNaN( line )
{
    return Array.from( line.points ).some( Number.isNaN );
}


describe( "geodesic", () => {

    // 赤道の 40° を 3° 間隔で切ると ceil(40 / 3) = 14 等分
    test( "geodesic on the equator inserts points at equal longitude steps", () => {
        const line = subdivide( [100, 0, 10, 140, 0, 20], "geodesic", 3 );
        expect( pointsOf( line ).map( p => p[0] ) ).toEqual(
            Array.from( { length: 15 }, ( _, k ) => expect.closeTo( 100 + 40 * k / 14, DIGITS_COMPUTED_DEGREES ) ) );
    } );

    test( "geodesic on the equator keeps the latitude", () => {
        const line = subdivide( [100, 0, 10, 140, 0, 20], "geodesic", 3 );
        expect( pointsOf( line ).every( p => Math.abs( p[1] ) < 1e-12 ) ).toBe( true );
    } );

    // 経線は大円なので、経度は変わらず緯度が 40 / ceil(40 / 3) = 40 / 14 度ずつ進む
    test( "geodesic along a meridian keeps the longitude and steps the latitude evenly", () => {
        const line = subdivide( [139.77, 20, 30, 139.77, 60, 40], "geodesic", 3 );
        expect( pointsOf( line ).map( p => [p[0], p[1]] ) ).toEqual(
            Array.from( { length: 15 }, ( _, k ) => [
                expect.closeTo( 139.77, DIGITS_COMPUTED_DEGREES ), expect.closeTo( 20 + 40 * k / 14, DIGITS_COMPUTED_DEGREES ),
            ] ) );
    } );

    test( "geodesic points lie on the great circle through both end points", () => {
        const line   = subdivide( [...TOKYO, 50, ...LONDON, 60], "geodesic", 1 );
        const normal = cross( unitVector( TOKYO ), unitVector( LONDON ) );
        const length = Math.sqrt( dot( normal, normal ) );
        const offsets = pointsOf( line ).map( p => dot( unitVector( p ), normal ) / length );
        expect( offsets ).toEqual( offsets.map( () => expect.closeTo( 0, DIGITS_UNIT_VECTOR ) ) );
    } );

    test( "geodesic points are evenly spaced along the great circle", () => {
        const angles = adjacentAngles( subdivide( [...TOKYO, 50, ...LONDON, 60], "geodesic", 1 ) );
        expect( angles ).toEqual( angles.map( () => expect.closeTo( angles[0], DIGITS_UNIT_VECTOR ) ) );
    } );

    // 緯度 60° の 2 点 (経度差 90°) を結ぶ大円の最高緯度は、中点で atan( tan 60° / cos 45° ) ≈ 67.7923°。
    // 0.5° 間隔の点は中点から最大 0.25° 離れ、そこでの緯度の低下は 0.01° より小さい
    test( "geodesic between two points at 60° N bulges toward the pole", () => {
        const line    = subdivide( [10, 60, 30, 100, 60, 40], "geodesic", 0.5 );
        const max_lat = Math.max( ...pointsOf( line ).map( p => p[1] ) );
        const apex    = Math.atan( Math.tan( 60 * Degree ) / Math.cos( 45 * Degree ) ) / Degree;
        expect( [max_lat > apex - 0.01, max_lat <= apex + 1e-9] ).toEqual( [true, true] );
    } );

    test( "geodesic across 180° keeps the longitudes increasing by less than 180°", () => {
        const lons  = pointsOf( subdivide( [...TOKYO, 50, ...SAN_FRANCISCO, 60], "geodesic", 1 ) ).map( p => p[0] );
        const steps = lons.slice( 1 ).map( ( lon, i ) => lon - lons[i] );
        expect( steps.every( d => d > 0 && d < 180 ) ).toBe( true );
    } );

    // 東回りに連続させるので、終点の経度は -122.42 + 360
    test( "geodesic across 180° ends at the input longitude shifted by 360°", () => {
        const points = pointsOf( subdivide( [...TOKYO, 50, ...SAN_FRANCISCO, 60], "geodesic", 1 ) );
        expect( points[points.length - 1][0] ).toBeCloseTo( -122.42 + 360, DIGITS_COMPUTED_DEGREES );
    } );

    // 対蹠点の間はどの大円も通るので、どの大円を選ぶかは見ない
    test( "antipodal end points are joined by half of a great circle without NaN", () => {
        const line    = subdivide( [10, 20, 30, -170, -20, 40], "geodesic", 1 );
        const a       = unitVector( [10, 20] );
        const b       = unitVector( [-170, -20] );
        const detours = pointsOf( line ).map( p => angleBetween( a, unitVector( p ) ) + angleBetween( unitVector( p ), b ) - Math.PI );
        expect( [hasNaN( line ), detours.every( d => Math.abs( d ) < 1e-9 )] ).toEqual( [false, true] );
    } );

    test( "antipodal end points are joined by evenly spaced points", () => {
        const angles = adjacentAngles( subdivide( [10, 20, 30, -170, -20, 40], "geodesic", 1 ) );
        expect( angles ).toEqual( angles.map( () => expect.closeTo( Degree, DIGITS_UNIT_VECTOR ) ) );
    } );

    test( "nearly antipodal end points are joined by evenly spaced points", () => {
        const angles = adjacentAngles( subdivide( [30, 40, 30, -149.9999999999, -40, 40], "geodesic", 1 ) );
        expect( angles ).toEqual( angles.map( () => expect.closeTo( angles[0], DIGITS_UNIT_VECTOR ) ) );
    } );

    // 北極の方向を基底にすると経度 10° の子午線を北へ進み、70° 進んだ点が北極になる
    test( "exactly antipodal end points follow the meridian of the start point over the north pole", () => {
        const points = pointsOf( subdivide( [10, 20, 30, -170, -20, 40], "geodesic", 1 ) );
        expect( [points[69][0], points[70][1]] ).toEqual( [expect.closeTo( 10, DIGITS_COMPUTED_DEGREES ), expect.closeTo( 90, DIGITS_COMPUTED_DEGREES )] );
    } );

    // 終点は始点の対蹠点から経度だけ 1e-11° ずれているので、大円は始点でほぼ緯線に接し、90° 進んだ中点は経度 30° − 90°、緯度 0° になる
    test( "nearly antipodal end points follow the great circle through both of them", () => {
        const [lon, lat] = pointsOf( subdivide( [30, 40, 30, -149.99999999999, -40, 40], "geodesic", 1 ) )[90];
        expect( [lon, lat] ).toEqual( [expect.closeTo( -60, DIGITS_COMPUTED_DEGREES ), expect.closeTo( 0, DIGITS_COMPUTED_DEGREES )] );
    } );

    // 経度の差がちょうど 180° の大円は子午線なので、緯度が対蹠点からわずかにずれていても極を通る
    test( "a segment with a longitude difference of exactly 180° and nearly antipodal latitudes crosses the north pole", () => {
        const points  = pointsOf( subdivide( [10, 20, 30, -170, -19.9999999999999, 40], "geodesic", 1 ) );
        const normal  = [-Math.sin( 10 * Degree ), Math.cos( 10 * Degree ), 0];
        const offsets = points.map( p => dot( unitVector( p ), normal ) );
        expect( [Math.max( ...points.map( p => p[1] ) ), offsets] ).toEqual(
            [expect.closeTo( 90, DIGITS_COMPUTED_DEGREES ), offsets.map( () => expect.closeTo( 0, DIGITS_UNIT_VECTOR ) )] );
    } );

    // 0.1 と -179.9、139.7 と -40.3 の倍精度の差は 180° からわずかにずれるが、引き算では ±180 に丸まる。
    // 経度の差はその丸めた値で扱うので、ちょうど 180° の区間として子午線に沿い、極を通る
    test.each( [
        [0.1,   -179.9],
        [139.7, -40.3],
    ] )( "a segment from %d to %d with nearly antipodal latitudes crosses the north pole", ( lon0, lon1 ) => {
        const points  = pointsOf( subdivide( [lon0, 20, 30, lon1, -19.9999999999999, 40], "geodesic", 1 ) );
        const normal  = [-Math.sin( lon0 * Degree ), Math.cos( lon0 * Degree ), 0];
        const offsets = points.map( p => dot( unitVector( p ), normal ) );
        expect( [Math.max( ...points.map( p => p[1] ) ), offsets] ).toEqual(
            [expect.closeTo( 90, DIGITS_COMPUTED_DEGREES ), offsets.map( () => expect.closeTo( 0, DIGITS_UNIT_VECTOR ) )] );
    } );

    // 始点が北極のとき、終点の経度の子午線を南へ進む
    test( "the north pole to a point near the south pole follows the meridian of the end point", () => {
        const inserted = pointsOf( subdivide( [0, 90, 30, 77, -89.99999999999999, 40], "geodesic", 1 ) ).slice( 1, -1 );
        expect( inserted.map( p => p[0] ) ).toEqual( inserted.map( () => expect.closeTo( 77, DIGITS_COMPUTED_DEGREES ) ) );
    } );

    // 終点が北極のとき、始点の経度の子午線を北へ進む
    test( "a point near the south pole to the north pole follows the meridian of the start point", () => {
        const inserted = pointsOf( subdivide( [77, -89.99999999999999, 30, 0, 90, 40], "geodesic", 1 ) ).slice( 1, -1 );
        expect( inserted.map( p => p[0] ) ).toEqual( inserted.map( () => expect.closeTo( 77, DIGITS_COMPUTED_DEGREES ) ) );
    } );

    // 差が 1e-160° の桁の区間は a × b の成分の 2 乗が非正規化数になるが、点は 10° ずつ並ぶ
    test( "a segment 1e-160° short of antipodal is split evenly", () => {
        const angles = adjacentAngles( subdivide( [0, 1e-160, 30, 180, 0, 40], "geodesic", 10 ) );
        expect( angles ).toEqual( angles.map( () => expect.closeTo( 10 * Degree, DIGITS_UNIT_VECTOR ) ) );
    } );

    // 極どうしはどの子午線も両端を通るので、始点の経度の子午線を使う
    test( "the north pole to the south pole follows the meridian of the start point", () => {
        const inserted = pointsOf( subdivide( [10, 90, 30, 40, -90, 40], "geodesic", 1 ) ).slice( 1, -1 );
        expect( inserted.map( p => p[0] ) ).toEqual( inserted.map( () => expect.closeTo( 10, DIGITS_COMPUTED_DEGREES ) ) );
    } );

    // 緯度の差 5e-324° はラジアンにするとアンダーフローで 0 になり、対蹠点と区別できない
    test( "a segment whose difference from the antipode underflows has no NaN", () => {
        expect( hasNaN( subdivide( [0, 5e-324, 30, 180, 0, 40], "geodesic", 1 ) ) ).toBe( false );
    } );

    // 対蹠点に近くても大円は赤道に決まるので、北極の方向の基底に切り替えない
    test( "a segment on the equator nearly 180° long stays on the equator", () => {
        const points = pointsOf( subdivide( [0, 0, 30, 179.99999999999, 0, 40], "geodesic", 1 ) );
        expect( points.map( p => p[1] ) ).toEqual( points.map( () => expect.closeTo( 0, DIGITS_COMPUTED_DEGREES ) ) );
    } );

    function maxLongitudeStep( line )
    {
        const lons = pointsOf( line ).map( p => p[0] );
        return Math.max( ...lons.slice( 1 ).map( ( lon, i ) => Math.abs( lon - lons[i] ) ) );
    }

    // 経度差が 180° の大円は極を通り、極の先の点は経度が 180° 離れた側に出る。
    // そこでの経度差は丸めで 180° をわずかに超えることがあるので、360° の跳びと区別できる余裕を足して比べる
    const MAX_STEP = 180 + 1e-9;

    test.each( [
        ["0 to -180 at 10° N",      [0, 10, 30, -180, 10, 40]],
        ["-180 to -360 at 60° S",   [-180, -60, 30, -360, -60, 40]],
        ["-180 to -360 at 80° S",   [-180, -80, 30, -360, -80, 40]],
        ["0 to 180 at 60° N",       [0, 60, 30, 180, 60, 40]],
    ] )( "geodesic from %s has no longitude step over 180°", ( _label, points ) => {
        expect( maxLongitudeStep( subdivide( points, "geodesic", 7 ) ) ).toBeLessThan( MAX_STEP );
    } );

    // 極の先の点の経度の符号は丸めで決まるので、始点の経度・緯度と経度差 (±180° と、そこから 1e-12° 以内) を総当たりで見る
    test( "geodesic segments with a longitude difference of 180° have no longitude step over 180°", () => {
        const failures = [];
        for ( let lon0 = -180; lon0 <= 180; lon0 += 7.5 ) {
            for ( const lat0 of [-80, -60, -30, -10, 10, 30, 60, 80] ) {
                for ( const lat1 of [lat0, -lat0 / 2, 45] ) {
                    for ( const dlon of [180, -180, 180 - 1e-12, -180 + 1e-12] ) {
                        const line = subdivide( [lon0, lat0, 30, lon0 + dlon, lat1, 40], "geodesic", 7 );
                        if ( !(maxLongitudeStep( line ) < MAX_STEP) ) {
                            failures.push( [lon0, lat0, lat1, dlon] );
                        }
                    }
                }
            }
        }
        expect( failures ).toEqual( [] );
    } );

    test.each( [
        ["the north pole", [10, 90, 30, 40, 10, 40]],
        ["the south pole", [10, -90, 30, 40, 10, 40]],
        ["the north pole to its antipode", [10, 90, 30, 40, -90, 40]],
    ] )( "geodesic from %s has no NaN", ( _label, points ) => {
        expect( hasNaN( subdivide( points, "geodesic", 1 ) ) ).toBe( false );
    } );

} );


describe( "rhumb", () => {

    // 等角航路は方位が一定なので、メルカトル図法の上で直線になる (Δλ / Δψ が一定)
    test( "rhumb keeps a constant bearing", () => {
        const points = pointsOf( subdivide( [...TOKYO, 50, ...LONDON, 60], "rhumb", 1 ) );
        const slopes = points.slice( 1 ).map( ( p, i ) =>
            (p[0] - points[i][0]) * Degree / (GeoMath.invGudermannian( p[1] * Degree ) - GeoMath.invGudermannian( points[i][1] * Degree )) );
        expect( slopes ).toEqual( slopes.map( () => expect.closeTo( slopes[0], DIGITS_UNIT_VECTOR ) ) );
    } );

    // 等角航路の弧長は緯度の差に比例するので、等間隔の点の緯度は等差になる
    test( "rhumb steps the latitude evenly", () => {
        const points = pointsOf( subdivide( [...TOKYO, 50, ...LONDON, 60], "rhumb", 1 ) );
        const n = points.length - 1;
        expect( points.map( p => p[1] ) ).toEqual(
            points.map( ( _, k ) => expect.closeTo( TOKYO[1] + (LONDON[1] - TOKYO[1]) * k / n, DIGITS_COMPUTED_DEGREES ) ) );
    } );

    // 緯線に沿う弧長は 30° × cos 40° ≈ 22.98° なので、1° 間隔で 23 等分
    test( "rhumb along a parallel interpolates the longitude linearly", () => {
        const line = subdivide( [10, 40, 30, 40, 40, 40], "rhumb", 1 );
        expect( pointsOf( line ).map( p => p[0] ) ).toEqual(
            Array.from( { length: 24 }, ( _, k ) => expect.closeTo( 10 + 30 * k / 23, DIGITS_COMPUTED_DEGREES ) ) );
    } );

    // 緯度の差がごく小さいと、ψ の差で割る式では桁落ちで経度がずれる (1e-10° の差で約 0.002°)
    test( "rhumb with a tiny latitude difference interpolates the longitude linearly", () => {
        const line = subdivide( [10, 40, 30, 40, 40 + 1e-10, 40], "rhumb", 1 );
        expect( pointsOf( line ).map( p => p[0] ) ).toEqual(
            Array.from( { length: 24 }, ( _, k ) => expect.closeTo( 10 + 30 * k / 23, DIGITS_COMPUTED_DEGREES ) ) );
    } );

    test( "rhumb takes the shorter longitude difference across 180°", () => {
        const lons = pointsOf( subdivide( [170, 10, 30, -170, 20, 40], "rhumb", 1 ) ).map( p => p[0] );
        expect( lons.every( lon => lon >= 170 && lon <= 190 ) ).toBe( true );
    } );

    test.each( [
        ["the north pole", [30, 10, 50, 120, 90, 60]],
        ["the south pole", [30, 10, 50, 120, -90, 60]],
    ] )( "rhumb to %s follows the meridian of the other end point", ( _label, points ) => {
        const inserted = pointsOf( subdivide( points, "rhumb", 1 ) ).slice( 1, -1 );
        expect( inserted.map( p => p[0] ) ).toEqual( inserted.map( () => 30 ) );
    } );

    test( "rhumb from the south pole steps the latitude evenly", () => {
        const points = pointsOf( subdivide( [30, -90, 50, 120, 10, 60], "rhumb", 1 ) );
        expect( points.map( p => p[1] ) ).toEqual( points.map( ( _, k ) => expect.closeTo( -90 + k, DIGITS_COMPUTED_DEGREES ) ) );
    } );

    test( "rhumb between the two poles follows the meridian of the start point", () => {
        const points = pointsOf( subdivide( [30, 90, 50, 120, -90, 60], "rhumb", 1 ) );
        expect( points.slice( 1, -1 ).map( p => [p[0], p[1]] ) ).toEqual(
            Array.from( { length: 179 }, ( _, k ) => [30, expect.closeTo( 89 - k, DIGITS_COMPUTED_DEGREES )] ) );
    } );

    test( "rhumb from a pole to the same pole inserts no points", () => {
        expect( subdivide( [30, 90, 50, 120, 90, 60], "rhumb", 1 ).num_points ).toBe( 2 );
    } );

} );


describe( "segment count", () => {

    // 赤道の 40° の区間
    test.each( [
        [3,  15],   // ceil( 40 / 3 ) = 14 等分
        [41, 2],    // 間隔が区間より長いので点を足さない
        [15, 4],    // ceil( 40 / 15 ) = 3 等分
    ] )( "a 40° segment with granularity %d has %d points", ( granularity, count ) => {
        expect( subdivide( [100, 0, 10, 140, 0, 20], "geodesic", granularity ).num_points ).toBe( count );
    } );

    test.each( [
        ["geodesic", 1,  41],
        ["geodesic", 5,  9],
        ["geodesic", 10, 5],
        ["geodesic", 40, 2],
        ["rhumb",    1,  41],
        ["rhumb",    10, 5],
    ] )( "a 40° %s segment with granularity %d, an exact divisor, has %d points", ( arc_type, granularity, count ) => {
        expect( subdivide( [100, 0, 10, 140, 0, 20], arc_type, granularity ).num_points ).toBe( count );
    } );

    test( "the divisions of a segment are capped", () => {
        expect( subdivide( [10, 0, 10, 100, 0, 20], "geodesic", 1e-6 ).num_points ).toBe( MAX_DIVISIONS_PER_SEGMENT + 1 );
    } );

    test( "the cap on divisions is 1000", () => {
        expect( MAX_DIVISIONS_PER_SEGMENT ).toBe( 1000 );
    } );

    test.each( ["geodesic", "rhumb"] )( "a zero-length %s segment inserts no points", ( arc_type ) => {
        const line = subdivide( [139.7, 35.6, 10, 139.7, 35.6, 20], arc_type, 1 );
        expect( [line.num_points, hasNaN( line )] ).toEqual( [2, false] );
    } );

    // 10° → 20° は ceil( 10 / 3 ) = 4 等分、20° → 25° は ceil( 5 / 3 ) = 2 等分
    test( "each segment of a multi-vertex line is divided separately", () => {
        expect( subdivide( [10, 0, 10, 20, 0, 20, 25, 0, 30], "geodesic", 3 ).num_points ).toBe( 7 );
    } );

    test( "a line with one vertex is returned as it is", () => {
        const points = new Float64Array( [139.7, 35.6, 10] );
        expect( subdivideLine( points, 1, undefined, "geodesic", Degree ).points ).toBe( points );
    } );

} );


describe( "vertices and interpolated values", () => {

    // 緯度 10° の緯線の弧長は 40° × cos 10° ≈ 39.4° なので、10° 間隔で 4 等分
    test( "altitudes are interpolated by the arc length ratio", () => {
        const line = subdivide( [100, 10, 100, 140, 10, 1100], "rhumb", 10 );
        expect( pointsOf( line ).map( p => p[2] ) ).toEqual( [100, 350, 600, 850, 1100] );
    } );

    test( "attributes are interpolated by the arc length ratio", () => {
        const line = subdivide( [100, 10, 100, 140, 10, 1100], "rhumb", 10, { attributes: [3, 7] } );
        expect( Array.from( line.attributes ) ).toEqual( [3, 4, 5, 6, 7] );
    } );

    test( "attributes are undefined without input attributes", () => {
        expect( subdivide( [100, 10, 100, 140, 10, 1100], "rhumb", 10 ).attributes ).toBeUndefined();
    } );

    // 10° → 20° は 4 等分、20° → 25° は 2 等分なので、入力の頂点は 0, 4, 6 番目
    test( "input vertices keep their exact latitude, altitude and attribute", () => {
        const line   = subdivide( [10, 1.5, 10, 20, 2.5, 20, 25, 3.5, 30], "geodesic", 3, { attributes: [3, 5, 9] } );
        const points = pointsOf( line );
        expect( [0, 4, 6].map( i => [points[i][1], points[i][2], line.attributes[i]] ) ).toEqual( [
            [1.5, 10, 3], [2.5, 20, 5], [3.5, 30, 9],
        ] );
    } );

    test.each( ["geodesic", "rhumb"] )( "%s keeps the input longitude of the first vertex", ( arc_type ) => {
        expect( subdivide( [190, 10, 30, 200, 20, 40], arc_type, 1 ).points[0] ).toBe( 190 );
    } );

    // 30° → 40° の緯線の弧長は 10° × cos 3° ≈ 9.99° なので、6° 間隔で 2 等分
    test( "a segment touching a non-finite longitude is passed through and the others are subdivided", () => {
        const line = subdivide( [10, 1, 10, NaN, 2, 20, 30, 3, 30, 40, 3, 40], "rhumb", 6 );
        expect( pointsOf( line ).map( p => p[0] ) ).toEqual( [10, NaN, 30, expect.closeTo( 35, DIGITS_COMPUTED_DEGREES ), 40] );
    } );

    // 1e308 と -1e308 の差は Infinity に溢れる
    test.each( ["geodesic", "rhumb"] )( "a %s segment whose longitude difference overflows does not spread NaN", ( arc_type ) => {
        const line = subdivide( [1e308, 10, 30, -1e308, 20, 40, 10, 30, 50, 20, 35, 60], arc_type, 1 );
        expect( hasNaN( line ) ).toBe( false );
    } );

    test( "a segment whose longitude difference overflows inserts no points", () => {
        const line = subdivide( [1e308, 10, 30, -1e308, 20, 40], "geodesic", 1 );
        expect( pointsOf( line ) ).toEqual( [[1e308, 10, 30], [-1e308, 20, 40]] );
    } );

    // 高度は経路に関係しないので、NaN の高度の区間にも点を足す。10° 強の区間を 5° 間隔で 3 等分
    test( "a segment with a NaN altitude is still subdivided", () => {
        expect( subdivide( [10, 1, NaN, 20, 2, 40], "geodesic", 5 ).num_points ).toBe( 4 );
    } );

} );


describe( "arc lift", () => {

    const R = GeoMath.EARTH_RADIUS;

    function lifted( points, arc_type, granularity, height_ratio, options = {} )
    {
        return subdivide( points, arc_type, granularity, { ...options, lift: { height_ratio } } );
    }

    const EQUATOR_40 = [100, 0, 1000, 140, 0, 1000];
    const L_40 = 40 * Degree * R;

    // 断面の弧の向きは 180° 変わる
    const TURN_DIVISIONS = Math.ceil( 2 * Math.PI / MAX_LIFTED_TURN_ANGLE );

    // 赤道に沿う区間の断面 (横に区間の中の位置 s × L、縦に端の高度からの持ち上げ量)
    function crossSection( line, lon0, span, L, alt0 )
    {
        return pointsOf( line ).map( p => [(p[0] - lon0) / span * L, p[2] - alt0] );
    }

    function maxTurnAngle( section )
    {
        let max = 0;
        for ( let k = 1; k + 1 < section.length; ++k ) {
            const [p, q, r] = [section[k - 1], section[k], section[k + 1]];
            const turn = Math.atan2( q[1] - p[1], q[0] - p[0] ) - Math.atan2( r[1] - q[1], r[0] - q[0] );
            max = Math.max( max, Math.abs( turn ) );
        }
        return max;
    }

    function maxLongitudeStep( line )
    {
        const lons = pointsOf( line ).map( p => p[0] );
        return Math.max( ...lons.slice( 1 ).map( ( lon, i ) => Math.abs( lon - lons[i] ) ) );
    }

    // 倍率 1 の断面の弧は半円で、向きの上限だけで 2π / MAX_LIFTED_TURN_ANGLE 等分になる
    test( "a lifted semicircle is divided by the turn angle", () => {
        expect( lifted( EQUATOR_40, "geodesic", 1, 1 ).num_points ).toBe( TURN_DIVISIONS + 1 );
    } );

    describe.each( [0.01, 0.1, 0.5, 2, 10] )( "height_ratio %p", ( height_ratio ) => {

        test.each( [1, 30] )( "the line turns at most MAX_LIFTED_TURN_ANGLE at each point with granularity %d°", ( granularity ) => {
            const section = crossSection( lifted( EQUATOR_40, "geodesic", granularity, height_ratio ), 100, 40, L_40, 1000 );
            expect( maxTurnAngle( section ) ).toBeLessThanOrEqual( MAX_LIFTED_TURN_ANGLE );
        } );

        test( "the ground step is at most the granularity", () => {
            expect( maxLongitudeStep( lifted( EQUATOR_40, "geodesic", 1, height_ratio ) ) ).toBeLessThanOrEqual( 1 + 1e-9 );
        } );

        test( "the number of divisions is bounded by the turn angle and the granularity", () => {
            expect( lifted( EQUATOR_40, "geodesic", 1, height_ratio ).num_points - 1 ).toBeLessThanOrEqual( TURN_DIVISIONS + 40 + 2 );
        } );

        // 緯度 40° の緯線に沿う等角航路の弧長は経度の差 × cos 40°
        test( "a lifted rhumb segment along a parallel turns at most MAX_LIFTED_TURN_ANGLE", () => {
            const cos40 = Math.cos( 40 * Degree );
            const line = lifted( [100, 40, 0, 140, 40, 0], "rhumb", 1, height_ratio );
            expect( [maxTurnAngle( crossSection( line, 100, 40, 40 * Degree * cos40 * R, 0 ) ) <= MAX_LIFTED_TURN_ANGLE,
                     maxLongitudeStep( line ) * cos40 <= 1 + 1e-9] ).toEqual( [true, true] );
        } );

    } );

    // 平らな弧は端の近くだけで大きく向きを変えるので、中ほどは granularity で決まる
    test( "a flat lifted segment is divided at least by the granularity", () => {
        expect( lifted( EQUATOR_40, "geodesic", 1, 0.01 ).num_points - 1 ).toBeGreaterThanOrEqual( 40 );
    } );

    test( "a lifted segment is divided into at most MAX_DIVISIONS_PER_SEGMENT and still bounds the turn angle", () => {
        const line = lifted( EQUATOR_40, "geodesic", 0.001, 1 );
        expect( [line.num_points <= MAX_DIVISIONS_PER_SEGMENT + 1, maxTurnAngle( crossSection( line, 100, 40, L_40, 1000 ) ) <= MAX_LIFTED_TURN_ANGLE] ).toEqual( [true, true] );
    } );

    test.each( [1e-300, 1e-9, 1e6, 1e300] )( "a lifted segment with height_ratio %p has no NaN", ( height_ratio ) => {
        expect( hasNaN( lifted( EQUATOR_40, "geodesic", 1, height_ratio ) ) ).toBe( false );
    } );

    test( "the points of a lifted segment are symmetric about the middle", () => {
        const lons = pointsOf( lifted( EQUATOR_40, "geodesic", 1, 0.3 ) ).map( p => p[0] );
        expect( lons.map( lon => lon - 100 ) ).toEqual( lons.map( ( _, k ) => expect.closeTo( 140 - lons[lons.length - 1 - k], DIGITS_COMPUTED_DEGREES ) ) );
    } );

    test( "the lift is height_ratio × L × √( s (1 − s) ) above the end altitude", () => {
        const points = pointsOf( lifted( EQUATOR_40, "geodesic", 1, 0.5 ) );
        expect( points.map( p => p[2] ) ).toEqual( points.map( p => {
            const s = (p[0] - 100) / 40;
            return expect.closeTo( 1000 + 0.5 * L_40 * Math.sqrt( s * (1 - s) ), DIGITS_SUB_CENTIMETER );
        } ) );
    } );

    test( "the top of a segment with equal end altitudes is at the middle and height_ratio × L / 2 high", () => {
        const points = pointsOf( lifted( EQUATOR_40, "geodesic", 1, 1 ) );
        expect( points[(points.length - 1) / 2] ).toEqual( [expect.closeTo( 120, DIGITS_COMPUTED_DEGREES ), 0, expect.closeTo( 1000 + L_40 / 2, DIGITS_SUB_CENTIMETER )] );
    } );

    test( "the lift is added to the linearly interpolated altitude of the ends", () => {
        const points = pointsOf( lifted( [100, 0, 1000, 140, 0, 5000], "geodesic", 1, 1 ) );
        expect( points.map( p => p[2] ) ).toEqual( points.map( p => {
            const s = (p[0] - 100) / 40;
            return expect.closeTo( 1000 + 4000 * s + L_40 * Math.sqrt( s * (1 - s) ), DIGITS_SUB_CENTIMETER );
        } ) );
    } );

    test( "the ends of a lifted segment are the input vertices", () => {
        const points = pointsOf( lifted( [100, 5, 1000, 140, 8, 5000], "geodesic", 1, 1 ) );
        expect( [points[0], points[points.length - 1]] ).toEqual( [[100, 5, 1000], [140, 8, 5000]] );
    } );

    test( "the inner vertex of a lifted line keeps its altitude", () => {
        const n = lifted( [100, 0, 1000, 120, 0, 3000], "geodesic", 1, 1 ).num_points - 1;
        const line = lifted( [100, 0, 1000, 120, 0, 3000, 140, 0, 1000], "geodesic", 1, 1 );
        expect( pointsOf( line )[n] ).toEqual( [120, 0, 3000] );
    } );

    test( "a lifted rhumb segment rises by height_ratio × L / 2 at the middle", () => {
        // 緯度 40° の緯線に沿う 40° の等角航路の弧長は 40° × cos 40°
        const points = pointsOf( lifted( [100, 40, 0, 140, 40, 0], "rhumb", 1, 1 ) );
        const middle = points[(points.length - 1) / 2];
        expect( [middle[0], middle[2]] ).toEqual( [
            expect.closeTo( 120, DIGITS_COMPUTED_DEGREES ),
            expect.closeTo( 40 * Degree * Math.cos( 40 * Degree ) * R / 2, DIGITS_SUB_CENTIMETER ),
        ] );
    } );

    test( "a lifted rhumb segment keeps the rhumb line below the lift", () => {
        // 区間は約 52.1° なので、30° 間隔では持ち上げないと 2 等分で、2 つ目の点は等角航路の中央。持ち上げた弧の中央の点も等角航路の中央
        const base   = pointsOf( subdivide( [100, 10, 0, 140, 50, 0], "rhumb", 30 ) );
        const points = pointsOf( lifted( [100, 10, 0, 140, 50, 0], "rhumb", 30, 1 ) );
        expect( points[(points.length - 1) / 2].slice( 0, 2 ) ).toEqual( base[1].slice( 0, 2 ).map( v => expect.closeTo( v, DIGITS_COMPUTED_DEGREES ) ) );
    } );

    test( "a lifted geodesic segment over the pole has continuous longitudes", () => {
        const line = lifted( [0, 60, 0, 180, 60, 0], "geodesic", 1, 1 );
        const lons = pointsOf( line ).map( p => p[0] );
        expect( [hasNaN( line ), lons.slice( 1 ).every( ( lon, i ) => Math.abs( lon - lons[i] ) <= 180 )] ).toEqual( [false, true] );
    } );

    test( "a lifted antipodal segment has no NaN", () => {
        expect( hasNaN( lifted( [10, 20, 0, -170, -20, 0], "geodesic", 1, 1 ) ) ).toBe( false );
    } );

    test( "a segment of length 0 is not lifted", () => {
        expect( pointsOf( lifted( [100, 0, 10, 100, 0, 10], "geodesic", 1, 1 ) ) ).toEqual( [[100, 0, 10], [100, 0, 10]] );
    } );

    test( "a segment touching a non-finite longitude is not lifted", () => {
        expect( lifted( [100, 0, 10, NaN, 0, 10], "geodesic", 1, 1 ).num_points ).toBe( 2 );
    } );

    test( "a segment whose longitude difference overflows is not lifted", () => {
        expect( lifted( [1e308, 0, 10, -1e308, 0, 10], "geodesic", 1, 1 ).num_points ).toBe( 2 );
    } );

    test( "a lifted segment on the equator stays on the equator", () => {
        expect( pointsOf( lifted( EQUATOR_40, "geodesic", 1, 1 ) ).every( p => p[1] === 0 ) ).toBe( true );
    } );

    describe( "attributes", () => {

        function attributesOf( height_ratio )
        {
            return Array.from( lifted( EQUATOR_40, "geodesic", 1, height_ratio, { attributes: [100, 1100] } ).attributes );
        }

        test( "the attributes of the ends are the input values", () => {
            const attributes = attributesOf( 1 );
            expect( [attributes[0], attributes[attributes.length - 1]] ).toEqual( [100, 1100] );
        } );

        test( "the attributes increase monotonically", () => {
            const attributes = attributesOf( 1 );
            expect( attributes.slice( 1 ).every( ( a, i ) => a > attributes[i] ) ).toBe( true );
        } );

        test( "the attribute at the top of a symmetric arc is the middle value", () => {
            const attributes = attributesOf( 1 );
            expect( attributes[(attributes.length - 1) / 2] ).toBeCloseTo( 600, DIGITS_SUB_CENTIMETER );
        } );

        // 半円の弧長は π L / 2 で、端から 1 点目までの鉛直に近い部分が長い
        test( "the attributes follow the length of the lifted line, not the ground ratio", () => {
            const attributes = attributesOf( 1 );
            const s1 = (pointsOf( lifted( EQUATOR_40, "geodesic", 1, 1 ) )[1][0] - 100) / 40;
            expect( attributes[1] - 100 ).toBeGreaterThan( 1000 * s1 * 10 );
        } );

    } );

} );


describe( "straight lift", () => {

    const R = GeoMath.EARTH_RADIUS;

    function lifted( points, height_ratio, options = {} )
    {
        return subdivide( points, "straight", 1, { ...options, lift: { height_ratio } } );
    }

    function divisionsOf( a, b, height_ratio )
    {
        return lifted( [...a, ...b], height_ratio ).num_points - 1;
    }

    function toCartesian( [lon, lat, alt] )
    {
        return unitVector( [lon, lat] ).map( v => (R + alt) * v );
    }

    function toGeographic( [x, y, z] )
    {
        const h = Math.hypot( x, y );
        return [Math.atan2( y, x ) / Degree, Math.atan2( z, h ) / Degree, Math.hypot( h, z ) - R];
    }

    // 両端 a, b を結ぶ直線の位置 t の点を、球の中心から外へ height × √( t (1 − t) ) だけ持ち上げた点
    function expectedPoint( a, b, t, height )
    {
        const pa = toCartesian( a );
        const pb = toCartesian( b );
        const [lon, lat, alt] = toGeographic( pa.map( ( v, i ) => (1 - t) * v + t * pb[i] ) );
        return [lon, lat, alt + height * Math.sqrt( t * (1 - t) )];
    }

    function chordLength( a, b )
    {
        const ua = unitVector( a );
        const ub = unitVector( b );
        return R * Math.hypot( ub[0] - ua[0], ub[1] - ua[1], ub[2] - ua[2] );
    }

    const A = [100, 10, 1000];
    const B = [140, 30, 5000];

    test( "a straight segment without lift is not divided", () => {
        expect( subdivide( [...A, ...B], "straight", 1 ).num_points ).toBe( 2 );
    } );

    // granularity の制限が無いので、倍率 1 の断面の弧 (半円) は向きの上限だけで 2π / MAX_LIFTED_TURN_ANGLE 等分になる
    test( "a lifted straight segment is divided by the turn angle", () => {
        expect( lifted( [...A, ...B], 1 ).num_points ).toBe( Math.ceil( 2 * Math.PI / MAX_LIFTED_TURN_ANGLE ) + 1 );
    } );

    // 足した点の位置 t は、点の向きと弦が交わる位置から求める
    test( "the points of a lifted straight segment are raised from the straight line toward the outside of the sphere", () => {
        const height = 0.5 * chordLength( A, B );
        const pa = toCartesian( A );
        const pb = toCartesian( B );
        const normal = cross( pa, pb );
        const points = pointsOf( lifted( [...A, ...B], 0.5 ) ).slice( 1, -1 );
        expect( points ).toEqual( points.map( p => {
            const u = toCartesian( [p[0], p[1], 0] );
            const d0 = dot( cross( u, pa ), normal );
            const d1 = dot( cross( u, pb ), normal );
            const [lon, lat, alt] = expectedPoint( A, B, d0 / (d0 - d1), height );
            return [expect.closeTo( lon, DIGITS_COMPUTED_DEGREES ), expect.closeTo( lat, DIGITS_COMPUTED_DEGREES ), expect.closeTo( alt, DIGITS_SUB_CENTIMETER )];
        } ) );
    } );

    test( "a straight segment lifted by a tiny height_ratio stays on the straight line", () => {
        const pa = toCartesian( A );
        const pb = toCartesian( B );
        const d = pb.map( ( v, i ) => v - pa[i] );
        const distances = pointsOf( lifted( [...A, ...B], 1e-12 ) ).map( p => {
            const c = cross( toCartesian( p ).map( ( v, i ) => v - pa[i] ), d );
            return Math.sqrt( dot( c, c ) / dot( d, d ) );
        } );
        expect( Math.max( ...distances ) ).toBeLessThan( 1e-3 );
    } );

    // 1 km の区間では弦と大円の差が約 2 cm なので、大円で持ち上げた弧とほぼ重なる
    test( "a short lifted straight segment nearly matches the lifted geodesic segment", () => {
        const points = [139.77, 35.68, 100, 139.78, 35.68, 100];
        const straight = pointsOf( lifted( points, 1 ) );
        const geodesic = pointsOf( subdivide( points, "geodesic", 30, { lift: { height_ratio: 1 } } ) );
        const gaps = straight.map( ( p, k ) => {
            const q = toCartesian( geodesic[k] );
            return Math.hypot( ...toCartesian( p ).map( ( v, i ) => v - q[i] ) );
        } );
        expect( [straight.length, Math.max( ...gaps ) < 0.05] ).toEqual( [geodesic.length, true] );
    } );

    test( "a long straight segment lifted by a small height_ratio sinks below the ground at the middle", () => {
        const points = pointsOf( lifted( [0, 0, 0, 120, 0, 0], 0.1 ) );
        expect( points[(points.length - 1) / 2][2] ).toBeCloseTo( R * Math.cos( 60 * Degree ) - R + 0.1 * R * Math.sin( 60 * Degree ), DIGITS_SUB_CENTIMETER );
    } );

    test( "the points of a lifted straight segment lie in the plane of the great circle through the ends", () => {
        const normal = cross( unitVector( A ), unitVector( B ) );
        const offsets = pointsOf( lifted( [...A, ...B], 1 ) ).map( p => dot( unitVector( p ), normal ) );
        expect( offsets ).toEqual( offsets.map( () => expect.closeTo( 0, DIGITS_UNIT_VECTOR ) ) );
    } );

    test( "a lifted straight segment keeps the ends and the inner vertex", () => {
        const n = divisionsOf( [100, 0, 1000], [120, 0, 3000], 1 );
        const points = pointsOf( lifted( [100, 0, 1000, 120, 0, 3000, 140, 0, 1000], 1 ) );
        expect( [points.length, points[0], points[n], points[2 * n]] ).toEqual( [2 * n + 1, [100, 0, 1000], [120, 0, 3000], [140, 0, 1000]] );
    } );

    test( "a lifted straight segment across 180° has continuous longitudes", () => {
        const lons = pointsOf( lifted( [150, 60, 0, 210, 60, 0], 0.5 ) ).map( p => p[0] );
        expect( [lons[0], lons[lons.length - 1], lons.slice( 1 ).every( ( lon, i ) => Math.abs( lon - lons[i] ) < 180 )] ).toEqual( [150, -150 + 360, true] );
    } );

    test( "a lifted antipodal straight segment has no NaN", () => {
        expect( hasNaN( lifted( [10, 20, 0, -170, -20, 0], 1 ) ) ).toBe( false );
    } );

    // NaN の高度の頂点に接する 2 区間は点を足さず、残りの 1 区間だけを持ち上げる
    test( "a NaN altitude affects only the lifted straight segments touching the vertex", () => {
        const points = pointsOf( lifted( [100, 0, 1000, 120, 0, NaN, 140, 0, 1000, 160, 0, 1000], 1 ) );
        const n = divisionsOf( [140, 0, 1000], [160, 0, 1000], 1 );
        expect( [points.length, points.filter( p => p.some( Number.isNaN ) )] ).toEqual( [n + 3, [[120, 0, NaN]]] );
    } );

    test( "a vertical straight segment is not lifted", () => {
        expect( pointsOf( lifted( [100, 0, 10, 100, 0, 5000], 1 ) ) ).toEqual( [[100, 0, 10], [100, 0, 5000]] );
    } );

} );


// 持ち上げの設定が無い線の点を、細分化の式の計算順 (区間の角 × k / n) のまま独立に求め、ビット単位で比べる
describe( "without lift", () => {

    function wrap( d )
    {
        return d - 360 * Math.ceil( (d - 180) / 360 );
    }

    // 90° 以内の区間だけを扱うので、a × b は成分の積の差で求める
    function expectedGeodesic( [lon0, lat0], [lon1, lat1], granularity )
    {
        const [ax, ay, az] = unitVector( [lon0, lat0] );
        const [bx, by, bz] = unitVector( [lon1, lat1] );
        const dot = ax * bx + ay * by + az * bz;
        const cx = ay * bz - az * by;
        const cy = az * bx - ax * bz;
        const cz = ax * by - ay * bx;
        const angle = Math.atan2( Math.sqrt( cx * cx + cy * cy + cz * cz ), dot );
        const n = Math.min( Math.max( Math.ceil( angle / (granularity * Degree) - 1e-9 ), 1 ), MAX_DIVISIONS_PER_SEGMENT );
        let ux = cy * az - cz * ay;
        let uy = cz * ax - cx * az;
        let uz = cx * ay - cy * ax;
        const ulen = Math.sqrt( ux * ux + uy * uy + uz * uz );
        ux /= ulen;
        uy /= ulen;
        uz /= ulen;
        const result = [lon0, lat0];
        let prev = lon0;
        for ( let k = 1; k < n; ++k ) {
            const θ = angle * k / n;
            const c = Math.cos( θ );
            const s = Math.sin( θ );
            const px = c * ax + s * ux;
            const py = c * ay + s * uy;
            const pz = c * az + s * uz;
            const h = Math.sqrt( px * px + py * py );
            prev = prev + wrap( Math.atan2( py, px ) / Degree - prev );
            result.push( prev, Math.atan2( pz, h ) / Degree );
        }
        return result;
    }

    function lonLatsOf( line )
    {
        return pointsOf( line ).slice( 0, -1 ).flatMap( p => [p[0], p[1]] );
    }

    function bitsOf( values )
    {
        return Array.from( new BigUint64Array( new Float64Array( values ).buffer ) );
    }

    test.each( [
        ["Tokyo – London",        TOKYO, LONDON],
        ["Tokyo – San Francisco", TOKYO, SAN_FRANCISCO],
        ["an oblique 40°",        [100, 10], [140, 50]],
    ] )( "geodesic %s matches the k / n order bit for bit", ( _label, p0, p1 ) => {
        const line = subdivide( [...p0, 0, ...p1, 0], "geodesic", 0.7 );
        expect( bitsOf( lonLatsOf( line ) ) ).toEqual( bitsOf( expectedGeodesic( p0, p1, 0.7 ) ) );
    } );

    // 0° → 90° の子午線を 0.7° 間隔で切ると ceil(90 / 0.7) = 129 等分
    test( "rhumb to the pole matches the k / n order bit for bit", () => {
        const line = subdivide( [30, 0, 0, 30, 90, 0], "rhumb", 0.7 );
        const lats = pointsOf( line ).slice( 1, -1 ).map( p => p[1] );
        expect( bitsOf( lats ) ).toEqual( bitsOf( Array.from( { length: 128 }, ( _, i ) => 0 + (90 - 0) * (i + 1) / 129 ) ) );
    } );

    // 10° → 50° の緯度差 40° は、等角航路の弧長約 52.1° を 0.7° 間隔で切ると ceil(52.12 / 0.7) 等分になり、緯度は (k / n) の比で線形
    test( "rhumb latitudes match the k / n order bit for bit", () => {
        const line = subdivide( [100, 10, 0, 140, 50, 0], "rhumb", 0.7 );
        const n = line.num_points - 1;
        const lats = pointsOf( line ).slice( 1, -1 ).map( p => p[1] );
        expect( bitsOf( lats ) ).toEqual( bitsOf( Array.from( { length: n - 1 }, ( _, i ) => 10 + (50 - 10) * ((i + 1) / n) ) ) );
    } );

} );


describe( "latitudes beyond 90°", () => {

    // (10°, 95°) は北極を越えた (-170°, 85°) なので、区間は北極の近くを通る約 15° の弧になる
    test.each( ["geodesic", "rhumb"] )( "a %s segment starting beyond the pole starts from the point over the pole", ( arc_type ) => {
        expect( pointsOf( subdivide( [10, 95, 30, 20, 80, 40], arc_type, 1 ) )[0] ).toEqual( [-170, 85, 30] );
    } );

    test.each( ["geodesic", "rhumb"] )( "a %s segment starting beyond the pole is subdivided", ( arc_type ) => {
        expect( subdivide( [10, 95, 30, 20, 80, 40], arc_type, 1 ).num_points ).toBeGreaterThan( 2 );
    } );

    test( "the inserted points of a geodesic segment starting beyond the pole lie on the great circle through the end points", () => {
        const normal   = cross( unitVector( [10, 95] ), unitVector( [20, 80] ) );
        const inserted = pointsOf( subdivide( [10, 95, 30, 20, 80, 40], "geodesic", 1 ) ).slice( 1, -1 );
        expect( inserted.map( p => dot( unitVector( p ), normal ) ) ).toEqual( inserted.map( () => expect.closeTo( 0, DIGITS_UNIT_VECTOR ) ) );
    } );

    test( "the end of a geodesic segment ending beyond the pole is the point over the pole", () => {
        const points = pointsOf( subdivide( [20, 80, 30, 10, 95, 40], "geodesic", 1 ) );
        const end    = points[points.length - 1];
        expect( [...unitVector( end ), end[2]] ).toEqual( [
            ...unitVector( [-170, 85] ).map( v => expect.closeTo( v, DIGITS_UNIT_VECTOR ) ), 40,
        ] );
    } );

    test( "a lifted straight segment starting beyond the pole is subdivided", () => {
        expect( subdivide( [10, 95, 30, 20, 80, 40], "straight", 1, { lift: { height_ratio: 0.1 } } ).num_points ).toBeGreaterThan( 2 );
    } );

} );


describe( "normalizeLatitudes", () => {

    const normalize = ( points ) => Array.from( normalizeLatitudes( new Float64Array( points ), points.length / 3 ) );

    test( "returns the input array itself when no latitude is beyond 90°", () => {
        const points = new Float64Array( [10, 90, 30, 20, -90, 40] );
        expect( normalizeLatitudes( points, 2 ) ).toBe( points );
    } );

    test( "does not modify the input array", () => {
        const points = new Float64Array( [10, 95, 30] );
        normalizeLatitudes( points, 1 );
        expect( Array.from( points ) ).toEqual( [10, 95, 30] );
    } );

    test.each( [
        ["95°",   [10, 95, 30],  [-170, 85, 30]],
        ["-95°",  [10, -95, 30], [-170, -85, 30]],
        ["185°",  [10, 185, 30], [-170, -5, 30]],
        ["275°",  [10, 275, 30], [10, -85, 30]],
        ["450°",  [10, 450, 30], [10, 90, 30]],
    ] )( "puts a latitude of %s over the pole", ( _label, input, expected ) => {
        expect( normalize( input ) ).toEqual( expected );
    } );

    test( "keeps the points within 90° and the non-finite latitudes", () => {
        expect( normalize( [10, 45, 30, 20, NaN, 40, 30, Infinity, 50, 40, 95, 60] ) ).toEqual( [10, 45, 30, 20, NaN, 40, 30, Infinity, 50, -140, 85, 60] );
    } );

    test( "returns only the given number of points", () => {
        expect( normalizeLatitudes( new Float64Array( [10, 95, 30, 0, 0, 0] ), 1 ).length ).toBe( 3 );
    } );

} );
