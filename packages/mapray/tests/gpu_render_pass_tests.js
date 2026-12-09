import { BindGroupLayout, GpuBuffer, RenderPass, RenderPassEncoder, RenderPipeline, RenderState,
         SamplerState, TextureFormat } from "../dist/es/gpu/index";
import { WebGPURenderPass, WebGPURenderPassEncoder } from "../dist/es/gpu/webgpu/index";
import { WebGL2Device, WebGL2RenderPass, WebGL2RenderState, WebGL2Framebuffers,
         WebGL2RenderPassEncoder } from "../dist/es/gpu/webgl2/index";
import { createGLStub } from "./mocks/webgl2-stub.cjs";

const F = TextureFormat.Format;
const LOAD = RenderPass.LoadOp;
const STORE = RenderPass.StoreOp;


function fakeGL()
{
    const names = [
        "FRAMEBUFFER", "COLOR_BUFFER_BIT", "DEPTH_BUFFER_BIT", "STENCIL_BUFFER_BIT",
        "COLOR_ATTACHMENT0", "DEPTH_ATTACHMENT", "STENCIL_ATTACHMENT", "DEPTH_STENCIL_ATTACHMENT",
        "COLOR", "DEPTH", "STENCIL", "READ_FRAMEBUFFER", "DRAW_FRAMEBUFFER", "NEAREST",
        "SCISSOR_TEST", "UNSIGNED_SHORT",
    ];
    const gl = { calls: [] };
    // クリアのビットは論理和を取るので 2 の冪にする
    gl.COLOR_BUFFER_BIT = 0x4000;
    gl.DEPTH_BUFFER_BIT = 0x0100;
    gl.STENCIL_BUFFER_BIT = 0x0400;
    names.filter( n => !n.endsWith( "_BIT" ) ).forEach( ( name, i ) => { gl[name] = 5000 + i; } );
    for ( const fn of [ "bindFramebuffer", "colorMask", "clearColor", "depthMask", "clearDepth",
                        "stencilMask", "clearStencil", "clear", "invalidateFramebuffer",
                        "blitFramebuffer", "readBuffer", "viewport", "enable", "disable",
                        "scissor", "vertexAttribDivisor" ] ) {
        gl[fn] = ( ...args ) => gl.calls.push( [ fn, ...args ] );
    }
    // FBO を生成する入口は READ / DRAW を読む。既定のフレームバッファがバインドされている
    gl.getParameter = () => null;
    gl.name = value => names.find( n => gl[n] === value ) ?? value;
    return gl;
}


function callOf( gl, fn )
{
    return gl.calls.find( c => c[0] === fn );
}


function indexOfCall( gl, fn )
{
    return gl.calls.findIndex( c => c[0] === fn );
}


const COLOR_ONLY = () => new RenderPass( { color: [ { format: F.RGBA8 } ] } );


test( "the defaults are LOAD / STORE with a black clear color and a clear depth of 1.0", () => {
    const pass = new RenderPass( {
        color: [ { format: F.RGBA8 } ],
        depth_stencil: { format: F.DEPTH24 },
    } );

    expect( pass.color[0].load_op ).toBe( LOAD.LOAD );
    expect( pass.color[0].store_op ).toBe( STORE.STORE );
    expect( pass.color[0].clear_value ).toEqual( [ 0, 0, 0, 1 ] );
    expect( pass.depth_stencil.depth_load_op ).toBe( LOAD.LOAD );
    expect( pass.depth_stencil.depth_clear_value ).toBe( 1 );
    expect( pass.clears_depth ).toBe( false );
} );


test( "the format decides whether the pass has a stencil", () => {
    const depth_only = new RenderPass( { depth_stencil: { format: F.DEPTH24 } } );
    expect( depth_only.depth_stencil.has_stencil ).toBe( false );

    const with_stencil = new RenderPass( { depth_stencil: { format: F.DEPTH24_STENCIL8 } } );
    expect( with_stencil.depth_stencil.has_stencil ).toBe( true );
} );


test( "the key depends only on the formats and the sample count", () => {
    // loadOp を変えてもパイプラインの互換性は変わらない
    const a = new RenderPass( { color: [ { format: F.RGBA8, load_op: LOAD.CLEAR } ],
                                depth_stencil: { format: F.DEPTH24 } } );
    const b = new RenderPass( { color: [ { format: F.RGBA8, load_op: LOAD.LOAD } ],
                                depth_stencil: { format: F.DEPTH24 } } );
    expect( a.key ).toBe( b.key );

    const c = new RenderPass( { color: [ { format: F.RGBA16F } ], depth_stencil: { format: F.DEPTH24 } } );
    expect( a.key ).not.toBe( c.key );

    const d = a.with( { sample_count: 4 } );
    expect( a.key ).not.toBe( d.key );
} );


test( "a pass without a depth attachment has no depth format and does not clear depth", () => {
    const pass = COLOR_ONLY();
    expect( pass.depth_format ).toBeNull();
    expect( pass.clears_depth ).toBe( false );
} );


test( "a pass without any attachment throws", () => {
    expect( () => new RenderPass( {} ) ).toThrow( new RegExp( "at least one attachment" ) );
} );


// ディスクリプタは描画先の実際のサンプル数を持つ。WebGL2 は読まないので 2 も正当な描画先で、
// WebGPU が保証する 1 と 4 への制限は WebGPURenderPipeline が課す。
test( "the pass keeps the sample count of its render targets as given", () => {
    expect( new RenderPass( { color: [ { format: F.RGBA8 } ], sample_count: 2 } ).sample_count ).toBe( 2 );
    expect( new RenderPass( { color: [ { format: F.RGBA8 } ], sample_count: 4 } ).sample_count ).toBe( 4 );
    expect( () => new RenderPass( { color: [ { format: F.RGBA8 } ], sample_count: 0 } ) )
        .toThrow( new RegExp( "invalid sample count" ) );
} );


test( "WebGPU: loadOp / storeOp and the clear values map to the descriptor", () => {
    const pass = new RenderPass( {
        color: [ { format: F.RGBA8, load_op: LOAD.CLEAR, clear_value: [ 0.25, 0.5, 0.75, 1 ] } ],
        depth_stencil: { format: F.DEPTH24_STENCIL8, depth_load_op: LOAD.CLEAR,
                         stencil_load_op: LOAD.CLEAR, stencil_clear_value: 3,
                         depth_store_op: STORE.DISCARD },
    } );
    const d = WebGPURenderPass.toDescriptor( pass, { color: [ "c" ], depth_stencil: "d" } );

    expect( d.colorAttachments[0] ).toEqual( {
        view: "c", loadOp: "clear", storeOp: "store", clearValue: { r: 0.25, g: 0.5, b: 0.75, a: 1 },
    } );
    expect( d.depthStencilAttachment ).toEqual( {
        view: "d", depthLoadOp: "clear", depthStoreOp: "discard", depthClearValue: 1,
        stencilLoadOp: "clear", stencilStoreOp: "store", stencilClearValue: 3,
    } );
} );


test( "WebGPU: a depth-only format gets no stencil operations", () => {
    // depth24plus に stencilLoadOp を付けると検証で弾かれる
    const pass = new RenderPass( { depth_stencil: { format: F.DEPTH24, depth_load_op: LOAD.CLEAR } } );
    const d = WebGPURenderPass.toDescriptor( pass, { color: [], depth_stencil: "d" } );

    expect( d.depthStencilAttachment.stencilLoadOp ).toBeUndefined();
    expect( d.depthStencilAttachment.stencilStoreOp ).toBeUndefined();
} );


test( "WebGPU: LOAD gets no clear value", () => {
    const d = WebGPURenderPass.toDescriptor( COLOR_ONLY(), { color: [ "c" ] } );
    expect( d.colorAttachments[0].clearValue ).toBeUndefined();
    expect( d.colorAttachments[0].loadOp ).toBe( "load" );
} );


test( "WebGPU: a wrong number of render targets throws", () => {
    expect( () => WebGPURenderPass.toDescriptor( COLOR_ONLY(), { color: [] } ) )
        .toThrow( new RegExp( "color attachment" ) );
    expect( () => WebGPURenderPass.toDescriptor(
        new RenderPass( { depth_stencil: { format: F.DEPTH24 } } ), { color: [] } ) )
        .toThrow( new RegExp( "no view was given" ) );
} );


test( "WebGPU: a multisampled attachment gets its resolve target", () => {
    const d = WebGPURenderPass.toDescriptor( COLOR_ONLY(), { color: [ "c" ], resolve: [ "r" ] } );
    expect( d.colorAttachments[0].resolveTarget ).toBe( "r" );
} );


test( "WebGL2: the write masks are opened before the clear", () => {
    // 深度マスクが閉じていると深度クリアは効かない
    const gl = fakeGL();
    const pass = new RenderPass( {
        color: [ { format: F.RGBA8, load_op: LOAD.CLEAR, clear_value: [ 1, 0, 0, 1 ] } ],
        depth_stencil: { format: F.DEPTH24_STENCIL8, depth_load_op: LOAD.CLEAR, stencil_load_op: LOAD.CLEAR },
    } );
    new WebGL2RenderPass( gl, new WebGL2Framebuffers( gl ) ).begin( pass, null );

    expect( callOf( gl, "colorMask" ) ).toEqual( [ "colorMask", true, true, true, true ] );
    expect( callOf( gl, "depthMask" ) ).toEqual( [ "depthMask", true ] );
    expect( callOf( gl, "stencilMask" ) ).toEqual( [ "stencilMask", 0xff ] );
    expect( callOf( gl, "clearColor" ) ).toEqual( [ "clearColor", 1, 0, 0, 1 ] );
    expect( callOf( gl, "clear" )[1] )
        .toBe( gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT | gl.STENCIL_BUFFER_BIT );
} );


test( "WebGL2: a LOAD attachment is not cleared", () => {
    // 色だけクリアして深度を残す = 既存の地表透過の経路
    const gl = fakeGL();
    const pass = new RenderPass( {
        color: [ { format: F.RGBA8, load_op: LOAD.CLEAR } ],
        depth_stencil: { format: F.DEPTH24, depth_load_op: LOAD.LOAD },
    } );
    new WebGL2RenderPass( gl, new WebGL2Framebuffers( gl ) ).begin( pass, null );

    expect( callOf( gl, "clear" )[1] ).toBe( gl.COLOR_BUFFER_BIT );
    expect( callOf( gl, "depthMask" ) ).toBeUndefined();
} );


test( "WebGL2: clear is not called when every attachment is LOAD", () => {
    const gl = fakeGL();
    new WebGL2RenderPass( gl, new WebGL2Framebuffers( gl ) ).begin( COLOR_ONLY(), null );
    expect( callOf( gl, "clear" ) ).toBeUndefined();
    expect( callOf( gl, "bindFramebuffer" ) ).toEqual( [ "bindFramebuffer", gl.FRAMEBUFFER, null ] );
} );


test( "WebGL2: beginning a pass invalidates the render state cache even without a clear", () => {
    // 生の `gl` で状態を触った箇所があるとステートキャッシュが実際の GL とずれ、次に
    // エンコーダが同じ状態を当てようとして「もう当たっている」と判断して飛ばす。
    // クリアの有無によらずパスの境界で捨てる (実例: 星が比較(明)を当てた後に
    // 生の gl でα合成へ戻し、太陽が比較(明)を飛ばしてα合成で描かれた)
    const gl = fakeGL();
    let invalidated = 0;
    let forgotten = 0;
    const state = {
        invalidate: () => { ++invalidated; }, forgetOutsidePass: () => { ++forgotten; },
        applyDither: () => {}, restoreScissor: () => {},
    };

    const pass = new RenderPass( { color: [ { format: F.RGBA8, load_op: LOAD.CLEAR } ] } );
    new WebGL2RenderPass( gl, new WebGL2Framebuffers( gl ) ).begin( pass, null, state );
    expect( [ invalidated, forgotten ] ).toEqual( [ 1, 1 ] );

    new WebGL2RenderPass( gl, new WebGL2Framebuffers( gl ) ).begin( COLOR_ONLY(), null, state );
    expect( [ invalidated, forgotten ] ).toEqual( [ 2, 2 ] );   // クリアしなくても捨てる
} );


test( "WebGL2: a DISCARD attachment is invalidated", () => {
    const gl = fakeGL();
    const pass = new RenderPass( {
        color: [ { format: F.RGBA8, store_op: STORE.DISCARD } ],
        depth_stencil: { format: F.DEPTH24_STENCIL8, depth_store_op: STORE.DISCARD, stencil_store_op: STORE.DISCARD },
    } );

    const rp1 = new WebGL2RenderPass( gl, new WebGL2Framebuffers( gl ) );
    rp1.begin( pass, "fbo" );
    rp1.end( pass, "fbo" );
    expect( callOf( gl, "invalidateFramebuffer" ) )
        .toEqual( [ "invalidateFramebuffer", gl.FRAMEBUFFER, [ gl.COLOR_ATTACHMENT0, gl.DEPTH_STENCIL_ATTACHMENT ] ] );
} );


test( "WebGL2: the default framebuffer is invalidated with COLOR / DEPTH instead of the attachment enums", () => {
    const gl = fakeGL();
    const pass = new RenderPass( {
        color: [ { format: F.RGBA8, store_op: STORE.DISCARD } ],
        depth_stencil: { format: F.DEPTH24, depth_store_op: STORE.DISCARD },
    } );

    const rp2 = new WebGL2RenderPass( gl, new WebGL2Framebuffers( gl ) );
    rp2.begin( pass, null );
    rp2.end( pass, null );
    expect( callOf( gl, "invalidateFramebuffer" )[2] ).toEqual( [ gl.COLOR, gl.DEPTH ] );
} );


test( "WebGL2: a pass that keeps the depth and discards only the stencil invalidates only the stencil attachment", () => {
    const gl = fakeGL();
    const pass = new RenderPass( {
        depth_stencil: { format: F.DEPTH24_STENCIL8, stencil_store_op: STORE.DISCARD },
    } );

    const rp = new WebGL2RenderPass( gl, new WebGL2Framebuffers( gl ) );
    rp.begin( pass, "fbo" );
    rp.end( pass, "fbo" );
    expect( callOf( gl, "invalidateFramebuffer" ) )
        .toEqual( [ "invalidateFramebuffer", gl.FRAMEBUFFER, [ gl.STENCIL_ATTACHMENT ] ] );
} );


test( "WebGL2: STORE alone does not invalidate", () => {
    const gl = fakeGL();
    const rp3 = new WebGL2RenderPass( gl, new WebGL2Framebuffers( gl ) );
    rp3.begin( COLOR_ONLY(), "fbo" );
    rp3.end( COLOR_ONLY(), "fbo" );
    expect( callOf( gl, "invalidateFramebuffer" ) ).toBeUndefined();
} );


// マルチサンプルの解決は WebGPU では `resolveTarget` 1 つで済むが、WebGL2 では
// `blitFramebuffer` になる。捨てる前にコピーしないと、捨てたサンプルから解決してしまう。
const RESOLVE = ( index = 0 ) => (
    { color_index: index, framebuffer: "resolve_fbo", width: 8, height: 4 } );


test( "WebGL2: a multisampled attachment is resolved before it is invalidated", () => {
    const gl = fakeGL();
    const pass = new RenderPass( {
        color: [ { format: F.RGBA8, store_op: STORE.DISCARD } ],
        sample_count: 4,
    } );

    const rp = new WebGL2RenderPass( gl, new WebGL2Framebuffers( gl ) );
    rp.begin( pass, "ms_fbo" );
    rp.end( pass, "ms_fbo", [ RESOLVE() ] );

    expect( callOf( gl, "blitFramebuffer" ) ).toEqual(
        [ "blitFramebuffer", 0, 0, 8, 4, 0, 0, 8, 4, gl.COLOR_BUFFER_BIT, gl.NEAREST ] );
    expect( indexOfCall( gl, "blitFramebuffer" ) )
        .toBeLessThan( indexOfCall( gl, "invalidateFramebuffer" ) );

    const binds = gl.calls.filter( c => c[0] === "bindFramebuffer" );
    expect( binds ).toContainEqual( [ "bindFramebuffer", gl.READ_FRAMEBUFFER, "ms_fbo" ] );
    expect( binds ).toContainEqual( [ "bindFramebuffer", gl.DRAW_FRAMEBUFFER, "resolve_fbo" ] );
} );


test( "WebGL2: no resolve target means no blit", () => {
    const gl = fakeGL();
    const rp = new WebGL2RenderPass( gl, new WebGL2Framebuffers( gl ) );
    rp.begin( COLOR_ONLY(), "fbo" );
    rp.end( COLOR_ONLY(), "fbo" );
    expect( callOf( gl, "blitFramebuffer" ) ).toBeUndefined();
    expect( callOf( gl, "readBuffer" ) ).toBeUndefined();
} );


test( "WebGL2: resolving attachment 0 leaves readBuffer alone", () => {
    // 既定が COLOR_ATTACHMENT0 なので、触ると読み出し側の状態を無駄に汚す
    const gl = fakeGL();
    const rp = new WebGL2RenderPass( gl, new WebGL2Framebuffers( gl ) );
    rp.begin( COLOR_ONLY(), "fbo" );
    rp.end( COLOR_ONLY(), "fbo", [ RESOLVE( 0 ) ] );
    expect( callOf( gl, "readBuffer" ) ).toBeUndefined();
} );


test( "WebGL2: resolving another attachment selects it with readBuffer and restores it", () => {
    const gl = fakeGL();
    const rp = new WebGL2RenderPass( gl, new WebGL2Framebuffers( gl ) );
    rp.begin( COLOR_ONLY(), "fbo" );
    rp.end( COLOR_ONLY(), "fbo", [ RESOLVE( 2 ) ] );

    const reads = gl.calls.filter( c => c[0] === "readBuffer" ).map( c => c[1] );
    expect( reads ).toEqual( [ gl.COLOR_ATTACHMENT0 + 2, gl.COLOR_ATTACHMENT0 ] );
} );


test( "WebGL2: the viewport is set to the attachment size", () => {
    // ビューポートはグローバルの状態なので、半分の大きさのアタッチメントへ描いた次のパスに残る
    const gl = fakeGL();
    new WebGL2RenderPass( gl, new WebGL2Framebuffers( gl ) )
        .begin( COLOR_ONLY(), "fbo", undefined, { width: 300, height: 200 } );
    expect( callOf( gl, "viewport" ) ).toEqual( [ "viewport", 0, 0, 300, 200 ] );
} );


// 引数の位置を間違えると `gl.viewport( 0, 0, undefined, undefined )` になって
// 絵がエラーを出さずに崩れる。`browser-test` は型検査を通らない経路で叩くので大声で落とす
test( "WebGL2: a size without a numeric width and height throws", () => {
    const gl = fakeGL();
    const rp = new WebGL2RenderPass( gl, new WebGL2Framebuffers( gl ) );
    expect( () => rp.begin( COLOR_ONLY(), "fbo", undefined, { invalidate: () => {} } ) )
        .toThrow( new RegExp( "numeric width and height" ) );
} );


test( "WebGL2: no size leaves the viewport alone", () => {
    const gl = fakeGL();
    new WebGL2RenderPass( gl, new WebGL2Framebuffers( gl ) ).begin( COLOR_ONLY(), "fbo" );
    expect( callOf( gl, "viewport" ) ).toBeUndefined();
} );


// 矩形の行 0 は v = 0 で読まれる行で、GL のウィンドウ座標の行 0 と同じ。上下を返すと
// 空気遠近 LUT が別のレイヤ群をベイクする
test( "WebGL2: setScissorRect passes the texel rectangle to gl.scissor unchanged", () => {
    const gl = fakeGL();
    const rp = new WebGL2RenderPass( gl, new WebGL2Framebuffers( gl ) );
    const pass = COLOR_ONLY();
    // パスの開始は end() の中で行われる
    const encoder = new WebGL2RenderPassEncoder(
        gl, rp, new WebGL2RenderState( gl ), { begin: () => {}, end: () => {} },
        pass, "fbo", [], null, { width: 300, height: 200 } );

    encoder.setScissorRect( 10, 20, 100, 50 );
    encoder.end();
    expect( callOf( gl, "enable" ) ).toEqual( [ "enable", gl.SCISSOR_TEST ] );
    expect( callOf( gl, "scissor" ) ).toEqual( [ "scissor", 10, 20, 100, 50 ] );
    expect( indexOfCall( gl, "disable" ) ).toBeGreaterThan( indexOfCall( gl, "scissor" ) );
    expect( callOf( gl, "disable" ) ).toEqual( [ "disable", gl.SCISSOR_TEST ] );
} );


// 矩形は GL のウィンドウ座標と同じテクセル座標なのでそのまま渡し、パスの終わりに全面へ戻す。
// 戻さないと次のパスが小さな矩形のまま描く
test( "WebGL2: setViewport passes the texel rectangle unchanged and restores the full viewport at the end", () => {
    const gl = fakeGL();
    const rp = new WebGL2RenderPass( gl, new WebGL2Framebuffers( gl ) );
    const encoder = new WebGL2RenderPassEncoder(
        gl, rp, new WebGL2RenderState( gl ), { begin: () => {}, end: () => {} },
        COLOR_ONLY(), "fbo", [], null, { width: 300, height: 200 } );

    encoder.setViewport( 10, 20, 100, 50 );
    encoder.end();
    const viewports = gl.calls.filter( c => c[0] === "viewport" );
    expect( viewports ).toEqual( [ [ "viewport", 0, 0, 300, 200 ],
                                   [ "viewport", 10, 20, 100, 50 ],
                                   [ "viewport", 0, 0, 300, 200 ] ] );
} );


test( "WebGL2: setViewport throws on a pass opened without its viewport", () => {
    const gl = fakeGL();
    const rp = new WebGL2RenderPass( gl, new WebGL2Framebuffers( gl ) );
    const encoder = new WebGL2RenderPassEncoder(
        gl, rp, new WebGL2RenderState( gl ), { begin: () => {}, end: () => {} },
        COLOR_ONLY(), "fbo", [] );
    expect( () => encoder.setViewport( 0, 0, 1, 1 ) ).toThrow( /opened with its viewport/ );
} );


// 頂点属性の指定 (WebGL2RenderPassEncoder.setVertexBuffer)。パイプラインが構築時に
// 解いた値をそのまま出すだけになっているので、GL へ渡る引数を固定する。

function createEncoderDevice()
{
    const stub = createGLStub();
    return { stub, device: WebGL2Device.create( { width: 8, height: 4, getContext: () => stub.gl } ) };
}


/** 位置 (float32x3) と ID (uint32) を 1 本のバッファに持つディスクリプタ */
function attribOption( { instanced = false, draw_mode = RenderPipeline.DrawMode.TRIANGLES } = {} )
{
    return {
        label: "attribs",
        shader: { vertex_glsl: "", fragment_glsl: "" },
        vertex_buffers: [ {
            byte_stride: 16, byte_base: 64, instanced,
            attributes: [
                { name: "a_position", location: 0, format: "float32x3", byte_offset: 0 },
                { name: "a_id",       location: 3, format: "uint32",    byte_offset: 12 },
            ],
        } ],
        bind_group_layouts: [],
        render_state: new RenderState( {} ),
        draw_mode,
        pass: COLOR_ONLY(),
    };
}


function beginAttribPass( option )
{
    const { stub, device } = createEncoderDevice();
    const pipeline = device.createPipeline( option );
    const buffer   = device.createBuffer( 256, GpuBuffer.Usage.VERTEX );
    const encoder  = device.beginRenderPass( option.pass );
    encoder.setPipeline( pipeline );
    stub.clear();
    return { stub, encoder, pipeline, buffer };
}


/**
 * パスを実行し、名前 `first` の最初の呼び出しから `count` 個の呼び出しを返す
 *
 * パスのコマンドは end() でまとめて実行されるので、コマンドごとの GL 呼び出しは並びの中の位置で見る。
 */
function endAndSlice( stub, encoder, first, count )
{
    encoder.end();
    const calls = stub.calls.map( c => [ c.name, ...c.args ] );
    const start = calls.findIndex( c => c[0] === first );
    return calls.slice( start, start + count );
}


test( "WebGL2: setVertexBuffer sets the pointer and the divisor of each attribute", () => {
    const { stub, encoder, pipeline, buffer } = beginAttribPass( attribOption() );
    const gl = stub.gl;

    encoder.setVertexBuffer( 0, buffer );
    encoder.draw( 3 );
    expect( endAndSlice( stub, encoder, "bindBuffer", 8 ) ).toEqual( [
        [ "bindBuffer", gl.ARRAY_BUFFER, buffer.handle ],
        // offset はスロットの基準 (byte_base 64) を加算した絶対位置
        [ "vertexAttribPointer", 0, 3, gl.FLOAT, false, 16, 64 ],
        [ "vertexAttribDivisor", 0, 0 ],
        // 整数はそのまま渡す。float へ変換されると値が変わる
        [ "vertexAttribIPointer", 3, 1, gl.UNSIGNED_INT, 16, 76 ],
        [ "vertexAttribDivisor", 3, 0 ],
        [ "enableVertexAttribArray", 0 ],
        [ "enableVertexAttribArray", 3 ],
        [ "drawArrays", pipeline.gl_draw_mode, 0, 3 ],
    ] );
} );


test( "WebGL2: setVertexBuffer adds the byte offset to every attribute pointer", () => {
    const { stub, encoder, buffer } = beginAttribPass( attribOption( { instanced: true } ) );
    const gl = stub.gl;

    // インスタンスのバケットの先頭へバインドする。byte_base 64 + 属性の位置 + 渡したオフセット 96
    encoder.setVertexBuffer( 0, buffer, 96 );
    encoder.end();
    expect( stub.of( "vertexAttribPointer" ).map( c => c.args ) )
        .toEqual( [ [ 0, 3, gl.FLOAT, false, 16, 160 ] ] );
    expect( stub.of( "vertexAttribIPointer" ).map( c => c.args ) )
        .toEqual( [ [ 3, 1, gl.UNSIGNED_INT, 16, 172 ] ] );
} );


test( "WebGL2: each recorded setVertexBuffer keeps its own byte offset", () => {
    const { stub, encoder, buffer } = beginAttribPass( attribOption( { instanced: true } ) );

    // 記録してから end() で実行するので、描画ごとのオフセットが後の呼び出しで上書きされないこと
    encoder.setVertexBuffer( 0, buffer, 32 );
    encoder.draw( 3, 2 );
    encoder.setVertexBuffer( 0, buffer );
    encoder.draw( 3, 2 );
    encoder.end();
    expect( stub.of( "vertexAttribPointer" ).map( c => c.args[5] ) ).toEqual( [ 96, 64 ] );
} );


test( "WebGPU: setVertexBuffer adds the byte offset to the slot's byte_base", () => {
    const calls = [];
    const pass = {
        setPipeline: () => {},
        setVertexBuffer: ( ...args ) => calls.push( args ),
    };
    const encoder = new WebGPURenderPassEncoder( pass );
    const pipeline = { handle: "pipeline", render_state: { stencil: null },
                       vertex_buffers: [ { byte_stride: 16, byte_base: 64, attributes: [] } ] };
    encoder.setPipeline( pipeline );

    encoder.setVertexBuffer( 0, { handle: "vbo" }, 96 );
    encoder.setVertexBuffer( 0, { handle: "vbo" } );

    expect( calls ).toEqual( [ [ 0, "vbo", 160 ], [ 0, "vbo", 64 ] ] );
} );


test( "WebGL2: an instance vertex buffer gets a divisor that is reset at the end of the pass", () => {
    const { stub, encoder, buffer } = beginAttribPass( attribOption( { instanced: true } ) );

    encoder.setVertexBuffer( 0, buffer );
    encoder.end();
    // 前の 2 つが setVertexBuffer、後の 2 つがパスの外へ既定の状態を渡すもの。落とすと B3D と点群が壊れる
    expect( stub.of( "vertexAttribDivisor" ).map( c => c.args ) ).toEqual( [ [ 0, 1 ], [ 3, 1 ], [ 0, 0 ], [ 3, 0 ] ] );
} );


test( "WebGL2: point sprites get no divisor even when instanced", () => {
    // `instanced` は WebGPU の展開方式のためのもので、`gl.POINTS` は 1 点 1 頂点
    const { stub, encoder, buffer } = beginAttribPass( attribOption( {
        instanced: true, draw_mode: RenderPipeline.DrawMode.POINTS } ) );

    encoder.setVertexBuffer( 0, buffer );
    encoder.end();
    expect( stub.of( "vertexAttribDivisor" ).map( c => c.args ) ).toEqual( [ [ 0, 0 ], [ 3, 0 ] ] );
} );


test( "WebGL2: a one-pixel point list keeps the divisor of an instanced slot and draws every instance with gl.POINTS", () => {
    // Only point sprites expand a point into an instance. Instanced glTF points draw one point per vertex and instance
    const { stub, encoder, pipeline, buffer } = beginAttribPass( attribOption( {
        instanced: true, draw_mode: RenderPipeline.DrawMode.POINT_LIST } ) );

    encoder.setVertexBuffer( 0, buffer );
    encoder.draw( 3, 5 );
    encoder.end();
    expect( stub.of( "vertexAttribDivisor" ).map( c => c.args ) ).toEqual( [ [ 0, 1 ], [ 3, 1 ], [ 0, 0 ], [ 3, 0 ] ] );
    expect( pipeline.gl_draw_mode ).toBe( stub.gl.POINTS );
    expect( stub.of( "drawArraysInstanced" ).map( c => c.args ) ).toEqual( [ [ stub.gl.POINTS, 0, 3, 5 ] ] );
} );


// 設定しなかったスロットの属性は無効のまま描かれてしまうので、描画の記録で止める (WebGPU は検証エラー)
test( "WebGL2: a draw throws when a slot with attributes was not set", () => {
    const option = attribOption();
    option.vertex_buffers.push( {
        byte_stride: 4, attributes: [ { name: "a_extra", location: 7, format: "float32", byte_offset: 0 } ],
    } );
    const { encoder, buffer } = beginAttribPass( option );

    encoder.setVertexBuffer( 1, buffer );
    expect( () => encoder.draw( 3 ) ).toThrow( "draw needs every vertex buffer of the pipeline set before drawing" );
} );


test( "WebGL2: a slot that the pipeline does not declare throws", () => {
    const { encoder, buffer } = beginAttribPass( attribOption() );
    expect( () => encoder.setVertexBuffer( 1, buffer ) )
        .toThrow( new RegExp( "no vertex buffer at slot 1" ) );
} );


test( "WebGL2: drawPoints draws gl.POINTS from the first point, which defaults to 0", () => {
    const { stub, encoder, buffer } = beginAttribPass( attribOption( { draw_mode: RenderPipeline.DrawMode.POINTS } ) );

    encoder.setVertexBuffer( 0, buffer );
    encoder.drawPoints( 5 );
    encoder.drawPoints( 2, 3 );
    encoder.end();
    expect( stub.of( "drawArrays" ).map( c => c.args ) )
        .toEqual( [ [ stub.gl.POINTS, 0, 5 ], [ stub.gl.POINTS, 3, 2 ] ] );
} );


test( "WebGL2: setVertexBuffer with the same buffer for a non-instanced slot does not send the attribute pointers again", () => {
    const { stub, encoder, buffer } = beginAttribPass( attribOption() );

    encoder.setVertexBuffer( 0, buffer );
    encoder.draw( 3 );
    encoder.setVertexBuffer( 0, buffer );
    encoder.draw( 3 );
    encoder.end();
    expect( stub.of( "vertexAttribPointer" ) ).toHaveLength( 1 );
    expect( stub.of( "drawArrays" ) ).toHaveLength( 2 );
} );


test.each( [
    [ "setBindGroup",    ( encoder, { group } )  => encoder.setBindGroup( 0, group ) ],
    [ "setVertexBuffer", ( encoder, { buffer } ) => encoder.setVertexBuffer( 0, buffer ) ],
    [ "draw",            encoder => encoder.draw( 3 ) ],
    [ "drawPoints",      encoder => encoder.drawPoints( 3 ) ],
    [ "drawIndexed",     encoder => encoder.drawIndexed( 3 ) ],
] )( "WebGL2: %s before setPipeline throws", ( name, call ) => {
    const { encoder, group, buffer } = beginGroupPass();
    expect( () => call( encoder, { group, buffer } ) ).toThrow( `setPipeline must come before ${name}` );
} );


/** 1 つのテクスチャのグループを持つパイプラインのパスを開く。グループの `bind` は GL を呼ばずに引数を記録する */
function beginGroupPass()
{
    const { stub, device } = createEncoderDevice();
    const layout = new BindGroupLayout( 0, BindGroupLayout.texturePair( "u_a", 0 ) );
    const option = { ...attribOption(), bind_group_layouts: [ layout ] };
    const texture = device.createTexture( { format: F.RGBA8, width: 2, height: 2 } );
    const newGroup = () => {
        const group = device.createBindGroup( layout, { u_a: texture } );
        jest.spyOn( group, "bind" ).mockImplementation( () => {} );
        return group;
    };
    const pipeline = device.createPipeline( option );
    const buffer   = device.createBuffer( 256, GpuBuffer.Usage.VERTEX );
    const encoder  = device.beginRenderPass( option.pass );
    return { stub, encoder, pipeline, buffer, group: newGroup(), newGroup };
}


test( "WebGL2: setBindGroup at an index other than the group of its layout throws", () => {
    const { encoder, pipeline, group } = beginGroupPass();
    encoder.setPipeline( pipeline );
    expect( () => encoder.setBindGroup( 1, group ) ).toThrow( "the group is declared at 0 but was set at 1" );
} );


test( "WebGL2: setting a group the pipeline has no layout for and drawing throws", () => {
    const { stub, device } = createEncoderDevice();
    const option   = { ...attribOption(), bind_group_layouts: [ new BindGroupLayout( 0, BindGroupLayout.texturePair( "u_a", 0 ) ) ] };
    const pipeline = device.createPipeline( option );
    const buffer   = device.createBuffer( 256, GpuBuffer.Usage.VERTEX );
    const encoder  = device.beginRenderPass( option.pass );
    const layout = new BindGroupLayout( 1, BindGroupLayout.texturePair( "u_b", 0 ) );
    const group  = device.createBindGroup( layout, { u_b: device.createTexture( { format: F.RGBA8, width: 2, height: 2 } ) } );
    jest.spyOn( group, "bind" ).mockImplementation( () => {} );
    expect( () => {
        encoder.setPipeline( pipeline );
        encoder.setBindGroup( 1, group );
        encoder.setVertexBuffer( 0, buffer );
        encoder.draw( 3 );
        encoder.end();
    } ).toThrow( "mapray: the pipeline has no bind group layout at 1" );
    expect( group.bind ).not.toHaveBeenCalled();
    expect( stub.of( "drawArrays" ) ).toHaveLength( 0 );
} );


test( "WebGL2: the same group set again after the same pipeline is not bound again", () => {
    const { encoder, pipeline, group } = beginGroupPass();
    encoder.setPipeline( pipeline );
    encoder.setBindGroup( 0, group );
    encoder.setPipeline( pipeline );
    encoder.setBindGroup( 0, group );
    encoder.end();
    expect( group.bind ).toHaveBeenCalledTimes( 1 );
} );


test( "WebGL2: a group set again with other dynamic offsets, or another group at the same index, is bound again", () => {
    const { encoder, pipeline, group, newGroup } = beginGroupPass();
    const other = newGroup();
    const group_offsets = [];
    const other_offsets = [];
    group.bind.mockImplementation( ( _program, offsets, _base, start = 0, count = offsets.length - start ) => {
        group_offsets.push( offsets.slice( start, start + count ) );
    } );
    other.bind.mockImplementation( ( _program, offsets, _base, start = 0, count = offsets.length - start ) => {
        other_offsets.push( offsets.slice( start, start + count ) );
    } );
    encoder.setPipeline( pipeline );
    encoder.setBindGroup( 0, group, [ 0 ] );
    encoder.setBindGroup( 0, group, [ 256 ] );
    encoder.setBindGroup( 0, group, [ 256 ] );
    encoder.setBindGroup( 0, group, [ 256, 0 ] );
    encoder.setBindGroup( 0, group, [ 256 ] );
    encoder.setBindGroup( 0, other, [ 256 ] );
    encoder.setBindGroup( 0, group, [ 256 ] );
    encoder.end();
    expect( group_offsets ).toEqual( [ [ 0 ], [ 256 ], [ 256, 0 ], [ 256 ], [ 256 ] ] );
    expect( other_offsets ).toEqual( [ [ 256 ] ] );
} );


// サンプラの後始末。バインドしたサンプラはテクスチャ側のパラメータに勝つので、パスの
// 外に残すと GL を直接呼ぶ経路 (`applyToBoundTexture`) が前のマテリアルのフィルタでサンプリングする。

function beginSamplerPass( resources )
{
    const { stub, device } = createEncoderDevice();
    const layout = new BindGroupLayout( 0, BindGroupLayout.texturePair( "u_a", 0 ) );
    const option = { ...attribOption(), bind_group_layouts: [ layout ] };
    const texture = device.createTexture( { format: F.RGBA8, width: 2, height: 2 } );

    const encoder = device.beginRenderPass( option.pass );
    encoder.setPipeline( device.createPipeline( option ) );
    encoder.setBindGroup( 0, device.createBindGroup( layout, { u_a: texture, ...resources( texture ) } ) );
    encoder.setVertexBuffer( 0, device.createBuffer( 36, GpuBuffer.Usage.VERTEX ) );
    stub.clear();
    return { stub, encoder };
}


test( "WebGL2: the bound samplers are unbound at the end of the pass", () => {
    const { stub, encoder } = beginSamplerPass(
        () => ( { u_a_sampler: SamplerState.NEAREST_CLAMP } ) );

    encoder.end();
    // end() は記録したバインドを実行してから後始末をする。前がバインド、後が外す呼び出し
    const args = stub.of( "bindSampler" ).map( c => c.args );
    expect( args ).toHaveLength( 2 );
    expect( args[0][1] ).not.toBeNull();
    expect( args[1] ).toEqual( [ 0, null ] );
} );


test( "WebGL2: a texture unit without a bound sampler gets no call", () => {
    // サンプラの状態を渡さないバインドはテクスチャ側のパラメータを使う。追跡が
    // ずれていると、外す必要のないユニットへ `bindSampler` を出してしまう
    const { stub, encoder } = beginSamplerPass( () => ( {} ) );

    encoder.draw( 3 );
    encoder.end();
    // 記録したバインドが描画の前に出す 1 つだけ。パスの終わりはそれ以上何も出さない
    expect( stub.of( "bindSampler" ).map( c => c.args ) ).toEqual( [ [ 0, null ] ] );
    const names = stub.calls.map( c => c.name );
    expect( names.indexOf( "bindSampler" ) ).toBeLessThan( names.indexOf( "drawArrays" ) );
} );


test( "WebGL2: drawIndexed turns the first index into the byte offset of the index type", () => {
    const { stub, encoder, buffer } = beginAttribPass( attribOption() );
    const gl = stub.gl;
    encoder.setVertexBuffer( 0, buffer );
    encoder.setIndexBuffer( buffer, RenderPassEncoder.IndexFormat.UINT16 );
    encoder.drawIndexed( 6, 1, 5 );
    encoder.setIndexBuffer( buffer, RenderPassEncoder.IndexFormat.UINT32 );
    encoder.drawIndexed( 6, 3, 5 );
    encoder.drawIndexed( 6 );
    encoder.end();
    expect( stub.of( "drawElements" ).map( c => c.args.slice( 1 ) ) )
        .toEqual( [ [ 6, gl.UNSIGNED_SHORT, 10 ], [ 6, gl.UNSIGNED_INT, 0 ] ] );
    expect( stub.of( "drawElementsInstanced" ).map( c => c.args.slice( 1 ) ) )
        .toEqual( [ [ 6, gl.UNSIGNED_INT, 20, 3 ] ] );
} );


test( "WebGPU: drawIndexed passes the first index", () => {
    const calls = [];
    const encoder = new WebGPURenderPassEncoder( { drawIndexed: ( ...args ) => calls.push( args ) } );
    encoder.drawIndexed( 6, 2, 5 );
    encoder.drawIndexed( 6 );
    expect( calls ).toEqual( [ [ 6, 2, 5 ], [ 6, 1, 0 ] ] );
} );


test( "WebGPU: setViewport passes the top-left rectangle with the full depth range", () => {
    const calls = [];
    const encoder = new WebGPURenderPassEncoder( { setViewport: ( ...args ) => calls.push( args ) } );
    encoder.setViewport( 10, 20, 100, 50 );
    expect( calls ).toEqual( [ [ 10, 20, 100, 50, 0, 1 ] ] );
} );


/** GPURenderPassEncoder の呼び出しを `[ 名前, ...引数 ]` で記録する WebGPURenderPassEncoder */
function recordingWebGPUEncoder()
{
    const calls = [];
    const pass = new Proxy( {}, { get: ( _, name ) => ( ...args ) => { calls.push( [ name, ...args ] ); } } );
    return { calls, encoder: new WebGPURenderPassEncoder( pass ) };
}


/** WebGPURenderPassEncoder が読むフィールドだけを持つパイプライン。グループ 0 のレイアウトを 1 つ持つ */
function webgpuPipeline( handle, stencil = null )
{
    return { handle, render_state: { stencil }, vertex_buffers: [], bind_group_layouts: [ { group: 0 } ] };
}


test( "WebGPU: setPipeline sets the stencil reference of a pipeline with stencil, and none for one without", () => {
    const { calls, encoder } = recordingWebGPUEncoder();
    encoder.setPipeline( webgpuPipeline( "plain" ) );
    encoder.setPipeline( webgpuPipeline( "stencil", { reference: 3 } ) );
    expect( calls ).toEqual( [ [ "setPipeline", "plain" ], [ "setPipeline", "stencil" ], [ "setStencilReference", 3 ] ] );
} );


test( "WebGPU: setBindGroup sends a group once per pipeline and offsets, and again for other offsets, another group or another pipeline", () => {
    const { calls, encoder } = recordingWebGPUEncoder();
    const group = { layout: { group: 0 }, handle: "group" };
    const other = { layout: { group: 0 }, handle: "other" };
    const pipeline = webgpuPipeline( "pipeline" );
    encoder.setPipeline( pipeline );
    encoder.setBindGroup( 0, group );
    encoder.setBindGroup( 0, group, [] );
    encoder.setPipeline( pipeline );
    encoder.setBindGroup( 0, group );
    encoder.setBindGroup( 0, group, [ 256 ] );
    encoder.setBindGroup( 0, other, [ 256 ] );
    encoder.setPipeline( webgpuPipeline( "next" ) );
    encoder.setBindGroup( 0, other, [ 256 ] );
    expect( calls.filter( c => c[0] === "setBindGroup" ) ).toEqual( [
        [ "setBindGroup", 0, "group", [] ],
        [ "setBindGroup", 0, "group", [ 256 ] ],
        [ "setBindGroup", 0, "other", [ 256 ] ],
        [ "setBindGroup", 0, "other", [ 256 ] ],
    ] );
} );


test( "WebGPU: setBindGroup at an index other than the group of its layout throws", () => {
    const { calls, encoder } = recordingWebGPUEncoder();
    expect( () => encoder.setBindGroup( 1, { layout: { group: 0 }, handle: "group" } ) )
        .toThrow( "the group is declared at 0 but was set at 1" );
    expect( calls ).toEqual( [] );
} );


test( "WebGPU: setting a group the pipeline has no layout for throws and sends nothing", () => {
    const { calls, encoder } = recordingWebGPUEncoder();
    encoder.setPipeline( webgpuPipeline( "pipeline" ) );
    expect( () => encoder.setBindGroup( 1, { layout: { group: 1 }, handle: "group" } ) )
        .toThrow( "mapray: the pipeline has no bind group layout at 1" );
    expect( calls.filter( c => c[0] === "setBindGroup" ) ).toEqual( [] );
} );


// 先に呼ぶと byte_base を足せず、ずれた位置から読む。WebGL2 と同じく止める
test( "WebGPU: setVertexBuffer before setPipeline throws, as on WebGL2", () => {
    const { calls, encoder } = recordingWebGPUEncoder();
    expect( () => encoder.setVertexBuffer( 1, { handle: "vbo" }, 32 ) ).toThrow( "setPipeline must come before setVertexBuffer" );
    expect( calls ).toEqual( [] );
} );


test( "WebGPU: setIndexBuffer passes the index format as uint16 or uint32", () => {
    const { calls, encoder } = recordingWebGPUEncoder();
    encoder.setIndexBuffer( { handle: "ibo" }, RenderPassEncoder.IndexFormat.UINT16 );
    encoder.setIndexBuffer( { handle: "ibo" }, RenderPassEncoder.IndexFormat.UINT32 );
    expect( calls ).toEqual( [ [ "setIndexBuffer", "ibo", "uint16" ], [ "setIndexBuffer", "ibo", "uint32" ] ] );
} );


test( "WebGPU: draw, drawIndirect, drawIndexedIndirect and drawPoints fill the left-out arguments with 1 instance and offset 0", () => {
    const { calls, encoder } = recordingWebGPUEncoder();
    const buffer = { handle: "indirect" };
    encoder.draw( 3 );
    encoder.draw( 3, 2 );
    encoder.drawIndirect( buffer );
    encoder.drawIndirect( buffer, 16 );
    encoder.drawIndexedIndirect( buffer );
    encoder.drawIndexedIndirect( buffer, 20 );
    encoder.drawPoints( 5 );
    encoder.drawPoints( 5, 2 );
    expect( calls ).toEqual( [
        [ "draw", 3, 1 ], [ "draw", 3, 2 ],
        [ "drawIndirect", "indirect", 0 ], [ "drawIndirect", "indirect", 16 ],
        [ "drawIndexedIndirect", "indirect", 0 ], [ "drawIndexedIndirect", "indirect", 20 ],
        // 1 点は 4 頂点の四角形の 1 インスタンス。始まりの点はインスタンスの位置で渡す
        [ "draw", 4, 5, 0, 0 ], [ "draw", 4, 5, 0, 2 ],
    ] );
} );
