/**
 * Scene ファイル v2 の値の検査とキーフレーム曲線の生成
 * @module
 */
import Type from "../animation/Type";
import Time from "../animation/Time";
import Curve from "../animation/Curve";
import KFLinearCurve from "../animation/KFLinearCurve";
import KFStepCurve from "../animation/KFStepCurve";
import KFQuatLinearCurve from "../animation/KFQuatLinearCurve";
import ConstantCurve from "../animation/ConstantCurve";
import { LogCode } from "../MaprayError";
import { type LogSink, isFiniteNumber } from "./diagnostics";

/** 四元数の linear は球面線形補間になる。 */
export type Interpolation = "linear" | "step";

export interface KeyValues {
    type: Type;
    dimension: number;
    /** ベクトルはキーフレーム順に平らに並べる。 */
    values: (number | string)[];
    quaternion?: boolean;
}

export function parseInterpolation(
    value: unknown, label: string, warning: LogSink, source: "track" | "interpolation" = "track",
): Interpolation | null {
    const subject = source === "track" ? "track '" + label + "'" : "interpolation for '" + label + "'";
    const ignored = source === "track" ? "track skipped" : "ignored";
    if (typeof value !== "string") {
        warning("interpolation must be a string (" + subject + "); " + ignored, LogCode.INVALID_VALUE, subject);
        return null;
    }
    if (value === "linear" || value === "step") return value;
    warning("unsupported interpolation '" + value + "' (" + subject + "); " + ignored, LogCode.INVALID_VALUE, subject);
    return null;
}

/** すべての値が同じ型・次元か検査する。samplesOf はサンプルの警告に使う。 */
export function parseKeyValues(
    values: unknown, count: number, label: string, warning: LogSink, samplesOf?: string,
): KeyValues | null {
    const subject = samplesOf === undefined ? "track 'values'" : "values of the samples for '" + label + "' in " + samplesOf;
    const dropped = samplesOf === undefined ? " (track '" + label + "'); track skipped" : "; these samples skipped";
    const feature = samplesOf === undefined ? "track '" + label + "'" : "samples for '" + label + "' in " + samplesOf;
    if (!Array.isArray(values) || !Number.isInteger(count) || count <= 0) {
        warning(subject + " must be a non-empty array" + dropped, LogCode.INVALID_VALUE, feature);
        return null;
    }
    if (values.length !== count) {
        const hint = values.length > count && values.every(isFiniteNumber)
            ? "; write vector values as arrays, e.g. [[x, y, z], ...]" : "";
        warning(subject + " length must equal 'times' length" + hint + dropped, LogCode.INVALID_VALUE, feature);
        return null;
    }
    if (values.every((v: unknown): v is string => typeof v === "string")) {
        return { type: Type.find("string"), dimension: 1, values: values.slice() };
    }
    if (values.every(isFiniteNumber)) {
        return { type: Type.find("number"), dimension: 1, values: values.slice() };
    }
    const first: unknown = values[0];
    const dimension = Array.isArray(first) ? first.length : 0;
    const isVector = (v: unknown): v is number[] =>
        Array.isArray(v) && v.length === dimension && v.every(isFiniteNumber);
    if (dimension < 2 || dimension > 4 || !values.every(isVector)) {
        warning(subject + " must be numbers, strings or arrays of 2 to 4 numbers, all of the same kind" + dropped, LogCode.INVALID_VALUE, feature);
        return null;
    }
    if (dimension === 4 && label.endsWith("#/orientation")) {
        const normalized: number[] = [];
        for (const q of values) {
            // 先に最大成分で縮め、大きい有限値でも長さをオーバーフローさせない。
            const max = Math.max(...q.map(Math.abs));
            if (max === 0) {
                warning("a quaternion of length 0 has no direction"
                    + (samplesOf === undefined ? dropped : " (samples for '" + label + "' in " + samplesOf + "); these samples skipped"), LogCode.INVALID_VALUE, feature);
                return null;
            }
            const scaled = q.map(v => v / max);
            const length = Math.hypot(...scaled);
            normalized.push(...scaled.map(v => v / length));
        }
        return { type: Type.find("vector4"), dimension, values: normalized, quaternion: true };
    }
    return { type: Type.find("vector" + dimension), dimension, values: values.flat() };
}

/** 有限の時刻が空でなく狭義の昇順か検査する。 */
export function checkAscending(times: readonly number[], label: string, warning: LogSink): boolean {
    if (times.length === 0) {
        warning("track 'times' must be a non-empty array (track '" + label + "'); track skipped", LogCode.INVALID_VALUE, "track '" + label + "'");
        return false;
    }
    if (!times.every(isFiniteNumber)) {
        warning("track 'times' must contain finite numbers (track '" + label + "'); track skipped", LogCode.INVALID_VALUE, "track '" + label + "'");
        return false;
    }
    if (times.some((t, i) => i > 0 && times[i - 1] >= t)) {
        warning("track 'times' must be strictly ascending (track '" + label + "'); track skipped", LogCode.INVALID_VALUE, "track '" + label + "'");
        return false;
    }
    return true;
}

/** 値の形を検査したキーフレームから曲線を作る。1 個なら一定値になる。 */
export function createCurve(
    interpolation: Interpolation, kv: KeyValues, times: readonly number[], label: string, warning: LogSink,
): Curve | null {
    if (!checkAscending(times, label, warning)) return null;
    if (kv.values.length !== times.length * kv.dimension) {
        warning("track 'values' length must equal 'times' length (track '" + label + "'); track skipped", LogCode.INVALID_VALUE, "track '" + label + "'");
        return null;
    }
    if (kv.type === Type.find("string") && interpolation !== "step") {
        warning("string values require 'step' interpolation (track '" + label + "'); track skipped", LogCode.INVALID_VALUE, "track '" + label + "'");
        return null;
    }
    const vectorValues: number[] = [];
    if (kv.dimension > 1) {
        for (const value of kv.values) {
            if (!isFiniteNumber(value)) {
                warning("vector values must contain finite numbers (track '" + label + "'); track skipped", LogCode.INVALID_VALUE, "track '" + label + "'");
                return null;
            }
            vectorValues.push(value);
        }
    }
    const valueAt = (i: number): number | string | Float64Array => {
        if (kv.dimension === 1) return kv.values[i];
        return new Float64Array(vectorValues.slice(i * kv.dimension, (i + 1) * kv.dimension));
    };
    if (times.length === 1) return new ConstantCurve(kv.type, valueAt(0));
    const keyframes: (Time | number | string | Float64Array)[] = [];
    times.forEach((t, i) => keyframes.push(Time.fromNumber(t), valueAt(i)));
    const curve = interpolation === "step" ? new KFStepCurve(kv.type)
        : kv.quaternion ? new KFQuatLinearCurve() : new KFLinearCurve(kv.type);
    curve.setKeyFrames(keyframes);
    return curve;
}

/** パケットから届くサンプルを時刻順に保持する。 */
export class TrackSamples {
    private _times: number[] = [];
    private _values: (number | string | Float64Array)[] = [];
    private _curve: Curve | null = null;
    private _curveKind: Interpolation | "constant" | null = null;

    constructor(
        private _interpolation: Interpolation,
        readonly type: Type,
        readonly dimension: number,
        private readonly _quaternion = false,
    ) {}

    get interpolation(): Interpolation { return this._interpolation; }
    get length(): number { return this._times.length; }
    get firstTime(): number | undefined { return this._times[0]; }
    get lastTime(): number | undefined { return this._times[this._times.length - 1]; }
    get curve(): Curve | null { return this._curve; }

    setInterpolation(interpolation: Interpolation): void {
        this._interpolation = interpolation;
    }

    merge(times: readonly number[], kv: KeyValues): void {
        const incoming = times.map((time, index) => ({
            time,
            index,
            value: this.dimension === 1
                ? kv.values[index]
                : new Float64Array(kv.values.slice(index * this.dimension, (index + 1) * this.dimension) as number[]),
        }));
        incoming.sort((a, b) => a.time - b.time || a.index - b.index);

        const nextTimes: number[] = [];
        const nextValues: (number | string | Float64Array)[] = [];
        for (const sample of incoming) {
            const last = nextTimes.length - 1;
            if (last >= 0 && nextTimes[last] === sample.time) {
                nextValues[last] = sample.value;
            } else {
                nextTimes.push(sample.time);
                nextValues.push(sample.value);
            }
        }

        const mergedTimes: number[] = [];
        const mergedValues: (number | string | Float64Array)[] = [];
        let existing = 0;
        let added = 0;
        while (existing < this._times.length && added < nextTimes.length) {
            if (this._times[existing] < nextTimes[added]) {
                mergedTimes.push(this._times[existing]);
                mergedValues.push(this._values[existing++]);
            } else if (this._times[existing] > nextTimes[added]) {
                mergedTimes.push(nextTimes[added]);
                mergedValues.push(nextValues[added++]);
            } else {
                mergedTimes.push(nextTimes[added]);
                mergedValues.push(nextValues[added++]);
                ++existing;
            }
        }
        while (existing < this._times.length) {
            mergedTimes.push(this._times[existing]);
            mergedValues.push(this._values[existing++]);
        }
        while (added < nextTimes.length) {
            mergedTimes.push(nextTimes[added]);
            mergedValues.push(nextValues[added++]);
        }
        this._times = mergedTimes;
        this._values = mergedValues;
    }

    /** 指定時刻以前の最新サンプルと、それより新しいサンプルを残す。 */
    pruneBefore(time: number): boolean {
        let count = 0;
        while (count + 1 < this._times.length && this._times[count + 1] <= time) ++count;
        if (count === 0) return false;
        this._times.splice(0, count);
        this._values.splice(0, count);
        return true;
    }

    /** サンプルを曲線に反映し、曲線の作り直しが必要なら true を返す。 */
    updateCurve(): boolean {
        if (this._times.length === 0) {
            const hadCurve = this._curve !== null;
            this._curve = null;
            this._curveKind = null;
            return hadCurve;
        }
        const kind = this._times.length === 1 ? "constant" : this._interpolation;
        if (this._curve && kind === this._curveKind) {
            if (kind === "constant") {
                (this._curve as ConstantCurve).setConstantValue(this._values[0]);
            } else {
                (this._curve as KFLinearCurve | KFStepCurve | KFQuatLinearCurve).setKeyFrames(this._keyframes());
            }
            return false;
        }
        if (kind === "constant") {
            this._curve = new ConstantCurve(this.type, this._values[0]);
        } else {
            const curve = this._interpolation === "step" ? new KFStepCurve(this.type)
                : this._quaternion ? new KFQuatLinearCurve() : new KFLinearCurve(this.type);
            curve.setKeyFrames(this._keyframes());
            this._curve = curve;
        }
        this._curveKind = kind;
        return true;
    }

    private _keyframes(): (Time | number | string | Float64Array)[] {
        const keyframes: (Time | number | string | Float64Array)[] = [];
        for (let i = 0; i < this._times.length; ++i) {
            keyframes.push(Time.fromNumber(this._times[i]), this._values[i]);
        }
        return keyframes;
    }
}
