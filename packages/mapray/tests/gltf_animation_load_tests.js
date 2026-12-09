// アニメーションとスキンの accessor を gltf.Context の読み込みの中で組む
//
// buffer は data URI にする。loadBinary は非同期なので、外部 buffer の到着後に完了処理が走る経路を通る。
import Context from "../dist/es/gltf/Context";


function toDataUri( bytes )
{
    return "data:application/octet-stream;base64," + Buffer.from( bytes.buffer, bytes.byteOffset, bytes.byteLength ).toString( "base64" );
}


/** 読み終えた float の accessor の全成分 */
function readFloats( accessor, num_components )
{
    const view = accessor.bufferView;
    return Array.from( new Float32Array( view.buffer.binary, view.byteOffset + accessor.byteOffset, accessor.count * num_components ) );
}


/** promise が決着するまで待つ。macrotask を回しても決着しなければ "pending" を返す */
async function settleOf( promise )
{
    let state = "pending";
    let value;
    promise.then( v => { state = "fulfilled"; value = v; }, e => { state = "rejected"; value = e; } );
    for ( let i = 0; i < 100 && state === "pending"; ++i ) {
        await new Promise( resolve => setTimeout( resolve, 0 ) );
    }
    return { state, value };
}


// buffer 0: 時刻 [1, 2] (8 バイト) / sparse の indices [1] (UNSIGNED_BYTE、4 バイトに埋める) / sparse の values [4, 5, 6]
function animationBytes()
{
    const bytes = new Uint8Array( 8 + 4 + 12 );
    bytes.set( new Uint8Array( new Float32Array( [ 1, 2 ] ).buffer ), 0 );
    bytes.set( [ 1, 0, 0, 0 ], 8 );
    bytes.set( new Uint8Array( new Float32Array( [ 4, 5, 6 ] ).buffer ), 12 );
    return bytes;
}


/** ノード 1 つの translation を動かすアニメーション 1 つの glTF (output accessor は呼び出し側が渡す) */
function animatedGltf( output_accessor, { buffers, output_index = 1 } = {} )
{
    const bytes = animationBytes();
    return {
        asset: { version: "2.0" },
        scene: 0,
        scenes: [ { nodes: [ 0 ] } ],
        nodes: [ {} ],
        buffers: buffers ?? [ { byteLength: bytes.byteLength, uri: toDataUri( bytes ) } ],
        bufferViews: [
            { buffer: 0, byteOffset: 0,  byteLength: 8 },
            { buffer: 0, byteOffset: 8,  byteLength: 1 },
            { buffer: 0, byteOffset: 12, byteLength: 12 },
        ],
        accessors: [ { bufferView: 0, componentType: 5126, count: 2, type: "SCALAR" }, output_accessor ],
        animations: [ { channels: [ { sampler: 0, target: { node: 0, path: "translation" } } ],
                        samplers: [ { input: 0, output: output_index } ] } ],
    };
}


const SPARSE_VEC3 = {
    componentType: 5126, count: 2, type: "VEC3",
    sparse: { count: 1, indices: { bufferView: 1, componentType: 5121 }, values: { bufferView: 2 } },
};


describe( "a parse error in an animation found after an external buffer arrives", () => {
    test( "an output accessor that does not exist rejects load()", async () => {
        const json = animatedGltf( SPARSE_VEC3, { output_index: 9 } );

        const { state, value } = await settleOf( new Context( json, {} ).load() );

        expect( state ).toBe( "rejected" );
        expect( value.message ).toMatch( /accessor 9 does not exist/ );
    } );

    test( "an inverseBindMatrices accessor that does not exist rejects load()", async () => {
        const json = { ...animatedGltf( SPARSE_VEC3 ), skins: [ { joints: [ 0 ], inverseBindMatrices: 7 } ] };

        const { state, value } = await settleOf( new Context( json, {} ).load() );

        expect( state ).toBe( "rejected" );
        expect( value.message ).toMatch( /accessor 7 does not exist/ );
    } );
} );


describe( "sparse accessors of animations and skins", () => {
    test( "an animation output accessor with sparse values and no bufferView is read with the substitutions", async () => {
        const content = await new Context( animatedGltf( SPARSE_VEC3 ), {} ).load();

        expect( readFloats( content.animations[0].channels[0].value_data, 3 ) ).toEqual( [ 0, 0, 0,  4, 5, 6 ] );
    } );

    test( "sparse values in an external buffer that nothing else references are waited for", async () => {
        // sparse の indices と values だけが buffer 1 にある。buffer 1 を読み込み待ちに入れないと値が入らない
        const sparse_bytes = new Uint8Array( 4 + 12 );
        sparse_bytes.set( [ 1, 0, 0, 0 ], 0 );
        sparse_bytes.set( new Uint8Array( new Float32Array( [ 7, 8, 9 ] ).buffer ), 4 );
        const bytes = animationBytes();
        const json = animatedGltf( {
            componentType: 5126, count: 2, type: "VEC3",
            sparse: { count: 1, indices: { bufferView: 3, componentType: 5121 }, values: { bufferView: 4 } },
        }, { buffers: [ { byteLength: bytes.byteLength, uri: toDataUri( bytes ) },
                        { byteLength: sparse_bytes.byteLength, uri: toDataUri( sparse_bytes ) } ] } );
        json.bufferViews.push( { buffer: 1, byteOffset: 0, byteLength: 1 }, { buffer: 1, byteOffset: 4, byteLength: 12 } );

        const content = await new Context( json, {} ).load();

        expect( readFloats( content.animations[0].channels[0].value_data, 3 ) ).toEqual( [ 0, 0, 0,  7, 8, 9 ] );
    } );

    test( "a skin inverseBindMatrices accessor with sparse values and no bufferView is read with the substitutions", async () => {
        // MAT4 2 要素のうち 2 番目を置き換える。values は 64 バイト (16 成分)
        const matrix = Array.from( { length: 16 }, ( _, k ) => k + 1 );
        const bytes = new Uint8Array( 4 + 64 );
        bytes.set( [ 1, 0, 0, 0 ], 0 );
        bytes.set( new Uint8Array( new Float32Array( matrix ).buffer ), 4 );
        const json = {
            asset: { version: "2.0" },
            scenes: [ { nodes: [ 0 ] } ],
            nodes: [ {} ],
            buffers: [ { byteLength: bytes.byteLength, uri: toDataUri( bytes ) } ],
            bufferViews: [ { buffer: 0, byteOffset: 0, byteLength: 1 }, { buffer: 0, byteOffset: 4, byteLength: 64 } ],
            accessors: [ { componentType: 5126, count: 2, type: "MAT4",
                           sparse: { count: 1, indices: { bufferView: 0, componentType: 5121 }, values: { bufferView: 1 } } } ],
            skins: [ { joints: [ 0 ], inverseBindMatrices: 0 } ],
        };

        const content = await new Context( json, {} ).load();

        expect( readFloats( content.skins[0].inverse_bind_matrices, 16 ) ).toEqual( [ ...new Array( 16 ).fill( 0 ), ...matrix ] );
    } );
} );
