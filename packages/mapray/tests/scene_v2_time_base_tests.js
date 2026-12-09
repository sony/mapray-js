import TimeBase from "../dist/es/scenev2/time_base";

const EPOCH_MS = Date.parse("2026-09-25T09:00:00Z");

test("a time base converts scene seconds back to the epoch date", () => {
    expect(new TimeBase(EPOCH_MS).toDate(90).toISOString()).toBe("2026-09-25T09:01:30.000Z");
});

test("a time base without an epoch has no date", () => {
    expect(new TimeBase().toDate(90)).toBeUndefined();
});

test.each([
    "1970-01-01T00:00:01.001Z",
    "1969-12-31T23:59:58.999Z",
])("a Unix time base preserves integer milliseconds when round-tripping %s", input => {
    const base = new TimeBase(0);
    expect(base.toDate(base.toSceneTime(input)).toISOString()).toBe(input);
});

test.each([
    [1.0019, "1970-01-01T00:00:01.001Z"],
    [-1.0019, "1969-12-31T23:59:58.999Z"],
])("a Unix time base still truncates fractional milliseconds for %s seconds", (time, expected) => {
    expect(new TimeBase(0).toDate(time).toISOString()).toBe(expected);
});

test.each([
    ["2026-09-25T09:00:10Z", 10],
    ["2026-09-25T09:00:00.123999Z", 0.123],
    ["2026-09-25T09:00:00.123+00:01", -59.877],
])("a date time base converts %s to %s scene seconds", (input, expected) => {
    expect(new TimeBase(EPOCH_MS).toSceneTime(input)).toBe(expected);
});

test("a realtime time base converts dates to Unix seconds", () => {
    // Unix epoch plus 123 seconds; zero is the required realtime epoch.
    expect(new TimeBase(0).toSceneTime("1970-01-01T00:02:03Z")).toBe(123);
});

test("a date time base without an epoch cannot place a date", () => {
    const base = new TimeBase();
    expect(base.hasEpoch).toBe(false);
    expect(base.toSceneTime("2026-09-25T09:00:10Z")).toBeUndefined();
    expect(base.problem("time", "2026-09-25T09:00:10Z")).toContain("requires global_clock.epoch");
});

test.each([42, "not a date", "2026-09-25T09:00:10", null])
   ("a date time base rejects invalid input %s", input => {
        const base = new TimeBase(EPOCH_MS);
        expect(base.toSceneTime(input)).toBeUndefined();
        expect(base.problem("time", input)).toContain("must be an RFC 3339 date-time");
    });

test("a date time base reports that numeric seconds are not accepted", () => {
    expect(new TimeBase(EPOCH_MS).problem("time", 42)).toContain("seconds are not accepted");
});

test("a seconds time base preserves finite animation seconds", () => {
    expect(new TimeBase(undefined, "seconds").toSceneTime(42.5)).toBe(42.5);
});

test.each([NaN, Infinity, "42", "2026-09-25T09:00:10Z"])
   ("a seconds time base rejects invalid input %s", input => {
        const base = new TimeBase(undefined, "seconds");
        expect(base.toSceneTime(input)).toBeUndefined();
        expect(base.problem("time", input)).toBe("time must be a number (seconds from the start of the animation)");
    });
