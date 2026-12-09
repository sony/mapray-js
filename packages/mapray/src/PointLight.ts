import Light from "./Light";
import Type from "./animation/Type";
import type BindingBlock from "./animation/BindingBlock";


/**
 * 点光源
 *
 * 全方向に一様に光を放つ光源である。位置はノードの world 行列の原点になる。
 * 光度 ({@link luminous_intensity}) の単位はカンデラ (cd)。
 * glTF の KHR_lights_punctual の point に対応する。
 */
class PointLight extends Light {

    /** @internal */
    static override readonly CLASS_NAME: string = "PointLight";


    private _luminous_intensity: number;

    private _range: number;


    /**
     * 既定値 (color [1, 1, 1]、luminous_intensity 1.0、range Infinity) の点光源を生成する。
     */
    constructor()
    {
        super();
        this._luminous_intensity = 1.0;
        this._range = Infinity;
        const number = Type.find( "number" );
        this._animation.addEntry( "luminous_intensity", [number], null, ( value: any ) => { this.setLuminousIntensity( value ); } );
        this._animation.addEntry( "range",              [number], null, ( value: any ) => { this.setRange( value ); } );
    }


    /**
     * アニメーションパラメータ設定
     *
     * {@link mapray.Node.animation} の position / orientation / scale / visible と {@link mapray.Light} の
     * color に加えて、luminous_intensity (number) と range (number) を持つ。
     */
    override get animation(): BindingBlock { return this._animation; }


    override get type(): Light.Type { return Light.Type.POINT; }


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
     * {@link luminous_intensity} から求める (等方の点光源なので lm = cd × 4π)。
     */
    get luminous_power(): number { return this._luminous_intensity * 4 * Math.PI; }


    /**
     * 全光束で光度を設定
     *
     * 内部では光度 (cd = lm / 4π) として保持する。照明の式は変わらない。
     *
     * 描画と警告には、変換後の光度に {@link setLuminousIntensity} と同じ扱いを適用する。
     *
     * @param lumen  全光束 (単位ルーメン lm、0 以上)
     */
    setLuminousPower( lumen: number ): void
    {
        this.setLuminousIntensity( lumen / ( 4 * Math.PI ) );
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

}


export default PointLight;
