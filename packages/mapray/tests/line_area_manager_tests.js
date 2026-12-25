// 線分を地表断片へ分配した結果は createMesh の中でしか作られず、createMesh は
// new Mesh( glenv ) を呼ぶので GL なしでは通せない。そのため、private メンバの
// LineAreaManager (_producer._area_manager) と _divideXOnFlake / _divideYOnFlake を直接呼ぶ。

import MarkerLineEntity from "../dist/es/MarkerLineEntity";
import PathEntity from "../dist/es/PathEntity";
import AltitudeMode from "../dist/es/AltitudeMode";
import Entity from "../dist/es/Entity";
import GeoMath from "../dist/es/GeoMath";
import GeoPoint from "../dist/es/GeoPoint";
import AreaUtil from "../dist/es/AreaUtil";
import { DIGITS_ACCUMULATED_RATIO, DIGITS_DEGREES_FROM_RADIANS, DIGITS_GLOBE_SCALE_LENGTH } from "./helpers/numeric";


const Degree = GeoMath.DEGREE;


function newScene()
{
    return {
        glenv: {},
    };
}


function newMarkerLine( points )
{
    const entity = new MarkerLineEntity( newScene() );
    entity.setAltitudeMode( AltitudeMode.CLAMP );
    entity.addPoints( points );
    return entity;
}


function newBakeMarkerLine( points )
{
    const entity = newMarkerLine( points );
    entity.setRenderType( Entity.RenderType.BAKE );
    return entity;
}


function newPath( points, lengths )
{
    const entity = new PathEntity( newScene() );
    entity.setAltitudeMode( AltitudeMode.CLAMP );
    entity.addPoints( points, lengths );
    return entity;
}


function segmentsOf( entity )
{
    return entity._producer._area_manager.getInitialContent();
}


// createMesh の前半 (地表断片の内容 → 垂直・水平グリッド線での分割) と同じ処理を dpow 0 で行う
function piecesOf( entity, area, is_extruded )
{
    const producer = entity._producer;
    const content  = producer._area_manager.getAreaContent( area );
    if ( !Array.isArray( content ) ) {
        return [];
    }
    const msize = 2 / Math.round( Math.pow( 2, area.z ) );
    let trim_line_list = content.map( segment_data => ({ segment_data, start_trim: false, end_trim: false }) );
    trim_line_list = producer._divideXOnFlake( area, msize, 0, trim_line_list, is_extruded );
    trim_line_list = producer._divideYOnFlake( area, msize, 0, trim_line_list, is_extruded );
    return trim_line_list;
}


function xRangeOf( segment )
{
    return [Math.min( segment[0], segment[4] ), Math.max( segment[0], segment[4] )];
}


function allAreas( z )
{
    const size = 1 << z;
    const areas = [];
    for ( let y = 0; y < size; ++y ) {
        for ( let x = 0; x < size; ++x ) {
            areas.push( { z, x, y } );
        }
    }
    return areas;
}


let warn_spy;

beforeEach( () => {
    warn_spy = jest.spyOn( console, "warn" ).mockImplementation( () => {} );
} );

afterEach( () => {
    warn_spy.mockRestore();
} );


describe( "segments beyond the 180° meridian", () => {

    test.each( [
        ["179 to 181",   [179, 10, 0, 181, 10, 0],   [[179, 181], [-181, -179]]],
        ["-179 to -181", [-179, 10, 0, -181, 10, 0], [[181, 179], [-179, -181]]],
    ] )( "a segment from %s yields the original segment and a copy shifted 360° west", ( _label, points, expected ) => {
        const segments = segmentsOf( newMarkerLine( points ) );
        expect( segments.map( s => [s.segment[0] / Degree, s.segment[4] / Degree] ) ).toEqual(
            expected.map( pair => pair.map( x => expect.closeTo( x, DIGITS_DEGREES_FROM_RADIANS ) ) ) );
    } );

    test.each( [
        ["170 to -170",            [170, 10, 0, -170, 20, 0],              [[170, 190], [-190, -170]]],
        ["Tokyo to San Francisco", [139.77, 35.68, 0, -122.42, 37.77, 0], [[139.77, 237.58], [-220.23, -122.42]]],
        ["10 to 350",              [10, 5, 0, 350, 15, 0],                 [[10, -10]]],
        ["10 to 380",              [10, 5, 0, 380, 15, 0],                 [[10, 20]]],
    ] )( "a segment from %s goes through the shorter side in longitude", ( _label, points, expected ) => {
        const segments = segmentsOf( newMarkerLine( points ) );
        expect( segments.map( s => [s.segment[0] / Degree, s.segment[4] / Degree] ) ).toEqual(
            expected.map( pair => pair.map( x => expect.closeTo( x, DIGITS_DEGREES_FROM_RADIANS ) ) ) );
    } );

    test.each( [
        ["170 to -10", [170, 10, 0, -10, 20, 0], [[170, 350], [-190, -10]]],
        ["-10 to 170", [-10, 10, 0, 170, 20, 0], [[-10, 170]]],
    ] )( "a segment from %s, exactly 180° apart in longitude, goes east", ( _label, points, expected ) => {
        const segments = segmentsOf( newMarkerLine( points ) );
        expect( segments.map( s => [s.segment[0] / Degree, s.segment[4] / Degree] ) ).toEqual(
            expected.map( pair => pair.map( x => expect.closeTo( x, DIGITS_DEGREES_FROM_RADIANS ) ) ) );
    } );

    // 近い側を通ると 1 本目が 20°、2 本目が 10° になる
    test( "progress is measured along the shorter side in longitude", () => {
        const segments = segmentsOf( newMarkerLine( [170, 0, 0, -170, 0, 0, -160, 0, 0] ) );
        const first = segments.find( s => s.line_number === 1 && s.x_offset === 0 );
        expect( first.segment[7] ).toBeCloseTo( 2 / 3, DIGITS_ACCUMULATED_RATIO );
    } );

    test( "the total length is measured along the shorter side in longitude", () => {
        const entity = newMarkerLine( [170, 0, 0, -170, 0, 0, -160, 0, 0] );
        segmentsOf( entity );
        expect( entity._producer._area_manager.all_length ).toBeCloseTo( GeoMath.EARTH_RADIUS * 30 * Degree, DIGITS_GLOBE_SCALE_LENGTH );
    } );

    // 経度の差を畳まない線分は、入力の経度をラジアンにした値をそのまま端点に使う (隣の線分と共有する頂点も一致する)
    test.each( [
        ["-101 to -47 to 30",       [-101, 10, 0, -47, 20, 0, 30, 25, 0]],
        ["139.77 to 140.5",         [139.77, 35.68, 0, 140.5, 36.1, 0]],
        ["-179.5 to -10.25 to 160", [-179.5, 5, 0, -10.25, 8, 0, 160, 12, 0]],
    ] )( "a line from %s not crossing 180° keeps the input longitudes exactly", ( _label, points ) => {
        const segments = segmentsOf( newMarkerLine( points ) );
        const expected = [];
        for ( let i = 3; i < points.length; i += 3 ) {
            expected.push( [points[i - 3] * Degree, points[i] * Degree] );
        }
        expect( segments.map( s => [s.segment[0], s.segment[4]] ) ).toEqual( expected );
    } );

    test( "the copy keeps the y, length, progress and line number of the original", () => {
        const [original, copy] = segmentsOf( newPath( [179, 10, 0, 181, 20, 0], [100, 350] ) );
        const rest = s => [s.segment[1], s.segment[2], s.segment[3], s.segment[5], s.segment[6], s.segment[7], s.line_number];
        expect( rest( copy ) ).toEqual( rest( original ) );
    } );

    test.each( [
        ["139 to 140", [139, 35, 0, 140, 36, 0]],
        ["190 to 200", [190, 10, 0, 200, 20, 0]],
    ] )( "a segment from %s is not copied", ( _label, points ) => {
        expect( segmentsOf( newMarkerLine( points ) ).length ).toBe( 1 );
    } );

} );


describe( "length of segments", () => {

    function allLengthOf( points )
    {
        const entity = newMarkerLine( points );
        segmentsOf( entity );
        return entity._producer._area_manager.all_length;
    }

    const cos35 = Math.cos( 35 * Degree );

    test( "an east-west segment at latitude 35° is as long as a north-south segment of the same ground length", () => {
        const east_west   = allLengthOf( [139, 35, 0, 140, 35, 0] );
        const north_south = allLengthOf( [139, 35 - cos35 / 2, 0, 139, 35 + cos35 / 2, 0] );
        expect( east_west ).toBeCloseTo( GeoMath.EARTH_RADIUS * cos35 * Degree, DIGITS_GLOBE_SCALE_LENGTH );
        expect( north_south ).toBeCloseTo( GeoMath.EARTH_RADIUS * cos35 * Degree, DIGITS_GLOBE_SCALE_LENGTH );
    } );

    test( "progress is shared equally by an east-west and a north-south segment of the same ground length", () => {
        const segments = segmentsOf( newMarkerLine( [139, 35, 0, 140, 35, 0, 140, 35 + cos35, 0] ) );
        const first = segments.find( s => s.line_number === 1 );
        expect( first.segment[7] ).toBeCloseTo( 0.5, DIGITS_ACCUMULATED_RATIO );
    } );

    // 単位球メルカトル座標系での中点で分けても全長が変わらないことで、描く経路に沿った長さであることを確かめる
    test( "a diagonal segment is as long as its two halves split at the midpoint in Mercator coordinates", () => {
        const [lon0, lat0, lon1, lat1] = [139, 30, 145, 50];
        const y_mid   = (GeoMath.invGudermannian( lat0 * Degree ) + GeoMath.invGudermannian( lat1 * Degree )) / 2;
        const lat_mid = GeoMath.gudermannian( y_mid ) / Degree;
        const whole = allLengthOf( [lon0, lat0, 0, lon1, lat1, 0] );
        const split = allLengthOf( [lon0, lat0, 0, (lon0 + lon1) / 2, lat_mid, 0, lon1, lat1, 0] );
        expect( split ).toBeCloseTo( whole, DIGITS_GLOBE_SCALE_LENGTH );
    } );

} );


describe( "distribution to surface areas", () => {

    test( "179.9° to 180.1° covers [-180°, -179.9°] in the western hemisphere", () => {
        const entity = newMarkerLine( [179.9, 10, 0, 180.1, 10, 0] );
        const ranges = piecesOf( entity, { z: 1, x: 0, y: 0 }, false ).map( t => xRangeOf( t.segment_data.segment ) );
        expect( ranges.map( r => r.map( x => x / Degree ) ) ).toEqual( [[expect.closeTo( -180, DIGITS_DEGREES_FROM_RADIANS ), expect.closeTo( -179.9, DIGITS_DEGREES_FROM_RADIANS )]] );
    } );

    // 経度を計算で出した子午線沿いの線では、xR が π をごくわずかに超えても y 方向には大きく伸びる
    test( "a north-south segment slightly beyond 180° is drawn in the north-west area", () => {
        const entity = newMarkerLine( [179.99999999999997, -10, 0, 180.00000000000003, 10, 0] );
        const pieces = piecesOf( entity, { z: 1, x: 0, y: 0 }, false );
        expect( pieces.some( t => t.segment_data.x_offset === -2 * Math.PI ) ).toBe( true );
    } );

    // 経度の差を畳んだ後の丸めで xR が π + 4.4e-16 になる
    test( "-359.7° to 180° is not copied", () => {
        expect( segmentsOf( newMarkerLine( [-359.7, 10, 0, 180, 20, 0] ) ).length ).toBe( 1 );
    } );

} );


describe( "trim release in BAKE", () => {

    // 線分 1 の終点 (190°, 0°) は北西の断片の下端上にあるので、水平グリッド線の分割で一度トリムされる
    test( "the copy piece is not trimmed at the true end point beyond 180°", () => {
        const piece = piecesOf( newMarkerLine( [170, 10, 0, 190, 0, 0, 200, 10, 0] ), { z: 1, x: 0, y: 0 }, true )
            .find( t => t.segment_data.line_number === 1 && t.segment_data.x_offset === -2 * Math.PI );
        expect( piece.end_trim ).toBe( false );
    } );

    // 線分 2 の保存形の始点は 180.001° なので、複製の終点 -179.999° とは 360° ずれている
    test( "the next segment of the copy piece starts at the end of the copy", () => {
        const entity = newMarkerLine( [179.999, 10, 0, 180.001, 10, 0, 179.999, 10.001, 0] );
        const piece = piecesOf( entity, { z: 1, x: 0, y: 0 }, true )
            .find( t => t.segment_data.line_number === 1 && t.segment_data.x_offset === -2 * Math.PI && !t.end_trim );
        const [info] = entity._producer.createLineInfoList( [piece] );
        expect( info.next_line_data.slice( 0, 2 ).map( v => v / Degree ) ).toEqual(
            info.line_data.slice( 4, 6 ).map( v => expect.closeTo( v / Degree, DIGITS_DEGREES_FROM_RADIANS ) ) );
    } );

} );


describe( "total length passed to the material", () => {

    // 描画のたびに地表断片の状態を調べてからマテリアルのプロパティを取り出す順序を再現する
    function allDistanceOf( entity )
    {
        const producer = entity._producer;
        producer.getAreaStatus( { z: 0, x: 0, y: 0 } );
        return producer.getMaterialAndProperties( { getRenderTarget: () => undefined } ).properties.all_distance;
    }

    // 赤道上の経度差だけで全長が決まる点列。変更前の全長は 20°
    test.each( [
        ["addPoints",      entity => entity.addPoints( [30, 0, 0] ),         50],
        ["replacePointAt", entity => entity.replacePointAt( 1, [20, 0, 0] ), 40],
        ["removePointAt",  entity => entity.removePointAt( 0 ),              10],
    ] )( "MarkerLineEntity.%s updates the total length", ( _label, change, expected_degrees ) => {
        const entity = newMarkerLine( [0, 0, 0, 10, 0, 0, 0, 0, 0] );
        expect( allDistanceOf( entity ) ).toBeCloseTo( GeoMath.EARTH_RADIUS * 20 * Degree, DIGITS_GLOBE_SCALE_LENGTH );

        change( entity );

        expect( allDistanceOf( entity ) ).toBeCloseTo( GeoMath.EARTH_RADIUS * expected_degrees * Degree, DIGITS_GLOBE_SCALE_LENGTH );
    } );

    test( "PathEntity.addPoints updates the total length", () => {
        const entity = newPath( [0, 0, 0, 10, 0, 0], [0, 10] );
        expect( allDistanceOf( entity ) ).toBeCloseTo( GeoMath.EARTH_RADIUS * 10 * Degree, DIGITS_GLOBE_SCALE_LENGTH );

        entity.addPoints( [30, 0, 0], [30] );

        expect( allDistanceOf( entity ) ).toBeCloseTo( GeoMath.EARTH_RADIUS * 30 * Degree, DIGITS_GLOBE_SCALE_LENGTH );
    } );

} );


describe( "invalid coordinates", () => {

    test.each( [
        ["longitude Infinity",                             [5, 5, 0, Infinity, 10, 0]],
        ["latitude NaN",                                   [5, 5, 0, 10, NaN, 0]],
        ["a longitude difference beyond Number.MAX_VALUE", [-1.7e308, 5, 0, 1.7e308, 10, 0]],
    ] )( "a segment with %s is not drawn", ( _label, points ) => {
        expect( segmentsOf( newMarkerLine( points ) ).length ).toBe( 0 );
    } );

    test( "segments touching a NaN longitude are reported once with their count", () => {
        segmentsOf( newMarkerLine( [5, 5, 0, NaN, 6, 0, 10, 7, 0, 20, 8, 0] ) );
        expect( warn_spy.mock.calls ).toEqual( [[expect.stringContaining( "2 line segment(s)" )]] );
    } );

    test.each( [
        ["in the middle", [0, 0, 0, 1, 0, 0, NaN, 0, 0, 3, 0, 0, 4, 0, 0], [[1, 0, 0.5], [4, 0.5, 1]]],
        ["at the start",  [NaN, 0, 0, 1, 0, 0, 2, 0, 0, 3, 0, 0],          [[2, 0, 0.5], [3, 0.5, 1]]],
        ["at the end",    [0, 0, 0, 1, 0, 0, 2, 0, 0, NaN, 0, 0],          [[1, 0, 0.5], [2, 0.5, 1]]],
    ] )( "a NaN longitude %s gives 0 length to its segments", ( _label, points, expected ) => {
        const entity = newMarkerLine( points );
        const segments = segmentsOf( entity );
        expect( segments.map( s => [s.line_number, s.segment[3], s.segment[7]] ) ).toEqual(
            expected.map( ( [line, p0, p1] ) => [line, expect.closeTo( p0, DIGITS_ACCUMULATED_RATIO ), expect.closeTo( p1, DIGITS_ACCUMULATED_RATIO )] ) );
        expect( entity._producer._area_manager.all_length ).toBeCloseTo( GeoMath.EARTH_RADIUS * 2 * Degree, DIGITS_GLOBE_SCALE_LENGTH );
    } );

    test.each( [
        ["with finite points",         [0, 0, 0, 1, 0, 0, 2, 0, 0],               true,  true],
        ["with NaN in the middle",     [0, 0, 0, 1, 0, 0, NaN, 0, 0, 3, 0, 0, 4, 0, 0], true, true],
        ["with NaN at the start",      [NaN, 0, 0, 1, 0, 0, 2, 0, 0],             false, true],
        ["with NaN next to the start", [0, 0, 0, NaN, 0, 0, 2, 0, 0, 3, 0, 0],    false, true],
        ["with NaN at the end",        [0, 0, 0, 1, 0, 0, NaN, 0, 0],             true,  false],
    ] )( "requested arrows of a BAKE line %s are enabled only at ends whose segment is finite", ( _label, points, start_arrow, end_arrow ) => {
        const entity = newBakeMarkerLine( points );
        entity.setStartArrow( true );
        entity.setEndArrow( true );
        segmentsOf( entity );
        const { properties } = entity._producer.getMaterialAndProperties( { getRenderTarget: () => undefined } );
        expect( [properties.start_arrow, properties.end_arrow] ).toEqual( [start_arrow, end_arrow] );
    } );

    test.each( [
        ["a NaN end point is added",   [0, 0, 0, 1, 0, 0, 2, 0, 0],                         e => e.addPoints( [NaN, 0, 0] ), [true, false], 2],
        ["a NaN end point is removed", [0, 0, 0, 1, 0, 0, 2, 0, 0, NaN, 0, 0],              e => e.removePointAt( 3 ),       [true, true],  2],
    ] )( "the arrows and total length of a BAKE line follow the points after %s", ( _label, points, change, arrows, num_degrees ) => {
        const entity = newBakeMarkerLine( points );
        entity.setStartArrow( true );
        entity.setEndArrow( true );
        const stage = { getRenderTarget: () => undefined };
        segmentsOf( entity );
        entity._producer.getMaterialAndProperties( stage );
        change( entity );
        segmentsOf( entity );
        const { properties } = entity._producer.getMaterialAndProperties( stage );
        expect( [properties.start_arrow, properties.end_arrow] ).toEqual( arrows );
        expect( properties.all_distance ).toBeCloseTo( GeoMath.EARTH_RADIUS * num_degrees * Degree, DIGITS_GLOBE_SCALE_LENGTH );
    } );

    test( "the arrows of a BAKE line stay off when not requested", () => {
        const entity = newBakeMarkerLine( [0, 0, 0, 1, 0, 0, 2, 0, 0] );
        segmentsOf( entity );
        const { properties } = entity._producer.getMaterialAndProperties( { getRenderTarget: () => undefined } );
        expect( [properties.start_arrow, properties.end_arrow] ).toEqual( [false, false] );
    } );

} );


describe( "arc types", () => {

    function withArcType( entity, arc_type )
    {
        entity.setArcType( arc_type );
        return entity;
    }

    const TOKYO_TO_SAN_FRANCISCO = [139.77, 35.68, 0, -122.42, 37.77, 0];

    test( "STRAIGHT and RHUMB give the same segments for 170° to -170°", () => {
        const straight = segmentsOf( withArcType( newMarkerLine( [170, 10, 0, -170, 20, 0] ), Entity.ArcType.STRAIGHT ) );
        const rhumb    = segmentsOf( withArcType( newMarkerLine( [170, 10, 0, -170, 20, 0] ), Entity.ArcType.RHUMB ) );
        expect( rhumb ).toEqual( straight );
    } );

    test( "RHUMB draws 170° to -170° the short way with a copy beyond 180°", () => {
        const segments = segmentsOf( withArcType( newMarkerLine( [170, 10, 0, -170, 20, 0] ), Entity.ArcType.RHUMB ) );
        expect( segments.map( s => xRangeOf( s.segment ).map( x => x / Degree ) ) ).toEqual( [
            [expect.closeTo( 170, DIGITS_DEGREES_FROM_RADIANS ),  expect.closeTo( 190, DIGITS_DEGREES_FROM_RADIANS )],
            [expect.closeTo( -190, DIGITS_DEGREES_FROM_RADIANS ), expect.closeTo( -170, DIGITS_DEGREES_FROM_RADIANS )],
        ] );
    } );

    // メルカトル図法の地図上の直線がそのまま等角航路なので、線分は入力の区間ごとに 1 本 (と 180° を越えた分の複製)
    test( "RHUMB inserts no points", () => {
        const segments = segmentsOf( withArcType( newMarkerLine( [139, 35, 0, 150, 45, 0, 160, 50, 0] ), Entity.ArcType.RHUMB ) );
        expect( segments.map( s => s.line_number ) ).toEqual( [1, 2] );
    } );

    test( "GEODESIC from Tokyo to San Francisco has copies beyond 180°", () => {
        const segments = segmentsOf( withArcType( newMarkerLine( TOKYO_TO_SAN_FRANCISCO ), Entity.ArcType.GEODESIC ) );
        expect( segments.some( s => s.x_offset === -2 * Math.PI ) ).toBe( true );
    } );

    test( "GEODESIC from Tokyo to San Francisco has consecutive line numbers", () => {
        const segments = segmentsOf( withArcType( newMarkerLine( TOKYO_TO_SAN_FRANCISCO ), Entity.ArcType.GEODESIC ) );
        const numbers  = segments.filter( s => s.x_offset === 0 ).map( s => s.line_number );
        expect( numbers ).toEqual( numbers.map( ( _, i ) => i + 1 ) );
    } );

    test( "GEODESIC from Tokyo to San Francisco is drawn eastward", () => {
        const segments = segmentsOf( withArcType( newMarkerLine( TOKYO_TO_SAN_FRANCISCO ), Entity.ArcType.GEODESIC ) );
        expect( segments.every( s => s.segment[4] > s.segment[0] ) ).toBe( true );
    } );

    test( "PathEntity lengths increase along GEODESIC segments", () => {
        const segments = segmentsOf( withArcType( newPath( TOKYO_TO_SAN_FRANCISCO, [100, 1100] ), Entity.ArcType.GEODESIC ) )
            .filter( s => s.x_offset === 0 );
        const lengths = segments.map( s => s.segment[2] ).concat( [segments[segments.length - 1].segment[6]] );
        expect( lengths.slice( 1 ).every( ( l, i ) => l > lengths[i] ) ).toBe( true );
    } );

    test( "PathEntity lengths of GEODESIC segments span the input lengths", () => {
        const segments = segmentsOf( withArcType( newPath( TOKYO_TO_SAN_FRANCISCO, [100, 1100] ), Entity.ArcType.GEODESIC ) );
        const lengths  = segments.flatMap( s => [s.segment[2], s.segment[6]] );
        expect( [Math.min( ...lengths ), Math.max( ...lengths )] ).toEqual( [100, 1100] );
    } );

    // 大円は北極を通るので、メルカトル図法で描ける範囲を外れる点と極の上の点ができる
    test( "GEODESIC over the north pole is distributed to areas without errors", () => {
        const entity = withArcType( newMarkerLine( [-30, 70, 0, 150, 70, 0] ), Entity.ArcType.GEODESIC );
        expect( () => allAreas( 2 ).forEach( area => piecesOf( entity, area, false ) ) ).not.toThrow();
    } );

    test( "GEODESIC over the north pole keeps pieces within the Mercator range", () => {
        const entity = withArcType( newMarkerLine( [-30, 70, 0, 150, 70, 0] ), Entity.ArcType.GEODESIC );
        const ys = allAreas( 2 ).flatMap( area => piecesOf( entity, area, false ) ).flatMap( t => [t.segment_data.segment[1], t.segment_data.segment[5]] );
        expect( [ys.length > 0, ys.every( y => Math.abs( y ) <= Math.PI )] ).toEqual( [true, true] );
    } );

    // 極に触れる線分は描かないが、その線分のもう一方の端は緯度 89° でメルカトル図法の範囲 (y = π, 緯度約 85.05°) の外にある
    test( "GEODESIC over the north pole is drawn up to the edge of the Mercator range on both sides", () => {
        const entity = withArcType( newMarkerLine( [30, 70, 0, 210, 70, 0] ), Entity.ArcType.GEODESIC );
        const top_xs = allAreas( 2 ).flatMap( area => piecesOf( entity, area, false ) )
            .flatMap( t => [[t.segment_data.segment[0], t.segment_data.segment[1]], [t.segment_data.segment[4], t.segment_data.segment[5]]] )
            .filter( ( [_x, y] ) => y === Math.PI )
            .map( ( [x] ) => x / Degree );
        expect( [top_xs.some( x => Math.abs( x - 30 ) < 1e-9 ), top_xs.some( x => Math.abs( x + 150 ) < 1e-9 )] ).toEqual( [true, true] );
    } );

    test.each( [
        ["0 to -180 at 10° N",    [0, 10, 0, -180, 10, 0]],
        ["-180 to -360 at 60° S", [-180, -60, 0, -360, -60, 0]],
    ] )( "GEODESIC from %s has no segment wider than 180°", ( _label, points ) => {
        const segments = segmentsOf( withArcType( newMarkerLine( points ), Entity.ArcType.GEODESIC ) );
        expect( segments.filter( s => Math.abs( s.segment[4] - s.segment[0] ) > Math.PI ) ).toEqual( [] );
    } );

    // STRAIGHT は 1 区間 1 本 (と 180° を越えた側の複製 1 本)、GEODESIC は 1° ごとに分かれる
    // 1e308 と -1e308 の差は Infinity に溢れるので、その区間は描かれず、後ろの区間だけが残る。
    // progress は溢れた区間を含む全長から求まり NaN になるので、座標 (x, y) だけを見る
    test( "GEODESIC draws the segments after one whose longitude difference overflows", () => {
        const segments = segmentsOf( withArcType( newMarkerLine( [1e308, 10, 0, -1e308, 20, 0, 10, 30, 0, 20, 35, 0] ), Entity.ArcType.GEODESIC ) );
        const coordinates = segments.flatMap( s => [s.segment[0], s.segment[1], s.segment[4], s.segment[5]] );
        expect( [segments.length > 0, coordinates.every( Number.isFinite )] ).toEqual( [true, true] );
    } );

    test( "setArcType replaces the content of the areas", () => {
        const entity  = newMarkerLine( TOKYO_TO_SAN_FRANCISCO );
        const manager = entity._producer._area_manager;
        const area    = { z: 0, x: 0, y: 0 };
        const before  = manager.getAreaContent( area ).length;
        entity.setArcType( Entity.ArcType.GEODESIC );
        expect( [before, manager.getAreaContent( area ).length > before] ).toEqual( [2, true] );
    } );

    // 矢印の長さの比に使う全長は、プロパティに入れて保持している
    test( "setArcType updates the total length passed to the material", () => {
        const entity   = newMarkerLine( TOKYO_TO_SAN_FRANCISCO );
        const producer = entity._producer;
        const stage    = { getRenderTarget: () => "SCENE" };
        producer.getAreaStatus( { z: 0, x: 0, y: 0 } );
        const before = producer.getMaterialAndProperties( stage ).properties.all_distance;
        entity.setArcType( Entity.ArcType.GEODESIC );
        producer.getAreaStatus( { z: 0, x: 0, y: 0 } );
        const after = producer.getMaterialAndProperties( stage ).properties.all_distance;
        // 大円は北へふくらむので、細分した点の間を等角航路で測る全長は STRAIGHT と変わる
        expect( [after, after !== before] ).toEqual( [producer._area_manager.all_length, true] );
    } );

} );


describe( "dash attributes of BAKE prisms", () => {

    const PRISM_VERTICES = 24;

    /** a_position から a_line_side までの要素数 */
    const PRISM_BASE_SIZE = 21;

    const ELEVATION = 30;

    const POINTS = [170, 10, 0, -170, 20, 0, -160, 25, 0];

    const AREAS = [ { z: 1, x: 1, y: 0 }, { z: 1, x: 0, y: 0 } ];

    // LinePrismer は DEM を引くので、頂点の値を問わないプリズムの情報で置き換える
    function fakePrismer( num_prisms )
    {
        const v = () => GeoMath.createVector3( [ 1, 2, 3 ] );
        const vert_data = [];
        for ( let i = 0; i < num_prisms; ++i ) {
            vert_data.push( {
                start_top: v(), end_top: v(), start_bottom: v(), end_bottom: v(),
                start_center: v(), end_center: v(),
                start_normal: v(), end_normal: v(), right_normal: v(),
                start_dist: 0, end_dist: 1,
                start_length: 10 * i, end_length: 10 * i + 5,
            } );
        }
        return { num_points: num_prisms + 1, vert_data };
    }

    function bake( entity, dash )
    {
        entity.scene.viewer = { getElevation: () => ELEVATION };
        entity.setRenderType( Entity.RenderType.BAKE );
        if ( dash ) entity.setDash( dash );
        return entity;
    }

    /**
     * 地表断片 area のプリズムの頂点を作り、プリズムごとに破線の頂点属性 [start(3), end(3), range(2)] を 24 頂点分返す
     */
    function prismsOf( entity, area )
    {
        const producer = entity._producer;
        const pieces = piecesOf( entity, area, true );
        const dash_indices = producer._prepareDashIndices( pieces );
        const vertices = producer._createVerticesForPrism( area, null, fakePrismer( pieces.length ), entity.attribute_info, pieces, dash_indices );
        const vertex_size = vertices.length / (PRISM_VERTICES * pieces.length);
        const dash_offset = vertex_size - 8;
        const prisms = pieces.map( ( piece, i ) => ( {
            piece,
            dash_index: dash_indices?.[i],
            values: Array.from( { length: PRISM_VERTICES }, ( _, k ) => {
                const at = (PRISM_VERTICES * i + k) * vertex_size + dash_offset;
                return Array.from( vertices.subarray( at, at + 8 ) );
            } ),
        } ) );
        return { vertex_size, vertices, prisms };
    }

    function modelPoint( area, lon, lat )
    {
        const center = AreaUtil.getCenter( area, GeoMath.createVector3() );
        const gocs = new GeoPoint( lon, lat, 0 ).getAsGocs( GeoMath.createVector3() );
        return Array.from( new Float32Array( [0, 1, 2].map( i => gocs[i] - center[i] ) ) );
    }

    test.each( [
        ["MarkerLineEntity", () => newMarkerLine( POINTS ), PRISM_BASE_SIZE + 8],
        ["PathEntity",       () => newPath( POINTS, [0, 50, 100] ), PRISM_BASE_SIZE + 2 + 8],
    ] )( "every vertex of a %s prism has the ends of its piece and the range of the prism in the piece", ( _label, create, expected_size ) => {
        const entity = bake( create(), [ 4, 2 ] );
        for ( const area of AREAS ) {
            const { vertex_size, prisms } = prismsOf( entity, area );
            expect( vertex_size ).toBe( expected_size );
            for ( const { piece, dash_index, values } of prisms ) {
                expect( dash_index ).toBe( piece.segment_data.line_number - 1 );
                const start = modelPoint( area, POINTS[3 * dash_index], POINTS[3 * dash_index + 1] );
                const end   = modelPoint( area, POINTS[3 * dash_index + 3], POINTS[3 * dash_index + 4] );
                for ( const value of values ) {
                    expect( value ).toEqual( values[0] );
                }
                expect( values[0].slice( 0, 3 ).map( ( v, i ) => v - start[i] ) ).toEqual( [ 0, 0, 0 ].map( () => expect.closeTo( 0, 2 ) ) );
                expect( values[0].slice( 3, 6 ).map( ( v, i ) => v - end[i] ) ).toEqual( [ 0, 0, 0 ].map( () => expect.closeTo( 0, 2 ) ) );
            }
        }
    } );

    test( "the ranges of the prisms of a piece cut at the antimeridian join without a gap", () => {
        const entity = bake( newMarkerLine( POINTS ), [ 4, 2 ] );
        const ranges = AREAS.flatMap( area => prismsOf( entity, area ).prisms )
            .map( ( { dash_index, values } ) => [ dash_index, values[0][6], values[0][7] ] );
        // 180° を越えた複製のプリズムも、元の線分と同じピースを持つ
        expect( ranges.filter( ( [ index ] ) => index === 0 ).sort( ( a, b ) => a[1] - b[1] ) )
            .toEqual( [ [ 0, 0, expect.closeTo( 0.5, 6 ) ], [ 0, expect.closeTo( 0.5, 6 ), 1 ] ] );
        expect( ranges.filter( ( [ index ] ) => index === 1 ) ).toEqual( [ [ 1, 0, 1 ] ] );
    } );

    test( "a PathEntity prism keeps its lengths before the dash attributes", () => {
        const entity = bake( newPath( POINTS, [0, 50, 100] ), [ 4, 2 ] );
        const { vertex_size, vertices } = prismsOf( entity, AREAS[0] );
        expect( Array.from( vertices.subarray( PRISM_BASE_SIZE, PRISM_BASE_SIZE + 2 ) ) ).toEqual( [ 0, 5 ] );
        expect( Array.from( vertices.subarray( vertex_size + PRISM_BASE_SIZE, vertex_size + PRISM_BASE_SIZE + 2 ) ) ).toEqual( [ 0, 5 ] );
    } );

    test( "a solid BAKE prism has no dash attributes", () => {
        const entity = bake( newMarkerLine( POINTS ) );
        const { vertex_size, prisms } = prismsOf( entity, AREAS[0] );
        expect( vertex_size ).toBe( PRISM_BASE_SIZE );
        expect( prisms[0].dash_index ).toBeUndefined();
    } );

} );
