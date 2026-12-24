import { AtmosphereLightingMode } from "../dist/es/AtmosphereLighting";
import { lightingCode } from "../dist/es/splat/SplatRenderer";


const OFF = 0, SIMPLE = 1, PHYSICAL = 2;


describe( "lightingCode", () => {

    test.each( [
        [ "PHYSICAL", AtmosphereLightingMode.PHYSICAL, PHYSICAL ],
        [ "SIMPLE",   AtmosphereLightingMode.SIMPLE,   SIMPLE ],
        [ "OFF",      AtmosphereLightingMode.OFF,      OFF ],
        // AUTO でもかすみを重ねる
        [ "AUTO",     AtmosphereLightingMode.AUTO,     PHYSICAL ],
    ] )( "maps %s to its own code", ( _label, mode, want ) => {
        expect( lightingCode( mode, undefined ) ).toBe( want );
    } );

    test.each( [
        [ "AUTO",   AtmosphereLightingMode.AUTO,   PHYSICAL ],
        [ "SIMPLE", AtmosphereLightingMode.SIMPLE, SIMPLE ],
        [ "OFF",    AtmosphereLightingMode.OFF,    OFF ],
    ] )( "takes INHERIT from the viewer's default %s", ( _label, fallback, want ) => {
        const viewer = { atmosphere: { default_lighting_mode: fallback } };
        expect( lightingCode( AtmosphereLightingMode.INHERIT, viewer ) ).toBe( want );
    } );

    test( "draws INHERIT lit and hazed without a viewer", () => {
        expect( lightingCode( AtmosphereLightingMode.INHERIT, undefined ) ).toBe( PHYSICAL );
    } );

} );
