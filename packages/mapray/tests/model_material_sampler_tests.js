// ModelMaterial の sampler の宣言 (samplerListFor) と、描画ごとのテクスチャのバインドのユニットテスト。
//
// 宣言とシェーダの一致、描画で sampler の uniform を送らないこと、描画ごとのバインドの省略回数、
// 値の無い sampler のフォールバック、予算の段別検査を固定する。
import { createGLStub, StubTexture, StubRenderbuffer, StubFramebuffer } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub } from "./mocks/glenv-stub.js";

global.WebGLTexture      = StubTexture;
global.WebGLRenderbuffer = StubRenderbuffer;
global.WebGLFramebuffer  = StubFramebuffer;

import GeoMath from "../dist/es/GeoMath";
import ModelMaterial from "../dist/es/ModelMaterial";
import B3dMaterial from "../dist/es/B3dMaterial";
import B3dPipeline from "../dist/es/B3dPipeline";
import ReceiverLighting from "../dist/es/ReceiverLighting";
import ModelPipeline from "../dist/es/ModelPipeline";
import { PUNCTUAL_LIGHTS_FORMAT } from "../dist/es/PunctualGrid";
import { GpuBuffer, TextureFormat } from "../dist/es/gpu/index";
import MaterialHook from "../dist/es/MaterialHook";
import FrameTextures from "../dist/es/FrameTextures";
import BindGroupLayout from "../dist/es/gpu/BindGroupLayout";
import PbrMaterial from "../dist/es/PbrMaterial";
import { AtmosphereLightingMode, registerAtmosphereTexturesTo } from "../dist/es/AtmosphereLighting";
import { fakeTexture, textureUnitNames } from "./helpers/texture";
import { pipelineGlslOf } from "./helpers/pipeline_glsl";
import { recordDraw } from "./helpers/shadow_stage";


// --- ヘルパー ---------------------------------------------------------

const OFF = AtmosphereLightingMode.OFF;

const ALL_EXTENSION_MAPS = {
    has_clearcoat: true, has_clearcoat_map: true, has_clearcoat_roughness_map: true, has_clearcoat_normal_map: true,
    has_sheen: true, has_sheen_color_map: true, has_sheen_roughness_map: true,
    has_iridescence: true, has_iridescence_map: true, has_iridescence_thickness_map: true,
    has_specular_map: true, has_specular_color_map: true,
    has_diffuse_roughness: true, has_diffuse_roughness_map: true,
    has_anisotropy: true, has_anisotropy_map: true,
    has_transmission: true, has_transmission_map: true, has_volume: true, has_volume_map: true,
};

const SHARED_MAPS = {
    occlusion_from_mr_map: true, specular_color_from_specular_map: true, clearcoat_roughness_from_clearcoat_map: true,
    sheen_roughness_from_color_map: true, iridescence_thickness_from_iridescence_map: true, diffuse_roughness_from_mr_map: true,
};

const BASE_MAPS = {
    has_texture: true, has_metallic_roughness_map: true, has_normal_map: true,
    has_emissive_map: true, has_occlusion_map: true,
};

const HOOK_FRAGMENT = "void material( inout MaterialInputs m ) { m.baseColor.rgb *= texture( mask, m.texcoord ).rgb; }";
const HOOK_VERTEX = "void materialVertex( inout VertexInputs v ) { v.position.z += 1.0; }";

function createHook( source )
{
    const hook = new MaterialHook( source );
    hook.setTexture( "mask", {} );
    return hook;
}


/** パリティ検査に使う variant。キーは検査の名前 */
const VARIANTS = {
    "plain, atmosphere off":      { atmosphere_lighting_mode: OFF },
    "physical atmosphere":        { atmosphere_lighting_mode: AtmosphereLightingMode.PHYSICAL },
    "simple atmosphere":          { atmosphere_lighting_mode: AtmosphereLightingMode.SIMPLE },
    "base maps":                  { ...BASE_MAPS },
    "extension maps":             { ...BASE_MAPS, ...ALL_EXTENSION_MAPS },
    "extension maps, no layers":  { has_clearcoat_map: true, has_sheen_color_map: true, has_iridescence_map: true },
    "shared maps":                { ...BASE_MAPS, ...ALL_EXTENSION_MAPS, ...SHARED_MAPS },
    "punctual":                   { has_punctual: true },
    "shadow stub":                { shadow_stub: true },
    "unlit":                      { is_unlit: true, has_texture: true },
    "skin":                       { has_skin: true },
    "fragment hook":              { hook: createHook( { fragment_glsl: HOOK_FRAGMENT } ) },
    "vertex hook":                { hook: createHook( { vertex_glsl: HOOK_VERTEX } ) },
    "both hooks":                 { hook: createHook( { fragment_glsl: HOOK_FRAGMENT, vertex_glsl: HOOK_VERTEX } ) },
    "vertex-only degraded hook":  { hook: createHook( { fragment_glsl: HOOK_FRAGMENT, vertex_glsl: HOOK_VERTEX } ), hook_vertex_only: true },
    "RID":                        { rid_material: true },
    "RID, skin, vertex hook":     { rid_material: true, has_skin: true, hook: createHook( { vertex_glsl: HOOK_VERTEX } ) },
    "depth only":                 { depth_only: true },
    "depth only, skin":           { depth_only: true, has_skin: true },
};

// GLSL の sampler 型 → レイアウトのテクスチャの種類と、WGSL でサンプラのバインドを持つか (整数テクスチャは textureLoad で読む)
const LAYOUT_OF_GLSL_TYPE = {
    sampler2D:            { texture: BindGroupLayout.TextureKind.FLOAT_2D,       sampler: true },
    usampler2D:           { texture: BindGroupLayout.TextureKind.UINT_2D,        sampler: false },
    usampler3D:           { texture: BindGroupLayout.TextureKind.UINT_3D,        sampler: false },
    sampler2DArrayShadow: { texture: BindGroupLayout.TextureKind.DEPTH_2D_ARRAY, sampler: true },
};

// 頂点ステージが texelFetch だけで読む sampler2D。WGSL では textureLoad で読むので、フィルタリングしない種類でサンプラを持たない
const FETCH_ONLY_LAYOUT = { texture: BindGroupLayout.TextureKind.UNFILTERABLE_FLOAT_2D, sampler: false };
const FETCH_ONLY_NAMES = new Set( [ "u_joint_matrices", "u_morph_targets" ] );


function createMaterial( options, stub_options = {} )
{
    const stub = createGLStub( { resolve_uniforms: true, ...stub_options } );
    const glenv = createGLEnvStub( stub );
    const material = new ModelMaterial( glenv, { has_normal: true, ...options } );
    return { material, stub };
}


/** `#define` / `#ifdef` / `#if defined()` を評価し、有効な行だけを返す (ドライバのプリプロセッサの代役) */
function activeLines( source )
{
    const defined = new Set();
    const stack = [];   // { on: この枝が有効, taken: どれかの枝が採用済み, parent: 外側が有効 }
    const holds = expr => {
        const js = expr.replace( /defined\s*\(\s*(\w+)\s*\)/g, ( _, name ) => String( defined.has( name ) ) )
                       .replace( /\b[A-Za-z_]\w*\b/g, name => ( name === "true" || name === "false" ? name : "0" ) );
        return Function( `return !!( ${js} );` )();
    };
    const lines = [];
    for ( const line of source.replace( /\/\/.*/g, "" ).split( "\n" ) ) {
        const m = /^\s*#\s*(\w+)\s*(.*)$/.exec( line );
        const top = stack[stack.length - 1];
        const live = !top || top.on;
        if ( !m ) { if ( live ) lines.push( line ); continue; }
        const [ , directive, rest ] = m;
        if ( directive === "ifdef" || directive === "ifndef" || directive === "if" ) {
            const cond = !live ? false
                : directive === "if" ? holds( rest )
                : defined.has( rest.trim() ) === ( directive === "ifdef" );
            stack.push( { on: cond, taken: cond, parent: live } );
        }
        else if ( directive === "elif" ) {
            top.on = top.parent && !top.taken && holds( rest );
            top.taken = top.taken || top.on;
        }
        else if ( directive === "else" ) {
            top.on = top.parent && !top.taken;
            top.taken = true;
        }
        else if ( directive === "endif" ) {
            stack.pop();
        }
        else if ( live && directive === "define" ) {
            defined.add( rest.split( /\s+/ )[0] );
        }
    }
    return lines;
}


/** パイプラインのディスクリプタの GLSL の有効な `uniform …sampler… name` を { 名前: GLSL の型 } で返す */
function declaredSamplers( material )
{
    const declared = new Map();
    const re = /^\s*uniform\s+(?:highp\s+|mediump\s+|lowp\s+)?(\w*sampler\w+)\s+(\w+)/;
    const { vertex, fragment } = pipelineGlslOf( material );
    for ( const source of [ vertex, fragment ] ) {
        for ( const line of activeLines( source ) ) {
            const m = re.exec( line );
            if ( m ) declared.set( m[2], m[1] );
        }
    }
    return declared;
}


/** activeTexture と bindTexture の組を { unit, target, texture } の列にする */
function bindsOf( stub )
{
    const binds = [];
    let unit = -1;
    for ( const call of stub.calls ) {
        if ( call.name === "activeTexture" ) unit = call.args[0] - stub.gl.TEXTURE0;
        if ( call.name === "bindTexture" ) binds.push( { unit, target: call.args[0], texture: call.args[1] } );
    }
    return binds;
}


function createStageMock( frame_textures = new FrameTextures() )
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
            light_shadow: null,
        },
    };
}


/** マテリアルのバリアントのフレームのグループのレイアウト */
function frameLayoutOf( options )
{
    return ModelPipeline.bindGroupLayouts( { has_normal: true, ...options } ).find( layout => FrameTextures.isFrameLayout( layout ) );
}


/** フレームのグループを作ったときにバインドするリソースを名前で取得する表 */
function frameResources( device, frame, layout )
{
    const fill = jest.spyOn( device, "fillBindGroupResources" );
    frame.groupFor( device, layout );
    const resources = { ...fill.mock.calls.pop()[1] };
    fill.mockRestore();
    return resources;
}


function without( table, name )
{
    const { [name]: _omit, ...rest } = table;
    return rest;
}


/** エンコーダと同じく記録の中で `draw` を呼び、ユニット番号から記録したテクスチャを返す */
function recordTextures( material, draw )
{
    return recordDraw( material, material.draw_uniforms, draw ).textures;
}


function createPrimitiveMock( base_texture )
{
    const pbr = new PbrMaterial( base_texture ? { base_color_texture: { texture: fakeTexture( { handle: base_texture } ) } } : {} );
    return { transform: GeoMath.setIdentity( GeoMath.createMatrix() ), properties: pbr };
}


// --- 宣言とシェーダの一致 ------------------------------------------------

test.each( Object.entries( VARIANTS ) )( "the declaration equals the shader's sampler uniforms: %s", ( _name, options ) => {
    const { material } = createMaterial( options );

    const declared = declaredSamplers( material );
    const list = ModelMaterial.samplerListFor( options );
    expect( [ ...list ].sort() ).toEqual( [ ...declared.keys() ].sort() );

    const variant = { has_normal: true, ...options };
    const layouts = ModelPipeline.bindGroupLayouts( variant );
    for ( const name of list ) {
        const entry = layouts.map( layout => layout.get( name ) ).find( e => e !== undefined );
        const expected = FETCH_ONLY_NAMES.has( name ) ? FETCH_ONLY_LAYOUT : LAYOUT_OF_GLSL_TYPE[declared.get( name )];
        expect( { name, texture: entry.texture ?? BindGroupLayout.TextureKind.FLOAT_2D, sampler: ModelPipeline.needsSampler( variant, name ) } )
            .toEqual( { name, ...expected } );
    }
} );


test( "the declaration order is material textures, hook, shared textures, then the joint matrices", () => {
    const hook = createHook( { fragment_glsl: HOOK_FRAGMENT } );
    const names = ModelMaterial.samplerListFor( {
        ...BASE_MAPS, has_punctual: true, has_skin: true, hook, atmosphere_lighting_mode: OFF,
    } );

    expect( names ).toEqual( [
        "u_base_image", "u_metallic_roughness_texture", "u_normal_texture", "u_emissive_texture", "u_occlusion_texture",
        "mask",
        "u_shadowMapArray", "u_punctual_cells", "u_punctual_list",
        "u_env_cubemap", "u_transmittance_lut", "u_multi_scattering_lut", "u_aerial_perspective_lut",
        "u_joint_matrices",
    ] );
} );


// --- sampler の uniform -------------------------------------------------

test( "a draw does not send the sampler uniforms", () => {
    const options = { ...BASE_MAPS, has_skin: true, atmosphere_lighting_mode: OFF };
    const { material, stub } = createMaterial( options );
    const list = ModelMaterial.samplerListFor( options );

    // sampler はユニットの番号で記録する。描画ごとのブロックに sampler の uniform を置くと、その値を描画ごとに送ることになる
    expect( material.draw_uniforms.uniforms.map( u => u.name ).filter( name => list.includes( name ) ) ).toEqual( [] );

    stub.clear();
    const textures = [ new StubTexture(), new StubTexture() ];
    const draws = textures.map( texture =>
        recordTextures( material, () => material.setParameters( createStageMock(), createPrimitiveMock( texture ) ) ) );
    expect( draws.map( recorded => recorded.get( material._units[list.indexOf( "u_base_image" )] ).handle ) ).toEqual( textures );
    expect( stub.calls.filter( c => c.name.startsWith( "uniform" ) ) ).toEqual( [] );
} );


// --- 描画ごとのバインド ----------------------------------------------------

// 記録したテクスチャが同じならエンコーダはマテリアルのグループを使い回す (draw_recorder_tests)。
// 同じ描画で記録が変われば無駄なグループを作り、違う描画で変わらなければ前のテクスチャで描く
test( "a repeated identical draw records the same textures, one changed texture changes only its unit", () => {
    const options = { has_texture: true, atmosphere_lighting_mode: OFF };
    const { material, stub } = createMaterial( options );
    const stage = createStageMock();
    const first = new StubTexture();
    const unit = material._units[ModelMaterial.samplerListFor( options ).indexOf( "u_base_image" )];
    // 構築子が既定のテクスチャを作るときのバインドは、描画のバインドではない
    stub.clear();
    const draw = texture => [ ...recordTextures( material, () => material.setParameters( stage, createPrimitiveMock( texture ) ) ) ]
        .map( ( [ u, texture ] ) => [ u, texture.handle ] );

    const after_first = draw( first );
    expect( new Map( after_first ).get( unit ) ).toBe( first );

    expect( draw( first ) ).toEqual( after_first );

    const second = new StubTexture();
    const changed = draw( second );
    expect( new Map( changed ).get( unit ) ).toBe( second );
    expect( changed.filter( ( [ u ] ) => u !== unit ) ).toEqual( after_first.filter( ( [ u ] ) => u !== unit ) );
    expect( changed.map( ( [ u ] ) => u ) ).toEqual( after_first.map( ( [ u ] ) => u ) );
    expect( bindsOf( stub ) ).toEqual( [] );
} );


test( "a missing shadow map binds the declared depth fallback at its frame entry, a registered one replaces only that entry", () => {
    const options = { has_texture: true, atmosphere_lighting_mode: OFF };
    const { material } = createMaterial( options );
    const device = material.glenv._device;
    const layout = frameLayoutOf( options );
    const entry = layout.entries.find( e => e.name === "u_shadowMapArray" );
    const frame = new FrameTextures();

    // エンコーダはマテリアルが共有テクスチャとして宣言したユニットを、フレームのグループでバインドする
    const index = ModelMaterial.samplerListFor( options ).indexOf( "u_shadowMapArray" );
    expect( material._frame_units[index] ).toBe( true );

    const empty = frameResources( device, frame, layout );
    expect( empty.u_shadowMapArray ).toBe( device.fallbackTexture( entry.fallback, entry.texture ) );

    // 本物のシャドウマップと同じく、カスケードをレイヤーに持つ深度の 2D 配列 (次元が合わないとグループを作れない)
    const shadow_map = device.createTexture( { width: 1, height: 1, layers: 2, format: TextureFormat.Format.DEPTH32F,
                                               usage: { render_target: true } } );
    frame.set( "shadow_map", shadow_map );
    const registered = frameResources( device, frame, layout );
    expect( registered.u_shadowMapArray ).toBe( shadow_map );
    expect( without( registered, "u_shadowMapArray" ) ).toEqual( without( empty, "u_shadowMapArray" ) );
} );


test( "frame table entries of the punctual grid and the environment reach their frame entries", () => {
    const options = { has_punctual: true, atmosphere_lighting_mode: OFF };
    const { material } = createMaterial( options );
    const device = material.glenv._device;
    const frame = new FrameTextures();
    // PunctualGrid と同じ次元と形式 (セルは 3D、リストは 2D の R32UI)。次元が合わないとグループを作れない
    const texture = option => device.createTexture( { width: 1, height: 1, ...option } );
    const cells = texture( { depth: 2, format: TextureFormat.Format.R32UI } );
    const grid_list = texture( { format: TextureFormat.Format.R32UI } );
    const env = texture( { format: TextureFormat.Format.RGBA8 } );
    frame.setBuffer( "punctual_lights", device.createBuffer( PUNCTUAL_LIGHTS_FORMAT.byte_size, GpuBuffer.Usage.UNIFORM ) );
    frame.set( "punctual_cells", cells );
    frame.set( "punctual_list",  grid_list );
    frame.set( "env_cubemap",    env );

    const list = ModelMaterial.samplerListFor( options );
    for ( const name of [ "u_punctual_cells", "u_punctual_list", "u_env_cubemap" ] ) {
        expect( [ name, material._frame_units[list.indexOf( name )] ] ).toEqual( [ name, true ] );
    }
    const resources = frameResources( device, frame, frameLayoutOf( options ) );
    expect( resources.u_punctual_cells ).toBe( cells );
    expect( resources.u_punctual_list ).toBe( grid_list );
    expect( resources.u_env_cubemap ).toBe( env );
} );


test( "atmosphere LUTs are registered under their frame names and removed when unavailable", () => {
    const aerial = new StubTexture(), transmittance = new StubTexture(), multi = new StubTexture(), skyview = new StubTexture();
    const moon_skyview = new StubTexture();
    // AtmosphereLUT は WebGL2 の GpuTexture を返し、フレームの表にもそのまま含まれる
    const gpu = handle => ( { handle } );
    const textures = [ aerial, transmittance, multi, skyview, moon_skyview ].map( gpu );
    const lut = {
        getAerialPerspectiveLUTTexture: () => textures[0],
        getTransmittanceLUTTexture:     () => textures[1],
        getMultiScatteringLUTTexture:   () => textures[2],
        getSkyViewLUTTexture:           () => textures[3],
        getMoonSkyViewLUTTexture:       () => textures[4],
    };
    const viewer = { atmosphere: { getLUT: () => lut, isAerialPerspectiveSampled: () => true }, sun: {} };
    const frame = new FrameTextures();
    const names = [ "atmo_aerial", "atmo_transmittance", "atmo_multi_scattering", "atmo_sky_view", "atmo_moon_sky_view" ];

    registerAtmosphereTexturesTo( viewer, frame );
    expect( names.map( n => frame.get( n ) ) ).toEqual( textures );
    names.forEach( ( n, i ) => expect( frame.get( n ) ).toBe( textures[i] ) );

    registerAtmosphereTexturesTo( { atmosphere: undefined }, frame );
    expect( names.map( n => frame.get( n ) ) ).toEqual( [ undefined, undefined, undefined, undefined, undefined ] );
} );


test( "the joint matrices of a setParameters draw are reset to the empty texture, not left from a previous skin", () => {
    const options = { has_skin: true, atmosphere_lighting_mode: OFF };
    const { material } = createMaterial( options );
    const index = ModelMaterial.samplerListFor( options ).indexOf( "u_joint_matrices" );
    const unit = material._units[index];
    const skin = { handle: new StubTexture() };

    const skinned = recordTextures( material, () => material.bindDraw( createStageMock(), { world_matrix: GeoMath.setIdentity( GeoMath.createMatrix() ), material: new PbrMaterial(), mirrored: false, skin: { gpu_texture: skin } } ) );
    expect( skinned.get( unit ) ).toBe( skin );

    // バインドしなかったユニットはエンコーダがレイアウトのフォールバック (空のテクスチャ) で埋める
    const plain = recordTextures( material, () => material.setParameters( createStageMock(), createPrimitiveMock() ) );
    expect( plain.has( unit ) ).toBe( false );
} );


// --- FrameTextures を使わない材質との共存 ------------------------------------

function createB3dStageMock( light_shadow )
{
    const identity = GeoMath.setIdentity( GeoMath.createMatrix() );
    const viewer = {
        atmosphere: undefined,
        canvas_element: { width: 4, height: 4 },
        sun: undefined,
        moon: undefined,
        light_shadow,
        frame_number: 1,
    };
    return {
        _pstage: { viewer, view_to_gocs: identity, gocs_to_view: identity, ldr_output: false, punctual_grid: null },
        _view_to_gocs: identity,
        _gocs_to_view: identity,
        _a0cs_to_clip: identity,
        _a0cs_to_view: identity,
        _a0cs_to_gocs: identity,
        _clip_flag: false,
        _ldr_output: false,
        _punctual_grid: undefined,
        _viewer: viewer,
    };
}


test( "after a ModelMaterial draw with a registered shadow map, a B3dMaterial records no shadow map and leaves it to its frame group", () => {
    const stub = createGLStub();
    const glenv = createGLEnvStub( stub );
    const model = new ModelMaterial( glenv, { has_normal: true, ...BASE_MAPS, atmosphere_lighting_mode: OFF } );
    const b3d = new B3dMaterial( glenv, { atmosphere_lighting_mode: OFF } );

    const b3d_shadow = { name: "b3d shadow map" };
    const light_shadow = {
        enabled: true,
        shadow_map_gpu_texture: b3d_shadow,
        computeViewToShadowMatrices: () => new Float32Array( 64 ),
        cascade_split_distances: [ 0, 0, 0, 0 ],
        cascade_texel_world_sizes: [ 0, 0, 0, 0 ],
        cascade_depth_world_sizes: [ 0, 0, 0, 0 ],
        light_direction: [ 0, 0, 1 ],
        texel_size: 1, depth_bias: 0, normal_bias: 0, normal_offset_max: 1,
        shader_depth_bias: 0, shader_normal_bias: 0, shadow_far: 3000,
        pcf_kernel: 3, cascade_fade_start: 0.85, shadow_debug_index: 0,
    };
    const b3d_stage = createB3dStageMock( light_shadow );

    // 直前に別のマテリアルがフレームの表のシャドウマップで描いても、B3D の記録へ持ち込まない
    const frame = new FrameTextures();
    frame.set( "shadow_map", { handle: new StubTexture() } );
    recordTextures( model, () => model.setParameters( createStageMock( frame ), createPrimitiveMock( new StubTexture() ) ) );

    // B3D はエンコーダで描くので GL のユニットをバインドしない。シャドウマップはフレームのグループがバインドする
    stub.clear();
    const record = draw => recordTextures( b3d, draw );
    const first  = record( () => b3d.setParameters( b3d_stage, b3d_stage._a0cs_to_gocs, { handle: { name: "tile" } } ) );
    const second = record( () => {} );
    const table = B3dPipeline.textureUnitsOf( b3d.pipeline_variant );
    const name_of = new Map( textureUnitNames( table ).map( name => [ table.require( name ), name ] ) );
    for ( const textures of [ first, second ] ) {
        expect( [ ...textures.values() ] ).not.toContain( b3d_shadow );
        expect( [ ...textures.keys() ].map( u => name_of.get( u ) ) ).not.toContain( "u_shadowMapArray" );
    }
    expect( textureUnitNames( table ) ).toContain( "u_shadowMapArray" );
    expect( ReceiverLighting.SHADOW_FRAME_BINDINGS.get( "u_shadowMapArray" ) ).toBeDefined();
    expect( FrameTextures.isFrameLayout( ReceiverLighting.SHADOW_FRAME_BINDINGS ) ).toBe( true );
    expect( bindsOf( stub ) ).toEqual( [] );
} );


// --- 予算 ---------------------------------------------------------------

test( "the vertex stage budget counts the joint matrices and throws when it cannot be met", () => {
    const stub = createGLStub( { max_vertex_texture_image_units: 0 } );
    const scene = { glenv: createGLEnvStub( stub ), viewer: {}, pbr_quality: "full" };
    expect( () => ModelMaterial.internVariant( scene, { has_normal: true, has_skin: true, atmosphere_lighting_mode: OFF } ) )
        .toThrow( /ModelMaterial.*1 vertex textures exceed the limit 0.*u_joint_matrices/ );
} );
