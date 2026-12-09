import PerformanceMonitor from "../dist/es/PerformanceMonitor";
import Device from "../dist/es/gpu/Device";


// PerformanceMonitor は計測の唯一のスイッチで、無効時は performance.now() すら
// 呼ばない。計測しないアプリに、時間取得の固定費をかけないため。
// GPU 時間はデバイスの計測 (Device.timings) が測るので、呼び出しを記録するだけの偽物で足りる
// (GpuTimer の扱いは gpu_timer_tests.js にある)。

function createFakeTimings() {
    const timings = {
        calls: [],
        pending_count: 0,
        begin( label ) { timings.calls.push( [ "begin", label ] ); return true; },
        end( label ) { timings.calls.push( [ "end", label ] ); },
        collect() { timings.calls.push( [ "collect" ] ); return new Map(); },
        clear() { timings.calls.push( [ "clear" ] ); },
        dispose() {},
    };
    return timings;
}

function createMonitor() {
    const timings = createFakeTimings();
    const glenv = { has_device: true, device: { features: new Set( [ Device.Feature.TIMESTAMP_QUERY ] ), timings } };
    return { timings, monitor: new PerformanceMonitor( glenv ) };
}

/**
 * performance.now() を呼び出しごとに +1 ms 進む時計に差し替える。
 * 戻り値の spy で「何回呼ばれたか」も検査する。
 *
 * `start_ms` は時計の起点。実ブラウザの performance.now() はページ読み込みからの
 * 経過時間なので 0 から遠い。起点を 0 にしたままだと「開始時刻 0 = 未計測」の
 * 取り違えが小さな値に化けて見逃しやすくなる。
 */
function installFakeClock( start_ms = 0.0 ) {
    let t = start_ms;
    return jest.spyOn( performance, "now" ).mockImplementation( () => {
        t += 1.0;
        return t;
    } );
}


afterEach( () => {
    jest.restoreAllMocks();
} );


test( "measurement is disabled by default and no CPU section is timed", () => {
    const now = installFakeClock();
    const { monitor } = createMonitor();

    monitor.beginFrame();
    monitor.beginCpu( "scene_render" );
    monitor.endCpu( "scene_render" );
    monitor.endFrame();

    expect( monitor.enabled ).toBe( false );
    // 無効時のコストはメソッド呼び出しと早期 return のみ。時刻取得もしない。
    expect( now ).not.toHaveBeenCalled();
    expect( monitor.getCpuStats() ).toEqual( {
        frame_total_ms: 0,
        atmosphere_update_ms: 0,
        extra_render_ms: 0,
        hdr_begin_ms: 0,
        scene_render_ms: 0,
        postprocess_ms: 0,
        legacy_postprocess_ms: 0,
        shadow_casters_ms: 0,
    } );
} );


test( "setEnabled( true ) turns on the GPU timer as well", () => {
    const { monitor } = createMonitor();

    monitor.setEnabled( true );

    expect( monitor.enabled ).toBe( true );
    expect( monitor.gpu.enabled ).toBe( true );
} );


test( "an enabled monitor times each CPU section independently", () => {
    installFakeClock();   // 呼ぶたびに +1 ms
    const { monitor } = createMonitor();
    monitor.setEnabled( true );

    monitor.beginFrame();                 // t=1
    monitor.beginCpu( "scene_render" );   // t=2
    monitor.endCpu( "scene_render" );     // t=3 → 1 ms
    monitor.beginCpu( "postprocess" );    // t=4
    performance.now();                    // t=5 (区間内で時間が進む)
    monitor.endCpu( "postprocess" );      // t=6 → 2 ms
    monitor.endFrame();
    monitor.beginFrame();                 // このフレームの値を読み取り用に確定させる

    const stats = monitor.getCpuStats();
    expect( stats.scene_render_ms ).toBe( 1 );
    expect( stats.postprocess_ms ).toBe( 2 );
    // 計測していない区間は 0 のまま
    expect( stats.extra_render_ms ).toBe( 0 );
} );


test( "beginFrame/endFrame time the whole frame", () => {
    installFakeClock();
    const { monitor } = createMonitor();
    monitor.setEnabled( true );

    monitor.beginFrame();                 // t=1
    monitor.beginCpu( "extra_render" );   // t=2
    monitor.endCpu( "extra_render" );     // t=3
    monitor.endFrame();                   // t=4 → 3 ms
    monitor.beginFrame();

    expect( monitor.getCpuStats().frame_total_ms ).toBe( 3 );
} );


/**
 * 実際の読み手 (デバッグ UI の Feature.onUpdateFrame) は Viewer._updateFrame() の
 * 中、beginFrame() の直後・各 beginCpu/endCpu より前に走る。この位置で読んでも
 * 前フレームの完全な値が返ることを、その順序どおりに再現して確かめる。
 */
test( "a section timed in frame N is readable throughout frame N+1", () => {
    installFakeClock();
    const { monitor } = createMonitor();
    monitor.setEnabled( true );

    // ---- フレーム N ----
    monitor.beginFrame();
    monitor.beginCpu( "scene_render" );
    monitor.endCpu( "scene_render" );
    monitor.endFrame();

    // ---- フレーム N+1 ----
    monitor.beginFrame();

    // 読み手の位置: beginFrame 済み・このフレームの区間はまだ 1 つも書いていない
    const during_frame = monitor.getCpuStats();
    expect( during_frame.scene_render_ms ).toBeGreaterThan( 0 );
    expect( during_frame.frame_total_ms ).toBeGreaterThan( 0 );

    // このフレームの計測を進めても、読める値は前フレームのまま変わらない
    monitor.beginCpu( "scene_render" );
    monitor.endCpu( "scene_render" );
    expect( monitor.getCpuStats() ).toEqual( during_frame );
} );


test( "beginFrame clears the sections that did not run in the completed frame", () => {
    installFakeClock();
    const { monitor } = createMonitor();
    monitor.setEnabled( true );

    monitor.beginFrame();
    monitor.beginCpu( "hdr_begin" );
    monitor.endCpu( "hdr_begin" );
    monitor.endFrame();
    monitor.beginFrame();
    expect( monitor.getCpuStats().hdr_begin_ms ).toBeGreaterThan( 0 );

    // 次フレームは HDR パイプラインが無効 = hdr_begin 区間を通らない
    monitor.endFrame();
    monitor.beginFrame();

    // 前フレームの値が残ると、走っていない処理に時間が付いて見える
    expect( monitor.getCpuStats().hdr_begin_ms ).toBe( 0 );
} );


// --- begin の無い end への防御 ---
// 区間の開始時刻を「0 = 未設定」で表すと、begin を通らなかった end が
// フレーム冒頭 (または時計の原点) からの経過時間を区間値として書いてしまう。

test( "endCpu without a matching beginCpu leaves the section at 0", () => {
    installFakeClock( 10000.0 );
    const { monitor } = createMonitor();
    monitor.setEnabled( true );

    monitor.beginFrame();
    // 条件分岐で begin 側だけが実行されなかった経路 (end だけが呼ばれる)
    monitor.endCpu( "postprocess" );
    monitor.endFrame();
    monitor.beginFrame();

    // 走っていない区間に時間が付いてはならない
    expect( monitor.getCpuStats().postprocess_ms ).toBe( 0 );
} );


test( "a second endCpu does not reuse the begin time already consumed", () => {
    installFakeClock( 10000.0 );
    const { monitor } = createMonitor();
    monitor.setEnabled( true );

    monitor.beginFrame();
    monitor.beginCpu( "scene_render" );
    monitor.endCpu( "scene_render" );   // 正規の対 → 1 ms
    monitor.endCpu( "scene_render" );   // 二重の end (対応する begin なし)
    monitor.endFrame();
    monitor.beginFrame();

    expect( monitor.getCpuStats().scene_render_ms ).toBe( 1 );
} );


test( "enabling measurement mid-frame does not time from the clock origin", () => {
    installFakeClock( 10000.0 );
    const { monitor } = createMonitor();

    // 計測 OFF のままフレームが始まる (beginFrame は早期 return する)
    monitor.beginFrame();
    monitor.setEnabled( true );   // フレームの途中で有効化
    monitor.endFrame();           // 対応する beginFrame が無い end
    monitor.beginFrame();

    // 起点なしの endFrame が時計の値そのもの (= 巨大な値) を書かないこと
    expect( monitor.getCpuStats().frame_total_ms ).toBe( 0 );
} );


test( "beginFrame polls the GPU timer", () => {
    const { monitor } = createMonitor();
    monitor.setEnabled( true );
    const poll = jest.spyOn( monitor.gpu, "poll" );

    monitor.beginFrame();
    expect( poll ).toHaveBeenCalledTimes( 1 );

    monitor.setEnabled( false );
    monitor.beginFrame();
    expect( poll ).toHaveBeenCalledTimes( 1 );   // 無効時は回収も走らない
} );


test( "setEnabled( false ) clears the CPU sections and stops the GPU timer", () => {
    installFakeClock();
    const { timings, monitor } = createMonitor();
    monitor.setEnabled( true );

    monitor.beginFrame();
    monitor.beginCpu( "scene_render" );
    monitor.endCpu( "scene_render" );
    monitor.endFrame();
    monitor.beginFrame();
    monitor.gpu.begin( "scene.ground.draw" );
    monitor.gpu.end( "scene.ground.draw" );
    expect( monitor.getCpuStats().scene_render_ms ).toBeGreaterThan( 0 );
    expect( timings.calls.filter( c => c[0] === "begin" ) ).toEqual( [ [ "begin", "scene.ground.draw" ] ] );

    monitor.setEnabled( false );

    expect( monitor.enabled ).toBe( false );
    expect( monitor.gpu.enabled ).toBe( false );
    // 停止後に古い値が「現在値」として読まれないこと
    expect( monitor.getCpuStats().scene_render_ms ).toBe( 0 );
    expect( monitor.getCpuStats().frame_total_ms ).toBe( 0 );
    // 積んだ GPU の計測も捨てる
    expect( timings.calls[timings.calls.length - 1] ).toEqual( [ "clear" ] );
} );


test( "a disabled monitor stops calling performance.now() again", () => {
    const now = installFakeClock();
    const { monitor } = createMonitor();
    monitor.setEnabled( true );

    monitor.beginFrame();
    monitor.endFrame();
    expect( now ).toHaveBeenCalled();

    monitor.setEnabled( false );
    now.mockClear();

    monitor.beginFrame();
    monitor.beginCpu( "atmosphere_update" );
    monitor.endCpu( "atmosphere_update" );
    monitor.endFrame();

    expect( now ).not.toHaveBeenCalled();
} );


test( "dispose stops measurement and clears the GPU measurements", () => {
    const { timings, monitor } = createMonitor();
    monitor.setEnabled( true );
    monitor.gpu.begin( "scene.ground.draw" );
    monitor.gpu.end( "scene.ground.draw" );

    monitor.dispose();

    expect( monitor.enabled ).toBe( false );
    expect( monitor.gpu.enabled ).toBe( false );
    expect( timings.calls[timings.calls.length - 1] ).toEqual( [ "clear" ] );
} );
