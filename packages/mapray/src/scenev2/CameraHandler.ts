/**
 * シーンファイル v2 のカメラの適用
 *
 * `camera` セクションを、アプリが渡したカメラの適用先の既存メソッドで設定する。
 *
 * @module
 */

import { LogCode } from "../MaprayError";
import { type LogSink, warn, warnUnknownKeys, isPlainObject, isPosition, isFiniteNumber } from "./diagnostics";

/** 経度、緯度、高度 */
export interface CameraPosition {
    longitude: number;
    latitude: number;
    height: number;
}

/** カメラの適用先 */
export interface CameraTarget {
    setCameraPosition(position: CameraPosition): void;
    setLookAtPosition(position: CameraPosition): void;
    setCameraParameter(parameter: { fov?: number; near?: number; far?: number }): void;
    /** 片側だけの near / far を適用するには、比較する現在値を返す必要がある。 */
    getCameraParameter?(): { fov?: number; near?: number; far?: number };
}

const CAMERA_KEYS: readonly string[] = ["position", "look_at", "fov", "near", "far"];

/** `camera` セクションを適用する。 */
export function applyCamera(camera: unknown, target: CameraTarget | undefined, warning: LogSink = warn): void {
    if (camera === undefined) return;
    if (!isPlainObject(camera)) {
        warning("camera must be an object", LogCode.INVALID_VALUE, "camera");
        return;
    }
    warnUnknownKeys(camera, CAMERA_KEYS, "camera", warning);
    if (!target) {
        warning("camera section requires SceneLoader.Option.camera (e.g. the StandardUIViewer); ignored", LogCode.MISSING_OPTION, "camera");
        return;
    }

    if (camera.position !== undefined) {
        if (isPosition(camera.position)) target.setCameraPosition(toCameraPosition(camera.position));
        else warning("camera.position must be [lng, lat, alt]; ignored", LogCode.INVALID_VALUE, "camera.position");
    }
    if (camera.look_at !== undefined) {
        if (isPosition(camera.look_at)) target.setLookAtPosition(toCameraPosition(camera.look_at));
        else warning("camera.look_at must be [lng, lat, alt]; ignored", LogCode.INVALID_VALUE, "camera.look_at");
    }

    const parameter: { fov?: number; near?: number; far?: number } = {};
    for (const key of ["fov", "near", "far"] as const) {
        const value = camera[key];
        if (value === undefined) continue;
        if (isFiniteNumber(value) && value > 0 && (key !== "fov" || value < 180)) parameter[key] = value;
        else warning("camera." + key + " must be " + (key === "fov" ? "a number in (0, 180)" : "a positive number") + "; ignored", LogCode.INVALID_VALUE, "camera." + key);
    }
    if (parameter.near !== undefined || parameter.far !== undefined) {
        const current = target.getCameraParameter?.();
        const near = parameter.near ?? current?.near;
        const far = parameter.far ?? current?.far;
        if (!isFiniteNumber(near) || !isFiniteNumber(far) || near <= 0 || far <= 0) {
            warning("camera.near and camera.far require valid current values when only one is specified; near and far ignored", LogCode.INVALID_VALUE, "camera.near");
            delete parameter.near;
            delete parameter.far;
        } else if (!(near < far)) {
            warning("camera.near must be less than camera.far; near and far ignored", LogCode.INVALID_VALUE, "camera.near");
            delete parameter.near;
            delete parameter.far;
        }
    }
    if (Object.keys(parameter).length > 0) target.setCameraParameter(parameter);
}

function toCameraPosition(position: [number, number, number]): CameraPosition {
    return { longitude: position[0], latitude: position[1], height: position[2] };
}
