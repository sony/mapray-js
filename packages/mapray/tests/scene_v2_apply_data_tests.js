import SceneLoader from "../dist/es/SceneLoader";
import { loadScene, newFakeScene, MemoryResource, captureWarnings } from "./helpers/scene_v2";
import { createDeferred, flushMicrotasks } from "./helpers/async";

const POINTS = [139.71, 35.62, 13, 139.83, 35.74, 27];
const EPOCH = "2026-09-25T09:00:00Z";
const at = seconds => new Date(Date.parse(EPOCH) + seconds * 1000).toISOString();
const line = (id, extra = {}) => ({ id, type: "marker_line", points: [...POINTS], ...extra });
const GLTF = { asset: { version: "2.0" }, scenes: [{ nodes: [] }], nodes: [] };
let warnings;
beforeEach(() => { warnings = captureWarnings(); });
afterEach(() => { warnings.restore(); jest.restoreAllMocks(); });

async function setup() {
    const { scene } = await loadScene({ mapray_scene: "2.0", global_clock: { epoch: EPOCH, end: 100, autoplay: false },
        entities: [line("a")], data: [{ id: "d", packets: [{ entities: [line("a"), line("b")] }] }] });
    return { scene, dataset: scene.getDataset("d"), original: scene.getEntityById("d/a") };
}

test("applying the same definition preserves the entity and setter values", async () => {
    const { scene, dataset, original } = await setup();
    original.setLineWidth(7);
    const add = jest.spyOn(scene, "addEntity");
    await dataset.applyData({ entities: [line("a")] });
    expect(scene.getEntityById("d/a")).toBe(original);
    expect(original.getLineWidth()).toBe(7);
    expect(add).not.toHaveBeenCalled();
});

test("changing a known definition key replaces the entity and unregisters the old ID", async () => {
    const { scene, dataset, original } = await setup();
    const remove = jest.spyOn(scene, "removeEntity");
    await dataset.applyData({ entities: [line("a", { line_width: 8 })] });
    expect(scene.getEntityById("d/a")).not.toBe(original);
    expect(scene.getEntityById("d/a").getLineWidth()).toBe(8);
    expect(scene.getEntityId(original)).toBeUndefined();
    expect(remove).toHaveBeenCalledTimes(1);
});

test("comments and object key order do not change a definition", async () => {
    const { scene, dataset, original } = await setup();
    await dataset.applyData({ entities: [{ $comment: "note", points: [...POINTS], type: "marker_line", id: "a" }] });
    expect(scene.getEntityById("d/a")).toBe(original);
    expect(warnings.messages()).toEqual([]);
});

test("unknown definition keys are warned on every application without replacing the entity", async () => {
    const { scene, dataset, original } = await setup();
    const start = warnings.messages().length;
    await dataset.applyData({ entities: [line("a", { speed: 3 })] });
    await dataset.applyData({ entities: [line("a", { speed: 9 })] });
    expect(scene.getEntityById("d/a")).toBe(original);
    // 同じキーでも適用のたびに出る
    expect(warnings.messages().slice(start)).toEqual([
        "mapray: unknown key 'speed' in entity 'a' in dataset 'd' is ignored",
        "mapray: unknown key 'speed' in entity 'a' in dataset 'd' is ignored",
    ]);
});

test("unknown polygon boundary keys do not change the definition", async () => {
    const { scene, dataset } = await setup();
    const points = [...POINTS, 139.92, 35.81, 39];
    await dataset.applyData({ entities: [{ id: "polygon", type: "polygon", boundaries: [{ points, note: "first" }] }] });
    const first = scene.getEntityById("d/polygon");
    await dataset.applyData({ entities: [{ id: "polygon", type: "polygon", boundaries: [{ $comment: "note", points, note: "second" }] }] });
    expect(first).not.toBeNull();
    expect(scene.getEntityById("d/polygon")).toBe(first);
    expect(warnings.some("unknown key 'note'")).toBe(true);
});

test.each([
    ["an explicit default", { visibility: true }],
    ["an invalid value", { line_width: "wide" }],
])("a definition with %s differs from an omitted key", async (_label, extra) => {
    const { scene, dataset, original } = await setup();
    await dataset.applyData({ entities: [line("a", extra)] });
    expect(scene.getEntityById("d/a")).not.toBe(original);
});

test("changing availability preserves the entity while updating its presence", async () => {
    const { scene, dataset, original } = await setup();
    await dataset.applyData({ entities: [line("a", { availability: { start: at(10), end: at(20) } })] });
    expect(scene.getEntityById("d/a")).toBe(original);
    expect(scene.entities).not.toContain(original);
    scene.global_clock.seek(15);
    expect(scene.entities).toContain(original);
});

test("mutating an input object after applying it does not mutate the saved definition", async () => {
    const { scene, dataset } = await setup();
    const definition = line("x");
    await dataset.applyData({ entities: [definition] });
    const first = scene.getEntityById("d/x");
    definition.points[1] = 36.23;
    await dataset.applyData({ entities: [definition] });
    expect(scene.getEntityById("d/x")).not.toBe(first);
});

test("only the last of duplicate entity ids in a packet is applied", async () => {
    const { scene, dataset, original } = await setup();
    original.setLineWidth(7);
    const add = jest.spyOn(scene, "addEntity");
    await dataset.applyData({ entities: [line("a", { line_width: 5 }), line("a")] });
    expect(scene.getEntityById("d/a")).toBe(original);
    expect(original.getLineWidth()).toBe(7);
    expect(add).not.toHaveBeenCalled();
    expect(warnings.messages()).toEqual([
        "mapray: duplicate entity id 'a' in packet of dataset 'd'; the earlier one is ignored and the later one is used",
    ]);
});

test("a later delete in the same packet wins over an earlier definition", async () => {
    const { scene, dataset } = await setup();
    await dataset.applyData({ entities: [line("a", { line_width: 5 }), { id: "a", delete: true }] });
    expect(scene.getEntityById("d/a")).toBeNull();
});

test("deleting an entity unregisters its ID and is idempotent", async () => {
    const { scene, dataset, original } = await setup();
    const remove = jest.spyOn(scene, "removeEntity");
    expect(scene.getEntityId(original)).toBe("d/a");
    await dataset.applyData({ entities: [{ id: "a", delete: true }] });
    await dataset.applyData({ entities: [{ id: "a", delete: true }] });
    expect(scene.getEntityById("d/a")).toBeNull();
    expect(scene.getEntityId(original)).toBeUndefined();
    expect(remove).toHaveBeenCalledTimes(1);
});

test.each([
    ["a later definition", [line("a", { line_width: 5 }), { id: "a", delete: true }, line("a", { line_width: 9 })], 9],
    ["a later delete", [line("a", { line_width: 5 }), { id: "a", delete: true }], null],
])("%s wins for duplicate IDs within a packet", async (_label, entities, width) => {
    const { scene, dataset } = await setup();
    await dataset.applyData({ mode: "snapshot", entities });
    const entity = scene.getEntityById("d/a");
    expect(entity ? entity.getLineWidth() : null).toBe(width);
});

test("a snapshot removes missing entities without touching scene entities", async () => {
    const { scene, dataset, original } = await setup();
    await dataset.applyData({ mode: "snapshot", entities: [line("a")] });
    expect(scene.getEntityById("d/a")).toBe(original);
    expect(scene.getEntityById("d/b")).toBeNull();
    expect(scene.getEntityById("a")).not.toBeNull();
});

test.each([undefined, null, {}])("a snapshot without an entities array preserves existing entities for %j", async entities => {
    const { scene, dataset, original } = await setup();
    await dataset.applyData({ mode: "snapshot", entities });
    expect(scene.getEntityById("d/a")).toBe(original);
    expect(warnings.some("applied as a normal packet")).toBe(true);
});

test("an empty snapshot removes every dataset entity without changing scene entities", async () => {
    const { scene, dataset } = await setup();
    await dataset.applyData({ mode: "snapshot", entities: [] });
    expect(scene.getEntityById("d/a")).toBeNull();
    expect(scene.getEntityById("d/b")).toBeNull();
    expect(scene.entities).toEqual([scene.getEntityById("a")]);
});

test("a replacement definition that cannot be created removes the original entity", async () => {
    const { scene, dataset, original } = await setup();
    await dataset.applyData({ entities: [{ id: "a", type: "marker_line", points: "invalid" }] });
    expect(scene.getEntityById("d/a")).toBeNull();
    expect(scene.getEntityId(original)).toBeUndefined();
    expect(scene.entities).not.toContain(original);
});

test.each([undefined, "", "bad/name", "@reserved", ["a"], { toString: null }])(
    "an invalid entity ID %j is warned and skipped without blocking later entities", async id => {
        const { scene, dataset } = await setup();
        await dataset.applyData({ entities: [line(id), line("valid")] });
        expect(scene.getEntityById("d/valid")).not.toBeNull();
        expect(warnings.some("entity id in dataset 'd' must be")).toBe(true);
    },
);

test.each([null, [], 17, "packet"])("an invalid packet %j resolves without changing entities", async packet => {
    const { scene, dataset, original } = await setup();
    await expect(dataset.applyData(packet)).resolves.toBeUndefined();
    expect(scene.getEntityById("d/a")).toBe(original);
    expect(warnings.some("must be an object")).toBe(true);
});

test.each(["terrain", "imagery", "templates", "tracks"])("the reserved packet key %s is warned as an unknown key", async key => {
    const { scene, dataset } = await setup();
    await dataset.applyData({ [key]: {}, entities: [line("x")] });
    expect(scene.getEntityById("d/x")).not.toBeNull();
    expect(warnings.messages()).toEqual([
        "mapray: unknown key '" + key + "' in packet of dataset 'd' is ignored",
    ]);
});

test.each(["samples", "interpolation"])("a packet key %s with the wrong type is warned", async key => {
    const { dataset } = await setup();
    await dataset.applyData({ [key]: null });
    expect(warnings.some(key === "samples" ? "must be an array" : "must be an object")).toBe(true);
});

test("samples overwrite a matching timestamp in packet order", async () => {
    const { scene, dataset } = await setup();
    await dataset.applyData({ samples: [
        { target: "a#/line_width", time: at(8), value: 7 },
        { target: "a#/line_width", time: at(8), value: 12 },
    ] });
    await dataset.applyData({ samples: [{ target: "a#/line_width", time: at(8), value: 17 }] });
    scene.global_clock.seek(8);
    expect(scene.getEntityById("d/a").getLineWidth()).toBe(17);
});

test("inconsistent sample shapes are dropped without blocking later packets", async () => {
    const { scene, dataset } = await setup();
    const original = scene.getEntityById("d/a");
    original.setLineWidth(13);
    await dataset.applyData({ samples: [
        { target: "a#/line_width", time: at(8), value: 7 },
        { target: "a#/line_width", time: at(12), value: [9, 11] },
    ] });
    expect(warnings.some("must be numbers, strings or arrays of 2 to 4 numbers")).toBe(true);
    await dataset.applyData({ samples: [{ target: "a#/line_width", time: at(8), value: 19 }] });
    scene.global_clock.seek(8);
    expect(scene.getEntityById("d/a").getLineWidth()).toBe(19);
});

test("a sample with a different accepted shape does not replace existing samples", async () => {
    const { scene, dataset } = await setup();
    await dataset.applyData({ entities: [{
        id: "label", type: "text", text: "Station", position: [139.71, 35.62, 13],
    }] });
    const label = scene.getEntityById("d/label");
    const entry = label.entries[0];
    await dataset.applyData({ samples: [{
        target: "label#/color", time: at(4), value: [0.2, 0.4, 0.6],
    }] });
    scene.global_clock.seek(4);
    const expectedColor = Array.from(entry.getColor());
    await dataset.applyData({ samples: [{
        target: "label#/color", time: at(8), value: [0.5, 0.6, 0.7, 0.8],
    }] });
    scene.global_clock.seek(8);
    expect(Array.from(entry.getColor())).toEqual(expectedColor);
    expect(warnings.some("have a different value type from the existing samples")).toBe(true);
});

test("samples for non-animatable parameters do not block valid samples", async () => {
    const { scene, dataset } = await setup();
    await dataset.applyData({ samples: [
        { target: "a#/points", time: at(8), value: [139.71, 35.62, 13] },
        { target: "a#/line_width", time: at(8), value: 17 },
    ] });
    scene.global_clock.seek(8);
    expect(scene.getEntityById("d/a").getLineWidth()).toBe(17);
    expect(warnings.some("'points' of marker_line is not animatable")).toBe(true);
});

test("packet interpolation persists and applies to existing and later samples", async () => {
    const { scene, dataset } = await setup();
    await dataset.applyData({ interpolation: { "a#/line_width": "step" }, samples: [
        { target: "a#/line_width", time: at(4), value: 5 },
        { target: "a#/line_width", time: at(12), value: 21 },
    ] });
    scene.global_clock.seek(8);
    expect(scene.getEntityById("d/a").getLineWidth()).toBe(5);
    await dataset.applyData({ samples: [{ target: "a#/line_width", time: at(16), value: 33 }] });
    scene.global_clock.seek(14);
    expect(scene.getEntityById("d/a").getLineWidth()).toBe(21);
});

test("changing a definition rebinds retained samples to the replacement entity", async () => {
    const { scene, dataset, original } = await setup();
    await dataset.applyData({ samples: [
        { target: "a#/line_width", time: at(4), value: 15 },
        { target: "a#/line_width", time: at(12), value: 31 },
    ] });
    scene.global_clock.seek(8);
    const remove = jest.spyOn(scene, "removeEntity");
    await dataset.applyData({ entities: [line("a", { line_width: 9 })] });
    const replacement = scene.getEntityById("d/a");
    expect(replacement).not.toBe(original);
    // 8 秒は [4, 12] の中点なので、linear の値は (15 + 31) / 2。
    expect(replacement.getLineWidth()).toBe(23);
    expect(remove).toHaveBeenCalledTimes(1);
    scene.global_clock.seek(12);
    expect(replacement.getLineWidth()).toBe(31);
    expect(original.getLineWidth()).toBe(23);
});

test("samples that cannot be bound after a type change are dropped so that later samples are used", async () => {
    const { scene, dataset } = await setup();
    await dataset.applyData({
        entities: [{ id: "t", type: "text", text: "label", position: [139.71, 35.62, 13] }],
        samples: [{ target: "t#/color", time: at(4), value: [0.25, 0.5, 0.75, 1] }],
    });
    await dataset.applyData({ entities: [line("t")] });
    expect(warnings.some("cannot bind 'd/t#/color'")).toBe(true);
    await dataset.applyData({ samples: [{ target: "t#/color", time: at(4), value: [0.125, 0.25, 0.375] }] });
    expect(warnings.some("different value type")).toBe(false);
    expect(Array.from(scene.getEntityById("d/t").getColor())).toEqual([0.125, 0.25, 0.375]);
});

test.each([false, true])("a packet rebinds multiple entities with one clock application when samples are included: %s", async includeSamples => {
    const { scene, dataset } = await setup();
    await dataset.applyData({ samples: [
        { target: "a#/line_width", time: at(8), value: 23 },
        { target: "b#/line_width", time: at(8), value: 31 },
    ] });
    const apply = jest.spyOn(scene.global_clock, "apply");
    await dataset.applyData({
        entities: [line("a", { line_width: 9 }), line("b", { line_width: 13 })],
        ...(includeSamples ? { samples: [{ target: "b#/line_width", time: at(8), value: 37 }] } : {}),
    });
    expect(apply).toHaveBeenCalledTimes(1);
    expect(scene.getEntityById("d/a").getLineWidth()).toBe(23);
    expect(scene.getEntityById("d/b").getLineWidth()).toBe(includeSamples ? 37 : 31);
    apply.mockClear();
    await dataset.applyData({ entities: [line("a", { line_width: 9 }), line("b", { line_width: 13 })] });
    expect(apply).not.toHaveBeenCalled();
});

test("a delete packet removes samples before a replacement definition", async () => {
    const { scene, dataset, original } = await setup();
    await dataset.applyData({ samples: [{ target: "a#/line_width", time: at(8), value: 23 }] });
    const remove = jest.spyOn(scene, "removeEntity");
    await dataset.applyData({ entities: [{ id: "a", delete: true }] });
    expect(scene.getEntityById("d/a")).toBeNull();
    expect(remove).toHaveBeenCalledTimes(1);
    await dataset.applyData({ entities: [line("a", { line_width: 9 })] });
    scene.global_clock.seek(8);
    expect(scene.getEntityById("d/a").getLineWidth()).toBe(9);
    expect(scene.getEntityById("d/a")).not.toBe(original);
});

test("an empty snapshot removes retained samples after a replacement definition fails", async () => {
    const { scene, dataset } = await setup();
    await dataset.applyData({ samples: [{ target: "a#/line_width", time: at(8), value: 23 }] });
    await dataset.applyData({ entities: [line("a", { points: "invalid" })] });
    expect(scene.getEntityById("d/a")).toBeNull();
    await dataset.applyData({ mode: "snapshot", entities: [] });
    await dataset.applyData({ entities: [line("a", { line_width: 9 })] });
    scene.global_clock.seek(8);
    expect(scene.getEntityById("d/a").getLineWidth()).toBe(9);
});

test("out-of-range samples are skipped individually", async () => {
    const { scene, dataset } = await setup();
    await dataset.applyData({ samples: [
        { target: "a#/line_width", time: at(4), value: -3 },
        { target: "a#/line_width", time: at(12), value: 15 },
    ] });
    scene.global_clock.seek(8);
    expect(scene.getEntityById("d/a").getLineWidth()).toBe(15);
    expect(warnings.some("have values out of range")).toBe(true);
});

test("many out-of-range samples are filtered while valid samples remain", async () => {
    const { scene, dataset } = await setup();
    const samples = Array.from({ length: 2000 }, (_, index) => ({
        target: "a#/line_width",
        time: at((index + 1) / 50),
        value: index % 2 === 0 ? -3 : index + 5,
    }));
    await dataset.applyData({ samples });
    scene.global_clock.seek(40);
    expect(scene.getEntityById("d/a").getLineWidth()).toBe(2004);
    expect(warnings.some("1000 sample(s)")).toBe(true);
});

test("packet mode is validated without coercing objects", async () => {
    const { scene, dataset, original } = await setup();
    const toString = jest.fn(() => { throw new Error("must not coerce"); });
    await dataset.applyData({ mode: { toString }, entities: [] });
    expect(toString).not.toHaveBeenCalled();
    expect(scene.getEntityById("d/a")).toBe(original);
    expect(warnings.some("unknown packet mode object")).toBe(true);
});

test("inherited packet and entity fields are ignored", async () => {
    const { scene, dataset, original } = await setup();
    await dataset.applyData(Object.create({ mode: "snapshot", entities: [] }));
    await dataset.applyData({ entities: [Object.create(line("inherited"))] });
    expect(scene.getEntityById("d/a")).toBe(original);
    expect(scene.getEntityById("d/inherited")).toBeNull();
});

async function gatedScene() {
    const gate = createDeferred();
    const calls = [];
    class GatedResource extends MemoryResource {
        async load() {
            calls.push(this.name);
            if (this.name === "slow.gltf") await gate.promise;
            return super.load();
        }
        resolveResource(url) {
            return new GatedResource(this.files, url.replace(/^\.\//, ""));
        }
    }
    const scene = newFakeScene();
    await new SceneLoader(scene, new GatedResource({ "scene.json": { mapray_scene: "2.0" }, "slow.gltf": GLTF }, "scene.json")).load();
    return { scene, gate, calls };
}

test("packets wait for earlier model loads before applying their definitions", async () => {
    const { scene, gate, calls } = await gatedScene();
    const dataset = await scene.addDataset("d", {});
    const first = dataset.applyData({ models: { tower: { url: "./slow.gltf" } }, entities: [line("a", { line_width: 5 })] });
    const second = dataset.applyData({ entities: [line("a", { line_width: 9 })] });
    await flushMicrotasks();
    expect(calls).toContain("slow.gltf");
    expect(scene.getEntityById("d/a")).toBeNull();
    gate.resolve();
    await Promise.all([first, second]);
    expect(scene.getEntityById("d/a").getLineWidth()).toBe(9);
});

test("every declaration packet is queued before application packets", async () => {
    const { scene, gate } = await gatedScene();
    const adding = scene.addDataset("d", { packets: [
        { models: { tower: { url: "./slow.gltf" } }, entities: [line("a", { line_width: 3 })] },
        { entities: [line("a", { line_width: 5 })] },
    ] });
    const application = scene.getDataset("d").applyData({ entities: [line("a", { line_width: 9 })] });
    gate.resolve();
    await adding;
    await application;
    expect(scene.getEntityById("d/a").getLineWidth()).toBe(9);
});

test("removing a dataset suppresses in-flight and queued packets without affecting a replacement", async () => {
    const { scene, gate, calls } = await gatedScene();
    const old = await scene.addDataset("d", {});
    const first = old.applyData({ models: { tower: { url: "./slow.gltf" } }, entities: [line("a")] });
    const second = old.applyData({ entities: [line("b")] });
    await flushMicrotasks();
    expect(calls).toContain("slow.gltf");
    scene.removeDataset("d");
    const fresh = await scene.addDataset("d", { packets: [{ entities: [line("c")] }] });
    gate.resolve();
    await expect(first).resolves.toBeUndefined();
    await expect(second).resolves.toBeUndefined();
    expect(scene.getDataset("d")).toBe(fresh);
    expect(scene.entities).toEqual([scene.getEntityById("d/c")]);
    expect(scene.getModel("d/tower")).toBeNull();
});

test("registered model names are not loaded again even when the definition changes", async () => {
    const { scene, gate, calls } = await gatedScene();
    gate.resolve();
    const dataset = await scene.addDataset("d", {});
    await dataset.applyData({ models: { tower: { url: "./slow.gltf" } } });
    const model = scene.getModel("d/tower");
    await dataset.applyData({ models: { tower: { url: "./different.gltf" } } });
    expect(model).not.toBeNull();
    expect(scene.getModel("d/tower")).toBe(model);
    expect(calls.filter(name => name === "slow.gltf")).toHaveLength(1);
    expect(calls).not.toContain("different.gltf");
});

test("snapshots retain registered models for later entity definitions", async () => {
    const { scene, gate } = await gatedScene();
    gate.resolve();
    const dataset = await scene.addDataset("d", { packets: [{ models: { tower: { url: "./slow.gltf" } } }] });
    const model = scene.getModel("d/tower");
    await dataset.applyData({ mode: "snapshot", entities: [] });
    expect(scene.getModel("d/tower")).toBe(model);
    await dataset.applyData({ entities: [{ id: "tower", type: "model", ref_model: "tower", position: [139.71, 35.62, 13] }] });
    expect(scene.getEntityById("d/tower")).not.toBeNull();
});
