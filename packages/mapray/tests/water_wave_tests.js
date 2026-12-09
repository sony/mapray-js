// 波のスペクトルと、そこから出した定数の検証。
//
// water_wave.glsl の #define はテーブルから計算した値だが、テーブルを直せば
// 手で入れ直さない限りずれる。ずれても絵は出るので気づけない。ここで
// テーブルから計算し直して突き合わせる。

import fs from "fs";
import path from "path";

import WaterWaveSpectrum from "../dist/es/WaterWaveSpectrum";
import WaterPainter from "../dist/es/WaterPainter";

const GLSL = fs.readFileSync(
    path.join( __dirname, "..", "src", "shader", "common", "water_wave.glsl" ), "utf8" );


/** #define の数値。 */
function glslDefine( name )
{
    const m = GLSL.match( new RegExp( "#define\\s+" + name + "\\s+([-+0-9.eE]+)" ) );
    if ( !m ) throw new Error( `#define ${name} が無い` );
    return parseFloat( m[1] );
}


/** vec4 テーブルを読む。1 行 = 4 成分。 */
function vec4Table( name )
{
    const head = GLSL.indexOf( `const vec4 ${name}[` );
    if ( head < 0 ) throw new Error( `${name} テーブルが無い` );
    const body = GLSL.slice( head, GLSL.indexOf( ");", head ) );
    const rows = [ ...body.matchAll(
        /vec4\(\s*([-+0-9.]+),\s*([-+0-9.]+),\s*([-+0-9.]+),\s*([-+0-9.]+)\s*\)/g ) ];
    return rows.map( r => r.slice( 1 ).map( Number ) );
}


/** WAVE_A テーブル。1 行 = [dir.x, dir.y, 波長比, 振幅]。 */
function waveTable()
{
    return vec4Table( "WAVE_A" );
}


/** WaterPainter.ts の既定パラメータ。 */
function painterDefault( name )
{
    const src = fs.readFileSync(
        path.join( __dirname, "..", "src", "WaterPainter.ts" ), "utf8" );
    const m = src.match( new RegExp( "^\\s+" + name + ":\\s*([-+0-9.]+)\\s*,", "m" ) );
    if ( !m ) throw new Error( `WaterPainter の既定 ${name} が無い` );
    return parseFloat( m[1] );
}


/**
 * waveField() の線形部を JS で回して、白波の判定に入る 2 つの量の分布を出す。
 *
 * 追うのは水面の位置に対する統計なので、位相ゆらぎ (PHASE_EPS のノイズ) と
 * 波間変位 (WAVE_WARP) は入れない。群の包絡 (waveGroup、0.55〜1) も入れない。
 * シェーダーは閾値の手前で包絡を掛けるので、閾値に入る量はここより小さい。
 *
 * 返す 2 つは、包絡を除けば water.frag が閾値を当てる sigma 単位の量:
 *   slope = length(hg.yz) / (u_wave_height * kb * rms.x)
 *   curv  = crest_curv    / (u_wave_height * kb^2 * rms.y)
 * u_wave_height と kb は約分されるので、テーブルと尖鋭度だけで決まる。
 */
function simulateFoamField( sharpness, count = 40000 )
{
    const A = vec4Table( "WAVE_A" );
    const B = vec4Table( "WAVE_B" );
    const NORM     = glslDefine( "WAVE_LINEAR_NORM" );
    const LAM_MIN  = glslDefine( "FOAM_CURV_LAM_MIN" );
    const q        = WaterWaveSpectrum.sharpnessQ( sharpness );
    const sc       = 1.0 / ( 1.0 + q );
    const slope_rms = WaterWaveSpectrum.slopeRms( sharpness );
    const curv_rms  = WaterWaveSpectrum.curvatureRms( sharpness );

    const slope = [];
    const curv  = [];
    // 位相が波ごとに無理数比で回るので、格子ではなく加法的な低食い違い列で
    // 場所を選ぶ。乱数と違って結果が再現する。
    for ( let n = 1; n <= count; ++n ) {
        const x = ( ( n * 0.7548776662 ) % 1 ) * 2000;
        const y = ( ( n * 0.5698402909 ) % 1 ) * 2000;

        let acc_h = 0, gx = 0, gy = 0, curv_lp = 0;
        for ( let i = 0; i < A.length; ++i ) {
            const lam = A[i][2];
            const k   = 1.0 / lam;              // kb で正規化した波数
            const th  = k * ( A[i][0] * x + A[i][1] * y ) + B[i][0];
            const sn  = Math.sin( th ), cs = Math.cos( th ), amp = A[i][3];
            acc_h += amp * sn;
            gx    += amp * cs * k * A[i][0];
            gy    += amp * cs * k * A[i][1];
            // 稜線の判定は長波だけから積む (FOAM_CURV_LAM_MIN)。
            if ( lam >= LAM_MIN ) curv_lp -= amp * sn * k * k;
        }

        const inv = 1.0 / NORM;
        const S   = Math.tanh( acc_h * inv );
        const dS  = ( 1.0 - S * S ) * inv;
        const df  = sc * ( 1.0 + 2.0 * q * S );   // stokesProfile の 1 階微分

        slope.push( Math.hypot( gx, gy ) * df * dS / slope_rms );
        curv.push( curv_lp * df * dS / curv_rms );
    }
    return { slope, curv };
}


const rms = a => Math.sqrt( a.reduce( ( s, v ) => s + v * v, 0 ) / a.length );
const fractionAbove = ( a, t ) => a.filter( v => v > t ).length / a.length;


/**
 * 独立な正弦波の和の RMS。位相が無相関なので分散は成分ごとの和で、
 * sin の 2 乗平均が 1/2。
 */
function sumRms( amplitudes )
{
    return Math.sqrt( amplitudes.reduce( ( a, v ) => a + v * v, 0 ) / 2 );
}


describe( "wave table", () => {

    const T = waveTable();

    test( "wave table has 16 entries matching WAVE_COUNT in GLSL", () => {
        expect( T.length ).toBe( 16 );
        expect( GLSL ).toMatch( /const int WAVE_COUNT = 16;/ );
    } );

    test( "wave directions are unit vectors", () => {
        for ( const [ x, y ] of T ) {
            expect( Math.hypot( x, y ) ).toBeCloseTo( 1.0, 5 );
        }
    } );

    test( "wavelength ratios are in descending order", () => {
        for ( let i = 1; i < T.length; ++i ) {
            expect( T[i][2] ).toBeLessThan( T[i - 1][2] );
        }
    } );

    test( "waves with aligned directions do not have integer wavenumber ratios", () => {
        // 波数比が整数だと干渉パターンが閉じて菱形の格子に見える。ただし
        // 閉じるのは進行方向が揃っている組だけで、向きが違えば波front が
        // 交差するので繰り返しにならない。
        for ( let i = 0; i < T.length; ++i ) {
            for ( let j = i + 1; j < T.length; ++j ) {
                const cos = T[i][0] * T[j][0] + T[i][1] * T[j][1];
                if ( cos < Math.cos( 15 * Math.PI / 180 ) ) continue;
                const r = T[i][2] / T[j][2];
                for ( const h of [ 2, 3, 4 ] ) {
                    expect( Math.abs( r - h ) ).toBeGreaterThan( 0.02 );
                }
            }
        }
    } );

    test( "WAVE_LINEAR_NORM normalizes the table to WAVE_SLOPE_RMS slope RMS", () => {
        // 高さで正規化するとスペクトルを変えたときに傾きが数倍動き、水面が
        // 鏡面で白飛びする。
        const slope = sumRms( T.map( w => w[3] / w[2] ) );
        const norm  = glslDefine( "WAVE_LINEAR_NORM" );
        expect( slope / norm ).toBeCloseTo( glslDefine( "WAVE_SLOPE_RMS" ), 3 );
    } );

    test( "WAVE_HEIGHT_RMS matches the height RMS of the table", () => {
        const norm = glslDefine( "WAVE_LINEAR_NORM" );
        expect( sumRms( T.map( w => w[3] ) ) / norm )
            .toBeCloseTo( glslDefine( "WAVE_HEIGHT_RMS" ), 3 );
    } );

    test( "longer waves have narrower directional spread (Mitsuyasu cos^2s(theta/2) trend)", () => {
        // s = 10 * lambda^1.25、RMS 広がり = sqrt(2/(s+1))。長波ほど峰が長い。
        const spread = w => Math.abs( Math.atan2( w[1], w[0] ) );
        const long  = T.filter( w => w[2] >= 0.8 );
        const short = T.filter( w => w[2] <  0.2 );
        const mean = a => a.reduce( ( s, w ) => s + spread( w ), 0 ) / a.length;
        expect( mean( long ) ).toBeLessThan( mean( short ) );
        // うねりは +-8 度以内、風波は広く散る。
        for ( const w of long )  expect( spread( w ) ).toBeLessThan( 8 * Math.PI / 180 );
        expect( Math.max( ...short.map( spread ) ) ).toBeGreaterThan( 20 * Math.PI / 180 );
    } );

} );


describe( "curvature normalization", () => {

    test( "curvature RMS depends on sharpness, so FOAM_CURV_NORM cannot be a constant", () => {
        // 曲率は線形和に Stokes プロファイルの微分を掛けたもので、尖鋭度ノブが
        // 1 から 100 まで動くと大きさが 1.4 倍変わる。定数で持つと foam_crest の
        // 閾値が尖鋭度に引きずられる。
        const lo = WaterWaveSpectrum.curvatureRms( 1.0 );
        const hi = WaterWaveSpectrum.curvatureRms( 100.0 );
        expect( lo / hi ).toBeGreaterThan( 1.35 );
    } );

    test( "GLSL foam RMS base constants match WaterWaveSpectrum slope and curvature RMS", () => {
        // シェーダーは尖鋭度から傾きと曲率の RMS を出す。係数がずれると
        // foam_slope / foam_crest の目盛りが JS 側の導出と食い違う。
        expect( GLSL ).toMatch( /vec2\s+foamFieldRms\(\)/ );
        expect( glslDefine( "FOAM_SLOPE_RMS_BASE" ) )
            .toBeCloseTo( WaterWaveSpectrum.slopeRms( 1.0 ), 5 );
        expect( glslDefine( "FOAM_CURV_RMS_BASE" ) )
            .toBeCloseTo( WaterWaveSpectrum.curvatureRms( 1.0 ), 5 );
    } );

    test( "foam crest and steepness tests are expressed in sigma units in both shader passes", () => {
        // 生の傾き・曲率に閾値を置くと wave_height / wave_length / 尖鋭度を
        // 変えるたびに白波の量が変わる。両方の閾値が foamFieldRms() で割った
        // 値に当たっていることを見る。判定は共有ファイルに 1 つだけあり、
        // 見える水面と泡の焼き込みが同じものを通る。
        expect( GLSL ).toMatch( /vec2\s+rms\s*=\s*foamFieldRms\(\)/ );
        // 傾き: length(hg.yz) / (u_wave_height * kb * rms.x)
        expect( GLSL ).toMatch(
            /s_sigma\s*=\s*length\(\s*hg\.yz\s*\)\s*\/\s*max\(\s*u_wave_height\s*\*\s*kb\s*\*\s*rms\.x/ );
        expect( GLSL ).toMatch( /steep\s*=\s*smoothstep\(\s*slope_th,\s*1\.6\s*\*\s*slope_th,\s*s_sigma\s*\)/ );
        // 曲率: crest_curv / (u_wave_height * kb * kb * rms.y)
        expect( GLSL ).toMatch(
            /norm\s*=\s*max\(\s*u_wave_height\s*\*\s*kb\s*\*\s*kb\s*\*\s*rms\.y/ );
        expect( GLSL ).toMatch( /curv\s*=\s*max\(\s*crest_curv\s*\/\s*norm/ );
        // 代入先まで見る。式の存在だけだと、左辺 2 つを入れ替えて crest と steep を
        // 取り違えても通ってしまう。
        expect( GLSL ).toMatch(
            /crest\s*=\s*smoothstep\(\s*crest_th,\s*crest_th\s*\+\s*FOAM_CREST_SOFT,\s*curv\s*\)/ );

        // 砕波させる範囲も両パスで揃っている。片方だけ変えると、焼き付け側が帯の外の
        // 外挿水深から白波を作るなど、見えている水面と泡がずれる。
        const surface = fs.readFileSync(
            path.join( __dirname, "..", "src", "shader", "water.frag" ), "utf8" );
        const bake = fs.readFileSync(
            path.join( __dirname, "..", "src", "shader", "water_foam.frag" ), "utf8" );
        // 距離が 1 (沖) なら砕波させない。実測の海底なら帯の外でも判定する。
        expect( surface ).toMatch( /shore\.z < 1\.0 \|\| u_seabed_real/ );
        expect( bake ).toMatch( /t\.z < 1\.0 \|\| u_foam_seabed_real/ );

        // 定義側の引数の順も押さえる。呼び出し側だけを見ると、定義の引数名を
        // 入れ替えるだけで両方のパスの閾値が入れ替わり、それを見逃す。
        const def = GLSL.match( /void foamCrestSteep\(([^)]*)\)/ );
        expect( def ).not.toBeNull();
        expect( def[1].indexOf( "crest_th" ) ).toBeLessThan( def[1].indexOf( "slope_th" ) );

        // 両方のパスが、同じ閾値を同じ順で渡してその関数を呼んでいる。閾値は 2 つとも
        // float なので、入れ替えてもコンパイルは通ってしまう。
        //
        // 局所変数の名前は見ない。名前を書き写すと、リネームや改行を変えただけで
        // 振る舞いが何も変わらないまま赤くなる。
        for ( const f of [ "water.frag", "water_foam.frag" ] ) {
            const src = fs.readFileSync(
                path.join( __dirname, "..", "src", "shader", f ), "utf8" );
            const call = src.match( /foamCrestSteep\(([^)]*)\)/ );
            expect( [ f, call !== null ] ).toEqual( [ f, true ] );
            const args = call[1];
            expect( [ f, args.indexOf( "u_foam_crest" ) >= 0 ] ).toEqual( [ f, true ] );
            expect( [ f, args.indexOf( "u_foam_crest" ) < args.indexOf( "u_foam_slope" ) ] )
                .toEqual( [ f, true ] );
            // 正規化の基準を自前で持ち直していないこと。持つと共有した意味が無い。
            // 関数を呼ぶこと自体は禁じない (sigma を可視化する用途があり得る)。
            expect( [ f, /FOAM_(SLOPE|CURV)_RMS_BASE\s*[0-9]/.test( src ) ] )
                .toEqual( [ f, false ] );
        }
    } );

    test.each( [ 1.0, 8.8, 100.0 ] )(
        "slope and curvature fields are normalized to RMS 1 sigma at sharpness %p", sharpness => {
        // FOAM_SLOPE_RMS_BASE / FOAM_CURV_RMS_BASE はテーブルのモンテカルロ
        // 評価による値なので、テーブルを直すとずれる。ずれると閾値の目盛りが
        // sigma でなくなり、白波の量が波の形に引きずられる。ここでは同じ場を
        // JS で回して、正規化後の RMS が 1 に戻ることで両定数を検証する。
        // シェーダーは 1/(1+q) 比例で済ませているので尖鋭度 100 で最大 1.1% ずれる。閾値はその幅を許す。
        const f = simulateFoamField( sharpness );
        expect( Math.abs( rms( f.slope ) - 1.0 ) ).toBeLessThan( 0.015 );
        expect( Math.abs( rms( f.curv ) - 1.0 ) ).toBeLessThan( 0.015 );
    } );

    test( "default foam thresholds lie within the range reached by the field", () => {
        // 閾値が場の最大値を超えると白波が一度も出ず、低すぎると水面全体が
        // 白く飽和する。どちらも絵は出るのでテストでしか気づけない。
        const sharpness  = painterDefault( "wave_sharpness" );
        const foam_slope = painterDefault( "foam_slope" );
        const foam_crest = painterDefault( "foam_crest" );
        const soft       = glslDefine( "FOAM_CREST_SOFT" );
        const f = simulateFoamField( sharpness );

        // 稜線の曲率は 2 sigma あたりで頭打ちになる (長波 3 本の和なので裾が短い)。
        const curv_max = Math.max( ...f.curv );
        expect( curv_max ).toBeGreaterThan( 1.8 );
        expect( curv_max ).toBeLessThan( 2.5 );

        // 峰の判定は開ききる所がある一方、水面の大半では閉じている。
        expect( foam_crest + soft ).toBeLessThan( curv_max );
        expect( fractionAbove( f.curv, foam_crest + soft ) ).toBeLessThan( 0.10 );
        expect( fractionAbove( f.curv, foam_crest ) ).toBeGreaterThan( 0.05 );
        expect( fractionAbove( f.curv, foam_crest ) ).toBeLessThan( 0.60 );

        // 傾きの判定も同様。こちらは全波から積むので裾が長い。
        expect( 1.6 * foam_slope ).toBeLessThan( Math.max( ...f.slope ) );
        expect( fractionAbove( f.slope, 1.6 * foam_slope ) ).toBeGreaterThan( 0.05 );
        expect( fractionAbove( f.slope, 1.6 * foam_slope ) ).toBeLessThan( 0.60 );
    } );

} );


describe( "fully developed sea (Pierson-Moskowitz observations, 10 m wind speed)", () => {

    // Alves, Banner, Young (2003) 式 17: f_p U10/g = 0.123、E g^2/U10^4 = 4.02e-3。
    // 周期 T = 1/f_p、深水波の波長 g T^2 / 2pi、有義波高 4 sqrt(E)。
    const g = 9.81;
    test.each( [ 5, 10, 20 ] )( "U10 = %d m/s", u => {
        const T = u / ( 0.123 * g );
        expect( WaterWaveSpectrum.peakPeriod( u ) ).toBeCloseTo( T, 6 );
        expect( WaterWaveSpectrum.peakWavelength( u ) ).toBeCloseTo( g * T * T / ( 2.0 * Math.PI ), 6 );
        expect( WaterWaveSpectrum.significantWaveHeight( u ) ).toBeCloseTo( 4.0 * Math.sqrt( 4.02e-3 ) * u * u / g, 6 );
    } );

    test( "phase speed follows deep-water dispersion", () => {
        // c = sqrt(g lambda / 2pi)。波長が 4 倍なら速度は 2 倍。
        const c1 = WaterWaveSpectrum.phaseSpeed( 10 );
        const c4 = WaterWaveSpectrum.phaseSpeed( 40 );
        expect( c4 / c1 ).toBeCloseTo( 2.0, 3 );
    } );

    test( "phase speed at the peak wavelength is proportional to wind speed", () => {
        // 完全発達した海では波齢 c/U = 1/(2pi f_p U/g) = 1/(2pi 0.123) が一定。
        for ( const u of [ 5, 10, 15, 20 ] ) {
            const c = WaterWaveSpectrum.phaseSpeed( WaterWaveSpectrum.peakWavelength( u ) );
            expect( c / u ).toBeCloseTo( 1.0 / ( 2.0 * Math.PI * 0.123 ), 6 );
        }
    } );

    test( "whitecap coverage rises from around 6 m/s", () => {
        expect( WaterWaveSpectrum.whitecapCoverage( 3 ) ).toBeLessThan( 0.002 );
        expect( WaterWaveSpectrum.whitecapCoverage( 12 ) ).toBeGreaterThan( 0.01 );
        expect( WaterWaveSpectrum.whitecapCoverage( 20 ) ).toBeGreaterThan( 0.05 );
    } );

} );


describe( "developing sea", () => {

    test( "developing wave height equals the PM significant wave height at the fully developed wavelength", () => {
        for ( const u of [ 5, 10, 20 ] ) {
            const lam = WaterWaveSpectrum.fullyDevelopedWavelength( u );
            expect( WaterWaveSpectrum.developingWaveHeight( lam, u ) )
                .toBeCloseTo( WaterWaveSpectrum.significantWaveHeight( u ), 6 );
            expect( WaterWaveSpectrum.waveAge( lam, u ) ).toBeCloseTo( 1.0 / ( 2.0 * Math.PI * 0.123 ), 6 );
        }
    } );

    test( "wave height does not grow beyond the fully developed wavelength", () => {
        // その風で立った波ではなく他所から来たうねりなので、風速では説明できない。
        const u = 5;
        const lam = WaterWaveSpectrum.fullyDevelopedWavelength( u );
        expect( WaterWaveSpectrum.developingWaveHeight( 10 * lam, u ) )
            .toBeCloseTo( WaterWaveSpectrum.developingWaveHeight( lam, u ), 6 );
    } );

    test( "stronger wind gives steeper waves at the same wavelength", () => {
        // 若い風波ほど急峻という観測に合う。H_s は固定波長で sqrt(U) に比例する。
        const s = [ 5, 10, 20 ].map( u => WaterWaveSpectrum.derive( 6.07, u ).slope_rms );
        expect( s[1] ).toBeGreaterThan( s[0] );
        expect( s[2] ).toBeGreaterThan( s[1] );
        expect( s[1] / s[0] ).toBeCloseTo( Math.SQRT2, 1 );
    } );

    test.each( [ 1, 3, 5, 8, 10, 15, 20, 30 ] )( "slope RMS stays below the breaking limit at U = %d m/s", u => {
        // Stokes の限界急峻度は峰の角 120 度 = 傾き 0.58。場の RMS 傾きが
        // これを超えると水面全体が砕けていることになり、白波の判定が飽和する。
        const d = WaterWaveSpectrum.derive( 6.07, u );
        expect( d.slope_rms ).toBeGreaterThan( 0.0 );
        expect( d.slope_rms ).toBeLessThan( 0.58 );
    } );

    test( "default wind speed reproduces the 0.65 m wave height at 6.07 m wave length as a young wind sea", () => {
        // 既定の風速は見た目で決めた波 (wave_length 6.07 / wave_height 0.65) の波高から
        // 逆算した (白波の較正 8.64 もこの風速を使う)。完全発達なら誇張が要るが、
        // 波齢で見れば発達途上の風波に収まる。
        const d = WaterWaveSpectrum.derive( 6.07, WaterPainter.DEFAULT_WIND_SPEED );
        expect( d.wave_height ).toBeCloseTo( 0.65, 2 );
        expect( d.wave_age ).toBeLessThan( 0.3 );
    } );

} );


describe( "constants shared with the shader", () => {

    test( "derived wave height and slope match WAVE_HEIGHT_RMS / WAVE_SLOPE_RMS in GLSL", () => {
        // 導出側はこの 2 つを使って有義波高から wave_height を逆算するので、
        // ずれると風速に対する波高が静かに狂う。
        const lam = 6.07;
        const d   = WaterWaveSpectrum.derive( lam, 10 );
        const kb  = 2 * Math.PI / lam;
        expect( d.slope_rms / ( d.wave_height * kb ) )
            .toBeCloseTo( glslDefine( "WAVE_SLOPE_RMS" ), 6 );
        // 有義波高は RMS 高さの 4 倍。
        expect( d.significant_wave_height / ( 4.0 * d.wave_height ) )
            .toBeCloseTo( glslDefine( "WAVE_HEIGHT_RMS" ), 6 );
    } );

    test( "sharpnessQ reaches 0.25 at the GLSL SHARPNESS_HALF point", () => {
        expect( WaterWaveSpectrum.sharpnessQ( 1.0 + glslDefine( "SHARPNESS_HALF" ) ) )
            .toBeCloseTo( 0.25, 6 );
    } );

} );
