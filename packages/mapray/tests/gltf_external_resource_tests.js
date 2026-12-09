// ワーカはネットワーク資格情報も URL フィルタも持たないため、外部 uri はメインスレッドが取得して external_resources で渡す。
// 画像 (createImageBitmap) は jsdom に実装が無いため browser-test 側で確認する。
import fs from "fs";
import path from "path";
import { createMinimalGlb, createB3dmBytes } from "./helpers/tiles3d_bytes";
import StructuralMetadata from "../dist/es/3dtiles/StructuralMetadata";


const WORKER_BUNDLE = fs.readFileSync(
    path.resolve( __dirname, "../src/worker/dist/3dtiles/MeshLoader.js" ), "utf8" );


/** 三角形 1 枚の POSITION だけを持つ最小の gltf JSON (buffer は外部 uri 参照) */
function createGltfJson( buffer_uri )
{
    return {
        asset: { version: "2.0" },
        scene: 0,
        scenes: [ { nodes: [ 0 ] } ],
        nodes: [ { mesh: 0 } ],
        meshes: [ { primitives: [ { attributes: { POSITION: 0 }, mode: 4 } ] } ],
        buffers: [ { byteLength: 36, uri: buffer_uri } ],
        bufferViews: [ { buffer: 0, byteOffset: 0, byteLength: 36 } ],
        accessors: [
            { bufferView: 0, componentType: 5126, count: 3, type: "VEC3", min: [0, 0, 0], max: [1, 0, 1] },
        ],
    };
}


function loadInWorker( msg_data )
{
    const listeners = {};
    let resolve_message;
    const done = new Promise( resolve => { resolve_message = resolve; } );

    const worker_self = {
        addEventListener: ( type, fn ) => { ( listeners[type] ??= [] ).push( fn ); },
        postMessage: message => { resolve_message( message ); },
    };
    new Function( "self", WORKER_BUNDLE )( worker_self );

    const identity = [ 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1 ];
    listeners.message[0]( { data: {
        box_center: [ 0, 0, 0 ],
        box_size: [ 1, 1, 1 ],
        transform: identity,
        mesh_type: "gltf",
        max_texture_size: 4096,
        ...msg_data,
    } } );

    return done;
}


/** 東京付近の ECEF。原点付近だと itrfToGocs (worker 側の座標変換) が退化するので実在の座標を使う */
const RTC = [ -3959512.825675234, 3352520.7834948446, 3697479.6970841144 ];

function trianglePositions( base )
{
    return new Float32Array( [
        base[0], base[1], base[2],
        base[0] + 1, base[1], base[2],
        base[0], base[1], base[2] + 1,
    ] );
}


test( "gltf worker resolves an external buffer uri from the prefetched external_resources", async () => {
    const positions = trianglePositions( RTC );
    const json_text = JSON.stringify( createGltfJson( "triangle.bin" ) );

    const message = await loadInWorker( {
        buffer: new TextEncoder().encode( json_text ).buffer,
        external_resources: { "triangle.bin": positions.buffer.slice( 0 ) },
    } );

    expect( message.error ).toBeUndefined();
    const decoded = new Float32Array( message.model_data[0].vertices.positions.buffer );
    expect( decoded.length ).toBe( 9 );
    expect( [ ...decoded ].every( Number.isFinite ) ).toBe( true );

    // 外部バッファの中身を変えると結果も変わる (= external_resources の中身を実際に読んでいる)
    const other = await loadInWorker( {
        buffer: new TextEncoder().encode( json_text ).buffer,
        external_resources: { "triangle.bin": trianglePositions( [ RTC[0] + 100, RTC[1], RTC[2] ] ).buffer },
    } );
    expect( new Float32Array( other.model_data[0].vertices.positions.buffer ) ).not.toEqual( decoded );
} );


// external_resources に無い (= メインスレッドの事前取得が失敗した) uri は、
// ワーカが直接 fetch を試みたりせずエラー応答で終わる (タイルを落とすだけで他は続く)。
test( "gltf worker answers with an error when an external buffer was not prefetched", async () => {
    const json_text = JSON.stringify( createGltfJson( "missing.bin" ) );

    const error_spy = jest.spyOn( console, "error" ).mockImplementation( () => {} );
    let message;
    try {
        message = await loadInWorker( {
            buffer: new TextEncoder().encode( json_text ).buffer,
            external_resources: {},
        } );
        expect( error_spy ).not.toHaveBeenCalled();
    }
    finally {
        error_spy.mockRestore();
    }

    expect( message.error ).toEqual( expect.objectContaining( { code: "fetch_error" } ) );
    expect( message.model_data ).toBeUndefined();
} );


// data: URI は external_resources も fetch も経由せず、worker が atob() でその場デコードする。
test( "gltf worker decodes a base64 data: URI buffer without external_resources or fetch", async () => {
    const original_fetch = global.fetch;
    global.fetch = () => { throw new Error( "fetch must not be called for a data: URI" ); };

    try {
        const positions = trianglePositions( RTC );
        const base64 = Buffer.from( positions.buffer ).toString( "base64" );
        const json_text = JSON.stringify( createGltfJson( `data:application/octet-stream;base64,${base64}` ) );

        const message = await loadInWorker( {
            buffer: new TextEncoder().encode( json_text ).buffer,
            external_resources: {},
        } );

        expect( message.error ).toBeUndefined();
        expect( new Float32Array( message.model_data[0].vertices.positions.buffer ).length ).toBe( 9 );
    }
    finally {
        global.fetch = original_fetch;
    }
} );


// glb も外部 uri を持てる (glTF 2.0 仕様 GLB File Format Specification: buffers[0] 以外と画像は uri で参照できる)
test.each( [
    [ "glb", ( json ) => createMinimalGlb( json ) ],
    [ "b3dm", ( json ) => createB3dmBytes( createMinimalGlb( json ) ) ],
] )( "%s worker resolves an external buffer uri from the prefetched external_resources", async ( mesh_type, build ) => {
    const message = await loadInWorker( {
        mesh_type,
        buffer: build( createGltfJson( "triangle.bin" ) ),
        external_resources: { "triangle.bin": trianglePositions( RTC ).buffer },
    } );

    expect( message.error ).toBeUndefined();
    expect( new Float32Array( message.model_data[0].vertices.positions.buffer ).length ).toBe( 9 );
} );


/** 形状 (triangle.bin) とは別の外部 buffer (metadata.bin) に、propertyTable の値だけを置いた gltf */
function createGltfJsonWithSeparateMetadataBuffer()
{
    const json = createGltfJson( "triangle.bin" );
    json.buffers.push( { byteLength: 8, uri: "metadata.bin" } );
    json.bufferViews.push( { buffer: 1, byteOffset: 0, byteLength: 8 } );
    json.extensionsUsed = [ "EXT_structural_metadata" ];
    json.extensions = {
        EXT_structural_metadata: {
            schema: { classes: { building: { properties: { height: { type: "SCALAR", componentType: "FLOAT32" } } } } },
            propertyTables: [ { class: "building", count: 2, properties: { height: { values: 1 } } } ],
        },
    };
    return json;
}


// メタデータだけが参照する buffer は accessor からも画像からも参照されないので、glTF の読み込みでは取得されない
test( "gltf worker reads a property table whose values live in an external buffer no accessor references", async () => {
    const message = await loadInWorker( {
        buffer: new TextEncoder().encode( JSON.stringify( createGltfJsonWithSeparateMetadataBuffer() ) ).buffer,
        external_resources: {
            "triangle.bin": trianglePositions( RTC ).buffer,
            "metadata.bin": new Float32Array( [ 10.5, 20.25 ] ).buffer,
        },
    } );

    expect( message.error ).toBeUndefined();
    const metadata = StructuralMetadata.fromTransferable( message.structural_metadata );
    // 10.5 と 20.25 は float32 で正確に表せる
    expect( metadata.getFeatureProperties( 1 ) ).toEqual( { height: 20.25 } );
} );
