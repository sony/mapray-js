/**
 * 風速から水面パラメータを導く。
 *
 * 波高・波長・位相速度・周期・白波の量は独立ではなく、風速ひとつで決まる。
 * それぞれを自由なノブとして持つと、組み合わせが物理的にありえない海面に
 * なるうえ、スペクトルの形を変えたときに閾値が意味を失う。
 *
 * ここは純関数だけを置く。状態を持たないので、呼び出し側が「風速から作る」
 * 「値を直に置く」のどちらを選んでもよい。
 */
namespace WaterWaveSpectrum {


/** 重力加速度 (m/s^2)。 */
const G = 9.81;

/**
 * 波の場が線形和から作る散らばり。`common/water_wave.glsl` の同名の定数と
 * 一致していなければならない。単体テストで突き合わせる。
 */
const WAVE_HEIGHT_RMS = 0.1500;
const WAVE_SLOPE_RMS  = 0.4563;

/** 尖鋭度の効きが頭打ちの半分に達する値。シェーダーの SHARPNESS_HALF と同じ。 */
const SHARPNESS_HALF = 8.0;

/**
 * 尖鋭度 1 のときの傾きと曲率の RMS。u_wave_height·kb (曲率は kb^2) で
 * 割ったあとの無次元量で、テーブルのモンテカルロ評価による。
 * `common/water_wave.glsl` の FOAM_SLOPE_RMS_BASE / FOAM_CURV_RMS_BASE と
 * 一致していなければならない。
 */
const SLOPE_RMS_BASE = 0.4467;
const CURV_RMS_BASE  = 0.1080;

/**
 * 完全発達した海の無次元ピーク周波数 f_p U/g と無次元エネルギー E g^2/U^4。
 * Pierson-Moskowitz の観測を海面から 10m の風速で解析し直した値 (Alves, Banner, Young 2003, 式 17)。
 */
const PEAK_NU_FD    = 0.123;
const ENERGY_EPS_FD = 4.02e-3;

/** 完全発達した海の波齢 c_p/U = 1/(2 pi v)。約 1.29。 */
const WAVE_AGE_FD = 1.0 / ( 2.0 * Math.PI * PEAK_NU_FD );

/**
 * 無次元 fetch から波齢を出す係数。
 *
 * JONSWAP の無次元ピーク周波数 f_p U/g = 3.5 X^-0.33 を波齢 c_p/U = 1/(2 pi v)
 * へ直したもので、1/(7 pi)。
 */
const AGE_PER_FETCH = 1.0 / ( 7.0 * Math.PI );


/**
 * 波長と風速から導いた水面パラメータ。
 *
 * @internal
 */
export interface Derived {
    /** 線形和を実寸へ写す倍率 (m) */
    wave_height: number;
    /** 基準波長の位相速度 (m/s) */
    wave_speed: number;
    /** 有義波高 (m) */
    significant_wave_height: number;
    /** 波齢 c_p/U。約 1.29 で完全発達 */
    wave_age: number;
    /** 白波の被覆率 [0, 1] */
    whitecap_coverage: number;
    /** 波の場の傾き RMS (rad) */
    slope_rms: number;
}


/**
 * 完全発達した海のピーク角周波数 (rad/s)。
 *
 * wind_speed : 海面から 10m の風速 (m/s)
 *
 * @internal
 */
export function peakAngularFrequency( wind_speed: number ): number
{
    return 2.0 * Math.PI * PEAK_NU_FD * G / Math.max( wind_speed, 0.1 );
}


/**
 * ピーク波長 (m)。深水波の分散 omega^2 = g k による。
 *
 * @internal
 */
export function peakWavelength( wind_speed: number ): number
{
    const w = peakAngularFrequency( wind_speed );
    return 2.0 * Math.PI * G / ( w * w );
}


/**
 * ピーク周期 (秒)。
 *
 * @internal
 */
export function peakPeriod( wind_speed: number ): number
{
    return 2.0 * Math.PI / peakAngularFrequency( wind_speed );
}


/**
 * 完全発達した海の有義波高 (m)。H_s = 4 sqrt(E) で、約 0.254 U^2/g。
 *
 * @internal
 */
export function significantWaveHeight( wind_speed: number ): number
{
    return 4.0 * Math.sqrt( ENERGY_EPS_FD ) * wind_speed * wind_speed / G;
}


/**
 * 深水波の位相速度 (m/s)。
 *
 * シェーダーの `wave_speed` は基準波長の位相速度で、他の成分は sqrt(波長比)
 * 倍で進む。
 *
 * @internal
 */
export function phaseSpeed( wavelength: number ): number
{
    return Math.sqrt( G * Math.max( wavelength, 0.01 ) / ( 2.0 * Math.PI ) );
}


/**
 * 白波の被覆率 [0, 1]。
 *
 * Monahan と O'Muircheartaigh の風速べき乗則。6m/s あたりから立ち上がり、
 * 12m/s で 1% を超える。
 *
 * @internal
 */
export function whitecapCoverage( wind_speed: number ): number
{
    return Math.min( 3.84e-6 * Math.pow( Math.max( wind_speed, 0.0 ), 3.41 ), 1.0 );
}


/**
 * 尖鋭度ノブから Stokes プロファイルの非対称係数 q を出す。
 * シェーダーの stokesProfile と同じ式。
 *
 * @internal
 */
export function sharpnessQ( wave_sharpness: number ): number
{
    const s = wave_sharpness - 1.0;
    return Math.min( Math.max( 0.5 * s / Math.max( s + SHARPNESS_HALF, 1e-3 ), 0.0 ), 0.5 );
}


/**
 * 白波の判定に使う傾きの RMS。`wave_height * kb` で割ったあとの値。
 *
 * 傾きも曲率も線形和に Stokes プロファイルの微分 (df) と tanh の微分 (dS) を
 * 掛けたものなので、尖鋭度を変えると 1.45 倍動く。生の値に閾値を置くと、波の
 * 形だけ変えたつもりで白波の量が変わる。
 *
 * @internal
 */
export function slopeRms( wave_sharpness: number ): number
{
    return SLOPE_RMS_BASE / ( 1.0 + sharpnessQ( wave_sharpness ) );
}


/**
 * 稜線判定に使う曲率の RMS。`wave_height * kb^2` で割ったあとの値。
 *
 * @internal
 */
export function curvatureRms( wave_sharpness: number ): number
{
    return CURV_RMS_BASE / ( 1.0 + sharpnessQ( wave_sharpness ) );
}


/**
 * 完全発達した海のピーク波長 (m)。
 *
 * wind_speed : 海面から 10m の風速 (m/s)
 *
 * @internal
 */
export function fullyDevelopedWavelength( wind_speed: number ): number
{
    const u = Math.max( wind_speed, 0.1 );
    return 2.0 * Math.PI * WAVE_AGE_FD * WAVE_AGE_FD * u * u / G;
}


/**
 * 発達途上の海の有義波高 (m)。
 *
 * 波長を風速と独立に選べるようにするため、完全発達を仮定しない。JONSWAP の
 * 吹送距離成長則 (無次元エネルギーが無次元 fetch に比例し、無次元ピーク周波数が
 * その -0.33 乗) から E ∝ f_p^-3 となり、深水波の分散を通すと
 * H_s ∝ lambda^0.75。完全発達の点を固定点にして比で書く。
 *
 * 波長が完全発達の値を超える場合、その風で立った波ではなく他所から来たうねり
 * なので波高はそれ以上伸ばさない。
 *
 * @internal
 */
export function developingWaveHeight( lambda: number, wind_speed: number ): number
{
    const r = Math.min( Math.max( lambda, 0.01 ) / fullyDevelopedWavelength( wind_speed ), 1.0 );
    return significantWaveHeight( Math.max( wind_speed, 0.1 ) ) * Math.pow( r, 0.75 );
}


/**
 * 波齢 c_p/U。約 1.29 で完全発達、小さいほど若く急峻な風波。
 *
 * @internal
 */
export function waveAge( lambda: number, wind_speed: number ): number
{
    return phaseSpeed( lambda ) / Math.max( wind_speed, 0.1 );
}


/**
 * 吹送距離と風速から波齢 c_p/U を出す。
 *
 * 距離が短いほど波は若く、短く、急峻になる。十分に長ければ完全発達 (約 1.29) で
 * 頭打ちになる。
 *
 * fetch      : 風上の岸からの距離 (m)
 * wind_speed : 海面から 10m の風速 (m/s)
 *
 * @internal
 */
export function waveAgeFromFetch( fetch: number, wind_speed: number ): number
{
    const u  = Math.max( wind_speed, 0.1 );
    const xt = G * Math.max( fetch, 1.0 ) / ( u * u );
    return Math.min( AGE_PER_FETCH * Math.pow( xt, 0.33 ), WAVE_AGE_FD );
}


/**
 * 波齢を保ったまま風速に見合う波長 (m)。
 *
 * 完全発達を仮定すると 10m/s で 107m になり、地図の縮尺では水面に見えない。
 * 波齢 (c_p/U) を固定すると波長は U^2 に比例したまま係数だけが下がるので、
 * 使える大きさに収まり、位相速度は風速に比例して伸びる。
 *
 * @internal
 */
export function wavelengthAtAge( wave_age: number, wind_speed: number ): number
{
    const u = Math.max( wind_speed, 0.1 );
    const b = Math.max( wave_age, 0.01 );
    return 2.0 * Math.PI * b * b * u * u / G;
}


/**
 * 波長と風速から水面パラメータを導く。
 *
 * @internal
 */
export function derive( lambda: number, wind_speed: number ): Derived
{
    const hs = developingWaveHeight( lambda, wind_speed );

    // シェーダーの wave_height は峰から谷までの高さではなく、線形和を実寸へ
    // 写す倍率。RMS 高さ = WAVE_HEIGHT_RMS * wave_height なので、有義波高
    // (RMS の 4 倍) から逆算する。
    const wave_height = hs / ( 4.0 * WAVE_HEIGHT_RMS );

    return {
        wave_height,
        wave_speed:              phaseSpeed( lambda ),
        significant_wave_height: hs,
        wave_age:                waveAge( lambda, wind_speed ),
        whitecap_coverage:       whitecapCoverage( wind_speed ),
        slope_rms:               WAVE_SLOPE_RMS * wave_height * ( 2.0 * Math.PI / lambda ),
    };
}


} // namespace WaterWaveSpectrum


export default WaterWaveSpectrum;
