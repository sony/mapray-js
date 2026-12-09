import FlakeMaterial from "./FlakeMaterial";
import type Viewer from "./Viewer";
import type RenderStage from "./RenderStage";
import type RenderFlake from "./RenderFlake";
import type FlakeMesh from "./FlakeMesh";
import WireframePipeline from "./WireframePipeline";
import { registerBuiltinMaterial } from "./Material";
import type UniformBufferFormat from "./gpu/UniformBufferFormat";
import type RenderPass from "./gpu/RenderPass";
import type RenderPipeline from "./gpu/RenderPipeline";
import type RenderState from "./gpu/RenderState";


/**
 * 地表ワイヤーフレームマテリアル
 */
class WireframeMaterial extends FlakeMaterial {

    /**
     * @internal
     */
    static inner_grid_visibility: boolean = true;

    /**
     * @param viewer - 所有者 Viewer
     */
    constructor( viewer: Viewer )
    {
        super( viewer );
    }


    // from FlakeMaterial
    override isWireframe(): boolean
    {
        return true;
    }


    // from Material
    override get draw_uniforms(): UniformBufferFormat { return WireframePipeline.DRAW_UNIFORMS; }


    // from Material
    protected override describePipeline( pass:         RenderPass,
                                         render_state: RenderState ): RenderPipeline.Option
    {
        return WireframePipeline.option( pass, render_state );
    }


    // from FlakeMaterial
    override setFlakeParameter( stage:  RenderStage,
                                rflake: RenderFlake,
                                mesh:   FlakeMesh,
                                _index: number ): boolean
    {
        this.sendUniforms( WireframePipeline.DRAW_UNIFORMS, {
            u_obj_to_clip: this.flakeToClip( stage, mesh ),
            u_color: rflake.flake.binary_manager.shouldPreventSplit() ? [0.5, 0.2, 0.1] : [0.3, 0.3, 0.3],
            u_inner_grid_visibility: WireframeMaterial.inner_grid_visibility ? 1 : 0,
        } );
        return true;
    }

}


export default WireframeMaterial;


registerBuiltinMaterial( WireframeMaterial );
