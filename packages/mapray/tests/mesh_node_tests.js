// MeshNode と Scene のフレーム処理 (Renderable 収集・カリング・半透明統合) の
// ユニットテスト。
//
// カリングは視点空間の平面と境界球から期待値を組み、収集の冪等性は
// Viewer のフレーム番号を進めずに木を変更して検証する。
import { createGLStub, StubTexture, StubRenderbuffer, StubFramebuffer } from "./mocks/webgl2-stub.cjs";
import RenderStage from "../dist/es/RenderStage";
import { createGLEnvStub } from "./mocks/glenv-stub.js";

global.WebGLTexture      = StubTexture;
global.WebGLRenderbuffer = StubRenderbuffer;
global.WebGLFramebuffer  = StubFramebuffer;

import GeoMath from "../dist/es/GeoMath";
import Scene from "../dist/es/Scene";
import Node from "../dist/es/Node";
import MeshNode, { meshVariantOptions } from "../dist/es/MeshNode";
import Mesh from "../dist/es/Mesh";
import ModelEntity from "../dist/es/ModelEntity";
import GeospatialAnchor from "../dist/es/GeospatialAnchor";
import PbrMaterial from "../dist/es/PbrMaterial";
import ModelMaterial from "../dist/es/ModelMaterial";
import MaterialHook, { STAGE_FRAGMENT } from "../dist/es/MaterialHook";
import AltitudeMode from "../dist/es/AltitudeMode";
import DebugStats from "../dist/es/DebugStats";
import Primitive from "../dist/es/Primitive";
import FrameTextures from "../dist/es/FrameTextures";
import RenderState from "../dist/es/gpu/RenderState";
import { withLogger } from "./helpers/logs";
import { fakeTexture } from "./helpers/texture";
import { createShadowStage } from "./helpers/shadow_stage";


// --- ヘルパー ---------------------------------------------------------

/** Scene の構築に必要な分だけの viewer / glenv モックで実 Scene を作る */
function createScene( stub_options = {} )
{
    const stub = createGLStub( stub_options );
    const viewer = withLogger( {
        // updateNodeFrame は主カメラの姿勢と視体積 (と影のカスケード) から判定のビューを作る
        canvas_element: { width: 4, height: 4 },
        camera: {
            canvas_size: { width: 4, height: 4 },
            getFocalLength: () => 4,
            view_to_gocs: GeoMath.setIdentity( GeoMath.createMatrix() ),
            volume_planes: [],
            createRenderInfo() { return { volume_planes: this.volume_planes }; },
        },
        computeShadowCascadeViewProjs: () => false,
        frame_number: 1,
        globe: { dem_area_updated: { isEmpty: () => true } },
        getElevation: () => 0,
        getVisibility: () => true,
    } );
    viewer.glenv = createGLEnvStub( stub );
    const scene = new Scene( viewer, viewer.glenv );
    return { scene, viewer, stub };
}


/**
 * 描画リストの構築に必要な RenderStage のモック。
 * 描画を要求されたマテリアルと Renderable は `requested` に記録する。
 * `encode` を指定すると実際の RenderStage で記録し、ディスクリプタを含む描画命令を `encoded` に保存する。
 */
function createStage( viewer, { target = "SCENE", planes = [], encode = false } = {} )
{
    const stage = {
        viewer,
        getRenderTarget: () => target,
        getVolumePlanes: () => planes,
        gocs_to_view: GeoMath.setIdentity( GeoMath.createMatrix() ),
        _view_to_clip: GeoMath.setIdentity( GeoMath.createMatrix() ),
        view_to_gocs: GeoMath.setIdentity( GeoMath.createMatrix() ),
        onPushPrimitive( primitive, pick_object ) {
            primitive.rid = this.pushed.length;
            this.pushed.push( pick_object );
        },
        pushed: [],
        encodeOrSkipPrimitive() {},
        encodeOpaquePrimitives: RenderStage.prototype.encodeOpaquePrimitives,
        drawPendingGaussianSplats: () => {},
        requested: [],
        encodeRenderable( _pass, material, renderable ) { this.requested.push( { material, renderable } ); return true; },
    };
    if ( encode ) {
        Object.assign( stage, {
            gocs_to_clip: GeoMath.setIdentity( GeoMath.createMatrix() ),
            getTranslucentAlpha: () => 1,
            getTranslucentMode: () => false,
            punctual_grid: null,
            frame_textures: new FrameTextures(),
            display_to_scene: 1,
            // マテリアルはディスクリプタを取得するときのキーにしか使わない
            render_pass: {},
        } );
        stage.encoded = createShadowStage( undefined, stage ).encoded;
    }
    // SCENE のステージは主カメラで描く。updateNodeFrame は主カメラ (viewer.camera) から判定する
    if ( target === "SCENE" ) {
        viewer.camera.volume_planes = planes;
        viewer.camera.view_to_gocs = stage.view_to_gocs;
    }
    return stage;
}


function createMeshNode( scene, material_options = {} )
{
    return new MeshNode( scene.createBoxMesh(), new PbrMaterial( material_options ) );
}


// --- Renderable の収集 ------------------------------------------------

test( "updateNodeFrame collects renderables from visible mesh nodes", () => {
    const { scene, viewer } = createScene();
    const stage = createStage( viewer );

    const group = new Node();
    const mesh_node = createMeshNode( scene );
    group.addChild( mesh_node );
    scene.addNode( group );

    scene.updateNodeFrame( stage );

    expect( scene._renderables.length ).toBe( 1 );
    const renderable = scene._renderables[0];
    expect( renderable.node ).toBe( mesh_node );
    expect( renderable.mesh ).toBe( mesh_node.mesh );
    expect( renderable.material ).toBe( mesh_node.material );
    // world 行列はノード内部キャッシュへの参照 (フレーム毎にコピーしない)
    expect( renderable.world_matrix ).toBe( mesh_node._world_matrix );
} );


test( "invisible subtrees are skipped during collection", () => {
    const { scene, viewer } = createScene();
    const stage = createStage( viewer );

    const group = new Node();
    const child = createMeshNode( scene );
    const hidden_self = createMeshNode( scene );
    group.addChild( child );
    group.addChild( hidden_self );
    scene.addNode( group );

    hidden_self.setVisible( false );
    scene.updateNodeFrame( stage );
    expect( scene._renderables.length ).toBe( 1 );
    expect( scene._renderables[0].node ).toBe( child );

    // 祖先の非可視で部分木ごとスキップされる
    group.setVisible( false );
    viewer.frame_number = 2;
    scene.updateNodeFrame( stage );
    expect( scene._renderables.length ).toBe( 0 );
} );


test( "updateNodeFrame collects once per frame unless the tree changes", () => {
    const { scene, viewer } = createScene();
    const stage = createStage( viewer );

    scene.addNode( createMeshNode( scene ) );
    scene.updateNodeFrame( stage );
    expect( scene._renderables.length ).toBe( 1 );
    const serial = scene.collect_serial;

    // 同一フレーム内の再呼び出しは、木が変わらなければ再収集しない
    scene.updateNodeFrame( stage );
    expect( scene.collect_serial ).toBe( serial );

    // 木が変われば同じフレームでも再収集する
    scene.addNode( createMeshNode( scene ) );
    scene.updateNodeFrame( stage );
    expect( scene._renderables.length ).toBe( 2 );

    // フレームが進むと再収集する
    viewer.frame_number = 2;
    scene.updateNodeFrame( stage );
    expect( scene.collect_serial ).toBe( serial + 2 );
} );


test( "updateNodeFrame reevaluates the elevation of clamp anchors", () => {
    const { scene, viewer } = createScene();
    const stage = createStage( viewer );

    let queried = 0;
    viewer.getElevation = () => { ++queried; return 100; };

    const anchor = new GeospatialAnchor();
    anchor.setAltitudeMode( AltitudeMode.CLAMP );
    anchor.addChild( createMeshNode( scene ) );
    scene.addNode( anchor );

    scene.updateNodeFrame( stage );
    expect( queried ).toBe( 1 );

    // シーンから外れたら問い合わせない
    scene.removeNode( anchor );
    viewer.frame_number = 2;
    scene.updateNodeFrame( stage );
    expect( queried ).toBe( 1 );
} );


// --- 視錐台カリング ---------------------------------------------------

test( "renderables outside the view volume are culled", () => {
    const { scene, viewer } = createScene();

    const mesh_node = createMeshNode( scene );  // 単位箱 (境界球半径 sqrt(3)/2)
    scene.addNode( mesh_node );

    // 平面 z <= -10 の外側 (原点の球は dist = -10 < -radius)
    const cull_stage = createStage( viewer, { planes: [ [0, 0, 1, -10] ] } );
    scene.updateNodeFrame( cull_stage );

    const op = [], tp = [];
    scene._classify_renderables( cull_stage, op, [], tp );
    expect( op.length ).toBe( 0 );
    expect( tp.length ).toBe( 0 );

    // 境界に接する球は残る。判定は収集のときに主カメラの視体積で行うので、次のフレームで集め直す
    const near_stage = createStage( viewer, { planes: [ [0, 0, 1, 0] ] } );
    viewer.frame_number = 2;
    scene.updateNodeFrame( near_stage );
    const op2 = [], tp2 = [];
    scene._classify_renderables( near_stage, op2, [], tp2 );
    expect( op2.length ).toBe( 1 );
} );


// 視点空間の平面 x >= 0。主カメラを GOCS の x = -10 に置くと、x = -5 の箱が中に入る
const X0 = [ [1, 0, 0, 0] ];

function cameraAt( viewer, x )
{
    const view_to_gocs = GeoMath.setIdentity( GeoMath.createMatrix() );
    view_to_gocs[12] = x;
    viewer.camera.view_to_gocs = view_to_gocs;
}


// フレームの中でカメラを動かす前にピックした (StandardUIViewer のドラッグ) フレームの主描画
test( "a mesh node seen only by the moved camera is drawn in a frame first collected by a pick before the move", () => {
    const { scene, viewer } = createScene();
    const mesh_node = createMeshNode( scene );
    mesh_node.setLocalPosition( [ -5, 0, 0 ] );
    scene.addNode( mesh_node );
    const main = createStage( viewer, { planes: X0 } );

    cameraAt( viewer, 0 );
    scene.updateNodeFrame( createStage( viewer, { target: "RID" } ) );
    cameraAt( viewer, -10 );
    scene.updateNodeFrame( main );

    const op = [];
    scene._classify_renderables( main, op, [], [] );
    expect( op.map( r => r.node ) ).toEqual( [ mesh_node ] );
} );


// アプリがフレームの間にカメラを変えてからピックする
test( "a pick between frames after the camera moved still finds a mesh node seen only by the moved camera", () => {
    const { scene, viewer } = createScene();
    const mesh_node = createMeshNode( scene );
    mesh_node.setLocalPosition( [ -5, 0, 0 ] );
    scene.addNode( mesh_node );
    const main = createStage( viewer, { planes: X0 } );
    cameraAt( viewer, 0 );
    scene.updateNodeFrame( main );
    const op = [];
    scene._classify_renderables( main, op, [], [] );
    expect( op ).toEqual( [] );

    cameraAt( viewer, -10 );
    const pick = createStage( viewer, { target: "RID" } );
    scene.updateNodeFrame( pick );
    scene._classify_renderables( pick, [], [], [] );
    expect( pick.pushed ).toEqual( [ mesh_node ] );
} );


test( "culling accounts for node scale and sets sort_z", () => {
    const { scene, viewer } = createScene();

    const mesh_node = createMeshNode( scene );
    mesh_node.setLocalPosition( [0, 0, -5] );
    mesh_node.setLocalScale( [20, 1, 1] );  // 半径 sqrt(3)/2 * 20 > 5
    scene.addNode( mesh_node );

    const stage = createStage( viewer, { planes: [ [0, 0, 1, 0] ] } );
    scene.updateNodeFrame( stage );

    const op = [], tp = [];
    scene._classify_renderables( stage, op, [], tp );
    expect( op.length ).toBe( 1 );
    expect( op[0].sort_z ).toBeCloseTo( -5, 12 );

    // スケールを戻すと平面の外
    mesh_node.setLocalScale( [1, 1, 1] );
    viewer.frame_number = 2;
    scene.updateNodeFrame( stage );
    const op2 = [], tp2 = [];
    scene._classify_renderables( stage, op2, [], tp2 );
    expect( op2.length ).toBe( 0 );
} );


test( "a mesh node whose hook moves vertices is drawn even when its mesh sphere is outside the view", () => {
    const { scene, viewer } = createScene();

    const vertex_hooked = createMeshNode( scene );
    vertex_hooked.setMaterialHook( new MaterialHook( { vertex_glsl: "void materialVertex( inout VertexInputs v ) { v.position.z += 100.0; }" } ) );
    const fragment_hooked = createMeshNode( scene );
    fragment_hooked.setMaterialHook( new MaterialHook( { fragment_glsl: "void material( inout MaterialInputs m ) { m.baseColor.rgb = vec3( 1.0 ); }" } ) );
    scene.addNode( vertex_hooked );
    scene.addNode( fragment_hooked );

    // 平面 z <= -10 の外側。頂点を動かさないフックの方はカリングされる
    const stage = createStage( viewer, { planes: [ [0, 0, 1, -10] ] } );
    scene.updateNodeFrame( stage );
    const op = [], tp = [];
    scene._classify_renderables( stage, op, [], tp );
    expect( op.length ).toBe( 1 );
    expect( op[0].node ).toBe( vertex_hooked );
    expect( tp.length ).toBe( 0 );
} );


// --- 不透明・半透明の振り分け ------------------------------------------

test( "BLEND and translucent base colors go to the translucent list", () => {
    const { scene, viewer } = createScene();
    const stage = createStage( viewer );

    const opaque = createMeshNode( scene );
    const blend = createMeshNode( scene, { alpha_mode: PbrMaterial.AlphaMode.BLEND } );
    const faded = createMeshNode( scene, { alpha_mode: PbrMaterial.AlphaMode.BLEND, base_color: [1, 1, 1, 0.5] } );
    const opaque_faded = createMeshNode( scene, { base_color: [1, 1, 1, 0.5] } );
    scene.addNode( opaque );
    scene.addNode( blend );
    scene.addNode( faded );
    scene.addNode( opaque_faded );

    scene.updateNodeFrame( stage );
    const op = [], tp = [];
    scene._classify_renderables( stage, op, [], tp );

    expect( op.map( r => r.node ) ).toEqual( [opaque, opaque_faded] );
    expect( tp.map( r => r.node ) ).toEqual( [blend, faded] );
} );


test( "equal material variants share one ModelMaterial program", () => {
    const { scene, viewer } = createScene();
    const stage = createStage( viewer );

    scene.addNode( createMeshNode( scene ) );
    scene.addNode( createMeshNode( scene ) );
    scene.updateNodeFrame( stage );

    const [a, b] = scene._renderables;
    expect( a.model_material ).toBe( b.model_material );
    expect( a.rid_material ).toBe( b.rid_material );
    expect( a.rid_material ).not.toBe( a.model_material );
} );


test( "changing a material texture re-resolves the variant without touching the node", () => {
    const { scene, viewer } = createScene();
    const orm = fakeTexture( { handle: "orm" } );
    const material = new PbrMaterial( { metallic_roughness_texture: { texture: orm, tex_coord: 0 } } );
    const node = new MeshNode( scene.createBoxMesh(), material );
    scene.addNode( node );
    scene.updateNodeFrame( createStage( viewer ) );
    const before = scene._renderables[0].model_material;

    // 同じ ORM を遮蔽にも使う → 遮蔽の sampler を共有する variant に替わる
    material.setOcclusionTexture( { texture: orm, tex_coord: 0, strength: 1 } );
    viewer.frame_number++;
    scene.updateNodeFrame( createStage( viewer ) );
    const shared = scene._renderables[0].model_material;
    expect( shared ).not.toBe( before );
    expect( shared._options.occlusion_from_mr_map ).toBe( true );

    // 別のテクスチャへ差し替えると共有をやめる
    material.setOcclusionTexture( { texture: fakeTexture( { handle: "ao" } ), tex_coord: 0, strength: 1 } );
    viewer.frame_number++;
    scene.updateNodeFrame( createStage( viewer ) );
    const separate = scene._renderables[0].model_material;
    expect( separate._options.occlusion_from_mr_map ).toBe( false );
    expect( separate._options.has_occlusion_map ).toBe( true );

    // 係数だけの変更では作り直さない
    material.setRoughness( 0.5 );
    viewer.frame_number++;
    scene.updateNodeFrame( createStage( viewer ) );
    expect( scene._renderables[0].model_material ).toBe( separate );
} );


// --- variant の解決失敗 ------------------------------------------------

test( "a mesh node whose variant cannot be built is skipped without resolving again or throwing", () => {
    // 共有の sampler (影・環境・大気) だけで fragment の上限を超えるので、どの variant も機能を落としきっても作れない
    const { scene, viewer } = createScene( { max_texture_image_units: 4, max_combined_texture_image_units: 32 } );
    const stage = createStage( viewer );

    const mesh_node = createMeshNode( scene );
    mesh_node.setName( "broken" );
    scene.addNode( mesh_node );

    const received = [];
    scene.viewer.addEventListenerForLog( info => { received.push( info ); } );
    const reported = () => received.map( info => [ info.code, info.target, info.level, info.source ] );
    const intern = jest.spyOn( ModelMaterial, "internVariant" );
    try {
        viewer.frame_number = 1;
        expect( () => scene.updateNodeFrame( stage ) ).not.toThrow();
        expect( scene._renderables.length ).toBe( 0 );
        expect( reported() ).toEqual( [ [ "shader_error", mesh_node, "error", "rendering" ] ] );
        expect( received[0].message ).toContain( "broken" );
        expect( received[0].message ).toContain( "even after dropping every optional sampler" );
        expect( intern ).toHaveBeenCalledTimes( 1 );

        // 2 フレーム目以降は解決し直さず、例外も通知も出さない
        for ( let frame = 2; frame <= 3; ++frame ) {
            viewer.frame_number = frame;
            expect( () => scene.updateNodeFrame( stage ) ).not.toThrow();
            expect( scene._renderables.length ).toBe( 0 );
        }
        expect( intern ).toHaveBeenCalledTimes( 1 );
        expect( received.length ).toBe( 1 );

        // マテリアルを差し替えると解決し直し、失敗をもう一度ログにする
        mesh_node.setMaterial( new PbrMaterial( { alpha_mode: PbrMaterial.AlphaMode.MASK } ) );
        viewer.frame_number = 4;
        scene.updateNodeFrame( stage );
        expect( scene._renderables.length ).toBe( 0 );
        expect( intern ).toHaveBeenCalledTimes( 2 );
        expect( reported() ).toEqual( [ [ "shader_error", mesh_node, "error", "rendering" ], [ "shader_error", mesh_node, "error", "rendering" ] ] );
    }
    finally {
        intern.mockRestore();
    }
} );


// --- 半透明リストの統合ソート ------------------------------------------

/** 擬似 Primitive (instanceof Primitive を満たす) */
function fakePrimitive( sort_z )
{
    const primitive = new Primitive( null, null, null, null );
    primitive.sort_z = sort_z;
    return primitive;
}


/** 積む順の記録だけを行う擬似 Renderable */
function fakeRenderable( sort_z )
{
    return {
        sort_z,
        blend: true,
        material: new PbrMaterial(),
        model_material: { selectDrawMaterial() { return this; } },
        rid_material:   { selectDrawMaterial() { return this; } },
        mesh: {},
        world_matrix: GeoMath.setIdentity( GeoMath.createMatrix() ),
    };
}


test( "translucent primitives and renderables sort together by sort_z", () => {
    const { scene, viewer } = createScene();
    const stage = createStage( viewer );

    const order = [];
    const near_prim  = fakePrimitive( -2 );
    const far_prim   = fakePrimitive( -30 );
    const renderable = fakeRenderable( -10 );
    stage.encodeOrSkipPrimitive = primitive => { order.push( primitive ); };
    stage.encodeRenderable = ( _pass, material, item ) => { order.push( item ); return true; };

    scene._draw_translucent_primitives( stage, [near_prim, renderable, far_prim] );

    // 遠方 -> 近接 (Z 昇順)
    expect( order ).toEqual( [far_prim, renderable, near_prim] );
} );


// 群の順は内容から決まる鍵 (variant の options の鍵、マテリアルとメッシュの生成の順、巻き順、位置のセル) で決める。
// 絵がカメラやカリングで残った集合に依らないための順 (深度の分解能より近い 2 面は後に描いた方が勝つ)
test( "opaque renderables are drawn grouped by variant, material and mesh in stable key order and near to far inside a group", () => {
    const { scene, viewer } = createScene();
    viewer.debug_stats = new DebugStats();
    const variant = ( name, order_key ) => ( { name, order_key, selectDrawMaterial() { return this; } } );
    const p1 = variant( "p1", "variant-b" ), p2 = variant( "p2", "variant-a" );
    const m1 = new PbrMaterial(), m2 = new PbrMaterial();
    const mesh_a = { creation_serial: 2 }, mesh_b = { creation_serial: 1 };
    const world_matrix = GeoMath.setIdentity( GeoMath.createMatrix() );
    const item = ( name, sort_z, program, material, mesh ) => ( { name, sort_z, material, mesh, world_matrix, model_material: program, rid_material: program } );
    const items = [
        item( "e", -5, p2, m1, mesh_b ),
        item( "c", -3, p1, m2, mesh_a ),
        item( "a", -1, p1, m1, mesh_a ),
        item( "f", -6, p1, m1, mesh_b ),
        item( "b", -2, p2, m1, mesh_a ),
        item( "d", -4, p1, m1, mesh_a ),
    ];

    const stage = createStage( viewer );
    scene._draw_opaque_renderables( stage, items );

    expect( stage.requested.map( r => r.renderable.name ) ).toEqual( [ "e", "b", "f", "a", "d", "c" ] );
    expect( stage.requested.map( r => r.material.name ) ).toEqual( [ "p2", "p2", "p1", "p1", "p1", "p1" ] );
    expect( viewer.debug_stats.num_scene_program_binds ).toBe( 2 );
} );


test( "adding or removing a nearer renderable of another material does not change the relative order of the existing groups", () => {
    const { scene, viewer } = createScene();
    const mesh = scene.createBoxMesh();
    const materials = [ new PbrMaterial(), new PbrMaterial(), new PbrMaterial() ];
    const nodes = [ 0, 1, 2, 0, 1, 2 ].map( ( k, i ) => {
        const node = new MeshNode( mesh, materials[k] );
        node.setLocalPosition( [ 0, 0, -2 - i ] );
        scene.addNode( node );
        return node;
    } );
    // 最も近い、最後のマテリアルの箱
    const nearer = new MeshNode( mesh, materials[2] );
    nearer.setLocalPosition( [ 0, 0, -1 ] );
    scene.addNode( nearer );
    scene.updateNodeFrame( createStage( viewer ) );
    const sorted = input => {
        const copy = input.slice();
        scene._sort_opaque_renderables( copy, false );
        return copy.map( r => r.node ).filter( n => n !== nearer );
    };
    const all = scene.node_renderables.slice();

    const without = sorted( all.filter( r => r.node !== nearer ) );
    expect( sorted( all ) ).toEqual( without );
    expect( without ).toEqual( [ nodes[0], nodes[3], nodes[1], nodes[4], nodes[2], nodes[5] ] );
} );


test( "renderables of one material in two position cells form two contiguous runs ordered by cell, near to far inside each", () => {
    const { scene, viewer } = createScene();
    const mesh = scene.createBoxMesh();
    const material = new PbrMaterial();
    // x = 10 はセル 0、x = 5000 はセル 2 (一辺 2048 m)
    const nodes = [ [ 5000, 0, -1 ], [ 10, 0, -2 ], [ 5000, 0, -3 ], [ 10, 0, -4 ] ].map( p => {
        const node = new MeshNode( mesh, material );
        node.setLocalPosition( p );
        scene.addNode( node );
        return node;
    } );
    scene.updateNodeFrame( createStage( viewer ) );
    const list = scene.node_renderables.slice();

    scene._sort_opaque_renderables( list, false );

    expect( list.map( r => r.node ) ).toEqual( [ nodes[1], nodes[3], nodes[0], nodes[2] ] );
    expect( list.map( r => r.cell_x ) ).toEqual( [ 0, 0, 2, 2 ] );
} );


// カリングを止めると主カメラの後ろ (視点空間の z > 0) のものも並びに入る。それが最も近くても、見えているものの順は変わらない
test( "adding an off-screen renderable does not change the order of the visible ones", () => {
    const { scene, viewer } = createScene();
    const mesh = scene.createBoxMesh();
    const a = new PbrMaterial(), b = new PbrMaterial();
    [ a, b, a, b ].forEach( ( material, i ) => {
        const node = new MeshNode( mesh, material );
        node.setLocalPosition( [ 0, 0, -1 - i ] );
        scene.addNode( node );
    } );
    const behind = new MeshNode( mesh, b );
    behind.setLocalPosition( [ 0, 0, 5 ] );
    scene.addNode( behind );
    scene.updateNodeFrame( createStage( viewer ) );
    const all = scene.node_renderables.slice();
    const visible = all.filter( r => r.node !== behind );
    const sorted = input => {
        const copy = input.slice();
        scene._sort_opaque_renderables( copy, false );
        return copy.map( r => r.node ).filter( n => n !== behind );
    };

    expect( all.find( r => r.node === behind ).sort_z ).toBeGreaterThan( 0 );
    expect( sorted( all ) ).toEqual( sorted( visible ) );
    expect( sorted( visible ).map( n => n.material ) ).toEqual( [ a, a, b, b ] );
} );


test( "mirrored renderables form their own contiguous group", () => {
    const { scene, viewer } = createScene();
    const mesh = scene.createBoxMesh();
    const material = new PbrMaterial();
    [ false, true, false, true, false ].forEach( ( mirrored, i ) => {
        const node = new MeshNode( mesh, material );
        node.setLocalPosition( [ 0, 0, -1 - i ] );
        if ( mirrored ) node.setLocalScale( [ 1, 1, -1 ] );
        scene.addNode( node );
    } );
    scene.updateNodeFrame( createStage( viewer ) );
    const list = scene.node_renderables.slice();

    scene._sort_opaque_renderables( list, false );

    expect( list.map( r => r.mirrored ) ).toEqual( [ false, false, false, true, true ] );
    expect( list.map( r => r.sort_z ) ).toEqual( [ -1, -3, -5, -2, -4 ] );
} );


test( "an entity primitive between translucent renderables makes the next renderable bind its program again", () => {
    const { scene, viewer } = createScene();
    viewer.debug_stats = new DebugStats();
    const program = { selectDrawMaterial() { return this; } };
    const renderable = sort_z => ( { sort_z, blend: true, material: new PbrMaterial(), model_material: program, rid_material: program, mesh: {} } );
    const stage = createStage( viewer );

    scene._draw_translucent_primitives( stage, [ renderable( -1 ), renderable( -2 ) ] );
    expect( viewer.debug_stats.num_scene_program_binds ).toBe( 1 );

    viewer.debug_stats.num_scene_program_binds = 0;
    scene._draw_translucent_primitives( stage, [ renderable( -1 ), fakePrimitive( -2, [] ), renderable( -3 ) ] );
    expect( viewer.debug_stats.num_scene_program_binds ).toBe( 2 );
} );


// --- 両面描画 ------------------------------------------------------------

/** シーングラフに MeshNode を一つ置き、実際の RenderStage が記録した不透明描画を返す。 */
function encodeOpaque( material_options, mirrored = false )
{
    const { scene, viewer } = createScene();
    const node = createMeshNode( scene, material_options );
    node.setLocalPosition( [ 0, 0, -1 ] );
    if ( mirrored ) node.setLocalScale( [ 1, 1, -1 ] );
    scene.addNode( node );
    const stage = createStage( viewer, { encode: true } );
    scene.updateNodeFrame( stage );
    const op = [];
    scene._classify_renderables( stage, op, [], [] );
    scene._draw_opaque_renderables( stage, op );
    return stage.encoded;
}


test( "a doubleSided renderable is encoded with culling off", () => {
    const encoded = encodeOpaque( { double_sided: true } );
    expect( encoded.map( e => e.option.render_state.cull ) ).toEqual( [ RenderState.CullMode.NONE ] );
} );


test( "a single-sided renderable is encoded with the list's culling", () => {
    const encoded = encodeOpaque( {} );
    expect( encoded.map( e => e.option.render_state.cull ) ).toEqual( [ RenderState.CullMode.BACK ] );
} );


// --- 大気ライティングの全体デフォルト ---------------------------------------

test( "changing Atmosphere.default_lighting_mode re-resolves the variants of mesh nodes", () => {
    const { scene, viewer } = createScene();
    const stage = createStage( viewer );
    viewer.atmosphere = { default_lighting_mode: "auto" };

    scene.addNode( createMeshNode( scene ) );
    scene.updateNodeFrame( stage );
    const before = scene._renderables[0].model_material;

    viewer.atmosphere.default_lighting_mode = "off";
    viewer.frame_number++;
    scene.updateNodeFrame( stage );
    const after = scene._renderables[0].model_material;

    expect( after ).not.toBe( before );
    expect( after._options.atmosphere_lighting_mode ).toBe( "off" );
} );


// --- RID (ピック) パス --------------------------------------------------

test( "the RID pass numbers renderables and registers their nodes", () => {
    const { scene, viewer } = createScene();

    const mesh_node = createMeshNode( scene );
    scene.addNode( mesh_node );
    scene.updateNodeFrame( createStage( viewer ) );

    const rid_stage = createStage( viewer, { target: "RID" } );
    const op = [], tp = [];
    scene._classify_renderables( rid_stage, op, [], tp );

    expect( rid_stage.pushed ).toEqual( [mesh_node] );
    expect( op[0].rid ).toBe( 0 );
} );


test( "the RID pass draws with the shared rid variant", () => {
    const { scene, viewer } = createScene();

    const renderable = fakeRenderable( -1 );
    renderable.model_material = { name: "model", selectDrawMaterial() { return this; } };
    renderable.rid_material   = { name: "rid", selectDrawMaterial() { return this; } };
    const rid_stage = createStage( viewer, { target: "RID" } );
    const stage = createStage( viewer );

    scene._encodeRenderable( rid_stage, renderable, null, null );
    scene._encodeRenderable( stage, renderable, null, null );

    expect( [ ...rid_stage.requested, ...stage.requested ].map( r => r.material.name ) ).toEqual( [ "rid", "model" ] );
} );


// --- drawPbrMeshes の二重描画防止 ---------------------------------------

test( "draw leaves the tree to drawPbrMeshes only when told the scene-referred meshes are drawn", () => {
    const { scene, viewer } = createScene();
    const stage = createStage( viewer );

    const classified = [];
    scene._classify_renderables = ( st ) => { classified.push( st ); };
    scene._draw_primitive_lists = () => {};
    scene._draw_anchor_primitives = () => {};

    // drawPbrMeshes を通したフレーム (RenderStage が skip_scene_referred を真で呼ぶ)
    scene.draw( stage, undefined, true );
    expect( classified ).toEqual( [] );

    // 通していないフレーム・pick では draw が木も描く
    scene.draw( stage );
    const rid = createStage( viewer, { target: "RID" } );
    scene.draw( rid );
    expect( classified ).toEqual( [ stage, rid ] );
} );


test( "draw leaves out the tree when node_visible is false and keeps it when only entities are hidden", () => {
    const { scene, viewer } = createScene();
    const rid = createStage( viewer, { target: "RID" } );

    let classified = 0;
    scene._classify_renderables = () => { ++classified; };
    scene._draw_primitive_lists = () => {};
    scene._draw_anchor_primitives = () => {};

    scene.draw( rid, undefined, false, true, false );
    expect( classified ).toBe( 0 );
    scene.draw( rid, undefined, false, false, true );
    expect( classified ).toBe( 1 );
} );


test( "drawPbrMeshes takes model entities but leaves anchored ones to the tonemapped pass", () => {
    const { scene } = createScene();

    const model = new ModelEntity( scene );
    expect( model.scene_referred ).toBe( true );

    model.setAnchorMode( true );
    expect( model.scene_referred ).toBe( false );
} );


test( "the renderable reads the copy only for a transmissive, non-BLEND material drawn at the full quality", () => {
    const { scene, viewer } = createScene();
    const stage = createStage( viewer );
    const glass = createMeshNode( scene, { transmission: 1 } );
    const blended = createMeshNode( scene, { transmission: 1, alpha_mode: PbrMaterial.AlphaMode.BLEND } );
    const plain = createMeshNode( scene, {} );
    for ( const node of [ glass, blended, plain ] ) scene.addNode( node );
    scene.updateNodeFrame( stage );
    const of = node => scene._renderables.find( r => r.node === node );
    expect( of( glass ).transmission ).toBe( true );
    expect( of( blended ).transmission ).toBe( false );
    expect( of( blended ).blend ).toBe( true );
    expect( of( plain ).transmission ).toBe( false );
} );


test( "a mesh without TEXCOORD drops the transmission and thickness maps (the samplers would read one texel)", () => {
    const { scene, viewer } = createScene();
    const stage = createStage( viewer );
    const tex = { texture: fakeTexture(), tex_coord: 0 };
    const mesh = scene.createBoxMesh();
    delete mesh.attribute_data["a_texcoord"];
    const node = new MeshNode( mesh, new PbrMaterial( { transmission: 1, transmission_texture: tex, volume: { thickness: 1, thickness_texture: tex, attenuation_distance: Infinity, attenuation_color: [1, 1, 1] } } ) );
    scene.addNode( node );
    scene.updateNodeFrame( stage );
    const options = scene._renderables.find( r => r.node === node ).model_material.options;
    expect( options.has_transmission ).toBe( true );
    expect( options.has_volume ).toBe( true );
    expect( options.has_transmission_map ).toBe( false );
    expect( options.has_volume_map ).toBe( false );
} );


// --- 鏡像の巻き順 ---------------------------------------------------------

test( "a mirrored renderable is encoded with the front face reversed", () => {
    const { scene, viewer } = createScene();
    const mesh = scene.createBoxMesh();
    [ true, false ].forEach( ( mirrored, i ) => {
        const node = new MeshNode( mesh, new PbrMaterial() );
        node.setLocalPosition( [ 0, 0, -1 - i ] );
        if ( mirrored ) node.setLocalScale( [ 1, 1, -1 ] );
        scene.addNode( node );
    } );
    const stage = createStage( viewer, { encode: true } );
    scene.updateNodeFrame( stage );
    const op = [];
    scene._classify_renderables( stage, op, [], [] );
    scene._draw_primitive_lists( stage, { opaque: [], snapshot: [], translucent: [], anchor: {} }, op, [] );
    const front_face = mirrored => stage.encoded.find( e => e.renderable.mirrored === mirrored ).option.render_state.front_face;
    expect( stage.encoded.length ).toBe( 2 );
    expect( front_face( true ) ).toBe( RenderState.FrontFace.CW );
    expect( front_face( false ) ).toBe( RenderState.FrontFace.CCW );
} );


test( "a MeshNode under a negatively scaled node reports a mirrored renderable", () => {
    const { scene } = createScene();
    const parent = new Node();
    parent.setLocalScale( [ 1, -1, 1 ] );
    const node = createMeshNode( scene );
    parent.addChild( node );
    scene.addNode( parent );
    node.getWorldMatrix( GeoMath.createMatrix() );
    expect( node._updateRenderable( scene, node.drawable_mesh ).mirrored ).toBe( true );
    parent.setLocalScale( [ 1, 1, 1 ] );
    node.getWorldMatrix( GeoMath.createMatrix() );
    expect( node._updateRenderable( scene, node.drawable_mesh ).mirrored ).toBe( false );
} );


test( "a mirrored translucent renderable is encoded with the front face reversed", () => {
    const { scene, viewer } = createScene();
    const node = createMeshNode( scene, { alpha_mode: PbrMaterial.AlphaMode.BLEND } );
    node.setLocalPosition( [ 0, 0, -1 ] );
    node.setLocalScale( [ 1, 1, -1 ] );
    scene.addNode( node );
    const stage = createStage( viewer, { encode: true } );
    scene.updateNodeFrame( stage );
    const translucent = [];
    scene._classify_renderables( stage, [], [], translucent );
    scene._draw_primitive_lists( stage, { opaque: [], snapshot: [], translucent, anchor: {} }, [], [] );
    expect( stage.encoded.map( e => e.option.render_state.front_face ) ).toEqual( [ RenderState.FrontFace.CW ] );
} );


test( "the variant of a mesh without normals is chosen without the WebGL2 context, so it also works on WebGPU", () => {
    const stub = createGLStub();
    const glenv = createGLEnvStub( stub );
    const mesh = new Mesh( glenv, { vtype: [ { name: "a_position", size: 3 } ], vertices: [ 0, 0, 0,  1, 0, 0,  0, 1, 0 ] } );
    const lines = new Mesh( glenv, { vtype: [ { name: "a_position", size: 3 } ], vertices: [ 0, 0, 0,  1, 0, 0 ], ptype: "lines" } );
    // WebGPU の GLEnv は context を持たない
    glenv._backend = "webgpu";
    const scene = { glenv, pbr_quality: "full" };
    expect( meshVariantOptions( scene, mesh, new PbrMaterial(), null, new Node() ).flat_normal ).toBe( true );
    expect( meshVariantOptions( scene, lines, new PbrMaterial(), null, new Node() ).flat_normal ).toBe( false );
} );



// --- フックのパイプラインの確認 ----------------------------------------------

/** 手前に置いた箱 2 つ (後ろの 1 つにフック) を 1 フレーム積み、積んだ描画を返す */
function hookedFrame( scene, viewer, frame )
{
    viewer.frame_number = frame;
    const stage = createStage( viewer, { encode: true } );
    scene.updateNodeFrame( stage );
    const op = [];
    scene._classify_renderables( stage, op, [], [] );
    scene._draw_opaque_renderables( stage, op );
    return stage.encoded;
}


function hookedScene()
{
    const { scene, viewer } = createScene();
    const hook = new MaterialHook( { fragment_glsl: "void material( inout MaterialInputs m ) { m.baseColor.rgb = vec3( 1.0 ); }" } );
    const plain = createMeshNode( scene );
    const hooked = createMeshNode( scene );
    plain.setLocalPosition( [ 0, 0, -1 ] );
    hooked.setLocalPosition( [ 0, 0, -2 ] );
    hooked.setMaterialHook( hook );
    scene.addNode( plain );
    scene.addNode( hooked );
    const received = [];
    viewer.addEventListenerForLog( info => { received.push( info ); } );
    return { scene, viewer, hook, plain, hooked, received };
}


test( "a hooked renderable is not encoded while checkPipeline is pending and is encoded once it passes, and the plain one never asks", () => {
    const { scene, viewer, hook, plain, hooked, received } = hookedScene();
    let answer = null;
    const check = jest.spyOn( scene.glenv.device, "checkPipeline" ).mockImplementation( () => answer );

    expect( hookedFrame( scene, viewer, 1 ).map( e => e.renderable.node ) ).toEqual( [ plain ] );
    expect( check ).toHaveBeenCalledTimes( 1 );
    answer = [];
    const encoded = hookedFrame( scene, viewer, 2 );
    expect( encoded.map( e => e.renderable.node ) ).toEqual( [ plain, hooked ] );
    expect( encoded[1].renderable.hook ).toBe( hook );
    expect( check ).toHaveBeenCalledTimes( 2 );
    expect( hook.areStagesVerified( scene.glenv, STAGE_FRAGMENT ) ).toBe( true );
    expect( received ).toEqual( [] );
} );


test( "a pending hooked renderable is encoded when its hook stages passed in another option, until the hook declarations change", () => {
    const { scene, viewer, hook, plain, hooked } = hookedScene();
    jest.spyOn( scene.glenv.device, "checkPipeline" ).mockImplementation( () => null );
    hook.markStagesVerified( scene.glenv, STAGE_FRAGMENT );

    expect( hookedFrame( scene, viewer, 1 ).map( e => e.renderable.node ) ).toEqual( [ plain, hooked ] );
    hook.setFloat( "extra", 1.0 );
    expect( hook.areStagesVerified( scene.glenv, STAGE_FRAGMENT ) ).toBe( false );
    expect( hookedFrame( scene, viewer, 2 ).map( e => e.renderable.node ) ).toEqual( [ plain ] );
} );


test( "a hooked renderable whose checkPipeline fails is not encoded, logs once and is drawn without the hook from the next frame", () => {
    const { scene, viewer, hook, plain, hooked, received } = hookedScene();
    const check = jest.spyOn( scene.glenv.device, "checkPipeline" ).mockImplementation( () => [ "fragment 1:1 test error" ] );
    const mark = jest.spyOn( hook, "markCompileFailed" );

    expect( hookedFrame( scene, viewer, 1 ).map( e => e.renderable.node ) ).toEqual( [ plain ] );
    expect( mark ).toHaveBeenCalledTimes( 1 );
    for ( const frame of [ 2, 3 ] ) {
        const encoded = hookedFrame( scene, viewer, frame );
        expect( encoded.map( e => e.renderable.node ) ).toEqual( [ plain, hooked ] );
        expect( encoded[1].renderable.hook ).toBeUndefined();
        expect( encoded[1].material ).toBe( encoded[0].material );
    }
    expect( check ).toHaveBeenCalledTimes( 1 );
    expect( received.map( info => [ info.code, info.target ] ) ).toEqual( [ [ "shader_error", hooked ] ] );
    expect( received[0].message ).toContain( "MaterialHook shader compile failed; drawing without the hook: fragment 1:1 test error" );
} );
