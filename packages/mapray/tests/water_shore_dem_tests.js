import WaterPolygonEntityVisualizer from "../dist/es/WaterPolygonEntityVisualizer";
import AltitudeMode from "../dist/es/AltitudeMode";
import Globe from "../dist/es/Globe";


// 汀線マップは DEM から陸を取る。DEM はタイルが届くたびに細かくなるので、焼いた結果が
// タイルの届き方に依ると、同じ場面でも実行ごとに汀線が変わる (ビジュアルテストの揺れ)。
// ここでは届く順だけが違う 2 通りの DEM で焼き、落ち着いた後の汀線マップが一致するかを見る。


// 西の岸から 90〜150 m 沖の島。汀線帯 (160 m) の中にあるので汀線マップに写るが、
// 境界の標本点 (境界上と 60 m 外) とはタイルを共有しない。
const ISLAND = { lon0: 139.0010, lon1: 139.0016, lat0: 35.0030, lat1: 35.0050 };
const WATER  = { lon0: 139.0000, lon1: 139.0100, lat0: 35.0000, lat1: 35.0080 };
const TILE_DEG = 0.00025;


/**
 * 粗い DEM と、要求されたら届く細かい DEM の 2 段だけを持つ地形。
 *
 * 粗い DEM は水域の外が陸 (+10 m)、中が水 (-5 m)。細かい DEM はそれに島 (+20 m) を足す。
 * slow に当たるタイルは届くのが遅い。island: false なら島を持たない (島が写ることの確認用)。
 */
class FakeDem {

    constructor( { preload = false, island = true, delay = 3, slow_delay = 400, slow = () => false } = {} )
    {
        this.preload = preload;
        this.island = island;
        this.delay = delay;
        this.slow_delay = slow_delay;
        this.slow = slow;
        this.frame = 0;
        this.loaded = new Set();
        this.requested = new Map();     // key -> 届くフレーム
    }

    key( lon, lat ) { return Math.floor( lon / TILE_DEG ) + ":" + Math.floor( lat / TILE_DEG ); }

    isLoaded( lon, lat ) { return this.preload || this.loaded.has( this.key( lon, lat ) ); }

    request( lon, lat )
    {
        const k = this.key( lon, lat );
        if ( this.preload || this.loaded.has( k ) || this.requested.has( k ) ) return;
        const tlon = ( Math.floor( lon / TILE_DEG ) + 0.5 ) * TILE_DEG;
        const tlat = ( Math.floor( lat / TILE_DEG ) + 0.5 ) * TILE_DEG;
        this.requested.set( k, this.frame + ( this.slow( tlon, tlat ) ? this.slow_delay : this.delay ) );
    }

    height( lon, lat )
    {
        const inside = WATER.lon0 < lon && lon < WATER.lon1 && WATER.lat0 < lat && lat < WATER.lat1;
        if ( !inside ) return 10;
        const on_island = ISLAND.lon0 < lon && lon < ISLAND.lon1 && ISLAND.lat0 < lat && ISLAND.lat1 > lat;
        return ( this.island && on_island && this.isLoaded( lon, lat ) ) ? 20 : -5;
    }

    level( lon, lat ) { return this.isLoaded( lon, lat ) ? 15 : 8; }

    tick()
    {
        ++this.frame;
        for ( const [ k, at ] of this.requested ) {
            if ( at <= this.frame ) {
                this.requested.delete( k );
                this.loaded.add( k );
            }
        }
    }

    get num_requested() { return this.requested.size; }

    /** Viewer の代わり。Globe の口は、今の DEM を読むものと細かさを決めて読むものの両方を持たせる。 */
    createViewer()
    {
        const dem = this;
        return {
            getElevation( lat, lon, request ) {
                if ( request && !dem.isLoaded( lon, lat ) ) dem.request( lon, lat );
                return dem.height( lon, lat );
            },
            globe: {
                getDemLevel( geo, request ) {
                    if ( request && !dem.isLoaded( geo.longitude, geo.latitude ) ) dem.request( geo.longitude, geo.latitude );
                    return dem.level( geo.longitude, geo.latitude );
                },
                getNumRequested() { return dem.num_requested; },
                createFixedDemReader() { return new FakeFixedDemReader( dem ); },
            },
        };
    }

}


/** Globe.FixedDemReader と同じ振る舞い。細かい DEM が届いていない点を覚え、要求し直す。 */
class FakeFixedDemReader {

    constructor( dem ) { this._dem = dem; this._missing = new Map(); }

    getElevation( point, _resolution )
    {
        const lon = point.longitude, lat = point.latitude;
        if ( !this._dem.isLoaded( lon, lat ) ) {
            this._dem.request( lon, lat );
            this._missing.set( this._dem.key( lon, lat ), [ lon, lat ] );
        }
        return this._dem.height( lon, lat );
    }

    get complete() { return this._missing.size === 0; }

    refresh()
    {
        for ( const [ k, [ lon, lat ] ] of [ ...this._missing ] ) {
            if ( this._dem.isLoaded( lon, lat ) ) this._missing.delete( k );
            else this._dem.request( lon, lat );
        }
        return this._missing.size === 0;
    }

    hold() {}

    reset() { this._missing.clear(); }

    clear() { this._missing.clear(); }

}


function createWater()
{
    const { lon0, lon1, lat0, lat1 } = WATER;
    return {
        boundaries: [ { points: [ lon0, lat0, 0, lon1, lat0, 0, lon1, lat1, 0, lon0, lat1, 0 ] } ],
        altitude_mode: AltitudeMode.ABSOLUTE,
        visibility: true,
        getHeight: () => 0,
    };
}


function hashMap( map )
{
    if ( !map ) return "none";
    let h = 0x811c9dc5;
    for ( const arr of [ map.index, map.tile_data, map.depth_map ] ) {
        const bytes = new Uint8Array( arr.buffer, arr.byteOffset, arr.byteLength );
        for ( let i = 0; i < bytes.length; ++i ) {
            h = Math.imul( h ^ bytes[i], 0x01000193 ) >>> 0;
        }
    }
    return h.toString( 16 );
}


/**
 * Viewer.waitForIdle と同じ条件 (DEM の通信も焼き待ちも無いフレームが 100 続く) まで回し、
 * そのときの汀線マップを返す。
 */
function bakeUntilIdle( dem )
{
    const vis = new WaterPolygonEntityVisualizer();
    const water = createWater();
    // 描画の経路 (GL) を通さずに水面を 1 枚持たせる。追加されたときと同じく焼き直しを立てる。
    vis._water_polygon_centers.set( water, {} );
    vis._shore_maps_dirty = true;
    const start = jest.spyOn( vis, "_startShoreJob" );

    const viewer = dem.createViewer();
    let quiet = 0;
    for ( let frame = 0; frame < 5000 && quiet < 100; ++frame ) {
        // 水面をシーンへ描いたフレームとして進める (on_scene_draw が記録するもの)。見えて
        // いない水域は焼かない。
        vis._scene_drawn_seq = vis._frame_seq;
        vis._updateShoreMaps( viewer );
        // 同期ループなので、フレームの終わり (マイクロタスク) で締め切りが置き直されない。
        WaterPolygonEntityVisualizer._shore_budget.delete( viewer );
        dem.tick();
        quiet = ( dem.num_requested > 0 || vis.getPendingBakes() > 0 ) ? 0 : quiet + 1;
    }
    expect( quiet ).toBe( 100 );
    return { hash: hashMap( vis._shore_maps.get( water ) ), bakes: start.mock.calls.length };
}


describe( "WaterPolygonEntityVisualizer: shore map vs. DEM arrival order", () => {

    const island_tile = ( lon, lat ) => (
        lon > ISLAND.lon0 - TILE_DEG && lon < ISLAND.lon1 + TILE_DEG &&
        lat > ISLAND.lat0 - TILE_DEG && lat < ISLAND.lat1 + TILE_DEG );


    test( "the settled shore map does not depend on the order the DEM tiles arrive in", () => {
        const all_there = bakeUntilIdle( new FakeDem( { preload: true } ) );
        const island_late = bakeUntilIdle( new FakeDem( { slow: island_tile } ) );
        // 前提: 島が汀線マップに写ること (写らなければ届く順を変えても差が出ない)。
        const no_island = bakeUntilIdle( new FakeDem( { preload: true, island: false } ) );
        expect( all_there.hash ).not.toBe( no_island.hash );

        expect( island_late.hash ).toBe( all_there.hash );
    } );


    test( "bakes a bounded number of times while the DEM arrives", () => {
        const dem = new FakeDem( { slow: island_tile } );
        const r = bakeUntilIdle( dem );
        // 最初の 1 回 (届いた分で焼く) と、揃ってからの 1 回。
        expect( r.bakes ).toBe( 2 );
    } );

} );


/**
 * 本物の Globe.FixedDemReader が読める、DEM タイルを 1 枚だけ持つ Globe。
 *
 * ルートの Flake が全域の DEM を最も細かいレベルで持つので、DEM リーダーは追加の要求をせず、
 * 読んだルートの Flake を保持する。
 */
function createOneTileGlobe()
{
    const dem = { z: Globe.FixedDemReader.MAX_LEVEL, newLinearSampler: () => ( { sample: () => -5 } ) };
    const root_flake = {
        z: 0,
        parent: null,
        belt: { rho: 8 },
        children: [ null, null, null, null ],
        binary_manager: {
            getVisibleLayerIds: () => [ 0 ],
            newBinaryLayer: () => ( { isLoaded: () => true, data: dem } ),
        },
        touchUpward: () => {},
    };
    const globe = {
        status: Globe.Status.READY,
        root_flake,
        getTilePos: ( point, dst ) => Globe.prototype.getTilePos.call( globe, point, dst ),
    };
    globe.createFixedDemReader = () => new Globe.FixedDemReader( globe );
    return globe;
}


describe( "WaterPolygonEntityVisualizer: releasing the held DEM tiles", () => {

    // 保持したタイルは Globe のキャッシュから追い出された後も参照が残り、破棄した Visualizer 経由でメモリに残り続ける。
    test( "destroy while a shore map is being built releases the DEM tiles the reader holds", () => {
        const vis = new WaterPolygonEntityVisualizer();
        vis._water_polygon_centers.set( createWater(), {} );
        vis._shore_maps_dirty = true;
        const viewer = { globe: createOneTileGlobe() };

        vis._scene_drawn_seq = vis._frame_seq;
        vis._updateShoreMaps( viewer );
        WaterPolygonEntityVisualizer._shore_budget.delete( viewer );

        // 作り終えたときにも DEM リーダーは手放すので、作っている途中で破棄する。
        const reader = vis._shore_dem;
        expect( vis._shore_job ).not.toBeNull();
        expect( reader._held.size ).toBeGreaterThan( 0 );

        vis.destroy();
        expect( reader._held.size ).toBe( 0 );
    } );

} );
