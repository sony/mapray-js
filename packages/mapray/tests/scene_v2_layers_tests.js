import SceneLoader from "../dist/es/SceneLoader";
import FlatDemProvider from "../dist/es/FlatDemProvider";
import DemLayerCollection from "../dist/es/DemLayerCollection";
import Resource from "../dist/es/Resource";
import AvailabilityTracker from "../dist/es/scenev2/availability";
import { loadScene, newFakeScene, newFakeViewer, MemoryResource, captureWarnings, listenSceneWarnings } from "./helpers/scene_v2";
import { flushMicrotasks } from "./helpers/async";
import { collectLogs } from "./helpers/logs";
import imageInfo from "./scene_v2_layers/image_info.json";

const EPOCH = "2026-06-01T00:00:00Z";
const IMAGE = { type: "image-tiles", url: "https://tiles.example/" };
let warnings;
let savedFetch;
beforeEach(() => {
    warnings = captureWarnings();
    savedFetch = global.fetch;
    global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({}) }));
});
afterEach(() => {
    warnings.restore();
    global.fetch = savedFetch;
});

function sceneWithLayers() {
    const viewer = newFakeViewer();
    viewer.calls.images = [];
    viewer.setImageProvider = jest.fn(async provider => { viewer.calls.images.push(provider); });
    viewer.calls.overlays = [];
    viewer.layers = {
        indexOf: layer => viewer.calls.overlays.indexOf(layer),
        remove: layer => {
            const index = viewer.calls.overlays.indexOf(layer);
            if (index >= 0) viewer.calls.overlays.splice(index, 1);
        },
        add: jest.fn(async provider => {
            const layer = {
                provider, opacity: 1, visibility: true,
                setOpacity: jest.fn(value => { layer.opacity = value; }),
                setVisibility: jest.fn(value => { layer.visibility = value; }),
            };
            viewer.calls.overlays.push(layer);
            return layer;
        }),
    };
    return newFakeScene(viewer);
}

function cloudApi() {
    class DemResource extends Resource {
        async load() { return {}; }
    }
    return {
        getDefaultDemAsResource: jest.fn(() => new DemResource()),
        getDemDatasetAsResource: jest.fn(() => new DemResource()),
    };
}

function createDeferred() {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
}

async function sceneWithDemCollection() {
    const scene = sceneWithLayers();
    scene.viewer.globe = {
        addLayer: jest.fn(async () => {}),
        onChangeDemLayerVisibility: jest.fn(),
        root_flake: { binary_manager: { removeDemBinaryLayerFromList: jest.fn() } },
    };
    scene.viewer.dem_layers = new DemLayerCollection(scene.viewer, {
        base_provider: new FlatDemProvider(), pole_info: {},
    });
    await scene.viewer.dem_layers.init();
    return scene;
}

test.each([
    ["invalid playback update", "playback", clock => clock.update(NaN)],
])("SceneLoader preserves a completed load when %s warnings cancel the loader", async (_label, mode, operation) => {
    const scene = sceneWithLayers();
    const onLoad = jest.fn();
    const warned = jest.fn(() => loader.cancel());
    listenSceneWarnings(scene.viewer, warned);
    const loader = new SceneLoader(scene, new MemoryResource({ "scene.json": {
        mapray_scene: "2.0", global_clock: { mode },
    } }, "scene.json"), { onLoad });
    const pending = loader.load();
    await pending;
    const clock = scene.global_clock;
    expect(warned).not.toHaveBeenCalled();
    expect(onLoad).toHaveBeenCalledTimes(1);
    expect(onLoad).toHaveBeenCalledWith(loader, true);

    expect(() => operation(clock)).not.toThrow();
    expect(() => operation(clock)).not.toThrow();
    // 同じ警告でも操作のたびに届く
    expect(warned).toHaveBeenCalledTimes(2);
    expect(scene.has_scene_v2).toBe(true);
    expect(scene.global_clock).toBe(clock);
    expect(clock.playing).toBe(true);
    expect(() => scene.updateGlobalClock(1)).not.toThrow();
    await expect(pending).resolves.toBeUndefined();
    expect(onLoad).toHaveBeenCalledTimes(1);
});

test.each([
    ["an object with a null toString", { toString: null }],
    ["an array", ["flat"]],
])("SceneLoader warns about malformed layer values containing %s and loads subsequent layers", async (_label, value) => {
    const scene = sceneWithLayers();
    const warned = jest.fn();
    await loadScene({ mapray_scene: "2.0", sources: {
        bad: { type: value }, image: { ...IMAGE, coord_order: value },
    }, terrain: { layers: [
        { type: value }, { type: "flat", id: value }, { type: "flat" },
    ] }, imagery: { layers: [
        { source: value }, { source: "image", id: value }, { source: "image" },
    ] } }, { scene, warned });
    expect(scene.has_scene_v2).toBe(true);
    expect(scene.viewer.calls.demAdd).toHaveLength(1);
    expect(scene.viewer.calls.overlays).toHaveLength(1);
    expect(warned).toHaveBeenCalledTimes(6);
    expect(warned.mock.calls.map(([message]) => message).join("\n")).not.toContain("cannot load");
});

test("SceneLoader diagnoses invalid layer identifiers and load errors without calling conversion methods", async () => {
    const scene = sceneWithLayers();
    const convert = jest.fn(() => { throw new Error("Unexpected conversion"); });
    const value = { toString: convert, toJSON: convert, [Symbol.toPrimitive]: convert };
    const json = { mapray_scene: "2.0", sources: { image: IMAGE },
        terrain: { layers: [{ type: "flat", id: value }, { type: "flat" }] },
        imagery: { base: { source: "image" }, layers: [{ source: "image", id: value }, { source: "image" }] },
    };
    class SceneResource extends Resource {
        async load() { return json; }
    }
    scene.viewer.setImageProvider.mockRejectedValueOnce(value);
    const warned = jest.fn();
    listenSceneWarnings(scene.viewer, warned);
    await new SceneLoader(scene, new SceneResource()).load();
    expect(convert).not.toHaveBeenCalled();
    expect(scene.has_scene_v2).toBe(true);
    expect(scene.viewer.calls.demAdd).toHaveLength(1);
    expect(scene.viewer.calls.overlays).toHaveLength(1);
    expect(warned).toHaveBeenCalledTimes(3);
    expect(warned.mock.calls[1][0]).toBe("cannot load imagery.base: object; ignored");
});

test("SceneLoader preserves existing DEM layers and the original initialization error", async () => {
    const scene = await sceneWithDemCollection();
    const collection = scene.viewer.dem_layers;
    const existing = await collection.add(new FlatDemProvider());
    const add = jest.spyOn(collection, "add");
    class FailingDemResource extends Resource {
        async load() { throw new Error("DEM initialization failed"); }
    }
    const onLoadDem = jest.fn();
    await loadScene({ mapray_scene: "2.0", terrain: { layers: [
        { type: "flat" }, { type: "standard" }, { type: "flat" },
    ] } }, { scene, loaderOptions: {
        cloudApi: { getDefaultDemAsResource: () => new FailingDemResource() }, onLoadDem,
    } });
    expect(add).toHaveBeenCalledTimes(2);
    expect(collection.num_layers).toBe(3);
    expect(collection.indexOf(existing)).toBe(0);
    expect(onLoadDem).toHaveBeenCalledTimes(2);
    expect(warnings.messages()).toEqual(["mapray: cannot load terrain layer: DEM initialization failed; ignored"]);
});

test("SceneLoader does not update a disposed DEM layer at availability boundaries", async () => {
    const scene = await sceneWithDemCollection();
    const onLoadDem = jest.fn();
    await loadScene({ mapray_scene: "2.0", global_clock: { epoch: EPOCH, start: 12 },
        terrain: { layers: [{ type: "flat", availability: {
            start: "2026-06-01T00:00:10Z", end: "2026-06-01T00:00:20Z",
        } }] },
    }, { scene, loaderOptions: { onLoadDem } });
    const layer = onLoadDem.mock.calls[0][1];
    const visibility = jest.spyOn(layer, "visibility", "set");
    scene.viewer.dem_layers.remove(layer);
    expect(scene.viewer.dem_layers.indexOf(layer)).toBe(-1);
    expect(() => scene.global_clock.seek(20)).not.toThrow();
    expect(() => scene.global_clock.seek(12)).not.toThrow();
    expect(visibility).not.toHaveBeenCalled();
});

test.each([
    ["a bounded interval", { start: "2026-06-01T00:00:10Z", end: "2026-06-01T00:00:20Z" }],
    ["an unbounded interval", undefined],
    ["a future interval", { start: "2026-06-01T00:00:30Z" }],
])("SceneLoader releases a removed imagery overlay with %s on clock updates", async (_label, availability) => {
    const scene = sceneWithLayers();
    const add = jest.spyOn(AvailabilityTracker.prototype, "add");
    let tracker;
    try {
        await loadScene({ mapray_scene: "2.0", global_clock: { epoch: EPOCH, start: 12 },
            sources: { image: IMAGE }, imagery: { layers: [{ source: "image", availability }] },
        }, { scene });
        tracker = add.mock.contexts[0];
    } finally {
        add.mockRestore();
    }
    const layer = scene.viewer.calls.overlays[0];
    // 公開 API の表示判定だけでは、非表示レイヤーの強参照が解放されたかを確認できない。
    expect(tracker._items.has(layer)).toBe(true);
    layer.setVisibility.mockClear();
    scene.viewer.layers.remove(layer);
    expect(scene.viewer.layers.indexOf(layer)).toBe(-1);
    scene.global_clock.seek(13);
    expect(tracker._items.has(layer)).toBe(false);
    scene.global_clock.seek(12);
    expect(layer.setVisibility).not.toHaveBeenCalled();
});

test("SceneLoader releases a removed imagery overlay on a paused frame update", async () => {
    const scene = sceneWithLayers();
    const add = jest.spyOn(AvailabilityTracker.prototype, "add");
    let tracker;
    try {
        await loadScene({ mapray_scene: "2.0", global_clock: { epoch: EPOCH, start: 12, autoplay: false },
            sources: { image: IMAGE }, imagery: { layers: [{ source: "image" }] },
        }, { scene });
        tracker = add.mock.contexts[0];
    } finally {
        add.mockRestore();
    }
    const layer = scene.viewer.calls.overlays[0];
    // Public clock state does not expose tracker retention, so inspect the internal registration.
    expect(tracker._items.has(layer)).toBe(true);
    layer.setVisibility.mockClear();
    scene.viewer.layers.remove(layer);
    expect(scene.global_clock.playing).toBe(false);
    scene.updateGlobalClock(1);
    expect(tracker._items.has(layer)).toBe(false);
    expect(layer.setVisibility).not.toHaveBeenCalled();
});

test("SceneLoader stops before adding a DEM layer if canceled during provider initialization", async () => {
    const scene = sceneWithLayers();
    const deferred = createDeferred();
    class PendingDemResource extends Resource {
        load() { return deferred.promise; }
    }
    const onLoadDem = jest.fn();
    const loader = new SceneLoader(scene, new MemoryResource({ "scene.json": {
        mapray_scene: "2.0", terrain: { layers: [{ type: "standard" }, { type: "flat" }] },
    } }, "scene.json"), { onLoadDem, cloudApi: { getDefaultDemAsResource: () => new PendingDemResource() } });
    const pending = loader.load();
    await flushMicrotasks();
    loader.cancel();
    deferred.resolve({});
    await expect(pending).rejects.toThrow("canceled");
    expect(scene.viewer.calls.demAdd).toHaveLength(0);
    expect(onLoadDem).not.toHaveBeenCalled();
});

test.each(["terrain", "imagery base", "imagery overlay"])(
    "SceneLoader does not start loading after source validation cancels %s", async section => {
        const scene = sceneWithLayers();
        const onLoadDem = jest.fn();
        listenSceneWarnings(scene.viewer, () => loader.cancel());
        const loader = new SceneLoader(scene, new MemoryResource({ "scene.json": {
            mapray_scene: "2.0",
            sources: { image: { type: "image-tiles", url: "https://tiles.example/", max_level: 25 } },
            ...(section === "terrain"
                ? { terrain: { layers: [{ type: "standard", source: "image" }] } }
                : { imagery: section === "imagery base"
                    ? { base: { source: "image" } }
                    : { layers: [{ source: "image" }] } }),
        } }, "scene.json"), {
            onLoadDem,
            cloudApi: { getDefaultDemAsResource: () => new URLResource("https://host.example/dem/") },
        });
        await expect(loader.load()).rejects.toThrow("canceled");
        expect(scene.viewer.calls.demAdd).toHaveLength(0);
        expect(scene.viewer.setImageProvider).not.toHaveBeenCalled();
        expect(scene.viewer.layers.add).not.toHaveBeenCalled();
        expect(onLoadDem).not.toHaveBeenCalled();
    },
);

test.each([
    ["unknown sections", { extra: {} }],
    ["reserved sections", { includes: [] }],
    ["clock options", { global_clock: { range: "invalid" } }],
    ["clock constructor validation", { global_clock: { mode: "realtime", autoplay: false } }],
    ["source definitions", { sources: { image: { ...IMAGE, extra: 1 } } }],
    ["source headers", { sources: { image: { ...IMAGE, headers: [] } } }],
    ["source credentials", { sources: { image: { ...IMAGE, credentials: "invalid" } } }],
    ["source attributions", { sources: { image: { ...IMAGE, attributions: [{ display: "" }] } } }],
    ["terrain section keys", { terrain: { extra: 1, layers: [{ type: "flat" }] } }],
    ["terrain layer keys", { terrain: { layers: [{ type: "flat", extra: 1 }] } }],
    ["unused terrain options", { terrain: { layers: [{ type: "flat", source: "unused" }] } }],
    ["terrain identifiers", { terrain: { layers: [{ type: "flat", id: "" }] } }],
    ["imagery section keys", { imagery: { extra: 1, base: { source: "image" } } }],
    ["imagery base keys", { imagery: { base: { source: "image", extra: 1 } } }],
    ["imagery layer keys", { imagery: { layers: [{ source: "image", extra: 1 }] } }],
    ["image format defaults", { sources: { image: { ...IMAGE, format: "" } }, imagery: { base: { source: "image" } } }],
    ["image size defaults", { sources: { image: { ...IMAGE, size: -1 } }, imagery: { layers: [{ source: "image" }] } }],
    ["image coordinate defaults", { sources: { image: { ...IMAGE, coord_order: "invalid" } }, imagery: { base: { source: "image" } } }],
    ["reserved Cloud sources", { sources: { cloud: { type: "mapray-cloud", token: "dummy", url: 12 } },
        terrain: { layers: [{ type: "standard", source: "cloud" }] } }],
])("SceneLoader stops all new work when canceled from warnings about %s", async (_label, section) => {
    const scene = sceneWithLayers();
    const onLoadDem = jest.fn();
    const warned = jest.fn(() => loader.cancel());
    listenSceneWarnings(scene.viewer, warned);
    const loader = new SceneLoader(scene, new MemoryResource({ "scene.json": {
        mapray_scene: "2.0", sources: { image: IMAGE }, ...section,
    } }, "scene.json"), { onLoadDem });
    await expect(loader.load()).rejects.toThrow("canceled");
    expect(warned).toHaveBeenCalledTimes(1);
    expect(global.fetch).not.toHaveBeenCalled();
    expect(scene.viewer.calls.demAdd).toHaveLength(0);
    expect(scene.viewer.setImageProvider).not.toHaveBeenCalled();
    expect(scene.viewer.layers.add).not.toHaveBeenCalled();
    expect(onLoadDem).not.toHaveBeenCalled();
    expect(scene.has_scene_v2).toBe(false);
});

test.each([
    ["opacity", { opacity: 2 }], ["visibility", { visibility: "invalid" }],
    ["availability", { availability: { end: 12 } }],
    ["availability unknown keys", { availability: { extra: 1 } }],
])("SceneLoader stops imagery display changes when canceled from warnings about %s", async (_label, options) => {
    const scene = sceneWithLayers();
    const warned = jest.fn(() => loader.cancel());
    listenSceneWarnings(scene.viewer, warned);
    const loader = new SceneLoader(scene, new MemoryResource({ "scene.json": {
        mapray_scene: "2.0", sources: { image: IMAGE },
        imagery: { layers: [{ source: "image", ...options }, { source: "image" }] },
    } }, "scene.json"));
    await expect(loader.load()).rejects.toThrow("canceled");
    const layer = scene.viewer.calls.overlays[0];
    expect(warned).toHaveBeenCalledTimes(1);
    expect(layer.setVisibility).not.toHaveBeenCalled();
    expect(layer.setOpacity).not.toHaveBeenCalled();
    expect(scene.viewer.layers.add).toHaveBeenCalledTimes(1);
});

test("SceneLoader stops after cancellation from a failed DEM load warning", async () => {
    const scene = sceneWithLayers();
    class FailingResource extends Resource {
        async load() { throw new Error("Failed"); }
    }
    const onLoadDem = jest.fn();
    const warned = jest.fn(() => loader.cancel());
    listenSceneWarnings(scene.viewer, warned);
    const loader = new SceneLoader(scene, new MemoryResource({ "scene.json": {
        mapray_scene: "2.0", terrain: { layers: [{ type: "standard" }, { type: "flat" }] },
    } }, "scene.json"), { onLoadDem,
        cloudApi: { getDefaultDemAsResource: () => new FailingResource() } });
    await expect(loader.load()).rejects.toThrow("canceled");
    expect(warned).toHaveBeenCalledTimes(1);
    expect(scene.viewer.calls.demAdd).toHaveLength(0);
    expect(onLoadDem).not.toHaveBeenCalled();
});

test("SceneLoader loads flat, standard and dataset terrain layers", async () => {
    const api = cloudApi();
    const { viewer } = await loadScene({ mapray_scene: "2.0", terrain: { layers: [
        { type: "flat" }, { type: "standard" }, { type: "dataset", dataset_id: "dem" },
    ] } }, { loaderOptions: { cloudApi: api } });
    expect(viewer.calls.demAdd.map(layer => layer.visibility)).toEqual([true, true, true]);
    expect(api.getDefaultDemAsResource).toHaveBeenCalledTimes(1);
    expect(api.getDemDatasetAsResource).toHaveBeenCalledWith("dem");
});

test("SceneLoader reports a throwing onLoadDem as callback_error and keeps loading", async () => {
    const scene = newFakeScene();
    const received = collectLogs(scene.viewer);
    const onLoadDem = jest.fn(() => { throw new Error("callback failed"); });
    const { viewer } = await loadScene({ mapray_scene: "2.0", terrain: { layers: [{ type: "flat" }, { type: "flat" }] } },
        { scene, loaderOptions: { onLoadDem } });
    expect(onLoadDem).toHaveBeenCalledTimes(2);
    expect(viewer.calls.demAdd).toHaveLength(2);
    expect(scene.has_scene_v2).toBe(true);
    expect(received.map(info => [info.code, info.level, info.feature])).toEqual([
        ["callback_error", "warning", "onLoadDem"],
        ["callback_error", "warning", "onLoadDem"],
    ]);
    expect(received[0].message).toContain("callback failed");
});

test("SceneLoader passes the loader, layer and original definition to onLoadDem", async () => {
    const onLoadDem = jest.fn();
    const definition = { type: "flat", dataset_id: "ignored" };
    const { loader, viewer } = await loadScene({ mapray_scene: "2.0", terrain: { layers: [definition] } },
        { loaderOptions: { onLoadDem } });
    expect(onLoadDem).toHaveBeenCalledTimes(1);
    expect(onLoadDem).toHaveBeenCalledWith(loader, viewer.calls.demAdd[0], definition);
    expect(definition).toEqual({ type: "flat", dataset_id: "ignored" });
});

test.each([
    ["an API key", "dummy", { "x-api-key": "dummy" }],
    ["an access token", "oat.dummy", { Authorization: "Bearer oat.dummy" }],
])("SceneLoader ignores a reserved Cloud declaration containing %s", async (_label, token) => {
    const scene = sceneWithLayers();
    const warned = jest.fn();
    await loadScene({ mapray_scene: "2.0",
        sources: { cloud: { type: "mapray-cloud", url: "https://host.example/cloud", token } },
        terrain: { layers: [{ type: "standard" }, { type: "flat" }] },
    }, { scene, warned });
    expect(global.fetch).not.toHaveBeenCalled();
    expect(scene.viewer.calls.demAdd).toHaveLength(1);
    expect(warned).toHaveBeenCalledTimes(2);
    expect(warned.mock.calls[0][0]).toContain("unknown type \"mapray-cloud\"");
    expect(warned.mock.calls[1][0]).toContain("SceneLoader.Option.cloudApi is required");
});

test("SceneLoader reads Cloud datasets from its option while ignoring JSON connection selection", async () => {
    class ImageResource extends Resource {
        async load() { return imageInfo; }
    }
    const api = cloudApi();
    api.getTilesetDatasetAsResource = jest.fn(() => new ImageResource());
    const scene = sceneWithLayers();
    const warned = jest.fn();
    await loadScene({ mapray_scene: "2.0", sources: {
        cloud: { type: "mapray-cloud", token: "dummy-secret", url: "https://other.example/api?" },
        image: { type: "image-dataset", dataset_id: "tiles", source: "missing" },
    }, terrain: { layers: [
        { type: "dataset", dataset_id: "dem", source: { toString: null } }, { type: "standard" },
    ] }, imagery: { base: { source: "image" }, layers: [{ source: "image" }] } },
    { scene, loaderOptions: { cloudApi: api }, warned });
    expect(api.getDemDatasetAsResource).toHaveBeenCalledWith("dem");
    expect(api.getDefaultDemAsResource).toHaveBeenCalledTimes(1);
    expect(api.getTilesetDatasetAsResource).toHaveBeenCalledTimes(2);
    expect(scene.viewer.calls.demAdd).toHaveLength(2);
    expect(scene.viewer.setImageProvider).toHaveBeenCalledTimes(1);
    expect(scene.viewer.calls.overlays).toHaveLength(1);
    expect(warned.mock.calls.map(([message]) => message)).toEqual([
        "unknown type \"mapray-cloud\" of source 'cloud'; ignored",
        "unknown key 'source' in source 'image' is ignored",
        "unknown key 'source' in terrain layer is ignored",
    ]);
    expect(global.fetch).not.toHaveBeenCalled();
});

test.each(["terrain dataset", "image dataset"])(
    "SceneLoader starts no Cloud requests when cancellation follows an ignored source key on a %s", async kind => {
        const api = cloudApi();
        api.getTilesetDatasetAsResource = jest.fn();
        const scene = sceneWithLayers();
        const definition = kind === "terrain dataset"
            ? { terrain: { layers: [{ type: "dataset", dataset_id: "dem", source: "missing" }] } }
            : { sources: { image: { type: "image-dataset", dataset_id: "tiles", source: "missing" } },
                imagery: { base: { source: "image" } } };
        const warned = jest.fn(() => loader.cancel());
        listenSceneWarnings(scene.viewer, warned);
        const loader = new SceneLoader(scene, new MemoryResource({ "scene.json": {
            mapray_scene: "2.0", ...definition,
        } }, "scene.json"), { cloudApi: api });
        await expect(loader.load()).rejects.toThrow("canceled");
        expect(warned).toHaveBeenCalledTimes(1);
        expect(warned.mock.calls[0][0]).toContain("unknown key 'source'");
        expect(api.getDemDatasetAsResource).not.toHaveBeenCalled();
        expect(api.getTilesetDatasetAsResource).not.toHaveBeenCalled();
        expect(scene.has_scene_v2).toBe(false);
    },
);

test.each(["?token=dummy", "#fragment", "?", "#"])(
    "SceneLoader skips Cloud data for a supplied connection URL containing %s and continues local layers", async suffix => {
        const api = { ...cloudApi(), basePath: "https://host.example/api" + suffix,
            getTilesetDatasetAsResource: jest.fn() };
        const scene = sceneWithLayers();
        const warned = jest.fn();
        await loadScene({ mapray_scene: "2.0", sources: {
            cloudImage: { type: "image-dataset", dataset_id: "tiles" }, image: IMAGE,
        }, terrain: { layers: [{ type: "standard" }, { type: "dataset", dataset_id: "dem" }, { type: "flat" }] },
        imagery: { base: { source: "cloudImage" }, layers: [{ source: "cloudImage" }, { source: "image" }] } },
        { scene, loaderOptions: { cloudApi: api }, warned });
        expect(api.getDefaultDemAsResource).not.toHaveBeenCalled();
        expect(api.getDemDatasetAsResource).not.toHaveBeenCalled();
        expect(api.getTilesetDatasetAsResource).not.toHaveBeenCalled();
        expect(scene.viewer.calls.demAdd).toHaveLength(1);
        expect(scene.viewer.setImageProvider).not.toHaveBeenCalled();
        expect(scene.viewer.calls.overlays).toHaveLength(1);
        // 4 つの要素のそれぞれで同じ警告が届く
        expect(warned.mock.calls).toEqual(Array(4).fill(["cloudApi connection URL must not contain a query or fragment; element not used"]));
        expect(global.fetch).not.toHaveBeenCalled();
    },
);

test("SceneLoader skips Cloud datasets without its option even when JSON declares a connection", async () => {
    const scene = sceneWithLayers();
    const warned = jest.fn();
    await loadScene({ mapray_scene: "2.0", sources: {
        cloud: { type: "mapray-cloud", token: "dummy", url: "https://host.example/api" },
        cloudImage: { type: "image-dataset", dataset_id: "tiles" }, image: IMAGE,
    }, terrain: { layers: [{ type: "standard" }, { type: "dataset", dataset_id: "dem" }, { type: "flat" }] },
    imagery: { base: { source: "cloudImage" }, layers: [{ source: "cloudImage" }, { source: "image" }] } },
    { scene, warned });
    expect(scene.viewer.calls.demAdd).toHaveLength(1);
    expect(scene.viewer.setImageProvider).not.toHaveBeenCalled();
    expect(scene.viewer.calls.overlays).toHaveLength(1);
    // Cloud の宣言の警告と、cloudApi が無いために使えない 4 つの要素それぞれの警告
    expect(warned).toHaveBeenCalledTimes(5);
    expect(global.fetch).not.toHaveBeenCalled();
});

test("SceneLoader warns about terrain keys that are unused for their type", async () => {
    const { viewer } = await loadScene({ mapray_scene: "2.0", terrain: { layers: [
        { type: "flat", source: "unknown", dataset_id: "ignored", visibility: false },
        { type: "standard", dataset_id: "ignored" },
    ] } }, { loaderOptions: { cloudApi: cloudApi() } });
    expect(viewer.calls.demAdd.map(layer => layer.visibility)).toEqual([true, true]);
    expect(warnings.messages()).toHaveLength(4);
});

test("SceneLoader ignores invalid terrain source combinations and loads the remaining layers", async () => {
    const { viewer } = await loadScene({ mapray_scene: "2.0",
        sources: { image: IMAGE, dem: { type: "dem-tiles", url: "https://host.example/dem/" } },
        terrain: { layers: [
            { type: "standard", source: "image" }, { type: "standard", source: "missing" },
            { type: "dataset", source: "dem", dataset_id: "dataset" }, { type: "dataset" },
            { type: "unknown" }, { type: "standard", source: "dem" }, { type: "flat" },
        ] },
    }, { loaderOptions: { cloudApi: cloudApi() } });
    expect(viewer.calls.demAdd).toHaveLength(3);
    expect(warnings.messages()).toHaveLength(5);
});

test("SceneLoader warns about a failed terrain layer and continues with the next layer", async () => {
    const scene = sceneWithLayers();
    const add = scene.viewer.dem_layers.add;
    scene.viewer.dem_layers.add = jest.fn(provider => provider instanceof FlatDemProvider
        ? add(provider) : Promise.reject(new Error("Failed to fetch")));
    await loadScene({ mapray_scene: "2.0", terrain: { layers: [
        { id: "bad", type: "standard" }, { type: "flat" },
    ] } }, { scene, loaderOptions: { cloudApi: cloudApi() } });
    expect(scene.viewer.calls.demAdd).toHaveLength(1);
    expect(warnings.some("cannot load terrain layer 'bad': Failed to fetch; ignored")).toBe(true);
});

test("SceneLoader applies imagery base and overlay options", async () => {
    const scene = sceneWithLayers();
    await loadScene({ mapray_scene: "2.0", sources: { image: IMAGE }, imagery: {
        base: { source: "image" }, layers: [{ source: "image", opacity: 0.65 }, { source: "image", visibility: false }],
    } }, { scene });
    expect(scene.viewer.setImageProvider).toHaveBeenCalledTimes(1);
    expect(scene.viewer.calls.overlays.map(layer => [layer.opacity, layer.visibility])).toEqual([[0.65, true], [1, false]]);
});

test("SceneLoader uses imagery defaults for invalid opacity and visibility", async () => {
    const scene = sceneWithLayers();
    await loadScene({ mapray_scene: "2.0", sources: { image: IMAGE },
        imagery: { layers: [{ source: "image", opacity: "invalid", visibility: 3 }] } }, { scene });
    expect(scene.viewer.calls.overlays.map(layer => [layer.opacity, layer.visibility])).toEqual([[1, true]]);
    expect(warnings.messages()).toHaveLength(2);
});

test.each([
    ["a negative value", -0.2], ["a value above one", 1.2],
    ["an infinite value", Infinity], ["a nonnumeric value", "invalid"],
])("SceneLoader warns and preserves the opacity default for %s", async (_label, opacity) => {
    const scene = sceneWithLayers();
    const warned = jest.fn();
    await loadScene({ mapray_scene: "2.0", sources: { image: IMAGE },
        imagery: { layers: [{ source: "image", opacity }] },
    }, { scene, warned });
    const layer = scene.viewer.calls.overlays[0];
    expect(layer.opacity).toBe(1);
    expect(layer.setOpacity).not.toHaveBeenCalled();
    expect(warned).toHaveBeenCalledWith("imagery layer opacity must be a number between 0 and 1; ignored");
});

test.each([0, 1])("SceneLoader accepts an opacity boundary of %s", async opacity => {
    const scene = sceneWithLayers();
    await loadScene({ mapray_scene: "2.0", sources: { image: IMAGE },
        imagery: { layers: [{ source: "image", opacity }] },
    }, { scene });
    expect(scene.viewer.calls.overlays[0].opacity).toBe(opacity);
    expect(warnings.messages()).toEqual([]);
});

test("SceneLoader preserves DEM callback visibility until the next availability boundary", async () => {
    const scene = sceneWithLayers();
    const onLoadDem = jest.fn((_loader, layer) => { layer.visibility = false; });
    await loadScene({ mapray_scene: "2.0", global_clock: { epoch: EPOCH, start: 12, end: 50 },
        terrain: { layers: [{ type: "flat", availability: {
            start: "2026-06-01T00:00:10Z", end: "2026-06-01T00:00:20Z",
        } }] },
    }, { scene, loaderOptions: { onLoadDem } });
    const layer = scene.viewer.calls.demAdd[0];
    expect(layer.visibility).toBe(false);
    scene.global_clock.seek(15);
    expect(layer.visibility).toBe(false);
    scene.global_clock.seek(20);
    expect(layer.visibility).toBe(false);
    scene.global_clock.seek(12);
    expect(layer.visibility).toBe(true);
    expect(onLoadDem).toHaveBeenCalledTimes(1);
});

test("SceneLoader preserves DEM callback visibility without an availability definition", async () => {
    const { scene, viewer } = await loadScene({ mapray_scene: "2.0", terrain: { layers: [{ type: "flat" }] } },
        { loaderOptions: { onLoadDem: (_loader, layer) => { layer.visibility = false; } } });
    scene.updateGlobalClock(5);
    expect(viewer.calls.demAdd[0].visibility).toBe(false);
});

test.each([
    ["unknown source references", { imagery: { layers: [{ source: "missing" }] } }, "unknown source: missing"],
    ["terrain source combinations", { sources: { dem: { type: "dem-tiles", url: "https://host.example/dem/" } },
        terrain: { layers: [{ type: "standard", source: "missing" }] } }, "unknown source: missing"],
    ["availability bounds", { terrain: { layers: [{ type: "flat", availability: { start: 12 } }] } }, "seconds are not accepted"],
    ["availability keys", { terrain: { layers: [{ type: "flat", availability: { extra: 3 } }] } }, "unknown key 'extra'"],
    ["source declarations", { sources: { image: { ...IMAGE, extra: 3 } } }, "unknown key 'extra'"],
    ["source headers", { sources: { image: { ...IMAGE, headers: { count: 3 } } } }, "header 'count'"],
    ["source attributions", { sources: { image: { ...IMAGE, attributions: [{ display: "" }] } } }, "non-empty string display"],
    ["layer identifiers", { terrain: { layers: [{ type: "flat", id: "$reserved" }] } }, "layer id must be"],
    ["unused terrain keys", { terrain: { layers: [{ type: "flat", source: "missing" }] } }, "not used with type \"flat\""],
])("SceneLoader sends warnings about %s to the owning loader", async (_label, section, message) => {
    const scene = sceneWithLayers();
    const warned = jest.fn();
    await loadScene({ mapray_scene: "2.0", ...section }, { scene, warned });
    expect(warned).toHaveBeenCalledTimes(1);
    expect(warned.mock.calls[0][0]).toContain(message);
    expect(warnings.messages()).toEqual([]);
});

test.each(["base", "overlay"])("SceneLoader handles both initialization rejections for an imagery %s", async kind => {
    const scene = sceneWithLayers();
    const original = new Error("Image initialization failed");
    const load = jest.fn(async () => { throw original; });
    class FailingImageResource extends Resource {
        load() { return load(); }
    }
    const api = { getTilesetDatasetAsResource: jest.fn(() => new FailingImageResource()) };
    const warned = jest.fn();
    const imagery = kind === "base" ? {
        base: { source: "broken" }, layers: [{ source: "image" }],
    } : { layers: [{ id: "broken", source: "broken" }, { source: "image" }] };
    await loadScene({ mapray_scene: "2.0", sources: {
        broken: { type: "image-dataset", dataset_id: "broken" }, image: IMAGE,
    }, imagery }, { scene, loaderOptions: { cloudApi: api }, warned });
    await flushMicrotasks();
    // Jest は未処理の rejection で失敗するため、キャッシュ Promise も含めて検証できる。
    expect(load).toHaveBeenCalledTimes(1);
    expect(api.getTilesetDatasetAsResource).toHaveBeenCalledTimes(1);
    expect(warned).toHaveBeenCalledTimes(1);
    const label = kind === "base" ? "imagery.base" : "imagery layer 'broken'";
    expect(warned.mock.calls[0][0]).toBe("cannot load " + label + ": Image initialization failed; ignored");
    expect(scene.viewer.setImageProvider).not.toHaveBeenCalled();
    expect(scene.viewer.layers.add).toHaveBeenCalledTimes(1);
    expect(scene.viewer.calls.overlays[0].provider.isReady()).toBe(true);
    expect(scene.has_scene_v2).toBe(true);
});

test.each(["base", "overlay"])("SceneLoader does not publish an imagery %s canceled during initialization", async kind => {
    const scene = sceneWithLayers();
    const deferred = createDeferred();
    const load = jest.fn(() => deferred.promise);
    class PendingImageResource extends Resource {
        load() { return load(); }
    }
    const imagery = kind === "base" ? { base: { source: "image" } } : { layers: [{ source: "image" }] };
    const loader = new SceneLoader(scene, new MemoryResource({ "scene.json": {
        mapray_scene: "2.0", sources: { image: { type: "image-dataset", dataset_id: "pending" } }, imagery,
    } }, "scene.json"), { cloudApi: { getTilesetDatasetAsResource: () => new PendingImageResource() } });
    const pending = loader.load();
    await flushMicrotasks();
    expect(load).toHaveBeenCalledTimes(1);
    loader.cancel();
    deferred.resolve({});
    await expect(pending).rejects.toThrow("canceled");
    expect(scene.viewer.setImageProvider).not.toHaveBeenCalled();
    expect(scene.viewer.layers.add).not.toHaveBeenCalled();
    expect(scene.has_scene_v2).toBe(false);
});

test("SceneLoader skips failed imagery base and overlay loads without skipping subsequent overlays", async () => {
    const scene = sceneWithLayers();
    scene.viewer.setImageProvider.mockRejectedValueOnce(new Error("Base failed"));
    scene.viewer.layers.add.mockRejectedValueOnce(new Error("Overlay failed"));
    await loadScene({ mapray_scene: "2.0", sources: { image: IMAGE }, imagery: {
        base: { source: "image" }, layers: [{ id: "bad", source: "image" }, { source: "image" }],
    } }, { scene });
    expect(scene.viewer.calls.overlays).toHaveLength(1);
    expect(warnings.some("cannot load imagery.base: Base failed; ignored")).toBe(true);
    expect(warnings.some("cannot load imagery layer 'bad': Overlay failed; ignored")).toBe(true);
});

test("SceneLoader skips opaque source URIs without rejecting the scene load", async () => {
    const scene = sceneWithLayers();
    const warned = jest.fn();
    await loadScene({ mapray_scene: "2.0", sources: {
        badImage: { ...IMAGE, url: "foo:" }, badDem: { type: "dem-tiles", url: "foo:" }, image: IMAGE,
    }, terrain: { layers: [{ type: "standard", source: "badDem" }, { type: "flat" }] },
    imagery: { base: { source: "badImage" }, layers: [{ source: "badImage" }, { source: "image" }] },
    }, { scene, warned });
    expect(scene.has_scene_v2).toBe(true);
    expect(scene.viewer.calls.demAdd).toHaveLength(1);
    expect(scene.viewer.calls.overlays).toHaveLength(1);
    expect(scene.viewer.setImageProvider).not.toHaveBeenCalled();
    // badImage を参照する 2 か所からそれぞれ同じ警告が届く
    expect(warned.mock.calls).toEqual([
        ["cannot resolve the url of \"dem-tiles\" source 'badDem' against the Scene file; source not used"],
        ["cannot resolve the url of \"image-tiles\" source 'badImage' against the Scene file; source not used"],
        ["cannot resolve the url of \"image-tiles\" source 'badImage' against the Scene file; source not used"],
    ]);
    expect(warnings.messages()).toEqual([]);
});

test("SceneLoader isolates synchronous provider construction failures to their layers", async () => {
    const scene = sceneWithLayers();
    const api = cloudApi();
    api.getDefaultDemAsResource.mockImplementation(() => { throw new Error("DEM construction failed"); });
    api.getTilesetDatasetAsResource = jest.fn(() => { throw new Error("Image construction failed"); });
    const warned = jest.fn();
    await loadScene({ mapray_scene: "2.0", sources: {
        broken: { type: "image-dataset", dataset_id: "broken" }, image: IMAGE,
    }, terrain: { layers: [{ type: "standard" }, { type: "flat" }] },
    imagery: { base: { source: "broken" }, layers: [{ source: "broken" }, { source: "image" }] },
    }, { scene, loaderOptions: { cloudApi: api }, warned });
    expect(scene.has_scene_v2).toBe(true);
    expect(scene.viewer.calls.demAdd).toHaveLength(1);
    expect(scene.viewer.calls.overlays).toHaveLength(1);
    expect(warned.mock.calls.map(([message]) => message)).toEqual([
        "cannot load terrain layer: DEM construction failed; ignored",
        "cannot load imagery.base: Image construction failed; ignored",
        "cannot load imagery layer: Image construction failed; ignored",
    ]);
});

test("SceneLoader ignores excessive image zoom levels and loads the next overlay", async () => {
    const scene = sceneWithLayers();
    const warned = jest.fn();
    await loadScene({ mapray_scene: "2.0", sources: {
        excessive: { ...IMAGE, max_level: 1000000000 }, image: IMAGE,
    }, imagery: { layers: [{ source: "excessive" }, { source: "image" }] } },
    { scene, warned });
    expect(scene.viewer.calls.overlays).toHaveLength(1);
    expect(warned).toHaveBeenCalledWith("image-tiles source 'excessive' max_level must not exceed 24; source not used");
});
test.each(["terrain", "imagery"])("SceneLoader lets the last duplicate %s layer identifier win", async kind => {
    const scene = sceneWithLayers();
    const definition = kind === "terrain" ? { type: "flat" } : { source: "image" };
    await loadScene({ mapray_scene: "2.0", sources: { image: IMAGE }, [kind]: { layers: [
        { ...definition, id: "duplicate" }, { ...definition, id: "duplicate" }, definition,
    ] } }, { scene });
    const loaded = kind === "terrain" ? scene.viewer.calls.demAdd : scene.viewer.calls.overlays;
    expect(loaded).toHaveLength(2);
    expect(warnings.some("duplicate " + kind + " layer id 'duplicate'")).toBe(true);
});

test.each(["terrain", "imagery"])("SceneLoader ignores invalid identifiers on %s layers", async kind => {
    const scene = sceneWithLayers();
    const definition = kind === "terrain" ? { type: "flat" } : { source: "image" };
    await loadScene({ mapray_scene: "2.0", sources: { image: IMAGE }, [kind]: { layers: [
        ...["", "@reserved", "$reserved", "a/b", "a#b", 3].map(id => ({ ...definition, id })), definition,
    ] } }, { scene });
    expect(kind === "terrain" ? scene.viewer.calls.demAdd : scene.viewer.calls.overlays).toHaveLength(1);
    expect(warnings.messages()).toHaveLength(6);
});

test.each(["terrain", "imagery"])("SceneLoader switches %s layer availability at both boundaries and on backward seeks", async kind => {
    const scene = sceneWithLayers();
    const definition = kind === "terrain" ? { type: "flat" } : { source: "image" };
    await loadScene({ mapray_scene: "2.0", sources: { image: IMAGE },
        global_clock: { epoch: EPOCH, start: 5, end: 50, autoplay: false },
        [kind]: { layers: [{ ...definition, availability: {
            start: "2026-06-01T00:00:10Z", end: "2026-06-01T00:00:20Z",
        } }] },
    }, { scene });
    const layer = kind === "terrain" ? scene.viewer.calls.demAdd[0] : scene.viewer.calls.overlays[0];
    expect(layer.visibility).toBe(false);
    scene.global_clock.seek(10);
    expect(layer.visibility).toBe(true);
    scene.global_clock.seek(20);
    expect(layer.visibility).toBe(false);
    scene.global_clock.seek(12);
    expect(layer.visibility).toBe(true);
});

test("SceneLoader respects explicit imagery invisibility inside the availability interval", async () => {
    const scene = sceneWithLayers();
    await loadScene({ mapray_scene: "2.0", sources: { image: IMAGE }, global_clock: { epoch: EPOCH, start: 5 },
        imagery: { layers: [{ source: "image", visibility: false, availability: { start: "2026-06-01T00:00:10Z" } }] },
    }, { scene });
    scene.global_clock.seek(12);
    expect(scene.viewer.calls.overlays[0].visibility).toBe(false);
});

test("SceneLoader evaluates availability at the configured initial clock time", async () => {
    const { viewer } = await loadScene({ mapray_scene: "2.0", global_clock: { epoch: EPOCH, start: 12 },
        terrain: { layers: [{ type: "flat", availability: { start: "2026-06-01T00:00:10Z" } }] },
    });
    expect(viewer.calls.demAdd[0].visibility).toBe(true);
});

test("SceneLoader advances layer availability through the per-frame Scene clock update", async () => {
    const { scene, viewer } = await loadScene({ mapray_scene: "2.0", global_clock: { epoch: EPOCH, start: 5 },
        terrain: { layers: [{ type: "flat", availability: { start: "2026-06-01T00:00:10Z" } }] },
    });
    expect(viewer.calls.demAdd[0].visibility).toBe(false);
    scene.updateGlobalClock(5);
    expect(viewer.calls.demAdd[0].visibility).toBe(true);
});

test("SceneLoader evaluates layer availability on a realtime clock", async () => {
    const now = jest.spyOn(Date, "now").mockReturnValue(Date.parse("2026-06-01T00:00:12Z"));
    try {
        const { scene, viewer } = await loadScene({ mapray_scene: "2.0", global_clock: { mode: "realtime" },
            terrain: { layers: [{ type: "flat", availability: { end: "2026-06-01T00:00:20Z" } }] },
        });
        expect(viewer.calls.demAdd[0].visibility).toBe(true);
        now.mockReturnValue(Date.parse("2026-06-01T00:00:20Z"));
        scene.updateGlobalClock(1);
        expect(viewer.calls.demAdd[0].visibility).toBe(false);
    } finally { now.mockRestore(); }
});

test.each([
    ["terrain", "start", false, true], ["terrain", "end", true, false],
    ["imagery", "start", false, true], ["imagery", "end", true, false],
])("SceneLoader evaluates %s at the current realtime after loading across its %s boundary",
    async (kind, boundary, before, after) => {
        const now = jest.spyOn(Date, "now").mockReturnValue(Date.parse("2026-06-01T00:00:12Z"));
        try {
            const scene = sceneWithLayers();
            const deferred = createDeferred();
            const callbackVisibility = jest.fn();
            const onLoadDem = jest.fn((_loader, layer) => callbackVisibility(layer.visibility));
            const availability = { [boundary]: "2026-06-01T00:00:20Z" };
            const definition = { mapray_scene: "2.0", global_clock: { mode: "realtime" }, sources: { image: IMAGE } };
            if (kind === "terrain") {
                scene.viewer.dem_layers.add = jest.fn(() => deferred.promise);
                definition.terrain = { layers: [{ type: "flat", availability }] };
            } else {
                scene.viewer.layers.add.mockImplementationOnce(() => deferred.promise);
                definition.imagery = { layers: [{ source: "image", availability }] };
            }
            const pending = loadScene(definition, { scene, loaderOptions: { onLoadDem } });
            await flushMicrotasks();
            expect(scene.has_scene_v2).toBe(false);
            const layer = { visibility: before };
            layer.setVisibility = jest.fn(value => { layer.visibility = value; });
            now.mockReturnValue(Date.parse("2026-06-01T00:00:20Z"));
            if (kind === "terrain") scene.viewer.calls.demAdd.push(layer);
            else scene.viewer.calls.overlays.push(layer);
            deferred.resolve(layer);
            await pending;
            expect(layer.visibility).toBe(after);
            expect(scene.global_clock.date.toISOString()).toBe("2026-06-01T00:00:20.000Z");
            if (kind === "terrain") {
                expect(onLoadDem).toHaveBeenCalledTimes(1);
                expect(callbackVisibility).toHaveBeenCalledWith(after);
            }
        } finally { now.mockRestore(); }
    },
);

test.each(["a successful load", "a failed load"])(
    "SceneLoader updates existing realtime layers after %s of the imagery base", async outcome => {
        const now = jest.spyOn(Date, "now").mockReturnValue(Date.parse("2026-06-01T00:00:12Z"));
        try {
            const scene = sceneWithLayers();
            const deferred = createDeferred();
            scene.viewer.setImageProvider.mockImplementationOnce(() => deferred.promise);
            const pending = loadScene({ mapray_scene: "2.0", global_clock: { mode: "realtime" },
                sources: { image: IMAGE },
                terrain: { layers: [{ type: "flat", availability: { end: "2026-06-01T00:00:20Z" } }] },
                imagery: { base: { source: "image" } },
            }, { scene });
            await flushMicrotasks();
            expect(scene.viewer.calls.demAdd[0].visibility).toBe(true);
            now.mockReturnValue(Date.parse("2026-06-01T00:00:20Z"));
            if (outcome === "a successful load") deferred.resolve();
            else deferred.reject(new Error("Failed"));
            await pending;
            expect(scene.viewer.calls.demAdd[0].visibility).toBe(false);
            expect(scene.global_clock.date.toISOString()).toBe("2026-06-01T00:00:20.000Z");
        } finally { now.mockRestore(); }
    },
);

test("SceneLoader synchronizes realtime availability before completing the build", async () => {
    const now = jest.spyOn(Date, "now").mockReturnValue(Date.parse("2026-06-01T00:00:12Z"));
    try {
        const onLoadDem = jest.fn((_loader, layer) => {
            expect(layer.visibility).toBe(true);
            now.mockReturnValue(Date.parse("2026-06-01T00:00:20Z"));
        });
        const { viewer, scene } = await loadScene({ mapray_scene: "2.0", global_clock: { mode: "realtime" },
            terrain: { layers: [{ type: "flat", availability: { end: "2026-06-01T00:00:20Z" } }] },
        }, { loaderOptions: { onLoadDem } });
        expect(onLoadDem).toHaveBeenCalledTimes(1);
        expect(viewer.calls.demAdd[0].visibility).toBe(false);
        expect(scene.global_clock.date.toISOString()).toBe("2026-06-01T00:00:20.000Z");
    } finally { now.mockRestore(); }
});

test("SceneLoader routes asynchronous layer warnings to the supplied warning handler", async () => {
    const warned = jest.fn();
    const scene = sceneWithLayers();
    scene.viewer.layers.add.mockRejectedValueOnce(new Error("Failed"));
    await loadScene({ mapray_scene: "2.0", sources: { image: IMAGE },
        imagery: { layers: [{ source: "image" }, { source: "image", visibility: "invalid" }] },
    }, { scene, warned });
    expect(warned).toHaveBeenCalledTimes(2);
    expect(warnings.messages()).toEqual([]);
});

test("SceneLoader keeps concurrent layer warnings isolated between loaders", async () => {
    const blocked = sceneWithLayers();
    const deferred = createDeferred();
    blocked.viewer.layers.add.mockImplementationOnce(() => deferred.promise);
    const first = jest.fn();
    const second = jest.fn();
    const files = { "scene.json": { mapray_scene: "2.0", sources: { image: IMAGE },
        imagery: { layers: [{ source: "image" }] } } };
    listenSceneWarnings(blocked.viewer, first);
    const pending = new SceneLoader(blocked, new MemoryResource(files, "scene.json")).load();
    await flushMicrotasks();
    await loadScene({ mapray_scene: "2.0", terrain: { layers: [{ type: "flat", extra: 3 }] } },
        { warned: second });
    deferred.reject(new Error("Failed"));
    await pending;
    expect(first.mock.calls.map(([message]) => message)).toEqual(["cannot load imagery layer: Failed; ignored"]);
    expect(second).toHaveBeenCalledTimes(1);
    expect(warnings.messages()).toEqual([]);
});

test("SceneLoader rejects cancellation during a terrain load without calling onLoadDem", async () => {
    const scene = sceneWithLayers();
    const deferred = createDeferred();
    scene.viewer.dem_layers.add = jest.fn(() => deferred.promise);
    const onLoadDem = jest.fn();
    const loader = new SceneLoader(scene, new MemoryResource({ "scene.json": {
        mapray_scene: "2.0", terrain: { layers: [{ type: "flat" }, { type: "flat" }] },
    } }, "scene.json"), { onLoadDem });
    const pending = loader.load();
    await flushMicrotasks();
    loader.cancel();
    deferred.resolve({ visibility: true });
    await expect(pending).rejects.toThrow("canceled");
    expect(onLoadDem).not.toHaveBeenCalled();
    expect(scene.viewer.dem_layers.add).toHaveBeenCalledTimes(1);
    expect(scene.has_scene_v2).toBe(false);
});

test.each(["terrain", "imagery"])(
    "SceneLoader stops after cancellation in an availability warning for %s", async kind => {
        const scene = sceneWithLayers();
        const onLoadDem = jest.fn();
        const definition = { mapray_scene: "2.0", sources: { image: IMAGE } };
        if (kind === "terrain") {
            definition.terrain = { layers: [
                { type: "flat", availability: { start: 12 } }, { type: "flat" },
            ] };
        } else {
            definition.imagery = { layers: [
                { source: "image", availability: { start: 12 } }, { source: "image" },
            ] };
        }
        const warned = jest.fn(() => loader.cancel());
        listenSceneWarnings(scene.viewer, warned);
        const loader = new SceneLoader(scene, new MemoryResource({ "scene.json": definition }, "scene.json"),
            { onLoadDem });
        await expect(loader.load()).rejects.toThrow("canceled");
        expect(warned).toHaveBeenCalledTimes(1);
        expect(warned.mock.calls[0][0]).toContain("availability");
        expect(onLoadDem).not.toHaveBeenCalled();
        expect(scene.has_scene_v2).toBe(false);
        if (kind === "terrain") {
            expect(scene.viewer.calls.demAdd).toHaveLength(1);
            expect(scene.viewer.calls.demAdd[0].visibility).toBe(true);
        } else {
            expect(scene.viewer.layers.add).toHaveBeenCalledTimes(1);
            expect(scene.viewer.calls.overlays[0].setVisibility).not.toHaveBeenCalled();
        }
    },
);

test("SceneLoader rejects cancellation during an imagery failure without attempting subsequent overlays", async () => {
    const scene = sceneWithLayers();
    const deferred = createDeferred();
    scene.viewer.layers.add.mockImplementationOnce(() => deferred.promise);
    const loader = new SceneLoader(scene, new MemoryResource({ "scene.json": {
        mapray_scene: "2.0", sources: { image: IMAGE },
        imagery: { layers: [{ source: "image" }, { source: "image" }] },
    } }, "scene.json"));
    const pending = loader.load();
    await flushMicrotasks();
    loader.cancel();
    deferred.reject(new Error("Failed"));
    await expect(pending).rejects.toThrow("canceled");
    expect(scene.viewer.layers.add).toHaveBeenCalledTimes(1);
    expect(scene.has_scene_v2).toBe(false);
    expect(warnings.messages()).toEqual([]);
});

test("SceneLoader accepts all implemented sections without warnings", async () => {
    const camera = {
        setCameraPosition() {},
        setLookAtPosition() {},
        setCameraParameter() {},
        getCameraParameter() { return { near: 1, far: 1000 }; },
    };
    await loadScene({ mapray_scene: "2.0", viewer: {}, environment: {}, camera: {}, models: {}, entities: [], animations: [], data: [] },
        { loaderOptions: { camera } });
    expect(warnings.messages()).toEqual([]);
});

test.each([
    ["a malformed terrain section", { terrain: [] }, "terrain must be an object"],
    ["malformed terrain layers", { terrain: { layers: [null] } }, "terrain layer must be an object"],
    ["a malformed imagery section", { imagery: [] }, "imagery must be an object"],
    ["a malformed imagery base", { imagery: { base: {} } }, "imagery.base requires 'source'"],
    ["malformed imagery layers", { imagery: { layers: {} } }, "imagery.layers must be an array"],
    ["an unsupported imagery layer", { imagery: { layers: [{ type: "time-series", frames: [] }] } }, "imagery layer requires 'source'"],
])("SceneLoader warns and continues for %s", async (_label, section, expected) => {
    const scene = sceneWithLayers();
    await loadScene({ mapray_scene: "2.0", ...section }, { scene });
    expect(warnings.some(expected)).toBe(true);
    expect(scene.has_scene_v2).toBe(true);
});
