import GltfImage from "../dist/es/gltf/Image";
import Context from "../dist/es/gltf/Context";


// --- ヘルパー ---------------------------------------------------------

const PNG_BYTES  = new Uint8Array( [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A] );
const JPEG_BYTES = new Uint8Array( [0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46] );
const RAW_BYTES  = new Uint8Array( [0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07] );


/**
 * gltf.Image 構築用の最小 Context モック。
 * decodeImage の呼び出しを decode_calls に記録し、onStartLoadImage /
 * onFinishLoadImage の呼ばれ方を load_events に記録する。
 */
function createContextMock( bytes, jimage, options = {} )
{
    const binary = new Uint8Array( [0xAA, 0xBB, ...bytes, 0xCC] ).buffer;

    const gjson = {
        images: [jimage],
        bufferViews: [ { buffer: 0, byteOffset: 2, byteLength: bytes.length } ],
    };

    const ctx = {
        gjson,
        decode_buffer_view_image: options.decode_buffer_view_image ?? true,
        decode_calls: [],
        load_events: [],
        load_count: 0,
        findBuffer() {
            return {
                binary: options.binary_missing ? null : binary,
                binaryPromise: options.binary_promise ?? Promise.resolve(),
            };
        },
        onStartLoadImage() {
            this.load_count += 1;
            this.load_events.push( "start" );
        },
        onFinishLoadImage( error ) {
            this.load_count -= 1;
            this.load_events.push( error ? "error" : "finish" );
            this.load_error = error;
        },
        async decodeImage( image_bytes, mime_type ) {
            this.decode_calls.push( { bytes: Array.from( image_bytes ), mime_type } );
            return { stub_image: mime_type };
        },
    };

    return ctx;
}


/** 保留中の then / catch の連鎖を消化する */
function flush()
{
    return new Promise( resolve => setTimeout( resolve, 0 ) );
}


/** Image を構築し、非同期のデコードが決着するまで待つ */
async function loadImage( bytes, jimage, options = {} )
{
    const ctx = createContextMock( bytes, jimage, options );
    const image = new GltfImage( ctx, 0 );

    await flush();

    return { ctx, image };
}


// --- bufferView 画像のデコード ----------------------------------------

test( "bufferView image is decoded within the load counter", async () => {
    const { ctx, image } = await loadImage( PNG_BYTES, { bufferView: 0, mimeType: "image/png" } );

    expect( ctx.load_events ).toEqual( ["start", "finish"] );
    expect( ctx.load_count ).toBe( 0 );
    expect( image.image ).toEqual( { stub_image: "image/png" } );
});


test( "bufferView image is sliced by byteOffset and byteLength", async () => {
    const { ctx } = await loadImage( PNG_BYTES, { bufferView: 0, mimeType: "image/png" } );

    expect( ctx.decode_calls ).toHaveLength( 1 );
    expect( ctx.decode_calls[0].bytes ).toEqual( Array.from( PNG_BYTES ) );
});


test( "bufferView image waits for an external buffer", async () => {
    let resolve_binary;
    const binary_promise = new Promise( resolve => { resolve_binary = resolve; } );

    const ctx = createContextMock( PNG_BYTES, { bufferView: 0, mimeType: "image/png" },
                                   { binary_promise } );
    const image = new GltfImage( ctx, 0 );

    await flush();
    expect( ctx.load_events ).toEqual( ["start"] );
    expect( image.image ).toBeNull();

    resolve_binary();
    await flush();

    expect( ctx.load_events ).toEqual( ["start", "finish"] );
    expect( image.image ).toEqual( { stub_image: "image/png" } );
});


test( "bufferView image is left undecoded when the option is off", async () => {
    const { ctx, image } = await loadImage( PNG_BYTES, { bufferView: 0, mimeType: "image/png" },
                                            { decode_buffer_view_image: false } );

    expect( ctx.load_events ).toEqual( [] );
    expect( ctx.decode_calls ).toEqual( [] );
    expect( image.image ).toBeNull();
    expect( image.bufferView.byteLength ).toBe( PNG_BYTES.length );
});


// --- mimeType の推定 --------------------------------------------------

test( "missing mimeType is detected from the PNG signature", async () => {
    const { ctx, image } = await loadImage( PNG_BYTES, { bufferView: 0 } );

    expect( ctx.decode_calls[0].mime_type ).toBe( "image/png" );
    expect( image.image ).toEqual( { stub_image: "image/png" } );
});


test( "missing mimeType is detected from the JPEG signature", async () => {
    const { ctx, image } = await loadImage( JPEG_BYTES, { bufferView: 0 } );

    expect( ctx.decode_calls[0].mime_type ).toBe( "image/jpeg" );
    expect( image.image ).toEqual( { stub_image: "image/jpeg" } );
});


test( "declared mimeType wins over the signature", async () => {
    const { ctx } = await loadImage( PNG_BYTES, { bufferView: 0, mimeType: "image/webp" } );

    expect( ctx.decode_calls[0].mime_type ).toBe( "image/webp" );
});


// --- 失敗の伝播 -------------------------------------------------------

test( "undetectable mimeType fails instead of leaving a null image", async () => {
    const { ctx, image } = await loadImage( RAW_BYTES, { bufferView: 0 } );

    expect( ctx.load_events ).toEqual( ["start", "error"] );
    expect( ctx.load_error ).toBeInstanceOf( Error );
    expect( ctx.load_error.message ).toMatch( /mimeType/ );
    expect( ctx.decode_calls ).toEqual( [] );
    expect( image.image ).toBeNull();
});


test( "unavailable buffer binary fails instead of leaving a null image", async () => {
    const { ctx, image } = await loadImage( PNG_BYTES, { bufferView: 0, mimeType: "image/png" },
                                            { binary_missing: true } );

    expect( ctx.load_events ).toEqual( ["start", "error"] );
    expect( ctx.load_error ).toBeInstanceOf( Error );
    expect( ctx.load_error.message ).toMatch( /buffer/ );
    expect( image.image ).toBeNull();
});


test( "the signature table recognises WebP (RIFF....WEBP) and AVIF (....ftypavif) when mimeType is missing", async () => {
    const webp = new Uint8Array( [ 0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20 ] );
    const avif = new Uint8Array( [ 0, 0, 0, 0x20, 0x66, 0x74, 0x79, 0x70, 0x61, 0x76, 0x69, 0x66, 0, 0, 0, 0 ] );
    expect( ( await loadImage( webp, { bufferView: 0 } ) ).ctx.decode_calls[0].mime_type ).toBe( "image/webp" );
    expect( ( await loadImage( avif, { bufferView: 0 } ) ).ctx.decode_calls[0].mime_type ).toBe( "image/avif" );
    const avis = avif.slice(); avis[11] = 0x73;
    expect( ( await loadImage( avis, { bufferView: 0 } ) ).ctx.decode_calls[0].mime_type ).toBe( "image/avif" );
    const ktx2 = new Uint8Array( [ 0xAB, 0x4B, 0x54, 0x58, 0x20, 0x32, 0x30, 0xBB, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 0 ] );
    expect( ( await loadImage( ktx2, { bufferView: 0 } ) ).ctx.decode_calls[0].mime_type ).toBe( "image/ktx2" );
} );


test( "other RIFF and ISOBMFF files (WAVE, HEIC) are not mistaken for WebP or AVIF", async () => {
    const wave = new Uint8Array( [ 0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x41, 0x56, 0x45, 0x66, 0x6D, 0x74, 0x20 ] );
    const heic = new Uint8Array( [ 0, 0, 0, 0x20, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63, 0, 0, 0, 0 ] );
    for ( const bytes of [ wave, heic ] ) {
        const { ctx } = await loadImage( bytes, { bufferView: 0 } );
        expect( ctx.decode_calls ).toHaveLength( 0 );
        expect( ctx.load_error.message ).toMatch( /unrecognizable/ );
    }
} );


// --- Context.decodeImage ----------------------------------------------

test( "Context.decodeImage passes the bytes and mimeType to createImageBitmap", async () => {
    const blobs = [];
    global.createImageBitmap = jest.fn( async blob => {
        blobs.push( blob );
        return { decoded: true };
    } );

    const ctx = new Context( { asset: { version: "2.0" } }, {} );
    const result = await ctx.decodeImage( PNG_BYTES, "image/png" );

    expect( result ).toEqual( { decoded: true } );
    expect( blobs ).toHaveLength( 1 );
    expect( blobs[0].type ).toBe( "image/png" );
    expect( blobs[0].size ).toBe( PNG_BYTES.length );

    delete global.createImageBitmap;
});


test( "Context.decodeImage turns off premultiplied alpha and the browser's colour space conversion", async () => {
    let options = null;
    global.createImageBitmap = jest.fn( async ( _blob, opts ) => { options = opts; return { decoded: true }; } );

    const ctx = new Context( { asset: { version: "2.0" } }, {} );
    await ctx.decodeImage( PNG_BYTES, "image/png" );
    expect( options ).toEqual( { premultiplyAlpha: "none", colorSpaceConversion: "none" } );

    delete global.createImageBitmap;
} );


test( "Context.loadImage decodes a URI image delivered as bytes itself and passes a decoded image through", async () => {
    const decoded = { bitmap: true };
    const bytes = PNG_BYTES.buffer.slice( PNG_BYTES.byteOffset, PNG_BYTES.byteOffset + PNG_BYTES.byteLength );
    const requests = [];
    const base_resource = {
        async loadSubResource( path, options ) {
            requests.push( { path, type: options.type } );
            return path === "bytes.png" ? bytes : decoded;
        },
    };
    const ctx = new Context( { asset: { version: "2.0" } }, { base_resource, image_type: "binary" } );
    const decode_calls = [];
    ctx.decodeImage = async ( image_bytes, mime_type ) => { decode_calls.push( { length: image_bytes.length, mime_type } ); return { from_bytes: true }; };

    expect( await ctx.loadImage( "bytes.png" ) ).toEqual( { from_bytes: true } );
    expect( await ctx.loadImage( "bytes.png", "image/webp" ) ).toEqual( { from_bytes: true } );
    expect( await ctx.loadImage( "decoded.png" ) ).toBe( decoded );
    expect( requests.map( r => r.type ) ).toEqual( [ "binary", "binary", "binary" ] );
    // mimeType は glTF の値を優先し、無ければ拡張子から補う
    expect( decode_calls ).toEqual( [ { length: PNG_BYTES.length, mime_type: "image/png" }, { length: PNG_BYTES.length, mime_type: "image/webp" } ] );
} );


test( "decode_buffer_view_image defaults to off", () => {
    const ctx = new Context( { asset: { version: "2.0" } }, {} );
    expect( ctx.decode_buffer_view_image ).toBe( false );

    const opted = new Context( { asset: { version: "2.0" } }, { decode_buffer_view_image: true } );
    expect( opted.decode_buffer_view_image ).toBe( true );
});
