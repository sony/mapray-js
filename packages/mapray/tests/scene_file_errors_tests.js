// シーンファイル (v1・v2) の問題を Viewer.addEventListenerForLog で受け取る操作のテスト
//
// v2 の警告は source "scene_file" で、url にシーンファイルの URL を入れてログにする。
// 読み込みを失敗させる問題は、理由コード付きの load() の失敗と、level "error" のログの両方で知らせる。
import { URLResource } from "../dist/es/Resource";
import SceneLoader from "../dist/es/SceneLoader";
import Loader from "../dist/es/Loader";
import ModelEntity from "../dist/es/ModelEntity";
import RGBELoader from "../dist/es/RGBELoader";
import Scene from "../dist/es/Scene";
import { newFakeScene, listenSceneWarnings } from "./helpers/scene_v2";
import { collectLogs } from "./helpers/logs";


const SCENE_URL = "https://example.com/scenes/scene.json";

const POSITION = [139.7, 35.6, 0];

const GLTF = { asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: [] }], nodes: [] };


/** files にあるものだけを返し、無ければ 404 相当で失敗する URL のリソース */
class MemoryURLResource extends URLResource {
    constructor(files, url) { super(url); this.files = files; }
    async load() {
        const name = this.url.split("/").pop();
        if (!(name in this.files)) throw new Error("404 Not Found: " + name);
        const body = this.files[name];
        if (body instanceof Error) throw body;
        return JSON.parse(JSON.stringify(body));
    }
    resolveResource(url) { return new MemoryURLResource(this.files, new URL(url, this.url).href); }
}


/** scene.json を読み、viewer へのログと、そのうちシーンファイル由来の文を集める */
async function load(json, { files = {}, loaderOptions = {}, scene = newFakeScene(), filter } = {}) {
    const received = collectLogs(scene.viewer);
    const warnings = [];
    listenSceneWarnings(scene.viewer, message => { warnings.push(message); });
    const resource = new MemoryURLResource({ "scene.json": json, ...files }, SCENE_URL);
    if (filter) resource.setFilter(filter);
    const loader = new SceneLoader(scene, resource, loaderOptions);
    let failure;
    await loader.load().catch(error => { failure = error; });
    return { scene, loader, received, warnings, failure };
}

const summary = received => received.map(info => [info.code, info.feature, info.url, info.level]);


let warn;
let log;
beforeEach(() => {
    warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    log = jest.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
    jest.restoreAllMocks();
});


// --- Scene file v2 warnings -------------------------------------------------

test("an unknown key reaches the listener as unknown_key with the scene file URL", async () => {
    const { received, warnings } = await load({ mapray_scene: "2.0", meta: { name: "a", nmae: "b" } });
    expect(warnings).toEqual(["unknown key 'nmae' in meta is ignored"]);
    expect(summary(received)).toEqual([["unknown_key", "meta.nmae", SCENE_URL, "warning"]]);
    expect(received[0].source).toBe("scene_file");
    expect(received[0].message).toBe("unknown key 'nmae' in meta is ignored");
    expect(received[0]).not.toHaveProperty("target");
});

test("an invalid value is reported as invalid_value with its key path", async () => {
    const { received, warnings } = await load({ mapray_scene: "2.0", viewer: { render_mode: "solid" } });
    expect(warnings).toEqual(["unknown render_mode \"solid\" is ignored"]);
    expect(summary(received)).toEqual([["invalid_value", "viewer.render_mode", SCENE_URL, "warning"]]);
});

test("a missing model reference is reported as missing_reference with the model name", async () => {
    const { received, warnings } = await load({ mapray_scene: "2.0", entities: [
        { id: "car", type: "model", ref_model: "none", position: POSITION },
    ] });
    expect(warnings).toEqual(["unknown model 'none' of model entity (id 'car'); ignored"]);
    expect(summary(received)).toEqual([["missing_reference", "model 'none'", SCENE_URL, "warning"]]);
});

test("a duplicate entity id is reported as duplicate_id with the id", async () => {
    const line = { id: "a", type: "marker_line", points: [139.7, 35.6, 0, 139.8, 35.7, 0] };
    const { received, warnings } = await load({ mapray_scene: "2.0", entities: [line, line] });
    expect(warnings).toEqual(["duplicate entity id 'a'; the earlier one is ignored and the later one is used"]);
    expect(summary(received)).toEqual([["duplicate_id", "entity 'a'", SCENE_URL, "warning"]]);
});

test("a reserved section is reported as unknown_key", async () => {
    const { received, warnings } = await load({ mapray_scene: "2.0", includes: [] });
    expect(warnings).toEqual(["unknown section 'includes' is ignored"]);
    expect(summary(received)).toEqual([["unknown_key", "includes", SCENE_URL, "warning"]]);
});

test("a global clock seek to a time outside the valid range after loading is reported as invalid_value", async () => {
    const { scene, received, warnings } = await load({ mapray_scene: "2.0" });
    scene.global_clock.seek(NaN);
    expect(warnings).toEqual(["global_clock.seek() got NaN, outside the valid range [0, Infinity]; using 0"]);
    expect(summary(received)).toEqual([["invalid_value", "GlobalClock.seek()", SCENE_URL, "warning"]]);
});

test("removeDataset with an unknown id does nothing and reports nothing", async () => {
    const { scene, received, warnings } = await load({ mapray_scene: "2.0" });
    expect(() => scene.removeDataset("nope")).not.toThrow();
    expect(warnings).toEqual([]);
    expect(received).toEqual([]);
});

test("addDataset before a Scene file v2 is loaded throws and reports nothing", () => {
    const scene = newFakeScene();
    const received = [];
    scene.viewer.addEventListenerForLog(info => { received.push(info); });
    expect(() => scene.addDataset("d", { packets: [] })).toThrow("Scene file v2 has not been loaded; addDataset() cannot be used");
    expect(received).toEqual([]);
});

test("a data file that cannot be fetched is reported as fetch_error and the dataset starts empty", async () => {
    const { scene, received, warnings } = await load({ mapray_scene: "2.0", data: [{ id: "d", url: "./missing.json" }] });
    expect(warnings).toEqual([
        "cannot load the data file './missing.json' of dataset 'd': 404 Not Found: missing.json; the dataset starts empty",
    ]);
    expect(summary(received)).toEqual([["fetch_error", "dataset 'd'.url", SCENE_URL, "warning"]]);
    expect(scene.getDataset("d")).toBeDefined();
});

test("a broken data file is reported as parse_error", async () => {
    const { received, warnings } = await load({ mapray_scene: "2.0", data: [{ id: "d", url: "./data.json" }] },
        { files: { "data.json": [1, 2] } });
    expect(warnings).toEqual([
        "cannot load the data file './data.json' of dataset 'd': data file must be an object; the dataset starts empty",
    ]);
    expect(summary(received)).toEqual([["parse_error", "dataset 'd'.url", SCENE_URL, "warning"]]);
});

test("a data file with broken JSON syntax is reported as parse_error", async () => {
    const { received } = await load({ mapray_scene: "2.0", data: [{ id: "d", url: "./data.json" }] },
        { files: { "data.json": new SyntaxError("Unexpected token") } });
    expect(summary(received)).toEqual([["parse_error", "dataset 'd'.url", SCENE_URL, "warning"]]);
});

test("a model that cannot be fetched is reported as fetch_error and the other models still load", async () => {
    const { scene, received, warnings } = await load({ mapray_scene: "2.0", models: {
        missing: { url: "./missing.gltf" }, tower: { url: "./tower.gltf" },
    } }, { files: { "tower.gltf": GLTF } });
    expect(warnings).toEqual(["cannot load model 'missing' in models: 404 Not Found: missing.gltf; ignored"]);
    expect(summary(received)).toEqual([["fetch_error", "models.missing", SCENE_URL, "warning"]]);
    expect(scene.getModel("tower")).not.toBeNull();
});

test.each([
    ["a model", { models: { tower: { url: "./tower.gltf" } } }, "models.tower"],
    ["a data file", { data: [{ id: "d", url: "./data.json" }] }, "dataset 'd'.url"],
])("%s URL the filter of the Scene file resource rejects is reported as rejected_url", async (_label, sections, feature) => {
    const { received } = await load({ mapray_scene: "2.0", ...sections },
        { files: { "tower.gltf": GLTF, "data.json": {} }, filter: url => url === SCENE_URL });
    expect(summary(received)).toEqual([["rejected_url", feature, SCENE_URL, "warning"]]);
});

test("a glTF problem inside a v2 model reaches the listener with the model URL, the JSON pointer and source gltf", async () => {
    const { scene, received, warnings } = await load({ mapray_scene: "2.0", models: { tower: { url: "./tower.gltf" } } },
        { files: { "tower.gltf": { ...GLTF, extensionsUsed: ["EXT_not_a_real_extension"] } } });
    expect(warnings).toEqual([]);
    expect(summary(received)).toEqual([
        ["unsupported_feature", "EXT_not_a_real_extension", "https://example.com/scenes/tower.gltf#/extensionsUsed/0", "warning"],
    ]);
    expect(received[0].source).toBe("gltf");
    expect(scene.getModel("tower")).not.toBeNull();
});

test("distinct problems with the same code stay distinct and a repeated problem is reported every time", async () => {
    const { scene, received, warnings } = await load({ mapray_scene: "2.0", meta: { a: 1, b: 2 } });
    scene.global_clock.seek(NaN);
    scene.global_clock.seek(NaN);
    expect(warnings).toHaveLength(4);
    expect(summary(received).map(([code, feature]) => [code, feature])).toEqual([
        ["unknown_key", "meta.a"], ["unknown_key", "meta.b"],
        ["invalid_value", "GlobalClock.seek()"], ["invalid_value", "GlobalClock.seek()"],
    ]);
});

test("an entity without an id is told apart by its index", async () => {
    const line = { type: "marker_line", points: [139.7, 35.6, 0, 139.8, 35.7, 0], wdith: 2 };
    const { received, warnings } = await load({ mapray_scene: "2.0", entities: [line, line] });
    expect(warnings).toEqual([
        "unknown key 'wdith' in marker_line entity is ignored",
        "unknown key 'wdith' in marker_line entity is ignored",
    ]);
    expect(received.map(info => info.feature)).toEqual(["entities[0].wdith", "entities[1].wdith"]);
});


// --- the console ---------------------------------------------------------

test("without listeners each warning is printed by the logger with the mapray prefix", async () => {
    const scene = newFakeScene();
    const loader = new SceneLoader(scene, new MemoryURLResource({ "scene.json": { mapray_scene: "2.0", meta: { nmae: "b" } } }, SCENE_URL));
    await loader.load();
    expect(warn.mock.calls).toEqual([["mapray: unknown key 'nmae' in meta is ignored"]]);
});

test("with a listener nothing is printed", async () => {
    const scene = newFakeScene();
    const warned = listenSceneWarnings(scene.viewer);
    const loader = new SceneLoader(scene, new MemoryURLResource({ "scene.json": { mapray_scene: "2.0", meta: { nmae: "b" } } }, SCENE_URL));
    await loader.load();
    expect(warned.mock.calls).toEqual([["unknown key 'nmae' in meta is ignored"]]);
    expect(warn).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
});


// --- load() failures --------------------------------------------------------

test("an unsupported scene version rejects load() with a code and logs it at level error", async () => {
    const { received, failure } = await load({ mapray_scene: "3.0" });
    expect(failure).toBeInstanceOf(Error);
    expect(failure.name).toBe("Error");
    expect(failure.code).toBe("unsupported_feature");
    expect(failure.message).toBe("unsupported mapray_scene version: \"3.0\"");
    expect(summary(received)).toEqual([["unsupported_feature", "mapray_scene", SCENE_URL, "error"]]);
    expect(received[0].source).toBe("scene_file");
    expect(received[0].message).toBe("unsupported mapray_scene version: \"3.0\"");
    expect(log).not.toHaveBeenCalled();
});

test("a scene file that cannot be fetched rejects load() with fetch_error", async () => {
    const scene = newFakeScene();
    const received = [];
    scene.viewer.addEventListenerForLog(info => { received.push(info); });
    const loader = new SceneLoader(scene, new MemoryURLResource({}, SCENE_URL));
    await expect(loader.load()).rejects.toMatchObject({ code: "fetch_error", message: "404 Not Found: scene.json" });
    expect(summary(received)).toEqual([["fetch_error", undefined, SCENE_URL, "error"]]);
});

test("a scene file with broken JSON syntax rejects load() with parse_error", async () => {
    const { received, failure } = await load(new SyntaxError("Unexpected token"));
    expect(failure.code).toBe("parse_error");
    expect(summary(received)).toEqual([["parse_error", undefined, SCENE_URL, "error"]]);
});

test("a second Scene file v2 rejects load() with invalid_state at level error", async () => {
    const { scene } = await load({ mapray_scene: "2.0" });
    const { received, failure } = await load({ mapray_scene: "2.0" }, { scene });
    expect(failure.code).toBe("invalid_state");
    expect(summary(received)).toEqual([["invalid_state", "SceneLoader.load()", SCENE_URL, "error"]]);
});

test("a canceled load is not reported", async () => {
    const scene = newFakeScene();
    const received = [];
    scene.viewer.addEventListenerForLog(info => { received.push(info); });
    let loader;
    listenSceneWarnings(scene.viewer, () => loader.cancel());
    loader = new SceneLoader(scene, new MemoryURLResource({ "scene.json": { mapray_scene: "2.0", meta: { nmae: 1 } } }, SCENE_URL));
    await expect(loader.load()).rejects.toThrow("canceled");
    expect(loader.status).toBe(Loader.Status.CANCELED);
    expect(received.map(info => info.code)).toEqual(["unknown_key"]);
    expect(log).not.toHaveBeenCalled();
});


test("a load canceled while fetching the scene file rejects with canceled, not the abort of the fetch", async () => {
    const scene = newFakeScene();
    const received = collectLogs(scene.viewer);
    let reject_fetch;
    const resource = new MemoryURLResource({}, SCENE_URL);
    resource.load = () => new Promise((_resolve, reject) => { reject_fetch = reject; });
    resource.cancel = () => {
        const error = new Error("The operation was aborted.");
        error.name = "AbortError";
        reject_fetch(error);
    };
    const loader = new SceneLoader(scene, resource);
    const loading = loader.load().catch(error => error);
    await new Promise(resolve => setTimeout(resolve, 0));
    loader.cancel();
    const error = await loading;
    expect(error.message).toBe("canceled");
    expect(error.code).toBeUndefined();
    expect(received).toEqual([]);
});


// --- Scene file v1 --------------------------------------------------------

test("a v1 glTF that cannot be fetched rejects load() with the model URL and logs it at level error", async () => {
    const { received, failure } = await load({ model_register: { car: { link: "./car.gltf" } } });
    expect(failure.code).toBe("fetch_error");
    expect(summary(received)).toEqual([["fetch_error", undefined, "https://example.com/scenes/car.gltf", "error"]]);
    expect(received[0].source).toBe("gltf");
});

test("a v1 glTF URL the filter of the Scene file resource rejects rejects load() as rejected_url", async () => {
    const { received, failure } = await load({ model_register: { car: { link: "./car.gltf" } } },
        { files: { "car.gltf": GLTF }, filter: url => url === SCENE_URL });
    expect(failure.code).toBe("rejected_url");
    expect(summary(received)).toEqual([["rejected_url", undefined, SCENE_URL, "error"]]);
});

test("a v1 unknown entity type is reported as invalid_value instead of console.error", async () => {
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    const { received, failure } = await load({ entity_list: [{ type: "balloon" }] });
    expect(failure).toBeUndefined();
    expect(received.map(info => [info.code, info.feature, info.message, info.url])).toEqual([
        ["invalid_value", "entity_list[0].type", "unknown entity type: balloon", SCENE_URL],
    ]);
    expect(error).not.toHaveBeenCalled();
});


test("a v1 dem layer without cloudApi is reported as missing_option with the key", async () => {
    const { received, failure } = await load({ dem: { layers: [{ type: "standard" }] } });
    expect(failure).toBeUndefined();
    expect(received.map(info => [info.code, info.feature, info.source, info.level])).toEqual([
        ["missing_option", "dem", "scene_file", "warning"],
    ]);
});

test("a v1 environment the viewer cannot show is reported as missing_option for each part", async () => {
    const { received, failure } = await load({ environment: { atmosphere: {}, sun: {}, moon: {}, star: {} } });
    expect(failure).toBeUndefined();
    expect(received.filter(info => info.code === "missing_option").map(info => info.feature)).toEqual([
        "environment.atmosphere", "environment.sun", "environment.moon", "environment.star",
    ]);
});

test("a v2 environment the viewer cannot show is reported as missing_option with the scene file URL", async () => {
    const { received } = await load({ mapray_scene: "2.0", environment: { sun: {} } });
    expect(received.filter(info => info.code === "missing_option").map(info => [info.feature, info.url, info.source])).toEqual([
        ["environment.sun", SCENE_URL, "scene_file"],
    ]);
});


// --- Dataset calls before a scene file v2 is loaded --------------------------

test.each([
    ["addDataset", scene => scene.addDataset("d", {}), "Scene file v2 has not been loaded; addDataset() cannot be used"],
    ["removeDataset", scene => scene.removeDataset("d"), "Scene file v2 has not been loaded; removeDataset() cannot be used"],
])("%s before a scene file v2 is loaded throws instead of logging", (_name, call, message) => {
    const scene = Object.create(Scene.prototype);
    scene._viewer = newFakeScene().viewer;
    const received = collectLogs(scene._viewer);
    expect(() => call(scene)).toThrow(message);
    expect(received).toEqual([]);
});


// --- ModelEntity and RGBELoader --------------------------------------------

test("a ModelEntity transform setter that does not fit the transform mode throws without logging", () => {
    const scene = newFakeScene();
    const received = collectLogs(scene.viewer);
    const entity = Object.create(ModelEntity.prototype);
    entity.scene = scene;
    entity._transform_mode = ModelEntity.TransformMode.GOCS_MATRIX;
    expect(() => entity.setScale([2, 2, 2])).toThrow("ModelEntity.setScale() cannot be used when the transform mode is GOCS_MATRIX");
    expect(() => entity.setOrientation({})).toThrow("ModelEntity.setOrientation() cannot be used when the transform mode is GOCS_MATRIX");
    expect(received).toHaveLength(0);
    expect(log).not.toHaveBeenCalled();
});

test("a load that fails still cleans up and rejects with the original error when the failure reporter throws", async () => {
    const scene = newFakeScene();
    const removed = jest.spyOn(scene, "removeLoader");
    const finished = jest.fn();
    const error_log = jest.spyOn(console, "error").mockImplementation(() => {});
    class BrokenLoader extends Loader {
        _load() { return Promise.reject(new Error("load broke")); }
        _logLoadFailure() { throw new Error("reporter broke"); }
        _onLoadFailure() { finished("failure hook"); }
    }
    const loader = new BrokenLoader(scene, new MemoryURLResource({}, SCENE_URL), { onLoad: (l, ok) => finished("onLoad", ok) });
    await expect(loader.load()).rejects.toThrow("load broke");
    expect(removed).toHaveBeenCalledWith(loader);
    expect(finished.mock.calls).toEqual([["failure hook"], ["onLoad", false]]);
    expect(loader.status).toBe(Loader.Status.ABORTED);
    expect(error_log).toHaveBeenCalledWith(expect.objectContaining({ message: "reporter broke" }));
});

test("an HDR that cannot be fetched rejects load() with fetch_error and logs it once at level error", async () => {
    const scene = newFakeScene();
    const received = [];
    scene.viewer.addEventListenerForLog(info => { received.push(info); });
    const url = "https://example.com/env/sky.hdr";
    const loader = new RGBELoader(scene, new MemoryURLResource({}, url));
    await expect(loader.load()).rejects.toMatchObject({ code: "fetch_error" });
    expect(summary(received)).toEqual([["fetch_error", undefined, url, "error"]]);
    expect(log).not.toHaveBeenCalled();
});
