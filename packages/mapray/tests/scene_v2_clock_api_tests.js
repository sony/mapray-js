import GlobalClock from "../dist/es/scenev2/GlobalClock";
import { captureWarnings, loadScene } from "./helpers/scene_v2";
import { collectLogs } from "./helpers/logs";

const EPOCH = "2026-09-25T09:00:00Z";
const BOUNDED = { epoch: EPOCH, start: 10, end: 100, range: "loop", autoplay: false };
let warnings;
beforeEach(() => { warnings = captureWarnings(); });
afterEach(() => { warnings.restore(); });

test("a scene without a clock gets the default playback clock", async () => {
    const { scene } = await loadScene({ mapray_scene: "2.0" });
    const clock = scene.global_clock;
    expect([clock.mode, clock.epoch, clock.date, clock.start, clock.end, clock.range,
        clock.playing, clock.multiplier, clock.time])
        .toEqual(["playback", undefined, undefined, 0, Infinity, "clamp", true, 1, 0]);
    expect(warnings.messages()).toEqual([]);
});

test("a loop clock at its end stays there while the multiplier is 0", () => {
    const clock = new GlobalClock({ start: 5, end: 15, range: "loop" });
    clock.setMultiplier(0);
    clock.seek(15);
    const listener = jest.fn();
    clock.addTimeListener(listener);
    clock.update(1);
    clock.update(1);
    // 倍率 0 では進まないので、2 回の更新とも終端の 15 のまま。
    expect([clock.time, clock.playing]).toEqual([15, true]);
    expect(listener.mock.calls).toEqual([[15], [15]]);
    expect(warnings.messages()).toEqual([]);
});

test("a loop clock kept at its end by a zero multiplier wraps once the multiplier is non-zero", () => {
    const clock = new GlobalClock({ start: 5, end: 15, range: "loop" });
    clock.setMultiplier(0);
    clock.seek(15);
    clock.update(1);
    clock.setMultiplier(1);
    clock.update(1);
    // 15 + 1 = 16 は終端を 1 秒過ぎるので、始端 5 から 1 秒の 6 になる。
    expect(clock.time).toBe(6);
});

test("a playback clock without an epoch starts at its start without a date", () => {
    const clock = new GlobalClock({ start: 5, end: 50 });
    expect([clock.epoch, clock.date, clock.time, clock.playing, clock.range])
        .toEqual([undefined, undefined, 5, true, "clamp"]);
});

test("a playback clock adds scene seconds to its epoch", async () => {
    const { scene } = await loadScene({ mapray_scene: "2.0", global_clock: BOUNDED });
    expect(scene.global_clock.date.toISOString()).toBe("2026-09-25T09:00:10.000Z");
});

test.each([10, 100, 42.5])("seek keeps %s as given and applies the same value even when looping", input => {
    const clock = new GlobalClock(BOUNDED);
    const listener = jest.fn();
    clock.addTimeListener(listener);
    clock.seek(input);
    expect(clock.time).toBe(input);
    expect(listener).toHaveBeenLastCalledWith(input);
    expect(warnings.messages()).toEqual([]);
});

test.each([
    [3, 10], [150, 100], [NaN, 10], [-Infinity, 10], [Infinity, 100],
])("seek keeps %s outside the clock range as given and applies %s", (input, applied) => {
    const clock = new GlobalClock(BOUNDED);
    const listener = jest.fn();
    clock.addTimeListener(listener);
    clock.seek(input);
    expect(clock.time).toBe(input);
    expect(listener).toHaveBeenLastCalledWith(applied);
    // EPOCH の 09:00:00 に、範囲に収めた秒数を足した日時。
    expect(clock.date.getTime()).toBe(Date.parse(EPOCH) + applied * 1000);
    expect(warnings.messages()).toHaveLength(1);
});

test("a time seeked outside the clock range is replaced by the time the next playing update reaches", () => {
    const clock = new GlobalClock({ start: 10, end: 100 });
    clock.seek(150);
    clock.update(1);
    // 終了時刻 100 に収めてから 1 秒進めるが、clamp なので 100 のまま。
    expect(clock.time).toBe(100);
});

test("a time seeked outside the clock range is replaced even when the playing update pauses the clock", () => {
    const clock = new GlobalClock({ start: 10, end: 100 });
    clock.seek(150);
    clock.setMultiplier(NaN);
    clock.update(1);
    expect([clock.time, clock.playing]).toEqual([100, false]);
});

test("seek applies the start time when the clamped time is NaN", () => {
    const clock = new GlobalClock(BOUNDED);
    const listener = jest.fn();
    clock.addTimeListener(listener);
    clock.seek(undefined);
    expect(listener).toHaveBeenLastCalledWith(10);
    expect(warnings.messages()).toHaveLength(1);
});

test("a time seeked outside the clock range is kept while the clock is paused", () => {
    const clock = new GlobalClock(BOUNDED);
    clock.seek(150);
    clock.update(1);
    expect([clock.time, clock.playing]).toEqual([150, false]);
});

test("a seek re-entered from the out-of-range warning moves the animations by the final time only", () => {
    let clock;
    let reentered = false;
    clock = new GlobalClock({ start: 0, end: 100 }, () => {
        if (!reentered) { reentered = true; clock.seek(50); }
    });
    let total = 0;
    clock.addAnimation({ ignoreGlobalClock: false, advance: delta => { total += delta; } });
    clock.seek(150);
    // 外側の seek(150) は 100 まで進め、警告から再入した seek(50) が 50 に戻す。
    expect([clock.sceneTime, clock.time, total]).toEqual([50, 50, 50]);
});

test.each([1, -2, 3, -7])("a loop clock with start %s preserves rounded interval corrections over many wraps", start => {
    const end = 2 ** 54;
    const delta = 2 ** 100;
    const clock = new GlobalClock({ start, end, range: "loop" });
    clock.seek(end);
    clock.update(delta);
    // Independent integer arithmetic gives the exact remainder of the represented calculation.
    const expected = Number(BigInt(start) + (BigInt(end + delta) - BigInt(start)) % (BigInt(end) - BigInt(start)));
    expect([clock.time, clock.playing]).toEqual([expected, true]);
    expect(warnings.messages()).toEqual([]);
});

test.each([
    [Number.MIN_VALUE, 2 ** 1022, 2 ** 1022, 2 * Number.MIN_VALUE],
    [Number.MIN_VALUE, 1, Number.MAX_VALUE, (2 ** 53 - 1) * 2 ** -103],
    [-Number.MIN_VALUE, 1, Number.MAX_VALUE, 1 - (2 ** 53 - 1) * 2 ** -103],
])("a loop clock preserves subnormal corrections with start %s and end %s", (start, end, delta, expected) => {
    const clock = new GlobalClock({ start, end, range: "loop" });
    clock.seek(end);
    clock.update(delta);
    // In MIN_VALUE units, the unit interval is 2 ** 1074 +/- 1 and
    // MAX_VALUE is (2 ** 53 - 1) * 2 ** 2045; modular reduction gives the values above.
    expect([clock.time, clock.playing]).toEqual([expected, true]);
    expect(clock.time).toBeGreaterThanOrEqual(start);
    expect(clock.time).toBeLessThan(end);
    expect(warnings.messages()).toEqual([]);
});

test.each([
    [216, 1],
    [200, 274877906944],
    [500, 16384],
])("a loop clock retains low-order residuals across a 2 ** %s advancement", (exponent, expected) => {
    const clock = new GlobalClock({ start: 1, end: 2 ** 54, range: "loop" });
    clock.seek(2 ** 54);
    clock.update(2 ** exponent);
    // For the rounded update value 2 ** exponent, reduce modulo 2 ** 54 - 1
    // and add start: exponent modulo 54 is respectively 0, 38, and 14.
    expect([clock.time, clock.playing]).toEqual([expected, true]);
    expect(warnings.messages()).toEqual([]);
});

test.each([
    [-(2 ** 1023), -(2 ** 969)],
    [-1.5 * 2 ** 1023, -0.75 * 2 ** 970],
])("a loop clock keeps an extreme negative interval starting at %s in range", (start, end) => {
    const clock = new GlobalClock({ start, end, range: "loop" });
    clock.seek(end);
    clock.update(Number.MAX_VALUE);
    // BigInt computes the exact wrap of the rounded playback calculation independently.
    const calculated = end + Number.MAX_VALUE;
    const expected = Number(BigInt(start) + (BigInt(calculated) - BigInt(start)) % (BigInt(end) - BigInt(start)));
    expect([clock.time, clock.playing]).toEqual([expected, true]);
    expect(clock.time).toBeGreaterThanOrEqual(start);
    expect(clock.time).toBeLessThan(end);
    expect(warnings.messages()).toEqual([]);
});

test("seek keeps infinity as given when the clock has no end and applies the largest finite time", () => {
    const clock = new GlobalClock({ start: 30 });
    const listener = jest.fn();
    clock.addTimeListener(listener);
    clock.seek(Infinity);
    expect([clock.time, clock.playing]).toEqual([Infinity, true]);
    expect(listener).toHaveBeenLastCalledWith(Number.MAX_VALUE);
    expect(warnings.messages()).toHaveLength(1);
});

test("a zero multiplier prevents advancement without pausing", () => {
    const clock = new GlobalClock({ start: 10 });
    clock.setMultiplier(0);
    clock.update(3);
    expect([clock.time, clock.playing, clock.multiplier]).toEqual([10, true, 0]);
});

test.each([2, 30, 1e6])("a multiplier of %s scales elapsed seconds without a maximum", multiplier => {
    const clock = new GlobalClock({ start: 10 });
    clock.setMultiplier(multiplier);
    clock.update(1);
    // One elapsed second adds the selected multiplier to the initial ten seconds.
    expect(clock.time).toBe(10 + multiplier);
    expect(warnings.messages()).toEqual([]);
});

test.each([-1, NaN, Infinity, 1e6])("setMultiplier keeps %s as given", input => {
    const clock = new GlobalClock(BOUNDED);
    clock.setMultiplier(2);
    clock.setMultiplier(input);
    expect(clock.multiplier).toBe(input);
    expect(warnings.messages()).toEqual([]);
});

test("a negative multiplier is kept as given and does not advance the clock", () => {
    const clock = new GlobalClock({ start: 10 });
    clock.setMultiplier(-2);
    clock.update(3);
    expect([clock.time, clock.playing, clock.multiplier]).toEqual([10, true, -2]);
    expect(warnings.messages()).toHaveLength(1);
});

test("a negative multiplier warns once while the clock keeps updating", () => {
    const clock = new GlobalClock({ start: 10 });
    clock.setMultiplier(-2);
    clock.update(1);
    clock.update(1);
    clock.setMultiplier(-5);
    clock.update(1);
    expect(warnings.messages()).toHaveLength(1);
    expect(warnings.some("multiplier -2 is negative; the clock does not advance, as with 0")).toBe(true);
});

test("a negative multiplier warns again after the multiplier returns to zero or more", () => {
    const clock = new GlobalClock({ start: 10 });
    clock.setMultiplier(-2);
    clock.update(1);
    clock.setMultiplier(0);
    clock.update(1);
    clock.setMultiplier(-3);
    clock.update(1);
    expect(warnings.messages()).toHaveLength(2);
    expect(warnings.some("multiplier -3 is negative")).toBe(true);
});

test("a negative multiplier does not warn while the clock is paused", () => {
    const clock = new GlobalClock({ start: 10, autoplay: false });
    clock.setMultiplier(-2);
    clock.update(1);
    expect(warnings.messages()).toEqual([]);
});

test("a negative multiplier logs an INVALID_VALUE warning that targets the clock", async () => {
    const { scene, viewer } = await loadScene({ mapray_scene: "2.0" });
    const logs = collectLogs(viewer);
    scene.global_clock.setMultiplier(-2);
    scene.global_clock.update(1);
    scene.global_clock.setMultiplier(2);
    scene.global_clock.update(1);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ code: "invalid_value", level: "warning", source: "scene_file", feature: "GlobalClock.setMultiplier()" });
    expect(logs[0].target).toBe(scene.global_clock);
});

test.each([NaN, Infinity])("a multiplier of %s pauses the clock at the previous time on the next update", input => {
    const clock = new GlobalClock({ start: 10 });
    clock.setMultiplier(input);
    clock.update(3);
    expect([clock.time, clock.playing, clock.multiplier]).toEqual([10, false, input]);
    expect(warnings.messages()).toHaveLength(1);
});

test("the multiplier property is read only", () => {
    const clock = new GlobalClock();
    expect(() => { clock.multiplier = 5; }).toThrow(TypeError);
    expect(clock.multiplier).toBe(1);
});

test.each([-1, NaN, Infinity, "1"])("update ignores invalid elapsed time %s without notifying listeners", input => {
    const clock = new GlobalClock({ start: 10 });
    const listener = jest.fn();
    clock.addFrameListener(listener);
    clock.update(input);
    expect(clock.time).toBe(10);
    expect(listener).not.toHaveBeenCalled();
    expect(warnings.messages()).toHaveLength(1);
});

test("a loop clock preserves overshoot after wrapping", () => {
    const clock = new GlobalClock({ ...BOUNDED, autoplay: true });
    clock.update(95);
    // The 90-second interval wraps once, leaving five seconds after start.
    expect(clock.time).toBe(15);
});

test("a loop clock wraps exactly at its end", () => {
    const clock = new GlobalClock({ ...BOUNDED, autoplay: true });
    clock.update(90);
    expect(clock.time).toBe(10);
});

test("a loop clock wraps across multiple intervals", () => {
    const clock = new GlobalClock({ ...BOUNDED, autoplay: true });
    clock.update(275);
    // Three 90-second intervals leave five seconds after start.
    expect(clock.time).toBe(15);
});

test("a loop clock preserves the remainder of a large exactly represented integer", () => {
    // Zero anchors the interval under test; 2 ** 54 is congruent to 1 modulo 3.
    const clock = new GlobalClock({ start: 0, end: 3, range: "loop" });
    clock.update(2 ** 54);
    expect([clock.time, clock.playing]).toEqual([1, true]);
    expect(warnings.messages()).toEqual([]);
});

test("a loop clock wraps exactly at a fractional endpoint", () => {
    const clock = new GlobalClock({ start: 0.1, end: 0.3, range: "loop" });
    clock.seek(0.3);
    // Zero elapsed time isolates exact endpoint wrapping from advancement rounding.
    clock.update(0);
    expect(clock.time).toBe(0.1);
});

test.each([
    [1, 4, 5],
    [-2, 2 ** 54, 18014398509481982],
])("a loop clock preserves an inexact interval length starting at %s", (start, delta, expected) => {
    const clock = new GlobalClock({ start, end: 2 ** 54, range: "loop" });
    clock.seek(2 ** 54);
    clock.update(delta);
    // Exact interval lengths are 2 ** 54 - 1 and 2 ** 54 + 2 respectively.
    expect([clock.time, clock.playing]).toEqual([expected, true]);
    expect(warnings.messages()).toEqual([]);
});

test("a loop clock normalizes signed remainders without overflowing", () => {
    const unit = 2 ** 1023;
    const clock = new GlobalClock({ start: -unit, end: 0.75 * unit, range: "loop" });
    clock.seek(0.75 * unit);
    clock.update(0.75 * unit);
    // The 1.75-unit interval leaves 0.75 units after start; binary fractions are exact.
    expect([clock.time, clock.playing]).toEqual([-0.25 * unit, true]);
    expect(warnings.messages()).toEqual([]);
});

test("a playback clock preserves integer milliseconds when seeking Unix seconds", () => {
    const clock = new GlobalClock({ epoch: "1970-01-01T00:00:00Z" });
    clock.seek(1.001);
    expect(clock.date.toISOString()).toBe("1970-01-01T00:00:01.001Z");
});

test("a loop clock with an overflowing interval wraps at its exact end without pausing", () => {
    const clock = new GlobalClock({ start: -Number.MAX_VALUE, end: Number.MAX_VALUE, range: "loop" });
    clock.seek(Number.MAX_VALUE);
    const listener = jest.fn();
    clock.addTimeListener(listener);
    // Zero elapsed time tests wrapping at the exact endpoint, not advancement.
    clock.update(0);
    expect([clock.time, clock.playing]).toEqual([-Number.MAX_VALUE, true]);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith(-Number.MAX_VALUE);
    expect(warnings.messages()).toEqual([]);
});

test("a loop clock with an overflowing interval preserves finite endpoint overshoot", () => {
    const clock = new GlobalClock({ start: -1.5e308, end: 1e308, range: "loop" });
    clock.seek(1e308);
    clock.update(5e307);
    // The 2.5e308-second interval cannot be represented; 5e307 past end is
    // -1.5e308 + 5e307 = -1e308 after one wrap.
    expect([clock.time, clock.playing]).toEqual([-1e308, true]);
    expect(warnings.messages()).toEqual([]);
});

test("a loop clock with an overflowing interval still pauses on nonfinite advancement", () => {
    const clock = new GlobalClock({ start: -Number.MAX_VALUE, end: Number.MAX_VALUE, range: "loop" });
    clock.seek(Number.MAX_VALUE);
    clock.update(Number.MAX_VALUE);
    expect([clock.time, clock.playing]).toEqual([Number.MAX_VALUE, false]);
    expect(warnings.messages()).toHaveLength(1);
});

test("a finite loop interval wraps when subtraction from start would overflow", () => {
    const clock = new GlobalClock({ start: -1e308, end: 0, range: "loop" });
    // Zero is the endpoint under test; the finite 1.5e308-second update wraps
    // once and leaves 5e307 seconds after -1e308.
    clock.seek(0);
    clock.update(1.5e308);
    expect([clock.time, clock.playing]).toEqual([-5e307, true]);
    expect(warnings.messages()).toEqual([]);
});

test("a clamp clock stays at its end even after play is called", () => {
    const clock = new GlobalClock({ start: 3, end: 10 });
    clock.update(25);
    expect([clock.time, clock.playing]).toEqual([10, true]);
    clock.play();
    clock.update(1);
    expect([clock.time, clock.playing]).toEqual([10, true]);
});

test.each([
    ["positive", 7, 10],
    ["negative", -10, -7],
])("a clamp clock with a finite %s range pauses before applying an overflowing update", (_label, start, end) => {
    const clock = new GlobalClock({ start, end });
    const listener = jest.fn();
    clock.addTimeListener(listener);
    expect(clock.playing).toBe(true);
    clock.setMultiplier(Number.MAX_VALUE);
    clock.update(2);
    expect([clock.time, clock.playing]).toEqual([start, false]);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith(start);
    expect(warnings.messages()).toHaveLength(1);
    expect(warnings.some("cannot advance to a time that is not representable")).toBe(true);
    clock.update(2);
    expect([clock.time, clock.playing]).toEqual([start, false]);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(warnings.messages()).toHaveLength(1);
});

test("a clamp clock pauses when addition overflows despite a finite scaled delta", () => {
    const clock = new GlobalClock({ start: 1e308, end: 1.5e308 });
    clock.update(1e308);
    expect([clock.time, clock.playing]).toEqual([1e308, false]);
    expect(warnings.messages()).toHaveLength(1);
});

test.each(["clamp", "loop"])("a %s clock rejects an unrepresentable date before handling its finite range", range => {
    const clock = new GlobalClock({ epoch: EPOCH, start: 7, end: 10, range });
    const listener = jest.fn();
    clock.addTimeListener(listener);
    const previousDate = clock.date.getTime();
    expect([clock.time, clock.playing]).toEqual([7, true]);
    clock.setMultiplier(1e300);
    clock.update(2);
    expect([clock.time, clock.playing]).toEqual([7, false]);
    expect(clock.date.getTime()).toBe(previousDate);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith(7);
    expect(warnings.messages()).toHaveLength(1);
    expect(warnings.some("cannot advance to a time that is not representable")).toBe(true);
    clock.update(2);
    expect([clock.time, clock.playing]).toEqual([7, false]);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(warnings.messages()).toHaveLength(1);
});

test("a paused clock resumes from the same time when played", () => {
    const clock = new GlobalClock({ start: 10 });
    const listener = jest.fn();
    clock.addTimeListener(listener);
    expect(clock.playing).toBe(true);
    clock.pause();
    clock.update(5);
    expect([clock.playing, clock.time]).toEqual([false, 10]);
    expect(listener).not.toHaveBeenCalled();
    clock.play();
    clock.update(5);
    expect([clock.playing, clock.time]).toEqual([true, 15]);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith(15);
});

test("seek immediately notifies all time listeners while paused", () => {
    const clock = new GlobalClock(BOUNDED);
    const first = jest.fn();
    const second = jest.fn();
    clock.addTimeListener(first);
    clock.addTimeListener(second);
    clock.seek(42);
    for (const listener of [first, second]) {
        expect(listener).toHaveBeenCalledTimes(1);
        expect(listener).toHaveBeenCalledWith(42);
    }
});

test("frame listeners run once per valid update even while paused", () => {
    const clock = new GlobalClock(BOUNDED);
    const listener = jest.fn();
    clock.addFrameListener(listener);
    clock.update(3);
    expect(listener).toHaveBeenCalledTimes(1);
});

test.each([
    [{ epoch: EPOCH, start: 1e15 }, 0, "start is a time whose date-time cannot be represented"],
    [{ epoch: EPOCH, start: 10, end: -1e15 }, Infinity, "end is a time whose date-time cannot be represented"],
    [{ start: 10, end: 5 }, Infinity, "end is before global_clock.start"],
])("an invalid clock boundary %j uses %s with a warning", (option, expected, warning) => {
    const clock = new GlobalClock(option);
    expect(option.end === undefined ? clock.start : clock.end).toBe(expected);
    expect(warnings.some(warning)).toBe(true);
});

test("a clock without an epoch accepts large finite seconds", () => {
    const clock = new GlobalClock({ start: 1e15 });
    expect(clock.time).toBe(1e15);
    clock.seek(1e16);
    expect(clock.time).toBe(1e16);
    expect(warnings.messages()).toEqual([]);
});

test.each([
    { start: 10 }, { start: 10, end: 10 }, { start: 10, end: 5 },
])("loop falls back to clamp when no positive finite range exists in %j", option => {
    const clock = new GlobalClock({ ...option, range: "loop" });
    expect(clock.range).toBe("clamp");
    expect(warnings.some("range 'loop' requires")).toBe(true);
});

test.each([
    { epoch: EPOCH, start: 7, multiplier: 1e300 },
    { start: 7, multiplier: Number.MAX_VALUE },
])("an unrepresentable advancement in %j pauses at the previous time", option => {
    const clock = new GlobalClock(option);
    clock.setMultiplier(option.multiplier);
    clock.update(2);
    expect([clock.time, clock.playing]).toEqual([7, false]);
    expect(warnings.messages()).toHaveLength(1);
    clock.update(2);
    expect([clock.time, clock.playing]).toEqual([7, false]);
    expect(warnings.messages()).toHaveLength(1);
});

test("seek keeps a time whose date-time cannot be represented as given and applies the latest representable date", () => {
    const clock = new GlobalClock({ epoch: EPOCH, start: 7 });
    clock.seek(1e13);
    expect(clock.time).toBe(1e13);
    // Date が表せる最後の日時 (8.64e15 ms)。EPOCH は秒の区切りなので、ちょうどこの日時に止まる。
    expect(clock.date.toISOString()).toBe("+275760-09-13T00:00:00.000Z");
    expect(warnings.messages()).toHaveLength(1);
});

test("seek to Infinity keeps the sub-second part of the latest representable time and never goes before start", () => {
    const clock = new GlobalClock({ epoch: "2026-09-25T09:00:00.500Z", start: 8638209673199.5 });
    clock.seek(Infinity);
    expect(clock.time).toBe(Infinity);
    expect(clock.date.toISOString()).toBe("+275760-09-13T00:00:00.000Z");
});

test("dates at the maximum Date boundary remain valid", () => {
    const clock = new GlobalClock({ epoch: "1970-01-01T00:00:00Z" });
    clock.seek(8.64e12);
    // Date supports exactly 100 million days from the Unix epoch.
    expect(clock.date.getTime()).toBe(8.64e15);
});

test("clock API warnings keep the loader warning handler after load completes", async () => {
    const warned = jest.fn();
    const { scene } = await loadScene({ mapray_scene: "2.0" }, { warned });
    scene.global_clock.update(NaN);
    expect(warned).toHaveBeenCalledTimes(1);
    expect(warned).toHaveBeenCalledWith("global_clock.update() needs a non-negative finite delta_time (got NaN); ignored");
    expect(warnings.messages()).toEqual([]);
});

test("update warns without calling custom value conversions", () => {
    const convert = jest.fn(() => { throw new Error("conversion must not run"); });
    const clock = new GlobalClock({ start: 7 });
    const object = { toString: convert, toJSON: convert, [Symbol.toPrimitive]: convert };
    for (const value of [{ toString: null }, object, [object]]) {
        expect(() => clock.update(value)).not.toThrow();
    }
    expect(convert).not.toHaveBeenCalled();
    expect([clock.time, clock.multiplier, clock.playing]).toEqual([7, 1, true]);
    expect(warnings.messages()).toHaveLength(3);
});

test("concurrent loads keep constructor and later clock warnings with their own sinks", async () => {
    const firstWarning = jest.fn();
    const secondWarning = jest.fn();
    const [first, second] = await Promise.all([
        loadScene({ mapray_scene: "2.0", global_clock: { start: 10, end: 5 } },
            { warned: firstWarning }),
        loadScene({ mapray_scene: "2.0", global_clock: { mode: "realtime", autoplay: false } },
            { warned: secondWarning }),
    ]);
    first.scene.global_clock.update(-3);
    expect(() => second.scene.global_clock.pause()).toThrow("cannot be used in 'realtime' mode");
    expect(firstWarning.mock.calls.map(([message]) => message)).toEqual([
        "global_clock.end is before global_clock.start; global_clock.end is ignored",
        "global_clock.update() needs a non-negative finite delta_time (got -3); ignored",
    ]);
    expect(secondWarning.mock.calls.map(([message]) => message)).toEqual([
        "global_clock 'autoplay' is not used in 'realtime' mode (it always follows the current date and time); ignored",
    ]);
    expect(warnings.messages()).toEqual([]);
});

test("a nested warning callback cannot redirect a different clock warning", async () => {
    const secondWarning = jest.fn();
    const second = await loadScene({ mapray_scene: "2.0" }, { warned: secondWarning });
    const firstWarning = jest.fn(() => { second.scene.global_clock.update(-3); });
    const first = await loadScene({ mapray_scene: "2.0" }, { warned: firstWarning });
    first.scene.global_clock.update(NaN);
    expect(firstWarning).toHaveBeenCalledTimes(1);
    expect(firstWarning).toHaveBeenCalledWith("global_clock.update() needs a non-negative finite delta_time (got NaN); ignored");
    expect(secondWarning).toHaveBeenCalledTimes(1);
    expect(secondWarning).toHaveBeenCalledWith("global_clock.update() needs a non-negative finite delta_time (got -3); ignored");
    expect(warnings.messages()).toEqual([]);
});

test.each([
    [3, 10], [150, 100], [NaN, 10], [-Infinity, 10], [Infinity, 100],
])("seek of %s outside the clock range logs one INVALID_VALUE warning that names the end used (%s)", async (input, applied) => {
    const { scene, viewer } = await loadScene({ mapray_scene: "2.0", global_clock: BOUNDED });
    const logs = collectLogs(viewer);
    scene.global_clock.seek(input);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ code: "invalid_value", level: "warning", source: "scene_file", feature: "GlobalClock.seek()" });
    expect(logs[0].target).toBe(scene.global_clock);
    expect(logs[0].message).toContain("[10, 100]");
    expect(logs[0].message).toContain("using " + applied);
});

test("seek logs once for each out-of-range call", async () => {
    const { scene, viewer } = await loadScene({ mapray_scene: "2.0", global_clock: BOUNDED });
    const logs = collectLogs(viewer);
    scene.global_clock.seek(150);
    scene.global_clock.seek(150);
    scene.global_clock.seek(-1);
    expect(logs).toHaveLength(3);
});

test.each([10, 42.5, 100])("seek of %s inside the clock range does not log", async input => {
    const { scene, viewer } = await loadScene({ mapray_scene: "2.0", global_clock: BOUNDED });
    const logs = collectLogs(viewer);
    scene.global_clock.seek(input);
    expect(logs).toEqual([]);
    expect(warnings.messages()).toEqual([]);
});

test("seek does not throw outside the clock range", () => {
    const clock = new GlobalClock(BOUNDED);
    expect(() => clock.seek(150)).not.toThrow();
});
