import Dom from "./util/Dom";
import Resource, { URLResource } from "./Resource";
import { Vector2 } from "./GeoMath";
import { MaprayError, LogCode } from "./MaprayError";


/**
 * アイコン画像のローダー
 *
 * 何らかのプロパティに応じて、アイコンが読み込まれます。
 * 同一リソースが要求された場合は、読み込み中または読み込み済みのアイコンを返却します。
 * 同一リソースであるかの判定には、getKey(prop)関数により返却される値を用います。
 * @internal
 */
abstract class IconLoader<T = object> {

    private _cache: Map<string, IconLoaderItem> = new Map<string, IconLoaderItem>();

    private readonly _retain: boolean;

    private readonly _retain_failed: boolean;

    /**
     * @param options.retain         `false` なら、読み込みが終わった (成功・失敗のどちらも) アイコンをキャッシュから外し、読み込み中のアイコンだけを共有する。省略時は `true`
     * @param options.retain_failed  `false` なら、読み込みに失敗したアイコンをキャッシュから外し、次の要求で読み込み直す。省略時は `retain` と同じ
     */
    constructor( options: { retain?: boolean, retain_failed?: boolean } = {} ) {
        this._retain = options.retain ?? true;
        this._retain_failed = this._retain && ( options.retain_failed ?? true );
    }


    /**
     * プロパティに応じたアイコンを生成します。
     *
     * すでに同一リソースを生成した場合は生成済みのインスタンスを返却し、そうでない場合はdoCreate(prop)により生成します。
     */
    private _create( prop: T ): IconLoaderItem
    {
        const key = this.getKey( prop );
        if ( key ) {
            const value = this._cache.get( key );
            if ( value ) return value;
        }
        const newValue = this.doCreate( prop );
        if ( key ) {
            this._cache.set( key, newValue );
            if ( !this._retain_failed ) {
                newValue.onEnd( item => {
                    if ( this._cache.get( key ) === newValue && ( !this._retain || item.status === IconLoaderItem.Status.ABORTED ) ) {
                        this._cache.delete( key );
                    }
                } );
            }
        }
        return newValue;
    }


    /**
     * 生成済みのアイコンをすべて共有の対象から外す
     */
    protected clearCache(): void
    {
        this._cache.clear();
    }


    /**
     * プロパティに応じたアイコンを生成します。
     */
    protected abstract doCreate( prop: T ): IconLoaderItem;


    /**
     * プロパティに応じたキーを返却します。
     *
     * 必要に応じてオーバーライドされることを想定した関数です。
     * ディフォルトでは、プロパティ自体がキーとなるように動作します。
     *
     * @param prop プロパティ
     */
    protected abstract getKey( prop: T ): string | undefined;


    /**
     * プロパティに応じたアイコンの読み込みを開始し、インスタンスを返却します。
     * 読み込みは開始しますが読み込み完了していない可能性があります。
     * この関数はasync関数ではありません。読み込み終了を監視するには、この関数の返却値に対してonEnd(callback)を呼び出します。
     */
    load( prop: T ): IconLoaderItem
    {
        const icon = this._create( prop );
        icon.startLoading();
        return icon;
    }

}


namespace IconLoader {


export const ICON_INSET_FACTOR = 0.6;


} // namespace IconLoader


interface IconInfo {
    is_scalable: boolean;
    width: number;
    height: number;
}


type IconLoaderItemCallback = ( item: IconLoaderItem ) => void;



/**
 * アイコン画像ローダーのアイコンです。抽象クラスです。
 * ステータスの管理、読み込み完了後の通知等を行います。
 * @internal
 */
abstract class IconLoaderItem {

    private _status: IconLoaderItem.Status = IconLoaderItem.Status.NOT_LOADED;
    private _funcs: IconLoaderItemCallback[] = [];
    private _icon_info?: IconInfo;
    private _error?: unknown;

    constructor() {
    }


    /**
     * 読み込みに失敗した状態のアイコンを作る
     *
     * 読み込む前に失敗が分かった画像 (URL を解決できないなど) を、読み込めなかった画像と同じに扱うために使う。
     * 何も描かない。{@link startLoading} は何もせず、{@link onEnd} はその場でコールバックを呼び出す。
     *
     * @param error  失敗の理由。{@link error} が返す
     */
    static createAborted( error: unknown ): IconLoaderItem
    {
        const item: IconLoaderItem = new AbortedIconLoaderItem();
        item._status = IconLoaderItem.Status.ABORTED;
        item._error = error;
        return item;
    }


    /**
     * アイコンの状態
     */
    get status() {
        return this._status;
    }


    /**
     * 読み込みに失敗したときの例外。失敗していなければ `undefined`
     */
    get error(): unknown
    {
        return this._error;
    }


    /**
     * アイコンの読み込みが完了しているか
     */
    isLoaded() {
        return this._status === IconLoaderItem.Status.LOADED;
    }


    /**
     * アイコンの読み込みが完了した時点で呼び出されるコールバック関数を登録します。
     *
     * この関数を呼び出した時点で読み込みが完了している場合は、即座にコールバック関数を実行します。
     * エラーの有無に関係なく、処理終了時点でコールバックが呼び出されます。
     * 読み込みの終了時に呼び出したコールバックが例外を投げた場合、残りのコールバックも呼び出し、その例外は未捕捉の例外として報告します。
     * @param func コールバック関数
     */
    onEnd( func: ( item: IconLoaderItem ) => void ) {
        const alreadyDone = this._status === IconLoaderItem.Status.LOADED || this._status === IconLoaderItem.Status.ABORTED;
        if ( alreadyDone ) func( this );
        else this._funcs.push( func );
    }


    /**
     * 読み込みを始めます。
     *
     * 読み込み（doLoad()）は最初の呼び出しでだけ始め、以降の呼び出しは何もしません。
     * 読み込みが終わると {@link status} と {@link error} を設定してから、{@link onEnd} のコールバックを呼び出します。
     */
    startLoading(): void
    {
        if ( this._status !== IconLoaderItem.Status.NOT_LOADED ) {
            return;
        }
        this._status = IconLoaderItem.Status.LOADING;
        // doLoad() が同期的に投げた例外も読み込みの失敗として扱う
        new Promise<IconInfo>( resolve => resolve( this.doLoad() ) ).then( icon_info => {
            this._icon_info = icon_info;
            this._status = IconLoaderItem.Status.LOADED;
            this._callEndCallbacks();
        }, ( error: unknown ) => {
            this._error = error;
            this._status = IconLoaderItem.Status.ABORTED;
            this._callEndCallbacks();
        } );
    }


    private _callEndCallbacks(): void
    {
        const funcs = this._funcs;
        this._funcs = [];
        for ( const func of funcs ) {
            try {
                func( this );
            }
            catch ( error ) {
                // 例外を受け取る呼び出し元がいないので、ほかのコールバックを止めずに未捕捉の例外としてホストに報告させる
                setTimeout( () => { throw error; }, 0 );
            }
        }
    }


    /**
     * アイコンを読み込みます。この関数はオーバーライドされることを想定されています。
     */
    abstract doLoad(): Promise<IconInfo>;

    /**
     * アイコンの幅
     * アイコンが読み込まれるまでは-1を返却します。
     */
    get width() {
        return this._icon_info ? this._icon_info.width : -1;
    }

    /**
     * アイコンの高さ
     * アイコンが読み込まれるまでは-1を返却します。
     */
    get height() {
        return this._icon_info ? this._icon_info.height : -1;
    }

    /**
     * アイコンがスケーラブルであるかを取得します。
     * アイコンが読み込まれるまでは false を返却します。
     * この関数の実装は src に指定された値から推測されます
     * - データURLの場合：先頭が `data:image/svg+xml` である
     * - データURLでない場合：末尾が `.svg` である
     */
    get is_scalable() {
        return this._icon_info ? this._icon_info.is_scalable : false;
    }


    /**
     * アイコンをキャンバスコンテキストに描画します。
     */
    abstract draw( context: CanvasRenderingContext2D, x: number, y: number, width: number, height: number ): void;

}


namespace IconLoaderItem {

export const Status = {
    NOT_LOADED: "not loaded",
    LOADING: "loading",
    LOADED: "loaded",
    ABORTED: "aborted"
} as const;

/**
 * @ignore
 */
export type Status = typeof Status[keyof typeof Status];

}



/**
 * {@link IconLoaderItem.createAborted} が作る、読み込みに失敗した状態のアイコン
 *
 * @internal
 */
class AbortedIconLoaderItem extends IconLoaderItem {

    /**
     * 最初から失敗した状態なので、{@link IconLoaderItem.startLoading} からは呼ばれない
     */
    override doLoad(): Promise<IconInfo>
    {
        return Promise.reject( new Error( "the icon has already failed to load" ) );
    }


    override draw(): void
    {
    }

}



/**
 * アイコン画像のURLを指定してアイコンを読み込むアイコンローダーです。
 * urlは下記のように生成します。
 * url = urlPrefix + id + urlSuffix
 * @internal
 */
class URLTemplateIconLoader extends IconLoader<string> {

    private readonly url_prefix: string;
    private readonly url_suffix: string;

    constructor( url_prefix: string, url_suffix: string ) {
        super();
        this.url_prefix = url_prefix;
        this.url_suffix = url_suffix;
    }

    override doCreate( id: string ) {
        return new URLIconLoaderItem( this.getUrl( id ) );
    }


    /**
     * id のアイコンの URL
     */
    getUrl( id: string ): string
    {
        return this.url_prefix + id + this.url_suffix;
    }

    override getKey( id: string ) {
        return id;
    }
}



/**
 * URLTemplateIconLoaderのアイコンです。
 *
 * @internal
 */
class URLIconLoaderItem extends IconLoaderItem {

    private readonly url: string;
    private _image?: HTMLImageElement;

    constructor( url: string ) {
        super();
        this.url = url;
    }

    override async doLoad() {
        const image = await Dom.loadImage( this.url, { crossOrigin: "anonymous" } );
        const is_scalable = (
            this.url.startsWith("data:image/svg+xml") ||
            this.url.toLowerCase().endsWith(".svg")
        );
        this._image = image;
        return {
            is_scalable,
            width: image.width,
            height: image.height,
        };
    }

    override draw( context: CanvasRenderingContext2D, x: number, y: number, width: number, height: number ) {
        if ( this._image ) {
            context.drawImage( this._image, x, y, width, height );
        }
    }
}



/**
 * テキストアイコンを生成するアイコンローダーです。
 *
 * @internal
 */
class TextIconLoader extends IconLoader<TextIconLoaderProps> {

    /** 前回の {@link load} の時点の `document.fonts` の FontFace */
    private _font_faces: FontFace[] = [];

    /** {@link _font_faces} のそれぞれの、前回の {@link load} の時点の status */
    private _font_statuses: FontFaceLoadStatus[] = [];


    /**
     * 文字の画像を作る
     *
     * 文字の画像は作った時点の Web フォントの状態で決まるので、前回の呼び出しから `document.fonts` の FontFace やその status が変わっていれば、作った画像を共有しない。
     */
    override load( props: TextIconLoaderProps ): IconLoaderItem
    {
        if ( this._updateFontFaces() ) {
            this.clearCache();
        }
        return super.load( props );
    }


    /**
     * `document.fonts` の FontFace とその status を記録し、前回の記録から変わったかを返す
     */
    private _updateFontFaces(): boolean
    {
        const fonts = typeof document !== "undefined" ? document.fonts : undefined;
        if ( !fonts ) {
            return false;
        }
        const faces = this._font_faces;
        const statuses = this._font_statuses;
        let changed = false;
        let count = 0;
        fonts.forEach( face => {
            if ( faces[count] !== face || statuses[count] !== face.status ) {
                faces[count]    = face;
                statuses[count] = face.status;
                changed = true;
            }
            ++count;
        } );
        if ( faces.length !== count ) {
            faces.length    = count;
            statuses.length = count;
            changed = true;
        }
        return changed;
    }

    /**
     * プロパティに応じたアイコンを生成します。
     */
    override doCreate( props: TextIconLoaderProps ) {
        return new TextIconLoaderItem( props );
    }


    /**
     * プロパティに応じたキーを返却します。
     */
    override getKey( props: TextIconLoaderProps ) {
        return JSON.stringify( props );
    }


    /**
     * 文字の画像を作るときの font
     */
    static getFont( props: TextIconLoaderProps["props"] ): string
    {
        const prefix = getFontSize( props ) + "px ";
        const font_family = props.font_family;
        if ( !font_family ) {
            return prefix + Dom.SYSTEM_FONT_FAMILY;
        }
        // 引用符なしで canvas が受け付けるのは総称ファミリーか、引用符付きと同じフォントを指す名前。
        // `,` はファミリーの列に、`/` は line-height になるので、1 つのフォント名として引用符で囲む
        if ( !/[,/]/.test( font_family ) ) {
            const unquoted = prefix + font_family;
            if ( Dom.isFontAccepted( unquoted ) ) {
                return unquoted;
            }
        }
        return prefix + "'" + font_family + "'";
    }

}


function getFontSize( props: TextIconLoaderProps["props"] ): number
{
    if ( props.font_size ) {
        return props.font_size;
    }
    return props.size ? props.size[1] * IconLoader.ICON_INSET_FACTOR : 16;
}


interface TextIconLoaderProps {
    text: string;
    props: {
        size?: Readonly<Vector2> | null;
        font_family?: string | null;
        font_size?: number | null;

        /** 画像の幅と高さの上限 (px)。超える画像は作らずに失敗する */
        max_image_size?: number;
    };
}



/**
 * TextIconLoaderのアイコンです。
 *
 * @internal
 */
class TextIconLoaderItem extends IconLoaderItem {

    private props: TextIconLoaderProps;
    private _image?: HTMLCanvasElement;

    constructor( props: TextIconLoaderProps ) {
        super();
        this.props = props;
    }


    override async doLoad() {
        const { text, props } = this.props;
        const margin = 0.5;
        const font_size = getFontSize( props );
        const font = TextIconLoader.getFont( props );
        const tmpContext = CANVAS_CONTEXT_FOR_TEXT_MEASUREMENT;
        tmpContext.font = font;
        tmpContext.textAlign = "left";
        tmpContext.textBaseline = "top";
        const metrics = tmpContext.measureText( text );
        const box = {
            x: metrics.actualBoundingBoxLeft,
            y: metrics.actualBoundingBoxAscent,
            width: metrics.actualBoundingBoxLeft + metrics.actualBoundingBoxRight,
            height: metrics.actualBoundingBoxAscent + metrics.actualBoundingBoxDescent,
        };
        if ( box.height < font_size ) {
            const diff = font_size - box.height;
            box.height += diff;
            box.y += diff / 2;
        }
        if ( box.width < box.height ) {
            const diff = box.height - box.width;
            box.width += diff;
            box.x += diff / 2;
        }
        const pos = [
            margin + box.x,
            margin + box.y
        ];
        const width  = Math.ceil(margin * 2 + box.width);
        const height = Math.ceil(margin * 2 + box.height);
        const max_image_size = props.max_image_size;
        if ( max_image_size !== undefined && !( width <= max_image_size && height <= max_image_size ) ) {
            throw new MaprayError( LogCode.EXCEEDED_LIMIT, "the image is " + width + "x" + height + " pixels, more than the limit " + max_image_size );
        }
        const context = Dom.createCanvasContext( width, height );
        context.textAlign    = "left";
        context.textBaseline = "top";
        context.font = font;
        context.fillText( text, pos[0], pos[1] );
        this._image = context.canvas;
        return {
            is_scalable: false,
            width: box.width,
            height: box.height,
        };
    }


    override draw( context: CanvasRenderingContext2D, x: number, y: number, width: number, height: number ) {
        if ( this._image ) {
            context.drawImage( this._image, x, y, width, height );
        }
    }

}


const CANVAS_CONTEXT_FOR_TEXT_MEASUREMENT = Dom.createCanvasContext( 1, 1 );



/**
 * 画像からアイコンを生成するアイコンローダーです。
 * 
 * @internal
 */
class ImageIconLoader extends IconLoader<Resource | string | HTMLImageElement | HTMLCanvasElement> {

    /**
     * プロパティに応じたアイコンを生成します。
     */
    override doCreate( image_src: Resource | string | HTMLImageElement | HTMLCanvasElement ) {
        return new ImageIconLoaderItem( image_src );
    }

    override getKey( props: Resource | string | HTMLImageElement | HTMLCanvasElement ) {
        return (
            props instanceof URLResource ? props.url :
            typeof props === "string" ? props :
            undefined
        );
    }

}



/**
 * ImageIconLoaderのアイコンです。
 * 
 * @internal
 */
class ImageIconLoaderItem extends IconLoaderItem {

    private _image_src: Resource | string | HTMLImageElement | HTMLCanvasElement;
    private _image?: HTMLImageElement | HTMLCanvasElement;

    constructor( image_src: Resource | string | HTMLImageElement | HTMLCanvasElement ) {
        super();
        this._image_src = image_src;
    }


    override async doLoad() {
        const image_src = this._image_src;
        const image = (
            image_src instanceof Resource          ? await image_src.loadAsImage():
            typeof( image_src ) === "string"       ? await Dom.loadImage( image_src, { crossOrigin: "anonymous" } ):
            image_src instanceof HTMLImageElement  ? await Dom.waitForLoad( image_src ):
            image_src instanceof HTMLCanvasElement ? image_src:
            null
        );
        if ( !image ) throw new Error( "not supported: " + image_src );
        // 規約に反して画像以外を返す Resource もあり、そのまま描くと drawImage が例外を投げる
        if ( !( image instanceof HTMLImageElement || image instanceof HTMLCanvasElement ) ) {
            throw new MaprayError( LogCode.UNSUPPORTED_FORMAT, "the resource did not return an image" );
        }
        this._image = image;
        return {
            is_scalable: false,
            width: image.width,
            height: image.height,
        };
    }


    override draw( context: CanvasRenderingContext2D, x: number, y: number, width: number, height: number ) {
        if ( this._image ) {
            context.drawImage( this._image, x, y, width, height );
        }
    }

}



export { URLTemplateIconLoader, TextIconLoader, ImageIconLoader, IconLoaderItem, ImageIconLoaderItem };
export default IconLoader;
