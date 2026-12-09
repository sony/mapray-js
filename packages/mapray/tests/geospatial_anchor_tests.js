// GeospatialAnchor のユニットテスト。
//
// world 行列は「絶対高度化した position の MLOCS→GOCS 変換 × orientation の
// 回転 × scale」であることを、テスト内で GeoMath から独立に組んだ期待行列と
// 照合する。標高の再評価は行列合成回数 (GeoMath.mul_AA) で検証する。
import { createGLStub, StubTexture, StubRenderbuffer, StubFramebuffer } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub } from "./mocks/glenv-stub.js";

global.WebGLTexture      = StubTexture;
global.WebGLRenderbuffer = StubRenderbuffer;
global.WebGLFramebuffer  = StubFramebuffer;

import GeoMath, { GeoPoint, Orientation } from "../dist/es/GeoMath";
import AltitudeMode from "../dist/es/AltitudeMode";
import Node from "../dist/es/Node";
import GeospatialAnchor from "../dist/es/GeospatialAnchor";
import Scene from "../dist/es/Scene";
import * as animation from "../dist/es/animation/animation";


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


/** 要素ごとの相対誤差で行列を比較する (GOCS の並進は 1e7 m 級) */
function expectMatrixNear( actual, expected, rel = 1e-9 )
{
    for ( let i = 0; i < 16; ++i ) {
        const tol = Math.max( 1.0, Math.abs( expected[i] ) ) * rel;
        expect( Math.abs( actual[i] - expected[i] ) ).toBeLessThanOrEqual( tol );
    }
}


// --- 既定状態と setter ------------------------------------------------

test( "a new anchor is at (0, 0, 0) with the absolute altitude mode", () => {
    const anchor = new GeospatialAnchor();

    const position = anchor.getPosition( new GeoPoint() );
    expect( position.longitude ).toBe( 0 );
    expect( position.latitude ).toBe( 0 );
    expect( position.altitude ).toBe( 0 );
    expect( anchor.getOrientation( new Orientation() ).heading ).toBe( 0 );
    expect( anchor.getScale( GeoMath.createVector3() ) ).toEqual( GeoMath.createVector3( [1, 1, 1] ) );
    expect( anchor.altitude_mode ).toBe( AltitudeMode.ABSOLUTE );
} );


test( "setPosition and setOrientation copy the given objects", () => {
    const anchor = new GeospatialAnchor();

    const position = new GeoPoint( 10, 20, 30 );
    anchor.setPosition( position );
    position.longitude = 99;
    expect( anchor.getPosition( new GeoPoint() ).longitude ).toBe( 10 );

    const orientation = new Orientation( 1, 2, 3 );
    anchor.setOrientation( orientation );
    orientation.heading = 99;
    expect( anchor.getOrientation( new Orientation() ).heading ).toBe( 1 );

    const scale = GeoMath.createVector3( [2, 2, 2] );
    anchor.setScale( scale );
    scale[0] = 99;
    expect( anchor.getScale( GeoMath.createVector3() )[0] ).toBe( 2 );
} );


test( "getPosition / getOrientation / getScale return copies, so writing to them never moves the anchor", () => {
    const scene = createScene();
    const anchor = new GeospatialAnchor();
    scene.addNode( anchor );
    anchor.setPosition( new GeoPoint( 139.7, 35.7, 10 ) );
    const before = anchor.getWorldMatrix( GeoMath.createMatrix() ).slice();

    const position = new GeoPoint();
    expect( anchor.getPosition( position ) ).toBe( position );
    position.longitude = 0;
    const orientation = new Orientation();
    expect( anchor.getOrientation( orientation ) ).toBe( orientation );
    orientation.heading = 90;
    const scale = GeoMath.createVector3();
    expect( anchor.getScale( scale ) ).toBe( scale );
    scale[0] = 5;

    expect( anchor.getPosition( new GeoPoint() ).longitude ).toBe( 139.7 );
    expect( anchor.getOrientation( new Orientation() ).heading ).toBe( 0 );
    expect( anchor.getScale( GeoMath.createVector3() )[0] ).toBe( 1 );
    expect( Array.from( anchor.getWorldMatrix( GeoMath.createMatrix() ) ) ).toEqual( Array.from( before ) );
    // 内部の値をそのまま返す getter は持たない
    expect( "position" in anchor ).toBe( false );
    expect( "orientation" in anchor ).toBe( false );
    expect( "scale" in anchor ).toBe( false );
} );


// --- world 行列 --------------------------------------------------------

test( "the anchor world matrix is MLOCS-to-GOCS times orientation and scale", () => {
    const scene = createScene();
    const anchor = new GeospatialAnchor();
    scene.addNode( anchor );

    const position = new GeoPoint( 137.1, 35.4, 250 );
    const orientation = new Orientation( 30, 10, 5 );
    const scale = GeoMath.createVector3( [2, 3, 4] );
    anchor.setPosition( position );
    anchor.setOrientation( orientation );
    anchor.setScale( scale );

    const expected = GeoMath.mul_AA(
        position.getMlocsToGocsMatrix( GeoMath.createMatrix() ),
        orientation.getTransformMatrix( scale, GeoMath.createMatrix() ),
        GeoMath.createMatrix() );

    expectMatrixNear( anchor.getWorldMatrix( GeoMath.createMatrix() ), expected );
} );


test( "a child local TRS composes onto the anchor world matrix", () => {
    const scene = createScene();
    const anchor = new GeospatialAnchor();
    const child = new Node();
    scene.addNode( anchor );
    anchor.addChild( child );

    const position = new GeoPoint( 137.1, 35.4, 250 );
    anchor.setPosition( position );
    anchor.setOrientation( new Orientation( 30, 10, 5 ) );

    const q = GeoMath.rotation_quat( [3, -1, 2], 25, GeoMath.createVector4() );
    child.setLocalPosition( [10, 20, 30] );
    child.setLocalQuaternion( q );
    child.setLocalScale( [1, 2, 1] );

    const expected_anchor = GeoMath.mul_AA(
        position.getMlocsToGocsMatrix( GeoMath.createMatrix() ),
        new Orientation( 30, 10, 5 ).getTransformMatrix( [1, 1, 1], GeoMath.createMatrix() ),
        GeoMath.createMatrix() );
    const expected_child = GeoMath.mul_AA(
        expected_anchor,
        composeTrs( [10, 20, 30], q, [1, 2, 1] ),
        GeoMath.createMatrix() );

    expectMatrixNear( child.getWorldMatrix( GeoMath.createMatrix() ), expected_child );
} );


test( "the anchor world matrix does not depend on the parent transform", () => {
    const scene = createScene();
    const parent = new Node();
    const anchor = new GeospatialAnchor();
    scene.addNode( parent );
    parent.addChild( anchor );
    anchor.setPosition( new GeoPoint( 137.1, 35.4, 250 ) );

    const before = anchor.getWorldMatrix( GeoMath.createMatrix() );

    const spy = jest.spyOn( GeoMath, "mul_AA" );
    try {
        parent.setLocalPosition( [1000, 0, 0] );

        const after = anchor.getWorldMatrix( GeoMath.createMatrix() );
        expect( after ).toEqual( before );
        // 合成は親の world の 1 回だけで、アンカー自身は再計算しない
        expect( spy ).toHaveBeenCalledTimes( 1 );
    }
    finally {
        spy.mockRestore();
    }
} );


// --- setLocal 系の拒否 --------------------------------------------------

test( "the inherited setLocal setters always throw", () => {
    const anchor = new GeospatialAnchor();

    expect( () => anchor.setLocalPosition( [1, 2, 3] ) ).toThrow( Error );
    expect( () => anchor.setLocalQuaternion( [0, 0, 0, 1] ) ).toThrow( Error );
    expect( () => anchor.setLocalScale( [1, 1, 1] ) ).toThrow( Error );
    expect( () => anchor.setLocalOrientation( new Orientation() ) ).toThrow( Error );
    expect( () => anchor.setLocalMatrix( GeoMath.setIdentity( GeoMath.createMatrix() ) ) ).toThrow( Error );
} );


// --- 入れ子アンカーの禁止 ------------------------------------------------

test( "an anchor cannot be nested under another anchor", () => {
    const anchor = new GeospatialAnchor();
    const inner = new GeospatialAnchor();
    const node = new Node();
    anchor.addChild( node );

    expect( () => anchor.addChild( inner ) ).toThrow( "GeospatialAnchor" );
    expect( () => node.addChild( inner ) ).toThrow( "GeospatialAnchor" );

    // アンカーを含む部分木を、アンカー配下に付け替えるのも拒否する
    const subtree = new Node();
    subtree.addChild( new GeospatialAnchor() );
    expect( () => node.addChild( subtree ) ).toThrow( "GeospatialAnchor" );

    // アンカーを含まないノードは配下に置ける
    expect( () => node.addChild( new Node() ) ).not.toThrow();
} );


// --- 標高の再評価 --------------------------------------------------------

test( "updateElevation re-evaluates the clamp altitude only when it changes", () => {
    const scene = createScene();
    const anchor = new GeospatialAnchor();
    scene.addNode( anchor );
    anchor.setPosition( new GeoPoint( 137.1, 35.4, 250 ) );
    anchor.setAltitudeMode( AltitudeMode.CLAMP );

    let ground = 100;
    const viewer = { getElevation: jest.fn( () => ground ) };

    const dst = GeoMath.createMatrix();
    anchor.updateElevation( viewer );
    anchor.getWorldMatrix( dst );

    // CLAMP は position の高度を無視して標高を使う
    const expected = new GeoPoint( 137.1, 35.4, 100 ).getAsGocs( GeoMath.createVector3() );
    expect( dst[12] ).toBeCloseTo( expected[0], 6 );
    expect( dst[13] ).toBeCloseTo( expected[1], 6 );
    expect( dst[14] ).toBeCloseTo( expected[2], 6 );

    const spy = jest.spyOn( GeoMath, "mul_AA" );
    try {
        // 標高が同じなら dirty にならず、合成も起きない
        anchor.updateElevation( viewer );
        anchor.getWorldMatrix( dst );
        expect( spy ).toHaveBeenCalledTimes( 0 );

        // 標高が変われば 1 回だけ合成し直す
        ground = 105;
        anchor.updateElevation( viewer );
        anchor.getWorldMatrix( dst );
        expect( spy ).toHaveBeenCalledTimes( 1 );

        const moved = new GeoPoint( 137.1, 35.4, 105 ).getAsGocs( GeoMath.createVector3() );
        expect( dst[12] ).toBeCloseTo( moved[0], 6 );
        expect( dst[13] ).toBeCloseTo( moved[1], 6 );
        expect( dst[14] ).toBeCloseTo( moved[2], 6 );
    }
    finally {
        spy.mockRestore();
    }
} );


test( "the relative mode adds the position altitude to the ground elevation", () => {
    const scene = createScene();
    const anchor = new GeospatialAnchor();
    scene.addNode( anchor );
    anchor.setPosition( new GeoPoint( 137.1, 35.4, 20 ) );
    anchor.setAltitudeMode( AltitudeMode.RELATIVE );

    const viewer = { getElevation: () => 100 };
    anchor.updateElevation( viewer );

    const dst = GeoMath.createMatrix();
    anchor.getWorldMatrix( dst );

    const expected = new GeoPoint( 137.1, 35.4, 120 ).getAsGocs( GeoMath.createVector3() );
    expect( dst[12] ).toBeCloseTo( expected[0], 6 );
    expect( dst[13] ).toBeCloseTo( expected[1], 6 );
    expect( dst[14] ).toBeCloseTo( expected[2], 6 );
} );


test( "updateElevation does nothing for the absolute mode", () => {
    const anchor = new GeospatialAnchor();
    const viewer = { getElevation: jest.fn( () => 100 ) };

    anchor.updateElevation( viewer );

    expect( viewer.getElevation ).not.toHaveBeenCalled();
} );


test( "the anchor's animation drives the geographic position, heading/tilt/roll and scale", () => {
    const anchor = new GeospatialAnchor();
    const updater = new animation.Updater();
    const vector3 = animation.Type.find( "vector3" );
    const curve = value => new animation.ConstantCurve( vector3, GeoMath.createVector3( value ) );

    anchor.animation.bind( "position", updater, curve( [ 139.7, 35.6, 40 ] ) );
    anchor.animation.bind( "orientation", updater, curve( [ 30, 10, 5 ] ) );
    anchor.animation.bind( "scale", updater, curve( [ 2, 3, 4 ] ) );
    expect( () => updater.update( animation.Time.fromNumber( 0 ) ) ).not.toThrow();

    const position = anchor.getPosition( new GeoPoint() );
    expect( [ position.longitude, position.latitude, position.altitude ] ).toEqual( [ 139.7, 35.6, 40 ] );
    const orientation = anchor.getOrientation( new Orientation() );
    expect( [ orientation.heading, orientation.tilt, orientation.roll ] ).toEqual( [ 30, 10, 5 ] );
    expect( Array.from( anchor.getScale( GeoMath.createVector3() ) ) ).toEqual( [ 2, 3, 4 ] );

    // 四元数の向きはアンカーでは受けない
    const vector4 = animation.Type.find( "vector4" );
    expect( () => anchor.animation.bind( "orientation", updater, new animation.ConstantCurve( vector4, GeoMath.createVector4( [ 0, 0, 0, 1 ] ) ) ) ).toThrow();
} );


test.each( [ 3, -1, 0.5, "clamp", undefined ] )( "setAltitudeMode throws for %p, which is not an AltitudeMode value, and keeps the mode", ( mode ) => {
    const anchor = new GeospatialAnchor();
    anchor.setAltitudeMode( AltitudeMode.RELATIVE );
    expect( () => anchor.setAltitudeMode( mode ) ).toThrow( "altitude mode" );
    expect( anchor.altitude_mode ).toBe( AltitudeMode.RELATIVE );
} );
