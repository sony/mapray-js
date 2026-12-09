import { captureWarnings, loadScene } from "./helpers/scene_v2";
import { TrackSamples } from "../dist/es/scenev2/curve_factory";

let warnings;
let now;
beforeEach(() => {
    warnings = captureWarnings();
    now = jest.spyOn(Date, "now").mockReturnValue(Date.parse("2026-09-25T09:30:00Z"));
});
afterEach(() => {
    warnings.restore();
    now.mockRestore();
});

async function loadRealtime(option = {}) {
    return (await loadScene({ mapray_scene: "2.0", global_clock: { mode: "realtime", ...option } })).scene.global_clock;
}

test("a realtime clock exposes only the current date and constant playback state", async () => {
    const clock = await loadRealtime();
    expect([clock.mode, clock.epoch, clock.time, clock.start, clock.end, clock.range, clock.playing, clock.multiplier])
        .toEqual(["realtime", undefined, undefined, undefined, undefined, undefined, true, 1]);
    expect(clock.date.toISOString()).toBe("2026-09-25T09:30:00.000Z");
    expect(warnings.messages()).toEqual([]);
});

test("a realtime clock follows system time rather than elapsed seconds", async () => {
    const clock = await loadRealtime();
    now.mockReturnValue(Date.parse("2026-09-25T09:30:10Z"));
    clock.update(0.016);
    expect(clock.date.toISOString()).toBe("2026-09-25T09:30:10.000Z");
});

test("a realtime clock holds its latest time until the system clock catches up", async () => {
    const clock = await loadRealtime();
    now.mockReturnValue(Date.parse("2026-09-25T09:29:50Z"));
    clock.update(5);
    expect(clock.date.toISOString()).toBe("2026-09-25T09:30:00.000Z");
    now.mockReturnValue(Date.parse("2026-09-25T09:30:01Z"));
    clock.update(5);
    expect(clock.date.toISOString()).toBe("2026-09-25T09:30:01.000Z");
});

test("a realtime clock ignores playback settings with one warning", async () => {
    const clock = await loadRealtime({ epoch: "2020-01-01T00:00:00Z", start: 3, end: 60, range: "loop", autoplay: false });
    expect([clock.epoch, clock.start, clock.end, clock.range, clock.playing]).toEqual([undefined, undefined, undefined, undefined, true]);
    expect(clock.date.toISOString()).toBe("2026-09-25T09:30:00.000Z");
    expect(warnings.messages()).toHaveLength(1);
    expect(warnings.some("'epoch', 'start', 'end', 'range', 'autoplay' are not used")).toBe(true);
});

test.each([["play", []], ["pause", []], ["seek", [42]], ["setMultiplier", [4]]])
   ("a realtime clock throws from %s and keeps its state", async (method, args) => {
        const clock = await loadRealtime();
        expect(() => clock[method](...args)).toThrow(`global_clock.${method}() cannot be used in 'realtime' mode`);
        expect([clock.playing, clock.multiplier, clock.date.toISOString()])
            .toEqual([true, 1, "2026-09-25T09:30:00.000Z"]);
        expect(warnings.messages()).toEqual([]);
    });

test("applying a packet advances a realtime clock that no frame has updated", async () => {
    const prune = jest.spyOn(TrackSamples.prototype, "pruneBefore");
    const { scene } = await loadScene({
        mapray_scene: "2.0",
        global_clock: { mode: "realtime" },
        data: [{
            id: "live",
            packets: [{
                entities: [{ id: "line", type: "marker_line", points: [139.71, 35.62, 13, 139.83, 35.74, 27] }],
                samples: [{ target: "line#/line_width", time: "2026-09-25T09:29:58Z", value: 5 }],
            }],
        }],
    });
    // 非表示のタブなどで、フレームが止まったまま 1 時間たったとする。
    now.mockReturnValue(Date.parse("2026-09-25T10:30:00Z"));
    prune.mockClear();
    await scene.getDataset("live").applyData({ samples: [
        { target: "line#/line_width", time: "2026-09-25T10:29:00Z", value: 4 },
        { target: "line#/line_width", time: "2026-09-25T10:31:00Z", value: 8 },
    ] });
    expect(scene.global_clock.date.toISOString()).toBe("2026-09-25T10:30:00.000Z");
    // 10:30 は 10:29 と 10:31 の中点なので、linear の値は (4 + 8) / 2。
    expect(scene.getEntityById("live/line").getLineWidth()).toBe(6);
    expect(prune).toHaveBeenCalledWith(Date.parse("2026-09-25T10:30:00Z") / 1000);
});

test("a realtime dataset prunes sample history as the clock advances", async () => {
    const prune = jest.spyOn(TrackSamples.prototype, "pruneBefore");
    const { scene } = await loadScene({
        mapray_scene: "2.0",
        global_clock: { mode: "realtime" },
        data: [{
            id: "live",
            packets: [{
                entities: [{ id: "line", type: "marker_line", points: [139.71, 35.62, 13, 139.83, 35.74, 27] }],
                samples: [
                    { target: "line#/line_width", time: "2026-09-25T09:29:58Z", value: 5 },
                    { target: "line#/line_width", time: "2026-09-25T09:30:05Z", value: 17 },
                ],
            }],
        }],
    });
    const initialCalls = prune.mock.calls.length;
    now.mockReturnValue(Date.parse("2026-09-25T09:30:06Z"));
    scene.global_clock.update(0.016);
    expect(scene.getEntityById("live/line").getLineWidth()).toBe(17);
    expect(prune.mock.calls.slice(initialCalls)).toEqual([[Date.parse("2026-09-25T09:30:06Z") / 1000]]);
});
