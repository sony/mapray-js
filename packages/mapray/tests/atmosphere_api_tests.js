import Atmosphere from "../dist/es/Atmosphere";
import * as AtmosphereExposure from "../dist/es/AtmosphereExposure";
import RenderEffects from "../dist/es/RenderEffects";
import Sun from "../dist/es/Sun";
import Moon from "../dist/es/Moon";
import * as ParameterRouting from "../dist/es/ParameterRouting";
import * as AtmosphereLighting from "../dist/es/AtmosphereLighting";
import { AtmosphereLightingMode } from "../dist/es/AtmosphereLighting";
import { withLogger, collectLogs } from "./helpers/logs";


// applyPreset のトーンマップ・月光・円光は大気のパラメータではなく Viewer 側の持ち主
// (RenderEffects / Moon / Sun) へ書き込まれるので、持ち主だけのスタブを接続して観測する
// (スタブで代用する理由は parameter_ownership_tests.js の冒頭を参照)。
function attachRenderEffects( atmosphere ) {
    const viewer = { render_effects: new RenderEffects(), sun: new Sun(), moon: new Moon() };
    ParameterRouting.connect( viewer, [ atmosphere.attach( viewer ) ] );
    return viewer.render_effects;
}


// --- 構築・既定値 -----------------------------------------------------

test( "Atmosphere construction does not throw and requires no GL context", () => {
    expect( () => new Atmosphere() ).not.toThrow();
} );


test( "Atmosphere.parameters holds the Hillaire LUT defaults", () => {
    const atmosphere = new Atmosphere();
    const params = atmosphere.parameters;

    expect( params.g_kr ).toBeCloseTo( 0.0025 );
    expect( params.g_km ).toBeCloseTo( 0.001 );
    expect( params.g_exposure ).toBeCloseTo( -2.0 );
    expect( params.multi_scattering ).toBeCloseTo( 1.0 );
    // 既定値は FILMIC_PHYSICAL プリセット準拠 (quality のみ負荷既定 medium)
    expect( params.exposure_scale ).toBeCloseTo( 1.40 );
    expect( params.mie_g ).toBeCloseTo( 0.80 );
    expect( params.quality ).toBe( "medium" );
    expect( params.atmosphere_height ).toBeCloseTo( 60000.0 );
    expect( params.rayleigh_distribution ).toBeCloseTo( 8000.0 );
    expect( params.mie_distribution ).toBeCloseTo( 1200.0 );
    expect( params.aerial_perspective_blend ).toBeCloseTo( 1.0 );
    expect( params.aerial_perspective_distance ).toBeCloseTo( 278600.0 );
    expect( params.ground_physical_lighting ).toBe( true );
    expect( params.ground_lighting_exposure ).toBeCloseTo( 0.45 );
    expect( params.building_reflectance_limit ).toBeCloseTo( 0.8 );
    expect( params.moon_illuminance ).toBeCloseTo( 0.05 );
    expect( params.aureole_intensity ).toBeCloseTo( 0.3 );
} );


test( "Atmosphere default properties and visibility flags", () => {
    const atmosphere = new Atmosphere();

    expect( atmosphere.ambient ).toBeCloseTo( 1.0 );
    expect( atmosphere.quality ).toBe( "medium" );
    expect( atmosphere.visibility ).toEqual( { sky: true, ground: true } );
    expect( atmosphere.starMask ).toBe( true );
} );


// --- setter → parameters/getter ラウンドトリップ --------------------

test( "setGroundRayleigh updates parameters.g_kr", () => {
    const atmosphere = new Atmosphere();
    atmosphere.setGroundRayleigh( 0.02 );
    expect( atmosphere.parameters.g_kr ).toBeCloseTo( 0.02 );
} );


test( "setGroundMie updates parameters.g_km", () => {
    const atmosphere = new Atmosphere();
    atmosphere.setGroundMie( 0.02 );
    expect( atmosphere.parameters.g_km ).toBeCloseTo( 0.02 );
} );


test( "setGroundExposure updates parameters.g_exposure", () => {
    const atmosphere = new Atmosphere();
    atmosphere.setGroundExposure( -3.0 );
    expect( atmosphere.parameters.g_exposure ).toBeCloseTo( -3.0 );
} );


test( "setMultiScattering updates parameters.multi_scattering", () => {
    const atmosphere = new Atmosphere();
    atmosphere.setMultiScattering( 0.3 );
    expect( atmosphere.parameters.multi_scattering ).toBeCloseTo( 0.3 );
} );




test( "setExposureScale updates parameters.exposure_scale", () => {
    const atmosphere = new Atmosphere();
    atmosphere.setExposureScale( 2.5 );
    expect( atmosphere.parameters.exposure_scale ).toBeCloseTo( 2.5 );
} );


test( "setMieG updates parameters.mie_g", () => {
    const atmosphere = new Atmosphere();
    atmosphere.setMieG( 0.5 );
    expect( atmosphere.parameters.mie_g ).toBeCloseTo( 0.5 );
} );


test( "setAerialPerspectiveBlend updates parameters.aerial_perspective_blend", () => {
    const atmosphere = new Atmosphere();
    atmosphere.setAerialPerspectiveBlend( 0.5 );
    expect( atmosphere.parameters.aerial_perspective_blend ).toBeCloseTo( 0.5 );
} );


test( "setAerialPerspectiveDistance updates parameters.aerial_perspective_distance", () => {
    const atmosphere = new Atmosphere();
    atmosphere.setAerialPerspectiveDistance( 100000.0 );
    expect( atmosphere.parameters.aerial_perspective_distance ).toBeCloseTo( 100000.0 );
} );


test( "setAtmosphereHeight updates parameters.atmosphere_height", () => {
    const atmosphere = new Atmosphere();
    atmosphere.setAtmosphereHeight( 60000.0 );
    expect( atmosphere.parameters.atmosphere_height ).toBeCloseTo( 60000.0 );
} );


test( "setRayleighDistribution updates parameters.rayleigh_distribution", () => {
    const atmosphere = new Atmosphere();
    atmosphere.setRayleighDistribution( 20000.0 );
    expect( atmosphere.parameters.rayleigh_distribution ).toBeCloseTo( 20000.0 );
} );


test( "setMieDistribution updates parameters.mie_distribution", () => {
    const atmosphere = new Atmosphere();
    atmosphere.setMieDistribution( 5000.0 );
    expect( atmosphere.parameters.mie_distribution ).toBeCloseTo( 5000.0 );
} );


test( "setAmbient updates the ambient property", () => {
    const atmosphere = new Atmosphere();
    atmosphere.setAmbient( 1.2 );
    expect( atmosphere.ambient ).toBeCloseTo( 1.2 );
} );


test( "setGroundLightingExposure updates the ground_lighting_exposure property", () => {
    const atmosphere = new Atmosphere();
    atmosphere.setGroundLightingExposure( 0.8 );
    expect( atmosphere.ground_lighting_exposure ).toBeCloseTo( 0.8 );
} );


test( "applyPreset writes the preset tonemap through to Viewer.render_effects", () => {
    const atmosphere = new Atmosphere();
    const render_effects = attachRenderEffects( atmosphere );

    atmosphere.applyPreset( Atmosphere.Preset.ONEIL_CLASSIC );
    expect( render_effects.tonemap_mode ).toBe( "exponential" );

    atmosphere.applyPreset( Atmosphere.Preset.FILMIC_PHYSICAL );
    expect( render_effects.tonemap_mode ).toBe( "aces" );
} );


test( "applyPreset holds the tonemap until the Atmosphere is connected to a Viewer", () => {
    // Viewer 未接続 (init 前) の applyPreset は握りつぶさず保留し、接続時に反映する。
    const atmosphere = new Atmosphere();
    atmosphere.applyPreset( Atmosphere.Preset.ONEIL_CLASSIC );

    const render_effects = attachRenderEffects( atmosphere );
    expect( render_effects.tonemap_mode ).toBe( "exponential" );
} );


// mie_g を tonemap_mode より前に置き、先に適用されたキーが残らないことも見る
test( "applyPreset throws on an unknown tonemap mode before the Atmosphere is connected and holds nothing", () => {
    const atmosphere = new Atmosphere();

    expect( () => atmosphere.applyPreset( { mie_g: 0.5, tonemap_mode: "filmic" } ) ).toThrow( /^unknown tonemap mode: filmic$/ );
    expect( atmosphere.mie_g ).toBe( 0.80 );

    const render_effects = attachRenderEffects( atmosphere );
    expect( render_effects.tonemap_mode ).toBe( "aces" );
} );


test( "applyPreset throws on an unknown tonemap mode on a connected Atmosphere and applies nothing", () => {
    const atmosphere = new Atmosphere();
    const render_effects = attachRenderEffects( atmosphere );

    expect( () => atmosphere.applyPreset( { mie_g: 0.5, tonemap_mode: "filmic" } ) ).toThrow( /^unknown tonemap mode: filmic$/ );
    expect( atmosphere.mie_g ).toBe( 0.80 );
    expect( render_effects.tonemap_mode ).toBe( "aces" );
} );


test( "setGroundPhysicalLighting updates parameters.ground_physical_lighting", () => {
    const atmosphere = new Atmosphere();
    atmosphere.setGroundPhysicalLighting( false );
    expect( atmosphere.parameters.ground_physical_lighting ).toBe( false );
    atmosphere.setGroundPhysicalLighting( true );
    expect( atmosphere.parameters.ground_physical_lighting ).toBe( true );
} );


test( "setQuality updates parameters.quality and the quality property", () => {
    const atmosphere = new Atmosphere();
    atmosphere.setQuality( Atmosphere.Quality.HIGH );
    expect( atmosphere.parameters.quality ).toBe( Atmosphere.Quality.HIGH );
    expect( atmosphere.quality ).toBe( Atmosphere.Quality.HIGH );
} );


test.each( [ "ultra", undefined ] )( "setQuality throws on %p", ( value ) => {
    const atmosphere = new Atmosphere();
    expect( () => atmosphere.setQuality( value ) ).toThrow( "unknown atmosphere quality: " + String( value ) );
} );

test.each( [ "ultra", undefined ] )( "setQuality keeps the current quality when %p is rejected", ( value ) => {
    const atmosphere = new Atmosphere();
    atmosphere.setQuality( Atmosphere.Quality.LOW );
    expect( () => atmosphere.setQuality( value ) ).toThrow();
    expect( [ atmosphere.quality, atmosphere.parameters.quality ] ).toEqual( [ Atmosphere.Quality.LOW, Atmosphere.Quality.LOW ] );
} );


test( "setDefaultLightingMode updates the default_lighting_mode property", () => {
    const atmosphere = new Atmosphere();
    atmosphere.setDefaultLightingMode( AtmosphereLightingMode.PHYSICAL );
    expect( atmosphere.default_lighting_mode ).toBe( AtmosphereLightingMode.PHYSICAL );
} );


// --- 見た目プリセット (applyPreset) -------------------------------------

test( "applyPreset( PHYSICAL_REFERENCE ) applies the Hillaire reference values via public setters", () => {
    const atmosphere = new Atmosphere();
    const render_effects = attachRenderEffects( atmosphere );
    atmosphere.applyPreset( Atmosphere.Preset.PHYSICAL_REFERENCE );

    const params = atmosphere.parameters;
    expect( params.g_kr ).toBeCloseTo( 0.0025 );
    expect( params.g_km ).toBeCloseTo( 0.001 );
    expect( params.g_exposure ).toBeCloseTo( -2.0 );
    expect( params.multi_scattering ).toBeCloseTo( 1.0 );
    expect( params.mie_g ).toBeCloseTo( 0.80 );
    expect( params.aerial_perspective_blend ).toBeCloseTo( 0.6 );
    expect( params.aerial_perspective_distance ).toBeCloseTo( 278600.0 );
    expect( params.ground_lighting_exposure ).toBeCloseTo( 0.4 );
    expect( atmosphere.ambient ).toBeCloseTo( 1.0 );
    expect( params.aureole_intensity ).toBeCloseTo( 1.0 );
    expect( render_effects.tonemap_mode ).toBe( "aces" );
} );


test( "applyPreset( FILMIC_PHYSICAL ) applies the filmic reference values via public setters", () => {
    const atmosphere = new Atmosphere();
    atmosphere.applyPreset( Atmosphere.Preset.FILMIC_PHYSICAL );

    const params = atmosphere.parameters;
    // 乗数 1.0 = 基準参照定数の散乱媒質 (σs^R 0.005802/0.013558/0.0331, σs^M 0.003996)
    expect( params.g_kr ).toBeCloseTo( 0.0025 );
    expect( params.g_km ).toBeCloseTo( 0.001 );
    expect( params.mie_g ).toBeCloseTo( 0.80 );
    expect( params.rayleigh_distribution ).toBeCloseTo( 8000.0 );
    expect( params.mie_distribution ).toBeCloseTo( 1200.0 );
    expect( params.atmosphere_height ).toBeCloseTo( 60000.0 );
    expect( params.multi_scattering ).toBeCloseTo( 1.0 );
    expect( params.aerial_perspective_blend ).toBeCloseTo( 1.0 );
    // ACES 模擬校正 (合成ターゲット + 実レンダ総当たり) で決めた値
    expect( params.exposure_scale ).toBeCloseTo( 1.40 );
    expect( params.ground_lighting_exposure ).toBeCloseTo( 0.45 );
} );


test( "applyPreset( ONEIL_CLASSIC ) applies the classic O'Neil values via public setters", () => {
    const atmosphere = new Atmosphere();
    const render_effects = attachRenderEffects( atmosphere );
    atmosphere.applyPreset( Atmosphere.Preset.ONEIL_CLASSIC );

    const params = atmosphere.parameters;
    expect( params.g_kr ).toBeCloseTo( 0.00475 );
    expect( params.g_km ).toBeCloseTo( 0.0001 );
    expect( params.multi_scattering ).toBeCloseTo( 0.82 );
    expect( params.exposure_scale ).toBeCloseTo( 1.40625 );
    expect( params.mie_g ).toBeCloseTo( 0.0 );
    expect( params.rayleigh_distribution ).toBeCloseTo( 12000.0 );
    expect( params.atmosphere_height ).toBeCloseTo( 160000.0 );
    expect( params.aerial_perspective_blend ).toBeCloseTo( 0.13 );
    expect( params.ground_lighting_exposure ).toBeCloseTo( 0.59 );
    expect( atmosphere.ambient ).toBeCloseTo( 3.63 );
    // O'Neil 描画に月光は無い (夜面の互換)
    expect( params.moon_illuminance ).toBeCloseTo( 0.0 );
    // O'Neil 描画の発色カーブ互換のため 1-exp を維持
    expect( render_effects.tonemap_mode ).toBe( "exponential" );
} );


test( "applyPreset throws for an unknown preset", () => {
    const atmosphere = new Atmosphere();
    expect( () => atmosphere.applyPreset( "not-a-preset" ) ).toThrow();
} );


// --- 数値 setter は渡された値をそのまま保持する ---------------------------
//
// 値域は JSDoc に書くだけで、検査・クランプ・NaN の無視はしない。

const STORE_AS_GIVEN_SETTERS = [
    [ "setGroundRayleigh",            a => a.parameters.g_kr ],
    [ "setGroundMie",                 a => a.parameters.g_km ],
    [ "setGroundExposure",            a => a.parameters.g_exposure ],
    [ "setMultiScattering",           a => a.parameters.multi_scattering ],
    [ "setExposureScale",             a => a.parameters.exposure_scale ],
    [ "setMieG",                      a => a.parameters.mie_g ],
    [ "setAtmosphereHeight",          a => a.parameters.atmosphere_height ],
    [ "setRayleighDistribution",      a => a.parameters.rayleigh_distribution ],
    [ "setMieDistribution",           a => a.parameters.mie_distribution ],
    [ "setAmbient",                   a => a.ambient ],
    [ "setAerialPerspectiveBlend",    a => a.parameters.aerial_perspective_blend ],
    [ "setAerialPerspectiveDistance", a => a.parameters.aerial_perspective_distance ],
    [ "setGroundLightingExposure",    a => a.parameters.ground_lighting_exposure ],
    [ "setBuildingReflectanceLimit",  a => a.parameters.building_reflectance_limit ],
];


const STORED_VALUES = [ -1.0, 0.0, 1.5, 999999.0, Infinity, -Infinity, NaN ];

test.each( STORE_AS_GIVEN_SETTERS.flatMap( ( [ setter, read ] ) => STORED_VALUES.map( value => [ setter, value, read ] ) ) )(
    "%s stores %p as is", ( setter, value, read ) => {
        const atmosphere = new Atmosphere();
        atmosphere[setter]( value );
        // toBe は Object.is で比べるので NaN も同じ値として通る
        expect( read( atmosphere ) ).toBe( value );
    } );


const EXTREME_VALUES = [ Number.MAX_VALUE, -Number.MAX_VALUE ];

const isFloat32Finite = value => Number.isFinite( Math.fround( value ) );

test.each( STORE_AS_GIVEN_SETTERS.flatMap( ( [ setter, read ] ) => EXTREME_VALUES.map( value => [ setter, value, read ] ) ) )(
    "%s stores %p as is", ( setter, value, read ) => {
        const atmosphere = new Atmosphere();
        atmosphere[setter]( value );
        expect( read( atmosphere ) ).toBe( value );
    } );


// --- 描画は保持した値から毎回計算し、計算が壊れる所だけ置き換える ----------------
//
// LUT が使う値は atmosphere_lut_allocation_tests.js、地表の uniform は
// atmosphere_lighting_tests.js が確かめる。

const RENDER_READERS = [
    [ "setGroundExposure",            a => AtmosphereExposure.resolveSceneExposure( a ) ],
    [ "setExposureScale",             a => AtmosphereExposure.resolveSceneExposure( a ) ],
    [ "setMultiScattering",           a => a.getMultiScatteringFactorPhysical() ],
    [ "setMieG",                      a => a.__getMiePhaseG() ],
    [ "setAerialPerspectiveBlend",    a => a.getEffectiveAerialBlend() ],
    [ "setAerialPerspectiveDistance", a => a.__getAerialPerspectiveDistance() ],
];

const BREAKING_VALUES = [ Number.MAX_VALUE, -Number.MAX_VALUE, Infinity, -Infinity, NaN ];

test.each( RENDER_READERS.flatMap( ( [ setter, read ] ) => BREAKING_VALUES.map( value => [ setter, value, read ] ) ) )(
    "%s(%p) leaves the value used for rendering finite as float32", ( setter, value, read ) => {
        const atmosphere = new Atmosphere();
        atmosphere[setter]( value );
        expect( isFloat32Finite( read( atmosphere ) ) ).toBe( true );
    } );

// 想定範囲の外でも計算できる値は、そのまま描いて見た目で分かるようにする。
test.each( [
    [ "setExposureScale",             0.005,  a => AtmosphereExposure.resolveSceneExposure( a ), 0.05 ],
    [ "setMultiScattering",           3.0,    a => a.getMultiScatteringFactorPhysical(),         3.0 ],
    [ "setMieG",                      -0.5,   a => a.__getMiePhaseG(),                           -0.5 ],
    [ "setMieG",                      1.0,    a => a.__getMiePhaseG(),                           1.0 ],
    [ "setAerialPerspectiveDistance", 1000.0, a => a.__getAerialPerspectiveDistance(),           1000.0 ],
    [ "setAerialPerspectiveDistance", -1.0,   a => a.__getAerialPerspectiveDistance(),           -1.0 ],
    [ "setAerialPerspectiveDistance", 1e30,   a => a.__getAerialPerspectiveDistance(),           1e30 ],
] )( "%s(%p) is used for rendering without clamping", ( setter, value, read, expected ) => {
    const atmosphere = new Atmosphere();
    atmosphere[setter]( value );
    expect( read( atmosphere ) ).toBeCloseTo( expected, 12 );
} );

// 置き換えた値は、式が決める値 (符号の境界) か、既定値から計算した値。
test.each( [
    [ "setExposureScale",          Number.MAX_VALUE, a => AtmosphereExposure.resolveSceneExposure( a ), 14.0 ],
    [ "setExposureScale",          -1.0,             a => AtmosphereExposure.resolveSceneExposure( a ), 0.01 ],
    [ "setExposureScale",          NaN,              a => AtmosphereExposure.resolveSceneExposure( a ), 14.0 ],
    [ "setMultiScattering",        -1.0,             a => a.getMultiScatteringFactorPhysical(),         0.0 ],
    [ "setMieG",                   1.5,              a => a.__getMiePhaseG(),                           1.0 ],
    [ "setMieG",                   -1e20,            a => a.__getMiePhaseG(),                           -1.0 ],
    [ "setMieG",                   Infinity,         a => a.__getMiePhaseG(),                           0.8 ],
    [ "setMieG",                   NaN,              a => a.__getMiePhaseG(),                           0.8 ],
    [ "setAerialPerspectiveBlend", 3.0,              a => a.getEffectiveAerialBlend(),                  1.0 ],
] )( "%s(%p) is replaced by the nearest value rendering can compute", ( setter, value, read, expected ) => {
    const atmosphere = new Atmosphere();
    atmosphere[setter]( value );
    expect( read( atmosphere ) ).toBeCloseTo( expected, 12 );
} );


test.each( [
    [ [ [ "setGroundExposure", 1e30 ], [ "setExposureScale", 1e30 ], [ "setExposureScale", 1.0 ] ] ],
    [ [ [ "setExposureScale", 1e30 ], [ "setGroundExposure", 1e30 ], [ "setExposureScale", 1.0 ] ] ],
] )( "the scene exposure is computed from the final stored values after %j", calls => {
    const atmosphere = new Atmosphere();
    for ( const [ setter, value ] of calls ) atmosphere[setter]( value );
    expect( AtmosphereExposure.resolveSceneExposure( atmosphere ) ).toBe( 10.0 * ( 1e30 / 2.0 ) );
} );


// --- 置き換えたら Viewer へ invalid_value の warning を 1 回出す --------------

function attachLogger( atmosphere ) {
    const viewer = withLogger();
    atmosphere.attach( viewer );
    return collectLogs( viewer );
}

test.each( [
    [ "setExposureScale",             Number.MAX_VALUE, a => AtmosphereExposure.resolveSceneExposure( a ), "Atmosphere scene exposure" ],
    [ "setGroundExposure",            NaN,              a => AtmosphereExposure.resolveSceneExposure( a ), "Atmosphere scene exposure" ],
    [ "setExposureScale",             -1.0,             a => AtmosphereExposure.resolveSceneExposure( a ), "Atmosphere scene exposure" ],
    [ "setMultiScattering",           -1.0,             a => a.getMultiScatteringFactorPhysical(),         "Atmosphere.setMultiScattering()" ],
    [ "setMieG",                      2.0,              a => a.__getMiePhaseG(),                           "Atmosphere.setMieG()" ],
    [ "setAerialPerspectiveBlend",    3.0,              a => a.getEffectiveAerialBlend(),                  "Atmosphere.setAerialPerspectiveBlend()" ],
    [ "setAerialPerspectiveDistance", Infinity,         a => a.__getAerialPerspectiveDistance(),           "Atmosphere.setAerialPerspectiveDistance()" ],
] )( "%s(%p) logs one invalid_value warning targeting the atmosphere", ( setter, value, read, feature ) => {
    const atmosphere = new Atmosphere();
    const logs = attachLogger( atmosphere );
    atmosphere[setter]( value );
    read( atmosphere );
    expect( logs.map( item => [ item.code, item.level, item.source, item.feature, item.target ] ) )
        .toEqual( [ [ "invalid_value", "warning", "rendering", feature, atmosphere ] ] );
} );

test( "the warning names the value and the replacement", () => {
    const atmosphere = new Atmosphere();
    const logs = attachLogger( atmosphere );
    atmosphere.setMieG( 2.0 );
    atmosphere.__getMiePhaseG();
    expect( logs[0].message ).toBe( "the Mie phase g is 2, which rendering cannot compute; 1 is used instead" );
} );

test( "a value that stays broken is logged once over many frames", () => {
    const atmosphere = new Atmosphere();
    const logs = attachLogger( atmosphere );
    atmosphere.setExposureScale( Number.MAX_VALUE );
    for ( let frame = 0; frame < 5; ++frame ) AtmosphereExposure.resolveSceneExposure( atmosphere );
    expect( logs.length ).toBe( 1 );
} );

test( "a value that breaks again after it was fixed is logged again", () => {
    const atmosphere = new Atmosphere();
    const logs = attachLogger( atmosphere );
    atmosphere.setExposureScale( Number.MAX_VALUE );
    AtmosphereExposure.resolveSceneExposure( atmosphere );
    atmosphere.setExposureScale( 1.0 );
    AtmosphereExposure.resolveSceneExposure( atmosphere );
    atmosphere.setExposureScale( -Number.MAX_VALUE );
    AtmosphereExposure.resolveSceneExposure( atmosphere );
    expect( logs.length ).toBe( 2 );
} );

test( "an invalid aerial perspective blend logs again after returning to zero", () => {
    const atmosphere = new Atmosphere();
    const logs = attachLogger( atmosphere );
    atmosphere.setAerialPerspectiveBlend( 3.0 );
    expect( atmosphere.getEffectiveAerialBlend() ).toBe( 1.0 );
    expect( logs ).toHaveLength( 1 );

    atmosphere.setAerialPerspectiveBlend( 0.0 );
    expect( atmosphere.getEffectiveAerialBlend() ).toBe( 0.0 );
    expect( logs ).toHaveLength( 1 );

    atmosphere.setAerialPerspectiveBlend( 3.0 );
    expect( atmosphere.getEffectiveAerialBlend() ).toBe( 1.0 );
    expect( logs.map( item => [ item.code, item.level, item.feature ] ) ).toEqual( [
        [ "invalid_value", "warning", "Atmosphere.setAerialPerspectiveBlend()" ],
        [ "invalid_value", "warning", "Atmosphere.setAerialPerspectiveBlend()" ],
    ] );
} );

test( "a value fixed only by another setter is not logged again until it breaks again", () => {
    const atmosphere = new Atmosphere();
    const logs = attachLogger( atmosphere );
    atmosphere.setGroundExposure( 1e30 );
    atmosphere.setExposureScale( 1e30 );
    AtmosphereExposure.resolveSceneExposure( atmosphere );
    atmosphere.setExposureScale( 1.0 );
    AtmosphereExposure.resolveSceneExposure( atmosphere );
    AtmosphereExposure.resolveSceneExposure( atmosphere );
    expect( logs.length ).toBe( 1 );
} );

test( "values that rendering can compute are not logged", () => {
    const atmosphere = new Atmosphere();
    const logs = attachLogger( atmosphere );
    atmosphere.setMieG( -0.5 );
    atmosphere.setMultiScattering( 3.0 );
    atmosphere.setAerialPerspectiveDistance( 1000.0 );
    for ( const [ , read ] of RENDER_READERS ) read( atmosphere );
    expect( logs ).toEqual( [] );
} );

test( "a broken value is replaced without a log while the atmosphere is not attached, and logged after it is", () => {
    const atmosphere = new Atmosphere();
    atmosphere.setMieG( 2.0 );
    expect( atmosphere.__getMiePhaseG() ).toBe( 1.0 );
    const logs = attachLogger( atmosphere );
    atmosphere.__getMiePhaseG();
    expect( logs.length ).toBe( 1 );
} );


test( "no preset changes the building reflectance limit", () => {
    // 上限はデータの欠陥を補う値で見た目ではないので、プリセットを切り替えても残る。
    const atmosphere = new Atmosphere();
    atmosphere.setBuildingReflectanceLimit( 0.65 );
    for ( const name of Object.values( Atmosphere.Preset ) ) {
        atmosphere.applyPreset( name );
        expect( [ name, atmosphere.building_reflectance_limit ] ).toEqual( [ name, 0.65 ] );
    }
} );


// --- 可視性 -------------------------------------------------------------

test( "setSkyVisibility updates visibility.sky", () => {
    const atmosphere = new Atmosphere();
    atmosphere.setSkyVisibility( false );
    expect( atmosphere.visibility.sky ).toBe( false );
    atmosphere.setSkyVisibility( true );
    expect( atmosphere.visibility.sky ).toBe( true );
} );


test( "setGroundVisibility updates visibility.ground", () => {
    const atmosphere = new Atmosphere();
    atmosphere.setGroundVisibility( false );
    expect( atmosphere.visibility.ground ).toBe( false );
    atmosphere.setGroundVisibility( true );
    expect( atmosphere.visibility.ground ).toBe( true );
} );


test( "hiding both the sky and the ground turns the environment off", () => {
    // この 2 つを隠すと大気が OFF になる (SceneLoader の environment.atmosphere.enable も同じ)。
    const atmosphere = new Atmosphere();
    atmosphere.setSkyVisibility( false );
    expect( atmosphere.environment_enabled ).toBe( true );
    atmosphere.setGroundVisibility( false );
    expect( atmosphere.environment_enabled ).toBe( false );

    const reversed = new Atmosphere();
    reversed.setGroundVisibility( false );
    expect( reversed.environment_enabled ).toBe( true );
    reversed.setSkyVisibility( false );
    expect( reversed.environment_enabled ).toBe( false );
} );


test( "showing the sky or the ground turns the environment back on", () => {
    for ( const show of [ "setSkyVisibility", "setGroundVisibility" ] ) {
        const atmosphere = new Atmosphere();
        atmosphere.setSkyVisibility( false );
        atmosphere.setGroundVisibility( false );
        atmosphere[show]( true );
        expect( atmosphere.environment_enabled ).toBe( true );
    }

    const explicit = new Atmosphere();
    explicit.setEnvironmentEnabled( false );
    explicit.setSkyVisibility( true );
    expect( explicit.environment_enabled ).toBe( true );
} );


test( "setEnvironmentEnabled after the visibility setters wins", () => {
    const atmosphere = new Atmosphere();
    atmosphere.setSkyVisibility( false );
    atmosphere.setGroundVisibility( false );
    atmosphere.setEnvironmentEnabled( true );
    expect( atmosphere.environment_enabled ).toBe( true );

    atmosphere.setSkyVisibility( true );
    atmosphere.setEnvironmentEnabled( false );
    expect( atmosphere.environment_enabled ).toBe( false );
} );


test( "setStarMask updates starMask", () => {
    const atmosphere = new Atmosphere();
    atmosphere.setStarMask( false );
    expect( atmosphere.starMask ).toBe( false );
    atmosphere.setStarMask( true );
    expect( atmosphere.starMask ).toBe( true );
} );


test( "setEnvironmentEnabled updates the environment_enabled property", () => {
    const atmosphere = new Atmosphere();
    atmosphere.setEnvironmentEnabled( false );
    expect( atmosphere.environment_enabled ).toBe( false );
    atmosphere.setEnvironmentEnabled( true );
    expect( atmosphere.environment_enabled ).toBe( true );
} );


// --- is* 複合ゲッター ---------------------------------------------------

test( "isAerialPerspectiveEnabled returns true under default (medium quality, blend>0)", () => {
    const atmosphere = new Atmosphere();
    expect( atmosphere.isAerialPerspectiveEnabled() ).toBe( true );
} );

test( "isAerialPerspectiveEnabled returns false when environment is disabled", () => {
    const atmosphere = new Atmosphere();
    atmosphere.setEnvironmentEnabled( false );
    expect( atmosphere.isAerialPerspectiveEnabled() ).toBe( false );
} );

test( "isAerialPerspectiveEnabled returns false when quality is low", () => {
    const atmosphere = new Atmosphere();
    atmosphere.setQuality( "low" );
    expect( atmosphere.isAerialPerspectiveEnabled() ).toBe( false );
} );

test( "isAerialPerspectiveEnabled returns false when quality is minimal", () => {
    const atmosphere = new Atmosphere();
    atmosphere.setQuality( "minimal" );
    expect( atmosphere.isAerialPerspectiveEnabled() ).toBe( false );
} );

test( "isAerialPerspectiveEnabled returns false when aerial_perspective_blend is 0", () => {
    const atmosphere = new Atmosphere();
    atmosphere.setAerialPerspectiveBlend( 0.0 );
    expect( atmosphere.isAerialPerspectiveEnabled() ).toBe( false );
} );

test( "aerial_perspective_blend keeps the configured value regardless of the effective state", () => {
    const atmosphere = new Atmosphere();
    atmosphere.setAerialPerspectiveBlend( 0.7 );
    expect( atmosphere.aerial_perspective_blend ).toBeCloseTo( 0.7 );
    atmosphere.setEnvironmentEnabled( false );
    expect( atmosphere.aerial_perspective_blend ).toBeCloseTo( 0.7 );
} );

test( "getEffectiveAerialBlend returns the configured blend when AP is enabled", () => {
    const atmosphere = new Atmosphere();
    atmosphere.setAerialPerspectiveBlend( 0.7 );
    expect( atmosphere.getEffectiveAerialBlend() ).toBeCloseTo( 0.7 );
} );

test( "getEffectiveAerialBlend returns 0 when AP is disabled", () => {
    const atmosphere = new Atmosphere();
    atmosphere.setAerialPerspectiveBlend( 0.7 );
    atmosphere.setEnvironmentEnabled( false );
    expect( atmosphere.getEffectiveAerialBlend() ).toBe( 0.0 );
} );

test( "isGroundPhysicalLightingEnabled returns true under defaults", () => {
    const atmosphere = new Atmosphere();
    expect( atmosphere.isGroundPhysicalLightingEnabled() ).toBe( true );
} );

test( "isGroundPhysicalLightingEnabled returns false when environment is disabled", () => {
    const atmosphere = new Atmosphere();
    atmosphere.setEnvironmentEnabled( false );
    expect( atmosphere.isGroundPhysicalLightingEnabled() ).toBe( false );
} );

test( "isGroundPhysicalLightingEnabled returns false when quality is minimal", () => {
    const atmosphere = new Atmosphere();
    atmosphere.setQuality( "minimal" );
    expect( atmosphere.isGroundPhysicalLightingEnabled() ).toBe( false );
} );

test( "isGroundPhysicalLightingEnabled returns false when setGroundPhysicalLighting(false)", () => {
    const atmosphere = new Atmosphere();
    atmosphere.setGroundPhysicalLighting( false );
    expect( atmosphere.isGroundPhysicalLightingEnabled() ).toBe( false );
} );

test( "isGroundPhysicalLightingEnabled returns false when the ground is hidden", () => {
    const atmosphere = new Atmosphere();
    atmosphere.setGroundVisibility( false );
    expect( atmosphere.isGroundPhysicalLightingEnabled() ).toBe( false );
} );

test( "isGroundPhysicalLightingEnabled stays true when only the sky is hidden", () => {
    const atmosphere = new Atmosphere();
    atmosphere.setSkyVisibility( false );
    expect( atmosphere.isGroundPhysicalLightingEnabled() ).toBe( true );
} );


// --- プリセット表と既定値の構造的な突き合わせ -----------------------------
//
// 上の個別プリセットのテストは値を手書きしていて、表のフィールドを網羅しない。
// ここでは PRESETS を正として、全プリセット × 全フィールドを機械的に照合する。

// PresetValues は Atmosphere.Parameters とは別の型で、setter/property と同じ
// 語彙 (ground_rayleigh 等) を使う。g_kr 等へ改名された3フィールドだけ parameters
// 側のフィールド名へ対応付け、残りは同名で読み出す。tonemap_mode だけは大気の
// パラメータではなく write-through 先 (Viewer.render_effects) から読む。
const PRESET_VALUE_TO_PARAMETER_FIELD = {
    ground_rayleigh: "g_kr",
    ground_mie: "g_km",
    ground_exposure: "g_exposure",
};

function readPresetField( atmosphere, field ) {
    if ( field === "tonemap_mode" ) {
        return atmosphere._viewer.render_effects.tonemap_mode;
    }
    const parameter_field = PRESET_VALUE_TO_PARAMETER_FIELD[field] ?? field;
    return atmosphere.parameters[parameter_field];
}


test( "PRESETS covers every Preset enum member", () => {
    const preset_names = Object.values( Atmosphere.Preset );
    expect( preset_names.length ).toBeGreaterThan( 0 );
    for ( const name of preset_names ) {
        expect( Atmosphere.PRESETS[name] ).toBeDefined();
    }
} );


test( "every PRESETS field is a known PresetValues field", () => {
    // PresetValues は setter/property と同じ語彙を持つ別の型 (Parameters の
    // 部分集合ではない)。ここに列挙した以外のフィールドが紛れ込んだら (typo 等) 落ちる。
    const known_fields = new Set( [
        "ground_rayleigh", "ground_mie", "ground_exposure",
        "multi_scattering", "exposure_scale", "mie_g",
        "rayleigh_distribution", "mie_distribution", "atmosphere_height",
        "ambient", "aerial_perspective_blend", "aerial_perspective_distance",
        "ground_lighting_exposure", "aureole_intensity", "moon_illuminance",
        "tonemap_mode",
    ] );
    const unknown = [];
    for ( const [ name, values ] of Object.entries( Atmosphere.PRESETS ) ) {
        for ( const field of Object.keys( values ) ) {
            if ( !known_fields.has( field ) ) {
                unknown.push( `${name}.${field}` );
            }
        }
    }
    expect( unknown ).toEqual( [] );
} );


test( "no preset carries a quality (quality is a separate axis)", () => {
    for ( const [ name, values ] of Object.entries( Atmosphere.PRESETS ) ) {
        expect( [ name, "quality" in values ] ).toEqual( [ name, false ] );
    }
} );


test.each( Object.keys( Atmosphere.PRESETS ) )(
    "applyPreset( %s ) applies every field of the PRESETS table",
    preset => {
        const atmosphere = new Atmosphere();
        attachRenderEffects( atmosphere );
        atmosphere.applyPreset( preset );

        for ( const [ field, expected ] of Object.entries( Atmosphere.PRESETS[preset] ) ) {
            const actual = readPresetField( atmosphere, field );
            if ( typeof expected === "number" ) {
                expect( actual ).toBeCloseTo( expected );
            }
            else {
                expect( actual ).toBe( expected );
            }
        }
    }
);


test( "constructor defaults equal the FILMIC_PHYSICAL preset", () => {
    // 既定値は FILMIC_PHYSICAL 準拠。片方だけ変えたときにここで検出する。
    const atmosphere = new Atmosphere();
    const filmic = Atmosphere.PRESETS[Atmosphere.Preset.FILMIC_PHYSICAL];

    for ( const [ field, expected ] of Object.entries( filmic ) ) {
        // tonemap_mode は Atmosphere ではなく RenderEffects の既定値なので個別に照合する。
        if ( field === "tonemap_mode" ) continue;
        const actual = readPresetField( atmosphere, field );
        if ( typeof expected === "number" ) {
            expect( actual ).toBeCloseTo( expected );
        }
        else {
            expect( actual ).toBe( expected );
        }
    }
    // 品質はプリセットに含まれない独立軸。既定は負荷既定の medium。
    expect( atmosphere.quality ).toBe( "medium" );
    expect( new RenderEffects().tonemap_mode ).toBe( filmic.tonemap_mode );
} );


// --- computeSceneExposure --------------------------------------------------

test( "computeSceneExposure combines SCENE_BASE_EXPOSURE, |g_exposure|/2 and exposure_scale", () => {
    const value = AtmosphereExposure.computeSceneExposure( { g_exposure: -2.0, exposure_scale: 0.85 } );
    expect( value ).toBeCloseTo( Atmosphere.SCENE_BASE_EXPOSURE * 1.0 * 0.85 );
} );

test( "computeSceneExposure treats g_exposure sign as irrelevant", () => {
    const negative = AtmosphereExposure.computeSceneExposure( { g_exposure: -3.0, exposure_scale: 1.0 } );
    const positive = AtmosphereExposure.computeSceneExposure( { g_exposure:  3.0, exposure_scale: 1.0 } );
    expect( negative ).toBeCloseTo( positive );
} );

test( "computeSceneExposure clamps to a minimum of 0.01", () => {
    expect( AtmosphereExposure.computeSceneExposure( { g_exposure: 0.0, exposure_scale: 1.0 } ) ).toBeCloseTo( 0.01 );
} );


// --- isEnvironmentActive / isAtmosphereLightingEnabled ---------------------
//
// Atmosphere が返すのは「環境シェーダーが動く状態か」という素の状態だけで、
// 品質を混ぜた描画方針 (メッシュの大気ライティング) は material 層が組み立てる。

test( "isEnvironmentActive is true under defaults and follows setEnvironmentEnabled", () => {
    const atmosphere = new Atmosphere();
    expect( atmosphere.isEnvironmentActive() ).toBe( true );
    atmosphere.setEnvironmentEnabled( false );
    expect( atmosphere.isEnvironmentActive() ).toBe( false );
} );

test( "isEnvironmentActive ignores the quality preset", () => {
    const atmosphere = new Atmosphere();
    atmosphere.setQuality( "minimal" );
    expect( atmosphere.isEnvironmentActive() ).toBe( true );
} );

test( "isAtmosphereLightingEnabled is true under defaults", () => {
    expect( AtmosphereLighting.isAtmosphereLightingEnabled( new Atmosphere() ) ).toBe( true );
} );

test( "isAtmosphereLightingEnabled is false without an atmosphere", () => {
    expect( AtmosphereLighting.isAtmosphereLightingEnabled( undefined ) ).toBe( false );
} );

test( "isAtmosphereLightingEnabled is false when the environment shader is disabled", () => {
    const atmosphere = new Atmosphere();
    atmosphere.setEnvironmentEnabled( false );
    expect( AtmosphereLighting.isAtmosphereLightingEnabled( atmosphere ) ).toBe( false );
} );

test( "isAtmosphereLightingEnabled is false when the quality preset is minimal", () => {
    const atmosphere = new Atmosphere();
    atmosphere.setQuality( "minimal" );
    expect( AtmosphereLighting.isAtmosphereLightingEnabled( atmosphere ) ).toBe( false );
} );


// --- HDR パイプラインが張られないフレームのメッシュ ---------------------------
//
// 地表・B3D・点群の大気ライティングはトーンマップ前の物理値を書く。hdr_mode OFF で
// キャンバスへ直接描くときは、大気なしと同じ固定ライティングに戻す (水面は除く)。

test( "hdr_mode OFF turns mesh lighting, ground physical lighting and mesh AP off", () => {
    const atmosphere = new Atmosphere();
    const render_effects = attachRenderEffects( atmosphere );
    expect( atmosphere.isHDRPipelineActive() ).toBe( true );
    expect( AtmosphereLighting.isAtmosphereLightingEnabled( atmosphere ) ).toBe( true );
    expect( atmosphere.isGroundPhysicalLightingEnabled() ).toBe( true );
    expect( atmosphere.isAerialPerspectiveSampled() ).toBe( true );

    render_effects.setHDRMode( RenderEffects.HDRMode.OFF );
    expect( atmosphere.isHDRPipelineActive() ).toBe( false );
    expect( AtmosphereLighting.isAtmosphereLightingEnabled( atmosphere ) ).toBe( false );
    expect( atmosphere.isGroundPhysicalLightingEnabled() ).toBe( false );
    // 誰も引かないので AP を焼かない。空気遠近の設定そのものは有効のまま。
    expect( atmosphere.isAerialPerspectiveSampled() ).toBe( false );
    expect( atmosphere.isAerialPerspectiveEnabled() ).toBe( true );
} );

test( "hdr_mode OFF keeps the AP LUT for a viewer that draws water", () => {
    const atmosphere = new Atmosphere();
    const render_effects = attachRenderEffects( atmosphere );
    render_effects.setHDRMode( RenderEffects.HDRMode.OFF );
    atmosphere._viewer.has_water_material = true;
    expect( atmosphere.isAerialPerspectiveSampled() ).toBe( true );
    expect( AtmosphereLighting.isAtmosphereLightingEnabled( atmosphere ) ).toBe( false );
} );

test( "hdr_mode ON does not bring mesh lighting back at minimal quality", () => {
    const atmosphere = new Atmosphere();
    const render_effects = attachRenderEffects( atmosphere );
    render_effects.setHDRMode( RenderEffects.HDRMode.ON );
    atmosphere.setQuality( "minimal" );
    expect( atmosphere.isHDRPipelineActive() ).toBe( true );
    expect( AtmosphereLighting.isAtmosphereLightingEnabled( atmosphere ) ).toBe( false );
    expect( atmosphere.isGroundPhysicalLightingEnabled() ).toBe( false );
} );


// --- setter ⇄ property のラウンドトリップ -----------------------------------
//
// 値の読み出しは snake_case property、変更は setXxx() で対にする。
// 対になっていない (= 書いた値が読めない) 組み合わせが無いことを機械的に確認する。

// [ setter, property, parameters のフィールド名, 検証に使う値 ]
const SETTER_PROPERTY_PAIRS = [
    [ "setGroundRayleigh",            "ground_rayleigh",             "g_kr",                        0.0031 ],
    [ "setGroundMie",                 "ground_mie",                  "g_km",                        0.0021 ],
    [ "setGroundExposure",            "ground_exposure",             "g_exposure",                  -2.5 ],
    [ "setMultiScattering",           "multi_scattering",            "multi_scattering",            0.42 ],
    [ "setExposureScale",             "exposure_scale",              "exposure_scale",              0.66 ],
    [ "setMieG",                      "mie_g",                       "mie_g",                       0.33 ],
    [ "setAtmosphereHeight",          "atmosphere_height",           "atmosphere_height",           123000.0 ],
    [ "setRayleighDistribution",      "rayleigh_distribution",       "rayleigh_distribution",       9500.0 ],
    [ "setMieDistribution",           "mie_distribution",            "mie_distribution",            2400.0 ],
    [ "setAerialPerspectiveBlend",    "aerial_perspective_blend",    "aerial_perspective_blend",    0.44 ],
    [ "setAerialPerspectiveDistance", "aerial_perspective_distance", "aerial_perspective_distance", 190000.0 ],
    [ "setAmbient",                   "ambient",                     "ambient",                     0.77 ],
    [ "setGroundLightingExposure",    "ground_lighting_exposure",    "ground_lighting_exposure",    0.62 ],
    [ "setBuildingReflectanceLimit",  "building_reflectance_limit",  "building_reflectance_limit",  0.7 ],
    [ "setGroundPhysicalLighting",    "ground_physical_lighting",    "ground_physical_lighting",    false ],
    [ "setQuality",                   "quality",                     "quality",                     "low" ],
];

test.each( SETTER_PROPERTY_PAIRS )( "%s round-trips through the %s property", ( setter, property, field, value ) => {
    const atmosphere = new Atmosphere();
    atmosphere[setter]( value );
    expect( atmosphere[property] ).toBe( value );
    expect( atmosphere.parameters[field] ).toBe( value );
} );


test( "the length setters keep metres verbatim (no unit conversion on the public API)", () => {
    const atmosphere = new Atmosphere();
    atmosphere.setAtmosphereHeight( 60000 );
    atmosphere.setRayleighDistribution( 8000 );
    atmosphere.setMieDistribution( 1200 );
    expect( atmosphere.parameters.atmosphere_height ).toBe( 60000 );
    expect( atmosphere.parameters.rayleigh_distribution ).toBe( 8000 );
    expect( atmosphere.parameters.mie_distribution ).toBe( 1200 );
} );


// --- applyPreset( PresetValues ) -------------------------------------------

test( "applyPreset( values ) applies only the fields that are present", () => {
    const atmosphere = new Atmosphere();
    const before_mie_g = atmosphere.mie_g;

    atmosphere.applyPreset( { ambient: 0.25, atmosphere_height: 90000.0 } );

    expect( atmosphere.ambient ).toBeCloseTo( 0.25 );
    expect( atmosphere.atmosphere_height ).toBe( 90000.0 );
    expect( atmosphere.mie_g ).toBe( before_mie_g );
} );


test( "applyPreset( values ) stores the values as the individual setters do", () => {
    const atmosphere = new Atmosphere();

    atmosphere.applyPreset( { mie_g: 5.0, aerial_perspective_distance: 100.0 } );
    expect( atmosphere.mie_g ).toBe( 5.0 );
    expect( atmosphere.aerial_perspective_distance ).toBe( 100.0 );

    atmosphere.applyPreset( { exposure_scale: NaN } );
    expect( atmosphere.exposure_scale ).toBeNaN();
} );


test( "applyPreset( values ) writes a tonemap through and leaves it alone when omitted", () => {
    const atmosphere = new Atmosphere();
    const render_effects = attachRenderEffects( atmosphere );

    atmosphere.applyPreset( { tonemap_mode: "exponential" } );
    expect( render_effects.tonemap_mode ).toBe( "exponential" );

    atmosphere.applyPreset( { ambient: 0.5 } );
    expect( render_effects.tonemap_mode ).toBe( "exponential" );
} );


test( "applyPreset( {} ) changes nothing", () => {
    const atmosphere = new Atmosphere();
    const before = { ...atmosphere.parameters };
    atmosphere.applyPreset( {} );
    expect( { ...atmosphere.parameters } ).toEqual( before );
} );


// --- quality は見た目プリセットと独立 ---------------------------------------

test.each( Object.keys( Atmosphere.PRESETS ) )( "applyPreset( %s ) leaves the quality untouched", preset => {
    const atmosphere = new Atmosphere();
    attachRenderEffects( atmosphere );
    atmosphere.setQuality( Atmosphere.Quality.LOW );

    atmosphere.applyPreset( preset );

    expect( atmosphere.quality ).toBe( Atmosphere.Quality.LOW );
} );


test( "applyPreset( values ) ignores a quality field (quality is set only by setQuality)", () => {
    const atmosphere = new Atmosphere();
    atmosphere.setQuality( Atmosphere.Quality.HIGH );

    atmosphere.applyPreset( { quality: Atmosphere.Quality.MINIMAL, ambient: 0.25 } );

    expect( atmosphere.quality ).toBe( Atmosphere.Quality.HIGH );
    expect( atmosphere.ambient ).toBeCloseTo( 0.25 );
} );


test( "PRESETS is frozen, table and entries alike", () => {
    expect( Object.isFrozen( Atmosphere.PRESETS ) ).toBe( true );
    for ( const values of Object.values( Atmosphere.PRESETS ) ) {
        expect( Object.isFrozen( values ) ).toBe( true );
    }
} );


// --- 大気ライティングモードの全体デフォルト ---------------------------------

test( "setDefaultLightingMode accepts every mode except INHERIT", () => {
    const atmosphere = new Atmosphere();
    for ( const mode of [ AtmosphereLightingMode.AUTO, AtmosphereLightingMode.PHYSICAL,
                          AtmosphereLightingMode.SIMPLE, AtmosphereLightingMode.OFF ] ) {
        atmosphere.setDefaultLightingMode( mode );
        expect( atmosphere.default_lighting_mode ).toBe( mode );
    }
} );


test( "setDefaultLightingMode rejects INHERIT (the global default has nothing to inherit from)", () => {
    const atmosphere = new Atmosphere();
    expect( () => atmosphere.setDefaultLightingMode( AtmosphereLightingMode.INHERIT ) ).toThrow();
    expect( atmosphere.default_lighting_mode ).toBe( AtmosphereLightingMode.AUTO );
} );


test.each( [ "bright", undefined ] )( "setDefaultLightingMode throws on %p", ( value ) => {
    const atmosphere = new Atmosphere();
    expect( () => atmosphere.setDefaultLightingMode( value ) ).toThrow( String( value ) );
} );

test.each( [ "bright", undefined ] )( "setDefaultLightingMode keeps the current mode when %p is rejected", ( value ) => {
    const atmosphere = new Atmosphere();
    atmosphere.setDefaultLightingMode( AtmosphereLightingMode.SIMPLE );
    expect( () => atmosphere.setDefaultLightingMode( value ) ).toThrow();
    expect( atmosphere.default_lighting_mode ).toBe( AtmosphereLightingMode.SIMPLE );
} );
