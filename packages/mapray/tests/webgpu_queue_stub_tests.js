import { createWebGPUQueueStub } from "./mocks/webgpu-queue-stub.js";


test( "the WebGPU queue stub writes the requested element range of a TypedArray view", () => {
    const writes = new Map();
    const queue = createWebGPUQueueStub( writes, [] );
    const buffer = {};
    const input = new Uint32Array( [ 10, 20, 30, 40, 50 ] ).subarray( 1, 4 );

    queue.writeBuffer( buffer, 12, input, 1, 1 );

    const write = writes.get( buffer );
    expect( write ).toEqual( { offset: 12, bytes: new Uint8Array( new Uint32Array( [ 30 ] ).buffer ) } );
} );


test( "the WebGPU queue stub writes only the remaining elements when size is omitted", () => {
    const writes = new Map();
    const queue = createWebGPUQueueStub( writes, [] );
    const buffer = {};
    const input = new Uint32Array( [ 10, 20, 30, 40, 50 ] ).subarray( 1, 4 );

    queue.writeBuffer( buffer, 12, input, 1 );

    expect( writes.get( buffer ).bytes ).toEqual( new Uint8Array( new Uint32Array( [ 30, 40 ] ).buffer ) );
} );


test( "the WebGPU queue stub uses byte offsets and sizes for DataView", () => {
    const writes = new Map();
    const queue = createWebGPUQueueStub( writes, [] );
    const buffer = {};
    const input = new Uint8Array( [ 5, 10, 20, 30, 40, 50, 60, 70 ] );

    queue.writeBuffer( buffer, 12, new DataView( input.buffer, 2, 5 ), 1, 4 );

    expect( writes.get( buffer ).bytes ).toEqual( new Uint8Array( [ 30, 40, 50, 60 ] ) );
} );


test( "the WebGPU queue stub rejects a range outside the supplied view", () => {
    const queue = createWebGPUQueueStub( new Map(), [] );
    const input = new Uint32Array( [ 10, 20, 30, 40, 50 ] ).subarray( 1, 3 );

    expect( () => queue.writeBuffer( {}, 12, input, 1, 2 ) )
        .toThrow( new DOMException( "WebGPU stub writeBuffer source range is out of bounds", "OperationError" ) );
} );
