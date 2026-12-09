// 3D Tiles のライトグリッド受光 variant (TileRenderer の _pg のマテリアル)

import Tiles3DScene from "../dist/es/3dtiles/Tiles3DScene";
import StyleApplier from "../dist/es/3dtiles/style/StyleApplier";
import TileRenderer from "../dist/es/3dtiles/TileRenderer";
import { AtmosphereLightingMode } from "../dist/es/AtmosphereLighting";
import Scene from "../dist/es/Scene";
import PointLight from "../dist/es/PointLight";
import { createGLStub } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub } from "./mocks/glenv-stub.js";


/** _ensureMaterialsForCurrentMode を単体で動かす renderer の最小組 (実 Tiles3DMaterial を生成する) */
function createRendererFixture()
{
    const stub = createGLStub();
    const viewer = { glenv: createGLEnvStub( stub ), atmosphere: undefined };
    const renderer = Object.create( TileRenderer.prototype );
    renderer._viewer = viewer;
    renderer._scene = { material_hook: null };
    renderer._shader_cache = {};
    renderer._atm_mode = AtmosphereLightingMode.INHERIT;
    renderer._style_applier = new StyleApplier( {}, viewer.glenv );
    renderer._style_applier._style_color_blend = "replace";
    renderer._style_applier._style_color_blend_amount = 0.5;
    return renderer;
}


test( "lit frames swap normal-bearing tile buckets to the _pg variant and unlit buckets stay", () => {
    const renderer = createRendererFixture();

    renderer._ensureMaterialsForCurrentMode( false );
    const plain = {
        basic:         renderer._basic_material,
        texture:       renderer._texture_material,
        vertex_color:  renderer._vertex_color_material,
        styled:        renderer._styled_material,
        texture_unlit: renderer._texture_unlit_material,
        styled_unlit:  renderer._styled_unlit_material,
        unlit:         renderer._unlit_material,
    };
    for ( const material of Object.values( plain ) ) {
        expect( !!material._options.use_punctual_grid ).toBe( false );
    }

    renderer._ensureMaterialsForCurrentMode( true );
    expect( renderer._basic_material ).not.toBe( plain.basic );
    expect( renderer._basic_material._options.use_punctual_grid ).toBe( true );
    expect( renderer._texture_material._options.use_punctual_grid ).toBe( true );
    expect( renderer._vertex_color_material._options.use_punctual_grid ).toBe( true );
    expect( renderer._styled_material._options.use_punctual_grid ).toBe( true );
    // unlit 系バケットは KHR_materials_unlit の意味論で受光しない
    expect( renderer._texture_unlit_material ).toBe( plain.texture_unlit );
    expect( renderer._styled_unlit_material ).toBe( plain.styled_unlit );
    expect( renderer._unlit_material ).toBe( plain.unlit );

    // 無効フレームに戻ると受光しない variant の同一インスタンスに戻る
    renderer._ensureMaterialsForCurrentMode( false );
    expect( renderer._basic_material ).toBe( plain.basic );
} );


test( "the _pg cache key is stable so repeated lit frames reuse the same variants", () => {
    const renderer = createRendererFixture();

    renderer._ensureMaterialsForCurrentMode( true );
    const first = renderer._basic_material;
    const keys = Object.keys( renderer._shader_cache ).sort();
    // 受光しない variant のキー + "_pg" (INHERIT × 大気なし × has_normal は PHYSICAL に解決される)
    expect( renderer._shader_cache[`tiles3d_basic_${AtmosphereLightingMode.PHYSICAL}_pg`] ).toBe( first );

    renderer._ensureMaterialsForCurrentMode( true );
    expect( renderer._basic_material ).toBe( first );
    expect( Object.keys( renderer._shader_cache ).sort() ).toEqual( keys );
} );


test( "PBR tile groups take the grid variant only when the variant keeps normals", () => {
    const renderer = createRendererFixture();

    const lit_tile   = { has_normals: true,  texture: undefined, has_vertex_color: false };
    const unlit_tile = { has_normals: false, texture: undefined, has_vertex_color: false };
    const bits = 1 << 5;  // PbrShaderBit.FACTORS

    let groups = renderer._pushPbrTile( undefined, lit_tile, bits, true );
    groups = renderer._pushPbrTile( groups, unlit_tile, bits, true );

    const list = [...groups.values()];
    expect( list ).toHaveLength( 2 );
    const lit   = list.find( g => g.material._options.has_normal );
    const unlit = list.find( g => !g.material._options.has_normal );
    expect( lit.material._options.use_punctual_grid ).toBe( true );
    expect( !!unlit.material._options.use_punctual_grid ).toBe( false );
} );


// 法線を持つ変種は受光する。REPLACE は basic / texture / textureVertexColor / vertexColor / styled の 5 つ
const LIT_PG_VARIANTS = 5;

// HIGHLIGHT (シーンの既定) は元の色を残すので、styled もテクスチャと頂点色で分かれて 8 つになる
const LIT_PG_VARIANTS_HIGHLIGHT = 8;


test( "precompilePunctualVariants interns the _pg variants ahead of the first lit frame", () => {
    const renderer = createRendererFixture();

    renderer.precompilePunctualVariants();
    const precompiled = Object.keys( renderer._shader_cache ).filter( k => k.endsWith( "_pg" ) );
    expect( precompiled ).toHaveLength( LIT_PG_VARIANTS );

    // 最初の lit フレームは事前生成済みの同一インスタンスを使う (新規コンパイルなし)
    const before = { ...renderer._shader_cache };
    renderer._ensureMaterialsForCurrentMode( true );
    for ( const key of precompiled ) {
        expect( renderer._shader_cache[key] ).toBe( before[key] );
    }
} );


test( "a scene created after the first light precompiles its _pg variants at construction", () => {
    const stub = createGLStub();
    const createOwner = ( punctual_ready ) => ( {
        viewer: {
            glenv: createGLEnvStub( stub ),
            atmosphere: undefined,
            attribution_controller: {},
            scene: { punctual_ready },
        },
        shader_cache: {},
    } );
    const provider = { init: () => new Promise( () => {} ) };
    const mesh_loader = { getThreadCount: () => 1 };

    const lit_owner = createOwner( true );
    new Tiles3DScene( lit_owner, provider, mesh_loader );
    expect( Object.keys( lit_owner.shader_cache ).filter( k => k.endsWith( "_pg" ) ) ).toHaveLength( LIT_PG_VARIANTS_HIGHLIGHT );

    // ライトが無ければ事前生成しない
    const cold_owner = createOwner( false );
    new Tiles3DScene( cold_owner, provider, mesh_loader );
    expect( Object.keys( cold_owner.shader_cache ).some( k => k.endsWith( "_pg" ) ) ).toBe( false );
} );


test( "attaching the first light asks the b3d collection to precompile tile variants", () => {
    const stub = createGLStub();
    const precompile = jest.fn();
    const viewer = {
        camera: { canvas_size: { width: 4, height: 4 } },
        frame_number: 1,
        getElevation: () => 0,
        getVisibility: () => true,
        b3d_collection: { precompilePunctualVariants: precompile },
        material_cache: {},
    };
    const scene = new Scene( viewer, createGLEnvStub( stub ) );

    scene.root.addChild( new PointLight() );
    expect( precompile ).toHaveBeenCalledTimes( 1 );

    // 2 本目では呼ばれない (発火点は最初の接続だけ)
    scene.root.addChild( new PointLight() );
    expect( precompile ).toHaveBeenCalledTimes( 1 );

    // off → on の切替でも発火する
    scene.setPunctualQuality( "off" );
    scene.setPunctualQuality( "standard" );
    expect( precompile ).toHaveBeenCalledTimes( 2 );
} );
