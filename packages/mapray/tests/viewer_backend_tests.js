// Viewer.Option.backend の値と gpu レイヤーのバックエンドの対応
import Viewer from "../dist/es/Viewer";
import Device from "../dist/es/gpu/Device";
import TextureFormat from "../dist/es/gpu/TextureFormat";
import WebGPUDevice from "../dist/es/gpu/webgpu/WebGPUDevice";
import { createWebGPUDeviceStub, withWebGPUGlobals } from "./mocks/glenv-stub.js";
import { withLogger, collectLogs } from "./helpers/logs";


test( "Viewer.Backend has the two values of the gpu layer", () => {
    expect( { ...Viewer.Backend } ).toEqual( { WEBGL2: "webgl2", WEBGPU: "webgpu" } );
} );


test( "each Viewer.Backend maps to the device backend of the same name", () => {
    expect( Viewer._toDeviceBackend( Viewer.Backend.WEBGL2 ) ).toBe( Device.Backend.WEBGL2 );
    expect( Viewer._toDeviceBackend( Viewer.Backend.WEBGPU ) ).toBe( Device.Backend.WEBGPU );
} );


// WebGPU を明示的に選べるようにするため、バックエンドの `"auto"` は受け付けない。
test( "an unknown backend is rejected instead of falling back to WebGL2", () => {
    expect( () => Viewer._toDeviceBackend( "auto" ) ).toThrow( /unknown backend: auto/ );
    expect( () => Viewer._toDeviceBackend( "toString" ) ).toThrow( /unknown backend/ );
} );


test( "Viewer.Antialias has auto and the three methods", () => {
    expect( { ...Viewer.Antialias } ).toEqual( { AUTO: "auto", MSAA: "msaa", FXAA: "fxaa", NONE: "none" } );
} );


// 方式は Viewer の生成時に決まる。Viewer を生成するには DOM とデバイスが要るので、オプションを確かめる内部の関数で見る
test( "an omitted antialias option is auto, and each value is kept", () => {
    expect( Viewer._toAntialias( undefined ) ).toBe( "auto" );
    for ( const value of Object.values( Viewer.Antialias ) ) {
        expect( Viewer._toAntialias( value ) ).toBe( value );
    }
} );


// 以前の真偽値のオプション (canvas_antialias) の値を渡しても、黙って既定にしない
test( "an unknown antialias option is rejected", () => {
    expect( () => Viewer._toAntialias( "smaa" ) ).toThrow( /unknown antialias: smaa/ );
    expect( () => Viewer._toAntialias( true ) ).toThrow( /unknown antialias: true/ );
} );


function createViewerForGpuLayers( backend ) {
    const viewer = withLogger( Object.create( Viewer.prototype ) );
    Object.assign( viewer, {
        _glenv: { backend, get device() { throw new Error( "device is not attached yet" ); } },
        _gpu_layers: [],
        _gpu_layers_attached: new Set(),
        _gpu_layers_attaching: new Map(),
        _init_promise: new Promise( () => {} ),
        _is_destroyed: false,
    } );
    return { viewer, logs: collectLogs( viewer ) };
}


test( "addGpuLayer on WebGL2 warns once per call and registers nothing", () => {
    const { viewer, logs } = createViewerForGpuLayers( Device.Backend.WEBGL2 );
    const attached = [];
    const layer = { onAttach: () => attached.push( "attach" ) };

    viewer.addGpuLayer( layer );
    expect( logs ).toHaveLength( 1 );
    expect( logs[0] ).toMatchObject( { level: "warning", code: "unsupported_feature", feature: "GpuLayer" } );
    expect( logs[0].message ).not.toMatch( /^mapray: / );
    expect( attached ).toEqual( [] );
    expect( viewer._gpu_layers ).toEqual( [] );

    viewer.addGpuLayer( layer );
    expect( logs ).toHaveLength( 2 );
    expect( () => viewer.removeGpuLayer( layer ) ).not.toThrow();
} );


test( "layers added before the device is ready whose onAttach throws are each removed and logged with the layer as the target", async () => {
    const { viewer, logs } = createViewerForGpuLayers( Device.Backend.WEBGPU );
    let ready;
    viewer._init_promise = new Promise( resolve => { ready = resolve; } );
    const a = { onAttach() { throw new Error( "a failed" ); }, onDraw() {} };
    const b = { onAttach() { throw new Error( "b failed" ); }, onDraw() {} };
    const c = { onDraw() {} };
    viewer.addGpuLayer( a );
    viewer.addGpuLayer( b );
    viewer.addGpuLayer( c );
    expect( logs ).toEqual( [] );

    viewer._glenv = { backend: Device.Backend.WEBGPU, has_device: true, device: createWebGPUDeviceStub() };
    ready();
    await new Promise( resolve => setTimeout( resolve, 0 ) );

    const removed = name => `GpuLayer.onAttach() threw an exception: Error: ${name} failed; the layer is removed`;
    expect( logs.map( ( { code, level, feature, target, message } ) => ( { code, level, feature, target, message } ) ) ).toEqual( [
        { code: "callback_error", level: "error", feature: "GpuLayer.onAttach()", target: a, message: removed( "a" ) },
        { code: "callback_error", level: "error", feature: "GpuLayer.onAttach()", target: b, message: removed( "b" ) },
    ] );
    expect( viewer._gpu_layers ).toEqual( [ c ] );
} );


test( "addGpuLayer after the device is ready rethrows the onAttach exception and removes the layer without a log", () => {
    const { viewer, logs } = createViewerForGpuLayers( Device.Backend.WEBGPU );
    viewer._glenv = { backend: Device.Backend.WEBGPU, has_device: true, device: createWebGPUDeviceStub() };
    const a = { onAttach() { throw new Error( "a failed" ); }, onDraw() {} };
    expect( () => viewer.addGpuLayer( a ) ).toThrow( "a failed" );
    expect( viewer._gpu_layers ).toEqual( [] );
    expect( logs ).toEqual( [] );
} );


test( "addGpuLayer on WebGPU registers the layer without a log", () => {
    const { viewer, logs } = createViewerForGpuLayers( Device.Backend.WEBGPU );
    viewer.addGpuLayer( {} );
    expect( logs ).toEqual( [] );
    expect( viewer._gpu_layers ).toHaveLength( 1 );
} );


describe( "Viewer.isBackendSupported", () => {

    const original_gpu = Object.getOwnPropertyDescriptor( navigator, "gpu" );
    const original_get_context = HTMLCanvasElement.prototype.getContext;

    afterEach( () => {
        if ( original_gpu ) Object.defineProperty( navigator, "gpu", original_gpu ); else delete navigator.gpu;
        HTMLCanvasElement.prototype.getContext = original_get_context;
    } );

    function setGpu( gpu, preferred_format = "bgra8unorm" ) {
        const value = gpu && { getPreferredCanvasFormat: () => preferred_format, ...gpu };
        Object.defineProperty( navigator, "gpu", { value, configurable: true } );
    }

    test( "WebGPU is unsupported without navigator.gpu", async () => {
        setGpu( undefined );
        await expect( Viewer.isBackendSupported( Viewer.Backend.WEBGPU ) ).resolves.toBe( false );
    } );

    test( "WebGPU is unsupported when requestAdapter resolves null", async () => {
        setGpu( { requestAdapter: async () => null } );
        await expect( Viewer.isBackendSupported( Viewer.Backend.WEBGPU ) ).resolves.toBe( false );
    } );

    test( "WebGPU is unsupported when requestAdapter throws", async () => {
        setGpu( { requestAdapter: async () => { throw new Error( "denied" ); } } );
        await expect( Viewer.isBackendSupported( Viewer.Backend.WEBGPU ) ).resolves.toBe( false );
    } );

    test( "WebGPU is supported when an adapter is returned", async () => {
        setGpu( { requestAdapter: async () => ( {} ) } );
        await expect( Viewer.isBackendSupported( Viewer.Backend.WEBGPU ) ).resolves.toBe( true );
    } );

    test( "WebGL2 is supported when a context is returned, and the probe context is released", async () => {
        let lost = 0;
        const context = { getExtension: name => ( name === "WEBGL_lose_context" ? { loseContext: () => ++lost } : null ) };
        HTMLCanvasElement.prototype.getContext = function( type ) { return type === "webgl2" ? context : null; };
        await expect( Viewer.isBackendSupported( Viewer.Backend.WEBGL2 ) ).resolves.toBe( true );
        expect( lost ).toBe( 1 );
    } );

    test( "WebGL2 is unsupported when no context is returned", async () => {
        HTMLCanvasElement.prototype.getContext = () => null;
        await expect( Viewer.isBackendSupported( Viewer.Backend.WEBGL2 ) ).resolves.toBe( false );
    } );

    test( "WebGL2 is supported when the context has no WEBGL_lose_context", async () => {
        const context = { getExtension: () => null };
        HTMLCanvasElement.prototype.getContext = function( type ) { return type === "webgl2" ? context : null; };
        await expect( Viewer.isBackendSupported( Viewer.Backend.WEBGL2 ) ).resolves.toBe( true );
    } );

    test( "WebGL2 is unsupported where there is no document", async () => {
        const original_document = Object.getOwnPropertyDescriptor( global, "document" );
        Object.defineProperty( global, "document", { value: undefined, configurable: true } );
        try {
            await expect( Viewer.isBackendSupported( Viewer.Backend.WEBGL2 ) ).resolves.toBe( false );
        }
        finally {
            Object.defineProperty( global, "document", original_document );
        }
    } );

    /** `getContext( "webgpu" )` に `context` を返すキャンバス */
    function webgpuCanvas( context ) {
        return { width: 600, height: 400, getContext: type => ( type === "webgpu" ? context : null ) };
    }

    /** 渡された引数を `requested` に記録し、偽の GPUDevice を返すアダプタ (WebGPU 仕様の GPUAdapter) */
    function recordingAdapter( requested ) {
        const gpu_device = createWebGPUDeviceStub().device;
        return {
            gpu_device,
            features: new Set( [ "timestamp-query", "shader-f16" ] ),
            limits: { maxStorageBufferBindingSize: 1 << 30, maxBufferSize: 2 ** 31, maxTextureDimension2D: 16384, maxBindGroups: 4 },
            requestDevice: async descriptor => { requested.push( descriptor ); return gpu_device; },
        };
    }

    test.each( [
        // case,                                  gpu,                                        context,  message
        [ "there is no navigator.gpu",            () => undefined,                            {},       "It doesn't appear your computer can support WebGPU." ],
        [ "requestAdapter resolves null",         () => ( { requestAdapter: async () => null } ), {},   "Failed to get a WebGPU adapter." ],
        [ "the canvas gives no WebGPU context",   () => ( { requestAdapter: async () => recordingAdapter( [] ) } ), null, "Failed to get a WebGPU canvas context." ],
    ] )( "WebGPUDevice.create rejects with the cause when %s", async ( _, gpu, context, message ) => {
        setGpu( gpu() );
        await expect( WebGPUDevice.create( webgpuCanvas( context ) ) ).rejects.toThrow( message );
    } );

    test( "WebGPUDevice.create asks a high-performance adapter for the features it uses and its limits, and holds the device and the canvas context", async () => {
        const adapter_options = [];
        const requested = [];
        const adapter = recordingAdapter( requested );
        setGpu( { requestAdapter: async options => { adapter_options.push( options ); return adapter; } } );
        const context = { configure: () => {}, unconfigure: () => {} };

        const device = await withWebGPUGlobals( () => WebGPUDevice.create( webgpuCanvas( context ) ) );
        expect( adapter_options ).toEqual( [ { powerPreference: "high-performance" } ] );
        expect( requested ).toEqual( [ {
            requiredFeatures: [ "timestamp-query" ],
            requiredLimits: { maxStorageBufferBindingSize: 1 << 30, maxBufferSize: 2 ** 31, maxTextureDimension2D: 16384 },
        } ] );
        expect( device.device ).toBe( adapter.gpu_device );
        expect( device.context ).toBe( context );

        await withWebGPUGlobals( () => WebGPUDevice.create( webgpuCanvas( context ), { power_preference: "low-power" } ) );
        expect( adapter_options[1] ).toEqual( { powerPreference: "low-power" } );
    } );

    // Firefox は bgra8unorm 以外のキャンバスを読み戻しで表示する
    test.each( [ "bgra8unorm", "rgba8unorm" ] )( "WebGPUDevice.create configures the canvas and the passes drawing to it with the preferred format %s", async preferred => {
        setGpu( { requestAdapter: async () => recordingAdapter( [] ) }, preferred );
        const configurations = [];
        const context = { configure: configuration => { configurations.push( configuration ); }, unconfigure: () => {} };

        const device = await withWebGPUGlobals( () => WebGPUDevice.create( webgpuCanvas( context ) ) );
        expect( device.canvas_format ).toBe( preferred );
        expect( configurations.map( c => c.format ) ).toEqual( [ preferred ] );
        expect( TextureFormat.toWebGPU( device.canvas_render_pass.color[0].format ) ).toBe( preferred );
    } );

    test( "WebGPUDevice.create composites the canvas with premultiplied alpha, as the default WebGL2 context does", async () => {
        const requested = [];
        const adapter = recordingAdapter( requested );
        setGpu( { requestAdapter: async () => adapter } );
        const configurations = [];
        const context = { configure: configuration => { configurations.push( configuration ); }, unconfigure: () => {} };

        await withWebGPUGlobals( () => WebGPUDevice.create( webgpuCanvas( context ) ) );
        expect( configurations.map( c => c.alphaMode ) ).toEqual( [ "premultiplied" ] );
    } );

    // WebGPU は configure のときにキャンバスの寸法を検証する
    test( "WebGPUDevice.create lets the canvas fit the device's maxTextureDimension2D before it configures the context", async () => {
        setGpu( { requestAdapter: async () => recordingAdapter( [] ) } );
        const canvas = webgpuCanvas( null );
        const events = [];
        const context = { configure: () => { events.push( [ "configure", canvas.width, canvas.height ] ); }, unconfigure: () => {} };
        canvas.getContext = () => context;
        const fit_canvas = max => {
            events.push( [ "fit_canvas", max ] );
            canvas.width  = max;
            canvas.height = max / 2;
        };

        const device = await withWebGPUGlobals( () => WebGPUDevice.create( canvas, { fit_canvas } ) );
        // 偽の GPUDevice の maxTextureDimension2D は 8192
        expect( events ).toEqual( [ [ "fit_canvas", 8192 ], [ "configure", 8192, 4096 ] ] );
        expect( device.limits.max_canvas_dimension ).toBe( 8192 );
    } );

    test( "an unknown backend throws synchronously", () => {
        expect( () => Viewer.isBackendSupported( "auto" ) ).toThrow( /unknown backend: auto/ );
    } );

} );


test( "adding another GPU layer from onAttach does not attach the parent twice", () => {
    const { viewer } = createViewerForGpuLayers( Device.Backend.WEBGPU );
    viewer._glenv = { backend: Device.Backend.WEBGPU, has_device: true, device: createWebGPUDeviceStub() };
    const child = { onAttach: jest.fn() };
    const parent = { onAttach: jest.fn( () => viewer.addGpuLayer( child ) ) };

    viewer.addGpuLayer( parent );

    expect( parent.onAttach ).toHaveBeenCalledTimes( 1 );
    expect( child.onAttach ).toHaveBeenCalledTimes( 1 );
    expect( viewer.gpu_layers ).toEqual( [ parent, child ] );
} );


test( "removing a pending GPU layer from onAttach prevents its attachment", async () => {
    const { viewer } = createViewerForGpuLayers( Device.Backend.WEBGPU );
    let ready;
    viewer._init_promise = new Promise( resolve => { ready = resolve; } );
    const pending = { onAttach: jest.fn() };
    viewer.addGpuLayer( { onAttach: () => viewer.removeGpuLayer( pending ) } );
    viewer.addGpuLayer( pending );

    viewer._glenv = { backend: Device.Backend.WEBGPU, has_device: true, device: createWebGPUDeviceStub() };
    ready();
    await viewer._init_promise;

    expect( pending.onAttach ).not.toHaveBeenCalled();
} );


test( "a GPU layer removed during its own attachment detaches after the callback returns", () => {
    const { viewer } = createViewerForGpuLayers( Device.Backend.WEBGPU );
    viewer._glenv = { backend: Device.Backend.WEBGPU, has_device: true, device: createWebGPUDeviceStub() };
    const calls = [];
    const layer = {
        onAttach() {
            viewer.removeGpuLayer( layer );
            calls.push( "attach complete" );
        },
        onDetach() { calls.push( "detach" ); },
    };

    viewer.addGpuLayer( layer );

    expect( calls ).toEqual( [ "attach complete", "detach" ] );
    expect( viewer.gpu_layers ).toEqual( [] );
} );


test( "a layer readded before initialization attaches in the order of its new registration", async () => {
    const { viewer } = createViewerForGpuLayers( Device.Backend.WEBGPU );
    let ready;
    viewer._init_promise = new Promise( resolve => { ready = resolve; } );
    const readded = { onAttach: jest.fn() };
    viewer.addGpuLayer( readded );
    viewer.removeGpuLayer( readded );
    viewer.addGpuLayer( { onAttach: () => viewer.removeGpuLayer( readded ) } );
    viewer.addGpuLayer( readded );

    viewer._glenv = { backend: Device.Backend.WEBGPU, has_device: true, device: createWebGPUDeviceStub() };
    ready();
    await viewer._init_promise;

    expect( readded.onAttach ).not.toHaveBeenCalled();
} );
