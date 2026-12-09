import EntityMaterial from "./EntityMaterial";
import GLEnv from "./GLEnv";
import GeoMath, { Matrix, Vector4 } from "./GeoMath";
import RenderStage from "./RenderStage";
import Primitive from "./Primitive";
import PbrMaterial from "./PbrMaterial";
import Texture from "./Texture";
import { AtmosphereLightingMode } from "./AtmosphereLighting";
import ModelPipeline from "./ModelPipeline";
import Device from "./gpu/Device";
import type GpuTexture from "./gpu/GpuTexture";
import type RenderPass from "./gpu/RenderPass";
import RenderPipeline from "./gpu/RenderPipeline";
import type RenderState from "./gpu/RenderState";
import type UniformBufferFormat from "./gpu/UniformBufferFormat";
import type { UniformFormat } from "./gpu/UniformBufferFormat";
import MaterialHook, { gocsToObjLinear } from "./MaterialHook";
import FrameTextures from "./FrameTextures";

import type Scene from "./Scene";
import type Node from "./Node";
import { MaprayError, LogCode, LogLevel, LogSource } from "./MaprayError";
import type { Renderable } from "./MeshNode";
import { MAX_MORPH_TARGETS } from "./MorphTargetTexture";
import type InstanceBuffer from "./InstanceBuffer";
import { FLOAT_MAX } from "./InstanceBuffer";
import { registerBuiltinMaterial } from "./Material";


// u_instance_pre の既定値 (transform の無いパーツはインスタンス行列だけで配置する)
const IDENTITY_INSTANCE_PRE = GeoMath.setIdentity( GeoMath.createMatrixf() );


/** 同じテクスチャを同じ UV (tex_coord と UV 変換) で読むか。UV 変換の省略値は恒等変換として比べる */
function sameTextureRef( a: PbrMaterial.TextureRef | null | undefined, b: PbrMaterial.TextureRef | null | undefined ): boolean
{
    if ( !a || !b || a.texture !== b.texture || a.tex_coord !== b.tex_coord ) {
        return false;
    }
    const ta = a.transform, tb = b.transform;
    return ( ta?.offset?.[0] ?? 0 ) === ( tb?.offset?.[0] ?? 0 )
        && ( ta?.offset?.[1] ?? 0 ) === ( tb?.offset?.[1] ?? 0 )
        && ( ta?.rotation ?? 0 )    === ( tb?.rotation ?? 0 )
        && ( ta?.scale?.[0] ?? 1 )  === ( tb?.scale?.[0] ?? 1 )
        && ( ta?.scale?.[1] ?? 1 )  === ( tb?.scale?.[1] ?? 1 );
}


/**
 * PBR モデル用マテリアル。
 *
 * - glTF の Metallic-Roughness PBR を実装 (baseColor / metallic / roughness / normal / emissive / occlusion)。
 * - 直達光 (太陽) は Hillaire 2020 Transmittance LUT による減光、 diffuse IBL は大気の半球積分 ambient
 *   (`mapray_atmosphere_ambient`) を流用。Specular IBL は SkyView LUT または HDR cubemap (PMREM) を使う。
 * - shader variants は ModelPipeline のマクロで切替え、(has_*, double_sided, alpha_mode, atmosphere_mode) のタプルから
 *   {@link ModelMaterial.cacheKeyFor} がキャッシュキーを作って使い分ける。
 *
 * @internal
 */
class ModelMaterial extends EntityMaterial {

    private _options: ModelMaterial.Option;
    private _white_texture: Texture;

    // sampler の名前 (variant ごとに不変)
    private readonly _samplers: string[];

    // 宣言ごとのテクスチャユニット番号 (RenderPipeline.textureUnits)
    private readonly _units: number[];

    // 宣言ごとに、共有テクスチャか (エンコーダがフレームのグループでバインドする)
    private readonly _frame_units: boolean[];

    // 描画ごとに全 sampler 名を書き直す (キーは増えないので確保しない)
    private readonly _textures = new Map<string, GpuTexture | undefined>();

    // order_key の値 (初めて読むときに作る) と、internVariant が作ったときの PBR の品質の文字 (キャッシュの鍵の先頭と同じ)
    private _order_key: string | null = null;
    private _order_quality: string = "";

    // この variant に対応する受光 (has_punctual) variant。未解決は resolved=false
    private _punctual_variant: ModelMaterial | null = null;
    private _punctual_variant_resolved: boolean = false;

    private static readonly _tmp_base_color    = GeoMath.createVector4f();
    private static readonly _tmp_emissive      = GeoMath.createVector3f();
    private static readonly _tmp_normal_sc     = GeoMath.createVector2f();
    private static readonly _tmp_dielectric_f0_color = GeoMath.createVector3f();
    private static readonly _tmp_anisotropy = GeoMath.createVector3f();
    private static readonly _white_color = GeoMath.createVector3f( [1, 1, 1] );
    private static readonly _tmp_sheen_color   = GeoMath.createVector3f();
    // KHR_texture_transform: per-texture mat3 (column-major Float32Array of 9 floats)
    private static readonly _tmp_uv_xform      = new Float32Array( 9 );
    private static readonly _tmp_morph_weights = new Float32Array( MAX_MORPH_TARGETS );
    private static readonly _tmp_obj_to_clip   = GeoMath.createMatrix();


    /**
     * @param glenv    WebGL 環境
     * @param options  shader variant を決定するオプション集合
     */
    constructor( glenv: GLEnv, options: ModelMaterial.Option = {} )
    {
        const hook = options.hook?.declarationCopy();
        const variant = hook ? { ...options, hook } : options;
        ModelPipeline.checkHook( variant );
        super( glenv );

        this._options = variant;
        this._white_texture = new Texture( glenv, null, { usage: Texture.Usage.COLOR, color: [1, 1, 1, 1] } );
        this._samplers = ModelMaterial.samplerListFor( options );
        const units = RenderPipeline.textureUnits( ModelPipeline.bindGroupLayouts( options ) );
        this._units = this._samplers.map( name => units.require( name ) );
        // 共有テクスチャ (シャドウ・グリッド・環境マップ・大気 LUT) は所有者が登録した表から取得する
        this._frame_units = this._samplers.map( name => FrameTextures.NAMES[name as FrameTextures.Name] !== undefined );
    }


    // from Material
    override get draw_uniforms(): UniformBufferFormat { return ModelPipeline.DRAW_UNIFORMS; }


    // from Material
    protected override get linked_stages(): number { return ModelPipeline.hookStagesOf( this._options ); }


    // from Material
    protected override describePipeline( pass:         RenderPass,
                                         render_state: RenderState ): RenderPipeline.Option | null
    {
        const options = this._options;
        const descriptor = ModelPipeline.option( pass, render_state, options );
        if ( !options.rid_material && !options.depth_only && !options.is_unlit && !options.has_punctual ) {
            const glenv = this.glenv;
            const vertex_buffers = descriptor.vertex_buffers;
            descriptor.punctual_variant = {
                check: this.linked_stages !== 0,
                describe: () => {
                    const lit = ModelMaterial._fitSamplerBudget( glenv, { ...options, has_punctual: true }, [] );
                    if ( !lit.has_punctual ) return null;

                    const warmed = ModelPipeline.option( pass, render_state, lit );
                    // サンプラ上限でフックが外れると、頂点の宣言も変わることがある。
                    return JSON.stringify( warmed.vertex_buffers ) === JSON.stringify( vertex_buffers ) ? warmed : null;
                },
            };
        }
        return descriptor;
    }


    override isDoubleSided( primitive: Primitive ): boolean
    {
        return ( primitive.properties as PbrMaterial | undefined )?.double_sided === true;
    }


    /** @internal */
    override dispose(): void
    {
        this._white_texture.dispose();
        super.dispose();
    }


    override isTranslucent( stage: RenderStage, primitive: Primitive ): boolean
    {
        const pbr = primitive.properties as PbrMaterial | undefined;
        if ( !pbr ) return false;
        // OPAQUE / MASK は base_color.a を無視するので半透明にしない
        return pbr.alpha_mode === PbrMaterial.AlphaMode.BLEND;
    }


    /**
     * ライトグリッドが有効なフレームは受光 (has_punctual) variant で描く
     *
     * ライト 0 本のフレームは自分自身 = プログラム・描画ビット完全一致。
     * RID / unlit / 受光済み variant は差し替え対象にならない。
     *
     * @internal
     */
    override selectDrawMaterial( stage: RenderStage ): ModelMaterial
    {
        const grid = stage.punctual_grid;
        if ( !grid || !grid.enabled ) {
            return this;
        }
        if ( !this._punctual_variant_resolved ) {
            this._punctual_variant_resolved = true;
            const options = this._options;
            if ( !options.rid_material && !options.is_unlit && !options.has_punctual ) {
                this._punctual_variant =
                    ModelMaterial.internVariant( stage.viewer.scene, { ...options, has_punctual: true } );
            }
        }
        return this._punctual_variant ?? this;
    }


    override setParameters( stage: RenderStage, primitive: Primitive ): void
    {
        if ( this._options.depth_only ) {
            this._setShadowCasterParameters( stage, primitive.transform, primitive.properties as PbrMaterial, null );
            return;
        }
        this._setDrawParameters( stage, primitive, undefined, undefined, GeoMath.isMirrored( primitive.transform ) );
        if ( this._options.has_skin ) {
            this._textures.set( "u_joint_matrices", undefined );
        }
        if ( this._options.morph_targets ) {
            this._textures.set( "u_morph_targets", undefined );
        }
        this._bindSamplers();
    }


    /**
     * uniform を設定し、sampler 名ごとのテクスチャを `_textures` へ書き込む (GL へのバインドはしない)。hook は値をバインドするフック
     *
     * mirrored は描画する変換が鏡像 (行列式が負) か。
     */
    private _setDrawParameters( stage: RenderStage, primitive: Primitive, hook: MaterialHook | undefined,
                                light_receive_mask: number | undefined, mirrored: boolean ): void
    {
        super.setParameters( stage, primitive );

        const scene_target = stage.getRenderTarget() === RenderStage.RenderTarget.SCENE;

        // u_obj_to_clip, u_obj_to_view (EntityMaterial helper)
        this.setObjToClip( stage, primitive );
        this.setObjToView( stage, primitive );
        // u_obj_to_gocs (PBR の GOCS 系計算用)
        this._send( U_OBJ_TO_GOCS, primitive.transform );
        if ( this._options.hook?.has_vertex_world ) {
            this._send( U_GOCS_TO_OBJ_LINEAR, gocsToObjLinear( primitive.transform ) );
        }
        // 表裏の判定 (frontFace) と同じ鏡像判定を使う。Renderable はパーツの transform の鏡像も含む
        this._send( U_WINDING_SIGN, mirrored ? -1 : 1 );

        // フックのユーザー uniform とテクスチャ (RID variant では頂点フックが読む)
        if ( hook ) this._setHookValues( hook );

        if ( !scene_target ) {
            return; // RID パス: position 系のみで終了
        }

        if ( this._options.has_punctual ) {
            // ライトリンク (punctual.glsl)。draw ごとに変わり、プログラムを共有する前の draw の値を残さないよう毎回送る
            this._send( U_PUNCTUAL_LIGHT_EXCLUDE, light_receive_mask === undefined ? 0 : ~light_receive_mask );
        }

        this._setMaterialParameters( stage, primitive.properties as PbrMaterial );
    }


    /** フックのユーザー uniform (フックのブロック) とテクスチャ */
    private _setHookValues( hook: MaterialHook ): void
    {
        for ( const [ name, texture ] of hook.bindValuesTo( this, this.glenv ) ) this._setTexture( name, texture?.handle );
    }


    /** 描画ごとの uniform を 1 本送る */
    private _send( uniform: UniformFormat, value: number | ArrayLike<number> ): void
    {
        this.sendUniform( ModelPipeline.DRAW_UNIFORMS, uniform, value );
    }


    /**
     * テクスチャを sampler 名で `_textures` へ書く
     *
     * {@link _bindSamplers} がユニット番号で記録する。
     */
    private _setTexture( sampler: string, texture: GpuTexture | null | undefined ): void
    {
        this._textures.set( sampler, texture ?? undefined );
    }


    /** テクスチャ参照のテクスチャ (無ければ白) と、その UV の組と UV 変換 */
    private _setTextureRef( sampler: string, uv: UvUniforms, ref: PbrMaterial.TextureRef | null | undefined ): void
    {
        this._setTexture( sampler, this._textureOf( ref ).handle );
        this._send( uv.set, ref?.tex_coord ?? 0 );
        this._send( uv.xform, ModelMaterial._buildUvXform( ref ) );
    }


    /** PbrMaterial の係数・テクスチャ・UV 変換と、それを読むステージの値 (半透明の α・コピーの有無) の uniform (SCENE パスのみ) */
    private _setMaterialParameters( stage: RenderStage, pbr: PbrMaterial ): void
    {
        this._setBaseParameters( stage, pbr );
        this._setBaseMapParameters( pbr );
        this._setSheenParameters( pbr );
        this._setIridescenceParameters( pbr );
        this._setAnisotropyParameters( pbr );
        this._setTransmissionParameters( stage, pbr );
        this._setClearcoatParameters( pbr );

        if ( this._options.alpha_mode === "MASK" ) {
            this._send( U_ALPHA_CUTOFF, pbr.alpha_cutoff );
        }
    }


    /** baseColor・金属度・粗さ・F0・emissive の係数を設定する */
    private _setBaseParameters( stage: RenderStage, pbr: PbrMaterial ): void
    {
        // baseColor。translucent 時は entity-side α をアルファだけに掛ける (エンティティのパスは
        // SRC_ALPHA で合成するので、色にも掛けると寄与が α の 2 乗になる)
        const translucent_alpha = stage.getTranslucentAlpha();
        const is_translucent_mode = stage.getTranslucentMode();
        const bcf = pbr.base_color;
        const bc  = ModelMaterial._tmp_base_color;
        // OPAQUE は仕様上 alpha を無視する
        const opaque = pbr.alpha_mode === PbrMaterial.AlphaMode.OPAQUE;
        const bca = opaque ? 1 : bcf[3];
        bc[0] = bcf[0]; bc[1] = bcf[1]; bc[2] = bcf[2];
        bc[3] = is_translucent_mode ? translucent_alpha * bca : bca;
        this._send( U_BASE_COLOR, bc );
        this._send( U_IGNORE_TEXTURE_ALPHA, opaque ? 1 : 0 );

        this._send( U_METALLIC,  pbr.metallic );
        this._send( U_ROUGHNESS, pbr.roughness );
        // KHR_materials_ior + KHR_materials_specular。F0 の min(…, 1) と specularWeight はテクスチャを掛けた後にシェーダで掛ける
        const ior = pbr.ior;
        const base_f0 = ( ( ior - 1.0 ) * ( ior - 1.0 ) ) / ( ( ior + 1.0 ) * ( ior + 1.0 ) );
        const scf = pbr.specular_color;
        const f0v = ModelMaterial._tmp_dielectric_f0_color;
        f0v[0] = base_f0 * scf[0];
        f0v[1] = base_f0 * scf[1];
        f0v[2] = base_f0 * scf[2];
        this._send( U_DIELECTRIC_F0_COLOR, f0v );
        this._send( U_SPECULAR_WEIGHT, pbr.specular );
        if ( this._options.has_specular_map ) {
            this._setTextureRef( "u_specular_texture", UV_SPECULAR, pbr.specular_texture );
        }
        if ( this._options.has_specular_color_map && !this._options.specular_color_from_specular_map ) {
            this._setTextureRef( "u_specular_color_texture", UV_SPECULAR_COLOR, pbr.specular_color_texture );
        }
        if ( this._options.has_diffuse_roughness ) {
            this._send( U_DIFFUSE_ROUGHNESS, pbr.diffuse_roughness );
            if ( this._options.has_diffuse_roughness_map && !this._options.diffuse_roughness_from_mr_map ) {
                this._setTextureRef( "u_diffuse_roughness_texture", UV_DIFFUSE_ROUGHNESS, pbr.diffuse_roughness_texture );
            }
        }
        // KHR_materials_emissive_strength: emissive 倍率 (HDR 用 1.0 を超える値も許可)
        const e_strength = pbr.emissive_strength;
        const ef = ModelMaterial._tmp_emissive;
        ef[0] = pbr.emissive[0] * e_strength;
        ef[1] = pbr.emissive[1] * e_strength;
        ef[2] = pbr.emissive[2] * e_strength;
        this._send( U_EMISSIVE_FACTOR, ef );
        this._send( U_EMISSIVE_EXPOSURE_WEIGHT, pbr.emissive_exposure_weight );
    }


    /** 基本 PBR のテクスチャ (baseColor / MR / normal / emissive / occlusion) を設定する */
    private _setBaseMapParameters( pbr: PbrMaterial ): void
    {
        // baseColor texture (なければ白)
        if ( this._options.has_texture ) {
            this._setTextureRef( "u_base_image", UV_BASE, pbr.base_color_texture );
        }
        if ( this._options.has_metallic_roughness_map ) {
            this._setTextureRef( "u_metallic_roughness_texture", UV_MR, pbr.metallic_roughness_texture );
        }
        if ( this._options.has_normal_map ) {
            const ntex = pbr.normal_texture;
            const scale = ntex?.scale ?? 1.0;
            const ns = ModelMaterial._tmp_normal_sc;
            ns[0] = scale; ns[1] = scale;
            this._send( U_NORMAL_SCALE, ns );
            this._setTextureRef( "u_normal_texture", UV_NORMAL, ntex );
        }
        if ( this._options.has_emissive_map ) {
            this._setTextureRef( "u_emissive_texture", UV_EMISSIVE, pbr.emissive_texture );
        }
        if ( this._options.has_occlusion_map ) {
            const otex = pbr.occlusion_texture;
            this._send( U_OCCLUSION_STRENGTH, otex?.strength ?? 1.0 );
            if ( !this._options.occlusion_from_mr_map ) {
                this._setTextureRef( "u_occlusion_texture", UV_OCCLUSION, otex );
            }
        }
    }


    /** KHR_materials_sheen を設定する */
    private _setSheenParameters( pbr: PbrMaterial ): void
    {
        const sheen = pbr.sheen;
        if ( this._options.has_sheen ) {
            const scv = ModelMaterial._tmp_sheen_color;
            const scarr = sheen?.color ?? [ 0, 0, 0 ];
            scv[0] = scarr[0]; scv[1] = scarr[1]; scv[2] = scarr[2];
            this._send( U_SHEEN_COLOR_FACTOR, scv );
            this._send( U_SHEEN_ROUGHNESS_FACTOR, sheen?.roughness ?? 0.0 );
            if ( this._options.has_sheen_color_map ) {
                this._setTextureRef( "u_sheen_color_texture", UV_SHEEN_COLOR, sheen?.color_texture );
            }
            if ( this._options.has_sheen_roughness_map && !this._options.sheen_roughness_from_color_map ) {
                this._setTextureRef( "u_sheen_roughness_texture", UV_SHEEN_ROUGHNESS, sheen?.roughness_texture );
            }
        }
    }


    /** この variant を組んだ options (MeshNode が描画順の判定に読む) @internal */
    get options(): Readonly<ModelMaterial.Option> { return this._options; }


    /**
     * 描く順の鍵 (Scene が不透明の群を並べる順)。{@link internVariant} のキャッシュの鍵と同じく PBR の品質と options から決まり、variant を作った順に依らない
     * @internal
     */
    get order_key(): string
    {
        if ( this._order_key === null ) {
            this._order_key = this._order_quality + ( this._options.rid_material ? "R" : "" ) + ModelMaterial.cacheKeyFor( this._options, this.glenv );
        }
        return this._order_key;
    }


    /** KHR_materials_transmission を設定する (コピーの無いフレームは透過を切る) */
    private _setTransmissionParameters( stage: RenderStage, pbr: PbrMaterial ): void
    {
        if ( !this._options.has_transmission ) return;
        this._send( U_TRANSMISSION, pbr.transmission );
        this._send( U_IOR, pbr.ior );
        this._send( U_TRANSMISSION_ENABLED, stage.has_scene_snapshot ? 1 : 0 );
        if ( this._options.has_transmission_map ) {
            this._setTextureRef( "u_transmission_texture", UV_TRANSMISSION, pbr.transmission_texture );
        }
        if ( this._options.has_dispersion ) {
            this._send( U_DISPERSION, pbr.dispersion );
        }
        if ( this._options.has_volume ) {
            const volume = pbr.volume;
            this._send( U_THICKNESS, volume?.thickness ?? 0.0 );
            this._send( U_ATTENUATION_COLOR, volume?.attenuation_color ?? ModelMaterial._white_color );
            // 0 を番兵にしてシェーダが吸収を飛ばす (GLSL ES 3.0 は Infinity の uniform を保証しない)
            const distance = volume?.attenuation_distance ?? Infinity;
            this._send( U_ATTENUATION_DISTANCE, Number.isFinite( distance ) ? distance : 0.0 );
            if ( this._options.has_volume_map ) {
                this._setTextureRef( "u_thickness_texture", UV_THICKNESS, volume?.thickness_texture );
            }
        }
    }


    /** KHR_materials_anisotropy を設定する */
    private _setAnisotropyParameters( pbr: PbrMaterial ): void
    {
        if ( !this._options.has_anisotropy ) return;
        const an = pbr.anisotropy;
        const rotation = ( an?.rotation ?? 0.0 ) * GeoMath.DEGREE;
        const v = ModelMaterial._tmp_anisotropy;
        v[0] = Math.cos( rotation );
        v[1] = Math.sin( rotation );
        v[2] = an?.strength ?? 0.0;
        this._send( U_ANISOTROPY, v );
        if ( this._options.has_anisotropy_map ) {
            this._setTextureRef( "u_anisotropy_texture", UV_ANISOTROPY, an?.texture );
        }
    }


    /** KHR_materials_iridescence を設定する */
    private _setIridescenceParameters( pbr: PbrMaterial ): void
    {
        const iridescence = pbr.iridescence;
        if ( this._options.has_iridescence ) {
            this._send( U_IRIDESCENCE_FACTOR,        iridescence?.factor ?? 0.0 );
            this._send( U_IRIDESCENCE_IOR,           iridescence?.ior ?? 1.3 );
            this._send( U_IRIDESCENCE_THICKNESS_MIN, iridescence?.thickness_minimum ?? 100.0 );
            this._send( U_IRIDESCENCE_THICKNESS_MAX, iridescence?.thickness_maximum ?? 400.0 );
            if ( this._options.has_iridescence_map ) {
                this._setTextureRef( "u_iridescence_texture", UV_IRIDESCENCE, iridescence?.texture );
            }
            if ( this._options.has_iridescence_thickness_map && !this._options.iridescence_thickness_from_iridescence_map ) {
                this._setTextureRef( "u_iridescence_thickness_texture", UV_IRIDESCENCE_THICKNESS, iridescence?.thickness_texture );
            }
        }
    }


    /** KHR_materials_clearcoat を設定する */
    private _setClearcoatParameters( pbr: PbrMaterial ): void
    {
        const clearcoat = pbr.clearcoat;
        if ( this._options.has_clearcoat ) {
            this._send( U_CLEARCOAT_FACTOR,           clearcoat?.factor ?? 0.0 );
            this._send( U_CLEARCOAT_ROUGHNESS_FACTOR, clearcoat?.roughness ?? 0.0 );
            if ( this._options.has_clearcoat_map ) {
                this._setTextureRef( "u_clearcoat_texture", UV_CLEARCOAT, clearcoat?.texture );
            }
            if ( this._options.has_clearcoat_roughness_map && !this._options.clearcoat_roughness_from_clearcoat_map ) {
                this._setTextureRef( "u_clearcoat_roughness_texture", UV_CLEARCOAT_ROUGHNESS, clearcoat?.roughness_texture );
            }
            if ( this._options.has_clearcoat_normal_map ) {
                const ntex = clearcoat?.normal_texture;
                const ccns = ntex?.scale ?? 1.0;
                const v2 = ModelMaterial._tmp_normal_sc;
                v2[0] = ccns; v2[1] = ccns;
                this._send( U_CLEARCOAT_NORMAL_SCALE, v2 );
                this._setTextureRef( "u_clearcoat_normal_texture", UV_CLEARCOAT_NORMAL, ntex );
            }
        }
    }


    /**
     * Renderable 1 draw 分のパラメータを設定
     *
     * {@link setParameters} と同じ値バインド経路を通すため、共有の Primitive 形
     * アダプタへ詰め替えて渡す (バインド処理の二重実装を避ける)。
     * フックの uniform・テクスチャは renderable.hook の値を結ぶ (同じソースのフックは variant を共有するが、値はノードごとに違う)。
     * シャドウ深度 variant ({@link depthOptionsFor}) は u_obj_to_clip を開いているカスケードの光源の行列から作る。
     *
     * @internal
     */
    bindDraw( stage: RenderStage, renderable: Renderable ): void
    {
        if ( this._options.depth_only ) {
            this._setShadowCasterParameters( stage, renderable.world_matrix, renderable.material, renderable );
            return;
        }
        const adapter = ModelMaterial._renderable_adapter;
        adapter.transform      = renderable.world_matrix;
        adapter.properties     = renderable.material;
        adapter.rid            = renderable.rid;
        this._setDrawParameters( stage, adapter, this._options.hook ? renderable.hook : undefined, renderable.light_receive_mask,
                                 renderable.mirrored );

        if ( this._options.has_skin ) {
            this._setTexture( "u_joint_matrices", renderable.skin?.gpu_texture );
        }
        if ( this._options.morph_targets ) {
            const morph = renderable.morph;
            this._setTexture( "u_morph_targets", morph?.gpu_texture );
            if ( morph && renderable.morph_weights ) {
                const weights = ModelMaterial._tmp_morph_weights;
                weights.fill( 0 );
                weights.set( renderable.morph_weights );
                this._send( U_MORPH_WEIGHTS, weights );
                this._send( U_MORPH_WIDTH, morph.width );
                this._send( U_MORPH_ROWS, morph.rows_per_target );
            }
        }
        this._bindSamplers();
        if ( this._options.has_instancing ) {
            this.setInstancePre( renderable.instance_pre );
        }
        else if ( this._options.hook?.reads_lod ) {
            this._setLodUniforms( renderable );
        }
    }


    /**
     * シャドウ深度 variant ({@link depthOptionsFor}) の 1 draw 分のパラメータを設定 ({@link setParameters}・{@link bindDraw})
     *
     * u_obj_to_clip は開いているカスケードの光源の行列 (`stage.shadow_light_view_proj`) × `obj_to_gocs`。アルファカットアウト (alphaMode MASK) の α の入力も送る。
     * Renderable を描くときは、インスタンス行列の事前変換、ジョイント行列テクスチャ、頂点フックの uniform・テクスチャ (renderable.hook の値)・LOD の入力と、
     * フックが `materialVertexWorld` を持つときは u_obj_to_gocs と u_gocs_to_obj_linear をメインカラーパスと同じ値でバインドする。
     *
     * @param stage       - 影のパスを開いているステージ
     * @param obj_to_gocs - 描くものの変換 (ModelEntity のプリミティブの transform、Renderable の world_matrix)
     * @param pbr         - マテリアルの値
     * @param renderable  - シーングラフの Renderable を描くときはそれ。ModelEntity のプリミティブは null
     */
    private _setShadowCasterParameters( stage: RenderStage, obj_to_gocs: Matrix, pbr: PbrMaterial, renderable: Renderable | null ): void
    {
        const options = this._options;
        this._send( U_OBJ_TO_CLIP, GeoMath.mul_AA( stage.shadow_light_view_proj as Matrix, obj_to_gocs, ModelMaterial._tmp_obj_to_clip ) );
        if ( renderable ) {
            const hook = options.hook ? renderable.hook : undefined;
            if ( hook ) this._setHookValues( hook );
            if ( options.hook?.has_vertex_world ) {
                this._send( U_OBJ_TO_GOCS, obj_to_gocs );
                this._send( U_GOCS_TO_OBJ_LINEAR, gocsToObjLinear( obj_to_gocs ) );
            }
            if ( options.has_skin ) {
                this._setTexture( "u_joint_matrices", renderable.skin?.gpu_texture );
            }
        }
        if ( options.alpha_mode === "MASK" ) {
            this._setCutoutParameters( pbr );
        }
        if ( this._samplers.length > 0 ) {
            this._bindSamplers();
        }
        if ( renderable ) {
            if ( options.has_instancing ) {
                this.setInstancePre( renderable.instance_pre );
            }
            else if ( options.hook?.reads_lod ) {
                this._setLodUniforms( renderable );
            }
        }
    }


    /** アルファカットアウトの深度 variant の α の入力 (model.frag の base color と同じ値) */
    private _setCutoutParameters( pbr: PbrMaterial ): void
    {
        const bc = pbr.base_color;
        const dst = ModelMaterial._tmp_base_color;
        dst[0] = bc[0]; dst[1] = bc[1]; dst[2] = bc[2]; dst[3] = bc[3];
        this._send( U_BASE_COLOR, dst );
        this._send( U_ALPHA_CUTOFF, pbr.alpha_cutoff );
        if ( this._options.has_texture ) {
            this._setTextureRef( "u_base_image", UV_BASE, pbr.base_color_texture );
        }
    }


    /** インスタンス描画でない variant のフックの LOD の入力 (MaterialHook の「LOD の入力」) */
    private _setLodUniforms( renderable: Renderable ): void
    {
        const rho = renderable.screen_error;
        this._send( U_SCREEN_ERROR, ( rho !== rho ) ? 0 : Math.min( rho, FLOAT_MAX ) );
        this._send( U_LOD_BLEND, renderable.lod_blend ?? 0 );
        this._send( U_LEVEL, renderable.lod_level ?? 0 );
        this._send( U_FADE, renderable.lod_fade ?? 0 );
    }


    /**
     * sampler の並びのテクスチャをバインドする
     *
     * 共有テクスチャ以外をユニット番号で記録する。バインドしなかったユニットはエンコーダがレイアウトのフォールバックで埋める。
     */
    private _bindSamplers(): void
    {
        const samplers = this._samplers;
        for ( let i = 0; i < samplers.length; ++i ) {
            if ( this._frame_units[i] ) continue;
            const texture = this._textures.get( samplers[i] );
            if ( texture !== undefined ) this.bindGpuTexture( this._units[i], texture );
        }
    }


    /**
     * インスタンシング variant の u_instance_pre を設定 (undefined は単位行列)
     *
     * @internal
     */
    setInstancePre( pre: Matrix | undefined ): void
    {
        this._send( U_INSTANCE_PRE, pre ?? IDENTITY_INSTANCE_PRE );
    }



    /**
     * skinning variant のジョイント数上限を実行時導出する
     *
     * ジョイント行列は RGBA32F テクスチャの 1 行 = 1 ジョイントで渡すため、
     * 上限はテクスチャの高さの上限 ({@link Device.Limits.max_texture_dimension_2d}。WebGL2 では 2048 以上) になる。
     *
     * @internal
     */
    static maxSkinJoints( glenv: GLEnv ): number
    {
        return glenv.device.limits.max_texture_dimension_2d;
    }


    /**
     * 頂点属性の有無と PbrMaterial の値から shader variant のオプションを構築する。
     * pbr_quality に応じて拡張機能を抑止する (sampler 数と負荷を抑えたい GPU 向け)。
     *
     * - off / essential: clearcoat / sheen / iridescence / anisotropy / transmission / diffuse roughness と specular のテクスチャを抑止
     * - standard:        iridescence / anisotropy / transmission を抑止
     * - full:            すべて有効
     *
     * @internal
     */
    static optionsFor( attrs:        ModelMaterial.AttributePresence,
                       pbr_material: PbrMaterial,
                       pbr_quality:  Scene.PbrQuality = "full" ): ModelMaterial.Option
    {
        const mat = pbr_material;
        const cc  = mat.clearcoat;
        const sh  = mat.sheen;
        const ir  = mat.iridescence;
        const an  = mat.anisotropy;

        // 機能 tier 別の許可フラグ
        const allow_clearcoat   = ( pbr_quality === "standard" || pbr_quality === "full" );
        const allow_sheen       = ( pbr_quality === "standard" || pbr_quality === "full" );
        const allow_iridescence = ( pbr_quality === "full" );
        const allow_anisotropy  = ( pbr_quality === "full" );
        const allow_transmission = ( pbr_quality === "full" );
        const allow_specular_maps = ( pbr_quality === "standard" || pbr_quality === "full" );
        const allow_diffuse_roughness = ( pbr_quality === "standard" || pbr_quality === "full" );

        // メッシュが TEXCOORD_1 属性を持ち、かついずれかの texture が texCoord=1 を要求する場合のみ
        // 有効化 (preamble に HAS_TEXCOORD_1 を入れて vert/frag の v_texcoord1 経路を有効化)
        const has_tc1_attr = !!attrs['TEXCOORD_1'];
        const any_uses_tc1 = ModelMaterial.textureRefsOf( mat ).some( t => t.tex_coord === 1 );

        // clearcoat / sheen / iridescence のサブオブジェクトは「層が有効な値」の
        // ときだけ生成される (_createPbrMaterial) ので、存在 = 有効
        const has_clearcoat   = allow_clearcoat && !!cc;
        const has_sheen       = allow_sheen && !!sh;
        const has_iridescence = allow_iridescence && !!ir;
        // 接線系は法線が要る
        const has_anisotropy  = allow_anisotropy && !!an && !!attrs['NORMAL'];
        // BLEND は半透明として描くので透過は使わない (仕様も OPAQUE を推奨)
        const has_transmission = allow_transmission && mat.transmission > 0 && mat.alpha_mode !== PbrMaterial.AlphaMode.BLEND && !mat.unlit;
        const has_volume = has_transmission && !!mat.volume && mat.volume.thickness > 0;
        const has_dispersion = has_volume && mat.dispersion > 0;
        const has_specular_map       = allow_specular_maps && !!mat.specular_texture;
        const has_specular_color_map = allow_specular_maps && !!mat.specular_color_texture;
        // 粗さ 0 は Lambert そのもの (仕様) なので EON のコードを入れない
        const has_diffuse_roughness     = allow_diffuse_roughness && mat.diffuse_roughness > 0;
        const has_diffuse_roughness_map = has_diffuse_roughness && !!mat.diffuse_roughness_texture;

        return {
            is_unlit:                  mat.unlit,
            has_texture:               !!mat.base_color_texture,
            has_normal:                !!attrs['NORMAL'],
            has_tangent:               !!attrs['TANGENT'],
            has_normal_map:            !!mat.normal_texture,
            has_metallic_roughness_map: !!mat.metallic_roughness_texture,
            has_emissive_map:          !!mat.emissive_texture,
            has_occlusion_map:         !!mat.occlusion_texture,
            has_vertex_color:          !!attrs['COLOR_0'],
            has_texcoord_1:            has_tc1_attr && any_uses_tc1,
            has_specular_map:          has_specular_map,
            has_specular_color_map:    has_specular_color_map,
            has_diffuse_roughness:     has_diffuse_roughness,
            has_diffuse_roughness_map: has_diffuse_roughness_map,
            diffuse_roughness_from_mr_map: has_diffuse_roughness_map && !!mat.metallic_roughness_texture
                                           && sameTextureRef( mat.diffuse_roughness_texture, mat.metallic_roughness_texture ),
            occlusion_from_mr_map:     sameTextureRef( mat.occlusion_texture, mat.metallic_roughness_texture ),
            specular_color_from_specular_map: has_specular_map && has_specular_color_map
                                              && sameTextureRef( mat.specular_color_texture, mat.specular_texture ),
            clearcoat_roughness_from_clearcoat_map: has_clearcoat && sameTextureRef( cc?.roughness_texture, cc?.texture ),
            sheen_roughness_from_color_map:         has_sheen && sameTextureRef( sh?.roughness_texture, sh?.color_texture ),
            iridescence_thickness_from_iridescence_map: has_iridescence && sameTextureRef( ir?.thickness_texture, ir?.texture ),
            has_clearcoat:             has_clearcoat,
            has_clearcoat_map:         has_clearcoat && !!cc?.texture,
            has_clearcoat_roughness_map: has_clearcoat && !!cc?.roughness_texture,
            has_clearcoat_normal_map:  has_clearcoat && !!cc?.normal_texture,
            has_sheen:                 has_sheen,
            has_sheen_color_map:       has_sheen && !!sh?.color_texture,
            has_sheen_roughness_map:   has_sheen && !!sh?.roughness_texture,
            has_iridescence:           has_iridescence,
            has_iridescence_map:       has_iridescence && !!ir?.texture,
            has_iridescence_thickness_map: has_iridescence && !!ir?.thickness_texture,
            has_anisotropy:            has_anisotropy,
            has_anisotropy_map:        has_anisotropy && !!an?.texture,
            has_transmission:          has_transmission,
            has_transmission_map:      has_transmission && !!mat.transmission_texture,
            has_volume:                has_volume,
            has_volume_map:            has_volume && !!mat.volume?.thickness_texture,
            has_dispersion:            has_dispersion,
            double_sided:              mat.double_sided,
            alpha_mode:                mat.alpha_mode,
        };
    }


    /**
     * material が参照するテクスチャ
     * @internal
     */
    static textureRefsOf( mat: PbrMaterial ): PbrMaterial.TextureRef[]
    {
        const cc = mat.clearcoat;
        const sh = mat.sheen;
        const ir = mat.iridescence;
        const an = mat.anisotropy;
        const refs = [
            mat.base_color_texture,
            mat.metallic_roughness_texture,
            mat.normal_texture,
            mat.emissive_texture,
            mat.occlusion_texture,
            mat.specular_texture,
            mat.specular_color_texture,
            mat.diffuse_roughness_texture,
            cc?.texture,
            cc?.roughness_texture,
            cc?.normal_texture,
            sh?.color_texture,
            sh?.roughness_texture,
            ir?.texture,
            ir?.thickness_texture,
            an?.texture,
            mat.transmission_texture,
            mat.volume?.thickness_texture,
        ];
        return refs.filter( ( t ): t is PbrMaterial.TextureRef => !!t );
    }


    /**
     * ModelMaterial.Option をキャッシュキー文字列に変換 (短く)。
     * atmosphere_lighting_mode を含む — runtime で setQualityPreset を切り替えると
     * AUTO の解決先 (PHYSICAL/SIMPLE/OFF) が変わるため、それぞれ別 variant を持つ必要がある。
     *
     * @param glenv  フックの番号 ({@link MaterialHook.hashFor}) を引く WebGL 環境
     * @internal
     */
    static cacheKeyFor( o: ModelMaterial.Option, glenv: GLEnv ): string
    {
        const flag = ( b?: boolean ) => b ? "1" : "0";
        const alpha = o.alpha_mode === "MASK" ? "M" : o.alpha_mode === "BLEND" ? "B" : "O";
        const mode  = (
            o.atmosphere_lighting_mode === "physical" ? "P" :
            o.atmosphere_lighting_mode === "simple"   ? "S" :
            o.atmosphere_lighting_mode === "off"      ? "X" :
            "A"  // auto / undefined
        );
        return [
            o.is_unlit ? "u" : "",
            "n", flag( o.has_normal ),
            "t", flag( o.has_tangent ),
            "T", flag( o.has_texture ),
            "M", flag( o.has_metallic_roughness_map ),
            "N", flag( o.has_normal_map ),
            "E", flag( o.has_emissive_map ),
            "O", flag( o.has_occlusion_map ),
            "C", flag( o.has_vertex_color ),
            "U", flag( o.has_texcoord_1 ),
            "X", flag( o.has_clearcoat ),
            "x", flag( o.has_clearcoat_map ),
            "y", flag( o.has_clearcoat_roughness_map ),
            "z", flag( o.has_clearcoat_normal_map ),
            "S", flag( o.has_sheen ),
            "s", flag( o.has_sheen_color_map ),
            "r", flag( o.has_sheen_roughness_map ),
            "I", flag( o.has_iridescence ),
            "i", flag( o.has_iridescence_map ),
            "j", flag( o.has_iridescence_thickness_map ),
            "P", flag( o.has_punctual ),
            "K", flag( o.has_skin ),
            "d", flag( o.double_sided ),
            "a", alpha,
            "m", mode,
            // インスタンシング無し・specular マップ無し・フック無し・機能を落としていない variant は、キーに何も足さない (空文字)
            o.has_instancing ? "I" : "",
            o.has_specular_map ? "W" : "",
            o.has_specular_color_map ? "w" : "",
            o.has_anisotropy ? "Y" : "",
            o.has_anisotropy_map ? "k" : "",
            o.has_transmission ? "p" : "",
            o.has_transmission_map ? "q" : "",
            o.has_volume ? "o" : "",
            o.has_volume_map ? "g" : "",
            o.has_dispersion ? "c" : "",
            o.has_diffuse_roughness ? "D" : "",
            o.has_diffuse_roughness_map ? "e" : "",
            o.diffuse_roughness_from_mr_map ? "B" : "",
            o.occlusion_from_mr_map ? "Q" : "",
            o.morph_targets ? "h" + o.morph_targets + ( o.morph_normals ? "f" : "" ) + ( o.morph_tangents ? "v" : "" ) : "",
            o.flat_normal ? "l" : "",
            o.no_texcoord ? "b" : "",
            o.specular_color_from_specular_map ? "F" : "",
            o.clearcoat_roughness_from_clearcoat_map ? "R" : "",
            o.sheen_roughness_from_color_map ? "L" : "",
            o.iridescence_thickness_from_iridescence_map ? "G" : "",
            o.hook ? ( o.hook_vertex_only ? "V" : "H" ) + o.hook.hashFor( glenv ) : "",
            ModelPipeline.instanceBindingKey( o ),
            o.shadow_stub ? "Z" : "",
            o.no_moon_sky_view ? "J" : "",
        ].join( "" );
    }


    /**
     * viewer の大気ライティング全体デフォルト (INHERIT の解決先)
     * @internal
     */
    static defaultLightingMode( scene: Scene ): AtmosphereLightingMode
    {
        return scene.viewer.atmosphere?.default_lighting_mode ?? AtmosphereLightingMode.AUTO;
    }


    /**
     * variant を Scene 単位でキャッシュして取得
     *
     * ModelEntity と木 (MeshNode) の両経路が同じキーを使い、同一 variant は
     * 同一インスタンスを共有する。宣言した sampler 数がデバイスの上限を
     * 超える variant は `_degradeOnce` の順で機能を落とし、落とした後の options を
     * キーにする。
     * 機能を落としたことは target (無ければシーン全体) のログにする。
     *
     * @param target  この variant で描くノード
     * @internal
     */
    static internVariant( scene: Scene, options: ModelMaterial.Option, target?: Node ): ModelMaterial
    {
        const glenv = scene.glenv;
        // INHERIT は viewer の全体デフォルトへ置き換え、キーと preamble に反映する
        const mode = options.atmosphere_lighting_mode ?? AtmosphereLightingMode.INHERIT;
        if ( mode === AtmosphereLightingMode.INHERIT ) {
            options = { ...options, atmosphere_lighting_mode: ModelMaterial.defaultLightingMode( scene ) };
        }
        // sampler 予算のために機能を落としたログは、variant を作ったときだけ出す。同じ variant を使うノードの数だけ出さない
        const degraded: [ string, string ][] = [];
        const opts = ModelMaterial._fitSamplerBudget( glenv, options, degraded );
        const quality = scene.pbr_quality.charAt( 0 );
        const key = "_ModelEntity_model_material_" + quality + ModelMaterial.cacheKeyFor( opts, glenv );
        let is_new = false;
        const material = scene.resource_cache.internProgram( key, () => {
            is_new = true;
            const created = new ModelMaterial( glenv, opts );
            created._order_quality = quality;
            return created;
        } );
        if ( is_new ) {
            for ( const [ what, reason ] of degraded ) {
                ModelMaterial._logDegraded( scene, target, what, reason );
            }
        }
        return material;
    }


    /**
     * variant が宣言する sampler の名前の並び。テクスチャユニット番号は `RenderPipeline.textureUnits` が決める。
     *
     * シェーダ前文の `#define` と同じ options から作るので、シェーダの `uniform sampler*` と食い違わない。
     * 順序は variant ごとに不変: マテリアル固有 → フック → 共有 (シャドウ・グリッド・環境・大気) → ジョイント行列。
     *
     * @internal
     */
    static samplerListFor( options: ModelMaterial.Option ): string[]
    {
        return ModelPipeline.samplerEntries( options ).map( e => e.name );
    }


    /**
     * variant が使うテクスチャとサンプラの数 (ステージごと)
     *
     * 整数テクスチャとジョイント行列・モーフの差分は textureLoad で読むので、サンプラに数えない ({@link ModelPipeline.needsSampler})。
     *
     * @internal
     */
    static textureUsageFor( options: ModelMaterial.Option ): Device.TextureUsage
    {
        const entries = ModelPipeline.samplerEntries( options );
        const count = ( stage: number, sampler: boolean ) =>
            entries.filter( e => ( e.stages & stage ) !== 0 && ( !sampler || ModelPipeline.needsSampler( options, e.name ) ) ).length;
        return {
            vertex_textures:   count( ModelPipeline.STAGE_VERTEX, false ),
            fragment_textures: count( ModelPipeline.STAGE_FRAGMENT, false ),
            vertex_samplers:   count( ModelPipeline.STAGE_VERTEX, true ),
            fragment_samplers: count( ModelPipeline.STAGE_FRAGMENT, true ),
        };
    }


    /**
     * テクスチャとサンプラの数がデバイスの上限 ({@link Device.textureBudgetExcess}) に収まるまで、options の機能を縮退させる
     *
     * 機能を落とす順は `_degradeOnce` を参照。すべて落としても収まらなければ、宣言リストを添えて例外をスローする。
     *
     * @param degraded  落とした [種類, 理由] を追加する先
     */
    private static _fitSamplerBudget( glenv: GLEnv, options: ModelMaterial.Option, degraded: [ string, string ][] ): ModelMaterial.Option
    {
        const device = glenv.device;
        let opts = options;
        for ( ;; ) {
            const excess = device.textureBudgetExcess( ModelMaterial.textureUsageFor( opts ) );
            if ( excess === null ) {
                return opts;
            }
            const over = `${excess.used} ${excess.stage} ${excess.kind} exceed the limit ${excess.limit}`;
            const next = ModelMaterial._degradeOnce( opts );
            if ( !next ) {
                const names = ModelMaterial.samplerListFor( opts ).join( ", " );
                throw new Error( `ModelMaterial: ${over} even after dropping every optional sampler `
                                 + `(variant ${ModelMaterial.cacheKeyFor( opts, glenv )}; samplers: ${names})` );
            }
            degraded.push( [ next[0], over ] );
            opts = next[1];
        }
    }


    /**
     * options の機能を 1 段だけ落とす (これ以上落とせなければ null)
     *
     * 順序: (1) フックのテクスチャ (fragment フックごと外し、vertex フックは残す)
     * → (2) 拡張マップ (anisotropy → transmission → thickness → iridescence → sheen → clearcoat → diffuse roughness → specular。係数は残す)
     * → (3) 影受光 → (4) ランプ。ベース PBR マップ・IBL・大気 LUT は落とさない。
     *
     * @return [落とした種類, 落とした後の options]
     */
    private static _degradeOnce( options: ModelMaterial.Option ): [ string, ModelMaterial.Option ] | null
    {
        const o = options;
        // 月光の散乱は夜空の映り込みの明るさだけなので、どのマテリアル機能よりも先に外す
        if ( !o.no_moon_sky_view && ModelPipeline.samplerEntries( o ).some( e => e.name === "u_moon_sky_view_lut" ) ) {
            return [ "moon sky view", { ...o, no_moon_sky_view: true } ];
        }
        const hook = o.hook;
        if ( hook && ModelPipeline.usesFragmentHook( o ) && hook.texture_count > 0 ) {
            return [ "hook textures", hook.has_vertex ? { ...o, hook_vertex_only: true } : { ...o, hook: undefined } ];
        }
        if ( o.has_anisotropy && o.has_anisotropy_map ) {
            return [ "anisotropy map", { ...o, has_anisotropy_map: false } ];
        }
        if ( o.has_transmission && o.has_transmission_map ) {
            return [ "transmission map", { ...o, has_transmission_map: false } ];
        }
        if ( o.has_volume && o.has_volume_map ) {
            return [ "thickness map", { ...o, has_volume_map: false } ];
        }
        if ( o.has_iridescence && ( o.has_iridescence_map || o.has_iridescence_thickness_map ) ) {
            return [ "iridescence maps", { ...o, has_iridescence_map: false, has_iridescence_thickness_map: false,
                                           iridescence_thickness_from_iridescence_map: false } ];
        }
        if ( o.has_sheen && ( o.has_sheen_color_map || o.has_sheen_roughness_map ) ) {
            return [ "sheen maps", { ...o, has_sheen_color_map: false, has_sheen_roughness_map: false,
                                     sheen_roughness_from_color_map: false } ];
        }
        if ( o.has_clearcoat && ( o.has_clearcoat_map || o.has_clearcoat_roughness_map || o.has_clearcoat_normal_map ) ) {
            return [ "clearcoat maps", { ...o, has_clearcoat_map: false, has_clearcoat_roughness_map: false,
                                         has_clearcoat_normal_map: false, clearcoat_roughness_from_clearcoat_map: false } ];
        }
        if ( o.has_diffuse_roughness && o.has_diffuse_roughness_map && !o.diffuse_roughness_from_mr_map ) {
            return [ "diffuse roughness map", { ...o, has_diffuse_roughness_map: false } ];
        }
        if ( o.has_specular_map || o.has_specular_color_map ) {
            return [ "specular maps", { ...o, has_specular_map: false, has_specular_color_map: false,
                                        specular_color_from_specular_map: false } ];
        }
        if ( !o.shadow_stub ) {
            return [ "shadow receiving", { ...o, shadow_stub: true } ];
        }
        if ( o.has_punctual ) {
            return [ "punctual lights", { ...o, has_punctual: false } ];
        }
        return null;
    }


    private static _logDegraded( scene: Scene, target: Node | undefined, what: string, reason: string ): void
    {
        const where = target !== undefined ? "node '" + target.name + "': " : "";
        scene.log( new MaprayError( LogCode.EXCEEDED_LIMIT,
            where + "ModelMaterial dropped " + what + " to fit the sampler budget (" + reason + ")", { feature: what, target } ) );
    }


    /**
     * メインカラーパスの variant の options から、同じ構成でピックの RID を描く variant の options を作る
     *
     * スキン・インスタンシング・TEXCOORD_0 の有無と、頂点フック (とその法線の有無・インスタンス属性のレイアウト) だけを引き継ぐ
     * (シャドウ深度の {@link depthOptionsFor} と同じ。スキンとインスタンシングは両方を引き継ぐ)。
     *
     * @internal
     */
    static ridOptionsFor( main: Readonly<ModelMaterial.Option> ): ModelMaterial.Option
    {
        const options: ModelMaterial.Option = { rid_material: true, ...ModelMaterial._meshInputsOf( main ) };
        if ( main.has_skin ) {
            options.has_skin = true;
        }
        if ( main.has_instancing ) {
            options.has_instancing = true;
        }
        return ModelMaterial._inheritVertexHook( main, options );
    }


    /**
     * RID (ピック) パス用 variant を Scene 単位でキャッシュして取得 ({@link ridOptionsFor} でメインカラーパスの variant の options から作る)
     *
     * RID パスは位置だけを描く。スキンはジョイント行列で、インスタンシングはインスタンス属性で頂点を配置し、
     * 頂点フックはその変位 (法線の有無もメインカラーパスと同じ) を共有する。
     * instance_layout はフックが参照するインスタンス属性のレイアウトで、variant キーに入る。
     *
     * @param main  メインカラーパスの variant の options (省略時はスキン・インスタンシング・フックの無い RID variant)
     *
     * @internal
     */
    static internRidVariant( scene: Scene, main: Readonly<ModelMaterial.Option> = {} ): ModelMaterial
    {
        const options = ModelMaterial.ridOptionsFor( main );
        const key = "_ModelEntity_model_material_rid_" + ModelMaterial._reducedKeyFor( options, scene.glenv );
        return scene.resource_cache.internProgram( key, () => new ModelMaterial( scene.glenv, options ) );
    }


    /**
     * メインカラーパスの variant の options から、同じ構成でシャドウ深度を描画する variant の options を作る
     *
     * スキン・インスタンシング・TEXCOORD_0 の有無と、頂点フック (とその法線の有無・インスタンス属性のレイアウト) と、
     * alphaMode MASK のアルファカットアウト (baseColorTexture と TEXCOORD_1 の有無) だけを引き継ぐ。
     * スキンがあればインスタンシングは引き継がない (depth_only の仕様)。
     * fragment だけのフックは深度に影響しないので引き継がない。
     *
     * @param main   主描画の variant の options
     * @param shape  false のときスキン・インスタンシング・頂点フックを引き継がない (ModelEntity の経路。bind pose の形で描く)
     *
     * @internal
     */
    static depthOptionsFor( main: Readonly<ModelMaterial.Option>, shape: boolean = true ): ModelMaterial.Option
    {
        const options: ModelMaterial.Option = { depth_only: true, ...ModelMaterial._meshInputsOf( main ) };
        if ( main.alpha_mode === "MASK" ) {
            options.alpha_mode = "MASK";
            if ( main.has_texture ) options.has_texture = true;
            if ( main.has_texcoord_1 ) options.has_texcoord_1 = true;
        }
        if ( !shape ) {
            return options;
        }
        if ( main.has_skin ) {
            options.has_skin = true;
        }
        else if ( main.has_instancing ) {
            options.has_instancing = true;
        }
        return ModelMaterial._inheritVertexHook( main, options );
    }


    /**
     * RID と影の深度のバリアントのキー ({@link ridOptionsFor}・{@link depthOptionsFor} が引き継ぐものから作る)
     *
     * TEXCOORD_0 の有無はメッシュに求める頂点属性を変える ({@link ModelPipeline.meshAttributesOf}) ので、キーに入れる。
     */
    private static _reducedKeyFor( options: Readonly<ModelMaterial.Option>, glenv: GLEnv ): string
    {
        const hook = options.hook;
        const cutout = options.alpha_mode === "MASK";
        return ( options.has_skin ? "K" : "" ) + ( options.has_instancing ? "I" : "" )
             + ( cutout ? "M" + ( options.has_texture ? "T" : "" ) + ( options.has_texcoord_1 ? "U" : "" ) : "" )
             + ( options.no_texcoord ? "b" : "" )
             + ( hook ? "n" + ( options.flat_normal ? "f" : options.has_normal ? "1" : "0" ) + "H" + hook.hashFor( glenv ) + ModelPipeline.instanceBindingKey( options ) : "" );
    }


    /** RID と影の深度のバリアントが引き継ぐ、メッシュの頂点属性の有無 (TEXCOORD_0)。メッシュに求める頂点属性が変わる */
    private static _meshInputsOf( main: Readonly<ModelMaterial.Option> ): ModelMaterial.Option
    {
        return main.no_texcoord ? { no_texcoord: true } : {};
    }


    /** 頂点フックと、その法線の有無・インスタンス属性のレイアウトを `options` へ引き継ぐ ({@link ridOptionsFor}・{@link depthOptionsFor}) */
    private static _inheritVertexHook( main: Readonly<ModelMaterial.Option>, options: ModelMaterial.Option ): ModelMaterial.Option
    {
        const hook = main.hook;
        if ( hook?.has_vertex ) {
            options.hook = hook;
            options.has_normal = main.has_normal !== false || main.flat_normal === true;
            options.flat_normal = main.flat_normal;
            if ( options.has_instancing ) {
                options.instance_layout = main.instance_layout;
            }
        }
        return options;
    }


    /**
     * シャドウ深度 variant を cache で intern する ({@link depthOptionsFor} の options、キーの作り方は {@link internRidVariant} と同じ)
     *
     * cache の値の破棄は所有者が行う。
     *
     * @internal
     */
    static internDepthVariant( cache: Map<string, ModelMaterial>, glenv: GLEnv, options: ModelMaterial.Option ): ModelMaterial
    {
        const key = ModelMaterial._reducedKeyFor( options, glenv );
        let material = cache.get( key );
        if ( material === undefined ) {
            material = new ModelMaterial( glenv, options );
            cache.set( key, material );
        }
        return material;
    }


    /**
     * キャッシュ済み variant の has_punctual 版を先行コンパイルする
     *
     * Scene に最初のライトが接続された時点で呼ばれ、描画フレームでの
     * 一斉初回コンパイルを避ける。unlit と RID は受光しないので対象外。
     *
     * @internal
     */
    static precompilePunctualVariants( scene: Scene ): void
    {
        // intern が同じ Map に追加するため、走査してから生成する
        const variants: ModelMaterial[] = [];
        scene.resource_cache.forEachProgram( program => {
            if ( program instanceof ModelMaterial ) {
                variants.push( program );
            }
        } );
        for ( const material of variants ) {
            const options = material._options;
            if ( options.rid_material || options.depth_only || options.is_unlit || options.has_punctual ) continue;
            ModelMaterial.internVariant( scene, { ...options, has_punctual: true } );
        }
    }


    // bindDraw 用の共有アダプタ (毎 draw の割当を避ける)
    private static readonly _renderable_adapter = new Primitive( null as unknown as GLEnv, null, null, null );



    /**
     * テクスチャ参照が指すテクスチャ (参照が無ければ白)
     *
     * PbrMaterial は Texture のインスタンスでない参照を受け付けないので、ここでは型を戻すだけでよい。
     */
    private _textureOf( ref: Readonly<PbrMaterial.TextureRef> | null | undefined ): Texture
    {
        return ( ref?.texture as Texture | undefined ) ?? this._white_texture;
    }


    /**
     * KHR_texture_transform 相当の offset/rotation/scale から mat3 (column-major) を構築。
     * 未指定 (ti が null や transform 無し) の場合は identity を返す。
     *
     * glTF spec: `transform = T(offset) * R(rotation) * S(scale)`
     * 適用: `uv_out = (transform * vec3(uv, 1)).xy`
     */
    private static _buildUvXform( ti: PbrMaterial.TextureRef | null | undefined ): Float32Array
    {
        const out = ModelMaterial._tmp_uv_xform;
        const tt = ti?.transform;
        if ( !tt ) {
            // identity (column-major)
            out[0] = 1; out[1] = 0; out[2] = 0;
            out[3] = 0; out[4] = 1; out[5] = 0;
            out[6] = 0; out[7] = 0; out[8] = 1;
            return out;
        }
        const ox = tt.offset?.[0] ?? 0;
        const oy = tt.offset?.[1] ?? 0;
        const r  = ( tt.rotation ?? 0 ) * GeoMath.DEGREE;
        const sx = tt.scale?.[0] ?? 1;
        const sy = tt.scale?.[1] ?? 1;
        const c = Math.cos( r );
        const s = Math.sin( r );
        // column-major: [c0.x c0.y c0.z  c1.x c1.y c1.z  c2.x c2.y c2.z]
        out[0] = sx * c;  out[1] = -sx * s; out[2] = 0;
        out[3] = sy * s;  out[4] = sy * c;  out[5] = 0;
        out[6] = ox;      out[7] = oy;      out[8] = 1;
        return out;
    }


}


namespace ModelMaterial {


/**
 * ModelMaterial の shader variant を決定するオプション
 *
 * `ModelContainer` が glTF primitive の属性 / material の内容から構築し、
 * 同一 variant の material インスタンスは Scene 単位でキャッシュされる。
 */
export interface Option {
    /** RID (ピック) パス用の最小 shader を生成する */
    rid_material?: boolean;

    /**
     * CSM シャドウキャスタ深度パス用 material (メインカラーパスの variant の options から Viewer が生成する)。
     * true のとき color 出力なしのシェーダ (u_obj_to_clip で配置) で構築する。
     * `has_skin` (skinned キャスタ深度)・`has_instancing` (instanced キャスタ深度)・頂点フックを持つ `hook`
     * (と、そのとき法線の有無・インスタンス属性のレイアウト)・`alpha_mode` が MASK のときのアルファカットアウト (と `has_texture`・`has_texcoord_1`)
     * 以外のオプションはすべて無視される。`has_skin` と `has_instancing` を
     * 両方指定したときは `has_skin` が優先される (skinned かつ instanced のキャスタは非対応)。
     * 頂点フックがあれば model.vert でフックを実行し、無ければ最小シェーダで描画する。
     */
    depth_only?: boolean;
    /** KHR_materials_unlit: ライティングせず baseColor をそのまま出力する */
    is_unlit?: boolean;

    /** baseColorTexture を使う */
    has_texture?: boolean;
    /** NORMAL 属性を持つ (デフォルト true) */
    has_normal?: boolean;
    /** NORMAL の無い三角形: 仕様どおり面ごとの平らな法線を位置の微分から作る (has_normal は false のまま) */
    flat_normal?: boolean;
    /** メッシュが TEXCOORD_0 を持たない (WGSL は `a_texcoord` を宣言しない。GLSL は変わらない) */
    no_texcoord?: boolean;
    /** TANGENT 属性を持つ */
    has_tangent?: boolean;
    /** normal map あり */
    has_normal_map?: boolean;
    /** metallic-roughness map あり */
    has_metallic_roughness_map?: boolean;
    /** emissive map あり */
    has_emissive_map?: boolean;
    /** occlusion map あり */
    has_occlusion_map?: boolean;
    /** COLOR_0 属性あり */
    has_vertex_color?: boolean;
    /** TEXCOORD_1 属性ありかつどれかの texture が texCoord=1 を使う */
    has_texcoord_1?: boolean;

    /** KHR_materials_specular: specularTexture あり (.a で specularFactor を乗算) */
    has_specular_map?: boolean;
    /** KHR_materials_specular: specularColorTexture あり (.rgb、sRGB で specularColorFactor を乗算) */
    has_specular_color_map?: boolean;
    /** KHR_materials_diffuse_roughness: diffuseRoughnessFactor > 0 (EON の拡散反射を使う) */
    has_diffuse_roughness?: boolean;
    /** KHR_materials_diffuse_roughness: diffuseRoughnessTexture あり (.r で factor を乗算) */
    has_diffuse_roughness_map?: boolean;

    // 同じテクスチャを同じ UV で読む組は 1 本の sampler で宣言して 1 回だけ読む (glTF がチャンネルを分けて詰める前提の組)。
    // 両方の has_*_map が true のときだけ立てる (読み出し元が無いとシェーダが通らない)
    /** occlusionTexture が metallicRoughnessTexture と同じ。遮蔽は ORM の R を読み、u_occlusion_texture を宣言しない */
    occlusion_from_mr_map?: boolean;
    /** specularColorTexture が specularTexture と同じ。.rgb を specularTexture の読み出しから取る */
    specular_color_from_specular_map?: boolean;
    /** diffuseRoughnessTexture が metallicRoughnessTexture と同じ。.r を metallicRoughnessTexture の読み出しから取る */
    diffuse_roughness_from_mr_map?: boolean;
    /** clearcoatRoughnessTexture が clearcoatTexture と同じ。.g を clearcoatTexture の読み出しから取る */
    clearcoat_roughness_from_clearcoat_map?: boolean;
    /** sheenRoughnessTexture が sheenColorTexture と同じ。.a を sheenColorTexture の読み出しから取る */
    sheen_roughness_from_color_map?: boolean;
    /** iridescenceThicknessTexture が iridescenceTexture と同じ。.g を iridescenceTexture の読み出しから取る */
    iridescence_thickness_from_iridescence_map?: boolean;

    /** KHR_materials_clearcoat: クリアコート層あり (clearcoatFactor > 0) */
    has_clearcoat?: boolean;
    /** clearcoatTexture あり */
    has_clearcoat_map?: boolean;
    /** clearcoatRoughnessTexture あり */
    has_clearcoat_roughness_map?: boolean;
    /** clearcoatNormalTexture あり */
    has_clearcoat_normal_map?: boolean;

    /** KHR_materials_sheen: ファブリック光沢あり (sheenColorFactor が非ゼロ) */
    has_sheen?: boolean;
    /** sheenColorTexture あり */
    has_sheen_color_map?: boolean;
    /** sheenRoughnessTexture あり */
    has_sheen_roughness_map?: boolean;

    /** KHR_materials_iridescence: 薄膜干渉あり (iridescenceFactor > 0) */
    has_iridescence?: boolean;
    /** iridescenceTexture あり (.r で factor を乗算) */
    has_iridescence_map?: boolean;
    /** iridescenceThicknessTexture あり (.g で min..max 補間) */
    has_iridescence_thickness_map?: boolean;

    /** KHR_materials_anisotropy: 異方性あり (anisotropyStrength > 0) */
    has_anisotropy?: boolean;
    /** anisotropyTexture あり (.rg 向き、.b で strength を乗算) */
    has_anisotropy_map?: boolean;

    /** KHR_materials_transmission: 透過あり (transmissionFactor > 0 で BLEND でない)。不透明シーンのコピーを読む */
    has_transmission?: boolean;
    /** transmissionTexture あり (.r で factor を乗算) */
    has_transmission_map?: boolean;

    /** KHR_materials_volume: 厚みあり (thicknessFactor > 0、transmission と併用)。屈折した先を読み、吸収で色付け */
    has_volume?: boolean;
    /** thicknessTexture あり (.g で thickness を乗算) */
    has_volume_map?: boolean;
    /** KHR_materials_dispersion: 分散あり (dispersion > 0、volume と併用)。透過光を RGB で別の屈折率で読む */
    has_dispersion?: boolean;

    /** ライトグリッド (PunctualGrid) の受光 variant */
    has_punctual?: boolean;

    /** skinning variant (JOINTS_0 / WEIGHTS_0 属性 + ジョイント行列配列) */
    has_skin?: boolean;

    /** モーフターゲットの数 (0 か未指定でなし)。差分は MorphTargetTexture から gl_VertexID で引く */
    morph_targets?: number;
    /** モーフターゲットに法線 / 接線の差分があるか */
    morph_normals?: boolean;
    morph_tangents?: boolean;

    /**
     * インスタンシング variant (InstanceBuffer の a_instance_* 属性で頂点を配置する)。
     * `rid_material` / `depth_only` との複合可。
     */
    has_instancing?: boolean;

    /**
     * インスタンシング variant のインスタンス属性の置き場所 (InstancedMeshNode の名前付き属性)。
     * フックが宣言した属性の置き場所が variant キーに入る。
     * @internal
     */
    instance_layout?: InstanceBuffer.Layout;

    /** MaterialHook (ソース + uniform 宣言 + インスタンス属性の宣言のハッシュが variant キーに入る) */
    hook?: MaterialHook;

    /**
     * `hook` の vertex フックだけを連結し、fragment フック (とそのテクスチャ) は外す。
     * sampler 予算のために `internVariant` が立てる。
     */
    hook_vertex_only?: boolean;

    /**
     * 影受光を外す (csm_shadow.glsl の代わりにスタブを連結する)。
     * sampler 予算のために `internVariant` が立てる。
     */
    shadow_stub?: boolean;

    /**
     * 空の映り込みに月光の散乱 (月の SkyView LUT) を足さない。
     * sampler 予算のために `internVariant` が最初に立てる。
     */
    no_moon_sky_view?: boolean;

    /** 両面描画 */
    double_sided?: boolean;
    /** alpha mode (OPAQUE / MASK / BLEND) */
    alpha_mode?: "OPAQUE" | "MASK" | "BLEND";

    /** 大気ライティングモード */
    atmosphere_lighting_mode?: AtmosphereLightingMode;
}


/**
 * {@link ModelMaterial.optionsFor} に渡す頂点属性の有無 (glTF 属性名)。
 * 値は truthy 判定にのみ使う。
 *
 * @internal
 */
export interface AttributePresence {
    NORMAL?: unknown;
    TANGENT?: unknown;
    COLOR_0?: unknown;
    TEXCOORD_1?: unknown;
}


}


// uniform の位置。描画ごとに名前でルックアップしないよう読み込み時に取得する
const U_OBJ_TO_CLIP          = ModelPipeline.DRAW_UNIFORMS.require( "u_obj_to_clip" );
const U_OBJ_TO_GOCS          = ModelPipeline.DRAW_UNIFORMS.require( "u_obj_to_gocs" );
const U_GOCS_TO_OBJ_LINEAR   = ModelPipeline.DRAW_UNIFORMS.require( "u_gocs_to_obj_linear" );
const U_INSTANCE_PRE         = ModelPipeline.DRAW_UNIFORMS.require( "u_instance_pre" );
const U_WINDING_SIGN         = ModelPipeline.DRAW_UNIFORMS.require( "u_winding_sign" );
const U_MORPH_WEIGHTS        = ModelPipeline.DRAW_UNIFORMS.require( "u_morph_weights" );
const U_MORPH_WIDTH          = ModelPipeline.DRAW_UNIFORMS.require( "u_morph_width" );
const U_MORPH_ROWS           = ModelPipeline.DRAW_UNIFORMS.require( "u_morph_rows" );
const U_SCREEN_ERROR         = ModelPipeline.DRAW_UNIFORMS.require( "u_screen_error" );
const U_LOD_BLEND            = ModelPipeline.DRAW_UNIFORMS.require( "u_lod_blend" );
const U_LEVEL                = ModelPipeline.DRAW_UNIFORMS.require( "u_level" );
const U_FADE                 = ModelPipeline.DRAW_UNIFORMS.require( "u_fade" );
const U_PUNCTUAL_LIGHT_EXCLUDE = ModelPipeline.DRAW_UNIFORMS.require( "u_punctual_light_exclude" );
const U_BASE_COLOR           = ModelPipeline.DRAW_UNIFORMS.require( "u_base_color" );
const U_IGNORE_TEXTURE_ALPHA = ModelPipeline.DRAW_UNIFORMS.require( "u_ignore_texture_alpha" );
const U_METALLIC             = ModelPipeline.DRAW_UNIFORMS.require( "u_metallic" );
const U_ROUGHNESS            = ModelPipeline.DRAW_UNIFORMS.require( "u_roughness" );
const U_DIELECTRIC_F0_COLOR  = ModelPipeline.DRAW_UNIFORMS.require( "u_dielectric_f0_color" );
const U_SPECULAR_WEIGHT      = ModelPipeline.DRAW_UNIFORMS.require( "u_specular_weight" );
const U_DIFFUSE_ROUGHNESS    = ModelPipeline.DRAW_UNIFORMS.require( "u_diffuse_roughness" );
const U_EMISSIVE_FACTOR      = ModelPipeline.DRAW_UNIFORMS.require( "u_emissive_factor" );

const U_EMISSIVE_EXPOSURE_WEIGHT = ModelPipeline.DRAW_UNIFORMS.require( "u_emissive_exposure_weight" );
const U_NORMAL_SCALE         = ModelPipeline.DRAW_UNIFORMS.require( "u_normal_scale" );
const U_OCCLUSION_STRENGTH   = ModelPipeline.DRAW_UNIFORMS.require( "u_occlusion_strength" );
const U_SHEEN_COLOR_FACTOR   = ModelPipeline.DRAW_UNIFORMS.require( "u_sheen_color_factor" );
const U_SHEEN_ROUGHNESS_FACTOR = ModelPipeline.DRAW_UNIFORMS.require( "u_sheen_roughness_factor" );
const U_TRANSMISSION         = ModelPipeline.DRAW_UNIFORMS.require( "u_transmission" );
const U_IOR                  = ModelPipeline.DRAW_UNIFORMS.require( "u_ior" );
const U_TRANSMISSION_ENABLED = ModelPipeline.DRAW_UNIFORMS.require( "u_transmission_enabled" );
const U_DISPERSION           = ModelPipeline.DRAW_UNIFORMS.require( "u_dispersion" );
const U_THICKNESS            = ModelPipeline.DRAW_UNIFORMS.require( "u_thickness" );
const U_ATTENUATION_COLOR    = ModelPipeline.DRAW_UNIFORMS.require( "u_attenuation_color" );
const U_ATTENUATION_DISTANCE = ModelPipeline.DRAW_UNIFORMS.require( "u_attenuation_distance" );
const U_ANISOTROPY           = ModelPipeline.DRAW_UNIFORMS.require( "u_anisotropy" );
const U_IRIDESCENCE_FACTOR   = ModelPipeline.DRAW_UNIFORMS.require( "u_iridescence_factor" );
const U_IRIDESCENCE_IOR      = ModelPipeline.DRAW_UNIFORMS.require( "u_iridescence_ior" );
const U_IRIDESCENCE_THICKNESS_MIN = ModelPipeline.DRAW_UNIFORMS.require( "u_iridescence_thickness_min" );
const U_IRIDESCENCE_THICKNESS_MAX = ModelPipeline.DRAW_UNIFORMS.require( "u_iridescence_thickness_max" );
const U_CLEARCOAT_FACTOR     = ModelPipeline.DRAW_UNIFORMS.require( "u_clearcoat_factor" );
const U_CLEARCOAT_ROUGHNESS_FACTOR = ModelPipeline.DRAW_UNIFORMS.require( "u_clearcoat_roughness_factor" );
const U_CLEARCOAT_NORMAL_SCALE = ModelPipeline.DRAW_UNIFORMS.require( "u_clearcoat_normal_scale" );
const U_ALPHA_CUTOFF         = ModelPipeline.DRAW_UNIFORMS.require( "u_alpha_cutoff" );


/** テクスチャ参照 1 つの UV の組と UV 変換の位置 */
interface UvUniforms {
    set:   UniformFormat;
    xform: UniformFormat;
}


function uvUniforms( prefix: string ): UvUniforms
{
    return { set:   ModelPipeline.DRAW_UNIFORMS.require( `u_${prefix}_uv_set` ),
             xform: ModelPipeline.DRAW_UNIFORMS.require( `u_${prefix}_uv_xform` ) };
}

const UV_BASE                  = uvUniforms( "base" );
const UV_MR                    = uvUniforms( "mr" );
const UV_NORMAL                = uvUniforms( "normal" );
const UV_EMISSIVE              = uvUniforms( "emissive" );
const UV_OCCLUSION             = uvUniforms( "occlusion" );
const UV_SPECULAR              = uvUniforms( "specular" );
const UV_SPECULAR_COLOR        = uvUniforms( "specular_color" );
const UV_DIFFUSE_ROUGHNESS     = uvUniforms( "diffuse_roughness" );
const UV_CLEARCOAT             = uvUniforms( "clearcoat" );
const UV_CLEARCOAT_ROUGHNESS   = uvUniforms( "clearcoat_roughness" );
const UV_CLEARCOAT_NORMAL      = uvUniforms( "clearcoat_normal" );
const UV_SHEEN_COLOR           = uvUniforms( "sheen_color" );
const UV_SHEEN_ROUGHNESS       = uvUniforms( "sheen_roughness" );
const UV_IRIDESCENCE           = uvUniforms( "iridescence" );
const UV_IRIDESCENCE_THICKNESS = uvUniforms( "iridescence_thickness" );
const UV_ANISOTROPY            = uvUniforms( "anisotropy" );
const UV_TRANSMISSION          = uvUniforms( "transmission" );
const UV_THICKNESS             = uvUniforms( "thickness" );


export default ModelMaterial;


registerBuiltinMaterial( ModelMaterial );
