import { RenderPass, RenderState, TextureFormat } from "../dist/es/gpu/index";
import { WebGL2Device } from "../dist/es/gpu/webgl2/index";
import { createGLStub } from "./mocks/webgl2-stub.cjs";


const { RGBA8, R32UI } = TextureFormat.Format;
const { CLEAR, LOAD } = RenderPass.LoadOp;


function fixture()
{
    const stub = createGLStub();
    const gl = stub.gl;
    const device = WebGL2Device.create( { width: 8, height: 4, getContext: () => gl } );
    const texture = ( format = RGBA8, sample_count = 1 ) => device.createTexture( {
        width: 8, height: 4, format, sample_count, usage: { render_target: true, sampled: false },
    } );
    return { stub, gl, device, texture };
}


test( "external state invalidation reapplies the viewport and depth write mask outside a pass", () => {
    const { stub, gl, device } = fixture();
    const state = new RenderState();
    device.applyStateOutsidePass( state, {} );
    gl.viewport( 1, 1, 2, 2 );
    gl.depthMask( false );
    device.invalidateStateTracking();
    stub.clear();

    device.applyStateOutsidePass( state, {} );

    expect( stub.of( "viewport" ).map( call => call.args ) ).toEqual( [ [ 0, 0, 8, 4 ] ] );
    expect( stub.of( "depthMask" ).map( call => call.args ) ).toEqual( [ [ true ] ] );

    stub.clear();
    device.invalidateStateTracking( true );
    device.applyStateOutsidePass( state, {} );
    expect( stub.of( "viewport" ) ).toHaveLength( 0 );
} );


test( "the next blended draw restores addition after external code changes the blend equation", () => {
    const { stub, gl, device } = fixture();
    const { ONE } = RenderState.BlendFactor;
    const state = new RenderState( { blend: { src_color: ONE, dst_color: ONE, src_alpha: ONE, dst_alpha: ONE } } );
    device.applyStateOutsidePass( state, {} );
    gl.blendEquation( gl.FUNC_SUBTRACT );
    device.invalidateStateTracking();
    stub.clear();

    device.render_state.apply( state );

    expect( stub.of( "blendEquation" ).map( call => call.args ) ).toEqual( [ [ gl.FUNC_ADD ] ] );

    stub.clear();
    const pass = new RenderPass( { color: [ { format: RGBA8 } ] } );
    device.beginRenderPass( pass ).end();
    device.render_state.apply( state );
    expect( stub.of( "blendEquation" ) ).toHaveLength( 0 );
} );


test( "a render pass clears only the requested attachments using their numeric types", () => {
    const { stub, gl, device, texture } = fixture();
    const pass = new RenderPass( { color: [
        { format: RGBA8, load_op: LOAD },
        { format: R32UI, load_op: CLEAR, clear_value: [ 42, 0, 0, 0 ] },
        { format: RGBA8, load_op: CLEAR, clear_value: [ 0, 0.5, 1, 1 ] },
    ] } );
    const targets = { color: [ texture(), texture( R32UI ), texture() ] };

    device.beginRenderPass( pass, targets ).end();

    expect( stub.of( "clearBufferuiv" ).map( call => call.args ) ).toEqual( [ [ gl.COLOR, 1, [ 42, 0, 0, 0 ] ] ] );
    expect( stub.of( "clearBufferfv" ).map( call => call.args ) ).toEqual( [ [ gl.COLOR, 2, [ 0, 0.5, 1, 1 ] ] ] );
    expect( stub.of( "drawBuffers" ).map( call => call.args[0] ) ).toEqual( [
        [ gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT0 + 1, gl.COLOR_ATTACHMENT0 + 2 ], [ gl.COLOR_ATTACHMENT0 ],
    ] );
    expect( stub.of( "clear" ) ).toHaveLength( 0 );
} );


test( "clearing the first attachment of a multi-target pass preserves the other color attachment", () => {
    const { stub, gl, device, texture } = fixture();
    const pass = new RenderPass( { color: [
        { format: RGBA8, load_op: CLEAR, clear_value: [ 0, 1, 0, 1 ] },
        { format: RGBA8, load_op: LOAD },
    ] } );
    const targets = { color: [ texture(), texture() ] };

    device.beginRenderPass( pass, targets ).end();

    expect( stub.of( "clearBufferfv" ).map( call => call.args ) ).toEqual( [ [ gl.COLOR, 0, [ 0, 1, 0, 1 ] ] ] );
    expect( stub.of( "clear" ) ).toHaveLength( 0 );

    stub.clear();
    device.clearTargets( pass, targets, [ 1, 0, 0, 1 ] );
    expect( stub.of( "clearBufferfv" ).map( call => call.args ) ).toEqual( [
        [ gl.COLOR, 0, [ 1, 0, 0, 1 ] ], [ gl.COLOR, 1, [ 1, 0, 0, 1 ] ],
    ] );
} );


test( "an explicit color clears the canvas with a depth-only pass descriptor", () => {
    const { stub, gl, device } = fixture();
    const pass = new RenderPass( { depth_stencil: { format: TextureFormat.Format.DEPTH24_STENCIL8 } } );

    device.clearTargets( pass, {}, [ 0, 1, 0, 1 ] );

    expect( stub.of( "clearColor" ).map( call => call.args ) ).toEqual( [ [ 0, 1, 0, 1 ] ] );
    expect( stub.of( "clear" ).map( call => call.args ) ).toEqual( [ [ gl.COLOR_BUFFER_BIT ] ] );
} );


test( "an invalid resolve target is reported before any framebuffer is allocated", () => {
    const { stub, device, texture } = fixture();
    const pass = new RenderPass( { color: [ { format: RGBA8 }, { format: RGBA8 } ], sample_count: 4 } );
    const targets = { color: [ texture( RGBA8, 4 ) ], resolve: [ texture(), texture() ] };
    stub.clear();

    expect( () => device.beginRenderPass( pass, targets ) ).toThrow( "resolve target 1 has no color attachment" );
    expect( stub.of( "createFramebuffer" ) ).toHaveLength( 0 );
} );


test( "releasing a multisample target also releases its private resolve framebuffer", () => {
    const { stub, device, texture } = fixture();
    const pass = new RenderPass( { color: [ { format: RGBA8 } ], sample_count: 4 } );
    const targets = { color: [ texture( RGBA8, 4 ) ], resolve: [ texture() ] };

    device.beginRenderPass( pass, targets ).end();
    device.beginRenderPass( pass, targets ).end();
    const created = stub.of( "createFramebuffer" ).map( call => call.result );
    expect( created ).toHaveLength( 2 );

    device.releaseTargets( targets );

    const deleted = stub.of( "deleteFramebuffer" ).map( call => call.args[0] );
    expect( deleted ).toHaveLength( 2 );
    expect( deleted[0] ).toBe( created[1] );
    expect( deleted[1] ).toBe( created[0] );
} );


test( "releasing a multisample target preserves an independently prepared resolve framebuffer", () => {
    const { stub, device, texture } = fixture();
    const pass = new RenderPass( { color: [ { format: RGBA8 } ], sample_count: 4 } );
    const destination = texture();
    const dest_targets = { color: [ destination ] };
    const targets = { color: [ texture( RGBA8, 4 ) ], resolve: [ destination ] };
    const existing = device.framebufferFor( dest_targets );

    device.beginRenderPass( pass, targets ).end();
    device.releaseTargets( targets );

    expect( device.framebufferFor( dest_targets ) ).toBe( existing );
    expect( stub.of( "createFramebuffer" ) ).toHaveLength( 2 );
    expect( stub.of( "deleteFramebuffer" ) ).toHaveLength( 1 );
    expect( stub.of( "deleteFramebuffer" )[0].args[0] ).not.toBe( existing );
} );


test( "device disposal deletes only its own framebuffers and forgets every registration", () => {
    const { stub, gl, device, texture } = fixture();
    const owned_targets = { color: [ texture() ] };
    const external_targets = { color: [ texture() ] };
    const external = gl.createFramebuffer();
    device.framebuffers.register( external_targets, external );
    const owned = device.framebufferFor( owned_targets );

    device.dispose();

    expect( stub.of( "deleteFramebuffer" ) ).toHaveLength( 1 );
    expect( stub.of( "deleteFramebuffer" )[0].args[0] ).toBe( owned );
    expect( device.framebuffers.forTargets( owned_targets ) ).toBeUndefined();
    expect( device.framebuffers.forTargets( external_targets ) ).toBeUndefined();
} );


test( "a failed draw restores the enclosing framebuffer and scissor state without resolving the pass", () => {
    const { stub, gl, device, texture } = fixture();
    const pass = new RenderPass( { color: [ { format: RGBA8, store_op: RenderPass.StoreOp.DISCARD } ], sample_count: 4 } );
    const targets = { color: [ texture( RGBA8, 4 ) ], resolve: [ texture() ] };
    const pipeline = device.createPipeline( {
        shader: { vertex_glsl: "void main() {}", fragment_glsl: "void main() {}" },
        bind_group_layouts: [],
        vertex_buffers: [],
        render_state: new RenderState(),
        pass,
    } );
    const enclosing = gl.createFramebuffer();
    device.framebuffers.push( enclosing );
    const encoder = device.beginRenderPass( pass, targets );
    encoder.setPipeline( pipeline );
    encoder.setScissorRect( 0, 0, 2, 2 );
    encoder.draw( 3 );
    gl.drawArrays = () => { throw new Error( "draw failed" ); };
    stub.clear();

    expect( () => encoder.end() ).toThrow( "draw failed" );

    expect( device.framebuffers.depth ).toBe( 1 );
    expect( gl.getParameter( gl.READ_FRAMEBUFFER_BINDING ) ).toBe( enclosing );
    expect( gl.getParameter( gl.DRAW_FRAMEBUFFER_BINDING ) ).toBe( enclosing );
    expect( stub.of( "disable" ).some( call => call.args[0] === gl.SCISSOR_TEST ) ).toBe( true );
    expect( stub.of( "blitFramebuffer" ) ).toHaveLength( 0 );
    expect( stub.of( "invalidateFramebuffer" ) ).toHaveLength( 0 );
    device.framebuffers.pop();
    device.beginRenderPass( pass, targets ).end();
    expect( device.framebuffers.depth ).toBe( 0 );
    expect( stub.of( "blitFramebuffer" ) ).toHaveLength( 1 );
} );


test( "releasing external targets unregisters the framebuffer without deleting it", () => {
    const { stub, gl, device, texture } = fixture();
    const targets = { color: [ texture() ] };
    device.framebuffers.register( targets, gl.createFramebuffer() );

    device.releaseTargets( targets );

    expect( device.framebuffers.forTargets( targets ) ).toBeUndefined();
    expect( stub.of( "deleteFramebuffer" ) ).toHaveLength( 0 );
} );


test.each( [
    [ "an unsigned integer attachment", R32UI, 1, "does not support integer color attachments" ],
    [ "an unresolved multisample attachment", RGBA8, 4, "requires a resolved color attachment" ],
] )( "reading %s throws before using the framebuffer", ( name, format, sample_count, message ) => {
    const { stub, device, texture } = fixture();
    const pass = new RenderPass( { color: [ { format } ], sample_count } );
    const targets = { color: [ texture( format, sample_count ) ] };
    stub.clear();

    expect( () => device.readTargetSync( pass, targets, 8, 4 ) ).toThrow( message );
    expect( stub.of( "bindFramebuffer" ) ).toHaveLength( 0 );
    expect( stub.of( "readPixels" ) ).toHaveLength( 0 );
} );


test( "an external scissor is reset once before the next managed clear", () => {
    const { stub, gl, device } = fixture();
    const pass = new RenderPass( { color: [ { format: RGBA8, load_op: CLEAR } ] } );
    gl.enable( gl.SCISSOR_TEST );
    device.invalidateStateTracking();
    device.invalidateStateTracking();
    stub.clear();

    device.clearTargets( pass, {}, [ 1, 0, 0, 1 ] );
    device.beginRenderPass( pass ).end();

    const disables = stub.of( "disable" ).filter( call => call.args[0] === gl.SCISSOR_TEST );
    expect( disables ).toHaveLength( 1 );
    expect( stub.names().indexOf( "disable" ) ).toBeLessThan( stub.names().indexOf( "clear" ) );
} );


test( "RenderPass copies and freezes clear_value and caches color_formats", () => {
    const clear_value = [ 0.25, 0.5, 0.75, 1 ];
    const pass = new RenderPass( {
        color: [ { format: RGBA8, load_op: CLEAR, clear_value }, { format: R32UI } ],
    } );
    clear_value[0] = 0.99;

    expect( pass.color[0].clear_value ).toEqual( [ 0.25, 0.5, 0.75, 1 ] );
    expect( Object.isFrozen( pass.color ) ).toBe( true );
    expect( Object.isFrozen( pass.color[0] ) ).toBe( true );
    expect( Object.isFrozen( pass.color[0].clear_value ) ).toBe( true );
    expect( pass.color_formats ).toBe( pass.color_formats );
    expect( pass.color_formats ).toEqual( [ RGBA8, R32UI ] );
    expect( Object.isFrozen( pass.color_formats ) ).toBe( true );
} );
