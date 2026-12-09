/**
 * Scene ファイル v2 のパケットの反映
 * @module
 */
import type Entity from "../Entity";
import ImageIconEntity from "../ImageIconEntity";
import type ModelContainer from "../ModelContainer";
import type Resource from "../Resource";
import type { Attributions } from "../Attribution";
import Type from "../animation/Type";
import AvailabilityTracker, { parseAvailability, type Interval, type Presence } from "./availability";
import { cloudDatasetPresence, deferredRemovedByAppCheck, entityPresence, type V2Context } from "./context";
import { createEntity, CLOUD_DATASET_TYPES, entityKeys, type ImageLoaders } from "./entity_factory";
import { loadModels } from "./model_loader";
import TimeBase from "./time_base";
import { LogCode, describeValue } from "../MaprayError";
import { COMMENT_KEY, NAME_TEXT, errorText, isPlainObject, isValidName, supersededIndices, warnUnknownKeys } from "./diagnostics";
import type GlobalClock from "./GlobalClock";
import type BindingRegistry from "./BindingRegistry";
import { type Interpolation, TrackSamples, parseInterpolation } from "./curve_factory";
import { animatableParameter, ANIMATABLE_NAMES, outOfRangeKeys, resolveEntitySlot, type BindingSlot } from "./binding_catalog";
import { defaultInterpolation, parseSamples, targetKey, type SampleSeries } from "./sample_parser";
import { parseTargetRef } from "./target_ref";

export interface DatasetContext extends V2Context {
    images: ImageLoaders;
    tracker: AvailabilityTracker;
    timeBase: TimeBase;
    sceneModels: ReadonlyMap<string, ModelContainer>;
    globalClock: GlobalClock;
    registry: BindingRegistry;
    attributions?: Attributions;
    checkCancel(): void;
    setReference(id: string, entity: Entity | null): void;
}

interface EntityRecord {
    definition: unknown;
    presence: Presence;
    /** presence は DataSet を閉じ込めるので、画像トラックが Entity と同じだけ保持する判定にはこちらだけを渡す */
    state: { active: boolean };
    entity: Entity | null;
    type?: string;
}

interface TrackRecord {
    localId: string;
    target: string;
    pointer: string[];
    samples: TrackSamples;
    slot: BindingSlot | null;
}

/**
 * 画像トラックに渡す、項目が使われなくなったかの判定。DataSet を閉じ込めないようメソッドの外で作る。
 * データセットを消すと、その項目はすべて active でなくなる。
 */
function recordDead(state: { active: boolean }, ctx: DatasetContext): () => boolean {
    return () => !state.active || ctx.isCanceled();
}

/** データセットごとにパケットを直列化し、定義と存在期間を管理する。 */
class DataSet {
    private readonly _records = new Map<string, EntityRecord>();
    private readonly _models = new Map<string, ModelContainer>();
    private readonly _tracks = new Map<string, TrackRecord>();
    private readonly _tracksByLocalId = new Map<string, Map<string, TrackRecord>>();
    private readonly _interpolations = new Map<string, Interpolation>();
    private _queue: Promise<void> = Promise.resolve();
    private _disposed = false;
    private _visible: boolean;
    private _lastPrune = -Infinity;

    constructor(private readonly _ctx: DatasetContext, readonly id: string,
        private readonly _base: Resource, visible = true) {
        this._visible = visible;
    }

    get visibility(): boolean { return this._visible; }
    getModel(name: string): ModelContainer | undefined { return this._models.get(name); }

    setVisibility(visible: boolean): void {
        if (this._disposed || this._visible === visible) return;
        this._visible = visible;
        this._ctx.tracker.refresh();
    }

    dispose(): void {
        if (this._disposed) return;
        for (const id of this._records.keys()) this._deleteEntity(id);
        this._tracks.clear();
        this._tracksByLocalId.clear();
        this._interpolations.clear();
        this._models.clear();
        this._disposed = true;
    }

    /** 呼び出し元には拒否を返しつつ、後続パケットの実行を止めない。 */
    apply(packet: unknown): Promise<void> {
        const task = this._queue.then(() => this._apply(packet));
        this._queue = task.then(() => undefined, () => undefined);
        return task;
    }

    private _checkActive(): boolean {
        if (this._disposed) return false;
        this._ctx.checkCancel();
        return !this._ctx.isCanceled();
    }

    private async _apply(packet: unknown): Promise<void> {
        if (!this._checkActive()) return;
        // 非表示のタブなどでフレームが止まっていても、realtime の時計を今の日時まで進めてから反映する。
        if (this._isRealtime()) this._ctx.globalClock.update(0);
        const where = "packet of dataset '" + this.id + "'";
        const warning = this._ctx.warn;
        if (!isPlainObject(packet)) { warning(where + " must be an object; ignored", LogCode.INVALID_VALUE, where); return; }
        const json = Object.fromEntries(Object.entries(packet));
        warnUnknownKeys(json, ["mode", "models", "entities", "interpolation", "samples"], where, warning);
        let snapshot = typeof json.mode === "string" && json.mode === "snapshot";
        if (json.mode !== undefined && !snapshot) {
            warning("unknown packet mode " + describeValue(json.mode) + " in dataset '" + this.id + "'; applied as a normal packet", LogCode.INVALID_VALUE, where + ".mode");
        }
        if (snapshot && !Array.isArray(json.entities)) {
            warning("snapshot " + where + " has no 'entities' array; applied as a normal packet (write \"entities\": [] to remove all entities)", LogCode.INVALID_VALUE, where + ".entities");
            snapshot = false;
        }
        if (!this._checkActive()) return;
        if (json.models !== undefined) {
            const fresh = isPlainObject(json.models)
                ? Object.fromEntries(Object.entries(json.models).filter(([name]) => !this._models.has(name)))
                : json.models;
            const models = await loadModels(this._ctx.scene, this._base, fresh, "models of " + where,
                warning, () => this._ctx.checkCancel(), () => this._ctx.isCanceled());
            if (!this._checkActive()) return;
            for (const [name, model] of models) this._models.set(name, model);
        }
        const seen = new Set<string>();
        const updates = { rebound: false };
        if (json.entities !== undefined) {
            if (Array.isArray(json.entities)) {
                const superseded = supersededIndices(json.entities);
                for (const [index, item] of json.entities.entries()) {
                    if (!this._checkActive()) return;
                    if (superseded.has(index) && isPlainObject(item) && typeof item.id === "string") {
                        warning("duplicate entity id '" + item.id + "' in " + where + "; the earlier one is ignored and the later one is used", LogCode.DUPLICATE_ID, "entity '" + item.id + "' in dataset '" + this.id + "'");
                        continue;
                    }
                    const id = this._applyEntity(item, updates);
                    if (id !== null) seen.add(id);
                }
            } else warning("entities of " + where + " must be an array; ignored", LogCode.INVALID_VALUE, where + ".entities");
        }
        if (!this._checkActive()) return;
        if (snapshot) {
            for (const id of this._records.keys()) if (!seen.has(id)) this._deleteEntity(id);
            for (const id of this._tracksByLocalId.keys()) if (!seen.has(id)) this._deleteEntity(id);
        }
        if (json.interpolation !== undefined) this._applyInterpolation(json.interpolation, where);
        if (json.samples !== undefined) {
            for (const series of parseSamples(json.samples, this._ctx.timeBase, where, warning)) {
                this._applySeries(series);
            }
        }
        if (this._isRealtime()) this._prune(this._ctx.globalClock.sceneTime);
        if (updates.rebound || json.interpolation !== undefined || json.samples !== undefined) this._ctx.globalClock.apply();
    }

    private _applyEntity(value: unknown, updates: { rebound: boolean }): string | null {
        const ctx = this._ctx;
        if (!isPlainObject(value)) {
            ctx.warn("entity in dataset '" + this.id + "' requires a string id; ignored", LogCode.INVALID_VALUE, "entity in dataset '" + this.id + "'");
            return null;
        }
        const item = Object.fromEntries(Object.entries(value));
        if (!isValidName(item.id)) {
            ctx.warn("entity id in dataset '" + this.id + "' must be " + NAME_TEXT + " (got " + describeValue(item.id) + "); ignored", LogCode.INVALID_VALUE, "entity id " + describeValue(item.id) + " in dataset '" + this.id + "'");
            return null;
        }
        const id = item.id;
        if (typeof item.delete === "boolean" && item.delete) {
            if (this._checkActive()) this._deleteEntity(id);
            return null;
        }
        const where = "entity '" + id + "' in dataset '" + this.id + "'";
        if (typeof item.type === "string" && CLOUD_DATASET_TYPES.includes(item.type) &&
            Object.prototype.hasOwnProperty.call(item, "source")) {
            ctx.warn("unknown key 'source' in " + where + " is ignored", LogCode.UNKNOWN_KEY, where + ".source");
            delete item.source;
        }
        const interval = parseAvailability(item.availability, ctx.timeBase, where, ctx.warn);
        if (!this._checkActive()) return null;
        const definition = definitionValue(item);
        const existing = this._records.get(id);
        if (existing && equalDefinition(existing.definition, definition)) {
            if (typeof item.type === "string") {
                warnUnknownKeys(item, entityKeys(item.type), where, ctx.warn);
                if (Array.isArray(item.boundaries)) {
                    for (const boundary of item.boundaries) if (isPlainObject(boundary)) {
                        warnUnknownKeys(boundary, ["type", "points"], "boundary of " + where, ctx.warn);
                    }
                }
            }
            if (this._checkActive()) ctx.tracker.setInterval(existing, interval);
            return id;
        }
        if (existing) this._deleteEntity(id, true);
        if (!this._checkActive()) return null;
        this._createRecord(id, item, definition, interval, updates);
        return id;
    }

    private _createRecord(
        id: string, item: Record<string, unknown>, definition: unknown, interval: Interval, updates: { rebound: boolean },
    ): void {
        const ctx = this._ctx;
        const record: EntityRecord = {
            definition, presence: { show() {}, hide() {} }, state: { active: true }, entity: null,
            type: typeof item.type === "string" ? item.type : undefined,
        };
        const isCanceled = (): boolean => this._disposed || !record.state.active || ctx.isCanceled();
        let presence: Presence | null;
        let entity: Entity | null = null;
        if (typeof item.type === "string" && CLOUD_DATASET_TYPES.includes(item.type)) {
            warnUnknownKeys(item, entityKeys(item.type), "entity '" + id + "'", ctx.warn);
            if (!this._checkActive()) return;
            presence = cloudDatasetPresence({ ...ctx, isCanceled, isDetached: () => this._disposed || !record.state.active }, item);
        } else {
            const refs = Object.create(null) as Entity.ReferenceMap;
            if (typeof item.type === "string" && item.type === "model") {
                for (const [name, model] of ctx.sceneModels) refs[name] = model;
                for (const [name, model] of this._models) refs[name] = model;
            }
            const removedByApp = deferredRemovedByAppCheck();
            entity = createEntity({
                scene: ctx.scene, refs, base: this._base, warn: ctx.warn, images: ctx.images, isCanceled,
                imageUsage: new ImageIconEntity.ImageUsage(recordDead(record.state, ctx), removedByApp.isRemovedByApp),
            }, item);
            if (entity && ctx.attributions) entity.setAttributions(ctx.attributions);
            const itemPresence = entity ? entityPresence(ctx.scene, entity, isCanceled) : null;
            if (itemPresence) removedByApp.setCheck(itemPresence.isRemovedByApp);
            presence = itemPresence;
        }
        if (!presence || !this._checkActive()) { record.state.active = false; return; }
        record.presence = presence;
        record.entity = entity;
        this._records.set(id, record);
        if (entity) ctx.setReference(this.id + "/" + id, entity);
        ctx.tracker.add(record, presence, interval, () => this._visible);
        const tracks = this._tracksByLocalId.get(id);
        for (const [key, track] of tracks ?? []) {
            this._bindTrack(track);
            if (track.slot) {
                updates.rebound = true;
                continue;
            }
            // 新しい型に結び直せないサンプルは残さず、あとで正しい形のサンプルを送れば使われるようにする。
            tracks?.delete(key);
            this._tracks.delete(key);
        }
        if (tracks?.size === 0) this._tracksByLocalId.delete(id);
    }

    private _deleteEntity(id: string, preserveTracks = false): void {
        for (const [key, track] of this._tracksByLocalId.get(id) ?? []) {
            if (track.slot) this._ctx.registry.unbind(track.slot.key);
            track.slot = null;
            if (!preserveTracks) this._tracks.delete(key);
        }
        if (!preserveTracks) this._tracksByLocalId.delete(id);
        const record = this._records.get(id);
        if (!record) return;
        this._ctx.tracker.remove(record);
        record.presence.hide();
        // アプリが足したエンティティも、データセットから消すときは外す。
        if (record.entity?.isAttached()) this._ctx.scene.removeEntity(record.entity);
        record.state.active = false;
        this._ctx.setReference(this.id + "/" + id, null);
        this._records.delete(id);
    }

    /** シーン時刻が進んだとき、realtime で使われない古いサンプルを捨てる。 */
    onTime(time: number): void {
        if (!this._isRealtime() || Math.abs(time - this._lastPrune) < 1) return;
        this._prune(time);
    }

    private _applyInterpolation(value: unknown, where: string): void {
        if (!isPlainObject(value)) {
            this._ctx.warn("interpolation of " + where + " must be an object of { target: interpolation }; ignored", LogCode.INVALID_VALUE, where + ".interpolation");
            return;
        }
        for (const target of Object.keys(value)) {
            if (target === COMMENT_KEY) continue;
            let ref;
            try {
                ref = parseTargetRef(target);
            } catch (error) {
                this._ctx.warn(errorText(error) + "; interpolation ignored", LogCode.INVALID_VALUE, where + " interpolation '" + target + "'");
                continue;
            }
            if (ref.pointer.length !== 1 || !ANIMATABLE_NAMES.has(ref.pointer[0])) {
                const name = ref.pointer.join("/");
                this._ctx.warn("'" + name + "' is not an animatable parameter (interpolation for '" + target + "' in " + where + "); interpolation ignored", LogCode.INVALID_VALUE, where + " interpolation '" + target + "'");
                continue;
            }
            const key = targetKey(ref);
            const interpolation = parseInterpolation(value[target], target, this._ctx.warn, "interpolation");
            if (interpolation === null) continue;
            const track = this._tracks.get(key);
            if (track && !this._checkInterpolation(interpolation, track.samples.type, target)) continue;
            this._interpolations.set(key, interpolation);
            if (track && track.samples.interpolation !== interpolation) {
                track.samples.setInterpolation(interpolation);
                if (track.samples.updateCurve()) this._bindTrack(track);
            }
        }
    }

    private _applySeries(series: SampleSeries): void {
        const record = this._records.get(series.ref.target);
        const where = "samples for '" + series.target + "' in dataset '" + this.id + "'";
        if (!record) {
            this._ctx.warn("samples for '" + series.target + "' refer to an entity not defined in dataset '" + this.id + "'; samples dropped", LogCode.MISSING_REFERENCE, "entity '" + series.ref.target + "' in dataset '" + this.id + "'");
            return;
        }
        const parameter = animatableParameter(record.type ?? "", series.ref.pointer);
        if (!parameter) {
            const name = series.ref.pointer.join("/");
            this._ctx.warn("'" + name + "' of " + (record.type ?? "entity") + " is not animatable (" + where + "); samples dropped", LogCode.INVALID_VALUE, where);
            return;
        }
        if (!parameter.types.some(name => Type.find(name) === series.kv.type)) {
            this._ctx.warn(where + " have values of the wrong shape ('" + series.ref.pointer.join("/") + "' of " + record.type
                + " takes " + parameter.types.join(" or ") + " values); samples dropped", LogCode.INVALID_VALUE, where);
            return;
        }
        const bad = outOfRangeKeys(parameter, series.kv);
        if (bad.length > 0) {
            this._ctx.warn(bad.length + " sample(s) for '" + series.target + "' in dataset '" + this.id
                + "' have values out of range (each must be " + parameter.range?.text + "); those samples skipped", LogCode.INVALID_VALUE, "samples for '" + series.target + "' in dataset '" + this.id + "'");
            if (bad.length === series.times.length) return;
            series = withoutKeys(series, bad);
        }

        const key = targetKey(series.ref);
        let track = this._tracks.get(key);
        if (track) {
            if (track.samples.type !== series.kv.type || track.samples.dimension !== series.kv.dimension) {
                this._ctx.warn("samples for '" + series.target + "' in dataset '" + this.id
                    + "' have a different value type from the existing samples; samples dropped", LogCode.INVALID_VALUE, "samples for '" + series.target + "' in dataset '" + this.id + "'");
                return;
            }
            track.samples.merge(series.times, series.kv);
            if (track.samples.updateCurve()) this._bindTrack(track);
            return;
        }

        let interpolation = this._interpolations.get(key);
        if (interpolation !== undefined && !this._checkInterpolation(interpolation, series.kv.type, series.target)) {
            interpolation = undefined;
        }
        const samples = new TrackSamples(
            interpolation ?? defaultInterpolation(series.kv.type), series.kv.type, series.kv.dimension, series.kv.quaternion,
        );
        samples.merge(series.times, series.kv);
        samples.updateCurve();
        track = { localId: series.ref.target, target: series.target, pointer: series.ref.pointer, samples, slot: null };
        this._bindTrack(track);
        if (!track.slot) return;
        this._tracks.set(key, track);
        let entityTracks = this._tracksByLocalId.get(track.localId);
        if (!entityTracks) {
            entityTracks = new Map();
            this._tracksByLocalId.set(track.localId, entityTracks);
        }
        entityTracks.set(key, track);
    }

    private _bindTrack(track: TrackRecord): void {
        const record = this._records.get(track.localId);
        const curve = track.samples.curve;
        if (!record?.entity || !record.type || !curve) return;
        if (track.slot) {
            try {
                track.slot.bind(this._ctx.globalClock.updater, curve);
            } catch (error) {
                this._ctx.warn("cannot bind '" + track.slot.key + "': " + errorText(error), LogCode.INVALID_VALUE, "dataset '" + this.id + "' track '" + track.target + "'");
            }
            return;
        }
        const slot = resolveEntitySlot(
            { entity: record.entity, type: record.type },
            { target: track.localId, pointer: track.pointer },
            track.target,
            this._ctx.warn,
        );
        if (!slot) return;
        const namespaced = { ...slot, key: this.id + "/" + slot.key };
        if (this._ctx.registry.bind(namespaced, this._ctx.globalClock.updater, curve)) track.slot = namespaced;
    }

    private _isRealtime(): boolean {
        return this._ctx.globalClock.mode === "realtime";
    }

    private _prune(time: number): void {
        this._lastPrune = time;
        for (const track of this._tracks.values()) {
            if (track.samples.pruneBefore(time) && track.samples.updateCurve()) this._bindTrack(track);
        }
    }

    private _checkInterpolation(interpolation: Interpolation, type: Type, target: string): boolean {
        if (type === Type.find("string") && interpolation !== "step") {
            this._ctx.warn("string values require 'step' interpolation (target '" + target + "'); interpolation ignored", LogCode.INVALID_VALUE, "dataset '" + this.id + "' interpolation '" + target + "'");
            return false;
        }
        return true;
    }
}

function withoutKeys(series: SampleSeries, excluded: readonly number[]): SampleSeries {
    const times: number[] = [];
    const values: (number | string)[] = [];
    const excludedIndices = new Set(excluded);
    for (let i = 0; i < series.times.length; ++i) {
        if (excludedIndices.has(i)) continue;
        times.push(series.times[i]);
        for (let j = 0; j < series.kv.dimension; ++j) {
            values.push(series.kv.values[i * series.kv.dimension + j]);
        }
    }
    return {
        ...series,
        times,
        kv: { ...series.kv, values },
    };
}

/** 定義を入力から切り離し、知らないキーとコメントを比較から除く。 */
function definitionValue(item: Record<string, unknown>): unknown {
    const known = typeof item.type === "string" ? entityKeys(item.type) : ["id", "type"];
    const rest = Object.fromEntries(Object.entries(item).filter(([key]) => key !== "availability" && key !== "delete" && known.includes(key)));
    if (Array.isArray(rest.boundaries)) {
        rest.boundaries = rest.boundaries.map((boundary: unknown) => isPlainObject(boundary)
            ? Object.fromEntries(Object.entries(boundary).filter(([key]) => key === "type" || key === "points")) : boundary);
    }
    return copyValue(rest, new Map());
}

function copyValue(value: unknown, seen: Map<object, unknown>): unknown {
    if (!isPlainObject(value) && !Array.isArray(value)) return value;
    if (seen.has(value)) return seen.get(value);
    const copy: Record<string, unknown> | unknown[] = Array.isArray(value) ? [] : Object.create(null) as Record<string, unknown>;
    seen.set(value, copy);
    for (const [key, child] of Object.entries(value)) {
        if (key !== COMMENT_KEY) Object.defineProperty(copy, key, { value: copyValue(child, seen), enumerable: true, writable: true, configurable: true });
    }
    if (Array.isArray(value) && Array.isArray(copy)) copy.length = value.length;
    return copy;
}

function equalDefinition(a: unknown, b: unknown, seen = new Map<object, Set<object>>()): boolean {
    if (Object.is(a, b)) return true;
    if ((!isPlainObject(a) && !Array.isArray(a)) || (!isPlainObject(b) && !Array.isArray(b))) return false;
    if (Array.isArray(a) !== Array.isArray(b)) return false;
    if (Array.isArray(a) && Array.isArray(b) && a.length !== b.length) return false;
    if (seen.get(a)?.has(b)) return true;
    const matches = seen.get(a) ?? new Set<object>();
    matches.add(b);
    seen.set(a, matches);
    const left = Object.entries(a);
    return left.length === Object.keys(b).length && left.every(([key, value]) =>
        Object.prototype.hasOwnProperty.call(b, key) && equalDefinition(value, b[key as keyof typeof b], seen));
}

export default DataSet;
