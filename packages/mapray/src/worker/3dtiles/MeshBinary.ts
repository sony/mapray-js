import type { PrimitiveMaterialProps } from "../../3dtiles/primitiveMaterial";
import type { CompressedTextureData } from "../../gpu/TextureCompression";


/** テクスチャ画像。ワーカが BC1 / ETC2 に圧縮できたものは圧縮済みで届く */
export type TextureImage = ImageBitmap | CompressedTextureData;


interface MeshBinary {
    vertices: {
        positions: {
            buffer: ArrayBuffer;
        };

        normals?: VertexAttribute;
        vertex_colors?: VertexAttribute;
        texcoords?: VertexAttribute;
        /** TEXCOORD_1。どれかのテクスチャが引くときだけ運ぶ */
        texcoords1?: VertexAttribute;
        feature_ids?: VertexAttribute;
    };

    num_vertices: number;

    /** 変換後の三角形 winding が既定の CCW と逆か */
    front_face_reversed: boolean;

    indices?: {
        buffer: ArrayBuffer;
        byte_offset: number;
        num_indices: number;
        component_type: string;
    };

    /** baseColorTexture の画像 */
    image?: TextureImage;

    /** metallicRoughnessTexture の画像 (B = metallic, G = roughness) */
    metallic_roughness_image?: TextureImage;

    /** normalTexture の画像 (接空間) */
    normal_image?: TextureImage;

    /** occlusionTexture の画像 (R = AO) */
    occlusion_image?: TextureImage;

    /** emissiveTexture の画像 */
    emissive_image?: TextureImage;

    /** glTF マテリアルから抽出した描画用 props */
    material?: PrimitiveMaterialProps;

    draw_mode: string;
}


export interface VertexAttribute {
    buffer: ArrayBuffer;
    byte_stride: number;
    byte_offset: number;
    num_components: number;
    component_type: string;
    /** glTF accessor.normalized。COLOR_0 の ubyte 色で必須 */
    normalized?: boolean;
}

export default MeshBinary;
