// GpuLayer のコールバック順と `queue.submit` のタイミング、失敗したレイヤーだけを送らないことを検証する。
// WebGPUDevice が GPUDevice に対して行った操作と、レイヤーの `queue.writeBuffer` を同じ記録に並べる。
import RenderStage from "../dist/es/RenderStage";
import DrawPass from "../dist/es/DrawPass";
import Viewer from "../dist/es/Viewer";
import GeoMath from "../dist/es/GeoMath";
import Material from "../dist/es/Material";
import GpuLayer from "../dist/es/GpuLayer";
import Device from "../dist/es/gpu/Device";
import { RenderPass, TextureFormat } from "../dist/es/gpu/index";
import { createWebGPUDeviceStub } from "./mocks/glenv-stub.js";
import { withLogger, collectLogs } from "./helpers/logs";

const F = TextureFormat.Format;


/** GPUDevice の呼び出しを `log` へ記録する WebGPUDevice。コマンドエンコーダは作るたびに番号を持つ */
function createRecordingDevice( log )
{
    const device = createWebGPUDeviceStub();
    const gpu = device.device;
    let next_encoder = 0;
    gpu.createCommandEncoder = () => {
        const id = next_encoder++;
        const record = name => log.push( `${name}#${id}` );
        return {
            id,
            beginComputePass: () => { record( "beginComputePass" ); return { end: () => record( "endComputePass" ) }; },
            beginRenderPass: () => { record( "beginRenderPass" ); return { end: () => record( "endRenderPass" ) }; },
            finish: () => { record( "finish" ); return id; },
        };
    };
    gpu.queue.submit = buffers => log.push( `submit#${buffers.join( "," )}` );
    gpu.queue.writeBuffer = buffer => log.push( `writeBuffer:${buffer}` );
    return device;
}


/** レイヤーを描く `stage_class` のステージ。描画先は `pass` で、アタッチメントの実体は名前だけ持つ */
function createStage( stage_class, device, layers, pass, { visible = true, pick_option = {} } = {} )
{
    const glenv = { backend: Device.Backend.WEBGPU, device, frame_textures: new Map() };
    const viewer = withLogger( {
        gpu_layers: layers,
        _gpu_layers: layers,
        logGpuLayerFailure( layer, cause ) { Viewer.prototype.logGpuLayerFailure.call( this, layer, cause ); },
        getVisibility: category => visible || category !== Viewer.Category.GPU_LAYER,
        sun: { getSunDirection: dst => GeoMath.copyVector3( [ 0, 0, 1 ], dst ) },
    } );
    const stage = Object.assign( Object.create( stage_class.prototype ), {
        _glenv: glenv,
        _viewer: viewer,
        _width: 8,
        _height: 4,
        _gpu_layer_passes: new WeakMap(),
        _gpu_layer_matrices: [ 0, 1, 2, 3 ].map( () => GeoMath.createMatrix() ),
        _view_to_gocs: GeoMath.setIdentity( GeoMath.createMatrix() ),
        _gocs_to_view: GeoMath.setIdentity( GeoMath.createMatrix() ),
        _view_to_clip: GeoMath.setIdentity( GeoMath.createMatrix() ),
        _gocs_to_clip: GeoMath.setIdentity( GeoMath.createMatrix() ),
        _rid_map: [ null ],
        _gpu_layer_rids: new Map(),
        _pickOption: pick_option,
    } );
    stage._direct_pass = new DrawPass( glenv );
    // WebGPUTextureView と同じく、元のテクスチャを texture に持つ (デバイスが描画先のテクスチャを記録する)
    const view = name => ( { attachment_view: name, texture: { handle: name } } );
    Object.defineProperties( stage, {
        render_pass: { value: pass },
        render_targets: { value: { color: pass.color.map( ( _, i ) => view( `color${i}` ) ), depth_stencil: view( "depth" ) } },
        ldr_output: { value: true },
        display_to_scene: { value: 1 },
    } );
    return stage;
}


const SCENE_PASS = () => new RenderPass( { color: [ { format: F.RGBA16F } ], depth_stencil: { format: F.DEPTH24_STENCIL8 },
                                           sample_count: 4 } );

// ピックの描画先は 2 枚目に feature ID を持つ
const PICK_PASS = () => new RenderPass( { color: [ { format: F.RGBA8 }, { format: F.RGBA8 } ],
                                          depth_stencil: { format: F.DEPTH24_STENCIL8 } } );


/** compute パスを 1 本と、回ごとの uniform の書き込みを onCompute・onDraw の両方で行うレイヤー */
function createLayer( name, log, frames, pickable = false )
{
    return {
        pickable,
        onCompute( frame, context ) {
            log.push( `onCompute:${name}:${frame.render_target}` );
            frames.push( { name, call: "compute", encoder: context.encoder.id, target: { ...frame.target },
                           render_target: frame.render_target, rid: frame.rid && Array.from( frame.rid ) } );
            frame.device.queue.writeBuffer( `${name}.compute` );
            context.beginComputePass( name ).end();
        },
        onDraw( frame ) {
            log.push( `onDraw:${name}:${frame.render_target}` );
            frames.push( { name, call: "draw", target: { ...frame.target },
                           render_target: frame.render_target, rid: frame.rid && Array.from( frame.rid ) } );
            frame.device.queue.writeBuffer( `${name}.draw` );
        },
    };
}


/** レイヤー `name` が 1 回に積む記録。`id` はそのレイヤーのコマンドエンコーダの番号 */
const layerCall = ( name, target, id ) => [
    `onCompute:${name}:${target}`, `writeBuffer:${name}.compute`, `beginComputePass#${id}`, `endComputePass#${id}`,
    `beginRenderPass#${id}`, `onDraw:${name}:${target}`, `writeBuffer:${name}.draw`, `endRenderPass#${id}`,
    `finish#${id}`, `submit#${id}`,
];


test( "a pick call and the next scene call run onCompute, then onDraw in its own pass, then submit, for each layer in the order added", () => {
    const log = [];
    const frames = [];
    const device = createRecordingDevice( log );
    const a = createLayer( "a", log, frames, true );
    const b = createLayer( "b", log, frames );

    createStage( RenderStage.PickRenderStage, device, [ a, b ], PICK_PASS() )._encodeGpuLayers();
    createStage( RenderStage.SceneRenderStage, device, [ a, b ], SCENE_PASS() )._encodeGpuLayers();

    expect( log ).toEqual( [
        // ピック: pickable のレイヤーだけ
        ...layerCall( "a", "rid", 0 ),
        // シーン: 追加した順に、レイヤーごとのエンコーダで compute、描画、送信
        ...layerCall( "a", "scene", 1 ),
        ...layerCall( "b", "scene", 2 ),
    ] );
    // onCompute のエンコーダは、同じレイヤーの同じ回の onDraw のパスを積むエンコーダ
    expect( frames.filter( f => f.call === "compute" ).map( f => f.encoder ) ).toEqual( [ 0, 1, 2 ] );
    expect( device.device.error_scopes ).toEqual( [] );
} );


test( "commands left in the device encoder before the layers are submitted first and apart from the layer", () => {
    const log = [];
    const device = createRecordingDevice( log );
    const pending = device.command_encoder;

    createStage( RenderStage.SceneRenderStage, device, [ createLayer( "a", log, [] ) ], SCENE_PASS() )._encodeGpuLayers();

    expect( pending.id ).toBe( 0 );
    expect( log ).toEqual( [ "finish#0", "submit#0", ...layerCall( "a", "scene", 1 ) ] );
} );


test( "after two calls whose layer opens and ends a compute pass, the device has no open pass and the mipmap generator appends to the pending encoder", () => {
    const log = [];
    const device = createRecordingDevice( log );
    const layer = createLayer( "a", log, [] );

    createStage( RenderStage.SceneRenderStage, device, [ layer ], SCENE_PASS() )._encodeGpuLayers();
    createStage( RenderStage.SceneRenderStage, device, [ layer ], SCENE_PASS() )._encodeGpuLayers();

    expect( device._open_passes ).toBe( 0 );
    const pending = device.command_encoder;
    expect( device._mipmap_generator._pending() ).toBe( pending );
} );


test( "each call passes the target, the render target and the rid of its own render pass", () => {
    const log = [];
    const frames = [];
    const device = createRecordingDevice( log );
    const a = createLayer( "a", log, frames, true );
    const b = createLayer( "b", log, frames, true );

    const pick = createStage( RenderStage.PickRenderStage, device, [ a, b ], PICK_PASS() );
    pick._encodeGpuLayers();
    createStage( RenderStage.SceneRenderStage, device, [ a, b ], SCENE_PASS() )._encodeGpuLayers();

    const pick_target = { color_formats: [ "rgba8unorm" ], depth_stencil_format: "depth24plus-stencil8", sample_count: 1,
                          key: new RenderPass( { color: [ { format: F.RGBA8 } ], depth_stencil: { format: F.DEPTH24_STENCIL8 } } ).key };
    const scene_target = { color_formats: [ "rgba16float" ], depth_stencil_format: "depth24plus-stencil8", sample_count: 4,
                           key: SCENE_PASS().key };
    const rid_a = Array.from( Material.ridColor( [ ...pick._gpu_layer_rids ].find( ( [ , layer ] ) => layer === a )[0], GeoMath.createVector4() ) );
    const rid_b = Array.from( Material.ridColor( [ ...pick._gpu_layer_rids ].find( ( [ , layer ] ) => layer === b )[0], GeoMath.createVector4() ) );
    expect( rid_a ).not.toEqual( rid_b );

    const summary = frames.map( f => [ f.name, f.call, f.render_target, f.target, f.rid ] );
    expect( summary ).toEqual( [
        [ "a", "compute", GpuLayer.RenderTarget.RID, pick_target, rid_a ],
        [ "a", "draw",    GpuLayer.RenderTarget.RID, pick_target, rid_a ],
        [ "b", "compute", GpuLayer.RenderTarget.RID, pick_target, rid_b ],
        [ "b", "draw",    GpuLayer.RenderTarget.RID, pick_target, rid_b ],
        [ "a", "compute", GpuLayer.RenderTarget.SCENE, scene_target, null ],
        [ "a", "draw",    GpuLayer.RenderTarget.SCENE, scene_target, null ],
        [ "b", "compute", GpuLayer.RenderTarget.SCENE, scene_target, null ],
        [ "b", "draw",    GpuLayer.RenderTarget.SCENE, scene_target, null ],
    ] );
} );


/** `callback` を投げるレイヤー。呼ばれるたびに `log` へ名前を積む */
function throwingLayer( name, log, callback, pickable = false )
{
    const layer = createLayer( name, log, [], pickable );
    const original = layer[callback];
    layer[callback] = function ( ...args ) {
        original.apply( this, args );
        throw new Error( `${name} ${callback} failed` );
    };
    return layer;
}

/** ログを `code`・`level`・`source`・`feature`・`message`・`target` に絞る */
const summarize = logs => logs.map( ( { code, level, source, feature, message, target } ) => ( { code, level, source, feature, message, target } ) );

const SKIPPED = "; the layer is not drawn in this frame or pick, and the other layers are drawn";

const callbackError = ( callback, message, target ) => ( {
    code: "callback_error", level: "error", source: "rendering", feature: `GpuLayer.${callback}()`, target,
    message: `GpuLayer.${callback}() threw an exception: Error: ${message}${SKIPPED}` } );

const drawError = ( message, target ) => ( {
    code: "draw_error", level: "error", source: "rendering", feature: "GpuLayer", target,
    message: `GPU error while drawing a GpuLayer: ${message}${SKIPPED}` } );

/** 開いているエラースコープに、GPU の検証エラーが起きたことにする */
const failInErrorScope = ( device, message ) => {
    const scopes = device.device.error_scopes;
    scopes[scopes.length - 1].error = { message };
};

/** エラースコープの結果 (promise) を受け取らせる */
const settle = () => new Promise( resolve => setTimeout( resolve, 0 ) );

/** デバイスが `Listener.onError` に渡したものを `errors` へ記録する */
const recordErrors = ( device, errors ) => device.setListener( {
    onLost() {},
    onError: ( message, kind, source ) => errors.push( { message, kind, source } ),
} );


test( "a throwing onCompute skips the onDraw of that layer, submits none of its commands, and the next layer is submitted", () => {
    const log = [];
    const device = createRecordingDevice( log );
    const a = throwingLayer( "a", log, "onCompute" );
    const b = createLayer( "b", log, [] );

    const stage = createStage( RenderStage.SceneRenderStage, device, [ a, b ], SCENE_PASS() );
    const logs = collectLogs( stage._viewer );
    expect( () => stage._encodeGpuLayers() ).not.toThrow();
    expect( log ).toEqual( [
        "onCompute:a:scene", "writeBuffer:a.compute", "beginComputePass#0", "endComputePass#0",
        ...layerCall( "b", "scene", 1 ),
    ] );
    expect( summarize( logs ) ).toEqual( [ callbackError( "onCompute", "a onCompute failed", a ) ] );
    expect( device.device.error_scopes ).toEqual( [] );
} );


test( "an onCompute that throws with its compute pass still open loses only its own commands and leaves no pass counted as open", () => {
    const log = [];
    const device = createRecordingDevice( log );
    const a = {
        onCompute( frame, context ) {
            context.beginComputePass( "a" );
            throw new Error( "a failed with an open pass" );
        },
        onDraw() { log.push( "onDraw:a" ); },
    };
    const b = createLayer( "b", log, [] );

    const stage = createStage( RenderStage.SceneRenderStage, device, [ a, b ], SCENE_PASS() );
    const logs = collectLogs( stage._viewer );
    stage._encodeGpuLayers();
    expect( log ).toEqual( [ "beginComputePass#0", ...layerCall( "b", "scene", 1 ) ] );
    expect( device._open_passes ).toBe( 0 );
    expect( summarize( logs ) ).toEqual( [ callbackError( "onCompute", "a failed with an open pass", a ) ] );
} );


test( "a throwing onDraw submits none of the commands of that layer, and the next layer is submitted", () => {
    const log = [];
    const device = createRecordingDevice( log );
    const a = throwingLayer( "a", log, "onDraw" );
    const b = createLayer( "b", log, [] );

    const stage = createStage( RenderStage.SceneRenderStage, device, [ a, b ], SCENE_PASS() );
    const logs = collectLogs( stage._viewer );
    expect( () => stage._encodeGpuLayers() ).not.toThrow();
    expect( log ).toEqual( [
        "onCompute:a:scene", "writeBuffer:a.compute", "beginComputePass#0", "endComputePass#0",
        // DrawPass はパスを閉じるが、エンコーダは送らずに捨てる
        "beginRenderPass#0", "onDraw:a:scene", "writeBuffer:a.draw", "endRenderPass#0",
        ...layerCall( "b", "scene", 1 ),
    ] );
    expect( device._open_passes ).toBe( 0 );
    expect( summarize( logs ) ).toEqual( [ callbackError( "onDraw", "a onDraw failed", a ) ] );
} );


test( "layers that throw on every call submit nothing and are logged once per layer and callback over two frames", () => {
    const log = [];
    const device = createRecordingDevice( log );
    const a = throwingLayer( "a", log, "onCompute" );
    const b = throwingLayer( "b", log, "onDraw" );
    const c = throwingLayer( "c", log, "onDraw" );

    const stage = createStage( RenderStage.SceneRenderStage, device, [ a, b, c ], SCENE_PASS() );
    const logs = collectLogs( stage._viewer );
    stage._encodeGpuLayers();
    stage._encodeGpuLayers();
    expect( log.filter( entry => entry.startsWith( "submit" ) || entry.startsWith( "finish" ) ) ).toEqual( [] );
    // 失敗した次の回もコールバックは呼ばれる
    expect( log.filter( entry => entry === "onCompute:a:scene" ) ).toHaveLength( 2 );
    expect( summarize( logs ) ).toEqual( [ callbackError( "onCompute", "a onCompute failed", a ),
                                           callbackError( "onDraw", "b onDraw failed", b ),
                                           callbackError( "onDraw", "c onDraw failed", c ) ] );
} );


test( "a throwing pickable layer in a pick call is logged, does not reach the caller of the pick, and does not stop the other layer", () => {
    const log = [];
    const device = createRecordingDevice( log );
    const a = throwingLayer( "a", log, "onCompute", true );
    const b = createLayer( "b", log, [], true );

    const stage = createStage( RenderStage.PickRenderStage, device, [ a, b ], PICK_PASS() );
    const logs = collectLogs( stage._viewer );
    expect( () => stage._encodeGpuLayers() ).not.toThrow();
    expect( log.slice( 4 ) ).toEqual( layerCall( "b", "rid", 1 ) );
    expect( summarize( logs ) ).toEqual( [ callbackError( "onCompute", "a onCompute failed", a ) ] );
} );


test( "a GPU validation error in the commands of a layer is sent to the device listener with the layer as its source, apart from the next layer", async () => {
    const log = [];
    const device = createRecordingDevice( log );
    const errors = [];
    recordErrors( device, errors );
    const a = createLayer( "a", log, [] );
    const draw = a.onDraw;
    a.onDraw = function ( ...args ) { draw.apply( this, args ); failInErrorScope( device, "a draws without a pipeline" ); };
    const b = createLayer( "b", log, [] );

    const stage = createStage( RenderStage.SceneRenderStage, device, [ a, b ], SCENE_PASS() );
    stage._encodeGpuLayers();
    stage._encodeGpuLayers();
    await settle();
    // 検証で失敗するバッファも送る (無効なバッファは GPU が捨てる)。ほかのレイヤーとは別の送信
    expect( log.filter( entry => entry.startsWith( "submit" ) ) ).toEqual( [ "submit#0", "submit#1", "submit#2", "submit#3" ] );
    // まとめるのは受け手 (Viewer.logGpuLayerFailure)。デバイスは回ごとに渡す
    expect( errors ).toEqual( [ { message: "a draws without a pipeline", kind: Device.ErrorKind.VALIDATION, source: a },
                                { message: "a draws without a pipeline", kind: Device.ErrorKind.VALIDATION, source: a } ] );
    expect( device.device.error_scopes ).toEqual( [] );
} );


test( "a GPU validation error raised before a callback throws is also sent with the layer as its source", async () => {
    const device = createRecordingDevice( [] );
    const errors = [];
    recordErrors( device, errors );
    const a = { onDraw() { failInErrorScope( device, "bad bind group" ); throw new Error( "a failed" ); } };

    const stage = createStage( RenderStage.SceneRenderStage, device, [ a ], SCENE_PASS() );
    const logs = collectLogs( stage._viewer );
    stage._encodeGpuLayers();
    await settle();
    expect( errors ).toEqual( [ { message: "bad bind group", kind: Device.ErrorKind.VALIDATION, source: a } ] );
    expect( summarize( logs ) ).toEqual( [ callbackError( "onDraw", "a failed", a ) ] );
} );


test( "logGpuLayerFailure logs a GPU error once per layer as draw_error with the layer as the target", () => {
    const device = createRecordingDevice( [] );
    const a = createLayer( "a", [], [] );
    const b = createLayer( "b", [], [] );
    const viewer = createStage( RenderStage.SceneRenderStage, device, [ a, b ], SCENE_PASS() )._viewer;
    const logs = collectLogs( viewer );

    viewer.logGpuLayerFailure( a, { gpu_error: "first" } );
    viewer.logGpuLayerFailure( a, { gpu_error: "second" } );
    viewer.logGpuLayerFailure( b, { gpu_error: "first" } );
    expect( summarize( logs ) ).toEqual( [ drawError( "first", a ), drawError( "first", b ) ] );
} );


test( "an exception thrown by mapray itself while a layer is encoded is thrown to the caller and is not logged as the layer's", () => {
    const log = [];
    const device = createRecordingDevice( log );
    const create = device.device.createCommandEncoder;
    device.device.createCommandEncoder = () => {
        const encoder = create();
        encoder.beginRenderPass = () => { throw new Error( "mapray failed" ); };
        return encoder;
    };
    const a = createLayer( "a", log, [] );

    const stage = createStage( RenderStage.SceneRenderStage, device, [ a ], SCENE_PASS() );
    const logs = collectLogs( stage._viewer );
    expect( () => stage._encodeGpuLayers() ).toThrow( "mapray failed" );
    expect( logs ).toEqual( [] );
    expect( device.device.error_scopes ).toEqual( [] );
    expect( device._open_passes ).toBe( 0 );
} );


describe( "WebGPUDevice.submitIsolated", () => {

    test( "submits the pending commands first, then the commands of the body in their own submit, and a submit inside the body sends nothing", () => {
        const log = [];
        const device = createRecordingDevice( log );
        // getter がエンコーダを作るので、読むだけで送っていないコマンドがある状態になる
        void device.command_encoder;
        device.submitIsolated( {}, () => {
            void device.command_encoder;
            device.submit();
            log.push( "after the inner submit" );
        } );
        expect( log ).toEqual( [ "finish#0", "submit#0", "after the inner submit", "finish#1", "submit#1" ] );
    } );

    test( "a throwing body submits nothing of its own, rethrows, closes the error scope and restores the open pass count", () => {
        const log = [];
        const device = createRecordingDevice( log );
        expect( () => device.submitIsolated( {}, () => {
            device.beginComputePass( "left open" );
            throw new Error( "body failed" );
        } ) ).toThrow( "body failed" );
        expect( log ).toEqual( [ "beginComputePass#0" ] );
        expect( device._open_passes ).toBe( 0 );
        expect( device.device.error_scopes ).toEqual( [] );
        // 捨てたエンコーダは使わない。送信も元に戻る
        expect( device.command_encoder.id ).toBe( 1 );
        device.submit();
        expect( log.slice( -2 ) ).toEqual( [ "finish#1", "submit#1" ] );
    } );

    test( "a validation error raised inside the body reaches the listener with the source, and no error reaches it without one", async () => {
        const device = createRecordingDevice( [] );
        const errors = [];
        recordErrors( device, errors );
        const source = {};
        device.submitIsolated( source, () => failInErrorScope( device, "invalid" ) );
        device.submitIsolated( source, () => {} );
        await settle();
        expect( errors ).toEqual( [ { message: "invalid", kind: Device.ErrorKind.VALIDATION, source } ] );
    } );

    test( "a pass left open by a body that returns is counted as closed after the submit, and the deferred mipmap generation goes to a new encoder", () => {
        const log = [];
        const device = createRecordingDevice( log );
        device.submitIsolated( {}, () => {
            device.beginComputePass( "left open" );
            device._deferred_mipmaps.push( () => log.push( `mipmap on #${device.command_encoder.id} with ${device._open_passes} open` ) );
        } );
        expect( device._open_passes ).toBe( 0 );
        expect( log ).toEqual( [ "beginComputePass#0", "finish#0", "submit#0", "mipmap on #1 with 0 open" ] );
    } );

    test( "a nested call throws", () => {
        const device = createRecordingDevice( [] );
        expect( () => device.submitIsolated( {}, () => device.submitIsolated( {}, () => {} ) ) ).toThrow( /cannot be nested/ );
        expect( device.device.error_scopes ).toEqual( [] );
    } );

} );


test( "a hidden GPU_LAYER category calls no layer in either stage, and exclude_category skips the layers in that pick", () => {
    const log = [];
    const device = createRecordingDevice( log );
    const layer = createLayer( "a", log, [], true );

    createStage( RenderStage.SceneRenderStage, device, [ layer ], SCENE_PASS(), { visible: false } )._encodeGpuLayers();
    createStage( RenderStage.PickRenderStage, device, [ layer ], PICK_PASS(), { visible: false } )._encodeGpuLayers();
    createStage( RenderStage.PickRenderStage, device, [ layer ], PICK_PASS(),
                 { pick_option: { exclude_category: [ Viewer.Category.GPU_LAYER ] } } )._encodeGpuLayers();
    expect( log ).toEqual( [] );
} );


test( "Viewer.pick renders one pick stage, and the pick stage runs its drawing once", () => {
    const PickRenderStage = RenderStage.PickRenderStage;
    const renders = [];
    const viewer = withLogger( Object.create( Viewer.prototype ) );
    Object.assign( viewer, { _rendering_lost: false, _glenv: { invalidateStateCache() {} } } );
    RenderStage.PickRenderStage = class {
        render() { renders.push( "pick" ); }
        get pick_result() { return undefined; }
    };
    try {
        viewer.pick( [ 1, 2 ] );
        viewer.pick( [ 3, 4 ] );
    }
    finally {
        RenderStage.PickRenderStage = PickRenderStage;
    }
    expect( renders ).toEqual( [ "pick", "pick" ] );

    const stage = Object.assign( Object.create( PickRenderStage.prototype ), {
        _viewer: {},
        _pick_tool: { beforeRender() {}, afterRender() {}, readDepth: () => null },
        _rendering_cancel: false,
        _render: jest.fn(),
    } );
    stage.render();
    expect( stage._render ).toHaveBeenCalledTimes( 1 );
} );
