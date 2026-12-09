// worker 側が componentType を見ずに FLOAT として読むと、量子化アクセサ (正規化 SHORT/BYTE) が静かに壊れた値になる。
// 画像を使わないため browser-test ではなく jest で足りる。
import fs from "fs";
import path from "path";


const WORKER_BUNDLE = fs.readFileSync(
    path.resolve( __dirname, "../src/worker/dist/3dtiles/MeshLoader.js" ), "utf8" );


/** 東京付近の ECEF。原点付近だと itrfToGocs (worker 側の座標変換) が退化するので実在の座標を使う */
const RTC = [ -3959512.825675234, 3352520.7834948446, 3697479.6970841144 ];

/** KHR_mesh_quantization は正規化値を実寸へ戻す変換をノード階層に委ねるため、RTC の平行移動がその変換に相当する。 */
function translationTransform( t )
{
    return [ 1, 0, 0, 0,  0, 1, 0, 0,  0, 0, 1, 0,  t[0], t[1], t[2], 1 ];
}


/** POSITION (SHORT, normalized) + NORMAL (BYTE, normalized) を持つ三角形 1 枚の glTF JSON */
function createQuantizedGltfJson( buffer_uri, buffer_byte_length )
{
    return {
        asset: { version: "2.0" },
        extensionsUsed: [ "KHR_mesh_quantization" ],
        extensionsRequired: [ "KHR_mesh_quantization" ],
        scene: 0,
        scenes: [ { nodes: [ 0 ] } ],
        nodes: [ { mesh: 0 } ],
        meshes: [ { primitives: [ { attributes: { POSITION: 0, NORMAL: 1 }, mode: 4 } ] } ],
        buffers: [ { byteLength: buffer_byte_length, uri: buffer_uri } ],
        bufferViews: [
            { buffer: 0, byteOffset: 0,  byteLength: 18 },  // POSITION: 3 vertices * VEC3 * SHORT
            { buffer: 0, byteOffset: 18, byteLength: 9 },   // NORMAL:   3 vertices * VEC3 * BYTE
        ],
        accessors: [
            { bufferView: 0, componentType: 5122, normalized: true, count: 3, type: "VEC3" },  // SHORT
            { bufferView: 1, componentType: 5120, normalized: true, count: 3, type: "VEC3" },  // BYTE
        ],
    };
}


/** 同じ三角形を素の FLOAT アクセサで持つ比較用 glTF JSON (量子化の対になる形だけが違う) */
function createFloatGltfJson( buffer_uri, buffer_byte_length )
{
    return {
        asset: { version: "2.0" },
        scene: 0,
        scenes: [ { nodes: [ 0 ] } ],
        nodes: [ { mesh: 0 } ],
        meshes: [ { primitives: [ { attributes: { POSITION: 0, NORMAL: 1 }, mode: 4 } ] } ],
        buffers: [ { byteLength: buffer_byte_length, uri: buffer_uri } ],
        bufferViews: [
            { buffer: 0, byteOffset: 0,  byteLength: 36 },  // POSITION: 3 vertices * VEC3 * FLOAT
            { buffer: 0, byteOffset: 36, byteLength: 36 },  // NORMAL:   3 vertices * VEC3 * FLOAT
        ],
        accessors: [
            { bufferView: 0, componentType: 5126, count: 3, type: "VEC3" },
            { bufferView: 1, componentType: 5126, count: 3, type: "VEC3" },
        ],
    };
}


/** glTF の normalized 整数 → float (WebGL の vertexAttribPointer と同じ式。worker 側の実装と対にする) */
function normalizedByte( v )  { return Math.max( v / 127,   -1 ); }
function normalizedShort( v ) { return Math.max( v / 32767, -1 ); }


// 量子化側の生の値。符号付きの最小値 (-128 / -32768) は丸め誤差ではなくクランプで
// -1 になることを確認するため、POSITION/NORMAL のどちらにも 1 要素含める。
const RAW_POSITIONS = [ [ 0, 0, 0 ], [ 16000, -16000, 32767 ], [ -32768, 32767, 0 ] ];
const RAW_NORMALS   = [ [ 127, 0, 0 ], [ -127, 0, 0 ], [ -128, 0, 127 ] ];


function buildQuantizedBuffer()
{
    // 28 バイト (27 バイトに 4 の倍数パディング)。Accessor.modifyByteOrder は SHORT 以上でバッファ全体の残りバイト数が
    // 要素サイズの倍数であることを前提にし、奇数長だと RangeError になる (bufferView の範囲とは無関係)。
    const buf = new ArrayBuffer( 28 );
    const dview = new DataView( buf );

    for ( let v = 0; v < 3; ++v ) {
        for ( let c = 0; c < 3; ++c ) {
            dview.setInt16( v * 6 + c * 2, RAW_POSITIONS[v][c], true );
        }
    }
    for ( let v = 0; v < 3; ++v ) {
        for ( let c = 0; c < 3; ++c ) {
            dview.setInt8( 18 + v * 3 + c, RAW_NORMALS[v][c] );
        }
    }

    return buf;
}


function buildFloatBuffer()
{
    const buf = new ArrayBuffer( 72 );
    const dview = new DataView( buf );

    for ( let v = 0; v < 3; ++v ) {
        for ( let c = 0; c < 3; ++c ) {
            dview.setFloat32( v * 12 + c * 4, normalizedShort( RAW_POSITIONS[v][c] ), true );
        }
    }
    for ( let v = 0; v < 3; ++v ) {
        for ( let c = 0; c < 3; ++c ) {
            dview.setFloat32( 36 + v * 12 + c * 4, normalizedByte( RAW_NORMALS[v][c] ), true );
        }
    }

    return buf;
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

    listeners.message[0]( { data: {
        box_center: [ 0, 0, 0 ],
        box_size: [ 1, 1, 1 ],
        transform: translationTransform( RTC ),
        mesh_type: "gltf",
        max_texture_size: 4096,
        ...msg_data,
    } } );

    return done;
}


test( "quantized POSITION/NORMAL (KHR_mesh_quantization) decode to the same values as the equivalent FLOAT accessors", async () => {
    const quantized_json = JSON.stringify( createQuantizedGltfJson( "quantized.bin", 28 ) );
    const quantized = await loadInWorker( {
        buffer: new TextEncoder().encode( quantized_json ).buffer,
        external_resources: { "quantized.bin": buildQuantizedBuffer() },
    } );
    expect( quantized.error ).toBeUndefined();

    const float_json = JSON.stringify( createFloatGltfJson( "float.bin", 72 ) );
    const reference = await loadInWorker( {
        buffer: new TextEncoder().encode( float_json ).buffer,
        external_resources: { "float.bin": buildFloatBuffer() },
    } );
    expect( reference.error ).toBeUndefined();

    const quantized_positions = new Float32Array( quantized.model_data[0].vertices.positions.buffer );
    const reference_positions = new Float32Array( reference.model_data[0].vertices.positions.buffer );
    expect( [ ...quantized_positions ] ).toEqual( [ ...reference_positions ] );
    expect( [ ...quantized_positions ].every( Number.isFinite ) ).toBe( true );

    const quantized_normals = new Float32Array( quantized.model_data[0].vertices.normals.buffer );
    const reference_normals = new Float32Array( reference.model_data[0].vertices.normals.buffer );
    expect( [ ...quantized_normals ] ).toEqual( [ ...reference_normals ] );
} );

