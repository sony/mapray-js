// `Mesh.resolveOption` がディスクリプタと実際の頂点データの不一致を検出することを確認する。
// ストライドとオフセットが一致しても、頂点データの範囲がバッファを超える場合は描画前に例外を投げる。
import { createGLStub, StubTexture, StubRenderbuffer, StubFramebuffer } from "./mocks/webgl2-stub.cjs";

global.WebGLTexture      = StubTexture;
global.WebGLRenderbuffer = StubRenderbuffer;
global.WebGLFramebuffer  = StubFramebuffer;

import { createGLEnvStub, createWebGPUDeviceStub, withWebGPUGlobals } from "./mocks/glenv-stub.js";
import Mesh from "../dist/es/Mesh";
import MeshBuffer from "../dist/es/MeshBuffer";
import { RenderPass, RenderPassEncoder, RenderState, TextureFormat } from "../dist/es/gpu/index";
import RenderPipeline from "../dist/es/gpu/RenderPipeline";
import { vertexAttributeOf } from "../dist/es/gpu/webgl2/WebGL2RenderPipeline";
import B3dPipeline from "../dist/es/B3dPipeline";


const PASS = new RenderPass( { color: [ { format: TextureFormat.Format.RGBA8 } ] } );


function createGlenv()
{
    return createGLEnvStub( createGLStub() );
}


/** 位置と色を持つメッシュ (stride 24) */
function createMesh( glenv, num_vertices = 3 )
{
    const vertices = [];
    for ( let i = 0; i < num_vertices; ++i ) {
        vertices.push( i, 0, 0,  1, 0, 0 );
    }
    return new Mesh( glenv, {
        vtype: [
            { name: "a_position", size: 3 },
            { name: "a_color",    size: 3 },
        ],
        vertices,
    } );
}


/** 1 スロットのディスクリプタ */
function option( attributes, byte_stride )
{
    return {
        label: "probe",
        shader: { vertex_glsl: "", fragment_glsl: "" },
        vertex_buffers: [ { byte_stride, attributes } ],
        bind_group_layouts: [],
        render_state: new RenderState( {} ),
        draw_mode: RenderPipeline.DrawMode.TRIANGLES,
        pass: PASS,
    };
}


test( "an option that matches the mesh data passes", () => {
    const mesh = createMesh( createGlenv() );
    const resolved = mesh.resolveOption( option( [
        { name: "a_position", location: 0, format: "float32x3", byte_offset: 0 },
        { name: "a_color",    location: 1, format: "float32x3", byte_offset: 12 },
    ], 24 ) );
    expect( resolved.vertex_buffers[0].byte_stride ).toBe( 24 );
    expect( resolved.vertex_buffers[0].attributes ).toHaveLength( 2 );
} );


test( "a different stride throws with the attribute name", () => {
    const mesh = createMesh( createGlenv() );
    expect( () => mesh.resolveOption( option( [
        { name: "a_position", location: 0, format: "float32x3", byte_offset: 0 },
    ], 32 ) ) ).toThrow( /declared at stride 32 but the mesh has 24/ );
} );


// 宣言がバッファ末尾を越える場合。**stride も offset も実データと一致している**
// ので、バイト長を見ないと GL / WebGPU まで通ってしまう。
// 書式を実データより大きく宣言すると、offset の検査を通り抜けて末尾を越える。
// stride 24 の 3 頂点 = 72 byte (整列で 80 byte 確保) に対し、offset 12 に
// float32x4 (16 byte) を宣言すると 24 × 2 + 12 + 16 = 76 byte を要求する
test( "a declaration past the end of the buffer throws with the needed and the held byte counts", () => {
    const mesh = createMesh( createGlenv(), 2 );
    expect( () => mesh.resolveOption( option( [
        { name: "a_position", location: 0, format: "float32x3", byte_offset: 0 },
        { name: "a_color",    location: 1, format: "float32x4", byte_offset: 12 },
    ], 24 ) ) ).toThrow( /needs \d+ bytes for 2 vertices at stride 24 but the mesh buffer holds \d+/ );
} );


test( "an option with only attributes that the mesh lacks throws and lists the mesh attributes", () => {
    const mesh = createMesh( createGlenv() );
    expect( () => mesh.resolveOption( option( [
        { name: "a_texcoord", location: 0, format: "float32x2", byte_offset: 0 },
    ], 24 ) ) ).toThrow( /declares a_texcoord but the mesh has a_position@0\/24, a_color@12\/24/ );
} );


// B3D の `a_position` は WebGL2 では `unorm16x3` (頂点あたり 6 バイト)、
// WebGPU では 4 成分にリパックした `unorm16x4` (8 バイト) を使う。
// WebGL2 で必要なバッファの長さを検証するときは、WebGL2 のフォーマットを使う。
function createB3dLikePositionMesh( glenv, num_vertices, num_components )
{
    const buffer = new MeshBuffer( glenv, new Uint16Array( num_vertices * num_components ) );
    const init = new Mesh.Initializer( Mesh.DrawMode.TRIANGLES, num_vertices );
    init.addAttribute( "a_position", buffer, num_components, Mesh.ComponentType.UNSIGNED_SHORT,
                       { normalized: true, byte_stride: 0 } );
    return new Mesh( glenv, init );
}

/** `B3dPipeline.VERTEX_BUFFERS[0]` そのままの宣言 */
function b3dPositionOption()
{
    return option( [
        { name: "a_position", location: 0, format: "unorm16x4", gl_format: "unorm16x3" },
    ] );
}


test( "WebGL2 resolves with the size of gl_format (the tightly packed 96-byte B3D a_position)", () => {
    const mesh = createB3dLikePositionMesh( createGlenv(), 16, 3 );
    const resolved = mesh.resolveOption( b3dPositionOption() );
    expect( resolved.vertex_buffers[0].byte_stride ).toBe( 6 );
    // 確定した `format` は 3 成分の `gl_format` と一致する。4 成分のままでは、後続の検証でストライドと一致しない。
    expect( resolved.vertex_buffers[0].attributes[0].format ).toBe( "unorm16x3" );
} );


test( "a WebGPU device resolves with the size of format (B3D a_position packed to 4 components, 128 bytes)", () => {
    // 頂点バッファには WebGL のスタブを使い、WebGPU のデバイスがフォーマットを選ぶ処理だけを検証する。
    const glenv = createGLEnvStub( createGLStub() );
    const mesh = createB3dLikePositionMesh( glenv, 16, 4 );
    glenv._device = createWebGPUDeviceStub();
    const resolved = mesh.resolveOption( b3dPositionOption() );
    expect( resolved.vertex_buffers[0].byte_stride ).toBe( 8 );
    expect( resolved.vertex_buffers[0].attributes[0].format ).toBe( "unorm16x4" );
} );


// 解決済みオプションの format がストライドと食い違うと、共有の
// RenderPipeline.validate が「はみ出す」と誤検出する (実測:
// `mapray: vertex attribute 'a_position' (offset 0 + size 8) overruns
// the stride 6.`)。resolveOption が返した形をそのまま WebGL2 の
// RenderPipeline へ渡して確かめる
test( "the WebGL2 RenderPipeline accepts the resolved B3D a_position", () => {
    const glenv = createGlenv();
    const mesh = createB3dLikePositionMesh( glenv, 16, 3 );
    const resolved = mesh.resolveOption( b3dPositionOption() );
    expect( () => RenderPipeline.validate( resolved ) ).not.toThrow();
} );


// `Mesh.encode` はディスクリプタと実データの突き合わせをディスクリプタごとに 1 回で済ませる。
// ディスクリプタは (メッシュ, マテリアルのバリアント) ごとに同じものが来て、メッシュの中身は構築後に
// 変わらないので、描画ごとに測り直しても結果は変わらない。積む呼び出しが
// 変わっていないことと、検査が 1 回に絞られていることを確かめる。
function createEncoderStub()
{
    const calls = [];
    return {
        calls,
        setVertexBuffer: ( slot, buffer )   => calls.push( [ "setVertexBuffer", slot, buffer ] ),
        setIndexBuffer:  ( buffer, format ) => calls.push( [ "setIndexBuffer", buffer, format ] ),
        draw:            count => calls.push( [ "draw", count ] ),
        drawPoints:      count => calls.push( [ "drawPoints", count ] ),
        drawIndexed:     count => calls.push( [ "drawIndexed", count ] ),
    };
}


// バッファを名前へ置き換える。`toEqual` は構造で比べるので、別のバッファでも
// 中身が同じだと入れ替わりに気づかない
function describeCalls( calls, named )
{
    const entries = Object.entries( named );
    return calls.map( call => call.map( arg => {
        const found = entries.find( ( [ , value ] ) => value === arg );
        return found ? found[0] : arg;
    } ) );
}


/** 属性ごとに別のバッファを持つメッシュ (B3D と同じ形) */
function createTwoBufferMesh( glenv )
{
    const position = new MeshBuffer( glenv, new Float32Array( 9 ) );
    const color    = new MeshBuffer( glenv, new Float32Array( 9 ) );
    const init = new Mesh.Initializer( Mesh.DrawMode.TRIANGLES, 3 );
    init.addAttribute( "a_position", position, 3, Mesh.ComponentType.FLOAT, { byte_stride: 12 } );
    init.addAttribute( "a_color",    color,    3, Mesh.ComponentType.FLOAT, { byte_stride: 12 } );
    return { mesh: new Mesh( glenv, init ), position, color };
}


/** バッファごとにスロットを分けたディスクリプタ */
function twoSlotOption()
{
    return {
        ...option( [], 12 ),
        vertex_buffers: [
            { byte_stride: 12, attributes: [
                { name: "a_position", location: 0, format: "float32x3", byte_offset: 0 } ] },
            { byte_stride: 12, attributes: [
                { name: "a_color",    location: 1, format: "float32x3", byte_offset: 0 } ] },
        ],
    };
}


test( "encode sets the vertex buffers in slot order and draws", () => {
    const { mesh, position, color } = createTwoBufferMesh( createGlenv() );
    const resolved = mesh.resolveOption( twoSlotOption() );

    const named = { position: position.buffer, color: color.buffer };

    const first = createEncoderStub();
    mesh.encode( first, resolved );

    expect( describeCalls( first.calls, named ) ).toEqual( [
        [ "setVertexBuffer", 0, "position" ],
        [ "setVertexBuffer", 1, "color" ],
        [ "draw", 3 ],
    ] );

    // 2 回目も同じ呼び出し列。検査を 1 回に絞っても積むものは変わらない
    const second = createEncoderStub();
    mesh.encode( second, resolved );
    expect( describeCalls( second.calls, named ) ).toEqual( describeCalls( first.calls, named ) );
} );


test( "encode reads each option only once", () => {
    const { mesh } = createTwoBufferMesh( createGlenv() );
    const resolved = mesh.resolveOption( twoSlotOption() );

    let reads = 0;
    const watched = new Proxy( resolved, {
        get: ( target, name ) => { ++reads; return target[name]; },
    } );

    mesh.encode( createEncoderStub(), watched );
    expect( reads ).toBeGreaterThan( 0 );

    reads = 0;
    mesh.encode( createEncoderStub(), watched );
    expect( reads ).toBe( 0 );
} );


test( "encode also keeps the index buffer and the index format", () => {
    const glenv = createGlenv();
    const position = new MeshBuffer( glenv, new Float32Array( 9 ) );
    const index    = new MeshBuffer( glenv, new Uint16Array( [ 0, 1, 2 ] ),
                                     { target: MeshBuffer.Target.INDEX } );
    const init = new Mesh.Initializer( Mesh.DrawMode.TRIANGLES, 3 );
    init.addAttribute( "a_position", position, 3, Mesh.ComponentType.FLOAT, { byte_stride: 12 } );
    init.addIndex( index, 3, Mesh.ComponentType.UNSIGNED_SHORT );
    const mesh = new Mesh( glenv, init );

    const resolved = mesh.resolveOption( option( [
        { name: "a_position", location: 0, format: "float32x3", byte_offset: 0 },
    ], 12 ) );
    const named = { position: position.buffer, index: index.buffer };

    const first = createEncoderStub();
    mesh.encode( first, resolved );
    expect( describeCalls( first.calls, named ) ).toEqual( [
        [ "setVertexBuffer", 0, "position" ],
        [ "setIndexBuffer", "index", RenderPassEncoder.IndexFormat.UINT16 ],
        [ "drawIndexed", 3 ],
    ] );

    const second = createEncoderStub();
    mesh.encode( second, resolved );
    expect( describeCalls( second.calls, named ) ).toEqual( describeCalls( first.calls, named ) );
} );


test( "encode throws when the mesh lacks an attribute of the option", () => {
    const mesh = createMesh( createGlenv() );
    // 解決を通さないディスクリプタを直に渡す。持っていない属性は resolveOption が落とす
    expect( () => mesh.encode( createEncoderStub(), option( [
        { name: "a_texcoord", location: 0, format: "float32x2", byte_offset: 0 },
    ], 24 ) ) ).toThrow( /this mesh has no 'a_texcoord'/ );
} );


test( "resolveOption takes the draw mode from the mesh", () => {
    const glenv = createGlenv();
    const resolve = mode => {
        const init = new Mesh.Initializer( mode, 3 );
        init.addAttribute( "a_position", new MeshBuffer( glenv, new Float32Array( 9 ) ), 3, Mesh.ComponentType.FLOAT, { byte_stride: 12 } );
        return new Mesh( glenv, init ).resolveOption( option( [
            { name: "a_position", location: 0, format: "float32x3", byte_offset: 0 },
        ], 12 ) ).draw_mode;
    };
    expect( resolve( Mesh.DrawMode.POINTS ) ).toBe( RenderPipeline.DrawMode.POINT_LIST );
    expect( resolve( Mesh.DrawMode.LINES ) ).toBe( RenderPipeline.DrawMode.LINES );
    expect( resolve( Mesh.DrawMode.LINE_STRIP ) ).toBe( RenderPipeline.DrawMode.LINE_STRIP );
    expect( resolve( Mesh.DrawMode.TRIANGLES ) ).toBe( RenderPipeline.DrawMode.TRIANGLES );
    expect( resolve( Mesh.DrawMode.TRIANGLE_STRIP ) ).toBe( RenderPipeline.DrawMode.TRIANGLE_STRIP );
} );


// WebGPU に LINE_LOOP と TRIANGLE_FAN は無い。期待値は GL の定義から書く:
// LINE_LOOP は v0-v1, ..., v(n-2)-v(n-1), v(n-1)-v0 の線分 (2 頂点未満は何も描かない)。
// TRIANGLE_FAN の i 番目の三角形は v0, v(i+1), v(i+2) (3 頂点未満は何も描かない)
const BACKENDS = [
    [ "webgl2", () => createGlenv() ],
    [ "webgpu", () => createGLEnvStub( createGLStub(), { _device: createWebGPUDeviceStub() } ) ],
];


/** device が作るバッファへ最後に書いた値 */
function recordBufferWrites( device )
{
    const written = new Map();
    const create = device.createBuffer.bind( device );
    device.createBuffer = ( ...args ) => {
        const buffer = create( ...args );
        const write = buffer.write.bind( buffer );
        buffer.write = ( data, ...rest ) => { written.set( buffer, Array.from( data ) ); write( data, ...rest ); };
        return buffer;
    };
    return written;
}


/**
 * mode のメッシュを作って描き、描いたトポロジと、描いた順の頂点の番号を返す
 *
 * @param indices - インデックス (null ならインデックス無し)
 */
function drawConverted( make_glenv, mode, num_vertices, indices = null, index_type = Mesh.ComponentType.UNSIGNED_SHORT )
{
    return withWebGPUGlobals( () => {
        const glenv = make_glenv();
        const written = recordBufferWrites( glenv.device );
        const init = new Mesh.Initializer( mode, num_vertices );
        init.addAttribute( "a_position", new MeshBuffer( glenv, new Float32Array( 3 * num_vertices ) ), 3, Mesh.ComponentType.FLOAT, { byte_stride: 12 } );
        if ( indices !== null ) {
            const data = index_type === Mesh.ComponentType.UNSIGNED_INT ? new Uint32Array( indices ) : new Uint16Array( indices );
            init.addIndex( new MeshBuffer( glenv, data, { target: MeshBuffer.Target.INDEX } ), indices.length, index_type, { source: data } );
        }
        const mesh = new Mesh( glenv, init );
        const resolved = mesh.resolveOption( option( [
            { name: "a_position", location: 0, format: "float32x3", byte_offset: 0 },
        ], 12 ) );
        const encoder = createEncoderStub();
        mesh.encode( encoder, resolved );

        const set_index = encoder.calls.find( call => call[0] === "setIndexBuffer" );
        const drawn = encoder.calls.at( -1 );
        expect( drawn[0] ).toBe( "drawIndexed" );
        return {
            draw_mode:    resolved.draw_mode,
            index_format: set_index[2],
            strip_format: resolved.index_format,
            vertices:     written.get( set_index[1] ).slice( 0, drawn[1] ),
        };
    } );
}


/** LINE_STRIP で描いた頂点の列を線分へ */
function stripSegments( vertices )
{
    const segments = [];
    for ( let i = 0; i + 1 < vertices.length; ++i ) segments.push( [ vertices[i], vertices[i + 1] ] );
    return segments;
}


/** TRIANGLES で描いた頂点の列を三角形へ */
function listTriangles( vertices )
{
    const triangles = [];
    for ( let i = 0; i + 2 < vertices.length; i += 3 ) triangles.push( vertices.slice( i, i + 3 ) );
    return triangles;
}


describe.each( BACKENDS )( "%s draws LINE_LOOP and TRIANGLE_FAN with indices", ( backend, make_glenv ) => {

    test( "the device is the one of the backend", () => {
        withWebGPUGlobals( () => expect( make_glenv().device.backend ).toBe( backend ) );
    } );

    test( "a LINE_LOOP of 4 vertices without indices draws 0-1, 1-2, 2-3 and 3-0", () => {
        const drawn = drawConverted( make_glenv, Mesh.DrawMode.LINE_LOOP, 4 );
        expect( drawn.draw_mode ).toBe( RenderPipeline.DrawMode.LINE_STRIP );
        expect( drawn.index_format ).toBe( RenderPassEncoder.IndexFormat.UINT16 );
        expect( drawn.strip_format ).toBe( RenderPassEncoder.IndexFormat.UINT16 );
        expect( stripSegments( drawn.vertices ) ).toEqual( [ [ 0, 1 ], [ 1, 2 ], [ 2, 3 ], [ 3, 0 ] ] );
    } );

    test( "an indexed LINE_LOOP [2, 0, 3, 1] draws 2-0, 0-3, 3-1 and 1-2", () => {
        const drawn = drawConverted( make_glenv, Mesh.DrawMode.LINE_LOOP, 4, [ 2, 0, 3, 1 ] );
        expect( drawn.draw_mode ).toBe( RenderPipeline.DrawMode.LINE_STRIP );
        expect( stripSegments( drawn.vertices ) ).toEqual( [ [ 2, 0 ], [ 0, 3 ], [ 3, 1 ], [ 1, 2 ] ] );
    } );

    test( "a LINE_LOOP of 2 vertices draws the segment both ways and one of 1 or 0 vertices draws nothing", () => {
        expect( stripSegments( drawConverted( make_glenv, Mesh.DrawMode.LINE_LOOP, 2 ).vertices ) ).toEqual( [ [ 0, 1 ], [ 1, 0 ] ] );
        expect( drawConverted( make_glenv, Mesh.DrawMode.LINE_LOOP, 1 ).vertices ).toEqual( [] );
        expect( drawConverted( make_glenv, Mesh.DrawMode.LINE_LOOP, 3, [] ).vertices ).toEqual( [] );
    } );

    test( "a TRIANGLE_FAN of 5 vertices without indices draws (0,1,2), (0,2,3) and (0,3,4)", () => {
        const drawn = drawConverted( make_glenv, Mesh.DrawMode.TRIANGLE_FAN, 5 );
        expect( drawn.draw_mode ).toBe( RenderPipeline.DrawMode.TRIANGLES );
        expect( drawn.index_format ).toBe( RenderPassEncoder.IndexFormat.UINT16 );
        expect( drawn.strip_format ).toBeUndefined();
        expect( listTriangles( drawn.vertices ) ).toEqual( [ [ 0, 1, 2 ], [ 0, 2, 3 ], [ 0, 3, 4 ] ] );
    } );

    test( "an indexed TRIANGLE_FAN [4, 2, 0, 3, 1] draws (4,2,0), (4,0,3) and (4,3,1)", () => {
        const drawn = drawConverted( make_glenv, Mesh.DrawMode.TRIANGLE_FAN, 5, [ 4, 2, 0, 3, 1 ] );
        expect( listTriangles( drawn.vertices ) ).toEqual( [ [ 4, 2, 0 ], [ 4, 0, 3 ], [ 4, 3, 1 ] ] );
    } );

    test( "a TRIANGLE_FAN of fewer than 3 vertices draws nothing", () => {
        expect( drawConverted( make_glenv, Mesh.DrawMode.TRIANGLE_FAN, 2 ).vertices ).toEqual( [] );
        expect( drawConverted( make_glenv, Mesh.DrawMode.TRIANGLE_FAN, 3, [ 2, 1 ] ).vertices ).toEqual( [] );
        expect( listTriangles( drawConverted( make_glenv, Mesh.DrawMode.TRIANGLE_FAN, 3 ).vertices ) ).toEqual( [ [ 0, 1, 2 ] ] );
    } );

    test( "the rebuilt indices are 16 bit below 65536 vertices and 32 bit from 65536", () => {
        const below = drawConverted( make_glenv, Mesh.DrawMode.LINE_LOOP, 65535 );
        expect( below.index_format ).toBe( RenderPassEncoder.IndexFormat.UINT16 );
        expect( below.vertices.slice( -2 ) ).toEqual( [ 65534, 0 ] );

        const at = drawConverted( make_glenv, Mesh.DrawMode.TRIANGLE_FAN, 65536, [ 65535, 0, 1, 65534 ], Mesh.ComponentType.UNSIGNED_INT );
        expect( at.index_format ).toBe( RenderPassEncoder.IndexFormat.UINT32 );
        expect( listTriangles( at.vertices ) ).toEqual( [ [ 65535, 0, 1 ], [ 65535, 1, 65534 ] ] );
    } );

    test( "an indexed LINE_LOOP without IndexOption.source throws when the mesh is built", () => {
        withWebGPUGlobals( () => {
            const glenv = make_glenv();
            const init = new Mesh.Initializer( Mesh.DrawMode.LINE_LOOP, 3 );
            init.addAttribute( "a_position", new MeshBuffer( glenv, new Float32Array( 9 ) ), 3, Mesh.ComponentType.FLOAT, { byte_stride: 12 } );
            init.addIndex( new MeshBuffer( glenv, new Uint16Array( [ 0, 1, 2 ] ), { target: MeshBuffer.Target.INDEX } ), 3, Mesh.ComponentType.UNSIGNED_SHORT );
            expect( () => new Mesh( glenv, init ) ).toThrow( "mapray: the indices of a @@_LINE_LOOP mesh need IndexOption.source to be rebuilt" );
        } );
    } );

} );


test( "an indexed TRIANGLE_FAN reads its indices from byte_offset in the source", () => {
    const glenv = createGlenv();
    const written = recordBufferWrites( glenv.device );
    const source = new Uint16Array( [ 9, 9, 3, 2, 1, 0 ] );
    const init = new Mesh.Initializer( Mesh.DrawMode.TRIANGLE_FAN, 4 );
    init.addAttribute( "a_position", new MeshBuffer( glenv, new Float32Array( 12 ) ), 3, Mesh.ComponentType.FLOAT, { byte_stride: 12 } );
    init.addIndex( new MeshBuffer( glenv, source, { target: MeshBuffer.Target.INDEX } ), 4, Mesh.ComponentType.UNSIGNED_SHORT,
                   { byte_offset: 4, source: source.subarray( 0 ) } );
    const mesh = new Mesh( glenv, init );
    expect( mesh.triangle_count ).toBe( 2 );
    expect( mesh.draws_triangles ).toBe( true );
    expect( listTriangles( written.get( mesh.index_data.mesh_buffer.buffer ) ) ).toEqual( [ [ 3, 2, 1 ], [ 3, 1, 0 ] ] );
    expect( mesh.index_data.byte_offset ).toBe( 0 );
} );


// glTF の点は大きさ 1 ピクセルの `gl.POINTS` (`model.vert` の `gl_PointSize = 1.0`) で、点スプライトではない。
// 1 ピクセルの点はインデックスとインスタンスを三角形と同じに扱う。点スプライトは星だけが宣言する
describe.each( BACKENDS )( "%s draws point meshes", ( backend, make_glenv ) => {

    const POSITION = [ { name: "a_position", location: 0, format: "float32x3", byte_offset: 0 } ];
    const OFFSET   = { byte_stride: 12, instanced: true, attributes: [ { name: "a_offset", location: 1, format: "float32x3", byte_offset: 0 } ] };

    /** 点のメッシュを作って描き、解いた描画モード・ストリップのインデックスの型・積んだ呼び出しを返す */
    function drawPointMesh( { indices = null, declared = RenderPipeline.DrawMode.TRIANGLES, instances = null } = {} )
    {
        return withWebGPUGlobals( () => {
            const glenv = make_glenv();
            const position = new MeshBuffer( glenv, new Float32Array( 9 ) );
            const init = new Mesh.Initializer( Mesh.DrawMode.POINTS, 3 );
            init.addAttribute( "a_position", position, 3, Mesh.ComponentType.FLOAT, { byte_stride: 12 } );
            let index = null;
            if ( indices !== null ) {
                index = new MeshBuffer( glenv, new Uint16Array( indices ), { target: MeshBuffer.Target.INDEX } );
                init.addIndex( index, indices.length, Mesh.ComponentType.UNSIGNED_SHORT );
            }
            const mesh = new Mesh( glenv, init );
            const declaration = { ...option( POSITION, 12 ), draw_mode: declared };
            if ( instances !== null ) declaration.vertex_buffers.push( OFFSET );
            const resolved = mesh.resolveOption( declaration );

            const calls = [];
            const encoder = {
                setVertexBuffer: ( ...args ) => calls.push( [ "setVertexBuffer", ...args ] ),
                setIndexBuffer:  ( ...args ) => calls.push( [ "setIndexBuffer", ...args ] ),
                draw:            ( ...args ) => calls.push( [ "draw", ...args ] ),
                drawPoints:      ( ...args ) => calls.push( [ "drawPoints", ...args ] ),
                drawIndexed:     ( ...args ) => calls.push( [ "drawIndexed", ...args ] ),
            };
            const instance_buffer = instances === null ? null : new MeshBuffer( glenv, new Float32Array( 3 * instances ) ).buffer;
            mesh.encode( encoder, resolved, instances === null ? undefined : { buffer: instance_buffer, byte_offset: 0, count: instances } );
            return {
                draw_mode:    resolved.draw_mode,
                index_format: resolved.index_format,
                calls:        describeCalls( calls, { position: position.buffer, index: index?.buffer ?? "none", instances: instance_buffer ?? "none" } ),
            };
        } );
    }

    test( "the device is the one of the backend", () => {
        withWebGPUGlobals( () => expect( make_glenv().device.backend ).toBe( backend ) );
    } );

    test( "points without indices resolve to POINT_LIST and draw their vertices with draw, not drawPoints", () => {
        expect( drawPointMesh() ).toEqual( { draw_mode: RenderPipeline.DrawMode.POINT_LIST, index_format: undefined, calls: [
            [ "setVertexBuffer", 0, "position" ],
            [ "draw", 3, undefined ],
        ] } );
    } );

    test( "points with 7 indices draw with drawIndexed and no strip index format", () => {
        expect( drawPointMesh( { indices: [ 0, 1, 2, 0, 1, 2, 0 ] } ) ).toEqual( { draw_mode: RenderPipeline.DrawMode.POINT_LIST, index_format: undefined, calls: [
            [ "setVertexBuffer", 0, "position" ],
            [ "setIndexBuffer", "index", RenderPassEncoder.IndexFormat.UINT16 ],
            [ "drawIndexed", 7, undefined, 0 ],
        ] } );
    } );

    test( "instanced points pass the instance count to draw and drawIndexed", () => {
        expect( drawPointMesh( { instances: 5 } ).calls ).toEqual( [
            [ "setVertexBuffer", 0, "position" ],
            [ "setVertexBuffer", 1, "instances", 0 ],
            [ "draw", 3, 5 ],
        ] );
        expect( drawPointMesh( { indices: [ 2, 1, 0 ], instances: 5 } ).calls ).toEqual( [
            [ "setVertexBuffer", 0, "position" ],
            [ "setVertexBuffer", 1, "instances", 0 ],
            [ "setIndexBuffer", "index", RenderPassEncoder.IndexFormat.UINT16 ],
            [ "drawIndexed", 3, 5, 0 ],
        ] );
    } );

    test( "a point sprite declaration keeps POINTS and draws with drawPoints", () => {
        expect( drawPointMesh( { declared: RenderPipeline.DrawMode.POINTS } ) ).toEqual( { draw_mode: RenderPipeline.DrawMode.POINTS, index_format: undefined, calls: [
            [ "setVertexBuffer", 0, "position" ],
            [ "drawPoints", 3 ],
        ] } );
    } );

    test( "a point sprite declaration for points with indices throws with the pipeline name", () => {
        expect( () => drawPointMesh( { indices: [ 0, 1, 2 ], declared: RenderPipeline.DrawMode.POINTS } ) )
            .toThrow( "mapray: probe draws point sprites, which cannot use the index data of this mesh" );
    } );

} );


test( "encode draws a non-indexed mesh that is not points with draw", () => {
    const glenv = createGlenv();
    const position = new MeshBuffer( glenv, new Float32Array( 9 ) );
    const init = new Mesh.Initializer( Mesh.DrawMode.TRIANGLES, 3 );
    init.addAttribute( "a_position", position, 3, Mesh.ComponentType.FLOAT, { byte_stride: 12 } );
    const mesh = new Mesh( glenv, init );

    const resolved = mesh.resolveOption( option( [
        { name: "a_position", location: 0, format: "float32x3", byte_offset: 0 },
    ], 12 ) );

    const encoder = createEncoderStub();
    mesh.encode( encoder, resolved );
    expect( describeCalls( encoder.calls, { position: position.buffer } ) ).toEqual( [
        [ "setVertexBuffer", 0, "position" ],
        [ "draw", 3 ],
    ] );
} );


test( "encode after dispose throws instead of using the kept option", () => {
    const { mesh } = createTwoBufferMesh( createGlenv() );
    const resolved = mesh.resolveOption( twoSlotOption() );
    mesh.encode( createEncoderStub(), resolved );

    // バッファの破棄後に同じディスクリプタを再利用しないことを確認する。
    mesh.dispose();
    expect( () => mesh.encode( createEncoderStub(), resolved ) )
        .toThrow( /this mesh has no 'a_position'/ );
} );


// WebGPU のインデックス付きストリップは `stripIndexFormat` を要求する。
// 指定したフォーマットと実際のインデックスの型が異なる場合、パイプラインの生成に失敗する。

function createStripMesh( glenv, indices )
{
    const position = new MeshBuffer( glenv, new Float32Array( 9 ) );
    const init = new Mesh.Initializer( Mesh.DrawMode.TRIANGLE_STRIP, 3 );
    init.addAttribute( "a_position", position, 3, Mesh.ComponentType.FLOAT, { byte_stride: 12 } );

    const type = ( indices instanceof Uint32Array )
        ? Mesh.ComponentType.UNSIGNED_INT : Mesh.ComponentType.UNSIGNED_SHORT;
    init.addIndex( new MeshBuffer( glenv, indices, { target: MeshBuffer.Target.INDEX } ),
                   indices.length, type );
    return new Mesh( glenv, init );
}


const STRIP_ATTRIBUTES = [ { name: "a_position", location: 0, format: "float32x3", byte_offset: 0 } ];


test( "a strip option has the index format", () => {
    const glenv = createGlenv();

    const short = createStripMesh( glenv, new Uint16Array( [ 0, 1, 2 ] ) );
    expect( short.resolveOption( option( STRIP_ATTRIBUTES, 12 ) ).index_format )
        .toBe( RenderPassEncoder.IndexFormat.UINT16 );

    const int = createStripMesh( glenv, new Uint32Array( [ 0, 1, 2 ] ) );
    expect( int.resolveOption( option( STRIP_ATTRIBUTES, 12 ) ).index_format )
        .toBe( RenderPassEncoder.IndexFormat.UINT32 );
} );


test( "an option that is not a strip has no index format", () => {
    const glenv = createGlenv();
    const position = new MeshBuffer( glenv, new Float32Array( 9 ) );
    const init = new Mesh.Initializer( Mesh.DrawMode.TRIANGLES, 3 );
    init.addAttribute( "a_position", position, 3, Mesh.ComponentType.FLOAT, { byte_stride: 12 } );
    init.addIndex( new MeshBuffer( glenv, new Uint16Array( [ 0, 1, 2 ] ),
                                   { target: MeshBuffer.Target.INDEX } ),
                   3, Mesh.ComponentType.UNSIGNED_SHORT );
    const mesh = new Mesh( glenv, init );

    expect( mesh.resolveOption( option( STRIP_ATTRIBUTES, 12 ) ).index_format ).toBeUndefined();
} );


// パイプラインのキー (RenderPipeline.key)。キーに入らない値をディスクリプタから埋め込むと、
// 並びの違うメッシュが 1 本のパイプラインを共有してエラーを出さずに崩れる。

test( "a different vertex buffer byte_base gives a different key", () => {
    // 属性ごとの連続ブロックで詰まった glTF は `byte_base` だけが違う。
    // WebGL2 は属性のオフセットへ、WebGPU は `setVertexBuffer` のオフセットへ
    // これを埋め込むので、同じキーになるとブロックの先頭を間違えて読む
    const keyOf = byte_base => {
        const o = option( STRIP_ATTRIBUTES, 12 );
        o.vertex_buffers[0].byte_base = byte_base;
        return RenderPipeline.key( o );
    };

    expect( keyOf( 96 ) ).not.toBe( keyOf( 0 ) );
    expect( keyOf( 96 ) ).toBe( keyOf( 96 ) );
} );


test( "a different index format gives a different key", () => {
    const keyOf = index_format => RenderPipeline.key(
        { ...option( STRIP_ATTRIBUTES, 12 ), index_format } );

    expect( keyOf( RenderPassEncoder.IndexFormat.UINT16 ) )
        .not.toBe( keyOf( RenderPassEncoder.IndexFormat.UINT32 ) );
    expect( keyOf( RenderPassEncoder.IndexFormat.UINT16 ) )
        .toBe( keyOf( RenderPassEncoder.IndexFormat.UINT16 ) );
} );


test( "options that differ only in color_outputs get different keys", () => {
    const keyOf = color_outputs => RenderPipeline.key( { ...option( STRIP_ATTRIBUTES, 12 ), color_outputs } );

    expect( keyOf( 1 ) ).not.toBe( keyOf( undefined ) );
    expect( keyOf( 1 ) ).not.toBe( keyOf( 2 ) );
    expect( keyOf( 1 ) ).toBe( keyOf( 1 ) );
} );


test( "an attribute marked gl_float reads unsigned integer components as unnormalized floats on WebGL2 only", () => {
    const glenv = createGlenv();
    const position = new MeshBuffer( glenv, new Float32Array( 12 ) );
    const joints   = new MeshBuffer( glenv, new Uint8Array( 16 ) );
    const init = new Mesh.Initializer( Mesh.DrawMode.TRIANGLES, 4 );
    init.addAttribute( "a_position", position, 3, Mesh.ComponentType.FLOAT, { byte_stride: 12 } );
    init.addAttribute( "a_joint",    joints,   4, Mesh.ComponentType.UNSIGNED_BYTE, { byte_stride: 4 } );
    const mesh = new Mesh( glenv, init );

    const declared = {
        ...option( [], 12 ),
        vertex_buffers: [
            { attributes: [ { name: "a_position", location: 0 } ] },
            { attributes: [ { name: "a_joint",    location: 6, gl_float: true } ] },
        ],
    };
    const joint = mesh.resolveOption( declared ).vertex_buffers[1].attributes[0];
    expect( joint.format ).toBe( "uscaled8x4" );
    expect( vertexAttributeOf( glenv.context, joint.format ) )
        .toEqual( { count: 4, type: glenv.context.UNSIGNED_BYTE, normalized: false, integer: false } );

    // gl_float の無い属性は整数のまま (vertexAttribIPointer)
    const plain = { ...declared, vertex_buffers: [ declared.vertex_buffers[0], { attributes: [ { name: "a_joint", location: 6 } ] } ] };
    expect( mesh.resolveOption( plain ).vertex_buffers[1].attributes[0].format ).toBe( "uint8x4" );
} );


test( "an INT attribute without a declared format resolves to sint32x3 and WebGL2 reads it as integers", () => {
    const glenv = createGlenv();
    const position = new MeshBuffer( glenv, new Float32Array( 9 ) );
    const ids      = new MeshBuffer( glenv, new Int32Array( 9 ) );
    const init = new Mesh.Initializer( Mesh.DrawMode.TRIANGLES, 3 );
    init.addAttribute( "a_position", position, 3, Mesh.ComponentType.FLOAT, { byte_stride: 12 } );
    init.addAttribute( "a_id",       ids,      3, Mesh.ComponentType.INT,   { byte_stride: 12 } );
    const mesh = new Mesh( glenv, init );

    const declared = {
        ...option( [], 12 ),
        vertex_buffers: [
            { attributes: [ { name: "a_position", location: 0 } ] },
            { attributes: [ { name: "a_id",       location: 1 } ] },
        ],
    };
    const id = mesh.resolveOption( declared ).vertex_buffers[1];
    expect( id.byte_stride ).toBe( 12 );
    expect( id.attributes[0].format ).toBe( "sint32x3" );
    expect( vertexAttributeOf( glenv.context, id.attributes[0].format ) )
        .toEqual( { count: 3, type: glenv.context.INT, normalized: false, integer: true } );

    glenv._device = createWebGPUDeviceStub();
    expect( mesh.resolveOption( declared ).vertex_buffers[1].attributes[0].format ).toBe( "sint32x3" );
} );


test( "an instanced slot passes through resolveOption and encode binds the given instance records with their count", () => {
    const glenv = createGlenv();
    const position = new MeshBuffer( glenv, new Float32Array( 9 ) );
    const index    = new MeshBuffer( glenv, new Uint16Array( [ 0, 1, 2 ] ), { target: MeshBuffer.Target.INDEX } );
    const init = new Mesh.Initializer( Mesh.DrawMode.TRIANGLES, 3 );
    init.addAttribute( "a_position", position, 3, Mesh.ComponentType.FLOAT, { byte_stride: 12 } );
    init.addIndex( index, 3, Mesh.ComponentType.UNSIGNED_SHORT );
    const mesh = new Mesh( glenv, init );

    const instanced = { instanced: true, byte_stride: 80, attributes: [
        { name: "a_instance_row0", location: 8, format: "float32x4", byte_offset: 0 } ] };
    const resolved = mesh.resolveOption( {
        ...option( [], 12 ),
        vertex_buffers: [ { attributes: [ { name: "a_position", location: 0 } ] }, instanced ],
    } );
    expect( resolved.vertex_buffers[1] ).toBe( instanced );

    const calls = [];
    const encoder = {
        setVertexBuffer: ( ...args ) => calls.push( [ "setVertexBuffer", ...args ] ),
        setIndexBuffer:  ( ...args ) => calls.push( [ "setIndexBuffer", ...args ] ),
        drawIndexed:     ( ...args ) => calls.push( [ "drawIndexed", ...args ] ),
    };
    const records = { label: "records" };
    mesh.encode( encoder, resolved, { buffer: records, byte_offset: 160, count: 7 } );
    expect( describeCalls( calls, { position: position.buffer, index: index.buffer, records } ) ).toEqual( [
        [ "setVertexBuffer", 0, "position" ],
        [ "setVertexBuffer", 1, "records", 160 ],
        [ "setIndexBuffer", "index", RenderPassEncoder.IndexFormat.UINT16 ],
        [ "drawIndexed", 3, 7, 0 ],
    ] );

    expect( () => mesh.encode( encoder, resolved ) ).toThrow( /holds instances but none were given/ );
} );


test( "encode starts at the index the index data's byte offset points to", () => {
    const glenv = createGlenv();
    const position = new MeshBuffer( glenv, new Float32Array( 9 ) );
    const index    = new MeshBuffer( glenv, new Uint16Array( [ 9, 9, 9, 0, 1, 2 ] ), { target: MeshBuffer.Target.INDEX } );
    const init = new Mesh.Initializer( Mesh.DrawMode.TRIANGLES, 3 );
    init.addAttribute( "a_position", position, 3, Mesh.ComponentType.FLOAT, { byte_stride: 12 } );
    init.addIndex( index, 3, Mesh.ComponentType.UNSIGNED_SHORT, { byte_offset: 6 } );
    const mesh = new Mesh( glenv, init );

    const calls = [];
    const encoder = {
        setVertexBuffer: () => {},
        setIndexBuffer:  () => {},
        drawIndexed:     ( ...args ) => calls.push( args ),
    };
    mesh.encode( encoder, mesh.resolveOption( option( [ { name: "a_position", location: 0, format: "float32x3", byte_offset: 0 } ], 12 ) ) );
    expect( calls ).toEqual( [ [ 3, undefined, 3 ] ] );
} );


test( "a B3D tile with 3-component positions and normals resolves on WebGL2 as it is", () => {
    // B3dBinary が WebGL2 向けに作るメッシュ。WebGPU に無い 3 成分のフォーマットのまま GL へ渡す
    const glenv = createGlenv();
    const init = new Mesh.Initializer( Mesh.DrawMode.TRIANGLES, 3 );
    init.addIndex( new MeshBuffer( glenv, new Uint16Array( [ 0, 1, 2 ] ), { target: MeshBuffer.Target.INDEX } ), 3, Mesh.ComponentType.UNSIGNED_SHORT );
    init.addAttribute( "a_position", new MeshBuffer( glenv, new Uint16Array( 9 ) ), 3, Mesh.ComponentType.UNSIGNED_SHORT, { normalized: true } );
    init.addAttribute( "a_normal",   new MeshBuffer( glenv, new Int8Array( 12 ) ),  3, Mesh.ComponentType.BYTE, { normalized: true } );
    init.addAttribute( "a_texcoord", new MeshBuffer( glenv, new Uint16Array( 6 ) ), 2, Mesh.ComponentType.UNSIGNED_SHORT, { normalized: true } );
    const mesh = new Mesh( glenv, init );

    const resolved = mesh.resolveOption( B3dPipeline.option( PASS, new RenderState( {} ), {} ) );
    const slots = resolved.vertex_buffers.map( b => [ b.attributes[0].name, b.attributes[0].format, b.byte_stride ] );
    expect( slots ).toEqual( [ [ "a_position", "unorm16x3", 6 ], [ "a_normal", "snorm8x3", 3 ], [ "a_texcoord", "unorm16x2", 4 ] ] );
} );


test( "addIndex rejects 8-bit indices instead of reading them as 16-bit", () => {
    const glenv = createGlenv();
    const index = new MeshBuffer( glenv, new Uint8Array( [ 0, 1, 2, 0 ] ), { target: MeshBuffer.Target.INDEX } );
    const init  = new Mesh.Initializer( Mesh.DrawMode.TRIANGLES, 3 );
    expect( () => init.addIndex( index, 3, Mesh.ComponentType.UNSIGNED_BYTE ) ).toThrow( /index type/ );
} );
