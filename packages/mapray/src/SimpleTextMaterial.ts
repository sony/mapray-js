import PointEntityMaterial from "./PointEntityMaterial";
import Primitive from "./Primitive";
import RenderStage from "./RenderStage";
import { registerBuiltinMaterial } from "./Material";
import SimpleTextPipeline from "./SimpleTextPipeline";
import type RenderPass from "./gpu/RenderPass";
import type RenderPipeline from "./gpu/RenderPipeline";
import type RenderState from "./gpu/RenderState";


/**
 * テキストマテリアル
 *
 * @see {@link TextEntity}
 *
 * @internal
 */
class SimpleTextMaterial extends PointEntityMaterial {

    // from Material
    protected override describePipeline( pass:         RenderPass,
                                         render_state: RenderState ): RenderPipeline.Option
    {
        return SimpleTextPipeline.option( pass, render_state, this.variant );
    }


    // virtual override from EntityMaterial
    override isTranslucent( stage: RenderStage, _primitive: Primitive ): boolean
    {
        // 描画ではアンチエイリアス用のブレンドのため半透明。ピックはブレンドしないので、深度を書く不透明パスで描く
        return stage.getRenderTarget() === RenderStage.RenderTarget.SCENE;
    }

}


/** @internal */
export default SimpleTextMaterial;


registerBuiltinMaterial( SimpleTextMaterial );
