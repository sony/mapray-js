// Scene ファイル v2 の文字列のトラックとサンプル (text と text_pin の #/text、maki_pin の #/maki_id) を、
// SceneLoader で読み込んだシーンの時計を進めて検証する。
import PinEntity from "../dist/es/PinEntity";
import { loadScene, captureWarnings } from "./helpers/scene_v2";

// 描画は対象外。エンティティの生成時に作る WebGL material だけを差し替える。
jest.mock("../dist/es/PinMaterial", () => jest.fn().mockImplementation(() => ({})));

const POSITION = [139.71, 35.62, 13];
const EPOCH = "2026-09-25T09:00:00Z";
const at = seconds => new Date(Date.parse(EPOCH) + seconds * 1000).toISOString();

/**
 * ローダーの load() が返すアイコンの代わり。finish() で成功、fail() で失敗として onEnd のコールバックを呼ぶ。
 */
function newFakeIcon(key) {
    return {
        key, width: 16, height: 16, is_scalable: false, status: "loading", callbacks: [],
        onEnd(callback) {
            if (this.status === "loading") this.callbacks.push(callback);
            else callback(this);
        },
        finish() { this._end("loaded"); },
        fail() { this._end("aborted"); },
        _end(status) {
            this.status = status;
            this.callbacks.forEach(callback => callback(this));
            this.callbacks = [];
        },
        isLoaded() { return this.status === "loaded"; },
    };
}

let warnings;
let text_load;
let maki_load;
beforeEach(() => {
    warnings = captureWarnings();
    text_load = jest.spyOn(PinEntity.TextPinEntry.textIconLoader, "load").mockImplementation(prop => newFakeIcon(prop.text));
    // makiIconLoader と同じく、同じ名前には同じアイコンを返す
    const maki_icons = new Map();
    maki_load = jest.spyOn(PinEntity.MakiIconPinEntry.makiIconLoader, "load").mockImplementation(id => {
        if (!maki_icons.has(id)) maki_icons.set(id, newFakeIcon(id));
        return maki_icons.get(id);
    });
});
afterEach(() => {
    warnings.restore();
    text_load.mockRestore();
    maki_load.mockRestore();
});

const lastResult = spy => spy.mock.results[spy.mock.results.length - 1].value;
const textEntity = (id, extra = {}) => ({ id, type: "text", text: "static", position: POSITION, ...extra });
const textPin = (id, extra = {}) => ({ id, type: "text_pin", text: "static", position: POSITION, ...extra });
const makiPin = (id, extra = {}) => ({ id, type: "maki_pin", maki_id: "static", position: POSITION, ...extra });
const step = (target, times, values, extra = {}) => ({ target, interpolation: "step", times, values, ...extra });

async function animated(entities, tracks, animation = {}) {
    const { scene } = await loadScene({
        mapray_scene: "2.0", entities,
        animations: [{ id: "motion", autoplay: true, ...animation, tracks }],
    });
    return scene;
}

describe("tracks", () => {

    test.each([
        ["text", textEntity, "text"],
        ["text_pin", textPin, "text"],
        ["maki_pin", makiPin, "maki_id"],
    ])("a step track switches the %s value at each key frame", async (_type, entity, property) => {
        const scene = await animated([entity("a")], [step("a#/" + property, [0, 5, 10], ["x", "y", "z"])]);
        const a = scene.getEntityById("a");
        expect(a[property]).toBe("x");
        scene.global_clock.update(4);
        expect(a[property]).toBe("x");
        scene.global_clock.update(1);
        expect(a[property]).toBe("y");
        scene.global_clock.update(6);
        expect(a[property]).toBe("z");
    });

    test.each([
        ["text", textEntity, "text"],
        ["text_pin", textPin, "text"],
        ["maki_pin", makiPin, "maki_id"],
    ])("a looping %s track returns to the first value and seek goes back to an earlier value", async (_type, entity, property) => {
        const scene = await animated([entity("a")], [step("a#/" + property, [0, 5], ["x", "y"])],
            { range: "loop", duration: 10 });
        const a = scene.getEntityById("a");
        scene.global_clock.update(6);
        expect(a[property]).toBe("y");
        scene.global_clock.update(5);
        expect(a[property]).toBe("x");
        scene.getAnimation("motion").seek(7);
        expect(a[property]).toBe("y");
        scene.getAnimation("motion").seek(2);
        expect(a[property]).toBe("x");
    });

    test.each([
        ["linear", { interpolation: "linear" }],
        ["omitted", {}],
    ])("a string track with %s interpolation is not bound and the static value remains", async (_name, interpolation) => {
        const track = { target: "a#/text", times: [0, 5], values: ["x", "y"], ...interpolation };
        const scene = await animated([textEntity("a"), makiPin("b"), textEntity("c")],
            [track, { ...track, target: "b#/maki_id" }, step("c#/text", [0, 5], ["x", "y"])]);
        scene.global_clock.update(6);
        expect(scene.getEntityById("c").text).toBe("y");
        expect(scene.getEntityById("a").text).toBe("static");
        expect(scene.getEntityById("b").maki_id).toBe("static");
    });

    test("a track of numbers is not bound to text", async () => {
        const scene = await animated([textPin("a")], [step("a#/text", [0, 5], [1, 2])]);
        scene.global_clock.update(6);
        expect(scene.getEntityById("a").text).toBe("static");
    });

    test("text_pin keeps the previous text image until the new one is made", async () => {
        const scene = await animated([textPin("a")], [step("a#/text", [0, 5], ["x", "y"])]);
        const entry = scene.getEntityById("a").entries[0];
        const icon_x = lastResult(text_load);
        expect(icon_x.key).toBe("x");
        icon_x.finish();

        scene.global_clock.update(5);
        const icon_y = lastResult(text_load);
        expect(icon_y.key).toBe("y");
        expect(entry.icon).toBe(icon_x);

        icon_y.finish();
        expect(entry.icon).toBe(icon_y);
    });

    test("maki_pin keeps the previous icon until the new one is loaded and reuses a loaded icon when the loop returns", async () => {
        const scene = await animated([makiPin("a")], [step("a#/maki_id", [0, 5], ["bus", "rail"])],
            { range: "loop", duration: 10 });
        const entry = scene.getEntityById("a").entries[0];
        const icon_bus = lastResult(maki_load);
        icon_bus.finish();

        scene.global_clock.update(5);
        const icon_rail = lastResult(maki_load);
        expect(icon_rail.key).toBe("rail");
        expect(entry.icon).toBe(icon_bus);
        icon_rail.finish();
        expect(entry.icon).toBe(icon_rail);

        scene.global_clock.update(5);
        expect(entry.icon).toBe(icon_bus);
        expect(entry.isLoaded()).toBe(true);
    });

    test("an empty maki_id shows nothing", async () => {
        const scene = await animated([makiPin("a")], [step("a#/maki_id", [0, 5], ["bus", ""])]);
        const entry = scene.getEntityById("a").entries[0];
        lastResult(maki_load).finish();
        scene.global_clock.update(5);
        expect(scene.getEntityById("a").maki_id).toBe("");
        expect(entry.icon).toBeUndefined();
        expect(entry.isLoaded()).toBeFalsy();
    });

    test("an empty text is applied to text and text_pin", async () => {
        const scene = await animated([textEntity("a"), textPin("b")],
            [step("a#/text", [0, 5], ["x", ""]), step("b#/text", [0, 5], ["x", ""])]);
        scene.global_clock.update(5);
        expect(scene.getEntityById("a").text).toBe("");
        expect(scene.getEntityById("b").text).toBe("");
        expect(lastResult(text_load).key).toBe("");
    });

    test("a Maki icon that cannot be loaded shows nothing", async () => {
        const scene = await animated([makiPin("a")], [step("a#/maki_id", [0, 5], ["bus", "no-such-icon"])]);
        const entry = scene.getEntityById("a").entries[0];
        lastResult(maki_load).finish();
        scene.global_clock.update(5);
        lastResult(maki_load).fail();
        expect(scene.getEntityById("a").maki_id).toBe("no-such-icon");
        expect(entry.isLoaded()).toBe(false);
    });

    test("unbinding the entity animation stops the string track", async () => {
        const scene = await animated([textPin("a")], [step("a#/text", [0, 5], ["x", "y"])]);
        const a = scene.getEntityById("a");
        a.animation.unbindAllRecursively();
        scene.global_clock.update(6);
        expect(a.text).toBe("x");
    });

    test.each([
        ["text_pin", textPin, "text", () => text_load.mock.calls.map(([prop]) => prop.text)],
        ["maki_pin", makiPin, "maki_id", () => maki_load.mock.calls.map(([id]) => id)],
    ])("crossing the loop end applies only the value shown after it to %s", async (_type, entity, property, requested) => {
        const scene = await animated([entity("a")], [step("a#/" + property, [0, 5, 10], ["x", "y", "z"])],
            { range: "loop", duration: 10 });
        const a = scene.getEntityById("a");
        const setter = jest.spyOn(a, property === "text" ? "setText" : "setMakiId");
        scene.global_clock.update(8);
        expect(a[property]).toBe("y");
        for (let i = 0; i < 3; ++i) {
            scene.global_clock.update(4);
            expect(a[property]).toBe("x");
            scene.global_clock.update(6);
            expect(a[property]).toBe("y");
        }
        expect(setter.mock.calls.map(([value]) => value)).toEqual(["y", "x", "y", "x", "y", "x", "y"]);
        expect(requested()).not.toContain("z");
    });
});

describe("samples", () => {

    async function setup(entities) {
        const { scene } = await loadScene({ mapray_scene: "2.0", global_clock: { epoch: EPOCH, end: 100, autoplay: false },
            data: [{ id: "d", packets: [] }] });
        const dataset = scene.getDataset("d");
        await dataset.applyData({ entities });
        return { scene, dataset };
    }

    test.each([
        ["text", textEntity, "text"],
        ["text_pin", textPin, "text"],
        ["maki_pin", makiPin, "maki_id"],
    ])("%s samples switch the value in steps by default", async (_type, entity, property) => {
        const { scene, dataset } = await setup([entity("a")]);
        await dataset.applyData({ samples: [
            { target: "a#/" + property, time: at(4), value: "x" },
            { target: "a#/" + property, time: at(12), value: "y" },
        ] });
        const a = scene.getEntityById("d/a");
        scene.global_clock.seek(11);
        expect(a[property]).toBe("x");
        scene.global_clock.seek(12);
        expect(a[property]).toBe("y");
        scene.global_clock.seek(5);
        expect(a[property]).toBe("x");
    });

    test("a packet interpolation of \"linear\" for #/text and #/maki_id is ignored and the samples stay in steps", async () => {
        const { scene, dataset } = await setup([textPin("a"), makiPin("b")]);
        await dataset.applyData({ interpolation: { "a#/text": "linear", "b#/maki_id": "linear" }, samples: [
            { target: "a#/text", time: at(4), value: "x" },
            { target: "a#/text", time: at(12), value: "y" },
            { target: "b#/maki_id", time: at(4), value: "bus" },
            { target: "b#/maki_id", time: at(12), value: "rail" },
        ] });
        scene.global_clock.seek(8);
        expect(scene.getEntityById("d/a").text).toBe("x");
        expect(scene.getEntityById("d/b").maki_id).toBe("bus");
        scene.global_clock.seek(12);
        expect(scene.getEntityById("d/a").text).toBe("y");
        expect(scene.getEntityById("d/b").maki_id).toBe("rail");
    });
});
