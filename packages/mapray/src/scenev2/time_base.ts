/**
 * Scene ファイル v2 の時刻の換算
 * @module
 */

import { DATE_TIME_TEXT, isFiniteNumber, parseDateTime } from "./diagnostics";

/** 日時とシーン時刻 [秒] の換算。 */
class TimeBase {
    /**
     * @param _zero_ms シーン時刻 0 秒の日時 [ms]。省略時は日時を換算できない。
     * @param _kind データの日時、またはアニメーションの先頭からの秒数
     */
    constructor(
        private readonly _zero_ms?: number,
        private readonly _kind: TimeBase.Kind = "date",
    ) {}

    /** 日時を換算できるか。 */
    get hasEpoch(): boolean { return this._zero_ms !== undefined; }

    /** シーン時刻 [秒] を日時に直す。epoch が無ければ undefined。 */
    toDate(time: number): Date | undefined {
        if (this._zero_ms === undefined) return undefined;
        const ms = this._zero_ms + time * 1000;
        const rounded = Math.round(ms);
        // 整数ミリ秒から換算した秒数だけ補正し、ミリ秒未満の入力の切り捨ては維持する。
        return new Date((rounded - this._zero_ms) / 1000 === time ? rounded : ms);
    }

    /** JSON の時刻を秒数に直す。換算できない場合は undefined。 */
    toSceneTime(value: unknown): number | undefined {
        if (this._kind === "seconds") return isFiniteNumber(value) ? value : undefined;
        const ms = parseDateTime(value);
        return ms !== undefined && this._zero_ms !== undefined ? (ms - this._zero_ms) / 1000 : undefined;
    }

    /** 換算できなかった理由を警告用に返す。 */
    problem(what: string, value: unknown): string {
        if (this._kind === "seconds") return what + " must be a number (seconds from the start of the animation)";
        if (isFiniteNumber(value)) return what + " must be " + DATE_TIME_TEXT + "; seconds are not accepted";
        if (parseDateTime(value) !== undefined && this._zero_ms === undefined) {
            return what + " requires global_clock.epoch (or global_clock mode 'realtime') to place the date-time";
        }
        return what + " must be " + DATE_TIME_TEXT;
    }
}

namespace TimeBase {
    /** 日時、または先頭からの秒数。 */
    export type Kind = "date" | "seconds";
}

export default TimeBase;
