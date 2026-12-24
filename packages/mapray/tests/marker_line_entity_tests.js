import MarkerLineEntity from "../dist/es/MarkerLineEntity";
import AltitudeMode from "../dist/es/AltitudeMode";
import Entity from "../dist/es/Entity";
import GeoMath from "../dist/es/GeoMath";
import LineMaterial from "../dist/es/LineMaterial";
import { createGLStub } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub } from "./mocks/glenv-stub.js";
import { DIGITS_COMPUTED_DEGREES, DIGITS_GLOBE_SCALE_LENGTH } from "./helpers/numeric";
import { withLogger, collectLogs } from "./helpers/logs";


function newScene()
{
    // Minimal fake Scene sufficient for the buffer-op surface of
    // MarkerLineEntity / AbstractLineEntity. The producer is created during
    // construction and uses `entity.scene.glenv` plus
    // `entity.scene[<material-key>]` as a cache. We only need plain objects.
    return {
        glenv: {},
    };
}


test( "MarkerLineEntity.num_points starts at zero", () => {
    const entity = new MarkerLineEntity( newScene() );
    expect( entity.num_points ).toBe( 0 );
} );


test( "MarkerLineEntity.addPoints stores points in order", () => {
    const entity = new MarkerLineEntity( newScene() );
    entity.addPoints( [
        139.7, 35.6, 0,
        139.8, 35.7, 10,
        139.9, 35.8, 20,
    ] );
    expect( entity.num_points ).toBe( 3 );
    expect( entity.getPointAt( 0 ) ).toEqual( [ 139.7, 35.6, 0 ] );
    expect( entity.getPointAt( 1 ) ).toEqual( [ 139.8, 35.7, 10 ] );
    expect( entity.getPointAt( 2 ) ).toEqual( [ 139.9, 35.8, 20 ] );
} );


test( "MarkerLineEntity.getPointAt supports negative indices", () => {
    const entity = new MarkerLineEntity( newScene() );
    entity.addPoints( [
        139.7, 35.6, 0,
        139.8, 35.7, 10,
        139.9, 35.8, 20,
    ] );
    expect( entity.getPointAt( -1 ) ).toEqual( [ 139.9, 35.8, 20 ] );
    expect( entity.getPointAt( -3 ) ).toEqual( [ 139.7, 35.6, 0 ] );
} );


test( "MarkerLineEntity.removePointAt removes one point", () => {
    const entity = new MarkerLineEntity( newScene() );
    entity.addPoints( [
        139.7, 35.6, 0,
        139.8, 35.7, 10,
        139.9, 35.8, 20,
    ] );
    entity.removePointAt( 1 );
    expect( entity.num_points ).toBe( 2 );
    expect( entity.getPointAt( 0 ) ).toEqual( [ 139.7, 35.6, 0 ] );
    expect( entity.getPointAt( 1 ) ).toEqual( [ 139.9, 35.8, 20 ] );
} );


test( "MarkerLineEntity.removePointAt with -1 removes last point", () => {
    const entity = new MarkerLineEntity( newScene() );
    entity.addPoints( [
        139.7, 35.6, 0,
        139.8, 35.7, 10,
    ] );
    entity.removePointAt( -1 );
    expect( entity.num_points ).toBe( 1 );
    expect( entity.getPointAt( 0 ) ).toEqual( [ 139.7, 35.6, 0 ] );
} );


test( "MarkerLineEntity.removePointAt throws on out-of-range index", () => {
    const entity = new MarkerLineEntity( newScene() );
    entity.addPoints( [ 139.7, 35.6, 0 ] );
    expect( () => entity.removePointAt( 5 ) ).toThrow();
    expect( () => entity.removePointAt( -5 ) ).toThrow();
} );


test( "MarkerLineEntity.removeAllPoints empties the buffer", () => {
    const entity = new MarkerLineEntity( newScene() );
    entity.addPoints( [
        139.7, 35.6, 0,
        139.8, 35.7, 10,
    ] );
    entity.removeAllPoints();
    expect( entity.num_points ).toBe( 0 );
} );


test( "MarkerLineEntity.setAltitudeMode does not notify when the mode is unchanged", () => {
    const entity = new MarkerLineEntity( newScene() );
    const spy = jest.spyOn( entity, "onChangeAltitudeMode" );

    entity.setAltitudeMode( AltitudeMode.ABSOLUTE );

    expect( spy ).not.toHaveBeenCalled();
} );


test( "MarkerLineEntity.setAltitudeMode notifies the previous mode once when the mode changes", () => {
    const entity = new MarkerLineEntity( newScene() );
    const spy = jest.spyOn( entity, "onChangeAltitudeMode" );

    entity.setAltitudeMode( AltitudeMode.CLAMP );

    expect( entity.altitude_mode ).toBe( AltitudeMode.CLAMP );
    expect( spy ).toHaveBeenCalledTimes( 1 );
    expect( spy ).toHaveBeenCalledWith( AltitudeMode.ABSOLUTE );
} );


test.each( [
    [ "setStartArrow", "start_arrow" ],
    [ "setEndArrow",   "end_arrow" ],
] )( "MarkerLineEntity.%s updates %s and notifies the producer once", ( method, property ) => {
    const entity = new MarkerLineEntity( newScene() );
    const spy = jest.spyOn( entity._producer, "onChangeProperty" );

    entity[method]( true );

    expect( entity[property] ).toBe( true );
    expect( spy ).toHaveBeenCalledTimes( 1 );
} );


test( "MarkerLineEntity reports NORMAL render type outside the clamp mode", () => {
    const entity = new MarkerLineEntity( newScene() );

    entity.setRenderType( Entity.RenderType.BAKE );

    expect( entity.render_type ).toBe( Entity.RenderType.NORMAL );
} );


test( "MarkerLineEntity.setRenderType does not notify the producer when the type is unchanged", () => {
    const entity = new MarkerLineEntity( newScene() );
    entity.setAltitudeMode( AltitudeMode.CLAMP );
    const points = jest.spyOn( entity._producer, "onChangePoints" );
    const property = jest.spyOn( entity._producer, "onChangeProperty" );

    entity.setRenderType( Entity.RenderType.NORMAL );

    expect( points ).not.toHaveBeenCalled();
    expect( property ).not.toHaveBeenCalled();
} );


test( "MarkerLineEntity.setRenderType notifies the producer once when the type changes", () => {
    const entity = new MarkerLineEntity( newScene() );
    entity.setAltitudeMode( AltitudeMode.CLAMP );
    const points = jest.spyOn( entity._producer, "onChangePoints" );
    const property = jest.spyOn( entity._producer, "onChangeProperty" );

    entity.setRenderType( Entity.RenderType.BAKE );

    expect( entity.render_type ).toBe( Entity.RenderType.BAKE );
    expect( points ).toHaveBeenCalledTimes( 1 );
    expect( property ).toHaveBeenCalledTimes( 1 );
} );


test( "MarkerLineEntity.setBakeTarget notifies the producer", () => {
    const entity = new MarkerLineEntity( newScene() );
    const spy = jest.spyOn( entity._producer, "onChangeProperty" );

    entity.setBakeTarget( Entity.BakeTarget.GROUND );

    expect( entity.bake_target ).toBe( Entity.BakeTarget.GROUND );
    expect( spy ).toHaveBeenCalledTimes( 1 );
} );


describe( "arc types", () => {

    // 緯度 10° の 2 点 (経度差 40°) を結ぶ大円は約 39.4° なので、1° 間隔で 40 等分される
    const POINTS_40 = [100, 10, 30, 140, 10, 40];

    function newLine( points, arc_type )
    {
        const entity = new MarkerLineEntity( newScene() );
        entity.addPoints( points );
        entity.setArcType( arc_type );
        return entity;
    }


    // EntityRegion は登録した点を返す API を持たないので、private の _point_array と _num_points を読む
    function regionLongitudesOf( entity )
    {
        const [region] = entity._producer.createRegions();
        return Array.from( { length: region._num_points }, ( _, i ) => region._point_array[2 * i] );
    }


    test( "arc_type defaults to STRAIGHT", () => {
        expect( new MarkerLineEntity( newScene() ).arc_type ).toBe( Entity.ArcType.STRAIGHT );
    } );

    test( "the arc type values are the strings of the design", () => {
        expect( Object.values( Entity.ArcType ) ).toEqual( ["straight", "geodesic", "rhumb"] );
    } );

    test.each( [
        ["GEODESIC", Entity.ArcType.GEODESIC],
        ["RHUMB",    Entity.ArcType.RHUMB],
        ["STRAIGHT", Entity.ArcType.STRAIGHT],
    ] )( "setArcType stores %s", ( _label, value ) => {
        const entity = new MarkerLineEntity( newScene() );
        entity.setArcType( Entity.ArcType.RHUMB );
        entity.setArcType( value );
        expect( entity.arc_type ).toBe( value );
    } );

    test.each( [
        ["an unknown string", "great_circle"],
        ["undefined",         undefined],
        ["null",              null],
        ["a number",          42],
    ] )( "setArcType with %s throws a RangeError and keeps the previous value", ( _label, value ) => {
        const entity = new MarkerLineEntity( newScene() );
        entity.setArcType( Entity.ArcType.GEODESIC );
        expect( () => entity.setArcType( value ) ).toThrow( RangeError );
        expect( entity.arc_type ).toBe( Entity.ArcType.GEODESIC );
    } );

    // altitude_mode を変えると producer を作り直し、CLAMP をまたぐと producer の種類も変わるので、CLAMP へ入るときと出るときの両方で見る
    test( "arc_type survives changes of altitude_mode to and from CLAMP", () => {
        const entity = newLine( POINTS_40, Entity.ArcType.RHUMB );
        const arc_types = [AltitudeMode.CLAMP, AltitudeMode.RELATIVE].map( mode => {
            entity.setAltitudeMode( mode );
            return entity.arc_type;
        } );
        expect( arc_types ).toEqual( [Entity.ArcType.RHUMB, Entity.ArcType.RHUMB] );
    } );

    test( "num_points counts only the input vertices with GEODESIC", () => {
        expect( newLine( POINTS_40, Entity.ArcType.GEODESIC ).num_points ).toBe( 2 );
    } );

    test( "getPointAt returns the input vertices with GEODESIC", () => {
        const entity = newLine( POINTS_40, Entity.ArcType.GEODESIC );
        expect( [entity.getPointAt( 0 ), entity.getPointAt( 1 )] ).toEqual( [[100, 10, 30], [140, 10, 40]] );
    } );

    test( "the drawn line with STRAIGHT is the input arrays themselves", () => {
        const entity = newLine( POINTS_40, Entity.ArcType.STRAIGHT );
        const line   = entity.createSubdividedLine( entity.getPointArray() );
        expect( [line.points === entity.getPointArray(), line.num_points, line.attributes] ).toEqual( [true, 2, undefined] );
    } );

    test( "the drawn line of RHUMB on CLAMP is the input arrays themselves", () => {
        const entity = newLine( POINTS_40, Entity.ArcType.RHUMB );
        entity.setAltitudeMode( AltitudeMode.CLAMP );
        expect( entity.createSubdividedLine( entity.getPointArray() ).points === entity.getPointArray() ).toBe( true );
    } );

    test.each( [
        ["STRAIGHT", Entity.ArcType.STRAIGHT, AltitudeMode.ABSOLUTE],
        ["RHUMB on CLAMP", Entity.ArcType.RHUMB, AltitudeMode.CLAMP],
    ] )( "the drawn line with %s puts a latitude beyond 90° over the pole", ( _label, arc_type, altitude_mode ) => {
        const entity = newLine( [10, 95, 30, 20, 80, 40], arc_type );
        entity.setAltitudeMode( altitude_mode );
        expect( Array.from( entity.createSubdividedLine( entity.getPointArray() ).points.subarray( 0, 6 ) ) ).toEqual( [-170, 85, 30, 20, 80, 40] );
    } );

    test( "getPointAt returns a latitude beyond 90° as given", () => {
        expect( newLine( [10, 95, 30, 20, 80, 40], Entity.ArcType.GEODESIC ).getPointAt( 0 ) ).toEqual( [10, 95, 30] );
    } );

    // 緯度 60° の 2 点 (経度差 90°) を結ぶ大円の最高緯度は atan( tan 60° / cos 45° ) ≈ 67.7923°
    test( "getBounds with GEODESIC includes the bulge of the great circle", () => {
        const entity = newLine( [10, 60, 30, 100, 60, 40], Entity.ArcType.GEODESIC );
        expect( entity.getBounds().getNorthEast().latitude ).toBeGreaterThan( 67.78 );
    } );

    test( "getBounds with STRAIGHT is the bounds of the input vertices", () => {
        const entity = newLine( [10, 60, 30, 100, 61, 40], Entity.ArcType.STRAIGHT );
        const bounds = entity.getBounds();
        expect( [bounds.getSouthWest().latitude, bounds.getNorthEast().latitude] ).toEqual( [60, 61] );
    } );

    test( "the regions with GEODESIC include the inserted points", () => {
        expect( regionLongitudesOf( newLine( POINTS_40, Entity.ArcType.GEODESIC ) ).length ).toBe( 41 );
    } );

    test( "setArcType replaces the cached line", () => {
        const entity = newLine( POINTS_40, Entity.ArcType.GEODESIC );
        regionLongitudesOf( entity );
        entity.setArcType( Entity.ArcType.STRAIGHT );
        expect( regionLongitudesOf( entity ) ).toEqual( [100, 140] );
    } );

    // 140° → 150° は約 9.85° なので 10 等分
    test( "addPoints replaces the cached line", () => {
        const entity = newLine( POINTS_40, Entity.ArcType.GEODESIC );
        regionLongitudesOf( entity );
        entity.addPoints( [150, 10, 50] );
        const lons = regionLongitudesOf( entity );
        expect( [lons.length, lons[lons.length - 1]] ).toEqual( [51, 150] );
    } );

    // 100° → 120° は約 19.7° なので 20 等分
    test( "replacePointAt replaces the cached line", () => {
        const entity = newLine( POINTS_40, Entity.ArcType.GEODESIC );
        regionLongitudesOf( entity );
        entity.replacePointAt( 1, [120, 10, 50] );
        const lons = regionLongitudesOf( entity );
        expect( [lons.length, lons[0], lons[10], lons[20]] ).toEqual( [21, 100, expect.closeTo( 110, DIGITS_COMPUTED_DEGREES ), 120] );
    } );

    test( "removePointAt replaces the cached line", () => {
        const entity = newLine( [...POINTS_40, 150, 10, 50], Entity.ArcType.GEODESIC );
        regionLongitudesOf( entity );
        entity.removePointAt( 0 );
        const lons = regionLongitudesOf( entity );
        expect( [lons.length, lons[0], lons[10]] ).toEqual( [11, 140, 150] );
    } );

    // _updatePrimitive は new Mesh( glenv ) を呼ぶので GL なしでは通せない。そのため、その中で使う
    // _getAbsoluteLine と _createIndices を直接呼ぶ
    test( "RELATIVE samples the elevation at every inserted point", () => {
        const getElevations = jest.fn( ( num_points, _src, _src_offset, _src_stride, dst, dst_offset, dst_stride ) => {
            for ( let i = 0; i < num_points; ++i ) {
                dst[dst_offset + i * dst_stride] = 1000 + i;
            }
            return dst;
        } );
        const entity = new MarkerLineEntity( { glenv: {}, viewer: { getElevations } } );
        entity.setAltitudeMode( AltitudeMode.RELATIVE );
        entity.addPoints( [100, 10, 30, 140, 10, 70] );
        entity.setArcType( Entity.ArcType.GEODESIC );
        const flat = entity._producer._getAbsoluteLine().points;
        // 40 等分なので、相対高度は 30 から 1 m ずつ増える
        expect( [
            getElevations.mock.calls.map( call => call[0] ),
            Array.from( { length: 41 }, ( _, i ) => flat[3 * i + 2] ),
        ] ).toEqual( [
            [41],
            Array.from( { length: 41 }, ( _, i ) => 1030 + 2 * i ),
        ] );
    } );

    test( "a lifted RELATIVE line samples the elevation only at the vertices and puts the arc on them", () => {
        // 経度の 2 乗で変わる地形。分割した点ごとに標高を足すと弧がこの形に歪む
        const getElevations = jest.fn( ( num_points, src, src_offset, src_stride, dst, dst_offset, dst_stride ) => {
            for ( let i = 0; i < num_points; ++i ) {
                const d = src[src_offset + i * src_stride] - 100;
                dst[dst_offset + i * dst_stride] = d * d;
            }
            return dst;
        } );
        const entity = new MarkerLineEntity( { glenv: {}, viewer: { getElevations } } );
        entity.setAltitudeMode( AltitudeMode.RELATIVE );
        entity.addPoints( [100, 0, 30, 140, 0, 70] );
        entity.setArcType( Entity.ArcType.GEODESIC );
        entity.setArcHeightRatio( 0.5 );
        const relative = entity.createSubdividedLine( entity.getPointArray() );
        const absolute = entity._producer._getAbsoluteLine();
        const n = relative.num_points;
        // 赤道の大円なので区間の中の位置は経度に比例し、両端の標高 0 m と 1600 m を線形補間した分だけ上がる
        expect( [
            getElevations.mock.calls.map( call => call[0] ),
            absolute.num_points,
            Array.from( { length: n }, ( _, i ) => absolute.points[3 * i] ),
            Array.from( { length: n }, ( _, i ) => absolute.points[3 * i + 2] - relative.points[3 * i + 2] ),
        ] ).toEqual( [
            [2],
            n,
            Array.from( { length: n }, ( _, i ) => relative.points[3 * i] ),
            Array.from( { length: n }, ( _, i ) => expect.closeTo( 40 * (relative.points[3 * i] - 100), DIGITS_GLOBE_SCALE_LENGTH ) ),
        ] );
        expect( n ).toBeGreaterThan( 2 );
    } );

    test( "a lifted RELATIVE line takes its regions only from the vertices", () => {
        const lifted = newLine( POINTS_40, Entity.ArcType.GEODESIC );
        lifted.setArcHeightRatio( 0.5 );
        const relative = newLine( POINTS_40, Entity.ArcType.GEODESIC );
        relative.setAltitudeMode( AltitudeMode.RELATIVE );
        relative.setArcHeightRatio( 0.5 );
        expect( [regionLongitudesOf( lifted ).length > 2, regionLongitudesOf( relative )] ).toEqual( [true, [100, 140]] );
    } );

    test( "_createIndices makes two triangles for every drawn segment", () => {
        const entity = newLine( POINTS_40, Entity.ArcType.GEODESIC );
        expect( entity._producer._createIndices( 5 ).length ).toBe( 24 );
    } );
} );


describe( "arc height", () => {

    // 赤道の 40° の区間。倍率 1 の断面の弧は半円なので、持ち上げると 2.5° ずつ向きを変えて 72 等分
    const EQUATOR_40 = [100, 0, 1000, 140, 0, 1000];
    // 倍率 1 の STRAIGHT の頂上は、弦の中点の高度に、高度 0 の両端を結ぶ弦の長さ 2 R sin 20° の半分を足した高さ
    const STRAIGHT_TOP_40 = (GeoMath.EARTH_RADIUS + 1000) * Math.cos( 20 * GeoMath.DEGREE ) - GeoMath.EARTH_RADIUS +
                            GeoMath.EARTH_RADIUS * Math.sin( 20 * GeoMath.DEGREE );

    function newArc( height_ratio, arc_type = Entity.ArcType.STRAIGHT )
    {
        const entity = new MarkerLineEntity( { ...newScene(), viewer: withLogger() } );
        entity.addPoints( EQUATOR_40 );
        entity.setArcType( arc_type );
        entity.setArcHeightRatio( height_ratio );
        return entity;
    }


    test( "arc_height_ratio defaults to 0", () => {
        const entity = new MarkerLineEntity( newScene() );
        expect( entity.arc_height_ratio ).toBe( 0 );
    } );

    test.each( [0, 0.5, 10, 100, -1, NaN, Infinity] )( "setArcHeightRatio stores %d", ( value ) => {
        const entity = newArc( 2 );
        const logs = collectLogs( entity.scene.viewer );
        entity.setArcHeightRatio( value );
        expect( [entity.arc_height_ratio, logs.length] ).toEqual( [value, 0] );
    } );

    test.each( [
        ["NaN",       NaN],
        ["Infinity",  Infinity],
        ["1e39",      1e39],
    ] )( "arc_height_ratio %s draws the input vertices and logs once", ( _label, value ) => {
        const entity = newArc( value );
        const logs = collectLogs( entity.scene.viewer );
        const line = entity.createSubdividedLine( entity.getPointArray() );
        entity.createSubdividedLine( entity.getPointArray() );
        expect( [line.points, logs.map( item => [item.code, item.level, item.source, item.feature, item.target] )] ).toEqual( [
            entity.getPointArray(), [["invalid_value", "warning", "entity", "AbstractLineEntity.setArcHeightRatio()", entity]],
        ] );
    } );

    test.each( [
        ["-1",         -1],
        ["-Infinity",  -Infinity],
    ] )( "arc_height_ratio %s draws the input vertices without lifting and logs once", ( label, value ) => {
        const entity = newArc( value );
        const logs = collectLogs( entity.scene.viewer );
        const line = entity.createSubdividedLine( entity.getPointArray() );
        entity.createSubdividedLine( entity.getPointArray() );
        expect( [line.points, logs.map( item => [item.code, item.level, item.source, item.feature, item.target, item.message] )] ).toEqual( [
            entity.getPointArray(), [["invalid_value", "warning", "entity", "AbstractLineEntity.setArcHeightRatio()", entity,
                "the arc height ratio is " + label + ", which is negative; 0 is used instead"]],
        ] );
    } );

    test( "a negative arc_height_ratio that becomes drawable and then negative again is logged again", () => {
        const entity = newArc( -1 );
        const logs = collectLogs( entity.scene.viewer );
        entity.createSubdividedLine( entity.getPointArray() );
        entity.setArcHeightRatio( 1 );
        entity.createSubdividedLine( entity.getPointArray() );
        entity.setArcHeightRatio( -2 );
        entity.createSubdividedLine( entity.getPointArray() );
        expect( logs ).toHaveLength( 2 );
    } );

    test( "a negative arc_height_ratio on CLAMP is not logged", () => {
        const entity = newArc( -1 );
        entity.setAltitudeMode( AltitudeMode.CLAMP );
        const logs = collectLogs( entity.scene.viewer );
        entity.createSubdividedLine( entity.getPointArray() );
        expect( logs ).toHaveLength( 0 );
    } );

    test( "arc_height_ratio that becomes drawable and then undrawable again is logged again", () => {
        const entity = newArc( NaN );
        const logs = collectLogs( entity.scene.viewer );
        entity.createSubdividedLine( entity.getPointArray() );
        entity.setArcHeightRatio( 1 );
        entity.createSubdividedLine( entity.getPointArray() );
        entity.setArcHeightRatio( NaN );
        entity.createSubdividedLine( entity.getPointArray() );
        expect( logs ).toHaveLength( 2 );
    } );

    test( "arc_height_ratio NaN on CLAMP is not logged", () => {
        const entity = newArc( NaN );
        entity.setAltitudeMode( AltitudeMode.CLAMP );
        const logs = collectLogs( entity.scene.viewer );
        entity.createSubdividedLine( entity.getPointArray() );
        expect( logs ).toHaveLength( 0 );
    } );

    test( "STRAIGHT with arc_height_ratio 0 draws the input vertices", () => {
        const entity = newArc( 0 );
        expect( entity.createSubdividedLine( entity.getPointArray() ).points ).toBe( entity.getPointArray() );
    } );

    test( "STRAIGHT with a positive arc_height_ratio lifts the straight line in 72 divisions", () => {
        const entity = newArc( 1 );
        const line = entity.createSubdividedLine( entity.getPointArray() );
        expect( [line.num_points, line.points[3 * 36], line.points[3 * 36 + 2]] ).toEqual( [
            73, expect.closeTo( 120, DIGITS_COMPUTED_DEGREES ), expect.closeTo( STRAIGHT_TOP_40, DIGITS_GLOBE_SCALE_LENGTH ),
        ] );
    } );

    // 半円を 72 等分すると隣り合う点の経度の差は 1° より小さいので、1° 間隔の制限は効かない
    test( "GEODESIC with a positive arc_height_ratio lifts the segment", () => {
        const entity = newArc( 1, Entity.ArcType.GEODESIC );
        expect( entity.createSubdividedLine( entity.getPointArray() ).num_points ).toBe( 73 );
    } );

    test( "num_points and getPointAt keep the input vertices while lifted", () => {
        const entity = newArc( 1 );
        expect( [entity.num_points, entity.getPointAt( 1 )] ).toEqual( [2, [140, 0, 1000]] );
    } );

    test( "getBounds includes the top of the arc", () => {
        expect( newArc( 1 ).getBounds().getNorthEast().altitude ).toBeCloseTo( STRAIGHT_TOP_40, DIGITS_GLOBE_SCALE_LENGTH );
    } );

    test( "CLAMP RHUMB with a positive arc_height_ratio draws the input vertices", () => {
        const entity = newArc( 1, Entity.ArcType.RHUMB );
        entity.setAltitudeMode( AltitudeMode.CLAMP );
        expect( entity.createSubdividedLine( entity.getPointArray() ).points ).toBe( entity.getPointArray() );
    } );

    test( "CLAMP does not lift the line", () => {
        const entity = newArc( 1 );
        entity.setAltitudeMode( AltitudeMode.CLAMP );
        expect( entity.createSubdividedLine( entity.getPointArray() ).num_points ).toBe( 2 );
    } );

    // 地表断片の領域を問い合わせると、CLAMP の線の点列が作られる
    function drawClamp( entity )
    {
        entity._producer.getAreaStatus( { z: 0, x: 0, y: 0 } );
    }

    const CLAMP_LIFT_LOG = ["unsupported_feature", "warning", "entity", "AbstractLineEntity.setArcHeightRatio()",
                            "the arc height ratio is 2, but lines with AltitudeMode.CLAMP cannot be lifted; drawn without the lift"];

    function summarize( logs, entity )
    {
        return logs.map( item => [item.code, item.level, item.source, item.feature, item.message, item.target === entity] );
    }

    test.each( [
        ["arc_height_ratio then CLAMP", e => { e.setArcHeightRatio( 2 ); e.setAltitudeMode( AltitudeMode.CLAMP ); }],
        ["CLAMP then arc_height_ratio", e => { e.setAltitudeMode( AltitudeMode.CLAMP ); drawClamp( e ); e.setArcHeightRatio( 2 ); }],
    ] )( "a positive arc_height_ratio on CLAMP is logged once when drawn (%s)", ( _label, change ) => {
        const entity = newArc( 0 );
        const logs = collectLogs( entity.scene.viewer );
        change( entity );
        const stored = [entity.arc_height_ratio, logs.length];
        drawClamp( entity );
        drawClamp( entity );
        entity.createSubdividedLine( entity.getPointArray() );
        expect( [stored, summarize( logs, entity )] ).toEqual( [[2, 0], [[...CLAMP_LIFT_LOG, true]]] );
    } );

    test( "arc_height_ratio 0 on CLAMP is not logged", () => {
        const entity = newArc( 0 );
        entity.setAltitudeMode( AltitudeMode.CLAMP );
        const logs = collectLogs( entity.scene.viewer );
        drawClamp( entity );
        expect( logs ).toHaveLength( 0 );
    } );

    test( "a positive arc_height_ratio is not logged as ignored when not CLAMP", () => {
        const entity = newArc( 2 );
        const logs = collectLogs( entity.scene.viewer );
        entity.createSubdividedLine( entity.getPointArray() );
        expect( logs ).toHaveLength( 0 );
    } );

    test.each( [
        ["arc_height_ratio 0", e => e.setArcHeightRatio( 0 ), e => e.setArcHeightRatio( 2 )],
        ["ABSOLUTE",           e => e.setAltitudeMode( AltitudeMode.ABSOLUTE ), e => e.setAltitudeMode( AltitudeMode.CLAMP )],
    ] )( "a positive arc_height_ratio on CLAMP is logged again after leaving it with %s", ( _label, leave, reenter ) => {
        const entity = newArc( 2 );
        entity.setAltitudeMode( AltitudeMode.CLAMP );
        const logs = collectLogs( entity.scene.viewer );
        drawClamp( entity );
        leave( entity );
        entity.createSubdividedLine( entity.getPointArray() );
        const left = logs.length;
        reenter( entity );
        drawClamp( entity );
        expect( [left, summarize( logs, entity )] ).toEqual( [1, [[...CLAMP_LIFT_LOG, true], [...CLAMP_LIFT_LOG, true]]] );
    } );

    test( "the line is lifted again after leaving CLAMP", () => {
        const entity = newArc( 1 );
        entity.setAltitudeMode( AltitudeMode.CLAMP );
        entity.setAltitudeMode( AltitudeMode.ABSOLUTE );
        expect( entity.createSubdividedLine( entity.getPointArray() ).num_points ).toBe( 73 );
    } );

    test( "RELATIVE lifts the relative altitude", () => {
        const entity = newArc( 1 );
        entity.setAltitudeMode( AltitudeMode.RELATIVE );
        expect( entity.createSubdividedLine( entity.getPointArray() ).points[3 * 36 + 2] ).toBeCloseTo( STRAIGHT_TOP_40, DIGITS_GLOBE_SCALE_LENGTH );
    } );

    // 作り直しの有無は描かれる点が変わらないので公開 API では観測できず、private の _producer.onChangePoints の呼び出し回数で見る
    test.each( [
        ["setArcHeightRatio",            1, AltitudeMode.ABSOLUTE, e => e.setArcHeightRatio( 2 )],
        ["setArcHeightRatio on CLAMP",   0, AltitudeMode.CLAMP,    e => e.setArcHeightRatio( 2 )],
        ["setArcHeightRatio(0) on CLAMP", 1, AltitudeMode.CLAMP,   e => e.setArcHeightRatio( 0 )],
        ["setArcHeightRatio(1)",          0, AltitudeMode.ABSOLUTE, e => e.setArcHeightRatio( 1 )],
    ] )( "%s on a lifted line rebuilds the line %d times", ( _label, count, altitude_mode, change ) => {
        const entity = newArc( 1 );
        entity.setAltitudeMode( altitude_mode );
        const spy = jest.spyOn( entity._producer, "onChangePoints" );
        change( entity );
        expect( spy ).toHaveBeenCalledTimes( count );
    } );

    test( "setArcHeightRatio with the same NaN does not rebuild the line", () => {
        const entity = newArc( NaN );
        const spy = jest.spyOn( entity._producer, "onChangePoints" );
        entity.setArcHeightRatio( NaN );
        expect( spy ).not.toHaveBeenCalled();
    } );

    // 持ち上げてから 0 に戻した線は、持ち上げの設定を一度も使わない線とビット単位で同じ点列になる
    test.each( [
        ["STRAIGHT", Entity.ArcType.STRAIGHT],
        ["GEODESIC", Entity.ArcType.GEODESIC],
        ["RHUMB",    Entity.ArcType.RHUMB],
    ] )( "%s with arc_height_ratio reset to 0 draws the same points as a line without it", ( _label, arc_type ) => {
        const points = [139.77, 35.68, 1000, -0.13, 51.51, 2000, 30, 90, 0];
        const plain = new MarkerLineEntity( newScene() );
        plain.addPoints( points );
        plain.setArcType( arc_type );
        const reset = new MarkerLineEntity( newScene() );
        reset.addPoints( points );
        reset.setArcType( arc_type );
        reset.setArcHeightRatio( 3 );
        reset.createSubdividedLine( reset.getPointArray() );
        reset.setArcHeightRatio( 0 );
        const bits = line => Array.from( new BigUint64Array( Float64Array.from( line.points.subarray( 0, 3 * line.num_points ) ).buffer ) );
        expect( bits( reset.createSubdividedLine( reset.getPointArray() ) ) ).toEqual( bits( plain.createSubdividedLine( plain.getPointArray() ) ) );
    } );

} );


describe( "MarkerLineEntity dash", () => {

    function newDashed( dash )
    {
        const entity = new MarkerLineEntity( { ...newScene(), viewer: withLogger() } );
        entity.setDash( dash );
        return entity;
    }

    function dashLogs( logs )
    {
        return logs.map( item => [ item.code, item.level, item.source, item.feature, item.target, item.message ] );
    }

    test( "defaults to a solid line with no gap color", () => {
        const entity = new MarkerLineEntity( newScene() );
        expect( [ entity.dash, entity.dash_gap_color, entity.dash_gap_opacity, entity.isDashed() ] ).toEqual( [ [], null, 1, false ] );
    } );

    test( "setDash copies the array and the getter returns the stored array", () => {
        const array = [ 5, 3, 1 ];
        const entity = newDashed( array );
        array[0] = 50;
        expect( [ entity.dash, entity.dash === entity.dash, entity.isDashed() ] ).toEqual( [ [ 5, 3, 1 ], true, true ] );
        entity.setDash( [] );
        expect( entity.isDashed() ).toBe( false );
    } );

    test( "an odd array is drawn repeated twice", () => {
        const props = newDashed( [ 5, 3, 1 ] ).getDashProperties( {} );
        expect( [ props.dash_cycle, props.dash_count, Array.from( props.dash_ends.subarray( 0, 6 ) ) ] ).toEqual( [ 18, 6, [ 5, 8, 9, 14, 17, 18 ] ] );
    } );

    test.each( [
        [ [ -1 ],                      "-1" ],
        [ [ 0, 0 ],                    "0, 0" ],
        [ [ NaN, 2 ],                  "NaN, 2" ],
        [ new Array( 17 ).fill( 1 ),   new Array( 17 ).fill( 1 ).join( ", " ) ],
    ] )( "%j is kept as set, drawn solid and logged once", ( value, text ) => {
        const entity = newDashed( [ 12, 3 ] );
        const logs = collectLogs( entity.scene.viewer );
        const warn_spy = jest.spyOn( console, "warn" ).mockImplementation( () => {} );
        try {
            entity.setDash( value );
            expect( [ entity.dash, entity.isDashed(), entity.isDashed(), warn_spy.mock.calls.length ] ).toEqual( [ value, false, false, 0 ] );
        }
        finally {
            warn_spy.mockRestore();
        }
        expect( dashLogs( logs ) ).toEqual( [ [ "invalid_value", "warning", "entity", "AbstractLineEntity.setDash()", entity,
            "the dash pattern is [" + text + "], which rendering cannot draw; a solid line is drawn instead" ] ] );
    } );

    test( "an undrawable array set again after a drawable one is logged again", () => {
        const entity = newDashed( [ -1 ] );
        const logs = collectLogs( entity.scene.viewer );
        entity.isDashed();
        entity.setDash( [ 4, 2 ] );
        entity.isDashed();
        entity.setDash( [ -1 ] );
        entity.isDashed();
        expect( logs.length ).toBe( 2 );
    } );

    test( "an undrawable array on a BAKE line is logged", () => {
        const entity = newDashed( [ -1 ] );
        entity.setAltitudeMode( AltitudeMode.CLAMP );
        entity.setRenderType( Entity.RenderType.BAKE );
        const logs = collectLogs( entity.scene.viewer );
        expect( [ entity.isDashed(), logs.length ] ).toEqual( [ false, 1 ] );
    } );

    // メッシュが破線の頂点属性を持つか、描ける配列かが変わるときだけ作り直す。作り直しは公開 API では観測できず、private の _producer.onChangePoints で見る
    test.each( [
        [ [ 4, 2 ],  [ -1 ],      1 ],
        [ [ -1 ],    [ 4, 2 ],    1 ],
        [ [],        [ 4, 2 ],    1 ],
        [ [ 4, 2 ],  [],          1 ],
        [ [ 4, 2 ],  [ 6, 2 ],    0 ],
        [ [ -1 ],    [ 0, 0 ],    0 ],
        [ [ -1 ],    [],          1 ],
        [ [],        [ -1 ],      1 ],
    ] )( "changing the dash from %j to %j rebuilds the mesh %d times", ( from, to, count ) => {
        for ( const altitude_mode of [ AltitudeMode.ABSOLUTE, AltitudeMode.CLAMP ] ) {
            const entity = newDashed( from );
            entity.setAltitudeMode( altitude_mode );
            const points = jest.spyOn( entity._producer, "onChangePoints" );
            const property = jest.spyOn( entity._producer, "onChangeProperty" );
            entity.setDash( to );
            expect( [ points.mock.calls.length, property.mock.calls.length ] ).toEqual( [ count, 1 ] );
        }
    } );

    test( "setting an equal array notifies nothing", () => {
        const entity = newDashed( [ NaN, 2 ] );
        const points = jest.spyOn( entity._producer, "onChangePoints" );
        const property = jest.spyOn( entity._producer, "onChangeProperty" );
        entity.setDash( [ NaN, 2 ] );
        expect( [ points.mock.calls.length, property.mock.calls.length ] ).toEqual( [ 0, 0 ] );
    } );

    test.each( [
        [ "setDashGapColor",          e => e.setDashGapColor( GeoMath.createVector3( [ 0.1, NaN, 0.3 ] ) ) ],
        [ "setDashGapColor( null )",  e => e.setDashGapColor( null ) ],
        [ "setDashGapOpacity",        e => e.setDashGapOpacity( NaN ) ],
    ] )( "%s with the same value again notifies nothing", ( _label, set ) => {
        const entity = newDashed( [ 4, 2 ] );
        set( entity );
        const state = {};
        const props = entity.getDashProperties( state );
        const points = jest.spyOn( entity._producer, "onChangePoints" );
        const property = jest.spyOn( entity._producer, "onChangeProperty" );
        set( entity );
        expect( [ points.mock.calls.length, property.mock.calls.length, entity.getDashProperties( state ) === props ] ).toEqual( [ 0, 0, true ] );
    } );

    test( "setDashGapColor with a different color notifies a property change", () => {
        const entity = newDashed( [ 4, 2 ] );
        entity.setDashGapColor( GeoMath.createVector3( [ 0.1, 0.2, 0.3 ] ) );
        const property = jest.spyOn( entity._producer, "onChangeProperty" );
        entity.setDashGapColor( GeoMath.createVector3( [ 0.1, 0.2, 0.4 ] ) );
        entity.setDashGapColor( null );
        expect( property.mock.calls.length ).toBe( 2 );
    } );

    test( "setDashGapColor copies the color and null removes it", () => {
        const entity = new MarkerLineEntity( newScene() );
        const color = GeoMath.createVector3( [ 0.1, 0.2, 0.3 ] );
        entity.setDashGapColor( color );
        color[0] = 1;
        expect( Array.from( entity.dash_gap_color ) ).toEqual( [ 0.1, 0.2, 0.3 ] );
        entity.setDashGapColor( null );
        expect( entity.dash_gap_color ).toBeNull();
    } );

    test( "setDashGapOpacity stores the opacity", () => {
        const entity = new MarkerLineEntity( newScene() );
        entity.setDashGapOpacity( 0.25 );
        expect( entity.dash_gap_opacity ).toBe( 0.25 );
    } );

    test( "getDashProperties reuses the properties until a dash setter is called", () => {
        const entity = new MarkerLineEntity( newScene() );
        entity.setDash( [ 4, 2 ] );
        const state = {};
        const props = entity.getDashProperties( state );
        expect( entity.getDashProperties( state ) ).toBe( props );
        entity.setDashGapOpacity( 0.5 );
        const updated = entity.getDashProperties( state );
        expect( updated ).not.toBe( props );
        expect( [ updated.dash_cycle, updated.dash_count, updated.dash_gap_opacity ] ).toEqual( [ 6, 2, 0.5 ] );
    } );

    test( "a BAKE line is dashed", () => {
        const entity = new MarkerLineEntity( newScene() );
        entity.setAltitudeMode( AltitudeMode.CLAMP );
        entity.setRenderType( Entity.RenderType.BAKE );
        entity.setDash( [ 4, 2 ] );
        expect( entity.isDashed() ).toBe( true );
    } );

    // BAKE のプリズムと通常の描画の線分では頂点の形が違う
    test.each( [
        [ "NORMAL", "BAKE" ],
        [ "BAKE", "NORMAL" ],
    ] )( "switching a dashed line from %s to %s rebuilds the mesh", ( from, to ) => {
        const entity = new MarkerLineEntity( newScene() );
        entity.setAltitudeMode( AltitudeMode.CLAMP );
        entity.setRenderType( Entity.RenderType[from] );
        entity.setDash( [ 4, 2 ] );
        const spy = jest.spyOn( entity._producer, "onChangePoints" );
        entity.setRenderType( Entity.RenderType[to] );
        expect( [ spy.mock.calls.length, entity.isDashed() ] ).toEqual( [ 1, true ] );
    } );

} );


describe( "MarkerLineEntity arrows", () => {

    const POINTS = [ 139.70, 35.60, 10, 139.71, 35.61, 20, 139.73, 35.61, 30 ];

    function newStage( render_target = "SCENE" )
    {
        return {
            getRenderTarget: () => render_target,
            getTranslucentMode: () => false,
            display_to_scene: 1,
            gocs_to_clip: GeoMath.setIdentity( GeoMath.createMatrix() ),
            width: 800,
            height: 600,
        };
    }

    function variantOf( target, props )
    {
        return LineMaterial.variantOf( newStage( target ), { properties: props }, false );
    }

    test( "CLAMP BAKE lines are not rebuilt by the arrows, select the arrow variant and keep the layout of the BAKE mesh", () => {
        const scene = { glenv: createGLEnvStub( createGLStub() ) };
        scene.viewer = withLogger( { globe: { findRegionHeightsWithArcHeight: () => null } } );
        const entity = new MarkerLineEntity( scene );
        entity.addPoints( POINTS );
        entity.setAltitudeMode( AltitudeMode.CLAMP );
        entity.setRenderType( Entity.RenderType.BAKE );
        const producer = entity._producer;
        const spy = jest.spyOn( producer, "onChangePoints" );
        entity.setStartArrow( true );
        entity.setEndArrow( true );
        expect( spy ).not.toHaveBeenCalled();
        const props = producer.getMaterialAndProperties( newStage() ).properties;
        expect( [ props.start_arrow, props.end_arrow ] ).toEqual( [ true, true ] );
        expect( variantOf( "SCENE", props ).arrow ).toBe( true );
        const sampler_provider = { newLinearSampler: () => ({ sample: () => 0 }) };
        const attributes = Object.keys( producer.createMesh( { x: 1, y: 0, z: 1 }, [ 0, 0 ], sampler_provider, { height_min: 0, height_max: 0 } )._attrib_data );
        expect( attributes.filter( name => /dash|arrow/.test( name ) ) ).toEqual( [] );
    } );

    test.each( [
        [ "SCENE", false, false, false, false ],
        [ "SCENE", true,  false, false, true ],
        [ "SCENE", false, true,  false, true ],
        [ "RID",   true,  true,  false, true ],
        [ "SCENE", true,  true,  true,  false ],
    ] )( "the arrow variant in %s (start %s, end %s, flat %s) is %s", ( target, start_arrow, end_arrow, flat, expected ) => {
        const props = {
            volume:      !flat,
            bake_target: flat ? undefined : Entity.BakeTarget.GROUND_AND_STRUCTURE,
            start_arrow,
            end_arrow,
        };
        expect( variantOf( target, props ).arrow ).toBe( expected );
    } );

    test( "an arrowed volume line writes the arrow switches and binds the same textures as one without arrows", () => {
        const stage = { ...newStage(), camera: { near: 1, far: 100 }, pixel_step: 1, ground_depth_texture: "ground", structure_depth_texture: "structure" };
        const setParameters = props => {
            const material = new LineMaterial( createGLEnvStub( createGLStub() ), false );
            const values = {};
            const textures = [];
            material.sendUniforms = ( _format, sent ) => { Object.assign( values, sent ); };
            material.bindGpuTexture = ( unit, texture ) => { textures.push( [ unit, texture ] ); };
            material.bindDepthTexture = ( unit, texture ) => { textures.push( [ unit, texture ] ); };
            material.setObjToClip = () => {};
            material.setObjToView = () => {};
            const primitive = { properties: props, transform: GeoMath.setIdentity( GeoMath.createMatrix() ), rid: 1 };
            material.updateMaterial( stage, primitive );
            material.setParameters( stage, primitive );
            return { values, textures };
        };
        const plain = { width: 6, opacity: 1, volume: true, bake_target: Entity.BakeTarget.GROUND, start_arrow: false, end_arrow: false };
        const arrowed = { ...plain, start_arrow: true };
        expect( variantOf( "SCENE", arrowed ) ).toMatchObject( { outline: false, arrow: true, bake: "GROUND" } );
        const with_arrows = setParameters( arrowed );
        expect( with_arrows.textures ).toEqual( setParameters( plain ).textures );
        expect( [ with_arrows.values.u_start_arrow, with_arrows.values.u_end_arrow ] ).toEqual( [ 1, 0 ] );
    } );

} );


describe( "MarkerLineEntity ground plane depth", () => {

    const POINTS = [ 139.70, 35.60, 10, 139.71, 35.61, 20, 139.73, 35.61, 30 ];

    function newStage( render_target = "SCENE" )
    {
        return {
            getRenderTarget: () => render_target,
            getTranslucentMode: () => false,
            display_to_scene: 1,
            gocs_to_clip: GeoMath.setIdentity( GeoMath.createMatrix() ),
            width: 800,
            height: 600,
        };
    }

    function variantOf( target, props )
    {
        return LineMaterial.variantOf( newStage( target ), { properties: props }, false );
    }

    test.each( [ [ "ABSOLUTE" ], [ "RELATIVE" ] ] )( "%s lines keep the depth of the widened vertices", mode => {
        const scene = { glenv: createGLEnvStub( createGLStub() ), viewer: { getElevations: jest.fn() } };
        const entity = new MarkerLineEntity( scene );
        entity.setAltitudeMode( AltitudeMode[mode] );
        entity.addPoints( POINTS );
        const producer = entity._producer;
        producer.getPrimitives( newStage() );
        for ( const target of [ "SCENE", "RID" ] ) {
            expect( variantOf( target, producer._properties ) ).toMatchObject( { ground_plane_depth: false } );
        }
    } );

    test( "CLAMP NORMAL lines take the depth of the ground plane", () => {
        const scene = { glenv: createGLEnvStub( createGLStub() ), viewer: withLogger() };
        const entity = new MarkerLineEntity( scene );
        entity.setAltitudeMode( AltitudeMode.CLAMP );
        entity.addPoints( POINTS );
        const props = entity._producer.getMaterialAndProperties( newStage() ).properties;
        expect( variantOf( "SCENE", props ) ).toMatchObject( { ground_plane_depth: true } );
    } );

    test.each( [
        [ "SCENE", {},                                       { rid: false, ground_plane_depth: false } ],
        [ "SCENE", { ground_plane_depth: true },             { rid: false, ground_plane_depth: true } ],
        [ "RID",   { ground_plane_depth: true },             { rid: true,  ground_plane_depth: true } ],
        [ "SCENE", { volume: true, ground_plane_depth: true }, { rid: false, ground_plane_depth: false, bake: "GROUND_AND_STRUCTURE" } ],
    ] )( "variant in %s for %j is %j", ( target, { volume, ground_plane_depth }, expected ) => {
        const props = {
            volume,
            ground_plane_depth,
            bake_target: volume ? Entity.BakeTarget.GROUND_AND_STRUCTURE : undefined,
        };
        expect( variantOf( target, props ) ).toMatchObject( expected );
    } );

} );


describe( "MarkerLineEntity setters", () => {

    // 作り直しとプロパティの更新は公開 API では観測できず、private の _producer で見る
    const SETTERS = [
        [ "setExtrudedHeight",  e => e.setExtrudedHeight( NaN ),  e => e.setExtrudedHeight( 10 ) ],
        [ "setBakeTarget",      e => e.setBakeTarget( Entity.BakeTarget.GROUND ),  e => e.setBakeTarget( Entity.BakeTarget.STRUCTURE ) ],
        [ "setStartArrow",      e => e.setStartArrow( true ),  e => e.setStartArrow( false ) ],
        [ "setEndArrow",        e => e.setEndArrow( true ),  e => e.setEndArrow( false ) ],
        [ "setLineWidth",       e => e.setLineWidth( NaN ),  e => e.setLineWidth( 3 ) ],
        [ "setColor",           e => e.setColor( GeoMath.createVector3( [ 0.1, NaN, 0.3 ] ) ),  e => e.setColor( GeoMath.createVector3( [ 0.1, 0.2, 0.3 ] ) ) ],
        [ "setOpacity",         e => e.setOpacity( NaN ),  e => e.setOpacity( 0.5 ) ],
    ];

    test.each( SETTERS )( "%s with the same value again notifies nothing", ( _label, set ) => {
        const entity = new MarkerLineEntity( newScene() );
        set( entity );
        const points = jest.spyOn( entity._producer, "onChangePoints" );
        const property = jest.spyOn( entity._producer, "onChangeProperty" );
        set( entity );
        expect( [ points.mock.calls.length, property.mock.calls.length ] ).toEqual( [ 0, 0 ] );
    } );

    test.each( SETTERS )( "%s with a different value notifies a property change", ( _label, set, set_other ) => {
        const entity = new MarkerLineEntity( newScene() );
        set( entity );
        const property = jest.spyOn( entity._producer, "onChangeProperty" );
        set_other( entity );
        expect( property.mock.calls.length ).toBe( 1 );
    } );

    test( "setColor copies the color", () => {
        const entity = new MarkerLineEntity( newScene() );
        const color = GeoMath.createVector3( [ 0.1, 0.2, 0.3 ] );
        entity.setColor( color );
        color[1] = 0.5;
        expect( Array.from( entity.getColor() ) ).toEqual( [ 0.1, 0.2, 0.3 ] );
    } );

} );
