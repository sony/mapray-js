import SceneLoader from "../dist/es/SceneLoader";
import { loadScene, newFakeScene, MemoryResource, captureWarnings } from "./helpers/scene_v2";
import { createDeferred, flushMicrotasks } from "./helpers/async";

const POINTS = [139.71, 35.62, 13, 139.83, 35.74, 27];
const EPOCH = "2026-09-25T09:00:00Z";
const at = seconds => new Date(Date.parse(EPOCH) + seconds * 1000).toISOString();
const line = (id, extra = {}) => ({ id, type: "marker_line", points: [...POINTS], ...extra });
let warnings;
beforeEach(() => { warnings = captureWarnings(); });
afterEach(() => { warnings.restore(); jest.restoreAllMocks(); });

async function setup(visibility = true) {
    const { scene } = await loadScene({ mapray_scene: "2.0",
        global_clock: { epoch: EPOCH, end: 100, autoplay: false }, entities: [line("own")],
        data: [
            { id: "first", visibility, packets: [{ entities: [line("a")] }] },
            { id: "second", packets: [{ entities: [line("b")] }] },
        ] });
    return { scene, dataset: scene.getDataset("first"), entity: scene.getEntityById("first/a") };
}

test("an initially hidden dataset is loaded and can be shown exactly once", async () => {
    const { scene, dataset, entity } = await setup(false);
    const add = jest.spyOn(scene, "addEntity");
    expect(dataset.visibility).toBe(false);
    expect(entity).not.toBeNull();
    expect(scene.entities).not.toContain(entity);
    dataset.setVisibility(true);
    dataset.setVisibility(true);
    expect(dataset.visibility).toBe(true);
    expect(scene.entities).toContain(entity);
    expect(add).toHaveBeenCalledTimes(1);
    expect(entity.visibility).toBe(true);
});

test("hiding a dataset preserves entity visibility and other datasets", async () => {
    const { scene, dataset, entity } = await setup();
    const remove = jest.spyOn(scene, "removeEntity");
    entity.setVisibility(false);
    dataset.setVisibility(false);
    dataset.setVisibility(false);
    expect(scene.entities).not.toContain(entity);
    expect(remove).toHaveBeenCalledTimes(1);
    expect(scene.entities).toEqual([scene.getEntityById("own"), scene.getEntityById("second/b")]);
    dataset.setVisibility(true);
    expect(entity.visibility).toBe(false);
    expect(scene.entities).toContain(entity);
});

test("an entity recreated after the application removed it follows the dataset visibility again", async () => {
    const { scene, dataset, entity } = await setup();
    scene.removeEntity(entity);
    await dataset.applyData({ entities: [line("a", { line_width: 5 })] });
    const recreated = scene.getEntityById("first/a");
    expect(recreated).not.toBe(entity);
    expect(scene.entities).toContain(recreated);
    dataset.setVisibility(false);
    expect(scene.entities).not.toContain(recreated);
});

test("showing a dataset does not restore an entity removed by the application", async () => {
    const { scene, dataset, entity } = await setup();
    scene.removeEntity(entity);
    dataset.setVisibility(false);
    dataset.setVisibility(true);
    expect(scene.entities).not.toContain(entity);
});

// アプリがローダーのエンティティを足したときの動きは仕様では決めない。今の実装の確認。
test("an entity added by the application while its dataset is hidden is neither added again nor removed", async () => {
    const { scene, dataset, entity } = await setup(false);
    scene.addEntity(entity);
    dataset.setVisibility(true);
    expect(scene.entities.filter(item => item === entity)).toHaveLength(1);
    dataset.setVisibility(false);
    expect(scene.entities).toContain(entity);
    expect(entity.isAttached()).toBe(true);
});

test("showing many dataset entities does not scan the scene entity list", async () => {
    const { scene, dataset } = await setup(false);
    const readEntity = jest.spyOn(scene, "getEntity");
    const entities = Array.from({ length: 40 }, (_, index) => line("bulk-" + index));
    await dataset.applyData({ entities });
    readEntity.mockClear();
    dataset.setVisibility(true);
    expect(scene.entities).toHaveLength(43);
    expect(readEntity).not.toHaveBeenCalled();
    expect(scene.getEntityById("first/bulk-39").isAttached()).toBe(true);
});

test("new and repeated packets are reflected while hidden without adding entities", async () => {
    const { scene, dataset } = await setup(false);
    const packet = { entities: [line("x")] };
    await dataset.applyData(packet);
    const created = scene.getEntityById("first/x");
    await dataset.applyData(packet);
    expect(scene.getEntityById("first/x")).toBe(created);
    expect(scene.entities).not.toContain(created);
    dataset.setVisibility(true);
    expect(scene.entities.filter(item => item === created)).toHaveLength(1);
});

test("a definition changed while hidden is recreated but stays hidden", async () => {
    const { scene, dataset, entity } = await setup(false);
    await dataset.applyData({ entities: [line("a", { line_width: 7 })] });
    const created = scene.getEntityById("first/a");
    expect(created).not.toBe(entity);
    expect(scene.entities).not.toContain(created);
    dataset.setVisibility(true);
    expect(created.getLineWidth()).toBe(7);
    expect(scene.entities).toContain(created);
});

test.each([
    ["a delete", { entities: [{ id: "a", delete: true }] }],
    ["an empty snapshot", { mode: "snapshot", entities: [] }],
])("%s is applied while hidden", async (_label, packet) => {
    const { scene, dataset, entity } = await setup(false);
    await dataset.applyData(packet);
    dataset.setVisibility(true);
    expect(scene.getEntityById("first/a")).toBeNull();
    expect(scene.entities).not.toContain(entity);
});

test("availability is evaluated while hidden and still gates entities when shown", async () => {
    const { scene, dataset } = await setup(false);
    await dataset.applyData({ entities: [line("notice", { availability: { start: at(10), end: at(20) } })] });
    const notice = scene.getEntityById("first/notice");
    scene.global_clock.seek(15);
    expect(scene.entities).not.toContain(notice);
    dataset.setVisibility(true);
    expect(scene.entities).toContain(notice);
    dataset.setVisibility(false);
    scene.global_clock.seek(25);
    dataset.setVisibility(true);
    expect(scene.entities).not.toContain(notice);
});

test("a packet cannot change dataset visibility", async () => {
    const { scene, dataset } = await setup(false);
    await dataset.applyData({ visibility: true, entities: [line("x")] });
    expect(dataset.visibility).toBe(false);
    expect(scene.entities).not.toContain(scene.getEntityById("first/x"));
    expect(warnings.some("unknown key 'visibility'")).toBe(true);
});

test("invalid declaration visibility defaults to true", async () => {
    const { scene, dataset, entity } = await setup("hidden");
    expect(dataset.visibility).toBe(true);
    expect(scene.entities).toContain(entity);
    expect(warnings.some("visibility of dataset 'first' must be a boolean")).toBe(true);
});

test("removeDataset removes the dataset and its entities", async () => {
    const { scene, entity } = await setup();
    const remove = jest.spyOn(scene, "removeEntity");
    scene.removeDataset("first");
    expect(scene.getDataset("first")).toBeUndefined();
    expect(scene.getEntityId(entity)).toBeUndefined();
    expect(remove).toHaveBeenCalledTimes(1);
});

test("setVisibility on a removed handle throws and leaves the replacement dataset visible", async () => {
    const { scene, dataset } = await setup();
    scene.removeDataset("first");
    const fresh = await scene.addDataset("first", {});
    expect(() => dataset.setVisibility(false)).toThrow("dataset 'first' has been removed; setVisibility() cannot be used");
    expect(fresh.visibility).toBe(true);
});

test("applyData on a removed handle throws and adds nothing to the replacement dataset", async () => {
    const { scene, dataset } = await setup();
    scene.removeDataset("first");
    await scene.addDataset("first", {});
    expect(() => dataset.applyData({ entities: [line("old")] })).toThrow("dataset 'first' has been removed; applyData() cannot be used");
    expect(scene.getEntityById("first/old")).toBeNull();
});

test("removing a hidden dataset also removes its entity added directly by the application", async () => {
    const { scene, entity } = await setup(false);
    scene.addEntity(entity);
    scene.removeDataset("first");
    expect(scene.entities).not.toContain(entity);
    expect(scene.getEntityById("first/a")).toBeNull();
});

test.each([
    ["an unknown string id", "missing"],
    ["an object id", { toString: null }],
])("removeDataset does nothing for %s", async (_label, id) => {
    const { scene, dataset } = await setup();
    expect(() => scene.removeDataset(id)).not.toThrow();
    expect(scene.getDataset("first")).toBe(dataset);
    expect(dataset.visibility).toBe(true);
    expect(warnings.messages()).toEqual([]);
});

test("addDataset throws before a scene v2 is loaded", () => {
    const scene = newFakeScene();
    expect(() => scene.addDataset("d", {})).toThrow("Scene file v2 has not been loaded; addDataset() cannot be used");
    expect(scene.getDataset("d")).toBeUndefined();
    expect(warnings.messages()).toEqual([]);
});

test("removeDataset throws before a scene v2 is loaded", () => {
    const scene = newFakeScene();
    expect(() => scene.removeDataset("d")).toThrow("Scene file v2 has not been loaded; removeDataset() cannot be used");
    expect(warnings.messages()).toEqual([]);
});

function cloudScene() {
    const scene = newFakeScene();
    const clouds = [];
    const b3ds = [];
    const create = () => ({ visibility: true, setVisibility(value) { this.visibility = value; } });
    scene.viewer.point_cloud_collection = {
        get length() { return clouds.length; }, get: index => clouds[index],
        add: jest.fn(async () => { const item = create(); clouds.push(item); return item; }),
        remove: jest.fn(item => { const index = clouds.indexOf(item); if (index >= 0) clouds.splice(index, 1); }),
    };
    scene.viewer.b3d_collection = {
        createScene: jest.fn(() => { const item = create(); b3ds.push(item); return item; }),
        removeScene: jest.fn(item => { const index = b3ds.indexOf(item); if (index >= 0) b3ds.splice(index, 1); }),
        getIterator: () => {
            let index = 0;
            return { get value() { return b3ds[index] ?? null; }, next() { ++index; } };
        },
    };
    const api = {
        getPointCloudDatasetAsResource: id => new MemoryResource({}, id),
        getB3dDatasetAsResource: id => new MemoryResource({}, id),
    };
    return { scene, clouds, b3ds, api };
}

test.each(["point_cloud", "b3d_tile"])(
    "%s ignores packet source references and uses the loader CloudApi", async type => {
        const { scene, clouds, b3ds, api } = cloudScene();
        const method = type === "point_cloud" ? "getPointCloudDatasetAsResource" : "getB3dDatasetAsResource";
        const request = jest.spyOn(api, method);
        const onLoad = jest.fn();
        const entity = { id: "scan", type, dataset_id: "scan", source: "missing" };
        await loadScene({ mapray_scene: "2.0", data: [{ id: "d", packets: [{ entities: [entity] }] }] },
            { scene, loaderOptions: { cloudApi: api, onLoadPointCloud: onLoad, onLoadB3dScene: onLoad } });
        await flushMicrotasks();
        const items = type === "point_cloud" ? clouds : b3ds;
        const original = items[0];
        const dataset = scene.getDataset("d");
        for (const source of ["another", null, { toString: null }, undefined]) {
            await dataset.applyData({ entities: [{ ...entity, source }] });
        }
        await dataset.applyData({ entities: [{ id: "scan", type, dataset_id: "scan" }] });
        expect(items).toEqual([original]);
        expect(request).toHaveBeenCalledTimes(1);
        expect(request).toHaveBeenCalledWith("scan");
        expect(onLoad).toHaveBeenCalledTimes(1);
        expect(onLoad.mock.calls[0][2]).not.toHaveProperty("source");
        // 同じエンティティの同じキーでも、ログは間引かれず読み込み時と 4 回の適用のたびに出る
        expect(warnings.messages()).toHaveLength(5);
        expect(warnings.messages().every(message => message.includes("unknown key 'source'"))).toBe(true);
        expect(entity.source).toBe("missing");
    },
);

test.each(["point_cloud", "b3d_tile"])(
    "%s does not resolve a declared Cloud source when the loader CloudApi is missing", async type => {
        const { scene, clouds, b3ds } = cloudScene();
        await loadScene({ mapray_scene: "2.0", sources: { cloud: { type: "mapray-cloud", token: "unused" } },
            data: [{ id: "d", packets: [{ entities: [{ id: "scan", type, dataset_id: "scan", source: "cloud" }] }] }],
        }, { scene });
        expect(clouds).toHaveLength(0);
        expect(b3ds).toHaveLength(0);
        expect(warnings.some("unknown key 'source'")).toBe(true);
        expect(warnings.some("cloudApi is required to load " + type)).toBe(true);
    },
);

test.each(["point_cloud", "b3d_tile"])(
    "%s loaded from an added data file ignores source keys without dropping its entities", async type => {
        const { scene, clouds, b3ds, api } = cloudScene();
        const request = jest.spyOn(api, type === "point_cloud" ? "getPointCloudDatasetAsResource" : "getB3dDatasetAsResource");
        const files = {
            "scene.json": { mapray_scene: "2.0" },
            "data.json": { mapray_data: "2.0", source: "missing",
                packets: [{ source: "missing", entities: [{ id: "scan", type, dataset_id: "scan", source: "missing" }] }] },
        };
        await new SceneLoader(scene, new MemoryResource(files, "scene.json"), { cloudApi: api }).load();
        await scene.addDataset("d", { url: "./data.json", source: "missing" });
        await flushMicrotasks();
        expect(type === "point_cloud" ? clouds : b3ds).toHaveLength(1);
        expect(request).toHaveBeenCalledTimes(1);
        expect(request).toHaveBeenCalledWith("scan");
        expect(warnings.messages()).toHaveLength(4);
        expect(warnings.messages().every(message => message.includes("unknown key 'source'"))).toBe(true);
    },
);

test.each(["point_cloud", "b3d_tile"])("%s follows dataset visibility and removal", async type => {
    const { scene, clouds, b3ds, api } = cloudScene();
    const onLoad = jest.fn();
    const { loader } = await loadScene({ mapray_scene: "2.0", data: [{ id: "d", visibility: false,
        packets: [{ entities: [{ id: "scan", type, dataset_id: "scan", visibility: false }] }] }] },
    { scene, loaderOptions: { cloudApi: api, onLoadPointCloud: onLoad, onLoadB3dScene: onLoad } });
    const items = type === "point_cloud" ? clouds : b3ds;
    const dataset = scene.getDataset("d");
    expect(items).toHaveLength(0);
    expect(scene.getEntityById("d/scan")).toBeNull();
    dataset.setVisibility(true);
    await flushMicrotasks();
    expect(items).toHaveLength(1);
    expect(items[0].visibility).toBe(false);
    expect(onLoad).toHaveBeenCalledTimes(1);
    expect(onLoad.mock.calls[0][0]).toBe(loader);
    dataset.setVisibility(false);
    expect(items).toHaveLength(0);
    dataset.setVisibility(true);
    await flushMicrotasks();
    expect(onLoad).toHaveBeenCalledTimes(2);
    scene.removeDataset("d");
    expect(items).toHaveLength(0);
    scene.global_clock.seek(13);
    expect(items).toHaveLength(0);
});

test.each(["a delete", "dataset removal"])("%s suppresses a pending point cloud and cleans its collection entry", async operation => {
    const { scene, clouds, api } = cloudScene();
    const gate = createDeferred();
    const item = { setVisibility: jest.fn() };
    scene.viewer.point_cloud_collection.add.mockImplementation(() => {
        clouds.push(item);
        return gate.promise;
    });
    const onLoad = jest.fn();
    await loadScene({ mapray_scene: "2.0", data: [{ id: "d", packets: [
        { entities: [{ id: "scan", type: "point_cloud", dataset_id: "scan" }] },
    ] }] }, { scene, loaderOptions: { cloudApi: api, onLoadPointCloud: onLoad } });
    expect(clouds).toHaveLength(1);
    if (operation === "a delete") await scene.getDataset("d").applyData({ entities: [{ id: "scan", delete: true }] });
    else scene.removeDataset("d");
    gate.resolve(item);
    await flushMicrotasks();
    expect(clouds).toHaveLength(0);
    expect(onLoad).not.toHaveBeenCalled();
    expect(scene.viewer.point_cloud_collection.remove).toHaveBeenCalledTimes(1);
});
