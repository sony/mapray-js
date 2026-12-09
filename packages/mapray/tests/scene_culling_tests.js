// Scene.setCulling のユニットテスト。
//
// カリングを止めると、視体積の外の Renderable も、インスタンス単位・群まるごとの判定も
// 捨てずに描き、影を描くときは全部のビューに入るとすることを固定する (影のキャスタは viewer_node_shadow_depth_tests.js)。
import { createGLStub, StubTexture, StubRenderbuffer, StubFramebuffer } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub } from "./mocks/glenv-stub.js";

global.WebGLTexture      = StubTexture;
global.WebGLRenderbuffer = StubRenderbuffer;
global.WebGLFramebuffer  = StubFramebuffer;

import GeoMath from "../dist/es/GeoMath";
import Scene from "../dist/es/Scene";
import MeshNode from "../dist/es/MeshNode";
import { singlePartNode } from "./helpers/instanced";
import PbrMaterial from "../dist/es/PbrMaterial";


// --- ヘルパー ---------------------------------------------------------

/** Scene の構築に必要な分だけの viewer / glenv モックで実 Scene を作る */
function createScene()
{
    const stub = createGLStub();
    const viewer = {
        // updateNodeFrame は主カメラの姿勢と視体積 (と影のカスケード) から判定のビューを作る
        camera: {
            canvas_size: { width: 4, height: 4 },
            getFocalLength: () => 4,
            view_to_gocs: GeoMath.setIdentity( GeoMath.createMatrix() ),
            volume_planes: [],
            createRenderInfo() { return { volume_planes: this.volume_planes }; },
        },
        computeShadowCascadeViewProjs: () => false,
        frame_number: 1,
        getElevation: () => 2,
        getVisibility: () => true,
    };
    const scene = new Scene( viewer, createGLEnvStub( stub ) );
    return { scene, viewer };
}


// 平面 z = 10 より手前 (z < 10 - 半径) を視体積の外とする
const Z10 = [ [0, 0, 1, -10] ];


/** updateNodeFrame / 描画リスト構築に必要な分だけの RenderStage モック */
function createStage( viewer )
{
    // updateNodeFrame は主カメラ (viewer.camera) から判定する
    viewer.camera.volume_planes = Z10;
    return {
        viewer,
        getRenderTarget: () => "SCENE",
        getVolumePlanes: () => Z10,
        gocs_to_view: GeoMath.setIdentity( GeoMath.createMatrix() ),
        view_to_gocs: GeoMath.setIdentity( GeoMath.createMatrix() ),
    };
}


/** 1 m の箱を positions ([x, y, z] の列) に置いた群 */
function placedNode( scene, positions )
{
    const node = singlePartNode( scene, positions.length );
    positions.forEach( ( [ x, y, z ], i ) => {
        const m = GeoMath.setIdentity( GeoMath.createMatrix() );
        m[12] = x; m[13] = y; m[14] = z;
        node.setInstanceTransform( i, m );
    } );
    node.setCount( positions.length );
    return node;
}


/**
 * フレームを集めて分類し、描画に回した Renderable の数を返す
 *
 * 視錐台の判定は描画 (GL が要る) の中の分類でしか起きないため、private の _classify_renderables を直接呼ぶ
 */
function drawnRenderables( scene, viewer, frame )
{
    const stage = createStage( viewer );
    viewer.frame_number = frame;
    scene.updateNodeFrame( stage );
    const op = [], tp = [];
    scene._classify_renderables( stage, op, tp );
    return op.length + tp.length;
}


/** フレームを集め、node が出した Renderable のインスタンス数の和を返す */
function collectedInstances( scene, viewer, node, frame )
{
    viewer.frame_number = frame;
    scene.updateNodeFrame( createStage( viewer ) );
    return scene.node_renderables.filter( r => r.node === node ).reduce( ( n, r ) => n + r.instance_count, 0 );
}


// --- 既定値 -------------------------------------------------------------

test( "Scene.culling is on by default", () => {
    const { scene } = createScene();
    expect( scene.culling ).toBe( true );
} );


test( "Scene.setCulling switches Scene.culling", () => {
    const { scene } = createScene();
    scene.setCulling( false );
    expect( scene.culling ).toBe( false );
    scene.setCulling( true );
    expect( scene.culling ).toBe( true );
} );


// --- カリングを止めたとき -----------------------------------------------

test( "with culling off, a mesh node outside the view is drawn", () => {
    const { scene, viewer } = createScene();
    const node = new MeshNode( scene.createBoxMesh(), new PbrMaterial() );
    node.setLocalPosition( [ 2, 5, 3 ] );
    scene.addNode( node );

    scene.setCulling( false );
    expect( drawnRenderables( scene, viewer, 1 ) ).toBe( 1 );
} );


test( "with culling off, instances outside the view are kept", () => {
    const { scene, viewer } = createScene();
    // z = 3 の箱は外、z = 13 の箱は内側
    const node = placedNode( scene, [ [2, 5, 3], [1, 4, 13] ] );
    scene.addNode( node );

    scene.setCulling( false );
    expect( collectedInstances( scene, viewer, node, 1 ) ).toBe( 2 );
} );


test( "with culling off, a group entirely outside the view is kept", () => {
    const { scene, viewer } = createScene();
    // z = 3 と z = 6 の箱を包む群の球は z < 10 に収まり、まるごと外
    const node = placedNode( scene, [ [2, 5, 3], [1, 4, 6] ] );
    scene.addNode( node );

    scene.setCulling( false );
    expect( collectedInstances( scene, viewer, node, 1 ) ).toBe( 2 );
} );


// 止めた後に戻すと、前のフレームと入力 (カメラ位置・形) が同じでも判定し直す
test( "turning culling back on culls the instances again", () => {
    const { scene, viewer } = createScene();
    const node = placedNode( scene, [ [2, 5, 3], [1, 4, 13] ] );
    scene.addNode( node );

    scene.setCulling( false );
    collectedInstances( scene, viewer, node, 1 );
    scene.setCulling( true );
    expect( collectedInstances( scene, viewer, node, 2 ) ).toBe( 1 );
} );


// 影を描くときもカリングを止めると、全部のビュー (主カメラとカスケード 4 つ) に入るとして、詰め直さずに描く
test( "with culling off and shadows on, every renderable carries every view bit and the instances draw from the master VBO", () => {
    const { scene, viewer } = createScene();
    // カスケードはどれも何も無い遠くの箱 (カリングをすれば全部が影の外)
    viewer.computeShadowCascadeViewProjs = ( dst ) => {
        const far_box = GeoMath.setIdentity( GeoMath.createMatrix() );
        far_box[12] = 1000;
        for ( let i = 0; i < 4; ++i ) dst.set( far_box, i * 16 );
        return true;
    };
    const node = placedNode( scene, [ [2, 5, 3], [1, 4, 13] ] );
    const plain = new MeshNode( scene.createBoxMesh(), new PbrMaterial() );
    plain.setLocalPosition( [ 2, 5, 3 ] );
    scene.addNode( node );
    scene.addNode( plain );

    scene.setCulling( false );
    viewer.frame_number = 1;
    scene.updateNodeFrame( createStage( viewer ) );
    expect( scene.node_renderables.map( r => r.view_mask ) ).toEqual( [ 0b11111, 0b11111 ] );
    const instanced = scene.node_renderables.find( r => r.node === node );
    expect( [ instanced.instance_count, instanced.instance_shadow_count ] ).toEqual( [ 2, 2 ] );
    expect( node._instance_buffer._pack_uses_master ).toBe( true );

    // カリングをすると、どれも影から外れ、z = 3 の箱は主カメラからも外れる (MeshNode の Renderable はマスク 0 で残る)
    scene.setCulling( true );
    viewer.frame_number = 2;
    scene.updateNodeFrame( createStage( viewer ) );
    expect( scene.node_renderables.map( r => [ r.view_mask, r.instance_count ] ) ).toEqual( [ [ 0b1, 1 ], [ 0, undefined ] ] );
} );
