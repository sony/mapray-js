import SceneLoader from "../dist/es/SceneLoader";
import MarkerLineEntity from "../dist/es/MarkerLineEntity";
import PathEntity from "../dist/es/PathEntity";
import TextEntity from "../dist/es/TextEntity";
import ImageIconEntity from "../dist/es/ImageIconEntity";
import PinEntity from "../dist/es/PinEntity";
import TextPinEntity from "../dist/es/TextPinEntity";
import MakiPinEntity from "../dist/es/MakiPinEntity";
import GeoPoint from "../dist/es/GeoPoint";
import { loadScene, newFakeScene, newFakeCamera, MemoryResource } from "./helpers/scene_v2";
import { collectLogs } from "./helpers/logs";

// 描画は対象外。エンティティの生成時に作る WebGL material だけを差し替える。
jest.mock("../dist/es/ImageIconMaterial", () => jest.fn().mockImplementation(() => ({})));
jest.mock("../dist/es/PinMaterial", () => jest.fn().mockImplementation(() => ({})));


const V1_SCENE = {
    position: [139.75, 35.65, 1000],
    dem: { layers: [{ type: "flat", visibility: false }] },
    entity_list: [
        { id: "line", type: "markerline", points: [139.7, 35.6, 1, 139.8, 35.7, 10], line_width: 3, color: [1, 0, 0] },
        { id: "route", type: "path", points: { positions: [139.7, 35.6, 1, 139.8, 35.7, 10], lengths: [0, 1] } },
    ],
};


test("v1 entities are created, added and referenced as before", async () => {
    const { loader, scene } = await loadScene(V1_SCENE);
    const line = loader.getReference("line");
    expect(line).toBeInstanceOf(MarkerLineEntity);
    expect(line.getLineWidth()).toBe(3);
    expect(Array.from(line.getColor())).toEqual([1, 0, 0]);
    expect(loader.getReference("route")).toBeInstanceOf(PathEntity);
    expect(scene.entities.length).toBe(2);
});

test("v1 entity ids can be retrieved through the loader", async () => {
    const { loader } = await loadScene(V1_SCENE);
    expect(loader.getId(loader.getReference("line"))).toBe("line");
    expect(loader.getId(loader.getReference("route"))).toBe("route");
    expect(loader.getId({})).toBeUndefined();
});


test("v1 DEM visibility is preserved", async () => {
    const { viewer } = await loadScene(V1_SCENE);
    expect(viewer.calls.demAdd).toHaveLength(1);
    expect(viewer.calls.demAdd[0].visibility).toBe(false);
});


test("v1 onEntity callback still receives entities without adding them automatically", async () => {
    const seen = [];
    const { scene } = await loadScene(V1_SCENE, {
        loaderOptions: { onEntity: (_loader, _entity, item) => seen.push(item.type) },
    });
    expect(seen).toEqual(["markerline", "path"]);
    expect(scene.entities).toHaveLength(0);
});


test("v1 onEntity that throws rejects load() with callback_error at level error", async () => {
    const scene = newFakeScene();
    const received = collectLogs(scene.viewer);
    const loader = new SceneLoader(scene, new MemoryResource({ "scene.json": V1_SCENE }, "scene.json"), {
        onEntity: () => { throw new Error("app failure"); },
    });
    // 読み込みを失敗させるのは dev と同じ。理由はアプリのコールバックの例外として届く
    await expect(loader.load()).rejects.toMatchObject({ code: "callback_error", level: "error", feature: "onEntity" });
    expect(received.map(item => [item.code, item.level, item.feature])).toEqual([["callback_error", "error", "onEntity"]]);
    expect(received[0].message).toContain("app failure");
});

test("v1 loads ignore the v2 camera option", async () => {
    const camera = newFakeCamera();
    const received = [];
    const { scene } = await loadScene(V1_SCENE, {
        loaderOptions: { camera }, warned: message => received.push(message),
    });
    expect(scene.has_scene_v2).toBe(false);
    expect(camera.calls).toEqual([]);
    expect(received).toEqual([]);
});


test("v1 onLoadPointCloud that throws is reported as callback_error and the rest of the scene loads", async () => {
    const scene = newFakeScene();
    scene.viewer.point_cloud_collection = { add: jest.fn(async () => ({})) };
    const received = collectLogs(scene.viewer);
    const cloudApi = { getPointCloudDatasetAsResource: id => new MemoryResource({}, id) };
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    try {
        const { loader } = await loadScene({
            entity_list: [
                { type: "pointcloud", dataset_id: "scan" },
                V1_SCENE.entity_list[0],
            ],
        }, { scene, loaderOptions: { cloudApi, onLoadPointCloud: () => { throw new Error("callback failed"); } } });
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(loader.getReference("line")).toBeInstanceOf(MarkerLineEntity);
    }
    finally {
        warn.mockRestore();
    }
    expect(received.map(info => [info.code, info.feature])).toEqual([["callback_error", "onLoadPointCloud"]]);
    expect(received[0].message).toContain("callback failed");
});


test("v1 onLoadDem that throws is reported as callback_error and the rest of the scene loads", async () => {
    const scene = newFakeScene();
    const received = collectLogs(scene.viewer);
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    try {
        const { loader, viewer } = await loadScene(V1_SCENE,
            { scene, loaderOptions: { onLoadDem: () => { throw new Error("callback failed"); } } });
        expect(viewer.calls.demAdd).toHaveLength(1);
        expect(loader.getReference("line")).toBeInstanceOf(MarkerLineEntity);
    }
    finally {
        warn.mockRestore();
    }
    expect(received.map(info => [info.code, info.level, info.feature])).toEqual([["callback_error", "warning", "onLoadDem"]]);
    expect(received[0].message).toContain("callback failed");
});


test("v1 onLoadB3dScene that throws is reported as callback_error and the rest of the scene loads", async () => {
    const scene = newFakeScene();
    scene.viewer.b3d_collection = { createScene: jest.fn(() => ({})) };
    const received = collectLogs(scene.viewer);
    const cloudApi = { getB3dDatasetAsResource: id => new MemoryResource({}, id) };
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    try {
        const { loader } = await loadScene({
            entity_list: [
                { type: "b3dtile", dataset_id: "city" },
                V1_SCENE.entity_list[0],
            ],
        }, { scene, loaderOptions: { cloudApi, onLoadB3dScene: () => { throw new Error("callback failed"); } } });
        expect(loader.getReference("line")).toBeInstanceOf(MarkerLineEntity);
    }
    finally {
        warn.mockRestore();
    }
    expect(received.map(info => [info.code, info.feature])).toEqual([["callback_error", "onLoadB3dScene"]]);
    expect(received[0].message).toContain("callback failed");
});


// 文字列にできない値を投げるコールバック。catch の中の文字列化で例外を重ねないこと
const UNSTRINGIFIABLE = { toString: null };

test("v1 onLoadDem that throws a value without toString is still reported as callback_error", async () => {
    const scene = newFakeScene();
    const received = collectLogs(scene.viewer);
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    try {
        const { loader } = await loadScene(V1_SCENE,
            { scene, loaderOptions: { onLoadDem: () => { throw UNSTRINGIFIABLE; } } });
        expect(loader.getReference("line")).toBeInstanceOf(MarkerLineEntity);
    }
    finally {
        warn.mockRestore();
    }
    expect(received.map(info => [info.code, info.feature])).toEqual([["callback_error", "onLoadDem"]]);
    expect(received[0].message).toContain("a non-Error object was thrown");
});

test("v1 onLoadPointCloud that throws a value without toString is reported without an unhandled rejection", async () => {
    const scene = newFakeScene();
    scene.viewer.point_cloud_collection = { add: jest.fn(async () => ({})) };
    const received = collectLogs(scene.viewer);
    const cloudApi = { getPointCloudDatasetAsResource: id => new MemoryResource({}, id) };
    const unhandled = jest.fn();
    process.on("unhandledRejection", unhandled);
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    try {
        await loadScene({
            entity_list: [{ type: "pointcloud", dataset_id: "scan" }],
        }, { scene, loaderOptions: { cloudApi, onLoadPointCloud: () => { throw UNSTRINGIFIABLE; } } });
        await new Promise(resolve => setTimeout(resolve, 10));
    }
    finally {
        warn.mockRestore();
        process.off("unhandledRejection", unhandled);
    }
    expect(unhandled).not.toHaveBeenCalled();
    expect(received.map(info => [info.code, info.feature])).toEqual([["callback_error", "onLoadPointCloud"]]);
});

test("v1 onLoadB3dScene that throws a value without toString is reported and the rest of the scene loads", async () => {
    const scene = newFakeScene();
    scene.viewer.b3d_collection = { createScene: jest.fn(() => ({})) };
    const received = collectLogs(scene.viewer);
    const cloudApi = { getB3dDatasetAsResource: id => new MemoryResource({}, id) };
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    try {
        const { loader } = await loadScene({
            entity_list: [
                { type: "b3dtile", dataset_id: "city" },
                V1_SCENE.entity_list[0],
            ],
        }, { scene, loaderOptions: { cloudApi, onLoadB3dScene: () => { throw UNSTRINGIFIABLE; } } });
        expect(loader.getReference("line")).toBeInstanceOf(MarkerLineEntity);
    }
    finally {
        warn.mockRestore();
    }
    expect(received.map(info => [info.code, info.feature])).toEqual([["callback_error", "onLoadB3dScene"]]);
});


function textScene(entries)
{
    return {
        entity_list: [
            { id: "label", type: "text", font_size: 12, color: [0, 0, 1], entries },
        ],
    };
}


describe("v1 text entities", () => {
    let scene;
    beforeEach(() => {
        scene = newFakeScene();
        // ログをコンソールに出さないため
        collectLogs(scene.viewer);
    });

    test("a text without entries has no position and applies the top-level style", async () => {
        const { loader } = await loadScene(textScene([]), { scene });
        const text = loader.getReference("label");
        expect(text).toBeInstanceOf(TextEntity);
        expect(text.getPosition(new GeoPoint())).toBeNull();
        expect(text.entries).toHaveLength(0);
        expect(text.text_parent_props.font_size).toBe(12);
    });

    test("a text with one entry shows it with the entry style over the top-level style", async () => {
        const { loader } = await loadScene(textScene([
            { text: "A", position: [139.7, 35.6, 10], font_size: 30, id: "a" },
        ]), { scene });
        const text = loader.getReference("label");
        expect(text.text).toBe("A");
        expect(text.getPosition(new GeoPoint())).toEqual({ longitude: 139.7, latitude: 35.6, altitude: 10 });
        expect(text.entries).toHaveLength(1);
        expect(text.entries[0].getSize()).toBe(30);
        expect(Array.from(text.entries[0].getColor())).toEqual([0, 0, 1, 1]);
    });

    test("a text with several entries uses the last one", async () => {
        const { loader } = await loadScene(textScene([
            { text: "A", position: [139.7, 35.6, 10], font_size: 30 },
            { text: "B", position: [139.8, 35.7, 20] },
        ]), { scene });
        const text = loader.getReference("label");
        expect(text.text).toBe("B");
        expect(text.getPosition(new GeoPoint())).toEqual({ longitude: 139.8, latitude: 35.7, altitude: 20 });
        expect(text.entries).toHaveLength(1);
        expect(text.entries[0].getSize()).toBe(12);
    });

    test("a text whose entries is not an array loads without a text and a position", async () => {
        const { loader } = await loadScene(textScene({ text: "A", position: [139.7, 35.6, 10] }), { scene });
        const text = loader.getReference("label");
        expect(text).toBeInstanceOf(TextEntity);
        expect(text.getPosition(new GeoPoint())).toBeNull();
        expect(text.entries).toHaveLength(0);
    });

    test("null colors and pixel offset in a text entry and at the top level are ignored with a warning each", async () => {
        const received = collectLogs(scene.viewer);
        const json = {
            entity_list: [{
                id: "label", type: "text", font_size: 12, color: null, bg_color: null,
                entries: [{ text: "A", position: [139.7, 35.6, 10], stroke_color: null, pixel_offset: null, font_size: 30 }],
            }],
        };
        const { loader } = await loadScene(json, { scene });
        const text = loader.getReference("label");
        expect(text.text).toBe("A");
        expect(text.entries[0].getSize()).toBe(30);
        const warnings = received.filter(item => item.code === "invalid_value" && item.target === text);
        expect(warnings.map(item => [item.level, item.source, item.feature])).toEqual([
            ["warning", "entity", "color"],
            ["warning", "entity", "bg_color"],
            ["warning", "entity", "stroke_color"],
            ["warning", "entity", "pixel_offset"],
        ]);
    });

    test("a text entry without a text loads with a warning and an empty text", async () => {
        const logs = collectLogs(scene.viewer);
        const { loader } = await loadScene(textScene([{ position: [139.7, 35.6, 10] }]), { scene });
        const text = loader.getReference("label");
        expect(logs.map(item => [item.level, item.source, item.feature, item.target])).toEqual([["warning", "entity", "text", text]]);
        expect(text.text).toBe("");
        expect(text.getPosition(new GeoPoint())).not.toBeNull();
    });

    test("a text entry without a position loads with a warning and is not drawn", async () => {
        const logs = collectLogs(scene.viewer);
        const { loader } = await loadScene(textScene([{ text: "A" }]), { scene });
        const text = loader.getReference("label");
        expect(logs.map(item => [item.level, item.source, item.feature, item.target])).toEqual([["warning", "entity", "position", text]]);
        expect(text.text).toBe("A");
        expect(text.getPosition(new GeoPoint())).toBeNull();
        expect(text.getPositionRef()).toBeNull();
        expect(text.getBounds().is_empty).toBe(true);
    });
});


function imageIconScene(entries)
{
    return {
        entity_list: [
            { id: "icon", type: "imageicon", size: [30, 30], entries },
        ],
    };
}


describe("v1 image icon entities", () => {
    let scene;
    let load;
    beforeEach(() => {
        scene = newFakeScene();
        // ログをコンソールに出さないため
        collectLogs(scene.viewer);
        load = jest.spyOn(ImageIconEntity.iconLoader, "load").mockReturnValue({ onEnd() {}, width: 64, height: 32 });
    });
    afterEach(() => {
        load.mockRestore();
    });

    test("an image icon without entries has no position and no image", async () => {
        const { loader } = await loadScene(imageIconScene([]), { scene });
        const icon = loader.getReference("icon");
        expect(icon).toBeInstanceOf(ImageIconEntity);
        expect(icon.getPosition(new GeoPoint())).toBeNull();
        expect(icon.image).toBeNull();
        expect(icon.entries).toHaveLength(0);
        expect(Array.from(icon.parent_props.size)).toEqual([30, 30]);
    });

    test("an image icon entry without a position loads with a warning and keeps the image", async () => {
        const logs = collectLogs(scene.viewer);
        const { loader } = await loadScene(imageIconScene([{ image_src: "./a.png" }]), { scene });
        const icon = loader.getReference("icon");
        expect(logs.map(item => [item.level, item.source, item.feature, item.target])).toEqual([["warning", "entity", "position", icon]]);
        expect(icon.image).toBe("./a.png");
        expect(icon.getPosition(new GeoPoint())).toBeNull();
    });

    test("an image icon with one entry shows it with the entry size over the top-level size", async () => {
        const { loader } = await loadScene(imageIconScene([
            { image_src: "./a.png", position: [139.7, 35.6, 10], size: [150, 100], id: "a" },
        ]), { scene });
        const icon = loader.getReference("icon");
        expect(icon.image).toBe("./a.png");
        expect(icon.getPosition(new GeoPoint())).toEqual({ longitude: 139.7, latitude: 35.6, altitude: 10 });
        expect(icon.entries).toHaveLength(1);
        expect(Array.from(icon.entries[0].getSize())).toEqual([150, 100]);
    });

    test("an image icon with several entries uses the last one", async () => {
        const { loader } = await loadScene(imageIconScene([
            { image_src: "./a.png", position: [139.7, 35.6, 10], size: [150, 100] },
            { image_src: "./b.png", position: [139.8, 35.7, 20] },
        ]), { scene });
        const icon = loader.getReference("icon");
        expect(icon.image).toBe("./b.png");
        expect(icon.getPosition(new GeoPoint())).toEqual({ longitude: 139.8, latitude: 35.7, altitude: 20 });
        expect(icon.entries).toHaveLength(1);
        expect(Array.from(icon.entries[0].getSize())).toEqual([30, 30]);
    });

    test.each([
        ["without image_src", {}],
        ["with an image_src without a slash", { image_src: "a.png" }],
    ])("an image icon entry %s loads and shows nothing", async (name, image) => {
        const { loader } = await loadScene(imageIconScene([
            { ...image, position: [139.7, 35.6, 10] },
        ]), { scene });
        const icon = loader.getReference("icon");
        expect(icon).toBeInstanceOf(ImageIconEntity);
        expect(icon.entries).toHaveLength(0);
        expect(() => icon.getPrimitiveProducer().getPrimitives({ getRenderTarget: () => "SCENE" })).not.toThrow();
        expect(icon.getPrimitiveProducer().getPrimitives({ getRenderTarget: () => "SCENE" })).toEqual([]);
    });

    test("an image icon whose entries is not an array loads without an image and a position", async () => {
        const { loader } = await loadScene(imageIconScene({ image_src: "./a.png" }), { scene });
        const icon = loader.getReference("icon");
        expect(icon).toBeInstanceOf(ImageIconEntity);
        expect(icon.getPosition(new GeoPoint())).toBeNull();
        expect(icon.image).toBeNull();
    });
});


function pinScene(entries)
{
    return {
        entity_list: [
            { id: "pin", type: "pin", size: [30, 30], entries },
        ],
    };
}


let pin_text_load;
let pin_maki_load;

function spyPinLoaders()
{
    pin_text_load = jest.spyOn(PinEntity.TextPinEntry.textIconLoader, "load").mockReturnValue({ onEnd() {} });
    pin_maki_load = jest.spyOn(PinEntity.MakiIconPinEntry.makiIconLoader, "load").mockReturnValue({ onEnd() {} });
}

function restorePinLoaders()
{
    pin_text_load.mockRestore();
    pin_maki_load.mockRestore();
}


describe("v1 pin entity classes", () => {
    let scene;
    beforeEach(() => {
        scene = newFakeScene();
        // ログをコンソールに出さないため
        collectLogs(scene.viewer);
        spyPinLoaders();
    });
    afterEach(restorePinLoaders);

    test("a pin whose entries is not an array loads as a PinEntity without a position", async () => {
        const { loader } = await loadScene(pinScene({ type: "text", text: "A", position: [139.7, 35.6, 10] }), { scene });
        const pin = loader.getReference("pin");
        expect(pin.constructor).toBe(PinEntity);
        expect(pin.getPosition(new GeoPoint())).toBeNull();
    });

    test("a pin entry without a position loads with a warning and is not drawn", async () => {
        const logs = collectLogs(scene.viewer);
        const { loader } = await loadScene(pinScene([{ type: "text", text: "A" }]), { scene });
        const pin = loader.getReference("pin");
        expect(logs.map(item => [item.level, item.source, item.feature, item.target])).toEqual([["warning", "entity", "position", pin]]);
        expect(pin.getPosition(new GeoPoint())).toBeNull();
        expect(pin.getPositionRef()).toBeNull();
        expect(pin.getBounds().is_empty).toBe(true);
    });

    test("a pin without entries is a PinEntity without a position", async () => {
        const { loader } = await loadScene(pinScene([]), { scene });
        const pin = loader.getReference("pin");
        expect(pin.constructor).toBe(PinEntity);
        expect(pin.getPosition(new GeoPoint())).toBeNull();
        expect(pin.entries).toHaveLength(0);
        expect(Array.from(pin.parent_props.size)).toEqual([30, 30]);
    });

    test("a text entry is a TextPinEntity with the entry size over the top-level size", async () => {
        const { loader } = await loadScene(pinScene([
            { type: "text", text: "A", position: [139.7, 35.6, 10], size: 60, id: "a" },
        ]), { scene });
        const pin = loader.getReference("pin");
        expect(pin).toBeInstanceOf(TextPinEntity);
        expect(pin.text).toBe("A");
        expect(pin.getPosition(new GeoPoint())).toEqual({ longitude: 139.7, latitude: 35.6, altitude: 10 });
        expect(pin.entries).toHaveLength(1);
        expect(Array.from(pin.entries[0].getSize())).toEqual([60, 60]);
    });

    test("an icon entry with a maki_id is a MakiPinEntity", async () => {
        const { loader } = await loadScene(pinScene([
            { type: "icon", maki_id: "bus", position: [139.8, 35.7, 20] },
        ]), { scene });
        const pin = loader.getReference("pin");
        expect(pin).toBeInstanceOf(MakiPinEntity);
        expect(pin.maki_id).toBe("bus");
        expect(pin.getPosition(new GeoPoint())).toEqual({ longitude: 139.8, latitude: 35.7, altitude: 20 });
        expect(pin_maki_load).toHaveBeenCalledWith("bus");
    });

    test.each([
        ["without a maki_id", {}],
        ["with an empty maki_id", { maki_id: "" }],
    ])("an icon entry %s is a circle-only PinEntity", async (_name, maki) => {
        const { loader } = await loadScene(pinScene([
            { type: "icon", ...maki, position: [139.8, 35.7, 20] },
        ]), { scene });
        const pin = loader.getReference("pin");
        expect(pin.constructor).toBe(PinEntity);
        expect(pin.getPosition(new GeoPoint())).toEqual({ longitude: 139.8, latitude: 35.7, altitude: 20 });
        expect(pin_maki_load).not.toHaveBeenCalled();
        expect(pin_text_load).toHaveBeenCalledTimes(1);
        expect(pin_text_load.mock.calls[0][0].text).toBe("");
    });

    test.each([
        ["text then icon", [{ type: "text", text: "A", position: [139.7, 35.6, 10] }, { type: "icon", maki_id: "bus", position: [139.8, 35.7, 20] }], MakiPinEntity],
        ["icon then text", [{ type: "icon", maki_id: "bus", position: [139.7, 35.6, 10] }, { type: "text", text: "A", position: [139.8, 35.7, 20] }], TextPinEntity],
    ])("%s entries choose the class of the last entry", async (_name, entries, cls) => {
        const { loader } = await loadScene(pinScene(entries), { scene });
        const pin = loader.getReference("pin");
        expect(pin).toBeInstanceOf(cls);
        expect(pin.getPosition(new GeoPoint())).toEqual({ longitude: 139.8, latitude: 35.7, altitude: 20 });
        expect(pin.entries).toHaveLength(1);
    });

    test.each([
        ["text", [{ type: "text", text: "A", position: [139.7, 35.6, 10] }, { type: "image" }, { type: "text", text: "B", position: [139.8, 35.7, 20] }, null], TextPinEntity],
        ["icon", [{ type: "icon", maki_id: "bus", position: [139.7, 35.6, 10] }, { type: "icon", maki_id: "car", position: [139.8, 35.7, 20] }, { type: "image" }], MakiPinEntity],
        ["icon without a maki_id", [{ type: "text", text: "A", position: [139.7, 35.6, 10] }, { type: "icon", position: [139.8, 35.7, 20] }], PinEntity],
    ])("the last %s entry chosen by the loader is the only entry given to the entity", async (_name, entries, cls) => {
        const find = jest.spyOn(PinEntity.prototype, "_findJsonEntry");
        const onEntity = jest.fn();
        try {
            const scene_json = pinScene(entries);
            const { loader } = await loadScene(scene_json, { scene, loaderOptions: { onEntity } });
            const pin = loader.getReference("pin");
            const chosen = entries.filter(entry => entry?.type === "text" || entry?.type === "icon").pop();
            expect(pin.constructor).toBe(cls);
            expect(find.mock.calls.map(call => call[0])).toEqual([[chosen]]);
            expect(onEntity.mock.calls[0][2]).toEqual(scene_json.entity_list[0]);
            expect(pin.getPosition(new GeoPoint())).toEqual({ longitude: 139.8, latitude: 35.7, altitude: 20 });
        } finally {
            find.mockRestore();
        }
    });

    test("entries of unknown types only are a PinEntity without a position", async () => {
        const { loader } = await loadScene(pinScene([
            { type: "image", position: [139.8, 35.7, 20] },
        ]), { scene });
        const pin = loader.getReference("pin");
        expect(pin.constructor).toBe(PinEntity);
        expect(pin.getPosition(new GeoPoint())).toBeNull();
    });
});


describe("v1 pin entities with several entries", () => {
    let scene;
    beforeEach(() => {
        scene = newFakeScene();
        // ログをコンソールに出さないため
        collectLogs(scene.viewer);
        spyPinLoaders();
    });
    afterEach(restorePinLoaders);

    test("a pin with several entries uses the last one", async () => {
        const { loader } = await loadScene(pinScene([
            { type: "text", text: "A", position: [139.7, 35.6, 10], size: 60 },
            { type: "icon", maki_id: "bus", position: [139.8, 35.7, 20] },
        ]), { scene });
        const pin = loader.getReference("pin");
        expect(pin.maki_id).toBe("bus");
        expect(pin.getPosition(new GeoPoint())).toEqual({ longitude: 139.8, latitude: 35.7, altitude: 20 });
        expect(pin.entries).toHaveLength(1);
        expect(Array.from(pin.entries[0].getSize())).toEqual([30, 30]);
    });

    test("a last entry of an unknown type falls back to the last known entry", async () => {
        const { loader } = await loadScene(pinScene([
            { type: "icon", maki_id: "bus", position: [139.8, 35.7, 20] },
            { type: "image", position: [139.9, 35.8, 30] },
        ]), { scene });
        const pin = loader.getReference("pin");
        expect(pin).toBeInstanceOf(MakiPinEntity);
        expect(pin.maki_id).toBe("bus");
        expect(pin.getPosition(new GeoPoint())).toEqual({ longitude: 139.8, latitude: 35.7, altitude: 20 });
    });

    test("a pin whose entries all have unknown types has no position", async () => {
        const { loader } = await loadScene(pinScene([
            { type: "image", position: [139.8, 35.7, 20] },
            { type: "image", position: [139.9, 35.8, 30] },
        ]), { scene });
        const pin = loader.getReference("pin");
        expect(pin.getPosition(new GeoPoint())).toBeNull();
        expect(pin.entries).toHaveLength(0);
    });
});
