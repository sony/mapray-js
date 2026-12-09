import DataSet from "../dist/es/scenev2/DataSet";
import AvailabilityTracker from "../dist/es/scenev2/availability";
import TimeBase from "../dist/es/scenev2/time_base";
import GlobalClock from "../dist/es/scenev2/GlobalClock";
import BindingRegistry from "../dist/es/scenev2/BindingRegistry";
import { newFakeScene, MemoryResource } from "./helpers/scene_v2";

test("DataSet reports a rejected packet and still applies a later packet", async () => {
    const scene = newFakeScene();
    const failure = new Error("warning failed");
    const refs = new Map();
    const ctx = {
        scene, warn: jest.fn().mockImplementationOnce(() => { throw failure; }),
        tracker: new AvailabilityTracker(3), timeBase: new TimeBase(),
        sceneModels: new Map(), isCanceled: () => false, checkCancel: () => {},
        globalClock: new GlobalClock(), registry: new BindingRegistry(jest.fn()),
        cloudApi: undefined,
        setReference: (id, entity) => refs.set(id, entity),
    };
    const dataset = new DataSet(ctx, "d", new MemoryResource({}, "scene.json"));
    const first = dataset.apply(null);
    const second = dataset.apply({ entities: [{ id: "a", type: "marker_line", points: [139.71, 35.62, 13, 139.83, 35.74, 27] }] });
    await expect(first).rejects.toBe(failure);
    await expect(second).resolves.toBeUndefined();
    expect(scene.entities).toEqual([refs.get("d/a")]);
    expect(refs.get("d/a")).toBeDefined();
});

test("DataSet does not iterate registered models when creating non-model entities", async () => {
    const scene = newFakeScene();
    const sceneModels = new Map(Array.from({ length: 40 }, (_, index) => ["model-" + index, {}]));
    const iterateModels = jest.spyOn(sceneModels, Symbol.iterator);
    const ctx = {
        scene, warn: jest.fn(), tracker: new AvailabilityTracker(3), timeBase: new TimeBase(),
        sceneModels, isCanceled: () => false, checkCancel: () => {}, setReference: jest.fn(),
        globalClock: new GlobalClock(), registry: new BindingRegistry(jest.fn()),
    };
    const dataset = new DataSet(ctx, "d", new MemoryResource({}, "scene.json"));
    await dataset.apply({ entities: Array.from({ length: 50 }, (_, index) => ({
        id: "line-" + index, type: "marker_line", points: [139.71, 35.62, 13, 139.83, 35.74, 27],
    })) });
    expect(scene.entities).toHaveLength(50);
    expect(iterateModels).not.toHaveBeenCalled();
    expect(ctx.warn).not.toHaveBeenCalled();
});

async function sampledDataset() {
    const refs = new Map();
    const warn = jest.fn();
    const time = "2026-09-25T09:00:00Z";
    const ctx = {
        scene: newFakeScene(), warn, tracker: new AvailabilityTracker(3), timeBase: new TimeBase(Date.parse(time)),
        sceneModels: new Map(), isCanceled: () => false, checkCancel: () => {},
        globalClock: new GlobalClock(), registry: new BindingRegistry(warn),
        setReference: (id, entity) => refs.set(id, entity),
    };
    const dataset = new DataSet(ctx, "d", new MemoryResource({}, "scene.json"));
    const entities = Array.from({ length: 40 }, (_, index) => ({
        id: "line-" + index, type: "marker_line", points: [139.71, 35.62, 13, 139.83, 35.74, 27],
    }));
    await dataset.apply({ entities, samples: entities.flatMap(({ id }) => [
        { target: id + "#/line_width", time, value: 17 },
        { target: id + "#/opacity", time, value: 0.7 },
    ]) });
    return { dataset, ctx, refs, entities, time };
}

test.each(["replacement", "delete", "snapshot", "dispose"])(
    "DataSet uses entity-local tracks without scanning all tracks during %s", async operation => {
        const { dataset, ctx, refs, entities } = await sampledDataset();
        const original = refs.get("d/line-3");
        // 公開 API の値だけでは全トラック走査を検出できないため、内部 Map の反復を監視する。
        const values = jest.spyOn(dataset._tracks, "values");
        const entries = jest.spyOn(dataset._tracks, "entries");
        const iterator = jest.spyOn(dataset._tracks, Symbol.iterator);
        const unbind = jest.spyOn(ctx.registry, "unbind");
        const bind = jest.spyOn(ctx.registry, "bind");
        if (operation === "replacement") {
            await dataset.apply({ entities: entities.map(entity => ({ ...entity, line_width: 9 })) });
            expect(refs.get("d/line-3")).not.toBe(original);
            expect(refs.get("d/line-3").getLineWidth()).toBe(17);
            expect(bind).toHaveBeenCalledTimes(80);
        } else if (operation === "delete") {
            await dataset.apply({ entities: entities.map(({ id }) => ({ id, delete: true })) });
        } else if (operation === "snapshot") {
            await dataset.apply({ mode: "snapshot", entities: [] });
        } else {
            dataset.dispose();
            dataset.dispose();
        }
        expect(unbind).toHaveBeenCalledTimes(80);
        expect(values).not.toHaveBeenCalled();
        expect(entries).not.toHaveBeenCalled();
        expect(iterator).not.toHaveBeenCalled();
        if (operation !== "replacement") {
            expect(ctx.scene.entities).toHaveLength(0);
            expect(dataset._tracks.size).toBe(0);
            expect(dataset._tracksByLocalId.size).toBe(0);
        }
        expect(ctx.warn).not.toHaveBeenCalled();
        jest.restoreAllMocks();
    },
);

test("DataSet indexes only successfully bound tracks and reindexes new samples after deletion", async () => {
    const { dataset, ctx, refs, entities, time } = await sampledDataset();
    // 索引の同期と失敗時の登録漏れは、公開 API だけでは確認できない。
    expect(dataset._tracksByLocalId.get("line-3").size).toBe(2);
    await dataset.apply({ entities: [{ id: "line-3", delete: true }] });
    expect(dataset._tracksByLocalId.has("line-3")).toBe(false);
    await dataset.apply({ entities: [entities[3]], samples: [
        { target: "line-3#/line_width", time, value: 29 },
    ] });
    expect(dataset._tracksByLocalId.get("line-3").size).toBe(1);
    await dataset.apply({ entities: [{ ...entities[3], line_width: 9 }] });
    expect(refs.get("d/line-3").getLineWidth()).toBe(29);
    const bind = jest.spyOn(ctx.registry, "bind").mockReturnValue(false);
    await dataset.apply({ samples: [{ target: "line-3#/opacity", time, value: 0.3 }] });
    expect(bind).toHaveBeenCalledTimes(1);
    expect(dataset._tracks.has("line-3#/opacity")).toBe(false);
    expect(dataset._tracksByLocalId.get("line-3").size).toBe(1);
    expect(ctx.warn).not.toHaveBeenCalled();
    jest.restoreAllMocks();
});
