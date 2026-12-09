import type WaterPainter from "./WaterPainter";
import type WaterPolygonEntityVisualizer from "./WaterPolygonEntityVisualizer";


// 水面の各機能の実効値を、設定した値・描画品質・水域の種類から決める。
//
// 品質と水域の種類は設定した値を書き換えない。ここで上限を掛けるだけなので、水域
// プリセット・個別の setter・品質を呼ぶ順序に依らず同じ結果になり、品質を戻すと
// 設定した値がそのまま戻る (Atmosphere.setQuality と同じ方針)。品質がライブラリ
// 既定値を setter 経由で書き込むと、プリセットの後に品質を当てたときにプリセットの
// 集光・白波が既定値に戻り、minimal の後の setWindSpeed で白波が戻ってしまう。
//
// uniform・追加パスの要否と解像度・汀線マップを作るか・作成待ちの報告は、どれも
// resolve() の結果だけを読む。判定を読み手ごとに書くと、どこか 1 箇所だけ外洋や
// 品質の扱いが食い違う。


/** 波の本数の上限。水面シェーダーの WAVE_COUNT (water_wave.glsl) と揃える。 */
export const WAVE_COUNT_MAX = 16;

/** 画面空間反射のステップ数の上限。水面シェーダーの SSR_STEPS_MAX と揃える。 */
export const REFLECTION_STEPS_MAX = 64;


/**
 * 描画品質ごとの機能の上限と、書き込み先のテクスチャの解像度・頻度。
 *
 * @internal
 */
export interface QualityValues {

    /** 画面空間反射のステップ数の上限。設定したステップ数をこれで頭打ちにする。0 で探索しない。 */
    reflection_steps: number;

    /** 屈折 (水底の透け) を描くか。 */
    refraction: boolean;

    /** コースティクスを描くか。 */
    caustics: boolean;

    /** 白波を描くか。止めると汀線際の泡も出ない (水面シェーダーが白波の量で両方を掛ける)。 */
    whitecaps: boolean;

    /** 泡の履歴 (追加パス) を持つか。 */
    foam_history: boolean;

    /** 泡マップの一辺 [px]。 */
    foam_size: number;

    /** 泡マップを作り直す頻度 [Hz]。 */
    foam_rate_hz: number;

    /** 岸に打ち寄せる波と汀線際の泡を描くか。 */
    shore_foam: boolean;

    /**
     * 評価する波の本数 [1, 16]。表は長波から並ぶので、削るのは短い風波から
     * (うねりは残る)。
     */
    wave_count: number;

    /**
     * Gerstner の自己変位を解くか。
     *
     * 不動点反復で波の場を 2-3 回評価するので重い。false でも見た目の急峻度は
     * 保たれ、warp 近似の経路にフォールバックするだけなので破綻はしない。
     */
    wave_self_disp: boolean;

}


/**
 * 水域の種類が持たない機能。品質より強く、どの品質でも戻らない。
 *
 * @internal
 */
export interface UsageCaps {

    /** 画面空間反射を探すか。外洋は映り込む物が視界に無い。 */
    reflection: boolean;

    /** コースティクスを持つか。外洋は水底が見えない。 */
    caustics: boolean;

    /** 汀線マップを作るか。汀線波・汀線際の泡・マップに書き込んだ水深はこれに乗る。 */
    shore_map: boolean;

    /** 泡マップの一辺の上限 [px]。 */
    foam_size_max: number;

}


/**
 * 実効値。
 *
 * @internal
 */
export interface Values {

    /** 画面空間反射のステップ数。0 で探索しない。 */
    reflection_steps: number;

    water_refraction: number;
    water_caustics: number;
    foam_strength: number;
    foam_life: number;

    /** 岸に打ち寄せる波の強さ。 */
    shore_waves: number;

    /** 汀線際の泡の量。 */
    foam_shore: number;

    foam_size: number;
    foam_rate_hz: number;
    wave_count: number;
    wave_self_disp: boolean;

    /** 汀線マップを作って引くか。 */
    shore_map: boolean;

    /** 泡の履歴の追加パスを走らせるか。 */
    foam_pass: boolean;

}


/**
 * 描画品質ごとの値。
 *
 * high の反射のステップ数は上限そのもの。既定のステップ数 (40) より上を設定したときに、品質が
 * それを黙って切り詰めないようにする。
 */
export const QUALITY_VALUES: Readonly<Record<WaterPolygonEntityVisualizer.Quality,
                                             Readonly<QualityValues>>> = Object.freeze( {

    minimal: Object.freeze( {
        reflection_steps: 0,
        refraction:       false,
        caustics:         false,
        whitecaps:        false,
        foam_history:     false,
        foam_size:        256,
        foam_rate_hz:     10,
        shore_foam:       false,
        wave_count:       6,
        wave_self_disp:   false,
    } ),

    low: Object.freeze( {
        reflection_steps: 20,
        refraction:       false,
        caustics:         false,
        whitecaps:        true,
        foam_history:     false,
        foam_size:        256,
        foam_rate_hz:     10,
        shore_foam:       false,
        wave_count:       8,
        wave_self_disp:   false,
    } ),

    medium: Object.freeze( {
        reflection_steps: 20,
        refraction:       true,
        caustics:         false,
        whitecaps:        true,
        foam_history:     true,
        foam_size:        256,
        foam_rate_hz:     10,
        shore_foam:       true,
        wave_count:       12,
        wave_self_disp:   false,
    } ),

    high: Object.freeze( {
        reflection_steps: REFLECTION_STEPS_MAX,
        refraction:       true,
        caustics:         true,
        whitecaps:        true,
        foam_history:     true,
        foam_size:        512,
        foam_rate_hz:     20,
        shore_foam:       true,
        wave_count:       WAVE_COUNT_MAX,
        wave_self_disp:   true,
    } ),

} );


/**
 * 水域の種類ごとの上限。
 *
 * 外洋の泡マップは、うねりのスケールに対して細かい必要が無いので品質に依らず 256。
 */
export const USAGE_CAPS: Readonly<Record<WaterPolygonEntityVisualizer.Usage,
                                         Readonly<UsageCaps>>> = Object.freeze( {

    shore: Object.freeze( {
        reflection:    true,
        caustics:      true,
        shore_map:     true,
        foam_size_max: Infinity,
    } ),

    offshore: Object.freeze( {
        reflection:    false,
        caustics:      false,
        shore_map:     false,
        foam_size_max: 256,
    } ),

} );


export function create(): Values
{
    return {
        reflection_steps: 0,
        water_refraction: 0,
        water_caustics:   0,
        foam_strength:    0,
        foam_life:        0,
        shore_waves:      0,
        foam_shore:       0,
        foam_size:        0,
        foam_rate_hz:     0,
        wave_count:       0,
        wave_self_disp:   false,
        shore_map:        false,
        foam_pass:        false,
    };
}


/**
 * 実効値を dst へ書く。
 *
 * @param water             設定した値 (setter とプリセットが書いたもの)
 * @param reflection_steps  設定した反射のステップ数
 * @param quality           描画品質
 * @param caps              水域の種類の上限
 * @param dst               書き込み先
 */
export function resolve( water: Readonly<WaterPainter.WaterShaderWaterParameter>,
                         reflection_steps: number,
                         quality: Readonly<QualityValues>,
                         caps: Readonly<UsageCaps>,
                         dst: Values ): Values
{
    dst.reflection_steps = caps.reflection ? Math.min( reflection_steps, quality.reflection_steps ) : 0;

    const refraction = quality.refraction ? water.water_refraction : 0.0;
    dst.water_refraction = refraction;

    // 集光は水面シェーダーの屈折の分岐の中でしか読まれない。
    dst.water_caustics = ( caps.caustics && quality.caustics && refraction > 0.0 ) ? water.water_caustics : 0.0;

    const shore = caps.shore_map && quality.shore_foam;
    dst.shore_waves = shore ? water.water_shore_waves : 0.0;
    dst.foam_shore  = shore ? water.foam_shore : 0.0;
    dst.shore_map   = caps.shore_map;

    const foam_strength = quality.whitecaps ? water.foam_strength : 0.0;
    const foam_life     = quality.foam_history ? water.foam_life : 0.0;
    dst.foam_strength = foam_strength;
    dst.foam_life     = foam_life;
    dst.foam_pass     = ( foam_strength > 0.0 || dst.foam_shore > 0.0 ) && foam_life > 0.0;

    dst.foam_size      = Math.min( quality.foam_size, caps.foam_size_max );
    dst.foam_rate_hz   = quality.foam_rate_hz;
    dst.wave_count     = quality.wave_count;
    dst.wave_self_disp = quality.wave_self_disp;

    return dst;
}


/**
 * 可視の水面シェーダーを組み分ける種類。
 *
 * 品質と水域の種類が持たない機能は、設定した値に依らず {@link resolve} が 0 にする。その計算と
 * 入力をコンパイル時に落とす。設定した値からは決めない (スライダーを 0 にするたびに
 * シェーダーを組み直すことになる)。
 *
 * @internal
 */
export interface ShaderVariant {

    /** キャッシュのキー。 */
    key: string;

    /** 水面のフラグメントシェーダーのマクロ (GLSL と WGSL の両方)。 */
    defines: { readonly [name: string]: string };

}


export function shaderVariant( quality: Readonly<QualityValues>,
                               caps: Readonly<UsageCaps> ): ShaderVariant
{
    const shore_waves = caps.shore_map && quality.shore_foam;
    const flags: [ string, boolean ][] = [
        [ "WATER_SSR",          caps.reflection && quality.reflection_steps > 0 ],
        [ "WATER_REFRACTION",   quality.refraction ],
        [ "WATER_CAUSTICS",     caps.caustics && quality.caustics && quality.refraction ],
        [ "WATER_SHORE_WAVES",  shore_waves ],
        // 泡の量は白波と汀線際の泡の和なので、どちらも無ければ泡そのものが出ない。
        [ "WATER_FOAM",         quality.whitecaps || shore_waves ],
        [ "WATER_FOAM_HISTORY", quality.foam_history ],
        [ "WATER_SELF_DISP",    quality.wave_self_disp ],
    ];
    let key = "";
    const defines: { [name: string]: string } = {};
    for ( const [ name, on ] of flags ) {
        key          += on ? "1" : "0";
        defines[name] = on ? "1" : "0";
    }
    key += "w" + quality.wave_count;
    defines.WATER_WAVE_LOOP = String( quality.wave_count );
    return { key, defines: Object.freeze( defines ) };
}
