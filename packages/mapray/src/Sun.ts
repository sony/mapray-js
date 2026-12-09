import GeoMath, { Vector3 } from "./GeoMath";
import { GLOW_INTENSITY_DEFAULT } from "./ShaderConstants";


/**
 * 太陽の基本情報を保持するクラス
 */
class Sun {

    /**
     * 太陽の視直径の既定値 (Degrees)。平均視直径 31.99′ = 0.5334°。
     *
     * 立体角は Ω = 2π(1 − cos(θ/2)) で 6.807e-5 sr になる。
     */
    static readonly DEFAULT_ANGULAR_DIAMETER_DEGREE = 0.5334;

    /**
     * 大気外・法線面における基準の太陽照度 [lx]。
     *
     * 太陽定数 1361 W/m² に太陽スペクトルの発光効率 約 94 lm/W を掛けた値。
     * {@link Sun.illuminance} の 1.0 がこの照度に対応する。glTF の
     * KHR_lights_punctual が directional light を lx で定義しているので、
     * 他の光源と強さを比べるときはこの定数で換算する。
     */
    static readonly SOLAR_ILLUMINANCE_LUX = 128000.0;

    /**
     * 円光の強さの既定値。`filmic-physical` プリセット (既定の見た目) の値。
     *
     * @internal
     */
    static readonly DEFAULT_GLOW_INTENSITY = GLOW_INTENSITY_DEFAULT;

    private _sun_direction: Vector3;

    private _illuminance: number;

    private _glow_intensity: number;

    private _angular_diameter_degree: number;

    /** 視直径から導かれる立体角。setAngularDiameterDegree でのみ更新する。 */
    private _solid_angle: number;

    /**
     */
    constructor()
    {
        this._sun_direction = GeoMath.createVector3( [ 0, 0, 1 ] );
        this._illuminance = 1.0;
        this._glow_intensity = Sun.DEFAULT_GLOW_INTENSITY;
        this._angular_diameter_degree = Sun.DEFAULT_ANGULAR_DIAMETER_DEGREE;
        this._solid_angle = Sun.solidAngleOf( Sun.DEFAULT_ANGULAR_DIAMETER_DEGREE );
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
     * 大気外・法線面の太陽照度 E_sun。
     *
     * 基準の太陽を 1.0 とする正規化値。空・空気遠近・地表・水面・太陽ディスクが
     * すべてこの 1 つの値を読むので、変えると全体の明るさが一様に増減する。
     *
     * 0 以上。
     *
     * @see {@link Sun.setIlluminance}
     */
    get illuminance(): number { return this._illuminance; }


    /**
     * 太陽照度を設定する。
     *
     * @param value  照度（0 以上。基準の太陽が 1.0）
     *
     * @defaultValue `1.0`
     */
    setIlluminance( value: number ): void
    {
        const v = Sun.sanitizeIlluminance( value );
        if ( v !== undefined ) this._illuminance = v;
    }


    /**
     * {@link Sun.setIlluminance} が受け付ける値に直す。受け付けない値なら `undefined`。
     *
     * Viewer に接続する前の窓口 (SunVisualizer など) が保留する値にも同じ規則を掛ける。
     *
     * @internal
     */
    static sanitizeIlluminance( value: number ): number | undefined
    {
        return Number.isFinite( value ) ? Math.max( 0.0, value ) : undefined;
    }


    /**
     * 大気外・法線面の太陽照度 [lx]。
     *
     * {@link Sun.illuminance} を {@link Sun.SOLAR_ILLUMINANCE_LUX} で換算した値で、
     * 保持している実体は正規化値のほう。KHR_lights_punctual の directional light と
     * 同じ単位なので、そちらと強さを揃えたいときに使う。
     *
     * @see {@link Sun.setIlluminanceLux}
     */
    get illuminance_lux(): number { return this._illuminance * Sun.SOLAR_ILLUMINANCE_LUX; }


    /**
     * 太陽照度を lx で設定する。
     *
     * @param value  照度 [lx]（0 以上）
     *
     * @defaultValue {@link Sun.SOLAR_ILLUMINANCE_LUX}
     */
    setIlluminanceLux( value: number ): void
    {
        this.setIlluminance( value / Sun.SOLAR_ILLUMINANCE_LUX );
    }


    /**
     * 太陽の視直径 (Degrees)。
     *
     * ディスクの見かけの大きさと、そこから導かれる立体角 ({@link Sun.solid_angle})
     * を決める。総フラックスは照度が担うので、視直径を大きくするとディスクは
     * 大きく暗くなり、地表の明るさは変わらない。
     *
     * @see {@link Sun.setAngularDiameterDegree}
     */
    get angular_diameter_degree(): number { return this._angular_diameter_degree; }


    /**
     * 太陽の視直径を設定する。
     *
     * @param value  視直径 (Degrees)。0 より大きい値
     *
     * @defaultValue {@link Sun.DEFAULT_ANGULAR_DIAMETER_DEGREE}
     */
    setAngularDiameterDegree( value: number ): void
    {
        const v = Sun.sanitizeAngularDiameterDegree( value );
        if ( v === undefined ) return;
        this._angular_diameter_degree = v;
        this._solid_angle = Sun.solidAngleOf( v );
    }


    /**
     * {@link Sun.setAngularDiameterDegree} が受け付ける値に直す。受け付けない値なら `undefined`。
     *
     * @internal
     */
    static sanitizeAngularDiameterDegree( value: number ): number | undefined
    {
        return ( Number.isFinite( value ) && value > 0.0 ) ? value : undefined;
    }


    /**
     * 太陽の周囲の円光の強さ。公開の窓口は {@link SunVisualizer.glow_intensity}。
     *
     * 可視化クラスを持たない Viewer でもプリセットの値が反映されるよう、実体は Viewer が
     * 必ず持つこちらに置く。
     *
     * @internal
     */
    get glow_intensity(): number { return this._glow_intensity; }


    /**
     * @see {@link SunVisualizer.setGlowIntensity}
     * @internal
     */
    setGlowIntensity( value: number ): void
    {
        const v = Sun.sanitizeGlowIntensity( value );
        if ( v !== undefined ) this._glow_intensity = v;
    }


    /**
     * {@link Sun.setGlowIntensity} が受け付ける値に直す。受け付けない値なら `undefined`。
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
     * ディスクの放射輝度は L = E_sun / Ω で求まる。
     *
     * @see {@link Sun.setAngularDiameterDegree}
     * @readonly
     */
    get solid_angle(): number { return this._solid_angle; }


    /**
     * 太陽ベクトル。非公開とする。APIでは、メモリー破壊が起こらない Viewer#getSunDirection を公開する。
     * @internal
     */
    get sun_direction(): Vector3 { return this._sun_direction; }


    /**
     * 太陽ベクトルの情報を設定します
     * @param direction 方向（GOCS  正規化されていること）
     */
    setSunDirection( direction: Vector3 ): void
    {
        GeoMath.copyVector3( direction, this._sun_direction );
    }


    /**
     * 太陽ベクトルの情報のコピーを取得します
     * @param dst 方向（GOCS  正規化されていること）
     * @return ベクトルのコピー（GOCS）
     */
    getSunDirection( dst: Vector3 ): Vector3
    {
        return GeoMath.copyVector3( this._sun_direction, dst );
    }

}



export default Sun;
