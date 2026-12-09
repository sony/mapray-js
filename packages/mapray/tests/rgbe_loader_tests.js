import RGBELoader from "../dist/es/RGBELoader";
import Resource from "../dist/es/Resource";


// --- ヘルパー ---------------------------------------------------------

/** 固定の ArrayBuffer を返すだけの Resource (ネットワーク不要) */
class BufferResource extends Resource {
    constructor( buffer ) {
        super();
        this._buffer = buffer;
    }
    async load() { return this._buffer; }
}


/** Loader が要求する最小 Scene モック。log に来たログ (LogItem) を errors に貯める */
function createSceneMock()
{
    return {
        errors: [],
        addLoader() {},
        removeLoader() {},
        log( error ) { this.errors.push( error.toLogItem( "rendering" ) ); },
    };
}


/** Radiance (.hdr) ヘッダを生成 */
function encodeHeader( width, height, format = "32-bit_rle_rgbe" )
{
    return `#?RADIANCE\nFORMAT=${format}\n\n-Y ${height} +X ${width}\n`;
}


/** ヘッダ文字列とピクセルバイト列から ArrayBuffer を構築 */
function buildHdrFile( header, pixel_bytes )
{
    const header_bytes = Array.from( header, c => c.charCodeAt( 0 ) );
    return new Uint8Array( [...header_bytes, ...pixel_bytes] ).buffer;
}


/** RGBELoader で decode して HDRData を得る */
async function decode( buffer, scene = createSceneMock() )
{
    let result;
    const loader = new RGBELoader( scene, new BufferResource( buffer ), {
        onData: ( data ) => { result = data; },
    } );
    await loader.load();
    return result;
}


// --- 非 RLE (flat) 形式 ------------------------------------------------

test( "decodes a flat (non-RLE) RGBE image", async () => {
    const width = 4;
    const height = 2;

    // 1 ピクセル = RGBE 4 バイト。先頭バイトが 2 だと RLE と誤認されるため避ける。
    const pixels = [];
    for ( let i = 0; i < width * height; ++i ) {
        pixels.push( 100 + i, 50, 25, 128 + i );
    }

    const data = await decode( buildHdrFile( encodeHeader( width, height ), pixels ) );

    expect( data.width ).toBe( width );
    expect( data.height ).toBe( height );
    expect( data.byte_buffer ).toBeInstanceOf( Uint8Array );
    expect( data.byte_buffer.length ).toBe( width * height * 4 );
    // flat 形式は RGBE バイト列がそのままコピーされる
    expect( Array.from( data.byte_buffer ) ).toEqual( pixels );
} );


// --- RLE 形式 ----------------------------------------------------------

test( "decodes an RLE-compressed RGBE image", async () => {
    const width = 8;
    const height = 2;

    // 各 scanline: ヘッダ [2, 2, width>>8, width&0xFF] +
    // R/G/B/E の 4 成分ストリーム (run: [128+n, v] / literal: [n, b0..bn-1])
    const r_values = [7, 7, 7, 7, 7, 7, 7, 7];             // run 8
    const g_values = [10, 11, 12, 13, 14, 15, 16, 17];     // literal 8
    const b_values = [77, 77, 77, 77, 1, 2, 3, 4];         // run 4 + literal 4
    const e_values = [130, 130, 130, 130, 130, 130, 130, 130];  // run 8

    const scanline = [
        2, 2, ( width >> 8 ) & 0xFF, width & 0xFF,
        128 + 8, 7,                       // R: run
        8, 10, 11, 12, 13, 14, 15, 16, 17, // G: literal
        128 + 4, 77, 4, 1, 2, 3, 4,       // B: run + literal
        128 + 8, 130,                     // E: run
    ];

    const pixel_bytes = [...scanline, ...scanline];  // 2 ライン共通
    const data = await decode( buildHdrFile( encodeHeader( width, height ), pixel_bytes ) );

    expect( data.width ).toBe( width );
    expect( data.height ).toBe( height );

    // 成分ストリームがピクセル単位 RGBE に interleave される
    for ( let j = 0; j < height; ++j ) {
        for ( let i = 0; i < width; ++i ) {
            const p = ( j * width + i ) * 4;
            expect( data.byte_buffer[p + 0] ).toBe( r_values[i] );
            expect( data.byte_buffer[p + 1] ).toBe( g_values[i] );
            expect( data.byte_buffer[p + 2] ).toBe( b_values[i] );
            expect( data.byte_buffer[p + 3] ).toBe( e_values[i] );
        }
    }
} );


// --- エラー処理 ---------------------------------------------------------

test( "rejects an unknown FORMAT with empty HDRData and reports it as a parse failure", async () => {
    const scene = createSceneMock();
    const data = await decode( buildHdrFile( encodeHeader( 4, 2, "32-bit_rle_xyze" ), [] ), scene );

    expect( data.width ).toBe( 0 );
    expect( data.height ).toBe( 0 );
    expect( data.byte_buffer ).toBeUndefined();
    expect( scene.errors.map( info => [ info.code, info.feature, info.level ] ) ).toEqual( [ [ "parse_error", "HDR FORMAT", "warning" ] ] );
    expect( scene.errors[0].message ).toContain( "32-bit_rle_xyze" );
} );


test( "rejects an RLE scanline whose width does not match the header and reports it as a parse failure", async () => {
    const scene = createSceneMock();
    const width = 8;
    // scanline ヘッダの幅を 16 と偽る
    const scanline = [2, 2, 0, 16, 128 + 8, 7, 128 + 8, 8, 128 + 8, 9, 128 + 8, 130];
    const data = await decode( buildHdrFile( encodeHeader( width, 1 ), scanline ), scene );

    expect( data.width ).toBe( 0 );
    expect( data.byte_buffer ).toBeUndefined();
    expect( scene.errors.map( info => [ info.code, info.feature ] ) ).toEqual( [ [ "parse_error", "HDR scanline" ] ] );
} );


test( "rejects a file whose header has no resolution line and reports it as a parse failure", async () => {
    const scene = createSceneMock();
    const data = await decode( buildHdrFile( "#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n", [] ), scene );

    expect( data.width ).toBe( 0 );
    expect( data.byte_buffer ).toBeUndefined();
    expect( scene.errors.map( info => [ info.code, info.feature ] ) ).toEqual( [ [ "parse_error", "HDR header" ] ] );
} );


test( "rejects an empty file and reports it as a parse failure", async () => {
    const scene = createSceneMock();
    const data = await decode( new ArrayBuffer( 0 ), scene );

    expect( data.width ).toBe( 0 );
    expect( scene.errors.map( info => [ info.code, info.feature ] ) ).toEqual( [ [ "parse_error", "HDR header" ] ] );
} );


test( "rejects a resolution line in another scan order and reports it as a parse failure", async () => {
    const scene = createSceneMock();
    const data = await decode( buildHdrFile( "#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n+Y 1 +X 1\n", [1, 2, 3, 128] ), scene );

    expect( data.width ).toBe( 0 );
    expect( data.byte_buffer ).toBeUndefined();
    expect( scene.errors.map( info => [ info.code, info.feature ] ) ).toEqual( [ [ "parse_error", "HDR resolution" ] ] );
} );


test( "rejects truncated or out-of-bounds scanlines and reports them as parse failures", async () => {
    for ( const bytes of [
        // 切り詰められた flat scanline
        [100, 50, 25, 128],
        // 切り詰められた RLE scanline
        [2, 2, 0, 8, 128 + 8, 7],
        // 走査線幅を超える RLE run
        [2, 2, 0, 8, 128 + 12, 7, 128 + 8, 8, 128 + 8, 9, 128 + 8, 130],
        // 長さ 0 の RLE literal パケット
        [2, 2, 0, 8, 0, 7, 128 + 8, 8, 128 + 8, 9, 128 + 8, 130],
    ] ) {
        const scene = createSceneMock();
        const data = await decode( buildHdrFile( encodeHeader( 8, 1 ), bytes ), scene );
        expect( data.width ).toBe( 0 );
        expect( data.byte_buffer ).toBeUndefined();
        expect( scene.errors.map( info => [ info.code, info.feature ] ) ).toEqual( [ [ "parse_error", "HDR scanline" ] ] );
    }
} );
