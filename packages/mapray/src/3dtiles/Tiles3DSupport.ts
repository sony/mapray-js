/** 3D Tiles が対応する拡張・形式の許可リスト。読み取りを実装したものだけを載せる。未実装のものを載せると、未対応の警告が出ない。 */


export type MeshFileType = "glb" | "gltf" | "b3dm" | "i3dm" | "pnts" | "cmpt";

export type ContentFileType = MeshFileType | "json";


/** tileset.json `extensionsRequired` の許可リスト */
export const TILESET_EXTENSIONS_SUPPORTED: readonly string[] = Object.freeze( [
    "3DTILES_content_gltf",
] );


/** `extensionsRequired` のうち {@link TILESET_EXTENSIONS_SUPPORTED} に無いもの */
export function findUnsupportedTilesetExtensions( extensions_required: readonly string[] | undefined ): string[]
{
    return ( extensions_required ?? [] ).filter( ext => !TILESET_EXTENSIONS_SUPPORTED.includes( ext ) );
}


/** glTF (glb / .gltf / b3dm 内) の `extensionsRequired` / `extensionsUsed` 許可リスト */
export const GLTF_EXTENSIONS_SUPPORTED: readonly string[] = Object.freeze( [
    "KHR_draco_mesh_compression",
    "KHR_materials_unlit",
    "EXT_texture_webp",
    "KHR_texture_transform",
    "KHR_mesh_quantization",
    "CESIUM_RTC",
    "EXT_mesh_features",
    "EXT_structural_metadata",
] );


/** tile content の形式の許可リスト ("json" は外部 tileset) */
export const CONTENT_FORMATS_SUPPORTED: readonly ContentFileType[] = Object.freeze( [
    "json", "glb", "gltf", "b3dm",
] );


/** メッシュ content (tile の実体) として対応する形式。{@link CONTENT_FORMATS_SUPPORTED} の "json" を除いた部分集合 */
export const MESH_FORMATS_SUPPORTED: readonly MeshFileType[] =
    Object.freeze( CONTENT_FORMATS_SUPPORTED.filter( ( f ): f is MeshFileType => f !== "json" ) );


/**
 * glTF 1 本の accessor.count の合計の上限 (gltf/Context の `max_accessor_count`)。宣言された件数が極端な glTF をデコード前に弾く。
 * 公開 PLATEAU で確認した最大は 1870 万 (仙台市 橋梁 LOD3 のルートタイル、120 MB)。Draco 展開後の数も含める。
 */
export const MAX_GLTF_ACCESSOR_COUNT: number = 1 << 25;
