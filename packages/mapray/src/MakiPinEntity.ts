import Scene from "./Scene";
import PinEntity from "./PinEntity";
import { isJsonValueGiven } from "./Entity";
import EasyBindingBlock from "./animation/EasyBindingBlock";
import Type from "./animation/Type";


/**
 * Maki アイコンのピンエンティティ
 *
 * 1 つのエンティティは 1 つの Maki アイコンのピンを 1 つの位置に表示する。
 * 位置を {@link setPosition} で設定した時点で描画の対象になる。
 *
 * @animationBinding
 *
 * | Name        | Type                      |
 * | ----------- | ------------------------- |
 * | position    | vector3                   |
 * | fg_color    | vector3                   |
 * | bg_color    | vector3                   |
 * | size        | vector2, number           |
 * | maki_id     | string                    |
 *
 * @example
 * ```ts
 * const pin = new mapray.MakiPinEntity( viewer.scene );
 * pin.setSize( [ 60, 60 ] );
 * pin.setFGColor( [ 1.0, 1.0, 1.0 ] );
 * pin.setBGColor( [ 0.2, 0.2, 0.2 ] );
 * pin.setMakiId( "car-15" );
 * pin.setPosition( new mapray.GeoPoint( 139.762, 35.6361 ) );
 * viewer.scene.addEntity( pin );
 * ```
 */
class MakiPinEntity extends PinEntity {

    private _maki_id = "";


    /**
     * @param scene  所属可能シーン
     * @param opts   オプション集合
     */
    constructor( scene: Scene, opts?: MakiPinEntity.Option )
    {
        super( scene, opts );

        this._setupMakiBinding();

        if ( opts && opts.json ) {
            this._setupMakiByJson( opts.json );
        }
    }


    /** @internal */
    protected override _appliesOwnJson(): boolean
    {
        return true;
    }


    /** @internal */
    protected override _createEntry(): PinEntity.AbstractPinEntry
    {
        return new PinEntity.MakiIconPinEntry( this, () => this._maki_id );
    }


    /**
     * 表示する Maki アイコンの名前
     *
     * 未設定では `""`。
     */
    get maki_id(): string
    {
        return this._maki_id;
    }


    /**
     * 表示する Maki アイコンを設定
     *
     * `https://resource.mapray.com/styles/v1/icons/maki/<maki_id>.svg` を読み込んで表示する。
     * `""` のときは読み込まず、ピンを表示しない。
     * 表示中のアイコンがあれば、新しいアイコンを読み込み終えるまでそのアイコンを表示し続ける。
     *
     * @param maki_id  Maki アイコンの名前 (`"car-15"` など)
     */
    setMakiId( maki_id: string ): void
    {
        if ( this._maki_id === maki_id ) {
            return;
        }
        this._maki_id = maki_id;
        this._reloadEntry();
    }


    private _setupMakiBinding()
    {
        const block = this._animation as EasyBindingBlock;  // 実体は EasyBindingBlock

        // パラメータ名: maki_id
        // パラメータ型: string
        //   Maki アイコンの名前
        block.addEntry( "maki_id", [Type.find( "string" )], null, (value: string) => {
            this.setMakiId( value );
        } );
    }


    private _setupMakiByJson( json: MakiPinEntity.Json )
    {
        const entry = this._findJsonEntry( json.entries, [ "icon" ] );
        this._setupStyleByJson( json, entry );
        if ( entry === undefined ) {
            return;
        }
        this.setMakiId( isJsonValueGiven( this, "maki_id", entry.maki_id, "a string" ) ? entry.maki_id : "" );
        this._setPositionByJson( entry.position );
    }

}



namespace MakiPinEntity {


/** オプション */
export interface Option extends PinEntity.Option {
    /** 生成情報 */
    json?: Json;
}


export interface PinEntryJson extends PinEntity.PinEntryJson {
    /** Maki アイコンの名前 */
    maki_id?: string;
}


export interface Json extends PinEntity.Json {

    /**
     * type が `"icon"` の最後の要素だけを使う。
     */
    entries: PinEntryJson[];
}


} // namespace MakiPinEntity



export default MakiPinEntity;
