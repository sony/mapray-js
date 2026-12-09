import PointEntityMaterial from "./PointEntityMaterial";
import Primitive from "./Primitive";
import RenderStage from "./RenderStage";
import { registerBuiltinMaterial } from "./Material";
import TextPipeline from "./TextPipeline";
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
class TextMaterial extends PointEntityMaterial {

    // from Material
    protected override describePipeline( pass:         RenderPass,
                                         render_state: RenderState ): RenderPipeline.Option
    {
        return TextPipeline.option( pass, render_state, this.variant );
    }


    // virtual override from EntityMaterial
    override isTranslucent( stage: RenderStage, primitive: Primitive ): boolean
    {
        // 半透明パスは深度を書かないので、ピックでは背景の有無や不透明度にかかわらずラベルの深度を書く
        if ( stage.getRenderTarget() !== RenderStage.RenderTarget.SCENE ) return false;
        const props = primitive.properties as TextMaterial.Property;
        return !props.enable_bg || props.bg_alpha < 1;
    }

}



/**
 * @internal
 */
namespace TextMaterial {



/**
 * {@link TextMaterial} が参照するプリミティブのプロパティ
 */
export interface Property extends PointEntityMaterial.Property {
    enable_bg: boolean;
    /** 背景色の不透明度 */
    bg_alpha: number;
}



} // namespace TextMaterial



/** @internal */
export default TextMaterial;


registerBuiltinMaterial( TextMaterial );
