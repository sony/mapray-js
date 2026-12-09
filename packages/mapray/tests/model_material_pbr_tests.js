// ModelMaterial の per-draw 値の供給元 (PbrMaterial) のユニットテスト。
//
// setParameters が primitive.properties の PbrMaterial から係数・テクスチャを
// 読んで uniform に流すこと、既定値の解決が glTF の既定と一致することを固定する。
import { createGLStub, StubTexture, StubRenderbuffer, StubFramebuffer } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub } from "./mocks/glenv-stub.js";

global.WebGLTexture      = StubTexture;
global.WebGLRenderbuffer = StubRenderbuffer;
global.WebGLFramebuffer  = StubFramebuffer;

import GeoMath from "../dist/es/GeoMath";
import ModelMaterial from "../dist/es/ModelMaterial";
import Scene from "../dist/es/Scene";
import FrameTextures from "../dist/es/FrameTextures";
import model_fs_code from "../dist/es/shader/model.frag";
import PbrMaterial from "../dist/es/PbrMaterial";
import { AtmosphereLightingMode } from "../dist/es/AtmosphereLighting";
import ResourceCache from "../dist/es/ResourceCache";
import Texture from "../dist/es/Texture";
import { fakeTexture } from "./helpers/texture";
import { recordDrawOverSentinel } from "./helpers/shadow_stage";
import { attachStageUniforms, stageValuesOf } from "./helpers/stage_uniforms";
import { SHARED_BLOCK_ENTRIES } from "../dist/es/StageBlocks";
import ModelPipeline from "../dist/es/ModelPipeline";


// --- ヘルパー ---------------------------------------------------------

/** スタブ GL で ModelMaterial を作る (シェーダーは常にリンク成功する) */
function createMaterial( options = {} )
{
    const stub = createGLStub();
    const glenv = createGLEnvStub( stub );
    return new ModelMaterial( glenv, {
        atmosphere_lighting_mode: AtmosphereLightingMode.OFF,
        has_normal: true,
        ...options,
    } );
}


/**
 * エンコーダと同じく記録の中で `draw` を呼び、描画の時点の描画ごとの uniform を返す
 *
 * `uniform` は GPU が受け取る値 (float は f32、`"i32"` は整数)、`mat3` は vec4 に詰めた列から 9 要素を読む。
 * 本番の描画ごとの領域は前の描画の値が残るので、マテリアルが送らなかった uniform は 0 ではなく undefined を返す。
 */
function recordUniforms( material, draw )
{
    const drawn = recordDrawOverSentinel( material, material.draw_uniforms, draw );
    const uniform = ( name, view ) => ( drawn.written( name ) ? drawn.uniform( name, view ) : undefined );
    return {
        textures: drawn.textures,
        uniform,
        mat3: name => uniform( name )?.filter( ( _v, i ) => i % 4 !== 3 ),
    };
}


/** 記録の中で `pbr` のプリミティブを setParameters する */
function recordParameters( material, pbr, stage = createStageMock() )
{
    return recordUniforms( material, () => material.setParameters( stage, createPrimitiveMock( pbr ) ) );
}


/** setParameters が読む分だけの RenderStage モック (SCENE ターゲット) */
function createStageMock()
{
    const identity = GeoMath.setIdentity( GeoMath.createMatrix() );
    return {
        // RenderStage.RenderTarget.SCENE (const enum のため dist では文字列に inline される)
        getRenderTarget: () => "SCENE",
        display_to_scene: 1.0,
        gocs_to_clip: identity,
        gocs_to_view: identity,
        _view_to_clip: identity,
        view_to_gocs: identity,
        getTranslucentAlpha: () => 1.0,
        getTranslucentMode: () => false,
        ldr_output: false,
        viewer: {
            atmosphere: undefined,
            canvas_element: { width: 4, height: 4 },
            sun:  { sun_direction: GeoMath.createVector3( [ 0, 0, 1 ] ), angular_diameter_degree: 0.5 },
            moon: { moon_direction: GeoMath.createVector3( [ 0, 1, 0 ] ), angular_diameter_degree: 0.5 },
            scene: { environmentTexture: () => undefined },
            getGroundOpacity: () => 1.0,
        },
        frame_textures: new FrameTextures(),
    };
}


function createPrimitiveMock( pbr_material )
{
    return {
        transform: GeoMath.setIdentity( GeoMath.createMatrix() ),
        properties: pbr_material,
    };
}


// --- 環境マップの選択 ---------------------------------------------------

/** Scene が選択中の環境マップをフレーム資源表へ登録する部分だけのモック */
function registerEnvironment( selected, registered )
{
    const texture = new StubTexture();
    const frame = new FrameTextures();
    const reported = [];
    const scene = {
        _environment_map: selected,
        hasEnvironmentMap: id => id === registered,
        _environment_map_generator: {
            getEnvironmentMap: id => ( id === registered ? { colorTexture: () => ( { handle: texture } ) } : undefined ),
        },
        _env_map_loading: new Map(),
        _reported_environment_map: null,
        log: error => { reported.push( error.toLogItem( "rendering" ) ); },
        environmentTexture: Scene.prototype.environmentTexture,
    };
    // u_use_envmap はステージの値の表が、登録の表ではなく Scene の同じ判定から作る。登録より前に計算してよい
    const stage = createStageMock();
    stage.viewer.scene = scene;
    attachStageUniforms( stage, { frame_textures_ready: false } );
    const use_envmap = stageValuesOf( stage, SHARED_BLOCK_ENTRIES.view ).u_use_envmap === 1;
    Scene.prototype.registerEnvironmentTextureTo.call( scene, frame );
    Scene.prototype.registerEnvironmentTextureTo.call( scene, frame );
    return { texture, frame, reported, use_envmap };
}


function useEnvmapFor( selected, registered )
{
    const { texture, frame, reported, use_envmap } = registerEnvironment( selected, registered );
    // エンコーダはフレームの表の env_cubemap を u_env_cubemap のユニットへバインドする
    const bound = frame.get( "env_cubemap" )?.handle === texture;
    return { use_envmap, bound, reported: reported.map( info => [ info.code, info.feature ] ) };
}


test( "ModelMaterial samples the environment map selected on the Scene", () => {
    expect( useEnvmapFor( "studio", "studio" ) ).toEqual( { use_envmap: true, bound: true, reported: [] } );
} );


test( "ModelMaterial falls back to the sky for a null or unregistered selection", () => {
    expect( useEnvmapFor( null, "studio" ) ).toEqual( { use_envmap: false, bound: false, reported: [] } );
    // 未登録の id は 2 フレーム続いても 1 回だけ通知する
    expect( useEnvmapFor( "no-such-env", "studio" ) ).toEqual( { use_envmap: false, bound: false,
                                                                 reported: [ [ "missing_reference", "environment map" ] ] } );
} );


// --- 係数の供給 --------------------------------------------------------

test( "setParameters feeds every PBR scalar from the PbrMaterial", () => {
    const material = createMaterial();

    const pbr = new PbrMaterial( {
        base_color: [0.5, 0.25, 0.125, 1.0],
        metallic:   0.25,
        roughness:  0.75,
        emissive:   [0.5, 0.25, 0.125],
        emissive_strength: 2.0,
        ior: 1.33,
        specular: 0.4,
        specular_color: [1.0, 0.5, 0.25],
    } );

    const rec = recordParameters( material, pbr );

    expect( rec.uniform( "u_base_color" ) ).toEqual( [0.5, 0.25, 0.125, 1.0] );
    expect( rec.uniform( "u_metallic" ) ).toEqual( [ 0.25 ] );
    expect( rec.uniform( "u_roughness" ) ).toEqual( [ 0.75 ] );

    // F0 の色は ((ior-1)/(ior+1))^2 * specular_color
    const base_f0 = ( ( 1.33 - 1 ) ** 2 ) / ( ( 1.33 + 1 ) ** 2 );
    expect( rec.uniform( "u_dielectric_f0_color" ) ).toEqual( [
        Math.fround( base_f0 * 1.0 ),
        Math.fround( base_f0 * 0.5 ),
        Math.fround( base_f0 * 0.25 ),
    ] );
    expect( rec.uniform( "u_specular_weight" ) ).toEqual( [ Math.fround( 0.4 ) ] );

    // emissive は emissive_strength を乗算して送る
    expect( rec.uniform( "u_emissive_factor" ) ).toEqual( [1.0, 0.5, 0.25] );
    // 露出の重みの既定は 0 (表示色)
    expect( rec.uniform( "u_emissive_exposure_weight" ) ).toEqual( [ 0.0 ] );
} );


test( "emissive_exposure_weight reaches the shader", () => {
    const pbr = new PbrMaterial( { emissive_exposure_weight: 0.25 } );
    expect( pbr.emissive_exposure_weight ).toBe( 0.25 );
    pbr.setEmissiveExposureWeight( 0.5 );
    expect( pbr.emissive_exposure_weight ).toBe( 0.5 );

    const rec = recordParameters( createMaterial(), pbr );
    expect( rec.uniform( "u_emissive_exposure_weight" ) ).toEqual( [ 0.5 ] );
} );


test( "setParameters resolves absent values to the glTF defaults", () => {
    const rec = recordParameters( createMaterial(), new PbrMaterial() );

    expect( rec.uniform( "u_base_color" ) ).toEqual( [1, 1, 1, 1] );
    expect( rec.uniform( "u_metallic" ) ).toEqual( [ 1.0 ] );
    expect( rec.uniform( "u_roughness" ) ).toEqual( [ 1.0 ] );
    expect( rec.uniform( "u_emissive_factor" ) ).toEqual( [0, 0, 0] );
    // ior 1.5 → F0 = 0.04
    expect( rec.uniform( "u_dielectric_f0_color" ) ).toEqual( [
        Math.fround( 0.04 ), Math.fround( 0.04 ), Math.fround( 0.04 ),
    ] );
    expect( rec.uniform( "u_specular_weight" ) ).toEqual( [ 1.0 ] );
} );


test( "setParameters sends the alpha cutoff for the MASK variant", () => {
    const material = createMaterial( { alpha_mode: "MASK" } );

    const pbr = new PbrMaterial( { alpha_mode: "MASK", alpha_cutoff: 0.75 } );
    const rec = recordParameters( material, pbr );

    expect( rec.uniform( "u_alpha_cutoff" ) ).toEqual( [ 0.75 ] );
} );


test( "setParameters ignores the texture and base color alpha only for OPAQUE", () => {
    const material = createMaterial( { has_texture: true } );

    const opaque = recordParameters( material, new PbrMaterial( { base_color: [1, 1, 1, 0.5] } ) );
    expect( opaque.uniform( "u_ignore_texture_alpha" ) ).toEqual( [ 1 ] );
    expect( opaque.uniform( "u_base_color" ) ).toEqual( [1, 1, 1, 1] );

    for ( const alpha_mode of [ "BLEND", "MASK" ] ) {
        const rec = recordParameters( material, new PbrMaterial( { alpha_mode, base_color: [1, 1, 1, 0.5] } ) );
        expect( rec.uniform( "u_ignore_texture_alpha" ) ).toEqual( [ 0 ] );
        expect( rec.uniform( "u_base_color" ) ).toEqual( [1, 1, 1, 0.5] );
    }
} );


// エンティティのパスは SRC_ALPHA で合成するので、アンカーの α はアルファにだけ掛ける (色にも掛けると α の 2 乗になる)
test( "OPAQUE keeps the entity translucency in the base color alpha and leaves the color as it is", () => {
    const stage = { ...createStageMock(), getTranslucentAlpha: () => 0.5, getTranslucentMode: () => true };
    const rec = recordParameters( createMaterial(), new PbrMaterial( { base_color: [1, 1, 1, 0.25] } ), stage );

    expect( rec.uniform( "u_base_color" ) ).toEqual( [1, 1, 1, 0.5] );
} );


// --- テクスチャ参照の供給 ----------------------------------------------

test( "setParameters binds the texture reference with its TEXCOORD set and UV transform", () => {
    const material = createMaterial( { has_texture: true } );

    const pbr = new PbrMaterial( {
        base_color_texture: {
            texture: fakeTexture( { handle: "base_handle" } ),
            tex_coord: 1,
            transform: { offset: [0.25, 0.5], rotation: 0, scale: [2, 4] },
        },
    } );
    const rec = recordParameters( material, pbr );

    expect( material._textures.get( "u_base_image" ).handle ).toBe( "base_handle" );
    expect( rec.uniform( "u_base_uv_set", "i32" ) ).toEqual( [ 1 ] );
    // T(offset)・R(0)・S(scale) の mat3 (column-major)。-0 は 0 と同一視する
    expect( rec.mat3( "u_base_uv_xform" ).map( v => v + 0 ) ).toEqual( [2, 0, 0, 0, 4, 0, 0.25, 0.5, 1] );
} );


test( "dispersion needs a volume, is its own variant and uploads its value", () => {
    const attrs = { POSITION: true, NORMAL: true };
    const volume = { thickness: 1, thickness_texture: null, attenuation_distance: Infinity, attenuation_color: [ 1, 1, 1 ] };
    const prism = new PbrMaterial( { transmission: 1, volume, dispersion: 0.3 } );
    const full = ModelMaterial.optionsFor( attrs, prism, "full" );
    expect( full.has_dispersion ).toBe( true );
    expect( ModelMaterial.optionsFor( attrs, new PbrMaterial( { transmission: 1, dispersion: 0.3 } ), "full" ).has_dispersion ).toBe( false );
    expect( ModelMaterial.optionsFor( attrs, new PbrMaterial( { transmission: 1, volume } ), "full" ).has_dispersion ).toBe( false );
    expect( ModelMaterial.cacheKeyFor( full ) ).not.toBe( ModelMaterial.cacheKeyFor( { ...full, has_dispersion: false } ) );

    const material = createMaterial( { has_transmission: true, has_volume: true, has_dispersion: true } );
    const stage = createStageMock();
    stage.has_scene_snapshot = true;
    stage._view_to_clip = GeoMath.setIdentity( GeoMath.createMatrix() );
    expect( recordParameters( material, prism, stage ).uniform( "u_dispersion" ) ).toEqual( [ Math.fround( 0.3 ) ] );

    const m = new PbrMaterial();
    expect( m.dispersion ).toBe( 0 );
    const v0 = m.variant_version;
    m.setDispersion( 0.5 );
    m.setDispersion( 0.8 );
    expect( m.variant_version ).toBe( v0 + 1 );
    m.setDispersion( 0 );
    expect( m.variant_version ).toBe( v0 + 2 );
} );


test( "volume needs transmission, adds the thickness sampler and uploads thickness, attenuation (0 = infinite) and the clip matrix", () => {
    const attrs = { POSITION: true, NORMAL: true };
    const volume = { thickness: 1.5, thickness_texture: { texture: fakeTexture( { handle: "th" } ), tex_coord: 1 }, attenuation_distance: Infinity, attenuation_color: [ 0.1, 0.5, 0.9 ] };
    const glass = new PbrMaterial( { transmission: 1, volume } );
    const full = ModelMaterial.optionsFor( attrs, glass, "full" );
    expect( full.has_volume ).toBe( true );
    expect( full.has_volume_map ).toBe( true );
    expect( ModelMaterial.optionsFor( attrs, new PbrMaterial( { volume } ), "full" ).has_volume ).toBe( false );
    expect( ModelMaterial.optionsFor( attrs, glass, "standard" ).has_volume ).toBe( false );
    const key = ModelMaterial.cacheKeyFor( full );
    expect( key ).not.toBe( ModelMaterial.cacheKeyFor( { ...full, has_volume: false, has_volume_map: false } ) );
    expect( key ).not.toBe( ModelMaterial.cacheKeyFor( { ...full, has_volume_map: false } ) );
    expect( ModelMaterial.textureUsageFor( { has_transmission: true, has_volume: true, has_volume_map: true } ).fragment_textures )
        .toBe( ModelMaterial.textureUsageFor( { has_transmission: true } ).fragment_textures + 1 );

    const material = createMaterial( { has_transmission: true, has_volume: true, has_volume_map: true } );
    const stage = createStageMock();
    stage.has_scene_snapshot = true;
    stage._view_to_clip = GeoMath.createMatrix( [ 2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 1 ] );
    const rec = recordParameters( material, glass, stage );
    expect( rec.uniform( "u_thickness" ) ).toEqual( [ 1.5 ] );
    expect( rec.uniform( "u_attenuation_distance" ) ).toEqual( [ 0 ] );
    expect( rec.uniform( "u_attenuation_color" ) ).toEqual( [ 0.1, 0.5, 0.9 ].map( Math.fround ) );
    expect( Array.from( stageValuesOf( stage, SHARED_BLOCK_ENTRIES.view ).u_view_to_clip ) ).toEqual( Array.from( stage._view_to_clip ) );
    expect( material._textures.get( "u_thickness_texture" ).handle ).toBe( "th" );
    expect( rec.uniform( "u_thickness_uv_set", "i32" ) ).toEqual( [ 1 ] );
    expect( rec.mat3( "u_thickness_uv_xform" ).map( v => v + 0 ) ).toEqual( [1, 0, 0, 0, 1, 0, 0, 0, 1] );
    // 厚み 0 は薄い面
    expect( ModelMaterial.optionsFor( attrs, new PbrMaterial( { transmission: 1, volume: { ...volume, thickness: 0 } } ), "full" ).has_volume ).toBe( false );

    // volume を外した材質を同じ variant で描くときは白と吸収なし
    const bare = createMaterial( { has_transmission: true, has_volume: true, has_volume_map: true } );
    const bare_rec = recordParameters( bare, new PbrMaterial( { transmission: 1 } ), stage );
    expect( bare_rec.uniform( "u_attenuation_color" ) ).toEqual( [ 1, 1, 1 ] );
    expect( bare_rec.uniform( "u_attenuation_distance" ) ).toEqual( [ 0 ] );
    expect( bare._textures.get( "u_thickness_texture" ).handle ).toBe( bare._white_texture.handle.handle );

    const finite = new PbrMaterial( { transmission: 1, volume: { ...volume, attenuation_distance: 0.5 } } );
    expect( recordParameters( material, finite, stage ).uniform( "u_attenuation_distance" ) ).toEqual( [ 0.5 ] );
} );


test( "transmission is a full-tier variant for non-BLEND materials, adds the snapshot sampler and uploads its factor, ior and map", () => {
    const attrs = { POSITION: true, NORMAL: true };
    const glass = new PbrMaterial( { transmission: 0.8, ior: 1.4, transmission_texture: { texture: fakeTexture( { handle: "tr" } ), tex_coord: 1 } } );
    const full = ModelMaterial.optionsFor( attrs, glass, "full" );
    expect( full.has_transmission ).toBe( true );
    expect( full.has_transmission_map ).toBe( true );
    expect( ModelMaterial.optionsFor( attrs, glass, "standard" ).has_transmission ).toBe( false );
    expect( ModelMaterial.optionsFor( attrs, new PbrMaterial( { transmission: 0 } ), "full" ).has_transmission ).toBe( false );
    // BLEND は半透明のまま
    const blended = new PbrMaterial( { transmission: 0.8, alpha_mode: PbrMaterial.AlphaMode.BLEND } );
    expect( ModelMaterial.optionsFor( attrs, blended, "full" ).has_transmission ).toBe( false );
    const key = ModelMaterial.cacheKeyFor( full );
    expect( key ).not.toBe( ModelMaterial.cacheKeyFor( { ...full, has_transmission: false, has_transmission_map: false } ) );
    expect( key ).not.toBe( ModelMaterial.cacheKeyFor( { ...full, has_transmission_map: false } ) );

    // コピーの sampler は透過のある variant だけが要求する
    const with_snapshot = ModelMaterial.textureUsageFor( { has_transmission: true } ).fragment_textures;
    const without = ModelMaterial.textureUsageFor( {} ).fragment_textures;
    expect( with_snapshot ).toBe( without + 1 );
    expect( ModelMaterial.textureUsageFor( { has_transmission: true, has_transmission_map: true } ).fragment_textures ).toBe( without + 2 );

    const material = createMaterial( { has_transmission: true, has_transmission_map: true } );
    const stage = createStageMock();
    stage.has_scene_snapshot = true;
    const rec = recordParameters( material, glass, stage );
    expect( rec.uniform( "u_transmission" ) ).toEqual( [ Math.fround( 0.8 ) ] );
    expect( rec.uniform( "u_ior" ) ).toEqual( [ Math.fround( 1.4 ) ] );
    expect( rec.uniform( "u_transmission_enabled", "i32" ) ).toEqual( [ 1 ] );
    expect( material._textures.get( "u_transmission_texture" ).handle ).toBe( "tr" );
    expect( rec.uniform( "u_transmission_uv_set", "i32" ) ).toEqual( [ 1 ] );
    expect( rec.mat3( "u_transmission_uv_xform" ).map( v => v + 0 ) ).toEqual( [1, 0, 0, 0, 1, 0, 0, 0, 1] );
    // unlit は透過しない
    expect( ModelMaterial.optionsFor( attrs, new PbrMaterial( { transmission: 1, unlit: true } ), "full" ).has_transmission ).toBe( false );

    // コピーの無いフレームは透過を切る
    const no_snapshot = createMaterial( { has_transmission: true } );
    const stage2 = createStageMock();
    stage2.has_scene_snapshot = false;
    expect( recordParameters( no_snapshot, glass, stage2 ).uniform( "u_transmission_enabled", "i32" ) ).toEqual( [ 0 ] );
} );


test( "anisotropy is a full-tier shader variant and uploads (cos, sin, strength) with its map", () => {
    const attrs = { POSITION: true, NORMAL: true };
    const aniso = new PbrMaterial( { anisotropy: { strength: 0.5, rotation: 60, texture: { texture: fakeTexture( { handle: "an" } ), tex_coord: 1 } } } );
    const full = ModelMaterial.optionsFor( attrs, aniso, "full" );
    expect( full.has_anisotropy ).toBe( true );
    expect( full.has_anisotropy_map ).toBe( true );
    expect( ModelMaterial.optionsFor( attrs, aniso, "standard" ).has_anisotropy ).toBe( false );
    expect( ModelMaterial.optionsFor( attrs, new PbrMaterial(), "full" ).has_anisotropy ).toBe( false );
    // 接線系は法線が要る
    expect( ModelMaterial.optionsFor( { POSITION: true }, aniso, "full" ).has_anisotropy ).toBe( false );
    const key = ModelMaterial.cacheKeyFor( full );
    expect( key ).not.toBe( ModelMaterial.cacheKeyFor( { ...full, has_anisotropy: false, has_anisotropy_map: false } ) );
    expect( key ).not.toBe( ModelMaterial.cacheKeyFor( { ...full, has_anisotropy_map: false } ) );

    const material = createMaterial( { has_anisotropy: true, has_anisotropy_map: true } );
    const rec = recordParameters( material, aniso );
    expect( rec.uniform( "u_anisotropy" )[0] ).toBeCloseTo( 0.5, 6 );
    expect( rec.uniform( "u_anisotropy" )[1] ).toBeCloseTo( Math.sqrt( 3 ) / 2, 6 );
    expect( rec.uniform( "u_anisotropy" )[2] ).toBe( 0.5 );
    expect( material._textures.get( "u_anisotropy_texture" ).handle ).toBe( "an" );
    expect( rec.uniform( "u_anisotropy_uv_set", "i32" ) ).toEqual( [ 1 ] );
    expect( rec.mat3( "u_anisotropy_uv_xform" ).map( v => v + 0 ) ).toEqual( [1, 0, 0, 0, 1, 0, 0, 0, 1] );

    // テクスチャ参照が無いマップは白で埋め、異方性の無い variant には何も送らない
    const no_tex = createMaterial( { has_anisotropy: true, has_anisotropy_map: true } );
    recordParameters( no_tex, new PbrMaterial( { anisotropy: { strength: 1, rotation: 0, texture: null } } ) );
    expect( no_tex._textures.get( "u_anisotropy_texture" ).handle ).toBe( no_tex._white_texture.handle.handle );
    expect( recordParameters( createMaterial( {} ), aniso ).uniform( "u_anisotropy" ) ).toBeUndefined();
} );


test( "diffuse roughness is a shader variant only when the factor is positive, and uploads its factor and map", () => {
    const attrs = { POSITION: true, NORMAL: true };
    const lambert = new PbrMaterial( { diffuse_roughness: 0, diffuse_roughness_texture: { texture: fakeTexture( { handle: "dr" } ), tex_coord: 0 } } );
    expect( ModelMaterial.optionsFor( attrs, lambert, "full" ).has_diffuse_roughness ).toBe( false );
    expect( ModelMaterial.optionsFor( attrs, lambert, "full" ).has_diffuse_roughness_map ).toBe( false );

    const rough = new PbrMaterial( { diffuse_roughness: 0.6, diffuse_roughness_texture: { texture: fakeTexture( { handle: "dr" } ), tex_coord: 1,
                                                                                            transform: { offset: [0.5, 0], rotation: 0, scale: [1, 1] } } } );
    const full = ModelMaterial.optionsFor( attrs, rough, "full" );
    expect( full.has_diffuse_roughness ).toBe( true );
    expect( full.has_diffuse_roughness_map ).toBe( true );
    expect( full.diffuse_roughness_from_mr_map ).toBe( false );
    expect( ModelMaterial.optionsFor( attrs, rough, "standard" ).has_diffuse_roughness ).toBe( true );
    expect( ModelMaterial.optionsFor( attrs, rough, "essential" ).has_diffuse_roughness ).toBe( false );
    // 3 つのフラグはそれぞれ別の variant
    const key = ModelMaterial.cacheKeyFor( full );
    expect( key ).not.toBe( ModelMaterial.cacheKeyFor( { ...full, has_diffuse_roughness: false, has_diffuse_roughness_map: false } ) );
    expect( key ).not.toBe( ModelMaterial.cacheKeyFor( { ...full, has_diffuse_roughness_map: false } ) );
    expect( key ).not.toBe( ModelMaterial.cacheKeyFor( { ...full, diffuse_roughness_from_mr_map: true } ) );

    const material = createMaterial( { has_diffuse_roughness: true, has_diffuse_roughness_map: true } );
    const rec = recordParameters( material, rough );
    expect( rec.uniform( "u_diffuse_roughness" ) ).toEqual( [ Math.fround( 0.6 ) ] );
    expect( material._textures.get( "u_diffuse_roughness_texture" ).handle ).toBe( "dr" );
    expect( rec.uniform( "u_diffuse_roughness_uv_set", "i32" ) ).toEqual( [ 1 ] );
    expect( rec.mat3( "u_diffuse_roughness_uv_xform" ).map( v => v + 0 ) ).toEqual( [1, 0, 0, 0, 1, 0, 0.5, 0, 1] );

    // metallicRoughnessTexture と同じ画像 (同じ UV) なら sampler を共有し、別の画像なら共有しない
    const shared_tex = { texture: fakeTexture( { handle: "orm" } ), tex_coord: 0 };
    const shared = new PbrMaterial( { diffuse_roughness: 1, diffuse_roughness_texture: shared_tex, metallic_roughness_texture: shared_tex } );
    expect( ModelMaterial.optionsFor( attrs, shared, "full" ).diffuse_roughness_from_mr_map ).toBe( true );
    const separate = new PbrMaterial( { diffuse_roughness: 1, diffuse_roughness_texture: shared_tex, metallic_roughness_texture: { texture: fakeTexture( { handle: "mr" } ), tex_coord: 0 } } );
    expect( ModelMaterial.optionsFor( attrs, separate, "full" ).diffuse_roughness_from_mr_map ).toBe( false );
} );


test( "setParameters binds both KHR_materials_specular textures with their own TEXCOORD set and UV transform", () => {
    const material = createMaterial( { has_specular_map: true, has_specular_color_map: true } );

    const pbr = new PbrMaterial( {
        specular_texture:       { texture: fakeTexture( { handle: "specular_handle" } ), tex_coord: 1 },
        specular_color_texture: { texture: fakeTexture( { handle: "specular_color_handle" } ), tex_coord: 0,
                                  transform: { offset: [0.5, 0], rotation: 0, scale: [1, 1] } },
    } );
    const rec = recordParameters( material, pbr );

    expect( material._textures.get( "u_specular_texture" ).handle ).toBe( "specular_handle" );
    expect( material._textures.get( "u_specular_color_texture" ).handle ).toBe( "specular_color_handle" );
    expect( rec.uniform( "u_specular_uv_set", "i32" ) ).toEqual( [ 1 ] );
    expect( rec.uniform( "u_specular_color_uv_set", "i32" ) ).toEqual( [ 0 ] );
    expect( rec.mat3( "u_specular_uv_xform" ) ).toEqual( [1, 0, 0, 0, 1, 0, 0, 0, 1] );
    expect( rec.mat3( "u_specular_color_uv_xform" ).map( v => v + 0 ) ).toEqual( [1, 0, 0, 0, 1, 0, 0.5, 0, 1] );
} );


test.each( [
    [ "essential", false ],
    [ "standard",  true ],
    [ "full",      true ],
] )( "the KHR_materials_specular textures are used from the %s tier: %s", ( quality, used ) => {
    const pbr = new PbrMaterial( {
        specular: 0.5,
        specular_texture:       { texture: fakeTexture( { handle: "s" } ), tex_coord: 0 },
        specular_color_texture: { texture: fakeTexture( { handle: "c" } ), tex_coord: 0 },
    } );
    const o = ModelMaterial.optionsFor( { NORMAL: true }, pbr, quality );
    expect( o.has_specular_map ).toBe( used );
    expect( o.has_specular_color_map ).toBe( used );
    expect( ModelMaterial.optionsFor( { NORMAL: true }, new PbrMaterial(), quality ).has_specular_map ).toBe( false );
} );


test( "slots that read the same texture with the same UV share one sampler and one fetch", () => {
    const orm = fakeTexture( { handle: "orm" } );
    const same = new PbrMaterial( {
        metallic_roughness_texture: { texture: orm, tex_coord: 0 },
        occlusion_texture:          { texture: orm, tex_coord: 0, strength: 0.5 },
    } );
    const o = ModelMaterial.optionsFor( { NORMAL: true }, same, "full" );
    expect( o.occlusion_from_mr_map ).toBe( true );
    expect( ModelMaterial.samplerListFor( o ) ).not.toContain( "u_occlusion_texture" );
    expect( ModelMaterial.cacheKeyFor( o ) ).toContain( "Q" );

    // 束縛は金属度・粗さ側だけで、遮蔽の強さは送る
    const material = createMaterial( o );
    const rec = recordParameters( material, same );
    expect( material._textures.get( "u_metallic_roughness_texture" ).handle ).toBe( "orm" );
    expect( material._textures.has( "u_occlusion_texture" ) ).toBe( false );
    expect( rec.uniform( "u_occlusion_strength" ) ).toEqual( [ 0.5 ] );

    // 別のテクスチャ・別の UV セット・別の UV 変換は共有しない
    const other = fakeTexture( { handle: "other" } );
    for ( const occlusion of [
        { texture: other, tex_coord: 0, strength: 1 },
        { texture: orm, tex_coord: 1, strength: 1 },
        { texture: orm, tex_coord: 0, strength: 1, transform: { offset: [0.5, 0] } },
    ] ) {
        const pbr = new PbrMaterial( { metallic_roughness_texture: { texture: orm, tex_coord: 0 }, occlusion_texture: occlusion } );
        const opts = ModelMaterial.optionsFor( { NORMAL: true }, pbr, "full" );
        expect( opts.occlusion_from_mr_map ).toBe( false );
        expect( ModelMaterial.samplerListFor( opts ) ).toContain( "u_occlusion_texture" );
    }
    // 省略した UV 変換と恒等変換は同じ
    const identity = new PbrMaterial( {
        metallic_roughness_texture: { texture: orm, tex_coord: 0, transform: { offset: [0, 0], rotation: 0, scale: [1, 1] } },
        occlusion_texture:          { texture: orm, tex_coord: 0, strength: 1 },
    } );
    expect( ModelMaterial.optionsFor( { NORMAL: true }, identity, "full" ).occlusion_from_mr_map ).toBe( true );

    // 拡張の組も同じ規則 (clearcoat R / 粗さ G、specular A / 色 RGB)
    const cc = fakeTexture( { handle: "cc" } ), sp = fakeTexture( { handle: "sp" } );
    const layered = new PbrMaterial( {
        clearcoat: { factor: 1, roughness: 1, texture: { texture: cc, tex_coord: 0 }, roughness_texture: { texture: cc, tex_coord: 0 }, normal_texture: null },
        specular_texture:       { texture: sp, tex_coord: 0 },
        specular_color_texture: { texture: sp, tex_coord: 0 },
    } );
    const lo = ModelMaterial.optionsFor( { NORMAL: true }, layered, "full" );
    expect( lo.clearcoat_roughness_from_clearcoat_map ).toBe( true );
    expect( lo.specular_color_from_specular_map ).toBe( true );
    expect( ModelMaterial.samplerListFor( lo ) ).toEqual(
        expect.not.arrayContaining( [ "u_clearcoat_roughness_texture", "u_specular_color_texture" ] ) );
    // essential では specular のテクスチャ自体が無効なので共有フラグも立たない
    expect( ModelMaterial.optionsFor( { NORMAL: true }, layered, "essential" ).specular_color_from_specular_map ).toBe( false );

    // sheen (色 RGB / 粗さ A) と iridescence (R / 厚み G) も同じ規則。鍵は共有フラグ 1 つにつき 1 文字増える
    const sh = fakeTexture( { handle: "sh" } ), ir = fakeTexture( { handle: "ir" } );
    const fabric = new PbrMaterial( {
        sheen:       { color: [1, 1, 1], roughness: 1, color_texture: { texture: sh, tex_coord: 0 }, roughness_texture: { texture: sh, tex_coord: 0 } },
        iridescence: { factor: 1, ior: 1.3, thickness_minimum: 100, thickness_maximum: 400,
                       texture: { texture: ir, tex_coord: 0 }, thickness_texture: { texture: ir, tex_coord: 0 } },
    } );
    const fo = ModelMaterial.optionsFor( { NORMAL: true }, fabric, "full" );
    expect( fo.sheen_roughness_from_color_map ).toBe( true );
    expect( fo.iridescence_thickness_from_iridescence_map ).toBe( true );
    const names = ModelMaterial.samplerListFor( fo );
    expect( names ).toContain( "u_sheen_color_texture" );
    expect( names ).not.toContain( "u_sheen_roughness_texture" );
    expect( names ).not.toContain( "u_iridescence_thickness_texture" );
    const unshared = { ...fo, sheen_roughness_from_color_map: false, iridescence_thickness_from_iridescence_map: false };
    expect( ModelMaterial.cacheKeyFor( fo ) ).toBe( ModelMaterial.cacheKeyFor( unshared ) + "LG" );
    expect( ModelMaterial.cacheKeyFor( lo ) ).toBe( ModelMaterial.cacheKeyFor( { ...lo, specular_color_from_specular_map: false,
                                                                                   clearcoat_roughness_from_clearcoat_map: false } ) + "FR" );

    // 従属側のテクスチャは束縛しない
    const fm = createMaterial( fo );
    recordParameters( fm, fabric );
    expect( fm._textures.get( "u_sheen_color_texture" ).handle ).toBe( "sh" );
    expect( fm._textures.has( "u_sheen_roughness_texture" ) ).toBe( false );
    expect( fm._textures.has( "u_iridescence_thickness_texture" ) ).toBe( false );
} );


test( "setParameters falls back to the white texture and identity transform", () => {
    const material = createMaterial( { has_texture: true } );

    const rec = recordParameters( material, new PbrMaterial() );

    expect( material._textures.get( "u_base_image" ).handle ).toBe( material._white_texture.handle.handle );
    expect( rec.uniform( "u_base_uv_set", "i32" ) ).toEqual( [ 0 ] );
    expect( rec.mat3( "u_base_uv_xform" ) ).toEqual( [1, 0, 0, 0, 1, 0, 0, 0, 1] );
} );


// --- 半透明判定 ---------------------------------------------------------

test( "isTranslucent follows alpha_mode and the base color alpha", () => {
    const material = createMaterial();
    const stage = createStageMock();

    const opaque = new PbrMaterial();
    expect( material.isTranslucent( stage, createPrimitiveMock( opaque ) ) ).toBe( false );

    const blend = new PbrMaterial( { alpha_mode: "BLEND" } );
    expect( material.isTranslucent( stage, createPrimitiveMock( blend ) ) ).toBe( true );

    // OPAQUE / MASK は base_color.a を無視する
    const translucent_color = new PbrMaterial( { base_color: [1, 1, 1, 0.5] } );
    expect( material.isTranslucent( stage, createPrimitiveMock( translucent_color ) ) ).toBe( false );
    const mask = new PbrMaterial( { alpha_mode: "MASK", base_color: [1, 1, 1, 0.5] } );
    expect( material.isTranslucent( stage, createPrimitiveMock( mask ) ) ).toBe( false );
    const faded_blend = new PbrMaterial( { alpha_mode: "BLEND", base_color: [1, 1, 1, 0.5] } );
    expect( material.isTranslucent( stage, createPrimitiveMock( faded_blend ) ) ).toBe( true );

    // properties 無し (モデル以外のプリミティブ) は不透明扱い
    expect( material.isTranslucent( stage, createPrimitiveMock( null ) ) ).toBe( false );
} );


// --- Renderable の per-draw 行列 -----------------------------------------

test( "bindDraw uploads u_obj_to_view composed in f64 from view and world", () => {
    const material = createMaterial();

    // f32 に丸めると変わる値で f64 合成を検証する
    const gocs_to_view = GeoMath.setIdentity( GeoMath.createMatrix() );
    gocs_to_view[0] = 0.7071067811865476;
    gocs_to_view[1] = 0.1234567890123456;
    gocs_to_view[12] = -6378137.123456789;
    gocs_to_view[13] = 1234567.987654321;

    const world = GeoMath.setIdentity( GeoMath.createMatrix() );
    world[12] = 6378137.111111111;
    world[13] = -1234567.222222222;
    world[14] = 33.333333333;

    const stage = createStageMock();
    stage.gocs_to_view = gocs_to_view;

    const rec = recordUniforms( material, () => material.bindDraw( stage, { world_matrix: world, material: new PbrMaterial(), rid: undefined } ) );

    // 期待値: f64 のまま gocs_to_view × world を合成し、要素毎に f32 へ丸めたもの
    const expected = new Array( 16 );
    for ( let col = 0; col < 4; ++col ) {
        for ( let row = 0; row < 4; ++row ) {
            let sum = 0;
            for ( let k = 0; k < 4; ++k ) {
                sum += gocs_to_view[k * 4 + row] * world[col * 4 + k];
            }
            expected[col * 4 + row] = Math.fround( sum );
        }
    }
    expect( rec.uniform( "u_obj_to_view" ) ).toEqual( expected );
} );


// --- ライトグリッドの variant 選択 ---------------------------------------

test( "selectDrawMaterial swaps to the punctual variant only while the grid is enabled", () => {
    const material = createMaterial();
    const scene = {
        glenv: createGLEnvStub( createGLStub() ),
        pbr_quality: "full",
        resource_cache: new ResourceCache(),
    };
    const stage_null = { punctual_grid: null, viewer: { scene } };
    const stage_off  = { punctual_grid: { enabled: false }, viewer: { scene } };
    const stage_on   = { punctual_grid: { enabled: true }, viewer: { scene } };

    // グリッド無し (Pick/Mirror) と無効フレームは受光しない元の材質のまま
    expect( material.selectDrawMaterial( stage_null ) ).toBe( material );
    expect( material.selectDrawMaterial( stage_off ) ).toBe( material );

    // 有効フレームは受光 variant へ差し替える
    const punctual = material.selectDrawMaterial( stage_on );
    expect( punctual ).not.toBe( material );
    expect( punctual._options.has_punctual ).toBe( true );

    // 受光 variant 自身は差し替えの終端、解決結果はキャッシュされる
    expect( punctual.selectDrawMaterial( stage_on ) ).toBe( punctual );
    expect( material.selectDrawMaterial( stage_on ) ).toBe( punctual );

    // unlit と RID は受光しない
    const unlit = createMaterial( { is_unlit: true } );
    expect( unlit.selectDrawMaterial( stage_on ) ).toBe( unlit );
    const rid = createMaterial( { rid_material: true } );
    expect( rid.selectDrawMaterial( stage_on ) ).toBe( rid );
} );


// --- 視線ベクトルの座標系 ------------------------------------------------

// 回転が単位行列だと転置ミスを検知できないため、軸を入れ替えた view_to_gocs を使う。
const TILTED_VIEW_TO_GOCS = [ 0, 1, 0, 0,  0, 0, 1, 0,  1, 0, 0, 0,  0, 0, 6378137, 1 ];

test( "the view block that glTF reads carries the view to GOCS rotation for the view vector", () => {
    const stage = createStageMock();
    stage.view_to_gocs = TILTED_VIEW_TO_GOCS;

    expect( Array.from( stageValuesOf( stage, SHARED_BLOCK_ENTRIES.view ).u_view_to_gocs_rot ) ).toEqual( [ 0, 1, 0,  0, 0, 1,  1, 0, 0 ] );
} );


// 地表・B3D・3D Tiles は月光を持つ。glTF モデルだけ持たないと、夜に地形と建物は
// 月に照らされるのにその上のモデルだけ真っ黒に沈む。
test( "the glTF PBR direct light carries both the sun and the moon", () => {
    // 太陽と月をそれぞれの照度で受ける
    expect( model_fs_code ).toMatch( /NdotL\s*\*\s*T_sun\s*\*\s*sun_above\s*\*\s*u_sun_illuminance/ );
    expect( model_fs_code ).toMatch( /NdotLm\s*\*\s*T_moon\s*\*\s*moon_above\s*\*\s*u_moon_illuminance\s*\*\s*MAPRAY_MOONLIGHT_TINT/ );
    // クリアコートの太陽の照り返しも同じ照度で受ける (掛け忘れると Sun の照度を変えてもクリアコートだけ明るさが変わらない)
    expect( model_fs_code ).toMatch( /cc_direct_spec\s*=.*T_sun\s*\*\s*sun_above\s*\*\s*u_sun_illuminance\s*\*\s*sun_vis;/ );
    expect( model_fs_code ).toMatch( /cc_direct_spec\s*\+=[\s\S]*?u_moon_illuminance\s*\*\s*MAPRAY_MOONLIGHT_TINT\s*\*\s*moon_vis;/ );

    // 月は方向が違うので BRDF を評価し直す (太陽の項へ照度を足すだけではない)
    expect( model_fs_code ).toMatch( /model_disc_light_dir\(\s*Lm\s*,\s*R_spec\s*,\s*u_moon_sin_radius\s*\)/ );

    // tint は atmosphere_ground.glsl の共通定数を使い、自前の値を持たない
    expect( model_fs_code ).not.toMatch( /vec3\(\s*0\.66,\s*0\.78,\s*1\.0\s*\)/ );
} );


// 回転の符号は Khronos TextureTransformTest (矢印が緑マーカーを指す) と three.js の
// Matrix3.setUvTransform に合わせる。拡張 README の GLSL 例を字面どおり読むと逆になる。
test( "KHR_texture_transform rotation matches three.js setUvTransform (not the README GLSL read literally)", () => {
    const m = ModelMaterial._buildUvXform( { transform: { rotation: 30 } } );
    const apply = ( u, v ) => [ m[0] * u + m[3] * v + m[6], m[1] * u + m[4] * v + m[7] ];

    // three.js: u' = cos u + sin v, v' = -sin u + cos v  →  (1,0) → (√3/2, -1/2), (0,1) → (1/2, √3/2)
    const a = apply( 1, 0 );
    const b = apply( 0, 1 );
    expect( a[0] ).toBeCloseTo( Math.sqrt( 3 ) / 2, 6 );
    expect( a[1] ).toBeCloseTo( -0.5, 6 );
    expect( b[0] ).toBeCloseTo( 0.5, 6 );
    expect( b[1] ).toBeCloseTo( Math.sqrt( 3 ) / 2, 6 );
} );


test( "diffuse roughness bumps variant_version only when crossing 0 or when the texture changes", () => {
    const material = new PbrMaterial();
    const v0 = material.variant_version;
    material.setDiffuseRoughness( 0 );
    expect( material.variant_version ).toBe( v0 );
    material.setDiffuseRoughness( 0.3 );
    expect( material.variant_version ).toBe( v0 + 1 );
    material.setDiffuseRoughness( 0.8 );
    expect( material.variant_version ).toBe( v0 + 1 );
    material.setDiffuseRoughness( 0 );
    expect( material.variant_version ).toBe( v0 + 2 );
    material.setDiffuseRoughnessTexture( { texture: fakeTexture(), tex_coord: 0 } );
    expect( material.variant_version ).toBe( v0 + 3 );
    expect( material.diffuse_roughness_texture.tex_coord ).toBe( 0 );
} );


test( "transmission bumps variant_version only when crossing 0 or when the texture changes", () => {
    const material = new PbrMaterial();
    const v0 = material.variant_version;
    material.setTransmission( 0 );
    expect( material.variant_version ).toBe( v0 );
    material.setTransmission( 0.5 );
    expect( material.variant_version ).toBe( v0 + 1 );
    material.setTransmission( 1 );
    expect( material.variant_version ).toBe( v0 + 1 );
    material.setTransmission( 0 );
    expect( material.variant_version ).toBe( v0 + 2 );
    material.setTransmissionTexture( { texture: fakeTexture(), tex_coord: 0 } );
    expect( material.variant_version ).toBe( v0 + 3 );
    expect( material.transmission_texture.tex_coord ).toBe( 0 );
} );


test( "the bitangent winding sign follows the renderable's mirror flag, which includes a mirrored part transform", () => {
    const calls = [];
    const material = Object.create( ModelMaterial.prototype );
    material._options = {};
    material._textures = new Map();
    material._bindSamplers = () => {};
    material._setDrawParameters = ( stage, primitive, hook, mask, mirrored ) => { calls.push( mirrored ); };

    const identity = GeoMath.setIdentity( GeoMath.createMatrix() );
    // 部品の transform が鏡像なら、ノードの world 行列が鏡像でなくても Renderable は鏡像
    material.bindDraw( {}, { world_matrix: identity, material: new PbrMaterial(), mirrored: true } );
    material.bindDraw( {}, { world_matrix: identity, material: new PbrMaterial(), mirrored: false } );
    // ModelEntity のプリミティブは変換の行列式で決める
    const mirror = GeoMath.setIdentity( GeoMath.createMatrix() );
    mirror[0] = -1;
    material.setParameters( {}, { transform: mirror } );
    expect( calls ).toEqual( [ true, false, true ] );
} );


test( "PbrMaterial keeps a frozen copy of texture references and layers", () => {
    const texture = fakeTexture();
    const ref = { texture, tex_coord: 1, transform: { offset: [ 0.25, 0.5 ], rotation: 30 } };
    const clearcoat = { factor: 1, roughness: 0, texture: null, roughness_texture: null, normal_texture: null };
    const pbr = new PbrMaterial( { base_color_texture: ref } );
    pbr.setClearcoat( clearcoat );
    const version = pbr.variant_version;

    ref.tex_coord = 0;
    ref.transform.offset[0] = 9;
    clearcoat.texture = { texture, tex_coord: 0 };

    expect( pbr.base_color_texture.tex_coord ).toBe( 1 );
    expect( pbr.base_color_texture.transform.offset[0] ).toBe( 0.25 );
    expect( pbr.base_color_texture.transform.rotation ).toBe( 30 );
    expect( pbr.clearcoat.texture ).toBeNull();
    expect( pbr.variant_version ).toBe( version );
    expect( Object.isFrozen( pbr.base_color_texture ) ).toBe( true );
    expect( Object.isFrozen( pbr.clearcoat ) ).toBe( true );
} );


test( "PbrMaterial throws on a texture that is not a Texture or an unknown enum value", () => {
    const look_alike = { byte_size: 0, updateSubImage() {}, dispose() {} };
    const texture = fakeTexture();

    expect( () => new PbrMaterial( {
        clearcoat: { factor: 1, roughness: 0, texture: { texture: look_alike }, roughness_texture: { texture }, normal_texture: null },
    } ) ).toThrow( TypeError );

    const pbr = new PbrMaterial();
    expect( () => pbr.setSheen( { color: [ 1, 1, 1 ], roughness: 0.5, color_texture: { texture: look_alike } } ) ).toThrow( TypeError );
    expect( () => pbr.setBaseColorTexture( { texture: look_alike } ) ).toThrow( TypeError );
    expect( () => pbr.setAlphaMode( "NOT_A_MODE" ) ).toThrow( "unknown alpha mode: NOT_A_MODE" );
    expect( () => new PbrMaterial( { alpha_mode: "NOT_A_MODE" } ) ).toThrow( "unknown alpha mode: NOT_A_MODE" );

    pbr.setBaseColorTexture( { texture } );
    expect( pbr.base_color_texture.texture ).toBe( texture );
} );


describe( "PbrMaterial texture reference tex_coord", () => {

    const INVALID = [ 2, -1, 1.5, NaN, "1" ];
    const ENTRIES = [
        [ "the base_color_texture option", ( pbr, ref ) => new PbrMaterial( { base_color_texture: ref } ) ],
        [ "setBaseColorTexture",           ( pbr, ref ) => pbr.setBaseColorTexture( ref ) ],
        [ "setNormalTexture",              ( pbr, ref ) => pbr.setNormalTexture( { ...ref, scale: 1 } ) ],
        [ "setOcclusionTexture",           ( pbr, ref ) => pbr.setOcclusionTexture( { ...ref, strength: 1 } ) ],
        [ "setClearcoat",                  ( pbr, ref ) => pbr.setClearcoat( { factor: 1, roughness: 0, texture: ref, roughness_texture: null, normal_texture: null } ) ],
    ];
    const cases = ENTRIES.flatMap( ( [ name, apply ] ) => INVALID.map( value => [ name, typeof value === "string" ? JSON.stringify( value ) : String( value ), apply, value ] ) );

    test.each( cases )( "%s throws a RangeError on tex_coord %s and leaves the material unchanged", ( _name, _label, apply, value ) => {
        const texture = fakeTexture();
        const pbr = new PbrMaterial( { base_color_texture: { texture, tex_coord: 1 } } );
        const version = pbr.variant_version;

        expect( () => apply( pbr, { texture: fakeTexture(), tex_coord: value } ) ).toThrow( RangeError );
        expect( pbr.base_color_texture.texture ).toBe( texture );
        expect( pbr.base_color_texture.tex_coord ).toBe( 1 );
        expect( pbr.normal_texture ).toBeNull();
        expect( pbr.occlusion_texture ).toBeNull();
        expect( pbr.clearcoat ).toBeUndefined();
        expect( pbr.variant_version ).toBe( version );
    } );

    test.each( [ 0, 1 ] )( "accepts tex_coord %i", value => {
        const pbr = new PbrMaterial();
        pbr.setBaseColorTexture( { texture: fakeTexture(), tex_coord: value } );
        expect( pbr.base_color_texture.tex_coord ).toBe( value );
    } );

} );


describe( "PbrMaterial texture reference that is not an object", () => {

    const ENTRIES = [
        [ "the base_color_texture option", ( pbr, ref ) => new PbrMaterial( { base_color_texture: ref } ) ],
        [ "setBaseColorTexture",           ( pbr, ref ) => pbr.setBaseColorTexture( ref ) ],
        [ "setNormalTexture",              ( pbr, ref ) => pbr.setNormalTexture( ref ) ],
        [ "setOcclusionTexture",           ( pbr, ref ) => pbr.setOcclusionTexture( ref ) ],
        [ "setClearcoat",                  ( pbr, ref ) => pbr.setClearcoat( { factor: 1, roughness: 0, texture: ref, roughness_texture: null, normal_texture: null } ) ],
    ];
    const cases = ENTRIES.flatMap( ( [ name, apply ] ) => [ false, 0, "" ].map( value => [ name, JSON.stringify( value ), apply, value ] ) );

    test.each( cases )( "%s throws a TypeError on %s and leaves the material unchanged", ( _name, _label, apply, value ) => {
        const texture = fakeTexture();
        const pbr = new PbrMaterial( { base_color_texture: { texture, tex_coord: 1 } } );
        const version = pbr.variant_version;

        expect( () => apply( pbr, value ) ).toThrow( TypeError );
        expect( pbr.base_color_texture.texture ).toBe( texture );
        expect( pbr.base_color_texture.tex_coord ).toBe( 1 );
        expect( pbr.normal_texture ).toBeNull();
        expect( pbr.occlusion_texture ).toBeNull();
        expect( pbr.clearcoat ).toBeUndefined();
        expect( pbr.variant_version ).toBe( version );
    } );

    const CLEARS = [
        [ "setBaseColorTexture", ( pbr, ref ) => pbr.setBaseColorTexture( ref ), pbr => pbr.base_color_texture ],
        [ "setNormalTexture",    ( pbr, ref ) => pbr.setNormalTexture( ref ),    pbr => pbr.normal_texture ],
        [ "setClearcoat",        ( pbr, ref ) => pbr.setClearcoat( { factor: 1, roughness: 0, texture: ref, roughness_texture: null, normal_texture: null } ),
                                 pbr => pbr.clearcoat.texture ],
    ];

    test.each( CLEARS.flatMap( ( [ name, apply, read ] ) => [ null, undefined ].map( value => [ name, String( value ), apply, read, value ] ) ) )(
        "%s clears the texture on %s", ( _name, _label, apply, read, value ) => {
        const texture = fakeTexture();
        const pbr = new PbrMaterial( {
            base_color_texture: { texture },
            normal_texture:     { texture },
            clearcoat:          { factor: 1, roughness: 0, texture: { texture }, roughness_texture: null, normal_texture: null },
        } );

        apply( pbr, value );
        expect( read( pbr ) ).toBeNull();
    } );

} );


describe( "PbrMaterial texture transform that is not an object", () => {

    const ENTRIES = [
        [ "the base_color_texture option", "base_color_texture", ( pbr, ref ) => new PbrMaterial( { base_color_texture: ref } ) ],
        [ "setBaseColorTexture",           "base_color_texture", ( pbr, ref ) => pbr.setBaseColorTexture( ref ) ],
        [ "setNormalTexture",              "normal_texture",     ( pbr, ref ) => pbr.setNormalTexture( { ...ref, scale: 1 } ) ],
        [ "setOcclusionTexture",           "occlusion_texture",  ( pbr, ref ) => pbr.setOcclusionTexture( { ...ref, strength: 1 } ) ],
        [ "setClearcoat",                  "clearcoat.texture",  ( pbr, ref ) => pbr.setClearcoat( { factor: 1, roughness: 0, texture: ref, roughness_texture: null, normal_texture: null } ) ],
    ];
    const cases = ENTRIES.flatMap( ( [ name, slot, apply ] ) => [ false, 0, "", null ].map( value => [ name, JSON.stringify( value ), slot, apply, value ] ) );

    test.each( cases )( "%s throws a TypeError on transform %s and leaves the material unchanged", ( _name, _label, slot, apply, value ) => {
        const texture = fakeTexture();
        const pbr = new PbrMaterial( { base_color_texture: { texture, transform: { offset: [ 0.25, 0.5 ] } } } );
        const before = pbr.base_color_texture;
        const version = pbr.variant_version;

        expect( () => apply( pbr, { texture: fakeTexture(), transform: value } ) ).toThrow( TypeError );
        expect( () => apply( pbr, { texture: fakeTexture(), transform: value } ) ).toThrow( `PbrMaterial: ${slot}.transform must be an object or undefined` );
        expect( pbr.base_color_texture ).toBe( before );
        expect( Array.from( pbr.base_color_texture.transform.offset ) ).toEqual( [ 0.25, 0.5 ] );
        expect( pbr.normal_texture ).toBeNull();
        expect( pbr.occlusion_texture ).toBeNull();
        expect( pbr.clearcoat ).toBeUndefined();
        expect( pbr.variant_version ).toBe( version );
    } );

    test( "a texture reference without a transform has no transform", () => {
        expect( new PbrMaterial( { base_color_texture: { texture: fakeTexture(), transform: undefined } } ).base_color_texture.transform ).toBeUndefined();

        const pbr = new PbrMaterial( { base_color_texture: { texture: fakeTexture(), transform: { rotation: 30 } } } );
        pbr.setBaseColorTexture( { texture: fakeTexture() } );
        expect( pbr.base_color_texture.transform ).toBeUndefined();
    } );

} );


describe( "PbrMaterial extension layer that is not an object", () => {

    const LAYERS = [
        [ "clearcoat",   "setClearcoat",   { factor: 1, roughness: 0, texture: null, roughness_texture: null, normal_texture: null } ],
        [ "sheen",       "setSheen",       { color: [ 1, 1, 1 ], roughness: 0.5, color_texture: null, roughness_texture: null } ],
        [ "iridescence", "setIridescence", { factor: 1, ior: 1.3, thickness_minimum: 100, thickness_maximum: 400, texture: null, thickness_texture: null } ],
        [ "anisotropy",  "setAnisotropy",  { strength: 0.5, rotation: 0, texture: null } ],
        [ "volume",      "setVolume",      { thickness: 1, thickness_texture: null, attenuation_distance: 2, attenuation_color: [ 1, 0.5, 0.25 ] } ],
    ];
    const cases = LAYERS.flatMap( ( [ name, setter, layer ] ) => [ false, 0, "", null ].map( value => [ name, JSON.stringify( value ), setter, layer, value ] ) );

    test.each( cases )( "the %s option and its setter throw a TypeError on %s and leave the material unchanged", ( name, _label, setter, layer, value ) => {
        const message = `PbrMaterial: ${name} must be an object or undefined`;
        expect( () => new PbrMaterial( { [name]: value } ) ).toThrow( TypeError );
        expect( () => new PbrMaterial( { [name]: value } ) ).toThrow( message );

        const pbr = new PbrMaterial( { [name]: layer } );
        const before = pbr[name];
        const version = pbr.variant_version;
        expect( () => pbr[setter]( value ) ).toThrow( TypeError );
        expect( () => pbr[setter]( value ) ).toThrow( message );
        expect( pbr[name] ).toBe( before );
        expect( pbr.variant_version ).toBe( version );
    } );

    test.each( LAYERS )( "the %s option and its setter take undefined as no layer", ( name, setter, layer ) => {
        expect( new PbrMaterial( { [name]: undefined } )[name] ).toBeUndefined();

        const pbr = new PbrMaterial( { [name]: layer } );
        expect( pbr[name] ).toBeDefined();
        pbr[setter]( undefined );
        expect( pbr[name] ).toBeUndefined();
    } );

} );


describe( "PbrMaterial disposed texture", () => {

    const ENTRIES = [
        [ "the base_color_texture option", ( pbr, ref ) => new PbrMaterial( { base_color_texture: ref } ) ],
        [ "setBaseColorTexture",           ( pbr, ref ) => pbr.setBaseColorTexture( ref ) ],
        [ "setClearcoat",                  ( pbr, ref ) => pbr.setClearcoat( { factor: 1, roughness: 0, texture: ref, roughness_texture: null, normal_texture: null } ) ],
    ];

    /** Scene.createTexture と同じ経路で作り、dispose した本物の Texture */
    function disposedTexture()
    {
        const texture = new Texture( createGLEnvStub( createGLStub() ), { data: new Uint8Array( 4 ), width: 1, height: 1 }, {} );
        texture.dispose();
        return texture;
    }

    test.each( ENTRIES )( "%s throws on a disposed texture and leaves the material unchanged", ( _name, apply ) => {
        const texture = fakeTexture();
        const pbr = new PbrMaterial( { base_color_texture: { texture, tex_coord: 1 } } );
        const version = pbr.variant_version;

        expect( () => apply( pbr, { texture: disposedTexture(), tex_coord: 0 } ) ).toThrow( "disposed" );
        expect( pbr.base_color_texture.texture ).toBe( texture );
        expect( pbr.base_color_texture.tex_coord ).toBe( 1 );
        expect( pbr.clearcoat ).toBeUndefined();
        expect( pbr.variant_version ).toBe( version );
    } );

    test( "a texture that is not disposed is accepted", () => {
        const texture = new Texture( createGLEnvStub( createGLStub() ), { data: new Uint8Array( 4 ), width: 1, height: 1 }, {} );
        const pbr = new PbrMaterial();
        pbr.setBaseColorTexture( { texture } );
        expect( pbr.base_color_texture.texture ).toBe( texture );
    } );

} );


test( "PbrMaterial fills omitted texture reference fields with the glTF defaults", () => {
    const texture = fakeTexture();
    const pbr = new PbrMaterial( {
        normal_texture:    { texture },
        occlusion_texture: { texture },
        sheen:             { color: [ 1, 1, 1 ], roughness: 0.5 },
    } );

    expect( pbr.normal_texture.tex_coord ).toBe( 0 );
    expect( pbr.normal_texture.scale ).toBe( 1 );
    expect( pbr.occlusion_texture.strength ).toBe( 1 );
    expect( pbr.sheen.color_texture ).toBeNull();
    expect( pbr.sheen.roughness_texture ).toBeNull();
} );
