// glb と b3dm のヘッダの検査 (validateGlbHeader / validateTileHeader)

import { validateB3dmHeader } from "../dist/es/3dtiles/validateTileHeader";
import { validateGlbHeader } from "../dist/es/gltf/validateGlbHeader";
import { GLB_JSON, GLB_BIN, pad4, createGlbBytes, createMinimalGlb, createB3dmBytes, feature_table_json } from "./helpers/tiles3d_bytes";


// glTF 2.0「Binary glTF Layout」: magic は "glTF"、version は 2、length はヘッダと全 chunk の合計、
// chunk は 4 バイト境界、JSON chunk が最初で BIN chunk は 2 番目
test( "validateGlbHeader accepts a conformant glb and reports each header inconsistency", () => {
    const json = pad4( new TextEncoder().encode( "{\"asset\":{\"version\":\"2.0\"}}" ), 0x20 );
    const bin = new Uint8Array( 16 );
    const ok = createGlbBytes( [ { type: GLB_JSON, data: json }, { type: GLB_BIN, data: bin } ] );
    expect( validateGlbHeader( ok ) ).toBeUndefined();
    expect( validateGlbHeader( createGlbBytes( [ { type: GLB_JSON, data: json } ] ) ) ).toBeUndefined();
    // 未知の型の chunk は 3 番目以降なら無視する (仕様)
    expect( validateGlbHeader( createGlbBytes( [ { type: GLB_JSON, data: json }, { type: GLB_BIN, data: bin }, { type: 0x12345678, data: bin } ] ) ) ).toBeUndefined();
    // 長さ 0 の BIN chunk
    expect( validateGlbHeader( createGlbBytes( [ { type: GLB_JSON, data: json }, { type: GLB_BIN, data: new Uint8Array( 0 ) } ] ) ) ).toBeUndefined();

    const total = ok.byteLength;
    const cases = [
        [ "length one byte long", createGlbBytes( [ { type: GLB_JSON, data: json }, { type: GLB_BIN, data: bin } ], { length: total + 1 } ), /length .* exceeds/ ],
        [ "length one byte short", createGlbBytes( [ { type: GLB_JSON, data: json }, { type: GLB_BIN, data: bin } ], { length: total - 1 } ), /length .* does not match/ ],
        [ "buffer longer than length", ok.slice( 0 ).constructor === ArrayBuffer ? ( () => { const b = new Uint8Array( total + 4 ); b.set( new Uint8Array( ok ) ); return b.buffer; } )() : ok, /does not match/ ],
        [ "version 1", createGlbBytes( [ { type: GLB_JSON, data: json } ], { version: 1 } ), /version 1/ ],
        [ "version 3", createGlbBytes( [ { type: GLB_JSON, data: json } ], { version: 3 } ), /version 3/ ],
        [ "wrong magic", createGlbBytes( [ { type: GLB_JSON, data: json } ], { magic: 0x46546C66 } ), /magic/ ],
        [ "BIN chunk first", createGlbBytes( [ { type: GLB_BIN, data: bin }, { type: GLB_JSON, data: json } ] ), /first chunk is not the JSON/ ],
        [ "two JSON chunks", createGlbBytes( [ { type: GLB_JSON, data: json }, { type: GLB_JSON, data: json } ] ), /second JSON chunk/ ],
        [ "BIN chunk third", createGlbBytes( [ { type: GLB_JSON, data: json }, { type: 0x12345678, data: bin }, { type: GLB_BIN, data: bin } ] ), /BIN chunk is chunk 2/ ],
        [ "chunk length past the end", createGlbBytes( [ { type: GLB_JSON, data: json, length: json.length + 4 } ] ), /runs past/ ],
        [ "chunk length 0xFFFFFFFF (negative as int32)", createGlbBytes( [ { type: GLB_JSON, data: json, length: 0xFFFFFFFF } ] ), /runs past/ ],
        [ "unaligned chunk length", createGlbBytes( [ { type: GLB_JSON, data: json, length: json.length - 1 }, { type: GLB_BIN, data: new Uint8Array( 1 ) } ] ), /multiple of 4/ ],
        [ "header only", createGlbBytes( [] ), /no room for the JSON chunk/ ],
        [ "truncated header", ok.slice( 0, 11 ), /shorter than the 12-byte header/ ],
        [ "empty", new ArrayBuffer( 0 ), /shorter/ ],
        [ "truncated chunk header", ok.slice( 0, 16 ), /exceeds/ ],
    ];
    for ( const [ name, buffer, pattern ] of cases ) {
        const error = validateGlbHeader( buffer );
        expect( [ name, error ] ).toEqual( [ name, expect.stringMatching( pattern ) ] );
    }
} );


// 3D Tiles「Batched 3D Model」Header / Padding: byteLength はタイル全体、各セクション長の合計の後に glb、
// glb の後ろの 0 埋めは byteLength の 8 バイト境界合わせのために許される
test( "validateB3dmHeader accepts trailing padding and reports header and section mismatches", () => {
    const glb = createMinimalGlb();
    const ft = feature_table_json( { BATCH_LENGTH: 0 } );
    const bt = feature_table_json( { id: [ 0 ] } );

    expect( validateB3dmHeader( createB3dmBytes( glb, { feature_json: ft } ) ) ).toBeUndefined();
    expect( validateB3dmHeader( createB3dmBytes( glb, { feature_json: ft, trailing: 4 } ) ) ).toBeUndefined();
    expect( validateB3dmHeader( createB3dmBytes( glb, { feature_json: ft, feature_binary: new Uint8Array( 8 ), batch_json: bt, batch_binary: new Uint8Array( 16 ) } ) ) ).toBeUndefined();
    expect( validateB3dmHeader( createB3dmBytes( glb ) ) ).toBeUndefined();

    const cases = [
        [ "byteLength one byte long", createB3dmBytes( glb, { feature_json: ft, header: { byteLength: 28 + ft.length + glb.byteLength + 1 } } ), /byteLength .* does not match/ ],
        [ "byteLength one byte short", createB3dmBytes( glb, { feature_json: ft, header: { byteLength: 28 + ft.length + glb.byteLength - 1 } } ), /byteLength .* does not match/ ],
        [ "version 2", createB3dmBytes( glb, { feature_json: ft, header: { version: 2 } } ), /version 2/ ],
        [ "version 0", createB3dmBytes( glb, { feature_json: ft, header: { version: 0 } } ), /version 0/ ],
        [ "sections exceed byteLength", createB3dmBytes( glb, { feature_json: ft, header: { featureTableJSONByteLength: ft.length + glb.byteLength + 8 } } ), /beyond byteLength/ ],
        [ "sections swallow the glb", createB3dmBytes( glb, { feature_json: ft, header: { featureTableBinaryByteLength: glb.byteLength } } ), /glb: .* shorter than/ ],
        [ "section length 0xFFFFFFFF", createB3dmBytes( glb, { feature_json: ft, header: { batchTableJSONByteLength: 0xFFFFFFFF } } ), /beyond byteLength/ ],
        [ "batch table binary without JSON", createB3dmBytes( glb, { feature_json: ft, batch_binary: new Uint8Array( 8 ) } ), /batchTableBinaryByteLength 8 without/ ],
        [ "glb longer than the remaining bytes", createB3dmBytes( createGlbBytes( [ { type: GLB_JSON, data: pad4( new Uint8Array( 4 ), 0x20 ) } ], { length: 64 } ), { feature_json: ft } ), /glb: length 64 exceeds/ ],
        [ "glb of version 1 inside", createB3dmBytes( createGlbBytes( [ { type: GLB_JSON, data: pad4( new Uint8Array( 4 ), 0x20 ) } ], { version: 1 } ), { feature_json: ft } ), /glb: version 1/ ],
        [ "wrong magic", ( () => { const b = createB3dmBytes( glb ); new Uint8Array( b )[0] = 0x42; return b; } )(), /magic/ ],
        [ "header only", createB3dmBytes( new ArrayBuffer( 0 ) ), /glb: 0 bytes is shorter/ ],
        [ "truncated header", createB3dmBytes( glb ).slice( 0, 27 ), /shorter than the 28-byte header/ ],
        [ "empty", new ArrayBuffer( 0 ), /shorter than the 28-byte header/ ],
    ];
    for ( const [ name, buffer, pattern ] of cases ) {
        const error = validateB3dmHeader( buffer );
        expect( [ name, error ] ).toEqual( [ name, expect.stringMatching( pattern ) ] );
    }
} );
