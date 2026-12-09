// VariantTable returns the same frozen variant for the same bits, so callers can key caches on its identity.
import VariantTable from "../dist/es/VariantTable";


/** 呼ばれたビットを記録し、ビットからバリアントを作る表 */
function createTable()
{
    const made = [];
    const table = new VariantTable( bits => {
        made.push( bits );
        return { rid: ( bits & 1 ) !== 0, punctual: ( bits & 2 ) !== 0 };
    } );
    return { made, table };
}


test( "look up the same bits twice and check the same variant is returned", () => {
    const { table } = createTable();
    expect( table.of( 3 ) ).toBe( table.of( 3 ) );
} );


test( "look up the same bits twice and check make is called only once", () => {
    const { made, table } = createTable();
    table.of( 3 );
    table.of( 3 );
    expect( made ).toEqual( [ 3 ] );
} );


test( "look up bits and check the variant holds what make returned and is frozen", () => {
    const { table } = createTable();
    const variant = table.of( 3 );
    expect( variant ).toEqual( { rid: true, punctual: true } );
    expect( Object.isFrozen( variant ) ).toBe( true );
} );


test( "look up different bits and check each gets its own variant", () => {
    const { table } = createTable();
    const other = table.of( 1 );
    expect( other ).not.toBe( table.of( 3 ) );
    expect( other ).toEqual( { rid: true, punctual: false } );
} );
