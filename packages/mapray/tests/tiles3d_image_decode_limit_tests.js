// createImageBitmap はフルデコード後でないと寸法が分からないので、画像ヘッダの宣言寸法だけを見て分岐する。
// 実デコード結果 (実際に縮小できているか) は jsdom に実装が無いため browser-test (huge-embedded-image fixture) で確認する。
import fs from "node:fs";
import path from "node:path";
import { postToMeshWorker, FakeBlob, FakeImageData, createImageBitmapStub } from "./helpers/tiles3d";
import TileMeshBuilder from "../dist/es/3dtiles/TileMeshBuilder";
import { createGLStub } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub } from "./mocks/glenv-stub.js";


/** PNG 署名 + IHDR だけの最小ヘッダ (画素データは積まない。createImageBitmap はスタブなので読まれない) */
function makePngHeader( width, height )
{
    const buf = new Uint8Array( 24 );
    const dview = new DataView( buf.buffer );
    [ 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A ].forEach( ( b, i ) => { buf[i] = b; } );
    dview.setUint32( 8, 13, false );  // IHDR チャンク長 (参考値。peekImageSize は見ない)
    [ 0x49, 0x48, 0x44, 0x52 ].forEach( ( b, i ) => { buf[12 + i] = b; } );  // "IHDR"
    dview.setUint32( 16, width, false );
    dview.setUint32( 20, height, false );
    return buf;
}


/** POSITION (VEC3) + TEXCOORD_0 (VEC2) + 画像埋め込みの baseColorTexture を持つ三角形 1 枚 */
function createGltfJsonWithImage( image_byte_length )
{
    const pos_bytes = 36;  // 3 * VEC3 * float
    const tex_bytes = 24;  // 3 * VEC2 * float

    return {
        asset: { version: "2.0" },
        scene: 0,
        scenes: [ { nodes: [ 0 ] } ],
        nodes: [ { mesh: 0 } ],
        meshes: [ { primitives: [ { attributes: { POSITION: 0, TEXCOORD_0: 1 }, material: 0, mode: 4 } ] } ],
        materials: [ { pbrMetallicRoughness: { baseColorTexture: { index: 0 } } } ],
        textures: [ { source: 0 } ],
        images: [ { bufferView: 2, mimeType: "image/png" } ],
        buffers: [ { byteLength: pos_bytes + tex_bytes + image_byte_length, uri: "data.bin" } ],
        bufferViews: [
            { buffer: 0, byteOffset: 0,                  byteLength: pos_bytes },
            { buffer: 0, byteOffset: pos_bytes,           byteLength: tex_bytes },
            { buffer: 0, byteOffset: pos_bytes + tex_bytes, byteLength: image_byte_length },
        ],
        accessors: [
            { bufferView: 0, componentType: 5126, count: 3, type: "VEC3" },
            { bufferView: 1, componentType: 5126, count: 3, type: "VEC2" },
        ],
    };
}


const RTC = [ -3959512.825675234, 3352520.7834948446, 3697479.6970841144 ];

function trianglePositions( base )
{
    return new Float32Array( [
        base[0], base[1], base[2],
        base[0] + 1, base[1], base[2],
        base[0], base[1], base[2] + 1,
    ] );
}


function loadInWorker( msg_data, self_fields = {} )
{
    const transform = [ 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, RTC[0], RTC[1], RTC[2], 1 ];
    return postToMeshWorker( {
        box_center: [ 0, 0, 0 ],
        box_size: [ 1, 1, 1 ],
        transform,
        mesh_type: "gltf",
        max_texture_size: 0,
        ...msg_data,
    }, self_fields );
}


/** POSITION/TEXCOORD_0 バッファと PNG ヘッダを連結した 1 本のバイナリを作る */
function buildBuffer( png_header )
{
    const positions = trianglePositions( RTC );
    const texcoords = new Float32Array( [ 0, 0, 1, 0, 0, 1 ] );

    const buf = new Uint8Array( 36 + 24 + png_header.length );
    buf.set( new Uint8Array( positions.buffer ), 0 );
    buf.set( new Uint8Array( texcoords.buffer ), 36 );
    buf.set( png_header, 60 );
    return buf.buffer;
}


let original_create_image_bitmap, original_image_data, original_blob, original_warn;

beforeEach( () => {
    original_create_image_bitmap = global.createImageBitmap;
    original_image_data = global.ImageData;
    original_blob = global.Blob;
    original_warn = console.warn;
    global.ImageData = FakeImageData;
    global.Blob = FakeBlob;
    console.warn = jest.fn();
} );

afterEach( () => {
    global.createImageBitmap = original_create_image_bitmap;
    global.ImageData = original_image_data;
    global.Blob = original_blob;
    console.warn = original_warn;
} );


test( "an image within the limit decodes once, without a resize", async () => {
    const png_header = makePngHeader( 100, 100 );
    global.createImageBitmap = createImageBitmapStub( { width: 100, height: 100 } );

    const json = JSON.stringify( createGltfJsonWithImage( png_header.length ) );
    const message = await loadInWorker( {
        buffer: new TextEncoder().encode( json ).buffer,
        external_resources: { "data.bin": buildBuffer( png_header ) },
    } );

    expect( message.error ).toBeUndefined();
    expect( global.createImageBitmap.calls ).toHaveLength( 1 );
    const call = global.createImageBitmap.calls[0];
    expect( call.options.resizeWidth ).toBeUndefined();
    expect( message.texture_info[0] ).toEqual( { source_width: 100, source_height: 100, width: 100, height: 100 } );
} );


test( "an image declaring a size above max_texture_size but within the hard limit is decoded pre-shrunk", async () => {
    const png_header = makePngHeader( 8000, 4000 );
    global.createImageBitmap = createImageBitmapStub( { width: 8000, height: 4000 } );

    const json = JSON.stringify( createGltfJsonWithImage( png_header.length ) );
    const message = await loadInWorker( {
        buffer: new TextEncoder().encode( json ).buffer,
        external_resources: { "data.bin": buildBuffer( png_header ) },
        max_texture_size: 2048,
    } );

    expect( message.error ).toBeUndefined();
    // フル解像度 (8000x4000) の createImageBitmap 呼び出しは一度も無い
    expect( global.createImageBitmap.calls ).toHaveLength( 1 );
    const call = global.createImageBitmap.calls[0];
    expect( call.options.resizeWidth ).toBe( 2048 );
    expect( call.options.resizeHeight ).toBe( 1024 );
    expect( message.texture_info[0] ).toEqual( { source_width: 8000, source_height: 4000, width: 2048, height: 1024 } );
} );


// 8192 px の画像 (PLATEAU に実在) を、アプリ側の上限なし (0) のまま MAX_TEXTURE_SIZE 4096 の GPU 向けに読む
test( "an image above the GPU MAX_TEXTURE_SIZE is downscaled even when the scene sets no limit", async () => {
    const builder = new TileMeshBuilder( createGLEnvStub( createGLStub( { max_texture_size: 4096 } ) ) );
    const png_header = makePngHeader( 8192, 4096 );
    global.createImageBitmap = createImageBitmapStub( { width: 8192, height: 4096 } );

    const json = JSON.stringify( createGltfJsonWithImage( png_header.length ) );
    const message = await loadInWorker( {
        buffer: new TextEncoder().encode( json ).buffer,
        external_resources: { "data.bin": buildBuffer( png_header ) },
        max_texture_size: builder.effectiveMaxTextureSize( 0 ),
    } );

    expect( message.error ).toBeUndefined();
    expect( message.texture_info[0] ).toEqual( { source_width: 8192, source_height: 4096, width: 4096, height: 2048 } );
} );


test( "an image declaring a dangerous size is dropped without ever being decoded", async () => {
    const png_header = makePngHeader( 50000, 50000 );
    // native_size はフルデコードが起きた場合に返る値。危険な寸法では呼ばれないはずなので
    // 到達したら即座に分かるよう、上限を超えた値を返しておく。
    global.createImageBitmap = createImageBitmapStub( { width: 50000, height: 50000 } );

    const json = JSON.stringify( createGltfJsonWithImage( png_header.length ) );
    const message = await loadInWorker( {
        buffer: new TextEncoder().encode( json ).buffer,
        external_resources: { "data.bin": buildBuffer( png_header ) },
    } );

    expect( message.error ).toBeUndefined();
    expect( global.createImageBitmap.calls ).toHaveLength( 1 );
    // 唯一の呼び出しは 1x1 のプレースホルダ (ImageData) だけで、元の Blob を渡していない
    const call = global.createImageBitmap.calls[0];
    expect( call.source ).toBeInstanceOf( FakeImageData );
    expect( call.source.width ).toBe( 1 );
    expect( call.source.height ).toBe( 1 );
    expect( console.warn ).toHaveBeenCalledTimes( 1 );
    expect( message.texture_info[0] ).toEqual( { source_width: 50000, source_height: 50000, width: 1, height: 1 } );
} );


/** バイト列を連結する。数値は 1 バイトとして扱う */
function concatBytes( ...parts )
{
    const arrays = parts.map( p => ( typeof p === "number" ) ? new Uint8Array( [ p ] ) : p );
    const out = new Uint8Array( arrays.reduce( ( n, a ) => n + a.length, 0 ) );
    let offset = 0;
    for ( const a of arrays ) {
        out.set( a, offset );
        offset += a.length;
    }
    return out;
}

/** buffer 全体を Float32Array で読むので、画像のバイト列を 4 の倍数に詰める */
function padToFour( bytes )
{
    return concatBytes( bytes, new Uint8Array( ( 4 - bytes.length % 4 ) % 4 ) );
}

function u16le( v ) { return new Uint8Array( [ v & 0xFF, v >>> 8 ] ); }
function u16be( v ) { return new Uint8Array( [ v >>> 8, v & 0xFF ] ); }
function u32be( v ) { const b = new Uint8Array( 4 ); new DataView( b.buffer ).setUint32( 0, v, false ); return b; }
function i32le( v ) { const b = new Uint8Array( 4 ); new DataView( b.buffer ).setInt32( 0, v, true ); return b; }
function ascii( text ) { return new TextEncoder().encode( text ); }


/** GIF89a。論理画面の寸法と、最初のフレームの位置・寸法を指定する (前に graphic control extension を 1 つ置く) */
function makeGifHeader( screen, frame = { left: 0, top: 0, ...screen } )
{
    return concatBytes(
        ascii( "GIF89a" ), u16le( screen.width ), u16le( screen.height ), 0x00, 0x00, 0x00,
        0x21, 0xF9, 0x04, 0x00, 0x00, 0x00, 0x00, 0x00,
        0x2C, u16le( frame.left ), u16le( frame.top ), u16le( frame.width ), u16le( frame.height ), 0x00,
    );
}


/** BITMAPINFOHEADER の BMP。top_down なら高さを負で書く */
function makeBmpHeader( width, height, top_down = false )
{
    return concatBytes( ascii( "BM" ), new Uint8Array( 12 ), i32le( 40 ), i32le( width ), i32le( top_down ? -height : height ) );
}


/**
 * SOF0 までの JPEG。`fill` 個の埋め草 0xFF を SOF の前に置き、`app_lengths` の長さの APP1 を SOF の前に並べる。
 * `stray` 個の 0x00 を SOI の直後に挟む (libjpeg は警告だけ出して読み飛ばす)
 */
function makeJpegHeader( width, height, { fill = 0, app_lengths = [], stray = 0 } = {} )
{
    const apps = app_lengths.map( length => concatBytes( 0xFF, 0xE1, u16be( length ), new Uint8Array( length - 2 ) ) );
    const fills = new Uint8Array( fill ).fill( 0xFF );
    return concatBytes( 0xFF, 0xD8, new Uint8Array( stray ), ...apps, fills, 0xFF, 0xC0, u16be( 17 ), 0x08, u16be( height ), u16be( width ), 0x03 );
}


/** 項目ごとに PNG を持つ ICO。ディレクトリの寸法は 0 (256 の意味) にし、中身の PNG だけが本当の寸法を持つ */
function makeIcoHeader( ...sizes )
{
    const pngs = sizes.map( s => makePngHeader( s.width, s.height ) );
    let data = 6 + 16 * sizes.length;
    const entries = pngs.map( png => {
        const entry = concatBytes( 0x00, 0x00, 0x00, 0x00, u16le( 1 ), u16le( 32 ), i32le( png.length ), i32le( data ) );
        data += png.length;
        return entry;
    } );
    return concatBytes( 0x00, 0x00, 0x01, 0x00, u16le( sizes.length ), ...entries, ...pngs );
}


/** ISOBMFF の箱 */
function box( type, ...payload )
{
    const body = concatBytes( ...payload );
    return concatBytes( u32be( 8 + body.length ), ascii( type ), body );
}

/** ftyp の箱。`size` を指定すると、互換ブランドの並びを詰めてその大きさにする */
function ftypBox( major_brand, size = 20 )
{
    return box( "ftyp", ascii( major_brand ), new Uint8Array( 4 ), ascii( "mif1" ), new Uint8Array( size - 20 ) );
}

/** ispe の並びを meta > iprp > ipco に持つ AVIF */
function makeAvifHeader( sizes, { ftyp_size } = {} )
{
    const ispes = sizes.map( s => box( "ispe", new Uint8Array( 4 ), u32be( s.width ), u32be( s.height ) ) );
    return concatBytes(
        ftypBox( "avif", ftyp_size ),
        box( "meta", new Uint8Array( 4 ), box( "hdlr", new Uint8Array( 24 ) ), box( "iprp", box( "ipco", ...ispes ) ) ),
    );
}

/** ispe を持たず、寸法を moov > trak > mdia > minf > stbl > stsd の av01 にだけ持つ AVIF のアニメーション */
function makeAvifSequenceHeader( width, height )
{
    // VisualSampleEntry: reserved(6) + data_reference_index(2) + pre_defined/reserved(16) + width(2) + height(2) + 以降は省略
    const av01 = box( "av01", new Uint8Array( 6 ), u16be( 1 ), new Uint8Array( 16 ), u16be( width ), u16be( height ), new Uint8Array( 50 ) );
    const stsd = box( "stsd", new Uint8Array( 4 ), u32be( 1 ), av01 );
    return concatBytes(
        ftypBox( "avis" ),
        box( "moov", box( "trak", box( "mdia", box( "minf", box( "stbl", stsd ) ) ) ) ),
    );
}


/**
 * 小さい ispe の後に mdat を置き、その後の moov に危険な av01 を持つ AVIF。
 * mdat は、`mdat_end` を渡せば画像の先頭からその位置で終わり、渡さなければ 64 KB (peek 範囲) をまたぐ
 */
function makeAvifWithMdatBeforeDangerousTrack( mdat_end )
{
    const ispe = box( "ispe", new Uint8Array( 4 ), u32be( 320 ), u32be( 240 ) );
    const meta = box( "meta", new Uint8Array( 4 ), box( "hdlr", new Uint8Array( 24 ) ), box( "iprp", box( "ipco", ispe ) ) );
    const av01 = box( "av01", new Uint8Array( 6 ), u16be( 1 ), new Uint8Array( 16 ), u16be( 40000 ), u16be( 30000 ), new Uint8Array( 50 ) );
    const stsd = box( "stsd", new Uint8Array( 4 ), u32be( 1 ), av01 );
    const moov = box( "moov", box( "trak", box( "mdia", box( "minf", box( "stbl", stsd ) ) ) ) );
    const head = concatBytes( ftypBox( "avis" ), meta );
    const mdat_payload = ( mdat_end === undefined ) ? 64 * 1024 : mdat_end - head.length - 8;
    return concatBytes( head, box( "mdat", new Uint8Array( mdat_payload ) ), moov );
}


// 寸法はどれも MAX_IMAGE_DECODE_SIDE (16384) を超える。縦横を取り違えたら分かるよう、幅と高さを変える
describe.each( [
    [ "a GIF",                                  makeGifHeader( { width: 40000, height: 30000 } ),                                         40000, 30000 ],
    [ "a GIF whose first frame exceeds the logical screen",
      makeGifHeader( { width: 120, height: 80 }, { left: 10, top: 20, width: 40000, height: 30000 } ),                                    40010, 30020 ],
    [ "a BMP",                                  makeBmpHeader( 40000, 30000 ),                                                            40000, 30000 ],
    [ "a top-down BMP",                         makeBmpHeader( 40000, 30000, true ),                                                      40000, 30000 ],
    [ "a JPEG with fill bytes before its SOF",  makeJpegHeader( 40000, 30000, { fill: 2 } ),                                              40000, 30000 ],
    [ "a JPEG with a stray byte between its segments", makeJpegHeader( 40000, 30000, { stray: 1 } ),                                      40000, 30000 ],
    // APP1 を 2 つ並べ、SOF を先頭 64 KB (IMAGE_HEADER_PEEK_BYTES) より後ろに置く
    [ "a JPEG whose SOF lies beyond the first 64 KB", makeJpegHeader( 40000, 30000, { app_lengths: [ 40000, 40000 ] } ),                  40000, 30000 ],
    [ "an ICO holding a PNG",                   makeIcoHeader( { width: 40000, height: 30000 } ),                                         40000, 30000 ],
    // 小さいほうはサムネイルの ispe。主画像の ispe を取りこぼさないこと
    [ "an AVIF",                                makeAvifHeader( [ { width: 320, height: 240 }, { width: 40000, height: 30000 } ] ),       40000, 30000 ],
    // 箱の大きさが 256 の ftyp は、先頭 4 バイトが ICO の署名 (00 00 01 00) と同じになる
    [ "an AVIF whose ftyp box is 256 bytes",    makeAvifHeader( [ { width: 40000, height: 30000 } ], { ftyp_size: 256 } ),                40000, 30000 ],
    [ "an AVIF sequence without ispe",          makeAvifSequenceHeader( 40000, 30000 ),                                                   40000, 30000 ],
    [ "an AVIF with a truncated mdat before a dangerous track", makeAvifWithMdatBeforeDangerousTrack(),                                  40000, 30000 ],
    // 先頭 64 KB が箱の境目で終わると、切れた箱が無い
    [ "an AVIF whose mdat ends right at 64 KB before a dangerous track", makeAvifWithMdatBeforeDangerousTrack( 64 * 1024 ),              40000, 30000 ],
    // 先頭 64 KB が次の箱のヘッダ (8 バイト) の途中で終わる
    [ "an AVIF whose next box header is cut at 64 KB before a dangerous track", makeAvifWithMdatBeforeDangerousTrack( 64 * 1024 - 3 ),  40000, 30000 ],
    // ファイルより大きい size を名乗る箱が末尾にあっても、見つけた危険な ispe で止める
    [ "an AVIF ending with a box larger than the file",
      concatBytes( makeAvifHeader( [ { width: 40000, height: 30000 } ] ), u32be( 0xFFFFFFFF ), ascii( "free" ) ),                         40000, 30000 ],
] )( "%s declaring a dangerous size", ( _label, image, width, height ) => {
    const header = padToFour( image );

    test( "is dropped without ever being decoded", async () => {
        global.createImageBitmap = createImageBitmapStub( { width, height } );

        // mimeType は image/png のまま。ワーカは mimeType ではなく中身で形式を見る
        const json = JSON.stringify( createGltfJsonWithImage( header.length ) );
        const message = await loadInWorker( {
            buffer: new TextEncoder().encode( json ).buffer,
            external_resources: { "data.bin": buildBuffer( header ) },
        } );

        expect( message.error ).toBeUndefined();
        // 唯一の呼び出しは 1x1 のプレースホルダ (ImageData) で、元の画像を渡していない
        expect( global.createImageBitmap.calls ).toHaveLength( 1 );
        expect( global.createImageBitmap.calls[0].source ).toBeInstanceOf( FakeImageData );
        expect( message.texture_info[0] ).toEqual( { source_width: width, source_height: height, width: 1, height: 1 } );
    } );
} );


// 危険な寸法だけを止め、上限内の画像は止めないこと (過剰な拒否の検出)
test.each( [
    [ "a GIF",   makeGifHeader( { width: 300, height: 200 } ) ],
    [ "a BMP",   makeBmpHeader( 300, 200 ) ],
    [ "a JPEG",  makeJpegHeader( 300, 200, { fill: 2 } ) ],
    [ "an ICO",  makeIcoHeader( { width: 300, height: 200 } ) ],
    [ "an AVIF", makeAvifHeader( [ { width: 300, height: 200 } ] ) ],
    [ "an AVIF sequence", makeAvifSequenceHeader( 300, 200 ) ],
] )( "%s within the limit is decoded once from its own bytes", async ( _label, image ) => {
    const header = padToFour( image );
    global.createImageBitmap = createImageBitmapStub( { width: 300, height: 200 } );

    const json = JSON.stringify( createGltfJsonWithImage( header.length ) );
    const message = await loadInWorker( {
        buffer: new TextEncoder().encode( json ).buffer,
        external_resources: { "data.bin": buildBuffer( header ) },
    } );

    expect( message.error ).toBeUndefined();
    expect( global.createImageBitmap.calls ).toHaveLength( 1 );
    expect( global.createImageBitmap.calls[0].source ).toBeInstanceOf( FakeBlob );
} );


// 項目ごとの縦横の最大を合わせた寸法 (256x256) は、どの項目の縦横比とも違う。それで縮小すると絵が歪むので、デコードした実寸で縮小する
test.each( [
    [ "an ICO", makeIcoHeader( { width: 256, height: 128 }, { width: 128, height: 256 } ) ],
    [ "an AVIF", makeAvifHeader( [ { width: 256, height: 128 }, { width: 128, height: 256 } ] ) ],
] )( "%s whose items differ in aspect ratio is shrunk from the decoded size", async ( _label, image ) => {
    const header = padToFour( image );
    // ブラウザが 256x128 の項目を選んだとする
    global.createImageBitmap = createImageBitmapStub( { width: 256, height: 128 } );

    const json = JSON.stringify( createGltfJsonWithImage( header.length ) );
    const message = await loadInWorker( {
        buffer: new TextEncoder().encode( json ).buffer,
        external_resources: { "data.bin": buildBuffer( header ) },
        max_texture_size: 128,
    } );

    expect( message.error ).toBeUndefined();
    expect( global.createImageBitmap.calls[0].options.resizeWidth ).toBeUndefined();
    expect( message.texture_info[0] ).toEqual( { source_width: 256, source_height: 128, width: 128, height: 64 } );
} );


// ispe は irot (回転) の前の寸法で、createImageBitmap は回転後の画像を返す。ispe で縮小すると絵が歪むので、デコードした実寸で縮小する
test( "a rotated AVIF is shrunk from the decoded size", async () => {
    const header = padToFour( makeAvifHeader( [ { width: 8192, height: 4096 } ] ) );
    global.createImageBitmap = createImageBitmapStub( { width: 4096, height: 8192 } );

    const json = JSON.stringify( createGltfJsonWithImage( header.length ) );
    const message = await loadInWorker( {
        buffer: new TextEncoder().encode( json ).buffer,
        external_resources: { "data.bin": buildBuffer( header ) },
        max_texture_size: 4096,
    } );

    expect( message.error ).toBeUndefined();
    expect( global.createImageBitmap.calls[0].options.resizeWidth ).toBeUndefined();
    expect( message.texture_info[0] ).toEqual( { source_width: 4096, source_height: 8192, width: 2048, height: 4096 } );
} );


// 署名だけで切れたヘッダは寸法が読めない。例外にせず、デコードしてから寸法を確かめる経路へ進むこと
test.each( [
    [ "a PNG",  makePngHeader( 300, 200 ).slice( 0, 12 ) ],
    [ "a JPEG", concatBytes( 0xFF, 0xD8, 0xFF, 0xC0 ) ],
    [ "a WebP", concatBytes( ascii( "RIFF" ), new Uint8Array( 4 ), ascii( "WEBP" ) ) ],
    [ "a GIF",  ascii( "GIF89a" ) ],
    [ "a BMP",  concatBytes( ascii( "BM" ), new Uint8Array( 14 ) ) ],
    [ "an ICO", concatBytes( 0x00, 0x00, 0x01, 0x00 ) ],
    [ "an AVIF", concatBytes( u32be( 20 ), ascii( "ftyp" ) ) ],
] )( "%s header cut short is decoded once from its own bytes", async ( _label, image ) => {
    const header = padToFour( image );
    global.createImageBitmap = createImageBitmapStub( { width: 300, height: 200 } );

    const json = JSON.stringify( createGltfJsonWithImage( header.length ) );
    const message = await loadInWorker( {
        buffer: new TextEncoder().encode( json ).buffer,
        external_resources: { "data.bin": buildBuffer( header ) },
    } );

    expect( message.error ).toBeUndefined();
    expect( global.createImageBitmap.calls ).toHaveLength( 1 );
    expect( global.createImageBitmap.calls[0].source ).toBeInstanceOf( FakeBlob );
} );


/** createGltfJsonWithImage の画像を、buffer の外 (uri) に置き換える */
function createGltfJsonWithImageUri( image_uri )
{
    const json = createGltfJsonWithImage( 0 );
    json.images = [ { uri: image_uri } ];
    json.buffers[0].byteLength = 60;
    json.bufferViews.pop();
    return json;
}


/** buildBuffer の画像を除いた、POSITION/TEXCOORD_0 だけのバイナリ */
function buildGeometryBuffer()
{
    return buildBuffer( new Uint8Array( 0 ) );
}


// 外部画像はワーカが glTF の読み込み中に縮小してから渡すので、texture_info には縮小前の寸法を別に運ぶ必要がある
test( "an external image above max_texture_size reports its size before the shrink", async () => {
    const png_header = makePngHeader( 8000, 4000 );
    global.createImageBitmap = createImageBitmapStub( { width: 8000, height: 4000 } );

    const message = await loadInWorker( {
        buffer: new TextEncoder().encode( JSON.stringify( createGltfJsonWithImageUri( "texture.png" ) ) ).buffer,
        external_resources: { "data.bin": buildGeometryBuffer(), "texture.png": png_header.buffer },
        max_texture_size: 2048,
    } );

    expect( message.error ).toBeUndefined();
    expect( message.texture_info[0] ).toEqual( { source_width: 8000, source_height: 4000, width: 2048, height: 1024 } );
} );


// data: URI の画像は base_resource を通らずに glTF 側でデコードされる。埋め込み画像と同じ寸法検査に通っていること
test( "a data: URI image declaring a dangerous size is dropped without ever being decoded", async () => {
    const png_header = makePngHeader( 50000, 50000 );
    global.createImageBitmap = createImageBitmapStub( { width: 50000, height: 50000 } );
    const data_uri = `data:image/png;base64,${Buffer.from( png_header ).toString( "base64" )}`;

    const message = await loadInWorker( {
        buffer: new TextEncoder().encode( JSON.stringify( createGltfJsonWithImageUri( data_uri ) ) ).buffer,
        external_resources: { "data.bin": buildGeometryBuffer() },
    } );

    expect( message.error ).toBeUndefined();
    // 唯一の呼び出しは 1x1 のプレースホルダ (ImageData) で、data: URI の中身を渡していない
    expect( global.createImageBitmap.calls ).toHaveLength( 1 );
    expect( global.createImageBitmap.calls[0].source ).toBeInstanceOf( FakeImageData );
    expect( message.texture_info[0] ).toEqual( { source_width: 50000, source_height: 50000, width: 1, height: 1 } );
} );


/**
 * 三角形 2 枚が別々の画像を貼る gltf。2 枚の画像は別の buffer の、同じ offset・同じ長さ・同じ MIME にある
 * (buffer 0 は形状のあと 60 バイト目、buffer 1 は 60 バイトの詰め物のあと)
 */
function createGltfJsonWithImagesInTwoBuffers( image_byte_length )
{
    const json = createGltfJsonWithImage( image_byte_length );
    json.meshes[0].primitives.push( { attributes: { POSITION: 0, TEXCOORD_0: 1 }, material: 1, mode: 4 } );
    json.materials.push( { pbrMetallicRoughness: { baseColorTexture: { index: 1 } } } );
    json.textures.push( { source: 1 } );
    json.images.push( { bufferView: 3, mimeType: "image/png" } );
    json.buffers.push( { byteLength: 60 + image_byte_length, uri: "other.bin" } );
    json.bufferViews.push( { buffer: 1, byteOffset: 60, byteLength: image_byte_length } );
    return json;
}


test( "images at the same offset and length in different buffers are decoded separately", async () => {
    const png_header = makePngHeader( 100, 100 );
    global.createImageBitmap = createImageBitmapStub( { width: 100, height: 100 } );
    const other = new Uint8Array( 60 + png_header.length );
    other.set( makePngHeader( 100, 100 ), 60 );

    const message = await loadInWorker( {
        buffer: new TextEncoder().encode( JSON.stringify( createGltfJsonWithImagesInTwoBuffers( png_header.length ) ) ).buffer,
        external_resources: { "data.bin": buildBuffer( png_header ), "other.bin": other.buffer },
    } );

    expect( message.error ).toBeUndefined();
    expect( global.createImageBitmap.calls ).toHaveLength( 2 );
    expect( message.texture_info ).toHaveLength( 2 );
} );


/** 圧縮に入ったかを、エンコーダが最初に作る OffscreenCanvas の寸法で見る (getContext が null なので圧縮はせず非圧縮で返る) */
function installOffscreenCanvasProbe()
{
    const sizes = [];
    global.OffscreenCanvas = class {
        constructor( width, height ) { sizes.push( `${width}x${height}` ); }
        getContext() { return null; }
    };
    return sizes;
}


// compress_format はメインが選んだ TextureCompression、wasm はそれを圧縮するエンコーダ
describe.each( [ [ "bc", "bc1" ], [ "etc2", "etc2" ] ] )( "%s compression of a decoded image", ( compress_format, wasm_name ) => {
    let original_offscreen_canvas;
    beforeEach( () => { original_offscreen_canvas = global.OffscreenCanvas; } );
    afterEach( () => { global.OffscreenCanvas = original_offscreen_canvas; } );

    async function loadCompressed( width, height, self_fields = {} )
    {
        const png_header = makePngHeader( width, height );
        global.createImageBitmap = createImageBitmapStub( { width, height } );
        const json = JSON.stringify( createGltfJsonWithImage( png_header.length ) );
        return loadInWorker( {
            buffer: new TextEncoder().encode( json ).buffer,
            external_resources: { "data.bin": buildBuffer( png_header ) },
            compress_format,
        }, self_fields );
    }

    test( "an image whose sides are multiples of 4 is encoded at its own size", async () => {
        const sizes = installOffscreenCanvasProbe();
        const message = await loadCompressed( 32, 32 );

        expect( message.error ).toBeUndefined();
        expect( sizes ).toEqual( [ "32x32" ] );
    } );

    // WebGL は S3TC の level 0 が 4 の倍数でないと compressedTexImage2D を拒否する。圧縮を諦めるとメモリが 8 倍になるので、広げて圧縮する
    test( "an image whose sides are not multiples of 4 is stretched up to the next multiples of 4 before encoding", async () => {
        const sizes = installOffscreenCanvasProbe();
        const message = await loadCompressed( 18, 671 );

        expect( message.error ).toBeUndefined();
        expect( sizes ).toEqual( [ "20x672" ] );
    } );

    // エンコーダが作るのは BC1 と ETC2 RGB8 (どちらもアルファ無し) だけ
    test( "the encoded image tells its compression and that it has no alpha", async () => {
        global.OffscreenCanvas = class {
            constructor( width, height ) { this.width = width; this.height = height; }
            getContext() {
                const { width, height } = this;
                return {
                    drawImage() {},
                    getImageData: () => ( { data: new Uint8ClampedArray( width * height * 4 ).fill( 255 ) } ),
                };
            }
        };
        // ホストがワーカへ渡す wasm (`src/worker/rollup.config.js` の wasm-from-host)
        const wasm = `__mapray_${wasm_name}_wasm_base64`;
        const message = await loadCompressed( 8, 8, {
            [wasm]: fs.readFileSync( path.resolve( __dirname, `../src/wasm/${wasm_name}.wasm` ) ).toString( "base64" ),
        } );

        expect( message.error ).toBeUndefined();
        const { compression, alpha, width, height, levels, data } = message.model_data[0].image;
        expect( [ compression, alpha ] ).toEqual( [ compress_format, false ] );
        // 8x8, 4x4, 2x2, 1x1 の 4 レベル。どちらも 4x4 ブロックあたり 8 バイト
        expect( [ width, height, levels, data.byteLength ] ).toEqual( [ 8, 8, 4, 4 * 8 + 3 * 8 ] );
    } );
} );
