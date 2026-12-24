// 描画不能の検出と通知 (Viewer.addEventListenerForRenderingLost)、検出後に描画経路へ入らないこと。
// iOS Safari の GPU プロセスが描画面を確保できないと、イベントも isContextLost() も無いまま MAX_TEXTURE_SIZE が 0 になる。
import Viewer from "../dist/es/Viewer";
import Capture from "../dist/es/Capture";
import { withLogger, collectLogs } from "./helpers/logs";
import { flushMicrotasks, createDeferred } from "./helpers/async";
import { createGLStub } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub, createCanvasDeviceStub, createWebGPUDeviceStub } from "./mocks/glenv-stub.js";


/**
 * jsdom のキャンバスの上の本物の `WebGL2Device` と、その GL スタブ。
 * `get_parameter_calls` はデバイスを作った後に `MAX_TEXTURE_SIZE` を問い合わせた回数
 */
function createGlDevice( { max_texture_size = 16384, context_lost = false } = {} )
{
    const stub = createGLStub( { max_texture_size } );
    const device = createCanvasDeviceStub( stub.gl );
    const gl = stub.gl;
    const getParameter = gl.getParameter;
    const counter = { stub, device, get_parameter_calls: 0 };
    gl.isContextLost = () => context_lost;
    gl.getParameter = pname => {
        if ( pname === gl.MAX_TEXTURE_SIZE ) ++counter.get_parameter_calls;
        return getParameter( pname );
    };
    return counter;
}


/** 描画経路に入ったことを示す。monitor.beginFrame() から投げて残りの描画を打ち切る */
class RenderPathEntered extends Error {}


/**
 * 公開 API では観測できない配線を見るため private フィールドを直接置く。
 * `_glenv` は `glenv` を渡せばそれを、無ければ `gl_device.device` を接続した WebGL2 の GLEnv を使う
 */
function createViewerStub( gl_device, glenv = undefined )
{
    const viewer = Object.create( Viewer.prototype );
    viewer._rendering_lost = false;
    viewer._rendering_lost_listeners = new Set();
    viewer._frames_since_gpu_check = 0;
    viewer._is_destroyed = false;
    viewer._postProcesses = [];
    viewer._glenv = glenv ?? createGLEnvStub( gl_device.stub, { _device: null } );
    viewer._canvas_element = gl_device.device.canvas;
    viewer.render_frames = 0;
    viewer.update_frames = 0;
    viewer.requested_frames = 0;
    viewer._perf_monitor = {
        beginFrame() {
            ++viewer.render_frames;
            throw new RenderPathEntered();
        },
    };
    viewer._updateTime = () => 0.016;
    viewer._requestNextFrame = () => { ++viewer.requested_frames; };
    viewer._render_callback = {
        onUpdateFrameInner() { ++viewer.update_frames; },
    };
    viewer._scene = { updateGlobalClock() {} };
    withLogger( viewer );
    // WebGL2 の構築子がデバイスを作った直後と同じ。WebGPU は init() が取得してから接続する
    if ( glenv === undefined ) viewer._attachDevice( gl_device.device );
    return viewer;
}


/** 1 フレーム進める。描画経路に入ったときの打ち切りは握りつぶす */
function runFrame( viewer )
{
    try {
        viewer._updateFrame();
    }
    catch ( e ) {
        if ( !( e instanceof RenderPathEntered ) ) throw e;
    }
}


function runFrames( viewer, count )
{
    for ( let i = 0; i < count; ++i ) {
        runFrame( viewer );
    }
}


test( "MAX_TEXTURE_SIZE 0 without context loss fires gpu_unresponsive once at the 30th frame and stops rendering", () => {
    const gl = createGlDevice( { max_texture_size: 0 } );
    const viewer = createViewerStub( gl );
    const infos = [];
    viewer.addEventListenerForRenderingLost( info => infos.push( info ) );

    runFrames( viewer, 29 );
    expect( infos ).toEqual( [] );
    expect( viewer.rendering_lost ).toBe( false );
    expect( viewer.render_frames ).toBe( 29 );

    runFrame( viewer );
    expect( infos.length ).toBe( 1 );
    expect( infos[0].reason ).toBe( "gpu_unresponsive" );
    expect( typeof infos[0].detail ).toBe( "string" );
    expect( viewer.rendering_lost ).toBe( true );
    // 検出したフレームから描画経路に入らない
    expect( viewer.render_frames ).toBe( 29 );

    runFrames( viewer, 100 );
    expect( infos.length ).toBe( 1 );
    expect( viewer.render_frames ).toBe( 29 );
    // アニメーションループとアプリの onUpdateFrame は止めない (検出したフレームを含めて 101 回)
    expect( viewer.requested_frames ).toBe( 101 );
    expect( viewer.update_frames ).toBe( 101 );
    // 検出後は GL に問い合わせない
    expect( gl.get_parameter_calls ).toBe( 1 );
} );


test( "a normal MAX_TEXTURE_SIZE never fires", () => {
    const gl = createGlDevice( { max_texture_size: 16384 } );
    const viewer = createViewerStub( gl );
    const listener = jest.fn();
    viewer.addEventListenerForRenderingLost( listener );

    runFrames( viewer, 300 );
    expect( listener ).not.toHaveBeenCalled();
    expect( viewer.rendering_lost ).toBe( false );
    expect( viewer.render_frames ).toBe( 300 );
} );


test( "a lost context with MAX_TEXTURE_SIZE 0 is left to webglcontextlost", () => {
    // 標準のコンテキスト喪失でも getParameter は値を返さないので、gpu_unresponsive と取り違えない
    const gl = createGlDevice( { max_texture_size: 0, context_lost: true } );
    const viewer = createViewerStub( gl );
    const listener = jest.fn();
    viewer.addEventListenerForRenderingLost( listener );

    runFrames( viewer, 90 );
    expect( listener ).not.toHaveBeenCalled();
} );


test( "the viewer ends the frame without drawing when the context is lost during the update callback", () => {
    const gl = createGlDevice();
    const viewer = createViewerStub( gl );
    viewer._perf_monitor = { beginFrame: jest.fn(), beginCpu: jest.fn(), endFrame: jest.fn() };
    viewer._updateCanvasSize = jest.fn();
    viewer._glenv.invalidateStateCache = jest.fn( () => {
        throw new Error( "The viewer started preparing to draw after losing the context" );
    } );
    viewer._render_callback.onUpdateFrameInner = () => { gl.stub.gl.isContextLost = () => true; };

    viewer._updateFrame();

    expect( viewer._glenv.invalidateStateCache ).not.toHaveBeenCalled();
    expect( viewer._perf_monitor.beginCpu ).not.toHaveBeenCalled();
    expect( viewer._perf_monitor.endFrame ).toHaveBeenCalledTimes( 1 );
    expect( viewer.rendering_lost ).toBe( false );
} );


test( "webglcontextlost fires context_lost once and stops rendering", () => {
    const gl = createGlDevice();
    const viewer = createViewerStub( gl );
    const infos = [];
    viewer.addEventListenerForRenderingLost( info => infos.push( info ) );

    runFrames( viewer, 5 );
    expect( viewer.render_frames ).toBe( 5 );

    viewer._canvas_element.dispatchEvent( new Event( "webglcontextlost" ) );
    viewer._canvas_element.dispatchEvent( new Event( "webglcontextlost" ) );
    expect( infos.length ).toBe( 1 );
    expect( infos[0].reason ).toBe( "context_lost" );
    expect( viewer.rendering_lost ).toBe( true );

    runFrames( viewer, 60 );
    expect( viewer.render_frames ).toBe( 5 );
    expect( viewer.update_frames ).toBe( 60 );
    expect( infos.length ).toBe( 1 );
} );


test( "webglcontextlost is not prevented (restoring is not supported)", () => {
    const viewer = createViewerStub( createGlDevice() );

    const event = new Event( "webglcontextlost", { cancelable: true } );
    viewer._canvas_element.dispatchEvent( event );
    expect( event.defaultPrevented ).toBe( false );
} );


test( "a listener added after rendering was lost is notified once, asynchronously", async () => {
    const gl = createGlDevice( { max_texture_size: 0 } );
    const viewer = createViewerStub( gl );
    runFrames( viewer, 30 );
    expect( viewer.rendering_lost ).toBe( true );

    const infos = [];
    viewer.addEventListenerForRenderingLost( info => infos.push( info ) );
    expect( infos ).toEqual( [] );

    await Promise.resolve();
    expect( infos.length ).toBe( 1 );
    expect( infos[0].reason ).toBe( "gpu_unresponsive" );

    await Promise.resolve();
    runFrames( viewer, 5 );
    expect( infos.length ).toBe( 1 );
} );


test( "removeEventListenerForRenderingLost stops the notification", () => {
    const gl = createGlDevice( { max_texture_size: 0 } );
    const viewer = createViewerStub( gl );
    const removed = jest.fn();
    const kept = jest.fn();
    viewer.addEventListenerForRenderingLost( removed );
    viewer.addEventListenerForRenderingLost( kept );
    viewer.removeEventListenerForRenderingLost( removed );

    runFrames( viewer, 30 );
    expect( removed ).not.toHaveBeenCalled();
    expect( kept ).toHaveBeenCalledTimes( 1 );
} );


test( "the GPU is queried only every 30 frames", () => {
    const gl = createGlDevice( { max_texture_size: 16384 } );
    const viewer = createViewerStub( gl );

    runFrames( viewer, 29 );
    expect( gl.get_parameter_calls ).toBe( 0 );
    runFrame( viewer );
    expect( gl.get_parameter_calls ).toBe( 1 );
    runFrames( viewer, 270 );
    expect( gl.get_parameter_calls ).toBe( 10 );
} );


test( "an exception from a listener does not escape the frame loop", () => {
    const gl = createGlDevice( { max_texture_size: 0 } );
    const viewer = createViewerStub( gl );
    const error_spy = jest.spyOn( console, "error" ).mockImplementation( () => {} );
    viewer.addEventListenerForRenderingLost( () => { throw new Error( "app bug" ); } );

    try {
        runFrames( viewer, 29 );
        expect( () => viewer._updateFrame() ).not.toThrow();
        expect( viewer.rendering_lost ).toBe( true );
        expect( error_spy ).toHaveBeenCalled();
    }
    finally {
        error_spy.mockRestore();
    }
} );


// --- destroy() をリスナーから呼んでもフレームループが残らないこと ---
// destroy() は保留中のフレーム要求を取り消し、破棄済みなら _requestNextFrame() は要求しない。_updateFrame() 先頭の _is_destroyed の判定は念のための防御。

test( "destroy() called from a rendering_lost listener stops the frame loop from continuing", () => {
    const gl = createGlDevice( { max_texture_size: 0 } );
    const viewer = createViewerStub( gl );
    viewer.addEventListenerForRenderingLost( () => {
        // destroy() が立てるフラグそのもの (DOM 操作等はここでは見ない)
        viewer._is_destroyed = true;
    } );

    runFrames( viewer, 30 );   // 30 枚目で検出し、リスナーが destroy() 相当を実行する
    const requested = viewer.requested_frames;
    const updated = viewer.update_frames;
    const rendered = viewer.render_frames;

    runFrames( viewer, 50 );   // 以後 RAF が紛れ込んでも _updateFrame() の先頭で抜ける
    expect( viewer.requested_frames ).toBe( requested );
    expect( viewer.update_frames ).toBe( updated );
    expect( viewer.render_frames ).toBe( rendered );
} );


test( "_requestNextFrame does not re-arm once destroyed", () => {
    // _notifyRenderingLost() のリスナーから同期で destroy() が呼ばれた場合、
    // _checkRenderingLost() が戻った時点で既に _is_destroyed なので、フレーム要求をしない
    const stub = { _is_destroyed: true, _frame_req_id: -1, _updateFrame: () => {} };
    Viewer.prototype._requestNextFrame.call( stub );
    expect( stub._frame_req_id ).toBe( -1 );
} );


// --- rendering_lost 後は GL を呼ぶ経路に入らないこと ---

test( "pick() returns undefined without touching GL once rendering is lost", () => {
    const stub = { _rendering_lost: true };
    const result = Viewer.prototype.pick.call( stub, [ 0, 0 ] );
    expect( result ).toBeUndefined();
} );


test( "the pixel_ratio setter does not touch canvas dimensions or the post-process pipeline once rendering is lost", () => {
    const canvas = document.createElement( "canvas" );
    canvas.width = 100;
    canvas.height = 50;

    const viewer = Object.create( Viewer.prototype );
    viewer._rendering_lost = true;
    viewer._canvas_element = canvas;
    viewer._camera = { setCanvasPixelRatio: () => {} };
    let resize_calls = 0;
    viewer._post_process_pipeline = { resize: () => { ++resize_calls; } };

    viewer.setPixelRatio( 2 );

    expect( viewer._pixel_ratio ).toBe( 2 );   // 値そのものの保持は止めない
    expect( canvas.width ).toBe( 100 );        // canvas 寸法には触れない
    expect( canvas.height ).toBe( 50 );
    expect( resize_calls ).toBe( 0 );          // HDR パイプラインの resize (GL) も呼ばれない
} );


test( "Capture.shoot() rejects without waiting for a post-process tick once rendering is lost", async () => {
    const post_process_calls = [];
    const viewer = {
        rendering_lost: true,
        canvas_element: document.createElement( "canvas" ),
        addPostProcess: ( fn ) => { post_process_calls.push( fn ); },
    };
    const capture = new Capture( viewer, {} );

    await expect( capture.shoot() ).rejects.toThrow();
    // _postProcess() は _updateFrame() の早期 return 経路では呼ばれないので、登録すると永久に解決しない
    expect( post_process_calls.length ).toBe( 0 );
} );


/** Capture が待つ post-process を登録でき、描画不能を検出する Viewer */
function createCapturableViewerStub()
{
    const viewer = createViewerStub( createGlDevice( { max_texture_size: 0 } ) );
    viewer._load_status = { total_loading: 0 };
    return viewer;
}


// 以後の _updateFrame() は post-process を呼ばないので、登録したままだと撮影が終わらず post-process も残る
test( "Capture.shoot() rejects and leaves no post-process when rendering is lost while it waits for a frame", async () => {
    const viewer = createCapturableViewerStub();
    const shot = new Capture( viewer, {} ).shoot();
    await promiseState( shot );
    expect( viewer._postProcesses.length ).toBe( 1 );

    runFrames( viewer, 30 );

    await expect( shot ).rejects.toThrow( "rendering is lost." );
    expect( viewer._postProcesses.length ).toBe( 0 );
} );


/** マイクロタスクを流した後の Promise の状態。永久に終わらない Promise を await せずに見る */
async function promiseState( promise )
{
    let state = "pending";
    promise.then( () => { state = "fulfilled"; }, () => { state = "rejected"; } );
    for ( let i = 0; i < 10; ++i ) {
        await Promise.resolve();
    }
    return state;
}


test( "two captures waiting for a frame both reject when rendering is lost", async () => {
    const viewer = createCapturableViewerStub();
    const first = new Capture( viewer, {} ).shoot();
    const second = new Capture( viewer, {} ).shoot();
    await promiseState( first );

    runFrames( viewer, 30 );

    expect( await promiseState( first ) ).toBe( "rejected" );
    expect( await promiseState( second ) ).toBe( "rejected" );
} );


test( "a listener removed right after being added once rendering was lost is not notified", async () => {
    const viewer = createCapturableViewerStub();
    runFrames( viewer, 30 );
    expect( viewer.rendering_lost ).toBe( true );

    const listener = jest.fn();
    viewer.addEventListenerForRenderingLost( listener );
    viewer.removeEventListenerForRenderingLost( listener );
    await promiseState( Promise.resolve() );

    expect( listener ).not.toHaveBeenCalled();
} );


test( "a throwing listener does not keep a waiting capture from rejecting", async () => {
    const viewer = createCapturableViewerStub();
    viewer.addEventListenerForRenderingLost( () => { throw new Error( "app bug" ); } );
    const shot = new Capture( viewer, {} ).shoot();
    await promiseState( shot );

    const error_spy = jest.spyOn( console, "error" ).mockImplementation( () => {} );
    try {
        runFrames( viewer, 30 );
    }
    finally {
        error_spy.mockRestore();
    }

    expect( await promiseState( shot ) ).toBe( "rejected" );
} );


// --- WebGPU のデバイス喪失 ---------------------------------------------------

/** 偽の `GPUDevice` の上の本物の `WebGPUDevice`。`lose()` で `GPUDevice.lost` を解決する */
function createLostableDevice()
{
    const lost = createDeferred();
    return { device: createWebGPUDeviceStub( {}, lost.promise ), lose: lost.resolve };
}


/** デバイスを接続する前の WebGPU の GLEnv を持つ Viewer。`init()` が取得するのは `request` が返すデバイス */
function createWebGPUViewerStub( request )
{
    const viewer = createViewerStub( createGlDevice(), createGLEnvStub( createGLStub(), { _backend: "webgpu", _device: null } ) );
    viewer._device_request = request;
    return viewer;
}


describe( "WebGPU device lost", () => {

    afterEach( () => { jest.restoreAllMocks(); } );

    test( "a lost GPUDevice fires context_lost once with the reason and message, and stops rendering", async () => {
        const fake = createLostableDevice();
        const viewer = createWebGPUViewerStub( null );
        viewer._attachDevice( fake.device );
        const infos = [];
        viewer.addEventListenerForRenderingLost( info => infos.push( info ) );

        runFrames( viewer, 5 );
        expect( viewer.render_frames ).toBe( 5 );

        fake.lose( { reason: "unknown", message: "GPU hung" } );
        await flushMicrotasks();

        expect( infos.length ).toBe( 1 );
        expect( infos[0].reason ).toBe( "context_lost" );
        expect( infos[0].detail ).toContain( "unknown" );
        expect( infos[0].detail ).toContain( "GPU hung" );
        expect( viewer.rendering_lost ).toBe( true );

        runFrames( viewer, 60 );
        expect( viewer.render_frames ).toBe( 5 );
        expect( viewer.update_frames ).toBe( 60 );
        expect( infos.length ).toBe( 1 );
    } );

    test( "a device that arrives after destroy() is disposed, not attached, and its loss is not notified", async () => {
        const fake = createLostableDevice();
        const acquired = createDeferred();
        const viewer = createWebGPUViewerStub( () => acquired.promise );
        const dispose = jest.spyOn( fake.device, "dispose" );
        const listener = jest.fn();
        viewer.addEventListenerForRenderingLost( listener );

        // スタブは init() の先で読むレイヤーなどを持たないので、デバイスを捨てた後に先へ進むとこの await が例外で終わる
        const initialized = viewer.init();
        // 取得を待つ間に destroy() が立てるフラグ
        viewer._is_destroyed = true;
        acquired.resolve( fake.device );
        await initialized;

        expect( dispose ).toHaveBeenCalledTimes( 1 );
        expect( viewer._glenv.has_device ).toBe( false );

        fake.lose( { reason: "destroyed", message: "" } );
        await flushMicrotasks();
        expect( listener ).not.toHaveBeenCalled();
        expect( viewer.rendering_lost ).toBe( false );
    } );

    test( "a device request that fails logs an error-level missing_capability for WebGPU and rejects init", async () => {
        const viewer = createWebGPUViewerStub( () => Promise.reject( new Error( "Failed to get a WebGPU adapter." ) ) );
        const received = collectLogs( viewer );

        await expect( viewer.init() ).rejects.toThrow( "mapray: WebGPU is not available: Failed to get a WebGPU adapter." );
        expect( received.map( info => [ info.code, info.feature, info.level, info.message ] ) )
            .toEqual( [ [ "missing_capability", "WebGPU", "error", "WebGPU is not available: Failed to get a WebGPU adapter." ] ] );
        expect( viewer._glenv.has_device ).toBe( false );
    } );

    test( "a second notification is ignored", async () => {
        const fake = createLostableDevice();
        const viewer = createWebGPUViewerStub( null );
        viewer._attachDevice( fake.device );
        const listener = jest.fn();
        viewer.addEventListenerForRenderingLost( listener );

        fake.lose( { reason: "unknown", message: "first" } );
        await flushMicrotasks();
        viewer._notifyRenderingLost( "context_lost", "second" );

        expect( listener ).toHaveBeenCalledTimes( 1 );
        expect( listener.mock.calls[0][0].detail ).toContain( "first" );

        // 後から登録したリスナーへ届くのは 2 回目ではなく最初の喪失
        const late = jest.fn();
        viewer.addEventListenerForRenderingLost( late );
        await flushMicrotasks();
        expect( late ).toHaveBeenCalledTimes( 1 );
        expect( late.mock.calls[0][0].detail ).toContain( "first" );
    } );

    test( "a GPU error is logged as an error-level draw_error with the GPU error prefix", async () => {
        const fake = createLostableDevice();
        const viewer = createWebGPUViewerStub( null );
        viewer._attachDevice( fake.device );
        const received = collectLogs( viewer );

        fake.device.device.raiseUncapturedError( "Invalid CommandBuffer." );

        expect( received.map( info => [ info.code, info.level, info.source, info.message ] ) )
            .toEqual( [ [ "draw_error", "error", "rendering", "GPU error: Invalid CommandBuffer." ] ] );
    } );

    test( "a GPU error whose source is a registered GpuLayer is logged once as that layer's draw_error, and one whose layer is removed is not logged", async () => {
        const fake = createLostableDevice();
        const viewer = createWebGPUViewerStub( null );
        viewer._attachDevice( fake.device );
        const received = collectLogs( viewer );
        const layer = { onDraw() {} };
        const removed = { onDraw() {} };
        viewer._gpu_layers = [ layer ];

        fake.device.notifyError( "Invalid CommandBuffer.", "validation", layer );
        fake.device.notifyError( "Invalid CommandBuffer.", "validation", layer );
        fake.device.notifyError( "Invalid CommandBuffer.", "validation", removed );

        expect( received.map( info => [ info.code, info.level, info.feature, info.target, info.message ] ) ).toEqual( [
            [ "draw_error", "error", "GpuLayer", layer,
              "GPU error while drawing a GpuLayer: Invalid CommandBuffer.; the layer is not drawn in this frame or pick, and the other layers are drawn" ],
        ] );
        // 持ち主のある知らせは、持ち主の無い同じ文をまとめる記録に入らない
        fake.device.device.raiseUncapturedError( "Invalid CommandBuffer." );
        expect( received.map( info => info.message ).slice( 1 ) ).toEqual( [ "GPU error: Invalid CommandBuffer." ] );
    } );

    test( "a GPU out-of-memory error is logged as an error-level insufficient_memory, and an internal error as a draw_error", async () => {
        const fake = createLostableDevice();
        const viewer = createWebGPUViewerStub( null );
        viewer._attachDevice( fake.device );
        const received = collectLogs( viewer );

        fake.device.device.raiseUncapturedError( "Out of memory.", GPUOutOfMemoryError );
        fake.device.device.raiseUncapturedError( "Internal error.", GPUInternalError );

        expect( received.map( info => [ info.code, info.level, info.source, info.message ] ) ).toEqual( [
            [ "insufficient_memory", "error", "rendering", "GPU out of memory: Out of memory." ],
            [ "draw_error", "error", "rendering", "GPU error: Internal error." ],
        ] );
    } );

} );
