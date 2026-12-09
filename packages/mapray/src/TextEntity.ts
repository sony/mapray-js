import Entity, { isJsonValueGiven, isRequiredJsonEntryValueGiven, getLastJsonEntry } from "./Entity";
import Primitive from "./Primitive";
import GLEnv from "./GLEnv";
import Mesh from "./Mesh";
import Scene from "./Scene";
import Texture from "./Texture";
import TextMaterial from "./TextMaterial";
import SimpleTextMaterial from "./SimpleTextMaterial";
import GeoMath, { Vector2, Vector3, Vector4, Matrix } from "./GeoMath";
import GeoPoint from "./GeoPoint";
import RenderStage from "./RenderStage";
import AltitudeMode from "./AltitudeMode";
import EntityRegion from "./EntityRegion";
import Dom from "./util/Dom";
import Color from "./util/Color";
import Type from "./animation/Type";
import type EasyBindingBlock from "./animation/EasyBindingBlock";
import AbstractPointEntity from "./AbstractPointEntity";
import { TextureSizeLimit } from "./TextureSizeLimit";
import { MaprayError, LogCode, LogLevel, LogSource, describeValue } from "./MaprayError";
import { hasFiniteComponents, reportVector } from "./RenderValueGuard";


/**
 * テキストエンティティ
 *
 * 1 つのエンティティは 1 つのテキストを 1 つの位置に表示する。
 * 位置を {@link setPosition} で設定した時点で描画の対象になる。
 *
 * @animationBinding
 *
 * | Name         | Type                      |
 * | ------------ | ------------------------- |
 * | position     | vector3                   |
 * | font_style   | string                    |
 * | font_weight  | string                    |
 * | font_size    | number                    |
 * | color        | vector3                   |
 * | stroke_color | vector3                   |
 * | stroke_width | number                    |
 * | text         | string                    |
 *
 * @example
 * ```ts
 * const label = new mapray.TextEntity( viewer.scene );
 * label.setText( "Tokyo" );
 * label.setColor( [ 1, 0, 0 ] );
 * label.setPosition( new mapray.GeoPoint( 139.7, 35.6, 100 ) );
 * viewer.scene.addEntity( label );
 * ```
 */
class TextEntity extends AbstractPointEntity {

    private _text_parent_props: TextEntity.ParentProps;

    private _primitive_producer: TextEntity.PrimitiveProducer;

    private _text: string = "";

    /** 描画に使う値。setter で値が変わったら null にし、次に読むときに作り直す */
    private _draw_values: TextEntity.DrawValues | null = null;

    /** 今のスタイルで縁を描くか。スタイルが変わるたびに決め直す */
    private _stroke_drawn: boolean = false;

    /** 描画に使う entry。位置が未設定なら空で、設定後は 1 件 */
    private _entries: TextEntity.TextEntry[] = [];


    /**
     * @param scene        所属可能シーン
     * @param opts       オプション集合
     */
    constructor( scene: Scene, opts: TextEntity.Option = {} )
    {
        super( scene, opts );

        // setter で保持する、テキストのスタイル
        this._text_parent_props = {
            font_style:   "normal",
            font_weight:  "normal",
            font_size:    TextEntity.DEFAULT_FONT_SIZE,
            font_family:  TextEntity.DEFAULT_FONT_FAMILY,
            color:        GeoMath.createVector4( TextEntity.DEFAULT_COLOR ),
            stroke_color: GeoMath.createVector4( TextEntity.DEFAULT_STROKE_COLOR ),
            stroke_width: TextEntity.DEFAULT_STROKE_WIDTH,
            bg_color:     GeoMath.createVector4( TextEntity.DEFAULT_BG_COLOR ),
            pixel_offset: GeoMath.createVector2( TextEntity.DEFAULT_PIXEL_OFFSET ),
            enable_stroke: false,
            enable_bg: false
        };

        this._primitive_producer = new TextEntity.PrimitiveProducer( this );

        this._setupAnimationBindingBlock();

        // 生成情報から設定
        if ( opts && opts.json ) {
            this._setupByJson( opts.json );
        }
    }


    /** @internal */
    override getPrimitiveProducer(): Entity.PrimitiveProducer
    {
        return this._primitive_producer;
    }


    override onChangeAltitudeMode( prev_mode: AltitudeMode )
    {
        this._primitive_producer.onChangeAltitudeMode();
    }


    /**
     * @internal
     */
    get text_parent_props(): TextEntity.ParentProps {
        return this._text_parent_props;
    }


    /**
     * 描画に使う値を取得
     *
     * setter で保持した値のうち、描画を壊す値を既定値に置き換えたもの。
     * setter で値が変わった後の最初の呼び出しで作り、次に値が変わるまで同じものを返す。
     *
     * @internal
     */
    getDrawValues(): TextEntity.DrawValues
    {
        return this._draw_values ??= this._resolveDrawValues();
    }


    /**
     * setter で保持した値から描画に使う値を作る
     *
     * @internal
     */
    private _resolveDrawValues(): TextEntity.DrawValues
    {
        const props = this._text_parent_props;

        const font_size = isUsableFontSize( props.font_size ) ? props.font_size : TextEntity.DEFAULT_FONT_SIZE;

        const requested_font = props.font_style + " normal " + props.font_weight + " " + font_size + "px " + props.font_family;
        const font = Dom.isFontAccepted( requested_font ) ? requested_font : defaultFont( font_size );

        const stroke_width_fault = strokeWidthFault( props.stroke_width );
        const stroke_width = usedStrokeWidth( props.stroke_width, stroke_width_fault );

        return {
            font_size,
            font,
            requested_font,
            color:         resolveColor( props.color,        FALLBACK_COLOR ),
            stroke_color:  resolveColor( props.stroke_color, FALLBACK_STROKE_COLOR ),
            stroke_width,
            stroke_width_fault,
            enable_stroke: isStrokeDrawn( props.enable_stroke, stroke_width ),
            bg_color:      resolveColor( props.bg_color,     FALLBACK_BG_COLOR ),
            enable_bg:     props.enable_bg,
            pixel_offset:  hasFiniteComponents( props.pixel_offset, 2 ) ? props.pixel_offset : FALLBACK_PIXEL_OFFSET,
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
        const props  = this._text_parent_props;
        const values = this.getDrawValues();

        const font_size = props.font_size;
        if ( font_size < 0 ) {
            this.__logRenderValueOnce( "TextEntity.setFontSize()", FONT_SIZE_SUBJECT, LogLevel.WARNING, LogCode.INVALID_VALUE,
                FONT_SIZE_SUBJECT + " is " + font_size + ", which canvas cannot draw; " + TextEntity.DEFAULT_FONT_SIZE + " is used instead" );
        }
        else {
            this.__guardRenderValue( "TextEntity.setFontSize()", FONT_SIZE_SUBJECT, font_size, TextEntity.DEFAULT_FONT_SIZE );
        }

        const stroke_width_fault = values.stroke_width_fault;
        if ( stroke_width_fault !== null ) {
            if ( values.enable_stroke ) {
                this.__logRenderValueOnce( "TextEntity.setStrokeLineWidth()", STROKE_WIDTH_SUBJECT, LogLevel.WARNING, LogCode.INVALID_VALUE,
                    STROKE_WIDTH_SUBJECT + " is " + props.stroke_width + ", " + stroke_width_fault + "; " + values.stroke_width + " is used instead" );
            }
        }
        else {
            this.__clearRenderValueLog( STROKE_WIDTH_SUBJECT );
        }

        if ( values.font !== values.requested_font ) {
            this.__logRenderValueOnce( "TextEntity font", FONT_SUBJECT, LogLevel.WARNING, LogCode.INVALID_VALUE,
                FONT_SUBJECT + " is " + JSON.stringify( values.requested_font ) + ", which canvas does not accept; " + JSON.stringify( values.font ) + " is used instead" );
        }
        else {
            this.__clearRenderValueLog( FONT_SUBJECT );
        }

        reportVector( this, "TextEntity.setColor()",           "the text color",       props.color,        values.color );
        // 縁を描かない間は置き換えを知らせず、縁を描くようになったときに知らせる
        if ( values.enable_stroke || values.stroke_color === props.stroke_color ) {
            reportVector( this, "TextEntity.setStrokeColor()", "the stroke color", props.stroke_color, values.stroke_color );
        }
        reportVector( this, "TextEntity.setBackgroundColor()", "the background color", props.bg_color,     values.bg_color );
        reportVector( this, "TextEntity.setPixelOffset()",     "the pixel offset",     props.pixel_offset, values.pixel_offset );
    }


    /**
     * 描画に使う entry
     *
     * @internal
     */
    get entries(): TextEntity.TextEntry[] {
        return this._entries;
    }


    /**
     * 表示するテキスト
     *
     * 未設定なら `""`。
     */
    get text(): string
    {
        return this._text;
    }


    /**
     * 表示するテキストを設定
     *
     * @param text  テキスト
     */
    setText( text: string ): void
    {
        this._setTextValue( text );
    }


    private _setTextValue( text: string ): void
    {
        if ( this._text !== text ) {
            this._text = text;
            this._primitive_producer.onChangeChildProperty();
        }
    }


    /** @internal */
    protected override onChangePosition(): void
    {
        if ( this._entries.length === 0 ) {
            this._entries.push( new TextEntity.TextEntry( this ) );
        }
        this._primitive_producer.onChangeChildProperty();
    }


    /**
     * アニメーションの BindingBlock を初期化
     */
    private _setupAnimationBindingBlock()
    {
        const block: EasyBindingBlock = this._animation;

        const number  = Type.find( "number"  );
        const string  = Type.find( "string"  );
        const vector3 = Type.find( "vector3" );
        
        const addEnumEntry = <T extends string>( id: string, feature: string, allowed: readonly T[], isValue: (value: unknown) => value is T, setter: (value: T) => void ) => {
            const subject = "the " + id + " animation value";
            block.addEntry( id, [string], null, (value: string) => {
                if ( isValue( value ) ) {
                    this.__clearRenderValueLog( subject );
                    setter( value );
                }
                else {
                    this.__logRenderValueOnce( feature, subject, LogLevel.WARNING, LogCode.INVALID_VALUE,
                        subject + " " + describeValue( value ) + " is not one of " + allowed.join( ", " ) + "; it is ignored" );
                }
            } );
        };

        // パラメータ名: font_style
        // パラメータ型: string
        //   フォントスタイル。{@link TextEntity.FontStyle} の値
        addEnumEntry( "font_style", "TextEntity.setFontStyle()", FONT_STYLES, isFontStyle, value => { this.setFontStyle( value ); } );

        // パラメータ名: font_weight
        // パラメータ型: string
        //   フォントの太さ。{@link TextEntity.FontWeight} の値
        addEnumEntry( "font_weight", "TextEntity.setFontWeight()", FONT_WEIGHTS, isFontWeight, value => { this.setFontWeight( value ); } );
        
        // パラメータ名: font_size
        // パラメータ型: number
        //   フォントの大きさ
        block.addEntry( "font_size", [number], null, (value: number) => {
            this.setFontSize( value );
        } );
        
        // パラメータ名: color
        // パラメータ型: vector3
        //   テキストの色
        block.addEntry( "color", [vector3], null, (value: Vector3) => {
            this.setColor( value );
        } );
        
        // パラメータ名: stroke_color
        // パラメータ型: vector3
        //   縁の色
        block.addEntry( "stroke_color", [vector3], null, (value: Vector3) => {
            this.setStrokeColor( value );
        } );
        
        // パラメータ名: stroke_width
        // パラメータ型: number
        //   縁の線幅
        block.addEntry( "stroke_width", [number], null, (value: number) => {
            this.setStrokeLineWidth( value );
        } );

        // パラメータ名: text
        // パラメータ型: string
        //   テキスト
        block.addEntry( "text", [string], null, (value: string) => {
            this.setText( value );
        } );
    }


    /**
     * フォントスタイルを設定
     *
     * @param style  フォントスタイル。{@link TextEntity.FontStyle} の値
     *
     * @throws RangeError  `style` が {@link TextEntity.FontStyle} の値でない場合 (フォントスタイルは変わらない)
     */
    setFontStyle( style: TextEntity.FontStyle )
    {
        if ( !isFontStyle( style ) ) {
            throw new RangeError( "font_style must be one of " + FONT_STYLES.join( ", " ) + ": " + describeValue( style ) );
        }
        this._setValueProperty( "font_style", style );
    }


    /**
     * フォントの太さを設定
     *
     * @param weight  フォントの太さ。{@link TextEntity.FontWeight} の値
     *
     * @throws RangeError  `weight` が {@link TextEntity.FontWeight} の値でない場合 (フォントの太さは変わらない)
     */
    setFontWeight( weight: TextEntity.FontWeight )
    {
        if ( !isFontWeight( weight ) ) {
            throw new RangeError( "font_weight must be one of " + FONT_WEIGHTS.join( ", " ) + ": " + describeValue( weight ) );
        }
        this._setValueProperty( "font_weight", weight );
    }


    /**
     * フォントの大きさを設定
     *
     * @param size  フォントの大きさ (Pixels)
     */
    setFontSize( size: number )
    {
        this._setValueProperty( "font_size", size );
    }


    /**
     * フォントファミリーを設定
     *
     * @param family  フォントファミリー
     * @see https://developer.mozilla.org/ja/docs/Web/CSS/font-family
     */
    setFontFamily( family: string )
    {
        this._setValueProperty( "font_family", family );
    }


    /**
     * テキストの色を設定
     *
     * @param color  テキストの色
     */
    setColor( color: Vector3 | Vector4 )
    {
        this._setColorProperty( this._text_parent_props.color, color );
    }

    /**
     * テキスト縁の色を設定
     * @param color  縁の色
     */
    setStrokeColor( color: Vector3 | Vector4 )
    {
        this._setColorProperty( this._text_parent_props.stroke_color, color );
    }

    /**
     * テキスト縁の太さを設定
     *
     * 0 以上の有限の数。0 なら縁を描かない。
     *
     * @param width  縁の線幅
     */
    setStrokeLineWidth( width: number )
    {
        this._setValueProperty( "stroke_width", width );
    }

    /**
     * テキスト縁を有効にするかどうか
     * @param enable  trueなら有効
     */
    setEnableStroke( enable: boolean )
    {
        this._setValueProperty( "enable_stroke", enable );
    }

    /**
     * テキスト背景の色を設定
     * @param color  テキストの色
     */
    setBackgroundColor( color: Vector3 | Vector4 )
    {
        this._setColorProperty( this._text_parent_props.bg_color, color );
    }

    /**
     * テキスト背景を有効にするかどうか
     * @param enable  trueなら有効
     */
    setEnableBackground( enable: boolean )
    {
        this._setValueProperty( "enable_bg", enable );
    }

    /**
     * オフセット量をピクセル単位で指定します。
     * 0番目の要素は画面右方向、1番目の様相は画面上方向です。
     * @experimental
     */
    setPixelOffset( offset: Vector2 )
    {
        this._setPixelOffsetProperty( offset );
    }

    /**
     * 専用マテリアルを取得
     *
     * @internal
     */
    _getTextMaterial( render_target: RenderStage.RenderTarget )
    {
        const scene = this.scene;
        const material_cache = scene.viewer.material_cache;
        if ( render_target === RenderStage.RenderTarget.SCENE ) {
            return material_cache.text_material ??= new TextMaterial( scene.glenv );
        }
        else if (render_target === RenderStage.RenderTarget.RID) {
            return material_cache.text_pick_material ??= new TextMaterial( scene.glenv, { ridMaterial: true } );
        }
        else {
            throw new Error("unknown render target: " + render_target);
        }
    }

    /**
     * テキストだけを描画する専用マテリアルを取得
     *
     * @internal
     */
    _getSimpleTextMaterial( render_target: RenderStage.RenderTarget )
    {
        const scene = this.scene;
        const material_cache = scene.viewer.material_cache;
        if ( render_target === RenderStage.RenderTarget.SCENE ) {
            return material_cache.simple_text_material ??= new SimpleTextMaterial( scene.glenv );
        }
        else if (render_target === RenderStage.RenderTarget.RID) {
            return material_cache.simple_text_pick_material ??= new SimpleTextMaterial( scene.glenv, { ridMaterial: true } );
        }
        else {
            throw new Error("unknown render target: " + render_target);
        }
    }


    private _setValueProperty<K extends ScalarPropName>( name: K, value: TextEntity.ParentProps[K] )
    {
        const props = this._text_parent_props;
        if ( !equalsOrBothNaN( props[name], value ) ) {
            props[name] = value;
            this._onChangeParentProperty( name === "stroke_width" || name === "enable_stroke" );
        }
    }


    private _setColorProperty( dst: Vector4, src: Vector3 | Vector4 )
    {
        const alpha = GeoMath.isVector3( src ) ? 1.0 : src[3];
        if ( dst[0] !== src[0] || dst[1] !== src[1] || dst[2] !== src[2] || dst[3] !== alpha ) {
            Color.copyColor( src, dst );
            this._onChangeParentProperty( dst === this._text_parent_props.stroke_color );
        }
    }


    private _setPixelOffsetProperty( offset: Vector2 )
    {
        const dst = this._text_parent_props.pixel_offset;
        if ( dst[0] !== offset[0] || dst[1] !== offset[1] ) {
            GeoMath.copyVector2( offset, dst );
            this._onChangeParentProperty( false );
        }
    }


    /**
     * @param is_stroke_value  縁の色・幅・有効フラグの変更か
     */
    private _onChangeParentProperty( is_stroke_value: boolean )
    {
        this._draw_values = null;

        if ( !is_stroke_value ) {
            this._primitive_producer.onChangeParentProperty();
            return;
        }

        const props = this._text_parent_props;
        const stroke_drawn = isStrokeDrawn( props.enable_stroke, usedStrokeWidth( props.stroke_width, strokeWidthFault( props.stroke_width ) ) );
        if ( !stroke_drawn && !this._stroke_drawn ) {
            // 縁を描かないままなので、描く画像は変わらない
            this._primitive_producer.onChangeUndrawnProperty();
            return;
        }
        this._stroke_drawn = stroke_drawn;
        this._primitive_producer.onChangeParentProperty();
    }


    /**
     * 生成情報から設定
     *
     * 派生クラスが override した setter は、派生クラスのフィールドが初期化される前のこの時点では呼べないので、
     * private な更新処理で設定する。
     */
    private _setupByJson( json: TextEntity.Json )
    {
        this._setupStyleByJson( json );
        if ( isJsonValueGiven( this, "enable_bg", json.enable_bg, "a boolean" ) ) this._setValueProperty( "enable_bg", json.enable_bg );

        const entry = getLastJsonEntry<TextEntity.EntryJson>( this, json.entries );
        if ( entry === undefined ) {
            return;
        }
        // entry のスタイルを後に設定して、json の直下の値より優先する
        this._setupStyleByJson( entry );
        if ( isRequiredJsonEntryValueGiven( this, "text", entry.text, "a string", "the text is empty" ) ) this._setTextValue( entry.text );
        this._setPositionByJson( entry.position );
    }


    private _setupStyleByJson( json: TextEntity.Json | TextEntity.EntryJson )
    {
        const props = this._text_parent_props;
        if ( json.font_style !== undefined ) {
            if ( isFontStyle( json.font_style ) ) this._setValueProperty( "font_style", json.font_style );
            else this._logIgnoredJsonValue( "font_style", json.font_style, FONT_STYLES );
        }
        if ( json.font_weight !== undefined ) {
            if ( isFontWeight( json.font_weight ) ) this._setValueProperty( "font_weight", json.font_weight );
            else this._logIgnoredJsonValue( "font_weight", json.font_weight, FONT_WEIGHTS );
        }
        if ( isJsonValueGiven( this, "font_size",     json.font_size,     "a number" ) )   this._setValueProperty( "font_size", json.font_size );
        if ( isJsonValueGiven( this, "font_family",   json.font_family,   "a string" ) )   this._setValueProperty( "font_family", json.font_family );
        if ( isJsonValueGiven( this, "color",         json.color,         "an array" ) )   this._setColorProperty( props.color, json.color );
        if ( isJsonValueGiven( this, "stroke_color",  json.stroke_color,  "an array" ) )   this._setColorProperty( props.stroke_color, json.stroke_color );
        if ( isJsonValueGiven( this, "stroke_width",  json.stroke_width,  "a number" ) )   this._setValueProperty( "stroke_width", json.stroke_width );
        if ( isJsonValueGiven( this, "enable_stroke", json.enable_stroke, "a boolean" ) )  this._setValueProperty( "enable_stroke", json.enable_stroke );
        if ( isJsonValueGiven( this, "bg_color",      json.bg_color,      "an array" ) )   this._setColorProperty( props.bg_color, json.bg_color );
        if ( isJsonValueGiven( this, "pixel_offset",  json.pixel_offset,  "an array" ) )   this._setPixelOffsetProperty( json.pixel_offset );
    }

    /**
     * 生成情報の列挙値のうち、列挙にないので使わなかったものを warning でログに出す
     */
    private _logIgnoredJsonValue( feature: string, value: unknown, allowed: readonly string[] )
    {
        const message = feature + " " + describeValue( value ) + " in json is not one of " + allowed.join( ", " ) + "; it is ignored";
        this.scene.log( new MaprayError( LogCode.INVALID_VALUE, message, { level: LogLevel.WARNING, feature, target: this } ), LogSource.ENTITY );
    }
}



namespace TextEntity {



export interface Option extends Entity.Option {
    /**
     * 生成情報
     */
    json?: TextEntity.Json;
}



export interface Json extends Entity.Json {

    /**
     * 複数の要素を与えた場合は最後の要素だけを使う。
     */
    entries: EntryJson[];

    font_style?: FontStyle;

    font_weight?: FontWeight;

    font_size?: number;

    font_family?: string;

    stroke_color?: Vector3 | Vector4;

    stroke_width?: number;

    color?: Vector3 | Vector4;

    bg_color?: Vector3 | Vector4;

    enable_bg?: boolean;

    enable_stroke?: boolean,

    pixel_offset?: Vector2;
}



export interface EntryJson {
    position: [ x: number, y: number, z: number ];
    text: string;

    /** フォントスタイル ({@link TextEntity.setFontStyle}) */
    font_style?: FontStyle;

    /** フォントの太さ ({@link TextEntity.setFontWeight}) */
    font_weight?: FontWeight;

    /** フォントの大きさ (Pixels) ({@link TextEntity.setFontSize}) */
    font_size?: number;

    /** フォントファミリー ({@link TextEntity.setFontFamily}) */
    font_family?: string;

    /** テキストの色 ({@link TextEntity.setColor}) */
    color?: Vector3 | Vector4;

    /** テキスト縁の色 ({@link TextEntity.setStrokeColor}) */
    stroke_color?: Vector3 | Vector4;

    /** テキスト縁の幅 ({@link TextEntity.setStrokeLineWidth}) */
    stroke_width?: number;

    /** テキストの縁取りを有効にするか ({@link TextEntity.setEnableStroke}) */
    enable_stroke?: boolean;

    /** テキスト背景の色 ({@link TextEntity.setBackgroundColor}) */
    bg_color?: Vector3 | Vector4;

    /** オフセット量 (Pixels) ({@link TextEntity.setPixelOffset}) */
    pixel_offset?: Vector2;

    /** シーン JSON のスキーマにあるキー。値は使わない */
    id?: string;
}



/**
 * @internal
 */
export interface ParentProps {
    font_style: FontStyle;
    font_weight: FontWeight;
    font_size: number;
    font_family: string;
    color: Vector4;
    stroke_color: Vector4;
    stroke_width: number;
    bg_color: Vector4;
    pixel_offset: Vector2;
    enable_stroke: boolean;
    enable_bg: boolean;
}


/**
 * 描画に使う値 ({@link TextEntity.getDrawValues})
 *
 * @internal
 */
export interface DrawValues {
    font_size: number;
    font: string;
    color: Readonly<Vector4>;
    stroke_color: Readonly<Vector4>;
    stroke_width: number;

    /** setter で保持した縁幅を {@link stroke_width} に置き換えた理由。置き換えていなければ null */
    stroke_width_fault: string | null;

    /** 縁を描くか (縁取りが有効で、Canvas に渡す線幅が 0 にならないときだけ描く) */
    enable_stroke: boolean;
    bg_color: Readonly<Vector4>;
    enable_bg: boolean;
    pixel_offset: Readonly<Vector2>;

    /** setter で保持した値から組み立てた font。canvas が受け付けなければ {@link font} と異なる */
    requested_font: string;
}


export type FontStyle = "normal" | "italic" | "oblique";

export type FontWeight = "normal" | "bold";



export const DEFAULT_FONT_SIZE    = 16;
export const DEFAULT_FONT_FAMILY  = "sans-serif";
export const DEFAULT_COLOR        = Color.createColor([1.0, 1.0, 1.0]);
export const DEFAULT_STROKE_COLOR = Color.createColor([0.0, 0.0, 0.0]);
export const DEFAULT_STROKE_WIDTH = 0.48;
export const DEFAULT_BG_COLOR     = Color.createColor([0.3, 0.3, 0.3]);
export const DEFAULT_PIXEL_OFFSET = GeoMath.createVector2([0.0, 0.0]);

export const DEFAULT_TEXT_UPPER  = 1.1;
export const DEFAULT_TEXT_LOWER  = 0.38;
export const SAFETY_PIXEL_MARGIN = 1;
export const MAX_IMAGE_WIDTH     = 4096;



/**
 * TextEntity の PrimitiveProducer
 *
 * TODO: relative で標高の変化のたびにテクスチャを生成する必要はないので
 *       Layout でのテクスチャの生成とメッシュの生成を分離する
 *
 * @internal
 */
export class PrimitiveProducer extends Entity.PrimitiveProducer {

    private _glenv: GLEnv;

    private _dirty: boolean;

    /** 描画データは使い回し、描画に使う値のログだけ出し直す */
    private _report_dirty: boolean = false;

    private _transform: Matrix;

    private _properties: TextMaterial.Property;

    private _primitive: Primitive;

    private _pickPrimitive: Primitive;

    private _primitives: Primitive[];

    private _pickPrimitives: Primitive[];

    private readonly _texture_limit: TextureSizeLimit;

    /**
     * @param entity  所有者
     */
    constructor( entity: TextEntity )
    {
        super( entity );

        this._glenv = entity.scene.glenv;
        this._texture_limit = new TextureSizeLimit( this._glenv );
        this._dirty = true;

        // プリミティブの要素
        this._transform  = GeoMath.setIdentity( GeoMath.createMatrix() );
        this._properties = {
            enable_bg: false,
            bg_alpha: 1,
            image: undefined  // テキスト画像
        };

        // プリミティブ (マテリアルは _updatePrimitive() で設定)
        var primitive = new Primitive( this._glenv, null, null, this._transform );
        primitive.properties = this._properties;
        this._primitive = primitive;

        var pickPrimitive = new Primitive( this._glenv, null, null, this._transform );
        pickPrimitive.properties = this._properties;
        this._pickPrimitive = pickPrimitive;

        // プリミティブ配列
        this._primitives = [];
        this._pickPrimitives = [];
    }


    override getEntity(): TextEntity {
        return super.getEntity() as TextEntity;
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
     * テキストのスタイル (TextEntity.text_parent_props) が変更されたことを通知
     */
    onChangeParentProperty()
    {
        this._dirty = true;
    }


    /**
     * 描く画像を変えないスタイルの変更を通知
     */
    onChangeUndrawnProperty()
    {
        this._report_dirty = true;
    }


    /**
     * テキストか位置が変更されたことを通知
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
     * @return this._primitives
     */
    private _updatePrimitive(): Primitive[] | undefined
    {
        if ( !this._dirty && !this._report_dirty ) {
            // 更新する必要はない
            return;
        }
        this._report_dirty = false;

        const entity = this.getEntity();
        if ( entity.entries.length == 0 || !entity.checkPositionForDraw() ) {
            this._primitives = [];
            this._pickPrimitives = [];
            this._dirty = false;
            return;
        }

        entity.reportDrawValues();
        if ( !this._dirty ) {
            return;
        }
        this._updateProperties();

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
                this._texture_limit.logExceeded( entity, "TextEntity texture size", TEXTURE_SIZE_SUBJECT, oversized );
            }
            else {
                // テキストが幅の上限を超えて取り消された
                const message = TEXTURE_WIDTH_SUBJECT + " is " + layout.canceled_width + " pixels, more than the limit " + TextEntity.MAX_IMAGE_WIDTH + "; the entity is not drawn";
                entity.__clearRenderValueLog( TEXTURE_SIZE_SUBJECT );
                entity.__logRenderValueOnce( "TextEntity texture width", TEXTURE_WIDTH_SUBJECT, LogLevel.ERROR, LogCode.EXCEEDED_LIMIT, message );
            }
            this._primitives = [];
            this._pickPrimitives = [];
            this._dirty = false;
            return this._primitives;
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
        //   マテリアルは Layout が選んだ頂点形式・テクスチャと対応させる。
        //   頂点形式は背景や縁取りの設定で変わるので、作り直すたびに選び直す
        var vtype = [];
        if ( layout.is_simple ) {
            this._primitive.material     = entity._getSimpleTextMaterial( RenderStage.RenderTarget.SCENE );
            this._pickPrimitive.material = entity._getSimpleTextMaterial( RenderStage.RenderTarget.RID );
            vtype = [
                { name: "a_position", size: 3 },
                { name: "a_offset",   size: 2 },
                { name: "a_texcoord", size: 2 },
                { name: "a_color",    size: 4 }
            ];
        } else {
            this._primitive.material     = entity._getTextMaterial( RenderStage.RenderTarget.SCENE );
            this._pickPrimitive.material = entity._getTextMaterial( RenderStage.RenderTarget.RID );
            vtype = [
                { name: "a_position", size: 3 },
                { name: "a_offset",   size: 2 },
                { name: "a_texcoord", size: 2 },
            ];
        }
        var mesh_data = {
            vtype,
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

        return;
    }

    /**
     * プロパティを更新
     *
     * 入力:
     *   this.entity
     * 出力:
     *   this._properties
     */
    private _updateProperties()
    {
        let entity = this.getEntity();
        let props  = this._properties;

        const values = entity.getDrawValues();
        props.enable_bg = values.enable_bg;
        props.bg_alpha  = values.bg_color[3];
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
     * @return  GOCS 平坦化配列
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
                // flat_array[] の高度要素に相対高度を加える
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
 * 描画に使うテキストの entry
 *
 * 描画に使う値はすべて owner の TextEntity から読む。
 *
 * @internal
 */
export class TextEntry {

    private _owner: TextEntity;

    /**
     * @param owner  この entry を持つ TextEntity
     */
    constructor( owner: TextEntity ) {
        this._owner = owner;
    }


    /**
     * テキスト
     */
    getText(): string
    {
        return this._owner.text;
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
     * フォントサイズ (Pixels)
     */
    getSize(): number
    {
        return this._owner.getDrawValues().font_size;
    }


    /**
     * テキストの色
     */
    getColor(): Readonly<Vector4>
    {
        return this._owner.getDrawValues().color;
    }


    /**
     * フォント
     * @see https://developer.mozilla.org/ja/docs/Web/CSS/font
     */
    getFont(): string
    {
        return this._owner.getDrawValues().font;
    }


    /**
     * テキスト縁の色
     */
    getStrokeColor(): Readonly<Vector4>
    {
        return this._owner.getDrawValues().stroke_color;
    }


    /**
     * 縁の幅 (Pixels)
     */
    getStrokeWidth(): number
    {
        return this._owner.getDrawValues().stroke_width;
    }


    /**
     * 縁を描画するか
     */
    getEnableStroke(): boolean
    {
        return this._owner.getDrawValues().enable_stroke;
    }


    /**
     * 背景色
     */
    getBgColor(): Readonly<Vector4>
    {
        return this._owner.getDrawValues().bg_color;
    }


    /**
     * 背景描画するか
     */
    getEnableBackground(): boolean
    {
        return this._owner.getDrawValues().enable_bg;
    }


    /**
     * オフセット量（ピクセル単位）。
     * 0番目の要素は画面右方向、1番目の様相は画面上方向です。
     */
    getPixelOffset(): Readonly<Vector2>
    {
        return this._owner.getDrawValues().pixel_offset;
    }

}




/**
 * テキスト画像を Canvas 上にレイアウト
 */
class Layout {

    private _owner: PrimitiveProducer;

    private _items: LItem[];

    private _is_valid: boolean;

    private _is_simple: boolean;

    private _texture?: Texture;

    private _vertices: number[];

    private _indices?: number[];

    /**
     * 取り消したアイテムのうち最も広いものの横画素数 (縁取り用の余白と左右のマージンを含む)
     */
    readonly canceled_width: number;

    /**
     * キャンバスの幅か高さがデバイスの上限を超えたときのキャンバスの大きさ。超えていなければ `null`
     */
    readonly oversized_size: { width: number, height: number } | null = null;

    /**
     * 入力:
     *   owner.getEntity().entries
     *   owner.getEntity().scene.glenv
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
        this._is_simple = this._items.every( item => !item.entry.getEnableBackground() && !item.entry.getEnableStroke() );

        var row_layouts = this._createRowLayouts();
        this.canceled_width = this._getCanceledWidth();
        if ( row_layouts.length == 0 ) {
            // 有効なテキストが1つも無い
            this._is_valid = false;
            this._vertices = [];
            return;
        }

        // アイテムの配置の設定とキャンバスサイズの決定
        var size = this._setupLocation( row_layouts );
        if ( texture_limit.exceeds( size ) ) {
            this.oversized_size = size;
            this._is_valid = false;
            this._vertices = [];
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
     * 取り消したアイテムのうち最も広いものの横画素数を求める
     */
    private _getCanceledWidth(): number
    {
        let width = 0;
        for ( const item of this._items ) {
            if ( item.is_canceled ) {
                width = Math.max( width, item.width_pixel + 2 * TextEntity.SAFETY_PIXEL_MARGIN );
            }
        }
        return width;
    }


    /**
     * シンプルテキストモードか？
     *
     * true のとき頂点に a_color を含み、テクスチャはアルファのみになる。
     */
    get is_simple(): boolean
    {
        return this._is_simple;
    }


    /**
     * テクスチャ
     */
    get texture(): Texture
    {
        return this._texture as Texture;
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
    get indices(): number[] | undefined
    {
        return this._indices;
    }


    /**
     * レイアウトアイテムのリストを生成
     */
    private _createItemList(): LItem[]
    {
        var context = Dom.createCanvasContext( 1, 1 );

        var items = [];
        for ( let entry of this._owner.getEntity().entries ) {
            items.push( new LItem( entry, context ) );
        }

        return items;
    }


    /**
     * RowLayout のリストを生成
     */
    private _createRowLayouts(): RowLayout[]
    {
        // アイテムリストの複製
        var items = this._items.slice();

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
     * @param width    横幅
     * @param height   高さ
     * @return テキストテクスチャ
     */
    private _createTexture( width: number, height: number ): Texture
    {
        var context = Dom.createCanvasContext( width, height );

        context.textAlign    = "left";
        context.textBaseline = "alphabetic";

        var items = this._items;
        for ( var i = 0; i < items.length; ++i ) {
            var item = items[i];
            var entry = item.entry;
            if ( item.is_canceled ) continue;
            if ( entry.getEnableBackground() ) {
                item.drawRect( context );
            }
            if ( entry.getEnableStroke() ) {
                item.drawStrokeText( context );
            }
            item.drawText( context );
        }

        var glenv = this._owner.getEntity().scene.glenv;
        var  opts = {
            usage: this._is_simple ? Texture.Usage.SIMPLETEXT : Texture.Usage.TEXT
        };
        return new Texture( glenv, context.canvas, opts );
    }


    /**
     * 頂点配列を生成
     *
     * シンプルテキストモードのときは各頂点に a_color を付加する。
     *
     * @param width       横幅
     * @param height      高さ
     * @param gocs_array  GOCS 平坦化配列
     * @return 頂点配列 [左下0, 右下0, 左上0, 右上0, ...]
     */
    private _createVertices( width: number, height: number, gocs_array: Float64Array ): number[]
    {
        var vertices = [];
        var is_simple = this._is_simple;

        // テキスト集合の原点 (GOCS)
        var transform = this._owner.transform;
        var xo = transform[12];
        var yo = transform[13];
        var zo = transform[14];

        var xn = 1 / width;
        var yn = 1 / height;

        var items = this._items;
        for ( var i = 0; i < items.length; ++i ) {
            var item = items[i];
            if ( item.is_canceled ) continue;

            var entry = item.entry;

            // テキストの位置 (モデル座標系)
            var ibase = 3 * i;
            var xm = gocs_array[ibase]     - xo;
            var ym = gocs_array[ibase + 1] - yo;
            var zm = gocs_array[ibase + 2] - zo;

            // 縁取り用の余白を含む矩形の左端とベースライン (キャンバス座標系)
            var pad = item.pad;
            var xc  = item.pos_x - pad;
            var yc  = item.pos_y;

            var upper = item.upper + pad;
            var lower = item.lower + pad;
            var xsize = item.width + 2 * pad;

            var po    = entry.getPixelOffset();
            var color = entry.getColor();

            // 左下
            vertices.push( xm, ym, zm );                                // a_position
            vertices.push( po[0] - xsize / 2, po[1] - lower );          // a_offset
            vertices.push( xc * xn, 1 - (yc + lower) * yn );            // a_texcoord
            if ( is_simple ) {
                vertices.push( color[0], color[1], color[2], 1 );       // a_color
            }

            // 右下
            vertices.push( xm, ym, zm );                                // a_position
            vertices.push( po[0] + xsize / 2, po[1] - lower );          // a_offset
            vertices.push( (xc + xsize) * xn, 1 - (yc + lower) * yn );  // a_texcoord
            if ( is_simple ) {
                vertices.push( color[0], color[1], color[2], 1 );       // a_color
            }

            // 左上
            vertices.push( xm, ym, zm );                                // a_position
            vertices.push( po[0] - xsize / 2, po[1] + upper );          // a_offset
            vertices.push( xc * xn, 1 - (yc - upper) * yn );            // a_texcoord
            if ( is_simple ) {
                vertices.push( color[0], color[1], color[2], 1 );       // a_color
            }

            // 右上
            vertices.push( xm, ym, zm );                                // a_position
            vertices.push( po[0] + xsize / 2, po[1] + upper );          // a_offset
            vertices.push( (xc + xsize) * xn, 1 - (yc - upper) * yn );  // a_texcoord
            if ( is_simple ) {
                vertices.push( color[0], color[1], color[2], 1 );       // a_color
            }
        }

        return vertices;
    }


    /**
     * インデックス配列を生成
     * @return インデックス配列 []
     */
    private _createIndices(): number[]
    {
        var indices = [];

        var items = this._items;
        var vertex_index = 0;
        for ( var i = 0; i < items.length; ++i ) {
            var item = items[i];
            if ( item.is_canceled ) continue;

            var b = 4 * vertex_index;
            indices.push( b, b + 1, b + 2, b + 2, b + 1 , b + 3 );
            ++vertex_index;
        }

        return indices;
    }


    /**
     * アイテムの配置を設定
     * @param  row_layouts  行レイアウトのリスト
     * @return キャンバスサイズ
     */
    private _setupLocation( row_layouts: RowLayout[] )
    {
        var width  = 0;
        var height = 0;

        height += TextEntity.SAFETY_PIXEL_MARGIN;

        for ( var i = 0; i < row_layouts.length; ++i ) {
            var row_layout = row_layouts[i];
            row_layout.locate( height );
            width   = Math.max( row_layout.width_assumed, width );
            height += row_layout.height_pixel + TextEntity.SAFETY_PIXEL_MARGIN;
        }

        return {
            width:  width,
            height: height
        };
    }

}


/**
 * レイアウト対象
 */
class LItem {

    private _entry: TextEntry;

    /** テキストの左端 */
    private _pos_x: number;

    /** テキストのベースライン位置 */
    private _pos_y: number;

    /** テキストの横幅 */
    private _width: number;

    /** テキストの範囲（上） */
    private _upper: number;

    /** テキストの範囲（下） */
    private _lower: number;

    /** テキストの範囲の外側に確保する縁取り用の余白 */
    private _pad: number;

    private _is_canceled: boolean;


    /**
     * @param entry    TextEntity エントリ
     * @param context  測定用コンテキスト
     */
    constructor( entry: TextEntry, context: CanvasRenderingContext2D )
    {
        this._entry = entry;

        this._pos_x = 0;
        this._pos_y = 0;

        context.font = entry.getFont();
        this._width  = context.measureText( entry.getText() ).width;

        this._upper = entry.getSize() * TextEntity.DEFAULT_TEXT_UPPER;
        this._lower = entry.getSize() * TextEntity.DEFAULT_TEXT_LOWER;

        // lineJoin が round なので、縁取りはグリフ輪郭から stroke_width を超えて広がらない
        this._pad = entry.getEnableStroke() ? Math.ceil( entry.getStrokeWidth() ) : 0;

        this._is_canceled = false;
    }


    get entry(): TextEntry
    {
        return this._entry;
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


    get upper(): number
    {
        return this._upper;
    }


    get lower(): number
    {
        return this._lower;
    }


    get pad(): number
    {
        return this._pad;
    }


    /**
     * キャンバス上でのテキストの横画素数 (縁取り用の余白を含む)
     */
    get width_pixel(): number
    {
        return Math.ceil( this._width ) + 2 * this._pad;
    }


    /**
     * キャンバス上でのテキストの縦画素数 (縁取り用の余白を含む)
     */
    get height_pixel(): number
    {
        return Math.ceil( this._upper ) + Math.ceil( this._lower ) + 2 * this._pad;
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
        this._pos_x = x + this._pad;
        this._pos_y = y + this._pad + Math.ceil( this._upper );
    }


    /**
     * テキストを描画
     *
     * context は以下のように設定していること。
     * ```ts
     *   context.textAlign    = "left";
     *   context.textBaseline = "alphabetic";
     * ```
     * @param context  描画先コンテキスト
     */
    drawText( context: CanvasRenderingContext2D )
    {
        var entry = this._entry;

        context.font = entry.getFont();
        context.fillStyle =  Color.toRGBString( entry.getColor() );
        context.fillText( entry.getText(), this._pos_x, this._pos_y );
    }

 
    /**
     * テキストの縁を描画
     *
     * @param context  描画先コンテキスト
     */
    drawStrokeText( context: CanvasRenderingContext2D )
    {
        /*
         context.fillText()
             .------------.   
             |',',',',',',|   
             |',',',',',',|   
             |',',',',',',|   
             |',',',',',',|   
             |',',',',',',|   

         context.strokeText()
         .--------------------.
         |',',',',',',',',',',|
         |','.------------.,',|
         |','|',',',',',',|,',|
         |','|','.----.,',|,',|
         |','|','|    |,',|,',|
         |','|','|    |,',|,',|
         |<--|-->|
           a   b
         b will be overwrite by fillText();
        */
        var entry = this._entry;

        context.font = entry.getFont();
        context.strokeStyle = Color.toRGBString( entry.getStrokeColor() );
        context.lineWidth = toCanvasLineWidth( entry.getStrokeWidth() );
        context.lineJoin = "round";
        context.strokeText( entry.getText(), this._pos_x, this._pos_y );
    }


    /**
     * テキストの背景を描画
     *
     * @param context  描画先コンテキスト
     */
    drawRect( context: CanvasRenderingContext2D )
    {
        var entry = this._entry;

        context.fillStyle = Color.toRGBString( entry.getBgColor() );
        context.fillRect(
            this._pos_x - TextEntity.SAFETY_PIXEL_MARGIN - this._pad,
            this._pos_y - TextEntity.SAFETY_PIXEL_MARGIN - this._upper - this._pad,
            this.width_pixel  + TextEntity.SAFETY_PIXEL_MARGIN,
            this.height_pixel + TextEntity.SAFETY_PIXEL_MARGIN
        );
    }
}


/**
 * 水平レイアウト
 * @internal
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

        width_assumed_total += TextEntity.SAFETY_PIXEL_MARGIN;  // 左マージン

        while ( src_items.length > 0 ) {
            var item          = src_items.shift() as LItem;
            var width_assumed = item.width_pixel + TextEntity.SAFETY_PIXEL_MARGIN;  // テキスト幅 + 右マージン

            if ( width_assumed_total + width_assumed <= TextEntity.MAX_IMAGE_WIDTH ) {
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

        x += TextEntity.SAFETY_PIXEL_MARGIN;  // 左マージン

        for ( var i = 0; i < items.length; ++i ) {
            var item = items[i];
            item.locate( x, y );
            x += item.width_pixel + TextEntity.SAFETY_PIXEL_MARGIN;  // テキスト幅 + 右マージン
        }
    }

}



} // namespace TextEntity



type ScalarPropName = "font_style" | "font_weight" | "font_size" | "font_family" | "stroke_width" | "enable_stroke" | "enable_bg";


const FONT_SIZE_SUBJECT = "the font size";

const FONT_SUBJECT = "the font";

const STROKE_WIDTH_SUBJECT = "the stroke width";

const TEXTURE_WIDTH_SUBJECT = "the texture width of the text";

const TEXTURE_SIZE_SUBJECT = "the texture size of the text";


// 描画に使えない値の代わりに使う値。公開の TextEntity.DEFAULT_COLOR などはアプリが書き換えられるので、読み込み時の値を複製して持つ
const FALLBACK_COLOR:        Readonly<Vector4> = GeoMath.createVector4( TextEntity.DEFAULT_COLOR );
const FALLBACK_STROKE_COLOR: Readonly<Vector4> = GeoMath.createVector4( TextEntity.DEFAULT_STROKE_COLOR );
const FALLBACK_BG_COLOR:     Readonly<Vector4> = GeoMath.createVector4( TextEntity.DEFAULT_BG_COLOR );
const FALLBACK_PIXEL_OFFSET: Readonly<Vector2> = GeoMath.createVector2( TextEntity.DEFAULT_PIXEL_OFFSET );


/**
 * NaN の再設定で描き直さないように、NaN どうしも同じ値とみなす
 */
function equalsOrBothNaN<T>( a: T, b: T ): boolean
{
    return a === b || ( a !== a && b !== b );
}


function isUsableFontSize( size: number ): boolean
{
    return size >= 0 && Number.isFinite( Math.fround( size ) );
}


/**
 * 縁幅を描画に使えない理由。使えるなら null
 */
function strokeWidthFault( width: number ): string | null
{
    if ( width < 0 ) {
        return "which canvas cannot draw";
    }
    if ( !Number.isFinite( Math.fround( width ) ) ) {
        return "which rendering cannot compute";
    }
    return null;
}


/**
 * 描画に使う縁幅
 *
 * @param width  setter で保持した縁幅
 * @param fault  {@link strokeWidthFault} が返した理由
 */
function usedStrokeWidth( width: number, fault: string | null ): number
{
    return fault === null ? width : TextEntity.DEFAULT_STROKE_WIDTH;
}


/**
 * 縁幅から Canvas の lineWidth を求める
 */
function toCanvasLineWidth( stroke_width: number ): number
{
    return stroke_width * 2;
}


/**
 * 縁を描くか
 *
 * Chromium の Canvas は lineWidth を float32 に丸めて使い、0 に丸まっても細い線を描くので、丸めた幅で判定する。
 *
 * @param enable        縁取りが有効か
 * @param stroke_width  描画に使う縁幅
 */
function isStrokeDrawn( enable: boolean, stroke_width: number ): boolean
{
    return enable && Math.fround( toCanvasLineWidth( stroke_width ) ) > 0;
}


function defaultFont( font_size: number ): string
{
    return "normal normal normal " + font_size + "px " + TextEntity.DEFAULT_FONT_FAMILY;
}


function resolveColor( value: Readonly<Vector4>, default_color: Readonly<Vector4> ): Readonly<Vector4>
{
    return hasFiniteComponents( value, 4 ) ? value : default_color;
}


const FONT_STYLES: readonly TextEntity.FontStyle[] = [ "normal", "italic", "oblique" ];

const FONT_WEIGHTS: readonly TextEntity.FontWeight[] = [ "normal", "bold" ];


function isFontStyle( value: unknown ): value is TextEntity.FontStyle
{
    return ( FONT_STYLES as readonly unknown[] ).includes( value );
}


function isFontWeight( value: unknown ): value is TextEntity.FontWeight
{
    return ( FONT_WEIGHTS as readonly unknown[] ).includes( value );
}


export default TextEntity;
