import SceneLoader from "../dist/es/SceneLoader";
import { captureWarnings, loadScene, MemoryResource, newFakeScene, listenSceneWarnings } from "./helpers/scene_v2";

let warnings;
beforeEach(() => { warnings = captureWarnings(); });
afterEach(() => { warnings.restore(); });

test.each([null, [], "clock"])("an invalid global clock section %j uses the default clock", async value => {
    const { scene } = await loadScene({ mapray_scene: "2.0", global_clock: value });
    expect(scene.global_clock.time).toBe(0);
    expect(warnings.some("global_clock must be an object; ignored")).toBe(true);
});

test.each([
    ["epoch", "2026-09-25T09:00:00", "epoch", undefined],
    ["start", "12", "start", 0],
    ["end", Infinity, "end", Infinity],
    ["range", "repeat", "range", "clamp"],
    ["autoplay", "false", "playing", true],
    ["mode", "live", "mode", "playback"],
])("invalid %s uses its default and warns", async (key, value, property, expected) => {
    // MemoryResource round-trips JSON, so non-finite JSON values become null.
    const { scene } = await loadScene({ mapray_scene: "2.0", global_clock: { [key]: value } });
    expect(scene.global_clock[property]).toBe(expected);
    expect(warnings.messages()).toHaveLength(1);
});

test("unknown clock keys warn while comments are accepted", async () => {
    await loadScene({ mapray_scene: "2.0", global_clock: { $comment: "clock", multiplier: 3 } });
    expect(warnings.messages()).toEqual(["mapray: unknown key 'multiplier' in global_clock is ignored"]);
});

test.each(["mode", "range", "epoch"])("invalid object and array values for %s warn without rejecting load", async key => {
    for (const value of [{ toString: null }, [{ toString: null }]]) {
        const warned = jest.fn();
        const { scene } = await loadScene({ mapray_scene: "2.0", global_clock: { [key]: value } },
            { warned });
        expect([scene.global_clock.mode, scene.global_clock.range, scene.global_clock.epoch])
            .toEqual(["playback", "clamp", undefined]);
        expect(warned).toHaveBeenCalledTimes(1);
    }
});

test("clock parsing warnings use the loader sink", async () => {
    const warned = jest.fn();
    await loadScene({ mapray_scene: "2.0", global_clock: { unknown: true, start: "12" } },
        { warned });
    expect(warned.mock.calls.map(([message]) => message)).toEqual([
        "unknown key 'unknown' in global_clock is ignored",
        "global_clock.start must be a number; ignored",
    ]);
    expect(warnings.messages()).toEqual([]);
});

test("an empty animation section is accepted", async () => {
    await loadScene({ mapray_scene: "2.0", animations: [] });
    expect(warnings.messages()).toEqual([]);
});

test("the scene has no clock until loading completes", async () => {
    const scene = newFakeScene();
    expect(scene.global_clock).toBeUndefined();
    const loading = loadScene({ mapray_scene: "2.0", global_clock: { start: 7 } }, { scene });
    scene.updateGlobalClock(3);
    expect(scene.global_clock).toBeUndefined();
    await loading;
    expect(scene.global_clock.time).toBe(7);
});

test("a canceled load does not publish its clock", async () => {
    const log = jest.spyOn(console, "log").mockImplementation(() => {});
    const scene = newFakeScene();
    let loader;
    listenSceneWarnings(scene.viewer, () => loader.cancel());
    loader = new SceneLoader(scene, new MemoryResource(
        { "scene.json": { mapray_scene: "2.0", global_clock: { unknown: true } } }, "scene.json",
    ));
    try {
        await expect(loader.load()).rejects.toThrow(/canceled/);
        expect(log).not.toHaveBeenCalled();
        expect(scene.global_clock).toBeUndefined();
    } finally {
        log.mockRestore();
    }
});

test("a v1 scene never acquires a global clock", async () => {
    const { scene } = await loadScene({ entity_list: [] });
    scene.updateGlobalClock(3);
    expect(scene.global_clock).toBeUndefined();
});

test("scene updates advance the loaded global clock", async () => {
    const { scene } = await loadScene({ mapray_scene: "2.0", global_clock: { start: 7 } });
    scene.updateGlobalClock(2.5);
    // Seven initial seconds plus 2.5 elapsed seconds.
    expect(scene.global_clock.time).toBe(9.5);
});
