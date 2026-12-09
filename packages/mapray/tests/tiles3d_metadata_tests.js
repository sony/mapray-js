// メタデータ (StructuralMetadata / Batch Table / Tiles3DTileset)

import Tiles3DStyle from "../dist/es/3dtiles/style/Tiles3DStyle";
import Tiles3DTileset from "../dist/es/3dtiles/Tiles3DTileset";
import Tiles3DNode from "../dist/es/3dtiles/Tiles3DNode";
import Tiles3DNodeContent from "../dist/es/3dtiles/Tiles3DNodeContent";
import StructuralMetadata, { featureIdAttributeName, resolveFeatureIdBinding } from "../dist/es/3dtiles/StructuralMetadata";
import { createSceneMock, createContentNodeMock, makeGetBinary } from "./helpers/tiles3d";
import { isStyleVector } from "../dist/es/3dtiles/style/Tiles3DStyleExpression";


test( "Tiles3DTileset resolves schema classes for tileset and group metadata", () => {
    const building_class = {
        properties: { height: { type: "SCALAR", componentType: "FLOAT32" } },
    };

    const tileset = new Tiles3DTileset( {
        asset: { version: "1.1" },
        properties: { Height: { minimum: 0, maximum: 300 } },
        schema: { classes: { building: building_class } },
        metadata: { class: "building", properties: { height: 10 } },
        groups: [ { class: "building", properties: { height: 25 } } ],
        root: { boundingVolume: {}, geometricError: 0 },
    } );

    expect( tileset.properties ).toEqual( { Height: { minimum: 0, maximum: 300 } } );
    expect( tileset.getMetadataClass( "building" ) ).toBe( building_class );
    expect( tileset.getMetadataClass( "unknown" ) ).toBeUndefined();

    expect( tileset.metadata ).toEqual( { class: building_class, properties: { height: 10 } } );
    expect( tileset.getGroupMetadata( 0 ) ).toEqual( { class: building_class, properties: { height: 25 } } );
} );


test( "Tiles3DTileset keeps the group index when a group references an unknown class", () => {
    const building_class = { properties: { height: { type: "SCALAR", componentType: "FLOAT32" } } };
    const tileset = new Tiles3DTileset( {
        asset: { version: "1.1" },
        schema: { classes: { building: building_class } },
        groups: [ { class: "unknown", properties: {} }, { class: "building", properties: { height: 25 } } ],
        root: { boundingVolume: {}, geometricError: 0 },
    } );

    expect( tileset.getGroupMetadata( 0 ) ).toBeUndefined();
    expect( tileset.getGroupMetadata( 1 ) ).toEqual( { class: building_class, properties: { height: 25 } } );
} );


test( "Tiles3DTileset ignores metadata referencing an unknown class", () => {
    const tileset = new Tiles3DTileset( {
        asset: { version: "1.1" },
        metadata: { class: "missing", properties: {} },
        root: { boundingVolume: {}, geometricError: 0 },
    } );

    expect( tileset.metadata ).toBeUndefined();
} );



test( "Tiles3DNode and its content ignore metadata referencing an unknown class", () => {
    const building_class = {};
    const tileset = new Tiles3DTileset( {
        asset: { version: "1.1" },
        schema: { classes: { building: building_class } },
        root: { boundingVolume: {}, geometricError: 0 },
    } );
    const createNode = ( class_name ) => new Tiles3DNode( createSceneMock(), tileset, {
        boundingVolume: { box: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1] },
        metadata: { class: class_name },
        content: { uri: "tile.glb", metadata: { class: class_name } },
    } );

    const unknown = createNode( "missing" );
    expect( unknown.metadata ).toBeUndefined();
    expect( unknown.contents[0].metadata ).toBeUndefined();

    // schema のクラスはどのフィールドも省略でき、metadata の properties も省略できる
    const known = createNode( "building" );
    expect( known.metadata ).toEqual( { class: building_class, properties: undefined } );
    expect( known.contents[0].metadata ).toEqual( { class: building_class, properties: undefined } );
} );

/** StructuralMetadata.fromGltfJson に渡す get_binary の fake。実装は get_binary( bufferView.buffer ?? 0 ) を呼ぶので、索引で引かないと索引を捨てる退行を検知できない。 */


test( "StructuralMetadata decodes SCALAR and STRING property tables", () => {
    const heights = new Float32Array( [10.5, 20.25] );
    const names = new TextEncoder().encode( "abb" );
    // stringOffsets: 0, 1, 3 for "a", "bb"
    const offsets = new Uint32Array( [0, 1, 3] );

    const buffer = new ArrayBuffer( heights.byteLength + names.byteLength + offsets.byteLength );
    new Uint8Array( buffer, 0, heights.byteLength ).set( new Uint8Array( heights.buffer ) );
    new Uint8Array( buffer, heights.byteLength, names.byteLength ).set( names );
    new Uint8Array( buffer, heights.byteLength + names.byteLength, offsets.byteLength )
        .set( new Uint8Array( offsets.buffer ) );

    const gjson = {
        bufferViews: [
            { buffer: 0, byteOffset: 0, byteLength: heights.byteLength },
            { buffer: 0, byteOffset: heights.byteLength, byteLength: names.byteLength },
            {
                buffer: 0,
                byteOffset: heights.byteLength + names.byteLength,
                byteLength: offsets.byteLength,
            },
        ],
        extensions: {
            EXT_structural_metadata: {
                schema: {
                    classes: {
                        building: {
                            properties: {
                                height: { type: "SCALAR", componentType: "FLOAT32" },
                                name: { type: "STRING" },
                            },
                        },
                    },
                },
                propertyTables: [
                    {
                        class: "building",
                        count: 2,
                        properties: {
                            height: { values: 0 },
                            name: { values: 1, stringOffsets: 2, stringOffsetType: "UINT32" },
                        },
                    },
                ],
            },
        },
    };

    const meta = StructuralMetadata.fromGltfJson( gjson, makeGetBinary( buffer ) );
    expect( meta ).toBeDefined();
    expect( meta.getFeatureProperties( 0 ) ).toEqual( { height: 10.5, name: "a" } );
    expect( meta.getFeatureProperties( 1 ) ).toEqual( { height: 20.25, name: "bb" } );
} );


// PLATEAU を nusamai で 3D Tiles 1.1 へ変換した glb は `usage` を array: true の ENUM (valueType UINT32) で出力する。可変長配列は values に全要素をまとめ
// arrayOffsets で区切るので、values の長さは count より短い。array を無視して count 個読むと `new Uint32Array( buffer, 0, count )` が RangeError でタイル全体を落とす (実データで実測)。
test( "StructuralMetadata decodes variable-length array ENUM properties (PLATEAU usage)", () => {
    // 3 features: arrayOffsets [0,1,1,2] → f0=[elem0], f1=[], f2=[elem1]
    const array_offsets = new Uint32Array( [0, 1, 1, 2] );
    const enum_values = new Uint32Array( [1, 2] ); // → "402", "403"

    const buffer = new ArrayBuffer( array_offsets.byteLength + enum_values.byteLength );
    new Uint8Array( buffer, 0, array_offsets.byteLength ).set( new Uint8Array( array_offsets.buffer ) );
    new Uint8Array( buffer, array_offsets.byteLength, enum_values.byteLength ).set( new Uint8Array( enum_values.buffer ) );

    const gjson = {
        bufferViews: [
            { buffer: 0, byteOffset: 0, byteLength: array_offsets.byteLength },
            { buffer: 0, byteOffset: array_offsets.byteLength, byteLength: enum_values.byteLength },
        ],
        extensions: {
            EXT_structural_metadata: {
                schema: {
                    enums: {
                        Enum01: {
                            valueType: "UINT32",
                            values: [
                                { name: "", value: 0 },
                                { name: "402", value: 1 },
                                { name: "403", value: 2 },
                            ],
                        },
                    },
                    classes: {
                        bldg: {
                            properties: {
                                usage: { type: "ENUM", enumType: "Enum01", array: true },
                            },
                        },
                    },
                },
                propertyTables: [
                    {
                        class: "bldg",
                        count: 3,
                        properties: {
                            usage: { values: 1, arrayOffsets: 0, arrayOffsetType: "UINT32" },
                        },
                    },
                ],
            },
        },
    };

    // ここで RangeError を投げず、デコードできること。
    const meta = StructuralMetadata.fromGltfJson( gjson, makeGetBinary( buffer ) );
    expect( meta ).toBeDefined();
    expect( meta.getFeatureProperties( 0 ) ).toEqual( { usage: ["402"] } );
    expect( meta.getFeatureProperties( 1 ) ).toEqual( { usage: [] } );
    expect( meta.getFeatureProperties( 2 ) ).toEqual( { usage: ["403"] } );
} );


// バッファ長が count に対して不足していても throw せず、そのプロパティだけ落として
// 他のプロパティは読めること (1 プロパティの不整合でタイルを巻き込まない)。
test( "StructuralMetadata skips a property whose buffer is too short instead of throwing", () => {
    const good = new Float32Array( [1.5, 2.5, 3.5] );          // count=3 分ある
    const short = new Uint32Array( [7] );                       // count=3 に対し 1 個しかない
    const buffer = new ArrayBuffer( good.byteLength + short.byteLength );
    new Uint8Array( buffer, 0, good.byteLength ).set( new Uint8Array( good.buffer ) );
    new Uint8Array( buffer, good.byteLength, short.byteLength ).set( new Uint8Array( short.buffer ) );

    const gjson = {
        bufferViews: [
            { buffer: 0, byteOffset: 0, byteLength: good.byteLength },
            { buffer: 0, byteOffset: good.byteLength, byteLength: short.byteLength },
        ],
        extensions: {
            EXT_structural_metadata: {
                schema: {
                    classes: {
                        c: {
                            properties: {
                                ok:  { type: "SCALAR", componentType: "FLOAT32" },
                                bad: { type: "SCALAR", componentType: "UINT32" },
                            },
                        },
                    },
                },
                propertyTables: [
                    { class: "c", count: 3, properties: { ok: { values: 0 }, bad: { values: 1 } } },
                ],
            },
        },
    };

    const meta = StructuralMetadata.fromGltfJson( gjson, makeGetBinary( buffer ) );
    expect( meta ).toBeDefined();
    // bad は落ちて省かれ、ok は読める
    expect( meta.getFeatureProperties( 0 ) ).toEqual( { ok: 1.5 } );
    expect( meta.getFeatureProperties( 2 ) ).toEqual( { ok: 3.5 } );
} );


// PLATEAU 変換データの buildingDisasterRiskAttribute / keyValuePairAttribute は array: true の STRING で、arrayOffsets (feature ごとの要素数) と
// stringOffsets (各文字列のバイト範囲) の 2 段オフセットを持つ。
test( "StructuralMetadata decodes variable-length array STRING properties (PLATEAU *Attribute)", () => {
    // 3 features: arrayOffsets [0,1,1,3] → f0=["a"], f1=[], f2=["bb","ccc"]
    const array_offsets = new Uint32Array( [0, 1, 1, 3] );
    // 3 strings "a","bb","ccc" の値バイト内オフセット (total+1 = 4 個)
    const string_offsets = new Uint32Array( [0, 1, 3, 6] );
    const values = new TextEncoder().encode( "abbccc" ); // 6 bytes

    const buffer = new ArrayBuffer( values.byteLength + array_offsets.byteLength + string_offsets.byteLength );
    new Uint8Array( buffer, 0, values.byteLength ).set( values );
    new Uint8Array( buffer, values.byteLength, array_offsets.byteLength ).set( new Uint8Array( array_offsets.buffer ) );
    new Uint8Array( buffer, values.byteLength + array_offsets.byteLength, string_offsets.byteLength ).set( new Uint8Array( string_offsets.buffer ) );

    const gjson = {
        bufferViews: [
            { buffer: 0, byteOffset: 0, byteLength: values.byteLength },
            { buffer: 0, byteOffset: values.byteLength, byteLength: array_offsets.byteLength },
            { buffer: 0, byteOffset: values.byteLength + array_offsets.byteLength, byteLength: string_offsets.byteLength },
        ],
        extensions: {
            EXT_structural_metadata: {
                schema: {
                    classes: {
                        bldg: {
                            properties: {
                                risk: { type: "STRING", array: true },
                            },
                        },
                    },
                },
                propertyTables: [
                    {
                        class: "bldg",
                        count: 3,
                        properties: {
                            risk: {
                                values: 0,
                                arrayOffsets: 1, arrayOffsetType: "UINT32",
                                stringOffsets: 2, stringOffsetType: "UINT32",
                            },
                        },
                    },
                ],
            },
        },
    };

    const meta = StructuralMetadata.fromGltfJson( gjson, makeGetBinary( buffer ) );
    expect( meta ).toBeDefined();
    expect( meta.getFeatureProperties( 0 ) ).toEqual( { risk: ["a"] } );
    expect( meta.getFeatureProperties( 1 ) ).toEqual( { risk: [] } );
    expect( meta.getFeatureProperties( 2 ) ).toEqual( { risk: ["bb", "ccc"] } );
} );


test( "Tiles3DNodeContent.getFeatureProperties prefers structural metadata", () => {
    const scene = createSceneMock();
    const tileset = new Tiles3DTileset( {
        asset: { version: "1.1" },
        geometricError: 1,
        root: { boundingVolume: { box: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1] } },
    } );
    const node = new Tiles3DNode( scene, tileset, {
        boundingVolume: { box: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1] },
        content: { uri: "tile.glb" },
    } );
    const content = node.contents[0];

    content.setBatchTable( { height: [1, 2] } );
    const meta = StructuralMetadata.fromTransferable( {
        tables: [ { count: 2, columns: { height: [ 99, 100 ] } } ],
    } );
    content.setStructuralMetadata( meta, 0 );

    expect( content.getFeatureProperties( 0 ) ).toEqual( { height: 99 } );
    expect( content.batch_table ).toEqual( { height: [1, 2] } );
} );


test( "Tiles3DNodeContent.getFeatureProperties falls back to Batch Table arrays", () => {
    const scene = createSceneMock();
    const tileset = new Tiles3DTileset( {
        asset: { version: "1.0" },
        geometricError: 1,
        root: { boundingVolume: { box: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1] } },
    } );
    const node = new Tiles3DNode( scene, tileset, {
        boundingVolume: { box: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1] },
        content: { uri: "tile.b3dm" },
    } );
    const content = node.contents[0];
    content.setBatchTable( { usage: ["office", "residential"], height: [10, 20] } );

    expect( content.getFeatureProperties( 1 ) ).toEqual( {
        usage: "residential",
        height: 20,
    } );
} );


// 3dtiles-1.0-batch-table-binary (公開のサンプル) の実データ値。
// cartographic は DOUBLE VEC3、code は UNSIGNED_BYTE SCALAR で binary body に入る。
test( "Tiles3DNodeContent.getFeatureProperties reads Batch Table binary columns alongside JSON arrays", () => {
    const scene = createSceneMock();
    const tileset = new Tiles3DTileset( {
        asset: { version: "1.0" },
        geometricError: 1,
        root: { boundingVolume: { box: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1] } },
    } );
    const node = new Tiles3DNode( scene, tileset, {
        boundingVolume: { box: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1] },
        content: { uri: "tile.b3dm" },
    } );
    const content = node.contents[0];

    const cartographic = [
        [ -1.31968, 0.698874, 6.155801922082901 ],
        [ -1.3196832683949145, 0.6988615321420496, 13.410263679921627 ],
    ];
    const binary = new ArrayBuffer( 2 * 3 * 8 + 2 );
    const view = new DataView( binary );
    cartographic.forEach( ( v, i ) => v.forEach( ( x, c ) => view.setFloat64( i * 24 + c * 8, x, true ) ) );
    view.setUint8( 48, 255 );
    view.setUint8( 49, 255 );

    content.setBatchTable( {
        id: [ 0, 1 ],
        cartographic: { byteOffset: 0, componentType: "DOUBLE", type: "VEC3" },
        code: { byteOffset: 48, componentType: "UNSIGNED_BYTE", type: "SCALAR" },
    } );
    content.setBatchTableBinary( binary, 2 );

    expect( content.getFeatureProperties( 0 ) ).toEqual( { id: 0, cartographic: cartographic[0], code: 255 } );
    expect( content.getFeatureProperties( 1 ) ).toEqual( { id: 1, cartographic: cartographic[1], code: 255 } );
} );


// Styling「Variables」: Batch Table binary の VEC 列はスタイルでベクトル型、JSON 配列は Array のまま
test( "Tiles3DNodeContent.getFeatureProperties gives Batch Table binary VEC columns to the style as vectors", () => {
    const scene = createSceneMock();
    const tileset = new Tiles3DTileset( {
        asset: { version: "1.0" },
        geometricError: 1,
        root: { boundingVolume: { box: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1] } },
    } );
    const node = new Tiles3DNode( scene, tileset, {
        boundingVolume: { box: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1] },
        content: { uri: "tile.b3dm" },
    } );
    const content = node.contents[0];
    const binary = new Float32Array( [ 3, 4, 0,   0, 0, 2 ] ).buffer;
    content.setBatchTable( {
        pos: { byteOffset: 0, componentType: "FLOAT", type: "VEC3" },
        json_pos: [ [ 3, 4, 0 ], [ 0, 0, 2 ] ],
    } );
    content.setBatchTableBinary( binary, 2 );

    const style = Tiles3DStyle.fromJson( {
        show: "length(${pos}) > 4.0",
        color: "vec4(${pos} / length(${pos}), 1.0)",
    } );
    const r0 = style.evaluate( content.getFeatureProperties( 0 ) );
    expect( r0.show ).toBe( true );
    expect( r0.color ).toEqual( [ 0.6, 0.8, 0, 1 ] );
    expect( style.evaluate( content.getFeatureProperties( 1 ) ).show ).toBe( false );
    // JSON の配列の列はベクトルではない: length() はエラー
    expect( () => Tiles3DStyle.fromJson( { show: "length(${json_pos}) > 4.0" } ).evaluate( content.getFeatureProperties( 0 ) ) ).toThrow( /invalid arguments/ );
    expect( Tiles3DStyle.fromJson( { show: "${json_pos}[0] === 3" } ).evaluate( content.getFeatureProperties( 0 ) ).show ).toBe( true );
} );


// 敵対データへの防御: binary body を指す列の byteOffset/count が本体長を超えても、
// その列だけを諦めて JSON 配列の列は返し続ける (タイル全体を落とさない)。
test( "Tiles3DNodeContent.getFeatureProperties drops an out-of-range Batch Table binary column, keeps the rest", () => {
    const scene = createSceneMock();
    const tileset = new Tiles3DTileset( {
        asset: { version: "1.0" },
        geometricError: 1,
        root: { boundingVolume: { box: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1] } },
    } );
    const node = new Tiles3DNode( scene, tileset, {
        boundingVolume: { box: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1] },
        content: { uri: "tile.b3dm" },
    } );
    const content = node.contents[0];

    content.setBatchTable( {
        id: [ 0, 1 ],
        // DOUBLE VEC3 x 2 feature = 48 byte だが本体は 8 byte しかない
        cartographic: { byteOffset: 0, componentType: "DOUBLE", type: "VEC3" },
    } );
    content.setBatchTableBinary( new ArrayBuffer( 8 ), 2 );

    expect( content.getFeatureProperties( 0 ) ).toEqual( { id: 0 } );
} );


// count は glb の値そのもの。検証前に count 行を確保すると、バッファの無い glb 1 個でワーカが数 GB を確保して OOM 異常終了し、
// 応答が来ずスロットが LOADING のまま漏れて全ロードが停止する。確保より前に弾いていないと、このテストは終わらない (タイムアウトで落ちる)。
test( "StructuralMetadata rejects a row count no buffer can supply, before allocating", () => {
    const gjson = {
        bufferViews: [],
        extensions: {
            EXT_structural_metadata: {
                schema: { classes: { c: { properties: { h: { type: "SCALAR", componentType: "FLOAT32" } } } } },
                propertyTables: [ { class: "c", count: 2 ** 40, properties: { h: { values: 0 } } } ],
            },
        },
    };
    expect( () => StructuralMetadata.fromGltfJson( gjson, makeGetBinary() ) ).toThrow( /count/ );
} );


test( "StructuralMetadata uses the real buffer length, not the declared bufferView length", () => {
    // bufferView は 800 MB あると自称するが、実バッファは 8 バイト (= 2 行分) しかない
    const buffer = new ArrayBuffer( 8 );
    const gjson = {
        bufferViews: [ { buffer: 0, byteOffset: 0, byteLength: 800000000 } ],
        extensions: {
            EXT_structural_metadata: {
                schema: { classes: { c: { properties: { h: { type: "SCALAR", componentType: "FLOAT32" } } } } },
                propertyTables: [ { class: "c", count: 200000000, properties: { h: { values: 0 } } } ],
            },
        },
    };
    expect( () => StructuralMetadata.fromGltfJson( gjson, makeGetBinary( buffer ) ) ).toThrow( /count/ );
} );


test( "StructuralMetadata rejects a table with rows but no property to fill them", () => {
    const gjson = {
        bufferViews: [],
        extensions: {
            EXT_structural_metadata: {
                schema: { classes: { c: { properties: {} } } },
                propertyTables: [ { class: "c", count: 2 ** 40, properties: {} } ],
            },
        },
    };
    expect( () => StructuralMetadata.fromGltfJson( gjson, makeGetBinary() ) ).toThrow( /count/ );
} );


test( "StructuralMetadata rejects a count that is not a non-negative integer", () => {
    const makeJson = ( count ) => ( {
        bufferViews: [ { buffer: 0, byteOffset: 0, byteLength: 8 } ],
        extensions: {
            EXT_structural_metadata: {
                schema: { classes: { c: { properties: { h: { type: "SCALAR", componentType: "FLOAT32" } } } } },
                propertyTables: [ { class: "c", count, properties: { h: { values: 0 } } } ],
            },
        },
    } );
    const buffer = new ArrayBuffer( 8 );
    for ( const bad of [ -1, 1.5, NaN, Infinity, "2", 2 ** 60 ] ) {
        expect( () => StructuralMetadata.fromGltfJson( makeJson( bad ), makeGetBinary( buffer ) ) ).toThrow( /count/ );
    }
    const meta = StructuralMetadata.fromGltfJson( makeJson( 2 ), makeGetBinary( buffer ) );
    expect( meta.getFeatureProperties( 1 ) ).toEqual( { h: 0 } );
    // count 0 のテーブルは空で通る
    expect( StructuralMetadata.fromGltfJson( makeJson( 0 ), makeGetBinary( buffer ) ).getPropertyTableCount() ).toBe( 1 );
} );


// スキーマ無しで列をデコードすると全列が SCALAR + FLOAT32 になり、文字列や UINT16 の生バイトを float として読む。例外も警告も出ずに誤った数値が式へ流れるので、読めないものは落とす。
test( "StructuralMetadata disables metadata for an external schemaUri instead of guessing FLOAT32", () => {
    const warn = jest.spyOn( console, "warn" ).mockImplementation( () => {} );
    try {
        const buffer = new ArrayBuffer( 8 );
        const gjson = {
            bufferViews: [ { buffer: 0, byteOffset: 0, byteLength: 8 } ],
            extensions: {
                EXT_structural_metadata: {
                    schemaUri: "schema.json",
                    propertyTables: [ { class: "c", count: 2, properties: { h: { values: 0 } } } ],
                },
            },
        };
        expect( StructuralMetadata.fromGltfJson( gjson, makeGetBinary( buffer ) ) ).toBeUndefined();
        expect( warn ).toHaveBeenCalledTimes( 1 );
        expect( String( warn.mock.calls[0][0] ) ).toContain( "schemaUri" );

        // 同じ警告は繰り返さない (タイル毎に出すと console 自体が負荷になる)
        warn.mockClear();
        expect( StructuralMetadata.fromGltfJson( gjson, makeGetBinary( buffer ) ) ).toBeUndefined();
        expect( warn ).not.toHaveBeenCalled();

        // インラインの schema があれば schemaUri が併記されていても読む
        const inline = {
            bufferViews: [ { buffer: 0, byteOffset: 0, byteLength: 8 } ],
            extensions: {
                EXT_structural_metadata: {
                    schemaUri: "schema.json",
                    schema: { classes: { c: { properties: { h: { type: "SCALAR", componentType: "FLOAT32" } } } } },
                    propertyTables: [ { class: "c", count: 2, properties: { h: { values: 0 } } } ],
                },
            },
        };
        expect( StructuralMetadata.fromGltfJson( inline, makeGetBinary( buffer ) ).getFeatureProperties( 0 ) )
            .toEqual( { h: 0 } );
    }
    finally {
        warn.mockRestore();
    }
} );


test( "StructuralMetadata empties a table whose class is missing, keeping table indices", () => {
    const warn = jest.spyOn( console, "warn" ).mockImplementation( () => {} );
    try {
        const buffer = new Float32Array( [ 1, 2 ] ).buffer;
        const gjson = {
            bufferViews: [ { buffer: 0, byteOffset: 0, byteLength: 8 } ],
            extensions: {
                EXT_structural_metadata: {
                    schema: { classes: { good: { properties: { h: { type: "SCALAR", componentType: "FLOAT32" } } } } },
                    propertyTables: [
                        { class: "absent_class", count: 2, properties: { h: { values: 0 } } },
                        { class: "good", count: 2, properties: { h: { values: 0 } } },
                    ],
                },
            },
        };
        const meta = StructuralMetadata.fromGltfJson( gjson, makeGetBinary( buffer ) );
        // テーブル 0 は空 (誤読した値を返さない)
        expect( meta.getFeatureProperties( 0, 0 ) ).toBeUndefined();
        // 後続テーブルの索引はずれない (featureIds[].propertyTable が指すため)
        expect( meta.getPropertyTableCount() ).toBe( 2 );
        expect( meta.getFeatureProperties( 1, 1 ) ).toEqual( { h: 2 } );
        expect( String( warn.mock.calls[0][0] ) ).toContain( "absent_class" );
    }
    finally {
        warn.mockRestore();
    }
} );


test( "StructuralMetadata drops an ENUM column whose enum is missing from the schema", () => {
    const warn = jest.spyOn( console, "warn" ).mockImplementation( () => {} );
    try {
        // UINT16 の 2 値。enum 定義が引けないと FLOAT32 として読み、
        // 4 バイトを 1 要素に束ねた無意味な数値が式へ流れる。
        const buffer = new Uint16Array( [ 1, 2, 3, 4 ] ).buffer;
        const gjson = {
            bufferViews: [ { buffer: 0, byteOffset: 0, byteLength: 8 } ],
            extensions: {
                EXT_structural_metadata: {
                    schema: {
                        classes: { c: { properties: {
                            u: { type: "ENUM", enumType: "absent_enum" },
                            h: { type: "SCALAR", componentType: "UINT16" },
                        } } },
                        enums: {},
                    },
                    propertyTables: [ { class: "c", count: 2, properties: { u: { values: 0 }, h: { values: 0 } } } ],
                },
            },
        };
        const meta = StructuralMetadata.fromGltfJson( gjson, makeGetBinary( buffer ) );
        // enum 列だけが落ち、同じテーブルの他の列は残る
        expect( meta.getFeatureProperties( 0 ) ).toEqual( { h: 1 } );
        expect( String( warn.mock.calls[0][0] ) ).toContain( "absent_enum" );
    }
    finally {
        warn.mockRestore();
    }
} );


test( "StructuralMetadata drops a SCALAR column that declares no componentType", () => {
    const warn = jest.spyOn( console, "warn" ).mockImplementation( () => {} );
    try {
        const buffer = new Uint16Array( [ 7, 8, 9, 10 ] ).buffer;
        const gjson = {
            bufferViews: [ { buffer: 0, byteOffset: 0, byteLength: 8 } ],
            extensions: {
                EXT_structural_metadata: {
                    schema: { classes: { c: { properties: { h: { type: "SCALAR" } } } } },
                    propertyTables: [ { class: "c", count: 2, properties: { h: { values: 0 } } } ],
                },
            },
        };
        const meta = StructuralMetadata.fromGltfJson( gjson, makeGetBinary( buffer ) );
        expect( meta.getFeatureProperties( 0 ) ).toEqual( {} );
        expect( String( warn.mock.calls[0][0] ) ).toContain( "componentType" );
    }
    finally {
        warn.mockRestore();
    }
} );


// BOOLEAN 列は 1 バイトで 8 行を供給するので、列ごとのバッファ長検査だけでは複数テーブルで合計行数をいくらでも増やせる。
// 行は空でも数十バイト占めるため、glb 全体の合計にも上限を置く。
test( "StructuralMetadata caps the total number of rows across property tables", () => {
    const buffer = new ArrayBuffer( 200000 );   // BOOLEAN なら 160 万行を供給できる
    const makeJson = ( table_count ) => ( {
        bufferViews: [ { buffer: 0, byteOffset: 0, byteLength: 200000 } ],
        extensions: {
            EXT_structural_metadata: {
                schema: { classes: { c: { properties: { b: { type: "BOOLEAN" } } } } },
                propertyTables: new Array( table_count ).fill( 0 ).map( () => (
                    { class: "c", count: 600000, properties: { b: { values: 0 } } }
                ) ),
            },
        },
    } );
    // 1 テーブル分 (60 万行) は各列のバッファ長検査も合計上限も通る
    expect( StructuralMetadata.fromGltfJson( makeJson( 1 ), makeGetBinary( buffer ) ).getPropertyTableCount() ).toBe( 1 );
    // 2 テーブル (120 万行) は合計上限を超える
    expect( () => StructuralMetadata.fromGltfJson( makeJson( 2 ), makeGetBinary( buffer ) ) ).toThrow( /in total/ );
} );


function packBuffer( buffer_index, ...parts )
{
    const total = parts.reduce( ( n, p ) => n + p.byteLength, 0 );
    const buffer = new ArrayBuffer( total );
    const views = [];
    let offset = 0;
    for ( const part of parts ) {
        new Uint8Array( buffer, offset, part.byteLength )
            .set( new Uint8Array( part.buffer, part.byteOffset, part.byteLength ) );
        views.push( { buffer: buffer_index, byteOffset: offset, byteLength: part.byteLength } );
        offset += part.byteLength;
    }
    return { buffer, views };
}


/** 1 プロパティだけの propertyTable を持つ glTF ルート JSON を組む */
function metadataJson( { views, class_prop, count, prop_storage, enums } )
{
    return {
        bufferViews: views,
        extensions: {
            EXT_structural_metadata: {
                schema: {
                    classes: { c: { properties: { p: class_prop } } },
                    enums: enums,
                },
                propertyTables: [ { class: "c", count: count, properties: { p: prop_storage } } ],
            },
        },
    };
}


// glb は buffer を複数持てる。実装は `get_binary( bufferView.buffer ?? 0 )` を呼ぶので、索引を捨てると別バッファのバイト列を値として読む。
test( "StructuralMetadata reads the buffer named by bufferView.buffer", () => {
    const real = new Float32Array( [ 10.5, 20.25 ] );
    const packed = packBuffer( 1, real );   // bufferView は buffer 1 を指す
    const gjson = metadataJson( {
        views: packed.views,
        class_prop: { type: "SCALAR", componentType: "FLOAT32" },
        count: 2,
        prop_storage: { values: 0 },
    } );

    // 0 番は同じ長さの囮。索引を捨てるとこちらの値が返る
    const decoy = new Float32Array( [ -1, -2 ] );
    const meta = StructuralMetadata.fromGltfJson( gjson, makeGetBinary( decoy.buffer, packed.buffer ) );
    expect( meta.getFeatureProperties( 0 ) ).toEqual( { p: 10.5 } );
    expect( meta.getFeatureProperties( 1 ) ).toEqual( { p: 20.25 } );

    // 0 番が空の glb でも 1 番から読めること (索引を捨てると行数検証で落ちる)
    const meta2 = StructuralMetadata.fromGltfJson( gjson, makeGetBinary( new ArrayBuffer( 0 ), packed.buffer ) );
    expect( meta2.getFeatureProperties( 1 ) ).toEqual( { p: 20.25 } );

    // 索引の外を指す bufferView は「バッファ無し」= 列が落ちる (行数検証で throw)
    expect( () => StructuralMetadata.fromGltfJson( gjson, makeGetBinary( decoy.buffer ) ) ).toThrow( /count/ );
} );


// BOOLEAN 列は 1 バイトあたり 8 行の bit 列 (LSB が先頭行)。
test( "StructuralMetadata decodes BOOLEAN columns as a bit stream", () => {
    // 0b1101 → f0=true, f1=false, f2=true, f3=true。5 行目以降は次のバイトの bit0
    const bits = new Uint8Array( [ 0b00001101, 0b00000010 ] );
    const packed = packBuffer( 0, bits );
    const meta = StructuralMetadata.fromGltfJson( metadataJson( {
        views: packed.views,
        class_prop: { type: "BOOLEAN" },
        count: 10,
        prop_storage: { values: 0 },
    } ), makeGetBinary( packed.buffer ) );

    const flags = [];
    for ( let i = 0; i < 10; ++i ) {
        flags.push( meta.getFeatureProperties( i ).p );
    }
    expect( flags ).toEqual( [ true, false, true, true, false, false, false, false, false, true ] );
} );


// INT64 / UINT64 は BigInt64Array 経由で読み Number へ落とす。2^53 を超える値は
// 精度が落ちるが、値が黙って別のものに化けないことを固定する。
test( "StructuralMetadata decodes INT64 and UINT64 columns through BigInt", () => {
    const signed = new BigInt64Array( [ -5n, 1234567890123n ] );
    const packed_s = packBuffer( 0, signed );
    const meta_s = StructuralMetadata.fromGltfJson( metadataJson( {
        views: packed_s.views,
        class_prop: { type: "SCALAR", componentType: "INT64" },
        count: 2,
        prop_storage: { values: 0 },
    } ), makeGetBinary( packed_s.buffer ) );
    expect( meta_s.getFeatureProperties( 0 ) ).toEqual( { p: -5 } );
    expect( meta_s.getFeatureProperties( 1 ) ).toEqual( { p: 1234567890123 } );

    const unsigned = new BigUint64Array( [ 5n, 2n ** 53n ] );
    const packed_u = packBuffer( 0, unsigned );
    const meta_u = StructuralMetadata.fromGltfJson( metadataJson( {
        views: packed_u.views,
        class_prop: { type: "SCALAR", componentType: "UINT64" },
        count: 2,
        prop_storage: { values: 0 },
    } ), makeGetBinary( packed_u.buffer ) );
    expect( meta_u.getFeatureProperties( 0 ) ).toEqual( { p: 5 } );
    expect( meta_u.getFeatureProperties( 1 ) ).toEqual( { p: 2 ** 53 } );
} );


// 固定長配列 (`array: true` + class の `count: k`、arrayOffsets 無し) は
// 1 feature あたり k 要素。可変長 (arrayOffsets) 経路とは別のコードを通る。
test( "StructuralMetadata decodes fixed-length array columns from class count", () => {
    const values = new Uint16Array( [ 1, 2, 3, 4, 5, 6 ] );
    const packed = packBuffer( 0, values );
    const meta = StructuralMetadata.fromGltfJson( metadataJson( {
        views: packed.views,
        class_prop: { type: "SCALAR", componentType: "UINT16", array: true, count: 3 },
        count: 2,
        prop_storage: { values: 0 },
    } ), makeGetBinary( packed.buffer ) );

    expect( meta.getFeatureProperties( 0 ) ).toEqual( { p: [ 1, 2, 3 ] } );
    expect( meta.getFeatureProperties( 1 ) ).toEqual( { p: [ 4, 5, 6 ] } );
} );


// enum の `valueType` は省略可で、省略時の既定は UINT16 (仕様)。既定を取り違えると
// バイト列を別の幅で読み、値が黙って別の enum 名に化ける。
test( "StructuralMetadata defaults an enum valueType to UINT16", () => {
    const values = new Uint16Array( [ 2, 1 ] );
    const packed = packBuffer( 0, values );
    const enums = {
        Usage: { values: [ { name: "住宅", value: 1 }, { name: "商業施設", value: 2 } ] },
    };
    const meta = StructuralMetadata.fromGltfJson( metadataJson( {
        views: packed.views,
        class_prop: { type: "ENUM", enumType: "Usage" },
        count: 2,
        prop_storage: { values: 0 },
        enums,
    } ), makeGetBinary( packed.buffer ) );

    expect( meta.getFeatureProperties( 0 ) ).toEqual( { p: "商業施設" } );
    expect( meta.getFeatureProperties( 1 ) ).toEqual( { p: "住宅" } );

    // 明示した valueType はそのまま使われる (既定と同じ幅でないことを確かめる)
    const u8 = new Uint8Array( [ 1, 2 ] );
    const packed8 = packBuffer( 0, u8 );
    const meta8 = StructuralMetadata.fromGltfJson( metadataJson( {
        views: packed8.views,
        class_prop: { type: "ENUM", enumType: "Usage8" },
        count: 2,
        prop_storage: { values: 0 },
        enums: { Usage8: { valueType: "UINT8", values: enums.Usage.values } },
    } ), makeGetBinary( packed8.buffer ) );
    expect( meta8.getFeatureProperties( 0 ) ).toEqual( { p: "住宅" } );
    expect( meta8.getFeatureProperties( 1 ) ).toEqual( { p: "商業施設" } );

    // 未知の値は数値のまま (仕様)
    const unknown = new Uint16Array( [ 99 ] );
    const packed_x = packBuffer( 0, unknown );
    const meta_x = StructuralMetadata.fromGltfJson( metadataJson( {
        views: packed_x.views,
        class_prop: { type: "ENUM", enumType: "Usage" },
        count: 1,
        prop_storage: { values: 0 },
        enums,
    } ), makeGetBinary( packed_x.buffer ) );
    expect( meta_x.getFeatureProperties( 0 ) ).toEqual( { p: 99 } );
} );


// featureIds[] を読まず常に 0 番のテーブルを引くと、propertyTable が 2 つ以上ある glb で別テーブルの行が黙って混線する
// (建物の属性として道路の行が返る、といった誤りが無警告で起きる)。
test( "featureIdAttributeName picks _BATCHID, then _FEATURE_ID_0, then any _FEATURE_ID_N", () => {
    expect( featureIdAttributeName( [ "POSITION", "_BATCHID", "_FEATURE_ID_0" ] ) ).toBe( "_BATCHID" );
    expect( featureIdAttributeName( [ "POSITION", "_FEATURE_ID_2", "_FEATURE_ID_0" ] ) ).toBe( "_FEATURE_ID_0" );
    expect( featureIdAttributeName( [ "POSITION", "_FEATURE_ID_3" ] ) ).toBe( "_FEATURE_ID_3" );
    expect( featureIdAttributeName( [ "POSITION", "NORMAL" ] ) ).toBeUndefined();
    // 数字以外が付く紛らわしい名前は feature ID ではない
    expect( featureIdAttributeName( [ "_FEATURE_ID_X" ] ) ).toBeUndefined();
} );


test( "resolveFeatureIdBinding follows featureIds[].propertyTable of the used attribute", () => {
    const gjson = ( attributes, feature_ids ) => ( {
        meshes: [ { primitives: [ {
            attributes,
            extensions: { EXT_mesh_features: { featureIds: feature_ids } },
        } ] } ],
    } );

    // _FEATURE_ID_1 を使う primitive は attribute:1 のエントリの表を引く
    expect( resolveFeatureIdBinding( gjson(
        { POSITION: 0, _FEATURE_ID_1: 1 },
        [ { featureCount: 2, attribute: 0, propertyTable: 0 },
          { featureCount: 3, attribute: 1, propertyTable: 1 } ]
    ) ).property_table_index ).toBe( 1 );

    // _FEATURE_ID_0 なら attribute:0 のエントリ
    expect( resolveFeatureIdBinding( gjson(
        { POSITION: 0, _FEATURE_ID_0: 1 },
        [ { featureCount: 2, attribute: 0, propertyTable: 2 } ]
    ) ).property_table_index ).toBe( 2 );

    // 宣言が無い / propertyTable 省略 / 拡張ごと無い場合は 0
    expect( resolveFeatureIdBinding( gjson( { _FEATURE_ID_0: 1 }, [ { attribute: 0 } ] ) )
        .property_table_index ).toBe( 0 );
    expect( resolveFeatureIdBinding( { meshes: [ { primitives: [ { attributes: { _BATCHID: 0 } } ] } ] } )
        .property_table_index ).toBe( 0 );
    expect( resolveFeatureIdBinding( {} ).property_table_index ).toBe( 0 );
} );


test( "resolveFeatureIdBinding reports unsupported feature ID declarations", () => {
    const warn = jest.spyOn( console, "warn" ).mockImplementation( () => {} );
    try {
        // feature ID テクスチャは未対応。頂点属性側の指定だけを使う
        const with_texture = resolveFeatureIdBinding( {
            meshes: [ { primitives: [ {
                attributes: { _FEATURE_ID_0: 1 },
                extensions: { EXT_mesh_features: { featureIds: [
                    { attribute: 0, propertyTable: 1 },
                    { texture: { index: 0 }, propertyTable: 2 },
                ] } },
            } ] } ],
        } );
        expect( with_texture.property_table_index ).toBe( 1 );
        expect( with_texture.unsupported ).toContain( "feature ID textures" );

        // 暗黙 ID (attribute も texture も無い) と nullFeatureId
        const implicit = resolveFeatureIdBinding( {
            meshes: [ { primitives: [ {
                attributes: { _FEATURE_ID_0: 1 },
                extensions: { EXT_mesh_features: { featureIds: [
                    { featureCount: 4, offset: 0, repeat: 1 },
                    { attribute: 0, propertyTable: 0, nullFeatureId: 65535 },
                ] } },
            } ] } ],
        } );
        expect( implicit.unsupported ).toContain( "implicit feature IDs (offset / repeat)" );
        expect( implicit.unsupported ).toContain( "nullFeatureId" );

        // primitive ごとに別テーブルは表現できない。最初の primitive のものを使う
        const conflicting = resolveFeatureIdBinding( {
            meshes: [ { primitives: [
                { attributes: { _FEATURE_ID_0: 1 },
                  extensions: { EXT_mesh_features: { featureIds: [ { attribute: 0, propertyTable: 1 } ] } } },
                { attributes: { _FEATURE_ID_0: 2 },
                  extensions: { EXT_mesh_features: { featureIds: [ { attribute: 0, propertyTable: 3 } ] } } },
            ] } ],
        } );
        expect( conflicting.property_table_index ).toBe( 1 );
        expect( conflicting.unsupported ).toContain( "a different property table per primitive" );

        // 黙殺しない (警告は出す)
        expect( warn ).toHaveBeenCalled();

        // 対応できる宣言だけなら何も報告しない
        expect( resolveFeatureIdBinding( {
            meshes: [ { primitives: [ {
                attributes: { _FEATURE_ID_0: 1 },
                extensions: { EXT_mesh_features: { featureIds: [ { attribute: 0, propertyTable: 1 } ] } },
            } ] } ],
        } ).unsupported ).toEqual( [] );
    }
    finally {
        warn.mockRestore();
    }
} );


// 警告文にはデータ由来の名前 (class / enum) が入るので、記憶する件数に上限 (64) を置く。
// 警告の記憶はモジュール内で共有されるため、上限に達していても通る形 (<= 64) で確かめる
test( "StructuralMetadata bounds how many distinct warnings it remembers", () => {
    const warn = jest.spyOn( console, "warn" ).mockImplementation( () => {} );
    try {
        const buffer = new ArrayBuffer( 8 );
        for ( let i = 0; i < 300; ++i ) {
            StructuralMetadata.fromGltfJson( {
                bufferViews: [ { buffer: 0, byteOffset: 0, byteLength: 8 } ],
                extensions: {
                    EXT_structural_metadata: {
                        schema: { classes: {} },
                        propertyTables: [ { class: "hostile_class_" + i, count: 1, properties: {} } ],
                    },
                },
            }, makeGetBinary( buffer ) );
        }
        // 上限 (64) を超えて覚え続けない。既に他のテストで数件使っているので上限以下になる
        expect( warn.mock.calls.length ).toBeLessThanOrEqual( 64 );
        expect( warn.mock.calls.length ).toBeGreaterThan( 0 );
    }
    finally {
        warn.mockRestore();
    }
} );


// Batch Table の列名は第三者データ。`__proto__` や `toString` を普通の列名として扱う。
test( "Tiles3DNodeContent.getFeatureProperties keeps a __proto__ batch table column as plain data", () => {
    const { node } = createContentNodeMock();
    const content = new Tiles3DNodeContent( node, { uri: "tile.b3dm" } );
    // JSON.parse でないと __proto__ が own key にならない (第三者データと同じ経路)
    content.setBatchTable( JSON.parse( '{ "__proto__": [ "p0", "p1" ], "height": [ 3, 4 ] }' ) );

    const row = content.getFeatureProperties( 1 );

    expect( Object.getPrototypeOf( row ) ).toBe( Object.prototype );
    expect( Object.keys( row ).sort() ).toEqual( [ "__proto__", "height" ] );
    expect( Object.getOwnPropertyDescriptor( row, "__proto__" ).value ).toBe( "p1" );
    expect( row.height ).toBe( 4 );
} );


test( "Tiles3DNodeContent.getFeatureProperties keeps a __proto__ binary body column as plain data", () => {
    const { node } = createContentNodeMock();
    const content = new Tiles3DNodeContent( node, { uri: "tile.b3dm" } );
    content.setBatchTable( JSON.parse(
        '{ "__proto__": { "byteOffset": 0, "componentType": "UNSIGNED_BYTE", "type": "SCALAR" } }' ) );
    content.setBatchTableBinary( new Uint8Array( [ 7, 8 ] ).buffer, 2 );

    const row = content.getFeatureProperties( 1 );

    expect( Object.getPrototypeOf( row ) ).toBe( Object.prototype );
    expect( Object.getOwnPropertyDescriptor( row, "__proto__" ).value ).toBe( 8 );
} );


test( "Tiles3DNodeContent.getFeatureProperties does not treat an undecodable column named after an Object.prototype member as data", () => {
    const { node } = createContentNodeMock();
    const content = new Tiles3DNodeContent( node, { uri: "tile.b3dm" } );
    // 本体の範囲外を指して読めない列
    content.setBatchTable( { toString: { byteOffset: 100, componentType: "UNSIGNED_BYTE", type: "SCALAR" } } );
    content.setBatchTableBinary( new ArrayBuffer( 2 ), 2 );

    expect( content.getFeatureProperties( 0 ) ).toBeUndefined();
} );



// getFeatureProperties の出どころは EXT_structural_metadata と Batch Table (JSON 配列 / binary body)。
// binary の componentType の幅は 3D Tiles 1.0 の Batch Table の表による。

function createFeatureContent()
{
    const { node } = createContentNodeMock();
    return new Tiles3DNodeContent( node, { uri: "tile.b3dm" } );
}


/** 2 つの propertyTable: 0 番は height (2 行)、1 番は name (3 行) */
function twoTableMetadata()
{
    return StructuralMetadata.fromTransferable( {
        tables: [
            { count: 2, columns: { height: [ 11, 12 ] } },
            { count: 3, columns: { name: [ "a", "b", "c" ] } },
        ],
    } );
}


describe( "getFeatureProperties from EXT_structural_metadata only", () => {

    test( "reads property table 0 by default", () => {
        const content = createFeatureContent();
        content.setStructuralMetadata( twoTableMetadata() );

        expect( content.getFeatureProperties( 1 ) ).toEqual( { height: 12 } );
    } );

    test( "reads the property table given to setStructuralMetadata", () => {
        const content = createFeatureContent();
        content.setStructuralMetadata( twoTableMetadata(), 1 );

        expect( content.getFeatureProperties( 2 ) ).toEqual( { name: "c" } );
    } );

    test( "returns undefined for a property table index past the tables", () => {
        const content = createFeatureContent();
        content.setStructuralMetadata( twoTableMetadata(), 2 );

        expect( content.getFeatureProperties( 0 ) ).toBeUndefined();
    } );

    test( "marks a VEC column value as a style vector and a SCALAR value as a plain number", () => {
        const content = createFeatureContent();
        content.setStructuralMetadata( StructuralMetadata.fromTransferable( {
            tables: [ { count: 2, columns: { pos: [ [ 1, 2, 3 ], [ 4, 5, 6 ] ], height: [ 7, 8 ] }, vector_columns: [ "pos" ] } ],
        } ) );

        const row = content.getFeatureProperties( 1 );

        expect( row ).toEqual( { pos: [ 4, 5, 6 ], height: 8 } );
        expect( isStyleVector( row.pos ) ).toBe( true );
        expect( isStyleVector( row.height ) ).toBe( false );
    } );

    test( "marks every element of a VEC array column as a style vector", () => {
        const content = createFeatureContent();
        content.setStructuralMetadata( StructuralMetadata.fromTransferable( {
            tables: [ { count: 1, columns: { path: [ [ [ 1, 2 ], [ 3, 4 ] ] ] }, vector_array_columns: [ "path" ] } ],
        } ) );

        const row = content.getFeatureProperties( 0 );

        expect( row.path ).toEqual( [ [ 1, 2 ], [ 3, 4 ] ] );
        expect( isStyleVector( row.path ) ).toBe( false );
        expect( row.path.map( isStyleVector ) ).toEqual( [ true, true ] );
    } );

    test( "returns a fresh vector on every call and leaves the column unmarked", () => {
        const column = [ [ 1, 2, 3 ] ];
        const content = createFeatureContent();
        content.setStructuralMetadata( StructuralMetadata.fromTransferable( {
            tables: [ { count: 1, columns: { pos: column }, vector_columns: [ "pos" ] } ],
        } ) );

        expect( content.getFeatureProperties( 0 ).pos ).not.toBe( content.getFeatureProperties( 0 ).pos );
        expect( isStyleVector( column[0] ) ).toBe( false );
    } );

} );


describe( "getFeatureProperties from Batch Table JSON only", () => {

    test( "reads only the array columns and skips per-tileset values", () => {
        const content = createFeatureContent();
        // 配列でも binary の記述でもない値は列ではない
        content.setBatchTable( { usage: [ "office", "shop" ], owner: "city", extras: { note: 1 } } );

        expect( content.getFeatureProperties( 1 ) ).toEqual( { usage: "shop" } );
    } );

    test( "gives a nested JSON array as a plain array, not a style vector", () => {
        const content = createFeatureContent();
        content.setBatchTable( { pos: [ [ 1, 2, 3 ], [ 4, 5, 6 ] ] } );

        const row = content.getFeatureProperties( 0 );

        expect( row.pos ).toEqual( [ 1, 2, 3 ] );
        expect( isStyleVector( row.pos ) ).toBe( false );
    } );

    test( "returns undefined when the batch table has no array column", () => {
        const content = createFeatureContent();
        content.setBatchTable( { owner: "city" } );

        expect( content.getFeatureProperties( 0 ) ).toBeUndefined();
    } );

    test( "returns undefined for an empty batch table", () => {
        const content = createFeatureContent();
        content.setBatchTable( {} );

        expect( content.getFeatureProperties( 0 ) ).toBeUndefined();
    } );

} );


describe( "getFeatureProperties from Batch Table binary only", () => {

    // 符号・桁で読み違いが分かる値。DOUBLE は float32 で表せない値にする
    const BINARY_SPEC = {
        BYTE:           { bytes: 1, set: "setInt8",    values: [ -5, 7, -128, 127, 3, -9, 100, -100 ] },
        UNSIGNED_BYTE:  { bytes: 1, set: "setUint8",   values: [ 200, 3, 255, 1, 128, 9, 77, 250 ] },
        SHORT:          { bytes: 2, set: "setInt16",   values: [ -30000, 12, 32767, -2, 300, -301, 5, -32768 ] },
        UNSIGNED_SHORT: { bytes: 2, set: "setUint16",  values: [ 60000, 4, 65535, 9, 256, 1000, 40000, 2 ] },
        INT:            { bytes: 4, set: "setInt32",   values: [ -100000, 7, 2147483647, -3, 65536, -70000, 1, -2147483648 ] },
        UNSIGNED_INT:   { bytes: 4, set: "setUint32",  values: [ 4000000000, 5, 70000, 11, 65536, 3, 4294967295, 8 ] },
        FLOAT:          { bytes: 4, set: "setFloat32", values: [ 1.5, -2.25, 1024.125, 0.5, -0.75, 3, 8.25, -16.5 ] },
        DOUBLE:         { bytes: 8, set: "setFloat64", values: [ 0.1, -0.2, 1e300, 1 / 3, -7.125, 2.5e-10, 42, -1 ] },
    };

    const TYPES = { s: [ "SCALAR", 1 ], v2: [ "VEC2", 2 ], v3: [ "VEC3", 3 ], v4: [ "VEC4", 4 ] };

    /** 2 feature の SCALAR / VEC2 / VEC3 / VEC4 列を順に詰めた binary body と、feature 1 の期待値 */
    function binaryTable( component_type )
    {
        const spec = BINARY_SPEC[component_type];
        const batch_table = {};
        const expected = {};
        const writes = [];
        let offset = 0;
        let k = 0;
        for ( const [ key, [ type, n ] ] of Object.entries( TYPES ) ) {
            batch_table[key] = { byteOffset: offset, componentType: component_type, type };
            const rows = [ 0, 1 ].map( () => Array.from( { length: n }, () => spec.values[k++ % spec.values.length] ) );
            rows.forEach( ( row, i ) => row.forEach( ( v, c ) => writes.push( [ offset + ( i * n + c ) * spec.bytes, v ] ) ) );
            expected[key] = n === 1 ? rows[1][0] : rows[1];
            offset += 2 * n * spec.bytes;
        }
        const binary = new ArrayBuffer( offset );
        const view = new DataView( binary );
        writes.forEach( ( [ o, v ] ) => view[spec.set]( o, v, true ) );
        return { batch_table, binary, expected };
    }

    test.each( Object.keys( BINARY_SPEC ) )( "decodes SCALAR, VEC2, VEC3 and VEC4 %s columns", ( component_type ) => {
        const { batch_table, binary, expected } = binaryTable( component_type );
        const content = createFeatureContent();
        content.setBatchTable( batch_table );
        content.setBatchTableBinary( binary, 2 );

        expect( content.getFeatureProperties( 1 ) ).toEqual( expected );
    } );

    test.each( Object.keys( BINARY_SPEC ) )( "marks VEC columns of %s as style vectors and SCALAR as a plain number", ( component_type ) => {
        const { batch_table, binary } = binaryTable( component_type );
        const content = createFeatureContent();
        content.setBatchTable( batch_table );
        content.setBatchTableBinary( binary, 2 );

        const row = content.getFeatureProperties( 0 );

        expect( [ row.s, row.v2, row.v3, row.v4 ].map( isStyleVector ) ).toEqual( [ false, true, true, true ] );
    } );

    test( "ignores binary columns when the batch length is not given", () => {
        const content = createFeatureContent();
        content.setBatchTable( { code: { byteOffset: 0, componentType: "UNSIGNED_BYTE", type: "SCALAR" } } );
        content.setBatchTableBinary( new Uint8Array( [ 7, 8 ] ).buffer );

        expect( content.getFeatureProperties( 0 ) ).toBeUndefined();
    } );

    // 列のデコード結果は content が保持するが、行に入るベクトルはその複製 (呼び出し側が書き換えても次の行に残らない)
    test( "returns a fresh vector on every call", () => {
        const content = createFeatureContent();
        content.setBatchTable( { pos: { byteOffset: 0, componentType: "FLOAT", type: "VEC2" } } );
        content.setBatchTableBinary( new Float32Array( [ 1.5, 2.5 ] ).buffer, 1 );

        const first = content.getFeatureProperties( 0 ).pos;
        first[0] = 99;

        const second = content.getFeatureProperties( 0 ).pos;
        expect( second ).not.toBe( first );
        expect( second ).toEqual( [ 1.5, 2.5 ] );
        expect( isStyleVector( second ) ).toBe( true );
    } );

    test( "decodes the binary body again after setBatchTable replaces the descriptors", () => {
        const content = createFeatureContent();
        content.setBatchTableBinary( new Uint8Array( [ 7, 8 ] ).buffer, 1 );
        content.setBatchTable( { code: { byteOffset: 0, componentType: "UNSIGNED_BYTE", type: "SCALAR" } } );
        expect( content.getFeatureProperties( 0 ) ).toEqual( { code: 7 } );

        content.setBatchTable( { code: { byteOffset: 1, componentType: "UNSIGNED_BYTE", type: "SCALAR" } } );

        expect( content.getFeatureProperties( 0 ) ).toEqual( { code: 8 } );
    } );

} );


describe( "getFeatureProperties with both sources", () => {

    function bothSources()
    {
        const content = createFeatureContent();
        content.setBatchTable( {
            usage: [ "office", "shop", "house" ],
            code: { byteOffset: 0, componentType: "UNSIGNED_BYTE", type: "SCALAR" },
        } );
        content.setBatchTableBinary( new Uint8Array( [ 21, 22, 23 ] ).buffer, 3 );
        content.setStructuralMetadata( twoTableMetadata() );
        return content;
    }

    test( "uses only EXT_structural_metadata and does not merge Batch Table columns", () => {
        expect( bothSources().getFeatureProperties( 1 ) ).toEqual( { height: 12 } );
    } );

    test( "does not fall back to the Batch Table for a feature past the property table", () => {
        // propertyTable 0 は 2 行、Batch Table は 3 行
        expect( bothSources().getFeatureProperties( 2 ) ).toBeUndefined();
    } );

    test( "does not fall back to the Batch Table for a property table index past the tables", () => {
        const content = bothSources();
        content.setStructuralMetadata( twoTableMetadata(), 5 );

        expect( content.getFeatureProperties( 0 ) ).toBeUndefined();
    } );

    test( "uses the Batch Table again after the structural metadata is cleared", () => {
        const content = bothSources();
        content.setStructuralMetadata( undefined );

        expect( content.getFeatureProperties( 2 ) ).toEqual( { usage: "house", code: 23 } );
    } );

} );


describe( "getFeatureProperties for a feature id outside the rows", () => {

    function structuralContent()
    {
        const content = createFeatureContent();
        content.setStructuralMetadata( twoTableMetadata() );
        return content;
    }

    function jsonContent()
    {
        const content = createFeatureContent();
        content.setBatchTable( { height: [ 11, 12 ] } );
        return content;
    }

    function binaryContent()
    {
        const content = createFeatureContent();
        content.setBatchTable( { code: { byteOffset: 0, componentType: "UNSIGNED_BYTE", type: "SCALAR" } } );
        content.setBatchTableBinary( new Uint8Array( [ 21, 22 ] ).buffer, 2 );
        return content;
    }

    // 行は 0 以上 feature 数未満の整数だけ。出どころによらず同じ
    const OUTSIDE_IDS = [ [ "the row count", 2 ], [ "a negative id", -1 ], [ "a non-integer id", 0.5 ], [ "NaN", NaN ] ];

    test.each( OUTSIDE_IDS )( "EXT_structural_metadata returns undefined for %s", ( _label, feature_id ) => {
        expect( structuralContent().getFeatureProperties( feature_id ) ).toBeUndefined();
    } );

    test.each( OUTSIDE_IDS )( "Batch Table JSON returns undefined for %s", ( _label, feature_id ) => {
        expect( jsonContent().getFeatureProperties( feature_id ) ).toBeUndefined();
    } );

    test.each( OUTSIDE_IDS )( "Batch Table binary returns undefined for %s", ( _label, feature_id ) => {
        expect( binaryContent().getFeatureProperties( feature_id ) ).toBeUndefined();
    } );

    test( "Batch Table JSON without BATCH_LENGTH takes its row count from the longest array column", () => {
        const content = createFeatureContent();
        content.setBatchTable( { height: [ 11, 12 ], name: [ "a" ] } );

        expect( content.getFeatureProperties( 1 ) ).toStrictEqual( { height: 12, name: undefined } );
        expect( content.getFeatureProperties( 2 ) ).toBeUndefined();
    } );

} );


test( "getFeatureProperties returns undefined without structural metadata or a batch table", () => {
    expect( createFeatureContent().getFeatureProperties( 0 ) ).toBeUndefined();
} );
