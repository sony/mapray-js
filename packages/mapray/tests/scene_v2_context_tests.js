import SceneLoader from "../dist/es/SceneLoader";
import Loader from "../dist/es/Loader";
import PointCloud from "../dist/es/PointCloud";
import PointCloudCollection from "../dist/es/PointCloudCollection";
import StandardPointCloudProvider from "../dist/es/StandardPointCloudProvider";
import { cloudDatasetPresence } from "../dist/es/scenev2/context";
import SourceFactory from "../dist/es/scenev2/SourceFactory";
import { loadScene, newFakeScene, MemoryResource, captureWarnings, listenSceneWarnings } from "./helpers/scene_v2";
import { createDeferred, flushMicrotasks } from "./helpers/async";
import { collectLogs } from "./helpers/logs";

// 点群の初期化とコレクションの足し外しが対象。WebGL material は生成しない。
jest.mock("../dist/es/PointCloudMaterial", () => jest.fn().mockImplementation(() => ({})));

const EPOCH = "2026-09-25T09:00:00Z";
const at = seconds => new Date(Date.parse(EPOCH) + seconds * 1000).toISOString();
const api = () => ({
    getPointCloudDatasetAsResource: id => new MemoryResource({}, id),
    getB3dDatasetAsResource: id => new MemoryResource({}, id),
});
function setup() {
    const scene = newFakeScene();
    const clouds = [];
    const b3ds = [];
    const create = () => ({ visibility: true, setVisibility: jest.fn(function (value) { this.visibility = value; }) });
    scene.viewer.point_cloud_collection = {
        get length() { return clouds.length; }, get: i => clouds[i],
        add: jest.fn(async () => { const pc = create(); clouds.push(pc); return pc; }),
        remove: jest.fn(pc => { clouds.splice(clouds.indexOf(pc), 1); }),
    };
    scene.viewer.b3d_collection = {
        createScene: jest.fn(() => { const b3d = create(); b3ds.push(b3d); return b3d; }),
        removeScene: jest.fn(b3d => { b3ds.splice(b3ds.indexOf(b3d), 1); }),
        getIterator: () => {
            let index = 0;
            return { get value() { return b3ds[index] ?? null; }, next() { ++index; } };
        },
    };
    return { scene, clouds, b3ds };
}
let warnings;
beforeEach(() => { warnings = captureWarnings(); });
afterEach(() => { warnings.restore(); jest.restoreAllMocks(); });

test.each([["point_cloud"], { toString: null }, {}, null, 3].map(type => [type]))(
    "invalid entity type %j is skipped without blocking later cloud and ordinary entities",
    async type => {
        const { scene, clouds, b3ds } = setup();
        const warned = jest.fn();
        await loadScene({ mapray_scene: "2.0", entities: [
            { type, dataset_id: "dataset" },
            { type: "point_cloud", dataset_id: "valid-cloud" },
            { id: "route", type: "marker_line", points: [139.71, 35.62, 13, 139.83, 35.74, 27] },
        ] }, { scene, loaderOptions: { cloudApi: api() }, warned });
        await flushMicrotasks();
        expect(warned).toHaveBeenCalledTimes(1);
        expect(warned).toHaveBeenCalledWith("entity type must be a string; entity ignored");
        expect(clouds).toHaveLength(1);
        expect(b3ds).toHaveLength(0);
        expect(scene.entities).toEqual([scene.getEntityById("route")]);
    },
);

test.each([["point_cloud"], { toString: null }].map(type => [type]))("cloudDatasetPresence rejects non-string type %j before requesting a dataset", type => {
    const cloudApi = api();
    const request = jest.spyOn(cloudApi, "getPointCloudDatasetAsResource");
    const ctx = { scene: newFakeScene(), warn: jest.fn(), isCanceled: () => false, cloudApi };
    expect(cloudDatasetPresence(ctx, { type, dataset_id: "dataset" })).toBeNull();
    expect(request).not.toHaveBeenCalled();
    expect(ctx.warn).toHaveBeenCalledTimes(1);
});

test.each(["point_cloud", "b3d_tile"])("%s is created and removed on availability transitions", async type => {
    const { scene, clouds, b3ds } = setup();
    const onLoad = jest.fn();
    const item = { id: "scan", type, dataset_id: "dataset", visibility: false, availability: { start: at(10), end: at(20) } };
    const { loader } = await loadScene({ mapray_scene: "2.0", global_clock: { epoch: EPOCH, end: 100, autoplay: false }, entities: [item] },
        { scene, loaderOptions: { cloudApi: api(), onLoadPointCloud: onLoad, onLoadB3dScene: onLoad } });
    const items = type === "point_cloud" ? clouds : b3ds;
    expect(items).toHaveLength(0);
    scene.global_clock.seek(10);
    await flushMicrotasks();
    expect(items).toHaveLength(1);
    expect(items[0].visibility).toBe(false);
    expect(onLoad).toHaveBeenCalledTimes(1);
    expect(onLoad).toHaveBeenCalledWith(loader, items[0], item);
    expect(scene.getEntityById("scan")).toBeNull();
    items[0].setVisibility(true);
    scene.global_clock.seek(20);
    expect(items).toHaveLength(0);
    scene.global_clock.seek(15);
    await flushMicrotasks();
    expect(items).toHaveLength(1);
    expect(items[0].visibility).toBe(false);
    expect(onLoad).toHaveBeenCalledTimes(2);
    expect(warnings.messages()).toEqual([]);
});

test.each(["point_cloud", "b3d_tile"])("%s defaults invalid visibility to true", async type => {
    const { scene, clouds, b3ds } = setup();
    await loadScene({ mapray_scene: "2.0", entities: [{ type, dataset_id: "dataset", visibility: "hidden" }] },
        { scene, loaderOptions: { cloudApi: api() } });
    await flushMicrotasks();
    expect((type === "point_cloud" ? clouds : b3ds)[0].visibility).toBe(true);
    expect(warnings.some("must be a boolean")).toBe(true);
});

test.each(["point_cloud", "b3d_tile"])("%s removed by the application is not accessed or recreated", async type => {
    const { scene, clouds, b3ds } = setup();
    await loadScene({ mapray_scene: "2.0", global_clock: { epoch: EPOCH, end: 100, autoplay: false },
        entities: [{ type, dataset_id: "dataset", availability: { end: at(20) } }] }, { scene, loaderOptions: { cloudApi: api() } });
    await flushMicrotasks();
    const collection = type === "point_cloud" ? scene.viewer.point_cloud_collection : scene.viewer.b3d_collection;
    const remove = type === "point_cloud" ? collection.remove : collection.removeScene;
    remove((type === "point_cloud" ? clouds : b3ds)[0]);
    scene.global_clock.seek(25);
    scene.global_clock.seek(15);
    await flushMicrotasks();
    expect(type === "point_cloud" ? clouds : b3ds).toHaveLength(0);
    expect(remove).toHaveBeenCalledTimes(1);
});

test("a point cloud finishing outside availability is removed without being left in the collection", async () => {
    const { scene, clouds } = setup();
    const deferred = createDeferred();
    const pc = { setVisibility: jest.fn() };
    scene.viewer.point_cloud_collection.add = jest.fn(() => { clouds.push(pc); return deferred.promise; });
    const { scene: loaded } = await loadScene({ mapray_scene: "2.0", global_clock: { epoch: EPOCH, end: 100, autoplay: false },
        entities: [{ type: "point_cloud", dataset_id: "dataset", availability: { end: at(20) } }] },
        { scene, loaderOptions: { cloudApi: api() } });
    loaded.global_clock.seek(25);
    deferred.resolve(pc);
    await flushMicrotasks();
    expect(clouds).toEqual([]);
    expect(scene.viewer.point_cloud_collection.remove).toHaveBeenCalledTimes(1);
});

test("point clouds removed before initialization completes do not receive visibility or callbacks", async () => {
    const { scene, clouds } = setup();
    const deferred = createDeferred();
    const pc = { setVisibility: jest.fn() };
    scene.viewer.point_cloud_collection.add = jest.fn(() => deferred.promise);
    const onLoadPointCloud = jest.fn();
    await loadScene({ mapray_scene: "2.0", entities: [{ type: "point_cloud", dataset_id: "dataset" }] },
        { scene, loaderOptions: { cloudApi: api(), onLoadPointCloud } });
    deferred.resolve(pc);
    await flushMicrotasks();
    expect(clouds).toEqual([]);
    expect(pc.setVisibility).not.toHaveBeenCalled();
    expect(onLoadPointCloud).not.toHaveBeenCalled();
});

test("a throwing callback does not leave a late point cloud outside its availability", async () => {
    const { scene, clouds } = setup();
    const deferred = createDeferred();
    const pc = { setVisibility: jest.fn() };
    const warned = jest.fn();
    scene.viewer.point_cloud_collection.add = jest.fn(() => { clouds.push(pc); return deferred.promise; });
    await loadScene({ mapray_scene: "2.0", global_clock: { epoch: EPOCH, end: 100, autoplay: false },
        entities: [{ type: "point_cloud", dataset_id: "dataset", availability: { end: at(20) } }] },
        { scene, loaderOptions: { cloudApi: api(), onLoadPointCloud: () => { throw new Error("callback failed"); } }, warned });
    scene.global_clock.seek(25);
    deferred.resolve(pc);
    await flushMicrotasks();
    expect(clouds).toEqual([]);
    expect(warned).toHaveBeenCalledWith("cannot apply pointcloud 'dataset': callback failed");
});

test("a throwing onLoadB3dScene after loading is warned and later entities are still shown", async () => {
    const { scene, b3ds } = setup();
    const warned = jest.fn();
    await loadScene({ mapray_scene: "2.0", global_clock: { epoch: EPOCH, end: 100, autoplay: false }, entities: [
        { type: "b3d_tile", dataset_id: "dataset", availability: { start: at(10) } },
        { id: "route", type: "marker_line", points: [139.71, 35.62, 13, 139.83, 35.74, 27], availability: { start: at(10) } },
    ] }, { scene, loaderOptions: { cloudApi: api(), onLoadB3dScene: () => { throw new Error("callback failed"); } }, warned });
    expect(() => scene.global_clock.seek(15)).not.toThrow();
    expect(scene.global_clock.time).toBe(15);
    expect(b3ds).toHaveLength(1);
    expect(scene.entities).toEqual([scene.getEntityById("route")]);
    expect(warned).toHaveBeenCalledTimes(1);
    expect(warned).toHaveBeenCalledWith("cannot apply b3d_tile 'dataset': callback failed");
});

test("throwing onLoadPointCloud and onLoadB3dScene are reported as callback_error with the callback name", async () => {
    const { scene } = setup();
    const received = collectLogs(scene.viewer);
    const fail = () => { throw new Error("callback failed"); };
    await loadScene({ mapray_scene: "2.0", entities: [
        { type: "point_cloud", dataset_id: "cloud" },
        { type: "b3d_tile", dataset_id: "tile" },
    ] }, { scene, loaderOptions: { cloudApi: api(), onLoadPointCloud: fail, onLoadB3dScene: fail } });
    await flushMicrotasks();
    expect(received.map(info => [info.code, info.feature]).sort()).toEqual([
        ["callback_error", "onLoadB3dScene"],
        ["callback_error", "onLoadPointCloud"],
    ]);
    expect(received.every(info => info.message.includes("callback failed"))).toBe(true);
});

test("failed point cloud loads use the scene warning sink after load has completed", async () => {
    const { scene } = setup();
    const deferred = createDeferred();
    scene.viewer.point_cloud_collection.add = jest.fn(() => deferred.promise);
    const warned = jest.fn();
    await loadScene({ mapray_scene: "2.0", entities: [{ type: "point_cloud", dataset_id: "dataset" }] },
        { scene, loaderOptions: { cloudApi: api() }, warned });
    deferred.reject(new Error("request failed"));
    await flushMicrotasks();
    expect(warned).toHaveBeenCalledWith("failed to load pointcloud 'dataset': request failed");
    expect(warnings.messages()).toEqual([]);
});

test.each([false, true])("failed point cloud initialization removes only its inserted item when already removed is %s", async removed => {
    const scene = newFakeScene();
    const collection = new PointCloudCollection(scene);
    scene.viewer.point_cloud_collection = collection;
    const deferred = createDeferred();
    const init = jest.spyOn(PointCloud.prototype, "init").mockImplementationOnce(() => deferred.promise).mockResolvedValue();
    const destroy = jest.spyOn(PointCloud.prototype, "destroy").mockResolvedValue();
    const warn = jest.fn();
    const onLoadPointCloud = jest.fn();
    try {
        const presence = cloudDatasetPresence({ scene, warn, isCanceled: () => false, cloudApi: api(), onLoadPointCloud },
            { type: "point_cloud", dataset_id: "dataset" });
        presence.show();
        const failed = collection.get(0);
        const unrelated = await collection.add(new StandardPointCloudProvider(new MemoryResource({}, "other")));
        if (removed) collection.remove(failed);
        deferred.reject(new Error("initialization failed"));
        await flushMicrotasks();
        expect(collection.length).toBe(1);
        expect(collection.get(0)).toBe(unrelated);
        expect(destroy).toHaveBeenCalledTimes(1);
        expect(destroy.mock.instances[0]).toBe(failed);
        expect(onLoadPointCloud).not.toHaveBeenCalled();
        expect(warn).toHaveBeenCalledTimes(1);
        expect(warn).toHaveBeenCalledWith("failed to load pointcloud 'dataset': initialization failed", expect.any(String), expect.any(String));
        presence.hide();
        presence.show();
        await flushMicrotasks();
        expect(collection.length).toBe(2);
        expect(onLoadPointCloud).toHaveBeenCalledTimes(1);
    } finally { init.mockRestore(); destroy.mockRestore(); }
});

test.each(["point_cloud", "b3d_tile"])("%s always requests its dataset from the loader cloud API", async type => {
    const { scene, clouds, b3ds } = setup();
    const cloudApi = api();
    const request = jest.spyOn(cloudApi, type === "point_cloud" ? "getPointCloudDatasetAsResource" : "getB3dDatasetAsResource");
    const warned = jest.fn();
    await loadScene({ mapray_scene: "2.0", entities: [{ type, dataset_id: "dataset" }] },
        { scene, loaderOptions: { cloudApi }, warned });
    await flushMicrotasks();
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith("dataset");
    expect(type === "point_cloud" ? clouds : b3ds).toHaveLength(1);
    expect(warned).not.toHaveBeenCalled();
});

test.each(["point_cloud", "b3d_tile"].flatMap(type =>
    ["cloud", "missing", { toString: null }, null, 7].map(source => [type, source]),
))("%s warns about obsolete source %j but still uses the loader cloud API", async (type, source) => {
    const { scene, clouds, b3ds } = setup();
    const cloudApi = api();
    const request = jest.spyOn(cloudApi, type === "point_cloud" ? "getPointCloudDatasetAsResource" : "getB3dDatasetAsResource");
    const warned = jest.fn();
    const resolve = jest.spyOn(SourceFactory.prototype, "getCloudApi").mockImplementation(() => {
        throw new Error("must not resolve a cloud source");
    });
    await loadScene({ mapray_scene: "2.0", sources: { cloud: { type: "mapray-cloud", token: "unused" } },
        entities: [{ type, dataset_id: "dataset", source }] },
    { scene, loaderOptions: { cloudApi }, warned });
    await flushMicrotasks();
    expect(warned.mock.calls).toEqual([
        ["unknown type \"mapray-cloud\" of source 'cloud'; ignored"],
        ["unknown key 'source' in entity is ignored"],
    ]);
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith("dataset");
    expect(resolve).not.toHaveBeenCalled();
    expect(type === "point_cloud" ? clouds : b3ds).toHaveLength(1);
});

test.each(["point_cloud", "b3d_tile"].flatMap(type => [undefined, "cloud"].map(source => [type, source])))(
    "%s without loader cloud API is skipped even when a cloud source exists (source %j)", async (type, source) => {
    const { scene, clouds, b3ds } = setup();
    const warned = jest.fn();
    const resolve = jest.spyOn(SourceFactory.prototype, "getCloudApi").mockImplementation(api);
    await loadScene({ mapray_scene: "2.0", sources: { cloud: { type: "mapray-cloud", token: "unused" } },
        entities: [{ type, dataset_id: "dataset", ...(source === undefined ? {} : { source }) },
            { id: "route", type: "marker_line", points: [139.71, 35.62, 13, 139.83, 35.74, 27] }] },
    { scene, warned });
    expect(warned.mock.calls).toEqual([
        ["unknown type \"mapray-cloud\" of source 'cloud'; ignored"],
        ...(source === undefined ? [] : [["unknown key 'source' in entity is ignored"]]),
        ["cloudApi is required to load " + type],
    ]);
    expect(resolve).not.toHaveBeenCalled();
    expect(clouds).toHaveLength(0);
    expect(b3ds).toHaveLength(0);
    expect(scene.entities).toEqual([scene.getEntityById("route")]);
});

test.each(["point_cloud", "b3d_tile"].flatMap(type =>
    ["?query=1", "#fragment", "?", "#"].map(suffix => [type, suffix]),
))("%s rejects a cloud connection URL ending in %j without requesting its dataset", async (type, suffix) => {
    const { scene, clouds, b3ds } = setup();
    const cloudApi = { ...api(), basePath: "https://cloud.example/api/" + suffix };
    const pointRequest = jest.spyOn(cloudApi, "getPointCloudDatasetAsResource");
    const b3dRequest = jest.spyOn(cloudApi, "getB3dDatasetAsResource");
    const warned = jest.fn();
    await loadScene({ mapray_scene: "2.0", entities: [{ type, dataset_id: "dataset" }] },
        { scene, loaderOptions: { cloudApi }, warned });
    expect(warned.mock.calls).toEqual([
        ["cloudApi connection URL must not contain a query or fragment; element not used"],
    ]);
    expect(pointRequest).not.toHaveBeenCalled();
    expect(b3dRequest).not.toHaveBeenCalled();
    expect(clouds).toHaveLength(0);
    expect(b3ds).toHaveLength(0);
});

test("cancellation from cloud warnings prevents additions", async () => {
    const { scene } = setup();
    listenSceneWarnings(scene.viewer, () => loader.cancel());
    const loader = new SceneLoader(scene, new MemoryResource({ "scene.json": { mapray_scene: "2.0",
        entities: [{ type: "b3d_tile", dataset_id: "dataset", visibility: "bad" }],
    } }, "scene.json"), { cloudApi: api() });
    const log = jest.spyOn(console, "log").mockImplementation(() => {});
    try {
        await expect(loader.load()).rejects.toThrow("canceled");
        expect(log).not.toHaveBeenCalled();
        expect(scene.viewer.b3d_collection.createScene).not.toHaveBeenCalled();
    } finally { log.mockRestore(); }
});

test("pending point clouds do not update or notify after a canceled build", async () => {
    const { scene, clouds } = setup();
    const deferred = createDeferred();
    const pc = { setVisibility: jest.fn() };
    scene.viewer.point_cloud_collection.add = jest.fn(() => { clouds.push(pc); return deferred.promise; });
    const onLoadPointCloud = jest.fn();
    listenSceneWarnings(scene.viewer, () => loader.cancel());
    const loader = new SceneLoader(scene, new MemoryResource({ "scene.json": { mapray_scene: "2.0",
        entities: [{ type: "point_cloud", dataset_id: "dataset" }, { type: "unknown" }],
    } }, "scene.json"), { cloudApi: api(), onLoadPointCloud });
    const log = jest.spyOn(console, "log").mockImplementation(() => {});
    try {
        await expect(loader.load()).rejects.toThrow("canceled");
        expect(log).not.toHaveBeenCalled();
        deferred.resolve(pc);
        await flushMicrotasks();
        expect(pc.setVisibility).not.toHaveBeenCalled();
        expect(onLoadPointCloud).not.toHaveBeenCalled();
        expect(clouds).toEqual([pc]);
    } finally { log.mockRestore(); }
});

test("pending dataset point clouds stop when load is canceled before Scene receives the clock", async () => {
    const { scene, clouds } = setup();
    const deferred = createDeferred();
    const pc = { setVisibility: jest.fn() };
    scene.viewer.point_cloud_collection.add = jest.fn(() => { clouds.push(pc); return deferred.promise; });
    const onLoadPointCloud = jest.fn();
    let loader;
    loader = new SceneLoader(scene, new MemoryResource({ "scene.json": { mapray_scene: "2.0",
        data: [{ id: "dataset", packets: [{ entities: [{ id: "scan", type: "point_cloud", dataset_id: "dataset" }] }] }],
    } }, "scene.json"), { cloudApi: api(), onLoadPointCloud });
    scene.removeLoader = () => loader.cancel();
    const log = jest.spyOn(console, "log").mockImplementation(() => {});
    try {
        await expect(loader.load()).rejects.toThrow("canceled");
        expect(log).not.toHaveBeenCalled();
        expect(scene.has_scene_v2).toBe(false);
        deferred.resolve(pc);
        await flushMicrotasks();
        expect(pc.setVisibility).not.toHaveBeenCalled();
        expect(onLoadPointCloud).not.toHaveBeenCalled();
        expect(clouds).toEqual([pc]);
    } finally { log.mockRestore(); }
});

test("pending point clouds do not update or notify after a build aborts with an ordinary exception", async () => {
    const { scene, clouds } = setup();
    const deferred = createDeferred();
    const pc = { setVisibility: jest.fn() };
    scene.viewer.point_cloud_collection.add = jest.fn(() => { clouds.push(pc); return deferred.promise; });
    const onLoadPointCloud = jest.fn();
    scene.addEntity = () => { throw new Error("addition failed"); };
    const warned = jest.fn();
    listenSceneWarnings(scene.viewer, warned);
    const loader = new SceneLoader(scene, new MemoryResource({ "scene.json": { mapray_scene: "2.0",
        entities: [{ type: "point_cloud", dataset_id: "dataset" },
            { type: "marker_line", points: [139.71, 35.62, 13, 139.83, 35.74, 27] }],
    } }, "scene.json"), { cloudApi: api(), onLoadPointCloud });
    const log = jest.spyOn(console, "log").mockImplementation(() => {});
    try {
        await expect(loader.load()).rejects.toThrow("addition failed");
        expect(log).not.toHaveBeenCalled();
        expect(loader.status).toBe(Loader.Status.ABORTED);
        // 読み込みの失敗そのものは source scene_file のログ (level error) として届く
        expect(warned.mock.calls).toEqual([["addition failed"]]);
        deferred.resolve(pc);
        await flushMicrotasks();
        expect(pc.setVisibility).not.toHaveBeenCalled();
        expect(onLoadPointCloud).not.toHaveBeenCalled();
        // 中断後は何もログに出ない
        expect(warned).toHaveBeenCalledTimes(1);
        expect(clouds).toEqual([pc]);
    } finally { log.mockRestore(); }
});

test.each(["success", "failure"])("already settled point cloud %s is stopped before Loader records an aborted build", async outcome => {
    const { scene, clouds } = setup();
    const pc = { setVisibility: jest.fn() };
    const statuses = [];
    scene.viewer.point_cloud_collection.add = jest.fn(() => {
        clouds.push(pc);
        queueMicrotask(() => statuses.push(loader.status));
        return outcome === "success" ? Promise.resolve(pc) : Promise.reject(new Error("initialization failed"));
    });
    scene.addEntity = () => { throw new Error("addition failed"); };
    const warned = jest.fn();
    const onLoadPointCloud = jest.fn();
    listenSceneWarnings(scene.viewer, warned);
    const loader = new SceneLoader(scene, new MemoryResource({ "scene.json": { mapray_scene: "2.0",
        entities: [{ type: "point_cloud", dataset_id: "dataset" },
            { type: "marker_line", points: [139.71, 35.62, 13, 139.83, 35.74, 27] }],
    } }, "scene.json"), { cloudApi: api(), onLoadPointCloud });
    const log = jest.spyOn(console, "log").mockImplementation(() => {});
    try {
        await expect(loader.load()).rejects.toThrow("addition failed");
        expect(log).not.toHaveBeenCalled();
        // 読み込みの失敗そのものは source scene_file のログ (level error) として届く
        expect(warned.mock.calls).toEqual([["addition failed"]]);
        await flushMicrotasks();
        expect(statuses).toEqual([Loader.Status.LOADING]);
        expect(loader.status).toBe(Loader.Status.ABORTED);
        expect(pc.setVisibility).not.toHaveBeenCalled();
        expect(onLoadPointCloud).not.toHaveBeenCalled();
        // 中断後は何もログに出ない
        expect(warned).toHaveBeenCalledTimes(1);
        expect(clouds).toEqual(outcome === "success" ? [pc] : []);
    } finally { log.mockRestore(); }
});

test.each(["point_cloud", "b3d_tile"])("%s rejects an empty dataset ID without creating a provider", type => {
    const { scene } = setup();
    const cloudApi = api();
    const pointRequest = jest.spyOn(cloudApi, "getPointCloudDatasetAsResource");
    const b3dRequest = jest.spyOn(cloudApi, "getB3dDatasetAsResource");
    const warn = jest.fn();
    expect(cloudDatasetPresence({ scene, warn, isCanceled: () => false, cloudApi },
        { type, dataset_id: "" })).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(type + " entity requires a non-empty dataset_id", expect.any(String), expect.any(String));
    expect(pointRequest).not.toHaveBeenCalled();
    expect(b3dRequest).not.toHaveBeenCalled();
    expect(scene.viewer.point_cloud_collection.add).not.toHaveBeenCalled();
    expect(scene.viewer.b3d_collection.createScene).not.toHaveBeenCalled();
});

test("cancel after successful load does not change later cloud creation", async () => {
    const { scene, clouds } = setup();
    const { loader } = await loadScene({ mapray_scene: "2.0", global_clock: { epoch: EPOCH, end: 100, autoplay: false },
        entities: [{ type: "point_cloud", dataset_id: "dataset", availability: { start: at(10) } }] },
        { scene, loaderOptions: { cloudApi: api() } });
    loader.cancel();
    scene.global_clock.seek(15);
    await flushMicrotasks();
    expect(clouds).toHaveLength(1);
});

test("a point cloud warning remains usable after canceling a successfully loaded scene", async () => {
    const { scene } = setup();
    const deferred = createDeferred();
    scene.viewer.point_cloud_collection.add = jest.fn(() => deferred.promise);
    const warned = jest.fn();
    const { loader } = await loadScene({ mapray_scene: "2.0", entities: [{ type: "point_cloud", dataset_id: "dataset" }] },
        { scene, loaderOptions: { cloudApi: api() }, warned });
    loader.cancel();
    deferred.reject(new Error("request failed"));
    await flushMicrotasks();
    expect(warned).toHaveBeenCalledTimes(1);
    expect(warned).toHaveBeenCalledWith("failed to load pointcloud 'dataset': request failed");
});

test("point cloud warnings after successful loading remain usable when their handler cancels the loader", async () => {
    const { scene } = setup();
    const deferred = [createDeferred(), createDeferred()];
    let index = 0;
    scene.viewer.point_cloud_collection.add = jest.fn(() => deferred[index++].promise);
    let loader;
    const warned = jest.fn(() => loader.cancel());
    ({ loader } = await loadScene({ mapray_scene: "2.0", entities: deferred.map((_value, i) => ({
        type: "point_cloud", dataset_id: "dataset" + i,
    })) }, { scene, loaderOptions: { cloudApi: api() }, warned }));
    for (const pending of deferred) {
        pending.reject(new Error("request failed"));
        await flushMicrotasks();
    }
    expect(warned).toHaveBeenCalledTimes(2);
    expect(warned.mock.calls.map(([message]) => message)).toEqual([
        "failed to load pointcloud 'dataset0': request failed",
        "failed to load pointcloud 'dataset1': request failed",
    ]);
});

test("B3D warnings after successful loading remain usable when their handler cancels the loader", async () => {
    const { scene } = setup();
    scene.viewer.b3d_collection.createScene = jest.fn(() => { throw new Error("creation failed"); });
    let loader;
    const warned = jest.fn(() => loader.cancel());
    ({ loader } = await loadScene({ mapray_scene: "2.0",
        global_clock: { epoch: EPOCH, end: 100, autoplay: false },
        entities: [{ type: "b3d_tile", dataset_id: "dataset", availability: { start: at(10), end: at(20) } }],
    }, { scene, loaderOptions: { cloudApi: api() }, warned }));
    scene.global_clock.seek(15);
    scene.global_clock.seek(25);
    scene.global_clock.seek(15);
    expect(scene.viewer.b3d_collection.createScene).toHaveBeenCalledTimes(2);
    // 作成を試みるたびに同じ警告が届く
    expect(warned.mock.calls).toEqual(Array(2).fill(["cannot load b3d_tile 'dataset': creation failed"]));
});

test("cancellation thrown by an asynchronous point cloud warning is handled once", async () => {
    const { scene } = setup();
    const deferred = createDeferred();
    scene.viewer.point_cloud_collection.add = jest.fn(() => deferred.promise);
    let canceled = false;
    const warn = jest.fn(() => { canceled = true; throw new Error("canceled"); });
    const presence = cloudDatasetPresence({ scene, warn, isCanceled: () => canceled, cloudApi: api() },
        { type: "point_cloud", dataset_id: "dataset" });
    presence.show();
    deferred.reject(new Error("request failed"));
    await flushMicrotasks();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(canceled).toBe(true);
});

test.each([
    ["point_cloud", {}], ["b3d_tile", {}],
])("%s requires a cloud API and dataset id", (type, item) => {
    const ctx = { scene: newFakeScene(), warn: jest.fn(), isCanceled: () => false };
    expect(cloudDatasetPresence(ctx, { type, ...item })).toBeNull();
    expect(ctx.warn).toHaveBeenCalled();
    ctx.cloudApi = api();
    expect(cloudDatasetPresence(ctx, { type, ...item })).toBeNull();
    expect(ctx.warn).toHaveBeenCalledTimes(2);
});

/** 未処理の rejection は microtask が尽きた後に通知されるため、マクロタスクを 1 つ待って数える。 */
async function collectUnhandledRejections(action) {
    const reasons = [];
    const listener = reason => { reasons.push(reason); };
    process.on("unhandledRejection", listener);
    try {
        await action();
        await new Promise(resolve => setTimeout(resolve, 0));
        await flushMicrotasks();
        await new Promise(resolve => setTimeout(resolve, 0));
    } finally { process.off("unhandledRejection", listener); }
    return reasons;
}

test("point cloud metadata failures leave no unhandled cached initialization rejection", async () => {
    const scene = newFakeScene();
    const collection = new PointCloudCollection(scene);
    scene.viewer.point_cloud_collection = collection;
    // 除去時の GPU 資源の解放は対象外。PointCloud.init() は差し替えず、メタデータの取得で失敗させる。
    const destroy = jest.spyOn(PointCloud.prototype, "destroy").mockResolvedValue();
    const warn = jest.fn();
    try {
        const reasons = await collectUnhandledRejections(async () => {
            cloudDatasetPresence({ scene, warn, isCanceled: () => false, cloudApi: api() },
                { type: "point_cloud", dataset_id: "dataset" }).show();
            await flushMicrotasks();
        });
        expect(reasons).toEqual([]);
        expect(collection.length).toBe(0);
        expect(warn).toHaveBeenCalledTimes(1);
        expect(warn).toHaveBeenCalledWith("failed to load pointcloud 'dataset': not found: dataset", expect.any(String), expect.any(String));
    } finally { destroy.mockRestore(); }
});

test("b3d metadata failures leave no unhandled cached initialization rejection", async () => {
    const { scene } = setup();
    const failures = [];
    // B3dScene は自身の init() の拒否だけを捕捉する。その呼び出し方を再現する。
    scene.viewer.b3d_collection.createScene = jest.fn(provider => {
        provider.init({ signal: new AbortController().signal }).catch(error => { failures.push(error.message); });
        return { setVisibility: jest.fn() };
    });
    const reasons = await collectUnhandledRejections(async () => {
        cloudDatasetPresence({ scene, warn: jest.fn(), isCanceled: () => false, cloudApi: api() },
            { type: "b3d_tile", dataset_id: "dataset" }).show();
        await flushMicrotasks();
    });
    expect(reasons).toEqual([]);
    expect(failures).toEqual(["not found: dataset"]);
});
