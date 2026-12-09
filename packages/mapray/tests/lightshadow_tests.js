/**
 * Unit tests for LightShadow (CSM)
 *
 * jsdom には WebGL がないので、必要な WebGL2RenderingContext API は最小限の
 * モックで満たす。ライト VP 構築や Practical Split Scheme などの数値処理は
 * モックなしで検証できる。
 *
 * 実コンパイル後 (build-devel) の dist/es/LightShadow.js を import すること。
 */
import LightShadow from "../dist/es/LightShadow";
import ShadowDirtyState from "../dist/es/ShadowDirtyState";
import GeoMath, { GeoPoint } from "../dist/es/GeoMath";
import CullViews from "../dist/es/CullViews";
import ShadowCasterCulling from "../dist/es/ShadowCasterCulling";
import TextureFormat from "../dist/es/gpu/TextureFormat";
import { CASCADE_0 } from "./helpers/cascade";
import { createGLEnvStub } from "./mocks/glenv-stub.js";
import GL_CONSTANTS from "./mocks/webgl2-constants.cjs";
import { LogCode, LogLevel } from "../dist/es/MaprayError";


// ──────────────────────────────────────────────
// WebGL2RenderingContext モック
// ──────────────────────────────────────────────
//
// gl.* の定数値は WebGL 2.0 仕様の固定値。実 GL コンテキストと衝突しないよう
// 任意のユニーク値を割り当てる。LightShadow.ts はこれらを参照するのみで、
// 値の意味は問わない。
//
function makeMockGL( max_texture_size = 16384 ) {
    let nextTexId = 1;
    let nextFboId = 1;
    const calls = [];
    const trace = ( name, args ) => { calls.push( { name, args } ); };

    const mock = {
        // enums
        TEXTURE_2D_ARRAY: 0xDE01,
        // テクスチャのフォーマットの値は TextureFormat が実物の定数で持つ
        DEPTH_COMPONENT32F: GL_CONSTANTS.DEPTH_COMPONENT32F,
        DEPTH_COMPONENT: GL_CONSTANTS.DEPTH_COMPONENT,
        FLOAT: GL_CONSTANTS.FLOAT,
        TEXTURE_MIN_FILTER: 0xDE05,
        TEXTURE_MAG_FILTER: 0xDE06,
        LINEAR: 0xDE07,
        TEXTURE_WRAP_S: 0xDE08,
        TEXTURE_WRAP_T: 0xDE09,
        CLAMP_TO_EDGE: 0xDE0A,
        TEXTURE_COMPARE_MODE: 0xDE0B,
        TEXTURE_COMPARE_FUNC: 0xDE0C,
        COMPARE_REF_TO_TEXTURE: 0xDE0D,
        LEQUAL: 0xDE0E,
        FRAMEBUFFER: 0xDE0F,
        DEPTH_ATTACHMENT: 0xDE10,
        NONE: 0xDE11,
        FRAMEBUFFER_COMPLETE: 0xDE12,
        FRAMEBUFFER_BINDING: 0xDE13,
        VIEWPORT: 0xDE14,
        COLOR_WRITEMASK: 0xDE15,
        DEPTH_TEST: 0xDE16,
        CULL_FACE: 0xDE17,
        CULL_FACE_MODE: 0xDE18,
        BACK: 0xDE19,
        FRONT: 0xDE1A,
        DEPTH_BUFFER_BIT: 0xDE1B,
        TEXTURE0: 0xDE1C,
        DEPTH_WRITEMASK: 0xDE1D,
        DEPTH_FUNC: 0xDE1E,
        LESS: 0xDE1F,
        MAX_TEXTURE_SIZE: 0xDE20,
        DEPTH_CLEAR_VALUE: 0xDE21,
        READ_FRAMEBUFFER: 0xDE22,
        DRAW_FRAMEBUFFER: 0xDE23,
        READ_FRAMEBUFFER_BINDING: 0xDE24,
        DRAW_FRAMEBUFFER_BINDING: 0xDE25,
        TEXTURE_WRAP_R: 0xDE26,

        // resources
        createTexture: jest.fn( () => ({ __id: nextTexId++ }) ),
        createFramebuffer: jest.fn( () => ({ __id: nextFboId++ }) ),
        deleteTexture: jest.fn(),
        deleteFramebuffer: jest.fn(),

        // texture bind / param / data
        bindTexture: jest.fn( ( ...a ) => trace( "bindTexture", a ) ),
        texStorage3D: jest.fn( ( ...a ) => trace( "texStorage3D", a ) ),
        texParameteri: jest.fn( ( ...a ) => trace( "texParameteri", a ) ),
        activeTexture: jest.fn(),

        // FBO
        bindFramebuffer: jest.fn(),
        framebufferTextureLayer: jest.fn( ( ...a ) => trace( "framebufferTextureLayer", a ) ),
        drawBuffers: jest.fn(),
        readBuffer: jest.fn(),
        checkFramebufferStatus: jest.fn( () => 0xDE12 ),  // = FRAMEBUFFER_COMPLETE

        // WebGL2Device.create が拡張・コンテキストの属性・RGBA16F のサンプル数を問い合わせる
        getExtension: jest.fn( () => null ),
        getContextAttributes: jest.fn( () => ( { depth: true, stencil: true, antialias: false } ) ),
        getInternalformatParameter: jest.fn( () => null ),

        // state
        getParameter: jest.fn( ( pname ) => {
            if ( pname === 0xDE13 ) return null;                 // FRAMEBUFFER_BINDING
            if ( pname === 0xDE24 || pname === 0xDE25 ) return null;  // READ / DRAW_FRAMEBUFFER_BINDING
            if ( pname === 0xDE14 ) return new Int32Array( [ 0, 0, 800, 600 ] );  // VIEWPORT
            if ( pname === 0xDE15 ) return new Int8Array( [ 1, 1, 1, 1 ] );       // COLOR_WRITEMASK
            if ( pname === 0xDE16 ) return true;                 // DEPTH_TEST
            if ( pname === 0xDE17 ) return true;                 // CULL_FACE
            if ( pname === 0xDE18 ) return 0xDE19;               // CULL_FACE_MODE (BACK)
            if ( pname === 0xDE1D ) return false;                // DEPTH_WRITEMASK
            if ( pname === 0xDE1E ) return 0xDE1F;               // DEPTH_FUNC (LESS)
            if ( pname === 0xDE20 ) return max_texture_size;     // MAX_TEXTURE_SIZE
            if ( pname === 0xDE21 ) return 0.5;                  // DEPTH_CLEAR_VALUE (既定の 1.0 ではない値)
            return 0;
        } ),
        viewport: jest.fn(),
        colorMask: jest.fn(),
        enable: jest.fn(),
        disable: jest.fn(),
        depthMask: jest.fn(),
        depthFunc: jest.fn(),
        cullFace: jest.fn(),
        frontFace: jest.fn(),
        clear: jest.fn(),
        clearDepth: jest.fn(),

        __calls: calls,
    };
    return mock;
}


// 描画先のバインドは本物の WebGL2Device (framebuffers) が持つ。デバイスは MAX_TEXTURE_SIZE を作るときに読む
function makeGLEnv( max_texture_size ) {
    return createGLEnvStub( { gl: makeMockGL( max_texture_size ) } );
}


// 有効にした後の最初の update() で、resolution の大きさのテクスチャを確保させる
function allocate( ls ) {
    ls.setEnabled( true );
    ls.update( makeIdentityView(), makePerspective( 60, 1.0, 1.0, 100.0 ), 1.0, 100.0, new Float64Array( [ 0, 0, -1 ] ) );
}


// 最後に作ったテクスチャの幅
function lastTextureWidth( gl ) {
    const calls = gl.texStorage3D.mock.calls;
    return calls[calls.length - 1][3];
}


// テスト共有のメインカメラ行列ヘルパ
function makeIdentityView() {
    const m = GeoMath.createMatrix();
    GeoMath.setIdentity( m );
    // 視点は原点に置き、視線方向は -Z (OpenGL 規約)
    return m;
}

function makePerspective( fovYDeg, aspect, near, far ) {
    const fov = fovYDeg * Math.PI / 180.0;
    const top = near * Math.tan( fov * 0.5 );
    const right = top * aspect;
    const m = GeoMath.createMatrix();
    GeoMath.frustum_matrix( -right, right, -top, top, near, far, m );
    return m;
}


// ──────────────────────────────────────────────
// 1. 構築 / リソース確保
// ──────────────────────────────────────────────

test( "LightShadow allocates a DEPTH_COMPONENT32F texture array with four layers", () => {
    const glenv = makeGLEnv();
    const ls = new LightShadow( glenv, 2048 );
    allocate( ls );

    const calls = glenv.context.texStorage3D.mock.calls;
    const texStorage3D = calls[ calls.length - 1 ];
    expect( texStorage3D ).toBeDefined();
    const [ target, levels, internalformat, width, height, depth ] = texStorage3D;
    expect( target ).toBe( glenv.context.TEXTURE_2D_ARRAY );
    expect( levels ).toBe( 1 );
    expect( internalformat ).toBe( glenv.context.DEPTH_COMPONENT32F );
    expect( width ).toBe( 2048 );
    expect( height ).toBe( 2048 );
    expect( depth ).toBe( 4 );

    ls.dispose();
} );


test( "LightShadow allocates the full-size texture only on the first update after it is enabled", () => {
    const glenv = makeGLEnv();
    const gl = glenv.context;
    const ls = new LightShadow( glenv, 2048 );
    const view = makeIdentityView();
    const proj = makePerspective( 60, 1.0, 1.0, 100.0 );
    const dir = new Float64Array( [ 0, 0, -1 ] );

    // 実際のシャドウマップを生成するまでは、初回参照時に作る「影なし」の 1 × 1 テクスチャを使う。
    expect( gl.texStorage3D ).not.toHaveBeenCalled();
    const small = ls.shadow_map_gpu_texture;
    expect( gl.texStorage3D ).toHaveBeenCalledTimes( 1 );
    expect( lastTextureWidth( gl ) ).toBe( 1 );
    expect( gl.clear ).toHaveBeenCalledTimes( 4 );
    expect( small.handle ).toBe( gl.createTexture.mock.results[0].value );
    expect( ls.resolution ).toBe( 2048 );
    expect( ls.texel_size ).toBe( 1 / 2048 );

    ls.update( view, proj, 1.0, 100.0, dir );
    ls.setQualityPreset( LightShadow.QualityPreset.HIGH );
    ls.setEnabled( false );
    ls.setResolution( 1024 );
    ls.update( view, proj, 1.0, 100.0, dir );
    expect( gl.texStorage3D ).toHaveBeenCalledTimes( 1 );
    expect( ls.resolution ).toBe( 1024 );

    ls.setEnabled( true );
    expect( gl.texStorage3D ).toHaveBeenCalledTimes( 1 );
    ls.update( view, proj, 1.0, 100.0, dir );
    expect( gl.texStorage3D ).toHaveBeenCalledTimes( 2 );
    expect( lastTextureWidth( gl ) ).toBe( 1024 );
    expect( gl.deleteTexture.mock.calls.map( c => c[0] ) ).toEqual( [ small.handle ] );
    expect( ls.shadow_map_gpu_texture.handle ).toBe( gl.createTexture.mock.results[1].value );
    // the new layers start as "no shadow" too
    expect( gl.clear ).toHaveBeenCalledTimes( 8 );

    // disabling keeps the texture, and later updates do not allocate again
    ls.setEnabled( false );
    ls.setEnabled( true );
    ls.update( view, proj, 1.0, 100.0, dir );
    expect( gl.texStorage3D ).toHaveBeenCalledTimes( 2 );

    // the depth pass covers the whole allocated layer
    for ( let i = 0; i < LightShadow.CASCADE_COUNT; ++i ) {
        const depth = ls.cascadeTargets( i ).depth_stencil;
        expect( depth.texture ).toBe( ls.shadow_map_gpu_texture );
        expect( [ depth.layer, depth.level, depth.width, depth.height ] ).toEqual( [ i, 0, 1024, 1024 ] );
    }
    ls.dispose();
} );


test( "a failed allocation disables the shadow and keeps the 1x1 map", () => {
    const glenv = makeGLEnv();
    const gl = glenv.context;
    const ls = new LightShadow( glenv, 4096 );
    gl.checkFramebufferStatus.mockImplementation( () => lastTextureWidth( gl ) > 2048 ? 0 : gl.FRAMEBUFFER_COMPLETE );
    ls.setEnabled( true );
    const r0 = ls.params_revision;

    expect( () => ls.update( makeIdentityView(), makePerspective( 60, 1.0, 1.0, 100.0 ), 1.0, 100.0,
                             new Float64Array( [ 0, 0, -1 ] ) ) ).toThrow();
    expect( ls.enabled ).toBe( false );
    expect( ls.params_revision ).toBeGreaterThan( r0 );
    expect( ls.resolution ).toBe( 4096 );
    expect( lastTextureWidth( gl ) ).toBe( 1 );
    expect( gl.createTexture.mock.calls.length - gl.deleteTexture.mock.calls.length ).toBe( 1 );
    // 実際のシャドウマップでは、カスケードの各レイヤーにフレームバッファを一つ使う。
    expect( gl.createFramebuffer.mock.calls.length - gl.deleteFramebuffer.mock.calls.length ).toBe( LightShadow.CASCADE_COUNT );
    const deleted_textures = gl.deleteTexture.mock.calls.map( c => c[0] );
    expect( deleted_textures ).not.toContain( ls.shadow_map_gpu_texture.handle );

    // a smaller resolution can be allocated afterwards
    ls.setResolution( 2048 );
    allocate( ls );
    expect( lastTextureWidth( gl ) ).toBe( 2048 );
    expect( ls.enabled ).toBe( true );
    ls.dispose();
} );


test( "a resolution above the GPU limit keeps the given value and allocates the limit", () => {
    const glenv = makeGLEnv();
    const gl = glenv.context;
    const ls = new LightShadow( glenv, 65536 );
    expect( ls.resolution ).toBe( 65536 );
    expect( ls.texel_size ).toBe( 1 / 16384 );
    allocate( ls );
    expect( lastTextureWidth( gl ) ).toBe( 16384 );

    ls.setResolution( 1024 );
    ls.setResolution( 20000 );
    expect( ls.resolution ).toBe( 20000 );
    expect( ls.texel_size ).toBe( 1 / 16384 );
    expect( lastTextureWidth( gl ) ).toBe( 16384 );
    ls.dispose();
} );


test( "quality presets set the sampling values and the off preset disables the shadow", () => {
    expect( LightShadow.QualityPreset ).toEqual( { OFF: "off", LOW: "low", MEDIUM: "medium", HIGH: "high" } );
    expect( Object.isFrozen( LightShadow.QualityPreset ) ).toBe( true );

    const ls = new LightShadow( makeGLEnv() );
    const state = () => [ ls.enabled, ls.pcf_kernel, ls.cascade_fade_start, ls.normal_bias ];
    ls.setQualityPreset( LightShadow.QualityPreset.LOW );
    expect( state() ).toEqual( [ true, 1, 0.95, 0.25 ] );
    ls.setQualityPreset( LightShadow.QualityPreset.HIGH );
    expect( state() ).toEqual( [ true, 5, 0.75, 2 ] );
    ls.setQualityPreset( LightShadow.QualityPreset.OFF );
    expect( state() ).toEqual( [ false, 5, 0.75, 2 ] );
    ls.setQualityPreset( LightShadow.QualityPreset.MEDIUM );
    expect( state() ).toEqual( [ true, 3, 0.85, 2 ] );
    ls.dispose();
} );


test( "LightShadow enables hardware PCF with COMPARE_REF_TO_TEXTURE", () => {
    const glenv = makeGLEnv();
    const gl = glenv.context;
    const ls = new LightShadow( glenv );
    ls.setEnabled( true );  // default is OFF (opt-in); enable for the logic under test
    allocate( ls );

    // 影を受ける処理はサンプラを使わずにテクスチャをバインドするため、サンプリング設定はテクスチャ自身が持つ。
    const params = new Map( gl.texParameteri.mock.calls
                            .filter( ( c ) => c[ 0 ] === gl.TEXTURE_2D_ARRAY )
                            .map( ( c ) => [ c[ 1 ], c[ 2 ] ] ) );
    expect( params.get( gl.TEXTURE_COMPARE_MODE ) ).toBe( gl.COMPARE_REF_TO_TEXTURE );
    expect( params.get( gl.TEXTURE_COMPARE_FUNC ) ).toBe( gl.LEQUAL );
    expect( params.get( gl.TEXTURE_MIN_FILTER ) ).toBe( gl.LINEAR );
    expect( params.get( gl.TEXTURE_MAG_FILTER ) ).toBe( gl.LINEAR );
    expect( params.get( gl.TEXTURE_WRAP_S ) ).toBe( gl.CLAMP_TO_EDGE );
    expect( params.get( gl.TEXTURE_WRAP_T ) ).toBe( gl.CLAMP_TO_EDGE );
    expect( params.get( gl.TEXTURE_WRAP_R ) ).toBe( gl.CLAMP_TO_EDGE );

    ls.dispose();
} );


test( "the resolution defaults to 2048 and takes the value given to the constructor", () => {
    const glenv1 = makeGLEnv();
    const ls1 = new LightShadow( glenv1 );
    expect( ls1.resolution ).toBe( 2048 );
    ls1.dispose();

    const glenv2 = makeGLEnv();
    const ls2 = new LightShadow( glenv2, 1024 );
    expect( ls2.resolution ).toBe( 1024 );
    ls2.dispose();
} );


// 範囲外の解像度: [ 渡す値, 確保するテクスチャの 1 辺 ] (MAX_TEXTURE_SIZE は 16384)
const OUT_OF_RANGE_RESOLUTIONS = [
    [ 0, 1 ], [ 0.5, 1 ], [ -1, 1 ], [ -Infinity, 1 ], [ 1024.7, 1024 ], [ NaN, 2048 ], [ Infinity, 16384 ],
];


test.each( OUT_OF_RANGE_RESOLUTIONS )( "the constructor keeps the resolution %s and allocates %i texels", ( resolution, size ) => {
    const glenv = makeGLEnv();
    const ls = new LightShadow( glenv, resolution );
    expect( ls.resolution ).toBe( resolution );
    expect( ls.texel_size ).toBe( 1 / size );
    allocate( ls );
    expect( lastTextureWidth( glenv.context ) ).toBe( size );
    ls.dispose();
} );


test.each( OUT_OF_RANGE_RESOLUTIONS )( "setResolution keeps the resolution %s and allocates %i texels", ( resolution, size ) => {
    const glenv = makeGLEnv();
    const ls = new LightShadow( glenv, 4096 );
    allocate( ls );
    ls.setResolution( resolution );
    expect( ls.resolution ).toBe( resolution );
    expect( ls.texel_size ).toBe( 1 / size );
    expect( lastTextureWidth( glenv.context ) ).toBe( size );
    ls.dispose();
} );


test.each( [ "2048", null, {} ] )( "the constructor throws a TypeError on the resolution %p", resolution => {
    expect( () => new LightShadow( makeGLEnv(), resolution ) ).toThrow( TypeError );
} );


test.each( [ "2048", undefined, null, {} ] )( "setResolution throws a TypeError on %p and keeps the resolution", resolution => {
    const glenv = makeGLEnv();
    const ls = new LightShadow( glenv, 1024 );
    const r = ls.params_revision;
    expect( () => ls.setResolution( resolution ) ).toThrow( TypeError );
    expect( ls.resolution ).toBe( 1024 );
    expect( ls.params_revision ).toBe( r );
    ls.dispose();
} );


test.each( [ "false", 0, 1, undefined, null ] )( "setEnabled throws a TypeError on %p and keeps the state", value => {
    const ls = new LightShadow( makeGLEnv() );
    ls.setEnabled( true );
    const r = ls.params_revision;
    expect( () => ls.setEnabled( value ) ).toThrow( TypeError );
    expect( ls.enabled ).toBe( true );
    expect( ls.params_revision ).toBe( r );
    ls.dispose();
} );


test.each( [ "false", 0, 1, undefined, null ] )( "setSceneDepthFit throws a TypeError on %p and keeps the state", value => {
    const ls = new LightShadow( makeGLEnv() );
    const r = ls.params_revision;
    expect( () => ls.setSceneDepthFit( value ) ).toThrow( TypeError );
    expect( ls.scene_depth_fit ).toBe( true );
    expect( ls.params_revision ).toBe( r );
    ls.dispose();
} );


const NUMBER_SETTERS = [
    [ "setSplitLambda", "split_lambda" ],
    [ "setCascadeOverlap", "cascade_overlap" ],
    [ "setDepthBias", "depth_bias" ],
    [ "setNormalBias", "normal_bias" ],
    [ "setNormalOffsetMax", "normal_offset_max" ],
    [ "setCascadeFadeStart", "cascade_fade_start" ],
    [ "setMaxShadowDistance", "max_shadow_distance" ],
];

const NON_NUMBERS = [ "bad", "0.5", undefined, null, {}, true ];


describe.each( NUMBER_SETTERS )( "%s", ( setter, getter ) => {

    test.each( NON_NUMBERS )( "throws a TypeError on %p and keeps the value", value => {
        const ls = new LightShadow( makeGLEnv() );
        const before = ls[getter];
        const r = ls.params_revision;
        expect( () => ls[setter]( value ) ).toThrow( TypeError );
        expect( ls[getter] ).toBe( before );
        expect( ls.params_revision ).toBe( r );
        ls.dispose();
    } );

    test.each( [ NaN, Infinity, -Infinity, -1, 1e300 ] )( "keeps the number %p as given", value => {
        const ls = new LightShadow( makeGLEnv() );
        expect( () => ls[setter]( value ) ).not.toThrow();
        expect( ls[getter] ).toBe( value );
        ls.dispose();
    } );

} );


test( "a failed resolution change throws and keeps a live framebuffer", () => {
    const glenv = makeGLEnv();
    const gl = glenv.context;
    const ls = new LightShadow( glenv, 2048 );
    allocate( ls );
    const r0 = ls.params_revision;

    // 8192 のテクスチャを付けた FBO は不完全になり、描画先を組めずに例外を投げる
    gl.checkFramebufferStatus.mockImplementation( () => lastTextureWidth( gl ) > 4096 ? 0 : gl.FRAMEBUFFER_COMPLETE );
    expect( () => ls.setResolution( 8192 ) ).toThrow();
    // 同じ値でもう一度呼んでも、作り直しを試みて同じく失敗する
    expect( () => ls.setResolution( 8192 ) ).toThrow();

    expect( ls.resolution ).toBe( 2048 );
    expect( ls.texel_size ).toBe( 1 / 2048 );

    // 失敗の後に深度パスが結ぶ FBO とテクスチャは、消したものではない
    const deleted_fbos = gl.deleteFramebuffer.mock.calls.map( c => c[0] );
    const deleted_textures = gl.deleteTexture.mock.calls.map( c => c[0] );
    const created_fbos = gl.createFramebuffer.mock.calls.length;
    const targets = ls.cascadeTargets( 0 );
    const bound_fbo = glenv.webgl2_device.framebufferFor( targets );
    const attached = targets.depth_stencil.texture.handle;
    expect( gl.createFramebuffer.mock.calls.length ).toBe( created_fbos );
    expect( deleted_fbos ).not.toContain( bound_fbo );
    expect( deleted_textures ).not.toContain( attached );
    expect( ls.shadow_map_gpu_texture.handle ).toBe( attached );

    // 作ったテクスチャは生きている 1 枚を、FBO はそのレイヤー数を残してすべて消してある
    expect( gl.createTexture.mock.calls.length - gl.deleteTexture.mock.calls.length ).toBe( 1 );
    expect( gl.createFramebuffer.mock.calls.length - gl.deleteFramebuffer.mock.calls.length ).toBe( LightShadow.CASCADE_COUNT );

    ls.setResolution( 1024 );
    expect( ls.resolution ).toBe( 1024 );
    expect( ls.params_revision ).toBeGreaterThan( r0 );
    ls.dispose();
} );


test.each( [
    [ "the previous resolution is restored", false ],
    [ "restoring the previous resolution also fails", true ],
] )( "a failed resolution change makes the shadow dirty state require a bake when %s", ( _label, fail_restore ) => {
    const glenv = makeGLEnv();
    const gl = glenv.context;
    const ls = new LightShadow( glenv, 2048 );
    allocate( ls );
    const state = new ShadowDirtyState();
    const view = makeIdentityView();
    const dir = new Float64Array( [ 0, 0, -1 ] );
    const check = () => state.checkAndUpdate( view, 1.0, 100.0, 60, 800, 600, dir, ls.params_revision, 0 );
    expect( check() ).toBe( true );
    expect( check() ).toBe( false );

    // 作り直しも 2048 に戻すのも、テクスチャを作り直してカスケードを消すので、焼いた内容は残らない
    gl.checkFramebufferStatus.mockImplementation( () => lastTextureWidth( gl ) > 4096 ? 0 : gl.FRAMEBUFFER_COMPLETE );
    if ( fail_restore ) {
        const create_texture = gl.createTexture.getMockImplementation();
        let created = false;
        gl.createTexture.mockImplementation( () => {
            if ( created ) return null;
            created = true;
            return create_texture();
        } );
    }
    expect( () => ls.setResolution( 8192 ) ).toThrow();

    expect( check() ).toBe( true );
    ls.dispose();
} );


test.each( [
    [ "createFramebuffer returns null", gl => gl.createFramebuffer.mockImplementation( () => null ) ],
    [ "the framebuffer is incomplete",  gl => gl.checkFramebufferStatus.mockImplementation( () => 0 ) ],
] )( "the first use of the map deletes the texture it created and throws when %s", ( _label, breakFramebuffer ) => {
    const glenv = makeGLEnv();
    const gl = glenv.context;
    breakFramebuffer( gl );

    const ls = new LightShadow( glenv, 2048 );
    expect( gl.createTexture ).not.toHaveBeenCalled();
    expect( () => ls.shadow_map_gpu_texture ).toThrow( "framebuffer" );
    expect( gl.createTexture ).toHaveBeenCalledTimes( 1 );
    expect( gl.deleteTexture.mock.calls.map( c => c[0] ) ).toEqual( [ gl.createTexture.mock.results[0].value ] );
} );


test( "a failed restore after a failed resolution change throws the original error and reallocates on the next update", () => {
    const glenv = makeGLEnv();
    const gl = glenv.context;
    const ls = new LightShadow( glenv, 2048 );
    allocate( ls );

    gl.checkFramebufferStatus.mockImplementation( () => lastTextureWidth( gl ) > 4096 ? 0 : gl.FRAMEBUFFER_COMPLETE );
    const create_texture = gl.createTexture.getMockImplementation();
    let fail_texture = false;
    gl.createTexture.mockImplementation( () => {
        if ( fail_texture ) return null;
        fail_texture = true;   // 8192 は作れて FBO で失敗し、2048 に戻すときはテクスチャが作れない
        return create_texture();
    } );

    let thrown;
    try { ls.setResolution( 8192 ); } catch ( error ) { thrown = error; }
    expect( thrown ).toBeInstanceOf( Error );
    expect( thrown.message ).toContain( "framebuffer is incomplete" );
    expect( ls.resolution ).toBe( 2048 );

    gl.createTexture.mockImplementation( create_texture );
    allocate( ls );
    expect( ls.enabled ).toBe( true );
    expect( lastTextureWidth( gl ) ).toBe( 2048 );
    expect( gl.deleteTexture.mock.calls.map( c => c[0] ) ).not.toContain( ls.shadow_map_gpu_texture.handle );
    const created_fbos = gl.createFramebuffer.mock.calls.length;
    const bound_fbo = glenv.webgl2_device.framebufferFor( ls.cascadeTargets( 0 ) );
    expect( gl.createFramebuffer.mock.calls.length ).toBe( created_fbos );
    expect( gl.deleteFramebuffer.mock.calls.map( c => c[0] ) ).not.toContain( bound_fbo );
    ls.dispose();
} );


test.each( [
    [ "setPcfKernel",     2,          "LightShadow.setPcfKernel: invalid pcf_kernel: 2" ],
    [ "setShadowDebug",   2,          "LightShadow.setShadowDebug: invalid shadow_debug: 2" ],
    [ "setShadowDebug",   "cascades", "LightShadow.setShadowDebug: invalid shadow_debug: cascades" ],
    [ "setQualityPreset", "ultra",    "LightShadow.setQualityPreset: unknown quality preset: ultra" ],
] )( "%s throws on the invalid value %p", ( setter, value, message ) => {
    const glenv = makeGLEnv();
    const ls = new LightShadow( glenv, 2048 );
    expect( () => ls[setter]( value ) ).toThrow( message );
    expect( ls.resolution ).toBe( 2048 );
    expect( glenv.context.createTexture ).not.toHaveBeenCalled();
    ls.dispose();
} );


test( "a resolution above MAX_TEXTURE_SIZE keeps the given value and sizes the texel to the limit", () => {
    const glenv = makeGLEnv( 4096 );
    const ls = new LightShadow( glenv, 2048 );
    const r = ls.params_revision;

    ls.setResolution( 8192 );
    expect( ls.resolution ).toBe( 8192 );
    expect( ls.texel_size ).toBe( 1 / 4096 );
    expect( ls.params_revision ).toBeGreaterThan( r );

    // 確保する大きさが変わらない値では焼き直さない
    const r1 = ls.params_revision;
    ls.setResolution( 16384 );
    expect( ls.resolution ).toBe( 16384 );
    expect( ls.params_revision ).toBe( r1 );
    ls.dispose();
} );


test( "LightShadow.CASCADE_COUNT rejects assignment at runtime", () => {
    const cascade_count = LightShadow.CASCADE_COUNT;
    const written = Reflect.set( LightShadow, "CASCADE_COUNT", 8 );
    if ( written ) {
        Reflect.set( LightShadow, "CASCADE_COUNT", cascade_count );
    }
    expect( written ).toBe( false );
} );


test( "LightShadow has four cascades", () => {
    const glenv = makeGLEnv();
    const ls = new LightShadow( glenv );
    ls.setEnabled( true );  // default is OFF (opt-in); enable for the logic under test
    expect( ls.cascade_count ).toBe( 4 );
    expect( LightShadow.CASCADE_COUNT ).toBe( 4 );
    expect( ls.gocs_to_shadow_matrices.length ).toBe( 16 * 4 );
    expect( ls.cascade_split_distances.length ).toBe( 4 );
    expect( ls.cascade_light_view_proj_matrices.length ).toBe( 16 * 4 );
    ls.dispose();
} );


// ──────────────────────────────────────────────
// 2. Practical Split Scheme
// ──────────────────────────────────────────────

test( "the cascade splits start after near and end at far", () => {
    const glenv = makeGLEnv();
    const ls = new LightShadow( glenv );
    ls.setEnabled( true );  // default is OFF (opt-in); enable for the logic under test

    const view = makeIdentityView();
    const proj = makePerspective( 60, 16 / 9, 1.0, 1.0e7 );
    const lightDir = new Float64Array( [ 0, 0, -1 ] );

    // far クランプを無効化 (far より大きく) して、分割が far まで届くことを検証する
    ls.setMaxShadowDistance( 1.0e9 );
    ls.update( view, proj, 1.0, 1.0e7, lightDir );

    // 最後のスプリットは far に一致しているべき
    expect( ls.cascade_split_distances[ 3 ] ).toBeCloseTo( 1.0e7, 0 );
    // 最初のスプリットは near より大きく、かつ small (Practical で 0.85 λ なら ~10^1 オーダ)
    expect( ls.cascade_split_distances[ 0 ] ).toBeGreaterThan( 1.0 );
    expect( ls.cascade_split_distances[ 0 ] ).toBeLessThan( ls.cascade_split_distances[ 1 ] );

    ls.dispose();
} );


test( "max_shadow_distance clamps the far split", () => {
    const glenv = makeGLEnv();
    const ls = new LightShadow( glenv );
    ls.setEnabled( true );  // default is OFF (opt-in); enable for the logic under test
    const view = makeIdentityView();
    const proj = makePerspective( 60, 16 / 9, 1.0, 1.0e7 );

    // far(1e7) より小さい最大距離を設定 → 最遠カスケードはそこにクランプされる
    ls.setMaxShadowDistance( 3000.0 );
    ls.update( view, proj, 1.0, 1.0e7, new Float64Array( [ 0, 0, -1 ] ) );

    expect( ls.max_shadow_distance ).toBe( 3000.0 );
    expect( ls.cascade_split_distances[ 3 ] ).toBeCloseTo( 3000.0, 0 );
    // 分割は単調増加を維持し、最遠が far(1e7) には届かない
    expect( ls.cascade_split_distances[ 3 ] ).toBeLessThan( 1.0e7 );
    expect( ls.cascade_split_distances[ 0 ] ).toBeLessThan( ls.cascade_split_distances[ 3 ] );

    ls.dispose();
} );


test( "the cascade splits increase monotonically", () => {
    const glenv = makeGLEnv();
    const ls = new LightShadow( glenv );
    ls.setEnabled( true );  // default is OFF (opt-in); enable for the logic under test
    const view = makeIdentityView();
    const proj = makePerspective( 60, 1.0, 1.0, 1.0e9 );
    ls.update( view, proj, 1.0, 1.0e9, new Float64Array( [ 0, 0, -1 ] ) );

    for ( let i = 1; i < 4; ++i ) {
        expect( ls.cascade_split_distances[ i ] )
            .toBeGreaterThan( ls.cascade_split_distances[ i - 1 ] );
    }
    ls.dispose();
} );


test.each( [
    [ "setSplitLambda",    ls => ls.setSplitLambda( NaN ),    ls => ls.split_lambda ],
    [ "setCascadeOverlap", ls => ls.setCascadeOverlap( NaN ), ls => ls.cascade_overlap ],
] )( "%s(NaN) keeps NaN in the getter and builds the cascades with the default value", ( _name, set, get ) => {
    const run = ls => {
        ls.setEnabled( true );
        ls.update( makeIdentityView(), makePerspective( 60, 1.0, 1.0, 1.0e4 ), 1.0, 1.0e4, new Float64Array( [ 0.3, -0.2, -1 ] ) );
        return [ Array.from( ls.cascade_split_distances ), Array.from( ls.gocs_to_shadow_matrices ) ];
    };
    const ls = new LightShadow( makeGLEnv() );
    set( ls );
    const [ splits, matrices ] = run( ls );
    const [ default_splits, default_matrices ] = run( new LightShadow( makeGLEnv() ) );

    expect( get( ls ) ).toBeNaN();
    expect( matrices.every( Number.isFinite ) ).toBe( true );
    expect( splits ).toEqual( default_splits );
    expect( matrices ).toEqual( default_matrices );

    ls.dispose();
} );


test( "setCascadeOverlap(Number.MAX_VALUE) keeps the value in the getter and still builds finite cascades", () => {
    const ls = new LightShadow( makeGLEnv() );
    ls.setCascadeOverlap( Number.MAX_VALUE );
    ls.setEnabled( true );
    ls.update( makeIdentityView(), makePerspective( 60, 1.0, 1.0, 1.0e4 ), 1.0, 1.0e4, new Float64Array( [ 0.3, -0.2, -1 ] ) );

    expect( ls.cascade_overlap ).toBe( Number.MAX_VALUE );
    expect( Array.from( ls.cascade_split_distances ).every( Number.isFinite ) ).toBe( true );
    expect( Array.from( ls.gocs_to_shadow_matrices ).every( Number.isFinite ) ).toBe( true );
    expect( Array.from( ls.cascade_light_view_proj_matrices ).every( Number.isFinite ) ).toBe( true );

    ls.dispose();
} );


// ---- 描画に渡す値 ----

/** update() が warning を出す先。受け取ったログを並べる */
function makeLogSink()
{
    return { logged: [], log( error ) { this.logged.push( error ); } };
}

function updateWide( ls, viewer )
{
    ls.update( makeIdentityView(), makePerspective( 60, 1.0, 1.0, 1.0e4 ), 1.0, 1.0e4, new Float64Array( [ 0.3, -0.2, -1 ] ), viewer );
}


test.each( [
    [ "with the cascades fitted to the visible depth", true ],
    [ "with the fixed cascades", false ],
] )( "the receivers end the shadows at max_shadow_distance %s", ( _name, fit ) => {
    const ls = new LightShadow( makeGLEnv() );
    ls.setEnabled( true );
    ls.setSceneDepthFit( fit );
    // 見えているものが最大距離より奥まであっても、影は最大距離で打ち切る
    ls.setSceneDepthRange( 50, 5000 );
    ls.setMaxShadowDistance( 700 );
    updateWide( ls );
    expect( ls.shadow_far ).toBe( 700 );
    ls.dispose();
} );


test( "the receivers end the shadows at the camera far when it is nearer than max_shadow_distance", () => {
    const ls = new LightShadow( makeGLEnv() );
    ls.setEnabled( true );
    ls.setMaxShadowDistance( Infinity );
    updateWide( ls );
    expect( ls.shadow_far ).toBe( 1.0e4 );
    ls.dispose();
} );


// 影キャスタを集める側は update() の前にも呼ぶので、保存値ではなくこの実効距離を使う
test.each( [
    [ "a finite distance nearer than the camera far", 700,      1.0e4, 700 ],
    [ "a finite distance beyond the camera far",      5.0e4,    1.0e4, 1.0e4 ],
    [ "Infinity",                                     Infinity, 1.0e4, 1.0e4 ],
    [ "NaN",                                          NaN,      1.0e4, LightShadow.DEFAULT_MAX_SHADOW_DISTANCE ],
    [ "-1",                                           -1,       1.0e4, 0 ],
    [ "-Infinity",                                    -Infinity, 1.0e4, 0 ],
    [ "-1e39, which is -Infinity in float32",         -1e39,    1.0e4, 0 ],
] )( "resolveShadowFar returns the drawn distance for %s", ( _label, max_distance, camera_far, expected ) => {
    const ls = new LightShadow( makeGLEnv() );
    ls.setEnabled( true );
    ls.setMaxShadowDistance( max_distance );

    // update() を呼ぶ前でも同じ値を返す
    expect( ls.resolveShadowFar( camera_far ) ).toBe( expected );
    updateWide( ls );
    expect( ls.resolveShadowFar( camera_far ) ).toBe( ls.shadow_far );
    ls.dispose();
} );


test( "setMaxShadowDistance(NaN) keeps NaN in the getter, ends the shadows at the default distance and warns", () => {
    const ls = new LightShadow( makeGLEnv() );
    const viewer = makeLogSink();
    ls.setEnabled( true );
    ls.setMaxShadowDistance( NaN );
    updateWide( ls, viewer );

    expect( ls.max_shadow_distance ).toBeNaN();
    expect( ls.shadow_far ).toBe( LightShadow.DEFAULT_MAX_SHADOW_DISTANCE );
    expect( ls.cascade_split_distances[3] ).toBeCloseTo( LightShadow.DEFAULT_MAX_SHADOW_DISTANCE, 0 );
    expect( viewer.logged.length ).toBe( 1 );
    expect( viewer.logged[0].code ).toBe( LogCode.INVALID_VALUE );
    expect( viewer.logged[0].feature ).toBe( "LightShadow.setMaxShadowDistance()" );
    ls.dispose();
} );


test.each( [
    [ "setDepthBias",  "depth_bias",  "shader_depth_bias",  LightShadow.DEFAULT_DEPTH_BIAS,  ( ls, v ) => ls.setDepthBias( v ) ],
    [ "setNormalBias", "normal_bias", "shader_normal_bias", LightShadow.DEFAULT_NORMAL_BIAS, ( ls, v ) => ls.setNormalBias( v ) ],
    [ "setNormalOffsetMax", "normal_offset_max", "shader_normal_offset_max", LightShadow.DEFAULT_NORMAL_OFFSET_MAX, ( ls, v ) => ls.setNormalOffsetMax( v ) ],
] )( "%s(NaN) keeps NaN in the getter, passes the default to the shader and warns once", ( _name, getter, shader, fallback, set ) => {
    const ls = new LightShadow( makeGLEnv() );
    const viewer = makeLogSink();
    ls.setEnabled( true );
    set( ls, NaN );
    updateWide( ls, viewer );
    updateWide( ls, viewer );

    expect( ls[getter] ).toBeNaN();
    expect( ls[shader] ).toBe( fallback );
    expect( viewer.logged.length ).toBe( 1 );
    expect( viewer.logged[0].code ).toBe( LogCode.INVALID_VALUE );
    expect( viewer.logged[0].level ).toBe( LogLevel.WARNING );
    expect( viewer.logged[0].target ).toBe( ls );
    expect( viewer.logged[0].feature ).toBe( "LightShadow." + _name + "()" );
    ls.dispose();
} );


test( "a depth bias that overflows float32 passes the default to the shader", () => {
    const ls = new LightShadow( makeGLEnv() );
    ls.setEnabled( true );
    // float32 の最大値は約 3.4e38。1e39 は fround で Infinity になる
    ls.setDepthBias( 1e39 );
    updateWide( ls );
    expect( ls.depth_bias ).toBe( 1e39 );
    expect( ls.shader_depth_bias ).toBe( LightShadow.DEFAULT_DEPTH_BIAS );
    ls.dispose();
} );


test.each( [ -Infinity, Infinity, 1e39 ] )( "setNormalOffsetMax(%s) keeps the value in the getter, passes the default to the shader and warns once", ( value ) => {
    const ls = new LightShadow( makeGLEnv() );
    const viewer = makeLogSink();
    ls.setEnabled( true );
    ls.setNormalOffsetMax( value );
    updateWide( ls, viewer );
    updateWide( ls, viewer );
    expect( ls.normal_offset_max ).toBe( value );
    expect( ls.shader_normal_offset_max ).toBe( LightShadow.DEFAULT_NORMAL_OFFSET_MAX );
    expect( viewer.logged.length ).toBe( 1 );
    expect( viewer.logged[0].code ).toBe( LogCode.INVALID_VALUE );
    ls.dispose();
} );


test( "a finite normal_offset_max, negative included, reaches the shader as given", () => {
    const ls = new LightShadow( makeGLEnv() );
    const viewer = makeLogSink();
    ls.setEnabled( true );
    for ( const value of [ 0.5, 0, -0.25 ] ) {
        ls.setNormalOffsetMax( value );
        updateWide( ls, viewer );
        expect( ls.shader_normal_offset_max ).toBe( value );
    }
    expect( viewer.logged.length ).toBe( 0 );
    ls.dispose();
} );


test( "a bias that was fixed and broken again warns again", () => {
    const ls = new LightShadow( makeGLEnv() );
    const viewer = makeLogSink();
    ls.setEnabled( true );
    ls.setDepthBias( NaN );
    updateWide( ls, viewer );
    ls.setDepthBias( 0.07 );
    updateWide( ls, viewer );
    expect( ls.shader_depth_bias ).toBe( 0.07 );
    ls.setDepthBias( NaN );
    updateWide( ls, viewer );
    expect( viewer.logged.length ).toBe( 2 );
    ls.dispose();
} );


test( "the practical split scheme with lambda 0.85 matches the formula", () => {
    // λ=0.85 で near=1, far=10000. N=4:
    //   splits[1] (p=0.25): logSplit = 10,    uniformSplit = 2500.75 → 0.85*10 + 0.15*2500.75 ≈ 383.61
    //   splits[2] (p=0.50): logSplit = 100,   uniformSplit = 5000.5  → 0.85*100 + 0.15*5000.5 ≈ 835.08
    //   splits[3] (p=0.75): logSplit = 1000,  uniformSplit = 7500.25 → 0.85*1000 + 0.15*7500.25 ≈ 1975.04
    const glenv = makeGLEnv();
    const ls = new LightShadow( glenv );
    ls.setEnabled( true );  // default is OFF (opt-in); enable for the logic under test
    const view = makeIdentityView();
    const near = 1.0;
    const far = 10000.0;
    const lambda = 0.85;
    // far クランプを無効化して formula 通りの分割になることを検証
    ls.setMaxShadowDistance( far );
    ls.update( view, proj_(near, far), near, far, new Float64Array( [ 0, 0, -1 ] ) );

    for ( let i = 0; i < 4; ++i ) {
        const p = ( i + 1 ) / 4;
        const logS = near * Math.pow( far / near, p );
        const uniS = near + ( far - near ) * p;
        const exp  = lambda * logS + ( 1 - lambda ) * uniS;
        expect( ls.cascade_split_distances[ i ] ).toBeCloseTo( exp, 1 );
    }
    ls.dispose();

    function proj_( n, f ) {
        return makePerspective( 60, 1.0, n, f );
    }
} );


// ──────────────────────────────────────────────
// 3. ライト行列の妥当性 (GOCS → shadow [0,1]^3)
// ──────────────────────────────────────────────

test( "gocs_to_shadow_matrices map a point at the middle depth of each cascade into the unit cube", () => {
    // 各カスケードの中央 view depth に位置する world 点 (= view 軸上の点) は、
    // 対応するカスケードの shadow 行列で [0,1]^3 に収まるはず。
    const glenv = makeGLEnv();
    const ls = new LightShadow( glenv );
    ls.setEnabled( true );  // default is OFF (opt-in); enable for the logic under test
    const view = makeIdentityView();
    const near = 1.0;
    const far = 100.0;
    const proj = makePerspective( 60, 1.0, near, far );
    ls.update( view, proj, near, far, new Float64Array( [ 0, 0, -1 ] ) );

    for ( let layer = 0; layer < 4; ++layer ) {
        // カスケード i の near = splits[i]、far = splits[i+1]。
        // splits[i] は cascade_split_distances[i-1] (i=0 は near 自体)
        const cNear = layer === 0 ? near : ls.cascade_split_distances[ layer - 1 ];
        const cFar = ls.cascade_split_distances[ layer ];
        const z = -( cNear + cFar ) * 0.5;       // 中央 (view space; world も identity 視点)

        const M = ls.gocs_to_shadow_matrices.subarray( layer * 16, layer * 16 + 16 );
        const sx = ( M[ 0 ] * 0 + M[ 4 ] * 0 + M[ 8 ] * z + M[ 12 ] ) /
                   ( M[ 3 ] * 0 + M[ 7 ] * 0 + M[ 11 ] * z + M[ 15 ] );
        const sy = ( M[ 1 ] * 0 + M[ 5 ] * 0 + M[ 9 ] * z + M[ 13 ] ) /
                   ( M[ 3 ] * 0 + M[ 7 ] * 0 + M[ 11 ] * z + M[ 15 ] );
        const sz = ( M[ 2 ] * 0 + M[ 6 ] * 0 + M[ 10 ] * z + M[ 14 ] ) /
                   ( M[ 3 ] * 0 + M[ 7 ] * 0 + M[ 11 ] * z + M[ 15 ] );

        // 中心軸上の点は light view 空間で XY 中央付近に来るので [0,1] 内に余裕で収まる
        expect( sx ).toBeGreaterThanOrEqual( 0.0 );
        expect( sx ).toBeLessThanOrEqual( 1.0 );
        expect( sy ).toBeGreaterThanOrEqual( 0.0 );
        expect( sy ).toBeLessThanOrEqual( 1.0 );
        // Z は overlap マージンを考慮
        expect( sz ).toBeGreaterThanOrEqual( -0.1 );
        expect( sz ).toBeLessThanOrEqual( 1.1 );
    }
    ls.dispose();
} );


test( "getCascadeLightViewProj returns gocs_to_shadow_matrices without the texture space bias", () => {
    // gocsToShadow = bias * lightViewProj。bias⁻¹ を適用したら lightViewProj が得られる。
    const glenv = makeGLEnv();
    const ls = new LightShadow( glenv );
    ls.setEnabled( true );  // default is OFF (opt-in); enable for the logic under test
    const view = makeIdentityView();
    const proj = makePerspective( 60, 1.0, 1.0, 1000.0 );
    ls.update( view, proj, 1.0, 1000.0, new Float64Array( [ 0, 0, -1 ] ) );

    const dst = GeoMath.createMatrix();
    ls.getCascadeLightViewProj( 0, dst );

    // 任意点を VP で clip → bias → tex space に揃え、gocsToShadow と一致するか
    const p = [ 0, 0, -10 ];
    const cx = dst[ 0 ] * p[ 0 ] + dst[ 4 ] * p[ 1 ] + dst[ 8 ] * p[ 2 ] + dst[ 12 ];
    const cy = dst[ 1 ] * p[ 0 ] + dst[ 5 ] * p[ 1 ] + dst[ 9 ] * p[ 2 ] + dst[ 13 ];
    const cz = dst[ 2 ] * p[ 0 ] + dst[ 6 ] * p[ 1 ] + dst[ 10 ] * p[ 2 ] + dst[ 14 ];
    const cw = dst[ 3 ] * p[ 0 ] + dst[ 7 ] * p[ 1 ] + dst[ 11 ] * p[ 2 ] + dst[ 15 ];
    // bias を手動で適用
    const expSx = cx / cw * 0.5 + 0.5;
    const expSy = cy / cw * 0.5 + 0.5;
    const expSz = cz / cw * 0.5 + 0.5;

    const M = ls.gocs_to_shadow_matrices;
    const sx = ( M[ 0 ] * p[ 0 ] + M[ 4 ] * p[ 1 ] + M[ 8 ] * p[ 2 ] + M[ 12 ] ) /
               ( M[ 3 ] * p[ 0 ] + M[ 7 ] * p[ 1 ] + M[ 11 ] * p[ 2 ] + M[ 15 ] );
    const sy = ( M[ 1 ] * p[ 0 ] + M[ 5 ] * p[ 1 ] + M[ 9 ] * p[ 2 ] + M[ 13 ] ) /
               ( M[ 3 ] * p[ 0 ] + M[ 7 ] * p[ 1 ] + M[ 11 ] * p[ 2 ] + M[ 15 ] );
    const sz = ( M[ 2 ] * p[ 0 ] + M[ 6 ] * p[ 1 ] + M[ 10 ] * p[ 2 ] + M[ 14 ] ) /
               ( M[ 3 ] * p[ 0 ] + M[ 7 ] * p[ 1 ] + M[ 11 ] * p[ 2 ] + M[ 15 ] );

    expect( sx ).toBeCloseTo( expSx, 4 );
    expect( sy ).toBeCloseTo( expSy, 4 );
    expect( sz ).toBeCloseTo( expSz, 4 );

    ls.dispose();
} );


// 行列 M (column-major) を点 p に適用して透視除算した xyz
function applyMatrix( M, p ) {
    const w = M[ 3 ] * p[ 0 ] + M[ 7 ] * p[ 1 ] + M[ 11 ] * p[ 2 ] + M[ 15 ];
    return [ 0, 1, 2 ].map( i => ( M[ i ] * p[ 0 ] + M[ 4 + i ] * p[ 1 ] + M[ 8 + i ] * p[ 2 ] + M[ 12 + i ] ) / w );
}


test( "view-to-shadow matrices keep the precision that gocs_to_shadow_matrices lose", () => {
    // 受光シェーダは位置を view 空間で渡す。地球半径オーダーの GOCS 位置を fp32 行列に
    // 通すと丸めで数 texel ずれるが、view→shadow 行列は f64 で合成してから fp32 に落とす
    // ので、view 空間の点に適用した結果は f64 の参照と一致するはず。
    const glenv = makeGLEnv();
    const ls = new LightShadow( glenv );
    ls.setEnabled( true );
    const near = 1.0, far = 100.0;
    const proj = makePerspective( 60, 1.0, near, far );

    // カメラを GOCS 原点から地球半径だけ離す (view_to_gocs は平行移動のみ)
    const T = [ 6378137.0, 0.0, 0.0 ];
    const view_to_gocs = GeoMath.setIdentity( GeoMath.createMatrix() );
    view_to_gocs[ 12 ] = T[ 0 ]; view_to_gocs[ 13 ] = T[ 1 ]; view_to_gocs[ 14 ] = T[ 2 ];
    const view = GeoMath.inverse_A( view_to_gocs, GeoMath.createMatrix() );
    ls.update( view, proj, near, far, new Float64Array( [ 0, 0, -1 ] ) );

    // カスケード 0 内の点 (view 空間) とその GOCS 位置
    const p_view = [ 0.7, -0.4, -3.0 ];
    const p_gocs = [ p_view[ 0 ] + T[ 0 ], p_view[ 1 ] + T[ 1 ], p_view[ 2 ] + T[ 2 ] ];

    // f64 参照: 公開の行列は全て Float32Array なので、f64 原本 (private) を直接読む
    const expected = applyMatrix( ls._gocsToShadow64[ 0 ], p_gocs );

    const view_to_shadow = ls.computeViewToShadowMatrices( view_to_gocs, new Float32Array( 64 ) );
    const via_view = applyMatrix( view_to_shadow.subarray( 0, 16 ), p_view );
    const via_gocs = applyMatrix( ls.gocs_to_shadow_matrices.subarray( 0, 16 ), p_gocs );

    const err = ( a ) => Math.max( ...a.map( ( v, i ) => Math.abs( v - expected[ i ] ) ) );
    expect( err( via_view ) ).toBeLessThan( 1.0e-5 );
    // fp32 の GOCS→shadow 行列は平行移動成分の丸めだけで 1e-3 (2 texel @2048) を超える
    expect( err( via_gocs ) ).toBeGreaterThan( 1.0e-3 );

    ls.dispose();
} );


test( "normal_offset_max has a default and bumps params_revision only when it changes", () => {
    const glenv = makeGLEnv();
    const ls = new LightShadow( glenv );
    expect( ls.normal_offset_max ).toBe( LightShadow.DEFAULT_NORMAL_OFFSET_MAX );

    const r0 = ls.params_revision;
    ls.setNormalOffsetMax( 0.5 );
    expect( ls.normal_offset_max ).toBe( 0.5 );
    expect( ls.params_revision ).toBe( r0 + 1 );
    const r1 = ls.params_revision;
    ls.setNormalOffsetMax( ls.normal_offset_max );
    expect( ls.params_revision ).toBe( r1 );

    ls.dispose();
} );


test( "the cascade depth world size is the depth range of the light projection", () => {
    const ls = new LightShadow( makeGLEnv() );
    ls.setEnabled( true );
    const pose = makeTokyoPose( 40, 45 );
    ls.update( pose.view, pose.proj, TOKYO_NEAR, TOKYO_FAR, pose.light_dir );
    for ( let i = 0; i < LightShadow.CASCADE_COUNT; ++i ) {
        // 正射影の深度の行 (M の第 3 行) の長さは 2 / (far - near)。ビューの回転は長さを変えない
        const M = ls.getCascadeLightViewProj( i, GeoMath.createMatrix() );
        const range = 2.0 / Math.hypot( M[2], M[6], M[10] );
        expect( ls.cascade_depth_world_sizes[i] ).toBeCloseTo( range, 2 );
        expect( ls.cascade_depth_world_sizes[i] ).toBeGreaterThan( 0 );
    }
    ls.dispose();
} );


test( "a zero-length light direction falls back to the default direction", () => {
    const glenv = makeGLEnv();
    const ls = new LightShadow( glenv );
    ls.setEnabled( true );  // default is OFF (opt-in); enable for the logic under test
    const view = makeIdentityView();
    const proj = makePerspective( 60, 1.0, 1.0, 100.0 );

    // 零ベクトル: fallback で (0, 0, -1) になり、NaN 等を出さないこと
    expect( () =>
        ls.update( view, proj, 1.0, 100.0, new Float64Array( [ 0, 0, 0 ] ) )
    ).not.toThrow();

    // 結果に NaN がないこと
    for ( let i = 0; i < ls.gocs_to_shadow_matrices.length; ++i ) {
        expect( Number.isFinite( ls.gocs_to_shadow_matrices[ i ] ) ).toBe( true );
    }
    ls.dispose();
} );


test( "a light direction parallel to the default up vector uses the fallback up vector", () => {
    // ライト方向が +Z のとき、デフォルトの up=+Z と平行になる。
    // 内部で代替 up=+X にフォールバックして NaN を回避するはず。
    const glenv = makeGLEnv();
    const ls = new LightShadow( glenv );
    ls.setEnabled( true );  // default is OFF (opt-in); enable for the logic under test
    const view = makeIdentityView();
    const proj = makePerspective( 60, 1.0, 1.0, 100.0 );

    ls.update( view, proj, 1.0, 100.0, new Float64Array( [ 0, 0, 1 ] ) );

    for ( let i = 0; i < ls.gocs_to_shadow_matrices.length; ++i ) {
        expect( Number.isFinite( ls.gocs_to_shadow_matrices[ i ] ) ).toBe( true );
    }
    ls.dispose();
} );


// ──────────────────────────────────────────────
// 5. シャドウパス state 操作
// ──────────────────────────────────────────────

test( "cascadeTargets attaches the layer of the given cascade", () => {
    const glenv = makeGLEnv();
    const gl = glenv.context;
    const ls = new LightShadow( glenv );
    ls.setEnabled( true );  // default is OFF (opt-in); enable for the logic under test

    const targets = ls.cascadeTargets( 2 );
    expect( ls.cascadeTargets( 2 ) ).toBe( targets );
    expect( targets.depth_stencil.layer ).toBe( 2 );

    // 引数: ( target, attachment, texture, level, layer )
    const handle = ls.shadow_map_gpu_texture.handle;
    const calls = gl.framebufferTextureLayer.mock.calls;
    expect( calls.map( c => c[ 4 ] ) ).toEqual( [ 0, 1, 2, 3 ] );
    for ( const call of calls ) {
        expect( call[ 0 ] ).toBe( gl.FRAMEBUFFER );
        expect( call[ 1 ] ).toBe( gl.DEPTH_ATTACHMENT );
        expect( call[ 2 ] ).toBe( handle );
        expect( call[ 3 ] ).toBe( 0 );
    }

    ls.dispose();
} );


test( "cascadeTargets throws on an out-of-range layer index", () => {
    const glenv = makeGLEnv();
    const ls = new LightShadow( glenv );
    ls.setEnabled( true );  // default is OFF (opt-in); enable for the logic under test
    expect( () => ls.cascadeTargets( -1 ) ).toThrow( RangeError );
    expect( () => ls.cascadeTargets( 4 ) ).toThrow( RangeError );
    ls.dispose();
} );


test( "the caster state disables color writes, writes depth with LEQUAL and does not cull faces", () => {
    const glenv = makeGLEnv();
    const gl = glenv.context;
    const render_state = glenv.webgl2_device.render_state;
    render_state.invalidate();

    render_state.apply( LightShadow.CASTER_STATE );

    expect( gl.colorMask ).toHaveBeenLastCalledWith( false, false, false, false );
    expect( gl.enable ).toHaveBeenCalledWith( gl.DEPTH_TEST );
    expect( gl.depthMask ).toHaveBeenLastCalledWith( true );
    expect( gl.depthFunc ).toHaveBeenLastCalledWith( gl.LEQUAL );
    // フェースカリングは無効化されている (開いた片面メッシュでも深度を焼くため)
    expect( gl.disable ).toHaveBeenCalledWith( gl.CULL_FACE );
    expect( gl.enable ).not.toHaveBeenCalledWith( gl.CULL_FACE );
} );


test( "the caster pass has only a DEPTH32F attachment and clears it to 1.0", () => {
    const pass = LightShadow.CASTER_PASS;
    expect( pass.color ).toEqual( [] );
    expect( pass.depth_stencil.format ).toBe( TextureFormat.Format.DEPTH32F );
    expect( pass.clears_depth ).toBe( true );
    expect( pass.depth_stencil.depth_clear_value ).toBe( 1.0 );
} );


test( "making the map and clearAllCascades clear every layer once with depth 1.0 whatever clear depth it found", () => {
    const glenv = makeGLEnv();
    const gl = glenv.context;
    const ls = new LightShadow( glenv );
    ls.setEnabled( true );

    // clearDepth と clear の呼び出し順を、そのときバインドしている FBO と 1 本の列にする
    let sequence = [];
    let bound = null;
    gl.bindFramebuffer.mockImplementation( ( _target, fbo ) => { bound = fbo; } );
    gl.clearDepth.mockImplementation( ( v ) => { sequence.push( [ "clearDepth", v ] ); } );
    gl.clear.mockImplementation( ( mask ) => { sequence.push( [ "clear", mask, bound ] ); } );

    const expectEveryLayerCleared = () => {
        const layer_fbos = [ 0, 1, 2, 3 ].map( i => glenv.webgl2_device.framebufferFor( ls.cascadeTargets( i ) ) );
        const clears = sequence.filter( ( [ name ] ) => name === "clear" );
        expect( clears ).toEqual( layer_fbos.map( fbo => [ "clear", gl.DEPTH_BUFFER_BIT, fbo ] ) );
        for ( let i = 0; i < sequence.length; ++i ) {
            if ( sequence[i][0] !== "clear" ) continue;
            const depth = sequence.slice( 0, i ).filter( ( [ name ] ) => name === "clearDepth" ).pop();
            expect( depth ).toEqual( [ "clearDepth", 1.0 ] );
        }
    };

    // 呼び出し側が消去深度を 1.0 以外にしていても
    gl.clearDepth( 0.5 );
    const texture = ls.shadow_map_gpu_texture;
    expectEveryLayerCleared();

    sequence = [];
    gl.clearDepth( 0.5 );
    ls.clearAllCascades();
    expectEveryLayerCleared();
    expect( ls.shadow_map_gpu_texture ).toBe( texture );

    ls.dispose();
} );


// ──────────────────────────────────────────────
// 6. dispose
// ──────────────────────────────────────────────

test( "dispose releases the GPU resources", () => {
    const glenv = makeGLEnv();
    const gl = glenv.context;
    const ls = new LightShadow( glenv );
    ls.setEnabled( true );  // default is OFF (opt-in); enable for the logic under test

    const texture = ls.shadow_map_gpu_texture;
    const layer_fbos = [ 0, 1, 2, 3 ].map( i => glenv.webgl2_device.framebufferFor( ls.cascadeTargets( i ) ) );
    expect( gl.deleteFramebuffer ).not.toHaveBeenCalled();
    expect( gl.deleteTexture ).not.toHaveBeenCalled();

    ls.dispose();

    expect( gl.deleteFramebuffer.mock.calls.map( c => c[0] ) ).toEqual( layer_fbos );
    expect( gl.deleteTexture.mock.calls.map( c => c[0] ) ).toEqual( [ texture.handle ] );
} );


// ──────────────────────────────────────────────
// 7. パラメータ世代カウンタ (再ベイクスキップ判定用)
// ──────────────────────────────────────────────

test( "params_revision bumps when a value changes", () => {
    const glenv = makeGLEnv();
    const ls = new LightShadow( glenv );

    const r0 = ls.params_revision;

    // 値が変わる設定 → 世代が進む
    ls.setEnabled( true );
    expect( ls.params_revision ).toBeGreaterThan( r0 );

    const r1 = ls.params_revision;
    ls.setDepthBias( 0.001 );
    expect( ls.params_revision ).toBeGreaterThan( r1 );

    const r2 = ls.params_revision;
    ls.setMaxShadowDistance( 5000.0 );
    expect( ls.params_revision ).toBeGreaterThan( r2 );

    ls.dispose();
} );


test( "params_revision bumps on every setter that changes a value", () => {
    const glenv = makeGLEnv();
    const ls = new LightShadow( glenv );
    const changes = {
        setSplitLambda:      () => ls.setSplitLambda( 0.5 ),
        setCascadeOverlap:   () => ls.setCascadeOverlap( 1.1 ),
        setNormalBias:       () => ls.setNormalBias( 1.0 ),
        setPcfKernel:        () => ls.setPcfKernel( 5 ),
        setSceneDepthFit:    () => ls.setSceneDepthFit( false ),
        setCascadeFadeStart: () => ls.setCascadeFadeStart( 0.5 ),
        setShadowDebug:      () => ls.setShadowDebug( LightShadow.ShadowDebug.CASCADE ),
    };
    for ( const [ name, change ] of Object.entries( changes ) ) {
        const r = ls.params_revision;
        change();
        expect( { name, bumped: ls.params_revision > r } ).toEqual( { name, bumped: true } );
    }
    ls.dispose();
} );


test( "params_revision stays the same when a setter is given the current value", () => {
    const glenv = makeGLEnv();
    const ls = new LightShadow( glenv );
    ls.setEnabled( true );

    const r = ls.params_revision;

    // 同じ値の再設定では世代が進まない (毎フレーム同値 set しても再ベイクさせない)
    ls.setEnabled( true );
    ls.setSplitLambda( ls.split_lambda );
    ls.setDepthBias( ls.depth_bias );
    ls.setNormalBias( ls.normal_bias );
    ls.setPcfKernel( ls.pcf_kernel );
    ls.setCascadeFadeStart( ls.cascade_fade_start );
    ls.setMaxShadowDistance( ls.max_shadow_distance );
    ls.setResolution( ls.resolution );
    expect( ls.params_revision ).toBe( r );

    ls.dispose();
} );


test( "params_revision bumps on a resolution change and a quality preset that changes values", () => {
    const glenv = makeGLEnv();
    const ls = new LightShadow( glenv );

    const r0 = ls.params_revision;
    ls.setResolution( 1024 );
    expect( ls.params_revision ).toBeGreaterThan( r0 );

    const r1 = ls.params_revision;
    ls.setQualityPreset( LightShadow.QualityPreset.HIGH );
    expect( ls.params_revision ).toBeGreaterThan( r1 );

    // 未定義プリセットは例外を投げ、世代も進まない
    const r2 = ls.params_revision;
    expect( () => ls.setQualityPreset( "unknown-preset" ) ).toThrow( "LightShadow.setQualityPreset: unknown quality preset: unknown-preset" );
    expect( ls.params_revision ).toBe( r2 );

    ls.dispose();
} );


test.each( [ "off", "low", "medium", "high" ] )( "applying the %s quality preset again leaves params_revision unchanged", preset => {
    const ls = new LightShadow( makeGLEnv() );
    ls.setQualityPreset( preset );

    const r = ls.params_revision;
    ls.setQualityPreset( preset );
    expect( ls.params_revision ).toBe( r );

    ls.dispose();
} );


test.each( [
    [ "enabled",            ls => ls.setEnabled( false ) ],
    [ "pcf_kernel",         ls => ls.setPcfKernel( 3 ) ],
    [ "cascade_fade_start", ls => ls.setCascadeFadeStart( 0.5 ) ],
    [ "normal_bias",        ls => ls.setNormalBias( 1.0 ) ],
] )( "a quality preset that changes only %s bumps params_revision", ( _name, change ) => {
    const ls = new LightShadow( makeGLEnv() );
    ls.setQualityPreset( LightShadow.QualityPreset.HIGH );
    change( ls );

    const r = ls.params_revision;
    ls.setQualityPreset( LightShadow.QualityPreset.HIGH );
    expect( ls.params_revision ).toBeGreaterThan( r );

    ls.dispose();
} );


// ──────────────────────────────────────────────
// 8. ピクセルシマリング抑制 (テクセルスナップ) の影響
// ──────────────────────────────────────────────

test( "a camera motion below one texel keeps the shadow matrix on the texel grid", () => {
    // 同じカスケードについて、メインカメラを 1 テクセル以下の量で動かしても
    // shadow 行列の変化はテクセルサイズに揃ったものになるはず。
    const glenv = makeGLEnv();
    const resolution = 2048;
    const ls = new LightShadow( glenv, resolution );
    ls.setEnabled( true );  // default is OFF (opt-in); enable for the logic under test

    const proj = makePerspective( 60, 1.0, 1.0, 1000.0 );
    const lightDir = new Float64Array( [ 0.0, 0.0, -1.0 ] );

    const view = makeIdentityView();
    ls.update( view, proj, 1.0, 1000.0, lightDir );
    const before = new Float32Array( ls.gocs_to_shadow_matrices );

    // 視点を「テクセルサイズ未満」だけ動かす
    // 同じ light VP space で 1 texel ≈ frustum 直径 / resolution。
    // ここでは epsilon = 1e-8 (テクセル幅より十分小さい) を入れる
    view[ 12 ] += 1.0e-8;
    ls.update( view, proj, 1.0, 1000.0, lightDir );
    const after = ls.gocs_to_shadow_matrices;

    // 行列差分は非常に小さいはず (テクセルスナップで丸めが効く)
    for ( let i = 0; i < before.length; ++i ) {
        expect( Math.abs( after[ i ] - before[ i ] ) ).toBeLessThan( 1.0e-3 );
    }
    ls.dispose();
} );


// ──────────────────────────────────────────────
// 9. 収集時のカスケード錐台 (焼いた状態を変えない計算)
// ──────────────────────────────────────────────

const GROUND_FOV_Y = 60;
const GROUND_ASPECT = 1.5;
const GROUND_NEAR = 1.0;
const GROUND_FAR = 5000.0;

// 地表近く (GOCS の原点から地球半径) で x 軸まわりに 60 度傾けたカメラ。GOCS の大きな座標で精度を確かめる
function makeGroundCamera( dx = 0 ) {
    const c = Math.cos( 60 * Math.PI / 180 );
    const s = Math.sin( 60 * Math.PI / 180 );
    const view_to_gocs = GeoMath.createMatrix( [
        1, 0, 0, 0,
        0, c, s, 0,
        0, -s, c, 0,
        1000 + dx, 2000, 6378137 + 100, 1,
    ] );
    const view = GeoMath.inverse_A( view_to_gocs, GeoMath.createMatrix() );
    const proj = makePerspective( GROUND_FOV_Y, GROUND_ASPECT, GROUND_NEAR, GROUND_FAR );
    return { view_to_gocs, view, proj };
}

const GROUND_LIGHT_DIR = new Float64Array( [ 0.3, -0.2, -1.0 ] );


test( "computeCascadeLightViewProjs equals the baked matrices and leaves the baked state alone", () => {
    const ls = new LightShadow( makeGLEnv() );
    ls.setEnabled( true );
    const { view, proj } = makeGroundCamera();

    const culling = ls.computeCascadeLightViewProjs( view, proj, GROUND_NEAR, GROUND_FAR, GROUND_LIGHT_DIR, new Float32Array( 64 ) );
    ls.update( view, proj, GROUND_NEAR, GROUND_FAR, GROUND_LIGHT_DIR );
    expect( Array.from( ls.cascade_light_view_proj_matrices ) ).toEqual( Array.from( culling ) );

    const baked = {
        light_vp:     Array.from( ls.cascade_light_view_proj_matrices ),
        to_shadow:    Array.from( ls.gocs_to_shadow_matrices ),
        splits:       Array.from( ls.cascade_split_distances ),
        texel_sizes:  Array.from( ls.cascade_texel_world_sizes ),
        light_dir:    Array.from( ls.light_direction ),
    };
    const moved = makeGroundCamera( 500 );
    const other = ls.computeCascadeLightViewProjs( moved.view, moved.proj, GROUND_NEAR, GROUND_FAR * 0.5, new Float64Array( [ 0, 1, -1 ] ), new Float32Array( 64 ) );
    expect( Array.from( other ) ).not.toEqual( baked.light_vp );
    expect( {
        light_vp:     Array.from( ls.cascade_light_view_proj_matrices ),
        to_shadow:    Array.from( ls.gocs_to_shadow_matrices ),
        splits:       Array.from( ls.cascade_split_distances ),
        texel_sizes:  Array.from( ls.cascade_texel_world_sizes ),
        light_dir:    Array.from( ls.light_direction ),
    } ).toEqual( baked );
    ls.dispose();
} );


test( "cascade view planes hold the camera sub-frustum, drop points beyond the far side and keep the light side", () => {
    const ls = new LightShadow( makeGLEnv() );
    ls.setEnabled( true );
    const { view_to_gocs, view, proj } = makeGroundCamera();
    const light_vp = ls.computeCascadeLightViewProjs( view, proj, GROUND_NEAR, GROUND_FAR, GROUND_LIGHT_DIR, new Float32Array( 64 ) );
    ls.update( view, proj, GROUND_NEAR, GROUND_FAR, GROUND_LIGHT_DIR );

    const views = CullViews.create();
    views.count = 1 + ls.cascade_count;
    for ( let i = 0; i < ls.cascade_count; ++i ) {
        CullViews.setCascadeView( views, 1 + i, light_vp, i * 16, view_to_gocs );
    }
    expect( Array.from( views.counts ) ).toEqual( [ 0, 5, 5, 5, 5 ] );

    // 光の進む向き (視点空間)
    const d = GROUND_LIGHT_DIR;
    const len = Math.hypot( d[0], d[1], d[2] );
    const lx = ( view[0] * d[0] + view[4] * d[1] + view[ 8] * d[2] ) / len;
    const ly = ( view[1] * d[0] + view[5] * d[1] + view[ 9] * d[2] ) / len;
    const lz = ( view[2] * d[0] + view[6] * d[1] + view[10] * d[2] ) / len;

    const tan = Math.tan( GROUND_FOV_Y * Math.PI / 360 );
    const nearest = ( v, x, y, z ) => {
        let m = Infinity;
        for ( let k = 0, o = views.offsets[v] * 4; k < views.counts[v]; ++k, o += 4 ) {
            m = Math.min( m, views.planes[o] * x + views.planes[o + 1] * y + views.planes[o + 2] * z + views.planes[o + 3] );
        }
        return m;
    };
    for ( let i = 0; i < ls.cascade_count; ++i ) {
        const near = ( i === 0 ) ? LightShadow.SHADOW_SPLIT_NEAR : ls.cascade_split_distances[i - 1];
        const far = ls.cascade_split_distances[i] * ls.cascade_overlap;
        let cx = 0, cy = 0, cz = 0, radius = 0;
        const corners = [];
        for ( const depth of [ near, far ] ) {
            for ( const sx of [ -1, 1 ] ) {
                for ( const sy of [ -1, 1 ] ) {
                    corners.push( [ sx * depth * tan * GROUND_ASPECT, sy * depth * tan, -depth ] );
                }
            }
        }
        for ( const [ x, y, z ] of corners ) {
            expect( nearest( 1 + i, x, y, z ) ).toBeGreaterThanOrEqual( 0 );
            cx += x / 8; cy += y / 8; cz += z / 8;
        }
        for ( const [ x, y, z ] of corners ) {
            radius = Math.max( radius, Math.hypot( x - cx, y - cy, z - cz ) );
        }
        // 箱の受光側の向こうは外、光源側は箱の外でも内 (光源側の面を持たない)
        const k = 10 * radius;
        expect( nearest( 1 + i, cx + lx * k, cy + ly * k, cz + lz * k ) ).toBeLessThan( -radius );
        expect( nearest( 1 + i, cx - lx * k, cy - ly * k, cz - lz * k ) ).toBeGreaterThan( 0 );
    }
    ls.dispose();
} );


// 視点空間を GOCS から z 軸まわりに 90 度回して (5, -3, 2) へずらした主カメラ。カスケードの平面は視点空間で作る
function rotatedViewToGocs()
{
    return GeoMath.createMatrix( [
        0, 1, 0, 0,
        -1, 0, 0, 0,
        0, 0, 1, 0,
        5, -3, 2, 1,
    ] );
}


/** GOCS の点 (x, y, z) が、カスケード 0 ({@link CASCADE_0}) から作ったビュー 1 に入るか */
function inCascade0( x, y, z )
{
    const view_to_gocs = rotatedViewToGocs();
    const views = CullViews.create();
    views.count = 2;
    CullViews.setCascadeView( views, 1, CASCADE_0, 0, view_to_gocs );
    const g = GeoMath.inverse_A( view_to_gocs, GeoMath.createMatrix() );
    const qx = g[0] * x + g[4] * y + g[ 8] * z + g[12];
    const qy = g[1] * x + g[5] * y + g[ 9] * z + g[13];
    const qz = g[2] * x + g[6] * y + g[10] * z + g[14];
    return ( CullViews.sphereMask( views, qx, qy, qz, 0 ) & 0b10 ) !== 0;
}


// CASCADE_0 は x, y ∈ [-10, 10]、z = 40 (光源側) から z = -5 (受光側) の箱
test( "cascade view planes drop points beyond each of the four sides of the light box one by one", () => {
    expect( inCascade0( 0, 0, 10 ) ).toBe( true );
    expect( inCascade0( 9, -9, 10 ) ).toBe( true );
    expect( [
        inCascade0( -11, 0, 10 ),
        inCascade0( 11, 0, 10 ),
        inCascade0( 0, -11, 10 ),
        inCascade0( 0, 11, 10 ),
    ] ).toEqual( [ false, false, false, false ] );
    // 受光側の向こうは外、光源側の向こうは内
    expect( inCascade0( 0, 0, -6 ) ).toBe( false );
    expect( inCascade0( 0, 0, 100 ) ).toBe( true );
} );


// 余白は light clip で NDC_MARGIN。CASCADE_0 の x の半幅 10 m では 10 × NDC_MARGIN = 1 cm
test( "cascade view planes keep a point just inside the NDC margin beyond the box and drop one just outside it", () => {
    const edge = 10 * ( 1 + ShadowCasterCulling.NDC_MARGIN );
    const slack = 10 * ShadowCasterCulling.NDC_MARGIN / 4;
    expect( [ inCascade0( -edge + slack, 0, 10 ), inCascade0( edge - slack, 0, 10 ), inCascade0( 0, -edge + slack, 10 ) ] ).toEqual( [ true, true, true ] );
    expect( [ inCascade0( -edge - slack, 0, 10 ), inCascade0( edge + slack, 0, 10 ), inCascade0( 0, -edge - slack, 10 ) ] ).toEqual( [ false, false, false ] );
    // 箱の外で余白の中の点 (x = -10.0075) を残す
    expect( -edge + slack ).toBeLessThan( -10 );
} );


// ──────────────────────────────────────────────
// 10. キャスタが焼く位置と受光側が引く位置の一致
// ──────────────────────────────────────────────

const TOKYO_NEAR = 1.0;
const TOKYO_FAR = 5000.0;

// 東京の地表から 3 m の高さで北を向き、60 度見下ろすカメラ。east_m だけ東へずらす
function makeTokyoCamera( east_m = 0 ) {
    const mlocs_to_gocs = new GeoPoint( 139.767, 35.681, 0 ).getMlocsToGocsMatrix( GeoMath.createMatrix() );
    const c = Math.cos( 60 * Math.PI / 180 );
    const s = Math.sin( 60 * Math.PI / 180 );
    const view_to_mlocs = GeoMath.createMatrix( [
        1, 0, 0, 0,
        0, s, c, 0,
        0, -c, s, 0,
        east_m, 0, 3, 1,
    ] );
    const view_to_gocs = GeoMath.mul_AA( mlocs_to_gocs, view_to_mlocs, GeoMath.createMatrix() );
    const view = GeoMath.inverse_A( view_to_gocs, GeoMath.createMatrix() );
    const proj = makePerspective( 60, 1.5, TOKYO_NEAR, TOKYO_FAR );
    // 太陽は南東の上空 (ライト → 物体の向きを MLOCS で与えて GOCS へ回す)
    const d = [ -0.4, 0.5, -1.0 ];
    const m = mlocs_to_gocs;
    const light_dir = new Float64Array( [ 0, 1, 2 ].map( i => m[i] * d[0] + m[4 + i] * d[1] + m[8 + i] * d[2] ) );
    return { mlocs_to_gocs, view_to_gocs, view, proj, light_dir };
}


/**
 * MLOCS (0.3, 5, 0) の地表に置いた物体の原点について、キャスタの深度パスが焼くテクセル位置と
 * 受光シェーダが引くテクセル位置の差 [dx, dy] (テクセル単位) を返す。
 * どちらも Viewer と同じく f64 で合成して fp32 で uniform に落とした行列を使う。
 */
function casterMinusReceiverTexels( ls, cam ) {
    ls.update( cam.view, cam.proj, TOKYO_NEAR, TOKYO_FAR, cam.light_dir );

    const m = cam.mlocs_to_gocs;
    const p_mlocs = [ 0.3, 5, 0 ];
    const p_gocs = [ 0, 1, 2 ].map( i => m[i] * p_mlocs[0] + m[4 + i] * p_mlocs[1] + m[8 + i] * p_mlocs[2] + m[12 + i] );
    const v = cam.view;
    const p_view = [ 0, 1, 2 ].map( i => v[i] * p_gocs[0] + v[4 + i] * p_gocs[1] + v[8 + i] * p_gocs[2] + v[12 + i] );
    const v2g = cam.view_to_gocs;
    const obj_to_gocs = GeoMath.copyMatrix( cam.mlocs_to_gocs, GeoMath.createMatrix() );
    obj_to_gocs[12] = p_gocs[0]; obj_to_gocs[13] = p_gocs[1]; obj_to_gocs[14] = p_gocs[2];

    const light_vp = ls.getCascadeLightViewProj( 0, GeoMath.createMatrix() );
    const obj_to_clip = new Float32Array( GeoMath.mul_AA( light_vp, obj_to_gocs, GeoMath.createMatrix() ) );
    const clip = applyMatrix( obj_to_clip, [ 0, 0, 0 ] );
    // 点がカスケード 0 の箱に入っていることを確かめてから比べる
    expect( Math.max( Math.abs( clip[0] ), Math.abs( clip[1] ) ) ).toBeLessThan( 1 );

    const view_to_shadow = ls.computeViewToShadowMatrices( v2g, new Float32Array( 64 ) );
    const shadow = applyMatrix( view_to_shadow.subarray( 0, 16 ), p_view.map( Math.fround ) );

    const res = ls.resolution;
    return [ ( clip[0] * 0.5 + 0.5 - shadow[0] ) * res, ( clip[1] * 0.5 + 0.5 - shadow[1] ) * res ];
}


test( "caster depth pass bakes a ground point at the texel where the receiver looks it up, with the camera near Tokyo", () => {
    const ls = new LightShadow( makeGLEnv() );
    ls.setEnabled( true );
    const [ dx, dy ] = casterMinusReceiverTexels( ls, makeTokyoCamera() );
    expect( Math.max( Math.abs( dx ), Math.abs( dy ) ) ).toBeLessThan( 1.0e-3 );
    ls.dispose();
} );


test( "moving the camera by 1 cm leaves the caster and receiver texel positions in agreement", () => {
    const ls = new LightShadow( makeGLEnv() );
    ls.setEnabled( true );
    const before = casterMinusReceiverTexels( ls, makeTokyoCamera( 0 ) );
    const after = casterMinusReceiverTexels( ls, makeTokyoCamera( 0.01 ) );
    expect( Math.max( Math.abs( after[0] - before[0] ), Math.abs( after[1] - before[1] ) ) ).toBeLessThan( 1.0e-3 );
    ls.dispose();
} );


// ──────────────────────────────────────────────
// 11. カメラの動きに対する影の安定 (球のカスケード + 世界に固定したテクセル格子)
// ──────────────────────────────────────────────

/**
 * 東京の地表から height_m の高さのカメラ。heading (度, 北から時計回り) を向き、tilt (度, 0 = 真下) だけ起こし、
 * 視軸まわりに roll (ラジアン) 回す。east_m だけ東へずらす。ライトは makeTokyoCamera と同じ南東の上空
 */
function makeTokyoPose( heading, tilt, east_m = 0, height_m = 3, roll = 0 ) {
    const mlocs_to_gocs = new GeoPoint( 139.767, 35.681, 0 ).getMlocsToGocsMatrix( GeoMath.createMatrix() );
    const h = -heading * Math.PI / 180;
    const t = tilt * Math.PI / 180;
    const ch = Math.cos( h ), sh = Math.sin( h ), ct = Math.cos( t ), st = Math.sin( t );
    const cr = Math.cos( roll ), sr = Math.sin( roll );
    // Rz(h) * Rx(t) * Rz(roll) の列 (カメラの x, y, z 軸) と位置
    const x = [ ch, sh, 0 ];
    const y = [ -sh * ct, ch * ct, st ];
    const view_to_mlocs = GeoMath.createMatrix( [
        cr * x[0] + sr * y[0], cr * x[1] + sr * y[1], cr * x[2] + sr * y[2], 0,
        -sr * x[0] + cr * y[0], -sr * x[1] + cr * y[1], -sr * x[2] + cr * y[2], 0,
        sh * st, -ch * st, ct, 0,
        east_m, 0, height_m, 1,
    ] );
    const view_to_gocs = GeoMath.mul_AA( mlocs_to_gocs, view_to_mlocs, GeoMath.createMatrix() );
    const view = GeoMath.inverse_A( view_to_gocs, GeoMath.createMatrix() );
    const proj = makePerspective( 60, 1.5, TOKYO_NEAR, TOKYO_FAR );
    const d = [ -0.4, 0.5, -1.0 ];
    const m = mlocs_to_gocs;
    const light_dir = new Float64Array( [ 0, 1, 2 ].map( i => m[i] * d[0] + m[4 + i] * d[1] + m[8 + i] * d[2] ) );
    return { mlocs_to_gocs, view_to_gocs, view, proj, light_dir };
}


/** カスケード i の正射影の X/Y の半幅 (m)。ライト VP の 1・2 行目の長さの逆数 */
function cascadeHalfExtents( ls, i ) {
    const M = ls.getCascadeLightViewProj( i, GeoMath.createMatrix() );
    return [ 1 / Math.hypot( M[0], M[4], M[8] ), 1 / Math.hypot( M[1], M[5], M[9] ) ];
}


/** GOCS の点 p のカスケード i の light NDC (f64 のライト VP で求める) */
function cascadeNdc( ls, i, p ) {
    return applyMatrix( ls.getCascadeLightViewProj( i, GeoMath.createMatrix() ), p );
}


/** カスケード i の分割錐台 (近面 = 分割の近, 遠面 = 分割の遠 × overlap) の 8 隅 (GOCS) */
function cascadeCornersGocs( ls, cam, i ) {
    const near = ( i === 0 ) ? LightShadow.SHADOW_SPLIT_NEAR : ls.cascade_split_distances[i - 1];
    const far = ls.cascade_split_distances[i] * ls.cascade_overlap;
    const tan = Math.tan( 30 * Math.PI / 180 );
    const m = cam.view_to_gocs;
    const corners = [];
    for ( const depth of [ near, far ] ) {
        for ( const sx of [ -1, 1 ] ) {
            for ( const sy of [ -1, 1 ] ) {
                const v = [ sx * depth * tan * 1.5, sy * depth * tan, -depth ];
                corners.push( [ 0, 1, 2 ].map( k => m[k] * v[0] + m[4 + k] * v[1] + m[8 + k] * v[2] + m[12 + k] ) );
            }
        }
    }
    return corners;
}


test( "cascade extents are sphere-based, so the ortho half-extent and texel width do not change as the camera turns and tilts", () => {
    const ls = new LightShadow( makeGLEnv() );
    ls.setEnabled( true );
    let reference = null;
    let worst = 0;
    for ( let heading = 0; heading < 360; heading += 15 ) {
        for ( let tilt = 30; tilt <= 85; tilt += 5 ) {
            const cam = makeTokyoPose( heading, tilt );
            ls.update( cam.view, cam.proj, TOKYO_NEAR, TOKYO_FAR, cam.light_dir );
            const sample = [];
            for ( let i = 0; i < ls.cascade_count; ++i ) {
                sample.push( ...cascadeHalfExtents( ls, i ), ls.cascade_texel_world_sizes[i] );
            }
            if ( reference === null ) {
                reference = sample;
            }
            for ( let k = 0; k < sample.length; ++k ) {
                worst = Math.max( worst, Math.abs( sample[k] / reference[k] - 1 ) );
            }
        }
    }
    expect( worst ).toBeLessThan( 1.0e-9 );
    // X と Y の半幅が等しく、1 テクセルが直径 / 解像度
    for ( let i = 0; i < ls.cascade_count; ++i ) {
        const [ hx, hy, texel ] = reference.slice( i * 3, i * 3 + 3 );
        expect( hy / hx ).toBeCloseTo( 1, 9 );
        expect( texel / ( 2 * hx / ls.resolution ) ).toBeCloseTo( 1, 6 );
    }
    ls.dispose();
} );


test( "a fixed ground point keeps the fractional part of its cascade 0 texel coordinate while the camera slides by 1 cm steps", () => {
    const ls = new LightShadow( makeGLEnv() );
    ls.setEnabled( true );
    const res = ls.resolution;
    const base = makeTokyoPose( 0, 60 );
    const m = base.mlocs_to_gocs;
    const p_mlocs = [ 0.3, 20, 0 ];
    const p = [ 0, 1, 2 ].map( i => m[i] * p_mlocs[0] + m[4 + i] * p_mlocs[1] + m[8 + i] * p_mlocs[2] + m[12 + i] );

    const texelOf = ( cam ) => {
        ls.update( cam.view, cam.proj, TOKYO_NEAR, TOKYO_FAR, cam.light_dir );
        const ndc = cascadeNdc( ls, 0, p );
        expect( Math.max( Math.abs( ndc[0] ), Math.abs( ndc[1] ) ) ).toBeLessThan( 1 );
        return [ ( ndc[0] * 0.5 + 0.5 ) * res, ( ndc[1] * 0.5 + 0.5 ) * res ];
    };
    const u0 = texelOf( base );
    let worst_fraction = 0;
    let largest_shift = 0;
    for ( let step = 1; step <= 50; ++step ) {
        const u = texelOf( makeTokyoPose( 0, 60, 0.01 * step ) );
        for ( let k = 0; k < 2; ++k ) {
            const d = u[k] - u0[k];
            worst_fraction = Math.max( worst_fraction, Math.abs( d - Math.round( d ) ) );
            largest_shift = Math.max( largest_shift, Math.abs( Math.round( d ) ) );
        }
    }
    expect( worst_fraction ).toBeLessThan( 1.0e-6 );
    // 50 cm 動かすと格子はテクセル単位で動いている (止まった格子で通っているのではない)
    expect( largest_shift ).toBeGreaterThanOrEqual( 1 );
    ls.dispose();
} );


test( "every cascade box holds the corners of its camera slice and casters one radius toward the light from them", () => {
    const ls = new LightShadow( makeGLEnv() );
    ls.setEnabled( true );
    // 視線を光の向きに揃え、遠面の角の 1 つがライトビューの x 軸に乗るまで回すと、角は x 方向に球の半径いっぱいに届く
    const along_light_heading = Math.atan2( -0.4, 0.5 ) * 180 / Math.PI;
    const along_light_tilt = Math.atan( Math.hypot( -0.4, 0.5 ) ) * 180 / Math.PI;
    const aligned = makeTokyoPose( along_light_heading, along_light_tilt );
    ls.update( aligned.view, aligned.proj, TOKYO_NEAR, TOKYO_FAR, aligned.light_dir );
    const M = ls.getCascadeLightViewProj( 0, GeoMath.createMatrix() );
    const v2g = aligned.view_to_gocs;
    const axis_in_camera = Math.atan2( M[0] * v2g[4] + M[4] * v2g[5] + M[8] * v2g[6], M[0] * v2g[0] + M[4] * v2g[1] + M[8] * v2g[2] );
    const roll = axis_in_camera - Math.atan2( 1, 1.5 );
    const poses = [ [ 0, 60, 0, 3, 0 ], [ 135, 30, 0, 3, 0 ], [ 250, 85, 0, 3, 0 ], [ 40, 45, 0, 800, 0 ] ];
    for ( let step = 0; step < 8; ++step ) {
        poses.push( [ along_light_heading, along_light_tilt, 0.37 * step, 3, roll ] );
    }
    for ( const [ heading, tilt, east, height, r ] of poses ) {
        const cam = makeTokyoPose( heading, tilt, east, height, r );
        ls.update( cam.view, cam.proj, TOKYO_NEAR, TOKYO_FAR, cam.light_dir );
        const ld = ls.light_direction;
        for ( let i = 0; i < ls.cascade_count; ++i ) {
            const [ radius ] = cascadeHalfExtents( ls, i );
            let worst_xy = 0, worst_z = 0, worst_caster_z = 0;
            for ( const c of cascadeCornersGocs( ls, cam, i ) ) {
                const ndc = cascadeNdc( ls, i, c );
                worst_xy = Math.max( worst_xy, Math.abs( ndc[0] ), Math.abs( ndc[1] ) );
                worst_z = Math.max( worst_z, Math.abs( ndc[2] ) );
                const caster = cascadeNdc( ls, i, [ 0, 1, 2 ].map( k => c[k] - ld[k] * radius ) );
                worst_caster_z = Math.max( worst_caster_z, Math.abs( caster[2] ) );
            }
            expect( worst_xy ).toBeLessThanOrEqual( 1 );
            expect( worst_z ).toBeLessThanOrEqual( 1 );
            expect( worst_caster_z ).toBeLessThanOrEqual( 1 );
            if ( heading === along_light_heading ) {
                expect( worst_xy ).toBeGreaterThanOrEqual( 0.99 );
            }
        }
    }
    ls.dispose();
} );


test( "a light direction wavering around the near-vertical threshold does not flip the light view up vector every frame", () => {
    const ls = new LightShadow( makeGLEnv() );
    ls.setEnabled( true );
    const cam = makeTokyoPose( 0, 60 );
    // |光の向き・GOCS +Z| = cos
    const dirOf = ( cos ) => {
        const sin = Math.sqrt( 1 - cos * cos );
        return new Float64Array( [ sin * 0.6, sin * 0.8, -cos ] );
    };
    // ライトビューの x 軸が +Z に直交していれば up = +Z、+X に直交していれば up = +X
    const upOf = () => {
        const M = ls.getCascadeLightViewProj( 0, GeoMath.createMatrix() );
        const len = Math.hypot( M[0], M[4], M[8] );
        if ( Math.abs( M[8] / len ) < 1.0e-12 ) return "Z";
        if ( Math.abs( M[0] / len ) < 1.0e-12 ) return "X";
        return "other";
    };
    const ups = [];
    for ( const cos of [ 0.985, 0.991, 0.989, 0.991, 0.989, 0.985, 0.979, 0.985, 0.989 ] ) {
        ls.update( cam.view, cam.proj, TOKYO_NEAR, TOKYO_FAR, dirOf( cos ) );
        ups.push( upOf() );
    }
    expect( ups ).toEqual( [ "Z", "X", "X", "X", "X", "X", "Z", "Z", "Z" ] );

    // 焼かない計算 (computeCascadeLightViewProjs) は切替の履歴を進めない
    const probe = ls.computeCascadeLightViewProjs( cam.view, cam.proj, TOKYO_NEAR, TOKYO_FAR, dirOf( 0.991 ), new Float32Array( 64 ) );
    ls.update( cam.view, cam.proj, TOKYO_NEAR, TOKYO_FAR, dirOf( 0.989 ) );
    expect( upOf() ).toBe( "Z" );
    ls.update( cam.view, cam.proj, TOKYO_NEAR, TOKYO_FAR, dirOf( 0.991 ) );
    expect( Array.from( ls.cascade_light_view_proj_matrices ) ).toEqual( Array.from( probe ) );
    ls.dispose();
} );



// ---- 可視なシーンの奥行きの範囲 ----

test( "scene depth range is quantized to half octaves, widens at once and narrows only after the hold frames", () => {
    const ls = new LightShadow( makeGLEnv() );
    const step = LightShadow.SCENE_RANGE_STEP;
    const down = v => Math.exp( Math.floor( Math.log( v ) / Math.log( step ) ) * Math.log( step ) );
    const up   = v => Math.exp( Math.ceil( Math.log( v ) / Math.log( step ) ) * Math.log( step ) );
    const range = () => Array.from( ls.getSceneDepthRange( new Float64Array( 2 ) ) );
    const dst = new Float64Array( 2 );
    expect( ls.getSceneDepthRange( dst ) ).toBe( dst );
    expect( range().every( Number.isNaN ) ).toBe( true );

    const r0 = ls.params_revision;
    ls.setSceneDepthRange( 100, 800 );
    expect( range()[0] ).toBeCloseTo( down( 100 ), 9 );
    expect( range()[1] ).toBeCloseTo( up( 800 ), 9 );
    expect( ls.params_revision ).toBe( r0 + 1 );

    // 狭める向き: SCENE_RANGE_HOLD_FRAMES フレーム続くまで変わらない
    for ( let i = 0; i < LightShadow.SCENE_RANGE_HOLD_FRAMES - 1; ++i ) ls.setSceneDepthRange( 200, 800 );
    expect( range()[0] ).toBeCloseTo( down( 100 ), 9 );
    ls.setSceneDepthRange( 200, 800 );
    expect( range()[0] ).toBeCloseTo( down( 200 ), 9 );

    // 途中で候補が変わると数え直し (どちらも採用に足りない回数)
    for ( let i = 0; i < LightShadow.SCENE_RANGE_HOLD_FRAMES - 1; ++i ) ls.setSceneDepthRange( 400, 800 );
    for ( let i = 0; i < LightShadow.SCENE_RANGE_HOLD_FRAMES - 1; ++i ) ls.setSceneDepthRange( 300, 800 );
    expect( range()[0] ).toBeCloseTo( down( 200 ), 9 );

    // 広げる向きは即時
    const r1 = ls.params_revision;
    ls.setSceneDepthRange( 50, 2000 );
    expect( range()[0] ).toBeCloseTo( down( 50 ), 9 );
    expect( range()[1] ).toBeCloseTo( up( 2000 ), 9 );
    expect( ls.params_revision ).toBe( r1 + 1 );

    // 同じ範囲なら世代は進まない。無効な値は範囲なし。近距離の下限は分割の固定 near
    const r2 = ls.params_revision;
    ls.setSceneDepthRange( 50, 2000 );
    expect( ls.params_revision ).toBe( r2 );
    ls.setSceneDepthRange( NaN, 10 );
    expect( range().every( Number.isNaN ) ).toBe( true );
    ls.setSceneDepthRange( 0.1, 10 );
    expect( range()[0] ).toBe( LightShadow.SHADOW_SPLIT_NEAR );
    ls.dispose();
} );


test( "a scene depth range from 0, as when the eye is inside a bounding box, still bounds the far side", () => {
    const ls = new LightShadow( makeGLEnv() );
    ls.setSceneDepthRange( 0, 800 );
    const range = ls.getSceneDepthRange( new Float64Array( 2 ) );
    expect( range[0] ).toBe( LightShadow.SHADOW_SPLIT_NEAR );
    // 800 を SCENE_RANGE_STEP (√2) の刻みに切り上げた値 = √2^20 = 1024
    expect( range[1] ).toBeCloseTo( 1024, 6 );
    ls.dispose();
} );


test( "fitting the cascades to the visible depth range gives the visible ground finer texels and ends the last cascade at the far bound", () => {
    const ls = new LightShadow( makeGLEnv() );
    ls.setEnabled( true );
    const pose = makeTokyoPose( 40, 45 );
    // 深度 d を受け持つカスケードのテクセル幅
    const texelAt = d => {
        const splits = ls.cascade_split_distances;
        let i = 0;
        while ( i < LightShadow.CASCADE_COUNT - 1 && d >= splits[i] ) ++i;
        return ls.cascade_texel_world_sizes[i];
    };
    ls.setSceneDepthFit( false );
    ls.update( pose.view, pose.proj, TOKYO_NEAR, TOKYO_FAR, pose.light_dir );
    const fixed = [ 300, 600, 1100 ].map( texelAt );
    const far_fixed = ls.cascade_split_distances[3];

    ls.setSceneDepthFit( true );
    ls.setSceneDepthRange( 300, 1200 );
    ls.update( pose.view, pose.proj, TOKYO_NEAR, TOKYO_FAR, pose.light_dir );
    const fitted = [ 300, 600, 1100 ].map( texelAt );
    for ( let k = 0; k < 3; ++k ) expect( fitted[k] ).toBeLessThan( fixed[k] );
    expect( ls.cascade_split_distances[3] ).toBeCloseTo( ls.getSceneDepthRange( new Float64Array( 2 ) )[1], 3 );
    expect( ls.cascade_split_distances[3] ).toBeLessThan( far_fixed );
    ls.dispose();
} );


test( "a box distance range takes the gap to the box as the near bound and the farthest corner as the far bound", () => {
    const range = new Float64Array( [ Infinity, -Infinity ] );
    LightShadow.accumulateBoxDistance( [ 0, 0, 0 ], 10, 0, 0, 2, 2, 2, range );
    expect( range[0] ).toBeCloseTo( 8, 9 );
    expect( range[1] ).toBeCloseTo( Math.hypot( 12, 2, 2 ), 9 );
    // 視点を含む箱は 0 から
    range[0] = Infinity; range[1] = -Infinity;
    LightShadow.accumulateBoxDistance( [ 0, 0, 0 ], 1, 1, 1, 5, 5, 5, range );
    expect( range[0] ).toBe( 0 );
    expect( range[1] ).toBeCloseTo( Math.hypot( 6, 6, 6 ), 9 );
} );


test( "turning the sun by 0.001 degree steps moves a ground point on the cascade 0 grid by a small steady amount", () => {
    const ls = new LightShadow( makeGLEnv() );
    ls.setEnabled( true );
    const res = ls.resolution;
    const cam = makeTokyoPose( 0, 60 );
    const m = cam.mlocs_to_gocs;
    const p_mlocs = [ 0.3, 20, 0 ];
    const p = [ 0, 1, 2 ].map( i => m[i] * p_mlocs[0] + m[4 + i] * p_mlocs[1] + m[8 + i] * p_mlocs[2] + m[12 + i] );
    const up = [ m[8], m[9], m[10] ];
    // 光の向きを局所の鉛直の周りに a 度回す (太陽の方位が動く)
    const turn = a => {
        const t = a * Math.PI / 180, c = Math.cos( t ), s = Math.sin( t ), d = cam.light_dir;
        const k = up[0] * d[0] + up[1] * d[1] + up[2] * d[2];
        const x = [ up[1] * d[2] - up[2] * d[1], up[2] * d[0] - up[0] * d[2], up[0] * d[1] - up[1] * d[0] ];
        return [ 0, 1, 2 ].map( i => d[i] * c + x[i] * s + up[i] * k * ( 1 - c ) );
    };
    const texelOf = a => {
        ls.update( cam.view, cam.proj, TOKYO_NEAR, TOKYO_FAR, turn( a ) );
        const ndc = cascadeNdc( ls, 0, p );
        return [ ( ndc[0] * 0.5 + 0.5 ) * res, ( ndc[1] * 0.5 + 0.5 ) * res ];
    };
    // 地上の点の格子に対する端数の動き (整数テクセルの丸めの跳びは除く)
    let prev = texelOf( 0 );
    let worst = 0;
    for ( let step = 1; step <= 20; ++step ) {
        const u = texelOf( 0.001 * step );
        for ( let k = 0; k < 2; ++k ) {
            const d = u[k] - prev[k];
            worst = Math.max( worst, Math.abs( d - Math.round( d ) ) );
        }
        prev = u;
    }
    // 格子の原点が地球の中心だと 0.2〜0.5 テクセルでたらめに跳ぶ。カメラの足元なら原点からの距離 × θ ≈ 0.01 テクセル
    expect( worst ).toBeLessThan( 0.05 );
    ls.dispose();
} );


test( "the shadow texel grid origin stays put for small camera moves and moves to the new ground point beyond the radius", () => {
    const ls = new LightShadow( makeGLEnv() );
    ls.setEnabled( true );
    const at = d => { const cam = makeTokyoPose( 0, 60, d ); ls.update( cam.view, cam.proj, TOKYO_NEAR, TOKYO_FAR, cam.light_dir ); return Array.from( ls.grid_origin ); };
    const o0 = at( 0 );
    expect( at( 500 ) ).toEqual( o0 );
    const o1 = at( 1500 );
    expect( Math.hypot( o1[0] - o0[0], o1[1] - o0[1], o1[2] - o0[2] ) ).toBeGreaterThan( 1000 );
    ls.dispose();
} );


// ──────────────────────────────────────────────
// 影を焼く光源の選択 (太陽 / 月 / 無し)
// ──────────────────────────────────────────────
//
// 直射が 0 の光源の影は見えないので、カメラ位置で太陽が地平線の上なら太陽、
// そうでなく月光が届くなら月、どちらも無ければ焼かない。仰角は sin で渡す。

const SIN_10_DEG = Math.sin( 10 * GeoMath.DEGREE );
const SIN_45_DEG = Math.sin( 45 * GeoMath.DEGREE );
const SIN_15_DEG = Math.sin( 15 * GeoMath.DEGREE );

test.each( [
    [ "the sun above the horizon",              SIN_10_DEG,  0.05, SIN_45_DEG,   LightShadow.Light.SUN ],
    [ "the sun above the horizon without moon",  SIN_10_DEG,  0.0,  -SIN_45_DEG,  LightShadow.Light.SUN ],
    [ "the sun just above the horizon",          1e-6,        0.05, SIN_45_DEG,   LightShadow.Light.SUN ],
    [ "the sun below the horizon and the moon up", -SIN_15_DEG, 0.05, SIN_45_DEG, LightShadow.Light.MOON ],
    [ "a dim but non-zero moon",                 -SIN_15_DEG, 2.5e-6, SIN_45_DEG, LightShadow.Light.MOON ],
    [ "the moon below the horizon",              -SIN_15_DEG, 0.05, -SIN_10_DEG,  LightShadow.Light.NONE ],
    [ "a moon with zero illuminance",            -SIN_15_DEG, 0.0,  SIN_45_DEG,   LightShadow.Light.NONE ],
    [ "the sun exactly on the horizon and no moon", 0.0,      0.0,  SIN_45_DEG,   LightShadow.Light.NONE ],
] )( "selectLight picks the light for %s", ( _name, sin_sun, moon_illuminance, sin_moon, expected ) => {
    expect( LightShadow.selectLight( sin_sun, moon_illuminance, sin_moon ) ).toBe( expected );
} );


test( "the shadow map holds no light until the viewer records one", () => {
    const ls = new LightShadow( makeGLEnv() );
    expect( ls.light ).toBe( LightShadow.Light.NONE );
    expect( Array.from( ls.light_select ) ).toEqual( [ 0, 0 ] );
    ls.dispose();
} );


test.each( [
    [ LightShadow.Light.SUN,  [ 1, 0 ] ],
    [ LightShadow.Light.MOON, [ 0, 1 ] ],
    [ LightShadow.Light.NONE, [ 0, 0 ] ],
] )( "setLight( %s ) writes the matching u_shadow_light_select", ( light, select ) => {
    const ls = new LightShadow( makeGLEnv() );
    ls.setLight( light );
    expect( ls.light ).toBe( light );
    expect( Array.from( ls.light_select ) ).toEqual( select );
    ls.dispose();
} );


test( "the receivers sample the map only while it is enabled and holds a light", () => {
    const ls = new LightShadow( makeGLEnv() );
    ls.setLight( LightShadow.Light.SUN );
    expect( ls.active ).toBe( false );      // 無効
    ls.setEnabled( true );
    expect( ls.active ).toBe( true );
    ls.setLight( LightShadow.Light.NONE );
    expect( ls.active ).toBe( false );      // 焼く光源が無い
    ls.setLight( LightShadow.Light.MOON );
    expect( ls.active ).toBe( true );
    ls.dispose();
} );


test( "the lighting debug mode is the fourth u_shadowDebug value", () => {
    const ls = new LightShadow( makeGLEnv() );
    ls.setShadowDebug( LightShadow.ShadowDebug.LIGHTING );
    expect( ls.shadow_debug ).toBe( "lighting" );
    expect( ls.shadow_debug_index ).toBe( 3 );
    ls.dispose();
} );


test( "the GpuTexture of the shadow map follows the reallocated texture, and LightShadow destroys the ones it replaces", () => {
    const glenv = makeGLEnv();
    const gl = glenv.context;
    const ls = new LightShadow( glenv, 1024 );

    const small = ls.shadow_map_gpu_texture;
    expect( [ small.width, small.height, small.layers ] ).toEqual( [ 1, 1, LightShadow.CASCADE_COUNT ] );
    expect( small.is_array ).toBe( true );
    expect( small.format ).toBe( TextureFormat.Format.DEPTH32F );
    expect( small.sampler_state.compare ).not.toBeNull();
    expect( ls.shadow_map_gpu_texture ).toBe( small );

    allocate( ls );
    const full = ls.shadow_map_gpu_texture;
    expect( full ).not.toBe( small );
    expect( [ full.width, full.height ] ).toEqual( [ 1024, 1024 ] );
    expect( small.destroyed ).toBe( true );
    expect( gl.deleteTexture.mock.calls.map( c => c[0] ) ).toEqual( [ small.handle ] );

    gl.deleteTexture.mockClear();
    ls.dispose();
    expect( full.destroyed ).toBe( true );
    expect( gl.deleteTexture.mock.calls.map( c => c[0] ) ).toEqual( [ full.handle ] );
} );
