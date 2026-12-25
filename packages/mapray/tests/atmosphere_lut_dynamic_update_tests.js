// AtmosphereLUT の動的 LUT (SkyView / 空気遠近) を焼き直すフレームの判定。
//
// 動的 LUT のベイクはフレームで最も重いパスの一つで、カメラ・太陽がしきい値未満しか
// 動かない間は焼き直さない。しきい値を超えて動いたら品質ごとの間隔 (stride) で
// 焼き直しを再開する。スタブ GL 上で LUT を実際に組み立て、フレームごとの入力に
// 対してベイクが何回走ったかを数える。
import { createGLStub, StubTexture, StubRenderbuffer, StubFramebuffer } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub } from "./mocks/glenv-stub.js";

// dist のコードは instanceof で GL オブジェクトの種別を判定する。
global.WebGLTexture      = StubTexture;
global.WebGLRenderbuffer = StubRenderbuffer;
global.WebGLFramebuffer  = StubFramebuffer;

import AtmosphereLUT from "../dist/es/AtmosphereLUT";
import Moon from "../dist/es/Moon";
import Atmosphere from "../dist/es/Atmosphere";
import GeoMath from "../dist/es/GeoMath";


const FOV_DIAG = Math.PI / 4;
const ASPECT   = 0.5625;

// 1 回目のベイクの後に流すフレーム数。全品質の stride (1 / 4 / 8) で割り切れる値。
const FRAMES = 64;

// 地上プロファイル (大気殻の内側) に収まる高度 3250 m のカメラ位置。方向は成分が
// すべて異なる単位ベクトル (0.48² + 0.6² + 0.64² = 1)。
const CAMERA_UP = [ 0.48, 0.6, 0.64 ];
const CAMERA_RADIUS_M = GeoMath.EARTH_RADIUS + 3250.0;
// CAMERA_UP に直交する単位ベクトル。この向きへの平行移動は高度をほとんど変えない
// (FRAMES 回 × 最大 200 m 動かしても高度の変化は約 13 m)。
const CAMERA_TANGENT = [ 0.8, 0.0, -0.6 ];

const BASE_HEADING_DEG = 1.4;
const BASE_SUN_DEG = 53.0;

// 品質ごとの stride と、空気遠近を生成するか (src/AtmosphereQuality.ts の表の値)。
const QUALITIES = [
    // quality,  stride, aerial
    [ "high",    1,      true  ],
    [ "medium",  1,      true  ],
    [ "low",     4,      false ],
    [ "minimal", 8,      false ],
];


function qualityFeatures( quality ) {
    const atmosphere = new Atmosphere();
    atmosphere.setQuality( quality );
    return atmosphere.quality_features;
}


/** 大気スタブ (LUT が読むフィールドだけを持つ)。品質の表は本物を使う。 */
function createAtmosphereStub( quality ) {
    const features = qualityFeatures( quality );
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
        quality_features: features,
        isAerialPerspectiveEnabled: () => features.aerial_perspective,
        isAerialPerspectiveSampled: () => features.aerial_perspective,
        getMultiScatteringFactorPhysical: () => 1.0,
    };
}


function sunDirection( degree ) {
    const a = degree * GeoMath.DEGREE;
    return [ Math.cos( a ), Math.sin( a ), 0.0 ];
}


/**
 * カメラの view→GOCS 行列。回転は GOCS の z 軸まわりの heading だけで、
 * 前フレームとの列ベクトルの内積が cos(heading の差) になる。
 *
 * @param heading_deg  heading [deg]
 * @param offset_m     CAMERA_TANGENT 方向への平行移動量 [m]
 */
function viewToGocs( heading_deg = BASE_HEADING_DEG, offset_m = 0.0 ) {
    const c = Math.cos( heading_deg * GeoMath.DEGREE );
    const s = Math.sin( heading_deg * GeoMath.DEGREE );
    const m = new Float64Array( 16 );
    m[0] = c;  m[1] = s;
    m[4] = -s; m[5] = c;
    m[10] = 1.0;
    for ( let i = 0; i < 3; ++i ) {
        m[12 + i] = CAMERA_UP[i] * CAMERA_RADIUS_M + CAMERA_TANGENT[i] * offset_m;
    }
    m[15] = 1.0;
    return m;
}


/** 月光の無い月 (Viewer は月を必ず持つ) */
function darkMoon()
{
    const moon = new Moon();
    moon.setIlluminance( 0.0 );
    return moon;
}


function createLUT( quality ) {
    const stub = createGLStub();
    const viewer = {
        glenv: createGLEnvStub( stub ),
        performance_monitor: { enabled: false, gpu: { begin: () => false, end: () => {} } },
        debug_stats: undefined,
        sun: { sun_direction: sunDirection( BASE_SUN_DEG ) },
        moon: darkMoon(),
        atmosphere: createAtmosphereStub( quality ),
    };
    const lut = new AtmosphereLUT( viewer );
    // ベイクは GPU へ描くだけで公開 API に結果が出ないため、private の描画メソッドの
    // 呼び出し回数で数える。
    const skyview = jest.spyOn( lut, "_drawSkyViewLUT" );
    const aerial  = jest.spyOn( lut, "_drawAerialPerspectiveLUT" );
    return { lut, viewer, skyview, aerial, features: qualityFeatures( quality ) };
}


function update( lut, view_to_gocs ) {
    lut.updateSkyViewLUTWithMatrix( view_to_gocs, FOV_DIAG, ASPECT );
}


describe( "a camera at rest", () => {

    test.each( QUALITIES )( "a static camera bakes the dynamic LUTs only on the first frame (%s)", ( quality, _stride, aerial_on ) => {
        const { lut, skyview, aerial } = createLUT( quality );

        for ( let i = 0; i <= FRAMES; ++i ) update( lut, viewToGocs() );

        expect( skyview ).toHaveBeenCalledTimes( 1 );
        expect( aerial ).toHaveBeenCalledTimes( aerial_on ? 1 : 0 );
    } );
} );


describe( "the receiver generation", () => {

    test( "advances when a LUT that receivers read is first drawn", () => {
        const { lut } = createLUT( "high" );
        update( lut, viewToGocs() );
        expect( lut.receiver_generation ).toBeGreaterThan( 0 );
    } );

    test( "stays while nothing is redrawn", () => {
        const { lut } = createLUT( "high" );
        update( lut, viewToGocs() );
        const first = lut.receiver_generation;
        for ( let i = 0; i < FRAMES; ++i ) update( lut, viewToGocs() );
        expect( lut.receiver_generation ).toBe( first );
    } );

    test( "advances when a scattering coefficient changes", () => {
        const { lut, viewer } = createLUT( "high" );
        update( lut, viewToGocs() );
        const first = lut.receiver_generation;
        // 散乱の係数を変えると、カメラも太陽も動かないまま透過率の LUT を焼き直す
        viewer.atmosphere.parameters.g_kr *= 2;
        update( lut, viewToGocs() );
        expect( lut.receiver_generation ).toBeGreaterThan( first );
    } );
} );


// 境界の両側 (しきい値の 0.9 倍と 1.1 倍) を通し、しきい値の位置そのものを固定する。
const BELOW_THRESHOLD = 0.9;
const BEYOND_THRESHOLD = 1.1;

/**
 * 基準の状態から 1 種類の入力だけを、そのしきい値の ratio 倍動かしたフレームの行列を返す。
 * 太陽は viewer に書き込む。
 *
 * @param heading_deg  kind が "camera angle" 以外のときのカメラの heading [deg]
 */
function changedFrame( kind, ratio, { viewer, features }, heading_deg = BASE_HEADING_DEG ) {
    switch ( kind ) {
    case "camera move":
        return viewToGocs( heading_deg, ratio * features.dynamic_cam_move_threshold_m );
    case "camera angle":
        return viewToGocs( BASE_HEADING_DEG + ratio * features.dynamic_cam_angle_threshold_degree );
    case "sun angle":
        viewer.sun.sun_direction = sunDirection( BASE_SUN_DEG + ratio * features.dynamic_sun_angle_threshold_degree );
        return viewToGocs( heading_deg );
    }
    throw new Error( `unknown kind: ${kind}` );
}

function eachKindAndQuality( kinds, qualities = QUALITIES ) {
    return kinds.flatMap( kind => qualities.map( row => [ kind, ...row ] ) );
}

const QUALITIES_WITH_AERIAL = QUALITIES.filter( ( [ , , aerial_on ] ) => aerial_on );
const QUALITIES_WITH_STRIDE = QUALITIES.filter( ( [ , stride ] ) => stride > 1 );


describe( "the re-bake thresholds", () => {

    // 往復させるのは、しきい値が「最後に焼いたときの状態」からの差で判定されるため。
    // 片方向に動かし続けると差が積もっていずれ超える。
    test.each( eachKindAndQuality( [ "camera move", "camera angle", "sun angle" ] ) )(
        "a %s just below its threshold does not re-bake (%s)", ( kind, quality, _stride, aerial_on ) => {
            const ctx = createLUT( quality );

            update( ctx.lut, viewToGocs() );
            for ( let i = 1; i <= FRAMES; ++i ) {
                const sign = ( i % 2 === 0 ) ? 1.0 : -1.0;
                update( ctx.lut, changedFrame( kind, sign * BELOW_THRESHOLD, ctx ) );
            }

            expect( ctx.skyview ).toHaveBeenCalledTimes( 1 );
            expect( ctx.aerial ).toHaveBeenCalledTimes( aerial_on ? 1 : 0 );
        } );


    // 静止で stride を満たしてから 1 フレームだけしきい値を超える。
    test.each( eachKindAndQuality( [ "camera move", "sun angle" ] ) )(
        "a %s just beyond its threshold re-bakes both dynamic LUTs (%s)", ( kind, quality, _stride, aerial_on ) => {
            const ctx = createLUT( quality );

            for ( let i = 0; i <= FRAMES; ++i ) update( ctx.lut, viewToGocs() );
            ctx.skyview.mockClear();
            ctx.aerial.mockClear();
            update( ctx.lut, changedFrame( kind, BEYOND_THRESHOLD, ctx ) );

            expect( ctx.skyview ).toHaveBeenCalledTimes( 1 );
            expect( ctx.aerial ).toHaveBeenCalledTimes( aerial_on ? 1 : 0 );
        } );


    // 回転で焼き直すのは空気遠近だけなので、空気遠近を作らない品質では観測できない。
    test.each( eachKindAndQuality( [ "camera angle" ], QUALITIES_WITH_AERIAL ) )(
        "a %s just beyond its threshold re-bakes only the aerial perspective LUT (%s)", ( kind, quality ) => {
            const ctx = createLUT( quality );

            for ( let i = 0; i <= FRAMES; ++i ) update( ctx.lut, viewToGocs() );
            ctx.skyview.mockClear();
            ctx.aerial.mockClear();
            update( ctx.lut, changedFrame( kind, BEYOND_THRESHOLD, ctx ) );

            expect( ctx.skyview ).not.toHaveBeenCalled();
            expect( ctx.aerial ).toHaveBeenCalledTimes( 1 );
        } );


    // stride が 2 以上の品質では、動的更新のたびに次に焼けるフレームが stride 先へ延びる。
    // しきい値未満の変化を更新と数えると、直後にしきい値を超えても焼き直しが遅れる。
    // 超えるフレームは、カメラ角度のときだけ平行移動で起こす (回転は SkyView を焼かない)。
    test.each( eachKindAndQuality( [ "camera move", "camera angle", "sun angle" ], QUALITIES_WITH_STRIDE ) )(
        "a %s change just below its threshold does not delay the next re-bake (%s)", ( kind, quality ) => {
            const ctx = createLUT( quality );
            const beyond_kind = ( kind === "camera angle" ) ? "camera move" : kind;

            for ( let i = 0; i <= FRAMES; ++i ) update( ctx.lut, viewToGocs() );
            update( ctx.lut, changedFrame( kind, BELOW_THRESHOLD, ctx ) );
            ctx.skyview.mockClear();
            update( ctx.lut, changedFrame( beyond_kind, BEYOND_THRESHOLD, ctx ) );

            expect( ctx.skyview ).toHaveBeenCalledTimes( 1 );
        } );


    // SkyView を焼き直すかは、動的 LUT を更新するフレームの中でもう一度、移動量と太陽の
    // 角度をしきい値と比べて決める。回転で更新を起こし、その比較だけを境界の内側で通す。
    test.each( eachKindAndQuality( [ "camera move", "sun angle" ] ) )(
        "a rotating frame with a %s just below its threshold keeps the SkyView LUT (%s)", ( kind, quality, _stride, aerial_on ) => {
            const ctx = createLUT( quality );
            const rotation_deg = 2.0 * ctx.features.dynamic_cam_angle_threshold_degree;

            for ( let i = 0; i <= FRAMES; ++i ) update( ctx.lut, viewToGocs() );
            ctx.skyview.mockClear();
            ctx.aerial.mockClear();
            update( ctx.lut, changedFrame( kind, BELOW_THRESHOLD, ctx, BASE_HEADING_DEG + rotation_deg ) );

            expect( ctx.skyview ).not.toHaveBeenCalled();
            expect( ctx.aerial ).toHaveBeenCalledTimes( aerial_on ? 1 : 0 );
        } );
} );


describe( "a camera or sun in motion", () => {

    // 1 回目 + FRAMES / stride 回 (フレーム stride, 2 stride, ... , FRAMES で焼く)
    test.each( QUALITIES )( "a translating camera re-bakes both dynamic LUTs every stride frames (%s)", ( quality, stride, aerial_on ) => {
        const { lut, skyview, aerial, features } = createLUT( quality );
        const step_m = 2.0 * features.dynamic_cam_move_threshold_m;

        for ( let i = 0; i <= FRAMES; ++i ) update( lut, viewToGocs( BASE_HEADING_DEG, i * step_m ) );

        expect( skyview ).toHaveBeenCalledTimes( 1 + FRAMES / stride );
        expect( aerial ).toHaveBeenCalledTimes( aerial_on ? 1 + FRAMES / stride : 0 );
    } );


    // SkyView は方位基準を焼いた時点で凍結するので回転に対して不変で、焼き直すのは
    // 空気遠近だけ。
    test.each( QUALITIES )( "a rotating camera re-bakes only the aerial perspective LUT every stride frames (%s)", ( quality, stride, aerial_on ) => {
        const { lut, skyview, aerial, features } = createLUT( quality );
        const step_deg = 2.0 * features.dynamic_cam_angle_threshold_degree;

        for ( let i = 0; i <= FRAMES; ++i ) update( lut, viewToGocs( BASE_HEADING_DEG + i * step_deg ) );

        expect( skyview ).toHaveBeenCalledTimes( 1 );
        expect( aerial ).toHaveBeenCalledTimes( aerial_on ? 1 + FRAMES / stride : 0 );
    } );


    test.each( QUALITIES )( "a moving sun re-bakes both dynamic LUTs every stride frames under a static camera (%s)", ( quality, stride, aerial_on ) => {
        const { lut, viewer, skyview, aerial, features } = createLUT( quality );
        const step_deg = 2.0 * features.dynamic_sun_angle_threshold_degree;

        for ( let i = 0; i <= FRAMES; ++i ) {
            viewer.sun.sun_direction = sunDirection( BASE_SUN_DEG + i * step_deg );
            update( lut, viewToGocs() );
        }

        expect( skyview ).toHaveBeenCalledTimes( 1 + FRAMES / stride );
        expect( aerial ).toHaveBeenCalledTimes( aerial_on ? 1 + FRAMES / stride : 0 );
    } );


    // 静止中に経過したフレームが stride を満たしているので、動き出したフレームで直ちに焼く。
    test.each( QUALITIES )( "the first camera move after a rest re-bakes on that frame (%s)", ( quality, _stride, aerial_on ) => {
        const { lut, skyview, aerial, features } = createLUT( quality );

        for ( let i = 0; i <= FRAMES; ++i ) update( lut, viewToGocs() );
        skyview.mockClear();
        aerial.mockClear();
        update( lut, viewToGocs( BASE_HEADING_DEG, 2.0 * features.dynamic_cam_move_threshold_m ) );

        expect( skyview ).toHaveBeenCalledTimes( 1 );
        expect( aerial ).toHaveBeenCalledTimes( aerial_on ? 1 : 0 );
    } );
} );
