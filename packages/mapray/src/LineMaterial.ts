import GLEnv from "./GLEnv";
import Primitive from "./Primitive";
import EntityMaterial from "./EntityMaterial";
import GeoMath from "./GeoMath";
import LinePipeline from "./LinePipeline";
import type RenderPass from "./gpu/RenderPass";
import type RenderPipeline from "./gpu/RenderPipeline";
import type RenderState from "./gpu/RenderState";
import type UniformBufferFormat from "./gpu/UniformBufferFormat";
import AbstractLineEntity from "./AbstractLineEntity";
import RenderStage from "./RenderStage";
import Entity from "./Entity";
import { cfa_assert } from "./util/assertion";
import { registerBuiltinMaterial } from "./Material";
import VariantTable from "./VariantTable";
import BakeTargetVariant from "./BakeTargetVariant";


/**
 * 太さ付き線分専用マテリアル
 * @internal
 */
class LineMaterial extends EntityMaterial {

    private readonly is_path: boolean;

    /** {@link updateMaterial} がプリミティブごとに決めるバリアント */
    private _variant: Readonly<LinePipeline.Variant>;


    /**
     * @param glenv     - WebGL 環境
     * @param is_path   - パスであるかを示す
     */
    constructor( glenv: GLEnv, is_path: boolean, options?: LineMaterial.Option )
    {
        super( glenv );

        this.is_path = is_path;
        this._variant = VARIANTS.of( is_path ? PATH : 0 );
    }


    override isTranslucent( stage: RenderStage, primitive: Primitive )
    {
        const   props = primitive.properties;
        // @ts-ignore
        const opacity = props?.opacity ?? DEFAULT_OPACITY;
        return opacity < 1.0;
    }


    override updateMaterial( stage: RenderStage, primitive: Primitive ): void
    {
        super.updateMaterial( stage, primitive );

        this._variant = LineMaterial.variantOf( stage, primitive, this.is_path );
    }


    /**
     * プリミティブとステージからバリアントを決める
     *
     * ベイク先を持たないボリュームは地表と構造物の両方へベイクする。
     */
    private static variantOf( stage: RenderStage, primitive: Primitive, is_path: boolean ): Readonly<LinePipeline.Variant>
    {
        //@ts-ignore
        const volume = primitive.properties.volume;
        //@ts-ignore
        const bake_target = primitive.properties.bake_target;
        const bake = volume ? BakeTargetVariant.codeOf( bake_target ) : 0;
        return VARIANTS.of( ( stage.getRenderTarget() === RenderStage.RenderTarget.RID ? RID : 0 ) |
                            ( is_path ? PATH : 0 ) | ( bake << BAKE_SHIFT ) );
    }


    // from Material
    override get draw_uniforms(): UniformBufferFormat { return LinePipeline.DRAW_UNIFORMS; }


    // from Material
    override get pipeline_variant(): object { return this._variant; }


    // from Material
    protected override describePipeline( pass:         RenderPass,
                                         render_state: RenderState ): RenderPipeline.Option
    {
        return LinePipeline.option( pass, render_state, this._variant );
    }


    override setParameters( stage: RenderStage, primitive: Primitive )
    {
        super.setParameters( stage, primitive );

        const props = primitive.properties;
        cfa_assert( props );

        // u_obj_to_clip
        this.setObjToClip( stage, primitive );

        if ( stage.getRenderTarget() === RenderStage.RenderTarget.SCENE ) {
            // 線の基本色
            // vec4 u_color
            // @ts-ignore
            const param_color   = props.color ?? DEFAULT_COLOR;
            // @ts-ignore
            const param_opacity = props.opacity ?? DEFAULT_OPACITY;

            const color = GeoMath.copyVector3( param_color, _color );
            color[3] = param_opacity;

            this.sendUniforms( LinePipeline.DRAW_UNIFORMS, {
                u_color:        color,
                // 透明度
                u_trans_factor: stage.getTranslucentMode() ? stage.getTranslucentAlpha() : 1.0,
            } );
        }

        // RID rendering also requires u_lower_length and u_upper_length.
        if ( this.is_path ) {
            this.sendUniforms( LinePipeline.DRAW_UNIFORMS, {
                // @ts-ignore
                u_lower_length: props["lower_length"],
                // @ts-ignore
                u_upper_length: props["upper_length"],
            } );
        }

        // 線の太さの半分: {u, v}
        // vec2 u_thickness
        // @ts-ignore
        const param_width = props.width || DEFAULT_WIDTH;

        const thickness = _thickness;
        thickness[0] = 0;
        thickness[1] = param_width / 2;
        this.sendUniforms( LinePipeline.DRAW_UNIFORMS, { u_thickness: thickness } );

        // @ts-ignore
        const volume = props.volume;

        if ( !volume ) {
            // 画面パラメータ: {2/w, 2/h, h/w}
            // vec3 u_sparam
            const sparam = _sparam;
            sparam[0] = 2 / stage.width;
            sparam[1] = 2 / stage.height;
            sparam[2] = stage.height / stage.width;
            this.sendUniforms( LinePipeline.DRAW_UNIFORMS, { u_sparam: sparam } );
        }
        else {
            //@ts-ignore
            const bake_target =  props.bake_target;
            this.sendUniforms( LinePipeline.DRAW_UNIFORMS, {
                u_clip_param: [ stage.width, stage.height, stage.camera.near, stage.camera.far ],
            } );
            if ( stage.getRenderTarget() === RenderStage.RenderTarget.RID ) {
                const vtc = stage._view_to_clip;
                this.sendUniforms( LinePipeline.DRAW_UNIFORMS, {
                    u_pick_param: [ vtc[8] / vtc[0], vtc[9] / vtc[5], vtc[10], vtc[14] ],
                } );
            }

            this.setObjToView( stage, primitive );
            this.sendUniforms( LinePipeline.DRAW_UNIFORMS, {
                u_pixel_step:   stage.pixel_step,
                //@ts-ignore
                u_start_arrow:  props.start_arrow ? 1 : 0,
                //@ts-ignore
                u_end_arrow:    props.end_arrow ? 1 : 0,
                //@ts-ignore
                u_all_distance: props.all_distance,
                // @ts-ignore
                u_show_volume:  props.render_type === Entity.RenderType.NORMAL ? 1 : 0,
            } );

            if ( bake_target === Entity.BakeTarget.GROUND_AND_STRUCTURE ) {
                this.bindDepthTexture( UNIT_GROUND_AND_STRUCTURE_TEXTURE, stage.ground_and_structure_depth_texture );
            } else {
                this.bindDepthTexture( UNIT_GROUND_TEXTURE, stage.ground_depth_texture );
                this.bindDepthTexture( UNIT_STRUCTURE_TEXTURE, stage.structure_depth_texture );
            }
        }
    }


    /**
     * シェーダの前文を取得
     */
    private static _getPreamble( is_path: boolean, options?: LineMaterial.Option )
    {
        const lines = [];

        if ( is_path ) {
            lines.push( "#define PATH" );
        }

        if ( options?.ridMaterial ) {
            lines.push( "#define RID" );
        }

        // lines を文字列にして返す
        return lines.join( "\n" ) + "\n\n";
    }
}



namespace LineMaterial {



export interface Option {
    ridMaterial?: boolean;
    bake_target?: Entity.BakeTarget;
}



} // namespace LineMaterial



const DEFAULT_WIDTH   = 1.0;
const DEFAULT_COLOR   = GeoMath.createVector3f( [1.0, 1.0, 1.0] );
const DEFAULT_OPACITY = 1.0;
const DEFAULT_LOWER_LENGTH = 0.0;
const DEFAULT_UPPER_LENGTH = 0.0;


/** {@link VARIANTS} のビット。ベイク先は {@link BakeTargetVariant} の符号を `BAKE_SHIFT` から入れる */
const RID        = 1 << 0;
const PATH       = 1 << 1;
const BAKE_SHIFT = 2;


/** 線のバリアント。中身が同じなら同じオブジェクトなので、ディスクリプタの表のキーになる */
const VARIANTS = new VariantTable<LinePipeline.Variant>( bits => {
    return {
        rid:  ( bits & RID ) !== 0,
        path: ( bits & PATH ) !== 0,
        bake: BakeTargetVariant.nameOf( bits >> BAKE_SHIFT ),
    };
} );

const UNIT_GROUND_AND_STRUCTURE_TEXTURE = LinePipeline.COMBINED_DEPTH_TEXTURE_UNITS.require( "u_ground_and_structure_texture" );
const UNIT_GROUND_TEXTURE               = LinePipeline.DEPTH_TEXTURE_UNITS.require( "u_ground_texture" );
const UNIT_STRUCTURE_TEXTURE            = LinePipeline.DEPTH_TEXTURE_UNITS.require( "u_structure_texture" );

// 計算用一時領域
const _sparam    = GeoMath.createVector3f();
const _thickness = GeoMath.createVector2f();
const _color     = GeoMath.createVector4f();



export default LineMaterial;


registerBuiltinMaterial( LineMaterial );
