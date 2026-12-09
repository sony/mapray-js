import Type from "../dist/es/animation/Type";
import Time from "../dist/es/animation/Time";
import KFLinearCurve from "../dist/es/animation/KFLinearCurve";
import KFStepCurve from "../dist/es/animation/KFStepCurve";
import KFQuatLinearCurve from "../dist/es/animation/KFQuatLinearCurve";
import ConstantCurve from "../dist/es/animation/ConstantCurve";
import { parseKeyValues, createCurve, checkAscending, parseInterpolation, TrackSamples } from "../dist/es/scenev2/curve_factory";
import { DIGITS_QUATERNION } from "./helpers/numeric";

const at = (curve, t, type) => curve.getValue(Time.fromNumber(t), type);

test.each([
    [[2, 7], "number"], [["bold", "normal"], "string"],
    [[[2, 3], [5, 7]], "vector2"],
    [[[2, 3, 5], [7, 11, 13]], "vector3"],
    [[[2, 3, 5, 7], [11, 13, 17, 19]], "vector4"],
])("value shapes infer the expected type for %j", (values, type) => {
    expect(parseKeyValues(values, 2, "t", jest.fn()).type).toBe(Type.find(type));
});

test("vector values are flattened in keyframe order", () => {
    expect(parseKeyValues([[2, 3, 5], [7, 11, 13]], 2, "t", jest.fn()).values).toEqual([2, 3, 5, 7, 11, 13]);
});

test.each([
    [null, 2], [[], 0], [[2, 3, 5], 2], [[2, "a"], 2],
    [[[2, 3, 5], [7, 11]], 2], [[[2], [3]], 2],
    [[[2, 3, 5, 7, 11], [13, 17, 19, 23, 29]], 2],
    [[NaN, 3], 2], [[2, Infinity], 2], [[[2, 3], [5, -Infinity]], 2],
])("invalid value shapes are rejected with a warning for %j and count %j", (values, count) => {
    const warning = jest.fn();
    expect(parseKeyValues(values, count, "t", warning)).toBeNull();
    expect(warning).toHaveBeenCalledTimes(1);
});

test("flat vector values are rejected with an array-shape hint", () => {
    const warning = jest.fn();
    expect(parseKeyValues([2, 3, 5, 7, 11, 13], 2, "t", warning)).toBeNull();
    expect(warning).toHaveBeenCalledWith(expect.stringContaining("write vector values as arrays"), expect.any(String), expect.any(String));
});

test.each([["linear", KFLinearCurve, 7], ["step", KFStepCurve, 2]])(
    "%s interpolation evaluates the expected number between keyframes",
    (interpolation, cls, expected) => {
        const kv = parseKeyValues([2, 12], 2, "t", jest.fn());
        const curve = createCurve(interpolation, kv, [3, 13], "t", jest.fn());
        expect(curve).toBeInstanceOf(cls);
        // 8 秒は [3, 13] の中点。linear は (2 + 12) / 2、step は前の値。
        expect(at(curve, 8, kv.type)).toBe(expected);
    },
);

test.each([["linear", 1, 2], ["linear", 17, 12], ["step", 1, 2], ["step", 17, 12]])(
    "%s interpolation clamps time %j to endpoint value %j", (interpolation, time, expected) => {
        const kv = parseKeyValues([2, 12], 2, "t", jest.fn());
        expect(at(createCurve(interpolation, kv, [3, 13], "t", jest.fn()), time, kv.type)).toBe(expected);
    },
);

// heading 90 度は Z 軸まわりの -90 度。identity との中点は -45 度。
const EAST = [0, 0, -Math.SQRT1_2, Math.SQRT1_2];

test("linear orientation interpolation uses normalized spherical interpolation", () => {
    const kv = parseKeyValues([[0, 0, 0, 1], EAST], 2, "m#/orientation", jest.fn());
    const curve = createCurve("linear", kv, [2, 4], "m#/orientation", jest.fn());
    expect(curve).toBeInstanceOf(KFQuatLinearCurve);
    const mid = at(curve, 3, kv.type);
    expect(Math.hypot(...mid)).toBeCloseTo(1, DIGITS_QUATERNION);
    expect(mid[2]).toBeCloseTo(-Math.sin(Math.PI / 8), DIGITS_QUATERNION);
    expect(mid[3]).toBeCloseTo(Math.cos(Math.PI / 8), DIGITS_QUATERNION);
});

test("step orientation interpolation uses the preceding quaternion", () => {
    const kv = parseKeyValues([[0, 0, 0, 1], EAST], 2, "m#/orientation", jest.fn());
    const curve = createCurve("step", kv, [2, 4], "m#/orientation", jest.fn());
    expect(curve).toBeInstanceOf(KFStepCurve);
    expect(Array.from(at(curve, 3, kv.type))).toEqual([0, 0, 0, 1]);
});

test("opposite quaternion signs do not change the interpolated direction", () => {
    const kv = parseKeyValues([EAST, EAST.map(v => -v)], 2, "m#/orientation", jest.fn());
    const mid = at(createCurve("linear", kv, [2, 4], "m#/orientation", jest.fn()), 3, kv.type);
    EAST.forEach((v, i) => expect(mid[i]).toBeCloseTo(v, DIGITS_QUATERNION));
});

test("four color components use component-wise linear interpolation", () => {
    const kv = parseKeyValues([[0.2, 0.4, 0.6, 0.8], [0.4, 0.6, 0.8, 1]], 2, "t#/color", jest.fn());
    const curve = createCurve("linear", kv, [2, 4], "t#/color", jest.fn());
    expect(kv.quaternion).toBeUndefined();
    expect(curve).toBeInstanceOf(KFLinearCurve);
    // 中点の各成分は前後の算術平均。
    [0.3, 0.5, 0.7, 0.9].forEach((v, i) =>
        expect(at(curve, 3, kv.type)[i]).toBeCloseTo(v, DIGITS_QUATERNION));
});

test.each([2, Number.MAX_VALUE, Number.MIN_VALUE])("quaternions normalize finite magnitude %j", magnitude => {
    const kv = parseKeyValues([[0, 0, -magnitude, magnitude]], 1, "m#/orientation", jest.fn());
    kv.values.forEach((v, i) => expect(v).toBeCloseTo(EAST[i], DIGITS_QUATERNION));
});

test("a zero-length quaternion skips the track", () => {
    const warning = jest.fn();
    expect(parseKeyValues([EAST, [0, 0, 0, 0]], 2, "m#/orientation", warning)).toBeNull();
    expect(warning).toHaveBeenCalledWith(expect.stringContaining("quaternion of length 0"), expect.any(String), expect.any(String));
});

test("sample value errors include the packet location", () => {
    const warning = jest.fn();
    expect(parseKeyValues([[0, 0, 0, 0]], 1, "m#/orientation", warning, "packet[2]")).toBeNull();
    expect(warning).toHaveBeenCalledWith(expect.stringContaining("packet[2]"), expect.any(String), expect.any(String));
});

test.each(["linear", "step"])("one numeric keyframe produces a constant for %s", interpolation => {
    const kv = parseKeyValues([3], 1, "t", jest.fn());
    const curve = createCurve(interpolation, kv, [5], "t", jest.fn());
    expect(curve).toBeInstanceOf(ConstantCurve);
    expect(at(curve, 100, kv.type)).toBe(3);
});

test("string values use step interpolation", () => {
    const kv = parseKeyValues(["bold", "normal"], 2, "t", jest.fn());
    expect(at(createCurve("step", kv, [2, 4], "t", jest.fn()), 3, kv.type)).toBe("bold");
});

test.each([["bold"], ["bold", "normal"]].map(values => [values]))("string values reject linear interpolation for %j", values => {
    const warning = jest.fn();
    const kv = parseKeyValues(values, values.length, "t", warning);
    expect(createCurve("linear", kv, values.map((_, i) => i + 2), "t", warning)).toBeNull();
    expect(warning).toHaveBeenCalledWith(expect.stringContaining("require 'step'"), expect.any(String), expect.any(String));
});

test.each(["linear", "step"])("supported interpolation %j is accepted", value => {
    expect(parseInterpolation(value, "t", jest.fn())).toBe(value);
});

test.each(["cubic", "quatlinear", "slerp", "unknown", null])("unsupported interpolation %j is warned and rejected", value => {
    const warning = jest.fn();
    expect(parseInterpolation(value, "t", warning)).toBeNull();
    expect(warning).toHaveBeenCalledTimes(1);
});

test.each([{ toString: null }, { toString: "linear" }, ["linear"], {}])(
    "non-string interpolation %j is rejected without coercion", value => {
        const warning = jest.fn();
        expect(parseInterpolation(value, "t", warning)).toBeNull();
        expect(warning).toHaveBeenCalledWith("interpolation must be a string (track 't'); track skipped", expect.any(String), expect.any(String));
    },
);

test("interpolation validation does not invoke custom string conversion", () => {
    const toString = jest.fn(() => "linear");
    expect(parseInterpolation({ toString }, "t", jest.fn())).toBeNull();
    expect(toString).not.toHaveBeenCalled();
});

test("strictly ascending times are accepted", () => {
    expect(checkAscending([2, 3, 7], "t", jest.fn())).toBe(true);
});

test.each([[], [2, 2], [3, 2], [NaN], [Infinity], [2, -Infinity]].map(times => [times]))("invalid ascending times are rejected for %j", times => {
    const warning = jest.fn();
    expect(checkAscending(times, "t", warning)).toBe(false);
    expect(warning).toHaveBeenCalledTimes(1);
});

test("curve creation rejects mismatched time and value counts", () => {
    const warning = jest.fn();
    const kv = parseKeyValues([3], 1, "t", warning);
    expect(createCurve("linear", kv, [2, 4], "t", warning)).toBeNull();
    expect(warning).toHaveBeenCalledTimes(1);
});

test.each(["3", { toString: null }, { valueOf: null }, Infinity])(
    "curve creation rejects non-numeric vector component %j without coercion", value => {
        const warning = jest.fn();
        const kv = { type: Type.find("vector2"), dimension: 2, values: [2, value] };
        expect(createCurve("linear", kv, [3], "t", warning)).toBeNull();
        expect(warning).toHaveBeenCalledWith("vector values must contain finite numbers (track 't'); track skipped", expect.any(String), expect.any(String));
    },
);

describe("TrackSamples", () => {
    const number = Type.find("number");
    const values = entries => ({ type: number, dimension: 1, values: entries });

    test("merges samples in time order and overwrites duplicate timestamps", () => {
        const samples = new TrackSamples("linear", number, 1);
        samples.merge([10], values([1]));
        expect(samples.updateCurve()).toBe(true);
        expect(samples.curve).toBeInstanceOf(ConstantCurve);
        samples.merge([30, 20], values([3, 2]));
        expect(samples.updateCurve()).toBe(true);
        const curve = samples.curve;
        samples.merge([20, 10], values([21, 11]));
        expect(samples.updateCurve()).toBe(false);
        expect(samples.curve).toBe(curve);
        expect(at(curve, 15, number)).toBe(16);
        expect(samples.length).toBe(3);
    });

    test("batch merge sorts reverse-order samples and uses the last duplicate value", () => {
        const samples = new TrackSamples("linear", number, 1);
        const times = Array.from({ length: 1500 }, (_, index) => 1500 - index);
        const entries = times.map(time => time * 2);
        times.push(500);
        entries.push(4000);
        samples.merge(times, values(entries));
        samples.updateCurve();
        expect(samples.length).toBe(1500);
        expect(at(samples.curve, 1, number)).toBe(2);
        expect(at(samples.curve, 499.5, number)).toBe(2499);
        expect(at(samples.curve, 1500, number)).toBe(3000);
    });

    test("pruning keeps the latest sample at or before the time and all later samples", () => {
        const samples = new TrackSamples("linear", number, 1);
        samples.merge([3, 13, 23], values([2, 12, 22]));
        expect(samples.pruneBefore(8)).toBe(false);
        expect(samples.pruneBefore(18)).toBe(true);
        expect(samples.firstTime).toBe(13);
        expect(samples.pruneBefore(100)).toBe(true);
        expect(samples.firstTime).toBe(23);
        expect(samples.pruneBefore(200)).toBe(false);
        expect(samples.length).toBe(1);
    });

    test("replaces vector values without changing their dimensions", () => {
        const samples = new TrackSamples("step", Type.find("vector2"), 2);
        samples.merge([3, 13], { type: Type.find("vector2"), dimension: 2, values: [2, 5, 7, 11] });
        samples.updateCurve();
        samples.merge([13], { type: Type.find("vector2"), dimension: 2, values: [17, 19] });
        samples.updateCurve();
        expect(Array.from(at(samples.curve, 13, Type.find("vector2")))).toEqual([17, 19]);
    });
});
