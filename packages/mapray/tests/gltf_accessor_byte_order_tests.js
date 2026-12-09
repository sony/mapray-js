// gltf.Accessor のバイトオーダー修正のユニットテスト。
//
// Khronos の VC と EnvironmentTest (glTF-IBL) のように .bin の長さが 4 の倍数でないファイルでも、
// バイトオーダーの修正が accessor の範囲だけを読むことを確かめる。
import Accessor from "../dist/es/gltf/Accessor";
import BitVector from "../dist/es/BitVector";


function createAccessor( binary, jaccessor, jbufferview )
{
    const ctx = {
        gjson: { accessors: [ jaccessor ], bufferViews: [ jbufferview ] },
        findBuffer: () => ( { index: 0, binary } ),
    };
    return new Accessor( ctx, 0 );
}


test( "modifyByteOrder works on a buffer whose length is not a multiple of the component size", () => {
    const floats = new Float32Array( [ 1, 2, 3,  4, 5, 6,  7, 8, 9 ] );
    const padded = new Uint8Array( floats.byteLength + 2 );
    padded.set( new Uint8Array( floats.buffer ), 0 );

    const accessor = createAccessor( padded.buffer,
                                     { bufferView: 0, componentType: 5126, count: 3, type: "VEC3" },
                                     { buffer: 0, byteOffset: 0, byteLength: floats.byteLength } );
    const modmap = new BitVector( Math.ceil( padded.byteLength / 2 ) );
    expect( () => accessor.modifyByteOrder( modmap ) ).not.toThrow();
    expect( Array.from( new Float32Array( padded.buffer, 0, 9 ) ) ).toEqual( [ 1, 2, 3, 4, 5, 6, 7, 8, 9 ] );
    // 末尾の端数は触らない
    expect( Array.from( padded.subarray( 36 ) ) ).toEqual( [ 0, 0 ] );
} );


test( "modifyByteOrder on a strided view touches only the accessor's components", () => {
    // 2 頂点 × (VEC3 の位置 + 1 float の隙間) = ストライド 16 バイト、末尾に 2 バイトの端数
    const data = new Float32Array( [ 1, 2, 3, 99,  4, 5, 6, 99 ] );
    const padded = new Uint8Array( data.byteLength + 2 );
    padded.set( new Uint8Array( data.buffer ), 0 );
    const accessor = createAccessor( padded.buffer,
                                     { bufferView: 0, componentType: 5126, count: 2, type: "VEC3" },
                                     { buffer: 0, byteOffset: 0, byteLength: data.byteLength, byteStride: 16 } );
    const modmap = new BitVector( Math.ceil( padded.byteLength / 2 ) );
    accessor.modifyByteOrder( modmap );
    expect( Array.from( new Float32Array( padded.buffer, 0, 8 ) ) ).toEqual( [ 1, 2, 3, 99, 4, 5, 6, 99 ] );
    // 修正済みの印は成分の先頭 short に付く。位置の 6 成分だけで、隙間 (short 6 と 14) は付かない
    const marked = [];
    for ( let i = 0; i < 16; ++i ) if ( modmap.getBit( i ) ) marked.push( i );
    expect( marked ).toEqual( [ 0, 2, 4, 8, 10, 12 ] );
} );
