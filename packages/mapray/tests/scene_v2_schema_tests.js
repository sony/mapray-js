import { detectSceneVersion } from "../dist/es/scenev2/schema";


test("a scene without mapray_scene is v1", () => {
    expect(detectSceneVersion({ entity_list: [] })).toBe(1);
    expect(detectSceneVersion(null)).toBe(1);
    expect(detectSceneVersion([])).toBe(1);
});


test("only version 2.0 is accepted as a v2 scene", () => {
    expect(detectSceneVersion({ mapray_scene: "2.0" })).toBe(2);
    expect(() => detectSceneVersion({ mapray_scene: "2.1" })).toThrow(/unsupported mapray_scene version: "2\.1"/);
    expect(() => detectSceneVersion({ mapray_scene: "3.0" })).toThrow(/unsupported mapray_scene version: "3\.0"/);
    expect(() => detectSceneVersion({ mapray_scene: 2 })).toThrow(/unsupported mapray_scene version/);
});

test.each([
    ["an object with a null toString", { toString: null }, "object"],
    ["an array containing the supported version", ["2.0"], "array"],
])("version detection safely rejects %s", (_description, version, description) => {
    expect(() => detectSceneVersion({ mapray_scene: version })).toThrow(
        "unsupported mapray_scene version: " + description,
    );
});
