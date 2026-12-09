import { GpuBuffer } from "../dist/es/gpu/index";
import { WebGL2Device } from "../dist/es/gpu/webgl2/index";
import { createGLStub } from "./mocks/webgl2-stub.cjs";
import { createWebGPUDeviceStub, withWebGPUGlobals } from "./mocks/glenv-stub.js";


// 抽象クラスを試すための最小の実装
class FakeBuffer extends GpuBuffer {
    constructor( byte_size, usage ) { super( byte_size, usage ); this.writes = []; }
    write( data, byte_offset = 0 ) { this.writes.push( [ data.byteLength, byte_offset ] ); }
    destroy() { this._destroyed = true; }
}


test( "the byte size must be a multiple of 4", () => {
    // WebGPU のバッファは 4 バイト境界
    expect( () => new FakeBuffer( 6, GpuBuffer.Usage.VERTEX ) )
        .toThrow( new RegExp( "multiple of 4" ) );
    expect( new FakeBuffer( 8, GpuBuffer.Usage.VERTEX ).byte_size ).toBe( 8 );
} );


test( "a byte size of 0 or less throws", () => {
    expect( () => new FakeBuffer( 0, GpuBuffer.Usage.VERTEX ) )
        .toThrow( new RegExp( "invalid buffer size" ) );
} );


test( "alignedByteSize rounds up to a multiple of 4", () => {
    // B3D の頂点は unorm16 x 3 = 6 バイトなど、4 の倍数でない値が来る
    expect( GpuBuffer.alignedByteSize( 1 ) ).toBe( 4 );
    expect( GpuBuffer.alignedByteSize( 4 ) ).toBe( 4 );
    expect( GpuBuffer.alignedByteSize( 6 ) ).toBe( 8 );
    expect( GpuBuffer.alignedByteSize( 12 ) ).toBe( 12 );
} );


test( "destroyed turns true when a subclass sets the protected flag and cannot be assigned directly", () => {
    const buffer = new FakeBuffer( 8, GpuBuffer.Usage.VERTEX );
    expect( buffer.destroyed ).toBe( false );
    buffer.destroy();
    expect( buffer.destroyed ).toBe( true );
    expect( () => { buffer.destroyed = false; } ).toThrow( TypeError );
} );




test( "WebGL2 allocates a buffer as STATIC_DRAW unless it is created as dynamic", () => {
    // 毎フレーム書き換えるもの (インスタンスのレコード) はドライバへ DYNAMIC_DRAW と伝える
    const stub = createGLStub();
    const device = WebGL2Device.create( { width: 8, height: 4, getContext: () => stub.gl } );
    stub.clear();
    device.createBuffer( 16, GpuBuffer.Usage.VERTEX );
    device.createBuffer( 32, GpuBuffer.Usage.VERTEX, true );
    expect( stub.of( "bufferData" ).map( c => c.args ) ).toEqual( [
        [ stub.gl.ARRAY_BUFFER, 16, stub.gl.STATIC_DRAW ],
        [ stub.gl.ARRAY_BUFFER, 32, stub.gl.DYNAMIC_DRAW ],
    ] );
} );


test( "WebGL2 throws when gl.createBuffer returns null, as it does on a lost context", () => {
    const stub = createGLStub();
    const device = WebGL2Device.create( { width: 8, height: 4, getContext: () => stub.gl } );
    stub.gl.createBuffer = () => null;
    expect( () => device.createBuffer( 16, GpuBuffer.Usage.VERTEX ) ).toThrow( "failed to create a buffer" );
} );


// WebGPU の writeBuffer は 4 バイト単位でしか書けない
test( "WebGPU: an odd-length write from the start pads the end with zeros up to 4 bytes", () => {
    withWebGPUGlobals( () => {
        const device = createWebGPUDeviceStub();
        const buffer = device.createBuffer( 8, GpuBuffer.Usage.INDEX );
        buffer.write( new Uint16Array( [ 5, 6, 7 ] ) );
        const { offset, bytes } = device.device.writes.get( buffer.handle );
        expect( offset ).toBe( 0 );
        expect( Array.from( new Uint16Array( bytes.buffer, bytes.byteOffset, 4 ) ) ).toEqual( [ 5, 6, 7, 0 ] );
    } );
} );


// パディングは直後のバイトを 0 で埋めるため、先頭以外への書き込みは隣接データを破損する
test( "WebGPU: an odd-length write at a nonzero offset throws instead of zeroing the next bytes", () => {
    withWebGPUGlobals( () => {
        const device = createWebGPUDeviceStub();
        const buffer = device.createBuffer( 16, GpuBuffer.Usage.INDEX );
        expect( () => buffer.write( new Uint16Array( [ 5 ] ), 4 ) ).toThrow( "must start at 0 on WebGPU" );
    } );
} );
