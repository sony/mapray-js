// 期待値は 3dtiles-1.0-batch-table-binary の実データ (cartographic: DOUBLE VEC3, code: UNSIGNED_BYTE SCALAR) で確かめた値

import { decodeBatchTableBinaryColumn } from "../dist/es/3dtiles/BatchTableBinary";
import Tiles3DStyleExpression, { isStyleVector } from "../dist/es/3dtiles/style/Tiles3DStyleExpression";


test( "decodeBatchTableBinaryColumn reads a DOUBLE VEC3 column like the 3dtiles-1.0-batch-table-binary sample", () => {
    // 2 feature分の cartographic (longitude, latitude, height)
    const values = [
        [ -1.31968, 0.698874, 6.155801922082901 ],
        [ -1.3196832683949145, 0.6988615321420496, 13.410263679921627 ],
    ];
    const buffer = new ArrayBuffer( values.length * 3 * 8 );
    const view = new DataView( buffer );
    values.forEach( ( v, i ) => v.forEach( ( x, c ) => view.setFloat64( i * 24 + c * 8, x, true ) ) );

    const decoded = decodeBatchTableBinaryColumn(
        { byteOffset: 0, componentType: "DOUBLE", type: "VEC3" }, buffer, 2 );

    expect( decoded ).toEqual( values );
} );


// PLATEAU fld (洪水浸水想定区域) の uro:rank_code: BYTE SCALAR (符号付き 1 byte)。
// plateau-fld-sapporo (browser-test) の実データでこの形を確認済み。
test( "decodeBatchTableBinaryColumn reads a signed BYTE SCALAR column like PLATEAU fld uro:rank_code", () => {
    const buffer = new Int8Array( [ 1, 1, 2, 1, 2 ] ).buffer;
    const decoded = decodeBatchTableBinaryColumn(
        { byteOffset: 0, componentType: "BYTE", type: "SCALAR" }, buffer, 5 );

    expect( decoded ).toEqual( [ 1, 1, 2, 1, 2 ] );
} );


test( "decodeBatchTableBinaryColumn reads an UNSIGNED_BYTE SCALAR column at a non-zero byteOffset", () => {
    const buffer = new Uint8Array( [ 0, 0, 0, 255, 255 ] ).buffer; // 先頭 3 byte は別の列の分
    const decoded = decodeBatchTableBinaryColumn(
        { byteOffset: 3, componentType: "UNSIGNED_BYTE", type: "SCALAR" }, buffer, 2 );

    expect( decoded ).toEqual( [ 255, 255 ] );
} );


// byteOffset + count * stride が本体長を超える列は、例外を投げず undefined を返す。
test( "decodeBatchTableBinaryColumn drops a column whose range exceeds the binary body", () => {
    const buffer = new ArrayBuffer( 8 ); // 2 feature の FLOAT VEC3 (24 byte) には足りない
    const decoded = decodeBatchTableBinaryColumn(
        { byteOffset: 0, componentType: "FLOAT", type: "VEC3" }, buffer, 2 );

    expect( decoded ).toBeUndefined();
} );


test( "decodeBatchTableBinaryColumn drops a column whose byteOffset alone overflows the body", () => {
    const buffer = new ArrayBuffer( 16 );
    const decoded = decodeBatchTableBinaryColumn(
        { byteOffset: 1000000, componentType: "UNSIGNED_BYTE", type: "SCALAR" }, buffer, 1 );

    expect( decoded ).toBeUndefined();
} );


test( "decodeBatchTableBinaryColumn rejects unknown componentType / type without throwing", () => {
    const buffer = new ArrayBuffer( 16 );

    expect( decodeBatchTableBinaryColumn(
        { byteOffset: 0, componentType: "FLOAT128", type: "SCALAR" }, buffer, 1 ) ).toBeUndefined();
    expect( decodeBatchTableBinaryColumn(
        { byteOffset: 0, componentType: "FLOAT", type: "MAT4" }, buffer, 1 ) ).toBeUndefined();
    expect( decodeBatchTableBinaryColumn(
        { byteOffset: -1, componentType: "FLOAT", type: "SCALAR" }, buffer, 1 ) ).toBeUndefined();
    expect( decodeBatchTableBinaryColumn( [ 1, 2, 3 ], buffer, 1 ) ).toBeUndefined();
    expect( decodeBatchTableBinaryColumn( null, buffer, 1 ) ).toBeUndefined();
} );


// Styling「Variables」: binary の VEC2 / VEC3 / VEC4 列はスタイル式で vec2 / vec3 / vec4 になる
// (JSON の配列は Array のまま)
test( "decodeBatchTableBinaryColumn gives VEC2 / VEC3 / VEC4 columns the style vector type and SCALAR columns plain numbers", () => {
    const style = ( src ) => Tiles3DStyleExpression.parse( src );
    for ( const [ type, n ] of [ [ "VEC2", 2 ], [ "VEC3", 3 ], [ "VEC4", 4 ] ] ) {
        const buffer = new Float32Array( [ 1, 2, 3, 4, 5, 6, 7, 8 ].slice( 0, n ).concat( [ 8, 7, 6, 5 ].slice( 0, n ) ) ).buffer;
        const decoded = decodeBatchTableBinaryColumn( { byteOffset: 0, componentType: "FLOAT", type }, buffer, 2 );
        expect( decoded.length ).toBe( 2 );
        expect( decoded.every( v => isStyleVector( v ) && v.length === n ) ).toBe( true );
        // 式から vecN として振る舞う: 成分名・算術・=== ・文字列化
        expect( style( "${v}.x" ).evaluate( { v: decoded[0] } ) ).toBe( 1 );
        expect( style( "${v}[" + ( n - 1 ) + "]" ).evaluate( { v: decoded[0] } ) ).toBe( [ 1, 2, 3, 4 ][n - 1] );
        expect( style( "${v} + ${v}" ).evaluate( { v: decoded[0] } ) ).toEqual( decoded[0].map( x => x * 2 ) );
        expect( style( "${v} === ${w}" ).evaluate( { v: decoded[0], w: Array.from( decoded[0] ) } ) ).toBe( false ); // 素の配列は別の型
        expect( style( "String(${v})" ).evaluate( { v: decoded[0] } ) ).toBe( `(${decoded[0].join( ", " )})` );
    }
    const scalar = decodeBatchTableBinaryColumn( { byteOffset: 0, componentType: "UNSIGNED_BYTE", type: "SCALAR" }, new Uint8Array( [ 1, 2 ] ).buffer, 2 );
    expect( scalar.map( isStyleVector ) ).toEqual( [ false, false ] );
    // 範囲が 0 件の列・全成分が整数の型 (BYTE / UNSIGNED_INT / DOUBLE) でも同じ
    expect( decodeBatchTableBinaryColumn( { byteOffset: 0, componentType: "BYTE", type: "VEC3" }, new Int8Array( [ -1, 2, -3 ] ).buffer, 1 ).map( isStyleVector ) ).toEqual( [ true ] );
    expect( decodeBatchTableBinaryColumn( { byteOffset: 0, componentType: "UNSIGNED_INT", type: "VEC2" }, new Uint32Array( [ 4000000000, 1 ] ).buffer, 1 )[0].slice() ).toEqual( [ 4000000000, 1 ] );
    expect( decodeBatchTableBinaryColumn( { byteOffset: 0, componentType: "DOUBLE", type: "VEC4" }, new ArrayBuffer( 0 ), 0 ) ).toEqual( [] );
    // 各 feature の vec は別の配列 (1 つに印が付いても他に影響しない)
    const two = decodeBatchTableBinaryColumn( { byteOffset: 0, componentType: "FLOAT", type: "VEC2" }, new Float32Array( [ 1, 2, 1, 2 ] ).buffer, 2 );
    expect( two[0] ).not.toBe( two[1] );
} );


// 型名はタイルのデータから来る。`constructor` などの継承プロパティは受け付けない
test.each( [
    [ "componentType", { byteOffset: 0, componentType: "constructor", type: "VEC3" } ],
    [ "type",          { byteOffset: 0, componentType: "FLOAT", type: "constructor" } ],
] )( "decodeBatchTableBinaryColumn drops a column whose %s names an inherited property", ( _label, descriptor ) => {
    expect( decodeBatchTableBinaryColumn( descriptor, new ArrayBuffer( 16 ), 1 ) ).toBeUndefined();
} );
