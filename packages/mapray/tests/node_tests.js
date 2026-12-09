// シーングラフの Node と Scene.addNode / removeNode のユニットテスト。
//
// world 行列の合成値は、実装の合成経路を使わずに GeoMath で T・R・S を
// 個別に組んで期待値を作る。dirty キャッシュは GeoMath.mul_AA の呼び出し
// 回数 (行列合成回数) で検証する。
import { createGLStub, StubTexture, StubRenderbuffer, StubFramebuffer } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub } from "./mocks/glenv-stub.js";

global.WebGLTexture      = StubTexture;
global.WebGLRenderbuffer = StubRenderbuffer;
global.WebGLFramebuffer  = StubFramebuffer;

import GeoMath from "../dist/es/GeoMath";
import Orientation from "../dist/es/Orientation";
import Node from "../dist/es/Node";
import Scene from "../dist/es/Scene";
import * as animation from "../dist/es/animation/animation";
import { withLogger, collectLogs } from "./helpers/logs";

const Time          = animation.Time;
const Type          = animation.Type;
const Updater       = animation.Updater;
const ConstantCurve = animation.ConstantCurve;


// --- ヘルパー ---------------------------------------------------------

/** Scene の構築に必要な分だけの viewer / glenv モックで実 Scene を作る */
function createScene()
{
    const stub = createGLStub();
    const viewer = { camera: { canvas_size: { width: 4, height: 4 } } };
    return new Scene( viewer, createGLEnvStub( stub ) );
}


/** T・R・S を個別の行列として組んで合成する (実装の合成形とは独立) */
function composeTrs( position, quaternion, scale )
{
    const t = GeoMath.setIdentity( GeoMath.createMatrix() );
    t[12] = position[0];
    t[13] = position[1];
    t[14] = position[2];

    const r = GeoMath.quat_to_matrix( [1, 1, 1], quaternion, GeoMath.createMatrix() );

    const s = GeoMath.setIdentity( GeoMath.createMatrix() );
    s[0]  = scale[0];
    s[5]  = scale[1];
    s[10] = scale[2];

    const rs = GeoMath.mul_AA( r, s, GeoMath.createMatrix() );
    return GeoMath.mul_AA( t, rs, GeoMath.createMatrix() );
}


/** 要素ごとの相対誤差で行列を比較する */
function expectMatrixNear( actual, expected, rel = 1e-9 )
{
    for ( let i = 0; i < 16; ++i ) {
        const tol = Math.max( 1.0, Math.abs( expected[i] ) ) * rel;
        expect( Math.abs( actual[i] - expected[i] ) ).toBeLessThanOrEqual( tol );
    }
}


const IDENTITY = GeoMath.setIdentity( GeoMath.createMatrix() );


// --- 既定状態 ---------------------------------------------------------

test( "a new node is anonymous, visible and has the identity transform", () => {
    const node = new Node();

    expect( node.name ).toBe( "" );
    expect( node.visible ).toBe( true );
    expect( node.parent ).toBeNull();
    expect( node.children ).toHaveLength( 0 );

    expect( node.getLocalPosition( GeoMath.createVector3() ) ).toEqual( GeoMath.createVector3( [0, 0, 0] ) );
    expect( node.getLocalQuaternion( GeoMath.createVector4() ) ).toEqual( GeoMath.createVector4( [0, 0, 0, 1] ) );
    expect( node.getLocalScale( GeoMath.createVector3() ) ).toEqual( GeoMath.createVector3( [1, 1, 1] ) );
    expect( node.getLocalMatrix( GeoMath.createMatrix() ) ).toEqual( IDENTITY );
} );


test( "setName and setVisible update the properties", () => {
    const node = new Node();
    node.setName( "wheel" );
    node.setVisible( false );

    expect( node.name ).toBe( "wheel" );
    expect( node.visible ).toBe( false );
} );


test( "setLocalQuaternion stores the quaternion as given and normalizes it for the local matrix", () => {
    const node = new Node();
    node.setLocalQuaternion( [0, 0, 0, 2] );

    expect( node.getLocalQuaternion( GeoMath.createVector4() ) ).toEqual( GeoMath.createVector4( [0, 0, 0, 2] ) );
    expect( node.getLocalMatrix( GeoMath.createMatrix() ) ).toEqual( IDENTITY );
} );


/** ログを集める viewer を持つ実 Scene に node を足す */
function addToLoggingScene( node )
{
    const stub = createGLStub();
    const viewer = withLogger( { camera: { canvas_size: { width: 4, height: 4 } } } );
    const logs = collectLogs( viewer );
    const scene = new Scene( viewer, { context: stub.gl } );
    scene.addNode( node );
    return logs;
}


test.each( [
    [ "zero",      [ 0, 0, 0, 0 ] ],
    [ "NaN",       [ NaN, 0, 0, 1 ] ],
    [ "infinite",  [ 0, Infinity, 0, 1 ] ],
] )( "a %s local quaternion is kept, drawn as no rotation and logged once", ( _label, quaternion ) => {
    const node = new Node();
    node.setLocalPosition( [ 1, 2, 3 ] );
    node.setLocalQuaternion( quaternion );
    const logs = addToLoggingScene( node );

    const matrix = node.getLocalMatrix( GeoMath.createMatrix() );
    node.setLocalQuaternion( quaternion );
    node.getLocalMatrix( GeoMath.createMatrix() );

    expect( Array.from( node.getLocalQuaternion( GeoMath.createVector4() ) ) ).toEqual( quaternion );
    const expected = GeoMath.setIdentity( GeoMath.createMatrix() );
    expected[12] = 1; expected[13] = 2; expected[14] = 3;
    expect( matrix ).toEqual( expected );
    expect( logs.map( item => [ item.code, item.level, item.source, item.feature, item.target ] ) )
        .toEqual( [ [ "invalid_value", "warning", "rendering", "Node.setLocalQuaternion()", node ] ] );
} );


test( "a local quaternion fixed and broken again logs the warning again", () => {
    const node = new Node();
    const logs = addToLoggingScene( node );

    node.setLocalQuaternion( [ 0, 0, 0, 0 ] );
    node.getLocalMatrix( GeoMath.createMatrix() );
    node.setLocalQuaternion( [ 0, 0, 0, 1 ] );
    node.getLocalMatrix( GeoMath.createMatrix() );
    node.setLocalQuaternion( [ 0, 0, 0, 0 ] );
    node.getLocalMatrix( GeoMath.createMatrix() );

    expect( logs.map( item => item.feature ) ).toEqual( [ "Node.setLocalQuaternion()", "Node.setLocalQuaternion()" ] );
} );


test( "a quaternion with components above 1e155 is normalized without overflow", () => {
    const node = new Node();
    node.setLocalQuaternion( [ 0, 0, 0, 1e200 ] );

    expect( node.getLocalMatrix( GeoMath.createMatrix() ) ).toEqual( IDENTITY );
} );


test.each( [
    [ "NaN position",         "setLocalPosition", [ NaN, 2, 3 ],      [ 0, 2, 3 ], [ 1, 1, 1 ],  "Node.setLocalPosition()" ],
    [ "infinite position",    "setLocalPosition", [ 1, -Infinity, 3 ], [ 1, 0, 3 ], [ 1, 1, 1 ],  "Node.setLocalPosition()" ],
    [ "NaN scale",            "setLocalScale",    [ 2, NaN, 4 ],      [ 0, 0, 0 ], [ 2, 1, 4 ],  "Node.setLocalScale()" ],
    [ "infinite scale",       "setLocalScale",    [ Infinity, 3, 4 ], [ 0, 0, 0 ], [ 1, 3, 4 ],  "Node.setLocalScale()" ],
] )( "a local %s is kept, drawn with the default component and logged once", ( _label, setter, value, position, scale, feature ) => {
    const node = new Node();
    node[setter]( value );
    const logs = addToLoggingScene( node );

    const matrix = node.getLocalMatrix( GeoMath.createMatrix() );
    node[setter]( value );
    node.getLocalMatrix( GeoMath.createMatrix() );

    const getter = setter === "setLocalPosition" ? "getLocalPosition" : "getLocalScale";
    expect( Array.from( node[getter]( GeoMath.createVector3() ) ) ).toEqual( value );
    expectMatrixNear( matrix, composeTrs( position, [ 0, 0, 0, 1 ], scale ) );
    expect( logs.map( item => [ item.code, item.level, item.source, item.feature, item.target ] ) )
        .toEqual( [ [ "invalid_value", "warning", "rendering", feature, node ] ] );
} );


test( "a local position or scale fixed and broken again logs the warning again", () => {
    const node = new Node();
    const logs = addToLoggingScene( node );

    for ( const value of [ NaN, 1, NaN ] ) {
        node.setLocalPosition( [ value, 0, 0 ] );
        node.setLocalScale( [ value, 1, 1 ] );
        node.getLocalMatrix( GeoMath.createMatrix() );
    }

    expect( logs.map( item => item.feature ) ).toEqual( [
        "Node.setLocalScale()", "Node.setLocalPosition()", "Node.setLocalScale()", "Node.setLocalPosition()",
    ] );
} );


test( "a zero or negative local scale is drawn as given without a warning", () => {
    const node = new Node();
    const logs = addToLoggingScene( node );
    node.setLocalScale( [ 0, -2, 1 ] );

    expectMatrixNear( node.getLocalMatrix( GeoMath.createMatrix() ), composeTrs( [ 0, 0, 0 ], [ 0, 0, 0, 1 ], [ 0, -2, 1 ] ) );
    expect( logs ).toEqual( [] );
} );


test( "a NaN position driven by the animation entry is drawn as 0 and logged", () => {
    const node = new Node();
    const logs = addToLoggingScene( node );
    const updater = new Updater();
    node.animation.bind( "position", updater, new ConstantCurve( Type.find( "vector3" ), GeoMath.createVector3( [ NaN, 5, 6 ] ) ) );
    updater.update( Time.fromNumber( 0 ) );

    expectMatrixNear( node.getLocalMatrix( GeoMath.createMatrix() ), composeTrs( [ 0, 5, 6 ], [ 0, 0, 0, 1 ], [ 1, 1, 1 ] ) );
    expect( logs.map( item => item.feature ) ).toEqual( [ "Node.setLocalPosition()" ] );
} );

test( "setters copy the given vectors", () => {
    const node = new Node();
    const position = GeoMath.createVector3( [1, 2, 3] );
    node.setLocalPosition( position );
    position[0] = 99;

    expect( node.getLocalPosition( GeoMath.createVector3() )[0] ).toBe( 1 );
} );


// --- 木の操作 ---------------------------------------------------------

test( "addChild reparents a node that already has a parent", () => {
    const parent1 = new Node();
    const parent2 = new Node();
    const child = new Node();

    parent1.addChild( child );
    expect( child.parent ).toBe( parent1 );
    expect( parent1.children ).toContain( child );

    parent2.addChild( child );
    expect( child.parent ).toBe( parent2 );
    expect( parent2.children ).toContain( child );
    expect( parent1.children ).toHaveLength( 0 );
} );


test( "removeChild detaches the subtree", () => {
    const parent = new Node();
    const child = new Node();
    parent.addChild( child );

    parent.removeChild( child );
    expect( child.parent ).toBeNull();
    expect( parent.children ).toHaveLength( 0 );
} );


test( "a node removed from a scene can be added to a scene again", () => {
    const scene = createScene();
    const node = new Node();

    scene.addNode( node );
    expect( scene.root.children ).toContain( node );

    scene.removeNode( node );
    expect( scene.root.children ).toHaveLength( 0 );

    // 所有権が解放されているので再追加できる
    expect( () => scene.addNode( node ) ).not.toThrow();
} );


test( "addChild rejects a cycle", () => {
    const parent = new Node();
    const child = new Node();
    const grandchild = new Node();
    parent.addChild( child );
    child.addChild( grandchild );

    expect( () => parent.addChild( parent ) ).toThrow( "ancestor" );
    expect( () => child.addChild( parent ) ).toThrow( "ancestor" );
    expect( () => grandchild.addChild( parent ) ).toThrow( "ancestor" );
} );


test( "removeChild ignores a node that is not a child", () => {
    const parent = new Node();
    const child = new Node();
    const stranger = new Node();
    parent.addChild( child );

    expect( () => parent.removeChild( stranger ) ).not.toThrow();
    expect( parent.children ).toEqual( [ child ] );
    expect( stranger.parent ).toBeNull();
} );


// --- Scene への接続 ---------------------------------------------------

test( "Scene.root is an anonymous node with the identity world matrix", () => {
    const scene = createScene();

    expect( scene.root ).toBeInstanceOf( Node );
    expect( scene.root.name ).toBe( "" );
    expect( scene.root.parent ).toBeNull();
    expect( scene.root.getWorldMatrix( GeoMath.createMatrix() ) ).toEqual( IDENTITY );
} );


test( "Scene.addNode moves a node that already has a parent under the root, as root.addChild does", () => {
    const scene = createScene();
    const parent = new Node();
    const child = new Node();
    scene.addNode( parent );
    parent.addChild( child );

    scene.addNode( child );
    expect( child.parent ).toBe( scene.root );
    expect( parent.children ).toEqual( [] );
    expect( scene.root.children ).toEqual( [ parent, child ] );

    const loose_parent = new Node();
    const loose_child = new Node();
    loose_parent.addChild( loose_child );
    scene.addNode( loose_child );
    expect( loose_child.parent ).toBe( scene.root );
    expect( loose_parent.children ).toEqual( [] );
} );


test( "Scene.addNode rejects a node owned by another scene", () => {
    const scene1 = createScene();
    const scene2 = createScene();
    const node = new Node();
    scene2.addNode( node );

    expect( () => scene1.addNode( node ) ).toThrow( "node belongs to another Scene" );
    expect( () => scene1.addNode( scene2.root ) ).toThrow( "cannot reparent the root node of a Scene" );
    expect( node.parent ).toBe( scene2.root );
} );


test( "addChild rejects a node connected to another scene", () => {
    const scene1 = createScene();
    const scene2 = createScene();
    const node1 = new Node();
    const node2 = new Node();
    scene1.addNode( node1 );
    scene2.addNode( node2 );
    const child2 = new Node();
    node2.addChild( child2 );

    expect( () => node1.addChild( child2 ) ).toThrow( "another Scene" );
} );


test( "getWorldMatrix throws on a tree that is not connected to a scene", () => {
    const scene = createScene();
    const node = new Node();

    expect( () => node.getWorldMatrix( GeoMath.createMatrix() ) ).toThrow( "not connected" );

    scene.addNode( node );
    expect( () => node.getWorldMatrix( GeoMath.createMatrix() ) ).not.toThrow();

    scene.removeNode( node );
    expect( () => node.getWorldMatrix( GeoMath.createMatrix() ) ).toThrow( "not connected" );
} );


test( "addChild connects the subtree of a connected parent", () => {
    const scene = createScene();
    const parent = new Node();
    const child = new Node();
    const grandchild = new Node();
    child.addChild( grandchild );

    scene.addNode( parent );
    parent.addChild( child );

    // 接続済みなら getWorldMatrix が使える (未接続なら throw)
    expect( () => grandchild.getWorldMatrix( GeoMath.createMatrix() ) ).not.toThrow();
} );


// --- world 行列の合成 -------------------------------------------------

test( "getWorldMatrix composes local transforms from the root", () => {
    const scene = createScene();
    const parent = new Node();
    const child = new Node();
    scene.addNode( parent );
    parent.addChild( child );

    const parent_q = GeoMath.rotation_quat( [0, 0, 1], 30, GeoMath.createVector4() );
    const child_q = GeoMath.rotation_quat( [1, 2, -1], -70, GeoMath.createVector4() );

    parent.setLocalPosition( [10, -20, 30] );
    parent.setLocalQuaternion( parent_q );
    parent.setLocalScale( [2, 2, 2] );

    child.setLocalPosition( [-1, 2, 3] );
    child.setLocalQuaternion( child_q );
    child.setLocalScale( [1, 3, 0.5] );

    const expected_parent = composeTrs( [10, -20, 30], parent_q, [2, 2, 2] );
    const expected_child = GeoMath.mul_AA(
        expected_parent,
        composeTrs( [-1, 2, 3], child_q, [1, 3, 0.5] ),
        GeoMath.createMatrix() );

    expectMatrixNear( parent.getLocalMatrix( GeoMath.createMatrix() ), expected_parent, 1e-12 );
    expectMatrixNear( parent.getWorldMatrix( GeoMath.createMatrix() ), expected_parent, 1e-12 );
    expectMatrixNear( child.getWorldMatrix( GeoMath.createMatrix() ), expected_child, 1e-12 );
} );


// --- dirty キャッシュ -------------------------------------------------

test( "world matrices are cached until a local transform changes", () => {
    const scene = createScene();
    const parent = new Node();
    const a = new Node();
    const b = new Node();
    scene.addNode( parent );
    parent.addChild( a );
    parent.addChild( b );

    parent.setLocalPosition( [7, 8, 9] );
    a.setLocalPosition( [1, 2, 3] );
    b.setLocalPosition( [4, 5, 6] );

    const dst = GeoMath.createMatrix();
    a.getWorldMatrix( dst );
    b.getWorldMatrix( dst );

    const spy = jest.spyOn( GeoMath, "mul_AA" );
    try {
        // 変化が無ければ合成は起きない
        a.getWorldMatrix( dst );
        b.getWorldMatrix( dst );
        expect( spy ).toHaveBeenCalledTimes( 0 );

        // 自分を変えたら自分だけ合成し直す。兄弟は再計算されない
        a.setLocalPosition( [10, 2, 3] );
        a.getWorldMatrix( dst );
        expect( spy ).toHaveBeenCalledTimes( 1 );
        expect( dst[12] ).toBeCloseTo( 17, 12 );

        b.getWorldMatrix( dst );
        expect( spy ).toHaveBeenCalledTimes( 1 );
    }
    finally {
        spy.mockRestore();
    }
} );


test( "a parent transform change propagates to children but not to other subtrees", () => {
    const scene = createScene();
    const parent = new Node();
    const a = new Node();
    const b = new Node();
    const uncle = new Node();
    scene.addNode( parent );
    scene.addNode( uncle );
    parent.addChild( a );
    parent.addChild( b );

    a.setLocalPosition( [1, 2, 3] );
    uncle.setLocalPosition( [100, 0, 0] );

    const dst = GeoMath.createMatrix();
    a.getWorldMatrix( dst );
    b.getWorldMatrix( dst );
    uncle.getWorldMatrix( dst );

    const spy = jest.spyOn( GeoMath, "mul_AA" );
    try {
        parent.setLocalPosition( [0, 0, 100] );

        // 親と自分の 2 回の合成で子の world が変わる
        a.getWorldMatrix( dst );
        expect( spy ).toHaveBeenCalledTimes( 2 );
        expect( dst[12] ).toBeCloseTo( 1, 12 );
        expect( dst[13] ).toBeCloseTo( 2, 12 );
        expect( dst[14] ).toBeCloseTo( 103, 12 );

        // 兄弟は次に読まれたときに 1 回だけ合成し直す
        b.getWorldMatrix( dst );
        expect( spy ).toHaveBeenCalledTimes( 3 );
        expect( dst[14] ).toBeCloseTo( 100, 12 );

        // 別の部分木は再計算されない
        uncle.getWorldMatrix( dst );
        expect( spy ).toHaveBeenCalledTimes( 3 );
    }
    finally {
        spy.mockRestore();
    }
} );


test( "updateWorldMatrices resolves the whole tree top-down", () => {
    const scene = createScene();
    const parent = new Node();
    const child = new Node();
    scene.addNode( parent );
    parent.addChild( child );

    parent.setLocalPosition( [5, 6, 7] );
    child.setLocalPosition( [1, 1, 1] );

    scene.root.updateWorldMatrices();

    const spy = jest.spyOn( GeoMath, "mul_AA" );
    try {
        const dst = GeoMath.createMatrix();
        child.getWorldMatrix( dst );
        expect( spy ).toHaveBeenCalledTimes( 0 );
        expect( dst[12] ).toBeCloseTo( 6, 12 );
    }
    finally {
        spy.mockRestore();
    }
} );


// --- getWorldVisible ----------------------------------------------------

test( "getWorldVisible is the AND of the ancestors' visible flags", () => {
    const parent = new Node();
    const child = new Node();
    const grandchild = new Node();
    parent.addChild( child );
    child.addChild( grandchild );

    expect( grandchild.getWorldVisible() ).toBe( true );

    parent.setVisible( false );
    expect( child.visible ).toBe( true );
    expect( child.getWorldVisible() ).toBe( false );
    expect( grandchild.getWorldVisible() ).toBe( false );

    parent.setVisible( true );
    grandchild.setVisible( false );
    expect( child.getWorldVisible() ).toBe( true );
    expect( grandchild.getWorldVisible() ).toBe( false );
} );


// --- setLocalMatrix ---------------------------------------------------

test( "setLocalMatrix decomposes a TRS matrix and the components round-trip", () => {
    const node = new Node();

    const q = GeoMath.rotation_quat( [1, 2, 3], 40, GeoMath.createVector4() );
    const matrix = composeTrs( [5, -6, 7], q, [2, 3, 4] );

    node.setLocalMatrix( matrix );

    const position = node.getLocalPosition( GeoMath.createVector3() );
    expect( position[0] ).toBeCloseTo( 5, 12 );
    expect( position[1] ).toBeCloseTo( -6, 12 );
    expect( position[2] ).toBeCloseTo( 7, 12 );

    const scale = node.getLocalScale( GeoMath.createVector3() );
    expect( scale[0] ).toBeCloseTo( 2, 12 );
    expect( scale[1] ).toBeCloseTo( 3, 12 );
    expect( scale[2] ).toBeCloseTo( 4, 12 );

    // 四元数は符号の自由度があるため、向きを揃えてから比較する
    const quaternion = node.getLocalQuaternion( GeoMath.createVector4() );
    const sign = GeoMath.dot4( quaternion, q ) < 0 ? -1 : 1;
    for ( let i = 0; i < 4; ++i ) {
        expect( sign * quaternion[i] ).toBeCloseTo( q[i], 12 );
    }

    expectMatrixNear( node.getLocalMatrix( GeoMath.createMatrix() ), matrix, 1e-12 );
} );


test( "setLocalOrientation matches the rotation of Orientation.getTransformMatrix", () => {
    const node = new Node();
    const orientation = new Orientation( 30, 10, 5 );
    node.setLocalOrientation( orientation );

    const expected = orientation.getTransformMatrix( [1, 1, 1], GeoMath.createMatrix() );
    expectMatrixNear( node.getLocalMatrix( GeoMath.createMatrix() ), expected, 1e-12 );
} );


test( "setLocalMatrix rejects a matrix with shear", () => {
    const node = new Node();

    const sheared = GeoMath.setIdentity( GeoMath.createMatrix() );
    sheared[4] = 0.5;   // Y 列を X 方向へ傾ける
    expect( () => node.setLocalMatrix( sheared ) ).toThrow( "shear" );

    const projective = GeoMath.setIdentity( GeoMath.createMatrix() );
    projective[3] = 0.1;   // 最下行が [0,0,0,1] でない
    expect( () => node.setLocalMatrix( projective ) ).toThrow( "TRS" );
} );


// --- アニメーション ----------------------------------------------------

test( "animation entries drive the local TRS through the setters", () => {
    const node = new Node();
    const updater = new Updater();

    const vector3 = Type.find( "vector3" );
    const vector4 = Type.find( "vector4" );

    const q = GeoMath.rotation_quat( [0, 1, 0], 90, GeoMath.createVector4() );

    node.animation.bind( "position", updater, new ConstantCurve( vector3, GeoMath.createVector3( [1, 2, 3] ) ) );
    node.animation.bind( "orientation", updater, new ConstantCurve( vector4, q ) );
    node.animation.bind( "scale", updater, new ConstantCurve( vector3, GeoMath.createVector3( [2, 2, 2] ) ) );

    updater.update( Time.fromNumber( 0 ) );

    expect( node.getLocalPosition( GeoMath.createVector3() ) ).toEqual( GeoMath.createVector3( [1, 2, 3] ) );
    expect( node.getLocalScale( GeoMath.createVector3() ) ).toEqual( GeoMath.createVector3( [2, 2, 2] ) );

    const quaternion = node.getLocalQuaternion( GeoMath.createVector4() );
    for ( let i = 0; i < 4; ++i ) {
        expect( quaternion[i] ).toBeCloseTo( q[i], 12 );
    }
} );


test( "the orientation entry accepts heading/tilt/roll as vector3", () => {
    const node = new Node();
    const updater = new Updater();
    const vector3 = Type.find( "vector3" );

    node.animation.bind( "orientation", updater,
                         new ConstantCurve( vector3, GeoMath.createVector3( [30, 10, 5] ) ) );
    updater.update( Time.fromNumber( 0 ) );

    const expected = new Orientation( 30, 10, 5 ).getTransformMatrix( [1, 1, 1], GeoMath.createMatrix() );
    expectMatrixNear( node.getLocalMatrix( GeoMath.createMatrix() ), expected, 1e-12 );
} );


// --- 鏡像 (負のスケール) ---------------------------------------------------

test( "world_mirrored is true when the world matrix has a negative determinant, and cancels over two mirrors", () => {
    const scene = createScene();
    const tmp = GeoMath.createMatrix();
    const mirrored = new Node();
    mirrored.setLocalScale( [ -1, 1, 1 ] );
    const twice = new Node();
    twice.setLocalScale( [ -1, -1, -1 ] );
    mirrored.addChild( twice );
    const rotated = new Node();
    rotated.setLocalQuaternion( [ 0, Math.SQRT1_2, 0, Math.SQRT1_2 ] );
    rotated.setLocalScale( [ 2, 3, 4 ] );
    scene.addNode( mirrored );
    scene.addNode( rotated );
    for ( const node of [ mirrored, twice, rotated ] ) node.getWorldMatrix( tmp );

    expect( mirrored.world_mirrored ).toBe( true );
    // 親 (-1, 1, 1) × 子 (-1, -1, -1) = 行列式は正
    expect( twice.world_mirrored ).toBe( false );
    expect( rotated.world_mirrored ).toBe( false );
    expect( GeoMath.isMirrored( GeoMath.setIdentity( tmp ) ) ).toBe( false );
} );


test( "GeoMath.isMirrored follows the determinant sign of the 3x3 part and ignores the translation", () => {
    const m = GeoMath.setIdentity( GeoMath.createMatrix() );
    m[12] = -100; m[13] = -200; m[14] = -300;
    expect( GeoMath.isMirrored( m ) ).toBe( false );
    // 軸の入れ替え (奇置換) は鏡像、偶置換は鏡像でない
    const swap_xy = GeoMath.createMatrix( [ 0, 1, 0, 0,  1, 0, 0, 0,  0, 0, 1, 0,  0, 0, 0, 1 ] );
    expect( GeoMath.isMirrored( swap_xy ) ).toBe( true );
    const cycle = GeoMath.createMatrix( [ 0, 1, 0, 0,  0, 0, 1, 0,  1, 0, 0, 0,  0, 0, 0, 1 ] );
    expect( GeoMath.isMirrored( cycle ) ).toBe( false );
    // 回転 (非対角) × 負のスケール
    const c = Math.cos( 0.7 ), s = Math.sin( 0.7 );
    const rot_mirror = GeoMath.createMatrix( [ -c, -s, 0, 0,  -s, c, 0, 0,  0, 0, 2, 0,  5, 6, 7, 1 ] );
    expect( GeoMath.isMirrored( rot_mirror ) ).toBe( true );
    const rot = GeoMath.createMatrix( [ c, s, 0, 0,  -s, c, 0, 0,  0, 0, 2, 0,  5, 6, 7, 1 ] );
    expect( GeoMath.isMirrored( rot ) ).toBe( false );
} );
