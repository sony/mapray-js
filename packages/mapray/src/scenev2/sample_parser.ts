/**
 * Scene ファイル v2 のパケットサンプルを時系列にまとめる。
 * @module
 */
import Type from "../animation/Type";
import { type Interpolation, type KeyValues, parseKeyValues } from "./curve_factory";
import { LogCode } from "../MaprayError";
import { COMMENT_KEY, type LogSink, errorText, isPlainObject } from "./diagnostics";
import { parseTargetRef, type TargetRef } from "./target_ref";
import TimeBase from "./time_base";

export interface SampleSeries {
    target: string;
    ref: TargetRef;
    times: number[];
    kv: KeyValues;
}

const SAMPLE_KEYS = ["target", "time", "value"] as const;

/** 同じエンティティ・パラメータを指すターゲットのキー。 */
export function targetKey(ref: TargetRef): string {
    return ref.target + "#/" + ref.pointer.join("/");
}

/** 文字列は step、それ以外は linear を既定値にする。 */
export function defaultInterpolation(type: Type): Interpolation {
    return type === Type.find("string") ? "step" : "linear";
}

function isZeroQuaternion(ref: TargetRef, value: unknown): boolean {
    return ref.pointer.length === 1 && ref.pointer[0] === "orientation"
        && Array.isArray(value) && value.length === 4 && value.every(component => component === 0);
}

/** 不正なサンプルを警告して除き、ターゲットごとに時系列を返す。 */
export function parseSamples(json: unknown, base: TimeBase, where: string, warning: LogSink): SampleSeries[] {
    if (!Array.isArray(json)) {
        warning("samples of " + where + " must be an array; ignored", LogCode.INVALID_VALUE, where + ".samples");
        return [];
    }

    const groups = new Map<string, { target: string; ref: TargetRef; times: number[]; values: unknown[] }>();
    const warned = new Set<string>();
    const warnOnce = (key: string, message: string, code: LogCode, feature: string): void => {
        if (warned.has(key)) return;
        warned.add(key);
        warning(message, code, feature);
    };
    const refs = new Map<string, TargetRef | null>();

    for (const sample of Array.from(json)) {
        if (!isPlainObject(sample)) {
            warnOnce("object", "sample in " + where + " must be an object; ignored", LogCode.INVALID_VALUE, where + ".samples");
            continue;
        }
        const item = Object.fromEntries(Object.entries(sample));
        for (const key of Object.keys(item)) {
            if (!(SAMPLE_KEYS as readonly string[]).includes(key) && key !== COMMENT_KEY) {
                warnOnce("key:" + key, "unknown key '" + key + "' in samples of " + where + "; ignored", LogCode.UNKNOWN_KEY, where + ".samples." + key);
            }
        }

        const target = item.target;
        if (typeof target !== "string") {
            warnOnce("target", "sample in " + where + " requires a string target; ignored", LogCode.INVALID_VALUE, where + ".samples.target");
            continue;
        }
        let ref = refs.get(target);
        if (ref === undefined) {
            try {
                ref = parseTargetRef(target);
            } catch (error) {
                warning(errorText(error) + "; samples skipped", LogCode.INVALID_VALUE, "samples for '" + target + "' in " + where);
                ref = null;
            }
            refs.set(target, ref);
        }
        if (ref === null) continue;

        const time = base.toSceneTime(item.time);
        if (time === undefined) {
            warnOnce("time:" + target, base.problem("sample 'time'", item.time) + " (target '" + target + "'); sample skipped", LogCode.INVALID_VALUE, "samples for '" + target + "' in " + where + ".time");
            continue;
        }
        if (item.value === undefined) {
            warnOnce("value:" + target, "sample requires a value (target '" + target + "'); sample skipped", LogCode.INVALID_VALUE, "samples for '" + target + "' in " + where + ".value");
            continue;
        }
        const value = Array.isArray(item.value) ? Array.from(item.value) : item.value;
        if (isZeroQuaternion(ref, value)) {
            warnOnce("zero:" + target, "a quaternion of length 0 has no direction (target '" + target + "' in " + where + "); sample skipped", LogCode.INVALID_VALUE, "samples for '" + target + "' in " + where + ".value");
            continue;
        }

        const key = targetKey(ref);
        let group = groups.get(key);
        if (!group) {
            group = { target, ref, times: [], values: [] };
            groups.set(key, group);
        }
        group.times.push(time);
        group.values.push(value);
    }

    const series: SampleSeries[] = [];
    for (const group of groups.values()) {
        const kv = parseKeyValues(group.values, group.times.length, group.target, warning, where);
        if (kv !== null) series.push({ target: group.target, ref: group.ref, times: group.times, kv });
    }
    return series;
}
