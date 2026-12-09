// canvas (putImageData) 経由だと premultiplied 格納との往復で alpha<1 の texel の RGB が量子化損失し、
// 生値を書く部分更新 (StyleApplier._updateFeatureTexel) と同じ feature の色が食い違う。

import { createGLStub } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub, createCompressionDeviceStub } from "./mocks/glenv-stub.js";
import Texture from "../dist/es/Texture";
import SamplerState from "../dist/es/gpu/SamplerState";


test( "Texture uploads pixel data with the sized texImage2D form, without a canvas", () => {
    const stub = createGLStub();
    const glenv = createGLEnvStub( stub );
    const create_element = jest.spyOn( document, "createElement" );
    try {
        const data = new Uint8Array( [
            10, 20, 30, 26,
            40, 50, 60, 255,
        ] );
        const texture = new Texture( glenv, { data, width: 2, height: 1 }, {
            sampler: SamplerState.NEAREST_REPEAT,
            flip_y:  false,
        } );

        const uploads = stub.of( "texSubImage2D" );
        expect( uploads.length ).toBe( 1 );
        // (target, level, xoffset, yoffset, width, height, format, type, pixels)
        expect( uploads[0].args.length ).toBe( 9 );
        expect( uploads[0].args[4] ).toBe( 2 );
        expect( uploads[0].args[5] ).toBe( 1 );
        // 画素は変換されずそのまま渡る (premultiply 往復が無い)
        expect( uploads[0].args[8] ).toBe( data );

        expect( texture.byte_size ).toBe( 2 * 1 * 4 );
        expect( create_element ).not.toHaveBeenCalled();
    }
    finally {
        create_element.mockRestore();
    }
} );


test( "Texture uploads a single-color texel with Y flipping disabled", () => {
    const stub = createGLStub();
    const gl = stub.gl;

    new Texture( createGLEnvStub( stub ), null, { usage: Texture.Usage.COLOR } );

    const upload_index = stub.calls.findIndex( call => call.name === "texSubImage2D" );
    expect( upload_index ).toBeGreaterThanOrEqual( 0 );
    const flip_settings = stub.calls.slice( 0, upload_index + 1 ).filter(
        call => call.name === "pixelStorei" && call.args[0] === gl.UNPACK_FLIP_Y_WEBGL
    );
    expect( flip_settings.map( call => call.args[1] ) ).not.toContain( true );
} );


test( "the srgb option stores texels as SRGB8_ALPHA8 so the GPU decodes them, the default stays RGBA", () => {
    const stub = createGLStub();
    const glenv = createGLEnvStub( stub );
    const gl = stub.gl;
    const data = new Uint8Array( 4 );

    new Texture( glenv, { data, width: 1, height: 1 }, { flip_y: false, srgb: true } );
    new Texture( glenv, { data, width: 1, height: 1 }, { flip_y: false } );

    const storages = stub.of( "texStorage2D" );
    const uploads = stub.of( "texSubImage2D" );
    expect( storages.length ).toBe( 2 );
    expect( uploads.length ).toBe( 2 );
    // (target, levels, internalformat, width, height)
    expect( storages[0].args[2] ).toBe( gl.SRGB8_ALPHA8 );
    // (target, level, xoffset, yoffset, width, height, format, type, pixels)
    expect( uploads[0].args.slice( 6, 8 ) ).toEqual( [ gl.RGBA, gl.UNSIGNED_BYTE ] );
    expect( storages[1].args[2] ).toBe( gl.RGBA8 );
} );


test( "Texture uploads a canvas source with the unsized texImage2D form", () => {
    const stub = createGLStub();
    const glenv = createGLEnvStub( stub );
    const canvas = document.createElement( "canvas" );
    canvas.width = 4;
    canvas.height = 2;

    const texture = new Texture( glenv, canvas, { sampler: SamplerState.LINEAR_REPEAT } );

    const uploads = stub.of( "texSubImage2D" );
    expect( uploads.length ).toBe( 1 );
    // (target, level, xoffset, yoffset, format, type, source)
    expect( uploads[0].args.length ).toBe( 7 );
    expect( uploads[0].args[6] ).toBe( canvas );
    expect( texture.byte_size ).toBe( 4 * 2 * 4 );
} );


/** 圧縮の拡張 (s3tc, s3tc_srgb, etc) を持つ WebGL2 デバイスの GLEnv */
function createCompressingGLEnv( stub )
{
    return createGLEnvStub( stub, { _device: createCompressionDeviceStub( stub, { s3tc: true, s3tc_srgb: true, etc: true } ) } );
}


// ミップレベルごとのデータサイズ計算を誤ると GPU 側で GL_INVALID_VALUE となり描画されないため、ブロックサイズ (BC1 / ETC2 RGB8 は 4×4 ブロックあたり 8 バイト) を検証する。
// GL の値は WEBGL_compressed_texture_s3tc / _etc の仕様の COMPRESSED_RGB_S3TC_DXT1_EXT・COMPRESSED_RGB8_ETC2
test.each( [
    [ "BC1",       "bc",   0x83F0 ],
    [ "ETC2 RGB8", "etc2", 0x9274 ],
] )( "Texture uploads a %s mipmap chain level by level with 8 bytes per 4x4 block", ( _name, compression, format ) => {
    const stub = createGLStub();
    const glenv = createCompressingGLEnv( stub );
    const gl = stub.gl;
    stub.clear();
    // 8x8, 4x4, 2x2, 1x1 → 4 + 1 + 1 + 1 ブロック
    const level_bytes = [ 4 * 8, 1 * 8, 1 * 8, 1 * 8 ];
    const data = new Uint8Array( level_bytes.reduce( ( a, b ) => a + b, 0 ) );

    const texture = new Texture( glenv, { compression, alpha: false, width: 8, height: 8, levels: 4, data: data.buffer }, {
        sampler: SamplerState.TRILINEAR_REPEAT,
    } );

    // (target, levels, internalformat, width, height)
    expect( stub.of( "texStorage2D" ).map( c => c.args ) ).toEqual( [ [ gl.TEXTURE_2D, 4, format, 8, 8 ] ] );
    const uploads = stub.of( "compressedTexSubImage2D" );
    // (target, level, xoffset, yoffset, width, height, format, data)
    expect( uploads.map( u => u.args[1] ) ).toEqual( [ 0, 1, 2, 3 ] );
    expect( uploads.map( u => u.args[6] ) ).toEqual( [ format, format, format, format ] );
    expect( uploads.map( u => `${u.args[4]}x${u.args[5]}` ) ).toEqual( [ "8x8", "4x4", "2x2", "1x1" ] );
    expect( uploads.map( u => u.args[7].byteLength ) ).toEqual( level_bytes );
    expect( stub.of( "compressedTexImage2D" ).length ).toBe( 0 );
    expect( stub.of( "texImage2D" ).length ).toBe( 0 );
    expect( texture.byte_size ).toBe( data.byteLength );
} );


// KHR_texture_basisu のカラーテクスチャはリニアの圧縮の種類で渡され、srgb オプション指定時に対応する sRGB フォーマットで転送される。
// GL の値は WEBGL_compressed_texture_s3tc / _s3tc_srgb / _etc の仕様のもの。ETC2 RGB8 は 1 ブロック 8 バイト、BC3 / EAC は 16 バイト
test.each( [
    [ "BC1 → sRGB DXT1",        "bc",   false, 0x83F0, 0x8C4C, 8 ],
    [ "BC3 → sRGB DXT5",        "bc",   true,  0x83F3, 0x8C4F, 16 ],
    [ "ETC2 RGB8 → sRGB ETC2",  "etc2", false, 0x9274, 0x9275, 8 ],
    [ "ETC2 EAC → sRGB EAC",    "etc2", true,  0x9278, 0x9279, 16 ],
] )( "the srgb option uploads a compressed chain as %s", ( _name, compression, alpha, linear, srgb, block_bytes ) => {
    const stub = createGLStub();
    const glenv = createCompressingGLEnv( stub );
    stub.clear();
    const level_bytes = [ 4 * block_bytes, block_bytes ];
    const data = new Uint8Array( level_bytes[0] + level_bytes[1] );

    new Texture( glenv, { compression, alpha, width: 8, height: 8, levels: 2, data: data.buffer }, { srgb: true } );
    expect( stub.of( "texStorage2D" ).map( c => c.args[2] ) ).toEqual( [ srgb ] );
    const uploads = stub.of( "compressedTexSubImage2D" );
    expect( uploads.map( u => u.args[6] ) ).toEqual( [ srgb, srgb ] );
    expect( uploads.map( u => u.args[7].byteLength ) ).toEqual( level_bytes );

    new Texture( glenv, { compression, alpha, width: 8, height: 8, levels: 2, data: data.buffer }, {} );
    expect( stub.of( "texStorage2D" ).slice( 1 ).map( c => c.args[2] ) ).toEqual( [ linear ] );
    expect( stub.of( "compressedTexSubImage2D" ).slice( 2 ).map( u => u.args[6] ) ).toEqual( [ linear, linear ] );
} );


// ミップレベル数が完全なミップマップチェーンに満たない圧縮テクスチャは、ミップマップフィルタ使用時に最終レベルで止まらないとテクスチャ不完全 (texture incomplete) になる。
// texStorage2D のレベル数を入力のレベル数にすれば、TEXTURE_MAX_LEVEL を設定しなくても止まる
test( "a compressed chain shorter than the full pyramid allocates only its own levels", () => {
    const stub = createGLStub();
    const glenv = createCompressingGLEnv( stub );
    stub.clear();
    const chain = levels => ( { compression: "bc", alpha: false, width: 16, height: 16, levels,
                                data: new ArrayBuffer( [ 128, 32, 8, 8, 8 ].slice( 0, levels ).reduce( ( a, b ) => a + b, 0 ) ) } );

    new Texture( glenv, chain( 3 ), { sampler: SamplerState.TRILINEAR_REPEAT } );
    new Texture( glenv, chain( 5 ), { sampler: SamplerState.TRILINEAR_REPEAT } );
    new Texture( glenv, chain( 1 ), { sampler: SamplerState.LINEAR_REPEAT } );
    expect( stub.of( "texStorage2D" ).map( c => c.args[1] ) ).toEqual( [ 3, 5, 1 ] );
    expect( stub.of( "compressedTexSubImage2D" ) ).toHaveLength( 3 + 5 + 1 );
    expect( stub.of( "texParameteri" ).filter( c => c.args[1] === stub.gl.TEXTURE_MAX_LEVEL ) ).toEqual( [] );
} );


// 壊れた KTX2 のヘッダーは寸法より多い levels を持ちうる (4x4 で 11 段など)。1x1 の先のレベルを GL に渡すとエラーになる
test( "a compressed chain with more levels than its size allows uploads only the full pyramid", () => {
    const stub = createGLStub();
    const glenv = createCompressingGLEnv( stub );
    stub.clear();
    // 4x4 の BC1 は 4x4, 2x2, 1x1 の 3 段。どの段も 1 ブロック 8 バイト
    const data = new ArrayBuffer( 11 * 8 );

    const texture = new Texture( glenv, { compression: "bc", alpha: false, width: 4, height: 4, levels: 11, data }, {
        sampler: SamplerState.TRILINEAR_REPEAT,
    } );

    expect( stub.of( "texStorage2D" ).map( c => c.args[1] ) ).toEqual( [ 3 ] );
    const uploads = stub.of( "compressedTexSubImage2D" );
    expect( uploads.map( u => u.args[1] ) ).toEqual( [ 0, 1, 2 ] );
    expect( uploads.map( u => `${u.args[4]}x${u.args[5]}` ) ).toEqual( [ "4x4", "2x2", "1x1" ] );
    expect( texture.byte_size ).toBe( 3 * 8 );
} );


// WebGL は ImageBitmap からの転送に UNPACK_FLIP_Y_WEBGL を適用しない。そのまま転送すると flip_y の既定 (true) が効かず、
// canvas から作ったテクスチャと上下が逆になる
describe( "ImageBitmap sources", () => {

    class FakeImageBitmap {
        constructor( width, height ) { this.width = width; this.height = height; }
    }

    const original_image_bitmap = global.ImageBitmap;
    beforeEach( () => { global.ImageBitmap = FakeImageBitmap; } );
    afterEach( () => { global.ImageBitmap = original_image_bitmap; } );

    /** 呼び出し index の時点で最後に設定された UNPACK_FLIP_Y_WEBGL の値 */
    function flipYAt( stub, index )
    {
        const sets = stub.calls.slice( 0, index ).filter( c => c.name === "pixelStorei" && c.args[0] === stub.gl.UNPACK_FLIP_Y_WEBGL );
        return sets.length > 0 ? sets[sets.length - 1].args[1] : false;
    }

    test( "an ImageBitmap with the default flip_y is flipped on the GPU by a blit with reversed destination rows, without readPixels", () => {
        const stub = createGLStub();
        const gl = stub.gl;
        const bitmap = new FakeImageBitmap( 2, 3 );

        const texture = new Texture( createGLEnvStub( stub ), bitmap, { sampler: SamplerState.LINEAR_REPEAT } );

        expect( stub.of( "readPixels" ).length ).toBe( 0 );
        expect( stub.of( "texSubImage2D" ).length ).toBe( 0 );

        // 本体は texStorage2D で確保済み。作業用テクスチャへは反転なしで ImageBitmap をそのままアップロードする
        const uploads = stub.of( "texImage2D" );
        expect( uploads.length ).toBe( 1 );
        const scratch_index = stub.calls.indexOf( uploads[0] );
        expect( uploads[0].args[5] ).toBe( bitmap );
        expect( flipYAt( stub, scratch_index ) ).toBe( false );
        const scratch = stub.of( "createTexture" ).map( c => c.result )[1];

        // 作業用テクスチャを読み出し側、本体を書き込み側に付ける
        const attaches = stub.of( "framebufferTexture2D" );
        expect( attaches.map( c => [ c.args[0], c.args[3] ] ) ).toEqual( [
            [ gl.READ_FRAMEBUFFER, scratch ],
            [ gl.DRAW_FRAMEBUFFER, texture.handle.handle ],
        ] );

        // 書き込み側の Y を逆にして写す
        const blits = stub.of( "blitFramebuffer" );
        expect( blits.length ).toBe( 1 );
        expect( blits[0].args ).toEqual( [ 0, 0, 2, 3, 0, 3, 2, 0, gl.COLOR_BUFFER_BIT, gl.NEAREST ] );

        // framebuffer の束縛を戻し、作業用のオブジェクトを消す
        const blit_index = stub.calls.indexOf( blits[0] );
        const rebinds = stub.calls.slice( blit_index ).filter( c => c.name === "bindFramebuffer" );
        expect( rebinds.map( c => c.args ) ).toEqual( [ [ gl.READ_FRAMEBUFFER, null ], [ gl.DRAW_FRAMEBUFFER, null ] ] );
        expect( stub.of( "deleteFramebuffer" ).map( c => c.args[0] ) ).toEqual( stub.of( "createFramebuffer" ).map( c => c.result ) );
        expect( stub.of( "deleteTexture" ).map( c => c.args[0] ) ).toEqual( [ scratch ] );
        // 後続の転送に反転を残さない
        expect( flipYAt( stub, stub.calls.length ) ).toBe( false );
    } );

    // 1 つ目の createTexture は本体のテクスチャなので、作業用テクスチャは 2 つ目
    test.each( [ "createTexture", "createFramebuffer" ] )( "the scratch object already created is deleted when %s returns null", ( failing ) => {
        const stub = createGLStub();
        const gl = stub.gl;
        const original = gl[failing];
        let count = 0;
        gl[failing] = () => ( ++count === ( failing === "createTexture" ? 2 : 1 ) ? null : original() );
        const bitmap = new FakeImageBitmap( 2, 1 );

        expect( () => new Texture( createGLEnvStub( stub ), bitmap, { sampler: SamplerState.LINEAR_REPEAT } ) ).toThrow( failing === "createTexture" ? "Failed to create texture" : "Failed to create framebuffer" );

        if ( failing === "createTexture" ) {
            const framebuffer = stub.of( "createFramebuffer" ).map( c => c.result );
            expect( framebuffer.length ).toBe( 2 );
            expect( stub.of( "deleteFramebuffer" ).map( c => c.args[0] ) ).toEqual( framebuffer );
        }
        else {
            const scratch = stub.of( "createTexture" ).map( c => c.result )[1];
            expect( scratch ).toBeDefined();
            expect( stub.of( "deleteTexture" ).map( c => c.args[0] ) ).toContain( scratch );
        }
        expect( stub.of( "blitFramebuffer" ).length ).toBe( 0 );
    } );

    test( "the read framebuffer and the scratch texture are deleted when the second createFramebuffer returns null", () => {
        const stub = createGLStub();
        const gl = stub.gl;
        const original = gl.createFramebuffer;
        let count = 0;
        gl.createFramebuffer = () => ( ++count === 2 ? null : original() );

        expect( () => new Texture( createGLEnvStub( stub ), new FakeImageBitmap( 2, 1 ), { sampler: SamplerState.LINEAR_REPEAT } ) )
            .toThrow( "Failed to create framebuffer" );
        expect( stub.of( "deleteFramebuffer" ).map( c => c.args[0] ) ).toEqual( stub.of( "createFramebuffer" ).map( c => c.result ) );
        expect( stub.of( "deleteTexture" ).map( c => c.args[0] ) ).toContain( stub.of( "createTexture" ).map( c => c.result )[1] );
    } );

    test( "SCISSOR_TEST and RASTERIZER_DISCARD that are on are turned off for the flipping blit and on again after it", () => {
        const stub = createGLStub();
        const gl = stub.gl;
        gl.isEnabled = cap => cap === gl.SCISSOR_TEST || cap === gl.RASTERIZER_DISCARD;

        new Texture( createGLEnvStub( stub ), new FakeImageBitmap( 2, 1 ), { sampler: SamplerState.LINEAR_REPEAT } );
        const blit = stub.calls.indexOf( stub.of( "blitFramebuffer" )[0] );
        const toggles = name => stub.calls.map( ( c, i ) => [ c, i ] )
            .filter( ( [ c ] ) => c.name === name && ( c.args[0] === gl.SCISSOR_TEST || c.args[0] === gl.RASTERIZER_DISCARD ) );
        expect( toggles( "disable" ).map( ( [ c, i ] ) => [ c.args[0], i < blit ] ) )
            .toEqual( [ [ gl.SCISSOR_TEST, true ], [ gl.RASTERIZER_DISCARD, true ] ] );
        expect( toggles( "enable" ).map( ( [ c, i ] ) => [ c.args[0], i > blit ] ) )
            .toEqual( [ [ gl.SCISSOR_TEST, true ], [ gl.RASTERIZER_DISCARD, true ] ] );
    } );

    // close() 済みの ImageBitmap では texImage2D が InvalidStateError を投げる
    test.each( [ [ "flip_y true", true ], [ "flip_y false", false ] ] )( "the texture and the flip-Y store are released when the ImageBitmap upload throws with %s", ( _label, flip_y ) => {
        const stub = createGLStub();
        const gl = stub.gl;
        // flip_y が真なら作業用テクスチャへの texImage2D、偽なら本体への texSubImage2D が ImageBitmap を受ける
        for ( const name of [ "texImage2D", "texSubImage2D" ] ) {
            const original = gl[name];
            gl[name] = ( ...args ) => {
                if ( args[args.length - 1] instanceof FakeImageBitmap ) throw new Error( "closed bitmap" );
                return original( ...args );
            };
        }
        const bitmap = new FakeImageBitmap( 2, 1 );

        expect( () => new Texture( createGLEnvStub( stub ), bitmap, { sampler: SamplerState.LINEAR_REPEAT, flip_y } ) ).toThrow( "closed bitmap" );

        const main = stub.of( "createTexture" ).map( c => c.result )[0];
        expect( stub.of( "deleteTexture" ).map( c => c.args[0] ) ).toContain( main );
        expect( flipYAt( stub, stub.calls.length ) ).toBe( false );
    } );

    test( "an ImageBitmap with flip_y false is uploaded as it is", () => {
        const stub = createGLStub();
        const bitmap = new FakeImageBitmap( 2, 1 );

        new Texture( createGLEnvStub( stub ), bitmap, { sampler: SamplerState.LINEAR_REPEAT, flip_y: false } );

        expect( stub.of( "texImage2D" ).length ).toBe( 0 );
        const uploads = stub.of( "texSubImage2D" );
        expect( uploads.length ).toBe( 1 );
        expect( uploads[0].args[6] ).toBe( bitmap );
        expect( stub.of( "readPixels" ).length ).toBe( 0 );
    } );

} );
