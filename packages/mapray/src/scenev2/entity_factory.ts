/**
 * Scene ファイル v2 のエンティティ生成
 * @module
 */
import type Scene from "../Scene";
import Entity from "../Entity";
import AltitudeMode from "../AltitudeMode";
import GeoMath, { type Vector3, type Vector4 } from "../GeoMath";
import GeoPoint from "../GeoPoint";
import Orientation from "../Orientation";
import Resource, { URLResource } from "../Resource";
import MarkerLineEntity from "../MarkerLineEntity";
import PathEntity from "../PathEntity";
import PolygonEntity from "../PolygonEntity";
import TextEntity from "../TextEntity";
import PinEntity from "../PinEntity";
import TextPinEntity from "../TextPinEntity";
import MakiPinEntity from "../MakiPinEntity";
import ImageIconEntity from "../ImageIconEntity";
import ModelEntity from "../ModelEntity";
import type { ImageIconLoader } from "../IconLoader";
import { LogCode, describeValue } from "../MaprayError";
import { type LogSink, errorText, isFiniteNumber, isPlainObject, warnUnknownKeys } from "./diagnostics";
import { attachImageBinding, attachTextColorBindings } from "./binding_catalog";
import { isValidDash, MAX_DASH_ELEMENTS } from "../LineDash";

export const CLOUD_DATASET_TYPES: readonly string[] = ["point_cloud", "b3d_tile"];
const LOADER_KEYS = ["id", "type", "availability", "delete"];
const BASE_KEYS = ["visibility", "altitude_mode", "pickable", "render_type", "bake_target"];
const LINE_KEYS = ["line_width", "color", "opacity", "extruded_height", "start_arrow", "end_arrow", "arc_type", "arc_height_ratio", "dash", "dash_gap_color", "dash_gap_opacity", "outline_color", "outline_width"];
const PIN_KEYS = ["size", "fg_color", "bg_color", "border_color", "border_width"];
const TYPE_KEYS = new Map<string, readonly string[]>([
    ["marker_line", ["points", ...LINE_KEYS]],
    ["path", ["points", "lengths", "lower_length", "upper_length", ...LINE_KEYS]],
    ["polygon", ["boundaries", "extruded_height", "color", "opacity"]],
    ["text", ["text", "position", "font_style", "font_weight", "font_size", "font_family", "color",
        "stroke_color", "stroke_line_width", "enable_stroke", "background_color", "enable_background"]],
    ["text_pin", ["text", "position", "font_family", "font_size", ...PIN_KEYS]],
    ["maki_pin", ["maki_id", "position", ...PIN_KEYS]],
    ["image_icon", ["image", "position", "size", "origin"]],
    ["model", ["ref_model", "index", "position", "orientation", "scale"]],
]);

/**
 * 基点の Resource が直接解決した画像と、フォールバックリソースが解決した画像のローダー
 *
 * 同じ URL でも transform (認証情報・ヘッダ・URL の書き換え) が違うことがあるので分ける。
 */
export interface ImageLoaders {
    readonly direct: ImageIconLoader;
    readonly fallback: ImageIconLoader;
}

/** image_icon の画像の解決と読み込みに使う文脈。画像トラックが Entity と同じだけ保持する。 */
export interface ImageContext {
    base: Resource;
    /** image_icon の画像を読み込むローダー。同じ画像を同時に読み込む image_icon どうしで取得を共有する。 */
    images: ImageLoaders;
    /** 画像の使われ方。isCanceled は Scene の読み込みの取り消しやデータセットの項目の削除で真に、isFailureLogSuppressed はローダーが足した Entity をアプリが外している間だけ真になる */
    usage: ImageIconEntity.ImageUsage;
}

export interface EntityContext {
    scene: Scene;
    refs: Entity.ReferenceMap;
    base: Resource;
    warn: LogSink;
    images: ImageLoaders;
    isCanceled: () => boolean;
    /** image_icon を作るときに {@link ImageContext.usage} に渡す */
    imageUsage: ImageIconEntity.ImageUsage;
    /** 警告の feature に使う entity の位置。id の無い entity を区別するために渡す (省略時は id を含む説明) */
    path?: string;
}

/** glTF のシーン名から番号への辞書とシーンの数。ModelContainer の名前辞書は使わない。 */
const modelScenes = new WeakMap<object, { indices: Record<string, number>; count: number }>();

/**
 * 読み込んだ glTF のシーン名を登録する。
 * ModelContainer と同じく、同名のシーンは後のものを使う。
 */
export function registerModelScenes(container: object, scenes: unknown): void {
    const indices = Object.create(null) as Record<string, number>;
    if (Array.isArray(scenes)) {
        scenes.forEach((scene: unknown, index) => {
            const name = typeof scene === "object" && scene !== null ? (scene as { name?: unknown }).name : undefined;
            if (typeof name === "string") indices[name] = index;
        });
    }
    modelScenes.set(container, { indices, count: Array.isArray(scenes) ? scenes.length : 0 });
}

export function entityKeys(type: string): readonly string[] {
    return CLOUD_DATASET_TYPES.includes(type)
        ? [...LOADER_KEYS, "dataset_id", "visibility"]
        : [...LOADER_KEYS, ...BASE_KEYS, ...(TYPE_KEYS.get(type) ?? [])];
}

type Reader<T> = (value: unknown, what: string) => T | undefined;

/** JSON を検査し、公開 setter と add メソッドで初期状態を設定する。 */
export function createEntity(ctx: EntityContext, json: Record<string, unknown>): Entity | null {
    const warning = ctx.warn;
    if (typeof json.type !== "string") {
        warning("entity type must be a string; entity ignored", LogCode.INVALID_VALUE, "entity.type");
        return null;
    }
    const type = json.type;
    const where = type + " entity" + (typeof json.id === "string" ? " (id '" + json.id + "')" : "");
    const at = ctx.path ?? where;
    // 説明文の末尾の where を at に置き換えて feature にする
    const path = (text: string): string => text.endsWith(where) ? text.slice(0, text.length - where.length) + at : text;
    if (!TYPE_KEYS.has(type)) {
        warning("unknown entity type '" + type + "'" + (typeof json.id === "string" ? " (id '" + json.id + "')" : "") + " is ignored", LogCode.INVALID_VALUE, at + ".type");
        return null;
    }
    warnUnknownKeys(json, entityKeys(type), where, warning, at);
    if (ctx.isCanceled()) return null;
    const bad = (what: string, expected: string): undefined => {
        warning(what + " must be " + expected + "; ignored", LogCode.INVALID_VALUE, path(what));
        return undefined;
    };
    const flag: Reader<boolean> = (v, w) => typeof v === "boolean" ? v : bad(w, "a boolean");
    const text: Reader<string> = (v, w) => typeof v === "string" ? v : bad(w, "a string");
    const nonEmptyText: Reader<string> = (v, w) => typeof v === "string" && v.length > 0 ? v : bad(w, "a non-empty string");
    const number: Reader<number> = (v, w) => isFiniteNumber(v) ? v : bad(w, "a finite number");
    const bounded = (min: number, max = Infinity, exclusive = false): Reader<number> =>
        (v, w) => isFiniteNumber(v) && (exclusive ? v > min : v >= min) && v <= max
            ? v : bad(w, exclusive ? "a number > " + min : "a number in [" + min + ", " + max + "]");
    const oneOf = <T extends string>(names: readonly T[]): Reader<T> =>
        (v, w) => typeof v === "string" && names.some(n => n === v) ? v as T : bad(w, "one of " + names.map(n => JSON.stringify(n)).join(", "));
    const vector = (lengths: readonly number[], check: (n: number) => boolean = () => true): Reader<number[]> =>
        (v, w) => Array.isArray(v) && lengths.includes(v.length) && v.every(n => isFiniteNumber(n) && check(n))
            ? v : bad(w, "an array of " + lengths.join(" or ") + " numbers");
    const vec3 = vector([3]);
    const color = vector([3], n => n >= 0 && n <= 1);
    const color34 = vector([3, 4], n => n >= 0 && n <= 1);
    const dash: Reader<number[]> = (v, w) => isValidDash(v)
        ? v as number[] : bad(w, "an array of up to " + MAX_DASH_ELEMENTS + " non-negative numbers whose sum is positive unless empty");
    const points = (minimum: number): Reader<number[]> =>
        (v, w) => Array.isArray(v) && v.length % 3 === 0 && v.length >= minimum * 3 && v.every(isFiniteNumber)
            ? v : bad(w, "a flat array [longitude, latitude, altitude, ...] of " + minimum + " or more points");
    const required = <T>(object: Record<string, unknown>, key: string, read: Reader<T>, label = where): T | undefined => {
        if (object[key] === undefined) {
            warning(label + " requires '" + key + "'; ignored", LogCode.INVALID_VALUE, path(label) + "." + key);
            return undefined;
        }
        return read(object[key], key + " of " + label);
    };
    const set = <T>(key: string, read: Reader<T>, fallback: T | undefined, setter: (v: T) => void): void => {
        const value = json[key] === undefined ? fallback : read(json[key], key + " of " + where) ?? fallback;
        if (value !== undefined) setter(value);
    };
    const position = (): GeoPoint | undefined => {
        const p = required(json, "position", vec3);
        return p && new GeoPoint(p[0], p[1], p[2]);
    };
    const lineStyle = (e: MarkerLineEntity | PathEntity): void => {
        set("line_width", bounded(0), 1, v => e.setLineWidth(v));
        set("color", color, [1, 1, 1], v => e.setColor(new Float64Array(v)));
        set("opacity", bounded(0, 1), 1, v => e.setOpacity(v));
        set("extruded_height", number, 0, v => e.setExtrudedHeight(v));
        set("start_arrow", flag, false, v => { e.setStartArrow( v ); });
        set("end_arrow", flag, false, v => { e.setEndArrow( v ); });
        set("arc_type", oneOf(Object.values(Entity.ArcType)), Entity.ArcType.STRAIGHT, v => e.setArcType(v));
        set("arc_height_ratio", bounded(0), 0, v => e.setArcHeightRatio(v));
        set("dash", dash, [], v => e.setDash(v));
        set("dash_gap_color", color, undefined, v => e.setDashGapColor(new Float64Array(v)));
        set("dash_gap_opacity", bounded(0, 1), 1, v => e.setDashGapOpacity(v));
        set("outline_color", color, undefined, v => e.setOutlineColor(new Float64Array(v)));
        set("outline_width", bounded(0), 0, v => e.setOutlineWidth(v));
    };
    const pinStyle = (e: PinEntity): void => {
        set("size", vector([2], n => n > 0), undefined, v => e.setSize([v[0], v[1]]));
        set("fg_color", color, [1, 1, 1], v => e.setFGColor(new Float64Array(v)));
        set("bg_color", color, [0.35, 0.61, 0.81], v => e.setBGColor(new Float64Array(v)));
        set("border_color", color, undefined, v => e.setBorderColor(new Float64Array(v)));
        set("border_width", bounded(0), 0, v => e.setBorderWidth(v));
    };
    let entity: Entity | null = null;
    try {
        switch (type) {
            case "marker_line":
            case "path": {
                const p = required(json, "points", points(2));
                if (!p) return null;
                if (type === "path") {
                    const lengths = required(json, "lengths", vector([p.length / 3]));
                    if (!lengths) return null;
                    const e = new PathEntity(ctx.scene);
                    e.addPoints(p, lengths);
                    lineStyle(e);
                    set("lower_length", number, 0, v => e.setLowerLength(v));
                    set("upper_length", number, 0, v => e.setUpperLength(v));
                    entity = e;
                } else {
                    const e = new MarkerLineEntity(ctx.scene);
                    e.addPoints(p);
                    lineStyle(e);
                    entity = e;
                }
                break;
            }
            case "polygon": {
                if (!Array.isArray(json.boundaries) || json.boundaries.length === 0) {
                    warning(where + " requires non-empty 'boundaries'; ignored", LogCode.INVALID_VALUE, at + ".boundaries");
                    return null;
                }
                const e = new PolygonEntity(ctx.scene);
                for (const [i, boundary] of json.boundaries.entries()) {
                    const label = "boundaries[" + i + "] of " + where;
                    if (!isPlainObject(boundary)) { warning(label + " must be an object; ignored", LogCode.INVALID_VALUE, path(label)); continue; }
                    warnUnknownKeys(boundary, ["type", "points"], label, warning, path(label));
                    const kind = boundary.type === undefined ? "outer" : oneOf(["outer", "inner"])(boundary.type, "type of " + label) ?? "outer";
                    const p = required(boundary, "points", points(3), label);
                    if (!p) continue;
                    if (kind === "inner") e.addInnerBoundary(p); else e.addOuterBoundary(p);
                }
                if (!e.getBoundaryCount()) { warning(where + " has no valid boundary; ignored", LogCode.INVALID_VALUE, at + ".boundaries"); return null; }
                set("extruded_height", number, 0, v => e.setExtrudedHeight(v));
                set("color", color, [1, 1, 1], v => e.setColor(new Float64Array(v)));
                set("opacity", bounded(0, 1), 1, v => e.setOpacity(v));
                entity = e;
                break;
            }
            case "text": {
                const value = required(json, "text", text);
                const p = position();
                if (value === undefined || !p) return null;
                const e = new TextEntity(ctx.scene);
                set("font_style", oneOf(["normal", "italic", "oblique"] as const), "normal", v => e.setFontStyle(v));
                set("font_weight", oneOf(["normal", "bold"] as const), "normal", v => e.setFontWeight(v));
                set("font_size", bounded(0, Infinity, true), 16, v => e.setFontSize(v));
                set("font_family", text, "sans-serif", v => e.setFontFamily(v));
                set("color", color34, [1, 1, 1], v => e.setColor(v as Vector3 | Vector4));
                set("stroke_color", color34, [0, 0, 0], v => e.setStrokeColor(v as Vector3 | Vector4));
                set("stroke_line_width", bounded(0), 0.48, v => e.setStrokeLineWidth(v));
                set("enable_stroke", flag, false, v => e.setEnableStroke(v));
                set("background_color", color34, [0.3, 0.3, 0.3], v => e.setBackgroundColor(v as Vector3 | Vector4));
                set("enable_background", flag, false, v => e.setEnableBackground(v));
                e.setText(value);
                e.setPosition(p);
                attachTextColorBindings(e);
                entity = e;
                break;
            }
            case "text_pin":
            case "maki_pin": {
                const p = position();
                const value = type === "text_pin"
                    ? (json.text === undefined ? "" : text(json.text, "text of " + where) ?? "")
                    : required(json, "maki_id", text);
                if (!p || value === undefined) return null;
                let e: PinEntity;
                if (type === "text_pin") {
                    const t = new TextPinEntity(ctx.scene);
                    pinStyle(t);
                    set("font_family", text, "sans-serif", v => t.setFontFamily(v));
                    set("font_size", bounded(0, Infinity, true), 20, v => t.setFontSize(v));
                    t.setText(value);
                    e = t;
                } else {
                    const m = new MakiPinEntity(ctx.scene);
                    pinStyle(m);
                    m.setMakiId(value);
                    e = m;
                }
                e.setPosition(p);
                entity = e;
                break;
            }
            case "image_icon": {
                const image = required(json, "image", nonEmptyText);
                const p = position();
                if (image === undefined || !p) return null;
                const e = new ImageIconEntity(ctx.scene);
                set("size", vector([2], n => n > 0), undefined, v => e.setSize([v[0], v[1]]));
                set("origin", vector([2], n => n >= 0 && n <= 1), [0.5, 0.5], v => e.setOrigin([v[0], v[1]]));
                e.setPosition(p);
                const images: ImageContext = { base: ctx.base, images: ctx.images, usage: ctx.imageUsage };
                loadImage(images, e, image);
                attachImageBinding(e, value => loadImage(images, e, value));
                entity = e;
                break;
            }
            case "model": {
                const name = required(json, "ref_model", text);
                const p = position();
                if (name === undefined || !p) return null;
                if (!Object.prototype.hasOwnProperty.call(ctx.refs, name)) { warning("unknown model '" + name + "' of " + where + "; ignored", LogCode.MISSING_REFERENCE, "model '" + name + "'"); return null; }
                let index: number | string | undefined;
                if (json.index !== undefined) {
                    const scenes = modelScenes.get(ctx.refs[name]);
                    if (typeof json.index === "string" && scenes) {
                        // ModelContainer の名前辞書は通常オブジェクトなので、名前は own property で番号に直して渡す。
                        if (Object.prototype.hasOwnProperty.call(scenes.indices, json.index)) index = scenes.indices[json.index];
                        else warning("scene " + describeValue(json.index) + " of " + where + " is not found in model '" + name + "'; using the first scene", LogCode.MISSING_REFERENCE, at + ".index");
                    } else if (typeof json.index === "string" && json.index in Object.prototype) {
                        warning("index '" + json.index + "' of " + where + " is not supported by ModelContainer; using the first scene", LogCode.INVALID_VALUE, at + ".index");
                    } else if (typeof json.index === "number" && Number.isInteger(json.index) && json.index >= 0 && scenes && json.index >= scenes.count) {
                        warning("index " + json.index + " of " + where + " is out of range of the " + scenes.count + " scenes in model '" + name + "'; using the first scene", LogCode.MISSING_REFERENCE, at + ".index");
                    } else if (typeof json.index === "string" || (typeof json.index === "number" && Number.isInteger(json.index) && json.index >= 0)) index = json.index;
                    else bad("index of " + where, "an integer >= 0 or a name");
                }
                // モデルを付ける公開 setter が無いため、参照と初期変換だけコンストラクタへ渡す。
                const e = new ModelEntity(ctx.scene, { refs: ctx.refs, json: {
                    type: "model", ref_model: name, index,
                    transform: { position: [p.longitude, p.latitude, p.altitude], heading: 0, tilt: 0, roll: 0, scale: [1, 1, 1] },
                } });
                set("orientation", vector([3, 4]), [0, 0, 0], v => e.setOrientation(toOrientation(v, warning, at + ".orientation")));
                set("scale", vec3, [1, 1, 1], v => e.setScale([v[0], v[1], v[2]]));
                entity = e;
                break;
            }
        }
        if (entity) {
            const e = entity;
            set("visibility", flag, true, v => e.setVisibility(v));
            set("altitude_mode", oneOf(["absolute", "relative", "clamp"]), "absolute", v => {
                e.setAltitudeMode( v === "relative" ? AltitudeMode.RELATIVE : v === "clamp" ? AltitudeMode.CLAMP : AltitudeMode.ABSOLUTE );
            });
            set("pickable", flag, true, v => e.setPickable(v));
            set("render_type", oneOf(["normal", "bake"]), "normal", v => { e.setRenderType( v === "bake" ? Entity.RenderType.BAKE : Entity.RenderType.NORMAL ); });
            set("bake_target", oneOf(["ground_and_structure", "ground", "structure"]), "ground_and_structure", v => {
                e.setBakeTarget( v === "ground" ? Entity.BakeTarget.GROUND : v === "structure" ? Entity.BakeTarget.STRUCTURE : Entity.BakeTarget.GROUND_AND_STRUCTURE );
            });
        }
        return entity;
    } catch (error) {
        if (ctx.isCanceled()) throw error;
        warning("cannot create " + where + ": " + errorText(error), LogCode.INVALID_VALUE, at);
        return null;
    }
}

/**
 * image_icon の画像を、エンティティを書いたファイルの Resource で解決して読み込む。
 *
 * 解決できない URL (filter で拒否され fallback も無い) も、読み込めなかった画像としてエンティティに渡す。
 * 読み込めなかったことはエンティティがログに出すので、ここでは出さない。
 */
export function loadImage(ctx: ImageContext, entity: ImageIconEntity, image: string): void {
    let source: Resource | Error;
    let loader: ImageIconLoader;
    try {
        const route = ctx.base.safeResolveResourceRoute(image);
        source = route.resource;
        loader = route.fallback ? ctx.images.fallback : ctx.images.direct;
    } catch (error) {
        source = error instanceof Error ? error : new Error(String(error));
        loader = ctx.images.direct;
    }
    entity._setImageResource(source instanceof URLResource ? source.url : image, source, loader, ctx.usage);
}

/** M = Rz(-heading) Rx(-tilt) Ry(-roll) からエンジンの角度を取り出す。 */
export function toOrientation(value: number[], warning: LogSink, feature: string): Orientation {
    if (value.length === 3) return new Orientation(value[0], value[1], value[2]);
    // 最大成分で先に縮め、有限の大きい四元数でも長さの計算をオーバーフローさせない。
    const max = Math.max(...value.map(Math.abs));
    if (!(max > 0)) {
        warning("a quaternion of length 0 has no direction; using [0, 0, 0]", LogCode.INVALID_VALUE, feature);
        return new Orientation();
    }
    const scaled = value.map(v => v / max);
    const length = Math.hypot(...scaled);
    const q = new Float64Array(scaled.map(v => v / length));
    const m = GeoMath.quat_to_matrix(GeoMath.createVector3([1, 1, 1]), q, GeoMath.createMatrix());
    const cosTilt = Math.hypot(m[4], m[5]);
    // sin(tilt) は特異点付近で 1 に丸められるため、cos(tilt) の大きさで heading の求め方を選ぶ。
    const a = cosTilt > 8 * Number.EPSILON ? Math.atan2(-m[4], m[5]) : Math.atan2(m[1], m[0]);
    // Rz(a)^T M = Rx(b) Ry(c) から b と c を求め、a の丸め誤差を吸収して同じ向きを再現する。
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const b = Math.atan2(m[6], ca * m[5] - sa * m[4]);
    const c = Math.atan2(ca * m[8] + sa * m[9], ca * m[0] + sa * m[1]);
    return new Orientation(-a / GeoMath.DEGREE, -b / GeoMath.DEGREE, -c / GeoMath.DEGREE);
}
