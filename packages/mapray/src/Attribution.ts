import type ContainerController from "./ContainerController";


/**
 * Attributions
 *
 * Attribution の集合を表現する
 *
 */
class Attributions {

    private _attributions: Attribution[] = [];


    constructor()
    {
        this.clear();
    }


    /**
     * 保持している Attribution をすべて削除
     */
    clear()
    {
        this._attributions = [];
    }


    /**
     * 保持している Attribution の数を取得
     */
    get length(): number { return this._attributions.length };


    get( index: number ): Attribution
    {
        return this._attributions[index];
    }


    /**
     * Attribution を追加
     */
    add( attribution: Attribution )
    {
        this._attributions.push( attribution );
    }


    /**
     * Attributions を取得
     */
    asArray(): Attribution[]
    {
        return this._attributions;
    }


    static createFromJson( json_arr: Attribution.Json[] ): Attributions
    {
        const attributions = new Attributions();
        // データから来た JSON は配列でないことがある
        for ( const json of Array.isArray( json_arr ) ? json_arr : [] ) {
            attributions.add( Attribution.createFromJson( json ) );
        }
        return attributions;
    }

}



namespace Attributions {


export type Json = Attribution.Json[];


} // namespace Attributions



/**
 * Attribution
 *
 * Attribution を表現する
 *
 */
class Attribution {

    private _hash: number | null;

    private _key: string | null = null;

    private _display: string;

    private _link?: string;

    private _description?: string;

    private _logo?: string;

    // 凍結してあるので、書き換えはハッシュを作り直す setLogoDisplay() を通す
    private _logo_display?: Attribution.ReadonlyLogoDisplay;


    /**
     * @throws Error `logo_display.position` が {@link mapray.ContainerController.ContainerPosition} に無い値のとき
     */
    constructor( display: string, link?: string, description?: string, logo?: string, logo_display?: Attribution.LogoDisplay )
    {
        this._display = display;
        this._link = link;
        this._description = description;
        this._logo = logo;
        this._logo_display = _copyLogoDisplay( logo_display );
        this._hash = null;
        this._key = null;
    }


    /**
     * 全項目を区別する内部の比較用キー
     *
     * hash は項目をカンマでつないで作るので、項目の中身によっては別の出典と同じ値になる。
     * 出典を同じかどうかで比べるときはこちらを使う。
     *
     * @internal
     */
    get key(): string {
        return this._key ??= JSON.stringify( [ this._display, this._link, this._description, this._logo, this._logo_display ] );
    }


    /** ハッシュ値を取得 */
    get hash(): number {
        if ( this._hash !== null ) {
            return this._hash;
        }
        return this._hash = this._generateHash();
    }


    /** display 値を取得 */
    get display(): string { return this._display; }


    /** link 値を取得 */
    get link(): string | undefined { return this._link; }


    /** description 値を取得 */
    get description(): string | undefined { return this._description; }


    /** logo 値を取得 */
    get logo(): string | undefined { return this._logo; }

    /** 画面でのロゴの出し方を取得 (無ければロゴは出典一覧のダイアログにだけ出す) */
    get logo_display(): Attribution.ReadonlyLogoDisplay | undefined { return this._logo_display; }


    /**
     * display 値を変更
     */
    setDisplay( display: string )
    {
        this._display = display;
        this._hash = null;
        this._key = null;
    }


    /**
     * link 値を変更
     */
    setLink( link?: string )
    {
        this._link = link;
        this._hash = null;
        this._key = null;
    }


    /**
     * description 値を変更
     */
    setDescription( description?: string )
    {
        this._description = description;
        this._hash = null;
        this._key = null;
    }


    /**
     * logo 値を変更
     */
    setLogo( logo?: string )
    {
        this._logo = logo;
        this._hash = null;
        this._key = null;
    }


    /**
     * 画面でのロゴの出し方を変更
     *
     * @throws Error `logo_display.position` が {@link mapray.ContainerController.ContainerPosition} に無い値のとき。出し方は変わらない
     */
    setLogoDisplay( logo_display?: Attribution.LogoDisplay )
    {
        this._logo_display = _copyLogoDisplay( logo_display );
        this._hash = null;
        this._key = null;
    }


    /**
     * string から 53bit Hash を生成
     *
     * @returns hash
     */
    private _generateHash( seed: number = 0 ): number
    {
        const fields = [
            this.display,
            this.link ?? "",
            this.description ?? "",
            this.logo ?? ""
        ];
        // logo_display を持たない出典は、足す前と同じハッシュにする (hash は公開の値)
        if ( this._logo_display ) {
            fields.push( JSON.stringify( this._logo_display ) );
        }
        const str = fields.join(",");

        let h1 = 0xdeadbeef ^ seed, h2 = 0x41c6ce57 ^ seed;
        for ( let i = 0, ch; i < str.length; i++ ) {
            ch = str.charCodeAt(i);
            h1 = Math.imul( h1 ^ ch, 2654435761 );
            h2 = Math.imul( h2 ^ ch, 1597334677 );
        }
        h1  = Math.imul( h1 ^ ( h1 >>> 16 ), 2246822507 );
        h1 ^= Math.imul( h2 ^ ( h2 >>> 13 ), 3266489909 );
        h2  = Math.imul( h2 ^ ( h2 >>> 16 ), 2246822507 );
        h2 ^= Math.imul( h1 ^ ( h1 >>> 13 ), 3266489909 );

        return 4294967296 * ( 2097151 & h2 ) + ( h1 >>> 0 );
    }

    static createFromJson( json: Attribution.Json ) {
        // データから来た JSON は形が合わないことがある。文字列でない項目は無いものとする
        const { display, link, description, logo, logo_display } = ( json !== null && typeof json === "object" ? json : {} ) as Partial<Attribution.Json>;
        // データの誤りで読み込みを止めないよう、未定義の位置はここで捨てる (コンストラクタは例外にする)。
        // 残りは名前で読む。スプレッドでは継承した項目や列挙できない項目を落とすため
        let known_display: Attribution.LogoDisplay | undefined;
        if ( logo_display && typeof logo_display === "object" ) {
            const { position, height, margin, show_text } = logo_display;
            known_display = { height, margin, show_text };
            if ( position !== undefined && LOGO_POSITIONS.includes( position ) ) {
                known_display.position = position;
            }
        }
        return new Attribution( _stringOr( display, "" ), _stringOr( link ), _stringOr( description ), _stringOr( logo ), known_display );
    }

}



namespace Attribution {


/**
 * Attribution を表現する JSON
 */
export interface Json {

    display: string,

    /** 出典のリンク先。出典欄とロゴのリンクにするのは http と https の URL だけ */
    link?: string,

    description?: string,

    logo?: string,

    /**
     * 画面でのロゴの出し方
     *
     * 指定したときだけ、そのデータを表示している間、`logo` の画像を画面に出す。
     * 指定しなければ、ロゴは出典一覧のダイアログにだけ出す。
     *
     * 使うのは、アプリのコードで渡した出典 (プロバイダのオプションや、アプリが書いた Hook が返す情報) と、
     * Mapray Cloud ({@link mapray.cloud.CloudApi} が信頼する宛先) から読んだデータの出典だけである。
     * それ以外のサーバーから読んだデータ (データセットの情報の JSON など) に書かれた `logo_display` は使わない
     * (その出典の文字・リンク・ロゴは、今までどおり出典欄とダイアログに出す)。
     */
    logo_display?: LogoDisplay

}


/**
 * 画面でのロゴの出し方
 *
 * 値は出典を渡す側が決める。
 * `height` と `margin` の値は検査せず、渡された値をそのまま保持して画面に使う。
 * position 以外の型の合わない項目は無視する。
 */
export interface LogoDisplay {

    /**
     * ロゴを置く場所
     *
     * 省略すると出典欄に付け、出典欄の位置 ({@link mapray.AttributionController.setPosition}) に付いて動く。
     * 未定義の値を指定すると、{@link Attribution} の生成と {@link Attribution.setLogoDisplay} は例外を投げる。
     */
    position?: ContainerController.ContainerPosition,

    /** ロゴの高さ (px)。0 より大きい有限の値で指定する。省略すると画像の本来の大きさ */
    height?: number,

    /** ロゴの周りの余白 (px、上・右・下・左)。0 以上の有限の 4 つの値で指定する。省略すると 0 */
    margin?: [ number, number, number, number ],

    /**
     * ロゴと一緒に `display` の文字も出典欄に出すか
     *
     * 省略すると false で、ロゴだけを出す。出典一覧のダイアログには、どちらでも文字を出す。
     */
    show_text?: boolean

}


/**
 * {@link Attribution.logo_display} が返す、書き換えられない画面でのロゴの出し方
 *
 * 変えるときは {@link Attribution.setLogoDisplay} を使う。
 */
export type ReadonlyLogoDisplay = Readonly<Omit<LogoDisplay, "margin">> & {
    readonly margin?: readonly [ number, number, number, number ]
};


} // namespace Attribution



/**
 * データの中の出典から logo_display を除く
 *
 * logo_display は画面の表示を変えるので、アプリのコードと Mapray Cloud から来たものだけを使い、
 * それ以外のサーバーから読んだデータでは捨てる ({@link mapray.Resource.isFromMaprayCloud})。
 * @internal
 */
export function dropLogoDisplay<T extends Attribution.Json[] | undefined>( attributions: T ): T
{
    if ( !Array.isArray( attributions ) ) {
        return attributions;
    }
    // オブジェクトでない要素 (文字列の出典など) はそのまま通す
    return attributions.map( attribution =>
        attribution !== null && typeof attribution === "object" ? ( ( { logo_display: _, ...rest } ) => rest )( attribution ) : attribution ) as T;
}


function _stringOr<T extends string | undefined>( value: unknown, fallback?: T ): string | T
{
    return typeof value === "string" ? value : fallback as T;
}


/**
 * プロバイダが受け取った出典の複製 (文字列はそのまま)
 *
 * 渡した側が後から書き換えても表示が変わらないよう、出典の項目だけを深く写す。
 * @internal
 */
export function copyAttributionSource( attribution: string | Attribution.Json ): string | Attribution.Json
{
    if ( typeof attribution === "string" ) {
        return attribution;
    }
    const { display, link, description, logo, logo_display } = attribution;
    const copy: Attribution.Json = { display };
    if ( link !== undefined ) copy.link = link;
    if ( description !== undefined ) copy.description = description;
    if ( logo !== undefined ) copy.logo = logo;
    // データから来た値は型が合わないことがある。オブジェクトでなければ捨てる
    if ( logo_display && typeof logo_display === "object" ) {
        copy.logo_display = { ...logo_display };
        if ( Array.isArray( logo_display.margin ) ) {
            copy.logo_display.margin = [ ...logo_display.margin ] as [ number, number, number, number ];
        }
    }
    return copy;
}


const LOGO_POSITIONS: readonly string[] = [ "top-left", "top-right", "bottom-left", "bottom-right" ];


/**
 * 渡した側が後から書き換えても、表示とハッシュが変わらないよう複製して凍結する。
 * position が未定義の値のときは例外にする。それ以外の型の合わない項目は捨てる。高さと余白の値は検査せず、そのまま保持する
 */
function _copyLogoDisplay( logo_display?: Attribution.LogoDisplay ): Attribution.ReadonlyLogoDisplay | undefined
{
    if ( !logo_display || typeof logo_display !== "object" ) {
        return undefined;
    }
    const { position, height, margin, show_text } = logo_display;
    const copy: Attribution.LogoDisplay = {};
    // 未定義の位置は、状態を変える前にここで例外にする
    if ( position !== undefined ) {
        if ( !LOGO_POSITIONS.includes( position ) ) {
            // 値は文字列にしない。null プロトタイプの値や toString が投げる値で、この例外が別の例外に置き換わるため
            throw new Error( "invalid logo_display.position: expected one of " + LOGO_POSITIONS.join( ", " ) );
        }
        copy.position = position;
    }
    if ( typeof height === "number" ) {
        copy.height = height;
    }
    if ( Array.isArray( margin ) && margin.every( value => typeof value === "number" ) ) {
        copy.margin = Object.freeze( [ ...margin ] ) as [ number, number, number, number ];
    }
    if ( typeof show_text === "boolean" ) {
        copy.show_text = show_text;
    }
    return Object.freeze( copy );
}



export { Attribution, Attributions };
