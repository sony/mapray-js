import GpuTimer from "../dist/es/GpuTimer";
import Device from "../dist/es/gpu/Device";
import WebGL2GpuTimings from "../dist/es/gpu/webgl2/WebGL2GpuTimings";
import WebGPUGpuTimings from "../dist/es/gpu/webgpu/WebGPUGpuTimings";
import { flushMicrotasks, createDeferred } from "./helpers/async";


// --- WebGL2GpuTimings -------------------------------------------------------
//
// WebGL2GpuTimings は WebGL2 の query オブジェクトを自前で確保・解放する。実 GL の代わりに
// 「createQuery で採番し、deleteQuery で回収を記録する」だけの偽コンテキストを使い、
// 確保したクエリが破棄経路で全部返ることを検証する。
//
// 偽 GL はターゲット単位の active 状態 (gl.active[target]) も持つ。実 GL では
// deleteQuery() だけでは「そのターゲットで計測中」の状態が解けず、以降の
// beginQuery() が弾かれる。この状態を再現しないと、endQuery を飛ばして
// deleteQuery する破棄経路のバグが帳簿だけを見て「合格」になる。

const TIMER_EXT = { TIME_ELAPSED_EXT: "time", GPU_DISJOINT_EXT: "disjoint" };

function createFakeGL() {
    const gl = {
        QUERY_RESULT_AVAILABLE: "available",
        QUERY_RESULT: "result",
        created: [],
        deleted: [],
        ended: [],
        // ターゲット (TIME_ELAPSED_EXT = "time") ごとの計測中クエリ
        active: {},
        // collect() が読む GPU 側の状態 (テストから書き換える)
        disjoint: false,
        query_available: false,
        query_result_nanos: 0,
        _next_id: 0,
        createQuery() {
            const q = { id: gl._next_id++ };
            gl.created.push( q );
            return q;
        },
        deleteQuery( q ) { gl.deleted.push( q ); },
        beginQuery( target, query ) { gl.active[target] = query; },
        endQuery( target ) { gl.ended.push( target ); gl.active[target] = null; },
        getParameter( pname ) { return pname === TIMER_EXT.GPU_DISJOINT_EXT ? gl.disjoint : 0; },
        getQueryParameter( query, pname ) {
            return pname === gl.QUERY_RESULT_AVAILABLE ? gl.query_available : gl.query_result_nanos;
        },
    };
    return gl;
}

function createWebGL2Timings( ext = TIMER_EXT ) {
    const gl = createFakeGL();
    return { gl, timings: new WebGL2GpuTimings( gl, ext ) };
}

/** 保留クエリを count 本積む (begin は同時 1 本しか測れないので end を挟む) */
function queueQueries( timings, count ) {
    for ( let i = 0; i < count; ++i ) {
        expect( timings.begin( "label" + i ) ).toBe( true );
        timings.end( "label" + i );
    }
}


describe( "WebGL2GpuTimings", () => {

    test( "collect() returns the elapsed time of the ended queries whose results are available, in milliseconds", () => {
        const { gl, timings } = createWebGL2Timings();
        expect( timings.begin( "scene.ground.draw" ) ).toBe( true );
        timings.end( "scene.ground.draw" );

        expect( timings.collect() ).toEqual( new Map() );
        expect( timings.pending_count ).toBe( 1 );

        gl.query_available = true;
        gl.query_result_nanos = 2500000;
        expect( timings.collect() ).toEqual( new Map( [ [ "scene.ground.draw", 2.5 ] ] ) );
        expect( gl.deleted ).toEqual( [ gl.created[0] ] );
        expect( timings.pending_count ).toBe( 0 );
    } );

    // 呼び出し側は begin() の成否を保持せず begin/end を対で書く。end() が進行中の
    // ラベルを見ずに閉じると、別区間の計測がその場で打ち切られて値がすり替わる。
    test( "a nested begin() fails and its end() does not close the outer query", () => {
        const { gl, timings } = createWebGL2Timings();

        expect( timings.begin( "outer" ) ).toBe( true );
        expect( timings.begin( "inner" ) ).toBe( false );
        timings.end( "inner" );

        expect( gl.created ).toHaveLength( 1 );
        expect( gl.ended ).toHaveLength( 0 );
        expect( timings.pending_count ).toBe( 1 );

        timings.end( "outer" );
        expect( gl.ended ).toEqual( [ "time" ] );

        gl.query_available = true;
        gl.query_result_nanos = 3000000;
        expect( timings.collect() ).toEqual( new Map( [ [ "outer", 3 ] ] ) );
    } );

    test( "begin() fails without beginning a query when createQuery returns null", () => {
        const { gl, timings } = createWebGL2Timings();
        gl.createQuery = () => null;

        expect( timings.begin( "label" ) ).toBe( false );
        expect( gl.active ).toEqual( {} );
        expect( timings.pending_count ).toBe( 0 );
    } );

    test( "end() is a no-op when no measurement is active", () => {
        const { gl, timings } = createWebGL2Timings();

        expect( () => timings.end( "never-begun" ) ).not.toThrow();
        expect( gl.ended ).toHaveLength( 0 );
        expect( timings.pending_count ).toBe( 0 );
    } );

    test( "collect() reclaims a query left in flight so measurement can resume", () => {
        const { gl, timings } = createWebGL2Timings();

        // begin() ～ end() の間で例外が起きた状況 (end() が呼ばれない)
        expect( timings.begin( "leaked" ) ).toBe( true );
        expect( timings.begin( "next" ) ).toBe( false );

        timings.collect();

        // 帳簿が空くだけでは足りず、GL 側のターゲットも閉じている必要がある (理由は冒頭)
        expect( gl.ended ).toEqual( [ "time" ] );
        expect( gl.active.time ).toBeNull();
        expect( gl.deleted ).toEqual( [ gl.created[0] ] );
        expect( timings.pending_count ).toBe( 0 );
        expect( timings.begin( "next" ) ).toBe( true );
    } );

    test( "collect() returns null and deletes the pending queries when the GPU reports a disjoint interval", () => {
        const { gl, timings } = createWebGL2Timings();
        queueQueries( timings, 2 );
        gl.query_available = true;
        gl.disjoint = true;

        expect( timings.collect() ).toBeNull();
        expect( gl.deleted ).toEqual( gl.created );
        expect( timings.pending_count ).toBe( 0 );
    } );

    test( "clear() closes the in-flight query on the GL target before deleting it, and deletes the pending ones", () => {
        const { gl, timings } = createWebGL2Timings();
        queueQueries( timings, 2 );
        expect( timings.begin( "in-flight" ) ).toBe( true );
        expect( gl.active.time ).toBe( gl.created[2] );

        timings.clear();

        expect( gl.ended ).toEqual( [ "time", "time", "time" ] );
        expect( gl.active.time ).toBeNull();
        expect( [ ...gl.deleted ].sort( ( a, b ) => a.id - b.id ) ).toEqual( gl.created );
        expect( timings.pending_count ).toBe( 0 );
    } );

    test( "dispose() deletes every query, and is safe to call twice and before any measurement", () => {
        const { gl, timings } = createWebGL2Timings();
        expect( () => timings.dispose() ).not.toThrow();
        expect( gl.deleted ).toHaveLength( 0 );

        queueQueries( timings, 3 );
        expect( timings.begin( "in-flight" ) ).toBe( true );
        timings.dispose();
        timings.dispose();

        expect( gl.deleted ).toHaveLength( 4 );
        expect( gl.active.time ).toBeNull();
    } );

    test( "without the extension begin() fails and nothing touches GL", () => {
        const { gl, timings } = createWebGL2Timings( null );

        expect( timings.begin( "scene.ground.draw" ) ).toBe( false );
        timings.end( "scene.ground.draw" );
        expect( timings.collect() ).toEqual( new Map() );
        expect( gl.created ).toHaveLength( 0 );
        expect( gl.ended ).toHaveLength( 0 );
    } );

} );


// --- WebGPUGpuTimings -------------------------------------------------------

/** timestamp の読み戻しまでを記録する偽の GPUDevice。読み戻すバッファの中身はテストが書く */
function createFakeGPUDevice() {
    const created = [];
    const destroyed = [];
    const resource = desc => {
        const object = { ...desc, destroy: () => destroyed.push( object ) };
        created.push( object );
        return object;
    };
    return {
        created,
        destroyed,
        createQuerySet: desc => resource( desc ),
        createBuffer: desc => Object.assign( resource( desc ), {
            contents: new BigInt64Array( desc.size / 8 ),
            mapAsync() { return Promise.resolve(); },
            getMappedRange() { return this.contents.buffer; },
            unmap() {},
        } ),
        readback: side => created.find( o => o.label === `mapray gpu timer readback ${side}` ),
    };
}

function createFakeEncoder() {
    const calls = [];
    return {
        calls,
        resolveQuerySet: ( ...args ) => calls.push( [ "resolveQuerySet", ...args ] ),
        copyBufferToBuffer: ( ...args ) => calls.push( [ "copyBufferToBuffer", ...args ] ),
    };
}


describe( "WebGPUGpuTimings", () => {

    const saved = {};
    beforeAll( () => {
        saved.GPUBufferUsage = globalThis.GPUBufferUsage;
        saved.GPUMapMode = globalThis.GPUMapMode;
        globalThis.GPUBufferUsage = { MAP_READ: 1, COPY_SRC: 4, COPY_DST: 8, QUERY_RESOLVE: 512 };
        globalThis.GPUMapMode = { READ: 1 };
    } );
    afterAll( () => { Object.assign( globalThis, saved ); } );

    test( "begin() reserves the next pass for every open label, and end() drops the reservation", async () => {
        const gpu = createFakeGPUDevice();
        const timings = new WebGPUGpuTimings( gpu, true );

        expect( timings.begin( "outer" ) ).toBe( true );
        expect( timings.begin( "inner" ) ).toBe( true );
        const first = timings.takePassWrites();
        expect( first ).toEqual( { querySet: first.querySet, beginningOfPassWriteIndex: 0, endOfPassWriteIndex: 1 } );
        timings.end( "inner" );
        expect( timings.takePassWrites() ).toEqual( { querySet: first.querySet, beginningOfPassWriteIndex: 2, endOfPassWriteIndex: 3 } );
        timings.end( "outer" );
        expect( timings.takePassWrites() ).toBeUndefined();

        const encoder = createFakeEncoder();
        timings.resolve( encoder );
        expect( encoder.calls.map( c => c[0] ) ).toEqual( [ "resolveQuerySet", "copyBufferToBuffer" ] );
        expect( encoder.calls[0].slice( 2, 4 ) ).toEqual( [ 0, 4 ] );
        gpu.readback( 0 ).contents.set( [ 1000000n, 2000000n, 6000000n, 8000000n ] );

        // 1 回目の collect() はフレームを区切って読み戻しを始めるだけ
        expect( timings.collect() ).toEqual( new Map() );
        expect( timings.pending_count ).toBe( 1 );
        await flushMicrotasks();
        expect( timings.pending_count ).toBe( 0 );

        // 外側はパスの和、内側は内訳
        expect( timings.collect() ).toEqual( new Map( [ [ "outer", 3 ], [ "inner", 1 ] ] ) );
        expect( timings.collect() ).toEqual( new Map() );
    } );

    test( "a reservation left open is not carried over to the next frame", () => {
        const timings = new WebGPUGpuTimings( createFakeGPUDevice(), true );
        expect( timings.begin( "scene.b3d" ) ).toBe( true );

        timings.collect();

        expect( timings.takePassWrites() ).toBeUndefined();
    } );

    test( "clear() drops the reservations and a readback in flight, so collect() does not return the old values", async () => {
        const gpu = createFakeGPUDevice();
        const timings = new WebGPUGpuTimings( gpu, true );
        expect( timings.begin( "scene.ground.draw" ) ).toBe( true );
        timings.takePassWrites();
        timings.resolve( createFakeEncoder() );
        gpu.readback( 0 ).contents.set( [ 0n, 2000000n ] );
        timings.collect();

        expect( timings.begin( "scene.vectile" ) ).toBe( true );
        timings.clear();
        await flushMicrotasks();

        expect( timings.takePassWrites() ).toBeUndefined();
        expect( timings.collect() ).toEqual( new Map() );
    } );

    test( "without timestamp-query begin() fails and no GPU resource is made", () => {
        const gpu = createFakeGPUDevice();
        const timings = new WebGPUGpuTimings( gpu, false );

        expect( timings.begin( "scene.ground.draw" ) ).toBe( false );
        expect( timings.takePassWrites() ).toBeUndefined();
        expect( gpu.created ).toHaveLength( 0 );
    } );

    test( "dispose() destroys the query set and the three buffers", () => {
        const gpu = createFakeGPUDevice();
        const timings = new WebGPUGpuTimings( gpu, true );
        timings.begin( "scene.ground.draw" );
        expect( gpu.created ).toHaveLength( 4 );

        timings.dispose();

        expect( gpu.destroyed ).toEqual( gpu.created );
    } );

    test( "begin() fails once the passes of this frame have used up their half of the query set", () => {
        const timings = new WebGPUGpuTimings( createFakeGPUDevice(), true );
        expect( timings.begin( "scene" ) ).toBe( true );
        // 128 個のクエリの半分を 1 パス 2 個ずつ使う
        for ( let i = 0; i < 31; ++i ) timings.takePassWrites();
        expect( timings.begin( "scene.b3d" ) ).toBe( true );
        timings.takePassWrites();
        expect( timings.begin( "scene.vectile" ) ).toBe( false );
    } );

    test( "end() of a label that was never reserved keeps the reservations", () => {
        const timings = new WebGPUGpuTimings( createFakeGPUDevice(), true );
        timings.begin( "scene" );
        timings.end( "scene.b3d" );
        expect( timings.takePassWrites() ).toMatchObject( { beginningOfPassWriteIndex: 0, endOfPassWriteIndex: 1 } );
    } );

    /** 1 パスを計測して resolve し、エンコーダへ積んだ呼び出しを返す。フレームは区切らない */
    function measuredPass( timings ) {
        timings.begin( "scene" );
        timings.takePassWrites();
        const encoder = createFakeEncoder();
        timings.resolve( encoder );
        return encoder.calls;
    }

    /** 読み戻し用バッファの map を、テストが終わらせるまで待たせる。終わらせる関数を、map を始めた順に返す */
    function holdMaps( gpu ) {
        const pending = [];
        const create = gpu.createBuffer;
        const hold = buffer => { buffer.mapAsync = () => { const d = createDeferred(); pending.push( d.resolve ); return d.promise; }; };
        gpu.createBuffer = desc => { const buffer = create( desc ); hold( buffer ); return buffer; };
        gpu.created.filter( o => o.mapAsync ).forEach( hold );
        return pending;
    }

    test( "while a readback is still mapping, the next frame copies into the other one, and while both are, it copies nothing", async () => {
        const gpu = createFakeGPUDevice();
        const timings = new WebGPUGpuTimings( gpu, true );
        timings.begin( "scene" );
        timings.end( "scene" );
        const pending = holdMaps( gpu );

        expect( measuredPass( timings )[1][3] ).toBe( gpu.readback( 0 ) );
        timings.collect();
        await flushMicrotasks();
        // on the same half of the query set as the first frame, but readback 0 is still mapping
        timings.collect();
        expect( measuredPass( timings )[1][3] ).toBe( gpu.readback( 1 ) );
        timings.collect();
        await flushMicrotasks();
        expect( timings.pending_count ).toBe( 2 );

        expect( measuredPass( timings ) ).toEqual( [] );
        timings.collect();
        await flushMicrotasks();
        expect( pending ).toHaveLength( 2 );
    } );

    test( "a failed mapAsync drops only that frame, and the half is read back again later", async () => {
        const gpu = createFakeGPUDevice();
        const timings = new WebGPUGpuTimings( gpu, true );
        timings.begin( "scene" );
        let maps = 0;
        gpu.readback( 0 ).mapAsync = () => ( ++maps === 1 ? Promise.reject( new Error( "device lost" ) ) : Promise.resolve() );

        measuredPass( timings );
        timings.collect();
        await flushMicrotasks();
        expect( timings.pending_count ).toBe( 0 );
        expect( timings.collect() ).toEqual( new Map() );
        await flushMicrotasks();

        measuredPass( timings );
        gpu.readback( 0 ).contents.set( [ 1000000n, 4000000n ] );
        timings.collect();
        await flushMicrotasks();
        expect( maps ).toBe( 2 );
        expect( timings.collect() ).toEqual( new Map( [ [ "scene", 3 ] ] ) );
    } );

    test( "a pass is timed from the end of the passes opened before it, so overlapping intervals are counted once", async () => {
        const gpu = createFakeGPUDevice();
        const timings = new WebGPUGpuTimings( gpu, true );
        const pass = label => { timings.begin( label ); timings.takePassWrites(); timings.end( label ); };

        timings.begin( "scene.clouds" );
        pass( "scene.clouds.lightVolume" );
        pass( "scene.clouds.march" );
        pass( "scene.clouds.resolve" );
        timings.end( "scene.clouds" );
        pass( "inside" );
        pass( "later" );
        timings.resolve( createFakeEncoder() );
        // the draw pass begins before the compute pass ends, "inside" lies within the draw pass,
        // and "later" begins after a gap
        const ms = x => BigInt( Math.round( x * 1000000 ) ) + 1700000000000000000n;
        gpu.readback( 0 ).contents.set( [ 0, 1, 1, 5, 1.5, 6, 5.5, 5.8, 8, 9 ].map( ms ) );
        timings.collect();
        await flushMicrotasks();

        expect( timings.collect() ).toEqual( new Map( [
            [ "scene.clouds", 6 ],
            [ "scene.clouds.lightVolume", 1 ],
            [ "scene.clouds.march", 4 ],
            [ "scene.clouds.resolve", 1 ],
            [ "inside", 0 ],
            [ "later", 1 ],
        ] ) );
    } );

    test( "a frame that copied nothing is not read back even if a mapping ends before the frame does", async () => {
        const gpu = createFakeGPUDevice();
        const timings = new WebGPUGpuTimings( gpu, true );
        timings.begin( "scene" );
        timings.end( "scene" );
        const pending = holdMaps( gpu );
        for ( let i = 0; i < 2; ++i ) {
            measuredPass( timings );
            gpu.readback( i ).contents.set( [ 1000000n, BigInt( ( i + 2 ) * 1000000 ) ] );
            timings.collect();
            await flushMicrotasks();
        }

        // the copy is skipped, then the oldest mapping ends before the frame does
        expect( measuredPass( timings ) ).toEqual( [] );
        pending[0]();
        await flushMicrotasks();
        expect( timings.collect() ).toEqual( new Map( [ [ "scene", 1 ] ] ) );
        await flushMicrotasks();

        expect( pending ).toHaveLength( 2 );
        expect( timings.collect() ).toEqual( new Map() );
    } );

    test( "a frame whose first submit was skipped is read back when a later submit copies every pass", async () => {
        const gpu = createFakeGPUDevice();
        const timings = new WebGPUGpuTimings( gpu, true );
        timings.begin( "scene" );
        timings.end( "scene" );
        const pending = holdMaps( gpu );
        for ( let i = 0; i < 2; ++i ) {
            measuredPass( timings );
            timings.collect();
            await flushMicrotasks();
        }

        // the first submit is skipped, the second one copies both passes into the readback that became free
        timings.begin( "scene" );
        timings.takePassWrites();
        const first = createFakeEncoder();
        timings.resolve( first );
        expect( first.calls ).toEqual( [] );
        pending[1]();
        await flushMicrotasks();
        timings.takePassWrites();
        const second = createFakeEncoder();
        timings.resolve( second );
        expect( second.calls[0].slice( 2, 4 ) ).toEqual( [ 0, 4 ] );
        expect( second.calls[1][3] ).toBe( gpu.readback( 1 ) );
        gpu.readback( 1 ).contents.set( [ 1000000n, 2000000n, 3000000n, 6000000n ] );
        timings.collect();
        await flushMicrotasks();
        pending[2]();
        await flushMicrotasks();

        expect( timings.collect() ).toEqual( new Map( [ [ "scene", 4 ] ] ) );
    } );

    test( "a pass whose timestamps were not written or run backwards counts as 0 and does not delay the later passes", async () => {
        const gpu = createFakeGPUDevice();
        const timings = new WebGPUGpuTimings( gpu, true );
        const pass = label => { timings.begin( label ); timings.takePassWrites(); timings.end( label ); };
        pass( "unwritten" );
        pass( "first" );
        pass( "backwards" );
        pass( "second" );
        timings.resolve( createFakeEncoder() );
        const t = ms => BigInt( ms * 1000000 ) + 1700000000000000000n;
        gpu.readback( 0 ).contents.set( [ 0n, t( 3 ), t( 1 ), t( 2 ), t( 90 ), t( 4 ), t( 3 ), t( 5 ) ] );
        timings.collect();
        await flushMicrotasks();

        expect( timings.collect() ).toEqual( new Map( [ [ "unwritten", 0 ], [ "first", 1 ], [ "backwards", 0 ], [ "second", 2 ] ] ) );
    } );

    test( "a label that opens more passes than half of the query set holds gets no timestamps for the extra ones", () => {
        const timings = new WebGPUGpuTimings( createFakeGPUDevice(), true );
        timings.begin( "scene.entities" );
        for ( let i = 0; i < 32; ++i ) {
            expect( timings.takePassWrites() ).toMatchObject( { endOfPassWriteIndex: 2 * i + 1 } );
        }
        expect( timings.takePassWrites() ).toBeUndefined();
    } );

    test( "a pass opened after the last copy of the frame keeps the frame from being read back", async () => {
        const gpu = createFakeGPUDevice();
        const timings = new WebGPUGpuTimings( gpu, true );
        measuredPass( timings );
        let maps = 0;
        gpu.readback( 0 ).mapAsync = () => { ++maps; return Promise.resolve(); };
        timings.takePassWrites();
        timings.collect();
        await flushMicrotasks();

        expect( maps ).toBe( 0 );
        expect( timings.collect() ).toEqual( new Map() );
    } );
} );


// --- GpuTimer ---------------------------------------------------------------
//
// GpuTimer はラベルの鮮度・デバイスが付く前の扱いだけを持ち、計測は Device.timings へ渡す。
// ON/OFF は持ち主が渡す関数で決まる。デバイスの計測は呼び出しを記録する偽物で置き換える。

function createFakeTimings() {
    const timings = {
        calls: [],
        /** collect() が順に返す値。空なら空の Map */
        results: [],
        pending_count: 0,
        begin( label ) { timings.calls.push( [ "begin", label ] ); return true; },
        end( label ) { timings.calls.push( [ "end", label ] ); },
        collect() { timings.calls.push( [ "collect" ] ); return timings.results.length > 0 ? timings.results.shift() : new Map(); },
        clear() { timings.calls.push( [ "clear" ] ); },
        dispose() { timings.calls.push( [ "dispose" ] ); },
    };
    return timings;
}

function createTimer() {
    const timings = createFakeTimings();
    const features = new Set( [ Device.Feature.TIMESTAMP_QUERY ] );
    const glenv = { has_device: true, device: { features, timings } };
    const owner = { enabled: false };
    return { timings, features, owner, timer: new GpuTimer( glenv, () => owner.enabled ) };
}

/** 1 回の poll() で、ラベルの値 (ミリ秒) を受け取る */
function pollWith( timings, timer, label, ms ) {
    timings.results.push( new Map( [ [ label, ms ] ] ) );
    timer.poll();
}


describe( "GpuTimer", () => {

    test( "available follows TIMESTAMP_QUERY of the device", () => {
        const { features, timer } = createTimer();
        expect( timer.available ).toBe( true );
        expect( timer.getDebugStats().available ).toBe( true );

        features.delete( Device.Feature.TIMESTAMP_QUERY );
        expect( timer.available ).toBe( false );
    } );

    test( "begin() and poll() reach the device timings only while the owner is enabled, and end() always does", () => {
        const { timings, owner, timer } = createTimer();

        expect( timer.begin( "scene.b3d" ) ).toBe( false );
        timer.end( "scene.b3d" );
        timer.poll();
        expect( timings.calls ).toEqual( [ [ "end", "scene.b3d" ] ] );

        owner.enabled = true;
        expect( timer.enabled ).toBe( true );
        expect( timer.begin( "scene.b3d" ) ).toBe( true );
        timer.end( "scene.b3d" );
        timer.poll();
        expect( timings.calls.slice( 1 ) ).toEqual( [ [ "begin", "scene.b3d" ], [ "end", "scene.b3d" ], [ "collect" ] ] );
    } );

    test( "reset() clears the device timings and the latest values", () => {
        const { timings, owner, timer } = createTimer();
        owner.enabled = true;
        pollWith( timings, timer, "scene.ground.draw", 2 );
        expect( timer.getDebugStats().labels ).toEqual( { "scene.ground.draw": 2 } );

        timer.reset();

        expect( timings.calls[timings.calls.length - 1] ).toEqual( [ "clear" ] );
        expect( timer.getDebugStats().labels ).toEqual( {} );
    } );

    test( "a label that stops being measured drops out of the latest values", () => {
        const { timings, owner, timer } = createTimer();
        owner.enabled = true;

        pollWith( timings, timer, "scene.ground.draw", 2 );   // 世代 1
        expect( timer.getDebugStats().labels ).toEqual( { "scene.ground.draw": 2 } );

        // GPU から遅れて届く結果に備え、新しい計測値がなくても直近値を 3 世代保持する。
        timer.poll();   // 世代 2
        timer.poll();   // 世代 3
        timer.poll();   // 世代 4 (差 3 = 期限内)
        expect( timer.getDebugStats().labels ).toEqual( { "scene.ground.draw": 2 } );

        timer.poll();   // 世代 5 (差 4 = 期限切れ)
        expect( timer.getDebugStats().labels ).toEqual( {} );
    } );

    test( "a label that resumes measurement comes back with the new value", () => {
        const { timings, owner, timer } = createTimer();
        owner.enabled = true;

        pollWith( timings, timer, "scene.vectile", 2 );
        for ( let i = 0; i < 5; ++i ) timer.poll();
        expect( timer.getDebugStats().labels ).toEqual( {} );

        pollWith( timings, timer, "scene.vectile", 5 );
        expect( timer.getDebugStats().labels ).toEqual( { "scene.vectile": 5 } );
    } );

    test( "poll() neither collects nor ages the latest values while the device cannot measure", () => {
        const { timings, features, owner, timer } = createTimer();
        owner.enabled = true;
        pollWith( timings, timer, "scene.ground.draw", 2 );

        features.delete( Device.Feature.TIMESTAMP_QUERY );
        for ( let i = 0; i < 5; ++i ) timer.poll();
        features.add( Device.Feature.TIMESTAMP_QUERY );

        expect( timings.calls.filter( c => c[0] === "collect" ) ).toHaveLength( 1 );
        expect( timer.getDebugStats().labels ).toEqual( { "scene.ground.draw": 2 } );
    } );

    test( "when collect() returns null the latest values are dropped and disjoint is set until values come again", () => {
        const { timings, owner, timer } = createTimer();
        owner.enabled = true;
        pollWith( timings, timer, "scene.ground.draw", 2 );

        timings.results.push( null );
        timer.poll();
        expect( timer.getDebugStats().disjoint ).toBe( true );
        expect( timer.getDebugStats().labels ).toEqual( {} );

        pollWith( timings, timer, "scene.ground.draw", 4 );
        expect( timer.getDebugStats().disjoint ).toBe( false );
        expect( timer.getDebugStats().labels ).toEqual( { "scene.ground.draw": 4 } );
    } );

    test( "pending_count is the one of the device timings", () => {
        const { timings, timer } = createTimer();
        timings.pending_count = 3;
        expect( timer.getDebugStats().pending_count ).toBe( 3 );
    } );

    test( "reset() can be called twice and leaves the switch to the owner", () => {
        const { timings, owner, timer } = createTimer();
        owner.enabled = true;

        timer.reset();
        timer.reset();

        expect( timings.calls ).toEqual( [ [ "clear" ], [ "clear" ] ] );
        expect( timer.begin( "after-reset" ) ).toBe( true );
        owner.enabled = false;
        expect( timer.begin( "after-reset" ) ).toBe( false );
    } );

    // GLEnv.device はデバイスが付く前に読むと例外を出す (WebGPU はデバイスを非同期に作る)
    test( "before the device is attached nothing is measured and nothing throws", () => {
        const glenv = {
            has_device: false,
            get device() { throw new Error( "the GPU device is not ready yet; wait for Viewer.init_promise before creating GPU resources" ); },
        };
        const timer = new GpuTimer( glenv, () => true );

        expect( timer.available ).toBe( false );
        expect( timer.begin( "scene.ground.draw" ) ).toBe( false );
        expect( () => timer.end( "scene.ground.draw" ) ).not.toThrow();
        expect( () => timer.poll() ).not.toThrow();
        expect( timer.getDebugStats() ).toEqual( { available: false, disjoint: false, pending_count: 0, labels: {} } );
        expect( () => timer.reset() ).not.toThrow();
    } );

} );
