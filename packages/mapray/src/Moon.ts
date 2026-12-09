import GeoMath, { Vector3 } from "./GeoMath";
import {
    GLOW_INTENSITY_DEFAULT,
    MOON_NIGHT_ADAPTATION_GAIN, MOON_NIGHT_SUN_ELEVATION_DEGREE, MOON_DAY_SUN_ELEVATION_DEGREE,
} from "./ShaderConstants";


/**
 * 月の基本情報を保持するクラス
 *
 * 月は太陽と同じ 1 つの光源として扱う。照度 {@link Moon.illuminance} を
 * 空 (月 SkyView LUT)・地表・B3D・点群・水面・月ディスクの全部が読むので、
 * 消費者ごとの比は物理のまま、絶対値だけをこの 1 値で決める。
 *
 * 照度の既定値は物理満月に夜の暗順応の利得を掛けた値で、描画ではカメラ位置の
 * 太陽仰角に応じて昼は物理値まで下がる。
 */
class Moon {

    /**
     * 月の視直径の既定値 (Degrees)。平均視直径 31.09′ = 0.5181°。
     */
    static readonly DEFAULT_ANGULAR_DIAMETER_DEGREE = 0.5181;

    /**
     * 物理的な満月の照度 (太陽照度 E_sun = 1 に対する比)。約 0.32 lx / 128,000 lx。
     *
     * 昼 (太陽仰角 {@link Moon.DAY_SUN_ELEVATION_DEGREE} 以上) の月はこの値で描かれる。
     *
     * @internal
     */
    static readonly PHYSICAL_FULL_MOON_ILLUMINANCE = 2.5e-6;

    /**
     * 夜の暗順応の代わりに月光へ掛けている利得。
     *
     * 露出は太陽に合わせて固定で、HDR フレーム (RGBA16F) に夜の露出適応 (事前露出) が無い。
     * 物理値のままでは月夜の地表が fp16 の下限 (6e-5) を 250 倍下回って黒になるので、
     * 目が暗順応で得る分をこの利得として照度側で肩代わりする。全消費者が同じ値を読むので
     * 月ディスクと地表の比は物理のまま。
     *
     * @internal
     */
    static readonly NIGHT_ADAPTATION_GAIN = MOON_NIGHT_ADAPTATION_GAIN;

    /**
     * 月光の照度の既定値 (太陽照度 E_sun = 1 に対する比) = 物理満月 × 暗順応の利得 = 0.05。
     *
     * 夜 (太陽仰角 −9° 以下) にそのまま効き、昼 (0° 以上) へ向けて物理値 (約 2.5e-6) まで下がる。
     */
    static readonly DEFAULT_ILLUMINANCE = Moon.PHYSICAL_FULL_MOON_ILLUMINANCE * Moon.NIGHT_ADAPTATION_GAIN;

    /**
     * 暗順応の利得が {@link Moon.NIGHT_ADAPTATION_GAIN} に達する太陽仰角 (Degrees)。
     *
     * 順応の利得は昼の順応レベル (約 1e4 cd/m²) と薄明の空の輝度の比で決まる。晴天の空は
     * 日没 (0°) で約 1e3 cd/m²、以後 1° につき約 0.4 桁ずつ暗くなり、−9° 付近で 0.5 cd/m²
     * (= 1e4 / 20,000) を下回る。それより下では利得は頭打ち (fp16 の都合で 20,000 に固定)
     * なので、航海薄明の終わり (−12°) 以降の夜は係数 1 で描かれる。
     *
     * @internal
     */
    static readonly NIGHT_SUN_ELEVATION_DEGREE = MOON_NIGHT_SUN_ELEVATION_DEGREE;

    /**
     * 暗順応が無くなる太陽仰角 (Degrees)。日の出 (0°) で目は太陽に順応している。
     *
     * @internal
     */
    static readonly DAY_SUN_ELEVATION_DEGREE = MOON_DAY_SUN_ELEVATION_DEGREE;

    private static readonly SIN_NIGHT_SUN_ELEVATION = Math.sin( Moon.NIGHT_SUN_ELEVATION_DEGREE * GeoMath.DEGREE );

    private static readonly SIN_DAY_SUN_ELEVATION = Math.sin( Moon.DAY_SUN_ELEVATION_DEGREE * GeoMath.DEGREE );

    /**
     * 円光の強さの既定値。`filmic-physical` プリセット (既定の見た目) の値。
     *
     * @internal
     */
    static readonly DEFAULT_GLOW_INTENSITY = GLOW_INTENSITY_DEFAULT;

    private _moon_direction: Vector3;

    private _illuminance: number;

    private _glow_intensity: number;

    private _angular_diameter_degree: number;

    /** 視直径から導かれる立体角。setAngularDiameterDegree でのみ更新する。 */
    private _solid_angle: number;


    /**
     * constructor
     */
    constructor()
    {
        this._moon_direction = GeoMath.createVector3( [ 0, 0, 1 ] );
        this._illuminance = Moon.DEFAULT_ILLUMINANCE;
        this._glow_intensity = Moon.DEFAULT_GLOW_INTENSITY;
        this._angular_diameter_degree = Moon.DEFAULT_ANGULAR_DIAMETER_DEGREE;
        this._solid_angle = Moon.solidAngleOf( Moon.DEFAULT_ANGULAR_DIAMETER_DEGREE );
    }


    /**
     * 視直径 θ に対する立体角 Ω = 2π(1 − cos(θ/2)) [sr]。
     *
     * @param angular_diameter_degree  視直径 (Degrees)。0 より大きい値
     */
    static solidAngleOf( angular_diameter_degree: number ): number
    {
        const rad = angular_diameter_degree * GeoMath.DEGREE;
        return 2.0 * Math.PI * ( 1.0 - Math.cos( 0.5 * rad ) );
    }


    /**
     * 太陽仰角に応じた暗順応の係数 (1 / {@link Moon.NIGHT_ADAPTATION_GAIN} 〜 1)。
     *
     * 夜 ({@link Moon.NIGHT_SUN_ELEVATION_DEGREE} 以下) で 1、
     * 昼 ({@link Moon.DAY_SUN_ELEVATION_DEGREE} 以上) で 1 / 利得。
     * 間は利得の指数を smoothstep で補間する。順応は輝度の対数に比例するので、
     * 係数を線形に補間すると薄明のほとんどが昼と同じ値になってしまう。
     *
     * @param sin_sun_elevation  カメラ位置の天頂と太陽方向の内積 (太陽仰角の sin)
     *
     * @internal
     */
    static adaptationFactorOf( sin_sun_elevation: number ): number
    {
        const t = smoothstep( Moon.SIN_NIGHT_SUN_ELEVATION, Moon.SIN_DAY_SUN_ELEVATION, sin_sun_elevation );
        return Math.pow( Moon.NIGHT_ADAPTATION_GAIN, -t );
    }


    /**
     * 月光の照度 E_moon (太陽照度 E_sun = 1 に対する比)。夜の値。
     *
     * 空・地表・B3D・点群・水面・月ディスクがすべてこの 1 つの値を読む。
     * 描画はカメラ位置の太陽仰角で下げた値を使う。0 で月光を無効にする。
     *
     * @see {@link Moon.setIlluminance}
     */
    get illuminance(): number { return this._illuminance; }


    /**
     * 太陽仰角での実効照度 = {@link Moon.illuminance} × {@link Moon.adaptationFactorOf}。
     *
     * 描画が読むのはこの値 (`AtmosphereLighting.resolveMoonIlluminance` 経由)。
     *
     * @param sin_sun_elevation  カメラ位置の天頂と太陽方向の内積 (太陽仰角の sin)
     *
     * @internal
     */
    illuminanceAt( sin_sun_elevation: number ): number
    {
        return this._illuminance * Moon.adaptationFactorOf( sin_sun_elevation );
    }


    /**
     * 月光の照度を設定する。
     *
     * @param value  照度 (太陽照度 E_sun = 1 に対する比。0 以上)
     *
     * @defaultValue {@link Moon.DEFAULT_ILLUMINANCE}
     */
    setIlluminance( value: number ): void
    {
        const v = Moon.sanitizeIlluminance( value );
        if ( v !== undefined ) this._illuminance = v;
    }


    /**
     * {@link Moon.setIlluminance} が受け付ける値に直す。受け付けない値なら `undefined`。
     *
     * Viewer に接続する前の窓口 (Atmosphere・MoonVisualizer) が保留する値にも同じ規則を掛ける。
     *
     * @internal
     */
    static sanitizeIlluminance( value: number ): number | undefined
    {
        return Number.isFinite( value ) ? Math.max( 0.0, value ) : undefined;
    }


    /**
     * 月の視直径 (Degrees)。
     *
     * ディスクの見かけの大きさと立体角 ({@link Moon.solid_angle}) を決める。
     * 照度は変わらないので、視直径を大きくするとディスクは大きく暗くなる。
     *
     * @see {@link Moon.setAngularDiameterDegree}
     */
    get angular_diameter_degree(): number { return this._angular_diameter_degree; }


    /**
     * 月の視直径を設定する。
     *
     * @param value  視直径 (Degrees)。0 より大きい値
     *
     * @defaultValue {@link Moon.DEFAULT_ANGULAR_DIAMETER_DEGREE}
     */
    setAngularDiameterDegree( value: number ): void
    {
        const v = Moon.sanitizeAngularDiameterDegree( value );
        if ( v === undefined ) return;
        this._angular_diameter_degree = v;
        this._solid_angle = Moon.solidAngleOf( v );
    }


    /**
     * {@link Moon.setAngularDiameterDegree} が受け付ける値に直す。受け付けない値なら `undefined`。
     *
     * @internal
     */
    static sanitizeAngularDiameterDegree( value: number ): number | undefined
    {
        return ( Number.isFinite( value ) && value > 0.0 ) ? value : undefined;
    }


    /**
     * 月の周囲の円光の強さ。公開の窓口は {@link MoonVisualizer.glow_intensity}。
     *
     * 可視化クラスを持たない Viewer でもプリセットの値が反映されるよう、実体は Viewer が
     * 必ず持つこちらに置く。
     *
     * @internal
     */
    get glow_intensity(): number { return this._glow_intensity; }


    /**
     * @see {@link MoonVisualizer.setGlowIntensity}
     * @internal
     */
    setGlowIntensity( value: number ): void
    {
        const v = Moon.sanitizeGlowIntensity( value );
        if ( v !== undefined ) this._glow_intensity = v;
    }


    /**
     * {@link Moon.setGlowIntensity} が受け付ける値に直す。受け付けない値なら `undefined`。
     *
     * @internal
     */
    static sanitizeGlowIntensity( value: number ): number | undefined
    {
        return Number.isFinite( value ) ? Math.max( 0.0, value ) : undefined;
    }


    /**
     * 視直径から導かれる立体角 Ω [sr]。
     *
     * ディスクの放射輝度は L = E_moon / Ω で求まる (太陽と同じ式)。
     *
     * @see {@link Moon.setAngularDiameterDegree}
     * @readonly
     */
    get solid_angle(): number { return this._solid_angle; }


    /**
     * 月方向ベクトル。非公開とする。APIでは、メモリー破壊が起こらない Viewer#getMoonDirection を公開する。
     * @internal
     */
    get moon_direction() { return this._moon_direction; }


    /**
     * 月ベクトルの情報を設定
     * @param direction 方向（GOCS  正規化されていること）
     */
    setMoonDirection( direction: Vector3 )
    {
        GeoMath.copyVector3( direction, this._moon_direction );
    }


    /**
     * 月ベクトルの情報のコピーを取得
     * @param dst 方向（GOCS  正規化されていること）
     * @return 月ベクトルのコピー（GOCS）
     */
    getMoonDirection( dst: Vector3 ): Vector3
    {
        return GeoMath.copyVector3( this._moon_direction, dst );
    }
}


function smoothstep( edge0: number, edge1: number, x: number ): number
{
    const t = Math.min( Math.max( ( x - edge0 ) / ( edge1 - edge0 ), 0.0 ), 1.0 );
    return t * t * ( 3.0 - 2.0 * t );
}


export default Moon;
