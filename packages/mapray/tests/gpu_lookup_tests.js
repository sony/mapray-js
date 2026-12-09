import { lookup } from "../dist/es/gpu/lookup";


test( "lookup returns the value of the key and names the kind of a key the table does not have", () => {
    const table = { "@@_A": 1, "@@_B": 0 };
    expect( lookup( table, "@@_A", "probe kind" ) ).toBe( 1 );
    expect( lookup( table, "@@_B", "probe kind" ) ).toBe( 0 );
    expect( () => lookup( table, "@@_C", "probe kind" ) ).toThrow( new Error( "mapray: unmapped probe kind: @@_C" ) );
} );
