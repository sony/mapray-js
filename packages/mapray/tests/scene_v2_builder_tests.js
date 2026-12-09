import V2SceneBuilder from "../dist/es/scenev2/V2SceneBuilder";
import SourceFactory from "../dist/es/scenev2/SourceFactory";
import { newFakeScene, listenSceneWarnings } from "./helpers/scene_v2";


test("a successful build releases its input JSON", async () => {
    const json = { mapray_scene: "2.0", meta: { name: "Example" }, entities: [{ id: "unused" }] };
    const scene = newFakeScene();
    listenSceneWarnings(scene.viewer, () => {});
    const builder = new V2SceneBuilder({
        scene,
        checkCancel: () => {},
    }, json);

    await builder.build();
    // 入力JSONの参照保持は公開APIでは観測できないため、内部の参照を検査する。
    expect(builder._json).toEqual({});
    expect(builder._json).not.toBe(json);
    expect(json.entities).toEqual([{ id: "unused" }]);
});

test("a failed build releases its input JSON", async () => {
    const builder = new V2SceneBuilder({
        scene: newFakeScene(),
        checkCancel: () => {},
    }, { mapray_scene: "3.0" });

    await expect(builder.build()).rejects.toThrow(/unsupported mapray_scene version/);
    // 入力JSONの参照保持は公開APIでは観測できないため、内部の参照を検査する。
    expect(builder._json).toEqual({});
});

test("a canceled build releases its input JSON", async () => {
    const builder = new V2SceneBuilder({
        scene: newFakeScene(),
        checkCancel: () => { throw new Error("canceled"); },
    }, { mapray_scene: "2.0" });

    await expect(builder.build()).rejects.toThrow("canceled");
    // 入力JSONの参照保持は公開APIでは観測できないため、内部の参照を検査する。
    expect(builder._json).toEqual({});
});

test.each(["successful", "failed", "canceled"])(
    "a %s build releases its construction settings without changing the caller's options",
    async outcome => {
        const scene = newFakeScene();
        const warned = listenSceneWarnings(scene.viewer);
        const checkCancel = jest.fn(() => {
            if (outcome === "canceled") throw new Error("canceled");
        });
        const option = Object.freeze({
            scene,
            camera: { name: "camera" },
            checkCancel,
        });
        const builder = new V2SceneBuilder(option, {
            mapray_scene: outcome === "failed" ? "3.0" : "2.0",
        });

        if (outcome === "successful") {
            await expect(builder.build()).resolves.toBeUndefined();
        } else {
            await expect(builder.build()).rejects.toThrow(
                outcome === "canceled" ? "canceled" : "unsupported mapray_scene version",
            );
        }

        // 設定を経由するローダーへの参照は公開APIでは観測できないため、内部の参照を検査する。
        expect(builder._option).toBeUndefined();
        expect(option.checkCancel).toBe(checkCancel);
        expect(option.camera).toEqual({ name: "camera" });
        builder.warn("after construction");
        expect(warned).toHaveBeenCalledWith("after construction");
    },
);

test.each(["successful", "failed", "canceled"])(
    "a %s build releases its initialized source factory",
    async outcome => {
        let initialized = false;
        const builder = new V2SceneBuilder({
            scene: newFakeScene(),
            checkCancel: () => {
                // 公開APIではfactoryの参照保持を観測できないため、構築中と構築後の内部参照を検査する。
                if (builder._sources instanceof SourceFactory) {
                    initialized = true;
                    if (outcome === "failed") throw new Error("build failed");
                    if (outcome === "canceled") throw new Error("canceled");
                }
            },
        }, { mapray_scene: "2.0", terrain: { layers: [{ type: "flat" }] } });

        if (outcome === "successful") {
            await expect(builder.build()).resolves.toBeUndefined();
        } else {
            await expect(builder.build()).rejects.toThrow(
                outcome === "failed" ? "build failed" : "canceled",
            );
        }
        expect(initialized).toBe(true);
        expect(builder._sources).toBeUndefined();
    },
);
