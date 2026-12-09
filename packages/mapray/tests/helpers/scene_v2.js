import Resource from "../../dist/es/Resource";
import SceneLoader from "../../dist/es/SceneLoader";
import Scene from "../../dist/es/Scene";
import Viewer from "../../dist/es/Viewer";
import { withLogger } from "./logs";


export class MemoryResource extends Resource {
    constructor(files, name) {
        super();
        this.files = files;
        this.name = name;
    }

    async load() {
        if (!(this.name in this.files)) throw new Error("not found: " + this.name);
        return JSON.parse(JSON.stringify(this.files[this.name]));
    }

    resolveResource(url) {
        return new MemoryResource(this.files, url.replace(/^\.\//, ""));
    }
}


export function newFakeViewer() {
    const calls = { demAdd: [], setVisibility: [], sunDirections: [], moonDirections: [] };
    const visibility = new Map();
    return withLogger({
        calls,
        visibility,
        render_mode: Viewer.RenderMode.SURFACE,
        material_cache: {},
        camera: {
            view_to_gocs: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 1, 2, 3, 1],
        },
        sun: {
            setSunDirection(direction) { calls.sunDirections.push(Array.from(direction)); },
        },
        moon: {
            illuminance: 0.4,
            setMoonDirection(direction) { calls.moonDirections.push(Array.from(direction)); },
            setIlluminance(value) { this.illuminance = value; },
        },
        setVisibility(category, visible) {
            calls.setVisibility.push([category, visible]);
            visibility.set(category, visible);
        },
        dem_layers: {
            indexOf(layer) { return calls.demAdd.indexOf(layer); },
            remove(layer) {
                const index = calls.demAdd.indexOf(layer);
                if (index >= 0) calls.demAdd.splice(index, 1);
            },
            async add(provider) {
                const layer = { visibility: true, provider };
                calls.demAdd.push(layer);
                return layer;
            },
        },
    });
}


export function newFakeScene(viewer = newFakeViewer()) {
    const scene = {
        glenv: {},
        viewer,
        entities: [],
        get num_entities() { return this.entities.length; },
        getEntity(index) { return this.entities[index]; },
        addEntity(entity) {
            this.entities.push(entity);
            entity.onAttach();
        },
        removeEntity(entity) {
            const index = this.entities.indexOf(entity);
            if (index >= 0) {
                entity.onDetach();
                this.entities.splice(index, 1);
            }
        },
        addLoader() {},
        removeLoader() {},
        _viewer: viewer,
    };
    for (const name of ["log", "setSceneV2", "has_scene_v2", "global_clock", "updateGlobalClock", "getEntityById", "getEntityId", "getModel", "getAnimation", "getDataset", "addDataset", "removeDataset"]) {
        Object.defineProperty(scene, name, Object.getOwnPropertyDescriptor(Scene.prototype, name));
    }
    return scene;
}

export function newFakeCamera() {
    return { calls: [] };
}


/**
 * viewer に届いたシーンファイル由来 (source "scene_file") のログの文を fn に渡す
 *
 * @returns fn
 */
export function listenSceneWarnings(viewer, fn = jest.fn()) {
    viewer.addEventListenerForLog(info => {
        if (info.source === "scene_file") fn(info.message);
    });
    return fn;
}


/**
 * @param options.warned  シーンファイル v2 の警告を受け取る関数 ({@link listenSceneWarnings})
 */
export async function loadScene(json, options = {}) {
    const scene = options.scene ?? newFakeScene();
    if (options.warned) listenSceneWarnings(scene.viewer, options.warned);
    const files = { "scene.json": json, ...(options.files ?? {}) };
    const loader = new SceneLoader(scene, new MemoryResource(files, "scene.json"), options.loaderOptions ?? {});
    await loader.load();
    return { loader, scene, viewer: scene.viewer };
}


export function captureWarnings() {
    const spy = jest.spyOn(console, "warn").mockImplementation(() => {});
    return {
        messages() { return spy.mock.calls.map(call => String(call[0])); },
        some(text) { return spy.mock.calls.some(call => String(call[0]).includes(text)); },
        restore() { spy.mockRestore(); },
    };
}


/**
 * 読み込みを終えた画像の代わり
 *
 * jsdom の img は読み込まれないので、naturalWidth・naturalHeight を与える (ImageIconEntity は読み込みの終わっていない img を表示しない)。
 */
export function newLoadedImage() {
    const image = document.createElement("img");
    Object.defineProperty(image, "naturalWidth", { value: 1 });
    Object.defineProperty(image, "naturalHeight", { value: 1 });
    return image;
}
