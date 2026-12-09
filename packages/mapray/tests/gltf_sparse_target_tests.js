// モーフターゲットの sparse accessor (bufferView 無し) を、Accessor の合成バッファで読む
import Context from "../dist/es/gltf/Context";
// jest.config の moduleNameMapper は "./Primitive.js" だけを差し替えるので、直接 import すれば本物を読める
import Primitive from "../dist/es/gltf/Primitive.js";


function toDataUri( bytes )
{
    return "data:application/octet-stream;base64," + Buffer.from( bytes.buffer, bytes.byteOffset, bytes.byteLength ).toString( "base64" );
}


/** 読み終えた Accessor の要素 (密な VEC3 の float) */
function readVec3( accessor )
{
    const view = accessor.bufferView;
    return Array.from( new Float32Array( view.buffer.binary, view.byteOffset + accessor.byteOffset, accessor.count * 3 ) );
}


/** POSITION と、POSITION の差分 1 つのモーフターゲットを持つ primitive を、Context の読み込みの中で作る */
async function loadTargetPrimitive( target_accessor )
{
    const positions = new Float32Array( [ 0, 0, 0,  1, 0, 0,  0, 1, 0 ] );
    const sparse_indices = new Uint8Array( [ 2, 0, 0, 0 ] );
    const sparse_values = new Float32Array( [ 0, 0, 5 ] );
    const bytes = new Uint8Array( 36 + 4 + 12 );
    bytes.set( new Uint8Array( positions.buffer ), 0 );
    bytes.set( sparse_indices, 36 );
    bytes.set( new Uint8Array( sparse_values.buffer ), 40 );

    const jprimitive = { attributes: { POSITION: 0 }, targets: [ { POSITION: 1 } ], mode: 4 };
    const json = {
        asset: { version: "2.0" },
        scenes: [ { nodes: [] } ],
        meshes: [ { primitives: [ jprimitive ] } ],
        buffers: [ { byteLength: bytes.byteLength, uri: toDataUri( bytes ) } ],
        bufferViews: [
            { buffer: 0, byteOffset: 0,  byteLength: 36 },
            { buffer: 0, byteOffset: 36, byteLength: 1 },
            { buffer: 0, byteOffset: 40, byteLength: 12 },
        ],
        accessors: [ { bufferView: 0, componentType: 5126, count: 3, type: "VEC3" }, target_accessor ],
    };

    const ctx = new Context( json, {} );
    let primitive;
    // jest では gltf.Mesh が Primitive のスタブを使うので、シーンの代わりにここで本物を作る (バッファを読み終える前)
    ctx._loadScenes = () => { primitive = new Primitive( jprimitive, ctx ); };
    await ctx.load();
    return primitive;
}


test( "a morph target accessor with sparse values and no bufferView is read as zeros with the substitutions", async () => {
    const primitive = await loadTargetPrimitive( {
        componentType: 5126, count: 3, type: "VEC3",
        sparse: { count: 1, indices: { bufferView: 1, componentType: 5121 }, values: { bufferView: 2 } },
    } );

    expect( readVec3( primitive.targets[0].POSITION ) ).toEqual( [ 0, 0, 0,  0, 0, 0,  0, 0, 5 ] );
} );


test( "a morph target accessor with neither a bufferView nor sparse values is left out as a zero delta", async () => {
    const primitive = await loadTargetPrimitive( { componentType: 5126, count: 3, type: "VEC3" } );

    expect( primitive.targets[0].POSITION ).toBeUndefined();
} );
