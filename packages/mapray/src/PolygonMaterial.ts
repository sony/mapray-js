import type GLEnv from "./GLEnv";
import type Primitive from "./Primitive";
import type AbstractPolygonEntity from "./AbstractPolygonEntity";
import EntityMaterial from "./EntityMaterial";
import GeoMath, { Vector3 } from "./GeoMath";
import PolygonPipeline from "./PolygonPipeline";
import type RenderPass from "./gpu/RenderPass";
import type RenderPipeline from "./gpu/RenderPipeline";
import type RenderState from "./gpu/RenderState";
import type UniformBufferFormat from "./gpu/UniformBufferFormat";
import RenderStage from "./RenderStage";
import Entity from "./Entity";
import { registerBuiltinMaterial } from "./Material";
import PipelineOptionCache from "./gpu/PipelineOptionCache";
import VariantTable from "./VariantTable";
import BakeTargetVariant from "./BakeTargetVariant";


/**
 * 多角形分専用マテリアル
 */
class PolygonMaterial extends EntityMaterial {

    constructor( glenv: GLEnv, option: PolygonMaterial.Option = {} )
    {
        super( glenv );
        variants.set( this, VARIANTS.of( 0 ) );
    }


    override isTranslucent( stage: RenderStage, primitive: Primitive )
    {
        const   props = primitive.properties as PolygonMaterial.Property;
        const opacity = props.opacity ?? DEFAULT_OPACITY;
        return opacity < 1.0;
    }

    override updateMaterial( stage: RenderStage, primitive: Primitive ): void
    {
        super.updateMaterial( stage, primitive );

        variants.set( this, VARIANTS.of( PolygonMaterial.variantBitsOf( stage, primitive ) ) );
    }


    /**
     * プリミティブとステージからバリアントのビットを決める
     *
     * ベイク先を持たない BAKE は地表と構造物の両方へベイクする。
     */
    private static variantBitsOf( stage: RenderStage, primitive: Primitive ): number
    {
        const props = primitive.properties as PolygonMaterial.Property;
        const bake_target = props.bake_target;
        const bake = props.render_type === Entity.RenderType.BAKE ? BakeTargetVariant.codeOf( bake_target ) : 0;
        return ( stage.getRenderTarget() === RenderStage.RenderTarget.RID ? RID : 0 ) |
               ( primitive.mesh.hasAttribute( "a_top_or_bottom" ) ? PRISM : 0 ) | ( bake << BAKE_SHIFT );
    }


    // from Material。戻り値の型は基底と同じにする (下の `variants` と同じ理由)
    override get draw_uniforms(): UniformBufferFormat | null { return PolygonPipeline.DRAW_UNIFORMS; }



    // from Material
    override get pipeline_variant(): object { return variants.get( this )!; }


    // from Material。describePipeline は protected なので上書きしない (下の `variants` と同じ理由)
    override pipelineOption( pass:         RenderPass,
                             render_state: RenderState ): RenderPipeline.Option | null
    {
        return PipelineOptionCache.get( variants.get( this )!, pass, render_state, PolygonPipeline.option );
    }


    override setParameters( stage: RenderStage, primitive: Primitive )
    {
        super.setParameters( stage, primitive );

        const props = primitive.properties as PolygonMaterial.Property;

        // 変換行列
        // u_obj_to_clip, u_obj_to_view
        this.setObjToClip( stage, primitive );
        this.setObjToView( stage, primitive );

        // 基本色
        // vec4 u_color
        const param_color   = props.color   ?? DEFAULT_COLOR;
        const param_opacity = props.opacity ?? DEFAULT_OPACITY;
        const lighting = props.lighting ?? false;
        const render_type = props.render_type;

        if ( stage.getRenderTarget() === RenderStage.RenderTarget.SCENE ) {
            const color = COLOR_CACHE;
            GeoMath.copyVector3( param_color, color );
            color[3] = param_opacity;
            this.sendUniforms( PolygonPipeline.DRAW_UNIFORMS, { u_color: color } );
        }

        if ( render_type === Entity.RenderType.NORMAL ) {
            this.sendUniforms( PolygonPipeline.DRAW_UNIFORMS, {
                // 照光の有無
                u_lighting:  lighting ? 1 : 0,
                // ライト逆方向 (視点座標系) と強さ
                u_light_dir: [0, 0, 1],
            } );
        }
        else {
            this.sendUniforms( PolygonPipeline.DRAW_UNIFORMS, {
                u_obj_to_gocs:  primitive.transform,
                u_pixel_step:   stage.pixel_step,
                u_clamp_mode:   ( props.clamp_mode ?? false ) ? 1 : 0,
            } );
            const bake_target =  props.bake_target;
            // 両方に貼るときは種別判定が無く、polygon2.frag は深度を読まない。
            if ( bake_target !== Entity.BakeTarget.GROUND_AND_STRUCTURE ) {
                this.bindDepthTexture( UNIT_GROUND_TEXTURE, stage.ground_depth_texture );
                this.bindDepthTexture( UNIT_STRUCTURE_TEXTURE, stage.structure_depth_texture );
            }
        }
    }

}


/**
 * {@link PolygonMaterial.updateMaterial} がプリミティブごとに決めるバリアント
 *
 * マテリアルの private のフィールドにすると、`PolygonMaterial` と宣言した場所へ
 * `RastermapTilesPolygonMaterial` を渡している公開クラスが型検査を通らなくなる。
 */
const variants = new WeakMap<PolygonMaterial, Readonly<PolygonPipeline.Variant>>();


/** {@link VARIANTS} のビット。ベイク先は {@link BakeTargetVariant} の符号を `BAKE_SHIFT` から入れる */
const RID        = 1 << 0;
const PRISM      = 1 << 1;
const BAKE_SHIFT = 2;


/** 多角形のバリアント。中身が同じなら同じオブジェクトなので、ディスクリプタの表のキーになる */
const VARIANTS = new VariantTable<PolygonPipeline.Variant>( bits => {
    return {
        rid:   ( bits & RID ) !== 0,
        bake:  BakeTargetVariant.nameOf( bits >> BAKE_SHIFT ),
        prism: ( bits & PRISM ) !== 0,
    };
} );


const UNIT_GROUND_TEXTURE    = PolygonPipeline.DEPTH_TEXTURE_UNITS.require( "u_ground_texture" );
const UNIT_STRUCTURE_TEXTURE = PolygonPipeline.DEPTH_TEXTURE_UNITS.require( "u_structure_texture" );


const DEFAULT_COLOR   = GeoMath.createVector3f( [1.0, 1.0, 1.0] );
const DEFAULT_OPACITY = 1.0;

// 計算用一時領域
const COLOR_CACHE = GeoMath.createVector4f();



namespace PolygonMaterial {



export interface Option {
    ridMaterial?: boolean;
}



/**
 * {@link PolygonMaterial} が参照するプリミティブのプロパティ
 *
 * @internal
 */
export interface Property extends AbstractPolygonEntity.PrimitiveProperties {
    color?: Vector3;
    opacity?: number;
    lighting?: boolean;
}



} // namespace PolygonMaterial



export default PolygonMaterial;


registerBuiltinMaterial( PolygonMaterial );
