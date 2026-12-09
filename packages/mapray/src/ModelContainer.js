import Content from "./gltf/Content";
import GeoMath from "./GeoMath";
import Primitive from "./Primitive";
import Mesh from "./Mesh";
import MeshBuffer from "./MeshBuffer";
import Texture from "./Texture";
import SamplerState from "./gpu/SamplerState";
import { gltfSamplerState } from "./gltf/gltfSamplerState";
import ModelMaterial from "./ModelMaterial";
import PbrMaterial from "./PbrMaterial";
import NormalTextureInfo from "./gltf/NormalTextureInfo";
import OcclusionTextureInfo from "./gltf/OcclusionTextureInfo";
import { MaprayError, LogCode, LogSource } from "./MaprayError";
import { readInverseBindMatrices } from "./gltf/readFloatAccessor";
import { vertexAttributePacking, componentTypeByteSize } from "./MeshComponentType";
import { packVertexAttribute } from "./3dtiles/packVertexAttribute";


// 読み込みは通すが ModelContainer は適用しない拡張 (getSupportedExtensions_glTF の後半)
const UNAPPLIED_EXTENSIONS = [
    "KHR_materials_pbrSpecularGlossiness",
    "EXT_mesh_gpu_instancing",
    "KHR_lights_punctual",
    "KHR_animation_pointer",
    "KHR_materials_variants",
];


const IDENTITY_MATRIX = GeoMath.setIdentity( GeoMath.createMatrix() );


/**
 * @summary エンティティ用のモデルデータを格納
 *
 * @classdesc
 * エンティティが使用するモデルデータを格納するクラスである。
 *
 * @memberof mapray
 * @private
 * @see mapray.ModelEntity
 */
class ModelContainer {

    /**
     * @param {mapray.Scene}        scene    エンティティが所属するシーン
     * @param {mapray.gltf.Content} content  入力モデルデータ
     */
    constructor( scene, content )
    {
        this._entries  = [];    // 辞書: 整数 -> Entry
        this._name_map = {};    // 辞書: 名前 -> Entry
        this._default  = null;  // 既定モデルの Entry
        this._offset_transform = GeoMath.setIdentity( GeoMath.createMatrix() );

        const share = {};

        const used = content.gjson?.extensionsUsed ?? [];
        for ( const name of UNAPPLIED_EXTENSIONS ) {
            if ( used.includes( name ) ) {
                scene.log( new MaprayError( LogCode.UNSUPPORTED_FEATURE,
                    name + " is not supported for models of scene files and ModelEntity; it is ignored", { feature: name, source: LogSource.GLTF } ) );
            }
        }

        for ( const gltf_scene of content.scenes ) {
            const entry = new Entry( scene, gltf_scene, content.skins, share, this );

            this._entries.push( entry );

            if ( gltf_scene.name !== null ) {
                this._name_map[gltf_scene.name] = entry;
            }
        }

        if ( content.default_scene_index >= 0 ) {
            if ( content.default_scene_index < this._entries.length ) {
                this._default = this._entries[content.default_scene_index];
            }
            else {
                throw new MaprayError( LogCode.PARSE_ERROR, "default_scene_index is out of range", { feature: "default scene" } );
            }
        }
        else {
            if ( this._entries.length >= 1 ) {
                this._default = this._entries[0];
            }
        }
    }


    /**
     * @summary 対応可能な glTF 拡張機能の配列を取得
     *
     * @desc
     * 例えば {@link mapray.gltf.Tools.load} の supported_extensions オプションのために使用する。
     *
     * glTF のコンテンツがこれらの拡張機能だけで対応できないとき、読み込みに失敗することがある。
     *
     * @return {string[]}
     */
    static
    getSupportedExtensions_glTF()
    {
        return [
            // 実装済 (描画に効く)
            "KHR_materials_unlit",
            "KHR_materials_emissive_strength",
            "KHR_materials_ior",
            "KHR_materials_specular",
            "KHR_materials_clearcoat",
            "KHR_materials_sheen",
            "KHR_materials_iridescence",
            "KHR_materials_anisotropy",
            "KHR_materials_transmission",
            "KHR_materials_volume",
            "KHR_materials_dispersion",
            "KHR_materials_diffuse_roughness",
            "KHR_texture_transform",
            "KHR_node_visibility",
            // 量子化された頂点・アニメーションデータ (正規化整数) は Mesh 構築と readAccessor が元々扱う
            "KHR_mesh_quantization",
            // 未実装だが gltf 読み込みは通したい (描画は標準 PBR にフォールバック)
            "KHR_materials_pbrSpecularGlossiness",
            "KHR_xmp",
            "KHR_xmp_json_ld",
            // ModelAsset だけが実装 (ModelEntity はメッシュを 1 回描き、光源を置かない)
            "EXT_mesh_gpu_instancing",
            "KHR_lights_punctual",
            "KHR_animation_pointer",
            "KHR_materials_variants",
        ];
    }


    /**
     * @summary オフセット用の変換行列を設定
     *
     * @param {mapray.Matrix} matrix  モデルの頂点座標を変換する変換行列
     */
    setOffsetTransform( matrix )
    {
        GeoMath.copyMatrix( matrix, this._offset_transform );
    }


    /**
     * @summary オフセット用の変換行列を取得
     */
    getOffsetTransform()
    {
        return this._offset_transform;
    }


    /**
     * @summary モデルデータを生成
     *
     * @desc
     * id で指定したモデルのプリミティブを生成する。ただし id を省略したときは既定のモデルが選択される。
     *
     * id で指定したモデルが存在しないとき、または id を省略したがモデルがまったく存在しないとき null を返す。
     *
     * @param  {number|string} [id]   モデル ID
     * @return {?mapray.Primitive[]}  モデルのプリミティブ配列
     */
    createPrimitives( id, options )
    {
        const entry = this._getEntry( id );
        if ( entry === null ) return null;

        const primitives = [];

        for ( const prim of entry.getPrimitives(options) ) {
            // properties は intern 済み PbrMaterial の参照共有 (fastClone が参照コピーする)
            primitives.push( prim.fastClone() );
        }

        return primitives;
    }


    /**
     * @summary エントリーを取得
     *
     * @param  {number|string} [id]            モデル ID
     * @return {?mapray.ModelContainer.Entry}  モデルエントリー
     * @private
     */
    _getEntry( id )
    {
        if ( typeof id == 'number' ) {
            // id を整数で指定
            if ( 0 <= id && id < this._entries.length ) {
                return this._entries[id];
            }
        }
        else if ( typeof id == 'string' ) {
            // id を名前で指定
            if ( this._name_map.hasOwnProperty( id ) ) {
                return this._name_map[id];
            }
        }
        else {
            // id 指定なし
            if ( this._entries.length > 0 ) {
                return this._entries[0];
            }
        }

        return null;
    }

}


/**
 * @summary モデルエントリー
 *
 * @memberof mapray.ModelContainer
 * @private
 */
class Entry {

    /**
     * @param {mapray.Scene}          mr_scene    Mapray シーン
     * @param {mapray.gltf.Scene}     gltf_scene  glTF シーン
     * @param {mapray.gltf.Skin[]}    skins       glTF の skins 配列
     * @param {object}                share       Builder インスタンス間の共有情報
     * @param {mapray.ModelContainer} container   所属するモデルコンテナ
     */
    constructor( mr_scene, gltf_scene, skins, share, container )
    {
        this._builder = new Builder( mr_scene, gltf_scene, skins, share, container );
    }


    /**
     * @summary mapray.Primitive の配列を取得
     * @desc
     * transform プロパティはプリミティブ座標系からエンティティ座標系への変換になっている。
     * @type {mapray.Primitive[]}
     * @readonly
     */
    getPrimitives( options ) {
        return this._builder.getPrimitives( options );
    }

}


/**
 * @summary glTF シーンから mapray.Primitive の配列を構築
 *
 * @memberof mapray.ModelContainer
 * @private
 */
class Builder {

    /**
     * @param {mapray.Scene}          mr_scene    Mapray シーン
     * @param {mapray.gltf.Scene}     gltf_scene  glTF シーン
     * @param {mapray.gltf.Skin[]}    skins       glTF の skins 配列
     * @param {object}                share       Builder インスタンス間の共有情報
     * @param {mapray.ModelContainer} container   所属するモデルコンテナ (PbrMaterial の intern キー)
     */
    constructor( mr_scene, gltf_scene, skins, share, container )
    {
        // share を初期化
        if ( !share.buffer_map ) {
            share.buffer_map  = new Map();  // gltf.Buffer  -> MeshBuffer
            share.texture_map = new Map();  // gltf.Texture -> { linear, srgb } の Texture
        }

        this._mr_scene   = mr_scene;
        this._glenv      = mr_scene.glenv;
        this._container  = container;
        this._primitives = [];
        this._pickPrimitives = [];

        this._buffer_map  = share.buffer_map;
        this._texture_map = share.texture_map;

        this._skins = skins;
        // ジョイントは索引で参照されるので、非表示のノードも含めて先に集める。
        // 親が複数あるノードは ModelAsset と同じく後に辿ったほうを使う。
        this._nodes = new Map();
        for ( const node of gltf_scene.root_nodes ) {
            this._collectNodeToScene( node, IDENTITY_MATRIX );
        }

        for ( var node of gltf_scene.root_nodes ) {
            this._addNode( node, IDENTITY_MATRIX );
        }
    }


    /**
     * @summary mapray.Primitive の配列を取得
     * @desc
     * transform プロパティはプリミティブ座標系からエンティティ座標系への変換になっている。
     * @type {mapray.Primitive[]}
     * @readonly
     */
    getPrimitives( options={} ) {
        return options.ridMaterial ? this._pickPrimitives : this._primitives;
    }


    /**
     * ノードを追加
     *
     * @param {mapray.gltf.Node} node  追加対象のノード
     * @param {mapray.Matrix}    ptos  親ノード座標系からシーン座標系への変換
     * @private
     */
    _addNode( node, ptos )
    {
        if ( node.visible === false ) {
            return;
        }

        var ntos = Builder._getNodeToScene( node, ptos );

        if ( node.mesh !== null ) {
            const mesh_to_scene = node.skin >= 0 ? this._getSkinToScene( node.skin, ntos ) : ntos;
            for ( var primitive of node.mesh.primitives ) {
                this._primitives.push( this._createPrimitive( primitive, mesh_to_scene, { ridMaterial: false } ) );
                this._pickPrimitives.push( this._createPrimitive( primitive, mesh_to_scene, { ridMaterial: true } ) );
            }
        }

        // 子孫の処理
        for ( var child of node.children ) {
            this._addNode( child, ntos );
        }
    }


    /**
     * node と子孫を、シーン座標系への変換とともに記録
     *
     * @param {mapray.gltf.Node} node  対象のノード
     * @param {mapray.Matrix}    ptos  親ノード座標系からシーン座標系への変換
     * @private
     */
    _collectNodeToScene( node, ptos )
    {
        const ntos = Builder._getNodeToScene( node, ptos );
        this._nodes.set( node.index, { node, ntos } );
        for ( const child of node.children ) {
            this._collectNodeToScene( child, ntos );
        }
    }


    /**
     * スキン付きメッシュの頂点座標系からシーン座標系への変換を取得
     *
     * ModelEntity はスキンで頂点を変形しない。そこで、ModelAsset (SkinnedMeshNode) が既定の姿勢で
     * 代表ジョイントに付いた頂点を置く位置と同じになるよう、そのジョイントの
     * ノード→シーン変換 × 逆バインド行列を使う。
     * スキンが読めないときは、ModelAsset と同じくスキンのないメッシュとして ntos を返す。
     *
     * @param  {number}        skin_index  skins 配列の索引
     * @param  {mapray.Matrix} ntos        メッシュのノード座標系からシーン座標系への変換
     * @return {mapray.Matrix}
     * @private
     */
    _getSkinToScene( skin_index, ntos )
    {
        const skin = this._skins[skin_index];
        const inverse_bind = skin !== undefined ? readInverseBindMatrices( skin ) : null;
        if ( inverse_bind === null ) {
            this._log( LogCode.PARSE_ERROR, "skin inverseBindMatrices",
                       "the inverseBindMatrices of glTF skin " + skin_index + " cannot be read; its meshes are drawn without the skin" );
            return ntos;
        }

        const root = this._findSkinRootJoint( skin );
        const jtos = this._nodes.get( skin.joints[root] )?.ntos;
        if ( jtos === undefined ) {
            this._log( LogCode.MISSING_REFERENCE, "skin joints",
                       "the root joint of glTF skin " + skin_index + " is not in the glTF scene; its meshes are drawn without the skin" );
            return ntos;
        }

        const ibm = GeoMath.createMatrix();
        for ( let i = 0; i < 16; ++i ) {
            ibm[i] = inverse_bind[root * 16 + i];
        }
        return GeoMath.mul_AA( jtos, ibm, GeoMath.createMatrix() );
    }


    /**
     * @param {mapray.gltf.Skin} skin
     * @return {number} joints 配列内の索引
     * @private
     */
    _findSkinRootJoint( skin )
    {
        if ( skin.skeleton < 0 ) {
            return 0;
        }
        const skeleton = this._nodes.get( skin.skeleton )?.node;
        if ( !skeleton ) {
            return -1;
        }

        // skeleton がジョイントでない場合、逆バインド行列を持つ最も近い子孫を使う。
        const indices = new Map( skin.joints.map( ( node_index, i ) => [node_index, i] ) );
        const queue = [skeleton];
        for ( let i = 0; i < queue.length; ++i ) {
            const node = queue[i];
            const index = indices.get( node.index );
            if ( index !== undefined ) {
                return index;
            }
            for ( const child of node.children ) {
                queue.push( child );
            }
        }
        return -1;
    }


    /**
     * node 座標系からシーン座標系の変換行列を取得
     *
     * @param  {mapray.gltf.Node} node  追加対象のノード
     * @param  {mapray.Matrix}    ptos  親ノード座標系からシーン座標系への変換行列
     * @return {mapray.Matrix}          node 座標系からシーン座標系の変換行列
     * @private
     */
    static
    _getNodeToScene( node, ptos )
    {
        var ntos = ptos;  // node 座標系からシーン座標系の変換

        var ntop = node.matrix;  // node 座標系から親ノード座標系の変換
        if ( ntop !== null ) {
            ntos = GeoMath.createMatrix();
            GeoMath.mul_AA( ptos, ntop, ntos );
        }

        return ntos;
    }


    /**
     * プリミティブを生成
     *
     * @param  {mapray.gltf.Primitive} iprim  入力プリミティブ
     * @param {mapray.Matrix}          ntos   ノード座標系からシーン座標系への変換
     * @return {mapray.Primitive}             出力プリミティブ
     * @private
     */
    _createPrimitive( iprim, ntos, opts={} )
    {
        var pbr_material = this._internPbrMaterial( iprim );
        for ( var name in iprim.attributes ) {
            if ( !( name in GLTF_VERTEX_ATTRIB_IDS ) ) {
                this._log( LogCode.UNSUPPORTED_FEATURE, name, "the vertex attribute " + name + " is not supported; it is not used for drawing" );
            }
        }
        var     mesh = buildMeshForPrimitive( this._glenv, this._buffer_map, iprim );
        var material = this._createMaterial( iprim, pbr_material, { ridMaterial: opts.ridMaterial } )
        var    oprim = new Primitive( this._glenv, mesh, material, GeoMath.createMatrix( ntos ) );

        oprim.pivot      = this._createMeshPivot( iprim );
        oprim.bbox       = this._createBoundingBox( iprim );
        oprim.properties = pbr_material;

        return oprim;
    }


    /**
     * マテリアルを生成
     *
     * primitive の属性 + material のテクスチャ有無で shader variant を決定し、
     * Scene 単位でキャッシュする (同じ variant は同じ Material インスタンスを使い回す)。
     *
     * @param  {mapray.gltf.Primitive} iprim         入力プリミティブ
     * @param  {mapray.PbrMaterial}    pbr_material  intern 済みマテリアル値
     * @return {mapray.EntityMaterial}               マテリアル
     * @private
     */
    _createMaterial( iprim, pbr_material, opts = {} )
    {
        const scene = this._mr_scene;

        const options = ModelMaterial.optionsFor( iprim.attributes ?? {}, pbr_material, scene.pbr_quality );
        // glTF の mode 4 / 5 / 6 が三角形
        options.flat_normal = !iprim.attributes?.NORMAL && iprim.mode >= 4;
        options.no_texcoord = !iprim.attributes?.TEXCOORD_0;
        if ( opts.ridMaterial ) {
            return ModelMaterial.internRidVariant( scene, options );
        }
        return ModelMaterial.internVariant( scene, options );
    }


    /**
     * メッシュ基点を生成
     *
     * @param  {mapray.gltf.Primitive} iprim  入力プリミティブ
     * @return {?mapray.Vector3}              メッシュ基点
     * @private
     */
    _createMeshPivot( iprim )
    {
        var pivot = null;
        var  bbox = this._createBoundingBox( iprim );

        if ( bbox !== null ) {
            pivot = GeoMath.createVector3();
            // 境界箱の中点
            for ( var i = 0; i < 3; ++i ) {
                pivot[i] = (bbox[0][i] + bbox[1][i]) / 2;
            }
        }

        return pivot;
    }


    /**
     * 境界箱を生成
     *
     * @param  {mapray.gltf.Primitive} iprim  入力プリミティブ
     * @return {?mapray.Vector3[]}            境界箱
     * @private
     */
    _createBoundingBox( iprim )
    {
        return positionBounds( iprim );
    }


    /**
     * プリミティブが参照する PbrMaterial を取得
     *
     * (コンテナ, glTF material 索引) 単位で Scene の ResourceCache に intern し、
     * 同じ material を参照するプリミティブは同一インスタンスを共有する。
     *
     * @param  {mapray.gltf.Primitive} iprim  入力プリミティブ
     * @return {mapray.PbrMaterial}
     * @private
     */
    _internPbrMaterial( iprim )
    {
        const material = iprim.material;
        const index = (material !== null) ? material.index : -1;  // -1 = glTF の既定マテリアル

        return this._mr_scene.resource_cache.internPbrMaterial(
            this._container, index, () => createPbrMaterialFromGltf( this._glenv, this._texture_map, material,
                ( code, feature, message ) => this._log( code, feature, message ) ) );
    }


    /** ModelEntity はログの対象 (Node / ModelAsset) にならないので、シーン全体の問題としてログにする */
    _log( code, feature, message )
    {
        this._mr_scene.log( new MaprayError( code, message, { feature, source: LogSource.GLTF } ) );
    }

}


// gltf.Primitive.mode -> mapray.Mesh.DrawMode
// 型を文字列の表と明示する。推論に任せると d.ts が @internal の Mesh.DrawMode を参照して壊れる
/** @type {Readonly<Record<number, string>>} */
Builder._DrawMode = {
    0: Mesh.DrawMode.POINTS,
    1: Mesh.DrawMode.LINES,
    2: Mesh.DrawMode.LINE_LOOP,
    3: Mesh.DrawMode.LINE_STRIP,
    4: Mesh.DrawMode.TRIANGLES,
    5: Mesh.DrawMode.TRIANGLE_STRIP,
    6: Mesh.DrawMode.TRIANGLE_FAN
};


// gltf.Accessor.type -> 要素数
Builder._NumComponents = {
    'SCALAR': 1,
    'VEC2':   2,
    'VEC3':   3,
    'VEC4':   4
};


// gltf.Accessor.componentType -> mapray.Mesh.ComponentType
// 型を文字列の表と明示する (_DrawMode と同じ理由)
/** @type {Readonly<Record<number, string>>} */
Builder._ComponentType = {
    5120: Mesh.ComponentType.BYTE,
    5121: Mesh.ComponentType.UNSIGNED_BYTE,
    5122: Mesh.ComponentType.SHORT,
    5123: Mesh.ComponentType.UNSIGNED_SHORT,
    5124: Mesh.ComponentType.INT,
    5125: Mesh.ComponentType.UNSIGNED_INT,
    5126: Mesh.ComponentType.FLOAT
};


// gltf.Primitive.attributes のキー -> 頂点属性 ID (ModelContainer / ModelAsset 共用)
export const GLTF_VERTEX_ATTRIB_IDS = {
    'POSITION':   "a_position",
    'NORMAL':     "a_normal",
    'TANGENT':    "a_tangent",
    'TEXCOORD_0': "a_texcoord",
    'TEXCOORD_1': "a_texcoord1",
    'COLOR_0':    "a_color"
};

Builder._VertexAttribId = GLTF_VERTEX_ATTRIB_IDS;


/**
 * gltf.Primitive から mapray.Mesh を生成 (ModelContainer / ModelAsset 共用)
 *
 * sphere_map を与えたときだけ POSITION から境界球を求める。同じ POSITION アクセサの球は
 * sphere_map に記録して使い回す。
 *
 * @param  {mapray.GLEnv}          glenv
 * @param  {Map}                   buffer_map        gltf.Buffer -> MeshBuffer (呼び出し側単位の共有)
 * @param  {mapray.gltf.Primitive} iprim             入力プリミティブ
 * @param  {object}                [vertex_attrib_ids]  属性名 -> 頂点属性 ID (既定は Builder._VertexAttribId)
 * @param  {Map}                   [sphere_map]      POSITION の gltf.Accessor -> { num_vertices, sphere }
 * @return {mapray.Mesh}
 * @private
 */
export function buildMeshForPrimitive( glenv, buffer_map, iprim, vertex_attrib_ids = Builder._VertexAttribId, sphere_map )
{
    var mesh = buildMeshForPrimitiveRaw( glenv, buffer_map, iprim, vertex_attrib_ids, sphere_map );
    var bounds = positionBounds( iprim );
    if ( bounds !== null ) {
        mesh.bounding_box = bounds;
    }
    return mesh;
}


/**
 * POSITION の境界箱 (メッシュ座標系)。accessor.min / max から作り、無ければ null。
 *
 * 正規化された整数 (KHR_mesh_quantization) の min / max は量子化された整数で書かれているので、
 * GPU が読む値と同じ [-1, 1] / [0, 1] へ戻す。正規化しない整数はその値がメッシュ座標。
 *
 * @param  {mapray.gltf.Primitive} iprim  入力プリミティブ
 * @return {?mapray.Vector3[]}            [min, max]
 * @internal
 */
export function positionBounds( iprim )
{
    var attrib = iprim.attributes['POSITION'];
    if ( attrib === undefined || attrib.min === null || attrib.max === null ) {
        return null;
    }
    var scale = attrib.normalized ? NORMALIZED_SCALE[attrib.componentType] : 1;
    if ( scale === undefined ) {
        return null;
    }
    var bounds = [ GeoMath.scale3( scale, attrib.min, GeoMath.createVector3() ),
                   GeoMath.scale3( scale, attrib.max, GeoMath.createVector3() ) ];
    if ( attrib.normalized ) {
        // 符号付きの最小値 (-128 / -32768) は c / 127 では -1 を下回る。WebGL は max( c / 127, -1 ) で読む
        for ( var b of bounds ) {
            for ( var i = 0; i < 3; ++i ) {
                b[i] = Math.max( b[i], -1 );
            }
        }
    }
    return bounds;
}


// 正規化された整数を [-1, 1] / [0, 1] へ戻す係数 (KHR_mesh_quantization の符号化)。
var NORMALIZED_SCALE = {
    5120: 1 / 127,      // BYTE
    5121: 1 / 255,      // UNSIGNED_BYTE
    5122: 1 / 32767,    // SHORT
    5123: 1 / 65535,    // UNSIGNED_SHORT
};



function buildMeshForPrimitiveRaw( glenv, buffer_map, iprim, vertex_attrib_ids, sphere_map )
{
    var num_vertices = calcNumVertices( iprim );
    var init = new Mesh.Initializer( Builder._DrawMode[iprim.mode], num_vertices );

    var attributes = iprim.attributes;
    var position_source = null;
    for ( var name in attributes ) {
        var source = addAttribToInit( glenv, buffer_map, init, vertex_attrib_ids[name] || name, attributes[name], name.startsWith( 'JOINTS_' ) );
        if ( name === 'POSITION' ) position_source = source;
    }

    var position = attributes['POSITION'];
    var   cached = ( sphere_map !== undefined && position !== undefined ) ? sphere_map.get( position ) : undefined;
    // 頂点数は全属性の最小なので、同じアクセサでも頂点数が違えば包む範囲が違う
    var   reused = cached !== undefined && cached.num_vertices === num_vertices;
    if ( sphere_map !== undefined && position !== undefined && !reused ) {
        // Draco・meshopt・sparse の展開とバイトオーダーの修正は済んでいて、GPU へ渡すものと同じ
        init.setPositionSource( position_source );
    }

    var indices = iprim.indices;
    if ( indices !== null ) {
        addIndexToInit( glenv, buffer_map, init, indices );
    }

    var mesh = new Mesh( glenv, init );
    if ( reused ) {
        mesh.bounding_sphere = cached.sphere;
    }
    else if ( sphere_map !== undefined && position !== undefined ) {
        sphere_map.set( position, { num_vertices: num_vertices, sphere: mesh.bounding_sphere } );
    }
    return mesh;
}


/**
 * 頂点数を計算 (全属性のアクセサ数の最小値)
 * @private
 */
function calcNumVertices( iprim )
{
    var attributes = iprim.attributes;

    var counts = [];

    for ( var name in attributes ) {
        var accessor = attributes[name];
        counts.push( accessor.count );
    }

    return Math.min.apply( null, counts );
}


/**
 * リパックした頂点属性の MeshBuffer -> その元のバイト列 (包含球を GPU と同じ配置で読むため)
 * @private
 */
const PACKED_SOURCES = new WeakMap();


/**
 * 頂点属性をイニシャライザに追加
 * @param {boolean} integer  シェーダが整数として読む属性 (JOINTS_n)。詰め直さない
 * @return {ArrayBuffer} 追加した属性の MeshBuffer を作ったバイト列
 * @private
 */
function addAttribToInit( glenv, buffer_map, init, id, accessor, integer )
{
    var num_components = Builder._NumComponents[accessor.type];
    var component_type = Builder._ComponentType[accessor.componentType];

    // KHR_mesh_quantization の SHORT の VEC3 や正規化しない整数は WebGPU の頂点フォーマットに無く、Mesh が両方のバックエンドで
    // 例外にする。3D Tiles と同じ規則でリパックする (リパックしたバッファは buffer_map が持ち、同じ寿命で破棄する)
    // JOINTS_n は整数のまま読む (WGSL は vec4<u32>)。4 成分の 8・16 bit なので WebGPU の形にもある
    var packing = integer ? null : vertexAttributePacking( component_type, num_components, accessor.normalized === true );
    if ( packing !== null && ( packing.component_type !== component_type || packing.num_components !== num_components ) ) {
        var packed_buffer = buffer_map.get( accessor );
        if ( packed_buffer === undefined ) {
            var view = accessor.bufferView;
            var packed = packVertexAttribute( {
                element_count: accessor.count,
                normalized:    accessor.normalized === true,
                buffer: {
                    binary:         view.buffer.binary,
                    byte_offset:    view.byteOffset + accessor.byteOffset,
                    byte_stride:    view.byteStride || num_components * componentTypeByteSize( component_type ),
                    num_components: num_components,
                    component_type: component_type,
                },
            } );
            packed_buffer = new MeshBuffer( glenv, packed.buffer, { target: MeshBuffer.Target.ATTRIBUTE } );
            buffer_map.set( accessor, packed_buffer );
            PACKED_SOURCES.set( packed_buffer, packed.buffer );
        }
        init.addAttribute( id, packed_buffer, packing.num_components, packing.component_type, {
            normalized:  accessor.normalized === true,
            byte_stride: packing.num_components * componentTypeByteSize( packing.component_type ),
            byte_offset: 0,
        } );
        return PACKED_SOURCES.get( packed_buffer );
    }

    var buffer = findMeshBuffer( glenv, buffer_map, accessor.bufferView.buffer, MeshBuffer.Target.ATTRIBUTE );

    var options = {
        normalized:  accessor.normalized,
        byte_stride: accessor.bufferView.byteStride,
        byte_offset: accessor.bufferView.byteOffset + accessor.byteOffset
    };

    init.addAttribute( id, buffer, num_components, component_type, options );
    return accessor.bufferView.buffer.binary;
}


/**
 * インデックスをイニシャライザに追加
 * @param {Mesh.Initializer} init
 * @private
 */
function addIndexToInit( glenv, buffer_map, init, accessor )
{
    if ( accessor.componentType === 5121 ) {
        // WebGPU に 8 bit のインデックスは無いので、両方のバックエンドが同じものを描くよう 16 bit に広げる (buffer_map が持ち、同じ寿命で破棄する)
        var widened = buffer_map.get( accessor );
        const needs_source = init.needs_index_source;
        let values = null;
        if ( widened === undefined || needs_source ) {
            values = new Uint16Array( new Uint8Array( accessor.bufferView.buffer.binary, accessor.bufferView.byteOffset + accessor.byteOffset, accessor.count ) );
        }
        if ( widened === undefined ) {
            widened = new MeshBuffer( glenv, values, { target: MeshBuffer.Target.INDEX } );
            buffer_map.set( accessor, widened );
        }
        init.addIndex( widened, accessor.count, Mesh.ComponentType.UNSIGNED_SHORT, needs_source ? { source: values } : undefined );
        return;
    }

    var buffer = findMeshBuffer( glenv, buffer_map, accessor.bufferView.buffer, MeshBuffer.Target.INDEX );

    var num_indices = accessor.count;
    var        type = Builder._ComponentType[accessor.componentType];

    var options = {
        byte_offset: accessor.bufferView.byteOffset + accessor.byteOffset
    };
    if ( init.needs_index_source ) {
        options.source = accessor.bufferView.buffer.binary;
    }

    init.addIndex( buffer, num_indices, type, options );
}


/**
 * MeshBuffer インスタンスを検索 (なければ生成して buffer_map に登録)
 * @private
 */
function findMeshBuffer( glenv, buffer_map, buffer, target )
{
    var meshBuffer = buffer_map.get( buffer );
    if ( meshBuffer === undefined ) {
        meshBuffer = new MeshBuffer( glenv, buffer.binary, { target: target } );
        buffer_map.set( buffer, meshBuffer );
    }

    return meshBuffer;
}


/**
 * gltf.Material から PbrMaterial を生成 (ModelContainer / ModelAsset 共用)
 *
 * @param  {mapray.GLEnv}          glenv
 * @param  {Map}                   texture_map  gltf.Texture -> { linear, srgb } の Texture (呼び出し側単位の共有)
 * @param  {?mapray.gltf.Material} material     glTF material (null は既定マテリアル)
 * @param  {function}              log          テクスチャの問題のログの出力先 ( code, feature, message )
 * @return {mapray.PbrMaterial}
 * @private
 */
export function createPbrMaterialFromGltf( glenv, texture_map, material, log )
{
    if ( material === null ) {
        // glTF の既定マテリアル
        return new PbrMaterial();
    }

    // 色のテクスチャ (glTF では sRGB) は sRGB 形式で上げ、復号とフィルタリングを GPU に任せる
    const textureRef = texinfo => createTextureRef( glenv, texture_map, texinfo, false, log );
    const colorRef   = texinfo => createTextureRef( glenv, texture_map, texinfo, true, log );
    // A チャンネルだけ読む欄が色の欄と同じ画像なら sRGB の 1 枚を共有する (sRGB 形式でも A は復号されない)
    const alphaRef   = ( texinfo, color_texinfo ) =>
        createTextureRef( glenv, texture_map, texinfo, texinfo !== null && color_texinfo !== null && texinfo.texture === color_texinfo.texture, log );

    const pbrMR = material.pbrMetallicRoughness;

    const options = {
        base_color: pbrMR.baseColorFactor,
        metallic:   pbrMR.metallicFactor,
        roughness:  pbrMR.roughnessFactor,
        emissive:   material.emissiveFactor,
        alpha_mode:   material.alphaMode,
        alpha_cutoff: material.alphaCutoff,
        double_sided: material.doubleSided,
        base_color_texture:         colorRef( pbrMR.baseColorTexture ),
        metallic_roughness_texture: textureRef( pbrMR.metallicRoughnessTexture ),
        normal_texture:    textureRef( material.normalTexture ),
        occlusion_texture: textureRef( material.occlusionTexture ),
        emissive_texture:  colorRef( material.emissiveTexture ),
        unlit: !!material.commonData.getExtensions( "KHR_materials_unlit" ),
        emissive_strength: material.emissiveStrength,
        ior:               material.ior,
        specular:          material.specularFactor,
        specular_color:    material.specularColorFactor,
        specular_texture:       alphaRef( material.specularTexture, material.specularColorTexture ),
        specular_color_texture: colorRef( material.specularColorTexture ),
        diffuse_roughness:         material.diffuseRoughnessFactor,
        diffuse_roughness_texture: textureRef( material.diffuseRoughnessTexture ),
        transmission:              material.transmissionFactor,
        transmission_texture:      textureRef( material.transmissionTexture ),
        dispersion:                material.dispersion,
    };

    // clearcoat / sheen / iridescence は「層が有効な値」のときだけ生成する
    // (factor 0 / 色 0 は glTF 仕様で層なしと同じ。shader variant の判定と一致)
    if ( material.clearcoatFactor > 0.0 ) {
        options.clearcoat = {
            factor:    material.clearcoatFactor,
            roughness: material.clearcoatRoughnessFactor,
            texture:           textureRef( material.clearcoatTexture ),
            roughness_texture: textureRef( material.clearcoatRoughnessTexture ),
            normal_texture:    textureRef( material.clearcoatNormalTexture ),
        };
    }

    const sc = material.sheenColorFactor;
    if ( sc[0] > 0.0 || sc[1] > 0.0 || sc[2] > 0.0 ) {
        options.sheen = {
            color:     GeoMath.createVector3f( sc ),
            roughness: material.sheenRoughnessFactor,
            color_texture:     colorRef( material.sheenColorTexture ),
            roughness_texture: alphaRef( material.sheenRoughnessTexture, material.sheenColorTexture ),
        };
    }

    if ( material.iridescenceFactor > 0.0 ) {
        options.iridescence = {
            factor: material.iridescenceFactor,
            ior:    material.iridescenceIor,
            thickness_minimum: material.iridescenceThicknessMinimum,
            thickness_maximum: material.iridescenceThicknessMaximum,
            texture:           textureRef( material.iridescenceTexture ),
            thickness_texture: textureRef( material.iridescenceThicknessTexture ),
        };
    }

    // 厚み 0 は薄い面 (volume なし) と同じ
    if ( material.thicknessFactor > 0.0 ) {
        options.volume = {
            thickness:            material.thicknessFactor,
            thickness_texture:    textureRef( material.thicknessTexture ),
            attenuation_distance: material.attenuationDistance,
            attenuation_color:    GeoMath.createVector3f( material.attenuationColor ),
        };
    }

    if ( material.anisotropyStrength > 0.0 ) {
        options.anisotropy = {
            strength: material.anisotropyStrength,
            rotation: material.anisotropyRotation / GeoMath.DEGREE,
            texture:  textureRef( material.anisotropyTexture ),
        };
    }

    return new PbrMaterial( options );
}


/**
 * glTF の texCoord を PbrMaterial が受け付ける 0 か 1 にする。それ以外は TEXCOORD_0 で描くことをログに出す
 * @private
 */
function supportedTexCoord( tex_coord, log )
{
    if ( tex_coord === 0 || tex_coord === 1 ) {
        return tex_coord;
    }
    if ( Number.isInteger( tex_coord ) && tex_coord >= 2 ) {
        log( LogCode.UNSUPPORTED_FEATURE, "TEXCOORD_" + tex_coord,
             "a texture uses TEXCOORD_" + tex_coord + ", which is not supported; it is drawn with TEXCOORD_0" );
    }
    else {
        log( LogCode.INVALID_VALUE, "texCoord",
             "a texture has texCoord " + String( tex_coord ) + ", which is not a TEXCOORD set; it is drawn with TEXCOORD_0" );
    }
    return 0;
}


/**
 * gltf.TextureInfo から PbrMaterial.TextureRef を生成
 * @private
 */
function createTextureRef( glenv, texture_map, texinfo, srgb, log )
{
    if ( texinfo === null ) {
        return null;
    }

    if ( texinfo.texture.source === undefined ) {
        // 画像を外したテクスチャ。理由は読み込み (gltf.Texture・gltf.Context) がログに出している
        return null;
    }

    if ( !texinfo.texture.source.image ) {
        // 画像が使えないときは参照なしにして ModelMaterial の白テクスチャに委ねる
        log( LogCode.MISSING_REFERENCE, "white texture", "a glTF texture has no available image; a white texture is used" );
        return null;
    }

    const ref = {
        texture:   findTexture( glenv, texture_map, texinfo.texture, srgb, log ),
        tex_coord: supportedTexCoord( texinfo.texCoord, log ),
    };

    if ( texinfo.hasUvTransform ) {
        ref.transform = {
            offset:   texinfo.uvOffset,
            rotation: texinfo.uvRotation / GeoMath.DEGREE,
            scale:    texinfo.uvScale,
        };
    }

    if ( texinfo instanceof NormalTextureInfo ) {
        ref.scale = texinfo.scale;
    }
    else if ( texinfo instanceof OcclusionTextureInfo ) {
        ref.strength = texinfo.strength;
    }

    return ref;
}


/**
 * gltf.Texture から mapray.Texture を検索 (なければ生成して texture_map に登録)
 *
 * 同じ gltf.Texture を色とデータの両方から参照しても、内部形式が違うので別の Texture にする。
 * @private
 */
function findTexture( glenv, texture_map, itexture, srgb, log )
{
    itexture = sharedTextureOf( glenv, texture_map, itexture );
    var entry = texture_map.get( itexture );
    if ( entry === undefined ) {
        entry = { linear: null, srgb: null };
        texture_map.set( itexture, entry );
    }
    var key = srgb ? "srgb" : "linear";

    if ( entry[key] === null ) {
        logOversizedImage( glenv.device.limits.max_texture_dimension_2d, itexture, log );
        entry[key] = new Texture( glenv, itexture.source.image, {
            sampler: samplerStateOf( itexture ),
            flip_y:  false,  // glTF のテクスチャ座標は左上が原点なので画像を反転しない
            srgb:    srgb,
        } );
    }

    return entry[key];
}


/**
 * `gltf.Texture` のサンプラ状態
 *
 * glTF はフィルタの既定値を実装に任せている。モデルは一般用途のテクスチャと同じくミップマップを使う。
 * 不正な値は gltf.Context が sampler を読むときに知らせている。
 * @private
 */
function samplerStateOf( itexture )
{
    var sampler = itexture.sampler;
    return gltfSamplerState( SamplerState.TRILINEAR_REPEAT, {
        mag_filter: sampler.magFilter,
        min_filter: sampler.minFilter,
        wrap_s:     sampler.wrapS,
        wrap_t:     sampler.wrapT,
    } );
}


/**
 * `texture_map` 内に同一画像かつデフォルト値補完後のサンプラー設定が一致する `gltf.Texture` が存在すればそれを返す
 *
 * glTF ローダーは JSON 上のサンプラー定義に基づいて画像の共有を判定するため、サンプラー未指定と既定値の明示指定は
 * 別の `gltf.Texture` インスタンスになる。既定のフィルタ設定は利用側によって異なる (3D Tiles はミップマップを使用しない) ため、
 * ローダー側ではなくここで名寄せする。マテリアル生成時にのみ実行される。
 * @private
 */
function sharedTextureOf( glenv, texture_map, itexture )
{
    if ( texture_map.has( itexture ) ) return itexture;
    var mine = samplerStateOf( itexture ).key;
    for ( var other of texture_map.keys() ) {
        if ( other.source === itexture.source && samplerStateOf( other ).key === mine ) {
            return other;
        }
    }
    return itexture;
}


/**
 * findTexture が作るテクスチャの、GPU の上限を超える寸法をログにする
 *
 * Texture は寸法を検査せず GL へ渡す。範囲外だと GL エラーにならず、黒いテクスチャになる。
 * @private
 */
function logOversizedImage( max_size, itexture, log )
{
    const image = itexture.source.image;
    if ( image.width > max_size || image.height > max_size ) {
        log( LogCode.EXCEEDED_LIMIT, "MAX_TEXTURE_SIZE",
                "glTF image " + itexture.source.index + " is " + image.width + "x" + image.height
                + ", larger than MAX_TEXTURE_SIZE " + max_size + "; it may be drawn black" );
    }
}


export default ModelContainer;
