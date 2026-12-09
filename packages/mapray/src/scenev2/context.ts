/**
 * Scene ファイル v2 のシーンへの足し外し
 * @module
 */
import type Scene from "../Scene";
import type Entity from "../Entity";
import type CloudApi from "../cloud/CloudApi";
import type PointCloud from "../PointCloud";
import type B3dScene from "../B3dScene";
import StandardPointCloudProvider from "../StandardPointCloudProvider";
import StandardB3dProvider from "../StandardB3dProvider";
import type { Presence } from "./availability";
import { MaprayError, LogCode } from "../MaprayError";
import { errorText, type LogSink } from "./diagnostics";

export interface V2Context {
    scene: Scene;
    warn: LogSink;
    isCanceled: () => boolean;
    /** データセットの項目が削除されたか */
    isDetached?: () => boolean;
    cloudApi?: CloudApi;
    onLoadPointCloud?: (pointCloud: PointCloud, prop: object) => void;
    onLoadB3dScene?: (b3dScene: B3dScene, prop: object) => void;
}

/**
 * Entity のシーンへの足し外しを、ローダーとアプリのどちらが受け持っているか。
 * ローダーなら今足しているか、アプリならどちらの操作で受け持ったかも区別する。
 */
enum EntityPresenceState {
    /** ローダーが隠している */
    LOADER_HIDDEN,
    /** ローダーがシーンに足している */
    LOADER_SHOWN,
    /** ローダーが隠していた Entity をアプリが足した。以後ローダーは足し外ししない */
    APP_ADDED,
    /** ローダーが足していた Entity をアプリが外した。以後ローダーは足し外ししない */
    APP_REMOVED,
}

/** シーンの状態がローダーの記録と食い違っていたら、アプリ管理になったと記録する (仕様 12 章) */
function detectAppTakeover(entity: Entity, record: { state: EntityPresenceState }): void {
    if (record.state === EntityPresenceState.LOADER_HIDDEN && entity.isAttached()) record.state = EntityPresenceState.APP_ADDED;
    else if (record.state === EntityPresenceState.LOADER_SHOWN && !entity.isAttached()) record.state = EntityPresenceState.APP_REMOVED;
}

/**
 * ローダーが足した Entity をアプリが外していて、今もシーンに無いかを返す判定を作る。
 * 判定は画像トラックが Entity と同じだけ保持するので、取り消し判定を閉じ込めないよう {@link entityPresence} の外で作る。
 */
function removedByAppCheck(entity: Entity, record: { state: EntityPresenceState }): () => boolean {
    return () => { detectAppTakeover(entity, record); return record.state === EntityPresenceState.APP_REMOVED && !entity.isAttached(); };
}

/**
 * 後から中身を差し込める isRemovedByApp 判定。差し込むまでは偽を返す。
 * Entity を作る前に画像トラックへ渡し、Entity を作った後に {@link entityPresence} の判定を `setCheck` で差し込む。
 * 判定は Entity と同じだけ保持されるので、DataSet などを閉じ込めた関数を `setCheck` に渡さない。
 */
export function deferredRemovedByAppCheck(): { readonly isRemovedByApp: () => boolean; setCheck(isRemovedByApp: () => boolean): void } {
    let check: (() => boolean) | null = null;
    return {
        isRemovedByApp: () => check?.() ?? false,
        setCheck: (isRemovedByApp) => { check = isRemovedByApp; },
    };
}

/**
 * Entity をローダーがシーンに足し外しする Presence と、アプリが外したかの判定を作る。
 * アプリが scene.addEntity と scene.removeEntity で足し外しした Entity は、以後ローダーが足し外ししない (仕様 12 章)。
 */
export function entityPresence(scene: Scene, entity: Entity, isCanceled: () => boolean = () => false): Presence & { readonly isRemovedByApp: () => boolean } {
    const record = { state: EntityPresenceState.LOADER_HIDDEN };
    return {
        /** ローダーが足した Entity を、アプリが外していて、今もシーンに無いか */
        isRemovedByApp: removedByAppCheck(entity, record),
        show: () => {
            detectAppTakeover(entity, record);
            if (record.state !== EntityPresenceState.LOADER_HIDDEN || isCanceled()) return;
            scene.addEntity(entity);
            record.state = EntityPresenceState.LOADER_SHOWN;
        },
        hide: () => {
            detectAppTakeover(entity, record);
            if (record.state !== EntityPresenceState.LOADER_SHOWN) return;
            scene.removeEntity(entity);
            record.state = EntityPresenceState.LOADER_HIDDEN;
        },
    };
}

/**
 * プロバイダの init() は、初回の Promise とは別にキャッシュの Promise も reject する。
 * エンジンが呼ぶ初回と同時にキャッシュ側も監視し、未処理の拒否を残さない。
 */
class ObservedPointCloudProvider extends StandardPointCloudProvider {
    override async init(): Promise<Awaited<ReturnType<StandardPointCloudProvider["init"]>>> {
        const [info] = await Promise.all([super.init(), super.init()]);
        return info;
    }
}

class ObservedB3dProvider extends StandardB3dProvider {
    override async init(options?: { signal?: AbortSignal }): Promise<Awaited<ReturnType<StandardB3dProvider["init"]>>> {
        const [info] = await Promise.all([super.init(options), super.init(options)]);
        return info;
    }
}

/** 点群と B3D は、存在期間に入るたびに新しいプロバイダで作る。 */
export function cloudDatasetPresence(ctx: V2Context, item: Record<string, unknown>): Presence | null {
    const type = item.type;
    if (typeof type !== "string") {
        ctx.warn("entity type must be a string; entity ignored", LogCode.INVALID_VALUE, "entity.type");
        return null;
    }
    if (type !== "point_cloud" && type !== "b3d_tile") {
        ctx.warn("unknown cloud entity type '" + type + "'; entity ignored", LogCode.INVALID_VALUE, "entity type '" + type + "'");
        return null;
    }
    const api = ctx.cloudApi;
    if (!api) { ctx.warn("cloudApi is required to load " + type, LogCode.MISSING_OPTION, "cloudApi"); return null; }
    if (typeof api.basePath === "string" && /[?#]/.test(api.basePath)) {
        ctx.warn("cloudApi connection URL must not contain a query or fragment; element not used", LogCode.INVALID_VALUE, "cloudApi");
        return null;
    }
    if (typeof item.dataset_id !== "string" || item.dataset_id.length === 0) {
        ctx.warn(type + " entity requires a non-empty dataset_id", LogCode.INVALID_VALUE, type + " entity.dataset_id");
        return null;
    }
    const id = item.dataset_id;
    let visibility = true;
    if (item.visibility !== undefined) {
        if (typeof item.visibility === "boolean") visibility = item.visibility;
        else ctx.warn("visibility of " + type + " entity must be a boolean; ignored", LogCode.INVALID_VALUE, type + " '" + id + "'.visibility");
    }
    const viewer = ctx.scene.viewer;
    if (type === "point_cloud") {
        const collection = viewer.point_cloud_collection;
        let shown = false;
        let adding = false;
        let detached = false;
        let cloud: PointCloud | null = null;
        const contains = (pc: PointCloud): boolean => {
            for (let i = 0; i < collection.length; ++i) if (collection.get(i) === pc) return true;
            return false;
        };
        const add = async(): Promise<void> => {
            adding = true;
            let pc: PointCloud;
            let inserted: PointCloud | undefined;
            try {
                const index = collection.length;
                const pending = collection.add(new ObservedPointCloudProvider(api.getPointCloudDatasetAsResource(id)));
                // add() は init() を待つ前に挿入する。失敗時も同じ項目だけを取り除く。
                inserted = collection.get(index);
                pc = await pending;
            } catch (error) {
                adding = false;
                if (inserted && contains(inserted)) collection.remove(inserted);
                warnAsync(ctx, "failed to load pointcloud '" + id + "': " + errorText(error), MaprayError.codeOf(error, LogCode.FETCH_ERROR), "point_cloud '" + id + "'");
                return;
            }
            adding = false;
            if (ctx.isCanceled()) {
                if (ctx.isDetached?.() && contains(pc)) collection.remove(pc);
                return;
            }
            if (!contains(pc)) { detached = true; return; }
            cloud = pc;
            pc.setVisibility(visibility);
            try {
                ctx.onLoadPointCloud?.(pc, item);
            } finally {
                if (!ctx.isCanceled() && !shown && contains(pc)) {
                    collection.remove(pc);
                    cloud = null;
                }
            }
        };
        return {
            show: () => {
                if (ctx.isCanceled() || detached) return;
                shown = true;
                if (!cloud && !adding) {
                    void add().catch(error => {
                        warnAsync(ctx, "cannot apply pointcloud '" + id + "': " + errorText(error), LogCode.CALLBACK_ERROR, "onLoadPointCloud");
                    });
                }
            },
            hide: () => {
                shown = false;
                if (!cloud || ctx.isCanceled()) return;
                if (contains(cloud)) collection.remove(cloud);
                else detached = true;
                cloud = null;
            },
        };
    }
    const collection = viewer.b3d_collection;
    let b3d: B3dScene | null = null;
    let detached = false;
    const contains = (scene: B3dScene): boolean => {
        const iterator = collection.getIterator() as { value: B3dScene | null; next(): void };
        while (iterator.value !== null) {
            if (iterator.value === scene) return true;
            iterator.next();
        }
        return false;
    };
    return {
        show: () => {
            if (b3d || detached || ctx.isCanceled()) return;
            let scene: B3dScene;
            try {
                scene = collection.createScene(new ObservedB3dProvider(api.getB3dDatasetAsResource(id))) as B3dScene;
            } catch (error) {
                ctx.warn("cannot load b3d_tile '" + id + "': " + errorText(error), MaprayError.codeOf(error, LogCode.FETCH_ERROR), "b3d_tile '" + id + "'");
                return;
            }
            b3d = scene;
            scene.setVisibility(visibility);
            // 点群と同じく、コールバックの例外は警告にして、時計の更新を止めない。
            try {
                ctx.onLoadB3dScene?.(scene, item);
            } catch (error) {
                warnAsync(ctx, "cannot apply b3d_tile '" + id + "': " + errorText(error), LogCode.CALLBACK_ERROR, "onLoadB3dScene");
            }
        },
        hide: () => {
            if (!b3d || ctx.isCanceled()) return;
            if (contains(b3d)) collection.removeScene(b3d);
            else detached = true;
            b3d = null;
        },
    };
}

/** ログを受けたアプリが読み込みを取り消すと ctx.warn が例外を投げるので、取り消し済みならここで捨てる。load() の reject は構築側が次に取り消しを確かめたときに行う */
function warnAsync(ctx: V2Context, message: string, code: LogCode, feature: string): void {
    if (ctx.isCanceled()) return;
    try {
        ctx.warn(message, code, feature);
    } catch (error) {
        if (!ctx.isCanceled()) throw error;
    }
}
