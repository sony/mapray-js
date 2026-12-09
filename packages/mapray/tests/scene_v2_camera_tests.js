import SceneLoader from "../dist/es/SceneLoader";
import { applyCamera } from "../dist/es/scenev2/CameraHandler";
import { loadScene, captureWarnings, newFakeScene, MemoryResource } from "./helpers/scene_v2";
import { createDeferred } from "./helpers/async";

let warnings;
beforeEach(() => { warnings = captureWarnings(); });
afterEach(() => { warnings.restore(); });

function newCameraTarget() {
    return {
        calls: { position: [], lookAt: [], parameter: [], order: [] },
        setCameraPosition(position) {
            this.calls.position.push(position);
            this.calls.order.push("position");
        },
        setLookAtPosition(position) {
            this.calls.lookAt.push(position);
            this.calls.order.push("look_at");
        },
        setCameraParameter(parameter) {
            this.calls.parameter.push(parameter);
            this.calls.order.push("parameter");
        },
        getCameraParameter() { return { fov: 46, near: 10, far: 1000000 }; },
    };
}

test.each(["position", "look_at", "near", "far"].flatMap(key => [
    [key, "object", { toString: null }],
    [key, "array", ["invalid"]],
]))("SceneLoader safely ignores an invalid camera %s %s and applies later parameters", async (key, _label, value) => {
    const camera = newCameraTarget();
    const warned = jest.fn();
    const { scene } = await loadScene({
        mapray_scene: "2.0",
        camera: { [key]: value, fov: 53 },
    }, { loaderOptions: { camera }, warned });
    expect(camera.calls.parameter).toEqual([{ fov: 53 }]);
    expect(scene.has_scene_v2).toBe(true);
    expect(warned).toHaveBeenCalledTimes(1);
    expect(warned.mock.calls[0][0]).toContain("camera." + key + " must be");
});

test.each([
    ["object", { toString: null }],
    ["array", [53]],
])("SceneLoader safely ignores an invalid camera fov %s and applies clipping planes", async (_label, value) => {
    const camera = newCameraTarget();
    const warned = jest.fn();
    const { scene } = await loadScene({
        mapray_scene: "2.0",
        camera: { fov: value, near: 20, far: 900000 },
    }, { loaderOptions: { camera }, warned });
    expect(camera.calls.parameter).toEqual([{ near: 20, far: 900000 }]);
    expect(scene.has_scene_v2).toBe(true);
    expect(warned).toHaveBeenCalledTimes(1);
    expect(warned).toHaveBeenCalledWith("camera.fov must be a number in (0, 180); ignored");
});

test("SceneLoader moves the camera before the data files are loaded", async () => {
    const requested = createDeferred();
    const gate = createDeferred();
    class Gated extends MemoryResource {
        async load() {
            if (this.name === "data.json") {
                requested.resolve();
                await gate.promise;
            }
            return super.load();
        }
        resolveResource(url) { return new Gated(this.files, url.replace(/^\.\//, "")); }
    }
    const camera = newCameraTarget();
    const loader = new SceneLoader(newFakeScene(), new Gated({
        "scene.json": { mapray_scene: "2.0", camera: { position: [-74, 40.7, 5000] }, data: [{ id: "d", url: "./data.json" }] },
        "data.json": { mapray_data: "2.0", packets: [] },
    }, "scene.json"), { camera });

    const loading = loader.load();
    // load が先に失敗した場合は、取得の要求を待たずにその失敗でテストを落とす。
    await Promise.race([requested.promise, loading]);
    expect(camera.calls.position).toEqual([{ longitude: -74, latitude: 40.7, height: 5000 }]);
    gate.resolve();
    await loading;
    expect(camera.calls.position).toHaveLength(1);
    expect(warnings.messages()).toEqual([]);
});

test("applyCamera sets position, look-at, then camera parameters", () => {
    const camera = newCameraTarget();
    applyCamera({
        position: [139.76, 35.64, 800],
        look_at: [139.7454, 35.6586, 150],
        fov: 50,
        near: 20,
        far: 900000,
    }, camera);
    expect(camera.calls).toEqual({
        position: [{ longitude: 139.76, latitude: 35.64, height: 800 }],
        lookAt: [{ longitude: 139.7454, latitude: 35.6586, height: 150 }],
        parameter: [{ fov: 50, near: 20, far: 900000 }],
        order: ["position", "look_at", "parameter"],
    });
});

test("applyCamera ignores near and far that are written out of order and still applies fov", () => {
    const camera = newCameraTarget();
    applyCamera({ fov: 50, near: 900000, far: 20 }, camera);
    expect(camera.calls.parameter).toEqual([{ fov: 50 }]);
    expect(warnings.messages()).toEqual(["mapray: scene v2: camera.near must be less than camera.far; near and far ignored"]);
});

test("applyCamera rejects near and far values that conflict with the current camera", () => {
    const camera = newCameraTarget();
    applyCamera({ near: 1200000 }, camera);
    expect(camera.calls.parameter).toEqual([]);
    expect(warnings.messages()).toEqual(["mapray: scene v2: camera.near must be less than camera.far; near and far ignored"]);
});

test.each([
    ["near", "without a getter", undefined],
    ["far", "without a getter", undefined],
    ["near", "without the current far value", () => ({ near: 10 })],
    ["far", "without the current near value", () => ({ far: 1000000 })],
    ["near", "with a nonfinite current far value", () => ({ far: Infinity })],
    ["far", "with a nonpositive current near value", () => ({ near: -10 })],
])("applyCamera ignores a single %s setting %s", (key, _label, getter) => {
    const camera = newCameraTarget();
    camera.getCameraParameter = getter;
    const warning = jest.fn();
    applyCamera({ [key]: 100, fov: 50 }, camera, warning);
    expect(camera.calls.parameter).toEqual([{ fov: 50 }]);
    expect(warning).toHaveBeenCalledTimes(1);
    expect(warning).toHaveBeenCalledWith(
        "camera.near and camera.far require valid current values when only one is specified; near and far ignored", expect.any(String), expect.any(String));
});

test.each([["near", 20], ["far", 900000]])("applyCamera accepts a valid single %s setting", (key, value) => {
    const camera = newCameraTarget();
    applyCamera({ [key]: value }, camera);
    expect(camera.calls.parameter).toEqual([{ [key]: value }]);
    expect(warnings.messages()).toEqual([]);
});

test("applyCamera accepts both clipping planes without a getter", () => {
    const camera = newCameraTarget();
    camera.getCameraParameter = undefined;
    applyCamera({ near: 20, far: 900000 }, camera);
    expect(camera.calls.parameter).toEqual([{ near: 20, far: 900000 }]);
    expect(warnings.messages()).toEqual([]);
});

test("applyCamera warns when no camera target is provided", () => {
    applyCamera({ position: [139.76, 35.64, 800] }, undefined);
    expect(warnings.messages()).toEqual([
        "mapray: scene v2: camera section requires SceneLoader.Option.camera (e.g. the StandardUIViewer); ignored",
    ]);
});

test("SceneLoader sends camera validation and unknown-key warnings to the error listener", async () => {
    const warned = jest.fn();
    await loadScene({
        mapray_scene: "2.0",
        camera: { position: [139.76, 35.64, 800], orientation: {}, fov: 180 },
    }, { loaderOptions: { camera: newCameraTarget() }, warned });
    expect(warned.mock.calls.map(([message]) => message)).toEqual([
        "unknown key 'orientation' in camera is ignored",
        "camera.fov must be a number in (0, 180); ignored",
    ]);
    expect(warnings.messages()).toEqual([]);
});
