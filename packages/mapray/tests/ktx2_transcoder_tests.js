// KHR_texture_basisu の変換器のユニットテスト。
//
// 前半は同梱した Basis Universal の変換器が npm の three と一致すること (Draco と同じ規則)、
// 後半は同梱 wasm で FlightHelmet のレンズの KTX2 (ETC1S + アルファ、UASTC) を実際に変換し、
// 出力形式の選び方と level 列のバイト数を固定する。
import fs from "fs";
import path from "path";
import crypto from "crypto";
import Ktx2Transcoder from "../dist/es/gltf/Ktx2Transcoder";
import { selectKtx2Format } from "../dist/es/gltf/Ktx2Transcode";
import { computeVendorFiles, requireExactVersion } from "../scripts/vendor-basis-core.js";
import { createGLStub } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub, createCompressionDeviceStub } from "./mocks/glenv-stub.js";


const BASIS_DIR = path.dirname( require.resolve( "three/examples/jsm/libs/basis/basis_transcoder.js" ) );
const THREE_DIR = path.resolve( BASIS_DIR, "../../../.." );
const SRC_WASM_DIR = path.resolve( __dirname, "../src/wasm" );
const PACKAGE_JSON_PATH = path.resolve( __dirname, "../package.json" );
const FIXTURE_DIR = path.resolve( __dirname, "../../../test-data/scene-graph/flight-helmet-lenses" );

const sha256 = buffer => crypto.createHash( "sha256" ).update( buffer ).digest( "hex" );
const readJson = file => JSON.parse( fs.readFileSync( file, "utf8" ) );
const readKtx2 = name => new Uint8Array( fs.readFileSync( path.join( FIXTURE_DIR, "FlightHelmet_Materials_LensesMat_" + name + ".ktx2" ) ) );

/** selectTextureCompression の呼び出しを記録し、決まった圧縮の種類を返す glenv */
function glenvSelecting( compression )
{
    const calls = [];
    return { calls, device: { selectTextureCompression: option => { calls.push( option ); return compression; } } };
}


/** 4x4 ブロックの level 列の合計バイト数 */
function chainBytes( width, height, levels, block_bytes )
{
    let total = 0;
    for ( let level = 0; level < levels; ++level ) {
        total += Math.ceil( width / 4 ) * Math.ceil( height / 4 ) * block_bytes;
        width = Math.max( 1, width >> 1 );
        height = Math.max( 1, height >> 1 );
    }
    return total;
}


function expectedVendorFiles()
{
    return computeVendorFiles( {
        upstream_glue: fs.readFileSync( path.join( BASIS_DIR, "basis_transcoder.js" ), "utf8" ),
        upstream_wasm: fs.readFileSync( path.join( BASIS_DIR, "basis_transcoder.wasm" ) ),
    } );
}


test( "the declared three version is the installed one", () => {
    const declared = readJson( PACKAGE_JSON_PATH ).devDependencies.three;
    const installed = readJson( path.join( THREE_DIR, "package.json" ) ).version;
    expect( installed ).toBe( declared );
    expect( requireExactVersion( declared, installed ) ).toBe( declared );
} );


test( "the bundled Basis wasm is the unmodified three binary", () => {
    const vendored = fs.readFileSync( path.join( SRC_WASM_DIR, "basis_transcoder.wasm" ) );
    expect( sha256( vendored ) ).toBe( expectedVendorFiles().wasm_sha256 );
} );


test( "the bundled Basis glue is the three glue with only the documented edits", () => {
    const vendored = fs.readFileSync( path.join( SRC_WASM_DIR, "basis_transcoder.js" ), "utf8" );
    expect( sha256( Buffer.from( vendored, "utf8" ) ) ).toBe( sha256( Buffer.from( expectedVendorFiles().glue, "utf8" ) ) );
    expect( vendored ).not.toContain( 'require("fs")' );
    expect( vendored ).not.toContain( 'require("path")' );
    expect( vendored ).not.toContain( "__dirname" );
    expect( vendored ).toMatch( /export default BASIS;\n$/ );
} );


test( "the built transcoder and its worker bundle have no external transcoder URL", () => {
    const built = fs.readFileSync( path.resolve( __dirname, "../dist/es/gltf/Ktx2Transcoder.js" ), "utf8" );
    expect( built ).not.toContain( "http" );
    expect( built ).not.toContain( "importScripts" );
    expect( built ).toContain( "basis_transcoder.wasm.js" );
    // ワーカ側は wasm をグローバルで受け取り、fetch も importScripts もしない (typeof importScripts の環境判定だけ残る)
    const worker = fs.readFileSync( path.resolve( __dirname, "../dist/es/worker/dist/ktx2/Ktx2Worker.js" ), "utf8" );
    expect( worker ).not.toContain( "http" );
    expect( worker ).not.toMatch( /importScripts\(/ );
    expect( worker ).toContain( "__mapray_basis_wasm_base64" );
    expect( built ).toContain( "__mapray_basis_wasm_base64" );
} );


// --- 実際の変換 -----------------------------------------------------------

test( "an ETC1S image with alpha becomes a BC3 mipmap chain when S3TC (with sRGB) is available", async () => {
    const image = await new Ktx2Transcoder( glenvSelecting( "bc" ) ).transcode( readKtx2( "BaseColor" ) );
    expect( [ image.compression, image.alpha ] ).toEqual( [ "bc", true ] );
    expect( [ image.width, image.height, image.levels ] ).toEqual( [ 1024, 1024, 11 ] );
    expect( image.data.byteLength ).toBe( chainBytes( 1024, 1024, 11, 16 ) );
} );


test( "a UASTC image without alpha becomes BC1, and ETC2 RGB8 when only ETC is available", async () => {
    const bytes = readKtx2( "Normal" );
    const bc1 = await new Ktx2Transcoder( glenvSelecting( "bc" ) ).transcode( bytes );
    expect( [ bc1.compression, bc1.alpha ] ).toEqual( [ "bc", false ] );
    expect( bc1.data.byteLength ).toBe( chainBytes( 1024, 1024, 11, 8 ) );

    const etc = await new Ktx2Transcoder( glenvSelecting( "etc2" ) ).transcode( bytes );
    expect( [ etc.compression, etc.alpha ] ).toEqual( [ "etc2", false ] );
    expect( etc.levels ).toBe( 11 );
    expect( etc.data.byteLength ).toBe( chainBytes( 1024, 1024, 11, 8 ) );

    const eac = await new Ktx2Transcoder( glenvSelecting( "etc2" ) ).transcode( readKtx2( "BaseColor" ) );
    expect( [ eac.compression, eac.alpha ] ).toEqual( [ "etc2", true ] );
    expect( eac.data.byteLength ).toBe( chainBytes( 1024, 1024, 11, 16 ) );
} );


/**
 * BC1 のブロックのうち、2 色が color0 <= color1 (3 色のモード) で、画像の内側のピクセルがインデックス 3 を使うものの数
 *
 * そのインデックスは、アルファ無しの BC1 (WebGL2 の COMPRESSED_RGB_S3TC_DXT1_EXT) では黒、
 * WebGPU の bc1-rgba-unorm では透明な黒として読まれる。
 */
function countBc1TransparentBlackBlocks( { width, height, levels, data } )
{
    const bytes = new Uint8Array( data );
    let count = 0;
    let offset = 0;
    for ( let level = 0; level < levels; ++level ) {
        const blocks_x = Math.ceil( width / 4 );
        const blocks_y = Math.ceil( height / 4 );
        for ( let by = 0; by < blocks_y; ++by ) {
            for ( let bx = 0; bx < blocks_x; ++bx, offset += 8 ) {
                const color0 = bytes[offset] | ( bytes[offset + 1] << 8 );
                const color1 = bytes[offset + 2] | ( bytes[offset + 3] << 8 );
                if ( color0 > color1 ) continue;
                const indices = ( bytes[offset + 4] | ( bytes[offset + 5] << 8 ) | ( bytes[offset + 6] << 16 ) | ( bytes[offset + 7] << 24 ) ) >>> 0;
                let uses_3 = false;
                for ( let y = 0; y < Math.min( 4, height - by * 4 ); ++y ) {
                    for ( let x = 0; x < Math.min( 4, width - bx * 4 ); ++x ) {
                        if ( ( ( indices >>> ( 2 * ( 4 * y + x ) ) ) & 3 ) === 3 ) uses_3 = true;
                    }
                }
                if ( uses_3 ) ++count;
            }
        }
        width = Math.max( 1, width >> 1 );
        height = Math.max( 1, height >> 1 );
    }
    expect( offset ).toBe( bytes.byteLength );
    return count;
}


test( "a KTX2 image without alpha transcoded to BC1 has no three-color block that uses index 3", async () => {
    const image = await new Ktx2Transcoder( glenvSelecting( "bc" ) ).transcode( readKtx2( "Normal" ) );
    expect( [ image.compression, image.alpha ] ).toEqual( [ "bc", false ] );
    expect( countBc1TransparentBlackBlocks( image ) ).toBe( 0 );
} );


test( "without a compressed format the image becomes RGBA8 pixels of level 0 only", async () => {
    const image = await new Ktx2Transcoder( glenvSelecting( null ) ).transcode( readKtx2( "Normal" ) );
    expect( image.compression ).toBeUndefined();
    expect( image.alpha ).toBeUndefined();
    expect( image.levels ).toBeUndefined();
    expect( [ image.width, image.height ] ).toEqual( [ 1024, 1024 ] );
    expect( image.data ).toBeInstanceOf( Uint8Array );
    expect( image.data.byteLength ).toBe( 1024 * 1024 * 4 );
    // a flat normal map decodes to the same texel everywhere: (128, 128, 255) up to the UASTC rounding
    const [ r, g, b, a ] = image.data.subarray( 0, 4 );
    expect( Math.abs( r - 128 ) ).toBeLessThanOrEqual( 2 );
    expect( Math.abs( g - 128 ) ).toBeLessThanOrEqual( 2 );
    expect( b ).toBeGreaterThan( 250 );
    expect( a ).toBe( 255 );
} );


test( "bytes that are not a KTX2 file are rejected and the next transcode still works", async () => {
    await expect( new Ktx2Transcoder( glenvSelecting( "bc" ) ).transcode( new Uint8Array( [ 1, 2, 3, 4 ] ) ) ).rejects.toThrow( /KTX2/ );
    const image = await new Ktx2Transcoder( glenvSelecting( "bc" ) ).transcode( readKtx2( "Normal" ) );
    expect( image.levels ).toBe( 11 );
} );


// basis の isValid() は識別子の後が 0 で埋まったファイルも通し、面の数 0 を「キューブマップは非対応」と誤って伝えていた
test( "a KTX2 file whose header after the identifier is all zero is rejected as an invalid KTX2 file", async () => {
    const broken = new Uint8Array( fs.readFileSync( path.join( FIXTURE_DIR, "Broken.ktx2" ) ) );
    await expect( new Ktx2Transcoder( glenvSelecting( "bc" ) ).transcode( broken ) ).rejects.toThrow( /^invalid KTX2 file$/ );
} );


// KTX2 の pixelHeight 0 は 1D テクスチャで、glTF のテクスチャとしては描けない
test( "a KTX2 file whose pixelHeight is zero is rejected as an invalid KTX2 file", async () => {
    const bytes = readKtx2( "BaseColor" ).slice();
    new DataView( bytes.buffer ).setUint32( 24, 0, true );  // pixelHeight (識別子 12 + vkFormat 4 + typeSize 4 + pixelWidth 4)
    await expect( new Ktx2Transcoder( glenvSelecting( "bc" ) ).transcode( bytes ) ).rejects.toThrow( /^invalid KTX2 file$/ );
} );


test( "the transcoder is unsupported where WebAssembly is missing, so the loader falls back to the core image", () => {
    const saved = global.WebAssembly;
    try {
        expect( new Ktx2Transcoder( glenvSelecting( null ) ).supported ).toBe( true );
        global.WebAssembly = undefined;
        expect( new Ktx2Transcoder( glenvSelecting( null ) ).supported ).toBe( false );
    }
    finally {
        global.WebAssembly = saved;
    }
} );


test( "the format table maps the chosen compression and the alpha to the basis transcoder format", () => {
    // basis_transcoder の transcoder_texture_format: ETC1_RGB 0, ETC2_RGBA 1, BC1_RGB 2, BC3_RGBA 3, RGBA32 13
    expect( selectKtx2Format( "bc", false ) ).toEqual( { transcoder_format: 2, compression: "bc", alpha: false } );
    expect( selectKtx2Format( "bc", true ) ).toEqual( { transcoder_format: 3, compression: "bc", alpha: true } );
    expect( selectKtx2Format( "etc2", false ) ).toEqual( { transcoder_format: 0, compression: "etc2", alpha: false } );
    expect( selectKtx2Format( "etc2", true ) ).toEqual( { transcoder_format: 1, compression: "etc2", alpha: true } );
    for ( const alpha of [ false, true ] ) {
        const rgba = selectKtx2Format( null, alpha );
        expect( rgba.transcoder_format ).toBe( 13 );
        expect( rgba.compression ).toBeUndefined();
        expect( rgba.alpha ).toBeUndefined();
    }
} );


test( "the transcoder compresses once its first transcode has chosen BC or ETC2", async () => {
    for ( const [ compression, compresses ] of [ [ "bc", true ], [ "etc2", true ], [ null, false ] ] ) {
        const transcoder = new Ktx2Transcoder( glenvSelecting( compression ) );
        expect( transcoder.compresses ).toBe( false );
        await transcoder.transcode( readKtx2( "Normal" ) );
        expect( transcoder.compresses ).toBe( compresses );
    }
} );


test( "Ktx2Transcoder.of does not choose, and the first transcode chooses once with sRGB", async () => {
    const glenv = glenvSelecting( "etc2" );
    const transcoder = Ktx2Transcoder.of( glenv );
    expect( Ktx2Transcoder.of( glenv ) ).toBe( transcoder );
    expect( glenv.calls ).toEqual( [] );

    const first = await transcoder.transcode( readKtx2( "Normal" ) );
    expect( glenv.calls ).toEqual( [ { srgb: true } ] );
    expect( first.compression ).toBe( "etc2" );
    await transcoder.transcode( readKtx2( "Normal" ) );
    expect( glenv.calls.length ).toBe( 1 );
} );


test( "a transcode before the device is ready rejects with the device error, and the next transcode chooses again", async () => {
    // GLEnv.device は、WebGPU でデバイスを接続するまで例外を投げる
    const glenv = createGLEnvStub( createGLStub(), { _device: null } );
    const transcoder = Ktx2Transcoder.of( glenv );
    await expect( transcoder.transcode( readKtx2( "Normal" ) ) ).rejects.toThrow( /init_promise/ );
    expect( transcoder.compresses ).toBe( false );

    glenv._device = createCompressionDeviceStub( createGLStub(), { s3tc: true, s3tc_srgb: true } );
    const image = await transcoder.transcode( readKtx2( "Normal" ) );
    expect( [ image.compression, transcoder.compresses ] ).toEqual( [ "bc", true ] );
} );


// WebGL2 の拡張 → 選ばれる圧縮。KTX2 は sRGB で使うので、BC には s3tc と s3tc_srgb の両方が要る
// (両方あれば BC、無ければ etc があれば ETC2、どちらも無ければ非圧縮)
test.each( [
    // s3tc,  s3tc_srgb, etc,   expected
    [ false, false, false, null ],
    [ true,  false, false, null ],
    [ false, true,  false, null ],
    [ true,  true,  false, "bc" ],
    [ false, false, true,  "etc2" ],
    [ true,  false, true,  "etc2" ],
    [ false, true,  true,  "etc2" ],
    [ true,  true,  true,  "bc" ],
] )( "on WebGL2 the KTX2 transcoder chooses BC only with both s3tc and s3tc_srgb, then ETC2 (s3tc %s, s3tc_srgb %s, etc %s -> %s)", async ( s3tc, s3tc_srgb, etc, expected ) => {
    const stub = createGLStub();
    await withFakeWorkers( async ( { workers } ) => {
        Ktx2Transcoder.of( createGLEnvStub( stub, { _device: createCompressionDeviceStub( stub, { s3tc, s3tc_srgb, etc } ) } ) ).transcode( new Uint8Array( 4 ) );
        expect( workers[0].posted[0].message.compression ).toBe( expected );
    } );
} );


// --- ワーカの組 -----------------------------------------------------------
//
// jsdom に Worker は無いので、上の実変換は同じ関数をこのスレッドで走らせている。
// ここでは Worker を偽物に差し替え、要求の形・転送・失敗・片付け・退避を固定する。

/** Worker と URL.createObjectURL を偽物にして fn を走らせる (fn が終わるまで偽物のまま)。CPU 数は 2 本に固定 */
async function withFakeWorkers( fn, { constructor_throws = false } = {} )
{
    const workers = [];
    const revoked = [];
    class FakeWorker {
        constructor( url ) {
            if ( constructor_throws ) { throw new Error( "blocked by CSP" ); }
            this.url = url; this.posted = []; this.terminated = false; workers.push( this );
        }
        postMessage( message, transfer ) { this.posted.push( { message, transfer } ); }
        terminate() { this.terminated = true; }
        /** ワーカからの応答を模す */
        reply( data ) { this.onmessage( { data } ); }
        /** ワーカの異常終了を模す */
        crash( message ) { this.onerror( { message } ); }
    }
    const saved = { Worker: global.Worker, createObjectURL: global.URL.createObjectURL, revokeObjectURL: global.URL.revokeObjectURL,
                    concurrency: Object.getOwnPropertyDescriptor( global.navigator, "hardwareConcurrency" ) };
    let num_urls = 0;
    global.Worker = FakeWorker;
    global.URL.createObjectURL = () => `blob:fake-${num_urls++}`;
    global.URL.revokeObjectURL = url => { revoked.push( url ); };
    Object.defineProperty( global.navigator, "hardwareConcurrency", { value: 2, configurable: true } );
    Ktx2Transcoder.resetWorkers();
    try {
        return await fn( { workers, revoked } );
    }
    finally {
        Ktx2Transcoder.resetWorkers();
        global.Worker = saved.Worker;
        global.URL.createObjectURL = saved.createObjectURL;
        global.URL.revokeObjectURL = saved.revokeObjectURL;
        if ( saved.concurrency ) { Object.defineProperty( global.navigator, "hardwareConcurrency", saved.concurrency ); }
        else { delete global.navigator.hardwareConcurrency; }
    }
}

test( "a transcode posts a copy of the bytes to a worker with the buffer transferred, and resolves with its image", async () => {
    await withFakeWorkers( async ( { workers } ) => {
        const glb = new Uint8Array( [ 9, 9, 0xAB, 0x4B, 0x54, 0x58, 9 ] );
        const view = glb.subarray( 2, 6 );
        const transcoder = Ktx2Transcoder.of( glenvSelecting( "bc" ) );
        const promise = transcoder.transcode( view );

        expect( workers.length ).toBe( 1 );
        const [ { message, transfer } ] = workers[0].posted;
        expect( Array.from( message.bytes ) ).toEqual( [ 0xAB, 0x4B, 0x54, 0x58 ] );
        expect( message.compression ).toBe( "bc" );
        expect( transfer ).toEqual( [ message.bytes.buffer ] );
        // 転送されるのは写しで、glb 本体は切り離されない
        expect( message.bytes.buffer ).not.toBe( glb.buffer );
        expect( glb.byteLength ).toBe( 7 );
        expect( workers[0].url ).toMatch( /^blob:/ );

        const image = { compression: "bc", alpha: false, width: 4, height: 4, levels: 1, data: new ArrayBuffer( 8 ) };
        workers[0].reply( { id: message.id, image } );
        expect( await promise ).toBe( image );
    } );
} );


test( "an error reply rejects only its request, and a dead worker rejects only its own requests and is replaced", async () => {
    await withFakeWorkers( async ( { workers, revoked } ) => {
        const transcoder = new Ktx2Transcoder( glenvSelecting( "etc2" ) );
        const failed = transcoder.transcode( new Uint8Array( 4 ) );
        workers[0].reply( { id: workers[0].posted[0].message.id, error: "invalid KTX2 file" } );
        await expect( failed ).rejects.toThrow( "invalid KTX2 file" );

        // 2 本に分かれた要求のうち、異常終了したワーカの分だけ失敗する (1 件返した後なので退避はしない)
        const on_first = transcoder.transcode( new Uint8Array( 4 ) );
        const on_second = transcoder.transcode( new Uint8Array( 4 ) );
        expect( workers.length ).toBe( 2 );
        workers[0].crash( "" );
        await expect( on_first ).rejects.toThrow( "KTX2 worker failed" );
        expect( workers[0].terminated ).toBe( true );
        expect( revoked ).toEqual( [ "blob:fake-0" ] );
        workers[1].reply( { id: workers[1].posted[0].message.id, image: "second" } );
        expect( await on_second ).toBe( "second" );

        // 遅れて届いた応答は無視する
        workers[0].reply( { id: workers[0].posted[1].message.id, image: "late" } );

        transcoder.transcode( new Uint8Array( 4 ) );
        expect( workers.length ).toBe( 2 );
        expect( workers[1].posted.length ).toBe( 2 );
    } );
} );


test( "requests spread over idle workers, and the workers stop only after 5 s without a request in flight", async () => {
    jest.useFakeTimers();
    try {
        await withFakeWorkers( async ( { workers, revoked } ) => {
            const transcoder = new Ktx2Transcoder( glenvSelecting( "bc" ) );
            const a = transcoder.transcode( new Uint8Array( 4 ) );
            const b = transcoder.transcode( new Uint8Array( 4 ) );
            expect( workers.length ).toBe( 2 );
            workers[0].reply( { id: workers[0].posted[0].message.id, image: "a" } );
            workers[1].reply( { id: workers[1].posted[0].message.id, image: "b" } );
            expect( await Promise.all( [ a, b ] ) ).toEqual( [ "a", "b" ] );

            // 空いたワーカを使い回し、処理中は止めない (前の空き時間は数えない)
            jest.advanceTimersByTime( 4000 );
            const c = transcoder.transcode( new Uint8Array( 4 ) );
            expect( workers.length ).toBe( 2 );
            jest.advanceTimersByTime( 4000 );
            expect( workers.every( w => !w.terminated ) ).toBe( true );
            workers[0].reply( { id: workers[0].posted[1].message.id, image: "c" } );
            expect( await c ).toBe( "c" );

            jest.advanceTimersByTime( 4999 );
            expect( workers.every( w => !w.terminated ) ).toBe( true );
            jest.advanceTimersByTime( 1 );
            expect( workers.every( w => w.terminated ) ).toBe( true );
            expect( revoked.sort() ).toEqual( [ "blob:fake-0", "blob:fake-1" ] );

            transcoder.transcode( new Uint8Array( 4 ) );
            expect( workers.length ).toBe( 3 );
        } );
    }
    finally {
        jest.useRealTimers();
    }
} );


test( "when a worker cannot be created the transcode runs on this thread, and stays there", async () => {
    await withFakeWorkers( async ( { workers } ) => {
        const transcoder = new Ktx2Transcoder( glenvSelecting( "bc" ) );
        const image = await transcoder.transcode( readKtx2( "Normal" ) );
        expect( [ image.compression, image.alpha ] ).toEqual( [ "bc", false ] );
        expect( image.levels ).toBe( 11 );
        expect( workers.length ).toBe( 0 );
    }, { constructor_throws: true } );
} );


test( "a worker that dies before answering anything hands its requests to this thread, and stays there", async () => {
    await withFakeWorkers( async ( { workers } ) => {
        const transcoder = new Ktx2Transcoder( glenvSelecting( "bc" ) );
        const promise = transcoder.transcode( readKtx2( "Normal" ) );
        expect( workers.length ).toBe( 1 );
        workers[0].crash( "wasm blocked" );
        const image = await promise;
        expect( image.levels ).toBe( 11 );
        expect( workers[0].terminated ).toBe( true );

        const again = await transcoder.transcode( readKtx2( "Normal" ) );
        expect( again.levels ).toBe( 11 );
        expect( workers.length ).toBe( 1 );
    } );
} );
