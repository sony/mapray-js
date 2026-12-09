import TimeBase from "../dist/es/scenev2/time_base";
import { parseSamples } from "../dist/es/scenev2/sample_parser";

const base = new TimeBase(0);

test("sample parsing groups matching targets and preserves packet order", () => {
    const warning = jest.fn();
    const samples = parseSamples([
        { target: "line#/line_width", time: "2026-09-25T09:00:02Z", value: 9 },
        { target: "line#/line_width", time: "2026-09-25T09:00:01Z", value: 5 },
    ], base, "packet of dataset 'd'", warning);
    expect(samples).toHaveLength(1);
    expect(samples[0].times).toEqual([
        Date.parse("2026-09-25T09:00:02Z") / 1000,
        Date.parse("2026-09-25T09:00:01Z") / 1000,
    ]);
    expect(samples[0].kv.values).toEqual([9, 5]);
    expect(warning).not.toHaveBeenCalled();
});

test("inconsistent shapes discard all samples for their target", () => {
    const warning = jest.fn();
    expect(parseSamples([
        { target: "line#/line_width", time: "2026-09-25T09:00:01Z", value: 5 },
        { target: "line#/line_width", time: "2026-09-25T09:00:02Z", value: [9, 11] },
    ], base, "packet of dataset 'd'", warning)).toEqual([]);
    expect(warning).toHaveBeenCalledWith(expect.stringContaining("all of the same kind"), expect.any(String), expect.any(String));
});

test("sparse vector samples are rejected instead of shifting later components", () => {
    const warning = jest.fn();
    const sparsePosition = [139.7, , 10];
    const samples = parseSamples([
        { target: "plane#/position", time: "2026-09-25T09:00:01Z", value: sparsePosition },
        { target: "plane#/position", time: "2026-09-25T09:00:02Z", value: [139.8, 35.7, 20] },
    ], base, "packet of dataset 'd'", warning);
    expect(samples).toEqual([]);
    expect(warning).toHaveBeenCalledWith(expect.stringContaining("all of the same kind"), expect.any(String), expect.any(String));
    expect(sparsePosition).toHaveLength(3);
});

test("a zero-length orientation sample is skipped without discarding valid samples", () => {
    const warning = jest.fn();
    const samples = parseSamples([
        { target: "model#/orientation", time: "2026-09-25T09:00:01Z", value: [0, 0, 0, 0] },
        { target: "model#/orientation", time: "2026-09-25T09:00:02Z", value: [0, 0, 0, 2] },
    ], base, "packet of dataset 'd'", warning);
    expect(samples).toHaveLength(1);
    expect(samples[0].kv.values).toEqual([0, 0, 0, 1]);
    expect(warning).toHaveBeenCalledWith(expect.stringContaining("quaternion of length 0"), expect.any(String), expect.any(String));
});

test("inherited sample properties are ignored", () => {
    const warning = jest.fn();
    const sample = Object.create({
        target: "line#/line_width",
        time: "2026-09-25T09:00:01Z",
        value: 5,
    });
    expect(parseSamples([sample], base, "packet of dataset 'd'", warning)).toEqual([]);
    expect(warning).toHaveBeenCalledWith("sample in packet of dataset 'd' requires a string target; ignored", expect.any(String), expect.any(String));
});
