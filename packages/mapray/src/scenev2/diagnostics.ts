/**
 * シーンファイル v2 の警告と値の検査
 *
 * @module
 */

import type Scene from "../Scene";
import { MaprayError, LogCode, LogLevel, LogSource, describeValue, type LogItem } from "../MaprayError";

/** 警告の文頭 */
export const WARNING_PREFIX = "mapray: scene v2: ";

/** どのオブジェクトにも書け、読み込み時に無視されるキー */
export const COMMENT_KEY = "$comment";


/**
 * builder や context が保持するログ出力関数
 *
 * `feature` には値のキーの位置や参照先の id を入れ、同じ `code` の別の問題を見分けられるようにする。
 * `level` の既定は warning。
 */
export type LogSink = (message: string, code: LogCode, feature?: string, target?: LogItem["target"], level?: LogLevel) => void;

/** オブジェクトの独自の文字列変換を呼ばずに例外を説明する。 */
export function errorText(error: unknown): string {
    if (error instanceof Error && typeof error.message === "string") return error.message;
    if (error !== null && (typeof error === "object" || typeof error === "function")) {
        return "a non-Error object was thrown";
    }
    return typeof error === "string" || typeof error === "symbol" ? String(error) : describeValue(error);
}

/** Scene が無いときの出力先 (builder を通さずに作った GlobalClock など) */
export const warn: LogSink = message => {
    console.warn(WARNING_PREFIX + message);
};

/**
 * 非同期処理やコールバックにも渡せる、出力先が固定されたログ関数を生成する。
 *
 * エラーコードを付与して {@link Scene.log} に `LogSource.SCENE_FILE` で渡す。`scene` が未指定の場合は `console.warn` に出力する。
 *
 * @param scene  ログの出力先 Scene
 * @param url    ログに付与する Scene ファイルの URL
 */
export function createLogSink(scene?: Scene, url?: string): LogSink {
    return (message, code, feature, target, level) => {
        if (scene) {
            scene.log(new MaprayError(code, message, { feature, url, target, level }), LogSource.SCENE_FILE);
        } else {
            console.warn(WARNING_PREFIX + message);
        }
    };
}

/**
 * `action` の実行中に出たログを、`action` が終わってから配信する関数
 *
 * アニメーションの反映中にログのリスナーが結合を解除すると、Updater が解除済みの結合を更新して例外になるので、反映を囲む。
 */
export type LogBuffer = <T>(action: () => T) => T;

/** Scene が無いときの {@link LogBuffer}。ログは {@link warn} がその場で出す */
export const unbuffered: LogBuffer = action => action();

/** `scene` の Viewer にログを保留させる {@link LogBuffer} を生成する。 */
export function createLogBuffer(scene: Scene): LogBuffer {
    return action => scene.viewer.runLogBuffered(action);
}

/** リソース取得失敗時のエラーコードを返す。エラーコードを持たない例外は、JSON 構文エラーなら `parse_error`、それ以外は `fetch_error` とする */
export function loadFailureCode(error: unknown): LogCode {
    if (error instanceof MaprayError) return error.code;
    return error instanceof SyntaxError ? LogCode.PARSE_ERROR : LogCode.FETCH_ERROR;
}

/** 配列と null を除くオブジェクトかどうか */
export function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * 知らないキーをログに出す。
 *
 * @param where    ログの文に書くオブジェクトの位置
 * @param feature  ログの feature の基にするオブジェクトの位置 (省略時は where)
 */
export function warnUnknownKeys(
    obj: Record<string, unknown>,
    known: readonly string[],
    where: string,
    warning: LogSink = warn,
    feature: string = where,
): void {
    for (const key of Object.keys(obj)) {
        if (known.includes(key) || key === COMMENT_KEY) continue;
        warning("unknown key '" + key + "' in " + where + " is ignored", LogCode.UNKNOWN_KEY, feature + "." + key);
    }
}

/** 有限の数値かどうか */
export function isFiniteNumber(value: unknown): value is number {
    return typeof value === "number" && Number.isFinite(value);
}

/** [経度, 緯度, 高度] の配列かどうか */
export function isPosition(value: unknown): value is [number, number, number] {
    return Array.isArray(value) && value.length === 3 && value.every(isFiniteNumber);
}

/**
 * RFC 3339 の日時をミリ秒に直す。解釈できなければ undefined を返す。
 */
export function parseDateTime(value: unknown): number | undefined {
    if (typeof value !== "string") return undefined;
    const match = RFC3339.exec(value);
    if (!match) return undefined;
    const [year, month, day, hour, minute, second] = match.slice(1, 7).map(Number);
    const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
    const daysInMonth = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
    if (month < 1 || month > 12 || day < 1 || day > daysInMonth || hour > 23 || minute > 59 || second > 59) {
        return undefined;
    }
    let offset = 0;
    if (match[8] !== undefined) {
        const offsetHour = Number(match[9]);
        const offsetMinute = Number(match[10]);
        if (offsetHour > 23 || offsetMinute > 59) return undefined;
        offset = (match[8] === "-" ? -1 : 1) * (offsetHour * 60 + offsetMinute) * 60000;
    }
    // Date.parse は小文字の t と z を読めないブラウザがあるので、各部分から計算する。
    // Date.UTC は 0〜99 年を 1900 年代として扱うので、年は setUTCFullYear で設定する。
    const date = new Date(0);
    date.setUTCFullYear(year, month - 1, day);
    date.setUTCHours(hour, minute, second, match[7] === undefined ? 0 : Number((match[7] + "00").slice(0, 3)));
    return date.getTime() - offset;
}

const RFC3339 = /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(?:[Zz]|([+-])(\d{2}):(\d{2}))$/;

/** RFC 3339 日時の警告表示用説明 */
export const DATE_TIME_TEXT = "an RFC 3339 date-time with a time zone (e.g. \"2026-10-01T09:00:00Z\")";

/** id と名前に使える文字列か */
export function isValidName(value: unknown): value is string {
    return typeof value === "string" && value.length > 0 && !/[#/]/.test(value) && !/^[@$]/.test(value);
}

/** 同じ id の要素が後にある要素の番号。同じ id の要素は、後のものだけを使う。 */
export function supersededIndices(items: readonly unknown[]): Set<number> {
    const seen = new Set<string>();
    const superseded = new Set<number>();
    for (let index = items.length - 1; index >= 0; --index) {
        const item = items[index];
        if (!isPlainObject(item) || !isValidName(item.id)) continue;
        if (seen.has(item.id)) superseded.add(index);
        seen.add(item.id);
    }
    return superseded;
}

/** 名前の規則の警告表示用説明 */
export const NAME_TEXT = "a non-empty string without '#' or '/' that does not start with '@' or '$'";
