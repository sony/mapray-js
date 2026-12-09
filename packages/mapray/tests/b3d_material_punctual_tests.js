// B3dMaterial のライトグリッド受光 variant (use_punctual_grid) のユニットテスト。
//
// ライトが無いフレームは受光しない variant で描くことがビット一致の根拠なので、
// option 無しのシェーダーにライトグリッドの記号が 1 つも混ざらないこと、
// RID / 深度 variant が option を無視すること、非受光 material の
// フレームの値がライトグリッドに触らないこと、B3dScene が両 variant を
// 別キー (_pg) でキャッシュし先行コンパイルが B3dScene にも届くことを固定する。
// マテリアルはエンコーダで描くので、値とテクスチャは記録 (beginRecording) で確かめる。
// 格子のテクスチャとライトの値はフレームのグループ (FrameTextures) がバインドするので、マテリアルは記録しない。
import { createGLStub, StubTexture, StubRenderbuffer, StubFramebuffer } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub } from "./mocks/glenv-stub.js";

global.WebGLTexture      = StubTexture;
global.WebGLRenderbuffer = StubRenderbuffer;
global.WebGLFramebuffer  = StubFramebuffer;

import GeoMath from "../dist/es/GeoMath";
import B3dMaterial from "../dist/es/B3dMaterial";
import B3dScene from "../dist/es/B3dScene";
import B3dCollection from "../dist/es/B3dCollection";
import FrameTextures from "../dist/es/FrameTextures";
import B3dPipeline from "../dist/es/B3dPipeline";
import ReceiverLighting from "../dist/es/ReceiverLighting";
import { PUNCTUAL_BLOCK } from "../dist/es/AtmosphereUniforms";
import { SHARED_BLOCK_ENTRIES } from "../dist/es/StageBlocks";
import { attachStageUniforms } from "./helpers/stage_uniforms";
import { AtmosphereLightingMode } from "../dist/es/AtmosphereLighting";
import { textureUnitNames } from "./helpers/texture";
import { RenderPass, RenderState, TextureFormat } from "../dist/es/gpu/index";


// --- ヘルパー ---------------------------------------------------------

const PASS  = new RenderPass( { color: [ { format: TextureFormat.Format.RGBA16F } ], depth: { format: TextureFormat.Format.DEPTH24_STENCIL8 } } );
const STATE = new RenderState( {} );

/** B3dMaterial と、それを描くディスクリプタが WebGL2 でコンパイルする GLSL (頂点, フラグメント) */
function createMaterialWithSources( material_options = {}, stub_options = {} )
{
    const stub = createGLStub( stub_options );
    const glenv = createGLEnvStub( stub );
    const material = new B3dMaterial( glenv, {
        atmosphere_lighting_mode: AtmosphereLightingMode.OFF,
        ...material_options,
    } );
    const shader = material.pipelineOption( PASS, STATE ).shader;
    return { material, sources: [ shader.vertex_glsl, shader.fragment_glsl ], stub };
}


/** ライトグリッドのモック (uniformValues / ensureTextures の呼び出しを記録) */
function createGridMock( enabled = true )
{
    return {
        enabled,
        cells_gpu_texture: { name: "cells" },
        list_gpu_texture:  { name: "list" },
        ensureTextures: jest.fn(),
        uniformValues: jest.fn( () => ( { u_punctual_dir_lux: 3 } ) ),
    };
}


/** setParameters と、フレームの値を送る親ステージが読む分だけの B3dStage モック */
function createStageMock( punctual_grid, frame_number = 1 )
{
    const identity = GeoMath.setIdentity( GeoMath.createMatrix() );
    const viewer = {
        atmosphere: undefined,
        canvas_element: { width: 4, height: 4 },
        sun: undefined,
        moon: undefined,
        light_shadow: null,
        frame_number,
    };
    return {
        _pstage: { viewer, view_to_gocs: identity, gocs_to_view: identity, ldr_output: false, punctual_grid },
        _view_to_gocs: identity,
        _gocs_to_view: identity,
        _a0cs_to_clip: identity,
        _a0cs_to_view: identity,
        _a0cs_to_gocs: identity,
        _clip_flag: false,
        _ldr_output: false,
        _punctual_grid: punctual_grid,
        _viewer: viewer,
    };
}


/** 1 描画分を記録し、ブロックの領域と記録したテクスチャを返す */
function record( material, draw )
{
    const alloc = format => {
        const buffer = new ArrayBuffer( format.byte_size );
        return { f32: new Float32Array( buffer ), i32: new Int32Array( buffer ), generation: 0 };
    };
    // 記録先は描画ごとのブロックだけ。ステージごとのブロックはステージの値の表が作る
    material.beginRecording( new Map( [ [ B3dPipeline.DRAW_UNIFORMS, alloc( B3dPipeline.DRAW_UNIFORMS ) ] ] ) );
    let textures;
    try {
        draw();
    }
    finally {
        textures = new Map( material.endRecording() );
    }
    return { textures };
}


const TEXIMAGE = { handle: { name: "tile" } };


const PUNCTUAL_SYMBOLS = [ "#define HAS_PUNCTUAL", "MAPRAY_PUNCTUAL_", "u_punctual", "usampler3D" ];

function expectNoPunctualSymbols( sources )
{
    for ( const source of sources ) {
        for ( const symbol of PUNCTUAL_SYMBOLS ) {
            expect( source ).not.toContain( symbol );
        }
    }
}


afterEach( () => {
    jest.restoreAllMocks();
} );


// --- シェーダーソース -----------------------------------------------------

test( "the use_punctual_grid variant defines HAS_PUNCTUAL and links punctual.glsl", () => {
    const { sources } = createMaterialWithSources( { use_punctual_grid: true } );

    expect( sources ).toHaveLength( 2 );
    const vs = sources.find( s => s.includes( "a_position" ) );
    const fs = sources.find( s => s.includes( "b3d_offlike_color" ) );

    // マクロは vert / frag 共通 (定数は PunctualGrid.ts の punctualShaderDefines が単一情報源)
    for ( const source of [ vs, fs ] ) {
        expect( source ).toContain( "#define HAS_PUNCTUAL" );
        expect( source ).toContain( "#define MAPRAY_PUNCTUAL_TILE_PX 32" );
        expect( source ).toContain( "#define MAPRAY_PUNCTUAL_DEPTH_SLICES 16" );
        expect( source ).not.toContain( "MAPRAY_PUNCTUAL_INFLUENCE_M" );
    }

    // 連結順: csm_shadow + ldr_output + atmosphere_ground + punctual + fs_code
    const atmosphere_at = fs.indexOf( "vec3 mapray_atmosphere_T_to_top(" );
    const punctual_at   = fs.indexOf( "uniform highp usampler3D u_punctual_cells;" );
    const fs_code_at    = fs.indexOf( "vec3 b3d_offlike_color(" );
    expect( atmosphere_at ).toBeGreaterThan( 0 );
    expect( punctual_at ).toBeGreaterThan( atmosphere_at );
    expect( fs_code_at ).toBeGreaterThan( punctual_at );

    // fs_code 側が Lambert の BRDF を実装し、AP 合成の外側で加算する
    expect( fs ).toContain( "vec3 mapray_punctual_brdf( vec3 N, vec3 V, vec3 L )" );
    expect( fs ).toContain( "vec3 additive = mapray_evaluate_punctual(" );
    // 大気の経路は AP 合成の後に、固定ライティングの経路は陰影と影の後に足す
    expect( fs ).toContain( "color += additive;" );
    expect( fs ).toContain( "b3d_offlike_color( txi_srgb, csm_vis, additive )" );
    expect( vs ).toContain( "v_view_position = ( u_obj_to_view * a_position ).xyz;" );
} );


test( "without the option the shader sources carry no light grid symbols", () => {
    const { sources } = createMaterialWithSources( {} );

    expect( sources ).toHaveLength( 2 );
    expectNoPunctualSymbols( sources );
} );


test( "the ridMaterial variant ignores use_punctual_grid", () => {
    const { material, sources } = createMaterialWithSources( { ridMaterial: true, use_punctual_grid: true } );

    expect( sources ).toHaveLength( 2 );
    expectNoPunctualSymbols( sources );

    const grid = createGridMock();
    const stage = createStageMock( grid );
    const { textures } = record( material, () => material.setParameters( stage, stage._a0cs_to_gocs, null ) );
    expect( grid.uniformValues ).not.toHaveBeenCalled();
    expect( grid.ensureTextures ).not.toHaveBeenCalled();
    expect( [ ...textures.keys() ] ).toEqual( [] );
} );


test( "the depth_only variant ignores use_punctual_grid", () => {
    const { material, sources } = createMaterialWithSources( { depth_only: true, use_punctual_grid: true } );

    expect( sources ).toHaveLength( 2 );
    expectNoPunctualSymbols( sources );

    // 深度だけのバリアントも描画ごとの uniform は主パスと同じ形
    expect( material.draw_uniforms ).toBe( B3dPipeline.DRAW_UNIFORMS );
} );


// --- テクスチャのバインド先とステージごとの値 ----------------------------------------

test( "the grid variant takes the grid textures and lights from a frame layout, not from material units", () => {
    const { material } = createMaterialWithSources( { use_punctual_grid: true } );

    const names = ReceiverLighting.PUNCTUAL_FRAME_BINDINGS.entries.map( entry => entry.name );
    expect( names ).toEqual( expect.arrayContaining( [ "u_punctual_cells", "u_punctual_list", "MaprayPunctualLights" ] ) );
    expect( FrameTextures.isFrameLayout( ReceiverLighting.PUNCTUAL_FRAME_BINDINGS ) ).toBe( true );
    const table = B3dPipeline.textureUnitsOf( material.pipeline_variant );
    expect( textureUnitNames( table ) ).toEqual( expect.arrayContaining( [ "u_punctual_cells", "u_punctual_list" ] ) );
} );


test( "the plain variant never touches the light grid", () => {
    const { material, stub } = createMaterialWithSources( {} );
    stub.clear();

    const grid = createGridMock();
    const stage = createStageMock( grid );
    const { textures } = record( material, () => material.setParameters( stage, stage._a0cs_to_gocs, TEXIMAGE ) );

    expect( grid.uniformValues ).not.toHaveBeenCalled();
    expect( grid.ensureTextures ).not.toHaveBeenCalled();
    expect( [ ...textures.keys() ] ).toEqual( [ 0 ] );   // タイルの画像だけ
} );


test( "draw the grid variant twice in a stage and check it records only the tile image while the stage computes the grid's u_punctual once, and zeros for a disabled grid", () => {
    const { material } = createMaterialWithSources( { use_punctual_grid: true } );
    const lux = PUNCTUAL_BLOCK.require( "u_punctual_dir_lux" );

    // 有効なグリッド: 値はステージの値の表が 1 回だけ作る
    const grid = createGridMock( true );
    const stage = createStageMock( grid, 7 );
    attachStageUniforms( stage._pstage );
    for ( let i = 0; i < 2; ++i ) {
        const { textures } = record( material, () => material.setParameters( stage, stage._a0cs_to_gocs, TEXIMAGE ) );
        expect( [ ...textures.keys() ] ).toEqual( [ 0 ] );
        expect( stage._pstage.stage_uniforms.blockOf( SHARED_BLOCK_ENTRIES.punctual ).f32[lux.byte_offset >> 2] ).toBe( 3 );
    }
    expect( grid.uniformValues ).toHaveBeenCalledTimes( 1 );
    expect( grid.ensureTextures ).not.toHaveBeenCalled();

    // 無効なグリッド / グリッドを持たない stage (Pick / Mirror) は値を作らず、ブロックは 0 のまま
    const disabled = createGridMock( false );
    const off = createMaterialWithSources( { use_punctual_grid: true } ).material;
    const disabled_stage = createStageMock( disabled, 9 );
    attachStageUniforms( disabled_stage._pstage );
    const { textures } = record( off, () => off.setParameters( disabled_stage, disabled_stage._a0cs_to_gocs, TEXIMAGE ) );
    expect( disabled_stage._pstage.stage_uniforms.blockOf( SHARED_BLOCK_ENTRIES.punctual ).f32[lux.byte_offset >> 2] ).toBe( 0 );
    expect( disabled.uniformValues ).not.toHaveBeenCalled();
    expect( disabled.ensureTextures ).not.toHaveBeenCalled();
    expect( [ ...textures.keys() ] ).toEqual( [ 0 ] );   // タイルの画像だけ
    const no_grid = createStageMock( null, 10 );
    attachStageUniforms( no_grid._pstage );
    expect( () => record( off, () => off.setParameters( no_grid, no_grid._a0cs_to_gocs, TEXIMAGE ) ) ).not.toThrow();
    expect( no_grid._pstage.stage_uniforms.blockOf( SHARED_BLOCK_ENTRIES.punctual ).f32[lux.byte_offset >> 2] ).toBe( 0 );
} );


// --- B3dScene の variant 選択 ---------------------------------------------

/** _getSceneMaterial / precompilePunctualVariants が触る分だけの B3dScene */
function createB3dSceneFixture()
{
    const stub = createGLStub();
    const scene = Object.create( B3dScene.prototype );
    scene._owner = {
        viewer: { glenv: createGLEnvStub( stub ), atmosphere: undefined },
        shader_cache: {},
        $debug: {},
    };
    scene._glenv = scene._owner.viewer.glenv;
    scene._atm_mode = AtmosphereLightingMode.INHERIT;
    return scene;
}


test( "B3dScene caches the plain and grid variants under separate _pg keys", () => {
    const scene = createB3dSceneFixture();

    const plain = scene._getSceneMaterial( false );
    const lit   = scene._getSceneMaterial( true );
    expect( lit ).not.toBe( plain );
    expect( plain._use_punctual_grid ).toBe( false );
    expect( lit._use_punctual_grid ).toBe( true );

    // INHERIT × 大気なし × has_normal は PHYSICAL に解決される
    const cache = scene._owner.shader_cache;
    expect( cache[`_B3dMaterial:${AtmosphereLightingMode.PHYSICAL}`] ).toBe( plain );
    expect( cache[`_B3dMaterial:${AtmosphereLightingMode.PHYSICAL}_pg`] ).toBe( lit );

    // 同じ引数は同一インスタンス (再コンパイルしない)
    expect( scene._getSceneMaterial( false ) ).toBe( plain );
    expect( scene._getSceneMaterial( true ) ).toBe( lit );
    expect( Object.keys( cache ) ).toHaveLength( 2 );
} );


test( "precompilePunctualVariants interns the _pg variant ahead of the first lit frame", () => {
    const scene = createB3dSceneFixture();

    scene.precompilePunctualVariants();
    const keys = Object.keys( scene._owner.shader_cache );
    expect( keys ).toEqual( [ `_B3dMaterial:${AtmosphereLightingMode.PHYSICAL}_pg` ] );

    // 最初の lit フレームは事前生成済みの同一インスタンスを使う
    expect( scene._getSceneMaterial( true ) ).toBe( scene._owner.shader_cache[keys[0]] );
} );


test( "B3dCollection.precompilePunctualVariants reaches B3dScene as well", () => {
    const scene = createB3dSceneFixture();

    B3dCollection.prototype.precompilePunctualVariants.call( { _b3d_scenes: [ scene ] } );
    expect( Object.keys( scene._owner.shader_cache ) )
        .toEqual( [ `_B3dMaterial:${AtmosphereLightingMode.PHYSICAL}_pg` ] );
} );
