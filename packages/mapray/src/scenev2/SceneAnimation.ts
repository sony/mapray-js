/**
 * Scene ファイル v2 のアニメーション
 * @module
 */
import Updater from "../animation/Updater";
import Time from "../animation/Time";
import { LogCode, describeValue } from "../MaprayError";
import { type LogBuffer, type LogSink, isFiniteNumber, unbuffered, warn } from "./diagnostics";

/**
 * 自分の再生位置を持つアニメーション。`scene.getAnimation(id)` から取得する。
 *
 * グローバル時計の停止と倍率に従う。ignore_global_clock が true なら実際の経過時間で進む。
 * seek に渡した数値はそのまま保持する (範囲外の seek は警告する)。
 */
class SceneAnimation {
    private readonly _updater = new Updater();
    private _time = 0;
    private _given_time?: number;
    private _playing: boolean;

    /** @internal */
    constructor(
        private readonly _id: string,
        private readonly _duration: number,
        private readonly _range: SceneAnimation.Range,
        autoplay: boolean,
        private readonly _ignore_global_clock = false,
        private readonly _warning: LogSink = warn,
        private readonly _log_buffer: LogBuffer = unbuffered,
    ) {
        this._playing = autoplay;
    }

    /** アニメーションの id。 */
    get id(): string { return this._id; }

    /** 長さ [秒]。省略時は、結合されたトラックの最後のキーフレームの時刻の最大値 (警告して無視したトラックは数えない)。結合されたトラックが無ければ 0。 */
    get duration(): number { return this._duration; }

    /** 終端の動作。既定値は clamp。 */
    get range(): SceneAnimation.Range { return this._range; }

    /**
     * 再生位置 [秒]。初期値は 0。
     * {@link seek} に渡した数値をそのまま返す。再生中は、次に進めたときの再生位置に置き換わる。
     * 反映に使う再生位置は範囲に収めたもの ({@link seek} を参照) なので、この値と違うことがある。
     */
    get time(): number { return this._given_time ?? this._time; }

    /** 再生中か。初期値は autoplay (省略時 false)。clamp の終端で false になる。 */
    get playing(): boolean { return this._playing; }

    /** 時計の停止・倍率・seek を無視するか。既定値は false。 */
    get ignoreGlobalClock(): boolean { return this._ignore_global_clock; }

    /**
     * トラックを結合する Updater。
     * @internal
     */
    get updater(): Updater { return this._updater; }

    /** 再生する。clamp の終端にいるときは先頭から再生し直す。 */
    play(): void {
        if (this._range === "clamp" && this._time >= this._duration) {
            this._time = 0;
            this._given_time = undefined;
            this.apply();
        }
        this._playing = true;
    }

    /** 一時停止する。 */
    pause(): void { this._playing = false; }

    /**
     * 再生位置を移し、その時刻の値をすぐに反映する。再生状態は変えない。
     * 渡した数値は {@link time} がそのまま返す。
     * 反映には、clamp なら 0 以上 duration 以下に収めた時刻 (無限大も含む)、loop なら duration で割った余りを 0 以上にした時刻 (長さ 0 なら 0) を使う。
     * NaN と loop の無限大は 0 として扱う。
     * 範囲外の時刻 (NaN を含む) は、呼び出しごとに 1 回、`invalid_value` の warning を `viewer.log` に出す。投げない。
     * @param time アニメーションの先頭からの秒数。有効な範囲は 0 以上 duration 以下。
     */
    seek(time: number): void {
        // NaN・loop の無限大・undefined などは、収めると NaN になるので 0 を使う。
        const normalized = this._normalize(time);
        const used = Number.isNaN(normalized) ? 0 : normalized;
        this._time = used;
        this._given_time = time;
        this.apply();
        // フレーム外ではリスナーが同期で呼ばれ、そこから seek() に再入しうるので、状態を書き終えてから知らせる。
        if (!(time >= 0 && time <= this._duration)) {
            this._warning("animation '" + this._id + "': seek() got " + describeValue(time) + ", outside the valid range [0, " + this._duration + "]; using " + used,
                LogCode.INVALID_VALUE, "SceneAnimation.seek()", this);
        }
    }

    /**
     * 再生中なら指定した秒数だけ進める。負の値なら戻す。
     * @internal
     */
    advance(delta: number): void {
        if (!isFiniteNumber(delta)) {
            this._warning("animation '" + this._id + "': advance() needs a finite number (got " + describeValue(delta) + "); ignored", LogCode.INVALID_VALUE, "SceneAnimation.advance()");
            return;
        }
        if (!this._playing || delta === 0) return;
        this._given_time = undefined;
        let waypoints: Time[] = [];
        if (this._range === "clamp") {
            this._time = Math.min(this._duration, Math.max(0, this._time + delta));
            if (this._time >= this._duration) this._playing = false;
        } else if (this._duration > 0) {
            // 加算の前に余りを取り、大きい有限の経過時間でもオーバーフローを避ける。
            const remainder = delta % this._duration;
            const remaining = this._duration - this._time;
            const backward = this._time + Math.min(remainder, 0);
            // 大きな余りは先に duration と相殺し、周回後に残る小さい時刻を中間丸めで失わない。
            const forward_wrap = this._time - (this._duration - remainder);
            const next = remainder < 0 ? (backward < 0
                ? remainder < -this._duration / 2 ? this._time + (this._duration + remainder) : this._duration + backward
                : backward)
                : remainder > this._duration / 2
                    ? forward_wrap >= 0 ? forward_wrap : this._time + remainder
                    : remainder >= remaining ? remainder - remaining : this._time + remainder;
            const rounded_end = next >= this._duration;
            if (delta >= remaining || delta < -this._time || rounded_end) {
                // 周回後の時刻だけでは、通過したキーや同じ時刻に戻る一周を検出できない。
                // 複数周でも端を一度通れば、変化した曲線がすべて分かる。端の値は表示されないので反映しない。
                const ends = [Time.fromNumber(this._duration), Time.fromNumber(0)];
                waypoints = delta > 0 ? ends : ends.reverse();
            }
            this._time = rounded_end ? 0 : next;
        } else {
            this._time = 0;
        }
        this._apply(waypoints);
    }

    /**
     * 現在の再生位置の値を反映する。
     * @internal
     */
    apply(): void { this._apply([]); }

    /** waypoints は前回反映した時刻から現在の再生位置までの間に通る時刻 */
    private _apply(waypoints: readonly Time[]): void {
        this._log_buffer(() => this._updater._$updateThrough(waypoints, Time.fromNumber(this._time)));
    }

    private _normalize(time: number): number {
        if (this._range === "loop" && this._duration > 0) {
            const remainder = time % this._duration;
            const normalized = remainder < 0 ? remainder + this._duration : remainder + 0;
            return normalized >= this._duration ? 0 : normalized;
        }
        return Math.min(Math.max(time, 0), this._duration);
    }
}

namespace SceneAnimation {
    /** clamp は終端で停止する。loop は先頭に戻って繰り返す。 */
    export type Range = "clamp" | "loop";
}

export default SceneAnimation;
