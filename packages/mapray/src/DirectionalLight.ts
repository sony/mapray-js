import Light from "./Light";
import Type from "./animation/Type";
import type BindingBlock from "./animation/BindingBlock";


/**
 * 平行光源
 *
 * 一方向から一様に照らす光源である。向きはノードの world 行列の -Z 軸方向に
 * なり、位置は影響しない。照度 ({@link illuminance}) の単位は
 * ルクス (lx)。glTF の KHR_lights_punctual の directional に対応する。
 * シーンに置ける DirectionalLight は最大 1 個である。
 */
class DirectionalLight extends Light {

    /** @internal */
    static override readonly CLASS_NAME: string = "DirectionalLight";


    private _illuminance: number;


    /**
     * 既定値 (color [1, 1, 1]、illuminance 1.0) の平行光源を生成する。
     */
    constructor()
    {
        super();
        this._illuminance = 1.0;
        this._animation.addEntry( "illuminance", [Type.find( "number" )], null, ( value: any ) => { this.setIlluminance( value ); } );
    }


    /**
     * アニメーションパラメータ設定
     *
     * {@link mapray.Node.animation} の position / orientation / scale / visible と {@link mapray.Light} の
     * color に加えて、illuminance (number) を持つ。
     */
    override get animation(): BindingBlock { return this._animation; }


    override get type(): Light.Type { return Light.Type.DIRECTIONAL; }


    /**
     * 照度 (単位ルクス lx)
     *
     * 既定値 1.0。
     */
    get illuminance(): number { return this._illuminance; }


    /**
     * 照度を設定
     *
     * Sun.setIlluminance() は 1.0 = {@link Sun.SOLAR_ILLUMINANCE_LUX} の正規化値だが、
     * こちらはルクスそのものを取る (Sun.setIlluminanceLux() と同じ単位)。
     *
     * 渡された値を検査せずに保持する。描画では 0 以下の値を消灯として扱う。
     * NaN と GPU の単精度で無限大になる値は消灯として描き、{@link Viewer.addEventListenerForLog} に
     * `invalid_value` の warning を 1 回出す。単精度で表現できる負の値には警告を出さない。
     *
     * @param lux  照度 (単位ルクス lx、0 以上)
     */
    setIlluminance( lux: number ): void
    {
        this._illuminance = lux;
        this._notifyLightChanged();
    }

}


export default DirectionalLight;
