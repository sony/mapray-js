// ログ (Viewer.addEventListenerForLog) の形・順序・console への出力

import Viewer from "../dist/es/Viewer";
import Scene from "../dist/es/Scene";
import RenderStage from "../dist/es/RenderStage";
import { MaprayError, logOnce, markOnce, forgetOnce } from "../dist/es/MaprayError";
import Logger from "../dist/es/Logger";
import { withLogger, collectLogs } from "./helpers/logs";


const CODE = Viewer.LogCode;
const SceneRenderStage = RenderStage.SceneRenderStage;
const PickRenderStage = RenderStage.PickRenderStage;


/** viewer へ転送する本物の Scene.log を持つ scene */
function createScene( viewer )
{
    const scene = Object.create( Scene.prototype );
    scene._viewer = viewer;
    return scene;
}


function log( viewer, code, message, options, source )
{
    viewer.log( new MaprayError( code, message, options ), source );
}


test( "Viewer.LogCode lists every reason code", () => {
    expect( Object.values( CODE ).sort() ).toEqual( [
        "unsupported_extension", "unsupported_format", "unsupported_feature", "rejected_url",
        "invalid_value", "invalid_state", "unknown_key", "duplicate_id",
        "missing_reference", "missing_option", "missing_capability", "exceeded_limit", "insufficient_memory", "disabled_feature",
        "fetch_error", "parse_error", "shader_error", "draw_error", "callback_error",
    ].sort() );
} );


test( "Viewer.LogLevel and Viewer.LogSource list every value", () => {
    expect( Object.values( Viewer.LogLevel ).sort() ).toEqual( [ "error", "info", "warning" ] );
    expect( Object.values( Viewer.LogSource ).sort() ).toEqual( [ "b3d", "entity", "gaussian_splat", "gltf", "point_cloud", "rendering", "scene_file", "scene_graph", "tiles_3d" ] );
} );


test( "MaprayError.toLogItem leaves out the keys that have no value and defaults to warning", () => {
    const target = {};
    expect( new MaprayError( CODE.FETCH_ERROR, "plain" ).toLogItem( "gltf" ) )
        .toStrictEqual( { level: "warning", source: "gltf", code: "fetch_error", message: "plain" } );
    expect( new MaprayError( CODE.FETCH_ERROR, "full", { level: "error", source: "tiles_3d", feature: "f", url: "https://example.com/a", target } ).toLogItem( "gltf" ) )
        .toStrictEqual( { level: "error", source: "tiles_3d", code: "fetch_error", message: "full", feature: "f", url: "https://example.com/a", target } );
} );


test( "a log from the scene reaches the viewer listener with the code, level, source, feature and target", () => {
    const viewer = withLogger();
    const received = collectLogs( viewer );
    const node = {};

    createScene( viewer ).log( new MaprayError( CODE.SHADER_ERROR, "not drawn", { feature: "shader", target: node, level: "error" } ) );

    expect( received ).toEqual( [ { level: "error", source: "rendering", code: "shader_error", message: "not drawn", feature: "shader", target: node } ] );
} );


test( "the source given to log() is used only when the error has none", () => {
    const viewer = withLogger();
    const received = collectLogs( viewer );

    log( viewer, CODE.INVALID_VALUE, "a", {}, "scene_file" );
    log( viewer, CODE.INVALID_VALUE, "b", { source: "gltf" }, "scene_file" );

    expect( received.map( item => item.source ) ).toEqual( [ "scene_file", "gltf" ] );
} );


test( "the same problem logged twice is delivered twice", () => {
    const viewer = withLogger();
    const received = collectLogs( viewer );
    const node = {};

    log( viewer, CODE.SHADER_ERROR, "not drawn", { feature: "shader", target: node, level: "error" } );
    log( viewer, CODE.SHADER_ERROR, "not drawn", { feature: "shader", target: node, level: "error" } );

    expect( received ).toHaveLength( 2 );
} );


test( "logs made while a frame is drawn are delivered after the frame", () => {
    const viewer = withLogger();
    const received = collectLogs( viewer );
    const notifier = viewer._logger;

    notifier.beginFrame();
    log( viewer, CODE.MISSING_CAPABILITY, "in frame", { feature: "a" } );
    expect( received ).toEqual( [] );
    notifier.endFrame();
    expect( received.map( info => info.message ) ).toEqual( [ "in frame" ] );

    log( viewer, CODE.MISSING_CAPABILITY, "outside", { feature: "b" } );
    expect( received.map( info => info.message ) ).toEqual( [ "in frame", "outside" ] );
} );


test( "a frame that ended with an exception delivers its logs when the next frame begins", () => {
    const viewer = withLogger();
    const received = collectLogs( viewer );
    const notifier = viewer._logger;

    notifier.beginFrame();
    log( viewer, CODE.MISSING_CAPABILITY, "left over", { feature: "a" } );
    notifier.beginFrame();

    expect( received.map( info => info.message ) ).toEqual( [ "left over" ] );
    notifier.endFrame();
} );


/**
 * 本物の _updateFrame を GL に触れない最小の viewer で回すための組。公開 API で 1 フレームだけ回す手段が無い。
 * RenderStage.SceneRenderStage は呼び出し側が差し替える (使い終えたら元に戻す)。
 */
function createFrameViewer( received, onRenderCallback = () => {}, order = [] )
{
    const viewer = withLogger( Object.create( Viewer.prototype ) );
    viewer.addEventListenerForLog( info => { received.push( info.message ); } );
    const scene = createScene( viewer );
    scene.updateGlobalClock = () => {};
    Object.assign( viewer, {
        _is_destroyed: false,
        _frame_number: 0,
        _scene: scene,
        _perf_monitor: { beginFrame() {}, beginCpu() {}, endCpu() {}, endFrame() {},
                         gpu: { begin: label => { order.push( "begin " + label ); }, end: label => { order.push( "end " + label ); } } },
        _checkRenderingLost: () => false,
        _updateTime: () => 0.016,
        _requestNextFrame() {},
        _updateCanvasSize() {},
        _glenv: { device: { lost: false, beginFrame() {}, resolveCanvas: () => { order.push( "resolveCanvas" ); } }, invalidateStateCache() {} },
        _render_callback: { onUpdateFrameInner: () => {
            scene.log( new MaprayError( CODE.MISSING_CAPABILITY, "from the render callback", { feature: "a" } ) );
            onRenderCallback();
        } },
        _decideHDRPipeline: () => ( { enabled: false } ),
        _extra_render() {},
        _postProcess() { order.push( "postProcess" ); },
        _updateLoadStatus() {},
        _attribution_controller: { updateDataAttributions() {} },
        _finishDebugStats() {},
    } );
    return { viewer, scene };
}


test( "a log made during Viewer._updateFrame reaches the listener only after the frame", () => {
    const received = [];
    const seen_in_frame = [];
    const { viewer, scene } = createFrameViewer( received, () => { seen_in_frame.push( received.length ); } );
    RenderStage.SceneRenderStage = class {
        render() {
            scene.log( new MaprayError( CODE.SHADER_ERROR, "from drawing", { feature: "b", level: "error" } ) );
            seen_in_frame.push( received.length );
        }
    };
    try {
        viewer._updateFrame();
    }
    finally {
        RenderStage.SceneRenderStage = SceneRenderStage;
    }

    expect( seen_in_frame ).toEqual( [ 0, 0 ] );
    expect( received ).toEqual( [ "from the render callback", "from drawing" ] );
} );


test( "Viewer._updateFrame delivers the logs of a frame whose drawing threw, and the next frame loses and repeats none", () => {
    const received = [];
    const { viewer, scene } = createFrameViewer( received );
    let fail = true;
    RenderStage.SceneRenderStage = class {
        render() {
            scene.log( new MaprayError( CODE.SHADER_ERROR, "cause of the failure", { feature: "b", level: "error" } ) );
            if ( fail ) throw new Error( "draw failed" );
        }
    };
    try {
        expect( () => viewer._updateFrame() ).toThrow( "draw failed" );
        // 例外が出たフレームの終わりで届く。次のフレームを待たない
        expect( received ).toEqual( [ "from the render callback", "cause of the failure" ] );

        fail = false;
        viewer._updateFrame();
        expect( received ).toEqual( [
            "from the render callback", "cause of the failure",
            "from the render callback", "cause of the failure",
        ] );
    }
    finally {
        RenderStage.SceneRenderStage = SceneRenderStage;
    }
} );


/** 本物の Viewer.pick を GL に触れない最小の viewer で呼ぶための組。RenderStage.PickRenderStage は呼び出し側が差し替える */
function createPickViewer( received )
{
    const viewer = withLogger( Object.create( Viewer.prototype ) );
    viewer.addEventListenerForLog( info => { received.push( info.message ); } );
    Object.assign( viewer, {
        _rendering_lost: false,
        _glenv: { invalidateStateCache() {} },
    } );
    return { viewer, scene: createScene( viewer ) };
}


/** render() で `onRender` を呼ぶ PickRenderStage に差し替えて `run` を実行する */
function withPickRender( onRender, run )
{
    RenderStage.PickRenderStage = class {
        render() { onRender(); }
        get pick_result() { return undefined; }
    };
    try {
        run();
    }
    finally {
        RenderStage.PickRenderStage = PickRenderStage;
    }
}


test( "a log made while Viewer.pick draws reaches the listener after the drawing and before pick returns", () => {
    const received = [];
    const seen_in_render = [];
    const { viewer, scene } = createPickViewer( received );
    withPickRender( () => {
        scene.log( new MaprayError( CODE.INVALID_VALUE, "from picking", { feature: "a" } ) );
        seen_in_render.push( received.length );
    }, () => {
        expect( viewer.pick( [ 1, 2 ] ) ).toBeUndefined();
    } );

    expect( seen_in_render ).toEqual( [ 0 ] );
    expect( received ).toEqual( [ "from picking" ] );
} );


test( "Viewer.pick gets the position and the feature id of the pick result with the same camera even if a listener moves it", () => {
    const received = [];
    const { viewer, scene } = createPickViewer( received );
    const camera = { moved: false, getRay() { return { moved: this.moved }; } };
    viewer._camera = camera;
    viewer.addEventListenerForLog( () => { camera.moved = true; } );
    const b3d_scene = {};
    // 地物の詳細はシーン未設定の B3D の結果からレイで取り直す
    viewer.pickWithRay = ray => ( {
        category: Viewer.Category.B3D_SCENE, distance: 1, position: [ 0, 0, 0 ], b3d_scene,
        feature_id: [ ray.moved ? 2 : 1, 0 ],
    } );
    RenderStage.PickRenderStage = class {
        render() {
            scene.log( new MaprayError( CODE.INVALID_VALUE, "from picking", { feature: "a" } ) );
            this._result = { category: Viewer.Category.B3D_SCENE, distance: 1, position: [ camera.moved ? 2 : 1, 0, 0 ] };
        }
        get pick_result() { return this._result; }
    };
    let result;
    try {
        result = viewer.pick( [ 1, 2 ] );
    }
    finally {
        RenderStage.PickRenderStage = PickRenderStage;
    }

    expect( received ).toEqual( [ "from picking" ] );
    expect( camera.moved ).toBe( true );
    expect( result.position ).toEqual( [ 1, 0, 0 ] );
    expect( result.b3d_scene ).toBe( b3d_scene );
    expect( result.feature_id ).toEqual( [ 1, 0 ] );
} );


test( "Viewer.pick delivers the logs of a drawing that threw before the exception leaves pick", () => {
    const received = [];
    const seen_in_render = [];
    const { viewer, scene } = createPickViewer( received );
    withPickRender( () => {
        scene.log( new MaprayError( CODE.DRAW_ERROR, "cause of the failure", { feature: "a", level: "error" } ) );
        seen_in_render.push( received.length );
        throw new Error( "pick failed" );
    }, () => {
        expect( () => viewer.pick( [ 1, 2 ] ) ).toThrow( "pick failed" );
    } );

    expect( seen_in_render ).toEqual( [ 0 ] );
    expect( received ).toEqual( [ "cause of the failure" ] );

    log( viewer, CODE.MISSING_CAPABILITY, "after the pick", { feature: "b" } );
    expect( received ).toEqual( [ "cause of the failure", "after the pick" ] );
} );


test( "Viewer.pick called while a frame is drawn leaves the logs for the end of the frame", () => {
    const received = [];
    const seen_in_frame = [];
    const { viewer, scene } = createFrameViewer( received, () => {
        viewer.pick( [ 1, 2 ] );
        seen_in_frame.push( received.length );
        scene.log( new MaprayError( CODE.MISSING_CAPABILITY, "after the pick", { feature: "c" } ) );
        seen_in_frame.push( received.length );
    } );
    viewer._rendering_lost = false;
    RenderStage.SceneRenderStage = class { render() {} };
    try {
        withPickRender( () => {
            scene.log( new MaprayError( CODE.INVALID_VALUE, "from picking", { feature: "b" } ) );
        }, () => {
            viewer._updateFrame();
        } );
    }
    finally {
        RenderStage.SceneRenderStage = SceneRenderStage;
    }

    expect( seen_in_frame ).toEqual( [ 0, 0 ] );
    expect( received ).toEqual( [ "from the render callback", "from picking", "after the pick" ] );
} );


test( "Viewer logs the missing HDR render target once however many frames ask for the pipeline", () => {
    const viewer = withLogger( Object.create( Viewer.prototype ) );
    const received = collectLogs( viewer );
    Object.assign( viewer, {
        _render_effects: { __isPipelineRequired: () => true },
        _atmosphere: undefined,
        _glenv: { supports_hdr_render_target: false },
        _hdr_decision: { enabled: false, quality: "medium", unsupported: false },
        _logged_hdr_unsupported: false,
    } );

    for ( let frame = 0; frame < 3; ++frame ) {
        expect( viewer._decideHDRPipeline().enabled ).toBe( false );
    }

    expect( received.map( info => [ info.code, info.feature, info.source, info.level ] ) )
        .toEqual( [ [ "missing_capability", "HDR rendering", "rendering", "warning" ] ] );
    expect( received[0].message ).toMatch( /^the GPU cannot render to floating-point color targets/ );
} );


test( "a log made inside a listener is delivered after the current log reaches every listener", () => {
    const viewer = withLogger();
    const order = [];
    viewer.addEventListenerForLog( info => {
        order.push( "first: " + info.message );
        if ( info.message === "outer" ) log( viewer, CODE.INVALID_STATE, "nested", { feature: "nested" } );
    } );
    viewer.addEventListenerForLog( info => { order.push( "second: " + info.message ); } );

    log( viewer, CODE.INVALID_STATE, "outer", { feature: "outer" } );

    expect( order ).toEqual( [ "first: outer", "second: outer", "first: nested", "second: nested" ] );
} );


test( "a listener that logs every log it receives is stopped at the nesting limit with one console.error", () => {
    const viewer = withLogger();
    const error = jest.spyOn( console, "error" ).mockImplementation( () => {} );
    try {
        let received = 0;
        viewer.addEventListenerForLog( () => {
            ++received;
            log( viewer, CODE.INVALID_STATE, "from the listener", { feature: "echo" } );
        } );

        log( viewer, CODE.INVALID_STATE, "first", { feature: "a" } );
        // 深さ 0 のログと、深さ 1 から MAX_NESTING までの連鎖が届く
        expect( received ).toBe( Logger.MAX_NESTING + 1 );
        expect( error ).toHaveBeenCalledTimes( 1 );

        // 次のログの連鎖も同じ深さで止まり、console.error は増えない
        log( viewer, CODE.INVALID_STATE, "second", { feature: "b" } );
        expect( received ).toBe( 2 * ( Logger.MAX_NESTING + 1 ) );
        expect( error ).toHaveBeenCalledTimes( 1 );
    }
    finally {
        error.mockRestore();
    }
} );


test( "logs that are not a chain of listener logs are all delivered however many there are", () => {
    const viewer = withLogger();
    const error = jest.spyOn( console, "error" ).mockImplementation( () => {} );
    try {
        const COUNT = 100000;
        let received = 0;
        viewer.addEventListenerForLog( info => {
            ++received;
            // 1 件のログから、深さ 1 のログを COUNT 件出す
            if ( info.message === "burst" ) {
                for ( let i = 0; i < COUNT; ++i ) log( viewer, CODE.INVALID_STATE, "from the listener", { feature: "burst" } );
            }
        } );

        // 1 フレームに COUNT 件
        viewer._logger.beginFrame();
        for ( let i = 0; i < COUNT; ++i ) log( viewer, CODE.EXCEEDED_LIMIT, "in frame", { feature: "frame" } );
        viewer._logger.endFrame();
        expect( received ).toBe( COUNT );

        log( viewer, CODE.INVALID_STATE, "burst", { feature: "burst" } );
        expect( received ).toBe( 2 * COUNT + 1 );
        expect( error ).not.toHaveBeenCalled();
    }
    finally {
        error.mockRestore();
    }
} );


test( "a listener registered twice is called once and removed by one call", () => {
    const viewer = withLogger();
    const received = [];
    const listener = info => { received.push( info.message ); };
    viewer.addEventListenerForLog( listener );
    viewer.addEventListenerForLog( listener );

    log( viewer, CODE.INVALID_STATE, "once", { feature: "a" } );
    expect( received ).toEqual( [ "once" ] );

    viewer.removeEventListenerForLog( listener );
    const warn = jest.spyOn( console, "warn" ).mockImplementation( () => {} );
    try {
        log( viewer, CODE.INVALID_STATE, "after removal", { feature: "b" } );
        expect( received ).toEqual( [ "once" ] );
        expect( warn ).toHaveBeenCalledTimes( 1 );
    }
    finally {
        warn.mockRestore();
    }
} );


test( "a listener removed by an earlier listener during dispatch is not called", () => {
    const viewer = withLogger();
    const received = [];
    const removed = info => { received.push( "removed: " + info.message ); };
    viewer.addEventListenerForLog( () => { viewer.removeEventListenerForLog( removed ); } );
    viewer.addEventListenerForLog( removed );
    viewer.addEventListenerForLog( info => { received.push( "kept: " + info.message ); } );

    log( viewer, CODE.INVALID_STATE, "first", { feature: "a" } );
    log( viewer, CODE.INVALID_STATE, "second", { feature: "b" } );

    expect( received ).toEqual( [ "kept: first", "kept: second" ] );
} );


test.each( [
    [ "error", "error" ],
    [ "warning", "warn" ],
    [ "info", "info" ],
] )( "without listeners a %s log goes to console.%s with the mapray prefix", ( level, method ) => {
    const viewer = withLogger();
    const spy = jest.spyOn( console, method ).mockImplementation( () => {} );
    try {
        log( viewer, CODE.INVALID_VALUE, "bad value", { feature: "range", level } );
        expect( spy.mock.calls ).toEqual( [ [ "mapray: bad value" ] ] );
    }
    finally {
        spy.mockRestore();
    }
} );


test( "a listener that throws is logged to console.error and does not stop the other listeners", () => {
    const viewer = withLogger();
    const failure = new Error( "listener failed" );
    const error = jest.spyOn( console, "error" ).mockImplementation( () => {} );
    const warn = jest.spyOn( console, "warn" ).mockImplementation( () => {} );
    try {
        viewer.addEventListenerForLog( () => { throw failure; } );
        const received = collectLogs( viewer );

        log( viewer, CODE.PARSE_ERROR, "broken" );
        log( viewer, CODE.PARSE_ERROR, "broken again", { feature: "b" } );

        expect( received.map( info => info.message ) ).toEqual( [ "broken", "broken again" ] );
        expect( error.mock.calls ).toEqual( [
            [ "mapray: a log listener threw an exception", failure ],
            [ "mapray: a log listener threw an exception", failure ],
        ] );
        expect( warn ).not.toHaveBeenCalled();
    }
    finally {
        error.mockRestore();
        warn.mockRestore();
    }
} );


test( "credentials are removed from the url and from the message", () => {
    const viewer = withLogger();
    const received = collectLogs( viewer );
    const url = "https://example.com/model.glb?key=SECRET&x=1";

    log( viewer, CODE.FETCH_ERROR, "glTF load failed: " + url, { url } );

    expect( received[0].url ).not.toContain( "SECRET" );
    expect( received[0].message ).not.toContain( "SECRET" );
    expect( received[0].url ).toContain( "x=1" );
} );


test( "credentials in userinfo, token and signature queries are removed from every URL in the url and the message", () => {
    const viewer = withLogger();
    const received = collectLogs( viewer );
    const url = "https://user:PASSWORD@example.com/a.glb?token=SECRET1&X-Amz-Signature=SECRET2&x=1";

    log( viewer, CODE.FETCH_ERROR, "failed " + url + " then https://other.example.com/b.glb?access_token=SECRET3&y=2", { url } );

    const text = JSON.stringify( received );
    for ( const secret of [ "PASSWORD", "SECRET1", "SECRET2", "SECRET3" ] ) {
        expect( text ).not.toContain( secret );
    }
    expect( received[0].url ).toContain( "x=1" );
    expect( received[0].message ).toContain( "y=2" );
} );


test( "a MaprayError an application catches from a rejected load holds no credentials in url or message", () => {
    const url = "https://user:PASSWORD@example.com/a.glb?token=SECRET1&x=1";
    const error = new MaprayError( CODE.FETCH_ERROR, "failed " + url, { url } );
    const derived = error.with( { url: url + "&access_token=SECRET2" } );

    for ( const e of [ error, derived ] ) {
        const text = e.url + " " + e.message + " " + String( e );
        for ( const secret of [ "PASSWORD", "SECRET1", "SECRET2" ] ) {
            expect( text ).not.toContain( secret );
        }
    }
    expect( error.url ).toBe( "https://example.com/a.glb?x=1" );
    expect( error.message ).toBe( "failed https://example.com/a.glb?x=1" );
} );


test( "MaprayError.with replaces only the given items", () => {
    const target = {};
    const base = new MaprayError( CODE.FETCH_ERROR, "m", { level: "error", source: "gltf", feature: "f", url: "https://example.com/a", target } );

    const replaced = base.with( { level: "info" } );
    expect( replaced ).not.toBe( base );
    expect( [ replaced.code, replaced.message, replaced.level, replaced.source, replaced.feature, replaced.url, replaced.target ] )
        .toEqual( [ "fetch_error", "m", "info", "gltf", "f", "https://example.com/a", target ] );
    expect( base.level ).toBe( "error" );

    expect( base.with( { source: "tiles_3d", feature: "g", url: "https://example.com/b" } ) )
        .toMatchObject( { level: "error", source: "tiles_3d", feature: "g", url: "https://example.com/b", target } );
} );


test( "MaprayError.codeOf and messageOf read a MaprayError or an Error and otherwise fall back", () => {
    expect( MaprayError.codeOf( new MaprayError( CODE.REJECTED_URL, "m" ), CODE.PARSE_ERROR ) ).toBe( "rejected_url" );
    expect( MaprayError.codeOf( new Error( "m" ), CODE.PARSE_ERROR ) ).toBe( "parse_error" );
    expect( MaprayError.codeOf( "text", CODE.FETCH_ERROR ) ).toBe( "fetch_error" );

    expect( MaprayError.messageOf( new MaprayError( CODE.REJECTED_URL, "from mapray" ) ) ).toBe( "from mapray" );
    expect( MaprayError.messageOf( new Error( "from error" ) ) ).toBe( "from error" );
    expect( MaprayError.messageOf( 42 ) ).toBe( "42" );
    expect( MaprayError.messageOf( { toString: null } ) ).toBe( "a non-Error object was thrown" );
} );


test( "MaprayError.toPlain keeps the code, level, source and feature of a MaprayError and uses the fallback otherwise", () => {
    const error = new MaprayError( CODE.EXCEEDED_LIMIT, "too big", { level: "error", source: "gltf", feature: "accessor_count" } );
    expect( MaprayError.toPlain( error, CODE.PARSE_ERROR ) )
        .toStrictEqual( { code: "exceeded_limit", level: "error", source: "gltf", feature: "accessor_count", message: "Error: too big" } );

    expect( MaprayError.toPlain( new RangeError( "broken" ), CODE.PARSE_ERROR ) )
        .toStrictEqual( { code: "parse_error", level: "warning", source: undefined, feature: undefined, message: "RangeError: broken" } );
} );


test.each( [
    [ "an object with no callable toString", { toString: null } ],
    [ "an object whose toString throws", { toString() { throw new Error( "cannot stringify" ); } } ],
    [ "an object whose primitive conversion throws", { [Symbol.toPrimitive]() { throw new Error( "cannot convert" ); } } ],
    [ "an object with no prototype", Object.create( null ) ],
] )( "MaprayError.toPlain safely serializes %s", ( _name, error ) => {
    expect( MaprayError.toPlain( error, CODE.PARSE_ERROR ) ).toStrictEqual( {
        code: "parse_error", level: "warning", source: undefined, feature: undefined,
        message: "a non-Error object was thrown",
    } );
} );


test( "logOnce logs the same code and feature once per key, and again for another key", () => {
    const logged = [];
    const sink = error => logged.push( error.message );
    const a = {}, b = {};
    logOnce( a, new MaprayError( CODE.INVALID_VALUE, "first", { feature: "f" } ), sink );
    logOnce( a, new MaprayError( CODE.INVALID_VALUE, "second", { feature: "f" } ), sink );
    logOnce( a, new MaprayError( CODE.INVALID_VALUE, "other feature", { feature: "g" } ), sink );
    logOnce( a, new MaprayError( CODE.EXCEEDED_LIMIT, "other code", { feature: "f" } ), sink );
    logOnce( b, new MaprayError( CODE.INVALID_VALUE, "other key", { feature: "f" } ), sink );
    expect( logged ).toEqual( [ "first", "other feature", "other code", "other key" ] );
} );


test( "markOnce is true only for the first time an id is marked on a key, for strings and objects", () => {
    const a = {}, b = {};
    const light = {}, other_light = {};
    expect( markOnce( a, "color red" ) ).toBe( true );
    expect( markOnce( a, "color red" ) ).toBe( false );
    expect( markOnce( a, "color green" ) ).toBe( true );
    expect( markOnce( b, "color red" ) ).toBe( true );
    expect( markOnce( a, light ) ).toBe( true );
    expect( markOnce( a, light ) ).toBe( false );
    expect( markOnce( a, other_light ) ).toBe( true );
    expect( markOnce( b, light ) ).toBe( true );
} );


test( "forgetOnce removes only the given id of the given key", () => {
    const a = {}, b = {};
    const light = {};
    for ( const id of [ "color red", "color green", light ] ) {
        markOnce( a, id );
        markOnce( b, id );
    }
    forgetOnce( a, "color red" );
    forgetOnce( a, light );
    expect( markOnce( a, "color red" ) ).toBe( true );
    expect( markOnce( a, light ) ).toBe( true );
    expect( markOnce( a, "color green" ) ).toBe( false );
    expect( markOnce( b, "color red" ) ).toBe( false );
    expect( markOnce( b, light ) ).toBe( false );
} );


test( "logOnce keeps logging new features of one key however many there are", () => {
    const logged = [];
    const key = {};
    for ( let i = 0; i < 100; ++i ) {
        logOnce( key, new MaprayError( CODE.UNSUPPORTED_EXTENSION, "ext " + i, { feature: "EXT_" + i } ), e => logged.push( e.feature ) );
    }
    expect( logged ).toHaveLength( 100 );
} );


test( "Viewer._updateFrame resolves the canvas under the canvas.resolve label before the addPostProcess callbacks, and not in a frame whose drawing threw", () => {
    const order = [];
    const { viewer } = createFrameViewer( [], () => {}, order );
    let fail = false;
    RenderStage.SceneRenderStage = class {
        render() { if ( fail ) throw new Error( "draw failed" ); }
    };
    try {
        viewer._updateFrame();
        const resolve = [ "begin canvas.resolve", "resolveCanvas", "end canvas.resolve" ];
        expect( order ).toEqual( [ ...resolve, "postProcess" ] );

        order.length = 0;
        fail = true;
        expect( () => viewer._updateFrame() ).toThrow( "draw failed" );
        expect( order ).toEqual( [] );
    }
    finally {
        RenderStage.SceneRenderStage = SceneRenderStage;
    }
} );
