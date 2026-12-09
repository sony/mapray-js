// Entity.isAltitudeMode が AltitudeMode の値だけを受け付けることを検証する。
import Entity from "../dist/es/Entity";
import AltitudeMode from "../dist/es/AltitudeMode";


// isAltitudeMode は数値の enum の逆引き (AltitudeMode[値] がメンバー名) で判定する
const NUMERIC_VALUES = Object.values( AltitudeMode ).filter( value => typeof value === "number" );


test( "AltitudeMode is a numeric enum with a reverse mapping at runtime", () => {
    expect( NUMERIC_VALUES.length ).toBeGreaterThan( 0 );
    for ( const value of NUMERIC_VALUES ) {
        expect( typeof AltitudeMode[value] ).toBe( "string" );
        expect( AltitudeMode[AltitudeMode[value]] ).toBe( value );
    }
} );


test.each( NUMERIC_VALUES )( "every AltitudeMode value %p passes", value => {
    expect( Entity.isAltitudeMode( value ) ).toBe( true );
} );


test.each( [ "0", 1.5, NaN, -1, 3, null, undefined, "ABSOLUTE" ] )( "%p fails", value => {
    expect( Entity.isAltitudeMode( value ) ).toBe( false );
} );
