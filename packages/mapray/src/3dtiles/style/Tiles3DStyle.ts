import { Vector2, Vector3, Vector4 } from "../../GeoMath";
import Tiles3DStyleExpression, { PropertyResolver, styleVector, toPublicStyleValue } from "./Tiles3DStyleExpression";


const hasOwn = Object.prototype.hasOwnProperty;


/**
 * OGC 3D Tiles Style (Declarative Styling)
 *
 * フィーチャーのプロパティから表示可否・色などを算出する。スタイル JSON と式の文法は
 * 3D Tiles の Styling 仕様に従う。仕様は式の評価に失敗したときの扱いを定めていないので、
 * 描画時の扱い (`show` が失敗した feature は表示・白に、`color` だけが失敗した feature は色だけ白にする)
 * は Mapray 独自である。描画に適用されるのは `color` と
 * `show` だけである。`pointSize` と `meta` は {@link Tiles3DStyle.evaluate} の戻り値には
 * 入るが、{@link Tiles3DScene} はメッシュのみを描くため反映されない。
 *
 * 式はスタイル・利用者の入力・タイルのデータから来るので、画面が止まらないように大きさを制限し、超えると例外にする。
 * 式の長さとネストの深さ、`regExp()` の pattern と照合する文字列の長さに上限がある。
 * `regExp()` はさらに、後方参照、量指定子か選択 (`|`) を中に持つ群の繰り返し (`(a+)+` など)、
 * 2 個を超える繰り返しの量指定子 (`{4}` のような回数の決まったものは数えない)、
 * 選択と省略できる要素の組み合わせが 1024 を超える pattern を受け付けない。
 * 照合する文字列の上限は、照合に時間の掛かる pattern ほど短い (`.*x.*y` なら 256 文字)。
 *
 * ```ts
 * const style = mapray.Tiles3DStyle.fromJson( {
 *     show:  "${bldg:measuredHeight} > 0",
 *     color: { conditions: [
 *         [ "${bldg:measuredHeight} >= 60", "color('red')" ],
 *         [ "true", "color('#8fb7d6')" ],
 *     ] },
 * } );
 * const { show, color } = style.evaluate( props );
 * ```
 *
 * @see {@link mapray.Tiles3DScene.setStyle}
 */
class Tiles3DStyle {

    private _defines: Map<string, Tiles3DStyleExpression>;

    private _show?: Tiles3DStyle.ValueExpression;

    private _color?: Tiles3DStyle.ValueExpression;

    private _point_size?: Tiles3DStyle.ValueExpression;

    private _meta: Map<string, Tiles3DStyleExpression>;


    private constructor()
    {
        this._defines = new Map();
        this._meta = new Map();
    }


    /**
     * スタイル JSON から {@link Tiles3DStyle} を生成する。
     *
     * 描画に適用されるのは `color` と `show` だけである。`pointSize` / `meta` を含む
     * スタイルは、それらが描画に使われない旨を 1 度だけ警告する。
     *
     * @param json  OGC 3D Tiles Style JSON (`show` / `color` / `pointSize` / `meta` / `defines`)
     */
    static fromJson( json: Tiles3DStyle.StyleJson ): Tiles3DStyle
    {
        const style = new Tiles3DStyle();

        _warnUnappliedProperties( json );

        if ( json.defines ) {
            for ( const name of Object.keys( json.defines ) ) {
                style._defines.set( name, Tiles3DStyleExpression.parse( json.defines[name] ) );
            }
        }

        style._show       = _compileValue( json.show );
        style._color      = _compileValue( json.color );
        style._point_size = _compileValue( json.pointSize );

        if ( json.meta ) {
            for ( const name of Object.keys( json.meta ) ) {
                style._meta.set( name, Tiles3DStyleExpression.parse( json.meta[name] ) );
            }
        }

        return style;
    }


    /**
     * フィーチャーのプロパティに対してスタイルを評価する。
     *
     * 式の評価に失敗したとき、`show` が真偽値でないとき、`color` が長さ 4 の有限な数値の配列でないときは例外を投げる。
     *
     * @param props  フィーチャーのプロパティ (名前 → 値)。値は {@link Tiles3DStyle.Value} に限る
     * @param state  フィーチャー状態 (hover/select 等)。式から `${state.NAME}` で参照できる
     *              (mapray 拡張)。動的ハイライトに使う。例:
     *              `color: "${state.selected} === true ? color('yellow') : color('blue')"`
     */
    evaluate( props: Record<string, Tiles3DStyle.Value>, state?: Tiles3DStyle.State ): Tiles3DStyle.Result
    {
        const resolve = this._createResolver( props, state );

        const show = this._evaluateShow( resolve );
        const color = this._evaluateColor( resolve );
        // 描画側は色でない値を白に置き換えるので、例外にするのは evaluate だけ
        if ( !_isColor( color ) ) {
            throw new Error( `color evaluated to ${_describe( color )}, not a vec4` );
        }
        const result: Tiles3DStyle.Result = { show, color: toPublicStyleValue( color ) as Vector4 };

        if ( this._point_size !== undefined ) {
            result.point_size = this._evaluatePointSize( this._point_size, resolve );
        }

        if ( this._meta.size > 0 ) {
            const meta: Record<string, Tiles3DStyle.Value> = {};
            for ( const [ name, expr ] of this._meta ) {
                _setMeta( meta, name, toPublicStyleValue( expr.evaluate( resolve ) ) );
            }
            result.meta = meta;
        }

        return result;
    }


    /**
     * {@link evaluate} と同じだが、評価に失敗したプロパティだけを既定値にして `on_error` を呼び、例外を投げない。
     *
     * 既定値は color が白、pointSize が 1、meta の各値が undefined。
     * ただし `show` が失敗したときだけは特例で、他のプロパティを評価せず、既定値 (表示・白) を返す。
     * `color` の評価が例外を投げたときは、`show` の結果を保ったまま color だけを白にする。
     * 色でない値が返った場合はそのまま返し、描画側で `show` の結果を保ったまま白に置き換える。
     *
     * @param props     フィーチャーのプロパティ
     * @param state     フィーチャー状態
     * @param on_error  失敗したプロパティごとに、投げられた例外を受け取る
     *
     * @internal
     */
    evaluatePerProperty( props: Record<string, unknown>, state: Tiles3DStyle.State | undefined,
                         on_error: ( error: unknown ) => void ): Tiles3DStyle.Result
    {
        const resolve = this._createResolver( props, state );
        const white = (): Vector4 => styleVector( [ 1, 1, 1, 1 ] ) as Vector4;

        let show: boolean;
        try {
            show = this._evaluateShow( resolve );
        }
        catch ( error ) {
            on_error( error );
            return { show: true, color: white() };
        }

        let color: Vector4;
        try {
            color = this._evaluateColor( resolve );
        }
        catch ( error ) {
            on_error( error );
            color = white();
        }

        const result: Tiles3DStyle.Result = { show, color };

        if ( this._point_size !== undefined ) {
            try {
                result.point_size = this._evaluatePointSize( this._point_size, resolve );
            }
            catch ( error ) {
                on_error( error );
                result.point_size = 1;
            }
        }

        if ( this._meta.size > 0 ) {
            const meta: Record<string, unknown> = {};
            for ( const [ name, expr ] of this._meta ) {
                try {
                    _setMeta( meta, name, expr.evaluate( resolve ) );
                }
                catch ( error ) {
                    on_error( error );
                    _setMeta( meta, name, undefined );
                }
            }
            // 内部の評価なので、ベクトルは印付きの配列のまま (描画の経路だけが使う)
            result.meta = meta as Record<string, Tiles3DStyle.Value>;
        }

        return result;
    }


    private _createResolver( props: Record<string, unknown>, state: Tiles3DStyle.State | undefined ): PropertyResolver
    {
        // define は他 define を参照できない。`state` は予約名前空間。
        const raw_resolve = ( name: string ): unknown => {
            if ( state != null && ( name === "state" || name.startsWith( "state." ) ) ) {
                const key = name.slice( "state.".length );
                return name === "state" ? state : ( hasOwn.call( state, key ) ? state[key] : undefined );
            }
            // `constructor` 等の継承プロパティを feature のプロパティとして読まない
            return props != null && hasOwn.call( props, name ) ? props[name] : undefined;
        };
        return ( name: string ): unknown => {
            const def = this._defines.get( name );
            return def ? def.evaluate( raw_resolve ) : raw_resolve( name );
        };
    }


    private _evaluateShow( resolve: PropertyResolver ): boolean
    {
        // どの条件にも当たらない conditions は undefined。show の既定 (true) へ fall back する。
        const show_value = this._show === undefined ? undefined : _evalValue( this._show, resolve );
        const show = this._show === undefined || ( this._show.kind === "conditions" && show_value === undefined )
            ? true : show_value;
        // Styling「Styling features」: show は真偽値に評価される式 (暗黙の型変換はしない)
        if ( typeof show !== "boolean" ) {
            throw new Error( `show evaluated to ${_describe( show )}, not a boolean` );
        }
        return show;
    }


    private _evaluateColor( resolve: PropertyResolver ): Vector4
    {
        return this._color === undefined
            ? styleVector( [ 1, 1, 1, 1 ] ) as Vector4
            : ( _evalValue( this._color, resolve ) as Vector4 ) ?? ( styleVector( [ 1, 1, 1, 1 ] ) as Vector4 );
    }


    private _evaluatePointSize( point_size: Tiles3DStyle.ValueExpression, resolve: PropertyResolver ): number
    {
        // Styling「Point Cloud」: 既定は 1.0。数値以外は変換しない (Type conversions)
        const size = _evalValue( point_size, resolve );
        if ( size !== undefined && typeof size !== "number" ) {
            throw new Error( `pointSize evaluated to ${_describe( size )}, not a number` );
        }
        return size ?? 1;
    }

}



namespace Tiles3DStyle {

/**
 * スタイル JSON。値は式文字列、または `conditions` 形式。
 *
 * 描画に反映されるのは `color` と `show` のみ。`pointSize` / `meta` は
 * {@link Tiles3DStyle.evaluate} から読めるが描画には効かない。
 */
export interface StyleJson {
    /** 表示するか。省略時は表示する。 */
    show?:      string | boolean | ConditionsJson;
    /** フィーチャーの色。省略時は白。 */
    color?:     string | ConditionsJson;
    /** 点の大きさ。評価はするが、メッシュ描画には適用されない。 */
    pointSize?: string | number | ConditionsJson;
    /** アプリケーション向けの付加値。評価はするが、描画には適用されない。 */
    meta?:      Record<string, string>;
    /** 式から名前で参照する定義。定義同士は参照できない。 */
    defines?:   Record<string, string>;
    // 上位互換: mapray 独自拡張は extensions.MAPRAY_style に置く (現状は未解釈)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    extensions?: Record<string, any>;
}

export interface ConditionsJson {
    /** `[ [条件式, 値式], ... ]`。上から評価し最初に真になった値を採用する。 */
    conditions: Array<[ string, string ]>;
}

/** {@link Tiles3DStyle.evaluate} の戻り値。 */
export interface Result {
    /** 表示するか */
    show:        boolean;
    /** RGBA (各成分 0..1、sRGB の表示色。描画時にシェーダーが線形化する)。長さ 4 の有限な数値配列である。 */
    color:       Vector4;
    /** `pointSize` を評価した値。描画には使わない。 */
    point_size?: number;
    /** `meta` を評価した値。描画には使わない。 */
    meta?:       Record<string, Value>;
}

/**
 * 式の値 (OGC 3D Tiles Styling の Types)。
 *
 * ベクトル (`vec2`〜`vec4`) と色は数値の配列で表す (色は各成分 0〜1 の RGBA)。
 * {@link Tiles3DStyle.evaluate} の戻り値では、ベクトルと式の配列はどちらも配列になり、見分けられない。
 * プロパティの値がオブジェクトなら、式の値もそのオブジェクトになる。
 */
export type Value = boolean | number | string | null | undefined | RegExp | Vector2 | Vector3 | Vector4 | readonly Value[] | { readonly [name: string]: Value };

/**
 * フィーチャー状態 (feature-state)。hover/select 等の動的な値を保持し、式から
 * `${state.NAME}` で参照する。値は真偽値・数値・文字列など {@link Tiles3DStyle.Value} に限る。
 */
export type State = Record<string, Value>;

/**
 * コンパイル済みの値式: 単一式、または条件分岐の配列。
 *
 * `fromJson` が作る内部表現で、公開シグネチャには現れない。
 *
 * @internal
 */
export type ValueExpression =
    | { kind: "expr"; expr: Tiles3DStyleExpression }
    | { kind: "conditions"; conditions: Array<[ Tiles3DStyleExpression, Tiles3DStyleExpression ]> };

} // namespace Tiles3DStyle



/**
 * 解釈はするが描画に適用されないプロパティを警告する (スタイル 1 つにつき 1 回)。
 *
 * `styleTexel()` が読むのは `color` と `show` だけ。OGC Style の `pointSize` /
 * `meta` は評価するが描画には使わないので、警告を出す。
 */
function _warnUnappliedProperties( json: Tiles3DStyle.StyleJson ): void
{
    const ignored: string[] = [];
    if ( json.pointSize !== undefined ) {
        ignored.push( "pointSize" );
    }
    if ( json.meta !== undefined ) {
        ignored.push( "meta" );
    }
    if ( ignored.length === 0 ) {
        return;
    }
    // eslint-disable-next-line no-console
    console.warn(
        `mapray: Tiles3DStyle: ${ignored.join( " / " )} is evaluated but not applied to rendering; ` +
        `only color and show affect the drawn tiles.`
    );
}


/** `show` / `color` / `pointSize` の値をコンパイルする。 */
function _compileValue( value: string | number | boolean | Tiles3DStyle.ConditionsJson | null | undefined ): Tiles3DStyle.ValueExpression | undefined
{
    if ( value === undefined ) {
        return undefined;
    }
    if ( value === null || typeof value === "object" ) {
        // style.conditions.schema.json: conditions が undefined / null / 空のオブジェクトなら結果は undefined
        const list = value === null ? undefined : ( value as Tiles3DStyle.ConditionsJson ).conditions as unknown;
        if ( list === undefined || list === null || ( typeof list === "object" && !Array.isArray( list ) && Object.keys( list ).length === 0 ) ) {
            return { kind: "conditions", conditions: [] };
        }
        if ( !Array.isArray( list ) ) {
            throw new Error( "conditions must be an array of [condition, expression] pairs" );
        }
        const conditions = list.map( ( pair: unknown, i: number ) => {
            // style.conditions.condition.schema.json: 式の文字列が 2 つ
            if ( !Array.isArray( pair ) || pair.length !== 2 || typeof pair[0] !== "string" || typeof pair[1] !== "string" ) {
                throw new Error( `conditions[${i}] must be a pair of expression strings [condition, expression]` );
            }
            return [ Tiles3DStyleExpression.parse( pair[0] ), Tiles3DStyleExpression.parse( pair[1] ) ] as [ Tiles3DStyleExpression, Tiles3DStyleExpression ];
        } );
        return { kind: "conditions", conditions };
    }
    // 文字列は式、数値/真偽値はリテラルとして式化
    const source = typeof value === "string" ? value : String( value );
    return { kind: "expr", expr: Tiles3DStyleExpression.parse( source ) };
}


// meta の名前はアプリが付ける。`__proto__` を代入すると setter が働くので own property として定義する
function _setMeta( meta: Record<string, unknown>, name: string, value: unknown ): void
{
    // defineProperty は遅いので、setter の掛かる名前だけに使う
    if ( name === "__proto__" ) {
        Object.defineProperty( meta, name, { value, enumerable: true, writable: true, configurable: true } );
    }
    else {
        meta[name] = value;
    }
}


function _isColor( value: unknown ): boolean
{
    return Array.isArray( value ) && value.length === 4 &&
        value.every( v => typeof v === "number" && Number.isFinite( v ) );
}


/** エラー文に載せる値の型名。値そのものは第三者データなので載せない。 */
function _describe( value: unknown ): string
{
    return value === null ? "null" : Array.isArray( value ) ? "an array" : typeof value;
}


function _evalValue( value: Tiles3DStyle.ValueExpression, resolve: PropertyResolver ): unknown
{
    if ( value.kind === "expr" ) {
        return value.expr.evaluate( resolve );
    }
    for ( const [ cond, val ] of value.conditions ) {
        const test = cond.evaluate( resolve );
        // style.conditions.schema.json: "A series of boolean conditions"
        if ( typeof test !== "boolean" ) {
            throw new Error( `a condition evaluated to ${_describe( test )}, not a boolean` );
        }
        if ( test ) {
            return val.evaluate( resolve );
        }
    }
    return undefined;
}



export default Tiles3DStyle;
