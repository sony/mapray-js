import type Tiles3DStyle from "./Tiles3DStyle";

/**
 * feature-style テクスチャの 2D レイアウト。幅 `min(count, max_size)`、高さ `ceil(count / width)` の row-major で、高さも `max_size` を超えるぶんは打ち切って `dropped` を返す (呼び出し側が警告する)。
 * シェーダーは `textureSize(sampler,0).x` を幅に `ivec2(fid % w, fid / w)` で同じ texel を引くので、この配置と一致させること。
 */
export interface StyleTexLayout {
    /** テクスチャ幅 (texel)。 */
    width: number;
    /** テクスチャ高さ (texel)。 */
    height: number;
    /** 実際にテクスチャへ書ける feature 数 (`count` か上限で打ち切った値)。 */
    usable_count: number;
    /** 上限超過で捨てた feature 数 (通常 0)。 */
    dropped: number;
}


/**
 * style テクスチャの高さの上限 (行)。{@link maxStyleFeatureCount} の導出に使う。
 */
const MAX_STYLE_TEX_ROWS = 64;


/**
 * style テクスチャに載せられる feature 数の上限。
 *
 * feature ID は第三者データで、頂点 1 個の値で feature 数を膨らませられる。
 * 幅 `max_size` の全面 (16384²、RGBA8 で 1 GiB) までは許さない。
 * 高さを {@link MAX_STYLE_TEX_ROWS} 行までに抑える。
 *
 * @param max_size  GPU の最大テクスチャ一辺 (`gl.MAX_TEXTURE_SIZE`)
 */
export function maxStyleFeatureCount( max_size: number ): number
{
    const size = Math.max( 1, Math.floor( max_size ) );
    return size * Math.min( size, MAX_STYLE_TEX_ROWS );
}


/**
 * feature 数と最大テクスチャサイズから 2D レイアウトを決める。
 * @param count  feature 数 (>= 0)
 * @param max_size  GPU の最大テクスチャ一辺 (`gl.MAX_TEXTURE_SIZE`)
 */
export function styleTexLayout( count: number, max_size: number ): StyleTexLayout
{
    const width = Math.max( 1, Math.min( count, max_size ) );
    let height = Math.max( 1, Math.ceil( count / width ) );
    let usable_count = count;
    let dropped = 0;
    if ( height > max_size ) {
        height = max_size;
        usable_count = width * height;
        dropped = count - usable_count;
    }
    return { width, height, usable_count, dropped };
}


/**
 * feature 単位の評価の失敗の種類。
 *
 * - `"evaluation"`: 式の評価 (または属性の読み出し) が例外を投げた
 * - `"color"`: `color` が色 (vec4) でない値を返した
 */
export type StyleTexelErrorKind = "evaluation" | "color";


/** feature 単位の評価の失敗を受け取る。失敗した feature は既定値で塗られた後に呼ばれる。 */
export type StyleTexelErrorHandler = ( kind: StyleTexelErrorKind, detail: unknown ) => void;


/** 評価に失敗した feature の texel。Styling の既定値 (show: true、color: 白) */
const DEFAULT_TEXEL: readonly [ number, number, number, number ] = [ 255, 255, 255, 255 ];


/**
 * feature ごとに style を評価し、feature-style テクスチャ用の RGBA8 データを作る。
 *
 * texel の並びは {@link styleTexLayout} の row-major 配置 (`fid = y*width + x`)。
 * alpha は `show === false` のとき 0 とし、シェーダ側で discard させる。
 * 評価に失敗した feature だけを既定値にし、他の feature の評価は続ける ({@link featureStyleTexel})。
 * feature の中では、show の失敗は表示・白にし (color は評価しない)、color の失敗は show の結果を保って白にする。
 *
 * @param count  feature 数
 * @param get_feature_properties  feature_id → 属性 (undefined なら空扱い)
 * @param style  適用する Tiles3DStyle
 * @param max_size  GPU の最大テクスチャ一辺
 * @param get_state  feature_id → feature-state (省略可。式の `${state.X}` 用)
 * @param on_error  評価に失敗した feature ごとに呼ぶ (省略可)
 */
export function buildStyleTexelData(
    count: number,
    get_feature_properties: ( fid: number ) => Record<string, unknown> | undefined,
    style: Tiles3DStyle,
    max_size: number,
    get_state?: ( fid: number ) => Tiles3DStyle.State | undefined,
    on_error?: StyleTexelErrorHandler,
): { data: Uint8ClampedArray; layout: StyleTexLayout; has_translucent: boolean }
{
    const layout = styleTexLayout( count, max_size );
    const data = new Uint8ClampedArray( layout.width * layout.height * 4 );
    let has_translucent = false;
    for ( let fid = 0; fid < layout.usable_count; ++fid ) {
        const rgba = featureStyleTexel( style, get_feature_properties, fid, get_state?.( fid ), on_error );
        const base = fid * 4;
        data[base]     = rgba[0];
        data[base + 1] = rgba[1];
        data[base + 2] = rgba[2];
        data[base + 3] = rgba[3];
        if ( isTranslucentAlpha( rgba[3] ) ) {
            has_translucent = true;
        }
    }
    return { data, layout, has_translucent };
}


/**
 * feature_id の属性を読んで 1 feature 分の texel を求める。属性の読み出しが投げても
 * {@link styleTexel} と同じく既定値にする (属性は第三者データのデコード結果)。
 */
export function featureStyleTexel(
    style: Tiles3DStyle,
    get_feature_properties: ( fid: number ) => Record<string, unknown> | undefined,
    fid: number,
    state?: Tiles3DStyle.State,
    on_error?: StyleTexelErrorHandler,
): [ number, number, number, number ]
{
    let props: Record<string, unknown>;
    try {
        props = get_feature_properties( fid ) ?? {};
    }
    catch ( error ) {
        on_error?.( "evaluation", error );
        return [ ...DEFAULT_TEXEL ];
    }
    return styleTexel( style, props, state, on_error );
}


/**
 * texel の alpha が半透明合成を要求するか。
 * 255 は不透明、0 は `show === false` (シェーダで discard) なのでどちらも合成不要。
 */
export function isTranslucentAlpha( alpha: number ): boolean
{
    return alpha > 0 && alpha < 255;
}


/**
 * 1 フィーチャー分の RGBA8 (0..255) を style + state から求める。
 * alpha==0 は `show===false` (シェーダで discard)。部分更新 (feature-state) でも使う。
 *
 * `show` の評価が投げたら show と color の両方を既定値 (表示・白) に、他のプロパティの評価が
 * 投げたか `color` が色でない値を返したら color だけを白にし、`on_error` を呼ぶ。例外は外へ出さない。
 */
export function styleTexel(
    style: Tiles3DStyle,
    props: Record<string, unknown>,
    state?: Tiles3DStyle.State,
    on_error?: StyleTexelErrorHandler,
): [ number, number, number, number ]
{
    const r = style.evaluatePerProperty( props, state, error => on_error?.( "evaluation", error ) );
    let c: ArrayLike<number> = r.color;
    if ( !_isColor( c ) ) {
        on_error?.( "color", c );
        c = [ 1, 1, 1, 1 ];
    }
    return [
        Math.max( 0, Math.min( 255, Math.round( c[0] * 255 ) ) ),
        Math.max( 0, Math.min( 255, Math.round( c[1] * 255 ) ) ),
        Math.max( 0, Math.min( 255, Math.round( c[2] * 255 ) ) ),
        r.show ? Math.max( 0, Math.min( 255, Math.round( c[3] * 255 ) ) ) : 0,
    ];
}


/**
 * 色か。`Tiles3DStyle.Result.color` は `Vector4` なので、長さ 4 の有限な数値配列を色とする (式の vec4 と Array は区別しない)。
 * NaN / Infinity を通すと Uint8ClampedArray で 0 や 255 に丸められ、alpha 0 で黙って消えたり色が飛んだりする。
 */
function _isColor( value: unknown ): boolean
{
    return Array.isArray( value ) && value.length === 4 &&
        value.every( v => typeof v === "number" && Number.isFinite( v ) );
}
