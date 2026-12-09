import { BindGroupLayout, GpuBuffer, RenderPass, RenderPassEncoder, RenderState, TextureFormat } from "../dist/es/gpu/index";
import { WebGL2BindGroupCache, WebGL2Buffer, WebGL2Framebuffers, WebGL2RenderPass,
         WebGL2RenderPassEncoder, WebGL2RenderPipeline, WebGL2RenderState,
         WebGL2VertexAttribs } from "../dist/es/gpu/webgl2/index";
import { createGLStub } from "./mocks/webgl2-stub.cjs";


function fixture() {
    const stub = createGLStub();
    const gl = stub.gl;
    const pass = new RenderPass( { color: [ { format: TextureFormat.Format.RGBA8 } ] } );
    const render_pass = new WebGL2RenderPass( gl, new WebGL2Framebuffers( gl ) );
    const encoder = new WebGL2RenderPassEncoder( gl, render_pass, new WebGL2RenderState( gl ),
                                                new WebGL2VertexAttribs( gl ), pass, null );
    const makePipeline = ( slot, bind_group_layouts = [] ) => new WebGL2RenderPipeline( gl, new WebGL2BindGroupCache( gl ), {
        shader: { vertex_glsl: "void main() {}", fragment_glsl: "void main() {}" },
        vertex_buffers: Array.from( { length: slot + 1 }, ( _, i ) => ( {
            byte_stride: 12,
            attributes: i === slot ? [ { name: "position", location: 0, format: "float32x3", byte_offset: 0 } ] : [],
        } ) ),
        bind_group_layouts,
        render_state: new RenderState(),
        pass,
    } );
    const buffer = new WebGL2Buffer( gl, 96, GpuBuffer.Usage.VERTEX );
    return { stub, gl, encoder, makePipeline, buffer };
}


test( "an indexed draw requires an index buffer in the current pass", () => {
    const { gl, encoder, makePipeline, buffer } = fixture();
    const index = new WebGL2Buffer( gl, 12, GpuBuffer.Usage.INDEX );
    encoder.setPipeline( makePipeline( 0 ) );
    encoder.setVertexBuffer( 0, buffer );
    gl.bindBuffer( gl.ELEMENT_ARRAY_BUFFER, index.handle );

    expect( () => encoder.drawIndexed( 3 ) ).toThrow( "setIndexBuffer must come before drawIndexed" );
    encoder.end();
} );


test( "an indexed draw retains its index buffer when the pipeline changes", () => {
    const { stub, gl, encoder, makePipeline, buffer } = fixture();
    const index = new WebGL2Buffer( gl, 24, GpuBuffer.Usage.INDEX );
    const next = makePipeline( 1 );
    encoder.setPipeline( makePipeline( 0 ) );
    encoder.setIndexBuffer( index, RenderPassEncoder.IndexFormat.UINT32 );
    encoder.setPipeline( next );
    encoder.setVertexBuffer( 1, buffer );
    encoder.drawIndexed( 3, 1, 2 );
    encoder.end();

    expect( stub.of( "drawElements" ).map( ( { args } ) => args.slice( 1 ) ) ).toEqual( [
        [ 3, gl.UNSIGNED_INT, 8 ],
    ] );
} );


test( "switching back to a pipeline restores a pointer overwritten by another slot", () => {
    const { stub, encoder, makePipeline, buffer } = fixture();
    const a = makePipeline( 0 );
    const b = makePipeline( 1 );
    for ( const [ pipeline, slot, offset ] of [ [ a, 0, 0 ], [ b, 1, 36 ], [ a, 0, 0 ] ] ) {
        encoder.setPipeline( pipeline );
        encoder.setVertexBuffer( slot, buffer, offset );
        encoder.draw( 3 );
    }
    encoder.end();
    expect( stub.of( "vertexAttribPointer" ).map( ({ args }) => args[5] ) ).toEqual( [ 0, 36, 0 ] );
} );


test( "setting the same pipeline retains the enabled vertex attributes for the next draw", () => {
    const { stub, gl, encoder, makePipeline, buffer } = fixture();
    const attributes_at_draw = [];
    const enabled = new Set();
    gl.enableVertexAttribArray = location => enabled.add( location );
    gl.disableVertexAttribArray = location => enabled.delete( location );
    gl.drawArrays = () => attributes_at_draw.push( [ ...enabled ] );
    const pipeline = makePipeline( 0 );
    encoder.setPipeline( pipeline );
    encoder.setVertexBuffer( 0, buffer );
    encoder.draw( 3 );
    encoder.setPipeline( pipeline );
    encoder.draw( 3 );
    encoder.end();
    expect( attributes_at_draw ).toEqual( [ [ 0 ], [ 0 ] ] );
    expect( stub.of( "vertexAttribPointer" ) ).toHaveLength( 1 );
} );


test( "the pointer cache distinguishes offsets into the same vertex buffer", () => {
    const { stub, encoder, makePipeline, buffer } = fixture();
    encoder.setPipeline( makePipeline( 0 ) );
    for ( const offset of [ 0, 36, 36 ] ) {
        encoder.setVertexBuffer( 0, buffer, offset );
        encoder.draw( 3 );
    }
    encoder.end();
    expect( stub.of( "vertexAttribPointer" ).map( ({ args }) => args[5] ) ).toEqual( [ 0, 36 ] );
} );


test( "a draw after switching pipelines throws when an attributed slot has never been set", () => {
    const { encoder, makePipeline, buffer } = fixture();
    encoder.setPipeline( makePipeline( 0 ) );
    encoder.setVertexBuffer( 0, buffer );
    encoder.draw( 3 );
    encoder.setPipeline( makePipeline( 1 ) );
    expect( () => encoder.draw( 3 ) ).toThrow( "draw needs every vertex buffer of the pipeline set before drawing" );
} );



test( "a retained vertex buffer is applied once under the new pipeline layout", () => {
    const { stub, encoder, makePipeline, buffer } = fixture();
    const a = makePipeline( 0 );
    const b = makePipeline( 1 );
    encoder.setPipeline( a );
    encoder.setVertexBuffer( 0, buffer, 12 );
    encoder.draw( 3 );
    encoder.setPipeline( b );
    encoder.setVertexBuffer( 1, buffer, 36 );
    encoder.draw( 3 );
    encoder.setPipeline( a );
    encoder.draw( 3 );
    encoder.draw( 3 );
    encoder.end();

    expect( stub.of( "vertexAttribPointer" ).map( ({ args }) => args[5] ) ).toEqual( [ 12, 36, 12 ] );
} );



test( "a compatible retained group is rebound once with its recorded offsets and new texture base", () => {
    const { encoder, makePipeline, buffer } = fixture();
    const entry = name => ( { name, binding: 0, kind: BindGroupLayout.Kind.TEXTURE } );
    const empty = new BindGroupLayout( 0, [] );
    const prefix = new BindGroupLayout( 0, [ entry( "prefix" ) ] );
    const shared = new BindGroupLayout( 1, [ entry( "shared" ) ] );
    const equivalent = new BindGroupLayout( 1, [ entry( "shared" ) ] );
    const a = makePipeline( 0, [ empty, shared ] );
    const b = makePipeline( 0, [ prefix, equivalent ] );
    const calls = [];
    const offsets = [ 256 ];
    const group = {
        layout: shared,
        bind: ( program, dynamic, base, start = 0, count = dynamic.length - start ) =>
            calls.push( [ program, dynamic.slice( start, start + count ), base ] ),
    };

    encoder.setPipeline( a );
    encoder.setVertexBuffer( 0, buffer );
    encoder.setBindGroup( 1, group, offsets );
    encoder.draw( 3 );
    offsets[0] = 512;
    encoder.setPipeline( b );
    encoder.setBindGroup( 0, { layout: prefix, bind() {} } );
    encoder.draw( 3 );
    encoder.draw( 3 );
    encoder.setPipeline( a );
    encoder.draw( 3 );
    encoder.end();

    expect( calls ).toEqual( [ [ a.handle, [ 256 ], 0 ], [ b.handle, [ 256 ], 1 ], [ a.handle, [ 256 ], 0 ] ] );
} );


test( "mutating a dynamic offset array between setBindGroup calls preserves each recorded offset slice", () => {
    const { encoder, makePipeline, buffer } = fixture();
    const layout = new BindGroupLayout( 0, [ { name: "block", binding: 0, kind: BindGroupLayout.Kind.UNIFORM_BUFFER } ] );
    const pipeline = makePipeline( 0, [ layout ] );
    const calls = [];
    const group = {
        layout,
        bind: ( _program, dynamic, _base, start = 0, count = dynamic.length - start ) =>
            calls.push( dynamic.slice( start, start + count ) ),
    };
    const offsets = [ 256 ];

    encoder.setPipeline( pipeline );
    encoder.setVertexBuffer( 0, buffer );
    encoder.setBindGroup( 0, group, offsets );
    encoder.draw( 3 );
    offsets[0] = 512;
    encoder.setBindGroup( 0, group, offsets );
    encoder.draw( 3 );
    offsets[0] = 768;
    encoder.end();

    expect( calls ).toEqual( [ [ 256 ], [ 512 ] ] );
} );


test( "an incompatible retained group has to be replaced before drawing", () => {
    const { encoder, makePipeline, buffer } = fixture();
    const a = new BindGroupLayout( 0, [ { name: "a", binding: 0, kind: BindGroupLayout.Kind.TEXTURE } ] );
    const b = new BindGroupLayout( 0, [ { name: "b", binding: 0, kind: BindGroupLayout.Kind.TEXTURE } ] );
    encoder.setPipeline( makePipeline( 0, [ a ] ) );
    encoder.setVertexBuffer( 0, buffer );
    encoder.setBindGroup( 0, { layout: a, bind() {} } );
    encoder.draw( 3 );
    encoder.setPipeline( makePipeline( 0, [ b ] ) );

    expect( () => encoder.draw( 3 ) ).toThrow( "setBindGroup must replace the incompatible bind group at index 0" );
    encoder.setBindGroup( 0, { layout: b, bind() {} } );
    expect( () => encoder.draw( 3 ) ).not.toThrow();
    encoder.end();
} );


test( "setBindGroup rejects a group whose layout differs from the pipeline's at the same index", () => {
    const { encoder, makePipeline } = fixture();
    const a = new BindGroupLayout( 0, [ { name: "a", binding: 0, kind: BindGroupLayout.Kind.TEXTURE } ] );
    const b = new BindGroupLayout( 0, [ { name: "b", binding: 0, kind: BindGroupLayout.Kind.TEXTURE } ] );
    const equivalent = new BindGroupLayout( 0, [ { name: "a", binding: 0, kind: BindGroupLayout.Kind.TEXTURE } ] );
    const calls = [];
    encoder.setPipeline( makePipeline( 0, [ a ] ) );

    expect( () => encoder.setBindGroup( 0, { layout: b, bind() {} } ) )
        .toThrow( "the bind group at index 0 does not match the pipeline's layout" );
    encoder.setBindGroup( 0, { layout: equivalent, bind: () => calls.push( "equivalent" ) } );
    encoder.end();
    expect( calls ).toEqual( [ "equivalent" ] );
} );
