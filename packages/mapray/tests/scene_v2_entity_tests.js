import Entity from "../dist/es/Entity";
import MarkerLineEntity from "../dist/es/MarkerLineEntity";
import PathEntity from "../dist/es/PathEntity";
import PolygonEntity from "../dist/es/PolygonEntity";
import TextEntity from "../dist/es/TextEntity";
import GeoPoint from "../dist/es/GeoPoint";
import PinEntity from "../dist/es/PinEntity";
import TextPinEntity from "../dist/es/TextPinEntity";
import MakiPinEntity from "../dist/es/MakiPinEntity";
import ModelEntity from "../dist/es/ModelEntity";
import ModelContainer from "../dist/es/ModelContainer";
import ImageIconEntity from "../dist/es/ImageIconEntity";
import { ImageIconLoader } from "../dist/es/IconLoader";
import { URLResource } from "../dist/es/Resource";
import AltitudeMode from "../dist/es/AltitudeMode";
import GeoMath from "../dist/es/GeoMath";
import Orientation from "../dist/es/Orientation";
import { createEntity, toOrientation, entityKeys, loadImage } from "../dist/es/scenev2/entity_factory";
import { newFakeScene, MemoryResource } from "./helpers/scene_v2";
import { flushMicrotasks } from "./helpers/async";
import { collectLogs } from "./helpers/logs";
import { DIGITS_QUATERNION, DIGITS_RECONSTRUCTED_ROTATION, DIGITS_TRIG } from "./helpers/numeric";
import { createSeededRandom } from "./helpers/random";
import ConstantCurve from "../dist/es/animation/ConstantCurve";
import Type from "../dist/es/animation/Type";
import Time from "../dist/es/animation/Time";
import Updater from "../dist/es/animation/Updater";
import { LogCode } from "../dist/es/MaprayError";
import { loadModels } from "../dist/es/scenev2/model_loader";
import { TEXT_ENTRY_GETTERS } from "./helpers/text_entry";

// 描画は対象外。エンティティの生成時に作る WebGL material だけを差し替える。
jest.mock("../dist/es/PinMaterial", () => jest.fn().mockImplementation(() => ({})));
jest.mock("../dist/es/ImageIconMaterial", () => jest.fn().mockImplementation(() => ({})));

const POINTS = [139.71, 35.62, 13, 139.83, 35.74, 27, 139.92, 35.81, 39];
const POSITION = [139.71, 35.62, 13];
function context(extra = {}) {
    return { scene: newFakeScene(), refs: Object.create(null), base: new MemoryResource({}, "scene.json"),
        warn: jest.fn(), images: { direct: new ImageIconLoader({ retain: false }), fallback: new ImageIconLoader({ retain: false }) }, isCanceled: () => false, ...extra };
}
function line(extra = {}) { return { type: "marker_line", points: POINTS.slice(0, 6), ...extra }; }

test.each([["marker_line"], { toString: null }].map(type => [type]))("createEntity rejects non-string type %j without coercion", type => {
    const ctx = context();
    expect(createEntity(ctx, line({ type }))).toBeNull();
    expect(ctx.warn).toHaveBeenCalledTimes(1);
    expect(ctx.warn).toHaveBeenCalledWith("entity type must be a string; entity ignored", expect.any(String), expect.any(String));
});

test("marker lines use the flat points array", () => {
    const e = createEntity(context(), line());
    expect(e).toBeInstanceOf(MarkerLineEntity);
    expect(e.num_points).toBe(2);
    expect(Array.from(e.getPointAt(1))).toEqual([139.83, 35.74, 27]);
});

test.each([
    ["line width", { line_width: 3.5 }, e => e.getLineWidth(), 3.5],
    ["extruded height", { extruded_height: 17 }, e => e.getExtrudedHeight(), 17],
    ["start arrow", { start_arrow: true }, e => e.start_arrow, true],
    ["end arrow", { end_arrow: true }, e => e.end_arrow, true],
    ["visibility", { visibility: false }, e => e.visibility, false],
    ["altitude mode", { altitude_mode: "relative" }, e => e.altitude_mode, AltitudeMode.RELATIVE],
    ["pickability", { pickable: false }, e => e.isPickable(), false],
    ["render type", { altitude_mode: "clamp", render_type: "bake" }, e => e.render_type, Entity.RenderType.BAKE],
    ["bake target", { bake_target: "structure" }, e => e.bake_target, Entity.BakeTarget.STRUCTURE],
])("marker lines apply the %s setting", (_name, json, read, value) => {
    expect(read(createEntity(context(), line(json)))).toBe(value);
});

test("marker lines apply all color components", () => {
    expect(Array.from(createEntity(context(), line({ color: [0.2, 0.4, 0.7] })).getColor())).toEqual([0.2, 0.4, 0.7]);
});

test.each([undefined, -5, Infinity, "wide"])("invalid or omitted line widths use the table default for %s", value => {
    const ctx = context();
    expect(createEntity(ctx, line({ line_width: value })).getLineWidth()).toBe(1);
    expect(ctx.warn).toHaveBeenCalledTimes(value === undefined ? 0 : 1);
});

test("line opacity defaults to the table value after invalid input", () => {
    const e = createEntity(context(), line({ opacity: 1.7 }));
    // opacity には公開 getter が無いため、setter が設定する内部値を確認する。
    expect(e._opacity).toBe(1);
});

test.each([
    ["geodesic", Entity.ArcType.GEODESIC],
    ["rhumb", Entity.ArcType.RHUMB],
    ["straight", Entity.ArcType.STRAIGHT],
])("marker lines apply the arc type %s", (value, arc_type) => {
    expect(createEntity(context(), line({ arc_type: value })).arc_type).toBe(arc_type);
});

test("paths apply the arc type", () => {
    const e = createEntity(context(), { type: "path", points: POINTS.slice(0, 6), lengths: [3, 11], arc_type: "rhumb" });
    expect(e.arc_type).toBe(Entity.ArcType.RHUMB);
});

test("omitted arc_type uses straight without warnings", () => {
    const ctx = context();
    const e = createEntity(ctx, line());
    expect([e.arc_type, ctx.warn.mock.calls.length]).toEqual([Entity.ArcType.STRAIGHT, 0]);
});

test.each(["great_circle", "GEODESIC", null, 3])("an invalid arc_type %j uses the table default with one warning", value => {
    const ctx = context();
    const e = createEntity(ctx, line({ arc_type: value }));
    expect([e.arc_type, ctx.warn.mock.calls]).toEqual([Entity.ArcType.STRAIGHT, [['arc_type of marker_line entity must be one of "straight", "geodesic", "rhumb"; ignored', expect.any(String), expect.any(String)]]]);
});

test("arc_type is kept when altitude_mode is clamp", () => {
    const e = createEntity(context(), line({ altitude_mode: "clamp", arc_type: "geodesic" }));
    expect([e.altitude_mode, e.arc_type]).toEqual([AltitudeMode.CLAMP, Entity.ArcType.GEODESIC]);
});

test.each(["marker_line", "path"])("entity keys of %s include arc_type", type => {
    expect(entityKeys(type)).toContain("arc_type");
});

test("entity keys of polygon do not include arc_type", () => {
    expect(entityKeys("polygon")).not.toContain("arc_type");
});

test("marker lines apply dash, dash_gap_color and dash_gap_opacity", () => {
    const ctx = context();
    const e = createEntity(ctx, line({ dash: [5, 3, 1], dash_gap_color: [0, 0.5, 1], dash_gap_opacity: 0.25 }));
    expect([e.dash, Array.from(e.dash_gap_color), e.dash_gap_opacity, ctx.warn.mock.calls.length]).toEqual([[5, 3, 1], [0, 0.5, 1], 0.25, 0]);
});

test("paths apply dash", () => {
    const e = createEntity(context(), { type: "path", points: POINTS.slice(0, 6), lengths: [3, 11], dash: [12, 3] });
    expect(e.dash).toEqual([12, 3]);
});

test("omitted dash keys draw a solid line without warnings", () => {
    const ctx = context();
    const e = createEntity(ctx, line());
    expect([e.dash, e.dash_gap_color, e.dash_gap_opacity, ctx.warn.mock.calls.length]).toEqual([[], null, 1, 0]);
});

test.each([["12,3"], [[-1, 2]], [[0, 0]], [[null]], [new Array(17).fill(1)]])("an invalid dash %j uses the table default with one warning", value => {
    const ctx = context();
    const e = createEntity(ctx, line({ dash: value }));
    expect([e.dash, ctx.warn.mock.calls]).toEqual([[], [["dash of marker_line entity must be an array of up to 16 non-negative numbers whose sum is positive unless empty; ignored", expect.any(String), expect.any(String)]]]);
});

test("an invalid dash_gap_color is ignored with one warning", () => {
    const ctx = context();
    const e = createEntity(ctx, line({ dash_gap_color: [2, 0, 0] }));
    expect([e.dash_gap_color, ctx.warn.mock.calls]).toEqual([null, [["dash_gap_color of marker_line entity must be an array of 3 numbers; ignored", expect.any(String), expect.any(String)]]]);
});

test.each([-0.1, 1.5, "1"])("an invalid dash_gap_opacity %j uses the table default with one warning", value => {
    const ctx = context();
    const e = createEntity(ctx, line({ dash_gap_opacity: value }));
    expect([e.dash_gap_opacity, ctx.warn.mock.calls]).toEqual([1, [["dash_gap_opacity of marker_line entity must be a number in [0, 1]; ignored", expect.any(String), expect.any(String)]]]);
});

test.each(["marker_line", "path"])("entity keys of %s include the dash keys", type => {
    expect(entityKeys(type)).toEqual(expect.arrayContaining(["dash", "dash_gap_color", "dash_gap_opacity"]));
});

test("marker lines apply outline_color and outline_width", () => {
    const ctx = context();
    const e = createEntity(ctx, line({ outline_color: [0, 0.5, 1], outline_width: 2 }));
    expect([Array.from(e.outline_color), e.outline_width, ctx.warn.mock.calls.length]).toEqual([[0, 0.5, 1], 2, 0]);
});

test("paths apply outline_width", () => {
    const e = createEntity(context(), { type: "path", points: POINTS.slice(0, 6), lengths: [3, 11], outline_width: 3 });
    expect(e.outline_width).toBe(3);
});

test("omitted outline keys draw no outline without warnings", () => {
    const ctx = context();
    const e = createEntity(ctx, line());
    expect([Array.from(e.outline_color), e.outline_width, e.getLineOutline(), ctx.warn.mock.calls.length]).toEqual([[0, 0, 0], 0, undefined, 0]);
});

test("an invalid outline_width uses the table default with one warning", () => {
    const ctx = context();
    const e = createEntity(ctx, line({ outline_width: -1 }));
    expect([e.outline_width, ctx.warn.mock.calls]).toEqual([0, [["outline_width of marker_line entity must be a number in [0, Infinity]; ignored", expect.any(String), expect.any(String)]]]);
});

test("an invalid outline_color is ignored with one warning", () => {
    const ctx = context();
    const e = createEntity(ctx, line({ outline_color: [0, 0] }));
    expect([Array.from(e.outline_color), ctx.warn.mock.calls]).toEqual([[0, 0, 0], [["outline_color of marker_line entity must be an array of 3 numbers; ignored", expect.any(String), expect.any(String)]]]);
});

test.each(["marker_line", "path"])("entity keys of %s include the outline keys", type => {
    expect(entityKeys(type)).toEqual(expect.arrayContaining(["outline_color", "outline_width"]));
});

test("marker lines apply arc_height_ratio", () => {
    expect(createEntity(context(), line({ arc_height_ratio: 0.5 })).arc_height_ratio).toBe(0.5);
});

test("paths apply arc_height_ratio", () => {
    const e = createEntity(context(), { type: "path", points: POINTS.slice(0, 6), lengths: [3, 11], arc_height_ratio: 100 });
    expect(e.arc_height_ratio).toBe(100);
});

test("omitted arc_height_ratio uses 0 without warnings", () => {
    const ctx = context();
    const e = createEntity(ctx, line());
    expect([e.arc_height_ratio, ctx.warn.mock.calls.length]).toEqual([0, 0]);
});

test.each([-0.5, "1", null])("an invalid arc_height_ratio %j uses the table default with one warning", value => {
    const ctx = context();
    const e = createEntity(ctx, line({ arc_height_ratio: value }));
    expect([e.arc_height_ratio, ctx.warn.mock.calls]).toEqual([0, [["arc_height_ratio of marker_line entity must be a number in [0, Infinity]; ignored", expect.any(String), expect.any(String)]]]);
});

test.each([0, 1])("arc_height_ratio %j with clamp is kept without warnings", value => {
    const ctx = context();
    const e = createEntity(ctx, line({ altitude_mode: "clamp", arc_height_ratio: value }));
    expect([e.arc_height_ratio, ctx.warn.mock.calls.length]).toEqual([value, 0]);
});

test.each(["marker_line", "path"])("entity keys of %s include arc_height_ratio", type => {
    expect(entityKeys(type)).toContain("arc_height_ratio");
});

test("path lengths are paired with points and the visible range is applied", () => {
    const e = createEntity(context(), { type: "path", points: POINTS.slice(0, 6), lengths: [3, 11], lower_length: 4, upper_length: 9 });
    expect(e).toBeInstanceOf(PathEntity);
    expect(e.getLengthAt(1)).toBe(11);
    // path の範囲には公開 getter が無いため、setter が設定する内部値を確認する。
    expect(e._lower_length).toBe(4);
    expect(e._upper_length).toBe(9);
});

test("paths reject a length array with the wrong number of entries", () => {
    expect(createEntity(context(), { type: "path", points: POINTS.slice(0, 6), lengths: [3] })).toBeNull();
});

test("polygons add outer and inner boundaries and treat an invalid type as outer", () => {
    const ctx = context();
    const outer = jest.spyOn(PolygonEntity.prototype, "addOuterBoundary");
    const inner = jest.spyOn(PolygonEntity.prototype, "addInnerBoundary");
    try {
        const e = createEntity(ctx, { type: "polygon", boundaries: [
            { points: POINTS }, { type: "inner", points: POINTS }, { type: "invalid", points: POINTS },
        ], extruded_height: 23 });
        expect(e).toBeInstanceOf(PolygonEntity);
        expect(e.getBoundaryCount()).toBe(3);
        expect(outer).toHaveBeenCalledTimes(2);
        expect(inner).toHaveBeenCalledTimes(1);
        expect(e.extruded_height).toBe(23);
        expect(ctx.warn).toHaveBeenCalledTimes(1);
        expect(ctx.warn).toHaveBeenCalledWith(expect.stringContaining("type of boundaries[2]"), expect.any(String), expect.any(String));
    } finally {
        outer.mockRestore();
        inner.mockRestore();
    }
});

test.each(["Outer", 5])("a polygon whose only boundary has the invalid type %j is created with an outer boundary", type => {
    const ctx = context();
    const outer = jest.spyOn(PolygonEntity.prototype, "addOuterBoundary");
    const inner = jest.spyOn(PolygonEntity.prototype, "addInnerBoundary");
    try {
        const e = createEntity(ctx, { type: "polygon", boundaries: [{ type, points: POINTS }] });
        expect(e).toBeInstanceOf(PolygonEntity);
        expect(e.getBoundaryCount()).toBe(1);
        expect(outer).toHaveBeenCalledTimes(1);
        expect(inner).not.toHaveBeenCalled();
        expect(ctx.warn).toHaveBeenCalledTimes(1);
        expect(ctx.warn).toHaveBeenCalledWith(expect.stringContaining("type of boundaries[0]"), expect.any(String), expect.any(String));
    } finally {
        outer.mockRestore();
        inner.mockRestore();
    }
});

test.each([{ boundaries: [] }, { boundaries: [{ points: [3, 5, 7] }] }, { boundaries: [null] }])("polygons with no valid boundary are ignored for %j", ({ boundaries }) => {
    expect(createEntity(context(), { type: "polygon", boundaries })).toBeNull();
});

test("text entities show the text at the requested position", () => {
    const ctx = context();
    const e = createEntity(ctx, { type: "text", text: "Station", position: POSITION, font_family: "serif",
        font_size: 19, font_style: "italic", font_weight: "bold", stroke_line_width: 2, enable_stroke: true,
        enable_background: true, color: [0.2, 0.4, 0.7, 0.8] });
    expect(e).toBeInstanceOf(TextEntity);
    expect(e.text).toBe("Station");
    expect(e.getPosition(new GeoPoint())).toEqual({ longitude: POSITION[0], latitude: POSITION[1], altitude: POSITION[2] });
    // 描画に使う値は、内部の entry (e.entries[0]) から読む
    expect(e.entries).toHaveLength(1);
    const entry = e.entries[0];
    expect(entry.getSize()).toBe(19);
    const expectedColor = [0.2, 0.4, 0.7, 0.8];
    entry.getColor().forEach((value, i) => expect(value).toBeCloseTo(expectedColor[i], DIGITS_TRIG));
    expect(ctx.warn).not.toHaveBeenCalled();
});

test.each([
    ["color", "color", [1, 1, 1]],
    ["stroke_color", "stroke_color", [0, 0, 0]],
    ["background_color", "bg_color", [0.3, 0.3, 0.3]],
].flatMap(([key, property, rgb]) => [0, 0.5, 1].map(alpha => [key, property, [...rgb, alpha]])))(
    "text %s mapped to %s preserves alpha in %j when RGB matches the default",
    (key, property, rgba) => {
        const ctx = context();
        const e = createEntity(ctx, { type: "text", text: "Station", position: POSITION, [key]: rgba });
        e.entries[0][ TEXT_ENTRY_GETTERS[property] ]().forEach((value, i) => expect(value).toBeCloseTo(rgba[i], DIGITS_TRIG));
        expect(ctx.warn).not.toHaveBeenCalled();
    },
);

test("text pins apply the style before the text and the position", () => {
    const ctx = context();
    const load = jest.spyOn(PinEntity.TextPinEntry.textIconLoader, "load");
    try {
        const e = createEntity(ctx, { type: "text_pin", text: "A", position: POSITION, size: [31, 43], border_width: 2, font_size: 17, font_family: "Georgia" });
        expect(e).toBeInstanceOf(TextPinEntity);
        expect(e.text).toBe("A");
        expect(e.getPosition(new GeoPoint())).not.toBeNull();
        expect(e.entries).toHaveLength(1);
        expect(e.entries[0]).toBeInstanceOf(PinEntity.TextPinEntry);
        expect(e.entries[0].font_size).toBe(17);
        expect(e.entries[0].getBorderWidth()).toBe(2);
        expect(Array.from(e.entries[0].getSize())).toEqual([31, 43]);
        expect(load).toHaveBeenCalledTimes(1);
        expect(load.mock.calls[0][0]).toEqual({ text: "A", props: { size: expect.anything(), font_family: "Georgia", font_size: 17, max_image_size: PinEntity.MAX_IMAGE_WIDTH } });
        expect(ctx.warn).not.toHaveBeenCalled();
    } finally { load.mockRestore(); }
});

test.each([
    ["text_pin", { text: "A" }],
    ["maki_pin", { maki_id: "bus" }],
])("a %s without size leaves the size unset so it is drawn in the size for its content", (type, json) => {
    const ctx = context();
    const load = jest.spyOn(PinEntity.MakiIconPinEntry.makiIconLoader, "load").mockReturnValue({ onEnd() {} });
    try {
        const e = createEntity(ctx, { type, position: POSITION, ...json });
        expect(e.entries[0].getSize()).toBeNull();
        expect(ctx.warn).not.toHaveBeenCalled();
    } finally { load.mockRestore(); }
});

test("a text pin with an invalid size warns and leaves the size unset", () => {
    const ctx = context();
    const e = createEntity(ctx, { type: "text_pin", text: "A", position: POSITION, size: [0, 20] });
    expect(e.entries[0].getSize()).toBeNull();
    expect(ctx.warn).toHaveBeenCalledTimes(1);
    expect(ctx.warn).toHaveBeenCalledWith(expect.stringContaining("size of text_pin entity"), expect.any(String), expect.any(String));
});

test.each([5, null, ["text"]])("a text pin with the text %j is created with the default empty text", value => {
    const ctx = context();
    const e = createEntity(ctx, { type: "text_pin", position: POSITION, text: value });
    expect(e).toBeInstanceOf(TextPinEntity);
    expect(e.text).toBe("");
    expect(e.entries[0]).toBeInstanceOf(PinEntity.TextPinEntry);
    expect(ctx.warn).toHaveBeenCalledTimes(1);
    expect(ctx.warn).toHaveBeenCalledWith("text of text_pin entity must be a string; ignored", expect.any(String), expect.any(String));
});

test("maki pins use maki_id rather than the entity id", () => {
    const load = jest.spyOn(PinEntity.MakiIconPinEntry.makiIconLoader, "load").mockReturnValue({ onEnd() {} });
    try {
        const e = createEntity(context(), { type: "maki_pin", id: "stop", maki_id: "bus", position: POSITION });
        expect(e).toBeInstanceOf(MakiPinEntity);
        expect(e.maki_id).toBe("bus");
        expect(e.entries).toHaveLength(1);
        expect(e.entries[0]).toBeInstanceOf(PinEntity.MakiIconPinEntry);
        expect(load).toHaveBeenCalledTimes(1);
        expect(load).toHaveBeenCalledWith("bus");
    } finally { load.mockRestore(); }
});

test("a maki pin with an empty maki_id requests nothing and draws nothing", () => {
    const ctx = context();
    const load = jest.spyOn(PinEntity.MakiIconPinEntry.makiIconLoader, "load");
    try {
        const e = createEntity(ctx, { type: "maki_pin", maki_id: "", position: POSITION });
        expect(e).toBeInstanceOf(MakiPinEntity);
        expect(e.maki_id).toBe("");
        expect(e.entries[0]).toBeInstanceOf(PinEntity.MakiIconPinEntry);
        expect(e.entries[0].icon).toBeUndefined();
        expect(load).not.toHaveBeenCalled();
    } finally { load.mockRestore(); }
});

test("image icons set the position, size and origin at once and load the image from the resolved resource", () => {
    const resource = new MemoryResource({}, "icon.png");
    const base = { safeResolveResourceRoute: jest.fn(() => ({ resource, fallback: false })) };
    const ctx = context({ base });
    const load = jest.spyOn(ctx.images.direct, "load").mockReturnValue({ onEnd() {}, isLoaded: () => false });
    const e = createEntity(ctx, { type: "image_icon", image: "./icon.png", position: POSITION, size: [29, 41], origin: [0.3, 0.8] });
    const position = e.getPosition(new GeoPoint());
    expect(e).toBeInstanceOf(ImageIconEntity);
    expect([position.longitude, position.latitude, position.altitude]).toEqual(POSITION);
    expect(base.safeResolveResourceRoute).toHaveBeenCalledWith("./icon.png");
    expect(load).toHaveBeenCalledWith(resource);
    expect(e.image).toBe("./icon.png");
    expect(e.entries).toHaveLength(1);
    expect(Array.from(e.entries[0].getOrigin())).toEqual([Math.fround(0.3), Math.fround(0.8)]);
    expect(Array.from(e.entries[0].getSize())).toEqual([29, 41]);
});

test("image icons of a URLResource use the resolved URL as the image", () => {
    const ctx = context({ base: new URLResource("https://example.invalid/scenes/scene.json") });
    const load = jest.spyOn(ctx.images.direct, "load").mockReturnValue({ onEnd() {}, isLoaded: () => false });
    const e = createEntity(ctx, { type: "image_icon", image: "icons/a.png", position: POSITION });
    expect(e.image).toBe("https://example.invalid/scenes/icons/a.png");
    expect(load.mock.calls[0][0].url).toBe("https://example.invalid/scenes/icons/a.png");
});

test("an image that cannot be loaded keeps the entity and shows nothing", async () => {
    const ctx = context();
    collectLogs(ctx.scene.viewer);
    const e = createEntity(ctx, { type: "image_icon", image: "./missing.png", position: POSITION });
    await flushMicrotasks();
    expect(e).toBeInstanceOf(ImageIconEntity);
    expect(e.entries[0].icon.status).toBe("aborted");
    expect(e.entries[0].isLoaded()).toBe(false);
});

test("images set by the application while loading are kept and the superseded failure is not reported", async () => {
    const ctx = context();
    const logs = collectLogs(ctx.scene.viewer);
    const e = createEntity(ctx, { type: "image_icon", image: "./missing.png", position: POSITION });
    const newer = { onEnd() {}, isLoaded: () => false };
    const load = jest.spyOn(ImageIconEntity.iconLoader, "load").mockReturnValue(newer);
    try {
        e.setImage("./newer.png");
        await flushMicrotasks();
        expect(e.image).toBe("./newer.png");
        expect(e.entries[0].icon).toBe(newer);
        expect(logs).toEqual([]);
    } finally { load.mockRestore(); }
});

test("an image rejected by the filter without a fallback keeps the entity and shows nothing without loading", () => {
    const base = new MemoryResource({}, "scene.json");
    base.setFilter(() => false);
    const ctx = context({ base });
    collectLogs(ctx.scene.viewer);
    const load = jest.spyOn(ctx.images.fallback, "load");
    const e = createEntity(ctx, { type: "image_icon", image: "https://example.invalid/icon.png", position: POSITION });
    expect(e).toBeInstanceOf(ImageIconEntity);
    expect(load).not.toHaveBeenCalled();
    expect(e.image).toBe("https://example.invalid/icon.png");
    expect(e.entries[0].icon.status).toBe("aborted");
});

test("an image rejected by the filter without a fallback is logged as a rejected URL", () => {
    const base = new MemoryResource({}, "scene.json");
    base.setFilter(() => false);
    const ctx = context({ base });
    const logs = collectLogs(ctx.scene.viewer);
    const e = createEntity(ctx, { type: "image_icon", image: "https://example.invalid/icon.png", position: POSITION });
    expect(logs.map(item => [item.code, item.target])).toEqual([["rejected_url", e]]);
});

test("image icons use the fallback resource when the base filter rejects the URL", () => {
    const base = new MemoryResource({}, "scene.json");
    base.setFilter(() => false);
    const fallback = new MemoryResource({}, "fallback.json");
    const resource = new MemoryResource({}, "fallback-icon.png");
    const resolve = jest.spyOn(fallback, "resolveResource").mockReturnValue(resource);
    base.setFallbackResource(fallback);
    const ctx = context({ base });
    const load = jest.spyOn(ctx.images.fallback, "load").mockReturnValue({ onEnd() {}, isLoaded: () => false });
    createEntity(ctx, { type: "image_icon", image: "https://example.invalid/icon.png", position: POSITION });
    expect(resolve).toHaveBeenCalledWith("https://example.invalid/icon.png");
    expect(load).toHaveBeenCalledWith(resource);
});

test("a stateful filter is evaluated as often as when resolving the image alone", () => {
    const base = new URLResource("https://example.invalid/scenes/scene.json");
    base.setFilter(/icon/g);
    const ctx = context({ base });
    const load = jest.spyOn(ctx.images.direct, "load").mockReturnValue({ onEnd() {}, isLoaded: () => false });
    createEntity(ctx, { type: "image_icon", image: "https://example.invalid/icon/icon.png", position: POSITION });
    expect(load).toHaveBeenCalledTimes(1);
    expect(load.mock.calls[0][0].url).toBe("https://example.invalid/icon/icon.png");
});

test("the same URL resolved through the fallback resource after directly is loaded again by the fallback loader", () => {
    const CDN = "https://cdn.example.invalid/root/";
    const base = new URLResource("https://example.invalid/scenes/scene.json");
    base.setFilter(url => url.startsWith(CDN));
    base.setFallbackResource(new URLResource(CDN + "index.json", { transform: url => ({ url, headers: { "X-Token": "cdn" } }) }));
    const ctx = context({ base });
    const direct = { onEnd() {}, isLoaded: () => false };
    const fallback = { onEnd() {}, isLoaded: () => false };
    jest.spyOn(ctx.images.direct, "load").mockReturnValue(direct);
    const load = jest.spyOn(ctx.images.fallback, "load").mockReturnValue(fallback);
    const e = createEntity(ctx, { type: "image_icon", image: CDN + "a.png", position: POSITION });
    expect(e.entries[0].icon).toBe(direct);

    loadImage(ctx, e, "a.png");
    expect(e.image).toBe(CDN + "a.png");
    expect(load).toHaveBeenCalledTimes(1);
    expect(e.entries[0].icon).toBe(fallback);

    loadImage(ctx, e, "a.png");
    expect(load).toHaveBeenCalledTimes(1);
    e.setImage(e.image);
    expect(e.entries[0].icon).toBe(fallback);
});

test.each([[""], [3]])("an image of %j is invalid and the image icon is not created", image => {
    const ctx = context();
    const load = jest.spyOn(ctx.images.direct, "load");
    expect(createEntity(ctx, { type: "image_icon", image, position: POSITION })).toBeNull();
    expect(load).not.toHaveBeenCalled();
});

test("models apply top-level position orientation and scale", () => {
    const container = { getOffsetTransform: () => GeoMath.setIdentity(GeoMath.createMatrix()), createPrimitives: jest.fn(() => []) };
    const ctx = context({ refs: { tower: container } });
    const e = createEntity(ctx, { type: "model", ref_model: "tower", position: POSITION, orientation: [37, 19, 11], scale: [2, 3, 5] });
    expect(e).toBeInstanceOf(ModelEntity);
    expect(container.createPrimitives).toHaveBeenCalled();
    // ModelEntity に変換の公開 getter が無いため、setter が設定する内部状態を確認する。
    expect(e._position).toEqual({ longitude: POSITION[0], latitude: POSITION[1], altitude: POSITION[2] });
    expect(Array.from(e._scale)).toEqual([2, 3, 5]);
    const expected = new Orientation(37, 19, 11).getTransformMatrix([1, 1, 1], GeoMath.createMatrix());
    e._matrix.forEach((value, i) => expect(value).toBeCloseTo(expected[i], DIGITS_QUATERNION));
    expect(ctx.warn).not.toHaveBeenCalled();
});

describe("ModelEntity transform setters in GOCS_MATRIX mode", () => {
    function matrixModeModel() {
        const container = { getOffsetTransform: () => GeoMath.setIdentity(GeoMath.createMatrix()), createPrimitives: jest.fn(() => []) };
        const ctx = context({ refs: { tower: container } });
        const logs = collectLogs(ctx.scene.viewer);
        const e = createEntity(ctx,
            { type: "model", ref_model: "tower", position: POSITION, orientation: [37, 19, 11], scale: [2, 3, 5] });
        e.setTransformMode(ModelEntity.TransformMode.GOCS_MATRIX);
        return { e, logs };
    }
    // 位置・行列・スケールには公開 getter が無いため、setter が書き換える内部値を比べる。
    function transformState(e) {
        return { position: { ...e._position }, matrix: Array.from(e._matrix), scale: Array.from(e._scale) };
    }

    test.each([
        ["setPosition", e => e.setPosition(new GeoPoint(140, 36, 50))],
        ["setOrientation", e => e.setOrientation(new Orientation(1, 2, 3))],
        ["setScale", e => e.setScale([7, 8, 9])],
    ])("%s throws without logging and keeps the state", (name, call) => {
        const { e, logs } = matrixModeModel();
        const before = transformState(e);
        expect(() => call(e)).toThrow(new Error(`ModelEntity.${name}() cannot be used when the transform mode is GOCS_MATRIX`));
        expect(logs).toHaveLength(0);
        expect(transformState(e)).toEqual(before);
    });

    test("the setters work again after returning to the default transform mode", () => {
        const { e } = matrixModeModel();
        e.setTransformMode(ModelEntity.TransformMode.POSITION_MLOCS_SCALE_ORIENTATION);
        e.setScale([7, 8, 9]);
        expect(Array.from(e._scale)).toEqual([7, 8, 9]);
    });

    test.each([
        ["position", "vector3", [140, 36, 50], [141, 37, 60], "ModelEntity.animation.position"],
        ["orientation", "vector3", [1, 2, 3], [4, 5, 6], "ModelEntity.animation.orientation (vector3)"],
        ["scale", "vector3", [7, 8, 9], [10, 11, 12], "ModelEntity.animation.scale"],
        ["scale", "number", 4, 6, "ModelEntity.animation.scale"],
    ])("animating %s as %s does not throw, keeps the state and logs once", (param, type, first, second, feature) => {
        const { e, logs } = matrixModeModel();
        const before = transformState(e);
        const curve = new ConstantCurve(Type.find(type), first);
        const updater = new Updater();
        e.animation.bind(param, updater, curve);
        expect(() => updater.update(Time.fromNumber(1))).not.toThrow();
        // 値を変えて次のフレームでも呼ばせ、同じログが重ねて出ないことを見る
        curve.setConstantValue(second);
        expect(() => updater.update(Time.fromNumber(2))).not.toThrow();
        expect(transformState(e)).toEqual(before);
        expect(logs.map(item => [item.code, item.feature])).toEqual([[LogCode.INVALID_STATE, feature]]);
    });
});

test.each(["toString", "constructor", "__proto__"])("unregistered prototype model names are not resolved for %s", name => {
    expect(createEntity(context({ refs: {} }), { type: "model", ref_model: name, position: POSITION })).toBeNull();
});

test.each(["__proto__", "hasOwnProperty", "constructor", "toString"])(
    "model index %s on a container without loaded scene names warns and selects the first scene",
    index => {
        const ctx = context();
        const container = new ModelContainer(ctx.scene, {
            scenes: [{ name: "first", root_nodes: [] }, { name: index, root_nodes: [] }],
            default_scene_index: 1,
        });
        ctx.refs.tower = container;
        const create = jest.spyOn(container, "createPrimitives");
        const selected = [];
        // ModelContainer に選択シーンの公開 getter がないため、内部選択結果だけを記録する。
        const getEntry = container._getEntry.bind(container);
        const lookup = jest.spyOn(container, "_getEntry").mockImplementation(id => {
            const entry = getEntry(id);
            selected.push(entry);
            return entry;
        });
        try {
            let entity;
            expect(() => { entity = createEntity(ctx, {
                type: "model", ref_model: "tower", index, position: POSITION,
            }); }).not.toThrow();
            expect(entity).toBeInstanceOf(ModelEntity);
            expect(create).toHaveBeenCalledTimes(2);
            expect(create).toHaveBeenNthCalledWith(1, undefined, { ridMaterial: false });
            expect(create).toHaveBeenNthCalledWith(2, undefined, { ridMaterial: true });
            expect(selected).toEqual([getEntry(0), getEntry(0)]);
            expect(selected[0]).not.toBe(getEntry(1));
            expect(ctx.warn).toHaveBeenCalledTimes(1);
            expect(ctx.warn).toHaveBeenCalledWith(
                "index '" + index + "' of model entity is not supported by ModelContainer; using the first scene", expect.any(String), expect.any(String));
        } finally { create.mockRestore(); lookup.mockRestore(); }
    },
);

/** v2 のローダーで glTF を読み込み、ModelContainer に渡したシーンの指定を記録する。 */
async function loadedModel(sceneNames) {
    const ctx = context();
    const gltf = { asset: { version: "2.0" }, scene: 0, scenes: sceneNames.map(name => ({ name, nodes: [] })), nodes: [] };
    const models = await loadModels(ctx.scene, new MemoryResource({ "tower.gltf": gltf }, "scene.json"),
        { tower: { url: "./tower.gltf" } }, "models", ctx.warn, () => {});
    ctx.refs.tower = models.get("tower");
    return { ctx, create: jest.spyOn(ctx.refs.tower, "createPrimitives") };
}

test.each([["first", 0], [0, 0], [1, 1], ["hasOwnProperty", 1]])(
    "model index %j selects scene %s even when another scene is named hasOwnProperty",
    async (index, expected) => {
        const { ctx, create } = await loadedModel(["first", "hasOwnProperty"]);
        let entity;
        expect(() => { entity = createEntity(ctx, { type: "model", ref_model: "tower", index, position: POSITION }); }).not.toThrow();
        expect(entity).toBeInstanceOf(ModelEntity);
        // ModelContainer の名前辞書を使わないよう、番号で渡していることを確認する。
        expect(create.mock.calls.map(call => call[0])).toEqual([expected, expected]);
        expect(ctx.warn).not.toHaveBeenCalled();
    },
);

test.each(["__proto__", "hasOwnProperty", "constructor", "toString"])(
    "loaded model scenes named %s are selected by name",
    async name => {
        const { ctx, create } = await loadedModel(["first", name]);
        expect(createEntity(ctx, { type: "model", ref_model: "tower", index: name, position: POSITION })).toBeInstanceOf(ModelEntity);
        expect(create.mock.calls.map(call => call[0])).toEqual([1, 1]);
        expect(ctx.warn).not.toHaveBeenCalled();
    },
);

test("duplicate loaded scene names select the last scene like ModelContainer", async () => {
    const { ctx, create } = await loadedModel(["same", "other", "same"]);
    createEntity(ctx, { type: "model", ref_model: "tower", index: "same", position: POSITION });
    expect(create.mock.calls.map(call => call[0])).toEqual([2, 2]);
});

test.each(["missing", "toString"])("an unknown loaded scene name %s is warned and the first scene is used", async index => {
    const { ctx, create } = await loadedModel(["first", "second"]);
    expect(createEntity(ctx, { type: "model", ref_model: "tower", index, position: POSITION })).toBeInstanceOf(ModelEntity);
    expect(create.mock.calls.map(call => call[0])).toEqual([undefined, undefined]);
    expect(ctx.warn).toHaveBeenCalledTimes(1);
    expect(ctx.warn).toHaveBeenCalledWith("scene \"" + index + "\" of model entity is not found in model 'tower'; using the first scene", expect.any(String), expect.any(String));
});

test.each([2, 9])("a scene number %s beyond the loaded scenes is warned and the first scene is used", async index => {
    const { ctx, create } = await loadedModel(["first", "second"]);
    expect(createEntity(ctx, { type: "model", ref_model: "tower", index, position: POSITION })).toBeInstanceOf(ModelEntity);
    expect(create.mock.calls.map(call => call[0])).toEqual([undefined, undefined]);
    expect(ctx.warn).toHaveBeenCalledTimes(1);
    expect(ctx.warn).toHaveBeenCalledWith(
        "index " + index + " of model entity is out of range of the 2 scenes in model 'tower'; using the first scene", expect.any(String), expect.any(String));
});

test.each([[37, 19, 11], [-45, 10, 20], [170, -60, 5]])("quaternions are normalized and converted to heading %s tilt %s and roll %s", (heading, tilt, roll) => {
    // 独立の GeoMath の四元数積で、Z(-heading), X(-tilt), Y(-roll) の回転を合成する。
    const axis = (v, angle) => GeoMath.rotation_quat(v, angle, GeoMath.createVector4());
    const q = GeoMath.mul_quat(GeoMath.mul_quat(axis([0, 0, 1], -heading), axis([1, 0, 0], -tilt), GeoMath.createVector4()),
        axis([0, 1, 0], -roll), GeoMath.createVector4());
    const o = toOrientation(Array.from(q, v => v * 3), jest.fn());
    expect(o.heading).toBeCloseTo(heading, DIGITS_QUATERNION);
    expect(o.tilt).toBeCloseTo(tilt, DIGITS_QUATERNION);
    expect(o.roll).toBeCloseTo(roll, DIGITS_QUATERNION);
});

test("finite large quaternions do not overflow during normalization", () => {
    // Z 軸まわりの右手系 -90 度の回転は、heading 90 度（東向き）になる。
    const o = toOrientation([0, 0, -Number.MAX_VALUE, Number.MAX_VALUE], jest.fn());
    expect(o.heading).toBeCloseTo(90, DIGITS_QUATERNION);
    expect(o.tilt).toBeCloseTo(0, DIGITS_QUATERNION);
    expect(o.roll).toBeCloseTo(0, DIGITS_QUATERNION);
});

test.each([-90, 90])("quaternions at tilt %s preserve the rotation at gimbal lock", tilt => {
    const axis = (v, angle) => GeoMath.rotation_quat(v, angle, GeoMath.createVector4());
    const q = GeoMath.mul_quat(GeoMath.mul_quat(axis([0, 0, 1], -37), axis([1, 0, 0], -tilt), GeoMath.createVector4()),
        axis([0, 1, 0], -11), GeoMath.createVector4());
    const orientation = toOrientation(Array.from(q), jest.fn());
    const actual = orientation.getTransformMatrix([1, 1, 1], GeoMath.createMatrix());
    const expected = new Orientation(37, tilt, 11).getTransformMatrix([1, 1, 1], GeoMath.createMatrix());
    actual.forEach((value, i) => expect(value).toBeCloseTo(expected[i], DIGITS_QUATERNION));
});

test.each([-89.98, 89.98, -89.999, 89.999, -89.99999, 89.99999])(
    "quaternions near gimbal lock at tilt %s preserve the rotation rather than dropping roll",
    tilt => {
        const axis = (v, angle) => GeoMath.rotation_quat(v, angle, GeoMath.createVector4());
        const q = GeoMath.mul_quat(GeoMath.mul_quat(axis([0, 0, 1], -37), axis([1, 0, 0], -tilt), GeoMath.createVector4()),
            axis([0, 1, 0], -11), GeoMath.createVector4());
        const orientation = toOrientation(Array.from(q), jest.fn());
        expect(orientation.roll).toBeCloseTo(11, DIGITS_QUATERNION);
        const actual = orientation.getTransformMatrix([1, 1, 1], GeoMath.createMatrix());
        const expected = new Orientation(37, tilt, 11).getTransformMatrix([1, 1, 1], GeoMath.createMatrix());
        actual.forEach((value, i) => expect(value).toBeCloseTo(expected[i], DIGITS_TRIG));
    },
);

/** 四元数から求めた回転行列と、分解した角度から作り直した回転行列の成分ごとの差の最大値。 */
function reconstructionError(q) {
    const orientation = toOrientation(Array.from(q), jest.fn());
    const actual = orientation.getTransformMatrix([1, 1, 1], GeoMath.createMatrix());
    const length = Math.hypot(...q);
    const expected = GeoMath.quat_to_matrix([1, 1, 1], new Float64Array(Array.from(q, v => v / length)), GeoMath.createMatrix());
    return Math.max(...[0, 1, 2, 4, 5, 6, 8, 9, 10].map(i => Math.abs(actual[i] - expected[i])));
}
function eulerQuaternion(heading, tilt, roll) {
    const axis = (v, angle) => GeoMath.rotation_quat(v, angle, GeoMath.createVector4());
    return GeoMath.mul_quat(GeoMath.mul_quat(axis([0, 0, 1], -heading), axis([1, 0, 0], -tilt), GeoMath.createVector4()),
        axis([0, 1, 0], -roll), GeoMath.createVector4());
}

test.each([89.999999999999, -89.999999999999, 89.9999999, -89.9999999, 90, -90])(
    "quaternions extremely close to gimbal lock at tilt %s reproduce the same rotation",
    tilt => {
        for (const heading of [-170, -37, 0, 37, 179]) {
            for (const roll of [-120, 0, 11, 160]) {
                expect(reconstructionError(eulerQuaternion(heading, tilt, roll))).toBeCloseTo(0, DIGITS_RECONSTRUCTED_ROTATION);
            }
        }
    },
);

test("the reported near-singular quaternion keeps its orientation and tilt", () => {
    const q = eulerQuaternion(37, 89.999999999999, 11);
    expect(reconstructionError(q)).toBeCloseTo(0, DIGITS_RECONSTRUCTED_ROTATION);
    expect(toOrientation(Array.from(q), jest.fn()).tilt).toBeCloseTo(89.999999999999, DIGITS_QUATERNION);
});

test("random quaternions reproduce the same rotation after conversion to angles", () => {
    const random = createSeededRandom(20261015);
    for (let i = 0; i < 2000; ++i) {
        const q = [random(), random(), random(), random()].map(v => v * 2 - 1);
        expect(reconstructionError(q)).toBeCloseTo(0, DIGITS_RECONSTRUCTED_ROTATION);
    }
});

test.each([
    ["text", { text: "Station", position: POSITION, stroke_width: 3, bg_color: [0.2, 0.4, 0.7], enable_bg: true, entries: [] }, ["stroke_width", "bg_color", "enable_bg", "entries"]],
    ["text_pin", { position: POSITION, size: 35 }, []],
    ["maki_pin", { maki_id: "bus", position: POSITION, font_size: 17 }, ["font_size"]],
    ["model", { ref_model: "unknown", transform: { position: POSITION } }, ["transform"]],
])("%s rejects legacy or type-specific unsupported keys", (type, json, unknown) => {
    const ctx = context();
    const load = jest.spyOn(PinEntity.MakiIconPinEntry.makiIconLoader, "load").mockReturnValue({ onEnd() {} });
    try {
        createEntity(ctx, { type, ...json });
        for (const key of unknown) expect(ctx.warn).toHaveBeenCalledWith(expect.stringContaining("unknown key '" + key + "'"), expect.any(String), expect.any(String));
        if (type === "text_pin") expect(ctx.warn).toHaveBeenCalledWith(expect.stringContaining("size of text_pin entity"), expect.any(String), expect.any(String));
    } finally { load.mockRestore(); }
});

test("zero-length quaternions warn and use the default orientation", () => {
    const warn = jest.fn();
    expect(toOrientation([0, 0, 0, 0], warn)).toEqual({ heading: 0, tilt: 0, roll: 0 });
    expect(warn).toHaveBeenCalledTimes(1);
});

test.each([
    { type: "text", position: POSITION }, { type: "text_pin" }, { type: "maki_pin", position: POSITION },
    { type: "image_icon", position: POSITION }, { type: "model", position: POSITION },
    { type: "marker_line", points: [3, 5, 7, 11] }, { type: "circle" }, { type: "toString" },
])("invalid required inputs and unknown types are warned and skipped for %j", json => {
    const ctx = context();
    expect(createEntity(ctx, json)).toBeNull();
    expect(ctx.warn).toHaveBeenCalled();
});

test("reserved entity keys are warned as unknown keys", () => {
    const ctx = context();
    createEntity(ctx, line({ template: "future", url: "./other.json", z_index: 5, $comment: "note" }));
    expect(ctx.warn.mock.calls.map(([message]) => message)).toEqual([
        "unknown key 'template' in marker_line entity is ignored",
        "unknown key 'url' in marker_line entity is ignored",
        "unknown key 'z_index' in marker_line entity is ignored",
    ]);
});

test("cloud entity keys omit ordinary entity rendering settings", () => {
    expect(entityKeys("point_cloud")).toEqual(["id", "type", "availability", "delete", "dataset_id", "visibility"]);
    expect(entityKeys("b3d_tile")).toEqual(["id", "type", "availability", "delete", "dataset_id", "visibility"]);
});
