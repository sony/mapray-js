import Scene from "./Scene";
import PinEntity from "./PinEntity";
import { isJsonValueGiven } from "./Entity";
import { LogCode, LogLevel } from "./MaprayError";
import EasyBindingBlock from "./animation/EasyBindingBlock";
import Type from "./animation/Type";


/**
 * 文字のピンエンティティ
 *
 * 1 つのエンティティは 1 つの文字のピンを 1 つの位置に表示する。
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
 * | text        | string                    |
 *
 * @example
 * ```ts
 * const pin = new mapray.TextPinEntity( viewer.scene );
 * pin.setSize( [ 50, 50 ] );
 * pin.setFontFamily( "Georgia" );
 * pin.setText( "E" );
 * pin.setPosition( new mapray.GeoPoint( 139.768, 35.639 ) );
 * viewer.scene.addEntity( pin );
 * ```
 */
class TextPinEntity extends PinEntity {

    private _text = "";

    private _font: PinEntity.TextPinEntry.Font = {
        font_family: PinEntity.DEFAULT_FONT_FAMILY,
        font_size:   PinEntity.DEFAULT_FONT_SIZE,
    };


    /**
     * @param scene  所属可能シーン
     * @param opts   オプション集合
     */
    constructor( scene: Scene, opts?: TextPinEntity.Option )
    {
        super( scene, opts );

        this._setupTextBinding();

        if ( opts && opts.json ) {
            this._setupTextByJson( opts.json );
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
        return new PinEntity.TextPinEntry( this, () => this._text, () => this._font );
    }


    /** @internal */
    override reportContentValues(): void
    {
        const entry = this.entries.length > 0 ? this.entries[0] as PinEntity.TextPinEntry : null;

        const replaced_font_size = entry !== null ? entry.replaced_font_size : null;
        if ( replaced_font_size === null ) {
            this.__clearRenderValueLog( FONT_SIZE_SUBJECT );
        }
        else if ( replaced_font_size <= 0 ) {
            this.__logRenderValueOnce( "TextPinEntity.setFontSize()", FONT_SIZE_SUBJECT, LogLevel.WARNING, LogCode.INVALID_VALUE,
                FONT_SIZE_SUBJECT + " is " + replaced_font_size + ", which is not greater than 0; " + PinEntity.DEFAULT_FONT_SIZE + " is used instead" );
        }
        else if ( Math.fround( replaced_font_size ) === 0 ) {
            this.__logRenderValueOnce( "TextPinEntity.setFontSize()", FONT_SIZE_SUBJECT, LogLevel.WARNING, LogCode.INVALID_VALUE,
                FONT_SIZE_SUBJECT + " is " + replaced_font_size + ", which canvas rounds to 0; " + PinEntity.DEFAULT_FONT_SIZE + " is used instead" );
        }
        else {
            this.__guardRenderValue( "TextPinEntity.setFontSize()", FONT_SIZE_SUBJECT, replaced_font_size, PinEntity.DEFAULT_FONT_SIZE );
        }

        if ( entry !== null && entry.font_family_replaced ) {
            this.__logRenderValueOnce( "TextPinEntity.setFontFamily()", FONT_FAMILY_SUBJECT, LogLevel.WARNING, LogCode.INVALID_VALUE,
                FONT_FAMILY_SUBJECT + " is an empty string; " + JSON.stringify( PinEntity.DEFAULT_FONT_FAMILY ) + " is used instead" );
        }
        else {
            this.__clearRenderValueLog( FONT_FAMILY_SUBJECT );
        }

        const rejected_font = entry !== null ? entry.rejected_font : null;
        if ( rejected_font !== null ) {
            this.__logRenderValueOnce( "TextPinEntity font", FONT_SUBJECT, LogLevel.WARNING, LogCode.INVALID_VALUE,
                FONT_SUBJECT + " is " + JSON.stringify( rejected_font.font ) + ", which canvas does not accept; " + JSON.stringify( rejected_font.used ) + " is used instead" );
        }
        else {
            this.__clearRenderValueLog( FONT_SUBJECT );
        }
    }


    /**
     * 表示する文字
     *
     * 未設定では `""`。
     */
    get text(): string
    {
        return this._text;
    }


    /**
     * 表示する文字を設定
     *
     * 位置が設定済みなら、この時点の {@link setFontFamily} と {@link setFontSize} の値で文字の画像を作る。
     * 新しい文字の画像ができるまでは、表示中の文字の画像を表示し続ける。
     * 同じ文字を渡した場合は何もしないので、文字の画像は作り直さない。
     *
     * @param text  表示する文字
     */
    setText( text: string ): void
    {
        if ( this._text === text ) {
            return;
        }
        this._text = text;
        this._reloadEntry();
    }


    /**
     * テキストアイコンのフォントを設定
     *
     * 1 つのフォントファミリー名を引用符なしで指定する (`Georgia` など)。`sans-serif` などの総称ファミリーも指定できる。
     *
     * 次に文字の画像を作るとき (最初の {@link setPosition}、別の文字での {@link setText}) から使い、
     * 表示中の文字には反映しない。
     *
     * @param font_family  フォントファミリー。空でない文字列
     */
    setFontFamily( font_family: string )
    {
        this._font.font_family = font_family;
    }


    /**
     * テキストアイコンのフォントサイズ(px)を設定
     *
     * 次に文字の画像を作るとき (最初の {@link setPosition}、別の文字での {@link setText}) から使い、
     * 表示中の文字には反映しない。
     *
     * @param font_size  フォントサイズ(px)。0 より大きい有限の数
     */
    setFontSize( font_size: number )
    {
        this._font.font_size = font_size;
    }


    private _setupTextBinding()
    {
        const block = this._animation as EasyBindingBlock;  // 実体は EasyBindingBlock

        // パラメータ名: text
        // パラメータ型: string
        //   ピンに表示する文字
        block.addEntry( "text", [Type.find( "string" )], null, (value: string) => {
            this.setText( value );
        } );
    }


    private _setupTextByJson( json: TextPinEntity.Json )
    {
        const entry = this._findJsonEntry( json.entries, [ "text" ] );
        this._setupStyleByJson( json, entry );
        if ( isJsonValueGiven( this, "font_family", json.font_family, "a string" ) ) this.setFontFamily( json.font_family );
        if ( isJsonValueGiven( this, "font_size",   json.font_size,   "a number" ) ) this.setFontSize( json.font_size );
        if ( entry === undefined ) {
            return;
        }

        // entry の値を後に設定して、json の直下の値より優先する
        if ( isJsonValueGiven( this, "font_family", entry.font_family, "a string" ) ) this.setFontFamily( entry.font_family );
        if ( isJsonValueGiven( this, "font_size",   entry.font_size,   "a number" ) ) this.setFontSize( entry.font_size );

        this.setText( isJsonValueGiven( this, "text", entry.text, "a string" ) ? entry.text : "" );
        this._setPositionByJson( entry.position );
    }

}



namespace TextPinEntity {


/** オプション */
export interface Option extends PinEntity.Option {
    /** 生成情報 */
    json?: Json;
}


export interface PinEntryJson extends PinEntity.PinEntryJson {
    /** 表示文字列 */
    text?: string;

    /** フォントファミリー */
    font_family?: string;

    /** フォントサイズ */
    font_size?: number;
}


export interface Json extends PinEntity.Json {

    /**
     * type が `"text"` の最後の要素だけを使う。
     */
    entries: PinEntryJson[];

    font_family?: string;
    font_size?: number;
}


} // namespace TextPinEntity



const FONT_SUBJECT = "the font";

const FONT_SIZE_SUBJECT = "the font size";

const FONT_FAMILY_SUBJECT = "the font family";



export default TextPinEntity;
