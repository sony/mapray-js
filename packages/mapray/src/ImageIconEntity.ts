import Entity, { isJsonValueGiven, isRequiredJsonEntryValueGiven, getLastJsonEntry } from "./Entity";
import Primitive from "./Primitive";
import Scene from "./Scene";
import Mesh from "./Mesh";
import GLEnv from "./GLEnv";
import Texture from "./Texture";
import SamplerState from "./gpu/SamplerState";
import ImageIconMaterial from "./ImageIconMaterial";
import GeoMath, { Vector2, Vector3, Matrix } from "./GeoMath";
import GeoPoint from "./GeoPoint";
import RenderStage from "./RenderStage";
import AltitudeMode from "./AltitudeMode";
import EntityRegion from "./EntityRegion";
import { ImageIconLoader, IconLoaderItem } from "./IconLoader";
import Dom from "./util/Dom";
import Color from "./util/Color";
import EasyBindingBlock from "./animation/EasyBindingBlock";
import Curve from "./animation/Curve";
import Type from "./animation/Type";
import AnimUtil from "./animation/AnimUtil";
import Resource, { URLResource } from "./Resource";
import AbstractPointEntity from "./AbstractPointEntity";
import { TextureSizeLimit, TextureSize } from "./TextureSizeLimit";
import { MaprayError, LogCode, LogLevel, LogSource, describeValue } from "./MaprayError";
import { hasFiniteComponents, reportVector } from "./RenderValueGuard";


/**
 * 画像アイコンエンティティ
 *
 * 1 つのエンティティは 1 つの画像を 1 つの位置に表示する。
 * 画像を {@link setImage}、位置を {@link setPosition} で設定し、両方がそろった時点で描画の対象になる。
 *
 * @animationBinding
 *
 * | Name        | Type                      |
 * | ----------- | ------------------------- |
 * | position    | vector3                   |
 * | size        | vector2, number           |
 * | image       | string                    |
 *
 * @example
 * ```ts
 * const icon = new mapray.ImageIconEntity( viewer.scene );
 * icon.setImage( "./icon.png" );
 * icon.setSize( [ 32, 32 ] );
 * icon.setPosition( new mapray.GeoPoint( 139.7, 35.6, 100 ) );
 * viewer.scene.addEntity( icon );
 * ```
 */
class ImageIconEntity extends AbstractPointEntity {

    /** 描画に使う entry。位置と画像の両方が設定されるまでは空で、そろった後は 1 件 */
    private _entries: ImageIconEntity.ImageEntry[] = [];

    private _image: string | HTMLImageElement | HTMLCanvasElement | null = null;

    /** {@link _setImageResource} で {@link _image} に使ったローダー。{@link setImage} で設定した画像では `null` */
    private _image_loader: ImageIconLoader | null = null;

    /** {@link _setImageResource} で設定した {@link _image} の Resource を得られなかったか */
    private _image_unresolved: boolean = false;

    /** {@link _image} の読み込みを {@link ImageIconEntity.ImageUsage.isCanceled} で捨てたか。真なら同じ画像を設定し直したときに読み込み直す */
    private _image_discarded: boolean = false;

    /** {@link _switchIcon} を呼んだ回数。同じアイコンに登録した古い呼び出しの onEnd を見分ける */
    private _image_set_count: number = 0;

    /** 描画に使う値。setter で値が変わったら null にし、次に読むときに作り直す */
    private _draw_values: ImageIconEntity.DrawValues | null = null;

    private _icon: IconLoaderItem | null = null;

    /** 最後に設定した画像のうち、読み込みを待っているもの。読み込み終えるまで {@link icon} は直前の画像のまま */
    private _pending_icon: IconLoaderItem | null = null;

    private _transform?: Resource.TransformCallback;

    private _primitive_producer: ImageIconEntity.PrimitiveProducer;

    private _parent_props: ImageIconEntity.Props;

    private _alpha_clipping: boolean;

    private _alpha_clip_threshold: number;

    private _mask_color?: Readonly<Vector3>;

    /** {@link _mask_color} を指定したオプションの名前 */
    private _mask_color_feature: string;


    /**
     * @param scene 所属可能シーン
     * @param opts  オプション集合
     */
    constructor( scene: Scene, opts: ImageIconEntity.Option = {} )
    {
        super( scene, opts );

        // 親プロパティ
        this._parent_props = {};

        this._alpha_clipping = opts.alpha_clipping ?? true;
        this._alpha_clip_threshold = opts.alpha_clip_threshold ?? ImageIconEntity.DEFAULT_ALPHA_CLIP_THRESHOLD;

        if ( opts.mask_color ) {
            this._mask_color = Color.createOpaqueColorFromBytes( opts.mask_color );
            this._mask_color_feature = "ImageIconEntity.Option.mask_color";
        }
        else if ( opts.mask_color_normalized ) {
            this._mask_color = GeoMath.copyVector3( opts.mask_color_normalized, GeoMath.createVector3f() );
            this._mask_color_feature = "ImageIconEntity.Option.mask_color_normalized";
        }
        else {
            this._mask_color = undefined;
            this._mask_color_feature = "ImageIconEntity.Option.mask_color";
        }

        this._transform = opts.transform;

        // Entity.PrimitiveProducer インスタンス
        this._primitive_producer = new ImageIconEntity.PrimitiveProducer( this );

        this._setupAnimationBindingBlock();

        // 生成情報から設定
        if ( opts && opts.json ) {
            this._setupByJson( opts.json );
        }
    }


    /** @internal */
    getPrimitiveProducer(): ImageIconEntity.PrimitiveProducer
    {
        return this._primitive_producer;
    }


    /**
     * アニメーションの BindingBlock を初期化
     */
    private _setupAnimationBindingBlock()
    {
        const block = this._animation as EasyBindingBlock;  // 実体は EasyBindingBlock

        const number = Type.find( "number" );
        const string = Type.find( "string" );
        const vector2 = Type.find( "vector2" );

        // パラメータ名: size
        // パラメータ型: vector2 | number
        //   型が vector2 のとき アイコンのピクセルサイズX, Y 順であると解釈
        //   型が number のとき アイコンのピクセルサイズX, Y の値
        const size_temp = GeoMath.createVector2();
        let   size_type: Type | null;

        let size_tsolver = (curve: Curve) => {
            size_type = AnimUtil.findFirstTypeSupported( curve, [vector2, number] );
            return size_type;
        };

        block.addEntry( "size", [vector2, number], size_tsolver, (value: Vector2 | number) => {
            if ( size_type === vector2 ) {
                this.setSize( value as Vector2 );
            }
            else { // size_type === number
                size_temp[0] = value as number;
                size_temp[1] = value as number;
                this.setSize( size_temp );
            }
        } );

        // パラメータ名: image
        // パラメータ型: string
        //   画像の URL。空文字列は使えず、相対 URL は `/` を含むものに限る。使えない値はログに出して読み飛ばす
        block.addEntry( "image", [string], null, (value: string) => {
            const error = this._setImageOrCatch( value );
            if ( error === undefined ) {
                this.__clearRenderValueLog( IMAGE_ANIMATION_SUBJECT );
            }
            else {
                this.__logRenderValueOnce( "ImageIconEntity.setImage()", IMAGE_ANIMATION_SUBJECT, LogLevel.WARNING, MaprayError.codeOf( error, LogCode.INVALID_VALUE ),
                    MaprayError.messageOf( error ) + "; " + IMAGE_ANIMATION_SUBJECT + " is ignored", toLogUrl( value ) );
            }
        } );
    }


    /**
     * アイコンのサイズを指定
     *
     * 未設定なら画像の大きさで表示する。
     *
     * @param size  アイコンのピクセルサイズ。各要素は 0 以上の有限の数
     */
    setSize( size: Vector2 ) {
        this._setVector2Property( "size", size );
    }


    /**
     * アイコンの原点位置を指定
     *
     * @param origin  アイコンの原点位置。左上を (0, 0)、右下を (1, 1) とする。各要素は有限の数
     */
    setOrigin( origin: Vector2 ) {
        this._setVector2Property( "origin", origin );
    }


    /**
     * 描画に使う値を取得
     *
     * setter とオプションで保持した値のうち、描画を壊す値を既定値に置き換えたもの。
     * setter で値が変わった後の最初の呼び出しで作り、次に値が変わるまで同じものを返す。
     *
     * @internal
     */
    getDrawValues(): ImageIconEntity.DrawValues
    {
        return this._draw_values ??= this._resolveDrawValues();
    }


    /**
     * setter とオプションで保持した値から描画に使う値を作る
     *
     * @internal
     */
    private _resolveDrawValues(): ImageIconEntity.DrawValues
    {
        const props = this._parent_props;

        const size = props.size !== undefined && isUsableSize( props.size ) ? props.size : null;

        const origin = props.origin !== undefined && hasFiniteComponents( props.origin, 2 ) ? props.origin : ImageIconEntity.DEFAULT_ORIGIN;

        const alpha_clip_threshold = isFiniteFloat32( this._alpha_clip_threshold ) ? this._alpha_clip_threshold : ImageIconEntity.DEFAULT_ALPHA_CLIP_THRESHOLD;

        const mask = this._mask_color;
        const mask_color = mask !== undefined && isFiniteFloat32( mask[0] ) && isFiniteFloat32( mask[1] ) && isFiniteFloat32( mask[2] ) ? mask : undefined;

        return { size, origin, alpha_clip_threshold, mask_color };
    }


    /**
     * 描画に使う値のうち、既定値に置き換えたものを warning でログに出す
     *
     * 描画の準備で、位置を確かめた後に呼ぶ。
     *
     * @internal
     */
    reportDrawValues(): void
    {
        const props  = this._parent_props;
        const values = this.getDrawValues();

        const size = props.size;
        if ( size !== undefined && values.size === null ) {
            const reason = hasFiniteComponents( size, 2 ) ? "which canvas cannot draw" : "which rendering cannot compute";
            this.__logRenderValueOnce( "ImageIconEntity.setSize()", SIZE_SUBJECT, LogLevel.WARNING, LogCode.INVALID_VALUE,
                SIZE_SUBJECT + " is [" + size[0] + ", " + size[1] + "], " + reason + "; the size of the image is used instead" );
        }
        else {
            this.__clearRenderValueLog( SIZE_SUBJECT );
        }

        if ( props.origin !== undefined ) {
            reportVector( this, "ImageIconEntity.setOrigin()", ORIGIN_SUBJECT, props.origin, values.origin );
        }
        else {
            this.__clearRenderValueLog( ORIGIN_SUBJECT );
        }

        const threshold = this._alpha_clip_threshold;
        if ( values.alpha_clip_threshold !== threshold ) {
            this.__logRenderValueOnce( "ImageIconEntity.Option.alpha_clip_threshold", ALPHA_CLIP_THRESHOLD_SUBJECT, LogLevel.WARNING, LogCode.INVALID_VALUE,
                ALPHA_CLIP_THRESHOLD_SUBJECT + " is " + threshold + ", which rendering cannot compute; " + values.alpha_clip_threshold + " is used instead" );
        }
        else {
            this.__clearRenderValueLog( ALPHA_CLIP_THRESHOLD_SUBJECT );
        }

        const mask = this._mask_color;
        if ( mask !== undefined && values.mask_color === undefined ) {
            this.__logRenderValueOnce( this._mask_color_feature, MASK_COLOR_SUBJECT, LogLevel.WARNING, LogCode.INVALID_VALUE,
                MASK_COLOR_SUBJECT + " is [" + mask[0] + ", " + mask[1] + ", " + mask[2] + "], which rendering cannot compute; no mask color is used instead" );
        }
        else {
            this.__clearRenderValueLog( MASK_COLOR_SUBJECT );
        }
    }


    /**
     * @internal
     */
    get parent_props(): ImageIconEntity.Props {
        return this._parent_props;
    }


    /**
     * 描画に使う entry
     *
     * @internal
     */
    get entries(): ImageIconEntity.ImageEntry[] {
        return this._entries;
    }


    /**
     * 表示する画像
     *
     * 未設定なら `null`。{@link setImage} に渡した値をそのまま返す。
     */
    get image(): string | HTMLImageElement | HTMLCanvasElement | null
    {
        return this._image;
    }


    /**
     * 表示する画像を設定
     *
     * 値の種類ごとに、次のように画像を用意する。
     *
     * - URL (文字列)
     *   - その URL から読み込む。
     *   - 空文字列は指定できない。
     *   - 相対 URL は `./icon.png` のように `/` を含むものに限る。
     *   - {@link ImageIconEntity.Option.transform} があれば、URL をそれで変換してから読み込む。
     * - `HTMLImageElement`・`HTMLCanvasElement`
     *   - 呼び出した時点の画素を使う。後から内容を変えても表示は変わらない。
     *   - 画素を読めるもの (CORS を許可されていない別オリジンの画像を含まないもの) に限る。
     *   - {@link ImageIconEntity.Option.transform} があれば、画素から作った data URL をそれで変換してから読み込む。
     *   - `HTMLImageElement` は読み込みを終えたもの (`complete` が true のもの) に限り、`naturalWidth`・`naturalHeight` の大きさの画素を使う。`HTMLCanvasElement` は `width`・`height` の大きさの画素を使う。
     *
     * どの種類の値でも、次のように振る舞う。
     *
     * - 直前と同じ値なら何もしない。
     * - 表示中の画像があれば、新しい画像を読み込み終えるまでその画像を表示し続け、読み込み終えた時点で切り替える。
     * - 読み込みの途中で再び呼び出されたら、最後の画像だけに切り替える。
     * - 新しい画像を読み込めなかったら何も表示せず、Viewer のログに出す。
     *
     * @param image  画像の URL、`HTMLImageElement`、または `HTMLCanvasElement`
     *
     * @throws MaprayError   `image` が空文字列か `/` を含まない相対 URL、読み込みを終えていないか大きさの無い `HTMLImageElement`、または画素の無い要素の場合 (画像は変わらない)
     * @throws DOMException  `image` が画素を読めない要素の場合。`name` は `"SecurityError"` (画像は変わらない)
     * @throws Error         `HTMLImageElement` の画素を読むための canvas の 2D コンテキストを作れない場合 (画像は変わらない)
     */
    setImage( image: string | HTMLImageElement | HTMLCanvasElement ): void
    {
        if ( this._image === image && !this._image_discarded ) {
            return;
        }

        const resource = this._createImageResource( image );
        this._image = image;
        this._image_loader = null;
        this._image_unresolved = false;
        this._image_discarded = false;

        this._switchIcon( getPageIconLoader( this._transform ).load( resource ) );
    }


    /**
     * 解決済みの Resource から画像を読み込んで表示する
     *
     * {@link setImage} と同じく、新しい画像を読み込み終えるまで表示中の画像を表示し続け、最後に設定した画像だけに切り替える。
     * 直前と同じ `image` を同じ `loader` で設定し、Resource を得られたかどうかも同じなら何もせず、その画像のアイコンを返す。
     *
     * @param image   {@link image} が返す値
     * @param source  画像の Resource。読み込む前に失敗が分かった場合はその理由
     * @param loader  `source` を読み込むローダー
     * @param usage   読み込みを終えた画像を反映するか、失敗をログに出すかの判定。省略時は常に反映し、ログに出す
     * @returns `image` のアイコン
     *
     * @internal
     */
    _setImageResource( image: string, source: Resource | Error, loader: ImageIconLoader, usage?: ImageIconEntity.ImageUsage ): IconLoaderItem
    {
        const unresolved = source instanceof Error;
        if ( this._image === image && this._image_loader === loader && this._image_unresolved === unresolved && !this._image_discarded ) {
            const current = this._pending_icon ?? this._icon;
            if ( current !== null ) {
                return current;
            }
        }

        this._image = image;
        this._image_loader = loader;
        this._image_unresolved = unresolved;
        this._image_discarded = false;

        const icon = source instanceof Error ? IconLoaderItem.createAborted( source ) : loader.load( source );
        this._switchIcon( icon, usage );
        return icon;
    }


    /**
     * 最後に設定した画像のアイコンに切り替える
     *
     * 表示中の画像があれば、`icon` を読み込み終えるまでその画像を表示し続ける。
     *
     * @internal
     */
    private _switchIcon( icon: IconLoaderItem, usage?: ImageIconEntity.ImageUsage ): void
    {
        const set_count = ++this._image_set_count;

        if ( this._icon !== null && this._icon.isLoaded() ) {
            this._pending_icon = icon;
            icon.onEnd( () => {
                const latest = set_count === this._image_set_count;
                if ( usage?.isCanceled() ) {
                    if ( latest && this._pending_icon === icon ) {
                        this._pending_icon = null;
                        this._image_discarded = true;
                    }
                    return;
                }
                if ( latest && this._pending_icon === icon ) {
                    this._pending_icon = null;
                    this._icon = icon;
                    this._primitive_producer.onImageLoaded( icon );
                }
                if ( !usage?.isFailureLogSuppressed() ) {
                    this._logIfFailed( icon, set_count );
                }
            } );
            return;
        }

        this._pending_icon = null;
        this._icon = icon;
        icon.onEnd( () => {
            const latest = set_count === this._image_set_count;
            if ( usage?.isCanceled() ) {
                // 画像を共有する他の Entity のため icon は中断せず、この Entity の参照だけを描かない項目にする
                if ( latest && this._icon === icon ) {
                    this._icon = IconLoaderItem.createAborted( new Error( "the image is no longer used" ) );
                    this._image_discarded = true;
                }
                return;
            }
            if ( latest && this._icon === icon ) {
                this._primitive_producer.onImageLoaded( icon );
            }
            if ( !usage?.isFailureLogSuppressed() ) {
                this._logIfFailed( icon, set_count );
            }
        } );

        this._ensureEntry();
        this._primitive_producer.onChangeChildProperty();
    }


    /**
     * 画像を読み込む Resource を作る
     *
     * 読み込みの準備ができない値なら、その理由を書いた例外を投げる。
     */
    private _createImageResource( image: string | HTMLImageElement | HTMLCanvasElement ): URLResource
    {
        if ( typeof image === "string" ) {
            // URLResource は空文字列を現在のページの URL として扱う
            if ( image === "" ) {
                throw new MaprayError( LogCode.INVALID_VALUE, "the image URL is empty; give a URL such as \"./icon.png\"", { feature: "image" } );
            }
            try {
                return new URLResource( image, { transform: this._transform } );
            }
            catch ( error ) {
                throw new MaprayError( LogCode.UNSUPPORTED_FEATURE, "the image URL " + JSON.stringify( image ) + " is not supported (" + MaprayError.messageOf( error ) + "); give a URL that contains \"/\", such as \"./icon.png\"", { feature: "image", url: toLogUrl( image ) } );
            }
        }

        if ( image instanceof HTMLImageElement && ( !image.complete || image.naturalWidth === 0 ) ) {
            throw new MaprayError( LogCode.INVALID_VALUE, "the image element has not been loaded or has no size", { feature: "image" } );
        }

        // 画素を読めない要素の SecurityError はそのまま伝える
        const url = Dom.toBase64String( image );
        try {
            return new URLResource( url, { transform: this._transform } );
        }
        catch {
            throw new MaprayError( LogCode.INVALID_VALUE, "the image element has no pixels", { feature: "image" } );
        }
    }


    /**
     * 最後に画像を設定したときに始めた読み込みに失敗していたら、1 回ログに出す
     *
     * @param set_count  `icon` に切り替えた呼び出しでの {@link _image_set_count}
     */
    private _logIfFailed( icon: IconLoaderItem, set_count: number ): void
    {
        // 後から別の値を設定していれば、この読み込みの画像はもう使わないので出さない
        if ( icon.status !== IconLoaderItem.Status.ABORTED || set_count !== this._image_set_count ) {
            return;
        }
        const image = this._image;
        const url = toLogUrl( image );
        const reason  = icon.error !== undefined ? " (" + MaprayError.messageOf( icon.error ) + ")" : "";
        const source  = url !== undefined ? JSON.stringify( url ) : typeof image === "string" ? "of the data URL" : "of the element";
        const message = "the image " + source + " cannot be loaded" + reason + "; nothing is shown";
        const code = MaprayError.codeOf( icon.error, LogCode.FETCH_ERROR );
        this.scene.log( new MaprayError( code, message, { level: LogLevel.ERROR, feature: "image", url, target: this } ), LogSource.ENTITY );
    }


    /**
     * 描画に使うアイコン画像
     *
     * @internal
     */
    get icon(): IconLoaderItem | null
    {
        return this._icon;
    }


    /** @internal */
    protected override onChangeAltitudeMode( _prev_mode: AltitudeMode ): void
    {
        this._primitive_producer.onChangeAltitudeMode();
    }


    /** @internal */
    protected override onChangePosition(): void
    {
        this._ensureEntry();
        this._primitive_producer.onChangeChildProperty();
    }


    private _ensureEntry()
    {
        if ( this._entries.length === 0 && this.has_position && this._icon !== null ) {
            this._entries.push( new ImageIconEntity.ImageEntry( this ) );
        }
    }


    /**
     * 専用マテリアルを取得
     *
     * @internal
     */
    _getMaterial( render_target: RenderStage.RenderTarget )
    {
        const scene = this.scene;
        const material_cache = scene.viewer.material_cache;
        if ( render_target === RenderStage.RenderTarget.SCENE ) {
            return material_cache.image_icon_material ??= new ImageIconMaterial( scene.glenv );
        }
        else if (render_target === RenderStage.RenderTarget.RID) {
            return material_cache.image_icon_pick_material ??= new ImageIconMaterial( scene.glenv, { ridMaterial: true } );
        }
        else {
            throw new Error("unknown render target: " + render_target);
        }
    }


    private _setVector2Property( name: "size" | "origin", value: Vector2 )
    {
        const dst = this._parent_props[name];
        if ( dst === undefined ) {
            this._parent_props[name] = GeoMath.copyVector2( value, GeoMath.createVector2f() );
        }
        // 保持する値は float32 なので、float32 にした値で比べる (そのまま比べると同じ値でも変わったことになる)
        else if ( dst[0] !== Math.fround( value[0] ) || dst[1] !== Math.fround( value[1] ) ) {
            GeoMath.copyVector2( value, dst );
        }
        else {
            return;
        }
        this._draw_values = null;
        this._primitive_producer.onChangeParentProperty();
    }

    private _setupByJson( json: ImageIconEntity.Json )
    {
        // 派生クラスの初期化前に呼ばれるので、派生クラスが override できる setSize()・setOrigin() は通さない
        if ( isJsonValueGiven( this, "size",   json.size,   "an array" ) ) this._setVector2Property( "size",   json.size );
        if ( isJsonValueGiven( this, "origin", json.origin, "an array" ) ) this._setVector2Property( "origin", json.origin );

        const entry = getLastJsonEntry<ImageIconEntity.ImageIconJson>( this, json.entries );
        if ( entry === undefined ) {
            return;
        }
        // entry の値を後に設定して、json の直下の値より優先する
        if ( isJsonValueGiven( this, "size",   entry.size,   "an array" ) ) this._setVector2Property( "size",   entry.size );
        if ( isJsonValueGiven( this, "origin", entry.origin, "an array" ) ) this._setVector2Property( "origin", entry.origin );
        if ( isJsonValueGiven( this, "transform", entry.transform, "a function" ) ) this._transform ??= entry.transform;
        const image_src: unknown = entry.image_src;
        if ( isRequiredJsonEntryValueGiven( this, "image_src", image_src, "a string", "nothing is shown" ) ) {
            if ( typeof image_src !== "string" ) {
                this._logJsonImageProblem( LogCode.INVALID_VALUE, "image_src " + describeValue( image_src ) + " of the entry is not a string; nothing is shown", undefined );
            }
            else {
                const error = this._setImageOrCatch( image_src );
                if ( error !== undefined ) {
                    this._logJsonImageProblem( MaprayError.codeOf( error, LogCode.INVALID_VALUE ), MaprayError.messageOf( error ) + "; nothing is shown", toLogUrl( image_src ) );
                }
            }
        }
        this._setPositionByJson( entry.position );
    }


    /**
     * {@link setImage} で画像を設定する
     *
     * @returns {@link setImage} が投げた `MaprayError`。設定できたら `undefined`
     */
    private _setImageOrCatch( image: string ): MaprayError | undefined
    {
        try {
            this.setImage( image );
            return undefined;
        }
        catch ( error ) {
            if ( error instanceof MaprayError ) {
                return error;
            }
            throw error;
        }
    }


    /**
     * json の entry の画像を設定できなかったことをログに出す
     *
     * `feature` は json のほかのキーと同じくキーの名前にする。読み込みの失敗は json から設定した画像でも {@link setImage} と同じ `image`。
     */
    private _logJsonImageProblem( code: LogCode, message: string, url: string | undefined ): void
    {
        this.scene.log( new MaprayError( code, message, { level: LogLevel.WARNING, feature: "image_src", url, target: this } ), LogSource.ENTITY );
    }


    /**
     * @internal
     */
    getAlphaClipping(): boolean
    {
        return this._alpha_clipping;
    }


    /**
     * @internal
     */
    getAlphaClipThreshold(): number
    {
        return this._alpha_clip_threshold;
    }


    /**
     * @internal
     */
    getMaskColor(): Readonly<Vector3> | undefined
    {
        return this._mask_color;
    }

}




namespace ImageIconEntity {

// クラス定数の定義
export const DEFAULT_COLOR       = GeoMath.createVector3f( [1, 1, 1] );
export const SAFETY_PIXEL_MARGIN = 1;
export const MAX_IMAGE_WIDTH     = 4096;
export const CIRCLE_SEP_LENGTH   = 32;
export const DEFAULT_ICON_SIZE   = GeoMath.createVector2f( [30, 30] );
export const DEFAULT_ORIGIN      = GeoMath.createVector2f( [ 0.5, 0.5 ] );
export const DEFAULT_ALPHA_CLIP_THRESHOLD = 0.5;


/**
 * {@link ImageIconEntity._setImageResource} で設定した画像の使われ方
 *
 * @internal
 */
export class ImageUsage {

    private readonly _check_canceled: () => boolean;

    private readonly _is_failure_log_suppressed: () => boolean;

    private _canceled: boolean = false;

    /**
     * @param check_canceled             画像の読み込みを取り消したかの判定
     * @param is_failure_log_suppressed  {@link isFailureLogSuppressed} の判定
     */
    constructor( check_canceled: () => boolean, is_failure_log_suppressed: () => boolean )
    {
        this._check_canceled            = check_canceled;
        this._is_failure_log_suppressed = is_failure_log_suppressed;
    }

    /**
     * 読み込みを取り消したか。真なら読み込みを終えた画像を表示に反映せず、失敗もログに出さない
     *
     * `check_canceled` が一度真を返したら、以後は判定を呼ばず真を返し続ける。
     */
    isCanceled(): boolean
    {
        return this._canceled ||= this._check_canceled();
    }

    /** 読み込みの失敗をログに出さないか。取り消しと違い、偽に戻ることがある */
    isFailureLogSuppressed(): boolean
    {
        return this._is_failure_log_suppressed();
    }
}


export interface Option extends Entity.Option {
    json?: ImageIconEntity.Json;
   
    /**
     * アルファクリップ有効フラグ
     * 省略時はtrue
     */
    alpha_clipping?: boolean;

    /**
     * アルファクリッピングの閾値
     * 省略時は0.5
     */
    alpha_clip_threshold?: number;

    /**
     * マスク色(0 ~ 255)
     */
    mask_color?: Vector3;

    /**
     * マスク色(0.0 ~ 1.0)
     */
    mask_color_normalized?: Vector3;

    /**
     * URL 変換関数
     *
     * {@link ImageIconEntity.setImage} に渡した画像を読み込むときに、その URL の変換に使う。
     */
    transform?: Resource.TransformCallback;
}



/**
 * {@link ImageIconEntity.setSize} と {@link ImageIconEntity.setOrigin} で設定した値
 *
 * @internal
 */
export interface Props {
    size?: Vector2;

    origin?: Vector2;
}



/**
 * 描画に使う値 ({@link ImageIconEntity.getDrawValues})
 *
 * @internal
 */
export interface DrawValues {
    /** アイコンの大きさ。`null` なら画像の大きさ */
    size: Readonly<Vector2> | null;

    origin: Readonly<Vector2>;

    alpha_clip_threshold: number;

    mask_color: Readonly<Vector3> | undefined;

}



export interface Json extends Entity.Json {

    /**
     * 複数の要素を与えた場合は最後の要素だけを使う。
     */
    entries: ImageIconJson[];

    size?: Vector2;

    origin?: Vector2;
}


export interface ImageIconJson {
    image_src: string;

    position: [ x: number, y: number ];

    /** アイコンサイズ */
    size?: Vector2;

    /** アイコンの原点位置 */
    origin?: Vector2;

    /** シーン JSON のスキーマにあるキー。値は使わない */
    id?: string;

    /**
     * URL 変換関数
     *
     * {@link ImageIconEntity.Option.transform} を指定しなかったときだけ使う。
     * 関数なのでシーンファイルには書けず、JavaScript から json を渡すときだけ使える。
     */
    transform?: Resource.TransformCallback;
}



/**
 * PrimitiveProducer
 *
 * TODO: relative で標高の変化のたびにテクスチャを生成する必要はないので
 *       Layout でのテクスチャの生成とメッシュの生成を分離する
 *
 * @internal
 */
export class PrimitiveProducer extends Entity.PrimitiveProducer {

    private _glenv: GLEnv;

    private _dirty: boolean;

    private _properties: {
        image: null | Texture,
        alpha_clipping: boolean,
        alpha_clip_threshold: number,
        mask_color: Readonly<Vector3> | undefined,
    };

    private _primitive: Primitive;

    private _pickPrimitive: Primitive;

    private _primitives: Primitive[];

    private _pickPrimitives: Primitive[];

    private _transform: Matrix;

    private readonly _texture_limit: TextureSizeLimit;


    /**
     * @param entity
     */
    constructor( entity: ImageIconEntity )
    {
        super( entity );

        this._glenv = entity.scene.glenv;
        this._texture_limit = new TextureSizeLimit( this._glenv );
        this._dirty = true;

        // プリミティブの要素
        this._transform  = GeoMath.setIdentity( GeoMath.createMatrix() );
        this._properties = {
            image: null,       // アイコン画像
            alpha_clipping: entity.getAlphaClipping(),
            alpha_clip_threshold: entity.getAlphaClipThreshold(),
            mask_color: entity.getMaskColor(),
        };

        // プリミティブ
        var primitive = new Primitive( this._glenv, null, entity._getMaterial( RenderStage.RenderTarget.SCENE ), this._transform );
        primitive.properties = this._properties;
        this._primitive = primitive;

        var pickPrimitive = new Primitive( this._glenv, null, entity._getMaterial( RenderStage.RenderTarget.RID ), this._transform );
        pickPrimitive.properties = this._properties;
        this._pickPrimitive = pickPrimitive;

        // プリミティブ配列
        this._primitives = [];

        this._pickPrimitives = [];
    }


    getEntity(): ImageIconEntity {
        return super.getEntity() as ImageIconEntity;
    }


    override createRegions()
    {
        const region = new EntityRegion();

        const position = this.getEntity().getPositionRef();
        if ( position !== null ) {
            region.addPoint( position );
        }

        return [region];
    }


    /**
     */
    override onChangeElevation( regions: EntityRegion[] )
    {
        this._dirty = true;
    }


    /**
     */
    override getPrimitives( stage: RenderStage ): Primitive[]
    {
        this._updatePrimitive();
        return stage.getRenderTarget() === RenderStage.RenderTarget.SCENE ? this._primitives : this._pickPrimitives;
    }


    /**
     * 親プロパティが変更されたことを通知
     */
    onChangeParentProperty()
    {
        this._dirty = true;
    }


    /**
     * 子プロパティが変更されたことを通知
     */
    onChangeChildProperty()
    {
        this._dirty = true;
    }


    /**
     * 高度モードが変更されたことを通知
     */
    onChangeAltitudeMode()
    {
        this._dirty = true;
    }


    /**
     * 
     */
    onImageLoaded( image: IconLoaderItem ) {
        this._dirty = true;
    }


    get transform(): Matrix {
        return this._transform;
    }


    /**
     * プリミティブの更新
     *
     * 入力:
     *   this.entity.entries
     *   this._dirty
     * 出力:
     *   this._transform
     *   this._properties.image
     *   this._primitive.mesh
     *   this._primitives
     *   this._dirty
     *
     * @return {array.<mapray.Prmitive>}  this._primitives
     *
     */
    private _updatePrimitive()
    {
        if ( !this._dirty ) {
            // 更新する必要はない
            return;
        }

        const entity = this.getEntity();
        if ( entity.entries.length == 0 || !entity.checkPositionForDraw() ) {
            this._primitives = [];
            this._pickPrimitives = [];
            this._dirty = false;
            return;
        }

        entity.reportDrawValues();
        const values = entity.getDrawValues();
        this._properties.alpha_clip_threshold = values.alpha_clip_threshold;
        this._properties.mask_color           = values.mask_color;

        // 各エントリーの GOCS 位置を生成 (平坦化配列)
        var gocs_array = this._createFlatGocsArray();

        // プリミティブの更新
        //   primitive.transform
        this._updateTransform( gocs_array );

        var layout = new Layout( this, gocs_array, this._texture_limit );
        if ( !layout.isValid() ) {
            const oversized = layout.oversized_size;
            if ( oversized !== null ) {
                entity.__clearRenderValueLog( TEXTURE_WIDTH_SUBJECT );
                this._texture_limit.logExceeded( entity, "ImageIconEntity texture size", TEXTURE_SIZE_SUBJECT, oversized );
            }
            else if ( layout.canceled_width > 0 ) {
                const message = TEXTURE_WIDTH_SUBJECT + " is " + layout.canceled_width + " pixels, more than the limit " + ImageIconEntity.MAX_IMAGE_WIDTH + "; the entity is not drawn";
                entity.__clearRenderValueLog( TEXTURE_SIZE_SUBJECT );
                entity.__logRenderValueOnce( "ImageIconEntity texture width", TEXTURE_WIDTH_SUBJECT, LogLevel.ERROR, LogCode.EXCEEDED_LIMIT, message );
            }
            this._primitives = [];
            this._pickPrimitives = [];
            this._dirty = false;
            return;
        }
        entity.__clearRenderValueLog( TEXTURE_WIDTH_SUBJECT );
        entity.__clearRenderValueLog( TEXTURE_SIZE_SUBJECT );

        // テクスチャ設定
        var properties = this._properties;
        if ( properties.image ) {
            properties.image.dispose();
        }
        properties.image = layout.texture;

        // メッシュ生成
        var mesh_data = {
            vtype: [
                { name: "a_position", size: 3 },
                { name: "a_offset",   size: 2 },
                { name: "a_texcoord", size: 2 },
            ],
            vertices: layout.vertices,
            indices:  layout.indices
        };
        var mesh = new Mesh( this._glenv, mesh_data );

        // メッシュ設定
        //   primitive.mesh
        var primitive = this._primitive;
        if ( primitive.mesh ) {
            primitive.mesh.dispose();
        }
        primitive.mesh = mesh;

        var pickPrimitive = this._pickPrimitive;
        if ( pickPrimitive.mesh ) {
            pickPrimitive.mesh.dispose();
        }
        pickPrimitive.mesh = mesh;

        // 更新に成功
        this._primitives = [primitive];
        this._pickPrimitives = [pickPrimitive];
        this._dirty = false;
    }


    /**
     * プリミティブの更新
     *
     * 条件:
     *   this.entity.entries.length > 0
     * 入力:
     *   this.entity.entries.length
     * 出力:
     *   this._transform
     *
     * @param gocs_array  GOCS 平坦化配列
     */
    private _updateTransform( gocs_array: Float64Array )
    {
        var num_entries = this.getEntity().entries.length;
        var        xsum = 0;
        var        ysum = 0;
        var        zsum = 0;

        for ( let i = 0; i < num_entries; ++i ) {
            let ibase = 3*i;
            xsum += gocs_array[ibase];
            ysum += gocs_array[ibase + 1];
            zsum += gocs_array[ibase + 2];
        }

        // 変換行列の更新
        var transform = this._transform;
        transform[12] = xsum / num_entries;
        transform[13] = ysum / num_entries;
        transform[14] = zsum / num_entries;
    }


    /**
     * GOCS 平坦化配列を取得
     *
     * 入力: this.entity.entries
     *
     * @return GOCS 平坦化配列
     */
    private _createFlatGocsArray(): Float64Array
    {
        const num_points = this.getEntity().entries.length;
        return GeoPoint.toGocsArray( this._getFlatGeoPoints_with_Absolute(), num_points,
                                     new Float64Array( 3 * num_points ) );
    }


    /**
     * GeoPoint 平坦化配列を取得 (絶対高度)
     *
     * 入力: this.entity.entries
     *
     * @return GeoPoint 平坦化配列
     */
    private _getFlatGeoPoints_with_Absolute(): Float64Array
    {
        const owner      = this.getEntity();
        const entries    = owner.entries;
        const num_points = entries.length;
        const flat_array = new Float64Array( 3 * num_points );

        // flat_array[] に経度要素と緯度要素を設定
        for ( let i = 0; i < num_points; ++i ) {
            let pos = entries[i].getPosition();
            flat_array[3*i]     = pos.longitude;
            flat_array[3*i + 1] = pos.latitude;
        }

        switch ( owner.altitude_mode ) {
        case AltitudeMode.RELATIVE:
        case AltitudeMode.CLAMP:
            // flat_array[] の高度要素に現在の標高を設定
            owner.scene.viewer.getElevations( num_points, flat_array, 0, 3, flat_array, 2, 3 );

            if ( owner.altitude_mode === AltitudeMode.RELATIVE ) {
                // flat_array[] の高度要素に絶対高度を設定
                for ( let i = 0; i < num_points; ++i ) {
                    flat_array[3*i + 2] += entries[i].getPosition().altitude;
                }
            }
            break;

        default: // AltitudeMode.ABSOLUTE
            // flat_array[] の高度要素に絶対高度を設定
            for ( let i = 0; i < num_points; ++i ) {
                flat_array[3*i + 2] = entries[i].getPosition().altitude;
            }
            break;
        }

        return flat_array;
    }

}



/**
 * 描画に使う画像アイコンの entry
 *
 * 描画に使う値はすべて owner の ImageIconEntity から読む。
 *
 * @internal
 */
export class ImageEntry {

    private _owner: ImageIconEntity;

    /** 大きさが未設定のときに {@link getSize} が返す画像の大きさ */
    private readonly _image_size = GeoMath.createVector2f();

    /**
     * @param owner  この entry を持つ ImageIconEntity
     */
    constructor( owner: ImageIconEntity ) {
        this._owner = owner;
    }


    /**
     * 位置
     */
    getPosition(): Readonly<GeoPoint>
    {
        // 描画の準備で checkPositionForDraw() が true を返した後にだけ呼ばれるので null にならない
        return this._owner.getPositionRef() as Readonly<GeoPoint>;
    }


    /**
     * アイコン画像
     */
    get icon(): IconLoaderItem
    {
        return this._owner.icon as IconLoaderItem;
    }


    /**
     * アイコンサイズ (Pixels)
     */
    getSize(): Readonly<Vector2>
    {
        const size = this._owner.getDrawValues().size;
        if ( size !== null ) {
            return size;
        }
        const icon = this.icon;
        this._image_size[0] = icon.width;
        this._image_size[1] = icon.height;
        return this._image_size;
    }


    /**
     * アイコンオリジン位置 (左上を(0, 0)、右下を(1, 1)とする数字を指定する。)
     */
    getOrigin(): Readonly<Vector2>
    {
        return this._owner.getDrawValues().origin;
    }


    isLoaded() {
        return this.icon.isLoaded();
    }


    draw( context: CanvasRenderingContext2D, x: number, y: number, width: number, height: number ) {
        this.icon.draw( context, x, y, width, height );
    }
}




export const iconLoader = new ImageIconLoader();




/**
 * 画像を Canvas 上に配置し、テクスチャと頂点を作る
 * @internal
 */
class Layout {

    private _owner: PrimitiveProducer;

    private _is_valid: boolean;

    private _texture!: Texture;

    private _vertices: number[];

    private _indices: number[];

    /**
     * 大きすぎて描かない画像の横画素数 (左右のマージンを含む)。描く場合と画像を読み込んでいない場合は 0
     */
    readonly canceled_width: number;

    /**
     * キャンバスの幅か高さがデバイスの上限を超えたときのキャンバスの大きさ。超えていなければ `null`
     */
    readonly oversized_size: Readonly<TextureSize> | null = null;


    /**
     * 入力:
     *   owner._glenv
     *   owner.entity._entries
     *   owner._transform
     *
     * @param owner          所有者
     * @param gocs_array     GOCS 平坦化配列
     * @param texture_limit  デバイスが作れるテクスチャの大きさ
     */
    constructor( owner: PrimitiveProducer, gocs_array: Float64Array, texture_limit: TextureSizeLimit )
    {
        this._owner = owner;
        this._is_valid = false;
        this._vertices = [];
        this._indices = [];
        this.canceled_width = 0;

        const entry = owner.getEntity().entries[0];
        if ( !entry.isLoaded() ) {
            return;
        }

        const size = entry.getSize();
        const margin = ImageIconEntity.SAFETY_PIXEL_MARGIN;
        const width  = Math.ceil( size[0] ) + 2 * margin;
        const height = Math.ceil( size[1] ) + 2 * margin;
        if ( width > ImageIconEntity.MAX_IMAGE_WIDTH ) {
            this.canceled_width = width;
            return;
        }
        const canvas_size = { width, height };
        if ( texture_limit.exceeds( canvas_size ) ) {
            this.oversized_size = canvas_size;
            return;
        }

        this._is_valid = true;
        this._texture  = this._createTexture( entry, width, height, size );
        this._vertices = this._createVertices( entry, width, height, size, gocs_array );
        this._indices  = [ 0, 1, 2, 0, 2, 3 ];
    }


    /**
     * 有効なオブジェクトか？
     *
     * 無効のとき、他のメソッドは呼び出せない。
     * @return 有効のとき true, 無効のとき false
     */
    isValid(): boolean
    {
        return this._is_valid;
    }


    /**
     * テクスチャ
     */
    get texture(): Texture
    {
        return this._texture;
    }


    /**
     * 頂点配列
     */
    get vertices(): number[]
    {
        return this._vertices;
    }


    /**
     * インデックス配列
     */
    get indices(): number[]
    {
        return this._indices;
    }


    /**
     * テクスチャを生成
     *
     * @param entry   描く entry
     * @param width   キャンバスの横幅
     * @param height  キャンバスの高さ
     * @param size    画像の大きさ
     */
    private _createTexture( entry: ImageEntry, width: number, height: number, size: Readonly<Vector2> ): Texture
    {
        const context = Dom.createCanvasContext( width, height );

        const margin = ImageIconEntity.SAFETY_PIXEL_MARGIN;
        entry.draw( context, margin, margin, size[0], size[1] );

        const entity = this._owner.getEntity();
        const maskColor = entity.getDrawValues().mask_color;

        const glenv = entity.scene.glenv;
        return new Texture( glenv, context.canvas, {
            sampler: maskColor ? SamplerState.NEAREST_CLAMP : SamplerState.LINEAR_CLAMP,
        } );
    }


    /**
     * 頂点配列を生成
     *
     * @param  entry       描く entry
     * @param  width       キャンバスの横幅
     * @param  height      キャンバスの高さ
     * @param  size        画像の大きさ
     * @param  gocs_array  GOCS 平坦化配列
     * @return 頂点配列 [左上, 左下, 右下, 右上]
     */
    private _createVertices( entry: ImageEntry, width: number, height: number, size: Readonly<Vector2>, gocs_array: Float64Array ): number[]
    {
        // 画像の原点 (GOCS)
        const transform = this._owner.transform;
        const xo = transform[12];
        const yo = transform[13];
        const zo = transform[14];

        /*

        |<----size[0]px---->|

        0-------------------3 ------------------
        |                   |  ^              ^ 
        |                   |  | origin[1]    | 
        |                   |  |              | 
        |                   |  v              | size[1]px
        |           o       | ---             | 
        |                   |  ^              | 
        |                   |  | 1-origin[1]  | 
        |                   |  v              v 
        1-------------------2 ------------------
        
        |           |<----->|    1 - origin[0]
        |<--------->|            origin[0]
        */

        const origin = entry.getOrigin();

        // Relativize based on (xo, yo, zo)
        const xm = gocs_array[0] - xo;
        const ym = gocs_array[1] - yo;
        const zm = gocs_array[2] - zo;

        // Image dimensions (Image Coordinate)
        const xc = ImageIconEntity.SAFETY_PIXEL_MARGIN;
        const yc = ImageIconEntity.SAFETY_PIXEL_MARGIN;
        const xsize = size[0];
        const ysize = size[1];

        const xn = 1 / width;
        const yn = 1 / height;

        return [
            // p0
            xm, ym, zm,                                         // a_position
            -origin[0]*size[0], (origin[1])*size[1],            // a_offset
            xc * xn, 1.0 - yc * yn,                             // a_texcoord

            // p1
            xm, ym, zm,                                         // a_position
            -origin[0]*size[0], -(1-origin[1])*size[1],         // a_offset
            xc * xn, 1 - (yc + ysize) * yn,                     // a_texcoord

            // p2
            xm, ym, zm,                                         // a_position
            (1-origin[0])*size[0], -(1-origin[1])*size[1],      // a_offset
            (xc + xsize) * xn, 1 - (yc + ysize) * yn,           // a_texcoord

            // p3
            xm, ym, zm,                                         // a_position
            (1-origin[0])*size[0], origin[1]*size[1],           // a_offset
            (xc + xsize) * xn, 1 - yc * yn,                     // a_texcoord
        ];
    }
}



} // namespace ImageIconEntity



/** {@link ImageIconEntity.Option.transform} ごとのローダー。transform で読み込む画像が変わるので、同じ URL でも共有しない */
const transformIconLoaders = new WeakMap<Resource.TransformCallback, ImageIconLoader>();


/**
 * {@link ImageIconEntity.setImage} で設定した画像を読み込むローダー
 */
function getPageIconLoader( transform: Resource.TransformCallback | undefined ): ImageIconLoader
{
    if ( transform === undefined ) {
        return ImageIconEntity.iconLoader;
    }
    let loader = transformIconLoaders.get( transform );
    if ( loader === undefined ) {
        loader = new ImageIconLoader();
        transformIconLoaders.set( transform, loader );
    }
    return loader;
}



/**
 * ログに入れる画像の URL。文字列でない値と data URL は入れない
 */
function toLogUrl( image: unknown ): string | undefined
{
    return typeof image === "string" && image !== "" && !image.startsWith( "data:" ) ? image : undefined;
}




const SIZE_SUBJECT = "the icon size";

const IMAGE_ANIMATION_SUBJECT = "the image animation value";

const ORIGIN_SUBJECT = "the icon origin";

const ALPHA_CLIP_THRESHOLD_SUBJECT = "the alpha clip threshold";

const MASK_COLOR_SUBJECT = "the mask color";

const TEXTURE_WIDTH_SUBJECT = "the texture width of the icon";

const TEXTURE_SIZE_SUBJECT = "the texture size of the icon";


function isFiniteFloat32( value: number ): boolean
{
    return Number.isFinite( Math.fround( value ) );
}


function isUsableSize( size: Readonly<Vector2> ): boolean
{
    return hasFiniteComponents( size, 2 ) && size[0] >= 0 && size[1] >= 0;
}



export default ImageIconEntity;
