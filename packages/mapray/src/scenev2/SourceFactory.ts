/**
 * Scene ファイル v2 の取得元の解決とプロバイダ生成
 * @module
 */
import type CloudApi from "../cloud/CloudApi";
import type ImageProvider from "../ImageProvider";
import type DemProvider from "../DemProvider";
import StandardImageProvider from "../StandardImageProvider";
import StandardDemProvider from "../StandardDemProvider";
import FlatDemProvider from "../FlatDemProvider";
import CredentialMode from "../CredentialMode";
import Resource, { URLResource } from "../Resource";
import Dom from "../util/Dom";
import { Attribution, Attributions } from "../Attribution";
import { MaprayError, LogCode, describeValue } from "../MaprayError";
import { type LogSink, COMMENT_KEY, NAME_TEXT, isPlainObject, isValidName, warn, warnUnknownKeys } from "./diagnostics";

const SOURCE_KEYS = new Map<string, readonly string[]>([
    ["image-tiles", ["type", "url", "format", "min_level", "max_level", "size", "coord_order", "headers", "credentials", "attributions"]],
    ["image-dataset", ["type", "dataset_id"]],
    ["dem-tiles", ["type", "url", "headers", "credentials", "attributions"]],
]);
const COORD_ORDERS = new Map([
    ["zxy", StandardImageProvider.CoordOrder.ZXY],
    ["zyx", StandardImageProvider.CoordOrder.ZYX],
    ["xyz", StandardImageProvider.CoordOrder.XYZ],
]);

// Globe の FixedDemReader.MAX_LEVEL と同じ実用上限で初期化のレベル数を制限する。
const MAX_IMAGE_LEVEL = 24;

function normalizeTileBaseUrl(url: string): string {
    const suffixIndex = url.search(/[?#]/);
    const path = suffixIndex < 0 ? url : url.slice(0, suffixIndex);
    if (path.endsWith("/")) return url;
    return path + "/" + (suffixIndex < 0 ? "" : url.slice(suffixIndex));
}

/** 解決できなかった取得元を警告するときの code */
interface Unresolved {
    code: LogCode;
}

function resolveSceneUrl(base: Resource, url: string, subresourceBase = true): string | Unresolved {
    try {
        let resolvedUrl: string;
        if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(url)) {
            new URL(url);
            resolvedUrl = url;
        } else if (base instanceof URLResource && base.resolveResource === URLResource.prototype.resolveResource
            && base.resolveResourceSupported(url)) {
            resolvedUrl = new URL(url, new URL(base.url, document.baseURI)).href;
            if (!base.resolveResourceSupported(resolvedUrl)) return { code: LogCode.REJECTED_URL };
        } else {
            const resolved = base.safeResolveResource(url);
            if (!(resolved instanceof URLResource)) return { code: LogCode.INVALID_VALUE };
            resolvedUrl = new URL(resolved.url, document.baseURI).href;
        }
        if (subresourceBase) {
            Dom.getBaseUrl(resolvedUrl);
            new URL("./", resolvedUrl);
        }
        return resolvedUrl;
    } catch (error) {
        // 解決できない取得元は、参照した箇所で警告する。
        return { code: MaprayError.codeOf(error, LogCode.INVALID_VALUE) };
    }
}

function parseHeaders(value: unknown, id: string, warning: LogSink): Record<string, string> | undefined {
    if (value === undefined) return undefined;
    const where = "headers of source '" + id + "'";
    if (!isPlainObject(value)) {
        warning(where + " must be an object; ignored", LogCode.INVALID_VALUE, where);
        return undefined;
    }
    const headers: [string, string][] = [];
    for (const [name, header] of Object.entries(value)) {
        if (name === COMMENT_KEY) continue;
        if (typeof header === "string") headers.push([name, header]);
        else warning("header '" + name + "' in " + where + " must be a string; ignored", LogCode.INVALID_VALUE, where + "." + name);
    }
    return Object.fromEntries(headers);
}

function parseAttributions(value: unknown, id: string, base: Resource, warning: LogSink): Attribution.Json[] | undefined {
    if (value === undefined) return undefined;
    const where = "attributions of source '" + id + "'";
    if (!Array.isArray(value)) {
        warning(where + " must be an array; ignored", LogCode.INVALID_VALUE, where);
        return undefined;
    }
    const list: Attribution.Json[] = [];
    value.forEach((item: unknown, index) => {
        const label = where + "[" + index + "]";
        if (!isPlainObject(item) || typeof item.display !== "string" || item.display.length === 0) {
            warning(label + " needs a non-empty string display; ignored", LogCode.INVALID_VALUE, label + ".display");
            return;
        }
        warnUnknownKeys(item, ["display", "link", "description", "logo"], label, warning);
        const json: Attribution.Json = { display: item.display };
        for (const key of ["link", "description", "logo"] as const) {
            const text = item[key];
            if (text === undefined) continue;
            if (typeof text !== "string") warning("'" + key + "' of " + label + " must be a string; ignored", LogCode.INVALID_VALUE, label + "." + key);
            else if (key === "link" && !/^https?:\/\//i.test(text)) warning("'link' of " + label + " must be an http or https URL; ignored", LogCode.INVALID_VALUE, label + ".link");
            else if (key === "logo") {
                const logo = resolveSceneUrl(base, text, false);
                if (typeof logo === "string") json.logo = logo;
                else warning("cannot resolve 'logo' of " + label + " against the Scene file; ignored", logo.code, label + ".logo");
            } else json[key] = text;
        }
        list.push(json);
    });
    return list.length ? list : undefined;
}

interface SourceDefinition {
    json: Record<string, unknown>;
    headers?: Record<string, string>;
    credentials?: CredentialMode;
    attributions?: Attribution.Json[];
}

/** 情報ファイルの帰属表示より、Scene ファイルの帰属表示を優先する。 */
class AttributedDemProvider extends StandardDemProvider {
    constructor(resource: Resource, private readonly _scene_attributions: Attribution.Json[]) {
        super(resource);
        this.setAttributions(Attributions.createFromJson(_scene_attributions));
    }

    override async init(): Promise<Required<DemProvider.Info>> {
        const info = await super.init();
        this.setAttributions(Attributions.createFromJson(this._scene_attributions));
        return info;
    }
}

class SourceFactory {
    private readonly _sources = new Map<string, SourceDefinition>();

    constructor(
        sources: unknown,
        private readonly _cloud_api: CloudApi | undefined,
        private readonly _base_resource: Resource,
        private readonly _warning: LogSink = warn,
    ) {
        if (sources === undefined) return;
        if (!isPlainObject(sources)) {
            this._warning("sources must be an object; ignored", LogCode.INVALID_VALUE, "sources");
            return;
        }
        for (const [id, json] of Object.entries(sources)) {
            if (id === COMMENT_KEY) continue;
            if (!isValidName(id)) {
                this._warning("source name '" + id + "' must be " + NAME_TEXT + "; ignored", LogCode.INVALID_VALUE, "sources." + id);
                continue;
            }
            if (!isPlainObject(json)) {
                this._warning("source '" + id + "' must be an object; ignored", LogCode.INVALID_VALUE, "source '" + id + "'");
                continue;
            }
            if (json.type === "mapray-cloud") {
                // 接続の認証情報を持ちうるので、ほかの知らない type と違い、定義を残さない。
                this._warning("unknown type \"mapray-cloud\" of source '" + id + "'; ignored", LogCode.INVALID_VALUE, "source '" + id + "'.type");
                continue;
            }
            const known = typeof json.type === "string" ? SOURCE_KEYS.get(json.type) : undefined;
            if (known) warnUnknownKeys(json, known, "source '" + id + "'", this._warning);
            else if (json.type === undefined) this._warning("source '" + id + "' requires type", LogCode.INVALID_VALUE, "source '" + id + "'.type");
            else this._warning("unknown type " + describeValue(json.type) + " of source '" + id + "'", LogCode.INVALID_VALUE, "source '" + id + "'.type");
            const source: SourceDefinition = { json: { ...json } };
            if (known?.includes("headers")) {
                source.headers = parseHeaders(json.headers, id, this._warning);
                source.attributions = parseAttributions(json.attributions, id, _base_resource, this._warning);
                if (json.credentials !== undefined) {
                    switch (json.credentials) {
                        case "omit": source.credentials = CredentialMode.OMIT; break;
                        case "same-origin": source.credentials = CredentialMode.SAME_ORIGIN; break;
                        case "include": source.credentials = CredentialMode.INCLUDE; break;
                        default: this._warning("credentials of source '" + id + "' must be 'omit', 'same-origin' or 'include'; ignored", LogCode.INVALID_VALUE, "source '" + id + "'.credentials");
                    }
                }
            }
            this._sources.set(id, source);
        }
    }

    getSource(id: string): Readonly<Record<string, unknown>> | undefined { return this._sources.get(id)?.json; }

    getCloudApi(): CloudApi | undefined {
        if (!this._cloud_api) {
            this._warning("SceneLoader.Option.cloudApi is required; element not used", LogCode.MISSING_OPTION, "cloudApi");
            return undefined;
        }
        if (typeof this._cloud_api.basePath === "string" && /[?#]/.test(this._cloud_api.basePath)) {
            this._warning("cloudApi connection URL must not contain a query or fragment; element not used", LogCode.INVALID_VALUE, "cloudApi");
            return undefined;
        }
        return this._cloud_api;
    }

    createImageProvider(id: unknown): ImageProvider | null {
        if (!isValidName(id)) { this._warning("image source reference must be " + NAME_TEXT + "; ignored", LogCode.INVALID_VALUE, "image source reference " + describeValue(id)); return null; }
        const definition = this._sources.get(id);
        if (!definition) { this._warning("unknown source: " + id, LogCode.MISSING_REFERENCE, "source '" + id + "'"); return null; }
        const source = definition.json;
        if (source.type === "image-dataset") {
            const api = this.getCloudApi();
            if (!api) return null;
            if (typeof source.dataset_id !== "string" || !source.dataset_id.length) {
                this._warning("image-dataset source '" + id + "' requires dataset_id", LogCode.INVALID_VALUE, "source '" + id + "'.dataset_id");
                return null;
            }
            return new StandardImageProvider(api.getTilesetDatasetAsResource(source.dataset_id));
        }
        if (source.type !== "image-tiles") { this._warning("source '" + id + "' is not an image source", LogCode.INVALID_VALUE, "source '" + id + "'.type"); return null; }
        const url = this._tileUrl(source, id);
        if (url === undefined) return null;
        const min_level = source.min_level === undefined ? 0 : source.min_level;
        const max_level = source.max_level === undefined ? 18 : source.max_level;
        if (typeof min_level !== "number" || typeof max_level !== "number"
            || !Number.isInteger(min_level) || !Number.isInteger(max_level) || min_level < 0 || min_level > max_level) {
            this._warning("image-tiles source '" + id + "' needs integers 0 <= min_level <= max_level", LogCode.INVALID_VALUE, "source '" + id + "'.min_level");
            return null;
        }
        if (max_level > MAX_IMAGE_LEVEL) {
            this._warning("image-tiles source '" + id + "' max_level must not exceed " + MAX_IMAGE_LEVEL + "; source not used", LogCode.INVALID_VALUE, "source '" + id + "'.max_level");
            return null;
        }
        let format = "png";
        if (source.format !== undefined) {
            if (typeof source.format === "string" && source.format.length) format = source.format;
            else this._warning("format of image-tiles source '" + id + "' must be a non-empty string; using 'png'", LogCode.INVALID_VALUE, "source '" + id + "'.format");
        }
        let size = 256;
        if (source.size !== undefined) {
            if (typeof source.size === "number" && Number.isInteger(source.size) && source.size > 0) size = source.size;
            else this._warning("size of image-tiles source '" + id + "' must be a positive integer; using 256", LogCode.INVALID_VALUE, "source '" + id + "'.size");
        }
        const coord_order = typeof source.coord_order === "string" ? COORD_ORDERS.get(source.coord_order) : undefined;
        if (source.coord_order !== undefined && coord_order === undefined) this._warning("unknown coord_order " + describeValue(source.coord_order) + " of source '" + id + "'; using 'zxy'", LogCode.INVALID_VALUE, "source '" + id + "'.coord_order");
        return new StandardImageProvider({
            url, format, size, min_level, max_level,
            coord_order: coord_order ?? StandardImageProvider.CoordOrder.ZXY,
            http_header: definition.headers, credentials: definition.credentials, attributions: definition.attributions,
        });
    }

    createDemProvider(layer: Readonly<Record<string, unknown>>): DemProvider | null {
        if (layer.type === "flat") return new FlatDemProvider();
        if (typeof layer.type !== "string" || (layer.type !== "standard" && layer.type !== "dataset")) {
            this._warning("unknown terrain layer type: " + describeValue(layer.type), LogCode.INVALID_VALUE, "terrain layer type " + describeValue(layer.type));
            return null;
        }
        if (layer.type === "dataset" && layer.source !== undefined) {
            this._warning("unknown key 'source' in terrain layer is ignored", LogCode.UNKNOWN_KEY, "terrain layer.source");
        }
        if (layer.type === "standard" && layer.source !== undefined) {
            if (!isValidName(layer.source)) {
                this._warning("terrain source reference must be " + NAME_TEXT + "; ignored", LogCode.INVALID_VALUE, "terrain source reference " + describeValue(layer.source));
                return null;
            }
            const definition = this._sources.get(layer.source);
            if (!definition) { this._warning("unknown source: " + layer.source, LogCode.MISSING_REFERENCE, "source '" + layer.source + "'"); return null; }
            if (definition?.json.type === "dem-tiles") {
                const url = this._tileUrl(definition.json, layer.source);
                if (url === undefined) return null;
                const { headers, credentials } = definition;
                const resource = new URLResource(url, { transform: url => ({ url, headers, credentials }) });
                return definition.attributions
                    ? new AttributedDemProvider(resource, definition.attributions)
                    : new StandardDemProvider(resource);
            }
            this._warning("source '" + layer.source + "' is not a dem-tiles source; terrain layer not used", LogCode.INVALID_VALUE, "source '" + layer.source + "'.type");
            return null;
        }
        const api = this.getCloudApi();
        if (!api) return null;
        if (layer.type === "standard") return new StandardDemProvider(api.getDefaultDemAsResource());
        if (typeof layer.dataset_id !== "string" || !layer.dataset_id.length) {
            this._warning("terrain layer of type 'dataset' requires dataset_id", LogCode.INVALID_VALUE, "terrain layer.dataset_id");
            return null;
        }
        return new StandardDemProvider(api.getDemDatasetAsResource(layer.dataset_id));
    }

    private _tileUrl(source: Readonly<Record<string, unknown>>, id: string): string | undefined {
        if (typeof source.url !== "string" || !source.url.length) { this._warning(describeValue(source.type) + " source '" + id + "' requires url", LogCode.INVALID_VALUE, "source '" + id + "'.url"); return undefined; }
        const resolvedUrl = resolveSceneUrl(this._base_resource, source.url);
        if (typeof resolvedUrl !== "string") {
            this._warning("cannot resolve the url of " + describeValue(source.type) + " source '" + id + "' against the Scene file; source not used", resolvedUrl.code, "source '" + id + "'.url");
            return undefined;
        }
        if (/[?#]/.test(source.url) || /[?#]/.test(resolvedUrl)) {
            this._warning(describeValue(source.type) + " source '" + id + "' url must not contain a query or fragment; source not used", LogCode.INVALID_VALUE, "source '" + id + "'.url");
            return undefined;
        }
        return normalizeTileBaseUrl(resolvedUrl);
    }
}

export default SourceFactory;
