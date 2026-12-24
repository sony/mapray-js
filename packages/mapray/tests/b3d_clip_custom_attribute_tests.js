// clip は境界をまたぐ三角形を切って新しい頂点を作る。CustomAttribute は型が分からず補間できないので、
// 新しい頂点ごとに重心座標の重みが最大の角の値を使うことを同梱 wasm で確かめる
import WasmTool from "../dist/es/WasmTool";
import B3dNative from "../dist/es/B3dNative";
import b3dtile_factory from "../dist/es/wasm/b3dtile.js";
import b3dtile_base64 from "../dist/es/wasm/b3dtile.wasm.js";


const FLAG_CA_ARRAY = 1 << 2;

const CA_STRIDE = 4;

// 角ごとに値を変え、バイトの順序も見えるようにする
const CORNER_CA = [
    [ 0x11, 0x12, 0x13, 0x14 ],
    [ 0x21, 0x22, 0x23, 0x24 ],
    [ 0x31, 0x32, 0x33, 0x34 ],
];

// u16 格子での clip( [0, 0, 0], 0.5 ) の上限
const CLIP_UPPER_U16 = 0.5 * 65535;


function align4( n )
{
    return Math.ceil( n / 4 ) * 4;
}


/**
 * 三角形 1 個のタイル。角 0 は clip の内側、角 1 は x だけ外側、角 2 は y だけ外側
 */
function makeCrossingTile()
{
    const positions = [ [ 1000, 1000, 1000 ], [ 60000, 1000, 1000 ], [ 1000, 60000, 1000 ] ];
    const num_vertices = positions.length;

    const pos_bytes = align4( num_vertices * 3 * 2 );
    const tri_bytes = align4( 3 * 2 );
    const ca_bytes  = align4( CA_STRIDE * num_vertices );

    const vecdata = new Uint8Array( 4 + 12 + pos_bytes + tri_bytes + 4 + ca_bytes );
    const dview   = new DataView( vecdata.buffer );

    dview.setUint16( 0, 1, true );  // DESCENDANTS TREE_SIZE = 1 word

    let off = 4;
    dview.setUint32( off, FLAG_CA_ARRAY, true );  off += 4;
    dview.setUint32( off, num_vertices, true );   off += 4;
    dview.setUint32( off, 1, true );              off += 4;

    for ( let v = 0; v < num_vertices; ++v ) {
        for ( let i = 0; i < 3; ++i ) {
            dview.setUint16( off + ( v * 3 + i ) * 2, positions[v][i], true );
        }
    }
    off += pos_bytes;

    for ( let i = 0; i < 3; ++i ) {
        dview.setUint16( off + i * 2, i, true );
    }
    off += tri_bytes;

    dview.setUint32( off, CA_STRIDE, true );  off += 4;
    for ( let v = 0; v < num_vertices; ++v ) {
        vecdata.set( CORNER_CA[v], off + v * CA_STRIDE );
    }

    return vecdata;
}


describe( "custom attributes of triangles cut by clip in the bundled wasm", () => {

    let native;

    beforeAll( async () => {
        const em_module = await WasmTool.createEmObjectByBese64( b3dtile_base64, b3dtile_factory );
        native = new B3dNative( em_module );
    } );


    /** 出力頂点ごとの { x, y, ca } (出力は POSITIONS, TRIANGLES (u16), CA_STRIDE, CA_ARRAY の順) */
    function clipVertices( vecdata )
    {
        const handle = native.addBinary( vecdata );

        let vertices = null;
        native.clip( handle, [ 0, 0, 0 ], 0.5, { load_custom_attribute: true }, ( num_vertices, num_triangles, buffer, data ) => {
            const dview     = new DataView( buffer, data );
            const ca_offset = align4( num_vertices * 3 * 2 ) + align4( num_triangles * 3 * 2 ) + 4;

            vertices = [];
            for ( let v = 0; v < num_vertices; ++v ) {
                vertices.push( {
                    x:  dview.getUint16( v * 6, true ),
                    y:  dview.getUint16( v * 6 + 2, true ),
                    ca: Array.from( new Uint8Array( buffer, data + ca_offset + v * CA_STRIDE, CA_STRIDE ) ),
                } );
            }
        } );

        native.removeBinary( handle );
        return vertices;
    }


    // 切り口は辺 0-1 と辺 1-2 の x 境界上 (角 1 の重みが最大)、辺 1-2 と辺 0-2 の y 境界上 (角 2 の重みが最大) にでき、
    // 残りは角 0 そのもの。重みは手計算で 0.54 と 0.46 なので、境界上の頂点はどれも内側の角 0 の値にならない
    test( "each vertex of a cut triangle takes the custom attribute of the corner with the largest barycentric weight", () => {
        const vertices = clipVertices( makeCrossingTile() );

        expect( vertices ).toHaveLength( 5 );

        for ( const { x, y, ca } of vertices ) {
            if ( x >= Math.floor( CLIP_UPPER_U16 ) ) {
                expect( ca ).toEqual( CORNER_CA[1] );
            }
            else if ( y >= Math.floor( CLIP_UPPER_U16 ) ) {
                expect( ca ).toEqual( CORNER_CA[2] );
            }
            else {
                expect( [ x, y ] ).toEqual( [ 1000, 1000 ] );
                expect( ca ).toEqual( CORNER_CA[0] );
            }
        }
    } );


    test( "a cut triangle keeps the custom attributes of all three corners", () => {
        const values = clipVertices( makeCrossingTile() ).map( v => v.ca[0] ).sort();

        expect( values ).toEqual( [ 0x11, 0x21, 0x21, 0x31, 0x31 ] );
    } );

} );
