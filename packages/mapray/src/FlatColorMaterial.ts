import GeoMath, { Vector4 } from "./GeoMath";
import GLEnv from "./GLEnv";
import EntityMaterial from "./EntityMaterial";
import Primitive from "./Primitive";
import RenderStage from "./RenderStage";
import FlatColorPipeline from "./FlatColorPipeline";
import type RenderPass from "./gpu/RenderPass";
import type RenderPipeline from "./gpu/RenderPipeline";
import type RenderState from "./gpu/RenderState";
import type UniformBufferFormat from "./gpu/UniformBufferFormat";

import { registerBuiltinMaterial } from "./Material";


/**
 * フラットシェーディング
 * 1 インスタンス 1 カラー
 * Visualizer を設定していない WaterPolygonEntity のシーンの描画に使う
 */
class FlatColorMaterial extends EntityMaterial {

    private _color: Vector4;


    constructor( glenv: GLEnv, color?: Vector4 )
    {
        super( glenv );

        this._color = GeoMath.createVector4();
        if ( color ) {
            this._color[0] = color[0];
            this._color[1] = color[1];
            this._color[2] = color[2];
            this._color[3] = color[3];
        }
        else {
            this._color[0] = 1;
            this._color[1] = 1;
            this._color[2] = 1;
            this._color[3] = 1;
        }
    }


    setColor( color: Vector4 )
    {
        this._color[0] = color[0];
        this._color[1] = color[1];
        this._color[2] = color[2];
        this._color[3] = color[3];
    }


    getColor(): Vector4
    {
        return this._color;
    }


    // virtual override from EntityMaterial
    override isTranslucent( _stage: RenderStage, _primitive: Primitive ): boolean
    {
        if ( this._color[3] < 1 ) {
            return true;
        }
        else {
            return false;
        }
    }


    // from Material
    /** @internal */
    override get draw_uniforms(): UniformBufferFormat { return FlatColorPipeline.DRAW_UNIFORMS; }


    /** @internal */
    protected override describePipeline( pass:         RenderPass,
                             render_state: RenderState ): RenderPipeline.Option
    {
        return FlatColorPipeline.option( pass, render_state );
    }


    // virtual override from EntityMaterial
    /** 単色なので色と不透明度をそのまま送る */
    override setParameters( stage: RenderStage, primitive: Primitive ): void
    {
        this.sendUniforms( FlatColorPipeline.DRAW_UNIFORMS, {
            u_obj_to_view:  this.objToView( stage, primitive ),
            u_color:        this._color,
            u_opacity:      this._color[3],
        } );
    }

}

export default FlatColorMaterial;


registerBuiltinMaterial( FlatColorMaterial );
