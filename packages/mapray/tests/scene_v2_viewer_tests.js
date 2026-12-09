import Viewer from "../dist/es/Viewer";
import { loadScene, newFakeViewer, newFakeScene, captureWarnings } from "./helpers/scene_v2";

let warnings;
beforeEach(() => { warnings = captureWarnings(); });
afterEach(() => { warnings.restore(); });

test("SceneLoader applies viewer render mode and category visibility", async () => {
    const { viewer } = await loadScene({
        mapray_scene: "2.0",
        viewer: { render_mode: "wireframe", visibility: { ground: false, point_cloud: true } },
    });
    expect(viewer.render_mode).toBe(Viewer.RenderMode.WIREFRAME);
    expect(viewer.calls.setVisibility).toEqual([
        [Viewer.Category.GROUND, false],
        [Viewer.Category.ENTITY, true],
        [Viewer.Category.B3D_SCENE, true],
        [Viewer.Category.POINT_CLOUD, true],
    ]);
});

test("SceneLoader applies surface mode and visible defaults when viewer is omitted", async () => {
    const viewer = newFakeViewer();
    viewer.render_mode = Viewer.RenderMode.WIREFRAME;
    viewer.setVisibility(Viewer.Category.GROUND, false);
    viewer.calls.setVisibility.length = 0;
    const scene = newFakeScene(viewer);
    await loadScene({ mapray_scene: "2.0" }, { scene });
    expect(viewer.render_mode).toBe(Viewer.RenderMode.SURFACE);
    expect(viewer.visibility.get(Viewer.Category.GROUND)).toBe(true);
    expect(scene.viewer).toBe(viewer);
    expect(viewer.calls.setVisibility).toEqual([
        [Viewer.Category.GROUND, true],
        [Viewer.Category.ENTITY, true],
        [Viewer.Category.B3D_SCENE, true],
        [Viewer.Category.POINT_CLOUD, true],
    ]);
});

test("SceneLoader warns about invalid viewer values and keeps their defaults", async () => {
    const { viewer } = await loadScene({
        mapray_scene: "2.0",
        viewer: { render_mode: "hidden", visibility: { ground: "no", unknown: true } },
    });
    expect(viewer.render_mode).toBe(Viewer.RenderMode.SURFACE);
    expect(viewer.calls.setVisibility[0]).toEqual([Viewer.Category.GROUND, true]);
    expect(warnings.messages()).toHaveLength(3);
});

test("SceneLoader sends viewer validation and unknown-key warnings to the error listener", async () => {
    const warned = jest.fn();
    await loadScene({
        mapray_scene: "2.0",
        viewer: { render_mode: "hidden", extra: true },
    }, { warned });
    expect(warned.mock.calls.map(([message]) => message)).toEqual([
        "unknown key 'extra' in viewer is ignored",
        'unknown render_mode "hidden" is ignored',
    ]);
});

test.each([
    ["object", { toString: null }],
    ["array", ["wireframe"]],
])("SceneLoader warns about an invalid %s render mode and continues applying visibility", async (_label, value) => {
    const warned = jest.fn();
    const { viewer } = await loadScene({
        mapray_scene: "2.0",
        viewer: { render_mode: value, visibility: { ground: false } },
    }, { warned });
    expect(viewer.render_mode).toBe(Viewer.RenderMode.SURFACE);
    expect(viewer.visibility.get(Viewer.Category.GROUND)).toBe(false);
    expect(warned.mock.calls.map(([message]) => message)).toEqual([
        "unknown render_mode " + _label + " is ignored",
    ]);
});

test.each(["ground", "entity", "b3d_scene", "point_cloud"].flatMap(key => [
    [key, "object", { toString: null }],
    [key, "array", [false]],
]))("SceneLoader safely ignores an invalid %s visibility %s", async (key, _label, value) => {
    const warned = jest.fn();
    const { viewer, scene } = await loadScene({
        mapray_scene: "2.0",
        viewer: { visibility: { [key]: value } },
    }, { warned });
    expect(viewer.calls.setVisibility).toEqual([
        [Viewer.Category.GROUND, true],
        [Viewer.Category.ENTITY, true],
        [Viewer.Category.B3D_SCENE, true],
        [Viewer.Category.POINT_CLOUD, true],
    ]);
    expect(scene.has_scene_v2).toBe(true);
    expect(warned).toHaveBeenCalledTimes(1);
    expect(warned).toHaveBeenCalledWith("viewer.visibility." + key + " must be a boolean; ignored");
});
