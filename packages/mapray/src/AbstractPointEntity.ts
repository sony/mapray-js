import Scene from "./Scene";
import Entity, { isRequiredJsonEntryValueGiven } from "./Entity";
import GeoPoint from "./GeoPoint";
import GeoRegion from "./GeoRegion";
import { Vector2, Vector3 } from "./GeoMath";
import EasyBindingBlock from "./animation/EasyBindingBlock";
import Type from "./animation/Type";
import { LogCode, LogLevel, describeValue } from "./MaprayError";


/**
 * 点エンティティ
 *
 * {@link mapray.ImageIconEntity} と {@link mapray.PinEntity}
 * と {@link mapray.TextEntity} の共通機能を提供するクラスである。
 *
 * 1 つのエンティティは 1 つの点を表す。
 *
 * @animationBinding
 *
 * | Name         | Type                      |
 * | ------------ | ------------------------- |
 * | position     | vector3                   |
 *
 */
abstract class AbstractPointEntity extends Entity {

    private _has_position: boolean = false;

    private readonly _position = new GeoPoint();


    /**
     * @param scene   所属可能シーン
     * @param opts    オプション集合
     */
    constructor( scene: Scene, opts?: Entity.Option )
    {
        super( scene, opts );
        this._setupPositionBinding();
    }


    /**
     * 位置を取得
     *
     * 内部の値のコピーを `dst` に書き込む (`dst` を変更してもエンティティの位置は変化しない。位置の変更には {@link setPosition} を使用する)。
     * 高度の解釈は {@link altitude_mode} に従う。
     *
     * @param dst  結果を格納するオブジェクト
     * @return     `dst`。位置が未設定なら `dst` を変更せずに `null`
     */
    getPosition( dst: GeoPoint ): GeoPoint | null
    {
        return this._has_position ? dst.assign( this._position ) : null;
    }


    /**
     * 位置が設定されているか
     *
     * 描画に使えない値が設定された場合も `true`。
     *
     * @internal
     */
    get has_position(): boolean
    {
        return this._has_position;
    }


    /**
     * 描画に使う位置を取得
     *
     * 位置が未設定か、経度・緯度・高度のどれかが有限でないなら `null`。
     *
     * @internal
     */
    getPositionRef(): Readonly<GeoPoint> | null
    {
        return this._has_position && isFinitePosition( this._position ) ? this._position : null;
    }


    /**
     * 位置を設定
     *
     * 最初に位置を設定した時点で描画の対象になる。
     *
     * @param position  位置
     */
    setPosition( position: GeoPoint ): void
    {
        this._assignPosition( position );
    }


    private _assignPosition( position: GeoPoint ): void
    {
        const current = this._position;
        if ( this._has_position &&
             current.longitude === position.longitude &&
             current.latitude  === position.latitude &&
             current.altitude  === position.altitude ) {
            return;
        }

        const was_valid = this.getPositionRef() !== null;
        current.assign( position );
        this._has_position = true;

        if ( !was_valid ) {
            // 標高の更新に使う領域は、前の位置が描画に使えなかったときにだけ作り直させる。
            // 描画に使える位置どうしの変更では作り直さない (既知の制約)
            this.getPrimitiveProducer()?.needToCreateRegions();
        }

        this.onChangePosition();
    }


    /**
     * 描画の前に位置を確かめる
     *
     * 位置が設定されていて描画に使えないなら、描かないことをログに出して `false` を返す。
     *
     * @return 描画に使える位置があれば `true`
     *
     * @internal
     */
    checkPositionForDraw(): boolean
    {
        if ( this.getPositionRef() !== null ) {
            this.__clearRenderValueLog( POSITION_SUBJECT );
            return true;
        }
        if ( this._has_position ) {
            const p = this._position;
            const message = POSITION_SUBJECT + " is (" + describeValue( p.longitude ) + ", " + describeValue( p.latitude ) + ", " + describeValue( p.altitude ) + "), which does not have finite longitude, latitude and altitude; the entity is not drawn";
            this.__logRenderValueOnce( "AbstractPointEntity.setPosition()", POSITION_SUBJECT, LogLevel.ERROR, LogCode.INVALID_VALUE, message );
        }
        return false;
    }


    /**
     * 位置が変更されたときに呼び出される
     *
     * 最初の設定も含めて、{@link setPosition} で位置が変わるたびに呼び出される。既定の実装は何もしない。
     * サブクラスは override して、位置に依存する描画用のデータを更新する。
     *
     * json を指定して生成したときは、json を処理するクラス (TextEntity など) のコンストラクタ本体から呼び出される。
     * このときそのクラスを継承したクラスのフィールドはまだ初期化されていないので、継承したクラスで override する場合は、
     * 継承したクラスで宣言したフィールドに依存してはならない。
     *
     * @internal
     */
    protected onChangePosition(): void
    {
    }


    /**
     * json の entry の位置を設定する
     *
     * entry に位置が無ければ、描かれないことを warning でログに出す。
     *
     * @param position  entry の `position` の値
     *
     * @internal
     */
    protected _setPositionByJson( position: Vector2 | Vector3 | null | undefined ): void
    {
        if ( isRequiredJsonEntryValueGiven( this, "position", position, "an array", "the entity is not drawn" ) ) {
            // 派生クラスが override した setPosition() は、生成中のこの時点では呼べない
            this._assignPosition( new GeoPoint().setFromArray( position ) );
        }
    }


    /**
     * 位置を含むバウンディングを算出
     *
     * 位置が未設定なら空の領域を返す。
     */
    override getBounds(): GeoRegion
    {
        const region = new GeoRegion();
        const position = this.getPositionRef();
        if ( position !== null ) {
            region.addPoint( position );
        }
        return region;
    }


    private _setupPositionBinding()
    {
        const block = this._animation as EasyBindingBlock;

        const vector3 = Type.find( "vector3" );

        // パラメータ名: position
        // パラメータ型: vector3
        //   ベクトルの要素が longitude, latitude, altitude 順であると解釈
        const position_temp = new GeoPoint();

        block.addEntry( "position", [vector3], null, (value: Vector3) => {
            position_temp.setFromArray( value );
            this.setPosition( position_temp );
        } );
    }

}



const POSITION_SUBJECT = "the position";


function isFinitePosition( position: Readonly<GeoPoint> ): boolean
{
    return Number.isFinite( position.longitude ) && Number.isFinite( position.latitude ) && Number.isFinite( position.altitude );
}



export default AbstractPointEntity;
