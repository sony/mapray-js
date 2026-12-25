/**
 * Scene ファイル v2 の動かせるパラメータと結合点
 * @module
 */
import type Entity from "../Entity";
import type Updater from "../animation/Updater";
import type Curve from "../animation/Curve";
import Type from "../animation/Type";
import EasyBindingBlock from "../animation/EasyBindingBlock";
import BindingBlock from "../animation/BindingBlock";
import type TextEntity from "../TextEntity";
import type ImageIconEntity from "../ImageIconEntity";
import type { Vector3, Vector4 } from "../GeoMath";
import type { TargetRef } from "./target_ref";
import type { KeyValues } from "./curve_factory";
import { LogCode } from "../MaprayError";
import type { LogSink } from "./diagnostics";

export interface ValueRange {
    test: (value: number | string) => boolean;
    text: string;
}

export interface AnimatableParameter {
    binding?: string;
    types: readonly string[];
    loader?: boolean;
    range?: ValueRange;
}

const UNIT: ValueRange = { test: x => typeof x === "number" && x >= 0 && x <= 1, text: "in [0, 1]" };
const NON_NEGATIVE: ValueRange = { test: x => typeof x === "number" && x >= 0, text: ">= 0" };
const POSITIVE: ValueRange = { test: x => typeof x === "number" && x > 0, text: "> 0" };
const NON_EMPTY_STRING: ValueRange = { test: x => typeof x === "string" && x.length > 0, text: "a non-empty string" };
const oneOf = (names: readonly string[]): ValueRange => ({
    test: x => typeof x === "string" && names.includes(x),
    text: "one of " + names.map(n => JSON.stringify(n)).join(", "),
});
const COLOR: AnimatableParameter = { types: ["vector3"], range: UNIT };
const OPACITY: AnimatableParameter = { types: ["number"], range: UNIT };
const NUMBER: AnimatableParameter = { types: ["number"] };
const LINE_WIDTH: AnimatableParameter = { binding: "width", types: ["number"], range: NON_NEGATIVE };
const OUTLINE_WIDTH: AnimatableParameter = { types: ["number"], range: NON_NEGATIVE };
const POSITION: AnimatableParameter = { types: ["vector3"] };
const TEXT_COLOR: AnimatableParameter = { types: ["vector3", "vector4"], loader: true, range: UNIT };
const SIZE: AnimatableParameter = { types: ["vector2"], range: POSITIVE };
const STRING: AnimatableParameter = { types: ["string"] };

/** 仕様 9 章の表。範囲は静的な値と同じで、既定値は生成時の値を維持する。 */
export const ANIMATABLE_PARAMETERS: Readonly<Record<string, Readonly<Record<string, AnimatableParameter>>>> = {
    model: {
        position: { types: ["vector3"] },
        orientation: { types: ["vector3", "vector4"] },
        scale: { types: ["vector3"] },
    },
    marker_line: {
        color: COLOR, opacity: OPACITY, line_width: LINE_WIDTH,
        dash_gap_color: COLOR, dash_gap_opacity: OPACITY, outline_color: COLOR, outline_width: OUTLINE_WIDTH,
    },
    path: {
        color: COLOR, opacity: OPACITY, line_width: LINE_WIDTH, lower_length: NUMBER, upper_length: NUMBER,
        dash_gap_color: COLOR, dash_gap_opacity: OPACITY, outline_color: COLOR, outline_width: OUTLINE_WIDTH,
    },
    polygon: { color: COLOR, opacity: OPACITY, extruded_height: { binding: "height", types: ["number"] } },
    text: {
        position: POSITION, color: TEXT_COLOR,
        text: STRING,
        font_size: { types: ["number"], range: POSITIVE },
        font_style: { types: ["string"], range: oneOf(["normal", "italic", "oblique"]) },
        font_weight: { types: ["string"], range: oneOf(["normal", "bold"]) },
        stroke_color: TEXT_COLOR,
        stroke_line_width: { binding: "stroke_width", types: ["number"], range: NON_NEGATIVE },
        background_color: TEXT_COLOR,
    },
    text_pin: { position: POSITION, text: STRING, fg_color: COLOR, bg_color: COLOR, size: SIZE },
    maki_pin: { position: POSITION, maki_id: STRING, fg_color: COLOR, bg_color: COLOR, size: SIZE },
    image_icon: { position: POSITION, image: { types: ["string"], loader: true, range: NON_EMPTY_STRING }, size: SIZE },
};

export const ANIMATABLE_NAMES: ReadonlySet<string> =
    new Set(Object.values(ANIMATABLE_PARAMETERS).flatMap(params => Object.keys(params)));

export function animatableParameter(type: string, pointer: readonly string[]): AnimatableParameter | undefined {
    if (typeof type !== "string" || pointer.length !== 1 || typeof pointer[0] !== "string"
        || !Object.prototype.hasOwnProperty.call(ANIMATABLE_PARAMETERS, type)) return undefined;
    const params = ANIMATABLE_PARAMETERS[type];
    return Object.prototype.hasOwnProperty.call(params, pointer[0]) ? params[pointer[0]] : undefined;
}

/** 型が合う値について、範囲外のキーフレーム番号を返す。 */
export function outOfRangeKeys(parameter: AnimatableParameter | undefined, kv: KeyValues): number[] {
    const result: number[] = [];
    if (!parameter?.range || !parameter.types.some(name => Type.find(name) === kv.type)) return result;
    for (let i = 0; i < kv.values.length / kv.dimension; ++i) {
        for (let j = 0; j < kv.dimension; ++j) {
            if (!parameter.range.test(kv.values[i * kv.dimension + j])) {
                result.push(i);
                break;
            }
        }
    }
    return result;
}

export interface AnimatableEntity {
    entity: Entity;
    type: string;
}

export interface BindingSlot {
    key: string;
    accepts(curve: Curve): boolean;
    typeText: string;
    bind(updater: Updater, curve: Curve): void;
    unbind(): void;
}

export function resolveEntitySlot(
    target: AnimatableEntity | null, ref: TargetRef, refString: string, warning: LogSink,
): BindingSlot | null {
    const skip = (message: string, code: LogCode = LogCode.INVALID_VALUE): null => {
        warning(message + " (target '" + refString + "'); track skipped", code, "track '" + refString + "'");
        return null;
    };
    if (ref.target.startsWith("@")) return skip("unsupported target", LogCode.UNSUPPORTED_FEATURE);
    if (ref.target.includes("/")) return skip("dataset entity ids are not supported", LogCode.UNSUPPORTED_FEATURE);
    if (!target) return skip("entity not found", LogCode.MISSING_REFERENCE);
    if (typeof target.type !== "string") return skip("entity type must be a string");
    if (!ref.pointer.every(segment => typeof segment === "string")) return skip("target pointer segments must be strings");
    const parameter = animatableParameter(target.type, ref.pointer);
    if (!parameter) return skip("'" + ref.pointer.join("/") + "' of " + target.type + " is not animatable");
    const property = ref.pointer[0];
    const animation: unknown = target.entity.animation;
    const block = parameter.loader ? loaderBindingBlock(target.entity)
        : animation instanceof BindingBlock ? animation : undefined;
    if (!block) return skip("'" + property + "' of " + target.type + " cannot be animated");
    const binding = parameter.binding ?? property;
    const accepts = (curve: Curve): boolean => parameter.types.some(name => curve.isTypeSupported(Type.find(name)));
    return {
        key: ref.target + "#/" + property,
        accepts,
        typeText: parameter.types.join(" or "),
        bind(updater: Updater, curve: Curve): void {
            // 型違いの曲線は、既存の結合を解除する前に拒否する。
            if (!accepts(curve)) throw new Error("'" + property + "' of " + target.type + " takes " + parameter.types.join(" or ") + " values");
            block.bind(binding, updater, curve);
        },
        unbind(): void { block.unbind(binding); },
    };
}

const loaderBlocks = new WeakMap<Entity, EasyBindingBlock>();

export function loaderBindingBlock(entity: Entity): EasyBindingBlock | undefined {
    return loaderBlocks.get(entity);
}

/** loader 用の EasyBindingBlock を作る。entity.animation が unbindAllRecursively() されると、この block も unbind される。 */
function createLoaderBlock(entity: Entity): EasyBindingBlock {
    const block = new EasyBindingBlock();
    const animation: unknown = entity.animation;
    if (animation instanceof EasyBindingBlock) {
        animation.addDescendantUnbinder(() => block.unbindAllRecursively());
    }
    loaderBlocks.set(entity, block);
    return block;
}

/**
 * image_icon の image を bind できるようにする。
 *
 * エンティティの image の binding は setImage() でページを基点に URL を解決するので、使わない。
 * 値はエンティティを書いたファイルを基点に解決して load に渡す。
 */
export function attachImageBinding(entity: ImageIconEntity, load: (value: string) => void): void {
    createLoaderBlock(entity).addEntry("image", [Type.find("string")], null, load);
}

/** text の color / stroke_color / background_color を、vector3 と vector4 のどちらの curve でも bind できるようにする。 */
export function attachTextColorBindings(entity: TextEntity): void {
    const block = createLoaderBlock(entity);
    const vector3 = Type.find("vector3");
    const vector4 = Type.find("vector4");
    const colorEntry = (id: string, setter: (value: Vector3 | Vector4) => void): void => {
        block.addEntry(id, [vector4, vector3],
            curve => curve.isTypeSupported(vector4) ? vector4 : curve.isTypeSupported(vector3) ? vector3 : null,
            setter);
    };
    colorEntry("color", v => entity.setColor(v));
    colorEntry("stroke_color", v => entity.setStrokeColor(v));
    colorEntry("background_color", v => entity.setBackgroundColor(v));
}
