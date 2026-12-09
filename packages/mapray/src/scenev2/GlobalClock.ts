/**
 * Scene ファイル v2 のグローバル時計
 * @module
 */

import Updater from "../animation/Updater";
import Time from "../animation/Time";
import TimeBase from "./time_base";
import type SceneAnimation from "./SceneAnimation";
import { LogCode, describeValue, forgetOnce, markOnce } from "../MaprayError";
import { type LogBuffer, type LogSink, isFiniteNumber, parseDateTime, unbuffered, warn } from "./diagnostics";

const MAX_DATE_MS = 8.64e15;

function sumWithError(a: number, b: number): [number, number] {
    const sum = a + b;
    const b_part = sum - a;
    return [sum, (a - (sum - b_part)) + (b - b_part)];
}

function addToExpansion(terms: readonly number[], value: number): number[] {
    const result: number[] = [];
    let sum = value;
    for (const term of terms) {
        const [next, error] = sumWithError(sum, term);
        if (error !== 0) result.push(error);
        sum = next;
    }
    if (sum !== 0 || result.length === 0) result.push(sum);
    return result;
}

/**
 * Scene ファイル v2 のシーン時刻を管理する時計。
 *
 * `scene.global_clock` から取得する。Viewer が毎フレーム進めるため、アプリが更新する必要はない。
 * `"playback"` は開始時刻から経過時間 × 倍率で進む。`epoch` が無ければ日時を持たない。
 * `"realtime"` はシステムの現在日時に従い、システムの時計が戻ったときは追い付くまで止まる。
 * realtime の再生操作は例外を投げる。seek の時刻と倍率は検査せずそのまま保持する (範囲外の seek は警告する)。
 */
class GlobalClock {
    private readonly _mode: GlobalClock.Mode;
    private readonly _epoch?: string;
    private readonly _zero_ms?: number;
    private readonly _time_base: TimeBase;
    private readonly _start: number;
    private readonly _end: number;
    private readonly _range: GlobalClock.Range;
    private _time: number;
    private _given_time?: number;
    private _playing: boolean;
    private _multiplier = 1;
    private readonly _warn: LogSink;
    private readonly _log_buffer: LogBuffer;
    private readonly _updater = new Updater();
    private readonly _listeners: ((time: number) => void)[] = [];
    private readonly _frame_listeners: (() => void)[] = [];
    private readonly _animations: SceneAnimation[] = [];

    /**
     * @param option 時計の設定
     * @param warning ログの出力先
     * @param log_buffer 値の反映中に出たログを、反映が終わってから配信する関数
     * @internal
     */
    constructor(option: GlobalClock.Option = {}, warning: LogSink = warn, log_buffer: LogBuffer = unbuffered) {
        this._warn = warning;
        this._log_buffer = log_buffer;
        this._mode = option.mode ?? "playback";
        if (this._mode === "realtime") {
            const unused = (["epoch", "start", "end", "range", "autoplay"] as const)
                .filter(key => option[key] !== undefined);
            if (unused.length > 0) {
                this._warn("global_clock " + unused.map(key => "'" + key + "'").join(", ")
                    + (unused.length === 1 ? " is" : " are")
                    + " not used in 'realtime' mode (it always follows the current date and time); ignored", LogCode.INVALID_VALUE, "global_clock." + unused.join(","));
            }
            this._zero_ms = 0;
            this._time_base = new TimeBase(0);
            this._start = -Infinity;
            this._end = Infinity;
            this._range = "clamp";
            this._playing = true;
            this._time = Date.now() / 1000;
            return;
        }

        this._zero_ms = parseDateTime(option.epoch);
        this._time_base = new TimeBase(this._zero_ms);
        this._epoch = this._zero_ms !== undefined ? option.epoch : undefined;
        this._start = option.start ?? 0;
        this._end = option.end ?? Infinity;
        if (!this._isRepresentable(this._start)) {
            this._warn("global_clock.start is a time whose date-time cannot be represented; using 0", LogCode.INVALID_VALUE, "global_clock.start");
            this._start = 0;
        }
        if (this._end !== Infinity && !this._isRepresentable(this._end)) {
            this._warn("global_clock.end is a time whose date-time cannot be represented; global_clock.end is ignored", LogCode.INVALID_VALUE, "global_clock.end");
            this._end = Infinity;
        }
        if (this._end < this._start) {
            this._warn("global_clock.end is before global_clock.start; global_clock.end is ignored", LogCode.INVALID_VALUE, "global_clock.end");
            this._end = Infinity;
        }
        let range = option.range ?? "clamp";
        if (range === "loop" && !(this._end > this._start && this._end < Infinity)) {
            this._warn("global_clock range 'loop' requires global_clock.end after global_clock.start; using 'clamp'", LogCode.INVALID_VALUE, "global_clock.range");
            range = "clamp";
        }
        this._range = range;
        this._playing = option.autoplay ?? true;
        this._time = this._start;
    }

    /**
     * シーン時刻 [秒]。realtime では undefined。
     * {@link seek} に渡した値をそのまま返す。再生中は、次のフレームで時計が更新した時刻に置き換わる。
     * 反映に使う時刻は範囲に収めたもの ({@link seek} を参照) なので、この値と違うことがある。
     */
    get time(): number | undefined { return this._mode === "realtime" ? undefined : this._given_time ?? this._time; }

    /**
     * 内部のシーン時刻 [秒]。realtime では Unix 時間。
     * @internal
     */
    get sceneTime(): number { return this._time; }

    /** 現在の日時。epoch の無い playback では undefined。 */
    get date(): Date | undefined {
        return this._time_base.toDate(this._time);
    }

    /** 進めているか。初期値は autoplay (省略時 true)。realtime では常に true。 */
    get playing(): boolean { return this._playing; }

    /** 開始時刻 [秒] (既定値 0)。realtime では undefined。 */
    get start(): number | undefined { return this._mode === "realtime" ? undefined : this._start; }

    /** 終了時刻 [秒] (既定値 Infinity)。realtime では undefined。 */
    get end(): number | undefined { return this._mode === "realtime" ? undefined : this._end; }

    /** 終端の動作 (既定値 clamp)。realtime では undefined。 */
    get range(): GlobalClock.Range | undefined { return this._mode === "realtime" ? undefined : this._range; }

    /** 時計の進め方 (既定値 playback)。 */
    get mode(): GlobalClock.Mode { return this._mode; }

    /** シーン時刻 0 秒に当たる RFC 3339 日時。省略時および realtime では undefined。 */
    get epoch(): string | undefined { return this._epoch; }

    /**
     * シーン時刻 0 秒の日時 [ms]。realtime では Unix 紀元の 0。
     * @internal
     */
    get epochMs(): number | undefined { return this._zero_ms; }

    /** 速度の倍率 (既定値 1)。0 以上の有限の数で指定する。{@link setMultiplier} に渡した値をそのまま返す。 */
    get multiplier(): number { return this._multiplier; }

    /**
     * シーン時刻に結び付ける Updater。
     * @internal
     */
    get updater(): Updater { return this._updater; }

    /**
     * 速度の倍率を設定する。0 は playing を変えずに進まなくする。上限は無い。
     * 値は検査せずそのまま保持する。時計を進めるとき、負の値は 0 と同じく進まず、`invalid_value` の warning を 1 回出す (0 以上に戻した後に再び負にすると、また出す)。
     * NaN と無限大は警告して一時停止する。
     * @param value 倍率 (1 が等速)。有効な範囲は 0 以上の有限の数。
     * @throws Error  mode が "realtime" のとき
     */
    setMultiplier(value: number): void {
        this._assertPlayback("setMultiplier");
        this._multiplier = value;
    }

    /**
     * 進め始める。clamp の終端からは進まないので、再生し直すには seek で戻す。
     * @throws Error  mode が "realtime" のとき
     */
    play(): void {
        this._assertPlayback("play");
        this._playing = true;
    }

    /**
     * 時計を止める。
     * @throws Error  mode が "realtime" のとき
     */
    pause(): void {
        this._assertPlayback("pause");
        this._playing = false;
    }

    /**
     * 時刻を移し、値をすぐに反映する。渡した値は検査せず、{@link time} がそのまま返す。
     * 反映には、開始時刻以上、終了時刻以下で、日時を表せる範囲に収めた時刻を使う。NaN は開始時刻として扱う。loop でも一周しない。
     * 範囲外の時刻 (NaN を含む) は、呼び出しごとに 1 回、`invalid_value` の warning を `viewer.log` に出す。投げない。
     * 再生中のアニメーションも、反映した時刻の差の秒数だけ動く。停止中と ignore_global_clock のものは動かない。
     * @param time シーン時刻 [秒]。有効な範囲は開始時刻以上、終了時刻以下で、日時を表せる値。
     * @throws Error  mode が "realtime" のとき
     */
    seek(time: number): void {
        this._assertPlayback("seek");
        const previous = this._time;
        const current = this._clampTime(time);
        const delta = current - previous;
        this._time = current;
        this._given_time = time;
        this._log_buffer(() => {
            this.apply();
            for (const animation of this._animations) {
                if (animation.ignoreGlobalClock) continue;
                if (Number.isFinite(delta)) {
                    animation.advance(delta);
                } else {
                    // 有限の両端でも差がオーバーフローする場合は、0 を経由して移動する。
                    animation.advance(-previous);
                    animation.advance(current);
                }
            }
        });
        // フレーム外ではリスナーが同期で呼ばれ、そこから seek() に再入しうるので、状態を書き終えてから知らせる。
        if (current !== time) {
            this._warn("global_clock.seek() got " + describeValue(time) + ", outside the valid range [" + this._start + ", " + this._end + "]; using " + current,
                LogCode.INVALID_VALUE, "GlobalClock.seek()", this);
        }
    }

    /**
     * Viewer が毎フレーム時計を進める。表せない時刻になる場合は進む前の時刻で一時停止する。
     * clamp の終端では従うアニメーションも止まり、loop で戻るときは前に進み続ける。
     * ignore_global_clock のものと realtime のアニメーションは実際の経過時間で進む。
     * @param delta_time 前のフレームからの経過時間 [秒] (0 以上の有限の数)
     * @internal
     */
    update(delta_time: number): void {
        if (!isFiniteNumber(delta_time) || delta_time < 0) {
            this._warn("global_clock.update() needs a non-negative finite delta_time (got " + describeValue(delta_time) + "); ignored", LogCode.INVALID_VALUE, "global_clock.update()");
            return;
        }
        // 負の倍率は 0 と同じく進めない。
        const multiplier = Math.max(this._multiplier, 0);
        let delta = this._playing ? delta_time * multiplier : 0;
        if (this._playing) {
            if (this._mode === "realtime") {
                this._time = Math.max(this._time, Date.now() / 1000);
            } else {
                this._given_time = undefined;
                if (this._multiplier < 0) {
                    if (markOnce(this, "GlobalClock.setMultiplier()")) {
                        this._warn("global_clock multiplier " + this._multiplier + " is negative; the clock does not advance, as with 0",
                            LogCode.INVALID_VALUE, "GlobalClock.setMultiplier()", this);
                    }
                } else {
                    forgetOnce(this, "GlobalClock.setMultiplier()");
                }
                const previous = this._time;
                const calculated = previous + delta;
                // 倍率 0 では時刻が進まないので、pause() 中と同じく、loop の終端にいても始端へ移さない。
                const next = multiplier === 0 ? previous
                    : this._isRepresentable(calculated) ? this._advance(calculated) : calculated;
                if (!this._isRepresentable(next)) {
                    this._warn("global_clock cannot advance to a time that is not representable (multiplier " + multiplier + "); paused", LogCode.INVALID_VALUE, "global_clock.multiplier");
                    this._playing = false;
                    delta = 0;
                } else {
                    this._time = next;
                    if (this._range === "clamp") delta = Math.min(delta, this._end - previous);
                }
            }
            this.apply();
        }
        for (const animation of this._animations) {
            animation.advance(animation.ignoreGlobalClock ? delta_time : delta);
        }
        for (const listener of this._frame_listeners) listener();
    }

    /**
     * 時計に従って進めるアニメーションを登録する。
     * @internal
     */
    addAnimation(animation: SceneAnimation): void {
        this._animations.push(animation);
    }

    /**
     * 現在のシーン時刻を反映する。
     * @internal
     */
    apply(): void {
        this._log_buffer(() => {
            this._updater.update(Time.fromNumber(this._time));
            for (const listener of this._listeners) listener(this._time);
        });
    }

    /**
     * 時刻を反映するときのリスナーを登録する。
     * @internal
     */
    addTimeListener(listener: (time: number) => void): void {
        this._listeners.push(listener);
    }

    /**
     * 停止中も含め、更新ごとのリスナーを登録する。
     * @internal
     */
    addFrameListener(listener: () => void): void {
        this._frame_listeners.push(listener);
    }

    private _assertPlayback(method: string): void {
        if (this._mode === "realtime") throw new Error("global_clock." + method + "() cannot be used in 'realtime' mode");
    }

    /** seek の時刻を、反映できる時刻に収める。 */
    private _clampTime(time: number): number {
        const clamped = Math.min(Math.max(time, this._start), this._end);
        if (Number.isNaN(clamped)) return this._start;
        if (this._isRepresentable(clamped)) return clamped;
        // 開始時刻と有限の終了時刻は表せるので、ここに来るのは終了時刻が無限大のときの大きすぎる値だけ。
        return this._zero_ms === undefined ? Number.MAX_VALUE : this._latestRepresentableTime(this._zero_ms);
    }

    /** epoch から数えて Date が表せる最後の時刻。丸めで超える場合は、表せるまで 1 ulp ずつ戻す。開始時刻は表せるので下回らない。 */
    private _latestRepresentableTime(zero_ms: number): number {
        let time = (MAX_DATE_MS - zero_ms) / 1000;
        while (time > this._start && !this._isRepresentable(time)) time -= Math.abs(time) * Number.EPSILON;
        return Math.max(time, this._start);
    }

    private _isRepresentable(time: number): boolean {
        return Number.isFinite(time)
            && (this._zero_ms === undefined || Math.abs(this._zero_ms + time * 1000) <= MAX_DATE_MS);
    }

    private _advance(time: number): number {
        if (time < this._end) return time;
        if (this._range === "loop") {
            if (time === this._end) return this._start;
            const length = this._end - this._start;
            // 区間長がオーバーフローする場合、有限な時刻の超過分は一周未満になる。
            if (length === Infinity) return this._start + (time - this._end);
            const [, length_error] = sumWithError(this._end, -this._start);
            if (length_error !== 0) return this._wrapRoundedInterval(time, length, length_error);
            // 減算前に剰余を取り、大きな時刻の丸めと剰余同士の減算のオーバーフローを防ぐ。
            const time_remainder = time % length;
            const start_remainder = this._start % length;
            const offset = (time_remainder < 0 ? time_remainder + length : time_remainder)
                - (start_remainder < 0 ? start_remainder + length : start_remainder);
            return this._start + (offset < 0 ? offset + length : offset) % length;
        }
        return this._end;
    }

    private _wrapRoundedInterval(time: number, length: number, length_error: number): number {
        // 残差を小さい順の展開で保持し、桁差が2項の精度を超えても長除算中に捨てない。
        // 比較で下位項を先に加減算しても余裕を持つよう、極値は全項を同じ2の冪で縮小する。
        const needs_scaling = Math.max(Math.abs(time), Math.abs(this._start), Math.abs(this._end), length)
            > Number.MAX_VALUE / 4;
        const preserves_small_terms = this._start * 0.25 * 4 === this._start
            && length_error * 0.25 * 4 === length_error;
        const scale = needs_scaling && preserves_small_terms ? 0.25 : 1;
        let remainder = addToExpansion([time * scale], -this._end * scale);
        const base = length * scale;
        const base_error = length_error * scale;
        let divisor = base;
        let divisor_error = base_error;
        const subtract = (high: number, low: number): number[] =>
            addToExpansion(addToExpansion(remainder, -high), -low);
        const atLeast = (high: number, low: number): boolean => {
            const leading = remainder[remainder.length - 1];
            if (leading !== high) return leading > high;
            const difference = subtract(high, low);
            return difference[difference.length - 1] >= 0;
        };
        while (Number.isFinite(divisor * 2) && atLeast(divisor * 2, divisor_error * 2)) {
            divisor *= 2;
            divisor_error *= 2;
        }
        for (;;) {
            if (atLeast(divisor, divisor_error)) {
                remainder = subtract(divisor, divisor_error);
            }
            if (divisor === base) break;
            divisor /= 2;
            divisor_error /= 2;
        }
        return addToExpansion(remainder, this._start * scale).reduce((sum, term) => sum + term, 0) / scale;
    }
}

namespace GlobalClock {
    /**
     * Scene ファイルの global_clock と同じ意味の設定。
     * @internal
     */
    export interface Option {
        /** 進め方 (省略時 playback)。 */
        mode?: Mode;
        /** playback のシーン時刻 0 秒の RFC 3339 日時。省略時は日時を持たない。 */
        epoch?: string;
        /** playback の開始時刻 [秒] (省略時 0)。 */
        start?: number;
        /** playback の終了時刻 [秒] (省略時は限り無し)。 */
        end?: number;
        /** playback の終端の動作 (省略時 clamp)。 */
        range?: Range;
        /** playback を直後から進めるか (省略時 true)。 */
        autoplay?: boolean;
    }

    /** clamp は終端で止まる。loop は有限の終了時刻から開始時刻に戻る。 */
    export type Range = "clamp" | "loop";

    /** playback は経過時間で進む。realtime は戻らない現在日時に従う。 */
    export type Mode = "playback" | "realtime";
}

export default GlobalClock;
