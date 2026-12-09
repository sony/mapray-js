import { errorText, isValidName, parseDateTime } from "../dist/es/scenev2/diagnostics";
import { describeValue } from "../dist/es/MaprayError";

test("errorText does not invoke custom object string conversion", () => {
    const toString = jest.fn(() => { throw new Error("must not be called"); });
    expect(errorText({ toString })).toBe("a non-Error object was thrown");
    expect(toString).not.toHaveBeenCalled();
});

test.each([[new Error("failure"), "failure"], ["failure", "failure"], [null, "null"], [7, "7"]])(
    "errorText preserves the message for case %#",
    (value, expected) => { expect(errorText(value)).toBe(expected); },
);


test.each([
    ["a string", "quoted \"name\"", "\"quoted \\\"name\\\"\""],
    ["a number", 17, "17"],
    ["a boolean", true, "true"],
    ["null", null, "null"],
    ["an array", ["2.0"], "array"],
    ["an object", { toString: null }, "object"],
])("describeValue safely describes %s", (_description, value, expected) => {
    expect(describeValue(value)).toBe(expected);
});

test("describeValue never invokes an object's conversion methods", () => {
    const convert = jest.fn(() => { throw new Error("must not convert"); });
    expect(describeValue({ toString: convert, toJSON: convert, [Symbol.toPrimitive]: convert })).toBe("object");
    expect(convert).not.toHaveBeenCalled();
});

test("errorText safely describes an Error with a non-string message", () => {
    const error = new Error();
    error.message = { toString: null };
    expect(errorText(error)).toBe("a non-Error object was thrown");
});


test.each([
    ["accepts a plain name", "plain", true],
    ["accepts spaces in a name", "name with spaces", true],
    ["rejects an empty name", "", false],
    ["rejects a name containing '#'", "a#b", false],
    ["rejects a name containing '/'", "a/b", false],
    ["rejects a name starting with '@'", "@camera", false],
    ["rejects a name starting with '$'", "$comment", false],
    ["rejects a non-string name", 4, false],
])("%s", (_description, value, expected) => {
    expect(isValidName(value)).toBe(expected);
});


test.each([
    ["2026-10-01T09:00:00Z", Date.UTC(2026, 9, 1, 9)],
    ["2026-10-01T18:00:00+09:00", Date.UTC(2026, 9, 1, 9)],
    ["2026-10-01T00:00:00-09:00", Date.UTC(2026, 9, 1, 9)],
    ["2026-10-01T09:00:00-00:00", Date.UTC(2026, 9, 1, 9)],
    ["2026-10-01t09:00:00Z", Date.UTC(2026, 9, 1, 9)],
    ["2026-10-01T09:00:00z", Date.UTC(2026, 9, 1, 9)],
    ["2026-10-01t18:00:00+09:00", Date.UTC(2026, 9, 1, 9)],
    ["2024-02-29T00:00:00Z", Date.UTC(2024, 1, 29)],
    ["2000-02-29T00:00:00Z", Date.UTC(2000, 1, 29)],
    ["0050-01-01T00:00:00Z", Date.parse("0050-01-01T00:00:00Z")],
])("parseDateTime parses zoned date-time %s", (value, expected) => {
    expect(parseDateTime(value)).toBe(expected);
});


test.each([
    "2026-10-01T09:00:00",
    "2026-10-01",
    "2026-10-01T09:00:00+24:00",
    "2026-10-01T09:00:00+09:60",
])("parseDateTime rejects date-time without a valid zone: %s", value => {
    expect(parseDateTime(value)).toBeUndefined();
});


test.each([
    "2026-02-30T09:00:00Z",
    "2025-02-29T09:00:00Z",
    "2100-02-29T09:00:00Z",
    "2026-13-01T09:00:00Z",
    "2026-10-01T24:00:00Z",
    "2026-10-01T09:60:00Z",
])("parseDateTime rejects nonexistent date-time %s", value => {
    expect(parseDateTime(value)).toBeUndefined();
});


test("parseDateTime does not depend on Date.parse, which cannot read a lowercase t or z in some browsers", () => {
    // Firefox は小文字の t と z を、Safari は小文字の z を Date.parse で読めず NaN を返す。
    const parse = jest.spyOn(Date, "parse").mockReturnValue(NaN);
    try {
        expect(parseDateTime("2026-10-01t09:00:00z")).toBe(Date.UTC(2026, 9, 1, 9));
        expect(parseDateTime("2026-10-01T18:00:00.5+09:00")).toBe(Date.UTC(2026, 9, 1, 9, 0, 0, 500));
    } finally {
        parse.mockRestore();
    }
});


test("parseDateTime rejects leap seconds", () => {
    expect(parseDateTime("2026-10-01T09:00:60Z")).toBeUndefined();
});


test("parseDateTime truncates fractions finer than milliseconds", () => {
    const start = Date.UTC(2026, 0, 1);
    expect(parseDateTime("2026-01-01T00:00:00.0001Z")).toBe(start);
    expect(parseDateTime("2026-01-01T00:00:00.123999Z")).toBe(start + 123);
    expect(parseDateTime("2026-01-01T09:00:00.5+09:00")).toBe(start + 500);
});
