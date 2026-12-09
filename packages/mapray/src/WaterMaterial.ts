import EntityMaterial from "./EntityMaterial";
import GeoMath, { Vector2, Vector3 } from "./GeoMath";
import GLEnv from "./GLEnv";
import NatureUtil from "./NatureUtil";
import Primitive from "./Primitive";
import RenderStage from "./RenderStage";
import type Viewer from "./Viewer";
import WaterPipeline from "./WaterPipeline";
import WaterShoreMap from "./WaterShoreMap";

import water_vs_code from "./shader/water.vert";
import water_fs_code from "./shader/water.frag";
import water_wave_glsl from "./shader/common/water_wave.glsl";
import atmosphere_ground_glsl from "./shader/common/atmosphere_ground.glsl";
import ldr_output_glsl from "./shader/LdrOutputGlsl";
import { registerBuiltinMaterial } from "./Material";
import type * as WaterFeatures from "./WaterFeatures";
import type GpuTexture from "./gpu/GpuTexture";
import type RenderPass from "./gpu/RenderPass";
import type RenderPipeline from "./gpu/RenderPipeline";
import type RenderState from "./gpu/RenderState";
import type UniformBufferFormat from "./gpu/UniformBufferFormat";


/**
 * 水シェーダー用マテリアル
 */
class WaterMaterial extends EntityMaterial {

    /** {@link setParameters} が毎回組む描画ごとの uniform の値。描画ごとに確保しない */
    private readonly _values: UniformBufferFormat.Values = {};

    /** 汀線マップを持たない水面に束縛する空のマップ (整数サンプラの型合わせ)。 */
    private _empty_shore: WaterShoreMap.Textures;

    /** このマテリアルが持つ機能の組。ディスクリプタのバリアントに入る */
    private readonly _features?: WaterFeatures.ShaderVariant;

    /** 波の計算に使う作業領域。描画ごとに確保しない。 */
    private _view_to_align_gocs_tmp = GeoMath.createMatrix();
    private _wave_mlocs_tmp = GeoMath.createVector3();
    private _wave_model_tmp = GeoMath.createVector3();

    /** モデル原点。書き換えないので共有してよい。 */
    private static readonly _ORIGIN_MODEL = GeoMath.createVector3( [ 0.0, 0.0, 0.0 ] );

    private static readonly _tmp_seabed_sand = GeoMath.createVector3();
    private static readonly _tmp_seabed_rock = GeoMath.createVector3();
    private static readonly _tmp_sigma_a     = GeoMath.createVector3();
    private static readonly _tmp_sigma_s     = GeoMath.createVector3();
    private static readonly _tmp_sigma_bb    = GeoMath.createVector3();


    /**
     * @param glenv     GL 環境
     * @param features  品質と水域の種類で落とす機能 (`WaterFeatures.shaderVariant`)。無ければ全機能を持つ
     */
    constructor( glenv: GLEnv, features?: WaterFeatures.ShaderVariant )
    {
        super( glenv );
        this._features = features;

        this._empty_shore = WaterShoreMap.getEmptyTextures( glenv.device );
    }


    // virtual override from EntityMaterial
    override isTranslucent( _stage: RenderStage, _primitive: Primitive ): boolean
    {
        return false;
    }


    // virtual override from EntityMaterial
    override setParameters( stage: RenderStage, primitive: Primitive ): void
    {
        super.setParameters( stage, primitive );

        // mat4 u_obj_to_clip
        this.setObjToClip( stage, primitive );

        // mat4 u_obj_to_view
        this.setObjToView( stage, primitive );

        if ( stage.getRenderTarget() === RenderStage.RenderTarget.SCENE ) {
            const viewer = stage.viewer;
            const v = this._values;

            // Light back direction (ViewCS) and strength
            // vec3 u_light_dir
            const sun_direction_gocs = viewer.sun.getSunDirection( WaterMaterial._tmp_sun_dir_gocs );
            const sun_direction_viewcs = GeoMath.transformDirection_A(
                stage.gocs_to_view, sun_direction_gocs, WaterMaterial._tmp_sun_dir_viewcs );
            v.u_light_dir = sun_direction_viewcs;

            // ATMOSPHERE ModelCS -> GOCS
            const obj_to_gocs = primitive.transform;
            v.u_obj_to_gocs = obj_to_gocs;

            const view_to_gocs = stage.view_to_gocs;
            v.u_view_to_gocs = view_to_gocs;

            // Elapsed time [sec]
            v.u_time = viewer.water_resource.getElapsedTimeSec();

            const props = primitive.properties as WaterMaterial.WaterMaterialProperty;
            props.on_scene_draw?.( viewer );

            // Solar reflection by water: specular sharpness (GGX の粗さへ換算される)
            v.u_sun_specular          = props.u_sun_specular;
            v.u_sun_specular_strength = props.u_sun_specular_strength;
            v.u_reflection_scale      = props.u_reflection_scale;

            // 汀線マップ。GOCS の基底をそのまま渡すので、シェーダーは
            // v_gocs_position から直接 uv を作れる (align 座標系との対応づけ不要)。
            v.u_shore_waves      = props.u_shore_waves;
            v.u_debug_view       = props.u_debug_view;
            v.u_filtered_fresnel = props.u_filtered_fresnel ? 1 : 0;

            const shore = props.shore;
            if ( shore && shore.textures ) {
                v.u_use_shore_map = 1;
                this.bindGpuTexture( UNIT_SHORE_INDEX, shore.textures.index );
                this.bindGpuTexture( UNIT_SHORE_TILES, shore.textures.tiles );
                this.bindGpuTexture( UNIT_SHORE_DEPTH_MAP, shore.textures.depth );
                v.u_shore_tiles_per_side = shore.textures.tiles_per_side;
                v.u_shore_tile_cells     = shore.textures.tile_cells;
                v.u_shore_origin_gocs    = shore.origin_gocs;
                v.u_shore_east_gocs      = shore.east_gocs;
                v.u_shore_north_gocs     = shore.north_gocs;
                v.u_shore_inv_extent     = 1.0 / shore.extent;
                v.u_shore_max_dist       = shore.max_shore_dist;
                v.u_shore_depth_scale    = shore.depth_scale;
                v.u_shore_deff_scale     = shore.deff_scale;
                v.u_shore_wave_dir       = shore.wave_dir_2d;
            }
            else {
                v.u_use_shore_map = 0;
                this.bindGpuTexture( UNIT_SHORE_INDEX, this._empty_shore.index );
                this.bindGpuTexture( UNIT_SHORE_TILES, this._empty_shore.tiles );
                this.bindGpuTexture( UNIT_SHORE_DEPTH_MAP, this._empty_shore.depth );
            }

            // 鏡面ローブの下限。太陽は点ではなく円盤なので、粗さ 0 でもここまでは広がる。
            // シェーダーは半径をラジアンで受ける。公開 API は度なのでここで写す。
            v.u_sun_angular_radius  = 0.5 * viewer.sun.angular_diameter_degree * GeoMath.DEGREE;
            v.u_moon_angular_radius = 0.5 * viewer.moon.angular_diameter_degree * GeoMath.DEGREE;

            // 波の格子の間隔は基準波長に揃える。
            const view_to_align_gocs = NatureUtil.createViewToAlignGOCS(
                props.wave_length,
                viewer.camera.view_to_gocs,
                primitive.transform,
                this._view_to_align_gocs_tmp );
            v.u_align_size0         = props.wave_length;
            v.u_view_to_align_gocs0 = view_to_align_gocs;

            // 波の向き。MLOCS で x 軸からの角度を取り、モデル原点でモデル座標系へ写す。
            const wave_mlocs = NatureUtil.calcWaveVectorInMLOCS(
                props.wave_direction_angle_degree, 1.0, this._wave_mlocs_tmp );
            const wave_model = NatureUtil.getWaveVectorInModelCS(
                WaterMaterial._ORIGIN_MODEL, primitive.transform, wave_mlocs, this._wave_model_tmp );
            v.u_wave_model = wave_model;

            // Wave parameters
            v.u_wave_height                = props.u_wave_height;
            v.u_wave_speed                 = props.u_wave_speed;
            v.u_wave_cycle_sec             = props.u_wave_cycle_sec;
            v.u_current                    = props.u_current;
            v.u_wave_normal_rotation_angle = props.u_wave_normal_rotation_angle_degree;
            v.u_wave_partial_delta_angle   = props.u_wave_partial_delta_angle_degree;
            v.u_wave_sharpness             = props.u_wave_sharpness;
            WaterMaterial._tmp_sigma_a[0] = props.u_water_sigma_a_r;
            WaterMaterial._tmp_sigma_a[1] = props.u_water_sigma_a_g;
            WaterMaterial._tmp_sigma_a[2] = props.u_water_sigma_a_b;
            WaterMaterial._tmp_sigma_s[0] = props.u_water_sigma_s_r;
            WaterMaterial._tmp_sigma_s[1] = props.u_water_sigma_s_g;
            WaterMaterial._tmp_sigma_s[2] = props.u_water_sigma_s_b;
            v.u_water_sigma_a = WaterMaterial._tmp_sigma_a;
            WaterMaterial._tmp_sigma_bb[0] = props.u_water_sigma_bb_r;
            WaterMaterial._tmp_sigma_bb[1] = props.u_water_sigma_bb_g;
            WaterMaterial._tmp_sigma_bb[2] = props.u_water_sigma_bb_b;
            v.u_water_sigma_s          = WaterMaterial._tmp_sigma_s;
            v.u_water_sigma_bb         = WaterMaterial._tmp_sigma_bb;
            v.u_water_phase_g          = props.u_water_phase_g;
            v.u_water_visibility_depth = props.u_water_visibility_depth;

            WaterMaterial._tmp_seabed_sand[0] = props.u_seabed_sand_r;
            WaterMaterial._tmp_seabed_sand[1] = props.u_seabed_sand_g;
            WaterMaterial._tmp_seabed_sand[2] = props.u_seabed_sand_b;
            WaterMaterial._tmp_seabed_rock[0] = props.u_seabed_rock_r;
            WaterMaterial._tmp_seabed_rock[1] = props.u_seabed_rock_g;
            WaterMaterial._tmp_seabed_rock[2] = props.u_seabed_rock_b;
            v.u_seabed_sand = WaterMaterial._tmp_seabed_sand;
            v.u_seabed_rock = WaterMaterial._tmp_seabed_rock;

            v.u_water_refraction = props.u_water_refraction;
            v.u_water_caustics   = props.u_water_caustics;

            v.u_foam_strength    = props.u_foam_strength;
            v.u_foam_break_ratio = props.u_foam_break_ratio;
            v.u_foam_slope       = props.u_foam_slope;
            v.u_foam_crest       = props.u_foam_crest;
            v.u_foam_shore       = props.u_foam_shore;
            v.u_foam_albedo      = props.u_foam_albedo;
            v.u_foam_group       = props.u_foam_group;
            v.u_wave_steepness   = props.u_wave_steepness;
            v.u_wave_count       = props.u_wave_count;
            v.u_wave_self_disp   = props.u_wave_self_disp ? 1 : 0;

            // 泡のマップは、水面中心を基準に align 原点を丸めた波平面座標で
            // 書き込まれている。こちらは primitive のモデル原点を基準に丸めるので、
            // 両者には定数のずれがある。差をシェーダーへ渡して合わせる。
            const mo = WaterMaterial._tmp_model_origin;
            mo[0] = obj_to_gocs[12];
            mo[1] = obj_to_gocs[13];
            mo[2] = obj_to_gocs[14];
            const a = props.wave_length;
            const own_origin = WaterMaterial._tmp_own_origin;
            own_origin[0] = a * Math.floor( mo[0] / a );
            own_origin[1] = a * Math.floor( mo[1] / a );
            own_origin[2] = a * Math.floor( mo[2] / a );

            const foam = props.foam;
            if ( foam && foam.texture && foam.align_origin ) {
                const delta = GeoMath.sub3( own_origin, foam.align_origin, WaterMaterial._tmp_foam_delta );
                v.u_use_foam_map = 1;
                this.bindGpuTexture( UNIT_FOAM_TEXTURE, foam.texture );
                v.u_foam_patch_origin = foam.patch_origin;
                v.u_foam_patch_size   = foam.patch_size;
                v.u_foam_align_delta  = delta;
            }
            else {
                v.u_use_foam_map = 0;
            }

            // 描き終えた不透明シーンのコピー。深度は水深と反射レイの当たり判定に、
            // カラーは屈折像と反射像に使う。コピーが無いフレームは水深が求まらない
            // ので、吸光と屈折を落として固定値へ倒す。カラーはコピー元と同じ形式で
            // 常にある (HDR パスは線形、LDR 直描画は表示色。シェーダーが u_ldr_output で揃える)。
            const snapshot = stage.scene_snapshot;
            v.u_use_depth_absorption = snapshot ? 1 : 0;
            v.u_seabed_real          = props.u_seabed_real ? 1 : 0;
            v.u_use_ssr              = ( !!snapshot && props.u_use_ssr ) ? 1 : 0;
            v.u_ssr_steps            = props.u_ssr_steps;
            v.u_ssr_refine           = props.u_ssr_refine;
            v.u_water_diffuse_min    = props.u_water_diffuse_min;

            // Noise texture (波の位相ゆらぎに使う。R=値 / GBA=勾配)
            if ( stage.frame_textures.get( "noise_3d" ) ) {
                v.u_noise_grad_scale = viewer.water_resource.getNoiseGradientScale();
            }

            this.sendUniforms( WaterPipeline.DRAW_UNIFORMS, v );
        }
    }


    /** 描画ごとの uniform ブロック。{@link WaterPipeline.DRAW_UNIFORMS} を返す */
    override get draw_uniforms(): UniformBufferFormat { return WaterPipeline.DRAW_UNIFORMS; }


    /**
     * バリアントは機能の組 ({@link _features}) だけ。RID は PolygonMaterial が描く (`WaterPolygonEntity.getMaterial`)。
     * マテリアルは組ごとに 1 つ (`WaterResource.getWaterMaterial`) なので、バリアントは既定のマテリアル自身でよい
     */
    protected override describePipeline( pass:         RenderPass,
                                         render_state: RenderState ): RenderPipeline.Option
    {
        return WaterPipeline.option( pass, render_state, { features: this._features } );
    }


    // setParameter で配列を毎回生成しないための事前確保バッファ
    // (uniform*fv は即座に値を読むため共有バッファで安全)。
    private static readonly _tmp_model_origin: Vector3 = GeoMath.createVector3();
    private static readonly _tmp_own_origin: Vector3 = GeoMath.createVector3();
    private static readonly _tmp_foam_delta: Vector3 = GeoMath.createVector3();
    private static readonly _tmp_sun_dir_gocs: Vector3 = GeoMath.createVector3();
    private static readonly _tmp_sun_dir_viewcs: Vector3 = GeoMath.createVector3();

}


namespace WaterMaterial {

/**
 * {@link WaterMaterial} 用のプロパティ型
 */
export interface WaterMaterialProperty {

    /**
     * 画面空間反射 (SSR) を探すか。
     *
     * 外洋のように映り込む物が視界に無い水域では、探索を丸ごと省いて空の
     * 反射だけにする。
     */
    u_use_ssr: boolean;

    /**
     * 画面空間反射のレイマーチのステップ数。
     *
     * 設定したステップ数 ({@link WaterPolygonEntityVisualizer.setReflectionSteps}) を描画品質が頭打ちにしたもの。
     * 0 のときは {@link u_use_ssr} が false になるので読まれない。
     */
    u_ssr_steps: number;

    /** 画面空間反射の二分探索の回数。ステップ数と違い描画品質では振らない。 */
    u_ssr_refine: number;

    /** 海底を DEM から取るか。仮想海底なら false で、汀線マップの合成値を使う。 */
    u_seabed_real: boolean;

    /**
     * 水面を実際にシーンへ描くときに呼ぶ。
     *
     * 追加パス (泡) の設定はここから積む。プロパティの更新は視錐台の判定より
     * 前 (getPrimitives) と pick パスでも走るので、そこで積むと画面外の水面のために
     * 作り続ける。
     */
    on_scene_draw?: ( viewer: Viewer ) => void;

    u_sun_specular: number;                     // Specular sharpness; converted to GGX roughness
    u_sun_specular_strength: number;            // Specular intensity multiplier (1.0 = physical)
    u_reflection_scale: number;                 // Fresnel reflectance multiplier (1.0 = physical)
    shore?: {
        textures: WaterShoreMap.Textures | null;
        origin_gocs: Vector3;
        east_gocs: Vector3;
        north_gocs: Vector3;
        extent: number;
        max_shore_dist: number;
        depth_scale: number;
        deff_scale: number;
        wave_dir_2d: Vector2;
    };

    wave_length: number;                        // Wave length [m]
    wave_direction_angle_degree: number;        // Wave direction in MLOCS [degree] 0: East 90: North

    u_wave_height: number;                      // Wave height [m]
    u_wave_cycle_sec: number;                   // Wave-group beat period [sec]
    u_current: Vector2;                         // Surface current [m/s] (wave-plane)
    u_wave_speed: number;                       // Wave speed [m/s]
    u_wave_normal_rotation_angle_degree: number;// Wave normal rotation angle [degree]
    u_wave_partial_delta_angle_degree: number;  // Wave LOD (normal softening) amount [degree]; 4 = 1x pixel footprint
    u_wave_sharpness: number;                   // Sharpness of the waves
    u_water_sigma_a_r: number;                  // Absorption coefficient [1/m] (red)
    u_water_sigma_a_g: number;
    u_water_sigma_a_b: number;
    u_water_sigma_s_r: number;                  // Scattering coefficient [1/m] (red)
    u_water_sigma_s_g: number;
    u_water_sigma_s_b: number;
    u_water_sigma_bb_r: number;                 // Backscattering coefficient [1/m] (red)
    u_water_sigma_bb_g: number;
    u_water_sigma_bb_b: number;
    u_water_phase_g: number;                    // Henyey-Greenstein asymmetry
    u_water_visibility_depth: number;           // Depth [m] where green falls to 1/e^2 one way (2/σt)
    u_water_diffuse_min: number;                // Lower bound of N·L for light entering the water body
    u_seabed_sand_r: number;                    // Seabed sand albedo (red)
    u_seabed_sand_g: number;
    u_seabed_sand_b: number;
    u_seabed_rock_r: number;                    // Seabed gravel albedo (red)
    u_seabed_rock_g: number;
    u_seabed_rock_b: number;
    u_water_refraction: number;                 // Refraction (see-through) strength [0,1]
    u_water_caustics: number;                   // Caustics intensity (0 = off)

    u_foam_strength: number;                    // 白波の量 (0 で無効)
    u_foam_break_ratio: number;                 // 砕波とみなす 波高/水深
    u_foam_slope: number;                       // 砕波とみなす傾き (tan)
    u_foam_crest: number;                       // 峰とみなす高さ (振幅比)
    u_foam_shore: number;                       // 汀線際に足す量
    u_foam_albedo: number;                      // 泡の反射率
    u_foam_group: number;                       // 波の群れによる変調の強さ
    u_wave_steepness: number;                   // Gerstner の急峻度
    u_wave_count: number;                       // 評価する波の本数。描画品質が決める
    u_wave_self_disp: boolean;                  // Gerstner の自己変位を解くか。描画品質が決める
    u_shore_waves: number;                      // Shore-approaching wave strength (0 = off)
    u_debug_view: number;                       // 汀線マップの可視化 (0 = 通常描画)
    u_filtered_fresnel: boolean;                // 解像しない波の傾きでフレネルを平均するか (実験中)
    foam?: {
        texture: GpuTexture | null;
        patch_origin: Vector2;
        patch_size: number;
        align_origin: Vector3 | null;
    };

}

} /* namespace WaterMaterial */


/** テクスチャの名前からユニット番号 */
const UNITS = WaterPipeline.TEXTURE_UNITS;

const UNIT_SHORE_INDEX     = UNITS.require( "u_shore_index" );
const UNIT_SHORE_TILES     = UNITS.require( "u_shore_tiles" );
const UNIT_SHORE_DEPTH_MAP = UNITS.require( "u_shore_depth_map" );
const UNIT_FOAM_TEXTURE    = UNITS.require( "u_foam_texture" );




export default WaterMaterial;


registerBuiltinMaterial( WaterMaterial );
