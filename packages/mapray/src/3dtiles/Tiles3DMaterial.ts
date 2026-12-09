import GLEnv from "../GLEnv";
import Material, { registerBuiltinMaterial } from "../Material";
import { AtmosphereLightingMode } from "../AtmosphereLighting";
import MaterialHook, { gocsToObjLinear } from "../MaterialHook";
import { Matrix } from "../GeoMath";
import Texture from "../Texture";
import type Mesh from "../Mesh";
import type RenderPass from "../gpu/RenderPass";
import type RenderPipeline from "../gpu/RenderPipeline";
import type RenderState from "../gpu/RenderState";
import type UniformBufferFormat from "../gpu/UniformBufferFormat";
import type { UniformFormat } from "../gpu/UniformBufferFormat";
import { effectiveAlphaCutoff, PbrShaderBit, PrimitiveMaterialProps, PrimitiveTextureProps } from "./primitiveMaterial";
import Tiles3DPipeline from "./Tiles3DPipeline";
import type Tiles3DScene from "./Tiles3DScene";


/**
 * 3D Tiles マテリアル。Tiles3DScene のモードとメッシュの NORMAL 有無で、物理ライティング (PHYSICAL) /
 * 空気遠近を除いた物理ライティング (SIMPLE) / 無効 (OFF) を切り替える。
 *
 * パイプラインのディスクリプタは {@link Tiles3DPipeline} が作り、値はディスクリプタのブロックの並びで送る。
 */
class Tiles3DMaterial extends Material {

    private readonly _options: Tiles3DMaterial.Option;

    private readonly _material_bits: number;

    /** プリアンブルに反映した PBR ビット。RID は 0、影の深度パスは切り抜きに使う基本色の UV 関連ビットだけを持つ */
    private readonly _pbr_bits: number;

    private readonly _units: RenderPipeline.TextureUnits;

    // 描くメッシュが持つ属性のバリアントのビット ({@link setMeshContents})
    private _mesh_bits = 0;

    // 描くシーンのフック ({@link setMeshContents})。マテリアルはシーン間で共有するので、作ったときのフックと値が違うことがある
    private _draw_hook: MaterialHook | undefined;

    // フック付きのバリアント。ビットの組ごとに 1 つ ({@link _variantOf})
    private readonly _hooked_variants = new Map<number, Readonly<Tiles3DPipeline.Variant>>();

    /** バリアントが持つフック。マテリアルを作ったときの宣言のコピーなので、マテリアルをルックアップするキー ({@link MaterialHook.hashFor}) と形が食い違わない */
    private readonly _variant_hook: MaterialHook | undefined;

    /** 影の深度の切り抜き variant が読む PBR ビット (base color の UV の選び方だけ) */
    static readonly DEPTH_CUTOUT_PBR_BITS = PbrShaderBit.BASE_COLOR_UV1 | PbrShaderBit.TEXTURE_TRANSFORM;


    private static readonly _base_color = new Float32Array( 4 );


    constructor( glenv: GLEnv, options: Tiles3DMaterial.Option = {} )
    {
        const material_bits = Tiles3DPipeline.materialBitsOf( options );
        const variant_hook  = options.hook?.declarationCopy();
        const variant = Tiles3DMaterial._withHook( material_bits, variant_hook );
        Tiles3DPipeline.checkHook( variant );
        super( glenv );
        if ( variant_hook ) this._hooked_variants.set( material_bits, variant );
        this._variant_hook = variant_hook;

        this._options = variant_hook ? { ...options, hook: variant_hook } : options;
        this._material_bits = material_bits;
        this._pbr_bits = variant.pbr_bits;
        this._units = Tiles3DPipeline.textureUnitsOf( variant );
    }


    // from Material
    override get draw_uniforms(): UniformBufferFormat
    {
        return Tiles3DPipeline.DRAW_UNIFORMS;
    }


    // from Material
    protected override describePipeline( pass:         RenderPass,
                                         render_state: RenderState ): RenderPipeline.Option
    {
        return Tiles3DPipeline.option( pass, render_state, this._variantOf( this._material_bits | this._mesh_bits ) );
    }


    // from Material
    protected override get linked_stages(): number
    {
        return Tiles3DPipeline.hookStagesOf( this._variantOf( this._material_bits ) );
    }


    // from Material
    protected override get linked_hook(): MaterialHook | undefined { return this._draw_hook; }


    // from Material
    override get pipeline_variant(): object
    {
        return this._variantOf( this._material_bits | this._mesh_bits );
    }


    /** ビットの組のバリアント。フック付きのマテリアルはフックを持つコピーを返す */
    private _variantOf( bits: number ): Readonly<Tiles3DPipeline.Variant>
    {
        const hook = this._variant_hook;
        if ( !hook ) return Tiles3DPipeline.variantOf( bits );
        let variant = this._hooked_variants.get( bits );
        if ( variant === undefined ) {
            variant = Tiles3DMaterial._withHook( bits, hook );
            this._hooked_variants.set( bits, variant );
        }
        return variant;
    }


    private static _withHook( bits: number, hook: MaterialHook | undefined ): Readonly<Tiles3DPipeline.Variant>
    {
        const variant = Tiles3DPipeline.variantOf( bits );
        return hook ? Object.freeze( { ...variant, hook } ) : variant;
    }


    /**
     * 次に描くメッシュが持つ属性と、描くシーンのフックを伝える。ディスクリプタを取得する前に呼ぶこと
     *
     * @param mesh  次に描くメッシュ
     * @param hook  描くシーンのフック ({@link bindHookValues} の値と失敗の記録の先)。フック付きのマテリアルでは必須
     */
    setMeshContents( mesh: Mesh, hook?: MaterialHook ): void
    {
        this._draw_hook = this._options.hook ? hook : undefined;
        this._mesh_bits = Tiles3DPipeline.meshBitsOf( this._variantOf( this._material_bits ), mesh );
    }


    /**
     * RID パスで tile ごとに render id を設定する (pick で per-tile 識別するため)。
     * rid_material のときのみ意味を持つ。
     */
    setRenderId( id: number ): void
    {
        this.sendUniform( Tiles3DPipeline.DRAW_UNIFORMS, U_RID, this._ridVector( id ) );
    }


    /**
     * @param obj_to_tile  頂点からタイルの箱の空間への行列 (`TileMeshData.tile_matrix`)。頂点フックの `materialVertexMesh`・`materialVertex` が使う
     */
    setParameters( obj_to_view: Matrix, obj_to_clip: Matrix, obj_to_gocs?: Matrix, obj_to_tile?: Matrix )
    {
        this.sendUniform( Tiles3DPipeline.DRAW_UNIFORMS, U_OBJ_TO_CLIP, obj_to_clip );

        // 深度パス variant は u_obj_to_clip 以外の uniform を持たない。
        if ( this._options.depth_only ) {
            return;
        }

        // RID variant は頂点フックの materialVertexWorld だけが u_obj_to_gocs を読む
        const vertex_world = this._options.hook?.has_vertex_world === true;
        if ( obj_to_gocs && ( vertex_world || !this._options.rid_material ) ) {
            this.sendUniform( Tiles3DPipeline.DRAW_UNIFORMS, U_OBJ_TO_GOCS, obj_to_gocs );
        }
        if ( obj_to_gocs && vertex_world ) {
            this.sendUniform( Tiles3DPipeline.DRAW_UNIFORMS, U_GOCS_TO_OBJ_LINEAR, gocsToObjLinear( obj_to_gocs ) );
        }
        if ( obj_to_tile && this._options.hook?.has_vertex_local ) {
            this.sendUniform( Tiles3DPipeline.DRAW_UNIFORMS, U_OBJ_TO_TILE, obj_to_tile );
            this.sendUniform( Tiles3DPipeline.DRAW_UNIFORMS, U_TILE_TO_OBJ_LINEAR, gocsToObjLinear( obj_to_tile ) );
        }
        if ( !this._options.rid_material ) {
            // CSM 影のサンプル位置 (v_view_position) が mode 不問で必要とするので常に送る。
            this.sendUniform( Tiles3DPipeline.DRAW_UNIFORMS, U_OBJ_TO_VIEW, obj_to_view );
        }
    }


    /**
     * 描くシーンのフック ({@link setMeshContents}) のユーザー uniform (フックのブロック) とテクスチャをバインドする。hook variant 以外は no-op
     */
    bindHookValues(): void
    {
        const hook = this._draw_hook;
        if ( !hook ) return;
        for ( const [ name, texture ] of hook.bindValuesTo( this, this.glenv ) ) {
            if ( texture ) this.bindGpuTexture( this._units.require( name ), texture.handle );
        }
    }


    setTexture( texture?: Texture )
    {
        if ( texture ) {
            this.bindGpuTexture( this._units.require( "u_teximage" ), texture.handle );
        }
    }


    /** feature style テクスチャ (feature_id → 色) を bind する。 */
    setFeatureStyleTexture( texture: Texture )
    {
        this.bindGpuTexture( this._units.require( "u_feature_style" ), texture.handle );
    }


    /** MIX で混ぜる割合 (0..1) を設定する。MIX 以外の variant では何もしない */
    setStyleBlendAmount( amount: number ): void
    {
        this.sendUniform( Tiles3DPipeline.DRAW_UNIFORMS, U_STYLE_BLEND_AMOUNT, amount );
    }


    /** スタイルの alpha で描く feature を絞る。スタイル無しの variant では何もしない */
    setStyleAlphaPass( pass: Tiles3DMaterial.StyleAlphaPass ): void
    {
        this.sendUniform( Tiles3DPipeline.DRAW_UNIFORMS, U_STYLE_ALPHA_PASS, pass );
    }


    /**
     * 影の深度 variant の切り抜き ({@link Tiles3DMaterial.Option.depth_alpha_cutoff}) の α の入力を設定する。
     * 主描画の {@link setPrimitiveMaterial} と {@link setTexture} が MASK のタイルに送る値と同じ。切り抜きの無い variant では何もしない。
     */
    setShadowCutout( material: PrimitiveMaterialProps, texture?: Texture ): void
    {
        if ( !this._options.depth_alpha_cutoff ) {
            return;
        }
        this.sendUniform( Tiles3DPipeline.DRAW_UNIFORMS, U_BASE_COLOR, material.base_color ?? NO_BASE_COLOR );
        this.sendUniform( Tiles3DPipeline.DRAW_UNIFORMS, U_ALPHA_CUTOFF, effectiveAlphaCutoff( material ) );
        if ( this._options.use_texture ) {
            this.setTexture( texture );
            if ( this._pbr_bits & PbrShaderBit.TEXTURE_TRANSFORM ) {
                this._setUvTransform( BASE_COLOR_UV, material.base_color_texture );
            }
        }
    }


    setPrimitiveMaterial( material?: PrimitiveMaterialProps )
    {
        if ( this._options.rid_material ) {
            return;
        }

        const base_color = material?.base_color ?? [1, 1, 1, 1];
        // OPAQUE は仕様上 alpha を無視する
        const opaque = !material || material.alpha_mode === "OPAQUE";
        const color = Tiles3DMaterial._base_color;
        color[0] = base_color[0]; color[1] = base_color[1]; color[2] = base_color[2];
        color[3] = opaque ? 1 : base_color[3];
        this.sendUniform( Tiles3DPipeline.DRAW_UNIFORMS, U_BASE_COLOR, color );
        this.sendUniform( Tiles3DPipeline.DRAW_UNIFORMS, U_IGNORE_TEXTURE_ALPHA, opaque ? 1 : 0 );

        const cutoff = material ? effectiveAlphaCutoff( material ) : 0;
        this.sendUniform( Tiles3DPipeline.DRAW_UNIFORMS, U_ALPHA_CUTOFF, cutoff );

        // PBR 拡張を持たない variant では以降の uniform が存在しないので触らない
        if ( this._pbr_bits === 0 ) {
            return;
        }

        this._setPbrParameters( material );
    }


    /**
     * PBR の係数・マップ・UV 変換を uniform へ反映する。
     * 前文で有効にした variant の分だけ設定する。
     */
    private _setPbrParameters( material?: PrimitiveMaterialProps ): void
    {
        const bits = this._pbr_bits;
        const maps = material?.maps;

        if ( bits & PbrShaderBit.FACTORS ) {
            this.sendUniform( Tiles3DPipeline.DRAW_UNIFORMS, U_METALLIC,  material?.metallic  ?? 1 );
            this.sendUniform( Tiles3DPipeline.DRAW_UNIFORMS, U_ROUGHNESS, material?.roughness ?? 1 );
            this.sendUniform( Tiles3DPipeline.DRAW_UNIFORMS, U_EMISSIVE,  material?.emissive  ?? NO_EMISSIVE );
        }

        PBR_MAP_UNIFORMS.forEach( ( map_uniforms, i ) => {
            const pbr_map = Tiles3DPipeline.PBR_MAPS[i];
            const texture = maps?.[pbr_map.map];
            if ( ( bits & pbr_map.bit ) && texture ) {
                this.bindGpuTexture( this._units.require( `${pbr_map.uniform}_map` ), texture.handle );
                if ( pbr_map.factor ) {
                    this.sendUniform( Tiles3DPipeline.DRAW_UNIFORMS, map_uniforms.factor!, material?.[pbr_map.factor.prop] ?? 1 );
                }
            }
        } );

        if ( bits & PbrShaderBit.TEXTURE_TRANSFORM ) {
            // マップごとに別の変換を持てる (KHR_texture_transform は textureInfo 単位)。
            // 拡張の無いスロットは恒等変換を送る。
            this._setUvTransform( BASE_COLOR_UV, material?.base_color_texture );
            PBR_MAP_UNIFORMS.forEach( ( map_uniforms, i ) => {
                const pbr_map = Tiles3DPipeline.PBR_MAPS[i];
                if ( bits & pbr_map.bit ) {
                    this._setUvTransform( map_uniforms.uv, material?.[pbr_map.texture] );
                }
            } );
        }
    }


    /** `uv' = matrix * uv + offset` を 2x2 (row-major) と平行移動で送る */
    private _setUvTransform( uniforms: UvUniforms, texture?: PrimitiveTextureProps ): void
    {
        const uv = texture?.uv_transform;
        this.sendUniform( Tiles3DPipeline.DRAW_UNIFORMS, uniforms.xform,  uv?.matrix ?? IDENTITY_UV_XFORM );
        this.sendUniform( Tiles3DPipeline.DRAW_UNIFORMS, uniforms.offset, uv?.offset ?? IDENTITY_UV_OFFSET );
    }

}



namespace Tiles3DMaterial {


export interface Option {
    /** RID (picking) 用 material */
    rid_material?: boolean;

    /**
     * CSM 影キャスタ深度パス用 material。
     * true のとき最小シェーダ (color 出力なし) で構築する。uniform は `u_obj_to_clip` と、
     * depth_feature_style・depth_alpha_cutoff がそれぞれ必要とするものだけになる。
     * depth_feature_style・depth_alpha_cutoff (と、そのとき use_texture・use_vertex_color・pbr_bits の
     * BASE_COLOR_UV1 と TEXTURE_TRANSFORM) 以外のオプションはすべて無視される。
     */
    depth_only?: boolean;

    /** 深度パス用 material で、feature style の alpha が 0 の feature を捨てる (depth_only のときだけ効く) */
    depth_feature_style?: boolean;

    /**
     * 深度パス用 material で、alphaMode MASK の切り抜きを主描画と同じ α で行う (depth_only のときだけ効く)。
     * α に掛けるテクスチャと頂点色は use_texture・use_vertex_color で選ぶ。
     */
    depth_alpha_cutoff?: boolean;

    /** RID 用 material で、feature style の alpha が 0 の feature を捨てる (rid_material のときだけ効く) */
    rid_feature_style?: boolean;

    /** u_teximage を使う */
    use_texture?: boolean;

    /** a_vertex_color を使う */
    use_vertex_color?: boolean;

    /** feature style (a_feature_id + u_feature_style) を使う */
    use_feature_style?: boolean;

    /** feature style の色と元の色の合成方法 (use_feature_style のときだけ効く)。省略時は REPLACE */
    style_color_blend?: Tiles3DScene.StyleColorBlendMode;

    /** メッシュが NORMAL 属性を持つか (AUTO の解決に使う) */
    has_normal?: boolean;

    /** 大気ライティングモード (デフォルト INHERIT) */
    atmosphere_lighting_mode?: AtmosphereLightingMode;

    /**
     * glTF PBR の shader variant ビット ({@link PbrShaderBit} の OR)。
     * 0 (既定) なら PBR 拡張なしのシェーダー。
     */
    pbr_bits?: number;

    /**
     * ライトグリッド (PunctualGrid) の受光 variant。
     * has_normal が真のカテゴリだけが対象 (unlit 系は KHR_materials_unlit の意味論で受けない)。
     */
    use_punctual_grid?: boolean;

    /** 影を受けない (シェーダの影のサンプリングをマクロ `SHADOW_STUB` で外す) */
    shadow_stub?: boolean;

    /** MaterialHook (ソース + uniform 宣言のハッシュが variant キーに入る) */
    hook?: MaterialHook;
}


/** feature style の alpha で描く feature を絞る (tiles3d_basic.frag の u_style_alpha_pass と同じ値) */
export const enum StyleAlphaPass {
    /** 全 feature */
    ALL = 0,

    /** alpha が 1 の feature だけ */
    OPAQUE = 1,

    /** alpha が 1 未満の feature だけ */
    TRANSLUCENT = 2,
}


}


// uniform の位置。描画ごとに名前でルックアップしないよう読み込み時に取得する
const DRAW = Tiles3DPipeline.DRAW_UNIFORMS;
const U_OBJ_TO_CLIP          = DRAW.require( "u_obj_to_clip" );
const U_OBJ_TO_VIEW          = DRAW.require( "u_obj_to_view" );
const U_OBJ_TO_GOCS          = DRAW.require( "u_obj_to_gocs" );
const U_RID                  = DRAW.require( "u_rid" );
const U_BASE_COLOR           = DRAW.require( "u_base_color" );
const U_ALPHA_CUTOFF         = DRAW.require( "u_alpha_cutoff" );
const U_IGNORE_TEXTURE_ALPHA = DRAW.require( "u_ignore_texture_alpha" );
const U_METALLIC             = DRAW.require( "u_metallic" );
const U_ROUGHNESS            = DRAW.require( "u_roughness" );
const U_EMISSIVE             = DRAW.require( "u_emissive" );
const U_STYLE_ALPHA_PASS     = DRAW.require( "u_style_alpha_pass" );
const U_STYLE_BLEND_AMOUNT   = DRAW.require( "u_style_blend_amount" );
const U_GOCS_TO_OBJ_LINEAR   = DRAW.require( "u_gocs_to_obj_linear" );
const U_OBJ_TO_TILE          = DRAW.require( "u_obj_to_tile" );
const U_TILE_TO_OBJ_LINEAR   = DRAW.require( "u_tile_to_obj_linear" );

interface UvUniforms { xform: UniformFormat, offset: UniformFormat }

function uvUniformsOf( prefix: string ): UvUniforms
{
    return { xform: DRAW.require( `${prefix}_uv_xform` ), offset: DRAW.require( `${prefix}_uv_offset` ) };
}

const BASE_COLOR_UV = uvUniformsOf( "u_base_color" );

/** {@link Tiles3DPipeline.PBR_MAPS} と同じ順 */
const PBR_MAP_UNIFORMS: readonly { uv: UvUniforms, factor?: UniformFormat }[] = Tiles3DPipeline.PBR_MAPS.map( pbr_map => ( {
    uv:     uvUniformsOf( pbr_map.uniform ),
    factor: pbr_map.factor ? DRAW.require( pbr_map.factor.uniform ) : undefined,
} ) );

const IDENTITY_UV_XFORM  = Object.freeze( [ 1, 0, 0, 1 ] );
const IDENTITY_UV_OFFSET = Object.freeze( [ 0, 0 ] );
const NO_EMISSIVE        = Object.freeze( [ 0, 0, 0 ] );
const NO_BASE_COLOR      = Object.freeze( [ 1, 1, 1, 1 ] );


export default Tiles3DMaterial;


registerBuiltinMaterial( Tiles3DMaterial );
