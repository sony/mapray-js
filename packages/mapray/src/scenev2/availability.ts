/**
 * Scene ファイル v2 の存在期間
 * @module
 */
import TimeBase from "./time_base";
import { LogCode } from "../MaprayError";
import { type LogSink, isPlainObject, warn, warnUnknownKeys } from "./diagnostics";

/** シーンへの足し外し */
export interface Presence {
    show(): void;
    hide(): void;
    isPresent?(): boolean;
}

/** シーン時刻の半開区間 [start, end) */
export interface Interval {
    start: number;
    end: number;
}

export const UNBOUNDED: Interval = { start: -Infinity, end: Infinity };

/** 存在期間を解析する。不正な端点は警告して限り無しとする。 */
export function parseAvailability(json: unknown, base: TimeBase, where: string, warning: LogSink = warn, feature: string = where): Interval {
    if (json === undefined) return UNBOUNDED;
    if (!isPlainObject(json)) {
        warning("availability of " + where + " must be an object; ignored", LogCode.INVALID_VALUE, feature + ".availability");
        return UNBOUNDED;
    }
    warnUnknownKeys(json, ["start", "end"], "availability of " + where, warning, feature + ".availability");
    const bound = (key: "start" | "end", fallback: number): number => {
        const value = json[key];
        if (value === undefined) return fallback;
        const time = base.toSceneTime(value);
        if (time !== undefined) return time;
        warning(base.problem("availability." + key + " of " + where, value) + "; ignored", LogCode.INVALID_VALUE, feature + ".availability." + key);
        return fallback;
    };
    return { start: bound("start", -Infinity), end: bound("end", Infinity) };
}

interface TrackedItem {
    presence: Presence;
    interval: Interval;
    gate?: () => boolean;
    shown: boolean;
}

/** 時刻に合わせて存在期間の内外で表示を切り替える。 */
class AvailabilityTracker {
    private readonly _items = new Map<unknown, TrackedItem>();
    private _time: number;

    constructor(time: number) { this._time = time; }

    add(key: unknown, presence: Presence, interval: Interval, gate?: () => boolean): void {
        this.remove(key);
        const item = { presence, interval, gate, shown: false };
        this._items.set(key, item);
        this._evaluate(item);
    }

    setInterval(key: unknown, interval: Interval): void {
        const item = this._items.get(key);
        if (!item) return;
        item.interval = interval;
        this._evaluate(item);
    }

    remove(key: unknown): void {
        const item = this._items.get(key);
        if (!item) return;
        if (item.shown) item.presence.hide();
        this._items.delete(key);
    }

    isShown(key: unknown): boolean { return this._items.get(key)?.shown ?? false; }

    update(time: number): void {
        this._time = time;
        for (const [key, item] of this._items) {
            if (item.presence.isPresent && !item.presence.isPresent()) {
                this._items.delete(key);
                continue;
            }
            this._evaluate(item);
        }
    }

    refresh(): void { this.update(this._time); }

    private _evaluate(item: TrackedItem): void {
        const inside = item.interval.start <= this._time && this._time < item.interval.end
            && (item.gate ? item.gate() : true);
        if (inside === item.shown) return;
        item.shown = inside;
        if (inside) item.presence.show();
        else item.presence.hide();
    }
}

export default AvailabilityTracker;
