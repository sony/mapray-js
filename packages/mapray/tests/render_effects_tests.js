import fs from "fs";
import path from "path";

import RenderEffects from "../dist/es/RenderEffects";


// PostProcessPipeline は WebGL コンテキストを要するため直接は生成できない。
// __syncToPipeline の書き込みを記録するだけのスタブで、同期の網羅性を検証する。
function createPipelineStub() {
    const calls = {};
    const record = name => value => { calls[name] = value; };
    return {
        calls,
        setTonemapMode:        record( "tonemap_mode" ),
        setTonemapExposure:    record( "tonemap_exposure" ),
        setBloomThreshold:     record( "bloom_threshold" ),
        setBloomIntensity:     record( "bloom_intensity" ),
        setBloomRadius:        record( "bloom_radius" ),
        setBloomSoftKnee:      record( "bloom_soft_knee" ),
        setBloomMode:          record( "bloom_mode" ),
        setAutoExposureEnabled: record( "auto_exposure" ),
        setAutoExposureBias:   record( "auto_exposure_bias" ),
        setAutoExposureSpeed:  record( "auto_exposure_speed" ),
        setAutoExposureRange:  ( min_ev, max_ev ) => { calls.auto_exposure_range = [ min_ev, max_ev ]; },
        setAutoExposureHighlightProtection: record( "auto_exposure_highlight_protection" ),
        setAutoExposureDarkCompensation: record( "auto_exposure_dark_compensation" ),
        setSunShaftsEnabled:   record( "sun_shafts_enabled" ),
        setSunShaftsIntensity: record( "sun_shafts_intensity" ),
        setSunShaftsDensity:   record( "sun_shafts_density" ),
        setSunShaftsDecay:     record( "sun_shafts_decay" ),
        setSunShaftsWeight:    record( "sun_shafts_weight" ),
        setApplyGamma:         record( "apply_gamma" ),
    };
}


// 既定値。PostProcessPipeline のコンストラクタ既定値と一致していなければならない
// (RenderEffects は毎フレーム全項目をパイプラインへ書き込むため、食い違うと
// 「何も設定していないのに見た目が変わる」ことになる)。
const DEFAULTS = {
    hdr_mode:             "auto",
    tonemap_mode:         "aces",
    tonemap_exposure:     1.0,
    bloom_threshold:      0.1,
    bloom_intensity:      0.02,
    bloom_radius:         1.0,
    bloom_soft_knee:      0.5,
    bloom_mode:           "compact",
    auto_exposure:        false,
    auto_exposure_bias:   0.0,
    auto_exposure_speed:  1.5,
    auto_exposure_range:  [ -2.0, 2.0 ],
    auto_exposure_highlight_protection: false,
    auto_exposure_dark_compensation: 1.0,
    sun_shafts_enabled:   false,
    sun_shafts_intensity: 0.012,
    sun_shafts_density:   1.0,
    sun_shafts_decay:     0.71,
    sun_shafts_weight:    0.78,
    apply_gamma:          true,
};


// --- 既定値 -------------------------------------------------------------

test( "RenderEffects defaults match the PostProcessPipeline defaults", () => {
    const effects = new RenderEffects();
    for ( const [ key, expected ] of Object.entries( DEFAULTS ) ) {
        expect( [ key, effects[key] ] ).toEqual( [ key, expected ] );
    }
} );


// --- Option -------------------------------------------------------------

test( "Option initialises every knob", () => {
    const effects = new RenderEffects( {
        hdr_mode:             "on",
        tonemap_mode:         "exponential",
        tonemap_exposure:     2.0,
        bloom_threshold:      0.25,
        bloom_intensity:      1.5,
        bloom_radius:         2.5,
        bloom_soft_knee:      0.125,
        bloom_mode:           "wide",
        auto_exposure:        true,
        auto_exposure_bias:   -1.5,
        auto_exposure_speed:  3.0,
        sun_shafts_enabled:   true,
        sun_shafts_intensity: 1.25,
        sun_shafts_density:   0.5,
        sun_shafts_decay:     0.9,
        sun_shafts_weight:    0.25,
        apply_gamma:          false,
    } );

    expect( effects.hdr_mode ).toBe( "on" );
    expect( effects.tonemap_mode ).toBe( "exponential" );
    expect( effects.tonemap_exposure ).toBeCloseTo( 2.0 );
    expect( effects.bloom_threshold ).toBeCloseTo( 0.25 );
    expect( effects.bloom_intensity ).toBeCloseTo( 1.5 );
    expect( effects.bloom_radius ).toBeCloseTo( 2.5 );
    expect( effects.bloom_soft_knee ).toBeCloseTo( 0.125 );
    expect( effects.bloom_mode ).toBe( "wide" );
    expect( effects.auto_exposure ).toBe( true );
    expect( effects.auto_exposure_bias ).toBeCloseTo( -1.5 );
    expect( effects.auto_exposure_speed ).toBeCloseTo( 3.0 );
    expect( effects.sun_shafts_enabled ).toBe( true );
    expect( effects.sun_shafts_intensity ).toBeCloseTo( 1.25 );
    expect( effects.sun_shafts_density ).toBeCloseTo( 0.5 );
    expect( effects.sun_shafts_decay ).toBeCloseTo( 0.9 );
    expect( effects.sun_shafts_weight ).toBeCloseTo( 0.25 );
    expect( effects.apply_gamma ).toBe( false );
} );


test( "Option clamps out-of-range initial values", () => {
    const effects = new RenderEffects( {
        tonemap_exposure:    0.0,
        bloom_threshold:     -1.0,
        bloom_radius:        0.0,
        bloom_soft_knee:     2.0,
        auto_exposure_speed: 0.0,
        sun_shafts_decay:    -1.0,
    } );

    expect( effects.tonemap_exposure ).toBeCloseTo( 0.01 );
    expect( effects.bloom_threshold ).toBeCloseTo( 0.0 );
    expect( effects.bloom_radius ).toBeCloseTo( 0.1 );
    expect( effects.bloom_soft_knee ).toBeCloseTo( 1.0 );
    expect( effects.auto_exposure_speed ).toBeCloseTo( 0.01 );
    expect( effects.sun_shafts_decay ).toBeCloseTo( 0.0 );
} );


// --- setter → getter ラウンドトリップと clamp ----------------------------

test( "setters round-trip through the matching getters", () => {
    const effects = new RenderEffects();

    effects.setHDRMode( "off" );
    effects.setTonemapMode( "exponential" );
    effects.setTonemapExposure( 1.75 );
    effects.setBloomThreshold( 3.0 );
    effects.setBloomIntensity( 0.75 );
    effects.setBloomRadius( 1.5 );
    effects.setBloomSoftKnee( 0.25 );
    effects.setAutoExposureEnabled( true );
    effects.setAutoExposureBias( 1.25 );
    effects.setAutoExposureSpeed( 2.5 );
    effects.setSunShaftsEnabled( true );
    effects.setSunShaftsIntensity( 0.8 );
    effects.setSunShaftsDensity( 1.5 );
    effects.setSunShaftsDecay( 0.5 );
    effects.setSunShaftsWeight( 0.6 );
    effects.setApplyGamma( false );

    expect( effects.hdr_mode ).toBe( "off" );
    expect( effects.tonemap_mode ).toBe( "exponential" );
    expect( effects.tonemap_exposure ).toBeCloseTo( 1.75 );
    expect( effects.bloom_threshold ).toBeCloseTo( 3.0 );
    expect( effects.bloom_intensity ).toBeCloseTo( 0.75 );
    expect( effects.bloom_radius ).toBeCloseTo( 1.5 );
    expect( effects.bloom_soft_knee ).toBeCloseTo( 0.25 );
    expect( effects.auto_exposure ).toBe( true );
    expect( effects.auto_exposure_bias ).toBeCloseTo( 1.25 );
    expect( effects.auto_exposure_speed ).toBeCloseTo( 2.5 );
    expect( effects.sun_shafts_enabled ).toBe( true );
    expect( effects.sun_shafts_intensity ).toBeCloseTo( 0.8 );
    expect( effects.sun_shafts_density ).toBeCloseTo( 1.5 );
    expect( effects.sun_shafts_decay ).toBeCloseTo( 0.5 );
    expect( effects.sun_shafts_weight ).toBeCloseTo( 0.6 );
    expect( effects.apply_gamma ).toBe( false );
} );


// clamp 域は PostProcessPipeline の同名 setter と同一でなければならない。
test.each( [
    [ "setTonemapExposure",    "tonemap_exposure",     -5.0,  0.01 ],
    [ "setBloomThreshold",     "bloom_threshold",      -5.0,  0.0 ],
    [ "setBloomIntensity",     "bloom_intensity",      -5.0,  0.0 ],
    [ "setBloomRadius",        "bloom_radius",          0.0,  0.1 ],
    [ "setBloomSoftKnee",      "bloom_soft_knee",      -1.0,  0.0 ],
    [ "setBloomSoftKnee",      "bloom_soft_knee",       9.0,  1.0 ],
    [ "setAutoExposureSpeed",  "auto_exposure_speed",  -1.0,  0.01 ],
    [ "setSunShaftsIntensity", "sun_shafts_intensity", -1.0,  0.0 ],
    [ "setSunShaftsDensity",   "sun_shafts_density",   -1.0,  0.0 ],
    [ "setSunShaftsDecay",     "sun_shafts_decay",     -1.0,  0.0 ],
    [ "setSunShaftsDecay",     "sun_shafts_decay",      9.0,  1.0 ],
    [ "setSunShaftsWeight",    "sun_shafts_weight",    -1.0,  0.0 ],
] )( "%s clamps %s", ( setter, getter, input, expected ) => {
    const effects = new RenderEffects();
    effects[setter]( input );
    expect( effects[getter] ).toBeCloseTo( expected );
} );


test( "setAutoExposureRange round-trips an asymmetric range", () => {
    const effects = new RenderEffects();
    effects.setAutoExposureRange( -16.0, 1.0 );
    expect( effects.auto_exposure_range ).toEqual( [ -16.0, 1.0 ] );
} );


test( "auto_exposure_range is read-only and the same array is returned until the range is set again", () => {
    const effects = new RenderEffects();
    const range = effects.auto_exposure_range;
    expect( Object.isFrozen( range ) ).toBe( true );
    expect( () => { range[0] = -9.0; } ).toThrow();
    expect( effects.auto_exposure_range ).toBe( range );
    expect( effects.auto_exposure_range ).toEqual( [ -2.0, 2.0 ] );
    effects.setAutoExposureRange( -3.0, 3.0 );
    expect( range ).toEqual( [ -2.0, 2.0 ] );
    expect( effects.auto_exposure_range ).toEqual( [ -3.0, 3.0 ] );
    expect( Object.isFrozen( effects.auto_exposure_range ) ).toBe( true );
    expect( () => { effects.auto_exposure_range[1] = 9.0; } ).toThrow();
    expect( effects.auto_exposure_range ).toEqual( [ -3.0, 3.0 ] );
} );


test( "Option initialises auto_exposure_range", () => {
    expect( new RenderEffects( { auto_exposure_range: [ -12.0, 5.0 ] } ).auto_exposure_range ).toEqual( [ -12.0, 5.0 ] );
} );


test( "__syncToPipeline writes the current auto-exposure range", () => {
    const effects = new RenderEffects();
    effects.setAutoExposureRange( -14.0, 0.5 );
    const pipeline = createPipelineStub();
    effects.__syncToPipeline( pipeline );
    expect( pipeline.calls.auto_exposure_range ).toEqual( [ -14.0, 0.5 ] );
} );


test( "setAutoExposureHighlightProtection round-trips the flag", () => {
    const effects = new RenderEffects();
    effects.setAutoExposureHighlightProtection( true );
    expect( effects.auto_exposure_highlight_protection ).toBe( true );
} );


test( "Option initialises auto_exposure_highlight_protection", () => {
    const effects = new RenderEffects( { auto_exposure_highlight_protection: true } );
    expect( effects.auto_exposure_highlight_protection ).toBe( true );
} );


test( "__syncToPipeline writes the current highlight protection flag", () => {
    const effects = new RenderEffects();
    effects.setAutoExposureHighlightProtection( true );
    const pipeline = createPipelineStub();
    effects.__syncToPipeline( pipeline );
    expect( pipeline.calls.auto_exposure_highlight_protection ).toBe( true );
} );


test( "setAutoExposureDarkCompensation stores the given ratio", () => {
    const effects = new RenderEffects();
    effects.setAutoExposureDarkCompensation( 0.25 );
    expect( effects.auto_exposure_dark_compensation ).toBe( 0.25 );
} );


test( "Option initialises auto_exposure_dark_compensation", () => {
    const effects = new RenderEffects( { auto_exposure_dark_compensation: 0.3 } );
    expect( effects.auto_exposure_dark_compensation ).toBe( 0.3 );
} );


test( "__syncToPipeline writes the current dark compensation ratio", () => {
    const effects = new RenderEffects();
    effects.setAutoExposureDarkCompensation( 0.4 );
    const pipeline = createPipelineStub();
    effects.__syncToPipeline( pipeline );
    expect( pipeline.calls.auto_exposure_dark_compensation ).toBe( 0.4 );
} );


test( "auto_exposure_bias is not clamped (negative EV is valid)", () => {
    const effects = new RenderEffects();
    effects.setAutoExposureBias( -3.0 );
    expect( effects.auto_exposure_bias ).toBeCloseTo( -3.0 );
} );


// NaN は Math.max / Math.min を素通りしてパイプラインの uniform まで届き、画面全体が壊れる。
const NUMERIC_SETTERS = [
    [ "setTonemapExposure",    "tonemap_exposure" ],
    [ "setBloomThreshold",     "bloom_threshold" ],
    [ "setBloomIntensity",     "bloom_intensity" ],
    [ "setBloomRadius",        "bloom_radius" ],
    [ "setBloomSoftKnee",      "bloom_soft_knee" ],
    [ "setAutoExposureBias",   "auto_exposure_bias" ],
    [ "setAutoExposureSpeed",  "auto_exposure_speed" ],
    [ "setSunShaftsIntensity", "sun_shafts_intensity" ],
    [ "setSunShaftsDensity",   "sun_shafts_density" ],
    [ "setSunShaftsDecay",     "sun_shafts_decay" ],
    [ "setSunShaftsWeight",    "sun_shafts_weight" ],
];

test.each( NUMERIC_SETTERS )( "%s ignores non-finite values and keeps the current value", ( setter, prop ) => {
    const effects = new RenderEffects();
    const before = effects[prop];
    effects[setter]( NaN );
    effects[setter]( Infinity );
    effects[setter]( -Infinity );
    expect( effects[prop] ).toBe( before );
} );

test( "a NaN initial option falls back to the default", () => {
    const effects = new RenderEffects( { tonemap_exposure: NaN, bloom_radius: NaN } );
    expect( effects.tonemap_exposure ).toBe( new RenderEffects().tonemap_exposure );
    expect( effects.bloom_radius ).toBe( new RenderEffects().bloom_radius );
} );


// --- 列挙値の検査 -------------------------------------------------------

const UNKNOWN_MODE_CASES = [
    [ "setHDRMode",     "ultra",    "hdr_mode" ],
    [ "setHDRMode",     undefined,  "hdr_mode" ],
    [ "setTonemapMode", "reinhard", "tonemap_mode" ],
    [ "setTonemapMode", undefined,  "tonemap_mode" ],
    [ "setBloomMode",   "huge",     "bloom_mode" ],
    [ "setBloomMode",   undefined,  "bloom_mode" ],
];

test.each( UNKNOWN_MODE_CASES )( "%s throws on the unknown value %p and keeps the current %s", ( setter, bad, prop ) => {
    const effects = new RenderEffects();
    const before = effects[prop];
    expect( () => effects[setter]( bad ) ).toThrow( String( bad ) );
    expect( effects[prop] ).toBe( before );
} );

test.each( [
    [ "hdr_mode",     "ultra" ],
    [ "tonemap_mode", "reinhard" ],
    [ "bloom_mode",   "huge" ],
] )( "an unknown %s in Option throws from the constructor", ( key, bad ) => {
    expect( () => new RenderEffects( { [key]: bad } ) ).toThrow( bad );
} );

// Viewer は WebGL が要り単体テストで作れないため、Viewer が大気を接続する前に呼ぶ内部の
// 検査を直接確かめる。呼ぶ位置は parameter_ownership_tests.js が確かめる。
test.each( [
    [ "hdr_mode",     "ultra" ],
    [ "tonemap_mode", "reinhard" ],
    [ "bloom_mode",   "huge" ],
] )( "the option check throws on an unknown %s", ( key, bad ) => {
    expect( () => RenderEffects.__checkOptions( { [key]: bad } ) ).toThrow( bad );
} );

test( "the option check accepts missing options", () => {
    expect( () => RenderEffects.__checkOptions( undefined ) ).not.toThrow();
} );

test( "the option check accepts defined modes", () => {
    expect( () => RenderEffects.__checkOptions( {
        hdr_mode:     RenderEffects.HDRMode.ON,
        tonemap_mode: "aces",
        bloom_mode:   RenderEffects.BloomMode.WIDE,
    } ) ).not.toThrow();
} );


// --- HDR パイプラインの要否判定 -----------------------------------------

test( "HDRMode.AUTO follows the atmosphere requirement", () => {
    const effects = new RenderEffects();
    expect( effects.hdr_mode ).toBe( "auto" );
    expect( effects.__isPipelineRequired( true ) ).toBe( true );
    expect( effects.__isPipelineRequired( false ) ).toBe( false );
} );


// 自動露出を有効にするだけで張ると、ブルームと MSAA の費用と絵まで変わってしまう。
test( "HDRMode.AUTO does not build the pipeline for auto-exposure alone", () => {
    const effects = new RenderEffects( { auto_exposure: true } );
    expect( effects.__isPipelineRequired( false ) ).toBe( false );
    expect( effects.__isPipelineRequired( true ) ).toBe( true );
} );


test( "HDRMode.ON builds the pipeline for auto-exposure without an atmosphere", () => {
    const effects = new RenderEffects( { hdr_mode: "on", auto_exposure: true } );
    expect( effects.__isPipelineRequired( false ) ).toBe( true );
} );


test( "HDRMode.OFF keeps the pipeline off even when auto-exposure is enabled", () => {
    const effects = new RenderEffects( { hdr_mode: "off", auto_exposure: true } );
    expect( effects.__isPipelineRequired( true ) ).toBe( false );
} );


test( "HDRMode.ON builds the pipeline without an atmosphere", () => {
    // 「大気なしで HDR だけ使う」構成。AUTO は大気が無いとパイプラインを作らないので ON が要る。
    const effects = new RenderEffects( { hdr_mode: "on" } );
    expect( effects.__isPipelineRequired( false ) ).toBe( true );
    expect( effects.__isPipelineRequired( true ) ).toBe( true );
} );


test( "HDRMode.OFF never builds the pipeline even when the atmosphere asks for it", () => {
    const effects = new RenderEffects( { hdr_mode: "off" } );
    expect( effects.__isPipelineRequired( true ) ).toBe( false );
    expect( effects.__isPipelineRequired( false ) ).toBe( false );
} );


test( "setHDRMode switches the decision at runtime", () => {
    const effects = new RenderEffects();
    expect( effects.__isPipelineRequired( false ) ).toBe( false );
    effects.setHDRMode( RenderEffects.HDRMode.ON );
    expect( effects.__isPipelineRequired( false ) ).toBe( true );
    effects.setHDRMode( RenderEffects.HDRMode.OFF );
    expect( effects.__isPipelineRequired( false ) ).toBe( false );
} );


test( "HDRMode enum values are the documented lowercase strings", () => {
    expect( RenderEffects.HDRMode.AUTO ).toBe( "auto" );
    expect( RenderEffects.HDRMode.ON ).toBe( "on" );
    expect( RenderEffects.HDRMode.OFF ).toBe( "off" );
} );


// --- パイプラインへの同期 -------------------------------------------------

test( "__syncToPipeline writes the defaults to every pipeline knob", () => {
    const pipeline = createPipelineStub();
    new RenderEffects().__syncToPipeline( pipeline );

    // hdr_mode はパイプラインの生成可否を決める値でありパイプラインには渡らない。
    const { hdr_mode, ...expected } = DEFAULTS;
    expect( pipeline.calls ).toEqual( expected );
} );


test( "__syncToPipeline writes the current values, not the initial ones", () => {
    const effects = new RenderEffects();
    effects.setTonemapMode( "exponential" );
    effects.setBloomIntensity( 0.0 );
    effects.setSunShaftsEnabled( true );
    effects.setApplyGamma( false );

    const pipeline = createPipelineStub();
    effects.__syncToPipeline( pipeline );

    expect( pipeline.calls.tonemap_mode ).toBe( "exponential" );
    expect( pipeline.calls.bloom_intensity ).toBeCloseTo( 0.0 );
    expect( pipeline.calls.sun_shafts_enabled ).toBe( true );
    expect( pipeline.calls.apply_gamma ).toBe( false );
} );


// --- 公開した列挙とパイプラインが受ける値 ---------------------------------

// BloomMode は公開 API なので、値の綴りを変えると利用者のコードが壊れる。
// パイプラインが分岐に使う綴りと 1 文字でもずれたら、切り替えが黙って効かなくなる。
describe( "RenderEffects.BloomMode", () => {

    const readSrc = name => fs.readFileSync( path.join( __dirname, "..", "src", name ), "utf8" );

    test( "BloomMode names its values by appearance (COMPACT / WIDE), not by technique", () => {
        expect( Object.keys( RenderEffects.BloomMode ).sort() ).toEqual( [ "COMPACT", "WIDE" ] );
        expect( RenderEffects.BloomMode.COMPACT ).toBe( "compact" );
        expect( RenderEffects.BloomMode.WIDE ).toBe( "wide" );
    } );

    test( "BloomMode values match the spellings PostProcessPipeline branches on", () => {
        const src = readSrc( "PostProcessPipeline.ts" );
        expect( src ).toMatch( /export type BloomMode = "compact" \| "wide";/ );
        expect( src ).toMatch( /this\._bloom_mode === "wide"/ );
    } );

    test( "setBloomMode passes the value unchanged to the pipeline", () => {
        for ( const mode of Object.values( RenderEffects.BloomMode ) ) {
            const effects = new RenderEffects();
            effects.setBloomMode( mode );
            const pipeline = createPipelineStub();
            effects.__syncToPipeline( pipeline );
            expect( pipeline.calls.bloom_mode ).toBe( mode );
        }
    } );

} );
