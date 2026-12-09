import SceneLoader from "../dist/es/SceneLoader";
import Loader from "../dist/es/Loader";
import V2SceneBuilder from "../dist/es/scenev2/V2SceneBuilder";
import { loadModels } from "../dist/es/scenev2/model_loader";
import Resource from "../dist/es/Resource";
import { MemoryResource, loadScene, newFakeScene, captureWarnings, listenSceneWarnings } from "./helpers/scene_v2";


let warnings;
let log;
beforeEach(() => {
    warnings = captureWarnings();
    log = jest.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
    warnings.restore();
    log.mockRestore();
});


test("model loading reports parse_error when fetching JSON rejects with a syntax error", async () => {
    const warning = jest.fn();
    const resource = { safeResolveResource: () => ({
        load: ({ type }) => type === Resource.Type.JSON
            ? Promise.reject(new SyntaxError("invalid JSON")) : Promise.resolve(new ArrayBuffer(0)),
    }) };
    await loadModels(newFakeScene(), resource, { model: { url: "model.gltf" } }, "models", warning, () => {});
    expect(warning).toHaveBeenCalledWith(
        expect.stringContaining("invalid JSON"), "parse_error", "models.model",
    );
});


test("an unsupported scene version rejects load()", async () => {
    await expect(loadScene({ mapray_scene: "3.0" })).rejects.toThrow(/unsupported mapray_scene version: "3\.0"/);
});

test.each([
    ["an object with a null toString", { toString: null }, "object"],
    ["an array containing the supported version", ["2.0"], "array"],
])("load safely rejects a version represented by %s", async (_description, version, description) => {
    await expect(loadScene({ mapray_scene: version })).rejects.toThrow(
        "unsupported mapray_scene version: " + description,
    );
});

test("invalid scene JSON rejects load() and reports failure", async () => {
    const scene = newFakeScene();
    const resource = new MemoryResource({}, "scene.json");
    resource.loadAsJson = async () => { throw new SyntaxError("invalid JSON"); };
    const onLoad = jest.fn();
    const loader = new SceneLoader(scene, resource, { onLoad });
    await expect(loader.load()).rejects.toThrow("invalid JSON");
    expect(onLoad).toHaveBeenCalledWith(loader, false);
    expect(scene.has_scene_v2).toBe(false);
});


test("unknown sections warn and are ignored while known metadata and schema keys are accepted", async () => {
    const received = [];
    const { scene } = await loadScene(
        { mapray_scene: "2.0", meta: { name: "Scene" }, $schema: "scene-v2.schema.json", $comment: "note", unknown_section: [] },
        { warned: message => received.push(message) },
    );
    expect(scene.has_scene_v2).toBe(true);
    expect(received).toEqual(["unknown section 'unknown_section' is ignored"]);
    expect(warnings.messages()).toEqual([]);
});

test.each([
    ["a meta that is not an object", 5, ["meta must be an object; ignored"]],
    ["an unknown key in meta", { name: "Scene", title: "Title", $comment: "note" }, ["unknown key 'title' in meta is ignored"]],
    ["a meta name and description that are not strings", { name: 1, description: false }, [
        "meta.name must be a string; ignored",
        "meta.description must be a string; ignored",
    ]],
])("%s is warned and the scene still loads", async (_description, meta, expected) => {
    const received = [];
    const { scene } = await loadScene(
        { mapray_scene: "2.0", meta },
        { warned: message => received.push(message) },
    );
    expect(scene.has_scene_v2).toBe(true);
    expect(received).toEqual(expected);
});

test("reserved sections are warned as unknown sections", async () => {
    const received = [];
    await loadScene(
        { mapray_scene: "2.0", includes: [], vector_tiles: [] },
        { warned: message => received.push(message) },
    );
    expect(received).toEqual([
        "unknown section 'includes' is ignored",
        "unknown section 'vector_tiles' is ignored",
    ]);
});

test("without error listeners, scene v2 warnings are printed with the standard prefix", async () => {
    await loadScene({ mapray_scene: "2.0", unknown_section: {} });
    expect(warnings.messages()).toEqual(["mapray: unknown section 'unknown_section' is ignored"]);
});

test("concurrent scene loads keep warnings with their respective handlers", async () => {
    const firstWarnings = [];
    const secondWarnings = [];
    const firstScene = newFakeScene();
    const secondScene = newFakeScene();
    listenSceneWarnings(firstScene.viewer, message => firstWarnings.push(message));
    listenSceneWarnings(secondScene.viewer, message => secondWarnings.push(message));
    const first = new SceneLoader(firstScene, new MemoryResource(
        { "scene.json": { mapray_scene: "2.0", first_unknown: true } },
        "scene.json",
    ));
    const second = new SceneLoader(secondScene, new MemoryResource(
        { "scene.json": { mapray_scene: "2.0", second_unknown: true } },
        "scene.json",
    ));
    await Promise.all([first.load(), second.load()]);
    expect(firstWarnings).toEqual(["unknown section 'first_unknown' is ignored"]);
    expect(secondWarnings).toEqual(["unknown section 'second_unknown' is ignored"]);
    expect(warnings.messages()).toEqual([]);
});

test("a log listener exception does not stop scene loading", async () => {
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    try {
        const { scene } = await loadScene(
            { mapray_scene: "2.0", unknown_section: true },
            { warned: () => { throw new Error("handler failure"); } },
        );
        expect(scene.has_scene_v2).toBe(true);
        expect(error.mock.calls).toEqual([["mapray: a log listener threw an exception", new Error("handler failure")]]);
        expect(warnings.messages()).toEqual([]);
    } finally {
        error.mockRestore();
    }
});

test("parallel builders retain their warning sinks across awaits and after loading", async () => {
    const firstWarnings = [];
    const secondWarnings = [];
    const builders = [];
    let releaseFirst;
    let releaseSecond;
    const firstGate = new Promise(resolve => { releaseFirst = resolve; });
    const secondGate = new Promise(resolve => { releaseSecond = resolve; });
    let bothStarted;
    const started = new Promise(resolve => { bothStarted = resolve; });
    const originalBuild = V2SceneBuilder.prototype.build;
    const warn = (builder, message) => builder.warn(message, "invalid_value", "test");
    // 空の Scene ファイルでは build() の待ち時間を外から制御できないため、builder を包んで await 中の交錯を再現する。
    const build = jest.spyOn(V2SceneBuilder.prototype, "build").mockImplementation(async function () {
        const index = builders.length;
        builders.push(this);
        if (builders.length === 2) bothStarted();
        warn(this, "before await");
        await (index === 0 ? firstGate : secondGate);
        await originalBuild.call(this);
        warn(this, "after await");
    });
    try {
        const first = loadScene({ mapray_scene: "2.0" }, {
            warned: message => firstWarnings.push(message),
        });
        const second = loadScene({ mapray_scene: "2.0" }, {
            warned: message => secondWarnings.push(message),
        });
        await started;
        releaseSecond();
        await second;
        warn(builders[0], "while first waits");
        releaseFirst();
        await first;
        warn(builders[1], "after loading");
        build.mockRestore();
        await loadScene({ mapray_scene: "2.0", unhandled: true });

        expect(firstWarnings).toEqual(["before await", "while first waits", "after await"]);
        expect(secondWarnings).toEqual(["before await", "after await", "after loading"]);
        expect(warnings.messages()).toEqual(["mapray: unknown section 'unhandled' is ignored"]);
    } finally {
        releaseFirst();
        releaseSecond();
        build.mockRestore();
    }
});


test("v1 JSON parse and entity callbacks keep working", async () => {
    const scene = newFakeScene();
    const seen = [];
    const loader = new SceneLoader(scene, new MemoryResource({ "scene.json": { entity_list: [] } }, "scene.json"), {
        onEntity: (_loader, _entity, item) => seen.push(item),
    });
    await loader.load();
    expect(seen).toEqual([]);
    expect(scene.has_scene_v2).toBe(false);
    expect(loader.status).toBe(Loader.Status.LOADED);
});


test("a second v2 scene is rejected after the first has loaded", async () => {
    const scene = newFakeScene();
    await loadScene({ mapray_scene: "2.0" }, { scene });
    const second = new SceneLoader(scene, new MemoryResource({ "scene.json": { mapray_scene: "2.0" } }, "scene.json"));
    await expect(second.load()).rejects.toEqual(
        new Error("a Scene file v2 is already loaded into this viewer"),
    );
    expect(scene.has_scene_v2).toBe(true);
});


test("a second v2 scene is rejected while the first is loading", async () => {
    const scene = newFakeScene();
    const first = new SceneLoader(scene, new MemoryResource({ "scene.json": { mapray_scene: "2.0" } }, "scene.json"));
    const second = new SceneLoader(scene, new MemoryResource({ "scene.json": { mapray_scene: "2.0" } }, "scene.json"));
    const firstLoad = first.load();
    const secondLoad = second.load();
    await expect(secondLoad).rejects.toThrow(/another Scene file v2 is still loading/);
    await firstLoad;
    expect(scene.has_scene_v2).toBe(true);
});

test("a SceneLoader rejects a second load call made before its first microtask", async () => {
    const scene = newFakeScene();
    const loader = new SceneLoader(scene, new MemoryResource({ "scene.json": { mapray_scene: "2.0" } }, "scene.json"));
    const firstLoad = loader.load();
    expect(loader.status).toBe(Loader.Status.LOADING);
    const secondLoad = loader.load();

    await expect(secondLoad).rejects.toThrow("Illegal Status: " + Loader.Status.LOADING);
    await expect(firstLoad).resolves.toBeUndefined();
    expect(scene.has_scene_v2).toBe(true);

    const anotherLoader = new SceneLoader(scene, new MemoryResource({ "scene.json": { mapray_scene: "2.0" } }, "scene.json"));
    await expect(anotherLoader.load()).rejects.toThrow(/a Scene file v2 is already loaded into this viewer/);
    expect(scene.has_scene_v2).toBe(true);
});

test("cancel before the first load microtask prevents the load from starting", async () => {
    const scene = newFakeScene();
    scene.addLoader = jest.fn();
    scene.removeLoader = jest.fn();
    const onLoad = jest.fn();
    const loader = new SceneLoader(
        scene,
        new MemoryResource({ "scene.json": { mapray_scene: "2.0" } }, "scene.json"),
        { onLoad },
    );
    const load = loader.load();
    loader.cancel();

    await expect(load).rejects.toThrow("canceled");
    expect(loader.status).toBe(Loader.Status.CANCELED);
    expect(scene.addLoader).not.toHaveBeenCalled();
    expect(scene.has_scene_v2).toBe(false);
    expect(onLoad).toHaveBeenCalledTimes(1);
    expect(onLoad).toHaveBeenCalledWith(loader, false);
});


test("cancel rejects load() and releases the v2 loading slot", async () => {
    const scene = newFakeScene();
    let loader;
    listenSceneWarnings(scene.viewer, () => loader.cancel());
    loader = new SceneLoader(scene, new MemoryResource({ "scene.json": { mapray_scene: "2.0", unknown: true } }, "scene.json"));
    await expect(loader.load()).rejects.toThrow(/canceled/);
    expect(loader.status).toBe(Loader.Status.CANCELED);
    expect(scene.has_scene_v2).toBe(false);
    await expect(loadScene({ mapray_scene: "2.0" }, { scene })).resolves.toBeDefined();
});

test("cancel during loader finalization does not commit v2 state", async () => {
    const scene = newFakeScene();
    let loader;
    loader = new SceneLoader(scene, new MemoryResource({ "scene.json": { mapray_scene: "2.0" } }, "scene.json"));
    scene.removeLoader = () => loader.cancel();

    await expect(loader.load()).rejects.toThrow("canceled");
    expect(loader.status).toBe(Loader.Status.CANCELED);
    expect(scene.has_scene_v2).toBe(false);

    scene.removeLoader = () => {};
    await expect(loadScene({ mapray_scene: "2.0" }, { scene })).resolves.toBeDefined();
    expect(scene.has_scene_v2).toBe(true);
});
