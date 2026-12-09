// B3dmLoader は dist/es に出ないワーカ専用モジュールなので、ビルド済みワーカバンドルを実行して message ハンドラへ b3dm を渡す
import { postToMeshWorker } from "./helpers/tiles3d_worker";


function align4( n )
{
    return Math.ceil( n / 4 ) * 4;
}


function createGlb( options = {} )
{
    const positions = new Float32Array( [ 0, 0, 0, 1, 0, 0, 0, 0, 1 ] );
    const batch_ids = new Float32Array( [ 0, 0, 1 ] );
    const indices = new Uint16Array( [ 0, 1, 2 ] );

    const parts = [
        new Uint8Array( positions.buffer ),
        new Uint8Array( batch_ids.buffer ),
        new Uint8Array( indices.buffer ),
    ];

    const buffer_views = [];
    let offset = 0;
    for ( const part of parts ) {
        buffer_views.push( { buffer: 0, byteOffset: offset, byteLength: part.byteLength } );
        offset = align4( offset + part.byteLength );
    }
    const bin = new Uint8Array( offset );
    for ( let i = 0; i < parts.length; ++i ) {
        bin.set( parts[i], buffer_views[i].byteOffset );
    }

    const gltf = {
        asset: { version: "2.0" },
        scene: 0,
        scenes: [ { nodes: [ 0 ] } ],
        nodes: [ { mesh: 0 } ],
        meshes: [ { primitives: [ {
            attributes: { POSITION: 0, _BATCHID: 1 },
            indices: 2,
            material: 0,
            mode: 4,
        } ] } ],
        materials: [ { pbrMetallicRoughness: {
            baseColorFactor: [ 1, 1, 1, 1 ], metallicFactor: 0, roughnessFactor: 1,
        } } ],
        buffers: [ { byteLength: bin.byteLength } ],
        bufferViews: buffer_views,
        accessors: [
            { bufferView: 0, componentType: 5126, count: 3, type: "VEC3", min: [0, 0, 0], max: [1, 0, 1] },
            { bufferView: 1, componentType: 5126, count: 3, type: "SCALAR" },
            { bufferView: 2, componentType: 5123, count: 3, type: "SCALAR" },
        ],
    };
    if ( options.extensions ) {
        gltf.extensions = options.extensions;
    }
    if ( options.extensionsUsed ) {
        gltf.extensionsUsed = options.extensionsUsed;
    }

    let json_bytes = new TextEncoder().encode( JSON.stringify( gltf ) );
    if ( json_bytes.length % 4 !== 0 ) {
        const padded = new Uint8Array( align4( json_bytes.length ) );
        padded.fill( 0x20 );
        padded.set( json_bytes );
        json_bytes = padded;
    }

    const total = 12 + 8 + json_bytes.length + 8 + bin.byteLength;
    const glb = new Uint8Array( total );
    const view = new DataView( glb.buffer );
    view.setUint32( 0, 0x46546c67, true );   // "glTF"
    view.setUint32( 4, 2, true );
    view.setUint32( 8, total, true );
    view.setUint32( 12, json_bytes.length, true );
    view.setUint32( 16, 0x4e4f534a, true );  // "JSON"
    glb.set( json_bytes, 20 );
    const bin_head = 20 + json_bytes.length;
    view.setUint32( bin_head, bin.byteLength, true );
    view.setUint32( bin_head + 4, 0x004e4942, true );  // "BIN"
    glb.set( bin, bin_head + 8 );

    return glb;
}


function createB3dm( options = {} )
{
    const encoder = new TextEncoder();
    const pad = bytes => {
        if ( bytes.byteLength % 4 === 0 ) return bytes;
        const out = new Uint8Array( align4( bytes.byteLength ) );
        out.fill( 0x20 );
        out.set( bytes );
        return out;
    };

    const ft = options.feature_table ? pad( encoder.encode( JSON.stringify( options.feature_table ) ) ) : new Uint8Array( 0 );
    const ftb = options.feature_table_binary ? pad( options.feature_table_binary ) : new Uint8Array( 0 );
    const bt = options.batch_table ? pad( encoder.encode( JSON.stringify( options.batch_table ) ) ) : new Uint8Array( 0 );
    const btb = options.batch_table_binary ? pad( options.batch_table_binary ) : new Uint8Array( 0 );
    const glb = options.glb ?? createGlb();

    const total = 28 + ft.byteLength + ftb.byteLength + bt.byteLength + btb.byteLength + glb.byteLength;
    const out = new Uint8Array( total );
    const view = new DataView( out.buffer );

    view.setUint32( 0, 0x6d643362, true );   // "b3dm"
    view.setUint32( 4, 1, true );            // version
    view.setUint32( 8, total, true );        // byteLength
    view.setUint32( 12, ft.byteLength, true );
    view.setUint32( 16, ftb.byteLength, true );
    view.setUint32( 20, bt.byteLength, true );
    view.setUint32( 24, btb.byteLength, true );

    let cursor = 28;
    out.set( ft, cursor );  cursor += ft.byteLength;
    out.set( ftb, cursor ); cursor += ftb.byteLength;
    out.set( bt, cursor );  cursor += bt.byteLength;
    out.set( btb, cursor ); cursor += btb.byteLength;
    out.set( glb, cursor );

    return out;
}


function loadInWorker( b3dm, transform )
{
    const identity = [ 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1 ];
    return postToMeshWorker( {
        buffer: b3dm.buffer.slice( b3dm.byteOffset, b3dm.byteOffset + b3dm.byteLength ),
        box_center: [ 0, 0, 0 ],
        box_size: [ 1, 1, 1 ],
        transform: transform ?? identity,
        mesh_type: "b3dm",
        max_texture_size: 4096,
    } );
}


/** 東京付近の ECEF。原点付近だと itrfToGocs が退化するので実在の座標を使う */
const RTC = [ -3959512.825675234, 3352520.7834948446, 3697479.6970841144 ];

/** glTF 側の CESIUM_RTC に使うオフセット (加算されたかどうかが見える大きさ) */
const GLTF_CENTER = [ 1000, 2000, 3000 ];


function positionsOf( message )
{
    expect( message.error ).toBeUndefined();
    const positions = new Float32Array( message.model_data[0].vertices.positions.buffer );
    expect( positions.length ).toBe( 9 );
    return [ ...positions ];
}


async function positionsFor( { rtc_center, gltf_center, declare_extension = true } )
{
    const glb = gltf_center
        ? createGlb( {
            extensionsUsed: declare_extension ? [ "CESIUM_RTC" ] : undefined,
            extensions: { CESIUM_RTC: { center: [ ...gltf_center ] } },
        } )
        : createGlb();
    const feature_table = rtc_center
        ? { BATCH_LENGTH: 1, RTC_CENTER: rtc_center }
        : { BATCH_LENGTH: 1 };

    return positionsOf( await loadInWorker( createB3dm( { feature_table, glb } ) ) );
}


// feature table の RTC_CENTER は CESIUM_RTC と同じ局所原点として頂点に加わる。
test( "b3dm RTC_CENTER places the geometry like an equivalent glTF CESIUM_RTC", async () => {
    const from_feature_table = await positionsFor( { rtc_center: RTC } );
    const from_gltf_extension = await positionsFor( { gltf_center: RTC } );

    expect( from_feature_table ).toEqual( from_gltf_extension );
    // 中心が効いていること (原点のままなら座標は 1 未満に留まる)
    expect( Math.hypot( ...from_feature_table.slice( 0, 3 ) ) ).toBeGreaterThan( 1e6 );
} );


// CESIUM_RTC と RTC_CENTER の併用は両方が加算される。収録 fixture には併用が無いので合成データで見る。
test( "b3dm RTC_CENTER is added to an existing glTF CESIUM_RTC, not substituted", async () => {
    const both = await positionsFor( { rtc_center: RTC, gltf_center: GLTF_CENTER } );
    const summed = await positionsFor( {
        gltf_center: [ GLTF_CENTER[0] + RTC[0], GLTF_CENTER[1] + RTC[1], GLTF_CENTER[2] + RTC[2] ],
    } );
    const substituted = await positionsFor( { gltf_center: RTC } );

    expect( both ).toEqual( summed );
    expect( both ).not.toEqual( substituted );
} );


// extensionsUsed に載っていない extension は Context が捨てる (仕様どおり)。
// その場合 CESIUM_RTC は「無い」ものとして扱われ、RTC_CENTER だけが効く。
test( "b3dm ignores a glTF CESIUM_RTC that is not declared in extensionsUsed", async () => {
    const undeclared = await positionsFor( {
        rtc_center: RTC, gltf_center: GLTF_CENTER, declare_extension: false,
    } );
    const rtc_only = await positionsFor( { rtc_center: RTC } );

    expect( undeclared ).toEqual( rtc_only );
} );


// Feature Table の大域値は JSON の値でも binary body 参照 (`{ byteOffset }`) でもよい (featureTable.schema.json の
// globalPropertyCartesian3 / globalPropertyInteger)。成分型は b3dm の表のとおり RTC_CENTER が float32[3]、BATCH_LENGTH が uint32
function featureTableBinary( { rtc_center, rtc_offset = 8, batch_length } )
{
    const bytes = new Uint8Array( 24 );
    const view = new DataView( bytes.buffer );
    if ( batch_length !== undefined ) view.setUint32( 0, batch_length, true );
    if ( rtc_center ) rtc_center.forEach( ( v, i ) => view.setFloat32( rtc_offset + 4 * i, v, true ) );
    return bytes;
}


test( "b3dm reads RTC_CENTER from the Feature Table binary body", async () => {
    const rtc32 = [ ...new Float32Array( RTC ) ];
    const from_binary = positionsOf( await loadInWorker( createB3dm( {
        feature_table: { BATCH_LENGTH: 1, RTC_CENTER: { byteOffset: 8 } },
        feature_table_binary: featureTableBinary( { rtc_center: rtc32 } ),
    } ) ) );
    const from_json = await positionsFor( { rtc_center: rtc32 } );

    expect( from_binary.every( Number.isFinite ) ).toBe( true );
    expect( from_binary ).toEqual( from_json );
} );


test( "b3dm reads BATCH_LENGTH from the Feature Table binary body", async () => {
    const message = await loadInWorker( createB3dm( {
        feature_table: { BATCH_LENGTH: { byteOffset: 0 } },
        feature_table_binary: featureTableBinary( { batch_length: 2 } ),
        batch_table: { Height: [ 1, 2 ] },
    } ) );

    expect( message.error ).toBeUndefined();
    expect( message.properties.batch_length ).toBe( 2 );
} );


test.each( [
    [ "RTC_CENTER past the end of the binary body", { BATCH_LENGTH: 1, RTC_CENTER: { byteOffset: 16 } }, {} ],
    [ "RTC_CENTER with a non-integer byteOffset", { BATCH_LENGTH: 1, RTC_CENTER: { byteOffset: "8" } }, {} ],
    [ "BATCH_LENGTH past the end of the binary body", { BATCH_LENGTH: { byteOffset: 24 } }, {} ],
    [ "a binary RTC_CENTER that is not finite", { BATCH_LENGTH: 1, RTC_CENTER: { byteOffset: 8 } }, { rtc_center: [ NaN, 0, 0 ] } ],
    [ "a JSON RTC_CENTER that is not finite", { BATCH_LENGTH: 1, RTC_CENTER: [ RTC[0], "x", RTC[2] ] }, {} ],
    [ "a JSON RTC_CENTER with two components", { BATCH_LENGTH: 1, RTC_CENTER: [ RTC[0], RTC[1] ] }, {} ],
] )( "b3dm reports %s as parse_error", async ( _name, feature_table, binary ) => {
    const message = await loadInWorker( createB3dm( {
        feature_table,
        feature_table_binary: featureTableBinary( binary ),
    } ) );

    expect( message.model_data ).toBeUndefined();
    expect( message.error.code ).toBe( "parse_error" );
} );


test( "b3dm carries the Batch Table JSON columns through to the main thread", async () => {
    const batch_table = {
        Height: [ 12.5, 80.25 ],
        "bldg:usage": [ "住宅", "商業施設" ],
        // 3D Tiles の binary body 形式 (配列でない列)
        Longitude: { byteOffset: 0, componentType: "DOUBLE", type: "SCALAR" },
    };
    const message = await loadInWorker( createB3dm( {
        feature_table: { BATCH_LENGTH: 2 },
        batch_table,
    } ) );

    expect( message.properties.json ).toEqual( batch_table );
} );


// Batch Table の binary body (ArrayBuffer) と、それを読むための BATCH_LENGTH が
// properties.binary / properties.batch_length としてメインスレッドまで運ばれる。
test( "b3dm carries the Batch Table binary body and BATCH_LENGTH through to the main thread", async () => {
    const longitude = new Float64Array( [ -1.31968, -1.3196832683949145 ] );
    const batch_table = {
        Longitude: { byteOffset: 0, componentType: "DOUBLE", type: "SCALAR" },
    };
    const message = await loadInWorker( createB3dm( {
        feature_table: { BATCH_LENGTH: 2 },
        batch_table,
        batch_table_binary: new Uint8Array( longitude.buffer ),
    } ) );

    expect( message.properties.batch_length ).toBe( 2 );
    expect( new Float64Array( message.properties.binary ) ).toEqual( longitude );
} );


// 不正な b3dm はワーカ内で黙って捨てず error 応答を返す (返さないとロード枠が漏れる)。
test( "b3dm without model data answers with an error instead of hanging", async () => {
    // glb を空にする (byteLength はヘッダのぶんだけ)
    const broken = createB3dm( { feature_table: { BATCH_LENGTH: 1 }, glb: new Uint8Array( 0 ) } );
    const message = await loadInWorker( broken );

    expect( message.error ).toBeDefined();
    expect( message.model_data ).toBeUndefined();
} );
