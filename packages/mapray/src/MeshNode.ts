import Node from "./Node";
import Mesh from "./Mesh";
import type ModelMesh from "./ModelMesh";
import PbrMaterial from "./PbrMaterial";
import ModelMaterial from "./ModelMaterial";
import MaterialHook from "./MaterialHook";
import type GLEnv from "./GLEnv";
import type InstanceBuffer from "./InstanceBuffer";
import type JointMatrixTexture from "./JointMatrixTexture";
import MorphTargetTexture, { MAX_MORPH_TARGETS } from "./MorphTargetTexture";
import Type from "./animation/Type";
import GeoMath, { Matrix, Vector4 } from "./GeoMath";
import { MaprayError, LogCode, LogLevel, LogSource } from "./MaprayError";
import type Scene from "./Scene";
import type Light from "./Light";
import type LodNode from "./LodNode";


/** すべてのライトチャンネル (Light.ALL_LIGHT_CHANNELS と同値。Light を値として import すると循環するため複製) */
const ALL_LIGHT_CHANNELS = 0xFFFFFFFF;

const NO_MORPH_TARGET_NAMES: readonly ( string | null )[] = Object.freeze( [] );


/**
 * メッシュを描画するシーングラフのノード
 *
 * {@link ModelMesh} と {@link PbrMaterial} の組を 1 つ保持し、ノードのワールド行列の位置・姿勢で
 * 描画する。メッシュは {@link mapray.Scene.createMesh} またはプリミティブ生成メソッド
 * ({@link mapray.Scene.createBoxMesh} など) で作成する。同一のメッシュや
 * `PbrMaterial` を複数の `MeshNode` で共有することもできる。
 *
 * マテリアルのプロパティ変更は、テクスチャの着脱やアルファモードの変更といったシェーダ構成に
 * 関わるものも含め、次フレームの描画から自動的に反映される。
 *
 * モーフターゲットを持つメッシュ ({@link mapray.MeshData.morph_targets} または glTF 由来のもの) を描画する場合:
 *
 * ターゲットの重みは {@link morph_weights} および {@link setMorphWeights} で取得・設定できる。
 * また、アニメーションのバインド対象パラメータとして `morph_weight0` 〜 `morph_weight7` (ターゲットのインデックス順、型は `number`) が公開されており、
 * ターゲット数を超える番号のパラメータに値を設定しても無視される。
 */
class MeshNode extends Node {

    /** @internal */
    static override readonly CLASS_NAME: string = "MeshNode";


    private _mesh: Mesh;

    private _material: PbrMaterial;

    private _renderable: Renderable | null;

    /**
     * mesh / material の差し替えで shader variant の再解決が必要か
     * @internal
     */
    protected _program_dirty: boolean;

    /**
     * variant の解決に失敗した (失敗中は描かない)。mesh / material / フックの差し替えで再試行する
     * @internal
     */
    protected _program_failed: boolean;

    private _model_material: ModelMaterial | null;

    private _rid_material: ModelMaterial | null;

    private _hook: MaterialHook | null;

    // _hook の log_count のうち見た数 (毎フレームの比較を数 1 つで済ませる) と、この GLEnv の logsFor のうち出した数
    private _hook_logs_seen: number;
    private _hook_logs_done: number;

    // 解決済み variant のフックハッシュ。uniform 登録の追加 (宣言の変化) を検知する
    private _resolved_hook_hash: string | null;

    // 解決済み variant が前提にした大気ライティングの全体デフォルト
    private _resolved_default_mode: string | null;
    private _resolved_material_version: number;

    private _morph: MorphTargetTexture | null;
    // ターゲット数ちょうどの長さ (そのまま uniform 配列に送る)
    private _morph_weights: Float32Array;
    private _morph_bound: boolean;

    private _light_receive_mask: number;

    private _cast_shadows: boolean;


    /**
     * @param mesh      描画するメッシュ
     * @param material  マテリアル
     * @throws TypeError  `mesh` が {@link Scene.createMesh} 等で生成したメッシュでない場合、または `material` が {@link PbrMaterial} でない場合
     * @throws Error      `mesh` が {@link ModelMesh.dispose} 済みの場合
     */
    constructor( mesh: ModelMesh, material: PbrMaterial )
    {
        super();
        if ( !( mesh instanceof Mesh ) ) {
            throw new TypeError( "MeshNode: mesh must be created by a Scene.create*Mesh() method" );
        }
        checkMeshNotDisposed( mesh, "MeshNode" );
        if ( !( material instanceof PbrMaterial ) ) {
            throw new TypeError( "MeshNode: material must be a PbrMaterial" );
        }
        this._mesh = mesh;
        this._material = material;
        this._morph = null;
        this._morph_weights = new Float32Array( 0 );
        this._morph_bound = false;
        this._renderable = null;
        this._program_dirty = true;
        this._program_failed = false;
        this._model_material = null;
        this._rid_material = null;
        this._hook = null;
        this._hook_logs_seen = 0;
        this._hook_logs_done = 0;
        this._resolved_hook_hash = null;
        this._resolved_default_mode = null;
        this._resolved_material_version = -1;
        this._light_receive_mask = ALL_LIGHT_CHANNELS;
        this._cast_shadows = true;
        if ( mesh.morph !== null ) {
            this.setMorph( mesh.morph, null );
        }
    }


    /**
     * 受光するライトチャンネル (32 bit のビットマスク)
     *
     * {@link mapray.Light.light_mask} とのビット論理積が 0 となるライト (点光源・スポットライト・平行光源) からのライティングを受けない (ライトリンキング)。
     * ライティングの評価式自体は変わらない。太陽 ({@link mapray.Sun})・月 ({@link mapray.Moon})・環境マップ (IBL) はこのマスクの対象外。既定値は全ビット有効 ({@link mapray.Light.ALL_LIGHT_CHANNELS})。
     * 子ノードへは継承されない。
     */
    get light_receive_mask(): number { return this._light_receive_mask; }


    /**
     * 受光するライトチャンネルを設定する
     *
     * @param mask  32 bit のビットマスク (符号なし 32 bit 整数に正規化される)
     */
    setLightReceiveMask( mask: number ): void
    {
        this._light_receive_mask = mask >>> 0;
    }


    /**
     * シャドウを落とすか (既定値: `true`)
     *
     * `false` にするとシャドウ深度パス (太陽・月のカスケードシャドウマップ) に描画されなくなる。メインカラーパスの描画および他オブジェクトからのシャドウの受光には影響しない。
     * 編集用ギズモやアイコンなど、影を落とすべきでないオブジェクトに使用する。子ノードへは継承されない。
     */
    get cast_shadows(): boolean { return this._cast_shadows; }


    /**
     * シャドウを落とすかを設定する
     *
     * @param enabled  シャドウを落とす場合は `true`、落とさない場合は `false`
     */
    setCastShadows( enabled: boolean ): void
    {
        this._cast_shadows = enabled;
    }


    /**
     * 描画するメッシュ
     */
    get mesh(): ModelMesh { return this._mesh; }


    /** @internal */
    override _checkGLEnv( glenv: GLEnv ): void
    {
        checkMeshGLEnv( this._mesh, glenv, "MeshNode" );
        this._hook?.requireSourceFor( glenv.shader_language );
        super._checkGLEnv( glenv );
    }


    /**
     * 描画に使うメッシュ
     * @internal
     */
    get drawable_mesh(): Mesh { return this._mesh; }


    /**
     * メッシュを設定
     *
     * @param mesh  描画するメッシュ
     * @throws TypeError  `mesh` が {@link Scene.createMesh} 等で生成したメッシュでない場合
     * @throws Error      ノードが Scene に接続されていて、`mesh` が別の Viewer の Scene で生成したメッシュの場合、または `mesh` が {@link ModelMesh.dispose} 済みの場合
     */
    setMesh( mesh: ModelMesh ): void
    {
        if ( !( mesh instanceof Mesh ) ) {
            throw new TypeError( "MeshNode.setMesh: mesh must be created by a Scene.create*Mesh() method" );
        }
        checkMeshNotDisposed( mesh, "MeshNode.setMesh" );
        if ( this._scene !== null ) {
            checkMeshGLEnv( mesh, this._scene.glenv, "MeshNode.setMesh" );
        }
        this._mesh = mesh;
        // メッシュの変更に伴い、モーフ差分データを差し替え、重みを 0 にリセットする
        this.setMorph( mesh.morph, null );
        this._program_dirty = true;
        this._markTreeChanged();
    }


    /**
     * マテリアル
     */
    get material(): PbrMaterial { return this._material; }


    /**
     * マテリアルを設定
     *
     * @param material  マテリアル
     * @throws TypeError  `material` が {@link PbrMaterial} でない場合
     */
    setMaterial( material: PbrMaterial ): void
    {
        if ( !( material instanceof PbrMaterial ) ) {
            throw new TypeError( "MeshNode.setMaterial: material must be a PbrMaterial" );
        }
        this._material = material;
        this._program_dirty = true;
        this._markTreeChanged();
    }


    /**
     * マテリアルフック
     */
    get material_hook(): MaterialHook | null { return this._hook; }


    /**
     * マテリアルフックを設定
     *
     * このノードの描画に {@link mapray.MaterialHook} を差し込む。`null` で解除。
     * 同じフックを複数のノードで共有してもプログラムは増えない。
     *
     * @param hook  マテリアルフック、または解除する場合は `null`
     *
     * @throws TypeError  `hook` が {@link mapray.MaterialHook} でも `null` でもない場合
     * @throws Error  ノードが Scene に接続されていて、描画するバックエンドの言語のソースが無いステージを `hook` が持つとき (設定は変わらない)
     */
    setMaterialHook( hook: MaterialHook | null ): void
    {
        if ( hook !== null && !( hook instanceof MaterialHook ) ) {
            throw new TypeError( "MeshNode.setMaterialHook: hook must be a MaterialHook or null" );
        }
        if ( this._scene !== null ) hook?.requireSourceFor( this._scene.glenv.shader_language );
        this._hook = hook;
        this._hook_logs_seen = 0;
        this._hook_logs_done = 0;
        this._program_dirty = true;
        if ( hook !== null ) this._scene?.requestPipelineCheck( this );
    }


    /** @internal */
    override _setScene( scene: Scene | null ): void
    {
        const old_scene = this._scene;
        super._setScene( scene );
        if ( scene !== old_scene && this._hook !== null ) scene?.requestPipelineCheck( this );
    }


    /** @internal */
    override _pipelineCheckParts( scene: Scene, out: PipelineCheckPart[] ): void
    {
        this._resolveIfDirty( scene, this._mesh );
        const hook = this._effectiveHook( scene );
        if ( hook === null || this._model_material === null ) return;
        out.push( { mesh: this._mesh, material: this._material, mirrored: this.world_mirrored, hook, model_material: this._model_material,
                    blend: this._material.alpha_mode === PbrMaterial.AlphaMode.BLEND } );
    }


    /**
     * モーフターゲットを設定する
     *
     * @param morph    差分のテクスチャ (null で外す)
     * @param weights  重みの初期値 (glTF の node.weights か mesh.weights。無ければ 0)
     * @internal
     */
    setMorph( morph: MorphTargetTexture | null, weights: ArrayLike<number> | null ): void
    {
        this._morph = morph;
        this._morph_weights = new Float32Array( morph ? morph.target_count : 0 );
        if ( weights ) {
            for ( let i = 0; i < Math.min( weights.length, this._morph_weights.length ); ++i ) this._morph_weights[i] = weights[i];
        }
        if ( morph && !this._morph_bound ) {
            this._setupMorphBindings();
        }
        this._program_dirty = true;
    }


    /** モーフターゲットを持つか @internal */
    get has_morph(): boolean { return this._morph !== null; }


    /**
     * メッシュのモーフターゲット名のリスト (ターゲット順)
     *
     * - {@link mapray.Scene.createMesh} で作成したメッシュ: {@link mapray.MeshData.MorphTarget.name} の値
     * - glTF から読み込んだメッシュ: `mesh.extras.targetNames` の値
     *
     * 名前が存在しない場合 (`targetNames` が未定義、または要素が文字列でない場合を含む) の要素は `null` となる。
     * 要素数は {@link morph_weights} と一致し、モーフターゲットを持たないメッシュでは空配列を返す。
     * 特定のターゲットの重みを操作する際のインデックス取得には `morph_target_names.indexOf("ターゲット名")` を利用できる。
     */
    get morph_target_names(): readonly ( string | null )[] { return this._morph?.names ?? NO_MORPH_TARGET_NAMES; }


    /**
     * モーフターゲットの重みの配列 (ターゲット順)
     *
     * 配列の長さは描画に有効なモーフターゲットの数であり、持たない場合は 0 となる。
     * glTF 由来のメッシュでは先頭 8 個までが対象となる。データが読み込めない場合やテクスチャサイズに収まらない
     * プリミティブはモーフターゲット非対応として扱われ、{@link mapray.Viewer.addEventListenerForLog} にログが通知される。
     *
     * **初期値:**
     * - {@link mapray.Scene.createMesh} で作成したメッシュ: すべて 0
     * - glTF メッシュ (優先順): `node.weights` ＞ `mesh.weights` ＞ 0
     *
     * {@link setMesh} でメッシュを差し替えた場合、重み配列は新しいメッシュのターゲット数に合わせた 0 クリア済みの配列に更新される
     * (以前に取得した配列の参照は描画に反映されなくなる)。
     *
     * @see {@link setMorphWeights}
     */
    get morph_weights(): Readonly<Float32Array> { return this._morph_weights; }


    /**
     * モーフターゲットの重みを一括設定する
     *
     * 設定された重みは次フレームの描画から反映される。
     * 値のクランプは行わないため、0 未満や 1 を超える値もそのまま差分計算に適用される。
     * なお、`morph_weight<i>` パラメータがアニメーションにバインドされている場合、
     * {@link mapray.animation.Updater} による更新のたびに上書きされる。
     *
     * @param weights ターゲット順の重み配列 (長さは {@link morph_weights} と一致させる必要がある)
     *
     * @throws RangeError  `weights` の長さが {@link morph_weights} の長さと異なる場合
     */
    setMorphWeights( weights: ArrayLike<number> ): void
    {
        if ( weights.length !== this._morph_weights.length ) {
            throw new RangeError( "MeshNode.setMorphWeights: weights must have " + this._morph_weights.length + " elements" );
        }
        for ( let i = 0; i < weights.length; ++i ) {
            this._morph_weights[i] = weights[i];
        }
    }


    // 入口はモーフを持つノードにだけ作る (無いノードに 8 本の空の入口を見せない)
    private _setupMorphBindings(): void
    {
        const number = Type.find( "number" );
        for ( let i = 0; i < MAX_MORPH_TARGETS; ++i ) {
            this._animation.addEntry( "morph_weight" + i, [number], null, ( value: any ) => {
                if ( i < this._morph_weights.length ) this._morph_weights[i] = value;
            } );
        }
        this._morph_bound = true;
    }


    /** @internal */
    override _collectRenderables( out: Renderable[], lights: Light[] | null ): void
    {
        if ( !this.visible ) {
            return;
        }
        const scene = this._scene;
        if ( scene !== null ) {
            this._beginRecord( scene );
            const renderable = this._updateRenderable( scene, this._mesh );
            if ( !this._program_failed ) {
                out.push( renderable );
            }
        }
        super._collectRenderables( out, lights );
    }


    /**
     * LodNode の遷移前の旧レベルにあるこのノードを、フックが fade を参照するときのみ、フェード値 fade (負) でメインカラーパス専用に出力する
     *
     * 子は辿らない (LodNode が辿る)。
     * @internal
     */
    _collectFadingOut( out: Renderable[], fade: number ): void
    {
        const scene = this._scene;
        if ( scene === null ) return;
        const renderable = this._updateRenderable( scene, this._mesh );
        if ( this._program_failed || renderable.hook?.reads_fade !== true ) return;
        this._beginRecord( scene );
        renderable.lod_fade = fade;
        out.push( renderable );
    }


    /**
     * Renderable の内容を現在の mesh / material に合わせて確定する
     *
     * @param mesh  描画に使うメッシュ ({@link drawable_mesh})
     * @internal
     */
    protected _updateRenderable( scene: Scene, mesh: Mesh ): Renderable
    {
        this._resolveIfDirty( scene, mesh );
        if ( this._hook !== null && this._hook.log_count !== this._hook_logs_seen ) {
            this._hook_logs_seen = this._hook.log_count;
            this._hook_logs_done = logHookItems( scene, this, this._hook, this._hook_logs_done );
        }

        let renderable = this._renderable;
        if ( renderable === null ) {
            renderable = this._renderable = {
                mesh,
                material: this._material,
                world_matrix: this._world_matrix,
                mirrored: false,
                bounding_sphere: mesh.bounding_sphere,
                blend: false,
                transmission: false,
                node: this,
                model_material: this._model_material as ModelMaterial,
                rid_material: this._rid_material as ModelMaterial,
                bounds_margin: 0,
                sort_z: 0,
                draw_group: 0,
                cell_x: 0,
                cell_y: 0,
                cell_z: 0,
                merge_group: -1,
                view_sphere: GeoMath.createVector4(),
                screen_error: NaN,
                view_mask: 0,
                cull_slot: -1,
            };
        }

        renderable.mesh = mesh;
        renderable.material = this._material;
        renderable.mirrored = this.world_mirrored;
        renderable.bounding_sphere = mesh.bounding_sphere;
        renderable.morph = this._morph ?? undefined;
        renderable.morph_weights = this._morph ? this._morph_weights : undefined;
        renderable.bounds_margin = this._bounds_margin_used;
        renderable.light_receive_mask = this._light_receive_mask;
        renderable.cast_shadows = this._cast_shadows;
        const hook = this._effectiveHook( scene );
        renderable.hook = hook ?? undefined;
        if ( hook?.reads_lod ) {
            setAncestorLod( this, renderable );
        }
        else {
            renderable.lod_fade = 0;
        }
        if ( this._morph || ( hook?.has_vertex && this._bounds_margin_used <= 0 ) ) {
            // 重みやフックで頂点が球の外へ出るので視錐台判定に使わない (SkinnedMeshNode と同じ)。フックの移動量の上限は余白で宣言できる (モーフには効かない)。
            renderable.bounding_sphere = undefined;
        }
        renderable.model_material = this._model_material as ModelMaterial;
        renderable.rid_material = this._rid_material as ModelMaterial;
        // ModelMaterial.isTranslucent と同じ判定
        renderable.blend = this._material.alpha_mode === PbrMaterial.AlphaMode.BLEND;
        renderable.transmission = !renderable.blend && this._model_material?.options.has_transmission === true;

        return renderable;
    }


    /**
     * 解決済みの variant が現在の mesh / material / フックに対して古いか
     *
     * uniform 登録の追加は宣言 (= ハッシュ) を変えるので variant を組み直す。
     * @internal
     */
    protected _variantsDirty( scene: Scene ): boolean
    {
        const hook_hash = this._effectiveHook( scene )?.hashFor( scene.glenv ) ?? null;
        return this._program_dirty || hook_hash !== this._resolved_hook_hash
            || this._material.variant_version !== this._resolved_material_version
            || ModelMaterial.defaultLightingMode( scene ) !== this._resolved_default_mode;
    }


    /**
     * variant を現在の構成で解決済みとして記録する
     * @internal
     */
    protected _markVariantsResolved( scene: Scene ): void
    {
        this._resolved_default_mode = ModelMaterial.defaultLightingMode( scene );
        this._resolved_hook_hash = this._effectiveHook( scene )?.hashFor( scene.glenv ) ?? null;
        this._resolved_material_version = this._material.variant_version;
        this._program_dirty = false;
    }


    /** variant が古ければ解決し直す */
    private _resolveIfDirty( scene: Scene, mesh: Mesh ): void
    {
        if ( this._variantsDirty( scene ) ) {
            this._program_failed = false;
            this._resolveMaterials( scene, mesh );
            this._markVariantsResolved( scene );
        }
    }


    /** SCENE / RID の shader variant を解決する */
    private _resolveMaterials( scene: Scene, mesh: Mesh ): void
    {
        const variants = this._resolveVariants( scene, mesh, this._material );
        this._model_material = variants ? variants[0] : null;
        this._rid_material = variants ? variants[1] : null;
    }


    /**
     * mesh / material の組の SCENE / RID の shader variant を解決する
     *
     * フック付きの variant を作れないときはフック無しへフォールバックする
     * (ログは {@link logHookItems})。それ以外の失敗は
     * `_program_failed` を立ててログにし、null を返す。
     * フックのコンパイル失敗は、描くときに分かる ({@link Material.isPipelineReady})。
     *
     * @return [SCENE variant, RID variant]、失敗時は null
     * @internal
     */
    protected _resolveVariants( scene: Scene, mesh: Mesh, material: PbrMaterial ): [ ModelMaterial, ModelMaterial ] | null
    {
        const resolved = resolveVariantPair( scene, material, this._hook, () => this._variantOptions( scene, mesh, material ), this );
        if ( typeof resolved === "string" ) {
            this._program_failed = true;
            scene.log( new MaprayError( LogCode.SHADER_ERROR, "MeshNode '" + this.name + "' is not drawn: " + resolved,
                                         { target: this, level: LogLevel.ERROR } ) );
            return null;
        }
        return resolved;
    }


    /** 描画へ実際に適用するフック (コンパイル失敗でフォールバック済みなら null) */
    private _effectiveHook( scene: Scene, material: PbrMaterial = this._material ): MaterialHook | null
    {
        return effectiveHook( this._hook, material, scene.glenv );
    }


    /**
     * shader variant のオプションを構築する (派生クラスは variant 軸を追加できる)
     * @internal
     */
    protected _variantOptions( scene: Scene, mesh: Mesh, material: PbrMaterial ): ModelMaterial.Option
    {
        const options = meshVariantOptions( scene, mesh, material, this._effectiveHook( scene, material ), this );
        if ( this._morph ) {
            options.morph_targets  = this._morph.target_count;
            options.morph_normals  = this._morph.has_normals;
            options.morph_tangents = this._morph.has_tangents;
        }
        return options;
    }

}


/**
 * 祖先の LodNode の直前の選択を、フックの LOD の入力として renderable に書く (祖先に無ければ・値が無ければ 0)
 *
 * lod_blend と level は最も近い祖先の LodNode の、node を含むレベルのもの。fade は node を含むレベルがフェードの途中の、最も近い祖先の LodNode のもの。
 */
function setAncestorLod( node: Node, renderable: Renderable ): void
{
    const fades = ( node._scene?.lod_fade_length ?? 0 ) > 0;
    let found = false;
    let fade = 0;
    for ( let child: Node = node, p = node.parent; p !== null; child = p, p = p.parent ) {
        if ( !p.isClass( "LodNode" ) ) continue;
        const lod = p as LodNode;
        if ( !found ) {
            found = true;
            const blend = lod._blendOf( child );
            renderable.lod_blend = ( blend === blend ) ? blend : 0;
            renderable.lod_level = Math.max( lod._levelOf( child ), 0 );
        }
        if ( !fades ) break;
        fade = lod._fadeOf( child );
        if ( fade !== 0 ) break;
    }
    if ( !found ) {
        renderable.lod_blend = 0;
        renderable.lod_level = 0;
    }
    renderable.lod_fade = fade;
}


/**
 * mesh のバッファが glenv の WebGL コンテキストにあることを確かめる
 *
 * @throws Error  別の Viewer の Scene が生成したメッシュのとき
 * @internal
 */
export function checkMeshGLEnv( mesh: Mesh, glenv: GLEnv, context: string ): void
{
    if ( mesh.glenv !== glenv ) {
        throw new Error( context + ": mesh was created by a Scene of another Viewer" );
    }
}


/**
 * dispose() 済みのメッシュなら投げる
 * @internal
 */
export function checkMeshNotDisposed( mesh: Mesh, context: string ): void
{
    if ( mesh.disposed ) {
        throw new Error( context + ": mesh has been disposed" );
    }
}


/**
 * 描画へ実際に適用するフック (コンパイル失敗でフォールバック済みなら null)
 * @internal
 */
export function effectiveHook( hook: MaterialHook | null, material: PbrMaterial, glenv: GLEnv ): MaterialHook | null
{
    if ( !hook || hook.isBrokenFor( glenv ) ) return null;
    // unlit には material の差し込み点が無いので、materialFinal も頂点フックも無いフックは介入しない
    if ( material.unlit && !hook.has_vertex && !hook.has_final ) return null;
    return hook;
}


/**
 * メッシュの属性・マテリアル・フックから shader variant のオプションを構築する (モーフ・スキン・インスタンシングの軸は呼び出し側が足す)
 *
 * 品質の設定や属性の不足で使わないことにした材質の機能は、target を対象にしてログにする。
 *
 * @param hook    描画へ適用するフック ({@link effectiveHook} の結果)
 * @param target  ログの対象 (このメッシュを描くノード)
 * @internal
 */
export function meshVariantOptions( scene: Scene, mesh: Mesh, material: PbrMaterial, hook: MaterialHook | null, target: Node ): ModelMaterial.Option
{
    const attrs = mesh.attribute_data;
    const options = ModelMaterial.optionsFor( {
        NORMAL:     attrs["a_normal"],
        TANGENT:    attrs["a_tangent"],
        COLOR_0:    attrs["a_color"],
        TEXCOORD_1: attrs["a_texcoord1"],
    }, material, scene.pbr_quality );
    if ( !attrs["a_normal"] ) {
        options.flat_normal = mesh.draws_triangles;
    }

    if ( !attrs["a_texcoord"] ) {
        // テクスチャ座標の無いメッシュで texture variant を組むと属性の既定値で
        // 全テクセルが同一点になるため、テクスチャ系オプションを無効化する
        options.no_texcoord = true;
        options.has_texture = false;
        options.has_metallic_roughness_map = false;
        options.has_normal_map = false;
        options.has_emissive_map = false;
        options.has_occlusion_map = false;
        options.has_texcoord_1 = false;
        options.has_specular_map = false;
        options.has_specular_color_map = false;
        options.has_diffuse_roughness_map = false;
        options.diffuse_roughness_from_mr_map = false;
        options.has_anisotropy_map = false;
        options.has_transmission_map = false;
        options.has_volume_map = false;
        // 接線を UV の微分で求めるので、TANGENT も無ければ異方性は組めない
        if ( !attrs["a_tangent"] ) options.has_anisotropy = false;
        options.occlusion_from_mr_map = false;
        options.specular_color_from_specular_map = false;
        options.clearcoat_roughness_from_clearcoat_map = false;
        options.sheen_roughness_from_color_map = false;
        options.iridescence_thickness_from_iridescence_map = false;
        options.has_clearcoat_map = false;
        options.has_clearcoat_roughness_map = false;
        options.has_clearcoat_normal_map = false;
        options.has_sheen_color_map = false;
        options.has_sheen_roughness_map = false;
        options.has_iridescence_map = false;
        options.has_iridescence_thickness_map = false;
    }

    if ( hook ) {
        options.hook = hook;
    }

    logUnusedMaterialFeatures( scene, target, mesh, material, options );
    return options;
}


/**
 * material が持つのに options が使わない機能、および読めない texCoord を target を対象にしてログにする
 */
function logUnusedMaterialFeatures( scene: Scene, target: Node, mesh: Mesh, material: PbrMaterial, options: ModelMaterial.Option ): void
{
    const quality = scene.pbr_quality;
    const attrs = mesh.attribute_data;
    const dropped = ( feature: string, used: boolean | undefined, code: LogCode, reason: string ) => {
        if ( used ) return;
        const source = code === LogCode.MISSING_REFERENCE ? LogSource.GLTF : LogSource.RENDERING;
        scene.log( new MaprayError( code, "node '" + target.name + "' is drawn without " + feature + " (" + reason + ")",
                                    { feature, target, level: LogLevel.WARNING, source } ) );
    };
    const by_quality = "pbr_quality \"" + quality + "\"";
    const DISABLED = LogCode.DISABLED_FEATURE;

    if ( material.clearcoat ) dropped( "KHR_materials_clearcoat", options.has_clearcoat, DISABLED, by_quality );
    if ( material.sheen ) dropped( "KHR_materials_sheen", options.has_sheen, DISABLED, by_quality );
    if ( material.iridescence ) dropped( "KHR_materials_iridescence", options.has_iridescence, DISABLED, by_quality );
    if ( material.anisotropy ) {
        if ( quality !== "full" ) dropped( "KHR_materials_anisotropy", options.has_anisotropy, DISABLED, by_quality );
        else dropped( "KHR_materials_anisotropy", options.has_anisotropy, LogCode.MISSING_REFERENCE,
                      !attrs["a_normal"] ? "the mesh has no NORMAL" : "the mesh has neither TEXCOORD_0 nor TANGENT" );
    }
    // unlit は仕様で他の材質の値を使わないので、使わないことはログにしない
    if ( material.transmission > 0 && !material.unlit ) {
        if ( quality !== "full" ) dropped( "KHR_materials_transmission", options.has_transmission, DISABLED, by_quality );
        else dropped( "KHR_materials_transmission", options.has_transmission, LogCode.UNSUPPORTED_FEATURE, "alphaMode BLEND is drawn as a translucent surface" );
    }
    if ( material.diffuse_roughness > 0 ) dropped( "KHR_materials_diffuse_roughness", options.has_diffuse_roughness, DISABLED, by_quality );
    if ( ( material.specular_texture || material.specular_color_texture ) && attrs["a_texcoord"] ) {
        dropped( "KHR_materials_specular textures", options.has_specular_map || options.has_specular_color_map, DISABLED, by_quality );
    }

    // メッシュに TEXCOORD_1 が無いと、シェーダーは TEXCOORD_1 を指すテクスチャを TEXCOORD_0 で描く
    const has_tc1 = !!attrs["a_texcoord1"];
    for ( const ref of ModelMaterial.textureRefsOf( material ) ) {
        if ( ref.tex_coord === 1 && !has_tc1 ) {
            scene.log( new MaprayError( LogCode.MISSING_REFERENCE,
                "node '" + target.name + "': a texture uses TEXCOORD_1, which the mesh does not have; it is drawn with TEXCOORD_0",
                { feature: "TEXCOORD_1", target, source: LogSource.GLTF } ) );
        }
    }
}


/**
 * scene の GLEnv のフックのログのうち done 番目以降を node を対象にして出し、出した後の数を返す
 * @internal
 */
export function logHookItems( scene: Scene, node: Node, hook: MaterialHook, done: number ): number
{
    const logs = hook.logsFor( scene.glenv );
    for ( let i = done; i < logs.length; ++i ) {
        const item = logs[i];
        scene.log( new MaprayError( item.code, "node '" + node.name + "': " + item.message, { feature: item.feature, target: node } ) );
    }
    return logs.length;
}


/**
 * SCENE / RID の shader variant を解決する。フック付きの variant を作れないときは、フック無しへフォールバックする
 *
 * optionsFor は描画へ適用するフック ({@link effectiveHook}) を前提にオプションを作る。フック付きで作れなければ
 * MaterialHook.markCompileFailed で記録してフック無しで解決し直す。それ以外の失敗はエラーの文言を返す。
 * シェーダのコンパイルはここでは走らない。フックのコンパイル失敗は、描くときに分かる ({@link Material.isPipelineReady})。
 *
 * @param target  sampler 予算のために機能を落としたログの対象
 * @return [SCENE variant, RID variant]、失敗時はエラーの文言
 * @internal
 */
export function resolveVariantPair( scene: Scene, material: PbrMaterial, hook: MaterialHook | null,
                                    optionsFor: ( hook: MaterialHook | null ) => ModelMaterial.Option,
                                    target: Node ): [ ModelMaterial, ModelMaterial ] | string
{
    for ( ;; ) {
        const effective = effectiveHook( hook, material, scene.glenv );
        try {
            const options = optionsFor( effective );
            const model_material = ModelMaterial.internVariant( scene, options, target );
            const rid_material = ModelMaterial.internRidVariant( scene, model_material.options );
            return [ model_material, rid_material ];
        }
        catch ( error ) {
            if ( effective ) {
                effective.markCompileFailed( scene.glenv, error );
                continue;
            }
            return error instanceof Error ? error.message : String( error );
        }
    }
}


/**
 * 主描画のディスクリプタを取得するのに要る {@link Renderable} の部分 ({@link RenderStage.checkRenderablePipeline})
 *
 * @internal
 */
export type PipelineCheckPart = Pick<Renderable, "mesh" | "material" | "mirrored" | "hook" | "instance_buffer" | "model_material" | "blend">;


/**
 * シーングラフの木から収集される 1 draw 分の描画項目
 *
 * @internal
 */
export interface Renderable {

    /** 描画するメッシュ */
    mesh: Mesh;

    /** マテリアル値 */
    material: PbrMaterial;

    /** world 行列 (ノード内部キャッシュへの参照) */
    world_matrix: Matrix;

    /** world 行列が鏡像で、表面の巻き順を逆に描くか */
    mirrored: boolean;

    /** モーフターゲット (無ければ undefined) とその重み */
    morph?: MorphTargetTexture;
    morph_weights?: Float32Array;

    /** 境界球 (メッシュ座標系)。無いときはカリングしない */
    bounding_sphere?: Mesh.BoundingSphere;

    /** 境界球の半径に足す世界距離の余白 (m)。ノードの {@link Node.bounds_margin} */
    bounds_margin: number;

    /** 受けるライトチャンネル (MeshNode / InstancedMeshNode の light_receive_mask)。未設定 (undefined) は全チャンネル */
    light_receive_mask?: number;

    /** 背景との混合が必要か (ModelMaterial.isTranslucent と同じ判定) */
    blend: boolean;

    /** 描き終えた不透明シーンのコピーを読む (KHR_materials_transmission)。不透明の後、半透明の前に描く */
    transmission: boolean;

    /** pick 用の逆参照 (MeshNode か InstancedMeshNode) */
    node: Node;

    /** 解決済みの shader variant */
    model_material: ModelMaterial;

    /**
     * 描画へ適用するフック (無ければ undefined)
     *
     * variant は同じソースのフックで共有するので、uniform・テクスチャの値はこのフックから結ぶ (variant の options.hook はプログラムの形だけを決める)。
     */
    hook?: MaterialHook;

    /** RID (ピック) パス用の variant (Scene 単位の共有) */
    rid_material: ModelMaterial;

    /** ソート深度 (主カメラの視点空間 Z)。Scene の収集で設定される */
    sort_z: number;

    /** 不透明のリストで同じ variant・マテリアル・メッシュを続けて描くための群の番号。Scene が整列のときに設定する */
    draw_group: number;

    /** world 行列の位置が入るセル (RenderableMerger.mergeCell) の x, y, z の番号。RenderableMerger.prepare が収集ごとに設定する */
    cell_x: number;
    cell_y: number;
    cell_z: number;

    /** 今の収集で同じ群に入れてよい Renderable の組の番号 (まとめないものは -1)。RenderableMerger.prepare が収集ごとに設定する */
    merge_group: number;

    /** 主カメラの視点空間の境界球 [x, y, z, 半径 (m)]。半径は余白込み。境界球が無いときは原点で半径が負。Scene の収集で設定される */
    view_sphere: Vector4;

    /** 境界球の半径を幾何誤差とした画面上の誤差 (Pixels、描画バッファの画素)。境界球が無いときは NaN。Scene の収集で設定される */
    screen_error: number;

    /**
     * フックの LOD の入力の lod_blend と level (インスタンス描画でないとき。最も近い祖先の LodNode の直前の選択)
     *
     * LOD の入力を読むフックを持つ MeshNode が収集のときに設定する。未設定 (undefined) は 0 として扱う。
     */
    lod_blend?: number;
    lod_level?: number;

    /**
     * フックの LOD の入力の fade (インスタンス描画でないとき。MaterialHook の「LOD の入力」)
     *
     * 負の値は LodNode の切り替える前のレベルから出したもので、主描画だけで描く (ピックと影では描かない)。未設定 (undefined) は 0 として扱う。
     */
    lod_fade?: number;

    /**
     * 入りうるビューのマスク (bit 0 は主カメラ、bit 1 + i は影のカスケード i。未収集の初期値は 0)
     *
     * Scene の収集で設定される (InstancedMeshNode はレベルごとのインスタンスのマスクの和。影を落とさない部品は bit 0 だけ)。
     * 主描画とピックは bit 0、カスケード i の影は bit 1 + i が立つものだけを描く。
     */
    view_mask: number;

    /** RID パスでの採番。`RenderTarget.RID` のときだけ意味を持つ */
    rid?: number;

    /** skinning のジョイント行列テクスチャ。SkinnedMeshNode が設定する */
    skin?: JointMatrixTexture;

    /** インスタンス属性バッファ。InstancedMeshNode が設定し、instanced 経路で描画する */
    instance_buffer?: InstanceBuffer;

    /** 主描画で描くインスタンス数 (instance_buffer があるときだけ意味を持つ) */
    instance_count?: number;

    /**
     * 影のパスで描くインスタンス数 (instance_buffer があるときだけ意味を持つ)
     *
     * レベルの範囲の先頭 instance_count 個は主描画と共通で、その後ろに画面の外で影だけを落とすインスタンスが続く。
     */
    instance_shadow_count?: number;

    /**
     * 主描画で instance_count 個の前に足して描く、レベルを切り替えてフェードの途中のインスタンスの切り替える前のレベルのレコードの数
     * (InstanceBuffer.bucketFadeCount。instance_buffer があるときだけ意味を持つ。無いときは 0)
     */
    instance_fade_count?: number;

    /** 描画するレベル (InstanceBuffer の詰め直しの範囲) の番号。無いときはマスタ VBO を描く (instance_buffer があるときだけ意味を持つ) */
    instance_bucket?: number;

    /** マスタ VBO から描くときの最初のインスタンス番号 (instance_buffer があり instance_bucket が無いときだけ意味を持つ)。無いときは 0 */
    instance_first?: number;

    /** インスタンス行列の前に掛ける変換 (InstancedMeshNode の部品の transform)。無いときは単位行列 */
    instance_pre?: Matrix;

    /** false なら影のパスで描かない (MeshNode.cast_shadows / InstancedMeshNode の部品の cast_shadows)。無いときは影を落とす */
    cast_shadows?: boolean;

    /** Scene の可視性の区画 (CullGrid) での番号。CullGrid が設定する (その番号の持ち主がこの Renderable でなければ無効) */
    cull_slot?: number;

}


export default MeshNode;
