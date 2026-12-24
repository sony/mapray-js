import type { AtmosphereLightingMode } from "../AtmosphereLighting";
import type { Matrix, Vector3 } from "../GeoMath";
import type Mesh from "../Mesh";
import type Tiles3DProvider from "./Tiles3DProvider";
import type Tiles3DNodeContent from "./Tiles3DNodeContent";
import type { MaprayError } from "../MaprayError";
import type TextureCompression from "../gpu/TextureCompression";


/**
 * 読み込みの協力クラス (TileTree / ImplicitTileTree / Tiles3DNode / RequestManager / MeshLoader) がシーンから読む値と、失敗のログの出力先。
 * 実装は Tiles3DScene。
 */
export interface Tiles3DLoadContext {

    /** タイル・外部 tileset・subtree・schema・glTF 外部リソースの取得元 */
    readonly provider: Tiles3DProvider;

    /** content 1 ファイルのサイズ上限 (バイト) */
    readonly max_content_bytes: number;

    /** タイルのテクスチャの 1 辺の上限 (Pixels)。0 はアプリ側の上限なし (GPU の MAX_TEXTURE_SIZE は常に効く) */
    readonly max_texture_size: number;

    /** テクスチャを GPU 圧縮形式でワーカに作らせるか */
    readonly texture_compression: boolean;

    /** この圧縮の種類だけを試す (テスト用)。GPU が対応しなければ非圧縮。undefined なら TileMeshBuilder が GPU の対応から選ぶ */
    readonly texture_compression_format: TextureCompression | undefined;

    /** 直近の endFrame で見たカメラ位置 (GOCS)。GPU 転送の順序に使う */
    readonly camera_position: Vector3;

    /** タイル中心のローカル上方向へのオフセット (m) */
    readonly vertical_offset: number;

    /** Gaussian splat のタイルで評価する SH の次数。設定値が使えなければ警告のログを出し、代わりの値を返す */
    splatShDegreeToDraw(): number;

    /** Gaussian splat のタイルの大気ライティングモード (設定値) */
    readonly atmosphere_lighting_mode: AtmosphereLightingMode;

    /** Gaussian splat のタイルを読むときの SH の次数の上限。設定値が使えなければ警告のログを出し、代わりの値を返す */
    splatMaxShDegreeToLoad(): number;

    /**
     * 座標オフセット行列
     *
     * @param dst  結果を格納するバッファ
     * @returns dst
     */
    getSceneTransform( dst: Matrix ): Matrix;

    /** 失敗をログに出す ({@link Viewer.addEventListenerForLog})。この tileset が対象になる */
    log( error: MaprayError ): void;

    /** シーンが破棄済みか */
    isCanceled(): boolean;

}


/**
 * 読み込みの協力クラスが結果をシーンへ返す受け口 (常駐量・テクスチャ寸法・tileset_info・メッシュの出入り・feature-state の掃除)。
 * 実装は Tiles3DScene。
 */
export interface Tiles3DLoadSink {

    /** 常駐バイト数の増減 (バイト) */
    addCacheBytes( delta: number ): void;

    /** ワーカから受け取ったテクスチャの寸法 (Pixels) */
    addTextureSizeInfo( info: readonly Tiles3DLoadSink.TextureSize[] ): void;

    /** root tileset.json を読み終えた時点の tileset_info */
    initTilesetInfo( version: string, extensions_used: readonly string[], extensions_required: readonly string[],
                     unsupported: readonly MaprayError[] ): void;

    /** 外部 tileset を読むたびに tileset_info へ合算する分 */
    mergeExternalTilesetInfo( extensions_used: readonly string[], extensions_required: readonly string[],
                              unsupported: readonly MaprayError[] ): void;

    /** 読み込んだメッシュ。meshLoaded を発火してから登録する */
    addLoadMesh( meshes: Mesh[], metadata?: object ): void;

    /** 破棄する前のメッシュ。meshUnloaded を発火してから登録を外す */
    removeLoadMesh( meshes: Mesh[] ): void;

    /** ノードキャッシュから外された content */
    pruneFeatureStates( content: Tiles3DNodeContent ): void;

    /** 読み込んだ content の中身の種類 */
    noteLoadedContent( kind: "mesh" | "splat" ): void;

}


export namespace Tiles3DLoadSink {


/** テクスチャ 1 枚の元の寸法と、ワーカが作った寸法 (Pixels) */
export interface TextureSize {

    source_width: number;

    source_height: number;

    width: number;

    height: number;

}


} // namespace Tiles3DLoadSink


/** 読み込みの協力クラスが受け取るシーン */
export type Tiles3DLoadScene = Tiles3DLoadContext & Tiles3DLoadSink;
