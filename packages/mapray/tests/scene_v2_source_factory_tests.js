import SourceFactory from "../dist/es/scenev2/SourceFactory";
import StandardImageProvider from "../dist/es/StandardImageProvider";
import StandardDemProvider from "../dist/es/StandardDemProvider";
import FlatDemProvider from "../dist/es/FlatDemProvider";
import { URLResource } from "../dist/es/Resource";
import { captureWarnings } from "./helpers/scene_v2";

const BASE = "https://host.example/data/scene.mscene.json";
const IMAGE = { type: "image-tiles", url: "https://tiles.example/" };
let warnings;
let savedFetch;
beforeEach(() => {
    warnings = captureWarnings();
    savedFetch = global.fetch;
    global.fetch = jest.fn(() => { throw new Error("Unexpected network request"); });
});
afterEach(() => {
    global.fetch = savedFetch;
    warnings.restore();
});

function factory(sources, cloudApi, base = new URLResource(BASE), warning) {
    return new SourceFactory(sources, cloudApi, base, warning);
}

// 画像タイル URL の組み立てと要求オプションは公開 API から取得できず、
// requestTile は DOM の Image を生成するため、プロバイダの hook で確認する。
function imageHook(provider) { return provider._hook; }

test.each([
    ["an object with a null toString", { toString: null }, "object"],
    ["an array", ["image-tiles"], "array"],
])("SourceFactory warns safely about %s without coercing it into an enum", (_label, value, description) => {
    const sf = factory({ bad: { ...IMAGE, type: value }, image: { ...IMAGE, coord_order: value } });
    expect(sf.createImageProvider("bad")).toBeNull();
    expect(sf.createDemProvider({ type: value })).toBeNull();
    const provider = sf.createImageProvider("image");
    expect(imageHook(provider)._coords_part(3, 1, 2)).toBe("3/1/2");
    expect(warnings.some("unknown type " + description + " of source 'bad'")).toBe(true);
    expect(warnings.some("unknown terrain layer type: " + description)).toBe(true);
    expect(warnings.some("unknown coord_order " + description)).toBe(true);
    expect(global.fetch).not.toHaveBeenCalled();
});

test("SourceFactory does not invoke custom conversion methods while diagnosing unknown values", () => {
    const convert = jest.fn(() => { throw new Error("Unexpected conversion"); });
    const value = { toString: convert, toJSON: convert, [Symbol.toPrimitive]: convert };
    const sf = factory({ bad: { type: value }, image: { ...IMAGE, coord_order: value } });
    expect(sf.createImageProvider("bad")).toBeNull();
    expect(sf.createDemProvider({ type: value })).toBeNull();
    expect(sf.createImageProvider("image")).toBeInstanceOf(StandardImageProvider);
    expect(convert).not.toHaveBeenCalled();
    expect(warnings.some("unknown type object")).toBe(true);
    expect(warnings.some("unknown terrain layer type: object")).toBe(true);
    expect(warnings.some("unknown coord_order object")).toBe(true);
});

test.each([
    ["omitted options", {}, "png", 256, "3/1/2"],
    ["explicit options", { format: "jpg", size: 512, coord_order: "zyx" }, "jpg", 512, "3/2/1"],
    ["XYZ coordinates", { coord_order: "xyz" }, "png", 256, "1/2/3"],
    ["invalid options", { format: 3, size: 0, coord_order: "constructor" }, "png", 256, "3/1/2"],
])("SourceFactory applies the specified image defaults for %s", (_label, option, format, size, coordinates) => {
    const provider = factory({ image: { ...IMAGE, ...option } }).createImageProvider("image");
    const hook = imageHook(provider);
    expect([hook._format, hook._size, hook._coords_part(3, 1, 2)]).toEqual([format, size, coordinates]);
    if (_label === "invalid options") expect(warnings.messages()).toHaveLength(3);
});

test("SourceFactory passes the specified zoom range to an image provider", async () => {
    const provider = factory({ image: { ...IMAGE, min_level: 2, max_level: 9 } }).createImageProvider("image");
    const info = await provider.init();
    expect(info.zoom_level_range).toEqual({ min: 2, max: 9 });
});

test.each([
    ["a negative minimum", { min_level: -1 }],
    ["a fractional minimum", { min_level: 1.5 }],
    ["a reversed range", { min_level: 8, max_level: 7 }],
    ["a string maximum", { max_level: "18" }],
    ["a null maximum", { max_level: null }],
    ["an infinite maximum", { max_level: Infinity }],
])("SourceFactory rejects an image source with %s", (_label, option) => {
    expect(factory({ image: { ...IMAGE, ...option } }).createImageProvider("image")).toBeNull();
    expect(warnings.some("needs integers 0 <= min_level <= max_level")).toBe(true);
});

test("SourceFactory uses the image zoom defaults from the specification", async () => {
    const provider = factory({ image: IMAGE }).createImageProvider("image");
    const info = await provider.init();
    expect(info.zoom_level_range).toEqual({ min: 0, max: 18 });
});

test.each([["the default minimum", 0], ["a minimum equal to the maximum", 24]])(
    "SourceFactory accepts the practical maximum image zoom level with %s", async (_label, min_level) => {
        // Scene v2 の実用上限は Globe の FixedDemReader.MAX_LEVEL (24) に合わせる。
        const provider = factory({ image: { ...IMAGE, min_level, max_level: 24 } }).createImageProvider("image");
        const info = await provider.init();
        expect(info.zoom_level_range).toEqual({ min: min_level, max: 24 });
        expect(warnings.messages()).toEqual([]);
    },
);

test.each([
    ["one level above the limit", 25], ["a huge level", 1000000000], ["an unsafe integer", 2 ** 53],
])("SourceFactory rejects %s before initializing an image provider", (_label, max_level) => {
    expect(factory({ image: { ...IMAGE, max_level } }).createImageProvider("image")).toBeNull();
    expect(warnings.some("max_level must not exceed 24")).toBe(true);
    expect(global.fetch).not.toHaveBeenCalled();
});

test.each(["image-tiles", "dem-tiles"])(
    "SourceFactory rejects an opaque absolute URI for a %s source", type => {
        const sf = factory({ item: { type, url: "foo:", token: "dummy" } });
        const result = type === "image-tiles" ? sf.createImageProvider("item")
            : sf.createDemProvider({ type: "standard", source: "item" });
        expect(result).toBeFalsy();
        expect(warnings.some("cannot resolve the url")).toBe(true);
    },
);

test("SourceFactory preserves a data URI used as an attribution logo", async () => {
    const logo = "data:image/png;base64,AA==";
    const provider = factory({ image: { ...IMAGE, attributions: [{ display: "Tiles", logo }] } }).createImageProvider("image");
    await provider.init();
    expect(provider.getAttributions().asArray()[0].logo).toBe(logo);
});
test.each(["omit", "same-origin", "include"])("SourceFactory sends image headers with %s credentials", credentials => {
    const provider = factory({ image: { ...IMAGE, credentials, headers: { "X-Test": "dummy", "$comment": "ignored", "X-Count": 3 } } })
        .createImageProvider("image");
    expect(imageHook(provider)._resource._transform("https://tiles.example/3/1/2.png"))
        .toMatchObject({ credentials, headers: { "X-Test": "dummy" } });
    expect(warnings.some("header 'X-Count'")).toBe(true);
});

test("SourceFactory leaves request options unspecified when they are omitted", () => {
    const provider = factory({ image: IMAGE }).createImageProvider("image");
    const request = imageHook(provider)._resource._transform("https://tiles.example/3/1/2.png");
    expect([request.headers, request.credentials]).toEqual([undefined, undefined]);
});

test("SourceFactory warns about invalid headers and credentials", () => {
    const provider = factory({ image: { ...IMAGE, headers: [], credentials: "invalid" } }).createImageProvider("image");
    const request = imageHook(provider)._resource._transform("https://tiles.example/3/1/2.png");
    expect([request.headers, request.credentials]).toEqual([undefined, undefined]);
    expect(warnings.messages()).toHaveLength(2);
});

test("SourceFactory propagates DEM request options to both the index and the tiles", async () => {
    global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({}), arrayBuffer: async () => new ArrayBuffer(8) }));
    const provider = factory({ dem: { type: "dem-tiles", url: "../dem/", headers: { "X-Test": "dummy" }, credentials: "include" } })
        .createDemProvider({ type: "standard", source: "dem" });
    await provider.init();
    await provider.requestTile(3, 1, 2);
    expect(global.fetch.mock.calls.map(([url, options]) => [url, options.headers, options.credentials])).toEqual([
        ["https://host.example/dem/", { "X-Test": "dummy" }, "include"],
        ["https://host.example/dem/3/1/2.bin", { "X-Test": "dummy" }, "include"],
    ]);
});

test.each([
    ["scene attributions", [{ display: "Scene" }], "Scene"],
    ["omitted attributions", undefined, "Server"],
    ["empty attributions", [], "Server"],
    ["invalid attributions", [{ display: "" }], "Server"],
])("SourceFactory keeps the correct DEM attribution for %s", async (_label, attributions, expected) => {
    global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ attributions: [{ display: "Server" }] }) }));
    const provider = factory({ dem: { type: "dem-tiles", url: "../dem/", attributions } })
        .createDemProvider({ type: "standard", source: "dem" });
    expect(global.fetch).not.toHaveBeenCalled();
    await provider.init();
    await provider.init();
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(provider.getAttributions().asArray().map(item => item.display)).toEqual([expected]);
});

test("SourceFactory validates image attributions and resolves their logos", async () => {
    const provider = factory({ image: {
        ...IMAGE,
        attributions: [
            { display: "" }, "invalid",
            { display: "Scene", link: "javascript:alert(1)", logo: "logo.png", description: "Tiles", extra: 3 },
            { display: "Link", link: "HTTPS://host.example/" },
            { display: "Invalid fields", link: 3, description: 4, logo: 5 },
        ],
    } }).createImageProvider("image");
    await provider.init();
    expect(provider.getAttributions().asArray().map(item => [item.display, item.link, item.logo, item.description])).toEqual([
        ["Scene", undefined, "https://host.example/data/logo.png", "Tiles"],
        ["Link", "HTTPS://host.example/", undefined, undefined],
        ["Invalid fields", undefined, undefined, undefined],
    ]);
    expect(warnings.messages()).toHaveLength(7);
});

test("SourceFactory ignores an attribution list that is not an array", async () => {
    const provider = factory({ image: { ...IMAGE, attributions: {} } }).createImageProvider("image");
    await provider.init();
    expect(provider.getAttributions().length).toBe(0);
    expect(warnings.some("must be an array")).toBe(true);
});

test.each([
    ["a relative URL", "./tiles/", "https://host.example/data/tiles/"],
    ["a root-relative URL", "/tiles/", "https://host.example/tiles/"],
    ["an absolute URL", "https://tiles.example/{z}/", "https://tiles.example/{z}/"],
])("SourceFactory resolves %s against the Scene file", (_label, url, expected) => {
    const provider = factory({ image: { ...IMAGE, url } }).createImageProvider("image");
    expect(imageHook(provider)._resource.url).toBe(expected);
});

test("SourceFactory treats a slashless image URL as a tile directory", () => {
    const provider = factory({ image: { ...IMAGE, url: "https://tiles.example/base" } }).createImageProvider("image");
    expect(imageHook(provider)._resource.url).toBe("https://tiles.example/base/");
});

test("SourceFactory treats a slashless DEM URL as a tile directory", async () => {
    global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({}), arrayBuffer: async () => new ArrayBuffer(8) }));
    const provider = factory({ dem: { type: "dem-tiles", url: "https://tiles.example/base" } })
        .createDemProvider({ type: "standard", source: "dem" });
    await provider.init();
    await provider.requestTile(3, 1, 2);
    expect(global.fetch.mock.calls.map(([url]) => url)).toEqual([
        "https://tiles.example/base/", "https://tiles.example/base/3/1/2.bin",
    ]);
});

test("SourceFactory captures DEM request options without accessing the source definition later", async () => {
    global.fetch = jest.fn(async () => ({
        ok: true, json: async () => ({}), arrayBuffer: async () => new ArrayBuffer(8),
    }));
    const sf = factory({ dem: {
        type: "dem-tiles", url: "https://tiles.example/base/",
        headers: { "X-Tile": "example" }, credentials: "include",
    } });
    const provider = sf.createDemProvider({ type: "standard", source: "dem" });
    // Closure retention is not exposed publicly; trap later accesses to the internal definition.
    const definition = sf._sources.get("dem");
    const access = jest.fn(() => { throw new Error("Source definition is no longer available"); });
    for (const key of ["headers", "credentials"]) {
        Object.defineProperty(definition, key, { get: access });
    }
    await provider.init();
    await provider.requestTile(3, 1, 2);
    expect(access).not.toHaveBeenCalled();
    expect(global.fetch).toHaveBeenCalledTimes(2);
    for (const [, options] of global.fetch.mock.calls) {
        expect(options.headers).toEqual({ "X-Tile": "example" });
        expect(options.credentials).toBe("include");
    }
});

test.each([
    ["image-tiles", "?token=dummy"], ["image-tiles", "#section"],
    ["dem-tiles", "?token=dummy"], ["dem-tiles", "#section"],
    ["image-tiles", "?"], ["image-tiles", "#"],
    ["dem-tiles", "?"], ["dem-tiles", "#"],
])("SourceFactory rejects a %s URL with %s", (type, suffix) => {
    const sf = factory({ item: { type, url: "https://tiles.example/base/" + suffix } });
    const provider = type === "image-tiles" ? sf.createImageProvider("item")
        : sf.createDemProvider({ type: "standard", source: "item" });
    expect(provider).toBeNull();
    expect(warnings.messages()).toEqual([
        "mapray: scene v2: \"" + type + "\" source 'item' url must not contain a query or fragment; source not used",
    ]);
});

test("SourceFactory resolves sources against a relatively addressed Scene file", () => {
    const provider = factory({ image: { ...IMAGE, url: "tiles/" } }, undefined, new URLResource("./data/scene.json"))
        .createImageProvider("image");
    expect(imageHook(provider)._resource.url).toBe("http://localhost/data/tiles/");
});

test("SourceFactory delegates relative URL resolution to an application resource", () => {
    const resolve = jest.fn(() => new URLResource("https://app.example/tiles/"));
    const provider = factory({ image: { ...IMAGE, url: "tiles/" } }, undefined, { safeResolveResource: resolve })
        .createImageProvider("image");
    expect(resolve).toHaveBeenCalledWith("tiles/");
    expect(imageHook(provider)._resource.url).toBe("https://app.example/tiles/");
});

test.each([
    ["image-tiles", "/tiles/", "http://localhost/tiles/"],
    ["image-tiles", "//cdn.example/tiles/", "http://cdn.example/tiles/"],
    ["dem-tiles", "/tiles/", "http://localhost/tiles/"],
    ["dem-tiles", "//cdn.example/tiles/", "http://cdn.example/tiles/"],
    ["attribution logo", "/logo.png", "http://localhost/logo.png"],
    ["attribution logo", "//cdn.example/logo.png", "http://cdn.example/logo.png"],
])("SourceFactory normalizes %s at %s with an inherited standard resolver", async (type, url, expected) => {
    class SceneResource extends URLResource {
        async load() { return { mapray_scene: "2.0" }; }
    }
    const base = new SceneResource("./data/scene.json");
    const filter = jest.fn(() => true);
    base.setFilter(filter);
    const source = type === "attribution logo"
        ? { ...IMAGE, attributions: [{ display: "Tiles", logo: url }] }
        : { type, url };
    const sf = factory({ item: source }, undefined, base);
    if (type === "dem-tiles") {
        global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({}) }));
        await sf.createDemProvider({ type: "standard", source: "item" }).init();
        expect(global.fetch.mock.calls[0][0]).toBe(expected);
    } else {
        const provider = sf.createImageProvider("item");
        if (type === "attribution logo") {
            await provider.init();
            expect(provider.getAttributions().asArray()[0].logo).toBe(expected);
        } else expect(imageHook(provider)._resource.url).toBe(expected);
    }
    expect(filter).toHaveBeenCalledWith(url);
    expect(filter).toHaveBeenCalledWith(expected);
    expect(warnings.messages()).toEqual([]);
});

test.each(["image-tiles", "dem-tiles", "attribution logo"])(
    "SourceFactory delegates relative resolution of %s to a URLResource subclass", async type => {
        const resolve = jest.fn(url => new URLResource("https://app.example/custom/" + url));
        class CustomResource extends URLResource {
            resolveResource(url) { return resolve(url); }
        }
        const source = type === "attribution logo"
            ? { ...IMAGE, attributions: [{ display: "Tiles", logo: "logo.png" }] }
            : { type, url: "tiles/" };
        const sf = factory({ item: source }, undefined, new CustomResource(BASE));
        if (type === "dem-tiles") {
            global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({}) }));
            await sf.createDemProvider({ type: "standard", source: "item" }).init();
            expect(global.fetch.mock.calls[0][0]).toBe("https://app.example/custom/tiles/");
        } else {
            const provider = sf.createImageProvider("item");
            if (type === "attribution logo") {
                await provider.init();
                expect(provider.getAttributions().asArray()[0].logo).toBe("https://app.example/custom/logo.png");
            } else expect(imageHook(provider)._resource.url).toBe("https://app.example/custom/tiles/");
        }
        expect(resolve).toHaveBeenCalledTimes(1);
        expect(resolve).toHaveBeenCalledWith(type === "attribution logo" ? "logo.png" : "tiles/");
        expect(warnings.messages()).toEqual([]);
    },
);

test.each(["image-tiles", "dem-tiles"])("SourceFactory rejects unresolved relative URLs for %s", type => {
    const sf = factory({ item: { type, url: "tiles/", token: "dummy" } }, undefined, { safeResolveResource: () => ({}) });
    const result = type === "dem-tiles" ? sf.createDemProvider({ type: "standard", source: "item" }) : sf.createImageProvider("item");
    expect(result).toBeFalsy();
    expect(warnings.some("cannot resolve the url")).toBe(true);
});

test.each(["image-tiles", "dem-tiles", "attribution logo"])(
    "SourceFactory uses the fallback when a standard URLResource filters out a relative %s", async type => {
        const base = new URLResource("./data/scene.json");
        base.setFilter(() => false);
        const fallback = new URLResource("https://cdn.example/assets/scene.json");
        const resolve = jest.spyOn(fallback, "resolveResource");
        base.setFallbackResource(fallback);
        const source = type === "attribution logo"
            ? { ...IMAGE, attributions: [{ display: "Tiles", logo: "../logo.png" }] }
            : { type, url: "../tiles/" };
        const sf = factory({ item: source }, undefined, base);
        if (type === "dem-tiles") {
            global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({}) }));
            await sf.createDemProvider({ type: "standard", source: "item" }).init();
            expect(global.fetch.mock.calls[0][0]).toBe("https://cdn.example/tiles/");
        } else {
            const provider = sf.createImageProvider("item");
            if (type === "attribution logo") {
                await provider.init();
                expect(provider.getAttributions().asArray()[0].logo).toBe("https://cdn.example/logo.png");
            } else expect(imageHook(provider)._resource.url).toBe("https://cdn.example/tiles/");
        }
        expect(resolve).toHaveBeenCalledTimes(1);
        expect(resolve).toHaveBeenCalledWith(type === "attribution logo" ? "../logo.png" : "../tiles/");
        expect(warnings.messages()).toEqual([]);
    },
);

test.each(["image-tiles", "dem-tiles", "attribution logo"])(
    "SourceFactory warns when a standard URLResource rejects a relative %s without a fallback", async type => {
        const base = new URLResource(BASE);
        base.setFilter(() => false);
        const source = type === "attribution logo"
            ? { ...IMAGE, attributions: [{ display: "Tiles", logo: "logo.png" }] }
            : { type, url: "tiles/" };
        const sf = factory({ item: source }, undefined, base);
        if (type === "attribution logo") {
            const provider = sf.createImageProvider("item");
            await provider.init();
            expect(provider.getAttributions().asArray()[0].logo).toBeUndefined();
            expect(warnings.some("cannot resolve 'logo'")).toBe(true);
        } else {
            const provider = type === "dem-tiles"
                ? sf.createDemProvider({ type: "standard", source: "item" }) : sf.createImageProvider("item");
            expect(provider).toBeNull();
            expect(warnings.some("cannot resolve the url")).toBe(true);
        }
    },
);

test.each([
    ["image-tiles", "tiles/", () => false, "source 'item'.url"],
    ["attribution logo", "logo.png", () => false, "attributions of source 'item'[0].logo"],
])("SourceFactory warns a %s %s the filter rejects as rejected_url", async (type, url, filter, feature) => {
    const base = new URLResource(BASE);
    base.setFilter(filter);
    const warning = jest.fn();
    const source = type === "attribution logo"
        ? { ...IMAGE, attributions: [{ display: "Tiles", logo: url }] } : { type, url };
    const provider = factory({ item: source }, undefined, base, warning).createImageProvider("item");
    if (type === "attribution logo") await provider.init();
    expect(warning.mock.calls.map(call => [call[1], call[2]])).toEqual([["rejected_url", feature]]);
});

test("SourceFactory warns a resolved URL the filter rejects after accepting the relative URL as rejected_url", () => {
    const base = new URLResource(BASE);
    // 解決前の url を通し、解決後の url だけを拒否する状態を持つフィルタ
    const filter = jest.fn(() => filter.mock.calls.length === 1);
    base.setFilter(filter);
    const warning = jest.fn();
    const provider = factory({ item: { type: "image-tiles", url: "tiles/" } }, undefined, base, warning).createImageProvider("item");
    expect(provider).toBeNull();
    expect(filter.mock.calls.map(call => call[0])).toEqual(["https://host.example/data/tiles/", "https://host.example/data/tiles/"]);
    expect(warning.mock.calls.map(call => [call[1], call[2]])).toEqual([["rejected_url", "source 'item'.url"]]);
});

test.each(["../tiles/", "/tiles/"])(
    "SourceFactory normalizes an accepted %s against a relative Scene URL", url => {
        const base = new URLResource("./data/scene.json");
        base.setFilter(value => value === url || value === "http://localhost/tiles/");
        const provider = factory({ image: { ...IMAGE, url } }, undefined, base).createImageProvider("image");
        expect(imageHook(provider)._resource.url).toBe("http://localhost/tiles/");
        expect(warnings.messages()).toEqual([]);
    },
);

test("SourceFactory respects the standard URLResource filter on the resolved URL", () => {
    const base = new URLResource(BASE);
    base.setFilter(value => value === "tiles/");
    const provider = factory({ image: { ...IMAGE, url: "tiles/" } }, undefined, base).createImageProvider("image");
    expect(provider).toBeNull();
    expect(warnings.some("cannot resolve the url")).toBe(true);
});

test("SourceFactory ignores an unresolved attribution logo", async () => {
    const provider = factory({ image: { ...IMAGE, attributions: [{ display: "Tiles", logo: "logo.png" }] } },
        undefined, { safeResolveResource: () => { throw new Error("Unavailable"); } }).createImageProvider("image");
    await provider.init();
    expect(provider.getAttributions().asArray()[0].logo).toBeUndefined();
    expect(warnings.some("cannot resolve 'logo'")).toBe(true);
});

test.each([
    ["an empty URL", ""], ["a numeric URL", 3], ["an omitted URL", undefined],
])("SourceFactory rejects tile sources with %s", (_label, url) => {
    const sf = factory({ image: { ...IMAGE, url }, dem: { type: "dem-tiles", url } });
    expect(sf.createImageProvider("image")).toBeNull();
    expect(sf.createDemProvider({ type: "standard", source: "dem" })).toBeNull();
    expect(warnings.messages()).toHaveLength(2);
});

test("SourceFactory ignores reserved Cloud declarations without inspecting credentials", () => {
    const api = { basePath: "https://host.example/api" };
    const sf = factory({ cloud: { type: "mapray-cloud", token: "dummy-secret", url: "foo:?x" } }, api);
    expect(sf.getSource("cloud")).toBeUndefined();
    expect(sf.getCloudApi()).toBe(api);
    expect(warnings.messages()).toEqual([
        "mapray: scene v2: unknown type \"mapray-cloud\" of source 'cloud'; ignored",
    ]);
    expect(global.fetch).not.toHaveBeenCalled();
});

test.each(["?token=dummy", "#section", "?", "#"])("SourceFactory rejects a supplied Cloud API URL containing %s", suffix => {
    const api = { basePath: "https://host.example/api" + suffix, getDefaultDemAsResource: jest.fn() };
    const sf = factory({}, api);
    expect(sf.createDemProvider({ type: "standard" })).toBeNull();
    expect(api.getDefaultDemAsResource).not.toHaveBeenCalled();
    expect(global.fetch).not.toHaveBeenCalled();
    expect(warnings.some("cloudApi connection URL must not contain a query or fragment")).toBe(true);
});

test("SourceFactory warns when Cloud data has no supplied connection", () => {
    const sf = factory({ image: { type: "image-dataset", dataset_id: "tiles" } });
    expect(sf.createImageProvider("image")).toBeNull();
    expect(sf.createDemProvider({ type: "standard" })).toBeNull();
    expect(sf.createDemProvider({ type: "dataset", dataset_id: "dem" })).toBeNull();
    expect(warnings.messages()).toHaveLength(3);
    expect(warnings.some("SceneLoader.Option.cloudApi is required")).toBe(true);
});

test("SourceFactory ignores an image dataset connection reference and uses the supplied Cloud API", () => {
    const resource = new URLResource("https://host.example/dataset/");
    const getTilesetDatasetAsResource = jest.fn(() => resource);
    const sf = factory({ image: { type: "image-dataset", dataset_id: "tiles", source: "missing" } },
        { getTilesetDatasetAsResource });
    expect(sf.createImageProvider("image")).toBeInstanceOf(StandardImageProvider);
    expect(getTilesetDatasetAsResource).toHaveBeenCalledTimes(1);
    expect(getTilesetDatasetAsResource).toHaveBeenCalledWith("tiles");
    expect(warnings.messages()).toEqual(["mapray: scene v2: unknown key 'source' in source 'image' is ignored"]);
});

test("SourceFactory creates both standard and dataset DEM providers from Cloud resources", () => {
    const api = {
        getDefaultDemAsResource: jest.fn(() => new URLResource("https://host.example/default/")),
        getDemDatasetAsResource: jest.fn(() => new URLResource("https://host.example/dataset/")),
    };
    const sf = factory({}, api);
    expect(sf.createDemProvider({ type: "standard" })).toBeInstanceOf(StandardDemProvider);
    expect(sf.createDemProvider({ type: "dataset", dataset_id: "dem" })).toBeInstanceOf(StandardDemProvider);
    expect(api.getDefaultDemAsResource).toHaveBeenCalledTimes(1);
    expect(api.getDemDatasetAsResource).toHaveBeenCalledWith("dem");
});

test("SourceFactory ignores a dataset source key even when it names a DEM tile source", () => {
    const api = { getDemDatasetAsResource: jest.fn(() => new URLResource("https://host.example/dataset/")) };
    const sf = factory({ dem: { type: "dem-tiles", url: "https://tiles.example/dem/" } }, api);
    expect(sf.createDemProvider({ type: "dataset", dataset_id: "dem", source: "dem" }))
        .toBeInstanceOf(StandardDemProvider);
    expect(api.getDemDatasetAsResource).toHaveBeenCalledWith("dem");
    expect(warnings.messages()).toEqual(["mapray: scene v2: unknown key 'source' in terrain layer is ignored"]);
});

test.each([
    ["a reserved Cloud source", "cloud"],
    ["an image source", "image"],
    ["an array", ["dem"]],
    ["an object", { toString: null }],
])("SourceFactory never falls back to Cloud for standard terrain with %s", (_label, source) => {
    const api = { getDefaultDemAsResource: jest.fn() };
    const sf = factory({ cloud: { type: "mapray-cloud" }, image: IMAGE,
        dem: { type: "dem-tiles", url: "https://tiles.example/dem/" } }, api);
    expect(sf.createDemProvider({ type: "standard", source })).toBeNull();
    expect(api.getDefaultDemAsResource).not.toHaveBeenCalled();
});

test.each([["an empty string", ""], ["an omitted value", undefined], ["a number", 3]])(
    "SourceFactory rejects a dataset identifier containing %s", (_label, dataset_id) => {
    const sf = factory({ image: { type: "image-dataset", dataset_id } }, {});
    expect(sf.createImageProvider("image")).toBeNull();
    expect(sf.createDemProvider({ type: "dataset", dataset_id })).toBeNull();
    expect(warnings.messages()).toHaveLength(2);
});

test("SourceFactory creates a flat DEM without resolving its source", () => {
    expect(factory({}).createDemProvider({ type: "flat", source: "missing" })).toBeInstanceOf(FlatDemProvider);
    expect(warnings.messages()).toEqual([]);
});

test("SourceFactory rejects unknown and incompatible source references", () => {
    const sf = factory({ image: IMAGE, dem: { type: "dem-tiles", url: "../dem/" },
        bad: { type: "image-dataset", source: "dem", dataset_id: "tiles" } });
    expect(sf.createImageProvider("missing")).toBeNull();
    expect(sf.createImageProvider("dem")).toBeNull();
    expect(sf.createImageProvider("bad")).toBeNull();
    expect(sf.createDemProvider({ type: "standard", source: "image" })).toBeNull();
    expect(sf.createDemProvider({ type: "dataset", source: "dem", dataset_id: "dem" })).toBeNull();
    expect(sf.createDemProvider({ type: "unknown" })).toBeNull();
    expect(warnings.messages()).toHaveLength(8);
});

test.each(["constructor", "toString", "__proto__"])("SourceFactory requires an actual declaration for the name %s", name => {
    expect(factory({}).createImageProvider(name)).toBeNull();
    expect(factory({ [name]: IMAGE }).createImageProvider(name)).toBeInstanceOf(StandardImageProvider);
});

test("SourceFactory diagnoses malformed declarations without treating comments as sources", () => {
    const sf = factory({
        "$comment": "Sources", "$invalid": IMAGE, "a/b": IMAGE,
        cloud: { type: "mapray-cloud", token: "dummy", attributions: [] },
        dataset: { type: "image-dataset", dataset_id: "tiles", url: "ignored" },
        dem: { type: "dem-tiles", url: "../dem/", format: "png" },
        unknown: { type: "wms" }, missing: {}, malformed: "invalid",
    });
    expect(sf.getSource("$comment")).toBeUndefined();
    expect(warnings.messages()).toHaveLength(8);
});

test.each([["a null value", null], ["an array", []], ["a string", "invalid"]])(
    "SourceFactory diagnoses a malformed sources section containing %s", (_label, sources) => {
    expect(factory(sources).getSource("image")).toBeUndefined();
    expect(warnings.some("sources must be an object")).toBe(true);
});
