import { TextureFormat } from "../dist/es/gpu/index";

const F = TextureFormat.Format;


test( "every format has a WebGPU name and a WebGL2 triple, except the WebGPU only BGRA8", () => {
    // 圧縮テクスチャには内部フォーマットだけが必要になる。
    for ( const format of Object.values( F ) ) {
        expect( typeof TextureFormat.toWebGPU( format ) ).toBe( "string" );
        if ( format === F.BGRA8 ) continue;
        expect( typeof TextureFormat.toWebGL2Internal( format ) ).toBe( "number" );
        if ( TextureFormat.compressionOf( format ) !== null ) continue;
        const triple = TextureFormat.toWebGL2( format );
        expect( triple ).toHaveLength( 3 );
        for ( const value of triple ) expect( typeof value ).toBe( "number" );
    }
} );


test( "the WebGPU format names match", () => {
    expect( TextureFormat.toWebGPU( F.RGBA8 ) ).toBe( "rgba8unorm" );
    expect( TextureFormat.toWebGPU( F.BGRA8 ) ).toBe( "bgra8unorm" );
    expect( TextureFormat.toWebGPU( F.R8 ) ).toBe( "r8unorm" );
    expect( TextureFormat.toWebGPU( F.RG8 ) ).toBe( "rg8unorm" );
    expect( TextureFormat.toWebGPU( F.RGBA16F ) ).toBe( "rgba16float" );
    expect( TextureFormat.toWebGPU( F.R32F ) ).toBe( "r32float" );
    expect( TextureFormat.toWebGPU( F.DEPTH24 ) ).toBe( "depth24plus" );
    expect( TextureFormat.toWebGPU( F.DEPTH24_STENCIL8 ) ).toBe( "depth24plus-stencil8" );
    expect( TextureFormat.toWebGPU( F.DEPTH32F_STENCIL8 ) ).toBe( "depth32float-stencil8" );
} );


test( "isCopyable tells which depth formats can be copied", () => {
    // WebGPU の仕様で depth24plus はコピー元にできない。
    // ベイクで深度をコピーする場合は depth32float-stencil8 を使う。
    expect( TextureFormat.isCopyable( F.DEPTH24 ) ).toBe( false );
    expect( TextureFormat.isCopyable( F.DEPTH24_STENCIL8 ) ).toBe( false );
    expect( TextureFormat.isCopyable( F.DEPTH32F_STENCIL8 ) ).toBe( true );

    expect( TextureFormat.isCopyable( F.RGBA8 ) ).toBe( true );
} );


test( "byteSize gives the bytes per texel", () => {
    expect( TextureFormat.byteSize( F.R8 ) ).toBe( 1 );
    expect( TextureFormat.byteSize( F.RG8 ) ).toBe( 2 );
    expect( TextureFormat.byteSize( F.RGBA8 ) ).toBe( 4 );
    expect( TextureFormat.byteSize( F.RGBA16F ) ).toBe( 8 );
} );


test( "an unsupported format throws", () => {
    expect( () => TextureFormat.toWebGPU( "@@_TF_BOGUS" ) )
        .toThrow( new RegExp( "unsupported texture format" ) );
} );


test( "the existing formats that WebGPU lacks have a replacement", () => {
    // gl.ALPHA (SIMPLETEXT) と gl.LUMINANCE (SDF アトラス) は R8 へ。
    // gl.RGBA4 (RID バッファ) は RGBA8 へ。
    expect( TextureFormat.byteSize( F.R8 ) ).toBe( 1 );
    expect( TextureFormat.toWebGPU( F.R8 ) ).toBe( "r8unorm" );
    expect( TextureFormat.toWebGPU( F.RGBA8 ) ).toBe( "rgba8unorm" );
} );


test( "R16UI maps as an integer format", () => {
    // 汀線マップのインデックス。usampler2D / texture_2d<u32> でサンプリングする
    expect( TextureFormat.toWebGPU( F.R16UI ) ).toBe( "r16uint" );
    expect( TextureFormat.byteSize( F.R16UI ) ).toBe( 2 );
} );


test( "R32UI maps to the 32-bit unsigned integer WebGPU format", () => {
    expect( TextureFormat.toWebGPU( F.R32UI ) ).toBe( "r32uint" );
    expect( TextureFormat.byteSize( F.R32UI ) ).toBe( 4 );
} );


test( "DEPTH32F maps to the 32-bit float WebGPU depth format and can be copied", () => {
    expect( TextureFormat.toWebGPU( F.DEPTH32F ) ).toBe( "depth32float" );
    expect( TextureFormat.byteSize( F.DEPTH32F ) ).toBe( 4 );
    expect( TextureFormat.hasStencil( F.DEPTH32F ) ).toBe( false );
    expect( TextureFormat.isCopyable( F.DEPTH32F ) ).toBe( true );
} );


// WebGPU 仕様のテクスチャフォーマット表では、rgba32float の 1 テクセルは 16 バイト。
test( "RGBA32F maps to the 32-bit float RGBA WebGPU format", () => {
    expect( TextureFormat.toWebGPU( F.RGBA32F ) ).toBe( "rgba32float" );
    expect( TextureFormat.byteSize( F.RGBA32F ) ).toBe( 16 );
    expect( TextureFormat.hasStencil( F.RGBA32F ) ).toBe( false );
} );


// 期待値の出所:
// - WebGPU の名前とブロック (4x4・バイト数): WebGPU 仕様の "Packed formats" の表の "Texel block copy footprint"
// - GL の値: WEBGL_compressed_texture_s3tc (0x83F0, 0x83F3)、_s3tc_srgb (0x8C4C, 0x8C4F)、_etc (0x9274, 0x9275, 0x9278, 0x9279)
// WebGPU に BC1 のアルファ無しは無いので、BC1_RGB は bc1-rgba-unorm へ対応付ける
const COMPRESSED_FORMATS = [
    // format,              webgpu,                  gl,     block bytes, compression, alpha, srgb, sRGB counterpart
    [ F.BC1_RGB,            "bc1-rgba-unorm",        0x83F0,  8, "bc",   false, false, F.BC1_RGB_SRGB ],
    [ F.BC1_RGB_SRGB,       "bc1-rgba-unorm-srgb",   0x8C4C,  8, "bc",   false, true,  F.BC1_RGB_SRGB ],
    [ F.BC3,                "bc3-rgba-unorm",        0x83F3, 16, "bc",   true,  false, F.BC3_SRGB ],
    [ F.BC3_SRGB,           "bc3-rgba-unorm-srgb",   0x8C4F, 16, "bc",   true,  true,  F.BC3_SRGB ],
    [ F.ETC2_RGB8,          "etc2-rgb8unorm",        0x9274,  8, "etc2", false, false, F.ETC2_RGB8_SRGB ],
    [ F.ETC2_RGB8_SRGB,     "etc2-rgb8unorm-srgb",   0x9275,  8, "etc2", false, true,  F.ETC2_RGB8_SRGB ],
    [ F.ETC2_RGBA8,         "etc2-rgba8unorm",       0x9278, 16, "etc2", true,  false, F.ETC2_RGBA8_SRGB ],
    [ F.ETC2_RGBA8_SRGB,    "etc2-rgba8unorm-srgb",  0x9279, 16, "etc2", true,  true,  F.ETC2_RGBA8_SRGB ],
];


test( "the table has exactly the eight compressed formats", () => {
    const compressed = Object.values( F ).filter( format => TextureFormat.compressionOf( format ) !== null );
    expect( compressed.sort() ).toEqual( COMPRESSED_FORMATS.map( row => row[0] ).sort() );
} );


test.each( COMPRESSED_FORMATS )(
    "%s maps to WebGPU %s, GL value %i and %i-byte 4x4 blocks", ( format, webgpu, gl_value, block_bytes, compression, alpha, srgb, srgb_format ) => {
    expect( TextureFormat.toWebGPU( format ) ).toBe( webgpu );
    expect( TextureFormat.toWebGL2Internal( format ) ).toBe( gl_value );
    expect( TextureFormat.levelByteSize( format, 4, 4 ) ).toBe( block_bytes );
    expect( TextureFormat.rowByteSize( format, 4 ) ).toBe( block_bytes );
    expect( TextureFormat.rowCount( format, 4 ) ).toBe( 1 );
    expect( TextureFormat.compressionOf( format ) ).toBe( compression );
    expect( TextureFormat.isSrgb( format ) ).toBe( srgb );
    expect( TextureFormat.compressed( compression, alpha, true ) ).toBe( srgb_format );
    expect( TextureFormat.isRenderable( format ) ).toBe( false );
    expect( TextureFormat.isCopyable( format ) ).toBe( false );
} );


test( "uncompressed formats are renderable and have no compression", () => {
    for ( const format of Object.values( F ) ) {
        if ( COMPRESSED_FORMATS.some( row => row[0] === format ) ) continue;
        expect( TextureFormat.isRenderable( format ) ).toBe( true );
        expect( TextureFormat.compressionOf( format ) ).toBe( null );
    }
    expect( TextureFormat.isSrgb( F.RGBA8_SRGB ) ).toBe( true );
    expect( TextureFormat.isSrgb( F.RGBA8 ) ).toBe( false );
} );


test( "compressed picks the format from compression, alpha and sRGB", () => {
    expect( TextureFormat.compressed( "bc",   false, false ) ).toBe( F.BC1_RGB );
    expect( TextureFormat.compressed( "bc",   false, true  ) ).toBe( F.BC1_RGB_SRGB );
    expect( TextureFormat.compressed( "bc",   true,  false ) ).toBe( F.BC3 );
    expect( TextureFormat.compressed( "bc",   true,  true  ) ).toBe( F.BC3_SRGB );
    expect( TextureFormat.compressed( "etc2", false, false ) ).toBe( F.ETC2_RGB8 );
    expect( TextureFormat.compressed( "etc2", false, true  ) ).toBe( F.ETC2_RGB8_SRGB );
    expect( TextureFormat.compressed( "etc2", true,  false ) ).toBe( F.ETC2_RGBA8 );
    expect( TextureFormat.compressed( "etc2", true,  true  ) ).toBe( F.ETC2_RGBA8_SRGB );
    expect( () => TextureFormat.compressed( "astc", false, false ) ).toThrow( /no compressed format/ );
} );


test( "a BC1 8x8 texture with 4 levels takes 32, 8, 8 and 8 bytes per level", () => {
    // 4x4・2x2・1x1 も 1 ブロック (8 バイト) を占める
    const sizes = [ [ 8, 8 ], [ 4, 4 ], [ 2, 2 ], [ 1, 1 ] ];
    expect( sizes.map( ( [ w, h ] ) => TextureFormat.levelByteSize( F.BC1_RGB, w, h ) ) ).toEqual( [ 32, 8, 8, 8 ] );
    expect( sizes.map( ( [ w ] ) => TextureFormat.rowByteSize( F.BC1_RGB, w ) ) ).toEqual( [ 16, 8, 8, 8 ] );
    expect( sizes.map( ( [ , h ] ) => TextureFormat.rowCount( F.BC1_RGB, h ) ) ).toEqual( [ 2, 1, 1, 1 ] );
} );


test( "a BC3 10x6 level is 3x2 blocks of 16 bytes", () => {
    expect( TextureFormat.rowByteSize( F.BC3, 10 ) ).toBe( 3 * 16 );
    expect( TextureFormat.rowCount( F.BC3, 6 ) ).toBe( 2 );
    expect( TextureFormat.levelByteSize( F.BC3, 10, 6 ) ).toBe( 96 );
    expect( TextureFormat.roundUpToBlock( F.BC3, 10, 6 ) ).toEqual( [ 12, 8 ] );
} );


test( "the same size functions count texels for an uncompressed format", () => {
    expect( TextureFormat.levelByteSize( F.RGBA8, 5, 3 ) ).toBe( 60 );
    expect( TextureFormat.rowByteSize( F.RGBA8, 5 ) ).toBe( 20 );
    expect( TextureFormat.rowCount( F.RGBA8, 3 ) ).toBe( 3 );
    expect( TextureFormat.roundUpToBlock( F.RGBA8, 5, 3 ) ).toEqual( [ 5, 3 ] );
} );


test( "byteSize and toWebGL2 reject a compressed format", () => {
    expect( () => TextureFormat.byteSize( F.BC1_RGB ) ).toThrow( /compressed/ );
    expect( () => TextureFormat.toWebGL2( F.ETC2_RGBA8 ) ).toThrow( /compressed/ );
} );
