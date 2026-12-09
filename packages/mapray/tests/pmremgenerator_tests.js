// PMREMGenerator のユニットテスト。
//
// 実体の生成はシェーダ・FBO を要するため、fromHDRImage だけをプロトタイプから取り出し、
// GL スタブと renderEnvironmentMap の代役を持つ最小のオブジェクトで呼ぶ。
import { createGLStub, StubTexture, StubRenderbuffer, StubFramebuffer } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub } from "./mocks/glenv-stub.js";

global.WebGLTexture      = StubTexture;
global.WebGLRenderbuffer = StubRenderbuffer;
global.WebGLFramebuffer  = StubFramebuffer;

import PMREMGenerator from "../dist/es/PMREMGenerator";
import SamplerState from "../dist/es/gpu/SamplerState";
import TextureFormat from "../dist/es/gpu/TextureFormat";


function createFakeGenerator()
{
    const stub = createGLStub();
    const generator = {
        _glenv: createGLEnvStub( stub ),
        renderEnvironmentMap: jest.fn(),
    };
    const sources = [];
    const create = generator._glenv.device.createTexture.bind( generator._glenv.device );
    generator._glenv.device.createTexture = option => {
        const texture = create( option );
        jest.spyOn( texture, "destroy" );
        sources.push( texture );
        return texture;
    };
    return { generator, stub, sources };
}


const HDR_SIZE = PMREMGenerator.IMAGE_WIDTH * PMREMGenerator.IMAGE_HEIGHT * 4;


test( "fromHDRImage destroys the source texture after rendering the environment map", () => {
    const { generator, sources } = createFakeGenerator();

    PMREMGenerator.prototype.fromHDRImage.call( generator, "env", new Uint8Array( HDR_SIZE ) );

    expect( sources.length ).toBe( 1 );
    expect( sources[0].destroy ).toHaveBeenCalledTimes( 1 );
    expect( generator.renderEnvironmentMap ).toHaveBeenCalledTimes( 1 );
    expect( generator.renderEnvironmentMap.mock.calls[0][1] ).toBe( sources[0] );
} );


test( "fromHDRImage destroys the source texture only after renderEnvironmentMap has used it", () => {
    const { generator, sources } = createFakeGenerator();
    let destroyed_during_render = -1;
    generator.renderEnvironmentMap = jest.fn( () => {
        destroyed_during_render = sources[0].destroy.mock.calls.length;
    } );

    PMREMGenerator.prototype.fromHDRImage.call( generator, "env", new Uint8Array( HDR_SIZE ) );

    expect( destroyed_during_render ).toBe( 0 );
    expect( sources[0].destroy ).toHaveBeenCalledTimes( 1 );
} );


test( "fromHDRImage destroys the source texture when renderEnvironmentMap throws", () => {
    const { generator, sources } = createFakeGenerator();
    generator.renderEnvironmentMap = jest.fn( () => { throw new Error( "render failed" ); } );

    expect( () => PMREMGenerator.prototype.fromHDRImage.call( generator, "env", new Uint8Array( HDR_SIZE ) ) ).toThrow( "render failed" );

    expect( sources[0].destroy ).toHaveBeenCalledTimes( 1 );
} );


test( "fromHDRImage destroys the source texture when the upload throws", () => {
    const { generator, sources } = createFakeGenerator();
    const create = generator._glenv.device.createTexture;
    generator._glenv.device.createTexture = option => {
        const texture = create( option );
        texture.writeData = () => { throw new Error( "upload failed" ); };
        return texture;
    };

    expect( () => PMREMGenerator.prototype.fromHDRImage.call( generator, "env", new Uint8Array( HDR_SIZE ) ) ).toThrow( "upload failed" );

    expect( sources[0].destroy ).toHaveBeenCalledTimes( 1 );
    expect( generator.renderEnvironmentMap ).not.toHaveBeenCalled();
} );


test( "fromHDRImage writes the rows bottom-up so that v = 0 is the south pole", () => {
    const { generator, sources } = createFakeGenerator();
    const width = PMREMGenerator.IMAGE_WIDTH, height = PMREMGenerator.IMAGE_HEIGHT;
    const buffer = new Uint8Array( HDR_SIZE );
    for ( let y = 0; y < height; ++y ) buffer[y * 4 * width] = y % 251;
    let written = null;
    const create = generator._glenv.device.createTexture;
    generator._glenv.device.createTexture = option => {
        const texture = create( option );
        texture.writeData = data => { written = data; };
        return texture;
    };

    PMREMGenerator.prototype.fromHDRImage.call( generator, "env", buffer );

    expect( [ written[0], written[( height - 1 ) * 4 * width] ] ).toEqual( [ ( height - 1 ) % 251, 0 ] );
} );


test( "fromHDRImage samples the RGBE source with NEAREST so that the exponent is not interpolated", () => {
    const { generator, sources } = createFakeGenerator();

    PMREMGenerator.prototype.fromHDRImage.call( generator, "env", new Uint8Array( HDR_SIZE ) );

    expect( sources[0].sampler_state ).toBe( SamplerState.NEAREST_REPEAT );
} );


/**
 * 生成した GL オブジェクトと削除した GL オブジェクトを種類ごとに覚える GL スタブ。
 * スタブの createBuffer などは呼び出しを記録しないので、ここで包む。
 */
function createTrackingGL()
{
    const stub = createGLStub();
    const gl = stub.gl;
    const kinds = [ "Buffer", "Program", "Shader", "Texture", "Framebuffer", "Renderbuffer" ];
    const created = {};
    const deleted = {};
    for ( const kind of kinds ) {
        created[kind] = [];
        deleted[kind] = [];
        const create = gl["create" + kind];
        gl["create" + kind] = ( ...args ) => {
            const object = create( ...args );
            created[kind].push( object );
            return object;
        };
        gl["delete" + kind] = object => {
            if ( object ) deleted[kind].push( object );
        };
    }
    return { gl, kinds, created, deleted };
}


test( "dispose deletes every GL object that the generator and its environment maps created", () => {
    const { gl, kinds, created, deleted } = createTrackingGL();
    const generator = new PMREMGenerator( createGLEnvStub( { gl } ) );
    generator.createEnvironmentMap( "a" );
    generator.createEnvironmentMap( "b" );
    // FrameBuffer は最初に使われたときに GL オブジェクトを作る
    generator.getEnvironmentMap( "a" ).colorTexture();
    generator.getEnvironmentMap( "b" ).colorTexture();
    generator._ping_pong_buffer.colorTexture();

    expect( created.Buffer.length ).toBeGreaterThan( 0 );
    // 描くプログラムはパイプラインが作るので、ジェネレータ自身は作らない
    expect( created.Program.length ).toBe( 0 );
    expect( created.Texture.length ).toBe( 3 );

    generator.dispose();

    for ( const kind of kinds ) {
        // スタブの GL オブジェクトは中身が空で toEqual では区別できないので、同一性で数える
        const left    = created[kind].filter( object => !deleted[kind].includes( object ) );
        const foreign = deleted[kind].filter( object => !created[kind].includes( object ) );
        expect( [ kind, left.length, foreign.length ] ).toEqual( [ kind, 0, 0 ] );
    }
    expect( generator.checkEnvironmentMap( "a" ) ).toBe( false );
} );


test.each( [ "_createQuad", "_createAtlas" ] )( "a constructor that fails in %s releases the buffers it created", method => {
    const { gl, created, deleted } = createTrackingGL();
    const spy = jest.spyOn( PMREMGenerator.prototype, method ).mockImplementation( () => { throw new Error( "out of memory" ); } );
    try {
        expect( () => new PMREMGenerator( createGLEnvStub( { gl } ) ) ).toThrow( "out of memory" );
    }
    finally {
        spy.mockRestore();
    }

    expect( created.Buffer.length ).toBeGreaterThan( 0 );
    for ( const kind of [ "Buffer", "Program", "Texture", "Framebuffer", "Renderbuffer" ] ) {
        const left = created[kind].filter( object => !deleted[kind].includes( object ) );
        expect( [ kind, left.length ] ).toEqual( [ kind, 0 ] );
    }
} );


test( "a generator without HDR render targets logs one missing_capability warning", () => {
    const log = jest.fn();
    const generator = new PMREMGenerator( createGLEnvStub( createGLStub() ), log );
    generator.createEnvironmentMap( "a" );
    generator.createEnvironmentMap( "b" );

    expect( log ).toHaveBeenCalledTimes( 1 );
    const error = log.mock.calls[0][0];
    expect( [ error.code, error.level, error.feature ] ).toEqual( [ "missing_capability", "warning", "environment map HDR" ] );
    expect( error.message ).toMatch( /^the GPU cannot render to floating-point color targets/ );
} );


test( "a generator with HDR render targets logs nothing about them", () => {
    const log = jest.fn();
    const generator = new PMREMGenerator( createGLEnvStub( createGLStub(), { EXT_color_buffer_half_float: {} } ), log );
    generator.createEnvironmentMap( "a" );

    expect( log ).not.toHaveBeenCalled();
} );


test( "ids that are Object.prototype property names are not registered environment maps", () => {
    const generator = new PMREMGenerator( createGLEnvStub( createGLStub() ) );

    for ( const id of [ "toString", "constructor", "hasOwnProperty", "__proto__" ] ) {
        expect( [ id, generator.checkEnvironmentMap( id ) ] ).toEqual( [ id, false ] );
        expect( [ id, generator.getEnvironmentMap( id ) ] ).toEqual( [ id, undefined ] );
    }
} );


test( "an environment map can be registered under an Object.prototype property name", () => {
    const generator = new PMREMGenerator( createGLEnvStub( createGLStub() ) );
    generator.createEnvironmentMap( "__proto__" );
    generator.createEnvironmentMap( "toString" );

    expect( generator.checkEnvironmentMap( "__proto__" ) ).toBe( true );
    expect( generator.checkEnvironmentMap( "toString" ) ).toBe( true );
    expect( generator.checkEnvironmentMap( "valueOf" ) ).toBe( false );
    generator.dispose();
    expect( generator.checkEnvironmentMap( "toString" ) ).toBe( false );
} );


test.each( [
    [ "renderEnvironmentMap", generator => generator.renderEnvironmentMap( "env", generator._glenv.device.createTexture( { width: 1, height: 1, format: TextureFormat.Format.RGBA8, usage: { sampled: true } } ), true ) ],
] )( "%s propagates a drawing failure", ( _name, render ) => {
    const generator = new PMREMGenerator( createGLEnvStub( createGLStub() ) );
    generator.createEnvironmentMap( "env" );
    generator._pass.run = () => { throw new Error( "draw failed" ); };

    expect( () => render( generator ) ).toThrow( "draw failed" );
} );


test( "_halfBlur passes weights that are normalized in double precision and rounded to float32 once", () => {
    const MAX_SAMPLES = 20;
    const SIGMA_PIXELS = 2.5;
    const SAMPLES = 1 + Math.floor( 3 * SIGMA_PIXELS );
    const draw = jest.fn();
    const generator = {
        _sizeLods: [ 257 ],
        _lod_max: 8,
        _blur_weights: new Float32Array( MAX_SAMPLES ),
        _level_meshes: [ {} ],
        _levelRect: () => ( {} ),
        _draw: draw,
    };
    const colorAttachment = () => ( {} );

    PMREMGenerator.prototype._halfBlur.call( generator, { colorAttachment }, {}, 0, 0, SIGMA_PIXELS * Math.PI / 512, true, [ 0, 0, 1 ] );

    const gaussian = i => Math.exp( - ( i / SIGMA_PIXELS ) * ( i / SIGMA_PIXELS ) / 2 );
    let sum = gaussian( 0 );
    for ( let i = 1; i < SAMPLES; ++ i ) sum += 2 * gaussian( i );

    const once  = Array.from( { length: MAX_SAMPLES }, ( _, i ) => Math.fround( gaussian( i ) / sum ) );
    const twice = Array.from( { length: MAX_SAMPLES }, ( _, i ) => Math.fround( Math.fround( gaussian( i ) ) / sum ) );
    expect( once ).not.toEqual( twice );

    expect( draw ).toHaveBeenCalledTimes( 1 );
    expect( Array.from( draw.mock.calls[0][6].weights ) ).toEqual( once );
} );
