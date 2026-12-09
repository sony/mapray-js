import { parseTargetRef } from "../dist/es/scenev2/target_ref";

test.each([
    ["drone#/position", { target: "drone", pointer: ["position"] }],
    ["route#/line_width", { target: "route", pointer: ["line_width"] }],
    ["a#/x/y", { target: "a", pointer: ["x", "y"] }],
    ["heli#/nodes/Rotor/orientation", { target: "heli", pointer: ["nodes", "Rotor", "orientation"] }],
    ["__proto__#/position", { target: "__proto__", pointer: ["position"] }],
])("target reference %j is split into id and pointer", (input, expected) => {
    expect(parseTargetRef(input)).toEqual(expected);
});

test.each([
    ["noseparator", /missing '#'/], ["#/x", /empty id/],
    ["a#x", /must start with '\/'/], ["a#/", /empty pointer segment/],
    ["a#/x//y", /empty pointer segment/], ["a#/x/", /empty pointer segment/],
    ["a#/x#/y", /multiple '#'/], ["flights/JAL123#/color", /dataset entity/],
    [null, /must be a string/], [7, /must be a string/],
    [{ toString: null }, /must be a string/], [{ toString: "drone#/position" }, /must be a string/],
    [[], /must be a string/],
])("invalid target reference %j throws a descriptive error", (input, message) => {
    expect(() => parseTargetRef(input)).toThrow(message);
});

test("target validation does not invoke custom string conversion", () => {
    const toString = jest.fn(() => "drone#/position");
    expect(() => parseTargetRef({ toString })).toThrow("target reference must be a string");
    expect(toString).not.toHaveBeenCalled();
});
