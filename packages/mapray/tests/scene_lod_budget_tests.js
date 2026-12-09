// Scene.setLodBudget (主描画の三角形数の予算) と Scene.getLodStatistics のユニットテスト。
//
// 予算に収まる最も小さい許容値 τ' = 2^(k / 4) (k = 0〜64) を求め、LodNode・インスタンス・単独のメッシュに 1 つの τ' を当てることを、
// 仕様の規則 (レベル i は δ_i · K / D ≤ τ' を満たす最も粗いレベル。単独のメッシュは投影半径 ≤ τ' で主描画から落ちる) から求めた期待値で固定する。
//
// 主カメラは原点で −z を見る実 Camera (600 × 800 画素、対角線画角 90 度で焦点距離 K = 500、近面 1 m)。
// メッシュは 1 辺 size m の立方体の 8 頂点 (境界球の半径 size · √3 / 2) に、三角形の数だけのインデックスを持つ。
import { createGLStub, StubTexture, StubRenderbuffer, StubFramebuffer } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub } from "./mocks/glenv-stub.js";

global.WebGLTexture      = StubTexture;
global.WebGLRenderbuffer = StubRenderbuffer;
global.WebGLFramebuffer  = StubFramebuffer;

import GeoMath from "../dist/es/GeoMath";
import Camera from "../dist/es/Camera";
import Scene from "../dist/es/Scene";
import MeshNode from "../dist/es/MeshNode";
import LodNode from "../dist/es/LodNode";
import InstancedMeshNode from "../dist/es/InstancedMeshNode";
import PbrMaterial from "../dist/es/PbrMaterial";
import LodHistogram from "../dist/es/LodHistogram";


// --- ヘルパー ---------------------------------------------------------

const K = 500;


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
    };
    const scene = new Scene( viewer, createGLEnvStub( stub ) );
    return { scene, viewer };
}


function createStage( viewer, target = "SCENE" )
{
    return { viewer, getRenderTarget: () => target, getVolumePlanes: () => [], onPushPrimitive() {} };
}


function nextFrame( scene, viewer, target = "SCENE" )
{
    ++viewer.frame_number;
    scene.updateNodeFrame( createStage( viewer, target ) );
}


/** カメラを (0, 0, z) に置き、−z を見る */
function cameraAt( viewer, z )
{
    GeoMath.setIdentity( viewer.camera.view_to_gocs );
    viewer.camera.view_to_gocs[14] = z;
}


function translation( x, y = 0, z = 0 )
{
    const m = GeoMath.setIdentity( GeoMath.createMatrix() );
    m[12] = x; m[13] = y; m[14] = z;
    return m;
}


/** 1 辺 size m の立方体の 8 頂点と、三角形 triangles 個分のインデックスのメッシュ */
function meshWith( scene, triangles, size = 1 )
{
    const h = size / 2;
    const vertices = [];
    for ( const x of [ -h, h ] ) for ( const y of [ -h, h ] ) for ( const z of [ -h, h ] ) vertices.push( x, y, z );
    const indices = [];
    for ( let i = 0; i < triangles; ++i ) indices.push( i % 8, ( i + 1 ) % 8, ( i + 2 ) % 8 );
    return scene.createMesh( { vtype: "P", vertices, indices } );
}


function statistics( scene )
{
    return scene.getLodStatistics( { triangles: NaN, tolerance: NaN } );
}


/** 仕様の規則で選ぶレベル (errors は昇順): δ_i · K / D ≤ tau を満たす最も粗いレベル */
function plainLevel( errors, D, tau )
{
    let level = 0;
    errors.forEach( ( e, i ) => { if ( e * K / D <= tau ) level = i; } );
    return level;
}


/** 予算を求めた収集の表で、選んだ τ' の三角形数 (予算の見積り) */
function predicted( scene )
{
    return scene._lod_histogram.trianglesAt( scene._lod_effective_index );
}


/** 決定的な [0, 1) の擬似乱数 (xorshift32) */
function random( seed )
{
    let state = seed >>> 0;
    return () => {
        state ^= state << 13; state >>>= 0;
        state ^= state >>> 17;
        state ^= state << 5;  state >>>= 0;
        return state / 4294967296;
    };
}


/** total( tau ) が budget 以下になる最も小さい τ' = 2^(k / 4) (k = 0〜64) */
function expectedTolerance( total, budget )
{
    for ( let k = 0; k <= 64; ++k ) {
        if ( total( 2 ** ( k / 4 ) ) <= budget ) return 2 ** ( k / 4 );
    }
    return Infinity;
}


// インスタンスのレベル: δ = 0 / 1 / 4 の 1 m の立方体で、三角形 100 / 40 / 10
const INSTANCE_ERRORS = [ 0, 1, 4 ];
const INSTANCE_COSTS  = [ 100, 40, 10 ];
const R1 = Math.sqrt( 3 ) / 2;

// (0, 0, −d) の 100 インスタンス、d = 50 + 10 i
const INSTANCE_DS = Array.from( { length: 100 }, ( _, i ) => 50 + 10 * i );


function instancedRow( scene, ds = INSTANCE_DS )
{
    const node = new InstancedMeshNode( ds.length, {
        levels: INSTANCE_ERRORS.map( ( geometric_error, i ) => ( {
            geometric_error, parts: [ { mesh: meshWith( scene, INSTANCE_COSTS[i] ), material: new PbrMaterial() } ],
        } ) ),
    } );
    ds.forEach( ( d, i ) => node.setInstanceTransform( i, translation( 0, 0, -d ) ) );
    node.setCount( ds.length );
    return node;
}


function instanceLevels( node )
{
    return Array.from( node.getInstanceLevels( 0, new Int8Array( node.count ) ) );
}


/** カメラ z = camera_z のときの、インスタンスの仕様のレベル */
function expectedInstanceLevels( tau, camera_z = 0, ds = INSTANCE_DS )
{
    return ds.map( d => plainLevel( INSTANCE_ERRORS, camera_z + d - R1, tau ) );
}


function instanceTotal( tau, camera_z = 0, ds = INSTANCE_DS )
{
    return expectedInstanceLevels( tau, camera_z, ds ).reduce( ( sum, l ) => sum + INSTANCE_COSTS[l], 0 );
}


// LodNode のレベル: δ = 0 / 1 / 4 の 20 m の立方体で、三角形 1000 / 300 / 100
const LOD_ERRORS = [ 0, 1, 4 ];
const LOD_COSTS  = [ 1000, 300, 100 ];
const R20 = 10 * Math.sqrt( 3 );


/** (0, 0, −( D + 半径 )) に中心を置いた LodNode。カメラが原点なら境界球の面まで D */
function lodNodeAt( scene, D )
{
    const lod = new LodNode();
    LOD_ERRORS.forEach( ( e, i ) => {
        const node = new MeshNode( meshWith( scene, LOD_COSTS[i], 20 ), new PbrMaterial() );
        node.setLocalMatrix( translation( 0, 0, -( D + R20 ) ) );
        lod.addLevel( node, e );
    } );
    return lod;
}


// --- 三角形数 -------------------------------------------------------------

test( "the statistics count the triangles of the main-view renderables, by draw mode", () => {
    const { scene, viewer } = createScene();
    const at = ( mesh, z ) => {
        const node = new MeshNode( mesh, new PbrMaterial() );
        node.setLocalMatrix( translation( 0, 0, z ) );
        scene.addNode( node );
    };
    expect( statistics( scene ) ).toEqual( { triangles: 0, tolerance: 1 } );

    at( meshWith( scene, 7, 20 ), -100 );
    at( scene.createBoxMesh( { width: 20, height: 20, depth: 20 } ), -100 );
    // インデックスの無い三角形は頂点 9 個で 3 つ。線とカメラの後ろのメッシュは数えない
    const corners = [];
    for ( const x of [ -10, 10 ] ) for ( const y of [ -10, 10 ] ) for ( const z of [ -10, 10 ] ) corners.push( x, y, z );
    at( scene.createMesh( { vtype: "P", vertices: [ ...corners, 0, 0, 0 ] } ), -100 );
    at( scene.createMesh( { vtype: "P", ptype: "lines", vertices: [ 0, 0, 0, 10, 0, 0, 0, 10, 0, 10, 10, 0 ] } ), -100 );
    at( meshWith( scene, 1000, 20 ), 100 );
    nextFrame( scene, viewer );
    expect( statistics( scene ) ).toEqual( { triangles: 7 + 12 + 3, tolerance: 1 } );
} );


test( "a LodNode reports the triangles of its selected level", () => {
    const { scene, viewer } = createScene();
    scene.addNode( lodNodeAt( scene, 0 ) );
    // 面まで D: レベル 1 は D ≥ 500、レベル 2 は D ≥ 2000
    for ( const [ D, triangles ] of [ [ 400, 1000 ], [ 1000, 300 ], [ 3000, 100 ] ] ) {
        cameraAt( viewer, D );
        nextFrame( scene, viewer );
        expect( statistics( scene ) ).toEqual( { triangles, tolerance: 1 } );
    }
} );


test( "an instanced node reports the parts' triangles times the instances in the main view only", () => {
    const { scene, viewer } = createScene();
    const parts = [ { mesh: meshWith( scene, 100 ), material: new PbrMaterial() }, { mesh: meshWith( scene, 20 ), material: new PbrMaterial() } ];
    const node = new InstancedMeshNode( 4, { levels: [ { geometric_error: 0, parts } ] } );
    [ -10, -20, -30, 40 ].forEach( ( z, i ) => node.setInstanceTransform( i, translation( 0, 0, z ) ) );
    node.setCount( 4 );
    scene.addNode( node );
    nextFrame( scene, viewer );
    expect( statistics( scene ).triangles ).toBe( 3 * 120 );
} );


// --- 予算 -----------------------------------------------------------------

test( "a binding budget raises the tolerance to the smallest step that fits, coarsening the farthest instances first", () => {
    const { scene, viewer } = createScene();
    const node = instancedRow( scene );
    scene.addNode( node );
    scene.setLodBudget( { triangles: 5000 } );
    nextFrame( scene, viewer );

    const tau = expectedTolerance( t => instanceTotal( t ), 5000 );
    expect( instanceTotal( 1 ) ).toBeGreaterThan( 5000 );
    expect( tau ).toBeGreaterThan( 1 );
    const stats = statistics( scene );
    expect( stats.tolerance ).toBeCloseTo( tau, 12 );
    expect( stats.triangles ).toBe( instanceTotal( tau ) );
    expect( stats.triangles ).toBeLessThanOrEqual( 5000 );

    const levels = instanceLevels( node );
    expect( levels ).toEqual( expectedInstanceLevels( tau ) );
    expect( levels ).toEqual( [ ...levels ].sort( ( a, b ) => a - b ) );
    expect( levels ).not.toEqual( expectedInstanceLevels( 1 ) );

    const settled = [];
    for ( let f = 0; f < 4; ++f ) {
        nextFrame( scene, viewer );
        settled.push( statistics( scene ) );
        expect( statistics( scene ).triangles ).toBeLessThanOrEqual( 5000 );
    }
    expect( settled[3] ).toEqual( settled[2] );
} );


test( "a budget that is not binding, or no budget, leaves the selection at the base tolerance", () => {
    const run = ( budget ) => {
        const { scene, viewer } = createScene();
        const node = instancedRow( scene );
        scene.addNode( node );
        scene.addNode( lodNodeAt( scene, 1000 ) );
        scene.setLodFactor( 1.5 );
        if ( budget !== undefined ) scene.setLodBudget( { triangles: budget } );
        nextFrame( scene, viewer );
        return { levels: instanceLevels( node ), stats: statistics( scene ) };
    };
    const none = run( undefined );
    expect( none.levels ).toEqual( expectedInstanceLevels( 1.5 ) );
    expect( none.stats ).toEqual( { triangles: instanceTotal( 1.5 ) + 300, tolerance: 1.5 } );
    expect( run( 1e9 ) ).toEqual( none );
    expect( run( none.stats.triangles ) ).toEqual( none );
} );


test( "a LodNode alone moves to the coarser level at the first step above its screen error", () => {
    const { scene, viewer } = createScene();
    const lod = lodNodeAt( scene, 400 );
    scene.addNode( lod );
    scene.setLodBudget( { triangles: 500 } );
    nextFrame( scene, viewer );
    // ρ_1 = 500 / 400 = 1.25 px: 2^(1/4) ≈ 1.19 では足りず、2^(2/4) ≈ 1.41 でレベル 1 (300)
    expect( lod.current_level ).toBe( 1 );
    const stats = statistics( scene );
    expect( stats.tolerance ).toBeCloseTo( Math.SQRT2, 12 );
    expect( stats.triangles ).toBe( 300 );
} );


test( "LodNodes and instances share one tolerance", () => {
    const { scene, viewer } = createScene();
    const node = instancedRow( scene );
    const lods = [ 300, 450, 700 ].map( D => lodNodeAt( scene, D ) );
    scene.addNode( node );
    lods.forEach( lod => scene.addNode( lod ) );
    const lodTotal = tau => [ 300, 450, 700 ].reduce( ( sum, D ) => sum + LOD_COSTS[plainLevel( LOD_ERRORS, D, tau )], 0 );
    const total = tau => instanceTotal( tau ) + lodTotal( tau );
    const budget = 7000;
    scene.setLodBudget( { triangles: budget } );
    nextFrame( scene, viewer );

    const tau = expectedTolerance( total, budget );
    expect( [ total( 1 ) > budget, tau > 1, tau < Infinity ] ).toEqual( [ true, true, true ] );
    // 1 つの τ' が LodNode とインスタンスの両方で、仕様のレベルを与える
    expect( lods.map( lod => lod.current_level ) ).toEqual( [ 300, 450, 700 ].map( D => plainLevel( LOD_ERRORS, D, tau ) ) );
    expect( instanceLevels( node ) ).toEqual( expectedInstanceLevels( tau ) );
    const stats = statistics( scene );
    expect( stats.tolerance ).toBeCloseTo( tau, 12 );
    expect( stats.triangles ).toBe( total( tau ) );

    // 止まったカメラで τ' が落ち着けば、前の τ' で選んだ 1 回の収集で済む (選び直さない)
    for ( let f = 0; f < 3; ++f ) nextFrame( scene, viewer );
    const serial = scene.collect_serial;
    nextFrame( scene, viewer );
    expect( scene.collect_serial ).toBe( serial + 1 );
    expect( statistics( scene ).triangles ).toBeLessThanOrEqual( budget );
} );


test( "an instance on an empty level still counts the triangles it would draw at a lower tolerance", () => {
    const { scene, viewer } = createScene();
    // δ = 0 の 100 三角形と、δ = 1 の部品の無いレベル。予算は前の τ' で部品の無いレベルを選んだインスタンスも数えて守る
    const node = new InstancedMeshNode( INSTANCE_DS.length, { levels: [
        { geometric_error: 0, parts: [ { mesh: meshWith( scene, 100 ), material: new PbrMaterial() } ] },
        { geometric_error: 1, parts: [] },
    ] } );
    INSTANCE_DS.forEach( ( d, i ) => node.setInstanceTransform( i, translation( 0, 0, -d ) ) );
    node.setCount( INSTANCE_DS.length );
    scene.addNode( node );
    scene.setLodBudget( { triangles: 3000 } );
    for ( const z of [ 0, -30, -60, -90, -120 ] ) {
        cameraAt( viewer, z );
        nextFrame( scene, viewer );
        expect( statistics( scene ).triangles ).toBeLessThanOrEqual( 3000 );
    }
} );


test( "single meshes leave the main view smallest-on-screen first when the budget binds", () => {
    const { scene, viewer } = createScene();
    // 1 m の立方体 (三角形 1000) を z = −10 … −100 に 10 個。投影半径 ρ = R1 · K / ( d − R1 )
    const ds = Array.from( { length: 10 }, ( _, i ) => 10 * ( i + 1 ) );
    const nodes = ds.map( d => {
        const node = new MeshNode( meshWith( scene, 1000 ), new PbrMaterial() );
        node.setLocalMatrix( translation( 0, 0, -d ) );
        scene.addNode( node );
        return node;
    } );
    const drawn = tau => ds.filter( d => R1 * K / ( d - R1 ) > tau );
    scene.setLodBudget( { triangles: 4500 } );
    nextFrame( scene, viewer );

    const tau = expectedTolerance( t => 1000 * drawn( t ).length, 4500 );
    expect( drawn( tau ).length ).toBe( 4 );
    const stats = statistics( scene );
    expect( stats.tolerance ).toBeCloseTo( tau, 12 );
    expect( stats.triangles ).toBe( 4000 );
    expect( nodes.map( n => n.view_mask & 1 ) ).toEqual( ds.map( d => drawn( tau ).includes( d ) ? 1 : 0 ) );
} );


test( "a budget that even the coarsest levels exceed gives an infinite tolerance: coarsest levels, and only the single meshes around the camera", () => {
    const { scene, viewer } = createScene();
    const node = instancedRow( scene );
    scene.addNode( node );
    const lod = lodNodeAt( scene, 400 );
    scene.addNode( lod );
    const around = new MeshNode( meshWith( scene, 50, 20 ), new PbrMaterial() );
    scene.addNode( around );
    // 投影半径 ≈ 100 px の単独のメッシュも落ちる
    const large = new MeshNode( meshWith( scene, 70, 20 ), new PbrMaterial() );
    large.setLocalMatrix( translation( 0, 0, -100 ) );
    scene.addNode( large );
    scene.setLodBudget( { triangles: 1 } );
    nextFrame( scene, viewer );
    expect( instanceLevels( node ) ).toEqual( INSTANCE_DS.map( () => 2 ) );
    expect( lod.current_level ).toBe( 2 );
    expect( statistics( scene ) ).toEqual( { triangles: 100 * 10 + 100 + 50, tolerance: Infinity } );
    expect( [ around.view_mask & 1, lod.levels[2].node.view_mask & 1, large.view_mask ] ).toEqual( [ 1, 1, 0 ] );
    expect( large.screen_error ).toBeGreaterThan( 50 );
} );


test( "a single mesh outside the main view does not count toward the budget", () => {
    const run = ( z ) => {
        const { scene, viewer } = createScene();
        scene.addNode( instancedRow( scene ) );
        const big = new MeshNode( meshWith( scene, 100000, 20 ), new PbrMaterial() );
        big.setLocalMatrix( translation( 0, 0, z ) );
        scene.addNode( big );
        scene.setLodBudget( { triangles: 9000 } );
        nextFrame( scene, viewer );
        return { stats: statistics( scene ), main: big.view_mask & 1 };
    };
    // カメラの後ろなら予算は効かない。前なら τ' を上げてそのメッシュを落とす
    expect( instanceTotal( 1 ) ).toBeLessThanOrEqual( 9000 );
    expect( run( 100 ) ).toEqual( { stats: { triangles: instanceTotal( 1 ), tolerance: 1 }, main: 0 } );
    const front = run( -100 );
    expect( front.stats.tolerance ).toBeGreaterThan( 1 );
    expect( front.main ).toBe( 0 );
} );


test( "the tolerance comes down when the count at the previous tolerance falls below 90% of the budget", () => {
    const { scene, viewer } = createScene();
    const node = instancedRow( scene );
    node.setHysteresis( 0 );
    scene.addNode( node );
    const budget = 5000;
    scene.setLodBudget( { triangles: budget } );
    nextFrame( scene, viewer );
    const near = statistics( scene ).tolerance;
    expect( near ).toBeCloseTo( expectedTolerance( t => instanceTotal( t ), budget ), 12 );

    // 離れると前の τ' の三角形数は予算の 0.9 倍を下回り、収まる最も小さい τ' へ下げる
    const z = 300;
    expect( instanceTotal( near, z ) ).toBeLessThan( 0.9 * budget );
    const far = expectedTolerance( t => instanceTotal( t, z ), budget );
    expect( far ).toBeLessThan( near );
    cameraAt( viewer, z );
    nextFrame( scene, viewer );
    expect( statistics( scene ) ).toEqual( { triangles: instanceTotal( far, z ), tolerance: far } );
} );


test( "the tolerance holds while the camera oscillates near the budget edge", () => {
    const { scene, viewer } = createScene();
    const node = instancedRow( scene );
    scene.addNode( node );
    const budget = 4800;
    scene.setLodBudget( { triangles: budget } );
    nextFrame( scene, viewer );
    const tau = expectedTolerance( t => instanceTotal( t ), budget );
    expect( statistics( scene ).tolerance ).toBeCloseTo( tau, 12 );
    // τ' の三角形数は予算の 0.9 倍以上で、1 つ下のレベル τ' / 2^(1/4) では予算を超える
    expect( instanceTotal( tau ) ).toBeGreaterThanOrEqual( 0.9 * budget );
    expect( instanceTotal( tau / 2 ** 0.25 ) ).toBeGreaterThan( budget );

    for ( const z of [ 3, -3, 3, -3, 0, 3, -3 ] ) {
        cameraAt( viewer, z );
        nextFrame( scene, viewer );
        const stats = statistics( scene );
        expect( stats.tolerance ).toBeCloseTo( tau, 12 );
        expect( stats.triangles ).toBeLessThanOrEqual( budget );
    }
} );


test( "the instance levels re-selected with the raised tolerance keep the same hysteresis basis, so the budget holds", () => {
    const { scene, viewer } = createScene();
    const node = instancedRow( scene );
    scene.addNode( node );
    const lods = [ 300, 450, 700 ].map( D => lodNodeAt( scene, D ) );
    lods.forEach( lod => scene.addNode( lod ) );
    nextFrame( scene, viewer );
    // 予算なしで細かいレベルを選んだ後に予算を掛け、カメラを寄せたり離したりする
    scene.setLodBudget( { triangles: 6000 } );
    for ( const z of [ 0, -40, 40, -80, 80, -20, 0 ] ) {
        cameraAt( viewer, z );
        nextFrame( scene, viewer );
        expect( statistics( scene ).triangles ).toBeLessThanOrEqual( 6000 );
    }
} );


test( "the tolerance accounts for the level hysteresis, which holds the previous finer levels until the error is half the tolerance", () => {
    const { scene, viewer } = createScene();
    const node = instancedRow( scene );
    node.setHysteresis( 2 );
    scene.addNode( node );
    nextFrame( scene, viewer );
    const previous = expectedInstanceLevels( 1 );
    expect( instanceLevels( node ) ).toEqual( previous );

    // 直前のレベル P は ρ_P ≤ 1 ≤ τ' · (1 + 2 / 2) なので選び直さず、τ' では ρ ≤ τ' / (1 + 2 / 2) = τ' / 2 の最も粗いレベルが P より粗いときだけ移る
    const total = tau => INSTANCE_DS.reduce( ( sum, d, i ) =>
        sum + INSTANCE_COSTS[Math.max( previous[i], plainLevel( INSTANCE_ERRORS, d - R1, tau / 2 ) )], 0 );
    scene.setLodBudget( { triangles: 5000 } );
    nextFrame( scene, viewer );
    const tau = expectedTolerance( total, 5000 );
    expect( expectedTolerance( t => instanceTotal( t ), 5000 ) ).toBeLessThan( tau );
    const stats = statistics( scene );
    expect( stats.tolerance ).toBeCloseTo( tau, 12 );
    expect( stats.triangles ).toBe( total( tau ) );
    expect( stats.triangles ).toBeLessThanOrEqual( 5000 );
} );


// --- 入れ子 ---------------------------------------------------------------

test( "an instanced node inside a LodNode level counts in that level as its level with the most triangles times its count, so the choice settles", () => {
    const { scene, viewer } = createScene();
    const lod = new LodNode();
    const inner = new InstancedMeshNode( 50, { levels: [ { geometric_error: 0, parts: [ { mesh: meshWith( scene, 200 ), material: new PbrMaterial() } ] } ] } );
    for ( let i = 0; i < 50; ++i ) inner.setInstanceTransform( i, translation( ( i % 10 ) - 5, Math.floor( i / 10 ) - 2, -300 ) );
    inner.setCount( 50 );
    const coarse = new MeshNode( meshWith( scene, 100, 10 ), new PbrMaterial() );
    coarse.setLocalMatrix( translation( 0, 0, -300 ) );
    lod.addLevel( inner, 0 );
    lod.addLevel( coarse, 1 );
    scene.addNode( lod );
    // レベル 0 は 50 × 200 = 10000 で予算を超えるので、レベル 1 に落ち着く
    scene.setLodBudget( { triangles: 5000 } );
    const frames = [];
    for ( let f = 0; f < 6; ++f ) {
        const serial = scene.collect_serial;
        nextFrame( scene, viewer );
        frames.push( { level: lod.current_level, ...statistics( scene ), collections: scene.collect_serial - serial } );
    }
    expect( frames.map( f => [ f.level, f.triangles ] ) ).toEqual( frames.map( () => [ 1, 100 ] ) );
    expect( frames.slice( 2 ).map( f => f.collections ) ).toEqual( [ 1, 1, 1, 1 ] );
    expect( frames.slice( 2 ).map( f => f.tolerance ) ).toEqual( frames.slice( 2 ).map( () => frames[2].tolerance ) );

    // 予算がレベル 0 を許せばレベル 0 に落ち着き、見積りはレベル 0 の分だけ (中のノードが自分でも数えると予算を超えてレベルが行き来する)
    scene.setLodBudget( { triangles: 12000 } );
    for ( let f = 0; f < 2; ++f ) nextFrame( scene, viewer );
    for ( let f = 0; f < 3; ++f ) {
        const serial = scene.collect_serial;
        nextFrame( scene, viewer );
        expect( [ lod.current_level, statistics( scene ).triangles, predicted( scene ), scene.collect_serial - serial ] ).toEqual( [ 0, 10000, 10000, 1 ] );
    }
} );


test( "a nested LodNode counts in the outer level together with its children that are not levels", () => {
    const { scene, viewer } = createScene();
    const at = ( triangles ) => {
        const node = new MeshNode( meshWith( scene, triangles, 10 ), new PbrMaterial() );
        node.setLocalMatrix( translation( 0, 0, -300 ) );
        return node;
    };
    const outer = new LodNode();
    const inner = new LodNode();
    inner.addLevel( at( 10 ), 0 );
    inner.addLevel( at( 5 ), 100 );
    inner.addChild( at( 4000 ) );
    outer.addLevel( inner, 0 );
    outer.addLevel( at( 100 ), 1 );
    scene.addNode( outer );
    // 外のレベル 0 は 10 + 4000 で予算を超える
    scene.setLodBudget( { triangles: 2000 } );
    for ( let f = 0; f < 3; ++f ) {
        nextFrame( scene, viewer );
        expect( outer.current_level ).toBe( 1 );
        expect( statistics( scene ).triangles ).toBe( 100 );
        expect( predicted( scene ) ).toBeGreaterThanOrEqual( 100 );
    }
    // 予算がレベル 0 を許せばレベル 0 を描き、見積りは中の LodNode の最も三角形の多いレベル (10) とレベルでない子で数える
    scene.setLodBudget( { triangles: 4010 } );
    nextFrame( scene, viewer );
    expect( [ outer.current_level, inner.current_level, statistics( scene ).triangles, predicted( scene ) ] ).toEqual( [ 0, 0, 4010, 4010 ] );
} );


test( "a nested LodNode counts in the outer level as its level with the most triangles, even when that is not its finest", () => {
    const { scene, viewer } = createScene();
    const at = ( triangles ) => {
        const node = new MeshNode( meshWith( scene, triangles, 10 ), new PbrMaterial() );
        node.setLocalMatrix( translation( 0, 0, -300 ) );
        return node;
    };
    const outer = new LodNode();
    const inner = new LodNode();
    inner.addLevel( at( 10 ), 0 );
    inner.addLevel( at( 3000 ), 0.1 );
    outer.addLevel( inner, 0 );
    outer.addLevel( at( 100 ), 1 );
    scene.addNode( outer );
    scene.setLodBudget( { triangles: 2000 } );
    nextFrame( scene, viewer );
    expect( [ outer.current_level, statistics( scene ).triangles ] ).toEqual( [ 1, 100 ] );
    scene.setLodBudget( { triangles: 3000 } );
    nextFrame( scene, viewer );
    expect( [ outer.current_level, inner.current_level, statistics( scene ).triangles ] ).toEqual( [ 0, 1, 3000 ] );
} );


test( "random trees with nested LodNodes and instanced nodes never draw more than the estimate, and stay within the budget", () => {
    const rnd = random( 314159 );
    const position = () => translation( ( rnd() - 0.5 ) * 300, ( rnd() - 0.5 ) * 300, -( 50 + rnd() * 1500 ) );
    const mesh = ( scene, at, size ) => {
        const node = new MeshNode( meshWith( scene, 10 + Math.floor( rnd() * 400 ), size ), new PbrMaterial() );
        node.setLocalMatrix( at );
        return node;
    };
    const instanced = ( scene, at ) => {
        const n = 5 + Math.floor( rnd() * 20 );
        const errors = [ 0, 0.3 + rnd(), 3 + 3 * rnd() ];
        const node = new InstancedMeshNode( n, { levels: errors.map( ( geometric_error, i ) => ( {
            geometric_error, parts: ( i === 2 && rnd() < 0.3 ) ? [] : [ { mesh: meshWith( scene, [ 200, 50, 8 ][i], 1 + 3 * rnd() ), material: new PbrMaterial() } ],
        } ) ) } );
        node.setHysteresis( rnd() < 0.5 ? 0.1 : 0.5 );
        for ( let i = 0; i < n; ++i ) {
            const m = translation( at[12] + ( rnd() - 0.5 ) * 40, at[13] + ( rnd() - 0.5 ) * 40, at[14] + ( rnd() - 0.5 ) * 40 );
            node.setInstanceTransform( i, m );
        }
        node.setCount( n );
        return node;
    };
    const lodNode = ( scene, at, depth ) => {
        const lod = new LodNode();
        lod.setHysteresis( rnd() < 0.5 ? 0.1 : 0.8 );
        const n = 2 + Math.floor( rnd() * 3 );
        for ( let i = 0; i < n; ++i ) {
            const kind = rnd();
            const level = ( kind < 0.2 && depth === 0 ) ? lodNode( scene, at, 1 ) : ( kind < 0.4 ) ? instanced( scene, at ) : mesh( scene, at, 5 + 30 * rnd() );
            lod.addLevel( level, i === 0 ? 0 : 0.3 + 6 * rnd() );
        }
        if ( rnd() < 0.5 ) lod.addChild( mesh( scene, at, 1 + 10 * rnd() ) );
        return lod;
    };

    let frames = 0, raised = 0;
    for ( let trial = 0; trial < 10; ++trial ) {
        const { scene, viewer } = createScene();
        for ( let j = 0; j < 12; ++j ) scene.addNode( lodNode( scene, position(), 0 ) );
        for ( let j = 0; j < 3; ++j ) scene.addNode( instanced( scene, position() ) );
        for ( let j = 0; j < 10; ++j ) scene.addNode( mesh( scene, position(), 0.5 + 5 * rnd() ) );
        // 予算は、最初のカメラの許容値ごとの見積りの最小と最大の間に置く
        scene.setLodBudget( { triangles: 1e9 } );
        nextFrame( scene, viewer );
        const estimates = Array.from( { length: LodHistogram.BUCKETS + 2 }, ( _, i ) => scene._lod_histogram.trianglesAt( i - 1 ) );
        const lowest = Math.min( ...estimates );
        const highest = Math.max( ...estimates );
        expect( lowest ).toBeLessThan( highest );
        const budget = Math.floor( lowest + ( 0.1 + 0.8 * rnd() ) * ( highest - lowest ) );
        scene.setLodBudget( { triangles: budget } );
        let z = 0;
        for ( let f = 0; f < 30; ++f ) {
            z += ( rnd() - 0.5 ) * 200;
            cameraAt( viewer, z );
            nextFrame( scene, viewer );
            const stats = statistics( scene );
            expect( predicted( scene ) ).toBeGreaterThanOrEqual( stats.triangles );
            if ( stats.tolerance < Infinity ) {
                expect( stats.triangles ).toBeLessThanOrEqual( budget );
            }
            ++frames;
            if ( stats.tolerance > 1 && stats.tolerance < Infinity ) ++raised;
        }
    }
    // 予算が効いて τ' を有限の値へ上げたフレームが大半であること
    expect( frames ).toBe( 300 );
    expect( raised ).toBeGreaterThan( 0.6 * frames );
} );


// --- 止まったカメラ -------------------------------------------------------

test( "a static frame with a budget adds the instanced nodes' table from the last selection without walking the instances", () => {
    const { scene, viewer } = createScene();
    const node = instancedRow( scene );
    node.setHysteresis( 0 );
    scene.addNode( node );
    scene.setLodBudget( { triangles: 5000 } );
    for ( let f = 0; f < 4; ++f ) nextFrame( scene, viewer );
    const table = () => Array.from( { length: LodHistogram.BUCKETS + 2 }, ( _, i ) => scene._lod_histogram.trianglesAt( i - 1 ) );
    const spy = jest.spyOn( LodHistogram.prototype, "addLevelSteps" );
    try {
        // 予算の範囲で τ' を保つだけ動かすと、選び直してインスタンスを辿る
        cameraAt( viewer, 0.01 );
        let serial = scene.collect_serial;
        nextFrame( scene, viewer );
        expect( scene.collect_serial ).toBe( serial + 1 );
        expect( spy ).toHaveBeenCalledTimes( INSTANCE_DS.length );
        const walked = { table: table(), stats: statistics( scene ), levels: instanceLevels( node ) };

        spy.mockClear();
        serial = scene.collect_serial;
        nextFrame( scene, viewer );
        expect( scene.collect_serial ).toBe( serial + 1 );
        expect( spy ).not.toHaveBeenCalled();
        expect( { table: table(), stats: statistics( scene ), levels: instanceLevels( node ) } ).toEqual( walked );
    }
    finally {
        spy.mockRestore();
    }
} );


test( "a lod_factor that lands on the previous raised tolerance makes the instanced nodes count again from the new base", () => {
    const table = ( scene ) => Array.from( { length: LodHistogram.BUCKETS + 2 }, ( _, i ) => scene._lod_histogram.trianglesAt( i - 1 ) );
    const setup = () => {
        const { scene, viewer } = createScene();
        const node = instancedRow( scene );
        node.setHysteresis( 0 );
        scene.addNode( node );
        scene.setLodBudget( { triangles: 5000 } );
        return { scene, viewer };
    };
    const a = setup();
    for ( let f = 0; f < 3; ++f ) nextFrame( a.scene, a.viewer );
    const raised = statistics( a.scene ).tolerance;
    expect( raised ).toBeGreaterThan( 1 );
    // 基準の許容値が前の τ' と同じ値になり、インスタンスの詰め直しの入力は変わらない
    a.scene.setLodFactor( raised );
    nextFrame( a.scene, a.viewer );

    const b = setup();
    b.scene.setLodFactor( raised );
    nextFrame( b.scene, b.viewer );
    expect( table( a.scene ) ).toEqual( table( b.scene ) );
    expect( statistics( a.scene ) ).toEqual( statistics( b.scene ) );
} );


// --- 同じフレームでのやり直し -------------------------------------------

test( "the main stage after a pick in the same frame uses the pick's tolerance without collecting again", () => {
    const { scene, viewer } = createScene();
    const node = instancedRow( scene );
    scene.addNode( node );
    scene.addNode( lodNodeAt( scene, 400 ) );
    scene.setLodBudget( { triangles: 5000 } );
    nextFrame( scene, viewer, "RID" );
    const pick = { stats: statistics( scene ), levels: instanceLevels( node ), serial: scene.collect_serial };
    expect( pick.stats.tolerance ).toBeGreaterThan( 1 );
    scene.updateNodeFrame( createStage( viewer ) );
    expect( { stats: statistics( scene ), levels: instanceLevels( node ), serial: scene.collect_serial } ).toEqual( pick );
} );


test( "changing the budget between the pick and the main stage of a frame selects again", () => {
    const { scene, viewer } = createScene();
    const node = instancedRow( scene );
    // レベルのヒステリシスが無ければ、ピックの選択によらず仕様のレベルになる
    node.setHysteresis( 0 );
    scene.addNode( node );
    scene.setLodBudget( { triangles: 5000 } );
    nextFrame( scene, viewer, "RID" );
    scene.setLodBudget( { triangles: 3000 } );
    scene.updateNodeFrame( createStage( viewer ) );
    const tau = expectedTolerance( t => instanceTotal( t ), 3000 );
    expect( statistics( scene ).tolerance ).toBeCloseTo( tau, 12 );
    expect( instanceLevels( node ) ).toEqual( expectedInstanceLevels( tau ) );
} );


// --- API ------------------------------------------------------------------

test( "setLodBudget throws a TypeError on a budget or triangles that is not a number, and lod_budget is a frozen copy", () => {
    const { scene } = createScene();
    expect( scene.lod_budget ).toBeUndefined();
    for ( const budget of [ { triangles: "5" }, { triangles: undefined }, {}, null, 5 ] ) {
        expect( () => scene.setLodBudget( budget ) ).toThrow( TypeError );
    }
    expect( scene.lod_budget ).toBeUndefined();

    const budget = { triangles: 1234 };
    scene.setLodBudget( budget );
    const kept = scene.lod_budget;
    expect( kept ).toEqual( { triangles: 1234 } );
    expect( kept ).not.toBe( budget );
    expect( Object.isFrozen( kept ) ).toBe( true );
    expect( scene.lod_budget ).toBe( kept );
    budget.triangles = 1;
    expect( scene.lod_budget.triangles ).toBe( 1234 );

    scene.setLodBudget( undefined );
    expect( scene.lod_budget ).toBeUndefined();
} );


test.each( [ 0, -1, NaN, Infinity ] )( "a budget of %s triangles is kept as given and selects the levels as without a budget", triangles => {
    const { scene, viewer } = createScene();
    const node = instancedRow( scene );
    node.setHysteresis( 0 );
    scene.addNode( node );
    scene.setLodBudget( { triangles: 5000 } );
    nextFrame( scene, viewer );
    expect( statistics( scene ).tolerance ).toBeGreaterThan( 1 );

    scene.setLodBudget( { triangles } );
    expect( scene.lod_budget ).toEqual( { triangles } );
    for ( let f = 0; f < 2; ++f ) nextFrame( scene, viewer );
    expect( statistics( scene ).tolerance ).toBe( 1 );
    expect( instanceLevels( node ) ).toEqual( expectedInstanceLevels( 1 ) );
} );


test( "setting the same budget again keeps the tolerance held from the previous collection", () => {
    const { scene, viewer } = createScene();
    scene.addNode( instancedRow( scene ) );
    scene.setLodBudget( { triangles: 5000 } );
    for ( let f = 0; f < 3; ++f ) nextFrame( scene, viewer );
    const kept = scene.lod_budget;
    const tolerance = statistics( scene ).tolerance;
    for ( let f = 0; f < 3; ++f ) {
        scene.setLodBudget( { triangles: 5000 } );
        expect( scene.lod_budget ).toBe( kept );
        const serial = scene.collect_serial;
        nextFrame( scene, viewer );
        expect( [ scene.collect_serial - serial, statistics( scene ).tolerance ] ).toEqual( [ 1, tolerance ] );
    }
} );


test( "a binding budget allocates no typed arrays per frame beyond what the frame allocates without a budget", () => {
    const TYPES = [ "Float64Array", "Float32Array", "Int32Array", "Uint8Array", "Int8Array" ];
    const count = ( budget ) => {
        const { scene, viewer } = createScene();
        scene.addNode( instancedRow( scene ) );
        [ 300, 450, 700 ].forEach( D => scene.addNode( lodNodeAt( scene, D ) ) );
        if ( budget !== undefined ) scene.setLodBudget( { triangles: budget } );
        for ( let f = 0; f < 3; ++f ) {
            cameraAt( viewer, f );
            nextFrame( scene, viewer );
        }
        const originals = TYPES.map( name => global[name] );
        let n = 0;
        TYPES.forEach( ( name, i ) => {
            global[name] = class extends originals[i] { constructor( ...args ) { super( ...args ); ++n; } };
        } );
        try {
            for ( let f = 0; f < 6; ++f ) {
                cameraAt( viewer, 10 + 7 * ( f % 2 ) );
                nextFrame( scene, viewer );
            }
        }
        finally {
            TYPES.forEach( ( name, i ) => { global[name] = originals[i]; } );
        }
        return { n, tolerance: statistics( scene ).tolerance };
    };
    const without = count( undefined );
    const binding = count( 5000 );
    expect( binding.tolerance ).toBeGreaterThan( 1 );
    // 計器が動いていること (予算なしでもフレームごとに作る配列がある)
    expect( without.n ).toBeGreaterThan( 0 );
    expect( binding.n ).toBe( without.n );
} );
