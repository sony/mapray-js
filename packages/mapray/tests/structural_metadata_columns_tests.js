// StructuralMetadata は列で保持し、行は要求時に組み立てる (使わないタイルで行を作らない)。

import StructuralMetadata from "../dist/es/3dtiles/StructuralMetadata";
import { makeGetBinary } from "./helpers/tiles3d_bytes";


function createTwoRowScalarMetadata()
{
    const heights = new Float32Array( [10.5, 20.25] );
    const buffer = heights.buffer;
    const gjson = {
        bufferViews: [ { buffer: 0, byteOffset: 0, byteLength: heights.byteLength } ],
        extensions: {
            EXT_structural_metadata: {
                schema: {
                    classes: {
                        building: {
                            properties: { height: { type: "SCALAR", componentType: "FLOAT32" } },
                        },
                    },
                },
                propertyTables: [
                    { class: "building", count: 2, properties: { height: { values: 0 } } },
                ],
            },
        },
    };
    return StructuralMetadata.fromGltfJson( gjson, makeGetBinary( buffer ) );
}


test( "StructuralMetadata transfers columns, not per-feature row objects", () => {
    const transferable = createTwoRowScalarMetadata().toTransferable( 0 );

    expect( transferable.tables.length ).toBe( 1 );
    expect( transferable.tables[0] ).toEqual( {
        count: 2,
        columns: { height: [ 10.5, 20.25 ] },
    } );
    // 行の配列 (count 個のオブジェクト) は載せない
    expect( Array.isArray( transferable.tables[0] ) ).toBe( false );
} );


test( "StructuralMetadata builds a feature row only when asked", () => {
    const meta = createTwoRowScalarMetadata();

    expect( meta.getFeatureProperties( 0 ) ).toEqual( { height: 10.5 } );
    expect( meta.getFeatureProperties( 1 ) ).toEqual( { height: 20.25 } );
    // 行は保持せず要求ごとに組み立てるので、毎回別のオブジェクトになる
    expect( meta.getFeatureProperties( 0 ) ).not.toBe( meta.getFeatureProperties( 0 ) );
    // 範囲外は列の長さではなく count で弾く
    expect( meta.getFeatureProperties( 2 ) ).toBeUndefined();
    expect( meta.getFeatureProperties( -1 ) ).toBeUndefined();
} );


// プロパティ名は第三者データ。`__proto__` を普通のキーとして列にも行にも載せ、プロトタイプを差し替えさせない。
test( "StructuralMetadata keeps a __proto__ property name as plain data", () => {
    const values = new Float32Array( [ 1, 2 ] );
    // JSON.parse でないと __proto__ が own key にならない (第三者データと同じ経路)
    const gjson = JSON.parse( `{
        "bufferViews": [ { "buffer": 0, "byteOffset": 0, "byteLength": ${values.byteLength} } ],
        "extensions": { "EXT_structural_metadata": {
            "schema": { "classes": { "building": { "properties": {
                "__proto__": { "type": "SCALAR", "componentType": "FLOAT32" },
                "height":    { "type": "SCALAR", "componentType": "FLOAT32" }
            } } } },
            "propertyTables": [ { "class": "building", "count": 2, "properties": {
                "__proto__": { "values": 0 },
                "height":    { "values": 0 }
            } } ]
        } }
    }` );
    const meta = StructuralMetadata.fromGltfJson( gjson, makeGetBinary( values.buffer ) );

    const columns = meta.toTransferable( 0 ).tables[0].columns;
    expect( Object.getPrototypeOf( columns ) ).toBeNull();
    expect( Object.keys( columns ).sort() ).toEqual( [ "__proto__", "height" ] );

    const row = meta.getFeatureProperties( 1 );
    expect( Object.getPrototypeOf( row ) ).toBe( Object.prototype );
    expect( Object.keys( row ).sort() ).toEqual( [ "__proto__", "height" ] );
    expect( Object.getOwnPropertyDescriptor( row, "__proto__" ).value ).toBe( 2 );
    expect( row.height ).toBe( 2 );
} );
