// CameraNode のユニットテスト。
// 画角の換算は Camera 自身の投影で、縦の画角の端が画面の上端に、横の画角の端が右端に写ることを検証する。
import { createGLStub, StubTexture, StubRenderbuffer, StubFramebuffer } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub } from "./mocks/glenv-stub.js";

global.WebGLTexture      = StubTexture;
global.WebGLRenderbuffer = StubRenderbuffer;
global.WebGLFramebuffer  = StubFramebuffer;

import GeoMath from "../dist/es/GeoMath";
import Node from "../dist/es/Node";
import Scene from "../dist/es/Scene";
import Camera from "../dist/es/Camera";
import * as animation from "../dist/es/animation/animation";
import CameraNode from "../dist/es/CameraNode";


function createScene()
{
    const stub = createGLStub();
    const viewer = { camera: { canvas_size: { width: 4, height: 4 } } };
    return new Scene( viewer, createGLEnvStub( stub ) );
}


/** 射影行列で点を変換して w で割る */
function project( m, [ x, y, z ] )
{
    const w = m[3] * x + m[7] * y + m[11] * z + m[15];
    return [ ( m[0] * x + m[4] * y + m[8] * z + m[12] ) / w, ( m[1] * x + m[5] * y + m[9] * z + m[13] ) / w ];
}


// 数値の setter は検査せずに保持する (エラー処理の方針)。範囲外を使わないのはアニメーションのデータだけ
test( "a new camera node has the documented defaults", () => {
    const camera = new CameraNode();
    expect( camera ).toBeInstanceOf( Node );
    expect( [ camera.vertical_fov, camera.aspect_ratio, camera.near, camera.far ] ).toEqual( [ 46, undefined, 1, Infinity ] );
} );


test( "setVerticalFov keeps the given value", () => {
    const camera = new CameraNode();
    camera.setVerticalFov( 180 );
    expect( camera.vertical_fov ).toBe( 180 );
    camera.setVerticalFov( 30 );
    expect( camera.vertical_fov ).toBe( 30 );
} );


test( "setAspectRatio keeps the given value", () => {
    const camera = new CameraNode();
    camera.setAspectRatio( -1 );
    expect( camera.aspect_ratio ).toBe( -1 );
    camera.setAspectRatio( 1.5 );
    expect( camera.aspect_ratio ).toBe( 1.5 );
    camera.setAspectRatio( undefined );
    expect( camera.aspect_ratio ).toBeUndefined();
} );


test( "setClipDistances keeps the given near and far values", () => {
    const camera = new CameraNode();
    camera.setClipDistances( 5, 5 );
    expect( [ camera.near, camera.far ] ).toEqual( [ 5, 5 ] );
    camera.setClipDistances( 0.1, 100 );
    expect( [ camera.near, camera.far ] ).toEqual( [ 0.1, 100 ] );
} );


test( "getFov keeps the vertical field of view on a Camera of any aspect", () => {
    const camera = new CameraNode();
    camera.setVerticalFov( 60 );
    for ( const [ width, height ] of [ [ 800, 400 ], [ 300, 600 ] ] ) {
        const target = new Camera( { width, height } );
        target.fov = camera.getFov( width / height );
        const to_canvas = target.getViewToCanvas( GeoMath.createMatrix() );
        const tan = Math.tan( 30 * GeoMath.DEGREE );
        // 視点空間は −Z が前、+Y が上。キャンバスは左上が原点で y が下向き
        expect( project( to_canvas, [ 0, tan, -1 ] )[1] ).toBeCloseTo( 0, 6 );
        expect( project( to_canvas, [ tan * width / height, 0, -1 ] )[0] ).toBeCloseTo( width, 6 );
    }
} );


test( "getViewToGocs is the world pose without the scale of the node or its parents", () => {
    const scene = createScene();
    const parent = new Node();
    parent.setLocalScale( [ 3, 3, 3 ] );
    const camera = new CameraNode();
    camera.setLocalPosition( [ 10, 0, 0 ] );
    // Y 軸まわり +90 度: カメラの前 (−Z) は −X を向く
    camera.setLocalQuaternion( [ 0, Math.SQRT1_2, 0, Math.SQRT1_2 ] );
    camera.setLocalScale( [ 2, 0.5, 4 ] );
    parent.addChild( camera );
    scene.addNode( parent );

    const view_to_gocs = camera.getViewToGocs( GeoMath.createMatrix() );
    const forward = GeoMath.transformDirection_A( view_to_gocs, [ 0, 0, -1 ], GeoMath.createVector3() );
    const up = GeoMath.transformDirection_A( view_to_gocs, [ 0, 1, 0 ], GeoMath.createVector3() );
    const origin = GeoMath.transformPosition_A( view_to_gocs, [ 0, 0, 0 ], GeoMath.createVector3() );
    [ -1, 0, 0 ].forEach( ( v, i ) => expect( forward[i] ).toBeCloseTo( v, 12 ) );
    [ 0, 1, 0 ].forEach( ( v, i ) => expect( up[i] ).toBeCloseTo( v, 12 ) );
    [ 30, 0, 0 ].forEach( ( v, i ) => expect( origin[i] ).toBeCloseTo( v, 12 ) );

    expect( () => new CameraNode().getViewToGocs( GeoMath.createMatrix() ) ).toThrow( "not connected" );
} );


// 親の非一様スケールと子の回転が重なると world 行列の列は直交しない。視線はそのまま、上は視線に直交させた向きになる
test( "getViewToGocs stays a rotation under a non-uniform parent scale, keeping the view direction", () => {
    const scene = createScene();
    const parent = new Node();
    parent.setLocalScale( [ 1, 2, 1 ] );
    const camera = new CameraNode();
    // X 軸まわり +45 度の回転行列は Y 列 (0, c, s)、Z 列 (0, −s, c)。親で y 成分が 2 倍になる
    const s = Math.SQRT1_2;
    camera.setLocalQuaternion( [ Math.sin( Math.PI / 8 ), 0, 0, Math.cos( Math.PI / 8 ) ] );
    parent.addChild( camera );
    scene.addNode( parent );

    const m = camera.getViewToGocs( GeoMath.createMatrix() );
    const column = c => [ m[c], m[c + 1], m[c + 2] ];
    const dot = ( a, b ) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    for ( const [ a, b ] of [ [ 0, 4 ], [ 4, 8 ], [ 0, 8 ] ] ) expect( dot( column( a ), column( b ) ) ).toBeCloseTo( 0, 12 );
    for ( const c of [ 0, 4, 8 ] ) expect( dot( column( c ), column( c ) ) ).toBeCloseTo( 1, 12 );
    // 右手系 (X × Y = Z)
    const [ x, y, z ] = [ column( 0 ), column( 4 ), column( 8 ) ];
    expect( dot( [ x[1] * y[2] - x[2] * y[1], x[2] * y[0] - x[0] * y[2], x[0] * y[1] - x[1] * y[0] ], z ) ).toBeCloseTo( 1, 12 );

    // 視線は world 行列の Z 列 (0, −2s, c) を正規化した向き (c = s)
    const forward = [ 0, -2 * s, s ].map( v => v / Math.hypot( 2 * s, s ) );
    forward.forEach( ( v, i ) => expect( z[i] ).toBeCloseTo( v, 12 ) );
    // 上は world 行列の Y 列 (0, 2c, s) から視線の成分を除いた向き (y 成分が正 = 上下が反転しない)
    expect( y[1] ).toBeGreaterThan( 0 );
} );


test( "animated values outside the valid range are held as given, like the public setters", () => {
    const camera = new CameraNode();
    const updater = new animation.Updater();
    const number = animation.Type.find( "number" );
    const bind = ( name, value ) => camera.animation.bind( name, updater, new animation.ConstantCurve( number, value ) );
    bind( "vertical_fov", 0 );
    bind( "aspect_ratio", -1 );
    bind( "near", 0 );
    bind( "far", -1 );
    updater.update( animation.Time.fromNumber( 0 ) );
    expect( [ camera.vertical_fov, camera.aspect_ratio, camera.near, camera.far ] ).toEqual( [ 0, -1, 0, -1 ] );

    bind( "vertical_fov", 30 );
    bind( "aspect_ratio", 2 );
    updater.update( animation.Time.fromNumber( 1 ) );
    expect( [ camera.vertical_fov, camera.aspect_ratio ] ).toEqual( [ 30, 2 ] );
} );
