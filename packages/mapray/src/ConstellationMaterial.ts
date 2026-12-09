import Material, { registerBuiltinMaterial } from "./Material";
import GeoMath, { Vector3, Matrix } from "./GeoMath";

import Viewer from "./Viewer";
import RenderStage from "./RenderStage";
import ConstellationPipeline from "./ConstellationPipeline";
import type UniformBufferFormat from "./gpu/UniformBufferFormat";
import type RenderPass from "./gpu/RenderPass";
import type RenderPipeline from "./gpu/RenderPipeline";
import type RenderState from "./gpu/RenderState";

/**
 *  星座表現マテリアル
 * @internal
 */
class ConstellationMaterial extends Material {

    private _viewer: Viewer;

    private _matrix: Matrix;

    private _color: Vector3 = GeoMath.createVector3();

    /**
     * @param  viewer   所有者である Viewer
     */
    constructor( viewer: Viewer )
    {
        super( viewer.glenv );

        this._viewer = viewer;

        this._matrix = GeoMath.createMatrix();
    }


    // from Material
    override get draw_uniforms(): UniformBufferFormat { return ConstellationPipeline.DRAW_UNIFORMS; }


    // from Material
    protected override describePipeline( pass:         RenderPass,
                                         render_state: RenderState ): RenderPipeline.Option
    {
        return ConstellationPipeline.option( pass, render_state );
    }


    /**
     * パラメータを設定
     *
     * @param render_stage     呼び出し側オブジェクト
     * @param view_to_clip     view_to_clip
     * @param longitude_matrix 基準経度の回転行列
     * @param line_color        line color
     *
     */
    setParameter( render_stage: RenderStage, view_to_clip: Matrix, longitude_matrix: Matrix, line_color: Vector3 ): void
    {
        const view_to_longitude_mat = GeoMath.mul_GA( view_to_clip, longitude_matrix, this._matrix );

        // 線色は表示輝度で決めた演出値 (変換のしかたは AtmosphereLighting.ldrOutputValues の u_inv_ldr_exposure 参照)。
        // キャンバス直描画 (ldr_output) は tonemap を通らないのでそのまま書く。
        const scale = render_stage.ldr_output ? 1.0 : 1.0 / render_stage.ldr_exposure;
        this.sendUniforms( ConstellationPipeline.DRAW_UNIFORMS, {
            u_longitude_matrix: view_to_longitude_mat,
            u_line_color:       GeoMath.scale3( scale, line_color, this._color ),
        } );
    }
}


export default ConstellationMaterial;


registerBuiltinMaterial( ConstellationMaterial );
