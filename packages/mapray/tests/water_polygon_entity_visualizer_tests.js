import WaterPolygonEntityVisualizer from "../dist/es/WaterPolygonEntityVisualizer";
import * as WaterFeatures from "../dist/es/WaterFeatures";
import { nextWaterQualityStamp } from "../dist/es/WaterQualityDefault";
import WaterPolygonEntity from "../dist/es/WaterPolygonEntity";
import AbstractPolygonEntity from "../dist/es/AbstractPolygonEntity";
import Viewer from "../dist/es/Viewer";


// setter と getter の対。値は既定と異なる 2 つを選ぶ (既定のまま通るのを防ぐ)。
const PAIRS = [
    [ "setWindSpeed",                 "wind_speed",                  4.0,  22.0 ],
    [ "setWindAngleDegree",           "wind_angle_degree",           30,   210  ],
    [ "setWindFetch",                 "wind_fetch",                  500,  50000 ],
    [ "setCurrentSpeed",              "current_speed",               0.5,  3.0  ],
    [ "setCurrentAngleDegree",        "current_angle_degree",        -90,  135  ],
    [ "setWaveSteepness",             "wave_steepness",              0.1,  0.6  ],
    [ "setWaterTurbidity",            "water_turbidity",             0.2,  0.7  ],
    [ "setSeabedSlope",               "seabed_slope",                0.01, 0.05 ],
    [ "setWaveHeightScale",           "wave_height_scale",           0.5,  2.5  ],
    [ "setWhitecapScale",                 "whitecap_scale",                  0.2,  4.0  ],
    [ "setShoreBreakScale",           "shore_break_scale",           0.15, 0.85 ],
    [ "setRefractionScale",           "refraction_scale",            0.25, 0.9  ],
    [ "setCausticsScale",             "caustics_scale",              0.5,  1.5  ],
    [ "setReflectionScale",           "reflection_scale",            0.5,  2.0  ],
    [ "setSpecularScale",             "specular_scale",              0.3,  1.5  ],
    [ "setFoamLifeScale",             "foam_life_scale",             0.5,  4.0  ],
];

const G = 9.81;


/**
 * 水面を attach できる最小の scene と、その viewer。
 *
 * 追加レンダラーの登録・解除は本物の Viewer の処理に流す。同じレンダラーの 2 回目の
 * 登録を弾くのは Viewer なので、フェイクで数え直すと Visualizer 側の振る舞いと混ざる。
 */
function createFakeScene()
{
    const viewer = { __water_quality: undefined };
    viewer.addExtraRenderer    = r => Viewer.prototype.addExtraRenderer.call( viewer, r );
    viewer.removeExtraRenderer = r => Viewer.prototype.removeExtraRenderer.call( viewer, r );
    viewer.material_cache = { polygon_pick_material: {} };
    return { glenv: {}, viewer,
             addExtraRenderer:    r => viewer.addExtraRenderer( r ),
             removeExtraRenderer: r => viewer.removeExtraRenderer( r ) };
}


function createWater( scene )
{
    const entity = new WaterPolygonEntity( scene );
    entity.addOuterBoundary( [ 139.7, 35.6, 1,  139.8, 35.6, 1,  139.8, 35.7, 1 ] );
    return entity;
}


function attachWater( scene, vis )
{
    const entity = createWater( scene );
    entity.setVisualizer( vis );
    entity.onAttach();
    return entity;
}


function registeredRenderers( viewer )
{
    return viewer._extra_renderers ?? [];
}


describe( "WaterPolygonEntityVisualizer: setter/getter round trip", () => {

    for ( const [ setter, getter, a, b ] of PAIRS ) {
        test( `${getter} returns the value set by ${setter}`, () => {
            const vis = new WaterPolygonEntityVisualizer();
            vis[setter]( a );
            expect( vis[getter] ).toBeCloseTo( a, 5 );
            vis[setter]( b );
            expect( vis[getter] ).toBeCloseTo( b, 5 );
        } );
    }


    test( "seabed returns the value set by setSeabed", () => {
        const vis = new WaterPolygonEntityVisualizer();
        vis.setSeabed( WaterPolygonEntityVisualizer.Seabed.REAL );
        expect( vis.seabed ).toBe( WaterPolygonEntityVisualizer.Seabed.REAL );
        vis.setSeabed( WaterPolygonEntityVisualizer.Seabed.MIXED );
        expect( vis.seabed ).toBe( WaterPolygonEntityVisualizer.Seabed.MIXED );
    } );

} );


describe( "WaterPolygonEntityVisualizer: physically derived values cannot be set", () => {

    // 波長・白波の量などを手で置く口があると、風から導いた値と、設定の順で勝ち負けが変わる。
    test.each( [
        "setWaveLength", "setFoamStrength", "setShoreFoam", "setWaterRefraction", "setWaterCaustics",
        "setFoamLife", "setWaterBody", "setWaterClarity", "setFoamScale",
    ] )( "%s does not exist", name => {
        expect( new WaterPolygonEntityVisualizer()[name] ).toBeUndefined();
    } );

    test( "the water body shortcut tables and enums do not exist", () => {
        expect( WaterPolygonEntityVisualizer.WaterBody ).toBeUndefined();
        expect( WaterPolygonEntityVisualizer.WATER_BODY_FETCH ).toBeUndefined();
        expect( WaterPolygonEntityVisualizer.WaterClarity ).toBeUndefined();
    } );

    test( "getters of derived values are read-only", () => {
        const vis = new WaterPolygonEntityVisualizer();
        for ( const name of [ "wave_length", "wave_height", "whitecap_strength", "foam_life", "wave_direction_angle_degree" ] ) {
            const d = Object.getOwnPropertyDescriptor( Object.getPrototypeOf( vis ), name );
            expect( [ name, typeof d?.get, d?.set ] ).toEqual( [ name, "function", undefined ] );
        }
    } );

} );


describe( "WaterPolygonEntityVisualizer: waves derived from wind and fetch", () => {

    // 吹送距離で決まる波のピーク (JONSWAP、Hasselmann 1973): f_p = 3.5 (g/U) (gF/U^2)^-0.33、
    // 深水波の波長 λ = g / (2π f_p^2)。完全発達 (f_p U/g = 0.123、Alves 2003) で頭打ち。
    const jonswapWavelength = ( U, F ) => {
        const f_p = Math.max( 3.5 * ( G / U ) * Math.pow( G * F / ( U * U ), -0.33 ), 0.123 * G / U );
        return G / ( 2.0 * Math.PI * f_p * f_p );
    };

    test( "wave_length follows JONSWAP from wind speed and fetch", () => {
        const vis = new WaterPolygonEntityVisualizer();
        for ( const [ U, F ] of [ [ 12, 2000 ], [ 12, 200000 ], [ 5, 500 ], [ 20, 1e7 ] ] ) {
            vis.setWindSpeed( U );
            vis.setWindFetch( F );
            expect( [ U, F, vis.wave_length ] ).toEqual( [ U, F, expect.closeTo( jonswapWavelength( U, F ), 6 ) ] );
        }
    } );

    test( "the phase speed follows the deep-water dispersion relation c = sqrt(g λ / 2π)", () => {
        const vis = new WaterPolygonEntityVisualizer();
        for ( const U of [ 3, 8, 15 ] ) {
            vis.setWindSpeed( U );
            const c = vis.parameters.wave_parameter.wave_speed;
            expect( c ).toBeCloseTo( Math.sqrt( G * vis.wave_length / ( 2.0 * Math.PI ) ), 6 );
        }
    } );

    test( "the default water has a wind speed of 16.9 m/s and a fetch of 2000 m", () => {
        const vis = new WaterPolygonEntityVisualizer();
        expect( vis.wind_speed ).toBe( 16.9 );
        expect( vis.wind_fetch ).toBe( 2000 );
        expect( vis.wave_length ).toBeCloseTo( jonswapWavelength( 16.9, 2000 ), 6 );
        expect( vis.whitecap_strength ).toBeCloseTo( 0.51, 2 );
    } );

    test( "wind speed 0 gives zero wave height and whitecaps, with wave_length clamped to its 0.5 m/s value", () => {
        // 波長は風速の二乗に比例するので、0 に近づけると mm 級になって画素より細かくなりちらつく。
        const vis = new WaterPolygonEntityVisualizer();
        vis.setWindSpeed( 0.0 );
        expect( vis.wave_height ).toBe( 0.0 );
        expect( vis.whitecap_strength ).toBe( 0.0 );
        expect( vis.wave_length ).toBeCloseTo( jonswapWavelength( 0.5, vis.wind_fetch ), 9 );
    } );

    test( "whitecap_strength is the Monahan coverage times 8.64 times whitecap_scale", () => {
        const vis = new WaterPolygonEntityVisualizer();
        vis.setWindSpeed( 9.0 );
        const W = 3.84e-6 * Math.pow( 9.0, 3.41 );
        expect( vis.whitecap_strength ).toBeCloseTo( 8.64 * W, 9 );
        vis.setWhitecapScale( 2.5 );
        expect( vis.whitecap_strength ).toBeCloseTo( 2.5 * 8.64 * W, 9 );
    } );

    test( "wave_height_scale scales only the wave height, not wave length, phase speed or whitecaps", () => {
        const a = new WaterPolygonEntityVisualizer();
        const b = new WaterPolygonEntityVisualizer();
        b.setWaveHeightScale( 2.0 );
        expect( b.wave_height ).toBeCloseTo( 2.0 * a.wave_height, 9 );
        expect( b.wave_length ).toBe( a.wave_length );
        expect( b.parameters.wave_parameter.wave_speed ).toBe( a.parameters.wave_parameter.wave_speed );
        expect( b.whitecap_strength ).toBe( a.whitecap_strength );
    } );

    test( "foam_life defaults to 6.0 s and becomes 6.2 s with foam_life_scale 2.0", () => {
        const vis = new WaterPolygonEntityVisualizer();
        expect( vis.foam_life ).toBeCloseTo( 6.0, 9 );
        vis.setFoamLifeScale( 2.0 );
        expect( vis.foam_life ).toBeCloseTo( 6.2, 9 );
    } );

} );


describe( "WaterPolygonEntityVisualizer: current and wind relative to the water", () => {

    // 水と一緒に動く座標では一様な流れが消え、波を育てるのは水に対する風 (風 − 流れ) だけ。
    const relative = ( U, aw, C, ac ) => {
        const r = d => d * Math.PI / 180;
        const x = U * Math.cos( r( aw ) ) - C * Math.cos( r( ac ) );
        const y = U * Math.sin( r( aw ) ) - C * Math.sin( r( ac ) );
        return { speed: Math.hypot( x, y ), angle: ( Math.atan2( y, x ) * 180 / Math.PI + 360 ) % 360 };
    };
    const windOnly = U => {
        const v = new WaterPolygonEntityVisualizer();
        v.setWindSpeed( U );
        return v;
    };

    test.each( [
        [ "an opposing current", 180 ],
        [ "a following current", 0 ],
        [ "a crossing current", 90 ],
    ] )( "with %s, the waves depend only on the wind relative to the water", ( _label, current_angle ) => {
        const vis = new WaterPolygonEntityVisualizer();
        vis.setWindSpeed( 10 );
        vis.setWindAngleDegree( 0 );
        vis.setCurrentSpeed( 2 );
        vis.setCurrentAngleDegree( current_angle );
        const rel = relative( 10, 0, 2, current_angle );
        const ref = windOnly( rel.speed );
        expect( vis.wave_length ).toBeCloseTo( ref.wave_length, 9 );
        expect( vis.wave_height ).toBeCloseTo( ref.wave_height, 9 );
        expect( vis.whitecap_strength ).toBeCloseTo( ref.whitecap_strength, 9 );
        expect( vis.wave_direction_angle_degree ).toBeCloseTo( rel.angle, 9 );
    } );

    test( "an opposing current raises waves and whitecaps, and a following current lowers waves", () => {
        const make = angle => {
            const v = new WaterPolygonEntityVisualizer();
            v.setWindSpeed( 10 );
            v.setWindAngleDegree( 0 );
            v.setCurrentSpeed( 2 );
            v.setCurrentAngleDegree( angle );
            return v;
        };
        const against = make( 180 ), along = make( 0 ), still = windOnly( 10 );
        expect( against.wave_height ).toBeGreaterThan( still.wave_height );
        expect( along.wave_height ).toBeLessThan( still.wave_height );
        expect( against.whitecap_strength ).toBeGreaterThan( still.whitecap_strength );
    } );

    test( "a current alone raises waves through the wind relative to the water", () => {
        const vis = new WaterPolygonEntityVisualizer();
        vis.setWindSpeed( 0 );
        vis.setCurrentSpeed( 3 );
        vis.setCurrentAngleDegree( 90 );
        expect( vis.wave_height ).toBeGreaterThan( 0 );
        expect( vis.wave_direction_angle_degree ).toBeCloseTo( 270, 9 );
    } );

    test( "the current is passed to the shader in wave coordinates (x along the wave direction, y to its left)", () => {
        const vis = new WaterPolygonEntityVisualizer();
        vis.setWindSpeed( 10 );
        vis.setWindAngleDegree( 30 );
        vis.setCurrentSpeed( 1 );
        vis.setCurrentAngleDegree( 120 );
        const wave = vis.wave_direction_angle_degree * Math.PI / 180;
        const cur  = 120 * Math.PI / 180;
        const v = vis.getWaterPainter().getCurrentVector( [ 0, 0 ] );
        expect( v[0] ).toBeCloseTo( Math.cos( cur - wave ), 9 );
        expect( v[1] ).toBeCloseTo( Math.sin( cur - wave ), 9 );
    } );

} );


describe( "WaterPolygonEntityVisualizer: independence from setting order", () => {

    // 入力はどれもほかの入力を書き換えないので、同じ値の組ならどの順に置いても導出値は同じ。
    const INPUTS = [
        [ "setWindSpeed", 7.5 ], [ "setWindAngleDegree", 40 ], [ "setWindFetch", 3500 ],
        [ "setCurrentSpeed", 1.2 ], [ "setCurrentAngleDegree", 200 ], [ "setWaveSteepness", 0.3 ],
        [ "setWaterTurbidity", 0.4 ], [ "setWaveHeightScale", 1.7 ], [ "setWhitecapScale", 2.2 ],
        [ "setShoreBreakScale", 0.6 ], [ "setRefractionScale", 0.5 ], [ "setCausticsScale", 1.3 ],
        [ "setReflectionScale", 1.4 ], [ "setSpecularScale", 0.7 ], [ "setFoamLifeScale", 1.5 ],
    ];

    /** シェーダーへ渡る値すべて。 */
    const snapshot = vis => JSON.parse( JSON.stringify( {
        p: vis.parameters, current: Array.from( vis.getWaterPainter().getCurrentVector( [ 0, 0 ] ) ),
        resolved: vis.getResolvedFeatures(),
    } ) );

    /** 種から決まる並べ替え (Fisher-Yates、mulberry32)。 */
    const shuffled = ( items, seed ) => {
        const a = [ ...items ];
        let s = seed;
        const rnd = () => {
            s = ( s + 0x6D2B79F5 ) | 0;
            let r = Math.imul( s ^ ( s >>> 15 ), 1 | s );
            r = ( r + Math.imul( r ^ ( r >>> 7 ), 61 | r ) ) ^ r;
            return ( ( r ^ ( r >>> 14 ) ) >>> 0 ) / 4294967296;
        };
        for ( let i = a.length - 1; i > 0; --i ) {
            const j = Math.floor( rnd() * ( i + 1 ) );
            [ a[i], a[j] ] = [ a[j], a[i] ];
        }
        return a;
    };

    test( "200 setting orders and a single applyPreset all give the same values", () => {
        const ref = new WaterPolygonEntityVisualizer();
        for ( const [ s, v ] of INPUTS ) ref[s]( v );
        const expected = snapshot( ref );

        for ( let seed = 1; seed <= 200; ++seed ) {
            const vis = new WaterPolygonEntityVisualizer();
            for ( const [ s, v ] of shuffled( INPUTS, seed ) ) vis[s]( v );
            expect( [ seed, snapshot( vis ) ] ).toEqual( [ seed, expected ] );
        }

        const bundle = new WaterPolygonEntityVisualizer();
        bundle.applyPreset( {
            wind_speed: 7.5, wind_angle_degree: 40, wind_fetch: 3500, current_speed: 1.2, current_angle_degree: 200,
            wave_steepness: 0.3, water_turbidity: 0.4, wave_height_scale: 1.7, whitecap_scale: 2.2, shore_break_scale: 0.6,
            refraction_scale: 0.5, caustics_scale: 1.3, reflection_scale: 1.4, specular_scale: 0.7, foam_life_scale: 1.5,
        } );
        expect( snapshot( bundle ) ).toEqual( expected );
    } );

    test( "setting the same values again changes nothing", () => {
        const vis = new WaterPolygonEntityVisualizer();
        vis.applyPreset( WaterPolygonEntityVisualizer.Preset.OPEN_SEA );
        const before = snapshot( vis );
        vis.setWindSpeed( vis.wind_speed );
        vis.setWindFetch( vis.wind_fetch );
        vis.setWhitecapScale( vis.whitecap_scale );
        expect( snapshot( vis ) ).toEqual( before );
    } );

} );


describe( "WaterPolygonEntityVisualizer: pending bake reporting", () => {

    test( "a new visualizer reports no pending bakes", () => {
        const vis = new WaterPolygonEntityVisualizer();
        expect( vis.getPendingBakes() ).toBe( 0 );
    } );


    test( "a scheduled rebake is not reported as pending when there is no water to bake", () => {
        // 焼き直しは描画中にしか進まないので、描く水面が無ければ待ちに数えない。
        const vis = new WaterPolygonEntityVisualizer();
        vis.setSeabed( WaterPolygonEntityVisualizer.Seabed.REAL );   // 焼き直しの予定が立つ
        expect( vis.getPendingBakes() ).toBe( 0 );
    } );


    // 汀線マップは描いている水域から焼く。見えていない水域の待ちを報告すると、
    // Viewer.waitForIdle が見ていない水域を待ち続ける。
    test( "a water area not drawn in the scene neither bakes nor reports a pending bake", () => {
        const vis = new WaterPolygonEntityVisualizer();
        const water = { boundaries: [ { points: [ 0, 0, 0, 1, 0, 0, 1, 1, 0 ] } ], visibility: true };
        vis._water_polygon_centers.set( water, {} );
        vis._shore_maps_dirty = true;
        const start = jest.spyOn( vis, "_startShoreJob" ).mockImplementation( () => {} );

        vis._updateShoreMaps( {} );
        expect( start ).not.toHaveBeenCalled();
        expect( vis.getPendingBakes() ).toBe( 0 );

        vis._scene_drawn_seq = vis._frame_seq;
        expect( vis.getPendingBakes() ).toBe( 1 );
        vis._updateShoreMaps( {} );
        expect( start ).toHaveBeenCalledTimes( 1 );
    } );


    // 締め切りを水域ごとに持つと、焼いている水域の数だけ 1 フレームが延びる。
    test( "every water area shares one bake deadline per frame", async () => {
        const viewer = {};
        const a = WaterPolygonEntityVisualizer._shoreDeadline( viewer );
        const b = WaterPolygonEntityVisualizer._shoreDeadline( viewer );
        expect( b ).toBe( a );
        expect( WaterPolygonEntityVisualizer._shoreDeadline( {} ) ).not.toBeUndefined();

        await Promise.resolve();            // フレームの終わり (マイクロタスク)
        await new Promise( r => setTimeout( r, 2 ) );
        expect( WaterPolygonEntityVisualizer._shoreDeadline( viewer ) ).toBeGreaterThan( a );
    } );


    test( "offshore usage reports no pending bakes even with bakeable water", () => {
        const pending = usage => {
            const vis = new WaterPolygonEntityVisualizer( { usage } );
            // 描画の経路 (GL) を通さずに焼ける水面を 1 枚持たせ、焼き直しを立てる。
            const water = { boundaries: [ { points: [ 0, 0, 0, 1, 0, 0, 1, 1, 0 ] } ], visibility: true };
            vis._water_polygon_centers.set( water, {} );
            vis._shore_maps_dirty = true;
            vis._scene_drawn_seq = vis._frame_seq;     // 水面をシーンへ描いたフレーム
            return vis.getPendingBakes();
        };
        // 同じ状態で岸なら待つので、外洋の 0 は水面が無いせいではない。
        expect( pending( WaterPolygonEntityVisualizer.Usage.SHORE ) ).toBe( 1 );
        expect( pending( WaterPolygonEntityVisualizer.Usage.OFFSHORE ) ).toBe( 0 );
    } );


    test( "offshore water does not start building a shore map when it is drawn", () => {
        // メッシュの作成は GL に触る。公開 API からは避けられないので、ここだけ差し替える
        jest.spyOn( AbstractPolygonEntity.PrimitiveProducer.prototype, "_updatePrimitiveMesh" ).mockImplementation( () => {} );
        try {
            const starts = usage => {
                const scene = createFakeScene();
                const vis = new WaterPolygonEntityVisualizer( { usage } );
                const entity = attachWater( scene, vis );
                // 汀線マップの作成は DEM と GL テクスチャが要るので、始まったことだけを数える。
                const start = jest.spyOn( vis, "_startShoreJob" ).mockImplementation( () => {} );
                // 描いたことを立てる公開の口 (props.on_scene_draw) はカメラが要るので、
                // 前のフレームで水面を描いたことを直接立てる。描いていない水域は作らない。
                vis._scene_drawn_seq = vis._frame_seq;
                vis.setPrimitiveProperties( scene.viewer, {}, entity );
                return start.mock.calls.length;
            };
            // 同じ状態で岸なら始めるので、外洋の 0 は描いていないせいではない。
            expect( starts( WaterPolygonEntityVisualizer.Usage.SHORE ) ).toBe( 1 );
            expect( starts( WaterPolygonEntityVisualizer.Usage.OFFSHORE ) ).toBe( 0 );
        }
        finally {
            jest.restoreAllMocks();
        }
    } );

} );


describe( "WaterPolygonEntityVisualizer: releasing render resources", () => {

    // メッシュの作成は GL に触る。公開 API からは避けられないので、ここだけ差し替える
    beforeEach( () => {
        jest.spyOn( AbstractPolygonEntity.PrimitiveProducer.prototype, "_updatePrimitiveMesh" ).mockImplementation( () => {} );
    } );

    afterEach( () => {
        jest.restoreAllMocks();
    } );


    /** 同じ scene に、エンティティを 2 つずつ持つ Visualizer を n 個並べる。 */
    const setupVisualizers = n => {
        const scene = createFakeScene();
        const visualizers = [];
        for ( let i = 0; i < n; ++i ) {
            const vis = new WaterPolygonEntityVisualizer();
            attachWater( scene, vis );
            attachWater( scene, vis );
            visualizers.push( vis );
        }
        return { scene, visualizers, foams: visualizers.map( v => v.getWaterPainter().getFoamRenderer() ) };
    };


    test( "each visualizer registers its foam renderer with the viewer", () => {
        const { scene, foams } = setupVisualizers( 3 );
        expect( registeredRenderers( scene.viewer ).length ).toBe( 3 );
        expect( registeredRenderers( scene.viewer ) ).toEqual( expect.arrayContaining( foams ) );
    } );


    test( "destroy unregisters only that visualizer's foam renderer", () => {
        const { scene, visualizers, foams } = setupVisualizers( 3 );
        visualizers[0].destroy();
        const left = registeredRenderers( scene.viewer );
        expect( left ).toHaveLength( 2 );
        expect( left ).not.toContain( foams[0] );
        expect( left ).toEqual( expect.arrayContaining( [ foams[1], foams[2] ] ) );
    } );


    test( "destroying every visualizer leaves no foam renderer registered", () => {
        const { scene, visualizers } = setupVisualizers( 3 );
        for ( const vis of visualizers ) vis.destroy();
        expect( registeredRenderers( scene.viewer ).length ).toBe( 0 );
    } );


    // destroy 後もエンティティの Visualizer は差し替わらないので、作り直したメッシュはここへ届き続ける。
    test( "a mesh rebuilt after destroy does not reach the polygon centers", () => {
        const { visualizers: [ vis ] } = setupVisualizers( 1 );
        const entity = vis._entities[0];
        vis.destroy();
        vis._center_dirty = false;

        const stride   = 8;
        const vertices = new Float32Array( 3 * stride );
        vertices.set( [ 3, 0, 0 ], stride );
        vertices.set( [ 0, 3, 0 ], 2 * stride );
        entity.getPrimitiveProducer().onUpdatePrimitiveMesh( vertices, new Uint32Array( [ 0, 1, 2 ] ), stride, [ 100, 200, 300 ] );

        expect( vis._water_polygon_centers.size ).toBe( 0 );
        expect( vis._center_dirty ).toBe( false );
    } );


    test( "destroy disposes the water painter once and drops every entity", () => {
        const { visualizers: [ vis ] } = setupVisualizers( 1 );
        const painter_dispose = jest.spyOn( vis.getWaterPainter(), "dispose" );
        vis.destroy();
        expect( painter_dispose ).toHaveBeenCalledTimes( 1 );
        expect( vis._entities ).toEqual( [] );
    } );


    // 泡レンダラーは scene ごとにまとめて登録しているので、同じ scene の水面が残るうちは外さない。
    test( "detaching an entity keeps the foam renderer until the last entity in the scene is detached", () => {
        const scene = createFakeScene();
        const vis = new WaterPolygonEntityVisualizer();
        const a = attachWater( scene, vis );
        const b = attachWater( scene, vis );
        expect( registeredRenderers( scene.viewer ).length ).toBe( 1 );
        a.onDetach();
        expect( registeredRenderers( scene.viewer ).length ).toBe( 1 );
        b.onDetach();
        expect( registeredRenderers( scene.viewer ).length ).toBe( 0 );
    } );


    test( "detaching the last entity in a scene unregisters the foam renderer there even while another scene has one", () => {
        const scene_a = createFakeScene();
        const scene_b = createFakeScene();
        const vis = new WaterPolygonEntityVisualizer();
        const a = attachWater( scene_a, vis );
        attachWater( scene_b, vis );
        expect( registeredRenderers( scene_a.viewer ).length ).toBe( 1 );
        expect( registeredRenderers( scene_b.viewer ).length ).toBe( 1 );
        a.onDetach();
        expect( registeredRenderers( scene_a.viewer ).length ).toBe( 0 );
        expect( registeredRenderers( scene_b.viewer ).length ).toBe( 1 );
    } );

} );


// --- 見た目プリセット (applyPreset) ---------------------------------------
//
// PRESETS を唯一の真として「表の全プリセット × 全フィールド」を機械的に照合する。
// プリセットごとに値を手書きすると、表だけ直してテストを直し忘れても気付けない。

// PresetValues のフィールドは setter/property と同じ語彙なので、同名の getter で読める。
// プリセットが置ける項目は、当てる側の表から取る。手で並べると、PresetValues から
// 消した項目がこちらに残っても無言で通り、一覧が実在しない名前を許すようになる。
// 当てる表は TS の写像型で PresetValues 全項目の網羅を強制されている。
const PRESET_VALUE_FIELDS = new Set(
    Object.keys( WaterPolygonEntityVisualizer.PRESET_VALUE_APPLIERS ) );


describe( "WaterPolygonEntityVisualizer: look presets", () => {

    test( "PRESETS has an entry for every Preset member", () => {
        const names = Object.values( WaterPolygonEntityVisualizer.Preset );
        expect( names.length ).toBeGreaterThan( 0 );
        for ( const name of names ) {
            expect( WaterPolygonEntityVisualizer.PRESETS[name] ).toBeDefined();
        }
    } );


    test( "every PRESETS field is a PresetValues field", () => {
        const unknown = [];
        for ( const [ name, values ] of Object.entries( WaterPolygonEntityVisualizer.PRESETS ) ) {
            for ( const field of Object.keys( values ) ) {
                if ( !PRESET_VALUE_FIELDS.has( field ) ) unknown.push( `${name}.${field}` );
            }
        }
        expect( unknown ).toEqual( [] );
    } );


    test( "PRESETS and each of its entries are frozen", () => {
        expect( Object.isFrozen( WaterPolygonEntityVisualizer.PRESETS ) ).toBe( true );
        for ( const values of Object.values( WaterPolygonEntityVisualizer.PRESETS ) ) {
            expect( Object.isFrozen( values ) ).toBe( true );
        }
    } );


    test( "no preset sets the seabed mode", () => {
        // 海か内陸かはアプリが知っているので、プリセットからは決めない (理由は setSeabed の JSDoc)。
        for ( const [ name, values ] of Object.entries( WaterPolygonEntityVisualizer.PRESETS ) ) {
            expect( [ name, "seabed" in values ] ).toEqual( [ name, false ] );
        }
    } );


    test( "no preset sets the wind or current direction", () => {
        // 向きは場所 (海岸線・川筋) が決める。プリセットが書くと利用者の向きを上書きする。
        for ( const [ name, values ] of Object.entries( WaterPolygonEntityVisualizer.PRESETS ) ) {
            expect( [ name, "wind_angle_degree" in values || "current_angle_degree" in values ] ).toEqual( [ name, false ] );
        }
    } );


    // プリセットは物理の入力で表しているので、見た目で決めた波長を JONSWAP で再現しているか見る。
    test.each( [ [ "inner_sea", 6.07 ], [ "lake", 1.2 ], [ "river", 0.6 ], [ "open_sea", 30.0 ] ] )(
        "%s reproduces its target wave length of %p m through the fetch", ( preset, lam ) => {
        const vis = new WaterPolygonEntityVisualizer();
        vis.setWindAngleDegree( 0 );
        vis.setCurrentAngleDegree( 0 );     // 川は流れが波と同じ向き
        vis.applyPreset( preset );
        expect( vis.wave_length ).toBeCloseTo( lam, 2 );
    } );


    test.each( Object.keys( WaterPolygonEntityVisualizer.PRESETS ) )(
        "applyPreset( %s ) applies every field in the table",
        preset => {
            const vis = new WaterPolygonEntityVisualizer();
            vis.applyPreset( preset );

            for ( const [ field, expected ] of Object.entries( WaterPolygonEntityVisualizer.PRESETS[preset] ) ) {
                if ( typeof expected === "number" ) {
                    expect( vis[field] ).toBeCloseTo( expected, 5 );
                }
                else if ( Array.isArray( expected ) ) {
                    // 色は複合値なので dst を取る getter で読む (seabed_sand_color -> getSeabedSandColor)。
                    const getter = "get" + field.replace( /(^|_)([a-z])/g, ( _m, _p, c ) => c.toUpperCase() );
                    const got = Array.from( vis[getter]( [ 0, 0, 0 ] ) );
                    expect( got.length ).toBe( expected.length );
                    got.forEach( ( v, i ) => expect( v ).toBeCloseTo( expected[i], 6 ) );
                }
                else {
                    expect( vis[field] ).toBe( expected );
                }
            }
        }
    );


    test( "applyPreset throws on an unknown preset", () => {
        const vis = new WaterPolygonEntityVisualizer();
        expect( () => vis.applyPreset( "not-a-preset" ) ).toThrow();
    } );


    test( "applyPreset( values ) applies only the given fields", () => {
        const vis = new WaterPolygonEntityVisualizer();
        const kept = vis.caustics_scale;

        vis.applyPreset( { water_turbidity: 0.25, foam_life_scale: 3.5 } );

        expect( vis.water_turbidity ).toBeCloseTo( 0.25, 5 );
        expect( vis.foam_life_scale ).toBeCloseTo( 3.5, 5 );
        expect( vis.caustics_scale ).toBeCloseTo( kept, 5 );
    } );


    test( "applyPreset( values ) validates values like the individual setters", () => {
        const vis = new WaterPolygonEntityVisualizer();
        const slope = vis.seabed_slope;

        // setSeabedSlope は 0 以下と非有限値を無視する。
        vis.applyPreset( { seabed_slope: 0.0 } );
        expect( vis.seabed_slope ).toBeCloseTo( slope, 5 );

        vis.applyPreset( { seabed_slope: NaN } );
        expect( vis.seabed_slope ).toBeCloseTo( slope, 5 );
    } );


    test( "a preset's whitecap_strength is derived from its wind speed times its whitecap_scale", () => {
        // 白波の被覆率 W = 3.84e-6 U^3.41 (Monahan & O'Muircheartaigh 1980) に、既定の水面
        // (16.9m/s で whitecap_strength 0.51) で合わせた 8.64 を掛けたもの。
        const vis = new WaterPolygonEntityVisualizer();
        vis.applyPreset( WaterPolygonEntityVisualizer.Preset.INNER_SEA );
        const { wind_speed: U, whitecap_scale: s } = WaterPolygonEntityVisualizer.PRESETS.inner_sea;
        expect( vis.whitecap_strength ).toBeCloseTo( s * 8.64 * 3.84e-6 * Math.pow( U, 3.41 ), 9 );
    } );

} );


describe( "WaterPolygonEntityVisualizer: rendering quality", () => {

    const { Quality, Usage, Preset } = WaterPolygonEntityVisualizer;

    // 品質ごとの門。実装の表から読むと、表が間違っていても期待値が一緒に動いて通る。
    const GATES = {
        minimal: { steps: 0,  refraction: false, caustics: false, whitecaps: false, history: false, shore: false,
                   foam_size: 256, wave_count: 6,  self_disp: false },
        low:     { steps: 20, refraction: false, caustics: false, whitecaps: true,  history: false, shore: false,
                   foam_size: 256, wave_count: 8,  self_disp: false },
        medium:  { steps: 20, refraction: true,  caustics: false, whitecaps: true,  history: true,  shore: true,
                   foam_size: 256, wave_count: 12, self_disp: false },
        high:    { steps: 64, refraction: true,  caustics: true,  whitecaps: true,  history: true,  shore: true,
                   foam_size: 512, wave_count: 16, self_disp: true },
    };

    /** 実効値の写し。getResolvedFeatures は内部の器を返すので、状態を変える前に取る。 */
    const resolved = vis => {
        const f = vis.getResolvedFeatures();
        return {
            reflection_steps: f.reflection_steps,
            water_refraction: f.water_refraction,
            water_caustics:   f.water_caustics,
            foam_strength:    f.foam_strength,
            foam_life:        f.foam_life,
            shore_waves:      f.shore_waves,
            foam_shore:       f.foam_shore,
            foam_size:        f.foam_size,
            wave_count:       f.wave_count,
            wave_self_disp:   f.wave_self_disp,
            shore_map:        f.shore_map,
            foam_pass:        f.foam_pass,
        };
    };

    /** 置かれた値 (getter) に門を掛けた期待値。 */
    const expected = ( vis, quality, usage ) => {
        const g   = GATES[quality];
        const off = usage === Usage.OFFSHORE;
        const refraction = g.refraction ? vis.refraction_scale : 0;
        const caustics   = ( !off && g.caustics && refraction > 0 ) ? vis.caustics_scale : 0;
        const foam       = g.whitecaps ? vis.whitecap_strength : 0;
        const life       = g.history ? vis.foam_life : 0;
        const shore      = ( !off && g.shore ) ? vis.shore_break_scale : 0;
        return {
            reflection_steps: off ? 0 : Math.min( vis.reflection_steps, g.steps ),
            water_refraction: refraction,
            water_caustics:   caustics,
            foam_strength:    foam,
            foam_life:        life,
            shore_waves:      shore,
            foam_shore:       shore,
            foam_size:        off ? 256 : g.foam_size,
            wave_count:       g.wave_count,
            wave_self_disp:   g.self_disp,
            shore_map:        !off,
            foam_pass:        ( foam > 0 || shore > 0 ) && life > 0,
        };
    };

    const CASES = [];
    for ( const preset of Object.values( Preset ) ) {
        for ( const quality of Object.values( Quality ) ) {
            for ( const usage of Object.values( Usage ) ) {
                CASES.push( [ preset, quality, usage ] );
            }
        }
    }

    test.each( CASES )( "%s x %s x %s resolves to the set value times the gate in either order",
        ( preset, quality, usage ) => {
        const preset_first = new WaterPolygonEntityVisualizer( { usage } );
        preset_first.applyPreset( preset );
        preset_first.setQuality( quality );

        const quality_first = new WaterPolygonEntityVisualizer( { usage } );
        quality_first.setQuality( quality );
        quality_first.applyPreset( preset );

        const a = resolved( preset_first );
        expect( resolved( quality_first ) ).toEqual( a );
        expect( a ).toEqual( expected( preset_first, quality, usage ) );

        // getter は品質に依らず、プリセットの値を返す。
        for ( const field of [ "refraction_scale", "caustics_scale", "shore_break_scale", "foam_life_scale" ] ) {
            expect( [ field, preset_first[field] ] )
                .toEqual( [ field, expect.closeTo( WaterPolygonEntityVisualizer.PRESETS[preset][field], 9 ) ] );
        }
    } );


    // 組み分けで落とした機能は、置いた値に依らず実効値が 0 でなければならない。
    // 0 でない値が残ると、シェーダーから計算が消えたぶん絵が変わる。
    test.each( CASES )( "%s x %s x %s: the shader variant drops only features that resolve to zero",
        ( preset, quality, usage ) => {
        const vis = new WaterPolygonEntityVisualizer( { usage } );
        vis.applyPreset( preset );
        vis.setQuality( quality );
        // 置ける値のうち、門を通れば必ず 0 でなくなるものを置く。
        vis.setReflectionSteps( 64 );
        vis.setRefractionScale( 1 );
        vis.setCausticsScale( 1 );
        vis.setShoreBreakScale( 1 );
        vis.setWhitecapScale( 4 );
        vis.setFoamLifeScale( 4 );
        vis.setWindSpeed( 20 );

        const on = Object.fromEntries( Object.entries( WaterFeatures.shaderVariant(
                  WaterFeatures.QUALITY_VALUES[quality], WaterFeatures.USAGE_CAPS[usage] ).defines )
                  .map( ( [ name, value ] ) => [ name, Number( value ) ] ) );
        const f = vis.getResolvedFeatures();
        if ( !on.WATER_SSR )          expect( f.reflection_steps ).toBe( 0 );
        if ( !on.WATER_REFRACTION )   expect( f.water_refraction ).toBe( 0 );
        if ( !on.WATER_CAUSTICS )     expect( f.water_caustics ).toBe( 0 );
        if ( !on.WATER_SHORE_WAVES )  expect( f.shore_waves ).toBe( 0 );
        if ( !on.WATER_FOAM )         expect( [ f.foam_strength, f.foam_shore ] ).toEqual( [ 0, 0 ] );
        if ( !on.WATER_FOAM_HISTORY ) expect( f.foam_pass ).toBe( false );
        if ( !on.WATER_SELF_DISP )    expect( f.wave_self_disp ).toBe( false );
        expect( on.WATER_WAVE_LOOP ).toBe( f.wave_count );
    } );


    // 図形はマテリアルを作った時点で握る。品質を変えても取り直さないと、組み分けが効かない。
    test( "changing the shader variant makes every entity fetch its material again", () => {
        const vis = new WaterPolygonEntityVisualizer();
        const producer = { onChangeMaterial: jest.fn() };
        const entity   = { getPrimitiveProducer: () => producer };
        vis._water_polygon_centers.set( entity, {} );

        vis.setQuality( Quality.MINIMAL );
        expect( producer.onChangeMaterial ).toHaveBeenCalledTimes( 1 );

        // 同じ組み分けのままなら取り直さない (三角形化もやり直しになるため)。
        vis.setQuality( Quality.MINIMAL );
        expect( producer.onChangeMaterial ).toHaveBeenCalledTimes( 1 );

        vis.setQuality( Quality.HIGH );
        expect( producer.onChangeMaterial ).toHaveBeenCalledTimes( 2 );
    } );


    // 写しを読むのは画面空間反射と、実 DEM の海底で水の厚みを測るときだけ。
    test( "the scene snapshot is wanted only for screen-space reflection or a real seabed", () => {
        const { Seabed } = WaterPolygonEntityVisualizer;
        const vis = new WaterPolygonEntityVisualizer();
        vis.setQuality( Quality.MINIMAL );
        expect( vis.needsSceneSnapshot() ).toBe( false );
        vis.setSeabed( Seabed.REAL );
        expect( vis.needsSceneSnapshot() ).toBe( true );
        vis.setSeabed( Seabed.MIXED );
        expect( vis.needsSceneSnapshot() ).toBe( false );
        vis.setQuality( Quality.LOW );
        expect( vis.needsSceneSnapshot() ).toBe( true );

        vis.setQuality( Quality.HIGH );
        expect( vis.needsSceneSnapshot() ).toBe( true );
        vis.setReflectionSteps( 0 );
        expect( vis.needsSceneSnapshot() ).toBe( false );

        // 外洋は反射を探さない。
        const off = new WaterPolygonEntityVisualizer( { usage: Usage.OFFSHORE } );
        off.setQuality( Quality.HIGH );
        expect( off.needsSceneSnapshot() ).toBe( false );
    } );


    test( "behaves as medium when no quality has been set", () => {
        const fresh  = new WaterPolygonEntityVisualizer();
        const medium = new WaterPolygonEntityVisualizer();
        medium.setQuality( Quality.MEDIUM );
        expect( fresh.quality ).toBeUndefined();
        expect( resolved( fresh ) ).toEqual( resolved( medium ) );
    } );


    // 品質が値を書き込む方式だと、minimal の後の風速や見た目プリセットで白波と屈折が
    // 立ち上がり、低スペック向けの設定が黙って崩れる。
    test( "minimal stays minimal after a later wind speed or look preset", () => {
        const vis = new WaterPolygonEntityVisualizer();
        vis.setQuality( Quality.MINIMAL );
        vis.applyPreset( Preset.OPEN_SEA );
        vis.setWindSpeed( 20 );
        vis.setWhitecapScale( 5 );
        vis.setRefractionScale( 1 );
        const f = resolved( vis );
        expect( f ).toMatchObject( {
            reflection_steps: 0, water_refraction: 0, water_caustics: 0,
            foam_strength: 0, foam_life: 0, shore_waves: 0,
            foam_pass: false,
        } );
        // 置いた値は残る。
        expect( vis.whitecap_scale ).toBeCloseTo( 5, 9 );
        expect( vis.refraction_scale ).toBeCloseTo( 1, 9 );
    } );


    test( "high -> minimal -> high restores the look preset's values", () => {
        const vis = new WaterPolygonEntityVisualizer();
        vis.applyPreset( Preset.LAKE );
        vis.setQuality( Quality.HIGH );
        const high = resolved( vis );
        // プリセットの値そのもの (品質はライブラリ既定を書き込まない)。
        expect( high.water_caustics ).toBeCloseTo( WaterPolygonEntityVisualizer.PRESETS.lake.caustics_scale, 9 );
        expect( high.foam_strength ).toBeCloseTo( vis.whitecap_strength, 9 );

        vis.setQuality( Quality.MINIMAL );
        vis.setQuality( Quality.HIGH );
        expect( resolved( vis ) ).toEqual( high );
    } );


    // 岸の砕波は水深で決まり、風の白波とは別の現象。白波が 0 でも泡の履歴は要る。
    test( "shore foam keeps its bake when there are no whitecaps", () => {
        const vis = new WaterPolygonEntityVisualizer();
        vis.setQuality( Quality.HIGH );
        vis.setWhitecapScale( 0 );
        vis.setShoreBreakScale( 0.8 );
        expect( resolved( vis ) ).toMatchObject( { foam_strength: 0, foam_shore: 0.8, foam_pass: true } );
        vis.setShoreBreakScale( 0 );
        expect( resolved( vis ).foam_pass ).toBe( false );
    } );


    // 追加パスは描画より前に走るので、次のフレームの同期を待つと 1 回だけ前の設定で焼く。
    test.each( [
        [ "setWindAngleDegree",    v => v.setWindAngleDegree( 180 ) ],
        [ "setCurrentAngleDegree", v => v.setCurrentAngleDegree( 0 ) ],
    ] )( "%s that calms the water relative to the current releases the foam bake at once", ( _name, calm ) => {
        const vis = new WaterPolygonEntityVisualizer();
        vis.setQuality( Quality.HIGH );
        vis.setShoreBreakScale( 0 );
        vis.setWindSpeed( 2 );
        vis.setWindAngleDegree( 0 );
        vis.setCurrentSpeed( 2 );
        vis.setCurrentAngleDegree( 180 );
        expect( resolved( vis ).foam_pass ).toBe( true );
        const fr = vis.getWaterPainter().getFoamRenderer();
        let released = 0;
        fr.releaseTargets = () => { ++released; };
        // 同じ向きの 2 m/s どうしでは水に対する風が無く、白波も立たない。
        calm( vis );
        expect( resolved( vis ).foam_pass ).toBe( false );
        expect( released ).toBeGreaterThan( 0 );
    } );


    // 外洋は汀線マップを持たない。個別の setter で立てても、焼かれていない
    // テクスチャを参照したまま汀線波が有効になったり、集光が描かれてはいけない。
    test( "offshore draws no reflection, caustics or shore foam even when set directly, and uses a 256 foam map", () => {
        const vis = new WaterPolygonEntityVisualizer( { usage: Usage.OFFSHORE } );
        vis.setQuality( Quality.HIGH );
        vis.setCausticsScale( 1.5 );
        vis.setShoreBreakScale( 0.8 );
        vis.setReflectionSteps( 64 );
        expect( resolved( vis ) ).toMatchObject( {
            reflection_steps: 0, water_caustics: 0, shore_waves: 0, foam_size: 256,
            shore_map: false,
        } );
        expect( vis.getResolvedFeatures().foam_shore ).toBe( 0 );
        expect( vis.caustics_scale ).toBeCloseTo( 1.5, 9 );
        expect( vis.getWaterPainter().getFoamRenderer().getExtraTextureWidth() ).toBe( 256 );
    } );


    test( "{ usage: OFFSHORE, preset: lake } at construction applies the look and draws none of the features offshore lacks", () => {
        const vis = new WaterPolygonEntityVisualizer( { usage: Usage.OFFSHORE, preset: Preset.LAKE } );
        vis.setQuality( Quality.HIGH );
        expect( vis.water_turbidity ).toBeCloseTo( 0.11, 9 );
        expect( vis.caustics_scale ).toBeCloseTo( WaterPolygonEntityVisualizer.PRESETS.lake.caustics_scale, 9 );
        expect( resolved( vis ) ).toEqual( expected( vis, Quality.HIGH, Usage.OFFSHORE ) );
        expect( vis.getPendingBakes() ).toBe( 0 );
    } );


    test( "draws no caustics when refraction is 0 (the bottom is not visible)", () => {
        const vis = new WaterPolygonEntityVisualizer();
        vis.setQuality( Quality.HIGH );
        vis.setCausticsScale( 1.0 );
        vis.setRefractionScale( 0 );
        expect( resolved( vis ) ).toMatchObject( { water_caustics: 0 } );
        vis.setRefractionScale( 0.5 );
        expect( resolved( vis ) ).toMatchObject( { water_caustics: 1.0 } );
    } );


    /** 焼き先のレンダラーから解像度を読む。 */
    const bakeSize = vis => vis.getWaterPainter().getFoamRenderer()?.getExtraTextureWidth();


    // 焼き先の解像度を上げ直せないと、品質を戻しても泡だけ粗いままになる。
    test( "lowering the quality lowers the foam bake resolution, and raising it restores it", () => {
        const vis = new WaterPolygonEntityVisualizer();
        expect( bakeSize( vis ) ).toBe( 256 );
        vis.setQuality( Quality.HIGH );
        expect( bakeSize( vis ) ).toBe( 512 );
        vis.setQuality( Quality.LOW );
        expect( bakeSize( vis ) ).toBe( 256 );
        vis.setQuality( Quality.HIGH );
        expect( bakeSize( vis ) ).toBe( 512 );
    } );


    // 止めた次のフレームに前の設定のまま 1 回焼くと、そこで FBO を取り直してしまう。
    test( "a stopped extra pass drops its setup", () => {
        const vis = new WaterPolygonEntityVisualizer();
        const foam = vis.getWaterPainter().getFoamRenderer();
        foam.setup( {} );
        expect( foam.isInvisible() ).toBe( false );

        vis.setFoamLifeScale( 0 );              // 泡の履歴を止める
        expect( foam.isInvisible() ).toBe( true );
    } );


    // 二分探索の回数は歩数と違い品質で振らない。歩幅が粗い品質ほど必要量は増えるので、
    // 品質で下げると要件を満たせなくなる。
    test( "the refine count does not depend on the quality", () => {
        const vis = new WaterPolygonEntityVisualizer();
        vis.setReflectionRefine( 3 );
        for ( const q of Object.values( Quality ) ) {
            vis.setQuality( q );
            expect( vis.reflection_refine ).toBe( 3 );
        }
    } );


    test( "quality caps the set reflection steps", () => {
        const vis = new WaterPolygonEntityVisualizer();
        vis.setReflectionSteps( 30 );
        vis.setQuality( Quality.MEDIUM );
        expect( vis.getResolvedFeatures().reflection_steps ).toBe( 20 );
        vis.setQuality( Quality.HIGH );
        expect( vis.getResolvedFeatures().reflection_steps ).toBe( 30 );
        vis.setReflectionSteps( 10 );
        vis.setQuality( Quality.MEDIUM );
        expect( vis.getResolvedFeatures().reflection_steps ).toBe( 10 );
        expect( vis.reflection_steps ).toBe( 10 );
    } );


    test( "setQuality rejects an unknown quality", () => {
        const vis = new WaterPolygonEntityVisualizer();
        expect( () => vis.setQuality( "ultra" ) ).toThrow();
    } );

} );


describe( "WaterPolygonEntityVisualizer: value range validation", () => {

    // applyPreset は public setter を通す約束なので、検証もそこで掛かる。素通りすると
    // uniform に NaN が入り、水面が丸ごと消える。非有限値は無視して現在値を残す。
    test.each( [
        [ "setShoreBreakScale", "shore_break_scale", 0, 1 ],
        [ "setRefractionScale", "refraction_scale",  0, 1 ],
        [ "setWaterTurbidity",  "water_turbidity",   0, 1 ],
        [ "setCausticsScale",   "caustics_scale",    0, 2 ],
        [ "setWhitecapScale",       "whitecap_scale",        0, 10 ],
        [ "setWaveHeightScale", "wave_height_scale", 0, 4 ],
        [ "setReflectionScale", "reflection_scale",  0, 4 ],
        [ "setSpecularScale",   "specular_scale",    0, 2 ],
        [ "setFoamLifeScale",   "foam_life_scale",   0, 10 ],
        [ "setWaveSteepness",   "wave_steepness",    0, 0.9 ],
    ] )( "%s clamps to the documented range and ignores non-finite values", ( setter, prop, lo, hi ) => {
        const vis = new WaterPolygonEntityVisualizer();
        vis[setter]( hi + 100 );
        expect( vis[prop] ).toBe( hi );
        vis[setter]( lo - 100 );
        expect( vis[prop] ).toBe( lo );
        vis[setter]( ( lo + hi ) / 2 );
        vis[setter]( NaN );
        expect( vis[prop] ).toBeCloseTo( ( lo + hi ) / 2, 9 );
    } );


    test.each( [
        [ "setCurrentSpeed", "current_speed" ],
        [ "setWindSpeed",    "wind_speed" ],
    ] )( "%s clamps negative values to 0 and ignores non-finite values", ( setter, prop ) => {
        const vis = new WaterPolygonEntityVisualizer();
        vis[setter]( -3 );
        expect( vis[prop] ).toBe( 0 );
        vis[setter]( 2.5 );
        vis[setter]( NaN );
        vis[setter]( Infinity );
        expect( vis[prop] ).toBeCloseTo( 2.5, 9 );
    } );


    test.each( [
        [ "setWindAngleDegree",    "wind_angle_degree",    [ NaN, Infinity ] ],
        [ "setCurrentAngleDegree", "current_angle_degree", [ NaN, -Infinity ] ],
        [ "setWindFetch",          "wind_fetch",           [ NaN ] ],
    ] )( "%s ignores invalid values", ( setter, prop, bad ) => {
        const vis = new WaterPolygonEntityVisualizer();
        const kept = vis[prop];
        for ( const v of bad ) {
            vis[setter]( v );
            expect( [ v, vis[prop] ] ).toEqual( [ v, kept ] );
        }
    } );


    test.each( [ [ "setSeabedSandColor", "getSeabedSandColor" ], [ "setSeabedRockColor", "getSeabedRockColor" ] ] )(
        "%s requires 3 components, clamps each to 0..1 and keeps the current value for non-finite components", ( setter, getter ) => {
        const vis = new WaterPolygonEntityVisualizer();
        expect( () => vis[setter]( [ 0.5, 0.5 ] ) ).toThrow();
        vis[setter]( [ 0.2, 0.3, 0.4 ] );
        vis[setter]( [ 5.0, -1.0, NaN ] );
        const dst = [ 9, 9, 9 ];
        expect( vis[getter]( dst ) ).toBe( dst );
        expect( dst[0] ).toBe( 1.0 );
        expect( dst[1] ).toBe( 0.0 );
        expect( dst[2] ).toBeCloseTo( 0.4, 9 );
    } );

} );


// プロファイル (Viewer.applyDeviceProfile) は水面の既定の品質を決め、水面ごとの setQuality と比べて後に決めた方が効く
describe( "WaterPolygonEntityVisualizer follows the device profile", () => {

    const Quality = WaterPolygonEntityVisualizer.Quality;

    /** プロファイルを当てた Viewer の最小フェイク (Viewer.__water_quality だけを読む) */
    function viewerWithProfile( quality )
    {
        return { __water_quality: quality === undefined ? undefined : { quality, stamp: nextWaterQualityStamp() } };
    }


    test( "without a profile or setQuality it draws at medium", () => {
        const vis = new WaterPolygonEntityVisualizer();
        vis._followProfileQuality( viewerWithProfile( undefined ) );
        expect( vis.applied_quality ).toBe( Quality.MEDIUM );
        expect( vis.quality ).toBeUndefined();
    } );


    test( "a profile applied after setQuality wins, and setQuality after the profile wins back", () => {
        const vis = new WaterPolygonEntityVisualizer();
        vis.setQuality( Quality.HIGH );

        const viewer = viewerWithProfile( Quality.MINIMAL );
        vis._followProfileQuality( viewer );
        expect( vis.applied_quality ).toBe( Quality.MINIMAL );
        // getter は setQuality で設定した値のまま
        expect( vis.quality ).toBe( Quality.HIGH );
        expect( vis._quality_values ).toBe( WaterFeatures.QUALITY_VALUES.minimal );

        vis.setQuality( Quality.LOW );
        vis._followProfileQuality( viewer );
        expect( vis.applied_quality ).toBe( Quality.LOW );

        // 当て直すと、またプロファイルの値に揃う
        vis._followProfileQuality( viewerWithProfile( Quality.HIGH ) );
        expect( vis.applied_quality ).toBe( Quality.HIGH );
    } );


    test( "switching to the profile quality makes the entities take the new material", () => {
        const vis = new WaterPolygonEntityVisualizer();
        const producer = { onChangeMaterial: jest.fn() };
        const entity   = { getPrimitiveProducer: () => producer };
        vis._water_polygon_centers.set( entity, {} );

        const viewer = viewerWithProfile( Quality.MINIMAL );
        vis._followProfileQuality( viewer );
        expect( producer.onChangeMaterial ).toHaveBeenCalledTimes( 1 );

        // 同じ品質のままなら、毎フレーム呼んでも取り直さない
        vis._followProfileQuality( viewer );
        expect( producer.onChangeMaterial ).toHaveBeenCalledTimes( 1 );
    } );


    test( "the frame start follows the profile", () => {
        const vis = new WaterPolygonEntityVisualizer();
        vis._beginFrame( viewerWithProfile( Quality.LOW ) );
        expect( vis.applied_quality ).toBe( Quality.LOW );
    } );


    // 品質は最初の水面の描画 (getPrimitives) の途中で切り替わる。その水面の取り直しの通知を落とすと、
    // 古いシェーダーのまま描き続ける
    test( "every entity draws with the new shader after the profile changes the water quality", async () => {
        // メッシュの作成は GL に触る。公開 API からは避けられないので、ここだけ差し替える
        jest.spyOn( AbstractPolygonEntity.PrimitiveProducer.prototype, "_updatePrimitiveMesh" ).mockImplementation( () => {} );
        try {
            const viewer = { __water_quality: undefined, material_cache: { polygon_pick_material: {} } };
            const scene  = { glenv: {}, viewer,
                             addExtraRenderer: () => {}, removeExtraRenderer: () => {} };
            const vis = new WaterPolygonEntityVisualizer();
            jest.spyOn( vis._water_painter, "getMaterial" ).mockImplementation( ( _viewer, variant ) => ( { variant_key: variant.key } ) );

            const entities = [ 0, 1 ].map( () => {
                const entity = new WaterPolygonEntity( scene );
                entity.addOuterBoundary( [ 139.7, 35.6, 1,  139.8, 35.6, 1,  139.8, 35.7, 1 ] );
                entity.setVisualizer( vis );
                entity.onAttach();
                return entity;
            } );
            const stage = { getRenderTarget: () => "SCENE" };
            // フレームの区切りはマイクロタスクで戻る (_beginFrame)
            const drawFrame = async () => {
                const keys = entities.map( e => e.getPrimitiveProducer().getPrimitives( stage )[0].material.variant_key );
                await new Promise( resolve => setTimeout( resolve, 0 ) );
                return keys;
            };

            await drawFrame();
            viewer.__water_quality = { quality: Quality.MINIMAL, stamp: nextWaterQualityStamp() };
            await drawFrame();
            const keys = await drawFrame();

            const minimal_key = WaterFeatures.shaderVariant( WaterFeatures.QUALITY_VALUES.minimal, vis._usage_caps ).key;
            expect( keys ).toEqual( [ minimal_key, minimal_key ] );
        }
        finally {
            jest.restoreAllMocks();
        }
    } );

} );


describe( "WaterPolygonEntityVisualizer tracks the water meshes", () => {

    // 泡のパッチは最寄りのポリゴンの中心を基準にするので、作り直したメッシュが届かないと古い場所に描き続ける
    test( "a rebuilt mesh of an attached entity updates its polygon center", () => {
        const scene  = { glenv: {}, viewer: { material_cache: { polygon_pick_material: {} } },
                         addExtraRenderer: () => {}, removeExtraRenderer: () => {} };
        const vis    = new WaterPolygonEntityVisualizer();
        const entity = new WaterPolygonEntity( scene );
        entity.addOuterBoundary( [ 139.7, 35.6, 1,  139.8, 35.6, 1,  139.8, 35.7, 1 ] );
        entity.setVisualizer( vis );
        entity.onAttach();

        const stride   = 8;
        const vertices = new Float32Array( 3 * stride );
        vertices.set( [ 0, 0, 0 ], 0 );
        vertices.set( [ 3, 0, 0 ], stride );
        vertices.set( [ 0, 3, 0 ], 2 * stride );
        entity.getPrimitiveProducer().onUpdatePrimitiveMesh( vertices, new Uint32Array( [ 0, 1, 2 ] ), stride, [ 100, 200, 300 ] );

        const center = vis._water_polygon_centers.get( entity );
        expect( center[0] ).toBeCloseTo( 101 );
        expect( center[1] ).toBeCloseTo( 201 );
        expect( center[2] ).toBeCloseTo( 300 );
    } );

} );

