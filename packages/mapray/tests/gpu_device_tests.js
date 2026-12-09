import { BindGroupLayout, Device, GpuBuffer, RenderPass, RenderPassEncoder, RenderPipeline, RenderState, SamplerState, TextureFormat } from "../dist/es/gpu/index";
import { WebGL2Device } from "../dist/es/gpu/webgl2/index";
import WebGL2TextureBinder from "../dist/es/gpu/webgl2/WebGL2TextureBinder";
import { WebGPUDevice, WebGPUTexture, WebGPUTextureView } from "../dist/es/gpu/webgpu/index";
import { createGLStub } from "./mocks/webgl2-stub.cjs";
import { createCanvasDeviceStub, createWebGPUDeviceStub, withWebGPUGlobals } from "./mocks/glenv-stub.js";
import { flushMicrotasks, createDeferred } from "./helpers/async";

const F = TextureFormat.Format;


function createDevice( canvas = { width: 600, height: 400 } )
{
    const stub = createGLStub();
    // 実物のキャンバスと同じく寸法を持たせる。ビューポートの既定に使う
    const device = WebGL2Device.create( { ...canvas, getContext: () => stub.gl } );
    return { stub, device };
}


// マルチサンプルのアタッチメントはレンダーバッファ、解決先はサンプルできるテクスチャ。
// どちらに振り分けるかは WebGL2Device.createTexture が決める
function createAttachments( device, { width = 8, height = 4, resolve_width = width,
                                      resolve_height = height } = {} )
{
    const color = device.createTexture( {
        format: F.RGBA16F, width, height, sample_count: 4,
        usage: { sampled: false, render_target: true },
    } );
    const resolve = device.createTexture( {
        format: F.RGBA16F, width: resolve_width, height: resolve_height,
        usage: { render_target: true },
    } );
    return { color, resolve };
}


const MSAA_PASS = () => new RenderPass( {
    color: [ { format: F.RGBA16F } ], sample_count: 4 } );


test( "a resolve target is blitted at the end of the pass", () => {
    const { stub, device } = createDevice();
    const { color, resolve } = createAttachments( device );

    stub.clear();
    const encoder = device.beginRenderPass(
        MSAA_PASS(), { color: [ color ], resolve: [ resolve ] } );
    expect( stub.of( "blitFramebuffer" ) ).toHaveLength( 0 );

    encoder.end();
    const blit = stub.of( "blitFramebuffer" );
    expect( blit ).toHaveLength( 1 );
    expect( blit[0].args.slice( 0, 8 ) ).toEqual( [ 0, 0, 8, 4, 0, 0, 8, 4 ] );
    expect( blit[0].args[9] ).toBe( stub.gl.NEAREST );
} );


test( "no resolve target means no blit", () => {
    const { stub, device } = createDevice();
    const { color } = createAttachments( device );

    stub.clear();
    device.beginRenderPass( MSAA_PASS(), { color: [ color ] } ).end();
    expect( stub.of( "blitFramebuffer" ) ).toHaveLength( 0 );
} );


test( "a resolve target of a different size from the attachment throws", () => {
    // blitFramebuffer はマルチサンプルの読み出しで矩形が一致していなければならない。
    // 食い違うと GL は INVALID_OPERATION を出すだけで、絵はエラーを出さずに空になる
    const { device } = createDevice();
    const { color, resolve } = createAttachments( device, { resolve_width: 16 } );

    expect( () => device.beginRenderPass( MSAA_PASS(), { color: [ color ], resolve: [ resolve ] } ) )
        .toThrow( /resolve target 0 is 16x4, but the attachment is 8x4/ );
} );


test( "a resolve target without a matching color attachment throws", () => {
    const { device } = createDevice();
    const { resolve } = createAttachments( device );

    expect( () => device.beginRenderPass(
        MSAA_PASS(), { color: [], resolve: [ resolve ] } ) )
        .toThrow( /resolve target 0 has no color attachment/ );
} );


test( "an undefined resolve target is skipped", () => {
    const { stub, device } = createDevice();
    const { color } = createAttachments( device );

    stub.clear();
    device.beginRenderPass( MSAA_PASS(), { color: [ color ], resolve: [ undefined ] } ).end();
    expect( stub.of( "blitFramebuffer" ) ).toHaveLength( 0 );
} );


test( "a resolve target on targets without color attachments throws", () => {
    const { device } = createDevice();
    const { resolve } = createAttachments( device );
    const depth = device.createTexture( {
        format: F.DEPTH24_STENCIL8, width: 8, height: 4, sample_count: 4, usage: { sampled: false, render_target: true },
    } );
    const pass = new RenderPass( { depth_stencil: { format: F.DEPTH24_STENCIL8 }, sample_count: 4 } );

    expect( () => device.beginRenderPass( pass, { depth_stencil: depth, resolve: [ resolve ] } ) )
        .toThrow( "resolve target 0 has no color attachment" );
} );


test( "the viewport is set to the attachment size", () => {
    const { stub, device } = createDevice();
    const { color } = createAttachments( device, { width: 320, height: 240 } );

    stub.clear();
    // パスのコマンドは end() で実行される
    device.beginRenderPass( MSAA_PASS(), { color: [ color ] } ).end();
    expect( stub.of( "viewport" ) ).toHaveLength( 1 );
    expect( stub.of( "viewport" )[0].args ).toEqual( [ 0, 0, 320, 240 ] );
} );


test( "without attachments the viewport is set to the canvas size", () => {
    const { stub, device } = createDevice( { width: 640, height: 480 } );

    stub.clear();
    device.beginRenderPass( new RenderPass( { color: [ { format: F.RGBA8 } ] } ), {} ).end();
    expect( stub.of( "viewport" )[0].args ).toEqual( [ 0, 0, 640, 480 ] );
} );


// 行パディングを含む配列を転送できること。SDF アトラス等は 4 バイト整列のピッチを持つため、
// 密詰め前提で読むと行ずれが発生する。
test( "writeData passes bytes_per_row to UNPACK_ROW_LENGTH", () => {
    const { stub, device } = createDevice();
    const texture = device.createTexture( { format: F.R8, width: 6, height: 2 } );

    texture.writeData( new Uint8Array( 8 * 2 ), { bytes_per_row: 8 } );

    // ピクセル単位で 8、書き終わったら 0 へ戻す
    const row_lengths = stub.calls
        .filter( c => c.name === "pixelStorei" && c.args[0] === stub.gl.UNPACK_ROW_LENGTH )
        .map( c => c.args[1] );
    expect( row_lengths ).toEqual( [ 8, 0 ] );

    // RGBA8 なら 4 で割ったピクセル数になる
    const rgba = device.createTexture( { format: F.RGBA8, width: 3, height: 1 } );
    stub.calls.length = 0;
    rgba.writeData( new Uint8Array( 16 ), { bytes_per_row: 16 } );
    expect( stub.calls.filter( c => c.name === "pixelStorei" && c.args[0] === stub.gl.UNPACK_ROW_LENGTH )
                      .map( c => c.args[1] ) ).toEqual( [ 4, 0 ] );

    // テクセル幅で割れない値は拒否する
    expect( () => rgba.writeData( new Uint8Array( 16 ), { bytes_per_row: 13 } ) ).toThrow( /bytes_per_row/ );
} );


// 描画先の振り分け。`color` の有無だけで決めると、深度だけの描画先がエラーを出さずに
// キャンバスへ流れて、影や BAKE が画面へ描かれる。

const DEPTH_PASS = () => new RenderPass( { depth_stencil: { format: F.DEPTH24_STENCIL8 } } );


function createDepthAttachment( device )
{
    return device.createTexture( {
        format: F.DEPTH24_STENCIL8, width: 8, height: 4,
        usage: { sampled: false, render_target: true },
    } );
}


test( "a depth-only render target also binds a framebuffer", () => {
    const { stub, device } = createDevice();
    const depth = createDepthAttachment( device );
    const targets = { depth_stencil: depth };
    // 先に作らせて、パスの開始が出す bindFramebuffer だけを見る
    const framebuffer = device.framebufferFor( targets );

    stub.clear();
    device.beginRenderPass( DEPTH_PASS(), targets ).end();
    expect( stub.of( "bindFramebuffer" )[0].args )
        .toEqual( [ stub.gl.FRAMEBUFFER, framebuffer ] );
} );


test( "a render target without any attachment throws", () => {
    // 空の色アタッチメントは GL には不完全なフレームバッファになる。キャンバスの意味で
    // 渡されたのかアタッチメントを組み忘れたのか区別できないので止める
    const { device } = createDevice();
    expect( () => device.beginRenderPass( new RenderPass( { color: [ { format: F.RGBA8 } ] } ),
                                          { color: [] } ) )
        .toThrow( /no attachment/ );
} );


// 2D 配列の 1 層・1 ミップを描画先にする。影のカスケードは 1 枚の深度の配列の層へ 1 つずつ描く

function createArrayTexture( device, option = {} )
{
    return device.createTexture( { format: F.DEPTH32F, width: 8, height: 4, layers: 4,
                                   mip_level_count: 2, usage: { render_target: true }, ...option } );
}


test( "WebGL2: a texture view attaches its layer and mip level with framebufferTextureLayer", () => {
    const { stub, device } = createDevice();
    const gl = stub.gl;
    const depth = createArrayTexture( device );
    const color = createArrayTexture( device, { format: F.RGBA8, mip_level_count: 1 } );

    stub.clear();
    device.framebufferFor( { color: [ color.createView( { layer: 3 } ) ],
                             depth_stencil: depth.createView( { layer: 2, level: 1 } ) } );
    expect( stub.of( "framebufferTextureLayer" ).map( c => c.args ) ).toEqual( [
        [ gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, color.handle, 0, 3 ],
        [ gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT,  depth.handle, 1, 2 ],
    ] );
    expect( stub.of( "framebufferTexture2D" ) ).toHaveLength( 0 );
} );


test( "WebGL2: a texture still attaches with framebufferTexture2D", () => {
    const { stub, device } = createDevice();
    const gl = stub.gl;
    const color = device.createTexture( { format: F.RGBA8, width: 8, height: 4, usage: { render_target: true } } );

    stub.clear();
    device.framebufferFor( { color: [ color ] } );
    expect( stub.of( "framebufferTexture2D" ).map( c => c.args ) )
        .toEqual( [ [ gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, color.handle, 0 ] ] );
    expect( stub.of( "framebufferTextureLayer" ) ).toHaveLength( 0 );
} );


test( "WebGL2: each view gets its own framebuffer and the same view reuses it", () => {
    const { device } = createDevice();
    const depth = createArrayTexture( device );
    const layer0 = { depth_stencil: depth.createView( { layer: 0 } ) };
    const layer1 = { depth_stencil: depth.createView( { layer: 1 } ) };

    const framebuffer = device.framebufferFor( layer0 );
    expect( device.framebufferFor( layer1 ) ).not.toBe( framebuffer );
    expect( device.framebufferFor( { depth_stencil: layer0.depth_stencil } ) ).toBe( framebuffer );
} );


test( "WebGL2: the viewport takes the size of the mip level a view points at", () => {
    const { stub, device } = createDevice();
    const view = createArrayTexture( device ).createView( { layer: 1, level: 1 } );

    stub.clear();
    device.beginRenderPass( new RenderPass( { depth_stencil: { format: F.DEPTH32F } } ),
                            { depth_stencil: view } ).end();
    expect( stub.of( "viewport" )[0].args ).toEqual( [ 0, 0, 4, 2 ] );
} );


test( "WebGL2: limits holds MAX_TEXTURE_SIZE read once when the device is created", () => {
    const stub = createGLStub( { max_texture_size: 4096 } );
    const get_parameter = stub.gl.getParameter;
    let reads = 0;
    stub.gl.getParameter = pname => {
        if ( pname === stub.gl.MAX_TEXTURE_SIZE ) ++reads;
        return get_parameter( pname );
    };
    const device = WebGL2Device.create( { width: 8, height: 4, getContext: () => stub.gl } );

    expect( device.limits.max_texture_dimension_2d ).toBe( 4096 );
    expect( device.limits.max_texture_dimension_2d ).toBe( 4096 );
    expect( reads ).toBe( 1 );
    expect( Object.isFrozen( device.limits ) ).toBe( true );
} );


// 描画バッファの寸法はブラウザが上限に収めるので、キャンバスを縮めない
test( "WebGL2: the canvas has no dimension limit and fit_canvas is called before the context is created", () => {
    const stub = createGLStub( { max_texture_size: 4096 } );
    const events = [];
    const canvas = { width: 8, height: 4, getContext: () => { events.push( "getContext" ); return stub.gl; } };
    const device = WebGL2Device.create( canvas, { fit_canvas: max => events.push( [ "fit_canvas", max ] ) } );

    expect( events ).toEqual( [ [ "fit_canvas", Infinity ], "getContext" ] );
    expect( device.limits.max_canvas_dimension ).toBe( Infinity );
} );


test.each( [
    [ 4, 4 ],
    [ 0, 1 ],
] )( "WebGL2: canvas_render_pass takes SAMPLES %i as sample count %i and the context attributes, read once when the device is created", ( samples, expected ) => {
    const stub = createGLStub();
    const get_parameter = stub.gl.getParameter;
    let reads = 0;
    stub.gl.getParameter = pname => {
        if ( pname !== stub.gl.SAMPLES ) return get_parameter( pname );
        ++reads;
        return samples;
    };
    let attribute_reads = 0;
    stub.gl.getContextAttributes = () => { ++attribute_reads; return { depth: true, stencil: true }; };
    const device = WebGL2Device.create( { width: 8, height: 4, getContext: () => stub.gl } );
    expect( { reads, attribute_reads } ).toEqual( { reads: 1, attribute_reads: 1 } );

    const recorded = stub.calls.length;
    const pass = device.canvas_render_pass;
    expect( device.canvas_render_pass ).toBe( pass );
    expect( { reads, attribute_reads, calls: stub.calls.length } ).toEqual( { reads: 1, attribute_reads: 1, calls: recorded } );
    expect( pass.sample_count ).toBe( expected );
    expect( pass.color.map( c => c.format ) ).toEqual( [ F.RGBA8 ] );
    expect( pass.depth_stencil.format ).toBe( F.DEPTH24_STENCIL8 );
} );


test( "WebGL2: a canvas created without a depth buffer gives a canvas_render_pass without depth", () => {
    const stub = createGLStub();
    stub.gl.getContextAttributes = () => ( { depth: false, stencil: false } );
    const device = WebGL2Device.create( { width: 8, height: 4, getContext: () => stub.gl } );
    expect( device.canvas_render_pass.depth_stencil ).toBeNull();
} );


test( "WebGL2: create throws when the canvas gives no WebGL2 context", () => {
    expect( () => WebGL2Device.create( { width: 8, height: 4, getContext: () => null } ) )
        .toThrow( "It doesn't appear your computer can support WebGL2." );
} );


test.each( [
    [ "msaa", 4 ],
    [ "fxaa", 1 ],
    [ "none", 1 ],
] )( "WebGPU: canvas_render_pass with antialias %s has sample count %i", ( antialias, expected ) => {
    const device = createWebGPUDeviceStub( {}, undefined, antialias );

    const pass = device.canvas_render_pass;
    expect( device.canvas_render_pass ).toBe( pass );
    expect( pass.sample_count ).toBe( expected );
    // 偽のデバイスのキャンバスは bgra8unorm
    expect( pass.color.map( c => c.format ) ).toEqual( [ F.BGRA8 ] );
    expect( pass.depth_stencil.format ).toBe( F.DEPTH24_STENCIL8 );
} );


// 同期読み出しの行の並び。`readPixels` は下端を 1 行目に返すが、WebGPU 側
// (キャンバス経由の `getImageData`) は上端を 1 行目に返す。抽象は上から下。

function readbackDevice( rows )
{
    const { stub, device } = createDevice();
    // GL は下端から返す。行ごとに違う値を入れて並べ替えだけを見る
    stub.gl.readPixels = ( x, y, width, height, format, type, out ) => {
        for ( let y2 = 0; y2 < height; ++y2 ) {
            out.fill( rows[y2], y2 * width * 4, ( y2 + 1 ) * width * 4 );
        }
    };
    return { stub, device };
}


test( "readTargetSync reorders the rows from top to bottom", () => {
    const { device } = readbackDevice( [ 1, 2 ] );   // 下端が 1、上端が 2
    const color = device.createTexture( { format: F.RGBA8, width: 2, height: 2 } );

    const pixels = device.readTargetSync(
        new RenderPass( { color: [ { format: F.RGBA8 } ] } ), { color: [ color ] }, 2, 2 );

    expect( Array.from( pixels ) ).toEqual( [ 2, 2, 2, 2, 2, 2, 2, 2,
                                              1, 1, 1, 1, 1, 1, 1, 1 ] );
} );


test( "readTargetSync keeps the middle row of an odd row count in place", () => {
    // `PickTool` は 11x11 の中央 1 ピクセルを読む。並べ替えでその位置が動くと
    // ピックの値が変わる
    const { device } = readbackDevice( [ 10, 11, 12 ] );
    const color = device.createTexture( { format: F.RGBA8, width: 1, height: 3 } );

    const pixels = device.readTargetSync(
        new RenderPass( { color: [ { format: F.RGBA8 } ] } ), { color: [ color ] }, 1, 3 );

    expect( Array.from( pixels ) ).toEqual( [ 12, 12, 12, 12, 11, 11, 11, 11, 10, 10, 10, 10 ] );
} );


test( "invalidateStateTracking makes every tracker resend its next state", () => {
    // アプリのマテリアル・コールバックが生の gl で状態を変えた後、どのトラッカーも記録を信じて省いてはいけない
    const { stub, device } = createDevice();
    const gl = stub.gl;
    const program = {};
    const texture = {};
    const sampler = device.sampler_cache.get( SamplerState.NEAREST_CLAMP );

    device.render_state.useProgram( program );
    device.texture_binder.bindUnit( 3, gl.TEXTURE_2D, texture );
    device.sampler_cache.bindToUnit( 3, sampler );
    device.vertex_attribs.setDivisor( 2, 1 );

    stub.clear();
    device.invalidateStateTracking();
    expect( stub.names() ).toEqual( [ "bindVertexArray" ] );
    expect( stub.of( "bindVertexArray" )[0].args ).toEqual( [ null ] );

    stub.clear();
    device.render_state.useProgram( program );
    device.texture_binder.bindUnit( 3, gl.TEXTURE_2D, texture );
    device.sampler_cache.bindToUnit( 3, sampler );
    device.vertex_attribs.setDivisor( 2, 1 );
    expect( stub.names() ).toEqual( [ "useProgram", "bindSampler", "activeTexture", "bindTexture", "bindSampler", "vertexAttribDivisor" ] );
} );


// パスの外で GL を直接呼ぶ描画は、前に当てた状態がトラッカーの記録と同じでも、生の gl が変えたかもしれないので全エントリを送り直す
test( "WebGL2: applyStateOutsidePass first resends every state item even when the same state was applied, and sets the viewport of the targets", () => {
    const { stub, device } = createDevice( { width: 640, height: 480 } );
    const gl = stub.gl;
    const state = new RenderState( { blend: null, depth_test: true, depth_write: true,
                                     depth_func: RenderState.CompareFunc.LESS_EQUAL, cull: RenderState.CullMode.BACK } );
    device.render_state.apply( state );

    stub.clear();
    device.applyStateOutsidePass( state, {} );
    const args = name => stub.of( name ).map( call => call.args );
    expect( args( "disable" ) ).toEqual( expect.arrayContaining( [ [ gl.BLEND ], [ gl.STENCIL_TEST ], [ gl.POLYGON_OFFSET_FILL ] ] ) );
    expect( args( "enable" ) ).toEqual( expect.arrayContaining( [ [ gl.DEPTH_TEST ], [ gl.CULL_FACE ] ] ) );
    expect( args( "depthFunc" ) ).toEqual( [ [ gl.LEQUAL ] ] );
    expect( args( "depthMask" ) ).toEqual( [ [ true ] ] );
    expect( args( "cullFace" ) ).toEqual( [ [ gl.BACK ] ] );
    expect( args( "frontFace" ) ).toEqual( [ [ gl.CCW ] ] );
    expect( args( "colorMask" ) ).toEqual( [ [ true, true, true, true ] ] );
    expect( args( "viewport" ) ).toEqual( [ [ 0, 0, 640, 480 ] ] );

    const { color } = createAttachments( device, { width: 320, height: 240 } );
    stub.clear();
    device.applyStateOutsidePass( state, { color: [ color ] } );
    expect( args( "viewport" ) ).toEqual( [ [ 0, 0, 320, 240 ] ] );
} );


describe( "WebGL2: applyStateOutsidePass applies only once while raw GL draws follow each other", () => {
    const STATE = () => new RenderState( { depth_test: true, depth_write: false, cull: RenderState.CullMode.NONE } );

    function setUp() {
        const { stub, device } = createDevice( { width: 64, height: 32 } );
        const draw = { state: STATE(), targets: {} };
        device.applyStateOutsidePass( draw.state, draw.targets );
        // GL を呼んだかで当て直したかを見る
        const applied = () => {
            stub.clear();
            device.applyStateOutsidePass( draw.state, draw.targets );
            return stub.names().length > 0;
        };
        const viewports = () => stub.of( "viewport" ).map( call => call.args );
        return { device, draw, applied, viewports };
    }

    test( "makes no GL call for the same state and the same targets", () => {
        const { applied } = setUp();
        expect( applied() ).toBe( false );
    } );

    test( "makes no GL call for an equal state of another object", () => {
        const { draw, applied } = setUp();
        draw.state = STATE();
        expect( applied() ).toBe( false );
    } );

    test( "keeps the cached state after invalidating built-in state tracking", () => {
        const { device, applied } = setUp();
        device.invalidateStateTracking( true );
        expect( applied() ).toBe( false );
    } );

    test( "applies again after a render pass is opened", () => {
        const { device, applied, viewports } = setUp();
        device.beginRenderPass( new RenderPass( { color: [ { format: F.RGBA8 } ] } ), {} ).end();
        expect( applied() ).toBe( true );
        expect( viewports() ).toEqual( [ [ 0, 0, 64, 32 ] ] );
    } );

    test( "applies again after clearTargets", () => {
        const { device, applied } = setUp();
        device.clearTargets( new RenderPass( { color: [ { format: F.RGBA8 } ] } ), {}, [ 0, 0, 0, 1 ], 1 );
        expect( applied() ).toBe( true );
    } );

    test( "applies again after a state is applied through the tracker", () => {
        const { device, applied } = setUp();
        device.render_state.apply( new RenderState( { depth_test: false } ) );
        expect( applied() ).toBe( true );
    } );

    test( "applies again for another state", () => {
        const { draw, applied } = setUp();
        draw.state = new RenderState( { depth_test: true, depth_write: true, cull: RenderState.CullMode.NONE } );
        expect( applied() ).toBe( true );
    } );

    test( "applies again for other targets, with the viewport of those targets", () => {
        const { device, draw, applied, viewports } = setUp();
        const { color } = createAttachments( device, { width: 16, height: 8 } );
        draw.targets = { color: [ color ] };
        // フレームバッファを作る GL の呼び出しを数えないよう、先に作っておく
        device.framebufferFor( draw.targets );
        expect( applied() ).toBe( true );
        expect( viewports() ).toEqual( [ [ 0, 0, 16, 8 ] ] );
    } );
} );


test( "WebGL2: copyTargets blits the given texel rectangle unchanged between the two framebuffers", () => {
    const { stub, device } = createDevice();
    const gl = stub.gl;
    const usage = { render_target: true };
    const source = { color: [ device.createTexture( { format: F.RGBA8, width: 8, height: 4, usage } ) ] };
    const target = { color: [ device.createTexture( { format: F.RGBA8, width: 8, height: 4, usage } ) ] };
    const source_fbo = device.framebufferFor( source );
    const target_fbo = device.framebufferFor( target );

    stub.clear();
    device.copyTargets( source, target, 2, 1, 3, 1 );
    // 列 2〜4・行 1。blitFramebuffer は終端を含まない
    expect( stub.of( "blitFramebuffer" ).map( c => c.args ) )
        .toEqual( [ [ 2, 1, 5, 2, 2, 1, 5, 2, gl.COLOR_BUFFER_BIT, gl.NEAREST ] ] );
    expect( stub.of( "bindFramebuffer" ).slice( 0, 2 ).map( c => c.args ) )
        .toEqual( [ [ gl.READ_FRAMEBUFFER, source_fbo ], [ gl.DRAW_FRAMEBUFFER, target_fbo ] ] );
} );


function checkedOption( fragment_glsl = "void main() {}" )
{
    return {
        label: "checked",
        shader: { vertex_glsl: "void main() {}", fragment_glsl },
        vertex_buffers: [],
        bind_group_layouts: [],
        render_state: new RenderState( {} ),
        pass: new RenderPass( { color: [ { format: F.RGBA8 } ] } ),
    };
}


test( "WebGL2: checkPipeline settles on the first call and checks an option only once", () => {
    const { stub, device } = createDevice();
    const option = checkedOption();
    expect( device.checkPipeline( option ) ).toEqual( [] );
    const programs = stub.calls.filter( c => c.name === "linkProgram" ).length;
    expect( programs ).toBe( 1 );
    // 同じ内容の別のディスクリプタも確かめ直さない
    expect( device.checkPipeline( checkedOption() ) ).toEqual( [] );
    expect( stub.calls.filter( c => c.name === "linkProgram" ).length ).toBe( programs );
    expect( device.num_pending_pipeline_checks ).toBe( 0 );
} );


test( "WebGL2: checkPipeline returns the compile error and does not compile a failed option again", () => {
    const { stub, device } = createDevice();
    stub.gl.getShaderParameter = () => false;
    stub.gl.getShaderInfoLog = () => "ERROR: 0:1: syntax error";
    const option = checkedOption( "broken" );
    const errors = device.checkPipeline( option );
    expect( errors.length ).toBe( 1 );
    expect( errors[0] ).toContain( "syntax error" );
    const shaders = stub.calls.filter( c => c.name === "compileShader" ).length;
    expect( device.checkPipeline( option ) ).toBe( errors );
    expect( device.checkPipeline( checkedOption( "broken" ) ) ).toBe( errors );
    expect( stub.calls.filter( c => c.name === "compileShader" ).length ).toBe( shaders );
} );


test( "checkPipeline returns null while the backend reports errors later, then the errors", async () => {
    const { device } = createDevice();
    let settle;
    device.pendingCompilationErrors = () => new Promise( resolve => { settle = resolve; } );
    const option = checkedOption();
    expect( device.checkPipeline( option ) ).toBeNull();
    expect( device.num_pending_pipeline_checks ).toBe( 1 );
    settle( [ "fragment 1:1 unexpected token" ] );
    await flushMicrotasks();
    expect( device.checkPipeline( option ) ).toEqual( [ "fragment 1:1 unexpected token" ] );
    expect( device.num_pending_pipeline_checks ).toBe( 0 );
} );


test.each( [
    [ "getCheckedPipeline throws a string",          device => { device.getCheckedPipeline = () => { throw "no pipeline"; }; }, "no pipeline" ],
    [ "pendingCompilationErrors rejects an Error",   device => { device.pendingCompilationErrors = () => Promise.reject( new Error( "lost" ) ); }, "lost" ],
    [ "pendingCompilationErrors rejects a string",   device => { device.pendingCompilationErrors = () => Promise.reject( "lost" ); }, "lost" ],
] )( "checkPipeline returns the message as the error when %s", async ( _what, breakDevice, message ) => {
    const { device } = createDevice();
    breakDevice( device );
    const option = checkedOption();
    device.checkPipeline( option );
    await flushMicrotasks();
    expect( device.checkPipeline( option ) ).toEqual( [ message ] );
} );


// WebGPU の描画パイプラインが GPURenderPipelineDescriptor へ対応付けるもの (WebGPU 仕様の createRenderPipeline)

function wgslOption( overrides = {} )
{
    return {
        label: "wgsl",
        shader: { vertex_wgsl: "@vertex fn main() {}", fragment_wgsl: "@fragment fn main() {}" },
        vertex_buffers: [],
        bind_group_layouts: [],
        render_state: new RenderState( {} ),
        pass: new RenderPass( { color: [ { format: F.RGBA8 } ] } ),
        ...overrides,
    };
}


/** 位置 (float32x3) だけを持つ頂点バッファ */
function positionBuffer( instanced )
{
    return { byte_stride: 12, instanced, attributes: [ { name: "a_position", location: 0, format: "float32x3", byte_offset: 0 } ] };
}


test.each( [
    [ "vertex",   { fragment_wgsl: "@fragment fn main() {}" } ],
    [ "fragment", { vertex_wgsl: "@vertex fn main() {}" } ],
] )( "WebGPU: a pipeline without the %s WGSL source throws", ( _, shader ) => {
    const device = createWebGPUDeviceStub();
    expect( () => device.createPipeline( wgslOption( { shader } ) ) ).toThrow( "no WGSL source was given to the pipeline" );
} );


test.each( [
    // draw mode,                                index format,                           strip index format
    [ RenderPipeline.DrawMode.TRIANGLE_STRIP,    RenderPassEncoder.IndexFormat.UINT16,   "uint16" ],
    [ RenderPipeline.DrawMode.LINE_STRIP,        RenderPassEncoder.IndexFormat.UINT32,   "uint32" ],
    [ RenderPipeline.DrawMode.TRIANGLE_STRIP,    undefined,                              "uint32" ],
    [ RenderPipeline.DrawMode.TRIANGLES,         RenderPassEncoder.IndexFormat.UINT16,   undefined ],
    [ RenderPipeline.DrawMode.POINTS,            RenderPassEncoder.IndexFormat.UINT16,   undefined ],
    [ RenderPipeline.DrawMode.POINT_LIST,        RenderPassEncoder.IndexFormat.UINT16,   undefined ],
] )( "WebGPU: a %s pipeline with the index format %s has the strip index format %s", ( draw_mode, index_format, expected ) => {
    const device = createWebGPUDeviceStub();
    const pipeline = device.createPipeline( wgslOption( { draw_mode, index_format } ) );
    expect( pipeline.handle.primitive.stripIndexFormat ).toBe( expected );
} );


test( "WebGPU: a POINT_LIST pipeline draws with the point-list topology, which WebGPU draws as one-pixel points", () => {
    const device = createWebGPUDeviceStub();
    const pipeline = device.createPipeline( wgslOption( { draw_mode: RenderPipeline.DrawMode.POINT_LIST } ) );
    expect( pipeline.handle.primitive.topology ).toBe( "point-list" );
} );


test( "WebGPU: the entry points of the stages are main unless the shader names them", () => {
    const device = createWebGPUDeviceStub();
    const plain = device.createPipeline( wgslOption() ).handle;
    expect( [ plain.vertex.entryPoint, plain.fragment.entryPoint ] ).toEqual( [ "main", "main" ] );
    const shader = { vertex_wgsl: "@vertex fn vs() {}", fragment_wgsl: "@fragment fn fs() {}", vertex_entry: "vs", fragment_entry: "fs" };
    const named = device.createPipeline( wgslOption( { shader } ) ).handle;
    expect( [ named.vertex.entryPoint, named.fragment.entryPoint ] ).toEqual( [ "vs", "fs" ] );
} );


test( "WebGPU: color targets past color_outputs, and every target without color_write, get the write mask 0", () => {
    const device = createWebGPUDeviceStub();
    const pass = new RenderPass( { color: [ { format: F.RGBA8 }, { format: F.RGBA8 } ] } );
    const masks = option => device.createPipeline( wgslOption( { pass, ...option } ) ).handle.fragment.targets.map( t => t.writeMask );
    expect( masks( { color_outputs: 1 } ) ).toEqual( [ GPUColorWrite.ALL, 0 ] );
    expect( masks( {} ) ).toEqual( [ GPUColorWrite.ALL, GPUColorWrite.ALL ] );
    expect( masks( { render_state: new RenderState( { color_write: false } ) } ) ).toEqual( [ 0, 0 ] );
} );


test( "WebGPU: a pass without depth gives the pipeline no depth stencil state, and a pass with depth gives its format", () => {
    const device = createWebGPUDeviceStub();
    expect( device.createPipeline( wgslOption() ).handle.depthStencil ).toBeUndefined();
    const pass = new RenderPass( { color: [ { format: F.RGBA8 } ], depth_stencil: { format: F.DEPTH24_STENCIL8 } } );
    expect( device.createPipeline( wgslOption( { pass } ) ).handle.depthStencil.format ).toBe( "depth24plus-stencil8" );
} );


test.each( [ 2, 8 ] )( "WebGPU: a pipeline for a pass with %i samples throws, since WebGPU guarantees only 1 and 4", count => {
    const device = createWebGPUDeviceStub();
    const pass = new RenderPass( { color: [ { format: F.RGBA8 } ], sample_count: count } );
    expect( () => device.createPipeline( wgslOption( { pass } ) ) ).toThrow( `WebGPU does not support ${count} samples` );
    const quad = new RenderPass( { color: [ { format: F.RGBA8 } ], sample_count: 4 } );
    expect( device.createPipeline( wgslOption( { pass: quad } ) ).handle.multisample.count ).toBe( 4 );
} );


// 残ったスコープは以後の検証エラーをすべて吸い、uncapturederror に届かなくする。
// WebGPU は点・線で非ゼロの深度バイアスを許さない。WebGL2 の POLYGON_OFFSET_FILL も点 (点スプライトを含む)・線に効かない
test.each( [
    [ "TRIANGLES",  -8 ],
    [ "LINES",       0 ],
    [ "LINE_STRIP",  0 ],
    [ "POINT_LIST",  0 ],
    [ "POINTS",      0 ],
] )( "WebGPU: a %s pipeline gets the depth bias %i from a biased render state", ( name, expected ) => {
    const device = createWebGPUDeviceStub();
    const pass = new RenderPass( { color: [ { format: F.RGBA8 } ], depth_stencil: { format: F.DEPTH24_STENCIL8 } } );
    const render_state = new RenderState( { depth_bias: -8, depth_bias_slope_scale: -2 } );
    const pipeline = device.createPipeline( wgslOption( { pass, render_state, draw_mode: RenderPipeline.DrawMode[name] } ) );
    expect( pipeline.handle.depthStencil.depthBias ).toBe( expected );
} );


test( "WebGPU: a pipeline that throws while it is being built leaves no error scope open", () => {
    const device = createWebGPUDeviceStub();
    const pass = new RenderPass( { color: [ { format: F.RGBA8 } ], sample_count: 2 } );
    expect( () => device.createPipeline( wgslOption( { pass } ) ) ).toThrow( "WebGPU does not support 2 samples" );
    expect( device.device.error_scopes ).toEqual( [] );
} );


test.each( [
    // draw mode,                           instanced, step mode
    [ RenderPipeline.DrawMode.TRIANGLES,    false,     "vertex" ],
    [ RenderPipeline.DrawMode.TRIANGLES,    true,      "instance" ],
    [ RenderPipeline.DrawMode.POINTS,       false,     "instance" ],
    [ RenderPipeline.DrawMode.POINT_LIST,   false,     "vertex" ],
    [ RenderPipeline.DrawMode.POINT_LIST,   true,      "instance" ],
] )( "WebGPU: a vertex buffer of a %s pipeline with instanced %s steps per %s", ( draw_mode, instanced, step_mode ) => {
    const device = createWebGPUDeviceStub();
    const pipeline = device.createPipeline( wgslOption( { draw_mode, vertex_buffers: [ positionBuffer( instanced ) ] } ) );
    expect( pipeline.handle.vertex.buffers ).toEqual( [ {
        arrayStride: 12, stepMode: step_mode, attributes: [ { shaderLocation: 0, offset: 0, format: "float32x3" } ] } ] );
} );


test( "WebGPU: compilationErrors lists the errors of each stage with their line and column, then the first line of a validation error, and leaves out warnings", async () => {
    const device = createWebGPUDeviceStub();
    const listener = recordingListener();
    device.setListener( listener );
    device.device.failNextPipeline( "Invalid RenderPipeline \"wgsl\".\n - While calling createRenderPipeline" );
    const pipeline = device.createPipeline( wgslOption() );
    pipeline.handle.vertex.module.messages.push(
        { type: "error",   lineNum: 3, linePos: 5, message: "unresolved identifier 'x'" },
        { type: "warning", lineNum: 4, linePos: 1, message: "unreachable code" } );
    pipeline.handle.fragment.module.messages.push( { type: "error", lineNum: 1, linePos: 2, message: "expected ';'" } );

    await expect( pipeline.compilationErrors() ).resolves.toEqual( [
        "vertex 3:5 unresolved identifier 'x'", "fragment 1:2 expected ';'", "pipeline: Invalid RenderPipeline \"wgsl\"." ] );
    // 検証のエラーはエラースコープが捕まえるので、受け手へは届かない
    expect( listener.calls ).toEqual( [] );
} );


test( "WebGPU: compilationErrors of a valid pipeline is empty", async () => {
    const device = createWebGPUDeviceStub();
    await expect( device.createPipeline( wgslOption() ).compilationErrors() ).resolves.toEqual( [] );
} );


test( "WebGL2: a raw gl.clear while a render pass is open throws, while the clear that the pass runs in end() and a raw clear after it go through", () => {
    // jsdom に WebGL2RenderingContext は無い。デバイスはその instanceof のときだけ順序のガードを付けるので、
    // スタブの GL をそのプロトタイプを持つように見せる。プロトタイプの関数はスタブの記録へ渡す
    const PASS_ORDERED = [ "drawArrays", "drawElements", "drawArraysInstanced", "drawElementsInstanced", "drawRangeElements",
                           "clear", "clearBufferfv", "clearBufferiv", "clearBufferuiv", "clearBufferfi",
                           "readPixels", "bindFramebuffer", "blitFramebuffer", "drawBuffers" ];
    const stub = createGLStub();
    class FakeWebGL2RenderingContext {}
    for ( const name of PASS_ORDERED ) {
        const recorded = stub.gl[name];
        FakeWebGL2RenderingContext.prototype[name] = ( ...args ) => recorded( ...args );
    }
    Object.setPrototypeOf( stub.gl, FakeWebGL2RenderingContext.prototype );
    global.WebGL2RenderingContext = FakeWebGL2RenderingContext;
    try {
        const device = WebGL2Device.create( { width: 8, height: 4, getContext: () => stub.gl } );
        const gl = stub.gl;
        const encoder = device.beginRenderPass(
            new RenderPass( { color: [ { format: F.RGBA8, load_op: RenderPass.LoadOp.CLEAR } ] } ), {} );
        stub.clear();
        expect( () => gl.clear( gl.COLOR_BUFFER_BIT ) ).toThrow( "gl.clear was called while a WebGL2 render pass is open" );
        expect( stub.of( "clear" ) ).toHaveLength( 0 );

        encoder.end();
        expect( stub.of( "clear" ) ).toHaveLength( 1 );
        gl.clear( gl.COLOR_BUFFER_BIT );
        expect( stub.of( "clear" ) ).toHaveLength( 2 );
    }
    finally {
        delete global.WebGL2RenderingContext;
    }
} );


// 圧縮テクスチャの選び方と feature の検査。どちらも基底の Device が features だけを見て決める

const BC      = "texture-compression-bc";
const BC_SRGB = "texture-compression-bc-srgb";
const ETC2    = "texture-compression-etc2";


class FeatureOnlyDevice extends Device {
    constructor( features ) { super( { width: 1, height: 1 } ); this._set = new Set( features ); this.created = []; }
    get backend() { return Device.Backend.WEBGPU; }
    get features() { return this._set; }
    _createTexture( option ) { this.created.push( option ); return option; }
}


test( "the feature values are the ones the tests spell out", () => {
    expect( [ Device.Feature.TEXTURE_COMPRESSION_BC, Device.Feature.TEXTURE_COMPRESSION_BC_SRGB,
              Device.Feature.TEXTURE_COMPRESSION_ETC2 ] ).toEqual( [ BC, BC_SRGB, ETC2 ] );
} );


test( "requiredFeatures asks for BC_SRGB only for an sRGB BC format", () => {
    expect( Device.requiredFeatures( "bc", false ) ).toEqual( [ BC ] );
    expect( Device.requiredFeatures( "bc", true ) ).toEqual( [ BC, BC_SRGB ] );
    expect( Device.requiredFeatures( "etc2", false ) ).toEqual( [ ETC2 ] );
    expect( Device.requiredFeatures( "etc2", true ) ).toEqual( [ ETC2 ] );
} );


// 期待値: BC → ETC2 → null の順。sRGB の BC には BC と BC_SRGB の両方が要る。forced は指定したものだけを試す
test.each( [
    // features,                 srgb,  forced, expected
    [ [ BC ],                    false, null,   "bc" ],
    [ [ BC ],                    true,  null,   null ],
    [ [ BC ],                    false, "etc2", null ],
    [ [ BC ],                    false, "bc",   "bc" ],
    [ [ BC, BC_SRGB ],           true,  null,   "bc" ],
    [ [ BC, BC_SRGB ],           false, null,   "bc" ],
    [ [ BC_SRGB ],               true,  null,   null ],
    [ [ ETC2 ],                  false, null,   "etc2" ],
    [ [ ETC2 ],                  true,  null,   "etc2" ],
    [ [ ETC2 ],                  false, "bc",   null ],
    [ [ BC, ETC2 ],              true,  null,   "etc2" ],
    [ [ BC, BC_SRGB, ETC2 ],     false, null,   "bc" ],
    [ [ BC, BC_SRGB, ETC2 ],     true,  null,   "bc" ],
    [ [ BC, BC_SRGB, ETC2 ],     false, "etc2", "etc2" ],
    [ [ BC, BC_SRGB, ETC2 ],     true,  "bc",   "bc" ],
    [ [],                        false, null,   null ],
    [ [],                        true,  "etc2", null ],
] )( "selectTextureCompression with %j, srgb %s and forced %s picks %s", ( features, srgb, forced, expected ) => {
    expect( new FeatureOnlyDevice( features ).selectTextureCompression( { srgb, forced } ) ).toBe( expected );
} );


test( "selectTextureCompression without forced tries in order", () => {
    expect( new FeatureOnlyDevice( [ BC, ETC2 ] ).selectTextureCompression( { srgb: false } ) ).toBe( "bc" );
} );


test.each( [
    [ { srgb: false },                  "the GPU supports neither BC nor ETC2 compressed textures" ],
    [ { srgb: true },                   "the GPU supports neither BC nor ETC2 sRGB compressed textures" ],
    [ { srgb: false, forced: "etc2" },  "the GPU does not support ETC2 compressed textures" ],
    [ { srgb: true, forced: "bc" },     "the GPU does not support BC sRGB compressed textures" ],
] )( "describeNoTextureCompression with %j is %s", ( option, expected ) => {
    expect( Device.describeNoTextureCompression( option ) ).toBe( expected );
} );


test( "createTexture of a compressed format throws when the device lacks the feature and passes otherwise", () => {
    const option = { width: 8, height: 8, format: F.BC1_RGB, mip_level_count: 4 };
    const none = new FeatureOnlyDevice( [] );
    expect( () => none.createTexture( option ) ).toThrow( /needs texture-compression-bc,/ );
    expect( none.created ).toHaveLength( 0 );

    expect( () => new FeatureOnlyDevice( [ BC ] ).createTexture( { ...option, format: F.BC3_SRGB } ) )
        .toThrow( /needs texture-compression-bc-srgb,/ );
    expect( () => new FeatureOnlyDevice( [ BC ] ).createTexture( { ...option, format: F.ETC2_RGBA8 } ) )
        .toThrow( /needs texture-compression-etc2,/ );

    const bc = new FeatureOnlyDevice( [ BC, BC_SRGB ] );
    expect( bc.createTexture( option ) ).toBe( option );
    expect( bc.createTexture( { ...option, format: F.BC3_SRGB } ).format ).toBe( F.BC3_SRGB );
    // 非圧縮は feature を見ない
    expect( none.createTexture( { width: 1, height: 1, format: F.RGBA8 } ).format ).toBe( F.RGBA8 );
} );


const COLOR_PASS = () => new RenderPass( { color: [ { format: F.RGBA8 } ] } );


// コピーの深度とマルチサンプルの解決。WebGL2 は 1 回の blitFramebuffer のマスクにビットを足す
// (OpenGL ES 3.0 の 4.3.3 節: マルチサンプルの読み出し元は 1 サンプルの先へ解決される)。

function copyAttachments( device, { samples = 1 } = {} )
{
    const usage = { render_target: true };
    const msaa  = { sampled: false, render_target: true };
    return {
        source: {
            color: [ device.createTexture( { format: F.RGBA8, width: 8, height: 4, sample_count: samples, usage: samples > 1 ? msaa : usage } ) ],
            depth_stencil: device.createTexture( { format: F.DEPTH24_STENCIL8, width: 8, height: 4, sample_count: samples, usage: msaa } ),
        },
        target: {
            color: [ device.createTexture( { format: F.RGBA8, width: 8, height: 4, usage } ) ],
            depth_stencil: device.createTexture( { format: F.DEPTH24_STENCIL8, width: 8, height: 4, usage: msaa } ),
        },
    };
}


test.each( [
    // option,                         expected mask
    [ undefined,                       [ "COLOR_BUFFER_BIT" ] ],
    [ { depth: true },                 [ "COLOR_BUFFER_BIT", "DEPTH_BUFFER_BIT" ] ],
    [ { color: false, depth: true },   [ "DEPTH_BUFFER_BIT" ] ],
] )( "WebGL2: copyTargets with %j blits the mask %j in one call", ( option, bits ) => {
    const { stub, device } = createDevice();
    const gl = stub.gl;
    const { source, target } = copyAttachments( device );

    stub.clear();
    device.copyTargets( source, target, 0, 0, 8, 4, option );
    const mask = bits.reduce( ( m, b ) => m | gl[b], 0 );
    expect( stub.of( "blitFramebuffer" ).map( c => c.args ) )
        .toEqual( [ [ 0, 0, 8, 4, 0, 0, 8, 4, mask, gl.NEAREST ] ] );
} );


test( "WebGL2: copyTargets with neither color nor depth calls nothing", () => {
    const { stub, device } = createDevice();
    const { source, target } = copyAttachments( device );
    stub.clear();
    device.copyTargets( source, target, 0, 0, 8, 4, { color: false } );
    expect( stub.calls ).toEqual( [] );
} );


test( "WebGL2: copyTargets reads a multisampled source and draws into the single-sample target", () => {
    const { stub, device } = createDevice();
    const gl = stub.gl;
    const { source, target } = copyAttachments( device, { samples: 4 } );
    const source_fbo = device.framebufferFor( source );
    const target_fbo = device.framebufferFor( target );

    stub.clear();
    device.copyTargets( source, target, 0, 0, 8, 4, { depth: true } );
    expect( stub.of( "bindFramebuffer" ).slice( 0, 2 ).map( c => c.args ) )
        .toEqual( [ [ gl.READ_FRAMEBUFFER, source_fbo ], [ gl.DRAW_FRAMEBUFFER, target_fbo ] ] );
    expect( stub.of( "blitFramebuffer" ) ).toHaveLength( 1 );
} );


test( "WebGL2: copyTargets reads the default framebuffer when the source has no attachment", () => {
    const { stub, device } = createDevice( { width: 8, height: 4 } );
    const gl = stub.gl;
    const { target } = copyAttachments( device );
    const target_fbo = device.framebufferFor( target );

    stub.clear();
    device.copyTargets( {}, target, 0, 0, 8, 4, { depth: true } );
    expect( stub.of( "bindFramebuffer" ).slice( 0, 2 ).map( c => c.args ) )
        .toEqual( [ [ gl.READ_FRAMEBUFFER, null ], [ gl.DRAW_FRAMEBUFFER, target_fbo ] ] );
} );


test.each( [
    // x, y, width, height
    [ 1, 0, 8, 4 ],
    [ 0, 1, 8, 4 ],
    [ -1, 0, 2, 2 ],
    [ 0, 0, 9, 1 ],
] )( "WebGL2: copyTargets throws on the rectangle (%i, %i) %ix%i outside the 8x4 attachments", ( x, y, width, height ) => {
    const { stub, device } = createDevice();
    const { source, target } = copyAttachments( device );
    stub.clear();
    expect( () => device.copyTargets( source, target, x, y, width, height ) ).toThrow( /outside the 8x4 attachment/ );
    expect( stub.of( "blitFramebuffer" ) ).toHaveLength( 0 );
} );


// WebGPU はテクスチャのコピーで深度 (depth24plus) もマルチサンプルもコピーできない

/** `proto` を持ち、`fields` を自身のプロパティとして持つ物。getter しか無いプロパティ (`handle` など) も上書きする */
function instanceOf( proto, fields )
{
    const object = Object.create( proto );
    for ( const [ key, value ] of Object.entries( fields ) ) {
        Object.defineProperty( object, key, { value, writable: true } );
    }
    return object;
}


function webgpuTexture( fields )
{
    return instanceOf( WebGPUTexture.prototype,
                       { width: 8, height: 4, sample_count: 1, format: F.RGBA8, usage: { copy_src: true }, handle: "texture", ...fields } );
}


/** 呼び出しを記録する command_encoder だけを持つ WebGPUDevice */
function webgpuCopyDevice()
{
    const calls = [];
    const device = instanceOf( WebGPUDevice.prototype, {
        canvas: { width: 8, height: 4 },
        command_encoder: { copyTextureToTexture: ( ...args ) => calls.push( args ) },
        // コピー先を、未送信のエンコーダが書いたテクスチャとして記録する
        _encoder_written: new Set(),
    } );
    return { calls, device };
}


test( "WebGPU: copyTargets throws on a depth copy and on a multisampled source", () => {
    const { calls, device } = webgpuCopyDevice();
    const color = { color: [ webgpuTexture() ] };
    expect( () => device.copyTargets( color, { color: [ webgpuTexture() ] }, 0, 0, 8, 4, { depth: true } ) )
        .toThrow( /cannot copy depth on WebGPU/ );
    expect( () => device.copyTargets( { color: [ webgpuTexture( { sample_count: 4 } ) ] }, color, 0, 0, 8, 4 ) )
        .toThrow( /cannot resolve a multisampled source on WebGPU/ );
    expect( calls ).toEqual( [] );

    device.copyTargets( { color: [ webgpuTexture( { handle: "from" } ) ] }, { color: [ webgpuTexture( { handle: "to" } ) ] }, 2, 1, 3, 2 );
    expect( calls ).toEqual( [ [ { texture: "from", origin: { x: 2, y: 1 } }, { texture: "to", origin: { x: 2, y: 1 } },
                                 { width: 3, height: 2, depthOrArrayLayers: 1 } ] ] );
} );


test.each( [
    // case,                                    source,                                             target,                          error
    [ "the source is the canvas",               {},                                                 { color: [ webgpuTexture() ] },  /needs a color texture on both sides/ ],
    [ "the target is the canvas",               { color: [ webgpuTexture() ] },                     {},                              /needs a color texture on both sides/ ],
    [ "the source is not a WebGPUTexture",      { color: [ { width: 8, height: 4 } ] },             { color: [ webgpuTexture() ] },  /needs a color texture on both sides/ ],
    [ "the source has no usage.copy_src",       { color: [ webgpuTexture( { usage: {} } ) ] },      { color: [ webgpuTexture() ] },  /source of copyTargets needs usage.copy_src/ ],
] )( "WebGPU: copyTargets throws without copying when %s", ( _, source, target, error ) => {
    const { calls, device } = webgpuCopyDevice();
    expect( () => device.copyTargets( source, target, 0, 0, 8, 4 ) ).toThrow( error );
    expect( calls ).toEqual( [] );
} );


test( "WebGPU: copyTargets with color false copies nothing", () => {
    const { calls, device } = webgpuCopyDevice();
    device.copyTargets( { color: [ webgpuTexture() ] }, { color: [ webgpuTexture() ] }, 0, 0, 8, 4, { color: false } );
    expect( calls ).toEqual( [] );
} );


// 捨てる宣言。WebGL2 の列挙値は OpenGL ES 3.0 の 4.5 節 (既定のフレームバッファは COLOR・DEPTH・STENCIL)

test.each( [
    // depth format,         option,                         expected attachments
    [ F.DEPTH24_STENCIL8,    { color: true, depth: true },   [ "COLOR_ATTACHMENT0", "COLOR_ATTACHMENT1", "DEPTH_STENCIL_ATTACHMENT" ] ],
    [ F.DEPTH24_STENCIL8,    { depth: true },                [ "DEPTH_STENCIL_ATTACHMENT" ] ],
    [ F.DEPTH32F,            { depth: true },                [ "DEPTH_ATTACHMENT" ] ],
    [ F.DEPTH32F,            { color: true },                [ "COLOR_ATTACHMENT0", "COLOR_ATTACHMENT1" ] ],
] )( "WebGL2: discardTargets on a %s framebuffer with %j invalidates %j while the framebuffer is bound", ( format, option, names ) => {
    const { stub, device } = createDevice();
    const gl = stub.gl;
    const usage = { render_target: true };
    const targets = {
        color: [ device.createTexture( { format: F.RGBA8, width: 8, height: 4, usage } ),
                 device.createTexture( { format: F.RGBA8, width: 8, height: 4, usage } ) ],
        depth_stencil: device.createTexture( { format, width: 8, height: 4, usage: { sampled: false, render_target: true } } ),
    };
    const framebuffer = device.framebufferFor( targets );

    stub.clear();
    device.discardTargets( targets, option );
    expect( stub.of( "invalidateFramebuffer" ).map( c => c.args ) )
        .toEqual( [ [ gl.FRAMEBUFFER, names.map( n => gl[n] ) ] ] );
    expect( stub.names() ).toEqual( [ "bindFramebuffer", "invalidateFramebuffer", "bindFramebuffer" ] );
    expect( stub.of( "bindFramebuffer" ).map( c => c.args ) )
        .toEqual( [ [ gl.FRAMEBUFFER, framebuffer ], [ gl.FRAMEBUFFER, null ] ] );
} );


test( "WebGL2: discardTargets on the default framebuffer uses COLOR, DEPTH and STENCIL", () => {
    const { stub, device } = createDevice();
    const gl = stub.gl;
    stub.clear();
    device.discardTargets( {}, { color: true, depth: true } );
    expect( stub.of( "invalidateFramebuffer" ).map( c => c.args ) )
        .toEqual( [ [ gl.FRAMEBUFFER, [ gl.COLOR, gl.DEPTH, gl.STENCIL ] ] ] );
} );


test( "WebGL2: discardTargets on a depth-only framebuffer invalidates only its depth and stencil", () => {
    const { stub, device } = createDevice();
    const targets = { depth_stencil: createDepthAttachment( device ) };
    device.framebufferFor( targets );

    stub.clear();
    device.discardTargets( targets, { color: true, depth: true } );
    expect( stub.of( "invalidateFramebuffer" ).map( c => c.args ) )
        .toEqual( [ [ stub.gl.FRAMEBUFFER, [ stub.gl.DEPTH_STENCIL_ATTACHMENT ] ] ] );
} );


test( "WebGL2: discardTargets with nothing to discard does not invalidate", () => {
    const { stub, device } = createDevice();
    stub.clear();
    device.discardTargets( {}, {} );
    expect( stub.of( "invalidateFramebuffer" ) ).toHaveLength( 0 );
} );


test( "WebGPU: discardTargets touches nothing", () => {
    // メンバーの読み取りや呼び出しを検出するための this。
    const untouchable = new Proxy( {}, { get: ( _, key ) => { throw new Error( `touched ${String( key )}` ); } } );
    expect( WebGPUDevice.prototype.discardTargets.call( untouchable, untouchable, { color: true, depth: true } ) )
        .toBeUndefined();
} );


// 同期の読み戻しの位置・アタッチメント・float。位置は戻り値の行と同じく左上が原点

function readDevice( { float = true, half_float = true } = {} )
{
    const stub = createGLStub( { extensions: { EXT_color_buffer_float: float ? {} : null, EXT_color_buffer_half_float: half_float ? {} : null } } );
    const device = WebGL2Device.create( { width: 8, height: 4, getContext: () => stub.gl } );
    return { stub, device };
}


function readTargets( device, count = 2, format = F.RGBA8 )
{
    const color = [];
    for ( let i = 0; i < count; ++i ) {
        color.push( device.createTexture( { format, width: 4, height: 4, usage: { render_target: true } } ) );
    }
    return { color };
}


test( "WebGL2: readTargetSync turns the top-left position into the bottom-left origin of readPixels", () => {
    const { stub, device } = readDevice();
    const gl = stub.gl;
    stub.clear();
    // 4x4 の上から 0 行目・左から 1 列目の 2x1 は、readPixels では下から 3 行目
    const pixels = device.readTargetSync( COLOR_PASS(), readTargets( device, 1 ), 2, 1, { x: 1, y: 0 } );
    expect( stub.of( "readPixels" ).map( c => c.args.slice( 0, 6 ) ) )
        .toEqual( [ [ 1, 3, 2, 1, gl.RGBA, gl.UNSIGNED_BYTE ] ] );
    expect( pixels ).toBeInstanceOf( Uint8Array );
    expect( pixels.length ).toBe( 8 );
    expect( stub.of( "readBuffer" ) ).toHaveLength( 0 );
} );


test.each( [
    [ "the canvas, which has one color attachment",  () => ( {} ),                                         1 ],
    [ "a depth-only target, which has no color one", device => ( { depth_stencil: createDepthAttachment( device ) } ), 0 ],
] )( "WebGL2: readTargetSync on %s throws for the color index past it", ( _what, targetsOf, past ) => {
    const { device } = readDevice();
    expect( () => device.readTargetSync( COLOR_PASS(), targetsOf( device ), 1, 1, { color_index: past } ) )
        .toThrow( `readTargetSync has no color attachment ${past}` );
} );


test( "WebGL2: readTargetSync selects a nonzero attachment with readBuffer and restores COLOR_ATTACHMENT0", () => {
    const { stub, device } = readDevice();
    const gl = stub.gl;
    const targets = readTargets( device );
    const framebuffer = device.framebufferFor( targets );
    stub.clear();
    device.readTargetSync( COLOR_PASS(), targets, 1, 1, { x: 2, y: 2, color_index: 1 } );
    expect( stub.names() ).toEqual( [ "bindFramebuffer", "readBuffer", "readPixels", "readBuffer", "bindFramebuffer" ] );
    expect( stub.of( "bindFramebuffer" )[0].args ).toEqual( [ gl.FRAMEBUFFER, framebuffer ] );
    expect( stub.of( "readBuffer" ).map( c => c.args[0] ) ).toEqual( [ gl.COLOR_ATTACHMENT1, gl.COLOR_ATTACHMENT0 ] );
    expect( stub.of( "readPixels" )[0].args.slice( 0, 4 ) ).toEqual( [ 2, 1, 1, 1 ] );
} );


test( "WebGL2: readTargetSync with float reads FLOAT into a Float32Array and flips the rows", () => {
    const { stub, device } = readDevice();
    const gl = stub.gl;
    stub.gl.readPixels = ( x, y, width, height, format, type, out ) => {
        stub.calls.push( { name: "readPixels", args: [ x, y, width, height, format, type ] } );
        out.set( [ 0.25, 0, 0, 1,  -3.5, 0, 0, 1 ] );   // 下端の行、上端の行
    };
    const pixels = device.readTargetSync( COLOR_PASS(), readTargets( device, 1, F.RGBA16F ), 1, 2, { float: true } );
    expect( stub.of( "readPixels" )[0].args.slice( 4 ) ).toEqual( [ gl.RGBA, gl.FLOAT ] );
    expect( pixels ).toBeInstanceOf( Float32Array );
    expect( Array.from( pixels ) ).toEqual( [ -3.5, 0, 0, 1,  0.25, 0, 0, 1 ] );
} );


test( "WebGL2: readTargetSync with float reads HALF_FLOAT and widens it without EXT_color_buffer_float", () => {
    const { stub, device } = readDevice( { float: false } );
    const gl = stub.gl;
    stub.gl.readPixels = ( x, y, width, height, format, type, out ) => {
        stub.calls.push( { name: "readPixels", args: [ x, y, width, height, format, type ] } );
        // binary16 (IEEE 754-2008): 1.0, -2.0, 0.5, 65504, +inf, 2^-24 (最小の非正規数), 0, -0
        out.set( [ 0x3C00, 0xC000, 0x3800, 0x7BFF, 0x7C00, 0x0001, 0x0000, 0x8000 ] );
    };
    const pixels = device.readTargetSync( COLOR_PASS(), readTargets( device, 1, F.RGBA16F ), 2, 1, { float: true } );
    expect( stub.of( "readPixels" )[0].args.slice( 4 ) ).toEqual( [ gl.RGBA, gl.HALF_FLOAT ] );
    expect( Array.from( pixels ) ).toEqual( [ 1, -2, 0.5, 65504, Infinity, 2 ** -24, 0, -0 ] );
} );


test.each( [
    // option,                     message
    [ { color_index: 2 },          /has no color attachment 2/ ],
    [ { color_index: -1 },         /has no color attachment -1/ ],
    [ { x: 3 },                    /outside the 4x4 attachment/ ],
    [ { y: 3 },                    /outside the 4x4 attachment/ ],
] )( "WebGL2: readTargetSync with %j throws before reading", ( option, message ) => {
    const { stub, device } = readDevice();
    const targets = readTargets( device );
    stub.clear();
    expect( () => device.readTargetSync( COLOR_PASS(), targets, 2, 2, option ) ).toThrow( message );
    expect( stub.of( "readPixels" ) ).toHaveLength( 0 );
} );


/** キャンバス経由の読み出しの GPU 呼び出しだけを記録する WebGPUDevice */
function webgpuReadDevice()
{
    const calls = [];
    const device = instanceOf( WebGPUDevice.prototype, {
        canvas: { width: 8, height: 4 },
        submit: () => {},
        _readbackCanvas: () => ( { canvas: {}, context: { getCurrentTexture: () => "canvas" } } ),
        _readbackScratch: () => ( {
            clearRect: () => {}, drawImage: () => {},
            getImageData: ( x, y, width, height ) => ( { data: new Uint8ClampedArray( width * height * 4 ) } ),
        } ),
        device: {
            createCommandEncoder: () => ( { copyTextureToTexture: ( ...args ) => calls.push( args ), finish: () => "commands" } ),
            queue: { submit: () => {} },
        },
    } );
    return { calls, device };
}


test( "WebGPU: readTargetSync copies from the chosen attachment at the top-left position", () => {
    const { calls, device } = webgpuReadDevice();
    const targets = { color: [ webgpuTexture( { handle: "rid" } ), webgpuTexture( { handle: "feature" } ) ] };
    const pixels = device.readTargetSync( COLOR_PASS(), targets, 2, 1, { x: 3, y: 2, color_index: 1 } );
    expect( calls ).toEqual( [ [ { texture: "feature", origin: { x: 3, y: 2 } }, { texture: "canvas" },
                                 { width: 2, height: 1, depthOrArrayLayers: 1 } ] ] );
    expect( pixels.length ).toBe( 8 );
} );


test( "WebGPU: readTargetSync throws on float", () => {
    const { calls, device } = webgpuReadDevice();
    expect( () => device.readTargetSync( COLOR_PASS(), { color: [ webgpuTexture() ] }, 1, 1, { float: true } ) )
        .toThrow( /cannot read floats on WebGPU/ );
    expect( calls ).toEqual( [] );
} );


test.each( [
    // case,                               targets,                                                       error
    [ "the canvas",                        {},                                                            /needs a color target on WebGPU/ ],
    [ "a texture view",                    { color: [ instanceOf( WebGPUTextureView.prototype, { width: 8, height: 4 } ) ] },  /cannot read a texture view on WebGPU/ ],
    [ "a texture without usage.copy_src",  { color: [ webgpuTexture( { usage: {} } ) ] },                 /source of readTargetSync needs usage.copy_src/ ],
    // 読み戻し用のキャンバスは rgba8unorm で、copyTextureToTexture は形式が違うと検証エラーになる
    [ "an R8 texture",                     { color: [ webgpuTexture( { format: F.R8 } ) ] },              /reads only RGBA8 on WebGPU/ ],
] )( "WebGPU: readTargetSync of %s throws without copying", ( _, targets, error ) => {
    const { calls, device } = webgpuReadDevice();
    expect( () => device.readTargetSync( COLOR_PASS(), targets, 1, 1 ) ).toThrow( error );
    expect( calls ).toEqual( [] );
} );


// WebGPU の同期の読み出しは、テクスチャを WebGPU の OffscreenCanvas へコピーし、2D の OffscreenCanvas へ描いて
// `getImageData` で読む。コピーはフォーマットが同じでなければならない (WebGPU 仕様の copyTextureToTexture の検証)

/** 読める 8x4 の色のテクスチャを持つ、偽の GPUDevice の上の WebGPUDevice。{@link withWebGPUGlobals} の中で呼ぶ */
function readableWebGPUDevice()
{
    const device = createWebGPUDeviceStub();
    const texture = device.createTexture( { format: F.RGBA8, width: 8, height: 4, usage: { render_target: true, copy_src: true } } );
    return { device, targets: { color: [ texture ] } };
}


test( "WebGPU: readTargetSync copies through readback canvases that are kept while the size stays and remade when the width or the height changes", () => {
    withWebGPUGlobals( () => {
        const { device, targets } = readableWebGPUDevice();
        const sizes = () => OffscreenCanvas.made.map( canvas => [ canvas.width, canvas.height ] );

        const pixels = device.readTargetSync( COLOR_PASS(), targets, 2, 1, { x: 3, y: 2 } );
        expect( pixels ).toEqual( new Uint8Array( 2 * 1 * 4 ) );
        // WebGPU の 1 つと 2D の 1 つ
        expect( sizes() ).toEqual( [ [ 2, 1 ], [ 2, 1 ] ] );
        const [ { commands } ] = device.device.submitted;
        const readback = commands[0][2].texture;
        expect( commands ).toEqual( [ [ "copyTextureToTexture", { texture: targets.color[0].handle, origin: { x: 3, y: 2 } },
                                        { texture: readback }, { width: 2, height: 1, depthOrArrayLayers: 1 } ] ] );
        expect( readback.canvas ).toBe( OffscreenCanvas.made[0] );

        device.readTargetSync( COLOR_PASS(), targets, 2, 1 );
        expect( sizes() ).toHaveLength( 2 );
        device.readTargetSync( COLOR_PASS(), targets, 3, 1 );
        device.readTargetSync( COLOR_PASS(), targets, 3, 2 );
        expect( sizes().slice( 2 ) ).toEqual( [ [ 3, 1 ], [ 3, 1 ], [ 3, 2 ], [ 3, 2 ] ] );
    } );
} );


test( "WebGPU: the readback canvas is configured as rgba8unorm that can be copied into, and is drawn whole into the 2d canvas", () => {
    withWebGPUGlobals( () => {
        const { device, targets } = readableWebGPUDevice();
        // 表示のキャンバスのフォーマットによらない。違うフォーマットのキャンバスを経由すると、コピーが検証エラーになる
        expect( device.canvas_format ).toBe( "bgra8unorm" );
        device.readTargetSync( COLOR_PASS(), targets, 2, 1 );
        const [ webgpu_canvas, scratch_canvas ] = OffscreenCanvas.made;
        const { device: configured, ...configuration } = webgpu_canvas.getContext( "webgpu" ).configuration;
        expect( configured ).toBe( device.device );
        expect( configuration ).toEqual( { format: "rgba8unorm", alphaMode: "opaque",
                                           usage: GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT } );
        expect( scratch_canvas.getContext( "2d" ).calls ).toEqual( [ [ "clearRect", 0, 0, 2, 1 ], [ "drawImage", webgpu_canvas, 0, 0 ] ] );
    } );
} );


test.each( [
    [ "webgpu", "this browser cannot make a WebGPU canvas for readback" ],
    [ "2d",     "this browser cannot make a 2d canvas for readback" ],
] )( "WebGPU: readTargetSync throws when the browser makes no %s context for the readback canvas", ( type, message ) => {
    withWebGPUGlobals( () => {
        const { device, targets } = readableWebGPUDevice();
        OffscreenCanvas.missing.add( type );
        expect( () => device.readTargetSync( COLOR_PASS(), targets, 2, 1 ) ).toThrow( message );
    } );
} );


// WebGPU のパスの開き方。キャンバスへ描くパスは、キャンバスのテクスチャか、4 サンプルの色へ描いてキャンバスの
// テクスチャへ解決する。描画先を 1 枚でも渡したパスは、渡した物だけへ描く (WebGPU 仕様の GPURenderPassDescriptor)

/** 開いたパスの GPURenderPassDescriptor を、開いた順に返す */
function openedPasses( device )
{
    return device.command_encoder.calls.filter( c => c[0] === "beginRenderPass" ).map( c => c[1].descriptor );
}


/** 偽の GPUDevice が作ったテクスチャのうち、キャンバスのテクスチャでないもの */
function madeTextures( device )
{
    return device.device.textures.filter( t => !t.canvas );
}


test( "WebGPU: a pass to the canvas with 4 samples draws into a multisampled color and depth without resolving into the canvas texture", () => {
    withWebGPUGlobals( () => {
        const device = createWebGPUDeviceStub();
        device.beginRenderPass( device.canvas_render_pass ).end();
        const [ { colorAttachments: [ color ], depthStencilAttachment: depth } ] = openedPasses( device );
        expect( color.view.texture ).toMatchObject( { size: [ 600, 400, 1 ], format: device.canvas_format, sampleCount: 4 } );
        expect( color.storeOp ).toBe( "store" );
        expect( color.resolveTarget ).toBeUndefined();
        expect( depth.view.texture ).toMatchObject( { size: [ 600, 400, 1 ], format: "depth24plus-stencil8", sampleCount: 4 } );
    } );
} );


// キャンバスの 4 サンプルの色は、パスごとにリゾルブせず、resolveCanvas() か canvasTextures() の後の最初の入口で 1 回リゾルブする

/** 送ったコマンドのうち、開いたパスの GPURenderPassDescriptor (送った順) */
function submittedPasses( device )
{
    return device.device.submitted.flatMap( ( { commands } ) =>
        commands.filter( c => c[0] === "beginRenderPass" ).map( c => c[1].descriptor ) );
}


/** キャンバスの 4 サンプルの色をキャンバスのテクスチャへリゾルブする、描かない空のパスか */
function isCanvasResolve( device, descriptor )
{
    const [ color, ...rest ] = descriptor.colorAttachments;
    return rest.length === 0 && descriptor.depthStencilAttachment === undefined &&
           color.view.texture.sampleCount === 4 && color.loadOp === "load" && color.storeOp === "store" &&
           color.resolveTarget?.texture === device.context.getCurrentTexture();
}


test( "WebGPU: resolveCanvas resolves the canvas passes once in an empty pass, submits it, and does nothing the second time", () => {
    withWebGPUGlobals( () => {
        const device = createWebGPUDeviceStub();
        device.beginRenderPass( device.canvas_render_pass ).end();
        device.beginRenderPass( device.canvas_render_pass ).end();
        device.resolveCanvas();
        const passes = submittedPasses( device );
        expect( passes ).toHaveLength( 3 );
        expect( passes.map( d => isCanvasResolve( device, d ) ) ).toEqual( [ false, false, true ] );
        expect( passes[2].colorAttachments[0].view.texture ).toBe( passes[0].colorAttachments[0].view.texture );

        device.resolveCanvas();
        expect( submittedPasses( device ) ).toHaveLength( 3 );
    } );
} );


test.each( [
    [ "no pass drew to the canvas",   "msaa", () => {} ],
    [ "the canvas has 1 sample",      "none", device => device.beginRenderPass( device.canvas_render_pass ).end() ],
] )( "WebGPU: resolveCanvas adds no pass when %s", ( _, antialias, draw ) => {
    withWebGPUGlobals( () => {
        const device = createWebGPUDeviceStub( {}, undefined, antialias );
        draw( device );
        const drawn = submittedPasses( device ).length + openedPasses( device ).length;
        device.resolveCanvas();
        expect( submittedPasses( device ) ).toHaveLength( drawn );
    } );
} );


test.each( [
    [ "a pass to a texture", device => device.beginRenderPass( COLOR_PASS(), { color: [ device.createTexture(
                                 { format: F.RGBA8, width: 8, height: 4, usage: { render_target: true } } ) ] } ).end() ],
    [ "a compute pass",      device => device.beginComputePass().end() ],
] )( "WebGPU: after canvasTextures, %s is preceded by one resolve of the canvas and the next one is not", ( _, open ) => {
    withWebGPUGlobals( () => {
        const device = createWebGPUDeviceStub();
        device.beginRenderPass( device.canvas_render_pass ).end();
        device.canvasTextures();
        open( device );
        open( device );
        const calls = device.command_encoder.calls.map( c => c[0] );
        const passes = openedPasses( device );
        expect( passes.map( d => isCanvasResolve( device, d ) ) ).toEqual( [ false, true, ...passes.slice( 2 ).map( () => false ) ] );
        expect( calls.filter( c => c === "beginRenderPass" || c === "beginComputePass" ) ).toHaveLength( 4 );
    } );
} );


test( "WebGPU: canvasTextures without a canvas pass since the last resolve adds no resolve", () => {
    withWebGPUGlobals( () => {
        const device = createWebGPUDeviceStub();
        device.beginRenderPass( device.canvas_render_pass ).end();
        device.resolveCanvas();
        device.canvasTextures();
        device.beginComputePass().end();
        expect( submittedPasses( device ).filter( d => isCanvasResolve( device, d ) ) ).toHaveLength( 1 );
        expect( openedPasses( device ) ).toEqual( [] );
    } );
} );


test( "WebGPU: canvasTextures that reads only the depth adds no resolve", () => {
    withWebGPUGlobals( () => {
        const device = createWebGPUDeviceStub();
        device.beginRenderPass( device.canvas_render_pass ).end();
        device.canvasTextures( false );
        device.beginComputePass().end();
        expect( openedPasses( device ).map( d => isCanvasResolve( device, d ) ) ).toEqual( [ false ] );
    } );
} );


test( "WebGPU: submitIsolated submits the resolve for a pending canvas read before the isolated commands, and resolveCanvas throws inside it", () => {
    withWebGPUGlobals( () => {
        const device = createWebGPUDeviceStub();
        device.beginRenderPass( device.canvas_render_pass ).end();
        device.canvasTextures();
        device.submitIsolated( {}, () => {
            expect( submittedPasses( device ).map( d => isCanvasResolve( device, d ) ) ).toEqual( [ false, true ] );
            expect( () => device.resolveCanvas() ).toThrow( "resolveCanvas cannot be called in submitIsolated" );
        } );
    } );
} );


test( "WebGPU: a canvas read requested inside submitIsolated is resolved after it, not in the isolated commands", () => {
    withWebGPUGlobals( () => {
        const device = createWebGPUDeviceStub();
        device.submitIsolated( {}, () => {
            device.beginRenderPass( device.canvas_render_pass ).end();
            device.canvasTextures();
            device.beginComputePass().end();
        } );
        expect( submittedPasses( device ).map( d => isCanvasResolve( device, d ) ) ).toEqual( [ false ] );
        device.beginComputePass().end();
        expect( openedPasses( device ).map( d => isCanvasResolve( device, d ) ) ).toEqual( [ true ] );
    } );
} );


test( "WebGPU: resolveCanvasInNextPass makes the next canvas pass resolve into the canvas texture, so that resolveCanvas adds no pass", () => {
    withWebGPUGlobals( () => {
        const device = createWebGPUDeviceStub();
        device.beginRenderPass( device.canvas_render_pass ).end();
        device.resolveCanvasInNextPass();
        device.beginRenderPass( device.canvas_render_pass ).end();
        device.resolveCanvas();
        const passes = submittedPasses( device );
        expect( passes.map( d => d.colorAttachments[0].resolveTarget?.texture ) )
            .toEqual( [ undefined, device.context.getCurrentTexture() ] );
    } );
} );


// WebKit の WebGPU: キャンバスの代わりのテクスチャへ描き、フレームの最後に 1 回だけキャンバスへ出力する (WebGPUDevice.presentsCanvasOnce)

const UA_IPAD_SAFARI = "Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";

function withUserAgent( user_agent, fn )
{
    Object.defineProperty( window.navigator, "userAgent", { value: user_agent, configurable: true } );
    try {
        return fn();
    }
    finally {
        delete window.navigator.userAgent;
    }
}

/** WebKit の UA で作ったデバイスで `fn` を呼ぶ */
function withWebKitDevice( antialias, fn )
{
    withWebGPUGlobals( () => {
        fn( withUserAgent( UA_IPAD_SAFARI, () => createWebGPUDeviceStub( {}, undefined, antialias ) ) );
    } );
}


test.each( [
    [ "Safari on macOS",  true,  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15" ],
    [ "Safari on iPadOS", true,  UA_IPAD_SAFARI ],
    [ "Chrome on iOS",    true,  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1" ],
    [ "a WKWebView on iOS", true, "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148" ],
    [ "Chrome on macOS",  false, "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36" ],
    [ "Edge on Windows",  false, "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0" ],
    [ "Firefox on macOS", false, "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:133.0) Gecko/20100101 Firefox/133.0" ],
] )( "WebGPU: presentsCanvasOnce on %s is %s", ( _, expected, ua ) => {
    expect( withUserAgent( ua, () => WebGPUDevice.presentsCanvasOnce() ) ).toBe( expected );
} );


test.each( [ "msaa", "fxaa", "none" ] )( "WebGPU on WebKit: the canvas pass has one sample when antialias is %s", antialias => {
    withWebKitDevice( antialias, device => {
        expect( device.canvas_render_pass.sample_count ).toBe( 1 );
    } );
} );


// WebKit はマルチサンプルが重いので、MSAA を指定しても FXAA になる
test.each( [
    [ "msaa", "fxaa" ],
    [ "fxaa", "fxaa" ],
    [ "none", "none" ],
] )( "WebGPU on WebKit: a device made with antialias %s reports %s", ( requested, expected ) => {
    withWebKitDevice( requested, device => {
        expect( device.antialias ).toBe( expected );
    } );
} );


test.each( [ "msaa", "fxaa", "none" ] )( "WebGPU: a device made with antialias %s reports it where the canvas can be multisampled", antialias => {
    withWebGPUGlobals( () => {
        expect( createWebGPUDeviceStub( {}, undefined, antialias ).antialias ).toBe( antialias );
    } );
} );


test( "WebGPU: with antialias fxaa the canvas passes have one sample and resolveCanvas copies them to the canvas with FXAA", () => {
    withWebGPUGlobals( () => {
        const device = createWebGPUDeviceStub( {}, undefined, "fxaa" );
        expect( device.canvas_render_pass.sample_count ).toBe( 1 );
        device.beginRenderPass( device.canvas_render_pass ).end();
        const drawn = openedPasses( device )[0].colorAttachments[0].view.texture;
        expect( drawn.canvas ).toBeUndefined();

        const encoder = device.command_encoder;
        device.resolveCanvas();
        const present = encoder.calls.filter( c => c[0] === "beginRenderPass" ).at( -1 )[1];
        expect( present.descriptor.colorAttachments[0].view.texture ).toBe( device.context.getCurrentTexture() );
        expect( present.calls.find( c => c[0] === "setPipeline" )[1].label ).toBe( "mapray canvas fxaa" );
    } );
} );


test( "WebGPU: with antialias none the canvas passes draw straight to the canvas texture where it can be drawn more than once", () => {
    withWebGPUGlobals( () => {
        const device = createWebGPUDeviceStub( {}, undefined, "none" );
        device.beginRenderPass( device.canvas_render_pass ).end();
        const drawn = openedPasses( device ).length + submittedPasses( device ).length;
        expect( openedPasses( device )[0].colorAttachments[0].view.texture ).toBe( device.context.getCurrentTexture() );
        device.resolveCanvas();
        expect( submittedPasses( device ) ).toHaveLength( drawn );
    } );
} );


// WebGL2: FXAA はキャンバスの代わりの描画先へ描き、フレームの最後に既定のフレームバッファへ写す

/** `antialias` で作った WebGL2 のデバイスと、GL の呼び出しの記録 */
function createGLDevice( antialias, canvas = { width: 600, height: 400 } )
{
    const stub = createGLStub();
    const device = WebGL2Device.create( { ...canvas, getContext: () => stub.gl }, { antialias } );
    return { stub, device, canvas: device.canvas };
}

/** `gl.FRAMEBUFFER` へのバインドの履歴 */
function framebufferBinds( stub )
{
    return stub.of( "bindFramebuffer" ).filter( c => c.args[0] === stub.gl.FRAMEBUFFER ).map( c => c.args[1] );
}


test( "WebGL2: with antialias fxaa a canvas pass draws to a framebuffer that is not the default one, also when nothing is pushed", () => {
    const { stub, device } = createGLDevice( "fxaa" );
    const canvas_framebuffer = device.framebuffers.current;
    expect( canvas_framebuffer ).not.toBeNull();

    stub.clear();
    device.beginRenderPass( device.canvas_render_pass ).end();
    expect( framebufferBinds( stub ) ).not.toContain( null );
    expect( framebufferBinds( stub ) ).toContain( canvas_framebuffer );
    expect( device.framebuffers.current ).toBe( canvas_framebuffer );
} );


test( "WebGL2: with antialias fxaa resolveCanvas draws one triangle and leaves the default framebuffer bound", () => {
    const { stub, device } = createGLDevice( "fxaa" );
    device.beginRenderPass( device.canvas_render_pass ).end();

    stub.clear();
    device.resolveCanvas();
    const gl = stub.gl;
    const names = stub.calls.map( c => c.name );
    const first_null = stub.calls.findIndex( c => c.name === "bindFramebuffer" && c.args[1] === null );
    const draw = names.indexOf( "drawArrays" );
    expect( first_null ).toBeGreaterThanOrEqual( 0 );
    expect( draw ).toBeGreaterThan( first_null );
    expect( stub.of( "drawArrays" ).map( c => c.args ) ).toEqual( [ [ gl.TRIANGLES, 0, 3 ] ] );
    expect( stub.of( "viewport" ).at( -1 ).args ).toEqual( [ 0, 0, 600, 400 ] );
    expect( framebufferBinds( stub ) ).toEqual( [ null ] );
    expect( device.framebuffers.current ).toBeNull();
    expect( device.framebuffers.depth ).toBe( 0 );
} );


test( "WebGL2: the next FXAA frame reuses the intermediate framebuffer", () => {
    const { stub, device } = createGLDevice( "fxaa" );
    const pass = device.canvas_render_pass;
    const canvas_framebuffer = device.framebuffers.current;
    device.beginRenderPass( pass ).end();
    device.resolveCanvas();

    stub.clear();
    device.beginFrame();
    device.beginRenderPass( pass ).end();

    expect( framebufferBinds( stub ) ).toEqual( [ canvas_framebuffer, canvas_framebuffer, canvas_framebuffer ] );
    expect( stub.of( "createFramebuffer" ) ).toHaveLength( 0 );
} );


test( "WebGL2: clearing the canvas after FXAA keeps the default framebuffer bound", () => {
    const { stub, device } = createGLDevice( "fxaa" );
    const pass = device.canvas_render_pass;
    device.resolveCanvas();

    stub.clear();
    device.clearTargets( pass, {}, [ 0.25, 0.5, 0.75, 1 ] );

    expect( framebufferBinds( stub ) ).toEqual( [ null, null ] );
} );


test.each( [ "source", "destination" ] )(
    "WebGL2: copying with the canvas as the %s after FXAA uses the default framebuffer", role => {
        const { stub, device } = createGLDevice( "fxaa" );
        const gl = stub.gl;
        const texture_targets = readTargets( device, 1 );
        const texture_framebuffer = device.framebufferFor( texture_targets );
        const reads_canvas = role === "source";
        device.resolveCanvas();

        stub.clear();
        device.copyTargets( reads_canvas ? {} : texture_targets, reads_canvas ? texture_targets : {}, 0, 0, 4, 4 );

        expect( stub.of( "bindFramebuffer" ).map( c => c.args ) ).toEqual( [
            [ gl.READ_FRAMEBUFFER, reads_canvas ? null : texture_framebuffer ],
            [ gl.DRAW_FRAMEBUFFER, reads_canvas ? texture_framebuffer : null ],
            [ gl.FRAMEBUFFER, null ],
        ] );
    }
);


test( "WebGL2: discarding the canvas after FXAA invalidates the default attachments", () => {
    const { stub, device } = createGLDevice( "fxaa" );
    const gl = stub.gl;
    device.resolveCanvas();

    stub.clear();
    device.discardTargets( {}, { color: true, depth: true } );

    expect( stub.of( "invalidateFramebuffer" ).map( c => c.args ) )
        .toEqual( [ [ gl.FRAMEBUFFER, [ gl.COLOR, gl.DEPTH, gl.STENCIL ] ] ] );
    expect( framebufferBinds( stub ) ).toEqual( [ null, null ] );
} );


test( "WebGL2: applying canvas state after FXAA leaves the default framebuffer bound", () => {
    const { stub, device } = createGLDevice( "fxaa" );
    device.resolveCanvas();

    stub.clear();
    device.applyStateOutsidePass( new RenderState( {} ), {} );

    expect( framebufferBinds( stub ) ).toEqual( [] );
    expect( device.framebuffers.current ).toBeNull();
} );


test( "WebGL2: a canvas read after FXAA uses the default framebuffer", () => {
    const { stub, device } = createGLDevice( "fxaa" );
    const pass = device.canvas_render_pass;
    device.beginRenderPass( pass ).end();
    device.resolveCanvas();

    stub.clear();
    device.readTargetSync( pass, {}, 1, 1 );

    expect( framebufferBinds( stub ) ).toEqual( [ null, null ] );
    expect( stub.of( "drawArrays" ) ).toHaveLength( 0 );
} );


test( "WebGL2: FXAA leaves reads from explicit color attachments on their own framebuffer", () => {
    const { stub, device } = createGLDevice( "fxaa" );
    const targets = readTargets( device, 1 );
    const framebuffer = device.framebufferFor( targets );
    const canvas_framebuffer = device.framebuffers.current;

    stub.clear();
    device.readTargetSync( COLOR_PASS(), targets, 1, 1 );

    expect( framebufferBinds( stub ) ).toEqual( [ framebuffer, canvas_framebuffer ] );
} );


test( "WebGL2: with antialias fxaa the canvas framebuffer is rebuilt when the canvas size changes", () => {
    const { stub, device, canvas } = createGLDevice( "fxaa" );
    const before = device.framebuffers.current;
    canvas.width = 300;
    canvas.height = 200;

    stub.clear();
    device.beginFrame();
    device.beginRenderPass( device.canvas_render_pass ).end();
    expect( device.framebuffers.current ).not.toBe( before );
    expect( stub.of( "deleteFramebuffer" ).map( c => c.args[0] ) ).toEqual( [ before ] );
    stub.clear();
    device.resolveCanvas();
    expect( stub.of( "viewport" ).at( -1 ).args ).toEqual( [ 0, 0, 300, 200 ] );
} );


test.each( [
    [ 0, 0 ],
    [ 0, 400 ],
    [ 600, 0 ],
] )( "WebGL2: FXAA skips its canvas framebuffer and resolve for a %i by %i canvas", ( width, height ) => {
    const { stub, device } = createGLDevice( "fxaa", { width, height } );
    device.beginFrame();
    device.beginRenderPass( device.canvas_render_pass ).end();

    expect( stub.of( "createFramebuffer" ) ).toHaveLength( 0 );
    expect( device.framebuffers.current ).toBeNull();
    stub.clear();
    device.resolveCanvas();
    expect( stub.calls ).toEqual( [] );
} );


test( "WebGL2: FXAA releases the framebuffer while hidden and rebuilds it when shown again", () => {
    const { stub, device, canvas } = createGLDevice( "fxaa" );
    const original = device.framebuffers.current;

    canvas.height = 0;
    stub.clear();
    device.beginFrame();
    device.beginRenderPass( device.canvas_render_pass ).end();
    expect( device.framebuffers.current ).toBeNull();
    expect( stub.of( "deleteFramebuffer" ).map( c => c.args[0] ) ).toEqual( [ original ] );

    canvas.height = 200;
    device.beginFrame();
    device.beginRenderPass( device.canvas_render_pass ).end();
    expect( device.framebuffers.current ).not.toBeNull();
    expect( device.framebuffers.current ).not.toBe( original );

    stub.clear();
    device.resolveCanvas();
    expect( stub.of( "viewport" ).at( -1 ).args ).toEqual( [ 0, 0, 600, 200 ] );
} );


test.each( [ "msaa", "none" ] )( "WebGL2: with antialias %s a canvas pass draws to the default framebuffer and resolveCanvas does nothing", antialias => {
    const { stub, device } = createGLDevice( antialias );
    expect( device.framebuffers.current ).toBeNull();
    stub.clear();
    device.beginRenderPass( device.canvas_render_pass ).end();
    expect( framebufferBinds( stub ).every( framebuffer => framebuffer === null ) ).toBe( true );
    stub.clear();
    device.resolveCanvas();
    expect( stub.calls ).toEqual( [] );
} );


test( "WebGL2: with antialias fxaa dispose deletes the canvas framebuffer and its attachments", () => {
    const { stub, device } = createGLDevice( "fxaa" );
    const canvas_framebuffer = device.framebuffers.current;
    stub.clear();
    device.dispose();
    expect( stub.of( "deleteFramebuffer" ).map( c => c.args[0] ) ).toContain( canvas_framebuffer );
    expect( stub.of( "deleteProgram" ) ).toHaveLength( 1 );
} );


test( "WebGPU on WebKit: canvas passes draw to one texture that is not the canvas texture, and only resolveCanvas draws to the canvas", () => {
    withWebKitDevice( "fxaa", device => {
        device.beginRenderPass( device.canvas_render_pass ).end();
        device.submit();
        device.beginRenderPass( device.canvas_render_pass ).end();
        const drawn = submittedPasses( device ).concat( openedPasses( device ) ).map( d => d.colorAttachments[0].view.texture );
        expect( drawn ).toHaveLength( 2 );
        expect( drawn[1] ).toBe( drawn[0] );
        expect( drawn[0].canvas ).toBeUndefined();
        expect( drawn[0].sampleCount ?? 1 ).toBe( 1 );

        device.resolveCanvas();
        const passes = submittedPasses( device );
        expect( passes ).toHaveLength( 3 );
        expect( passes[2].colorAttachments[0].view.texture ).toBe( device.context.getCurrentTexture() );
        expect( passes[2].colorAttachments[0].loadOp ).toBe( "clear" );
    } );
} );


test.each( [
    [ "with FXAA when antialias is fxaa", "fxaa", "mapray canvas fxaa" ],
    [ "as it is when antialias is none",  "none", "mapray canvas copy" ],
] )( "WebGPU on WebKit: resolveCanvas copies the drawn texture to the canvas %s", ( _, antialias, label ) => {
    withWebKitDevice( antialias, device => {
        device.beginRenderPass( device.canvas_render_pass ).end();
        const source = openedPasses( device )[0].colorAttachments[0].view.texture;
        const encoder = device.command_encoder;
        device.resolveCanvas();

        const present = encoder.calls.filter( c => c[0] === "beginRenderPass" ).at( -1 )[1];
        const [ , pipeline ] = present.calls.find( c => c[0] === "setPipeline" );
        const [ , , bind_group ] = present.calls.find( c => c[0] === "setBindGroup" );
        expect( pipeline.label ).toBe( label );
        expect( bind_group.entries.find( e => e.binding === 1 ).resource.texture ).toBe( source );
        expect( present.calls.filter( c => c[0] === "draw" ) ).toEqual( [ [ "draw", 3 ] ] );
    } );
} );


test( "WebGPU on WebKit: resolveCanvas adds no pass and does not take the canvas texture when nothing was drawn to the canvas", () => {
    withWebKitDevice( "fxaa", device => {
        let taken = 0;
        const getCurrentTexture = device.context.getCurrentTexture;
        device.context.getCurrentTexture = () => { ++taken; return getCurrentTexture(); };
        device.resolveCanvas();
        expect( submittedPasses( device ) ).toHaveLength( 0 );
        expect( taken ).toBe( 0 );
    } );
} );


test( "WebGPU on WebKit: canvasTextures returns the drawn texture, and reading it adds no pass", () => {
    withWebKitDevice( "fxaa", device => {
        device.beginRenderPass( device.canvas_render_pass ).end();
        const drawn = openedPasses( device )[0].colorAttachments[0].view.texture;
        expect( device.canvasTextures().color.handle ).toBe( drawn );
        device.beginComputePass().end();
        expect( device.command_encoder.calls.map( c => c[0] ) ).toEqual( [ "beginRenderPass", "beginComputePass" ] );
    } );
} );


test( "WebGPU: a canvas pass after the one that resolved in the pass is resolved by resolveCanvas", () => {
    withWebGPUGlobals( () => {
        const device = createWebGPUDeviceStub();
        device.resolveCanvasInNextPass();
        device.beginRenderPass( device.canvas_render_pass ).end();
        device.beginRenderPass( device.canvas_render_pass ).end();
        device.resolveCanvas();
        expect( submittedPasses( device ).map( d => isCanvasResolve( device, d ) ) ).toEqual( [ false, false, true ] );
    } );
} );


test( "WebGPU: resolveCanvasInNextPass is not taken by a canvas pass in submitIsolated and does not carry over to the next frame", () => {
    withWebGPUGlobals( () => {
        const device = createWebGPUDeviceStub();
        device.resolveCanvasInNextPass();
        device.submitIsolated( {}, () => device.beginRenderPass( device.canvas_render_pass ).end() );
        device.resolveCanvas();
        expect( submittedPasses( device ).map( d => d.colorAttachments[0].resolveTarget !== undefined ) ).toEqual( [ false, true ] );

        device.resolveCanvasInNextPass();
        device.resolveCanvas();
        device.beginRenderPass( device.canvas_render_pass ).end();
        expect( openedPasses( device ).map( d => d.colorAttachments[0].resolveTarget ) ).toEqual( [ undefined ] );
    } );
} );


test( "WebGPU: a canvas read requested while a pass is open is resolved after the pass ends", () => {
    withWebGPUGlobals( () => {
        const device = createWebGPUDeviceStub();
        const buffer = device.createBuffer( 64, GpuBuffer.Usage.STORAGE );
        const encoder = device.beginRenderPass( device.canvas_render_pass );
        device.canvasTextures();
        device.clearBuffer( buffer );
        encoder.end();
        device.beginComputePass().end();
        // command_encoder の getter も積む前の確認を通るので、全部積んだ後に一度だけ読む
        const calls = device.command_encoder.calls;
        const names = calls.map( c => c[0] === "beginRenderPass" && isCanvasResolve( device, c[1].descriptor ) ? "resolve" : c[0] );
        expect( names ).toEqual( [ "beginRenderPass", "clearBuffer", "resolve", "beginComputePass" ] );
    } );
} );


test( "WebGPU: resolveCanvas throws while a pass is open", () => {
    withWebGPUGlobals( () => {
        const device = createWebGPUDeviceStub();
        const encoder = device.beginRenderPass( device.canvas_render_pass );
        expect( () => device.resolveCanvas() ).toThrow( "resolveCanvas needs every pass to be ended, but 1 pass(es) are open" );
        encoder.end();
    } );
} );


test( "WebGPU: resolveCanvas adds nothing after the device is lost", async () => {
    const device = createWebGPUDeviceStub( {}, Promise.resolve( { reason: "destroyed", message: "test" } ) );
    await flushMicrotasks();
    withWebGPUGlobals( () => {
        device.beginRenderPass( device.canvas_render_pass ).end();
        const drawn = openedPasses( device ).length;
        device.resolveCanvas();
        expect( submittedPasses( device ) ).toEqual( [] );
        expect( openedPasses( device ) ).toHaveLength( drawn );
    } );
} );


test( "WebGL2: resolveCanvas does nothing because the browser resolves the default framebuffer", () => {
    const { stub, device } = createDevice();
    const before = stub.calls.length;
    device.resolveCanvas();
    expect( stub.calls.slice( before ) ).toEqual( [] );
} );


test( "WebGPU: a pass to the canvas with 1 sample draws into the canvas texture without a resolve target", () => {
    withWebGPUGlobals( () => {
        const device = createWebGPUDeviceStub( {}, undefined, false );
        device.beginRenderPass( device.canvas_render_pass ).end();
        const [ { colorAttachments: [ color ], depthStencilAttachment: depth } ] = openedPasses( device );
        expect( color.view.texture ).toBe( device.context.getCurrentTexture() );
        expect( color.resolveTarget ).toBeUndefined();
        expect( depth.view.texture.sampleCount ).toBe( 1 );
    } );
} );


test( "WebGPU: a pass to the canvas without depth has no depth attachment and makes no canvas depth", () => {
    withWebGPUGlobals( () => {
        const device = createWebGPUDeviceStub( {}, undefined, false );
        device.beginRenderPass( COLOR_PASS() ).end();
        const [ descriptor ] = openedPasses( device );
        expect( descriptor.colorAttachments[0].view.texture ).toBe( device.context.getCurrentTexture() );
        expect( descriptor.depthStencilAttachment ).toBeUndefined();
        expect( madeTextures( device ) ).toEqual( [] );
    } );
} );


test( "WebGPU: a pass with only a depth target has no color attachment and draws into the given depth", () => {
    withWebGPUGlobals( () => {
        const device = createWebGPUDeviceStub();
        const depth = createDepthAttachment( device );
        device.beginRenderPass( DEPTH_PASS(), { depth_stencil: depth } ).end();
        const [ descriptor ] = openedPasses( device );
        expect( descriptor.colorAttachments ).toEqual( [] );
        expect( descriptor.depthStencilAttachment.view.texture ).toBe( depth.handle );
    } );
} );


test( "WebGPU: a pass that declares depth but gets only a color target throws instead of drawing into the canvas depth", () => {
    withWebGPUGlobals( () => {
        const device = createWebGPUDeviceStub();
        const texture = device.createTexture( { format: F.RGBA8, width: 8, height: 4, usage: { render_target: true } } );
        const pass = new RenderPass( { color: [ { format: F.RGBA8 } ], depth_stencil: { format: F.DEPTH24_STENCIL8 } } );
        expect( () => device.beginRenderPass( pass, { color: [ texture ] } ) )
            .toThrow( "the pass declares a depth attachment but no view was given" );
    } );
} );


test( "WebGPU: a pass resolves each color into the resolve target of the same index and leaves an undefined one unresolved", () => {
    withWebGPUGlobals( () => {
        const device = createWebGPUDeviceStub();
        const pass = new RenderPass( { color: [ { format: F.RGBA8 }, { format: F.RGBA8 } ], sample_count: 4 } );
        const msaa = () => device.createTexture( { format: F.RGBA8, width: 8, height: 4, sample_count: 4,
                                                   usage: { sampled: false, render_target: true } } );
        const resolve = device.createTexture( { format: F.RGBA8, width: 8, height: 4, usage: { render_target: true } } );
        device.beginRenderPass( pass, { color: [ msaa(), msaa() ], resolve: [ undefined, resolve ] } ).end();
        const [ { colorAttachments } ] = openedPasses( device );
        expect( colorAttachments[0].resolveTarget ).toBeUndefined();
        expect( colorAttachments[1].resolveTarget.texture ).toBe( resolve.handle );
    } );
} );


test( "WebGPU: the canvas depth and multisampled color are kept while the canvas size and the samples stay, and remade when one changes", () => {
    withWebGPUGlobals( () => {
        const device = createWebGPUDeviceStub();
        const attachments = () => {
            device.beginRenderPass( device.canvas_render_pass ).end();
            const descriptor = openedPasses( device ).at( -1 );
            return [ descriptor.colorAttachments[0].view.texture, descriptor.depthStencilAttachment.view.texture ];
        };
        const first = attachments();
        expect( attachments() ).toEqual( first );
        expect( madeTextures( device ) ).toHaveLength( 2 );

        for ( const [ width, height ] of [ [ 300, 400 ], [ 300, 200 ] ] ) {
            const before = madeTextures( device ).filter( t => !t.destroyed );
            Object.assign( device.canvas, { width, height } );
            const [ color, depth ] = attachments();
            expect( [ color.size, depth.size ] ).toEqual( [ [ width, height, 1 ], [ width, height, 1 ] ] );
            device.submit();
            expect( before.every( t => t.destroyed ) ).toBe( true );
        }

        // 1 サンプルのパスは色をキャンバスへ直に描くので、深度だけを作り直す
        const [ color ] = attachments();
        const single = new RenderPass( { color: [ { format: F.RGBA8 } ], depth_stencil: { format: F.DEPTH24_STENCIL8 } } );
        device.beginRenderPass( single ).end();
        expect( openedPasses( device ).at( -1 ).depthStencilAttachment.view.texture.sampleCount ).toBe( 1 );
        expect( color.destroyed ).toBe( false );

        const float_depth = new RenderPass( { color: [ { format: F.RGBA8 } ], depth_stencil: { format: F.DEPTH32F } } );
        device.beginRenderPass( float_depth ).end();
        expect( openedPasses( device ).at( -1 ).depthStencilAttachment.view.texture.format ).toBe( "depth32float" );
        expect( color.destroyed ).toBe( false );
    } );
} );


// 作り直す前の深度を参照するパスが未送信のまま残っていると、先に破棄すると送信が検証エラーになる
test( "WebGPU: a canvas depth remade before submit is destroyed only after the commands that use it are submitted", () => {
    withWebGPUGlobals( () => {
        const device = createWebGPUDeviceStub();
        device.beginRenderPass( device.canvas_render_pass ).end();
        const old = madeTextures( device ).filter( t => !t.destroyed );
        Object.assign( device.canvas, { width: 300, height: 200 } );
        device.beginRenderPass( device.canvas_render_pass ).end();
        expect( old.some( t => t.destroyed ) ).toBe( false );
        device.submit();
        expect( old.every( t => t.destroyed ) ).toBe( true );
    } );
} );


test( "WebGPU: canvasTextures wraps the canvas texture once per frame and gives the depth of the canvas passes", () => {
    withWebGPUGlobals( () => {
        const device = createWebGPUDeviceStub();
        const first = device.canvasTextures();
        expect( first.color.handle ).toBe( device.context.getCurrentTexture() );
        expect( [ first.color.width, first.color.height ] ).toEqual( [ 600, 400 ] );
        expect( device.canvasTextures().color ).toBe( first.color );

        device.beginRenderPass( device.canvas_render_pass ).end();
        expect( openedPasses( device )[0].depthStencilAttachment.view.texture ).toBe( first.depth.handle );

        device.context.present();
        const next = device.canvasTextures().color;
        expect( next ).not.toBe( first.color );
        expect( next.handle ).toBe( device.context.getCurrentTexture() );
        // キャンバスのテクスチャは破棄しない
        first.color.destroy();
        expect( first.color.handle.destroyed ).toBe( false );
    } );
} );


test.each( [
    // color,           depth,   expected color attachment,                             expected depth attachment
    [ [ 1, 0, 0, 1 ],   0.5,     { loadOp: "clear", clearValue: { r: 1, g: 0, b: 0, a: 1 } },
                                 { depthLoadOp: "clear", depthClearValue: 0.5, stencilLoadOp: "load", stencilStoreOp: "store" } ],
    [ [ 0, 0, 1, 0 ],   undefined, { loadOp: "clear", clearValue: { r: 0, g: 0, b: 1, a: 0 } },
                                 { depthLoadOp: "load", stencilLoadOp: "load", stencilStoreOp: "store" } ],
    [ undefined,        1,       { loadOp: "load" },
                                 { depthLoadOp: "clear", depthClearValue: 1, stencilLoadOp: "load", stencilStoreOp: "store" } ],
    [ undefined,        undefined, { loadOp: "load" },
                                 { depthLoadOp: "load", stencilLoadOp: "load", stencilStoreOp: "store" } ],
] )( "WebGPU: clearTargets of the canvas with color %j and depth %j opens and ends one pass that loads with %j and %j", ( color, depth, color_ops, depth_ops ) => {
    withWebGPUGlobals( () => {
        const device = createWebGPUDeviceStub();
        device.clearTargets( device.canvas_render_pass, undefined, color, depth );
        const passes = device.command_encoder.calls.filter( c => c[0] === "beginRenderPass" ).map( c => c[1] );
        expect( passes ).toHaveLength( 1 );
        expect( passes[0].calls ).toEqual( [ [ "end" ] ] );
        const { colorAttachments: [ attachment ], depthStencilAttachment } = passes[0].descriptor;
        expect( attachment ).toMatchObject( color_ops );
        expect( depthStencilAttachment ).toMatchObject( depth_ops );
        if ( color === undefined ) expect( attachment.clearValue ).toBeUndefined();
        // 消すためのパスはディスクリプタを変えない。次のパスは宣言どおりに読み込む
        expect( device.canvas_render_pass.color[0].load_op ).toBe( RenderPass.LoadOp.LOAD );
    } );
} );


test( "WebGPU: clearTargets on a pass without depth clears the color target and gives no depth attachment", () => {
    withWebGPUGlobals( () => {
        const device = createWebGPUDeviceStub();
        const texture = device.createTexture( { format: F.RGBA8, width: 8, height: 4, usage: { render_target: true } } );
        device.clearTargets( COLOR_PASS(), { color: [ texture ] }, [ 0, 0, 0, 1 ] );
        const [ descriptor ] = openedPasses( device );
        expect( descriptor.colorAttachments[0] ).toMatchObject( { view: { texture: texture.handle }, loadOp: "clear" } );
        expect( descriptor.depthStencilAttachment ).toBeUndefined();
    } );
} );


// 元のパスが DISCARD やステンシルの CLEAR を持っていても、消した内容は残し、深度を消さないときはステンシルも残す
test( "WebGPU: clearTargets stores what it clears and keeps the stencil instead of taking the store and stencil load operations of the pass", () => {
    withWebGPUGlobals( () => {
        const device = createWebGPUDeviceStub();
        const texture = device.createTexture( { format: F.RGBA8, width: 8, height: 4, usage: { render_target: true } } );
        const pass = new RenderPass( {
            color: [ { format: F.RGBA8, store_op: RenderPass.StoreOp.DISCARD } ],
            depth_stencil: { format: F.DEPTH24_STENCIL8, depth_store_op: RenderPass.StoreOp.DISCARD,
                             stencil_load_op: RenderPass.LoadOp.CLEAR, stencil_store_op: RenderPass.StoreOp.DISCARD },
        } );
        device.clearTargets( pass, { color: [ texture ], depth_stencil: createDepthAttachment( device ) }, [ 0, 0, 0, 1 ] );
        const [ descriptor ] = openedPasses( device );
        expect( descriptor.colorAttachments[0] ).toMatchObject( { loadOp: "clear", storeOp: "store" } );
        expect( descriptor.depthStencilAttachment ).toMatchObject( {
            depthLoadOp: "load", depthStoreOp: "store", stencilLoadOp: "load", stencilStoreOp: "store" } );
    } );
} );


/** ミップを 2 レベル持つ、描画先にもなる色のテクスチャ */
function mippedTarget( device )
{
    return device.createTexture( { format: F.RGBA8, width: 8, height: 4, mip_level_count: 2, usage: { render_target: true } } );
}


// 未送信のエンコーダが描いたテクスチャを別のエンコーダで先に送ると、描く前の内容からミップを作ってしまう
test( "WebGPU: the mipmaps of a texture that the pending encoder drew into wait for the open pass and go into the same encoder", () => {
    withWebGPUGlobals( () => {
        const device = createWebGPUDeviceStub();
        const texture = mippedTarget( device );
        device.beginRenderPass( COLOR_PASS(), { color: [ texture ] } ).end();
        const other = device.beginRenderPass( COLOR_PASS(), { color: [ device.createTexture( {
            format: F.RGBA8, width: 8, height: 4, usage: { render_target: true } } ) ] } );
        texture.generateMipmaps();
        expect( openedPasses( device ) ).toHaveLength( 2 );
        other.end();
        // 1 レベル分の生成のパスが、同じエンコーダの後ろに積まれる
        expect( openedPasses( device ) ).toHaveLength( 3 );
        expect( device.device.submitted ).toEqual( [] );
    } );
} );


// エンコーダで描いていない (キュー経由で書く) テクスチャは、別のエンコーダで先に送れば開いているパスからもミップが見える
test( "WebGPU: the mipmaps of a texture that no pending command wrote go into their own submitted encoder during an open pass", () => {
    withWebGPUGlobals( () => {
        const device = createWebGPUDeviceStub();
        const texture = mippedTarget( device );
        const pass = device.beginRenderPass( COLOR_PASS(), { color: [ device.createTexture( {
            format: F.RGBA8, width: 8, height: 4, usage: { render_target: true } } ) ] } );
        texture.generateMipmaps();
        expect( device.device.submitted ).toHaveLength( 1 );
        pass.end();
    } );
} );


test( "WebGPU: clearBuffer without an offset and a size clears the whole buffer", () => {
    withWebGPUGlobals( () => {
        const device = createWebGPUDeviceStub();
        const buffer = device.createBuffer( 64, GpuBuffer.Usage.STORAGE );
        device.clearBuffer( buffer );
        device.clearBuffer( buffer, 16, 32 );
        expect( device.command_encoder.calls ).toEqual( [ [ "clearBuffer", buffer.handle, 0, undefined ],
                                                          [ "clearBuffer", buffer.handle, 16, 32 ] ] );
    } );
} );


test( "WebGPU: submit with nothing recorded sends nothing", () => {
    const device = createWebGPUDeviceStub();
    device.submit();
    expect( device.device.submitted ).toEqual( [] );
} );


test( "WebGPU: submit throws while uniform allocations are not flushed, and sends the commands once they are", () => {
    withWebGPUGlobals( () => {
        const device = createWebGPUDeviceStub();
        device.clearBuffer( device.createBuffer( 64, GpuBuffer.Usage.STORAGE ) );
        device.dynamic_buffers.alloc( 16 );
        expect( () => device.submit() ).toThrow( "1 uniform allocation(s) were not flushed before submit" );
        expect( device.device.submitted ).toEqual( [] );

        device.dynamic_buffers.flush();
        device.submit();
        expect( device.device.submitted ).toHaveLength( 1 );
        expect( device.device.submitted[0].commands.map( c => c[0] ) ).toEqual( [ "clearBuffer" ] );
    } );
} );


test( "WebGPU: lost turns true when the device is lost even before a listener is set", async () => {
    const device = createWebGPUDeviceStub( {}, Promise.resolve( { reason: "destroyed", message: "test" } ) );
    await flushMicrotasks();
    expect( device.lost ).toBe( true );
} );


test( "WebGPU: dispose destroys the canvas depth and multisampled color that the canvas passes made", () => {
    withWebGPUGlobals( () => {
        const device = createWebGPUDeviceStub();
        device.beginRenderPass( device.canvas_render_pass ).end();
        const made = madeTextures( device );
        expect( made ).toHaveLength( 2 );
        device.dispose();
        expect( made.map( t => t.destroyed ) ).toEqual( [ true, true ] );
    } );
} );


// 複数の色のアタッチメントへ描くパスでは、パイプラインが書く数に drawBuffers を合わせ、閉じたら先頭だけへ戻す

const MRT_PASS = () => new RenderPass( { color: [ { format: F.RGBA8 }, { format: F.RGBA8 } ] } );


function mrtPipeline( device, pass, color_outputs )
{
    return device.createPipeline( { ...checkedOption(), pass, color_outputs } );
}


function drawBuffersAfter( { pass = MRT_PASS(), targets, outputs } )
{
    const { stub, device } = createDevice();
    const usage = { render_target: true };
    const resolved = targets ?? { color: pass.color.map( () => device.createTexture( { format: F.RGBA8, width: 8, height: 4, usage } ) ) };
    const pipelines = outputs.map( n => mrtPipeline( device, pass, n ) );
    // 先に作らせて、パスの中の呼び出しだけを見る
    if ( resolved.color !== undefined ) device.framebufferFor( resolved );

    stub.clear();
    const encoder = device.beginRenderPass( pass, resolved );
    for ( const pipeline of pipelines ) {
        encoder.setPipeline( pipeline );
        encoder.draw( 3 );
    }
    encoder.end();
    const gl = stub.gl;
    const name = v => v - gl.COLOR_ATTACHMENT0;
    return stub.of( "drawBuffers" ).map( c => c.args[0].map( name ) );
}


test.each( [
    // color_outputs of each pipeline, drawBuffers calls (attachment indices)
    [ [ 1 ],             [ [ 0 ] ] ],
    [ [ undefined ],     [ [ 0, 1 ], [ 0 ] ] ],
    [ [ 2 ],             [ [ 0, 1 ], [ 0 ] ] ],
    [ [ 1, undefined ],  [ [ 0 ], [ 0, 1 ], [ 0 ] ] ],
    [ [ 2, 2, 1, 1 ],    [ [ 0, 1 ], [ 0 ] ] ],
    [ [ 3 ],             [ [ 0, 1 ], [ 0 ] ] ],
] )( "WebGL2: pipelines writing %j colors into two attachments call drawBuffers %j and leave [0] after end", ( outputs, expected ) => {
    expect( drawBuffersAfter( { outputs } ) ).toEqual( expected );
} );


// GL の既定は先頭だけ (OpenGL ES 3.0 4.2.1)。パスを閉じた後と同じなので、パスの外の描画は先頭だけへ書く
test( "WebGL2: creating a framebuffer with two color attachments leaves drawBuffers at the GL default", () => {
    const { stub, device } = createDevice();
    const usage = { render_target: true };
    device.framebufferFor( { color: [ 0, 1 ].map( () => device.createTexture( { format: F.RGBA8, width: 8, height: 4, usage } ) ) } );

    expect( stub.of( "drawBuffers" ) ).toEqual( [] );
} );


test( "WebGL2: a pass with one color attachment or the default framebuffer never calls drawBuffers", () => {
    expect( drawBuffersAfter( { pass: COLOR_PASS(), outputs: [ undefined, 1 ] } ) ).toEqual( [] );
    expect( drawBuffersAfter( { pass: MRT_PASS(), targets: {}, outputs: [ 1, undefined ] } ) ).toEqual( [] );
} );


test( "WebGL2: drawBuffers is called while the pass framebuffer is bound", () => {
    const { stub, device } = createDevice();
    const gl = stub.gl;
    const usage = { render_target: true };
    const targets = { color: [ 0, 1 ].map( () => device.createTexture( { format: F.RGBA8, width: 8, height: 4, usage } ) ) };
    const framebuffer = device.framebufferFor( targets );
    const pipeline = mrtPipeline( device, MRT_PASS(), undefined );

    stub.clear();
    const encoder = device.beginRenderPass( MRT_PASS(), targets );
    encoder.setPipeline( pipeline );
    encoder.end();
    const names = stub.names();
    const binds = stub.of( "bindFramebuffer" ).map( c => c.args[1] );
    expect( binds ).toEqual( [ framebuffer, null ] );
    expect( names.indexOf( "drawBuffers" ) ).toBeGreaterThan( names.indexOf( "bindFramebuffer" ) );
    expect( names.lastIndexOf( "drawBuffers" ) ).toBeLessThan( names.lastIndexOf( "bindFramebuffer" ) );
} );


// ディザ。GL の DITHER の初期値は有効 (OpenGL ES 3.0)。パスの既定も有効なので、既定のパスは DITHER を触らない

test( "the dither of a pass defaults to true and survives with()", () => {
    expect( COLOR_PASS().dither ).toBe( true );
    const off = new RenderPass( { color: [ { format: F.RGBA8 } ], dither: false } );
    expect( off.dither ).toBe( false );
    expect( off.with( {} ).dither ).toBe( false );
    expect( off.with( { dither: true } ).dither ).toBe( true );
    expect( off.key ).toBe( COLOR_PASS().key );
} );


test( "WebGL2: opening a pass switches DITHER only when it differs, before the clear", () => {
    const { stub, device } = createDevice();
    const gl = stub.gl;
    const clearing = dither => new RenderPass( { color: [ { format: F.RGBA8, load_op: RenderPass.LoadOp.CLEAR } ], dither } );
    const dithers = () => stub.calls.filter( c => ( c.name === "enable" || c.name === "disable" ) && c.args[0] === gl.DITHER )
                                    .map( c => c.name );

    stub.clear();
    device.beginRenderPass( clearing( true ) ).end();
    expect( dithers() ).toEqual( [] );

    stub.clear();
    device.beginRenderPass( clearing( false ) ).end();
    device.beginRenderPass( clearing( false ) ).end();
    expect( dithers() ).toEqual( [ "disable" ] );
    const names = stub.names();
    expect( names.indexOf( "disable" ) ).toBeLessThan( names.indexOf( "clear" ) );

    // パスを開くたびにステートキャッシュを捨てても、ディザの記録は残る
    stub.clear();
    device.invalidateStateTracking();
    device.beginRenderPass( clearing( false ) ).end();
    device.beginRenderPass( clearing( true ) ).end();
    expect( dithers() ).toEqual( [ "enable" ] );
} );


test( "WebGL2: clearTargets switches DITHER to the pass before the clear", () => {
    const { stub, device } = createDevice();
    const gl = stub.gl;
    stub.clear();
    device.clearTargets( new RenderPass( { color: [ { format: F.RGBA8 } ], dither: false } ), {}, [ 0, 0, 0, 1 ] );
    const names = stub.names();
    expect( stub.of( "disable" ).map( c => c.args[0] ) ).toEqual( [ gl.DITHER ] );
    expect( names.indexOf( "disable" ) ).toBeLessThan( names.indexOf( "clear" ) );
} );


test( "WebGL2: clearTargets with neither a color nor a depth value does not call gl.clear", () => {
    const { stub, device } = createDevice();
    stub.clear();
    device.clearTargets( COLOR_PASS() );
    expect( stub.of( "clear" ) ).toHaveLength( 0 );
} );


test( "WebGL2: destroying a uniform buffer forgets the binding point that holds it", () => {
    const { device } = createDevice();
    const buffer = device.createBuffer( 64, GpuBuffer.Usage.UNIFORM );
    const other  = device.createBuffer( 64, GpuBuffer.Usage.UNIFORM );
    device.uniform_block_bindings.bind( 2, buffer.handle );
    device.uniform_block_bindings.bind( 3, other.handle );

    buffer.destroy();
    expect( device.uniform_block_bindings.boundAt( 2 ) ).toBeNull();
    expect( device.uniform_block_bindings.boundAt( 3 ) ).toBe( other.handle );
} );


test( "WebGL2: dispose releases the texture binder of the context", () => {
    const { stub, device } = createDevice();
    const binder = device.texture_binder;
    expect( WebGL2TextureBinder.of( stub.gl ) ).toBe( binder );
    device.dispose();
    expect( WebGL2TextureBinder.of( stub.gl ) ).not.toBe( binder );
} );


// 非同期に起きるエラーと喪失の受け手 (Device.setListener)、GPU が応答しているかの検査

/** 呼ばれた順に `[ "lost" | "error", 文 ]` を集める受け手 */
function recordingListener()
{
    const calls = [];
    return {
        calls,
        onLost:  detail => { calls.push( [ "lost", detail ] ); },
        onError: message => { calls.push( [ "error", message ] ); },
    };
}


/** 呼ばれた順に `[ 文, エラーの種類 ]` を集める受け手 */
function kindListener()
{
    const calls = [];
    return { calls, onLost: () => {}, onError: ( message, kind ) => { calls.push( [ message, kind ] ); } };
}


/** 偽の GPUDevice が `uncapturederror` の受け手へエラーを届ける。既定は検証のエラー */
function raiseGpuError( device, message, ErrorClass = GPUValidationError )
{
    device.device.raiseUncapturedError( message, ErrorClass );
}


describe( "GPU errors reach the listener once per first line", () => {

    afterEach( () => { jest.restoreAllMocks(); } );

    test( "the same message twice is passed once", () => {
        const device = createWebGPUDeviceStub();
        const listener = recordingListener();
        device.setListener( listener );

        raiseGpuError( device, "Invalid CommandBuffer.\n - While calling submit" );
        raiseGpuError( device, "Invalid CommandBuffer.\n - While calling submit" );
        expect( listener.calls ).toEqual( [ [ "error", "Invalid CommandBuffer.\n - While calling submit" ] ] );
    } );

    test( "messages that differ only after the first line are passed once", () => {
        const device = createWebGPUDeviceStub();
        const listener = recordingListener();
        device.setListener( listener );

        raiseGpuError( device, "Invalid BindGroup.\n - label: \"a\"" );
        raiseGpuError( device, "Invalid BindGroup.\n - label: \"b\"" );
        expect( listener.calls ).toEqual( [ [ "error", "Invalid BindGroup.\n - label: \"a\"" ] ] );
    } );

    test( "messages with different first lines are passed each", () => {
        const device = createWebGPUDeviceStub();
        const listener = recordingListener();
        device.setListener( listener );

        raiseGpuError( device, "Invalid BindGroup." );
        raiseGpuError( device, "Invalid CommandBuffer." );
        expect( listener.calls ).toEqual( [ [ "error", "Invalid BindGroup." ], [ "error", "Invalid CommandBuffer." ] ] );
    } );

    test( "the 65th kind is replaced by one notice that further errors are not reported, and later kinds are dropped", () => {
        const device = createWebGPUDeviceStub();
        const listener = recordingListener();
        device.setListener( listener );

        for ( let i = 1; i <= 66; ++i ) {
            raiseGpuError( device, `error kind ${i}` );
        }
        expect( listener.calls.length ).toBe( 65 );
        expect( listener.calls[63] ).toEqual( [ "error", "error kind 64" ] );
        expect( listener.calls[64] ).toEqual( [ "error", "further GPU errors are not reported" ] );
    } );

    test( "the listener receives the kind of each WebGPU error class", () => {
        const device = createWebGPUDeviceStub();
        const listener = kindListener();
        device.setListener( listener );

        raiseGpuError( device, "Out of memory.", GPUOutOfMemoryError );
        raiseGpuError( device, "Invalid CommandBuffer.", GPUValidationError );
        raiseGpuError( device, "Internal error.", GPUInternalError );
        expect( listener.calls ).toEqual( [
            [ "Out of memory.", "out_of_memory" ],
            [ "Invalid CommandBuffer.", "validation" ],
            [ "Internal error.", "internal" ],
        ] );
    } );

    test( "an out-of-memory error after 64 kinds of validation errors still reaches the listener", () => {
        const device = createWebGPUDeviceStub();
        const listener = kindListener();
        device.setListener( listener );

        for ( let i = 1; i <= 65; ++i ) {
            raiseGpuError( device, `validation error kind ${i}` );
        }
        raiseGpuError( device, "Out of memory.", GPUOutOfMemoryError );
        expect( listener.calls.slice( 64 ) ).toEqual( [
            [ "further GPU errors are not reported", "validation" ],
            [ "Out of memory.", "out_of_memory" ],
        ] );
    } );

    test( "without a listener the error goes to console.error once", () => {
        const error_spy = jest.spyOn( console, "error" ).mockImplementation( () => {} );
        const device = createWebGPUDeviceStub();

        raiseGpuError( device, "Invalid CommandBuffer." );
        raiseGpuError( device, "Invalid CommandBuffer." );
        expect( error_spy.mock.calls ).toEqual( [ [ "mapray: GPU error:", "Invalid CommandBuffer." ] ] );
    } );

    test( "an onuncapturederror assigned by the user does not stop the errors reaching the listener", () => {
        const device = createWebGPUDeviceStub();
        const listener = recordingListener();
        device.setListener( listener );
        const user_errors = [];
        device.device.onuncapturederror = event => { user_errors.push( event.error.message ); };

        raiseGpuError( device, "Invalid CommandBuffer." );
        expect( listener.calls ).toEqual( [ [ "error", "Invalid CommandBuffer." ] ] );
        expect( user_errors ).toEqual( [ "Invalid CommandBuffer." ] );
    } );

    test( "after dispose() errors are not passed to the listener", () => {
        const device = createWebGPUDeviceStub();
        const listener = recordingListener();
        device.setListener( listener );

        device.dispose();
        raiseGpuError( device, "Invalid CommandBuffer." );
        expect( listener.calls ).toEqual( [] );
    } );

} );


describe( "device loss reaches the listener", () => {

    test( "WebGL2: webglcontextlost is passed with webglcontextlost as the detail when the event has no status message", () => {
        const device = createCanvasDeviceStub( createGLStub().gl );
        const listener = recordingListener();
        device.setListener( listener );

        device.canvas.dispatchEvent( new Event( "webglcontextlost" ) );
        expect( listener.calls ).toEqual( [ [ "lost", "webglcontextlost" ] ] );
    } );

    test( "WebGL2: webglcontextlost with a status message passes the message as the detail", () => {
        const device = createCanvasDeviceStub( createGLStub().gl );
        const listener = recordingListener();
        device.setListener( listener );

        const event = new Event( "webglcontextlost" );
        event.statusMessage = "GPU process exited";
        device.canvas.dispatchEvent( event );
        expect( listener.calls ).toEqual( [ [ "lost", "GPU process exited" ] ] );
    } );

    test( "WebGL2: a device without a listener does not touch the canvas events, and the first listener watches once", () => {
        const stub = createGLStub();
        const canvas = { width: 8, height: 4, getContext: () => stub.gl,
                         addEventListener: jest.fn(), removeEventListener: jest.fn() };
        const device = WebGL2Device.create( canvas );
        expect( canvas.addEventListener ).not.toHaveBeenCalled();

        device.setListener( recordingListener() );
        device.setListener( recordingListener() );
        expect( canvas.addEventListener.mock.calls.map( call => call[0] ) ).toEqual( [ "webglcontextlost" ] );
    } );

    test( "WebGL2: dispose() removes the webglcontextlost handler it added", () => {
        const device = createCanvasDeviceStub( createGLStub().gl );
        const add = jest.spyOn( device.canvas, "addEventListener" );
        const remove = jest.spyOn( device.canvas, "removeEventListener" );
        const listener = recordingListener();
        device.setListener( listener );

        device.dispose();
        expect( remove.mock.calls ).toEqual( [ [ "webglcontextlost", add.mock.calls[0][1] ] ] );
        device.canvas.dispatchEvent( new Event( "webglcontextlost" ) );
        expect( listener.calls ).toEqual( [] );
    } );

    test( "WebGPU: a loss resolved before setListener is still passed", async () => {
        const device = createWebGPUDeviceStub( {}, Promise.resolve( { reason: "unknown", message: "GPU hung" } ) );
        await flushMicrotasks();
        const listener = recordingListener();
        device.setListener( listener );

        await flushMicrotasks();
        expect( listener.calls ).toEqual( [ [ "lost", "WebGPU device lost (unknown): GPU hung" ] ] );
    } );

    test( "WebGPU: a loss after dispose() is not passed", async () => {
        const lost = createDeferred();
        const device = createWebGPUDeviceStub( {}, lost.promise );
        const listener = recordingListener();
        device.setListener( listener );

        device.dispose();
        lost.resolve( { reason: "destroyed", message: "" } );
        await flushMicrotasks();
        expect( listener.calls ).toEqual( [] );
    } );

    test( "WebGL2: lost follows isContextLost() of the context", () => {
        const stub = createGLStub();
        const device = createCanvasDeviceStub( stub.gl );
        stub.gl.isContextLost = () => false;
        expect( device.lost ).toBe( false );
        stub.gl.isContextLost = () => true;
        expect( device.lost ).toBe( true );
    } );

    test( "WebGPU: lost turns true once GPUDevice.lost resolves", async () => {
        const lost = createDeferred();
        const device = createWebGPUDeviceStub( {}, lost.promise );
        device.setListener( recordingListener() );
        await flushMicrotasks();
        expect( device.lost ).toBe( false );

        lost.resolve( { reason: "unknown", message: "GPU hung" } );
        await flushMicrotasks();
        expect( device.lost ).toBe( true );
    } );

} );


describe( "detectUnresponsive", () => {

    /** `MAX_TEXTURE_SIZE` と `isContextLost()` の答えを、デバイスを作った後に変えられる GL スタブ */
    function createProbedDevice( { max_texture_size, context_lost } )
    {
        const stub = createGLStub();
        const device = createCanvasDeviceStub( stub.gl );
        const getParameter = stub.gl.getParameter;
        stub.gl.getParameter = pname => pname === stub.gl.MAX_TEXTURE_SIZE ? max_texture_size : getParameter( pname );
        stub.gl.isContextLost = () => context_lost;
        return device;
    }

    test( "WebGL2: a working context answers null", () => {
        expect( createProbedDevice( { max_texture_size: 16384, context_lost: false } ).detectUnresponsive() ).toBeNull();
    } );

    test( "WebGL2: MAX_TEXTURE_SIZE read as 0 after creation without a lost context is unresponsive", () => {
        expect( createProbedDevice( { max_texture_size: 0, context_lost: false } ).detectUnresponsive() )
            .toBe( "MAX_TEXTURE_SIZE is 0 while isContextLost() is false" );
    } );

    test( "WebGL2: a lost context answers null", () => {
        expect( createProbedDevice( { max_texture_size: 0, context_lost: true } ).detectUnresponsive() ).toBeNull();
    } );

    test( "WebGPU answers null", () => {
        expect( createWebGPUDeviceStub().detectUnresponsive() ).toBeNull();
    } );

} );


class TestDevice extends Device {

    constructor( events )
    {
        super( document.createElement( "canvas" ) );
        this.events = events;
    }


    get timings() { return { dispose() {} }; }


    createTexture()
    {
        return { writeData() {}, destroy: () => this.events.push( "texture" ) };
    }


    _dispose()
    {
        this.events.push( "backend" );
    }

}


test( "a device destroys each cached fallback texture before disposing the backend", () => {
    const events = [];
    const device = new TestDevice( events );
    device.fallbackTexture( BindGroupLayout.Fallback.WHITE );
    device.fallbackTexture( BindGroupLayout.Fallback.BLACK );
    device.fallbackTexture( BindGroupLayout.Fallback.WHITE );

    device.dispose();

    expect( events ).toEqual( [ "texture", "texture", "backend" ] );
} );


// requestDevice の後で失敗すると、取得した GPUDevice を誰も破棄しない
test( "WebGPUDevice.create destroys the device it got when the canvas gives no WebGPU context", async () => {
    const gpu_device = { destroy: jest.fn() };
    const adapter = { features: new Set(), limits: {}, requestDevice: async () => gpu_device };
    const supported = jest.spyOn( WebGPUDevice, "isSupported" ).mockReturnValue( true );
    const request = jest.spyOn( WebGPUDevice, "requestAdapter" ).mockResolvedValue( adapter );
    try {
        await expect( WebGPUDevice.create( { getContext: () => null } ) ).rejects.toThrow( "Failed to get a WebGPU canvas context." );
        expect( gpu_device.destroy ).toHaveBeenCalledTimes( 1 );
    }
    finally {
        supported.mockRestore();
        request.mockRestore();
    }
} );
