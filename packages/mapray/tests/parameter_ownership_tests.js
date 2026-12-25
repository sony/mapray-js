// 1. どの順で書いても最後に書いた値が残る (窓口・接続の前後・constructor オプション・
//    非同期 init を問わない)。
// 2. 値の置き場は持ち主 1 つだけで、窓口は写しを持たない。
// 3. 円光と光条は見えている太陽/月の属性。
//
// Viewer 本体は WebGL を要するので、持ち主だけを持つスタブを Viewer の constructor と
// 同じ関数 (ParameterRouting.connectViewer) で接続する。
import fs from "fs";
import path from "path";

import Atmosphere from "../dist/es/Atmosphere";
import * as AtmosphereLighting from "../dist/es/AtmosphereLighting";
import GeoMath from "../dist/es/GeoMath";
import Moon from "../dist/es/Moon";
import MoonVisualizer from "../dist/es/MoonVisualizer";
import * as ParameterRouting from "../dist/es/ParameterRouting";
import RenderEffects from "../dist/es/RenderEffects";
import Sun from "../dist/es/Sun";
import SunVisualizer from "../dist/es/SunVisualizer";
import LogoController from "../dist/es/LogoController";
import AttributionController from "../dist/es/AttributionController";
import CloudVisualizer from "../dist/es/CloudVisualizer";
import StarVisualizer from "../dist/es/StarVisualizer";
import Viewer from "../dist/es/Viewer";

// 網羅は非同期 init を数千回通すので、自動モック (1 インスタンス約 1 ms) ではなく
// 何もしない軽いクラスに差し替える。
jest.mock( "../dist/es/AtmosphereLUT", () => ( { __esModule: true, default: class {
    dispose() {}
    getSkyViewLUTTexture() { return null; }
    getMoonSkyViewLUTTexture() { return null; }
    getTransmittanceLUTTexture() { return null; }
    getSunIlluminance() { return 1.0; }
    getMieScattering() { return 0.004; }
    getLocalZenith() { return [ 0, 0, 1 ]; }
    getLocalForward() { return [ 1, 0, 0 ]; }
    getLocalRight() { return [ 0, 1, 0 ]; }
    getViewHeightKm() { return 6360.0; }
    getBottomRadiusKm() { return 6360.0; }
    getTopRadiusKm() { return 6420.0; }
} } ) );
jest.mock( "../dist/es/Mesh", () => ( { __esModule: true, default: class { draw() {} dispose() {} } } ) );
jest.mock( "../dist/es/SkyMaterial", () => ( { __esModule: true, default: class {
    constructor() { this.parameters = null; }
    bindProgram() {}
    setParameter( ...args ) { this.parameters = args; }
    dispose() {}
} } ) );
jest.mock( "../dist/es/SunMaterial", () => ( { __esModule: true, default: class { dispose() {} } } ) );
jest.mock( "../dist/es/MoonMaterial", () => ( { __esModule: true, default: class { dispose() {} } } ) );


const SRC_DIR = path.join( __dirname, "..", "src" );


function createStubViewer( visualizers = {} ) {
    return {
        glenv: { supports_hdr_render_target: true, context: {} },
        render_effects: new RenderEffects(),
        sun: new Sun(),
        moon: new Moon(),
        sunVisualizer: visualizers.sun_visualizer,
        moonVisualizer: visualizers.moon_visualizer,
    };
}


// --- 1. 書き込み順の網羅 ------------------------------------------------------
//
// 各フィールドについて、書ける窓口をすべて操作として並べ、因果に沿う順列を全部試す:
//   接続前: プリセット・各窓口の setter (任意の部分集合を任意の順で)
//   接続  : new Viewer (constructor オプションで書くか書かないか)
//   接続後: プリセット・各窓口の setter・持ち主への直接の setter・非同期 init
// 最後の書き込みだけに値 x を、それ以前の書き込みには y を書き、全読み口が x を返すことを確かめる。
// x は既定値と違う値にしてあるので、どの書き込みも届かなかった場合も落ちる。

const FIELDS = [
    {
        name: "tonemap_mode",
        x: "exponential", y: "aces",
        preset: v => ( { tonemap_mode: v } ),
        option: v => ( { render_effects: { tonemap_mode: v } } ),
        windows: [],
        owner: ( c, v ) => c.viewer.render_effects.setTonemapMode( v ),
        readers: [ c => c.viewer.render_effects.tonemap_mode ],
    },
    {
        name: "moon_illuminance",
        x: 0.31, y: 0.17,
        preset: v => ( { moon_illuminance: v } ),
        windows: [],
        owner: ( c, v ) => c.viewer.moon.setIlluminance( v ),
        readers: [
            c => c.viewer.moon.illuminance,
            c => c.atmosphere.moon_illuminance,
            c => c.atmosphere.parameters.moon_illuminance,
        ],
    },
    {
        name: "sun glow",
        x: 2.2, y: 0.9,
        preset: v => ( { aureole_intensity: v } ),
        windows: [
            ( c, v ) => c.sun_visualizer.setGlowIntensity( v ),
        ],
        owner: ( c, v ) => c.viewer.sun.setGlowIntensity( v ),
        readers: [
            c => c.viewer.sun.glow_intensity,
            c => c.sun_visualizer.glow_intensity,
            c => c.atmosphere.parameters.aureole_intensity,
        ],
    },
    {
        name: "moon glow",
        x: 1.7, y: 0.6,
        preset: v => ( { aureole_intensity: v } ),
        windows: [
            ( c, v ) => c.moon_visualizer.setGlowIntensity( v ),
        ],
        owner: ( c, v ) => c.viewer.moon.setGlowIntensity( v ),
        readers: [
            c => c.viewer.moon.glow_intensity,
            c => c.moon_visualizer.glow_intensity,
        ],
    },
    {
        name: "exposure_scale (Atmosphere only)",
        x: 0.77, y: 2.3,
        preset: v => ( { exposure_scale: v } ),
        windows: [ ( c, v ) => c.atmosphere.setExposureScale( v ) ],
        readers: [ c => c.atmosphere.exposure_scale, c => c.atmosphere.parameters.exposure_scale ],
    },
    {
        name: "quality (Atmosphere only, not in presets)",
        x: "high", y: "low",
        windows: [ ( c, v ) => c.atmosphere.setQuality( v ) ],
        readers: [ c => c.atmosphere.quality ],
    },
];


/** items の部分集合の全順列 (空列を含む)。 */
function arrangements( items ) {
    const out = [ [] ];
    const walk = ( prefix, rest ) => {
        for ( let i = 0; i < rest.length; i++ ) {
            const next = [ ...prefix, rest[i] ];
            out.push( next );
            walk( next, [ ...rest.slice( 0, i ), ...rest.slice( i + 1 ) ] );
        }
    };
    walk( [], items );
    return out;
}


function operationsOf( field ) {
    const writers = [];
    if ( field.preset ) {
        writers.push( { label: "applyPreset", write: ( c, v ) => c.atmosphere.applyPreset( field.preset( v ) ) } );
    }
    field.windows.forEach( ( write, i ) => writers.push( { label: `window${i}`, write } ) );
    const before = writers;
    // 接続後はどの窓口も同期で持ち主へ書くので、窓口の組み合わせは接続前だけ網羅する
    // (全部並べると 1 万通りを超えて 1 秒に収まらない)。
    const after = writers.slice( 0, field.preset ? 2 : 1 );
    if ( field.owner ) after.push( { label: "owner", write: field.owner } );
    after.push( { label: "init", init: true } );
    return { before, after };
}


function* scenariosOf( field ) {
    const { before, after } = operationsOf( field );
    const option_choices = field.option ? [ false, true ] : [ false ];
    for ( const pre of arrangements( before ) ) {
        for ( const with_option of option_choices ) {
            for ( const post of arrangements( after ) ) {
                yield { pre, with_option, post };
            }
        }
    }
}


function runScenario( field, scenario ) {
    // 同じ操作が接続の前後に 2 回現れうるので、出現ごとに別物として扱う。
    const pre  = scenario.pre.map( op => ( { ...op } ) );
    const post = scenario.post.map( op => ( { ...op } ) );
    const with_option = scenario.with_option;
    const writes = [ ...pre, ...( with_option ? [ "option" ] : [] ), ...post.filter( op => !op.init ) ];
    const last = writes[writes.length - 1];
    const valueFor = op => ( op === last ? field.x : field.y );

    const c = {
        atmosphere:      new Atmosphere(),
        sun_visualizer:  new SunVisualizer(),
        moon_visualizer: new MoonVisualizer( "moon.jpg" ),
    };
    for ( const op of pre ) op.write( c, valueFor( op ) );

    const options = {
        atmosphere:      c.atmosphere,
        sun_visualizer:  c.sun_visualizer,
        moon_visualizer: c.moon_visualizer,
        ...( with_option ? field.option( valueFor( "option" ) ) : {} ),
    };
    c.viewer = createStubViewer( options );
    ParameterRouting.connectViewer( c.viewer, options );

    for ( const op of post ) {
        if ( op.init ) {
            c.atmosphere.init( c.viewer );
            c.sun_visualizer.init( c.viewer );
            c.moon_visualizer.init( c.viewer );
        }
        else {
            op.write( c, valueFor( op ) );
        }
    }

    const expected = last === undefined ? null : field.x;
    return field.readers.map( read => ( { expected, actual: read( c ) } ) );
}


function sameValue( a, b ) {
    return typeof a === "number" ? Math.abs( a - b ) < 1e-9 : a === b;
}


function describeScenario( { pre, with_option, post } ) {
    return [ ...pre.map( op => op.label ), with_option ? "new Viewer(options)" : "new Viewer", ...post.map( op => op.label ) ].join( " → " );
}


describe( "last write wins in every order", () => {

    test.each( FIELDS.map( f => [ f.name, f ] ) )( "%s", ( _name, field ) => {
        // 既定値と x が同じだと「どれも届かなかった」を見逃す。
        const fresh = runScenario( field, { pre: [], with_option: false, post: [] } );
        for ( const { actual } of fresh ) {
            expect( sameValue( actual, field.x ) ).toBe( false );
        }

        let count = 0;
        const failures = [];
        for ( const scenario of scenariosOf( field ) ) {
            ++count;
            for ( const { expected, actual } of runScenario( field, scenario ) ) {
                if ( expected !== null && !sameValue( actual, expected ) ) {
                    failures.push( `${describeScenario( scenario )}: expected ${expected}, got ${actual}` );
                    break;
                }
            }
            if ( failures.length >= 5 ) break;
        }
        expect( failures ).toEqual( [] );
        expect( count ).toBeGreaterThanOrEqual( 10 );
    } );

} );


test( "a write rejected by validation does not count as a write", () => {
    // NaN は持ち主の setter が無視する。接続前に保留しても同じ扱いにならないと、
    // 接続時に既定値や前の値を上書きしてしまう。
    const atmosphere = new Atmosphere();
    atmosphere.applyPreset( { moon_illuminance: 0.2 } );
    atmosphere.applyPreset( { moon_illuminance: NaN } );
    const sun_visualizer = new SunVisualizer();
    sun_visualizer.setGlowIntensity( 1.5 );
    sun_visualizer.setGlowIntensity( Infinity );
    expect( atmosphere.moon_illuminance ).toBeCloseTo( 0.2 );

    const viewer = createStubViewer( { sun_visualizer } );
    ParameterRouting.connectViewer( viewer, { atmosphere, sun_visualizer } );
    expect( viewer.moon.illuminance ).toBeCloseTo( 0.2 );
    expect( viewer.sun.glow_intensity ).toBeCloseTo( 1.5 );
} );


test( "the Viewer constructor wires the owners through connectViewer only", () => {
    // 上の網羅は connectViewer の順序を検証している。Viewer が別の順で組み立てると
    // (options を RenderEffects の constructor に渡すなど) 検証が素通りになる。
    const src = fs.readFileSync( path.join( SRC_DIR, "Viewer.ts" ), "utf8" );
    expect( src ).toMatch( /new RenderEffects\(\s*\)/ );
    expect( src ).toMatch( /ParameterRouting\.connectViewer\(\s*this,\s*options\s*\)/ );
    expect( src ).not.toMatch( /(atmosphere|Visualizer)\??\.attach\(/ );
} );


test( "the Viewer constructor checks the render effects modes before creating anything", () => {
    // 接続した後に投げると大気の接続が残り、同じ大気を次の Viewer で使えなくなる。
    // canvas も container に足される前に投げる。
    const src = fs.readFileSync( path.join( SRC_DIR, "Viewer.ts" ), "utf8" );
    const check = src.indexOf( "RenderEffects.__checkOptions( options.render_effects )" );
    expect( check ).toBeGreaterThan( 0 );
    expect( check ).toBeLessThan( src.indexOf( "this._createCanvas(" ) );
    expect( check ).toBeLessThan( src.indexOf( "ParameterRouting.connectViewer(" ) );
} );


// --- 2. 置き場は 1 つ ---------------------------------------------------------

const ROUTED_NAME = /tonemap|illuminance|aureole|glow|intensity|radius|angular/;

function ownDataFields( object ) {
    return Object.entries( Object.getOwnPropertyDescriptors( object ) )
        .filter( ( [ , d ] ) => "value" in d )
        .map( ( [ key ] ) => key );
}


test( "the windows hold no copy of a routed value", () => {
    const atmosphere = new Atmosphere();
    const sun_visualizer = new SunVisualizer();
    const moon_visualizer = new MoonVisualizer( "moon.jpg" );
    atmosphere.applyPreset( Atmosphere.Preset.ONEIL_CLASSIC );
    sun_visualizer.setGlowIntensity( 1.0 );
    moon_visualizer.setGlowIntensity( 1.0 );

    for ( const window of [ atmosphere, sun_visualizer, moon_visualizer ] ) {
        expect( ownDataFields( window ).filter( key => ROUTED_NAME.test( key ) ) ).toEqual( [] );
    }
    // parameters の月光・円光は持ち主を読むアクセサで、値を持たない。
    for ( const key of [ "moon_illuminance", "aureole_intensity" ] ) {
        const d = Object.getOwnPropertyDescriptor( atmosphere.parameters, key );
        expect( [ key, typeof d.get, "value" in d ] ).toEqual( [ key, "function", false ] );
    }

    // 接続すると保留は空になる (以後は持ち主だけが値を持つ)。
    const viewer = createStubViewer( { sun_visualizer, moon_visualizer } );
    ParameterRouting.connectViewer( viewer, { atmosphere, sun_visualizer, moon_visualizer } );
    for ( const window of [ atmosphere, sun_visualizer, moon_visualizer ] ) {
        expect( window._routing._pending.size ).toBe( 0 );
    }
} );


test( "the building reflectance limit is held once, by the atmosphere, and no preset writes it", () => {
    // プリセットの窓口を持たない大気専用の値。置き場が parameters の 1 つなので、
    // setter・property・parameters の読み口は必ず揃う。
    const atmosphere = new Atmosphere();
    atmosphere.setBuildingReflectanceLimit( 0.6 );
    expect( ownDataFields( atmosphere ).filter( key => /reflectance/.test( key ) ) ).toEqual( [] );
    expect( atmosphere.parameters.building_reflectance_limit ).toBe( 0.6 );
    expect( Object.keys( Atmosphere.PRESET_VALUE_APPLIERS ) ).not.toContain( "building_reflectance_limit" );
    for ( const values of Object.values( Atmosphere.PRESETS ) ) {
        expect( values ).not.toHaveProperty( "building_reflectance_limit" );
    }
} );


test( "every window reads what was written straight to the owner", () => {
    const atmosphere = new Atmosphere();
    const sun_visualizer = new SunVisualizer();
    const moon_visualizer = new MoonVisualizer( "moon.jpg" );
    const viewer = createStubViewer( { sun_visualizer, moon_visualizer } );
    ParameterRouting.connectViewer( viewer, { atmosphere, sun_visualizer, moon_visualizer } );

    viewer.moon.setIlluminance( 0.42 );
    viewer.sun.setGlowIntensity( 1.9 );
    viewer.moon.setGlowIntensity( 0.8 );

    expect( atmosphere.moon_illuminance ).toBeCloseTo( 0.42 );
    expect( atmosphere.parameters.moon_illuminance ).toBeCloseTo( 0.42 );
    expect( sun_visualizer.glow_intensity ).toBeCloseTo( 1.9 );
    expect( atmosphere.parameters.aureole_intensity ).toBeCloseTo( 1.9 );
    expect( moon_visualizer.glow_intensity ).toBeCloseTo( 0.8 );
} );


test( "a detached read falls back to the owner's own default", () => {
    // 既定値を窓口側に定数で写すと、持ち主の既定値を変えたときにずれる。
    const owners = { render_effects: new RenderEffects(), sun: new Sun(), moon: new Moon() };
    const writes = new ParameterRouting.PendingWrites();
    const other  = new ParameterRouting.PendingWrites();
    ParameterRouting.connect( owners, [ other ] );
    const keys = [ "tonemap_mode", "sun_glow_intensity", "moon_illuminance", "moon_glow_intensity" ];
    for ( const key of keys ) {
        expect( [ key, writes.read( key ) ] ).toEqual( [ key, other.read( key ) ] );
    }
} );


// --- 3. 円光・光条は見えている太陽/月の属性 --------------------------

describe( "glow follows the visible sun and moon", () => {

    test( "hiding the sun visualizer removes only the sun glow, and showing it restores the value", () => {
        const sun_visualizer = new SunVisualizer();
        const moon_visualizer = new MoonVisualizer( "moon.jpg" );
        const viewer = createStubViewer( { sun_visualizer, moon_visualizer } );
        ParameterRouting.connectViewer( viewer, { sun_visualizer, moon_visualizer } );
        sun_visualizer.setGlowIntensity( 1.5 );
        moon_visualizer.setGlowIntensity( 0.7 );

        sun_visualizer.setVisibility( false );
        expect( AtmosphereLighting.resolveSunGlowIntensity( viewer ) ).toBe( 0.0 );
        expect( AtmosphereLighting.resolveMoonGlowIntensity( viewer ) ).toBeCloseTo( 0.7 );
        expect( sun_visualizer.glow_intensity ).toBeCloseTo( 1.5 );

        sun_visualizer.setVisibility( true );
        expect( AtmosphereLighting.resolveSunGlowIntensity( viewer ) ).toBeCloseTo( 1.5 );
    } );

    test( "hiding the moon visualizer removes only the moon glow", () => {
        const sun_visualizer = new SunVisualizer();
        const moon_visualizer = new MoonVisualizer( "moon.jpg" );
        const viewer = createStubViewer( { sun_visualizer, moon_visualizer } );
        ParameterRouting.connectViewer( viewer, { sun_visualizer, moon_visualizer } );

        moon_visualizer.setVisibility( false );
        expect( AtmosphereLighting.resolveMoonGlowIntensity( viewer ) ).toBe( 0.0 );
        expect( AtmosphereLighting.resolveSunGlowIntensity( viewer ) ).toBeCloseTo( Sun.DEFAULT_GLOW_INTENSITY );
    } );

    test( "without visualizers the glow is the preset value", () => {
        const atmosphere = new Atmosphere();
        atmosphere.applyPreset( Atmosphere.Preset.CLEAR_BLUE_SKY );
        const viewer = createStubViewer();
        ParameterRouting.connectViewer( viewer, { atmosphere } );

        const preset = Atmosphere.PRESETS[Atmosphere.Preset.CLEAR_BLUE_SKY].aureole_intensity;
        expect( AtmosphereLighting.resolveSunGlowIntensity( viewer ) ).toBeCloseTo( preset );
        expect( AtmosphereLighting.resolveMoonGlowIntensity( viewer ) ).toBeCloseTo( preset );
    } );

    test( "the sky material receives the gated sun and moon glow", () => {
        const atmosphere = new Atmosphere();
        const sun_visualizer = new SunVisualizer();
        const moon_visualizer = new MoonVisualizer( "moon.jpg" );
        const viewer = {
            ...createStubViewer( { sun_visualizer, moon_visualizer } ),
            camera: { fov: 46, view_to_gocs: GeoMath.createMatrix( [ 1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,6378137,1 ] ) },
            canvas_element: { width: 800, height: 600 },
        };
        ParameterRouting.connectViewer( viewer, { atmosphere, sun_visualizer, moon_visualizer } );
        atmosphere.init( viewer );
        atmosphere.applyPreset( { aureole_intensity: 2.0 } );
        sun_visualizer.setVisibility( false );

        // エンコーダへ積む代わりに、マテリアルへ値を送る閉包をその場で呼ぶ
        const stage = {
            extras_pass: { encodeMesh( _material, _mesh, _state, record ) { record(); } },
            width: 800, height: 600,
        };
        atmosphere.draw( stage, viewer.camera.view_to_gocs, viewer.camera.view_to_gocs );

        // setParameter( ..., mie_scattering, sun_glow, moon_glow, moon_direction, ... )
        const args = atmosphere._sky_material.parameters;
        expect( args[9] ).toBeCloseTo( 0.004 );
        expect( args[10] ).toBe( 0.0 );
        expect( args[11] ).toBeCloseTo( 2.0 );
    } );

    test( "sun shafts stop while the sun visualizer is hidden", () => {
        const sun_visualizer = new SunVisualizer();
        const viewer = createStubViewer( { sun_visualizer } );
        expect( AtmosphereLighting.isSunShown( viewer ) ).toBe( true );
        sun_visualizer.setVisibility( false );
        expect( AtmosphereLighting.isSunShown( viewer ) ).toBe( false );
        // 可視化クラスを持たない Viewer には隠す手段が無い。
        expect( AtmosphereLighting.isSunShown( createStubViewer() ) ).toBe( true );

        const src = fs.readFileSync( path.join( SRC_DIR, "Viewer.ts" ), "utf8" );
        expect( src ).toMatch( /sun_shafts_enabled && !AtmosphereLighting\.isSunShown\( this \)/ );
    } );

} );


// Viewer を作り直して同じ可視化クラスを渡したら、書き込み先も新しい Viewer へ移らないと
// 破棄済みの Viewer に届き続ける。
describe( "visualizers move to a new viewer", () => {

    const CASES = [
        { name: "SunVisualizer",  create: () => new SunVisualizer(),              owner: v => v.sun },
        { name: "MoonVisualizer", create: () => new MoonVisualizer( "moon.jpg" ), owner: v => v.moon },
    ];

    function moveAfter( c, leave ) {
        const vis = c.create();
        const key = c.name === "SunVisualizer" ? "sun_visualizer" : "moon_visualizer";
        const first = createStubViewer( { [key]: vis } );
        ParameterRouting.connectViewer( first, { [key]: vis } );
        vis.init( first );
        vis.setGlowIntensity( 0.7 );
        leave( vis );

        const second = createStubViewer( { [key]: vis } );
        ParameterRouting.connectViewer( second, { [key]: vis } );
        vis.init( second );
        return { vis, first, second };
    }

    test.each( CASES.map( c => [ c.name, c ] ) )( "%s writes to the new viewer after destroy()", ( _name, c ) => {
        const { vis, first, second } = moveAfter( c, vis => vis.destroy() );
        // 前の Viewer で置いた値は持ち越す。
        expect( c.owner( second ).glow_intensity ).toBeCloseTo( 0.7 );
        vis.setGlowIntensity( 0.4 );
        expect( c.owner( second ).glow_intensity ).toBeCloseTo( 0.4 );
        expect( c.owner( first ).glow_intensity ).toBeCloseTo( 0.7 );
    } );

    // 破棄されていない 2 つの Viewer に同時に渡したとき、後の Viewer にも繋がると書き込みは前の
    // Viewer、描画は後の Viewer に向き、後の Viewer の destroy() が前の Viewer の接続を切る。
    // そのため後の Viewer への接続は例外にし、前の Viewer の接続を変えない。
    test.each( CASES.map( c => [ c.name, c ] ) )( "%s throws when a second live viewer connects and keeps the first", ( _name, c ) => {
        const vis = c.create();
        const key = c.name === "SunVisualizer" ? "sun_visualizer" : "moon_visualizer";
        const first = createStubViewer( { [key]: vis } );
        ParameterRouting.connectViewer( first, { [key]: vis } );
        vis.init( first );
        vis.setGlowIntensity( 0.7 );

        const second = createStubViewer( { [key]: vis } );
        expect( () => ParameterRouting.connectViewer( second, { [key]: vis } ) ).toThrow( Error );
        expect( () => vis.init( second ) ).toThrow( Error );
        expect( vis._viewer ).toBe( first );

        vis.setGlowIntensity( 0.4 );
        expect( c.owner( first ).glow_intensity ).toBeCloseTo( 0.4 );
        expect( c.owner( second ).glow_intensity ).not.toBeCloseTo( 0.4 );
    } );

    // 3 つのうち 1 つだけを別の Viewer に繋いでおき、残り 2 つは未接続で一緒に渡す。
    const HELD_CASES = [
        { held: "atmosphere",      pattern: /^Atmosphere is already attached/ },
        { held: "sun_visualizer",  pattern: /^SunVisualizer is already attached/ },
        { held: "moon_visualizer", pattern: /^MoonVisualizer is already attached/ },
    ];
    // 接続先の Viewer を読む公開の getter が無いので、クラスごとの非公開の印を読む。
    const ownerOf = v => ( v instanceof Atmosphere ? v._viewer : v._routing.owners ) ?? null;

    function createOptions() {
        return {
            atmosphere:      new Atmosphere(),
            sun_visualizer:  new SunVisualizer(),
            moon_visualizer: new MoonVisualizer( "moon.jpg" ),
        };
    }

    test.each( HELD_CASES.map( c => [ c.held, c ] ) )( "new Viewer throws before creating the canvas when %s belongs to another live viewer", ( _name, c ) => {
        const options = createOptions();
        const first = createStubViewer( options );
        ParameterRouting.connectViewer( first, { [c.held]: options[c.held] } );

        const container = document.createElement( "div" );
        expect( () => new Viewer( container, options ) ).toThrow( c.pattern );
        expect( container.childNodes.length ).toBe( 0 );
        for ( const key of Object.keys( options ) ) {
            expect( ownerOf( options[key] ) ).toBe( key === c.held ? first : null );
        }
    } );

    test( "new Viewer accepts what a destroyed viewer held", () => {
        const options = createOptions();
        const first = createStubViewer( options );
        ParameterRouting.connectViewer( first, options );
        // Viewer.destroy() と同じ切り方
        options.atmosphere.destroy();
        options.sun_visualizer.detach( first );
        options.moon_visualizer.detach( first );

        // jsdom には WebGL が無いので、canvas を作った後の GLEnv で止まる。止まった所が検査より後であることだけを見る。
        const container = document.createElement( "div" );
        expect( () => new Viewer( container, options ) ).toThrow( expect.objectContaining( {
            message: expect.not.stringMatching( /already attached/ ),
        } ) );
        expect( container.getElementsByTagName( "canvas" ).length ).toBe( 1 );

        const second = createStubViewer( options );
        expect( () => ParameterRouting.checkViewer( second, options ) ).not.toThrow();
        ParameterRouting.connectViewer( second, options );
        for ( const key of Object.keys( options ) ) {
            expect( ownerOf( options[key] ) ).toBe( second );
        }
    } );

    // 大気・太陽・月のほかに、1 つの Viewer でしか使えないもの。所有者を読む公開の getter が無いので、
    // クラスごとに違う非公開の印を読む。
    const OTHER_CASES = [
        { key: "logo_controller",        name: "LogoController",        create: () => new LogoController(),
          owner: v => v._owner ?? null,   release: v => v.destroy() },
        { key: "attribution_controller", name: "AttributionController", create: () => new AttributionController(),
          owner: v => v._owner ?? null,   release: v => v.destroy() },
        { key: "cloud_visualizer",       name: "CloudVisualizer",       create: () => new CloudVisualizer(),
          owner: v => v._owner ?? null,   release: v => v.destroy() },
        { key: "star_visualizer",        name: "StarVisualizer",        create: () => new StarVisualizer( "stars.json" ),
          owner: v => v._owner ?? null,   release: v => v.destroy() },
    ];

    test.each( OTHER_CASES.map( c => [ c.name, c ] ) )( "new Viewer throws before creating the canvas when the %s belongs to another live viewer", ( _name, c ) => {
        const obj = c.create();
        const first = createStubViewer();
        obj.attach( first );

        const container = document.createElement( "div" );
        expect( () => new Viewer( container, { [c.key]: obj } ) ).toThrow( new RegExp( `^${c.name} is already attached` ) );
        expect( container.childNodes.length ).toBe( 0 );
        expect( () => obj.attach( createStubViewer() ) ).toThrow( new RegExp( `^${c.name} is already attached` ) );
        expect( c.owner( obj ) ).toBe( first );
    } );

    // Viewer.destroy() と同じ切り方をしたものは、次の Viewer の検査を通って canvas の作成まで進む。
    test.each( OTHER_CASES.map( c => [ c.name, c ] ) )( "new Viewer accepts the %s of a destroyed viewer", ( _name, c ) => {
        const obj = c.create();
        const first = createStubViewer();
        obj.attach( first );
        c.release( obj, first );

        const container = document.createElement( "div" );
        expect( () => new Viewer( container, { [c.key]: obj } ) ).toThrow( expect.objectContaining( {
            message: expect.not.stringMatching( /already attached/ ),
        } ) );
        expect( container.getElementsByTagName( "canvas" ).length ).toBe( 1 );
    } );

    // 上の 2 つは所有者を手で attach() している。new Viewer は単体テストでは GLEnv の作成で止まり、
    // その先にある登録まで進まないので、登録が init() (非同期) を待たない constructor の中にあることを
    // ソースで確かめる。init で登録すると、1 つ目の Viewer の init の前に同じものを渡した 2 つ目が検査を通る。
    test.each( [
        [ "LogoController",        "_logo_controller" ],
        [ "AttributionController", "_attribution_controller" ],
        [ "CloudVisualizer",       "_cloudVisualizer" ],
        [ "StarVisualizer",        "_starVisualizer" ],
    ] )( "the Viewer constructor registers itself as the owner of the %s before the asynchronous init", ( _name, field ) => {
        const src = fs.readFileSync( path.join( SRC_DIR, "Viewer.ts" ), "utf8" );
        const start = src.indexOf( "    constructor( container" );
        const body = src.slice( start, src.indexOf( "this._init_promise = this.init();", start ) );
        const loop = body.match( /for \( const obj of \[([^\]]*)\] \) \{\s*obj\?\.attach\( this \);/ );
        expect( loop ).not.toBeNull();
        expect( loop[1].split( "," ).map( s => s.trim() ) ).toContain( `this.${field}` );
    } );

    test( "Viewer.destroy() detaches the sun and moon visualizers", () => {
        const src = fs.readFileSync( path.join( SRC_DIR, "Viewer.ts" ), "utf8" );
        const start = src.indexOf( "    private _destroy(): void\n" );
        const body = src.slice( start, src.indexOf( "\n    }\n", start ) );
        expect( body ).toMatch( /this\._sunVisualizer\?\.detach\( this \)/ );
        expect( body ).toMatch( /this\._moonVisualizer\?\.detach\( this \)/ );
    } );

    test( "Viewer.destroy() destroys the cloud and star visualizers", () => {
        const src = fs.readFileSync( path.join( SRC_DIR, "Viewer.ts" ), "utf8" );
        // destroy() は再入を弾くだけで、解放は _destroy() が行う
        const start = src.indexOf( "    private _destroy(): void\n" );
        const body = src.slice( start, src.indexOf( "\n    }\n", start ) );
        expect( body ).toMatch( /this\._cloudVisualizer\?\.destroy\(\)/ );
        expect( body ).toMatch( /this\._starVisualizer\?\.destroy\(\)/ );
    } );

} );
