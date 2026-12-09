// 描画中に同期的な `getParameter` を呼ばず、呼び出し元のバインドを復元する場合だけ取得する。
import { WebGL2Framebuffers } from "../dist/es/gpu/webgl2/index";
import { createGLStub } from "./mocks/webgl2-stub.cjs";


/** READ / DRAW のバインドを読んだ回数を数える GL */
function countingGL()
{
    const stub = createGLStub();
    const counter = { reads: 0 };
    const gl = new Proxy( stub.gl, {
        get( target, key ) {
            if ( key === "getParameter" ) {
                return pname => {
                    if ( pname === target.READ_FRAMEBUFFER_BINDING || pname === target.DRAW_FRAMEBUFFER_BINDING ) ++counter.reads;
                    return target.getParameter( pname );
                };
            }
            const value = target[key];
            return typeof value === "function" ? value.bind( target ) : value;
        },
    } );
    return { gl, counter };
}


test( "push and pop from an empty stack do not read the bindings and return to the canvas", () => {
    const { gl, counter } = countingGL();
    const framebuffers = new WebGL2Framebuffers( gl );
    const outer = gl.createFramebuffer();
    const inner = gl.createFramebuffer();
    gl.bindFramebuffer( gl.FRAMEBUFFER, outer );

    framebuffers.push( inner );
    framebuffers.pop();

    expect( counter.reads ).toBe( 0 );
    expect( gl.getParameter( gl.READ_FRAMEBUFFER_BINDING ) ).toBe( null );
    expect( gl.getParameter( gl.DRAW_FRAMEBUFFER_BINDING ) ).toBe( null );
    expect( framebuffers.current ).toBe( null );
} );


test( "the pop after pushPreservingCaller restores READ and DRAW bound separately by the caller", () => {
    const { gl, counter } = countingGL();
    const framebuffers = new WebGL2Framebuffers( gl );
    const read = gl.createFramebuffer();
    const draw = gl.createFramebuffer();
    const inner = gl.createFramebuffer();
    gl.bindFramebuffer( gl.READ_FRAMEBUFFER, read );
    gl.bindFramebuffer( gl.DRAW_FRAMEBUFFER, draw );

    framebuffers.pushPreservingCaller( inner );
    expect( framebuffers.current ).toBe( inner );
    framebuffers.pop();

    expect( counter.reads ).toBe( 2 );
    expect( gl.getParameter( gl.READ_FRAMEBUFFER_BINDING ) ).toBe( read );
    expect( gl.getParameter( gl.DRAW_FRAMEBUFFER_BINDING ) ).toBe( draw );
} );


test( "a push inside a blit returns the body to the blit's READ and DRAW, and the blit returns to the top of the stack", () => {
    const { gl } = countingGL();
    const framebuffers = new WebGL2Framebuffers( gl );
    const outer = gl.createFramebuffer();
    const source = gl.createFramebuffer();
    const target = gl.createFramebuffer();
    const created = gl.createFramebuffer();

    framebuffers.push( outer );
    const inside = {};
    framebuffers.blit( source, target, () => {
        framebuffers.push( created );
        framebuffers.pop();
        inside.read = gl.getParameter( gl.READ_FRAMEBUFFER_BINDING );
        inside.draw = gl.getParameter( gl.DRAW_FRAMEBUFFER_BINDING );
        inside.current = framebuffers.current;
    } );

    // 模擬のフレームバッファは中身が空で toEqual では区別できないので、同一性で比べる
    expect( inside.read ).toBe( source );
    expect( inside.draw ).toBe( target );
    expect( inside.current ).toBe( target );
    expect( gl.getParameter( gl.READ_FRAMEBUFFER_BINDING ) ).toBe( outer );
    expect( gl.getParameter( gl.DRAW_FRAMEBUFFER_BINDING ) ).toBe( outer );
    framebuffers.pop();
    expect( framebuffers.depth ).toBe( 0 );
} );


test( "pop without a push throws", () => {
    const { gl } = countingGL();
    expect( () => new WebGL2Framebuffers( gl ).pop() ).toThrow( "framebuffer pop without push" );
} );


test( "forTargets matches the registered framebuffer only when the color count and the depth are the same", () => {
    const { gl } = countingGL();
    const framebuffers = new WebGL2Framebuffers( gl );
    const [ a, b, depth ] = [ {}, {}, {} ];
    const one = gl.createFramebuffer();
    const two = gl.createFramebuffer();
    framebuffers.register( { color: [ a ], depth_stencil: depth }, one );
    framebuffers.register( { color: [ a, b ], depth_stencil: depth }, two );

    expect( framebuffers.forTargets( { color: [ a, b ], depth_stencil: depth } ) ).toBe( two );
    expect( framebuffers.forTargets( { color: [ a ], depth_stencil: depth } ) ).toBe( one );
    expect( framebuffers.forTargets( { color: [ b ], depth_stencil: depth } ) ).toBeUndefined();
} );


test( "unregister of a framebuffer that was never registered keeps the registered ones", () => {
    const { gl } = countingGL();
    const framebuffers = new WebGL2Framebuffers( gl );
    const color = [ {} ];
    const registered = gl.createFramebuffer();
    framebuffers.register( { color }, registered );

    framebuffers.unregister( gl.createFramebuffer() );
    expect( framebuffers.forTargets( { color } ) ).toBe( registered );
} );
