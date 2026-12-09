import SceneLoader from "../dist/es/SceneLoader";
import Loader from "../dist/es/Loader";
import ImageIconEntity from "../dist/es/ImageIconEntity";
import { Dataset3DResource } from "../dist/es/cloud/CloudApiResource";
import { loadScene, newFakeScene, MemoryResource, captureWarnings, listenSceneWarnings, newLoadedImage } from "./helpers/scene_v2";
import { createDeferred, flushMicrotasks } from "./helpers/async";
import { collectLogs } from "./helpers/logs";

// 描画は対象外。画像エンティティ生成時の WebGL material だけを差し替える。
jest.mock("../dist/es/ImageIconMaterial", () => jest.fn().mockImplementation(() => ({})));

const GLTF = { asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: [] }], nodes: [] };
const EPOCH = "2026-09-25T09:00:00Z";
const at = seconds => new Date(Date.parse(EPOCH) + seconds * 1000).toISOString();
const line = (id, extra = {}) => ({ id, type: "marker_line", points: [139.71, 35.62, 13, 139.83, 35.74, 27], ...extra });
let warnings;
beforeEach(() => { warnings = captureWarnings(); });
afterEach(() => { warnings.restore(); });

test("entities are added by the loader and can be looked up in both directions", async () => {
    const { scene } = await loadScene({ mapray_scene: "2.0", entities: [line("route"), line(undefined)] });
    const entity = scene.getEntityById("route");
    expect(scene.entities).toContain(entity);
    expect(scene.getEntityId(entity)).toBe("route");
    expect(scene.getEntityId(scene.entities.find(e => e !== entity))).toBeUndefined();
    expect(scene.getEntityById("missing")).toBeNull();
});

test("unknown entity types warn without preventing later valid entities", async () => {
    const { scene } = await loadScene({ mapray_scene: "2.0", entities: [{ id: "unknown", type: "geojson" }, line("route", { $comment: "route" })] });
    expect(scene.entities).toEqual([scene.getEntityById("route")]);
    expect(warnings.some("unknown entity type 'geojson'")).toBe(true);
    expect(warnings.messages()).toHaveLength(1);
});

test("models and entities may share a name without changing model resolution", async () => {
    const { scene } = await loadScene({ mapray_scene: "2.0", models: { tower: { url: "./tower.gltf" } },
        entities: ["tower", "second"].map(id => ({ id, type: "model", ref_model: "tower", position: [139.71, 35.62, 13] })),
    }, { files: { "tower.gltf": GLTF } });
    expect(scene.entities).toHaveLength(2);
    expect(scene.getModel("tower")).not.toBeNull();
    expect(scene.getModel("tower")).not.toBe(scene.getEntityById("tower"));
    expect(warnings.messages()).toEqual([]);
});

test.each(["toString", "constructor", "__proto__"])("registered prototype names work in model and entity dictionaries for %s", name => {
    return loadScene({ mapray_scene: "2.0", models: { [name]: { url: "./tower.gltf" } },
        entities: [{ id: name, type: "model", ref_model: name, position: [139.71, 35.62, 13] }],
    }, { files: { "tower.gltf": GLTF } }).then(({ scene, loader }) => {
        expect(scene.getModel(name)).not.toBeNull();
        expect(scene.getEntityById(name)).not.toBeNull();
        expect(scene.getEntityId(scene.getEntityById(name))).toBe(name);
        expect(loader.getReference(name)).toBeNull();
    });
});

test("entities referencing failed models are skipped while other entities remain", async () => {
    const { scene } = await loadScene({ mapray_scene: "2.0", models: { missing: { url: "./missing.gltf" } },
        entities: [{ id: "bad", type: "model", ref_model: "missing", position: [139.71, 35.62, 13] }, line("good")] });
    expect(scene.getModel("missing")).toBeNull();
    expect(scene.getEntityById("bad")).toBeNull();
    expect(scene.entities).toEqual([scene.getEntityById("good")]);
    expect(warnings.some("cannot load model 'missing'")).toBe(true);
    expect(warnings.some("unknown model 'missing'")).toBe(true);
});

test("the last duplicate id wins before entities are created", async () => {
    const { scene } = await loadScene({ mapray_scene: "2.0", entities: [line("route", { line_width: 2 }), line("other"), line("route", { line_width: 9 })] });
    expect(scene.entities).toHaveLength(2);
    expect(scene.getEntityById("route").getLineWidth()).toBe(9);
    expect(warnings.some("duplicate entity id 'route'; the earlier one is ignored and the later one is used")).toBe(true);
});

test.each(["", "bad/name", "bad#name", "@reserved", "$reserved"])("invalid entity ids are ignored for %j", id => {
    return loadScene({ mapray_scene: "2.0", entities: [line(id), line("good")] }).then(({ scene }) => {
        expect(scene.entities).toEqual([scene.getEntityById("good")]);
        expect(warnings.some("entity id must be")).toBe(true);
    });
});

test("delete in scene entities is warned but does not delete the entity", async () => {
    const { scene } = await loadScene({ mapray_scene: "2.0", entities: [line("route", { delete: true })] });
    expect(scene.entities).toEqual([scene.getEntityById("route")]);
    expect(warnings.some("'delete' is only for packets")).toBe(true);
});

test("invalid entity IDs are described without invoking conversion methods", async () => {
    const convert = jest.fn(() => { throw new Error("must not convert"); });
    const scene = newFakeScene();
    const resource = new MemoryResource({}, "scene.json");
    resource.load = async () => ({ mapray_scene: "2.0", entities: [
        line({ toString: convert, toJSON: convert }), line("good"),
    ] });
    const warned = jest.fn();
    listenSceneWarnings(scene.viewer, warned);
    await new SceneLoader(scene, resource).load();
    expect(convert).not.toHaveBeenCalled();
    expect(warned).toHaveBeenCalledTimes(1);
    expect(warned.mock.calls[0][0]).toContain("(got object)");
    expect(scene.entities).toEqual([scene.getEntityById("good")]);
});

test("entity availability uses half-open intervals and keeps the entity definition", async () => {
    const { scene } = await loadScene({ mapray_scene: "2.0", global_clock: { epoch: EPOCH, end: 100, autoplay: false },
        entities: [line("route", { availability: { start: at(10), end: at(20) } })] });
    const entity = scene.getEntityById("route");
    expect(scene.entities).not.toContain(entity);
    scene.global_clock.seek(10);
    expect(scene.entities).toEqual([entity]);
    scene.global_clock.seek(20);
    expect(scene.entities).not.toContain(entity);
    scene.global_clock.seek(15);
    expect(scene.entities).toEqual([entity]);
    expect(scene.getEntityById("route")).toBe(entity);
});

test("omitted entity availability bounds are unbounded", async () => {
    const { scene } = await loadScene({ mapray_scene: "2.0", global_clock: { epoch: EPOCH, end: 100, autoplay: false },
        entities: [line("before", { availability: { end: at(50) } }), line("after", { availability: { start: at(50) } })] });
    expect(scene.entities).toEqual([scene.getEntityById("before")]);
    scene.global_clock.seek(60);
    expect(scene.entities).toEqual([scene.getEntityById("after")]);
});

test("entities removed by the application are not re-added when the clock returns", async () => {
    const { scene } = await loadScene({ mapray_scene: "2.0", global_clock: { epoch: EPOCH, end: 100, autoplay: false },
        entities: [line("route", { availability: { end: at(20) } })] });
    scene.removeEntity(scene.getEntityById("route"));
    scene.global_clock.seek(25);
    scene.global_clock.seek(15);
    expect(scene.entities).toEqual([]);
});

// アプリがローダーのエンティティを足したときの動きは仕様では決めない。今の実装の確認。
test("an entity added by the application outside its availability is neither added again nor removed", async () => {
    const { scene } = await loadScene({ mapray_scene: "2.0", global_clock: { epoch: EPOCH, end: 100, autoplay: false },
        entities: [line("route", { availability: { start: at(10) } })] });
    const entity = scene.getEntityById("route");
    scene.addEntity(entity);
    scene.global_clock.seek(15);
    expect(scene.entities).toEqual([entity]);
    scene.global_clock.seek(5);
    expect(scene.entities).toEqual([entity]);
    expect(entity.isAttached()).toBe(true);
});

/** 画像の Resource の読み込みを load に差し替える */
function withImages(resource, load) {
    resource.resolveResource = url => Object.assign(new MemoryResource({}, url), { load });
}

let unhandled;
const onUnhandled = reason => { unhandled.push(reason); };
beforeEach(() => { unhandled = []; process.on("unhandledRejection", onUnhandled); });
afterEach(() => { process.off("unhandledRejection", onUnhandled); });
/** 未処理の reject が報告されるまで待つ */
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

test("pending images do not change the scene after a build aborts with an ordinary exception", async () => {
    const deferred = createDeferred();
    const scene = newFakeScene();
    const resource = new MemoryResource({ "scene.json": { mapray_scene: "2.0", entities: [
        { id: "icon", type: "image_icon", image: "./icon.png", position: [139.71, 35.62, 13] },
        line("later"),
    ] } }, "scene.json");
    withImages(resource, () => deferred.promise);
    const addEntity = scene.addEntity.bind(scene);
    scene.addEntity = entity => {
        if (!(entity instanceof ImageIconEntity)) throw new Error("addition failed");
        addEntity(entity);
    };
    collectLogs(scene.viewer);
    const loader = new SceneLoader(scene, resource);
    const log = jest.spyOn(console, "log").mockImplementation(() => {});
    try {
        await expect(loader.load()).rejects.toThrow("addition failed");
        expect(loader.status).toBe(Loader.Status.ABORTED);
        expect(scene.global_clock).toBeUndefined();
        const entities = scene.entities.slice();
        deferred.resolve(newLoadedImage());
        await settle();
        expect(scene.entities).toEqual(entities);
        expect(unhandled).toEqual([]);
    } finally { log.mockRestore(); }
});

test.each(["success", "failure"])("already settled image %s does not change the scene after Loader records an aborted build", async outcome => {
    const scene = newFakeScene();
    const resource = new MemoryResource({ "scene.json": { mapray_scene: "2.0", entities: [
        { type: "image_icon", image: "./icon.png", position: [139.71, 35.62, 13] }, line("later"),
    ] } }, "scene.json");
    withImages(resource, () => outcome === "success" ? Promise.resolve(newLoadedImage()) : Promise.reject(new Error("image failed")));
    const addEntity = scene.addEntity.bind(scene);
    scene.addEntity = entity => {
        if (!(entity instanceof ImageIconEntity)) throw new Error("addition failed");
        addEntity(entity);
    };
    collectLogs(scene.viewer);
    const loader = new SceneLoader(scene, resource);
    const log = jest.spyOn(console, "log").mockImplementation(() => {});
    try {
        await expect(loader.load()).rejects.toThrow("addition failed");
        const entities = scene.entities.slice();
        await settle();
        expect(loader.status).toBe(Loader.Status.ABORTED);
        expect(scene.entities).toEqual(entities);
        expect(unhandled).toEqual([]);
    } finally { log.mockRestore(); }
});

test.each(["success", "failure"])("pending image %s does not add the entity back after the application removes it", async outcome => {
    const deferred = createDeferred();
    const scene = newFakeScene();
    const resource = new MemoryResource({ "scene.json": { mapray_scene: "2.0", entities: [
        { id: "icon", type: "image_icon", image: "./icon.png", position: [139.71, 35.62, 13] },
    ] } }, "scene.json");
    withImages(resource, () => deferred.promise);
    collectLogs(scene.viewer);
    await new SceneLoader(scene, resource).load();
    scene.removeEntity(scene.getEntityById("icon"));
    if (outcome === "success") deferred.resolve(newLoadedImage());
    else deferred.reject(new Error("request failed"));
    await settle();
    expect(scene.entities).toEqual([]);
    expect(unhandled).toEqual([]);
});

test("image failures after loading leave the entities in the scene even if a log listener cancels the loader", async () => {
    const deferred = [createDeferred(), createDeferred()];
    const scene = newFakeScene();
    const resource = new MemoryResource({ "scene.json": { mapray_scene: "2.0", entities: deferred.map((_value, index) => ({
        type: "image_icon", image: "./icon" + index + ".png", position: [139.71, 35.62, 13],
    })) } }, "scene.json");
    let index = 0;
    withImages(resource, () => deferred[index++].promise);
    const loader = new SceneLoader(scene, resource);
    scene.viewer.addEventListenerForLog(() => loader.cancel());
    await loader.load();
    for (const pending of deferred) {
        pending.reject(new Error("request failed"));
        await flushMicrotasks();
    }
    await settle();
    expect(scene.entities).toHaveLength(2);
    expect(scene.entities.every(entity => !entity.entries[0].isLoaded())).toBe(true);
    expect(unhandled).toEqual([]);
});

test.each([
    ["before availability starts", { start: at(10) }, undefined],
    ["after availability ends", { end: at(20) }, 25],
])("images finishing %s are still loaded for a later availability interval", async (_name, availability, seek) => {
    const deferred = createDeferred();
    const scene = newFakeScene();
    const resource = new MemoryResource({ "scene.json": { mapray_scene: "2.0",
        global_clock: { epoch: EPOCH, end: 100, autoplay: false }, entities: [
            { id: "icon", type: "image_icon", image: "./icon.png", position: [139.71, 35.62, 13], availability },
        ],
    } }, "scene.json");
    withImages(resource, () => deferred.promise);
    const loader = new SceneLoader(scene, resource);
    await loader.load();
    loader.cancel();
    if (seek !== undefined) scene.global_clock.seek(seek);
    expect(scene.entities).toEqual([]);
    deferred.resolve(newLoadedImage());
    await flushMicrotasks();
    const entity = scene.getEntityById("icon");
    expect(entity.entries[0].isLoaded()).toBe(true);
    scene.global_clock.seek(15);
    expect(scene.entities).toEqual([entity]);
});

test("v2 does not call onEntity or populate v1 loader references", async () => {
    const onEntity = jest.fn();
    const onLoad = jest.fn();
    const { loader, scene } = await loadScene({ mapray_scene: "2.0", models: { tower: { url: "./tower.gltf" } }, entities: [line("route")] },
        { files: { "tower.gltf": GLTF }, loaderOptions: { onEntity, onLoad } });
    expect(onEntity).not.toHaveBeenCalled();
    expect(onLoad).toHaveBeenCalledWith(loader, true);
    expect(scene.global_clock).toBeDefined();
    expect(loader.getReference("route")).toBeNull();
    expect(loader.getReference("tower")).toBeNull();
    expect(loader.getId(scene.getEntityById("route"))).toBeUndefined();
});

test("Dataset3DResource attributions are applied to v2 entities", async () => {
    const resource = new Dataset3DResource({}, "dataset");
    const attributions = ["Dataset attribution"];
    resource.loadDataset = jest.fn(async () => ({ getAttributions: () => attributions }));
    resource.resolveSceneResource = () => new MemoryResource({ "scene.json": { mapray_scene: "2.0", entities: [line("route")] } }, "scene.json");
    const scene = newFakeScene();
    await new SceneLoader(scene, resource).load();
    expect(scene.getEntityById("route").getAttributions()).toBe(attributions);
});

test("cancellation from an entity availability warning prevents scene additions", async () => {
    const scene = newFakeScene();
    listenSceneWarnings(scene.viewer, () => loader.cancel());
    const loader = new SceneLoader(scene, new MemoryResource({ "scene.json": {
        mapray_scene: "2.0", entities: [line("route", { availability: { start: "bad" } }), line("later")],
    } }, "scene.json"));
    const log = jest.spyOn(console, "log").mockImplementation(() => {});
    try {
        await expect(loader.load()).rejects.toThrow("canceled");
        expect(log).not.toHaveBeenCalled();
        expect(scene.entities).toEqual([]);
        expect(scene.global_clock).toBeUndefined();
    } finally { log.mockRestore(); }
});

test("models completing after cancellation do not publish scene references", async () => {
    const deferred = createDeferred();
    const resource = new MemoryResource({ "scene.json": { mapray_scene: "2.0", models: { tower: { url: "./tower.gltf" } }, entities: [line("route")] } }, "scene.json");
    resource.resolveResource = () => ({ load: () => deferred.promise });
    const scene = newFakeScene();
    const loader = new SceneLoader(scene, resource);
    const log = jest.spyOn(console, "log").mockImplementation(() => {});
    try {
        const pending = loader.load();
        await flushMicrotasks();
        loader.cancel();
        deferred.resolve(GLTF);
        await expect(pending).rejects.toThrow("canceled");
        expect(log).not.toHaveBeenCalled();
        expect(scene.getModel("tower")).toBeNull();
        expect(scene.entities).toEqual([]);
    } finally { log.mockRestore(); }
});

test.each([
    ["line width", line("route", { line_width: -3 })],
    ["required position", { id: "route", type: "text", text: "Station" }],
    ["polygon boundary", { id: "route", type: "polygon", boundaries: [{ type: "invalid", points: [139, 35, 13, 140, 36, 17, 141, 37, 23] }] }],
])("cancellation from the %s warning is propagated without a second warning", async (_name, item) => {
    const scene = newFakeScene();
    const warned = jest.fn(() => loader.cancel());
    listenSceneWarnings(scene.viewer, warned);
    const loader = new SceneLoader(scene, new MemoryResource({ "scene.json": {
        mapray_scene: "2.0", entities: [item, line("later")],
    } }, "scene.json"));
    const log = jest.spyOn(console, "log").mockImplementation(() => {});
    try {
        await expect(loader.load()).rejects.toThrow("canceled");
        expect(log).not.toHaveBeenCalled();
        expect(warned).toHaveBeenCalledTimes(1);
        expect(scene.entities).toEqual([]);
        expect(scene.global_clock).toBeUndefined();
    } finally { log.mockRestore(); }
});

test("cancellation from a model offset warning prevents publishing references", async () => {
    const scene = newFakeScene();
    const warned = jest.fn(() => loader.cancel());
    listenSceneWarnings(scene.viewer, warned);
    const loader = new SceneLoader(scene, new MemoryResource({ "scene.json": {
        mapray_scene: "2.0", models: { tower: { url: "./tower.gltf", offset_transform: { scale: "bad" } } },
        entities: [line("later")],
    }, "tower.gltf": GLTF }, "scene.json"));
    const log = jest.spyOn(console, "log").mockImplementation(() => {});
    try {
        await expect(loader.load()).rejects.toThrow("canceled");
        expect(log).not.toHaveBeenCalled();
        expect(warned).toHaveBeenCalledTimes(1);
        expect(scene.entities).toEqual([]);
        expect(scene.getModel("tower")).toBeNull();
    } finally { log.mockRestore(); }
});
