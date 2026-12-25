import GeoMath, { GeoPoint, Orientation } from "../dist/es/GeoMath";
import GaussianSplat from "../dist/es/splat/GaussianSplat";
import GaussianSplatCollection from "../dist/es/splat/GaussianSplatCollection";
import SplatBudgetController from "../dist/es/splat/SplatBudgetController";
import { splat_worker_client } from "../dist/es/splat/SplatWorkerClient";
import { AtmosphereLightingMode } from "../dist/es/AtmosphereLighting";
import { MaprayError } from "../dist/es/MaprayError";
import { flushMicrotasks, createDeferred } from "./helpers/async";


const ORIGIN = new GeoPoint( 139.7454, 35.6586, 10 );


// jsdom は fetch を持たない。既定では応答を返さず、splat を読み込み中のままにする
beforeEach( () => {
    global.fetch = jest.fn( () => new Promise( () => {} ) );
} );

afterEach( () => {
    delete global.fetch;
    jest.restoreAllMocks();
} );


function loadingSplat( option = {}, log = () => {} )
{
    return new GaussianSplat( { origin: ORIGIN, url: "https://example.com/site.ply", ...option }, log );
}


/** 値を受け取るボックス */
function newBox()
{
    return { min: [ 0, 0, 0 ], max: [ 0, 0, 0 ] };
}


describe( "GaussianSplat.formatOf", () => {

    test.each( [
        [ "https://example.com/a/site.ply",       "ply" ],
        [ "site.SPZ?token=abc",                   "spz" ],
        [ "site.glb#view",                        "glb" ],
        [ "https://example.com/x.ply/site.glb",   "glb" ],
    ] )( "tells the format of %s", ( url, want ) => {
        expect( GaussianSplat.formatOf( url ) ).toBe( want );
    } );

    test.each( [
        [ "an unknown extension", "site.splat" ],
        [ "an extension only in the query", "site?f=a.ply" ],
        [ "no URL", undefined ],
    ] )( "throws for %s", ( _label, url ) => {
        expect( () => GaussianSplat.formatOf( url ) ).toThrow( /format option/ );
    } );

} );


describe( "GaussianSplat.basisOf", () => {

    const UP = GaussianSplat.UpAxis;

    test.each( [
        [ "NEGATIVE_Y", UP.NEGATIVE_Y, [ 0, -1, 0 ] ],
        [ "POSITIVE_Y", UP.POSITIVE_Y, [ 0, 1, 0 ] ],
        [ "POSITIVE_Z", UP.POSITIVE_Z, [ 0, 0, 1 ] ],
        [ "NEGATIVE_Z", UP.NEGATIVE_Z, [ 0, 0, -1 ] ],
    ] )( "turns %s up and keeps x east without mirroring", ( _label, axis, up ) => {
        const m = GaussianSplat.basisOf( axis );
        expect( Array.from( GeoMath.transformDirection_A( m, up, GeoMath.createVector3() ) ) ).toEqual( [ 0, 0, 1 ] );
        expect( Array.from( GeoMath.transformDirection_A( m, [ 1, 0, 0 ], GeoMath.createVector3() ) ) ).toEqual( [ 1, 0, 0 ] );
        const det = m[0] * ( m[5] * m[10] - m[9] * m[6] ) - m[4] * ( m[1] * m[10] - m[9] * m[2] ) + m[8] * ( m[1] * m[6] - m[5] * m[2] );
        expect( det ).toBe( 1 );
    } );

} );


describe( "GaussianSplat", () => {

    test( "throws without url or data", () => {
        expect( () => new GaussianSplat( { origin: ORIGIN, format: "ply" }, () => {} ) ).toThrow( /needs either url or data/ );
    } );

    test( "throws for data without a format", () => {
        expect( () => new GaussianSplat( { origin: ORIGIN, data: new ArrayBuffer( 4 ) }, () => {} ) ).toThrow( /format option/ );
    } );

    test.each( [ "sog", "PLY" ] )( "throws a RangeError for the format %s", ( format ) => {
        expect( () => loadingSplat( { format } ) ).toThrow( RangeError );
        expect( () => loadingSplat( { format } ) ).toThrow( /^format must be one of "ply", "spz", "glb": / );
    } );

    test( "throws a RangeError for an unknown up axis", () => {
        expect( () => loadingSplat( { up_axis: "up" } ) ).toThrow( RangeError );
    } );

    test( "throws an invalid_value MaprayError for an empty URL", () => {
        expect( () => loadingSplat( { url: "" } ) ).toThrow( MaprayError );
        expect( () => loadingSplat( { url: "" } ) )
            .toThrow( expect.objectContaining( { code: "invalid_value", feature: "GaussianSplat.Option.url" } ) );
    } );

    test( "reads the data when the URL is empty", () => {
        expect( () => loadingSplat( { url: "", data: new ArrayBuffer( 4 ), format: "ply" } ) ).not.toThrow();
    } );

    test( "keeps the up axis when setUpAxis gets an unknown value", () => {
        const splat = loadingSplat();
        expect( () => splat.setUpAxis( null ) ).toThrow( RangeError );
        expect( splat.up_axis ).toBe( GaussianSplat.UpAxis.NEGATIVE_Y );
    } );

    test.each( [ "bright", 99 ] )( "keeps the lighting mode when setAtmosphereLightingMode gets %s", ( mode ) => {
        const splat = loadingSplat();
        expect( () => splat.setAtmosphereLightingMode( mode ) ).toThrow( RangeError );
        expect( splat.atmosphere_lighting_mode ).toBe( AtmosphereLightingMode.INHERIT );
    } );

    test( "rejects with fetch_error when the fetch is not ok", async () => {
        global.fetch = jest.fn().mockResolvedValue( { ok: false, status: 404 } );
        const splat = loadingSplat( { url: "https://example.com/missing.spz" } );
        await expect( splat.ready ).rejects.toMatchObject( { code: "fetch_error", message: expect.stringMatching( /HTTP 404/ ) } );
        expect( splat.status ).toBe( GaussianSplat.Status.FAILED );
        expect( global.fetch ).toHaveBeenCalledWith( "https://example.com/missing.spz", { signal: expect.any( AbortSignal ) } );
    } );

    test( "rejects with fetch_error when reading the response body fails", async () => {
        global.fetch = jest.fn().mockResolvedValue( { ok: true, arrayBuffer: () => Promise.reject( new TypeError( "network error" ) ) } );
        const splat = loadingSplat();
        await expect( splat.ready ).rejects.toMatchObject( { code: "fetch_error", message: expect.stringMatching( /network error/ ) } );
    } );

    test( "logs a failed load as an error on the splat", async () => {
        global.fetch = jest.fn().mockResolvedValue( { ok: false, status: 404 } );
        const log = jest.fn();
        const splat = loadingSplat( { url: "https://example.com/missing.spz" }, log );
        await splat.ready.catch( () => {} );
        expect( log.mock.calls.map( ( [ e ] ) => [ e.code, e.level, e.url, e.target ] ) )
            .toEqual( [ [ "fetch_error", "error", "https://example.com/missing.spz", splat ] ] );
    } );

    test( "does not log an aborted fetch", async () => {
        global.fetch = jest.fn().mockRejectedValue( new DOMException( "aborted", "AbortError" ) );
        const log = jest.fn();
        const splat = loadingSplat( {}, log );
        await expect( splat.ready ).rejects.toMatchObject( { name: "AbortError" } );
        expect( log ).not.toHaveBeenCalled();
    } );

    test( "marks an aborted fetch as canceled, not failed", async () => {
        global.fetch = jest.fn().mockRejectedValue( new DOMException( "aborted", "AbortError" ) );
        const splat = loadingSplat( {}, jest.fn() );
        await splat.ready.catch( () => {} );
        expect( { status: splat.status, error: splat.error } ).toEqual( { status: GaussianSplat.Status.CANCELED, error: null } );
    } );

    test( "rejects with the signal's reason when it aborts while the body is read", async () => {
        const controller = new AbortController();
        global.fetch = jest.fn().mockResolvedValue( { ok: true, arrayBuffer: () => {
            controller.abort( "stop" );
            return Promise.reject( new DOMException( "aborted", "AbortError" ) );
        } } );
        const splat = loadingSplat( { request_init: { signal: controller.signal } } );
        await expect( splat.ready ).rejects.toBe( "stop" );
        expect( splat.status ).toBe( GaussianSplat.Status.CANCELED );
    } );

    test( "cancels the worker load when the signal aborts", async () => {
        global.fetch = jest.fn().mockResolvedValue( { ok: true, arrayBuffer: async () => new ArrayBuffer( 4 ) } );
        const load = jest.spyOn( splat_worker_client, "load" ).mockImplementation( ( _format, _buffer, _degree, signal ) =>
            new Promise( ( _resolve, reject ) => { signal.addEventListener( "abort", () => reject( signal.reason ) ); } ) );
        const controller = new AbortController();
        const log = jest.fn();
        const splat = loadingSplat( { request_init: { signal: controller.signal } }, log );
        await new Promise( resolve => setTimeout( resolve, 0 ) );
        expect( load ).toHaveBeenCalledTimes( 1 );
        controller.abort();
        await expect( splat.ready ).rejects.toMatchObject( { name: "AbortError" } );
        expect( splat.status ).toBe( GaussianSplat.Status.CANCELED );
        expect( log ).not.toHaveBeenCalled();
    } );

    test( "logs an invalid max SH degree when it is created", () => {
        const log = jest.fn();
        loadingSplat( { max_sh_degree: -1 }, log );
        expect( log.mock.calls.map( ( [ e ] ) => e.code ) ).toEqual( [ "invalid_value" ] );
    } );

    /**
     * 読み込みを終えた splat
     *
     * jsdom は Worker を持たないので、読み込んだデータを直接入れる
     */
    function readySplat( { sh_degree = 2, antialiased = false, bounds_min = [ 0, 0, 0 ], bounds_max = [ 0, 0, 0 ] } = {},
                         log = () => {} )
    {
        const splat = loadingSplat( {}, log );
        splat._status = GaussianSplat.Status.READY;
        splat._data = { count: 1, sh_degree, antialiased, splats: new Uint32Array( 8 ), sh: null, bounds_min, bounds_max };
        return splat;
    }

    // 壊れる値の警告は render_parameters を読んだときに出る
    function readRenderParameters( splat )
    {
        return splat.render_parameters;
    }

    test.each( [
        [ "above 3", 5 ],
        [ "negative", -1 ],
        [ "fractional", 1.7 ],
    ] )( "keeps an SH degree %s as given", ( _label, degree ) => {
        const splat = loadingSplat();
        splat.setShDegree( degree );
        expect( splat.sh_degree ).toBe( degree );
    } );

    test.each( [
        // データの次数 2 で頭打ちになる
        [ 5,   2 ],
        [ 1.7, 1 ],
        [ -1,  0 ],
        [ NaN, 2 ],
    ] )( "draws an SH degree of %s as %s for degree-2 data", ( degree, want ) => {
        const splat = readySplat( { sh_degree: 2 } );
        splat.setShDegree( degree );
        expect( splat.render_parameters.sh_degree ).toBe( want );
    } );

    test( "draws with the data's antialiasing", () => {
        expect( readySplat( { antialiased: true } ).render_parameters.antialiased ).toBe( true );
    } );

    test( "logs a negative SH degree once while it stays negative", () => {
        const log = jest.fn();
        const splat = readySplat( {}, log );
        splat.setShDegree( -1 );
        readRenderParameters( splat );
        readRenderParameters( splat );
        expect( log.mock.calls.map( ( [ e ] ) => [ e.code, e.feature, e.target ] ) )
            .toEqual( [ [ "invalid_value", "GaussianSplat.setShDegree()", splat ] ] );
    } );

    test( "logs a negative SH degree again after a valid one", () => {
        const log = jest.fn();
        const splat = readySplat( {}, log );
        splat.setShDegree( -1 );
        readRenderParameters( splat );
        splat.setShDegree( 1 );
        readRenderParameters( splat );
        splat.setShDegree( -2 );
        readRenderParameters( splat );
        expect( log ).toHaveBeenCalledTimes( 2 );
    } );

    test.each( [
        [ 5,   3 ],
        [ 1.7, 1 ],
        [ -1,  0 ],
        [ NaN, 3 ],
    ] )( "loads a max SH degree of %s as %s", async ( degree, want ) => {
        const load = jest.spyOn( splat_worker_client, "load" ).mockReturnValue( new Promise( () => {} ) );
        loadingSplat( { url: undefined, data: new ArrayBuffer( 4 ), format: "ply", max_sh_degree: degree } );
        await flushMicrotasks();
        expect( load.mock.calls[0][2] ).toBe( want );
    } );

    test.each( [
        // 負は 0、NaN は既定値 (DEFAULT_LOD_DENSITY)
        [ -1,       0 ],
        [ NaN,      GaussianSplat.DEFAULT_LOD_DENSITY ],
        [ Infinity, Infinity ],
    ] )( "draws a LoD density of %s as %s", ( density, want ) => {
        const splat = readySplat();
        splat.setLodDensity( density );
        expect( splat.lod_density ).toBe( density );
        expect( splat.render_parameters.lod_density ).toBe( want );
    } );

    test( "logs a negative LoD density once while it stays negative", () => {
        const log = jest.fn();
        const splat = readySplat( {}, log );
        splat.setLodDensity( -1 );
        readRenderParameters( splat );
        readRenderParameters( splat );
        expect( log.mock.calls.map( ( [ e ] ) => [ e.code, e.feature ] ) ).toEqual( [ [ "invalid_value", "GaussianSplat.setLodDensity()" ] ] );
    } );

    test.each( [ NaN, Infinity ] )( "draws a minimum contribution of %s as the default and logs it", ( value ) => {
        const log = jest.fn();
        const splat = readySplat( {}, log );
        splat.setMinContribution( value );
        expect( splat.render_parameters.min_contribution ).toBe( GaussianSplat.DEFAULT_MIN_CONTRIBUTION );
        expect( log.mock.calls.map( ( [ e ] ) => [ e.code, e.feature ] ) )
            .toEqual( [ [ "invalid_value", "GaussianSplat.setMinContribution()" ] ] );
    } );

    test.each( [ Infinity, NaN ] )( "draws splats for a point size of %s and logs it", ( size ) => {
        const log = jest.fn();
        const splat = readySplat( {}, log );
        splat.setPointSize( size );
        expect( splat.render_parameters.point_size ).toBe( 0 );
        expect( log.mock.calls.map( ( [ e ] ) => e.feature ) ).toEqual( [ "GaussianSplat.setPointSize()" ] );
    } );

    describe( "placement that is not finite", () => {

        const DEVICE = {
            limits: { max_storage_buffer_size: 1 << 20 },
            createBuffer: () => ( { write() {}, destroy() {} } ),
        };

        function drawableSplat( log )
        {
            const splat = readySplat( {}, log );
            splat._data = { ...splat._data, chunk_starts: Uint32Array.of( 0, 1 ), chunk_bounds: new Float32Array( 6 ) };
            return splat;
        }

        test.each( [
            [ "longitude", new GeoPoint( NaN, 35.6586, 10 ) ],
            [ "latitude",  new GeoPoint( 139.7454, Infinity, 10 ) ],
            [ "altitude",  new GeoPoint( 139.7454, 35.6586, -Infinity ) ],
        ] )( "draws nothing when the %s is not finite and logs it once", ( _label, origin ) => {
            const log = jest.fn();
            const splat = drawableSplat( log );
            splat.setOrigin( origin );
            expect( [ splat.gpuResources( DEVICE ), splat.gpuResources( DEVICE ) ] ).toEqual( [ null, null ] );
            expect( log.mock.calls.map( ( [ e ] ) => [ e.code, e.level, e.feature, e.target ] ) )
                .toEqual( [ [ "invalid_value", "error", "GaussianSplat.setOrigin()", splat ] ] );
        } );

        test.each( [
            [ "heading", new Orientation( NaN, 0, 0 ) ],
            [ "tilt",    new Orientation( 0, Infinity, 0 ) ],
            [ "roll",    new Orientation( 0, 0, -Infinity ) ],
        ] )( "draws nothing when the %s is not finite and logs it once", ( _label, orientation ) => {
            const log = jest.fn();
            const splat = drawableSplat( log );
            splat.setOrientation( orientation );
            expect( [ splat.gpuResources( DEVICE ), splat.gpuResources( DEVICE ) ] ).toEqual( [ null, null ] );
            expect( log.mock.calls.map( ( [ e ] ) => [ e.code, e.level, e.feature, e.target ] ) )
                .toEqual( [ [ "invalid_value", "error", "GaussianSplat.setOrientation()", splat ] ] );
        } );

        test( "keeps an origin that is not finite as given", () => {
            const splat = drawableSplat();
            splat.setOrigin( new GeoPoint( NaN, 35.6586, 10 ) );
            expect( splat.getOrigin( new GeoPoint() ).longitude ).toBeNaN();
        } );

        test( "draws again once the origin is finite, and logs it again when it is not", () => {
            const log = jest.fn();
            const splat = drawableSplat( log );
            splat.setOrigin( new GeoPoint( NaN, 35.6586, 10 ) );
            const before = splat.gpuResources( DEVICE );
            splat.setOrigin( ORIGIN );
            const finite = splat.gpuResources( DEVICE );
            splat.setOrigin( new GeoPoint( NaN, 35.6586, 10 ) );
            const after = splat.gpuResources( DEVICE );
            expect( [ before, finite !== null, after ] ).toEqual( [ null, true, null ] );
            expect( log ).toHaveBeenCalledTimes( 2 );
        } );

    } );

    test.each( [ NaN, Infinity, -Infinity, 1e39 ] )( "draws an opacity scale of %s as 1 and logs it once", ( value ) => {
        const log = jest.fn();
        const splat = readySplat( {}, log );
        splat.setOpacityScale( value );
        expect( splat.opacity_scale ).toBe( value );
        expect( splat.render_parameters.opacity_scale ).toBe( 1 );
        readRenderParameters( splat );
        expect( log.mock.calls.map( ( [ e ] ) => [ e.code, e.level, e.feature, e.target ] ) )
            .toEqual( [ [ "invalid_value", "warning", "GaussianSplat.setOpacityScale()", splat ] ] );
    } );

    test( "keeps a negative opacity scale as given", () => {
        const splat = readySplat();
        splat.setOpacityScale( -0.5 );
        expect( splat.opacity_scale ).toBe( -0.5 );
        expect( splat.render_parameters.opacity_scale ).toBe( -0.5 );
    } );

    test( "writes the origin into the given point", () => {
        const splat = loadingSplat();
        const dst = new GeoPoint();
        expect( splat.getOrigin( dst ) ).toBe( dst );
        expect( [ dst.longitude, dst.latitude, dst.altitude ] ).toEqual( [ ORIGIN.longitude, ORIGIN.latitude, ORIGIN.altitude ] );
    } );

    test( "writes the orientation into the given orientation", () => {
        const splat = loadingSplat( { orientation: new Orientation( 30, 10, -5 ) } );
        const dst = new Orientation();
        expect( splat.getOrientation( dst ) ).toBe( dst );
        expect( [ dst.heading, dst.tilt, dst.roll ] ).toEqual( [ 30, 10, -5 ] );
    } );

    test( "copies the clip box it is given", () => {
        const splat = loadingSplat();
        const box = { min: [ -1, -2, -3 ], max: [ 1, 2, 3 ] };
        splat.setClipBox( box );
        box.min[0] = -100;
        expect( splat.getClipBox( newBox() ) ).toEqual( { min: [ -1, -2, -3 ], max: [ 1, 2, 3 ] } );
    } );

    test( "returns the dst it writes the clip box into", () => {
        const splat = loadingSplat();
        splat.setClipBox( { min: [ -1, -2, -3 ], max: [ 1, 2, 3 ] } );
        const dst = newBox();
        expect( splat.getClipBox( dst ) ).toBe( dst );
    } );

    test( "keeps the clip box when the dst is changed", () => {
        const splat = loadingSplat();
        splat.setClipBox( { min: [ -1, -2, -3 ], max: [ 1, 2, 3 ] } );
        splat.getClipBox( newBox() ).max[0] = 100;
        expect( splat.getClipBox( newBox() ).max[0] ).toBe( 1 );
    } );

    test( "clears the clip box with null", () => {
        const splat = loadingSplat();
        splat.setClipBox( { min: [ -1, -2, -3 ], max: [ 1, 2, 3 ] } );
        splat.setClipBox( null );
        expect( splat.getClipBox( newBox() ) ).toBeNull();
    } );

    test( "leaves the dst as it is without a clip box", () => {
        const dst = { min: [ 7, 7, 7 ], max: [ 8, 8, 8 ] };
        loadingSplat().getClipBox( dst );
        expect( dst ).toEqual( { min: [ 7, 7, 7 ], max: [ 8, 8, 8 ] } );
    } );

    test( "writes the bounds of the loaded data into the dst and returns it", () => {
        const splat = readySplat( { bounds_min: [ -4, -2, 0.5 ], bounds_max: [ 4, 2, 1 ] } );
        const dst = newBox();
        expect( splat.getBounds( dst ) ).toBe( dst );
        expect( dst ).toEqual( { min: [ -4, -2, 0.5 ], max: [ 4, 2, 1 ] } );
    } );

    test( "returns null for the bounds and leaves the dst while it loads", () => {
        const dst = { min: [ 7, 7, 7 ], max: [ 8, 8, 8 ] };
        expect( loadingSplat().getBounds( dst ) ).toBeNull();
        expect( dst ).toEqual( { min: [ 7, 7, 7 ], max: [ 8, 8, 8 ] } );
    } );

    describe( "getObjectToGocsMatrix", () => {

        /** 原点の真上 `height` m の GOCS の位置 */
        function above( height )
        {
            const mlocs = ORIGIN.getMlocsToGocsMatrix( GeoMath.createMatrix() );
            return GeoMath.transformPosition_A( mlocs, [ 0, 0, height ], GeoMath.createVector3() );
        }

        function place( splat, position )
        {
            const m = splat.getObjectToGocsMatrix( GeoMath.createMatrix() );
            return GeoMath.transformPosition_A( m, position, GeoMath.createVector3() );
        }

        function expectAt( actual, expected )
        {
            expect( Math.hypot( actual[0] - expected[0], actual[1] - expected[1], actual[2] - expected[2] ) ).toBeLessThan( 1e-6 );
        }

        test( "puts −y of the data up from the origin, times the scale", () => {
            const splat = loadingSplat( { scale: 2 } );
            expectAt( place( splat, [ 0, -1, 0 ] ), above( 2 ) );
        } );

        test.each( [ 0, NaN, Infinity ] )( "places the data at scale 1 for a scale of %s and logs it", ( scale ) => {
            const log = jest.fn();
            const splat = loadingSplat( {}, log );
            splat.setScale( scale );
            expectAt( place( splat, [ 0, -1.5, 0 ] ), above( 1.5 ) );
            expect( log.mock.calls.map( ( [ e ] ) => e.feature ) ).toEqual( [ "GaussianSplat.setScale()" ] );
        } );

        test( "follows a change of the up axis", () => {
            const splat = loadingSplat();
            splat.setUpAxis( GaussianSplat.UpAxis.POSITIVE_Z );
            expectAt( place( splat, [ 0, 0, 3 ] ), above( 3 ) );
        } );

        test( "applies the transform of the data (glb) before the placement", () => {
            const splat = loadingSplat();
            // 行列は glb の単位行列のノードから作るもの (y と z の反転)
            splat._data = { sh_degree: 0, transform: new Float64Array( [ 1, 0, 0, 0,  0, -1, 0, 0,  0, 0, -1, 0,  0, 0, 0, 1 ] ) };
            splat.setScale( 1 );
            // glTF の +y が上
            expectAt( place( splat, [ 0, 4, 0 ] ), above( 4 ) );
        } );

    } );

} );


describe( "GaussianSplatCollection", () => {

    function addLoading( collection )
    {
        return collection.add( { origin: ORIGIN, url: "https://example.com/site.ply" } );
    }

    /** 目標を満たす間隔でフレームを進め、予算を落ち着かせる */
    function settle( controller )
    {
        for ( let i = 0; i <= 2 * SplatBudgetController.WINDOW; ++i ) controller.update( i * 30, 2_000_000, Infinity, 1000 / 30 );
    }

    test( "creates a splat from the options and adds it", () => {
        const collection = new GaussianSplatCollection( () => {} );
        const splat = addLoading( collection );
        expect( splat ).toBeInstanceOf( GaussianSplat );
        expect( collection.length ).toBe( 1 );
        expect( collection.get( 0 ) ).toBe( splat );
    } );

    test.each( [ -1, 1, 0.5 ] )( "throws a RangeError to get index %s of one splat", ( index ) => {
        const collection = new GaussianSplatCollection( () => {} );
        addLoading( collection );
        expect( () => collection.get( index ) ).toThrow( RangeError );
    } );

    test( "adds nothing when the options are invalid", () => {
        const collection = new GaussianSplatCollection( () => {} );
        expect( () => collection.add( { origin: ORIGIN, url: "site.splat" } ) ).toThrow();
        expect( collection.length ).toBe( 0 );
    } );

    test( "disposes a splat it removes", () => {
        const collection = new GaussianSplatCollection( () => {} );
        const a = addLoading( collection );
        const b = addLoading( collection );
        collection.remove( a );
        expect( a.status ).toBe( GaussianSplat.Status.DISPOSED );
        expect( b.status ).toBe( GaussianSplat.Status.LOADING );
        expect( collection.length ).toBe( 1 );
    } );

    test( "ignores a splat it does not hold", () => {
        const collection = new GaussianSplatCollection( () => {} );
        const held = addLoading( collection );
        const other = loadingSplat();
        collection.remove( other );
        expect( collection.length ).toBe( 1 );
        expect( held.status ).toBe( GaussianSplat.Status.LOADING );
        expect( other.status ).toBe( GaussianSplat.Status.LOADING );
    } );

    test( "disposes every splat it clears", () => {
        const collection = new GaussianSplatCollection( () => {} );
        const a = addLoading( collection );
        const b = addLoading( collection );
        collection.clear();
        expect( [ a.status, b.status ] ).toEqual( [ GaussianSplat.Status.DISPOSED, GaussianSplat.Status.DISPOSED ] );
        expect( collection.length ).toBe( 0 );
    } );

    test( "drops the data of a splat removed while it loads", async () => {
        global.fetch = jest.fn().mockResolvedValue( { ok: true, arrayBuffer: async () => new ArrayBuffer( 4 ) } );
        const loaded = createDeferred();
        jest.spyOn( splat_worker_client, "load" ).mockReturnValue( loaded.promise );
        const collection = new GaussianSplatCollection( () => {} );
        const splat = addLoading( collection );
        await flushMicrotasks();
        collection.remove( splat );
        loaded.resolve( { count: 2, sh_degree: 0, antialiased: false, splats: new Uint32Array( 16 ), sh: null,
                          bounds_min: [ 0, 0, 0 ], bounds_max: [ 1, 1, 1 ] } );
        await splat.ready;
        expect( splat.status ).toBe( GaussianSplat.Status.DISPOSED );
        expect( splat.count ).toBe( 0 );
    } );

    test( "aborts the download of a splat removed while it loads", async () => {
        global.fetch = jest.fn( ( _url, init ) => new Promise( ( _resolve, reject ) => {
            init.signal.addEventListener( "abort", () => reject( init.signal.reason ) );
        } ) );
        const load = jest.spyOn( splat_worker_client, "load" );
        const log = jest.fn();
        const collection = new GaussianSplatCollection( log );
        const splat = addLoading( collection );
        const signal = global.fetch.mock.calls[0][1].signal;
        collection.remove( splat );
        expect( signal.aborted ).toBe( true );
        await splat.ready;
        expect( splat.status ).toBe( GaussianSplat.Status.DISPOSED );
        expect( load ).not.toHaveBeenCalled();
        expect( log ).not.toHaveBeenCalled();
    } );

    test( "cancels the worker load of a splat removed while it loads", async () => {
        global.fetch = jest.fn().mockResolvedValue( { ok: true, arrayBuffer: async () => new ArrayBuffer( 4 ) } );
        const load = jest.spyOn( splat_worker_client, "load" ).mockReturnValue( new Promise( () => {} ) );
        const collection = new GaussianSplatCollection( () => {} );
        const splat = addLoading( collection );
        await new Promise( resolve => setTimeout( resolve, 0 ) );
        collection.remove( splat );
        expect( load.mock.calls[0][3].aborted ).toBe( true );
    } );

    test( "resets the drawn count of every splat", () => {
        const collection = new GaussianSplatCollection( () => {} );
        const a = addLoading( collection );
        const b = addLoading( collection );
        // 描いた数だけを持つ GPU の資源を置く
        a._gpu = { lod: { total: 5 } };
        b._gpu = { lod: { total: 7 } };
        collection.resetDrawnCounts();
        expect( [ a.drawn_count, b.drawn_count ] ).toEqual( [ 0, 0 ] );
    } );

    test( "destroys the GPU buffers of a splat it removes", () => {
        const collection = new GaussianSplatCollection( () => {} );
        const splat = addLoading( collection );
        splat._status = GaussianSplat.Status.READY;
        splat._data = { count: 1, sh_degree: 0, antialiased: false, splats: new Uint32Array( 8 ), sh: null,
                        bounds_min: [ 0, 0, 0 ], bounds_max: [ 0, 0, 0 ],
                        chunk_starts: Uint32Array.of( 0, 1 ), chunk_bounds: new Float32Array( 6 ) };
        const buffers = [];
        const device = {
            limits: { max_storage_buffer_size: 1 << 20 },
            createBuffer: () => {
                const buffer = { write() {}, destroy: jest.fn() };
                buffers.push( buffer );
                return buffer;
            },
        };
        expect( splat.gpuResources( device ) ).not.toBeNull();
        collection.remove( splat );
        // splat・SH・チャンクの表の 3 つ
        expect( buffers.map( b => b.destroy.mock.calls.length ) ).toEqual( [ 1, 1, 1 ] );
        expect( splat.status ).toBe( GaussianSplat.Status.DISPOSED );
    } );

    test( "resets the count of a loaded splat it removes", () => {
        const collection = new GaussianSplatCollection( () => {} );
        const splat = addLoading( collection );
        splat._status = GaussianSplat.Status.READY;
        splat._data = { count: 1, sh_degree: 0, antialiased: false, splats: new Uint32Array( 8 ), sh: null,
                        bounds_min: [ 0, 0, 0 ], bounds_max: [ 0, 0, 0 ] };
        collection.remove( splat );
        expect( splat.count ).toBe( 0 );
    } );

    test( "keeps a negative splat budget as given", () => {
        const collection = new GaussianSplatCollection( () => {} );
        collection.setSplatBudget( -5 );
        expect( collection.splat_budget ).toBe( -5 );
    } );

    test( "keeps a negative target frame rate as given", () => {
        const collection = new GaussianSplatCollection( () => {} );
        collection.setTargetFrameRate( -1 );
        expect( collection.target_frame_rate ).toBe( -1 );
    } );

    test.each( [
        [ "splat budget", "setSplatBudget", "splat_budget", "splatBudgetForDraw", 2_000_000 ],
        [ "target frame rate", "setTargetFrameRate", "target_frame_rate", "targetFrameRateForDraw", 60 ],
    ] )( "uses 0 for a %s of NaN and logs it once", ( _label, setter, property, getter, valid ) => {
        const log = jest.fn();
        const collection = new GaussianSplatCollection( log );
        collection[setter]( NaN );
        expect( collection[property] ).toBeNaN();
        expect( [ collection[getter](), collection[getter]() ] ).toEqual( [ 0, 0 ] );
        expect( log.mock.calls.map( ( [ e ] ) => [ e.code, e.level, e.feature, e.target ] ) )
            .toEqual( [ [ "invalid_value", "warning", `GaussianSplatCollection.${setter}()`, undefined ] ] );

        collection[setter]( valid );
        expect( collection[getter]() ).toBe( valid );
        collection[setter]( NaN );
        collection[getter]();
        expect( log ).toHaveBeenCalledTimes( 2 );
    } );

    test( "keeps the settled budget when the same target frame rate is set", () => {
        const collection = new GaussianSplatCollection( () => {} );
        settle( collection.budget_controller );
        collection.setTargetFrameRate( collection.target_frame_rate );
        expect( collection.budget_controller.settled ).toBe( true );
    } );

    test( "restarts the budget when the target frame rate changes", () => {
        const collection = new GaussianSplatCollection( () => {} );
        settle( collection.budget_controller );
        collection.setTargetFrameRate( 60 );
        expect( collection.budget_controller.settled ).toBe( false );
    } );

    test( "keeps the settled budget when the same splat budget is set", () => {
        const collection = new GaussianSplatCollection( () => {} );
        settle( collection.budget_controller );
        collection.setSplatBudget( collection.splat_budget );
        expect( collection.budget_controller.settled ).toBe( true );
    } );

    test( "restarts the budget when the splat budget changes", () => {
        const collection = new GaussianSplatCollection( () => {} );
        settle( collection.budget_controller );
        collection.setSplatBudget( 2_000_000 );
        expect( collection.budget_controller.settled ).toBe( false );
    } );

    test( "counts the splats still loading", () => {
        const collection = new GaussianSplatCollection( () => {} );
        addLoading( collection );
        addLoading( collection );
        collection.remove( addLoading( collection ) );
        expect( collection.getNumLoading() ).toBe( 2 );
    } );

} );
