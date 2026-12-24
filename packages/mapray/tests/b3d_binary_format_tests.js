// tile_format 3 はヘッダが 4 バイト増え VECDATA_PART の開始が 8 → 12 へずれる。カーソル計算を誤ると wasm に 4 バイトずれた VECDATA が渡る
import B3dBinary from "../dist/es/B3dBinary";
import B3dScene from "../dist/es/B3dScene";
import B3dNative from "../dist/es/B3dNative";
import Mesh from "../dist/es/Mesh";
import WasmTool from "../dist/es/WasmTool";
import b3dtile_factory from "../dist/es/wasm/b3dtile.js";
import b3dtile_base64 from "../dist/es/wasm/b3dtile.wasm.js";
import { withLogger, collectLogs } from "./helpers/logs";
import { createGLStub } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub, createWebGPUDeviceStub, withWebGPUGlobals } from "./mocks/glenv-stub.js";


function createNativeMock()
{
    const calls = [];
    return {
        calls,
        addBinary: vecdata => {
            calls.push( {
                byte_offset: vecdata.byteOffset,
                byte_length: vecdata.byteLength,
                bytes: Array.from( vecdata ),
            } );
            return calls.length;  // handle
        },
    };
}


function makeVecdata( children, contents )
{
    const vecdata = new Uint8Array( 8 );
    const dview = new DataView( vecdata.buffer );
    dview.setUint16( 0, 1, true );          // TREE_SIZE
    dview.setUint16( 2, children, true );   // CHILDREN
    dview.setUint32( 4, contents, true );   // CONTENTS
    return vecdata;
}


function makeV2Tile( vecdata )
{
    const buffer = new ArrayBuffer( 8 + vecdata.byteLength );
    const dview = new DataView( buffer );
    dview.setUint32( 0, vecdata.byteLength, true );  // VECDATA_SIZE
    dview.setUint32( 4, 0, true );                   // TEXIMAGE_SIZE
    new Uint8Array( buffer, 8 ).set( vecdata );
    return buffer;
}


function makeV3Tile( vecdata, entries )
{
    const encoder = new TextEncoder();
    const encoded = entries.map( e => ( { fid: e.fid, bytes: encoder.encode( e.json ) } ) );

    let json_bytes = entries.length === 0 ? 0 : 4;  // JSON_COUNT
    for ( const e of encoded ) {
        json_bytes += 4 + 4 + 4 + e.bytes.byteLength;
    }

    const buffer = new ArrayBuffer( 12 + vecdata.byteLength + json_bytes );
    const dview = new DataView( buffer );
    dview.setUint32( 0, vecdata.byteLength, true );  // VECDATA_SIZE
    dview.setUint32( 4, 0, true );                   // TEXIMAGE_SIZE
    dview.setUint32( 8, json_bytes, true );          // JSON_SIZE
    new Uint8Array( buffer, 12, vecdata.byteLength ).set( vecdata );

    let cursor = 12 + vecdata.byteLength;
    if ( json_bytes > 0 ) {
        dview.setUint32( cursor, encoded.length, true );
        cursor += 4;
        for ( const e of encoded ) {
            dview.setUint32( cursor, e.fid[0], true );  cursor += 4;
            dview.setUint32( cursor, e.fid[1], true );  cursor += 4;
            dview.setUint32( cursor, e.bytes.byteLength, true );  cursor += 4;
            new Uint8Array( buffer, cursor, e.bytes.byteLength ).set( e.bytes );
            cursor += e.bytes.byteLength;
        }
    }
    return buffer;
}


const GLENV_MOCK = {};   // teximage が無いので参照されない


test( "B3dBinary.create reads VECDATA at offset 8 for tile_format 2", async () => {
    const vecdata = makeVecdata( 0, 3 );
    const native = createNativeMock();

    const binary = await B3dBinary.create( GLENV_MOCK, native, makeV2Tile( vecdata ), 2 );

    expect( native.calls.length ).toBe( 1 );
    expect( native.calls[0].byte_offset ).toBe( 8 );
    expect( native.calls[0].byte_length ).toBe( vecdata.byteLength );
    expect( native.calls[0].bytes ).toEqual( Array.from( vecdata ) );
    // v2 にカスタム JSON の表は無い
    expect( binary._custom_json_map ).toBeNull();
} );


test( "B3dBinary.create skips JSON_SIZE and reads VECDATA at offset 12 for tile_format 3", async () => {
    const vecdata = makeVecdata( 0, 3 );
    const native = createNativeMock();

    await B3dBinary.create( GLENV_MOCK, native, makeV3Tile( vecdata, [] ), 3 );

    expect( native.calls.length ).toBe( 1 );
    expect( native.calls[0].byte_offset ).toBe( 12 );
    expect( native.calls[0].byte_length ).toBe( vecdata.byteLength );
    expect( native.calls[0].bytes ).toEqual( Array.from( vecdata ) );
} );


// カスタム JSON の表は feature ID (uint32 ×2) をキーに引く。B3dScene が
// meshLoaded イベントの metadata.custom_json_map として読む値そのもの。
test( "B3dBinary.create builds the custom JSON map keyed by feature id for tile_format 3", async () => {
    const vecdata = makeVecdata( 0, 3 );
    const native = createNativeMock();
    const entries = [
        { fid: [ 1001, 0 ], json: '{"name":"A"}' },
        // JSON 長が 4 の倍数でないものを挟み、詰め物の無いことを固定する
        { fid: [ 1002, 7 ], json: '{"n":1}' },
        { fid: [ 4294967295, 4294967295 ], json: '{"日本語":"あ"}' },
    ];

    const binary = await B3dBinary.create( GLENV_MOCK, native, makeV3Tile( vecdata, entries ), 3 );

    // VECDATA の位置は JSON の有無で変わらない
    expect( native.calls[0].byte_offset ).toBe( 12 );
    expect( native.calls[0].bytes ).toEqual( Array.from( vecdata ) );

    const map = binary._custom_json_map;
    expect( map ).toBeInstanceOf( Map );
    expect( map.size ).toBe( 3 );
    expect( map.get( "1001,0" ) ).toBe( '{"name":"A"}' );
    expect( map.get( "1002,7" ) ).toBe( '{"n":1}' );
    expect( map.get( "4294967295,4294967295" ) ).toBe( '{"日本語":"あ"}' );
} );


// DESCENDANTS の CHILDREN ビット列の解釈。ずれたヘッダを読むと葉/空判定が変わるので、
// カーソル計算の正しさを別の角度から押さえる。
test( "B3dBinary reads the child node types out of the DESCENDANTS bits", async () => {
    // 子 0 = VOID(0)、子 1 = 枝(2)、他は VOID
    const children = ( 2 << 2 );
    const binary = await B3dBinary.create(
        GLENV_MOCK, createNativeMock(), makeV3Tile( makeVecdata( children, 0 ), [] ), 3 );

    expect( binary.isVoidArea( 0 ) ).toBe( true );
    expect( binary.isVoidArea( 1 ) ).toBe( false );
    expect( binary.isVoidArea( 7 ) ).toBe( true );
    expect( binary.isLeaf() ).toBe( false );

    // 全子 VOID なら葉
    const leaf = await B3dBinary.create(
        GLENV_MOCK, createNativeMock(), makeV3Tile( makeVecdata( 0, 0 ), [] ), 3 );
    expect( leaf.isLeaf() ).toBe( true );
} );


/** bufferSubData に渡された中身と書き込み位置を VBO ごとに覚える GL */
function createRecordingGLEnv()
{
    const contents = new Map();
    let bound = null;
    const stub = createGLStub();
    stub.gl.createBuffer = () => ( {} );
    stub.gl.bindBuffer = ( _target, vbo ) => { bound = vbo; };
    stub.gl.bufferSubData = ( _target, offset, data ) => { contents.set( bound, { data, offset } ); };
    return { glenv: createGLEnvStub( stub ), contents };
}


/**
 * clip() の結果として、CA_ARRAY 付きの 1 三角形を返す native
 *
 * ca_stride は出力の CA_STRIDE 欄の値 (wasm はタイルの値を書く)。fid_entries を渡すと palette と三角形の index 0 を後ろに置く。
 * declared_fid_entries は palette の数の欄に書く値 (省略すると fid_entries)
 */
function createClippingNativeMock( ca_bytes, { ca_stride = ca_bytes.length / 3, fid_entries = 0, declared_fid_entries = fid_entries } = {} )
{
    const num_vertices = 3;
    const pos_bytes = align4( num_vertices * 3 * 2 );
    const tri_bytes = align4( 3 * 2 );
    const ca_end = pos_bytes + tri_bytes + 4 + align4( ca_stride * num_vertices );
    const fid_bytes = fid_entries > 0 ? 4 + 8 * fid_entries + 4 : 0;
    const buffer = new ArrayBuffer( Math.max( ca_end, pos_bytes + tri_bytes + 4 + align4( ca_bytes.length ) ) + fid_bytes );
    new Uint16Array( buffer, pos_bytes, 3 ).set( [ 0, 1, 2 ] );
    new Uint32Array( buffer, pos_bytes + tri_bytes, 1 )[0] = ca_stride;
    new Uint8Array( buffer, pos_bytes + tri_bytes + 4 ).set( ca_bytes );
    if ( fid_entries > 0 ) {
        new Uint32Array( buffer, ca_end, 1 )[0] = declared_fid_entries;
        new Uint32Array( buffer, ca_end + 4, 2 * fid_entries ).fill( 1 );
    }
    return {
        addBinary: () => 1,
        clip: ( _handle, _origin, _size, _options, fn ) => { fn( num_vertices, 1, buffer, 0 ); },
    };
}


function align4( n )
{
    return Math.ceil( n / 4 ) * 4;
}


/** GL が頂点属性として読む値 (vertexAttribPointer は component_type の解釈で float にする) */
function attributeValuesSeenByGL( attribute, contents )
{
    const { data: src, offset } = contents.get( attribute.mesh_buffer.buffer.handle );
    expect( offset ).toBe( 0 );
    const view = attribute.component_type === Mesh.ComponentType.INT ? Int32Array
               : attribute.component_type === Mesh.ComponentType.UNSIGNED_INT ? Uint32Array : null;
    expect( view ).not.toBeNull();
    return Array.from( new view( src.buffer, src.byteOffset, src.byteLength / 4 ) );
}


// info.type 4〜7 は符号付き整数。1・2 バイトの値を符号拡張しないと -1 が 255 / 65535 になり、
// UNSIGNED_INT で登録すると 4 バイトの -1 も 4294967295 として読まれる
test( "B3dBinary.clip keeps the sign of 1, 2 and 4 byte signed custom attributes", async () => {
    const CONTENTS_CA_ARRAY = 4;
    const native = createClippingNativeMock( [
        // 頂点ごとに a_s8 (1 バイト)、a_s16 (2 バイト)、a_s32 (4 バイト) を並べる
        0xFF,  0xFE, 0xFF,  0xFD, 0xFF, 0xFF, 0xFF,   // -1, -2,     -3
        0xFF,  0x00, 0x80,  0x00, 0x00, 0x00, 0x80,   // -1, -32768, -2^31
        0xFF,  0xFF, 0x7F,  0x07, 0x00, 0x00, 0x00,   // -1, 32767,  7
    ] );
    const { glenv, contents } = createRecordingGLEnv();
    const binary = await B3dBinary.create( glenv, native, makeV2Tile( makeVecdata( 0, CONTENTS_CA_ARRAY ) ), 2 );
    const scene = {
        custom_attribute_info: [
            { name: "a_s8",  type: 4, stride: 1 },
            { name: "a_s16", type: 4, stride: 2 },
            { name: "a_s32", type: 4, stride: 4 },
        ],
        options: { load_custom_attribute: true },
    };

    const attributes = binary.clip( [ 0, 0, 0 ], 1, scene ).attribute_data;

    expect( attributeValuesSeenByGL( attributes.a_s8, contents ) ).toEqual( [ -1, -1, -1 ] );
    expect( attributeValuesSeenByGL( attributes.a_s16, contents ) ).toEqual( [ -2, -32768, 32767 ] );
    expect( attributeValuesSeenByGL( attributes.a_s32, contents ) ).toEqual( [ -3, -2147483648, 7 ] );
} );



const CONTENTS_CA_ARRAY = 4;
const CONTENTS_FID_DATA = 1 << 7;


/** viewer を省くと、ログを受けて console に出さない viewer を付ける */
function b3dSceneStub( options, viewer )
{
    if ( !viewer ) {
        viewer = withLogger();
        collectLogs( viewer );
    }
    // log は本物の B3dScene.log を通す。custom_attribute_info と options は getter なので値で上書きする
    return Object.create( B3dScene.prototype, {
        custom_attribute_info: { value: [ { name: "a_value", type: 8, stride: 4 } ] },
        options:               { value: options },
        _owner:                { value: { viewer } },
    } );
}


function clipWithCustomAttributes( native, contents, options, scene = b3dSceneStub( options ) )
{
    const { glenv } = createRecordingGLEnv();
    return B3dBinary.create( glenv, native, makeV2Tile( makeVecdata( 0, contents ) ), 2 ).then( binary => binary.clip( [ 0, 0, 0 ], 1, scene ) );
}


// wasm は出力をタイルの CA_STRIDE で並べる。メタデータの stride と違えば属性も後ろの FID も読み違える
test( "B3dBinary.clip drops custom attributes and feature ids when the tile CA_STRIDE differs from the declared stride", async () => {
    const options = { load_custom_attribute: true, load_feature_id_attribute: true };
    const ca = new Uint8Array( 3 * 8 );
    const matching = await clipWithCustomAttributes(
        createClippingNativeMock( ca.subarray( 0, 12 ), { ca_stride: 4, fid_entries: 1 } ), CONTENTS_CA_ARRAY | CONTENTS_FID_DATA, options );
    const mismatching = await clipWithCustomAttributes(
        createClippingNativeMock( ca, { ca_stride: 8, fid_entries: 1 } ), CONTENTS_CA_ARRAY | CONTENTS_FID_DATA, options );

    expect( Object.keys( matching.attribute_data ) ).toEqual( expect.arrayContaining( [ "a_value", "a_feature_index" ] ) );
    expect( mismatching.attribute_data.a_value ).toBeUndefined();
    expect( mismatching.attribute_data.a_feature_index ).toBeUndefined();
    expect( mismatching.b3d_feature_palette ).toBeUndefined();
} );



test( "B3dBinary.clip reports a CA_STRIDE mismatch to the viewer log once per B3D scene", async () => {
    const options = { load_custom_attribute: true };
    const viewer = withLogger();
    const logs = collectLogs( viewer );
    const scene = b3dSceneStub( options, viewer );
    const other = b3dSceneStub( options, viewer );
    const mismatching = () => createClippingNativeMock( new Uint8Array( 3 * 8 ), { ca_stride: 8 } );

    await clipWithCustomAttributes( mismatching(), CONTENTS_CA_ARRAY, options, scene );
    await clipWithCustomAttributes( mismatching(), CONTENTS_CA_ARRAY, options, scene );
    await clipWithCustomAttributes( mismatching(), CONTENTS_CA_ARRAY, options, other );

    expect( logs.map( item => [ item.code, item.level, item.source ] ) ).toEqual( [
        [ "invalid_value", "warning", "b3d" ],
        [ "invalid_value", "warning", "b3d" ],
    ] );
    expect( logs.map( item => item.target ) ).toEqual( [ scene, other ] );
    expect( logs[0].message ).toContain( "CA_STRIDE (8)" );
} );


test( "B3dBinary.clip reports a feature id palette beyond 2^24 entries to the viewer log and drops the feature ids", async () => {
    const options = { load_custom_attribute: true, load_feature_id_attribute: true };
    const viewer = withLogger();
    const logs = collectLogs( viewer );
    const scene = b3dSceneStub( options, viewer );

    const mesh = await clipWithCustomAttributes(
        createClippingNativeMock( new Uint8Array( 12 ), { ca_stride: 4, fid_entries: 1, declared_fid_entries: 16777217 } ),
        CONTENTS_CA_ARRAY | CONTENTS_FID_DATA, options, scene );

    expect( mesh.attribute_data.a_feature_index ).toBeUndefined();
    expect( logs.map( item => [ item.code, item.level, item.source ] ) ).toEqual( [ [ "exceeded_limit", "warning", "b3d" ] ] );
    expect( logs[0].target ).toBe( scene );
} );



/** 頂点 6 個・三角形 4 個、CA は頂点ごとに uint32 1 個 (頂点番号 × 10) の VECDATA。原点側 1/8 の立方体には 0・1 が内側、2 がまたぐ、3 が外側 */
function makeClipTileVecdata()
{
    const positions = [ [ 1000, 1000, 1000 ], [ 5000, 1000, 1000 ], [ 1000, 5000, 1000 ],
                        [ 40000, 1000, 1000 ], [ 40000, 5000, 1000 ], [ 50000, 1000, 1000 ] ];
    const triangles = [ [ 0, 1, 2 ], [ 2, 1, 0 ], [ 0, 3, 2 ], [ 3, 5, 4 ] ];
    const pos_bytes = align4( positions.length * 6 );
    const tri_bytes = align4( triangles.length * 6 );
    const vecdata = new Uint8Array( 16 + pos_bytes + tri_bytes + 4 + 4 * positions.length );
    const dview = new DataView( vecdata.buffer );
    dview.setUint16( 0, 1, true );                            // TREE_SIZE
    dview.setUint32( 4, CONTENTS_CA_ARRAY, true );
    dview.setUint32( 8, positions.length, true );
    dview.setUint32( 12, triangles.length, true );
    positions.flat().forEach( ( v, i ) => dview.setUint16( 16 + 2 * i, v, true ) );
    triangles.flat().forEach( ( v, i ) => dview.setUint16( 16 + pos_bytes + 2 * i, v, true ) );
    const ca = 16 + pos_bytes + tri_bytes;
    dview.setUint32( ca, 4, true );                           // CA_STRIDE
    positions.forEach( ( _p, v ) => dview.setUint32( ca + 4 + 4 * v, 10 * v, true ) );
    return vecdata;
}


// タイル全体を含まない領域では wasm の Clipper が出力を組み直す。CA_STRIDE の欄を書かないと 0 のままで、正しいタイルの CA も捨てられる
test( "B3dBinary.clip keeps custom attributes of a partially clipped tile with the bundled wasm", async () => {
    const native = new B3dNative( await WasmTool.createEmObjectByBese64( b3dtile_base64, b3dtile_factory ) );
    const { glenv, contents } = createRecordingGLEnv();
    const binary = await B3dBinary.create( glenv, native, makeV2Tile( makeClipTileVecdata() ), 2 );
    const scene = {
        custom_attribute_info: [ { name: "a_value", type: 8, stride: 4 } ],
        options: { load_custom_attribute: true },
    };

    const mesh = binary.clip( [ 0, 0, 0 ], 0.5, scene );

    const values = attributeValuesSeenByGL( mesh.attribute_data.a_value, contents );
    expect( values.length ).toBeGreaterThan( 3 );
    // 内側の頂点 0〜2 の値はそのまま残る (切り口に足される頂点の値はここでは見ない)
    expect( values ).toEqual( expect.arrayContaining( [ 0, 10, 20 ] ) );
} );


// --- バックエンドが読む頂点フォーマットと、flat の頂点 ---------------------------

const CONTENTS_N_ARRAY = 1;
const CLIP_POSITIONS = [ 1000, 2000, 3000, 4000, 5000, 6000, 7000, 8000, 9000, 10000, 11000, 12000, 65535, 0, 32768 ];
const CLIP_NORMALS   = [ 127, 0, 0, 0, 127, 0, 0, 0, 127, -127, 0, 0, 0, -127, 0 ];
const CLIP_TRIANGLES = [ 0, 1, 2, 2, 1, 3, 3, 4, 2 ];


/** clip() の結果として、頂点 5 個・三角形 3 個を返す native。法線と、三角形ごとに別の feature を持つ */
function createNormalNativeMock( with_fid )
{
    const pos_bytes = align4( CLIP_POSITIONS.length * 2 );
    const tri_bytes = align4( CLIP_TRIANGLES.length * 2 );
    const n_bytes   = align4( CLIP_NORMALS.length );
    const fid_bytes = with_fid ? 4 + 8 * 3 + align4( 3 * 2 ) : 0;
    const buffer = new ArrayBuffer( pos_bytes + tri_bytes + n_bytes + fid_bytes );
    new Uint16Array( buffer, 0, CLIP_POSITIONS.length ).set( CLIP_POSITIONS );
    new Uint16Array( buffer, pos_bytes, CLIP_TRIANGLES.length ).set( CLIP_TRIANGLES );
    new Int8Array( buffer, pos_bytes + tri_bytes, CLIP_NORMALS.length ).set( CLIP_NORMALS );
    if ( with_fid ) {
        const at = pos_bytes + tri_bytes + n_bytes;
        new Uint32Array( buffer, at, 1 )[0] = 3;
        new Uint32Array( buffer, at + 4, 6 ).set( [ 10, 0, 11, 0, 12, 0 ] );
        new Uint16Array( buffer, at + 28, 3 ).set( [ 0, 1, 2 ] );
    }
    return {
        addBinary: () => 1,
        clip: ( _handle, _origin, _size, _options, fn ) => { fn( 5, 3, buffer, 0 ); },
    };
}


/** 法線つきの 1 タイルを切り出し、頂点とインデックスのバッファへ書いた値を返す */
async function clipNormals( glenv, bytesOf, with_fid )
{
    const contents = CONTENTS_N_ARRAY | ( with_fid ? CONTENTS_FID_DATA : 0 );
    const binary = await B3dBinary.create( glenv, createNormalNativeMock( with_fid ), makeV2Tile( makeVecdata( 0, contents ) ), 2 );
    const mesh = binary.clip( [ 0, 0, 0 ], 1, { custom_attribute_info: [], options: { load_feature_id_attribute: with_fid } } );
    const values = ( entry, View ) => {
        const bytes = bytesOf( entry.mesh_buffer.buffer.handle );
        return Array.from( new View( bytes.buffer, bytes.byteOffset, Math.floor( bytes.byteLength / View.BYTES_PER_ELEMENT ) ) );
    };
    const { a_position, a_normal } = mesh.attribute_data;
    return {
        position: { num_components: a_position.num_components, values: values( a_position, Uint16Array ).slice( 0, 5 * a_position.num_components ) },
        normal:   { num_components: a_normal.num_components,   values: values( a_normal, Int8Array ).slice( 0, 5 * a_normal.num_components ) },
        indices:  values( mesh.index_data, Uint16Array ).slice( 0, mesh.index_data.num_indices ),
    };
}


/** 4 成分目を `w` にした頂点 */
function withW( values, w )
{
    return values.flatMap( ( v, i ) => i % 3 === 2 ? [ v, w ] : [ v ] );
}


// GL の flat 補間は最後の頂点の値を取る。ベイクは feature を最後の頂点に置くので、巡回させない
test.each( [ false, true ] )( "on WebGL2 B3dBinary.clip gives GL 3 component positions and normals as they are, and keeps the triangle order (feature ids %s)", async with_fid => {
    const { glenv, contents } = createRecordingGLEnv();
    const clipped = await clipNormals( glenv, handle => {
        const { data } = contents.get( handle );
        return new Uint8Array( data.buffer, data.byteOffset, data.byteLength );
    }, with_fid );

    expect( clipped.position ).toEqual( { num_components: 3, values: CLIP_POSITIONS } );
    expect( clipped.normal ).toEqual( { num_components: 3, values: CLIP_NORMALS } );
    // ベイクは、三角形の feature を持つ頂点 (feature 0・1・2 の頂点 2・3・4) が最後に来るよう並べる
    expect( clipped.indices ).toEqual( with_fid ? [ 0, 1, 2, 2, 1, 3, 2, 3, 4 ] : CLIP_TRIANGLES );
} );


// WebGPU には 3 成分の unorm16 / snorm8 が無い。4 成分目は w = 1 の位置 (65535) と、正規化した最大の 127
test.each( [ false, true ] )( "on WebGPU B3dBinary.clip packs positions and normals to 4 components, and moves the baked vertex first (feature ids %s)", async with_fid => {
    const device = createWebGPUDeviceStub();
    const glenv = createGLEnvStub( createGLStub(), { backend: "webgpu", _device: device } );
    const clipped = await withWebGPUGlobals( () => clipNormals( glenv, handle => device.device.writes.get( handle ).bytes, with_fid ) );

    expect( clipped.position ).toEqual( { num_components: 4, values: withW( CLIP_POSITIONS, 65535 ) } );
    expect( clipped.normal ).toEqual( { num_components: 4, values: withW( CLIP_NORMALS, 127 ) } );
    // @interpolate(flat) は最初の頂点の値を取るので、ベイクしたときだけ各三角形の最後の頂点を先頭へ巡回させる
    expect( clipped.indices ).toEqual( with_fid ? [ 2, 0, 1, 3, 2, 1, 4, 2, 3 ] : CLIP_TRIANGLES );
} );


// clip() が作るバッファは他のメッシュと共有しないので、メッシュを破棄したら解放される
test( "B3dBinary.clip returns a mesh that deletes its index and attribute buffers when disposed", async () => {
    const stub = createGLStub();
    const glenv = createGLEnvStub( stub );
    const binary = await B3dBinary.create( glenv, createNormalNativeMock( false ), makeV2Tile( makeVecdata( 0, CONTENTS_N_ARRAY ) ), 2 );
    const mesh = binary.clip( [ 0, 0, 0 ], 1, { custom_attribute_info: [], options: { load_feature_id_attribute: false } } );
    expect( stub.of( "deleteBuffer" ) ).toHaveLength( 0 );

    mesh.dispose();

    // インデックス、a_position、a_normal
    expect( stub.of( "deleteBuffer" ) ).toHaveLength( 3 );
} );
