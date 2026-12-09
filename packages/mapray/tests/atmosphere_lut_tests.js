import fs from "fs";
import path from "path";

import AtmosphereLUT from "../dist/es/AtmosphereLUT";
import Atmosphere from "../dist/es/Atmosphere";
import Moon from "../dist/es/Moon";
import DrawPass from "../dist/es/DrawPass";
import PostProcessQuad from "../dist/es/PostProcessQuad";
import Device from "../dist/es/gpu/Device";


// --- 月 SkyView LUT スキップしきい値 (computeMoonSkipCosThreshold) --------
//
// しきい値は「月天頂角の cos がこれより小さいときのみスキップ可」を意味する。
// 保守性の検証が目的: 月が地平線付近〜上空にあるときは決してスキップされないこと。

const BOTTOM = AtmosphereLUT.BOTTOM_RADIUS_KM;
const TOP    = AtmosphereLUT.TOP_RADIUS_KM;


test( "moon skip threshold for a ground camera is far below the horizon", () => {
    const t = AtmosphereLUT.computeMoonSkipCosThreshold( BOTTOM, BOTTOM, TOP );

    // 幾何限界 (直達光: 90° + 2 × acos(bottom/top) ≈ 110.2°) + マージン 10° ≈ 120.2°
    expect( t ).toBeLessThan( -0.45 );
    expect( t ).toBeGreaterThan( -0.55 );
} );


test( "moon at or above the horizon is never skipped (ground camera)", () => {
    const t = AtmosphereLUT.computeMoonSkipCosThreshold( BOTTOM, BOTTOM, TOP );

    // 地平線上 (cos = 0)、および地平線下 20° (深い薄明で月暈が視認され得る範囲)
    // でもスキップ条件 (cos < threshold) は成立しない。
    expect( 0.0 ).toBeGreaterThan( t );
    expect( -Math.sin( 20.0 * Math.PI / 180.0 ) ).toBeGreaterThan( t );
} );


test( "moon 45 degrees below the horizon is skipped (ground camera)", () => {
    const t = AtmosphereLUT.computeMoonSkipCosThreshold( BOTTOM, BOTTOM, TOP );
    expect( -Math.sin( 45.0 * Math.PI / 180.0 ) ).toBeLessThan( t );
} );


test( "moon skip threshold becomes more conservative as the camera rises", () => {
    const t_ground = AtmosphereLUT.computeMoonSkipCosThreshold( BOTTOM,       BOTTOM, TOP );
    const t_top    = AtmosphereLUT.computeMoonSkipCosThreshold( TOP,          BOTTOM, TOP );
    const t_space  = AtmosphereLUT.computeMoonSkipCosThreshold( TOP + 100.0,  BOTTOM, TOP );

    // 高高度ほどサンプル点の天頂ずれ (gamma_max) が増えるため、しきい値は下がる。
    expect( t_top ).toBeLessThan( t_ground );
    expect( t_space ).toBeLessThan( t_top );
    expect( t_space ).toBeGreaterThanOrEqual( -2.0 );
} );


test( "moon skip is disabled for a distant space camera", () => {
    // 幾何限界が定義できない (zenith_limit ≥ 180°) 場合は番兵値 -2.0 を返し、
    // cos (≥ -1) との比較でスキップが決して成立しない。
    const t = AtmosphereLUT.computeMoonSkipCosThreshold( 20000.0, BOTTOM, TOP );
    expect( t ).toBe( -2.0 );
} );


// --- 月 SkyView LUT の日中スキップ (isMoonNegligibleInDaylight) -----------
//
// 太陽が高いときの月散乱は日中の空の輝度に埋もれるためベイクを省く。
// 夜・薄明では決してスキップされないこと、および演出目的で月照度を上げた
// ときはスキップされないことを確認する。

const SKIP_SIN  = Math.sin( AtmosphereLUT.MOON_SKYVIEW_DAYLIGHT_SKIP_SUN_ELEVATION_RAD );
const RESUME_SIN = Math.sin( AtmosphereLUT.MOON_SKYVIEW_DAYLIGHT_RESUME_SUN_ELEVATION_RAD );
const DEFAULT_MOON_ILLUMINANCE = 0.05;


test( "daytime moon skip engages only above the sun elevation threshold", () => {
    const skip = ( sin_elev, skipped ) =>
        AtmosphereLUT.isMoonNegligibleInDaylight( sin_elev, DEFAULT_MOON_ILLUMINANCE, 1.0, skipped );

    expect( skip( SKIP_SIN * 2.0, false ) ).toBe( true );
    expect( skip( SKIP_SIN * 0.5, false ) ).toBe( false );
} );


test( "night and twilight never skip the moon SkyView LUT", () => {
    const skip = ( sin_elev, skipped ) =>
        AtmosphereLUT.isMoonNegligibleInDaylight( sin_elev, DEFAULT_MOON_ILLUMINANCE, 1.0, skipped );

    // 太陽が地平線下 (夜) と地平線上わずか (薄明) はどちらの遷移方向でも false
    for ( const skipped of [ false, true ] ) {
        expect( skip( -0.5, skipped ) ).toBe( false );
        expect( skip( 0.0, skipped ) ).toBe( false );
        expect( skip( RESUME_SIN * 0.5, skipped ) ).toBe( false );
    }
} );


test( "daytime moon skip has hysteresis between the skip and resume elevations", () => {
    const between = ( SKIP_SIN + RESUME_SIN ) * 0.5;

    // 入りしきい値と戻りしきい値の間では、直前の状態が保たれる (振動しない)。
    expect( AtmosphereLUT.isMoonNegligibleInDaylight( between, DEFAULT_MOON_ILLUMINANCE, 1.0, false ) ).toBe( false );
    expect( AtmosphereLUT.isMoonNegligibleInDaylight( between, DEFAULT_MOON_ILLUMINANCE, 1.0, true ) ).toBe( true );
    expect( RESUME_SIN ).toBeLessThan( SKIP_SIN );
} );


test( "a moon illuminance raised for effect is not skipped in daylight", () => {
    const ratio = AtmosphereLUT.MOON_SKYVIEW_DAYLIGHT_ILLUMINANCE_RATIO;
    const high_sun = SKIP_SIN * 2.0;

    expect( AtmosphereLUT.isMoonNegligibleInDaylight( high_sun, ratio, 1.0, false ) ).toBe( true );
    expect( AtmosphereLUT.isMoonNegligibleInDaylight( high_sun, ratio * 1.5, 1.0, false ) ).toBe( false );
    // 太陽照度が 0 (照度スケール 0) では比が定義できないためスキップしない。
    expect( AtmosphereLUT.isMoonNegligibleInDaylight( high_sun, 0.0, 0.0, false ) ).toBe( false );
} );


// --- AP 最大距離ポリシー (computeAerialDistanceM) --------------------------
//
// 回帰テスト 1: 弦長下限が殻の内側まで及ぶと setAerialPerspectiveDistance が
// 実質 no-op になる。殻の中はユーザー値を尊重し、殻の外のみ弦長 (バンディング防止)
// を下限にすることを確かめる。
// 回帰テスト 2: 判定はカメラ半径だけで決まる物理条件であること。AP アトラスの
// 解像度プロファイル (ヒステリシス付き) に束ねると、同じ高度の絵が到達経路で
// 変わる (100 km で地表 disk 平均 20.55)。

const CHORD_M = 2.0 * Math.sqrt( TOP * TOP - BOTTOM * BOTTOM ) * 1000.0 * 1.05;
const FADE    = AtmosphereLUT.AERIAL_DISTANCE_FADE_KM;
const INSIDE  = TOP - FADE - 1.0;    // fade 帯より下 = ユーザー値の領域
const OUTSIDE = TOP + 1.0;           // 大気殻の外 = 弦長の領域

test( "a camera inside the atmosphere shell respects the user aerial distance", () => {
    expect( AtmosphereLUT.computeAerialDistanceM(  80000.0, INSIDE, BOTTOM, TOP ) ).toBe(  80000.0 );
    expect( AtmosphereLUT.computeAerialDistanceM( 278600.0, BOTTOM, BOTTOM, TOP ) ).toBe( 278600.0 );
} );

test( "a user aerial distance under 5000 m is used as given inside the shell", () => {
    expect( AtmosphereLUT.computeAerialDistanceM( 1000.0, INSIDE, BOTTOM, TOP ) ).toBe( 1000.0 );
} );

test( "a camera outside the atmosphere shell enforces the chord lower bound", () => {
    const d = AtmosphereLUT.computeAerialDistanceM( 278600.0, OUTSIDE, BOTTOM, TOP );
    expect( d ).toBeCloseTo( CHORD_M, 5 );
    // 下限は小さいユーザー値に依存しない
    expect( AtmosphereLUT.computeAerialDistanceM( 80000.0, OUTSIDE, BOTTOM, TOP ) ).toBe( d );
    // 殻の外である限り高度には依らない (上端ちょうど / 静止衛星高度)
    expect( AtmosphereLUT.computeAerialDistanceM( 278600.0, TOP, BOTTOM, TOP ) ).toBe( d );
    expect( AtmosphereLUT.computeAerialDistanceM( 278600.0, BOTTOM + 35786.0, BOTTOM, TOP ) ).toBe( d );
} );

test( "a user distance above the chord is respected outside the shell", () => {
    const above = CHORD_M * 2.0;
    expect( AtmosphereLUT.computeAerialDistanceM( above, OUTSIDE, BOTTOM, TOP ) ).toBe( above );
} );

test( "the chord lower bound grows with atmosphere height", () => {
    const d60  = AtmosphereLUT.computeAerialDistanceM( 0.0, BOTTOM + 1000.0, BOTTOM, BOTTOM +  60.0 );
    const d160 = AtmosphereLUT.computeAerialDistanceM( 0.0, BOTTOM + 1000.0, BOTTOM, BOTTOM + 160.0 );
    expect( d160 ).toBeGreaterThan( d60 );
} );

test( "the AP distance rises to the chord through a smooth altitude fade", () => {
    const user = 278600.0;
    const at = h_km => AtmosphereLUT.computeAerialDistanceM( user, TOP - h_km, BOTTOM, TOP );

    // 帯の両端は端点の値ちょうど (C0)。段差はどちらの端にも無い。
    expect( at( FADE ) ).toBe( user );
    expect( at( 0.0 ) ).toBeCloseTo( CHORD_M, 5 );

    // 帯の中は単調増加で、中点は両端の中間に来る (smoothstep)
    const samples = [ FADE, FADE * 0.75, FADE * 0.5, FADE * 0.25, 0.0 ].map( at );
    for ( let i = 1; i < samples.length; ++i ) {
        expect( samples[i] ).toBeGreaterThan( samples[i - 1] );
    }
    expect( at( FADE * 0.5 ) ).toBeCloseTo( 0.5 * ( user + CHORD_M ), 5 );

    // 帯が薄い大気 (下限 1 km) の地表を割らない
    const thin_top = BOTTOM + 1.0;
    expect( AtmosphereLUT.computeAerialDistanceM( user, BOTTOM, BOTTOM, thin_top ) ).toBe( user );
} );


// --- AP 最大距離の解決 (_resolveAerialDistanceM) ---------------------------
//
// 距離を決めるのはカメラ半径だけで、AP アトラスのプロファイルフラグ
// (_ap_space_profile、上端 +50/+10 km のヒステリシス付き) ではないこと。
// 束ねると 70〜110 km で同じ高度の絵が到達経路で 2 通りになる。

function resolveAerialDistanceM( { radius_km, space_profile, user_m = 278600.0, top_km = TOP } ) {
    // constructor は GL を要するので通さず、対象メソッドが読み書きするフィールドだけを
    // prototype の上に載せる (このファイルの他のスタブも同じ)。
    const stub = Object.assign( Object.create( AtmosphereLUT.prototype ), {
        _ap_user_aerial_distance_m: user_m,
        _ap_camera_radius_km: radius_km,
        _ap_space_profile: space_profile,
        _bottom_radius_km: BOTTOM,
        _top_radius_km: top_km,
        _lut_aerial_distance_m: 0.0,
    } );
    stub._resolveAerialDistanceM();
    return stub._lut_aerial_distance_m;
}


test( "the AP distance follows the camera altitude, not the atlas profile flag", () => {
    // 上端 +5 km: 殻の外なので弦長。ここは解像度プロファイルがまだ地上側
    // (宇宙へ入るのは上端 +50 km) で、両者が独立であることが最も効く高度。
    const above = BOTTOM + ( TOP - BOTTOM ) + 5.0;
    expect( resolveAerialDistanceM( { radius_km: above, space_profile: false } ) ).toBeCloseTo( CHORD_M, 5 );

    // 上から降りてきた (space_profile = true) 場合も同じ値 = 経路に依らない
    expect( resolveAerialDistanceM( { radius_km: above, space_profile: true } ) )
        .toBe( resolveAerialDistanceM( { radius_km: above, space_profile: false } ) );

    // 100 km (プロファイルに束ねると絵が変わる高度) でも同値
    const at100 = BOTTOM + 100.0;
    expect( resolveAerialDistanceM( { radius_km: at100, space_profile: true } ) )
        .toBe( resolveAerialDistanceM( { radius_km: at100, space_profile: false } ) );

    // 殻の中はプロファイルに関係なくユーザー値
    const inside = TOP - FADE - 1.0;
    expect( resolveAerialDistanceM( { radius_km: inside, space_profile: true } ) ).toBe( 278600.0 );
} );


test( "the AP distance ignores camera drift below the re-bake threshold", () => {
    // fade 帯の中では距離が高度に連続依存する。量子化していないと 0.1 mm の
    // ドリフトでも再ベイク署名が動き、静止時の更新スキップが効かなくなる。
    const base = TOP - FADE * 0.5;
    const q_km = AtmosphereLUT.AERIAL_DISTANCE_QUANTUM_M * 0.001;
    const d = radius_km => resolveAerialDistanceM( { radius_km, space_profile: false } );

    expect( d( base + q_km * 0.01 ) ).toBe( d( base ) );
    expect( d( base + q_km * 10.0 ) ).toBeGreaterThan( d( base ) );
} );


// --- 公開 API (m) → LUT 内部 (km) の換算境界 -------------------------------
//
// 公開 API はメートル、LUT の内部計算・uniform はキロメートル。
// 換算は _syncLUTParameters の入力境界 1 箇所だけで行われる。GL を要さないので、
// このメソッドが読み書きするフィールドだけを持つスタブで直接呼ぶ。

function syncLUTParameters( atmosphere ) {
    const stub = Object.assign( Object.create( AtmosphereLUT.prototype ), {
        _viewer: { atmosphere, moon: new Moon() },
        _lut_rayleigh_scattering:   [ 0, 0, 0 ],
        _lut_mie_scattering:        [ 0, 0, 0 ],
        _lut_mie_extinction:        [ 0, 0, 0 ],
        _lut_absorption_extinction: [ 0, 0, 0 ],
        _dynamic_lut_signature:     new Float64Array( AtmosphereLUT.SIGNATURE_LENGTH ),
        _last_extinction_signature: new Float64Array( AtmosphereLUT.EXTINCTION_SIGNATURE_LENGTH ).fill( Number.NaN ),
        _ap_space_profile: false,
        _ap_camera_radius_km: BOTTOM,
        _debug_stats: {},
    } );
    stub._syncLUTParameters();
    return stub;
}


test( "the LUT input boundary converts the length parameters from metres to kilometres", () => {
    const atmosphere = new Atmosphere();
    atmosphere.setAtmosphereHeight( 60000.0 );
    atmosphere.setRayleighDistribution( 8000.0 );
    atmosphere.setMieDistribution( 1200.0 );

    const lut = syncLUTParameters( atmosphere );

    expect( lut._top_radius_km ).toBe( BOTTOM + 60.0 );
    expect( lut._lut_rayleigh_density_scale ).toBe( -1.0 / 8.0 );
    expect( lut._lut_mie_density_scale ).toBe( -1.0 / 1.2 );
} );


test( "the LUT input boundary tracks a changed atmosphere height", () => {
    const atmosphere = new Atmosphere();
    atmosphere.setAtmosphereHeight( 160000.0 );

    expect( syncLUTParameters( atmosphere )._top_radius_km ).toBe( BOTTOM + 160.0 );
} );


test( "the aerial perspective distance reaches the LUT unchanged (already metres)", () => {
    const atmosphere = new Atmosphere();
    atmosphere.setAerialPerspectiveDistance( 123456.0 );

    expect( syncLUTParameters( atmosphere )._lut_aerial_distance_m ).toBe( 123456.0 );
} );


// --- 再ベイク署名の衝突 ---------------------------------------------------
//
// 署名を 1 本のスカラーへ合算すると、重みの比に合わせて 2 つのパラメータを
// 逆方向へ動かしたときに変化が相殺し、Transmittance / Multi-Scattering LUT の焼き直しが
// 走らない。要素ごとに比較することでこれを塞いでいる。

/** 消散係数側の署名要素を合算する (1 本のスカラー署名に相当) */
function extinctionSum( lut ) {
    let sum = 0.0;
    for ( let i = 0; i < AtmosphereLUT.EXTINCTION_SIGNATURE_LENGTH; ++i ) {
        sum += lut._dynamic_lut_signature[i];
    }
    return sum;
}

// 31·Δ(rayleigh 散乱) と 17·Δ(mie 消散) がちょうど打ち消し合う倍率の組。
const CANCELLING_RAYLEIGH = 0.0025 * ( 1.0 + 0.07548 );
const CANCELLING_MIE      = 0.001  * ( 1.0 - 0.179862 );


test( "two opposite parameter changes leave the summed signature unchanged, so a scalar signature misses them", () => {
    const atmosphere = new Atmosphere();
    const lut = syncLUTParameters( atmosphere );
    const before = extinctionSum( lut );

    atmosphere.setGroundRayleigh( CANCELLING_RAYLEIGH );
    atmosphere.setGroundMie( CANCELLING_MIE );
    lut._syncLUTParameters();

    // 合算値では差が許容差 (1e-6) に埋もれる = スカラー署名では焼き直しが走らない条件。
    expect( Math.abs( extinctionSum( lut ) - before ) ).toBeLessThan( 1e-6 );
} );


test( "the per-term signature still marks the transmittance and MS LUTs dirty", () => {
    const atmosphere = new Atmosphere();
    const lut = syncLUTParameters( atmosphere );
    // 初回同期は必ず dirty になるので、変化検出だけを見るために落としておく。
    lut._transmittance_dirty = false;
    lut._multi_scattering_dirty = false;

    atmosphere.setGroundRayleigh( CANCELLING_RAYLEIGH );
    atmosphere.setGroundMie( CANCELLING_MIE );
    lut._syncLUTParameters();

    expect( lut._transmittance_dirty ).toBe( true );
    expect( lut._multi_scattering_dirty ).toBe( true );
} );


test( "an unchanged parameter set does not mark the LUTs dirty", () => {
    const atmosphere = new Atmosphere();
    const lut = syncLUTParameters( atmosphere );
    lut._transmittance_dirty = false;
    lut._multi_scattering_dirty = false;

    lut._syncLUTParameters();

    expect( lut._transmittance_dirty ).toBe( false );
    expect( lut._multi_scattering_dirty ).toBe( false );
} );


test( "signature comparison treats an uninitialised (NaN) previous value as changed", () => {
    const current  = new Float64Array( AtmosphereLUT.SIGNATURE_LENGTH );
    const previous = new Float64Array( AtmosphereLUT.SIGNATURE_LENGTH ).fill( Number.NaN );

    expect( AtmosphereLUT._signatureChanged( current, previous ) ).toBe( true );

    AtmosphereLUT._copySignature( current, previous );
    expect( AtmosphereLUT._signatureChanged( current, previous ) ).toBe( false );
} );


test( "signature comparison ignores differences within the epsilon", () => {
    const current  = new Float64Array( AtmosphereLUT.SIGNATURE_LENGTH );
    const previous = new Float64Array( AtmosphereLUT.SIGNATURE_LENGTH );

    current[7] = AtmosphereLUT.SIGNATURE_EPSILON * 0.5;
    expect( AtmosphereLUT._signatureChanged( current, previous ) ).toBe( false );

    current[7] = AtmosphereLUT.SIGNATURE_EPSILON * 2.0;
    expect( AtmosphereLUT._signatureChanged( current, previous ) ).toBe( true );
} );


// --- Transmittance LUT の半テクセル再マップ (Bruneton 2017) ----------------
//
// LUT を引く 6 本のシェーダーと、焼く 1 本のシェーダーは、同じ寸法定数と同じ
// 再マップ式を使っていないと encode/decode の対が崩れる。寸法は TS 側の定数と
// 独立に書かれているため (シェーダーへ uniform で渡していない)、突き合わせる。

const SHADER_DIR = path.join( __dirname, "..", "src", "shader" );

/** LUT を引く側 (encode)。unit range → テクセル中心へ再マップして texture() を呼ぶ */
const TRANSMITTANCE_ENCODE_SHADERS = [
    "common/atmosphere_math.glsl",
    "common/atmosphere_ground.glsl",
    "atmosphere.frag",
    "sun.vert",
    "moon.vert",
];

/** LUT を焼く側 (decode)。テクセル中心 → unit range へ逆変換する */
const TRANSMITTANCE_DECODE_SHADER = "atmosphere_transmittance_lut.frag";

function readShader( name ) {
    return fs.readFileSync( path.join( SHADER_DIR, name ), "utf8" );
}

test.each( TRANSMITTANCE_ENCODE_SHADERS )(
    "%s reads the transmittance LUT size from the shared MAPRAY_ macro and does not redefine it",
    name => {
        // 寸法は ShaderConstants.TRANSMITTANCE_LUT_SIZE の 1 箇所。AtmosphereLUT の確保サイズも同じ定数を読む。
        const source = readShader( name );
        expect( source ).toMatch( /MAPRAY_TRANSMITTANCE_LUT_SIZE/ );
        expect( source ).not.toMatch( /TRANSMITTANCE_LUT_SIZE\s*=/ );
    }
);

test.each( TRANSMITTANCE_ENCODE_SHADERS )(
    "%s remaps the unit range onto texel centres before sampling",
    name => {
        const source = readShader( name );
        // 0.5/N + x·(1 − 1/N)。この形が無いと端の半テクセルが clamp で飽和する。
        expect( source ).toMatch( /0\.5\s*\/\s*\w*TRANSMITTANCE_LUT_SIZE/ );
        expect( source ).toMatch( /\(\s*1\.0\s*-\s*1\.0\s*\/\s*\w*TRANSMITTANCE_LUT_SIZE\s*\)/ );
        // 再マップを通さない生の texture 参照が残っていないこと。
        expect( source ).not.toMatch( /texture2?D?\(\s*u_transmittance_lut,\s*vec2\(\s*clamp/ );
    }
);

test( "the transmittance LUT bake shader inverts the same remap", () => {
    const source = readShader( TRANSMITTANCE_DECODE_SHADER );
    expect( source ).toMatch( /transmittance_lut_unit_range\(\s*uv\s*\)/ );

    // decode は共通ヘッダ (atmosphere_math.glsl) の逆変換をそのまま使う。
    const header = readShader( "common/atmosphere_math.glsl" );
    expect( header ).toMatch( /vec2\s+transmittance_lut_unit_range\(/ );
} );


test( "the WGSL aerial perspective atlas puts each screen row on the texel row the GLSL bake does", () => {
    // 地表の WGSL は GL と同じ向き (原点が左下) の画面座標でアトラスをサンプリングするので、ベイクする側もテクセル行から
    // 画面 UV を GL の実装と同じ式で求めなければ、画面の上下が逆の視線の空気遠近をサンプリングする
    const screenUv = ( source, axis ) => {
        const m = source.match( new RegExp( `(?:float|let)\\s+screen_uv_${axis}\\s*=\\s*([^;]+);` ) );
        return m ? m[1].replace( /u_draw\./g, "" ).replace( /\s+/g, "" ) : null;
    };
    const glsl = readShader( "atmosphere_aerial_perspective_lut.frag" );
    const wgsl = readShader( "wgsl/atmosphere_aerial_perspective_lut.frag.wgsl" );
    for ( const axis of [ "x", "y" ] ) {
        expect( screenUv( glsl, axis ) ).not.toBeNull();
        expect( screenUv( wgsl, axis ) ).toEqual( screenUv( glsl, axis ) );
    }

    const surface = readShader( "wgsl/surface.frag.wgsl" );
    expect( surface ).toMatch( /let\s+fc\s*=\s*mapray_gl_frag_coord\(/ );
    expect( surface ).toMatch( /mapray_atmosphere_compose_AP_linear\(\s*fc,/ );
} );


// --- 薄明の月照度と動的 LUT の署名 -----------------------------------------
//
// 月の実効照度は太陽仰角で連続に変わる (暗順応の係数)。署名にそのまま入れると、
// 太陽が方向しきい値未満しか動かないフレームでも署名が動き、薄明の間は毎フレーム
// SkyView・月 SkyView・AP の全量ベイクになる。

function twilightLUT( sin_sun_elevation ) {
    const cos = Math.sqrt( 1.0 - sin_sun_elevation * sin_sun_elevation );
    const view_to_gocs = new Float64Array( 16 );
    view_to_gocs[14] = BOTTOM * 1000.0;   // 天頂 = +Z
    const viewer = {
        atmosphere: new Atmosphere(),
        moon: new Moon(),
        sun: { sun_direction: [ cos, 0.0, sin_sun_elevation ], illuminance: 1.0 },
        camera: { view_to_gocs },
    };
    const stub = Object.assign( Object.create( AtmosphereLUT.prototype ), {
        _viewer: viewer,
        _lut_rayleigh_scattering:   [ 0, 0, 0 ],
        _lut_mie_scattering:        [ 0, 0, 0 ],
        _lut_mie_extinction:        [ 0, 0, 0 ],
        _lut_absorption_extinction: [ 0, 0, 0 ],
        _dynamic_lut_signature:     new Float64Array( AtmosphereLUT.SIGNATURE_LENGTH ),
        _last_extinction_signature: new Float64Array( AtmosphereLUT.EXTINCTION_SIGNATURE_LENGTH ).fill( Number.NaN ),
        _ap_space_profile: false,
        _ap_camera_radius_km: BOTTOM,
        _debug_stats: {},
    } );
    stub._syncLUTParameters();
    return stub;
}

// 暗順応の遷移帯 (-9°..0°) の中ほど
const TWILIGHT_SIN = Math.sin( -4.5 * Math.PI / 180.0 );


test( "illuminance quantization is logarithmic and within half a step", () => {
    const r = AtmosphereLUT.ILLUMINANCE_QUANTUM_RATIO;
    for ( const v of [ 1e-6, 2.5e-6, 0.003, 0.05, 1.0, 17.0 ] ) {
        const q = AtmosphereLUT.quantizeIlluminance( v );
        expect( Math.abs( Math.log( q / v ) ) ).toBeLessThanOrEqual( Math.log( r ) * 0.5 + 1e-12 );
        // 量子化済みの値は不動点
        expect( AtmosphereLUT.quantizeIlluminance( q ) ).toBeCloseTo( q, 12 );
    }
    expect( AtmosphereLUT.quantizeIlluminance( 0.0 ) ).toBe( 0.0 );
    expect( AtmosphereLUT.quantizeIlluminance( -1.0 ) ).toBe( 0.0 );
    expect( AtmosphereLUT.quantizeIlluminance( Number.NaN ) ).toBe( 0.0 );
} );


test( "sub-threshold sun steps in twilight re-bake only when the moon illuminance moves a quantum", () => {
    // 1 フレーム 0.0005° (high の太陽方向しきい値 0.01° の 1/20) ずつ 100 フレーム進める。
    // 量子化しなければ 100 回すべてで署名が動く。
    const STEP_DEG = 0.0005;
    const FRAMES = 100;
    let prev = twilightLUT( TWILIGHT_SIN );
    let changes = 0;
    for ( let i = 1; i <= FRAMES; ++i ) {
        const next = twilightLUT( Math.sin( ( -4.5 + STEP_DEG * i ) * Math.PI / 180.0 ) );
        if ( AtmosphereLUT._signatureChanged( prev._dynamic_lut_signature, next._dynamic_lut_signature ) ) ++changes;
        prev = next;
    }
    const first = twilightLUT( TWILIGHT_SIN )._lut_moon_illuminance;
    const last  = prev._lut_moon_illuminance;
    expect( first ).toBeGreaterThan( 0.0 );
    // 変化の回数は照度が動いた段数 (+ 端数 1) を超えない
    const quanta = Math.abs( Math.log( last / first ) ) / Math.log( AtmosphereLUT.ILLUMINANCE_QUANTUM_RATIO );
    expect( changes ).toBeLessThanOrEqual( Math.round( quanta ) + 1 );
    expect( changes ).toBeLessThan( FRAMES / 5 );
} );


test( "a visible twilight change in moon illuminance still re-bakes", () => {
    const a = twilightLUT( TWILIGHT_SIN );
    // 0.5° で暗順応の係数は数十 % 動く
    const b = twilightLUT( Math.sin( ( -4.5 + 0.5 ) * Math.PI / 180.0 ) );
    expect( AtmosphereLUT._signatureChanged( a._dynamic_lut_signature, b._dynamic_lut_signature ) ).toBe( true );
} );


// --- LUT のパスの開閉 -----------------------------------------------------
//
// マテリアルへ値を送る処理が例外を投げても、開いたパスは閉じる。開いたままだと動的バッファが送られず、
// WebGL2 では次のパスを開けない。

test( "throw from a LUT material's parameters and check the LUT pass is ended and submitted", () => {
    const log = [];
    const glenv = {
        backend: Device.Backend.WEBGL2,
        device: {
            dynamic_buffers: {
                alloc: byte_size => ( { page: {}, byte_offset: 0, byte_size } ),
                flush: () => log.push( "flush" ),
            },
            beginRenderPass: () => {
                log.push( "begin" );
                return { end: () => log.push( "end" ) };
            },
            submit: () => log.push( "submit" ),
        },
    };
    const lut = Object.assign( Object.create( AtmosphereLUT.prototype ), {
        _glenv:     glenv,
        _lut_pass:  new DrawPass( glenv ),
        _quad_draw: new PostProcessQuad.QuadDrawSource( new PostProcessQuad.QuadGeometry( { createBuffer: () => ( { write() {} } ) } ) ),
    } );
    const material = { draw_uniforms: null, beginRecording() {}, endRecording: () => new Map() };
    const option = { bind_group_layouts: [] };
    const fbo = { targets: {} };

    expect( () => lut._encodeLut( {}, option, { byte_size: 16 }, fbo, material,
                                  () => { throw new Error( "parameters" ); } ) ).toThrow( "parameters" );
    expect( log ).toEqual( [ "begin", "flush", "end", "submit" ] );
} );
