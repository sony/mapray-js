// LodNode と Scene の画面誤差 (lod_factor・焦点距離・近面距離) のユニットテスト。
//
// 主カメラは実 Camera (600 × 800 画素、対角線画角 90 度で焦点距離 K = 対角線 1000 / (2 tan 45°) = 500)。
// LodNode は原点に置き、カメラを +z に置いて −z を見る。境界球の面までの距離 D のレベル δ の誤差は ρ = δ K / D。
// レベルの箱は 1 辺 20 m で、テストの距離では投影した半径が 1 画素を超え、単独のメッシュとして主描画から落ちない。
import { createGLStub, StubTexture, StubRenderbuffer, StubFramebuffer } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub } from "./mocks/glenv-stub.js";

global.WebGLTexture      = StubTexture;
global.WebGLRenderbuffer = StubRenderbuffer;
global.WebGLFramebuffer  = StubFramebuffer;

import GeoMath from "../dist/es/GeoMath";
import Camera from "../dist/es/Camera";
import Scene from "../dist/es/Scene";
import Node from "../dist/es/Node";
import MeshNode from "../dist/es/MeshNode";
import MaterialHook from "../dist/es/MaterialHook";
import InstancedMeshNode from "../dist/es/InstancedMeshNode";
import { singlePartNode } from "./helpers/instanced";
import LodNode from "../dist/es/LodNode";
import PointLight from "../dist/es/PointLight";
import PbrMaterial from "../dist/es/PbrMaterial";
import Viewer from "../dist/es/Viewer";
import { CASCADE_0, EMPTY_CASCADE } from "./helpers/cascade";
import { recordDraw } from "./helpers/shadow_stage";

/** Renderable を RID のステージで RID の variant へ記録し、描画の時点の uniform を返す */
function recordRidDraw( renderable )
{
    const material = renderable.rid_material;
    renderable.rid = 1;
    const identity = GeoMath.setIdentity( GeoMath.createMatrix() );
    const stage = { getRenderTarget: () => "RID", gocs_to_clip: identity, gocs_to_view: identity };
    return recordDraw( material, material.draw_uniforms, () => material.bindDraw( stage, renderable ) );
}


// --- ヘルパー ---------------------------------------------------------

/** 実 Camera を主カメラに持つ viewer モックで実 Scene を作る */
function createScene()
{
    const stub = createGLStub();
    const camera = new Camera( { width: 600, height: 800 } );
    camera.fov = 90;
    camera.far = 1e5;
    const viewer = {
        camera,
        computeShadowCascadeViewProjs: () => false,
        frame_number: 0,
        getElevation: () => 0,
        getVisibility: () => true,
        b3d_collection: { precompilePunctualVariants() {} },
        material_cache: {},
    };
    const scene = new Scene( viewer, createGLEnvStub( stub ) );
    return { scene, viewer };
}


/** updateNodeFrame が読む分だけのステージ */
function createStage( viewer, target = "SCENE" )
{
    return { viewer, getRenderTarget: () => target };
}


/** 次のフレームを主描画で収集する */
function nextFrame( scene, viewer )
{
    ++viewer.frame_number;
    scene.updateNodeFrame( createStage( viewer ) );
}


/** カメラを (0, 0, z) に置き、−z を見る */
function cameraAt( viewer, z )
{
    GeoMath.setIdentity( viewer.camera.view_to_gocs );
    viewer.camera.view_to_gocs[14] = z;
}


function boxMesh( scene )
{
    return scene.createBoxMesh( { width: 20, height: 20, depth: 20 } );
}


function boxNode( scene, name )
{
    const node = new MeshNode( boxMesh( scene ), new PbrMaterial() );
    node.setName( name );
    return node;
}


/**
 * Renderable・レベル・ノードの列のノード名
 *
 * 一致しないときに jest が Node (Scene と GL の参照を持つ) を深く比べて止まらなくならないよう、名前で比べる
 */
function names( list )
{
    return list.map( item => ( item.node ?? item ).name );
}


/** レベルの箱の境界球の半径 */
function boxRadius( scene )
{
    return boxMesh( scene ).bounding_sphere.radius;
}


/** 原点の箱 3 レベル (δ = 0, 1, 4 m) の LodNode。D は camera z − 半径 */
function threeLevels( scene )
{
    const lod = new LodNode();
    const levels = [ boxNode( scene, "fine" ), boxNode( scene, "middle" ), boxNode( scene, "coarse" ) ];
    lod.addLevel( levels[0], 0 );
    lod.addLevel( levels[1], 1 );
    lod.addLevel( levels[2], 4 );
    scene.addNode( lod );
    return { lod, levels };
}


/** 境界球の面までの距離 distance に置いたカメラで次のフレームを収集し、選んだレベルを返す */
function levelAt( scene, viewer, lod, distance )
{
    cameraAt( viewer, distance + boxRadius( scene ) );
    nextFrame( scene, viewer );
    return lod.current_level;
}


const K = 500;


// --- 画面誤差の式 -------------------------------------------------------

test( "the main camera of these tests has a focal length of 500 pixels", () => {
    const { viewer } = createScene();
    expect( viewer.camera.getFocalLength() ).toBeCloseTo( K, 9 );
} );


test( "a mesh node's screen error is its radius times the focal length over the distance to its sphere", () => {
    const { scene, viewer } = createScene();
    const node = boxNode( scene, "box" );
    scene.addNode( node );
    const r = boxRadius( scene );

    cameraAt( viewer, 100 + r );
    nextFrame( scene, viewer );
    expect( node.screen_error ).toBeCloseTo( r * K / 100, 9 );
    expect( scene.node_renderables[0].screen_error ).toBeCloseTo( r * K / 100, 9 );
} );


test( "turning the camera does not change the screen error, and halving or doubling the distance doubles or halves it", () => {
    const { scene, viewer } = createScene();
    const node = boxNode( scene, "box" );
    scene.addNode( node );
    const r = boxRadius( scene );

    cameraAt( viewer, 100 + r );
    nextFrame( scene, viewer );
    const rho = node.screen_error;

    // 位置を保ったまま Y 軸まわりに 30 度、X 軸まわりに 50 度回す
    const turned = GeoMath.mul_AA(
        GeoMath.rotation_matrix( [ 0, 1, 0 ], 30, GeoMath.createMatrix() ),
        GeoMath.rotation_matrix( [ 1, 0, 0 ], 50, GeoMath.createMatrix() ), GeoMath.createMatrix() );
    turned[14] = 100 + r;
    GeoMath.copyMatrix( turned, viewer.camera.view_to_gocs );
    nextFrame( scene, viewer );
    expect( node.screen_error ).toBeCloseTo( rho, 9 );

    cameraAt( viewer, 50 + r );
    nextFrame( scene, viewer );
    expect( node.screen_error ).toBeCloseTo( 2 * rho, 9 );

    cameraAt( viewer, 200 + r );
    nextFrame( scene, viewer );
    expect( node.screen_error ).toBeCloseTo( rho / 2, 9 );
} );


test( "the screen error follows the focal length of the camera when the canvas is resized or the field of view changes", () => {
    const { scene, viewer } = createScene();
    const node = boxNode( scene, "box" );
    scene.addNode( node );
    const r = boxRadius( scene );
    cameraAt( viewer, 100 + r );

    nextFrame( scene, viewer );
    const rho = node.screen_error;

    // 縦横を 2 倍にすると K も 2 倍
    viewer.camera.canvas_size.width = 1200;
    viewer.camera.canvas_size.height = 1600;
    nextFrame( scene, viewer );
    expect( node.screen_error ).toBeCloseTo( 2 * rho, 9 );

    // 対角線画角 2 atan(1/2) では tan が半分になり K が 2 倍
    viewer.camera.fov = 2 * Math.atan( 0.5 ) / GeoMath.DEGREE;
    nextFrame( scene, viewer );
    expect( node.screen_error ).toBeCloseTo( 4 * rho, 9 );
} );


test( "the distance to the sphere is bounded below by the near plane distance", () => {
    const { scene, viewer } = createScene();
    const node = boxNode( scene, "box" );
    scene.addNode( node );
    const r = boxRadius( scene );
    cameraAt( viewer, 0.25 + r );

    viewer.camera.near = 1;
    nextFrame( scene, viewer );
    expect( node.screen_error ).toBeCloseTo( r * K / 1, 9 );

    viewer.camera.near = 0.1;
    nextFrame( scene, viewer );
    expect( node.screen_error ).toBeCloseTo( r * K / 0.25, 9 );
} );


test( "a camera inside the sphere gives an infinite screen error and the finest level", () => {
    const { scene, viewer } = createScene();
    const lod = new LodNode();
    const coarse = boxNode( scene, "coarse" ), fine = boxNode( scene, "fine" ), middle = boxNode( scene, "middle" );
    lod.addLevel( coarse, 4 );
    lod.addLevel( fine, 0 );
    lod.addLevel( middle, 1 );
    const single = boxNode( scene, "single" );
    scene.addNode( lod );
    scene.addNode( single );

    cameraAt( viewer, 0.1 );
    nextFrame( scene, viewer );
    expect( [ lod.current_level, lod.screen_error, lod.lod_blend ] ).toEqual( [ 1, Infinity, 0 ] );
    expect( single.screen_error ).toBe( Infinity );
    expect( names( scene.node_renderables ) ).toEqual( [ "fine", "single" ] );
} );


test( "lod_blend stays the same when the camera crosses into the sphere closer than the near plane", () => {
    const { scene, viewer } = createScene();
    viewer.camera.near = 1;
    const lod = new LodNode();
    // ρ' = δ K / near = 0.75 → lod_blend = 2 · 0.75 − 1
    lod.addLevel( boxNode( scene, "only" ), 0.75 / K );
    scene.addNode( lod );
    const r = boxRadius( scene );

    cameraAt( viewer, r + 0.5 );
    nextFrame( scene, viewer );
    expect( lod.screen_error ).toBeCloseTo( 0.75, 9 );
    expect( lod.lod_blend ).toBeCloseTo( 0.5, 9 );

    cameraAt( viewer, r - 0.5 );
    nextFrame( scene, viewer );
    expect( lod.screen_error ).toBe( Infinity );
    expect( lod.lod_blend ).toBeCloseTo( 0.5, 9 );
} );


// --- レベルの選択 -----------------------------------------------------------

test( "the coarsest level within one pixel is selected", () => {
    const { scene, viewer } = createScene();
    const { lod, levels } = threeLevels( scene );
    lod.setHysteresis( 0 );

    // ρ(δ=1) = 500 / D、ρ(δ=4) = 2000 / D
    expect( levelAt( scene, viewer, lod, 400 ) ).toBe( 0 );
    expect( names( scene.node_renderables ) ).toEqual( [ "fine" ] );
    expect( levelAt( scene, viewer, lod, 600 ) ).toBe( 1 );
    expect( names( scene.node_renderables ) ).toEqual( [ "middle" ] );
    expect( levelAt( scene, viewer, lod, 1900 ) ).toBe( 1 );
    expect( levelAt( scene, viewer, lod, 2500 ) ).toBe( 2 );
    expect( names( scene.node_renderables ) ).toEqual( [ "coarse" ] );
    expect( levelAt( scene, viewer, lod, 400 ) ).toBe( 0 );
} );


// 3 倍の LodNode: 境界球の半径は 3 r、レベルの幾何誤差は世界で 0 / 3 / 12 m (D ≥ 1500 でレベル 1、D ≥ 6000 でレベル 2)
test( "a LodNode scaled by 3 multiplies the geometric errors of its levels by 3", () => {
    const { scene, viewer } = createScene();
    const { lod } = threeLevels( scene );
    lod.setLocalScale( [ 3, 3, 3 ] );
    const r = 3 * boxRadius( scene );

    cameraAt( viewer, 1000 + r );
    nextFrame( scene, viewer );
    expect( lod.current_level ).toBe( 0 );
    expect( lod.bounds.radius ).toBeCloseTo( r, 9 );

    cameraAt( viewer, 2500 + r );
    nextFrame( scene, viewer );
    expect( lod.current_level ).toBe( 1 );
    expect( lod.screen_error ).toBeCloseTo( 3 * K / 2500, 9 );
    expect( lod.lod_blend ).toBeCloseTo( 2 * 3 * K / 2500 - 1, 9 );
} );


test( "when no level is within the tolerance the finest is drawn, and equal errors prefer the level registered first", () => {
    const { scene, viewer } = createScene();
    const lod = new LodNode();
    lod.addLevel( boxNode( scene, "a" ), 2 );
    lod.addLevel( boxNode( scene, "b" ), 1 );
    lod.addLevel( boxNode( scene, "c" ), 1 );
    lod.addLevel( boxNode( scene, "d" ), 8 );
    lod.addLevel( boxNode( scene, "e" ), 8 );
    scene.addNode( lod );

    // ρ(δ=1) = 5: どれも 1 を超える → 最も細かい δ = 1 の先の方
    expect( levelAt( scene, viewer, lod, 100 ) ).toBe( 1 );
    // ρ(δ=8) = 0.25 (新しい LodNode で、前のレベルに引きずられないようにする)
    const { scene: far_scene, viewer: far_viewer } = createScene();
    const far = new LodNode();
    [ 2, 1, 1, 8, 8 ].forEach( ( error, i ) => far.addLevel( boxNode( far_scene, "l" + i ), error ) );
    far_scene.addNode( far );
    expect( levelAt( far_scene, far_viewer, far, 16000 ) ).toBe( 3 );
} );


test( "a larger lod_factor selects coarser levels", () => {
    const levelWithFactor = ( factor ) => {
        const { scene, viewer } = createScene();
        const { lod } = threeLevels( scene );
        scene.setLodFactor( factor );
        return levelAt( scene, viewer, lod, 400 );
    };
    // D = 400: ρ(δ=1) = 1.25、ρ(δ=4) = 5
    expect( [ 1, 2, 6 ].map( levelWithFactor ) ).toEqual( [ 0, 1, 2 ] );
} );


test( "setLodFactor(undefined) falls back to the device profile value, then to 1", () => {
    const { scene } = createScene();
    expect( scene.lod_factor ).toBe( 1 );
    scene.setLodFactor( 4 );
    scene.setLodFactor( undefined );
    expect( scene.lod_factor ).toBe( 1 );

    // overrideDeviceProfile は渡した項目だけを Scene へ流す
    const viewer = Object.create( Viewer.prototype );
    viewer._device_profile = null;
    viewer._scene = scene;
    viewer.overrideDeviceProfile( { scene_graph: { lod_factor: 3 } } );
    expect( scene.lod_factor ).toBe( 3 );
    expect( viewer.device_profile.scene_graph ).toEqual( { lod_factor: 3 } );

    scene.setLodFactor( 0.5 );
    expect( scene.lod_factor ).toBe( 0.5 );
    scene.setLodFactor( undefined );
    expect( scene.lod_factor ).toBe( 3 );
} );


test.each( [ 0, -1, NaN, Infinity ] )( "setLodFactor and setDefaultLodFactor keep %s as given and select the levels with the factor 1", factor => {
    const { scene, viewer } = createScene();
    const { lod } = threeLevels( scene );
    scene.setLodFactor( 6 );
    expect( levelAt( scene, viewer, lod, 400 ) ).toBe( 2 );

    scene.setLodFactor( factor );
    expect( scene.lod_factor ).toBe( factor );
    expect( levelAt( scene, viewer, lod, 400 ) ).toBe( 0 );
    expect( scene.getLodStatistics( { triangles: 0, tolerance: 0 } ).tolerance ).toBe( 1 );

    scene.setDefaultLodFactor( 6 );
    expect( levelAt( scene, viewer, lod, 400 ) ).toBe( 2 );
    scene.setDefaultLodFactor( factor );
    scene.setLodFactor( undefined );
    expect( scene.lod_factor ).toBe( factor );
    expect( levelAt( scene, viewer, lod, 400 ) ).toBe( 0 );
    expect( scene.getLodStatistics( { triangles: 0, tolerance: 0 } ).tolerance ).toBe( 1 );
} );


test.each( [ "2", null ] )( "setLodFactor and setDefaultLodFactor throw a TypeError on %p and keep the factor", factor => {
    const { scene } = createScene();
    scene.setLodFactor( 2 );
    expect( () => scene.setLodFactor( factor ) ).toThrow( TypeError );
    expect( () => scene.setDefaultLodFactor( factor ) ).toThrow( TypeError );
    expect( () => scene.setDefaultLodFactor( undefined ) ).toThrow( TypeError );
    expect( scene.lod_factor ).toBe( 2 );
    scene.setLodFactor( undefined );
    expect( scene.lod_factor ).toBe( 1 );
} );


// --- ヒステリシス -------------------------------------------------------

test( "with the default hysteresis the level holds while the camera oscillates by 1% around the switch distance", () => {
    const { scene, viewer } = createScene();
    const { lod } = threeLevels( scene );
    expect( lod.hysteresis ).toBe( 0.1 );

    // δ = 1 のレベルは ρ = 500 / D で、D = 500 で ρ = 1。帯の端は τ · (1 + 0.1 / 2) = 1.05 と τ / 1.05
    const trace = [ 400, 505, 495, 505, 495, 540, 495, 505, 495, 505, 470 ].map( d => levelAt( scene, viewer, lod, d ) );
    // ρ ≤ τ / 1.05 (D ≥ 525) になって粗いレベルへ、ρ > τ · 1.05 (D < 476.2) になって細かいレベルへ戻る
    expect( trace ).toEqual( [ 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 0 ] );
} );


test( "with hysteresis 0 the level switches as soon as the threshold is crossed", () => {
    const { scene, viewer } = createScene();
    const { lod } = threeLevels( scene );
    lod.setHysteresis( 0 );
    const trace = [ 400, 505, 495, 505, 495 ].map( d => levelAt( scene, viewer, lod, d ) );
    expect( trace ).toEqual( [ 0, 1, 0, 1, 0 ] );
} );


test( "a wider hysteresis widens both the coarsening and the refining band", () => {
    const { scene, viewer } = createScene();
    const { lod } = threeLevels( scene );
    lod.setHysteresis( 0.5 );
    // 帯の端は 1 + 0.5 / 2 = 1.25 倍。粗いレベルへは ρ ≤ 1 / 1.25 (δ = 1 は D ≥ 625、δ = 4 は D ≥ 2500)、細かいレベルへは ρ > 1.25 (δ = 4 は D < 1600)
    const trace = [ 400, 600, 650, 2400, 2600, 1650, 1550 ].map( d => levelAt( scene, viewer, lod, d ) );
    expect( trace ).toEqual( [ 0, 0, 1, 1, 2, 2, 1 ] );
} );


test( "a hysteresis of 1 or more still switches to a coarser level once the error is small enough", () => {
    const { scene, viewer } = createScene();
    const { lod } = threeLevels( scene );
    lod.setHysteresis( 3 );
    // 帯の端は 1 + 3 / 2 = 2.5 倍。粗いレベルへは ρ ≤ 1 / 2.5 (δ = 1 は D ≥ 1250)、細かいレベルへは ρ > 2.5 (δ = 1 は D < 200)
    const trace = [ 400, 1200, 1300, 210, 190 ].map( d => levelAt( scene, viewer, lod, d ) );
    expect( trace ).toEqual( [ 0, 0, 1, 1, 0 ] );
} );


test( "a LodNode that was hidden chooses its level afresh when shown again, without holding the level it had before", () => {
    const trace = ( hide ) => {
        const { scene, viewer } = createScene();
        const { lod } = threeLevels( scene );
        lod.setHysteresis( 0.5 );
        const first = levelAt( scene, viewer, lod, 1100 );
        lod.setVisible( !hide );
        levelAt( scene, viewer, lod, 450 );
        lod.setVisible( true );
        // D = 450: ρ(δ=1) = 1.11 は τ を超えるが τ · (1 + 0.5 / 2) = 1.25 以下
        return [ first, levelAt( scene, viewer, lod, 450 ) ];
    };
    expect( trace( false ) ).toEqual( [ 1, 1 ] );
    expect( trace( true ) ).toEqual( [ 1, 0 ] );
} );


test( "levels that are instanced groups with a vertex hook and margin 0 still give bounds, so a far camera selects the coarse level", () => {
    const { scene, viewer } = createScene();
    const hook = new MaterialHook( { vertex_glsl: "void materialVertex( inout VertexInputs v ) { v.position.z += 1.0; }" } );
    const lod = new LodNode();
    for ( const [ name, error ] of [ [ "fine", 0 ], [ "coarse", 4 ] ] ) {
        const level = singlePartNode( scene, 1, { mesh: boxMesh( scene ), material_hook: hook } );
        level.setCount( 1 );
        level.setName( name );
        lod.addLevel( level, error );
    }
    scene.addNode( lod );

    expect( levelAt( scene, viewer, lod, 2500 ) ).toBe( 1 );
    expect( lod.bounds.radius ).toBeCloseTo( boxRadius( scene ), 9 );
    // フックのある群そのものはカリングしない
    expect( scene.node_renderables.map( r => [ r.node.name, r.bounding_sphere ] ) ).toEqual( [ [ "coarse", undefined ] ] );
} );


// --- 収集 ---------------------------------------------------------------

test( "only the selected level's subtree is collected, and a child that is not a level always is", () => {
    const { scene, viewer } = createScene();
    const { lod, levels } = threeLevels( scene );
    const extra = boxNode( scene, "extra" );
    lod.addChild( extra );

    levelAt( scene, viewer, lod, 600 );
    expect( names( scene.node_renderables ) ).toEqual( [ "middle", "extra" ] );
    expect( [ levels[0].view_mask, levels[0].bounds, levels[0].screen_error ] ).toEqual( [ 0, undefined, NaN ] );
    expect( levels[1].view_mask ).toBe( 1 );
} );


test( "lights inside unselected levels are not collected, and switching levels changes the light version", () => {
    const { scene, viewer } = createScene();
    const lod = new LodNode();
    const lit = new Node();
    const lamp = new PointLight();
    lit.addChild( boxNode( scene, "lit" ) );
    lit.addChild( lamp );
    lod.addLevel( lit, 0 );
    lod.addLevel( boxNode( scene, "dark" ), 4 );
    scene.addNode( lod );

    levelAt( scene, viewer, lod, 400 );
    expect( scene.punctual_lights.length === 1 && scene.punctual_lights[0] === lamp ).toBe( true );
    const version = scene.light_version;

    levelAt( scene, viewer, lod, 2500 );
    expect( scene.punctual_lights.length ).toBe( 0 );
    expect( scene.light_version ).toBeGreaterThan( version );

    const kept = scene.light_version;
    levelAt( scene, viewer, lod, 2600 );
    expect( scene.light_version ).toBe( kept );
} );


test( "only the selected level carries shadow cascade bits", () => {
    const { scene, viewer } = createScene();
    viewer.computeShadowCascadeViewProjs = ( dst ) => {
        for ( let i = 0; i < 4; ++i ) dst.set( i === 0 ? CASCADE_0 : EMPTY_CASCADE, i * 16 );
        return true;
    };
    const { lod, levels } = threeLevels( scene );
    levelAt( scene, viewer, lod, 2500 );
    // 影のパスは収集した Renderable だけを描く。選んだレベルは主カメラとカスケード 0 に入る
    expect( scene.node_renderables.map( r => [ r.node.name, r.view_mask ] ) ).toEqual( [ [ "coarse", 0b11 ] ] );
    expect( [ levels[0].view_mask, levels[1].view_mask, levels[2].view_mask ] ).toEqual( [ 0, 0, 0b11 ] );
} );


test( "a level's mesh is drawn however small it is on screen, while a mesh that small outside the levels is not", () => {
    const { scene, viewer } = createScene();
    const { lod, levels } = threeLevels( scene );
    const other = boxNode( scene, "other" );
    lod.addChild( other );
    const single = boxNode( scene, "single" );
    scene.addNode( single );
    // D = 20000 m: レベル 2 (ρ = 2000 / D = 0.1) を選び、箱の投影半径 17.3 · 500 / D ≈ 0.43 は 1 画素以下
    expect( levelAt( scene, viewer, lod, 20000 ) ).toBe( 2 );
    expect( levels[2].screen_error ).toBeLessThan( 1 );
    expect( [ levels[2].view_mask & 1, other.view_mask, single.view_mask ] ).toEqual( [ 1, 0, 0 ] );
} );


test( "an invisible LodNode hides every level and its other children", () => {
    const { scene, viewer } = createScene();
    const { lod } = threeLevels( scene );
    lod.addChild( boxNode( scene, "extra" ) );
    lod.setVisible( false );
    levelAt( scene, viewer, lod, 600 );
    expect( scene.node_renderables ).toEqual( [] );
    expect( [ lod.current_level, lod.lod_blend, lod.view_mask, lod.bounds ] ).toEqual( [ -1, NaN, 0, undefined ] );
} );


test( "current_level, lod_blend, screen_error, bounds and view_mask read back the last selection", () => {
    const { scene, viewer } = createScene();
    const { lod } = threeLevels( scene );
    const r = boxRadius( scene );

    expect( [ lod.current_level, lod.lod_blend, lod.screen_error, lod.bounds, lod.view_mask ] ).toEqual( [ -1, NaN, NaN, undefined, 0 ] );

    levelAt( scene, viewer, lod, 600 );
    // ρ = 500 / 600、lod_blend = 2ρ − 1
    expect( lod.current_level ).toBe( 1 );
    expect( lod.screen_error ).toBeCloseTo( 500 / 600, 9 );
    expect( lod.lod_blend ).toBeCloseTo( 2 * 500 / 600 - 1, 9 );
    expect( lod.bounds.center[2] ).toBeCloseTo( 0, 9 );
    expect( lod.bounds.radius ).toBeCloseTo( r, 9 );
    expect( lod.view_mask ).toBe( 1 );

    // ρ ≤ τ / 2 なら 0、レベル δ = 0 は ρ = 0
    lod.setHysteresis( 0 );
    levelAt( scene, viewer, lod, 1100 );
    expect( [ lod.current_level, lod.lod_blend ] ).toEqual( [ 1, 0 ] );
    levelAt( scene, viewer, lod, 400 );
    expect( [ lod.current_level, lod.screen_error, lod.lod_blend ] ).toEqual( [ 0, 0, 0 ] );
} );


test( "a LodNode without levels or without bounds draws its finest level and reports no screen error", () => {
    const { scene, viewer } = createScene();
    const empty = new LodNode();
    const hollow = new LodNode();
    const fine = new Node(), coarse = new Node();
    hollow.addLevel( coarse, 4 );
    hollow.addLevel( fine, 0 );
    scene.addNode( empty );
    scene.addNode( hollow );
    levelAt( scene, viewer, hollow, 600 );
    expect( [ empty.current_level, empty.lod_blend, empty.bounds ] ).toEqual( [ -1, NaN, undefined ] );
    expect( [ hollow.current_level, hollow.lod_blend, hollow.screen_error, hollow.bounds, hollow.view_mask ] ).toEqual( [ 1, NaN, NaN, undefined, 0 ] );
} );


test( "levels is a frozen registration-order copy, and removeLevel or removeChild unregisters a level", () => {
    const { scene, viewer } = createScene();
    const { lod, levels } = threeLevels( scene );
    const before = lod.levels;
    expect( Object.isFrozen( before ) && before.every( level => Object.isFrozen( level ) ) ).toBe( true );
    expect( before.map( level => [ level.node.name, level.geometric_error ] ) ).toEqual( [ [ "fine", 0 ], [ "middle", 1 ], [ "coarse", 4 ] ] );
    expect( names( lod.children ) ).toEqual( [ "fine", "middle", "coarse" ] );

    lod.setHysteresis( 0 );
    expect( levelAt( scene, viewer, lod, 2500 ) ).toBe( 2 );
    lod.removeLevel( levels[0] );
    expect( lod.current_level ).toBe( 1 );
    expect( levels[0].parent ).toBe( null );
    expect( before.length ).toBe( 3 );
    expect( names( lod.levels ) ).toEqual( [ "middle", "coarse" ] );

    lod.removeChild( levels[2] );
    expect( lod.current_level ).toBe( -1 );
    expect( names( lod.levels ) ).toEqual( [ "middle" ] );
    expect( levelAt( scene, viewer, lod, 2500 ) ).toBe( 0 );
    expect( names( scene.node_renderables ) ).toEqual( [ "middle" ] );

    const other = new Node();
    scene.addNode( other );
    other.addChild( levels[1] );
    expect( lod.levels.length ).toBe( 0 );
} );


test.each( [ -1, NaN, Infinity ] )( "LodNode.addLevel keeps the geometric error %s as given and selects the level as if it were 0", error => {
    const { scene, viewer } = createScene();
    const lod = new LodNode();
    lod.addLevel( boxNode( scene, "fine" ), error );
    lod.addLevel( boxNode( scene, "coarse" ), 10 );
    scene.addNode( lod );
    expect( Object.is( lod.levels[0].geometric_error, error ) ).toBe( true );

    // δ = 0 と δ = 10 のレベル: D ≥ 5000 でレベル 1
    expect( levelAt( scene, viewer, lod, 4000 ) ).toBe( 0 );
    expect( levelAt( scene, viewer, lod, 6000 ) ).toBe( 1 );
    expect( levelAt( scene, viewer, lod, 4000 ) ).toBe( 0 );
} );


test.each( [ "1", null, undefined ] )( "LodNode.addLevel throws a TypeError on the geometric error %s and adds no level", error => {
    const { scene } = createScene();
    const lod = new LodNode();
    const node = boxNode( scene, "box" );
    expect( () => lod.addLevel( node, error ) ).toThrow( TypeError );
    expect( lod.levels ).toEqual( [] );
    expect( node.parent ).toBe( null );
} );


test( "addLevel and setHysteresis reject a duplicate level and a non-number ratio, and removeLevel ignores a node that is not a level", () => {
    const { scene } = createScene();
    const lod = new LodNode();
    const node = boxNode( scene, "box" );

    lod.addLevel( node, 1 );
    expect( () => lod.addLevel( node, 2 ) ).toThrow( Error );
    expect( lod.levels.length ).toBe( 1 );
    expect( () => lod.addLevel( lod, 0 ) ).toThrow( Error );
    expect( lod.levels.length ).toBe( 1 );

    // 削除は冪等: レベルでないノードは何もしない (通常の子も外さない)
    expect( () => lod.removeLevel( boxNode( scene, "stranger" ) ) ).not.toThrow();
    const child = boxNode( scene, "child" );
    lod.addChild( child );
    expect( () => lod.removeLevel( child ) ).not.toThrow();
    expect( child.parent ).toBe( lod );
    expect( lod.levels.length ).toBe( 1 );

    for ( const ratio of [ "0.1", null, undefined ] ) {
        expect( () => lod.setHysteresis( ratio ) ).toThrow( TypeError );
    }
    expect( lod.hysteresis ).toBe( 0.1 );
} );


test.each( [ -0.1, -2, NaN, Infinity ] )( "a hysteresis of %s is kept as given and switches the level as soon as the threshold is crossed, as 0 does", ratio => {
    const { scene, viewer } = createScene();
    const { lod } = threeLevels( scene );
    lod.setHysteresis( ratio );
    expect( lod.hysteresis ).toBe( ratio );
    const trace = [ 400, 505, 495, 505, 495 ].map( d => levelAt( scene, viewer, lod, d ) );
    expect( trace ).toEqual( [ 0, 1, 0, 1, 0 ] );
} );


// --- 同じフレームでのやり直し -------------------------------------------

test( "a pick before the camera moved re-selects the level for the main stage in the same frame, like a fresh frame", () => {
    const collect = ( pick_first ) => {
        const { scene, viewer } = createScene();
        const { lod, levels } = threeLevels( scene );
        lod.addChild( boxNode( scene, "extra" ) );
        const lamp = new PointLight();
        levels[0].addChild( lamp );
        const r = boxRadius( scene );
        viewer.frame_number = 1;
        if ( pick_first ) {
            cameraAt( viewer, 400 + r );
            scene.updateNodeFrame( createStage( viewer, "RID" ) );
            expect( lod.current_level ).toBe( 0 );
            expect( scene.punctual_lights.length === 1 && scene.punctual_lights[0] === lamp ).toBe( true );
        }
        cameraAt( viewer, 2500 + r );
        scene.updateNodeFrame( createStage( viewer ) );
        return {
            level: lod.current_level,
            nodes: names( scene.node_renderables ),
            lights: scene.punctual_lights.length,
            fine_mask: levels[0].view_mask,
        };
    };
    const fresh = collect( false );
    expect( fresh ).toEqual( { level: 2, nodes: [ "coarse", "extra" ], lights: 0, fine_mask: 0 } );
    expect( collect( true ) ).toEqual( fresh );
} );


test( "changing lod_factor between the pick and the main stage of a frame re-selects the level", () => {
    const { scene, viewer } = createScene();
    const { lod } = threeLevels( scene );
    cameraAt( viewer, 400 + boxRadius( scene ) );
    viewer.frame_number = 1;
    scene.updateNodeFrame( createStage( viewer, "RID" ) );
    expect( lod.current_level ).toBe( 0 );
    scene.setLodFactor( 6 );
    scene.updateNodeFrame( createStage( viewer ) );
    expect( lod.current_level ).toBe( 2 );
} );


test( "an instanced level collected again in the same frame begins its buffer frame once", () => {
    const { scene, viewer } = createScene();
    const lod = new LodNode();
    const instanced = singlePartNode( scene, 2, { mesh: boxMesh( scene ) } );
    instanced.setCount( 1 );
    instanced.setName( "instanced" );
    lod.addLevel( boxNode( scene, "fine" ), 0 );
    lod.addLevel( instanced, 4 );
    scene.addNode( lod );
    const begin_frame = jest.spyOn( instanced._instance_buffer, "beginFrame" );
    const r = boxRadius( scene );

    viewer.frame_number = 1;
    cameraAt( viewer, 2500 + r );
    scene.updateNodeFrame( createStage( viewer, "RID" ) );
    cameraAt( viewer, 2600 + r );
    scene.updateNodeFrame( createStage( viewer ) );
    expect( lod.current_level ).toBe( 1 );
    expect( scene.node_renderables.map( renderable => [ renderable.node.name, renderable.instance_count ] ) ).toEqual( [ [ "instanced", 1 ] ] );
    expect( begin_frame.mock.calls.length ).toBe( 1 );

    viewer.frame_number = 2;
    scene.updateNodeFrame( createStage( viewer ) );
    expect( begin_frame.mock.calls.length ).toBe( 2 );
} );


test( "an instanced node with four parts in a level reads its vertex hooks and shape once per collection", () => {
    const { scene, viewer } = createScene();
    const parts = Array.from( { length: 4 }, () => ( { mesh: boxMesh( scene ), material: new PbrMaterial() } ) );
    const primary = new InstancedMeshNode( 1, { levels: [ { geometric_error: 0, parts } ] } );
    primary.setCount( 1 );
    const lod = new LodNode();
    lod.addLevel( primary, 0 );
    scene.addNode( lod );
    const spies = [ "_shapeSphere", "_scanPartHooks" ].map( name => jest.spyOn( InstancedMeshNode.prototype, name ) );
    try {
        // レベルの見積もりと 4 つの部品の収集の両方が群の値を読む
        expect( levelAt( scene, viewer, lod, 2500 ) ).toBe( 0 );
        expect( scene.node_renderables.length ).toBe( 4 );
        for ( const spy of spies ) {
            expect( spy.mock.calls.length ).toBe( 1 );
            expect( spy.mock.contexts[0] === primary ).toBe( true );
        }

        expect( levelAt( scene, viewer, lod, 2500 ) ).toBe( 0 );
        for ( const spy of spies ) expect( spy.mock.calls.length ).toBe( 2 );
    }
    finally {
        for ( const spy of spies ) spy.mockRestore();
    }
} );


// --- フックの LOD の入力 -------------------------------------------------------

test( "a MeshNode hook that reads the LOD inputs takes lod_blend and level from its nearest LodNode and binds them per draw", () => {
    const { scene, viewer } = createScene();
    const { lod, levels } = threeLevels( scene );
    const hook = new MaterialHook( { vertex_glsl: "void materialVertex( inout VertexInputs v ) { v.position.z += v.lod_blend + float( v.level ); }" } );
    // レベルの部分木の中のメッシュ (レベルのノードの子) も、最も近い祖先の LodNode を読む
    const nested = boxNode( scene, "nested" );
    nested.setMaterialHook( hook );
    nested.setBoundsMargin( 1 );
    levels[1].addChild( nested );

    levelAt( scene, viewer, lod, 600 );
    expect( lod.current_level ).toBe( 1 );
    const renderable = scene.node_renderables.find( r => r.node === nested );
    // 入れ子のメッシュの余白でレベルの境界球が広がるので、値は LodNode の読み出しと比べる
    expect( lod.lod_blend > 0 && lod.lod_blend < 1 ).toBe( true );
    expect( renderable.lod_blend ).toBe( lod.lod_blend );
    expect( renderable.lod_level ).toBe( 1 );

    // RID の描画でも同じ値を uniform に結ぶ (GPU が受け取る f32 で比べる)
    const drawn = recordRidDraw( renderable );
    expect( drawn.uniform( "u_lod_blend" ) ).toEqual( [ Math.fround( lod.lod_blend ) ] );
    expect( drawn.uniform( "u_screen_error" ) ).toEqual( [ Math.fround( renderable.screen_error ) ] );
    expect( drawn.uniform( "u_level", "i32" ) ).toEqual( [ 1 ] );

    // LodNode の外では 0
    lod.removeLevel( levels[1] );
    scene.addNode( levels[1] );
    levelAt( scene, viewer, lod, 600 );
    const outside = scene.node_renderables.find( r => r.node === nested );
    expect( [ outside.lod_blend, outside.lod_level ] ).toEqual( [ 0, 0 ] );
} );


test( "a hook under nested LodNodes reads the inner LodNode's lod_blend and level", () => {
    const { scene, viewer } = createScene();
    const { lod, levels } = threeLevels( scene );
    const hook = new MaterialHook( { vertex_glsl: "void materialVertex( inout VertexInputs v ) { v.position.z += v.lod_blend + float( v.level ); }" } );
    const inner = new LodNode();
    const inner_levels = [ boxNode( scene, "inner fine" ), boxNode( scene, "inner coarse" ) ];
    for ( const node of inner_levels ) {
        node.setMaterialHook( hook );
        node.setBoundsMargin( 1 );
    }
    inner.addLevel( inner_levels[0], 0 );
    inner.addLevel( inner_levels[1], 3 );
    levels[1].addChild( inner );

    levelAt( scene, viewer, lod, 600 );
    expect( lod.current_level ).toBe( 1 );
    expect( inner.current_level >= 0 ).toBe( true );
    expect( inner.lod_blend ).not.toBe( lod.lod_blend );
    const renderable = scene.node_renderables.find( r => r.node === inner_levels[inner.current_level] );
    expect( renderable.lod_blend ).toBe( inner.lod_blend );
    expect( renderable.lod_level ).toBe( inner.current_level );

    const drawn = recordRidDraw( renderable );
    expect( drawn.uniform( "u_lod_blend" ) ).toEqual( [ Math.fround( inner.lod_blend ) ] );
    expect( drawn.uniform( "u_level", "i32" ) ).toEqual( [ inner.current_level ] );
} );


// レベルの無い LodNode は current_level が -1、lod_blend が NaN で、レベルでない子はそのまま描かれる
test( "a hook under a LodNode without levels reads level 0 and lod_blend 0", () => {
    const { scene, viewer } = createScene();
    const lod = new LodNode();
    const child = boxNode( scene, "child" );
    child.setMaterialHook( new MaterialHook( { vertex_glsl: "void materialVertex( inout VertexInputs v ) { v.position.z += v.lod_blend + float( v.level ); }" } ) );
    child.setBoundsMargin( 1 );
    lod.addChild( child );
    scene.addNode( lod );
    cameraAt( viewer, 600 );
    nextFrame( scene, viewer );

    expect( lod.current_level ).toBe( -1 );
    expect( Number.isNaN( lod.lod_blend ) ).toBe( true );
    const renderable = scene.node_renderables.find( r => r.node === child );
    expect( [ renderable.lod_blend, renderable.lod_level ] ).toEqual( [ 0, 0 ] );
} );


test( "a hook that does not read the LOD inputs leaves the renderable without them", () => {
    const { scene, viewer } = createScene();
    const { lod, levels } = threeLevels( scene );
    levels[1].setMaterialHook( new MaterialHook( { vertex_glsl: "void materialVertex( inout VertexInputs v ) { v.position.z += 1.0; }" } ) );
    levelAt( scene, viewer, lod, 600 );
    const renderable = scene.node_renderables.find( r => r.node === levels[1] );
    expect( [ renderable.lod_blend, renderable.lod_level ] ).toEqual( [ undefined, undefined ] );
} );


// --- レベルの切り替えのフェード -------------------------------------------------------

/** 今の収集の Renderable の [名前, lod_fade, view_mask] (fade を読まない Renderable は lod_fade が 0) */
function fadesOf( scene )
{
    return scene.node_renderables.map( r => [ r.node.name, r.lod_fade ?? 0, r.view_mask ] );
}


/** RID のステージで分類し、ピックに出したノードの名前を返す */
function pickedNames( scene, viewer )
{
    const pushed = [];
    const stage = { viewer, getRenderTarget: () => "RID", getVolumePlanes: () => [], onPushPrimitive: ( _p, node ) => pushed.push( node ) };
    scene._classify_renderables( stage, [], [], [] );
    return names( pushed );
}


test( "a LodNode switch draws the previous level's fade-reading meshes with the opposite fade for lod_fade_frames frames, in the main pass only", () => {
    const { scene, viewer } = createScene();
    viewer.computeShadowCascadeViewProjs = ( dst ) => {
        for ( let i = 0; i < 4; ++i ) dst.set( i === 0 ? CASCADE_0 : EMPTY_CASCADE, i * 16 );
        return true;
    };
    scene.setLodFadeFrames( 3 );
    const { lod, levels } = threeLevels( scene );
    const fade = MaterialHook.lodFade();
    levels.forEach( level => level.setMaterialHook( fade ) );
    // fade を読まないメッシュは切り替える前のレベルでは描かない
    const plain = boxNode( scene, "plain" );
    levels[0].addChild( plain );

    expect( levelAt( scene, viewer, lod, 300 ) ).toBe( 0 );
    expect( fadesOf( scene ) ).toEqual( [ [ "fine", 0, 0b11 ], [ "plain", 0, 0b11 ] ] );

    for ( let k = 1; k <= 3; ++k ) {
        expect( levelAt( scene, viewer, lod, 600 ) ).toBe( 1 );
        // 切り替える前のレベルは主カメラの bit だけで、影のカスケードにもピックにも出さない
        expect( fadesOf( scene ) ).toEqual( [ [ "middle", k / 3, 0b11 ], [ "fine", -k / 3, 0b1 ] ] );
        expect( pickedNames( scene, viewer ) ).toEqual( [ "middle" ] );
        expect( levels[0].view_mask ).toBe( 0b1 );
    }
    expect( levelAt( scene, viewer, lod, 600 ) ).toBe( 1 );
    expect( fadesOf( scene ) ).toEqual( [ [ "middle", 0, 0b11 ] ] );
    expect( pickedNames( scene, viewer ) ).toEqual( [ "middle" ] );
} );


test( "a LodNode fade binds u_fade, reads the level and blend of the level the mesh is in, and restarts or ends with the levels", () => {
    const { scene, viewer } = createScene();
    scene.setLodFadeFrames( 4 );
    const { lod, levels } = threeLevels( scene );
    const hook = new MaterialHook( { vertex_glsl: "void materialVertex( inout VertexInputs v ) { v.position.z += v.fade + v.lod_blend + float( v.level ); }" } );
    levels.forEach( level => { level.setMaterialHook( hook ); level.setBoundsMargin( 1 ); } );
    levelAt( scene, viewer, lod, 300 );
    levelAt( scene, viewer, lod, 600 );
    const lodOf = name => {
        const r = scene.node_renderables.find( r => r.node.name === name );
        return [ r.lod_fade, r.lod_level, r.lod_blend ];
    };
    // 切り替える前のレベルはレベル 0 の ρ' = 0 (δ = 0) から、選んだレベル 1 は lod_blend の読み出しと同じ
    expect( lod.lod_blend > 0 && lod.lod_blend < 1 ).toBe( true );
    expect( [ lodOf( "middle" ), lodOf( "fine" ) ] ).toEqual( [ [ 0.25, 1, lod.lod_blend ], [ -0.25, 0, 0 ] ] );

    const renderable = scene.node_renderables.find( r => r.node === levels[1] );
    expect( recordRidDraw( renderable ).uniform( "u_fade" ) ).toEqual( [ 0.25 ] );

    // レベル 0 → 1 のフェードの途中でレベル 2 へ移ると、レベル 1 → 2 のフェードをやり直す
    levelAt( scene, viewer, lod, 2500 );
    expect( names( scene.node_renderables ) ).toEqual( [ "coarse", "middle" ] );
    expect( [ lodOf( "coarse" )[0], lodOf( "middle" )[0] ] ).toEqual( [ 0.25, -0.25 ] );

    // 切り替える前のレベルを外すとフェードをやめる
    lod.removeLevel( levels[1] );
    levelAt( scene, viewer, lod, 2500 );
    expect( names( scene.node_renderables ) ).toEqual( [ "coarse" ] );
    expect( lodOf( "coarse" )[0] ).toBe( 0 );

    // フレーム数 0 ではフェードしない
    scene.setLodFadeFrames( 0 );
    levelAt( scene, viewer, lod, 300 );
    expect( names( scene.node_renderables ) ).toEqual( [ "fine" ] );
    expect( lodOf( "fine" )[0] ).toBe( 0 );

    // 辿られなかった収集の後は直前のレベルからフェードしない
    scene.setLodFadeFrames( 4 );
    lod.setVisible( false );
    levelAt( scene, viewer, lod, 300 );
    lod.setVisible( true );
    levelAt( scene, viewer, lod, 2500 );
    expect( names( scene.node_renderables ) ).toEqual( [ "coarse" ] );

    for ( const frames of [ "4", null, undefined ] ) {
        expect( () => scene.setLodFadeFrames( frames ) ).toThrow( TypeError );
    }
    expect( scene.lod_fade_frames ).toBe( 4 );
} );


test.each( [ [ 2.7, 2 ], [ -1, 0 ], [ NaN, 0 ], [ Infinity, 0 ] ] )( "lod_fade_frames %s is kept as given and fades a LodNode switch over %i frames", ( frames, used ) => {
    const { scene, viewer } = createScene();
    scene.setLodFadeFrames( frames );
    expect( scene.lod_fade_frames ).toBe( frames );
    const { lod, levels } = threeLevels( scene );
    const fade = MaterialHook.lodFade();
    levels.forEach( level => level.setMaterialHook( fade ) );

    levelAt( scene, viewer, lod, 300 );
    const trace = [];
    for ( let k = 0; k < 3; ++k ) {
        levelAt( scene, viewer, lod, 600 );
        trace.push( fadesOf( scene ).map( ( [ name, value ] ) => [ name, value ] ) );
    }
    const expected = [ 1, 2, 3 ].map( k => k <= used ? [ [ "middle", k / used ], [ "fine", -k / used ] ] : [ [ "middle", 0 ] ] );
    expect( trace ).toEqual( expected );
} );


test( "meshes under a LodNode inside a fading level read the outer fade, and the previous level's inner LodNode keeps its level", () => {
    const { scene, viewer } = createScene();
    scene.setLodFadeFrames( 2 );
    const fade = MaterialHook.lodFade();
    const outer = new LodNode();
    const fine = new Node();
    const middle = new Node();
    outer.addLevel( fine, 0 );
    outer.addLevel( middle, 1 );
    // 内側の LodNode は δ = 0 のレベル 0 と δ = 0.01 m のレベル 1 で、この距離ではレベル 1 (名前の付いた箱) を選ぶ
    const inner = ( parent, name ) => {
        const lod = new LodNode();
        const fine_box = boxNode( scene, name + "_fine" );
        const box = boxNode( scene, name );
        fine_box.setMaterialHook( fade );
        box.setMaterialHook( fade );
        lod.addLevel( fine_box, 0 );
        lod.addLevel( box, 0.01 );
        parent.addChild( lod );
    };
    inner( fine, "inner_fine" );
    inner( middle, "inner_middle" );
    // レベルでない子はレベルの切り替えでフェードしない
    const always = boxNode( scene, "always" );
    always.setMaterialHook( fade );
    outer.addChild( always );
    scene.addNode( outer );

    levelAt( scene, viewer, outer, 300 );
    expect( fadesOf( scene ).map( f => f.slice( 0, 2 ) ) ).toEqual( [ [ "inner_fine", 0 ], [ "always", 0 ] ] );
    levelAt( scene, viewer, outer, 600 );
    expect( outer.current_level ).toBe( 1 );
    expect( fadesOf( scene ).map( f => f.slice( 0, 2 ) ) ).toEqual( [ [ "inner_middle", 0.5 ], [ "always", 0 ], [ "inner_fine", -0.5 ] ] );
    // level は最も近い LodNode のもの (レベルでない子は選んだレベル)。切り替える前のレベルの中の LodNode は最後に辿られたときに選んだレベル
    expect( scene.node_renderables.map( r => r.lod_level ) ).toEqual( [ 1, 1, 1 ] );
} );
