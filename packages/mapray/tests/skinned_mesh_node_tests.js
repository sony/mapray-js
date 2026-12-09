// SkinnedMeshNode のユニットテスト。
//
// ジョイント行列 inv(meshWorld) × jointWorld × inverseBind は GeoMath を使わない
// テスト内の独立実装 (mul4 / inv4) と照合する。ジョイント行列は RGBA32F の
// 4 × ジョイント数のテクスチャで渡すので、上限は GL スタブの MAX_TEXTURE_SIZE。
import { createGLStub, StubTexture, StubRenderbuffer, StubFramebuffer } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub } from "./mocks/glenv-stub.js";

global.WebGLTexture      = StubTexture;
global.WebGLRenderbuffer = StubRenderbuffer;
global.WebGLFramebuffer  = StubFramebuffer;

import GeoMath from "../dist/es/GeoMath";
import Scene from "../dist/es/Scene";
import Node from "../dist/es/Node";
import MeshNode from "../dist/es/MeshNode";
import SkinnedMeshNode from "../dist/es/SkinnedMeshNode";
import JointMatrixTexture from "../dist/es/JointMatrixTexture";
import ModelMaterial from "../dist/es/ModelMaterial";
import PbrMaterial from "../dist/es/PbrMaterial";
import TextureFormat from "../dist/es/gpu/TextureFormat";
import { withLogger } from "./helpers/logs";
import { textureParameters } from "./helpers/texture";


// --- テスト内の独立行列演算 (列優先 4x4) ---------------------------------

/** c = a × b */
function mul4( a, b )
{
    const c = new Array( 16 ).fill( 0 );
    for ( let col = 0; col < 4; ++col ) {
        for ( let row = 0; row < 4; ++row ) {
            let s = 0;
            for ( let k = 0; k < 4; ++k ) {
                s += a[k * 4 + row] * b[col * 4 + k];
            }
            c[col * 4 + row] = s;
        }
    }
    return c;
}


/** 余因子展開による一般 4x4 逆行列 */
function inv4( m )
{
    const [a00, a10, a20, a30, a01, a11, a21, a31,
           a02, a12, a22, a32, a03, a13, a23, a33] = m;

    const b00 = a00 * a11 - a10 * a01;
    const b01 = a00 * a21 - a20 * a01;
    const b02 = a00 * a31 - a30 * a01;
    const b03 = a10 * a21 - a20 * a11;
    const b04 = a10 * a31 - a30 * a11;
    const b05 = a20 * a31 - a30 * a21;
    const b06 = a02 * a13 - a12 * a03;
    const b07 = a02 * a23 - a22 * a03;
    const b08 = a02 * a33 - a32 * a03;
    const b09 = a12 * a23 - a22 * a13;
    const b10 = a12 * a33 - a32 * a13;
    const b11 = a22 * a33 - a32 * a23;

    const det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
    const idet = 1 / det;

    return [
        ( a11 * b11 - a21 * b10 + a31 * b09 ) * idet,
        ( -a10 * b11 + a20 * b10 - a30 * b09 ) * idet,
        ( a13 * b05 - a23 * b04 + a33 * b03 ) * idet,
        ( -a12 * b05 + a22 * b04 - a32 * b03 ) * idet,
        ( -a01 * b11 + a21 * b08 - a31 * b07 ) * idet,
        ( a00 * b11 - a20 * b08 + a30 * b07 ) * idet,
        ( -a03 * b05 + a23 * b02 - a33 * b01 ) * idet,
        ( a02 * b05 - a22 * b02 + a32 * b01 ) * idet,
        ( a01 * b10 - a11 * b08 + a31 * b06 ) * idet,
        ( -a00 * b10 + a10 * b08 - a30 * b06 ) * idet,
        ( a03 * b04 - a13 * b02 + a33 * b00 ) * idet,
        ( -a02 * b04 + a12 * b02 - a32 * b00 ) * idet,
        ( -a01 * b09 + a11 * b07 - a21 * b06 ) * idet,
        ( a00 * b09 - a10 * b07 + a20 * b06 ) * idet,
        ( -a03 * b03 + a13 * b01 - a23 * b00 ) * idet,
        ( a02 * b03 - a12 * b01 + a22 * b00 ) * idet,
    ];
}


// --- ヘルパー ---------------------------------------------------------

function createScene( stub_options = {} )
{
    const stub = createGLStub( stub_options );
    const viewer = withLogger( {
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
        getElevation: () => 0,
        getVisibility: () => true,
    } );
    const scene = new Scene( viewer, createGLEnvStub( stub ) );
    return { scene, viewer, stub };
}


function createStage( viewer )
{
    return {
        viewer,
        getRenderTarget: () => "SCENE",
        getVolumePlanes: () => [],
        gocs_to_view: GeoMath.setIdentity( GeoMath.createMatrix() ),
        view_to_gocs: GeoMath.setIdentity( GeoMath.createMatrix() ),
        onPushPrimitive() {},
    };
}


/** JOINTS_0 / WEIGHTS_0 相当の属性を持つ最小メッシュ */
function createSkinnedTriangleMesh( scene )
{
    return scene.createMesh( {
        vtype: [
            { name: "a_position", size: 3 },
            { name: "a_joint",    size: 4 },
            { name: "a_weight",   size: 4 },
        ],
        vertices: [
            0, 0, 0,  0, 0, 0, 0,  1, 0, 0, 0,
            1, 0, 0,  0, 1, 0, 0,  0.5, 0.5, 0, 0,
            0, 1, 0,  1, 0, 0, 0,  0, 1, 0, 0,
        ],
    } );
}


/** 恒等の inverse bind 行列列 (16×N) */
function identityBindMatrices( n )
{
    const out = new Float32Array( 16 * n );
    for ( let i = 0; i < n; ++i ) {
        out[i * 16] = out[i * 16 + 5] = out[i * 16 + 10] = out[i * 16 + 15] = 1;
    }
    return out;
}


afterEach( () => {
    jest.restoreAllMocks();
} );


// --- ジョイント上限の導出 ------------------------------------------------

test( "maxSkinJoints is the texture size limit and ignores the vertex uniform budget", () => {
    const min_spec = createScene( { max_texture_size: 2048 } );
    expect( ModelMaterial.maxSkinJoints( min_spec.scene.glenv ) ).toBe( 2048 );

    const desktop = createScene( { max_texture_size: 16384 } );
    expect( ModelMaterial.maxSkinJoints( desktop.scene.glenv ) ).toBe( 16384 );

    // uniform 予算が細い GPU でもジョイント数は減らない
    const tight = createScene( { max_texture_size: 4096, max_vertex_uniform_vectors: 60 } );
    expect( ModelMaterial.maxSkinJoints( tight.scene.glenv ) ).toBe( 4096 );
} );


// --- ジョイント行列の式 --------------------------------------------------

test( "joint matrices equal inv(meshWorld) * jointWorld * inverseBind", () => {
    const { scene, viewer } = createScene();
    const stage = createStage( viewer );

    const group = new Node();
    group.setLocalPosition( [10, 20, 30] );
    group.setLocalScale( [2, 2, 2] );
    group.setLocalQuaternion( [0, 0, Math.SQRT1_2, Math.SQRT1_2] );  // Z 軸 90 度

    const joint0 = new Node();
    joint0.setLocalPosition( [4, 0, 0] );
    joint0.setLocalQuaternion( [Math.sin( Math.PI / 8 ), 0, 0, Math.cos( Math.PI / 8 )] );  // X 軸 45 度
    const joint1 = new Node();
    joint1.setLocalPosition( [0, 5, 0] );
    joint1.setLocalScale( [1, 2, 1] );
    joint0.addChild( joint1 );
    group.addChild( joint0 );

    // inverse bind: joint0 = 恒等、joint1 = スケール (0.5, 1, 2) + 平行移動 (-1, 2, 3)
    const ibm = identityBindMatrices( 2 );
    ibm.set( [0.5, 0, 0, 0,  0, 1, 0, 0,  0, 0, 2, 0,  -1, 2, 3, 1], 16 );

    const skinned = new SkinnedMeshNode(
        createSkinnedTriangleMesh( scene ), new PbrMaterial(), [joint0, joint1], ibm );
    skinned.setLocalPosition( [1, 2, 3] );
    group.addChild( skinned );
    scene.addNode( group );

    scene.updateNodeFrame( stage );

    const renderable = scene._renderables.find( r => r.node === skinned );
    expect( renderable.skin.joint_count ).toBe( 2 );
    expect( renderable.skin.matrices.length ).toBe( 32 );
    // ジョイントで頂点が動くため bind pose の境界球ではカリングしない
    expect( renderable.bounding_sphere ).toBeUndefined();

    const mesh_world = Array.from( skinned.getWorldMatrix( GeoMath.createMatrix() ) );
    const joints = [joint0, joint1];
    for ( let i = 0; i < joints.length; ++i ) {
        const joint_world = Array.from( joints[i].getWorldMatrix( GeoMath.createMatrix() ) );
        const expected = mul4( inv4( mesh_world ), mul4( joint_world, Array.from( ibm.slice( i * 16, i * 16 + 16 ) ) ) );
        for ( let k = 0; k < 16; ++k ) {
            expect( renderable.skin.matrices[i * 16 + k] ).toBeCloseTo( expected[k], 4 );
        }
    }
} );


test( "joint matrices follow joint motion and reuse the upload array", () => {
    const { scene, viewer } = createScene();
    const stage = createStage( viewer );

    const joint = new Node();
    const skinned = new SkinnedMeshNode(
        createSkinnedTriangleMesh( scene ), new PbrMaterial(), [joint], identityBindMatrices( 1 ) );
    scene.addNode( joint );
    scene.addNode( skinned );

    scene.updateNodeFrame( stage );
    const skin1 = scene._renderables.find( r => r.node === skinned ).skin.matrices;
    expect( Array.from( skin1.slice( 12, 15 ) ) ).toEqual( [0, 0, 0] );

    joint.setLocalPosition( [7, 0, 0] );
    viewer.frame_number = 2;
    scene.updateNodeFrame( stage );
    const skin2 = scene._renderables.find( r => r.node === skinned ).skin.matrices;
    expect( Array.from( skin2.slice( 12, 15 ) ) ).toEqual( [7, 0, 0] );

    // 毎フレームの割当をしない (同じ配列を書き換える)
    expect( skin2 ).toBe( skin1 );
} );


// --- shader variant ------------------------------------------------------

test( "a skinned node resolves the has_skin variant, a plain node does not", () => {
    const { scene, viewer } = createScene();
    const stage = createStage( viewer );

    const joint = new Node();
    scene.addNode( joint );

    const mesh = createSkinnedTriangleMesh( scene );
    const material = new PbrMaterial();
    const skinned = new SkinnedMeshNode( mesh, material, [joint], identityBindMatrices( 1 ) );
    const plain = new MeshNode( mesh, material );
    scene.addNode( skinned );
    scene.addNode( plain );

    scene.updateNodeFrame( stage );

    const skinned_r = scene._renderables.find( r => r.node === skinned );
    const plain_r   = scene._renderables.find( r => r.node === plain );
    expect( skinned_r.model_material ).not.toBe( plain_r.model_material );
    expect( plain_r.skin ).toBeUndefined();
    // ピックも skin した形で描く
    expect( skinned_r.rid_material._options.has_skin ).toBe( true );
    expect( plain_r.rid_material._options.has_skin ).toBeUndefined();
} );


// --- 上限・異常系での bind pose フォールバック ----------------------------

test( "joints above the device limit are reported once and draw in bind pose", () => {
    // MAX_TEXTURE_SIZE 12 -> 上限 12 ジョイント (テクスチャの高さ)
    const { scene, viewer } = createScene( { max_texture_size: 12 } );
    const stage = createStage( viewer );
    const received = [];
    scene.viewer.addEventListenerForLog( info => { received.push( info ); } );

    const joints = [];
    for ( let i = 0; i < 13; ++i ) {
        const joint = new Node();
        scene.addNode( joint );
        joints.push( joint );
    }

    const mesh = createSkinnedTriangleMesh( scene );
    const material = new PbrMaterial();
    const skinned = new SkinnedMeshNode( mesh, material, joints, identityBindMatrices( 13 ) );
    const plain = new MeshNode( mesh, material );
    scene.addNode( skinned );
    scene.addNode( plain );

    scene.updateNodeFrame( stage );
    viewer.frame_number = 2;
    scene.updateNodeFrame( stage );

    expect( received.map( info => [ info.code, info.feature, info.target, info.level, info.source ] ) ).toEqual( [
        [ "exceeded_limit", "skin joints", skinned, "warning", "rendering" ],
    ] );
    expect( received[0].message ).toContain( "skinning is disabled" );

    const skinned_r = scene._renderables.find( r => r.node === skinned );
    const plain_r   = scene._renderables.find( r => r.node === plain );
    expect( skinned_r.skin ).toBeUndefined();
    // bind pose = 通常 variant と同一プログラム
    expect( skinned_r.model_material ).toBe( plain_r.model_material );
} );


test( "a mesh without joint attributes is reported once and draws in bind pose", () => {
    const { scene, viewer } = createScene();
    const stage = createStage( viewer );
    const received = [];
    scene.viewer.addEventListenerForLog( info => { received.push( info ); } );

    const joint = new Node();
    scene.addNode( joint );
    const skinned = new SkinnedMeshNode(
        scene.createBoxMesh(), new PbrMaterial(), [joint], identityBindMatrices( 1 ) );
    scene.addNode( skinned );

    scene.updateNodeFrame( stage );
    viewer.frame_number = 2;
    scene.updateNodeFrame( stage );

    expect( received.map( info => [ info.code, info.feature, info.target, info.level, info.source ] ) ).toEqual( [
        [ "missing_reference", "JOINTS_0 / WEIGHTS_0", skinned, "warning", "gltf" ],
    ] );
    expect( scene._renderables[0].skin ).toBeUndefined();
} );


test( "SkinnedMeshNode constructor rejects a mesh that no Scene method created", () => {
    const { scene } = createScene();
    const joint = new Node();
    scene.addNode( joint );

    expect( () => new SkinnedMeshNode( { dispose() {} }, new PbrMaterial(), [joint], identityBindMatrices( 1 ) ) )
        .toThrow( TypeError );
} );


test( "SkinnedMeshNode.setMesh rejects a mesh that no Scene method created", () => {
    const { scene } = createScene();
    const joint = new Node();
    scene.addNode( joint );

    const skinned = new SkinnedMeshNode(
        scene.createBoxMesh(), new PbrMaterial(), [joint], identityBindMatrices( 1 ) );
    expect( () => skinned.setMesh( { dispose() {} } ) ).toThrow( TypeError );
} );


test( "a joint outside the scene disables skinning in the same frame", () => {
    const { scene, viewer } = createScene();
    const stage = createStage( viewer );
    const received = [];
    scene.viewer.addEventListenerForLog( info => { received.push( info ); } );

    const foreign_joint = new Node();  // シーン未接続
    const mesh = createSkinnedTriangleMesh( scene );
    const material = new PbrMaterial();
    const skinned = new SkinnedMeshNode( mesh, material, [foreign_joint], identityBindMatrices( 1 ) );
    const plain = new MeshNode( mesh, material );
    scene.addNode( skinned );
    scene.addNode( plain );

    scene.updateNodeFrame( stage );

    expect( received.map( info => [ info.code, info.feature, info.target, info.source ] ) ).toEqual( [
        [ "missing_reference", "skin joint connection", skinned, "scene_graph" ],
    ] );
    const skinned_r = scene._renderables.find( r => r.node === skinned );
    const plain_r   = scene._renderables.find( r => r.node === plain );
    expect( skinned_r.skin ).toBeUndefined();
    // 同じフレームの variant 解決が bind pose 側に倒れている
    expect( skinned_r.model_material ).toBe( plain_r.model_material );
} );


test( "a joint removed after the first frame switches the mesh to the bind pose variant", () => {
    const { scene, viewer } = createScene();
    const stage = createStage( viewer );
    const joint = new Node();
    scene.addNode( joint );
    const mesh = createSkinnedTriangleMesh( scene );
    const material = new PbrMaterial();
    const skinned = new SkinnedMeshNode( mesh, material, [joint], identityBindMatrices( 1 ) );
    const plain = new MeshNode( mesh, material );
    scene.addNode( skinned );
    scene.addNode( plain );

    scene.updateNodeFrame( stage );
    const find = node => scene._renderables.find( r => r.node === node );
    expect( find( skinned ).skin ).toBeDefined();
    expect( find( skinned ).model_material ).not.toBe( find( plain ).model_material );

    scene.removeNode( joint );
    viewer.frame_number = 2;
    scene.updateNodeFrame( stage );
    expect( find( skinned ).skin ).toBeUndefined();
    expect( find( skinned ).model_material ).toBe( find( plain ).model_material );
} );


test( "inverse bind matrix length must match the joint count", () => {
    const { scene } = createScene();
    expect( () => new SkinnedMeshNode(
        createSkinnedTriangleMesh( scene ), new PbrMaterial(), [new Node(), new Node()],
        identityBindMatrices( 1 ) ) ).toThrow( "inverse_bind_matrices" );
} );


// --- ジョイント行列のアップロード ----------------------------------------

test( "the joint matrix texture is 4 x N RGBA32F with one mat4 per row", () => {
    const { scene, viewer, stub } = createScene();
    const stage = createStage( viewer );

    const joint0 = new Node();
    joint0.setLocalPosition( [4, -1, 2] );
    const joint1 = new Node();
    joint1.setLocalScale( [2, 3, 4] );
    joint1.setLocalPosition( [0, 5, 0] );
    scene.addNode( joint0 );
    scene.addNode( joint1 );

    const ibm = identityBindMatrices( 2 );
    ibm.set( [0.5, 0, 0, 0,  0, 1, 0, 0,  0, 0, 2, 0,  -1, 2, 3, 1], 16 );
    const skinned = new SkinnedMeshNode(
        createSkinnedTriangleMesh( scene ), new PbrMaterial(), [joint0, joint1], ibm );
    skinned.setLocalPosition( [1, 2, 3] );
    scene.addNode( skinned );

    scene.updateNodeFrame( stage );

    // 確保: internalformat RGBA32F・幅 4 テクセル・高さ = ジョイント数
    const alloc = stub.of( "texStorage2D" ).find( c => c.args[2] === stub.gl.RGBA32F );
    expect( alloc ).toBeDefined();
    expect( alloc.args[3] ).toBe( 4 );
    expect( alloc.args[4] ).toBe( 2 );

    const upload = stub.of( "texSubImage2D" ).find( c => c.args[8] instanceof Float32Array );
    expect( upload ).toBeDefined();
    expect( upload.args[4] ).toBe( 4 );
    expect( upload.args[5] ).toBe( 2 );
    expect( upload.args[6] ).toBe( stub.gl.RGBA );
    expect( upload.args[7] ).toBe( stub.gl.FLOAT );

    // 期待値は独立実装で組む (行 i = ジョイント i、テクセル c = 列 c、成分 r = 行 r)
    const data = upload.args[8];
    const mesh_world = Array.from( skinned.getWorldMatrix( GeoMath.createMatrix() ) );
    const joints = [joint0, joint1];
    for ( let i = 0; i < joints.length; ++i ) {
        const joint_world = Array.from( joints[i].getWorldMatrix( GeoMath.createMatrix() ) );
        const expected = mul4( inv4( mesh_world ), mul4( joint_world, Array.from( ibm.slice( i * 16, i * 16 + 16 ) ) ) );
        for ( let c = 0; c < 4; ++c ) {
            for ( let r = 0; r < 4; ++r ) {
                expect( data[( i * 4 + c ) * 4 + r] ).toBeCloseTo( expected[c * 4 + r], 4 );
            }
        }
    }
} );


test( "the joint matrix texture is read with NEAREST and CLAMP_TO_EDGE set on its raw handle", () => {
    // WebGL2 はサンプラをバインドせずに生のハンドルをバインドするので、テクスチャ側の状態で texelFetch の完全性が決まる
    const { scene, viewer, stub } = createScene();
    const joint = new Node();
    scene.addNode( joint );
    const skinned = new SkinnedMeshNode(
        createSkinnedTriangleMesh( scene ), new PbrMaterial(), [joint], identityBindMatrices( 1 ) );
    scene.addNode( skinned );
    scene.updateNodeFrame( createStage( viewer ) );

    const gl = stub.gl;
    const skin = scene._renderables.find( r => r.node === skinned ).skin;
    const params = textureParameters( stub, skin.gpu_texture.handle );
    expect( params.get( gl.TEXTURE_MIN_FILTER ) ).toBe( gl.NEAREST );
    expect( params.get( gl.TEXTURE_MAG_FILTER ) ).toBe( gl.NEAREST );
    expect( params.get( gl.TEXTURE_WRAP_S ) ).toBe( gl.CLAMP_TO_EDGE );
    expect( params.get( gl.TEXTURE_WRAP_T ) ).toBe( gl.CLAMP_TO_EDGE );
} );


test( "the joint matrix texture hands the encoder the GpuTexture that wraps the GL texture it created", () => {
    const { scene, viewer, stub } = createScene();
    const joints = [ new Node(), new Node() ];
    for ( const joint of joints ) scene.addNode( joint );
    const skinned = new SkinnedMeshNode(
        createSkinnedTriangleMesh( scene ), new PbrMaterial(), joints, identityBindMatrices( 2 ) );
    scene.addNode( skinned );
    scene.updateNodeFrame( createStage( viewer ) );

    const skin = scene._renderables.find( r => r.node === skinned ).skin;
    expect( stub.of( "createTexture" ).map( call => call.result ) ).toContain( skin.gpu_texture.handle );
    expect( [ skin.gpu_texture.width, skin.gpu_texture.height ] ).toEqual( [ 4, 2 ] );
    expect( skin.gpu_texture.format ).toBe( TextureFormat.Format.RGBA32F );
    skin.dispose();
    expect( skin.gpu_texture ).toBeNull();
} );


test( "a skin without joints uploads into a one-row texture without writing it", () => {
    // ジョイントが空の glTF でも描画できるようにする。0 で埋めた 1 行は、範囲外の `texelFetch` と同じ値を返す。
    const stub = createGLStub();
    const skin = new JointMatrixTexture( 0 );
    expect( () => skin.upload( createGLEnvStub( stub ) ) ).not.toThrow();
    expect( [ skin.gpu_texture.width, skin.gpu_texture.height ] ).toEqual( [ 4, 1 ] );
    expect( stub.of( "texSubImage2D" ).filter( c => c.args[8] instanceof Float32Array ) ).toHaveLength( 0 );
    skin.dispose();
} );


test( "a 469 joint skin keeps skinning enabled", () => {
    // Sketchfab の群衆エクスポートが共有する 469 ジョイントのスケルトン
    // (uniform 配列で渡していた頃の上限 100 では棒立ちになっていた)
    const { scene, viewer, stub } = createScene( { max_texture_size: 2048 } );
    const stage = createStage( viewer );
    const warn = jest.spyOn( console, "warn" ).mockImplementation( () => {} );

    const joints = [];
    for ( let i = 0; i < 469; ++i ) {
        const joint = new Node();
        scene.addNode( joint );
        joints.push( joint );
    }

    const mesh = createSkinnedTriangleMesh( scene );
    const material = new PbrMaterial();
    const skinned = new SkinnedMeshNode( mesh, material, joints, identityBindMatrices( 469 ) );
    const plain = new MeshNode( mesh, material );
    scene.addNode( skinned );
    scene.addNode( plain );

    scene.updateNodeFrame( stage );

    expect( warn ).not.toHaveBeenCalled();
    const skinned_r = scene._renderables.find( r => r.node === skinned );
    const plain_r   = scene._renderables.find( r => r.node === plain );
    expect( skinned_r.skin.joint_count ).toBe( 469 );
    // has_skin variant で描く (bind pose の通常 variant ではない)
    expect( skinned_r.model_material ).not.toBe( plain_r.model_material );

    const upload = stub.of( "texSubImage2D" ).find( c => c.args[8] instanceof Float32Array );
    expect( upload.args[5] ).toBe( 469 );
} );


test( "detaching a skinned node disposes its joint matrix texture and reattaching recreates it", () => {
    const { scene, viewer, stub } = createScene();
    const stage = createStage( viewer );

    const joint = new Node();
    scene.addNode( joint );
    const skinned = new SkinnedMeshNode(
        createSkinnedTriangleMesh( scene ), new PbrMaterial(), [joint], identityBindMatrices( 1 ) );
    scene.addNode( skinned );

    scene.updateNodeFrame( stage );
    const tex1 = scene._renderables.find( r => r.node === skinned ).skin.gpu_texture.handle;
    expect( tex1 ).not.toBeNull();
    expect( stub.of( "deleteTexture" ) ).toHaveLength( 0 );

    scene.removeNode( skinned );
    expect( stub.of( "deleteTexture" ).map( c => c.args[0] ) ).toContain( tex1 );

    scene.addNode( skinned );
    viewer.frame_number = 2;
    scene.updateNodeFrame( stage );
    const tex2 = scene._renderables.find( r => r.node === skinned ).skin.gpu_texture.handle;
    expect( tex2 ).not.toBeNull();
    expect( tex2 ).not.toBe( tex1 );
} );

