// EXT_meshopt_compression の復号。
// Accessor を作る前に bufferView を平文へ書き換える (Draco と同じ位置)。
// sparse accessor は Accessor が合成バッファで読む (tiles3d_mesh_loader_tests.js)。
// meshopt の圧縮データは同梱デコーダと同じ版の meshoptimizer の符号化器で作る。
import fs from "fs";
import path from "path";
import Context from "../dist/es/gltf/Context";
import { MeshoptDecoder } from "../dist/es/wasm/meshopt_decoder.js";


/** npm の符号化器 (ES モジュール) を jest で読む。export 文を外して評価する */
function loadMeshoptEncoder()
{
    const source = fs.readFileSync( path.resolve( __dirname, "../../../node_modules/meshoptimizer/meshopt_encoder.js" ), "utf8" );
    return new Function( source.replace( /export \{ MeshoptEncoder \};\s*$/, "return MeshoptEncoder;" ) )();
}


function toDataUri( bytes )
{
    return "data:application/octet-stream;base64," + Buffer.from( bytes.buffer, bytes.byteOffset, bytes.byteLength ).toString( "base64" );
}


/** 1 プリミティブの glTF JSON (buffers / bufferViews / accessors は呼び出し側が渡す) */
function gltfJson( { buffers, bufferViews, accessors, attributes, indices, extensionsUsed, extensionsRequired } )
{
    const primitive = { attributes, mode: 4 };
    if ( indices !== undefined ) primitive.indices = indices;
    const json = {
        asset: { version: "2.0" },
        scene: 0,
        scenes: [ { nodes: [ 0 ] } ],
        nodes: [ { mesh: 0 } ],
        meshes: [ { primitives: [ primitive ] } ],
        buffers, bufferViews, accessors,
    };
    if ( extensionsUsed ) json.extensionsUsed = extensionsUsed;
    if ( extensionsRequired ) json.extensionsRequired = extensionsRequired;
    return json;
}


// jest は ./Primitive.js をスタブに差し替えるので gltf.Primitive 経由では読めない。
// Context が書き換えた JSON と読み込んだバイト列 (_binaries) を直接見る
async function loadContext( json, options = {} )
{
    const ctx = new Context( json, options );
    await ctx.load();
    return ctx;
}


/** 書き換え後の accessor の要素を型付き配列で返す (bufferView の byteStride は無い前提) */
function readAccessor( ctx, accessor_index, typedarray )
{
    const accessor = ctx.gjson.accessors[accessor_index];
    const view = ctx.gjson.bufferViews[accessor.bufferView];
    const first = ( view.byteOffset ?? 0 ) + ( accessor.byteOffset ?? 0 );
    const bytes = typedarray.BYTES_PER_ELEMENT * ( view.byteLength / typedarray.BYTES_PER_ELEMENT );
    return new typedarray( ctx._binaries[view.buffer].slice( first, first + bytes ) );
}


const POSITIONS = new Float32Array( [ 0, 0, 0,  1, 0, 0,  0, 1, 0,  1, 1, 0 ] );
const INDICES = new Uint16Array( [ 0, 1, 2,  2, 1, 3 ] );


// --- EXT_meshopt_compression ---------------------------------------------

/** POSITION (ATTRIBUTES、任意のフィルタ) と indices (TRIANGLES) を meshopt で圧縮した glTF を作る */
async function meshoptJson( encoder, { filter, fallback_uri = false, required = true } = {} )
{
    await encoder.ready;
    let position_source = new Uint8Array( POSITIONS.buffer );
    if ( filter === "EXPONENTIAL" ) {
        position_source = encoder.encodeFilterExp( POSITIONS, 4, 12, 15 );
    }
    const positions = encoder.encodeGltfBuffer( position_source, 4, 12, "ATTRIBUTES" );
    const indices = encoder.encodeGltfBuffer( new Uint8Array( INDICES.buffer ), 6, 2, "TRIANGLES" );
    const bytes = new Uint8Array( positions.byteLength + indices.byteLength );
    bytes.set( positions, 0 );
    bytes.set( indices, positions.byteLength );

    const position_ext = { buffer: 1, byteOffset: 0, byteLength: positions.byteLength, byteStride: 12, count: 4, mode: "ATTRIBUTES" };
    if ( filter ) position_ext.filter = filter;
    // fallback (buffer 0) は通常 uri 無しで読み込まれない。fallback_uri なら平文を持たせ、拡張を無視する読み手でも読める形にする
    const fallback = { byteLength: 60, extensions: { EXT_meshopt_compression: { fallback: true } } };
    if ( fallback_uri ) {
        const plain = new Uint8Array( 60 );
        plain.set( new Uint8Array( POSITIONS.buffer ), 0 );
        plain.set( new Uint8Array( INDICES.buffer ), 48 );
        fallback.uri = toDataUri( plain );
    }
    const json = gltfJson( {
        buffers: [
            fallback,
            { byteLength: bytes.byteLength, uri: toDataUri( bytes ) },
        ],
        bufferViews: [
            { buffer: 0, byteOffset: 0,  byteLength: 48, byteStride: 12, target: 34962, extensions: { EXT_meshopt_compression: position_ext } },
            { buffer: 0, byteOffset: 48, byteLength: 12, target: 34963,
              extensions: { EXT_meshopt_compression: { buffer: 1, byteOffset: positions.byteLength, byteLength: indices.byteLength, byteStride: 2, count: 6, mode: "TRIANGLES" } } },
        ],
        accessors: [
            { bufferView: 0, componentType: 5126, count: 4, type: "VEC3" },
            { bufferView: 1, componentType: 5123, count: 6, type: "SCALAR" },
        ],
        attributes: { POSITION: 0 },
        indices: 1,
        extensionsUsed: [ "EXT_meshopt_compression" ],
        extensionsRequired: required ? [ "EXT_meshopt_compression" ] : undefined,
    } );
    return json;
}


test.each( [ [ "NONE" ], [ "EXPONENTIAL" ] ] )( "meshopt-compressed buffer views decode to the original vertices and indices (filter %s)", async ( filter ) => {
    const encoder = loadMeshoptEncoder();
    const json = await meshoptJson( encoder, { filter: filter === "NONE" ? undefined : filter } );
    const ctx = await loadContext( json, { meshopt_decoder: MeshoptDecoder } );

    const positions = Array.from( readAccessor( ctx, 0, Float32Array ) );
    if ( filter === "EXPONENTIAL" ) {
        // 指数フィルタは 15 bit の量子化なので一致は近似
        positions.forEach( ( v, i ) => expect( v ).toBeCloseTo( POSITIONS[i], 3 ) );
    }
    else {
        expect( positions ).toEqual( Array.from( POSITIONS ) );
    }
    expect( Array.from( readAccessor( ctx, 1, Uint16Array ) ) ).toEqual( Array.from( INDICES ) );
    const view = ctx.gjson.bufferViews[0];
    expect( view.buffer ).toBe( 1 );
    expect( view.byteStride ).toBe( 12 );
    expect( view.extensions.EXT_meshopt_compression ).toBeUndefined();
    expect( ctx._binaries[0] ).toBeUndefined();
} );


test( "without a decoder, an optional EXT_meshopt_compression is ignored and the fallback buffer is read as it is", async () => {
    const encoder = loadMeshoptEncoder();
    const json = await meshoptJson( encoder, { fallback_uri: true, required: false } );
    const logs = [];
    const ctx = await loadContext( json, { log: error => logs.push( error ) } );

    // 拡張は必須でないので、extensionsRequired の未対応を表す unsupported_extension にはしない
    expect( logs.map( ( { code, feature } ) => ( { code, feature } ) ) ).toEqual( [ { code: "unsupported_feature", feature: "EXT_meshopt_compression" } ] );

    // bufferView は書き換えず、圧縮列 (buffer 1) も読まない。fallback は通常の Buffer が後で読む
    expect( ctx.gjson.bufferViews[0].buffer ).toBe( 0 );
    expect( ctx.gjson.bufferViews[0].extensions.EXT_meshopt_compression ).toBeDefined();
    expect( ctx._binaries[1] ).toBeUndefined();
    ctx._binaries[0] = await ctx.loadBinary( json.buffers[0].uri );
    expect( Array.from( readAccessor( ctx, 0, Float32Array ) ) ).toEqual( Array.from( POSITIONS ) );
    expect( Array.from( readAccessor( ctx, 1, Uint16Array ) ) ).toEqual( Array.from( INDICES ) );
} );


test( "without a decoder, an optional EXT_meshopt_compression whose fallback has no data is rejected with the extension error", async () => {
    const encoder = loadMeshoptEncoder();
    const json = await meshoptJson( encoder, { required: false } );
    await expect( new Context( json, {} ).load() ).rejects.toMatchObject( { code: "unsupported_extension", feature: "EXT_meshopt_compression" } );
} );


test( "a glTF that requires EXT_meshopt_compression is rejected with the extension error when no decoder is given", async () => {
    const encoder = loadMeshoptEncoder();
    const json = await meshoptJson( encoder );
    await expect( new Context( json, {} ).load() ).rejects.toMatchObject( {
        message: "glTF extension error: EXT_meshopt_compression",
        code: "unsupported_extension",
        feature: "EXT_meshopt_compression",
    } );
} );


test( "an out-of-bounds EXT_meshopt_compression bufferView is rejected with parse_error", async () => {
    const encoder = loadMeshoptEncoder();
    const json = await meshoptJson( encoder );
    json.bufferViews[0].extensions.EXT_meshopt_compression.byteLength += 64;
    await expect( loadContext( json, { meshopt_decoder: MeshoptDecoder } ) ).rejects.toMatchObject( {
        code: "parse_error",
        feature: "EXT_meshopt_compression",
    } );
} );
