import GeoJSONLoader from "../dist/es/GeoJSONLoader";
import Loader from "../dist/es/Loader";
import Resource from "../dist/es/Resource";
import PinEntity from "../dist/es/PinEntity";
import MakiPinEntity from "../dist/es/MakiPinEntity";
import AltitudeMode from "../dist/es/AltitudeMode";
import GeoPoint from "../dist/es/GeoPoint";
import { newFakeScene as newFakeEntityScene } from "./helpers/scene_v2";

// 描画は対象外。エンティティの生成時に作る WebGL material だけを差し替える。
jest.mock("../dist/es/PinMaterial", () => jest.fn().mockImplementation(() => ({})));


/** 決まった GeoJSON を返し、取得の回数を数える Resource */
class JsonResource extends Resource {
    constructor(json) {
        super();
        this.json = json;
        this.loads = 0;
    }

    async load() {
        this.loads++;
        return this.json;
    }
}

function newFakeScene() {
    return { addLoader: jest.fn(), removeLoader: jest.fn() };
}

const EMPTY_COLLECTION = { type: "FeatureCollection", features: [] };


let log;
beforeEach(() => {
    log = jest.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
    log.mockRestore();
});


test("cancel() right after load() cancels the load and reports the failure once", async () => {
    const scene = newFakeScene();
    const resource = new JsonResource(EMPTY_COLLECTION);
    const onLoad = jest.fn();
    const loader = new GeoJSONLoader(scene, resource, { onLoad });
    expect(loader.status).toBe(Loader.Status.NOT_LOADED);

    const load = loader.load();
    expect(loader.status).toBe(Loader.Status.LOADING);
    loader.cancel();

    await expect(load).rejects.toThrow("canceled");
    expect(loader.status).toBe(Loader.Status.CANCELED);
    expect(resource.loads).toBe(0);
    expect(scene.addLoader).not.toHaveBeenCalled();
    expect(onLoad).toHaveBeenCalledTimes(1);
    expect(onLoad).toHaveBeenCalledWith(loader, false);

    loader.cancel();
    expect(loader.status).toBe(Loader.Status.CANCELED);
    expect(onLoad).toHaveBeenCalledTimes(1);
});

test("a second load() in the same tick is rejected and the GeoJSON is loaded once", async () => {
    const scene = newFakeScene();
    const resource = new JsonResource(EMPTY_COLLECTION);
    const onLoad = jest.fn();
    const loader = new GeoJSONLoader(scene, resource, { onLoad });

    const first = loader.load();
    await expect(loader.load()).rejects.toThrow("Illegal Status");
    await expect(first).resolves.toBeUndefined();
    expect(loader.status).toBe(Loader.Status.LOADED);
    expect(resource.loads).toBe(1);
    expect(onLoad).toHaveBeenCalledTimes(1);
    expect(onLoad).toHaveBeenCalledWith(loader, true);
});


describe("points", () => {
    let maki_load;
    beforeEach(() => {
        maki_load = jest.spyOn(PinEntity.MakiIconPinEntry.makiIconLoader, "load").mockReturnValue({ onEnd() {} });
    });
    afterEach(() => {
        maki_load.mockRestore();
    });

    function feature(geometry) {
        return { type: "Feature", geometry, properties: {} };
    }

    function positionArray(entity) {
        const position = entity.getPosition(new GeoPoint());
        return [position.longitude, position.latitude, position.altitude];
    }

    async function loadEntities(geojson, options = {}) {
        const onEntity = jest.fn();
        const loader = new GeoJSONLoader(newFakeEntityScene(), new JsonResource(geojson), { onEntity, ...options });
        await loader.load();
        return onEntity;
    }

    test("a Point with an icon id creates one MakiPinEntity with the point style and position", async () => {
        const geojson = feature({ type: "Point", coordinates: [139.7, 35.6, 12] });
        const onEntity = await loadEntities(geojson, {
            getPointSize: () => 40,
            getPointFGColor: () => [0.1, 0.2, 0.3],
            getPointBGColor: () => [0.4, 0.5, 0.6],
            getPointIconId: () => "bus",
            getAltitudeMode: () => AltitudeMode.CLAMP,
        });

        expect(onEntity).toHaveBeenCalledTimes(1);
        const [loader, entity, json] = onEntity.mock.calls[0];
        expect(loader).toBeInstanceOf(GeoJSONLoader);
        expect(json).toBe(geojson);
        expect(entity).toBeInstanceOf(MakiPinEntity);
        expect(positionArray(entity)).toEqual([139.7, 35.6, 12]);
        expect(entity.altitude_mode).toBe(AltitudeMode.CLAMP);
        expect(entity.maki_id).toBe("bus");
        expect(entity.entries).toHaveLength(1);
        expect(Array.from(entity.parent_props.size)).toEqual([40, 40]);
        expect(entity.getFGColor(new Float32Array(3))).toEqual(new Float32Array([0.1, 0.2, 0.3]));
        expect(entity.getBGColor(new Float32Array(3))).toEqual(new Float32Array([0.4, 0.5, 0.6]));
        expect(maki_load).toHaveBeenCalledWith("bus");
    });

    test("a Point without an icon id is a circle-only PinEntity of the default size", async () => {
        const onEntity = await loadEntities(feature({ type: "Point", coordinates: [139.7, 35.6] }));

        const entity = onEntity.mock.calls[0][1];
        expect(entity.constructor).toBe(PinEntity);
        expect(entity.entries[0]).toBeInstanceOf(PinEntity.TextPinEntry);
        expect(maki_load).not.toHaveBeenCalled();
        expect(positionArray(entity)).toEqual([139.7, 35.6, GeoJSONLoader.defaultAltitude]);
        expect(Array.from(entity.parent_props.size)).toEqual([GeoJSONLoader.defaultPointSize, GeoJSONLoader.defaultPointSize]);
    });

    test("the altitude option overrides the altitude of the coordinates", async () => {
        const onEntity = await loadEntities(feature({ type: "Point", coordinates: [139.7, 35.6, 12] }), { getAltitude: () => 99 });

        expect(positionArray(onEntity.mock.calls[0][1])).toEqual([139.7, 35.6, 99]);
    });

    test("a MultiPoint creates one MakiPinEntity for each point with the same feature", async () => {
        const geojson = feature({ type: "MultiPoint", coordinates: [[139.7, 35.6, 1], [139.8, 35.7, 2], [139.9, 35.8, 3]] });
        const onEntity = await loadEntities(geojson, { getPointIconId: () => "bus" });

        expect(onEntity).toHaveBeenCalledTimes(3);
        const entities = onEntity.mock.calls.map(call => call[1]);
        expect(new Set(entities).size).toBe(3);
        expect(entities.map(positionArray)).toEqual([[139.7, 35.6, 1], [139.8, 35.7, 2], [139.9, 35.8, 3]]);
        for (const call of onEntity.mock.calls) {
            expect(call[1]).toBeInstanceOf(MakiPinEntity);
            expect(call[1].maki_id).toBe("bus");
            expect(call[2]).toBe(geojson);
        }
    });

    test("a MultiPoint keeps the validated positions when onEntity changes the coordinates", async () => {
        const geojson = feature({ type: "MultiPoint", coordinates: [[139.7, 35.6, 1], [139.8, 35.7, 2]] });
        const onEntity = jest.fn((_loader, _entity, json) => {
            json.geometry.coordinates[1] = null;
        });
        const loader = new GeoJSONLoader(newFakeEntityScene(), new JsonResource(geojson), { onEntity });

        await loader.load();

        expect(onEntity).toHaveBeenCalledTimes(2);
        expect(onEntity.mock.calls.map(call => positionArray(call[1]))).toEqual([[139.7, 35.6, 1], [139.8, 35.7, 2]]);
    });

    test("a MultiPoint with an invalid point creates no entity and rejects the load", async () => {
        const geojson = feature({ type: "MultiPoint", coordinates: [[139.7, 35.6], [139.8]] });
        const onEntity = jest.fn();
        const loader = new GeoJSONLoader(newFakeEntityScene(), new JsonResource(geojson), { onEntity });

        await expect(loader.load()).rejects.toThrow("Invalid coordinates");
        expect(onEntity).not.toHaveBeenCalled();
    });
});
