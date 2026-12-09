// clip は TRIANGLES の値をそのまま POSITIONS の添字に使うので、num_vertices と突き合わせないと範囲外の索引 (0xFFFF 等) で隣接ヒープが頂点バッファに混ざる。
// wasm/tests/b3dtile_tests.cpp は native ビルドなので、同梱 wasm での効き方をここで確かめる
import WasmTool from "../dist/es/WasmTool";
import B3dNative from "../dist/es/B3dNative";
import b3dtile_factory from "../dist/es/wasm/b3dtile.js";
import b3dtile_base64 from "../dist/es/wasm/b3dtile.wasm.js";


const FLAG_TRI_TREE = 1 << 8;
const CHILD_LEAF = 0b10;


function align4( n )
{
    return Math.ceil( n / 4 ) * 4;
}


function makeTriTreeTile( num_vertices, triangles, tblock_table, tree )
{
    const num_triangles = triangles.length;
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
            dview.setUint16( off + ( t * 3 + i ) * 2, triangles[t][i], true );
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


/** 有効な三角形 1 枚だけのタイル (異常系の対照) */
function makeValidTile()
{
    return makeTriTreeTile( 3, [ [ 0, 1, 2 ] ], [ 0 ], makeLeafTree( 3, 1, [ 0 ] ) );
}


describe( "bounds checks of triangle corner indices in the bundled wasm", () => {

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


    // 葉の BLOCK_INDICES に両ブロックを入れないと細工した 2 ブロック目が走査されない
    test.each( [
        [ "0xFFFF, the largest 16-bit index",
          () => makeTriTreeTile( 3, [ [ 0, 1, 2 ], [ 0xFFFF, 0, 1 ] ], [ 0, 1 ], makeLeafTree( 3, 2, [ 0, 1 ] ) ) ],
        [ "equal to num_vertices, the smallest out-of-range value",
          () => makeTriTreeTile( 3, [ [ 0, 1, 2 ], [ 3, 0, 1 ] ], [ 0, 1 ], makeLeafTree( 3, 2, [ 0, 1 ] ) ) ],
    ] )( "a tile with an out-of-range corner index (%s) returns an empty result instead of throwing", ( _label, makeTile ) => {
        let result;
        expect( () => { result = clipPart( makeTile() ); } ).not.toThrow();
        expect( result ).toEqual( { num_vertices: 0, num_triangles: 0 } );
    } );


    test( "a valid tile is still processed after a tile with out-of-range corner indices", () => {
        expect( clipPart( makeTriTreeTile( 3, [ [ 0xFFFF, 0, 1 ] ], [ 0 ], makeLeafTree( 3, 1, [ 0 ] ) ) ) )
            .toEqual( { num_vertices: 0, num_triangles: 0 } );

        // 同一 wasm インスタンスで続けて正常なタイルを処理する
        expect( clipPart( makeValidTile() ) ).toEqual( { num_vertices: 3, num_triangles: 1 } );
    } );

} );
