import MeshBinary from "../worker/3dtiles/MeshBinary";
import Mesh from "../Mesh";
import MeshBuffer from "../MeshBuffer";
import GLEnv from "../GLEnv";
import Texture from "../Texture";
import SamplerState from "../gpu/SamplerState";
import { gltfSamplerState, type GltfSamplerValues } from "../gltf/gltfSamplerState";
import GeoMath from "../GeoMath";
import type { Tiles3DLoadContext } from "./Tiles3DLoadContext";
import { MaprayError, LogCode, LogSource, logOnce } from "../MaprayError";
import type { TextureImage } from "../worker/3dtiles/MeshBinary";
import Device from "../gpu/Device";
import type TextureCompression from "../gpu/TextureCompression";
import Tiles3DNodeContent from "./Tiles3DNodeContent";
import Tiles3DPipeline from "./Tiles3DPipeline";
import { tightenIndexBuffer } from "./sliceIndexAccessor";
import { meshAttributeOptions } from "./packVertexAttribute";
import { componentTypeByteSize } from "../MeshComponentType";
import { extractPrimitiveMaterial, textureUvSet, PbrShaderBit, PBR_MAP_BIT_MASK, PrimitiveMaterialMaps, PrimitiveTextureProps } from "./primitiveMaterial";
import { maxStyleFeatureCount } from "./style/StyleTexture";


/**
 * ワーカが解析したタイルのメッシュから Mesh / Texture を作る。テクスチャは content 内で共有し、
 * 不要になった作りかけの GPU 資源を破棄する。ワーカに頼む圧縮形式と 1 タイルの feature 数の上限も GPU から決める。
 * @internal
 */
class TileMeshBuilder {

    private _glenv: GLEnv;

    constructor( glenv: GLEnv )
    {
        this._glenv = glenv;
    }


    /**
     * ワーカが解析した primitive 1 個から Mesh とテクスチャを作る
     *
     * @param texture_cache  content 内でテクスチャを共有するキャッシュ。作ったテクスチャもここへ入る
     * @param scene  feature 数の上限超過と、TEXCOORD_2 以降を指すテクスチャの通知先
     */
    createMesh( content: Tiles3DNodeContent, binary: MeshBinary,
                texture_cache: TileMeshBuilder.TextureCache, scene?: TileMeshBuilder.Scene ): Tiles3DNodeContent.TileMeshData
    {
        const mesh_init = new Mesh.Initializer( binary.draw_mode as Mesh.DrawMode, binary.num_vertices );

        const mesh_buffers: MeshBuffer[] = [];

        // 頂点インデックス (GLB チャンク全体を GPU に載せないよう密バッファへ)
        let indices = binary.indices;
        if ( indices ) {
            indices = tightenIndexBuffer( indices );
            binary.indices = indices;
            const buffer = new MeshBuffer( this._glenv, indices.buffer, { target: MeshBuffer.Target.INDEX } );
            mesh_buffers.push( buffer );
            mesh_init.addIndex(
                buffer, indices.num_indices,
                indices.component_type as Mesh.ComponentType,
                { byte_offset: indices.byte_offset, source: indices.buffer },
            );
        }

        const addAttribute = ( name: string, buffer: ArrayBuffer, num_components: number, component_type: string,
                               options?: { byte_stride: number, byte_offset: number, normalized?: boolean } ) => {
            const mesh_buffer = new MeshBuffer( this._glenv, buffer );
            mesh_buffers.push( mesh_buffer );
            mesh_init.addAttribute( name, mesh_buffer, num_components, component_type as Mesh.ComponentType, options );
        };

        addAttribute( "a_position", binary.vertices.positions.buffer, 3, Mesh.ComponentType.FLOAT );

        // NORMAL が無いメッシュ (Google の Photorealistic 3D Tiles など、照明焼き込み済み) には法線を生成しない。
        const normals = binary.vertices.normals;
        if ( normals ) {
            addAttribute( "a_normal", normals.buffer, normals.num_components, normals.component_type,
                          { byte_stride: normals.byte_stride, byte_offset: normals.byte_offset } );
        }
        const has_normals = !!normals;

        const vertex_colors = binary.vertices.vertex_colors;
        if ( vertex_colors ) {
            addAttribute( "a_vertex_color", vertex_colors.buffer, vertex_colors.num_components, vertex_colors.component_type,
                          meshAttributeOptions( vertex_colors ) );
        }
        const has_vertex_color = !!vertex_colors;

        // worker 未添付でも描画側は既定白になるよう正規化する
        const material = extractPrimitiveMaterial( binary.material );

        const uv_sets = [ binary.vertices.texcoords, binary.vertices.texcoords1 ];
        uv_sets.forEach( ( uv, set ) => {
            if ( uv ) {
                addAttribute( set === 0 ? "a_texcoord" : "a_texcoord1", uv.buffer, uv.num_components, uv.component_type,
                              meshAttributeOptions( uv ) );
            }
        } );

        // テクスチャが引く UV セット。その属性が無ければ -1 (テクスチャを使わない)。
        // TEXCOORD_2 以降は対応せず TEXCOORD_0 で描き、tileset ごとに 1 回ログに出す (glTF 内容の制限なので source は GLTF)
        const usableUvSet = ( texture_props?: PrimitiveTextureProps ): number => {
            let set = textureUvSet( texture_props );
            if ( set >= uv_sets.length ) {
                if ( scene ) {
                    logOnce( scene, new MaprayError( LogCode.UNSUPPORTED_FEATURE,
                        `a texture uses TEXCOORD_${set}, which is not supported; it is drawn with TEXCOORD_0 (${content.uri})`,
                        { feature: `TEXCOORD_${set}`, url: content.uri, source: LogSource.GLTF } ), e => scene.log( e ) );
                }
                set = 0;
            }
            return uv_sets[set] ? set : -1;
        };

        let texture: Texture | undefined = undefined;
        let base_uv_set = -1;
        if ( binary.image ) {
            base_uv_set = usableUvSet( material.base_color_texture );
            if ( base_uv_set >= 0 ) {
                texture = this._getOrCreateTexture( texture_cache, binary.image, material.base_color_texture?.sampler );
            }
        }

        const material_maps = this._createMaterialMaps( binary, material, texture_cache, has_normals, usableUvSet, !!texture );
        if ( texture && base_uv_set === 1 ) {
            material_maps.shader_bits |= PbrShaderBit.BASE_COLOR_UV1;
        }

        // PBR 係数はマップ無しでも効く。glTF 既定値のままには適用しない (pbr_factors_declared)。
        if ( material.pbr_factors_declared ) {
            material_maps.shader_bits |= PbrShaderBit.FACTORS;
        }
        if ( material_maps.shader_bits !== 0 ) {
            material.maps = material_maps;
        }

        const box = content.getNode().getBoundingBox();
        const gocs_mat = box.getGOCSMatrix();
        const tile_mat = box.getTileMatrix( GeoMath.createMatrix() );

        let triangle_indices: Tiles3DNodeContent.MeshAttributeArray | undefined = undefined;
        if ( indices ) {
            // pick が bufferView 範囲だけを見るよう offset/length を保持する
            triangle_indices = {
                buffer: indices.buffer,
                component_type: indices.component_type as Mesh.ComponentType,
                byte_offset: indices.byte_offset,
                length: indices.num_indices,
            };
        }

        let feature_ids: Tiles3DNodeContent.MeshAttributeArray | undefined = undefined;
        if ( binary.vertices.feature_ids ) {
            const type = binary.vertices.feature_ids.component_type as Mesh.ComponentType;
            const buffer_start = binary.vertices.feature_ids.byte_offset;
            const buffer_end = buffer_start + binary.num_vertices * componentTypeByteSize( type );
            const buffer = binary.vertices.feature_ids.buffer.slice( buffer_start, buffer_end );
            feature_ids = { buffer: buffer, component_type: type };
            addAttribute( "a_feature_id", buffer, binary.vertices.feature_ids.num_components, type );
        }

        // feature style 用: feature 数と feature_id→プロパティ解決を用意する。
        const feature_count = feature_ids
            ? this.__featureCountFromIds( feature_ids, content.uri, scene )
            : undefined;

        const mesh_data: Tiles3DNodeContent.TileMeshData = {
            mesh: new Mesh( this._glenv, mesh_init ),
            front_face_reversed: binary.front_face_reversed,
            positions: { buffer: binary.vertices.positions.buffer, component_type: Mesh.ComponentType.FLOAT },
            feature_ids: feature_ids,
            triangle_indices: triangle_indices,
            mesh_buffers: mesh_buffers,
            texture: texture,
            gocs_matrix: gocs_mat,
            tile_matrix: tile_mat,
            box_center: GeoMath.createVector3( box.getCenter() ),
            has_vertex_color: has_vertex_color,
            has_normals: has_normals,
            material: material,
            feature_count: feature_count,
            get_feature_properties: feature_count !== undefined
                ? ( fid: number ) => content.getFeatureProperties( fid )
                : undefined,
            // content は feature 有無に関わらず設定する (pick で tile_content を返すため)
            content: content,
        };

        return mesh_data;
    }

    /**
     * PBR マップ (metallicRoughness / normal / occlusion / emissive) の Texture を作り、
     * 有効になった shader variant ビットを返す。
     *
     * 引く UV セットの属性が無いマップは捨てる。
     * 法線マップは接空間を画面微分から作るので NORMAL 属性が前提 (無ければ捨てる)。
     *
     * @param usable_uv_set     テクスチャが引く UV セット (属性が無ければ -1)
     * @param has_base_texture  baseColorTexture を使うか
     */
    private _createMaterialMaps(
        binary: MeshBinary,
        material: ReturnType<typeof extractPrimitiveMaterial>,
        texture_cache: TileMeshBuilder.TextureCache,
        has_normals: boolean,
        usable_uv_set: ( texture_props?: PrimitiveTextureProps ) => number,
        has_base_texture: boolean ): PrimitiveMaterialMaps
    {
        const maps: PrimitiveMaterialMaps = { shader_bits: 0 };

        for ( const pbr_map of Tiles3DPipeline.PBR_MAPS ) {
            const image = binary[pbr_map.image];
            if ( !image || ( pbr_map.map === "normal" && !has_normals ) ) {
                continue;
            }
            const uv_set = usable_uv_set( material[pbr_map.texture] );
            if ( uv_set >= 0 ) {
                maps[pbr_map.map] = this._getOrCreateTexture( texture_cache, image, material[pbr_map.texture]?.sampler );
                maps.shader_bits |= pbr_map.bit | ( uv_set === 1 ? pbr_map.uv1_bit : 0 );
            }
        }

        // 実際に使うマップのどれかが KHR_texture_transform を持つときだけ
        // UV 変換の uniform を持つ variant にする。
        const uses_transform = ( has_base_texture && !!material.base_color_texture?.uv_transform ) ||
            Tiles3DPipeline.PBR_MAPS.some( pbr_map => !!maps[pbr_map.map] && !!material[pbr_map.texture]?.uv_transform );
        if ( uses_transform ) {
            maps.shader_bits |= PbrShaderBit.TEXTURE_TRANSFORM;
        }

        // マップが 1 枚でもあれば PBR 係数も効かせる (係数だけ既定値でも整合する)
        if ( ( maps.shader_bits & PBR_MAP_BIT_MASK ) !== 0 ) {
            maps.shader_bits |= PbrShaderBit.FACTORS;
        }

        return maps;
    }


    /**
     * 画像と sampler の組でテクスチャを共有する。同じ画像を wrap 違いで参照する glTF があるので、sampler でも分ける。
     * 既定はミップマップを使わない {@link SamplerState.LINEAR_CLAMP}。glTF のテクスチャ座標は左上が原点なので画像を反転しない。
     */
    private _getOrCreateTexture(
        texture_cache: TileMeshBuilder.TextureCache,
        image: TextureImage,
        values?: GltfSamplerValues ): Texture
    {
        const sampler = gltfSamplerState( SamplerState.LINEAR_CLAMP, values );

        let by_sampler = texture_cache.get( image );
        if ( !by_sampler ) {
            by_sampler = new Map<string, Texture>();
            texture_cache.set( image, by_sampler );
        }

        let texture = by_sampler.get( sampler.key );
        if ( !texture ) {
            texture = new Texture( this._glenv, image, { sampler, flip_y: false } );
            by_sampler.set( sampler.key, texture );
        }
        return texture;
    }


    /**
     * 作ったメッシュとテクスチャを破棄する。content へ渡す前に結果が不要になったときだけ呼ぶ
     */
    discard( meshes: readonly Tiles3DNodeContent.TileMeshData[], texture_cache: TileMeshBuilder.TextureCache ): void
    {
        for ( const by_sampler of texture_cache.values() ) {
            for ( const texture of by_sampler.values() ) {
                texture.dispose();
            }
        }
        for ( const data of meshes ) {
            for ( const buffer of data.mesh_buffers ) {
                buffer.dispose();
            }
            data.mesh.dispose();
        }
    }


    /**
     * ワーカに頼むテクスチャの圧縮の種類。GPU が受け付けない種類は選ばない (null は非圧縮)。
     * アプリが圧縮を切っていないのに使える種類が無いときは、tileset ごとに 1 回 warning を出す。
     *
     * 3D Tiles は圧縮テクスチャを sRGB のフォーマットで使わないので、sRGB の BC への対応は求めない。
     * `texture_compression_format` はテストが片方を強制するためのもの。
     */
    selectCompressFormat( scene: TileMeshBuilder.Scene ): TextureCompression | null
    {
        if ( !scene.texture_compression ) {
            return null;
        }
        const option: Device.TextureCompressionOption = { srgb: false, forced: scene.texture_compression_format };
        const compression = this._glenv.device.selectTextureCompression( option );
        if ( compression === null ) {
            logOnce( scene, new MaprayError( LogCode.MISSING_CAPABILITY,
                `tile textures are uploaded uncompressed because ${Device.describeNoTextureCompression( option )}`,
                { feature: "3D Tiles texture compression" } ), e => scene.log( e ) );
        }
        return compression;
    }


    /**
     * ワーカへ渡すタイルテクスチャの 1 辺の上限 (画素)。GPU の MAX_TEXTURE_SIZE とシーンの上限の小さい方。
     *
     * @param scene_max_texture_size  シーンの上限 ({@link Tiles3DScene.max_texture_size}。0 はアプリ側の上限なし)
     * @returns 0 は上限なし (GPU の値が得られないとき。ワーカの MAX_IMAGE_DECODE_SIDE だけが効く)
     */
    effectiveMaxTextureSize( scene_max_texture_size: number ): number
    {
        const gpu = this._getGpuMaxTextureSize();
        if ( scene_max_texture_size > 0 && ( gpu === 0 || scene_max_texture_size < gpu ) ) {
            return scene_max_texture_size;
        }
        return gpu;
    }


    private _getGpuMaxTextureSize(): number
    {
        const size = this._glenv.device.limits.max_texture_dimension_2d;
        // 描画の止まった iOS Safari で作ったデバイスは 0 を持つ (Viewer の rendering lost 判定と同じ)
        return size > 0 ? size : 0;
    }


    /**
     * feature_id から feature 数 (= 最大 feature_id + 1) を求める。feature_id は第三者データで、頂点 1 個に 0xFFFFFFFF を入れるだけで 42 億になり、style テクスチャの確保量と式評価が描画ループ内で膨らむ。
     * 上限を超えたタイルは feature 機能だけ無効にし、ジオメトリは通常のマテリアルで描く。
     *
     * @returns feature 数。上限を超えるときは undefined
     * @internal
     */
    __featureCountFromIds( feature_ids: Tiles3DNodeContent.MeshAttributeArray, uri: string, scene?: TileMeshBuilder.Scene ): number | undefined
    {
        const fid_array = Tiles3DNodeContent.createTypedArray( feature_ids );
        let max_fid = -1;
        for ( let i = 0; i < fid_array.length; ++i ) {
            if ( fid_array[i] > max_fid ) max_fid = fid_array[i];
        }
        const count = max_fid + 1;
        if ( count > this._getMaxFeatureCount() ) {
            this._logFeatureCountLimit( uri, count, scene );
            return undefined;
        }
        return count;
    }


    /**
     * 1 タイルが持てる feature 数の上限。style テクスチャの最大サイズから決まる。
     */
    private _getMaxFeatureCount(): number
    {
        return maxStyleFeatureCount( this._glenv.device.limits.max_texture_dimension_2d );
    }


    /** feature 数の上限超過をシーンごとに 1 度だけログに出す (壊れたタイルが多数あっても溢れない) */
    private _logFeatureCountLimit( uri: string, count: number, scene?: TileMeshBuilder.Scene ): void
    {
        if ( !scene ) {
            return;
        }
        const message =
            `feature id ${count - 1} exceeds the supported feature count ` +
            `(${this._getMaxFeatureCount()}); feature styling and GPU feature pick are disabled ` +
            `for such tiles (first: ${uri}). Further occurrences are not logged.`;
        logOnce( scene, new MaprayError( LogCode.EXCEEDED_LIMIT, message, { feature: "feature_id", url: uri } ), e => scene.log( e ) );
    }

}



namespace TileMeshBuilder {


/** メッシュの組み立てがシーンから読むものと、失敗のログの出力先。実装は Tiles3DScene */
export type Scene = Pick<Tiles3DLoadContext, "texture_compression" | "texture_compression_format" | "log">;


/**
 * content 内でテクスチャを共有するキャッシュ。
 * 画像 → {@link SamplerState.key} → Texture の 2 階層。
 */
export type TextureCache = Map<TextureImage, Map<string, Texture>>;


} // namespace TileMeshBuilder



export default TileMeshBuilder;
