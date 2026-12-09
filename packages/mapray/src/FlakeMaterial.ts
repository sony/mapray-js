import Material, { registerBuiltinMaterial } from "./Material";
import type UniformBufferFormat from "./gpu/UniformBufferFormat";
import type { UniformFormat } from "./gpu/UniformBufferFormat";
import GeoMath from "./GeoMath";
import type { Matrix } from "./GeoMath";
import type Viewer from "./Viewer";
import type RenderStage from "./RenderStage";
import type RenderFlake from "./RenderFlake";
import type FlakeMesh from "./FlakeMesh";


/**
 * 地表断片マテリアル
 */
class FlakeMaterial extends Material {

    /**
     * @param viewer - 所有者である Viewer
     */
    protected constructor( viewer: Viewer )
    {
        super( viewer.glenv );

        // シェーダ用の事前生成オブジェクト
        this._flake_to_clip = GeoMath.createMatrixf();
    }


    /**
     * 描画回数
     *
     * @virtual
     */
    numDrawings(): number
    {
        return 1;
    }


    /**
     * ワイヤーフレーム表示か？
     *
     * @virtual
     */
    isWireframe(): boolean
    {
        return false;
    }


    /**
     * 地表断片のパラメータを設定
     *
     * @param stage  - 呼び出し側オブジェクト
     * @param rflake - 描画地表断片
     * @param mesh   - 地表断片メッシュ
     * @param index  - 描画インデックス
     *
     * @return 描画の有無
     *
     * @virtual
     */
    setFlakeParameter( stage:  RenderStage,
                       rflake: RenderFlake,
                       mesh:   FlakeMesh,
                       index:  number ): boolean
    {
        return false;
    }


    /**
     * 地表断片の共通パラメータを設定
     *
     * @param stage - 呼び出し側オブジェクト
     * @param mesh  - 地表断片メッシュ
     */
    protected setCommonParameter( stage: RenderStage,
                                  mesh:  FlakeMesh ): void
    {
        const format = this.draw_uniforms;
        if ( format !== null ) {
            // バリアントで並びが入れ替わるマテリアルがあるので、取得した並びをキーにして取得し直す
            let found = this._u_obj_to_clip;
            if ( found === undefined || found.format !== format ) {
                found = this._u_obj_to_clip = { format, uniform: format.require( "u_obj_to_clip" ) };
            }
            this.sendUniform( format, found.uniform, this.flakeToClip( stage, mesh ) );
        }
    }


    /**
     * `u_obj_to_clip` の値を計算する
     *
     * 返す行列は使い回しの一時領域なので、次の呼び出しまでに使い切ること。
     *
     * @param stage - レンダリングステージ
     * @param mesh  - 地表断片のメッシュ
     */
    protected flakeToClip( stage: RenderStage,
                           mesh:  FlakeMesh ): Matrix
    {
        mesh.mul_flake_to_gocs( stage.gocs_to_clip, this._flake_to_clip );
        return this._flake_to_clip;
    }


    private readonly _flake_to_clip: Matrix;

    private _u_obj_to_clip?: { format: UniformBufferFormat, uniform: UniformFormat };

}


export default FlakeMaterial;


registerBuiltinMaterial( FlakeMaterial );
