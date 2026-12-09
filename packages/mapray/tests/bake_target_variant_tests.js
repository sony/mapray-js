// 線と多角形が共通で使うベイク先の値を、名前へ戻せることを検証する。
import Entity from "../dist/es/Entity";
import BakeTargetVariant from "../dist/es/BakeTargetVariant";


test.each( [
    [ "GROUND",               "GROUND",               Entity.BakeTarget.GROUND ],
    [ "STRUCTURE",            "STRUCTURE",            Entity.BakeTarget.STRUCTURE ],
    [ "GROUND_AND_STRUCTURE", "GROUND_AND_STRUCTURE", Entity.BakeTarget.GROUND_AND_STRUCTURE ],
    [ "omitted",              "GROUND_AND_STRUCTURE", undefined ],
] )( "encode bake target %s and check nameOf returns %s", ( _label, name, bake_target ) => {
    const code = BakeTargetVariant.codeOf( bake_target );
    expect( code ).toBeGreaterThanOrEqual( 1 );
    expect( code ).toBeLessThan( 1 << BakeTargetVariant.BITS );
    expect( BakeTargetVariant.nameOf( code ) ).toBe( name );
} );


test( "decode a code with other variant bits above it and check the upper bits are not read", () => {
    const code = BakeTargetVariant.codeOf( Entity.BakeTarget.STRUCTURE );
    expect( BakeTargetVariant.nameOf( code | ( 1 << BakeTargetVariant.BITS ) ) ).toBe( "STRUCTURE" );
} );


test( "decode code 0 and check there is no bake target", () => {
    expect( BakeTargetVariant.nameOf( 0 ) ).toBeUndefined();
} );
