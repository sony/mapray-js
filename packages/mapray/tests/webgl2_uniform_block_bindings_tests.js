import { BindGroupLayout, GpuBuffer, RenderPass, RenderState, TextureFormat,
         UniformBufferFormat, UniformFormat } from "../dist/es/gpu/index";
import { WebGL2Device, WebGL2UniformBlockBindings } from "../dist/es/gpu/webgl2/index";
import { createGLStub } from "./mocks/webgl2-stub.cjs";

const K = BindGroupLayout.Kind;

// GLSL の uniform ブロックは、プログラム側のバインドポイント (uniformBlockBinding) と、バッファ側のバインドポイント
// (bindBufferBase) が同じ番号のときだけ、そのバッファを読む (GLSL ES 3.00 の 4.3.7 節、OpenGL ES 3.0 の 2.12.6 節)。


function createDevice()
{
    const stub = createGLStub();
    return { stub, device: WebGL2Device.create( { width: 8, height: 4, getContext: () => stub.gl } ) };
}


function blockLayout( name )
{
    return new BindGroupLayout( 0, [ { name, binding: 0, kind: K.UNIFORM_BUFFER, whole_buffer: true } ] );
}


/** `name` のブロックを宣言した GLSL で、そのブロックを丸ごとバインドするパイプラインを作る */
function blockPipeline( device, name )
{
    const glsl = `#version 300 es\nuniform ${name} {\n    vec4 value;\n};\nvoid main() {}\n`;
    return device.createPipeline( {
        label:  "block",
        shader: { vertex_glsl: glsl, fragment_glsl: glsl },
        vertex_buffers: [],
        bind_group_layouts: [ blockLayout( name ) ],
        render_state: new RenderState( {} ),
        pass: new RenderPass( { color: [ { format: TextureFormat.Format.RGBA8 } ] } ),
    } );
}


test( "the pipeline links a block to the same binding point that its bind group binds the buffer to", () => {
    const { stub, device } = createDevice();
    const gl = stub.gl;

    stub.clear();
    const pipeline = blockPipeline( device, "MaprayPunctualLights" );
    const links = stub.of( "uniformBlockBinding" ).map( c => c.args );
    expect( links.length ).toBe( 1 );
    expect( links[0][0] ).toBe( pipeline.handle );

    const buffer = device.createBuffer( 64, GpuBuffer.Usage.UNIFORM );
    const group = device.createBindGroup( blockLayout( "MaprayPunctualLights" ), { MaprayPunctualLights: buffer } );
    stub.clear();
    group.bind( pipeline.handle );

    expect( stub.of( "bindBufferBase" ).map( c => c.args ) ).toEqual( [ [ gl.UNIFORM_BUFFER, links[0][2], buffer.handle ] ] );
} );


test( "the immediate path links every declared block to its point in the table", () => {
    const { stub } = createDevice();
    const gl = stub.gl;
    const program = gl.createProgram();
    const shader = gl.createShader( gl.VERTEX_SHADER );
    gl.shaderSource( shader, "uniform MaprayPunctualLights {\n vec4 value;\n};\n" );
    gl.attachShader( program, shader );

    stub.clear();
    WebGL2UniformBlockBindings.linkDeclaredBlocks( gl, program );

    expect( stub.of( "uniformBlockBinding" ).map( c => c.args[2] ) )
        .toEqual( [ WebGL2UniformBlockBindings.pointOf( "MaprayPunctualLights" ) ] );
} );


test.each( [
    [ -1, 0 ], [ 4, 0 ], [ 0, -1 ], [ 0, 8 ], [ 1, 4 ],
] )( "generatedPointOf throws for group %i, block %i, which has no binding point", ( group, ordinal ) => {
    expect( () => WebGL2UniformBlockBindings.generatedPointOf( group, ordinal ) )
        .toThrow( `no uniform block binding point for group ${group}, block ${ordinal}` );
} );


test( "linkBlock gives no binding point to a block that the linker removed", () => {
    const { stub } = createDevice();
    stub.gl.getUniformBlockIndex = () => stub.gl.INVALID_INDEX;
    stub.clear();
    WebGL2UniformBlockBindings.linkBlock( stub.gl, stub.gl.createProgram(), "MaprayPunctualLights" );
    expect( stub.of( "uniformBlockBinding" ) ).toEqual( [] );
} );


test( "no two blocks in the table share a binding point", () => {
    const points = Object.values( WebGL2UniformBlockBindings.POINTS );
    expect( points.length ).toBeGreaterThan( 0 );
    expect( new Set( points ).size ).toBe( points.length );
} );


test( "binding the same buffer to the same point again sends nothing", () => {
    const { stub, device } = createDevice();
    const bindings = device.uniform_block_bindings;
    const a = device.createBuffer( 64, GpuBuffer.Usage.UNIFORM );
    const b = device.createBuffer( 64, GpuBuffer.Usage.UNIFORM );

    stub.clear();
    bindings.bind( 0, a.handle );
    bindings.bind( 0, a.handle );
    expect( stub.of( "bindBufferBase" ).length ).toBe( 1 );

    bindings.bind( 0, b.handle );
    expect( stub.of( "bindBufferBase" ).length ).toBe( 2 );
} );


test( "the heavy invalidation resends the binding and the invalidation for built-in materials keeps it", () => {
    const { stub, device } = createDevice();
    const bindings = device.uniform_block_bindings;
    const a = device.createBuffer( 64, GpuBuffer.Usage.UNIFORM );
    bindings.bind( 0, a.handle );

    device.invalidateStateTracking( true );
    stub.clear();
    bindings.bind( 0, a.handle );
    expect( stub.of( "bindBufferBase" ).length ).toBe( 0 );

    device.invalidateStateTracking();
    stub.clear();
    bindings.bind( 0, a.handle );
    expect( stub.of( "bindBufferBase" ).length ).toBe( 1 );
} );


test( "a block name missing from the table is rejected by the pipeline and the bind group", () => {
    const { device } = createDevice();
    expect( () => blockPipeline( device, "UnknownBlock" ) ).toThrow( /'UnknownBlock' has no binding point/ );

    const buffer = device.createBuffer( 64, GpuBuffer.Usage.UNIFORM );
    expect( () => device.createBindGroup( blockLayout( "UnknownBlock" ), { UnknownBlock: buffer } ) )
        .toThrow( /'UnknownBlock' has no binding point/ );
} );


test( "a whole-buffer block cannot take a dynamic offset", () => {
    const { device } = createDevice();
    const layout = new BindGroupLayout( 1, [
        { name: "MaprayPunctualLights", binding: 0, kind: K.UNIFORM_BUFFER, whole_buffer: true, has_dynamic_offset: true },
    ] );
    const buffer = device.createBuffer( 64, GpuBuffer.Usage.UNIFORM );
    expect( () => device.createBindGroup( layout, { MaprayPunctualLights: buffer } ) ).toThrow( /no dynamic offset/ );
} );


test( "link a pipeline whose group 0 has seven formatted uniform blocks and check every block gets its own binding point below MAX_UNIFORM_BUFFER_BINDINGS", () => {
    const { stub, device } = createDevice();
    const format = name => new UniformBufferFormat( [ new UniformFormat( name, UniformBufferFormat.UniformType.FLOAT ) ] );
    const names  = [ 0, 1, 2, 3, 4, 5, 6 ].map( i => `u_v${i}` );
    const group0 = new BindGroupLayout( 0, names.map( ( name, i ) => (
        { name: `u_block${i}`, binding: i, kind: K.UNIFORM_BUFFER, format: format( name ) } ) ) );
    // 後ろのグループの番号とも重ならないこと
    const group1 = new BindGroupLayout( 1, [ { name: "u_next", binding: 0, kind: K.UNIFORM_BUFFER, format: format( "u_w" ) } ] );
    const glsl = "#version 300 es\n" + [ ...names, "u_w" ].map( n => `uniform float ${n};\n` ).join( "" )
               + `void main() { float s = ${[ ...names, "u_w" ].join( " + " )}; }\n`;

    stub.clear();
    device.createPipeline( {
        label:  "seven",
        shader: { vertex_glsl: glsl, fragment_glsl: glsl },
        vertex_buffers: [],
        bind_group_layouts: [ group0, group1 ],
        render_state: new RenderState( {} ),
        pass: new RenderPass( { color: [ { format: TextureFormat.Format.RGBA8 } ] } ),
    } );

    const points = stub.of( "uniformBlockBinding" ).map( c => c.args[2] );
    expect( points ).toHaveLength( 8 );
    expect( new Set( points ).size ).toBe( 8 );
    // 0 は丸ごとバインドするブロックの表 (POINTS) が使う。24 は MAX_UNIFORM_BUFFER_BINDINGS の最小保証
    expect( points ).not.toContain( WebGL2UniformBlockBindings.pointOf( "MaprayPunctualLights" ) );
    expect( Math.max( ...points ) ).toBeLessThan( 24 );

    // 表の全体でも重ならず、最小保証に収まる (グループ 0 は 8 つ、ほかは 4 つ)
    const all = [ 0, 1, 2, 3 ].flatMap( g => [ ...Array( g === 0 ? 8 : 4 ).keys() ].map( o => WebGL2UniformBlockBindings.generatedPointOf( g, o ) ) );
    expect( new Set( [ ...all, WebGL2UniformBlockBindings.pointOf( "MaprayPunctualLights" ) ] ).size ).toBe( all.length + 1 );
    expect( Math.max( ...all ) ).toBeLessThan( 24 );
} );


// 余ったオフセットは呼び出し側の数え違い。エラーにせず無視すると別の描画の領域を読み違えても気づけない (WebGPU は検証エラー)
test( "a bind group given more dynamic offsets than its dynamic blocks throws", () => {
    const { device } = createDevice();
    const pipeline = blockPipeline( device, "MaprayPunctualLights" );
    const buffer = device.createBuffer( 64, GpuBuffer.Usage.UNIFORM );
    const group = device.createBindGroup( blockLayout( "MaprayPunctualLights" ), { MaprayPunctualLights: buffer } );
    expect( () => group.bind( pipeline.handle, [ 256 ] ) ).toThrow( "1 dynamic offsets were given for 0 block(s)" );
} );
