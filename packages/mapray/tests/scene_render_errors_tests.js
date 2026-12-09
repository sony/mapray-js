// 描画とマテリアルの縮退を Viewer.addEventListenerForLog で受け取る操作のテスト
//
// ノードの描画で起きる問題が、どのノードの何の問題か (code・feature・target・level) で届くことを、
// 実 Scene の収集 (updateNodeFrame) を回して確かめる。
import { createGLStub, StubTexture, StubRenderbuffer, StubFramebuffer } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub } from "./mocks/glenv-stub.js";

global.WebGLTexture      = StubTexture;
global.WebGLRenderbuffer = StubRenderbuffer;
global.WebGLFramebuffer  = StubFramebuffer;

import GeoMath from "../dist/es/GeoMath";
import Scene from "../dist/es/Scene";
import MeshNode from "../dist/es/MeshNode";
import PbrMaterial from "../dist/es/PbrMaterial";
import MaterialHook from "../dist/es/MaterialHook";
import { withLogger } from "./helpers/logs";
import { fakeTexture } from "./helpers/texture";
import { drawCollected } from "./helpers/hook_draws";


// --- ヘルパー ---------------------------------------------------------

function createScene( stub_options = {} )
{
    const stub = createGLStub( stub_options );
    const viewer = withLogger( {
        camera: {
            canvas_size: { width: 4, height: 4 },
            getFocalLength: () => 4,
            view_to_gocs: GeoMath.setIdentity( GeoMath.createMatrix() ),
            volume_planes: [],
            createRenderInfo() { return { volume_planes: this.volume_planes }; },
        },
        computeShadowCascadeViewProjs: () => false,
        frame_number: 1,
        globe: { dem_area_updated: { isEmpty: () => true } },
        getElevation: () => 0,
        getVisibility: () => true,
    } );
    const scene = new Scene( viewer, createGLEnvStub( stub ) );
    const received = [];
    scene.viewer.addEventListenerForLog( info => { received.push( info ); } );
    return { scene, viewer, stub, received };
}


function createStage( viewer )
{
    return {
        viewer,
        getRenderTarget: () => "SCENE",
        getVolumePlanes: () => [],
        gocs_to_view: GeoMath.setIdentity( GeoMath.createMatrix() ),
        view_to_gocs: GeoMath.setIdentity( GeoMath.createMatrix() ),
        onPushPrimitive() {},
    };
}


/** フレームを 1 つ進めて収集する */
function collect( scene, viewer )
{
    ++viewer.frame_number;
    scene.updateNodeFrame( createStage( viewer ) );
}


/** ソースに marker を含むシェーダーのコンパイルを失敗させる */
function failShadersContaining( stub, marker )
{
    const sources = new Map();
    stub.gl.shaderSource = ( shader, source ) => { sources.set( shader, source ); };
    stub.gl.getShaderParameter = shader => !( sources.get( shader ) ?? "" ).includes( marker );
    stub.gl.getShaderInfoLog = () => "0:1: test compile error";
}


const summary = received => received.map( info => [ info.code, info.feature, info.target, info.level ] );


// --- フック ----------------------------------------------------------

test( "a hook that fails to compile is reported once with each mesh node that uses it", () => {
    const { scene, viewer, stub, received } = createScene();
    failShadersContaining( stub, "MAPRAY_TEST_FAIL" );
    const hook = new MaterialHook( { fragment_glsl: "/*MAPRAY_TEST_FAIL*/ void material( inout MaterialInputs m ) {}" } );
    const a = new MeshNode( scene.createBoxMesh(), new PbrMaterial() );
    const b = new MeshNode( scene.createBoxMesh(), new PbrMaterial() );
    a.setMaterialHook( hook );
    b.setMaterialHook( hook );
    scene.addNode( a );
    scene.addNode( b );

    // コンパイルは描くときに走り、失敗は次の収集でログになる
    collect( scene, viewer );
    expect( drawCollected( scene ).unready ).toBe( 2 );
    collect( scene, viewer );
    collect( scene, viewer );

    // フック無しで描くので、どちらも描画は続く
    expect( scene._renderables.length ).toBe( 2 );
    expect( scene._renderables.map( r => r.hook ) ).toEqual( [ undefined, undefined ] );
    expect( drawCollected( scene ) ).toMatchObject( { encoded: { length: 2 }, unready: 0 } );
    // フックは同じ feature を 1 度しか記録しないが、ノードごとにそのノードを対象にして届く
    expect( summary( received ) ).toEqual( [
        [ "shader_error", "MaterialHook shader", a, "warning" ],
        [ "shader_error", "MaterialHook shader", b, "warning" ],
    ] );
    expect( received[0].source ).toBe( "rendering" );
    expect( received[0].message ).toContain( "test compile error" );
} );


// --- マテリアルの機能 ------------------------------------------------

test( "material features that pbr_quality turns off are reported per feature and node", () => {
    const { scene, viewer, received } = createScene();
    scene.setPbrQuality( "essential" );
    const material = new PbrMaterial( {
        clearcoat: { factor: 1, roughness: 0, texture: null, roughness_texture: null, normal_texture: null },
        diffuse_roughness: 0.5,
    } );
    const node = new MeshNode( scene.createBoxMesh(), material );
    node.setName( "coated" );
    scene.addNode( node );

    collect( scene, viewer );
    collect( scene, viewer );

    expect( summary( received ) ).toEqual( [
        [ "disabled_feature", "KHR_materials_clearcoat", node, "warning" ],
        [ "disabled_feature", "KHR_materials_diffuse_roughness", node, "warning" ],
    ] );
    expect( received[0].source ).toBe( "rendering" );
    expect( received[0].message ).toContain( "coated" );
    expect( received[0].message ).toContain( 'pbr_quality "essential"' );
} );


test( "the full pbr_quality reports nothing for the same material", () => {
    const { scene, viewer, received } = createScene();
    const material = new PbrMaterial( {
        clearcoat: { factor: 1, roughness: 0, texture: null, roughness_texture: null, normal_texture: null },
        diffuse_roughness: 0.5,
    } );
    scene.addNode( new MeshNode( scene.createBoxMesh(), material ) );

    collect( scene, viewer );

    expect( received ).toEqual( [] );
} );


test( "a texture that reads TEXCOORD_1 the mesh lacks is reported and drawn with TEXCOORD_0", () => {
    const { scene, viewer, received } = createScene();
    const texture = fakeTexture();
    const node = new MeshNode( scene.createBoxMesh(), new PbrMaterial( {
        base_color_texture: { texture, tex_coord: 0 },
        emissive_texture:   { texture, tex_coord: 1 },
    } ) );
    scene.addNode( node );

    collect( scene, viewer );

    expect( summary( received ) ).toEqual( [
        [ "missing_reference", "TEXCOORD_1", node, "warning" ],
    ] );
    expect( received.map( info => info.source ) ).toEqual( [ "gltf" ] );
} );


test( "a sampler budget degradation is reported with the node that is drawn with the degraded variant", () => {
    // 大気の無いシーンで 5 枚の基本マップの variant は fragment の sampler を 11 個宣言し、上限 10 では 1 段縮退する
    const { scene, viewer, received } = createScene( { max_texture_image_units: 10, max_combined_texture_image_units: 32 } );
    const texture = fakeTexture();
    const ref = { texture, tex_coord: 0 };
    const node = new MeshNode( scene.createBoxMesh(), new PbrMaterial( {
        base_color_texture: ref, metallic_roughness_texture: ref, normal_texture: { ...ref, scale: 1 },
        emissive_texture: ref, occlusion_texture: { ...ref, strength: 1 },
    } ) );
    scene.addNode( node );

    collect( scene, viewer );

    expect( received.map( info => [ info.code, info.target, info.level ] ) ).toEqual( [ [ "exceeded_limit", node, "warning" ] ] );
    expect( received[0].message ).toContain( "11 fragment textures exceed the limit 10" );
    expect( received[0].message ).toContain( received[0].feature );
    expect( scene._renderables.length ).toBe( 1 );
} );
