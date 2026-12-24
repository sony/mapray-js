// Capture.shoot() の撮影ごとの独立性と、Viewer が描画をやめたときに撮影が終わること。
// jsdom の canvas は画素を持たないので、Dom の Canvas 操作を差し替え、どの撮影のキャンバスから Blob を作ったかで見る。
import Viewer from "../dist/es/Viewer";
import Capture from "../dist/es/Capture";
import LogoController from "../dist/es/LogoController";
import Dom from "../dist/es/util/Dom";


/** 外から resolve / reject できる Promise */
function deferred()
{
    let resolve, reject;
    const promise = new Promise( ( res, rej ) => { resolve = res; reject = rej; } );
    return { promise, resolve, reject };
}


/** マイクロタスクを流した後の Promise の状態。終わらない Promise を await せずに見る */
async function promiseState( promise )
{
    let state = "pending";
    promise.then( () => { state = "fulfilled"; }, () => { state = "rejected"; } );
    for ( let i = 0; i < 20; ++i ) {
        await Promise.resolve();
    }
    return state;
}


/** drawImage と fillRect の呼び出しを記録する 2D コンテキスト */
function createRecordingContext( frame )
{
    const canvas = { frame, width: 300, height: 200 };
    const context = {
        canvas,
        draws: [],
        drawImage( image ) { this.draws.push( image ); },
        fillRect() {},
        fillText() {},
        measureText: () => ( { width: 10, fontBoundingBoxAscent: 8, fontBoundingBoxDescent: 2 } ),
    };
    canvas.context = context;
    return context;
}


/**
 * 実 Viewer の addPostProcess / _postProcess / _notifyRenderingLost を使う Viewer。
 * frame はコピー元のキャンバスに描かれているフレームを表す。
 */
function createViewerStub()
{
    const viewer = Object.create( Viewer.prototype );
    viewer._postProcesses = [];
    viewer._rendering_lost = false;
    viewer._rendering_lost_listeners = new Set();
    viewer._load_status = { total_loading: 0 };
    viewer._canvas_element = { frame: 0 };
    viewer.logo_requests = [];
    viewer._logo_controller = {
        getLogoImage: () => {
            const request = deferred();
            viewer.logo_requests.push( request );
            return request.promise;
        },
    };
    return viewer;
}


/** destroy() が触るフィールドを、何もしない物で埋めた Viewer */
function createDestroyableViewerStub()
{
    const noop = () => {};
    const viewer = createViewerStub();
    viewer._is_destroyed = false;
    viewer._frame_req_id = 0;
    viewer._gpu_layers = [];
    viewer._render_callback = { detach: noop };
    viewer._createRenderCallback = () => ( { detach: noop } );
    viewer._container_element = { removeChild: noop };
    viewer._globe = { dispose: noop };
    viewer._tile_texture_cache = { dispose: noop };
    viewer._layers = { dispose: noop };
    viewer._b3d_collection = { clearScenes: noop };
    viewer._gaussian_splat_collection = { dispose: noop };
    viewer._scene = { cancelLoaders: noop, clearEntities: noop, dispose: noop };
    viewer._material_cache = { dispose: noop };
    viewer._logo_controller.destroy = noop;
    viewer._attribution_controller = { destroy: noop };
    viewer._post_process_pipeline = null;
    viewer._perf_monitor = { dispose: noop };
    viewer._deleteLogoAttributionContainer = noop;
    viewer._light_shadow = null;
    viewer._shadow_depth_flake_material = null;
    viewer._shadow_depth_materials = new Map();
    viewer._shadow_depth_of = new Map();
    viewer._shadow_depth_of_entity = new Map();
    return viewer;
}


/** 1 フレーム描き、その直後の post-process を回す */
function renderFrame( viewer, frame )
{
    viewer._canvas_element.frame = frame;
    viewer._postProcess();
}


let copy_spy;
let blob_spy;

beforeEach( () => {
    copy_spy = jest.spyOn( Dom, "copyTo2dCanvasContext" ).mockImplementation( src => createRecordingContext( src.frame ) );
    // 撮影が終わると Capture がキャンバスの大きさを 0 にするので、Blob を作る時点の値を写しておく
    blob_spy = jest.spyOn( Dom, "convertCanvasToBlob" ).mockImplementation( async canvas => ( { frame: canvas.frame, draws: [ ...canvas.context.draws ] } ) );
} );

afterEach( () => {
    jest.restoreAllMocks();
} );


test( "captures of different frames keep their own canvas even when the later one finishes first", async () => {
    const viewer = createViewerStub();
    const first = new Capture( viewer ).shoot();
    renderFrame( viewer, 1 );
    const second = new Capture( viewer ).shoot();
    renderFrame( viewer, 2 );
    await promiseState( first );
    expect( viewer.logo_requests.length ).toBe( 2 );

    const logo2 = { name: "logo2", width: 1, height: 1 };
    viewer.logo_requests[1].resolve( logo2 );
    const second_blob = await second;
    // 先に終わった撮影の後始末で、まだ描いている撮影のキャンバスが壊れないこと
    const first_canvas = copy_spy.mock.results[0].value.canvas;
    expect( first_canvas.width ).toBe( 300 );

    const logo1 = { name: "logo1", width: 1, height: 1 };
    viewer.logo_requests[0].resolve( logo1 );
    const first_blob = await first;

    expect( first_blob ).toEqual( { frame: 1, draws: [ logo1 ] } );
    expect( second_blob ).toEqual( { frame: 2, draws: [ logo2 ] } );
    expect( first_canvas.width ).toBe( 0 );
    // 撮影ごとに新しいキャンバスへ写し、写し先を共有しないこと
    expect( copy_spy.mock.calls.map( args => args[1] ) ).toEqual( [ undefined, undefined ] );
} );


test( "a capture waiting for a frame rejects and leaves no post-process when the viewer is destroyed", async () => {
    const viewer = createDestroyableViewerStub();
    const shot = new Capture( viewer, { sync: true } ).shoot();
    expect( viewer._postProcesses.length ).toBe( 1 );

    viewer.destroy();

    await expect( shot ).rejects.toThrow( "viewer is destroyed." );
    expect( viewer._postProcesses.length ).toBe( 0 );
} );


test( "a failed canvas copy rejects the capture and does not stop later post-processes of the frame", async () => {
    const viewer = createViewerStub();
    copy_spy.mockImplementationOnce( () => { throw new Error( "Cannot get context of canvas" ); } );
    const shot = new Capture( viewer ).shoot();
    const later = jest.fn( () => false );
    viewer.addPostProcess( later );

    renderFrame( viewer, 1 );

    await expect( shot ).rejects.toThrow( "Cannot get context of canvas" );
    expect( later ).toHaveBeenCalledTimes( 1 );
    expect( viewer._postProcesses.length ).toBe( 0 );
} );


test( "a capture that started with an older attribution does not overwrite the cache of the current one", async () => {
    const images = new Map( [ [ "a.png", deferred() ], [ "b.png", deferred() ] ] );
    const load_spy = jest.spyOn( Dom, "loadImage" ).mockImplementation( src => images.get( src ).promise );
    const image_a = { name: "a", width: 1, height: 1 };
    const image_b = { name: "b", width: 1, height: 1 };
    const logo = { name: "logo", width: 1, height: 1 };

    const viewer = createViewerStub();
    viewer._logo_controller = { getLogoImage: async () => logo };
    const capture = new Capture( viewer );

    capture.setAttributionContent( '<img src="a.png" width="1" height="1">' );
    const shot_a = capture.shoot();
    renderFrame( viewer, 1 );
    await promiseState( shot_a );

    capture.setAttributionContent( '<img src="b.png" width="1" height="1">' );
    const shot_b = capture.shoot();
    renderFrame( viewer, 2 );
    await promiseState( shot_b );

    images.get( "b.png" ).resolve( image_b );
    await shot_b;
    images.get( "a.png" ).resolve( image_a );
    expect( ( await shot_a ).draws ).toEqual( [ image_a, logo ] );

    const shot_next = capture.shoot();
    renderFrame( viewer, 3 );
    expect( ( await shot_next ).draws ).toEqual( [ image_b, logo ] );
    expect( load_spy ).toHaveBeenCalledTimes( 2 );
} );


test( "a capture draws the attribution set when it started even if the attribution changes while it waits for a frame", async () => {
    const images = new Map( [ [ "a.png", { name: "a", width: 1, height: 1 } ], [ "b.png", { name: "b", width: 1, height: 1 } ] ] );
    const load_spy = jest.spyOn( Dom, "loadImage" ).mockImplementation( async src => images.get( src ) );
    const logo = { name: "logo", width: 1, height: 1 };

    const viewer = createViewerStub();
    viewer._logo_controller = { getLogoImage: async () => logo };
    const capture = new Capture( viewer );

    capture.setAttributionContent( '<img src="a.png" width="1" height="1">' );
    const shot_a = capture.shoot();
    capture.setAttributionContent( '<img src="b.png" width="1" height="1">' );
    const shot_b = capture.shoot();
    renderFrame( viewer, 1 );

    expect( ( await shot_a ).draws ).toEqual( [ images.get( "a.png" ), logo ] );
    expect( ( await shot_b ).draws ).toEqual( [ images.get( "b.png" ), logo ] );

    const shot_next = capture.shoot();
    renderFrame( viewer, 2 );
    expect( ( await shot_next ).draws ).toEqual( [ images.get( "b.png" ), logo ] );
    expect( load_spy ).toHaveBeenCalledTimes( 2 );
} );


describe( "LogoController.getLogoImage", () => {

    // ロゴの画像はモジュール単位で共有する。mini は次のテストの読み込みと混ざらないように、このテストだけで使う
    test( "concurrent requests of the same size load the logo once", async () => {
        const image = { name: "mini" };
        const load_spy = jest.spyOn( Dom, "loadImage" ).mockImplementation( async () => image );
        const controller = new LogoController();

        const results = await Promise.all( [ 1, 2, 3 ].map( () => controller.getLogoImage( { mini: true } ) ) );

        expect( results ).toEqual( [ image, image, image ] );
        expect( load_spy ).toHaveBeenCalledTimes( 1 );
        expect( await controller.getLogoImage( { mini: true } ) ).toBe( image );
        expect( load_spy ).toHaveBeenCalledTimes( 1 );
    } );


    test( "a failed load is retried by the next request", async () => {
        const image = { name: "full" };
        const load_spy = jest.spyOn( Dom, "loadImage" )
            .mockImplementationOnce( async () => { throw new Error( "Failed to load image" ); } )
            .mockImplementation( async () => image );
        const controller = new LogoController();

        const failed = [ controller.getLogoImage( { mini: false } ), controller.getLogoImage( { mini: false } ) ];
        await expect( failed[0] ).rejects.toThrow( "Failed to load image" );
        await expect( failed[1] ).rejects.toThrow( "Failed to load image" );
        expect( load_spy ).toHaveBeenCalledTimes( 1 );

        expect( await controller.getLogoImage( { mini: false } ) ).toBe( image );
        expect( load_spy ).toHaveBeenCalledTimes( 2 );
    } );

} );
