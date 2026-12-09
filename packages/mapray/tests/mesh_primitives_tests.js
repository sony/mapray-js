// Scene のプリミティブメッシュ工場のユニットテスト。
//
// 頂点数・インデックス数は分割数から決まる格子の式で、境界球は各形状の
// 寸法から決まる最小包含球の式で、実装とは独立に期待値を組んで照合する。
// 頂点は Float32 で GPU へ渡すので、半径は Float32 の丸めの分だけずれてよい。
import { createGLStub, StubTexture, StubRenderbuffer, StubFramebuffer } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub } from "./mocks/glenv-stub.js";

global.WebGLTexture      = StubTexture;
global.WebGLRenderbuffer = StubRenderbuffer;
global.WebGLFramebuffer  = StubFramebuffer;

import Scene from "../dist/es/Scene";


// --- ヘルパー ---------------------------------------------------------

/** Scene の構築に必要な分だけの viewer / glenv モックで実 Scene を作る */
function createScene()
{
    const stub = createGLStub();
    const viewer = { camera: { canvas_size: { width: 4, height: 4 } } };
    return new Scene( viewer, createGLEnvStub( stub ) );
}


/** インデックス数 (Mesh 内部の index_data から読む) */
function numIndices( mesh )
{
    return mesh._index_data.num_indices;
}


/** PNT レイアウト (a_position / a_normal が 3 要素、a_texcoord が 2 要素) であることを確認する */
function expectPNTLayout( mesh )
{
    const attrs = mesh.attribute_data;
    expect( attrs["a_position"].num_components ).toBe( 3 );
    expect( attrs["a_normal"].num_components ).toBe( 3 );
    expect( attrs["a_texcoord"].num_components ).toBe( 2 );
}


/** factory を呼んで MeshBuffer へ渡った頂点列 (Float32Array) を返す */
function captureVertices( factory )
{
    const stub = createGLStub();
    const viewer = { camera: { canvas_size: { width: 4, height: 4 } } };
    const scene = new Scene( viewer, createGLEnvStub( stub ) );

    stub.calls.length = 0;
    factory( scene );
    const arrays = stub.calls
        .filter( c => c.name === "bufferSubData" && c.args[1] === 0 && c.args[2] instanceof Float32Array )
        .map( c => c.args[2] );
    expect( arrays.length ).toBe( 1 );
    return arrays[0];
}


/** i 番目の頂点の [x, y, z, nx, ny, nz, u, v] */
function vertexAt( vertices, i )
{
    return Array.from( vertices.slice( i * 8, i * 8 + 8 ) );
}


/** 全頂点のテクスチャ座標が [0, 1] に収まることを確認する */
function expectUVRange( vertices, margin = 0 )
{
    for ( let i = 0; i < vertices.length; i += 8 ) {
        for ( const uv of [vertices[i + 6], vertices[i + 7]] ) {
            expect( uv ).toBeGreaterThanOrEqual( -margin - 1e-6 );
            expect( uv ).toBeLessThanOrEqual( 1 + margin + 1e-6 );
        }
    }
}


/** 全頂点の法線が単位長であることを確認する */
function expectUnitNormals( vertices )
{
    for ( let i = 0; i < vertices.length; i += 8 ) {
        const len = Math.hypot( vertices[i + 3], vertices[i + 4], vertices[i + 5] );
        expect( len ).toBeCloseTo( 1.0, 6 );
    }
}


// --- 直方体 -----------------------------------------------------------

test( "createBoxMesh has 24 vertices, 36 indices and an enclosing sphere", () => {
    const scene = createScene();
    const mesh = scene.createBoxMesh( { width: 2, height: 3, depth: 6 } );

    expect( mesh.num_vertices ).toBe( 24 );
    expect( numIndices( mesh ) ).toBe( 36 );
    expectPNTLayout( mesh );

    // 半径は対角線の半分 = sqrt(2^2 + 3^2 + 6^2) / 2 = 3.5
    expect( Array.from( mesh.bounding_sphere.center ) ).toEqual( [0, 0, 0] );
    expect( mesh.bounding_sphere.radius ).toBeCloseTo( 3.5, 12 );
} );


// --- 平面 -------------------------------------------------------------

test( "createPlaneMesh has 4 vertices with +Z normals", () => {
    const scene = createScene();
    const mesh = scene.createPlaneMesh( { width: 6, height: 8 } );

    expect( mesh.num_vertices ).toBe( 4 );
    expectPNTLayout( mesh );
    expect( numIndices( mesh ) ).toBe( 6 );
    expect( mesh.bounding_sphere.radius ).toBeCloseTo( 5.0, 12 );
} );


// --- 球 ---------------------------------------------------------------

test( "createSphereMesh vertex grid follows the segment counts", () => {
    const scene = createScene();

    const dflt = scene.createSphereMesh();
    // 既定の分割数 32 x 16 -> (32+1) * (16+1)
    expect( dflt.num_vertices ).toBe( 33 * 17 );
    expect( dflt.bounding_sphere.radius ).toBeCloseTo( 1.0, 6 );

    const mesh = scene.createSphereMesh( { radius: 5, width_segments: 8, height_segments: 6 } );
    expect( mesh.num_vertices ).toBe( 9 * 7 );
    // 極の帯は 1 三角形、中間帯は 2 三角形: 8 * (2*6 - 2) = 80 tris
    expect( numIndices( mesh ) ).toBe( 80 * 3 );
    expect( mesh.bounding_sphere.radius ).toBeCloseTo( 5, 6 );
} );


// --- 円柱・円錐 -------------------------------------------------------

test( "createCylinderMesh has a body and two caps", () => {
    const scene = createScene();
    const mesh = scene.createCylinderMesh( { radius_top: 1, radius_bottom: 2, height: 4, radial_segments: 8 } );

    // 胴体 2*(8+1) + 蓋 2*(1 + 8+1)
    expect( mesh.num_vertices ).toBe( 18 + 20 );
    // 胴体 8*2 tris + 蓋 8 tris * 2
    expect( numIndices( mesh ) ).toBe( ( 16 + 16 ) * 3 );
    // 中心 (0, c, 0) から上下の縁までの距離が等しい: 1^2 + (2 - c)^2 = 2^2 + (c + 2)^2 -> c = -3/8
    expect( mesh.bounding_sphere.center[1] ).toBeCloseTo( -0.375, 6 );
    expect( mesh.bounding_sphere.radius ).toBeCloseTo( Math.hypot( 2, 2 - 0.375 ), 6 );
} );


test( "createConeMesh omits the zero-radius top cap", () => {
    const scene = createScene();
    const mesh = scene.createConeMesh( { radius: 2, height: 4, radial_segments: 8 } );

    // 胴体 2*(8+1) + 底の蓋 (1 + 8+1)
    expect( mesh.num_vertices ).toBe( 18 + 10 );
    expect( numIndices( mesh ) ).toBe( ( 16 + 8 ) * 3 );
    // 中心 (0, c, 0) から頂点と底の縁までの距離が等しい: (2 - c)^2 = 2^2 + (c + 2)^2 -> c = -1/2
    expect( mesh.bounding_sphere.center[1] ).toBeCloseTo( -0.5, 6 );
    expect( mesh.bounding_sphere.radius ).toBeCloseTo( 2.5, 6 );
} );


// --- トーラス ---------------------------------------------------------

test( "createTorusMesh vertex grid and sphere follow radius + tube", () => {
    const scene = createScene();
    const mesh = scene.createTorusMesh( { radius: 10, tube: 2, radial_segments: 6, tubular_segments: 12 } );

    expect( mesh.num_vertices ).toBe( 7 * 13 );
    expect( numIndices( mesh ) ).toBe( 6 * 12 * 2 * 3 );
    expect( mesh.bounding_sphere.radius ).toBeCloseTo( 12.0, 12 );
} );


// --- 法線 -------------------------------------------------------------

test( "factory meshes have unit-length normals", () => {
    // 頂点列は MeshBuffer へ渡した型配列を記録から読み戻せないため、
    // バッファへ渡る前の値を bufferSubData の呼び出し記録から検査する
    const stub = createGLStub();
    const viewer = { camera: { canvas_size: { width: 4, height: 4 } } };
    const scene = new Scene( viewer, createGLEnvStub( stub ) );

    stub.calls.length = 0;
    scene.createSphereMesh( { width_segments: 6, height_segments: 4 } );
    scene.createTorusMesh( { radial_segments: 4, tubular_segments: 6 } );
    scene.createConeMesh( { radial_segments: 5 } );

    const vertex_arrays = stub.calls
        .filter( c => c.name === "bufferSubData" && c.args[1] === 0 && c.args[2] instanceof Float32Array )
        .map( c => c.args[2] );
    expect( vertex_arrays.length ).toBe( 3 );
    for ( const vertices of vertex_arrays ) {
        expectUnitNormals( vertices );
    }
} );


// --- テクスチャ座標 (Three.js のレイアウトと同じ。v = 1 が上端) --------

function expectVertex( actual, expected )
{
    expect( actual.length ).toBe( expected.length );
    actual.forEach( ( a, k ) => expect( a ).toBeCloseTo( expected[k], 6 ) );
}


test( "createBoxMesh texcoords follow BoxGeometry per face", () => {
    const v = captureVertices( scene => scene.createBoxMesh( { width: 2, height: 4, depth: 6 } ) );
    expectUVRange( v );

    // +X 面: u は -Z 向き、v は +Y 向き。頂点 0 は (+1, -2, -3) -> u = 1, v = 0
    expectVertex( vertexAt( v, 0 ), [1, -2, -3,  1, 0, 0,  1, 0] );
    // +Y 面: u は +X 向き、v は -Z 向き。頂点 2 (8 + 2) は (+1, 2, +3) -> u = 1, v = 0
    expectVertex( vertexAt( v, 10 ), [1, 2, 3,  0, 1, 0,  1, 0] );
    // +Z 面: u は +X 向き、v は +Y 向き。頂点 0 (16) は (-1, -2, 3) -> (0, 0)
    expectVertex( vertexAt( v, 16 ), [-1, -2, 3,  0, 0, 1,  0, 0] );
    // -Z 面: u は -X 向き、v は +Y 向き。頂点 1 (21) は (-1, 2, -3) -> u = 1, v = 1
    expectVertex( vertexAt( v, 21 ), [-1, 2, -3,  0, 0, -1,  1, 1] );
} );


test( "createPlaneMesh texcoords map +X to u and +Y to v", () => {
    const v = captureVertices( scene => scene.createPlaneMesh( { width: 6, height: 8 } ) );
    expectVertex( vertexAt( v, 0 ), [-3, -4, 0,  0, 0, 1,  0, 0] );
    expectVertex( vertexAt( v, 2 ), [ 3,  4, 0,  0, 0, 1,  1, 1] );
} );


test( "createSphereMesh texcoords follow SphereGeometry including the pole offset", () => {
    const v = captureVertices( scene => scene.createSphereMesh( { radius: 2, width_segments: 4, height_segments: 2 } ) );
    // 極の u のずれ (0.5 / ws) だけ範囲が [0, 1] からはみ出す (Three.js も同じ)
    expectUVRange( v, 0.125 );

    // 北極 (iy = 0) の u は 0.5 / ws = 0.125 ずれ、v = 1
    expectVertex( vertexAt( v, 0 ).slice( 6 ), [0.125, 1] );
    expectVertex( vertexAt( v, 4 ).slice( 6 ), [1.125, 1] );
    // 赤道 (iy = 1) の ix = 1: phi = 90 度 -> (0, 0, 2)、u = 0.25、v = 0.5
    expectVertex( vertexAt( v, 6 ), [0, 0, 2,  0, 0, 1,  0.25, 0.5] );
    // 南極 (iy = 2) は u が -0.125 ずれ、v = 0
    expectVertex( vertexAt( v, 10 ).slice( 6 ), [-0.125, 0] );
} );


test( "createCylinderMesh texcoords follow CylinderGeometry body and caps", () => {
    const v = captureVertices( scene => scene.createCylinderMesh( { radius_top: 1, radius_bottom: 2, height: 4, radial_segments: 4 } ) );
    expectUVRange( v );

    // 胴体: 上端 (iy = 0) は v = 1、下端は v = 0。u = ix / rs
    expectVertex( vertexAt( v, 1 ).slice( 6 ), [0.25, 1] );
    expectVertex( vertexAt( v, 5 + 3 ).slice( 6 ), [0.75, 0] );

    // 上蓋: 中心 (0.5, 0.5)、ix = 1 は theta = 90 度 -> (0.5, 1.0)
    expectVertex( vertexAt( v, 10 ).slice( 6 ), [0.5, 0.5] );
    expectVertex( vertexAt( v, 12 ).slice( 6 ), [0.5, 1.0] );
    // 下蓋は v が反転: ix = 1 -> (0.5, 0.0)
    expectVertex( vertexAt( v, 16 ).slice( 6 ), [0.5, 0.5] );
    expectVertex( vertexAt( v, 18 ).slice( 6 ), [0.5, 0.0] );
} );


test( "createConeMesh texcoords are cylinder texcoords without a top cap", () => {
    const v = captureVertices( scene => scene.createConeMesh( { radius: 2, height: 4, radial_segments: 4 } ) );
    expectUVRange( v );
    expectVertex( vertexAt( v, 0 ).slice( 6 ), [0, 1] );
    // 底蓋の中心と ix = 0 の縁 (theta = 0 -> u = 1, v = 0.5)
    expectVertex( vertexAt( v, 10 ).slice( 6 ), [0.5, 0.5] );
    expectVertex( vertexAt( v, 11 ).slice( 6 ), [1, 0.5] );
} );


test( "createTorusMesh texcoords are (i / tubular, j / radial)", () => {
    const v = captureVertices( scene => scene.createTorusMesh( { radius: 10, tube: 2, radial_segments: 6, tubular_segments: 12 } ) );
    expectUVRange( v );

    expectVertex( vertexAt( v, 0 ).slice( 6 ), [0, 0] );
    // j = 3, i = 6 -> 3 * 13 + 6
    expectVertex( vertexAt( v, 45 ).slice( 6 ), [0.5, 0.5] );
    expectVertex( vertexAt( v, 6 * 13 + 12 ).slice( 6 ), [1, 1] );
} );


// 分割数は JSDoc の条件 (整数・下限) を破ったときの形を決めていない。例外や無限ループにならないことだけを確かめる
test.each( [ NaN, 0, 2.5, -1 ] )( "primitive factories return a mesh for %p segments without throwing or hanging", ( n ) => {
    const scene = createScene();
    expect( () => scene.createSphereMesh( { width_segments: n, height_segments: n } ) ).not.toThrow();
    expect( () => scene.createCylinderMesh( { radial_segments: n } ) ).not.toThrow();
    expect( () => scene.createConeMesh( { radial_segments: n } ) ).not.toThrow();
    expect( () => scene.createTorusMesh( { radial_segments: n, tubular_segments: n } ) ).not.toThrow();
} );
