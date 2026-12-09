import * as Texture from "./Texture";
import * as GeoMath from "./GeoMath";

export interface ModelData
{
    data_info: ModelData.DataInfo;

    /**
     * 拡張機能
     */
    extensions: object;

    /**
     * シーン情報
     */
    scenes: ModelData.Scene[];

    /**
     * デフォルトのシーンインデックス
     */
    default_scene_index: number;
}

export namespace ModelData
{
    export interface DataInfo
    {
        copyright?: string;
    }

    export interface Scene
    {
        /**
         * シーン名
         */
        name: string;

        /**
         * ルートノード
         */
        root_nodes: Node[];
    }

    export interface Node
    {
        /**
         * 子ノード
         */
        children?: Node[];

        /**
         * 座標変換行列
         */
        transform?: GeoMath.Matrix;

        /**
         * メッシュ情報
         */
        meshes: Mesh[];
    }

    export interface Mesh
    {
        /**
         * プリミティブ情報
         */
        primitives: Primitive[];
    }

    export interface Primitive
    {
        /**
         * 頂点属性
         */
        attributes: Attribute[];

        /**
         * インデックス
         */
        indices?: Buffer;

        /**
         * 描画モード
         */
        draw_mode: string;

        /**
         * 頂点数
         */
        num_vertices: number;

        /**
         * インデックス数
         */
        num_indices: number;

        /**
         * マテリアル情報 (glTF の primitive が material を持たなければ undefined)
         */
        material?: ModelData.PBRMaterial;
    }

    export interface Attribute
    {
        /**
         * 頂点属性名
         */
        id: string;

        /**
         * 頂点バッファ
         */
        buffer: Buffer;

        /**
         * 要素数
         */
        element_count: number;

        /**
         * 正規化済みフラグ
         */
        normalized?: boolean;

        /**
         * 最小値
         */
        min?: GeoMath.Vector3;

        /**
         * 最大値
         */
        max?: GeoMath.Vector3;
    }

    export interface Buffer
    {
        /**
         * バイナリ
         */
        binary: ArrayBuffer;

        /**
         * バイナリの開始位置オフセット
         */
        byte_offset: number;

        /**
         * 要素一つのバイト数
         */
        byte_stride: number;

        /**
         * コンポーネントのタイプ
         */
        component_type: string;

        /**
         * 一要素のコンポーネント数
         */
        num_components: number;
    }

    export interface TextureBuffer
    {
        /**
         * バイナリ
         */
        binary: ArrayBuffer;

        /**
         * バイナリの開始位置オフセット
         */
        byte_offset: number;

        /**
         * バイナリサイズ
         */
        byte_length: number;

        /**
         * mimeタイプ
         */
        mime_type: string;
    }

    export interface Sampler
    {
        /**
         * mag フィルター
         */
        mag_filter?: number;

        /**
         * min フィルター
         */
        min_filter?: number;

        /**
         * S(U) ラッピングモード
         */
        wrap_s: number;

        /**
         * T(V) ラッピングモード
         */
        wrap_t: number;

        /**
         * Y座標反転フラグ
         */
        flip_y: boolean;
    }

    export enum TextureType
    {
        UNKNOWN,
        NORMAL,
        OCCLUSION,
    }

    /**
     * KHR_texture_transform の値。省略された項目は拡張の既定値で埋まる
     */
    export interface TextureTransform
    {
        offset: [number, number];

        /**
         * (Radians)
         */
        rotation: number;

        scale: [number, number];

        /**
         * 拡張が指定した TEXCOORD セット。拡張に無ければ textureInfo.texCoord
         */
        texcoord_index: number;
    }

    export interface Texture
    {
        /**
         * テクスチャタイプ
         */
        type: TextureType;

        /**
         * Image
         */
        source: Texture.SourceImage | TextureBuffer;

        /**
         * 使用するUVのインデックス
         */
        texcoord_index: number;

        /**
         * サンプラー
         */
        sampler: Sampler;

        /**
         * プロパティ
         */
        properties: object;

        /**
         * KHR_texture_transform (textureInfo に拡張が無ければ持たない)
         */
        texture_transform?: TextureTransform;
    }

    export enum MaterialType
    {
        PBR,
    }

    /**
     * glTF の material。glTF に無い項目は glTF 2.0 の既定値で埋まる (値の検証はしない)
     */
    export interface Material
    {
        /**
         * マテリアルタイプ
         */
        type: MaterialType;

        /**
         * アルファモード
         */
        alpha_mode: string;

        /**
         * アルファクリッピングの閾値
         */
        alpha_cutoff: number;

        /**
         * 裏面描画フラグ
         */
        double_sided: boolean;

        /**
         * KHR_materials_unlit を持つか
         */
        unlit: boolean;
    }

    export interface PBRMaterial extends Material
    {
        /**
         * ベースカラー
         */
        base_color: GeoMath.Vector4;

        /**
         * メタリック
         */
        metallic: number;

        /**
         * ラフネス
         */
        roughness: number;

        /**
         * エミッシブ
         */
        emissive: GeoMath.Vector3;

        /**
         * metallic / roughness / emissive のいずれかが glTF の既定値と異なる値で宣言されているか
         */
        pbr_factors_declared: boolean;

        /**
         * ベースカラーテクスチャ
         */
        base_color_texture?: ModelData.Texture;

        /**
         * メタリック・ラフネスのテクスチャ
         */
        metallic_roughness_texture?: ModelData.Texture;

        /**
         * エミッシブテクスチャ
         */
        emissive_texture?: ModelData.Texture;

        /**
         * ノーマルテクスチャ
         */
        normal_texture?: ModelData.Texture;

        /**
         * オクルージョンテクスチャ
         */
        occlusion_texture?: ModelData.Texture;
    }
}
