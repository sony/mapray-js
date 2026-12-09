import { loadModels, parseOffsetTransform } from "../dist/es/scenev2/model_loader";
import Resource, { URLResource } from "../dist/es/Resource";
import { createMinimalGlb } from "./helpers/tiles3d_bytes";
import GeoMath from "../dist/es/GeoMath";
import Orientation from "../dist/es/Orientation";
import { MemoryResource, newFakeScene } from "./helpers/scene_v2";
import { createDeferred, flushMicrotasks } from "./helpers/async";
import { DIGITS_MATRIX } from "./helpers/numeric";

const GLTF = { asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: [] }], nodes: [] };
function expectMatrixCloseTo(actual, expected, digits) {
    actual.forEach((value, i) => expect(value).toBeCloseTo(expected[i], digits));
}

test("model resources are resolved against the scene resource", async () => {
    const base = new MemoryResource({ "tower.gltf": GLTF }, "scene.json");
    const resolve = jest.spyOn(base, "resolveResource");
    const warning = jest.fn();
    const models = await loadModels(newFakeScene(), base, { tower: { url: "./tower.gltf" } }, "models", warning, () => {});
    expect(models.has("tower")).toBe(true);
    expect(resolve).toHaveBeenCalledWith("./tower.gltf");
    expect(warning).not.toHaveBeenCalled();
});

test("a missing model is warned and does not prevent loading the remaining models", async () => {
    const warning = jest.fn();
    const models = await loadModels(newFakeScene(), new MemoryResource({ "tower.gltf": GLTF }, "scene.json"),
        { missing: { url: "./missing.gltf" }, tower: { url: "./tower.gltf" } }, "models", warning, () => {});
    expect(Array.from(models.keys())).toEqual(["tower"]);
    expect(warning).toHaveBeenCalledWith(expect.stringContaining("cannot load model 'missing'"), expect.any(String), expect.any(String));
});

test("a .glb model and a glb served from a url without the extension are read as glTF-Binary", async () => {
    // JSON として取得すると、fetch の response.json() と同じく SyntaxError で失敗する
    class GlbResource extends URLResource {
        constructor(url) { super(url); this.types = []; }
        async load(options = {}) {
            this.types.push(options.type);
            if (options.type === Resource.Type.BINARY) return createMinimalGlb(GLTF);
            throw new SyntaxError("Unexpected token 'g', \"glTF\" is not valid JSON");
        }
    }
    const resources = { "./tower.glb": new GlbResource("https://example.com/tower.glb"), "./tower": new GlbResource("https://example.com/tower") };
    const base = new MemoryResource({}, "scene.json");
    base.resolveResource = url => resources[url];
    const warning = jest.fn();
    const models = await loadModels(newFakeScene(), base,
        { glb: { url: "./tower.glb" }, bare: { url: "./tower" } }, "models", warning, () => {});
    expect(warning).not.toHaveBeenCalled();
    expect(Array.from(models.keys())).toEqual(["glb", "bare"]);
    expect(resources["./tower.glb"].types).toEqual([Resource.Type.BINARY]);
    expect(resources["./tower"].types).toEqual([Resource.Type.JSON, Resource.Type.BINARY]);
});

test("a model whose body is neither JSON nor glTF-Binary is reported as parse_error", async () => {
    class HtmlResource extends URLResource {
        async load(options = {}) {
            if (options.type === Resource.Type.BINARY) return new TextEncoder().encode("<html>404</html>").buffer;
            throw new SyntaxError("Unexpected token '<'");
        }
    }
    const base = new MemoryResource({}, "scene.json");
    base.resolveResource = () => new HtmlResource("https://example.com/tower");
    const warning = jest.fn();
    const models = await loadModels(newFakeScene(), base, { tower: { url: "./tower" } }, "models", warning, () => {});
    expect(models.size).toBe(0);
    expect(warning).toHaveBeenCalledWith("cannot load model 'tower' in models: Unexpected token '<'; ignored", "parse_error", "models.tower");
});

test("a model resource throwing an object without string conversion does not block later models", async () => {
    const base = new MemoryResource({ "tower.gltf": GLTF }, "scene.json");
    const resolve = base.resolveResource.bind(base);
    base.resolveResource = url => url === "./broken.gltf"
        ? { load: async () => { throw { toString: null }; } } : resolve(url);
    const warning = jest.fn();
    const models = await loadModels(newFakeScene(), base,
        { broken: { url: "./broken.gltf" }, tower: { url: "./tower.gltf" } }, "models", warning, () => {});
    expect(Array.from(models.keys())).toEqual(["tower"]);
    expect(warning).toHaveBeenCalledTimes(1);
    expect(warning).toHaveBeenCalledWith("cannot load model 'broken' in models: a non-Error object was thrown; ignored", expect.any(String), expect.any(String));
});

test("a glTF scene name that ModelContainer cannot use as a key skips only that model", async () => {
    const broken = { ...GLTF, scenes: [{ name: { toString: null }, nodes: [] }] };
    const warning = jest.fn();
    const models = await loadModels(newFakeScene(), new MemoryResource({ "broken.gltf": broken, "tower.gltf": GLTF }, "scene.json"),
        { broken: { url: "./broken.gltf" }, tower: { url: "./tower.gltf" } }, "models", warning, () => {});
    expect(Array.from(models.keys())).toEqual(["tower"]);
    expect(warning).toHaveBeenCalledTimes(1);
    expect(warning).toHaveBeenCalledWith(expect.stringMatching(/^cannot load model 'broken' in models: .+; ignored$/), expect.any(String), expect.any(String));
});

test("malformed glTF is warned and not registered", async () => {
    const warning = jest.fn();
    const models = await loadModels(newFakeScene(), new MemoryResource({ "bad.gltf": {} }, "scene.json"),
        { bad: { url: "./bad.gltf" } }, "models", warning, () => {});
    expect(models.size).toBe(0);
    expect(warning).toHaveBeenCalledWith(expect.stringContaining("cannot load model 'bad'"), expect.any(String), expect.any(String));
});

test.each(["", "bad/name", "bad#name", "@reserved", "$reserved"])("invalid model names are ignored for %j", name => {
    const warning = jest.fn();
    return loadModels(newFakeScene(), new MemoryResource({}, "scene.json"), { [name]: { url: "./tower.gltf" } },
        "models", warning, () => {}).then(models => {
        expect(models.size).toBe(0);
        expect(warning).toHaveBeenCalledWith(expect.stringContaining("model name"), expect.any(String), expect.any(String));
    });
});

test("model comments are ignored and unknown model keys are warned", async () => {
    const warning = jest.fn();
    const models = await loadModels(newFakeScene(), new MemoryResource({ "tower.gltf": GLTF }, "scene.json"),
        { $comment: "models", tower: { url: "./tower.gltf", unknown: true, $comment: "tower" } }, "models", warning, () => {});
    expect(models.size).toBe(1);
    expect(warning).toHaveBeenCalledTimes(1);
});

test("offset transforms apply scale rotation and then translation", () => {
    const matrix = parseOffsetTransform({ translate: [7, 11, 13], orientation: [37, 19, 11], scale: [2, 3, 5] }, "offset", jest.fn());
    // 回転と拡大の計算は Orientation が担当する。平行移動は最後なので成分 12..14 にそのまま入る。
    const expected = new Orientation(37, 19, 11).getTransformMatrix([2, 3, 5], GeoMath.createMatrix());
    expected[12] = 7; expected[13] = 11; expected[14] = 13;
    matrix.forEach((value, i) => expect(value).toBeCloseTo(expected[i], DIGITS_MATRIX));
});

test("omitted offset components use identity defaults", () => {
    expectMatrixCloseTo(parseOffsetTransform({}, "offset", jest.fn()), GeoMath.setIdentity(GeoMath.createMatrix()), DIGITS_MATRIX);
});

test.each(["translate", "scale", "orientation"])("invalid offset %s uses the identity default", key => {
    const warning = jest.fn();
    expectMatrixCloseTo(parseOffsetTransform({ [key]: "bad" }, "offset", warning), GeoMath.setIdentity(GeoMath.createMatrix()), DIGITS_MATRIX);
    expect(warning).toHaveBeenCalledTimes(1);
});

test("zero quaternion offsets warn and use the default rotation", () => {
    const warning = jest.fn();
    expectMatrixCloseTo(parseOffsetTransform({ orientation: [0, 0, 0, 0] }, "offset", warning),
        GeoMath.setIdentity(GeoMath.createMatrix()), DIGITS_MATRIX);
    expect(warning).toHaveBeenCalledWith(expect.stringContaining("quaternion of length 0"), expect.any(String), expect.any(String));
});

test("models receive the parsed offset transform", async () => {
    const models = await loadModels(newFakeScene(), new MemoryResource({ "tower.gltf": GLTF }, "scene.json"),
        { tower: { url: "./tower.gltf", offset_transform: { translate: [7, 11, 13], scale: [2, 3, 5] } } }, "models", jest.fn(), () => {});
    const matrix = models.get("tower").getOffsetTransform();
    expect([matrix[0], matrix[5], matrix[10], matrix[12], matrix[13], matrix[14]]).toEqual([2, 3, 5, 7, 11, 13]);
});

test("cancellation while fetching a model prevents registration and subsequent requests", async () => {
    const deferred = createDeferred();
    const load = jest.fn(() => deferred.promise);
    let canceled = false;
    const pending = loadModels(newFakeScene(), { safeResolveResource: () => ({ load }) },
        { first: { url: "./first.gltf" }, second: { url: "./second.gltf" } }, "models", jest.fn(),
        () => { if (canceled) throw new Error("canceled"); });
    await flushMicrotasks();
    canceled = true;
    deferred.resolve(GLTF);
    await expect(pending).rejects.toThrow("canceled");
    expect(load).toHaveBeenCalledTimes(1);
});
