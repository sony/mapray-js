import Updater from "../dist/es/animation/Updater";
import Type from "../dist/es/animation/Type";
import Time from "../dist/es/animation/Time";
import ConstantCurve from "../dist/es/animation/ConstantCurve";
import MarkerLineEntity from "../dist/es/MarkerLineEntity";
import BindingRegistry from "../dist/es/scenev2/BindingRegistry";
import { resolveEntitySlot } from "../dist/es/scenev2/binding_catalog";

const curve = value => new ConstantCurve(Type.find("number"), value);
function setup() {
    const warning = jest.fn();
    const entity = new MarkerLineEntity({ glenv: {} });
    const slot = resolveEntitySlot({ entity, type: "marker_line" }, { target: "a", pointer: ["line_width"] }, "a#/line_width", warning);
    return { entity, slot, warning, registry: new BindingRegistry(warning), updater: new Updater() };
}

test("binding applies a curve to an entity parameter", () => {
    const { entity, slot, registry, updater } = setup();
    expect(registry.bind(slot, updater, curve(7))).toBe(true);
    updater.update(Time.fromNumber(2));
    expect(entity.getLineWidth()).toBe(7);
});

test("unbinding an entity parameter is idempotent", () => {
    const { entity, slot, registry, updater, warning } = setup();
    registry.bind(slot, updater, curve(7));
    expect(entity.animation.isBound("width")).toBe(true);
    registry.unbind(slot.key);
    registry.unbind(slot.key);
    expect(entity.animation.isBound("width")).toBe(false);
    expect(warning).not.toHaveBeenCalled();
});

test("a later binding replaces the previous updater and warns once", () => {
    const { entity, slot, registry, updater, warning } = setup();
    registry.bind(slot, updater, curve(7));
    updater.update(Time.fromNumber(2));
    const later = new Updater();
    expect(registry.bind(slot, later, curve(13))).toBe(true);
    later.update(Time.fromNumber(3));
    updater.update(Time.fromNumber(4));
    expect(entity.getLineWidth()).toBe(13);
    expect(entity.animation.getBoundUpdater("width")).toBe(later);
    expect(warning).toHaveBeenCalledTimes(1);
});

test("a type mismatch warns without displacing a valid binding", () => {
    const { entity, slot, registry, updater, warning } = setup();
    registry.bind(slot, updater, curve(7));
    expect(registry.bind(slot, new Updater(), new ConstantCurve(Type.find("string"), "bad"))).toBe(false);
    updater.update(Time.fromNumber(2));
    expect(entity.getLineWidth()).toBe(7);
    expect(entity.animation.getBoundUpdater("width")).toBe(updater);
    expect(warning).toHaveBeenCalledTimes(1);
    expect(warning).toHaveBeenCalledWith(expect.stringContaining("cannot bind 'a#/line_width'"), expect.any(String), expect.any(String));
});

test("unbindAll releases every parameter and is idempotent", () => {
    const { entity, slot, registry, updater } = setup();
    const other = resolveEntitySlot({ entity, type: "marker_line" }, { target: "a", pointer: ["opacity"] }, "a#/opacity", jest.fn());
    registry.bind(slot, updater, curve(7));
    registry.bind(other, updater, curve(0.7));
    registry.unbindAll();
    registry.unbindAll();
    expect(entity.animation.isBound("width")).toBe(false);
    expect(entity.animation.isBound("opacity")).toBe(false);
});

test("registry cleanup calls a registered slot only once", () => {
    const slot = { key: "__proto__#/position", bind: jest.fn(), unbind: jest.fn() };
    const registry = new BindingRegistry(jest.fn());
    registry.bind(slot, new Updater(), curve(7));
    registry.unbindAll();
    registry.unbindAll();
    expect(slot.unbind).toHaveBeenCalledTimes(1);
});

test("binding exceptions reach the warning sink", () => {
    const warning = jest.fn();
    const slot = { key: "a#/position", bind: () => { throw new Error("unavailable"); } };
    expect(new BindingRegistry(warning).bind(slot, new Updater(), curve(7))).toBe(false);
    expect(warning).toHaveBeenCalledWith("cannot bind 'a#/position': unavailable", expect.any(String), expect.any(String));
});

test.each([{ toString: null }, { toString: "unavailable" }, {}])(
    "non-Error binding failure %j is reported without coercion", error => {
        const warning = jest.fn();
        const slot = { key: "a#/position", bind: () => { throw error; } };
        expect(new BindingRegistry(warning).bind(slot, new Updater(), curve(7))).toBe(false);
        expect(warning).toHaveBeenCalledWith("cannot bind 'a#/position': a non-Error object was thrown", expect.any(String), expect.any(String));
    },
);

test("binding failure reporting does not invoke custom string conversion", () => {
    const toString = jest.fn(() => "unavailable");
    const slot = { key: "a#/position", bind: () => { throw { toString }; } };
    expect(new BindingRegistry(jest.fn()).bind(slot, new Updater(), curve(7))).toBe(false);
    expect(toString).not.toHaveBeenCalled();
});
