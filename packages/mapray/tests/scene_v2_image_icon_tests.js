// Scene ファイル v2 の image_icon が、エンティティを書いたファイルの Resource から画像を読み込むことを、
// SceneLoader で読み込んで検証する。URLResource の取得は差し替え、画像の取得の回数と結果をテストから制御する。
import SceneLoader from "../dist/es/SceneLoader";
import Resource, { URLResource } from "../dist/es/Resource";
import ImageIconEntity from "../dist/es/ImageIconEntity";
import Dom from "../dist/es/util/Dom";
import { newFakeScene, newLoadedImage, MemoryResource, captureWarnings } from "./helpers/scene_v2";
import { collectLogs } from "./helpers/logs";
import { flushMicrotasks } from "./helpers/async";

// 描画は対象外。エンティティの生成時に作る WebGL material だけを差し替える。
jest.mock("../dist/es/ImageIconMaterial", () => jest.fn().mockImplementation(() => ({})));

const BASE = "https://example.invalid/scenes/";
const POSITION = [139.71, 35.62, 13];
const icon = (id, image, extra = {}) => ({ id, type: "image_icon", image, position: POSITION, ...extra });

/**
 * URLResource の取得を差し替える。JSON は files から返し、画像は respond() で成功か失敗を決めるまで待たせる。
 */
function serve() {
    const files = {};
    const requests = [];
    const spy = jest.spyOn(URLResource.prototype, "load").mockImplementation(function (options = {}) {
        const url = this.url;
        if (options.type === Resource.Type.IMAGE) {
            return new Promise((resolve, reject) => { requests.push({ url, resolve, reject, settled: false }); });
        }
        if (Object.prototype.hasOwnProperty.call(files, url)) return Promise.resolve(JSON.parse(JSON.stringify(files[url])));
        return Promise.reject(new Error("not found: " + url));
    });
    return {
        files,
        /** 画像の取得を要求された URL (要求した順) */
        urls: () => requests.map(r => r.url),
        respond(url, ok = true) {
            for (const r of requests) {
                if (r.url !== url || r.settled) continue;
                r.settled = true;
                if (ok) r.resolve(newLoadedImage()); else r.reject(new Error("404"));
            }
        },
        restore: () => spy.mockRestore(),
    };
}

let server;
let unhandled;
let warnings;
let page_load;
const onUnhandled = reason => { unhandled.push(reason); };
beforeEach(() => {
    server = serve();
    unhandled = [];
    process.on("unhandledRejection", onUnhandled);
    warnings = captureWarnings();
    page_load = jest.spyOn(ImageIconEntity.iconLoader, "load");
});
afterEach(() => {
    server.restore();
    process.off("unhandledRejection", onUnhandled);
    warnings.restore();
    page_load.mockRestore();
});

/** 未処理の reject が報告されるまで待つ */
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

/** load() で読み込んだ Scene に届いたログ */
const logs = new WeakMap();

async function load(json, { scene = newFakeScene(), configure } = {}) {
    server.files[BASE + "scene.json"] = { mapray_scene: "2.0", ...json };
    const resource = new URLResource(BASE + "scene.json");
    configure?.(resource);
    // 読み込めなかった画像のログをコンソールに出さないため
    logs.set(scene, collectLogs(scene.viewer));
    await new SceneLoader(scene, resource).load();
    return scene;
}

const isShown = entity => entity.entries.length === 1 && entity.entries[0].isLoaded();


test("a static image is resolved against the scene file and loaded from the resource without a data URL", async () => {
    const encode = jest.spyOn(Dom, "toBase64String");
    try {
        const scene = await load({ entities: [icon("a", "icons/a.png")] });
        const a = scene.getEntityById("a");
        expect(a.image).toBe(BASE + "icons/a.png");
        expect(server.urls()).toEqual([BASE + "icons/a.png"]);
        expect(scene.entities).toEqual([a]);
        expect(isShown(a)).toBe(false);

        server.respond(BASE + "icons/a.png");
        await flushMicrotasks();

        expect(isShown(a)).toBe(true);
        expect(encode).not.toHaveBeenCalled();
        expect(page_load).not.toHaveBeenCalled();
    } finally { encode.mockRestore(); }
});

test("an image of a resource that returns something other than an image shows nothing and drawing does not throw", async () => {
    const scene = newFakeScene();
    const files = { "scene.json": { mapray_scene: "2.0", entities: [icon("a", "./a.json")] }, "a.json": { not: "an image" } };
    collectLogs(scene.viewer);
    await new SceneLoader(scene, new MemoryResource(files, "scene.json")).load();
    await settle();

    const a = scene.getEntityById("a");
    const context = { drawImage: jest.fn(() => { throw new TypeError("not an image"); }) };
    expect(scene.entities).toEqual([a]);
    expect(isShown(a)).toBe(false);
    expect(() => a.entries[0].draw(context, 0, 0, 10, 10)).not.toThrow();
    expect(context.drawImage).not.toHaveBeenCalled();
    expect(unhandled).toEqual([]);
});

test("image icons with the same URL that load at the same time fetch it once", async () => {
    const scene = await load({ entities: [icon("a", "icons/a.png"), icon("b", "icons/a.png"), icon("c", "icons/c.png")] });
    expect(server.urls()).toEqual([BASE + "icons/a.png", BASE + "icons/c.png"]);

    server.respond(BASE + "icons/a.png");
    await flushMicrotasks();

    expect(isShown(scene.getEntityById("a"))).toBe(true);
    expect(isShown(scene.getEntityById("b"))).toBe(true);
    expect(isShown(scene.getEntityById("c"))).toBe(false);
});

test("an image icon created after the same URL finished loading fetches it again", async () => {
    const scene = await load({ entities: [icon("a", "icons/a.png")], data: [{ id: "d", packets: [] }] });
    server.respond(BASE + "icons/a.png");
    await flushMicrotasks();

    await scene.getDataset("d").applyData({ entities: [icon("b", "icons/a.png")] });

    expect(server.urls()).toEqual([BASE + "icons/a.png", BASE + "icons/a.png"]);
    server.respond(BASE + "icons/a.png");
    await flushMicrotasks();
    expect(isShown(scene.getEntityById("d/b"))).toBe(true);
});

test("an image of an entity in a data file is resolved against the data file", async () => {
    server.files[BASE + "data/d.json"] = { mapray_data: "2.0", packets: [{ entities: [icon("b", "b.png")] }] };
    const scene = await load({ data: [{ id: "d", url: "data/d.json" }] });
    expect(scene.getEntityById("d/b").image).toBe(BASE + "data/b.png");
    expect(server.urls()).toEqual([BASE + "data/b.png"]);
});

test("the same failing URL in several image icons shows nothing, logs once for each entity and leaves no unhandled rejection", async () => {
    const scene = await load({ entities: [icon("a", "missing.png"), icon("b", "missing.png")] });

    server.respond(BASE + "missing.png", false);
    await settle();

    expect(unhandled).toEqual([]);
    expect(server.urls()).toEqual([BASE + "missing.png"]);
    expect(scene.entities).toHaveLength(2);
    expect(isShown(scene.getEntityById("a"))).toBe(false);
    expect(isShown(scene.getEntityById("b"))).toBe(false);
    const failures = logs.get(scene).filter(item => item.source === "entity" && item.level === "error");
    expect(failures.map(item => item.target)).toEqual([scene.getEntityById("a"), scene.getEntityById("b")]);
});

test("a failed URL is fetched again by the next image icon", async () => {
    const scene = await load({ entities: [icon("a", "missing.png")], data: [{ id: "d", packets: [] }] });
    server.respond(BASE + "missing.png", false);
    await flushMicrotasks();

    await scene.getDataset("d").applyData({ entities: [icon("b", "missing.png")] });
    server.respond(BASE + "missing.png");
    await flushMicrotasks();

    expect(server.urls()).toEqual([BASE + "missing.png", BASE + "missing.png"]);
    expect(isShown(scene.getEntityById("d/b"))).toBe(true);
});

test("the same URL from a data file loaded through the fallback resource is fetched separately from the scene file", async () => {
    const CDN = "https://cdn.example.invalid/root/";
    const IMAGE = "https://example.invalid/icons/a.png";
    server.files[CDN + "d.json"] = { mapray_data: "2.0", packets: [{ entities: [icon("b", IMAGE)] }] };
    const scene = await load({ entities: [icon("a", IMAGE)], data: [{ id: "d", url: CDN + "d.json" }] }, {
        configure: resource => {
            resource.setFilter(url => !url.startsWith(CDN));
            resource.setFallbackResource(new URLResource(CDN + "index.json", { transform: url => ({ url, headers: { "X-Token": "cdn" } }) }));
        },
    });
    expect(server.urls()).toEqual([IMAGE, IMAGE]);

    server.respond(IMAGE);
    await flushMicrotasks();
    expect(isShown(scene.getEntityById("a"))).toBe(true);
    expect(isShown(scene.getEntityById("d/b"))).toBe(true);
});

test("the same URL in the scene file and in a dataset of packets is fetched once", async () => {
    const scene = await load({ entities: [icon("a", "icons/a.png")], data: [{ id: "d", packets: [{ entities: [icon("b", "icons/a.png")] }] }] });
    expect(server.urls()).toEqual([BASE + "icons/a.png"]);

    server.respond(BASE + "icons/a.png");
    await flushMicrotasks();
    expect(isShown(scene.getEntityById("d/b"))).toBe(true);
});

describe("filter", () => {

    const rejectImages = resource => resource.setFilter(url => !url.endsWith(".png"));

    test("an image rejected by the filter without a fallback still creates the entity and shows nothing", async () => {
        const scene = await load({ entities: [icon("a", "icons/a.png")], data: [{ id: "d", packets: [] }] }, { configure: rejectImages });
        await scene.getDataset("d").applyData({ entities: [icon("b", "icons/b.png")] });
        await settle();

        const a = scene.getEntityById("a");
        const b = scene.getEntityById("d/b");
        expect(scene.entities).toEqual([a, b]);
        for (const entity of [a, b]) {
            expect(entity.entries).toHaveLength(1);
            expect(entity.entries[0].icon.status).toBe("aborted");
        }
        expect(server.urls()).toEqual([]);
        expect(unhandled).toEqual([]);
    });

    test("an image rejected by the filter is loaded from the fallback resource", async () => {
        const scene = await load({ entities: [icon("a", "icons/a.png")] }, {
            configure: resource => {
                rejectImages(resource);
                resource.setFallbackResource(new URLResource("https://cdn.example.invalid/root/index.json"));
            },
        });
        const a = scene.getEntityById("a");
        expect(a.image).toBe("https://cdn.example.invalid/root/icons/a.png");
        expect(server.urls()).toEqual(["https://cdn.example.invalid/root/icons/a.png"]);

        server.respond("https://cdn.example.invalid/root/icons/a.png");
        await flushMicrotasks();
        expect(isShown(a)).toBe(true);
    });

    test("the same URL resolved directly and through the fallback resource of one file is fetched separately", async () => {
        const CDN = "https://cdn.example.invalid/root/";
        const scene = await load({ entities: [icon("a", CDN + "a.png"), icon("b", "a.png")] }, {
            configure: resource => {
                resource.setFilter(url => url.startsWith(CDN));
                resource.setFallbackResource(new URLResource(CDN + "index.json", { transform: url => ({ url, headers: { "X-Token": "cdn" } }) }));
            },
        });
        expect(scene.getEntityById("b").image).toBe(CDN + "a.png");
        expect(server.urls()).toEqual([CDN + "a.png", CDN + "a.png"]);

        server.respond(CDN + "a.png");
        await flushMicrotasks();
        expect(isShown(scene.getEntityById("a"))).toBe(true);
        expect(isShown(scene.getEntityById("b"))).toBe(true);
    });
});

describe("an image that finishes after the entity is removed", () => {

    const entityLogs = scene => logs.get(scene).filter(item => item.source === "entity");

    /** 最初のエンティティをシーンに足した直後に読み込みを取り消し、そのエンティティを返す */
    async function loadCanceledAfterAdd(json) {
        const scene = newFakeScene();
        server.files[BASE + "scene.json"] = { mapray_scene: "2.0", ...json };
        logs.set(scene, collectLogs(scene.viewer));
        const loader = new SceneLoader(scene, new URLResource(BASE + "scene.json"));
        const add = scene.addEntity.bind(scene);
        let added = null;
        scene.addEntity = entity => {
            add(entity);
            if (added === null) { added = entity; loader.cancel(); }
        };
        await loader.load().catch(() => {});
        return { scene, entity: added };
    }

    test("is not reflected in the drawing when the load is canceled", async () => {
        const { entity } = await loadCanceledAfterAdd({ entities: [icon("a", "a.png")] });
        const loaded = jest.spyOn(entity._primitive_producer, "onImageLoaded");

        server.respond(BASE + "a.png");
        await flushMicrotasks();

        expect(loaded).not.toHaveBeenCalled();
    });

    test("is not drawn and not logged when it is loaded after the load is canceled", async () => {
        const { scene, entity } = await loadCanceledAfterAdd({ entities: [icon("a", "a.png")] });

        server.respond(BASE + "a.png");
        await flushMicrotasks();

        expect(isShown(entity)).toBe(false);
        expect(entityLogs(scene)).toEqual([]);
    });

    test("of a dataset entity is not drawn when it is loaded after the load is canceled", async () => {
        const { entity } = await loadCanceledAfterAdd({ data: [{ id: "d", packets: [{ entities: [icon("b", "b.png")] }] }] });
        const loaded = jest.spyOn(entity._primitive_producer, "onImageLoaded");

        server.respond(BASE + "b.png");
        await flushMicrotasks();

        expect(loaded).not.toHaveBeenCalled();
        expect(isShown(entity)).toBe(false);
    });

    test("of a dataset entity is not logged when it fails after the load is canceled", async () => {
        const { scene } = await loadCanceledAfterAdd({ data: [{ id: "d", packets: [{ entities: [icon("b", "missing.png")] }] }] });

        server.respond(BASE + "missing.png", false);
        await settle();

        expect(entityLogs(scene)).toEqual([]);
        expect(unhandled).toEqual([]);
    });

    test("is not logged when it fails after the load is canceled", async () => {
        const { scene } = await loadCanceledAfterAdd({ entities: [icon("a", "missing.png")] });

        server.respond(BASE + "missing.png", false);
        await settle();

        expect(entityLogs(scene)).toEqual([]);
        expect(unhandled).toEqual([]);
    });

    test("is not logged when it fails after the application removed the entity", async () => {
        const scene = await load({ entities: [icon("a", "missing.png")] });
        scene.removeEntity(scene.getEntityById("a"));

        server.respond(BASE + "missing.png", false);
        await settle();

        expect(entityLogs(scene)).toEqual([]);
        expect(unhandled).toEqual([]);
    });

    test("is not logged when it fails after the application removed an entity of a dataset", async () => {
        const scene = await load({ data: [{ id: "d", packets: [{ entities: [icon("b", "missing.png")] }] }] });
        scene.removeEntity(scene.getEntityById("d/b"));

        server.respond(BASE + "missing.png", false);
        await settle();

        expect(entityLogs(scene)).toEqual([]);
        expect(unhandled).toEqual([]);
    });

    test("is still logged for the other entity sharing the image", async () => {
        const scene = await load({ entities: [icon("a", "missing.png"), icon("b", "missing.png")] });
        scene.removeEntity(scene.getEntityById("a"));

        server.respond(BASE + "missing.png", false);
        await settle();

        expect(server.urls()).toEqual([BASE + "missing.png"]);
        expect(entityLogs(scene).map(item => item.target)).toEqual([scene.getEntityById("b")]);
    });

    test("is not drawn when it is loaded after a packet deleted the entity", async () => {
        const scene = await load({ data: [{ id: "d", packets: [] }] });
        const dataset = scene.getDataset("d");
        await dataset.applyData({ entities: [icon("b", "b.png")] });
        const entity = scene.getEntityById("d/b");
        const loaded = jest.spyOn(entity._primitive_producer, "onImageLoaded");
        await dataset.applyData({ entities: [{ id: "b", delete: true }] });

        server.respond(BASE + "b.png");
        await flushMicrotasks();

        expect(loaded).not.toHaveBeenCalled();
        expect(isShown(entity)).toBe(false);
    });

    test("is not logged when it fails after a packet deleted the entity", async () => {
        const scene = await load({ data: [{ id: "d", packets: [] }] });
        const dataset = scene.getDataset("d");
        await dataset.applyData({ entities: [icon("b", "missing.png")] });
        await dataset.applyData({ entities: [{ id: "b", delete: true }] });

        server.respond(BASE + "missing.png", false);
        await settle();

        expect(entityLogs(scene)).toEqual([]);
    });

    test("is not logged when it fails after the dataset is removed", async () => {
        const scene = await load({ data: [{ id: "d", packets: [{ entities: [icon("b", "missing.png")] }] }] });
        scene.removeDataset("d");

        server.respond(BASE + "missing.png", false);
        await settle();

        expect(entityLogs(scene)).toEqual([]);
    });
});

test("an empty static image is invalid and the entity is not created", async () => {
    const scene = await load({ entities: [icon("a", ""), icon("b", "b.png")] });
    expect(scene.getEntityById("a")).toBeNull();
    expect(scene.entities).toEqual([scene.getEntityById("b")]);
});

test("loading the same scene file into another scene fetches the image separately", async () => {
    const scenes = await Promise.all([load({ entities: [icon("a", "a.png")] }), load({ entities: [icon("a", "a.png")] })]);
    expect(server.urls()).toEqual([BASE + "a.png", BASE + "a.png"]);

    server.respond(BASE + "a.png");
    await flushMicrotasks();
    expect(scenes.map(scene => isShown(scene.getEntityById("a")))).toEqual([true, true]);
});

test("images of a resource other than URLResource are not shared and the written string is the image", async () => {
    const scene = newFakeScene();
    const files = { "scene.json": { mapray_scene: "2.0", entities: [icon("a", "./a.png"), icon("b", "./a.png")] } };
    const base = new MemoryResource(files, "scene.json");
    const fetches = [];
    const resolve = base.resolveResource.bind(base);
    base.resolveResource = url => {
        const resource = resolve(url);
        resource.load = () => { fetches.push(url); return Promise.resolve(newLoadedImage()); };
        return resource;
    };
    collectLogs(scene.viewer);
    await new SceneLoader(scene, base).load();
    await flushMicrotasks();

    expect(fetches).toEqual(["./a.png", "./a.png"]);
    expect(scene.getEntityById("a").image).toBe("./a.png");
    expect(isShown(scene.getEntityById("a"))).toBe(true);
    expect(isShown(scene.getEntityById("b"))).toBe(true);
});

describe("#/image", () => {

    const EPOCH = "2026-09-25T09:00:00Z";
    const at = seconds => new Date(Date.parse(EPOCH) + seconds * 1000).toISOString();
    const step = (target, times, values) => ({ target, interpolation: "step", times, values });

    async function animated(entities, tracks, animation = {}, options = {}) {
        return await load({ entities, animations: [{ id: "motion", autoplay: true, ...animation, tracks }] }, options);
    }

    /** 表示中の画像の URL。何も表示していなければ null */
    const shownUrl = entity => isShown(entity) ? entity.entries[0].icon._image_src.url : null;

    test("a step track switches the image at each key frame, resolved against the scene file", async () => {
        const scene = await animated([icon("a", "a.png")], [step("a#/image", [0, 5], ["icons/x.png", "icons/y.png"])]);
        const a = scene.getEntityById("a");
        expect(a.image).toBe(BASE + "icons/x.png");
        server.respond(BASE + "icons/x.png");
        await flushMicrotasks();
        expect(shownUrl(a)).toBe(BASE + "icons/x.png");

        scene.global_clock.update(5);
        expect(a.image).toBe(BASE + "icons/y.png");
        server.respond(BASE + "icons/y.png");
        await flushMicrotasks();
        expect(shownUrl(a)).toBe(BASE + "icons/y.png");
    });

    test("the previous image is shown until the new image is loaded", async () => {
        const scene = await animated([icon("a", "a.png")], [step("a#/image", [0, 5], ["x.png", "y.png"])]);
        const a = scene.getEntityById("a");
        server.respond(BASE + "x.png");
        await flushMicrotasks();

        scene.global_clock.update(5);
        await flushMicrotasks();
        expect(shownUrl(a)).toBe(BASE + "x.png");

        server.respond(BASE + "y.png");
        await flushMicrotasks();
        expect(shownUrl(a)).toBe(BASE + "y.png");
    });

    test("only the image set last is shown even if an earlier image finishes later", async () => {
        const scene = await animated([icon("a", "a.png")], [step("a#/image", [0, 5, 10], ["x.png", "y.png", "z.png"])]);
        const a = scene.getEntityById("a");
        server.respond(BASE + "x.png");
        await flushMicrotasks();
        scene.global_clock.update(5);
        scene.global_clock.update(5);

        server.respond(BASE + "z.png");
        await flushMicrotasks();
        expect(shownUrl(a)).toBe(BASE + "z.png");
        server.respond(BASE + "y.png");
        await flushMicrotasks();
        expect(shownUrl(a)).toBe(BASE + "z.png");
    });

    test("a looping track fetches a finished image again when it returns, and seek goes back to an earlier image", async () => {
        const scene = await animated([icon("a", "a.png")], [step("a#/image", [0, 5], ["x.png", "y.png"])],
            { range: "loop", duration: 10 });
        const a = scene.getEntityById("a");
        server.respond(BASE + "x.png");
        await flushMicrotasks();
        scene.global_clock.update(6);
        server.respond(BASE + "y.png");
        await flushMicrotasks();

        scene.global_clock.update(5);
        expect(a.image).toBe(BASE + "x.png");
        expect(server.urls()).toEqual([BASE + "a.png", BASE + "x.png", BASE + "y.png", BASE + "x.png"]);
        expect(shownUrl(a)).toBe(BASE + "y.png");

        scene.getAnimation("motion").seek(7);
        expect(a.image).toBe(BASE + "y.png");
    });

    test("an image that cannot be loaded shows nothing and returning to it leaves no unhandled rejection", async () => {
        const scene = await animated([icon("a", "a.png")], [step("a#/image", [0, 5], ["missing.png", "y.png"])],
            { range: "loop", duration: 10 });
        const a = scene.getEntityById("a");
        for (let i = 0; i < 3; ++i) {
            server.respond(BASE + "missing.png", false);
            await flushMicrotasks();
            expect(isShown(a)).toBe(false);
            scene.global_clock.update(5);
            server.respond(BASE + "y.png");
            await flushMicrotasks();
            scene.global_clock.update(5);
        }
        await settle();
        expect(server.urls().filter(url => url === BASE + "missing.png")).toHaveLength(4);
        expect(unhandled).toEqual([]);
    });

    test("switching back to an image that is still loading and then failing logs once and leaves no unhandled rejection", async () => {
        const scene = await animated([icon("a", "a.png"), icon("b", "a.png")],
            [step("a#/image", [0, 5, 10], ["x.png", "y.png", "x.png"]), step("b#/image", [0], ["x.png"])]);
        scene.global_clock.update(5);
        scene.global_clock.update(5);

        server.respond(BASE + "x.png", false);
        server.respond(BASE + "y.png");
        await settle();

        expect(server.urls()).toEqual([BASE + "a.png", BASE + "x.png", BASE + "y.png"]);
        expect(isShown(scene.getEntityById("a"))).toBe(false);
        expect(unhandled).toEqual([]);
        const failures = logs.get(scene).filter(item => item.source === "entity" && item.level === "error");
        expect(failures.filter(item => item.target === scene.getEntityById("a"))).toHaveLength(1);
    });

    test("an image of a track rejected by the filter shows nothing and keeps the entity", async () => {
        const scene = await animated([icon("a", "a.png")], [step("a#/image", [0, 5], ["x.png", "rejected/y.png"])], {},
            { configure: resource => resource.setFilter(url => !url.includes("/rejected/")) });
        const a = scene.getEntityById("a");
        server.respond(BASE + "x.png");
        await flushMicrotasks();

        scene.global_clock.update(5);
        await settle();

        expect(scene.entities).toEqual([a]);
        expect(isShown(a)).toBe(false);
        expect(server.urls()).toEqual([BASE + "a.png", BASE + "x.png"]);
        expect(unhandled).toEqual([]);
    });

    test("an image that finishes while the application has removed the entity is shown after it is added back", async () => {
        const scene = await animated([icon("a", "a.png")], [step("a#/image", [0, 5], ["x.png", "y.png"])]);
        const a = scene.getEntityById("a");
        server.respond(BASE + "x.png");
        await flushMicrotasks();

        scene.removeEntity(a);
        scene.global_clock.update(5);
        server.respond(BASE + "y.png");
        await flushMicrotasks();
        scene.addEntity(a);

        expect(shownUrl(a)).toBe(BASE + "y.png");
    });

    test("the track keeps switching the image after the application removes the entity and adds it back", async () => {
        const scene = await animated([icon("a", "a.png")], [step("a#/image", [0, 5, 10], ["x.png", "y.png", "z.png"])]);
        const a = scene.getEntityById("a");
        server.respond(BASE + "x.png");
        await flushMicrotasks();

        scene.removeEntity(a);
        scene.global_clock.update(5);
        server.respond(BASE + "y.png");
        await flushMicrotasks();
        scene.addEntity(a);
        scene.global_clock.update(10);
        server.respond(BASE + "z.png");
        await flushMicrotasks();

        expect(shownUrl(a)).toBe(BASE + "z.png");
    });

    test("a failure while the application has removed the entity is not logged, and a failure after it is added back is", async () => {
        const scene = await animated([icon("a", "a.png")], [step("a#/image", [0, 5, 10], ["x.png", "y.png", "z.png"])]);
        const a = scene.getEntityById("a");
        server.respond(BASE + "x.png");
        await flushMicrotasks();

        scene.removeEntity(a);
        scene.global_clock.update(5);
        server.respond(BASE + "y.png", false);
        await settle();
        const failures = () => logs.get(scene).filter(item => item.source === "entity" && item.target === a);
        expect(failures()).toEqual([]);

        scene.addEntity(a);
        scene.global_clock.update(10);
        server.respond(BASE + "z.png", false);
        await settle();
        expect(failures()).toHaveLength(1);
    });

    test("crossing the loop end fetches only the image shown after it", async () => {
        const scene = await animated([icon("a", "a.png")], [step("a#/image", [0, 5, 10], ["x.png", "y.png", "z.png"])],
            { range: "loop", duration: 10 });
        const a = scene.getEntityById("a");
        scene.global_clock.update(8);
        for (let i = 0; i < 3; ++i) {
            scene.global_clock.update(4);
            expect(a.image).toBe(BASE + "x.png");
            scene.global_clock.update(6);
            expect(a.image).toBe(BASE + "y.png");
        }
        expect(server.urls()).not.toContain(BASE + "z.png");
    });

    test.each([
        ["SceneAnimation.seek()", { autoplay: false }, scene => scene.getAnimation("motion").seek(6)],
        ["global_clock.seek()", { autoplay: true }, scene => scene.global_clock.seek(6)],
    ])("a log listener that unbinds another track when an image is rejected does not break %s", async (_name, animation, seek) => {
        const scene = await load({
            global_clock: { autoplay: false },
            entities: [icon("a", "a.png"), icon("b", "a.png"), icon("c", "a.png")],
            animations: [{ id: "motion", ...animation, tracks: [
                step("a#/image", [0, 5], ["x.png", "rejected/y.png"]), step("b#/image", [0, 5], ["x.png", "y.png"]), step("c#/image", [0, 5], ["x.png", "y.png"]),
            ] }],
        }, { configure: resource => resource.setFilter(url => !url.includes("/rejected/")) });
        const a = scene.getEntityById("a");
        const unbound = [];
        scene.viewer.addEventListenerForLog(item => {
            if (item.target !== a) return;
            for (const id of ["b", "c"]) {
                scene.getEntityById(id).animation.unbindAllRecursively();
                unbound.push(id);
            }
        });

        expect(() => seek(scene)).not.toThrow();
        expect(unbound).toEqual(["b", "c"]);
        expect(isShown(a)).toBe(false);
    });

    describe("an image whose filter result changes for the same URL", () => {

        const X = "https://cdn.example.invalid/x.png";

        async function switchable() {
            let allowed = true;
            const scene = await animated([icon("a", X)], [step("a#/image", [0, 5], [X, X])], { autoplay: false },
                { configure: resource => resource.setFilter(() => allowed) });
            return { scene, a: scene.getEntityById("a"), allow: value => { allowed = value; } };
        }

        test("hides the shown image and logs once while the URL is rejected", async () => {
            const { scene, a, allow } = await switchable();
            server.respond(X);
            await flushMicrotasks();
            expect(isShown(a)).toBe(true);

            allow(false);
            scene.getAnimation("motion").seek(6);
            scene.getAnimation("motion").seek(0);
            await settle();

            expect(isShown(a)).toBe(false);
            const failures = logs.get(scene).filter(item => item.target === a && item.level === "error");
            expect(failures).toHaveLength(1);
        });

        test("starts loading once the rejected URL is allowed", async () => {
            const { scene, a, allow } = await switchable();
            server.respond(X);
            await flushMicrotasks();
            allow(false);
            scene.getAnimation("motion").seek(6);
            allow(true);
            scene.getAnimation("motion").seek(0);

            expect(server.urls()).toEqual([X, X]);
            server.respond(X);
            await flushMicrotasks();
            expect(isShown(a)).toBe(true);
        });
    });

    test("a track with an empty image is not bound and the static image remains", async () => {
        const scene = await animated([icon("a", "a.png")], [step("a#/image", [0, 5], ["x.png", ""])]);
        scene.global_clock.update(6);
        expect(scene.getEntityById("a").image).toBe(BASE + "a.png");
    });

    test("a track without step interpolation is not bound", async () => {
        const scene = await animated([icon("a", "a.png")], [{ target: "a#/image", times: [0, 5], values: ["x.png", "y.png"] }]);
        scene.global_clock.update(6);
        expect(scene.getEntityById("a").image).toBe(BASE + "a.png");
    });

    describe("samples", () => {

        test("samples in a data file switch the image in steps, resolved against the data file, and skip empty values", async () => {
            server.files[BASE + "data/d.json"] = { mapray_data: "2.0", packets: [{
                entities: [icon("b", "b.png")],
                samples: [
                    { target: "b#/image", time: at(4), value: "x.png" },
                    { target: "b#/image", time: at(8), value: "" },
                    { target: "b#/image", time: at(12), value: "y.png" },
                ],
            }] };
            const scene = await load({ global_clock: { epoch: EPOCH, end: 100, autoplay: false }, data: [{ id: "d", url: "data/d.json" }] });
            const b = scene.getEntityById("d/b");
            scene.global_clock.seek(9);
            expect(b.image).toBe(BASE + "data/x.png");
            scene.global_clock.seek(12);
            expect(b.image).toBe(BASE + "data/y.png");
            scene.global_clock.seek(5);
            expect(b.image).toBe(BASE + "data/x.png");
        });

        test("a failure while the application has removed an entity of a dataset is not logged, and a failure after it is added back is", async () => {
            const scene = await load({ global_clock: { epoch: EPOCH, end: 100, autoplay: false }, data: [{ id: "d", packets: [] }] });
            await scene.getDataset("d").applyData({
                entities: [icon("b", "b.png")],
                samples: [{ target: "b#/image", time: at(4), value: "y.png" }, { target: "b#/image", time: at(8), value: "z.png" }],
            });
            const b = scene.getEntityById("d/b");
            const failures = () => logs.get(scene).filter(item => item.source === "entity" && item.target === b);

            scene.removeEntity(b);
            scene.global_clock.seek(5);
            expect(b.image).toBe(BASE + "y.png");
            server.respond(BASE + "y.png", false);
            await settle();
            expect(failures()).toEqual([]);

            scene.addEntity(b);
            scene.global_clock.seek(9);
            expect(b.image).toBe(BASE + "z.png");
            server.respond(BASE + "z.png", false);
            await settle();
            expect(failures()).toHaveLength(1);
        });

        test("applyData samples resolve the image against the scene file", async () => {
            const scene = await load({ global_clock: { epoch: EPOCH, end: 100, autoplay: false }, data: [{ id: "d", packets: [] }] });
            const dataset = scene.getDataset("d");
            await dataset.applyData({ entities: [icon("b", "b.png")], samples: [{ target: "b#/image", time: at(4), value: "x.png" }] });
            scene.global_clock.seek(5);
            expect(scene.getEntityById("d/b").image).toBe(BASE + "x.png");
        });
    });
});
