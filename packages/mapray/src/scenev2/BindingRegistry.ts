/**
 * Scene ファイル v2 のパラメータ結合の登録簿
 * @module
 */
import type Updater from "../animation/Updater";
import type Curve from "../animation/Curve";
import type { BindingSlot } from "./binding_catalog";
import { LogCode } from "../MaprayError";
import { type LogSink, errorText } from "./diagnostics";

/** 同じキーへの結合は、後から成功したものを使う。 */
class BindingRegistry {
    private readonly _slots = new Map<string, BindingSlot>();

    constructor(private readonly _warning: LogSink) {}

    bind(slot: BindingSlot, updater: Updater, curve: Curve): boolean {
        try {
            slot.bind(updater, curve);
        } catch (error) {
            this._warning("cannot bind '" + slot.key + "': " + errorText(error), LogCode.INVALID_VALUE, "binding '" + slot.key + "'");
            return false;
        }
        const replaced = this._slots.has(slot.key);
        this._slots.set(slot.key, slot);
        if (replaced) this._warning("previous track for '" + slot.key + "' is replaced by a later track", LogCode.DUPLICATE_ID, "binding '" + slot.key + "'");
        return true;
    }

    unbind(key: string): void {
        const slot = this._slots.get(key);
        if (!slot) return;
        slot.unbind();
        this._slots.delete(key);
    }

    unbindAll(): void {
        for (const slot of this._slots.values()) slot.unbind();
        this._slots.clear();
    }
}

export default BindingRegistry;
