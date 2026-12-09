import { loadScene, captureWarnings } from "./helpers/scene_v2";
import { parseTrack } from "../dist/es/scenev2/track_parser";

const line = id => ({ id, type: "marker_line", points: [139, 35, 12, 140, 36, 23], line_width: 7 });
const track = (extra = {}) => ({ target: "a#/line_width", times: [0, 4], values: [2, 10], ...extra });
async function build(animations, extra = {}) {
    return (await loadScene({ mapray_scene: "2.0", entities: [line("a")], animations, ...extra })).scene;
}
let warnings;
beforeEach(() => { warnings = captureWarnings(); });
afterEach(() => { warnings.restore(); });

test.each([[-1, 3], [1, 1], [3, 1], [], [NaN], [Infinity], ["2026-10-01T09:00:00Z"]].map(value => [value]))(
    "Invalid track times %p skip the track",
    async times => {
        const scene = await build([{ id: "x", tracks: [track({ times })] }]);
        expect(scene.getEntityById("a").getLineWidth()).toBe(7);
        expect(warnings.messages()).toHaveLength(1);
    },
);

test.each([undefined, "values", [], [2], [2, [3, 4]], [2, Infinity], [[1, 2], [3, 4, 5]]].map(value => [value]))(
    "Invalid track values %p skip the track",
    async values => {
        const scene = await build([{ id: "x", tracks: [track({ values })] }]);
        expect(scene.getEntityById("a").getLineWidth()).toBe(7);
        expect(warnings.messages()).toHaveLength(1);
    },
);

test.each(["a#/visibility", "@camera#/position", "@layer:x#/opacity", "a#/nodes/Rotor/orientation", "missing#/line_width", "d/a#/line_width"])(
    "Unsupported target %s warns and leaves other tracks active",
    async target => {
        const scene = await build([{ id: "x", tracks: [track({ target }), track()] }]);
        expect(scene.getEntityById("a").getLineWidth()).toBe(2);
        expect(warnings.messages()).toHaveLength(1);
    },
);

test.each(["cubic", "slerp", {}, ["linear"]].map(value => [value]))("Invalid interpolation %p skips the track", async interpolation => {
    const scene = await build([{ id: "x", tracks: [track({ interpolation })] }]);
    expect(scene.getEntityById("a").getLineWidth()).toBe(7);
    expect(warnings.messages()).toHaveLength(1);
});

test("String values require step interpolation", async () => {
    await build([{ id: "x", tracks: [track({ values: ["normal", "bold"] })] }]);
    expect(warnings.some("string values require 'step' interpolation")).toBe(true);
});

test("A later animation wins even when it starts paused", async () => {
    const scene = await build([
        { id: "early", autoplay: true, tracks: [track()] },
        { id: "late", tracks: [track({ values: [100, 200] })] },
    ]);
    scene.global_clock.update(2);
    expect(scene.getEntityById("a").getLineWidth()).toBe(100);
    expect(warnings.messages()).toHaveLength(1);
    scene.getAnimation("late").play();
    scene.global_clock.update(2);
    expect(scene.getEntityById("a").getLineWidth()).toBe(150);
});

test("The last track within an animation wins with exactly one warning", async () => {
    const scene = await build([{ id: "x", tracks: [track(), track({ values: [100, 200] })] }]);
    expect(scene.getEntityById("a").getLineWidth()).toBe(100);
    expect(warnings.messages()).toHaveLength(1);
});

test.each([[[1, 2], [3, 4]], [-2, 4]].map(value => [value]))(
    "A later invalid track with values %p does not replace an earlier valid track",
    async values => {
        const scene = await build([{ id: "x", tracks: [track(), track({ values })] }]);
        expect(scene.getEntityById("a").getLineWidth()).toBe(2);
        expect(warnings.some("later track")).toBe(false);
    },
);

test("A conflicting track does not disable other parameters of its animation", async () => {
    const scene = await build([
        { id: "early", autoplay: true, tracks: [track(), track({ target: "a#/opacity", values: [0.2, 0.6] })] },
        { id: "late", tracks: [track({ values: [100, 200] })] },
    ]);
    scene.global_clock.update(4);
    // opacity に公開 getter が無いため、終端の結合値を内部状態で確認する。
    expect(scene.getEntityById("a")._opacity).toBe(0.6);
});

test("Duplicate animation ids select the last declaration independently of entity ids", async () => {
    const scene = await build([{ id: "a", duration: 3 }, { id: "a", duration: 7 }]);
    expect(scene.getAnimation("a").duration).toBe(7);
    expect(scene.getEntityById("a")).not.toBeNull();
    expect(warnings.messages()).toHaveLength(1);
});

test.each([{}, { id: "" }, { id: "@x" }, { id: "a/b" }, { id: "a#b" }, null])(
    "Invalid animation declaration %p is ignored",
    async item => {
        const scene = await build([item]);
        expect(scene.getAnimation("x")).toBeUndefined();
        expect(warnings.messages()).toHaveLength(1);
    },
);

test.each(["clamp", "loop"])("Valid animation range %s is preserved", async range => {
    expect((await build([{ id: "x", range }])).getAnimation("x").range).toBe(range);
});

test.each([["loop"], {}, "pingpong"].map(value => [value]))("Invalid animation range %p uses clamp", async range => {
    expect((await build([{ id: "x", range }])).getAnimation("x").range).toBe("clamp");
    expect(warnings.messages()).toHaveLength(1);
});

test.each(["autoplay", "ignore_global_clock"])("Animation flag %s requires a boolean", async key => {
    const a = (await build([{ id: "x", [key]: "yes" }])).getAnimation("x");
    expect([a.playing, a.ignoreGlobalClock]).toEqual([false, false]);
    expect(warnings.messages()).toHaveLength(1);
});

test.each([-1, Infinity, NaN, "3"])("Invalid duration %p uses the last parsed key time", async duration => {
    expect((await build([{ id: "x", duration, tracks: [track()] }])).getAnimation("x").duration).toBe(4);
    expect(warnings.messages()).toHaveLength(1);
});

test("Reserved animation keys warn without affecting playback", async () => {
    const scene = await build([{ id: "x", clip: {}, url: "./motion.json", tracks: [track({ extension: true })] }]);
    expect(scene.getEntityById("a").getLineWidth()).toBe(2);
    expect(warnings.messages()).toHaveLength(3);
});

test("Vector tiles remain reserved and unsupported", async () => {
    await build([], { vector_tiles: {} });
    expect(warnings.some("unknown section 'vector_tiles' is ignored")).toBe(true);
});

test("A zero quaternion skips the entire track", () => {
    const warn = jest.fn();
    const parsed = parseTrack({
        target: "model#/orientation", times: [0, 3], values: [[1, 2, 3, 4], [0, 0, 0, 0]],
    }, "animation 'x'", warn);
    expect(parsed).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain("a quaternion of length 0 has no direction");
});

test("A zero quaternion leaves model orientation unbound while other tracks work", async () => {
    const { scene } = await loadScene({
        mapray_scene: "2.0",
        models: { tower: { url: "./tower.gltf" } },
        entities: [line("a"), { id: "tower", type: "model", ref_model: "tower", position: [139, 35, 17] }],
        animations: [{ id: "x", autoplay: true, tracks: [
            { target: "tower#/orientation", times: [0, 4], values: [[1, 2, 3, 4], [0, 0, 0, 0]] },
            track(),
        ] }],
    }, { files: { "tower.gltf": { asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: [] }], nodes: [] } } });
    scene.global_clock.update(4);
    expect(scene.getEntityById("tower").animation.isBound("orientation")).toBe(false);
    expect(scene.getEntityById("a").getLineWidth()).toBe(10);
    expect(warnings.messages()).toHaveLength(1);
});

test("An invalid animation container is ignored with a warning", async () => {
    await build({ id: "x" });
    expect(warnings.messages()).toHaveLength(1);
});

test("Invalid track containers leave an empty animation", async () => {
    const scene = await build([{ id: "x", tracks: {} }]);
    expect(scene.getAnimation("x").duration).toBe(0);
    expect(warnings.messages()).toHaveLength(1);
});

test("A non-object track is skipped without disabling valid tracks", async () => {
    const scene = await build([{ id: "x", tracks: [null, track()] }]);
    expect(scene.getEntityById("a").getLineWidth()).toBe(2);
    expect(warnings.messages()).toHaveLength(1);
});

test("Post-load animation warnings use the loader sink without cancel checks", async () => {
    const warned = jest.fn();
    const { scene, loader } = await loadScene({
        mapray_scene: "2.0", animations: [{ id: "x", duration: 3 }],
    }, { warned });
    loader.cancel();
    expect(() => scene.getAnimation("x").advance(NaN)).not.toThrow();
    expect(warned).toHaveBeenCalledTimes(1);
    expect(warnings.messages()).toEqual([]);
});


test("the feature of an invalid advance names the API without the animation id", async () => {
    const { scene, viewer } = await loadScene({
        mapray_scene: "2.0", animations: [{ id: "intro", duration: 3 }],
    });
    const received = [];
    viewer.addEventListenerForLog(info => { received.push(info); });
    scene.getAnimation("intro").advance(NaN);
    expect(received.map(info => info.feature)).toEqual(["SceneAnimation.advance()"]);
    expect(received.map(info => info.message.includes("'intro'"))).toEqual([true]);
});
