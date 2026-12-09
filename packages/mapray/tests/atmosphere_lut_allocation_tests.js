// AtmosphereLUT の fp16 FBO 確保タイミングをスタブ GL 上で検証する。
//
// LUT はすべて RGBA16F。環境シェーダー OFF では 1 枚も焼かれず、品質 minimal/low
// では空気遠近アトラスが焼かれない。init 時に一括確保すると、その構成で一度も
// 読まれない fp16 テクスチャが常駐する。確保は「焼く直前」にだけ起きること、
// 未確保の LUT のテクスチャ取得が null を返すことを確かめる。
import { withLogger, collectLogs } from "./helpers/logs";
import { createGLStub, StubTexture, StubRenderbuffer, StubFramebuffer } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub } from "./mocks/glenv-stub.js";

global.WebGLTexture      = StubTexture;
global.WebGLRenderbuffer = StubRenderbuffer;
global.WebGLFramebuffer  = StubFramebuffer;

import AtmosphereLUT from "../dist/es/AtmosphereLUT";
import Moon from "../dist/es/Moon";
import Atmosphere from "../dist/es/Atmosphere";


/** 単位行列 (カメラは地心。高度は _syncAerialProfile の地上プロファイル側) */
function groundViewToGocs() {
    const m = new Float64Array( 16 );
    m[0] = m[5] = m[10] = m[15] = 1.0;
    m[12] = 6378137.0;  // GOCS(m): 地表高度のカメラ
    return m;
}


/** 月光の無い月 (Viewer は月を必ず持つ) */
function darkMoon()
{
    const moon = new Moon();
    moon.setIlluminance( 0.0 );
    return moon;
}


/**
 * @param atmosphere  Viewer に載せる大気スタブ。省略すると大気なし
 *                    (= 空気遠近は生成されない構成)
 */
function createLUT( atmosphere ) {
    const stub = createGLStub();
    const viewer = {
        glenv: createGLEnvStub( stub ),
        performance_monitor: { enabled: false, gpu: { begin: () => false, end: () => {} } },
        debug_stats: undefined,
        sun: { sun_direction: [0.0, 0.0, 1.0] },
        moon: darkMoon(),
        atmosphere,
    };
    const lut = new AtmosphereLUT( viewer );
    return { stub, lut, viewer };
}


/** 大気スタブ (LUT が読むフィールドだけを持つ)。既定は空気遠近を有効にした high。 */
function createAtmosphereStub( quality = "high", ap_sampled = true ) {
    const parameters = {
        g_kr: 0.0025, g_km: 0.001,
        atmosphere_height: 60000.0,
        rayleigh_distribution: 8000.0,
        mie_distribution: 1200.0,
        mie_g: 0.8,
        multi_scattering: 1.0,
        moon_illuminance: 0.05,
        aerial_perspective_distance: 278600.0,
        quality,
    };
    // 描画の値の検査は本物を通す (Viewer に接続しないのでログは出ない)。
    const guard = new Atmosphere();
    return {
        parameters,
        __default_parameters: guard.__default_parameters,
        __guardRenderValue: ( ...args ) => guard.__guardRenderValue( ...args ),
        __getMiePhaseG: () => parameters.mie_g,
        __getAerialPerspectiveDistance: () => parameters.aerial_perspective_distance,
        // 品質の表は本物を使う (値の写しを持つと表を変えたときに黙ってずれる)。
        quality_features: ( () => {
            const a = new Atmosphere();
            a.setQuality( quality );
            return a.quality_features;
        } )(),
        isAerialPerspectiveEnabled: () => ap_sampled,
        isAerialPerspectiveSampled: () => ap_sampled,
        getMultiScatteringFactorPhysical: () => 1.0,
    };
}


function framebufferCount( stub ) {
    return stub.of( "createFramebuffer" ).length;
}


test( "the constructor allocates no LUT framebuffer", () => {
    const { stub, lut } = createLUT();

    // 環境シェーダー OFF のまま Viewer を使い続けるケース。1 枚も焼かないので
    // fp16 テクスチャの常駐はゼロでなければならない。
    expect( framebufferCount( stub ) ).toBe( 0 );
    expect( lut.getTransmittanceLUTTexture() ).toBeNull();
    expect( lut.getMultiScatteringLUTTexture() ).toBeNull();
    expect( lut.getSkyViewLUTTexture() ).toBeNull();
    expect( lut.getMoonSkyViewLUTTexture() ).toBeNull();
    expect( lut.getAerialPerspectiveLUTTexture() ).toBeNull();
} );


test( "updateStaticLUT() allocates only the transmittance and multi-scattering LUTs", () => {
    const { stub, lut } = createLUT();

    lut.updateStaticLUT();

    expect( framebufferCount( stub ) ).toBe( 2 );
    expect( lut.getTransmittanceLUTTexture() ).not.toBeNull();
    expect( lut.getMultiScatteringLUTTexture() ).not.toBeNull();
    // SkyView / 空気遠近はこの経路では焼かないので未確保のまま。
    expect( lut.getSkyViewLUTTexture() ).toBeNull();
    expect( lut.getAerialPerspectiveLUTTexture() ).toBeNull();
} );


test( "a second updateStaticLUT() reuses the framebuffers it already allocated", () => {
    const { stub, lut } = createLUT();

    lut.updateStaticLUT();
    lut.updateStaticLUT();

    expect( framebufferCount( stub ) ).toBe( 2 );
} );


// 大気が「空気遠近を引かない」と答える構成では、アトラスの fp16 テクスチャを確保しない。
// 品質や blend=0 で空気遠近が切れること自体は atmosphere_api_tests が本物の Atmosphere で見る。
test.each( [
    [ "no atmosphere",  () => undefined ],
    [ "minimal",        () => createAtmosphereStub( "minimal", false ) ],
    [ "low",            () => createAtmosphereStub( "low", false ) ],
    [ "high, blend 0",  () => createAtmosphereStub( "high", false ) ],
] )( "updateSkyViewLUTWithMatrix() allocates the sky-view LUTs but not the AP atlas when AP is off (%s)", ( _label, atmosphere ) => {
    const { stub, lut } = createLUT( atmosphere() );

    lut.updateSkyViewLUTWithMatrix( groundViewToGocs(), Math.PI / 4, 0.5625 );

    // Transmittance / MultiScattering / SkyView / MoonSkyView の 4 枚。
    expect( framebufferCount( stub ) ).toBe( 4 );
    expect( lut.getSkyViewLUTTexture() ).not.toBeNull();
    expect( lut.getMoonSkyViewLUTTexture() ).not.toBeNull();
    expect( lut.getAerialPerspectiveLUTTexture() ).toBeNull();
} );


test( "updateSkyViewLUTWithMatrix() allocates the AP atlas once aerial perspective is enabled", () => {
    const { stub, lut } = createLUT( createAtmosphereStub() );

    lut.updateSkyViewLUTWithMatrix( groundViewToGocs(), Math.PI / 4, 0.5625 );

    expect( framebufferCount( stub ) ).toBe( 5 );
    expect( lut.getAerialPerspectiveLUTTexture() ).not.toBeNull();
} );


// 環境 OFF の経路 (Atmosphere.updateLUTWithMatrix) は署名を更新せずにアトラスを解放する。
// 設定もカメラも同じまま環境を戻すと署名が変わらないので、署名の比較だけでは焼き直しが起きない。
test( "the AP atlas is baked again after release with the same settings and camera", () => {
    const { lut } = createLUT( createAtmosphereStub() );
    const view = groundViewToGocs();

    lut.updateSkyViewLUTWithMatrix( view, Math.PI / 4, 0.5625 );
    lut.releaseAerialPerspectiveBuffers();
    expect( lut.getAerialPerspectiveLUTTexture() ).toBeNull();

    lut.updateSkyViewLUTWithMatrix( view, Math.PI / 4, 0.5625 );
    expect( lut.getAerialPerspectiveLUTTexture() ).not.toBeNull();
} );


test( "dispose() on a LUT that never baked anything does not throw", () => {
    const { lut } = createLUT();

    expect( () => lut.dispose() ).not.toThrow();
} );


// --- LUT は保持した値から毎回計算し、計算が壊れる所だけ置き換える ----------------

const isFloat32Finite = value => Number.isFinite( Math.fround( value ) );

function bakedLUT( setter, value ) {
    const atmosphere = new Atmosphere();
    atmosphere[setter]( value );
    const { lut } = createLUT( atmosphere );
    lut.updateStaticLUT();
    return lut;
}

// LUT のシェーダーへ渡す値。
const LUT_INPUTS = [
    [ "setGroundRayleigh",       lut => Array.from( lut._lut_rayleigh_scattering ) ],
    [ "setGroundMie",            lut => [ ...lut._lut_mie_scattering, ...lut._lut_mie_extinction ] ],
    [ "setAtmosphereHeight",     lut => [ lut.getTopRadiusKm() ] ],
    [ "setRayleighDistribution", lut => [ lut._lut_rayleigh_density_scale ] ],
    [ "setMieDistribution",      lut => [ lut._lut_mie_density_scale ] ],
    [ "setMultiScattering",      lut => [ lut._lut_multi_scattering_factor ] ],
    [ "setMieG",                 lut => [ lut._lut_mie_phase_g ] ],
    [ "setAerialPerspectiveDistance", lut => [ lut._lut_aerial_distance_m ] ],
];

const BREAKING_VALUES = [ Number.MAX_VALUE, -Number.MAX_VALUE, Infinity, -Infinity, NaN ];

test.each( LUT_INPUTS.flatMap( ( [ setter, read ] ) => BREAKING_VALUES.map( value => [ setter, value, read ] ) ) )(
    "%s(%p) leaves every LUT input finite as float32", ( setter, value, read ) => {
        const lut = bakedLUT( setter, value );
        expect( read( lut ).every( isFloat32Finite ) ).toBe( true );
    } );

// 負の散乱係数は散乱光を負にし、厚みが負の大気は透過率 LUT の sqrt を NaN にする。
// 分布高度 0 は係数が無限大になる。
// 厚みは float32 に収まっても、大気の外から見る空気遠近の最大距離が溢れる。
test( "setAtmosphereHeight(2e38) keeps the aerial perspective distance finite as float32", () => {
    expect( isFloat32Finite( bakedLUT( "setAtmosphereHeight", 2e38 ).getMaxDistanceM() ) ).toBe( true );
} );

test.each( [
    [ "setGroundRayleigh",   -1.0,    lut => lut._lut_rayleigh_scattering[0], 0.005802 * 0.0001 ],
    [ "setGroundMie",        -1.0,    lut => lut._lut_mie_extinction[0],      0.004440 * 0.0001 ],
    [ "setAtmosphereHeight", -1000.0, lut => lut.getTopRadiusKm(),            AtmosphereLUT.BOTTOM_RADIUS_KM ],
    [ "setAtmosphereHeight", NaN,     lut => lut.getTopRadiusKm(),            AtmosphereLUT.BOTTOM_RADIUS_KM + 60.0 ],
    [ "setAtmosphereHeight", 2e38,    lut => lut.getTopRadiusKm(),            AtmosphereLUT.BOTTOM_RADIUS_KM + 60.0 ],
    [ "setRayleighDistribution", 0.0,     lut => lut._lut_rayleigh_density_scale, -0.125 ],
    [ "setMieDistribution",      0.0,     lut => lut._lut_mie_density_scale,      -1000.0 / 1200.0 ],
    [ "setRayleighDistribution", 1e-300,  lut => lut._lut_rayleigh_density_scale, -0.125 ],
    [ "setMieG",             5.0,     lut => lut._lut_mie_phase_g,            1.0 ],
] )( "%s(%p) is replaced by the nearest value the LUT can compute", ( setter, value, read, expected ) => {
    expect( read( bakedLUT( setter, value ) ) ).toBeCloseTo( expected, 12 );
} );

// 想定範囲の外でも計算できる値は、そのまま LUT に焼く。
test.each( [
    [ "setAtmosphereHeight",     500.0,   lut => lut.getTopRadiusKm() - AtmosphereLUT.BOTTOM_RADIUS_KM, 0.5 ],
    [ "setAtmosphereHeight",     0.0,     lut => lut.getTopRadiusKm() - AtmosphereLUT.BOTTOM_RADIUS_KM, 0.0 ],
    [ "setRayleighDistribution", 50.0,    lut => lut._lut_rayleigh_density_scale,                        -20.0 ],
    [ "setRayleighDistribution", -8000.0, lut => lut._lut_rayleigh_density_scale,                        0.125 ],
    [ "setMieDistribution",      50.0,    lut => lut._lut_mie_density_scale,                             -20.0 ],
    [ "setMieG",                 -0.5,    lut => lut._lut_mie_phase_g,                                   -0.5 ],
    [ "setMieG",                 1.0,     lut => lut._lut_mie_phase_g,                                   1.0 ],
    [ "setMultiScattering",      2.0,     lut => lut._lut_multi_scattering_factor,                       2.0 ],
] )( "%s(%p) is baked into the LUT without clamping", ( setter, value, read, expected ) => {
    expect( read( bakedLUT( setter, value ) ) ).toBeCloseTo( expected, 9 );
} );

// float32 に収まる大きな値は、導出した上限で止めずにそのまま焼く。
test.each( [
    [ "setGroundRayleigh",   1e30,  lut => lut._lut_rayleigh_scattering[2],                              0.033100 * ( 1e30 / 0.0025 ) ],
    [ "setGroundMie",        1e30,  lut => lut._lut_mie_extinction[0],                                   0.004440 * ( 1e30 / 0.001 ) ],
    [ "setAtmosphereHeight", 1e15,  lut => lut.getTopRadiusKm() - AtmosphereLUT.BOTTOM_RADIUS_KM,       1e15 / 1000.0 ],
    [ "setRayleighDistribution", 1e-30, lut => lut._lut_rayleigh_density_scale,                          -1000.0 / 1e-30 ],
] )( "%s(%p) is baked into the LUT even when it is huge", ( setter, value, read, expected ) => {
    const actual = read( bakedLUT( setter, value ) );
    expect( Math.abs( actual - expected ) / Math.abs( expected ) ).toBeLessThan( 1e-6 );
} );

// 置き換えたら Viewer へ invalid_value の warning を 1 回出す。
test.each( [
    [ "setGroundRayleigh",       -1.0, "Atmosphere.setGroundRayleigh()" ],
    [ "setGroundMie",            -1.0, "Atmosphere.setGroundMie()" ],
    [ "setAtmosphereHeight",     -1.0, "Atmosphere.setAtmosphereHeight()" ],
    [ "setRayleighDistribution", 0.0,  "Atmosphere.setRayleighDistribution()" ],
    [ "setMieDistribution",      NaN,  "Atmosphere.setMieDistribution()" ],
] )( "%s(%p) logs one invalid_value warning targeting the atmosphere while the LUT is baked", ( setter, value, feature ) => {
    const atmosphere = new Atmosphere();
    const viewer = withLogger();
    atmosphere.attach( viewer );
    const logs = collectLogs( viewer );
    atmosphere[setter]( value );
    const { lut } = createLUT( atmosphere );
    lut.updateStaticLUT();
    lut.updateStaticLUT();
    expect( logs.map( item => [ item.code, item.level, item.feature, item.target ] ) )
        .toEqual( [ [ "invalid_value", "warning", feature, atmosphere ] ] );
} );
