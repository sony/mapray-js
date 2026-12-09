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


function createDecodeMock( options = {} )
{
    const destroyed = [];
    const created = [];

    const makeClass = ( name, values ) => {
        const Base = createValueArrayClass( values );
        return class extends Base {
            constructor() { super(); this.kind = name; created.push( this ); }
        };
    };

    const attr_values = options.attr_values ?? [];
    const module = {
        DracoInt8Array:    makeClass( "int8", attr_values ),
        DracoUInt8Array:   makeClass( "uint8", attr_values ),
        DracoInt16Array:   makeClass( "int16", attr_values ),
        DracoUInt16Array:  makeClass( "uint16", attr_values ),
        DracoInt32Array:   makeClass( "int32", attr_values ),
        DracoUInt32Array:  makeClass( "uint32", options.uint32_values ?? attr_values ),
        DracoFloat32Array: makeClass( "float32", attr_values ),
        destroy: resource => { destroyed.push( resource ); },
    };

    const faces = options.faces ?? [];
    const decoder = {
        GetAttributeByUniqueId: () => ( { data_type: () => options.data_type } ),
        GetAttributeInt8ForAllPoints:   () => {},
        GetAttributeUInt8ForAllPoints:  () => {},
        GetAttributeInt16ForAllPoints:  () => {},
        GetAttributeUInt16ForAllPoints: () => {},
        GetAttributeInt32ForAllPoints:  () => {},
        GetAttributeUInt32ForAllPoints: () => {},
        GetAttributeFloatForAllPoints:  () => {},
        GetTriangleStripsFromMesh: () => {},
        // 面ごとに違う値を返すため、呼ばれた面の値へ差し替える
        GetFaceFromMesh: ( _geometry, i, buffer ) => {
            buffer.GetValue = j => faces[i][j];
        },
    };

    const draco_decoder = new DracoDecoder();
    draco_decoder._draco_module = module;
    draco_decoder._draco_decoder = decoder;

    return { draco_decoder, module, destroyed, created };
}


// インデックスは UInt32 で読む。Int32 だと頂点索引 >= 2^31 が負値になり、
// 頂点配列の範囲外アクセス (Google 3D Tiles の大メッシュで実際に起きる) になる。
test( "DracoDecoder.decodeIndices returns unsigned 32bit indices for TRIANGLES", () => {
    const faces = [
        [ 0, 1, 2 ],
        // 符号ビットが立つ索引。Int32 で読むと -2147483648 / -1 になる
        [ 0x80000000, 0xffffffff, 3 ],
    ];
    const { draco_decoder, destroyed, created } = createDecodeMock( { faces } );

    const buffer = draco_decoder.decodeIndices( { num_faces: () => faces.length }, 4 );
    const indices = new Uint32Array( buffer );

    expect( indices.length ).toBe( 6 );
    expect( buffer.byteLength ).toBe( 6 * 4 );
    expect( [ ...indices ] ).toEqual( [ 0, 1, 2, 0x80000000, 0xffffffff, 3 ] );
    // 走査用の wasm 配列は解放する (1 本だけ作って全面で再利用する)
    expect( created.filter( c => c.kind === "uint32" ).length ).toBe( 1 );
    expect( destroyed.length ).toBe( 1 );
} );


test( "DracoDecoder.decodeIndices reads TRIANGLE_STRIP indices as unsigned 32bit", () => {
    const strip = [ 0, 1, 2, 0xfffffffe ];
    const { draco_decoder, destroyed } = createDecodeMock( { uint32_values: strip } );

    const buffer = draco_decoder.decodeIndices( { num_faces: () => 0 }, 5 );
    const indices = new Uint32Array( buffer );

    expect( [ ...indices ] ).toEqual( strip );
    expect( destroyed.length ).toBe( 1 );
} );


// 属性の data_type() ごとに読み出す wasm 配列と JS の型付き配列が対応する。
// 取り違えるとバイト幅が変わり、頂点座標や色が黙って別の値になる。
test( "DracoDecoder.decodeVertexAttribute picks the typed array that matches data_type", () => {
    const table = [
        { data_type: 1,  values: [ -1, 2 ],        view: Int8Array,    kind: "int8" },
        { data_type: 11, values: [ 1, 0 ],         view: Int8Array,    kind: "int8" },
        { data_type: 2,  values: [ 200, 1 ],       view: Uint8Array,   kind: "uint8" },
        { data_type: 3,  values: [ -300, 4 ],      view: Int16Array,   kind: "int16" },
        { data_type: 4,  values: [ 65000, 4 ],     view: Uint16Array,  kind: "uint16" },
        { data_type: 5,  values: [ -70000, 8 ],    view: Int32Array,   kind: "int32" },
        { data_type: 7,  values: [ -70000, 8 ],    view: Int32Array,   kind: "int32" },
        { data_type: 6,  values: [ 4000000000, 8 ], view: Uint32Array, kind: "uint32" },
        { data_type: 8,  values: [ 4000000000, 8 ], view: Uint32Array, kind: "uint32" },
        { data_type: 9,  values: [ 0.5, -0.25 ],   view: Float32Array, kind: "float32" },
        { data_type: 10, values: [ 0.5, -0.25 ],   view: Float32Array, kind: "float32" },
    ];

    for ( const row of table ) {
        const { draco_decoder, destroyed, created } = createDecodeMock( {
            data_type: row.data_type, attr_values: row.values,
        } );

        const buffer = draco_decoder.decodeVertexAttribute( {}, 0 );
        const view = new row.view( buffer );

        expect( [ ...view ] ).toEqual( row.values );
        expect( buffer.byteLength ).toBe( row.values.length * row.view.BYTES_PER_ELEMENT );
        // 使った wasm 配列の種別が data_type と対応している
        expect( created.map( c => c.kind ) ).toEqual( [ row.kind ] );
        // wasm 側のバッファは必ず解放する
        expect( destroyed.length ).toBe( 1 );
    }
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
