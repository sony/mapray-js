import { BindGroupLayout, RenderPass, RenderPipeline, RenderState, TextureFormat,
         UniformBufferFormat, UniformFormat } from "../dist/es/gpu/index";
import { WebGL2BindGroupCache, WebGL2RenderPipeline } from "../dist/es/gpu/webgl2/index";
import { vertexAttributeOf } from "../dist/es/gpu/webgl2/WebGL2RenderPipeline";
import { createGLStub } from "./mocks/webgl2-stub.cjs";
import GL_CONSTANTS from "./mocks/webgl2-constants.cjs";


// 期待値は OpenGL ES 3.0 の VertexAttribPointer・VertexAttribIPointer の型と、
// WebGPU の GPUVertexFormat の名前 (成分の型・ビット数・成分数) から書いたもの
const VERTEX_FORMATS = [
    // format,              count, GL type,              normalized, integer
    [ "float32",            1, "FLOAT",                false, false ],
    [ "float32x3",          3, "FLOAT",                false, false ],
    [ "float16x2",          2, "HALF_FLOAT",           false, false ],
    [ "uint8x4",            4, "UNSIGNED_BYTE",        false, true  ],
    [ "sint8x2",            2, "BYTE",                 false, true  ],
    [ "unorm8x4",           4, "UNSIGNED_BYTE",        true,  false ],
    [ "snorm8x4",           4, "BYTE",                 true,  false ],
    [ "uint16x2",           2, "UNSIGNED_SHORT",       false, true  ],
    [ "sint16x4",           4, "SHORT",                false, true  ],
    [ "unorm16x2",          2, "UNSIGNED_SHORT",       true,  false ],
    [ "snorm16x4",          4, "SHORT",                true,  false ],
    [ "uint32",             1, "UNSIGNED_INT",         false, true  ],
    [ "sint32x3",           3, "INT",                  false, true  ],
    [ "uscaled8x4",         4, "UNSIGNED_BYTE",        false, false ],
    [ "sscaled16x2",        2, "SHORT",                false, false ],
    [ "uscaled32",          1, "UNSIGNED_INT",         false, false ],
    [ "snorm10_10_10_2",    4, "INT_2_10_10_10_REV",   true,  false ],
];


test.each( VERTEX_FORMATS )(
    "the vertex format %s is read as %i components of %s (normalized: %s, integer: %s)", ( format, count, type, normalized, integer ) => {
    expect( GL_CONSTANTS[type] ).toBeDefined();
    expect( vertexAttributeOf( GL_CONSTANTS, format ) ).toEqual( { count, type: GL_CONSTANTS[type], normalized, integer } );
} );


test.each( [ "float32x", "float64x3", "foo32x3", "sint16x5", "snorm32x4" ] )(
    "an unknown vertex format %s is rejected", format => {
        expect( () => vertexAttributeOf( GL_CONSTANTS, format ) ).toThrow( `mapray: unknown vertex format: ${format}` );
    } );


/** u_a・u_b (vec4) と u_arr (vec4[2])。std140 の位置は 0・16・32、大きさは 64 */
const SKY = new UniformBufferFormat( [
    new UniformFormat( "u_a",   UniformBufferFormat.UniformType.VEC4 ),
    new UniformFormat( "u_b",   UniformBufferFormat.UniformType.VEC4 ),
    new UniformFormat( "u_arr", UniformBufferFormat.UniformType.VEC4, 2 ),
] );
const SKY_LAYOUT = new BindGroupLayout( 0, [ { name: "u_sky", binding: 0, format: SKY, kind: BindGroupLayout.Kind.UNIFORM_BUFFER } ] );


/** スタブの GL でパイプラインを作る。`option` のエントリ (`undefined` を含む) は既定を上書きする */
function createPipeline( stub, { shader = {}, ...option } = {} )
{
    return new WebGL2RenderPipeline( stub.gl, new WebGL2BindGroupCache( stub.gl ), {
        label: "sky",
        vertex_buffers: [],
        bind_group_layouts: [],
        render_state: new RenderState( {} ),
        pass: new RenderPass( { color: [ { format: TextureFormat.Format.RGBA8 } ] } ),
        ...option,
        shader: { vertex_glsl: "void main() {}", fragment_glsl: "void main() {}", ...shader },
    } );
}


test( "generated GLSL blocks follow the version and extensions after leading comments", () => {
    const stub = createGLStub();
    const header = "\n/* shader header\n */\n#version 300 es\n// extension\n#define FEATURE 1\n#extension GL_EXT_test : enable\n";
    const vertex_glsl = header + "uniform vec4 u_a;\nvoid main() {}";
    createPipeline( stub, { bind_group_layouts: [ SKY_LAYOUT ], shader: { vertex_glsl } } );
    const source = stub.of( "shaderSource" )[0].args[1];
    expect( source.startsWith( header + "layout(std140) uniform MaprayBlock_u_sky" ) ).toBe( true );
} );


test( "generated GLSL blocks stay outside a conditional extension header", () => {
    const stub = createGLStub();
    const header = "#version 300 es\n#ifdef USE_EXTENSION\n#extension GL_EXT_test : enable\n#endif\n";
    const vertex_glsl = header + "uniform vec4 u_a;\nvoid main() {}";
    createPipeline( stub, { bind_group_layouts: [ SKY_LAYOUT ], shader: { vertex_glsl } } );
    const source = stub.of( "shaderSource" )[0].args[1];
    expect( source.startsWith( header + "layout(std140) uniform MaprayBlock_u_sky" ) ).toBe( true );
} );


test( "a pipeline without a fragment GLSL source throws", () => {
    expect( () => createPipeline( createGLStub(), { shader: { fragment_glsl: undefined } } ) )
        .toThrow( "no GLSL source was given to the pipeline" );
} );


test.each( [
    [ "VERTEX_SHADER",   "vertex" ],
    [ "FRAGMENT_SHADER", "fragment" ],
] )( "a %s that fails to compile throws with its stage, the label and the log", ( type, stage ) => {
    const stub = createGLStub();
    stub.gl.createShader = shader_type => ( { shader_type } );
    stub.gl.getShaderParameter = shader => shader.shader_type !== GL_CONSTANTS[type];
    stub.gl.getShaderInfoLog = () => "ERROR: 0:1: oops";
    expect( () => createPipeline( stub ) ).toThrow( `failed to compile the ${stage} shader (sky): ERROR: 0:1: oops` );
    const deleted = stub.of( "deleteShader" ).map( call => call.args[0].shader_type );
    expect( deleted ).toHaveLength( stage === "vertex" ? 1 : 2 );
    expect( deleted ).toContain( GL_CONSTANTS.VERTEX_SHADER );
} );


test.each( [
    [ "sky",     "failed to link the program (sky): link log" ],
    [ undefined, "failed to link the program: link log" ],
] )( "a program with the label %s that fails to link throws with the log and is deleted", ( label, message ) => {
    const stub = createGLStub();
    stub.gl.getProgramParameter = () => false;
    stub.gl.getProgramInfoLog = () => "link log";
    expect( () => createPipeline( stub, { label } ) ).toThrow( message );
    expect( stub.of( "deleteProgram" ) ).toHaveLength( 1 );
} );


test.each( [
    "POINTS", "LINES", "LINE_STRIP", "TRIANGLES", "TRIANGLE_STRIP",
] )( "the draw mode %s draws with the GL mode of the same name", name => {
    const draw_mode = RenderPipeline.DrawMode[name];
    expect( createPipeline( createGLStub(), { draw_mode } ).gl_draw_mode ).toBe( GL_CONSTANTS[name] );
} );


test( "the draw mode POINT_LIST draws with gl.POINTS, whose size the vertex shader writes", () => {
    const draw_mode = RenderPipeline.DrawMode.POINT_LIST;
    expect( createPipeline( createGLStub(), { draw_mode } ).gl_draw_mode ).toBe( GL_CONSTANTS.POINTS );
} );


test( "a generated uniform block that the linker removed gets no binding point", () => {
    const stub = createGLStub();
    stub.gl.getUniformBlockIndex = () => GL_CONSTANTS.INVALID_INDEX;
    createPipeline( stub, { bind_group_layouts: [ SKY_LAYOUT ] } );
    expect( stub.of( "uniformBlockBinding" ) ).toEqual( [] );
} );


test.each( [
    [ "sky",     "the uniform block 'MaprayBlock_u_sky' of the pipeline 'sky' is 80 bytes in GLSL but 64 bytes in its format" ],
    [ undefined, "the uniform block 'MaprayBlock_u_sky' is 80 bytes in GLSL but 64 bytes in its format" ],
] )( "a uniform block larger in GLSL than its format throws for the label %s", ( label, message ) => {
    const stub = createGLStub();
    stub.gl.getActiveUniformBlockParameter = ( program, index, pname ) =>
        pname === GL_CONSTANTS.UNIFORM_BLOCK_DATA_SIZE ? 80 : new Uint32Array( 0 );
    expect( () => createPipeline( stub, { label, bind_group_layouts: [ SKY_LAYOUT ] } ) ).toThrow( message );
} );


test.each( [
    [ "the format offsets, with the array reported as name[0]", [ 0, 16, 32 ], null ],
    [ "another offset", [ 0, 4, 32 ],
      "'u_b' of the uniform block 'MaprayBlock_u_sky' of the pipeline 'sky' is at byte 4 in GLSL but at 16 in its format" ],
] )( "uniform block members at %s link or throw with the member and both offsets", ( _what, offsets, message ) => {
    const stub = createGLStub();
    const names = [ "u_a", "u_b", "u_arr[0]" ];
    stub.gl.getActiveUniformBlockParameter = ( program, index, pname ) =>
        pname === GL_CONSTANTS.UNIFORM_BLOCK_DATA_SIZE ? SKY.byte_size : new Uint32Array( [ 0, 1, 2 ] );
    stub.gl.getActiveUniforms = ( program, indices, pname ) => ( pname === GL_CONSTANTS.UNIFORM_OFFSET ? offsets : [] );
    stub.gl.getActiveUniform = ( program, index ) => ( { name: names[index], size: 1, type: 0 } );
    const create = () => createPipeline( stub, { bind_group_layouts: [ SKY_LAYOUT ] } );
    if ( message === null ) expect( create ).not.toThrow();
    else                    expect( create ).toThrow( message );
} );


test.each( [
    [ "sky",     "the uniform 'u_loose' of the pipeline 'sky' is in no uniform block" ],
    [ undefined, "the uniform 'u_loose' of the pipeline is in no uniform block" ],
] )( "a uniform outside every block throws for the label %s", ( label, message ) => {
    const stub = createGLStub( { resolve_uniforms: true } );
    const vertex_glsl = "uniform sampler2D u_image;\nuniform float u_loose;\nvoid main() {}";
    expect( () => createPipeline( stub, { label, shader: { vertex_glsl } } ) ).toThrow( message );
} );


test( "a linked program that fails the uniform validation is deleted", () => {
    const stub = createGLStub( { resolve_uniforms: true } );
    const vertex_glsl = "uniform float u_loose;\nvoid main() {}";
    expect( () => createPipeline( stub, { shader: { vertex_glsl } } ) ).toThrow( "is in no uniform block" );
    expect( stub.of( "deleteProgram" ) ).toHaveLength( 1 );
} );


test( "a sampler uniform outside every block links", () => {
    const stub = createGLStub( { resolve_uniforms: true } );
    expect( () => createPipeline( stub, { shader: { vertex_glsl: "uniform sampler2D u_image;\nvoid main() {}" } } ) ).not.toThrow();
} );


test( "a uniform outside every block whose name GL does not report is named by its index", () => {
    const stub = createGLStub( { resolve_uniforms: true } );
    stub.gl.getActiveUniform = () => null;
    expect( () => createPipeline( stub, { shader: { vertex_glsl: "uniform float u_loose;\nvoid main() {}" } } ) )
        .toThrow( "the uniform '#0' of the pipeline 'sky' is in no uniform block" );
} );


test( "an unregistered whole-buffer block releases the linked program", () => {
    const stub = createGLStub();
    const layout = new BindGroupLayout( 0, [
        { name: "UnregisteredBlock", binding: 0, kind: BindGroupLayout.Kind.UNIFORM_BUFFER, whole_buffer: true },
    ] );

    expect( () => createPipeline( stub, { bind_group_layouts: [ layout ] } ) ).toThrow( /UnregisteredBlock/ );
    expect( stub.of( "deleteProgram" ) ).toHaveLength( 1 );
} );


test( "duplicate texture names release the linked program", () => {
    const stub = createGLStub();
    const entry = { name: "u_texture", binding: 0, kind: BindGroupLayout.Kind.TEXTURE };
    const layouts = [ new BindGroupLayout( 0, [ entry ] ), new BindGroupLayout( 1, [ entry ] ) ];

    expect( () => createPipeline( stub, { bind_group_layouts: layouts } ) ).toThrow( "declared in two bind groups" );
    expect( stub.of( "deleteProgram" ) ).toHaveLength( 1 );
} );


test( "generated GLSL blocks precede a conditional branch body and follow extensions on other paths", () => {
    const stub = createGLStub();
    const vertex_glsl = "#version 300 es\n#if USE_EXTENSION\n#extension all : disable\n#else\n"
        + "vec4 fallback() { return u_a; }\n#endif\nuniform vec4 u_a;\nvoid main() {}";
    createPipeline( stub, { bind_group_layouts: [ SKY_LAYOUT ], shader: { vertex_glsl } } );
    const source = stub.of( "shaderSource" )[0].args[1];
    const first_block = source.indexOf( "layout(std140) uniform MaprayBlock_u_sky" );
    expect( first_block ).toBeGreaterThan( source.indexOf( "#extension all : disable" ) );
    expect( first_block ).toBeLessThan( source.indexOf( "vec4 fallback" ) );
    expect( source.match( /#ifndef MAPRAY_GENERATED_UNIFORM_BLOCKS/g ) ).toHaveLength( 2 );
} );
