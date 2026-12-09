// Material.setFloatArray() は公開 API。アプリの材質が uniform float[N] を設定するのに使う。
import Material from "../dist/es/Material";
import { createGLStub } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub } from "./mocks/glenv-stub.js";


function createMaterial()
{
    // ドライバと同じく、配列 uniform は先頭要素の名前 "u_weights[0]" で報告される
    const stub = createGLStub( { uniform_names: [ "u_weights[0]", "u_scale" ], uniform_sizes: { "u_weights[0]": 4 } } );
    const glenv = createGLEnvStub( stub );
    return { stub, material: new Material( glenv, "vs", "fs" ) };
}


test.each( [
    [ "number[]",     [ 0.25, 0.5, 0.75, 1.0 ] ],
    [ "Float32Array", new Float32Array( [ 0.25, 0.5, 0.75, 1.0 ] ) ],
] )( "setFloatArray passes a %s to uniform1fv at the location of the array uniform", ( _name, value ) => {
    const { stub, material } = createMaterial();

    material.setFloatArray( "u_weights[0]", value );

    const calls = stub.of( "uniform1fv" );
    expect( calls.length ).toBe( 1 );
    expect( calls[0].args[0] ).toBe( stub.gl.getUniformLocation( null, "u_weights[0]" ) );
    expect( Array.from( calls[0].args[1] ) ).toEqual( [ 0.25, 0.5, 0.75, 1.0 ] );
} );


test( "setFloatArray does not call GL for a name the program does not have", () => {
    const { stub, material } = createMaterial();

    material.setFloatArray( "u_missing[0]", [ 1, 2 ] );

    expect( stub.of( "uniform1fv" ) ).toEqual( [] );
} );
