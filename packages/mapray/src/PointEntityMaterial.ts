import EntityMaterial from "./EntityMaterial";
import GeoMath from "./GeoMath";
import GLEnv from "./GLEnv";
import Primitive from "./Primitive";
import RenderStage from "./RenderStage";
import Texture from "./Texture";
import { cfa_assert } from "./util/assertion";
import { registerBuiltinMaterial } from "./Material";
import TextPipeline from "./TextPipeline";
import type UniformBufferFormat from "./gpu/UniformBufferFormat";


/**
 * 画面に向けた画像を描くエンティティ (文字・SimpleText・ピン・画像アイコン) のマテリアル
 *
 * 画面パラメータ `u_sparam` と、透明度 `u_trans_factor`・画像 `u_image` を送る。
 * 子は、パイプライン (`describePipeline`) と {@link isTranslucent} を上書きする。
 * 画像アイコンのように uniform の並びが異なる子は、{@link draw_uniforms}・{@link pick_reads_image}・{@link addImageUniforms} も上書きする。
 *
 * @internal
 */
abstract class PointEntityMaterial extends EntityMaterial {

    /**
     * @param glenv   - WebGL 環境
     * @param options - オプション
     */
    constructor( glenv: GLEnv, options: PointEntityMaterial.Option = {} )
    {
        super( glenv );
        this.variant = { rid: options.ridMaterial ?? false };
    }


    // from Material
    override get draw_uniforms(): UniformBufferFormat { return TextPipeline.DRAW_UNIFORMS; }


    // virtual override from EntityMaterial
    override setParameters( stage: RenderStage, primitive: Primitive ): void
    {
        super.setParameters( stage, primitive );

        const props = primitive.properties as PointEntityMaterial.Property;

        // mat4 u_obj_to_clip
        this.setObjToClip( stage, primitive );

        // 画面パラメータ: {2/w, 2/h}
        // vec2 u_sparam
        const sparam = PointEntityMaterial._sparam;
        sparam[0] = 2 / stage._width;
        sparam[1] = 2 / stage._height;
        const values: UniformBufferFormat.Values = { u_sparam: sparam };

        const reads_image = this.pick_reads_image || stage.getRenderTarget() === RenderStage.RenderTarget.SCENE;
        if ( reads_image ) {
            // 透明度
            values.u_trans_factor = stage.getTranslucentMode() ? stage.getTranslucentAlpha() : 1.0;
            this.addImageUniforms( props, values );
        }
        this.sendUniforms( this.draw_uniforms, values );

        if ( reads_image ) {
            // テクスチャのバインド
            // sampler2D u_image
            const image = props.image;
            cfa_assert( image !== undefined && image !== null );
            this.bindGpuTexture( UNIT_IMAGE, image.handle );
        }
    }


    /**
     * RID の描画でも画像を読むか
     *
     * 読むときは、RID の描画でも透明度と画像を送る。
     *
     * @defaultValue `false`
     */
    protected get pick_reads_image(): boolean { return false; }


    /**
     * 画像を読む描画で、子のパイプラインだけが持つ uniform を、送る値に足す
     *
     * @param _props  - プリミティブのプロパティ
     * @param _values - {@link draw_uniforms} へ送る値
     *
     * @virtual
     */
    protected addImageUniforms( _props: PointEntityMaterial.Property, _values: UniformBufferFormat.Values ): void
    {
    }


    /** バリアント。シェーダは構築子で決まるので差し替えない */
    protected readonly variant: { readonly rid: boolean };

    private static readonly _sparam = GeoMath.createVector2f();  // 計算用一時領域

}



namespace PointEntityMaterial {



export interface Option {
    ridMaterial?: boolean;
}



/**
 * {@link PointEntityMaterial} が参照するプリミティブのプロパティ
 */
export interface Property {
    image?: Texture | null;
}



} // namespace PointEntityMaterial



// 4 つのパイプラインは画像のバインディング (`TextPipeline.IMAGE_BINDINGS`) を共有する
const UNIT_IMAGE = TextPipeline.TEXTURE_UNITS.require( "u_image" );


export default PointEntityMaterial;


registerBuiltinMaterial( PointEntityMaterial );
