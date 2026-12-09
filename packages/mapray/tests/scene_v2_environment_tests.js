import GeoMath, { GeoPoint } from "../dist/es/GeoMath";
import { loadScene, newFakeViewer, newFakeScene, captureWarnings, MemoryResource, listenSceneWarnings } from "./helpers/scene_v2";
import { DIGITS_TRIG } from "./helpers/numeric";
import SceneLoader from "../dist/es/SceneLoader";
import V2SceneBuilder from "../dist/es/scenev2/V2SceneBuilder";

const EPOCH = "2026-06-21T03:00:00Z";

let warnings;
beforeEach(() => { warnings = captureWarnings(); });
afterEach(() => { warnings.restore(); });

function sceneWithEnvironment() {
    const viewer = newFakeViewer();
    const state = { sky: true, ground: true, sun: true, moon: true, star: true };
    viewer.atmosphere = {
        setSkyVisibility(visible) { state.sky = visible; },
        setGroundVisibility(visible) { state.ground = visible; },
    };
    viewer.sunVisualizer = { setVisibility(visible) { state.sun = visible; } };
    viewer.moonVisualizer = { setVisibility(visible) { state.moon = visible; } };
    viewer.starVisualizer = { setVisibility(visible) { state.star = visible; } };
    return { scene: newFakeScene(viewer), viewer, state };
}

function subPoint(direction) {
    const point = new GeoPoint().setFromGocs(GeoMath.scale3(6378137, direction, GeoMath.createVector3()));
    return [point.longitude, point.latitude];
}

function expectWithin(actual, expected, tolerance) {
    expect(Math.abs(actual - expected)).toBeLessThan(tolerance);
}

test.each([
    ["object", { toString: null }],
    ["array", ["date"]],
])("SceneLoader warns about an invalid lighting %s and continues applying environment", async (label, value) => {
    const { scene, state } = sceneWithEnvironment();
    const warned = jest.fn();
    await loadScene({
        mapray_scene: "2.0",
        global_clock: { epoch: EPOCH },
        environment: { lighting: value, star: { visibility: false } },
    }, { scene, warned });
    expect(state).toEqual({ sky: true, ground: true, sun: false, moon: false, star: false });
    expect(warned.mock.calls.map(([message]) => message)).toEqual([
        'environment.lighting must be one of "camera", "date", "fixed" (got ' + label + '); using "camera"',
    ]);
});

test("V2SceneBuilder does not invoke custom conversion methods for invalid modes", async () => {
    const convert = jest.fn(() => { throw new Error("must not convert"); });
    const value = { toString: convert, toJSON: convert, [Symbol.toPrimitive]: convert };
    const scene = newFakeScene();
    const warned = listenSceneWarnings(scene.viewer);
    const builder = new V2SceneBuilder({
        scene,
        baseResource: new MemoryResource({}, "scene.json"),
        checkCancel: jest.fn(),
    }, {
        mapray_scene: "2.0",
        viewer: { render_mode: value },
        environment: { lighting: value },
    });
    await builder.build();
    expect(warned).toHaveBeenCalledTimes(2);
    expect(convert).not.toHaveBeenCalled();
});

test.each(["atmosphere", "sun", "moon", "star"].flatMap(key => [
    [key, "object", { toString: null }],
    [key, "array", [false]],
]))("SceneLoader safely ignores an invalid %s visibility %s", async (key, _label, value) => {
    const { scene, state } = sceneWithEnvironment();
    const warned = jest.fn();
    await loadScene({
        mapray_scene: "2.0",
        global_clock: { epoch: EPOCH },
        environment: { lighting: "date", [key]: { visibility: value } },
    }, { scene, warned });
    expect(state).toEqual({ sky: true, ground: true, sun: true, moon: true, star: true });
    expect(scene.has_scene_v2).toBe(true);
    expect(warned).toHaveBeenCalledTimes(1);
    expect(warned).toHaveBeenCalledWith("environment." + key + ".visibility must be a boolean; ignored");
});

test.each([
    ["viewer", { viewer: { render_mode: "invalid" } }],
    ["environment", { environment: { lighting: "invalid" } }],
    ["camera", { camera: { extra: true, position: [135, 12, 1000000] } }],
])("SceneLoader stops applying %s settings when its warning handler cancels", async (section, settings) => {
    const { scene, viewer } = sceneWithEnvironment();
    const camera = {
        setCameraPosition: jest.fn(),
        setLookAtPosition: jest.fn(),
        setCameraParameter: jest.fn(),
    };
    const warned = jest.fn(() => loader.cancel());
    listenSceneWarnings(scene.viewer, warned);
    const loader = new SceneLoader(scene, new MemoryResource({
        "scene.json": { mapray_scene: "2.0", ...settings },
    }, "scene.json"), { camera });
    await expect(loader.load()).rejects.toThrow("canceled");
    expect(warned).toHaveBeenCalledTimes(1);
    expect(scene.has_scene_v2).toBe(false);
    expect(camera.setCameraPosition).not.toHaveBeenCalled();
    expect(camera.setLookAtPosition).not.toHaveBeenCalled();
    expect(camera.setCameraParameter).not.toHaveBeenCalled();
    if (section === "viewer") expect(viewer.calls.setVisibility).toEqual([]);
    if (section !== "camera") expect(viewer.calls.sunDirections).toEqual([]);
    expect(warnings.messages()).toEqual([]);
});

test("SceneLoader applies environment defaults without displaying sun or moon discs", async () => {
    const { scene, state } = sceneWithEnvironment();
    await loadScene({ mapray_scene: "2.0", global_clock: { epoch: EPOCH } }, { scene });
    expect(state).toEqual({ sky: true, ground: true, sun: false, moon: false, star: true });
    expect(warnings.messages()).toEqual([]);
});

test("camera lighting initializes from the viewer when environment and camera are omitted", async () => {
    const { scene, viewer } = sceneWithEnvironment();
    await loadScene({ mapray_scene: "2.0", global_clock: { autoplay: false } }, { scene });
    expect(viewer.calls.sunDirections).toHaveLength(1);
    const expected = GeoMath.normalize3([1, 2, 3], GeoMath.createVector3());
    expected.forEach((component, index) => {
        expect(viewer.calls.sunDirections[0][index]).toBeCloseTo(component, DIGITS_TRIG);
    });
    expect(warnings.messages()).toEqual([]);
});

test("atmosphere visibility changes sky and ground independently of lighting mode", async () => {
    const { scene, state } = sceneWithEnvironment();
    await loadScene({
        mapray_scene: "2.0",
        global_clock: { epoch: EPOCH },
        environment: { lighting: "date", atmosphere: { visibility: false }, moon: { visibility: false }, star: { visibility: false } },
    }, { scene });
    expect(state).toEqual({ sky: false, ground: false, sun: true, moon: false, star: false });
});

test("date lighting follows the global clock including seek", async () => {
    const { scene, viewer } = sceneWithEnvironment();
    await loadScene({
        mapray_scene: "2.0",
        global_clock: { epoch: EPOCH, autoplay: false },
        environment: { lighting: "date" },
    }, { scene });
    expect(viewer.calls.sunDirections.length).toBeGreaterThan(0);
    expectWithin(subPoint(viewer.calls.sunDirections.at(-1))[0], 135.4, 0.3);
    const moonCount = viewer.calls.moonDirections.length;
    scene.global_clock.seek(6 * 3600);
    expectWithin(subPoint(viewer.calls.sunDirections.at(-1))[0], 45.4, 0.3);
    expect(viewer.calls.moonDirections).toHaveLength(moonCount + 1);
});

test("date lighting follows the time that seek applies within the clock range, not the given time", async () => {
    const { scene, viewer } = sceneWithEnvironment();
    await loadScene({
        mapray_scene: "2.0",
        global_clock: { epoch: EPOCH, start: 0, end: 6 * 3600, autoplay: false },
        environment: { lighting: "date" },
    }, { scene });
    scene.global_clock.seek(12 * 3600);
    expect(scene.global_clock.time).toBe(12 * 3600);
    expectWithin(subPoint(viewer.calls.sunDirections.at(-1))[0], 45.4, 0.3);
    scene.global_clock.seek(NaN);
    expect(scene.global_clock.time).toBeNaN();
    expectWithin(subPoint(viewer.calls.sunDirections.at(-1))[0], 135.4, 0.3);
});

test("date lighting keeps updating after a published clock warning cancels the loader", async () => {
    const { scene, viewer } = sceneWithEnvironment();
    let loader;
    const warned = jest.fn(() => loader.cancel());
    ({ loader } = await loadScene({
        mapray_scene: "2.0",
        global_clock: { epoch: EPOCH, autoplay: false },
        environment: { lighting: "date" },
    }, { scene, warned }));
    expect(() => scene.global_clock.update(-1)).not.toThrow();
    expect(warned).toHaveBeenCalledTimes(1);
    const count = viewer.calls.sunDirections.length;
    expect(() => scene.global_clock.seek(6 * 3600)).not.toThrow();
    expect(viewer.calls.sunDirections).toHaveLength(count + 1);
    expectWithin(subPoint(viewer.calls.sunDirections.at(-1))[0], 45.4, 0.3);
    expect(scene.has_scene_v2).toBe(true);
});

test("date lighting uses the synchronized realtime after terrain loading", async () => {
    const now = jest.spyOn(Date, "now").mockReturnValue(Date.parse(EPOCH));
    try {
        const { scene, viewer } = sceneWithEnvironment();
        const onLoadDem = jest.fn(() => {
            now.mockReturnValue(Date.parse("2026-06-21T09:00:00Z"));
        });
        await loadScene({
            mapray_scene: "2.0",
            global_clock: { mode: "realtime" },
            terrain: { layers: [{ type: "flat" }] },
            environment: { lighting: "date" },
        }, { scene, loaderOptions: { onLoadDem } });
        expect(onLoadDem).toHaveBeenCalledTimes(1);
        expect(viewer.calls.sunDirections).toHaveLength(1);
        expectWithin(subPoint(viewer.calls.sunDirections[0])[0], 45.4, 0.3);
        expect(scene.global_clock.date.toISOString()).toBe("2026-06-21T09:00:00.000Z");
    } finally {
        now.mockRestore();
    }
});

test("date lighting falls back to camera lighting when the clock has no date", async () => {
    const { scene, state } = sceneWithEnvironment();
    await loadScene({ mapray_scene: "2.0", environment: { lighting: "date" } }, { scene });
    expect(state).toEqual({ sky: true, ground: true, sun: false, moon: false, star: true });
    expect(warnings.some('environment.lighting "date" follows the date of the global clock')).toBe(true);
});

test.each([
    ["at the Earth center radius", -GeoMath.EARTH_RADIUS],
    ["below the Earth center radius", -2 * GeoMath.EARTH_RADIUS],
    ["above the surface", 1000000],
])("camera lighting initializes from longitude and latitude with altitude %s", async (_label, altitude) => {
    const { scene, viewer } = sceneWithEnvironment();
    const camera = {
        setCameraPosition: jest.fn(),
        setLookAtPosition: jest.fn(),
        setCameraParameter: jest.fn(),
    };
    await loadScene({
        mapray_scene: "2.0",
        camera: { position: [135, 12, altitude] },
    }, { scene, loaderOptions: { camera } });
    expect(viewer.calls.sunDirections).toHaveLength(1);
    const [longitude, latitude] = subPoint(viewer.calls.sunDirections[0]);
    expectWithin(longitude, 135, 0.01);
    expectWithin(latitude, 12, 0.01);
    expect(warnings.messages()).toEqual([]);
});

test("camera lighting follows the camera position on every clock update", async () => {
    const { scene, viewer } = sceneWithEnvironment();
    const camera = {
        setCameraPosition: jest.fn(),
        setLookAtPosition: jest.fn(),
        setCameraParameter: jest.fn(),
    };
    await loadScene({
        mapray_scene: "2.0",
        global_clock: { epoch: EPOCH, autoplay: false },
        camera: { position: [135, 12, 1000000] },
    }, { scene, loaderOptions: { camera } });
    expectWithin(subPoint(viewer.calls.sunDirections.at(-1))[0], 135, 0.01);
    const position = new GeoPoint(-60, 45, 2000000).getAsGocs(GeoMath.createVector3());
    viewer.camera.view_to_gocs = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, ...position, 1];
    scene.global_clock.update(0.016);
    const [longitude, latitude] = subPoint(viewer.calls.sunDirections.at(-1));
    expectWithin(longitude, -60, 0.01);
    expectWithin(latitude, 44.8, 0.3);
    expect(viewer.calls.moonDirections).toEqual([]);
});

test("camera lighting ignores the JSON camera position when no camera target is provided", async () => {
    const { scene, viewer } = sceneWithEnvironment();
    await loadScene({
        mapray_scene: "2.0",
        global_clock: { autoplay: false },
        camera: { position: [135, 12, 1000000] },
    }, { scene });
    expect(viewer.calls.sunDirections).toHaveLength(1);
    expect(warnings.messages()).toEqual([
        "mapray: camera section requires SceneLoader.Option.camera (e.g. the StandardUIViewer); ignored",
    ]);
    const expected = GeoMath.normalize3([1, 2, 3], GeoMath.createVector3());
    expected.forEach((component, index) => {
        expect(viewer.calls.sunDirections[0][index]).toBeCloseTo(component, DIGITS_TRIG);
    });
});

test("fixed lighting positions sun and moon once and leaves later changes to the application", async () => {
    const { scene, viewer, state } = sceneWithEnvironment();
    await loadScene({
        mapray_scene: "2.0",
        global_clock: { epoch: EPOCH },
        environment: { lighting: "fixed", sun: { subsolar_point: [135, 23.4] }, moon: { sublunar_point: [-45, -10] } },
    }, { scene });
    expectWithin(subPoint(viewer.calls.sunDirections.at(-1))[0], 135, 1e-6);
    expectWithin(subPoint(viewer.calls.sunDirections.at(-1))[1], 23.4, 1e-6);
    expectWithin(subPoint(viewer.calls.moonDirections[0])[0], -45, 1e-6);
    expect(state).toEqual({ sky: true, ground: true, sun: true, moon: true, star: true });
    const sunCount = viewer.calls.sunDirections.length;
    viewer.camera.view_to_gocs = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 1e7, 0, 0, 1];
    scene.global_clock.update(1);
    scene.global_clock.seek(3600);
    expect(viewer.calls.sunDirections).toHaveLength(sunCount);
    expect(warnings.messages()).toEqual([]);
});

test("fixed lighting hides the moon without a sublunar point", async () => {
    const valid = sceneWithEnvironment();
    await loadScene({
        mapray_scene: "2.0",
        environment: { lighting: "fixed", sun: { subsolar_point: [15, 23] } },
    }, { scene: valid.scene });
    expect(valid.state).toEqual({ sky: true, ground: true, sun: true, moon: false, star: true });
    expect(warnings.messages()).toEqual([]);
});

test("fixed lighting preserves application moon illuminance without a sublunar point", async () => {
    const { scene, viewer } = sceneWithEnvironment();
    const illuminance = 0.73;
    viewer.moon.setIlluminance(illuminance);
    await loadScene({
        mapray_scene: "2.0",
        environment: { lighting: "fixed", sun: { subsolar_point: [15, 23] } },
    }, { scene });
    expect(viewer.moon.illuminance).toBe(illuminance);
});

test("fixed lighting falls back to camera lighting without a subsolar point", async () => {
    const invalid = sceneWithEnvironment();
    await loadScene({ mapray_scene: "2.0", environment: { lighting: "fixed" } }, { scene: invalid.scene });
    expect(invalid.state).toEqual({ sky: true, ground: true, sun: false, moon: false, star: true });
    expect(warnings.some('environment.lighting "fixed" requires environment.sun.subsolar_point; using "camera"')).toBe(true);
});

test("fixed sun points are ignored for other lighting modes", async () => {
    const { scene } = sceneWithEnvironment();
    await loadScene({
        mapray_scene: "2.0",
        global_clock: { epoch: EPOCH },
        environment: {
            lighting: "date",
            sun: { subsolar_point: [15, 23] },
        },
    }, { scene });
    expect(warnings.some('environment.sun.subsolar_point is used only with lighting "fixed"; ignored')).toBe(true);
});

test("invalid latitude in the moon sublunar point is warned", async () => {
    const { scene } = sceneWithEnvironment();
    await loadScene({
        mapray_scene: "2.0",
        environment: {
            lighting: "fixed",
            sun: { subsolar_point: [15, 23] },
            moon: { sublunar_point: [-45, 100] },
        },
    }, { scene });
    expect(warnings.messages()).toEqual([
        "mapray: environment.moon.sublunar_point must be [longitude, latitude] (latitude in [-90, 90]); ignored",
    ]);
});

test("environment and camera mode warnings are delivered to the loader", async () => {
    const warned = jest.fn();
    const { scene } = sceneWithEnvironment();
    await loadScene({
        mapray_scene: "2.0",
        environment: { lighting: "invalid", extra: true },
    }, { scene, warned });
    expect(warned.mock.calls.map(([message]) => message)).toEqual([
        "unknown key 'extra' in environment is ignored",
        'environment.lighting must be one of "camera", "date", "fixed" (got "invalid"); using "camera"',
    ]);
    expect(warnings.messages()).toEqual([]);
});

test("lighting and visualizers are warned when the viewer lacks their components", async () => {
    await loadScene({ mapray_scene: "2.0", global_clock: { epoch: EPOCH } });
    expect(warnings.messages()).toEqual([]);
    await loadScene({
        mapray_scene: "2.0",
        global_clock: { epoch: EPOCH },
        environment: { lighting: "date", sun: {}, star: {} },
    });
    expect(warnings.some('atmosphere is not set in the viewer (environment.lighting "date" needs it)')).toBe(true);
    expect(warnings.some("sun visualizer is not set in the viewer")).toBe(true);
    expect(warnings.some("star visualizer is not set in the viewer")).toBe(true);
});
