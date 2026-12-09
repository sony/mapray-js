// ModelMaterial をエンコーダで記録するときの値の置き場所と、WebGPU の sampler 予算のテスト
//
// 記録中は描画ごとの uniform を 0 で始まる新しい領域へ書くので、GL を直接呼ぶ経路が同じリストの中で省く値も毎回書く。
// ステージごとの値はマテリアルが書かずにステージの値の表が作り、マテリアルのテクスチャは GL へ送らずにユニット番号で残す。
// フレームのテクスチャとライトの値はフレームのグループ (FrameTextures) がバインドするので、マテリアルは記録しない。
import { createGLStub, StubTexture, StubRenderbuffer, StubFramebuffer } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub, createWebGPUDeviceStub } from "./mocks/glenv-stub.js";

global.WebGLTexture      = StubTexture;
global.WebGLRenderbuffer = StubRenderbuffer;
global.WebGLFramebuffer  = StubFramebuffer;

import ModelMaterial from "../dist/es/ModelMaterial";
import ModelPipeline from "../dist/es/ModelPipeline";
import StageUniforms from "../dist/es/StageUniforms";
import RenderPipeline from "../dist/es/gpu/RenderPipeline";
import FrameTextures from "../dist/es/FrameTextures";
import { ATMOSPHERE_BLOCK, LDR_OUTPUT_BLOCK, PUNCTUAL_BLOCK, SHADOW_BLOCK, SKY_VIEW_BLOCK, VIEW_BLOCK } from "../dist/es/AtmosphereUniforms";
import SamplerState from "../dist/es/gpu/SamplerState";
import BindGroupLayout from "../dist/es/gpu/BindGroupLayout";
import PbrMaterial from "../dist/es/PbrMaterial";
import MaterialHook from "../dist/es/MaterialHook";
import { AtmosphereLightingMode } from "../dist/es/AtmosphereLighting";
import { createWorld, textureRef, transformed, renderable, labeled, XFORM } from "./helpers/model_material_draws";
import { textureUnitNames } from "./helpers/texture";


/** 記録のユニット番号から、ディスクリプタのレイアウトのバインドの名前 */
function nameOf( material, unit )
{
    const units = RenderPipeline.textureUnits( ModelPipeline.bindGroupLayouts( material.options ) );
    return textureUnitNames( units ).find( name => units.require( name ) === unit ) ?? null;
}


const OFF = AtmosphereLightingMode.OFF;


function alloc( format )
{
    const buffer = new ArrayBuffer( format.byte_size );
    return { f32: new Float32Array( buffer ), i32: new Int32Array( buffer ), generation: 0 };
}


/** 領域から 1 本の uniform を読む (float はそのまま、整数型は int で) */
function read( format, allocation, name )
{
    const uniform = format.require( name );
    const view = /INT|BOOL/.test( uniform.type ) ? allocation.i32 : allocation.f32;
    return Array.from( view.subarray( uniform.byte_offset >> 2, ( uniform.byte_offset + uniform.byte_size ) >> 2 ) );
}


/**
 * 描画ごとに新しい描画の領域で記録する
 *
 * `pass` は、グループ 0 のレイアウトが読むステージごとのブロックの、ステージの値の表が作った値 (フォーマットから詰めた値)。
 */
function recorder( material, stage )
{
    const layout = ModelPipeline.bindGroupLayouts( material.options )[0];
    const pass = new Map( StageUniforms.entriesOf( layout ).map( entry => [ entry.format, stage.stage_uniforms.blockOf( entry ) ] ) );
    return {
        pass,
        record( draw ) {
            const allocation = alloc( ModelPipeline.DRAW_UNIFORMS );
            material.beginRecording( new Map( [ [ ModelPipeline.DRAW_UNIFORMS, allocation ] ] ) );
            try {
                draw();
            }
            finally {
                // 戻り値は次の記録で使い回されるのでコピーする
                var textures = new Map( material.endRecording() );
            }
            return { draw: allocation, textures };
        },
    };
}


const uniformCalls = stub => stub.calls.filter( c => /^uniform/.test( c.name ) ).length;


test( "every draw of a list records the material and frame values that the immediate path sends once", () => {
    const world = createWorld( { shadow: true, frame: [ [ "shadow_map", "2d_array" ], [ "atmo_transmittance", "2d" ] ] } );
    const material = new ModelMaterial( world.glenv, { atmosphere_lighting_mode: OFF, has_normal: true, has_texture: true } );
    const pbr = new PbrMaterial( { base_color: [ 0.5, 0.25, 0.125, 1 ], base_color_texture: textureRef( "base", 1, XFORM ) } );
    material.bindProgram();
    const { pass, record } = recorder( material, world.stage );
    const calls_before = uniformCalls( world.stub );

    const draws = [ 0, 1 ].map( i => record( () => material.bindDraw( world.stage, renderable( pbr, transformed( i ) ) ) ) );

    // 記録は GL へ何も送らない
    expect( uniformCalls( world.stub ) ).toBe( calls_before );
    const D = ModelPipeline.DRAW_UNIFORMS;
    draws.forEach( ( { draw, textures }, i ) => {
        expect( read( D, draw, "u_base_color" ) ).toEqual( [ 0.5, 0.25, 0.125, 1 ] );
        expect( read( D, draw, "u_base_uv_set" ) ).toEqual( [ 1 ] );
        expect( read( D, draw, "u_base_uv_xform" ).some( v => v !== 0 ) ).toBe( true );
        expect( read( D, draw, "u_obj_to_gocs" ) ).toEqual( Array.from( Float32Array.from( transformed( i ) ) ) );
        expect( read( D, draw, "u_winding_sign" ) ).toEqual( [ 1 ] );

        // テクスチャはユニット番号で残り、番号はディスクリプタのバインドの名前へ戻せる
        const named = new Map( [ ...textures ].map( ( [ unit, texture ] ) => [ nameOf( material, unit ), texture ] ) );
        expect( named.get( "u_base_image" ) ).toBe( pbr.base_color_texture.texture.handle );
        expect( named.has( "u_shadowMapArray" ) ).toBe( false );
        expect( named.has( "u_transmittance_lut" ) ).toBe( false );
    } );
    const frame = ModelPipeline.bindGroupLayouts( material.options )[ModelPipeline.FRAME_GROUP];
    expect( frame.get( "u_shadowMapArray" ) ).toBeDefined();
    expect( frame.get( "u_transmittance_lut" ) ).toBeDefined();
    expect( FrameTextures.isFrameLayout( frame ) ).toBe( true );
    expect( read( SHADOW_BLOCK, pass.get( SHADOW_BLOCK ), "u_shadow_enabled" ) ).toEqual( [ 1 ] );
    expect( read( VIEW_BLOCK, pass.get( VIEW_BLOCK ), "u_view_to_gocs_rot" ).some( v => v !== 0 ) ).toBe( true );
    expect( read( VIEW_BLOCK, pass.get( VIEW_BLOCK ), "u_sun_sin_radius" )[0] ).toBeGreaterThan( 0 );
} );


test( "a recorded draw of a morphed or skinned node writes its weights, texture size and joint GpuTexture every time", () => {
    const world = createWorld();
    const material = new ModelMaterial( world.glenv, { atmosphere_lighting_mode: OFF, has_normal: true, has_skin: true, morph_targets: 2 } );
    // GL を直接呼ぶ経路は生のハンドルを、記録はバインドグループへ入れる GpuTexture を使う
    const morph = { handle: labeled( "morph" ), gpu_texture: labeled( "morph gpu" ), width: 64, rows_per_target: 3 };
    const skin = { handle: labeled( "joints" ), gpu_texture: labeled( "joints gpu" ) };
    material.bindProgram();
    const { record } = recorder( material, world.stage );
    const draw = () => material.bindDraw( world.stage, renderable( new PbrMaterial(), transformed( 0 ),
                                                                   { morph, skin, morph_weights: new Float32Array( [ 0.25, 0.75 ] ) } ) );
    const D = ModelPipeline.DRAW_UNIFORMS;
    for ( const { draw: allocation, textures } of [ record( draw ), record( draw ) ] ) {
        expect( read( D, allocation, "u_morph_weights" ) ).toEqual( [ 0.25, 0.75, 0, 0, 0, 0, 0, 0 ] );
        expect( read( D, allocation, "u_morph_width" ) ).toEqual( [ 64 ] );
        expect( read( D, allocation, "u_morph_rows" ) ).toEqual( [ 3 ] );
        const named = new Map( [ ...textures ].map( ( [ unit, texture ] ) => [ nameOf( material, unit ), texture ] ) );
        expect( named.get( "u_joint_matrices" ) ).toBe( skin.gpu_texture );
        expect( named.get( "u_morph_targets" ) ).toBe( morph.gpu_texture );
    }
} );


test( "a recorded punctual draw puts the light link in the draw block and the grid values in the frame block", () => {
    const world = createWorld( { grid: true, frame: [ [ "punctual_cells", "3d" ], [ "punctual_list", "2d" ] ] } );
    const material = new ModelMaterial( world.glenv, { atmosphere_lighting_mode: OFF, has_normal: true, has_punctual: true } );
    material.bindProgram();
    const { pass, record } = recorder( material, world.stage );
    const draws = [ 5, 6 ].map( mask => record( () => material.bindDraw( world.stage, renderable( new PbrMaterial(), transformed( 0 ),
                                                                                                 { light_receive_mask: mask } ) ) ) );

    expect( draws.map( d => read( ModelPipeline.DRAW_UNIFORMS, d.draw, "u_punctual_light_exclude" ) ) ).toEqual( [ [ ~5 ], [ ~6 ] ] );
    expect( read( PUNCTUAL_BLOCK, pass.get( PUNCTUAL_BLOCK ), "u_punctual_dir_lux" ) ).toEqual( [ 12.5 ] );
    expect( read( VIEW_BLOCK, pass.get( VIEW_BLOCK ), "u_gocs_to_view_rot" ).some( v => v !== 0 ) ).toBe( true );
    const frame = ModelPipeline.bindGroupLayouts( material.options )[ModelPipeline.FRAME_GROUP];
    expect( frame.get( "MaprayPunctualLights" ) ).toBeDefined();
    expect( FrameTextures.isFrameLayout( frame ) ).toBe( true );
    for ( const { textures } of draws ) {
        const names = [ ...textures.keys() ].map( unit => nameOf( material, unit ) );
        expect( names ).not.toContain( "u_punctual_cells" );
        expect( names ).not.toContain( "u_punctual_list" );
    }
} );


test( "the material describes its pipeline from the same variant on both backends, including shadow depth variants and the hook's pick and shadow depth variants", () => {
    const world = createWorld();
    const material = new ModelMaterial( world.glenv, { atmosphere_lighting_mode: OFF, has_normal: true } );
    expect( material.draw_uniforms ).toBe( ModelPipeline.DRAW_UNIFORMS );
    expect( StageUniforms.entriesOf( ModelPipeline.bindGroupLayouts( material.options )[0] ).map( entry => entry.format ) )
        .toEqual( [ VIEW_BLOCK, ATMOSPHERE_BLOCK, LDR_OUTPUT_BLOCK, SHADOW_BLOCK, PUNCTUAL_BLOCK, SKY_VIEW_BLOCK ] );
    const option = material.describePipeline( {}, {} );
    expect( option.shader.fragment_glsl ).toContain( "#define HAS_NORMAL" );
    expect( option.bind_group_layouts ).toEqual( [ ...ModelPipeline.bindGroupLayouts( material.options ) ] );

    const webgpu = new ModelMaterial( createGLEnvStub( createGLStub(), { backend: "webgpu" } ), { atmosphere_lighting_mode: OFF, has_normal: true } );
    expect( webgpu.describePipeline( {}, {} ).shader.fragment_wgsl ).toEqual( expect.any( String ) );

    const depth = new ModelMaterial( world.glenv, { depth_only: true } );
    expect( depth.describePipeline( {}, {} ).shader.fragment_glsl ).toEqual( expect.any( String ) );
    const webgpu_depth = new ModelMaterial( createGLEnvStub( createGLStub(), { backend: "webgpu" } ), { depth_only: true } );
    expect( webgpu_depth.describePipeline( {}, {} ).shader.fragment_wgsl ).toEqual( expect.any( String ) );
    const webgpu_cutout = new ModelMaterial( createGLEnvStub( createGLStub(), { backend: "webgpu" } ), { depth_only: true, alpha_mode: "MASK", has_texture: true } );
    expect( webgpu_cutout.describePipeline( {}, {} ).shader.fragment_wgsl ).toEqual( expect.any( String ) );

    const hook = new MaterialHook( { vertex_glsl: "void materialVertex( inout VertexInputs v ) { v.position.z += 1.0; }" } );
    expect( new ModelMaterial( world.glenv, { atmosphere_lighting_mode: OFF, has_normal: true, hook } ).describePipeline( {}, {} ).label ).toBe( "model" );
    expect( new ModelMaterial( world.glenv, { rid_material: true, has_normal: true, hook } ).describePipeline( {}, {} ).label ).toBe( "model_rid" );
    expect( new ModelMaterial( world.glenv, ModelMaterial.depthOptionsFor( { has_normal: true, hook } ) ).describePipeline( {}, {} ).label ).toBe( "model_depth" );
} );


// --- WebGPU の sampler 予算 -----------------------------------------------

function webgpuGLEnv( limits )
{
    return createGLEnvStub( createGLStub(), { backend: "webgpu", _device: createWebGPUDeviceStub( limits ) } );
}


const FULL = {
    atmosphere_lighting_mode: AtmosphereLightingMode.PHYSICAL, has_normal: true, has_tangent: true, has_punctual: true,
    has_texture: true, has_metallic_roughness_map: true, has_normal_map: true, has_emissive_map: true, has_occlusion_map: true,
    has_specular_map: true, has_specular_color_map: true, has_diffuse_roughness: true, has_diffuse_roughness_map: true,
    has_clearcoat: true, has_clearcoat_map: true, has_clearcoat_roughness_map: true, has_clearcoat_normal_map: true,
    has_sheen: true, has_sheen_color_map: true, has_sheen_roughness_map: true,
    has_iridescence: true, has_iridescence_map: true, has_iridescence_thickness_map: true,
    has_anisotropy: true, has_anisotropy_map: true,
    has_transmission: true, has_transmission_map: true, has_volume: true, has_volume_map: true,
    has_skin: true, morph_targets: 2,
};


test( "with the default WebGPU limits a variant drops the same features as on a WebGL2 GPU with 16 texture units", () => {
    const webgl2 = createGLEnvStub( createGLStub( { max_texture_image_units: 16, max_vertex_texture_image_units: 16, max_combined_texture_image_units: 32 } ) );
    const webgpu = webgpuGLEnv( { maxSampledTexturesPerShaderStage: 16, maxSamplersPerShaderStage: 16 } );
    const dropped = glenv => {
        const degraded = [];
        const options = ModelMaterial._fitSamplerBudget( glenv, FULL, degraded );
        return { options, features: degraded.map( ( [ what ] ) => what ) };
    };
    const on_webgl2 = dropped( webgl2 );
    expect( on_webgl2.features.length ).toBeGreaterThan( 0 );
    expect( dropped( webgpu ) ).toEqual( on_webgl2 );
} );


test( "WebGPU counts samplers apart from textures and leaves the integer and fetched textures out of the samplers", () => {
    // フラグメントステージのテクスチャ 18 本 (マテリアル 9・影・点光源の整数 2・環境・LUT 3・Sky-View 2)。サンプラが要るのは整数の 2 本を除く 16 本
    const options = {
        atmosphere_lighting_mode: AtmosphereLightingMode.PHYSICAL, has_normal: true, has_punctual: true,
        has_texture: true, has_metallic_roughness_map: true, has_normal_map: true, has_emissive_map: true, has_occlusion_map: true,
        has_specular_map: true, has_specular_color_map: true, has_diffuse_roughness: true, has_diffuse_roughness_map: true,
        has_clearcoat: true, has_clearcoat_map: true,
        has_skin: true, morph_targets: 2,
    };
    expect( ModelMaterial.textureUsageFor( options ) ).toEqual( { fragment_textures: 18, fragment_samplers: 16, vertex_textures: 2, vertex_samplers: 0 } );
    const fit = limits => {
        const degraded = [];
        ModelMaterial._fitSamplerBudget( webgpuGLEnv( limits ), options, degraded );
        return degraded;
    };
    expect( fit( { maxSampledTexturesPerShaderStage: 48, maxSamplersPerShaderStage: 16 } ) ).toEqual( [] );
    expect( fit( { maxSampledTexturesPerShaderStage: 48, maxSamplersPerShaderStage: 15 } ) )
        .toEqual( [ [ "moon sky view", "16 fragment samplers exceed the limit 15" ] ] );
    expect( fit( { maxSampledTexturesPerShaderStage: 17, maxSamplersPerShaderStage: 16 } )[0] )
        .toEqual( [ "moon sky view", "18 fragment textures exceed the limit 17" ] );
    expect( ModelMaterial.maxSkinJoints( webgpuGLEnv( { maxSampledTexturesPerShaderStage: 16, maxSamplersPerShaderStage: 16 } ) ) ).toBe( 8192 );
} );


test( "a transmission variant's frame group reads the scene snapshot through a trilinear clamped sampler and leaves the other samplers to their textures", () => {
    const material = new ModelMaterial( createWorld().glenv, { atmosphere_lighting_mode: OFF, has_normal: true, has_transmission: true } );
    const frame = ModelPipeline.bindGroupLayouts( material.options )[ModelPipeline.FRAME_GROUP];
    expect( frame.get( "u_scene_snapshot_sampler" ) ).toBeDefined();
    // 組んだリソースをそのまま返すデバイス。フォールバックは見ない
    const device = { fillBindGroupResources() {}, getBindGroup: ( layout, resources ) => ( { layout, resources } ) };
    const { resources } = new FrameTextures().groupFor( device, frame );
    const sampler = resources["u_scene_snapshot_sampler"];
    expect( [ sampler.min_filter, sampler.mag_filter, sampler.mip_filter ] )
        .toEqual( [ SamplerState.Filter.LINEAR, SamplerState.Filter.LINEAR, SamplerState.MipFilter.LINEAR ] );
    expect( [ sampler.address_u, sampler.address_v ] ).toEqual( [ SamplerState.AddressMode.CLAMP_TO_EDGE, SamplerState.AddressMode.CLAMP_TO_EDGE ] );
    // 他のサンプラはテクスチャ (登録の無い名前はフォールバック) の sampler_state でサンプリングする
    const others = frame.entries.filter( entry => entry.kind === BindGroupLayout.Kind.SAMPLER && entry.name !== "u_scene_snapshot_sampler" );
    expect( others.length ).toBeGreaterThan( 0 );
    for ( const entry of others ) expect( resources[entry.name] ).toBeUndefined();
} );
