import Material, { registerBuiltinMaterial } from "./Material";
import { AtmosphereLightingMode } from "./AtmosphereLighting";
import GeoMath, { Matrix } from "./GeoMath";
import type GLEnv from "./GLEnv";
import type Texture from "./Texture";
import type Mesh from "./Mesh";
import type RenderPass from "./gpu/RenderPass";
import type RenderPipeline from "./gpu/RenderPipeline";
import type RenderState from "./gpu/RenderState";
import type UniformBufferFormat from "./gpu/UniformBufferFormat";
import type B3dCollection from "./B3dCollection";
import type { B3dStage } from "./B3dScene";
import B3dPipeline from "./B3dPipeline";
import { cfa_assert } from "./util/assertion";


/**
 * B3D マテリアル
 *
 * 通常描画・RID・影キャスタの深度パス (`depth_only`) はパイプラインのディスクリプタ ({@link B3dPipeline}) を持ち、エンコーダで描く。
 */
class B3dMaterial extends Material {

    // 計算用一時領域
    static readonly _obj_to_clip = GeoMath.createMatrixf();
    static readonly _obj_to_view = GeoMath.createMatrixf();
    private static readonly _obj_to_gocs = GeoMath.createMatrix();


    private readonly _rid_material: boolean;
    private readonly _depth_only: boolean;
    private readonly _clip_coloring: boolean;
    private readonly _use_punctual_grid: boolean;
    private readonly _material_bits: number;

    // u_teximage のテクスチャユニット番号。RID はテクスチャを持たないので null
    private readonly _unit_teximage: number | null;

    // 描くメッシュが持つ属性のバリアントのビット ({@link setMeshContents})
    private _mesh_bits = 0;


    /**
     * @param glenv  WebGL 環境
     * @param options  オプション
     */
    constructor( glenv: GLEnv, options: B3dMaterial.Option )
    {
        const material_bits = B3dPipeline.materialBitsOf( options );
        super( glenv );

        this._rid_material  = !!options.ridMaterial;
        this._depth_only    = !!options.depth_only;
        this._clip_coloring = options.clip_coloring;
        this._use_punctual_grid = !this._rid_material && !this._depth_only && !!options.use_punctual_grid;
        this._material_bits = material_bits;
        this._unit_teximage = ( this._rid_material || this._depth_only ) ? null
                            : B3dPipeline.textureUnitsOf( B3dPipeline.variantOf( material_bits ) ).require( "u_teximage" );
    }


    // from Material
    override get draw_uniforms(): UniformBufferFormat
    {
        return B3dPipeline.DRAW_UNIFORMS;
    }


    // from Material
    protected override describePipeline( pass:         RenderPass,
                                         render_state: RenderState ): RenderPipeline.Option
    {
        return B3dPipeline.option( pass, render_state, B3dPipeline.variantOf( this._material_bits | this._mesh_bits ) );
    }


    // from Material
    override get pipeline_variant(): object
    {
        return B3dPipeline.variantOf( this._material_bits | this._mesh_bits );
    }


    /**
     * 次に描くメッシュが持つ属性を伝える。ディスクリプタを取得する前に呼ぶこと
     *
     * 法線・テクスチャ座標・パレットインデックスは無いタイルがあり、WebGPU の頂点の配置が変わる。
     *
     * @param mesh  次に描くメッシュ
     */
    setMeshContents( mesh: Mesh ): void
    {
        this._mesh_bits = B3dPipeline.meshBitsOf( this._material_bits, mesh );
    }


    /**
     * メッシュごとの uniform を設定する
     *
     * ステージで不変な大気・影・点光源の値は、共有ブロック (StageBlocks の `SHARED_BLOCK_ENTRIES`) が受け持つ。
     *
     * @param stage  レンダリングステージ
     * @param to_a0cs  メッシュの位置座標から A0CS への変換行列
     * @param teximage  テクスチャ画像
     */
    setParameters( stage: B3dStage, to_a0cs: Matrix, teximage: Texture | null ): void
    {
        // RID マテリアルは sampler を持たない。テクスチャが無くても pick でき、バインドもしない。
        cfa_assert( teximage !== null || this._rid_material );

        const obj_to_clip = B3dMaterial._obj_to_clip;
        GeoMath.mul_GA( stage._a0cs_to_clip, to_a0cs, obj_to_clip );
        this.sendUniform( B3dPipeline.DRAW_UNIFORMS, U_OBJ_TO_CLIP, obj_to_clip );

        const obj_to_view = B3dMaterial._obj_to_view;
        GeoMath.mul_AA( stage._a0cs_to_view, to_a0cs, obj_to_view );
        this.sendUniform( B3dPipeline.DRAW_UNIFORMS, U_OBJ_TO_VIEW, obj_to_view );

        const obj_to_gocs = B3dMaterial._obj_to_gocs;
        GeoMath.mul_AA( stage._a0cs_to_gocs, to_a0cs, obj_to_gocs );
        this.sendUniform( B3dPipeline.DRAW_UNIFORMS, U_OBJ_TO_GOCS, obj_to_gocs );

        if ( this._unit_teximage !== null ) {
            cfa_assert( teximage !== null );
            this.bindGpuTexture( this._unit_teximage, teximage.handle );
        }

        // クリップされたタイルを着色
        if ( this._clip_coloring ) {
            this.sendUniform( B3dPipeline.DRAW_UNIFORMS, U_CLIP_COLOR, stage._clip_flag ? CLIP_COLOR : NO_CLIP_COLOR );
        }
    }


    /**
     * 影キャスタの深度パスでメッシュごとの uniform を設定する (`depth_only` のときだけ)
     *
     * @param obj_to_clip  メッシュの位置座標から光源のクリップ座標への変換行列
     */
    setShadowCasterParameters( obj_to_clip: Matrix ): void
    {
        this.sendUniform( B3dPipeline.DRAW_UNIFORMS, U_OBJ_TO_CLIP, obj_to_clip );
    }


    /**
     * RID パスで tile (メッシュノード) ごとに render id を設定する。
     *
     * pick で per-tile 識別するため。ridMaterial のときのみ意味を持つ。
     *
     * @param id  render id
     */
    setRenderId( id: number ): void
    {
        this.sendUniform( B3dPipeline.DRAW_UNIFORMS, U_RID, this._ridVector( id ) );
    }
}



namespace B3dMaterial {



/**
 * {@link B3dMaterial} の構築オプション
 *
 * {@link B3dCollection.Debug} の項目は B3dCollection.$debug から引き継ぐ。
 */
export interface Option extends B3dCollection.Debug {

    /** RID 描画用のマテリアルか？ */
    ridMaterial: boolean;

    /** ライトグリッド受光 variant にする (SCENE 専用。ridMaterial / depth_only では無視) */
    use_punctual_grid?: boolean;

    /** 影キャスタの深度パス用 (深度だけを書く) */
    depth_only?: boolean;

    /**
     * この material が使う実効ライティングモード (PHYSICAL/SIMPLE/OFF)。
     * 通常は B3dScene が実効モードを解決して渡す。
     */
    atmosphere_lighting_mode?: AtmosphereLightingMode;
}



} // namespace B3dMaterial



// uniform の位置。メッシュごとに名前でルックアップしないよう読み込み時に取得する
const U_OBJ_TO_CLIP = B3dPipeline.DRAW_UNIFORMS.require( "u_obj_to_clip" );
const U_OBJ_TO_VIEW = B3dPipeline.DRAW_UNIFORMS.require( "u_obj_to_view" );
const U_OBJ_TO_GOCS = B3dPipeline.DRAW_UNIFORMS.require( "u_obj_to_gocs" );
const U_RID         = B3dPipeline.DRAW_UNIFORMS.require( "u_rid" );
const U_CLIP_COLOR  = B3dPipeline.DRAW_UNIFORMS.require( "u_clip_color" );

const CLIP_COLOR    = Object.freeze( [ 0, 0, 0.2 ] );
const NO_CLIP_COLOR = Object.freeze( [ 0, 0, 0 ] );


export default B3dMaterial;


registerBuiltinMaterial( B3dMaterial );
