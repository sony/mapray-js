/**
 * Scene ファイル v2 のアニメーショントラックの読み取り
 * @module
 */
import { parseTargetRef, type TargetRef } from "./target_ref";
import { parseInterpolation, parseKeyValues, checkAscending, type Interpolation, type KeyValues } from "./curve_factory";
import TimeBase from "./time_base";
import { LogCode, describeValue } from "../MaprayError";
import { type LogSink, errorText, isPlainObject, warnUnknownKeys } from "./diagnostics";

export interface ParsedTrack {
    target: string;
    ref: TargetRef;
    interpolation?: Interpolation;
    times: number[];
    kv: KeyValues;
}

/** 時刻はアニメーションの先頭からの秒数。日時は受け付けない。 */
export function parseTrack(json: unknown, where: string, warning: LogSink): ParsedTrack | null {
    if (!isPlainObject(json)) {
        warning("track in " + where + " must be an object; ignored", LogCode.INVALID_VALUE, where + " track");
        return null;
    }
    let ref: TargetRef;
    try {
        ref = parseTargetRef(json.target);
    } catch (error) {
        warning(errorText(error) + "; track skipped", LogCode.INVALID_VALUE, where + " track target " + describeValue(json.target));
        return null;
    }
    const target = json.target as string;
    warnUnknownKeys(json, ["target", "interpolation", "times", "values"], "track '" + target + "'", warning);
    let interpolation: Interpolation | undefined;
    if (json.interpolation !== undefined) {
        const parsed = parseInterpolation(json.interpolation, target, warning);
        if (parsed === null) return null;
        interpolation = parsed;
    }
    if (!Array.isArray(json.times)) {
        warning("track 'times' must be an array (track '" + target + "'); track skipped", LogCode.INVALID_VALUE, "track '" + target + "'");
        return null;
    }
    const base = new TimeBase(undefined, "seconds");
    const times: number[] = [];
    for (const value of json.times) {
        const time = base.toSceneTime(value);
        if (time === undefined) {
            warning(base.problem("track 'times'", value) + " (track '" + target + "'); track skipped", LogCode.INVALID_VALUE, "track '" + target + "'");
            return null;
        }
        if (time < 0) {
            warning("track 'times' must be 0 or more (track '" + target + "'); track skipped", LogCode.INVALID_VALUE, "track '" + target + "'");
            return null;
        }
        times.push(time);
    }
    if (!checkAscending(times, target, warning)) return null;
    const kv = parseKeyValues(json.values, times.length, target, warning);
    return kv === null ? null : { target, ref, interpolation, times, kv };
}
