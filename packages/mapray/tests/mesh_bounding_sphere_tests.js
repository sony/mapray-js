// Mesh の境界球 (頂点位置の最小包含球) のユニットテスト。
//
// 期待値は形状から幾何的に決まる球で組む。乱数の点群は正解の球を独立に作れないので、
// 全点を含むことと、最小包含球の最適性条件 (中心が境界上の点の凸包に入る) で確かめる。
import { createGLStub, StubTexture, StubRenderbuffer, StubFramebuffer } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub } from "./mocks/glenv-stub.js";

global.WebGLTexture      = StubTexture;
global.WebGLRenderbuffer = StubRenderbuffer;
global.WebGLFramebuffer  = StubFramebuffer;

import Mesh from "../dist/es/Mesh";
import MeshBuffer from "../dist/es/MeshBuffer";
import Scene from "../dist/es/Scene";


// --- ヘルパー ---------------------------------------------------------

function sphereOf( points )
{
    return Mesh.computeBoundingSphere( points.flat() );
}


function expectSphere( sphere, center, radius, digits = 12 )
{
    for ( let i = 0; i < 3; ++i ) {
        expect( sphere.center[i] ).toBeCloseTo( center[i], digits );
    }
    expect( sphere.radius ).toBeCloseTo( radius, digits );
}


function distance( sphere, x, y, z )
{
    const c = sphere.center;
    return Math.hypot( x - c[0], y - c[1], z - c[2] );
}


/** 再現できる一様乱数 [0, 1) */
function createRandom( seed )
{
    let s = seed >>> 0;
    return () => {
        s = ( s + 0x6d2b79f5 ) >>> 0;
        let t = s;
        t = Math.imul( t ^ ( t >>> 15 ), t | 1 );
        t ^= t + Math.imul( t ^ ( t >>> 7 ), t | 61 );
        return ( ( t ^ ( t >>> 14 ) ) >>> 0 ) / 4294967296;
    };
}


/**
 * 中心が点群 points の凸包に入るか (アフィン座標を解き、残差 0 かつ重みが非負)
 */
function centerInHull( center, points )
{
    const b0 = points[0];
    const edges = points.slice( 1 ).map( p => [ p[0] - b0[0], p[1] - b0[1], p[2] - b0[2] ] );
    const dot = ( a, b ) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const d = [ center[0] - b0[0], center[1] - b0[1], center[2] - b0[2] ];

    // 正規方程式 G mu = r (G はエッジのグラム行列) をガウスの消去法で解く
    const k = edges.length;
    const g = edges.map( e => [ ...edges.map( f => dot( e, f ) ), dot( e, d ) ] );
    for ( let col = 0; col < k; ++col ) {
        let pivot = col;
        for ( let row = col + 1; row < k; ++row ) {
            if ( Math.abs( g[row][col] ) > Math.abs( g[pivot][col] ) ) pivot = row;
        }
        [ g[col], g[pivot] ] = [ g[pivot], g[col] ];
        for ( let row = 0; row < k; ++row ) {
            if ( row === col ) continue;
            const f = g[row][col] / g[col][col];
            for ( let c = col; c <= k; ++c ) g[row][c] -= f * g[col][c];
        }
    }
    const mu = g.map( ( row, i ) => row[k] / row[i] );
    const weights = [ 1 - mu.reduce( ( a, b ) => a + b, 0 ), ...mu ];

    const residual = Math.hypot( ...[ 0, 1, 2 ].map( c => b0[c] + edges.reduce( ( a, e, i ) => a + mu[i] * e[c], 0 ) - center[c] ) );
    return { weights, residual };
}


/** Mesh の生成に必要な分だけの glenv */
function createGLEnv()
{
    return createGLEnvStub( createGLStub() );
}


/** a_position だけを持つ Mesh を source から作る */
function meshWithPositions( source, num_vertices, component_type, options = {} )
{
    const glenv = createGLEnv();
    const init = new Mesh.Initializer( Mesh.DrawMode.POINTS, num_vertices );
    init.addAttribute( "a_position", new MeshBuffer( glenv, source ), 3, component_type, options );
    init.setPositionSource( source );
    return new Mesh( glenv, init );
}


// --- 少数の点 ---------------------------------------------------------

test( "no points gives no sphere", () => {
    expect( Mesh.computeBoundingSphere( [] ) ).toBeUndefined();
    expect( Mesh.computeBoundingSphere( [ 1, 2 ] ) ).toBeUndefined();
} );


test( "a single point gives a zero-radius sphere at that point", () => {
    expectSphere( sphereOf( [ [ 3, -4, 5 ] ] ), [ 3, -4, 5 ], 0 );
} );


test( "two points give the sphere on their midpoint", () => {
    expectSphere( sphereOf( [ [ 1, 2, 3 ], [ 5, -2, 1 ] ] ), [ 3, 0, 2 ], Math.hypot( 4, 4, 2 ) / 2 );
} );


test( "collinear points are bounded by the two end points", () => {
    // 端点を途中に置いて、入力順に依らないことも見る
    const points = [ [ 2, 2, 2 ], [ 0, 0, 0 ], [ 3, 3, 3 ], [ -1, -1, -1 ], [ 1, 1, 1 ] ];
    expectSphere( sphereOf( points ), [ 1, 1, 1 ], Math.sqrt( 3 ) * 2 );
} );


test( "a tetrahedron around its circumcentre is bounded by its circumsphere", () => {
    // 中心 (1, 2, 3)、半径 5 の球面上の 4 点。中心は 4 点の凸包の内側にある
    const c = [ 1, 2, 3 ], r = 5, s = 1 / Math.sqrt( 3 );
    const dirs = [ [ 1, 0, 0 ], [ 0, 1, 0 ], [ 0, 0, 1 ], [ -s, -s, -s ] ];
    const points = dirs.map( d => [ c[0] + r * d[0], c[1] + r * d[1], c[2] + r * d[2] ] );
    expectSphere( sphereOf( points ), c, r );
} );


test( "a flat tetrahedron is bounded by its longest edge, not its circumsphere", () => {
    const points = [ [ 0, 0, 0 ], [ 2, 0, 0 ], [ 1, 0.1, 0 ], [ 1, 0, 0.1 ] ];
    expectSphere( sphereOf( points ), [ 1, 0, 0 ], 1 );
} );


test( "a right triangle is bounded by the circle on its hypotenuse", () => {
    const points = [ [ 0, 0, 0 ], [ 4, 0, 0 ], [ 0, 3, 0 ] ];
    expectSphere( sphereOf( points ), [ 2, 1.5, 0 ], 2.5 );
} );


test( "coplanar points are bounded by the circle through their outermost points", () => {
    const points = [ [ 0, 0, 7 ], [ 4, 0, 7 ], [ 0, 4, 7 ], [ 4, 4, 7 ], [ 2, 2, 7 ], [ 1, 3, 7 ], [ 3.5, 0.5, 7 ] ];
    expectSphere( sphereOf( points ), [ 2, 2, 7 ], 2 * Math.SQRT2 );
} );


test( "cube corners with interior points give the cube centre and half the diagonal", () => {
    const points = [];
    for ( const x of [ -1, 3 ] ) for ( const y of [ 2, 4 ] ) for ( const z of [ -5, 1 ] ) points.push( [ x, y, z ] );
    points.push( [ 1, 3, -2 ], [ 0, 2.5, 0 ], [ 2, 3.9, -4 ] );
    expectSphere( sphereOf( points ), [ 1, 3, -2 ], Math.hypot( 4, 2, 6 ) / 2 );
} );


test( "duplicated points give the same sphere as the distinct points", () => {
    const points = [];
    for ( let i = 0; i < 50; ++i ) points.push( [ 0, 0, 0 ], [ 4, 0, 0 ], [ 0, 3, 0 ] );
    expectSphere( sphereOf( points ), [ 2, 1.5, 0 ], 2.5 );

    const same = Array.from( { length: 100 }, () => [ 7, 8, 9 ] );
    expectSphere( sphereOf( same ), [ 7, 8, 9 ], 0 );
} );


test( "positions are read with the stride and offset of an interleaved layout", () => {
    // 法線・テクスチャ座標の欄に大きな値を入れて、位置以外を読んだら球が膨らむようにする
    const pnt = [];
    for ( const p of [ [ -1, 0, 0 ], [ 1, 0, 0 ], [ 0, 0.5, 0 ] ] ) pnt.push( 1000, ...p, 1000, 1000, 1000, 1000 );
    expectSphere( Mesh.computeBoundingSphere( pnt, 8, 1 ), [ 0, 0, 0 ], 1 );
    expectSphere( Mesh.computeBoundingSphere( pnt, 8, 1, 2 ), [ 0, 0, 0 ], 1 );
} );


test( "a stride below 1 is rejected", () => {
    expect( () => Mesh.computeBoundingSphere( [ 0, 0, 0 ], 0 ) ).toThrow( "stride" );
} );


test( "points with non-finite coordinates are ignored", () => {
    const points = [ [ 0, 0, 0 ], [ NaN, 0, 0 ], [ 2, 0, 0 ], [ 0, Infinity, 0 ] ];
    expectSphere( sphereOf( points ), [ 1, 0, 0 ], 1 );
    expect( sphereOf( [ [ NaN, NaN, NaN ] ] ) ).toBeUndefined();
} );


test( "a thin acute triangle whose supports round to collinear still gets its minimal sphere", () => {
    // 外接円の中心は (0.5 + h² / 2, 0, 0)。この並びでは 3 つ目の支持点がなす角の sin² が
    // 退化の閾値を下回り、より少ない支持点の候補から選ぶ経路を通る
    const h = 4.5e-7;
    const points = [ [ 0, 0, 0 ], [ 1, h, 0 ], [ 1, -h, 0 ] ];
    const sphere = sphereOf( points );
    for ( const p of points ) expect( distance( sphere, ...p ) ).toBeLessThanOrEqual( sphere.radius );
    expect( sphere.radius ).toBeGreaterThanOrEqual( 0.5 );
    expect( sphere.radius - ( 0.5 + h * h / 2 ) ).toBeLessThan( 1e-12 );
} );


test( "a flat tetrahedron whose supports round to coplanar still gets its minimal sphere", () => {
    // 3 点は単位円上、4 点目は円のわずかに内側で 2e-6 だけ浮く。外接球は中心 (0, 0, 5e-7)、
    // 半径 √(1 + 2.5e-13) で、中心は 4 点の凸包に入るので最小包含球でもある。この並びでは
    // 4 点の体積比が退化の閾値を下回り、答えは 3 点の外接円の候補から選ばれる
    const S = Math.sqrt( 3 ) / 2, k = 1 - 1e-12;
    const points = [ [ 1, 0, 0 ], [ -0.5, S, 0 ], [ -0.5, -S, 0 ], [ Math.cos( 1.5 ) * k, Math.sin( 1.5 ) * k, 2e-6 ] ];
    const sphere = sphereOf( points );
    for ( const p of points ) expect( distance( sphere, ...p ) ).toBeLessThanOrEqual( sphere.radius );
    expect( sphere.radius ).toBeGreaterThanOrEqual( 1 );
    expect( sphere.radius - Math.sqrt( 1 + 2.5e-13 ) ).toBeLessThan( 1e-12 );
} );


// --- 乱数の点群 -------------------------------------------------------

test( "20000 random points are all inside a sphere no larger than the box sphere and it is minimal", () => {
    const random = createRandom( 12345 );
    const size = [ 30, 7, 12 ], origin = [ 1000, -200, 50 ];
    const n = 20000;
    const flat = new Float64Array( 3 * n );
    for ( let i = 0; i < 3 * n; ++i ) flat[i] = origin[i % 3] + size[i % 3] * random();

    const sphere = Mesh.computeBoundingSphere( flat );

    let outside = 0;
    const lo = [ Infinity, Infinity, Infinity ], hi = [ -Infinity, -Infinity, -Infinity ];
    const boundary = [];
    for ( let i = 0; i < n; ++i ) {
        const p = [ flat[3 * i], flat[3 * i + 1], flat[3 * i + 2] ];
        const d = distance( sphere, ...p );
        if ( d > sphere.radius * ( 1 + 1e-9 ) ) ++outside;
        if ( d >= sphere.radius * ( 1 - 1e-9 ) ) boundary.push( p );
        for ( let c = 0; c < 3; ++c ) {
            lo[c] = Math.min( lo[c], p[c] );
            hi[c] = Math.max( hi[c], p[c] );
        }
    }
    expect( outside ).toBe( 0 );

    const box_radius = Math.hypot( hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2] ) / 2;
    expect( sphere.radius ).toBeLessThanOrEqual( box_radius );

    // 最小包含球の中心は境界上の点 (2〜4 個) の凸包に入る
    expect( boundary.length ).toBeGreaterThanOrEqual( 2 );
    expect( boundary.length ).toBeLessThanOrEqual( 4 );
    const { weights, residual } = centerInHull( sphere.center, boundary );
    expect( residual ).toBeLessThan( sphere.radius * 1e-9 );
    for ( const w of weights ) expect( w ).toBeGreaterThanOrEqual( -1e-9 );
} );


test( "random points on a sphere surface are bounded by that sphere", () => {
    const random = createRandom( 777 );
    const c = [ -3, 40, 12 ], r = 7;
    const points = [];
    for ( let i = 0; i < 5000; ++i ) {
        const z = 2 * random() - 1, phi = 2 * Math.PI * random(), s = Math.sqrt( 1 - z * z );
        points.push( [ c[0] + r * s * Math.cos( phi ), c[1] + r * s * Math.sin( phi ), c[2] + r * z ] );
    }
    // 球面上の点はほぼ全て境界上にあるので、中心・半径は標本の取り方で 1e-3 程度ずれる
    expectSphere( sphereOf( points ), c, r, 2 );
    const sphere = sphereOf( points );
    expect( sphere.radius ).toBeLessThanOrEqual( r * ( 1 + 1e-9 ) );
    for ( const p of points ) expect( distance( sphere, ...p ) ).toBeLessThanOrEqual( sphere.radius * ( 1 + 1e-9 ) );
} );


// --- Mesh の生成 ------------------------------------------------------

test( "a mesh built from MeshData gets the sphere of its positions", () => {
    const vertices = [];
    for ( const x of [ 0, 2 ] ) for ( const y of [ 0, 2 ] ) for ( const z of [ 0, 2 ] ) vertices.push( x, y, z, 0, 0, 1 );
    const mesh = new Mesh( createGLEnv(), { vtype: "PN", vertices, compute_bounding_sphere: true } );
    expectSphere( mesh.bounding_sphere, [ 1, 1, 1 ], Math.sqrt( 3 ) );
    expect( new Mesh( createGLEnv(), { vtype: "PN", vertices } ).bounding_sphere ).toBeUndefined();
} );


test( "a mesh with normalized SHORT positions decodes them the way the GPU does", () => {
    // -32768 は GPU では -1 に飽和する。飽和させないと中心が -x 側へずれる
    const glenv = createGLEnv();
    const data = new Int16Array( [ 0, 0, 0, /**/ -32768, 0, 0, /**/ 32767, 0, 0 ] );
    const init = new Mesh.Initializer( Mesh.DrawMode.POINTS, 2 );
    init.addAttribute( "a_position", new MeshBuffer( glenv, data ), 3, Mesh.ComponentType.SHORT,
                       { normalized: true, byte_offset: 6 } );
    init.setPositionSource( data );
    const mesh = new Mesh( glenv, init );
    expectSphere( mesh.bounding_sphere, [ 0, 0, 0 ], 1 );
} );


test( "a mesh without a position source has no sphere", () => {
    const glenv = createGLEnv();
    const data = new Float32Array( 9 );
    const init = new Mesh.Initializer( Mesh.DrawMode.TRIANGLES, 3 );
    init.addAttribute( "a_position", new MeshBuffer( glenv, data ), 3, Mesh.ComponentType.FLOAT );
    expect( new Mesh( glenv, init ).bounding_sphere ).toBeUndefined();
} );


test( "a position source view is read from its own byteOffset", () => {
    // view の前に大きな値を置き、buffer の先頭から読むと球が膨らむようにする
    const whole = new Float32Array( [ 1000, 1000, 1000, /**/ 0, 0, 0, /**/ 4, 0, 0, /**/ 0, 3, 0 ] );
    const mesh = meshWithPositions( whole.subarray( 3 ), 3, Mesh.ComponentType.FLOAT );
    expectSphere( mesh.bounding_sphere, [ 2, 1.5, 0 ], 2.5 );
} );


test( "a position source view not aligned to 4 bytes still gives the sphere of its FLOAT positions", () => {
    const buffer = new ArrayBuffer( 2 + 4 * 9 );
    const view = new DataView( buffer, 2 );
    [ 0, 0, 0, /**/ 4, 0, 0, /**/ 0, 3, 0 ].forEach( ( v, i ) => view.setFloat32( 4 * i, v, true ) );
    const mesh = meshWithPositions( new Uint8Array( buffer, 2 ), 3, Mesh.ComponentType.FLOAT );
    expectSphere( mesh.bounding_sphere, [ 2, 1.5, 0 ], 2.5 );
} );


test( "interleaved FLOAT positions are read with the attribute byte_stride and byte_offset", () => {
    // 1 頂点 7 float、位置は 4 byte 目から。位置以外の欄を読んだら球が膨らむようにする
    const data = [];
    for ( const p of [ [ 0, 0, 0 ], [ 4, 0, 0 ], [ 0, 3, 0 ] ] ) data.push( 1000, ...p, 1000, 1000, 1000 );
    const mesh = meshWithPositions( new Float32Array( data ), 3, Mesh.ComponentType.FLOAT,
                                    { byte_stride: 28, byte_offset: 4 } );
    expectSphere( mesh.bounding_sphere, [ 2, 1.5, 0 ], 2.5 );
} );


test( "normalized UNSIGNED_BYTE positions are decoded to [0, 1]", () => {
    // 4 byte 刻みの 4 byte 目は詰め物。読んだら球が変わる値にする
    const data = new Uint8Array( [ 0, 0, 0, 200, /**/ 255, 0, 0, 200, /**/ 0, 255, 255, 200 ] );
    const mesh = meshWithPositions( data, 3, Mesh.ComponentType.UNSIGNED_BYTE, { normalized: true, byte_stride: 4 } );
    // 原点で直角の三角形なので、斜辺 (1, 0, 0)-(0, 1, 1) の中点が中心
    expectSphere( mesh.bounding_sphere, [ 0.5, 0.5, 0.5 ], Math.sqrt( 3 ) / 2 );
} );


test( "normalized BYTE positions saturate -128 to -1", () => {
    const data = new Int8Array( [ -128, 0, 0, 0, /**/ 127, 0, 0, 0 ] );
    const mesh = meshWithPositions( data, 2, Mesh.ComponentType.BYTE, { normalized: true, byte_stride: 4 } );
    expectSphere( mesh.bounding_sphere, [ 0, 0, 0 ], 1 );
} );


test( "non-finite FLOAT positions of a mesh are left out of its sphere", () => {
    const data = new Float32Array( [ 0, 0, 0, /**/ NaN, 0, 0, /**/ 4, 0, 0, /**/ 0, Infinity, 0, /**/ 0, 3, 0 ] );
    expectSphere( meshWithPositions( data, 5, Mesh.ComponentType.FLOAT ).bounding_sphere, [ 2, 1.5, 0 ], 2.5 );
} );


test( "a_position reaching past the end of the source gives no sphere", () => {
    const data = new Float32Array( [ 0, 0, 0, /**/ 4, 0, 0, /**/ 0, 3, 0 ] );
    expect( meshWithPositions( data, 4, Mesh.ComponentType.FLOAT ).bounding_sphere ).toBeUndefined();
    expect( meshWithPositions( data, 3, Mesh.ComponentType.FLOAT, { byte_offset: 4 } ).bounding_sphere ).toBeUndefined();
    // view の外は buffer に残っていても読まない
    const whole = new Float32Array( [ 0, 0, 0, /**/ 4, 0, 0, /**/ 0, 3, 0, /**/ 1000, 0, 0 ] );
    expect( meshWithPositions( whole.subarray( 0, 9 ), 4, Mesh.ComponentType.FLOAT ).bounding_sphere ).toBeUndefined();
} );


// --- Scene.createMesh -------------------------------------------------

function createScene()
{
    const stub = createGLStub();
    const viewer = { camera: { canvas_size: { width: 4, height: 4 } } };
    return new Scene( viewer, createGLEnvStub( stub ) );
}


test( "Scene.createMesh computes the sphere unless compute_bounding_sphere is false", () => {
    const scene = createScene();
    const vertices = [ 0, 0, 0, /**/ 4, 0, 0, /**/ 0, 3, 0 ];
    expectSphere( scene.createMesh( { vtype: "P", vertices } ).bounding_sphere, [ 2, 1.5, 0 ], 2.5, 6 );
    expectSphere( scene.createMesh( { vtype: "P", vertices, compute_bounding_sphere: true } ).bounding_sphere, [ 2, 1.5, 0 ], 2.5, 6 );
    expect( scene.createMesh( { vtype: "P", vertices, compute_bounding_sphere: false } ).bounding_sphere ).toBeUndefined();
} );


test( "Scene.createMesh reads MeshData given as a class instance with getters", () => {
    class Data {
        get vtype() { return "P"; }
        get vertices() { return [ 0, 0, 0, /**/ 4, 0, 0, /**/ 0, 3, 0 ]; }
    }
    expectSphere( createScene().createMesh( new Data() ).bounding_sphere, [ 2, 1.5, 0 ], 2.5, 6 );
} );


test( "Scene.createMesh with a Mesh.Initializer gives no sphere", () => {
    const scene = createScene();
    const init = new Mesh.Initializer( Mesh.DrawMode.POINTS, 3 );
    init.addAttribute( "a_position", new MeshBuffer( scene.glenv, new Float32Array( 9 ) ), 3, Mesh.ComponentType.FLOAT );
    expect( scene.createMesh( init ).bounding_sphere ).toBeUndefined();
} );
