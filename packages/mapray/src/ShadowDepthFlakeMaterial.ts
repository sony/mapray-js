import FlakeMaterial from "./FlakeMaterial";
import GeoMath from "./GeoMath";
import type { Matrix } from "./GeoMath";
import type Viewer from "./Viewer";
import type RenderStage from "./RenderStage";
import type RenderFlake from "./RenderFlake";
import type FlakeMesh from "./FlakeMesh";
import ShadowDepthFlakePipeline from "./ShadowDepthFlakePipeline";
import { registerBuiltinMaterial } from "./Material";
import type UniformBufferFormat from "./gpu/UniformBufferFormat";
import type RenderPass from "./gpu/RenderPass";
import type RenderPipeline from "./gpu/RenderPipeline";
import type RenderState from "./gpu/RenderState";


/**
 * CSM 影キャスタ深度パス用の地表 (FlakeMesh) マテリアル。
 *
 * 地形フレークを各カスケードのライト視点 (ortho) で depth-only 描画し、
 * シャドウマップに地形の深度を焼き込む (= 地形が影を落とす)。
 * 受光側 (SurfaceMaterial / B3dMaterial / ModelMaterial) はこの深度をサンプルする。
 *
 * カラー出力は無く u_obj_to_clip のみを使う。光源の行列は `RenderStage.shadow_light_view_proj` (開いているカスケードのもの) を読む。
 * カスケードのフレークは `RenderStage.encodeFlake` で影のパスへ積む。
 */
class ShadowDepthFlakeMaterial extends FlakeMaterial {

    private readonly _flake_to_clip_tmp: Matrix;

    constructor( viewer: Viewer )
    {
        super( viewer );
        this._flake_to_clip_tmp = GeoMath.createMatrixf();
    }


    // from Material
    override get draw_uniforms(): UniformBufferFormat { return ShadowDepthFlakePipeline.DRAW_UNIFORMS; }


    // from Material
    protected override describePipeline( pass:         RenderPass,
                                         render_state: RenderState ): RenderPipeline.Option
    {
        return ShadowDepthFlakePipeline.option( pass, render_state );
    }


    // from FlakeMaterial
    override setFlakeParameter( stage:   RenderStage,
                                _rflake: RenderFlake,
                                mesh:    FlakeMesh,
                                _index:  number ): boolean
    {
        // mul_flake_to_gocs(M, dst) は dst = M * flake_to_gocs を返す。
        mesh.mul_flake_to_gocs( stage.shadow_light_view_proj as Matrix, this._flake_to_clip_tmp );
        this.sendUniforms( ShadowDepthFlakePipeline.DRAW_UNIFORMS, { u_obj_to_clip: this._flake_to_clip_tmp } );
        return true;
    }

}


export default ShadowDepthFlakeMaterial;


registerBuiltinMaterial( ShadowDepthFlakeMaterial );
