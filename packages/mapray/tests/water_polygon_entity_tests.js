import WaterPolygonEntity from "../dist/es/WaterPolygonEntity";
import AltitudeMode from "../dist/es/AltitudeMode";


function newScene()
{
    return {
        glenv: {},
    };
}


function newJson( altitude_mode )
{
    return {
        altitude_mode,
        boundaries: [
            {
                type: "outer",
                points: [
                    139.7, 35.6, 0,
                    139.8, 35.6, 0,
                    139.8, 35.7, 0,
                ],
            },
        ],
    };
}


const ABSOLUTE_ONLY = /supports AltitudeMode\.ABSOLUTE only/;


test( "WaterPolygonEntity starts in absolute altitude mode", () => {
    const entity = new WaterPolygonEntity( newScene() );
    expect( entity.altitude_mode ).toBe( AltitudeMode.ABSOLUTE );
} );


test( "WaterPolygonEntity accepts the absolute altitude mode from setAltitudeMode", () => {
    const entity = new WaterPolygonEntity( newScene() );
    expect( () => entity.setAltitudeMode( AltitudeMode.ABSOLUTE ) ).not.toThrow();
    expect( entity.altitude_mode ).toBe( AltitudeMode.ABSOLUTE );
} );


test.each( [
    [ "RELATIVE", AltitudeMode.RELATIVE ],
    [ "CLAMP",    AltitudeMode.CLAMP ],
] )( "WaterPolygonEntity rejects %s from setAltitudeMode and keeps ABSOLUTE", ( _mode_name, mode ) => {
    const entity = new WaterPolygonEntity( newScene() );

    expect( () => entity.setAltitudeMode( mode ) ).toThrow( ABSOLUTE_ONLY );
    expect( entity.altitude_mode ).toBe( AltitudeMode.ABSOLUTE );
} );


test( "WaterPolygonEntity accepts the absolute altitude mode from the json", () => {
    const entity = new WaterPolygonEntity( newScene(), { json: newJson( "absolute" ) } );
    expect( entity.altitude_mode ).toBe( AltitudeMode.ABSOLUTE );
    expect( entity.getBoundaryCount() ).toBe( 1 );
} );


test( "WaterPolygonEntity rejects the relative and clamped altitude modes from the json", () => {
    // 基底のコンストラクタは setAltitudeMode を通さないので、こちらは別経路になる。
    for ( const name of [ "relative", "clamp" ] ) {
        expect( () => new WaterPolygonEntity( newScene(), { json: newJson( name ) } ) ).toThrow( ABSOLUTE_ONLY );
    }
} );
