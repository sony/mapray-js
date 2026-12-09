import { createGLStub } from "./mocks/webgl2-stub.cjs";


function attachProgram( gl, source ) {
    const program = gl.createProgram();
    const shader = gl.createShader( gl.FRAGMENT_SHADER );
    gl.shaderSource( shader, source );
    gl.attachShader( program, shader );
    gl.linkProgram( program );
    return program;
}


test( "the WebGL stub keeps uniform block sizes separate across programs", () => {
    const { gl } = createGLStub();
    const color = attachProgram( gl, "layout(std140) uniform Data { vec4 value; };" );
    const matrix = attachProgram( gl, "layout(std140) uniform Data { mat4 value; };" );

    // std140 の vec4 は 16 バイト、mat4 は vec4 4 本で 64 バイト。
    const color_index = gl.getUniformBlockIndex( color, "Data" );
    const matrix_index = gl.getUniformBlockIndex( matrix, "Data" );
    expect( gl.getActiveUniformBlockParameter( color, color_index, gl.UNIFORM_BLOCK_DATA_SIZE ) ).toBe( 16 );
    expect( gl.getActiveUniformBlockParameter( matrix, matrix_index, gl.UNIFORM_BLOCK_DATA_SIZE ) ).toBe( 64 );
} );


test( "the WebGL stub keeps sampler types separate across programs", () => {
    const { gl } = createGLStub( { resolve_uniforms: true } );
    const image = attachProgram( gl, "uniform sampler2D tex;" );
    const volume = attachProgram( gl, "uniform sampler3D tex;" );

    expect( gl.getActiveUniforms( image, [ 0 ], gl.UNIFORM_TYPE ) ).toEqual( [ gl.SAMPLER_2D ] );
    expect( gl.getActiveUniforms( volume, [ 0 ], gl.UNIFORM_TYPE ) ).toEqual( [ gl.SAMPLER_3D ] );
} );


test.each( [ "2 * 2", "LIGHTS * VECTORS_PER_LIGHT" ] )(
    "the WebGL stub counts all uniform array elements with length %s", expression => {
        const { gl } = createGLStub();
        const program = attachProgram( gl, `
            #define LIGHTS 2
            #define VECTORS_PER_LIGHT 2
            layout(std140) uniform Data {
                highp vec4 lights[${expression}];
                float scale;
            };
        ` );
        const index = gl.getUniformBlockIndex( program, "Data" );

        // vec4 4 本の後ろに float 1 個が続き、ブロックの末尾を 16 バイト境界に丸める。
        expect( gl.getActiveUniformBlockParameter( program, index, gl.UNIFORM_BLOCK_DATA_SIZE ) ).toBe( 80 );
    }
);


test( "the WebGL stub reports an unresolved uniform array length when queried", () => {
    const { gl } = createGLStub();
    const program = attachProgram( gl, "layout(std140) uniform Data { vec4 lights[MISSING_COUNT]; };" );
    const index = gl.getUniformBlockIndex( program, "Data" );

    expect( () => gl.getActiveUniformBlockParameter( program, index, gl.UNIFORM_BLOCK_DATA_SIZE ) )
        .toThrow( "WebGL stub cannot resolve uniform array length 'MISSING_COUNT'" );
} );
