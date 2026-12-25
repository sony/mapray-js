// 公開 PLATEAU の Draco b3dm は browser-test がデコードを通すだけで、結果の中身はここで固定する
import fs from "fs";
import path from "path";
import crypto from "crypto";
import DracoDecoder from "../dist/es/gltf/DracoDecoder";
import DracoModuleLoader from "../dist/es/gltf/DracoModuleLoader";
import WasmTool from "../dist/es/WasmTool";
import draco_factory from "../dist/es/wasm/draco_decoder.js";
import draco_base64 from "../dist/es/wasm/draco_decoder.wasm.js";
import { computeVendorFiles, requireExactVersion } from "../scripts/vendor-draco-core.js";


function createDracoModuleMock( options = {} )
{
    const destroyed = [];
    const ok = options.ok !== false;

    class Mesh {}
    class Status {
        ok() { return ok; }
    }

    const decoder = {
        GetEncodedGeometryType: () => "TRIANGULAR_MESH",
        DecodeArrayToMesh: () => new Status(),
    };

    const module = {
        TRIANGULAR_MESH: "TRIANGULAR_MESH",
        POINT_CLOUD: "POINT_CLOUD",
        Mesh,
        Decoder: function Decoder() { return decoder; },
        destroy: ( resource ) => { destroyed.push( resource ); },
    };

    return { module, decoder, destroyed, Mesh };
}


test( "DracoDecoder.createGeometry destroys the Mesh when decode fails", () => {
    const { module, destroyed, Mesh } = createDracoModuleMock( { ok: false } );
    const decoder = new DracoDecoder();
    decoder._draco_module = module;
    decoder._draco_decoder = new module.Decoder();

    const geometry = decoder.createGeometry( new ArrayBuffer( 8 ) );

    expect( geometry ).toBeUndefined();
    expect( destroyed.some( ( r ) => r instanceof Mesh ) ).toBe( true );
    expect( decoder.last_failure ).toEqual( expect.objectContaining( { unsupported: false, message: "draco::DecodeArrayToMesh failed" } ) );
} );


test( "DracoDecoder.dispose destroys the Decoder instance", () => {
    const { module, destroyed } = createDracoModuleMock( { ok: true } );
    const decoder_instance = new module.Decoder();
    const decoder = new DracoDecoder();
    decoder._draco_module = module;
    decoder._draco_decoder = decoder_instance;

    decoder.dispose();

    expect( destroyed ).toContain( decoder_instance );
    expect( decoder._draco_decoder ).toBeUndefined();
} );


function createValueArrayClass( values )
{
    return class DracoValueArray {
        size() { return values.length; }
        GetValue( i ) { return values[i]; }
    };
}


// draco::DataType の値 (draco/core/draco_types.h)
const DRACO_DATA_TYPES = {
    DT_INT8: 1, DT_UINT8: 2, DT_INT16: 3, DT_UINT16: 4, DT_INT32: 5, DT_UINT32: 6,
    DT_INT64: 7, DT_UINT64: 8, DT_FLOAT32: 9, DT_FLOAT64: 10, DT_BOOL: 11,
};

const VIEW_OF_REQUESTED_TYPE = {
    [DRACO_DATA_TYPES.DT_INT8]: Int8Array,
    [DRACO_DATA_TYPES.DT_UINT8]: Uint8Array,
    [DRACO_DATA_TYPES.DT_INT16]: Int16Array,
    [DRACO_DATA_TYPES.DT_UINT16]: Uint16Array,
    [DRACO_DATA_TYPES.DT_INT32]: Int32Array,
    [DRACO_DATA_TYPES.DT_UINT32]: Uint32Array,
    [DRACO_DATA_TYPES.DT_FLOAT32]: Float32Array,
};


function createDecodeMock( options = {} )
{
    const destroyed = [];
    const created = [];
    const requests = [];
    const freed = [];
    const malloced = [];

    const makeClass = ( name, values ) => {
        const Base = createValueArrayClass( values );
        return class extends Base {
            constructor() { super(); this.kind = name; created.push( this ); }
        };
    };

    let next_ptr = 16;
    const module = {
        ...DRACO_DATA_TYPES,
        HEAPU8: new Uint8Array( 1024 ),
        DracoUInt32Array: makeClass( "uint32", options.uint32_values ?? [] ),
        destroy: resource => { destroyed.push( resource ); },
        _malloc: size => {
            const ptr = next_ptr;
            next_ptr += Math.ceil( size / 8 ) * 8 + 8;
            malloced.push( ptr );
            return ptr;
        },
        _free: ptr => { freed.push( ptr ); },
    };

    // wasm のメモリが伸びたときと同じく、ヒープを新しい ArrayBuffer に差し替えてから書く
    const heapForWrite = () => {
        if ( options.grow_heap ) {
            const grown = new Uint8Array( module.HEAPU8.length * 2 );
            grown.set( module.HEAPU8 );
            module.HEAPU8 = grown;
        }
        return module.HEAPU8;
    };

    const attr_values = options.attr_values ?? [];
    const faces = options.faces ?? [];
    const decoder = {
        GetAttributeByUniqueId: () => ( { data_type: () => options.data_type, num_components: () => 1 } ),
        GetAttributeDataArrayForAllPoints: ( _geometry, _attribute, data_type, out_size, ptr ) => {
            requests.push( data_type );
            if ( options.copy_fails ) {
                return false;
            }
            const View = VIEW_OF_REQUESTED_TYPE[data_type];
            expect( out_size ).toBe( attr_values.length * View.BYTES_PER_ELEMENT );
            new View( heapForWrite().buffer, ptr, attr_values.length ).set( attr_values );
            return true;
        },
        GetTrianglesUInt32Array: ( _geometry, out_size, ptr ) => {
            if ( options.copy_fails ) {
                return false;
            }
            expect( out_size ).toBe( faces.length * 3 * 4 );
            new Uint32Array( heapForWrite().buffer, ptr, faces.length * 3 ).set( faces.flat() );
            return true;
        },
        GetTriangleStripsFromMesh: () => {},
    };

    const draco_decoder = new DracoDecoder();
    draco_decoder._draco_module = module;
    draco_decoder._draco_decoder = decoder;

    const geometry = {
        num_points: () => attr_values.length,
        num_faces: () => faces.length,
    };

    return { draco_decoder, module, geometry, destroyed, created, requests, freed, malloced };
}


// インデックスは UInt32 で読む。Int32 だと頂点索引 >= 2^31 が負値になり、
// 頂点配列の範囲外アクセス (Google 3D Tiles の大メッシュで実際に起きる) になる。
test( "DracoDecoder.decodeIndices returns unsigned 32bit indices for TRIANGLES", () => {
    const faces = [
        [ 7, 1, 2 ],
        // 符号ビットが立つ索引。Int32 で読むと -2147483648 / -1 になる
        [ 0x80000000, 0xffffffff, 3 ],
    ];
    const { draco_decoder, geometry } = createDecodeMock( { faces } );

    const buffer = draco_decoder.decodeIndices( geometry, 4 );

    expect( [ ...new Uint32Array( buffer ) ] ).toEqual( [ 7, 1, 2, 0x80000000, 0xffffffff, 3 ] );
} );


test( "DracoDecoder.decodeIndices frees the wasm heap it allocated for TRIANGLES", () => {
    const { draco_decoder, geometry, malloced, freed } = createDecodeMock( { faces: [ [ 7, 1, 2 ] ] } );

    draco_decoder.decodeIndices( geometry, 4 );

    expect( malloced.length ).toBe( 1 );
    expect( freed ).toEqual( malloced );
} );


test( "DracoDecoder.decodeIndices frees the wasm heap when the TRIANGLES copy fails", () => {
    const { draco_decoder, geometry, malloced, freed } = createDecodeMock( { faces: [ [ 7, 1, 2 ] ], copy_fails: true } );

    expect( () => draco_decoder.decodeIndices( geometry, 4 ) ).toThrow( "GetTrianglesUInt32Array" );
    expect( freed ).toEqual( malloced );
} );


test( "DracoDecoder.decodeIndices reads the indices from the wasm heap as it is after the copy", () => {
    const faces = [ [ 7, 1, 2 ], [ 3, 4, 5 ] ];
    const { draco_decoder, geometry } = createDecodeMock( { faces, grow_heap: true } );

    const buffer = draco_decoder.decodeIndices( geometry, 4 );

    expect( [ ...new Uint32Array( buffer ) ] ).toEqual( [ 7, 1, 2, 3, 4, 5 ] );
} );


test( "DracoDecoder.decodeIndices reads TRIANGLE_STRIP indices as unsigned 32bit", () => {
    const strip = [ 0, 1, 2, 0xfffffffe ];
    const { draco_decoder, geometry, destroyed } = createDecodeMock( { uint32_values: strip } );

    const buffer = draco_decoder.decodeIndices( geometry, 5 );
    const indices = new Uint32Array( buffer );

    expect( [ ...indices ] ).toEqual( strip );
    expect( destroyed.length ).toBe( 1 );
} );


// 属性の data_type() ごとに wasm へ要求する型と JS の型付き配列が対応する。
// 取り違えるとバイト幅が変わり、頂点座標や色が黙って別の値になる。
// 64bit 型と BOOL は 32bit / 8bit に変換して取り出す。
test.each( [
    { name: "DT_INT8",    data_type: 1,  values: [ -1, 2 ],          view: Int8Array,    request: "DT_INT8" },
    { name: "DT_BOOL",    data_type: 11, values: [ 1, 0 ],           view: Int8Array,    request: "DT_INT8" },
    { name: "DT_UINT8",   data_type: 2,  values: [ 200, 1 ],         view: Uint8Array,   request: "DT_UINT8" },
    { name: "DT_INT16",   data_type: 3,  values: [ -300, 4 ],        view: Int16Array,   request: "DT_INT16" },
    { name: "DT_UINT16",  data_type: 4,  values: [ 65000, 4 ],       view: Uint16Array,  request: "DT_UINT16" },
    { name: "DT_INT32",   data_type: 5,  values: [ -70000, 8 ],      view: Int32Array,   request: "DT_INT32" },
    { name: "DT_INT64",   data_type: 7,  values: [ -70000, 8 ],      view: Int32Array,   request: "DT_INT32" },
    { name: "DT_UINT32",  data_type: 6,  values: [ 4000000000, 8 ],  view: Uint32Array,  request: "DT_UINT32" },
    { name: "DT_UINT64",  data_type: 8,  values: [ 4000000000, 8 ],  view: Uint32Array,  request: "DT_UINT32" },
    { name: "DT_FLOAT32", data_type: 9,  values: [ 0.5, -0.25 ],     view: Float32Array, request: "DT_FLOAT32" },
    { name: "DT_FLOAT64", data_type: 10, values: [ 0.5, -0.25 ],     view: Float32Array, request: "DT_FLOAT32" },
] )( "DracoDecoder.decodeVertexAttribute reads a $name attribute as $request", ( row ) => {
    const { draco_decoder, geometry, requests } = createDecodeMock( {
        data_type: row.data_type, attr_values: row.values,
    } );

    const buffer = draco_decoder.decodeVertexAttribute( geometry, 0 );

    expect( requests ).toEqual( [ DRACO_DATA_TYPES[row.request] ] );
    expect( buffer.byteLength ).toBe( row.values.length * row.view.BYTES_PER_ELEMENT );
    expect( [ ...new row.view( buffer ) ] ).toEqual( row.values );
} );


test( "DracoDecoder.decodeVertexAttribute frees the wasm heap it allocated", () => {
    const { draco_decoder, geometry, malloced, freed } = createDecodeMock( { data_type: 9, attr_values: [ 0.5, -0.25 ] } );

    draco_decoder.decodeVertexAttribute( geometry, 0 );

    expect( malloced.length ).toBe( 1 );
    expect( freed ).toEqual( malloced );
} );


test( "DracoDecoder.decodeVertexAttribute frees the wasm heap when the copy fails", () => {
    const { draco_decoder, geometry, malloced, freed } = createDecodeMock( { data_type: 9, attr_values: [ 0.5, -0.25 ], copy_fails: true } );

    expect( () => draco_decoder.decodeVertexAttribute( geometry, 0 ) ).toThrow( "GetAttributeDataArrayForAllPoints" );
    expect( freed ).toEqual( malloced );
} );


test( "DracoDecoder.decodeVertexAttribute reads the values from the wasm heap as it is after the copy", () => {
    const { draco_decoder, geometry } = createDecodeMock( { data_type: 9, attr_values: [ 0.5, -0.25, 1.5 ], grow_heap: true } );

    const buffer = draco_decoder.decodeVertexAttribute( geometry, 0 );

    expect( [ ...new Float32Array( buffer ) ] ).toEqual( [ 0.5, -0.25, 1.5 ] );
} );


// POINT_CLOUD は未実装。undefined を返して呼び出し側が扱えるようにする
// (例外にすると Draco の点群を含むタイルでロード全体が落ちる)。
test( "DracoDecoder.createGeometry returns undefined for a point cloud without destroying anything", () => {
    const { module, destroyed } = createDracoModuleMock( { ok: true } );
    module.Decoder = function Decoder() {
        return {
            GetEncodedGeometryType: () => "POINT_CLOUD",
            DecodeArrayToMesh: () => { throw new Error( "must not decode a point cloud as a mesh" ); },
        };
    };
    const decoder = new DracoDecoder();
    decoder._draco_module = module;
    decoder._draco_decoder = new module.Decoder();

    expect( decoder.createGeometry( new ArrayBuffer( 8 ) ) ).toBeUndefined();
    expect( destroyed ).toEqual( [] );
} );


// デコード成功時に解放するのは Status だけ。Mesh は呼び出し側 (Context) が
// destroyResource で解放するので、ここで解放すると二重解放になる。
test( "DracoDecoder.createGeometry keeps the Mesh and frees only the Status on success", () => {
    const { module, destroyed, Mesh } = createDracoModuleMock( { ok: true } );
    const decoder = new DracoDecoder();
    decoder._draco_module = module;
    decoder._draco_decoder = new module.Decoder();

    const geometry = decoder.createGeometry( new ArrayBuffer( 8 ) );

    expect( geometry ).toBeInstanceOf( Mesh );
    expect( destroyed.some( r => r instanceof Mesh ) ).toBe( false );
    expect( destroyed.length ).toBe( 1 );

    // 呼び出し側の解放経路
    decoder.destroyResource( geometry );
    expect( destroyed ).toContain( geometry );
} );


// --- 同梱した wasm ------------------------------------------------------

const DRACO3D_DIR = path.dirname( require.resolve( "draco3d/package.json" ) );
const SRC_WASM_DIR = path.resolve( __dirname, "../src/wasm" );
const PACKAGE_JSON_PATH = path.resolve( __dirname, "../package.json" );

const sha256 = buffer => crypto.createHash( "sha256" ).update( buffer ).digest( "hex" );

const readJson = file => JSON.parse( fs.readFileSync( file, "utf8" ) );

const declaredVersion = () => readJson( PACKAGE_JSON_PATH ).devDependencies.draco3d;
const installedVersion = () => readJson( path.join( DRACO3D_DIR, "package.json" ) ).version;


function expectedVendorFiles()
{
    return computeVendorFiles( {
        upstream_glue: fs.readFileSync( path.join( DRACO3D_DIR, "draco_decoder_nodejs.js" ), "utf8" ),
        upstream_wasm: fs.readFileSync( path.join( DRACO3D_DIR, "draco_decoder.wasm" ) ),
    } );
}


test( "the declared draco3d version is the installed one", () => {
    const declared = declaredVersion();

    expect( installedVersion() ).toBe( declared );
    expect( requireExactVersion( declared, installedVersion() ) ).toBe( declared );
} );


test( "the bundled Draco wasm is the unmodified upstream binary", () => {
    const expected = expectedVendorFiles();
    const vendored = fs.readFileSync( path.join( SRC_WASM_DIR, "draco_decoder.wasm" ) );

    expect( sha256( vendored ) ).toBe( expected.wasm_sha256 );
} );


// グルーと wasm はバージョンが揃っていないと初期化に失敗する。グルーだけ
// 上流と違う状態 (手で書き換えた・別バージョンを混ぜた) を検知する。
test( "the bundled Draco glue is the upstream glue with only the documented edits", () => {
    const expected = expectedVendorFiles();
    const vendored = fs.readFileSync( path.join( SRC_WASM_DIR, "draco_decoder.js" ), "utf8" );

    // 1 行が巨大なので差分ではなく sha256 で比べる
    expect( sha256( Buffer.from( vendored, "utf8" ) ) )
        .toBe( sha256( Buffer.from( expected.glue, "utf8" ) ) );

    expect( vendored ).not.toContain( 'require("fs")' );
    expect( vendored ).not.toContain( 'require("path")' );
    expect( vendored ).not.toContain( "__dirname" );
} );


// CDN を参照する経路が残っていないこと。残っていると同梱の意味が無くなる上、
// SRI 無しの外部スクリプト読み込みが復活する。
test( "the built Draco loader has no external decoder URL", () => {
    const built = fs.readFileSync(
        path.resolve( __dirname, "../dist/es/gltf/DracoModuleLoader.js" ), "utf8" );

    expect( built ).not.toContain( "gstatic" );
    expect( built ).not.toContain( "http" );
    expect( built ).not.toContain( "importScripts" );
    // 同梱 wasm から生成している
    expect( built ).toContain( "draco_decoder.wasm.js" );
} );


// fixture をリポジトリに置かず、同梱デコーダと同じ版の draco3d エンコーダで .drc を作る
async function encodeTriangle( positions, indices )
{
    // eslint-disable-next-line
    const draco3d = require( "draco3d" );
    const enc = await draco3d.createEncoderModule( {} );

    const builder = new enc.MeshBuilder();
    const mesh = new enc.Mesh();
    builder.AddFacesToMesh( mesh, indices.length / 3, indices );
    builder.AddFloatAttributeToMesh( mesh, enc.POSITION, positions.length / 3, 3, positions );

    const encoder = new enc.Encoder();
    encoder.SetSpeedOptions( 10, 10 );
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

    return buffer.buffer;
}


// 同梱 wasm で実際にデコードする。ネットワークには一切触らない
// (fetch も importScripts も呼ばない) ので、CDN 到達不能な環境でも通る。
test( "DracoDecoder decodes a real mesh with the bundled wasm and no network", async () => {
    const positions = new Float32Array( [ 0, 0, 0, 1, 0, 0, 0, 1, 0 ] );
    const indices = new Uint32Array( [ 0, 1, 2 ] );
    const drc = await encodeTriangle( positions, indices );

    const decoder = new DracoDecoder();
    await decoder.init();

    const geometry = decoder.createGeometry( drc );
    expect( geometry ).toBeDefined();
    expect( geometry.num_faces() ).toBe( 1 );

    const decoded_indices = new Uint32Array( decoder.decodeIndices( geometry, 4 ) );
    expect( decoded_indices.length ).toBe( 3 );

    const decoded_positions = new Float32Array( decoder.decodeVertexAttribute( geometry, 0 ) );
    expect( decoded_positions.length ).toBe( 9 );

    // 頂点の並びはエンコーダの都合で変わるので、面を構成する座標の集合で比較する
    const faceVertices = ( pos, idx ) => Array.from( idx ).map(
        i => [ pos[3 * i], pos[3 * i + 1], pos[3 * i + 2] ].join( "," )
    ).sort();
    // 量子化 16bit の丸めが入るので小数を落として比較する
    const rounded = new Float32Array( decoded_positions.length );
    for ( let i = 0; i < decoded_positions.length; ++i ) {
        rounded[i] = Math.round( decoded_positions[i] * 1000 ) / 1000;
    }
    expect( faceVertices( rounded, decoded_indices ) )
        .toEqual( faceVertices( positions, indices ) );

    decoder.destroyResource( geometry );
    decoder.dispose();
} );


// 量子化しない sequential 符号化は値も点と面の並びも変えないので、エンコーダへの入力と完全一致で比べられる
async function encodeLosslessMesh( positions, indices, generic )
{
    // eslint-disable-next-line
    const draco3d = require( "draco3d" );
    const enc = await draco3d.createEncoderModule( {} );

    const builder = new enc.MeshBuilder();
    const mesh = new enc.Mesh();
    builder.AddFacesToMesh( mesh, indices.length / 3, indices );
    const position_id = builder.AddFloatAttributeToMesh( mesh, enc.POSITION, positions.length / 3, 3, positions );
    const generic_id = generic
        ? builder[generic.add]( mesh, enc.GENERIC, generic.values.length, 1, generic.values )
        : undefined;

    const encoder = new enc.Encoder();
    encoder.SetEncodingMethod( enc.MESH_SEQUENTIAL_ENCODING );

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

    return { drc: buffer.buffer, position_id, generic_id };
}


// 5 点・3 面。座標は成分ごとに違う値で、float32 で正確に表せないもの (3.3 など) も含める
const LOSSLESS_POSITIONS = new Float32Array( [
    1.5, -2.25, 3.125,   400000.0, 2.75, -3.5,   4.5, 5.0625, 0.001,
    -1.75, 5.5, 3.3,     2.2, 7.7, -3.9,
] );
const LOSSLESS_INDICES = new Uint32Array( [ 0, 1, 2,  0, 2, 3,  2, 4, 3 ] );


async function decodeLossless( generic, read )
{
    const { drc, position_id, generic_id } = await encodeLosslessMesh( LOSSLESS_POSITIONS, LOSSLESS_INDICES, generic );

    const decoder = new DracoDecoder();
    await decoder.init();
    const geometry = decoder.createGeometry( drc );
    try {
        return read( decoder, geometry, { position_id, generic_id } );
    }
    finally {
        decoder.destroyResource( geometry );
        decoder.dispose();
    }
}


test( "DracoDecoder.decodeIndices returns the encoded TRIANGLES indices with the bundled wasm", async () => {
    const indices = await decodeLossless( undefined, ( decoder, geometry ) =>
        new Uint32Array( decoder.decodeIndices( geometry, 4 ) ) );

    expect( indices ).toEqual( LOSSLESS_INDICES );
} );


test( "DracoDecoder.decodeVertexAttribute returns the encoded float32 positions bit for bit with the bundled wasm", async () => {
    const positions = await decodeLossless( undefined, ( decoder, geometry, ids ) =>
        new Float32Array( decoder.decodeVertexAttribute( geometry, ids.position_id ) ) );

    expect( new Uint32Array( positions.buffer ) ).toEqual( new Uint32Array( LOSSLESS_POSITIONS.buffer ) );
} );


// エンコーダは 2^31 以上の uint32 と int32 の端の値を扱えないので、その手前の値を使う
test.each( [
    { name: "int8",   add: "AddInt8Attribute",   values: new Int8Array( [ -128, 127, -3, 4, 5 ] ) },
    { name: "uint8",  add: "AddUInt8Attribute",  values: new Uint8Array( [ 255, 1, 2, 3, 200 ] ) },
    { name: "int16",  add: "AddInt16Attribute",  values: new Int16Array( [ -32768, 32767, -300, 4, 5 ] ) },
    { name: "uint16", add: "AddUInt16Attribute", values: new Uint16Array( [ 65535, 1, 2, 3, 40000 ] ) },
    { name: "int32",  add: "AddInt32Attribute",  values: new Int32Array( [ -70000, 123456, -3, 4, 5 ] ) },
    { name: "uint32", add: "AddUInt32Attribute", values: new Uint32Array( [ 70000, 1, 2, 3, 123456 ] ) },
] )( "DracoDecoder.decodeVertexAttribute returns the encoded $name values with the bundled wasm", async ( generic ) => {
    const decoded = await decodeLossless( generic, ( decoder, geometry, ids ) =>
        new generic.values.constructor( decoder.decodeVertexAttribute( geometry, ids.generic_id ) ) );

    expect( decoded ).toEqual( generic.values );
} );


// wasm のコンパイルはページで 1 回だけ。タイル毎に load() されるので、
// 同じモジュールを返さないと 285KB のコンパイルを毎回やり直す。
test( "DracoModuleLoader.load compiles the bundled wasm only once", async () => {
    const first = await new DracoModuleLoader().load();
    const second = await new DracoModuleLoader().load();

    expect( first ).toBeDefined();
    expect( second ).toBe( first );
} );


// 壊れた wasm で「無言で待ち続ける」ことがないこと。失敗時に null を resolve すると
// 呼び出し側が原因不明の TypeError で落ちるので、理由を持って reject する。
test( "a corrupted bundled wasm rejects instead of hanging", async () => {
    // base64 の 1 文字を変えて wasm 本体のバイトを壊す
    const at = Math.floor( draco_base64.length / 2 );
    const original = draco_base64[at];
    const broken = draco_base64.slice( 0, at )
        + ( original === "A" ? "B" : "A" )
        + draco_base64.slice( at + 1 );
    expect( broken.length ).toBe( draco_base64.length );
    expect( broken ).not.toBe( draco_base64 );

    const warn_spy = jest.spyOn( console, "warn" ).mockImplementation( () => {} );
    try {
        await expect( WasmTool.createEmObjectByBese64( broken, draco_factory ) ).rejects.toThrow();
    }
    finally {
        warn_spy.mockRestore();
    }
}, 20000 );
