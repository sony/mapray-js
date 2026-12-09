import GeoMath from "../dist/es/GeoMath";


// 列優先の 4×4。要素 i に i + 1 を入れ、取り出した位置が値から分かるようにする。
//   列 0: 1  2  3  4
//   列 1: 5  6  7  8
//   列 2: 9 10 11 12
//   列 3: 13 14 15 16
function numberedMatrix()
{
    return Float64Array.from( { length: 16 }, ( _, i ) => i + 1 );
}


test( "GeoMath.upperLeft3x3Of copies the first three rows of the first three columns in column-major order", () => {
    const dst = new Float32Array( 9 );
    GeoMath.upperLeft3x3Of( numberedMatrix(), dst );
    // 各列の 4 行目 (4, 8, 12) と列 3 (13〜16) は入らない
    expect( Array.from( dst ) ).toEqual( [ 1, 2, 3, 5, 6, 7, 9, 10, 11 ] );
} );


test( "GeoMath.upperLeft3x3Of returns the destination it writes to", () => {
    const dst = new Float32Array( 9 );
    expect( GeoMath.upperLeft3x3Of( numberedMatrix(), dst ) ).toBe( dst );
} );
