// Viewer._computeShadowCasterHash の木の Renderable の畳み込みのユニットテスト。
//
// instanced ノードは per-instance 行列ではなく InstanceBuffer の世代を畳み込む。
// 静止したフレームではハッシュが変わらず、インスタンスの更新とレベルの
// 詰め直し (カメラ移動) で変わることを、実 Scene と実 InstancedMeshNode で固定する。
// Viewer 本体は構築せず、ハッシュ計算が読むフィールドだけを prototype に載せる。
import { createGLStub, StubTexture, StubRenderbuffer, StubFramebuffer } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub } from "./mocks/glenv-stub.js";

global.WebGLTexture      = StubTexture;
global.WebGLRenderbuffer = StubRenderbuffer;
global.WebGLFramebuffer  = StubFramebuffer;

import GeoMath from "../dist/es/GeoMath";
import Viewer from "../dist/es/Viewer";
import ModelEntity from "../dist/es/ModelEntity";
import ShadowDirtyState from "../dist/es/ShadowDirtyState";
import Scene from "../dist/es/Scene";
import MeshNode from "../dist/es/MeshNode";
import InstancedMeshNode from "../dist/es/InstancedMeshNode";
import PbrMaterial from "../dist/es/PbrMaterial";
import MaterialHook from "../dist/es/MaterialHook";
import { singlePartNode } from "./helpers/instanced";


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
        getElevation: () => 0,
        getVisibility: () => true,
    };
    const scene = new Scene( viewer, createGLEnvStub( stub ) );
    return { scene, viewer };
}


/** カメラ位置 (GOCS) を持つ RenderStage モック */
function createStage( viewer, camera = [0, 0, 0] )
{
    const view_to_gocs = GeoMath.setIdentity( GeoMath.createMatrix() );
    view_to_gocs[12] = camera[0];
    view_to_gocs[13] = camera[1];
    view_to_gocs[14] = camera[2];
    // updateNodeFrame は主カメラ (viewer.camera) の位置でレベルを決める
    viewer.camera.view_to_gocs = view_to_gocs;
    return {
        viewer,
        getRenderTarget: () => "SCENE",
        getVolumePlanes: () => [],
        gocs_to_view: GeoMath.setIdentity( GeoMath.createMatrix() ),
        view_to_gocs,
    };
}


/** _computeShadowCasterHash が読むフィールドだけを持つ Viewer (地形・建物・エンティティなし) */
function createViewerStub( scene )
{
    const viewer = Object.create( Viewer.prototype );
    viewer._shadow_caster_hasher = new ShadowDirtyState.CasterHasher();
    viewer._ground_visibility = false;
    viewer._flake_list = [];
    viewer._b3d_collection = { hashShadowCasters() {} };
    viewer._scene = scene;
    viewer._node_visibility = true;
    return viewer;
}


function translation( x, y = 0, z = 0 )
{
    const m = GeoMath.setIdentity( GeoMath.createMatrix() );
    m[12] = x; m[13] = y; m[14] = z;
    return m;
}


/** 次のフレームとして Renderable を収集し、キャスタハッシュを返す */
function nextFrameHash( scene, viewer, stage, hasher )
{
    viewer.frame_number += 1;
    scene.updateNodeFrame( stage );
    return hasher._computeShadowCasterHash( stage );
}


// --- 検証 -------------------------------------------------------------

test( "a still instanced node hashes the same every frame and an instance update changes it", () => {
    const { scene, viewer } = createScene();
    const hasher = createViewerStub( scene );
    const stage = createStage( viewer );

    const node = singlePartNode( scene, 4 );
    node.setInstanceTransform( 0, translation( 1 ) );
    node.setInstanceTransform( 1, translation( 2 ) );
    node.setCount( 2 );
    scene.addNode( node );

    const h1 = nextFrameHash( scene, viewer, stage, hasher );
    const h2 = nextFrameHash( scene, viewer, stage, hasher );
    const h3 = nextFrameHash( scene, viewer, stage, hasher );
    expect( h2 ).toBe( h1 );
    expect( h3 ).toBe( h1 );

    // 一括更新 1 回 → 次フレームのハッシュが変わる
    node.setInstanceTransforms( 0, new Float32Array( [ ...translation( 5 ), ...translation( 6 ) ] ) );
    const h4 = nextFrameHash( scene, viewer, stage, hasher );
    expect( h4 ).not.toBe( h1 );

    // それ以降は変更なし → 新しい値で安定する
    const h5 = nextFrameHash( scene, viewer, stage, hasher );
    expect( h5 ).toBe( h4 );

    // 色・任意値・count の変更も影の入力として扱う (世代が進む)
    node.setInstanceColor( 0, [1, 0, 0, 1] );
    expect( nextFrameHash( scene, viewer, stage, hasher ) ).not.toBe( h5 );
} );


test( "the hash follows the instance buffer version, not the matrix contents", () => {
    const { scene, viewer } = createScene();
    const hasher = createViewerStub( scene );
    const stage = createStage( viewer );

    const node = singlePartNode( scene, 2 );
    node.setInstanceTransform( 0, translation( 1 ) );
    node.setCount( 1 );
    scene.addNode( node );
    const h1 = nextFrameHash( scene, viewer, stage, hasher );

    // 同じ行列を書き直しても世代が進むので再ベイクされる (内容比較はしない)
    node.setInstanceTransform( 0, translation( 1 ) );
    const h2 = nextFrameHash( scene, viewer, stage, hasher );
    expect( h2 ).not.toBe( h1 );

    // 世代を据え置いたまま行列の中身だけ変えてもハッシュは変わらない
    const buffer = node._instance_buffer;
    const version = buffer.version;
    buffer.data[3] = 42;
    expect( buffer.version ).toBe( version );
    const h3 = nextFrameHash( scene, viewer, stage, hasher );
    expect( h3 ).toBe( h2 );
} );


// 焦点距離 4 px、近面 1 m。幾何誤差 37.5 m のレベルは球の面までの距離が 150 m を超えると ρ ≤ 1 px で選ばれる
test( "moving the camera across a level boundary repacks the levels and changes the hash", () => {
    const { scene, viewer } = createScene();
    viewer.camera.near = 1;
    const hasher = createViewerStub( scene );

    const sphere = width_segments => ( { mesh: scene.createSphereMesh( { width_segments, height_segments: 3 } ), material: new PbrMaterial() } );
    const node = new InstancedMeshNode( 4, { levels: [
        { geometric_error: 0, parts: [ sphere( 5 ) ] },
        { geometric_error: 37.5, parts: [ sphere( 4 ) ] },
    ] } );
    [ 0, 100, 200, 300 ].forEach( ( x, i ) => node.setInstanceTransform( i, translation( x ) ) );
    node.setCount( 4 );
    scene.addNode( node );

    const near = createStage( viewer, [0, 0, 0] );
    const h1 = nextFrameHash( scene, viewer, near, hasher );
    expect( nextFrameHash( scene, viewer, near, hasher ) ).toBe( h1 );
    expect( node._instance_buffer.bucketCount( 0 ) ).toBe( 2 );

    // カメラが x = 300 へ移ると細かいレベルのインスタンスが入れ替わる (詰め直し = 世代が進む)
    const far = createStage( viewer, [300, 0, 0] );
    const h2 = nextFrameHash( scene, viewer, far, hasher );
    expect( node._instance_buffer.bucketCount( 0 ) ).toBe( 2 );
    expect( h2 ).not.toBe( h1 );
    expect( nextFrameHash( scene, viewer, far, hasher ) ).toBe( h2 );
} );


test( "plain mesh nodes keep the mesh + world matrix hash and are unaffected by instanced siblings", () => {
    const { scene, viewer } = createScene();
    const hasher = createViewerStub( scene );
    const stage = createStage( viewer );

    const plain = new MeshNode( scene.createBoxMesh(), new PbrMaterial() );
    scene.addNode( plain );
    const h1 = nextFrameHash( scene, viewer, stage, hasher );
    expect( nextFrameHash( scene, viewer, stage, hasher ) ).toBe( h1 );

    plain.setLocalPosition( [0, 0, 10] );
    const h2 = nextFrameHash( scene, viewer, stage, hasher );
    expect( h2 ).not.toBe( h1 );

    // instanced ノードを足すと変わり (キャスタ集合の変化)、静止すれば安定する
    const instanced = singlePartNode( scene, 2 );
    instanced.setCount( 1 );
    scene.addNode( instanced );
    const h3 = nextFrameHash( scene, viewer, stage, hasher );
    expect( h3 ).not.toBe( h2 );
    expect( nextFrameHash( scene, viewer, stage, hasher ) ).toBe( h3 );
} );


test( "a node whose parts do not cast shadows leaves the hash alone when its instances change", () => {
    const { scene, viewer } = createScene();
    const hasher = createViewerStub( scene );
    const stage = createStage( viewer );

    const node = singlePartNode( scene, 2, { cast_shadows: false } );
    node.setCount( 1 );
    scene.addNode( node );
    const h1 = nextFrameHash( scene, viewer, stage, hasher );
    node.setInstanceTransform( 0, translation( 5 ) );
    expect( nextFrameHash( scene, viewer, stage, hasher ) ).toBe( h1 );
    expect( scene.node_renderables.length ).toBe( 1 );
} );


// 影のパスは view_mask のカスケードの bit で描くものを選び、instanced は instance_shadow_count 個を描く
test( "the hash covers the cascade bits of the view mask and the shadow instance count that the shadow pass draws, not the main view bit", () => {
    const mesh = {};
    const instance_buffer = { version: 7 };
    const renderable = ( flags ) => ( {
        mesh, world_matrix: GeoMath.setIdentity( GeoMath.createMatrix() ), model_material: { options: {} },
        instance_buffer, instance_bucket: 0, instance_count: 1, instance_shadow_count: 2, view_mask: 0b11, ...flags,
    } );
    const hashOf = ( flags ) => createViewerStub( { node_renderables: [ renderable( flags ) ], num_entities: 0 } )._computeShadowCasterHash( {} );

    const base = hashOf( {} );
    expect( hashOf( {} ) ).toBe( base );
    expect( hashOf( { instance_shadow_count: 3 } ) ).not.toBe( base );
    expect( hashOf( { view_mask: 0b01 } ) ).not.toBe( base );
    expect( hashOf( { view_mask: 0b10 } ) ).toBe( base );
} );


// 頂点フックは影の深度パスでも走るので、形を動かす uniform と LOD の入力の変化で焼き直す
test( "the hash follows the uniform values of a vertex hook and, outside instancing, the LOD inputs the hook reads", () => {
    const mesh = {};
    const reading = new MaterialHook( { vertex_glsl: "void materialVertex( inout VertexInputs v ) { v.position.z += amp * v.lod_blend; }" } );
    const fragment_only = new MaterialHook( { fragment_glsl: "void material( inout MaterialInputs m ) { m.baseColor.r = amp; }" } );
    const renderable = ( hook, flags ) => ( {
        mesh, world_matrix: GeoMath.setIdentity( GeoMath.createMatrix() ), model_material: { options: { hook } }, hook,
        view_mask: 0b11, screen_error: 12, lod_blend: 0.25, lod_level: 1, ...flags,
    } );
    const hashOf = ( hook, flags = {} ) => createViewerStub( { node_renderables: [ renderable( hook, flags ) ], num_entities: 0 } )._computeShadowCasterHash( {} );

    reading.setFloat( "amp", 1 );
    const base = hashOf( reading );
    reading.setFloat( "amp", 1 );
    expect( hashOf( reading ) ).toBe( base );
    reading.setFloat( "amp", 2 );
    const moved = hashOf( reading );
    expect( moved ).not.toBe( base );

    expect( hashOf( reading, { lod_blend: 0.5 } ) ).not.toBe( moved );
    expect( hashOf( reading, { lod_level: 2 } ) ).not.toBe( moved );
    expect( hashOf( reading, { screen_error: 13 } ) ).not.toBe( moved );

    // fragment だけのフックは深度に影響しない
    fragment_only.setFloat( "amp", 1 );
    const fragment_base = hashOf( fragment_only );
    fragment_only.setFloat( "amp", 2 );
    expect( hashOf( fragment_only ) ).toBe( fragment_base );

    // LOD の入力を読まない頂点フックは LOD の値で焼き直さない
    const not_reading = new MaterialHook( { vertex_glsl: "void materialVertex( inout VertexInputs v ) { v.position.z += amp; }" } );
    not_reading.setFloat( "amp", 1 );
    const plain = hashOf( not_reading );
    expect( hashOf( not_reading, { lod_blend: 0.5 } ) ).toBe( plain );
    expect( hashOf( not_reading, { lod_level: 2 } ) ).toBe( plain );
    expect( hashOf( not_reading, { screen_error: 13 } ) ).toBe( plain );
} );


// 同じソースのフックは variant を共有するので、値の世代は Renderable のフックから読む
test( "the hash follows the uniform values of the renderable's own hook when another hook of the same source made the variant", () => {
    const mesh = {};
    const source = { vertex_glsl: "void materialVertex( inout VertexInputs v ) { v.position.z += amp; }" };
    const first = new MaterialHook( source );
    const second = new MaterialHook( source );
    first.setFloat( "amp", 1 );
    second.setFloat( "amp", 1 );
    const model_material = { options: { hook: first } };
    const renderables = [ first, second ].map( hook => ( {
        mesh, world_matrix: GeoMath.setIdentity( GeoMath.createMatrix() ), model_material, hook, view_mask: 0b11,
    } ) );
    const hash = () => createViewerStub( { node_renderables: renderables, num_entities: 0 } )._computeShadowCasterHash( {} );

    const base = hash();
    second.setFloat( "amp", 2 );
    expect( hash() ).not.toBe( base );
} );


// ENTITY を非表示にすると主描画にモデルが出ないので、影にも出さない
test( "a hidden ENTITY category keeps models out of the shadow casters", () => {
    const mesh = {};
    const model = Object.create( ModelEntity.prototype );
    model._visibility = true;
    model.getPrimitiveProducer = () => ( { getPrimitives: () => [ { mesh, transform: GeoMath.setIdentity( GeoMath.createMatrix() ) } ] } );
    const scene = { node_renderables: [], num_entities: 1, getEntity: () => model };
    const hashOf = ( entity_visibility ) => {
        const viewer = createViewerStub( scene );
        viewer._entity_visibility = entity_visibility;
        return viewer._computeShadowCasterHash( {} );
    };
    const empty = createViewerStub( { node_renderables: [], num_entities: 0 } );
    empty._entity_visibility = true;

    expect( hashOf( true ) ).not.toBe( empty._computeShadowCasterHash( {} ) );
    expect( hashOf( false ) ).toBe( empty._computeShadowCasterHash( {} ) );

    const hidden = createViewerStub( { num_entities: 1, getEntity: () => { throw new Error( "entities must not be read" ); } } );
    hidden._entity_visibility = false;
    expect( hidden._encodeModelShadowCasters( {}, GeoMath.createMatrix() ) ).toBe( 0 );
} );
