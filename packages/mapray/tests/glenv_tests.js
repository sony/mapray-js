import fs from "fs";
import path from "path";
import GLEnv from "../dist/es/GLEnv";
import Device from "../dist/es/gpu/Device";
import createDevice from "../dist/es/gpu/createDevice";
import { createGLStub } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub } from "./mocks/glenv-stub.js";


// GLEnv のコンストラクタは実 WebGL2 コンテキストを要求するため、拡張を差し替えた createGLEnvStub で
// getter の判定式を検証する。スタブはデバイスの能力も同じ拡張から作る。
function createGLEnvWithExtensions( { float, half_float } ) {
    return createGLEnvStub( createGLStub(), {
        EXT_color_buffer_float:      float ? {} : null,
        EXT_color_buffer_half_float: half_float ? {} : null,
    } );
}


// RGBA16F は WebGL2 では EXT_color_buffer_half_float 単独でも color-renderable に
// なる（Khronos の拡張仕様）。iOS/iPadOS Safari は EXT_color_buffer_float を公開しない
// ため、AND で判定すると対応端末を落としてしまう。
test( "supports_hdr_render_target is the OR of the two colour buffer extensions", () => {
    const table = [
        { float: false, half_float: false, expected: false },
        { float: true,  half_float: false, expected: true },
        { float: false, half_float: true,  expected: true },
        { float: true,  half_float: true,  expected: true },
    ];

    for ( const { float, half_float, expected } of table ) {
        const glenv = createGLEnvWithExtensions( { float, half_float } );
        expect( { float, half_float, hdr: glenv.supports_hdr_render_target } ).toEqual( { float, half_float, hdr: expected } );
    }
} );


test( "invalidateStateCache discards the device trackers", () => {
    const stub = createGLStub();
    const glenv = createGLEnvStub( stub );
    const program = {};
    glenv.webgl2_device.render_state.useProgram( program );

    glenv.invalidateStateCache();
    stub.clear();
    glenv.webgl2_device.render_state.useProgram( program );
    expect( stub.names() ).toEqual( [ "useProgram" ] );
} );


// WebGL を直接呼ぶ前にサンプラを外し、前のマテリアルのフィルタ設定が使われないようにする。
// 処理の後は、次のトラッカーが変更前の状態を使わないようにキャッシュを無効にする。
test( "withLegacyState unbinds samplers before the body and discards the trackers after it", () => {
    const stub = createGLStub();
    const glenv = createGLEnvStub( stub );
    const device = glenv.webgl2_device;
    const program = {};
    device.sampler_cache.bindToUnit( 2, {} );
    device.render_state.useProgram( program );
    stub.clear();

    let inside = null;
    glenv.withLegacyState( gl => {
        expect( gl ).toBe( glenv.context );
        inside = stub.of( "bindSampler" ).map( c => c.args );
        stub.clear();
    } );
    expect( inside ).toEqual( [ [ 2, null ] ] );

    stub.clear();
    device.render_state.useProgram( program );
    expect( stub.names() ).toEqual( [ "useProgram" ] );
} );


test( "withLegacyState discards the trackers even when the body throws", () => {
    const stub = createGLStub();
    const glenv = createGLEnvStub( stub );
    const program = {};
    glenv.webgl2_device.render_state.useProgram( program );

    expect( () => glenv.withLegacyState( () => { throw new Error( "raw path failed" ); } ) )
        .toThrow( "raw path failed" );

    stub.clear();
    glenv.webgl2_device.render_state.useProgram( program );
    expect( stub.names() ).toEqual( [ "useProgram" ] );
} );


test( "withLegacyState on WebGPU throws the WebGL2 only error without running the body", () => {
    const glenv = new GLEnv( {}, Device.Backend.WEBGPU );
    let called = false;
    expect( () => glenv.withLegacyState( () => { called = true; } ) )
        .toThrow( "mapray: glenv.webgl2_device is not available on the WebGPU backend." );
    expect( called ).toBe( false );
} );



// WebGPU の GLEnv をキャンバスへアクセスせずに作り、非同期で取得したデバイスを後から登録する。
test( "a WebGPU GLEnv has no WebGL2 context and takes its device later", () => {
    const glenv = new GLEnv( {}, Device.Backend.WEBGPU );

    expect( glenv.backend ).toBe( Device.Backend.WEBGPU );
    expect( glenv.has_device ).toBe( false );
    expect( () => glenv.device ).toThrow( /not ready/ );
    expect( () => glenv.context ).toThrow( "mapray: glenv.context is not available on the WebGPU backend." );
    expect( () => glenv.webgl2_device ).toThrow( "mapray: glenv.webgl2_device is not available on the WebGPU backend." );
    expect( () => glenv.supports_hdr_render_target ).toThrow( /not ready/ );

    const device = { backend: Device.Backend.WEBGPU, supports_hdr_render_target: false };
    glenv.attachDevice( device );
    expect( glenv.has_device ).toBe( true );
    expect( glenv.device ).toBe( device );
    expect( glenv.supports_hdr_render_target ).toBe( false );
    expect( () => glenv.attachDevice( device ) ).toThrow();
} );


test( "attachDevice rejects a device of another backend", () => {
    const glenv = new GLEnv( {}, Device.Backend.WEBGPU );

    expect( () => glenv.attachDevice( { backend: Device.Backend.WEBGL2, features: new Set() } ) ).toThrow();
    expect( glenv.has_device ).toBe( false );
} );


test( "shader_language answers the language the backend reads, also before the device is attached", () => {
    expect( new GLEnv( {}, Device.Backend.WEBGL2 ).shader_language ).toBe( Device.ShaderLanguage.GLSL );
    const glenv = new GLEnv( {}, Device.Backend.WEBGPU );
    expect( glenv.has_device ).toBe( false );
    expect( glenv.shader_language ).toBe( Device.ShaderLanguage.WGSL );
} );


const EXTENSION_GETTERS = [
    "OES_element_index_uint", "EXT_texture_filter_anisotropic", "EXT_color_buffer_float", "EXT_color_buffer_half_float",
    "WEBGL_compressed_texture_s3tc", "WEBGL_compressed_texture_s3tc_srgb", "WEBGL_compressed_texture_etc",
];


/** デバイスを接続した WebGL2 の GLEnv。`Viewer` の構築子と同じ手順で作る */
function createWebGL2GLEnv( gl )
{
    const canvas = { width: 8, height: 4, getContext: () => gl };
    const glenv = new GLEnv( canvas, Device.Backend.WEBGL2 );
    glenv.attachDevice( createDevice( Device.Backend.WEBGL2, canvas ) );
    return glenv;
}


test( "a WebGL2 GLEnv has no device until one is attached, then reads the context from its device", () => {
    const stub = createGLStub();
    const canvas = { width: 8, height: 4, getContext: () => stub.gl };
    const glenv = new GLEnv( canvas, Device.Backend.WEBGL2 );

    expect( glenv.has_device ).toBe( false );
    expect( () => glenv.context ).toThrow( /not ready/ );
    expect( () => glenv.webgl2_device ).toThrow( /not ready/ );

    const device = createDevice( Device.Backend.WEBGL2, canvas );
    glenv.attachDevice( device );
    expect( glenv.device ).toBe( device );
    expect( glenv.context ).toBe( stub.gl );
} );


test( "the extension getters of a WebGL2 GLEnv return what its device got", () => {
    const extensions = Object.fromEntries( EXTENSION_GETTERS.map( name => [ name, { name } ] ) );
    const stub = createGLStub( { extensions } );
    const glenv = createWebGL2GLEnv( stub.gl );

    for ( const name of EXTENSION_GETTERS ) {
        expect( [ name, glenv[name] ] ).toEqual( [ name, extensions[name] ] );
        expect( glenv[name] ).toBe( glenv.device.extensions[name] );
    }

    const bare = createWebGL2GLEnv( createGLStub().gl );
    expect( EXTENSION_GETTERS.map( name => bare[name] ) ).toEqual( EXTENSION_GETTERS.map( () => null ) );
} );


test( "the extension getters of a WebGPU GLEnv return null before and after the device is attached", () => {
    const glenv = new GLEnv( {}, Device.Backend.WEBGPU );
    expect( EXTENSION_GETTERS.map( name => glenv[name] ) ).toEqual( EXTENSION_GETTERS.map( () => null ) );

    glenv.attachDevice( { backend: Device.Backend.WEBGPU, features: new Set() } );
    expect( EXTENSION_GETTERS.map( name => glenv[name] ) ).toEqual( EXTENSION_GETTERS.map( () => null ) );
} );
