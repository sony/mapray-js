import Light from "./Light";
import Type from "./animation/Type";
import type BindingBlock from "./animation/BindingBlock";


/**
 * スポットライト
 *
 * 円錐状に光を放つ光源である。位置はノードの world 行列の原点、向きは
 * その -Z 軸方向になる。光度 ({@link luminous_intensity}) の単位は
 * カンデラ (cd)。glTF の KHR_lights_punctual の spot に対応する。
 * コーン角は度で保持する (glTF のラジアン値はローダが変換する)。
 */
class SpotLight extends Light {

    /** @internal */
    static override readonly CLASS_NAME: string = "SpotLight";


    private _luminous_intensity: number;

    private _range: number;

    private _inner_cone_angle: number;

    private _outer_cone_angle: number;


    /**
     * 既定値 (color [1, 1, 1]、luminous_intensity 1.0、range Infinity、
     * inner_cone_angle 0 度、outer_cone_angle 45 度) のスポットライトを生成する。
     */
    constructor()
    {
        super();
        this._luminous_intensity = 1.0;
        this._range = Infinity;
        this._inner_cone_angle = 0;
        this._outer_cone_angle = 45;
        const number = Type.find( "number" );
        this._animation.addEntry( "luminous_intensity", [number], null, ( value: any ) => { this.setLuminousIntensity( value ); } );
        this._animation.addEntry( "range",              [number], null, ( value: any ) => { this.setRange( value ); } );
        this._animation.addEntry( "inner_cone_angle",   [number], null, ( value: any ) => { this.setInnerConeAngle( value ); } );
        this._animation.addEntry( "outer_cone_angle",   [number], null, ( value: any ) => { this.setOuterConeAngle( value ); } );
    }


    /**
     * アニメーションパラメータ設定
     *
     * {@link mapray.Node.animation} の position / orientation / scale / visible と {@link mapray.Light} の
     * color に加えて、luminous_intensity・range・inner_cone_angle・outer_cone_angle (いずれも number、角度は度) を持つ。
     */
    override get animation(): BindingBlock { return this._animation; }


    override get type(): Light.Type { return Light.Type.SPOT; }


    /**
     * 光度 (単位カンデラ cd)
     *
     * 既定値 1.0。
     */
    get luminous_intensity(): number { return this._luminous_intensity; }


    /**
     * 光度を設定
     *
     * 渡された値を検査せずに保持する。描画では 0 以下の値を消灯として扱う。
     * NaN と GPU の単精度で無限大になる値は消灯として描き、{@link Viewer.addEventListenerForLog} に
     * `invalid_value` の warning を 1 回出す。単精度で表現できる負の値には警告を出さない。
     *
     * @param candela  光度 (単位カンデラ cd、0 以上)
     */
    setLuminousIntensity( candela: number ): void
    {
        this._luminous_intensity = candela;
        this._notifyLightChanged();
    }


    /**
     * 全光束 (単位ルーメン lm)
     *
     * {@link luminous_intensity} と現在の {@link outer_cone_angle} から求める
     * (lm = cd × 2π(1 − cos θ_outer))。光度で保持するので、コーン角を変えると全光束は変わる。
     */
    get luminous_power(): number
    {
        return this._luminous_intensity * SpotLight._coneSolidAngle( this._outer_cone_angle );
    }


    /**
     * 全光束で光度を設定
     *
     * 現在の {@link outer_cone_angle} の立体角 2π(1 − cos θ_outer) で割った光度 (cd) として保持する。
     * 後からコーン角を変えても光度は変わらない (KHR_lights_punctual と同じく光度が基準)。
     * 照明の式は変わらない。
     *
     * 条件: 外側コーン角が 0 より大きいこと。
     *
     * 描画と警告には、変換後の光度に {@link setLuminousIntensity} と同じ扱いを適用する。
     *
     * @param lumen  全光束 (単位ルーメン lm、0 以上)
     */
    setLuminousPower( lumen: number ): void
    {
        this.setLuminousIntensity( lumen / SpotLight._coneSolidAngle( this._outer_cone_angle ) );
    }


    /** 半頂角 angle (度、0〜180 に丸める) の円錐の立体角 (sr) */
    private static _coneSolidAngle( angle: number ): number
    {
        const theta = Math.min( Math.max( angle, 0 ), 180 ) * Math.PI / 180;
        return 2 * Math.PI * ( 1 - Math.cos( theta ) );
    }


    /**
     * 光が届く距離の上限 (単位メートル)
     *
     * この距離で照度が 0 になる。Infinity のとき距離による打ち切りをしない。
     * 既定値 Infinity。
     */
    get range(): number { return this._range; }


    /**
     * 光が届く距離の上限を設定
     *
     * 渡された値を検査せずに保持する。0 以下の値はどこにも届かないので照らさない。
     * NaN は消灯として描き、{@link Viewer.addEventListenerForLog} に `invalid_value` の warning を 1 回出す。
     *
     * @param range  光が届く距離の上限 (単位メートル、0 より大きい値。Infinity 可)。{@link Scene.punctual_distance} で切り詰められる
     */
    setRange( range: number ): void
    {
        this._range = range;
        this._notifyLightChanged();
    }


    /**
     * 内側コーン角 (単位度)
     *
     * 中心軸からこの角度までは減衰しない。値域 0〜180 で、{@link outer_cone_angle} を超える値は {@link outer_cone_angle} として照らす。
     * 既定値 0。
     */
    get inner_cone_angle(): number { return this._inner_cone_angle; }


    /**
     * 内側コーン角を設定
     *
     * 渡された値を検査せずに保持する。範囲外でも有限の値はそのまま描画に使う。
     * NaN と無限大は 0 度として描き、{@link Viewer.addEventListenerForLog} に `invalid_value` の warning を 1 回出す。
     *
     * @param angle  内側コーン角 (単位度、0〜180)
     */
    setInnerConeAngle( angle: number ): void
    {
        this._inner_cone_angle = angle;
        this._notifyLightChanged();
    }


    /**
     * 外側コーン角 (単位度)
     *
     * 中心軸からこの角度の外側には光が届かない。値域 0〜180。既定値 45。
     */
    get outer_cone_angle(): number { return this._outer_cone_angle; }


    /**
     * 外側コーン角を設定
     *
     * 渡された値を検査せずに保持する。範囲外でも有限の値はそのまま描画に使う。
     * NaN と無限大は 45 度として描き、{@link Viewer.addEventListenerForLog} に `invalid_value` の warning を 1 回出す。
     *
     * @param angle  外側コーン角 (単位度、0〜180)
     */
    setOuterConeAngle( angle: number ): void
    {
        this._outer_cone_angle = angle;
        this._notifyLightChanged();
    }

}


export default SpotLight;
