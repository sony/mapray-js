import MeshNode from "./MeshNode";
import Node from "./Node";
import type Mesh from "./Mesh";
import type ModelMesh from "./ModelMesh";
import PbrMaterial from "./PbrMaterial";
import ModelMaterial from "./ModelMaterial";
import JointMatrixTexture from "./JointMatrixTexture";
import GeoMath, { Matrix } from "./GeoMath";
import { MaprayError, LogCode, LogSource, markOnce } from "./MaprayError";
import type Scene from "./Scene";
import type { Renderable } from "./MeshNode";


/**
 * スキニングによりメッシュを変形して描画するシーングラフのノード
 *
 * glTF の skin に対応する。ジョイントは同一シーンのツリーに接続された {@link Node} の
 * 配列であり、各ジョイントのワールド行列と逆バインド行列 (inverse bind matrix) からフレームごとに
 * ジョイント行列を合成し、頂点の `JOINTS_0` / `WEIGHTS_0` 属性による線形ブレンドスキニングで変形する。
 * 通常は {@link ModelAsset.createInstance} によって glTF の skin から構築される。
 *
 * ジョイント数の上限は GPU の `MAX_TEXTURE_SIZE` (ジョイント行列テクスチャの高さの
 * 上限) から実行時に決定される。上限を超えた場合、およびジョイントノードがシーンから切り離された場合は
 * {@link Viewer.addEventListenerForLog} にログを通知し、スキニングを無効化してバインドポーズで描画する。
 * 一度スキニングが無効化されたノードは、後からジョイントを再接続してもバインドポーズのまま描画される。
 *
 * 頂点がジョイントの運動に伴ってバインドポーズの境界外へ移動し得るため、視錐台カリングは行わない。画面外にあっても
 * メインカラーパスおよびすべてのシャドウカスケードで描画され、毎フレームジョイント行列の合成と GPU 転送が行われる。
 */
class SkinnedMeshNode extends MeshNode {

    /** @internal */
    static override readonly CLASS_NAME: string = "SkinnedMeshNode";


    private readonly _joints: Node[];

    // ジョイント毎の inverse bind 行列 (f64 で合成するため Matrix に展開して保持)
    private readonly _inverse_bind_matrices: Matrix[];

    private readonly _joint_texture: JointMatrixTexture;

    // undefined = 未判定 (ジョイント上限は scene の GL 実装から導出するため遅延)
    private _skinning_disabled: boolean | undefined;


    /**
     * @param mesh                   描画するメッシュ (`JOINTS_0` / `WEIGHTS_0` 属性を持つこと)
     * @param material               マテリアル
     * @param joints                 ジョイントノードの配列
     * @param inverse_bind_matrices  各ジョイントの逆バインド行列 (`16 × N` 要素、列優先)
     *
     * @throws Error  `inverse_bind_matrices` の要素数が `joints.length * 16` と一致しない場合
     */
    constructor( mesh: ModelMesh, material: PbrMaterial, joints: Node[], inverse_bind_matrices: Float32Array )
    {
        super( mesh, material );

        if ( inverse_bind_matrices.length !== joints.length * 16 ) {
            throw new Error( "inverse_bind_matrices length does not match joints" );
        }

        this._joints = joints.slice();
        this._inverse_bind_matrices = [];
        for ( let i = 0; i < joints.length; ++i ) {
            const m = GeoMath.createMatrix();
            for ( let k = 0; k < 16; ++k ) {
                m[k] = inverse_bind_matrices[i * 16 + k];
            }
            this._inverse_bind_matrices.push( m );
        }
        this._joint_texture = new JointMatrixTexture( joints.length );
        this._skinning_disabled = undefined;
    }


    /**
     * ジョイントのノード配列
     */
    get joints(): ReadonlyArray<Node> { return this._joints; }


    /** @internal */
    override _setScene( scene: Scene | null ): void
    {
        if ( scene === null ) {
            this._joint_texture.dispose();
        }
        super._setScene( scene );
    }


    /** @internal */
    protected override _variantOptions( scene: Scene, mesh: Mesh, material: PbrMaterial ): ModelMaterial.Option
    {
        const options = super._variantOptions( scene, mesh, material );
        if ( this._skinningActive( scene, mesh ) ) {
            options.has_skin = true;
        }
        return options;
    }


    /** @internal */
    protected override _updateRenderable( scene: Scene, mesh: Mesh ): Renderable
    {
        // 行列は variant 解決より先に合成する (ここでスキニングが無効化されたら
        // 同じフレームの variant 解決が bind pose 側に倒れる)
        const skin = this._skinningActive( scene, mesh ) ? this._updateJointMatrices( scene ) : undefined;
        const renderable = super._updateRenderable( scene, mesh );
        // ジョイントで頂点が動くため bind pose の境界球ではカリングしない
        renderable.bounding_sphere = undefined;
        renderable.skin = skin;
        return renderable;
    }


    /** スキニングを適用できる状態か (上限超過・切断による無効化は恒久) */
    private _skinningActive( scene: Scene, mesh: Mesh ): boolean
    {
        if ( this._skinning_disabled === undefined ) {
            const limit = ModelMaterial.maxSkinJoints( scene.glenv );
            this._skinning_disabled = this._joints.length > limit;
            if ( this._skinning_disabled ) {
                scene.log( this._error( LogCode.EXCEEDED_LIMIT, LogSource.RENDERING, "skin joints", "skin joints (" + this._joints.length +
                                        ") exceed the device limit (" + limit + "); skinning is disabled" ) );
            }
        }
        if ( this._skinning_disabled ) {
            return false;
        }

        const attrs = mesh.attribute_data;
        if ( !attrs["a_joint"] || !attrs["a_weight"] ) {
            // 属性の既定値 (weight 全 0) で頂点が原点に潰れるため bind pose で描画する
            // 毎フレーム判定するので、2 回目からは出さない
            if ( markOnce( this, "JOINTS_0 / WEIGHTS_0" ) ) {
                scene.log( this._error( LogCode.MISSING_REFERENCE, LogSource.GLTF, "JOINTS_0 / WEIGHTS_0",
                                        "the mesh has no JOINTS_0 / WEIGHTS_0 attributes; skinning is disabled" ) );
            }
            return false;
        }
        return true;
    }


    /**
     * ジョイント行列を合成する
     *
     * glTF 2.0 の定義どおり joint_matrix[i] =
     * inverse( mesh node world ) × joint world × inverse_bind[i] を f64 で合成し、
     * ジョイント行列テクスチャへ転送する。world 行列は updateNodeFrame で
     * 確定済みであること。
     */
    private _updateJointMatrices( scene: Scene ): JointMatrixTexture | undefined
    {
        for ( const joint of this._joints ) {
            if ( joint._scene !== scene ) {
                // 変形の意味が定義できないためスキニングごと bind pose へ落とす
                scene.log( this._error( LogCode.MISSING_REFERENCE, LogSource.SCENE_GRAPH, "skin joint connection",
                                        "a skin joint is not connected to the scene; skinning is disabled" ) );
                this._skinning_disabled = true;
                this._program_dirty = true;
                this._joint_texture.dispose();
                return undefined;
            }
        }

        const inv_mesh_world = GeoMath.inverse_A( this._world_matrix, TEMP_INV );
        const out = this._joint_texture.matrices;
        for ( let i = 0; i < this._joints.length; ++i ) {
            this._joints[i].getWorldMatrix( TEMP_WORLD );
            GeoMath.mul_AA( TEMP_WORLD, this._inverse_bind_matrices[i], TEMP_JOINT );
            GeoMath.mul_AA( inv_mesh_world, TEMP_JOINT, TEMP_JOINT );
            for ( let k = 0; k < 16; ++k ) {
                out[i * 16 + k] = TEMP_JOINT[k];
            }
        }
        this._joint_texture.upload( scene.glenv );
        return this._joint_texture;
    }


    private _error( code: LogCode, source: LogSource, feature: string, message: string ): MaprayError
    {
        return new MaprayError( code, "SkinnedMeshNode '" + this.name + "': " + message, { feature, target: this, source } );
    }

}


// _updateJointMatrices 用の一時領域 (同期処理間で共有できる)
const TEMP_INV   = GeoMath.createMatrix();
const TEMP_WORLD = GeoMath.createMatrix();
const TEMP_JOINT = GeoMath.createMatrix();


export default SkinnedMeshNode;
