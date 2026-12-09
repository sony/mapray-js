/**
 * シーンファイル v2 のスキーマ型定義とバージョン判定
 *
 * @module
 */

import { MaprayError, LogCode, describeValue } from "../MaprayError";
import type SceneDataset from "./SceneDataset";

/** このローダーが読めるバージョン番号 */
export const SUPPORTED_VERSIONS: readonly string[] = ["2.0"];

/** シーンファイルのフォーマットバージョン */
export type SceneVersion = 1 | 2;

/**
 * シーンファイルのバージョンを判定する。
 *
 * `mapray_scene` が無ければ v1、`"2.0"` なら v2 とする。それ以外は例外を投げる。
 */
export function detectSceneVersion(json: unknown): SceneVersion {
    if (typeof json !== "object" || json === null || Array.isArray(json)) return 1;
    const version = (json as { mapray_scene?: unknown }).mapray_scene;
    if (version === undefined) return 1;
    checkVersion("mapray_scene", version);
    return 2;
}

function checkVersion(key: string, version: unknown): void {
    if (typeof version === "string" && SUPPORTED_VERSIONS.includes(version)) return;
    throw new MaprayError(LogCode.UNSUPPORTED_FEATURE, "unsupported " + key + " version: " + describeValue(version), { feature: key });
}

/** データファイルの形と版を検査する。不正なら例外を投げる。 */
export function checkDataVersion(json: unknown): void {
    if (typeof json !== "object" || json === null || Array.isArray(json)) {
        throw new MaprayError(LogCode.PARSE_ERROR, "data file must be an object");
    }
    const version = Object.prototype.hasOwnProperty.call(json, "mapray_data")
        ? (json as { mapray_data?: unknown }).mapray_data : undefined;
    checkVersion("mapray_data", version);
}

/** Scene ファイル v2 とデータファイルの JSON の型 */
export namespace SceneV2 {
    /** シーンファイルの最上位 */
    export interface SceneJson {
        mapray_scene: string;
        meta?: MetaJson;
        viewer?: ViewerJson;
        environment?: EnvironmentJson;
        camera?: CameraJson;
        sources?: Record<string, SourceJson>;
        terrain?: { layers: TerrainLayerJson[] };
        imagery?: { base?: { source: string }; layers?: ImageryLayerJson[] };
        data?: DatasetJson[];
    }

    /** パケット。公開の型は SceneDataset.Packet。 */
    export type PacketJson = SceneDataset.Packet;

    /** Scene ファイルの data の要素 */
    export interface DatasetJson {
        id: string;
        url?: string;
        packets?: PacketJson[];
        visibility?: boolean;
    }

    /** 表示や読み込みに影響しないメタ情報 */
    export interface MetaJson {
        name?: string;
        description?: string;
    }

    export interface ViewerJson {
        render_mode?: "surface" | "wireframe";
        visibility?: {
            ground?: boolean;
            entity?: boolean;
            b3d_scene?: boolean;
            point_cloud?: boolean;
        };
    }

    export interface EnvironmentJson {
        lighting?: "camera" | "date" | "fixed";
        atmosphere?: { visibility?: boolean };
        sun?: { visibility?: boolean; subsolar_point?: [number, number] };
        moon?: { visibility?: boolean; sublunar_point?: [number, number] };
        star?: { visibility?: boolean };
    }

    export interface CameraJson {
        position?: [number, number, number];
        look_at?: [number, number, number];
        fov?: number;
        near?: number;
        far?: number;
    }

    export type SourceJson = ImageTilesSourceJson | ImageDatasetSourceJson | DemTilesSourceJson;
    export interface TileSourceJson {
        url: string;
        headers?: Record<string, string>;
        credentials?: "omit" | "same-origin" | "include";
        attributions?: import("../Attribution").Attribution.Json[];
    }
    export interface ImageTilesSourceJson extends TileSourceJson {
        type: "image-tiles";
        format?: string;
        min_level?: number;
        max_level?: number;
        size?: number;
        coord_order?: "zxy" | "zyx" | "xyz";
    }
    export interface DemTilesSourceJson extends TileSourceJson {
        type: "dem-tiles";
    }
    export interface ImageDatasetSourceJson {
        type: "image-dataset";
        dataset_id: string;
    }
    export interface AvailabilityJson {
        start?: string;
        end?: string;
    }
    export type TerrainLayerJson = TerrainLayerBaseJson & (
        { type: "flat" } | { type: "standard"; source?: string } | { type: "dataset"; dataset_id: string }
    );
    export interface TerrainLayerBaseJson {
        id?: string;
        availability?: AvailabilityJson;
    }
    export interface ImageryLayerJson {
        id?: string;
        source: string;
        opacity?: number;
        visibility?: boolean;
        availability?: AvailabilityJson;
    }
}
