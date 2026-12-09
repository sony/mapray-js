
import StructuralMetadata from "../dist/es/3dtiles/StructuralMetadata";
import Tiles3DStyle from "../dist/es/3dtiles/style/Tiles3DStyle";
import { isStyleVector } from "../dist/es/3dtiles/style/Tiles3DStyleExpression";
import { serialize, deserialize } from "v8";


function makeMetadata( class_prop, bytes, count, storage = {}, name = "p", extra_schema = {} )
{
    const gjson = {
        bufferViews: [ { buffer: 0, byteOffset: 0, byteLength: bytes.byteLength } ],
        extensions: {
            EXT_structural_metadata: {
                schema: { classes: { c: { properties: { [name]: class_prop } } }, ...extra_schema },
                propertyTables: [ { class: "c", count, properties: { [name]: { values: 0, ...storage } } } ],
            },
        },
    };
    return StructuralMetadata.fromGltfJson( gjson, () => bytes.buffer.slice( bytes.byteOffset, bytes.byteOffset + bytes.byteLength ) );
}


function column( meta, name = "p" )
{
    return meta.toTransferable().tables[0].columns[name];
}


describe( "noData and default", () => {

    test( "FLOAT64 sentinel becomes the default", () => {
        const bytes = new Float64Array( [ 12.5, Number.MAX_VALUE, 0 ] );
        const meta = makeMetadata(
            { type: "SCALAR", componentType: "FLOAT64", noData: Number.MAX_VALUE, default: -1 }, bytes, 3 );
        expect( column( meta ) ).toEqual( [ 12.5, -1, 0 ] );
    } );

    test( "a sentinel without a default becomes undefined, so a style comparison is false", () => {
        const bytes = new Float64Array( [ 12.5, Number.MAX_VALUE ] );
        const meta = makeMetadata(
            { type: "SCALAR", componentType: "FLOAT64", noData: Number.MAX_VALUE }, bytes, 2 );
        expect( column( meta ) ).toEqual( [ 12.5, undefined ] );
        expect( meta.getFeatureProperties( 1 ).p > 60 ).toBe( false );
        expect( meta.getFeatureProperties( 1 ).p ).toBeUndefined();
    } );

    test( "FLOAT32 sentinel written in double precision still matches", () => {
        const bytes = new Float32Array( [ 0.1, 2 ] );
        const meta = makeMetadata(
            { type: "SCALAR", componentType: "FLOAT32", noData: 0.1, default: 7 }, bytes, 2 );
        expect( column( meta ) ).toEqual( [ 7, 2 ] );
    } );

    test( "integer sentinel, including zero and negative values", () => {
        const u8 = makeMetadata( { type: "SCALAR", componentType: "UINT8", noData: 255, default: 0 },
                                 new Uint8Array( [ 255, 3, 254 ] ), 3 );
        expect( column( u8 ) ).toEqual( [ 0, 3, 254 ] );

        const zero = makeMetadata( { type: "SCALAR", componentType: "INT16", noData: 0, default: 9 },
                                   new Int16Array( [ 0, 1, -1 ] ), 3 );
        expect( column( zero ) ).toEqual( [ 9, 1, -1 ] );

        const neg = makeMetadata( { type: "SCALAR", componentType: "INT32", noData: -2147483648 },
                                  new Int32Array( [ -2147483648, 5 ] ), 2 );
        expect( column( neg ) ).toEqual( [ undefined, 5 ] );
    } );

    test( "STRING and ENUM sentinels", () => {
        const text = new TextEncoder().encode( "N/Aabc" );
        const offsets = new Uint32Array( [ 0, 3, 6 ] );
        const buf = new Uint8Array( 8 + 12 );
        buf.set( text, 0 );
        buf.set( new Uint8Array( offsets.buffer ), 8 ); // 4 バイト境界
        const gjson = {
            bufferViews: [
                { buffer: 0, byteOffset: 0, byteLength: 6 },
                { buffer: 0, byteOffset: 8, byteLength: 12 },
            ],
            extensions: { EXT_structural_metadata: {
                schema: { classes: { c: { properties: { s: { type: "STRING", noData: "N/A", default: "none" } } } } },
                propertyTables: [ { class: "c", count: 2, properties: { s: { values: 0, stringOffsets: 1 } } } ],
            } },
        };
        const strs = StructuralMetadata.fromGltfJson( gjson, () => buf.buffer );
        expect( column( strs, "s" ) ).toEqual( [ "none", "abc" ] );

        const enums = { Species: { valueType: "UINT8", values: [ { name: "Unknown", value: 0 }, { name: "Oak", value: 1 } ] } };
        const meta = makeMetadata( { type: "ENUM", enumType: "Species", noData: "Unknown", default: "Other" },
                                   new Uint8Array( [ 1, 0, 7 ] ), 3, {}, "p", { enums } );
        // 未知の値 7 は仕様どおり数値のまま
        expect( column( meta ) ).toEqual( [ "Oak", "Other", 7 ] );
    } );

    test( "a fixed-length array matches only when every element matches", () => {
        const bytes = new Float32Array( [ -1, -1, -1, 2, 3, 4, -1, -1 ] );
        const meta = makeMetadata(
            { type: "SCALAR", componentType: "FLOAT32", array: true, count: 2, noData: [ -1, -1 ], default: [ 0, 0 ] },
            bytes, 4 );
        const col = column( meta );
        expect( col ).toEqual( [ [ 0, 0 ], [ -1, 2 ], [ 3, 4 ], [ 0, 0 ] ] );
        // 行が default の配列を共有しない
        expect( col[0] ).not.toBe( col[3] );
    } );

    test( "BOOLEAN ignores noData, and a null noData is ignored", () => {
        const b = makeMetadata( { type: "BOOLEAN", noData: false, default: true }, new Uint8Array( [ 0b01 ] ), 2 );
        expect( column( b ) ).toEqual( [ true, false ] );
        const n = makeMetadata( { type: "SCALAR", componentType: "UINT8", noData: null }, new Uint8Array( [ 0 ] ), 1 );
        expect( column( n ) ).toEqual( [ 0 ] );
    } );

    test( "an emoji property name keeps its value in getFeatureProperties", () => {
        const meta = makeMetadata( { type: "SCALAR", componentType: "UINT8", noData: 255 },
                                   new Uint8Array( [ 255, 1 ] ), 2, {}, "高さ🏠" );
        expect( meta.getFeatureProperties( 0 ) ).toEqual( { "高さ🏠": undefined } );
        expect( meta.getFeatureProperties( 1 ) ).toEqual( { "高さ🏠": 1 } );
    } );

    test( "a column without noData is returned as stored", () => {
        const meta = makeMetadata( { type: "SCALAR", componentType: "UINT8" }, new Uint8Array( [ 255, 0 ] ), 2 );
        expect( column( meta ) ).toEqual( [ 255, 0 ] );
    } );

} );


describe( "properties omitted from a property table", () => {

    // 表は height だけを持ち、クラスの他のプロパティは省く (3D Metadata: 省いたプロパティは noData と同じ扱い)
    function makeOmitted( extra_class_props )
    {
        const bytes = new Uint8Array( [ 12, 34 ] );
        const gjson = {
            bufferViews: [ { buffer: 0, byteOffset: 0, byteLength: 2 } ],
            extensions: { EXT_structural_metadata: {
                schema: { classes: { building: { properties: {
                    height: { type: "SCALAR", componentType: "UINT8" },
                    ...extra_class_props,
                } } } },
                propertyTables: [ { class: "building", count: 2, properties: { height: { values: 0 } } } ],
            } },
        };
        return StructuralMetadata.fromGltfJson( gjson, () => bytes.buffer );
    }

    test( "an omitted property takes the class default in every row", () => {
        const meta = makeOmitted( { floors: { type: "SCALAR", componentType: "UINT8", default: 3 } } );
        expect( meta.getFeatureProperties( 0 ) ).toEqual( { height: 12, floors: 3 } );
        expect( meta.getFeatureProperties( 1 ) ).toEqual( { height: 34, floors: 3 } );
    } );

    test( "an omitted property without a default is left out of the row", () => {
        const meta = makeOmitted( { floors: { type: "SCALAR", componentType: "UINT8" } } );
        expect( meta.getFeatureProperties( 1 ) ).toEqual( { height: 34 } );
    } );

    test( "an omitted VEC3 default reaches the style as vec3 and rows do not share the array", () => {
        const meta = makeOmitted( { origin: { type: "VEC3", componentType: "FLOAT32", default: [ 1, 2, 4 ] } } );
        expect( isStyleVector( meta.getFeatureProperties( 0 ).origin ) ).toBe( true );
        const col = column( meta, "origin" );
        expect( col ).toEqual( [ [ 1, 2, 4 ], [ 1, 2, 4 ] ] );
        expect( col[0] ).not.toBe( col[1] );
    } );

} );


describe( "normalized", () => {

    // 仕様の変換式: UINT = i / max, INT = max(i / max, -1)
    test( "unsigned integers divide by the type maximum", () => {
        const cases = [
            [ "UINT8",  Uint8Array,  [ 0, 51, 255 ],         [ 0, 0.2, 1 ] ],
            [ "UINT16", Uint16Array, [ 0, 65535 ],           [ 0, 1 ] ],
            [ "UINT32", Uint32Array, [ 4294967295, 2147483648 ], [ 1, 2147483648 / 4294967295 ] ],
        ];
        for ( const [ ct, Ctor, raw, expected ] of cases ) {
            const meta = makeMetadata( { type: "SCALAR", componentType: ct, normalized: true }, new Ctor( raw ), raw.length );
            expect( column( meta ) ).toEqual( expected );
        }
    } );

    test( "signed integers divide by the type maximum and clamp at -1", () => {
        const i8 = makeMetadata( { type: "SCALAR", componentType: "INT8", normalized: true },
                                 new Int8Array( [ 127, -127, -128, 0 ] ), 4 );
        expect( column( i8 ) ).toEqual( [ 1, -1, -1, 0 ] );

        const i16 = makeMetadata( { type: "SCALAR", componentType: "INT16", normalized: true },
                                  new Int16Array( [ -32768, 32767, 16384 ] ), 3 );
        expect( column( i16 ) ).toEqual( [ -1, 1, 16384 / 32767 ] );

        const i32 = makeMetadata( { type: "SCALAR", componentType: "INT32", normalized: true },
                                  new Int32Array( [ -2147483648 ] ), 1 );
        expect( column( i32 ) ).toEqual( [ -1 ] );
    } );

    test( "64-bit integers use the 64-bit maxima", () => {
        const u64 = makeMetadata( { type: "SCALAR", componentType: "UINT64", normalized: true },
                                  new BigUint64Array( [ 0n, 18446744073709551615n ] ), 2 );
        expect( column( u64 ) ).toEqual( [ 0, 1 ] );
        const i64 = makeMetadata( { type: "SCALAR", componentType: "INT64", normalized: true },
                                  new BigInt64Array( [ -9223372036854775808n, 0n ] ), 2 );
        expect( column( i64 ) ).toEqual( [ -1, 0 ] );
    } );

    test( "noData is matched against the stored integer, then the rest is normalized", () => {
        const meta = makeMetadata( { type: "SCALAR", componentType: "UINT8", normalized: true, noData: 255, default: 0.5 },
                                   new Uint8Array( [ 255, 51 ] ), 2 );
        expect( column( meta ) ).toEqual( [ 0.5, 0.2 ] );
    } );

    test( "arrays are normalized element by element", () => {
        const meta = makeMetadata( { type: "SCALAR", componentType: "UINT8", normalized: true, array: true, count: 2 },
                                   new Uint8Array( [ 0, 255, 51, 51 ] ), 2 );
        expect( column( meta ) ).toEqual( [ [ 0, 1 ], [ 0.2, 0.2 ] ] );
    } );

    test( "without normalized, or on a float component, the stored value is kept", () => {
        const plain = makeMetadata( { type: "SCALAR", componentType: "UINT8" }, new Uint8Array( [ 255 ] ), 1 );
        expect( column( plain ) ).toEqual( [ 255 ] );
        const off = makeMetadata( { type: "SCALAR", componentType: "UINT8", normalized: false }, new Uint8Array( [ 255 ] ), 1 );
        expect( column( off ) ).toEqual( [ 255 ] );
        // normalized は整数型だけに意味がある
        const flt = makeMetadata( { type: "SCALAR", componentType: "FLOAT32", normalized: true }, new Float32Array( [ 2.5 ] ), 1 );
        expect( column( flt ) ).toEqual( [ 2.5 ] );
    } );

} );


describe( "offset and scale", () => {

    // transformedValue = offset + scale * normalize( value )
    test( "FLOAT properties get offset + scale * value", () => {
        const meta = makeMetadata( { type: "SCALAR", componentType: "FLOAT32", offset: 10, scale: 2 },
                                   new Float32Array( [ 0, 1.5, -4 ] ), 3 );
        expect( column( meta ) ).toEqual( [ 10, 13, 2 ] );
    } );

    test( "a missing offset is 0 and a missing scale is 1", () => {
        const only_offset = makeMetadata( { type: "SCALAR", componentType: "FLOAT64", offset: 5 }, new Float64Array( [ 1 ] ), 1 );
        expect( column( only_offset ) ).toEqual( [ 6 ] );
        const only_scale = makeMetadata( { type: "SCALAR", componentType: "FLOAT64", scale: 3 }, new Float64Array( [ 2 ] ), 1 );
        expect( column( only_scale ) ).toEqual( [ 6 ] );
    } );

    test( "normalized integers are normalized first, then scaled and offset", () => {
        const meta = makeMetadata( { type: "SCALAR", componentType: "UINT8", normalized: true, offset: -1, scale: 2 },
                                   new Uint8Array( [ 0, 255 ] ), 2 );
        expect( column( meta ) ).toEqual( [ -1, 1 ] );
    } );

    test( "the property table value overrides the class value", () => {
        const meta = makeMetadata( { type: "SCALAR", componentType: "FLOAT32", offset: 100, scale: 100 },
                                   new Float32Array( [ 1 ] ), 1, { offset: 1, scale: 2 } );
        expect( column( meta ) ).toEqual( [ 3 ] );
    } );

    test( "a property table can supply offset and scale the class does not define", () => {
        const meta = makeMetadata( { type: "SCALAR", componentType: "FLOAT32" }, new Float32Array( [ 1 ] ), 1, { scale: 4 } );
        expect( column( meta ) ).toEqual( [ 4 ] );
    } );

    test( "integer properties that are not normalized ignore offset and scale", () => {
        const meta = makeMetadata( { type: "SCALAR", componentType: "UINT16", offset: 10, scale: 2 },
                                   new Uint16Array( [ 7 ] ), 1 );
        expect( column( meta ) ).toEqual( [ 7 ] );
    } );

    test( "fixed-length arrays apply the per-element offset and scale", () => {
        const meta = makeMetadata(
            { type: "SCALAR", componentType: "FLOAT32", array: true, count: 2, offset: [ 10, 20 ], scale: [ 1, 2 ] },
            new Float32Array( [ 1, 1, 2, 3 ] ), 2 );
        expect( column( meta ) ).toEqual( [ [ 11, 22 ], [ 12, 26 ] ] );
    } );

    test( "variable-length arrays are left untouched", () => {
        const gjson = {
            bufferViews: [
                { buffer: 0, byteOffset: 0, byteLength: 12 },
                { buffer: 0, byteOffset: 12, byteLength: 12 },
            ],
            extensions: { EXT_structural_metadata: {
                schema: { classes: { c: { properties: { p: { type: "SCALAR", componentType: "FLOAT32", array: true, offset: 10 } } } } },
                propertyTables: [ { class: "c", count: 2, properties: { p: { values: 0, arrayOffsets: 1 } } } ],
            } },
        };
        const buf = new ArrayBuffer( 24 );
        new Float32Array( buf, 0, 3 ).set( [ 1, 2, 3 ] );
        new Uint32Array( buf, 12, 3 ).set( [ 0, 1, 3 ] );
        const meta = StructuralMetadata.fromGltfJson( gjson, () => buf );
        expect( column( meta ) ).toEqual( [ [ 1 ], [ 2, 3 ] ] );
    } );

    test( "noData keeps the stored value comparison and the default is not transformed", () => {
        const meta = makeMetadata( { type: "SCALAR", componentType: "FLOAT32", offset: 10, scale: 2, noData: -9999, default: 0 },
                                   new Float32Array( [ -9999, 1 ] ), 2 );
        expect( column( meta ) ).toEqual( [ 0, 12 ] );
    } );

    test( "a non-numeric offset or scale is ignored", () => {
        const meta = makeMetadata( { type: "SCALAR", componentType: "FLOAT32", offset: "x", scale: null },
                                   new Float32Array( [ 1.5 ] ), 1 );
        expect( column( meta ) ).toEqual( [ 1.5 ] );
    } );

} );


describe( "VECN and MATN", () => {

    const show = ( src, props ) => Tiles3DStyle.fromJson( { show: src } ).evaluate( props ).show;

    // Vectors: 成分は詰めて並ぶ。スタイル式には vec2 / vec3 / vec4 として渡す
    test( "VEC3 values are read per entity and reach the style as vec3", () => {
        const meta = makeMetadata( { type: "VEC3", componentType: "FLOAT32" },
                                   new Float32Array( [ 3, 4, 0,   0, 0, 2 ] ), 2 );
        expect( column( meta ) ).toEqual( [ [ 3, 4, 0 ], [ 0, 0, 2 ] ] );
        const p0 = meta.getFeatureProperties( 0 ).p;
        expect( isStyleVector( p0 ) ).toBe( true );
        expect( show( "length(${p}) > 4.0", meta.getFeatureProperties( 0 ) ) ).toBe( true );
        expect( show( "length(${p}) > 4.0", meta.getFeatureProperties( 1 ) ) ).toBe( false );
        expect( show( "${p}.y === 4.0", meta.getFeatureProperties( 0 ) ) ).toBe( true );
        const color = Tiles3DStyle.fromJson( { color: "vec4(${p} / length(${p}), 1.0)" } );
        expect( color.evaluate( meta.getFeatureProperties( 0 ) ).color ).toEqual( [ 0.6, 0.8, 0, 1 ] );
        // 行を組み立てても列の配列は書き換えない
        expect( isStyleVector( column( meta )[0] ) ).toBe( false );
    } );

    test( "VEC2 and VEC4 with integer components", () => {
        const v2 = makeMetadata( { type: "VEC2", componentType: "INT16" }, new Int16Array( [ -1, 2, 300, -400 ] ), 2 );
        expect( column( v2 ) ).toEqual( [ [ -1, 2 ], [ 300, -400 ] ] );
        expect( show( "${p} === vec2(300.0, -400.0)", v2.getFeatureProperties( 1 ) ) ).toBe( true );
        const v4 = makeMetadata( { type: "VEC4", componentType: "UINT8" }, new Uint8Array( [ 1, 2, 3, 4 ] ), 1 );
        expect( column( v4 ) ).toEqual( [ [ 1, 2, 3, 4 ] ] );
        expect( show( "${p}.w === 4.0", v4.getFeatureProperties( 0 ) ) ).toBe( true );
    } );

    // Matrices: 列優先のまま N×N 個。式に行列型は無いので Array として渡す
    test( "MAT2 / MAT3 / MAT4 values stay column-major Arrays", () => {
        const m2 = makeMetadata( { type: "MAT2", componentType: "FLOAT64" }, new Float64Array( [ 1, 2, 3, 4,   5, 6, 7, 8 ] ), 2 );
        expect( column( m2 ) ).toEqual( [ [ 1, 2, 3, 4 ], [ 5, 6, 7, 8 ] ] );
        const p = m2.getFeatureProperties( 1 );
        expect( isStyleVector( p.p ) ).toBe( false );
        expect( show( "${p}[2] === 7", p ) ).toBe( true );
        expect( () => show( "length(${p}) > 0.0", p ) ).toThrow( /invalid arguments/ );

        const nine = Array.from( { length: 9 }, ( _, i ) => i );
        expect( column( makeMetadata( { type: "MAT3", componentType: "UINT8" }, new Uint8Array( nine ), 1 ) ) ).toEqual( [ nine ] );
        const sixteen = Array.from( { length: 16 }, ( _, i ) => 1 - i );
        expect( column( makeMetadata( { type: "MAT4", componentType: "INT8" }, new Int8Array( sixteen ), 1 ) ) ).toEqual( [ sixteen ] );
    } );

    // noData は値全体で比べる (VECN は長さ N の配列)。default も値全体で、ベクトルとして渡す
    test( "a VEC3 noData matches the whole value and the default reaches the style as a vector", () => {
        const meta = makeMetadata(
            { type: "VEC3", componentType: "FLOAT32", noData: [ -1, -1, -1 ], default: [ 0, 0, 1 ] },
            new Float32Array( [ -1, -1, -1,   -1, 2, -1 ] ), 2 );
        expect( column( meta ) ).toEqual( [ [ 0, 0, 1 ], [ -1, 2, -1 ] ] );
        expect( show( "${p} === vec3(0.0, 0.0, 1.0)", meta.getFeatureProperties( 0 ) ) ).toBe( true );
    } );

    test( "a VEC2 noData without a default gives undefined", () => {
        const meta = makeMetadata( { type: "VEC2", componentType: "FLOAT32", noData: [ 0.1, 0.1 ] },
                                   new Float32Array( [ 0.1, 0.1,   0.1, 0.2 ] ), 2 );
        expect( column( meta ) ).toEqual( [ undefined, [ Math.fround( 0.1 ), Math.fround( 0.2 ) ] ] );
        expect( show( "${p} === undefined", meta.getFeatureProperties( 0 ) ) ).toBe( true );
    } );

    // Offset and Scale: 成分ごと。normalized は整数の VECN / MATN にも効く
    test( "normalized VEC2 gets the per-component offset and scale", () => {
        const meta = makeMetadata(
            { type: "VEC2", componentType: "UINT8", normalized: true, offset: [ 1, -1 ], scale: [ 2, 10 ] },
            new Uint8Array( [ 0, 255,   255, 51 ] ), 2 );
        expect( column( meta ) ).toEqual( [ [ 1, 9 ], [ 3, 1 ] ] );
        const i8 = makeMetadata( { type: "VEC2", componentType: "INT8", normalized: true },
                                 new Int8Array( [ -128, 127 ] ), 1 );
        expect( column( i8 ) ).toEqual( [ [ -1, 1 ] ] );
    } );

    test( "MAT2 float values get the per-component offset and scale, the table overriding the class", () => {
        const meta = makeMetadata(
            { type: "MAT2", componentType: "FLOAT32", offset: [ 100, 100, 100, 100 ] },
            new Float32Array( [ 1, 2, 3, 4 ] ), 1, { offset: [ 0, 0, 0, 10 ], scale: [ 1, 2, 3, 4 ] } );
        expect( column( meta ) ).toEqual( [ [ 1, 4, 9, 26 ] ] );
    } );

    // Property Values Structure: 固定長の VECN 配列の offset / scale は count 個の長さ N の配列
    test( "a fixed-length VEC2 array is an Array of vec2 with offset and scale per element and component", () => {
        const meta = makeMetadata(
            { type: "VEC2", componentType: "FLOAT32", array: true, count: 2, offset: [ [ 10, 20 ], [ 30, 40 ] ], scale: [ [ 1, 2 ], [ 3, 4 ] ] },
            new Float32Array( [ 1, 1, 1, 1,   0, 0, 2, 2 ] ), 2 );
        expect( column( meta ) ).toEqual( [ [ [ 11, 22 ], [ 33, 44 ] ], [ [ 10, 20 ], [ 36, 48 ] ] ] );
        const p = meta.getFeatureProperties( 0 ).p;
        expect( isStyleVector( p ) ).toBe( false );
        expect( isStyleVector( p[0] ) && isStyleVector( p[1] ) ).toBe( true );
        expect( show( "${p}[1].y === 44.0", meta.getFeatureProperties( 0 ) ) ).toBe( true );
    } );

    // Arrays: arrayOffsets は要素 (VECN 1 個) の添字でありバイトでも成分でもない
    test( "a variable-length VEC2 array uses element indices, keeps an empty row as an empty Array and ignores offset", () => {
        const gjson = {
            bufferViews: [
                { buffer: 0, byteOffset: 0, byteLength: 16 },
                { buffer: 0, byteOffset: 16, byteLength: 12 },
            ],
            extensions: { EXT_structural_metadata: {
                schema: { classes: { c: { properties: { p: { type: "VEC2", componentType: "UINT8", array: true, normalized: true, offset: [ 5, 5 ] } } } } },
                propertyTables: [ { class: "c", count: 2, properties: { p: { values: 0, arrayOffsets: 1 } } } ],
            } },
        };
        const buf = new ArrayBuffer( 28 );
        new Uint8Array( buf, 0, 4 ).set( [ 255, 0, 51, 255 ] );
        new Uint32Array( buf, 16, 3 ).set( [ 0, 0, 2 ] );
        const meta = StructuralMetadata.fromGltfJson( gjson, () => buf );
        expect( column( meta ) ).toEqual( [ [], [ [ 1, 0 ], [ 0.2, 1 ] ] ] );
        const empty = meta.getFeatureProperties( 0 ).p;
        expect( empty ).toEqual( [] );
        expect( isStyleVector( empty ) ).toBe( false );
        expect( isStyleVector( meta.getFeatureProperties( 1 ).p[1] ) ).toBe( true );
    } );

    // worker から渡すときは structured clone を通る。印 (Symbol) はそこで落ちるので復元側で付く。
    // jsdom に structuredClone が無いので同じ直列化 (V8 ValueSerializer) で代える
    test( "vectors survive the worker transfer", () => {
        const meta = makeMetadata( { type: "VEC3", componentType: "FLOAT32" }, new Float32Array( [ 1, 2, 3 ] ), 1, {}, "向き🧭" );
        const cloned = StructuralMetadata.fromTransferable( deserialize( serialize( meta.toTransferable() ) ) );
        const props = cloned.getFeatureProperties( 0 );
        expect( props ).toEqual( { "向き🧭": [ 1, 2, 3 ] } );
        expect( isStyleVector( props["向き🧭"] ) ).toBe( true );
        expect( show( "${feature['向き🧭']}.z === 3.0", props ) ).toBe( true );
    } );

    test( "a VECN without componentType or with an unknown type is dropped, not read as FLOAT32", () => {
        const warn = jest.spyOn( console, "warn" ).mockImplementation( () => {} );
        try {
            const no_ct = makeMetadata( { type: "VEC3" }, new Float32Array( [ 1, 2, 3 ] ), 1 );
            expect( column( no_ct ) ).toBeUndefined();
            const vec5 = makeMetadata( { type: "VEC5", componentType: "FLOAT32" }, new Float32Array( [ 1, 2, 3, 4, 5 ] ), 1 );
            expect( column( vec5 ) ).toBeUndefined();
            expect( vec5.getFeatureProperties( 0 ) ).toEqual( {} );
        }
        finally {
            warn.mockRestore();
        }
    } );

    // 行数の検証は 1 行 = N 成分で数える。成分の数で数えると足りないバッファを通してしまう
    test( "a VEC4 column too short for the declared count is rejected", () => {
        expect( () => makeMetadata( { type: "VEC4", componentType: "FLOAT32" }, new Float32Array( [ 1, 2, 3, 4 ] ), 2 ) )
            .toThrow( /exceeds/ );
        expect( () => makeMetadata( { type: "MAT2", componentType: "UINT8", array: true, count: 2 }, new Uint8Array( 8 ), 2 ) )
            .toThrow( /exceeds/ );
    } );

} );


describe( "BOOLEAN arrays", () => {

    // BOOLEAN の要素は 1 要素 1 ビットで、行をまたいで詰めて並ぶ (3D Metadata の Binary Table Format)
    function makeVariableBooleans( value_byte, offsets )
    {
        const gjson = {
            bufferViews: [
                { buffer: 0, byteOffset: 0, byteLength: 1 },
                { buffer: 0, byteOffset: 4, byteLength: 4 * offsets.length },
            ],
            extensions: { EXT_structural_metadata: {
                schema: { classes: { c: { properties: { p: { type: "BOOLEAN", array: true } } } } },
                propertyTables: [ { class: "c", count: offsets.length - 1, properties: { p: { values: 0, arrayOffsets: 1 } } } ],
            } },
        };
        const buf = new ArrayBuffer( 4 + 4 * offsets.length );
        new Uint8Array( buf, 0, 1 ).set( [ value_byte ] );
        new Uint32Array( buf, 4, offsets.length ).set( offsets );
        return StructuralMetadata.fromGltfJson( gjson, () => buf );
    }

    test( "a fixed-length BOOLEAN array is read from packed bits", () => {
        // 行 0 = [true, false, true]、行 1 = [true, true, false] → ビット 0..5 が 1,0,1,1,1,0 → 0b011101
        const meta = makeMetadata( { type: "BOOLEAN", array: true, count: 3 }, new Uint8Array( [ 0b011101 ] ), 2 );
        expect( column( meta ) ).toEqual( [ [ true, false, true ], [ true, true, false ] ] );
    } );

    test( "a variable-length BOOLEAN array uses bit indices and keeps an empty row", () => {
        // arrayOffsets は要素 (ビット) の添字。要素 0..4 = 1,0,0,1,1 → 0b11001
        const meta = makeVariableBooleans( 0b11001, [ 0, 2, 2, 5 ] );
        expect( column( meta ) ).toEqual( [ [ true, false ], [], [ false, true, true ] ] );
    } );

    test( "a variable-length BOOLEAN array whose offsets run past the packed bits is dropped", () => {
        // 1 バイトは 8 要素までしか持たない
        const meta = makeVariableBooleans( 0xff, [ 0, 9 ] );
        expect( column( meta ) ).toBeUndefined();
    } );

} );


// ENUM は componentType を持たないので、固定長配列の容量は 1 バイト幅で見積もる
test( "a fixed-length ENUM array column with UINT8 values is read", () => {
    const meta = makeMetadata( { type: "ENUM", enumType: "e", array: true, count: 2 }, new Uint8Array( [ 0, 1, 1, 0 ] ), 2, {}, "p",
        { enums: { e: { valueType: "UINT8", values: [ { name: "A", value: 0 }, { name: "B", value: 1 } ] } } } );
    expect( column( meta ) ).toEqual( [ [ "A", "B" ], [ "B", "A" ] ] );
} );


// 行数の検査は全列の容量の最大値で通る。足りない BOOLEAN 列の欠けたビットを false と読まない
test( "a BOOLEAN column shorter than the row count is dropped instead of reading false", () => {
    const bytes = new Uint8Array( [ 0xFF, 1, 2, 3, 4, 5, 6, 7, 8, 9 ] );
    const gjson = {
        bufferViews: [ { buffer: 0, byteOffset: 0, byteLength: 1 }, { buffer: 0, byteOffset: 1, byteLength: 9 } ],
        extensions: { EXT_structural_metadata: {
            schema: { classes: { c: { properties: { b: { type: "BOOLEAN" }, n: { type: "SCALAR", componentType: "UINT8" } } } } },
            propertyTables: [ { class: "c", count: 9, properties: { b: { values: 0 }, n: { values: 1 } } } ],
        } },
    };
    const meta = StructuralMetadata.fromGltfJson( gjson, () => bytes.buffer.slice( 0 ) );
    expect( column( meta, "b" ) ).toBeUndefined();
    expect( column( meta, "n" ) ).toEqual( [ 1, 2, 3, 4, 5, 6, 7, 8, 9 ] );
} );


/** offsets [0, N, 0, N, …, N] で、N バイトの値を行ごとに読み直させる表 (rows 行) */
function makeRewindingOffsets( prop, offsets_key, N, rows )
{
    const offsets = new Uint32Array( rows + 1 );
    for ( let i = 0; i <= rows; ++i ) {
        offsets[i] = i % 2 === 1 || i === rows ? N : 0;
    }
    const bytes = new Uint8Array( N + offsets.byteLength );
    bytes.fill( 97, 0, N );
    bytes.set( new Uint8Array( offsets.buffer ), N );
    const gjson = {
        bufferViews: [ { buffer: 0, byteOffset: 0, byteLength: N }, { buffer: 0, byteOffset: N, byteLength: offsets.byteLength } ],
        extensions: { EXT_structural_metadata: {
            schema: { classes: { c: { properties: { p: prop } } } },
            propertyTables: [ { class: "c", count: rows, properties: { p: { values: 0, [offsets_key]: 1 } } } ],
        } },
    };
    return StructuralMetadata.fromGltfJson( gjson, () => bytes.buffer.slice( 0 ) );
}


// 戻るオフセットは小さな入力から大きな出力を作れる (1,000 バイトから 50 万文字)。行数の上限では抑えられない
test( "a STRING column whose stringOffsets go backwards is dropped", () => {
    expect( column( makeRewindingOffsets( { type: "STRING" }, "stringOffsets", 1000, 1000 ) ) ).toBeUndefined();
} );


test( "an array column whose arrayOffsets go backwards is dropped", () => {
    expect( column( makeRewindingOffsets( { type: "SCALAR", componentType: "UINT8", array: true }, "arrayOffsets", 1000, 1000 ) ) ).toBeUndefined();
} );


test( "a STRING column whose last stringOffset is past the values is dropped", () => {
    const text = new TextEncoder().encode( "ab" );
    const offsets = new Uint32Array( [ 0, 1, 5 ] );
    const bytes = new Uint8Array( 4 + offsets.byteLength );
    bytes.set( text, 0 );
    bytes.set( new Uint8Array( offsets.buffer ), 4 );
    const gjson = {
        bufferViews: [ { buffer: 0, byteOffset: 0, byteLength: 2 }, { buffer: 0, byteOffset: 4, byteLength: offsets.byteLength } ],
        extensions: { EXT_structural_metadata: {
            schema: { classes: { c: { properties: { p: { type: "STRING" } } } } },
            propertyTables: [ { class: "c", count: 2, properties: { p: { values: 0, stringOffsets: 1 } } } ],
        } },
    };
    expect( column( StructuralMetadata.fromGltfJson( gjson, () => bytes.buffer.slice( 0 ) ) ) ).toBeUndefined();
} );
