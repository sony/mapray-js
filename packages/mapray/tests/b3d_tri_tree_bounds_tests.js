// TRI_TREE の走査はタイル内の値だけが頼りで、無検査だと細工タイル 1 個で範囲外読み出しや深い再帰 (TOTAL_STACK 32KB) が毎フレーム起きる。
// wasm/tests/b3dtile_tests.cpp は native ビルドなので、同梱 wasm での効き方をここで確かめる
import WasmTool from "../dist/es/WasmTool";
import B3dNative from "../dist/es/B3dNative";
import b3dtile_factory from "../dist/es/wasm/b3dtile.js";
import b3dtile_base64 from "../dist/es/wasm/b3dtile.wasm.js";


const FLAG_TRI_TREE = 1 << 8;

const CHILD_BRANCH = 0b01;
const CHILD_LEAF   = 0b10;

// find_ray_distance に渡す制限距離 (交差なしのときそのまま返る)
const RAY_LIMIT = 100;


function align4( n )
{
    return Math.ceil( n / 4 ) * 4;
}


function makeTriTreeTile( num_vertices, num_triangles, tblock_table, tree )
{
    const pos_bytes = align4( num_vertices * 3 * 2 );
    const tri_bytes = align4( num_triangles * 3 * 2 );
    const tbl_bytes = align4( tblock_table.length * 2 );

    const vecdata = new Uint8Array( 4 + 12 + pos_bytes + tri_bytes + 4 + tbl_bytes + tree.length );
    const dview   = new DataView( vecdata.buffer );

    dview.setUint16( 0, 1, true );  // DESCENDANTS TREE_SIZE = 1 word

    let off = 4;
    dview.setUint32( off, FLAG_TRI_TREE, true );  off += 4;
    dview.setUint32( off, num_vertices, true );   off += 4;
    dview.setUint32( off, num_triangles, true );  off += 4;

    // POSITIONS: clip 対象の領域に入る位置に置く
    for ( let v = 0; v < num_vertices; ++v ) {
        for ( let i = 0; i < 3; ++i ) {
            dview.setUint16( off + ( v * 3 + i ) * 2, 1000 * ( v + 1 ), true );
        }
    }
    off += pos_bytes;

    for ( let t = 0; t < num_triangles; ++t ) {
        for ( let i = 0; i < 3; ++i ) {
            dview.setUint16( off + ( t * 3 + i ) * 2, i, true );
        }
    }
    off += tri_bytes;

    dview.setUint32( off, tblock_table.length, true );  off += 4;
    for ( let i = 0; i < tblock_table.length; ++i ) {
        dview.setUint16( off + i * 2, tblock_table[i], true );
    }
    off += tbl_bytes;

    vecdata.set( tree, off );

    return vecdata;
}


function makeLeafTree( tree_size, num_blocks, bindices )
{
    const tree  = new Uint8Array( 4 + 4 + align4( bindices.length * 2 ) );
    const dview = new DataView( tree.buffer );

    dview.setUint16( 0, tree_size, true );
    dview.setUint16( 2, CHILD_LEAF, true );
    dview.setUint32( 4, num_blocks, true );

    for ( let i = 0; i < bindices.length; ++i ) {
        dview.setUint16( 8 + i * 2, bindices[i], true );
    }
    return tree;
}


function makeDeepTree( depth )
{
    const tree  = new Uint8Array( 4 * depth + 8 );
    const dview = new DataView( tree.buffer );

    for ( let d = 0; d < depth; ++d ) {
        // TREE_SIZE は末端の葉 (2 word) を含む
        dview.setUint16( 4 * d, depth - d + 2, true );
        dview.setUint16( 4 * d + 2, ( d + 1 < depth ) ? CHILD_BRANCH : CHILD_LEAF, true );
    }

    dview.setUint32( 4 * depth, 1, true );  // NUM_BLOCKS
    dview.setUint16( 4 * depth + 4, 0, true );  // BLOCK_INDICES[0]

    return tree;
}


/** 有効な TRI_TREE を持つタイル (異常系の対照) */
function makeValidTile()
{
    return makeTriTreeTile( 3, 3, [ 0, 1 ], makeLeafTree( 3, 1, [ 0 ] ) );
}


describe( "bounds checks of TRI_TREE in the bundled wasm", () => {

    let native;

    beforeAll( async () => {
        const em_module = await WasmTool.createEmObjectByBese64( b3dtile_base64, b3dtile_factory );
        native = new B3dNative( em_module );
    } );


    function clipPart( vecdata )
    {
        const handle = native.addBinary( vecdata );

        let result = null;
        native.clip( handle, [ 0, 0, 0 ], 0.5, {}, ( num_vertices, num_triangles ) => {
            result = { num_vertices, num_triangles };
        } );

        native.removeBinary( handle );
        return result;
    }


    function findRay( vecdata )
    {
        const handle = native.addBinary( vecdata );

        let result = null;
        native.findRayDistance( handle,
                                { position: [ 0.1, 0.1, 0 ], direction: [ 0, 0, 1 ] },
                                RAY_LIMIT,
                                [ 0, 0, 0 ], 1,
                                distance => { result = distance; } );

        native.removeBinary( handle );
        return result;
    }


    test.each( [
        [ "tblock_table in descending order",
          () => makeTriTreeTile( 3, 3, [ 2, 0 ], makeLeafTree( 3, 1, [ 0 ] ) ) ],
        [ "a leaf NUM_BLOCKS beyond the length of BLOCK_INDICES",
          () => makeTriTreeTile( 3, 3, [ 0, 1 ], makeLeafTree( 3, 0x10000000, [ 0 ] ) ) ],
        [ "a BLOCK_INDICES entry at or above num_tblocks",
          () => makeTriTreeTile( 3, 3, [ 0, 1 ], makeLeafTree( 3, 1, [ 0x7000 ] ) ) ],
        [ "a child marked BRANCH with no body",
          () => {
              const tree = new Uint8Array( 4 );
              const dview = new DataView( tree.buffer );
              dview.setUint16( 0, 1, true );
              dview.setUint16( 2, CHILD_BRANCH, true );
              return makeTriTreeTile( 3, 3, [ 0, 1 ], tree );
          } ],
        [ "TREE_SIZE larger than the tree area",
          () => {
              const tree = new Uint8Array( 12 );
              const dview = new DataView( tree.buffer );
              dview.setUint16( 0, 100, true );  // 400 バイト = 領域の外
              dview.setUint16( 2, CHILD_LEAF, true );
              dview.setUint32( 4, 4, true );    // インデックス 8 バイト分
              return makeTriTreeTile( 3, 3, [ 0, 1 ], tree );
          } ],
        [ "children that do not add up to TREE_SIZE",
          () => {
              const tree = new Uint8Array( 16 );
              const dview = new DataView( tree.buffer );
              dview.setUint16( 0, 4, true );  // 16 バイト。実際の子は 8 バイト
              dview.setUint16( 2, CHILD_LEAF, true );
              dview.setUint32( 4, 1, true );
              return makeTriTreeTile( 3, 3, [ 0, 1 ], tree );
          } ],
        [ "a branch chain that is too deep",
          () => makeTriTreeTile( 3, 3, [ 0, 1 ], makeDeepTree( 30 ) ) ],
    ] )( "a malformed tile (%s) returns an empty result instead of throwing", ( _label, makeTile ) => {
        let result;
        expect( () => { result = clipPart( makeTile() ); } ).not.toThrow();
        expect( result ).toEqual( { num_vertices: 0, num_triangles: 0 } );
    } );


    test( "a valid tile is still processed after a malformed tile", () => {
        expect( clipPart( makeTriTreeTile( 3, 3, [ 0, 1 ], makeLeafTree( 3, 1, [ 0x7000 ] ) ) ) )
            .toEqual( { num_vertices: 0, num_triangles: 0 } );

        // 同一 wasm インスタンスで続けて正常なタイルを処理する
        expect( clipPart( makeValidTile() ) ).toEqual( { num_vertices: 3, num_triangles: 1 } );
    } );


    test( "a branch chain within the depth limit is traversed", () => {
        expect( clipPart( makeTriTreeTile( 3, 3, [ 0, 1 ], makeDeepTree( 20 ) ) ) )
            .toEqual( { num_vertices: 3, num_triangles: 1 } );
    } );


    // レイ判定 (pick) も同じツリーを走査する
    test.each( [
        [ "a leaf NUM_BLOCKS beyond the length of BLOCK_INDICES",
          () => makeTriTreeTile( 3, 3, [ 0, 1 ], makeLeafTree( 3, 0x10000000, [ 0 ] ) ) ],
        [ "a BLOCK_INDICES entry at or above num_tblocks",
          () => makeTriTreeTile( 3, 3, [ 0, 1 ], makeLeafTree( 3, 1, [ 0x7000 ] ) ) ],
        [ "a branch chain that is too deep",
          () => makeTriTreeTile( 3, 3, [ 0, 1 ], makeDeepTree( 30 ) ) ],
    ] )( "a ray test on a malformed tile (%s) returns no intersection", ( _label, makeTile ) => {
        let distance;
        expect( () => { distance = findRay( makeTile() ); } ).not.toThrow();
        expect( distance ).toBe( RAY_LIMIT );
    } );

} );
