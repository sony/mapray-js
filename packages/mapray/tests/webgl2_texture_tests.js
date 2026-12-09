import { BindGroupLayout, SamplerState, TextureFormat } from "../dist/es/gpu/index";
import { WebGL2Device } from "../dist/es/gpu/webgl2/index";
import { ANISOTROPY_EXT, createGLStub } from "./mocks/webgl2-stub.cjs";


function createDevice( gl )
{
    return WebGL2Device.create( { width: 8, height: 4, getContext: () => gl } );
}


test( "a WebGL2 bind group applies anisotropy to its sampler", () => {
    const stub = createGLStub( { extensions: { EXT_texture_filter_anisotropic: ANISOTROPY_EXT } } );
    const device = createDevice( stub.gl );
    const layout = new BindGroupLayout( 0, BindGroupLayout.texturePair( "image", 0 ) );
    const image = device.createTexture( { width: 4, height: 4, format: TextureFormat.Format.RGBA8 } );
    const image_sampler = new SamplerState( { max_anisotropy: 4 } );

    stub.clear();
    device.createBindGroup( layout, { image, image_sampler } );
    device.createBindGroup( layout, { image, image_sampler } );

    expect( stub.of( "samplerParameterf" ).map( call => call.args.slice( 1 ) ) ).toEqual( [
        [ ANISOTROPY_EXT.TEXTURE_MAX_ANISOTROPY_EXT, 4 ],
    ] );
} );


test.each( [
    [ "a normalized color texture", TextureFormat.Format.RGBA8, SamplerState.LINEAR_CLAMP, "LINEAR" ],
    [ "an unsigned 16-bit texture", TextureFormat.Format.R16UI, SamplerState.NEAREST_CLAMP, "NEAREST" ],
    [ "an unsigned 32-bit texture", TextureFormat.Format.R32UI, SamplerState.NEAREST_CLAMP, "NEAREST" ],
] )( "WebGL2 sets a complete default sampler state on %s", ( name, format, state, filter ) => {
    const stub = createGLStub();
    const gl = stub.gl;
    const device = createDevice( gl );

    stub.clear();
    const texture = device.createTexture( { width: 4, height: 4, format } );

    expect( texture.sampler_state ).toBe( state );
    expect( stub.of( "texParameteri" ).map( call => call.args ) ).toEqual( expect.arrayContaining( [
        [ gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl[filter] ],
        [ gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl[filter] ],
        [ gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE ],
        [ gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE ],
    ] ) );
} );


test.each( [
    [ "3D texture", { depth: 8 }, 4 ],
    [ "2D texture array", { layers: 8 }, 8 ],
] )( "WebGL2 uses the mip depth when writing a %s", ( name, dimension, mip_depth ) => {
    const stub = createGLStub();
    const device = createDevice( stub.gl );
    const texture = device.createTexture( {
        width: 8, height: 8, format: TextureFormat.Format.RGBA8,
        ...dimension, mip_level_count: 2, usage: { render_target: true },
    } );

    texture.writeData( new Uint8Array( 4 * 4 * mip_depth * 4 ), { mip_level: 1 } );
    texture.writeData( new Uint8Array( 4 * 4 * 2 * 4 ), { mip_level: 1, depth: 2 } );

    expect( stub.of( "texSubImage3D" ).map( call => call.args.slice( 1, 8 ) ) ).toEqual( [
        [ 1, 0, 0, 0, 4, 4, mip_depth ],
        [ 1, 0, 0, 0, 4, 4, 2 ],
    ] );
} );


// z だけを渡したときは z から末尾までを書く。全体の数を書くと範囲外で GL が書き込みを捨てる。
test.each( [
    [ "3D texture", { depth: 8 } ],
    [ "2D texture array", { layers: 8 } ],
] )( "WebGL2 writes a %s from the given z to the end when no depth is given", ( name, dimension ) => {
    const stub = createGLStub();
    const device = createDevice( stub.gl );
    const texture = device.createTexture( { width: 4, height: 2, format: TextureFormat.Format.RGBA8, ...dimension } );

    texture.writeData( new Uint8Array( 4 * 2 * 5 * 4 ), { z: 3 } );

    // 8 層 (奥行き 8) のうち z = 3 から末尾までの 5
    expect( stub.of( "texSubImage3D" ).map( call => call.args.slice( 1, 8 ) ) ).toEqual( [
        [ 0, 0, 0, 3, 4, 2, 5 ],
    ] );
} );


test( "WebGL2 clears a paired sampler when an unpaired binding reuses the texture unit", () => {
    const stub = createGLStub();
    const device = createDevice( stub.gl );
    const paired_layout = new BindGroupLayout( 0, BindGroupLayout.texturePair( "image", 0 ) );
    const unpaired_layout = new BindGroupLayout( 0, [
        { name: "image", binding: 0, kind: BindGroupLayout.Kind.TEXTURE },
    ] );
    const image = device.createTexture( { width: 4, height: 4, format: TextureFormat.Format.RGBA8 } );
    const paired = device.createBindGroup( paired_layout, { image, image_sampler: SamplerState.NEAREST_CLAMP } );
    const unpaired = device.createBindGroup( unpaired_layout, { image } );

    paired.bind( {} );
    expect( stub.of( "bindSampler" ).at( -1 ).args[1] ).not.toBeNull();

    stub.clear();
    unpaired.bind( {} );
    unpaired.bind( {} );
    expect( stub.of( "bindSampler" ).map( call => call.args ) ).toEqual( [ [ 0, null ] ] );
} );


test.each( [
    [ "a successful blit", false ],
    [ "a failed blit", true ],
] )( "WebGL2 restores framebuffer bindings after %s during a recorded pass", ( name, fail_blit ) => {
    const stub = createGLStub();
    const gl = stub.gl;
    class GuardedContext {}
    class ImageBitmapStub {
        width = 2;
        height = 2;
    }
    for ( const name of [ "bindFramebuffer", "blitFramebuffer", "drawArrays", "drawBuffers", "clear" ] ) {
        GuardedContext.prototype[name] = gl[name];
    }
    if ( fail_blit ) {
        GuardedContext.prototype.blitFramebuffer = () => { throw new Error( "blit failed" ); };
    }
    Object.setPrototypeOf( gl, GuardedContext.prototype );
    const saved_context = globalThis.WebGL2RenderingContext;
    const saved_bitmap = globalThis.ImageBitmap;
    globalThis.WebGL2RenderingContext = GuardedContext;
    globalThis.ImageBitmap = ImageBitmapStub;
    try {
        const device = createDevice( gl );
        const texture = device.createTexture( { width: 2, height: 2, format: TextureFormat.Format.RGBA8 } );
        const read_fb = gl.createFramebuffer();
        const draw_fb = gl.createFramebuffer();
        gl.bindFramebuffer( gl.READ_FRAMEBUFFER, read_fb );
        gl.bindFramebuffer( gl.DRAW_FRAMEBUFFER, draw_fb );

        const pass = device.beginRenderPass( device.canvas_render_pass );
        try {
            stub.clear();
            const upload = () => texture.writeImage( new ImageBitmapStub(), { flip_y: true } );
            if ( fail_blit ) {
                expect( upload ).toThrow( "blit failed" );
            }
            else {
                upload();
                expect( stub.of( "blitFramebuffer" ).map( call => call.args.slice( 0, 8 ) ) )
                    .toEqual( [ [ 0, 0, 2, 2, 0, 2, 2, 0 ] ] );
            }
            expect( gl.getParameter( gl.READ_FRAMEBUFFER_BINDING ) ).toBe( read_fb );
            expect( gl.getParameter( gl.DRAW_FRAMEBUFFER_BINDING ) ).toBe( draw_fb );
            expect( stub.of( "deleteFramebuffer" ) ).toHaveLength( 2 );
            expect( stub.of( "deleteTexture" ) ).toHaveLength( 1 );
            expect( () => gl.drawArrays( gl.TRIANGLES, 0, 3 ) ).toThrow( "while a WebGL2 render pass is open" );
            expect( () => gl.bindFramebuffer( gl.FRAMEBUFFER, null ) ).toThrow( "while a WebGL2 render pass is open" );
        }
        finally {
            pass.end();
        }
    }
    finally {
        globalThis.WebGL2RenderingContext = saved_context;
        globalThis.ImageBitmap = saved_bitmap;
    }
} );


// 次元が合わないと bindTexture が GL エラーになり、ユニットに残った前のテクスチャで描いてしまう
test( "a WebGL2 bind group throws when its layout and its texture disagree on the dimension", () => {
    const stub = createGLStub();
    const device = createDevice( stub.gl );
    const layout = new BindGroupLayout( 0, [
        { name: "image", binding: 0, kind: BindGroupLayout.Kind.TEXTURE, texture: BindGroupLayout.TextureKind.FLOAT_2D_ARRAY },
    ] );
    const image = device.createTexture( { width: 4, height: 4, format: TextureFormat.Format.RGBA8 } );
    expect( () => device.createBindGroup( layout, { image } ) ).toThrow( "do not agree on 2D, 2D array or 3D" );
} );


test( "an invalid row stride leaves the unpack state untouched", () => {
    const stub = createGLStub();
    const device = createDevice( stub.gl );
    const texture = device.createTexture( { width: 4, height: 2, format: TextureFormat.Format.RGBA8 } );
    stub.clear();

    expect( () => texture.writeData( new Uint8Array( 64 ), { bytes_per_row: 17 } ) ).toThrow( "not a multiple" );
    expect( stub.of( "pixelStorei" ) ).toHaveLength( 0 );
} );


test( "a failed data upload restores the default unpack state", () => {
    const stub = createGLStub();
    const gl = stub.gl;
    const device = createDevice( gl );
    const texture = device.createTexture( { width: 4, height: 2, format: TextureFormat.Format.RGBA8 } );
    gl.texSubImage2D = () => { throw new Error( "upload failed" ); };
    stub.clear();

    expect( () => texture.writeData( new Uint8Array( 40 ), { bytes_per_row: 20 } ) ).toThrow( "upload failed" );
    expect( stub.of( "pixelStorei" ).map( call => call.args ) ).toEqual( [
        [ gl.UNPACK_ALIGNMENT, 1 ], [ gl.UNPACK_ROW_LENGTH, 5 ],
        [ gl.UNPACK_ROW_LENGTH, 0 ], [ gl.UNPACK_ALIGNMENT, 4 ],
    ] );
} );


test.each( [ [ "a 2D array", { layers: 2 } ], [ "a 3D texture", { depth: 2 } ] ] )(
    "writing an image to %s throws before changing unpack state", ( name, dimension ) => {
        const stub = createGLStub();
        const device = createDevice( stub.gl );
        const texture = device.createTexture( { width: 4, height: 2, format: TextureFormat.Format.RGBA8, ...dimension } );
        stub.clear();

        expect( () => texture.writeImage( { width: 4, height: 2 }, { flip_y: true } ) ).toThrow( "supports only 2D textures" );
        expect( stub.of( "pixelStorei" ) ).toHaveLength( 0 );
        expect( stub.of( "texSubImage2D" ) ).toHaveLength( 0 );
    } );
