import SceneLoader from "../dist/es/SceneLoader";
import { loadScene, newFakeScene, MemoryResource, captureWarnings, listenSceneWarnings } from "./helpers/scene_v2";
import { createDeferred, flushMicrotasks } from "./helpers/async";
import { applyPackets } from "../dist/es/scenev2/V2SceneBuilder";

const POINTS = [139.71, 35.62, 13, 139.83, 35.74, 27];
const line = (id, extra = {}) => ({ id, type: "marker_line", points: [...POINTS], ...extra });
const GLTF = { asset: { version: "2.0" }, scenes: [{ nodes: [] }], nodes: [] };
let warnings;
beforeEach(() => { warnings = captureWarnings(); });
afterEach(() => { warnings.restore(); jest.restoreAllMocks(); });

test("inline declaration packets are applied in array order", async () => {
    const { scene } = await loadScene({ mapray_scene: "2.0", data: [{ id: "d", packets: [
        { entities: [line("a", { line_width: 3 })] }, { entities: [line("a", { line_width: 7 })] },
    ] }] });
    expect(scene.getEntityById("d/a").getLineWidth()).toBe(7);
    expect(scene.getDataset("d").id).toBe("d");
    expect(warnings.messages()).toEqual([]);
});

test("dataset entity IDs do not collide with scene entities or other datasets", async () => {
    const { scene, loader } = await loadScene({ mapray_scene: "2.0", entities: [line("a")],
        data: ["first", "second"].map(id => ({ id, packets: [{ entities: [line("a")] }] })) });
    const entities = ["a", "first/a", "second/a"].map(id => scene.getEntityById(id));
    expect(new Set(entities).size).toBe(3);
    for (const [index, id] of ["a", "first/a", "second/a"].entries()) expect(scene.getEntityId(entities[index])).toBe(id);
    expect(loader.getReference("first/a")).toBeNull();
    await scene.getDataset("first").applyData({ entities: [{ id: "a", delete: true }] });
    expect(scene.entities).toEqual([entities[0], entities[2]]);
});

test("a data file is loaded and its packets use the dataset namespace", async () => {
    const { scene } = await loadScene({ mapray_scene: "2.0", data: [{ id: "d", url: "./data.json" }] },
        { files: { "data.json": { mapray_data: "2.0", packets: [{ entities: [line("a")] }] } } });
    expect(scene.getEntityById("d/a")).not.toBeNull();
    expect(warnings.messages()).toEqual([]);
});

test.each([
    ["a missing file", undefined],
    ["a missing version", {}],
    ["an unknown version", { mapray_data: "future", packets: [{ entities: [line("ignored")] }] }],
    ["a numeric version", { mapray_data: 2 }],
    ["an array version", { mapray_data: ["2.0"] }],
    ["a null document", null],
    ["an array document", []],
])("a data file with %s starts empty and still accepts application packets", async (_label, file) => {
    const files = file === undefined ? {} : { "data.json": file };
    const { scene } = await loadScene({ mapray_scene: "2.0", data: [{ id: "d", url: "./data.json" }] }, { files });
    expect(scene.getDataset("d")).toBeDefined();
    expect(scene.entities).toEqual([]);
    expect(warnings.some("the dataset starts empty")).toBe(true);
    await scene.getDataset("d").applyData({ entities: [line("a")] });
    expect(scene.getEntityById("d/a")).not.toBeNull();
});

test("a data file JSON syntax failure is warned and does not reject scene loading", async () => {
    class BrokenJson extends MemoryResource {
        async load() {
            if (this.name === "broken.json") throw new SyntaxError("bad JSON");
            return super.load();
        }
        resolveResource(url) { return new BrokenJson(this.files, url.replace(/^\.\//, "")); }
    }
    const scene = newFakeScene();
    await new SceneLoader(scene, new BrokenJson({
        "scene.json": { mapray_scene: "2.0", data: [{ id: "d", url: "./broken.json" }] },
    }, "scene.json")).load();
    expect(scene.getDataset("d")).toBeDefined();
    expect(warnings.some("bad JSON; the dataset starts empty")).toBe(true);
});

test("packets take precedence over a declaration URL without loading the URL", async () => {
    const { scene } = await loadScene({ mapray_scene: "2.0",
        data: [{ id: "d", url: "./missing.json", packets: [{ entities: [line("a")] }] }] });
    expect(scene.getEntityById("d/a")).not.toBeNull();
    expect(warnings.messages()).toEqual(["mapray: dataset 'd' has both 'url' and 'packets'; 'url' is ignored"]);
});

test.each([null, {}, "packets"])("malformed declaration packets %j leave a usable empty dataset", async packets => {
    const { scene } = await loadScene({ mapray_scene: "2.0", data: [{ id: "d", packets }] });
    expect(scene.getDataset("d")).toBeDefined();
    expect(warnings.some("packets of dataset 'd' must be an array")).toBe(true);
});

test.each([{}, null, "data"])("a malformed data section %j is warned", async data => {
    const { scene } = await loadScene({ mapray_scene: "2.0", data });
    expect(scene.entities).toEqual([]);
    expect(warnings.messages()).toEqual(["mapray: data must be an array; ignored"]);
});

test.each([null, [], {}, { id: "" }, { id: "bad/name" }, { id: "$reserved" }])(
    "an invalid dataset declaration %j is ignored while later declarations load", async declaration => {
        const { scene } = await loadScene({ mapray_scene: "2.0", data: [declaration, { id: "valid" }] });
        expect(scene.getDataset("valid")).toBeDefined();
        expect(warnings.messages()).toHaveLength(1);
    },
);

test("the last duplicate dataset declaration is used without loading the earlier one", async () => {
    const { scene } = await loadScene({ mapray_scene: "2.0", data: [
        { id: "d", url: "./missing.json" }, { id: "d", packets: [{ entities: [line("a")] }] },
    ] });
    expect(scene.getEntityById("d/a")).not.toBeNull();
    expect(warnings.messages()).toEqual(["mapray: duplicate dataset id 'd'; the earlier one is ignored and the later one is used"]);
});

test("an inherited dataset ID cannot supersede an own declaration ID", async () => {
    class DirectResource extends MemoryResource {
        async load() { return this.files[this.name]; }
    }
    const scene = newFakeScene();
    await new SceneLoader(scene, new DirectResource({
        "scene.json": { mapray_scene: "2.0", data: [
            { id: "d", packets: [{ entities: [line("a")] }] }, Object.create({ id: "d" }),
        ] },
    }, "scene.json")).load();
    expect(scene.getEntityById("d/a")).not.toBeNull();
    expect(warnings.some("duplicate dataset")).toBe(false);
});

test("unknown data file and declaration keys are warned while schema and comments are accepted", async () => {
    const { scene } = await loadScene({ mapray_scene: "2.0", data: [{ id: "d", url: "./data.json", $comment: "note", extra: 7 }] },
        { files: { "data.json": { mapray_data: "2.0", $schema: "./data-v2.schema.json", $comment: "note", extra: 9, packets: [] } } });
    expect(scene.getDataset("d")).toBeDefined();
    expect(warnings.messages()).toHaveLength(2);
    expect(warnings.messages().every(message => message.includes("unknown key 'extra'"))).toBe(true);
});

test("addDataset uses its first argument instead of an id in the declaration", async () => {
    const { scene } = await loadScene({ mapray_scene: "2.0" });
    const dataset = await scene.addDataset("d", { id: "other", packets: [{ entities: [line("a")] }] });
    expect(dataset.id).toBe("d");
    expect(scene.getDataset("other")).toBeUndefined();
    expect(warnings.messages()).toEqual([]);
});

test.each([
    ["an invalid ID", "bad/name"],
    ["an object ID", { toString: null }],
])("addDataset throws for %s and registers nothing", async (_label, id) => {
    const { scene } = await loadScene({ mapray_scene: "2.0" });
    expect(() => scene.addDataset(id, {})).toThrow("dataset id must be");
    expect(scene.getDataset("bad/name")).toBeUndefined();
    expect(scene.entities).toEqual([]);
    expect(warnings.messages()).toEqual([]);
});

test("addDataset throws for an id in use and keeps the existing dataset", async () => {
    const { scene } = await loadScene({ mapray_scene: "2.0", data: [{ id: "d" }] });
    const original = scene.getDataset("d");
    expect(() => scene.addDataset("d", { packets: [{ entities: [line("a")] }] })).toThrow("already in use");
    expect(scene.getDataset("d")).toBe(original);
    expect(scene.getEntityById("d/a")).toBeNull();
});

test("addDataset rejects when its warning callback registers the same id first", async () => {
    const scene = newFakeScene();
    let nested;
    const warned = jest.fn(message => {
        if (message.includes("visibility of dataset")) nested = scene.addDataset("d", {});
    });
    await loadScene({ mapray_scene: "2.0" }, { scene, warned });
    await expect(scene.addDataset("d", { visibility: "invalid" })).rejects.toThrow("already in use");
    const inner = await nested;
    expect(scene.getDataset("d")).toBe(inner);
    expect(inner.visibility).toBe(true);
    expect(warnings.messages()).toEqual([]);
    expect(warned).toHaveBeenCalledTimes(1);
});

test("addDataset rejects when its unknown-key warning callback registers the same id first", async () => {
    const scene = newFakeScene();
    let nested;
    const warned = jest.fn(message => {
        if (message.includes("unknown key 'extra'")) nested = scene.addDataset("d", {});
    });
    await loadScene({ mapray_scene: "2.0" }, { scene, warned });
    await expect(scene.addDataset("d", { extra: 1 })).rejects.toThrow("already in use");
    const inner = await nested;
    expect(scene.getDataset("d")).toBe(inner);
    expect(warned).toHaveBeenCalledTimes(1);
});

test("data-file loading synchronizes realtime availability before returning", async () => {
    const start = Date.parse("2026-06-01T00:00:12Z");
    const now = jest.spyOn(Date, "now").mockReturnValue(start);
    const gate = createDeferred();
    class Gated extends MemoryResource {
        async load() {
            if (this.name === "data.json") await gate.promise;
            return super.load();
        }
        resolveResource(url) { return new Gated(this.files, url.replace(/^\.\//, "")); }
    }
    const scene = newFakeScene();
    const loader = new SceneLoader(scene, new Gated({
        "scene.json": { mapray_scene: "2.0", global_clock: { mode: "realtime" }, data: [{ id: "d", url: "./data.json" }] },
        "data.json": { mapray_data: "2.0", packets: [{ entities: [line("expired", {
            availability: { end: "2026-06-01T00:00:20Z" },
        })] }] },
    }, "scene.json"));
    try {
        const loading = loader.load();
        await flushMicrotasks();
        now.mockReturnValue(start + 8000);
        gate.resolve();
        await loading;
        expect(scene.global_clock.date.toISOString()).toBe("2026-06-01T00:00:20.000Z");
        expect(scene.getEntityById("d/expired")).not.toBeNull();
        expect(scene.entities).not.toContain(scene.getEntityById("d/expired"));
    } finally {
        now.mockRestore();
    }
});

test("simultaneous data file additions cannot replace a dataset registered during loading", async () => {
    const gate = createDeferred();
    class Gated extends MemoryResource {
        async load() { if (this.name === "data.json") await gate.promise; return super.load(); }
        resolveResource(url) { return new Gated(this.files, url.replace(/^\.\//, "")); }
    }
    const scene = newFakeScene();
    await new SceneLoader(scene, new Gated({
        "scene.json": { mapray_scene: "2.0" },
        "data.json": { mapray_data: "2.0", packets: [{ entities: [line("old")] }] },
    }, "scene.json")).load();
    const first = scene.addDataset("d", { url: "./data.json" });
    await flushMicrotasks();
    const fresh = await scene.addDataset("d", { packets: [{ entities: [line("fresh")] }] });
    gate.resolve();
    await expect(first).rejects.toThrow("already in use");
    expect(scene.getDataset("d")).toBe(fresh);
    expect(scene.entities).toEqual([scene.getEntityById("d/fresh")]);
});

/** データファイルの取得を gate で止める Scene を読み込む。 */
async function loadGatedScene(warned) {
    const gate = createDeferred();
    class Gated extends MemoryResource {
        async load() { if (this.name === "data.json") await gate.promise; return super.load(); }
        resolveResource(url) { return new Gated(this.files, url.replace(/^\.\//, "")); }
    }
    const scene = newFakeScene();
    listenSceneWarnings(scene.viewer, warned);
    await new SceneLoader(scene, new Gated({
        "scene.json": { mapray_scene: "2.0" },
        "data.json": { mapray_data: "2.0", packets: [{ entities: [line("late")] }] },
    }, "scene.json")).load();
    return { scene, gate };
}

test("a dataset removed while its data file is loading is not registered", async () => {
    const warned = jest.fn();
    const { scene, gate } = await loadGatedScene(warned);
    const adding = scene.addDataset("d", { url: "./data.json" });
    await flushMicrotasks();
    scene.removeDataset("d");
    gate.resolve();
    await expect(adding).resolves.toBeUndefined();
    expect(scene.getDataset("d")).toBeUndefined();
    expect(scene.getEntityById("d/late")).toBeNull();
    expect(scene.entities).toEqual([]);
    expect(warned).not.toHaveBeenCalled();
});

test("removing a registered dataset also drops a data file loading for the same id", async () => {
    const warned = jest.fn();
    const { scene, gate } = await loadGatedScene(warned);
    const first = scene.addDataset("d", { url: "./data.json" });
    await flushMicrotasks();
    await scene.addDataset("d", { packets: [{ entities: [line("fresh")] }] });
    scene.removeDataset("d");
    gate.resolve();
    await expect(first).resolves.toBeUndefined();
    expect(scene.getDataset("d")).toBeUndefined();
    expect(scene.entities).toEqual([]);
    expect(warned).not.toHaveBeenCalled();
});

test("a dataset added again after a removal during loading is kept when the earlier data file arrives", async () => {
    const warned = jest.fn();
    const { scene, gate } = await loadGatedScene(warned);
    const first = scene.addDataset("d", { url: "./data.json" });
    await flushMicrotasks();
    scene.removeDataset("d");
    const fresh = await scene.addDataset("d", { packets: [{ entities: [line("fresh")] }] });
    gate.resolve();
    await expect(first).resolves.toBeUndefined();
    expect(scene.getDataset("d")).toBe(fresh);
    expect(scene.entities).toEqual([scene.getEntityById("d/fresh")]);
    expect(warned).not.toHaveBeenCalled();
});

test("prototype-like names are independent dataset and entity IDs", async () => {
    const { scene } = await loadScene({ mapray_scene: "2.0", data: ["__proto__", "constructor", "toString"].map(id =>
        ({ id, packets: [{ entities: [line("__proto__")] }] })) });
    for (const id of ["__proto__", "constructor", "toString"]) {
        expect(scene.getDataset(id).id).toBe(id);
        expect(scene.getEntityById(id + "/__proto__")).not.toBeNull();
    }
});

test("dataset models override scene models locally and do not leak to other datasets", async () => {
    const { scene } = await loadScene({ mapray_scene: "2.0", models: { tower: { url: "./tower.gltf" } }, data: [
        { id: "first", packets: [{ models: { tower: { url: "./tower.gltf" } } }] },
        { id: "second", packets: [{ entities: [{ id: "tower", type: "model", ref_model: "tower", position: [139.71, 35.62, 13] }] }] },
    ] }, { files: { "tower.gltf": GLTF } });
    expect(scene.getModel("first/tower")).not.toBe(scene.getModel("tower"));
    expect(scene.getModel("second/tower")).toBeNull();
    expect(scene.getEntityById("second/tower")).not.toBeNull();
    await scene.getDataset("first").applyData({ entities: [{ id: "tower", type: "model", ref_model: "tower", position: [139.71, 35.62, 13] }] });
    // ModelEntity は参照元コンテナの公開 getter を持たないため、生成に渡すメソッドを監視する。
    const createLocal = jest.spyOn(scene.getModel("first/tower"), "createPrimitives");
    const createScene = jest.spyOn(scene.getModel("tower"), "createPrimitives");
    await scene.getDataset("first").applyData({ entities: [{ id: "another", type: "model", ref_model: "tower", position: [139.82, 35.73, 24] }] });
    // 描画用と pick 用のプリミティブをそれぞれ作る。
    expect(createLocal).toHaveBeenCalledTimes(2);
    expect(createScene).not.toHaveBeenCalled();
});

test("data file model URLs and later application packets resolve from the data file", async () => {
    const resolutions = [];
    class RelativeResource extends MemoryResource {
        resolveResource(url) {
            resolutions.push([this.name, url]);
            const resolved = new URL(url, "https://example.invalid/" + this.name).pathname.slice(1);
            return new RelativeResource(this.files, resolved);
        }
    }
    const scene = newFakeScene();
    await new SceneLoader(scene, new RelativeResource({
        "scenes/scene.json": { mapray_scene: "2.0", data: [{ id: "d", url: "../data/data.json" }] },
        "data/data.json": { mapray_data: "2.0", packets: [{ models: { tower: { url: "./tower.gltf" } } }] },
        "data/tower.gltf": GLTF,
    }, "scenes/scene.json")).load();
    await scene.getDataset("d").applyData({ models: { second: { url: "./tower.gltf" } } });
    expect(scene.getModel("d/tower")).not.toBeNull();
    expect(resolutions).toEqual([
        ["scenes/scene.json", "../data/data.json"], ["data/data.json", "./tower.gltf"], ["data/data.json", "./tower.gltf"],
    ]);
});

test.each([
    ["is missing", {}],
    ["has an unsupported version", { "data/data.json": { mapray_data: "3.0", packets: [] } }],
])("a dataset whose data file %s resolves later packets from the Scene file", async (_description, files) => {
    const resolutions = [];
    class RelativeResource extends MemoryResource {
        resolveResource(url) {
            resolutions.push([this.name, url]);
            const resolved = new URL(url, "https://example.invalid/" + this.name).pathname.slice(1);
            return new RelativeResource(this.files, resolved);
        }
    }
    const scene = newFakeScene();
    listenSceneWarnings(scene.viewer, () => {});
    await new SceneLoader(scene, new RelativeResource({
        "scenes/scene.json": { mapray_scene: "2.0", data: [{ id: "d", url: "../data/data.json" }] },
        "scenes/tower.gltf": GLTF,
        ...files,
    }, "scenes/scene.json")).load();
    await scene.getDataset("d").applyData({ models: { tower: { url: "./tower.gltf" } } });
    expect(scene.getModel("d/tower")).not.toBeNull();
    expect(resolutions).toEqual([["scenes/scene.json", "../data/data.json"], ["scenes/scene.json", "./tower.gltf"]]);
});

test("canceling a data file load rejects the scene load without handing over datasets", async () => {
    const gate = createDeferred();
    class Gated extends MemoryResource {
        async load() { if (this.name === "data.json") await gate.promise; return super.load(); }
        resolveResource(url) { return new Gated(this.files, url.replace(/^\.\//, "")); }
    }
    const scene = newFakeScene();
    const onLoad = jest.fn();
    const loader = new SceneLoader(scene, new Gated({
        "scene.json": { mapray_scene: "2.0", entities: [line("scene-entity")], data: [{ id: "d", url: "./data.json" }] },
        "data.json": { mapray_data: "2.0", packets: [{ entities: [line("a")] }] },
    }, "scene.json"), { onLoad });
    const loading = loader.load();
    const rejection = expect(loading).rejects.toThrow(/cancel/i);
    await flushMicrotasks();
    expect(scene.num_entities).toBe(1);
    loader.cancel();
    gate.resolve();
    await rejection;
    expect(scene.global_clock).toBeUndefined();
    expect(scene.getDataset("d")).toBeUndefined();
    expect(scene.num_entities).toBe(1);
    expect(onLoad).toHaveBeenCalledTimes(1);
    expect(onLoad).toHaveBeenCalledWith(loader, false);
    await loadScene({ mapray_scene: "2.0", data: [{ id: "fresh" }] }, { scene });
    expect(scene.getDataset("fresh")).toBeDefined();
});

test("warning-triggered cancellation suppresses every queued declaration packet", async () => {
    const scene = newFakeScene();
    let loader;
    listenSceneWarnings(scene.viewer, () => loader.cancel());
    loader = new SceneLoader(scene, new MemoryResource({ "scene.json": {
        mapray_scene: "2.0", data: [{ id: "d", packets: [
            { unknown: 17, entities: [line("a")] }, { entities: [line("b")] },
        ] }],
    } }, "scene.json"));
    await expect(loader.load()).rejects.toThrow(/cancel/i);
    expect(scene.num_entities).toBe(0);
    expect(scene.getDataset("d")).toBeUndefined();
});

test("canceling a successful loader does not disable dataset operations", async () => {
    const { scene, loader } = await loadScene({ mapray_scene: "2.0", data: [{ id: "d" }] });
    loader.cancel();
    await scene.getDataset("d").applyData({ entities: [line("a")] });
    expect(scene.getEntityById("d/a")).not.toBeNull();
});

test("applyPackets observes every rejection and reports the first failing packet", async () => {
    const first = createDeferred();
    const second = createDeferred();
    const dataset = { apply: jest.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise) };
    const applying = applyPackets(dataset, [{}, {}], "dataset 'd'", jest.fn());
    const failure = new Error("first packet failed");
    const rejected = expect(applying).rejects.toBe(failure);
    expect(dataset.apply).toHaveBeenCalledTimes(2);
    second.reject(new Error("second packet failed"));
    await flushMicrotasks();
    first.reject(failure);
    await rejected;
});

test("canceling between declaration packets preserves applied entities and suppresses later packets", async () => {
    const gate = createDeferred();
    class Gated extends MemoryResource {
        async load() { if (this.name === "slow.gltf") await gate.promise; return super.load(); }
        resolveResource(url) { return new Gated(this.files, url.replace(/^\.\//, "")); }
    }
    const scene = newFakeScene();
    const loader = new SceneLoader(scene, new Gated({
        "scene.json": { mapray_scene: "2.0", data: [{ id: "d", packets: [
            { entities: [line("first")] },
            { models: { tower: { url: "./slow.gltf" } }, entities: [line("second")] },
            { entities: [line("third")] },
        ] }] },
        "slow.gltf": GLTF,
    }, "scene.json"));
    const rejection = expect(loader.load()).rejects.toThrow(/cancel/i);
    await flushMicrotasks(30);
    expect(scene.num_entities).toBe(1);
    loader.cancel();
    gate.resolve();
    await rejection;
    expect(scene.num_entities).toBe(1);
    expect(scene.global_clock).toBeUndefined();
});
