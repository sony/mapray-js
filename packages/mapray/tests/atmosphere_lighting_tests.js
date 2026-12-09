import * as AtmosphereLighting from "../dist/es/AtmosphereLighting";
import { AtmosphereLightingMode } from "../dist/es/AtmosphereLighting";
import Atmosphere from "../dist/es/Atmosphere";
import { stageValuesOf } from "./helpers/stage_uniforms";
import { SHARED_BLOCK_ENTRIES } from "../dist/es/StageBlocks";
import Tiles3DMaterial from "../dist/es/3dtiles/Tiles3DMaterial";
import Tiles3DPipeline from "../dist/es/3dtiles/Tiles3DPipeline";
import GeoMath from "../dist/es/GeoMath";
import GpuTexture from "../dist/es/gpu/GpuTexture";
import UniformBufferFormat from "../dist/es/gpu/UniformBufferFormat";
import * as AtmosphereUniforms from "../dist/es/AtmosphereUniforms";
import Sun from "../dist/es/Sun";
import Moon from "../dist/es/Moon";
import * as ParameterRouting from "../dist/es/ParameterRouting";
import { withLogger, collectLogs } from "./helpers/logs";
import { DIGITS_TRIG } from "./helpers/numeric";
import { textureUnitNames } from "./helpers/texture";


// --- atmosphereValues ほか、ステージごとのブロックの値を作る関数 --------------------
//
// GL コンテキスト不要で検証できる範囲: uniform 名 → 値の対応と、
// 毎呼び出しで配列を生成しない (事前確保バッファ/定数を再利用する) こと。


/** 値を作る関数が返した値を、GLSL から見える形で `calls` に残す */
function recordUniforms( calls, format, values ) {
    for ( const [ name, value ] of Object.entries( values ) ) {
        const uniform = format.uniforms.find( u => u.name === name );
        if ( uniform === undefined ) throw new Error( `${name} is not in the uniform block` );
        calls[name] = uniform.type === UniformBufferFormat.UniformType.BOOL ? value !== 0 : value;
    }
}

function createRecordingMaterial() {
    const calls = {};
    // texture unit → bind されたテクスチャ。AP / Transmittance / MS の bind 先を検証する。
    const textures = {};
    return {
        calls,
        textures,
        setBoolean( name, value ) { calls[name] = value; },
        setInteger( name, value ) { calls[name] = value; },
        setFloat( name, value ) { calls[name] = value; },
        setVector2( name, value ) { calls[name] = value; },
        setVector3( name, value ) { calls[name] = value; },
        setVector4( name, value ) { calls[name] = value; },
        setMatrix3( name, value ) { calls[name] = Array.from( value ); },
        // 送った値を uniform の型で読む。BOOL は GLSL の bool として真偽に戻す
        sendUniforms( format, values ) { recordUniforms( calls, format, values ); },
        // LUT は GpuTexture、マテリアルのフォールバックは生のテクスチャ。取り違えると実 GL ではバインドできない
        bindTexture2D( unit, texture ) {
            if ( texture instanceof GpuTexture ) throw new Error( `bindTexture2D got a GpuTexture on unit ${unit}` );
            textures[unit] = texture;
        },
        bindGpuTexture( unit, texture ) {
            if ( !( texture instanceof GpuTexture ) ) throw new Error( `bindGpuTexture got a raw texture on unit ${unit}` );
            textures[unit] = texture;
        },
    };
}

/** LUT のテクスチャの代わり。`AtmosphereLUT` の取得は GpuTexture を返す */
function fakeGpuTexture( name ) {
    return Object.assign( Object.create( GpuTexture.prototype ), { name } );
}

const IDENTITY = [ 1, 0, 0, 0,  0, 1, 0, 0,  0, 0, 1, 0,  0, 0, 0, 1 ];

/**
 * 大気と LDR 出力のブロックの値を作り、`material.calls` に残す
 *
 * ldr_output は stage 単位の値。既定は LDR 直描画の stage 相当として true。
 */
function bindAtmosphere( material, viewer, view_to_gocs, ldr_output = true )
{
    const stage = { viewer, view_to_gocs, ldr_output };
    recordUniforms( material.calls, AtmosphereUniforms.ATMOSPHERE_BLOCK, AtmosphereLighting.atmosphereValues( stage ) );
    recordUniforms( material.calls, AtmosphereUniforms.LDR_OUTPUT_BLOCK, AtmosphereLighting.ldrOutputValues( stage, ldr_output ) );
}

/** Sky-View のブロックの値を作り、`material.calls` に残す */
function bindSkyView( material, atmosphere )
{
    recordUniforms( material.calls, AtmosphereUniforms.SKY_VIEW_BLOCK, AtmosphereLighting.skyViewValues( { viewer: { atmosphere } } ) );
}

// atmosphereValues が触る範囲だけを持つ最小の viewer スタブ。
// HDR パイプライン未生成 (= LDR 直描画) の Viewer に相当する。
function createViewerStub( extra = {} ) {
    return {
        post_process_pipeline: null,
        canvas_element: { width: 800, height: 600 },
        moon: new Moon(),
        ...extra,
    };
}


test( "atmosphereValues binds safe defaults when viewer has no atmosphere and no sun", () => {
    const material = createRecordingMaterial();
    bindAtmosphere( material, createViewerStub(), IDENTITY );

    expect( material.calls["u_use_aerial_perspective_lut"] ).toBe( false );
    expect( material.calls["u_atmosphere_active"] ).toBe( false );
    expect( material.calls["u_sun_illuminance"] ).toBeCloseTo( 1.0 );
    expect( material.calls["u_moon_illuminance"] ).toBeCloseTo( 0.0 );
    expect( Array.from( material.calls["u_moon_dir_gocs"] ) ).toEqual( [ 0.0, 0.0, 1.0 ] );
    expect( Array.from( material.calls["u_sun_dir_gocs"] ) ).toEqual( [ 0.0, 0.0, 1.0 ] );
    expect( material.calls["u_bottom_radius_km"] ).toBeCloseTo( 6378.137 );
    expect( material.calls["u_top_radius_km"] ).toBeCloseTo( 6478.137 );
} );


test( "atmosphereValues reuses preallocated vectors across calls (no per-call array literals)", () => {
    const material = createRecordingMaterial();

    bindAtmosphere( material, createViewerStub(), IDENTITY );
    const first_moon_dir = material.calls["u_moon_dir_gocs"];
    const first_sun_dir  = material.calls["u_sun_dir_gocs"];

    bindAtmosphere( material, createViewerStub(), IDENTITY );

    // 既定方向は事前確保された同一インスタンスが再利用される。
    expect( material.calls["u_moon_dir_gocs"] ).toBe( first_moon_dir );
    expect( material.calls["u_sun_dir_gocs"] ).toBe( first_sun_dir );
} );


test( "atmosphereValues passes the moon direction vector through without copying", () => {
    const material = createRecordingMaterial();
    const moon = new Moon();
    moon.setMoonDirection( GeoMath.createVector3( [ 0.0, 1.0, 0.0 ] ) );
    const moon_direction = moon.moon_direction;
    // 照度は Moon の 1 値から読む (Atmosphere からではない)。
    const viewer = createViewerStub( { atmosphere: new Atmosphere(), moon } );

    bindAtmosphere( material, viewer, IDENTITY );

    expect( material.calls["u_moon_dir_gocs"] ).toBe( moon_direction );
    expect( material.calls["u_moon_illuminance"] ).toBeCloseTo( 0.05 );
} );


// --- atmosphereValues (空気遠近 LUT が有効な側) --------------------
//
// LUT が焼けているときに通る経路。AtmosphereLUT は実 GL が要るので、
// atmosphereValues が読むアクセサだけを持つ偽 LUT を Atmosphere へ差し込む。
// 実 Atmosphere を使うので、可視性・品質・空気遠近の強さの判定は本物が動く。
// WebGL を直接呼ぶ描画では texunit を指定して LUT をバインドする。記録する描画はフレーム共通のバインドグループを使う。

const AP_TEXTURE    = fakeGpuTexture( "aerial" );
const TRANS_TEXTURE = fakeGpuTexture( "transmittance" );
const MS_TEXTURE    = fakeGpuTexture( "multi_scattering" );

function createFakeLUT() {
    return {
        getAerialPerspectiveLUTTexture: () => AP_TEXTURE,
        getTransmittanceLUTTexture:     () => TRANS_TEXTURE,
        getMultiScatteringLUTTexture:   () => MS_TEXTURE,
        getAPLayerCount: () => 32,
        getAPTileWidth:  () => 34,
        getAPCols:       () => 8,
        getAPRows:       () => 4,
        getMaxDistanceM: () => 987654.0,
        getSunIlluminance: () => 1.25,
        getBottomRadiusKm: () => 6378.137,
        getTopRadiusKm:    () => 6438.137,
    };
}

/** LUT を焼き終えた大気を持つ viewer スタブ */
function createLitViewerStub( extra = {} ) {
    const atmosphere = new Atmosphere();
    atmosphere._lut = createFakeLUT();
    return createViewerStub( {
        atmosphere,
        sun: { sun_direction: GeoMath.createVector3( [ 1.0, 0.0, 0.0 ] ) },
        ...extra,
    } );
}

// カメラは GOCS 原点から +Z へ 7000 km。view_to_gocs の平行移動成分だけが読まれる。
const CAMERA_MATRIX = [ 1, 0, 0, 0,  0, 1, 0, 0,  0, 0, 1, 0,  0, 0, 7000000, 1 ];

test( "atmosphereValues enables the aerial perspective LUT and sends its atlas layout", () => {
    const material = createRecordingMaterial();
    bindAtmosphere( material, createLitViewerStub(), CAMERA_MATRIX );

    expect( material.calls["u_use_aerial_perspective_lut"] ).toBe( true );
    // アトラス構成は LUT の値がそのまま (layers, tile_width, cols, rows) の順で入る。
    expect( Array.from( material.calls["u_ap_atlas"] ) ).toEqual( [ 32, 34, 8, 4 ] );
    // 視程は設定値ではなく LUT が実際に使った最大距離。
    expect( material.calls["u_aerial_distance"] ).toBeCloseTo( 987654.0 );
    expect( material.calls["u_aerial_lut_blend"] ).toBeCloseTo( 1.0 );
} );


test( "atmosphereValues sends the sun and the radii of the transmittance LUT", () => {
    const material = createRecordingMaterial();
    // 偽の LUT が返す 1.25 と違う値にして、照度を Sun から読むことを見分ける。
    const viewer = createLitViewerStub( { sun: { sun_direction: GeoMath.createVector3( [ 1.0, 0.0, 0.0 ] ), illuminance: 0.6 } } );
    bindAtmosphere( material, viewer, CAMERA_MATRIX );

    expect( material.calls["u_sun_illuminance"] ).toBeCloseTo( 0.6 );
    expect( material.calls["u_bottom_radius_km"] ).toBeCloseTo( 6378.137 );
    expect( material.calls["u_top_radius_km"] ).toBeCloseTo( 6438.137 );
    expect( Array.from( material.calls["u_sun_dir_gocs"] ) ).toEqual( [ 1.0, 0.0, 0.0 ] );
    expect( material.calls["u_atmosphere_active"] ).toBe( true );
} );


test( "atmosphereValues passes the camera position and canvas size for the AP lookup", () => {
    const material = createRecordingMaterial();
    bindAtmosphere( material, createLitViewerStub(), CAMERA_MATRIX );

    expect( Array.from( material.calls["u_lut_camera_position"] ) ).toEqual( [ 0, 0, 7000000 ] );
    expect( Array.from( material.calls["u_screen_size"] ) ).toEqual( [ 800, 600 ] );
} );


test( "atmosphereValues reuses the atlas buffer across calls", () => {
    const material = createRecordingMaterial();
    const viewer = createLitViewerStub();

    bindAtmosphere( material, viewer, CAMERA_MATRIX );
    const first_atlas = material.calls["u_ap_atlas"];
    const first_cam   = material.calls["u_lut_camera_position"];

    bindAtmosphere( material, viewer, CAMERA_MATRIX );

    expect( material.calls["u_ap_atlas"] ).toBe( first_atlas );
    expect( material.calls["u_lut_camera_position"] ).toBe( first_cam );
} );


test( "hiding the ground turns the aerial perspective off but keeps the direct lighting LUTs", () => {
    const material = createRecordingMaterial();
    const viewer = createLitViewerStub();
    viewer.atmosphere.setGroundVisibility( false );

    bindAtmosphere( material, viewer, CAMERA_MATRIX );

    expect( material.calls["u_use_aerial_perspective_lut"] ).toBe( false );
    // 太陽ディスクと同じ Transmittance / MS は地表非表示でも読まれる。
    expect( Array.from( material.calls["u_sun_dir_gocs"] ) ).toEqual( [ 1.0, 0.0, 0.0 ] );
} );


test( "the minimal quality preset keeps the LUTs bound but closes the lighting gate", () => {
    const material = createRecordingMaterial();
    const viewer = createLitViewerStub();
    viewer.atmosphere.setQuality( "minimal" );

    bindAtmosphere( material, viewer, CAMERA_MATRIX );

    expect( material.calls["u_atmosphere_active"] ).toBe( false );
    // 水面と太陽・月のディスクは minimal でも LUT で減光する
    expect( material.calls["u_atmosphere_lut_ready"] ).toBe( true );
    expect( material.calls["u_use_aerial_perspective_lut"] ).toBe( false );
    expect( Array.from( material.calls["u_sun_dir_gocs"] ) ).toEqual( [ 1.0, 0.0, 0.0 ] );
} );


test( "without the HDR pipeline the mesh lighting gate closes but the LUTs stay ready", () => {
    const material = createRecordingMaterial();
    const viewer = createLitViewerStub();
    viewer.atmosphere.isHDRPipelineActive = () => false;   // RenderEffects.hdr_mode が OFF

    bindAtmosphere( material, viewer, CAMERA_MATRIX );

    expect( material.calls["u_atmosphere_active"] ).toBe( false );
    expect( material.calls["u_atmosphere_lut_ready"] ).toBe( true );
} );


test( "isAtmosphereLUTReady needs an active environment and both the transmittance and multiple scattering LUTs", () => {
    const ready = lut_patch => {
        const viewer = createLitViewerStub();
        Object.assign( viewer.atmosphere._lut, lut_patch );
        return AtmosphereLighting.isAtmosphereLUTReady( viewer.atmosphere );
    };
    expect( ready( {} ) ).toBe( true );
    expect( ready( { getTransmittanceLUTTexture: () => null } ) ).toBe( false );
    expect( ready( { getMultiScatteringLUTTexture: () => null } ) ).toBe( false );
    expect( AtmosphereLighting.isAtmosphereLUTReady( undefined ) ).toBe( false );

    const inactive = createLitViewerStub();
    inactive.atmosphere.isEnvironmentActive = () => false;
    expect( AtmosphereLighting.isAtmosphereLUTReady( inactive.atmosphere ) ).toBe( false );
} );


// 最初の LUT を計算する前のフレームはテクスチャが無い。バインドしていないユニットを透過率 0 として読むと、
// 水面と太陽・月のディスクが 1 フレーム黒くなる。
test( "before the first LUT, u_atmosphere_lut_ready is false and the disc radii are the ones u_atmosphere falls back to", () => {
    const viewer = createLitViewerStub();
    Object.assign( viewer.atmosphere._lut, { getTransmittanceLUTTexture: () => null, getMultiScatteringLUTTexture: () => null } );

    const material = createRecordingMaterial();
    bindAtmosphere( material, viewer, CAMERA_MATRIX );
    expect( material.calls["u_atmosphere_lut_ready"] ).toBe( false );

    const disc = createRecordingMaterial();
    recordUniforms( disc.calls, AtmosphereUniforms.SUN_DISC_BLOCK,
                    AtmosphereLighting.sunDiscValues( { viewer, view_to_gocs: CAMERA_MATRIX } ) );
    AtmosphereLighting.bindSunDiscTransmittanceTo( disc, viewer.atmosphere, 3 );
    // シェーダは u_atmosphere_lut_ready が偽のとき半径を読まない
    expect( disc.calls ).toEqual( {
        u_atmosphere_lut_ready: false,
        u_bottom_radius_km:     material.calls["u_bottom_radius_km"],
        u_top_radius_km:        material.calls["u_top_radius_km"],
    } );
    expect( disc.textures ).toEqual( {} );
} );


test( "sunDiscValues gives u_sun_disc the LUT flag, the LUT radii and the camera height, and bindSunDiscTransmittanceTo binds the LUT", () => {
    const viewer = createLitViewerStub();
    const disc = createRecordingMaterial();
    recordUniforms( disc.calls, AtmosphereUniforms.SUN_DISC_BLOCK,
                    AtmosphereLighting.sunDiscValues( { viewer, view_to_gocs: CAMERA_MATRIX } ) );
    AtmosphereLighting.bindSunDiscTransmittanceTo( disc, viewer.atmosphere, 3 );

    expect( disc.calls["u_atmosphere_lut_ready"] ).toBe( true );
    expect( disc.calls["u_bottom_radius_km"] ).toBeCloseTo( 6378.137 );
    expect( disc.calls["u_top_radius_km"] ).toBeCloseTo( 6438.137 );
    expect( disc.calls["u_camera_height_km"] ).toBeCloseTo( 7000 );
    // カメラの位置は u_view が持つ
    expect( AtmosphereUniforms.SUN_DISC_BLOCK.get( "u_camera_position" ) ).toBeUndefined();
    expect( disc.textures[3] ).toBe( TRANS_TEXTURE );
} );


test( "atmosphereValues binds no LUT texture", () => {
    const material = createRecordingMaterial();
    bindAtmosphere( material, createLitViewerStub(), CAMERA_MATRIX );

    expect( material.calls["u_use_aerial_perspective_lut"] ).toBe( true );
    expect( material.textures ).toEqual( {} );
} );


test( "atmosphereValues disables the aerial perspective when no LUT is available", () => {
    const material = createRecordingMaterial();
    bindAtmosphere( material, createViewerStub(), IDENTITY );

    expect( material.calls["u_use_aerial_perspective_lut"] ).toBe( false );
    expect( material.textures ).toEqual( {} );
} );


test( "the ldr_output option overrides the viewer-derived value", () => {
    const material = createRecordingMaterial();
    const viewer = createLitViewerStub();

    bindAtmosphere( material, viewer, CAMERA_MATRIX, false );    // 鏡像ステージは常に linear

    expect( material.calls["u_ldr_output"] ).toBe( false );
} );


/**
 * B3D と同じ受け方 (影あり・点光源なし) のブロックの値を、ステージの値の表から `material.calls` に残す
 *
 * 新しいステージを作るので、表も新しく値を計算する。
 */
function receiveStage( material, viewer )
{
    const stage = { viewer, view_to_gocs: CAMERA_MATRIX, gocs_to_view: CAMERA_MATRIX, ldr_output: false, punctual_grid: null };
    for ( const entry of [ SHARED_BLOCK_ENTRIES.atmosphere, SHARED_BLOCK_ENTRIES.ldr_output, SHARED_BLOCK_ENTRIES.shadow ] ) {
        recordUniforms( material.calls, entry.format, stageValuesOf( stage, entry ) );
    }
    return stage;
}


test( "the receiver lighting takes u_ldr_output from the stage, not from the viewer", () => {
    const material = createRecordingMaterial();
    // LDR 直描画の viewer (isLDROutput は true) を、鏡像ステージ相当
    // (ldr_output=false のステージ) から描く状況。
    const stage = receiveStage( material, createLitViewerStub() );

    expect( AtmosphereLighting.isLDROutput( stage.viewer ) ).toBe( true );
    expect( material.calls["u_ldr_output"] ).toBe( false );
} );


test( "the receiver lighting binds the atmosphere's building reflectance limit in each stage", () => {
    const material = createRecordingMaterial();
    const viewer = createLitViewerStub();

    receiveStage( material, viewer );
    expect( material.calls["u_building_reflectance_limit"] ).toBeCloseTo( 0.8 );

    viewer.atmosphere.setBuildingReflectanceLimit( 0.55 );
    receiveStage( material, viewer );
    expect( material.calls["u_building_reflectance_limit"] ).toBeCloseTo( 0.55 );
} );


// 負だと照明の符号が反転し、負の輝度は指数トーンマップのガンマで NaN になる。float32 で有限でない値
// (NaN、無限大、float32 に収まらない値) は既定値で描く。

test.each( [
    [ "setAmbient",                  -0.5,             "u_ambient",                    0.0 ],
    [ "setAmbient",                  NaN,              "u_ambient",                    1.0 ],
    [ "setAmbient",                  Number.MAX_VALUE, "u_ambient",                    1.0 ],
    [ "setGroundLightingExposure",   -1.0,             "u_ground_exposure",            0.0 ],
    [ "setGroundLightingExposure",   NaN,              "u_ground_exposure",            0.45 ],
    [ "setGroundLightingExposure",   Infinity,         "u_ground_exposure",            0.45 ],
    [ "setBuildingReflectanceLimit", -0.2,             "u_building_reflectance_limit", 0.0 ],
    [ "setBuildingReflectanceLimit", NaN,              "u_building_reflectance_limit", 0.8 ],
    [ "setBuildingReflectanceLimit", Infinity,         "u_building_reflectance_limit", 0.8 ],
    [ "setAerialPerspectiveBlend",   3.0,              "u_aerial_lut_blend",           1.0 ],
] )( "atmosphereValues binds %s(%p) to %s as the nearest value rendering can compute", ( setter, value, uniform, expected ) => {
    const material = createRecordingMaterial();
    const viewer = createLitViewerStub();
    viewer.atmosphere[setter]( value );

    bindAtmosphere( material, viewer, CAMERA_MATRIX );

    expect( material.calls[uniform] ).toBe( expected );
} );

// 想定範囲の外でも計算できる値は、そのまま描いて見た目で分かるようにする。
test.each( [
    [ "setAmbient",                  25.0, "u_ambient" ],
    [ "setGroundLightingExposure",   7.5,  "u_ground_exposure" ],
    [ "setBuildingReflectanceLimit", 1.5,  "u_building_reflectance_limit" ],
    [ "setAmbient",                  1e30, "u_ambient" ],
] )( "atmosphereValues binds %s(%p) to %s as given", ( setter, value, uniform ) => {
    const material = createRecordingMaterial();
    const viewer = createLitViewerStub();
    viewer.atmosphere[setter]( value );

    bindAtmosphere( material, viewer, CAMERA_MATRIX );

    expect( material.calls[uniform] ).toBe( value );
} );

test.each( [
    [ "setAmbient",                  -0.5, "Atmosphere.setAmbient()" ],
    [ "setGroundLightingExposure",   NaN,  "Atmosphere.setGroundLightingExposure()" ],
    [ "setBuildingReflectanceLimit", -0.2, "Atmosphere.setBuildingReflectanceLimit()" ],
] )( "atmosphereValues logs %s(%p) once as an invalid_value warning", ( setter, value, feature ) => {
    const material = createRecordingMaterial();
    const viewer = createLitViewerStub();
    const atmosphere = viewer.atmosphere;
    const log_viewer = withLogger();
    atmosphere.attach( log_viewer );
    const logs = collectLogs( log_viewer );
    atmosphere[setter]( value );

    bindAtmosphere( material, viewer, CAMERA_MATRIX );
    bindAtmosphere( material, viewer, CAMERA_MATRIX );

    expect( logs.map( item => [ item.code, item.level, item.feature, item.target ] ) )
        .toEqual( [ [ "invalid_value", "warning", feature, atmosphere ] ] );
} );


test( "Tiles3DMaterial texture units are pairwise distinct", () => {
    // 同じ unit を 2 つの sampler が共有すると後勝ちで壊れる。
    const table = Tiles3DPipeline.textureUnitsOf( Tiles3DPipeline.variantOf( Tiles3DPipeline.materialBitsOf( { has_normal: true, use_punctual_grid: true } ) ) );
    const units = textureUnitNames( table ).map( name => table.require( name ) );
    expect( units.length ).toBe( 12 );
    expect( new Set( units ).size ).toBe( units.length );
    // ユニットの番号は WebGL2 の MAX_COMBINED_TEXTURE_IMAGE_UNITS の下限 32 に収まる。
    for ( const unit of units ) {
        expect( unit ).toBeGreaterThanOrEqual( 0 );
        expect( unit ).toBeLessThan( 32 );
    }
} );


// --- resolveEffectiveMode / atmosphereDefines / isLDROutput ---------------
//
// いずれも GL を触らない静的ヘルパ。viewer は必要なプロパティだけを持つ
// 素のオブジェクトで代用する。

const Mode = AtmosphereLightingMode;

function viewerWithDefaultMode( mode ) {
    return { atmosphere: { default_lighting_mode: mode } };
}


test( "resolveEffectiveMode keeps an explicit mode as-is when the mesh has normals", () => {
    for ( const mode of [ Mode.PHYSICAL, Mode.SIMPLE, Mode.OFF ] ) {
        expect( AtmosphereLighting.resolveEffectiveMode( mode, true ) ).toBe( mode );
    }
} );

test( "resolveEffectiveMode downgrades PHYSICAL to SIMPLE for a mesh without normals", () => {
    expect( AtmosphereLighting.resolveEffectiveMode( Mode.PHYSICAL, false ) ).toBe( Mode.SIMPLE );
} );

test( "resolveEffectiveMode keeps PHYSICAL for a pseudo-normal mesh (point cloud)", () => {
    // 点群は実法線を持たないが天頂方向の擬似法線で PHYSICAL を実行できる。
    const caps = { pseudo_normal: true };
    expect( AtmosphereLighting.resolveEffectiveMode( Mode.PHYSICAL, false, undefined, caps ) ).toBe( Mode.PHYSICAL );
    expect( AtmosphereLighting.resolveEffectiveMode( Mode.INHERIT, false, viewerWithDefaultMode( Mode.PHYSICAL ), caps ) )
        .toBe( Mode.PHYSICAL );
} );

test( "pseudo_normal does not turn AUTO into PHYSICAL", () => {
    // AUTO はあくまで has_normal による自動判定なので、擬似法線があっても SIMPLE のまま。
    const caps = { pseudo_normal: true };
    expect( AtmosphereLighting.resolveEffectiveMode( Mode.AUTO, false, undefined, caps ) ).toBe( Mode.SIMPLE );
    expect( AtmosphereLighting.resolveEffectiveMode( Mode.INHERIT, false, viewerWithDefaultMode( Mode.AUTO ), caps ) )
        .toBe( Mode.SIMPLE );
} );

test( "resolveEffectiveMode leaves SIMPLE and OFF untouched for a mesh without normals", () => {
    expect( AtmosphereLighting.resolveEffectiveMode( Mode.SIMPLE, false ) ).toBe( Mode.SIMPLE );
    expect( AtmosphereLighting.resolveEffectiveMode( Mode.OFF, false ) ).toBe( Mode.OFF );
} );

test( "resolveEffectiveMode resolves AUTO by has_normal and ignores the viewer default", () => {
    expect( AtmosphereLighting.resolveEffectiveMode( Mode.AUTO, true ) ).toBe( Mode.PHYSICAL );
    expect( AtmosphereLighting.resolveEffectiveMode( Mode.AUTO, false ) ).toBe( Mode.SIMPLE );
    // AUTO は「エンジンが決める」の意味なので、全体デフォルトには従わない
    expect( AtmosphereLighting.resolveEffectiveMode( Mode.AUTO, true, viewerWithDefaultMode( Mode.OFF ) ) ).toBe( Mode.PHYSICAL );
} );

test( "resolveEffectiveMode adopts the viewer global default for INHERIT", () => {
    // 全体まとめ変更 (setDefaultLightingMode) は INHERIT のものにだけ効く
    expect( AtmosphereLighting.resolveEffectiveMode( Mode.INHERIT, false, viewerWithDefaultMode( Mode.OFF ) ) ).toBe( Mode.OFF );
    expect( AtmosphereLighting.resolveEffectiveMode( Mode.INHERIT, true,  viewerWithDefaultMode( Mode.SIMPLE ) ) ).toBe( Mode.SIMPLE );
} );

test( "resolveEffectiveMode still downgrades a viewer default of PHYSICAL without normals", () => {
    expect( AtmosphereLighting.resolveEffectiveMode( Mode.INHERIT, false, viewerWithDefaultMode( Mode.PHYSICAL ) ) ).toBe( Mode.SIMPLE );
} );

test( "resolveEffectiveMode uses has_normal when the viewer default is AUTO", () => {
    expect( AtmosphereLighting.resolveEffectiveMode( Mode.INHERIT, true,  viewerWithDefaultMode( Mode.AUTO ) ) ).toBe( Mode.PHYSICAL );
    expect( AtmosphereLighting.resolveEffectiveMode( Mode.INHERIT, false, viewerWithDefaultMode( Mode.AUTO ) ) ).toBe( Mode.SIMPLE );
} );

test( "resolveEffectiveMode treats INHERIT as AUTO when there is no viewer or atmosphere", () => {
    expect( AtmosphereLighting.resolveEffectiveMode( Mode.INHERIT, true ) ).toBe( Mode.PHYSICAL );
    expect( AtmosphereLighting.resolveEffectiveMode( Mode.INHERIT, false ) ).toBe( Mode.SIMPLE );
    expect( AtmosphereLighting.resolveEffectiveMode( Mode.INHERIT, true, {} ) ).toBe( Mode.PHYSICAL );
} );

test( "the default chain INHERIT -> AUTO -> has_normal resolves to PHYSICAL with normals and SIMPLE without", () => {
    // scene/material 既定 = INHERIT、atmosphere 既定 = AUTO の連鎖は、
    // 法線の有無で決まる実効モードになる。
    const viewer = viewerWithDefaultMode( Mode.AUTO );
    expect( AtmosphereLighting.resolveEffectiveMode( Mode.INHERIT, true,  viewer ) ).toBe( Mode.PHYSICAL );
    expect( AtmosphereLighting.resolveEffectiveMode( Mode.INHERIT, false, viewer ) ).toBe( Mode.SIMPLE );
} );


test( "atmosphereDefines emits the macro matching the effective mode", () => {
    expect( AtmosphereLighting.atmosphereDefines( Mode.PHYSICAL, true ) ).toEqual( { ATMOSPHERE_PHYSICAL: "", HAS_NORMAL: "" } );
    expect( AtmosphereLighting.atmosphereDefines( Mode.SIMPLE, false ) ).toEqual( { ATMOSPHERE_SIMPLE: "" } );
    expect( AtmosphereLighting.atmosphereDefines( Mode.OFF, false ) ).toEqual( { ATMOSPHERE_OFF: "" } );
} );

test( "atmosphereDefines reflects the PHYSICAL downgrade for a mesh without normals", () => {
    expect( AtmosphereLighting.atmosphereDefines( Mode.PHYSICAL, false ) ).toEqual( { ATMOSPHERE_SIMPLE: "" } );
} );

test( "atmosphereDefines adds HAS_NORMAL only when the mesh has normals", () => {
    expect( AtmosphereLighting.atmosphereDefines( Mode.AUTO, true ) ).toHaveProperty( "HAS_NORMAL", "" );
    expect( AtmosphereLighting.atmosphereDefines( Mode.AUTO, false ) ).not.toHaveProperty( "HAS_NORMAL" );
} );

test( "atmosphereDefines expands INHERIT through the global default", () => {
    expect( AtmosphereLighting.atmosphereDefines( Mode.INHERIT, true, viewerWithDefaultMode( Mode.AUTO ) ) )
        .toEqual( { ATMOSPHERE_PHYSICAL: "", HAS_NORMAL: "" } );
    expect( AtmosphereLighting.atmosphereDefines( Mode.INHERIT, false, viewerWithDefaultMode( Mode.OFF ) ) )
        .toEqual( { ATMOSPHERE_OFF: "" } );
} );


test( "isLDROutput is true when no post process pipeline is present", () => {
    expect( AtmosphereLighting.isLDROutput( createViewerStub() ) ).toBe( true );
} );

test( "isLDROutput follows the pipeline enabled flag", () => {
    expect( AtmosphereLighting.isLDROutput( { post_process_pipeline: { enabled: true } } ) ).toBe( false );
    expect( AtmosphereLighting.isLDROutput( { post_process_pipeline: { enabled: false } } ) ).toBe( true );
} );


// --- 単位の不変条件 -------------------------------------------------------
//
// 表示輝度で決めた値 d は d × u_inv_ldr_exposure で HDR へ入り、tonemap の × 露出で
// d に戻る。積が 1 でないと、露出設定で星や雲や非物理地表の明るさが動く。

test( "u_inv_ldr_exposure is the inverse of the exposure the tonemap applies", () => {
    const atmosphere = new Atmosphere();
    const viewer = createViewerStub( { atmosphere } );
    const material = createRecordingMaterial();

    for ( const scale of [ 1.4, 0.7, 3.0 ] ) {
        atmosphere.setExposureScale( scale );
        recordUniforms( material.calls, AtmosphereUniforms.LDR_OUTPUT_BLOCK,
                        AtmosphereLighting.ldrOutputValues( { viewer }, false ) );
        const exposure = AtmosphereLighting.resolveLDRExposure( viewer );
        expect( exposure ).toBeCloseTo( 10.0 * scale, 6 );          // 10 × |−2|/2 × scale
        expect( material.calls["u_ldr_exposure"] ).toBeCloseTo( exposure, 9 );
        expect( material.calls["u_inv_ldr_exposure"] ).toBeCloseTo( 1.0 / ( 10.0 * scale ), 9 );
    }
} );


// パイプラインの値は HDR のフレームでしか同期されない写しなので、持ち主の RenderEffects を読む。
test( "u_inv_ldr_exposure follows the tonemap exposure of RenderEffects, not the pipeline copy", () => {
    const atmosphere = new Atmosphere();
    atmosphere.setExposureScale( 1.0 );
    const viewer = createViewerStub( { atmosphere,
                                       render_effects: { tonemap_exposure: 2.5 },
                                       post_process_pipeline: { tonemap_exposure: 7.0 } } );
    const material = createRecordingMaterial();
    bindAtmosphere( material, viewer, IDENTITY, false );
    expect( material.calls["u_inv_ldr_exposure"] ).toBeCloseTo( 1.0 / ( 2.5 * 10.0 ), 9 );
} );


test( "u_photometric_to_scene maps Sun.SOLAR_ILLUMINANCE_LUX to E_sun = 1", () => {
    const material = createRecordingMaterial();
    bindAtmosphere( material, createViewerStub(), IDENTITY );
    expect( Sun.SOLAR_ILLUMINANCE_LUX ).toBe( 128000 );
    expect( material.calls["u_photometric_to_scene"] ).toBeCloseTo( 1.0 / 128000, 15 );
    // 露出を含めない (tonemap 側で掛かる)
    const atmosphere = new Atmosphere();
    atmosphere.setExposureScale( 3.0 );
    const camera = { view_to_gocs: GeoMath.createMatrix( [ 1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,6378137,1 ] ) };
    const day = createViewerStub( { atmosphere, camera, sun: { sun_direction: [ 0, 0, 1 ] } } );
    bindAtmosphere( material, day, IDENTITY );
    expect( material.calls["u_photometric_to_scene"] ).toBeCloseTo( 1.0 / 128000, 15 );
} );


test( "u_photometric_to_scene follows the moon's night adaptation curve, independent of Moon.illuminance", () => {
    const camera = { view_to_gocs: GeoMath.createMatrix( [ 1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,6378137,1 ] ) };
    const sin_night    = -1.0;
    const sin_twilight = Math.sin( -4.5 * GeoMath.DEGREE );
    const viewerAt = ( z, extra = {} ) => createViewerStub( { atmosphere: new Atmosphere(), camera, sun: { sun_direction: [ 0, 0, z ] }, ...extra } );
    const bind = ( viewer ) => {
        const material = createRecordingMaterial();
        bindAtmosphere( material, viewer, IDENTITY );
        return material.calls["u_photometric_to_scene"] * Sun.SOLAR_ILLUMINANCE_LUX;
    };

    expect( bind( viewerAt( 1.0 ) ) ).toBeCloseTo( 1.0, 12 );
    expect( bind( viewerAt( 0.0, { sun: { sun_direction: [ 1, 0, 0 ] } } ) ) ).toBeCloseTo( 1.0, 12 );   // 地平線 (0°) はまだ昼
    expect( bind( viewerAt( sin_night ) ) ).toBeCloseTo( Moon.NIGHT_ADAPTATION_GAIN, 6 );
    // −4.5° の正解は実装の関数を使わずに仕様から求めた値。利得 G = 10^4 cd/m² / 0.5 cd/m² = 20000、
    // x = ( sin(−4.5°) − sin(−9°) ) / ( sin(0°) − sin(−9°) ) = 0.498454、t = x² (3 − 2x) = 0.497681、
    // 掛かる利得 = G^(1 − t) = 144.707052。
    const cos_twilight = Math.cos( -4.5 * GeoMath.DEGREE );
    const twilight = bind( viewerAt( 0.0, { sun: { sun_direction: [ cos_twilight, 0, sin_twilight ] } } ) );
    expect( twilight ).toBeCloseTo( 144.707052, 5 );
    expect( twilight ).toBeGreaterThan( 1.0 );
    expect( twilight ).toBeLessThan( Moon.NIGHT_ADAPTATION_GAIN );

    // 月の照度設定は使わない。月を消しても夜のランプは同じ。
    const dark_moon = new Moon();
    dark_moon.setIlluminance( 0.0 );
    expect( bind( viewerAt( sin_night, { moon: dark_moon } ) ) ).toBeCloseTo( Moon.NIGHT_ADAPTATION_GAIN, 6 );

    // 大気が無ければ利得は掛からない。
    const no_atmosphere = createViewerStub( { camera, sun: { sun_direction: [ 0, 0, sin_night ] } } );
    expect( bind( no_atmosphere ) ).toBeCloseTo( 1.0, 12 );
} );


// --- 月は 1 値 ---------------------------------------------------------------

test( "u_moon_illuminance is Moon.illuminance when the viewer has an atmosphere and a moon", () => {
    const moon = new Moon();
    moon.setIlluminance( 0.07 );
    const material = createRecordingMaterial();
    bindAtmosphere( material, createViewerStub( { atmosphere: new Atmosphere(), moon } ), IDENTITY );
    expect( material.calls["u_moon_illuminance"] ).toBeCloseTo( 0.07, 9 );
    // プリセットの moon_illuminance は Moon へ書く。読み戻しも Moon から。
    const atmosphere = new Atmosphere();
    const viewer = createViewerStub( { atmosphere, moon } );
    ParameterRouting.connect( viewer, [ atmosphere.attach( viewer ) ] );
    atmosphere.applyPreset( { moon_illuminance: 0.02 } );
    expect( moon.illuminance ).toBeCloseTo( 0.02, 9 );
    expect( atmosphere.moon_illuminance ).toBeCloseTo( 0.02, 9 );
    expect( atmosphere.parameters.moon_illuminance ).toBeCloseTo( 0.02, 9 );
} );


test( "u_moon_illuminance falls to the physical moon when the sun is up at the camera", () => {
    const moon = new Moon();
    // カメラを GOCS の +z 軸上に置く (天頂 = +z)。太陽 +z で仰角 90°、−z で −90°。
    const camera = { view_to_gocs: GeoMath.createMatrix( [ 1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,6378137,1 ] ) };
    const day   = createViewerStub( { atmosphere: new Atmosphere(), moon, camera, sun: { sun_direction: [ 0, 0, 1 ] } } );
    const night = createViewerStub( { atmosphere: new Atmosphere(), moon, camera, sun: { sun_direction: [ 0, 0, -1 ] } } );
    const material = createRecordingMaterial();
    bindAtmosphere( material, day, IDENTITY );
    expect( material.calls["u_moon_illuminance"] ).toBeCloseTo( Moon.PHYSICAL_FULL_MOON_ILLUMINANCE, 12 );
    bindAtmosphere( material, night, IDENTITY );
    expect( material.calls["u_moon_illuminance"] ).toBeCloseTo( Moon.DEFAULT_ILLUMINANCE, 12 );
    // 設定値の読み戻しは減衰させない。
    const atmosphere = day.atmosphere;
    ParameterRouting.connect( day, [ atmosphere.attach( day ) ] );
    expect( atmosphere.moon_illuminance ).toBeCloseTo( Moon.DEFAULT_ILLUMINANCE, 12 );
} );


test( "skyViewValues without a LUT closes both gates and neither binds a texture nor assigns a unit", () => {
    const material = createRecordingMaterial();
    bindSkyView( material, undefined );
    expect( material.calls["u_sky_view_active"] ).toBe( false );
    expect( material.calls["u_moon_sky_view_active"] ).toBe( false );
    // テクスチャとユニットはフレームの表がバインドする
    expect( material.calls["u_sky_view_lut"] ).toBeUndefined();
    expect( material.calls["u_moon_sky_view_lut"] ).toBeUndefined();
    expect( material.textures ).toEqual( {} );
} );


test( "skyViewValues drops a LUT that is no longer updated", () => {
    const SKY_TEXTURE = fakeGpuTexture( "sky" ), MOON_SKY_TEXTURE = fakeGpuTexture( "moon" );
    // 環境シェーダーを OFF にしても LUT のテクスチャは残る。引いてしまうと止まった
    // 時刻の空が水面の反射に映り続ける。
    const lut = {
        getSkyViewLUTTexture:     () => SKY_TEXTURE,
        getMoonSkyViewLUTTexture: () => MOON_SKY_TEXTURE,
        moon_sky_view_lut_black:  false,
        getLocalZenith:  () => [ 0, 0, 1 ],
        getLocalForward: () => [ 1, 0, 0 ],
        getLocalRight:   () => [ 0, 1, 0 ],
        getViewHeightKm: () => 6378.137,
    };
    const atmosphere = new Atmosphere();
    atmosphere._lut = lut;

    const on = createRecordingMaterial();
    bindSkyView( on, atmosphere );
    expect( on.calls["u_sky_view_active"] ).toBe( true );
    expect( on.calls["u_moon_sky_view_active"] ).toBe( true );

    atmosphere.setEnvironmentEnabled( false );
    const off = createRecordingMaterial();
    bindSkyView( off, atmosphere );
    expect( off.calls["u_sky_view_active"] ).toBe( false );
    expect( off.calls["u_moon_sky_view_active"] ).toBe( false );

    // 空と地表の両方が非表示でも焼くのをやめる。
    atmosphere.setEnvironmentEnabled( true );
    atmosphere.setSkyVisibility( false );
    atmosphere.setGroundVisibility( false );
    const hidden = createRecordingMaterial();
    bindSkyView( hidden, atmosphere );
    expect( hidden.calls["u_sky_view_active"] ).toBe( false );
    atmosphere.setSkyVisibility( true );
    atmosphere.setGroundVisibility( true );

    // RGBA16F を描けない環境も同じ扱い (LUT そのものを持てない)。
    atmosphere.setEnvironmentEnabled( true );
    atmosphere._hdr_render_target_supported = false;
    const unsupported = createRecordingMaterial();
    bindSkyView( unsupported, atmosphere );
    expect( unsupported.calls["u_sky_view_active"] ).toBe( false );
} );


test( "skyViewValues adds the moon Sky-View LUT only while it is not black", () => {
    // 月が地平線より十分下なら月の LUT は黒にクリアしたまま残る。足しても 0 なのでサンプリングさせない
    const lut = {
        getSkyViewLUTTexture:     () => fakeGpuTexture( "sky" ),
        getMoonSkyViewLUTTexture: () => fakeGpuTexture( "moon" ),
        moon_sky_view_lut_black:  true,
        getLocalZenith:  () => [ 0, 0, 1 ],
        getLocalForward: () => [ 1, 0, 0 ],
        getLocalRight:   () => [ 0, 1, 0 ],
        getViewHeightKm: () => 6378.137,
    };
    const atmosphere = new Atmosphere();
    atmosphere._lut = lut;

    const black = createRecordingMaterial();
    bindSkyView( black, atmosphere );
    expect( black.calls["u_sky_view_active"] ).toBe( true );
    expect( black.calls["u_moon_sky_view_active"] ).toBe( false );

    lut.moon_sky_view_lut_black = false;
    const lit = createRecordingMaterial();
    bindSkyView( lit, atmosphere );
    expect( lit.calls["u_moon_sky_view_active"] ).toBe( true );
} );


test( "u_sun_illuminance follows the sun whether or not the LUT is baked", () => {
    // LUT は焼く直前にこの値へ同期する (_syncLUTParameters) ので、焼いた値を読み返す
    // 必要はない。LUT 側の値を配ると、焼くのをやめた後に Sun.setIlluminance が
    // 地表にも水面にも届かなくなる。
    const atmosphere = new Atmosphere();
    atmosphere._lut = {
        getSunIlluminance: () => 5.0,
        getAerialPerspectiveLUTTexture: () => null,
        getTransmittanceLUTTexture: () => null,
        getMultiScatteringLUTTexture: () => null,
        getMaxDistanceM: () => 150000,
    };
    const sun = new Sun();
    sun.setIlluminance( 2.0 );
    const viewer = createViewerStub( { atmosphere, sun } );
    ParameterRouting.connect( viewer, [ atmosphere.attach( viewer ) ] );

    const baking = createRecordingMaterial();
    bindAtmosphere( baking, viewer, IDENTITY );
    expect( baking.calls["u_sun_illuminance"] ).toBeCloseTo( 2.0, 9 );

    atmosphere.setEnvironmentEnabled( false );
    const stopped = createRecordingMaterial();
    bindAtmosphere( stopped, viewer, IDENTITY );
    expect( stopped.calls["u_sun_illuminance"] ).toBeCloseTo( 2.0, 9 );

    sun.setIlluminance( 3.0 );
    const changed = createRecordingMaterial();
    bindAtmosphere( changed, viewer, IDENTITY );
    expect( changed.calls["u_sun_illuminance"] ).toBeCloseTo( 3.0, 9 );
} );


// --- 影の地図の光源 (u_shadow_light_select) ----------------------------------

test( "atmosphereValues passes the shadow map's light selection through to u_shadow_light_select", () => {
    const material = createRecordingMaterial();
    const select = new Float32Array( [ 0, 1 ] );
    const viewer = createViewerStub( { light_shadow: { light_select: select } } );
    bindAtmosphere( material, viewer, IDENTITY );
    expect( material.calls["u_shadow_light_select"] ).toBe( select );
} );


test( "atmosphereValues binds no shadow light for a viewer without LightShadow", () => {
    const material = createRecordingMaterial();
    bindAtmosphere( material, createViewerStub( { light_shadow: null } ), IDENTITY );
    expect( Array.from( material.calls["u_shadow_light_select"] ) ).toEqual( [ 0, 0 ] );
} );


test( "sinElevationAt is the sine of the direction's elevation at the camera position", () => {
    // カメラは北極の上空 (天頂 = +Z)。方向は仰角 30° (sin 0.5) と地平線の下 (負)
    const camera = { view_to_gocs: [ 1, 0, 0, 0,  0, 1, 0, 0,  0, 0, 1, 0,  0, 0, 6.4e6, 1 ] };
    const above = GeoMath.normalize3( [ Math.cos( 30 * GeoMath.DEGREE ), 0, Math.sin( 30 * GeoMath.DEGREE ) ], GeoMath.createVector3() );
    expect( AtmosphereLighting.sinElevationAt( { camera }, above ) ).toBeCloseTo( 0.5, DIGITS_TRIG );
    expect( AtmosphereLighting.sinElevationAt( { camera }, [ 0, 0.8, -0.6 ] ) ).toBeCloseTo( -0.6, DIGITS_TRIG );
    expect( AtmosphereLighting.sinElevationAt( {}, above ) ).toBe( -1.0 );
} );


test( "the receiver lighting turns the shadow off while the shadow map holds no light even though shadows are enabled", () => {
    const material = createRecordingMaterial();
    const light_shadow = {
        enabled: true, active: false, light_select: new Float32Array( 2 ),
        shadow_map_gpu_texture: fakeGpuTexture( "shadow_map" ),
        computeViewToShadowMatrices: ( _m, dst ) => dst,
        cascade_split_distances: new Float32Array( 4 ), cascade_texel_world_sizes: new Float32Array( 4 ),
        light_direction: [ 0, 0, -1 ], texel_size: 1, depth_bias: 0, normal_bias: 0, normal_offset_max: 1, shader_normal_offset_max: 1,
        shader_depth_bias: 0, shader_normal_bias: 0, shadow_far: 3000,
        cascade_depth_world_sizes: new Float32Array( 4 ), pcf_kernel: 3, cascade_fade_start: 0.85, shadow_debug_index: 0,
    };
    const viewer = createLitViewerStub( { light_shadow } );

    receiveStage( material, viewer );
    expect( material.calls["u_shadow_enabled"] ).toBe( false );

    light_shadow.active = true;
    receiveStage( material, viewer );
    expect( material.calls["u_shadow_enabled"] ).toBe( true );
} );
