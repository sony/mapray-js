// Mesh.ComponentType で宣言できる BYTE / SHORT / INT などを InitHelper.toTypedArray が作れないと、宣言できるのに実行時に必ず例外になる。
import { InitHelper } from "../dist/es/Mesh";


// Mesh.ComponentType は const enum なので、dist には文字列リテラルだけが残る。
// テストも同じリテラルを使う (値が変わればここが落ちる)。
const COMPONENT_TYPE = {
    BYTE: "@@_BYTE",
    UNSIGNED_BYTE: "@@_UNSIGNED_BYTE",
    SHORT: "@@_SHORT",
    UNSIGNED_SHORT: "@@_UNSIGNED_SHORT",
    INT: "@@_INT",
    UNSIGNED_INT: "@@_UNSIGNED_INT",
    FLOAT: "@@_FLOAT",
};


test( "toTypedArray builds an array for every declared component type", () => {
    const source = [ 1, 2, 3 ];

    const expected = [
        [ COMPONENT_TYPE.BYTE,           Int8Array ],
        [ COMPONENT_TYPE.UNSIGNED_BYTE,  Uint8Array ],
        [ COMPONENT_TYPE.SHORT,          Int16Array ],
        [ COMPONENT_TYPE.UNSIGNED_SHORT, Uint16Array ],
        [ COMPONENT_TYPE.INT,            Int32Array ],
        [ COMPONENT_TYPE.UNSIGNED_INT,   Uint32Array ],
        [ COMPONENT_TYPE.FLOAT,          Float32Array ],
    ];

    for ( const [ ctype, ArrayType ] of expected ) {
        const array = InitHelper.toTypedArray( source, ctype );
        expect( array ).toBeInstanceOf( ArrayType );
        expect( Array.from( array ) ).toEqual( source );
    }
} );


// 既に目的の型なら作り直さない
test( "toTypedArray passes an already matching array through", () => {
    const int16 = new Int16Array( [ 1, 2 ] );
    expect( InitHelper.toTypedArray( int16, COMPONENT_TYPE.SHORT ) ).toBe( int16 );

    const int32 = new Int32Array( [ 1, 2 ] );
    expect( InitHelper.toTypedArray( int32, COMPONENT_TYPE.INT ) ).toBe( int32 );

    const uint16 = new Uint16Array( [ 1, 2 ] );
    expect( InitHelper.toTypedArray( uint16, COMPONENT_TYPE.UNSIGNED_SHORT ) ).toBe( uint16 );
} );


test( "toTypedArray rejects a component type that is not declared", () => {
    expect( () => InitHelper.toTypedArray( [ 1 ], "@@_DOUBLE" ) )
        .toThrow( /invalid component type/ );
} );
