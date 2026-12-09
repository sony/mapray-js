import fs from "fs";
import path from "path";
import { GpuTexture, SamplerState, TextureFormat } from "../dist/es/gpu/index";
import { WebGL2Device } from "../dist/es/gpu/webgl2/index";
import { WebGPUMipmapGenerator, WebGPUTexture } from "../dist/es/gpu/webgpu/index";
import { createGLStub } from "./mocks/webgl2-stub.cjs";
import { createWebGPUDeviceStub } from "./mocks/glenv-stub.js";

const F = TextureFormat.Format;


// 抽象クラスの検証だけを試すための最小の実装
class FakeTexture extends GpuTexture {
    writeData() {}
    _writeImage() { ++this.images; }
    _generateMipmaps() { ++this.mipmaps; }
    destroy() {}
    images = 0;
    mipmaps = 0;
}


function make( option )
{
    return new FakeTexture( { width: 4, height: 4, format: F.RGBA8, ...option } );
}


test( "the mip level count follows from the size", () => {
    expect( GpuTexture.mipLevelCount( 1, 1 ) ).toBe( 1 );
    expect( GpuTexture.mipLevelCount( 4, 4 ) ).toBe( 3 );
    expect( GpuTexture.mipLevelCount( 256, 256 ) ).toBe( 9 );
    // 正方形でなくても長辺で決まる
    expect( GpuTexture.mipLevelCount( 256, 4 ) ).toBe( 9 );
} );


test( "the default usage is sampling by shaders only", () => {
    const t = make( {} );
    expect( t.usage.sampled ).toBe( true );
    expect( t.usage.render_target ).toBe( false );
    expect( t.usage.copy_src ).toBe( false );
    expect( t.mip_level_count ).toBe( 1 );
    expect( t.depth ).toBe( 1 );
} );


test( "a size of 0 or less throws", () => {
    expect( () => make( { width: 0 } ) ).toThrow( new RegExp( "invalid texture size" ) );
    expect( () => make( { height: -1 } ) ).toThrow( new RegExp( "invalid texture size" ) );
    expect( () => make( { depth: 0 } ) ).toThrow( new RegExp( "invalid texture size" ) );
} );


test( "too many mip levels for the size throw", () => {
    expect( () => make( { mip_level_count: 4, usage: { render_target: true } } ) )
        .toThrow( new RegExp( "out of range" ) );
    expect( make( { mip_level_count: 3, usage: { render_target: true } } ).mip_level_count ).toBe( 3 );
} );


test( "mip levels require the render target usage", () => {
    // ミップはレベルごとに描いて作る
    expect( () => make( { mip_level_count: 3 } ) )
        .toThrow( new RegExp( "render target" ) );
} );


test( "a format that cannot be copied cannot be a copy source", () => {
    // depth24plus は WebGPU の仕様でコピー元にできない
    expect( () => make( { format: F.DEPTH24, usage: { copy_src: true } } ) )
        .toThrow( new RegExp( "cannot be used as a copy source" ) );
    expect( () => make( { format: F.DEPTH32F_STENCIL8, usage: { copy_src: true } } ) ).not.toThrow();
} );


// マルチサンプルは WebGL2 ではレンダーバッファ、WebGPU では sampleCount を持つ
// テクスチャになる。読めない・ミップを持てない・描画先である、が両方で共通の制約

test( "the sample count defaults to 1", () => {
    const t = new FakeTexture( { width: 4, height: 4, format: F.RGBA8 } );
    expect( t.sample_count ).toBe( 1 );
} );


test( "a multisampled texture cannot be sampled", () => {
    // WebGL2 はレンダーバッファなので読めない。WebGPU も multisampled binding が別物。
    // 読むには単一サンプルへ解決する
    expect( () => new FakeTexture( {
        width: 4, height: 4, format: F.RGBA8, sample_count: 4,
        usage: { sampled: true, render_target: true },
    } ) ).toThrow( /cannot be sampled/ );
} );


test( "a multisampled texture must be a render target", () => {
    expect( () => new FakeTexture( {
        width: 4, height: 4, format: F.RGBA8, sample_count: 4,
        usage: { sampled: false },
    } ) ).toThrow( /must be a render target/ );
} );


test( "a multisampled texture cannot have mip levels", () => {
    expect( () => new FakeTexture( {
        width: 4, height: 4, format: F.RGBA8, sample_count: 4, mip_level_count: 3,
        usage: { sampled: false, render_target: true },
    } ) ).toThrow( /cannot have mip levels/ );
} );


test( "a multisampled texture cannot be 3D", () => {
    expect( () => new FakeTexture( {
        width: 4, height: 4, depth: 2, format: F.RGBA8, sample_count: 4,
        usage: { sampled: false, render_target: true },
    } ) ).toThrow( /cannot be 3D/ );
} );


test( "a multisampled texture that meets the conditions can be created", () => {
    const t = new FakeTexture( {
        width: 8, height: 8, format: F.RGBA8, sample_count: 4,
        usage: { sampled: false, render_target: true },
    } );
    expect( t.sample_count ).toBe( 4 );
    expect( t.usage.sampled ).toBe( false );
    expect( t.usage.render_target ).toBe( true );
} );



// 2D 配列 (汀線マップのタイル)。WebGPU は "2d" + depthOrArrayLayers、WebGL2 は TEXTURE_2D_ARRAY

test( "the layer count defaults to 1 and the texture is not an array", () => {
    const t = make( {} );
    expect( t.layers ).toBe( 1 );
    expect( t.is_array ).toBe( false );
} );


test( "giving layers makes an array even with one layer", () => {
    // 層 1 枚の空の汀線タイルも texture_2d_array にバインドする
    const one = make( { layers: 1 } );
    expect( one.layers ).toBe( 1 );
    expect( one.is_array ).toBe( true );
    expect( one.depth ).toBe( 1 );
    expect( make( { layers: 5 } ).layers ).toBe( 5 );
} );


test( "a 2D array cannot also be 3D, and 0 layers throw", () => {
    expect( () => make( { layers: 2, depth: 2 } ) ).toThrow( /both 3D and a 2D array/ );
    expect( () => make( { layers: 0 } ) ).toThrow( /invalid texture size/ );
} );


test( "a multisampled texture cannot be a 2D array", () => {
    expect( () => new FakeTexture( {
        width: 4, height: 4, layers: 2, format: F.RGBA8, sample_count: 4,
        usage: { sampled: false, render_target: true },
    } ) ).toThrow( /cannot be a 2D array/ );
} );


test( "createView points at one layer and one mip level and returns a new view each time", () => {
    const t = make( { width: 8, height: 4, layers: 4, mip_level_count: 3, usage: { render_target: true } } );
    const view = t.createView( { layer: 3, level: 2 } );
    expect( [ view.texture, view.layer, view.level, view.width, view.height, view.format ] )
        .toEqual( [ t, 3, 2, 2, 1, F.RGBA8 ] );
    expect( t.createView( { layer: 0 } ).level ).toBe( 0 );
    expect( t.createView( { layer: 3, level: 2 } ) ).not.toBe( view );
} );


test( "createView rejects a layer or mip level out of range", () => {
    const t = make( { layers: 4, mip_level_count: 2, usage: { render_target: true } } );
    expect( () => t.createView( { layer: 4 } ) ).toThrow( /layer 4 is out of range/ );
    expect( () => t.createView( { layer: -1 } ) ).toThrow( /layer -1 is out of range/ );
    expect( () => t.createView( { layer: 1.5 } ) ).toThrow( /layer 1.5 is out of range/ );
    expect( () => t.createView( { layer: 0, level: 2 } ) ).toThrow( /mip level 2 is out of range/ );
    expect( () => t.createView( { layer: 0, level: -1 } ) ).toThrow( /mip level -1 is out of range/ );
} );


test( "createView rejects a texture that cannot be sampled or is not a 2D array", () => {
    const renderbuffer = make( { layers: 4, usage: { sampled: false, render_target: true } } );
    expect( () => renderbuffer.createView( { layer: 0 } ) ).toThrow( /usage\.sampled/ );
    expect( () => make().createView( { layer: 0 } ) ).toThrow( /2D array/ );
    expect( () => make( { depth: 4 } ).createView( { layer: 0 } ) ).toThrow( /2D array/ );
} );


function createWebGL2Device()
{
    const stub = createGLStub();
    return { stub, device: WebGL2Device.create( { width: 8, height: 4, getContext: () => stub.gl } ) };
}


test( "WebGL2: a 2D array allocates TEXTURE_2D_ARRAY with its layers and writes z as the layer index", () => {
    const { stub, device } = createWebGL2Device();
    const gl = stub.gl;
    stub.clear();
    const t = device.createTexture( { width: 4, height: 2, layers: 3, format: F.RGBA8 } );
    expect( t.target ).toBe( gl.TEXTURE_2D_ARRAY );
    expect( stub.of( "texStorage3D" ).map( c => c.args ) )
        .toEqual( [ [ gl.TEXTURE_2D_ARRAY, 1, gl.RGBA8, 4, 2, 3 ] ] );
    expect( stub.of( "texStorage2D" ) ).toHaveLength( 0 );

    stub.clear();
    const layer = new Uint8Array( 4 * 2 * 4 );
    t.writeData( layer, { z: 2, depth: 1 } );
    const [ call ] = stub.of( "texSubImage3D" );
    expect( call.args.slice( 0, 10 ) ).toEqual(
        [ gl.TEXTURE_2D_ARRAY, 0, 0, 0, 2, 4, 2, 1, gl.RGBA, gl.UNSIGNED_BYTE ] );

    // 範囲を省略すると全層
    stub.clear();
    t.writeData( new Uint8Array( 4 * 2 * 4 * 3 ) );
    expect( stub.of( "texSubImage3D" )[0].args[7] ).toBe( 3 );
} );


test.each( [
    [ "2D", { mip_level_count: 2 }, { mip_level: 1, x: 1, y: 1, width: 1, height: 1 },
      "texSubImage2D", [ "TEXTURE_2D", 1, 1, 1, 1, 1 ] ],
    [ "3D", { depth: 4, mip_level_count: 2 }, { mip_level: 1, x: 1, y: 1, z: 1, width: 1, height: 1, depth: 1 },
      "texSubImage3D", [ "TEXTURE_3D", 1, 1, 1, 1, 1, 1, 1 ] ],
] )( "WebGL2: writeData of a %s texture writes the given mip level and texel position", ( _kind, shape, option, upload, expected ) => {
    const { stub, device } = createWebGL2Device();
    const gl = stub.gl;
    const t = device.createTexture( { width: 4, height: 4, format: F.RGBA8, usage: { render_target: true }, ...shape } );
    stub.clear();
    t.writeData( new Uint8Array( 4 ), option );
    expect( stub.of( upload )[0].args.slice( 0, expected.length ) )
        .toEqual( [ gl[expected[0]], ...expected.slice( 1 ) ] );
} );


test( "WebGL2: writeImage writes the given mip level", () => {
    const { stub, device } = createWebGL2Device();
    const gl = stub.gl;
    const t = device.createTexture( { width: 4, height: 4, format: F.RGBA8, mip_level_count: 2, usage: { render_target: true } } );
    const image = { width: 2, height: 2 };
    stub.clear();
    t.writeImage( image, { mip_level: 1 } );
    expect( stub.of( "texSubImage2D" ).map( c => c.args ) )
        .toEqual( [ [ gl.TEXTURE_2D, 1, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, image ] ] );
} );


test( "WebGL2: an unsampled render target with mip levels throws, since it becomes a renderbuffer", () => {
    const { device } = createWebGL2Device();
    expect( () => device.createTexture( { width: 4, height: 4, format: F.RGBA8, mip_level_count: 2,
                                          usage: { sampled: false, render_target: true } } ) )
        .toThrow( "a renderbuffer cannot have mip levels" );
} );


test( "WebGL2: an unsampled render target throws when gl.createRenderbuffer returns null", () => {
    const { stub, device } = createWebGL2Device();
    stub.gl.createRenderbuffer = () => null;
    expect( () => device.createTexture( { width: 4, height: 4, format: F.RGBA8, usage: { sampled: false, render_target: true } } ) )
        .toThrow( "failed to create a renderbuffer" );
} );


test.each( [
    [ "a VideoFrame by displayWidth",        { displayWidth: 3, displayHeight: 2, width: 9, height: 9 } ],
    [ "an HTMLVideoElement by videoWidth",   { videoWidth: 3, videoHeight: 2, width: 9, height: 9 } ],
] )( "GpuTexture.sizeOf measures %s", ( _what, source ) => {
    expect( GpuTexture.sizeOf( source ) ).toEqual( [ 3, 2 ] );
} );


test( "WebGL2: R16UI gets NEAREST filters at allocation", () => {
    // 整数テクスチャは LINEAR のままだと不完全になり、サンプラをバインドしない経路で 0 を読む
    const { stub, device } = createWebGL2Device();
    const gl = stub.gl;
    stub.clear();
    device.createTexture( { width: 2, height: 2, format: F.R16UI } );
    const params = stub.of( "texParameteri" ).map( c => c.args );
    expect( params ).toContainEqual( [ gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST ] );
    expect( params ).toContainEqual( [ gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST ] );
} );


/**
 * 記録した GL 呼び出しを畳んで、テクスチャごとのパラメータを返す
 *
 * `texParameter*` は、そのときの作業ユニットにバインドされていたテクスチャに効く。
 */
function textureParameters( stub )
{
    const gl = stub.gl;
    const bound = new Map();    // "unit/target" → テクスチャ
    const params = new Map();   // テクスチャ → Map( pname → 値 )
    let unit = 0;
    for ( const { name, args } of stub.calls ) {
        if ( name === "activeTexture" ) unit = args[0] - gl.TEXTURE0;
        else if ( name === "bindTexture" ) bound.set( `${unit}/${args[0]}`, args[1] );
        else if ( name === "texParameteri" || name === "texParameterf" ) {
            const texture = bound.get( `${unit}/${args[0]}` );
            if ( !params.has( texture ) ) params.set( texture, new Map() );
            params.get( texture ).set( args[1], args[2] );
        }
    }
    return params;
}


test( "create a tile texture on WebGL2, bind its raw handle as the immediate path does, and read back the filter and wrap of the sampler it was created with", () => {
    const stub = createGLStub();
    const gl = stub.gl;
    const aniso = { TEXTURE_MAX_ANISOTROPY_EXT: 0x84FE, MAX_TEXTURE_MAX_ANISOTROPY_EXT: 0x84FF };
    gl.getExtension = name => ( name === "EXT_texture_filter_anisotropic" ? aniso : null );
    const device = WebGL2Device.create( { width: 8, height: 4, getContext: () => gl } );

    // 地表の画像タイルと同じ形: 線形・端は CLAMP・異方性あり。転送とミップ生成の後でも残ること
    const sampler = new SamplerState( {
        mag_filter: SamplerState.Filter.LINEAR, min_filter: SamplerState.Filter.LINEAR,
        mip_filter: SamplerState.MipFilter.LINEAR, max_anisotropy: 8 } );
    const texture = device.createTexture( {
        width: 4, height: 4, format: F.RGBA8, mip_level_count: 3, usage: { render_target: true }, sampler } );
    texture.writeData( new Uint8Array( 4 * 4 * 4 ) );
    texture.generateMipmaps();

    const params = textureParameters( stub ).get( texture.handle );
    expect( params?.get( gl.TEXTURE_MAG_FILTER ) ).toBe( gl.LINEAR );
    expect( params?.get( gl.TEXTURE_MIN_FILTER ) ).toBe( gl.LINEAR_MIPMAP_LINEAR );
    expect( params?.get( gl.TEXTURE_WRAP_S ) ).toBe( gl.CLAMP_TO_EDGE );
    expect( params?.get( gl.TEXTURE_WRAP_T ) ).toBe( gl.CLAMP_TO_EDGE );
    expect( params?.get( aniso.TEXTURE_MAX_ANISOTROPY_EXT ) ).toBe( 8 );
} );


// テクスチャ側のサンプリングを当てるのは WebGL2Device.createTexture だけにする
test( "no file outside gpu/ calls applyToBoundTexture", () => {
    const SRC_DIR = path.join( __dirname, "../src" );
    const sourceFiles = dir => fs.readdirSync( dir, { withFileTypes: true } ).flatMap( e =>
        e.isDirectory() ? sourceFiles( path.join( dir, e.name ) )
                        : /\.(ts|js)$/.test( e.name ) ? [ path.join( dir, e.name ) ] : [] );
    const inside = [];
    const outside = [];
    for ( const file of sourceFiles( SRC_DIR ) ) {
        const src = fs.readFileSync( file, "utf8" );
        for ( const m of src.matchAll( /\.applyToBoundTexture\s*\(/g ) ) {
            const where = `${ path.relative( SRC_DIR, file ) }:${ src.slice( 0, m.index ).split( "\n" ).length }`;
            ( where.startsWith( "gpu" + path.sep ) ? inside : outside ).push( where );
        }
    }
    expect( outside ).toEqual( [] );
    expect( inside.length ).toBeGreaterThan( 0 );
} );


/** WebGPU の呼び出しを記録するだけの GPUDevice */
function fakeGPUDevice()
{
    const calls = [];
    const device = {
        calls,
        createTexture: desc => {
            calls.push( [ "createTexture", desc ] );
            return {
                createView: view => { calls.push( [ "createView", view ] ); return { view }; },
                destroy: () => calls.push( [ "destroy" ] ),
            };
        },
        queue: {
            writeTexture: ( ...args ) => calls.push( [ "writeTexture", ...args ] ),
            copyExternalImageToTexture: ( ...args ) => calls.push( [ "copyExternalImageToTexture", ...args ] ),
        },
    };
    return device;
}


function withGPUTextureUsage( body )
{
    const saved = global.GPUTextureUsage;
    global.GPUTextureUsage = { COPY_SRC: 1, COPY_DST: 2, TEXTURE_BINDING: 4, STORAGE_BINDING: 8, RENDER_ATTACHMENT: 16 };
    try { body(); }
    finally { global.GPUTextureUsage = saved; }
}


test( "WebGPU: a 2D array allocates 2d with its layer count and views as 2d-array", () => {
    withGPUTextureUsage( () => {
        const gpu = fakeGPUDevice();
        const t = new WebGPUTexture( gpu, { width: 4, height: 2, layers: 1, format: F.RGBA8 } );
        const [ , desc ] = gpu.calls.find( c => c[0] === "createTexture" );
        expect( desc.dimension ).toBe( "2d" );
        expect( desc.size ).toEqual( [ 4, 2, 1 ] );
        // 層 1 枚だと既定のビューは "2d" になり texture_2d_array にバインドできない
        void t.view;
        expect( gpu.calls.find( c => c[0] === "createView" )[1] ).toEqual( { dimension: "2d-array" } );

        gpu.calls.length = 0;
        const t3 = new WebGPUTexture( gpu, { width: 4, height: 2, layers: 3, format: F.RGBA8 } );
        expect( gpu.calls[0][1].size ).toEqual( [ 4, 2, 3 ] );
        t3.writeData( new Uint8Array( 4 * 2 * 4 ), { z: 2, depth: 1 } );
        const write = gpu.calls.find( c => c[0] === "writeTexture" );
        expect( write[1].origin ).toEqual( [ 0, 0, 2 ] );
        expect( write[4] ).toEqual( [ 4, 2, 1 ] );
    } );
} );


// 全体の数を書くと z の分だけ範囲を超え、writeTexture の検証エラーで書き込みが捨てられる。
test.each( [
    [ "2D array", { layers: 3 } ],
    [ "3D",       { depth: 3 } ],
] )( "WebGPU: writing a %s from z without a depth writes from z to the end, the same as WebGL2", ( _, dimension ) => {
    withGPUTextureUsage( () => {
        const gpu = fakeGPUDevice();
        const t = new WebGPUTexture( gpu, { width: 4, height: 2, format: F.RGBA8, ...dimension } );
        t.writeData( new Uint8Array( 4 * 2 * 2 * 4 ), { z: 1 } );
        const write = gpu.calls.find( c => c[0] === "writeTexture" );
        // 3 層 (奥行き 3) のうち z = 1 から末尾までの 2
        expect( write[4] ).toEqual( [ 4, 2, 2 ] );
    } );
} );


test( "WebGPU: the default view of a texture that is not a 2D array has no dimension", () => {
    withGPUTextureUsage( () => {
        const gpu = fakeGPUDevice();
        const t = new WebGPUTexture( gpu, { width: 4, height: 2, format: F.RGBA8 } );
        void t.view;
        expect( gpu.calls.find( c => c[0] === "createView" )[1] ).toBeUndefined();
    } );
} );


test( "WebGPU: a render target can also be bound for sampling", () => {
    // 水面のコピーがマルチサンプルのアタッチメントとキャンバスの深度を読む
    withGPUTextureUsage( () => {
        const gpu = fakeGPUDevice();
        new WebGPUTexture( gpu, { width: 4, height: 4, format: F.DEPTH24_STENCIL8, sample_count: 4,
                                  usage: { sampled: false, render_target: true } } );
        const usage = gpu.calls[0][1].usage;
        expect( usage & GPUTextureUsage.TEXTURE_BINDING ).toBeTruthy();
        expect( usage & GPUTextureUsage.RENDER_ATTACHMENT ).toBeTruthy();
    } );
} );


test( "WebGPU: a texture view holds a 2d view of one layer and one mip level", () => {
    withGPUTextureUsage( () => {
        const gpu = fakeGPUDevice();
        const t = new WebGPUTexture( gpu, { width: 8, height: 4, layers: 4, format: F.DEPTH32F,
                                            mip_level_count: 2, usage: { render_target: true } } );
        gpu.calls.length = 0;
        const view = t.createView( { layer: 2, level: 1 } );
        expect( gpu.calls ).toEqual( [ [ "createView", {
            dimension: "2d", baseArrayLayer: 2, arrayLayerCount: 1, baseMipLevel: 1, mipLevelCount: 1 } ] ] );
        expect( view.attachment_view ).toEqual( { view: gpu.calls[0][1] } );
        // 範囲外は GPUTextureView を作る前に止める
        gpu.calls.length = 0;
        expect( () => t.createView( { layer: 4 } ) ).toThrow( /out of range/ );
        expect( gpu.calls ).toHaveLength( 0 );
    } );
} );


test( "WebGPU: a wrapped texture is not destroyed", () => {
    withGPUTextureUsage( () => {
        const gpu = fakeGPUDevice();
        let destroyed = 0;
        const canvas_texture = { createView: () => ( {} ), destroy: () => ++destroyed };
        const t = new WebGPUTexture( gpu, { width: 4, height: 4, format: F.RGBA8,
                                            usage: { render_target: true } }, null, canvas_texture );
        expect( t.handle ).toBe( canvas_texture );
        expect( gpu.calls.filter( c => c[0] === "createTexture" ) ).toHaveLength( 0 );
        t.destroy();
        expect( destroyed ).toBe( 0 );
        expect( t.destroyed ).toBe( true );
    } );
} );


// 圧縮フォーマット (描画先にできない)。ミップレベルは描いて作らず書き込んで渡す

test( "mipLevelSize halves per level and stops at 1", () => {
    const t = make( { width: 8, height: 2, mip_level_count: 4, usage: { render_target: true } } );
    expect( [ 0, 1, 2, 3 ].map( level => t.mipLevelSize( level ) ) ).toEqual( [ [ 8, 2 ], [ 4, 1 ], [ 2, 1 ], [ 1, 1 ] ] );
    expect( make( { width: 10, height: 6 } ).mipLevelSize( 1 ) ).toEqual( [ 5, 3 ] );
    expect( t.mipLevelSize( 32 ) ).toEqual( [ 1, 1 ] );
} );


test( "a compressed texture can have mip levels without being a render target", () => {
    const t = make( { width: 8, height: 8, format: F.BC1_RGB, mip_level_count: 4 } );
    expect( t.mip_level_count ).toBe( 4 );
    expect( t.usage.render_target ).toBe( false );
} );


test( "a compressed texture rejects the uses that need a renderable format", () => {
    const bc1 = { width: 8, height: 8, format: F.BC1_RGB };
    expect( () => make( { ...bc1, usage: { render_target: true } } ) ).toThrow( /cannot be a render target/ );
    expect( () => make( { ...bc1, usage: { sampled: false } } ) ).toThrow( /must be sampled/ );
    expect( () => make( { ...bc1, depth: 2 } ) ).toThrow( /must be a 2D texture/ );
    expect( () => make( { ...bc1, layers: 1 } ) ).toThrow( /must be a 2D texture/ );
    expect( () => make( { ...bc1, sample_count: 4 } ) ).toThrow( /cannot be multisampled/ );
    expect( () => make( { ...bc1, usage: { copy_src: true } } ) ).toThrow( /cannot be used as a copy source/ );
} );


test( "generateMipmaps, writeImage and createView throw on a compressed texture before reaching the backend", () => {
    const t = make( { width: 8, height: 8, format: F.ETC2_RGB8, mip_level_count: 4 } );
    expect( () => t.generateMipmaps() ).toThrow( /generateMipmaps is not available/ );
    expect( () => t.writeImage( { width: 8, height: 8 } ) ).toThrow( /writeImage is not available/ );
    expect( () => t.createView( { layer: 0 } ) ).toThrow( /texture view is not available/ );
    expect( [ t.mipmaps, t.images ] ).toEqual( [ 0, 0 ] );

    // 描画先にできるフォーマットは実装へ渡る
    const plain = make( { mip_level_count: 3, usage: { render_target: true } } );
    plain.generateMipmaps();
    plain.writeImage( { width: 4, height: 4 } );
    expect( [ plain.mipmaps, plain.images ] ).toEqual( [ 1, 1 ] );
} );


function createBcWebGL2Device()
{
    const stub = createGLStub( { extensions: { WEBGL_compressed_texture_s3tc: {}, WEBGL_compressed_texture_etc: {} } } );
    const device = WebGL2Device.create( { width: 8, height: 4, getContext: () => stub.gl } );
    return { stub, device };
}


test( "WebGL2: create a BC1 8x8 texture with 4 levels and write each level with compressedTexSubImage2D", () => {
    const { stub, device } = createBcWebGL2Device();
    const gl = stub.gl;
    stub.clear();
    const t = device.createTexture( { width: 8, height: 8, format: F.BC1_RGB, mip_level_count: 4,
                                      sampler: SamplerState.LINEAR_CLAMP } );
    // 0x83F0 = COMPRESSED_RGB_S3TC_DXT1_EXT
    expect( stub.of( "texStorage2D" ).map( c => c.args ) ).toEqual( [ [ gl.TEXTURE_2D, 4, 0x83F0, 8, 8 ] ] );

    stub.clear();
    // レベルごとの大きさは切り上げずに渡す。バイト数は 1 ブロック 8 バイト
    const levels = [ [ 8, 8, 32 ], [ 4, 4, 8 ], [ 2, 2, 8 ], [ 1, 1, 8 ] ];
    levels.forEach( ( [ , , bytes ], mip_level ) => t.writeData( new Uint8Array( bytes ), { mip_level } ) );
    expect( stub.of( "compressedTexSubImage2D" ).map( c => [ ...c.args.slice( 0, 7 ), c.args[7].byteLength ] ) ).toEqual(
        levels.map( ( [ w, h, bytes ], level ) => [ gl.TEXTURE_2D, level, 0, 0, w, h, 0x83F0, bytes ] ) );
    expect( stub.of( "texSubImage2D" ) ).toHaveLength( 0 );
} );


test( "WebGL2: writeData of a compressed texture without a mip level writes level 0", () => {
    const { stub, device } = createBcWebGL2Device();
    const t = device.createTexture( { width: 8, height: 8, format: F.BC1_RGB, mip_level_count: 4 } );
    stub.clear();
    t.writeData( new Uint8Array( 32 ) );
    expect( stub.of( "compressedTexSubImage2D" ).map( c => c.args[1] ) ).toEqual( [ 0 ] );
} );


test( "WebGL2: an ETC2 RGBA8 texture is allocated with its GL value and rejects x, y and bytes_per_row", () => {
    const { stub, device } = createBcWebGL2Device();
    stub.clear();
    const t = device.createTexture( { width: 8, height: 4, format: F.ETC2_RGBA8 } );
    // 0x9278 = COMPRESSED_RGBA8_ETC2_EAC
    expect( stub.of( "texStorage2D" )[0].args[2] ).toBe( 0x9278 );
    stub.clear();
    expect( () => t.writeData( new Uint8Array( 32 ), { x: 4 } ) ).toThrow( /takes no x, y, width, height or bytes_per_row/ );
    expect( () => t.writeData( new Uint8Array( 32 ), { y: 0 } ) ).toThrow( /takes no x, y, width, height or bytes_per_row/ );
    expect( () => t.writeData( new Uint8Array( 32 ), { bytes_per_row: 32 } ) ).toThrow( /takes no x, y, width, height or bytes_per_row/ );
    expect( stub.of( "compressedTexSubImage2D" ) ).toHaveLength( 0 );
} );


test( "WebGPU: a compressed texture is not a render attachment", () => {
    withGPUTextureUsage( () => {
        const gpu = fakeGPUDevice();
        new WebGPUTexture( gpu, { width: 8, height: 8, format: F.BC1_RGB, mip_level_count: 4 } );
        const [ , desc ] = gpu.calls[0];
        expect( desc.format ).toBe( "bc1-rgba-unorm" );
        expect( desc.mipLevelCount ).toBe( 4 );
        expect( desc.usage & GPUTextureUsage.RENDER_ATTACHMENT ).toBe( 0 );
        expect( desc.usage & GPUTextureUsage.TEXTURE_BINDING ).toBeTruthy();
        expect( desc.usage & GPUTextureUsage.COPY_DST ).toBeTruthy();

        gpu.calls.length = 0;
        new WebGPUTexture( gpu, { width: 8, height: 8, format: F.RGBA8 } );
        expect( gpu.calls[0][1].usage & GPUTextureUsage.RENDER_ATTACHMENT ).toBeTruthy();
    } );
} );


// WebGPU 仕様の "validating linear texture data" と "validating texture copy range": bytesPerRow と rowsPerImage は
// ブロックの行で数え、コピーの幅と高さはブロックの倍数で、ブロックの倍数へ切り上げたミップレベルの大きさに収まればよい
test( "WebGPU: write each level of a BC1 8x8 texture with block rows and a block-aligned size", () => {
    withGPUTextureUsage( () => {
        const gpu = fakeGPUDevice();
        const t = new WebGPUTexture( gpu, { width: 8, height: 8, format: F.BC1_RGB, mip_level_count: 4 } );
        gpu.calls.length = 0;
        [ 32, 8, 8, 8 ].forEach( ( bytes, mip_level ) => t.writeData( new Uint8Array( bytes ), { mip_level } ) );
        expect( gpu.calls.map( ( [ , dst, data, layout, size ] ) => [ dst.mipLevel, dst.origin, data.byteLength, layout, size ] ) ).toEqual( [
            [ 0, [ 0, 0, 0 ], 32, { bytesPerRow: 16, rowsPerImage: 2 }, [ 8, 8, 1 ] ],
            [ 1, [ 0, 0, 0 ],  8, { bytesPerRow:  8, rowsPerImage: 1 }, [ 4, 4, 1 ] ],
            [ 2, [ 0, 0, 0 ],  8, { bytesPerRow:  8, rowsPerImage: 1 }, [ 4, 4, 1 ] ],
            [ 3, [ 0, 0, 0 ],  8, { bytesPerRow:  8, rowsPerImage: 1 }, [ 4, 4, 1 ] ],
        ] );
    } );
} );


test( "WebGPU: a BC3 12x8 level 1 is 2x1 blocks of 16 bytes and rejects bytes_per_row", () => {
    withGPUTextureUsage( () => {
        const gpu = fakeGPUDevice();
        const t = new WebGPUTexture( gpu, { width: 12, height: 8, format: F.BC3, mip_level_count: 2 } );
        gpu.calls.length = 0;
        // レベル 1 は 6x4。幅はブロックの倍数 8 へ切り上げる
        t.writeData( new Uint8Array( 32 ), { mip_level: 1 } );
        const [ , , , layout, size ] = gpu.calls[0];
        expect( layout ).toEqual( { bytesPerRow: 32, rowsPerImage: 1 } );
        expect( size ).toEqual( [ 8, 4, 1 ] );
        expect( () => t.writeData( new Uint8Array( 32 ), { bytes_per_row: 32 } ) ).toThrow( /takes no x, y, width, height or bytes_per_row/ );
    } );
} );


test( "WebGPU: an uncompressed write keeps the texel row layout", () => {
    withGPUTextureUsage( () => {
        const gpu = fakeGPUDevice();
        const t = new WebGPUTexture( gpu, { width: 5, height: 3, format: F.RGBA8 } );
        gpu.calls.length = 0;
        t.writeData( new Uint8Array( 60 ) );
        const [ , , , layout, size ] = gpu.calls[0];
        expect( layout ).toEqual( { bytesPerRow: 20, rowsPerImage: 3 } );
        expect( size ).toEqual( [ 5, 3, 1 ] );
    } );
} );


test.each( [
    // option,                                          expected usage
    [ { usage: { sampled: false } },                    [ "RENDER_ATTACHMENT", "COPY_DST" ] ],
    [ { usage: { copy_src: true } },                    [ "TEXTURE_BINDING", "COPY_SRC", "RENDER_ATTACHMENT", "COPY_DST" ] ],
] )( "WebGPU: a texture made with %j has the usage %j", ( option, names ) => {
    withGPUTextureUsage( () => {
        const gpu = fakeGPUDevice();
        new WebGPUTexture( gpu, { width: 4, height: 2, format: F.RGBA8, ...option } );
        expect( gpu.calls[0][1].usage ).toBe( names.reduce( ( usage, name ) => usage | GPUTextureUsage[name], 0 ) );
    } );
} );


test( "WebGPU: a texture with a depth of 3 is a 3d texture of 3 slices", () => {
    withGPUTextureUsage( () => {
        const gpu = fakeGPUDevice();
        new WebGPUTexture( gpu, { width: 4, height: 2, depth: 3, format: F.RGBA8 } );
        expect( gpu.calls[0][1] ).toMatchObject( { dimension: "3d", size: [ 4, 2, 3 ] } );
    } );
} );


test( "WebGPU: the default, attachment and sample views are each made once, and a one-level color texture uses its default view for all", () => {
    withGPUTextureUsage( () => {
        const gpu = fakeGPUDevice();
        const views = () => gpu.calls.filter( c => c[0] === "createView" ).map( c => c[1] );

        const plain = new WebGPUTexture( gpu, { width: 4, height: 2, format: F.RGBA8, usage: { render_target: true } } );
        expect( plain.view ).toBe( plain.view );
        expect( plain.attachment_view ).toBe( plain.view );
        expect( plain.sample_view ).toBe( plain.view );
        expect( views() ).toEqual( [ undefined ] );

        gpu.calls.length = 0;
        const mipped = new WebGPUTexture( gpu, { width: 4, height: 2, format: F.RGBA8, mip_level_count: 2, usage: { render_target: true } } );
        expect( mipped.attachment_view ).toBe( mipped.attachment_view );
        expect( mipped.attachment_view ).not.toBe( mipped.view );
        expect( views() ).toEqual( [ { baseMipLevel: 0, mipLevelCount: 1 }, undefined ] );

        // 深度ステンシルの既定のビュー (aspect "all") はバインドできない
        gpu.calls.length = 0;
        const depth = new WebGPUTexture( gpu, { width: 4, height: 2, format: F.DEPTH24_STENCIL8, usage: { render_target: true } } );
        expect( depth.sample_view ).toBe( depth.sample_view );
        expect( depth.sample_view ).not.toBe( depth.view );
        expect( views() ).toEqual( [ { aspect: "depth-only" }, undefined ] );
    } );
} );


// 深度配列のバインド (DEPTH_2D_ARRAY) は texture_depth_2d_array を要求するため、レイヤーが 1 枚でも 2d-array で作る
test( "WebGPU: the sample view of a layered depth stencil texture is a 2d-array of the depth aspect", () => {
    withGPUTextureUsage( () => {
        const gpu = fakeGPUDevice();
        const depth = new WebGPUTexture( gpu, { width: 4, height: 2, layers: 1, format: F.DEPTH24_STENCIL8, usage: { render_target: true } } );
        void depth.sample_view;
        expect( gpu.calls.filter( c => c[0] === "createView" ).map( c => c[1] ) )
            .toEqual( [ { aspect: "depth-only", dimension: "2d-array" } ] );
    } );
} );


test( "WebGPU: writeData of a layered texture without a depth writes every layer, and passes the given position and row pitch", () => {
    withGPUTextureUsage( () => {
        const gpu = fakeGPUDevice();
        const t = new WebGPUTexture( gpu, { width: 4, height: 2, layers: 3, format: F.RGBA8 } );
        gpu.calls.length = 0;
        t.writeData( new Uint8Array( 4 * 2 * 4 * 3 ) );
        t.writeData( new Uint8Array( 256 ), { x: 1, y: 1, z: 2, width: 2, height: 1, depth: 1, bytes_per_row: 256 } );
        expect( gpu.calls.map( ( [ , dst, , layout, size ] ) => [ dst.origin, layout.bytesPerRow, size ] ) ).toEqual( [
            [ [ 0, 0, 0 ], 16,  [ 4, 2, 3 ] ],
            [ [ 1, 1, 2 ], 256, [ 2, 1, 1 ] ],
        ] );
    } );
} );


test( "WebGPU: writeImage copies into level 0 without flipping by default, and into the given level with flip_y, at the smaller of the image and the level", () => {
    withGPUTextureUsage( () => {
        const gpu = fakeGPUDevice();
        const t = new WebGPUTexture( gpu, { width: 8, height: 4, format: F.RGBA8, mip_level_count: 3, usage: { render_target: true } } );
        const image = { width: 6, height: 4 };
        gpu.calls.length = 0;
        t.writeImage( image );
        t.writeImage( image, { flip_y: true, mip_level: 1 } );
        expect( gpu.calls ).toEqual( [
            [ "copyExternalImageToTexture", { source: image, flipY: false }, { texture: t.handle, mipLevel: 0 }, [ 6, 4 ] ],
            [ "copyExternalImageToTexture", { source: image, flipY: true },  { texture: t.handle, mipLevel: 1 }, [ 4, 2 ] ],
        ] );
    } );
} );


test( "WebGPU: generateMipmaps does nothing for one level, throws without a generator, and asks the generator for every level", () => {
    withGPUTextureUsage( () => {
        const gpu = fakeGPUDevice();
        const option = { width: 8, height: 4, format: F.RGBA8, usage: { render_target: true } };
        expect( () => new WebGPUTexture( gpu, option ).generateMipmaps() ).not.toThrow();
        expect( () => new WebGPUTexture( gpu, { ...option, mip_level_count: 3 } ).generateMipmaps() )
            .toThrow( "no mipmap generator was given to this texture" );

        const generated = [];
        const t = new WebGPUTexture( gpu, { ...option, mip_level_count: 3 }, { generate: ( ...args ) => generated.push( args ) } );
        t.generateMipmaps();
        expect( generated ).toEqual( [ [ t.handle, "rgba8unorm", 3 ] ] );
    } );
} );


test( "WebGPU: destroying a texture that it made destroys the GPUTexture", () => {
    withGPUTextureUsage( () => {
        const gpu = fakeGPUDevice();
        const t = new WebGPUTexture( gpu, { width: 4, height: 4, format: F.RGBA8 } );
        t.destroy();
        expect( gpu.calls.filter( c => c[0] === "destroy" ) ).toHaveLength( 1 );
        expect( t.destroyed ).toBe( true );
    } );
} );


// WebGPU に generateMipmap は無い。レベルごとに、1 つ上のレベルをサンプリングして描くパスを開く

/** 生成するテクスチャと、パスの GPURenderPassEncoder の記録 */
function mipmapTarget( gpu )
{
    const texture = gpu.createTexture( { size: [ 8, 8, 1 ], format: "rgba8unorm", mipLevelCount: 3 } );
    const passes = encoder => encoder.calls.filter( c => c[0] === "beginRenderPass" ).map( c => c[1] );
    return { texture, passes };
}


test( "WebGPU: the mipmap generator draws each level from the one above in its own pass and submits its own encoder", () => {
    const gpu = createWebGPUDeviceStub().device;
    const generator = new WebGPUMipmapGenerator( gpu );
    const { texture, passes } = mipmapTarget( gpu );

    generator.generate( texture, "rgba8unorm", 3 );
    expect( gpu.submitted ).toHaveLength( 1 );
    const opened = passes( { calls: gpu.submitted[0].commands } );
    expect( opened.map( pass => pass.descriptor.colorAttachments[0] ) ).toEqual( [ 1, 2 ].map( level => ( {
        view: { baseMipLevel: level, mipLevelCount: 1, texture }, loadOp: "clear", storeOp: "store", clearValue: { r: 0, g: 0, b: 0, a: 0 } } ) ) );
    opened.forEach( ( pass, i ) => {
        expect( pass.calls.map( c => c[0] ) ).toEqual( [ "setPipeline", "setBindGroup", "draw", "end" ] );
        const [ , , group ] = pass.calls[1];
        expect( group.entries[1].resource ).toEqual( { baseMipLevel: i, mipLevelCount: 1, texture } );
        expect( pass.calls[2] ).toEqual( [ "draw", 3 ] );
    } );
} );


test( "WebGPU: the mipmap generator records into a given encoder without submitting, and does nothing for one level", () => {
    const gpu = createWebGPUDeviceStub().device;
    const generator = new WebGPUMipmapGenerator( gpu );
    const { texture, passes } = mipmapTarget( gpu );
    const encoder = gpu.createCommandEncoder();

    generator.generate( texture, "rgba8unorm", 1, encoder );
    generator.generate( texture, "rgba8unorm", 1 );
    expect( encoder.calls ).toEqual( [] );
    generator.generate( texture, "rgba8unorm", 3, encoder );
    expect( passes( encoder ) ).toHaveLength( 2 );
    expect( gpu.submitted ).toEqual( [] );
} );


// 生成は線形フィルタで縮める。整数は filtering サンプラで読めず、32 ビット浮動小数は float32-filterable が要る
test.each( [ "r16uint", "r32uint", "r32float", "rgba32float" ] )( "WebGPU: the mipmap generator rejects %s without float32-filterable", format => {
    const gpu = createWebGPUDeviceStub().device;
    const generator = new WebGPUMipmapGenerator( gpu );
    const { texture } = mipmapTarget( gpu );
    expect( () => generator.generate( texture, format, 2 ) ).toThrow( `cannot generate mipmaps of ${format}` );
} );


test( "WebGPU: the mipmap generator filters rgba32float when the device has float32-filterable", () => {
    const gpu = createWebGPUDeviceStub().device;
    gpu.features.add( "float32-filterable" );
    const generator = new WebGPUMipmapGenerator( gpu );
    const { texture } = mipmapTarget( gpu );
    expect( () => generator.generate( texture, "rgba32float", 2 ) ).not.toThrow();
} );


test.each( [
    [ "a 2D array", { layers: 2 } ],
    [ "a 3D texture", { depth: 2 } ],
] )( "WebGPU: generateMipmaps of %s throws, since the generator reads texture_2d", ( _, dimension ) => {
    withGPUTextureUsage( () => {
        const gpu = fakeGPUDevice();
        const generator = { generate: () => {} };
        const t = new WebGPUTexture( gpu, { width: 4, height: 4, format: F.RGBA8, mip_level_count: 2,
                                            usage: { render_target: true }, ...dimension }, generator );
        expect( () => t.generateMipmaps() ).toThrow( "WebGPU generates mipmaps only for a 2D texture" );
    } );
} );


test( "WebGPU: the mipmap generator makes one pipeline per format and draws with it again", () => {
    const gpu = createWebGPUDeviceStub().device;
    const generator = new WebGPUMipmapGenerator( gpu );
    const { texture, passes } = mipmapTarget( gpu );
    const encoder = gpu.createCommandEncoder();
    generator.generate( texture, "rgba8unorm", 2, encoder );
    generator.generate( texture, "rgba8unorm", 2, encoder );
    generator.generate( texture, "rgba16float", 2, encoder );
    const pipelines = passes( encoder ).map( pass => pass.calls[0][1] );
    expect( pipelines[1] ).toBe( pipelines[0] );
    expect( pipelines.map( p => p.fragment.targets[0].format ) ).toEqual( [ "rgba8unorm", "rgba8unorm", "rgba16float" ] );
} );


// 圧縮フォーマットの大きさはブロック (4x4) の倍数で、writeData は 1 ミップレベルを丸ごと、ちょうどのバイト数で書く

test( "a compressed texture whose width or height is not a multiple of the block size is rejected", () => {
    expect( () => make( { width: 6, height: 8, format: F.BC1_RGB } ) ).toThrow( /6x8 .* is not a multiple of its block size/ );
    expect( () => make( { width: 8, height: 2, format: F.ETC2_RGBA8 } ) ).toThrow( /8x2 .* is not a multiple of its block size/ );
    expect( make( { width: 12, height: 4, format: F.BC3 } ).width ).toBe( 12 );
    // 非圧縮は 4 の倍数でなくてよい
    expect( make( { width: 6, height: 3, format: F.RGBA8 } ).width ).toBe( 6 );
} );


class RecordingTexture extends FakeTexture {
    writeData( data, option = {} ) { this.written = this._checkWrite( data, option ); }
}


test( "writeData of a compressed format rejects width and height like x, y and bytes_per_row", () => {
    const t = new RecordingTexture( { width: 8, height: 8, format: F.BC1_RGB, mip_level_count: 4 } );
    const level0 = new Uint8Array( 32 );
    for ( const option of [ { x: 0 }, { y: 0 }, { width: 8 }, { height: 8 }, { bytes_per_row: 16 } ] ) {
        expect( () => t.writeData( level0, option ) ).toThrow( /takes no x, y, width, height or bytes_per_row/ );
    }
    t.writeData( level0, { mip_level: 0 } );
    expect( t.written ).toEqual( [ 8, 8 ] );
} );


test( "writeData of a compressed format needs exactly the byte size of the mip level", () => {
    // BC1 8x8: レベル 0 は 2x2 ブロックで 32 バイト、レベル 1〜3 は 1 ブロックで 8 バイト
    const t = new RecordingTexture( { width: 8, height: 8, format: F.BC1_RGB, mip_level_count: 4 } );
    expect( () => t.writeData( new Uint8Array( 31 ) ) ).toThrow( /mip level 0 needs 32 bytes, but got 31/ );
    expect( () => t.writeData( new Uint8Array( 33 ) ) ).toThrow( /mip level 0 needs 32 bytes, but got 33/ );
    expect( () => t.writeData( new Uint8Array( 32 ), { mip_level: 1 } ) ).toThrow( /mip level 1 needs 8 bytes, but got 32/ );
    t.writeData( new Uint8Array( 8 ), { mip_level: 3 } );
    expect( t.written ).toEqual( [ 1, 1 ] );
    // BC3 12x8 のレベル 0 は 3x2 ブロックで 96 バイト。Uint32Array でもバイト数で数える
    const bc3 = new RecordingTexture( { width: 12, height: 8, format: F.BC3 } );
    bc3.writeData( new Uint32Array( 24 ) );
    expect( bc3.written ).toEqual( [ 12, 8 ] );
    // 非圧縮はバイト数を見ない
    const plain = new RecordingTexture( { width: 4, height: 4, format: F.RGBA8 } );
    plain.writeData( new Uint8Array( 1 ), { width: 1, height: 1 } );
    expect( plain.written ).toEqual( [ 1, 1 ] );
} );


// ---- WebGPU のミップ生成の順序 ----

/** ミップジェネレータが触る GPUDevice の呼び出しだけを記録する */
function fakeMipmapDevice()
{
    const calls = [];
    const pass = {
        setPipeline:  () => {},
        setBindGroup: () => {},
        draw: () => {},
        end:  () => {},
    };
    const device = {
        createShaderModule: desc => ( { label: desc.label } ),
        createSampler: () => ( {} ),
        createRenderPipeline: () => ( { getBindGroupLayout: () => ( {} ) } ),
        createBindGroup: () => ( {} ),
        createCommandEncoder: desc => ( {
            label: desc?.label,
            beginRenderPass: () => { calls.push( [ "beginRenderPass", desc?.label ] ); return pass; },
            finish: () => "commands",
        } ),
        queue: { submit: buffers => calls.push( [ "submit", buffers ] ) },
    };
    const texture = { createView: view => view };
    return { device, texture, calls };
}


test( "WebGPU: the mipmap generator appends to the pending command encoder instead of submitting its own", () => {
    // サブミットを待っている compute の後ろに積まないと、compute が書く前の中身からミップを作る
    const { device, texture, calls } = fakeMipmapDevice();
    const pending = device.createCommandEncoder( { label: "pending" } );
    new WebGPUMipmapGenerator( device, () => pending ).generate( texture, "rgba8unorm", 2 );
    expect( calls ).toEqual( [ [ "beginRenderPass", "pending" ] ] );
} );


test( "WebGPU: the mipmap generator submits its own commands when nothing is pending", () => {
    const { device, texture, calls } = fakeMipmapDevice();
    new WebGPUMipmapGenerator( device, () => null ).generate( texture, "rgba8unorm", 2 );
    expect( calls ).toEqual( [ [ "beginRenderPass", "mapray mipmap" ], [ "submit", [ "commands" ] ] ] );
} );


class TestTexture extends GpuTexture {
    writeData( data, option = {} ) {
        return this._checkWrite( data, option );
    }
}


test.each( [
    [ "the base level", {}, [ 8, 4 ] ],
    [ "a smaller mip level", { mip_level: 1 }, [ 4, 2 ] ],
    [ "a mip level with an explicit width", { mip_level: 1, width: 3 }, [ 3, 2 ] ],
    [ "a mip level with an explicit height", { mip_level: 1, height: 1 }, [ 4, 1 ] ],
] )( "writeData derives omitted dimensions from %s", ( _, option, size ) => {
    const texture = new TestTexture( {
        width: 8,
        height: 4,
        format: TextureFormat.Format.RGBA8,
        mip_level_count: 2,
        usage: { render_target: true },
    } );

    expect( texture.writeData( new Uint8Array( size[0] * size[1] * 4 ), option ) ).toEqual( size );
} );


test( "a 3D texture can have mip levels down to one texel along its deepest dimension", () => {
    const texture = new GpuTexture( {
        width: 4,
        height: 4,
        depth: 256,
        format: TextureFormat.Format.RGBA8,
        mip_level_count: 9,
        usage: { render_target: true },
    } );

    expect( texture.mip_level_count ).toBe( 9 );
} );


test( "array layers do not increase the mip limit for a 2D array texture", () => {
    expect( () => new GpuTexture( {
        width: 4,
        height: 4,
        layers: 256,
        format: TextureFormat.Format.RGBA8,
        mip_level_count: 4,
        usage: { render_target: true },
    } ) ).toThrow( /mip level count 4 is out of range for 4x4 \(max 3\)/ );
} );


test( "the upload size of an HTML image follows its intrinsic dimensions", () => {
    const image = new Image( 64, 32 );
    Object.defineProperties( image, {
        naturalWidth: { value: 256 },
        naturalHeight: { value: 128 },
    } );

    expect( GpuTexture.sizeOf( image ) ).toEqual( [ 256, 128 ] );
} );


/** 書き込みの検査だけを呼ぶテクスチャ */
class CheckingTexture extends FakeTexture {
    writeData( data, option = {} ) { return this._checkWrite( data, option ); }
}


// 範囲外のミップレベルは GPU の非同期の検証エラーで捨てられるだけなので、書き込みの前に止める
test.each( [ -1, 2, 1.5 ] )( "writeData to the mip level %p of a two-level texture throws", mip_level => {
    const texture = new CheckingTexture( { width: 8, height: 4, format: F.RGBA8, mip_level_count: 2, usage: { render_target: true } } );
    expect( () => texture.writeData( new Uint8Array( 4 ), { mip_level } ) ).toThrow( "is out of range for 2 level(s)" );
} );


// マルチサンプルのテクスチャはサンプリングできないので、sample_count だけを指定しても作れる
test( "a multisampled render target without a usage.sampled is not sampled", () => {
    expect( make( { sample_count: 4, usage: { render_target: true } } ).usage.sampled ).toBe( false );
} );


// 整数は線形補間でサンプリングできないので、既定は最近傍 (両バックエンドで同じ)
test.each( [
    [ "R16UI", SamplerState.NEAREST_CLAMP ],
    [ "R32UI", SamplerState.NEAREST_CLAMP ],
    [ "RGBA8", SamplerState.LINEAR_CLAMP ],
] )( "a %s texture without a sampler defaults to the matching sampler state", ( format, state ) => {
    expect( make( { format: F[format] } ).sampler_state ).toBe( state );
} );
