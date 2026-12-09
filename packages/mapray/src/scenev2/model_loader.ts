/**
 * Scene ファイル v2 の glTF モデル読み込み
 * @module
 */
import type Scene from "../Scene";
import ModelContainer from "../ModelContainer";
import GltfTool from "../gltf/Tool";
import Resource from "../Resource";
import { MaprayError, LogCode, describeValue } from "../MaprayError";
import { MeshoptDecoder } from "../wasm/meshopt_decoder.js";
import Ktx2Transcoder from "../gltf/Ktx2Transcoder";
import { createGltfLogger, loadGltfBody } from "../GltfBody";
import GeoMath, { type Matrix } from "../GeoMath";
import { type LogSink, COMMENT_KEY, NAME_TEXT, errorText, isFiniteNumber, isPlainObject, isValidName, warnUnknownKeys } from "./diagnostics";
import { registerModelScenes, toOrientation } from "./entity_factory";

/** 取得できないモデルを警告し、ほかのモデルの読み込みを続ける。 */
export async function loadModels(scene: Scene, base: Resource, models: unknown, where: string,
    warning: LogSink, checkCancel: () => void, isCanceled: () => boolean = () => false): Promise<Map<string, ModelContainer>> {
    const result = new Map<string, ModelContainer>();
    if (models === undefined) return result;
    if (!isPlainObject(models)) { warning(where + " must be an object; ignored", LogCode.INVALID_VALUE, where); return result; }
    for (const name of Object.keys(models)) {
        checkCancel();
        if (name === COMMENT_KEY) continue;
        if (!isValidName(name)) { warning("model name in " + where + " must be " + NAME_TEXT + "; ignored", LogCode.INVALID_VALUE, where + " model " + describeValue(name)); continue; }
        const model = models[name];
        if (!isPlainObject(model) || typeof model.url !== "string") {
            warning("invalid model definition '" + name + "' in " + where + " is ignored", LogCode.INVALID_VALUE, where + "." + name);
            continue;
        }
        const label = "model '" + name + "' in " + where;
        warnUnknownKeys(model, ["url", "offset_transform"], label, warning);
        checkCancel();
        let container: ModelContainer;
        let fetching = true;
        try {
            const resource = base.safeResolveResource(model.url);
            const body = await loadGltfBody(resource);
            fetching = false;
            checkCancel();
            if (!(body instanceof ArrayBuffer) && !isPlainObject(body)) throw new Error("glTF must be an object");
            // JS モジュールの型宣言は基点のキーを誤記しているため、実際のキーを持つ変数で渡す。
            const options = {
                base_resource: resource,
                binary_type: Resource.Type.BINARY,
                image_type: Resource.Type.BINARY,   // HTMLImageElement 経由だと埋め込みのガンマ・ICC が掛かるので、バイト列で受けて Context で復号する
                meshopt_decoder: MeshoptDecoder,
                ktx2_transcoder: Ktx2Transcoder.of(scene.glenv),
                supported_extensions: ModelContainer.getSupportedExtensions_glTF(),
                decode_buffer_view_image: true,
                log: createGltfLogger(scene, resource, undefined, isCanceled),
            };
            const content: unknown = await GltfTool.load(body, options);
            checkCancel();
            if (!isPlainObject(content)) throw new Error("glTF content must be an object");
            container = new ModelContainer(scene, content);
            registerModelScenes(container, content.scenes);
        } catch (error) {
            checkCancel();
            const code = error instanceof MaprayError ? error.code
                : fetching && !(error instanceof SyntaxError) ? LogCode.FETCH_ERROR : LogCode.PARSE_ERROR;
            warning("cannot load " + label + ": " + errorText(error) + "; ignored", code, where + "." + name);
            continue;
        }
        if (model.offset_transform !== undefined) {
            if (isPlainObject(model.offset_transform)) {
                container.setOffsetTransform(parseOffsetTransform(model.offset_transform, "offset_transform of " + label, warning));
            } else warning("offset_transform of " + label + " must be an object; ignored", LogCode.INVALID_VALUE, where + "." + name + ".offset_transform");
        }
        checkCancel();
        result.set(name, container);
    }
    return result;
}

/** 頂点には scale、orientation、translate の順で変換を掛ける。 */
export function parseOffsetTransform(json: Record<string, unknown>, where: string, warning: LogSink): Matrix {
    warnUnknownKeys(json, ["translate", "orientation", "scale"], where, warning);
    const vector = (key: string, lengths: number[], fallback: number[]): number[] => {
        const value = json[key];
        if (value === undefined) return fallback;
        if (Array.isArray(value) && lengths.includes(value.length) && value.every(isFiniteNumber)) return value;
        warning(key + " of " + where + " must be an array of " + lengths.join(" or ") + " numbers; ignored", LogCode.INVALID_VALUE, where + "." + key);
        return fallback;
    };
    const translate = vector("translate", [3], [0, 0, 0]);
    const orientation = toOrientation(vector("orientation", [3, 4], [0, 0, 0]), warning, where + ".orientation");
    const scale = new Float64Array(vector("scale", [3], [1, 1, 1]));
    const matrix = orientation.getTransformMatrix(scale, GeoMath.createMatrix());
    matrix[12] = translate[0];
    matrix[13] = translate[1];
    matrix[14] = translate[2];
    return matrix;
}
