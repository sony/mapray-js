import DeviceProfile from "../dist/es/DeviceProfile";
import Viewer from "../dist/es/Viewer";
import B3dCollection from "../dist/es/B3dCollection";
import RenderEffects from "../dist/es/RenderEffects";
import PointCloudCollection from "../dist/es/PointCloudCollection";


// 実 Tiles3DScene のコンストラクタは WebGL と TileTree が要るので軽いクラスに差し替える (instanceof は同じモジュールを見るので通る)
jest.mock( "../dist/es/3dtiles/Tiles3DScene", () => ( { __esModule: true, default: class {
    constructor( owner, provider, mesh_loader, options ) {
        this._sse_threshold = options?.sse_threshold ?? 19;
        this._max_texture_size = 0;
        this._max_cache_bytes = options?.max_cache_bytes ?? Number.POSITIVE_INFINITY;
        this._max_content_bytes = options?.max_content_bytes ?? Number.POSITIVE_INFINITY;
    }
    setSseThreshold( v ) { this._sse_threshold = v; }
    get sse_threshold() { return this._sse_threshold; }
    setMaxTextureSize( v ) { this._max_texture_size = v; }
    get max_texture_size() { return this._max_texture_size; }
    setMaxCacheBytes( v ) { this._max_cache_bytes = v; }
    get max_cache_bytes() { return this._max_cache_bytes; }
    setMaxContentBytes( v ) { this._max_content_bytes = v; }
    get max_content_bytes() { return this._max_content_bytes; }
} } ) );


const MIB = 1024 * 1024;


/** 公開 API では観測できない配線を見るため private フィールドを直接置く */
function createCollection()
{
    const collection = Object.create( B3dCollection.prototype );
    collection._b3d_scenes = new Set();
    collection._tiles3d_mesh_loader = { setThreadCount() {} };
    collection._default_sse_threshold = undefined;
    collection._default_max_texture_size = undefined;
    collection._default_max_cache_bytes = undefined;
    collection._default_max_content_bytes = undefined;
    collection._default_b3d_lod_factor = undefined;
    collection._default_loader_threads = undefined;
    return collection;
}


const created_loaders = [];

afterEach( () => {
    for ( const dispose of created_loaders.splice( 0 ) ) {
        dispose();
    }
} );

function withFakeWorkers( fn )
{
    const workers = [];
    const saved = {
        Worker: global.Worker,
        createObjectURL: global.URL.createObjectURL,
        revokeObjectURL: global.URL.revokeObjectURL,
    };
    global.Worker = class {
        constructor() { this.terminated = false; workers.push( this ); }
        postMessage() {}
        terminate() { this.terminated = true; }
    };
    global.URL.createObjectURL = () => "blob:fake";
    global.URL.revokeObjectURL = () => {};
    try {
        return fn( workers );
    }
    finally {
        global.Worker = saved.Worker;
        global.URL.createObjectURL = saved.createObjectURL;
        global.URL.revokeObjectURL = saved.revokeObjectURL;
    }
}


/** 公開 API では観測できない配線を見るため private フィールドを直接置く */
function createViewerFake( collection )
{
    const viewer = Object.create( Viewer.prototype );
    viewer._device_profile = null;
    viewer._atmosphere = null;
    viewer._post_process_pipeline = null;
    viewer._pixel_ratio = 1;
    viewer._camera = { setCanvasPixelRatio() {} };
    viewer._canvas_element = { clientWidth: 100, clientHeight: 50, width: 100, height: 50 };
    viewer._glenv = { has_device: false };
    viewer._b3d_collection = collection;
    viewer._scene = {
        setPbrQuality() {},
        setPunctualQuality() {},
        setAtmosphereDrivenStrideCap() {},
        setPunctualDistance() {},
        setGroundPunctualEnabled() {},
        setDefaultLodFactor() {},
    };
    viewer._light_shadow = null;
    viewer._cloudVisualizer = null;
    viewer._render_effects = new RenderEffects();
    viewer._water_quality = undefined;
    // 既製プロファイルは地形と点群の項目も持つ
    viewer._ω_limit = 6;
    viewer._dots_per_pixel = 1;
    viewer._point_cloud_collection = { setDefaultPointsPerPixel() {} };
    return viewer;
}


test( "scenes created after applying the profile receive tiles3d.max_cache_bytes as default", () => {
    const collection = createCollection();
    const viewer = createViewerFake( collection );

    viewer.applyDeviceProfile( DeviceProfile.IPAD_LOW );

    const scene = collection.createTiles3DScene( {} );
    expect( scene.max_cache_bytes ).toBe( 256 * MIB );
    expect( scene.sse_threshold ).toBe( 60 );
    expect( scene.max_texture_size ).toBe( 1024 );
} );


test( "a budget given in the scene options wins over the profile default", () => {
    const collection = createCollection();
    const viewer = createViewerFake( collection );

    viewer.applyDeviceProfile( DeviceProfile.IPAD_LOW );

    const scene = collection.createTiles3DScene( {}, { max_cache_bytes: 64 * MIB, sse_threshold: 4 } );
    expect( scene.max_cache_bytes ).toBe( 64 * MIB );
    expect( scene.sse_threshold ).toBe( 4 );
    expect( scene.max_texture_size ).toBe( 1024 );   // テクスチャ上限にはオプションが無い
} );


test( "scenes created after applying the profile receive tiles3d.max_content_bytes as default", () => {
    const collection = createCollection();
    const viewer = createViewerFake( collection );

    viewer.applyDeviceProfile( DeviceProfile.IPAD_LOW );

    expect( collection.createTiles3DScene( {} ).max_content_bytes ).toBe( 32 * MIB );
    // オプションで明示した上限が勝つ
    expect( collection.createTiles3DScene( {}, { max_content_bytes: 4096 } ).max_content_bytes ).toBe( 4096 );

    viewer.applyDeviceProfile( DeviceProfile.DESKTOP_STANDARD );
    // 既製プロファイルは全項目を持つので、iPad の上限は残らない
    expect( collection.createTiles3DScene( {} ).max_content_bytes ).toBe( Number.POSITIVE_INFINITY );
} );


test( "overrideDeviceProfile sets only the given tiles3d fields on scenes created afterwards", () => {
    const collection = createCollection();
    const viewer = createViewerFake( collection );

    viewer.overrideDeviceProfile( { tiles3d: { max_texture_size: 2048 } } );

    const scene = collection.createTiles3DScene( {} );
    expect( scene.max_cache_bytes ).toBe( Number.POSITIVE_INFINITY );
    expect( scene.sse_threshold ).toBe( 19 );
    expect( scene.max_texture_size ).toBe( 2048 );
} );


test( "applying a profile later reaches scenes created before it", () => {
    const collection = createCollection();
    const viewer = createViewerFake( collection );

    const scene = collection.createTiles3DScene( {} );
    expect( scene.max_cache_bytes ).toBe( Number.POSITIVE_INFINITY );

    viewer.applyDeviceProfile( DeviceProfile.IPAD_HIGH );
    expect( scene.max_cache_bytes ).toBe( 512 * MIB );
    expect( scene.sse_threshold ).toBe( 45 );
} );


test( "the loader created after applying the profile uses tiles3d.loader_threads workers", () => {
    const collection = createCollection();
    collection._tiles3d_mesh_loader = undefined;
    collection._viewer = { glenv: {} };
    const viewer = createViewerFake( collection );

    withFakeWorkers( ( workers ) => {
        viewer.applyDeviceProfile( DeviceProfile.IPAD_LOW );
        collection.createTiles3DScene( {} );

        const loader = collection._tiles3d_mesh_loader;
        created_loaders.push( () => loader.dispose() );
        expect( loader.getThreadCount() ).toBe( 1 );
        expect( workers.length ).toBe( 1 );
        loader.dispose();
    } );
} );


test( "overrideDeviceProfile without loader_threads keeps four loader workers", () => {
    const collection = createCollection();
    collection._tiles3d_mesh_loader = undefined;
    collection._viewer = { glenv: {} };
    const viewer = createViewerFake( collection );

    withFakeWorkers( ( workers ) => {
        viewer.overrideDeviceProfile( { tiles3d: { max_texture_size: 2048 } } );
        collection.createTiles3DScene( {} );

        const loader = collection._tiles3d_mesh_loader;
        created_loaders.push( () => loader.dispose() );
        expect( loader.getThreadCount() ).toBe( 4 );
        expect( workers.length ).toBe( 4 );
        loader.dispose();
    } );
} );


test( "applying a profile later shrinks the existing loader", () => {
    const collection = createCollection();
    collection._tiles3d_mesh_loader = undefined;
    collection._viewer = { glenv: {} };
    const viewer = createViewerFake( collection );

    withFakeWorkers( ( workers ) => {
        collection.createTiles3DScene( {} );
        expect( workers.length ).toBe( 4 );

        viewer.applyDeviceProfile( DeviceProfile.IPAD_LOW );

        const loader = collection._tiles3d_mesh_loader;
        created_loaders.push( () => loader.dispose() );
        expect( loader.getThreadCount() ).toBe( 1 );
        expect( workers.filter( w => !w.terminated ).length ).toBe( 1 );
        loader.dispose();
    } );
} );


test( "the default points per pixel reaches existing point clouds and the ones added later", () => {
    const set_calls = [];
    const existing = { setPointsPerPixel( v ) { set_calls.push( [ "existing", v ] ); } };
    const collection = Object.create( PointCloudCollection.prototype );
    collection._items = [ existing ];
    collection._default_points_per_pixel = undefined;

    collection.setDefaultPointsPerPixel( 0.4 );
    expect( set_calls ).toEqual( [ [ "existing", 0.4 ] ] );
    expect( collection._default_points_per_pixel ).toBe( 0.4 );
} );
