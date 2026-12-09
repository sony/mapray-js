import { ModelData } from "../ModelData";
import { componentTypeFromGltf, componentTypeByteSize } from "../MeshComponentType";
import CommonData from "./CommonData";
import NormalTextureInfo from "./NormalTextureInfo";
import OcclusionTextureInfo from "./OcclusionTextureInfo";
import { LogCode, MaprayError } from "../MaprayError";


/**
 * 読み込んだ glTF データの内容
 *
 * @memberof mapray.gltf
 * @private
 */
class Content {

    /**
     * @param {mapray.gltf.Context}    ctx  読み込みコンテキスト
     * @param {mapray.gltf.Scene[]} scenes  シーンの配列
     * @param {number} default_scene_index  既定シーンの索引 (既定シーンがないときは -1)
     * @param {mapray.gltf.Animation[]} [animations]  animations 配列に対応する Animation
     * @param {mapray.gltf.Skin[]}      [skins]       skins 配列に対応する Skin
     */
    constructor( ctx, scenes, default_scene_index, animations = [], skins = [] )
    {
        this._ctx = ctx;
        this._commonData = new CommonData( ctx.gjson, ctx );
        this._asset = ctx.gjson.asset;

        this._scenes              = scenes;
        this._default_scene_index = default_scene_index;

        this._animations = animations;
        this._skins      = skins;

        this._lights = ctx.gjson.extensions?.KHR_lights_punctual?.lights ?? [];
        this._cameras = ctx.gjson.cameras ?? [];
        this._material_variants = ( ctx.gjson.extensions?.KHR_materials_variants?.variants ?? [] ).map( v => v.name );
    }


    /**
     * glTF のルート JSON (EXT_structural_metadata 等の拡張パーサ用)
     * @type {object}
     * @readonly
     */
    get gjson()
    {
        return this._ctx.gjson;
    }


    /**
     * glTF buffers[index] のバイナリ。取得できなければ null
     * @param {number} buffer_index
     * @returns {?ArrayBuffer}
     */
    getBufferBinary( buffer_index )
    {
        try {
            const buffer = this._ctx.findBuffer( buffer_index );
            return buffer?.binary ?? null;
        }
        catch ( error ) {
            this._ctx.log( MaprayError.codeOf( error, LogCode.PARSE_ERROR ),
                           `glTF buffers[${buffer_index}] cannot be read: ${MaprayError.messageOf( error )}`,
                           { feature: "buffer", url: "#/buffers/" + buffer_index } );
            return null;
        }
    }


    /**
     * glTF buffers[index] のバイナリを、まだ読んでいなければ読んで返す。取得できなければ null
     *
     * 読み込みが始まるのは accessor と画像が参照する buffer だけなので、
     * EXT_structural_metadata だけが参照する外部 buffer は {@link getBufferBinary} では null になる。
     * @param {number} buffer_index
     * @returns {Promise<?ArrayBuffer>}
     */
    async loadBufferBinary( buffer_index )
    {
        // findBuffer は未作成の buffer の読み込みを始めてしまい、下の loadBinary と二重に取得するので使わない
        const loaded = this._ctx.peekBuffer( buffer_index )?.binary;
        if ( loaded ) {
            return loaded;
        }
        const uri = this._ctx.gjson.buffers?.[buffer_index]?.uri;
        if ( typeof uri !== "string" ) {
            // uri の無い buffer は GLB の BIN chunk で、同期に取れる
            return this.getBufferBinary( buffer_index );
        }
        const binary = await this._ctx.loadBinary( uri );
        return ( binary instanceof ArrayBuffer ) ? binary : null;
    }


    /**
     * glTF オブジェクトの共通データ
     *
     * @type {mapray.gltf.CommonData}
     * @readonly
     */
    get commonData() { return this._commonData; }


    /**
     * @summary シーンの配列
     *
     * @type {mapray.gltf.Scene[]}
     * @readonly
     */
    get scenes()
    {
        return this._scenes;
    }


    /**
     * @summary 既定シーンの索引
     *
     * <p>既定シーンの索引を返す。ただし既定シーンがないときは -1 を返す。</p>
     *
     * @type {number}
     * @readonly
     */
    get default_scene_index()
    {
        return this._default_scene_index;
    }


    /**
     * @summary glTF animations
     * @type {mapray.gltf.Animation[]}
     * @readonly
     */
    get animations()
    {
        return this._animations;
    }


    /**
     * @summary glTF skins
     * @type {mapray.gltf.Skin[]}
     * @readonly
     */
    get skins()
    {
        return this._skins;
    }


    /**
     * @summary KHR_lights_punctual の lights (glTF の light オブジェクトそのまま。拡張なしは空配列)
     * @type {object[]}
     * @readonly
     */
    get lights()
    {
        return this._lights;
    }


    /**
     * @summary cameras (glTF の camera オブジェクトそのまま。無ければ空配列)
     * @type {object[]}
     * @readonly
     */
    get cameras()
    {
        return this._cameras;
    }


    /**
     * @summary KHR_materials_variants の variant 名 (glTF の順。拡張なしは空配列)
     * @type {string[]}
     * @readonly
     */
    get material_variants()
    {
        return this._material_variants;
    }


    /**
     * contentをMaprayのModelDataに変換
     * @returns {mapray.ModelData}
     */
    convertModelData()
    {
        const model_data = {
            data_info: { copyright: this._asset.copyright },
            extensions: this.commonData.extensions ?? {},
            scenes: null,
            default_scene_index: this._default_scene_index,
        };

        const scenes = [];

        // TextureInfo は extensions を持たない。生 JSON を索引順で並走させる。
        const jscenes = this.gjson.scenes || [];

        for ( let i = 0; i < this._scenes.length; ++i )
        {
            scenes.push( this._convertModelScene( this._scenes[i], jscenes[i] ) );
        }

        model_data.scenes = scenes;

        return model_data;
    }

    /**
     * シーン情報変換
     * @param   {mapray.gltf.Scene} scene
     * @param   {object|undefined}  jscene  対応する glTF の scene オブジェクト
     * @returns {mapray.ModelData.Scene}
     * @private
     */
    _convertModelScene( scene, jscene )
    {
        let root_nodes = [];

        const jnode_indices = jscene?.nodes || [];

        for ( let i = 0; i < scene.root_nodes.length; ++i ) {
            root_nodes.push( this._convertModelNode( scene.root_nodes[i], this._jsonNode( jnode_indices[i] ) ) );
        }

        return { name: scene.name, root_nodes: root_nodes };
    }


    /**
     * ノード情報変換
     * @param   {mapray.gltf.Node} node
     * @param   {object|undefined} jnode  対応する glTF の node オブジェクト
     * @returns {mapray.ModelData.Node}
     * @private
     */
    _convertModelNode( node, jnode )
    {
        let model_node = {
            children: [],
            transform: node.matrix,
            meshes: [],
        };

        if( node.mesh ) {
            model_node.meshes.push( this._convertModelMesh( node.mesh, this._jsonMesh( jnode?.mesh ) ) );
        }

        const jchild_indices = jnode?.children || [];

        for ( let i = 0; i < node.children.length; ++i ) {
            const children = node.children[i];

            model_node.children.push( this._convertModelNode( children, this._jsonNode( jchild_indices[i] ) ) );
        }

        return model_node;
    }


    /**
     * メッシュ情報変換
     * @param   {mapray.gltf.Mesh} mesh
     * @param   {object|undefined} jmesh  対応する glTF の mesh オブジェクト
     * @returns {mapray.ModelData.Mesh}
     * @private
     */
    _convertModelMesh( mesh, jmesh )
    {
        let model_mesh = {
            primitives: [],
        };

        if ( !mesh.primitives ) {
            return model_mesh;
        }

        const jprimitives = jmesh?.primitives || [];

        for ( let i = 0; i < mesh.primitives.length; ++i ) {
            let primitive = this._convertModelPrimitive( mesh.primitives[i], jprimitives[i] );
            model_mesh.primitives.push( primitive );
        }

        return model_mesh;
    }

    /**
     * プリミティブ情報変換
     * @param   {mapray.gltf.Primitive} primitive
     * @param   {object|undefined}      jprimitive  対応する glTF の primitive オブジェクト
     * @returns {mapray.ModelData.Primitive}
     * @private
     */
    _convertModelPrimitive( primitive, jprimitive )
    {
        const attributes = this._convertModelAttributes( primitive.attributes );
        const num_vertices = attributes["POSITION"] ? attributes["POSITION"].element_count : 0;
        const has_indices = !!primitive.indices;

        const model_primitive = {
            attributes: attributes,
            indices: has_indices ? this._convertModelBuffer( primitive.indices ) : undefined,
            draw_mode: Content._DrawMode[primitive.mode],
            num_vertices: num_vertices,
            num_indices: has_indices ? primitive.indices.count : 0,
            material: this._convertModelMaterial( primitive.material, this._jsonMaterial( jprimitive?.material ) ),
        }

        return model_primitive;
    }


    /**
     * 索引から glTF の node オブジェクトを引く (索引が無ければ undefined)
     * @param   {number|undefined} index
     * @returns {object|undefined}
     * @private
     */
    _jsonNode( index )
    {
        return ( typeof index === "number" ) ? this.gjson.nodes?.[index] : undefined;
    }


    /**
     * 索引から glTF の mesh オブジェクトを引く (索引が無ければ undefined)
     * @param   {number|undefined} index
     * @returns {object|undefined}
     * @private
     */
    _jsonMesh( index )
    {
        return ( typeof index === "number" ) ? this.gjson.meshes?.[index] : undefined;
    }


    /**
     * 索引から glTF の material オブジェクトを引く (索引が無ければ undefined)
     * @param   {number|undefined} index
     * @returns {object|undefined}
     * @private
     */
    _jsonMaterial( index )
    {
        return ( typeof index === "number" ) ? this.gjson.materials?.[index] : undefined;
    }

    /**
     * 頂点属性情報変換
     * @param   {mapray.gltf.Accessor[]} attributes
     * @returns {mapray.ModelData.Attribute}
     * @private
     */
    _convertModelAttributes( attributes )
    {
        let model_attributes = [];

        for ( let name in attributes ) {
            const accessor = attributes[name];

            const id = Content._VertexAttribId[name] ?? name;

            model_attributes[name] = {
                id: id,
                buffer: this._convertModelBuffer( accessor ),
                element_count: accessor.count,
                normalized: accessor.normalized ?? false,
                min: accessor.min ?? null,
                max: accessor.max ?? null,
            };
        }

        return model_attributes;
    }

    /**
     * バッファ情報変換
     * @param   {mapray.gltf.Accessor} accessor
     * @returns {mapray.ModelData.Buffer}
     * @private
     */
    _convertModelBuffer( accessor )
    {
        const byte_offset = accessor.byteOffset + accessor.bufferView.byteOffset;
        const component_type = componentTypeFromGltf( accessor.componentType );
        const num_components = Content._NumComponents[accessor.type];

        const byte_stride = accessor.bufferView.byteStride == 0 ?
                                   componentTypeByteSize( component_type ) * num_components :
                                   accessor.bufferView.byteStride;

        const buffer = {
            binary: accessor.bufferView.buffer.binary,
            byte_offset: byte_offset,
            byte_stride: byte_stride,
            component_type: component_type,
            num_components: num_components,
        };

        return buffer;
    }

    /**
     * マテリアル情報変換
     * @param   {mapray.gltf.Material|null} material
     * @param   {object|undefined}          jmaterial  対応する glTF の material オブジェクト
     * @returns {mapray.ModelData.PBRMaterial|undefined}  material が無ければ undefined
     * @private
     */
    _convertModelMaterial( material, jmaterial )
    {
        if ( !material ) {
            return undefined;
        }

        const pbr_material = material.pbrMetallicRoughness;
        const jpbr = jmaterial?.pbrMetallicRoughness;

        return {
            type: ModelData.MaterialType.PBR,
            alpha_mode: material.alphaMode,
            alpha_cutoff: material.alphaCutoff,
            double_sided: material.doubleSided,
            unlit: material.commonData.getExtensions( "KHR_materials_unlit" ) != null,
            base_color: pbr_material.baseColorFactor,
            metallic: pbr_material.metallicFactor,
            roughness: pbr_material.roughnessFactor,
            emissive: material.emissiveFactor,
            pbr_factors_declared: Content._hasNonDefaultPbrFactors( jpbr, jmaterial ),
            base_color_texture: this._convertModelTexture( pbr_material.baseColorTexture ),
            metallic_roughness_texture: this._convertModelTexture( pbr_material.metallicRoughnessTexture ),
            emissive_texture: this._convertModelTexture( material.emissiveTexture ),
            normal_texture: this._convertModelTexture( material.normalTexture ),
            occlusion_texture: this._convertModelTexture( material.occlusionTexture ),
        };
    }

    /**
     * PBR 係数 (metallicFactor / roughnessFactor / emissiveFactor) が glTF 既定値から
     * 外れた値で宣言されているか。描画側はこれが true のマテリアルだけ係数を適用する。
     *
     * 既定値と一致する宣言 (metallic=1 / roughness=1 / emissive=[0,0,0]) は「宣言なし」と同じに扱う。
     * 係数を読まないエンジン向けのアセットが既定値を機械的に書き出しており (PLATEAU LOD3 の実データで確認)、
     * 仕様どおり metallic=1 を金属として解釈するとテクスチャだけの建物が真っ黒になる。
     * 既定値から外れた値 (metallic=0.2 等) だけが PBR 経路へ入る。
     *
     * @param   {object|undefined} jpbr       glTF の material.pbrMetallicRoughness (生 JSON)
     * @param   {object|undefined} jmaterial  glTF の material (生 JSON)
     * @returns {boolean}
     * @private
     */
    static _hasNonDefaultPbrFactors( jpbr, jmaterial )
    {
        const metallic  = jpbr?.metallicFactor;
        const roughness = jpbr?.roughnessFactor;
        const emissive  = jmaterial?.emissiveFactor;

        return (
               ( typeof metallic  === "number" && metallic  !== 1 )
            || ( typeof roughness === "number" && roughness !== 1 )
            || ( Array.isArray( emissive ) && emissive.some( v => v !== 0 ) )
        );
    }

    /**
     * テクスチャ情報変換
     * @param   {mapray.gltf.TextureInfo|null} texture_info
     * @returns {mapray.ModelData.Texture|undefined}  テクスチャの参照が無ければ undefined
     * @private
     */
    _convertModelTexture( texture_info )
    {
        if ( !texture_info || !texture_info.texture ) {
            return undefined;
        }

        const texture = texture_info.texture;
        const sampler = texture.sampler;

        let model_texture = {
            type: ModelData.TextureType.UNKNOWN,
            source: null,
            texcoord_index: texture_info.texCoord,
            sampler: {
                mag_filter: sampler.magFilter,
                min_filter: sampler.minFilter,
                wrap_s: sampler.wrapS,
                wrap_t: sampler.wrapT,
                flip_y: false,
            },
            properties: {},
        };

        if ( texture_info instanceof NormalTextureInfo ) {
            model_texture.type = ModelData.TextureType.NORMAL;
            model_texture.properties.normal_scale = texture_info.scale;
        }

        if ( texture_info instanceof OcclusionTextureInfo ) {
            model_texture.type = ModelData.TextureType.OCCLUSION;
            model_texture.properties.occlusion_strength = texture_info.strength;
        }

        // texCoord は拡張側の指定が textureInfo の texCoord を上書き済みで、値は読み込み時に検査した結果
        if ( texture_info.hasUvTransform ) {
            model_texture.texture_transform = {
                offset: texture_info.uvOffset.slice(),
                rotation: texture_info.uvRotation,
                scale: texture_info.uvScale.slice(),
                texcoord_index: texture_info.texCoord,
            };
        }

        // 復号できる画像が無いテクスチャは source を null のまま返す (読み手は画像なしとして扱う)
        if ( texture.source?.image ) {
            model_texture.source = texture.source.image;
        }
        else if ( texture.source?.bufferView?.buffer ) {
            const buffer_view = texture.source.bufferView;
            model_texture.source = {
                binary: buffer_view.buffer.binary,
                byte_offset: buffer_view.byteOffset,
                byte_length: buffer_view.byteLength,
                mime_type: texture.source.mimeType,
            };
        }

        return model_texture;
    }
}

 Content._DrawMode = {
    0: "@@_POINTS",
    1: "@@_LINES",
    2: "@@_LINE_LOOP",
    3: "@@_LINE_STRIP",
    4: "@@_TRIANGLES",
    5: "@@_TRIANGLE_STRIP",
    6: "@@_TRIANGLE_FAN"
};


Content._NumComponents = {
    'SCALAR': 1,
    'VEC2':   2,
    'VEC3':   3,
    'VEC4':   4
};


Content._VertexAttribId = {
    'POSITION':   "a_position",
    'NORMAL':     "a_normal",
    'TANGENT':    "a_tangent",
    'TEXCOORD_0': "a_texcoord",
    'TEXCOORD_1': "a_texcoord1",
    'COLOR_0':    "a_color"
};


export default Content;
