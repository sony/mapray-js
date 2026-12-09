import type Viewer from "./Viewer";
import type Entity from "./Entity";
import { MaprayError, LogCode, LogLevel, LogSource } from "./MaprayError";


/**
 * 描画の計算に渡す値を検査し、計算できない値なら `fallback` に置き換えて返す。
 *
 * float32 にしたとき有限でない値 (NaN・±Infinity・float32 の範囲外) を置き換え、
 * `invalid_value` の warning を 1 回出す。値が戻ったら印を消すので、また壊れたら出し直す。
 * JSDoc の想定範囲は検査しない。印は `subject` ごとに持つ。
 *
 * @param reported  警告を出した項目 (subject) の集合。持ち主のオブジェクトが保持する
 * @param viewer    警告の出し先
 * @param target    警告の対象 (値の持ち主)
 * @param feature   ログの `feature` (値を決める setter)
 * @param subject   ログの文で値を指す英語の名詞句。印の鍵も兼ねるので、検査の場所ごとに変える
 * @param value     計算に渡す値
 * @param fallback  `value` が float32 の有限値でないときに使う値 (項目の既定値、または式が決める値)
 * @param source    警告の `source`
 * @returns 計算に渡す値
 * @internal
 */
export function guardRenderValue( reported: Set<string>, viewer: Viewer, target: NonNullable<Viewer.LogItem["target"]>,
    feature: string, subject: string, value: number, fallback: number, source: LogSource = LogSource.RENDERING ): number
{
    if ( Number.isFinite( Math.fround( value ) ) ) {
        if ( reported.size !== 0 ) {
            reported.delete( subject );
        }
        return value;
    }
    if ( !reported.has( subject ) ) {
        reported.add( subject );
        viewer.log( new MaprayError( LogCode.INVALID_VALUE,
            subject + " is " + value + ", which rendering cannot compute; " + fallback + " is used instead",
            { level: LogLevel.WARNING, source, feature, target } ) );
    }
    return fallback;
}


/**
 * `value` の先頭 `count` 個の要素が、float32 に変換してもすべて有限か
 *
 * @internal
 */
export function hasFiniteComponents( value: Readonly<ArrayLike<number>>, count: number ): boolean
{
    for ( let i = 0; i < count; ++i ) {
        if ( !Number.isFinite( Math.fround( value[i] ) ) ) {
            return false;
        }
    }
    return true;
}


/**
 * 描画に `value` の代わりに `used` を使うなら warning でログに出し、`value` を使うなら印を消す
 *
 * @param entity   値の持ち主
 * @param feature  ログの `feature` (値を決める setter)
 * @param subject  ログの文で値を指す英語の名詞句。印の鍵も兼ねる
 * @param value    setter で保持した値
 * @param used     描画に使う値。`value` を使うなら `value` そのもの
 *
 * @internal
 */
export function reportVector( entity: Entity, feature: string, subject: string, value: Readonly<ArrayLike<number>>, used: Readonly<ArrayLike<number>> ): void
{
    if ( used === value ) {
        entity.__clearRenderValueLog( subject );
    }
    else {
        entity.__logRenderValueOnce( feature, subject, LogLevel.WARNING, LogCode.INVALID_VALUE,
            subject + " is [" + Array.from( value ).join( ", " ) + "], which rendering cannot compute; [" + Array.from( used ).join( ", " ) + "] is used instead" );
    }
}
