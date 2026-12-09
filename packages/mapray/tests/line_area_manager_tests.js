// 線分を地表断片へ分配した結果は createMesh の中でしか作られず、createMesh は
// new Mesh( glenv ) を呼ぶので GL なしでは通せない。そのため、private メンバの
// LineAreaManager (_producer._area_manager) と _divideXOnFlake / _divideYOnFlake を直接呼ぶ。

import MarkerLineEntity from "../dist/es/MarkerLineEntity";
import PathEntity from "../dist/es/PathEntity";
import AltitudeMode from "../dist/es/AltitudeMode";
import GeoMath from "../dist/es/GeoMath";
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

} );
