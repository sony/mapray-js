import Updater from "../dist/es/animation/Updater";
import Time from "../dist/es/animation/Time";
import Type from "../dist/es/animation/Type";
import EasyBindingBlock from "../dist/es/animation/EasyBindingBlock";
import KFLinearCurve from "../dist/es/animation/KFLinearCurve";
import ConstantCurve from "../dist/es/animation/ConstantCurve";
import KFStepCurve from "../dist/es/animation/KFStepCurve";
import GeoPoint from "../dist/es/GeoPoint";
import Scene from "../dist/es/Scene";
import MarkerLineEntity from "../dist/es/MarkerLineEntity";
import PinEntity from "../dist/es/PinEntity";
import { ImageIconLoader } from "../dist/es/IconLoader";
import { URLResource } from "../dist/es/Resource";
import { createEntity } from "../dist/es/scenev2/entity_factory";
import { parseKeyValues } from "../dist/es/scenev2/curve_factory";
import { ANIMATABLE_PARAMETERS, ANIMATABLE_NAMES, animatableParameter, outOfRangeKeys, resolveEntitySlot } from "../dist/es/scenev2/binding_catalog";
import { newFakeScene, MemoryResource, newLoadedImage } from "./helpers/scene_v2";
import { createDeferred, flushMicrotasks } from "./helpers/async";
import { DIGITS_TRIG } from "./helpers/numeric";
import { TEXT_ENTRY_GETTERS } from "./helpers/text_entry";

// 描画は対象外。エンティティ生成時の WebGL material のみ差し替える。
jest.mock("../dist/es/PinMaterial", () => jest.fn().mockImplementation(() => ({})));
jest.mock("../dist/es/ImageIconMaterial", () => jest.fn().mockImplementation(() => ({})));

const context = extra => ({ scene: newFakeScene(), refs: Object.create(null),
    base: new MemoryResource({}, "scene.json"), warn: jest.fn(), images: { direct: new ImageIconLoader({ retain: false }), fallback: new ImageIconLoader({ retain: false }) }, isCanceled: () => false, ...extra });
const POSITION = [139.71, 35.62, 13];
const ref = property => ({ target: "a", pointer: [property] });

test.each([
    ["model", ["position", "orientation", "scale"]],
    ["marker_line", ["color", "opacity", "line_width", "dash_gap_color", "dash_gap_opacity", "outline_color", "outline_width"]],
    ["path", ["color", "opacity", "line_width", "lower_length", "upper_length", "dash_gap_color", "dash_gap_opacity", "outline_color", "outline_width"]],
    ["polygon", ["color", "opacity", "extruded_height"]],
    ["text", ["position", "color", "text", "font_size", "font_style", "font_weight", "stroke_color", "stroke_line_width", "background_color"]],
    ["text_pin", ["position", "text", "fg_color", "bg_color", "size"]],
    ["maki_pin", ["position", "maki_id", "fg_color", "bg_color", "size"]],
    ["image_icon", ["position", "image", "size"]],
])("the %s parameter catalog matches the specification", (type, names) => {
    expect(Object.keys(ANIMATABLE_PARAMETERS[type])).toEqual(names);
});

test.each([
    ["marker_line", "line_width", "width"], ["polygon", "extruded_height", "height"],
    ["text", "stroke_line_width", "stroke_width"],
])("%s parameter %s maps to engine binding %s", (type, property, binding) => {
    expect(animatableParameter(type, [property]).binding).toBe(binding);
});

test.each(["__proto__", "hasOwnProperty", "constructor", "toString"])("prototype name %j is not treated as a parameter or entity type", name => {
    expect(animatableParameter(name, ["color"])).toBeUndefined();
    expect(animatableParameter("text", [name])).toBeUndefined();
});

test.each([{ toString: null }, ["text"], {}])(
    "non-string catalog name %j is rejected without coercion", value => {
        expect(animatableParameter(value, ["color"])).toBeUndefined();
        expect(animatableParameter("text", [value])).toBeUndefined();
    },
);

test("catalog lookup does not invoke custom string conversion", () => {
    const toString = jest.fn(() => "text");
    expect(animatableParameter({ toString }, ["color"])).toBeUndefined();
    expect(toString).not.toHaveBeenCalled();
});

test.each([{ toString: null }, ["text"], {}])(
    "slot resolution warns for non-string entity type %j without coercion", type => {
        const warning = jest.fn();
        expect(resolveEntitySlot({ entity: new MarkerLineEntity({ glenv: {} }), type }, ref("color"), "a#/color", warning)).toBeNull();
        expect(warning).toHaveBeenCalledWith("entity type must be a string (target 'a#/color'); track skipped", expect.any(String), expect.any(String));
    },
);

test("slot resolution rejects non-string pointer segments without coercion", () => {
    const warning = jest.fn();
    const reference = { target: "a", pointer: [{ toString: null }] };
    expect(resolveEntitySlot({ entity: new MarkerLineEntity({ glenv: {} }), type: "marker_line" }, reference, "a#/color", warning)).toBeNull();
    expect(warning).toHaveBeenCalledWith("target pointer segments must be strings (target 'a#/color'); track skipped", expect.any(String), expect.any(String));
});

test("animatable names include only catalog parameter names", () => {
    expect(ANIMATABLE_NAMES.has("background_color")).toBe(true);
    expect(ANIMATABLE_NAMES.has("visibility")).toBe(false);
});

test.each([
    ["text", "position", ["vector3"]], ["text", "color", ["vector3", "vector4"]],
    ["model", "orientation", ["vector3", "vector4"]], ["image_icon", "size", ["vector2"]],
])("%s parameter %s accepts exactly %j", (type, property, types) => {
    expect(animatableParameter(type, [property]).types).toEqual(types);
});

test.each([
    ["marker_line", "opacity", [0.2, 1.1, -0.1], [1, 2]],
    ["marker_line", "color", [[0.2, 0.4, 0.6], [0.3, 1.1, 0.7]], [1]],
    ["marker_line", "line_width", [0, -1, 3], [1]],
    ["text", "font_size", [17, 0, -2], [1, 2]],
    ["text", "stroke_line_width", [0, -2, 3], [1]],
    ["image_icon", "size", [[13, 17], [19, 0], [-2, 23]], [1, 2]],
    ["text", "color", [[0.2, 0.4, 0.6, 0.8], [0.3, 0.5, 0.7, 1.1]], [1]],
    ["text", "font_style", ["normal", "italic", "oblique", "slanted"], [3]],
    ["text", "font_weight", ["normal", "bold", "light"], [2]],
    ["marker_line", "dash_gap_color", [[0.2, 0.4, 0.6], [0.3, -0.1, 0.7]], [1]],
    ["path", "dash_gap_opacity", [0.2, 1.1, -0.1], [1, 2]],
    ["path", "outline_color", [[0.2, 0.4, 0.6], [0.3, 1.1, 0.7]], [1]],
    ["marker_line", "outline_width", [0, -1, 3], [1]],
    ["path", "lower_length", [-3, 7], []],
    ["polygon", "extruded_height", [-3, 7], []],
    ["image_icon", "image", ["./a.png", "", "./b.png"], [1]],
    ["text", "text", ["x", ""], []],
    ["maki_pin", "maki_id", ["bus", ""], []],
])("%s parameter %s reports out-of-range keys in %j", (type, property, values, expected) => {
    const kv = parseKeyValues(values, values.length, "a#/" + property, jest.fn());
    expect(outOfRangeKeys(animatableParameter(type, [property]), kv)).toEqual(expected);
});

test("range checking defers type mismatches to binding", () => {
    const kv = parseKeyValues(["invalid"], 1, "a#/opacity", jest.fn());
    expect(outOfRangeKeys(animatableParameter("marker_line", ["opacity"]), kv)).toEqual([]);
});

test.each([
    [{ target: "a", pointer: ["entries", "p1", "position"] }, "not animatable"],
    [ref("visibility"), "not animatable"],
    [{ target: "@camera", pointer: ["position"] }, "unsupported"],
    [{ target: "a", pointer: ["nodes", "Rotor", "orientation"] }, "not animatable"],
    [{ target: "flights/JAL123", pointer: ["color"] }, "dataset entity"],
])("unsupported target %j is warned and skipped", (reference, message) => {
    const warning = jest.fn();
    expect(resolveEntitySlot({ entity: new MarkerLineEntity({ glenv: {} }), type: "marker_line" }, reference, "x", warning)).toBeNull();
    expect(warning).toHaveBeenCalledWith(expect.stringContaining(message), expect.any(String), expect.any(String));
});

test("missing entities are warned and skipped", () => {
    const warning = jest.fn();
    expect(resolveEntitySlot(null, ref("line_width"), "a#/line_width", warning)).toBeNull();
    expect(warning).toHaveBeenCalledTimes(1);
});

test("text position is updated through the entity binding", () => {
    const entity = createEntity(context(), { type: "text", text: "Station", position: POSITION });
    const slot = resolveEntitySlot({ entity, type: "text" }, ref("position"), "a#/position", jest.fn());
    const updater = new Updater();
    slot.bind(updater, new ConstantCurve(Type.find("vector3"), [140.83, 36.74, 27]));
    updater.update(Time.fromNumber(2));
    expect(entity.getPosition(new GeoPoint())).toEqual({ longitude: 140.83, latitude: 36.74, altitude: 27 });
    slot.unbind();
});

test("text_pin position is updated through the entity binding", () => {
    const entity = createEntity(context(), { type: "text_pin", text: "Station", position: POSITION });
    const slot = resolveEntitySlot({ entity, type: "text_pin" }, ref("position"), "a#/position", jest.fn());
    const updater = new Updater();
    slot.bind(updater, new ConstantCurve(Type.find("vector3"), [140.83, 36.74, 27]));
    updater.update(Time.fromNumber(2));
    expect(entity.getPosition(new GeoPoint())).toEqual({ longitude: 140.83, latitude: 36.74, altitude: 27 });
    expect(entity.entries[0].getPosition()).toEqual({ longitude: 140.83, latitude: 36.74, altitude: 27 });
    slot.unbind();
});

test("text_pin size without a static size is updated through the entity binding", () => {
    const entity = createEntity(context(), { type: "text_pin", text: "Station", position: POSITION });
    const slot = resolveEntitySlot({ entity, type: "text_pin" }, ref("size"), "a#/size", jest.fn());
    const updater = new Updater();
    slot.bind(updater, new ConstantCurve(Type.find("vector2"), [31, 43]));
    updater.update(Time.fromNumber(2));
    expect(Array.from(entity.entries[0].getSize())).toEqual([31, 43]);
    slot.unbind();
});

test.each([["color", "color"], ["stroke_color", "stroke_color"], ["background_color", "bg_color"]])(
    "text %s supports alpha-only changes through %s", (property, read) => {
        const entity = createEntity(context(), { type: "text", text: "Station", position: POSITION, [property]: [0.2, 0.4, 0.6] });
        const slot = resolveEntitySlot({ entity, type: "text" }, ref(property), "a#/" + property, jest.fn());
        const updater = new Updater();
        slot.bind(updater, new ConstantCurve(Type.find("vector4"), [0.2, 0.4, 0.6, 0.7]));
        updater.update(Time.fromNumber(2));
        const expected = [0.2, 0.4, 0.6, 0.7];
        entity.entries[0][TEXT_ENTRY_GETTERS[read]]().forEach((v, i) => expect(v).toBeCloseTo(expected[i], DIGITS_TRIG));
    },
);

test.each([["color", "color"], ["stroke_color", "stroke_color"], ["background_color", "bg_color"]])(
    "text %s RGB updates reset the existing alpha to one", (property, read) => {
        const entity = createEntity(context(), {
            type: "text", text: "Station", position: POSITION, [property]: [0, 0, 0, 0.5],
        });
        const slot = resolveEntitySlot({ entity, type: "text" }, ref(property), "a#/" + property, jest.fn());
        const updater = new Updater();
        slot.bind(updater, new ConstantCurve(Type.find("vector3"), [0, 0, 0]));
        updater.update(Time.fromNumber(2));
        expect(entity.entries[0][TEXT_ENTRY_GETTERS[read]]()[3]).toBe(1);
    },
);

test.each([
    ["marker_line", "dash_gap_color", "vector3", [0.2, 0.4, 0.6], e => Array.from(e.dash_gap_color)],
    ["path", "dash_gap_color", "vector3", [0.2, 0.4, 0.6], e => Array.from(e.dash_gap_color)],
    ["marker_line", "dash_gap_opacity", "number", 0.3, e => e.dash_gap_opacity],
    ["path", "dash_gap_opacity", "number", 0.3, e => e.dash_gap_opacity],
    ["marker_line", "outline_color", "vector3", [0.2, 0.4, 0.6], e => Array.from(e.outline_color)],
    ["path", "outline_color", "vector3", [0.2, 0.4, 0.6], e => Array.from(e.outline_color)],
    ["marker_line", "outline_width", "number", 3, e => e.outline_width],
    ["path", "outline_width", "number", 3, e => e.outline_width],
])("%s %s is updated through the entity binding", (type, property, type_name, value, read) => {
    const points = [139, 35, 12, 140, 36, 23];
    const entity = createEntity(context(), type === "path" ? { type, points, lengths: [0, 1] } : { type, points });
    const slot = resolveEntitySlot({ entity, type }, ref(property), "a#/" + property, jest.fn());
    const updater = new Updater();
    const curve = new ConstantCurve(Type.find(type_name));
    curve.setConstantValue(value);
    slot.bind(updater, curve);
    updater.update(Time.fromNumber(2));
    expect(read(entity)).toEqual(value);
    slot.unbind();
});

function bindPosition(entity, type = "text") {
    const slot = resolveEntitySlot({ entity, type }, ref("position"), "a#/position", jest.fn());
    const updater = new Updater();
    const curve = new KFLinearCurve(Type.find("vector3"), [
        Time.fromNumber(1), [140.83, 36.74, 27],
        Time.fromNumber(3), [150.93, 46.84, 37],
    ]);
    slot.bind(updater, curve);
    updater.update(Time.fromNumber(2));
    return updater;
}

function positionValues(entity) {
    const position = entity.getPosition(new GeoPoint());
    return [position.longitude, position.latitude, position.altitude];
}

function expectPosition(entity, expected) {
    positionValues(entity).forEach((value, i) => expect(value).toBeCloseTo(expected[i], DIGITS_TRIG));
}

test("entity recursive unbinding stops the text position updater", () => {
    const entity = createEntity(context(), { type: "text", text: "Station", position: POSITION });
    const updater = bindPosition(entity);
    const beforeUnbind = positionValues(entity);
    expectPosition(entity, [145.88, 41.79, 32]);
    entity.animation.unbindAllRecursively();
    updater.update(Time.fromNumber(3));
    expect(positionValues(entity)).toEqual(beforeUnbind);
});

test.each([
    ["text_pin", { text: "Station" }],
    ["maki_pin", { maki_id: "bus" }],
])("entity recursive unbinding stops the %s position updater", (type, json) => {
    const load = jest.spyOn(PinEntity.MakiIconPinEntry.makiIconLoader, "load").mockReturnValue({ onEnd() {} });
    try {
        const entity = createEntity(context(), { type, ...json, position: POSITION });
        const updater = bindPosition(entity, type);
        const beforeUnbind = positionValues(entity);
        expectPosition(entity, [145.88, 41.79, 32]);
        entity.animation.unbindAllRecursively();
        updater.update(Time.fromNumber(3));
        expect(positionValues(entity)).toEqual(beforeUnbind);
    } finally { load.mockRestore(); }
});

test("scene recursive unbinding stops text position updaters", () => {
    const scene = newFakeScene();
    const entity = createEntity(context({ scene }), { type: "text", text: "Station", position: POSITION });
    const updater = bindPosition(entity);
    const beforeUnbind = positionValues(entity);
    expectPosition(entity, [145.88, 41.79, 32]);
    scene._enode_list = [{ entity }];
    scene._animation = new EasyBindingBlock();
    Object.defineProperty(scene, "animation", Object.getOwnPropertyDescriptor(Scene.prototype, "animation"));
    scene._animation.addDescendantUnbinder(() => Scene.prototype._unbindDescendantAnimations.call(scene));
    scene.animation.unbindAllRecursively();
    updater.update(Time.fromNumber(3));
    expect(positionValues(entity)).toEqual(beforeUnbind);
});

test("an image loaded after a position update uses the latest position", async () => {
    const deferred = createDeferred();
    const resource = Object.assign(new MemoryResource({}, "icon.png"), { load: () => deferred.promise });
    const entity = createEntity(context({ base: { safeResolveResourceRoute: () => ({ resource, fallback: false }) } }),
        { type: "image_icon", image: "./icon.png", position: POSITION });
    const slot = resolveEntitySlot({ entity, type: "image_icon" }, ref("position"), "a#/position", jest.fn());
    const updater = new Updater();
    slot.bind(updater, new ConstantCurve(Type.find("vector3"), [140.83, 36.74, 27]));
    updater.update(Time.fromNumber(2));
    expect(entity.entries[0].isLoaded()).toBe(false);
    expect(entity.getPosition(new GeoPoint())).toEqual({ longitude: 140.83, latitude: 36.74, altitude: 27 });
    deferred.resolve(newLoadedImage());
    await flushMicrotasks();
    expect(entity.entries[0].isLoaded()).toBe(true);
    expect(entity.entries[0].getPosition()).toEqual({ longitude: 140.83, latitude: 36.74, altitude: 27 });
});

describe("image_icon image", () => {

    function bindImage(entity, values) {
        const slot = resolveEntitySlot({ entity, type: "image_icon" }, ref("image"), "a#/image", jest.fn());
        const updater = new Updater();
        const kv = values.flatMap((value, index) => [Time.fromNumber(index), value]);
        slot.bind(updater, new KFStepCurve(Type.find("string"), kv));
        return updater;
    }

    test("is bound to the loader block and resolves the value against the file", () => {
        const base = new URLResource("https://example.invalid/scenes/scene.json");
        const ctx = context({ base });
        const load = jest.spyOn(ctx.images.direct, "load").mockImplementation(() => ({ onEnd() {}, isLoaded: () => false }));
        const entity = createEntity(ctx, { type: "image_icon", image: "a.png", position: POSITION });
        const updater = bindImage(entity, ["a.png", "b.png"]);

        updater.update(Time.fromNumber(1));

        expect(entity.animation.isBound("image")).toBe(false);
        expect(entity.image).toBe("https://example.invalid/scenes/b.png");
        expect(load.mock.calls.map(([resource]) => resource.url)).toEqual([
            "https://example.invalid/scenes/a.png", "https://example.invalid/scenes/b.png",
        ]);
    });

    test("entity recursive unbinding stops the image updater", () => {
        const ctx = context();
        jest.spyOn(ctx.images.direct, "load").mockImplementation(() => ({ onEnd() {}, isLoaded: () => false }));
        const entity = createEntity(ctx, { type: "image_icon", image: "a.png", position: POSITION });
        const updater = bindImage(entity, ["a.png", "b.png"]);

        entity.animation.unbindAllRecursively();
        updater.update(Time.fromNumber(1));

        expect(entity.image).toBe("a.png");
    });

});
