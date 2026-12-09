/**
 * シーンファイル v2 の構築
 *
 * @module
 */

import type Scene from "../Scene";
import type Resource from "../Resource";
import { URLResource } from "../Resource";
import { MaprayError, LogCode, describeValue } from "../MaprayError";
import type CloudApi from "../cloud/CloudApi";
import type DemLayer from "../DemLayer";
import type Entity from "../Entity";
import ImageIconEntity from "../ImageIconEntity";
import type ModelContainer from "../ModelContainer";
import type PointCloud from "../PointCloud";
import type B3dScene from "../B3dScene";
import type { Attributions } from "../Attribution";
import GeoMath, { type Vector3 } from "../GeoMath";
import GeoPoint from "../GeoPoint";
import { ImageIconLoader } from "../IconLoader";
import * as ViewerDefs from "../ViewerDefs";
import SourceFactory from "./SourceFactory";
import AvailabilityTracker, { parseAvailability } from "./availability";
import TimeBase from "./time_base";
import { type LogSink, type LogBuffer, COMMENT_KEY, createLogBuffer, createLogSink, loadFailureCode, errorText as diagnosticErrorText, DATE_TIME_TEXT, NAME_TEXT, isValidName, isFiniteNumber, isPlainObject, parseDateTime, supersededIndices, warnUnknownKeys } from "./diagnostics";
import GlobalClock from "./GlobalClock";
import { applyCamera, type CameraTarget } from "./CameraHandler";
import { moonDirection, sunDirection } from "./astronomy";
import { createEntity, CLOUD_DATASET_TYPES, entityKeys, type ImageLoaders } from "./entity_factory";
import { loadModels } from "./model_loader";
import { entityPresence, cloudDatasetPresence, deferredRemovedByAppCheck } from "./context";
import type Curve from "../animation/Curve";
import SceneAnimation from "./SceneAnimation";
import BindingRegistry from "./BindingRegistry";
import { parseTrack } from "./track_parser";
import { createCurve } from "./curve_factory";
import { animatableParameter, outOfRangeKeys, resolveEntitySlot, type BindingSlot } from "./binding_catalog";
import DataSet from "./DataSet";
import SceneDataset from "./SceneDataset";
import { checkDataVersion } from "./schema";

/** SceneLoader から渡す構築の設定 */
export interface V2BuildOption {
    scene: Scene;
    /** 相対 URL の基点となる Scene リソース */
    baseResource: Resource;
    cloudApi?: CloudApi;
    onLoadDem?: (layer: DemLayer, prop: object) => void;
    onLoadPointCloud?: (pointCloud: PointCloud, prop: object) => void;
    onLoadB3dScene?: (b3dScene: B3dScene, prop: object) => void;
    attributions?: Attributions;
    camera?: CameraTarget;
    /** キャンセルされていたら例外を投げる */
    checkCancel: () => void;
    isCanceled: () => boolean;
}

const IMPLEMENTED_SECTIONS: readonly string[] = ["mapray_scene", "meta", "$schema", "global_clock", "sources", "terrain", "imagery", "viewer", "environment", "camera", "models", "entities", "animations", "data"];

/** SceneLoader から v2 のシーンの構築を任される内部クラス */
class V2SceneBuilder {
    /** 構築中と読み込み後の処理で共有する、この builder のログ出力先 */
    readonly warn: LogSink;

    private _option?: V2BuildOption;
    private readonly _dataset_option: Pick<V2BuildOption, "scene" | "baseResource" | "cloudApi" |
        "attributions" | "onLoadPointCloud" | "onLoadB3dScene" | "checkCancel" | "isCanceled">;
    private _json: Record<string, unknown>;
    private _warning: LogSink;
    private readonly _log_buffer: LogBuffer;
    private _failed = false;
    private _building = false;
    private _clock!: GlobalClock;
    private _sources?: SourceFactory;
    private _tracker!: AvailabilityTracker;
    private _time_base!: TimeBase;
    private _models = new Map<string, ModelContainer>();
    private readonly _entities = new Map<string, Entity>();
    private readonly _ids = new Map<Entity, string>();
    private readonly _entity_types = new Map<string, string>();
    private readonly _animations = new Map<string, SceneAnimation>();
    private readonly _datasets = new Map<string, DataSet>();
    private readonly _dataset_handles = new Map<string, SceneDataset>();
    /** データファイルを取得中の宣言。removeDataset で消すと、取得が終わっても登録しない。 */
    private readonly _pending_datasets = new Map<string, Set<object>>();
    /**
     * 読み込み中の画像だけを共有する。読み終えた画像を保持すると、同じ URL で内容が変わる画像が古いまま残る。
     * 基点の Resource が違うと同じ URL でも transform (認証情報・ヘッダ・URL の書き換え) が違うことがあるので、基点ごとに分ける。
     */
    private readonly _images = new WeakMap<Resource, ImageLoaders>();
    readonly registry: BindingRegistry;

    constructor(option: V2BuildOption, json: Record<string, unknown>) {
        this._option = option;
        const { scene, baseResource, cloudApi, attributions, onLoadPointCloud, onLoadB3dScene, checkCancel, isCanceled } = option;
        this._dataset_option = { scene, baseResource, cloudApi, attributions, onLoadPointCloud, onLoadB3dScene, checkCancel, isCanceled };
        this._json = json;
        const url = baseResource instanceof URLResource ? baseResource.url : undefined;
        this._warning = createLogSink(scene, url);
        this._log_buffer = createLogBuffer(scene);
        this.warn = (message, code, feature, target, level) => this._warning(message, code, feature, target, level);
        this.registry = new BindingRegistry(this.warn);
    }

    private _imagesFor(base: Resource): ImageLoaders {
        let loaders = this._images.get(base);
        if (!loaders) {
            loaders = new LazyImageLoaders();
            this._images.set(base, loaders);
        }
        return loaders;
    }

    /** 構築完了後に Scene に渡すグローバル時計。 */
    get global_clock(): GlobalClock { return this._clock; }

    getEntityById(id: string): Entity | null { return this._entities.get(id) ?? null; }
    getEntityId(entity: Entity): string | undefined { return this._ids.get(entity); }
    getModel(name: string): ModelContainer | null {
        const slash = name.indexOf("/");
        return slash < 0 ? this._models.get(name) ?? null
            : this._datasets.get(name.slice(0, slash))?.getModel(name.slice(slash + 1)) ?? null;
    }
    getAnimation(id: string): SceneAnimation | undefined { return this._animations.get(id); }
    getDataset(id: string): SceneDataset | undefined { return this._dataset_handles.get(id); }

    addDataset(id: string, source: SceneDataset.Source): Promise<SceneDataset | undefined> {
        if (!isValidName(id)) {
            throw new Error("dataset id must be " + NAME_TEXT + " (got " + describeValue(id) + ")");
        }
        if (this._datasets.has(id)) {
            throw new Error("dataset id '" + id + "' is already in use; call removeDataset() first to replace it");
        }
        return this._addDataset({ ...Object.fromEntries(Object.entries(source)), id }, "dataset " + describeValue(id) + " (addDataset)", true)
            .then(dataset => dataset && this._datasets.get(dataset.id) === dataset ? this._dataset_handles.get(dataset.id) : undefined);
    }

    removeDataset(id: string): void {
        this._pending_datasets.delete(id);
        const dataset = this._datasets.get(id);
        if (!dataset) return;
        dataset.dispose();
        this._datasets.delete(id);
        this._dataset_handles.get(id)?.markRemoved();
        this._dataset_handles.delete(id);
    }

    /** Scene ファイル v2 を検査して構築を完了する。 */
    async build(): Promise<void> {
        const option = this._option;
        if (!option) {
            throw new MaprayError(LogCode.INVALID_STATE, "construction settings have already been released");
        }
        this._building = true;
        const warning = this._warning;
        this._warning = (message, code, feature, target, level) => {
            warning(message, code, feature, target, level);
            option.checkCancel();
        };
        try {
            option.checkCancel();
            if (this._json.mapray_scene !== "2.0") {
                throw new MaprayError(LogCode.UNSUPPORTED_FEATURE, "unsupported mapray_scene version: " + describeValue(this._json.mapray_scene), { feature: "mapray_scene" });
            }
            for (const key of Object.keys(this._json)) {
                if (IMPLEMENTED_SECTIONS.includes(key) || key === COMMENT_KEY) continue;
                this.warn("unknown section '" + key + "' is ignored", LogCode.UNKNOWN_KEY, key);
            }
            this._checkMeta(this._json.meta);
            option.checkCancel();
            this._clock = this._createClock(this._json.global_clock);
            this._time_base = new TimeBase(this._clock.epochMs);
            this._sources = new SourceFactory(this._json.sources, option.cloudApi,
                option.baseResource, this.warn);
            const sources = this._sources;
            this._tracker = new AvailabilityTracker(this._clock.sceneTime);
            this._clock.addTimeListener(time => this._tracker.update(time));
            this._clock.addTimeListener(time => {
                for (const dataset of this._datasets.values()) dataset.onTime(time);
            });
            const tracker = this._tracker;
            const clock = this._clock;
            clock.addFrameListener(() => {
                if (!clock.playing) tracker.refresh();
            });
            this._applyViewer(this._json.viewer, option);
            await this._applyTerrain(this._json.terrain, option, sources);
            option.checkCancel();
            await this._applyImagery(this._json.imagery, option, sources);
            option.checkCancel();
            this._syncRealtimeClock();
            await this._applyModels(this._json.models, option);
            option.checkCancel();
            this._syncRealtimeClock();
            this._applyEnvironment(this._json.environment, this._json.camera, option);
            option.checkCancel();
            this._applyEntities(this._json.entities, option);
            option.checkCancel();
            this._applyAnimations(this._json.animations, option);
            option.checkCancel();
            // camera 照明の光の向きは camera.position で決めたので、データファイルの取得を待たずにカメラも動かす。
            applyCamera(this._json.camera, option.camera, this.warn);
            option.checkCancel();
            await this._applyData(this._json.data);
            option.checkCancel();
            if (this._json.data !== undefined) this._syncRealtimeClock();
        } catch (error) {
            this._failed = true;
            throw error;
        } finally {
            this._building = false;
            this._warning = warning;
            this._json = {};
            this._option = undefined;
            this._sources = undefined;
        }
    }

    private _checkDatasetCancel(): void {
        if (this._building) this._dataset_option.checkCancel();
    }

    private _setDatasetReference(id: string, entity: Entity | null): void {
        const old = this._entities.get(id);
        if (old) this._ids.delete(old);
        if (entity) { this._entities.set(id, entity); this._ids.set(entity, id); }
        else this._entities.delete(id);
    }

    private async _applyData(json: unknown): Promise<void> {
        if (json === undefined) return;
        if (!Array.isArray(json)) { this.warn("data must be an array; ignored", LogCode.INVALID_VALUE, "data"); return; }
        const declarations = json.map((item: unknown) => isPlainObject(item) ? Object.fromEntries(Object.entries(item)) : item);
        const superseded = supersededIndices(declarations);
        for (const [index, item] of declarations.entries()) {
            this._dataset_option.checkCancel();
            if (superseded.has(index) && isPlainObject(item) && typeof item.id === "string") {
                this.warn("duplicate dataset id '" + item.id + "'; the earlier one is ignored and the later one is used", LogCode.DUPLICATE_ID, "dataset '" + item.id + "'");
                continue;
            }
            await this._addDataset(item, "dataset" + (isPlainObject(item) && typeof item.id === "string" ? " '" + item.id + "'" : ""));
            this._dataset_option.checkCancel();
        }
    }

    private async _addDataset(value: unknown, where: string, runtime = false): Promise<DataSet | null> {
        const option = this._dataset_option;
        if (!isPlainObject(value)) { this.warn("dataset requires a string id; ignored", LogCode.INVALID_VALUE, where); return null; }
        const decl = Object.fromEntries(Object.entries(value));
        if (!isValidName(decl.id)) {
            this.warn("dataset id must be " + NAME_TEXT + " (got " + describeValue(decl.id) + "); ignored", LogCode.INVALID_VALUE, where + ".id");
            return null;
        }
        const id = decl.id;
        warnUnknownKeys(decl, ["id", "url", "packets", "visibility"], where, this.warn);
        if (this._datasets.has(id)) {
            // addDataset() からは、未知のキーの警告のコールバックが同じ id を登録したときにここへ来る。
            if (runtime) throw new Error("dataset id '" + id + "' is already in use; call removeDataset() first to replace it");
            this.warn("dataset id '" + id + "' is already in use; ignored (call removeDataset first to replace it)", LogCode.DUPLICATE_ID, "dataset '" + id + "'");
            return null;
        }
        let packets: unknown = decl.packets;
        let base = option.baseResource;
        if (decl.url !== undefined && decl.packets !== undefined) {
            this.warn(where + " has both 'url' and 'packets'; 'url' is ignored", LogCode.INVALID_VALUE, where + ".url");
        } else if (typeof decl.url === "string") {
            packets = undefined;
            let file: unknown;
            let failed = false;
            let failure: unknown;
            const reservation = {};
            const reservations = this._pending_datasets.get(id) ?? new Set<object>();
            reservations.add(reservation);
            this._pending_datasets.set(id, reservations);
            let resolved = base;
            try {
                resolved = base.safeResolveResource(decl.url);
                file = await resolved.loadAsJson();
                this._checkDatasetCancel();
                checkDataVersion(file);
            } catch (error) {
                this._checkDatasetCancel();
                failed = true;
                failure = error;
            }
            // 取得中に removeDataset された宣言は登録しない。
            const pending = this._pending_datasets.get(id);
            if (!pending?.delete(reservation)) return null;
            if (pending.size === 0) this._pending_datasets.delete(id);
            if (failed) {
                // 読めなかったデータセットは空で始まり、相対 URL の基点は Scene ファイルのままにする。
                this.warn("cannot load the data file '" + decl.url + "' of " + where + ": " + diagnosticErrorText(failure) + "; the dataset starts empty", loadFailureCode(failure), where + ".url");
            } else if (isPlainObject(file)) {
                base = resolved;
                warnUnknownKeys(file, ["mapray_data", "packets", "$schema"], "data file of " + where, this.warn);
                packets = Object.prototype.hasOwnProperty.call(file, "packets") ? file.packets : undefined;
            }
        } else if (decl.url !== undefined) this.warn("url of " + where + " must be a string; ignored", LogCode.INVALID_VALUE, where + ".url");
        let visible = true;
        if (decl.visibility !== undefined) {
            if (typeof decl.visibility === "boolean") visible = decl.visibility;
            else this.warn("visibility of " + where + " must be a boolean; ignored", LogCode.INVALID_VALUE, where + ".visibility");
        }
        this._checkDatasetCancel();
        if (this._failed) return null;
        if (this._datasets.has(id)) {
            // addDataset() からは、取得を待つ間に同じ id が登録されたときにここへ来る。ファイルの宣言はデータの不備なので警告にとどめる。
            if (runtime) throw new Error("dataset id '" + id + "' is already in use; call removeDataset() first to replace it");
            this.warn("dataset id '" + id + "' is already in use; ignored (call removeDataset first to replace it)", LogCode.DUPLICATE_ID, "dataset '" + id + "'");
            return null;
        }
        const dataset = new DataSet({
            scene: option.scene, warn: this.warn, images: this._imagesFor(base), tracker: this._tracker, timeBase: this._time_base,
            sceneModels: this._models, globalClock: this._clock, registry: this.registry, attributions: option.attributions,
            isCanceled: () => this._failed ||
                (option.scene.global_clock !== this._clock && option.isCanceled()),
            checkCancel: () => this._checkDatasetCancel(),
            setReference: (key, entity) => this._setDatasetReference(key, entity),
            cloudApi: option.cloudApi,
            onLoadPointCloud: option.onLoadPointCloud, onLoadB3dScene: option.onLoadB3dScene,
        }, id, base, visible);
        this._datasets.set(id, dataset);
        this._dataset_handles.set(id, new SceneDataset(dataset));
        await applyPackets(dataset, packets, where, this.warn);
        this._checkDatasetCancel();
        return dataset;
    }

    private async _applyModels(json: unknown, option: V2BuildOption): Promise<void> {
        this._models = await loadModels(option.scene, option.baseResource, json, "models", this.warn, option.checkCancel, option.isCanceled);
    }

    private _applyEntities(json: unknown, option: V2BuildOption): void {
        if (json === undefined) return;
        if (!Array.isArray(json)) { this.warn("entities must be an array; ignored", LogCode.INVALID_VALUE, "entities"); return; }
        const refs = Object.create(null) as Entity.ReferenceMap;
        for (const [name, model] of this._models) refs[name] = model;
        const superseded = supersededIndices(json);
        const { scene, isCanceled: loaderIsCanceled } = option;
        const isCanceled = (): boolean => this._failed ||
            (scene.global_clock !== this._clock && loaderIsCanceled());
        for (const [index, item] of json.entries()) {
            option.checkCancel();
            if (!isPlainObject(item)) { this.warn("entity must be an object; ignored", LogCode.INVALID_VALUE, "entities[" + index + "]"); continue; }
            if (typeof item.type !== "string") {
                this.warn("entity type must be a string; entity ignored", LogCode.INVALID_VALUE, "entities[" + index + "].type");
                continue;
            }
            if (item.id !== undefined && !isValidName(item.id)) {
                this.warn("entity id must be " + NAME_TEXT + " (got " + describeValue(item.id) + "); entity ignored", LogCode.INVALID_VALUE, "entities[" + index + "].id");
                continue;
            }
            if (superseded.has(index) && typeof item.id === "string") {
                this.warn("duplicate entity id '" + item.id + "'; the earlier one is ignored and the later one is used", LogCode.DUPLICATE_ID, "entity '" + item.id + "'");
                continue;
            }
            const label = "entity" + (typeof item.id === "string" ? " '" + item.id + "'" : "");
            const path = typeof item.id === "string" ? undefined : "entities[" + index + "]";
            const at = path ?? label;
            if (item.delete !== undefined) this.warn("'delete' is only for packets; ignored in " + label, LogCode.INVALID_VALUE, at + ".delete");
            const interval = parseAvailability(item.availability, this._time_base, label, this.warn, at);
            option.checkCancel();
            if (CLOUD_DATASET_TYPES.includes(item.type)) {
                warnUnknownKeys(item, entityKeys(item.type), label, this.warn, at);
                const presence = cloudDatasetPresence({
                    scene, warn: this.warn, isCanceled,
                    cloudApi: option.cloudApi,
                    onLoadPointCloud: option.onLoadPointCloud,
                    onLoadB3dScene: option.onLoadB3dScene,
                }, item);
                option.checkCancel();
                if (presence) this._tracker.add(presence, presence, interval);
            } else {
                const removedByApp = deferredRemovedByAppCheck();
                const entity = createEntity({
                    scene, base: option.baseResource, refs, warn: this.warn, images: this._imagesFor(option.baseResource), isCanceled,
                    imageUsage: new ImageIconEntity.ImageUsage(isCanceled, removedByApp.isRemovedByApp), path,
                }, item);
                option.checkCancel();
                if (!entity) continue;
                if (option.attributions) entity.setAttributions(option.attributions);
                if (typeof item.id === "string") {
                    this._entities.set(item.id, entity);
                    this._entity_types.set(item.id, item.type);
                    this._ids.set(entity, item.id);
                }
                const presence = entityPresence(scene, entity);
                removedByApp.setCheck(presence.isRemovedByApp);
                this._tracker.add(entity, presence, interval);
            }
        }
    }

    private _applyAnimations(json: unknown, option: V2BuildOption): void {
        if (json === undefined) return;
        if (!Array.isArray(json)) { this.warn("animations must be an array; ignored", LogCode.INVALID_VALUE, "animations"); return; }
        const plans: { id: string; duration?: number; range: SceneAnimation.Range; autoplay: boolean; ignoreGlobalClock: boolean }[] = [];
        const candidates: { owner: number; target: string; slot: BindingSlot; curve: Curve; end: number }[] = [];
        const superseded = supersededIndices(json);
        for (const [index, item] of json.entries()) {
            option.checkCancel();
            if (!isPlainObject(item) || typeof item.id !== "string") {
                this.warn("animation requires a string id; ignored", LogCode.INVALID_VALUE, "animations[" + index + "].id");
                continue;
            }
            if (!isValidName(item.id)) {
                this.warn("animation id must be " + NAME_TEXT + " (got " + describeValue(item.id) + "); ignored", LogCode.INVALID_VALUE, "animations[" + index + "].id");
                continue;
            }
            if (superseded.has(index)) {
                this.warn("duplicate animation id '" + item.id + "'; the earlier one is ignored and the later one is used", LogCode.DUPLICATE_ID, "animation '" + item.id + "'");
                continue;
            }
            const where = "animation '" + item.id + "'";
            warnUnknownKeys(item, ["id", "duration", "range", "autoplay", "ignore_global_clock", "tracks"], where, this.warn);
            const tracks = [];
            if (item.tracks !== undefined) {
                if (Array.isArray(item.tracks)) {
                    for (const json of item.tracks) {
                        const track = parseTrack(json, where, this.warn);
                        if (track) tracks.push(track);
                    }
                } else {
                    this.warn("tracks of " + where + " must be an array; ignored", LogCode.INVALID_VALUE, where + ".tracks");
                }
            }
            let duration: number | undefined;
            if (item.duration !== undefined) {
                if (isFiniteNumber(item.duration) && item.duration >= 0) duration = item.duration;
                else this.warn("duration of " + where + " must be a non-negative number; ignored", LogCode.INVALID_VALUE, where + ".duration");
            }
            let range: SceneAnimation.Range = "clamp";
            if (item.range !== undefined) {
                if (typeof item.range === "string" && (item.range === "loop" || item.range === "clamp")) range = item.range;
                else this.warn("unknown range " + describeValue(item.range) + " in " + where + "; using 'clamp'", LogCode.INVALID_VALUE, where + ".range");
            }
            const flag = (key: "autoplay" | "ignore_global_clock"): boolean => {
                if (item[key] === undefined) return false;
                if (typeof item[key] === "boolean") return item[key];
                this.warn(key + " of " + where + " must be a boolean; ignored", LogCode.INVALID_VALUE, where + "." + key);
                return false;
            };
            const owner = plans.length;
            plans.push({ id: item.id, duration, range, autoplay: flag("autoplay"), ignoreGlobalClock: flag("ignore_global_clock") });
            for (const track of tracks) {
                const entity = this._entities.get(track.ref.target);
                const type = this._entity_types.get(track.ref.target);
                const target = entity && type ? { entity, type } : null;
                const slot = resolveEntitySlot(target, track.ref, track.target, this.warn);
                if (!slot || !target) continue;
                const curve = createCurve(track.interpolation ?? "linear", track.kv, track.times, track.target, this.warn);
                if (!curve) continue;
                const parameter = animatableParameter(target.type, track.ref.pointer);
                if (outOfRangeKeys(parameter, track.kv).length > 0) {
                    this.warn("track '" + track.target + "' has values out of range (each must be " + parameter?.range?.text + "); track skipped", LogCode.INVALID_VALUE, where + " track '" + track.target + "'");
                    continue;
                }
                if (!slot.accepts(curve)) {
                    this.warn("track '" + track.target + "' has values of the wrong shape ('" + track.ref.pointer.join("/")
                        + "' of " + target.type + " takes " + slot.typeText + " values); track skipped", LogCode.INVALID_VALUE, where + " track '" + track.target + "'");
                    continue;
                }
                candidates.push({ owner, target: track.target, slot, curve, end: track.times[track.times.length - 1] });
            }
        }
        const last = new Map<string, typeof candidates[number]>();
        for (const candidate of candidates) last.set(candidate.slot.key, candidate);
        const bound = candidates.filter(candidate => {
            const winner = last.get(candidate.slot.key);
            if (!winner || winner === candidate) return true;
            this.warn("track '" + candidate.target + "' of animation '" + plans[candidate.owner].id
                + "' is ignored; a later track of animation '" + plans[winner.owner].id + "' animates the same parameter", LogCode.DUPLICATE_ID, "animation '" + plans[candidate.owner].id + "' track '" + candidate.target + "'");
            return false;
        });
        // 既定の duration は、無視したトラックを数えず、結合するトラックの最後のキーフレームの時刻から決める。
        const ends = plans.map(() => 0);
        for (const candidate of bound) ends[candidate.owner] = Math.max(ends[candidate.owner], candidate.end);
        const animations = plans.map((plan, index) => new SceneAnimation(
            plan.id, plan.duration ?? ends[index], plan.range, plan.autoplay, plan.ignoreGlobalClock, this.warn, this._log_buffer));
        for (const candidate of bound) {
            this.registry.bind(candidate.slot, animations[candidate.owner].updater, candidate.curve);
            option.checkCancel();
        }
        for (const animation of animations) {
            this._animations.set(animation.id, animation);
            this._clock.addAnimation(animation);
            animation.apply();
        }
    }

    /** meta は表示に影響しないので、知らないキーと型の合わない値を警告するだけにする */
    private _checkMeta(json: unknown): void {
        if (json === undefined) return;
        if (!isPlainObject(json)) {
            this.warn("meta must be an object; ignored", LogCode.INVALID_VALUE, "meta");
            return;
        }
        warnUnknownKeys(json, ["name", "description"], "meta", this.warn);
        for (const key of ["name", "description"]) {
            if (json[key] !== undefined && typeof json[key] !== "string") this.warn("meta." + key + " must be a string; ignored", LogCode.INVALID_VALUE, "meta." + key);
        }
    }

    private _applyViewer(json: unknown, option: V2BuildOption): void {
        let viewerJson: Record<string, unknown> = {};
        if (json !== undefined) {
            if (isPlainObject(json)) {
                warnUnknownKeys(json, ["render_mode", "visibility"], "viewer", this.warn);
                viewerJson = json;
            } else {
                this.warn("viewer must be an object; ignored", LogCode.INVALID_VALUE, "viewer");
            }
        }

        const viewer = option.scene.viewer;
        let renderMode: ViewerDefs.RenderMode = ViewerDefs.RenderMode.SURFACE;
        if (viewerJson.render_mode !== undefined) {
            const mode = viewerJson.render_mode;
            if (typeof mode === "string" && mode === "wireframe") renderMode = ViewerDefs.RenderMode.WIREFRAME;
            else if (typeof mode !== "string" || mode !== "surface") {
                this.warn("unknown render_mode " + describeValue(mode) + " is ignored", LogCode.INVALID_VALUE, "viewer.render_mode");
            }
        }
        viewer.render_mode = renderMode;

        let visibility: Record<string, unknown> = {};
        if (viewerJson.visibility !== undefined) {
            if (isPlainObject(viewerJson.visibility)) {
                warnUnknownKeys(viewerJson.visibility, ["ground", "entity", "b3d_scene", "point_cloud"], "viewer.visibility", this.warn);
                visibility = viewerJson.visibility;
            } else {
                this.warn("viewer.visibility must be an object; ignored", LogCode.INVALID_VALUE, "viewer.visibility");
            }
        }
        const categories = {
            ground: ViewerDefs.Category.GROUND,
            entity: ViewerDefs.Category.ENTITY,
            b3d_scene: ViewerDefs.Category.B3D_SCENE,
            point_cloud: ViewerDefs.Category.POINT_CLOUD,
        };
        for (const key of Object.keys(categories) as (keyof typeof categories)[]) {
            const setting = visibility[key];
            let value: boolean;
            if (setting === undefined) {
                value = true;
            } else if (typeof setting === "boolean") {
                value = setting;
            } else {
                this.warn("viewer.visibility." + key + " must be a boolean; ignored", LogCode.INVALID_VALUE, "viewer.visibility." + key);
                value = true;
            }
            viewer.setVisibility(categories[key], value);
        }
    }

    private _applyEnvironment(json: unknown, cameraJson: unknown, option: V2BuildOption): void {
        let environment: Record<string, unknown> = {};
        if (json !== undefined) {
            if (isPlainObject(json)) {
                warnUnknownKeys(json, ["lighting", "atmosphere", "sun", "moon", "star"], "environment", this.warn);
                environment = json;
            } else {
                this.warn("environment must be an object; ignored", LogCode.INVALID_VALUE, "environment");
            }
        }

        const viewer = option.scene.viewer;
        const hasDate = this._clock.date !== undefined;
        const item = (key: "atmosphere" | "sun" | "moon" | "star"): Record<string, unknown> => {
            const value = environment[key];
            if (value === undefined) return {};
            if (!isPlainObject(value)) {
                this.warn("environment." + key + " must be an object; ignored", LogCode.INVALID_VALUE, "environment." + key);
                return {};
            }
            const pointKey = key === "sun" ? "subsolar_point" : key === "moon" ? "sublunar_point" : undefined;
            warnUnknownKeys(value, ["visibility", ...(pointKey ? [pointKey] : [])], "environment." + key, this.warn);
            return value;
        };
        const flag = (key: "atmosphere" | "sun" | "moon" | "star", object: Record<string, unknown>): boolean => {
            if (object.visibility === undefined) return true;
            if (typeof object.visibility === "boolean") return object.visibility;
            this.warn("environment." + key + ".visibility must be a boolean; ignored", LogCode.INVALID_VALUE, "environment." + key + ".visibility");
            return true;
        };
        const point = (key: "sun" | "moon", object: Record<string, unknown>): Vector3 | undefined => {
            const pointKey = key === "sun" ? "subsolar_point" : "sublunar_point";
            const value = object[pointKey];
            if (value === undefined) return undefined;
            if (!Array.isArray(value) || value.length !== 2 || !value.every(isFiniteNumber) || Math.abs(value[1]) > 90) {
                this.warn("environment." + key + "." + pointKey + " must be [longitude, latitude] (latitude in [-90, 90]); ignored", LogCode.INVALID_VALUE, "environment." + key + "." + pointKey);
                return undefined;
            }
            const longitude = value[0] * GeoMath.DEGREE;
            const latitude = value[1] * GeoMath.DEGREE;
            return GeoMath.createVector3([
                Math.cos(latitude) * Math.cos(longitude),
                Math.cos(latitude) * Math.sin(longitude),
                Math.sin(latitude),
            ]);
        };

        const atmosphereJson = item("atmosphere");
        const sunJson = item("sun");
        const moonJson = item("moon");
        const starJson = item("star");
        const atmosphereVisibility = flag("atmosphere", atmosphereJson);
        const sunVisibility = flag("sun", sunJson);
        const moonVisibility = flag("moon", moonJson);
        const starVisibility = flag("star", starJson);
        const sunFixed = point("sun", sunJson);
        const moonFixed = point("moon", moonJson);

        const lightings = ["camera", "date", "fixed"] as const;
        type Lighting = typeof lightings[number];
        let lighting: Lighting = "camera";
        if (environment.lighting !== undefined) {
            if (typeof environment.lighting === "string" && lightings.includes(environment.lighting as Lighting)) {
                lighting = environment.lighting as Lighting;
            } else {
                this.warn("environment.lighting must be one of " + lightings.map(describeValue).join(", ")
                    + " (got " + describeValue(environment.lighting) + "); using \"camera\"", LogCode.INVALID_VALUE, "environment.lighting");
            }
        }
        if (lighting === "date" && !hasDate) {
            this.warn("environment.lighting \"date\" follows the date of the global clock; set global_clock.epoch (or mode \"realtime\"). "
                + "Without a date, \"camera\" is used", LogCode.INVALID_VALUE, "environment.lighting");
            lighting = "camera";
        }
        if (lighting === "fixed" && !sunFixed) {
            this.warn("environment.lighting \"fixed\" requires environment.sun.subsolar_point; using \"camera\"", LogCode.INVALID_VALUE, "environment.lighting");
            lighting = "camera";
        }
        if (lighting !== "fixed") {
            if (sunFixed) this.warn("environment.sun.subsolar_point is used only with lighting \"fixed\"; ignored", LogCode.INVALID_VALUE, "environment.sun.subsolar_point");
            if (moonFixed) this.warn("environment.moon.sublunar_point is used only with lighting \"fixed\"; ignored", LogCode.INVALID_VALUE, "environment.moon.sublunar_point");
        }

        if (viewer.atmosphere) {
            viewer.atmosphere.setSkyVisibility(atmosphereVisibility);
            viewer.atmosphere.setGroundVisibility(atmosphereVisibility);
        } else if (environment.atmosphere !== undefined || lighting !== "camera") {
            this.warn("atmosphere is not set in the viewer" + (lighting !== "camera"
                ? " (environment.lighting \"" + lighting + "\" needs it)" : ""), LogCode.MISSING_OPTION, "environment.atmosphere");
        }

        const visualizers = [
            { key: "sun", visualizer: viewer.sunVisualizer, visible: sunVisibility && lighting !== "camera" },
            { key: "moon", visualizer: viewer.moonVisualizer, visible: moonVisibility
                && (lighting === "date" || (lighting === "fixed" && moonFixed !== undefined)) },
            { key: "star", visualizer: viewer.starVisualizer, visible: starVisibility },
        ] as const;
        for (const { key, visualizer, visible } of visualizers) {
            if (visualizer) visualizer.setVisibility(visible);
            else if (environment[key] !== undefined) this.warn(key + " visualizer is not set in the viewer", LogCode.MISSING_OPTION, "environment." + key);
        }

        const sunVector = GeoMath.createVector3();
        if (lighting === "date") {
            const moonVector = GeoMath.createVector3();
            const followDate = (): void => {
                const date = this._clock.date;
                if (!date) return;
                viewer.sun.setSunDirection(sunDirection(date, sunVector));
                viewer.moon.setMoonDirection(moonDirection(date, moonVector));
            };
            followDate();
            this._clock.addTimeListener(followDate);
        } else if (lighting === "fixed" && sunFixed) {
            viewer.sun.setSunDirection(sunFixed);
            if (moonFixed) viewer.moon.setMoonDirection(moonFixed);
        } else {
            const pointTowardCamera = (position: ArrayLike<number>): void => {
                const length = Math.hypot(position[0], position[1], position[2]);
                if (!(length > 0)) return;
                sunVector[0] = position[0] / length;
                sunVector[1] = position[1] / length;
                sunVector[2] = position[2] / length;
                viewer.sun.setSunDirection(sunVector);
            };
            const followCamera = (): void => {
                const matrix = viewer.camera?.view_to_gocs;
                if (matrix) pointTowardCamera([matrix[12], matrix[13], matrix[14]]);
            };
            const position = option.camera && isPlainObject(cameraJson) ? cameraJson.position : undefined;
            if (Array.isArray(position) && position.length === 3 && position.every(isFiniteNumber)) {
                pointTowardCamera(new GeoPoint(position[0], position[1], 0).getAsGocs(GeoMath.createVector3()));
            } else {
                followCamera();
            }
            this._clock.addFrameListener(followCamera);
        }
    }

    private _syncRealtimeClock(): void {
        if (this._clock.mode === "realtime") this._clock.update(0);
    }

    private async _applyTerrain(json: unknown, option: V2BuildOption, sources: SourceFactory): Promise<void> {
        const collection = option.scene.viewer.dem_layers;
        const layers = (() => {
            if (json === undefined) return [];
            if (!isPlainObject(json) || !Array.isArray(json.layers)) {
                this.warn("terrain must be an object with 'layers' array; ignored", LogCode.INVALID_VALUE, "terrain");
                return [];
            }
            warnUnknownKeys(json, ["layers"], "terrain", this.warn);
            const layers: unknown[] = json.layers;
            return layers;
        })();
        const superseded = supersededIndices(layers);
        for (const [index, layer] of layers.entries()) {
            option.checkCancel();
            const prepared = (() => {
                if (!isPlainObject(layer)) { this.warn("terrain layer must be an object; ignored", LogCode.INVALID_VALUE, "terrain.layers[" + index + "]"); return undefined; }
                if (!checkLayerId(layer.id, superseded.has(index), "terrain", this.warn)) return undefined;
                const label = layerLabel(layer, "terrain");
                const at = layerPath(layer, "terrain", index);
                const keys = ["id", "type", "dataset_id", "availability"];
                if (layer.type !== "dataset") keys.push("source");
                warnUnknownKeys(layer, keys, label, this.warn, at);
                const used = { ...layer };
                if (layer.type === "dataset") delete used.source;
                for (const key of layer.type === "flat" ? ["source", "dataset_id"] : layer.type === "standard" ? ["dataset_id"] : []) {
                    if (used[key] !== undefined) {
                        this.warn(key + " of " + label + " is not used with type " + describeValue(layer.type) + "; ignored", LogCode.INVALID_VALUE, at + "." + key);
                        delete used[key];
                    }
                }
                return { used, label, at, layer };
            })();
            if (!prepared) continue;
            let dem_layer: DemLayer;
            try {
                const provider = sources.createDemProvider(prepared.used);
                option.checkCancel();
                if (!provider) continue;
                // collection の追加失敗時の cleanup に入る前に初期化エラーを確定する。
                // init は初回とキャッシュの両 Promise を reject するため、両方を監視する。
                await Promise.all([provider.init(), provider.init()]);
                option.checkCancel();
                dem_layer = await collection.add(provider);
            } catch (error) {
                option.checkCancel();
                this._syncRealtimeClock();
                this.warn("cannot load " + prepared.label + ": " + errorText(error) + "; ignored", MaprayError.codeOf(error, LogCode.FETCH_ERROR), prepared.at);
                continue;
            }
            option.checkCancel();
            this._syncRealtimeClock();
            {
                const interval = parseAvailability(prepared.layer.availability, this._time_base, prepared.label, this.warn, prepared.at);
                option.checkCancel();
                dem_layer.visibility = false;
                this._tracker.add(dem_layer, {
                    isPresent: () => collection.indexOf(dem_layer) >= 0,
                    show: () => {
                        if (collection.indexOf(dem_layer) >= 0) dem_layer.visibility = true;
                    },
                    hide: () => {
                        if (collection.indexOf(dem_layer) >= 0) dem_layer.visibility = false;
                    },
                }, interval);
                try {
                    option.onLoadDem?.(dem_layer, prepared.layer);
                } catch (error) {
                    this.warn("cannot apply " + prepared.label + ": " + errorText(error), LogCode.CALLBACK_ERROR, "onLoadDem");
                }
            }
        }
    }

    private async _applyImagery(json: unknown, option: V2BuildOption, sources: SourceFactory): Promise<void> {
        const imagery = (() => {
            if (json === undefined) return undefined;
            if (!isPlainObject(json)) { this.warn("imagery must be an object; ignored", LogCode.INVALID_VALUE, "imagery"); return undefined; }
            warnUnknownKeys(json, ["base", "layers"], "imagery", this.warn);
            return json;
        })();
        if (!imagery) return;
        const viewer = option.scene.viewer;
        const base_source = (() => {
            if (imagery.base === undefined) return null;
            if (!isPlainObject(imagery.base) || typeof imagery.base.source !== "string") {
                this.warn("imagery.base requires 'source'; ignored", LogCode.INVALID_VALUE, "imagery.base");
                return null;
            }
            warnUnknownKeys(imagery.base, ["source"], "imagery.base", this.warn);
            return imagery.base.source;
        })();
        if (base_source !== null) {
            try {
                const provider = sources.createImageProvider(base_source);
                option.checkCancel();
                if (provider) {
                    // init は初回とキャッシュの両 Promise を reject するため、両方を監視する。
                    await Promise.all([provider.init(), provider.init()]);
                    option.checkCancel();
                    await viewer.setImageProvider(provider);
                }
            } catch (error) {
                option.checkCancel();
                this.warn("cannot load imagery.base: " + errorText(error) + "; ignored", MaprayError.codeOf(error, LogCode.FETCH_ERROR), "imagery.base");
            }
            option.checkCancel();
            this._syncRealtimeClock();
        }
        const layers = (() => {
            if (imagery.layers === undefined) return [];
            if (Array.isArray(imagery.layers)) {
                const layers: unknown[] = imagery.layers;
                return layers;
            }
            this.warn("imagery.layers must be an array; ignored", LogCode.INVALID_VALUE, "imagery.layers");
            return [];
        })();
        const superseded = supersededIndices(layers);
        for (const [index, json] of layers.entries()) {
            option.checkCancel();
            const prepared = (() => {
                if (!isPlainObject(json) || typeof json.source !== "string") {
                    this.warn("imagery layer requires 'source'; ignored", LogCode.INVALID_VALUE, "imagery.layers[" + index + "]");
                    return undefined;
                }
                if (!checkLayerId(json.id, superseded.has(index), "imagery", this.warn)) return undefined;
                const label = layerLabel(json, "imagery");
                const at = layerPath(json, "imagery", index);
                warnUnknownKeys(json, ["id", "source", "opacity", "visibility", "availability"], label, this.warn, at);
                return { json, label, at };
            })();
            if (!prepared) continue;
            let layer;
            try {
                const provider = sources.createImageProvider(prepared.json.source);
                option.checkCancel();
                if (!provider) continue;
                // init は初回とキャッシュの両 Promise を reject するため、両方を監視する。
                await Promise.all([provider.init(), provider.init()]);
                option.checkCancel();
                layer = await viewer.layers.add(provider);
            } catch (error) {
                option.checkCancel();
                this._syncRealtimeClock();
                this.warn("cannot load " + prepared.label + ": " + errorText(error) + "; ignored", MaprayError.codeOf(error, LogCode.FETCH_ERROR), prepared.at);
                continue;
            }
            option.checkCancel();
            this._syncRealtimeClock();
            {
                if (prepared.json.opacity !== undefined) {
                    if (isFiniteNumber(prepared.json.opacity) && prepared.json.opacity >= 0 && prepared.json.opacity <= 1) layer.setOpacity(prepared.json.opacity);
                    else this.warn(prepared.label + " opacity must be a number between 0 and 1; ignored", LogCode.INVALID_VALUE, prepared.at + ".opacity");
                }
                let visibility = true;
                if (prepared.json.visibility !== undefined) {
                    if (typeof prepared.json.visibility === "boolean") visibility = prepared.json.visibility;
                    else this.warn(prepared.label + " visibility must be a boolean; ignored", LogCode.INVALID_VALUE, prepared.at + ".visibility");
                }
                const interval = parseAvailability(prepared.json.availability, this._time_base, prepared.label, this.warn, prepared.at);
                option.checkCancel();
                layer.setVisibility(false);
                this._tracker.add(layer, {
                    isPresent: () => viewer.layers.indexOf(layer) >= 0,
                    show: () => { if (viewer.layers.indexOf(layer) >= 0) layer.setVisibility(visibility); },
                    hide: () => { if (viewer.layers.indexOf(layer) >= 0) layer.setVisibility(false); },
                }, interval);
            }
        }
    }

    private _createClock(json: unknown): GlobalClock {
        if (json === undefined) return new GlobalClock({}, this.warn, this._log_buffer);
        if (!isPlainObject(json)) {
            this.warn("global_clock must be an object; ignored", LogCode.INVALID_VALUE, "global_clock");
            return new GlobalClock({}, this.warn, this._log_buffer);
        }
        warnUnknownKeys(json, ["mode", "epoch", "start", "end", "range", "autoplay"], "global_clock", this.warn);
        const option: GlobalClock.Option = {};
        if (json.epoch !== undefined) {
            if (typeof json.epoch === "string" && parseDateTime(json.epoch) !== undefined) {
                option.epoch = json.epoch;
            } else {
                this.warn("global_clock.epoch must be " + DATE_TIME_TEXT + "; ignored", LogCode.INVALID_VALUE, "global_clock.epoch");
            }
        }
        for (const key of ["start", "end"] as const) {
            const value = json[key];
            if (value === undefined) continue;
            if (isFiniteNumber(value)) option[key] = value;
            else this.warn("global_clock." + key + " must be a number; ignored", LogCode.INVALID_VALUE, "global_clock." + key);
        }
        if (json.range !== undefined) {
            if (typeof json.range === "string" && (json.range === "loop" || json.range === "clamp")) option.range = json.range;
            else this.warn("unknown range " + describeValue(json.range) + " in global_clock; using 'clamp'", LogCode.INVALID_VALUE, "global_clock.range");
        }
        if (json.autoplay !== undefined) {
            if (typeof json.autoplay === "boolean") option.autoplay = json.autoplay;
            else this.warn("global_clock.autoplay must be a boolean; ignored", LogCode.INVALID_VALUE, "global_clock.autoplay");
        }
        if (json.mode !== undefined) {
            if (typeof json.mode === "string" && (json.mode === "playback" || json.mode === "realtime")) option.mode = json.mode;
            else this.warn("unknown global_clock mode " + describeValue(json.mode) + "; using 'playback'", LogCode.INVALID_VALUE, "global_clock.mode");
        }
        return new GlobalClock(option, this.warn, this._log_buffer);
    }
}


function errorText(error: unknown): string {
    return error instanceof Error && typeof error.message === "string" ? error.message : describeValue(error);
}

function layerLabel(layer: Record<string, unknown>, kind: string): string {
    return kind + " layer" + (typeof layer.id === "string" ? " '" + layer.id + "'" : "");
}

/** ログの feature に使う layer の位置。id の無い layer は番号で区別する */
function layerPath(layer: Record<string, unknown>, kind: string, index: number): string {
    return typeof layer.id === "string" ? layerLabel(layer, kind) : kind + ".layers[" + index + "]";
}

function checkLayerId(id: unknown, superseded: boolean, kind: string, warning: LogSink): boolean {
    if (id === undefined) return true;
    if (!isValidName(id)) {
        warning(kind + " layer id must be " + NAME_TEXT + " (got " + describeValue(id) + "); layer ignored", LogCode.INVALID_VALUE, kind + " layer id " + describeValue(id));
        return false;
    }
    if (superseded) {
        warning("duplicate " + kind + " layer id '" + id + "'; the earlier one is ignored and the later one is used", LogCode.DUPLICATE_ID, kind + " layer '" + id + "'");
        return false;
    }
    return true;
}

/** 宣言のパケットを先に全件登録し、すべての拒否を監視する。 */
export async function applyPackets(dataset: DataSet, packets: unknown, where: string, warning: LogSink): Promise<void> {
    if (packets === undefined) return;
    if (!Array.isArray(packets)) { warning("packets of " + where + " must be an array; ignored", LogCode.INVALID_VALUE, where + ".packets"); return; }
    const results = await Promise.allSettled(packets.map(packet => dataset.apply(packet)));
    for (const result of results) if (result.status === "rejected") throw result.reason;
}


/** 画像を持たないファイルでは作らずに済むよう、ローダーは最初に使うときに作る。 */
class LazyImageLoaders implements ImageLoaders {
    private _direct?: ImageIconLoader;
    private _fallback?: ImageIconLoader;
    get direct(): ImageIconLoader { return this._direct ??= new ImageIconLoader({ retain: false }); }
    get fallback(): ImageIconLoader { return this._fallback ??= new ImageIconLoader({ retain: false }); }
}

export default V2SceneBuilder;
