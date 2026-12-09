import GLEnv from "./GLEnv";
import Entity, { isJsonValueGiven } from "./Entity";
import Scene from "./Scene";
import Primitive from "./Primitive";
import Mesh from "./Mesh";
import Texture from "./Texture";
import PinMaterial from "./PinMaterial";
import GeoMath, { Vector2, Vector3, Matrix } from "./GeoMath";
import GeoPoint from "./GeoPoint";
import RenderStage from "./RenderStage";
import AltitudeMode from "./AltitudeMode";
import EntityRegion from "./EntityRegion";
import IconLoader, { URLTemplateIconLoader, TextIconLoader, IconLoaderItem } from "./IconLoader";
import Dom from "./util/Dom";
import EasyBindingBlock from "./animation/EasyBindingBlock";
import Type from "./animation/Type";
import Curve from "./animation/Curve";
import AnimUtil from "./animation/AnimUtil";
import AbstractPointEntity from "./AbstractPointEntity";
import { TextureSizeLimit } from "./TextureSizeLimit";
import { cfa_assert } from "./util/assertion";
import { MaprayError, LogCode, LogLevel, LogSource } from "./MaprayError";


/**
 * ピンエンティティ
 *
 * 1 つのエンティティは 1 つの円のピンを 1 つの位置に表示する。
 * 位置を {@link setPosition} で設定した時点で描画の対象になる。
 *
 * 文字のピンは {@link TextPinEntity}、Maki アイコンのピンは {@link MakiPinEntity} を使う。
 *
 * @animationBinding
 *
 * | Name        | Type                      |
 * | ----------- | ------------------------- |
 * | position    | vector3                   |
 * | fg_color    | vector3                   |
 * | bg_color    | vector3                   |
 * | size        | vector2, number           |
 *
 * @example
 * ```ts
 * const pin = new mapray.PinEntity( viewer.scene );
 * pin.setSize( [ 30, 30 ] );
 * pin.setBGColor( [ 0.8, 0.2, 0.2 ] );
 * pin.setPosition( new mapray.GeoPoint( 139.768, 35.639 ) );
 * viewer.scene.addEntity( pin );
 * ```
 */
class PinEntity extends AbstractPointEntity {

    /** 描画に使う entry。位置が設定されるまでは空で、設定された後は 1 件 */
    private _entries: PinEntity.AbstractPinEntry[] = [];

    // Entity.PrimitiveProducer インスタンス
    private _primitive_producer: PinEntity.PrimitiveProducer;

    // 親プロパティ
    private _parent_props: PinEntity.ParentPinEntryProps = {};

    /** 描画に使う値。setter で値が変わったら null にし、次に読むときに作り直す */
    private _draw_values: PinEntity.DrawValues | null = null;


    /**
     * @param scene      所属可能シーン
     * @param opts       オプション集合
     */
    constructor( scene: Scene, opts?: PinEntity.Option )
    {
        super( scene, opts );

        this._primitive_producer = new PinEntity.PrimitiveProducer( this );

        this._setupAnimationBindingBlock();

        // 生成情報から設定
        if ( opts && opts.json && !this._appliesOwnJson() ) {
            this._setupByJson( opts.json );
        }
    }


    /**
     * json を自分のコンストラクタで適用する派生クラスか
     *
     * このコンストラクタの実行中は派生クラスのフィールドが初期化されていない。
     * json で表示する内容を設定する派生クラスは true を返し、フィールドの初期化後に自分のコンストラクタで json を適用する。
     *
     * @internal
     */
    protected _appliesOwnJson(): boolean
    {
        return false;
    }


    /** @internal */
    override getPrimitiveProducer()
    {
        return this._primitive_producer;
    }


    /**
     * @internal
     */
    get parent_props(): PinEntity.ParentPinEntryProps
    {
        return this._parent_props;
    }


    /**
     * 描画に使う値を取得
     *
     * setter で保持した値のうち、描画を壊す値を既定値に置き換えたもの。
     * setter で値が変わった後の最初の呼び出しで作り、次に値が変わるまで同じものを返す。
     *
     * @internal
     */
    getDrawValues(): PinEntity.DrawValues
    {
        return this._draw_values ??= this._resolveDrawValues();
    }


    /**
     * setter で保持した値から描画に使う値を作る
     *
     * @internal
     */
    private _resolveDrawValues(): PinEntity.DrawValues
    {
        const props = this._parent_props;

        const size = props.size !== undefined && isUsableSize( props.size ) ? props.size : null;

        const fg_color = resolveColor( props.fg_color, PinEntity.DEFAULT_FG_COLOR );
        const bg_color = resolveColor( props.bg_color, PinEntity.DEFAULT_BG_COLOR );
        const border_color = resolveColor( props.border_color, bg_color );

        const border_width = props.border_width;

        return {
            size,
            fg_color,
            bg_color,
            border_color,
            border_width: border_width !== undefined && Number.isFinite( Math.fround( border_width ) ) ? border_width : PinEntity.DEFAULT_BORDER_WIDTH,
        };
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
            const reason = isFiniteVector2( size ) ? "which canvas cannot draw" : "which rendering cannot compute";
            this.__logRenderValueOnce( "PinEntity.setSize()", SIZE_SUBJECT, LogLevel.WARNING, LogCode.INVALID_VALUE,
                SIZE_SUBJECT + " is [" + size[0] + ", " + size[1] + "], " + reason + "; the size for the content is used instead" );
        }
        else {
            this.__clearRenderValueLog( SIZE_SUBJECT );
        }

        reportColor( this, "PinEntity.setFGColor()",     "the icon color",       props.fg_color,     values.fg_color );
        reportColor( this, "PinEntity.setBGColor()",     "the background color", props.bg_color,     values.bg_color );
        reportColor( this, "PinEntity.setBorderColor()", "the border color",     props.border_color, values.border_color );

        if ( props.border_width !== undefined ) {
            this.__guardRenderValue( "PinEntity.setBorderWidth()", BORDER_WIDTH_SUBJECT, props.border_width, PinEntity.DEFAULT_BORDER_WIDTH );
        }
        else {
            this.__clearRenderValueLog( BORDER_WIDTH_SUBJECT );
        }
    }


    /**
     * 表示中の内容を作るときに既定値に置き換えた値を warning でログに出す
     *
     * 描画の準備で、ピンを描くと決まった後に呼ぶ。内容の値を持つ派生クラスが override する。
     *
     * @internal
     */
    reportContentValues(): void
    {
    }


    protected override onChangeAltitudeMode( prev_mode: AltitudeMode )
    {
        this._primitive_producer.onChangeAltitudeMode();
    }


    /** @internal */
    protected override onChangePosition(): void
    {
        if ( this._entries.length === 0 ) {
            const entry = this._createEntry();
            this._entries[0] = entry;
            entry.reload();
        }
        this._primitive_producer.onChangeChildProperty();
    }


    /**
     * 描画に使う entry を作る
     *
     * 最初に位置が設定されたときに 1 回だけ呼び出される。
     *
     * @internal
     */
    protected _createEntry(): PinEntity.AbstractPinEntry
    {
        return new PinEntity.TextPinEntry( this, () => "" );
    }


    /**
     * 位置が設定済みなら、表示する内容を entry に読み込み直す
     *
     * 描画の更新は、表示する画像が変わった時点で entry が求める。
     *
     * @internal
     */
    protected _reloadEntry(): void
    {
        if ( this._entries.length === 0 ) {
            return;
        }
        this._entries[0].reload();
    }


    /**
     * アニメーションの BindingBlock を初期化
     */
    private _setupAnimationBindingBlock()
    {
        const block = this._animation as EasyBindingBlock;  // 実体は EasyBindingBlock

        const number  = Type.find( "number" );
        const vector2 = Type.find( "vector2" );
        const vector3 = Type.find( "vector3" );

        // パラメータ名: fg_color
        // パラメータ型: vector3
        //   アイコンの色
        block.addEntry( "fg_color", [vector3], null, (value: Vector3) => {
            this.setFGColor( value );
        } );

        // パラメータ名: bg_color
        // パラメータ型: vector3
        //   アイコン背景の色
        block.addEntry( "bg_color", [vector3], null, (value: Vector3) => {
            this.setBGColor( value );
        } );

        // パラメータ名: size
        // パラメータ型: vector2 | number
        //   型が vector2 のとき アイコンのピクセルサイズX, Y 順であると解釈
        //   型が number のとき アイコンのピクセルサイズX, Y は同値
        const size_temp = GeoMath.createVector2();
        let   size_type: Type | null;

        let size_tsolver = (curve: Curve) => {
            size_type = AnimUtil.findFirstTypeSupported( curve, [vector2, number] );
            return size_type;
        };

        block.addEntry( "size", [vector2, number], size_tsolver, (value: Vector2 | number) => {
            if ( size_type === vector2 ) { // value must be Vector2
                this.setSize( value as Vector2 );
            }
            else { // size_type === number (value must be number)
                size_temp[0] = value as number;
                size_temp[1] = value as number;
                this.setSize( size_temp );
            }
        } );
    }


    /**
     * アイコンのピクセルサイズを指定
     * @param size  アイコンのピクセルサイズ
     */
    setSize( size: Vector2 )
    {
        this._setVector2Property( "size", size );
    }


    /**
     * アイコンの色を取得
     *
     * 内部の値のコピーを `dst` に書き込む (`dst` を変更してもエンティティの色は変化しない)。
     * 未設定なら {@link PinEntity.DEFAULT_FG_COLOR}。
     *
     * @param dst  結果を格納するオブジェクト
     * @return     `dst`
     */
    getFGColor( dst: Vector3 ): Vector3
    {
        return GeoMath.copyVector3( this._parent_props.fg_color ?? PinEntity.DEFAULT_FG_COLOR, dst );
    }


    /**
     * アイコンの色を設定
     * @param color  アイコンの色
     */
    setFGColor( color: Vector3 )
    {
        this._setVector3Property( "fg_color", color );
    }


    /**
     * アイコン背景の色を取得
     *
     * 内部の値のコピーを `dst` に書き込む (`dst` を変更してもエンティティの色は変化しない)。
     * 未設定なら {@link PinEntity.DEFAULT_BG_COLOR}。
     *
     * @param dst  結果を格納するオブジェクト
     * @return     `dst`
     */
    getBGColor( dst: Vector3 ): Vector3
    {
        return GeoMath.copyVector3( this._parent_props.bg_color ?? PinEntity.DEFAULT_BG_COLOR, dst );
    }


    /**
     * アイコン背景の色を設定
     * @param color  アイコン背景の色
     */
    setBGColor( color: Vector3 )
    {
        this._setVector3Property( "bg_color", color );
    }


    /**
     * アイコンのボーダー色を設定
     * @param color  ボーダーの色
     */
    setBorderColor( color: Vector3 )
    {
        this._setVector3Property( "border_color", color );
    }


    /**
     * アイコンのボーダー色を取得
     *
     * 内部の値のコピーを `dst` に書き込む (`dst` を変更してもエンティティの色は変化しない)。
     * 未設定ならアイコン背景の色 ({@link getBGColor} と同じ値)。
     *
     * @param dst  結果を格納するオブジェクト
     * @return     `dst`
     */
    getBorderColor( dst: Vector3 ): Vector3
    {
        const props = this._parent_props;
        return GeoMath.copyVector3( props.border_color ?? props.bg_color ?? PinEntity.DEFAULT_BG_COLOR, dst );
    }


    /**
     * アイコンのボーダー幅を設定
     * @param width  ボーダーの幅
     */
    setBorderWidth( width: number )
    {
        this._setValueProperty( "border_width", width );
    }


    /**
     * アイコンのボーダー幅を取得
     */
    getBorderWidth()
    {
        return this._getValueProperty( "border_width" );
    }


    /**
     * 描画に使う entry
     *
     * @internal
     */
    get entries(): PinEntity.AbstractPinEntry[] {
        return this._entries;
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
            return material_cache.pin_material ??= new PinMaterial( scene.glenv );
        }
        else if (render_target === RenderStage.RenderTarget.RID) {
            return material_cache.pin_pick_material ??= new PinMaterial( scene.glenv, { ridMaterial: true } );
        }
        else {
            throw new Error("unknown render target: " + render_target);
        }
    }


    /**
     * プロパティを取得
     */
    private _getValueProperty<K extends ValuePropKey>( name: K ): PinEntity.ParentPinEntryProps[K]
    {
        return this._parent_props[name];
    }


    /**
     * プロパティを設定
     *
     * @internal
     */
    protected _setValueProperty<K extends ValuePropKey>( name: K, value: PinEntity.ParentPinEntryProps[K] )
    {
        const props = this._parent_props;
        if ( props[name] !== value ) {
            props[name] = value;
            this._onChangeParentProperty();
        }
    }


    /**
     * Vector3プロパティを設定
     */
    private _setVector3Property( name: Vector3PropKey, value: Vector3 )
    {
        const dst = this._parent_props[name];
        if ( dst === undefined ) {
            this._parent_props[name] = GeoMath.copyVector3( value, GeoMath.createVector3f() );
        }
        // 保持する値は float32 なので、float32 にした値で比べる (そのまま比べると同じ値でも変わったことになる)
        else if ( dst[0] !== Math.fround( value[0] ) || dst[1] !== Math.fround( value[1] ) || dst[2] !== Math.fround( value[2] ) ) {
            GeoMath.copyVector3( value, dst );
        }
        else {
            return;
        }
        this._onChangeParentProperty();
    }


    /**
     * Vector2プロパティを設定
     */
    private _setVector2Property( name: Vector2PropKey, value: Vector2 )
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
        this._onChangeParentProperty();
    }


    private _onChangeParentProperty(): void
    {
        this._draw_values = null;
        this._primitive_producer.onChangeParentProperty();
    }


    /**
     * @param json Json
     */
    private _setupByJson( json: PinEntity.Json )
    {
        const entry = this._findJsonEntry( json.entries, [ "text", "icon" ] );
        this._setupStyleByJson( json, entry );
        if ( entry ) {
            this._setPositionByJson( entry.position );
        }
    }


    /**
     * json の entries から、type が `types` に含まれる最後の要素を探す
     *
     * entries が配列でなければ要素は無いものとし、type が `types` に無い要素は使わない。
     *
     * @internal
     */
    protected _findJsonEntry<E extends PinEntity.PinEntryJson>( entries: E[], types: readonly string[] ): E | undefined
    {
        if ( !Array.isArray( entries ) ) {
            return undefined;
        }
        let found: E | undefined;
        for ( const item of entries as unknown[] ) {
            if ( typeof item === "object" && item !== null && types.includes( ( item as E ).type ) ) {
                found = item as E;
            }
        }
        return found;
    }


    /**
     * json の直下と entry のスタイルを設定する
     *
     * @internal
     */
    protected _setupStyleByJson( json: PinEntity.Json, entry: PinEntity.PinEntryJson | undefined ): void
    {
        if ( isJsonValueGiven( this, "size",     json.size,     "an array" ) ) this.setSize( json.size );
        if ( isJsonValueGiven( this, "fg_color", json.fg_color, "an array" ) ) this.setFGColor( json.fg_color );
        if ( isJsonValueGiven( this, "bg_color", json.bg_color, "an array" ) ) this.setBGColor( json.bg_color );
        if ( entry === undefined ) {
            return;
        }

        // entry の値を後に設定して、json の直下の値より優先する。
        // 派生クラスのフィールドの初期化前に呼ばれうるので、派生クラスが override しうる公開 setter を通さない
        if ( isJsonValueGiven( this, "size", entry.size, "a number or an array" ) ) {
            const size = entry.size;
            this._setVector2Property( "size", typeof size === "number" ? [ size, size ] : size );
        }
        if ( isJsonValueGiven( this, "fg_color",     entry.fg_color,     "an array" ) ) this._setVector3Property( "fg_color", entry.fg_color );
        if ( isJsonValueGiven( this, "bg_color",     entry.bg_color,     "an array" ) ) this._setVector3Property( "bg_color", entry.bg_color );
        if ( isJsonValueGiven( this, "border_color", entry.border_color, "an array" ) ) this._setVector3Property( "border_color", entry.border_color );
        if ( isJsonValueGiven( this, "border_width", entry.border_width, "a number" ) ) this._setValueProperty( "border_width", entry.border_width );
    }


    // クラス定数の定義
    static readonly SAFETY_PIXEL_MARGIN = 1;
    static MAX_IMAGE_WIDTH     = 4096;
    static CIRCLE_SEP_LENGTH   = 16;
    static DEFAULT_SIZE        = GeoMath.createVector2f( [20, 20] );
    static DEFAULT_FONT_FAMILY = "sans-serif";
    static DEFAULT_FONT_SIZE   = 20;
    static DEFAULT_FG_COLOR    = GeoMath.createVector3f( [1.0, 1.0, 1.0] );
    static DEFAULT_BG_COLOR    = GeoMath.createVector3f( [0.35, 0.61, 0.81] );
    static DEFAULT_BORDER_WIDTH= 0;

}



namespace PinEntity {


/** オプション */
export interface Option extends Entity.Option {
    /** 生成情報 */
    json?: Json;
}


export interface PinEntryJson {
    /** `"text"` か `"icon"` */
    type: string;

    position: [ x: number, y: number, z: number ];

    /** アイコンサイズ */
    size?: number | Vector2;

    /** アイコン色 */
    fg_color?: Vector3;

    /** アイコン背景色 */
    bg_color?: Vector3;

    /** アイコンボーダー色 */
    border_color?: Vector3;

    /** アイコンボーダー幅 */
    border_width?: number;

    /** シーン JSON のスキーマにあるキー。値は使わない */
    id?: string;
}


export interface Json extends Entity.Json {

    /**
     * type が `"text"` か `"icon"` の最後の要素の位置とスタイルだけを使う。
     * type がそれ以外の要素は使わない。
     */
    entries: PinEntryJson[];

    size?: Vector2;
    fg_color?: Vector3;
    bg_color?: Vector3;
}


/**
 * {@link PinEntity} の setter で設定した値
 *
 * @internal
 */
export interface ParentPinEntryProps {
    /** アイコンサイズ */
    size?: Vector2;

    /** アイコン色 */
    fg_color?: Vector3;

    /** アイコン背景色 */
    bg_color?: Vector3;

    /** ボーダー幅 */
    border_width?: number;

    /** ボーダー色 */
    border_color?: Vector3;
}



/**
 * 描画に使う値 ({@link PinEntity.getDrawValues})
 *
 * @internal
 */
export interface DrawValues {
    /** アイコンサイズ。`null` なら内容から決める */
    size: Readonly<Vector2> | null;

    fg_color: Readonly<Vector3>;

    bg_color: Readonly<Vector3>;

    border_color: Readonly<Vector3>;

    border_width: number;
}






/**
 * PrimitiveProducer
 *
 * TODO: relative で標高の変化のたびにテクスチャを生成する必要はないので
 *       Layout でのテクスチャの生成とメッシュの生成を分離する
 *
 * @private
 * @internal
 */
export class PrimitiveProducer extends Entity.PrimitiveProducer {

    private _glenv: GLEnv;

    private _dirty = true;

    private _transform  = GeoMath.setIdentity( GeoMath.createMatrix() );

    /** プリミティブの要素 */
    private _properties: {
        /** 画像 */
        image?: Texture;
    } = {};

    private _primitive: Primitive;

    private _pickPrimitive: Primitive;

    /** プリミティブ配列 */
    private _primitives: Primitive[] = [];

    /** プリミティブ配列 */
    private _pickPrimitives: Primitive[] = [];

    private readonly _texture_limit: TextureSizeLimit;

    /**
     * @param entity
     */
    constructor( entity: PinEntity )
    {
        super( entity );

        this._glenv = entity.scene.glenv;
        this._texture_limit = new TextureSizeLimit( this._glenv );

        // プリミティブ
        var primitive = new Primitive( this._glenv, null, entity._getMaterial( RenderStage.RenderTarget.SCENE ), this._transform );
        primitive.properties = this._properties;
        this._primitive = primitive;

        var pickPrimitive = new Primitive( this._glenv, null, entity._getMaterial( RenderStage.RenderTarget.RID ), this._transform );
        pickPrimitive.properties = this._properties;
        this._pickPrimitive = pickPrimitive;
    }

    getEntity(): PinEntity {
        return super.getEntity() as PinEntity;
    }


    /**
     * @internal
     */
    get glenv(): GLEnv
    {
        return this._glenv;
    }


    /**
     * @internal
     */
    get transform(): Matrix
    {
        return this._transform;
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


    override onChangeElevation( regions: EntityRegion[] )
    {
        this._dirty = true;
    }


    override getPrimitives( stage: RenderStage )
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
                this._texture_limit.logExceeded( entity, "PinEntity texture size", TEXTURE_SIZE_SUBJECT, oversized );
            }
            else if ( layout.canceled_width > 0 ) {
                const message = TEXTURE_WIDTH_SUBJECT + " is " + layout.canceled_width + " pixels, more than the limit " + PinEntity.MAX_IMAGE_WIDTH + "; the entity is not drawn";
                entity.__clearRenderValueLog( TEXTURE_SIZE_SUBJECT );
                entity.__logRenderValueOnce( "PinEntity texture width", TEXTURE_WIDTH_SUBJECT, LogLevel.ERROR, LogCode.EXCEEDED_LIMIT, message );
            }
            this._primitives = [];
            this._pickPrimitives = [];
            this._dirty = false;
            return;
        }
        entity.__clearRenderValueLog( TEXTURE_WIDTH_SUBJECT );
        entity.__clearRenderValueLog( TEXTURE_SIZE_SUBJECT );
        entity.reportContentValues();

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
                { name: "a_maskcoord", size: 2 },
                { name: "a_edge_dist",size: 1 },
                { name: "a_fg_color", size: 3 },
                { name: "a_bg_color", size: 3 },
                { name: "a_border_color", size: 3 },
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
        var pickPrimitive = this._pickPrimitive;
        if ( pickPrimitive.mesh ) {
            pickPrimitive.mesh.dispose();
        }
        primitive.mesh = mesh;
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
 * 描画に使うピンの要素
 *
 * 描画に使う値は所有者の {@link PinEntity} から読む。
 *
 * @internal
 */
export abstract class AbstractPinEntry {

    protected _owner: PinEntity;

    protected _icon?: IconLoaderItem;

    /**
     * @param owner  この entry を持つ PinEntity
     */
    constructor( owner: PinEntity ) {
        this._owner = owner;
    }


    /**
     * `icon` の読み込みに失敗していたらログに出す
     *
     * 読み込みを終えた時点で、まだ表示するアイコンであるときに呼ぶ。
     *
     * @param icon      読み込みを終えたアイコン
     * @param feature   表示する内容を設定した値の名前
     * @param what      ログの文で画像を指す語句 (`"the Maki icon \"bus\""` など)
     * @param url       アイコンの URL (無ければ undefined)
     * @param fallback  `icon.error` に code が無いときの code
     */
    protected _logIfFailed( icon: IconLoaderItem, feature: string, what: string, url: string | undefined, fallback: LogCode ): void
    {
        if ( icon.status !== IconLoaderItem.Status.ABORTED ) {
            return;
        }
        const reason  = icon.error !== undefined ? " (" + MaprayError.messageOf( icon.error ) + ")" : "";
        const message = what + " cannot be made" + reason + "; the pin is not drawn";
        const code = MaprayError.codeOf( icon.error, fallback );
        const owner = this._owner;
        owner.scene.log( new MaprayError( code, message, { level: LogLevel.ERROR, feature, url, target: owner } ), LogSource.ENTITY );
    }

    /**
     * 位置
     */
    getPosition(): Readonly<GeoPoint>
    {
        // entry は owner に位置が設定された後にだけ作られるので null にならない
        return this._owner.getPositionRef() as Readonly<GeoPoint>;
    }

    /**
     * アイコンサイズ (Pixels)
     */
    getSize(): Readonly<Vector2> | null
    {
        return this._owner.getDrawValues().size;
    }


    getActualSize( dst: Vector2 ): Vector2
    {
        cfa_assert( this.icon );
        if ( this.icon.is_scalable ) {
            const outerSize = this.getSize() ?? PinEntity.DEFAULT_SIZE;
            dst[0] = IconLoader.ICON_INSET_FACTOR * outerSize[0];
            dst[1] = IconLoader.ICON_INSET_FACTOR * outerSize[1];
            return dst;
        }
        else if ( this.icon.width <= 0 || this.icon.height <= 0 ) {
            return GeoMath.copyVector2( PinEntity.DEFAULT_SIZE, dst );
        }
        else {
            dst[0] = this.icon.width;
            dst[1] = this.icon.height;
            return dst;
        }
    }

    /**
     * アイコン色
     */
    getFgColor(): Readonly<Vector3>
    {
        return this._owner.getDrawValues().fg_color;
    }

    /**
     * アイコン背景色
     */
    getBgColor(): Readonly<Vector3>
    {
        return this._owner.getDrawValues().bg_color;
    }

    /**
     * アイコンボーダー色
     */
    getBorderColor(): Readonly<Vector3>
    {
        return this._owner.getDrawValues().border_color;
    }

    /**
     * アイコンボーダー幅
     */
    getBorderWidth(): number
    {
        return this._owner.getDrawValues().border_width;
    }

    /**
     * 所有者の今の文字または Maki アイコンを読み込み直す
     */
    abstract reload(): void;

    isLoaded() {
        return this._icon && this._icon.isLoaded();
    }

    get icon(): IconLoaderItem | undefined {
        return this._icon;
    }

    draw( context: CanvasRenderingContext2D, x: number, y: number, width: number, height: number ) {
        if ( this._icon ) {
            this._icon.draw( context, x, y, width, height );
        }
    }
}



/**
 * Maki アイコンのピンの要素
 *
 * @internal
 */
export class MakiIconPinEntry extends AbstractPinEntry {

    private _getMakiId: () => string;

    /** {@link reload} を呼んだ回数。最後の呼び出しで登録したコールバックだけが読み込みの終了を扱う */
    private _reload_count = 0;

    /**
     * @param owner       この entry を持つ PinEntity
     * @param get_maki_id  表示する Maki アイコンの名前を返す関数
     */
    constructor( owner: PinEntity, get_maki_id: () => string )
    {
        super( owner );
        this._getMakiId = get_maki_id;
    }

    /**
     * Maki アイコンを読み込む
     *
     * 表示中のアイコンがあれば、新しいアイコンを読み込み終えるまでそのアイコンを表示する。
     * 前に読み込みを始めたアイコンの読み込みが後で終わっても使わない。
     */
    override reload() {
        const maki_id = this._getMakiId();
        const reload_count = ++this._reload_count;
        if ( maki_id === "" ) {
            this._icon = undefined;
            this._owner.getPrimitiveProducer().onChangeChildProperty();
            return;
        }
        const icon = MakiIconPinEntry.makiIconLoader.load( maki_id );
        const url  = MakiIconPinEntry.makiIconLoader.getUrl( maki_id );
        if ( this.isLoaded() ) {
            icon.onEnd( () => {
                if ( reload_count !== this._reload_count ) {
                    return;
                }
                this._icon = icon;
                this._owner.getPrimitiveProducer().onChangeChildProperty();
                this._logIfFailed( icon, "maki_id", "the Maki icon " + JSON.stringify( maki_id ), url, LogCode.FETCH_ERROR );
            } );
            return;
        }
        this._icon = icon;
        icon.onEnd( () => {
            if ( reload_count !== this._reload_count ) {
                return;
            }
            this._owner.getPrimitiveProducer().onChangeChildProperty();
            this._logIfFailed( icon, "maki_id", "the Maki icon " + JSON.stringify( maki_id ), url, LogCode.FETCH_ERROR );
        } );
    }

    static makiIconLoader = new URLTemplateIconLoader( "https://resource.mapray.com/styles/v1/icons/maki/", ".svg" );
}




/**
 * 文字のピンの要素
 *
 * @internal
 */
export class TextPinEntry extends AbstractPinEntry {

    private _getText: () => string;

    private _getFont: () => TextPinEntry.Font;

    /** {@link reload} を呼んだ回数。最後の呼び出しで登録したコールバックだけが読み込みの終了を扱う */
    private _reload_count = 0;

    private _replaced_font_size: number | null = null;

    private _font_family_replaced = false;

    private _rejected_font: TextPinEntry.RejectedFont | null = null;

    /**
     * @param owner     この entry を持つ PinEntity
     * @param get_text  表示する文字を返す関数
     * @param get_font  文字の画像を作るときのフォントを返す関数。省略すると既定のフォント
     */
    constructor( owner: PinEntity, get_text: () => string, get_font: () => TextPinEntry.Font = getDefaultFont )
    {
        super( owner );
        this._getText = get_text;
        this._getFont = get_font;
    }


    /**
     * 次に文字の画像を作るときのフォントファミリー
     */
    get font_family(): string
    {
        return this._getFont().font_family;
    }


    /**
     * 次に文字の画像を作るときのフォントサイズ (px)
     */
    get font_size(): number
    {
        return this._getFont().font_size;
    }


    /**
     * 文字の画像を作る
     *
     * 新しい画像ができるまでは前の画像を表示する。
     */
    override reload() {
        let { font_family, font_size } = this._getFont();
        const font_family_replaced = font_family === "";
        if ( font_family_replaced ) {
            font_family = PinEntity.DEFAULT_FONT_FAMILY;
        }
        let replaced_font_size: number | null = null;
        if ( !isUsableFontSize( font_size ) ) {
            replaced_font_size = font_size;
            font_size = PinEntity.DEFAULT_FONT_SIZE;
        }
        const font = TextIconLoader.getFont( { font_family, font_size, size: this.getSize() } );
        let rejected_font: TextPinEntry.RejectedFont | null = null;
        if ( !Dom.isFontAccepted( font ) ) {
            font_family = PinEntity.DEFAULT_FONT_FAMILY;
            font_size   = PinEntity.DEFAULT_FONT_SIZE;
            rejected_font = { font, used: TextIconLoader.getFont( { font_family, font_size, size: this.getSize() } ) };
        }

        const icon = TextPinEntry.textIconLoader.load( {
            text:  this._getText(),
            props: {
                size: this.getSize(),
                font_family,
                font_size,
                // 幅が MAX_IMAGE_WIDTH を超える画像はピンのテクスチャに入らない
                max_image_size: PinEntity.MAX_IMAGE_WIDTH,
            }
        } );
        const reload_count = ++this._reload_count;
        icon.onEnd( ( item: IconLoaderItem ) => {
            if ( reload_count !== this._reload_count ) {
                return;
            }
            this._icon = item;
            this._replaced_font_size = replaced_font_size;
            this._font_family_replaced = font_family_replaced;
            this._rejected_font = rejected_font;
            this._owner.getPrimitiveProducer().onChangeChildProperty();
            this._logIfFailed( item, "text", "the image of the text", undefined, LogCode.DRAW_ERROR );
        } );
    }


    /**
     * 表示中の画像を作るときに既定の大きさに置き換えたフォントサイズ。置き換えていなければ null
     */
    get replaced_font_size(): number | null
    {
        return this._replaced_font_size;
    }


    /**
     * 表示中の画像を作るときに、空の font family を既定の family に置き換えたか
     */
    get font_family_replaced(): boolean
    {
        return this._font_family_replaced;
    }


    /**
     * 表示中の画像を作るときに canvas が受け付けず、既定の font に置き換えた font。置き換えていなければ null
     */
    get rejected_font(): TextPinEntry.RejectedFont | null
    {
        return this._rejected_font;
    }

    // 文字の画像は canvas を作れないなどの一時的な理由で失敗することがあるので、失敗した画像は共有しない
    static textIconLoader = new TextIconLoader( { retain_failed: false } );
}


/** @internal */
export namespace TextPinEntry {

    /** 文字の画像を作るときのフォント */
    export interface Font {
        font_family: string;

        /** px */
        font_size: number;
    }

    export interface RejectedFont {
        /** canvas が受け付けなかった font */
        font: string;

        /** 代わりに使った font */
        used: string;
    }

}



/**
 * 要素を Canvas 上にレイアウト
 *
 * @private
 */
class Layout {

    private _owner: PrimitiveProducer;

    private _is_valid: boolean;

    private _vertices: number[];

    private _items: LItem[];

    private _indices: number[];

    private _texture?: Texture;

    /**
     * 取り消したアイテムのうち最も広いものの横画素数 (左右のマージンを含む)。取り消したアイテムが無ければ 0
     */
    readonly canceled_width: number;

    /**
     * キャンバスの幅か高さがデバイスの上限を超えたときのキャンバスの大きさ。超えていなければ `null`
     */
    readonly oversized_size: { width: number, height: number } | null = null;

    /**
     * 入力:
     *   owner.glenv
     *   owner.entity.entries
     *   owner.transform
     *
     * @param owner             所有者
     * @param gocs_array        GOCS 平坦化配列
     * @param texture_limit     デバイスが作れるテクスチャの大きさ
     */
    constructor( owner: PrimitiveProducer, gocs_array: Float64Array, texture_limit: TextureSizeLimit )
    {
        this._owner = owner;
        this._items = this._createItemList();
        this._is_valid = true;

        var row_layouts = this._createRowLayouts();
        this.canceled_width = this._getCanceledWidth();
        if ( row_layouts.length == 0 ) {
            // 有効なテキストが1つも無い
            this._is_valid = false;
            this._vertices = [];
            this._indices = [];
            return;
        }

        // アイテムの配置の設定とキャンバスサイズの決定
        var size = this._setupLocation( row_layouts );
        if ( texture_limit.exceeds( size ) ) {
            this.oversized_size = size;
            this._is_valid = false;
            this._vertices = [];
            this._indices = [];
            return;
        }

        this._texture  = this._createTexture( size.width, size.height );
        this._vertices = this._createVertices( size.width, size.height, gocs_array );
        this._indices  = this._createIndices();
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
    get texture(): Texture | undefined
    {
        return this._texture;
    }


    /**
     * 取り消したアイテムのうち最も広いものの横画素数を求める
     */
    private _getCanceledWidth(): number
    {
        let width = 0;
        for ( const item of this._items ) {
            if ( item.is_canceled ) {
                width = Math.max( width, item.width_pixel + 2 * PinEntity.SAFETY_PIXEL_MARGIN );
            }
        }
        return width;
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
     * レイアウトアイテムのリストを生成
     */
    private _createItemList(): LItem[]
    {
        const map = new Map();

        const items = [];
        let counter = 0;
        for ( let entry of this._owner.getEntity().entries ) {
            if ( entry.isLoaded() ) {
                let item = map.get( entry.icon );
                if ( !item ) {
                    map.set( entry.icon, item = new LItem() );
                    items.push( item );
                }
                item.add( counter++, entry );
            }
        }

        return items;
    }

    /**
     * RowLayout のリストを生成
     */
    private _createRowLayouts(): RowLayout[]
    {
        // アイテムリストの複製
        var items = [ ...this._items ];

        // RowLayout 内であまり高さに差が出ないように、アイテムリストを高さで整列
        items.sort( function( a, b ) { return a.height_pixel - b.height_pixel; } );

        // リストを生成
        var row_layouts = [];
        while ( items.length > 0 ) {
            var row_layout = new RowLayout( items );
            if ( row_layout.isValid() ) {
                row_layouts.push( row_layout );
            }
        }

        return row_layouts;
    }


    /**
     * テクスチャを生成
     * @param  width    横幅
     * @param  height   高さ
     * @return テキストテクスチャ
     */
    private _createTexture( width: number, height: number ): Texture
    {
        var context = Dom.createCanvasContext( width, height );

        var items = this._items;
        for ( var i = 0; i < items.length; ++i ) {
            var item = items[i];
            if ( item.is_canceled ) continue;
            item.draw( context );
        }

        var glenv = this._owner.glenv;
        var opts = {
            usage: Texture.Usage.ICON
        };
        return new Texture( glenv, context.canvas, opts );
    }

    /**
     * 頂点配列を生成
     *
     * @param  width       横幅
     * @param  height      高さ
     * @param  gocs_array  GOCS 平坦化配列
     * @return 頂点配列 [左下0, 右下0, 左上0, 右上0, ...]
     */
    private _createVertices( width: number, height: number, gocs_array: Float64Array ): number[]
    {
        var vertices = [];

        // テキスト集合の原点 (GOCS)
        var transform = this._owner.transform;
        var xo = transform[12];
        var yo = transform[13];
        var zo = transform[14];

        /*
             |<size.x->|               
             |         |               
             |    |<--rx--->|          
            ___-------___     ----     
           /             \      ^      
         /                 \    ry     
        |                   |   |  ----
        |                   |   v    ^ 
        |         c         | ----  size.y
        |                   |   ^    V 
        |                   |   |  ----
         \                 /    |      
          '----_0___3_----'     |      
                |   |           |      
                |   |           h      
                |   |           |      
                |   |           |      
                |   |           |      
                |   |           v      
                1---2 ------------     
                                       
               >| w |<                 
        */

        var xn = 1 / width;
        var yn = 1 / height;

        var items = this._items;
        for ( var i = 0; i < items.length; ++i ) {
            var item = items[i];
            if ( item.is_canceled ) continue;

            for ( var ie = 0; ie < item.entries.length; ie++ ) {
                var eitem = item.entries[ie];
                var entry = eitem.entry;

                var fg_color = entry.getFgColor();
                var bg_color = entry.getBgColor();
                var border_color = entry.getBorderColor();
                var border_width = entry.getBorderWidth();

                var size = entry.getSize();
                if ( !size ) {
                    var content_size = [item.width, item.height];
                    var ss = 1.0 - TEXT_MARGIN * ( 1.0 - 1.0 / Math.sqrt( 2.0 ) );
                    var h = content_size[1] / ss;
                    var w = content_size[0] + TEXT_MARGIN * h * ( 1.0 - 1.0 / Math.sqrt( 2.0 ) );
                    size = [w, h];
                }
                var r = size[1] / 2;
                var m = size[0] > size[1] ? (size[0] / 2 - r) + size[1]/10 : 0;
                var pole_h = size[1];
                var pole_w = 4;

                // Relativize based on (xo, yo, zo)
                var ibase = eitem.index * 3;
                var xm = gocs_array[ibase]     - xo;
                var ym = gocs_array[ibase + 1] - yo;
                var zm = gocs_array[ibase + 2] - zo;

                // push a_texcoord and a_maskcoord
                var vertices_push_texture = ( px: number, py: number ) => {
                    vertices.push( px, py + pole_h );
                    vertices.push(
                        (item.pos_x + px + item.width / 2) * xn,
                        1 - (item.pos_y - py + item.height / 2) * yn
                    );
                    vertices.push(
                        0.5 + px / item.width,
                        0.5 - py / item.height
                    );
                };

                // p0
                vertices.push( xm, ym, zm );                             // a_position
                // vertices.push( -pole_w / 2, pole_h - r );                // a_offset
                vertices_push_texture( -pole_w / 2, -r );                // a_texcoord
                vertices.push( 0 - border_width );                       // a_edge_dist
                vertices.push( ...fg_color );
                vertices.push( ...bg_color );
                vertices.push( ...border_color );

                // p1
                vertices.push( xm, ym, zm );                             // a_position
                // vertices.push( -pole_w / 2, 0 );                         // a_offset
                vertices_push_texture( -pole_w / 2, -pole_h );           // a_texcoord
                vertices.push( -pole_h - border_width );                 // a_edge_dist
                vertices.push( ...fg_color );
                vertices.push( ...bg_color );
                vertices.push( ...border_color );

                // p2
                vertices.push( xm, ym, zm );                             // a_position
                // vertices.push( pole_w / 2, 0 );                          // a_offset
                vertices_push_texture( pole_w / 2, -pole_h );            // a_texcoord
                vertices.push( -pole_h - border_width );                 // a_edge_dist
                vertices.push( ...fg_color );
                vertices.push( ...bg_color );
                vertices.push( ...border_color );

                // p3
                vertices.push( xm, ym, zm );                             // a_position
                // vertices.push( pole_w / 2, pole_h - r );                 // a_offset
                vertices_push_texture( pole_w / 2, - r );                // a_texcoord
                vertices.push( 0 - border_width );                       // a_edge_dist
                vertices.push( ...fg_color );
                vertices.push( ...bg_color );
                vertices.push( ...border_color );

                // rc
                vertices.push( xm, ym, zm );                              // a_position
                // vertices.push( +m, pole_h );                              // a_offset
                vertices_push_texture( m, 0 );                            // a_texcoord
                vertices.push( r - border_width );                        // a_edge_dist
                vertices.push( ...fg_color );
                vertices.push( ...bg_color );
                vertices.push( ...border_color );

                // lc
                vertices.push( xm, ym, zm );                              // a_position
                // vertices.push( -m, pole_h );                              // a_offset
                vertices_push_texture( -m, 0 );                           // a_texcoord
                vertices.push( r - border_width );                        // a_edge_dist
                vertices.push( ...fg_color );
                vertices.push( ...bg_color );
                vertices.push( ...border_color );

                for ( var k = 0; k <= PinEntity.CIRCLE_SEP_LENGTH; k++ ) {
                    var th = (k / PinEntity.CIRCLE_SEP_LENGTH - 0.5) * Math.PI;
                    var cos_th = Math.cos(th);
                    var sin_th = Math.sin(th);
                    vertices.push( xm, ym, zm );                            // a_position
                    // vertices.push( r * cos_th + m, r * sin_th + pole_h );   // a_offset
                    vertices_push_texture( r * cos_th + m, r * sin_th );    // a_texcoord
                    vertices.push( -border_width );                         // a_edge_dist
                    vertices.push( ...fg_color );
                    vertices.push( ...bg_color );
                    vertices.push( ...border_color );
                }

                for ( var k = 0; k <= PinEntity.CIRCLE_SEP_LENGTH; k++ ) {
                    var th = (k / PinEntity.CIRCLE_SEP_LENGTH + 0.5) * Math.PI;
                    var cos_th = Math.cos(th);
                    var sin_th = Math.sin(th);
                    vertices.push( xm, ym, zm );                            // a_position
                    // vertices.push( r * cos_th - m, r * sin_th + pole_h );   // a_offset
                    vertices_push_texture( r * cos_th - m, r * sin_th );    // a_texcoord
                    vertices.push( -border_width );                         // a_edge_dist
                    vertices.push( ...fg_color );
                    vertices.push( ...bg_color );
                    vertices.push( ...border_color );
                }
            }
        }

        return vertices;
    }


    /**
     * インデックス配列を生成
     * @return  インデックス配列 []
     */
    private _createIndices(): number[]
    {
        var indices = [];

        var items = this._items;
        for ( var i = 0; i < items.length; ++i ) {
            var item = items[i];
            if ( item.is_canceled ) continue;

            for ( var ie = 0; ie < item.entries.length; ie++ ) {
                var eitem = item.entries[ie];
                var base = ( 4 + 2 + (PinEntity.CIRCLE_SEP_LENGTH + 1) * 2 ) * eitem.index;

                var p = base;
                var p0 = p;
                var p3 = p + 3;
                indices.push( p, p+1, p+2 );
                indices.push( p, p+2, p+3 );
                p += 4;

                var rCenterPos = p++;
                var lCenterPos = p++;
                var br = p;
                indices.push( rCenterPos, p0, p3 );
                indices.push( rCenterPos, p3, br );
                for ( var j = 0; j < PinEntity.CIRCLE_SEP_LENGTH; j++ ) {
                    indices.push( rCenterPos, p++, p );
                }
                var tr = p;
                p++;
                var tl = p;
                indices.push( rCenterPos, tr, tl );
                indices.push( rCenterPos, tl, lCenterPos );
                for ( var j = 0; j < PinEntity.CIRCLE_SEP_LENGTH; j++ ) {
                    indices.push( lCenterPos, p++, p );
                }
                var bl = p;
                indices.push( lCenterPos, bl, p0 );
                indices.push( lCenterPos, p0, rCenterPos );
            }
        }

        return indices;
    }


    /**
     * アイテムの配置を設定
     * @param  row_layouts  行レイアウトのリスト
     * @return キャンバスサイズ
     */
    private _setupLocation( row_layouts: RowLayout[] ): { width: number, height: number }
    {
        var width  = 0;
        var height = 0;

        height += PinEntity.SAFETY_PIXEL_MARGIN;

        for ( var i = 0; i < row_layouts.length; ++i ) {
            var row_layout = row_layouts[i];
            row_layout.locate( height );
            width   = Math.max( row_layout.width_assumed, width );
            height += row_layout.height_pixel + PinEntity.SAFETY_PIXEL_MARGIN;
        }

        return {
            width:  width,
            height: height
        };
    }

}



/**
 * レイアウト対象
 * @private
 */
class LItem {

    entries: {
        index: number;
        entry: AbstractPinEntry;
    }[] = [];

    // テキストの基点
    private _pos_x: number = 0;  // 左端
    private _pos_y: number = 0;  // ベースライン位置

    private _height: number = -1;
    private _width: number = -1;

    private _is_canceled: boolean = false;
    private _buf = GeoMath.createVector2f();

    add( index: number, entry: AbstractPinEntry ) {
        var size = entry.getActualSize( this._buf );
        if ( this.width  === -1 || this.width  < size[0] ) this._width  = size[0];
        if ( this.height === -1 || this.height < size[1] ) this._height = size[1];
        this.entries.push( { index, entry } );
    }

    get pos_x(): number
    {
        return this._pos_x;
    }


    get pos_y(): number
    {
        return this._pos_y;
    }


    get width(): number
    {
        return this._width;
    }

    get height(): number
    {
        return this._height;
    }


    /**
     * キャンバス上でのテキストの横画素数
     */
    get width_pixel(): number
    {
        return Math.ceil( this._width );
    }


    /**
     * キャンバス上でのテキストの縦画素数
     */
    get height_pixel(): number
    {
        return Math.ceil( this._height );
    }


    /**
     * 取り消し状態か？
     */
    get is_canceled(): boolean
    {
        return this._is_canceled;
    }


    /**
     * 取り消し状態に移行
     */
    cancel()
    {
        this._is_canceled = true;
    }


    /**
     * 配置を決定
     * @param x  テキスト矩形左辺の X 座標 (キャンバス座標系)
     * @param y  テキスト矩形上辺の Y 座標 (キャンバス座標系)
     */
    locate( x: number, y: number )
    {
        this._pos_x = x;
        this._pos_y = y;
    }

    draw( context: CanvasRenderingContext2D ) {
        this.entries[0].entry.draw( context, this._pos_x, this.pos_y, this.width, this.height );
    }
}



/**
 * 水平レイアウト
 * @private
 */
class RowLayout {

    private _items: LItem[];

    private _width_assumed: number;

    private _height_pixel: number;

    /**
     * レイアウトされた、またはレイアウトに失敗したアイテムは src_items から削除される。
     * レイアウトに失敗したアイテムは取り消し (is_canceled) になる。
     * @param src_items  アイテムリスト
     */
    constructor( src_items: LItem[] )
    {
        var width_assumed_total = 0;
        var height_pixel_max    = 0;
        var row_items           = [];

        width_assumed_total += PinEntity.SAFETY_PIXEL_MARGIN;  // 左マージン

        let item: LItem | undefined;
        while ( item = src_items.shift() ) {
            var width_assumed = item.width_pixel + PinEntity.SAFETY_PIXEL_MARGIN;  // テキスト幅 + 右マージン

            if ( width_assumed_total + width_assumed <= PinEntity.MAX_IMAGE_WIDTH ) {
                // 行にアイテムを追加
                row_items.push( item );
                width_assumed_total += width_assumed;
                height_pixel_max = Math.max( item.height_pixel, height_pixel_max );
            }
            else {
                if ( row_items.length == 0 ) {
                    // テキストが長すぎて表示できない
                    item.cancel();
                }
                else {
                    // 次の行になるため差し戻して終了
                    src_items.unshift( item );
                    break;
                }
            }
        }

        this._items         = row_items;
        this._width_assumed = width_assumed_total;
        this._height_pixel  = height_pixel_max;
    }


    /**
     * 有効なオブジェクトか？
     *
     * 無効のとき、他のメソッドは呼び出せない。
     * @return 有効のとき true, 無効のとき false
     */
    isValid(): boolean
    {
        return this._items.length > 0;
    }


    /**
     * キャンバス上での行の横占有画素数
     */
    get width_assumed(): number
    {
        return this._width_assumed;
    }


    /**
     * キャンバス上での行の縦画素数
     */
    get height_pixel(): number
    {
        return this._height_pixel;
    }


    /**
     * レイアウトの配置を決定
     * @param y  テキスト矩形上辺の Y 座標 (キャンバス座標系)
     */
    locate( y: number )
    {
        var items = this._items;
        var x = 0;

        x += PinEntity.SAFETY_PIXEL_MARGIN;  // 左マージン

        for ( var i = 0; i < items.length; ++i ) {
            var item = items[i];
            item.locate( x, y );
            x += item.width_pixel + PinEntity.SAFETY_PIXEL_MARGIN;  // テキスト幅 + 右マージン
        }
    }

}



} // namespace PinEntity



/**
 * 大きさを内容に合わせるときの、内容の周りの余白の比率
 *
 * `1` で内容の矩形が円にちょうど収まり、`0` で内容の矩形の高さが円の直径と一致する。
 */
const TEXT_MARGIN = 1.2;



type ValuePropKey = "border_width";

type Vector3PropKey = "fg_color" | "bg_color" | "border_color";

type Vector2PropKey = "size";

type PropKey = ValuePropKey | Vector3PropKey | Vector2PropKey;



const SIZE_SUBJECT = "the pin size";

const BORDER_WIDTH_SUBJECT = "the border width";

const TEXTURE_WIDTH_SUBJECT = "the texture width of the pin";

const TEXTURE_SIZE_SUBJECT = "the texture size of the pin";


/**
 * 色の値を描画に使う色にする
 *
 * 未設定なら `default_color`、3 つの成分のどれかが有限でなければ `default_color`。
 */
function resolveColor( value: Readonly<Vector3> | undefined, default_color: Readonly<Vector3> ): Readonly<Vector3>
{
    return value !== undefined && Number.isFinite( value[0] ) && Number.isFinite( value[1] ) && Number.isFinite( value[2] ) ? value : default_color;
}


function reportColor( entity: PinEntity, feature: string, subject: string, value: Readonly<Vector3> | undefined, used: Readonly<Vector3> ): void
{
    if ( value === undefined || used === value ) {
        entity.__clearRenderValueLog( subject );
    }
    else {
        entity.__logRenderValueOnce( feature, subject, LogLevel.WARNING, LogCode.INVALID_VALUE,
            subject + " is [" + value[0] + ", " + value[1] + ", " + value[2] + "], which rendering cannot compute; [" + used[0] + ", " + used[1] + ", " + used[2] + "] is used instead" );
    }
}


function getDefaultFont(): PinEntity.TextPinEntry.Font
{
    return { font_family: PinEntity.DEFAULT_FONT_FAMILY, font_size: PinEntity.DEFAULT_FONT_SIZE };
}


/**
 * canvas はフォントサイズを単精度で持つので、単精度で 0 になる正の値でも文字を描けない
 */
function isUsableFontSize( size: number ): boolean
{
    const rounded = Math.fround( size );
    return rounded > 0 && Number.isFinite( rounded );
}


function isFiniteVector2( value: Readonly<Vector2> ): boolean
{
    return Number.isFinite( value[0] ) && Number.isFinite( value[1] );
}


function isUsableSize( size: Readonly<Vector2> ): boolean
{
    return isFiniteVector2( size ) && size[0] >= 0 && size[1] >= 0;
}

export default PinEntity;
