// 公開 PLATEAU の道路 LOD3 glb は Draco 展開後の点数が accessor.count より多い。
// 合成 glb で accessor.count を小さく書き換え、num_vertices が展開結果と一致することを確かめる。
import fs from "fs";
import path from "path";
import draco_wasm_base64 from "../dist/es/wasm/draco_decoder.wasm.js";
import GltfTool from "../dist/es/gltf/Tool";
import DracoDecoder from "../dist/es/gltf/DracoDecoder";


const WORKER_BUNDLE = fs.readFileSync(
    path.resolve( __dirname, "../src/worker/dist/3dtiles/MeshLoader.js" ), "utf8" );


function align4( n )
{
    return Math.ceil( n / 4 ) * 4;
}


async function encodeDracoMesh( { positions, indices, feature_ids, edgebreaker = false } )
{
    // eslint-disable-next-line
    const draco3d = require( "draco3d" );
    const enc = await draco3d.createEncoderModule( {} );

    const builder = new enc.MeshBuilder();
    const mesh = new enc.Mesh();
    builder.AddFacesToMesh( mesh, indices.length / 3, indices );
    const position_attr_id = builder.AddFloatAttributeToMesh( mesh, enc.POSITION, positions.length / 3, 3, positions );

    let feature_id_attr_id;
    if ( feature_ids ) {
        feature_id_attr_id = builder.AddUInt16Attribute( mesh, enc.GENERIC, feature_ids.length, 1, feature_ids );
    }

    const encoder = new enc.Encoder();
    encoder.SetSpeedOptions( 10, 10 );
    if ( edgebreaker ) {
        // 速度 10 は sequential を選ぶ。縮退した三角形を落とすのは edgebreaker だけ
        encoder.SetEncodingMethod( enc.MESH_EDGEBREAKER_ENCODING );
    }
    encoder.SetAttributeQuantization( enc.POSITION, 16 );

    const out = new enc.DracoInt8Array();
    const length = encoder.EncodeMeshToDracoBuffer( mesh, out );
    expect( length ).toBeGreaterThan( 0 );

    const buffer = new Int8Array( length );
    for ( let i = 0; i < length; ++i ) {
        buffer[i] = out.GetValue( i );
    }

    enc.destroy( out );
    enc.destroy( encoder );
    enc.destroy( mesh );
    enc.destroy( builder );

    return { buffer: buffer.buffer, position_attr_id, feature_id_attr_id };
}


/** KHR_draco_mesh_compression を使う primitive 1 つだけの glTF JSON */
function createDracoGltfJson( {
    bufferview_byte_length, position_count, position_attr_id,
    feature_id_count, feature_id_attr_id, index_count,
} )
{
    const attributes = { POSITION: 0 };
    const draco_attributes = { POSITION: position_attr_id };
    const accessors = [
        { componentType: 5126, count: position_count, type: "VEC3" },  // POSITION
    ];

    let next_accessor = 1;
    if ( feature_id_count !== undefined ) {
        attributes._FEATURE_ID_0 = next_accessor;
        draco_attributes._FEATURE_ID_0 = feature_id_attr_id;
        accessors.push( { componentType: 5123, count: feature_id_count, type: "SCALAR" } );  // UNSIGNED_SHORT
        next_accessor += 1;
    }

    const indices_accessor_index = next_accessor;
    accessors.push( { componentType: 5125, count: index_count, type: "SCALAR" } );  // UNSIGNED_INT

    return {
        asset: { version: "2.0" },
        extensionsUsed: [ "KHR_draco_mesh_compression" ],
        extensionsRequired: [ "KHR_draco_mesh_compression" ],
        scene: 0,
        scenes: [ { nodes: [ 0 ] } ],
        nodes: [ { mesh: 0 } ],
        meshes: [ { primitives: [ {
            attributes,
            indices: indices_accessor_index,
            mode: 4,
            extensions: { KHR_draco_mesh_compression: { bufferView: 0, attributes: draco_attributes } },
        } ] } ],
        buffers: [ { byteLength: bufferview_byte_length } ],
        bufferViews: [ { buffer: 0, byteOffset: 0, byteLength: bufferview_byte_length } ],
        accessors,
    };
}


/** glTF JSON + BIN (draco バイト列) から glb の ArrayBuffer を組む (b3dm_loader_tests.js と同じ方式) */
function buildGlb( gltf_json, bin_bytes )
{
    let json_bytes = new TextEncoder().encode( JSON.stringify( gltf_json ) );
    if ( json_bytes.length % 4 !== 0 ) {
        const padded = new Uint8Array( align4( json_bytes.length ) );
        padded.fill( 0x20 );
        padded.set( json_bytes );
        json_bytes = padded;
    }

    const bin = new Uint8Array( align4( bin_bytes.byteLength ) );
    bin.set( new Uint8Array( bin_bytes ) );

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

    return glb.buffer;
}


function loadInWorker( msg_data )
{
    const listeners = {};
    let resolve_message;
    const done = new Promise( resolve => { resolve_message = resolve; } );

    const worker_self = {
        addEventListener: ( type, fn ) => { ( listeners[type] ??= [] ).push( fn ); },
        postMessage: message => { resolve_message( message ); },
        // worker/rollup.config.js の wasmFromHost: 本番はホストが Blob の先頭でこのグローバルを書く
        __mapray_draco_wasm_base64: draco_wasm_base64,
    };
    new Function( "self", WORKER_BUNDLE )( worker_self );

    listeners.message[0]( { data: {
        box_center: [ 0, 0, 0 ],
        box_size: [ 1, 1, 1 ],
        transform: [ 1, 0, 0, 0,  0, 1, 0, 0,  0, 0, 1, 0,  0, 0, 0, 1 ],
        mesh_type: "glb",
        max_texture_size: 4096,
        ...msg_data,
    } } );

    return done;
}


// 東京付近の ECEF。原点付近だと itrfToGocs (worker 側の座標変換) が退化するので実在の座標を使う
const RTC = [ -3959512.825675234, 3352520.7834948446, 3697479.6970841144 ];

function translationTransform( t )
{
    return [ 1, 0, 0, 0,  0, 1, 0, 0,  0, 0, 1, 0,  t[0], t[1], t[2], 1 ];
}


// 4 頂点・2 三角形の四角形。seam が無いので draco の展開点数は常に 4 になる。
const QUAD_POSITIONS = new Float32Array( [ 0, 0, 0,  1, 0, 0,  1, 1, 0,  0, 1, 0 ] );
const QUAD_INDICES = new Uint32Array( [ 0, 1, 2,  0, 2, 3 ] );


test( "Draco POSITION accessor.count smaller than the decoded point count is corrected to the decoded count", async () => {
    const { buffer: drc, position_attr_id } = await encodeDracoMesh( {
        positions: QUAD_POSITIONS, indices: QUAD_INDICES,
    } );

    const gltf_json = createDracoGltfJson( {
        bufferview_byte_length: drc.byteLength,
        position_count: 2,  // 実データと同じく、実点数 (4) より小さい値を故意に宣言する
        position_attr_id,
        index_count: QUAD_INDICES.length,
    } );
    const glb = buildGlb( gltf_json, drc );

    const message = await loadInWorker( { buffer: glb, transform: translationTransform( RTC ) } );
    expect( message.gltf_errors ).toEqual( [ expect.objectContaining( {
        code: "invalid_value", feature: "KHR_draco_mesh_compression accessor.count", message: expect.stringContaining( "does not match the decoded point count" ),
    } ) ] );

    expect( message.error ).toBeUndefined();
    expect( message.model_data[0].num_vertices ).toBe( 4 );

    const positions = new Float32Array( message.model_data[0].vertices.positions.buffer );
    expect( positions.length ).toBe( 4 * 3 );
    expect( [ ...positions ].every( Number.isFinite ) ).toBe( true );

    // 頂点側が切り捨てられていれば、インデックスは確保された頂点数を超えて参照してしまう
    const indices = new Uint32Array( message.model_data[0].indices.buffer );
    expect( Math.max( ...indices ) ).toBeLessThan( message.model_data[0].num_vertices );
} );


test( "a Draco index accessor.count that still counts a degenerate triangle dropped by edgebreaker is corrected to the decoded count", async () => {
    // 3 つ目の面 (0, 2, 2) は縮退している。頂点 0 と 2 は他の面でも使うので展開後の点数は 4 のまま
    const indices = new Uint32Array( [ 0, 1, 2,  0, 2, 3,  0, 2, 2 ] );
    const { buffer: drc, position_attr_id } = await encodeDracoMesh( {
        positions: QUAD_POSITIONS, indices, edgebreaker: true,
    } );

    const gltf_json = createDracoGltfJson( {
        bufferview_byte_length: drc.byteLength,
        position_count: 4,
        position_attr_id,
        index_count: indices.length,  // エンコード前の 9
    } );

    const message = await loadInWorker( { buffer: buildGlb( gltf_json, drc ), transform: translationTransform( RTC ) } );

    expect( message.error ).toBeUndefined();
    // 縮退していない 2 面 × 3
    expect( new Uint32Array( message.model_data[0].indices.buffer ).length ).toBe( 6 );
} );


test( "identical accessor.count problems of several primitives in one tile are sent as one gltf_errors entry", async () => {
    const { buffer: drc, position_attr_id } = await encodeDracoMesh( {
        positions: QUAD_POSITIONS, indices: QUAD_INDICES,
    } );
    const gltf_json = createDracoGltfJson( {
        bufferview_byte_length: drc.byteLength, position_count: 2, position_attr_id, index_count: QUAD_INDICES.length,
    } );
    // accessor.count は最初の primitive で補正されるので、primitive ごとに別の accessor を持たせる
    const primitives = gltf_json.meshes[0].primitives;
    for ( let i = 0; i < 2; ++i ) {
        const copy = JSON.parse( JSON.stringify( primitives[0] ) );
        copy.attributes.POSITION = gltf_json.accessors.push( { ...gltf_json.accessors[0] } ) - 1;
        copy.indices = gltf_json.accessors.push( { ...gltf_json.accessors[1] } ) - 1;
        primitives.push( copy );
    }

    const message = await loadInWorker( { buffer: buildGlb( gltf_json, drc ), transform: translationTransform( RTC ) } );

    expect( message.error ).toBeUndefined();
    expect( message.gltf_errors ).toEqual( [ expect.objectContaining( {
        code: "invalid_value", feature: "KHR_draco_mesh_compression accessor.count",
    } ) ] );
} );


test( "a correctly declared Draco accessor.count decodes to the same result as an understated one", async () => {
    const { buffer: drc, position_attr_id } = await encodeDracoMesh( {
        positions: QUAD_POSITIONS, indices: QUAD_INDICES,
    } );

    const wrong_glb = buildGlb( createDracoGltfJson( {
        bufferview_byte_length: drc.byteLength,
        position_count: 2,
        position_attr_id,
        index_count: QUAD_INDICES.length,
    } ), drc );

    const correct_glb = buildGlb( createDracoGltfJson( {
        bufferview_byte_length: drc.byteLength,
        position_count: 4,  // 実点数と一致する正しい宣言
        position_attr_id,
        index_count: QUAD_INDICES.length,
    } ), drc );

    const warn_spy = jest.spyOn( console, "warn" ).mockImplementation( () => {} );
    let wrong, correct;
    try {
        wrong = await loadInWorker( { buffer: wrong_glb, transform: translationTransform( RTC ) } );
        correct = await loadInWorker( { buffer: correct_glb, transform: translationTransform( RTC ) } );
    }
    finally {
        warn_spy.mockRestore();
    }

    expect( wrong.error ).toBeUndefined();
    expect( correct.error ).toBeUndefined();
    expect( wrong.model_data[0].num_vertices ).toBe( correct.model_data[0].num_vertices );
    expect( new Float32Array( wrong.model_data[0].vertices.positions.buffer ) )
        .toEqual( new Float32Array( correct.model_data[0].vertices.positions.buffer ) );
} );


test( "a Draco _FEATURE_ID_0 accessor.count smaller than the decoded point count is corrected to the decoded count", async () => {
    const feature_ids = new Uint16Array( [ 0, 1, 2, 3 ] );
    const { buffer: drc, position_attr_id, feature_id_attr_id } = await encodeDracoMesh( {
        positions: QUAD_POSITIONS, indices: QUAD_INDICES, feature_ids,
    } );

    const gltf_json = createDracoGltfJson( {
        bufferview_byte_length: drc.byteLength,
        position_count: 2,
        position_attr_id,
        feature_id_count: 2,  // POSITION と同様、実点数 (4) より小さい値を故意に宣言する
        feature_id_attr_id,
        index_count: QUAD_INDICES.length,
    } );
    const glb = buildGlb( gltf_json, drc );

    const warn_spy = jest.spyOn( console, "warn" ).mockImplementation( () => {} );
    let message;
    try {
        message = await loadInWorker( { buffer: glb, transform: translationTransform( RTC ) } );
    }
    finally {
        warn_spy.mockRestore();
    }

    expect( message.error ).toBeUndefined();
    expect( message.model_data[0].num_vertices ).toBe( 4 );

    // feature_ids バッファが宣言値 (2) で切り捨てられていれば、最大 feature id (3) は見えない
    // 正規化しない整数の feature ID は worker が float32 にして渡す
    const feature_id_attribute = message.model_data[0].vertices.feature_ids;
    expect( feature_id_attribute.component_type ).toBe( "@@_FLOAT" );
    const decoded_feature_ids = new Float32Array( feature_id_attribute.buffer );
    expect( [ ...decoded_feature_ids ].sort( ( a, b ) => a - b ) ).toEqual( [ 0, 1, 2, 3 ] );
} );


// 展開できない Draco は 0 埋めの頂点にせず、bufferView 付きの代替 accessor があるときだけそれを使う。
test( "an undecodable Draco primitive fails the load unless its accessors carry uncompressed fallback data", async () => {
    const garbage = new Uint8Array( 64 ).fill( 0x5a );
    const gltf_json = createDracoGltfJson( {
        bufferview_byte_length: garbage.byteLength, position_count: 4, position_attr_id: 0, index_count: QUAD_INDICES.length,
    } );
    // 代替データは draco 本体の後ろに置く
    const fallback_bin = new Uint8Array( garbage.byteLength + QUAD_POSITIONS.byteLength + QUAD_INDICES.byteLength );
    fallback_bin.set( garbage );
    fallback_bin.set( new Uint8Array( QUAD_POSITIONS.buffer ), garbage.byteLength );
    fallback_bin.set( new Uint8Array( QUAD_INDICES.buffer ), garbage.byteLength + QUAD_POSITIONS.byteLength );
    const fallback_json = JSON.parse( JSON.stringify( gltf_json ) );
    fallback_json.extensionsRequired = undefined;
    fallback_json.buffers[0].byteLength = fallback_bin.byteLength;
    fallback_json.bufferViews.push( { buffer: 0, byteOffset: garbage.byteLength, byteLength: QUAD_POSITIONS.byteLength },
                                    { buffer: 0, byteOffset: garbage.byteLength + QUAD_POSITIONS.byteLength, byteLength: QUAD_INDICES.byteLength } );
    fallback_json.accessors[0].bufferView = 1;
    fallback_json.accessors[1].bufferView = 2;

    const error_spy = jest.spyOn( console, "error" ).mockImplementation( () => {} );
    let without_fallback, with_fallback;
    try {
        without_fallback = await loadInWorker( { buffer: buildGlb( gltf_json, garbage.buffer ), transform: translationTransform( RTC ) } );
        with_fallback = await loadInWorker( { buffer: buildGlb( fallback_json, fallback_bin.buffer ), transform: translationTransform( RTC ) } );
    }
    finally {
        error_spy.mockRestore();
    }

    expect( without_fallback.model_data ).toBeUndefined();
    expect( without_fallback.error.message ).toMatch( /could not be decoded \(draco::\w+ failed\)/ );
    expect( without_fallback.error.code ).toBe( "parse_error" );
    expect( with_fallback.error ).toBeUndefined();
    expect( with_fallback.model_data[0].num_vertices ).toBe( 4 );
    expect( with_fallback.gltf_errors ).toEqual( [ expect.objectContaining( {
        code: "parse_error", feature: "KHR_draco_mesh_compression", message: expect.stringMatching( /could not be decoded \(draco::.*\); the uncompressed data is used/ ),
    } ) ] );
} );


async function encodeDracoPointCloud( positions )
{
    // eslint-disable-next-line
    const draco3d = require( "draco3d" );
    const enc = await draco3d.createEncoderModule( {} );

    const builder = new enc.PointCloudBuilder();
    const cloud = new enc.PointCloud();
    const position_attr_id = builder.AddFloatAttribute( cloud, enc.POSITION, positions.length / 3, 3, positions );

    const encoder = new enc.Encoder();
    const out = new enc.DracoInt8Array();
    const length = encoder.EncodePointCloudToDracoBuffer( cloud, false, out );
    expect( length ).toBeGreaterThan( 0 );

    const buffer = new Int8Array( length );
    for ( let i = 0; i < length; ++i ) {
        buffer[i] = out.GetValue( i );
    }

    enc.destroy( out );
    enc.destroy( encoder );
    enc.destroy( cloud );
    enc.destroy( builder );

    return { buffer: buffer.buffer, position_attr_id };
}


test( "a Draco point cloud with uncompressed fallback data is logged as unsupported_feature", async () => {
    const { buffer: drc, position_attr_id } = await encodeDracoPointCloud( QUAD_POSITIONS );
    const drc_length = align4( drc.byteLength );
    const gltf_json = createDracoGltfJson( {
        bufferview_byte_length: drc.byteLength, position_count: 4, position_attr_id, index_count: QUAD_INDICES.length,
    } );
    const bin = new Uint8Array( drc_length + QUAD_POSITIONS.byteLength + QUAD_INDICES.byteLength );
    bin.set( new Uint8Array( drc ) );
    bin.set( new Uint8Array( QUAD_POSITIONS.buffer ), drc_length );
    bin.set( new Uint8Array( QUAD_INDICES.buffer ), drc_length + QUAD_POSITIONS.byteLength );
    gltf_json.extensionsRequired = undefined;
    gltf_json.buffers[0].byteLength = bin.byteLength;
    gltf_json.bufferViews.push( { buffer: 0, byteOffset: drc_length, byteLength: QUAD_POSITIONS.byteLength },
                                { buffer: 0, byteOffset: drc_length + QUAD_POSITIONS.byteLength, byteLength: QUAD_INDICES.byteLength } );
    gltf_json.accessors[0].bufferView = 1;
    gltf_json.accessors[1].bufferView = 2;

    const result = await loadInWorker( { buffer: buildGlb( gltf_json, bin.buffer ), transform: translationTransform( RTC ) } );

    expect( result.error ).toBeUndefined();
    expect( result.model_data[0].num_vertices ).toBe( 4 );
    expect( result.gltf_errors ).toEqual( [ expect.objectContaining( {
        code: "unsupported_feature", feature: "KHR_draco_mesh_compression point cloud",
        message: expect.stringMatching( /Draco point clouds are not supported\); the uncompressed data is used/ ),
    } ) ] );
} );


test( "a failed worker load sends the glTF problems it read past before the failure", async () => {
    const garbage = new Uint8Array( 64 ).fill( 0x5a );
    const gltf_json = createDracoGltfJson( {
        bufferview_byte_length: garbage.byteLength, position_count: 4, position_attr_id: 0, index_count: QUAD_INDICES.length,
    } );
    const sheen_index = gltf_json.extensionsUsed.push( "KHR_materials_sheen" ) - 1;

    const error_spy = jest.spyOn( console, "error" ).mockImplementation( () => {} );
    let result;
    try {
        result = await loadInWorker( { buffer: buildGlb( gltf_json, garbage.buffer ), transform: translationTransform( RTC ) } );
    }
    finally {
        error_spy.mockRestore();
    }

    expect( result.model_data ).toBeUndefined();
    expect( result.error.message ).toMatch( /could not be decoded/ );
    // url は extensionsUsed の要素を指す。MeshLoader はこれを見て tileset ごとに 1 回だけ出す
    expect( result.gltf_errors ).toEqual( [ expect.objectContaining( {
        code: "unsupported_feature", feature: "KHR_materials_sheen", url: "#/extensionsUsed/" + sheen_index,
    } ) ] );
} );


// 代替データの accessor が byteOffset を持つと、展開後の bufferView (展開データだけの長さ) に対して範囲外になる
test( "a decodable Draco primitive whose fallback accessors have a byteOffset is decoded", async () => {
    const { buffer: drc, position_attr_id } = await encodeDracoMesh( { positions: QUAD_POSITIONS, indices: QUAD_INDICES } );
    const gltf_json = createDracoGltfJson( {
        bufferview_byte_length: drc.byteLength, position_count: 4, position_attr_id, index_count: QUAD_INDICES.length,
    } );
    // 代替データは draco 本体の後ろに、accessor の byteOffset 分 (4 バイト) ずつ前を空けて置く
    const draco_bytes = align4( drc.byteLength );
    const positions_view = { buffer: 0, byteOffset: draco_bytes, byteLength: 4 + QUAD_POSITIONS.byteLength };
    const indices_view = { buffer: 0, byteOffset: positions_view.byteOffset + positions_view.byteLength, byteLength: 4 + QUAD_INDICES.byteLength };
    const bin = new Uint8Array( indices_view.byteOffset + indices_view.byteLength );
    bin.set( new Uint8Array( drc ) );
    bin.set( new Uint8Array( QUAD_POSITIONS.buffer ), positions_view.byteOffset + 4 );
    bin.set( new Uint8Array( QUAD_INDICES.buffer ), indices_view.byteOffset + 4 );
    gltf_json.buffers[0].byteLength = bin.byteLength;
    gltf_json.bufferViews.push( positions_view, indices_view );
    Object.assign( gltf_json.accessors[0], { bufferView: 1, byteOffset: 4 } );
    Object.assign( gltf_json.accessors[1], { bufferView: 2, byteOffset: 4 } );

    const message = await loadInWorker( { buffer: buildGlb( gltf_json, bin.buffer ), transform: translationTransform( RTC ) } );

    expect( message.error ).toBeUndefined();
    expect( message.model_data[0].num_vertices ).toBe( 4 );
    expect( new Uint32Array( message.model_data[0].indices.buffer ).length ).toBe( QUAD_INDICES.length );
} );


// Draco モジュールはワーカ内で使い回すので、解放されない Mesh は失敗したタイルの数だけヒープに溜まる
test( "the decoded Draco Mesh is freed when the load fails after decoding", async () => {
    const { buffer: drc, position_attr_id } = await encodeDracoMesh( { positions: QUAD_POSITIONS, indices: QUAD_INDICES } );
    const gltf_json = createDracoGltfJson( {
        bufferview_byte_length: drc.byteLength, position_count: 4, position_attr_id, index_count: QUAD_INDICES.length,
    } );
    gltf_json.buffers[0].uri = "data:application/octet-stream;base64," + Buffer.from( drc ).toString( "base64" );
    // primitive.attributes に無い Draco 属性は対応する accessor が無く、展開後の書き換えで例外になる
    gltf_json.meshes[0].primitives[0].extensions.KHR_draco_mesh_compression.attributes.NORMAL = position_attr_id;

    const created = jest.spyOn( DracoDecoder.prototype, "createGeometry" );
    const destroyed = jest.spyOn( DracoDecoder.prototype, "destroyResource" );
    try {
        await expect( GltfTool.load( gltf_json, { supported_extensions: [ "KHR_draco_mesh_compression" ] } ) ).rejects.toThrow();

        expect( created ).toHaveBeenCalledTimes( 1 );
        expect( destroyed ).toHaveBeenCalledTimes( 1 );
        expect( destroyed.mock.calls[0][0] ).toBe( created.mock.results[0].value );
    }
    finally {
        created.mockRestore();
        destroyed.mockRestore();
    }
} );


// SceneLoader と 3D Tiles の .gltf は JSON で来るので、Draco の buffer は GLB の BIN chunk ではなく uri の先にある
describe( "Draco primitives in a non-GLB glTF", () => {

    async function createQuadGltf( buffer_uri )
    {
        const { buffer: drc, position_attr_id } = await encodeDracoMesh( {
            positions: QUAD_POSITIONS, indices: QUAD_INDICES,
        } );
        const gltf_json = createDracoGltfJson( {
            bufferview_byte_length: drc.byteLength,
            position_count: 4,
            position_attr_id,
            index_count: QUAD_INDICES.length,
        } );
        gltf_json.buffers[0].uri = buffer_uri( drc );

        return { gltf_buffer: new TextEncoder().encode( JSON.stringify( gltf_json ) ).buffer, drc };
    }

    function expectDecodedQuad( message )
    {
        expect( message.error ).toBeUndefined();
        expect( message.model_data[0].num_vertices ).toBe( 4 );
        expect( new Uint32Array( message.model_data[0].indices.buffer ).length ).toBe( QUAD_INDICES.length );
    }

    test( "a Draco glTF whose buffer is an external .bin file is decoded", async () => {
        let drc_bytes;
        const { gltf_buffer } = await createQuadGltf( drc => { drc_bytes = drc; return "quad.bin"; } );

        const message = await loadInWorker( {
            buffer: gltf_buffer,
            mesh_type: "gltf",
            external_resources: { "quad.bin": drc_bytes.slice( 0 ) },
            transform: translationTransform( RTC ),
        } );

        expectDecodedQuad( message );
    } );

    test( "a Draco glTF whose buffer is a base64 data URI is decoded", async () => {
        const { gltf_buffer } = await createQuadGltf(
            drc => "data:application/octet-stream;base64," + Buffer.from( drc ).toString( "base64" ) );

        const message = await loadInWorker( {
            buffer: gltf_buffer,
            mesh_type: "gltf",
            transform: translationTransform( RTC ),
        } );

        expectDecodedQuad( message );
    } );

} );
