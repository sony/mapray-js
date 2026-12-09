import Loader from "./Loader";
import Scene from "./Scene";
import Resource, { URLResource } from "./Resource";
import Node from "./Node";
import MeshNode from "./MeshNode";
import SkinnedMeshNode from "./SkinnedMeshNode";
import InstancedMeshNode, { PartSlot } from "./InstancedMeshNode";
import MorphTargetTexture, { MAX_MORPH_TARGETS } from "./MorphTargetTexture";
import type { MorphTargetData } from "./MorphTargetTexture";
import type GLEnv from "./GLEnv";
import PointLight from "./PointLight";
import SpotLight from "./SpotLight";
import DirectionalLight from "./DirectionalLight";
import CameraNode from "./CameraNode";
import Mesh from "./Mesh";
import type MeshBuffer from "./MeshBuffer";
import type Texture from "./Texture";
import PbrMaterial from "./PbrMaterial";
import type MaterialHook from "./MaterialHook";
import ModelContainer, { buildMeshForPrimitive, createPbrMaterialFromGltf, GLTF_VERTEX_ATTRIB_IDS } from "./ModelContainer";
import GltfTool from "./gltf/Tool";
import { MeshoptDecoder } from "./wasm/meshopt_decoder.js";
import Ktx2Transcoder from "./gltf/Ktx2Transcoder";
import { loadGltfBody, isGlbUrl, toGltfLoadError, createGltfLogger } from "./GltfBody";
import Time from "./animation/Time";
import Type from "./animation/Type";
import Updater from "./animation/Updater";
import Curve from "./animation/Curve";
import KFLinearCurve from "./animation/KFLinearCurve";
import KFStepCurve from "./animation/KFStepCurve";
import KFQuatLinearCurve from "./animation/KFQuatLinearCurve";
import KFCubicSplineCurve from "./animation/KFCubicSplineCurve";
import BindingBlock from "./animation/BindingBlock";
import GeoMath, { Matrix, Vector3, Vector4 } from "./GeoMath";
import { MaprayError, LogCode, LogSource, markOnce } from "./MaprayError";
import { readFloatAccessor, readInverseBindMatrices } from "./gltf/readFloatAccessor";


/**
 * glTF モデルアセットの読み込みとインスタンス生成
 *
 * glTF モデルデータを読み込み、シーングラフに追加可能なノードサブツリーを
 * 生成する。glTF (`.gltf`) と glTF-Binary (`.glb`) の双方に対応する。
 * {@link load} の完了後に {@link createInstance} を任意の回数呼び出すことができ、
 * 生成されたインスタンス間で GPU リソース ({@link ModelMesh} 等) および
 * {@link PbrMaterial} が共有される (ノード階層はインスタンスごとに独立して生成される)。共有 GPU リソースは {@link dispose} で解放する。
 *
 * ```ts
 * const asset = new mapray.ModelAsset( viewer.scene, "./car.gltf" );
 * await asset.load();
 * const car = asset.createInstance();
 * anchor.addChild( car );
 * ```
 *
 * アニメーションは {@link bindAnimation} でインスタンスのノードにバインドし、
 * アプリケーション側で {@link mapray.animation.Updater.update} に時刻を与えて
 * 駆動する。マテリアルバリアント (`KHR_materials_variants`) は {@link setMaterialVariant} で
 * インスタンスごとに切り替えられる。
 *
 * 同一モデルを多数配置する場合は {@link createInstancedNode} で
 * {@link InstancedMeshNode} を生成できる。
 *
 * 読み込み失敗時は {@link load} が reject されるとともに、{@link Viewer.addEventListenerForLog} にも
 * この `ModelAsset` を対象としてログが通知される (キャンセル時はログ通知されない)。未対応の拡張・機能や、サンプラ数上限により縮退した機能についても同様にログが通知される。
 *
 * テクスチャの画像を取得または復号できないときは、{@link load} を失敗させない。`KHR_texture_basisu`・`EXT_texture_webp`・`EXT_texture_avif` の画像で、
 * テクスチャが代わりの画像 (`texture.source`) を持てばそれを使い、無ければそのテクスチャを使わずに係数だけで描く。
 * どちらも warning のログ (取得の失敗は `fetch_error`、復号の失敗は `parse_error`) で通知する。
 */
class ModelAsset extends Loader {

    // glTF の既定シーン (load 完了までは null)
    private _entry_scene: GltfScene | null;

    // dispose() 済みかどうか (LOADED での dispose は this.status を変えない。resource.cancel() は共有 Resource を abort するため、読み込み中以外は呼ばない)
    private _disposed: boolean;

    // glTF mesh 索引 -> プリミティブ毎の共有 Mesh / PbrMaterial
    private readonly _shared_primitives: Map<number, SharedPrimitive[]>;

    // 共有 Mesh が参照する頂点・索引のバッファ (gltf.Buffer -> MeshBuffer)。Mesh はこれを所有しない
    private readonly _mesh_buffers: Map<object, MeshBuffer>;

    // マテリアルのテクスチャ (gltf.Texture -> 内部形式ごとの Texture)
    private readonly _textures: Map<object, { linear: Texture | null; srgb: Texture | null }>;

    private _clips: Clip[];

    private _animation_names: string[];

    // glTF skins の索引順 (非対応データの skin は null)
    private _skins: ( SkinData | null )[];

    private _lights: GltfLight[];

    private _cameras: GltfCamera[];

    private _material_variant_names: string[];

    private readonly _materials_by_index: Map<number, PbrMaterial>;

    private readonly _light_nodes: Map<number, number[]>;

    private readonly _camera_nodes: Map<number, number[]>;

    // glTF のノード索引 -> そのメッシュのモーフターゲット数 (weights チャンネルの出力の刻み)
    private readonly _morph_targets_by_node: Map<number, number>;

    private readonly _read_lights: boolean;

    // createInstance が返したノード -> インスタンス情報
    private readonly _instances: WeakMap<Node, InstanceRecord>;

    // createInstancedNode が返したノード (getNode / bindAnimation の対象外)
    private readonly _instanced_nodes: WeakSet<Node>;

    // マテリアルのパラメータ -> updater -> その updater でバインドしているインスタンス数とカーブ。マテリアルはインスタンス間で共有するため、数が 0 になるまで解除しない
    private readonly _material_binds: Map<BindingBlock, Map<string, Map<Updater, { count: number; curve: Curve }>>>;


    /**
     * `resource` で指定した glTF モデルの読み込みを準備する。実際の読み込みは
     * {@link load} で開始する。
     *
     * @param scene     読み込み先のシーン
     * @param resource  モデルリソース (`.gltf` または `.glb`。文字列の場合は URL として解釈される)
     * @param options   オプション集合
     */
    constructor( scene: Scene, resource: string | Resource, options: ModelAsset.Option = {} )
    {
        let actualResource: Resource;
        if ( resource instanceof Resource ) {
            actualResource = resource;
        }
        else if ( typeof resource === "string" ) {
            actualResource = new URLResource( resource, {
                type: isGlbUrl( resource ) ? Resource.Type.BINARY : Resource.Type.JSON,
                transform: options.transform,
            } );
        }
        else {
            throw new Error( "Unsupported Resource: " + resource );
        }

        super( scene, actualResource, { onLoad: options.onLoad } );

        this._entry_scene = null;
        this._disposed = false;
        this._shared_primitives = new Map();
        this._mesh_buffers = new Map();
        this._textures = new Map();
        this._clips = [];
        this._animation_names = [];
        this._skins = [];
        this._lights = [];
        this._cameras = [];
        this._material_variant_names = [];
        this._materials_by_index = new Map();
        this._light_nodes = new Map();
        this._camera_nodes = new Map();
        this._morph_targets_by_node = new Map();
        this._read_lights = options.lights ?? true;
        this._instances = new WeakMap();
        this._instanced_nodes = new WeakSet();
        this._material_binds = new Map();
    }


    /**
     * モデルに含まれるアニメーションクリップ名の配列
     *
     * glTF の `animations` 配列の順となり、名前を持たないクリップはインデックスの 10 進文字列となる。
     * 同名のクリップが複数存在する場合は、名前指定のメソッドでは先頭のクリップが参照される。
     * {@link load} 完了前は空配列を返す。
     */
    get animation_names(): ReadonlyArray<string> { return this._animation_names; }


    /**
     * アニメーションクリップの再生時間 (単位: 秒)
     *
     * クリップ内の全チャネルにおけるキーフレーム時刻の最大値を返す (キーフレームがない場合は 0)。
     * ループ再生の周期算出などに使用できる。
     *
     * @param name  クリップ名 ({@link animation_names} の要素)
     *
     * @throws Error  `name` に対応するクリップが存在しない場合、または {@link dispose} 済みの場合
     */
    getAnimationDuration( name: string ): number
    {
        this._checkNotDisposed();
        const clip = this._clips.find( c => c.name === name );
        if ( clip === undefined ) {
            throw new Error( "unknown animation name: " + name );
        }
        return clip.duration;
    }


    /**
     * モデルに含まれるマテリアルバリアント (`KHR_materials_variants`) 名の配列
     *
     * glTF の `variants` 配列の順。{@link load} 完了前は空配列を返す。
     */
    get material_variant_names(): ReadonlyArray<string> { return this._material_variant_names; }


    /**
     * モデルのインスタンスを生成する
     *
     * glTF のデフォルトシーンのノード階層を複製した新しいノードサブツリーを生成し、
     * そのルートノードを返す。各ノードは glTF のノード名およびローカル変換 (TRS) を引き継ぐ。
     * `KHR_lights_punctual` のライトを持つ glTF ノードは、そのノード自体が
     * {@link PointLight} / {@link SpotLight} / {@link DirectionalLight} として生成される
     * ({@link ModelAsset.Option.lights} が `false` の場合は読み込まない)。透視投影カメラを持つ glTF ノードは
     * {@link CameraNode} となる (ライトとカメラの双方を持つ場合はライトが優先される。{@link createInstancedNode} では生成されない)。
     * メッシュを持つ glTF ノードには、プリミティブごとの {@link MeshNode} (skin を持つ場合は
     * {@link SkinnedMeshNode}) が子ノードとして追加される。`EXT_mesh_gpu_instancing` を持つノードには
     * 代わりに、プリミティブをパーツとする幾何誤差 0 の単一レベルを持つ無名の {@link InstancedMeshNode}
     * が子ノードとして追加され、拡張の `TRANSLATION` / `ROTATION` / `SCALE` がインスタンス変換行列、`_COLOR_0` が
     * インスタンスカラー、それ以外の最初のカスタム属性 (`_` 始まり) がカスタムインスタンス属性 `"value"` (4 成分 float。`SCALAR`・`VEC2`・`VEC3` は
     * 不足成分を 0 で埋め、正規化整数は浮動小数点数へ展開される。{@link MaterialHook} からは `instance_attributes: [ { name: "value", size: 4 } ]` を宣言して
     * `instance_value` として参照可能) となる。
     * ピック時にはこの無名の `InstancedMeshNode` が返される場合がある。法線はインスタンス行列で直接変換されるため、非一様スケールを持つ
     * インスタンスではライティングの法線が歪む。また `SCALE` の成分の積が負の反転インスタンスでは頂点のワインディング順序が反転されないため、片面マテリアルの
     * 表面が背面としてカリングされる ({@link InstancedMeshNode.setInstanceTransform} と同様。このメソッドが
     * インスタンスを組み立てるときに、glTF ノードごとに 1 回 `unsupported_feature` を通知する)。
     * 拡張の `TRANSLATION` / `ROTATION` / `SCALE` の accessor の型が拡張の決まりと違う場合は、`parse_error` を通知してメッシュを 1 回だけ描く。
     * glTF がシーンを持たない場合は、どのノードの子でもないノードを最上位にしたノード階層を複製する。ノードも持たない場合は、メッシュごとに無名でローカル変換が単位行列のノードを最上位に並べ (モーフターゲットの重みはメッシュの `weights`)、メッシュも無ければ空の `Node` を返す。`ModelMesh` と `PbrMaterial` はインスタンス間で共有される。
     *
     * @return インスタンスのルートノード
     *
     * @throws Error  読み込みが完了していない場合、または {@link dispose} 済みの場合
     */
    createInstance(): Node
    {
        const entry = this._entry_scene;
        if ( this._disposed || this.status !== Loader.Status.LOADED || entry === null ) {
            throw new Error( "model is not loaded" );
        }

        const record: InstanceRecord = {
            by_index: new Map(),
            by_name: new Map(),
            bound: new Map(),
            mesh_nodes: [],
            instanced_parts: [],
        };

        // メッシュはジョイント参照が全ノード生成後に解決できるよう後段で付ける
        const mesh_items: MeshItem[] = [];

        const root = new Node();
        for ( const gnode of entry.root_nodes ) {
            root.addChild( this._createNodeRecur( gnode, record, mesh_items ) );
        }
        for ( const item of mesh_items ) {
            this._attachMeshNodes( item, record );
        }

        this._instances.set( root, record );
        return root;
    }


    /**
     * モデルを多数のインスタンスとして描画する {@link InstancedMeshNode} を生成する
     *
     * glTF のデフォルトシーン内の全プリミティブをそれぞれ 1 つのパーツ ({@link InstancedMeshNode.Part}) とし、
     * 幾何誤差 0 の単一レベルにまとめた {@link InstancedMeshNode} を返す。各パーツの `transform` にはプリミティブのモデルルート相対行列
     * (glTF ノード階層の合成変換) が設定され、インスタンス変換行列はモデルルートのローカル空間から `InstancedMeshNode` のローカル空間への変換となる。
     * `options.levels` を指定すると、このレベルの後続として追加登録される (低詳細モデルのレベルは別の `ModelAsset` の {@link createParts} で作成できる)。
     * `options.attributes` はノードのカスタムインスタンス属性となる。
     *
     * このノードに対しては {@link bindAnimation}・{@link setMaterialVariant}・{@link getNode} は使用できず、スキニング (`skin`) を持つモデルからは生成できない。
     * モーフターゲットは無視される ({@link Viewer.addEventListenerForLog} にログが通知される)。
     *
     * @param capacity  最大インスタンス数 (1 以上の整数)
     * @param options   後続の LOD レベル・{@link InstancedMeshNode.hysteresis}・カスタムインスタンス属性
     * @return          生成された `InstancedMeshNode`
     *
     * @throws Error  読み込みが完了していない場合、{@link dispose} 済みの場合、モデルにメッシュプリミティブが存在しない場合、
     *                モデルが `skin` または `EXT_mesh_gpu_instancing` を持つ場合、
     *                `capacity` が 1 以上の整数でない場合、または `options` が {@link InstancedMeshNode} の生成条件を満たさない場合
     */
    createInstancedNode( capacity: number, options: InstancedMeshNode.Option = {} ): InstancedMeshNode
    {
        const parts = this.createParts();
        const node = new InstancedMeshNode( capacity, {
            levels: [ { geometric_error: 0, parts }, ...( options.levels ?? [] ) ],
            hysteresis: options.hysteresis,
            attributes: options.attributes,
        } );
        this._instanced_nodes.add( node );
        return node;
    }


    /**
     * モデル内の全プリミティブを {@link InstancedMeshNode} 用のパーツ配列として取得する
     *
     * 各パーツの `transform` はプリミティブのモデルルート相対行列 (パーツごとに複製)、`mesh` と `material` は {@link createInstance} と共有されるリソースとなる。
     * `KHR_node_visibility` により非表示とされた glTF ノード (祖先ノードが非表示のものを含む) のプリミティブは除外される。
     * {@link createInstancedNode} のレベルと同一形式のパーツ配列を返すため、別の (低詳細) `ModelAsset` から LOD レベルを追加する際に使用できる:
     *
     * ```ts
     * const node = detailed.createInstancedNode( 1000, {
     *     levels: [ { geometric_error: 2, parts: coarse.createParts() } ],
     * } );
     * ```
     *
     * @param options  各パーツに設定するマテリアルフックおよびシャドウ投影フラグ
     * @return         パーツ配列 (glTF のデフォルトシーンの順)
     *
     * @throws Error  読み込みが完了していない場合、{@link dispose} 済みの場合、モデルにメッシュプリミティブが存在しない場合、またはモデルが `skin` もしくは `EXT_mesh_gpu_instancing` を持つ場合
     */
    createParts( options: ModelAsset.PartsOption = {} ): InstancedMeshNode.Part[]
    {
        const entry = this._entry_scene;
        if ( this._disposed || this.status !== Loader.Status.LOADED || entry === null ) {
            throw new Error( "model is not loaded" );
        }

        // createInstance と同じ階層を組み、各プリミティブのモデル根相対行列を読み取る
        const record: InstanceRecord = { by_index: new Map(), by_name: new Map(), bound: new Map(), mesh_nodes: [], instanced_parts: [] };
        const mesh_items: MeshItem[] = [];
        const root = new Node();
        for ( const gnode of entry.root_nodes ) {
            root.addChild( this._createNodeRecur( gnode, record, mesh_items, false ) );
        }

        const parts: InstancedMeshNode.Part[] = [];
        let has_morph = false;
        for ( const item of mesh_items ) {
            if ( item.gnode.skin >= 0 ) {
                throw new Error( "skinned models are not supported for instancing" );
            }
            if ( item.gnode.instancing !== null ) {
                throw new Error( "models using EXT_mesh_gpu_instancing cannot be instanced again" );
            }
            if ( !item.node.getWorldVisible() ) continue;
            const shared = this._shared_primitives.get( ( item.gnode.mesh as GltfMesh ).index );
            if ( shared === undefined ) continue;
            const pre = GeoMath.setIdentity( GeoMath.createMatrix() );
            const local = GeoMath.createMatrix();
            const chain: Node[] = [];
            for ( let node: Node | null = item.node; node !== null && node !== root; node = node.parent ) {
                chain.unshift( node );
            }
            for ( const node of chain ) {
                GeoMath.mul_AA( pre, node.getLocalMatrix( local ), pre );
            }
            for ( const prim of shared ) {
                has_morph = has_morph || prim.morph !== null;
                parts.push( { mesh: prim.mesh, material: prim.material, material_hook: options.material_hook ?? null, cast_shadows: options.cast_shadows ?? true,
                              transform: GeoMath.copyMatrix( pre, GeoMath.createMatrix() ) } );
            }
        }
        if ( parts.length === 0 ) {
            throw new Error( "model has no mesh primitives" );
        }
        if ( has_morph ) {
            this._log( LogCode.UNSUPPORTED_FEATURE, "morph targets in instanced nodes", "morph targets are ignored in instanced nodes" );
        }
        return parts;
    }


    /**
     * インスタンスのマテリアルバリアントを切り替える
     *
     * `KHR_materials_variants` で `name` に対応付けられたマテリアルを `instance` の各プリミティブに
     * 適用する。対応付けがないプリミティブや `null` を指定した場合は glTF 本来のマテリアルに戻る。他のインスタンスの
     * 選択状態には影響せず、新規インスタンスは常に glTF 本来のマテリアルで初期化される。{@link PbrMaterial}
     * インスタンス自体は全モデルインスタンス間で共有されるため、そのプロパティ (色など) を直接変更すると全インスタンスに反映される。
     * {@link createInstancedNode} で生成したノードには使用できない。
     *
     * @param instance  {@link createInstance} が返したインスタンスのルートノード
     * @param name      バリアント名 ({@link material_variant_names} の要素)、またはデフォルトに戻す場合は `null`
     *
     * @throws Error  `instance` がこの `ModelAsset` のインスタンスでない場合、`name` が未知のバリアント名の場合、または {@link dispose} 済みの場合
     */
    setMaterialVariant( instance: Node, name: string | null ): void
    {
        this._checkNotDisposed();
        const record = this._getInstanceRecord( instance );
        const variant = name === null ? -1 : this._material_variant_names.indexOf( name );
        if ( name !== null && variant < 0 ) {
            throw new Error( "unknown material variant: " + name );
        }
        for ( const { node, prim } of record.mesh_nodes ) {
            const material = prim.variants.get( variant ) ?? prim.material;
            if ( node.material !== material ) {
                node.setMaterial( material );
            }
        }
        for ( const { node, slot, prim } of record.instanced_parts ) {
            node._setPartMaterial( slot, prim.variants.get( variant ) ?? prim.material );
        }
    }


    /**
     * インスタンス内のノードを名前で検索する
     *
     * `instance` のサブツリーから `name` に一致するノードを返す。名前はインスタンス生成時に構築した辞書で
     * 検索され、同名のノードが複数存在する場合は glTF のノード階層順で最初のノードが返される。
     *
     * @param instance  {@link createInstance} が返したインスタンスのルートノード
     * @param name      ノード名
     * @return          対応するノード (存在しない場合は `null`)
     *
     * @throws Error  `instance` がこの `ModelAsset` のインスタンスでない場合、または {@link dispose} 済みの場合
     */
    getNode( instance: Node, name: string ): Node | null
    {
        this._checkNotDisposed();
        const record = this._getInstanceRecord( instance );
        return record.by_name.get( name ) ?? null;
    }


    /**
     * アニメーションクリップをインスタンスにバインドする
     *
     * `name` のクリップの全チャネルを、`instance` 内の対応するノードのアニメーション
     * パラメータ (`position` / `orientation` / `scale`、および `KHR_node_visibility` の `visible`) にバインドする。時刻はバインド後に
     * アプリケーション側で `updater` の {@link mapray.animation.Updater.update} を呼び出して
     * 進める。
     *
     * `KHR_animation_pointer` のチャネルは、ノードの TRS に加え、ライト・カメラのパラメータであれば
     * `instance` 内のライトノード・{@link CameraNode} に、マテリアルのパラメータであればインスタンス間で共有される
     * {@link PbrMaterial} にバインドされる (対応する JSON Pointer はマテリアルの `baseColorFactor` /
     * `metallicFactor` / `roughnessFactor` / `emissiveFactor` / `alphaCutoff` / `emissiveStrength` /
     * `ior` / `specularFactor` / `specularColorFactor` / `diffuseRoughnessFactor` / `transmissionFactor` / `dispersion`、ライトの `color` / `intensity` / `range` /
     * `spot` 角度、および透視投影カメラの `yfov` / `aspectRatio` / `znear` / `zfar`。ただし `aspectRatio` と `zfar` は glTF 上で明示定義されているカメラのみ有効)。
     * マテリアルのアニメーションは glTF 仕様どおり全インスタンスに反映され、最後にバインドした `updater` によって駆動される。その `updater` でバインドした全インスタンスが {@link unbindAnimation}
     * された時点でバインドが解除される。未対応の JSON Pointer やライト種別に存在しないパラメータは読み込み時またはバインド時に
     * 無視される (未対応の JSON Pointer およびバインド先が存在しないチャネルは {@link Viewer.addEventListenerForLog} にログが通知される)。
     *
     * {@link createInstancedNode} で生成したノードにはバインドできない。
     *
     * モーフターゲットのウェイト (`weights` チャネル、または JSON Pointer `/nodes/{}/weights`) は
     * 対象ノード配下の各 {@link MeshNode} の `morph_weight0` 〜 `morph_weight7` を駆動する。
     *
     * @param instance  {@link createInstance} が返したインスタンスのルートノード
     * @param name      クリップ名 ({@link animation_names} の要素)
     * @param updater   クリップに時刻を与えるアニメーションパラメータ更新管理
     *
     * @throws Error  `instance` がこの `ModelAsset` のインスタンスでない場合、
     *                `name` に対応するクリップが存在しない場合、または {@link dispose} 済みの場合
     */
    bindAnimation( instance: Node, name: string, updater: Updater ): void
    {
        this._checkNotDisposed();
        const record = this._getInstanceRecord( instance );
        const clip = this._clips.find( c => c.name === name );
        if ( clip === undefined ) {
            throw new Error( "unknown animation name: " + name );
        }

        for ( const channel of clip.channels ) {
            const blocks = this._resolveChannelBlocks( channel, record );
            if ( blocks.length === 0 ) {
                this._log( LogCode.MISSING_REFERENCE, "animation " + channel.kind + " " + channel.target + " " + channel.param,
                           "animation \"" + name + "\": the " + channel.kind + " " + channel.target + " has no " + channel.param + " to animate in the instance; the channel is not bound",
                           LogSource.SCENE_GRAPH );
            }
            for ( const [ block, param ] of blocks ) {
                this._detachInstanceParam( record, block, param );
                let bound = record.bound.get( updater );
                if ( bound === undefined ) {
                    bound = [];
                    record.bound.set( updater, bound );
                }
                block.bind( param, updater, channel.curve );
                bound.push( { block, param } );
                if ( channel.kind === "material" ) {
                    this._countMaterialBind( block, param, updater, channel.curve, 1 );
                }
            }
        }
    }


    /** チャネルのバインド先 (BindingBlock とパラメータ名) をインスタンス内で解決する */
    private _resolveChannelBlocks( channel: Channel, record: InstanceRecord ): [ BindingBlock, string ][]
    {
        switch ( channel.kind ) {
        case "node": {
            const node = record.by_index.get( channel.target );
            return node !== undefined ? [ [ node.animation, channel.param ] ] : [];
        }
        case "material": {
            const material = this._materials_by_index.get( channel.target );
            return material !== undefined ? [ [ material.animation, channel.param ] ] : [];
        }
        case "morph": {
            // 重みはノードのもの。メッシュのプリミティブごとの MeshNode に同じ値を配る
            const node = record.by_index.get( channel.target );
            if ( node === undefined ) return [];
            const out: [ BindingBlock, string ][] = [];
            for ( const child of node.children ) {
                if ( child instanceof MeshNode && child.has_morph ) out.push( [ child.animation, channel.param ] );
            }
            return out;
        }
        case "light": {
            const out: [ BindingBlock, string ][] = [];
            for ( const index of this._light_nodes.get( channel.target ) ?? [] ) {
                const node = record.by_index.get( index );
                if ( !( node instanceof PointLight || node instanceof SpotLight || node instanceof DirectionalLight ) ) continue;
                const param = channel.param !== "intensity" ? channel.param :
                              node instanceof DirectionalLight ? "illuminance" : "luminous_intensity";
                // 種別に無いパラメータ (点光源への spot の角度など) は仕様どおり無視する
                if ( node.animation.enumSupportedParameters().some( p => p.id === param ) ) {
                    out.push( [ node.animation, param ] );
                }
            }
            return out;
        }
        case "camera": {
            const out: [ BindingBlock, string ][] = [];
            for ( const index of this._camera_nodes.get( channel.target ) ?? [] ) {
                const node = record.by_index.get( index );
                if ( node instanceof CameraNode && !this._isUndefinedCameraProperty( channel ) ) {
                    out.push( [ node.animation, channel.param ] );
                }
            }
            return out;
        }
        }
    }


    /**
     * アニメーションクリップのバインドを解除する
     *
     * {@link bindAnimation} で `updater` にバインドしたパラメータをすべて解除する。
     * バインド後に別の `updater` へ再バインドされたパラメータ、および同一の `updater` でバインド中の他インスタンスが
     * 残っている共有マテリアルのパラメータは解除されない。
     *
     * @param instance  {@link createInstance} が返したインスタンスのルートノード
     * @param updater   バインド時に指定したアニメーションパラメータ更新管理
     *
     * @throws Error  `instance` がこの `ModelAsset` のインスタンスでない場合
     */
    unbindAnimation( instance: Node, updater: Updater ): void
    {
        const record = this._getInstanceRecord( instance );
        const bound = record.bound.get( updater );
        if ( bound === undefined ) return;
        record.bound.delete( updater );

        for ( const { block, param } of bound ) {
            if ( this._material_binds.has( block ) ) {
                if ( this._countMaterialBind( block, param, updater, null, -1 ) > 0 ) {
                    continue;
                }
                if ( block.getBoundUpdater( param ) === updater ) {
                    const remaining = this._lastMaterialBind( block, param );
                    if ( remaining !== undefined ) {
                        block.bind( param, remaining[0], remaining[1].curve );
                    }
                    else {
                        block.unbind( param );
                    }
                }
                continue;
            }
            if ( block.getBoundUpdater( param ) === updater ) {
                block.unbind( param );
            }
        }
    }


    /** インスタンスの既存の (block, param) バインドを記録から外し、共有マテリアルの参照カウントを減らす */
    private _detachInstanceParam( record: InstanceRecord, block: BindingBlock, param: string ): void
    {
        for ( const [ prev_updater, list ] of record.bound ) {
            for ( let i = list.length - 1; i >= 0; --i ) {
                if ( list[i].block === block && list[i].param === param ) {
                    list.splice( i, 1 );
                    if ( this._material_binds.has( block ) ) {
                        this._countMaterialBind( block, param, prev_updater, null, -1 );
                    }
                }
            }
            if ( list.length === 0 ) {
                record.bound.delete( prev_updater );
            }
        }
    }


    /** マテリアルの (パラメータ, updater) のバインド数に delta を加算し、加算後の数を返す */
    private _countMaterialBind( block: BindingBlock, param: string, updater: Updater, curve: Curve | null, delta: number ): number
    {
        let by_param = this._material_binds.get( block );
        if ( by_param === undefined ) {
            by_param = new Map();
            this._material_binds.set( block, by_param );
        }
        let by_updater = by_param.get( param );
        if ( by_updater === undefined ) {
            by_updater = new Map();
            by_param.set( param, by_updater );
        }
        const prev = by_updater.get( updater );
        const count = ( prev?.count ?? 0 ) + delta;
        if ( count > 0 ) {
            const next_curve = curve ?? prev?.curve;
            if ( next_curve !== undefined ) {
                by_updater.delete( updater );
                by_updater.set( updater, { count, curve: next_curve } );
            }
        }
        else {
            by_updater.delete( updater );
        }
        return count;
    }


    /** 共有マテリアルのパラメータに残っている最後の (updater, curve) を返す */
    private _lastMaterialBind( block: BindingBlock, param: string ): [ Updater, { count: number; curve: Curve } ] | undefined
    {
        const by_updater = this._material_binds.get( block )?.get( param );
        if ( by_updater === undefined ) return undefined;
        let last: [ Updater, { count: number; curve: Curve } ] | undefined;
        for ( const entry of by_updater ) {
            last = entry;
        }
        return last;
    }


    /**
     * モデルの共有 GPU リソースを解放する
     *
     * インスタンス間で共有されているメッシュ・モーフターゲット・マテリアルテクスチャを破棄する。
     * このモデルから生成したインスタンスや {@link createInstancedNode}・{@link createParts} のパーツを使用するノードは、
     * シーングラフから取り外してから呼び出すこと (解放後のメッシュおよびテクスチャは描画に使用できない)。
     * 読み込み中の場合は読み込みをキャンセルする。解放後に {@link createInstance}・{@link createInstancedNode}・{@link createParts} を呼び出すと例外がスローされる。
     * 解放後に {@link getAnimationDuration}・{@link setMaterialVariant}・{@link getNode}・{@link bindAnimation} を呼び出しても例外がスローされる。
     * {@link unbindAnimation} は解放後も使える (インスタンスのノードからアニメーションを外すため)。
     * 読み込み開始前に呼び出すと、その後の {@link load} は何も読み込まずに reject する。2 回目以降の呼び出しは何も行わない。
     */
    dispose(): void
    {
        if ( this._disposed ) return;
        this._disposed = true;
        if ( this.status === Loader.Status.LOADING ) {
            this.cancel();
        }
        for ( const prims of this._shared_primitives.values() ) {
            for ( const prim of prims ) {
                prim.mesh.dispose();
                prim.morph?.dispose();
            }
        }
        this._shared_primitives.clear();
        for ( const buffer of this._mesh_buffers.values() ) {
            buffer.dispose();
        }
        this._mesh_buffers.clear();
        for ( const { linear, srgb } of this._textures.values() ) {
            linear?.dispose();
            srgb?.dispose();
        }
        this._textures.clear();
    }


    /**
     * 読み込みを実行する
     *
     * {@link dispose} の後に呼び出すと、何も読み込まずに `invalid_state` の {@link MaprayError} で reject する。
     */
    override load(): Promise<void>
    {
        if ( this._disposed ) {
            return Promise.reject( new MaprayError( LogCode.INVALID_STATE, "the ModelAsset has been disposed",
                                                    { feature: "ModelAsset.load()", target: this, source: LogSource.SCENE_GRAPH } ) );
        }
        return super.load();
    }


    protected async _load(): Promise<void>
    {
        try {
            await this._loadContent();
        }
        catch ( error ) {
            // 取り消した後の失敗は取得の中断なので、どの形で届いても取り消しの reject に揃える
            this._check_cancel();
            throw toGltfLoadError( error, this._resource, this );
        }
    }


    /** @internal */
    protected override _logLoadFailure( error: unknown ): void
    {
        // 取り消しはアプリが望んだ結果なので失敗ではない
        if ( this.status === Loader.Status.CANCELED ) return;
        this._scene.log( error instanceof MaprayError ? error : toGltfLoadError( error, this._resource, this ), LogSource.GLTF );
    }


    private async _loadContent(): Promise<void>
    {
        const body = await loadGltfBody( this._resource );
        this._check_cancel();

        const content = await GltfTool.load( body, {
            // @ts-ignore (Tool.load の JSDoc は "base_resouece" と誤記されている)
            base_resource: this._resource,
            binary_type: Resource.Type.BINARY,
            image_type: Resource.Type.BINARY,   // HTMLImageElement 経由だと埋め込みのガンマ・ICC が掛かるので、バイト列で受けて Context で復号する
            meshopt_decoder: MeshoptDecoder,
            ktx2_transcoder: Ktx2Transcoder.of( this._scene.glenv ),
            supported_extensions: ModelContainer.getSupportedExtensions_glTF(),
            decode_buffer_view_image: true,
            // glTF の仕様では scenes の無いファイルを読み込み側がどう描くかは任意。ノードの階層とアニメーションを保ったまま全部を描き、nodes も無ければメッシュを全部描く
            scene_from_nodes: true,
            log: createGltfLogger( this._scene, this._resource, this, () => this.status === Loader.Status.CANCELED ),
        } ) as GltfContent;
        this._check_cancel();

        this._setupContent( content );
    }


    /** 読み込んだ glTF content から共有資源とクリップ・スキンの表を構築する */
    private _setupContent( content: GltfContent ): void
    {
        const scenes = content.scenes;
        const index = content.default_scene_index;
        // scenes もノードもメッシュも無いモデルは空のモデルとして読む
        const entry = ( ( 0 <= index && index < scenes.length ) ? scenes[index] : scenes[0] ) ?? { root_nodes: [] };
        if ( index >= scenes.length ) {
            this._log( LogCode.INVALID_VALUE, "default scene", "the glTF default scene " + index + " does not exist; " +
                       ( scenes.length > 0 ? "scenes[0] is used" : "the model is empty" ) );
        }
        if ( content.gjson?.extensionsUsed?.includes( "KHR_materials_pbrSpecularGlossiness" ) ) {
            this._log( LogCode.UNSUPPORTED_FEATURE, "KHR_materials_pbrSpecularGlossiness",
                          "KHR_materials_pbrSpecularGlossiness is not supported; the materials are drawn with their metallic-roughness values" );
        }
        this._entry_scene = entry;

        // アセット内共有 (インスタンス間で同じ GPU 資源を使う)
        const buffer_map = this._mesh_buffers as Map<object, object>;
        const texture_map = this._textures as Map<object, object>;
        const sphere_map = new Map<object, object>();
        const visited = new Set<number>();
        for ( const gnode of entry.root_nodes ) {
            this._buildSharedPrimitivesRecur( gnode, buffer_map, texture_map, sphere_map, visited );
        }

        this._setupClips( content );
        this._setupSkins( content );
        if ( this._read_lights ) {
            this._lights = content.lights;
        }
        this._cameras = content.cameras ?? [];
        this._material_variant_names = content.material_variants.slice();
    }


    private _buildSharedPrimitivesRecur( gnode: GltfNode,
                                         buffer_map: Map<object, object>,
                                         texture_map: Map<object, object>,
                                         sphere_map: Map<object, object>,
                                         visited: Set<number> ): void
    {
        if ( visited.has( gnode.index ) ) {
            // glTF はノードの親を 1 つまでとする。createInstance は親ごとに複製を作る
            this._log( LogCode.INVALID_VALUE, "node parent",
                       "glTF node " + gnode.index + " has more than one parent; it is copied for each parent, getNode() finds the first copy and animations and skins use the last" );
            return;
        }
        visited.add( gnode.index );

        if ( gnode.light >= 0 ) {
            const nodes = this._light_nodes.get( gnode.light );
            if ( nodes === undefined ) this._light_nodes.set( gnode.light, [ gnode.index ] );
            else nodes.push( gnode.index );
        }
        if ( gnode.camera >= 0 ) {
            const nodes = this._camera_nodes.get( gnode.camera );
            if ( nodes === undefined ) this._camera_nodes.set( gnode.camera, [ gnode.index ] );
            else nodes.push( gnode.index );
        }

        const gmesh = gnode.mesh;
        if ( gmesh !== null && !this._shared_primitives.has( gmesh.index ) ) {
            const glenv = this._scene.glenv;
            const prims: SharedPrimitive[] = [];
            for ( const iprim of gmesh.primitives ) {
                this._logUnusedAttributes( iprim );
                const intern = ( gmaterial: GltfMaterial | null ) => {
                    const index = gmaterial !== null ? gmaterial.index : -1;
                    const material = this._scene.resource_cache.internPbrMaterial(
                        this, index, () => createPbrMaterialFromGltf( glenv, texture_map, gmaterial,
                            ( code: LogCode, feature: string, message: string ) => this._log( code, feature, message ) ) );
                    this._materials_by_index.set( index, material );
                    return material;
                };
                const variants = new Map<number, PbrMaterial>();
                for ( const [ variant, gmaterial ] of iprim.variant_materials ) {
                    variants.set( variant, intern( gmaterial ) );
                }
                const mesh: Mesh = buildMeshForPrimitive( glenv, buffer_map, iprim, VERTEX_ATTRIB_IDS, sphere_map );
                const morph = this._buildMorphTargets( glenv, iprim, gmesh.target_names );
                // MeshNode.setMesh で同じメッシュを設定し直しても差分が外れないように、メッシュにも結び付ける (解放は ModelAsset)
                if ( morph !== null ) {
                    mesh.attachMorph( morph );
                }
                prims.push( { mesh, material: intern( iprim.material ), variants, morph } );
            }
            this._shared_primitives.set( gmesh.index, prims );
        }
        if ( gmesh !== null ) {
            this._morph_targets_by_node.set( gnode.index, gmesh.primitives[0]?.targets.length ?? 0 );
        }

        for ( const child of gnode.children ) {
            this._buildSharedPrimitivesRecur( child, buffer_map, texture_map, sphere_map, visited );
        }
    }


    /** animation の channel を Node のパラメータ名と Curve の表に変換する */
    private _setupClips( content: GltfContent ): void
    {
        content.animations.forEach( ( animation, index ) => {
            const name = ( animation.name != null ) ? animation.name : String( index );
            const channels: Channel[] = [];
            let duration = 0;

            for ( const channel of animation.channels ) {
                const spec = this._resolveChannelTarget( channel );
                if ( spec === null ) continue;
                const before = channels.length;
                if ( spec.kind === "morph" ) {
                    channels.push( ...this._createMorphChannels( channel, spec.target ) );
                }
                else {
                    const curve = this._createChannelCurve( channel, spec );
                    if ( curve !== null ) {
                        channels.push( { kind: spec.kind, target: spec.target, param: spec.param, curve } );
                    }
                }
                // 使えたチャネルの最後のキーフレーム時刻をクリップの長さにする
                if ( channels.length > before ) {
                    const times = readFloatAccessor( channel.time, 1 );
                    if ( times !== null && times.length > 0 ) {
                        duration = Math.max( duration, times[times.length - 1] );
                    }
                }
            }

            if ( this._clips.some( clip => clip.name === name ) ) {
                this._log( LogCode.INVALID_VALUE, "animation name",
                           "animation " + index + " has the name \"" + name + "\" of an earlier animation; bindAnimation() and getAnimationDuration() use the earlier one" );
            }
            this._clips.push( { name, channels, duration } );
        } );

        this._animation_names = this._clips.map( clip => clip.name );
    }


    /** channel のバインド先 (ノード TRS、または KHR_animation_pointer のマテリアル・ライト・ノード) を解決する。非対応は null */
    private _resolveChannelTarget( channel: GltfAnimationChannel ): ChannelTarget | null
    {
        if ( channel.pointer === null ) {
            if ( channel.transform === "weights" ) {
                return { kind: "morph", target: channel.target, param: "morph_weights", components: 1, scale: 1, boolean: false };
            }
            const param = CHANNEL_PARAMS[channel.transform];
            if ( param === undefined ) {
                this._log( LogCode.UNSUPPORTED_FEATURE, "animation path " + channel.transform,
                              "animation channel path \"" + channel.transform + "\" is not supported; the channel is skipped" );
                return null;
            }
            return { kind: "node", target: channel.target, param, components: param === "orientation" ? 4 : 3, scale: 1, boolean: false };
        }
        for ( const entry of POINTER_TARGETS ) {
            const m = entry.pattern.exec( channel.pointer );
            if ( m !== null ) {
                return { kind: entry.kind, target: Number( m[1] ), param: entry.param, components: entry.components, scale: entry.scale ?? 1, boolean: entry.boolean === true };
            }
        }
        this._log( LogCode.UNSUPPORTED_FEATURE, "KHR_animation_pointer " + channel.pointer,
                      "unsupported KHR_animation_pointer target \"" + channel.pointer + "\"; the channel is skipped" );
        return null;
    }


    /** weights チャンネル (出力は時刻 × ターゲット数の SCALAR) をターゲットごとの number の Curve に分ける */
    private _createMorphChannels( channel: GltfAnimationChannel, node_index: number ): Channel[]
    {
        const count = this._morph_targets_by_node.get( node_index ) ?? 0;
        const times = readFloatAccessor( channel.time, 1 );
        const values = readAccessor( channel.value_data, 1 );
        const cubic = channel.interpolation === "CUBICSPLINE";
        if ( count === 0 || times === null || values === null || values.length < times.length * count * ( cubic ? 3 : 1 ) ) {
            this._log( LogCode.PARSE_ERROR, "animation morph weights",
                          "the morph weights animation of glTF node " + node_index + " cannot be read; the channel is skipped" );
            return [];
        }
        const type = Type.find( "number" );
        const channels: Channel[] = [];
        for ( let t = 0; t < Math.min( count, MAX_MORPH_TARGETS ); ++t ) {
            if ( cubic ) {
                // キーごとに入接線・値・出接線がそれぞれターゲット数ずつ並ぶ
                const triples = new Float64Array( times.length * 3 );
                for ( let i = 0; i < times.length * 3; ++i ) {
                    triples[i] = values[i * count + t];
                }
                const curve = new KFCubicSplineCurve( type );
                curve.setKeyFrames( Array.from( times, time => Time.fromNumber( time ) ), triples );
                channels.push( { kind: "morph", target: node_index, param: "morph_weight" + t, curve } );
                continue;
            }
            const keyframes: unknown[] = [];
            for ( let i = 0; i < times.length; ++i ) {
                keyframes.push( Time.fromNumber( times[i] ), values[i * count + t] );
            }
            const curve = ( channel.interpolation === "STEP" ) ? new KFStepCurve( type ) : new KFLinearCurve( type );
            curve.setKeyFrames( keyframes );
            channels.push( { kind: "morph", target: node_index, param: "morph_weight" + t, curve } );
        }
        return channels;
    }


    /** channel のキーフレームを既存の KF 系 Curve に変換する */
    private _createChannelCurve( channel: GltfAnimationChannel, spec: ChannelTarget ): Curve | null
    {
        const num_components = spec.components;
        if ( channel.value_data.type !== ACCESSOR_TYPE_OF_COMPONENTS[num_components] ) {
            this._log( LogCode.PARSE_ERROR, "animation output type",
                          "animation output accessor type " + channel.value_data.type + " does not match the target " + spec.param + "; the channel is skipped" );
            return null;
        }
        const times = readFloatAccessor( channel.time, 1 );
        // 出力は float のほか正規化整数 (rotation / weights の量子化、KHR_mesh_quantization) と、真偽値の unsigned byte
        const values = readAccessor( channel.value_data, spec.boolean ? 1 : num_components );
        const cubic = channel.interpolation === "CUBICSPLINE";
        if ( times === null || values === null ||
             values.length < times.length * num_components * ( cubic ? 3 : 1 ) ) {
            this._log( LogCode.PARSE_ERROR, "animation sampler data", "animation sampler data of " + spec.param + " cannot be read; the channel is skipped" );
            return null;
        }

        if ( cubic && !spec.boolean ) {
            const curve = new KFCubicSplineCurve( Type.find( num_components === 1 ? "number" : num_components === 3 ? "vector3" : "vector4" ) );
            const triples = values.slice( 0, times.length * 3 * num_components );
            curve.setKeyFrames( Array.from( times, time => Time.fromNumber( time ) ),
                                spec.scale === 1 ? triples : Array.from( triples, value => value * spec.scale ) );
            return curve;
        }

        const keyframes: unknown[] = [];
        for ( let i = 0; i < times.length; ++i ) {
            keyframes.push( Time.fromNumber( times[i] ) );
            // 真偽値は補間しないので、CUBICSPLINE でも 3 つ組の真ん中 (値) だけを使う
            keyframes.push( cubic ? values[3 * i + 1] :
                            num_components === 1 ? values[i] * spec.scale :
                            values.slice( i * num_components, ( i + 1 ) * num_components ) );
        }

        if ( spec.param === "orientation" ) {
            const curve = ( channel.interpolation === "STEP" ) ?
                new KFStepCurve( Type.find( "vector4" ) ) : new KFQuatLinearCurve();
            curve.setKeyFrames( keyframes );
            return curve;
        }
        if ( spec.boolean ) {
            // 真偽値は補間できないので常に段階 (0 以外が true)
            for ( let i = 1; i < keyframes.length; i += 2 ) {
                keyframes[i] = keyframes[i] !== 0;
            }
            const curve = new KFStepCurve( Type.find( "boolean" ) );
            curve.setKeyFrames( keyframes );
            return curve;
        }
        const type = Type.find( num_components === 1 ? "number" : num_components === 3 ? "vector3" : "vector4" );
        const curve = ( channel.interpolation === "STEP" ) ?
            new KFStepCurve( type ) : new KFLinearCurve( type );
        curve.setKeyFrames( keyframes );
        return curve;
    }


    private _setupSkins( content: GltfContent ): void
    {
        for ( const [ index, skin ] of content.skins.entries() ) {
            const inverse_bind = readInverseBindMatrices( skin );
            if ( inverse_bind === null ) {
                this._log( LogCode.PARSE_ERROR, "skin inverseBindMatrices",
                              "the inverseBindMatrices of glTF skin " + index + " cannot be read; the skin is ignored and its meshes are drawn in bind pose" );
                this._skins.push( null );
                continue;
            }
            this._skins.push( {
                joints: skin.joints.slice(),
                inverse_bind,
            } );
        }
    }


    private _createNodeRecur( gnode: GltfNode, record: InstanceRecord, mesh_items: MeshItem[], with_lights = true ): Node
    {
        const node = ( with_lights ? this._createLightOrCameraNode( gnode ) : null ) ?? new Node();

        const name = gnode.commonData.getName();
        if ( name !== null ) {
            node.setName( name );
            if ( !record.by_name.has( name ) ) {
                record.by_name.set( name, node );
            }
        }
        record.by_index.set( gnode.index, node );
        if ( gnode.visible === false ) {
            node.setVisible( false );
        }

        if ( gnode.translation || gnode.rotation || gnode.scale ) {
            if ( gnode.translation ) node.setLocalPosition( gnode.translation );
            if ( gnode.rotation )    node.setLocalQuaternion( gnode.rotation );
            if ( gnode.scale )       node.setLocalScale( gnode.scale );
        }
        else if ( gnode.matrix !== null ) {
            node.setLocalMatrix( gnode.matrix );
        }

        if ( gnode.mesh !== null ) {
            mesh_items.push( { node, gnode } );
        }

        for ( const child of gnode.children ) {
            node.addChild( this._createNodeRecur( child, record, mesh_items, with_lights ) );
        }
        return node;
    }


    /** モーフターゲットの差分をテクスチャに詰める (無ければ null) */
    private _buildMorphTargets( glenv: GLEnv, iprim: GltfPrimitive, target_names: ( string | null )[] | null ): MorphTargetTexture | null
    {
        const count = iprim.attributes.POSITION?.count ?? 0;
        if ( iprim.targets.length === 0 || count === 0 ) return null;
        if ( iprim.targets.length > MAX_MORPH_TARGETS ) {
            this._log( LogCode.EXCEEDED_LIMIT, "morph target count",
                          "a primitive has " + iprim.targets.length + " morph targets, more than " + MAX_MORPH_TARGETS + "; the rest are ignored" );
        }
        // 頂点に無い属性の差分は詰めない (テクスチャの刻みをシェーダが読む刻みと揃える)
        const names: ( keyof MorphTargetData )[] = [ "position" ];
        if ( iprim.attributes.NORMAL ) names.push( "normal" );
        if ( iprim.attributes.TANGENT ) names.push( "tangent" );
        const targets: MorphTargetData[] = [];
        for ( const target of iprim.targets.slice( 0, MAX_MORPH_TARGETS ) ) {
            const data: MorphTargetData = { position: null, normal: null, tangent: null };
            for ( const name of names ) {
                const accessor = target[name.toUpperCase()];
                if ( accessor === undefined ) continue;
                if ( accessor.count < count ) {
                    this._log( LogCode.PARSE_ERROR, "morph target length",
                                  "a morph target accessor is shorter than POSITION; the primitive is drawn without morph targets" );
                    return null;
                }
                data[name] = readAccessor( accessor, 3 );
                if ( data[name] === null ) {
                    this._log( LogCode.PARSE_ERROR, "morph target data",
                                  "a morph target accessor cannot be read; the primitive is drawn without morph targets" );
                    return null;
                }
            }
            targets.push( data );
        }
        if ( !MorphTargetTexture.fits( glenv, count, targets ) ) {
            this._log( LogCode.EXCEEDED_LIMIT, "morph target texture",
                          "morph targets do not fit in a texture; the primitive is drawn without morph targets" );
            return null;
        }
        return new MorphTargetTexture( glenv, count, targets, target_names ?? [] );
    }


    private _createLightNode( gnode: GltfNode ): Node | null
    {
        if ( !this._read_lights ) return null;
        const jlight = this._lights[gnode.light];
        if ( jlight === undefined ) {
            if ( gnode.light >= 0 ) {
                this._log( LogCode.MISSING_REFERENCE, "KHR_lights_punctual light",
                              "glTF node " + gnode.index + " refers to KHR_lights_punctual light " + gnode.light + ", which does not exist; the node is not a light" );
            }
            return null;
        }

        // 値域は KHR_lights_punctual のスキーマ
        const subject = "KHR_lights_punctual light " + gnode.light;
        const read = ( key: string, value: unknown, valid: ( v: number ) => boolean, fallback: number ) =>
            this._readGltfNumber( "KHR_lights_punctual", subject, key, value, valid, fallback );
        const intensity = () => read( "intensity", jlight.intensity, v => v >= 0, 1 );
        const range     = () => read( "range", jlight.range, v => v > 0, Infinity );

        let light: PointLight | SpotLight | DirectionalLight;
        switch ( jlight.type ) {
        case "point": {
            const point = new PointLight();
            point.setLuminousIntensity( intensity() );
            point.setRange( range() );
            light = point;
            break;
        }
        case "spot": {
            const spot = new SpotLight();
            spot.setLuminousIntensity( intensity() );
            spot.setRange( range() );
            const outer = read( "spot.outerConeAngle", jlight.spot?.outerConeAngle, v => v > 0 && v <= Math.PI / 2, Math.PI / 4 );
            const inner = read( "spot.innerConeAngle", jlight.spot?.innerConeAngle, v => v >= 0 && v < outer, 0 );
            // glTF はラジアン、SpotLight は度
            spot.setInnerConeAngle( inner / GeoMath.DEGREE );
            spot.setOuterConeAngle( outer / GeoMath.DEGREE );
            light = spot;
            break;
        }
        case "directional": {
            const directional = new DirectionalLight();
            directional.setIlluminance( intensity() );
            light = directional;
            break;
        }
        default:
            this._log( LogCode.UNSUPPORTED_FEATURE, "KHR_lights_punctual type \"" + jlight.type + "\"",
                          "unknown KHR_lights_punctual type \"" + jlight.type + "\"; the light is ignored" );
            return null;
        }
        if ( Array.isArray( jlight.color ) && jlight.color.length === 3 && jlight.color.every( Number.isFinite ) ) {
            light.setColor( jlight.color );
        }
        else if ( jlight.color !== undefined ) {
            this._log( LogCode.INVALID_VALUE, "KHR_lights_punctual color",
                          "KHR_lights_punctual light " + gnode.light + " has a color that is not 3 finite numbers; white is used" );
        }
        return light;
    }


    /** 1 つのノードは 1 つのクラスにしかなれないので、光源とカメラを両方持つときは光源を採る */
    private _createLightOrCameraNode( gnode: GltfNode ): Node | null
    {
        const light = this._createLightNode( gnode );
        if ( light === null ) {
            return this._createCameraNode( gnode );
        }
        if ( this._cameras[gnode.camera] !== undefined ) {
            this._log( LogCode.UNSUPPORTED_FEATURE, "KHR_lights_punctual with a camera",
                          "glTF node " + gnode.index + " has both a light and a camera; only the light is kept" );
        }
        return light;
    }


    /** 既定値の無いプロパティ (aspectRatio / zfar) は、glTF に書かれていなければ pointer が仕様で無効 */
    private _isUndefinedCameraProperty( channel: Channel ): boolean
    {
        const perspective = this._cameras[channel.target]?.perspective;
        return ( channel.param === "far" && perspective?.zfar === undefined ) ||
               ( channel.param === "aspect_ratio" && perspective?.aspectRatio === undefined );
    }


    private _createCameraNode( gnode: GltfNode ): CameraNode | null
    {
        const jcamera = this._cameras[gnode.camera];
        if ( jcamera === undefined ) return null;
        const perspective = jcamera.perspective;
        if ( jcamera.type !== "perspective" || perspective === undefined ) {
            this._log( LogCode.UNSUPPORTED_FEATURE, "camera type " + jcamera.type,
                          "glTF camera type \"" + jcamera.type + "\" is not supported; the camera is ignored" );
            return null;
        }
        const camera = new CameraNode();
        // 値域は glTF の camera.perspective のスキーマ。yfov と znear は必須なので、省略も誤りとして CameraNode の既定値にする
        const subject = "glTF camera " + gnode.camera;
        const read = ( key: string, value: unknown, valid: ( v: number ) => boolean, fallback: number, required = false ) =>
            this._readGltfNumber( "camera", subject, key, value, valid, fallback, required );
        const yfov  = read( "yfov", perspective.yfov, v => v > 0 && v < Math.PI, camera.vertical_fov * GeoMath.DEGREE, true );
        const znear = read( "znear", perspective.znear, v => v > 0, camera.near, true );
        const zfar  = read( "zfar", perspective.zfar, v => v > znear, Infinity );
        // aspectRatio は既定値が無い (省略は undefined のまま)
        const aspect = read( "aspectRatio", perspective.aspectRatio, v => v > 0, NaN );
        // glTF はラジアン、CameraNode は度
        camera.setVerticalFov( yfov / GeoMath.DEGREE );
        camera.setAspectRatio( Number.isNaN( aspect ) ? undefined : aspect );
        camera.setClipDistances( znear, zfar );
        return camera;
    }


    /**
     * glTF の数値の項目を読む
     *
     * 省略されていれば fallback を返す (required なら誤りとして扱う)。
     * 有限の数でないか valid を満たさなければ、warning を出して fallback を返す。
     */
    private _readGltfNumber( feature: string, subject: string, key: string, value: unknown,
                             valid: ( v: number ) => boolean, fallback: number, required = false ): number
    {
        if ( value === undefined && !required ) {
            return fallback;
        }
        if ( typeof value === "number" && Number.isFinite( value ) && valid( value ) ) {
            return value;
        }
        this._log( LogCode.INVALID_VALUE, feature + " " + key,
                   subject + " has an invalid " + key + " (" + JSON.stringify( value ) + "); the default is used" );
        return fallback;
    }


    /** glTF ノードのメッシュをプリミティブ毎の MeshNode / SkinnedMeshNode として付ける */
    private _attachMeshNodes( item: MeshItem, record: InstanceRecord ): void
    {
        const gnode = item.gnode;
        const gmesh = gnode.mesh as GltfMesh;
        const prims = this._shared_primitives.get( gmesh.index );
        if ( prims === undefined ) return;

        if ( gnode.instancing !== null ) {
            if ( gnode.skin >= 0 ) {
                this._log( LogCode.UNSUPPORTED_FEATURE, "EXT_mesh_gpu_instancing with skin",
                              "EXT_mesh_gpu_instancing on a skinned node is not supported; the mesh is drawn once" );
            }
            else if ( this._attachInstancedMeshNode( item, prims, record ) ) {
                return;
            }
        }

        let skin: SkinData | null = null;
        let joints: Node[] | null = null;
        if ( gnode.skin >= 0 ) {
            skin = this._skins[gnode.skin] ?? null;
            if ( skin !== null ) {
                const resolved: Node[] = [];
                for ( const joint_index of skin.joints ) {
                    const joint = record.by_index.get( joint_index );
                    if ( joint === undefined ) break;
                    resolved.push( joint );
                }
                if ( resolved.length === skin.joints.length ) {
                    joints = resolved;
                }
            }
            if ( skin === null || joints === null ) {
                this._log( LogCode.MISSING_REFERENCE, "skin joints",
                              "the joints of glTF skin " + gnode.skin + " could not be resolved; the mesh is drawn in bind pose" );
            }
        }

        for ( const prim of prims ) {
            const child = ( skin !== null && joints !== null ) ?
                new SkinnedMeshNode( prim.mesh, prim.material, joints, skin.inverse_bind ) :
                new MeshNode( prim.mesh, prim.material );
            if ( prim.morph ) {
                child.setMorph( prim.morph, gnode.weights ?? gmesh.weights );
            }
            item.node.addChild( child );
            record.mesh_nodes.push( { node: child, prim } );
        }
    }


    /**
     * EXT_mesh_gpu_instancing のノードに、プリミティブをパーツとする InstancedMeshNode を追加する
     *
     * 属性が読み込めないときは警告して false を返す (呼び出し側がメッシュを 1 回描画する)。
     */
    private _attachInstancedMeshNode( item: MeshItem, prims: SharedPrimitive[], record: InstanceRecord ): boolean
    {
        const attributes = item.gnode.instancing as { [name: string]: GltfAccessor };
        const names = Object.keys( attributes );
        const count = names.length > 0 ? attributes[names[0]].count : 0;
        if ( names.some( name => attributes[name].count !== count ) ) {
            this._log( LogCode.PARSE_ERROR, "EXT_mesh_gpu_instancing attribute count",
                          "EXT_mesh_gpu_instancing attribute counts differ; the mesh is drawn once" );
            return false;
        }
        if ( count === 0 ) {
            return true;  // インスタンス 0 個: 仕様どおり何も描かない
        }
        if ( prims.some( prim => prim.morph ) ) {
            this._log( LogCode.UNSUPPORTED_FEATURE, "morph targets in instanced nodes", "morph targets are ignored in instanced nodes" );
        }

        // readAccessor は足りない成分を 0 で埋め、余る成分を捨てるので、型が違っても黙って読めてしまう。
        // VEC2 の TRANSLATION が散らばって描かれるといった形で表に出るため、読む前に拡張の決まりと照らす
        for ( const name of Object.keys( INSTANCING_ATTRIBUTE_SPECS ) ) {
            const accessor = attributes[name];
            if ( accessor === undefined || INSTANCING_ATTRIBUTE_SPECS[name]( accessor ) ) {
                continue;
            }
            this._log( LogCode.PARSE_ERROR, "EXT_mesh_gpu_instancing attribute " + name,
                          "the EXT_mesh_gpu_instancing " + name + " accessor of glTF node " + item.gnode.index +
                          " has type " + accessor.type + " and componentType " + accessor.componentType +
                          ", which the extension does not allow; the mesh is drawn once" );
            return false;
        }

        const read = ( name: string, num_components: number ): Float32Array | null | undefined => {
            const accessor = attributes[name];
            return accessor === undefined ? undefined : readAccessor( accessor, num_components );
        };
        const translation = read( "TRANSLATION", 3 );
        const rotation    = read( "ROTATION", 4 );
        const scale       = read( "SCALE", 3 );
        const colors      = read( "_COLOR_0", 4 );
        const value_name  = names.find( name => name.startsWith( "_" ) && name !== "_COLOR_0" );
        for ( const name of names ) {
            if ( name.startsWith( "_" ) && name !== "_COLOR_0" && name !== value_name ) {
                this._log( LogCode.UNSUPPORTED_FEATURE, "EXT_mesh_gpu_instancing attribute " + name,
                              "only the first custom EXT_mesh_gpu_instancing attribute (" + value_name + ") is used; " + name + " is ignored" );
            }
        }
        const values      = value_name !== undefined ? read( value_name, 4 ) : undefined;
        if ( translation === null || rotation === null || scale === null || colors === null || values === null ) {
            this._log( LogCode.PARSE_ERROR, "EXT_mesh_gpu_instancing attribute data",
                          "EXT_mesh_gpu_instancing attribute data cannot be read; the mesh is drawn once" );
            return false;
        }

        const transforms = new Float32Array( count * 16 );
        const t: Vector3 = [ 0, 0, 0 ];
        const q: Vector4 = [ 0, 0, 0, 1 ];
        const s: Vector3 = [ 1, 1, 1 ];
        const m = GeoMath.createMatrix();
        for ( let i = 0; i < count; ++i ) {
            if ( translation ) { t[0] = translation[i * 3]; t[1] = translation[i * 3 + 1]; t[2] = translation[i * 3 + 2]; }
            if ( rotation )    { q[0] = rotation[i * 4]; q[1] = rotation[i * 4 + 1]; q[2] = rotation[i * 4 + 2]; q[3] = rotation[i * 4 + 3]; }
            if ( scale )       { s[0] = scale[i * 3]; s[1] = scale[i * 3 + 1]; s[2] = scale[i * 3 + 2]; }
            GeoMath.quat_to_matrix( s, q, m );
            m[12] = t[0]; m[13] = t[1]; m[14] = t[2];
            transforms.set( m, i * 16 );
        }
        // インスタンス行列は頂点の巻き順を直さないので、鏡像のインスタンスでは片面材質の表の面が裏として
        // カリングされる。見た目だけでは気付けないため、ノードごとに 1 回知らせる
        if ( scale !== undefined && hasMirroredInstance( scale, count ) ) {
            this._log( LogCode.UNSUPPORTED_FEATURE, "EXT_mesh_gpu_instancing mirrored instance",
                          "glTF node " + item.gnode.index + " has EXT_mesh_gpu_instancing instances whose SCALE components multiply to a negative value; " +
                          "the winding order is not flipped, so the front faces of single-sided materials are culled" );
        }
        if ( colors && attributes._COLOR_0.type !== "VEC4" ) {
            for ( let i = 0; i < count; ++i ) colors[i * 4 + 3] = 1;
        }

        const node = new InstancedMeshNode( count, {
            levels: [ { geometric_error: 0, parts: prims.map( prim => ( { mesh: prim.mesh, material: prim.material } ) ) } ],
            attributes: values ? [ { name: "value", size: 4 } ] : [],
        } );
        prims.forEach( ( prim, part ) => record.instanced_parts.push( { node, slot: node._partSlot( 0, part ), prim } ) );
        node.setCount( count );
        node.setInstanceTransforms( 0, transforms );
        if ( colors ) node.setInstanceColors( 0, colors );
        if ( values ) node.setInstanceAttributes( "value", 0, values );
        item.node.addChild( node );
        return true;
    }


    private _checkNotDisposed(): void
    {
        if ( this._disposed ) {
            throw new Error( "the ModelAsset has been disposed" );
        }
    }


    private _getInstanceRecord( instance: Node ): InstanceRecord
    {
        const record = this._instances.get( instance );
        if ( record === undefined ) {
            if ( this._instanced_nodes.has( instance ) ) {
                throw new Error( "named nodes, animation and material variants are not supported for instanced models" );
            }
            throw new Error( "the node is not an instance of this ModelAsset" );
        }
        return record;
    }


    /** 同じ問題 (code・feature・文の組) は 1 回だけ出す。createInstance() などは配置のたびに同じ判定を通る */
    private _log( code: LogCode, feature: string, message: string, source: LogSource = LogSource.GLTF ): void
    {
        if ( !markOnce( this, code + "\0" + feature + "\0" + message ) ) {
            return;
        }
        this._scene.log( new MaprayError( code, message, { feature, target: this, source } ) );
    }


    /** シェーダーが読まない頂点属性は、バッファには載るが描画に使われない */
    private _logUnusedAttributes( iprim: GltfPrimitive ): void
    {
        for ( const name in iprim.attributes ) {
            if ( name in VERTEX_ATTRIB_IDS ) continue;
            this._log( LogCode.UNSUPPORTED_FEATURE, name, "the vertex attribute " + name + " is not supported; it is not used for drawing" );
        }
    }


}


namespace ModelAsset {


export interface Option {
    /**
     * リソースリクエスト変換コールバック (`resource` を URL 文字列で指定した場合に使用される)
     */
    transform?: Resource.TransformCallback;

    /**
     * 読み込み完了時に呼び出されるコールバック
     */
    onLoad?: Loader.FinishCallback;

    /**
     * `KHR_lights_punctual` のライトを読み込むかどうか (既定値: `true`)
     *
     * 読み込まれたライトは {@link mapray.Scene.punctual_distance} の範囲内で有効となり、
     * ディレクショナルライトはシーン内で最大 1 灯のみ採用される。
     * {@link ModelAsset.createInstancedNode} で生成したノードおよび {@link mapray.ModelEntity} はライトを持たない。
     * `false` の場合、ライトとカメラの双方を持つノードは {@link CameraNode} として生成される。
     */
    lights?: boolean;
}


/**
 * {@link ModelAsset.createParts} のオプション
 */
export interface PartsOption {

    /** パーツに設定するマテリアルフック (既定値: `null`) */
    material_hook?: MaterialHook | null;

    /** パーツがシャドウを落とすかどうか (既定値: `true`) */
    cast_shadows?: boolean;

}


} // namespace ModelAsset


// glTF 属性名 -> 頂点属性 ID (skinning の属性を ModelContainer の表に足したもの)
const VERTEX_ATTRIB_IDS = {
    ...GLTF_VERTEX_ATTRIB_IDS,
    'JOINTS_0':  "a_joint",
    'WEIGHTS_0': "a_weight",
};


// glTF の channel.target.path -> Node のアニメーションパラメータ名
const CHANNEL_PARAMS: { [path: string]: ChannelParam | undefined } = {
    translation: "position",
    rotation:    "orientation",
    scale:       "scale",
};

type ChannelParam = "position" | "orientation" | "scale";

type ChannelKind = "node" | "material" | "light" | "camera" | "morph";

interface ChannelTarget {
    kind: ChannelKind;
    target: number;       // glTF の node / material / light 索引
    param: string;        // バインド先の BindingBlock のパラメータ名 (光源の "intensity" はバインド時に種別で決定する)
    components: number;
    scale: number;        // 値に掛ける係数 (glTF のラジアンを度へ)
    boolean: boolean;     // 真偽値 (出力は unsigned byte、ステップ補間)
}

const POINTER_TARGETS: { pattern: RegExp; kind: ChannelKind; param: string; components: number; scale?: number; boolean?: boolean }[] = [
    { pattern: /^\/nodes\/(\d+)\/translation$/, kind: "node", param: "position",    components: 3 },
    { pattern: /^\/nodes\/(\d+)\/rotation$/,    kind: "node", param: "orientation", components: 4 },
    { pattern: /^\/nodes\/(\d+)\/scale$/,       kind: "node", param: "scale",       components: 3 },
    { pattern: /^\/nodes\/(\d+)\/extensions\/KHR_node_visibility\/visible$/, kind: "node", param: "visible", components: 1, boolean: true },
    { pattern: /^\/nodes\/(\d+)\/weights$/, kind: "morph", param: "morph_weights", components: 1 },
    { pattern: /^\/materials\/(\d+)\/pbrMetallicRoughness\/baseColorFactor$/, kind: "material", param: "base_color", components: 4 },
    { pattern: /^\/materials\/(\d+)\/pbrMetallicRoughness\/metallicFactor$/,  kind: "material", param: "metallic",   components: 1 },
    { pattern: /^\/materials\/(\d+)\/pbrMetallicRoughness\/roughnessFactor$/, kind: "material", param: "roughness",  components: 1 },
    { pattern: /^\/materials\/(\d+)\/emissiveFactor$/, kind: "material", param: "emissive",     components: 3 },
    { pattern: /^\/materials\/(\d+)\/alphaCutoff$/,    kind: "material", param: "alpha_cutoff", components: 1 },
    { pattern: /^\/materials\/(\d+)\/extensions\/KHR_materials_emissive_strength\/emissiveStrength$/, kind: "material", param: "emissive_strength", components: 1 },
    { pattern: /^\/materials\/(\d+)\/extensions\/KHR_materials_ior\/ior$/,                            kind: "material", param: "ior",               components: 1 },
    { pattern: /^\/materials\/(\d+)\/extensions\/KHR_materials_specular\/specularFactor$/,            kind: "material", param: "specular",          components: 1 },
    { pattern: /^\/materials\/(\d+)\/extensions\/KHR_materials_specular\/specularColorFactor$/,       kind: "material", param: "specular_color",    components: 3 },
    { pattern: /^\/materials\/(\d+)\/extensions\/KHR_materials_diffuse_roughness\/diffuseRoughnessFactor$/, kind: "material", param: "diffuse_roughness", components: 1 },
    { pattern: /^\/materials\/(\d+)\/extensions\/KHR_materials_transmission\/transmissionFactor$/, kind: "material", param: "transmission", components: 1 },
    { pattern: /^\/materials\/(\d+)\/extensions\/KHR_materials_dispersion\/dispersion$/, kind: "material", param: "dispersion", components: 1 },
    { pattern: /^\/cameras\/(\d+)\/perspective\/yfov$/,        kind: "camera", param: "vertical_fov", components: 1, scale: 1 / GeoMath.DEGREE },
    { pattern: /^\/cameras\/(\d+)\/perspective\/aspectRatio$/, kind: "camera", param: "aspect_ratio", components: 1 },
    { pattern: /^\/cameras\/(\d+)\/perspective\/znear$/,       kind: "camera", param: "near",         components: 1 },
    { pattern: /^\/cameras\/(\d+)\/perspective\/zfar$/,        kind: "camera", param: "far",          components: 1 },
    { pattern: /^\/extensions\/KHR_lights_punctual\/lights\/(\d+)\/color$/,     kind: "light", param: "color",     components: 3 },
    { pattern: /^\/extensions\/KHR_lights_punctual\/lights\/(\d+)\/intensity$/, kind: "light", param: "intensity", components: 1 },
    { pattern: /^\/extensions\/KHR_lights_punctual\/lights\/(\d+)\/range$/,     kind: "light", param: "range",     components: 1 },
    { pattern: /^\/extensions\/KHR_lights_punctual\/lights\/(\d+)\/spot\/innerConeAngle$/, kind: "light", param: "inner_cone_angle", components: 1, scale: 1 / GeoMath.DEGREE },
    { pattern: /^\/extensions\/KHR_lights_punctual\/lights\/(\d+)\/spot\/outerConeAngle$/, kind: "light", param: "outer_cone_angle", components: 1, scale: 1 / GeoMath.DEGREE },
];


/**
 * アクセサを Float32Array で読み出す (1 要素 num_components 個。足りない成分は 0、余る成分は捨てる)
 *
 * 正規化整数は glTF の規約で [-1, 1] / [0, 1] へ戻す。読めないときは null。
 */
function readAccessor( accessor: GltfAccessor, num_components: number ): Float32Array | null
{
    const component = ACCESSOR_COMPONENTS[accessor.componentType];
    const src_components = ACCESSOR_TYPE_COMPONENTS[accessor.type];
    const view = accessor.bufferView;
    const binary = view.buffer.binary;
    if ( component === undefined || src_components === undefined || !binary ) {
        return null;
    }
    const byte_stride = view.byteStride || src_components * component.bytes;
    const offset = view.byteOffset + accessor.byteOffset;
    const length = ( accessor.count - 1 ) * byte_stride + src_components * component.bytes;
    if ( offset % component.bytes !== 0 || byte_stride % component.bytes !== 0 || offset + length > binary.byteLength ) {
        return null;
    }
    const stride = byte_stride / component.bytes;
    const data = new component.array( binary, offset, length / component.bytes );
    const scale = accessor.normalized ? component.scale : 1;
    // 符号付き正規化は -128 / -32768 が -1 を越えるので仕様どおり clamp する
    const floor = accessor.normalized && component.signed ? -1 : -Infinity;
    const n = Math.min( src_components, num_components );
    const out = new Float32Array( accessor.count * num_components );
    for ( let i = 0; i < accessor.count; ++i ) {
        for ( let c = 0; c < n; ++c ) {
            out[i * num_components + c] = Math.max( data[i * stride + c] * scale, floor );
        }
    }
    return out;
}


const ACCESSOR_COMPONENTS: { [type: number]: { array: any; bytes: number; scale: number; signed: boolean } } = {
    5120: { array: Int8Array,    bytes: 1, scale: 1 / 127,   signed: true },
    5121: { array: Uint8Array,   bytes: 1, scale: 1 / 255,   signed: false },
    5122: { array: Int16Array,   bytes: 2, scale: 1 / 32767, signed: true },
    5123: { array: Uint16Array,  bytes: 2, scale: 1 / 65535, signed: false },
    5125: { array: Uint32Array,  bytes: 4, scale: 1,         signed: false },
    5126: { array: Float32Array, bytes: 4, scale: 1,         signed: false },
};

const ACCESSOR_TYPE_COMPONENTS: { [type: string]: number } = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };
const ACCESSOR_TYPE_OF_COMPONENTS: { [n: number]: string } = { 1: "SCALAR", 3: "VEC3", 4: "VEC4" };


/**
 * EXT_mesh_gpu_instancing が属性ごとに認める accessor か
 *
 * 拡張の仕様では TRANSLATION と SCALE は float の VEC3、ROTATION は float か、正規化した byte・short の VEC4。
 */
const INSTANCING_ATTRIBUTE_SPECS: { [name: string]: ( accessor: GltfAccessor ) => boolean } = {
    TRANSLATION: accessor => accessor.type === "VEC3" && accessor.componentType === 5126,
    SCALE:       accessor => accessor.type === "VEC3" && accessor.componentType === 5126,
    ROTATION:    accessor => accessor.type === "VEC4" &&
                             ( accessor.componentType === 5126 ||
                               ( accessor.normalized && ( accessor.componentType === 5120 || accessor.componentType === 5122 ) ) ),
};


/** スケールの成分の積が負になるインスタンスがあるか */
function hasMirroredInstance( scale: Float32Array, count: number ): boolean
{
    for ( let i = 0; i < count; ++i ) {
        if ( scale[i * 3] * scale[i * 3 + 1] * scale[i * 3 + 2] < 0 ) {
            return true;
        }
    }
    return false;
}


interface SharedPrimitive {
    mesh: Mesh;
    material: PbrMaterial;
    variants: Map<number, PbrMaterial>;   // KHR_materials_variants の variant 索引 -> 材質
    morph: MorphTargetTexture | null;
}

interface Clip {
    name: string;
    channels: Channel[];
    duration: number;     // 秒 (キーフレーム時刻の最大値)
}

interface Channel {
    kind: ChannelKind;
    target: number;       // glTF の node / material / light 索引
    param: string;
    curve: Curve;
}

interface SkinData {
    joints: number[];     // glTF node 索引
    inverse_bind: Float32Array;
}

interface MeshItem {
    node: Node;
    gnode: GltfNode;
}

interface InstanceRecord {
    by_index: Map<number, Node>;
    by_name: Map<string, Node>;
    bound: Map<Updater, BoundParameter[]>;
    mesh_nodes: { node: MeshNode; prim: SharedPrimitive }[];
    // EXT_mesh_gpu_instancing の InstancedMeshNode の部品 (作ったときのレベル 0 の部品)
    instanced_parts: { node: InstancedMeshNode; slot: PartSlot; prim: SharedPrimitive }[];
}

interface BoundParameter {
    block: BindingBlock;
    param: string;
}


// gltf/ (JavaScript 実装) の使用箇所の最小の型付け
interface GltfContent {
    gjson?: { extensionsUsed?: string[] };
    scenes: GltfScene[];
    default_scene_index: number;
    animations: GltfAnimation[];
    skins: GltfSkin[];
    lights: GltfLight[];
    cameras: GltfCamera[];
    material_variants: string[];
}

interface GltfCamera {
    type: string;
    perspective?: { yfov: number; aspectRatio?: number; znear: number; zfar?: number };
}

interface GltfLight {
    type: string;
    color?: Vector3;
    intensity?: number;
    range?: number;
    spot?: { innerConeAngle?: number; outerConeAngle?: number };
}

interface GltfScene {
    root_nodes: GltfNode[];
}

interface GltfNode {
    index: number;
    children: GltfNode[];
    matrix: Matrix | null;
    translation: Vector3 | null;
    rotation: Vector4 | null;
    scale: Vector3 | null;
    mesh: GltfMesh | null;
    skin: number;
    light: number;
    camera: number;
    visible: boolean;
    weights: number[] | null;
    instancing: { [name: string]: GltfAccessor } | null;
    commonData: { getName(): string | null };
}

interface GltfMesh {
    index: number;
    primitives: GltfPrimitive[];
    weights: number[] | null;
    target_names: ( string | null )[] | null;
}

interface GltfPrimitive {
    attributes: { [name: string]: GltfAccessor };
    material: GltfMaterial | null;
    variant_materials: Map<number, GltfMaterial>;
    targets: { [name: string]: GltfAccessor }[];
}

interface GltfMaterial {
    index: number;
}

interface GltfAnimation {
    name: string | null | undefined;
    channels: GltfAnimationChannel[];
}

interface GltfAnimationChannel {
    target: number;
    transform: string;
    pointer: string | null;
    interpolation: string | undefined;
    time: GltfAccessor;
    value_data: GltfAccessor;
}

interface GltfSkin {
    inverse_bind_matrices: GltfAccessor | null;
    joints: number[];
}

interface GltfAccessor {
    componentType: number;
    type: string;
    normalized: boolean;
    count: number;
    byteOffset: number;
    bufferView: { byteOffset: number; byteStride: number; buffer: { binary: ArrayBuffer | null } };
}


export default ModelAsset;
