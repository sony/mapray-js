// Texture が `GpuTexture` をバインドグループへ渡し、サンプラの設定を保つことを確認する。
// `WebGLTexture` は空のインターフェースのため、ラッパーが失われても型検査では検出できない。
import Texture from "../dist/es/Texture";
import SamplerState from "../dist/es/gpu/SamplerState";
import TextureFormat from "../dist/es/gpu/TextureFormat";
import GpuTexture from "../dist/es/gpu/GpuTexture";
import Device from "../dist/es/gpu/Device";


function stubGLEnv()
{
    const created = [];
    const applied = [];

    const device = {
        backend: Device.Backend.WEBGL2,
        createTexture: option => {
            const texture = {
                option,
                width:  option.width,
                height: option.height,
                format: option.format,
                mip_level_count: option.mip_level_count ?? 1,
                mipLevelSize: level => GpuTexture.prototype.mipLevelSize.call( texture, level ),
                writes:  [],
                mipmaps: 0,
                destroyed: false,
                handle:  { marker: "handle" },
                writeData:  ( data, o ) => { texture.writes.push( { kind: "data", data, option: o } ); },
                writeImage: ( image, o ) => { texture.writes.push( { kind: "image", image, option: o } ); },
                generateMipmaps: () => { ++texture.mipmaps; },
                destroy: () => { texture.destroyed = true; },
            };
            created.push( texture );
            return texture;
        },
    };

    const glenv = {
        device,
        webgl2_device: {
            texture_binder: { bindForUpload: () => {} },
            sampler_cache: { applyToBoundTexture: ( _target, state ) => { applied.push( state ); } },
        },
    };

    return { glenv, created, applied };
}


/** 元画像の代わり。`naturalWidth` を持たない canvas 相当 */
function image( width, height )
{
    return { width, height };
}


test( "the general usage is RGBA8 with mipmaps and a LINEAR / REPEAT sampler", () => {
    const { glenv, created, applied } = stubGLEnv();
    const texture = new Texture( glenv, image( 256, 256 ) );

    expect( created ).toHaveLength( 1 );
    const option = created[0].option;
    expect( option.width ).toBe( 256 );
    expect( option.height ).toBe( 256 );
    expect( option.format ).toBe( TextureFormat.Format.RGBA8 );
    expect( option.mip_level_count ).toBe( 9 );
    // ミップはレベルごとに描いて作るので描画先にできなければならない
    expect( option.usage.render_target ).toBe( true );
    expect( option.sampler.key ).toBe( SamplerState.TRILINEAR_REPEAT.key );

    expect( created[0].writes ).toHaveLength( 1 );
    expect( created[0].writes[0].kind ).toBe( "image" );
    expect( created[0].writes[0].option ).toEqual( { flip_y: true } );
    expect( created[0].mipmaps ).toBe( 1 );

    // GL を直接呼ぶ経路のためのテクスチャ側のサンプリングは device.createTexture が生成オプションから当てる
    expect( applied ).toEqual( [] );

    // バインドグループは GpuTexture を要求する。生のハンドルを返してはいけない
    expect( texture.handle ).toBe( created[0] );
    expect( texture.byte_size ).toBe( Math.round( 256 * 256 * 4 * 4 / 3 ) );
} );


test( "a minification filter without mipmaps allocates one level", () => {
    const { glenv, created } = stubGLEnv();
    const texture = new Texture( glenv, image( 64, 32 ), { sampler: SamplerState.NEAREST_CLAMP } );

    expect( created[0].option.mip_level_count ).toBe( 1 );
    expect( created[0].option.usage.render_target ).toBe( false );
    expect( created[0].option.sampler ).toBe( SamplerState.NEAREST_CLAMP );
    expect( created[0].mipmaps ).toBe( 0 );
    expect( texture.byte_size ).toBe( 64 * 32 * 4 );
} );


test( "srgb stores RGBA8_SRGB and SIMPLETEXT ignores it", () => {
    const { glenv, created } = stubGLEnv();
    new Texture( glenv, image( 4, 4 ), { srgb: true } );
    new Texture( glenv, image( 4, 4 ), { srgb: true, usage: Texture.Usage.SIMPLETEXT } );
    new Texture( glenv, image( 4, 4 ) );

    expect( created.map( t => t.option.format ) ).toEqual( [
        TextureFormat.Format.RGBA8_SRGB, TextureFormat.Format.RGBA8, TextureFormat.Format.RGBA8,
    ] );
} );


test( "a uniform color writes 4 bytes to a 1x1 texture", () => {
    const { glenv, created } = stubGLEnv();
    const texture = new Texture( glenv, null,
                                 { usage: Texture.Usage.COLOR, color: [ 1, 0, 0.5, 1 ] } );

    expect( created[0].option.width ).toBe( 1 );
    expect( created[0].option.height ).toBe( 1 );
    expect( created[0].option.sampler.key ).toBe( SamplerState.NEAREST_REPEAT.key );
    expect( created[0].writes[0].kind ).toBe( "data" );
    expect( Array.from( created[0].writes[0].data ) ).toEqual( [ 255, 0, 128, 255 ] );
    expect( texture.byte_size ).toBe( 4 );
} );


test( "pixel data goes to writeData", () => {
    const { glenv, created } = stubGLEnv();
    const data = new Uint8Array( 2 * 2 * 4 );
    const texture = new Texture( glenv, { data, width: 2, height: 2 },
                                 { sampler: SamplerState.LINEAR_REPEAT, flip_y: false } );

    expect( created[0].option.width ).toBe( 2 );
    expect( created[0].writes ).toEqual( [ { kind: "data", data } ] );
    expect( texture.byte_size ).toBe( 2 * 2 * 4 );
} );


test( "pixel data is written as a row-reversed copy by default and the caller's array is untouched", () => {
    const { glenv, created } = stubGLEnv();
    // writeData に上下反転が無いので、行を並べ替えてから書く
    const data = new Uint8Array( [ 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12 ] );
    new Texture( glenv, { data, width: 1, height: 3 }, { sampler: SamplerState.LINEAR_REPEAT } );

    expect( created[0].writes ).toHaveLength( 1 );
    expect( created[0].writes[0].data ).not.toBe( data );
    expect( Array.from( created[0].writes[0].data ) ).toEqual( [ 9, 10, 11, 12, 5, 6, 7, 8, 1, 2, 3, 4 ] );
    expect( Array.from( data ) ).toEqual( [ 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12 ] );
} );


test( "an ImageBitmap is written with flip_y like any other image", () => {
    // WebGL2 が ImageBitmap に UNPACK_FLIP_Y_WEBGL を適用しない分は GpuTexture が埋める
    const { glenv, created } = stubGLEnv();
    class FakeImageBitmap { constructor() { this.width = 4; this.height = 4; } }
    const saved = globalThis.ImageBitmap;
    globalThis.ImageBitmap = FakeImageBitmap;
    try {
        new Texture( glenv, new FakeImageBitmap() );
        new Texture( glenv, image( 4, 4 ) );
    }
    finally {
        globalThis.ImageBitmap = saved;
    }
    expect( created.map( t => t.writes[0].option ) ).toEqual( [ { flip_y: true }, { flip_y: true } ] );
} );


test( "a given sampler with a mip filter generates mipmaps", () => {
    const { glenv, created } = stubGLEnv();
    const sampler = new SamplerState( {
        mag_filter: SamplerState.Filter.NEAREST,
        mip_filter: SamplerState.MipFilter.NEAREST,
        address_u:  SamplerState.AddressMode.MIRROR_REPEAT,
    } );
    new Texture( glenv, image( 8, 8 ), { sampler, usage: Texture.Usage.ICON } );

    expect( created[0].option.sampler ).toBe( sampler );
    expect( created[0].option.mip_level_count ).toBe( 4 );
    expect( created[0].mipmaps ).toBe( 1 );
} );


test( "the texture can also be created on the WebGPU backend", () => {
    // `glenv.context` を参照すると、context を持たない WebGPU で例外になる
    const { glenv, created, applied } = stubGLEnv();
    glenv.device.backend = Device.Backend.WEBGPU;
    // context に触れたら分かるようにする
    Object.defineProperty( glenv, "context", {
        get() { throw new Error( "mapray: glenv.context is not available on the WebGPU backend. The canvas has no WebGL2RenderingContext." ); },
    } );

    const texture = new Texture( glenv, image( 64, 64 ) );

    expect( created ).toHaveLength( 1 );
    expect( created[0].mipmaps ).toBe( 1 );

    // サンプラをテクスチャへ当てるのは WebGL2 だけ (WebGPU はバインドグループが持つ)
    expect( applied ).toEqual( [] );
    expect( texture.handle ).toBe( created[0] );
} );


test( "dispose destroys the GpuTexture and resets byte_size to 0", () => {
    const { glenv, created } = stubGLEnv();
    const texture = new Texture( glenv, image( 4, 4 ), { usage: Texture.Usage.ICON } );

    expect( texture.byte_size ).toBe( 4 * 4 * 4 );
    texture.dispose();
    expect( created[0].destroyed ).toBe( true );
    expect( texture.byte_size ).toBe( 0 );
} );


/** 各ミップレベルのバイトをそのレベルの番号で埋めた圧縮データ */
function compressedChain( compression, alpha, width, height, level_bytes )
{
    const data = new Uint8Array( level_bytes.reduce( ( a, b ) => a + b, 0 ) );
    let offset = 0;
    level_bytes.forEach( ( bytes, level ) => { data.fill( level, offset, offset + bytes ); offset += bytes; } );
    return { compression, alpha, width, height, levels: level_bytes.length, data: data.buffer };
}


// BC1 は 4x4 ブロックあたり 8 バイト。256, 128, ..., 1 の 9 レベルで、4x4 未満のレベルも 1 ブロック
const BC1_256_LEVEL_BYTES = [ 32768, 8192, 2048, 512, 128, 32, 8, 8, 8 ];


test( "a BC1 256x256 chain of 9 levels is created once and written level by level", () => {
    const { glenv, created } = stubGLEnv();
    const texture = new Texture( glenv, compressedChain( "bc", false, 256, 256, BC1_256_LEVEL_BYTES ) );

    expect( created ).toHaveLength( 1 );
    const option = created[0].option;
    expect( [ option.width, option.height ] ).toEqual( [ 256, 256 ] );
    expect( option.format ).toBe( TextureFormat.Format.BC1_RGB );
    expect( option.mip_level_count ).toBe( 9 );
    expect( option.sampler.key ).toBe( SamplerState.TRILINEAR_REPEAT.key );
    // ミップは入力が持つので、描かずに書く
    expect( option.usage?.render_target ?? false ).toBe( false );
    expect( created[0].mipmaps ).toBe( 0 );

    const writes = created[0].writes;
    expect( writes.map( w => w.kind ) ).toEqual( Array( 9 ).fill( "data" ) );
    expect( writes.map( w => w.option ) ).toEqual( BC1_256_LEVEL_BYTES.map( ( _, mip_level ) => ( { mip_level } ) ) );
    expect( writes.map( w => w.data.byteLength ) ).toEqual( BC1_256_LEVEL_BYTES );
    // 各レベルが自分のバイト列を受け取る
    writes.forEach( ( w, level ) => expect( w.data.every( v => v === level ) ).toBe( true ) );

    expect( texture.byte_size ).toBe( 43704 );
    texture.dispose();
    expect( created[0].destroyed ).toBe( true );
    expect( texture.byte_size ).toBe( 0 );
} );


test.each( [
    [ "bc",   false, false, "BC1_RGB" ],
    [ "bc",   false, true,  "BC1_RGB_SRGB" ],
    [ "bc",   true,  false, "BC3" ],
    [ "bc",   true,  true,  "BC3_SRGB" ],
    [ "etc2", false, false, "ETC2_RGB8" ],
    [ "etc2", false, true,  "ETC2_RGB8_SRGB" ],
    [ "etc2", true,  false, "ETC2_RGBA8" ],
    [ "etc2", true,  true,  "ETC2_RGBA8_SRGB" ],
] )( "compression %s with alpha %s and srgb %s is stored as %s", ( compression, alpha, srgb, name ) => {
    const { glenv, created } = stubGLEnv();
    // 8x8 の 1 レベル。アルファ無しは 4 ブロック x 8 バイト、有りは 4 ブロック x 16 バイト
    const bytes = alpha ? 64 : 32;
    const texture = new Texture( glenv, compressedChain( compression, alpha, 8, 8, [ bytes ] ), { srgb } );
    expect( created[0].option.format ).toBe( TextureFormat.Format[name] );
    expect( created[0].writes.map( w => w.data.byteLength ) ).toEqual( [ bytes ] );
    expect( texture.byte_size ).toBe( bytes );
} );


test( "levels beyond the full pyramid are not written and not counted", () => {
    const { glenv, created } = stubGLEnv();
    // 4x4 の完全なレベル数は 3 (4x4, 2x2, 1x1)。どのレベルも BC1 の 1 ブロック 8 バイト
    const texture = new Texture( glenv, compressedChain( "bc", false, 4, 4, Array( 11 ).fill( 8 ) ) );

    expect( created[0].option.mip_level_count ).toBe( 3 );
    expect( created[0].writes.map( w => w.option ) ).toEqual( [ { mip_level: 0 }, { mip_level: 1 }, { mip_level: 2 } ] );
    expect( created[0].writes.map( w => w.data[0] ) ).toEqual( [ 0, 1, 2 ] );
    expect( texture.byte_size ).toBe( 3 * 8 );
} );


test( "a compressed chain shorter than the full pyramid allocates only its own levels", () => {
    const { glenv, created } = stubGLEnv();
    // 16x16 の BC1 の 3 レベル: 16x16, 8x8, 4x4
    const texture = new Texture( glenv, compressedChain( "bc", false, 16, 16, [ 128, 32, 8 ] ) );
    expect( created[0].option.mip_level_count ).toBe( 3 );
    expect( created[0].writes ).toHaveLength( 3 );
    expect( texture.byte_size ).toBe( 168 );
} );


test( "a compressed texture is created through the same device call on WebGPU", () => {
    const { glenv, created } = stubGLEnv();
    glenv.device.backend = Device.Backend.WEBGPU;
    Object.defineProperty( glenv, "context", {
        get() { throw new Error( "mapray: glenv.context is not available on the WebGPU backend. The canvas has no WebGL2RenderingContext." ); },
    } );
    new Texture( glenv, compressedChain( "etc2", false, 4, 4, [ 8, 8, 8 ] ) );
    expect( created[0].option.format ).toBe( TextureFormat.Format.ETC2_RGB8 );
    expect( created[0].writes ).toHaveLength( 3 );
} );
