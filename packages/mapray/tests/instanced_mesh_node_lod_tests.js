// InstancedMeshNode のレベル (幾何誤差 + 部品) と、インスタンスごとの画面誤差によるレベルの選択のユニットテスト。
//
// addLevel / removeLevel の検証と凍結したレベル、インスタンスごとのレベルの選択 (許容値・lod_factor・球の中・ヒステリシス)、
// 部品の無いレベルで遠方を捨てること、部品ごとの Renderable (transform・フック・影・鏡像)、読み出し、上限の変更、
// 選んだレベルの部品でのピックを固定する。
//
// 主カメラは原点で −z を見る実 Camera (600 × 800 画素、対角線画角 90 度で焦点距離 K = 500、近面 1 m)。
// (0, 0, −d) の 1 m の箱 (半径 r = √3 / 2) は面まで D = d − r で、幾何誤差 δ のレベルは D ≥ 500 δ で選ばれる (許容値 1 px)。
import { createGLStub, StubTexture, StubRenderbuffer, StubFramebuffer } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub } from "./mocks/glenv-stub.js";

global.WebGLTexture      = StubTexture;
global.WebGLRenderbuffer = StubRenderbuffer;
global.WebGLFramebuffer  = StubFramebuffer;

import GeoMath from "../dist/es/GeoMath";
import Camera from "../dist/es/Camera";
import Scene from "../dist/es/Scene";
import Viewer from "../dist/es/Viewer";
import InstancedMeshNode from "../dist/es/InstancedMeshNode";
import PbrMaterial from "../dist/es/PbrMaterial";
import MaterialHook from "../dist/es/MaterialHook";
import { CASCADE_0, EMPTY_CASCADE } from "./helpers/cascade";
import { createShadowStage } from "./helpers/shadow_stage";


// --- ヘルパー ---------------------------------------------------------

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
    };
    const scene = new Scene( viewer, createGLEnvStub( stub ) );
    return { scene, viewer, stub };
}


function createStage( viewer, target = "SCENE" )
{
    return { viewer, getRenderTarget: () => target, getVolumePlanes: () => [], onPushPrimitive() {} };
}


/** 次のフレームを収集する */
function nextFrame( scene, viewer, target = "SCENE" )
{
    ++viewer.frame_number;
    scene.updateNodeFrame( createStage( viewer, target ) );
}


function castShadows( viewer )
{
    viewer.computeShadowCascadeViewProjs = ( dst ) => {
        for ( let i = 0; i < 4; ++i ) dst.set( i === 0 ? CASCADE_0 : EMPTY_CASCADE, i * 16 );
        return true;
    };
}


function translation( x, y = 0, z = 0, scale = 1 )
{
    const m = GeoMath.setIdentity( GeoMath.createMatrix() );
    m[0] = m[5] = m[10] = scale;
    m[12] = x; m[13] = y; m[14] = z;
    return m;
}


/** 1 m の箱 1 つの部品 (fields で上書き) */
function boxPart( scene, fields = {} )
{
    return { mesh: scene.createBoxMesh(), material: new PbrMaterial(), ...fields };
}


/** 幾何誤差 errors のレベル (それぞれ 1 m の箱 1 つ) を持ち、インスタンスを (0, 0, −d) に置いたノード */
function lineNode( scene, errors, ds )
{
    const node = new InstancedMeshNode( ds.length, { levels: errors.map( geometric_error => ( { geometric_error, parts: [ boxPart( scene ) ] } ) ) } );
    ds.forEach( ( d, i ) => node.setInstanceTransform( i, translation( 0, 0, -d ) ) );
    node.setCount( ds.length );
    return node;
}


function levelsOf( node, count = node.count )
{
    return Array.from( node.getInstanceLevels( 0, new Int8Array( count ) ) );
}


function countsOf( node )
{
    return Array.from( node.getLevelCounts( new Int32Array( node.levels.length ) ) );
}


const R = Math.sqrt( 3 ) / 2;


// --- レベルの登録 -----------------------------------------------------------

test.each( [ -1, NaN, Infinity ] )( "InstancedMeshNode.addLevel keeps the geometric error %s as given and selects the level as if it were 0", error => {
    const { scene, viewer } = createScene();
    // δ = 0 と δ = 4 のレベル: D ≥ 2000 でレベル 1
    const node = lineNode( scene, [ error, 4 ], [ 400, 3000 ] );
    node.setHysteresis( 0 );
    scene.addNode( node );
    expect( Object.is( node.levels[0].geometric_error, error ) ).toBe( true );

    nextFrame( scene, viewer );
    expect( levelsOf( node ) ).toEqual( [ 0, 1 ] );
} );


test.each( [ "1", null, undefined ] )( "InstancedMeshNode.addLevel throws a TypeError on the geometric error %s and adds no level", error => {
    const { scene } = createScene();
    const node = new InstancedMeshNode( 1 );
    expect( () => node.addLevel( { geometric_error: error, parts: [ boxPart( scene ) ] } ) ).toThrow( TypeError );
    expect( node.levels ).toEqual( [] );
} );


test( "addLevel validates the parts and the number of levels", () => {
    const { scene } = createScene();
    const node = new InstancedMeshNode( 1 );
    const part = boxPart( scene );

    expect( () => node.addLevel( { geometric_error: 0 } ) ).toThrow( "parts must be an array" );
    expect( () => node.addLevel( { geometric_error: 0, parts: [ { ...part, mesh: null } ] } ) ).toThrow( "a mesh created by a Scene.create*Mesh() method and a PbrMaterial" );
    expect( () => node.addLevel( { geometric_error: 0, parts: [ { ...part, material: {} } ] } ) ).toThrow( "a mesh created by a Scene.create*Mesh() method and a PbrMaterial" );
    expect( () => node.addLevel( { geometric_error: 0, parts: [ { ...part, material_hook: {} } ] } ) ).toThrow( "MaterialHook" );
    expect( () => node.addLevel( { geometric_error: 0, parts: [ { ...part, transform: [ 1, 0, 0 ] } ] } ) ).toThrow( "4x4" );
    expect( node.levels ).toEqual( [] );

    for ( let i = 0; i < 127; ++i ) node.addLevel( { geometric_error: i, parts: [] } );
    expect( node.levels.length ).toBe( 127 );
    expect( () => node.addLevel( { geometric_error: 0, parts: [] } ) ).toThrow( "at most 127" );

    expect( () => node.removeLevel( 127 ) ).toThrow( RangeError );
    expect( () => node.removeLevel( -1 ) ).toThrow( RangeError );
    expect( () => node.removeLevel( 0.5 ) ).toThrow( RangeError );
    node.removeLevel( 0 );
    expect( node.levels.length ).toBe( 126 );
    expect( node.levels[0].geometric_error ).toBe( 1 );

    expect( () => node.setHysteresis( "0.1" ) ).toThrow( TypeError );
    expect( () => new InstancedMeshNode( 1, { hysteresis: null } ) ).toThrow( TypeError );
    expect( node.hysteresis ).toBe( 0.1 );
    expect( new InstancedMeshNode( 1, { hysteresis: 0.5 } ).hysteresis ).toBe( 0.5 );
} );


test( "levels is a frozen copy with the part defaults filled in and a copy of each transform", () => {
    const { scene } = createScene();
    const hook = new MaterialHook( { fragment_glsl: "void material( inout MaterialInputs m ) {}" } );
    const transform = translation( 1, 2, 3 );
    const parts = [ boxPart( scene ), boxPart( scene, { material_hook: hook, cast_shadows: false, transform } ) ];
    const level = { geometric_error: 2, parts };
    const node = new InstancedMeshNode( 1, { levels: [ level ] } );

    const levels = node.levels;
    expect( node.levels ).toBe( levels );
    expect( [ Object.isFrozen( levels ), Object.isFrozen( levels[0] ), Object.isFrozen( levels[0].parts ), Object.isFrozen( levels[0].parts[1] ) ] )
        .toEqual( [ true, true, true, true ] );
    expect( levels[0].parts.map( p => [ p.mesh, p.material, p.material_hook, p.cast_shadows ] ) ).toEqual( [
        [ parts[0].mesh, parts[0].material, null, true ],
        [ parts[1].mesh, parts[1].material, hook, false ],
    ] );
    expect( levels[0].parts[0].transform ).toBeUndefined();
    expect( Array.from( levels[0].parts[1].transform ) ).toEqual( Array.from( transform ) );
    expect( levels[0].parts[1].transform ).not.toBe( transform );

    // 引数を後から書き換えてもレベルは変わらない
    level.geometric_error = 9;
    parts.pop();
    transform[12] = 100;
    expect( [ node.levels[0].geometric_error, node.levels[0].parts.length, node.levels[0].parts[1].transform[12] ] ).toEqual( [ 2, 2, 1 ] );

    node.addLevel( { geometric_error: 5, parts: [] } );
    expect( node.levels ).not.toBe( levels );
    expect( node.levels.map( l => l.geometric_error ) ).toEqual( [ 2, 5 ] );
} );


// --- レベルの選択 -------------------------------------------------------------

// δ = 0 / 1 / 4 のレベル: D ≥ 500 でレベル 1、D ≥ 2000 でレベル 2。境目をまたぐ 6 つのインスタンス
test( "each instance takes the coarsest level within the tolerance, and lod_factor scales the boundaries", () => {
    const { scene, viewer } = createScene();
    const node = lineNode( scene, [ 0, 1, 4 ], [ 400, 499, 501, 1999, 2001, 3000 ] );
    node.setHysteresis( 0 );
    scene.addNode( node );

    nextFrame( scene, viewer );
    expect( levelsOf( node ) ).toEqual( [ 0, 0, 1, 1, 2, 2 ] );
    expect( countsOf( node ) ).toEqual( [ 2, 2, 2 ] );
    expect( node.selection_frame ).toBe( viewer.frame_number );
    // レベルごとに 1 つの Renderable がレベルの部品と数を持つ
    expect( scene.node_renderables.map( r => [ r.instance_bucket, r.instance_count, r.mesh === node.levels[r.instance_bucket].parts[0].mesh ] ) )
        .toEqual( [ [ 0, 2, true ], [ 1, 2, true ], [ 2, 2, true ] ] );

    // 許容値が 2 px なら境目は半分の距離 (D ≥ 250 でレベル 1、D ≥ 1000 でレベル 2)
    scene.setLodFactor( 2 );
    nextFrame( scene, viewer );
    expect( levelsOf( node ) ).toEqual( [ 1, 1, 1, 2, 2, 2 ] );
    expect( countsOf( node ) ).toEqual( [ 0, 3, 3 ] );
    expect( scene.node_renderables.map( r => r.instance_bucket ) ).toEqual( [ 1, 2 ] );
} );


// 3 倍のノード: 局所 (0, 0, −d) は世界 3d、半径 3r、δ = 1 のレベルは世界 3 m (D ≥ 1500 でレベル 1)
test( "a node scaled by 3 multiplies the geometric errors of its levels by 3", () => {
    const { scene, viewer } = createScene();
    const node = lineNode( scene, [ 0, 1 ], [ 400, 600 ] );
    node.setLocalScale( [ 3, 3, 3 ] );
    scene.addNode( node );
    nextFrame( scene, viewer );
    expect( levelsOf( node ) ).toEqual( [ 0, 1 ] );
    const errors = Array.from( node.getInstanceScreenErrors( 0, new Float32Array( 2 ) ) );
    expect( errors[0] ).toBeCloseTo( 3 * R * 500 / ( 1200 - 3 * R ), 4 );
} );


test( "the levels are chosen by geometric error, not by registration order", () => {
    const { scene, viewer } = createScene();
    const node = lineNode( scene, [ 4, 0, 1 ], [ 400, 1000, 3000 ] );
    scene.addNode( node );
    nextFrame( scene, viewer );
    expect( levelsOf( node ) ).toEqual( [ 1, 2, 0 ] );
    expect( countsOf( node ) ).toEqual( [ 1, 1, 1 ] );
} );


test( "an instance whose sphere contains the camera takes the finest level and reads back an infinite screen error", () => {
    const { scene, viewer } = createScene();
    // 0 番は 1000 倍の箱 (半径 866 m) の中心から 500 m、1 番は 0.5 m 先の箱の中
    const node = lineNode( scene, [ 1, 0 ], [ 500, 0.5, 5000 ] );
    node.setInstanceTransform( 0, translation( 0, 0, -500, 1000 ) );
    scene.addNode( node );
    nextFrame( scene, viewer );
    expect( levelsOf( node ) ).toEqual( [ 1, 1, 0 ] );
    const errors = Array.from( node.getInstanceScreenErrors( 0, new Float32Array( 3 ) ) );
    expect( errors.slice( 0, 2 ) ).toEqual( [ Infinity, Infinity ] );
    expect( errors[2] ).toBeCloseTo( R * 500 / ( 5000 - R ), 4 );
} );


// δ = 0 / 1 で ρ_1 = 500 / D。ヒステリシス 0.1 の帯の端は τ · (1 + 0.1 / 2) = 1.05 と τ / 1.05 なので、
// レベル 1 へ移るのは ρ_1 ≤ 1 / 1.05 (D ≥ 525)、レベル 1 を保つのは ρ_1 ≤ 1.05 (D ≥ 476.2)
test( "hysteresis keeps each instance's previous level on its own, in both directions", () => {
    const { scene, viewer } = createScene();
    const node = lineNode( scene, [ 0, 1 ], [ 0, 0 ] );
    scene.addNode( node );
    const twin = lineNode( scene, [ 0, 1 ], [ 0, 0 ] );
    twin.setHysteresis( 0 );
    scene.addNode( twin );
    // 0 番を面まで a − r、1 番を面まで b − r に置いた次のフレームの、node と twin のレベル
    const at = ( a, b ) => {
        for ( const n of [ node, twin ] ) n.setInstanceTransforms( 0, new Float32Array( [ ...translation( 0, 0, -a ), ...translation( 0, 0, -b ) ] ) );
        nextFrame( scene, viewer );
        return [ levelsOf( node ), levelsOf( twin ) ];
    };

    expect( at( 500, 1000 ) ).toEqual( [ [ 0, 1 ], [ 0, 1 ] ] );
    // 0 番は面まで 519 m: レベル 0 のまま (ヒステリシス無しならレベル 1)
    expect( at( 520, 1000 ) ).toEqual( [ [ 0, 1 ], [ 1, 1 ] ] );
    expect( at( 530, 1000 ) ).toEqual( [ [ 1, 1 ], [ 1, 1 ] ] );
    // 面まで 479 m: レベル 1 のまま。面まで 469 m で細かいレベルへ
    expect( at( 480, 1000 ) ).toEqual( [ [ 1, 1 ], [ 0, 1 ] ] );
    expect( at( 470, 480 ) ).toEqual( [ [ 0, 1 ], [ 0, 0 ] ] );
    // 同じ距離でも、それぞれの直前のレベルを保つ
    expect( at( 480, 480 ) ).toEqual( [ [ 0, 1 ], [ 0, 0 ] ] );
    expect( at( 560, 440 ) ).toEqual( [ [ 1, 0 ], [ 1, 0 ] ] );
} );


test.each( [ -0.1, -2, NaN, Infinity ] )( "a hysteresis of %s is kept as given and selects each instance's level as 0 does", ratio => {
    const { scene, viewer } = createScene();
    const node = lineNode( scene, [ 0, 1 ], [ 0, 0 ] );
    node.setHysteresis( ratio );
    expect( node.hysteresis ).toBe( ratio );
    expect( new InstancedMeshNode( 1, { hysteresis: ratio } ).hysteresis ).toBe( ratio );
    scene.addNode( node );
    const twin = lineNode( scene, [ 0, 1 ], [ 0, 0 ] );
    twin.setHysteresis( 0 );
    scene.addNode( twin );
    const at = ( a, b ) => {
        for ( const n of [ node, twin ] ) n.setInstanceTransforms( 0, new Float32Array( [ ...translation( 0, 0, -a ), ...translation( 0, 0, -b ) ] ) );
        nextFrame( scene, viewer );
        return levelsOf( node );
    };
    expect( [ at( 500, 1000 ), at( 520, 1000 ), at( 480, 1000 ), at( 520, 470 ) ] ).toEqual( [ [ 0, 1 ], [ 1, 1 ], [ 0, 1 ], [ 1, 0 ] ] );
} );


test( "a collection that did not traverse the node, or a hidden instance, does not keep the previous level", () => {
    const { scene, viewer } = createScene();
    const node = lineNode( scene, [ 0, 1 ], [ 1000, 1000 ] );
    scene.addNode( node );
    nextFrame( scene, viewer );
    expect( levelsOf( node ) ).toEqual( [ 1, 1 ] );

    // 面まで 479 m (帯の中): 1 つ前の収集で選んだレベルを保つ
    viewer.camera.view_to_gocs[14] = -520;
    nextFrame( scene, viewer );
    expect( levelsOf( node ) ).toEqual( [ 1, 1 ] );

    // 辿られなかった収集を挟むと優先しない
    node.setVisible( false );
    nextFrame( scene, viewer );
    expect( node.selection_frame ).toBe( viewer.frame_number - 1 );
    node.setVisible( true );
    nextFrame( scene, viewer );
    expect( levelsOf( node ) ).toEqual( [ 0, 0 ] );

    // レベル 1 に戻してから 1 番を隠すと、1 番は描かず、表示に戻すと優先しない
    viewer.camera.view_to_gocs[14] = 0;
    nextFrame( scene, viewer );
    viewer.camera.view_to_gocs[14] = -520;
    nextFrame( scene, viewer );
    expect( levelsOf( node ) ).toEqual( [ 1, 1 ] );
    node.setInstanceVisible( 1, false );
    nextFrame( scene, viewer );
    expect( levelsOf( node ) ).toEqual( [ 1, -1 ] );
    expect( countsOf( node ) ).toEqual( [ 0, 1 ] );
    node.setInstanceVisibleFlags( 0, new Uint8Array( [ 1, 1 ] ) );
    nextFrame( scene, viewer );
    expect( levelsOf( node ) ).toEqual( [ 1, 0 ] );
} );


test( "an instance cut off by setCount and brought back does not keep the level it had before", () => {
    const { scene, viewer } = createScene();
    const node = lineNode( scene, [ 0, 1 ], [ 1000, 1000 ] );
    scene.addNode( node );
    nextFrame( scene, viewer );
    expect( levelsOf( node ) ).toEqual( [ 1, 1 ] );

    // 1 番を外している間に、0 番は面まで 299 m でレベル 0 になる
    node.setCount( 1 );
    viewer.camera.view_to_gocs[14] = -700;
    nextFrame( scene, viewer );
    nextFrame( scene, viewer );
    expect( levelsOf( node, 2 ) ).toEqual( [ 0, -1 ] );

    // 面まで 479 m (帯の中): 戻した 1 番は外す前のレベル 1 を優先せず、0 番と同じくレベル 0
    node.setCount( 2 );
    viewer.camera.view_to_gocs[14] = -520;
    nextFrame( scene, viewer );
    expect( levelsOf( node ) ).toEqual( [ 0, 0 ] );
} );


test( "re-evaluation in the same frame keeps the level selected earlier in that frame within the band", () => {
    const { scene, viewer } = createScene();
    const node = lineNode( scene, [ 0, 1 ], [ 1000, 1000 ] );
    scene.addNode( node );
    nextFrame( scene, viewer, "RID" );
    expect( levelsOf( node ) ).toEqual( [ 1, 1 ] );

    // 同じフレームでカメラを寄せ、面まで 479 m (帯の中) で主描画が詰め直す: 同じ収集の選択を直前のレベルとして保つ
    viewer.camera.view_to_gocs[14] = -520;
    scene.updateNodeFrame( createStage( viewer ) );
    expect( levelsOf( node ) ).toEqual( [ 1, 1 ] );
} );


// δ = 0 の箱と、δ = 2 (D ≥ 1000) の部品の無いレベル
test( "an empty level drops the far instances, reads back its index with no view bits, and emits no renderable", () => {
    const { scene, viewer } = createScene();
    const node = new InstancedMeshNode( 3, { levels: [ { geometric_error: 0, parts: [ boxPart( scene ) ] }, { geometric_error: 2, parts: [] } ] } );
    [ 100, 900, 1100 ].forEach( ( d, i ) => node.setInstanceTransform( i, translation( 0, 0, -d ) ) );
    node.setCount( 3 );
    scene.addNode( node );
    nextFrame( scene, viewer );

    expect( levelsOf( node ) ).toEqual( [ 0, 0, 1 ] );
    expect( Array.from( node.getInstanceViewMasks( 0, new Uint8Array( 3 ) ) ) ).toEqual( [ 1, 1, 0 ] );
    expect( countsOf( node ) ).toEqual( [ 2, 0 ] );
    expect( scene.node_renderables.map( r => [ r.instance_bucket, r.instance_count ] ) ).toEqual( [ [ 0, 2 ] ] );

    // 全部が遠いと Renderable は出ない
    viewer.camera.view_to_gocs[14] = 2000;
    nextFrame( scene, viewer );
    expect( levelsOf( node ) ).toEqual( [ 1, 1, 1 ] );
    expect( scene.node_renderables ).toEqual( [] );
} );



// LodNode の見積もりは、このノードを辿らない収集でも群の球を求め直す。読み出しはレベルを選んだ収集の値のまま
test( "the screen errors of dropped instances read back the collected values after a LodNode estimate refreshes the group sphere", () => {
    const { scene, viewer } = createScene();
    const node = new InstancedMeshNode( 3, { levels: [ { geometric_error: 0, parts: [ boxPart( scene ) ] }, { geometric_error: 0.5, parts: [] } ] } );
    [ 100, 900, 1100 ].forEach( ( d, i ) => node.setInstanceTransform( i, translation( 0, 0, -d ) ) );
    node.setCount( 3 );
    scene.addNode( node );
    nextFrame( scene, viewer );
    expect( levelsOf( node ) ).toEqual( [ 0, 1, 1 ] );
    const collected = Array.from( node.getInstanceScreenErrors( 0, new Float32Array( 3 ) ) );
    expect( collected[2] ).toBeCloseTo( R * 500 / ( 1100 - R ), 4 );

    node.setInstanceTransform( 2, translation( 0, 0, -5000 ) );
    expect( node._worldEstimateSphere( scene, { center: GeoMath.createVector3(), radius: 0 } ) ).toBe( true );
    expect( Array.from( node.getInstanceScreenErrors( 0, new Float32Array( 3 ) ) ) ).toEqual( collected );
    nextFrame( scene, viewer );
    expect( node.getInstanceScreenErrors( 2, new Float32Array( 1 ) )[0] ).toBeCloseTo( R * 500 / ( 5000 - R ), 4 );
} );

// カリングの群の球 (bounds) は配置を位置の箱で包むので緩い。LodNode の見積もりは行列で書いたときと同じ包み方のまま
test( "a LodNode estimate of placement-written instances keeps the exact group sphere while the culling sphere encloses the positions loosely", () => {
    const { scene, viewer } = createScene();
    const levels = [ { geometric_error: 0, parts: [ boxPart( scene, { transform: translation( 5, 0, 0 ) } ) ] } ];
    const placed = new InstancedMeshNode( 30, { levels } );
    const matrix = new InstancedMeshNode( 30, { levels } );
    let state = 7;
    const rand = () => ( state = ( state * 16807 ) % 2147483647 ) / 2147483647;
    for ( let i = 0; i < 30; ++i ) {
        const x = 200 * rand() - 100, y = 40 * rand() - 20, z = -50 - 300 * rand();
        const yaw = 2 * Math.PI * rand();
        const placement = new Float32Array( [ x, y, z, 0, Math.sin( yaw / 2 ), 0, Math.cos( yaw / 2 ), 1 ] );
        placed.setInstancePlacement( i, placement );
        // 同じ変換を float の四元数から組んだ行列 (y 軸まわりの回転)
        const qy = placement[4], qw = placement[6];
        const m = GeoMath.setIdentity( GeoMath.createMatrix() );
        m[0] = 1 - 2 * qy * qy; m[2] = -2 * qy * qw; m[8] = 2 * qy * qw; m[10] = 1 - 2 * qy * qy;
        m[12] = placement[0]; m[13] = placement[1]; m[14] = placement[2];
        matrix.setInstanceTransform( i, m );
    }
    for ( const node of [ placed, matrix ] ) {
        node.setCount( 30 );
        scene.addNode( node );
    }
    nextFrame( scene, viewer );

    const estimate = node => {
        const sphere = { center: GeoMath.createVector3(), radius: 0 };
        expect( node._worldEstimateSphere( scene, sphere ) ).toBe( true );
        return [ ...sphere.center, sphere.radius ];
    };
    const near = ( a, b ) => a.forEach( ( v, k ) => expect( Math.abs( v - b[k] ) ).toBeLessThan( 1e-4 ) );
    near( estimate( placed ), estimate( matrix ) );
    const boundsOf = node => [ ...node.bounds.center, node.bounds.radius ];
    expect( boundsOf( matrix ) ).toEqual( estimate( matrix ) );
    expect( placed.bounds.radius ).toBeGreaterThan( 1.01 * estimate( placed )[3] );
} );


// --- 部品 -----------------------------------------------------------------

test( "a level with two parts emits two renderables sharing the level range, each with its own transform, hook, shadow flag and winding", () => {
    const { scene, viewer, stub } = createScene();
    castShadows( viewer );
    const hook = new MaterialHook( { fragment_glsl: "void material( inout MaterialInputs m ) { m.baseColor.r = 1.0; }" } );
    const lifted = translation( 0, 1, 0 );
    const mirrored = translation( 0, 0, 0 );
    mirrored[0] = -1;
    const node = new InstancedMeshNode( 2, { levels: [ { geometric_error: 0, parts: [
        boxPart( scene, { material_hook: hook, transform: lifted } ),
        boxPart( scene, { cast_shadows: false, transform: mirrored } ),
    ] } ] } );
    // z = −3 は主カメラとカスケード 0 の中、z = 10 はカメラの後ろでカスケード 0 の中
    node.setInstanceTransform( 0, translation( 0, 0, -3 ) );
    node.setInstanceTransform( 1, translation( 0, 0, 10 ) );
    node.setCount( 2 );
    scene.addNode( node );
    nextFrame( scene, viewer );

    const renderables = scene.node_renderables;
    expect( renderables.map( r => [ r.instance_bucket, r.instance_count, r.instance_shadow_count, r.view_mask, r.cast_shadows, r.mirrored ] ) ).toEqual( [
        [ 0, 1, 2, 0b11, true, false ],
        [ 0, 1, 2, 0b01, false, true ],
    ] );
    expect( renderables.every( r => r.instance_buffer === node._instance_buffer && r.node === node ) ).toBe( true );
    expect( Array.from( renderables[0].instance_pre ) ).toEqual( Array.from( lifted ) );
    expect( Array.from( renderables[1].instance_pre ) ).toEqual( Array.from( mirrored ) );
    expect( renderables.map( r => r.mesh ) ).toEqual( node.levels[0].parts.map( p => p.mesh ) );
    expect( renderables[0].hook ).toBe( hook );
    expect( renderables[1].model_material._options.hook ).toBeUndefined();
    expect( renderables.map( r => r.model_material._options.has_instancing ) ).toEqual( [ true, true ] );
    // ノードの view_mask は部品の和
    expect( node.view_mask ).toBe( 0b11 );

    // 影のパスは影を落とす部品だけを積む
    const shadow = Object.create( Viewer.prototype );
    shadow._node_visibility = true;
    shadow._scene = scene;
    shadow._glenv = scene.glenv;
    shadow._shadow_depth_materials = new Map();
    shadow._shadow_depth_of = new Map();
    const { stage: shadow_stage, encoded } = createShadowStage( CASCADE_0 );
    stub.clear();
    expect( shadow._encodeNodeShadowCasters( shadow_stage, 0 ) ).toBe( 1 );
    expect( encoded.map( e => [ e.renderable, e.instances.count ] ) ).toEqual( [ [ renderables[0], 2 ] ] );
    // cast_shadows が false の Renderable は、カスケードの bit があっても描かない
    renderables[1].view_mask = 0b11;
    encoded.length = 0;
    expect( shadow._encodeNodeShadowCasters( shadow_stage, 0 ) ).toBe( 1 );
    expect( encoded.map( e => e.renderable ) ).toEqual( [ renderables[0] ] );
} );


test( "a part with a BLEND material emits a blended renderable, and its opaque sibling does not", () => {
    const { scene, viewer } = createScene();
    const blended = new PbrMaterial( { alpha_mode: PbrMaterial.AlphaMode.BLEND } );
    const node = new InstancedMeshNode( 1, { levels: [ { geometric_error: 0, parts: [ boxPart( scene, { material: blended } ), boxPart( scene ) ] } ] } );
    node.setInstanceTransform( 0, translation( 0, 0, -10 ) );
    node.setCount( 1 );
    scene.addNode( node );
    nextFrame( scene, viewer );
    expect( scene.node_renderables.map( r => [ r.material === blended, r.blend ] ) ).toEqual( [ [ true, true ], [ false, false ] ] );
} );


test( "a part that does not cast shadows emits nothing for instances that are only in a cascade", () => {
    const { scene, viewer } = createScene();
    castShadows( viewer );
    const node = new InstancedMeshNode( 1, { levels: [ { geometric_error: 0, parts: [ boxPart( scene ), boxPart( scene, { cast_shadows: false } ) ] } ] } );
    node.setInstanceTransform( 0, translation( 0, 0, 10 ) );
    node.setCount( 1 );
    scene.addNode( node );
    nextFrame( scene, viewer );
    expect( scene.node_renderables.map( r => [ r.view_mask, r.cast_shadows ] ) ).toEqual( [ [ 0b10, true ] ] );
} );


// --- 読み出し -------------------------------------------------------------

test( "the read-backs give each instance's screen error and view mask, and selection_frame names the collection", () => {
    const { scene, viewer } = createScene();
    castShadows( viewer );
    const node = lineNode( scene, [ 0 ], [ 1000, -10, 200 ] );
    node.setBoundsMargin( 1 );
    node.setInstanceVisible( 2, false );
    expect( node.selection_frame ).toBe( -1 );
    expect( levelsOf( node ) ).toEqual( [ -1, -1, -1 ] );
    scene.addNode( node );
    nextFrame( scene, viewer );

    expect( node.selection_frame ).toBe( viewer.frame_number );
    expect( levelsOf( node ) ).toEqual( [ 0, 0, -1 ] );
    // 半径に余白を足した球の、半径を幾何誤差とする画面誤差
    const errors = Array.from( node.getInstanceScreenErrors( 0, new Float32Array( 3 ) ) );
    expect( errors[0] ).toBeCloseTo( ( R + 1 ) * 500 / ( 1000 - R - 1 ), 4 );
    expect( errors[1] ).toBeCloseTo( ( R + 1 ) * 500 / ( 10 - R - 1 ), 4 );
    expect( errors[2] ).toBeNaN();
    // 0 番は主カメラだけ、1 番 (カメラの後ろ) はカスケード 0 だけ
    expect( Array.from( node.getInstanceViewMasks( 0, new Uint8Array( 3 ) ) ) ).toEqual( [ 0b01, 0b10, 0 ] );
    // offset から読む。収集の後で count を減らしても読み出しは収集の結果
    expect( Array.from( node.getInstanceLevels( 1, new Int8Array( 2 ) ) ) ).toEqual( [ 0, -1 ] );
    node.setCount( 2 );
    expect( levelsOf( node, 3 ) ).toEqual( [ 0, 0, -1 ] );
    expect( () => node.getInstanceLevels( 2, new Int8Array( 2 ) ) ).toThrow( "capacity" );
    // レベルの数より長い dst の残りは 0
    expect( Array.from( node.getLevelCounts( new Int32Array( 3 ).fill( 7 ) ) ) ).toEqual( [ 1, 0, 0 ] );
} );


test( "removing a level clears the read-backs until the next collection, and re-evaluation in the same frame selects again", () => {
    const { scene, viewer } = createScene();
    const node = lineNode( scene, [ 0, 1 ], [ 100, 1000 ] );
    scene.addNode( node );
    nextFrame( scene, viewer, "RID" );
    expect( levelsOf( node ) ).toEqual( [ 0, 1 ] );

    // 同じフレームでカメラを 600 m 引いた主描画は、選び直したレベルを読み出す
    viewer.camera.view_to_gocs[14] = 600;
    scene.updateNodeFrame( createStage( viewer ) );
    expect( levelsOf( node ) ).toEqual( [ 1, 1 ] );
    expect( scene.node_renderables.map( r => [ r.instance_bucket, r.instance_count ] ) ).toEqual( [ [ 1, 2 ] ] );

    node.removeLevel( 1 );
    expect( levelsOf( node ) ).toEqual( [ -1, -1 ] );
    expect( countsOf( node ) ).toEqual( [ 0 ] );
    nextFrame( scene, viewer );
    expect( levelsOf( node ) ).toEqual( [ 0, 0 ] );
} );


// --- 上限 -------------------------------------------------------------------

test( "setCapacity keeps the instances when growing and truncates the count when shrinking", () => {
    const { scene, viewer } = createScene();
    const node = lineNode( scene, [ 0 ], [ 100, 200, 300 ] );
    node.setInstanceColor( 2, [ 1, 0, 0, 1 ] );
    scene.addNode( node );
    nextFrame( scene, viewer );

    node.setCapacity( 10 );
    expect( [ node.capacity, node.count ] ).toEqual( [ 10, 3 ] );
    // 3 番から 8 番は既定の単位行列 (カメラの位置の箱で、近面より手前なので描かない)
    node.setInstanceTransform( 9, translation( 0, 0, -400 ) );
    node.setCount( 10 );
    nextFrame( scene, viewer );
    expect( scene.node_renderables.map( r => r.instance_count ) ).toEqual( [ 4 ] );
    const errors = node.getInstanceScreenErrors( 0, new Float32Array( 10 ) );
    expect( [ 0, 1, 2, 9 ].map( i => Math.round( R * 500 / errors[i] + R ) ) ).toEqual( [ 100, 200, 300, 400 ] );
    const bytes = new Uint8Array( node._instance_buffer.data.buffer );
    expect( Array.from( bytes.subarray( ( 2 * 16 + 12 ) * 4, ( 2 * 16 + 12 ) * 4 + 4 ) ) ).toEqual( [ 255, 0, 0, 255 ] );

    node.setCapacity( 2 );
    expect( [ node.capacity, node.count ] ).toEqual( [ 2, 2 ] );
    nextFrame( scene, viewer );
    expect( scene.node_renderables.map( r => r.instance_count ) ).toEqual( [ 2 ] );
    expect( () => node.setCapacity( 0 ) ).toThrow( "capacity" );
} );


// --- ピック -------------------------------------------------------------

// 細かいレベルは原点の箱、粗いレベル (δ = 4、D ≥ 2000) はインスタンスの座標系の x = 20 の箱、δ = 8 (D ≥ 4000) は部品の無いレベル
test( "pick chooses the nearest instance among the drawn ones, measured to the parts of the level each one selected", () => {
    const { scene, viewer } = createScene();
    const node = new InstancedMeshNode( 4, { levels: [
        { geometric_error: 0, parts: [ boxPart( scene ) ] },
        { geometric_error: 4, parts: [ boxPart( scene, { transform: translation( 20, 0, 0 ) } ) ] },
        { geometric_error: 8, parts: [] },
    ] } );
    [ [ 0, -100 ], [ -20, -3000 ], [ 0, -3000 ], [ 0, -6000 ] ].forEach( ( [ x, z ], i ) => node.setInstanceTransform( i, translation( x, 0, z ) ) );
    node.setCount( 4 );
    scene.addNode( node );
    nextFrame( scene, viewer );
    expect( levelsOf( node ) ).toEqual( [ 0, 1, 1, 2 ] );

    expect( node._pickInstance( [ 0.2, 0, -100 ] ) ).toBe( 0 );
    // 1 番が描く箱は (0, 0, −3000)。2 番の原点の箱は描いていない
    expect( node._pickInstance( [ 0.1, 0, -3000 ] ) ).toBe( 1 );
    expect( node._pickInstance( [ 20.1, 0, -3000 ] ) ).toBe( 2 );
    // 部品の無いレベルを選んだ 3 番は候補にならない
    expect( node._pickInstance( [ 0, 0, -6000 ] ) ).toBe( 1 );

    node.setInstanceVisibleFlags( 0, new Uint8Array( 4 ) );
    nextFrame( scene, viewer );
    expect( node._pickInstance( [ 0, 0, -100 ] ) ).toBeUndefined();
} );


// 部品 A は 10 倍の箱 (1 辺 10 m)、部品 B はインスタンスの座標系の x = 100 の 1 m の箱。0 番の A は x = −5..5、1 番の B は x = 19.5..20.5
// 上と同じレベルで、y 軸回りに 90 度回した配置を与える (インスタンスの x = 20 は z = −20 へ)。1 番の箱は (0, 0, −3000)、2 番の箱は (0, 0, −3020)。
// 最初の収集の後で書き、収集のたびに行列へ直す経路を通す
test( "instances given as placements select their levels and are picked at the parts the rotation moves", () => {
    const { scene, viewer } = createScene();
    const node = new InstancedMeshNode( 4, { levels: [
        { geometric_error: 0, parts: [ boxPart( scene ) ] },
        { geometric_error: 4, parts: [ boxPart( scene, { transform: translation( 20, 0, 0 ) } ) ] },
        { geometric_error: 8, parts: [] },
    ] } );
    node.setCount( 4 );
    scene.addNode( node );
    nextFrame( scene, viewer );

    const turned = z => [ 0, 0, z, 0, Math.SQRT1_2, 0, Math.SQRT1_2, 1 ];
    node.setInstancePlacement( 0, turned( -100 ) );
    node.setInstancePlacements( 1, new Float32Array( [ ...turned( -2980 ), ...turned( -3000 ), ...turned( -6000 ) ] ) );
    nextFrame( scene, viewer );
    expect( levelsOf( node ) ).toEqual( [ 0, 1, 1, 2 ] );

    expect( node._pickInstance( [ 0.2, 0, -100 ] ) ).toBe( 0 );
    expect( node._pickInstance( [ 0.1, 0, -3000 ] ) ).toBe( 1 );
    expect( node._pickInstance( [ 0.1, 0, -3020 ] ) ).toBe( 2 );

    expect( () => node.setInstancePlacement( 0, [ 0, 0, 0, 0, 0, 0, 1 ] ) ).toThrow( "placement takes 8 components" );
    expect( () => node.setInstancePlacements( 0, new Float32Array( 12 ) ) ).toThrow( "multiple of 8" );
    expect( () => node.setInstancePlacements( 1, new Float32Array( 32 ) ) ).toThrow( "capacity" );
    expect( () => node.setInstancePlacement( 4, turned( 0 ) ) ).toThrow( "out of range" );
} );


test( "pick compares the distances to parts of different scales in metres of the node space", () => {
    const { scene, viewer } = createScene();
    const parts = [ boxPart( scene, { transform: translation( 0, 0, 0, 10 ) } ), boxPart( scene, { transform: translation( 100 ) } ) ];
    // glTF のメッシュと同じく境界箱を持たせ、箱で測る
    for ( const part of parts ) part.mesh.bounding_box = [ [ -0.5, -0.5, -0.5 ], [ 0.5, 0.5, 0.5 ] ];
    const node = new InstancedMeshNode( 2, { levels: [ { geometric_error: 0, parts } ] } );
    node.setInstanceTransform( 0, translation( 0, 0, -300 ) );
    node.setInstanceTransform( 1, translation( -80, 0, -300 ) );
    node.setCount( 2 );
    scene.addNode( node );
    nextFrame( scene, viewer );
    expect( levelsOf( node ) ).toEqual( [ 0, 0 ] );

    // x = 18 は 0 番の A から 13 m (A のメッシュ座標では 1.3)、1 番の B から 1.5 m
    expect( node._pickInstance( [ 18, 0, -300 ] ) ).toBe( 1 );
    expect( node._pickInstance( [ 9, 0, -300 ] ) ).toBe( 0 );
} );


test( "pick leaves out the instances that only cast shadows", () => {
    const { scene, viewer } = createScene();
    castShadows( viewer );
    // 0 番はカメラの後ろでカスケード 0 の中 (影だけ)、1 番は主カメラの中
    const node = lineNode( scene, [ 0 ], [ -10, 100 ] );
    scene.addNode( node );
    nextFrame( scene, viewer );
    expect( Array.from( node.getInstanceViewMasks( 0, new Uint8Array( 2 ) ) ) ).toEqual( [ 0b10, 0b01 ] );
    expect( node._pickInstance( [ 0, 0, 10 ] ) ).toBe( 1 );
} );


// --- 形の球とレベルの余白 ---------------------------------------------------

test( "shape_sphere encloses every level's parts moved by their transforms, without the margins, and is undefined without a sphere", () => {
    const { scene, viewer } = createScene();
    const node = new InstancedMeshNode( 1 );
    expect( node.shape_sphere ).toBeUndefined();

    // レベル 0 の (3, 0, 0) に置いた箱とレベル 1 の原点の箱を包む球: 中心 (1.5, 0, 0)、半径 1.5 + R
    node.addLevel( { geometric_error: 0, parts: [ boxPart( scene, { transform: translation( 3 ) } ) ] } );
    node.addLevel( { geometric_error: 1, parts: [ boxPart( scene ) ], bounds_margin: 4 } );
    node.setBoundsMargin( 2 );
    const sphere = node.shape_sphere;
    expect( Array.from( sphere.center ).map( v => +v.toFixed( 9 ) ) ).toEqual( [ 1.5, 0, 0 ] );
    expect( sphere.radius ).toBeCloseTo( 1.5 + R, 9 );
    // 呼び出しのたびに作らない。収集で求め直しても同じ値
    expect( node.shape_sphere ).toBe( sphere );
    const out = { center: GeoMath.createVector3(), radius: 0 };
    expect( node._shapeSphere( out ) ).toBe( true );
    expect( [ ...out.center, out.radius ] ).toEqual( [ ...sphere.center, sphere.radius ] );
    scene.addNode( node );
    nextFrame( scene, viewer );
    expect( [ ...node.shape_sphere.center, node.shape_sphere.radius ] ).toEqual( [ ...out.center, out.radius ] );

    // レベルを外すと求め直す
    node.removeLevel( 0 );
    expect( Array.from( node.shape_sphere.center ).map( v => +v.toFixed( 9 ) ) ).toEqual( [ 0, 0, 0 ] );
    expect( node.shape_sphere.radius ).toBeCloseTo( R, 9 );

    // 境界球の無いメッシュの部品があるか、部品が 1 つも無ければ undefined
    const no_sphere = boxPart( scene );
    no_sphere.mesh.bounding_sphere = undefined;
    node.addLevel( { geometric_error: 2, parts: [ no_sphere ] } );
    expect( node.shape_sphere ).toBeUndefined();
    expect( new InstancedMeshNode( 1, { levels: [ { geometric_error: 0, parts: [] } ] } ).shape_sphere ).toBeUndefined();
} );


test.each( [ "1", null ] )( "InstancedMeshNode.addLevel throws a TypeError on the level bounds_margin %s and adds no level", bounds_margin => {
    const { scene } = createScene();
    const node = new InstancedMeshNode( 1 );
    expect( () => node.addLevel( { geometric_error: 0, parts: [ boxPart( scene ) ], bounds_margin } ) ).toThrow( TypeError );
    expect( node.levels ).toEqual( [] );
} );


test.each( [ -1, NaN, Infinity ] )( "InstancedMeshNode.addLevel keeps the level bounds_margin %s as given and culls as if it were 0", margin => {
    const { scene, viewer } = createScene();
    const d = 200;
    const node = markerNode( scene, 1, margin );
    node.setInstanceTransform( 0, translation( edgeX( d, R + 1.5 ), 0, -d ) );
    scene.addNode( node );
    expect( Object.is( node.levels[1].bounds_margin, margin ) ).toBe( true );

    // 余白 0 の印と同じく、視錐台の外で描かれず、bounds にも余白が足されない
    nextFrame( scene, viewer );
    expect( levelsOf( node ) ).toEqual( [ -1 ] );
    expect( countsOf( node ) ).toEqual( [ 0, 0 ] );
    expect( node.bounds.radius ).toBeCloseTo( R, 9 );
} );


test( "levels fills bounds_margin with 0 when omitted", () => {
    const { scene } = createScene();
    const node = new InstancedMeshNode( 1 );
    node.addLevel( { geometric_error: 0, parts: [ boxPart( scene ) ] } );
    node.addLevel( { geometric_error: 1, parts: [], bounds_margin: 2.5 } );
    expect( node.levels.map( l => l.bounds_margin ) ).toEqual( [ 0, 2.5 ] );
} );


// レベル 0 (δ = 0) は胴体、レベル 1 (δ = 0.05) は遠方の印で、印のレベルだけが余白 3 m を持つ。(x, 0, −d) の球は右の平面の外へ
// (x − 0.6 d) / √1.36 だけ出る。外へ R + 1.5 出した球は、レベルの余白が無ければ視錐台の外、余白 3 m なら中
function markerNode( scene, count, marker_margin )
{
    const marker = { geometric_error: 0.05, parts: [ boxPart( scene ) ] };
    if ( marker_margin !== undefined ) marker.bounds_margin = marker_margin;
    const node = new InstancedMeshNode( count, { levels: [ { geometric_error: 0, parts: [ boxPart( scene ) ] }, marker ] } );
    node.setCount( count );
    return node;
}

const edgeX = ( d, out ) => 0.6 * d + Math.sqrt( 1.36 ) * out;


test( "an instance just outside the view is culled without the level margin and kept with it, and its screen error ignores the margin", () => {
    const { scene, viewer } = createScene();
    const d = 200;
    const x = edgeX( d, R + 1.5 );
    const with_margin = markerNode( scene, 1, 3 );
    const without = markerNode( scene, 1 );
    for ( const node of [ with_margin, without ] ) {
        node.setInstanceTransform( 0, translation( x, 0, -d ) );
        scene.addNode( node );
    }
    for ( let frame = 0; frame < 2; ++frame ) {
        nextFrame( scene, viewer );
        expect( levelsOf( with_margin ) ).toEqual( [ 1 ] );
        expect( countsOf( with_margin ) ).toEqual( [ 0, 1 ] );
        expect( levelsOf( without ) ).toEqual( [ -1 ] );
        expect( countsOf( without ) ).toEqual( [ 0, 0 ] );
    }
    // 画面誤差と bounds: 画面誤差は形の球の半径だけ、bounds は群の球に余白の最大を足したもの
    const distance = Math.hypot( x, d );
    expect( with_margin.getInstanceScreenErrors( 0, new Float32Array( 1 ) )[0] ).toBeCloseTo( R * 500 / ( distance - R ), 5 );
    expect( with_margin.bounds.radius ).toBeCloseTo( R + 3, 9 );
} );


test( "the cull test adds the largest level margin whatever the previous level, and the drawn views use the selected level's margin", () => {
    const { scene, viewer } = createScene();
    const node = markerNode( scene, 3, 3 );
    // 0 番は遠方の端 (印)、1 番は近く (胴体)、2 番は遠方の中央 (印)
    node.setInstanceTransform( 0, translation( edgeX( 200, R + 1.5 ), 0, -200 ) );
    node.setInstanceTransform( 1, translation( 0, 0, -5 ) );
    node.setInstanceTransform( 2, translation( 0, 0, -200 ) );
    scene.addNode( node );
    nextFrame( scene, viewer );
    expect( levelsOf( node ) ).toEqual( [ 1, 0, 1 ] );

    // 胴体だった 1 番を遠方の端へ: 余白の最大 (印の余白) で入るので印を選び直し、0 番と同じく描く
    // 印だった 2 番を近くの端へ: 余白の最大で入って胴体を選び、胴体の余白では外なので描かない
    node.setInstanceTransform( 1, translation( edgeX( 200, R + 1.5 ), 0, -200 ) );
    node.setInstanceTransform( 2, translation( edgeX( 5, R + 1.5 ), 0, -5 ) );
    nextFrame( scene, viewer );
    expect( levelsOf( node ) ).toEqual( [ 1, 1, -1 ] );
    expect( countsOf( node ) ).toEqual( [ 0, 2 ] );
    expect( Array.from( node._instance_buffer._selected.subarray( 0, 3 ) ) ).toEqual( [ 1, 1, 0 ] );
} );


test( "a vertex hook on a level with a margin keeps the node culled even when the node margin is 0", () => {
    const { scene, viewer } = createScene();
    const hook = new MaterialHook( { vertex_glsl: "void materialVertexMesh( inout VertexInputs v ) { v.position *= 2.0; }" } );
    const make = margin => {
        const marker = { geometric_error: 0.05, parts: [ boxPart( scene, { material_hook: hook } ) ] };
        if ( margin !== undefined ) marker.bounds_margin = margin;
        const node = new InstancedMeshNode( 1, { levels: [ { geometric_error: 0, parts: [ boxPart( scene ) ] }, marker ] } );
        node.setInstanceTransform( 0, translation( 0, 0, -200 ) );
        node.setCount( 1 );
        scene.addNode( node );
        return node;
    };
    const bounded = make( 1 );
    const unbounded = make();
    nextFrame( scene, viewer );
    expect( bounded.bounds.radius ).toBeCloseTo( R + 1, 9 );
    // 余白の無い頂点フックがあるとカリングの球を持たない
    expect( unbounded.bounds ).toBeUndefined();
} );



// --- レベルの切り替えのフェード -------------------------------------------------------

test( "a switched instance is drawn by the previous level's fade-reading parts for lod_fade_frames frames and counted in the statistics", () => {
    const { scene, viewer } = createScene();
    scene.setLodFadeFrames( 3 );
    const fade = MaterialHook.lodFade();
    // レベル 1 (δ = 0.02) は D ≥ 10。レベル 0 の部品 plain は fade を読まない
    const node = new InstancedMeshNode( 1, { levels: [
        { geometric_error: 0, parts: [ boxPart( scene, { material_hook: fade } ), boxPart( scene ) ] },
        { geometric_error: 0.02, parts: [ boxPart( scene, { material_hook: fade } ) ] },
    ] } );
    node.setInstanceTransform( 0, translation( 0, 0, -5 ) );
    node.setCount( 1 );
    scene.addNode( node );
    const parts = () => scene.node_renderables.filter( r => r.node === node )
        .map( r => [ r.instance_bucket, r.hook === fade, r.instance_count, r.instance_fade_count, r.view_mask & 1 ] );
    const triangles = () => scene.getLodStatistics( { triangles: 0, tolerance: 0 } ).triangles;
    const box = scene.createBoxMesh().triangle_count;

    nextFrame( scene, viewer );
    expect( levelsOf( node ) ).toEqual( [ 0 ] );
    expect( parts() ).toEqual( [ [ 0, true, 1, 0, 1 ], [ 0, false, 1, 0, 1 ] ] );

    // カメラを +z へ 15 m 下げるとレベル 1
    viewer.camera.view_to_gocs[14] = 15;
    for ( let k = 1; k <= 3; ++k ) {
        nextFrame( scene, viewer );
        expect( levelsOf( node ) ).toEqual( [ 1 ] );
        // fade を読まない部品 plain は何も描かないので Renderable を出さない
        expect( parts() ).toEqual( [ [ 0, true, 0, 1, 1 ], [ 1, true, 1, 0, 1 ] ] );
        expect( triangles() ).toBe( 2 * box );
    }
    nextFrame( scene, viewer );
    expect( parts() ).toEqual( [ [ 1, true, 1, 0, 1 ] ] );
    expect( triangles() ).toBe( box );

    // fade を読む部品が無いノードは切り替える前のレベルを描かない
    const still = lineNode( scene, [ 0, 0.02 ], [ 5 ] );
    scene.addNode( still );
    viewer.camera.view_to_gocs[14] = 0;
    nextFrame( scene, viewer );
    viewer.camera.view_to_gocs[14] = 15;
    nextFrame( scene, viewer );
    expect( still._instance_buffer.bucketFadeCount( 0 ) ).toBe( 0 );
    expect( node._instance_buffer.bucketFadeCount( 0 ) ).toBe( 1 );
} );
