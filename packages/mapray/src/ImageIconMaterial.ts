import PointEntityMaterial from "./PointEntityMaterial";
import { Vector3 } from "./GeoMath";
import Primitive from "./Primitive";
import RenderStage from "./RenderStage";
import { registerBuiltinMaterial } from "./Material";
import ImageIconPipeline from "./ImageIconPipeline";
import type RenderPass from "./gpu/RenderPass";
import type RenderPipeline from "./gpu/RenderPipeline";
import type RenderState from "./gpu/RenderState";
import type UniformBufferFormat from "./gpu/UniformBufferFormat";


/**
 * イメージアイコンマテリアル
 *
 * @see {@link ImageIconEntity}
 *
 * @internal
 */
class ImageIconMaterial extends PointEntityMaterial {

    // from Material
    override get draw_uniforms(): UniformBufferFormat { return ImageIconPipeline.DRAW_UNIFORMS; }


    // from Material
    protected override describePipeline( pass:         RenderPass,
                                         render_state: RenderState ): RenderPipeline.Option
    {
        return ImageIconPipeline.option( pass, render_state, this.variant );
    }


    // virtual override from EntityMaterial
    override isTranslucent( _stage: RenderStage, _primitive: Primitive ): boolean
    {
        // 半透明画像は非対応
        return false;
    }


    // RID も画像の α とマスク色で抜く
    protected override get pick_reads_image(): boolean { return true; }


    // virtual override from PointEntityMaterial
    protected override addImageUniforms( props:  ImageIconMaterial.Property,
                                         values: UniformBufferFormat.Values ): void
    {
        values.u_alpha_clip_threshold = props.alpha_clipping ? props.alpha_clip_threshold : -1;
        values.u_mask_color           = props.mask_color ?? INVALID_MASK_COLOR;
    }

}



/**
 * @internal
 */
namespace ImageIconMaterial {



/**
 * {@link ImageIconMaterial} が参照するプリミティブのプロパティ
 */
export interface Property extends PointEntityMaterial.Property {
    alpha_clipping: boolean;
    alpha_clip_threshold: number;
    mask_color?: Readonly<Vector3>;
}



} // namespace ImageIconMaterial



const INVALID_MASK_COLOR: Vector3 = [-1, -1, -1];


/** @internal */
export default ImageIconMaterial;


registerBuiltinMaterial( ImageIconMaterial );
