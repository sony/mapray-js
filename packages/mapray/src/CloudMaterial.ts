import Material, { registerBuiltinMaterial } from "./Material";
import Resource, { URLResource } from "./Resource";
import Texture from "./Texture";
import SamplerState from "./gpu/SamplerState";
import Dom from "./util/Dom";
import GeoMath, { Vector4, Matrix } from "./GeoMath";

import Viewer from "./Viewer";
import RenderStage from "./RenderStage";

import CloudPipeline from "./CloudPipeline";
import type UniformBufferFormat from "./gpu/UniformBufferFormat";
import type RenderPass from "./gpu/RenderPass";
import type RenderPipeline from "./gpu/RenderPipeline";
import type RenderState from "./gpu/RenderState";


/**
 * 雲表現マテリアル
 * @internal
 */
class CloudMaterial extends Material {

    private _viewer: Viewer;

    private _width!: number;

    private _height!: number;

    /*
     *    0                             1   texture coordinate
     *    +-----+-----+-----+-----+-----+
     *    |  x  |  x  |  x  | ... |  x  |
     *    +-----+-----+-----+-----+-----+
     *    |  |<--------------------->|  |   interporated region
     *   >|  |<                     >|  |<  margin (unavailable range)
     */
    private _margin: number;

    private _image: Texture;

    /**
     * @param viewer   所有者である Viewer
     * @param gradient_array gradient生成のためのcolor配列(RGBA)
     * @param step_gradient  true なら gradient を補間せず階段状に表現し、false なら線形補間する
     */
    constructor( viewer: Viewer, gradient_array: Vector4[], step_gradient: boolean )
    {
        super( viewer.glenv );

        this._viewer = viewer;

        this._margin = 0.0;

        this._image = this._createImage( gradient_array, step_gradient );
    }


    // from Material
    override get draw_uniforms(): UniformBufferFormat { return CloudPipeline.DRAW_UNIFORMS; }


    // from Material
    protected override describePipeline( pass:         RenderPass,
                                         render_state: RenderState ): RenderPipeline.Option
    {
        return CloudPipeline.option( pass, render_state );
    }


    /**
     * パラメータを設定
     *
     * @param  render_stage     呼び出し側オブジェクト
     * @param  gocs_to_clip     gocs_to_clip
     * @param  view_to_gocs     view_to_gocs
     * @param  fade             CloudVisualizer parameter
     * @param  intensity        CloudVisualizer parameter
     *
     * @return 描画の有無
     */
    setParameter( render_stage: RenderStage, gocs_to_clip: Matrix, view_to_gocs: Matrix, fade: number, intensity: number ): boolean
    {
        this.sendUniforms( CloudPipeline.DRAW_UNIFORMS, {
            u_gocs_to_clip:     gocs_to_clip,
            u_intensity:        intensity,
            u_margin:           this._margin,
            u_cloud_frame:      fade,
        } );

        this.bindGpuTexture( UNIT_IMAGE, this._image.handle );

        return true;
    }


    /**
     * テクスチャ画像を生成
     * @param gradient_array gradient生成のためのcolor配列(RGBA)
     * @param step_gradient  true なら gradient を補間せず階段状に表現し、false なら線形補間する
     */
    private _createImage( gradient_array: Vector4[], step_gradient: boolean )
    {
        this._width = gradient_array.length;
        this._height = 1;

        const context = Dom.createCanvasContext( this._width, this._height );

        const canvas_data = context.createImageData( this._width, this._height );
        let index = 0;
        for ( let i=0; i < gradient_array.length; i++ ) {
            canvas_data.data[index++] = gradient_array[i][0] * 255;
            canvas_data.data[index++] = gradient_array[i][1] * 255;
            canvas_data.data[index++] = gradient_array[i][2] * 255;
            canvas_data.data[index++] = gradient_array[i][3] * 255;
        }
        context.putImageData( canvas_data, 0, 0 );

        let sampler;
        if ( step_gradient ) {
            this._margin = 0.0;
            sampler = SamplerState.NEAREST_CLAMP;
        }
        else {
            this._margin = 0.5 / gradient_array.length;
            sampler = SamplerState.LINEAR_CLAMP;
        }
        return new Texture( this._viewer.glenv, context.canvas, { sampler } );
    }
}


const UNIT_IMAGE = CloudPipeline.TEXTURE_UNITS.require( "u_image" );



export default CloudMaterial;


registerBuiltinMaterial( CloudMaterial );
