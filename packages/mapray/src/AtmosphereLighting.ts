import type Material from "./Material";
import type FrameTextures from "./FrameTextures";
import type GpuTexture from "./gpu/GpuTexture";
import GeoMath, { Matrix, Vector2, Vector3, Vector4 } from "./GeoMath";
import * as AtmosphereExposure from "./AtmosphereExposure";
import Sun from "./Sun";
import Moon from "./Moon";
import { TonemapMode, tonemapModeCode } from "./TonemapMode";
import type Viewer from "./Viewer";
import type Atmosphere from "./Atmosphere";
import { Enum, type EnumType } from "./util/type";
import { ATMOSPHERE_BOTTOM_RADIUS_KM, ATMOSPHERE_TOP_RADIUS_KM } from "./ShaderConstants";
import type UniformBufferFormat from "./gpu/UniformBufferFormat";
import type RenderStage from "./RenderStage";


// 大気ライティング (Hillaire 2020 EGSR) を受けるメッシュ系 material の共通処理を
// 集めた関数モジュール。
//
// 3D world 空間に描画されるメッシュ系 material (B3dMaterial / PointCloudMaterial /
// SurfaceMaterial / WaterMaterial) は、継承ではなくこのモジュールの関数を呼ぶ。
// sky 側 (SkyMaterial / SunMaterial 等) と screen-space material は対象外。
//
// Atmosphere・Viewer・Material は型としてしか参照しない。material 層から Atmosphere への
// 値レベルの依存を作らないための制約。


/**
 * @enum
 * 大気ライティングモード。Scene 単位で指定。
 *
 * Mapray の地球世界座標で描画されるメッシュ系 material (B3D / PointCloud /
 * Surface 等) が大気をどう適用するかを切替える。
 *
 * - {@link AtmosphereLightingMode.INHERIT}: 大気全体のデフォルトに従う (scene / material の既定値)
 *   - {@link Atmosphere.default_lighting_mode} をそのまま採用する
 *
 * - {@link AtmosphereLightingMode.AUTO}: メッシュごとに自動判定
 *   - 法線あり → 物理ライティング (直達光の減光 + アンビエント + 空気遠近)
 *   - 法線なし → SIMPLE (天頂を法線の代わりにした物理ライティング、空気遠近なし)
 *
 * - {@link AtmosphereLightingMode.PHYSICAL}: 強制 PHYSICAL
 *   - 法線が必須。シャープな陰影。
 *   - 法線を持たないメッシュでは SIMPLE にフォールバック
 *
 * - {@link AtmosphereLightingMode.SIMPLE}: 強制 SIMPLE
 *   - PHYSICAL から空気遠近の合成を除いたもの。明るさの尺度は PHYSICAL と同じ
 *   - 法線を持たないメッシュは天頂を法線の代わりにする
 *   - 空気遠近の LUT を引かないので軽い。PointCloud で推奨
 *
 * - {@link AtmosphereLightingMode.OFF}: 大気エフェクト完全無効 (時刻非依存)
 *   - 空気遠近も大気由来のライティングも適用しない
 *   - B3D は視点座標系法線 + 定数の光源方向 + 固定アンビエントで陰影を付ける。
 *     太陽方向を使わないので夜・夕日でも見た目が不変。
 *   - 「時刻によらず一定の見た目」にしたい用途はこのモード (SIMPLE は時刻依存が残る)
 */
export const AtmosphereLightingMode = Enum({

    /**
     * 大気全体のデフォルト ({@link Atmosphere.default_lighting_mode}) に従う
     * (scene / material の既定値)
     */
    INHERIT: "inherit",


    /**
     * メッシュごとに自動判定する
     */
    AUTO: "auto",


    /**
     * 物理ライティングを強制する
     */
    PHYSICAL: "physical",


    /**
     * 空気遠近を除いた物理ライティングを強制する
     */
    SIMPLE: "simple",


    /**
     * 大気エフェクトを完全に無効にする
     */
    OFF: "off",

});

/** @hidden */
export type AtmosphereLightingMode = EnumType<typeof AtmosphereLightingMode>;


// 大気なしのときのフォールバック。地球半径は WGS84 の長半径 (km)、上端はそこから 100 km。
const FALLBACK_BOTTOM_RADIUS_KM = ATMOSPHERE_BOTTOM_RADIUS_KM;
const FALLBACK_TOP_RADIUS_KM    = ATMOSPHERE_TOP_RADIUS_KM;
// 大気なしのときのフォールバック視程 (m)。
const FALLBACK_AERIAL_DISTANCE_M = 250000.0;
// 大気なしのときのフォールバックアンビエント。Atmosphere.ambient の既定値 (1.0) とは別の値。
const FALLBACK_AMBIENT = 0.5;


// 値の関数が返した値はステージの値の表がすぐに詰めるので、配列リテラルを毎回生成せず事前確保バッファに書き込んで返す。
const _tmp_lut_camera_position: Vector3 = GeoMath.createVector3();
const _tmp_screen_size: Vector2 = GeoMath.createVector2();
const _tmp_ap_atlas: Vector4 = GeoMath.createVector4();

// 太陽/月が未設定のときに渡す既定方向 (+Z)。setVector3 は値を変更しない。
const DEFAULT_DIR_GOCS: Vector3 = GeoMath.createVector3( [0.0, 0.0, 1.0] );
// LightShadow を持たない Viewer の u_shadow_light_select (影なし)
const NO_SHADOW_LIGHT_SELECT = new Float32Array( 2 );


/**
 * 大気の値のブロック (`AtmosphereUniforms.ATMOSPHERE_BLOCK`) の値を作る。
 *
 * AP LUT のアトラスの構成・太陽/月の方向と照度・露光・大気半径・runtime gate で、いずれも AtmosphereLUT の内部表現
 * (AP アトラスの構成・km 単位の半径・MS 物理倍率) に結合している。
 * material ごとに書き写すと LUT 側の変更に追随し損ねるため、ここに一本化する。
 *
 * @param stage  大気/太陽/月の状態を保持する Viewer と、カメラの view → gocs 変換を持つステージ
 *
 * @internal
 */
export function atmosphereValues( stage: RenderStage ): UniformBufferFormat.Values
{
    const viewer = stage.viewer;
    const atmosphere = viewer.atmosphere;
    const lut = atmosphere?.getLUT();
    const v: UniformBufferFormat.Values = {};

    if ( aerialTextureOf( viewer ) ) {
        const ap_atlas = _tmp_ap_atlas;
        ap_atlas[0] = lut!.getAPLayerCount();
        ap_atlas[1] = lut!.getAPTileWidth();
        ap_atlas[2] = lut!.getAPCols();
        ap_atlas[3] = lut!.getAPRows();
        v.u_use_aerial_perspective_lut = 1;
        v.u_ap_atlas = ap_atlas;
    }
    else {
        v.u_use_aerial_perspective_lut = 0;
    }

    // AP のサンプル位置。u_use_aerial_perspective_lut が false のときは
    // shader 側が即 return するので値は使われないが、次に有効化された最初の
    // フレームで古い値を引かないよう無条件に更新する。
    v.u_lut_camera_position = cameraPositionOf( stage.view_to_gocs, _tmp_lut_camera_position );
    const canvas = viewer.canvas_element;
    const screen_size = _tmp_screen_size;
    screen_size[0] = canvas.width;
    screen_size[1] = canvas.height;
    v.u_screen_size = screen_size;

    // 空気遠近の強さと視程。強さは無効時に 0 が返る。
    // 視程は宇宙視点で LUT 側が max_distance を自動拡大するので、設定値ではなく
    // LUT が実際に使った値を渡す (渡さないと depth_t のマッピングが破綻する)。
    v.u_aerial_lut_blend = atmosphere ? atmosphere.getEffectiveAerialBlend() : 1.0;
    v.u_aerial_distance  = lut?.getMaxDistanceM()
        ?? atmosphere?.__getAerialPerspectiveDistance()
        ?? FALLBACK_AERIAL_DISTANCE_M;

    // 絶対測光量の光源 (KHR_lights_punctual の lux / cd) をシーン単位 (E_sun = 1) へ
    // 写す係数。露出は tonemap 側なので含めない。
    v.u_photometric_to_scene = resolvePunctualAdaptationGain( viewer ) / Sun.SOLAR_ILLUMINANCE_LUX;

    // E_sun は AP の有無に依らず物理ライティング (mapray_atmosphere_physical_light) が
    // 必要とするため無条件にバインドする。未バインドだと uniform 既定値 0 で
    // 地表・点群・水面が真っ黒になる。
    // LUT は毎フレーム冒頭でこの値に同期してから計算する (AtmosphereLUT._syncLUTParameters)
    // ので、計算に使った値と取り違える心配はない。
    v.u_sun_illuminance = resolveSunIlluminance( viewer );
    v.u_ground_exposure = atmosphere ? groundLightingExposureOf( atmosphere ) : 1.0;
    // 建物 (B3D と 3D Tiles) が同じ値で頭打ちになるよう、マテリアルごとではなくここで決める。
    // 大気が無いと照らす経路が走らないので、フォールバックの値は使われない。
    v.u_building_reflectance_limit = atmosphere ? buildingReflectanceLimitOf( atmosphere ) : 1.0;

    // 月光 (夜間の地表・点群・水面の照明)。照度は Moon の 1 値 (resolveMoonIlluminance)。
    // 大気が無いと月 LUT も透過率も無いので 0 で無効化。
    if ( atmosphere ) {
        v.u_moon_dir_gocs    = viewer.moon.moon_direction;
        v.u_moon_illuminance = resolveMoonIlluminance( viewer );
    }
    else {
        v.u_moon_dir_gocs    = DEFAULT_DIR_GOCS;
        v.u_moon_illuminance = 0.0;
    }

    v.u_sun_dir_gocs = writeAtmosphereRadii( viewer, v ) ? viewer.sun.sun_direction : DEFAULT_DIR_GOCS;

    // u_ambient: アンビエント強度 (Lambertian 受光面係数)。
    // u_multi_scattering_factor: multi_scattering パラメータの素通し (既定 1.0、空/AP と連動)。
    v.u_ambient                 = atmosphere ? ambientOf( atmosphere ) : FALLBACK_AMBIENT;
    v.u_multi_scattering_factor = atmosphere?.getMultiScatteringFactorPhysical() ?? 1.0;

    // シャドウマップをベイクした光源。受光側はその光源の直接光にだけシャドウを適用する (ベイクしないフレームは (0,0))。
    // シャドウを受けないマテリアル (点群など) は可視性 1 を渡すので値に依存しない。
    v.u_shadow_light_select = ( viewer.light_shadow?.light_select ?? NO_SHADOW_LIGHT_SELECT ) as Vector2;

    v.u_atmosphere_active    = isAtmosphereLightingEnabled( atmosphere ) ? 1 : 0;
    v.u_atmosphere_lut_ready = isAtmosphereLUTReady( atmosphere ) ? 1 : 0;
    return v;
}


/**
 * カメラの位置 (GOCS, m)。`view_to_gocs` の平行移動成分
 *
 * @param view_to_gocs  view → gocs 変換行列
 * @param dst           書き込み先
 *
 * @internal
 */
export function cameraPositionOf( view_to_gocs: Matrix, dst: Vector3 ): Vector3
{
    dst[0] = view_to_gocs[12];
    dst[1] = view_to_gocs[13];
    dst[2] = view_to_gocs[14];
    return dst;
}


/**
 * LDR 出力のブロック (`AtmosphereUniforms.LDR_OUTPUT_BLOCK`) の値を作る。`common/ldr_output.glsl` の uniform
 * (`u_ldr_output` / `u_ldr_exposure` / `u_tonemap_mode` / `u_tonemap_gamma`) と、露出の逆数 `u_inv_ldr_exposure`。
 *
 * LDR 直描画では tonemap パスが走らないので、material が tonemap_composite と同じ
 * 露出・曲線・ガンマを自分で掛ける。同じ値を使うので HDR と LDR を切り替えても
 * 明るさが連続になる。設定はパイプラインではなく持ち主の RenderEffects から読む
 * (パイプラインへは HDR のフレームでしか同期されない)。
 *
 * `u_inv_ldr_exposure` は、表示輝度で決めた色 (素テクスチャ・星・雲) をシーン単位へ変換する係数である。
 * 表示値 d は d/E で HDR へ入り tonemap の ×E で d に戻るので、露出設定に依らず指定どおりの明るさになる。
 * シェーダで割らずに CPU で計算した値を渡す。
 *
 * @param stage       RenderEffects と大気を保持する Viewer を持つステージ
 * @param ldr_output  `RenderStage.ldr_output`。LDR 直描画かどうかは stage 単位で決まる
 *                    (トーンマップ後に描くパスは表示色) ので viewer からは解決しない
 *
 * @internal
 */
export function ldrOutputValues( stage:      RenderStage,
                                 ldr_output: boolean ): UniformBufferFormat.Values
{
    const viewer   = stage.viewer;
    const effects  = viewer.render_effects;
    const exposure = resolveLDRExposure( viewer );
    return {
        u_ldr_output:            ldr_output ? 1 : 0,
        u_ldr_exposure:          exposure,
        u_inv_ldr_exposure:      1.0 / exposure,
        u_tonemap_mode:          tonemapModeCode( effects?.tonemap_mode ?? TonemapMode.ACES ),
        u_tonemap_gamma:         ( effects?.apply_gamma ?? true ) ? 1 : 0,
        u_display_exact_inverse: ( !ldr_output && !viewer.atmosphere ) ? 1 : 0,
    };
}


/**
 * 大気 LUT をフレームの共有テクスチャテーブルへ登録する。無効な LUT は登録を解除し、フレームのグループは定義のフォールバックをバインドする。
 *
 * Sky-View LUT は glTF の物理モードのスペキュラ IBL と水面の反射が参照する。
 *
 * @internal
 */
export function registerAtmosphereTexturesTo( viewer: Viewer, frame: FrameTextures ): void
{
    const lut = viewer.atmosphere?.getLUT();
    const has_trans = transmittanceTexturesOf( viewer );
    setEntry( frame, "atmo_aerial",           aerialTextureOf( viewer ) );
    setEntry( frame, "atmo_transmittance",    has_trans ? lut!.getTransmittanceLUTTexture() : null );
    setEntry( frame, "atmo_multi_scattering", has_trans ? lut!.getMultiScatteringLUTTexture() : null );
    setEntry( frame, "atmo_sky_view",         lut?.getSkyViewLUTTexture() ?? null );
    setEntry( frame, "atmo_moon_sky_view",    lut?.getMoonSkyViewLUTTexture() ?? null );
}


function setEntry( frame: FrameTextures, name: string, texture: GpuTexture | null ): void
{
    if ( texture ) {
        frame.set( name, texture );
    }
    else {
        frame.delete( name );
    }
}


/** 引いてよい AP LUT。無ければ null (shader は u_use_aerial_perspective_lut=false で読まない)。 */
function aerialTextureOf( viewer: Viewer ): GpuTexture | null
{
    const atmosphere = viewer.atmosphere;
    const aerial_lut = atmosphere?.getLUT()?.getAerialPerspectiveLUTTexture();
    return ( aerial_lut && atmosphere!.isAerialPerspectiveSampled() ) ? aerial_lut : null;
}


/**
 * 大気の半径 (`u_bottom_radius_km`・`u_top_radius_km`) を書く。LUT が揃っていれば LUT の値、無ければフォールバックの定数
 *
 * @return LUT の値を書いたとき `true`
 */
function writeAtmosphereRadii( viewer: Viewer, v: UniformBufferFormat.Values ): boolean
{
    const lut = viewer.atmosphere?.getLUT();
    if ( lut && transmittanceTexturesOf( viewer ) ) {
        v.u_bottom_radius_km = lut.getBottomRadiusKm();
        v.u_top_radius_km    = lut.getTopRadiusKm();
        return true;
    }
    v.u_bottom_radius_km = FALLBACK_BOTTOM_RADIUS_KM;
    v.u_top_radius_km    = FALLBACK_TOP_RADIUS_KM;
    return false;
}


/** Transmittance / Multi-Scattering LUT が揃っていて太陽があるか。 */
function transmittanceTexturesOf( viewer: Viewer ): boolean
{
    const lut = viewer.atmosphere?.getLUT();
    return !!( lut && lut.getTransmittanceLUTTexture() && lut.getMultiScatteringLUTTexture() && viewer.sun );
}


/**
 * 実効の太陽照度 E_sun を解決する。
 *
 * 値の持ち主は {@link Sun.illuminance} ひとつ。空・空気遠近・地表・水面・太陽ディスクが
 * すべてこの関数を通すので、明るさの源が 1 つに保たれる。
 *
 * @param viewer  太陽と大気を保持する Viewer
 *
 * @internal
 */
export function resolveSunIlluminance( viewer: Viewer ): number
{
    // 太陽未設定の構成 (atmosphereValues と同じ扱い) では基準の太陽とみなす。
    return Math.max( 0.1, viewer.sun?.illuminance ?? 1.0 );
}


// 地表の露出・建物の反射率上限・アンビエントは、負だと照明の符号が反転し、負の輝度が指数トーンマップの
// ガンマで NaN になる。

function groundLightingExposureOf( atmosphere: Atmosphere ): number
{
    return atmosphere.__guardRenderValue( "Atmosphere.setGroundLightingExposure()", "the ground lighting exposure",
                                          atmosphere.parameters.ground_lighting_exposure,
                                          atmosphere.__default_parameters.ground_lighting_exposure, 0.0 );
}


function buildingReflectanceLimitOf( atmosphere: Atmosphere ): number
{
    return atmosphere.__guardRenderValue( "Atmosphere.setBuildingReflectanceLimit()", "the building reflectance limit",
                                          atmosphere.parameters.building_reflectance_limit,
                                          atmosphere.__default_parameters.building_reflectance_limit, 0.0 );
}


function ambientOf( atmosphere: Atmosphere ): number
{
    return atmosphere.__guardRenderValue( "Atmosphere.setAmbient()", "the ambient factor",
                                          atmosphere.parameters.ambient,
                                          atmosphere.__default_parameters.ambient, 0.0 );
}


/**
 * Sky-View のブロック (`AtmosphereUniforms.SKY_VIEW_BLOCK`) の値を作る。`MAPRAY_USE_SKY_VIEW` を定義した material が読む。
 *
 * 空の描画が使う LUT と同一なので、これを引けば時刻・大気パラメータ・地平線の
 * 赤化がそのまま反射に乗る。LUT が無いときは `u_sky_view_active` と `u_moon_sky_view_active` を
 * false にし、shader 側は自前の経路にフォールバックする。月の LUT は黒でないときだけサンプリングさせる。テクスチャは {@link registerAtmosphereTexturesTo} の登録からバインドされる。
 *
 * @param stage  大気を保持する Viewer を持つステージ
 *
 * @internal
 */
export function skyViewValues( stage: RenderStage ): UniformBufferFormat.Values
{
    const atmosphere = stage.viewer.atmosphere;
    // 計算をやめてもテクスチャは残る。残りを引くと止まった時刻の空が反射に
    // 映り続けるので、計算し続けているときだけ引く。
    const lut = atmosphere?.isSkyViewLUTUpdating() ? atmosphere.getLUT() : undefined;

    // 月の散乱光がある場合に 1 となる。LUT が黒のときはサンプリングを省略する。
    const moon_sky_view_active = lut && !lut.moon_sky_view_lut_black ? 1 : 0;

    if ( !lut || !lut.getSkyViewLUTTexture() ) {
        return { u_moon_sky_view_active: moon_sky_view_active, u_sky_view_active: 0 };
    }

    // 基底と高度は LUT を計算したときの値を使う (現在のカメラではなく)。動的 LUT の
    // 更新間隔で数フレームずれることがあり、計算時の値と揃えないと UV がずれる。
    return {
        u_moon_sky_view_active: moon_sky_view_active,
        u_sky_view_active:      1,
        u_sky_view_zenith:      lut.getLocalZenith(),
        u_sky_view_forward:     lut.getLocalForward(),
        u_sky_view_right:       lut.getLocalRight(),
        u_sky_view_height_km:   lut.getViewHeightKm(),
    };
}


/**
 * 月光の実効照度 E_moon (太陽照度 E_sun = 1 に対する比) を解決する。
 *
 * 空の月 LUT・地表・B3D・点群・水面・月ディスクが全部ここを通る。
 * 値の実体は {@link Moon.illuminance} の 1 つ。カメラ位置での太陽仰角に応じた暗順応の係数
 * ({@link Moon.adaptationFactorOf}) を掛けるので、昼は物理値まで下がる。
 * `viewer` が無いときは 0。
 *
 * @internal
 */
export function resolveMoonIlluminance( viewer: Viewer | undefined ): number
{
    if ( viewer === undefined ) return 0.0;
    return viewer.moon.illuminanceAt( sinSunElevationAt( viewer ) );
}


/**
 * 局所光源 (点光源・スポットライト・シーングラフの平行光源) の照度に掛ける暗順応ゲイン
 * (昼 1 〜 夜 {@link Moon.NIGHT_ADAPTATION_GAIN})。
 *
 * 露出は昼間の太陽基準に固定されているため、cd / lux の物理値のままでは夜間の局所光源が fp16 の下限を下回る。
 * 月光と同じ曲線 ({@link Moon.adaptationFactorOf}) を昼 1 基準で適用し、月光との輝度比を物理値のまま維持する。
 * {@link Moon.illuminance} の設定値には依存しない。大気を持たない Viewer では 1 を返す。
 *
 * @internal
 */
export function resolvePunctualAdaptationGain( viewer: Viewer ): number
{
    if ( !viewer.atmosphere ) return 1.0;
    return Moon.NIGHT_ADAPTATION_GAIN * Moon.adaptationFactorOf( sinSunElevationAt( viewer ) );
}


/**
 * 太陽が見えている扱いか。
 *
 * 太陽の可視化クラスを持たない Viewer には隠す手段が無いので、見えている扱いにする
 * (プリセットの円光・光条がそのまま効く)。
 *
 * @internal
 */
export function isSunShown( viewer: Viewer ): boolean
{
    const visualizer = viewer.sunVisualizer;
    return !visualizer || !!visualizer.visibility;
}


/**
 * 月が見えている扱いか。{@link isSunShown} と同じ規則。
 *
 * @internal
 */
export function isMoonShown( viewer: Viewer ): boolean
{
    const visualizer = viewer.moonVisualizer;
    return !visualizer || !!visualizer.visibility;
}


/**
 * 空の描画が使う太陽の円光の強さ。設定した値 ({@link Sun.glow_intensity}) を、太陽が表示されていなければ 0 にする。
 *
 * 値は書き換えず読むときだけ 0 にするので、表示を戻せば設定した値がそのまま戻る。
 *
 * @internal
 */
export function resolveSunGlowIntensity( viewer: Viewer ): number
{
    return isSunShown( viewer ) ? viewer.sun.glow_intensity : 0.0;
}


/**
 * 空の描画が使う月の円光の強さ。{@link resolveSunGlowIntensity} と同じ規則。
 *
 * @internal
 */
export function resolveMoonGlowIntensity( viewer: Viewer ): number
{
    return isMoonShown( viewer ) ? viewer.moon.glow_intensity : 0.0;
}


/**
 * カメラ位置の天頂と太陽方向の内積 (太陽仰角の sin)。
 *
 * 太陽かカメラを持たない Viewer (単体テストのスタブなど) では −1 (夜) を返し、
 * 月光を減衰させない。
 */
function sinSunElevationAt( viewer: Viewer ): number
{
    const sun = viewer.sun;
    if ( !sun ) return -1.0;
    return sinElevationAt( viewer, sun.sun_direction );
}


/**
 * カメラ位置の天頂と方向 `dir_gocs` (正規化済み) の内積 (仰角の sin)。カメラが無い・原点にあるときは −1
 *
 * @internal
 */
export function sinElevationAt( viewer: Viewer, dir_gocs: Readonly<Vector3> ): number
{
    const camera = viewer.camera;
    if ( !camera ) return -1.0;
    const m = camera.view_to_gocs;
    const x = m[12], y = m[13], z = m[14];
    const len = Math.sqrt( x * x + y * y + z * z );
    if ( len < 1e-6 ) return -1.0;
    return ( dir_gocs[0] * x + dir_gocs[1] * y + dir_gocs[2] * z ) / len;
}


/**
 * 太陽と月のディスクのブロック (`AtmosphereUniforms.SUN_DISC_BLOCK`) の値を作る。
 *
 * `SunMaterial`・`MoonMaterial` が読む (`u_atmosphere_lut_ready` / `u_camera_height_km` /
 * `u_bottom_radius_km` / `u_top_radius_km`)。km 単位への換算と基準半径は AtmosphereLUT の
 * 内部表現なので、material 側に書き写さずここへ一本化する。半径は {@link atmosphereValues} と同じ規則で書く
 * (シェーダが半径を読むのは `u_atmosphere_lut_ready` が真のときだけで、そのときはどちらも LUT の値)。
 *
 * LUT が使えないとき ({@link isAtmosphereLUTReady} が偽) は `u_atmosphere_lut_ready = false` にし、
 * shader 側は透過率 1 (減光なし) で描く。LUT は数頂点の vertex texture fetch で
 * サンプリングするだけで、追加のパスは無い。テクスチャは {@link bindSunDiscTransmittanceTo} がバインドする。
 *
 * @param stage  大気を保持する Viewer と、カメラの view → gocs 変換 (平行移動成分をカメラの高さに使う) を持つステージ
 *
 * @internal
 */
export function sunDiscValues( stage: RenderStage ): UniformBufferFormat.Values
{
    const viewer = stage.viewer;
    const v: UniformBufferFormat.Values = {};
    writeAtmosphereRadii( viewer, v );
    if ( !isAtmosphereLUTReady( viewer.atmosphere ) ) {
        v.u_atmosphere_lut_ready = 0;
        return v;
    }
    const cam_pos = cameraPositionOf( stage.view_to_gocs, _tmp_lut_camera_position );
    v.u_atmosphere_lut_ready = 1;
    v.u_camera_height_km     = GeoMath.length3( cam_pos ) * 0.001;
    return v;
}


/**
 * 太陽と月のディスクの material に Transmittance LUT (大気の減光) のテクスチャをバインドする。
 *
 * LUT が使えないとき ({@link isAtmosphereLUTReady} が偽) は何もしない。値は {@link sunDiscValues} が作る。
 *
 * @param material      テクスチャをバインドする対象 material
 * @param atmosphere    大気。未設定なら `undefined`
 * @param texunit       Transmittance LUT の texture unit
 *
 * @internal
 */
export function bindSunDiscTransmittanceTo(
    material: Material,
    atmosphere: Atmosphere | undefined,
    texunit: number ): void
{
    if ( !isAtmosphereLUTReady( atmosphere ) ) return;
    material.bindGpuTexture( texunit, atmosphere!.getLUT()!.getTransmittanceLUTTexture()! );
}


/**
 * 大気の LUT (透過率と多重散乱) をサンプリングしてよいかを判定する。shader の `u_atmosphere_lut_ready` に対応する。
 *
 * - `atmosphere` 未設定 → `false`
 * - 環境シェーダー OFF → `false` (LUT の更新が止まり、計算した時点の減光 (夕日の赤み) が残る)
 * - 最初の LUT を計算する前 (テクスチャが無い) → `false`。真にすると、バインドしていないユニットを
 *   透過率 0 として読み、1 フレーム黒くなる
 *
 * 品質と HDR パイプラインには依らない。水面と太陽・月のディスクは、LDR の minimal でも LUT で減光する
 * ({@link isAtmosphereLightingEnabled} と違う)。
 *
 * @param atmosphere  判定対象の大気。未設定なら `undefined`
 * @returns LUT をサンプリングしてよいなら `true`
 * @internal
 */
export function isAtmosphereLUTReady( atmosphere: Atmosphere | undefined ): boolean
{
    if ( !atmosphere || !atmosphere.isEnvironmentActive() ) {
        return false;
    }
    const lut = atmosphere.getLUT();
    return !!lut && !!lut.getTransmittanceLUTTexture() && !!lut.getMultiScatteringLUTTexture();
}


/**
 * メッシュ系 material の大気ライティング (PHYSICAL/SIMPLE の物理ライティング) が
 * 有効かどうかを判定する。shader の `u_atmosphere_active` に対応する。
 *
 * - `atmosphere` 未設定 → `false` (大気は計算されない / 効果なし)
 * - 環境シェーダー OFF・fp16 非対応 → `false` (LUT 更新が止まるので stale
 *   データで計算しない)
 * - 品質 `minimal` → `false` (per-pixel の LUT タップを削る)
 * - HDR パイプラインが張られない (`RenderEffects.hdr_mode` が OFF) → `false`。
 *   大気ライティングの出力はトーンマップを前提にした物理値なので、LDR 直描画では
 *   大気なしと同じ固定ライティングにする
 *
 * `false` の material は時刻非依存の固定ライティング (OFF モード相当) で描画される。
 * 水面はこの判定を使わず、LDR 直描画でも LUT で照らす。水面は {@link isAtmosphereLUTReady} を使う。
 *
 * @param atmosphere  判定対象の大気。未設定なら `undefined`
 * @returns 大気ライティングが有効なら `true`
 * @internal
 */
export function isAtmosphereLightingEnabled( atmosphere: Atmosphere | undefined ): boolean
{
    return atmosphere !== undefined
        && atmosphere.isEnvironmentActive()
        && atmosphere.quality_features.mesh_lighting
        && atmosphere.isHDRPipelineActive();
}


/**
 * LDR 直描画 (HDR ポストプロセス無効) かどうかを取得する。
 *
 * Viewer は環境シェーダー無効時 (大気なし含む) に PostProcessPipeline を無効化し
 * canvas へ直接描画する。このとき tonemap パスが走らないため、linear HDR を
 * 出力しているマテリアルは u_ldr_output を見て sRGB に再エンコードする必要がある。
 *
 * @param viewer  大気/太陽/月の状態を保持する Viewer
 * @returns LDR 直描画なら `true`
 * @internal
 */
export function isLDROutput( viewer: Viewer ): boolean
{
    return !( viewer.post_process_pipeline?.enabled );
}


/**
 * LDR 直描画で material が使う露光を取得する。
 *
 * 露出は HDR パイプラインでは tonemap が掛けるが、LDR 直描画では tonemap パスが
 * 走らないため material 側で掛ける。利用者指定分と大気由来のシーン露出の積で、
 * {@link PostProcessPipeline.effective_exposure} と同値。
 *
 * @param viewer  大気とパイプラインを保持する Viewer
 * @internal
 */
export function resolveLDRExposure( viewer: Viewer ): number
{
    // 持ち主の RenderEffects から読む。パイプラインへは HDR のフレームでしか同期されない
    // ので、そちらを読むと LDR 直描画で設定が反映されず、HDR → LDR の切替で値が凍る。
    const tonemap_exposure = viewer.render_effects?.tonemap_exposure ?? 1.0;
    return tonemap_exposure * AtmosphereExposure.resolveSceneExposure( viewer.atmosphere );
}


/**
 * 指定モードに対応するシェーダーのマクロ (名前から値。値は `""`)
 *
 * INHERIT と AUTO は {@link resolveEffectiveMode} で展開される。
 * 各パイプラインの `definesOf` から呼ぶ。
 *
 * 展開されるマクロ:
 * - PHYSICAL → `ATMOSPHERE_PHYSICAL`
 * - SIMPLE   → `ATMOSPHERE_SIMPLE`
 * - OFF      → `ATMOSPHERE_OFF`
 * - has_normal → `HAS_NORMAL`
 *
 * @param mode       Scene が指定したライティングモード
 * @param has_normal メッシュが NORMAL 属性を持つか (AUTO の解決に使う)
 * @param viewer     INHERIT 解決時に global default を参照する viewer
 *
 * @internal
 */
export function atmosphereDefines(
    mode: AtmosphereLightingMode,
    has_normal: boolean,
    viewer?: Viewer ): { [name: string]: string }
{
    const defines: { [name: string]: string } = {};
    switch ( resolveEffectiveMode( mode, has_normal, viewer ) ) {
    case AtmosphereLightingMode.PHYSICAL: defines.ATMOSPHERE_PHYSICAL = ""; break;
    case AtmosphereLightingMode.SIMPLE:   defines.ATMOSPHERE_SIMPLE = "";   break;
    case AtmosphereLightingMode.OFF:      defines.ATMOSPHERE_OFF = "";      break;
    }
    if ( has_normal ) {
        defines.HAS_NORMAL = "";
    }
    return defines;
}


/**
 * メッシュの法線に関する能力。{@link resolveEffectiveMode} に渡す。
 *
 * @internal
 */
export interface MeshLightingCapability {
    /**
     * 法線が無くても PHYSICAL を実行できるか (点群は天頂方向の擬似法線を使う)。
     * `false` (既定) なら明示指定の PHYSICAL も SIMPLE へ降格する。
     */
    pseudo_normal?: boolean;
}


/**
 * INHERIT / AUTO を解決した実効モードを返す。
 * それ以外はそのまま。PHYSICAL × 法線不在のメッシュは SIMPLE に降格する。
 *
 * 解決は 2 段階で、それぞれ意味が異なる:
 * 1. INHERIT → {@link Atmosphere.default_lighting_mode} を採用する
 *    (= Atmosphere.setDefaultLightingMode による全体まとめ変更に追随)。
 *    viewer / atmosphere が無いときは AUTO とみなす。
 * 2. AUTO → has_normal で PHYSICAL / SIMPLE に分岐する (エンジンによる自動判定)
 *
 * `has_normal` と「PHYSICAL を実行できるか」は別物である点に注意。点群は実法線を
 * 持たないので AUTO は SIMPLE に解決されるが、明示指定の PHYSICAL は擬似法線で
 * 実行できるため `capability.pseudo_normal` で降格を止める。
 *
 * @param mode       Scene が指定したライティングモード
 * @param has_normal メッシュが NORMAL 属性を持つか (AUTO の解決に使う)
 * @param viewer     INHERIT 解決時に global default を参照する viewer
 * @param capability 法線に関するメッシュ側の能力
 *
 * @internal
 */
export function resolveEffectiveMode(
    mode: AtmosphereLightingMode,
    has_normal: boolean,
    viewer?: Viewer,
    capability?: MeshLightingCapability ): AtmosphereLightingMode
{
    let m = mode;

    // ステップ 1: INHERIT なら viewer.atmosphere の global default に従う。
    // default 側に INHERIT は設定できない (setDefaultLightingMode が拒否する) が、
    // 万一入っていても無限に辿らないようここで AUTO にフォールバックする。
    if ( m === AtmosphereLightingMode.INHERIT ) {
        const fallback = viewer?.atmosphere?.default_lighting_mode ?? AtmosphereLightingMode.AUTO;
        m = ( fallback === AtmosphereLightingMode.INHERIT ) ? AtmosphereLightingMode.AUTO : fallback;
    }

    // ステップ 2: AUTO なら has_normal で分岐する
    if ( m === AtmosphereLightingMode.AUTO ) {
        return has_normal ? AtmosphereLightingMode.PHYSICAL : AtmosphereLightingMode.SIMPLE;
    }
    if ( m === AtmosphereLightingMode.PHYSICAL && !has_normal && !capability?.pseudo_normal ) {
        return AtmosphereLightingMode.SIMPLE;
    }
    return m;
}

