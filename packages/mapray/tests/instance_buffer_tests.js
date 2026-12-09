// InstanceBuffer のユニットテスト。
//
// CPU 側配列のパッキング (64 B + 名前付き属性の区画 16 B / インスタンス) と名前付き属性の区画への詰め方、両 VBO の pending range の結合と
// マスタ VBO から描くフレーム毎の交代、instanced 描画後の divisor の後始末を GL スタブの呼び出し列で
// 固定する。divisor は VAO 無しでは location に残るため、instanced 描画の直後に
// 通常描画を行う並びを必ず含める。
import { createGLStub } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub } from "./mocks/glenv-stub.js";
import Material from "../dist/es/Material";
import Mesh from "../dist/es/Mesh";
import InstanceBuffer from "../dist/es/InstanceBuffer";


// --- ヘルパー ---------------------------------------------------------

const STRIDE = 64;

// 4 成分の float の属性 "value" を 1 つ持つレイアウト (レコードは 80 B)
const VALUE_LAYOUT = InstanceBuffer.createLayout( [ { name: "value", size: 4, unorm8: false, default: [0, 0, 0, 0] } ] );
const VALUE = VALUE_LAYOUT.attributes.get( "value" );

function declare( name, size, unorm8 = false, value = new Array( size ).fill( 0 ) )
{
    return { name, size, unorm8, default: value };
}

/**
 * getActiveAttrib が attribs の順で列挙するプログラムを持つ Material を作る。
 * 属性はコンストラクタで読まれるので、同じ stub に対して attribs を変えて
 * 複数のマテリアルを作れる。
 */
function createMaterial( stub, glenv, attribs )
{
    stub.gl.getProgramParameter = ( _program, pname ) => {
        if ( pname === stub.gl.LINK_STATUS ) return true;
        if ( pname === stub.gl.ACTIVE_ATTRIBUTES ) return attribs.length;
        return 0;
    };
    stub.gl.getActiveAttrib = ( _program, i ) => (
        { name: attribs[i].name, type: stub.gl.FLOAT, size: 1 }
    );
    stub.gl.getAttribLocation = ( _program, name ) => {
        const found = attribs.find( a => a.name === name );
        return found ? found.location : -1;
    };
    return new Material( glenv, "vs", "fs" );
}


function createGLEnv()
{
    const stub = createGLStub();
    const glenv = createGLEnvStub( stub );
    return { stub, glenv };
}


/** 三角形 1 枚のインデックス付き PN メッシュ */
function createMesh( glenv )
{
    return new Mesh( glenv, { vtype: "PN", vertices: new Float32Array( 3 * 6 ), indices: [0, 1, 2] } );
}


/** 列優先 4×4 (m[col*4 + row] = 1 + col*4 + row) */
function sequentialMatrix( start = 1 )
{
    return Float32Array.from( { length: 16 }, ( _, k ) => start + k );
}


function floatsOf( buffer, index )
{
    const f = buffer.data;
    const base = index * buffer.float_stride;
    return Array.from( f.subarray( base, base + buffer.float_stride ) );
}


function colorBytesOf( buffer, index )
{
    const u8 = new Uint8Array( buffer.data.buffer );
    const base = index * buffer.byte_stride + 48;
    return Array.from( u8.subarray( base, base + 4 ) );
}


/** bufferSubData の呼び出しを [ { buffer, dst, src, length } ] に整形する */
function subDataUploads( stub )
{
    const uploads = [];
    let bound = null;
    for ( const call of stub.calls ) {
        if ( call.name === "bindBuffer" && call.args[0] === stub.gl.ARRAY_BUFFER ) {
            bound = call.args[1];
        }
        else if ( call.name === "bufferSubData" ) {
            // GpuBuffer.write は転送する範囲をマスタ配列の部分配列で渡す (src はその先頭のバイト位置)
            const view = call.args[2];
            uploads.push( { buffer: bound, dst: call.args[1], src: view.byteOffset, length: view.byteLength } );
        }
    }
    return uploads;
}


// --- パッキング ---------------------------------------------------------

test( "packs 64 bytes per instance with identity, white and a zero LOD slot when no attribute is declared", () => {
    const buffer = new InstanceBuffer( 3 );

    expect( InstanceBuffer.BASE_BYTES ).toBe( 64 );
    expect( [ buffer.byte_stride, buffer.float_stride ] ).toEqual( [ 64, 16 ] );
    expect( buffer.data.byteLength ).toBe( 3 * 64 );

    for ( let i = 0; i < 3; ++i ) {
        const f = floatsOf( buffer, i );
        expect( f.length ).toBe( 16 );
        expect( f.slice( 0, 12 ) ).toEqual( [1, 0, 0, 0,  0, 1, 0, 0,  0, 0, 1, 0] );
        expect( f.slice( 13, 16 ) ).toEqual( [0, 0, 0] );
        expect( colorBytesOf( buffer, i ) ).toEqual( [255, 255, 255, 255] );
    }
} );


test( "each attribute slot adds 16 bytes so the record stays a multiple of 16 bytes", () => {
    const one = new InstanceBuffer( 2, InstanceBuffer.createLayout( [ declare( "a", 3 ) ] ) );
    const two = new InstanceBuffer( 2, InstanceBuffer.createLayout( [ declare( "a", 4 ), declare( "b", 1, true ) ] ) );
    expect( [ one.byte_stride, two.byte_stride ] ).toEqual( [ 80, 96 ] );
    expect( [ one.data.byteLength, two.data.byteLength ] ).toEqual( [ 160, 192 ] );
    for ( const buffer of [ one, two ] ) expect( buffer.byte_stride % 16 ).toBe( 0 );
} );


test( "stores a column-major matrix as three row vectors", () => {
    const buffer = new InstanceBuffer( 3 );
    buffer.setTransform( 1, sequentialMatrix() );

    const f = floatsOf( buffer, 1 );
    expect( f.slice( 0, 4 ) ).toEqual( [1, 5, 9, 13] );
    expect( f.slice( 4, 8 ) ).toEqual( [2, 6, 10, 14] );
    expect( f.slice( 8, 12 ) ).toEqual( [3, 7, 11, 15] );

    // 隣のインスタンスは触らない
    expect( floatsOf( buffer, 0 ).slice( 0, 12 ) ).toEqual( [1, 0, 0, 0,  0, 1, 0, 0,  0, 0, 1, 0] );
    expect( floatsOf( buffer, 2 ).slice( 0, 12 ) ).toEqual( [1, 0, 0, 0,  0, 1, 0, 0,  0, 0, 1, 0] );
} );


test( "bulk setters convert every instance from the offset", () => {
    const buffer = new InstanceBuffer( 4 );

    const transforms = new Float32Array( 32 );
    transforms.set( sequentialMatrix( 1 ), 0 );
    transforms.set( sequentialMatrix( 101 ), 16 );
    buffer.setTransforms( 1, transforms );
    expect( floatsOf( buffer, 1 ).slice( 0, 4 ) ).toEqual( [1, 5, 9, 13] );
    expect( floatsOf( buffer, 2 ).slice( 0, 4 ) ).toEqual( [101, 105, 109, 113] );
    expect( floatsOf( buffer, 3 ).slice( 0, 4 ) ).toEqual( [1, 0, 0, 0] );

    buffer.setColors( 2, new Float32Array( [0, 0, 0, 1,  1, 0, 1, 0] ) );
    expect( colorBytesOf( buffer, 2 ) ).toEqual( [0, 0, 0, 255] );
    expect( colorBytesOf( buffer, 3 ) ).toEqual( [255, 0, 255, 0] );

    const attributed = new InstanceBuffer( 4, VALUE_LAYOUT );
    attributed.setAttributes( VALUE, 1, new Float32Array( [1, 2, 3, 4,  5, 6, 7, 8] ) );
    expect( floatsOf( attributed, 0 ).slice( 16 ) ).toEqual( [0, 0, 0, 0] );
    expect( floatsOf( attributed, 1 ).slice( 16 ) ).toEqual( [1, 2, 3, 4] );
    expect( floatsOf( attributed, 2 ).slice( 16 ) ).toEqual( [5, 6, 7, 8] );
    expect( floatsOf( attributed, 3 ).slice( 16 ) ).toEqual( [0, 0, 0, 0] );
} );


test( "quantizes colors to RGBA8 with clamping", () => {
    const buffer = new InstanceBuffer( 1 );
    buffer.setColor( 0, [0.5, 1.0, -1.0, 2.0] );
    expect( colorBytesOf( buffer, 0 ) ).toEqual( [128, 255, 0, 255] );

    // float の属性は量子化しない
    const attributed = new InstanceBuffer( 1, VALUE_LAYOUT );
    attributed.setAttribute( VALUE, 0, [0.25, -3, 1e6, 0] );
    expect( floatsOf( attributed, 0 ).slice( 16 ) ).toEqual( [0.25, -3, 1e6, 0] );
} );


test( "rejects out-of-range indices, offsets and lengths", () => {
    expect( () => new InstanceBuffer( 0 ) ).toThrow();
    expect( () => new InstanceBuffer( 1.5 ) ).toThrow();

    const buffer = new InstanceBuffer( 4 );
    expect( () => buffer.setTransform( -1, sequentialMatrix() ) ).toThrow();
    expect( () => buffer.setTransform( 4, sequentialMatrix() ) ).toThrow();
    expect( () => buffer.setColor( 1.5, [1, 1, 1, 1] ) ).toThrow();
    const attributed = new InstanceBuffer( 4, VALUE_LAYOUT );
    expect( () => attributed.setAttribute( VALUE, 4, [0, 0, 0, 0] ) ).toThrow();
    expect( () => attributed.getAttribute( VALUE, -1, new Float32Array( 4 ) ) ).toThrow();

    expect( () => buffer.setTransforms( 3, new Float32Array( 32 ) ) ).toThrow();  // 3 + 2 > 4
    expect( () => buffer.setTransforms( 0, new Float32Array( 15 ) ) ).toThrow();  // 16 の倍数でない
    expect( () => buffer.setTransforms( -1, new Float32Array( 16 ) ) ).toThrow();
    expect( () => buffer.setColors( 2, new Float32Array( 12 ) ) ).toThrow();      // 2 + 3 > 4
    expect( () => attributed.setAttributes( VALUE, 0, new Float32Array( 6 ) ) ).toThrow();   // 4 の倍数でない
    expect( () => attributed.setAttributes( VALUE, 3, new Float32Array( 8 ) ) ).toThrow();   // 3 + 2 > 4

    // 境界ちょうどは通る
    expect( () => buffer.setTransforms( 2, new Float32Array( 32 ) ) ).not.toThrow();
    expect( () => buffer.setColors( 0, new Float32Array( 16 ) ) ).not.toThrow();
} );


// --- ダブルバッファと dirty range --------------------------------------

// マスタ VBO への転送と交代は、フレームで初めてマスタ VBO から描くときに起きる

/** beginFrame の後にマスタ VBO から draws 回描く 1 フレームを進める関数 */
function createFramer( stub, glenv, buffer )
{
    const material = createMaterial( stub, glenv, INSTANCED_ATTRIBS );
    const mesh = createMesh( glenv );
    return ( draws = 1 ) => {
        buffer.beginFrame( glenv );
        for ( let i = 0; i < draws; ++i ) {
            buffer.vertexBinding();
        }
    };
}


test( "the first frame uploads the whole array to both VBOs and leaves nothing pending", () => {
    const { stub, glenv } = createGLEnv();
    const buffer = new InstanceBuffer( 5 );
    buffer.setTransform( 4, sequentialMatrix() );  // 生成前の書き込みは初期アップロードに含まれる
    const frame = createFramer( stub, glenv, buffer );
    stub.clear();

    frame();

    // 確保 (bufferData) の直後に全体を 1 回書き込む (GpuBuffer.write)
    const full = stub.of( "bufferData" );
    expect( full.length ).toBe( 2 );
    for ( const call of full ) {
        expect( call.args[1] ).toBe( 5 * STRIDE );
        expect( call.args[2] ).toBe( stub.gl.DYNAMIC_DRAW );
    }
    const initial = subDataUploads( stub );
    expect( initial.map( u => [ u.dst, u.src, u.length ] ) ).toEqual( [ [ 0, 0, 5 * STRIDE ], [ 0, 0, 5 * STRIDE ] ] );
    expect( initial[0].buffer ).not.toBe( initial[1].buffer );
    expect( stub.of( "bufferSubData" ).map( c => c.args[2].buffer ) ).toEqual( [ buffer.data.buffer, buffer.data.buffer ] );
    stub.clear();

    // 書き込みが無いフレームは描いても何も転送しない
    frame();
    frame();
    expect( stub.of( "bufferSubData" ).length ).toBe( 0 );
} );


test( "writes merge into one pending range per VBO and reach each VBO on the next frame that draws from it", () => {
    const { stub, glenv } = createGLEnv();
    const buffer = new InstanceBuffer( 8 );
    const frame = createFramer( stub, glenv, buffer );
    frame();
    frame();
    stub.clear();

    buffer.setTransform( 2, sequentialMatrix() );
    buffer.setColor( 5, [1, 0, 0, 1] );

    // 同じフレームで何度描いても転送は 1 回
    frame( 3 );
    let uploads = subDataUploads( stub );
    expect( uploads.length ).toBe( 1 );
    expect( uploads[0] ).toMatchObject( { dst: 2 * STRIDE, src: 2 * STRIDE, length: 4 * STRIDE } );
    const first_vbo = uploads[0].buffer;

    // 次のフレームはもう一方の VBO へ同じ範囲を流す
    frame();
    uploads = subDataUploads( stub );
    expect( uploads.length ).toBe( 2 );
    expect( uploads[1] ).toMatchObject( { dst: 2 * STRIDE, src: 2 * STRIDE, length: 4 * STRIDE } );
    expect( uploads[1].buffer ).not.toBe( first_vbo );

    // 両方に届いたら pending は空
    frame();
    expect( subDataUploads( stub ).length ).toBe( 2 );
} );


test( "writes made while one VBO is in flight are merged into its next upload", () => {
    const { stub, glenv } = createGLEnv();
    const buffer = new InstanceBuffer( 10 );
    const frame = createFramer( stub, glenv, buffer );
    frame();
    frame();
    stub.clear();

    buffer.setColor( 1, [1, 1, 1, 1] );
    frame();          // VBO A: [1,2)
    buffer.setColor( 7, [0, 0, 0, 0] );
    frame();          // VBO B: [1,8) (両方の書き込みをまとめる)
    frame();          // VBO A: [7,8)
    frame();          // VBO B: 無し

    const uploads = subDataUploads( stub );
    expect( uploads.map( u => [u.dst / STRIDE, u.length / STRIDE] ) ).toEqual( [ [1, 1], [1, 7], [7, 1] ] );
    expect( uploads[0].buffer ).toBe( uploads[2].buffer );
    expect( uploads[0].buffer ).not.toBe( uploads[1].buffer );
} );


test( "frames that do not draw from the master VBO upload nothing and keep the writes for the next frame that does", () => {
    const { stub, glenv } = createGLEnv();
    const buffer = new InstanceBuffer( 10 );
    const frame = createFramer( stub, glenv, buffer );
    frame();
    frame();
    stub.clear();

    buffer.setColor( 1, [1, 1, 1, 1] );
    frame();          // VBO A: [1,2)
    buffer.setColor( 7, [0, 0, 0, 0] );
    frame( 0 );
    frame( 0 );
    expect( subDataUploads( stub ).length ).toBe( 1 );
    frame();          // VBO B: [1,8)。A は前に描いたフレームで使っていたので書かない
    frame();          // VBO A: [7,8)

    const uploads = subDataUploads( stub );
    expect( uploads.map( u => [u.dst / STRIDE, u.length / STRIDE] ) ).toEqual( [ [1, 1], [1, 7], [7, 1] ] );
    expect( uploads[0].buffer ).toBe( uploads[2].buffer );
    expect( uploads[0].buffer ).not.toBe( uploads[1].buffer );

    // 描いた VBO は転送した方
    frame();
    const drawn = buffer.vertexBinding().buffer.handle;
    expect( drawn ).toBe( uploads[1].buffer );
    expect( drawn ).not.toBe( uploads[0].buffer );
} );


test( "a write after a capacity change reaches the VBO that a later draw in the same frame binds", () => {
    const { stub, glenv } = createGLEnv();
    const buffer = new InstanceBuffer( 8 );
    const frame = createFramer( stub, glenv, buffer );
    const material = createMaterial( stub, glenv, INSTANCED_ATTRIBS );
    const mesh = createMesh( glenv );
    frame();
    frame();
    buffer.beginFrame( glenv );
    buffer.vertexBinding();
    buffer.setCapacity( 12 );
    buffer.setTransform( 3, sequentialMatrix() );
    stub.clear();

    const drawn = [];
    const bind = stub.gl.bindBuffer;
    stub.gl.bindBuffer = ( target, vbo ) => { drawn.push( vbo ); bind( target, vbo ); };
    buffer.vertexBinding();

    const uploads = subDataUploads( stub );
    expect( uploads.map( u => [u.dst / STRIDE, u.length / STRIDE] ) ).toEqual( [ [3, 1] ] );
    expect( drawn ).toContain( uploads[0].buffer );
} );


// --- 描画 -------------------------------------------------------------

const INSTANCED_ATTRIBS = [
    { name: "a_position",       location: 0 },
    { name: "a_instance_row0",  location: 1 },
    { name: "a_instance_row1",  location: 2 },
    { name: "a_instance_row2",  location: 3 },
    { name: "a_instance_color", location: 4 },
    { name: "a_instance_lod",   location: 5 },
];


// エンコーダのパイプラインの頂点バッファのディスクリプタが読む表。レコードの配置 (InstanceBuffer の INSTANCE_ATTRIB_NAMES の表) と
// model.vert の宣言 (a_instance_row0..2 / color は vec4、lod は vec3、スロットは vec4) に合わせて期待値を書く
test( "vertex_attributes lists the record attributes with their GPU vertex formats and byte offsets", () => {
    expect( new InstanceBuffer( 1 ).vertex_attributes ).toEqual( [
        { name: "a_instance_row0",  format: "float32x4", byte_offset: 0 },
        { name: "a_instance_row1",  format: "float32x4", byte_offset: 16 },
        { name: "a_instance_row2",  format: "float32x4", byte_offset: 32 },
        { name: "a_instance_color", format: "unorm8x4",  byte_offset: 48 },
        { name: "a_instance_lod",   format: "float32x3", byte_offset: 52 },
    ] );

    // スロットは宣言の型で決まる。float のスロットが先、unorm8 が後でも逆でも、スロットの番号どおりに並ぶ
    const layout = InstanceBuffer.createLayout( [ declare( "tint", 3, true ), declare( "speed", 1 ) ] );
    const buffer = new InstanceBuffer( 1, layout );
    expect( buffer.byte_stride ).toBe( 96 );
    expect( buffer.vertex_attributes.slice( 5 ) ).toEqual( [
        { name: "a_instance_slot0", format: "unorm8x4",  byte_offset: 64 },
        { name: "a_instance_slot1", format: "float32x4", byte_offset: 80 },
    ] );
    expect( InstanceBuffer.vertexAttributes( layout ) ).toEqual( buffer.vertex_attributes );
    expect( Object.isFrozen( buffer.vertex_attributes ) ).toBe( true );
} );


// --- 世代 -----------------------------------------------------------------

test( "every write advances the version by one and frames and draws leave it alone", () => {
    const { stub, glenv } = createGLEnv();
    const material = createMaterial( stub, glenv, INSTANCED_ATTRIBS );
    const mesh = createMesh( glenv );
    const buffer = new InstanceBuffer( 4, VALUE_LAYOUT );
    expect( buffer.version ).toBe( 0 );

    buffer.setTransform( 0, sequentialMatrix() );
    expect( buffer.version ).toBe( 1 );
    buffer.setTransforms( 1, new Float32Array( 32 ) );
    expect( buffer.version ).toBe( 2 );
    buffer.setColor( 0, [1, 0, 0, 1] );
    expect( buffer.version ).toBe( 3 );
    buffer.setColors( 0, new Float32Array( 8 ) );
    expect( buffer.version ).toBe( 4 );
    buffer.setAttribute( VALUE, 0, [1, 2, 3, 4] );
    expect( buffer.version ).toBe( 5 );
    buffer.setAttributes( VALUE, 2, new Float32Array( 8 ) );
    expect( buffer.version ).toBe( 6 );
    buffer.setCount( 4 );
    expect( buffer.version ).toBe( 7 );

    // 静止: フレームの交代と描画では変わらない
    buffer.beginFrame( glenv );
    buffer.vertexBinding();
    buffer.beginFrame( glenv );
    buffer.vertexBinding();
    expect( buffer.version ).toBe( 7 );

    // 同じ値を書き直しても世代は進む (内容比較はしない)
    buffer.setCount( 4 );
    expect( buffer.version ).toBe( 8 );
} );


// --- 名前付き属性 -------------------------------------------------------

/** レイアウトの属性を [名前, 区画, 先頭の成分, 成分数, unorm8] で並べる */
function entriesOf( layout )
{
    return [ ...layout.attributes ].map( ( [ name, e ] ) => [ name, e.slot, e.component, e.size, e.unorm8 ] );
}


test( "float attributes of sizes 1, 2 and 1 share one slot at components 0, 1 and 3", () => {
    const layout = InstanceBuffer.createLayout( [ declare( "a", 1 ), declare( "b", 2 ), declare( "c", 1 ) ] );
    expect( layout.slot_types ).toEqual( [ "float" ] );
    expect( entriesOf( layout ) ).toEqual( [ [ "a", 0, 0, 1, false ], [ "b", 0, 1, 2, false ], [ "c", 0, 3, 1, false ] ] );
} );


test( "two vec4 attributes take two slots and a third attribute does not fit", () => {
    const layout = InstanceBuffer.createLayout( [ declare( "a", 4 ), declare( "b", 4 ) ] );
    expect( layout.slot_types ).toEqual( [ "float", "float" ] );
    expect( entriesOf( layout ) ).toEqual( [ [ "a", 0, 0, 4, false ], [ "b", 1, 0, 4, false ] ] );

    expect( () => InstanceBuffer.createLayout( [ declare( "a", 4 ), declare( "b", 4 ), declare( "c", 1 ) ] ) )
        .toThrow( /more than 2 slots/ );
} );


test( "an attribute goes to the first slot of its type with room, and unorm8 attributes never share a float slot", () => {
    // 2 + 4 + 2: 最後の 2 は区画 0 の残りに入る (区画を足さない)
    const first_fit = InstanceBuffer.createLayout( [ declare( "a", 2 ), declare( "b", 4 ), declare( "c", 2 ) ] );
    expect( entriesOf( first_fit ) ).toEqual( [ [ "a", 0, 0, 2, false ], [ "b", 1, 0, 4, false ], [ "c", 0, 2, 2, false ] ] );

    const mixed = InstanceBuffer.createLayout( [ declare( "a", 2 ), declare( "tint", 3, true ), declare( "b", 2 ), declare( "k", 1, true ) ] );
    expect( mixed.slot_types ).toEqual( [ "float", "unorm8" ] );
    expect( entriesOf( mixed ) ).toEqual( [ [ "a", 0, 0, 2, false ], [ "tint", 1, 0, 3, true ], [ "b", 0, 2, 2, false ], [ "k", 1, 3, 1, true ] ] );

    // float 2 区画の後の unorm8 は 3 区画目になる
    expect( () => InstanceBuffer.createLayout( [ declare( "a", 4 ), declare( "b", 4 ), declare( "c", 1, true ) ] ) ).toThrow();
} );


test( "a unorm8 attribute stores clamped bytes in its slot and reads them back as 0 to 1", () => {
    const layout = InstanceBuffer.createLayout( [ declare( "a", 1 ), declare( "tint", 4, true ) ] );
    const tint = layout.attributes.get( "tint" );
    const buffer = new InstanceBuffer( 2, layout );
    buffer.setAttribute( tint, 1, [ 1.0, 0.5, -1, 2 ] );

    const bytes = new Uint8Array( buffer.data.buffer, 1 * buffer.byte_stride + 80, 4 );
    expect( Array.from( bytes ) ).toEqual( [ 255, 128, 0, 255 ] );
    const read = buffer.getAttribute( tint, 1, new Float64Array( 4 ) );
    expect( Array.from( read ) ).toEqual( [ 1, 128 / 255, 0, 1 ] );
    // 隣のインスタンスは既定値のまま
    expect( Array.from( buffer.getAttribute( tint, 0, new Float64Array( 4 ) ) ) ).toEqual( [ 0, 0, 0, 0 ] );
} );


test( "attribute defaults fill every new instance at construction and when the capacity grows, and written values survive", () => {
    const layout = InstanceBuffer.createLayout( [ declare( "speed", 1, false, [ 7 ] ), declare( "tint", 3, true, [ 1, 0.5, 0 ] ) ] );
    const speed = layout.attributes.get( "speed" );
    const tint = layout.attributes.get( "tint" );
    const buffer = new InstanceBuffer( 2, layout );
    for ( let i = 0; i < 2; ++i ) {
        expect( Array.from( buffer.getAttribute( speed, i, new Float32Array( 1 ) ) ) ).toEqual( [ 7 ] );
        expect( Array.from( buffer.getAttribute( tint, i, new Float64Array( 3 ) ) ) ).toEqual( [ 1, 128 / 255, 0 ] );
    }
    buffer.setAttribute( speed, 1, [ 3 ] );

    buffer.setCapacity( 4 );
    const speeds = [ 0, 1, 2, 3 ].map( i => buffer.getAttribute( speed, i, new Float32Array( 1 ) )[0] );
    expect( speeds ).toEqual( [ 7, 3, 7, 7 ] );
    expect( Array.from( buffer.getAttribute( tint, 3, new Float64Array( 3 ) ) ) ).toEqual( [ 1, 128 / 255, 0 ] );
} );


test( "setAttributes writes values.length / size instances from the offset and getAttribute reads each back", () => {
    const layout = InstanceBuffer.createLayout( [ declare( "a", 1 ), declare( "uv", 2 ) ] );
    const uv = layout.attributes.get( "uv" );
    const buffer = new InstanceBuffer( 5, layout );
    buffer.setAttributes( uv, 2, [ 1, 2,  3, 4,  5, 6 ] );
    const read = [ 0, 1, 2, 3, 4 ].map( i => Array.from( buffer.getAttribute( uv, i, new Float32Array( 2 ) ) ) );
    expect( read ).toEqual( [ [ 0, 0 ], [ 0, 0 ], [ 1, 2 ], [ 3, 4 ], [ 5, 6 ] ] );
    // 区画の中の位置 (成分 1, 2) に書き、成分 0 の属性 a は触らない
    expect( floatsOf( buffer, 3 ).slice( 16, 20 ) ).toEqual( [ 0, 3, 4, 0 ] );
} );


test( "resolveOption fills only the instanced slots with this buffer's record stride and keeps the result per option", () => {
    const two = new InstanceBuffer( 2, InstanceBuffer.createLayout( [ declare( "a", 4 ), declare( "b", 1, true ) ] ) );
    const plain = new InstanceBuffer( 2 );
    const mesh_slot = { byte_stride: 12, attributes: [ { name: "a_position", location: 0 } ] };
    const option = { vertex_buffers: [ mesh_slot, { instanced: true, attributes: [ { name: "a_instance_row0", location: 8 } ] } ] };

    const resolved = two.resolveOption( option );
    expect( resolved.vertex_buffers[0] ).toBe( mesh_slot );
    expect( resolved.vertex_buffers[1].byte_stride ).toBe( two.byte_stride );
    expect( plain.resolveOption( option ).vertex_buffers[1].byte_stride ).toBe( plain.byte_stride );
    expect( two.byte_stride ).not.toBe( plain.byte_stride );
    expect( two.resolveOption( option ) ).toBe( resolved );
    expect( option.vertex_buffers[1].byte_stride ).toBeUndefined();
} );
