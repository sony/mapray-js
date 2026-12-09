import Material, { registerBuiltinMaterial } from "./Material";
import { Matrix } from "./GeoMath";

import Viewer from "./Viewer";
import RenderStage from "./RenderStage";
import * as AtmosphereLighting from "./AtmosphereLighting";
import StarPipeline from "./StarPipeline";
import type UniformBufferFormat from "./gpu/UniformBufferFormat";
import type RenderPass from "./gpu/RenderPass";
import type RenderPipeline from "./gpu/RenderPipeline";
import type RenderState from "./gpu/RenderState";

/**
 *  恒星表現マテリアル
 * @internal
 */
class StarMaterial extends Material {

    /**
     * @param  viewer   所有者である Viewer
     */
    constructor( viewer: Viewer )
    {
        super( viewer.glenv );
    }


    // from Material
    override get draw_uniforms(): UniformBufferFormat { return StarPipeline.DRAW_UNIFORMS; }


    // from Material
    protected override describePipeline( pass:         RenderPass,
                                         render_state: RenderState ): RenderPipeline.Option
    {
        return StarPipeline.option( pass, render_state );
    }


    /**
     * パラメータを設定
     *
     * @param  render_stage     呼び出し側オブジェクト
     * @param  view_to_clip     ビュー→クリップ変換行列
     * @param  longitude_matrix 基準経度の回転行列
     * @param  scale            星の表示スケール係数
     *
     */
    setParameter( render_stage: RenderStage, view_to_clip: Matrix, longitude_matrix: Matrix, scale: number )
    {
        this.sendUniforms( StarPipeline.DRAW_UNIFORMS, {
            u_gocs_to_clip:     view_to_clip,
            u_longitude_matrix: longitude_matrix,
            u_scale:            scale,
        } );
    }
}


export default StarMaterial;


registerBuiltinMaterial( StarMaterial );
