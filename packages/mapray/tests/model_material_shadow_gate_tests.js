// ModelMaterial の影受光、sampler 予算 (宣言数の表・縮退順) と
// 影キャスタ深度 variant のユニットテスト。
//
// 宣言したテクスチャの数がデバイスの上限 (WebGL2 はフラグメント・頂点のステージごとと、作業用のユニットを除いた合計)
// を超える variant は、internVariant が決まった順で縮退させる。
import { createGLStub, StubTexture, StubRenderbuffer, StubFramebuffer } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub } from "./mocks/glenv-stub.js";

global.WebGLTexture      = StubTexture;
global.WebGLRenderbuffer = StubRenderbuffer;
global.WebGLFramebuffer  = StubFramebuffer;

import GeoMath from "../dist/es/GeoMath";
import Scene from "../dist/es/Scene";
import ModelMaterial from "../dist/es/ModelMaterial";
import FrameTextures from "../dist/es/FrameTextures";
import MaterialHook from "../dist/es/MaterialHook";
import PbrMaterial from "../dist/es/PbrMaterial";
import { AtmosphereLightingMode } from "../dist/es/AtmosphereLighting";
import { withLogger } from "./helpers/logs";
import { stageValuesOf } from "./helpers/stage_uniforms";
import { pipelineGlslOf } from "./helpers/pipeline_glsl";
import { recordDraw } from "./helpers/shadow_stage";
import { SHARED_BLOCK_ENTRIES } from "../dist/es/StageBlocks";


// --- ヘルパー ---------------------------------------------------------

// Apple M2 Pro (ANGLE Metal) の実測値
const M2_PRO = { max_texture_image_units: 16, max_combined_texture_image_units: 32 };

const FRAGMENT_HOOK = `
void material( inout MaterialInputs m ) {
    m.baseColor.rgb *= texture( mask, m.texcoord ).rgb * texture( mask2, m.texcoord ).rgb;
}`;

const VERTEX_HOOK = `
void materialVertex( inout VertexInputs v ) {
    v.position.z += 1.0;
}`;


/**
 * ModelMaterial を作る。`sources` はパイプラインのディスクリプタが持つ [頂点, フラグメント] の GLSL、
 * `compiled` はマテリアルが GL へ渡したシェーダのソース
 */
function createMaterialWithSources( stub_options = {}, material_options = {} )
{
    const stub = createGLStub( stub_options );
    const glenv = createGLEnvStub( stub );
    const material = new ModelMaterial( glenv, {
        atmosphere_lighting_mode: AtmosphereLightingMode.OFF,
        has_normal: true,
        ...material_options,
    } );
    const { vertex, fragment } = pipelineGlslOf( material );
    return { material, sources: [ vertex, fragment ], compiled: stub.of( "shaderSource" ) };
}


/** エンコーダと同じく記録の中で setParameters を呼ぶ */
function setParameters( material, stage )
{
    recordDraw( material, material.draw_uniforms, () => material.setParameters( stage, createPrimitiveMock() ) );
}


/** Scene の構築に必要な分だけの viewer / glenv モックで実 Scene を作る */
function createScene( stub )
{
    const viewer = withLogger( {
        camera: { canvas_size: { width: 4, height: 4 } },
        frame_number: 1,
        getElevation: () => 0,
        getVisibility: () => true,
    } );
    return new Scene( viewer, createGLEnvStub( stub ) );
}


/** setParameters が読む分だけの RenderStage モック (light_shadow 付き SCENE ターゲット) */
function createStageMock( light_shadow, frame_textures = new FrameTextures() )
{
    const identity = GeoMath.setIdentity( GeoMath.createMatrix() );
    return {
        frame_textures,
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
            sun: undefined,
            moon: undefined,
            light_shadow,
        },
    };
}


/** _setShadowParameters が読む分だけの LightShadow モック */
function createLightShadowMock( enabled )
{
    return {
        enabled,
        active: enabled,
        computeViewToShadowMatrices: ( _view_to_gocs, dst ) => dst,
        cascade_split_distances: new Float32Array( 4 ),
        cascade_texel_world_sizes: new Float32Array( 4 ),
        light_direction: [0, 0, 1],
        texel_size: 1,
        depth_bias: 0,
        normal_bias: 0,
        shader_depth_bias: 0,
        shader_normal_bias: 0,
        shadow_far: 3000,
        // 保存した値と描画用の値を変え、uniform に届くのが描画用の値であることを確かめる
        normal_offset_max: 0.3,
        shader_normal_offset_max: 0.7,
        cascade_depth_world_sizes: new Float32Array( 4 ),
        pcf_kernel: 3,
        cascade_fade_start: 0.8,
        shadow_debug_index: 0,
    };
}


function createPrimitiveMock()
{
    return {
        transform: GeoMath.setIdentity( GeoMath.createMatrix() ),
        properties: new PbrMaterial(),
    };
}


/** 5 枚のベース PBR マップを持つ lit variant (PHYSICAL 大気 = 11 sampler) */
const FIVE_MAPS = {
    has_normal: true,
    has_texture: true,
    has_metallic_roughness_map: true,
    has_normal_map: true,
    has_emissive_map: true,
    has_occlusion_map: true,
};


/** WebGL2 が上限と比べる、ステージごとのテクスチャの数と、その合計 */
function textureCounts( options )
{
    const { fragment_textures: fragment, vertex_textures: vertex } = ModelMaterial.textureUsageFor( options );
    return { fragment, vertex, combined: fragment + vertex };
}


function createTexturedHook( source )
{
    const hook = new MaterialHook( source );
    hook.setTexture( "mask", {} );
    hook.setTexture( "mask2", {} );
    return hook;
}


afterEach( () => {
    jest.restoreAllMocks();
} );


// --- 影受光のユニット番号ゲート ------------------------------------------

test( "a 16-sampler GPU with 32 combined units links the real csm shadow chunk", () => {
    const { sources } = createMaterialWithSources( M2_PRO );

    const fs = sources.find( s => s.includes( "csmSampleVisibility" ) );
    expect( fs ).toBeDefined();
    expect( fs ).toContain( "sampler2DArrayShadow" );
} );


test( "a 16-sampler GPU keeps shadow receiving enabled without a warning", () => {
    const { material } = createMaterialWithSources( M2_PRO );

    const warn = jest.spyOn( console, "warn" ).mockImplementation( () => {} );

    const shadow_map = new StubTexture();
    const frame = new FrameTextures();
    frame.set( "shadow_map", { handle: shadow_map } );
    const stage = createStageMock( createLightShadowMock( true ), frame );
    setParameters( material, stage );
    // 影のブロックはステージの値の表が作る
    const shadow = stageValuesOf( stage, SHARED_BLOCK_ENTRIES.shadow );
    expect( shadow.u_shadow_enabled ).toBe( 1 );
    // エンコーダはフレームの表の shadow_map を、マテリアルが共有テクスチャとして宣言したユニットへバインドする
    const shadow_unit = material._samplers.indexOf( "u_shadowMapArray" );
    expect( material._frame_units[shadow_unit] ).toBe( true );
    expect( frame.get( "shadow_map" ).handle ).toBe( shadow_map );
    // 法線オフセットの上限は LightShadow の描画用の値がそのまま uniform に届く
    expect( shadow.u_shadowNormalOffsetMax ).toBe( 0.7 );
    expect( warn ).not.toHaveBeenCalled();
} );


test( "a shadow_stub variant links the csm stub and skips the shadow map even on a capable GPU", () => {
    const { material, sources } = createMaterialWithSources( M2_PRO, { shadow_stub: true } );

    const fs = sources.find( s => s.includes( "csmSampleVisibility" ) );
    expect( fs ).not.toContain( "sampler2DArrayShadow" );
    expect( fs ).toContain( "float csmSampleVisibility( vec3 viewPos, vec3 normal ) { return 1.0; }" );

    const warn = jest.spyOn( console, "warn" ).mockImplementation( () => {} );
    const light_shadow = createLightShadowMock( true );
    const stage = createStageMock( light_shadow );
    setParameters( material, stage );
    // u_shadow_enabled はステージの値。連結した仮の関数が可視性 1 を返すので、このバリアントは影で暗くならない
    expect( stageValuesOf( stage, SHARED_BLOCK_ENTRIES.shadow ).u_shadow_enabled ).toBe( 1 );
    expect( material._textures.has( "u_shadowMapArray" ) ).toBe( false );
    // 縮退の警告は internVariant が出す
    expect( warn ).not.toHaveBeenCalled();
} );


// --- sampler 数の表 --------------------------------------------------------

test( "the sampler count covers each map, the shared textures the shader declares and the lamps", () => {
    const count = o => ModelMaterial.textureUsageFor( { atmosphere_lighting_mode: AtmosphereLightingMode.OFF, has_normal: true, ...o } ).fragment_textures;

    // 大気 OFF の素の lit variant: u_shadowMapArray + u_env_cubemap + atmosphere_ground.glsl が宣言する LUT 3 枚
    expect( count( {} ) ).toBe( 5 );
    expect( count( { shadow_stub: true } ) ).toBe( 4 );

    expect( count( { has_texture: true } ) ).toBe( 6 );
    expect( count( { has_metallic_roughness_map: true } ) ).toBe( 6 );
    expect( count( { has_normal_map: true } ) ).toBe( 6 );
    expect( count( { has_emissive_map: true } ) ).toBe( 6 );
    expect( count( { has_occlusion_map: true } ) ).toBe( 6 );
    expect( count( { ...FIVE_MAPS, atmosphere_lighting_mode: AtmosphereLightingMode.OFF } ) ).toBe( 10 );

    // 拡張マップは層のフラグの内側でだけ宣言される (model.frag の #ifdef 入れ子と同じ)
    expect( count( { has_clearcoat: true, has_clearcoat_map: true, has_clearcoat_roughness_map: true, has_clearcoat_normal_map: true } ) ).toBe( 8 );
    expect( count( { has_clearcoat_map: true, has_clearcoat_roughness_map: true, has_clearcoat_normal_map: true } ) ).toBe( 5 );
    expect( count( { has_sheen: true, has_sheen_color_map: true, has_sheen_roughness_map: true } ) ).toBe( 7 );
    expect( count( { has_iridescence: true, has_iridescence_map: true, has_iridescence_thickness_map: true } ) ).toBe( 7 );
    expect( count( { has_specular_map: true } ) ).toBe( 6 );
    expect( count( { has_specular_map: true, has_specular_color_map: true } ) ).toBe( 7 );

    // 同じテクスチャを同じ UV で読む組は後の欄の sampler を宣言しない
    expect( count( { has_metallic_roughness_map: true, has_occlusion_map: true } ) ).toBe( 7 );
    expect( count( { has_metallic_roughness_map: true, has_occlusion_map: true, occlusion_from_mr_map: true } ) ).toBe( 6 );
    expect( count( { has_clearcoat: true, has_clearcoat_map: true, has_clearcoat_roughness_map: true, clearcoat_roughness_from_clearcoat_map: true } ) ).toBe( 6 );
    expect( count( { has_sheen: true, has_sheen_color_map: true, has_sheen_roughness_map: true, sheen_roughness_from_color_map: true } ) ).toBe( 6 );
    expect( count( { has_iridescence: true, has_iridescence_map: true, has_iridescence_thickness_map: true, iridescence_thickness_from_iridescence_map: true } ) ).toBe( 6 );
    expect( count( { has_specular_map: true, has_specular_color_map: true, specular_color_from_specular_map: true } ) ).toBe( 6 );

    expect( count( { has_punctual: true } ) ).toBe( 7 );
} );


test( "the sampler count follows the resolved atmosphere mode", () => {
    const count = o => ModelMaterial.textureUsageFor( { has_normal: true, ...o } ).fragment_textures;

    // 3 枚の LUT は常に宣言される。PHYSICAL だけが太陽と月の SkyView LUT を足す (月は縮退で外せる)
    expect( count( { atmosphere_lighting_mode: AtmosphereLightingMode.PHYSICAL } ) ).toBe( 7 );
    expect( count( { atmosphere_lighting_mode: AtmosphereLightingMode.PHYSICAL, no_moon_sky_view: true } ) ).toBe( 6 );
    expect( count( { atmosphere_lighting_mode: AtmosphereLightingMode.SIMPLE } ) ).toBe( 5 );
    expect( count( { atmosphere_lighting_mode: AtmosphereLightingMode.OFF } ) ).toBe( 5 );
    // 未指定 (INHERIT → AUTO) は法線があれば PHYSICAL、無ければ SIMPLE (preamble と同じ解決)
    expect( count( {} ) ).toBe( 7 );
    expect( count( { has_normal: false } ) ).toBe( 5 );
    expect( count( { atmosphere_lighting_mode: AtmosphereLightingMode.PHYSICAL, has_normal: false } ) ).toBe( 5 );
} );


test( "hook textures count in the stage whose shader block declares them", () => {
    const counts = o => textureCounts( { atmosphere_lighting_mode: AtmosphereLightingMode.OFF, has_normal: true, ...o } );

    const fragment_hook = createTexturedHook( { fragment_glsl: FRAGMENT_HOOK } );
    expect( counts( { hook: fragment_hook } ) ).toEqual( { fragment: 7, vertex: 0, combined: 7 } );
    expect( counts( { hook: fragment_hook, hook_vertex_only: true } ) ).toEqual( { fragment: 5, vertex: 0, combined: 5 } );
    expect( counts( { hook: fragment_hook, is_unlit: true } ) ).toEqual( { fragment: 5, vertex: 0, combined: 5 } );

    const vertex_hook = createTexturedHook( { vertex_glsl: VERTEX_HOOK } );
    expect( counts( { hook: vertex_hook } ) ).toEqual( { fragment: 5, vertex: 2, combined: 7 } );

    const both_hook = createTexturedHook( { fragment_glsl: FRAGMENT_HOOK, vertex_glsl: VERTEX_HOOK } );
    expect( counts( { hook: both_hook } ) ).toEqual( { fragment: 7, vertex: 2, combined: 9 } );

    const plain_hook = new MaterialHook( { fragment_glsl: "void material( inout MaterialInputs m ) {}" } );
    expect( counts( { hook: plain_hook } ) ).toEqual( { fragment: 5, vertex: 0, combined: 5 } );
} );


test( "RID and depth-only variants declare no fragment sampler, only vertex hook textures or joint matrices", () => {
    const none = { vertex_textures: 0, fragment_textures: 0, vertex_samplers: 0, fragment_samplers: 0 };
    expect( ModelMaterial.textureUsageFor( { rid_material: true, has_texture: true } ) ).toEqual( none );
    expect( ModelMaterial.textureUsageFor( { depth_only: true, has_texture: true } ) ).toEqual( none );
    expect( ModelMaterial.textureUsageFor( { depth_only: true, has_skin: true } ).vertex_textures ).toBe( 1 );
    // RID もスキンで頂点を配置するので、フックの 2 枚にジョイント行列が加わる
    expect( ModelMaterial.textureUsageFor( { rid_material: true, has_skin: true, hook: createTexturedHook( { vertex_glsl: VERTEX_HOOK } ) } ).vertex_textures ).toBe( 3 );
} );


test( "five base maps with shadow, lamps and two hook textures fill a 16-sampler budget", () => {
    const hook = createTexturedHook( { fragment_glsl: FRAGMENT_HOOK } );
    expect( ModelMaterial.textureUsageFor( { ...FIVE_MAPS, has_punctual: true, hook } ).fragment_textures ).toBe( 16 );
} );


// --- sampler 予算の縮退 (internVariant) --------------------------------------

test( "internVariant drops the moon sky view, then the hook textures, when a variant needs 18 samplers and warns per step each time it is interned", () => {
    const scene = createScene( createGLStub( M2_PRO ) );
    const warn = jest.spyOn( console, "warn" ).mockImplementation( () => {} );

    const hook = createTexturedHook( { fragment_glsl: FRAGMENT_HOOK } );
    const options = { ...FIVE_MAPS, has_punctual: true, hook, has_clearcoat: true, has_clearcoat_map: true, has_clearcoat_roughness_map: true };
    expect( ModelMaterial.textureUsageFor( options ).fragment_textures ).toBe( 18 );

    const material = ModelMaterial.internVariant( scene, options );
    const degraded = material._options;
    expect( degraded.no_moon_sky_view ).toBe( true );
    expect( degraded.hook ).toBeUndefined();
    expect( degraded.has_clearcoat_map ).toBe( true );
    expect( degraded.has_punctual ).toBe( true );
    expect( degraded.shadow_stub ).toBeUndefined();
    expect( ModelMaterial.textureUsageFor( degraded ).fragment_textures ).toBe( 15 );

    const fs = pipelineGlslOf( material ).fragment;
    expect( fs ).not.toContain( "struct MaterialInputs" );
    expect( fs ).toContain( "sampler2DArrayShadow" );
    expect( fs ).toContain( "u_punctual_cells" );

    expect( warn ).toHaveBeenCalledTimes( 2 );
    expect( warn.mock.calls[0][0] ).toContain( "moon sky view" );
    expect( warn.mock.calls[0][0] ).toContain( "18 fragment textures exceed the limit 16" );
    expect( warn.mock.calls[1][0] ).toContain( "hook textures" );
    expect( warn.mock.calls[1][0] ).toContain( "17 fragment textures exceed the limit 16" );

    // 同じ入力は縮退後のキーで同じインスタンスを返し、作らなかったので警告は増えない。別の variant を作れば出る
    expect( ModelMaterial.internVariant( scene, options ) ).toBe( material );
    expect( warn ).toHaveBeenCalledTimes( 2 );
    ModelMaterial.internVariant( scene, { ...options, alpha_mode: "MASK" } );
    expect( warn ).toHaveBeenCalledTimes( 4 );
    expect( warn.mock.calls[0][0] ).toMatch( /^mapray: / );
} );


test( "a hook with a vertex stage keeps its vertex hook when its textures are dropped", () => {
    const scene = createScene( createGLStub( M2_PRO ) );
    jest.spyOn( console, "warn" ).mockImplementation( () => {} );

    const hook = createTexturedHook( { fragment_glsl: FRAGMENT_HOOK, vertex_glsl: VERTEX_HOOK } );
    const material = ModelMaterial.internVariant( scene, { ...FIVE_MAPS, has_punctual: true, hook, has_sheen: true, has_sheen_color_map: true, has_sheen_roughness_map: true } );

    expect( material.options.hook.hashFor( scene.glenv ) ).toBe( hook.hashFor( scene.glenv ) );
    expect( material._options.hook_vertex_only ).toBe( true );
    const { vertex: vs, fragment: fs } = pipelineGlslOf( material );
    expect( vs ).toContain( "#define HAS_MATERIAL_HOOK_VERTEX" );
    expect( vs ).toContain( "materialVertex" );
    expect( fs ).not.toContain( "#define HAS_MATERIAL_HOOK\n" );
    expect( fs ).not.toContain( "struct MaterialInputs" );
} );


test( "the degradation continues through extension maps, shadow receiving and lamps, keeping the base maps", () => {
    const scene = createScene( createGLStub( { max_texture_image_units: 10, max_combined_texture_image_units: 32 } ) );
    const warn = jest.spyOn( console, "warn" ).mockImplementation( () => {} );

    const options = {
        ...FIVE_MAPS,
        atmosphere_lighting_mode: AtmosphereLightingMode.OFF,
        has_iridescence: true, has_iridescence_map: true, has_iridescence_thickness_map: true,
        has_sheen: true, has_sheen_color_map: true, has_sheen_roughness_map: true,
        has_clearcoat: true, has_clearcoat_map: true, has_clearcoat_roughness_map: true, has_clearcoat_normal_map: true,
        has_specular_map: true, has_specular_color_map: true,
        has_diffuse_roughness: true, has_diffuse_roughness_map: true,
        has_anisotropy: true, has_anisotropy_map: true,
        has_transmission: true, has_transmission_map: true,
        has_volume: true, has_volume_map: true,
        has_punctual: true,
    };
    expect( ModelMaterial.textureUsageFor( options ).fragment_textures ).toBe( 26 );
    // 共有している組は 1 本ずつ少なく数え、縮退でマップと一緒にフラグも消える
    // (metallic-roughness と共有する diffuse roughness は sampler を使わないので落とさず、フラグも残る)
    const shared = { ...options, iridescence_thickness_from_iridescence_map: true, sheen_roughness_from_color_map: true,
                     clearcoat_roughness_from_clearcoat_map: true, specular_color_from_specular_map: true, diffuse_roughness_from_mr_map: true };
    expect( ModelMaterial.textureUsageFor( shared ).fragment_textures ).toBe( 21 );
    const shared_degraded = ModelMaterial.internVariant( scene, shared )._options;
    for ( const key of [ "iridescence_thickness_from_iridescence_map", "sheen_roughness_from_color_map",
                         "clearcoat_roughness_from_clearcoat_map", "specular_color_from_specular_map" ] ) {
        expect( shared_degraded[key] ).toBe( false );
    }
    expect( shared_degraded.diffuse_roughness_from_mr_map ).toBe( true );
    expect( shared_degraded.has_diffuse_roughness_map ).toBe( true );

    const degraded = ModelMaterial.internVariant( scene, options )._options;
    // 26 → 25 (anisotropy) → 24 (transmission map) → 23 (thickness map) → 21 (iridescence) → 19 (sheen) → 16 (clearcoat)
    //    → 15 (diffuse roughness) → 13 (specular) → 12 (shadow) → 10 (lamps)。コピーの sampler (透過) は落とさない
    expect( degraded.has_volume_map ).toBe( false );
    expect( degraded.has_volume ).toBe( true );
    expect( degraded.has_anisotropy_map ).toBe( false );
    expect( degraded.has_anisotropy ).toBe( true );
    expect( degraded.has_transmission_map ).toBe( false );
    expect( degraded.has_transmission ).toBe( true );
    expect( degraded.has_iridescence_map ).toBe( false );
    expect( degraded.has_iridescence_thickness_map ).toBe( false );
    expect( degraded.has_sheen_color_map ).toBe( false );
    expect( degraded.has_sheen_roughness_map ).toBe( false );
    expect( degraded.has_clearcoat_map ).toBe( false );
    expect( degraded.has_clearcoat_roughness_map ).toBe( false );
    expect( degraded.has_clearcoat_normal_map ).toBe( false );
    expect( degraded.has_specular_map ).toBe( false );
    expect( degraded.has_specular_color_map ).toBe( false );
    expect( degraded.has_diffuse_roughness_map ).toBe( false );
    expect( degraded.has_diffuse_roughness ).toBe( true );
    expect( degraded.shadow_stub ).toBe( true );
    expect( degraded.has_punctual ).toBe( false );
    // 係数の層とベース PBR マップは残る
    expect( degraded.has_iridescence ).toBe( true );
    expect( degraded.has_sheen ).toBe( true );
    expect( degraded.has_clearcoat ).toBe( true );
    for ( const key of Object.keys( FIVE_MAPS ) ) {
        expect( degraded[key] ).toBe( true );
    }
    expect( ModelMaterial.textureUsageFor( degraded ).fragment_textures ).toBe( 10 );

    const kinds = warn.mock.calls.map( c => c[0] );
    // variant を作るたびに縮退の 1 段ごとに警告する (間引かない)。先に縮退した shared は 9 段 (diffuse roughness は共有で落とさない)、
    // options は diffuse roughness が clearcoat と specular の間に入って 10 段
    const shared_kinds = [ "anisotropy map", "transmission map", "thickness map", "iridescence maps", "sheen maps",
                           "clearcoat maps", "specular maps", "shadow receiving", "punctual lights" ];
    const option_kinds = [ "anisotropy map", "transmission map", "thickness map", "iridescence maps", "sheen maps",
                           "clearcoat maps", "diffuse roughness map", "specular maps", "shadow receiving", "punctual lights" ];
    expect( kinds ).toHaveLength( 19 );
    [ ...shared_kinds, ...option_kinds ].forEach( ( kind, i ) => { expect( kinds[i] ).toContain( kind ); } );
} );


test( "when nothing more can be dropped the variant throws, naming the material and listing its samplers", () => {
    const scene = createScene( createGLStub( { max_texture_image_units: 4, max_combined_texture_image_units: 32 } ) );
    jest.spyOn( console, "warn" ).mockImplementation( () => {} );

    const options = { ...FIVE_MAPS, atmosphere_lighting_mode: AtmosphereLightingMode.OFF };
    let message = "";
    try {
        ModelMaterial.internVariant( scene, options );
    }
    catch ( error ) {
        message = error.message;
    }
    expect( message ).toContain( "ModelMaterial" );
    expect( message ).toContain( "9 fragment textures exceed the limit 4" );
    for ( const name of ModelMaterial.samplerListFor( { ...options, shadow_stub: true } ) ) {
        expect( message ).toContain( name );
    }
    expect( message ).not.toContain( "u_shadowMapArray" );
} );


test( "a GPU whose combined units cannot hold the shadow map drops shadow receiving through the variant key", () => {
    const scene = createScene( createGLStub( { max_texture_image_units: 16, max_combined_texture_image_units: 6 } ) );
    const warn = jest.spyOn( console, "warn" ).mockImplementation( () => {} );

    // 影 + 環境 + LUT 3 + 太陽と月の SkyView の 7 枚が、作業用ユニットを除いた 5 に収まるまで縮退する
    const material = ModelMaterial.internVariant( scene, { has_normal: true } );
    expect( material._options.no_moon_sky_view ).toBe( true );
    expect( material._options.shadow_stub ).toBe( true );
    expect( pipelineGlslOf( material ).fragment ).not.toContain( "sampler2DArrayShadow" );
    expect( warn ).toHaveBeenCalledTimes( 2 );
    expect( warn.mock.calls[0][0] ).toContain( "moon sky view" );
    expect( warn.mock.calls[0][0] ).toContain( "7 combined textures exceed the limit 5" );
    expect( warn.mock.calls[1][0] ).toContain( "shadow receiving" );
    expect( warn.mock.calls[1][0] ).toContain( "6 combined textures exceed the limit 5" );
} );


test( "the punctual variant of a full-budget variant is interned through the same degradation", () => {
    const scene = createScene( createGLStub( M2_PRO ) );
    jest.spyOn( console, "warn" ).mockImplementation( () => {} );

    const hook = createTexturedHook( { fragment_glsl: FRAGMENT_HOOK } );
    // 14 sampler (5 マップ + IBL + LUT 5 + 影 + フック 2) は収まり、+2 のランプで 16
    const base = ModelMaterial.internVariant( scene, { ...FIVE_MAPS, hook } );
    expect( base.options.hook.hashFor( scene.glenv ) ).toBe( hook.hashFor( scene.glenv ) );

    const stage = { punctual_grid: { enabled: true }, viewer: { scene } };
    const lit = base.selectDrawMaterial( stage );
    expect( lit ).not.toBe( base );
    expect( lit._options.has_punctual ).toBe( true );
    expect( lit.options.hook.hashFor( scene.glenv ) ).toBe( hook.hashFor( scene.glenv ) );
    expect( ModelMaterial.textureUsageFor( lit._options ).fragment_textures ).toBe( 16 );
} );


// --- 宣言数による縮退とドライバ ---------------------------------------------

test( "an over-budget variant is degraded by the declaration count before the driver ever sees it", () => {
    // ドライバが予算を超えるとして拒否する組合せ (ランプ + 影 + フックテクスチャ 2 枚 + clearcoat map 2 枚)
    const over_budget = fs => fs.includes( "u_punctual_cells" ) && fs.includes( "sampler2DArrayShadow" )
                            && fs.includes( "uniform sampler2D mask2;" ) && fs.includes( "u_clearcoat_texture" );
    const stub = createGLStub( M2_PRO );
    const scene = createScene( stub );
    const warn = jest.spyOn( console, "warn" ).mockImplementation( () => {} );

    const hook = createTexturedHook( { fragment_glsl: FRAGMENT_HOOK } );
    const options = { ...FIVE_MAPS, has_punctual: true, hook, has_clearcoat: true, has_clearcoat_map: true, has_clearcoat_roughness_map: true };
    // 縮退しない options のシェーダは、ドライバが拒否する組合せを宣言する
    expect( over_budget( pipelineGlslOf( new ModelMaterial( createGLEnvStub( createGLStub( M2_PRO ) ), options ) ).fragment ) ).toBe( true );

    const material = ModelMaterial.internVariant( scene, options );

    // 描くプログラムはパイプラインがこのディスクリプタから作る。internVariant はドライバへシェーダを渡さない
    expect( over_budget( pipelineGlslOf( material ).fragment ) ).toBe( false );
    expect( stub.of( "shaderSource" ) ).toHaveLength( 0 );
    expect( stub.of( "linkProgram" ) ).toHaveLength( 0 );
    expect( warn ).toHaveBeenCalledTimes( 2 );
    expect( warn.mock.calls[0][0] ).toContain( "18 fragment textures" );
    expect( warn.mock.calls[1][0] ).toContain( "17 fragment textures" );
} );


// --- 影キャスタ深度 variant ----------------------------------------------

test( "the depth_only variant describes the minimal shader pair and compiles no GL program itself", () => {
    const { sources, compiled } = createMaterialWithSources( {}, { depth_only: true } );

    expect( compiled ).toHaveLength( 0 );
    const vs = sources[0];
    expect( vs ).toContain( "u_obj_to_clip" );
    expect( vs ).not.toContain( "u_joint_matrices" );
} );


test( "the depth_only + has_skin variant applies the main-pass skinning formula", () => {
    const { sources } = createMaterialWithSources( {}, { depth_only: true, has_skin: true } );

    const vs = sources[0];
    // ジョイント行列はテクスチャから読む (uniform 配列は上限を作るので持たない)
    expect( vs ).toContain( "uniform highp sampler2D u_joint_matrices;" );
    expect( vs ).toContain( "texelFetch( u_joint_matrices, ivec2( 0, i ), 0 )" );
    expect( vs ).not.toContain( "uniform mat4 u_joint_matrices[" );
    expect( vs ).not.toContain( "MAX_SKIN_JOINTS" );
    // skin_matrix の合成は model.vert の HAS_SKIN と同一式 (4 ジョイント加重)
    expect( vs ).toContain( "a_weight.x * mapray_joint_matrix( int( a_joint.x ) )" );
    expect( vs ).toContain( "u_obj_to_clip * ( skin_matrix * a_position )" );
} );


test( "the main-pass has_skin variant reads joint matrices with texelFetch", () => {
    const { sources } = createMaterialWithSources( M2_PRO, { has_skin: true } );

    const vs = sources[0];
    expect( vs ).toContain( "a_joint" );
    expect( vs ).toContain( "uniform highp sampler2D u_joint_matrices;" );
    // 4 テクセル = 列優先 mat4 の 4 列
    for ( let c = 0; c < 4; ++c ) {
        expect( vs ).toContain( "texelFetch( u_joint_matrices, ivec2( " + c + ", i ), 0 )" );
    }
    expect( vs ).not.toContain( "uniform mat4 u_joint_matrices[" );
    expect( vs ).not.toContain( "MAX_SKIN_JOINTS" );
    expect( vs ).toContain( "a_weight.x * mapray_joint_matrix( int( a_joint.x ) )" );
} );


test( "the combined budget leaves the binder's work unit free", () => {
    const scene = createScene( createGLStub( { max_texture_image_units: 16, max_combined_texture_image_units: 6 } ) );
    jest.spyOn( console, "warn" ).mockImplementation( () => {} );

    // 宣言が 6 本ちょうどでも combined の上限 6 は使い切れない (最後のユニットは作業用)
    const options = { has_normal: true, atmosphere_lighting_mode: AtmosphereLightingMode.OFF, shadow_stub: true, has_texture: true, has_normal_map: true };
    expect( textureCounts( options ).combined ).toBe( 6 );
    expect( () => ModelMaterial.internVariant( scene, options ) ).toThrow( /6 combined textures exceed the limit 5/ );
} );
