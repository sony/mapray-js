import Entity from "./Entity";
import Primitive from "./Primitive";
import Mesh from "./Mesh";
import Scene from "./Scene";
import EntityMaterial from "./EntityMaterial";
import GeoMath, { Vector3, Matrix, Vector2 } from "./GeoMath";
import GeoPoint from "./GeoPoint";
import GeoRegion from "./GeoRegion";
import Globe from "./Globe";
import type FlakeMesh from "./FlakeMesh";
import AltitudeMode from "./AltitudeMode";
import EntityRegion from "./EntityRegion";
import AreaUtil, { Area } from "./AreaUtil";
import QAreaManager from "./QAreaManager";
import RenderStage from "./RenderStage";
import DemSampler, { DemSamplerProvider } from "./DemSampler";
import { cfa_assert } from "./util/assertion";
import { describeValue, LogCode, LogLevel } from "./MaprayError";
import { subdivideLine, normalizeLatitudes, wrapLongitudeDifference, type SubdividedLine, type ArcLift } from "./LineSubdivision";
import { isValidDash, isDashedPattern, normalizeDash, dashEnds, dashCycle, type DashProperties } from "./LineDash";
import { normalizeLineOutline, LINE_PASS_BAND, LINE_PASS_CORE, type LineOutlineProperties } from "./LineOutline";


/**
 * 頂点の間に足す点の間隔 (Radians)
 */
const GRANULARITY = 1 * GeoMath.DEGREE;

const ARC_HEIGHT_RATIO_FEATURE = "AbstractLineEntity.setArcHeightRatio()";
const ARC_HEIGHT_RATIO_SUBJECT = "the arc height ratio";
const CLAMP_ARC_HEIGHT_RATIO_SUBJECT = "the arc height ratio of a CLAMP line";
const DASH_FEATURE = "AbstractLineEntity.setDash()";
const DASH_SUBJECT = "the dash pattern";
const OUTLINE_WIDTH_FEATURE = "AbstractLineEntity.setOutlineWidth()";
const OUTLINE_WIDTH_SUBJECT = "the outline width";
const START_ARROW_FEATURE = "AbstractLineEntity.setStartArrow()";
const START_ARROW_SUBJECT = "the start arrow";
const END_ARROW_FEATURE = "AbstractLineEntity.setEndArrow()";
const END_ARROW_SUBJECT = "the end arrow";
const UNSUPPORTED_ARROW_MESSAGE = " is true, but only lines with AltitudeMode.CLAMP and Entity.RenderType.BAKE can draw arrows; drawn without the arrow";


/**
 * 2 つの色が同じか。null は null どうしだけを同じとみなす
 */
function sameColor( a: Readonly<Vector3> | null, b: Readonly<Vector3> | null ): boolean
{
    return a === null || b === null ? a === b : GeoMath.equals3( a, b );
}


/**
 * 縁取りの帯と芯を分けて描くパスのプロパティ
 *
 * 基本のプロパティを prototype に持つので、基本のプロパティを書き換えると同じフレームで読める。
 */
function createPassProperties( properties: object, line_pass: number ): object
{
    const pass_properties = Object.create( properties ) as { line_pass?: number };
    pass_properties.line_pass = line_pass;
    return pass_properties;
}


/**
 * 線エンティティ
 *
 * {@link mapray.MarkerLineEntity} と {@link mapray.PathEntity} の共通機能を提供するクラスである。
 */
abstract class AbstractLineEntity extends Entity {

    /** @internal */
    protected _producer: AbstractLineEntity.FlakePrimitiveProducer | AbstractLineEntity.PrimitiveProducer;

    private _is_flake_mode: boolean;

    protected _width!: number;

    protected _color!: Vector3;

    protected _opacity!: number;

    protected _point_array: Float64Array;

    protected _num_points: number;

    /** @internal */
    readonly attribute_info: AbstractLineEntity.AttributeInfo[];


    protected _extrude: number;

    protected _start_arrow: boolean;
    protected _end_arrow: boolean;

    private _arc_type: Entity.ArcType;

    private _arc_height_ratio: number;

    private _dash: number[];

    private _dash_gap_color: Vector3 | null;

    private _dash_gap_opacity: number;

    private _dash_properties?: DashProperties;

    private _outline_width: number;

    private _outline_color: Vector3;

    private _line_outline?: LineOutlineProperties;

    private _line_outline_valid: boolean;


    /**
     * @param scene        所属可能シーン
     * @param opts       オプション集合
     */
    constructor( scene: Scene, option: AbstractLineEntity.Option = {} )
    {
        super( scene, option );

        this._point_array    = new Float64Array( 0 );
        this._num_points     = 0;
        this.attribute_info = option.attribute_info || [];

        const { producer, is_flake_mode } = this.createProducer();
        this._producer = producer;
        this._is_flake_mode = is_flake_mode;
        this._extrude = 0.0;
        this._start_arrow = false;
        this._end_arrow = false;
        this._arc_type = Entity.ArcType.STRAIGHT;
        this._arc_height_ratio = 0;
        this._dash = [];
        this._dash_gap_color = null;
        this._dash_gap_opacity = 1;
        this._outline_width = 0;
        this._outline_color = GeoMath.createVector3( [ 0, 0, 0 ] );
        this._line_outline_valid = false;
    }

    /** @internal */
    protected createProducer(): { producer: AbstractLineEntity.PrimitiveProducer | AbstractLineEntity.FlakePrimitiveProducer, is_flake_mode: boolean }
    {
        const is_flake_mode = this.altitude_mode === AltitudeMode.CLAMP;
        const producer = ( is_flake_mode ? new AbstractLineEntity.FlakePrimitiveProducer( this ) :
                           new AbstractLineEntity.PrimitiveProducer( this )
        );
        // producer.onChangeBoundary();
        return { producer, is_flake_mode };
    }



    /** @internal */
    override getPrimitiveProducer()
    {
        const is_primitive = this.altitude_mode !== AltitudeMode.CLAMP;
        return  is_primitive ? this._producer as AbstractLineEntity.PrimitiveProducer : undefined;
    }


    /** @internal */
    override getFlakePrimitiveProducer()
    {
        const is_flake_mode = this.altitude_mode === AltitudeMode.CLAMP;
        return is_flake_mode ? this._producer as AbstractLineEntity.FlakePrimitiveProducer : undefined;
    }


    override get render_type(): Entity.RenderType
    {
        let render_type = this._render_type;

        //未対応(通常線の押し出し)
        if ( this.altitude_mode !== AltitudeMode.CLAMP ) {
            render_type = Entity.RenderType.NORMAL;
        };
        return render_type;
    }

    setExtrudedHeight( extrude: number )
    {
        if ( !Object.is( this._extrude, extrude ) ) {
            this._extrude = extrude;
            this._producer.onChangePoints();
            this._producer.onChangeProperty();
        }
    }

    getExtrudedHeight()
    {
        return this._extrude;
    }

    override setRenderType( render_type: Entity.RenderType ): void
    {
        if( this._render_type !== render_type ){
            this._render_type = render_type;
            this._producer.onChangePoints();
            this._producer.onChangeProperty();
        }
    }

    override setBakeTarget( bake_target: Entity.BakeTarget ): void
    {
        if ( this._bake_target !== bake_target ) {
            this._bake_target = bake_target;
            this._producer.onChangeProperty();
        }
    }

    get start_arrow():boolean { return this._start_arrow; }

    get end_arrow():boolean { return this._end_arrow; }

    /**
     * 始点に矢印を付けるかを設定。
     *
     * 矢印は高度モードが {@link mapray.AltitudeMode.CLAMP | CLAMP} で描画方法が {@link mapray.Entity.RenderType.BAKE | BAKE} の線にだけ描く。
     *
     * @param arrow  矢印を付けるとき true
     */
    setStartArrow( arrow: boolean ): void
    {
        if ( this._start_arrow !== arrow ) {
            this._start_arrow = arrow;
            this._producer.onChangeProperty();
        }
    }

    /**
     * 終点に矢印を付けるかを設定。
     *
     * 矢印は高度モードが {@link mapray.AltitudeMode.CLAMP | CLAMP} で描画方法が {@link mapray.Entity.RenderType.BAKE | BAKE} の線にだけ描く。
     *
     * @param arrow  矢印を付けるとき true
     */
    setEndArrow( arrow: boolean ): void
    {
        if ( this._end_arrow !== arrow ) {
            this._end_arrow = arrow;
            this._producer.onChangeProperty();
        }
    }


    /**
     */
    override onChangeAltitudeMode( _prev_mode: AltitudeMode )
    {
        const { producer, is_flake_mode } = this.createProducer();
        this._producer = producer;
        this._is_flake_mode = is_flake_mode;
     }


    /**
     * 線の太さを取得
     * @internal
     */
    getLineWidth(): number
    {
        return this._width;
    }


    /**
     * 線の太さを設定
     *
     * @param width  線の太さ (画素単位)
     */
    setLineWidth( width: number )
    {
        if ( !Object.is( this._width, width ) ) {
            this._width = width;
            this._producer.onChangeProperty();
        }
    }


    /**
     * 基本色を取得
     * @internal
     */
    getColor(): Vector3
    {
        return this._color;
    }


    /**
     * 基本色を設定
     *
     * @param color  基本色
     */
    setColor( color: Vector3 )
    {
        if ( !sameColor( this._color, color ) ) {
            GeoMath.copyVector3( color, this._color );
            this._producer.onChangeProperty();
        }
    }


    /**
     * 不透明度を設定
     *
     * @param opacity  不透明度
     */
    setOpacity( opacity: number )
    {
        if ( !Object.is( this._opacity, opacity ) ) {
            this._opacity = opacity;
            this._producer.onChangeProperty();
        }
    }


    /**
     * 頂点の間を結ぶ線の種類
     *
     * @see {@link AbstractLineEntity.setArcType}
     * @readonly
     */
    get arc_type(): Entity.ArcType
    {
        return this._arc_type;
    }


    /**
     * 頂点の間を結ぶ線の種類を設定する。
     *
     * 各値の意味は {@link mapray.Entity.ArcType} を参照。
     *
     * @remarks
     * 曲線は折れ線で近似して描く。近似の細かさや方法は将来のバージョンで変わることがあり、そのときは描画結果も変わりうる。
     *
     * @see {@link AbstractLineEntity.setArcHeightRatio}
     *
     * @param value  線の種類。{@link mapray.Entity.ArcType} の値
     *
     * @throws RangeError  `value` が {@link mapray.Entity.ArcType} の値でない場合 (線の種類は変わらない)
     *
     * @defaultValue {@link mapray.Entity.ArcType.STRAIGHT | STRAIGHT}
     */
    setArcType( value: Entity.ArcType ): void
    {
        if ( !(Object.values( Entity.ArcType ) as unknown[]).includes( value ) ) {
            throw new RangeError( "arc_type must be an ArcType: " + describeValue( value ) );
        }
        if ( this._arc_type !== value ) {
            this._arc_type = value;
            this._producer.onChangePoints();
            // CLAMP の矢印の長さの比は線の全長から求めるので、全長が変わったことを伝える
            this._producer.onChangeProperty();
        }
    }


    /**
     * 頂点の間の線を弧の形に持ち上げる量の倍率 (0 以上)
     *
     * @see {@link AbstractLineEntity.setArcHeightRatio}
     * @readonly
     */
    get arc_height_ratio(): number
    {
        return this._arc_height_ratio;
    }


    /**
     * 頂点の間の線を弧の形に持ち上げる量の倍率を設定する。
     *
     * 隣り合う頂点の間 (区間) ごとに、{@link AbstractLineEntity.arc_type | arc_type} の線を弧の形に持ち上げる。
     * value は区間の長さに対する倍率で、区間の中央が区間の長さ × value / 2 だけ持ち上がる。
     *
     * - 高度モードが {@link mapray.AltitudeMode.RELATIVE | RELATIVE} のときは、両端の頂点を地表からの高さに置き、その 2 点を結ぶ線を持ち上げる。弧の途中の高さは真下の地表に沿わない。
     * - 高度モードが {@link mapray.AltitudeMode.CLAMP | CLAMP} のときは持ち上げない。
     *
     * @remarks
     * 弧は折れ線で近似して描く。近似の細かさや方法は将来のバージョンで変わることがあり、そのときは描画結果も変わりうる。
     *
     * @param value  持ち上げる量の倍率。0 以上
     *
     * @defaultValue 0
     */
    setArcHeightRatio( value: number ): void
    {
        const prev = this._arc_height_ratio;
        if ( Object.is( prev, value ) ) {
            return;
        }
        this._arc_height_ratio = value;
        // CLAMP の線は持ち上げないので、作り直すのは持ち上げを無視したことのログが変わりうるときだけ
        if ( this.altitude_mode !== AltitudeMode.CLAMP || ( prev > 0 ) !== ( value > 0 ) ) {
            this._producer.onChangePoints();
        }
    }


    /**
     * 破線の模様
     *
     * {@link AbstractLineEntity.setDash | setDash} で設定した配列。
     *
     * @see {@link AbstractLineEntity.setDash}
     * @readonly
     */
    get dash(): readonly number[]
    {
        return this._dash;
    }


    /**
     * 破線の模様を設定する。
     *
     * 模様は、描く長さと隙間の長さを交互に並べた配列で表す。
     * 例えば [ 12, 3, 2, 3 ] は、12 描いて 3 空け、2 描いて 3 空けることを繰り返す。
     * 奇数個の配列は 2 回繰り返して偶数個にする。空の配列は実線である。
     *
     * 要素は 16 個まで。描けない配列は実線で描く。
     *
     * ピックでは隙間も線の一部として扱う。
     *
     * @see {@link AbstractLineEntity.setDashGapColor}
     *
     * @param array  描く長さと隙間の長さを交互に並べた配列
     *
     * @defaultValue []
     */
    setDash( array: readonly number[] ): void
    {
        const prev = this._dash;
        if ( prev.length === array.length && prev.every( ( v, i ) => Object.is( v, array[i] ) ) ) {
            return;
        }
        const dash = Array.from( array );
        this._dash = dash;
        this._dash_properties = undefined;
        if ( isDashedPattern( prev ) !== isDashedPattern( dash ) || isValidDash( prev ) !== isValidDash( dash ) ) {
            // 破線の頂点属性を足す・除くため、また描けない配列のログの印を描画時に付ける・消すために、メッシュを作り直す
            this._producer.onChangePoints();
        }
        this._producer.onChangeProperty();
    }


    /**
     * 破線の隙間の色
     *
     * @see {@link AbstractLineEntity.setDashGapColor}
     * @readonly
     */
    get dash_gap_color(): Readonly<Vector3> | null
    {
        return this._dash_gap_color;
    }


    /**
     * 破線の隙間を塗る色を設定する。
     *
     * null のときは隙間を描かない。ただし縁取りがあるときは、隙間は縁取りの色で塗る。
     *
     * @see {@link AbstractLineEntity.setDashGapOpacity}
     *
     * @param color  隙間の色、または null
     *
     * @defaultValue null
     */
    setDashGapColor( color: Vector3 | null ): void
    {
        if ( sameColor( this._dash_gap_color, color ) ) {
            return;
        }
        this._dash_gap_color = color && GeoMath.createVector3( color );
        this._dash_properties = undefined;
        this._producer.onChangeProperty();
    }


    /**
     * 破線の隙間の不透明度 (0〜1)
     *
     * @see {@link AbstractLineEntity.setDashGapOpacity}
     * @readonly
     */
    get dash_gap_opacity(): number
    {
        return this._dash_gap_opacity;
    }


    /**
     * 破線の隙間の不透明度を設定する。
     *
     * 隙間は {@link AbstractLineEntity.setOpacity | setOpacity} の不透明度にこの値を掛けた不透明度で、
     * {@link AbstractLineEntity.setDashGapColor | setDashGapColor} の色で塗る。
     *
     * @param opacity  隙間の不透明度 (0〜1)
     *
     * @defaultValue 1
     */
    setDashGapOpacity( opacity: number ): void
    {
        if ( !Object.is( this._dash_gap_opacity, opacity ) ) {
            this._dash_gap_opacity = opacity;
            this._dash_properties = undefined;
            this._producer.onChangeProperty();
        }
    }


    /**
     * 破線などの線の装飾を描く線の種類か
     * @internal
     */
    protected supportsLineStyles(): boolean
    {
        return false;
    }


    /**
     * 描けない矢印を、端ごとに 1 回だけログに出す
     * @internal
     */
    logUnsupportedArrows(): void
    {
        const unsupported = this.supportsLineStyles() && this.render_type !== Entity.RenderType.BAKE;
        this._logUnsupportedArrow( unsupported && this._start_arrow, START_ARROW_FEATURE, START_ARROW_SUBJECT );
        this._logUnsupportedArrow( unsupported && this._end_arrow, END_ARROW_FEATURE, END_ARROW_SUBJECT );
    }


    private _logUnsupportedArrow( unsupported: boolean, feature: string, subject: string ): void
    {
        if ( !unsupported ) {
            this.__clearRenderValueLog( subject );
        }
        else if ( !this.__hasRenderValueLog( subject ) ) {
            this.__logRenderValueOnce( feature, subject, LogLevel.WARNING, LogCode.UNSUPPORTED_FEATURE, subject + UNSUPPORTED_ARROW_MESSAGE );
        }
    }


    /**
     * 破線で描くか
     * @internal
     */
    isDashed(): boolean
    {
        if ( !this.supportsLineStyles() ) {
            return false;
        }
        const dash = this._dash;
        if ( isValidDash( dash ) ) {
            this.__clearRenderValueLog( DASH_SUBJECT );
            return dash.length > 0;
        }
        // 描くたびに呼ばれることがあるので、ログに出すときだけ文を作る
        if ( !this.__hasRenderValueLog( DASH_SUBJECT ) ) {
            this.__logRenderValueOnce( DASH_FEATURE, DASH_SUBJECT, LogLevel.WARNING, LogCode.INVALID_VALUE,
                DASH_SUBJECT + " is [" + dash.join( ", " ) + "], which rendering cannot draw; a solid line is drawn instead" );
        }
        return false;
    }


    /**
     * 描画用の破線のプロパティ
     * @internal
     */
    getDashProperties(): DashProperties
    {
        if ( this._dash_properties === undefined ) {
            const dash = normalizeDash( this._dash );
            this._dash_properties = {
                dash_ends:        dashEnds( dash ),
                dash_cycle:       dashCycle( dash ),
                dash_count:       dash.length,
                dash_gap_color:   this._dash_gap_color,
                dash_gap_opacity: this._dash_gap_opacity,
            };
        }
        return this._dash_properties;
    }


    /**
     * 縁取りの色
     *
     * @see {@link AbstractLineEntity.setOutlineColor}
     * @readonly
     */
    get outline_color(): Readonly<Vector3>
    {
        return this._outline_color;
    }


    /**
     * 縁取りの色を設定する。
     *
     * 縁取りは {@link AbstractLineEntity.setOpacity | setOpacity} の不透明度で描く。
     *
     * @see {@link AbstractLineEntity.setOutlineWidth}
     *
     * @param color  縁取りの色
     *
     * @defaultValue [0, 0, 0]
     */
    setOutlineColor( color: Vector3 ): void
    {
        if ( sameColor( this._outline_color, color ) ) {
            return;
        }
        this._outline_color = GeoMath.createVector3( color );
        this._line_outline_valid = false;
        this._producer.onChangeProperty();
    }


    /**
     * 縁取りの幅 (画素単位、0 以上)
     *
     * @see {@link AbstractLineEntity.setOutlineWidth}
     * @readonly
     */
    get outline_width(): number
    {
        return this._outline_width;
    }


    /**
     * 縁取りの幅を設定する。
     *
     * 線の両側の外に、width の幅の縁取りを {@link AbstractLineEntity.setOutlineColor | setOutlineColor} の色で描く。
     * 線全体の見た目の太さは、{@link AbstractLineEntity.setLineWidth | setLineWidth} の太さに 2 × width を足した太さになる。
     * 0 のときは縁取りを描かない。
     *
     * 破線の隙間でも縁取りはつながり、{@link AbstractLineEntity.setDashGapColor | 隙間の色}が null のときは、隙間の線の部分も縁取りの色で塗る。
     * ピックでは縁取りも線の一部として扱う。
     *
     * @param width  片側の縁取りの幅 (画素単位、0 以上)
     *
     * @defaultValue 0
     */
    setOutlineWidth( width: number ): void
    {
        if ( !Object.is( this._outline_width, width ) ) {
            this._outline_width = width;
            this._line_outline_valid = false;
            this._producer.onChangeProperty();
        }
    }


    /**
     * 描画用の線の縁取り
     *
     * 縁取りを描かないときは undefined。描けない値はログに出す。
     *
     * @internal
     */
    getLineOutline(): LineOutlineProperties | undefined
    {
        // 破線と同じく、LineMaterial で描く線だけに縁取りを付ける
        if ( !this.supportsLineStyles() ) {
            return undefined;
        }
        this._logLineOutlineValues();
        if ( !this._line_outline_valid ) {
            this._line_outline = normalizeLineOutline( this._outline_width, this._outline_color );
            this._line_outline_valid = true;
        }
        return this._line_outline;
    }


    /**
     * 描けない縁取りの値をログに出す
     */
    private _logLineOutlineValues(): void
    {
        const width = this._outline_width;
        if ( !( width < 0 ) ) {
            this.__guardRenderValue( OUTLINE_WIDTH_FEATURE, OUTLINE_WIDTH_SUBJECT, width, 0 );
        }
        // 描くたびに呼ばれるので、ログに出すときだけ文を作る
        else if ( !this.__hasRenderValueLog( OUTLINE_WIDTH_SUBJECT ) ) {
            this.__logRenderValueOnce( OUTLINE_WIDTH_FEATURE, OUTLINE_WIDTH_SUBJECT, LogLevel.WARNING, LogCode.INVALID_VALUE,
                OUTLINE_WIDTH_SUBJECT + " is " + width + ", which is negative; 0 is used instead" );
        }
    }


    /**
     * @internal
     */
    getPointArray() {
        return this._point_array;
    }


    /**
     * すべての頂点を削除する
     * @experimental
     */
    removeAllPoints() {
        this._num_points = 0;
        // 形状が変化した可能性がある
        this._producer.onChangePoints();
    }


    /**
     * 指定された頂点を削除する
     * @experimental
     * @param index 対象頂点の index。負の値は末尾から数える(-1 が最後の頂点)
     * @throws Error index が範囲外のとき
     */
    removePointAt( index: number ) {
        // 負の値は後ろから数える
        const idx = (index >= 0 ? index : this._num_points + index );

        if ( idx < 0 || idx >= this._num_points ) {
            throw new Error( `index out of bounds: ${index} (${this._num_points})` );
        }

        this._num_points--;

        // 最後の要素でない場合
        if ( idx !== this._num_points ) {
            // それ以外の場合
            let j = idx * 3;
            let k = j + 3;
            for ( let i=idx; i < this._num_points; ++i ) {
                this._point_array[j++] = this._point_array[k++];
                this._point_array[j++] = this._point_array[k++];
                this._point_array[j++] = this._point_array[k++];
            }
        }

        // 形状が変化した可能性がある
        this._producer.onChangePoints();
    }


    /**
     * 指定された頂点座標を返す
     * @experimental
     * @param index 対象頂点の index。負の値は末尾から数える(-1 が最後の頂点)
     * @throws Error index が範囲外のとき
     */
    getPointAt( index: number ): Vector3 | undefined {
        // 負の値は後ろから数える
        const idx = (index >= 0 ? index : this._num_points + index );

        if ( idx < 0 || idx >= this._num_points ) {
            throw new Error( `index out of bounds: ${index} (${this._num_points})` );
        }

        let p = idx * 3;
        return [
            this._point_array[ p++ ],
            this._point_array[ p++ ],
            this._point_array[ p++ ],
        ];
    }


    /**
     * 頂点数
     * @experimental
     */
    get num_points(): number
    {
        return this._num_points;
    }


    /**
     * @internal
     */
    getAttributeArray(): Float64Array | undefined
    {
        return undefined;
    }


    /**
     * 描画する点列を作る
     *
     * points を arc_type・持ち上げ・属性の設定に従って分割する。
     * 頂点の間に点を足さず持ち上げもしないときは、points の緯度を {@link normalizeLatitudes} で収めた点列と属性の配列を返す。
     *
     * @param points  頂点と同じ数の点 [lon_0, lat_0, alt_0, ...] (Degrees, Meters)。頂点そのものか、頂点の高度だけを変えたもの
     *
     * @internal
     */
    createSubdividedLine( points: Float64Array ): SubdividedLine
    {
        const arc_type = this._arc_type;
        const height_ratio = this.getLiftedHeightRatio();
        const lifts = height_ratio !== 0;
        if ( !lifts && ( arc_type === Entity.ArcType.STRAIGHT || !this._usesGranularity() ) ) {
            return {
                points:     normalizeLatitudes( points, this._num_points ),
                num_points: this._num_points,
                attributes: this.getAttributeArray(),
            };
        }
        const lift: ArcLift | undefined = lifts ? { height_ratio } : undefined;
        return subdivideLine( points, this._num_points, this.getAttributeArray(),
            arc_type, GRANULARITY, lift );
    }


    /**
     * GRANULARITY の間隔で頂点の間に点を足すか
     */
    private _usesGranularity(): boolean
    {
        // CLAMP はメルカトル図法の地図上の直線で結ぶので、その直線がそのまま等角航路になる。
        // 経度の差は LineAreaManager が線分ごとに 180° 以下の側へ畳むので、STRAIGHT と同じ線になる
        return this._arc_type !== Entity.ArcType.STRAIGHT &&
               !( this.altitude_mode === AltitudeMode.CLAMP && this._arc_type === Entity.ArcType.RHUMB );
    }


    /**
     * 頂点の間の線を弧の形に持ち上げる量の倍率。持ち上げないときは 0
     *
     * @internal
     */
    getLiftedHeightRatio(): number
    {
        const ratio = this._arc_height_ratio;
        if ( this.altitude_mode === AltitudeMode.CLAMP ) {
            if ( ratio > 0 ) {
                if ( !this.__hasRenderValueLog( CLAMP_ARC_HEIGHT_RATIO_SUBJECT ) ) {
                    this.__logRenderValueOnce( ARC_HEIGHT_RATIO_FEATURE, CLAMP_ARC_HEIGHT_RATIO_SUBJECT, LogLevel.WARNING, LogCode.UNSUPPORTED_FEATURE,
                        ARC_HEIGHT_RATIO_SUBJECT + " is " + ratio + ", but lines with AltitudeMode.CLAMP cannot be lifted; drawn without the lift" );
                }
            }
            else {
                this.__clearRenderValueLog( CLAMP_ARC_HEIGHT_RATIO_SUBJECT );
            }
            return 0;
        }
        this.__clearRenderValueLog( CLAMP_ARC_HEIGHT_RATIO_SUBJECT );
        if ( ratio < 0 ) {
            this.__logRenderValueOnce( ARC_HEIGHT_RATIO_FEATURE, ARC_HEIGHT_RATIO_SUBJECT, LogLevel.WARNING, LogCode.INVALID_VALUE,
                ARC_HEIGHT_RATIO_SUBJECT + " is " + ratio + ", which is negative; 0 is used instead" );
            return 0;
        }
        return this.__guardRenderValue( ARC_HEIGHT_RATIO_FEATURE, ARC_HEIGHT_RATIO_SUBJECT, ratio, 0 );
    }


    /**
     * すべての頂点のバウンディングを算出
     *
     * @return バウンディング情報を持ったGeoRegion
     */
    override getBounds(): GeoRegion
    {
        const line = this.createSubdividedLine( this._point_array );
        const region = new GeoRegion();
        region.addPointsAsArray( line.points, 0, line.num_points * 3 );
        return region;
    }


    /**
     * 専用マテリアルを取得
     * @internal
     */
    protected abstract getLineMaterial( render_target: RenderStage.RenderTarget ): EntityMaterial;

}



namespace AbstractLineEntity {


export interface Option extends Entity.Option {
    /** @internal */
    attribute_info?: AttributeInfo[];
}


/** @internal */
export interface AttributeInfo {
    name: string;
    size: number;
}


export interface Json extends Entity.Json {
    color: Vector3;

    opacity: number;

    line_width: number;
}


/**
 * MarkerLineEntity の PrimitiveProducer
 *
 * @internal
 */
export class PrimitiveProducer extends Entity.PrimitiveProducer {

    protected _transform: Matrix;

    protected _pivot: Vector3;

    protected _bbox: [ Vector3, Vector3 ];

    protected _properties: {
        width: number;
        color: Vector3;
        opacity: number;
        lower_length?: number;
        upper_length?: number;
        dash?: DashProperties;
        outline?: LineOutlineProperties;
    };

    protected _geom_dirty: boolean;

    protected _primitive!: Primitive;

    protected _pickPrimitive!: Primitive;

    protected _primitives!: Primitive[];

    protected _pickPrimitives!: Primitive[];

    /**
     * 縁取りの帯を描いてから芯を描く 2 パスのプリミティブ
     */
    private _twoPassPrimitives!: Primitive[];

    /** {@link PrimitiveProducer._getBaseLine} のキャッシュ */
    private _base_line?: BaseLine;

    /** メッシュが破線の頂点属性を持つか */
    private _mesh_dashed: boolean;


    /**
     * @param entity
     */
    constructor( entity: AbstractLineEntity )
    {
        super( entity );

        // プリミティブの要素
        this._transform = GeoMath.setIdentity( GeoMath.createMatrix() );
        this._pivot     = GeoMath.createVector3();
        this._bbox      = [GeoMath.createVector3(),
                            GeoMath.createVector3()];

        this._properties = {
            width:   1.0,
            color:   GeoMath.createVector3f(),
            opacity: 1.0,
        };

        this._setPrimitives();

        this._geom_dirty = true;
        this._mesh_dashed = false;
    }


    getEntity(): AbstractLineEntity
    {
        return super.getEntity() as AbstractLineEntity;
    }


    /**
     * 標高を足す前の点列
     *
     * 高度は線の高度モードのまま (RELATIVE では地面からの高さ) である。持ち上げた RELATIVE の線は頂点の列で、絶対高度にしてから分割する。それ以外の線は描画する点列。
     */
    private _getBaseLine(): BaseLine
    {
        if ( this._base_line === undefined ) {
            const entity = this.getEntity();
            // 分割した点ごとに標高を足すと地形の凹凸が弧に写るので、持ち上げた弧は頂点の標高を結んだ上に置く
            const subdivides_absolute = entity.altitude_mode === AltitudeMode.RELATIVE && entity.getLiftedHeightRatio() !== 0;
            this._base_line = {
                line: subdivides_absolute
                    ? { points: entity.getPointArray(), num_points: entity.num_points }
                    : entity.createSubdividedLine( entity.getPointArray() ),
                subdivides_absolute,
            };
        }
        return this._base_line;
    }


    /**
     */
    override createRegions()
    {
        const region = new EntityRegion();
        const { line } = this._getBaseLine();

        region.addPoints( line.points, 0, 3, line.num_points );

        return [region];
    }


    /**
     */
    override onChangeElevation( _regions: EntityRegion[] )
    {
        this._geom_dirty = true;
    }


    /**
     */
    override getPrimitives( stage: RenderStage ): Primitive[]
    {
        if ( this.getEntity().num_points < 2 ) {
            // 2頂点未満は表示しない
            return [];
        }
        else {
            this._updatePrimitive();
            if ( stage.getRenderTarget() !== RenderStage.RenderTarget.SCENE ) {
                return this._pickPrimitives;
            }
            return this._drawsInTwoPasses( stage ) ? this._twoPassPrimitives : this._primitives;
        }
    }


    /**
     * 縁取りの帯と芯を 2 パスに分けて描くか
     *
     * 深度を書かずに描く半透明の線は、描く順で折れ目の重なりの上下が決まるので、帯をすべて描いてから芯を描く。
     * 不透明な線は深度テストで上下が決まるので分けない。
     * 半透明の判定は、プリミティブを振り分ける Scene と同じく、更新したプロパティから求める。
     */
    private _drawsInTwoPasses( stage: RenderStage ): boolean
    {
        return this._properties.outline !== undefined && !this.getEntity().anchor_mode && this._primitive.isTranslucent( stage );
    }


    /**
     * プリミティブを生成します。
     */
    private createPrimitives() {
        const entity = this.getEntity();
        // プリミティブ
        // @ts-ignore
        const      material = entity.getLineMaterial( RenderStage.RenderTarget.SCENE );
        const     primitive = new Primitive( entity.scene.glenv, null, material, this._transform );
        primitive.pivot      = this._pivot;
        primitive.bbox       = this._bbox;
        primitive.properties = this._properties;

        // @ts-ignore
        const pick_material = entity.getLineMaterial( RenderStage.RenderTarget.RID );
        const pickPrimitive = new Primitive( entity.scene.glenv, null, pick_material, this._transform );
        pickPrimitive.pivot      = this._pivot;
        pickPrimitive.bbox       = this._bbox;
        pickPrimitive.properties = this._properties;

        const createPassPrimitive = ( line_pass: number ) => {
            const pass_primitive = new Primitive( entity.scene.glenv, null, material, this._transform );
            pass_primitive.pivot      = this._pivot;
            pass_primitive.bbox       = this._bbox;
            pass_primitive.properties = createPassProperties( this._properties, line_pass );
            return pass_primitive;
        };

        return {
            primitives: [primitive],
            pickPrimitives: [pickPrimitive],
            twoPassPrimitives: [ createPassPrimitive( LINE_PASS_BAND ), createPassPrimitive( LINE_PASS_CORE ) ],
        };
    }


    private _setPrimitives(): void
    {
        const { primitives, pickPrimitives, twoPassPrimitives } = this.createPrimitives();
        this._primitive = primitives[0];
        this._pickPrimitive = pickPrimitives[0];
        this._primitives = primitives;
        this._pickPrimitives = pickPrimitives;
        this._twoPassPrimitives = twoPassPrimitives;
    }


    /**
     * 頂点が変更されたことを通知
     */
    onChangePoints()
    {
        this._base_line = undefined;
        this.needToCreateRegions();
        this._geom_dirty = true;
    }


    /**
     * プロパティが変更されたことを通知
     */
    onChangeProperty()
    {
    }


    /**
     * プリミティブの更新
     *
     * 条件: this._num_points >= 2
     *
     * 入力:
     * - this._geom_dirty
     * - this._getAbsoluteLine()
     * - this.entity._width
     * - this.entity._color
     * - this.entity._opacity
     * 出力:
     * - this._transform
     * - this._pivot
     * - this._bbox
     * - this._properties
     * - this._primitive.mesh
     * - this._geom_dirty
     *
     */
    protected _updatePrimitive()
    {
        if ( !this._geom_dirty ) {
            // メッシュは更新する必要がない
            this._updateProperties();
            return;
        }

        const entity = this.getEntity();
        const line   = this._getAbsoluteLine();

        // GeoPoint 平坦化配列を GOCS 平坦化配列に変換
        const  num_points = line.num_points;
        const gocs_buffer = GeoPoint.toGocsArray( line.points, num_points,
                                                  new Float64Array( num_points * 3 ) );

        // プリミティブの更新
        //   primitive.transform
        //   primitive.pivot
        //   primitive.bbox
        this._updateTransformPivotBBox( gocs_buffer, num_points );

        const attribute_info = entity.attribute_info;
        const attribute_array = line.attributes;
        const is_dashed = entity.isDashed();

        // メッシュ生成
        const mesh_data = {
            vtype: [
                { name: "a_position",  size: 3 },
                { name: "a_direction", size: 3 },
                { name: "a_up",        size: 3 },
                { name: "a_where",     size: 2 }
            ],
            vertices: this._createVertices( gocs_buffer, num_points, attribute_info, attribute_array, is_dashed ),
            indices:  this._createIndices( num_points )
        };

        for ( const info of entity.attribute_info ) {
            mesh_data.vtype.push( info );
        }

        if ( is_dashed ) {
            mesh_data.vtype.push( ...DASH_VTYPE );
        }
        this._mesh_dashed = is_dashed;

        const mesh = new Mesh( entity.scene.glenv, mesh_data );

        // メッシュ設定
        //   primitive.mesh
        // すべてのプリミティブが同じメッシュを共有する
        const old_mesh = this._primitive.mesh;
        if ( old_mesh ) {
            old_mesh.dispose();
        }
        for ( const primitive of [ ...this._primitives, ...this._twoPassPrimitives, ...this._pickPrimitives ] ) {
            primitive.mesh = mesh;
        }

        // 更新終了
        this._geom_dirty = false;

        // 破線のプロパティはメッシュが破線の頂点属性を持つかで決まる
        this._updateProperties();
    }


    /**
     * @summary プロパティを更新
     *
     * @desc
     * <pre>
     * 入力:
     *   this.entity._width
     *   this.entity._color
     *   this.entity._opacity
     *   this.entity._lower_length
     *   this.entity._upper_length
     * 出力:
     *   this._properties
     * </pre>
     *
     * @private
     */
    protected _updateProperties()
    {
        const entity = this.getEntity();
        const props  = this._properties;

        props.width = entity.getLineWidth();
        GeoMath.copyVector3( entity.getColor(), props.color );
        // @ts-ignore
        props.opacity = entity._opacity;
        props.dash = ( this._mesh_dashed && entity.isDashed() ) ? entity.getDashProperties() : undefined;
        props.outline = entity.getLineOutline();
        entity.logUnsupportedArrows();
    }


    /**
     * 描画する点列を絶対高度で作る
     */
    private _getAbsoluteLine(): SubdividedLine
    {
        const { line, subdivides_absolute } = this._getBaseLine();
        const points = this._getFlatGeoPoints_with_Absolute();
        if ( subdivides_absolute ) {
            return this.getEntity().createSubdividedLine( points );
        }
        return { points, num_points: line.num_points, attributes: line.attributes };
    }


    /**
     * GeoPoint 平坦化配列を取得 (絶対高度)
     *
     * {@link PrimitiveProducer._getBaseLine} の点列を絶対高度にする。
     *
     * @return GeoPoint 平坦化配列
     */
    protected _getFlatGeoPoints_with_Absolute(): Float64Array
    {
        const entity      = this.getEntity();
        const { line }    = this._getBaseLine();
        const point_array = line.points;
        const num_points  = line.num_points;

        let abs_buffer = null;

        switch ( entity.altitude_mode ) {
        case AltitudeMode.RELATIVE: {
            abs_buffer = new Float64Array( num_points * 3 );
            // abs_buffer[] の高度要素に現在の標高を設定
            entity.scene.viewer.getElevations( num_points, point_array, 0, 3, abs_buffer, 2, 3 );
            // abs_buffer[] に経度要素と緯度要素を設定し、高度要素に絶対高度を設定
            let p = 0;
            for ( let i = 0; i < num_points; i++ ) {
                abs_buffer[p]  = point_array[p++];  // 経度
                abs_buffer[p]  = point_array[p++];  // 緯度
                abs_buffer[p] += point_array[p++];  // 絶対高度
            }
            break;
        }

        default: // AltitudeMode.ABSOLUTE
            abs_buffer = point_array;
            break;
        }

        return abs_buffer;
    }


    /**
     * プリミティブの更新
     *
     * 出力:
     * - this._transform
     * - this._pivot
     * - this._bbox
     *
     * @param gocs_buffer  入力頂点配列 (GOCS)
     * @param num_points   入力頂点数
     */
    protected _updateTransformPivotBBox( gocs_buffer: Float64Array, num_points: number )
    {
        // モデル座標系の原点 (GOCS)
        var ox = gocs_buffer[0];
        var oy = gocs_buffer[1];
        var oz = gocs_buffer[2];

        // 変換行列の更新
        var transform = this._transform;
        transform[12] = ox;
        transform[13] = oy;
        transform[14] = oz;

        // 統計
        var xsum = 0;
        var ysum = 0;
        var zsum = 0;

        var xmin = Number.MAX_VALUE;
        var ymin = Number.MAX_VALUE;
        var zmin = Number.MAX_VALUE;

        var xmax = -Number.MAX_VALUE;
        var ymax = -Number.MAX_VALUE;
        var zmax = -Number.MAX_VALUE;

        for ( var i = 0; i < num_points; ++i ) {
            var b = 3 * i;
            var x = gocs_buffer[b]     - ox;
            var y = gocs_buffer[b + 1] - oy;
            var z = gocs_buffer[b + 2] - oz;

            xsum += x;
            ysum += y;
            zsum += z;

            if ( x < xmin ) { xmin = x; }
            if ( y < ymin ) { ymin = y; }
            if ( z < zmin ) { zmin = z; }

            if ( x > xmax ) { xmax = x; }
            if ( y > ymax ) { ymax = y; }
            if ( z > zmax ) { zmax = z; }
        }

        // 中心点
        var pivot = this._pivot;
        pivot[0] = xsum / num_points;
        pivot[1] = ysum / num_points;
        pivot[2] = zsum / num_points;

        // 境界箱
        var bbox  = this._bbox;
        var bmin = bbox[0];
        var bmax = bbox[1];
        bmin[0] = xmin;
        bmin[1] = ymin;
        bmin[2] = zmin;
        bmax[0] = xmax;
        bmax[1] = ymax;
        bmax[2] = zmax;
    }


    /**
     * @summary 頂点配列の生成
     *
     * @param  {Float64Array} gocs_buffer  入力頂点配列 (GOCS)
     * @param  {number}       num_points   入力頂点数
     * @return {Float32Array}              Mesh 用の頂点配列
     *
     * @protected
     */
    _createVertices( gocs_buffer: Float64Array, num_points: number, attributeInfo: AttributeInfo[], attribute_array?: Float64Array, is_dashed = false )
    {
        // 頂点の距離を追加するか
        const add_length = (attribute_array !== undefined);
        const dash_offset = 11 + (add_length ? 2 : 0);
        const stride = dash_offset + (is_dashed ? DASH_VERTEX_SIZE : 0);

        // モデル座標系の原点 (GOCS)
        const ox = gocs_buffer[0];
        const oy = gocs_buffer[1];
        const oz = gocs_buffer[2];

        const num_segments = num_points - 1;
        const num_vertices = 4 * num_segments;
        const vertices     = new Float32Array( stride * num_vertices );
        const geo_point    = new GeoPoint();
        const upward_vec    = GeoMath.createVector3();

        for ( let i = 0; i < num_segments; ++i ) {
            const  b = 3 * i;
            const sx = gocs_buffer[b]     - ox;
            const sy = gocs_buffer[b + 1] - oy;
            const sz = gocs_buffer[b + 2] - oz;
            const ex = gocs_buffer[b + 3] - ox;
            const ey = gocs_buffer[b + 4] - oy;
            const ez = gocs_buffer[b + 5] - oz;
            const dx = gocs_buffer[b + 3] - gocs_buffer[b];
            const dy = gocs_buffer[b + 4] - gocs_buffer[b + 1];
            const dz = gocs_buffer[b + 5] - gocs_buffer[b + 2];
            const  v = stride * 4 * i;
            geo_point.setFromGocs([
                    gocs_buffer[b],
                    gocs_buffer[b + 1],
                    gocs_buffer[b + 2],
            ]);
            geo_point.getUpwardVector( upward_vec );

            // 始左、始右、終左、終右のループ
            for ( let j = 0; j < 4; ++j ) {
                const start = j < 2;
                const idx = v + j * stride;

                vertices[idx]      = start ? sx : ex;  // a_position.x
                vertices[idx +  1] = start ? sy : ey;  // a_position.y
                vertices[idx +  2] = start ? sz : ez;  // a_position.z
                vertices[idx +  3] = dx;  // a_direction.x
                vertices[idx +  4] = dy;  // a_direction.y
                vertices[idx +  5] = dz;  // a_direction.z
                vertices[idx +  6] = upward_vec[0];  // a_up.x
                vertices[idx +  7] = upward_vec[1];  // a_up.y
                vertices[idx +  8] = upward_vec[2];  // a_up.z

                switch ( j ) {
                    case 0:
                        vertices[idx +  9] = -1;  // a_where.x
                        vertices[idx + 10] =  1;  // a_where.y
                        break;
                    case 1:
                        vertices[idx +  9] = -1;  // a_where.x
                        vertices[idx + 10] = -1;  // a_where.y
                        break;
                    case 2:
                        vertices[idx +  9] =  1;  // a_where.x
                        vertices[idx + 10] =  1;  // a_where.y
                        break;
                    case 3:
                        vertices[idx +  9] =  1;  // a_where.x
                        vertices[idx + 10] = -1;  // a_where.y
                        break;
                }

                if ( add_length ) {
                    vertices[idx + 11] = attribute_array[i];      // a_length.x
                    vertices[idx + 12] = attribute_array[i + 1];  // a_length.y
                }

                if ( is_dashed ) {
                    writeDashAttributes( vertices, idx + dash_offset, gocs_buffer, i, ox, oy, oz, start ? 0 : 1 );
                }
            }
        }
        return vertices;
    }


    /**
     * @summary 頂点インデックスの生成
     *
     * @desc
     * <pre>
     * 条件: num_points >= 2
     * </pre>
     *
     * @param  num_points  描画する点の数
     * @return {Uint32Array}  インデックス配列
     *
     * @protected
     */
    _createIndices( num_points: number )
    {
        const num_segments = num_points - 1;
        const num_indices = 6 * num_segments;
        const indices     = new Uint32Array( num_indices );

        for ( let i = 0; i < num_segments; ++i ) {
            const base_d = 6 * i;
            const base_s = 4 * i;
            indices[base_d]     = base_s;
            indices[base_d + 1] = base_s + 1;
            indices[base_d + 2] = base_s + 2;
            indices[base_d + 3] = base_s + 2;
            indices[base_d + 4] = base_s + 1;
            indices[base_d + 5] = base_s + 3;
        }
        return indices;
    }

}


/**
 * @summary MarkerLineEntity の FlakePrimitiveProducer
 *
 * @private
 * @internal
 */
export class FlakePrimitiveProducer extends Entity.FlakePrimitiveProducer {

    private _material_map: Map<RenderStage.RenderTarget, object>;

    private _area_manager: LineAreaManager;

    private _properties?: {};

    private _render_type: Entity.RenderType;

    private _dash_points_valid: boolean;

    /**
     * 破線の周期を収めるピースの端の点列 (GOCS)
     *
     * 高さは 0 (楕円体高) で、DEM やカメラに依らない。
     * 地表断片のメッシュどうしでピースの端が揃い、周期の数と位置が断片の境目で食い違わない。
     */
    private _dash_points: Float64Array;

    /** _dash_points の単位球メルカトル座標 {x, y} と、次の点までの x の差 */
    private _dash_mercator: Float64Array;

    /** 縁取りの帯と芯のパスのプロパティ。基本のプロパティが替わるまで使い回す */
    private _pass_properties?: [ object, object ];

    /**
     * @param entity
     */
    constructor( entity: AbstractLineEntity )
    {
        super( entity );

        this._material_map = new Map<RenderStage.RenderTarget, object>();
        RenderStage.ListOfRenderTarget.forEach(renderTarget => {
                // @ts-ignore
                this._material_map.set( renderTarget, entity.getLineMaterial( renderTarget ) );
        });

        this._properties   = undefined;
        this._area_manager = new LineAreaManager( entity );

        this._render_type = entity.render_type;
        this._dash_points_valid = false;
        this._dash_points = new Float64Array( 0 );
        this._dash_mercator = new Float64Array( 0 );
    }


    getEntity(): AbstractLineEntity
    {
        return super.getEntity() as AbstractLineEntity;
    }


    override getAreaStatus( area: Area ): Entity.AreaStatus
    {
        return this._area_manager.getAreaStatus( area );
    }


    /** @internal */
    override createMesh( area: Area, dpows: number[], sampler_provider: DemSamplerProvider, height_range: FlakeMesh.HeightRange ): Mesh | null
    {
        const entity = this.getEntity();

        const is_extruded = entity.render_type === Entity.RenderType.BAKE;

        const msize = 2 / Math.round( Math.pow( 2, area.z ) );
        let segmen_data_list = this._area_manager.getAreaContent( area );
        // createMesh() は PARTIAL か FULL の領域でしか呼ばれず、線分は領域を覆わないので FULL にもならない
        cfa_assert( segmen_data_list !== Entity.AreaStatus.EMPTY && segmen_data_list !== Entity.AreaStatus.FULL );

        let trim_line_list: TrimLine[] = [];
        for( const data of segmen_data_list ) {
            trim_line_list.push({
                segment_data: data,
                start_trim: false,
                end_trim: false,
            })
        }

        trim_line_list = this._divideXOnFlake( area, msize, dpows[0], trim_line_list, is_extruded );
        trim_line_list = this._divideYOnFlake( area, msize, dpows[1], trim_line_list, is_extruded );

        if ( trim_line_list.length == 0 ) {
            return null;
        }

        let mesh_data;
        if ( is_extruded ) {
            const line_info_list = this.createLineInfoList( trim_line_list );
            if ( line_info_list === null ) return null;

            const cb_data = new LinePrismer( line_info_list, entity, area, sampler_provider, height_range );
            const dash_indices = this._prepareDashIndices( trim_line_list );

            // メッシュ生成
            mesh_data = {
                vtype: [
                    { name: "a_position",  size: 3 },
                    { name: "a_start_center", size: 3},
                    { name: "a_end_center", size: 3},
                    { name: "a_start_normal",  size: 3 },
                    { name: "a_end_normal",  size: 3 },
                    { name: "a_right_normal",  size: 3 },
                    { name: "a_progress", size: 2},
                    { name: "a_line_side",  size: 1 },
                ],
                vertices: this._createVerticesForPrism( area, sampler_provider, cb_data, entity.attribute_info, trim_line_list, dash_indices ),
                indices:  this._createIndicesForPrism( cb_data )
            };

            for ( const info of entity.attribute_info ) {
                if ( info.name === "a_length" ){
                    mesh_data.vtype.push( { name: "a_length", size: 2 }) ;
                }
            }

            if ( dash_indices ) {
                mesh_data.vtype.push( ...PRISM_DASH_VTYPE );
            }
        } else {
            const segments: LineSegment[] = [];
            for(const trim_line of trim_line_list ){
                segments.push(trim_line.segment_data.segment);
            }

            const dash_indices = this._prepareDashIndices( trim_line_list );

            mesh_data = {
                vtype: [
                    { name: "a_position",  size: 3 },
                    { name: "a_direction", size: 3 },
                    { name: "a_up",        size: 3 },
                    { name: "a_where",     size: 2 }
                ],
                vertices: this._createVertices( area, sampler_provider, segments, entity.attribute_info, dash_indices ),
                indices:  this._createIndices( segments.length )
            };

            for ( const info of entity.attribute_info ) {
                mesh_data.vtype.push( info );
            }

            if ( dash_indices ) {
                mesh_data.vtype.push( ...DASH_VTYPE );
            }
        }

        return new Mesh( entity.scene.glenv, mesh_data );
    }


    /**
     * 分割した線分ごとの、破線の周期を収めるピースの番号
     *
     * ピースは細分した線の隣り合う 2 点を結ぶ部分で、通常の描画とベイクで同じものを使う。
     * 破線で描くときは、ピースの端の点列を用意する。
     *
     * @return 破線で描かないときは undefined
     */
    private _prepareDashIndices( trim_line_list: TrimLine[] ): number[] | undefined
    {
        if ( !this.getEntity().isDashed() ) {
            return undefined;
        }
        this._prepareDashPoints();
        return trim_line_list.map( trim_line => trim_line.segment_data.line_number - 1 );
    }


    /**
     */
    override getMaterialAndProperties( stage: RenderStage )
    {
        if ( !this._properties ) {
            const entity = this.getEntity();
            entity.logUnsupportedArrows();
            this._properties = {
                // @ts-ignore
                width:   entity._width,
                // @ts-ignore
                color:   GeoMath.createVector3f( entity._color ),
                // @ts-ignore
                opacity: entity._opacity,

                // 非有限の頂点に接する端では矢印の向きが決まらない
                start_arrow: entity.start_arrow && this._area_manager.is_first_segment_finite,
                end_arrow: entity.end_arrow && this._area_manager.is_last_segment_finite,
                all_distance: this._area_manager.all_length,
                volume: entity.render_type === Entity.RenderType.BAKE,
                render_type: entity.render_type,
                bake_target: entity.bake_target,
                dash: entity.isDashed() ? entity.getDashProperties() : undefined,
                outline: entity.getLineOutline(),
                ground_plane_depth: true,
            };
        }

        return {
            material:   this._material_map.get( stage.getRenderTarget() ),
            properties: this._properties,
        };
    }


    /**
     * 縁取りのある通常描画の線は、縁取りの帯をすべての地表断片で描いてから芯を描く
     *
     * 地表断片の線は深度を書かずに描くので、描く順で折れ目の重なりの上下が決まる。
     */
    override getDrawPassProperties( stage: RenderStage, properties: object ): object[] | undefined
    {
        const outline = ( properties as { outline?: LineOutlineProperties } ).outline;
        if ( stage.getRenderTarget() !== RenderStage.RenderTarget.SCENE ||
             outline === undefined || this.getEntity().anchor_mode ) {
            return undefined;
        }
        let pass_properties = this._pass_properties;
        if ( pass_properties === undefined || Object.getPrototypeOf( pass_properties[0] ) !== properties ) {
            pass_properties = [ createPassProperties( properties, LINE_PASS_BAND ), createPassProperties( properties, LINE_PASS_CORE ) ];
            this._pass_properties = pass_properties;
        }
        return pass_properties;
    }


    /**
     * @summary 頂点が変更されたことを通知
     */
    onChangePoints()
    {
        this._area_manager.notifyForUpdateContent();
        // all_distance と矢印の有無が頂点から決まる
        this._properties = undefined;
        this.notifyForUpdate();
        this._dash_points_valid = false;
        this._dash_points = new Float64Array( 0 );
        this._dash_mercator = new Float64Array( 0 );
    }


    /**
     * 破線の周期を収めるピースの端の点列を、無ければ作る
     */
    private _prepareDashPoints(): void
    {
        if ( this._dash_points_valid ) {
            return;
        }
        const entity = this.getEntity();
        const line = entity.createSubdividedLine( entity.getPointArray() );
        const num_points = line.num_points;
        const geo_points = new Float64Array( 3 * num_points );
        geo_points.set( line.points.subarray( 0, 3 * num_points ) );
        const mercator = new Float64Array( 3 * num_points );
        for ( let i = 0; i < num_points; ++i ) {
            const lon = geo_points[3 * i];
            const lat = geo_points[3 * i + 1];
            // 有限でない頂点の線分は描かないので、その点は NaN にする
            geo_points[3 * i + 2] = ( Number.isFinite( lon ) && Number.isFinite( lat ) ) ? 0 : NaN;
            const x = lon * GeoMath.DEGREE;
            const y = lat * GeoMath.DEGREE;
            mercator[3 * i]     = x;
            mercator[3 * i + 1] = Math.abs( y ) < Math.PI / 2 ? GeoMath.invGudermannian( y ) : NaN;
            mercator[3 * i + 2] = ( i + 1 < num_points ) ? segmentEndMercatorX( lon, geo_points[3 * i + 3] ) - x : NaN;
        }
        this._dash_points = GeoPoint.toGocsArray( geo_points, num_points, new Float64Array( 3 * num_points ) );
        this._dash_mercator = mercator;
        this._dash_points_valid = true;
    }


    /**
     * 単位球メルカトル座標 (vx, vy) の点の、ピース piece の中での位置 (0〜1)
     *
     * ピースの端は _dash_mercator の点 piece と piece + 1。経度の差は LineAreaManager と同じく segmentEndMercatorX で決める。
     */
    private _pieceFraction( vx: number, vy: number, piece: number ): number
    {
        const mercator = this._dash_mercator;
        const x0 = mercator[3 * piece];
        const y0 = mercator[3 * piece + 1];
        const dx = mercator[3 * piece + 2];
        const dy = mercator[3 * piece + 4] - y0;
        // vx は 2π の倍数だけずれていることがある。端点との差は ±π の境目に来うるので、中点との差で 2π の倍数を外す
        const mx = vx - x0 - dx / 2;
        const ux = mx - 2 * Math.PI * Math.round( mx / ( 2 * Math.PI ) ) + dx / 2;
        const f  = ( ux * dx + ( vy - y0 ) * dy ) / ( dx * dx + dy * dy );
        return f >= 0 ? Math.min( f, 1 ) : 0;
    }


    /**
     * @summary プロパティが変更されたことを通知
     */
    onChangeProperty()
    {
        this._properties = undefined;
    }


    private _divideXOnFlake( area: Area, msize: number, dpow: number, in_trim_line_list: TrimLine[], is_extruded: boolean ): TrimLine[]
    {
        const x_min = Math.PI * (area.x * msize - 1);
        const x_max = Math.PI * ((area.x + 1) * msize - 1);

        const  div_x = 1 << dpow;                // 横分割数: 2^dpow
        const step_x = (x_max - x_min) / div_x;  // 横分割間隔

        const trim_line_list: TrimLine[] = [];
        // 垂直グリッド線で分割
        for ( const data of in_trim_line_list ) {
            const [px, py, pl, pp, qx, qy, ql, qp] = data.segment_data.segment;
            const [x0, y0, l0, p0, x1, y1, l1, p1] = (px <= qx) ? [px, py, pl, pp, qx, qy, ql, qp] : [qx, qy, ql, qp, px, py, pl, pp];
            // assert: x0 <= x1

            if ( x1 < x_min || x0 >= x_max ) {
                // 線分の x 座標が area の範囲外
                continue;
            }

            if ( x0 == x1 ) {
                // 垂直線分なので、垂直グリッド線で分割しない
                trim_line_list.push( {
                    segment_data: {
                        segment: [px, py, pl, pp, qx, qy, ql, qp],
                        line_number: data.segment_data.line_number,
                        x_offset: data.segment_data.x_offset,
                    },
                    start_trim: data.start_trim,
                    end_trim: data.end_trim,
                })
                continue;
            }

            // 左端でトリミング
            let left_trim = false;
            let tx0 = x0;
            let ty0 = y0;
            let tl0 = l0;
            let tp0 = p0;

            if ( x0 <= x_min ) {
                left_trim = true;
                const mu1 = (x_min - x0) / (x1 - x0);
                const mu0 = 1 - mu1;
                tx0 = x_min;
                ty0 = mu0*y0 + mu1*y1;  // 左端線と線分の交点の y 座標
                tl0 = mu0*l0 + mu1*l1;
                tp0 = mu0*p0 + mu1*p1;
            }


            // 右端でトリミング
            let right_trim = false;
            let tx1 = x1;
            let ty1 = y1;
            let tl1 = l1;
            let tp1 = p1;
            if ( x1 > x_max ) {
                right_trim = true;
                const mu1 = (x_max - x0) / (x1 - x0);
                const mu0 = 1 - mu1;
                tx1 = x_max;
                ty1 = mu0*y0 + mu1*y1;  // 右端線と線分の交点の y 座標
                tl1 = mu0*l0 + mu1*l1;
                tp1 = mu0*p0 + mu1*p1;
            }


            if ( !is_extruded ) {

                // グリッド線の範囲
                const i_min = Math.max( Math.ceil(  (x0 - x_min) / step_x ), 1         );
                const i_max = Math.min( Math.floor( (x1 - x_min) / step_x ), div_x - 1 );

                let prev_x = tx0;
                let prev_y = ty0;
                let prev_l = tl0;
                let prev_p = tp0;

                for ( let i = i_min; i <= i_max; ++i ) {
                    const next_x = x_min + step_x * i;  // 垂直グリッド線の x 座標

                    const mu1 = (next_x - x0) / (x1 - x0);
                    const mu0 = 1 - mu1;

                    const next_y = mu0*y0 + mu1*y1;  // 垂直グリッド線と線分の交点の y 座標
                    const next_l = mu0*l0 + mu1*l1;
                    const next_p = mu0*p0 + mu1*p1;

                    if ( prev_x != next_x || prev_y != next_y ) {
                        const seg = (px <= qx) ?  [prev_x, prev_y, prev_l, prev_p, next_x, next_y, next_l, next_p] : [next_x, next_y, next_l, next_p, prev_x, prev_y, prev_l, prev_p];
                        const trim_line: TrimLine = {
                            segment_data: {
                                segment: seg as LineSegment,
                                line_number: data.segment_data.line_number,
                                x_offset: data.segment_data.x_offset,
                            },
                            start_trim: false,
                            end_trim: false,
                        };
                        trim_line_list.push( trim_line );
                    }

                    prev_x = next_x;
                    prev_y = next_y;
                    prev_l = next_l;
                    prev_p = next_p;
                }

                if ( prev_x != tx1 || prev_y != ty1 ) {
                    const seg = (px <= qx) ?  [prev_x, prev_y, prev_l, prev_p, tx1, ty1, tl1, tp1] : [tx1, ty1, tl1, tp1, prev_x, prev_y, prev_l, prev_p];
                    const trim_line: TrimLine = {
                        segment_data: {
                            segment: seg as LineSegment,
                            line_number: data.segment_data.line_number,
                            x_offset: data.segment_data.x_offset,
                        },
                        start_trim: false,
                        end_trim: false,
                    };
                    trim_line_list.push( trim_line );
                }
            }
            else {
                if ( tx0 != tx1 || ty0 != ty1 ) {

                    const seg = (px <= qx) ?  [tx0, ty0, tl0, tp0, tx1, ty1, tl1, tp1 ] : [ tx1, ty1, tl1, tp1, tx0, ty0, tl0, tp0 ];
                    let [ s_trim, e_trim ] = (px <= qx) ? [ left_trim, right_trim ] : [ right_trim, left_trim ];
                    const trim_line: TrimLine = {
                        segment_data: {
                            segment: seg as LineSegment,
                            line_number: data.segment_data.line_number,
                            x_offset: data.segment_data.x_offset,
                        },
                        start_trim: ( s_trim || data.start_trim ),
                        end_trim: ( e_trim || data.end_trim ),
                    };

                    const line_info = this._area_manager.getLineInfo( data.segment_data.line_number );
                    cfa_assert( line_info );
                    const [sx, sy, sl, sp, ex, ey, el, ep] = line_info.segment;
                    const x_offset = data.segment_data.x_offset;
                    if ( Math.abs( sx + x_offset - seg[0] ) < Number.EPSILON * 10  && Math.abs( sy - seg[1] ) < Number.EPSILON  *10 ) {
                        trim_line.start_trim = false;
                    }

                    if ( Math.abs( ex + x_offset - seg[4] ) < Number.EPSILON * 10 && Math.abs( ey - seg[5] ) < Number.EPSILON* 10 ) {
                        trim_line.end_trim = false;
                    }

                    trim_line_list.push(trim_line);
                }
            }
        }

        return trim_line_list;
    }

    private _divideYOnFlake( area: Area, msize: number, dpow: number, in_trim_line_list: TrimLine[], is_extruded: boolean ): TrimLine[]
    {
        // area の y 座標の範囲
        const y_min = Math.PI * (1 - (area.y + 1) * msize);
        const y_max = Math.PI * (1 - area.y * msize);

        const  div_y = 1 << dpow;                // 縦分割数: 2^dpow
        const step_y = (y_max - y_min) / div_y;  // 縦分割間隔

        const trim_line_list: TrimLine[] = [];

        // 水平グリッド線で分割
        for ( const data of in_trim_line_list ) {
            const [px, py, pl, pp, qx, qy, ql, qp] = data.segment_data.segment;

            const [x0, y0, l0, p0, x1, y1, l1, p1] = (py <= qy) ? [px, py, pl, pp, qx, qy, ql, qp] : [qx, qy, ql, qp, px, py, pl, pp];
            // assert: y0 <= y1

            if ( y1 < y_min || y0 >= y_max ) {
                // 線分の y 座標が area の範囲外
                continue;
            }

            if ( y0 == y1 ) {
                // 水平線分なので、水平グリッド線で分割しない
                trim_line_list.push( {
                    segment_data: {
                        segment: [px, py, pl, pp, qx, qy, ql, qp],
                        line_number: data.segment_data.line_number,
                        x_offset: data.segment_data.x_offset,
                    },
                    start_trim: data.start_trim,
                    end_trim: data.end_trim,
                })
                continue;
            }

            // 下端でトリミング
            let bottom_trim = false;
            let tx0 = x0;
            let ty0 = y0;
            let tl0 = l0;
            let tp0 = p0;
            if ( y0 <= y_min ) {
                bottom_trim = true;
                const mu1 = (y_min - y0) / (y1 - y0);
                const mu0 = 1 - mu1;
                tx0 = mu0*x0 + mu1*x1;  // 下端線と線分の交点の x 座標
                ty0 = y_min;
                tl0 = mu0*l0 + mu1*l1;
                tp0 = mu0*p0 + mu1*p1;
            }

            // 上端でトリミング
            let top_trim = false;
            let tx1 = x1;
            let ty1 = y1;
            let tl1 = l1;
            let tp1 = p1;
            if ( y1 > y_max ) {
                top_trim = true;
                const mu1 = (y_max - y0) / (y1 - y0);
                const mu0 = 1 - mu1;
                tx1 = mu0*x0 + mu1*x1;  // 上端線と線分の交点の x 座標
                ty1 = y_max;
                tl1 = mu0*l0 + mu1*l1;
                tp1 = mu0*p0 + mu1*p1;
            }


            if ( !is_extruded ) {
                // グリッド線の範囲
                const i_min = Math.max( Math.ceil(  (y0 - y_min) / step_y ), 1         );
                const i_max = Math.min( Math.floor( (y1 - y_min) / step_y ), div_y - 1 );

                let prev_x = tx0;
                let prev_y = ty0;
                let prev_l = tl0;
                let prev_p = tp0;

                for ( let i = i_min; i <= i_max; ++i ) {
                    const next_y = y_min + step_y * i;  // 水平グリッド線の y 座標

                    const mu1 = (next_y - y0) / (y1 - y0);
                    const mu0 = 1 - mu1;

                    const next_x = mu0*x0 + mu1*x1;  // 水平グリッド線と線分の交点の x 座標
                    const next_l = mu0*l0 + mu1*l1;
                    const next_p = mu0*p0 + mu1*p1;

                    if ( prev_x != next_x || prev_y != next_y ) {
                        const seg = (py <= qy) ? [prev_x, prev_y, prev_l, prev_p, next_x, next_y, next_l, next_p] : [next_x, next_y, next_l, next_p, prev_x, prev_y, prev_l, prev_p];
                        const trim_line: TrimLine = {
                            segment_data: {
                                segment: seg as LineSegment,
                                line_number: data.segment_data.line_number,
                                x_offset: data.segment_data.x_offset,
                            },
                            start_trim: false,
                            end_trim: false,
                        };
                        trim_line_list.push(trim_line);
                    }

                    prev_x = next_x;
                    prev_y = next_y;
                    prev_l = next_l;
                    prev_p = next_p;
                }

                if ( prev_x != tx1 || prev_y != ty1 ) {

                    const seg = (py <= qy) ? [prev_x, prev_y, prev_l, prev_p,  tx1, ty1, tl1, tp1] : [tx1, ty1, tl1, tp1, prev_x, prev_y, prev_l, prev_p ];
                    const trim_line: TrimLine = {
                        segment_data: {
                            segment: seg as LineSegment,
                            line_number: data.segment_data.line_number,
                            x_offset: data.segment_data.x_offset,
                        },
                        start_trim: false,
                        end_trim: false,
                    };
                    trim_line_list.push( trim_line );
                }
            }
            else {
                if ( tx0 != tx1 || ty0 != ty1 ) {
                    const seg = (py <= qy) ? [ tx0, ty0, tl0, tp0, tx1, ty1, tl1, tp1 ] : [ tx1, ty1, tl1, tp1, tx0, ty0, tl0, tp0 ];
                    let [ s_trim, e_trim ] = (py <= qy) ? [ bottom_trim, top_trim ] : [ top_trim, bottom_trim ];

                    const trim_line: TrimLine = {
                        segment_data: {
                            segment: seg as LineSegment,
                            line_number: data.segment_data.line_number,
                            x_offset: data.segment_data.x_offset,
                        },
                        start_trim: ( s_trim || data.start_trim ),
                        end_trim: ( e_trim || data.end_trim ),
                    };

                    const line_info = this._area_manager.getLineInfo( data.segment_data.line_number );
                    cfa_assert( line_info );
                    const [sx, sy, sl, sp, ex, ey, el, ep] = line_info.segment;
                    const x_offset = data.segment_data.x_offset;

                    //float計算による誤差の許容。 Number.EPSILON * 10が妥当な誤差値
                    if ( Math.abs( sx + x_offset - seg[0] ) < Number.EPSILON * 10 && Math.abs( sy - seg[1] ) <  Number.EPSILON * 10 ) trim_line.start_trim = false;
                    if ( Math.abs( ex + x_offset - seg[4] ) <  Number.EPSILON * 10 && Math.abs( ey - seg[5] ) <  Number.EPSILON * 10)  trim_line.end_trim = false;

                    trim_line_list.push( trim_line );
                }
            }
        }

        return trim_line_list;
    }



    /**
     * 頂点配列の生成
     *
     * @param area  地表断片の領域
     * @param sampler_provider   DEM Sampler Provider
     *
     * @return Mesh 用の頂点配列
     */
    private _createVertices( area: Area, sampler_provider: DemSamplerProvider, segments: LineSegment[], attribute_info: AttributeInfo[], dash_indices?: number[] ): Float32Array
    {
        const sampler = sampler_provider.newLinearSampler();
        const attribute_length = attribute_info.reduce((size,info) => size + info.size, 0);
        const dash_offset = 11 + attribute_length;
        const stride = dash_offset + (dash_indices ? DASH_VERTEX_SIZE : 0);
        const [ox, oy, oz] = AreaUtil.getCenter( area, GeoMath.createVector3() );

        const num_segments = segments.length;
        const num_vertices = 4 * num_segments;
        const vertices     = new Float32Array( stride * num_vertices );
        const geo_point    = new GeoPoint();
        const upward_vec    = GeoMath.createVector3();

        for ( let i = 0; i < num_segments; ++i ) {
            const [smx, smy, prev_length, prev_progress, emx, emy, next_length, next_progress] = segments[i];

            const [sgx, sgy, sgz] = toGocs( smx, smy, sampler );
            const [egx, egy, egz] = toGocs( emx, emy, sampler );

            const sx = sgx - ox;
            const sy = sgy - oy;
            const sz = sgz - oz;

            const ex = egx - ox;
            const ey = egy - oy;
            const ez = egz - oz;

            const dx = egx - sgx;
            const dy = egy - sgy;
            const dz = egz - sgz;

            const v = stride * 4 * i;

            geo_point.setFromGocs([sgx, sgy, sgz]);
            geo_point.getUpwardVector( upward_vec );

            // 始左、始右、終左、終右のループ
            for ( let j = 0; j < 4; ++j ) {
                const start = j < 2;
                const idx = v + j * stride;

                vertices[idx]      = start ? sx : ex;  // a_position.x
                vertices[idx +  1] = start ? sy : ey;  // a_position.y
                vertices[idx +  2] = start ? sz : ez;  // a_position.z
                vertices[idx +  3] = dx;  // a_direction.x
                vertices[idx +  4] = dy;  // a_direction.y
                vertices[idx +  5] = dz;  // a_direction.z
                vertices[idx +  6] = upward_vec[0];  // a_up.x
                vertices[idx +  7] = upward_vec[1];  // a_up.y
                vertices[idx +  8] = upward_vec[2];  // a_up.z

                switch ( j ) {
                    case 0:
                        vertices[idx +  9] = -1;  // a_where.x
                        vertices[idx + 10] =  1;  // a_where.y
                        break;
                    case 1:
                        vertices[idx +  9] = -1;  // a_where.x
                        vertices[idx + 10] = -1;  // a_where.y
                        break;
                    case 2:
                        vertices[idx +  9] =  1;  // a_where.x
                        vertices[idx + 10] =  1;  // a_where.y
                        break;
                    case 3:
                        vertices[idx +  9] =  1;  // a_where.x
                        vertices[idx + 10] = -1;  // a_where.y
                        break;
                }

                if ( attribute_info.length > 0 ) {
                    vertices[idx + 11] = prev_length;  // a_length.x
                    vertices[idx + 12] = next_length;  // a_length.y
                }

                if ( dash_indices ) {
                    const piece = dash_indices[i];
                    const t = start ? this._pieceFraction( smx, smy, piece ) : this._pieceFraction( emx, emy, piece );
                    writeDashAttributes( vertices, idx + dash_offset, this._dash_points, piece, ox, oy, oz, t );
                }
            }
        }

        return vertices;
    }


    /**
     * 頂点インデックスの生成
     *
     * @param num_segments  線分の数
     *
     * @return Mesh 用の頂点インデックス
     */
    private _createIndices( num_segments: number ): Uint32Array
    {
        const num_indices = 6 * num_segments;
        const indices     = new Uint32Array( num_indices );

        for ( let i = 0; i < num_segments; ++i ) {
            const base_d = 6 * i;
            const base_s = 4 * i;
            indices[base_d    ] = base_s;
            indices[base_d + 1] = base_s + 1;
            indices[base_d + 2] = base_s + 2;
            indices[base_d + 3] = base_s + 2;
            indices[base_d + 4] = base_s + 1;
            indices[base_d + 5] = base_s + 3;
        }

        return indices;
    }


    private createLineInfoList( trim_line_list: TrimLine[] ) : LineInfo[] | null
    {
        const line_info_list: LineInfo[] = [];
        for ( const trim_line of trim_line_list ) {
            const data = trim_line.segment_data;

            const line_num = data.line_number;
            const pre_line_num = line_num - 1;
            const next_line_num = line_num + 1;

            const non_trim_line = this._area_manager.getLineInfo( line_num );
            if ( !non_trim_line ) return null;


            const pre_line = this._area_manager.getLineInfo( pre_line_num );
            const next_line = this._area_manager.getLineInfo( next_line_num );


            const [ sx, sy, sl, sp, ex, ey, el, ep ] = data.segment;
            let dir = GeoMath.createVector2( [ ex - sx, ey - sy ]);
            let length = GeoMath.length2( dir );

            // length = length > 0.1 ? length : 0.1;

            let pre_data: SegmentData = {
                segment: [sx - dir[0], sy - dir[1], sl, sp, sx, sy, sl, sp ],
                // segment: segm,
                line_number: pre_line_num,
                x_offset: data.x_offset,
            };

            let next_data: SegmentData = {
                segment: [ ex, ey, el, ep,  ex + dir[0] , ey + dir[1], el, ep ],
                // segment: segm,
                line_number: next_line_num,
                x_offset: data.x_offset,
            };

            if ( !trim_line.start_trim  && pre_line) {
                const [ psx, psy, psl, psp, pex, pey, pel, pep ] = pre_line.segment;
                dir = GeoMath.createVector2( [ pex - psx, pey - psy ]);
                GeoMath.normalize2( dir, dir );
                pre_data = {
                    segment: [sx - dir[0] * length, sy - dir[1] * length, psl, psp, sx, sy, pel, pep],
                    line_number: pre_line_num,
                    x_offset: data.x_offset,
                };
            }

            if ( !trim_line.end_trim && next_line ) {
                const [ nsx, nsy, nsl, nsp, nex, ney, nel, nep ] = next_line.segment;
                dir = GeoMath.createVector2( [ nex - nsx, ney - nsy ]);
                GeoMath.normalize2( dir, dir );
                next_data = {
                    segment: [ ex, ey, nsl, nsp, ex + dir[0] * length, ey + dir[1] * length, nel, nep],
                    line_number: next_line_num,
                    x_offset: data.x_offset,
                };
            }

            line_info_list.push({
                line_data: data.segment,
                pre_line_data: pre_data.segment,
                next_line_data: next_data.segment,
            })

        }

        return line_info_list;
    }


    /**
     * @param trim_line_list  cb_data の元の分割した線分。dash_indices があるときに使う
     * @param dash_indices    分割した線分ごとの、破線の周期を収めるピースの番号。破線で描かないときは undefined
     */
    private _createVerticesForPrism( area: Area, sampler_provider: DemSamplerProvider, cb_data: LinePrismer, attribute_info: AttributeInfo[], trim_line_list?: TrimLine[], dash_indices?: number[] ): Float32Array
    {
        const add_length = ( attribute_info.length > 0 );

        // モデル座標系の原点 (GOCS)
        // const origin = cb_data.origin;

        const origin = AreaUtil.getCenter( area, GeoMath.createVector3() );

        const num_segments = cb_data.num_points - 1;

        const num_vertices_box = 4 * 2 + 4 * 4; // 1本の線あたりの 上面底面 + 側面　の頂点数

        const pos_size = 3; //a_position
        const start_end_size = 3 + 3; //a_start_pos, a_end_pos
        const normal_size = 3 + 3 + 3; //a_start_normal, a_end_normal, a_right_normal
        const right_or_left = 1;

        const progress = 2; //a_progress
        const add_length_size = add_length ? 2 : 0;

        const dash_offset = pos_size + start_end_size + normal_size  + progress + right_or_left + add_length_size;
        const vertex_size = dash_offset + ( dash_indices ? PRISM_DASH_VERTEX_SIZE : 0 );

        const num_vertices_floats = vertex_size * ( num_vertices_box ) * num_segments;
        const vertices = new Float32Array( num_vertices_floats );

        const vert_data = cb_data.vert_data;

        // let index = 0;
        for ( let i = 0, index = 0; i < num_segments; i++, index += vertex_size ) {
            const vert_info = vert_data[i];

            const start_top = GeoMath.sub3( vert_info.start_top, origin, GeoMath.createVector3()) ;
            const end_top = GeoMath.sub3( vert_info.end_top, origin, GeoMath.createVector3()) ;
            const start_bottom = GeoMath.sub3( vert_info.start_bottom, origin, GeoMath.createVector3()) ;
            const end_bottom = GeoMath.sub3( vert_info.end_bottom, origin, GeoMath.createVector3()) ;

            const start_center = GeoMath.sub3( vert_info.start_center, origin, GeoMath.createVector3()) ;
            const end_center = GeoMath.sub3( vert_info.end_center, origin, GeoMath.createVector3()) ;

            const progress = GeoMath.createVector2([vert_info.start_dist, vert_info.end_dist]);

            const start_normal = vert_info.start_normal;
            const end_normal = vert_info.end_normal;
            const right_normal = vert_info.right_normal;

            let vertex_data: LineVertexData = {
                pos: start_top,

                s_center: start_center,
                e_center: end_center,

                s_normal: start_normal,
                e_normal: end_normal, 
                r_normal: right_normal,


                progress: progress,
                side: -1,

                length: [1,1]
            }

            if ( add_length ) vertex_data.length = [ vert_info.start_length, vert_info.end_length ];
            //上面
            {
                this._setVertexValueForPrism( vertices, vertex_data, index );
                vertex_data.side = 1;
                this._setVertexValueForPrism( vertices, vertex_data, index += vertex_size );
                vertex_data.pos = end_top;
                vertex_data.side = -1;
                this._setVertexValueForPrism( vertices, vertex_data, index += vertex_size );
                vertex_data.side = 1;
                this._setVertexValueForPrism( vertices, vertex_data, index += vertex_size );
            }

            //側面
            {
                vertex_data.pos = start_top;
                vertex_data.side = 1;
                this._setVertexValueForPrism( vertices, vertex_data, index += vertex_size );
                vertex_data.pos = start_top;
                vertex_data.side = -1;
                this._setVertexValueForPrism( vertices, vertex_data, index += vertex_size );
                vertex_data.pos = start_bottom;
                vertex_data.side = 1;
                this._setVertexValueForPrism( vertices, vertex_data, index += vertex_size );
                vertex_data.pos = start_bottom;
                vertex_data.side = -1;
                this._setVertexValueForPrism( vertices, vertex_data, index += vertex_size );

                vertex_data.pos = start_top;
                vertex_data.side = -1;
                this._setVertexValueForPrism( vertices, vertex_data, index += vertex_size );
                vertex_data.pos = end_top;
                this._setVertexValueForPrism( vertices, vertex_data, index += vertex_size );
                vertex_data.pos = start_bottom;
                this._setVertexValueForPrism( vertices, vertex_data, index += vertex_size );
                vertex_data.pos = end_bottom;
                this._setVertexValueForPrism( vertices, vertex_data, index += vertex_size );

                vertex_data.pos = end_top;
                vertex_data.side = -1;
                this._setVertexValueForPrism( vertices, vertex_data, index += vertex_size );
                vertex_data.side = 1;
                this._setVertexValueForPrism( vertices, vertex_data, index += vertex_size );
                vertex_data.pos = end_bottom;
                vertex_data.side = -1;
                this._setVertexValueForPrism( vertices, vertex_data, index += vertex_size );
                vertex_data.side = 1;
                this._setVertexValueForPrism( vertices, vertex_data, index += vertex_size );

                vertex_data.pos = end_top;
                vertex_data.side = 1;
                this._setVertexValueForPrism( vertices, vertex_data, index += vertex_size );
                vertex_data.pos = start_top;
                this._setVertexValueForPrism( vertices, vertex_data, index += vertex_size );
                vertex_data.pos = end_bottom;
                this._setVertexValueForPrism( vertices, vertex_data, index += vertex_size );
                vertex_data.pos = start_bottom;
                this._setVertexValueForPrism( vertices, vertex_data, index += vertex_size );
            }

            //底面
            {
                vertex_data.pos = start_bottom;
                vertex_data.side = -1;
                this._setVertexValueForPrism( vertices, vertex_data, index += vertex_size );
                vertex_data.pos = start_bottom;
                vertex_data.side = 1;
                this._setVertexValueForPrism( vertices, vertex_data, index += vertex_size );
                vertex_data.pos = end_bottom;
                vertex_data.side = -1;
                this._setVertexValueForPrism( vertices, vertex_data, index += vertex_size );
                vertex_data.pos = end_bottom;
                vertex_data.side = 1;
                this._setVertexValueForPrism( vertices, vertex_data, index += vertex_size );
            }

            if ( dash_indices && trim_line_list ) {
                // _setVertexValueForPrism は a_length の無い線でもその位置へ書くので、プリズムの頂点を書き終えてから書く
                const piece = dash_indices[i];
                const segment = trim_line_list[i].segment_data.segment;
                const t0 = this._pieceFraction( segment[0], segment[1], piece );
                const t1 = this._pieceFraction( segment[4], segment[5], piece );
                const base = i * num_vertices_box * vertex_size + dash_offset;
                for ( let k = 0; k < num_vertices_box; ++k ) {
                    const offset = base + k * vertex_size;
                    writeDashAttributes( vertices, offset, this._dash_points, piece, origin[0], origin[1], origin[2], t0 );
                    vertices[offset + DASH_VERTEX_SIZE] = t1;  // a_dash_range.y
                }
            }
        }
        return vertices;
    }



    private _setVertexValueForPrism( vertices: Float32Array, data: LineVertexData, offset: number )
    {
        let index = offset;
        setVec3ToArray(data.pos, vertices, index ); //a_position
        setVec3ToArray(data.s_center, vertices, index + 3 ); //a_start_center
        setVec3ToArray(data.e_center, vertices, index + 6 ); //a_end_center
        setVec3ToArray(data.s_normal, vertices, index + 9 ); //a_start_normal
        setVec3ToArray(data.e_normal, vertices, index + 12 ); //a_end_normal
        setVec3ToArray(data.r_normal, vertices, index + 15 ); //a_right_normal
        setVec2ToArray( data.progress, vertices,index + 18 ); //a_progress
        vertices[index + 20] = data.side //a_side
        if ( data.length ) setVec2ToArray( data.length, vertices, index + 21);
    }

    private _createIndicesForPrism( cb_data: LinePrismer ): Uint32Array
    {

        const num_segments = cb_data.num_points - 1;


        let num_upper_triangles = 2;
        let num_side_triangles = 8;
        let num_bottom_triangles  = 2;


        let indices = new Uint32Array( 3 * ( num_upper_triangles + num_side_triangles + num_bottom_triangles ) * num_segments );
        // let indices = new Uint32Array( 3 * ( num_upper_triangles + num_side_triangles ) );
        // 前半に上面のポリゴンを設定

        let pointer = 0;
        let i_index = 0;
        let num_triangles = 0;

        for (let i = 0; i < num_segments; ++i) {

            const triangles = new Uint32Array( [pointer + 0, pointer + 1, pointer + 2, pointer + 2, pointer + 1, pointer + 3] );
            indices.set( triangles, i_index );

            // 側面のポリゴンを設定

            let num_quads = 4;
            let   ioffset = i_index + 3 * num_upper_triangles;  // indices 内の現在の四角形のオフセット
            let   voffset = pointer + 4;       // 頂点配列内の現在の四角形のオフセット

            for ( let j = 0; j < num_quads; ++j, ioffset += 6, voffset += 4 ) {
                // 左下三角形
                indices[ioffset    ] = voffset;
                indices[ioffset + 1] = voffset + 1;
                indices[ioffset + 2] = voffset + 2;
                // 右上三角形
                indices[ioffset + 3] = voffset + 2;
                indices[ioffset + 4] = voffset + 1;
                indices[ioffset + 5] = voffset + 3;
            }

            // // 底面のポリゴンを設定

            const voffset2 = 20;
            for ( let j = 0; j < num_bottom_triangles; ++j ) {
                indices[ i_index + (num_upper_triangles + num_side_triangles + j) * 3 + 0 ] = triangles[ j * 3 + 0 ] + voffset2;
                indices[ i_index + (num_upper_triangles + num_side_triangles + j) * 3 + 1 ] = triangles[ j * 3 + 2 ] + voffset2;
                indices[ i_index + (num_upper_triangles + num_side_triangles + j) * 3 + 2 ] = triangles[ j * 3 + 1 ] + voffset2;
            }

            num_triangles += ( num_upper_triangles + num_side_triangles + num_bottom_triangles );
            i_index += ( num_upper_triangles + num_side_triangles + num_bottom_triangles ) * 3;
            pointer += 4 * 6;
        }
        return indices;
    }

}



/** 破線の頂点属性 */
const DASH_VTYPE = [
    { name: "a_dash_start", size: 3 },
    { name: "a_dash_end",   size: 3 },
    { name: "a_dash_t",     size: 1 },
];


const DASH_VERTEX_SIZE = DASH_VTYPE.reduce( ( sum, { size } ) => sum + size, 0 );


/**
 * ベイクする線のプリズムの、破線の頂点属性
 *
 * ピースの端 (モデル座標系) と、プリズムの始端と終端のピースの中での長さの割合。並びは {@link writeDashAttributes} の後に終端の割合を足したもの。
 */
const PRISM_DASH_VTYPE = [
    { name: "a_dash_start", size: 3 },
    { name: "a_dash_end",   size: 3 },
    { name: "a_dash_range", size: 2 },
];


const PRISM_DASH_VERTEX_SIZE = PRISM_DASH_VTYPE.reduce( ( sum, { size } ) => sum + size, 0 );


/**
 * 破線の頂点属性を書く
 *
 * ピースの端はメッシュのモデル座標で持つ。同じピースの頂点はすべて同じ値になり、頂点シェーダが求める周期の数が揃う。
 *
 * @param points  ピースの端の点列 (GOCS)
 * @param piece   ピースの番号。端は点 piece と piece + 1
 * @param ox      メッシュのモデル座標系の原点の GOCS 座標 x
 * @param t       頂点の、ピースの中での長さの割合
 */
function writeDashAttributes( vertices: Float32Array, offset: number, points: Float64Array, piece: number, ox: number, oy: number, oz: number, t: number ): void
{
    const s = 3 * piece;
    vertices[offset]     = points[s]     - ox;  // a_dash_start
    vertices[offset + 1] = points[s + 1] - oy;
    vertices[offset + 2] = points[s + 2] - oz;
    vertices[offset + 3] = points[s + 3] - ox;  // a_dash_end
    vertices[offset + 4] = points[s + 4] - oy;
    vertices[offset + 5] = points[s + 5] - oz;
    vertices[offset + 6] = t;                   // a_dash_t
}


/**
 * 経度 lon0 から lon1 (Degrees) へ向かう線分の、終点の単位球メルカトル座標 x
 *
 * lon1 を 360° の倍数だけずらし、lon0 との差を (-180°, 180°] に収める。度で畳むのは、ちょうど 180° の線分の向きをラジアンへの変換の丸めに左右させないため。
 */
function segmentEndMercatorX( lon0: number, lon1: number ): number
{
    const dlon = lon1 - lon0;
    const wrapped_dlon = wrapLongitudeDifference( dlon );
    // 畳まない線分は入力の経度をそのまま使い、隣の線分と共有する頂点の x を一致させる
    return ( wrapped_dlon === dlon ) ? lon1 * GeoMath.DEGREE : lon0 * GeoMath.DEGREE + wrapped_dlon * GeoMath.DEGREE;
}


/**
 * @private
 */
function
toGocs( x: number, y: number, sampler: DemSampler )
{
    const λ = x;
    const φ = GeoMath.gudermannian( y );
    const r = GeoMath.EARTH_RADIUS + sampler.sample( x, y );

    const cosφ = Math.cos( φ );

    return [r * cosφ * Math.cos( λ ),
            r * cosφ * Math.sin( λ ),
            r * Math.sin( φ )];
}


/**
 * 単位球メルカトル座標系で直線になる経路 (等角航路) の地表での長さ
 *
 * @param lat0  始点の緯度 (Degrees)
 * @param dlon  終点と始点の経度の差 (Degrees)
 * @param lat1  終点の緯度 (Degrees)
 */
function rhumbLineLength( lat0: number, dlon: number, lat1: number ): number
{
    const φ0 = lat0 * GeoMath.DEGREE;
    const φ1 = lat1 * GeoMath.DEGREE;
    const dφ = φ1 - φ0;
    const dψ = GeoMath.invGudermannian( φ1 ) - GeoMath.invGudermannian( φ0 );
    // 東西に近い線分では dφ / dψ が桁落ちするので、極限の cosφ で置き換える
    const q  = (Math.abs( dψ ) > 1e-6) ? dφ / dψ : Math.cos( (φ0 + φ1) / 2 );
    return GeoMath.EARTH_RADIUS * GeoMath.length2([ dφ, q * dlon * GeoMath.DEGREE ]);
}


/**
 * @summary 線分の領域管理
 *
 * @private
 * @internal
 */
export class LineAreaManager extends QAreaManager<SegmentData[]> {

    // 正規化の丸めで xR が π をわずかに超えたときに、x と y のどちらにもほとんど伸びない複製を作らない
    private static readonly WRAP_EPSILON = 1e-12;

    private _entity: AbstractLineEntity;

    /** line_number から x_offset が 0 の線分への索引 */
    private _lineInfoMap: Map<number, SegmentData>;

    all_length: number;

    /**
     * 最初の線分の座標がすべて有限かどうか
     *
     * @internal
     */
    is_first_segment_finite: boolean;

    /**
     * 最後の線分の座標がすべて有限かどうか
     *
     * @internal
     */
    is_last_segment_finite: boolean;

    /**
     * @param entity  管理対象のエンティティ
     */
    constructor( entity: AbstractLineEntity )
    {
        super();

        this._entity = entity;
        this._lineInfoMap = new Map();
        this.all_length = 0;
        this.is_first_segment_finite = true;
        this.is_last_segment_finite  = true;
    }


    /**
     * @override
     */
    getInitialContent(): SegmentData[]
    {
        const Degree = GeoMath.DEGREE;
        const RAngle = Math.PI / 2;  // 直角
        const TwoPI  = 2 * Math.PI;  // 2π

        const segment_data_list: SegmentData[] = [];

        // 頂点データ
        const line      = this._entity.createSubdividedLine( this._entity.getPointArray() );
        const points    = line.points;
        const end_index = line.num_points * 3;

        if ( end_index < 6 ) {
            // 線分なし
            this.is_first_segment_finite = true;
            this.is_last_segment_finite  = true;
            return segment_data_list;
        }

        // 非有限の頂点に接する線分は長さ 0 として数え、残りの線分の progress と全長に NaN を持ち込まない
        const finite_list: boolean[] = [];
        let dist_list = [0];
        let dist = 0;
        for ( let i = 0; i < end_index - 3; i+=3 ) {
            // 有限の経度どうしでも、差は Infinity に溢れることがある
            const dlon = points[i+3] - points[i];
            const is_finite = Number.isFinite( points[i] ) && Number.isFinite( points[i+1] ) &&
                              Number.isFinite( points[i+3] ) && Number.isFinite( points[i+4] ) && Number.isFinite( dlon );
            finite_list.push( is_finite );
            if ( is_finite ) {
                dist += rhumbLineLength( points[i+1], wrapLongitudeDifference( dlon ), points[i+4] );
            }
            dist_list.push(dist);
        }

        const attribute_array = line.attributes;

        // 線分の始点 (ラジアン)
        let lon0 = points[0] * Degree;
        let lat0 = points[1] * Degree;
        let attribute0 = (attribute_array ? attribute_array[0] : 0);
        let progress0 = 0;

        let lon1;
        let lat1;
        let attribute1;
        let progress1;

        let num_invalid_segments = 0;

        for ( let i = 3; i < end_index; i += 3, lon0 = lon1, lat0 = lat1, attribute0 = attribute1, progress0 = progress1 ) {
            // 線分の終点 (ラジアン)
            lon1 = points[i    ] * Degree;
            lat1 = points[i + 1] * Degree;
            attribute1 = (attribute_array ? attribute_array[i / 3] : 0);
            progress1 = dist_list[ i / 3 ] / dist;

            if ( !finite_list[i / 3 - 1] ) {
                ++num_invalid_segments;
                continue;
            }

            if ( lat0 <= -RAngle || lat0 >= RAngle ||
                 lat1 <= -RAngle || lat1 >= RAngle ) {
                // 端点の緯度の絶対値が RAngle 以上の線分は除外
                // ※ まだ検討していないので、とりあえずの処置
                continue;
            }

            // 単位球メルカトル座標系に変換
            const x0 = lon0;
            const y0 = GeoMath.invGudermannian( lat0 );
            const l0 = attribute0;
            const p0 = progress0;

            const x1 = segmentEndMercatorX( points[i - 3], points[i] );
            const y1 = GeoMath.invGudermannian( lat1 );
            const l1 = attribute1;
            const p1 = progress1;

            // 西→東となるようにソート
            let [xL, yL, lL, pL, xR, yR, lR, pR] = (x0 < x1) ? [x0, y0, l0, p0, x1, y1, l1, p1] : [x1, y1, l1, p1 , x0, y0, l0, p0 ];

            // -π <= xL < π になるように xL を正規化
            if ( xL < -Math.PI || xL >= Math.PI ) {
                const dx = xR - xL;
                xL -= TwoPI * (Math.floor( (xL - Math.PI) / TwoPI ) + 1);
                if ( xL < -Math.PI || xL >= Math.PI ) {
                    // 誤差対策
                    xL = -Math.PI;
                }
                xR = xL + dx;
            }

            if ( xL == xR && yL == yR ) {
                // 長さ 0 の線分は除外
                continue;
            }

            const segment_data: SegmentData = {
                segment: (x0 < x1) ? [xL, yL, lL, pL, xR, yR, lR, pR] : [xR, yR, lR, pR, xL, yL, lL, pL],
                line_number: i / 3,
                x_offset: 0,
            };
            segment_data_list.push( segment_data );

            // xL を [-π, π) に正規化し、経度の差を π 以下に畳んだので、地表断片の範囲からはみ出すのは xR > π 側だけ。
            // はみ出した部分は 2π 西にずらした複製で描く
            const x_offset = -TwoPI;
            const over_x   = xR + x_offset + Math.PI;  // 複製のうち x > -π にある幅
            const is_tiny  = over_x < LineAreaManager.WRAP_EPSILON &&
                             over_x / (xR - xL) * Math.abs( yR - yL ) < LineAreaManager.WRAP_EPSILON;
            if ( over_x > 0 && !is_tiny ) {
                const wrapped_data: SegmentData = {
                    segment: (x0 < x1) ? [xL + x_offset, yL, lL, pL, xR + x_offset, yR, lR, pR] : [xR + x_offset, yR, lR, pR, xL + x_offset, yL, lL, pL],
                    line_number: i / 3,
                    x_offset,
                };
                segment_data_list.push( wrapped_data );
            }
        }

        if ( num_invalid_segments > 0 ) {
            console.warn( `mapray: ${num_invalid_segments} line segment(s) with non-finite coordinates are not drawn.` );
        }

        this._lineInfoMap = new Map();
        for ( const segment_data of segment_data_list ) {
            if ( segment_data.x_offset === 0 && !this._lineInfoMap.has( segment_data.line_number ) ) {
                this._lineInfoMap.set( segment_data.line_number, segment_data );
            }
        }
        this.all_length = dist;
        this.is_first_segment_finite = finite_list[0];
        this.is_last_segment_finite  = finite_list[finite_list.length - 1];

        return segment_data_list;
    }


    /**
     */
    override createAreaContent( min_x: number, min_y: number, msize: number, parent_content: SegmentData[] )
    {
        // 単位球メルカトルでの領域に変換
        const x_area_min = Math.PI * min_x;
        const x_area_max = Math.PI * (min_x + msize);
        const y_area_min = Math.PI * min_y;
        const y_area_max = Math.PI * (min_y + msize);

        const segmen_data_list = [];

        for ( const segment_data of parent_content ) {
            const [xP, yP, lP, dP, xQ, yQ, lQ, dQ] = segment_data.segment;
            if ( this._intersect( x_area_min, x_area_max, y_area_min, y_area_max, xP, yP, xQ, yQ ) ) {
                segmen_data_list.push( segment_data );
            }
        }

        return ( segmen_data_list.length > 0 ) ? segmen_data_list : Entity.AreaStatus.EMPTY;
    }


    /**
     * 矩形と線分の交差判定
     *
     * 矩形領域と線分が交差するかどうかを返す。
     * 矩形領域には x 座標が x_area_max の点と、y 座標が y_area_max の点は含まれないものとする。
     *
     * 事前条件:
     * - x_area_min < x_area_max
     * - y_area_min < y_area_max
     *
     * @param x_area_min  矩形領域の最小 x 座標
     * @param x_area_max  矩形領域の最大 x 座標
     * @param y_area_min  矩形領域の最小 y 座標
     * @param y_area_max  矩形領域の最大 y 座標
     * @param xP          線分端点 P の x 座標
     * @param yP          線分端点 P の y 座標
     * @param xQ          線分端点 Q の x 座標
     * @param yQ          線分端点 Q の y 座標
     *
     * @return {boolean}  交差するとき true, それ以外のとき false
     */
    private _intersect( x_area_min: number, x_area_max: number, y_area_min: number, y_area_max: number, xP: number, yP: number, xQ: number, yQ: number )
    {
        if ( Math.abs( xP - xQ ) < Math.abs( yP - yQ ) ) {
            // 線分が垂直に近いとき
            return this._nhorz_intersect( x_area_min, x_area_max, y_area_min, y_area_max, xP, yP, xQ, yQ );
        }
        else {
            // 線分が水平に近いとき
            return this._nhorz_intersect( y_area_min, y_area_max, x_area_min, x_area_max, yP, xP, yQ, xQ );
        }
    }


    /**
     * 矩形と非水平線分の交差判定
     *
     * 矩形領域と線分が交差するかどうかを返す。
     * 矩形領域には x 座標が x_area_max の点と、y 座標が y_area_max の点は含まれないものとする。
     *
     * 事前条件:
     * - x_area_min < x_area_max
     * - y_area_min < y_area_max
     * - yP != yQ
     *
     *
     * 注意: |yP - yQ| が小さいと精度が悪くなる。
     *
     * @param x_area_min  矩形領域の最小 x 座標
     * @param x_area_max  矩形領域の最大 x 座標
     * @param y_area_min  矩形領域の最小 y 座標
     * @param y_area_max  矩形領域の最大 y 座標
     * @param xP          線分端点 P の x 座標
     * @param yP          線分端点 P の y 座標
     * @param xQ          線分端点 Q の x 座標
     * @param yQ          線分端点 Q の y 座標
     *
     * @return 交差するとき true, それ以外のとき false
     */
    private _nhorz_intersect( x_area_min: number, x_area_max: number, y_area_min: number, y_area_max: number, xP: number, yP: number, xQ: number, yQ: number ): boolean
    {
        // 線分の y 座標の範囲
        const [y_line_min, y_line_max] = (yP < yQ) ? [yP, yQ] : [yQ, yP];

        if ( y_line_min >= y_area_max || y_line_max < y_area_min ) {
            // 線分の y 範囲が矩形領域の y 範囲の外側なので交差しない
            return false;
        }

        // 矩形領域と線分の y 座標が重なる範囲 (順不同)
        const y_range_0 = (y_area_min >= y_line_min) ? y_area_min : y_line_min;
        const y_range_1 = (y_area_max <= y_line_max) ? y_area_max : y_line_max;

        // y が {y_range_0, y_range_1} 範囲での線分の x 範囲 (順不同)
        const x_range_0 = xP + (xQ - xP) * (y_range_0 - yP) / (yQ - yP);
        const x_range_1 = xP + (xQ - xP) * (y_range_1 - yP) / (yQ - yP);

        // y が {y_range_0, y_range_1} 範囲での線分の x 範囲
        const [x_range_min, x_range_max] = (x_range_0 < x_range_1) ? [x_range_0, x_range_1] : [x_range_1, x_range_0];

        // [x_range_min, x_range_max] 範囲は矩形領域の x の範囲と重なるか？
        return (x_range_min < x_area_max) && (x_range_max >= x_area_min);
    }


    getLineInfo( line_number: number ): SegmentData | null
    {
        return this._lineInfoMap.get( line_number ) ?? null;
    }

}



/**
 * @internal
 */
class LinePrismer {

    num_points: number;

    origin: Vector3;

    all_distance: number;

    vert_data: LinePrismInfo2[];

    constructor( line_info_list: LineInfo[], entity: AbstractLineEntity, area: Area, sampler_provider: DemSamplerProvider, terrain: FlakeMesh.HeightRange )
    {
        // let clamp_points = new Float64Array( points );

        const sampler = sampler_provider.newLinearSampler();

        const num_points = line_info_list.length + 1; // 頂点数
        const num_lines = line_info_list.length; // 線の本数


        const [ fsx, fsy, fsl, fsp, fex, fey, fel, fep ] = line_info_list[0].line_data;
        const [ fsgx, fsgy, fsgz ] = toGocs( fsx, fsy, sampler );
        const [ fegx, fegy, fegz ] = toGocs( fex, fey, sampler );

        this.all_distance = GeoMath.length3([fegx - fsgx, fegy - fsgy, fegz - fsgz ]) / Math.abs( fep - fsp );

        this.vert_data = [];

        // 線の幅の分も含めるため、線上の点ではなく Flake 全体の範囲を使う。
        const has_height = terrain.height_min <= terrain.height_max;
        const extrude_height = entity.getExtrudedHeight();
        const region = new GeoRegion();
        const start_geo = new GeoPoint();
        const end_geo = new GeoPoint();

        // 原点を設定
        this.origin = AreaUtil.getCenter( area, GeoMath.createVector3() );

        for ( let i = 0; i < num_lines; i++ ) {
            const  [sx, sy, l0, p0, ex, ey, l1, p1] = line_info_list[i].line_data;

            const [sgx, sgy, sgz ] = toGocs( sx, sy, sampler );
            const [egx, egy, egz ] = toGocs( ex, ey, sampler );

            const gocs_start_center = GeoMath.createVector3( [ sgx, sgy, sgz ] );
            const gocs_end_center = GeoMath.createVector3( [ egx, egy, egz ] );

            start_geo.setFromGocs( gocs_start_center );
            end_geo.setFromGocs( gocs_end_center );

            region.clear();
            region.addPoints( start_geo, end_geo );
            const height_range = has_height ?
                { min: terrain.height_min, max: terrain.height_max + Globe.getArcHeight( region.getNorthEast(), region.getSouthWest() ) } :
                { min: -1000.0, max: 10000.0 };

            start_geo.altitude = end_geo.altitude = height_range.min;

            const gocs_start_bottom = start_geo.getAsGocs( GeoMath.createVector3() );
            const gocs_end_bottom = end_geo.getAsGocs( GeoMath.createVector3() );

            start_geo.altitude = end_geo.altitude = height_range.max + extrude_height;

            const gocs_start_top = start_geo.getAsGocs( GeoMath.createVector3() );
            const gocs_end_top = end_geo.getAsGocs( GeoMath.createVector3() );

            const start_extrude_dir = GeoMath.sub3( gocs_start_top, gocs_start_bottom, GeoMath.createVector3() );
            const end_extrude_dir = GeoMath.sub3( gocs_end_top, gocs_end_bottom, GeoMath.createVector3() );

            let line_dir = GeoMath.sub3( gocs_end_center, gocs_start_center,  GeoMath.createVector3() );
            GeoMath.normalize3( line_dir, line_dir );

            const right_dir = GeoMath.cross3( line_dir, start_extrude_dir, GeoMath.createVector3() );

            let pre_line_dir =  GeoMath.copyVector3( line_dir, GeoMath.createVector3() );
            let next_line_dir = GeoMath.copyVector3( line_dir, GeoMath.createVector3() );

            const start_line_dir = GeoMath.copyVector3( line_dir, GeoMath.createVector3() );
            const end_line_dir = GeoMath.scale3( -1.0, line_dir, GeoMath.createVector3() );

            const [ pre_sx, pre_sy, pre_l0, pre_p0, pre_ex, pre_ey, pre_l1, pre_p1 ] = line_info_list[i].pre_line_data;
            const [ pre_sgx, pre_sgy, pre_sgz ] = toGocs( pre_sx, pre_sy, sampler );
            const [ pre_egx, pre_egy, pre_egz ] = toGocs( pre_ex, pre_ey, sampler );
            pre_line_dir = GeoMath.createVector3( [ pre_egx - pre_sgx, pre_egy - pre_sgy, pre_egz - pre_sgz ] );
            GeoMath.normalize3( pre_line_dir, pre_line_dir );

            const [ next_sx, next_sy, next_l0, next_p0, next_ex, next_ey, next_l1, next_p1 ] = line_info_list[i].next_line_data;
            const [ next_sgx, next_sgy, next_sgz ] = toGocs( next_sx, next_sy, sampler );
            const [ next_egx, next_egy, next_egz ] = toGocs( next_ex, next_ey, sampler );
            next_line_dir = GeoMath.createVector3( [ next_egx - next_sgx, next_egy - next_sgy, next_egz - next_sgz ] );
            GeoMath.normalize3( next_line_dir, next_line_dir );

            const pre_dot = GeoMath.dot3( pre_line_dir, start_line_dir );
            const next_dot = GeoMath.dot3( next_line_dir, end_line_dir );

            const start_sign = pre_dot <= 0.0 && pre_dot < 1.0 ? -1.0 : 1.0;
            const end_sign = next_dot <= 0.0 && next_dot < 1.0 ? -1.0 : 1.0;

            let s_dir = GeoMath.scale3( start_sign, pre_line_dir, GeoMath.createVector3() );
            let e_dir = GeoMath.scale3( end_sign, next_line_dir, GeoMath.createVector3() );
            GeoMath.add3( start_line_dir, s_dir, s_dir );
            GeoMath.add3( end_line_dir, e_dir, e_dir );

            const s_right = GeoMath.cross3( s_dir, start_extrude_dir, GeoMath.createVector3() );
            const e_right = GeoMath.cross3( e_dir, end_extrude_dir,  GeoMath.createVector3() );

            GeoMath.cross3( start_extrude_dir, s_right, s_dir );
            GeoMath.cross3( end_extrude_dir, e_right, e_dir );

            // 始点/終点の面の方向ベクトル
            const start_normal = GeoMath.normalize3( s_dir, GeoMath.createVector3() );
            const end_normal =   GeoMath.normalize3( e_dir, GeoMath.createVector3() );

            // 線の右方向ベクトル
            const normalized_right_dir =  GeoMath.normalize3( right_dir, GeoMath.createVector3() );

            // 下の2点を取得
            const start_bottom = gocs_start_bottom;
            const end_bottom = gocs_end_bottom;

            const start_top = gocs_start_top;
            const end_top = gocs_end_top;

            // bbox計算用
            const vert_x = [ start_top[0], end_top[0], start_bottom[0], end_bottom[0] ];
            const vert_y = [ start_top[1], end_top[1], start_bottom[1], end_bottom[1] ];
            const vert_z = [ start_top[2], end_top[2], start_bottom[2], end_bottom[2] ];

            // 1本の線のbbox
            const box_min_x = Math.min(...vert_x);
            const box_min_y = Math.min(...vert_y);
            const box_min_z = Math.min(...vert_z);

            const box_max_x = Math.max(...vert_x);
            const box_max_y = Math.max(...vert_y);
            const box_max_z = Math.max(...vert_z);

            // 1本の線のpivot
            const box_center_x = ( box_min_x + box_max_x) / 2;
            const box_center_y = ( box_min_y + box_max_y) / 2;
            const box_center_z = ( box_min_z + box_max_z) / 2;

            // 始点/終点の位置における線の進行度
            const start_dist = p0;
            const end_dist = p1;

            const prism_info :LinePrismInfo2 = {
                start_top: start_top,
                start_bottom: start_bottom,

                end_top: end_top,
                end_bottom: end_bottom,

                start_center: gocs_start_center,
                end_center: gocs_end_center,

                start_dist: start_dist,
                end_dist: end_dist,

                start_normal: start_normal,
                end_normal: end_normal,
                right_normal: normalized_right_dir,

                start_length: l0,
                end_length: l1,

                pivot: [ box_center_x, box_center_y, box_center_z],
                bbox: [ [box_min_x, box_min_y, box_min_z], [box_max_x, box_max_y, box_max_z] ]
            };

            this.vert_data.push( prism_info );
        }

        this.num_points = num_points;
    }
}



} // namespace AbstractLineEntity


const dst = GeoMath.createVector3();

//vector3の値をセットする
function
setVec3ToArray( vec: Vector3, array: [ x: number, y: number, z: number ] | Float32Array, index: number )
{
    array[index]     = vec[0];
    array[index + 1] = vec[1];
    array[index + 2] = vec[2];
}


//vector2の値をセットする
function
setVec2ToArray( vec: Vector2, array: [ x: number, y: number ] | Float32Array, index: number )
{
    array[index]     = vec[0];
    array[index + 1] = vec[1];
}



/**
 * 標高を足す前の点列
 */
interface BaseLine {

    /** 線の高度モードの高度で表した点列 */
    readonly line: SubdividedLine;

    /** line を絶対高度にしてから分割するか。line が頂点の列のとき true */
    readonly subdivides_absolute: boolean;

}


type LineSegment = [
    x0: number, y0: number, l0: number, p0: number,
    x1: number, y1: number, l1: number, p1: number
];

type SegmentData = {
    segment : LineSegment,
    line_number: number,
    // segment の x は元の線分の x にこの値を足したもの。BAKE のトリム解除判定で元の線分と比べるために使う
    x_offset: number,
}

type TrimLine = {
    segment_data: SegmentData;
    start_trim: boolean;
    end_trim: boolean;
}


type LineInfo = {
    line_data: LineSegment;
    pre_line_data: LineSegment
    next_line_data: LineSegment;
}




//1頂点の情報
type LineVertexData = {
    pos: Vector3,

    s_center: Vector3,
    e_center: Vector3,

    s_normal: Vector3,
    e_normal: Vector3, 
    r_normal: Vector3,

    progress: Vector2,
    side: number,

    length: Vector2,
}

//1本の線辺りの情報リスト
type LinePrismInfo = {
    start_top_right: Vector3,
    start_top_left: Vector3,
    start_bottom_right: Vector3,
    start_bottom_left: Vector3,

    end_top_right: Vector3,
    end_top_left: Vector3,
    end_bottom_right: Vector3,
    end_bottom_left: Vector3,

    start_center: Vector3,
    end_center: Vector3,

    start_dist: number,
    end_dist: number,

    right_normal: Vector3,
    start_normal: Vector3,
    end_normal: Vector3,

    pivot: Vector3,
    bbox: Vector3[]
}



type LinePrismInfo2 = {

    start_top: Vector3,
    start_bottom: Vector3,
    end_top: Vector3,
    end_bottom: Vector3,

    start_center: Vector3,
    end_center: Vector3,

    start_dist: number,
    end_dist: number,

    right_normal: Vector3,
    start_normal: Vector3,
    end_normal: Vector3,

    start_length: number,
    end_length: number,

    pivot: Vector3,
    bbox: Vector3[]
}




export default AbstractLineEntity;
