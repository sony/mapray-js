import SceneAnimation from "../dist/es/scenev2/SceneAnimation";
import GlobalClock from "../dist/es/scenev2/GlobalClock";
import { loadScene, captureWarnings } from "./helpers/scene_v2";
import { collectLogs } from "./helpers/logs";
import { DIGITS_INTERPOLATED_VALUE } from "./helpers/numeric";

const line = id => ({ id, type: "marker_line", points: [139, 35, 12, 140, 36, 23], line_width: 7 });
const width = (id, times = [0, 10], values = [2, 12], extra = {}) =>
    ({ target: id + "#/line_width", times, values, ...extra });

async function animated(extra = {}, clock = {}, tracks = [width("a")]) {
    return (await loadScene({
        mapray_scene: "2.0", global_clock: clock, entities: [line("a")],
        animations: [{ id: "motion", ...extra, tracks }],
    })).scene;
}

let warnings;
beforeEach(() => { warnings = captureWarnings(); });
afterEach(() => { warnings.restore(); });

test("Tracks apply their first value at load even without autoplay", async () => {
    const scene = await animated();
    expect(scene.getEntityById("a").getLineWidth()).toBe(2);
});

test("Animation defaults use the last key time and start paused", async () => {
    const a = (await animated()).getAnimation("motion");
    expect([a.id, a.duration, a.range, a.time, a.playing, a.ignoreGlobalClock])
        .toEqual(["motion", 10, "clamp", 0, false, false]);
});

test.each([
    ["an unknown entity", width("missing", [0, 100]),
        "entity not found (target 'missing#/line_width'); track skipped"],
    ["a parameter that cannot be animated", { target: "a#/points", times: [0, 100], values: [1, 2] },
        "'points' of marker_line is not animatable (target 'a#/points'); track skipped"],
    ["values of the wrong shape", { target: "a#/color", times: [0, 100], values: [1, 2] },
        "track 'a#/color' has values of the wrong shape ('color' of marker_line takes vector3 values); track skipped"],
    ["values out of range", { target: "a#/opacity", times: [0, 100], values: [0.5, 2] },
        "track 'a#/opacity' has values out of range (each must be in [0, 1]); track skipped"],
])("The default duration does not count a track ignored for %s", async (_description, ignored, warning) => {
    const a = (await animated({}, {}, [width("a", [0, 10]), ignored])).getAnimation("motion");
    expect(a.duration).toBe(10);
    expect(warnings.messages()).toEqual(["mapray: " + warning]);
});

test("The default duration does not count a track replaced by a later animation", async () => {
    const { scene } = await loadScene({
        mapray_scene: "2.0", entities: [line("a")],
        animations: [
            { id: "first", tracks: [width("a", [0, 100])] },
            { id: "second", tracks: [width("a", [0, 10])] },
        ],
    });
    expect(scene.getAnimation("first").duration).toBe(0);
    expect(scene.getAnimation("second").duration).toBe(10);
    expect(warnings.some("a later track of animation 'second' animates the same parameter")).toBe(true);
});

test("An empty animation has a zero duration", async () => {
    const scene = await animated({}, {}, []);
    expect(scene.getAnimation("motion").duration).toBe(0);
});

test("Unknown animation ids return undefined", async () => {
    expect((await animated()).getAnimation("absent")).toBeUndefined();
});

test("A v1 scene does not expose animations", async () => {
    expect((await loadScene({ entity_list: [] })).scene.getAnimation("motion")).toBeUndefined();
});

test("Each animation loops with its own duration", async () => {
    const { scene } = await loadScene({
        mapray_scene: "2.0", entities: [line("a"), line("b")],
        animations: [
            { id: "short", duration: 2, range: "loop", autoplay: true, tracks: [width("a", [0, 2], [2, 22])] },
            { id: "long", duration: 5, range: "loop", autoplay: true, tracks: [width("b", [0, 5], [3, 53])] },
        ],
    });
    scene.global_clock.update(3);
    // 3 秒後は short が 1 秒目、long が 3 秒目。幅は毎秒 10 増える。
    expect([scene.getEntityById("a").getLineWidth(), scene.getEntityById("b").getLineWidth()]).toEqual([12, 33]);
});

test("A clamped animation stops at its duration without repeated writes", async () => {
    const scene = await animated({ autoplay: true });
    const a = scene.getAnimation("motion");
    const entity = scene.getEntityById("a");
    const setter = jest.spyOn(entity, "setLineWidth");
    expect(a.playing).toBe(true);
    scene.global_clock.update(15);
    expect([a.time, a.playing, entity.getLineWidth()]).toEqual([10, false, 12]);
    expect(setter).toHaveBeenCalledTimes(1);
    scene.global_clock.update(15);
    expect(setter).toHaveBeenCalledTimes(1);
});

test("Playing a clamped animation at its end restarts from the first value", async () => {
    const scene = await animated({ autoplay: true });
    const a = scene.getAnimation("motion");
    scene.global_clock.update(15);
    a.play();
    expect([a.time, a.playing, scene.getEntityById("a").getLineWidth()]).toEqual([0, true, 2]);
});

test("An animation played while the clock is paused waits for the clock to resume", async () => {
    const scene = await animated({}, { autoplay: false });
    const a = scene.getAnimation("motion");
    a.seek(3);
    a.play();
    scene.global_clock.update(2);
    expect(a.time).toBe(3);
    scene.global_clock.play();
    scene.global_clock.update(2);
    expect(a.time).toBe(5);
});

test("Pausing an animation stops it independently of the clock", async () => {
    const scene = await animated({ autoplay: true });
    scene.global_clock.update(3);
    scene.getAnimation("motion").pause();
    scene.global_clock.update(2);
    expect(scene.getAnimation("motion").time).toBe(3);
});

test("The global multiplier scales animation time", async () => {
    const scene = await animated({ autoplay: true });
    scene.global_clock.setMultiplier(3);
    scene.global_clock.update(2);
    expect(scene.getAnimation("motion").time).toBe(6);
});

test("A zero global multiplier leaves animations playing without advancing", async () => {
    const scene = await animated({ autoplay: true });
    scene.global_clock.setMultiplier(0);
    scene.global_clock.update(2);
    const a = scene.getAnimation("motion");
    expect([a.time, a.playing]).toEqual([0, true]);
});

test("A clamp clock advances animations only as far as its end", async () => {
    const scene = await animated({ autoplay: true }, { start: 3, end: 5 });
    scene.global_clock.update(7);
    scene.global_clock.update(4);
    const a = scene.getAnimation("motion");
    expect([a.time, a.playing]).toEqual([2, true]);
});

test("Animations keep advancing when a loop clock wraps to its start", async () => {
    const scene = await animated({ autoplay: true }, { start: 3, end: 5, range: "loop" });
    scene.global_clock.update(7);
    expect([scene.global_clock.time, scene.getAnimation("motion").time]).toEqual([4, 7]);
});

test("Seeking the global clock while paused moves playing animations", async () => {
    const scene = await animated({ autoplay: true }, { autoplay: false });
    scene.global_clock.seek(3);
    expect(scene.getAnimation("motion").time).toBe(3);
});

test("Seeking forward has the same animation result as waiting", async () => {
    const waited = await animated({ autoplay: true, range: "loop" });
    const sought = await animated({ autoplay: true, range: "loop" });
    waited.global_clock.setMultiplier(3);
    waited.global_clock.update(7);
    sought.global_clock.seek(21);
    expect(sought.getAnimation("motion").time).toBe(waited.getAnimation("motion").time);
    expect(sought.getEntityById("a").getLineWidth()).toBe(waited.getEntityById("a").getLineWidth());
});

test("Seeking backward wraps a playing loop animation", async () => {
    const scene = await animated({ autoplay: true, range: "loop" });
    scene.global_clock.update(12);
    scene.global_clock.seek(9);
    expect(scene.getAnimation("motion").time).toBe(9);
});

test("Seeking the global clock does not move paused animations", async () => {
    const scene = await animated();
    scene.getAnimation("motion").seek(3);
    scene.global_clock.seek(7);
    expect(scene.getAnimation("motion").time).toBe(3);
});

test("Seeking the global clock does not move animations that finished", async () => {
    const scene = await animated({ autoplay: true });
    scene.global_clock.update(12);
    scene.global_clock.seek(3);
    expect([scene.getAnimation("motion").time, scene.getAnimation("motion").playing]).toEqual([10, false]);
});

test("An ignored clock does not stop or scale an animation", async () => {
    const scene = await animated({ autoplay: true, ignore_global_clock: true });
    const a = scene.getAnimation("motion");
    scene.global_clock.pause();
    scene.global_clock.update(2);
    scene.global_clock.play();
    scene.global_clock.setMultiplier(3);
    scene.global_clock.update(1);
    expect(a.time).toBe(3);
});

test("Seeking the global clock does not move an ignored-clock animation", async () => {
    const scene = await animated({ autoplay: true, ignore_global_clock: true });
    scene.global_clock.seek(7);
    expect(scene.getAnimation("motion").time).toBe(0);
});

test("An ignored-clock animation continues beyond the clock end", async () => {
    const scene = await animated({ autoplay: true, ignore_global_clock: true }, { end: 2 });
    scene.global_clock.update(3);
    scene.global_clock.update(2);
    expect(scene.getAnimation("motion").time).toBe(5);
});

test("An ignored-clock animation still obeys its own pause and play", async () => {
    const scene = await animated({ autoplay: true, ignore_global_clock: true });
    const a = scene.getAnimation("motion");
    a.pause();
    scene.global_clock.update(3);
    expect(a.time).toBe(0);
    a.play();
    scene.global_clock.update(2);
    expect(a.time).toBe(2);
});

test("Realtime animations use frame time even when the system clock goes backward", () => {
    const now = jest.spyOn(Date, "now").mockReturnValue(1791920000000);
    try {
        const clock = new GlobalClock({ mode: "realtime" });
        const a = new SceneAnimation("motion", 10, "clamp", true);
        clock.addAnimation(a);
        now.mockReturnValue(1791919990000);
        clock.update(3);
        expect(a.time).toBe(3);
    } finally { now.mockRestore(); }
});

/** 直近の反映に使われた時刻を返す関数。 */
function trackEvaluatedTime(a) {
    const update = jest.spyOn(a.updater, "_$updateThrough");
    return () => update.mock.calls.at(-1)[1].toNumber();
}

test.each([[0, 0], [10, 10], [4, 4], [Infinity, 10], [-Infinity, 0], [15, 10], [-3, 0], [NaN, 0]])(
    "A clamp animation keeps a seek of %s as given and evaluates at %s",
    async (input, expected) => {
        const a = (await animated()).getAnimation("motion");
        const evaluated = trackEvaluatedTime(a);
        a.seek(input);
        expect(a.time).toBe(input);
        expect(evaluated()).toBe(expected);
    },
);

test.each([[10, 0], [3, 3], [0, 0], [13, 3], [-3, 7], [-10, 0], [23, 3], [NaN, 0], [Infinity, 0], [-Infinity, 0]])(
    "A loop animation keeps a seek of %s as given and evaluates at %s",
    async (input, expected) => {
        const a = (await animated({ range: "loop" })).getAnimation("motion");
        const evaluated = trackEvaluatedTime(a);
        a.seek(input);
        expect(a.time).toBe(input);
        expect(evaluated()).toBe(expected);
        expect(Object.is(evaluated(), -0)).toBe(false);
    },
);

test.each([-3, Infinity, -Infinity])("A zero-duration loop keeps a seek of %s as given and evaluates at zero", async input => {
    const a = (await animated({ range: "loop" }, {}, [])).getAnimation("motion");
    const evaluated = trackEvaluatedTime(a);
    a.seek(input);
    expect(a.time).toBe(input);
    expect(evaluated()).toBe(0);
});

test.each([
    ["clamp", -3, 0], ["clamp", 15, 10], ["clamp", NaN, 0], ["clamp", Infinity, 10], ["clamp", -Infinity, 0],
    ["loop", -3, 7], ["loop", 15, 5], ["loop", NaN, 0], ["loop", Infinity, 0],
])("A %s animation seek of %s outside [0, 10] logs one INVALID_VALUE warning that names the time used (%s)", async (range, input, used) => {
    const scene = await animated({ range });
    const logs = collectLogs(scene.viewer);
    const animation = scene.getAnimation("motion");
    animation.seek(input);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ code: "invalid_value", level: "warning", source: "scene_file", feature: "SceneAnimation.seek()" });
    expect(logs[0].target).toBe(animation);
    expect(logs[0].message).toContain("[0, 10]");
    expect(logs[0].message).toContain("using " + used);
});

test("An animation seek logs once for each out-of-range call", async () => {
    const scene = await animated();
    const logs = collectLogs(scene.viewer);
    const a = scene.getAnimation("motion");
    a.seek(15);
    a.seek(15);
    a.seek(-1);
    expect(logs).toHaveLength(3);
});

test.each([["clamp", 0], ["clamp", 4], ["clamp", 10], ["loop", 0], ["loop", 10]])(
    "A %s animation seek of %s inside [0, 10] does not log",
    async (range, input) => {
        const scene = await animated({ range });
        const logs = collectLogs(scene.viewer);
        scene.getAnimation("motion").seek(input);
        expect(logs).toEqual([]);
        expect(warnings.messages()).toEqual([]);
    },
);

test("A seek re-entered from the out-of-range warning listener leaves the time and the applied value of the inner seek", async () => {
    const scene = await animated();
    const a = scene.getAnimation("motion");
    let reentered = false;
    scene.viewer.addEventListenerForLog(() => {
        if (!reentered) { reentered = true; a.seek(4); }
    });
    a.seek(15);
    // 時刻 4 は 2 + (12 - 2) * 4 / 10 = 6
    expect(a.time).toBe(4);
    expect(scene.getEntityById("a").getLineWidth()).toBeCloseTo(6, DIGITS_INTERPOLATED_VALUE);
});

test("An animation seek does not throw outside the range", async () => {
    const a = (await animated()).getAnimation("motion");
    expect(() => a.seek(15)).not.toThrow();
});

test("A seek outside the range is replaced by the advanced time while playing", async () => {
    const a = (await animated({ autoplay: true })).getAnimation("motion");
    a.seek(-3);
    a.advance(2);
    // -3 は 0 に収めて反映し、そこから 2 秒進める。
    expect(a.time).toBe(2);
});

test("A seek outside the range is kept while paused", async () => {
    const a = (await animated()).getAnimation("motion");
    a.seek(-3);
    a.advance(2);
    expect([a.time, a.playing]).toEqual([-3, false]);
});

test("A loop animation seeked to its duration advances from the start", async () => {
    const a = (await animated({ autoplay: true, range: "loop" })).getAnimation("motion");
    a.seek(10);
    a.advance(3);
    expect(a.time).toBe(3);
});

test("A stopped clamp animation seeked to its end restarts from the beginning on play", async () => {
    const a = (await animated()).getAnimation("motion");
    a.seek(10);
    a.play();
    expect([a.time, a.playing]).toEqual([0, true]);
});

test("Animation seek applies its value without changing playback state", async () => {
    const scene = await animated();
    const a = scene.getAnimation("motion");
    a.seek(5);
    expect([a.playing, scene.getEntityById("a").getLineWidth()]).toEqual([false, 7]);
});

test("A keyframe beyond duration still participates in interpolation", async () => {
    const scene = await animated({ autoplay: true, duration: 5 });
    scene.global_clock.update(20);
    // 幅 2 から 12 への 10 秒の線形補間。終端 5 秒では幅 7。
    expect(scene.getEntityById("a").getLineWidth()).toBe(7);
});

test("Linear curves overwrite a setter value when time changes", async () => {
    const scene = await animated({ autoplay: true });
    const entity = scene.getEntityById("a");
    scene.global_clock.seek(1);
    entity.setLineWidth(99);
    scene.global_clock.seek(2);
    expect(entity.getLineWidth()).toBe(4);
});

test("Step curves preserve a setter value until the next keyframe", async () => {
    const scene = await animated({ autoplay: true }, {}, [width("a", [0, 4], [2, 12], { interpolation: "step" })]);
    const entity = scene.getEntityById("a");
    scene.global_clock.seek(1);
    entity.setLineWidth(99);
    scene.global_clock.seek(2);
    expect(entity.getLineWidth()).toBe(99);
});

test("A step curve writes its final value at the exact final keyframe", async () => {
    const scene = await animated({ autoplay: true }, {}, [width("a", [0, 4], [2, 12], { interpolation: "step" })]);
    scene.global_clock.seek(4);
    expect(scene.getEntityById("a").getLineWidth()).toBe(12);
});

test("A finished animation preserves setter values until its own time changes", async () => {
    const scene = await animated({ autoplay: true });
    const entity = scene.getEntityById("a");
    scene.global_clock.seek(12);
    entity.setLineWidth(77);
    scene.global_clock.seek(15);
    expect(entity.getLineWidth()).toBe(77);
    scene.getAnimation("motion").seek(3);
    expect(entity.getLineWidth()).toBe(5);
});

test("A non-finite global advance stops following animations but not ignored-clock animations", () => {
    const clock = new GlobalClock({}, message => console.warn(message));
    const world = new SceneAnimation("world", 10, "loop", true);
    const hud = new SceneAnimation("hud", 10, "loop", true, true);
    clock.addAnimation(world);
    clock.addAnimation(hud);
    clock.setMultiplier(Number.MAX_VALUE);
    clock.update(2);
    expect([clock.playing, world.time, hud.time]).toEqual([false, 0, 2]);
});

test("Large finite deltas do not overflow a looping animation", () => {
    const a = new SceneAnimation("motion", Number.MAX_VALUE, "loop", true);
    a.seek(Number.MAX_VALUE / 2);
    a.advance(Number.MAX_VALUE);
    expect(a.time).toBe(Number.MAX_VALUE / 2);
});

test.each(["clamp", "loop"])("Unrepresentable date calculations stop a %s clock before range handling", range => {
    const clock = new GlobalClock({ epoch: "2026-10-01T09:00:00Z", end: 5, range });
    const a = new SceneAnimation("motion", 10, "clamp", true);
    clock.addAnimation(a);
    // Date が表せる前後 1 億日の範囲 (8.64e12 秒) を越える。
    clock.update(9e12);
    expect([clock.time, clock.playing, a.time]).toEqual([0, false, 0]);
    expect(warnings.messages()).toHaveLength(1);
});

test.each([-1, NaN, Infinity, "3"])("An invalid frame delta %p advances neither animation clock", delta => {
    const clock = new GlobalClock();
    const world = new SceneAnimation("world", 10, "clamp", true);
    const hud = new SceneAnimation("hud", 10, "clamp", true, true);
    clock.addAnimation(world);
    clock.addAnimation(hud);
    clock.update(delta);
    expect([world.time, hud.time]).toEqual([0, 0]);
    expect(warnings.messages()).toHaveLength(1);
});

test("Seeking across overflowing clock bounds finishes a playing clamp animation", () => {
    const clock = new GlobalClock({ start: -Number.MAX_VALUE, end: Number.MAX_VALUE });
    const a = new SceneAnimation("motion", 10, "clamp", true);
    clock.addAnimation(a);
    clock.seek(Number.MAX_VALUE);
    expect([clock.time, a.time, a.playing]).toEqual([Number.MAX_VALUE, 10, false]);
    expect(warnings.messages()).toEqual([]);
});

test.each([["forward", -Number.MAX_VALUE, Number.MAX_VALUE, 7],
    ["backward", Number.MAX_VALUE, -Number.MAX_VALUE, 5]])(
    "An overflowing %s seek preserves loop remainders",
    (_direction, start, end, expected) => {
        const clock = new GlobalClock({ start: -Number.MAX_VALUE, end: Number.MAX_VALUE });
        clock.seek(start);
        const a = new SceneAnimation("motion", 10, "loop", true);
        a.seek(1);
        clock.addAnimation(a);
        clock.seek(end);
        // Number.MAX_VALUE の 10 に対する余りは 8。1 ± (8 + 8) の正の余り。
        expect([a.time, a.playing]).toEqual([expected, true]);
        expect(warnings.messages()).toEqual([]);
    },
);

test("An overflowing backward seek returns a playing clamp animation to the start", () => {
    const clock = new GlobalClock({ start: -Number.MAX_VALUE, end: Number.MAX_VALUE });
    clock.seek(Number.MAX_VALUE);
    const a = new SceneAnimation("motion", 10, "clamp", true);
    a.seek(7);
    clock.addAnimation(a);
    clock.seek(-Number.MAX_VALUE);
    expect([a.time, a.playing]).toEqual([0, true]);
    expect(warnings.messages()).toEqual([]);
});

test("An overflowing seek leaves paused and ignored-clock animations unchanged", () => {
    const clock = new GlobalClock({ start: -Number.MAX_VALUE, end: Number.MAX_VALUE });
    const paused = new SceneAnimation("paused", 10, "loop", false);
    const ignored = new SceneAnimation("ignored", 10, "loop", true, true);
    paused.seek(3);
    ignored.seek(7);
    clock.addAnimation(paused);
    clock.addAnimation(ignored);
    clock.seek(Number.MAX_VALUE);
    expect([paused.time, ignored.time]).toEqual([3, 7]);
    expect(warnings.messages()).toEqual([]);
});

test.each([["one forward loop", 10], ["multiple forward loops", 30],
    ["one backward loop", -10], ["multiple backward loops", -30],
    ["partial forward wrap", 12], ["partial backward wrap", -2]])(
    "A step track replaces a setter value after %s",
    async (_description, delta) => {
        const scene = await animated({ autoplay: true, range: "loop", duration: 10 }, {},
            [width("a", [0, 4], [2, 12], { interpolation: "step" })]);
        const a = scene.getAnimation("motion");
        scene.global_clock.seek(1);
        const entity = scene.getEntityById("a");
        entity.setLineWidth(99);
        const setter = jest.spyOn(entity, "setLineWidth");
        a.advance(delta);
        const expected = delta === -2 ? 12 : 2;
        expect(entity.getLineWidth()).toBe(expected);
        expect(setter).toHaveBeenCalled();
        const count = setter.mock.calls.length;
        a.advance(0);
        expect(setter).toHaveBeenCalledTimes(count);
    },
);

test("A full loop has the same final value as smaller frame updates", async () => {
    const options = { autoplay: true, range: "loop", duration: 10 };
    const tracks = [width("a", [0, 4], [2, 12], { interpolation: "step" })];
    const whole = await animated(options, {}, tracks);
    const split = await animated(options, {}, tracks);
    for (const scene of [whole, split]) {
        scene.global_clock.seek(1);
        scene.getEntityById("a").setLineWidth(99);
    }
    whole.global_clock.update(10);
    split.global_clock.update(3);
    split.global_clock.update(7);
    expect(whole.getAnimation("motion").time).toBe(1);
    expect(whole.getEntityById("a").getLineWidth()).toBe(2);
    expect(split.getEntityById("a").getLineWidth()).toBe(2);
});

test("A full loop preserves a setter value on a constant track", async () => {
    const scene = await animated({ autoplay: true, range: "loop", duration: 10 }, {},
        [width("a", [0], [2], { interpolation: "step" })]);
    scene.global_clock.seek(1);
    const entity = scene.getEntityById("a");
    entity.setLineWidth(99);
    const setter = jest.spyOn(entity, "setLineWidth");
    scene.global_clock.update(10);
    expect(entity.getLineWidth()).toBe(99);
    expect(setter).not.toHaveBeenCalled();
});

test.each([1e16, Number.MAX_VALUE])("A long loop of duration %s preserves a small backward delta", duration => {
    const a = new SceneAnimation("motion", duration, "loop", true);
    a.seek(1);
    a.advance(-0.25);
    expect(a.time).toBe(0.75);
});

test.each([1e16, Number.MAX_VALUE])("A global backward seek preserves precision in a loop of duration %s", async duration => {
    const scene = await animated({ autoplay: true, range: "loop", duration });
    scene.global_clock.seek(1);
    scene.global_clock.seek(0.75);
    expect(scene.getAnimation("motion").time).toBe(0.75);
});

test("A backward loop adds its duration only after crossing the start", () => {
    const a = new SceneAnimation("motion", 10, "loop", true);
    a.seek(1);
    a.advance(-1.25);
    expect(a.time).toBe(9.75);
});

test("A backward move to the exact start keeps zero positive", () => {
    const a = new SceneAnimation("motion", Number.MAX_VALUE, "loop", true);
    a.seek(1);
    a.advance(-1);
    expect(a.time).toBe(0);
    expect(Object.is(a.time, -0)).toBe(false);
});

test("A clock with a nonzero start preserves the elapsed animation time", async () => {
    const scene = await animated({ autoplay: true, duration: 0.2 }, { start: 10 });
    scene.global_clock.update(0.2);
    const a = scene.getAnimation("motion");
    expect([a.time, a.playing]).toEqual([0.2, false]);
});

test("A clock with a large start preserves small animation advances", async () => {
    const scene = await animated({ autoplay: true }, { start: 1e16 });
    scene.global_clock.update(0.25);
    scene.global_clock.update(0.25);
    expect(scene.getAnimation("motion").time).toBe(0.5);
});

test("A clamped animation stops when addition rounds to its fractional end", () => {
    const a = new SceneAnimation("motion", 0.3, "clamp", true);
    a.seek(0.29);
    a.advance(0.01);
    expect([a.time, a.playing]).toEqual([0.3, false]);
});

test("A completed fractional clamp does not follow a backward clock seek", async () => {
    const scene = await animated({ autoplay: true, duration: 0.3 });
    const a = scene.getAnimation("motion");
    a.seek(0.29);
    scene.global_clock.update(0.01);
    scene.global_clock.seek(-1);
    expect([a.time, a.playing]).toEqual([0.3, false]);
});

test("A loop evaluates its first value when addition rounds to its fractional end", async () => {
    const scene = await animated({ autoplay: true, duration: 0.3, range: "loop" }, {},
        [width("a", [0, 0.3], [2, 12])]);
    const a = scene.getAnimation("motion");
    a.seek(0.29);
    a.advance(0.01);
    expect([a.time, a.playing, scene.getEntityById("a").getLineWidth()]).toEqual([0, true, 2]);
});

test.each([1e16, Number.MAX_VALUE])("A backward advance rounded to duration %s evaluates the loop start", async duration => {
    const scene = await animated({ autoplay: true, duration, range: "loop" }, {},
        [width("a", [0, duration], [2, 12])]);
    const a = scene.getAnimation("motion");
    a.advance(-0.25);
    expect([a.time, a.playing, scene.getEntityById("a").getLineWidth()]).toEqual([0, true, 2]);
});

test.each([1e16, Number.MAX_VALUE])("A negative seek rounded to duration %s evaluates the loop start", async duration => {
    const scene = await animated({ duration, range: "loop" }, {},
        [width("a", [0, duration], [2, 12])]);
    const a = scene.getAnimation("motion");
    a.seek(duration / 2);
    a.seek(-0.25);
    expect([a.time, a.playing, scene.getEntityById("a").getLineWidth()]).toEqual([-0.25, false, 2]);
});

test.each([
    [1e16 - 2, 1, 3],
    [-(1e16 - 2), 5, 7],
])("A large loop advance of %s preserves the exact wrapped position", async (delta, time, value) => {
    const scene = await animated({ autoplay: true, duration: 1e16, range: "loop" }, {},
        [width("a", [0, 10], [2, 12])]);
    const a = scene.getAnimation("motion");
    a.seek(3);
    a.advance(delta);
    // 3 + (duration - 2) wraps to 1; 3 - (duration - 2) wraps to 5.
    expect([a.time, scene.getEntityById("a").getLineWidth()]).toEqual([time, value]);
});
