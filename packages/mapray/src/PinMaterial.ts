import PointEntityMaterial from "./PointEntityMaterial";
import Primitive from "./Primitive";
import RenderStage from "./RenderStage";
import { registerBuiltinMaterial } from "./Material";
import PinPipeline from "./PinPipeline";
import type RenderPass from "./gpu/RenderPass";
import type RenderPipeline from "./gpu/RenderPipeline";
import type RenderState from "./gpu/RenderState";


/**
 * ピンマテリアル
 *
 * @see {@link PinEntity}
 *
 * @internal
 */
class PinMaterial extends PointEntityMaterial {

    // from Material
    protected override describePipeline( pass:         RenderPass,
                                         render_state: RenderState ): RenderPipeline.Option
    {
        return PinPipeline.option( pass, render_state, this.variant );
    }


    // virtual override from EntityMaterial
    override isTranslucent( _stage: RenderStage, _primitive: Primitive ): boolean
    {
        return false;
    }

}


/** @internal */
export default PinMaterial;


registerBuiltinMaterial( PinMaterial );
