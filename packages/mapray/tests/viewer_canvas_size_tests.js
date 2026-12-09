// Viewer._updateCanvasSize はフレームごとに呼ばれる。キャンバスへの代入は描画バッファを
// 作り直すので、要素のサイズが変わらない限り代入しないこと。
import Viewer from "../dist/es/Viewer";
import { withLogger, collectLogs } from "./helpers/logs";


/** width / height への代入を数えるキャンバス。代入は整数へ切り捨てる (HTMLCanvasElement と同じ) */
function createCanvasStub( client_width, client_height )
{
    const canvas = {
        clientWidth: client_width,
        clientHeight: client_height,
        assignments: 0,
        _width: 0,
        _height: 0,
        get width() { return this._width; },
        set width( v ) { ++this.assignments; this._width = Math.trunc( v ); },
        get height() { return this._height; },
        set height( v ) { ++this.assignments; this._height = Math.trunc( v ); },
    };
    return canvas;
}


/**
 * _updateCanvasSize が触るのはキャンバス・pixel_ratio・デバイスの上限・カメラ・HDR パイプラインだけ。
 * 公開 API では観測できない配線を見るため private フィールドを直接置く。
 * `max_canvas_dimension` を省くとデバイスの無い状態 (WebGPU のデバイスを取得する前) になる。
 */
function createViewerStub( canvas, pixel_ratio, max_canvas_dimension )
{
    const viewer = withLogger( Object.create( Viewer.prototype ) );
    viewer._canvas_element = canvas;
    viewer._pixel_ratio = pixel_ratio;
    viewer._canvas_pixel_ratio = pixel_ratio;
    viewer._camera = { ratios: [], setCanvasPixelRatio( ratio ) { this.ratios.push( ratio ); } };
    viewer._glenv = max_canvas_dimension === undefined ? { has_device: false }
                  : { has_device: true, device: { limits: { max_canvas_dimension } } };
    viewer._post_process_pipeline = null;
    return viewer;
}


test( "a fractional client size times pixel_ratio is assigned once, not every frame", () => {
    // 698 * 0.75 = 523.5
    const canvas = createCanvasStub( 1024, 698 );
    const viewer = createViewerStub( canvas, 0.75 );

    viewer._updateCanvasSize();
    expect( canvas.width ).toBe( 768 );
    expect( canvas.height ).toBe( 523 );

    const after_first = canvas.assignments;
    viewer._updateCanvasSize();
    viewer._updateCanvasSize();
    expect( canvas.assignments ).toBe( after_first );
} );


test( "a client size change is followed", () => {
    const canvas = createCanvasStub( 1024, 698 );
    const viewer = createViewerStub( canvas, 0.75 );
    viewer._updateCanvasSize();

    canvas.clientHeight = 700;
    viewer._updateCanvasSize();
    expect( canvas.height ).toBe( 525 );
} );


test( "a canvas within the WebGL2 limit keeps pixel_ratio for the canvas and the camera without a log", () => {
    const canvas = createCanvasStub( 1000, 500 );
    const viewer = createViewerStub( canvas, 16, Infinity );
    const logs = collectLogs( viewer );

    viewer._updateCanvasSize();
    expect( [ canvas.width, canvas.height ] ).toEqual( [ 16000, 8000 ] );
    expect( viewer.canvas_pixel_ratio ).toBe( 16 );
    expect( viewer._camera.ratios ).toEqual( [] );
    expect( logs ).toEqual( [] );
} );


test( "a canvas over the GPU limit is scaled with one ratio for both sides, the camera and pick, and warns once", () => {
    // 長い辺 1000 × 16 = 16000 を 8192 に収める比は 16 × 8192 / 16000 = 8.192
    const canvas = createCanvasStub( 1000, 500 );
    const viewer = createViewerStub( canvas, 16, 8192 );
    const logs = collectLogs( viewer );

    viewer._updateCanvasSize();
    viewer._updateCanvasSize();
    expect( [ canvas.width, canvas.height ] ).toEqual( [ 8192, 4096 ] );
    expect( viewer.pixel_ratio ).toBe( 16 );
    expect( viewer.canvas_pixel_ratio ).toBeCloseTo( 8.192, 12 );
    expect( viewer._camera.ratios ).toEqual( [ viewer.canvas_pixel_ratio ] );
    expect( logs ).toHaveLength( 1 );
    expect( logs[0] ).toMatchObject( { level: "warning", code: "exceeded_limit", feature: "pixel_ratio" } );

    // ピックは CSS ピクセルに canvas_pixel_ratio を掛けてキャンバスピクセルにする。右下の角はキャンバスの右下になる
    expect( canvas.clientWidth  * viewer.canvas_pixel_ratio ).toBeCloseTo( canvas.width, 6 );
    expect( canvas.clientHeight * viewer.canvas_pixel_ratio ).toBeCloseTo( canvas.height, 6 );
} );


test( "the tall side decides the ratio when the canvas is taller than wide", () => {
    const canvas = createCanvasStub( 300, 1200 );
    const viewer = createViewerStub( canvas, 8, 8192 );
    viewer._updateCanvasSize();
    expect( [ canvas.width, canvas.height ] ).toEqual( [ 2048, 8192 ] );
} );


test( "a canvas that fits again goes back to pixel_ratio, and warns again when it overflows again", () => {
    const canvas = createCanvasStub( 1000, 500 );
    const viewer = createViewerStub( canvas, 16, 8192 );
    const logs = collectLogs( viewer );
    viewer._updateCanvasSize();

    canvas.clientWidth = 500;
    canvas.clientHeight = 250;
    viewer._updateCanvasSize();
    expect( viewer.canvas_pixel_ratio ).toBe( 16 );
    expect( [ canvas.width, canvas.height ] ).toEqual( [ 8000, 4000 ] );

    viewer.setPixelRatio( 32 );
    expect( viewer.pixel_ratio ).toBe( 32 );
    expect( [ canvas.width, canvas.height ] ).toEqual( [ 8192, 4096 ] );
    expect( viewer._camera.ratios.map( r => +r.toFixed( 3 ) ) ).toEqual( [ 8.192, 16, 16.384 ] );
    expect( logs ).toHaveLength( 2 );
} );


test( "before the WebGPU device is attached the canvas is not limited, and fit_canvas limits it when the device is created", () => {
    const canvas = createCanvasStub( 1000, 500 );
    const viewer = createViewerStub( canvas, 16 );
    viewer._updateCanvasSize();
    expect( canvas.width ).toBe( 16000 );

    // WebGPUDevice は configure の前に Device.Option.fit_canvas を上限で呼ぶ
    viewer._fitCanvas( 8192 );
    expect( [ canvas.width, canvas.height ] ).toEqual( [ 8192, 4096 ] );
} );


test( "setPixelRatio after rendering is lost leaves the canvas but updates the camera ratio", () => {
    const canvas = createCanvasStub( 1000, 500 );
    const viewer = createViewerStub( canvas, 1, 16384 );
    viewer._updateCanvasSize();
    viewer._rendering_lost = true;
    const assignments = canvas.assignments;

    viewer.setPixelRatio( 2 );
    expect( canvas.assignments ).toBe( assignments );
    expect( viewer.pixel_ratio ).toBe( 2 );
    expect( viewer.canvas_pixel_ratio ).toBe( 2 );
    expect( viewer._camera.ratios.at( -1 ) ).toBe( 2 );
} );


test( "a frame with a zero-height drawing buffer keeps the previous shadow map", () => {
    // RenderStage は幅か高さが 0 のとき視体積の平面を空にする。影のキャスタを集める走査はその平面を読む
    const viewer = Object.create( Viewer.prototype );
    viewer._perf_monitor = { beginCpu: jest.fn(), endCpu: jest.fn() };
    viewer._flake_list = [];
    viewer._shadow_caster_traversal = true;
    viewer._light_shadow_direction_override = [ 0, 0, -1 ];
    viewer._camera = { view_to_gocs: [ 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 6378137, 1 ] };
    viewer._light_shadow = { max_shadow_distance: 100 };
    viewer._shadow_caster_dir_tmp = [ 0, 0, 0 ];
    viewer._shadow_caster_planes = [ 0, 1, 2, 3, 4, 5 ].map( () => [ 0, 0, 0, 0 ] );
    const stage = { width: 768, height: 0, getVolumePlanes: () => [] };

    expect( () => viewer._bakeShadowMaps( stage ) ).not.toThrow();
    expect( viewer._perf_monitor.beginCpu ).not.toHaveBeenCalled();
} );
