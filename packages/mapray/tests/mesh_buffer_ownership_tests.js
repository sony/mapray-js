/**
 * Mesh.Initializer から作ったメッシュのバッファ解放
 */
import { createGLStub, StubTexture, StubRenderbuffer, StubFramebuffer } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub } from "./mocks/glenv-stub.js";

global.WebGLTexture      = StubTexture;
global.WebGLRenderbuffer = StubRenderbuffer;
global.WebGLFramebuffer  = StubFramebuffer;

import Mesh from "../dist/es/Mesh";
import MeshBuffer from "../dist/es/MeshBuffer";


function createMeshWithTwoAttributesOnOneBuffer( transfer )
{
    const stub = createGLStub();
    const glenv = createGLEnvStub( stub );

    const shared = new MeshBuffer( glenv, new Float32Array( 6 ) );
    const index  = new MeshBuffer( glenv, new Uint16Array( 3 ), { target: MeshBuffer.Target.INDEX } );

    const init = new Mesh.Initializer( Mesh.DrawMode.TRIANGLES, 3 );
    init.addIndex( index, 3, Mesh.ComponentType.UNSIGNED_SHORT );
    init.addAttribute( "a_position", shared, 3, Mesh.ComponentType.FLOAT );
    init.addAttribute( "a_normal", shared, 3, Mesh.ComponentType.FLOAT, { byte_offset: 12 } );
    if ( transfer ) {
        init.transferBuffers();
    }

    return { stub, mesh: new Mesh( glenv, init ) };
}


test( "disposing a mesh made from an initializer leaves the buffers alive by default", () => {
    const { stub, mesh } = createMeshWithTwoAttributesOnOneBuffer( false );
    mesh.dispose();
    expect( stub.of( "deleteBuffer" ).length ).toBe( 0 );
} );


test( "disposing a mesh whose initializer transferred the buffers deletes each buffer once", () => {
    const { stub, mesh } = createMeshWithTwoAttributesOnOneBuffer( true );
    mesh.dispose();
    expect( stub.of( "deleteBuffer" ).length ).toBe( 2 );
} );
