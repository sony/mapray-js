// Scene の単独の Renderable の区画 (CullGrid) のユニットテスト。
//
// 区画で平面の判定を省いても、view_mask・screen_error・sort_z・視点空間の境界球とノードの読み出しが、区画を使わない Scene と同じことを固定する。
// どのテストも同じ乱数で作った 2 つの Scene (区画あり・なし) を同じフレームの列で動かして比べる。
// 場は地心から約 6400 km の地表 (GOCS) で、主カメラは 600 × 800 画素の実 Camera、影は地表の局所座標で軸の揃った 4 つのカスケード。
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
import PbrMaterial from "../dist/es/PbrMaterial";
import MaterialHook from "../dist/es/MaterialHook";
import CullViews from "../dist/es/CullViews";
import { lightBox } from "./helpers/cascade";
import { singlePartNode } from "./helpers/instanced";


// --- 場の座標 -----------------------------------------------------------

const ORIGIN = [ -3957000.5, 3310000.25, 3737000.75 ];

function normalize( v )
{
    const l = Math.hypot( v[0], v[1], v[2] );
    return [ v[0] / l, v[1] / l, v[2] / l ];
}

function cross( a, b )
{
    return [ a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0] ];
}

const UP = normalize( ORIGIN );
const EAST = normalize( cross( [ 0, 0, 1 ], UP ) );
const NORTH = cross( UP, EAST );


/** 地表の局所座標 (東 e・北 n・上 u (m)) の GOCS の点 */
function gocs( e, n, u )
{
    return [ 0, 1, 2 ].map( k => ORIGIN[k] + e * EAST[k] + n * NORTH[k] + u * UP[k] );
}


/** 局所座標の軸 (東・北・上) と原点 ORIGIN の座標系から GOCS への行列 */
function localToGocs()
{
    const m = GeoMath.setIdentity( GeoMath.createMatrix() );
    for ( let k = 0; k < 3; ++k ) {
        m[k] = EAST[k];
        m[4 + k] = NORTH[k];
        m[8 + k] = UP[k];
        m[12 + k] = ORIGIN[k];
    }
    return m;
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


// --- Scene ---------------------------------------------------------------

/** 実 Camera を主カメラに持ち、主カメラの真下を囲む 4 つのカスケードの影を落とす (shadow が偽なら影の無い) viewer モックで実 Scene を作る */
function createScene( grid, shadow = true )
{
    const stub = createGLStub();
    const camera = new Camera( { width: 600, height: 800 } );
    camera.fov = 60;
    camera.far = 2e4;
    const to_local = GeoMath.inverse_A( localToGocs(), GeoMath.createMatrix() );
    const viewer = {
        camera,
        computeShadowCascadeViewProjs: ( dst ) => {
            if ( !shadow ) return false;
            const p = camera.view_to_gocs;
            const local = [ 0, 1, 2 ].map( k => to_local[k] * p[12] + to_local[4 + k] * p[13] + to_local[8 + k] * p[14] + to_local[12 + k] );
            [ 100, 300, 800, 1500 ].forEach( ( s, i ) => {
                const box = lightBox( local[0] - s, local[0] + s, local[1] - s, local[1] + s, 600, -200 );
                dst.set( GeoMath.mul_AA( box, to_local, GeoMath.createMatrix() ), 16 * i );
            } );
            return true;
        },
        frame_number: 0,
        getElevation: () => 0,
        getVisibility: () => true,
        b3d_collection: { precompilePunctualVariants() {} },
    };
    const scene = new Scene( viewer, createGLEnvStub( stub ) );
    scene._setCullGridEnabled( grid );
    return { scene, viewer };
}


/**
 * 主カメラを局所座標 (e, n, u) に置き、方位 heading (北から東へ、ラジアン) と仰角 pitch (ラジアン) の向きにする
 */
function setPose( viewer, [ e, n, u, heading, pitch ] )
{
    const forward = [ 0, 1, 2 ].map( k => Math.cos( pitch ) * ( Math.cos( heading ) * NORTH[k] + Math.sin( heading ) * EAST[k] ) + Math.sin( pitch ) * UP[k] );
    const right = normalize( cross( forward, UP ) );
    const up = cross( right, forward );
    const position = gocs( e, n, u );
    const m = viewer.camera.view_to_gocs;
    for ( let k = 0; k < 3; ++k ) {
        m[k] = right[k];
        m[4 + k] = up[k];
        m[8 + k] = -forward[k];
        m[12 + k] = position[k];
    }
    m[3] = m[7] = m[11] = 0;
    m[15] = 1;
}


/** 3 つの主カメラの姿勢 (場の南端から北を見る・場の中ほどの地上から・上空から見下ろす) */
const POSES = [
    [ 0, -3500, 30, 0, -0.05 ],
    [ 500, 0, 2, 1.2, 0 ],
    [ -2000, 2500, 800, 2.5, -0.6 ],
];


/** 次のフレームを、各 Scene で主カメラを pose にして収集する */
function nextFrame( pairs, pose )
{
    for ( const { scene, viewer } of pairs ) {
        ++viewer.frame_number;
        setPose( viewer, pose );
        scene.updateNodeFrame( { viewer, getRenderTarget: () => "SCENE" } );
    }
}


/** 今の収集の Renderable とそのノードの、判定で書く値 (名前で並べる) */
function results( scene )
{
    return scene.node_renderables.map( r => {
        const bounds = r.node.bounds;
        return [ r.node.name, r.view_mask, r.screen_error, r.sort_z, ...r.view_sphere, r.lod_fade ?? 0,
                 r.node.view_mask, r.node.screen_error, bounds === undefined ? null : [ ...bounds.center, bounds.radius ] ];
    } );
}


/** 区画あり・なしの 2 つの Scene に、同じ乱数で同じ物を作る build( scene, rand ) を当てる */
function twins( seed, build, shadow = true )
{
    return [ true, false ].map( grid => {
        const pair = createScene( grid, shadow );
        pair.built = build( pair.scene, random( seed ) );
        return pair;
    } );
}


/** 区画で判定した Renderable のうち、区画が全ビューの外と決めた数と、一部の平面だけを調べた数 */
function cellCoverage( scene )
{
    const grid = scene._cull_grid;
    const every = ( 1 << scene.frame_views.count ) - 1;
    let outside = 0, partial = 0;
    scene.node_renderables.forEach( ( r, i ) => {
        if ( r.instance_buffer !== undefined || r.bounding_sphere === undefined ) return;
        if ( grid.item_out[i] === every ) ++outside;
        else if ( grid.item_planes[i] !== CullViews.ALL_PLANES ) ++partial;
    } );
    return { outside, partial };
}


// --- 場 -------------------------------------------------------------------

/**
 * 東西南北 ±3 km に count 個の MeshNode を置き、lods 個の LodNode (fade を読むフックの 2 レベル) を足す
 *
 * 大きさは 0.02〜20 倍 (遠くの小さいものは画面誤差で落ちる)、2 % は 3000 倍 (区画より大きい球)、3 % は境界球の無いメッシュ、5 % は非表示、10 % は余白を持つ。
 */
function field( count, lods = 10 )
{
    return ( scene, rand ) => {
        const mesh = scene.createBoxMesh();
        const unbounded = scene.createBoxMesh();
        unbounded.bounding_sphere = undefined;
        const material = new PbrMaterial();
        const nodes = [];
        for ( let k = 0; k < count; ++k ) {
            const kind = rand();
            const node = new MeshNode( kind < 0.03 ? unbounded : mesh, material );
            node.setName( "n" + k );
            node.setLocalPosition( gocs( 6000 * rand() - 3000, 6000 * rand() - 3000, 170 * rand() - 20 ) );
            const s = ( kind > 0.98 ) ? 3000 : ( kind > 0.88 ) ? 0.02 : 1 + 19 * rand();
            node.setLocalScale( [ s * ( 0.5 + rand() ), s * ( 0.5 + rand() ), s * ( 0.5 + rand() ) ] );
            if ( rand() < 0.1 ) node.setBoundsMargin( 50 * rand() );
            if ( rand() < 0.05 ) node.setVisible( false );
            scene.addNode( node );
            nodes.push( node );
        }
        const fade = MaterialHook.lodFade();
        for ( let k = 0; k < lods; ++k ) {
            const lod = new LodNode();
            lod.setName( "lod" + k );
            lod.setLocalPosition( gocs( 1000 * rand() - 500, 3000 * rand() - 2000, 0 ) );
            [ 0, 2 ].forEach( ( error, level ) => {
                const child = new MeshNode( mesh, material );
                child.setName( `lod${ k }-${ level }` );
                child.setLocalScale( [ 4, 4, 4 ] );
                child.setMaterialHook( fade );
                lod.addLevel( child, error );
            } );
            scene.addNode( lod );
        }
        return nodes;
    };
}


/** build の場に、8 個の InstancedMeshNode (64 体ずつ、局所座標の東西南北 ±2 km の格子) を混ぜる */
function instancedField( build )
{
    return ( scene, rand ) => {
        const nodes = build( scene, rand );
        for ( let k = 0; k < 8; ++k ) {
            const group = singlePartNode( scene, 64 );
            group.setName( "group" + k );
            const e0 = 4000 * rand() - 2000, n0 = 4000 * rand() - 2000;
            for ( let i = 0; i < 64; ++i ) {
                const m = GeoMath.setIdentity( GeoMath.createMatrix() );
                const p = gocs( e0 + 10 * ( i % 8 ), n0 + 10 * Math.floor( i / 8 ), 2 );
                m[12] = p[0]; m[13] = p[1]; m[14] = p[2];
                group.setInstanceTransform( i, m );
            }
            group.setCount( 64 );
            scene.addNode( group );
            // 区画に入れる Renderable の間に挟む
            const filler = new MeshNode( nodes[0].mesh, nodes[0].material );
            filler.setName( "filler" + k );
            filler.setLocalPosition( gocs( e0, n0, 5 ) );
            scene.addNode( filler );
        }
        return nodes;
    };
}


// --- テスト ---------------------------------------------------------------

test( "with shadows on, 2000 random mesh nodes get the same view masks, screen errors, sort keys and node read-outs with and without the grid at three camera poses", () => {
    const pairs = twins( 7, field( 2000 ) );
    const [ on, off ] = pairs;
    let fading = 0, dropped = 0, unbounded = 0, outside = 0, partial = 0;
    for ( const pose of POSES ) {
        nextFrame( pairs, pose );
        expect( on.scene.frame_views.count ).toBe( 5 );
        expect( results( on.scene ) ).toEqual( results( off.scene ) );
        const coverage = cellCoverage( on.scene );
        outside += coverage.outside;
        partial += coverage.partial;
        for ( const r of on.scene.node_renderables ) {
            if ( ( r.lod_fade ?? 0 ) < 0 ) ++fading;
            if ( r.bounding_sphere === undefined ) ++unbounded;
            else if ( r.view_mask === 0 && r.screen_error <= on.scene.lod_tolerance ) ++dropped;
        }
    }
    // 区画で決めた場合・画面誤差で落とす場合・切り替える前のレベル・境界球の無いものを、どれも通っている
    expect( on.scene._cull_grid.dynamic_builds + on.scene._cull_grid.static_builds ).toBeGreaterThan( 0 );
    expect( outside ).toBeGreaterThan( 100 );
    expect( partial ).toBeGreaterThan( 100 );
    expect( fading ).toBeGreaterThan( 0 );
    expect( dropped ).toBeGreaterThan( 0 );
    expect( unbounded ).toBeGreaterThan( 0 );
} );


// 区画の判定 (GOCS) と球ごとの判定 (視点空間) の平面の値の差を、全部の Renderable と全部の平面で測る。差は丸め誤差の上限 (余白) より桁で小さい
test( "the cell-side plane values differ from the per-sphere plane values by far less than the rounding margin", () => {
    const [ on ] = twins( 7, field( 2000 ) );
    const value = new Float64Array( 2 );
    let worst = 0, compared = 0;
    for ( const pose of POSES ) {
        nextFrame( [ on ], pose );
        const views = on.scene.frame_views;
        const p = views.planes;
        on.scene.node_renderables.forEach( ( r, i ) => {
            if ( r.instance_buffer !== undefined || r.bounding_sphere === undefined ) return;
            const [ x, y, z ] = r.view_sphere;
            for ( let v = 0; v < views.count; ++v ) {
                for ( let k = views.offsets[v]; k < views.offsets[v] + views.counts[v]; ++k ) {
                    const o = 4 * k;
                    const d = p[o] * x + p[o + 1] * y + p[o + 2] * z + p[o + 3];
                    on.scene._cull_grid.planeValue( i, k, value );
                    worst = Math.max( worst, Math.abs( value[0] - d ) / value[1] );
                    ++compared;
                }
            }
        } );
    }
    expect( compared ).toBeGreaterThan( 100000 );
    expect( worst ).toBeGreaterThan( 0 );
    expect( worst ).toBeLessThan( 0.01 );
} );


/**
 * 主カメラの左右上下の平面 (原点を通る) の 1 枚の外 10 m の 1 点に、半径 −d + offset(j) (j = 0〜299、d は Scene が求める中心の符号付き距離) の球を 300 個置いた、
 * 区画あり・なしの Scene を作って 2 フレーム (2 フレーム目は静的な区画) を収集する。区画の箱は点になる
 *
 * @return { on, off, plane }  plane は平面番号
 */
function touchingCluster( depth, offset )
{
    const pose = POSES[1];
    const frameOf = ( scene, viewer ) => {
        setPose( viewer, pose );
        ++viewer.frame_number;
        scene.updateNodeFrame( { viewer, getRenderTarget: () => "SCENE" } );
    };
    const probe = createScene( false );
    frameOf( probe.scene, probe.viewer );
    const views = probe.scene.frame_views;
    const view_to_gocs = probe.viewer.camera.view_to_gocs;
    let o = -1;
    for ( let k = 0; k < views.counts[0] && o < 0; ++k ) {
        if ( views.planes[4 * k + 3] === 0 && Math.abs( views.planes[4 * k + 2] ) < 0.9 ) o = 4 * k;
    }
    const n = Array.from( views.planes.subarray( o, o + 3 ) );
    // 平面の上で視線の前方 (−z) へ向かう向き
    const along = normalize( [ n[2] * n[0], n[2] * n[1], n[2] * n[2] - 1 ] );
    const mesh = probe.scene.createBoxMesh();
    const base = mesh.bounding_sphere.radius;
    const c = mesh.bounding_sphere.center;
    const q = [ 0, 1, 2 ].map( j => along[j] * depth - 10 * n[j] );
    const g = [ 0, 1, 2 ].map( j => view_to_gocs[j] * q[0] + view_to_gocs[4 + j] * q[1] + view_to_gocs[8 + j] * q[2] + view_to_gocs[12 + j] - c[j] );
    const single = createScene( false );
    const node = new MeshNode( single.scene.createBoxMesh(), new PbrMaterial() );
    node.setLocalPosition( g );
    single.scene.addNode( node );
    frameOf( single.scene, single.viewer );
    const [ x, y, z ] = single.scene.node_renderables[0].view_sphere;
    const p = views.planes;
    const d = p[o] * x + p[o + 1] * y + p[o + 2] * z + p[o + 3];

    const offsets = Array.from( { length: 300 }, ( _, j ) => offset( j ) );
    const [ on, off ] = [ true, false ].map( grid => {
        const pair = createScene( grid );
        const box = pair.scene.createBoxMesh();
        const material = new PbrMaterial();
        for ( let j = 0; j < 300; ++j ) {
            const member = new MeshNode( box, material );
            member.setName( "j" + j );
            member.setLocalPosition( g );
            member.setBoundsMargin( -d + offsets[j] - base );
            pair.scene.addNode( member );
        }
        return pair;
    } );
    for ( let frame = 0; frame < 2; ++frame ) {
        for ( const pair of [ on, off ] ) frameOf( pair.scene, pair.viewer );
    }
    expect( on.scene._cull_grid._static.total ).toBe( 1 );
    return { on, off, plane: o / 4 };
}


// 半径が平面までの距離の前後 1e-12 m 刻みなら、区画は外とも内側とも決められず、球ごとに判定する (丸め誤差の上限が 0 なら丸めの差で決めてしまう)。
// 外・内側に余白 (約 3e-5 m) より近い 1e-6〜1e-5 m の球は、区画は決めない (余白の符号が逆なら決めてしまう)。
// 外・内側に余白より遠い 1e-4〜1e-3 m の球は、区画が外と決め、また平面を省く
test( "cells of spheres that touch a view plane within, near and beyond the rounding margin get the same view masks with and without the grid", () => {
    const rand = random( 31 );
    for ( const depth of [ 120, 410, 905 ] ) {
        const cases = {
            straddling:     j => ( j - 150 ) * 1e-12,
            near_outside:   () => -( 1e-6 + 9e-6 * rand() ),
            near_inside:    () => 1e-6 + 9e-6 * rand(),
            beyond_outside: () => -( 1e-4 + 9e-4 * rand() ),
            beyond_inside:  () => 1e-4 + 9e-4 * rand(),
        };
        for ( const [ name, offset ] of Object.entries( cases ) ) {
            const { on, off, plane } = touchingCluster( depth, offset );
            expect( results( on.scene ) ).toEqual( results( off.scene ) );
            const main = on.scene.node_renderables.map( r => r.view_mask & 1 );
            const inside = main.filter( m => m === 1 ).length;
            const grid = on.scene._cull_grid;
            // 平面をまたぐ組は半分ほどが内側、ほかの組は全部が外か全部が内側
            const expected_inside = ( name === "straddling" ) ? ( inside > 100 && inside < 200 ) : inside === ( name.endsWith( "inside" ) ? 300 : 0 );
            const decided_out = ( grid.item_out[0] & 1 ) !== 0;
            const skipped = ( grid.item_planes[0] & ( 1 << plane ) ) === 0;
            // 外と決めたビューは残りの平面を調べないので、平面の bit も無い
            expect( [ name, depth, expected_inside, decided_out, skipped ] ).toEqual( [ name, depth, true, name === "beyond_outside", name.startsWith( "beyond" ) ] );
        }
    }
} );


test( "the static cells are built once for nodes that do not move, even while the camera moves, and a moved node rejoins them after it stops without a rebuild", () => {
    const pairs = twins( 3, field( 600, 0 ) );
    const [ on, off ] = pairs;
    const grid = on.scene._cull_grid;
    // 最初のフレームは全部が新しく (動的)、次のフレームで静的になる
    nextFrame( pairs, POSES[0] );
    expect( [ grid.static_builds, grid.dynamic_builds ] ).toEqual( [ 0, 1 ] );
    for ( const pose of [ POSES[1], POSES[2], POSES[0], POSES[1] ] ) {
        nextFrame( pairs, pose );
        expect( [ grid.static_builds, grid.dynamic_builds ] ).toEqual( [ 1, 1 ] );
        expect( results( on.scene ) ).toEqual( results( off.scene ) );
    }

    // 外にあった 1 つを主カメラの前へ動かしたフレームは、動的 (1 個で区画を作らない) として判定し、静的な区画は作り直さない
    const moved = on.built.findIndex( node => node.visible && node.bounds !== undefined && node.view_mask === 0 );
    expect( moved ).toBeGreaterThanOrEqual( 0 );
    for ( const { built } of pairs ) built[moved].setLocalPosition( gocs( 500 + 100 * Math.sin( 1.2 ), 100 * Math.cos( 1.2 ), 2 ) );
    nextFrame( pairs, POSES[1] );
    expect( [ grid.static_builds, grid.dynamic_builds ] ).toEqual( [ 1, 1 ] );
    expect( on.built[moved].view_mask & 1 ).toBe( 1 );
    expect( results( on.scene ) ).toEqual( results( off.scene ) );

    // 止まった次のフレームで静的に戻り、静的な区画に足す (作り直さない)。足した区画でも結果は同じ
    for ( const pose of [ POSES[1], POSES[2], POSES[0] ] ) {
        nextFrame( pairs, pose );
        expect( [ grid.static_builds, grid.dynamic_builds ] ).toEqual( [ 1, 1 ] );
        expect( results( on.scene ) ).toEqual( results( off.scene ) );
    }

    // 静的な区画の分け方の範囲の外へ動いたものが静的に戻ると、作り直す
    for ( const { built } of pairs ) built[moved].setLocalPosition( gocs( 20000, 20000, 2 ) );
    nextFrame( pairs, POSES[1] );
    nextFrame( pairs, POSES[1] );
    expect( grid.static_builds ).toBe( 2 );
    expect( results( on.scene ) ).toEqual( results( off.scene ) );
} );


test( "nodes that move every frame are binned into the dynamic cells every frame and keep the same view masks as without the grid", () => {
    const pairs = twins( 5, field( 2000, 0 ) );
    const [ on, off ] = pairs;
    const grid = on.scene._cull_grid;
    const walk = random( 99 );
    const base = on.built.map( () => 6000 * walk() - 3000 );
    const offsets = on.built.map( () => [ 0, 0 ] );
    let outside = 0, partial = 0;
    for ( let frame = 0; frame < 6; ++frame ) {
        // 全部を毎フレーム最大 400 m 動かす (前の区画の外へ出るもの・区画をまたぐものを含む)
        offsets.forEach( ( d, k ) => {
            d[0] += 800 * walk() - 400;
            d[1] += 800 * walk() - 400;
            for ( const { built } of pairs ) built[k].setLocalPosition( gocs( base[k] + d[0], d[1], 10 ) );
        } );
        nextFrame( pairs, POSES[frame % 3] );
        expect( [ grid.static_builds, grid.dynamic_builds ] ).toEqual( [ 0, frame + 1 ] );
        expect( results( on.scene ) ).toEqual( results( off.scene ) );
        const coverage = cellCoverage( on.scene );
        outside += coverage.outside;
        partial += coverage.partial;
    }
    expect( outside ).toBeGreaterThan( 0 );
    expect( partial ).toBeGreaterThan( 0 );
} );


test( "below 256 mesh nodes with a bounding sphere no cells are built and the masks match the scene without the grid", () => {
    // 境界球の無いものと非表示のものは数えない
    const build = ( scene, rand ) => {
        const mesh = scene.createBoxMesh();
        const unbounded = scene.createBoxMesh();
        unbounded.bounding_sphere = undefined;
        const material = new PbrMaterial();
        for ( let k = 0; k < 600; ++k ) {
            const node = new MeshNode( k < 255 ? mesh : unbounded, material );
            node.setName( "n" + k );
            node.setLocalPosition( gocs( 6000 * rand() - 3000, 6000 * rand() - 3000, 10 ) );
            node.setLocalScale( [ 5, 5, 5 ] );
            scene.addNode( node );
        }
        const hidden = new MeshNode( mesh, material );
        hidden.setVisible( false );
        scene.addNode( hidden );
    };
    const pairs = twins( 13, build );
    const [ on, off ] = pairs;
    for ( const pose of POSES ) {
        nextFrame( pairs, pose );
        expect( [ on.scene._cull_grid.static_builds, on.scene._cull_grid.dynamic_builds ] ).toEqual( [ 0, 0 ] );
        expect( results( on.scene ) ).toEqual( results( off.scene ) );
    }
} );


test( "nodes removed, added, hidden, shown and reordered between frames keep the same view masks as without the grid", () => {
    const pairs = twins( 17, field( 800 ) );
    const [ on, off ] = pairs;
    nextFrame( pairs, POSES[0] );
    nextFrame( pairs, POSES[1] );
    expect( results( on.scene ) ).toEqual( results( off.scene ) );

    const edit = random( 23 );
    let most = on.scene.node_renderables.filter( r => r.bounding_sphere !== undefined ).length;
    for ( let round = 0; round < 4; ++round ) {
        const choices = on.built.map( () => edit() );
        const positions = on.built.map( () => gocs( 1000 * edit() - 500, 2000 * edit() - 1000, 5 ) );
        for ( const { scene, built } of pairs ) {
            const mesh = built[0].mesh;
            const material = built[0].material;
            built.forEach( ( node, k ) => {
                const x = choices[k];
                if ( x < 0.1 ) {
                    // 取り除く (主カメラの外にあったものも含む)。番号を空け、次に足すものがそれを使う
                    if ( node.parent !== null ) scene.removeNode( node );
                }
                else if ( x < 0.2 ) {
                    node.setVisible( !node.visible );
                }
                else if ( x < 0.25 && node.parent !== null ) {
                    // 取り除いて付け直すと、収集の順序が変わる
                    scene.removeNode( node );
                    scene.addNode( node );
                }
            } );
            // 同じメッシュ (同じ境界球) の新しいノードを、主カメラの前に足す
            for ( let k = 0; k < 120; ++k ) {
                const node = new MeshNode( mesh, material );
                node.setName( `r${ round }-${ k }` );
                node.setLocalPosition( positions[k] );
                node.setLocalScale( [ 3, 3, 3 ] );
                scene.addNode( node );
                built.push( node );
            }
        }
        // 収集しなかったもの (取り除いた・隠した) の番号は、見なくなってから 6 フレーム以内に空き、空けた番号は次に足すものが使う
        for ( let frame = 0; frame < 7; ++frame ) {
            nextFrame( pairs, POSES[( round + frame ) % 3] );
            expect( results( on.scene ) ).toEqual( results( off.scene ) );
        }
        const collected = on.scene.node_renderables.filter( r => r.bounding_sphere !== undefined ).length;
        expect( on.scene._cull_grid.owned_count ).toBe( collected );
        most = Math.max( most, collected );
    }
    // フレームは足したものに番号を割り当ててから見なかったものを空けるので、番号の数は 1 回に足す 120 個までは収集した数を超えうる
    expect( on.scene._cull_grid._slot_count ).toBeLessThanOrEqual( most + 120 );
} );


// カリングを止めた・区画を止めた・キャンバスが 0 × 0 のフレームでも、取り除いたノードの Renderable と境界球を持ち続けない
test( "slots of mesh nodes removed while the grid does not run are released after a few frames", () => {
    for ( const pause of [ "culling", "grid", "canvas" ] ) {
        const [ on ] = twins( 37, field( 600, 0 ) );
        const grid = on.scene._cull_grid;
        nextFrame( [ on ], POSES[0] );
        nextFrame( [ on ], POSES[0] );
        expect( grid.owned_count ).toBeGreaterThan( 500 );
        if ( pause === "culling" ) on.scene.setCulling( false );
        else if ( pause === "grid" ) on.scene._setCullGridEnabled( false );
        else Object.assign( on.viewer.camera.canvas_size, { width: 0, height: 0 } );
        for ( const node of on.built ) if ( node.parent !== null ) on.scene.removeNode( node );
        for ( let frame = 0; frame < 7; ++frame ) nextFrame( [ on ], POSES[0] );
        expect( [ pause, grid.owned_count, grid.retained_count ] ).toEqual( [ pause, 0, 0 ] );
    }
} );


// 非表示にして次のフレームで戻したノードは、番号と静的なことを保ち、静的な区画を作り直させない
test( "a mesh node hidden for one frame keeps its slot and does not trigger a static rebuild", () => {
    const pairs = twins( 41, field( 600, 0 ) );
    const [ on, off ] = pairs;
    const grid = on.scene._cull_grid;
    nextFrame( pairs, POSES[0] );
    nextFrame( pairs, POSES[1] );
    expect( grid.static_builds ).toBe( 1 );
    const index = on.built.findIndex( node => node.visible && node.bounds !== undefined );
    const renderable = on.built[index]._renderable;
    const slot = grid.slotOf( renderable );
    expect( slot ).toBeGreaterThanOrEqual( 0 );
    for ( const hidden of [ true, false, true, false ] ) {
        for ( const { built } of pairs ) built[index].setVisible( !hidden );
        nextFrame( pairs, POSES[2] );
        expect( results( on.scene ) ).toEqual( results( off.scene ) );
        expect( [ grid.slotOf( renderable ), grid.static_builds ] ).toEqual( [ slot, 1 ] );
    }
} );


// 影が無い (平面を持つビューが主カメラだけ) ときは区画を使わず、球ごとに全平面を調べる
test( "without shadow cascades the grid is not used and the masks match the scene without the grid", () => {
    const pairs = twins( 43, field( 2000 ), false );
    const [ on, off ] = pairs;
    const grid = on.scene._cull_grid;
    const prepare = jest.spyOn( grid, "prepare" );
    const planes = jest.spyOn( CullViews, "sphereMaskPlanes" );
    try {
        for ( const pose of POSES ) {
            nextFrame( pairs, pose );
            expect( on.scene.frame_views.count ).toBe( 1 );
            expect( results( on.scene ) ).toEqual( results( off.scene ) );
        }
        expect( [ prepare.mock.calls.length, planes.mock.calls.length, grid.static_builds, grid.dynamic_builds ] ).toEqual( [ 0, 0, 0, 0 ] );
    }
    finally {
        prepare.mockRestore();
        planes.mockRestore();
    }

    // 同じ場で影を付けると区画を使う
    const shadowed = twins( 43, field( 2000 ) );
    const used = jest.spyOn( shadowed[0].scene._cull_grid, "prepare" );
    for ( const pose of POSES ) {
        nextFrame( shadowed, pose );
        expect( results( shadowed[0].scene ) ).toEqual( results( shadowed[1].scene ) );
    }
    expect( used.mock.calls.length ).toBe( POSES.length );
    expect( shadowed[0].scene._cull_grid.static_builds + shadowed[0].scene._cull_grid.dynamic_builds ).toBeGreaterThan( 0 );
    used.mockRestore();
} );


// 三角形数の予算で 1 フレームに 2 回収集するとき (2 回目は同じ Renderable・同じビューなので区画の判定をやり直さない)
test( "with a triangle budget that gathers twice in a frame the masks match the scene without the grid", () => {
    for ( const lods of [ 0, 10 ] ) {
        const pairs = twins( 47, field( 1500, lods ) );
        const [ on, off ] = pairs;
        for ( const { scene } of pairs ) scene.setLodBudget( { triangles: 2000 } );
        const grid = on.scene._cull_grid;
        const prepare = jest.spyOn( grid, "prepare" );
        const full = jest.spyOn( grid, "_prepare" );
        let twice = 0, reused = 0;
        for ( const pose of [ ...POSES, ...POSES ] ) {
            const before = [ prepare.mock.calls.length, full.mock.calls.length ];
            nextFrame( pairs, pose );
            expect( results( on.scene ) ).toEqual( results( off.scene ) );
            const calls = prepare.mock.calls.length - before[0];
            if ( calls >= 2 ) ++twice;
            reused += calls - ( full.mock.calls.length - before[1] );
        }
        prepare.mockRestore();
        full.mockRestore();
        expect( twice ).toBeGreaterThan( 0 );
        if ( lods === 0 ) expect( reused ).toBeGreaterThan( 0 );
    }
} );


// 同じフレームで主カメラが動くと、ビューに依る部分だけをやり直す (InstancedMeshNode の詰め直しと view_mask)。平行移動だけならビューの平面 (視点空間) は同じ
test( "a camera change within the same frame gives the same masks as the scene without the grid", () => {
    for ( const shadow of [ false, true ] ) {
        const pairs = twins( 53, instancedField( field( 1500, 0 ) ), shadow );
        const [ on, off ] = pairs;
        for ( const pose of POSES ) {
            nextFrame( pairs, pose );
            for ( const moved of [ [ pose[0] + 300, pose[1], pose[2], pose[3], pose[4] ], [ pose[0], pose[1], pose[2], pose[3] + Math.PI, pose[4] ] ] ) {
                for ( const { scene, viewer } of pairs ) {
                    setPose( viewer, moved );
                    scene.updateNodeFrame( { viewer, getRenderTarget: () => "SCENE" } );
                }
                expect( results( on.scene ) ).toEqual( results( off.scene ) );
            }
        }
    }
} );


/** Scene の _updateViewMasks と同じ式で、renderable の境界球を gocs_to_view で移した視点空間の球 [x, y, z, 半径] */
function viewSphereOf( renderable, gocs_to_view )
{
    const m = GeoMath.mul_AA( gocs_to_view, renderable.world_matrix, GeoMath.createMatrix() );
    const c = renderable.bounding_sphere.center;
    return [ m[0]*c[0] + m[4]*c[1] + m[ 8]*c[2] + m[12],
             m[1]*c[0] + m[5]*c[1] + m[ 9]*c[2] + m[13],
             m[2]*c[0] + m[6]*c[1] + m[10]*c[2] + m[14],
             renderable.bounding_sphere.radius * GeoMath.maxAxisScale( renderable.world_matrix ) + renderable.bounds_margin ];
}


// 同じフレームの 2 回目の prepare は、主カメラ (GOCS → 視点空間) か Renderable の並びが前と違えば、前の結果を使わずに判定し直す。
// 視点空間の平面は向きと位置によらないので、平面だけを比べると同じに見える。ノードは同じメッシュ・余白 0 で、入力だけでは並びの違いが分からない
test( "a second prepare in the same frame with a turned camera or reordered renderables decides the cells again", () => {
    const build = ( scene, rand ) => {
        const mesh = scene.createBoxMesh();
        const material = new PbrMaterial();
        for ( let k = 0; k < 800; ++k ) {
            const node = new MeshNode( mesh, material );
            node.setLocalPosition( gocs( 6000 * rand() - 3000, 6000 * rand() - 3000, 10 ) );
            scene.addNode( node );
        }
    };
    const [ on ] = twins( 61, build );
    nextFrame( [ on ], POSES[0] );
    nextFrame( [ on ], POSES[1] );
    const scene = on.scene;
    const grid = scene._cull_grid;
    const views = scene.frame_views;
    const frame = on.viewer.frame_number;
    const every = ( 1 << views.count ) - 1;
    const turned = createScene( false );
    setPose( turned.viewer, [ ...POSES[1].slice( 0, 3 ), POSES[1][3] + Math.PI, POSES[1][4] ] );
    // どちらも直前の prepare (並べ替えはこのフレームの収集、向きを変えたものは並べ替え) とだけ違う
    const cases = {
        reordered: [ scene.node_renderables.slice().reverse(), GeoMath.copyMatrix( scene.frame_gocs_to_view, GeoMath.createMatrix() ) ],
        turned: [ scene.node_renderables.slice().reverse(), GeoMath.inverse_A( turned.viewer.camera.view_to_gocs, GeoMath.createMatrix() ) ],
    };
    for ( const [ name, [ list, gocs_to_view ] ] of Object.entries( cases ) ) {
        expect( grid.prepare( list, views, gocs_to_view, frame ) ).toBe( true );
        let decided = 0;
        list.forEach( ( r, i ) => {
            const [ x, y, z, radius ] = viewSphereOf( r, gocs_to_view );
            const expected = CullViews.sphereMask( views, x, y, z, radius );
            const out = grid.item_out[i];
            const mask = ( out === every ) ? 0 : CullViews.sphereMaskPlanes( views, out, x, y, z, radius, grid.item_planes[i] );
            expect( [ name, i, mask ] ).toEqual( [ name, i, expected ] );
            if ( out !== 0 || grid.item_planes[i] !== CullViews.ALL_PLANES ) ++decided;
        } );
        expect( decided ).toBeGreaterThan( 300 );
    }
} );


// InstancedMeshNode の Renderable (区画に入れない) と MeshNode が混ざった収集
test( "a scene mixing instanced mesh nodes with mesh nodes gets the same masks with and without the grid", () => {
    const pairs = twins( 59, instancedField( field( 1500 ) ) );
    const [ on, off ] = pairs;
    for ( const pose of POSES ) {
        nextFrame( pairs, pose );
        expect( on.scene.node_renderables.filter( r => r.instance_buffer !== undefined ).length ).toBeGreaterThan( 0 );
        expect( results( on.scene ) ).toEqual( results( off.scene ) );
    }
} );


test( "members of a cell outside every view are not plane-tested, get a zero mask and still get their screen error, sort key and node bounds", () => {
    // 主カメラの背後で、どのカスケードにも入らない 400 個と、前方の 400 個
    const build = ( scene, rand ) => {
        const mesh = scene.createBoxMesh();
        const material = new PbrMaterial();
        const nodes = [];
        for ( let k = 0; k < 800; ++k ) {
            const behind = k < 400;
            const node = new MeshNode( mesh, material );
            node.setName( ( behind ? "b" : "f" ) + k );
            node.setLocalPosition( behind ? gocs( 800 * rand() + 4500, 800 * rand() - 400, 10 ) : gocs( 400 * rand() - 200, 600 * rand() + 200, 5 ) );
            node.setLocalScale( [ 2, 2, 2 ] );
            scene.addNode( node );
            nodes.push( node );
        }
        return nodes;
    };
    // 局所座標の原点から北を見る (東 4.5 km より先は背後でもなく視野の横の外、カスケードは最大 ±4 km)
    const pose = [ 0, 0, 3, 0, 0 ];
    const pairs = twins( 29, build );
    const [ on, off ] = pairs;
    nextFrame( pairs, pose );

    const plain = jest.spyOn( CullViews, "sphereMask" );
    const planes = jest.spyOn( CullViews, "sphereMaskPlanes" );
    try {
        nextFrame( [ on ], pose );
        const plain_calls = [ ...plain.mock.calls ];
        const planes_calls = [ ...planes.mock.calls ];
        nextFrame( [ off ], pose );
        const behind = on.scene.node_renderables.filter( r => r.node.name.startsWith( "b" ) );
        expect( behind.length ).toBe( 400 );
        const every = ( 1 << on.scene.frame_views.count ) - 1;
        const grid = on.scene._cull_grid;
        const index = new Map( on.scene.node_renderables.map( ( r, i ) => [ r, i ] ) );
        expect( behind.every( r => grid.item_out[index.get( r )] === every ) ).toBe( true );
        for ( const r of behind ) {
            expect( r.view_mask ).toBe( 0 );
            const [ x, y, z ] = r.view_sphere;
            expect( planes_calls.some( args => args[2] === x && args[3] === y && args[4] === z ) ).toBe( false );
            expect( plain_calls.some( args => args[1] === x && args[2] === y && args[3] === z ) ).toBe( false );
            expect( Number.isFinite( r.screen_error ) ).toBe( true );
            expect( r.sort_z ).toBe( z );
            expect( r.node.bounds ).toBeDefined();
        }
        // 前方のものは平面を調べる
        expect( planes_calls.length ).toBeGreaterThan( 0 );
        expect( results( on.scene ) ).toEqual( results( off.scene ) );
    }
    finally {
        plain.mockRestore();
        planes.mockRestore();
    }
} );
