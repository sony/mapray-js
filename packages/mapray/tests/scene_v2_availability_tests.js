import AvailabilityTracker, { parseAvailability, UNBOUNDED } from "../dist/es/scenev2/availability";
import TimeBase from "../dist/es/scenev2/time_base";
import { captureWarnings } from "./helpers/scene_v2";

const EPOCH = "2026-06-01T00:00:00Z";
const START = "2026-06-01T00:00:10Z";
const END = "2026-06-01T00:00:20Z";
let warnings;
beforeEach(() => { warnings = captureWarnings(); });
afterEach(() => { warnings.restore(); });

test("parseAvailability converts RFC 3339 bounds to scene seconds", () => {
    const base = new TimeBase(Date.parse(EPOCH));
    // 10 秒後と 20 秒後の日時なので、期間は [10, 20)。
    expect(parseAvailability({ start: START, end: END }, base, "layer")).toEqual({ start: 10, end: 20 });
});

test.each([
    ["both bounds", {}, { start: -Infinity, end: Infinity }],
    ["the start bound", { end: END }, { start: -Infinity, end: 20 }],
    ["the end bound", { start: START }, { start: 10, end: Infinity }],
])("parseAvailability leaves %s unbounded when omitted", (_label, json, expected) => {
    expect(parseAvailability(json, new TimeBase(Date.parse(EPOCH)), "layer")).toEqual(expected);
});

test.each([
    ["an omitted value", undefined],
    ["a null value", null],
    ["an array", []],
    ["a string", "invalid"],
])("parseAvailability uses an unbounded interval for %s", (_label, json) => {
    expect(parseAvailability(json, new TimeBase(), "layer")).toEqual(UNBOUNDED);
    expect(warnings.messages()).toHaveLength(json === undefined ? 0 : 1);
});

test.each([
    ["seconds", 12, "seconds are not accepted"],
    ["an offsetless date", "2026-06-01T00:00:10", "RFC 3339"],
    ["an impossible date", "2026-06-31T00:00:10Z", "RFC 3339"],
])("parseAvailability warns and ignores a start bound written as %s", (_label, start, message) => {
    expect(parseAvailability({ start, end: END }, new TimeBase(Date.parse(EPOCH)), "layer"))
        .toEqual({ start: -Infinity, end: 20 });
    expect(warnings.some(message)).toBe(true);
});

test("parseAvailability warns when a playback clock has no epoch", () => {
    expect(parseAvailability({ start: START }, new TimeBase(), "layer")).toEqual(UNBOUNDED);
    expect(warnings.some("requires global_clock.epoch")).toBe(true);
});

test("parseAvailability converts realtime dates without a playback epoch", () => {
    // realtime は Unix 紀元を基点にする。START は Unix 時間 1780272010 秒。
    expect(parseAvailability({ start: START }, new TimeBase(0), "layer").start).toBe(1780272010);
});

test("parseAvailability warns about unknown keys but permits comments", () => {
    parseAvailability({ "$comment": "Interval", extra: 3 }, new TimeBase(), "layer");
    expect(warnings.messages()).toHaveLength(1);
    expect(warnings.some("unknown key 'extra'")).toBe(true);
});

test("AvailabilityTracker enters and leaves a half-open interval without duplicate notifications", () => {
    const tracker = new AvailabilityTracker(5);
    const presence = { show: jest.fn(), hide: jest.fn() };
    tracker.add("layer", presence, { start: 10, end: 20 });
    expect(tracker.isShown("layer")).toBe(false);
    expect(presence.show).not.toHaveBeenCalled();
    tracker.update(10);
    tracker.update(15);
    expect(tracker.isShown("layer")).toBe(true);
    expect(presence.show).toHaveBeenCalledTimes(1);
    tracker.update(20);
    tracker.update(25);
    expect(tracker.isShown("layer")).toBe(false);
    expect(presence.hide).toHaveBeenCalledTimes(1);
    tracker.update(12);
    expect(tracker.isShown("layer")).toBe(true);
    expect(presence.show).toHaveBeenCalledTimes(2);
});

test("AvailabilityTracker immediately shows a newly registered item inside its interval", () => {
    const presence = { show: jest.fn(), hide: jest.fn() };
    const tracker = new AvailabilityTracker(12);
    tracker.add("layer", presence, UNBOUNDED);
    tracker.refresh();
    expect(tracker.isShown("layer")).toBe(true);
    expect(presence.show).toHaveBeenCalledTimes(1);
});

test("AvailabilityTracker hides an old item before replacing its key", () => {
    const tracker = new AvailabilityTracker(12);
    const old = { show: jest.fn(), hide: jest.fn() };
    const replacement = { show: jest.fn(), hide: jest.fn() };
    tracker.add("layer", old, UNBOUNDED);
    tracker.add("layer", replacement, UNBOUNDED);
    expect(old.hide).toHaveBeenCalledTimes(1);
    expect(replacement.show).toHaveBeenCalledTimes(1);
    expect(tracker.isShown("layer")).toBe(true);
});

test("AvailabilityTracker removes a shown item only once", () => {
    const tracker = new AvailabilityTracker(12);
    const presence = { show: jest.fn(), hide: jest.fn() };
    tracker.add("layer", presence, UNBOUNDED);
    tracker.remove("layer");
    tracker.remove("layer");
    tracker.refresh();
    expect(tracker.isShown("layer")).toBe(false);
    expect(presence.hide).toHaveBeenCalledTimes(1);
    expect(presence.show).toHaveBeenCalledTimes(1);
});

test("AvailabilityTracker removes an absent item without hiding it", () => {
    const tracker = new AvailabilityTracker(5);
    const presence = { show: jest.fn(), hide: jest.fn() };
    tracker.add("layer", presence, { start: 10, end: 20 });
    tracker.remove("layer");
    expect(tracker.isShown("layer")).toBe(false);
    expect(presence.hide).not.toHaveBeenCalled();
});

test("AvailabilityTracker forgets removed items without changing their visibility", () => {
    const tracker = new AvailabilityTracker(12);
    const presence = { show: jest.fn(), hide: jest.fn(), isPresent: jest.fn(() => true) };
    tracker.add("layer", presence, UNBOUNDED);
    expect(tracker.isShown("layer")).toBe(true);
    presence.isPresent.mockReturnValue(false);
    tracker.update(13);
    tracker.refresh();
    expect(tracker.isShown("layer")).toBe(false);
    expect(presence.isPresent).toHaveBeenCalledTimes(1);
    expect(presence.show).toHaveBeenCalledTimes(1);
    expect(presence.hide).not.toHaveBeenCalled();
    tracker.setInterval("layer", UNBOUNDED);
    expect(tracker.isShown("layer")).toBe(false);
});

test("AvailabilityTracker re-evaluates an updated interval immediately", () => {
    const tracker = new AvailabilityTracker(12);
    const presence = { show: jest.fn(), hide: jest.fn() };
    tracker.add("layer", presence, { start: 10, end: 20 });
    tracker.setInterval("layer", { start: 15, end: 30 });
    expect(tracker.isShown("layer")).toBe(false);
    expect(presence.hide).toHaveBeenCalledTimes(1);
    tracker.setInterval("layer", UNBOUNDED);
    expect(tracker.isShown("layer")).toBe(true);
    expect(presence.show).toHaveBeenCalledTimes(2);
});

test("AvailabilityTracker applies a changed gate when refreshed", () => {
    const tracker = new AvailabilityTracker(12);
    const presence = { show: jest.fn(), hide: jest.fn() };
    let visible = false;
    tracker.add("layer", presence, UNBOUNDED, () => visible);
    expect(tracker.isShown("layer")).toBe(false);
    visible = true;
    tracker.refresh();
    expect(tracker.isShown("layer")).toBe(true);
    expect(presence.show).toHaveBeenCalledTimes(1);
    visible = false;
    tracker.refresh();
    tracker.refresh();
    expect(tracker.isShown("layer")).toBe(false);
    expect(presence.hide).toHaveBeenCalledTimes(1);
});

test.each([
    ["an empty interval", { start: 10, end: 10 }],
    ["a reversed interval", { start: 20, end: 10 }],
])("AvailabilityTracker never shows an item with %s", (_label, interval) => {
    const tracker = new AvailabilityTracker(12);
    const presence = { show: jest.fn(), hide: jest.fn() };
    tracker.add("layer", presence, interval);
    tracker.update(10);
    tracker.update(20);
    expect(tracker.isShown("layer")).toBe(false);
    expect(presence.show).not.toHaveBeenCalled();
});
