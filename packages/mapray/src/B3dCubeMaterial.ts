import Material, { registerBuiltinMaterial } from "./Material";
import GeoMath, { Matrix, Vector3 } from "./GeoMath";
import type GLEnv from "./GLEnv";
import type { B3dStage } from "./B3dScene";
import type RenderPass from "./gpu/RenderPass";
import type RenderPipeline from "./gpu/RenderPipeline";
import type RenderState from "./gpu/RenderState";
import type UniformBufferFormat from "./gpu/UniformBufferFormat";
import B3dCubePipeline from "./B3dCubePipeline";


/**
 * B3D 立方体マテリアル
 */
class B3dCubeMaterial extends Material {

    // 計算用一時領域
    private static readonly _obj_to_clip = GeoMath.createMatrixf();


    /**
     * @param glenv  WebGL 環境
     */
    constructor( glenv: GLEnv )
    {
        super( glenv );
    }


    // from Material
    override get draw_uniforms(): UniformBufferFormat { return B3dCubePipeline.DRAW_UNIFORMS; }


    // from Material
    protected override describePipeline( pass:         RenderPass,
                                         render_state: RenderState ): RenderPipeline.Option
    {
        return B3dCubePipeline.option( pass, render_state );
    }


    /**
     * マテリアルパラメータを設定
     *
     * @param stage  レンダリングステージ
     * @param to_a0cs  メッシュの位置座標から A0CS への変換行列
     * @param color  表示色
     */
    setParameters( stage: B3dStage, to_a0cs: Matrix, color: Vector3 ): void
    {
        let obj_to_clip = B3dCubeMaterial._obj_to_clip;
        GeoMath.mul_GA( stage._a0cs_to_clip, to_a0cs, obj_to_clip );
        this.sendUniforms( B3dCubePipeline.DRAW_UNIFORMS, {
            u_obj_to_clip:      obj_to_clip,
            u_color:            color,
        } );
    }

}


export default B3dCubeMaterial;


registerBuiltinMaterial( B3dCubeMaterial );
