import GeoMath, { Vector3 } from "./GeoMath";
import Node from "./Node";
import Type from "./animation/Type";
import { Enum, type EnumType } from "./util/type";
import type Scene from "./Scene";
import type { Renderable } from "./MeshNode";


/**
 * ライトの抽象基底クラス
 *
 * シーングラフに置く光源 ({@link mapray.PointLight}、{@link mapray.SpotLight}、
 * {@link mapray.DirectionalLight}) の共通パラメータを保持するノードである。
 * 位置と向きはノードの world 行列で決まる。
 */
abstract class Light extends Node {

    /** @internal */
    static override readonly CLASS_NAME: string = "Light";


    private readonly _color: Vector3;

    private _light_mask: number;

    protected constructor()
    {
        super();
        this._color = GeoMath.createVector3( [1, 1, 1] );
        this._light_mask = Light.ALL_LIGHT_CHANNELS;
        this._light_count = 1;
        this._animation.addEntry( "color", [Type.find( "vector3" )], null, ( value: any ) => { this.setColor( value ); } );
    }


    /**
     * ライト種別
     */
    abstract get type(): Light.Type;


    /**
     * ライトの色 (RGB)
     *
     * 線形色空間、各成分の値域 0〜1。既定値 [1, 1, 1]。
     *
     * アニメーションパラメータ "color" (vector3) で駆動できる。派生クラスは測光量などの
     * パラメータを足す ({@link mapray.PointLight.animation} 等を参照)。
     */
    get color(): Readonly<Vector3> { return this._color; }


    /**
     * ライトの色を設定
     *
     * 渡された値を検査せずに保持する。NaN と無限大の成分は 0 として描き、
     * {@link Viewer.addEventListenerForLog} に `invalid_value` の warning を 1 回出す。
     *
     * @param color  ライトの色 (RGB、線形色空間、各成分 0〜1)
     */
    setColor( color: Vector3 ): void
    {
        GeoMath.copyVector3( color, this._color );
        this._notifyLightChanged();
    }


    /**
     * 照らすライトチャンネル (32 bit のビットマスク)
     *
     * {@link mapray.MeshNode.light_receive_mask} などの受光マスクとのビット論理積が 0 となるメッシュにはライティングを行わない
     * (ライトリンキング)。ライティングの評価式自体は変えず、照射対象のみを選択する。既定値は全ビット有効 ({@link Light.ALL_LIGHT_CHANNELS})。
     *
     * 太陽 ({@link mapray.Sun})・月 ({@link mapray.Moon})・環境マップ (IBL) はこのマスクの対象外である。
     */
    get light_mask(): number { return this._light_mask; }


    /**
     * 照らすライトチャンネルを設定する
     *
     * @param mask  32 bit のビットマスク (符号なし 32 bit 整数に正規化される)
     */
    setLightMask( mask: number ): void
    {
        this._light_mask = mask >>> 0;
        this._notifyLightChanged();
    }


    /**
     * パラメータの変更をシーンに通知する (ライトグリッドの dirty 判定用)
     * @internal
     */
    protected _notifyLightChanged(): void
    {
        this._scene?._bumpLightVersion();
    }


    /** シーンへの接続/切断をライト数として通知する @internal */
    override _setScene( scene: Scene | null ): void
    {
        const old_scene = this._scene;
        super._setScene( scene );
        if ( old_scene !== scene ) {
            old_scene?._onLightDetached( this );
            scene?._onLightAttached( this );
        }
    }


    /** @internal */
    override _collectRenderables( out: Renderable[], lights: Light[] | null ): void
    {
        if ( !this.visible ) {
            return;
        }
        lights?.push( this );
        super._collectRenderables( out, lights );
    }

}


namespace Light {


/**
 * すべてのライトチャンネル (ライトと受光側のマスクの既定値)
 */
export const ALL_LIGHT_CHANNELS = 0xFFFFFFFF;


/**
 * @enum
 * ライト種別の列挙型
 */
export const Type = Enum({

    /** 点光源 */
    POINT: "point",

    /** スポットライト */
    SPOT: "spot",

    /** 平行光源 */
    DIRECTIONAL: "directional",

});

/** @hidden */
export type Type = EnumType<typeof Type>;


}


export default Light;
