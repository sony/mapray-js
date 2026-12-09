// マテリアルが描画ごとの uniform を記録先の領域と GL のプログラムへ送る仕組みを検証する。
//
// 記録中は描画ごとのブロックの領域だけが記録先で、ステージごとのブロックはマテリアルが書かない
// (値はステージの値の表が作る。stage_uniforms_tests.js)。描画ごとに 1 本だけ送る sendUniform が正しいスロットと
// 型のビューへ書くことを確かめる。
import { createGLStub, StubTexture, StubRenderbuffer, StubFramebuffer } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub } from "./mocks/glenv-stub.js";

global.WebGLTexture      = StubTexture;
global.WebGLRenderbuffer = StubRenderbuffer;
global.WebGLFramebuffer  = StubFramebuffer;

import Material from "../dist/es/Material";
import { UniformBufferFormat, UniformFormat } from "../dist/es/gpu/index";

const T = UniformBufferFormat.UniformType;


// WebGPU バックエンドでの描画記録を検証する。マテリアルは GLSL をコンパイルしないため、WebGL シェーダのスタブは不要。
function createMaterial()
{
    return new Material( { backend: "webgpu" }, "", "" );
}


const FORMAT = new UniformBufferFormat( [
    new UniformFormat( "u_frame_vec",   T.VEC3 ),
    new UniformFormat( "u_frame_flag",  T.BOOL ),
    new UniformFormat( "u_draw_matrix", T.MAT4 ),
    new UniformFormat( "u_draw_lod",    T.FLOAT ),
    new UniformFormat( "u_draw_count",  T.INT ),
] );


/** 動的バッファの領域と同じ形 (0 で埋めた真新しいブロック) */
function alloc( format )
{
    const buffer = new ArrayBuffer( format.byte_size );
    return { f32: new Float32Array( buffer ), i32: new Int32Array( buffer ), generation: 0 };
}


function at( name )
{
    return FORMAT.get( name ).byte_offset >> 2;
}


test( "writing to the recording target raises the generation of its range", () => {
    // 世代は書き出し側 (WebGL2UniformWriter) が省略の判定に使う
    const material = createMaterial();
    const target = alloc( FORMAT );

    material.beginRecording( new Map( [ [ FORMAT, target ] ] ) );
    expect( target.generation ).toBe( 0 );
    material.sendUniform( FORMAT, FORMAT.require( "u_draw_lod" ), 1.0 );
    material.sendUniforms( FORMAT, { u_draw_count: 2 } );
    material.endRecording();

    expect( target.generation ).toBe( 2 );
} );


test( "beginRecording while recording throws", () => {
    const material = createMaterial();

    material.beginRecording( new Map() );
    expect( () => material.beginRecording( new Map() ) )
        .toThrow( /beginRecording was called while recording/ );
    material.endRecording();
} );


test( "binding a texture outside a recording binds it at once, and while recording leaves it in the recorded resources", () => {
    const bindUnit = jest.fn();
    const immediate = createMaterial();
    immediate.texture_binder = { bindUnit };
    immediate.bindGpuTexture( 1, { target: 0x0DE1, handle: "lut" } );
    expect( bindUnit ).toHaveBeenCalledWith( 1, 0x0DE1, "lut" );

    const recorded = createMaterial();
    recorded.texture_binder = { bindUnit };
    recorded.beginRecording( new Map() );
    recorded.bindGpuTexture( 2, { target: 0x0DE1, handle: "draw" } );
    expect( recorded.endRecording().get( 2 ) ).toEqual( { target: 0x0DE1, handle: "draw" } );
    expect( bindUnit ).toHaveBeenCalledTimes( 1 );
} );


// WebGPU では記録の外でも bindTexture2D が例外になるので、記録の判定は WebGL2 で確かめる
test( "binding a raw WebGLTexture while recording throws, since a bind group takes only a GpuTexture", () => {
    const material = new Material( createGLEnvStub( createGLStub() ) );
    material.texture_binder = { bindUnit: jest.fn() };
    material.beginRecording( new Map() );
    expect( () => material.bindTexture2D( 3, new StubTexture() ) ).toThrow( /texture unit 3' was set directly while recording/ );
    expect( material.endRecording().size ).toBe( 0 );
} );


test( "sendUniform writes to the slot of the uniform", () => {
    const material = createMaterial();
    const target = alloc( FORMAT );
    const matrix = new Float64Array( 16 );
    for ( let i = 0; i < 16; ++i ) matrix[i] = i + 1;

    material.beginRecording( new Map( [ [ FORMAT, target ] ] ) );
    material.sendUniform( FORMAT, FORMAT.require( "u_draw_matrix" ), matrix );
    material.sendUniform( FORMAT, FORMAT.require( "u_draw_lod" ), 2.5 );
    material.endRecording();

    const m = at( "u_draw_matrix" );
    expect( Array.from( target.f32.subarray( m, m + 16 ) ) ).toEqual( Array.from( matrix ) );
    expect( target.f32[at( "u_draw_lod" )] ).toBe( 2.5 );

    // 書いた分以外は 0 のまま
    expect( target.f32[at( "u_frame_vec" )] ).toBe( 0 );
} );


test( "sendUniform selects the float or int view by the type", () => {
    const material = createMaterial();
    const target = alloc( FORMAT );

    material.beginRecording( new Map( [ [ FORMAT, target ] ] ) );
    material.sendUniform( FORMAT, FORMAT.require( "u_draw_lod" ), 1.0 );
    material.sendUniform( FORMAT, FORMAT.require( "u_draw_count" ), 1 );
    material.endRecording();

    // float の 1.0 はビットパターンが 0x3F800000、int の 1 は 1
    expect( target.i32[at( "u_draw_lod" )] ).toBe( 0x3F800000 );
    expect( target.i32[at( "u_draw_count" )] ).toBe( 1 );
    expect( target.f32[at( "u_draw_count" )] ).not.toBe( 1 );
} );


test( "sending to a block without a recording target throws", () => {
    const material = createMaterial();

    material.beginRecording( new Map() );
    expect( () => material.sendUniform( FORMAT, FORMAT.require( "u_draw_lod" ), 1.0 ) ).toThrow();
    expect( () => material.sendUniforms( FORMAT, { u_draw_lod: 1.0 } ) ).toThrow();
    material.endRecording();
} );


test( "require throws for an undeclared name", () => {
    expect( () => FORMAT.require( "u_missing" ) ).toThrow();
} );


// GL を直接呼ぶ経路のマテリアルは、同じ uniform を setFloat と sendUniforms の両方で書くことがある (EntityMaterial の
// u_display_to_scene)。送った値を覚えて省くと、setFloat で書き換わった GL の値が戻らない
test( "sendUniforms outside a recording sends the value again after setFloat changed it", () => {
    const stub = createGLStub( { resolve_uniforms: true } );
    const material = new Material( createGLEnvStub( stub ), "#version 300 es\nvoid main() {}",
                                   "#version 300 es\nprecision highp float;\nuniform float u_draw_lod;\nout vec4 o;\nvoid main() { o = vec4( u_draw_lod ); }" );
    material.bindProgram();
    const lods = () => stub.of( "uniform1f" ).map( c => c.args[1] );

    material.sendUniforms( FORMAT, { u_draw_lod: 0.25 } );
    material.setFloat( "u_draw_lod", 1.0 );
    material.sendUniforms( FORMAT, { u_draw_lod: 0.25 } );

    expect( lods() ).toEqual( [ 0.25, 1.0, 0.25 ] );
} );
