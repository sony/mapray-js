import MarkerLineEntity from "../dist/es/MarkerLineEntity";
import AltitudeMode from "../dist/es/AltitudeMode";
import Entity from "../dist/es/Entity";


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
