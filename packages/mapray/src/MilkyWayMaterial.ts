import Material, { registerBuiltinMaterial } from "./Material";
import GLEnv from "./GLEnv";
import Resource, { URLResource } from "./Resource";
import Texture from "./Texture";
import Dom from "./util/Dom";
import GeoMath, { Matrix } from "./GeoMath";

import Viewer from "./Viewer";
import RenderStage from "./RenderStage";
import * as AtmosphereLighting from "./AtmosphereLighting";
import MilkyWayPipeline from "./MilkyWayPipeline";
import type UniformBufferFormat from "./gpu/UniformBufferFormat";
import type RenderPass from "./gpu/RenderPass";
import type RenderPipeline from "./gpu/RenderPipeline";
import type RenderState from "./gpu/RenderState";

/**
 * 天の川表現マテリアル
 * @internal
 */
class MilkyWayMaterial extends Material {

    private _width!: number;
    private _height!: number;
    private _context!: CanvasRenderingContext2D;

    private _image!: Texture;
    private _image_src!: (string | URLResource);

    private _matrix: Matrix;

    /**
     * @param viewer   所有者である Viewer
     * @param image_src image source
     */
    constructor( viewer: Viewer, image_src: (string | URLResource) )
    {
        super( viewer.glenv );

        this._width = 512;
        this._height = 512;
        this._context = Dom.createCanvasContext( this._width, this._height );

        this._matrix = GeoMath.createMatrix();
        this._image = new Texture( viewer.glenv, this._context.canvas, { } );

        this.setImage( image_src );
    }


    // from Material
    override get draw_uniforms(): UniformBufferFormat { return MilkyWayPipeline.DRAW_UNIFORMS; }


    // from Material
    protected override describePipeline( pass:         RenderPass,
                                         render_state: RenderState ): RenderPipeline.Option
    {
        return MilkyWayPipeline.option( pass, render_state );
    }


    /**
     * パラメータを設定
     *
     * @param  render_stage     呼び出し側オブジェクト
     * @param  view_to_clip     view_to_clip
     * @param  longitude_matrix 基準経度の回転行列
     * @param  intensity        表示輝度
     *
     * @return 描画の有無
     */
    setParameter( render_stage: RenderStage, view_to_clip: Matrix, longitude_matrix: Matrix, intensity: number )
    {
        const view_to_longitude_mat = GeoMath.mul_GA( view_to_clip, longitude_matrix, this._matrix );
        this.sendUniforms( MilkyWayPipeline.DRAW_UNIFORMS, {
            u_longitude_matrix: view_to_longitude_mat,
            // 表示輝度で決めた演出値 (シーン単位への変換は AtmosphereLighting.ldrOutputValues の u_inv_ldr_exposure 参照)。
            u_intensity:        intensity / render_stage.ldr_exposure,
        } );

        // texture
        this.bindGpuTexture( UNIT_IMAGE, this._image.handle );
    }


    /**
     * テクスチャ画像を設定
     * @param image_src  画像のパス
     */
    setImage( image_src: (string | URLResource) )
    {
        if ( this._image_src === image_src ) {
            return;
        }

        // 画像のパスが変更された
        this._image_src = image_src;
        const resource = (
            image_src instanceof Resource ? image_src:
            new URLResource( image_src, { })
            // new URLResource( image_src, { transform: this._props.transform })
        );

        (async () => {
                const image = await resource.loadAsImage();
                this._context.drawImage( image, 0, 0, this._width, this._height );
                this._image = new Texture( this.glenv, this._context.canvas, { } );
        })();
    }
}


const UNIT_IMAGE = MilkyWayPipeline.TEXTURE_UNITS.require( "u_image" );



export default MilkyWayMaterial;


registerBuiltinMaterial( MilkyWayMaterial );
