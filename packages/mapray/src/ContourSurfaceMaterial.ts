import FlakeMaterial from "./FlakeMaterial";
import type Viewer from "./Viewer";
import type RenderStage from "./RenderStage";
import type RenderFlake from "./RenderFlake";
import type FlakeMesh from "./FlakeMesh";
import ContourSurfacePipeline from "./ContourSurfacePipeline";
import ContourLayer from "./ContourLayer";
import { registerBuiltinMaterial } from "./Material";
import type UniformBufferFormat from "./gpu/UniformBufferFormat";
import type RenderPass from "./gpu/RenderPass";
import type RenderPipeline from "./gpu/RenderPipeline";
import type RenderState from "./gpu/RenderState";


/**
 * 等高線の地表面マテリアル
 */
class ContourSurfaceMaterial extends FlakeMaterial {

    private readonly _viewer: Viewer;

    /**
     * @param viewer  - 所有者である Viewer
     */
    constructor( viewer: Viewer )
    {
        super( viewer );
        this._viewer = viewer;
    }


    // from FlakeMaterial
    override numDrawings(): number
    {
        return 1 + this._viewer.layers.num_drawing_layers;
    }


    // from Material
    override get draw_uniforms(): UniformBufferFormat { return ContourSurfacePipeline.DRAW_UNIFORMS; }


    // from Material
    protected override describePipeline( pass:         RenderPass,
                                         render_state: RenderState ): RenderPipeline.Option
    {
        return ContourSurfacePipeline.option( pass, render_state );
    }


    // from FlakeMaterial
    override setFlakeParameter( stage:  RenderStage,
                                rflake: RenderFlake,
                                mesh:   FlakeMesh,
                                index:  number ): boolean
    {
        this.setCommonParameter( stage, mesh );

        const layer = this._viewer.layers.getDrawingLayer( index - 1 ) as ContourLayer;

        this.sendUniforms( ContourSurfacePipeline.DRAW_UNIFORMS, {
            u_opacity:  layer.getOpacity(),
            u_interval: layer.getInterval(),
            u_width:    layer.getLineWidth(),
            u_color:    layer.getColor(),
        } );
        return true;
    }

}


export default ContourSurfaceMaterial;


registerBuiltinMaterial( ContourSurfaceMaterial );
