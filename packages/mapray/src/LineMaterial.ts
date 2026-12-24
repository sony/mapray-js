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
import type { DashProperties } from "./LineDash";
import type { LineOutlineProperties } from "./LineOutline";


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
        const opacity: number = props?.opacity ?? DEFAULT_OPACITY;
        const dash = LineMaterial._isDashedShader( stage, primitive ) ? LineMaterial._getDash( props ) : undefined;
        return opacity < 1.0 || ( dash !== undefined && dash.dash_gap_color !== null && opacity * dash.dash_gap_opacity < 1.0 );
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
                            ( is_path ? PATH : 0 ) |
                            ( LineMaterial._isDashedShader( stage, primitive ) ? DASH : 0 ) |
                            ( LineMaterial._isOutlineShader( stage, primitive ) ? OUTLINE : 0 ) |
                            ( LineMaterial._isArrowShader( primitive ) ? ARROW : 0 ) |
                            ( LineMaterial._isGroundPlaneDepthShader( primitive ) ? GROUND_PLANE_DEPTH : 0 ) |
                            ( bake << BAKE_SHIFT ) );
    }


    private static _getDash( props: Primitive["properties"] ): DashProperties | undefined
    {
        return ( props as { dash?: DashProperties } | null )?.dash;
    }


    /**
     * 破線のシェーダを使うか
     *
     * ピックでは隙間も線として描く。
     */
    private static _isDashedShader( stage: RenderStage, primitive: Primitive ): boolean
    {
        return stage.getRenderTarget() === RenderStage.RenderTarget.SCENE &&
               LineMaterial._getDash( primitive.properties ) !== undefined;
    }


    private static _getOutline( props: Primitive["properties"] ): LineOutlineProperties | undefined
    {
        return ( props as { outline?: LineOutlineProperties } | null )?.outline;
    }


    /**
     * 縁取りのシェーダを使うか
     *
     * ピックは押し出した全体の幅を塗るので縁取りのシェーダを使わない。
     * ただし BAKE の線は、縁取りの外形と矢じりの輪郭をシェーダで決めるので、ピックでも使う。
     */
    private static _isOutlineShader( stage: RenderStage, primitive: Primitive ): boolean
    {
        const props   = primitive.properties;
        const outline = LineMaterial._getOutline( props );
        if ( outline === undefined ) {
            return false;
        }
        if ( stage.getRenderTarget() === RenderStage.RenderTarget.SCENE ) {
            return true;
        }
        // @ts-ignore
        return !!props.volume;
    }


    /**
     * 矢じりを描くシェーダを使うか
     *
     * 矢じりは BAKE の線にだけ描く。
     */
    private static _isArrowShader( primitive: Primitive ): boolean
    {
        const props = primitive.properties as { volume?: boolean, start_arrow?: boolean, end_arrow?: boolean } | null;
        return !!props?.volume && ( !!props.start_arrow || !!props.end_arrow );
    }


    /**
     * 押し出した頂点の深さを地表の接平面の深さまで手前へ寄せるシェーダを使うか
     */
    private static _isGroundPlaneDepthShader( primitive: Primitive ): boolean
    {
        const props = primitive.properties as { volume?: boolean, ground_plane_depth?: boolean } | null;
        return !props?.volume && !!props?.ground_plane_depth;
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

            if ( this._variant.dash ) {
                this._setDashParameters( LineMaterial._getDash( props )! );
            }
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

        // @ts-ignore
        const volume = props.volume;

        const outline = LineMaterial._getOutline( props );

        // line.vert は縁取りの分も押し出し、line2.vert は芯の半分の太さから縁取りの外形を求める
        const thickness = _thickness;
        thickness[0] = 0;
        thickness[1] = param_width / 2 + ( ( outline !== undefined && !volume ) ? outline.outline_width : 0 );
        this.sendUniforms( LinePipeline.DRAW_UNIFORMS, { u_thickness: thickness } );

        if ( this._variant.outline ) {
            this._setOutlineParameters( stage, primitive, outline!, param_width / 2 );
        }

        // 画面パラメータ: {2/w, 2/h, h/w}
        // vec3 u_sparam
        const sparam = _sparam;
        sparam[0] = 2 / stage.width;
        sparam[1] = 2 / stage.height;
        sparam[2] = stage.height / stage.width;
        this.sendUniforms( LinePipeline.DRAW_UNIFORMS, { u_sparam: sparam } );

        if ( volume ) {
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
     * @param core_half  芯 (縁取りを除く線) の太さの半分 (画素)
     */
    private _setOutlineParameters( stage: RenderStage, primitive: Primitive, outline: LineOutlineProperties, core_half: number ): void
    {
        const line_pass = ( primitive.properties as { line_pass?: number } | null )?.line_pass;
        const values = _outline_uniforms;
        values.u_core_half     = core_half;
        values.u_outline_width = outline.outline_width;
        values.u_outline_color = outline.outline_color;
        values.u_line_pass     = ( stage.getRenderTarget() === RenderStage.RenderTarget.SCENE ) ? ( line_pass ?? 0 ) : 0;
        this.sendUniforms( LinePipeline.DRAW_UNIFORMS, values );
    }


    private _setDashParameters( dash: DashProperties ): void
    {
        const gap_color = dash.dash_gap_color;
        if ( gap_color !== null ) {
            GeoMath.copyVector3( gap_color, _gap_color );
            _gap_color[3] = dash.dash_gap_opacity;
        }

        this.sendUniforms( LinePipeline.DRAW_UNIFORMS, {
            u_dash_count:     dash.dash_count,
            u_dash_cycle:     dash.dash_cycle,
            u_dash_ends:      dash.dash_ends,
            u_dash_gap_fill:  gap_color !== null ? 1 : 0,
            u_dash_gap_color: _gap_color,
        } );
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
const DASH       = 1 << 2;
const OUTLINE    = 1 << 3;
const ARROW      = 1 << 4;
const GROUND_PLANE_DEPTH = 1 << 5;
const BAKE_SHIFT = 6;


/** 線のバリアント。中身が同じなら同じオブジェクトなので、ディスクリプタの表のキーになる */
const VARIANTS = new VariantTable<LinePipeline.Variant>( bits => {
    return {
        rid:  ( bits & RID ) !== 0,
        path: ( bits & PATH ) !== 0,
        dash: ( bits & DASH ) !== 0,
        outline: ( bits & OUTLINE ) !== 0,
        arrow: ( bits & ARROW ) !== 0,
        ground_plane_depth: ( bits & GROUND_PLANE_DEPTH ) !== 0,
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
const _gap_color = GeoMath.createVector4f();
const _outline_uniforms: {
    u_core_half:     number;
    u_outline_width: number;
    u_outline_color: ArrayLike<number>;
    u_line_pass:     number;
} = { u_core_half: 0, u_outline_width: 0, u_outline_color: [ 0, 0, 0 ], u_line_pass: 0 };



export default LineMaterial;


registerBuiltinMaterial( LineMaterial );
