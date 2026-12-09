// Node.bounds / screen_error / view_mask の読み出しと Node.setBoundsMargin のユニットテスト。
//
// 主カメラは原点で −z を見る実 Camera (600 × 800 画素、対角線画角 90 度で焦点距離 K = 500、近面 1 m)。
// カメラの後ろ (z > 0) の球は近面 z = −1 の外で、近面までの距離は z + 1。
import { createGLStub, StubTexture, StubRenderbuffer, StubFramebuffer } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub } from "./mocks/glenv-stub.js";

global.WebGLTexture      = StubTexture;
global.WebGLRenderbuffer = StubRenderbuffer;
global.WebGLFramebuffer  = StubFramebuffer;

import GeoMath from "../dist/es/GeoMath";
import Camera from "../dist/es/Camera";
import Scene from "../dist/es/Scene";
import Node from "../dist/es/Node";
import MeshNode from "../dist/es/MeshNode";
import InstancedMeshNode from "../dist/es/InstancedMeshNode";
import LodNode from "../dist/es/LodNode";
import PointLight from "../dist/es/PointLight";
import PbrMaterial from "../dist/es/PbrMaterial";
import MaterialHook from "../dist/es/MaterialHook";
import { CASCADE_0, EMPTY_CASCADE } from "./helpers/cascade";


// --- ヘルパー ---------------------------------------------------------

function createScene( glenv = createGLEnvStub( createGLStub() ) )
{
    const camera = new Camera( { width: 600, height: 800 } );
    camera.fov = 90;
    camera.far = 1e5;
    const viewer = {
        camera,
        computeShadowCascadeViewProjs: () => false,
        frame_number: 0,
        getElevation: () => 0,
        getVisibility: () => true,
        b3d_collection: { precompilePunctualVariants() {} },
        material_cache: {},
    };
    const scene = new Scene( viewer, glenv );
    return { scene, viewer };
}


function createStage( viewer, target = "SCENE" )
{
    return { viewer, getRenderTarget: () => target, getVolumePlanes: () => [], onPushPrimitive() {} };
}


/** 次のフレームを収集し、主描画に回す Renderable を返す (描画と同じ振り分けを通す) */
function nextFrame( scene, viewer )
{
    ++viewer.frame_number;
    const stage = createStage( viewer );
    scene.updateNodeFrame( stage );
    const op = [], tr = [], tp = [];
    scene._classify_renderables( stage, op, tr, tp );
    return [ ...op, ...tr, ...tp ];
}


function castShadows( viewer )
{
    viewer.computeShadowCascadeViewProjs = ( dst ) => {
        for ( let i = 0; i < 4; ++i ) dst.set( i === 0 ? CASCADE_0 : EMPTY_CASCADE, i * 16 );
        return true;
    };
}


/** 名前を付けた単位箱のノード (Renderable のノードは名前で比べる。Node を深く比べると jest が止まらなくなる) */
function boxNode( scene, name = "box" )
{
    const node = new MeshNode( scene.createBoxMesh(), new PbrMaterial() );
    node.setName( name );
    return node;
}


function translation( x, y, z )
{
    const m = GeoMath.setIdentity( GeoMath.createMatrix() );
    m[12] = x; m[13] = y; m[14] = z;
    return m;
}


/** 1 m の箱を部品 1 つ (parts を与えればその部品) のレベル 1 つで、positions ([x, y, z] の列) に置いた群 */
function placedNode( scene, positions, parts = [ { mesh: scene.createBoxMesh(), material: new PbrMaterial() } ] )
{
    const node = new InstancedMeshNode( positions.length, { levels: [ { geometric_error: 0, parts } ] } );
    positions.forEach( ( [ x, y, z ], i ) => node.setInstanceTransform( i, translation( x, y, z ) ) );
    node.setCount( positions.length );
    return node;
}


/** 群のただ 1 つのレベルの部品のフックを付け替える (フックは部品ごとなのでレベルを登録し直す) */
function setPartHooks( node, hook )
{
    const [ level ] = node.levels;
    node.removeLevel( 0 );
    node.addLevel( { geometric_error: level.geometric_error, parts: level.parts.map( part => ( { ...part, material_hook: hook } ) ) } );
}


/** 原点の箱 (δ = 0) と、1 m の箱のインスタンス 1 つの群 (δ = 4 m) の 2 レベルを z = −500 に置いた LodNode。原点のカメラは箱のレベルを選ぶ */
function lodWithGroup( scene, hook )
{
    const lod = new LodNode();
    const fine = boxNode( scene, "fine" );
    fine.setLocalPosition( [ 0, 0, -500 ] );
    const group = placedNode( scene, [ [ 0, 0, -500 ] ] );
    if ( hook ) setPartHooks( group, vertexHook() );
    lod.addLevel( fine, 0 );
    lod.addLevel( group, 4 );
    scene.addNode( lod );
    return { lod, group };
}


function vertexHook()
{
    return new MaterialHook( { vertex_glsl: "void materialVertex( inout VertexInputs v ) { v.position.z += 1.0; }" } );
}


/** 球 inner が球 outer に入るか */
function inside( outer, center, radius )
{
    const d = Math.hypot( center[0] - outer.center[0], center[1] - outer.center[1], center[2] - outer.center[2] );
    return d + radius <= outer.radius + 1e-9;
}


const K = 500;
const ALL_VIEWS = 0b11111;


// --- 読み出し -----------------------------------------------------------

test( "a mesh node reports its mesh sphere moved by the world matrix with the margin added, its screen error and its view bits", () => {
    const { scene, viewer } = createScene();
    const parent = new Node();
    parent.setLocalPosition( [ 10, 20, -300 ] );
    parent.setLocalScale( [ 3, 3, 3 ] );
    const node = boxNode( scene );
    node.setLocalPosition( [ 1, 0, 0 ] );
    node.setBoundsMargin( 2 );
    parent.addChild( node );
    scene.addNode( parent );
    const r = scene.createBoxMesh().bounding_sphere.radius;

    nextFrame( scene, viewer );
    const radius = 3 * r + 2;
    expect( node.bounds.center[0] ).toBeCloseTo( 13, 9 );
    expect( node.bounds.center[1] ).toBeCloseTo( 20, 9 );
    expect( node.bounds.center[2] ).toBeCloseTo( -300, 9 );
    expect( node.bounds.radius ).toBeCloseTo( radius, 9 );
    expect( node.screen_error ).toBeCloseTo( radius * K / ( Math.hypot( 13, 20, 300 ) - radius ), 9 );
    expect( node.view_mask ).toBe( 1 );

    // カメラの後ろへ回すと主カメラに入らない。境界球と誤差は残る
    parent.setLocalPosition( [ 0, 0, 300 ] );
    nextFrame( scene, viewer );
    expect( [ node.view_mask, node.bounds.center[2] ] ).toEqual( [ 0, 300 ] );

    // カリングしなければ全部のビュー
    scene.setCulling( false );
    nextFrame( scene, viewer );
    expect( node.view_mask ).toBe( ALL_VIEWS );
} );


test( "a mesh node that is never culled reports no bounds, a NaN screen error and every view bit", () => {
    const { scene, viewer } = createScene();
    const hooked = boxNode( scene );
    hooked.setMaterialHook( vertexHook() );
    hooked.setLocalPosition( [ 0, 0, -100 ] );
    scene.addNode( hooked );
    nextFrame( scene, viewer );
    expect( [ hooked.bounds, hooked.screen_error, hooked.view_mask ] ).toEqual( [ undefined, NaN, ALL_VIEWS ] );
} );


test( "an instanced node reports its group sphere moved to GOCS with the margin, and its screen error", () => {
    const { scene, viewer } = createScene();
    const node = placedNode( scene, [ [ 5, 0, 0 ], [ -5, 0, 0 ] ] );
    node.setLocalPosition( [ 0, 0, -1000 ] );
    node.setLocalScale( [ 2, 2, 2 ] );
    node.setBoundsMargin( 3 );
    scene.addNode( node );
    // 群の球は x = ±5 の箱を包む (ノード座標で半径 5 + r)。世界では 2 倍して余白を足す
    const radius = 2 * ( 5 + scene.createBoxMesh().bounding_sphere.radius ) + 3;

    nextFrame( scene, viewer );
    expect( node.bounds.center[2] ).toBeCloseTo( -1000, 9 );
    expect( node.bounds.radius ).toBeCloseTo( radius, 9 );
    expect( node.screen_error ).toBeCloseTo( radius * K / ( 1000 - radius ), 9 );
    expect( node.view_mask ).toBe( 1 );
    // Renderable の視点空間の球も余白込み
    expect( scene.node_renderables[0].view_sphere[3] ).toBeCloseTo( radius, 9 );
} );


test( "an instanced node's view mask is the union of the masks of the instances it draws", () => {
    const { scene, viewer } = createScene();
    castShadows( viewer );
    // z = 10 はカメラの後ろでカスケード 0 の中、z = −100 は主カメラの中でカスケードの外
    const node = placedNode( scene, [ [ 0, 0, 10 ], [ 0, 0, -100 ] ] );
    scene.addNode( node );
    nextFrame( scene, viewer );
    expect( node.view_mask ).toBe( 0b11 );

    node.setCount( 1 );
    nextFrame( scene, viewer );
    expect( node.view_mask ).toBe( 0b10 );

    node.setCount( 0 );
    nextFrame( scene, viewer );
    expect( node.view_mask ).toBe( 0 );
} );


test( "a LodNode's bounds contain every visible mesh of every level, with instanced groups and margins", () => {
    const { scene, viewer } = createScene();
    const lod = new LodNode();
    const right = boxNode( scene );
    right.setLocalPosition( [ 10, 0, -500 ] );
    const holder = new Node();
    const left = boxNode( scene );
    left.setLocalPosition( [ -10, 0, -500 ] );
    left.setBoundsMargin( 2 );
    holder.addChild( left );
    // 非表示の部分木は描かれないので含めない
    const hidden = boxNode( scene );
    hidden.setLocalPosition( [ 0, 1000, -500 ] );
    hidden.setVisible( false );
    holder.addChild( hidden );
    const r = scene.createBoxMesh().bounding_sphere.radius;
    const group = placedNode( scene, [ [ 19, 0, 0 ], [ -19, 0, 0 ] ] );
    group.setLocalPosition( [ 0, 0, -520 ] );
    lod.addLevel( right, 0 );
    lod.addLevel( holder, 1 );
    lod.addLevel( group, 4 );
    scene.addNode( lod );

    nextFrame( scene, viewer );
    // 選ばれなかったレベル (群) も含める
    expect( lod.current_level ).toBe( 0 );
    const bounds = lod.bounds;
    expect( inside( bounds, [ 10, 0, -500 ], r ) ).toBe( true );
    expect( inside( bounds, [ -10, 0, -500 ], r + 2 ) ).toBe( true );
    expect( inside( bounds, [ 19, 0, -520 ], r ) && inside( bounds, [ -19, 0, -520 ], r ) ).toBe( true );
    expect( bounds.radius ).toBeLessThan( 50 );
    expect( lod.view_mask ).toBe( 1 );

    // レベルが 1 つなら、その球に余白を足したもの
    const single = new LodNode();
    const box = boxNode( scene );
    box.setBoundsMargin( 3 );
    single.addLevel( box, 0 );
    single.setLocalPosition( [ 0, 0, -500 ] );
    scene.addNode( single );
    nextFrame( scene, viewer );
    expect( single.bounds.center[2] ).toBeCloseTo( -500, 9 );
    expect( single.bounds.radius ).toBeCloseTo( r + 3, 9 );
} );


test( "a LodNode's bounds follow the moved instances of a group with a vertex hook in a level that is not selected", () => {
    const { scene, viewer } = createScene();
    const { lod, group } = lodWithGroup( scene, true );
    const r = scene.createBoxMesh().bounding_sphere.radius;

    nextFrame( scene, viewer );
    expect( lod.current_level ).toBe( 0 );
    expect( lod.bounds.radius ).toBeCloseTo( r, 9 );

    group.setInstanceTransform( 0, translation( 40, 0, -500 ) );
    nextFrame( scene, viewer );
    expect( lod.current_level ).toBe( 0 );
    expect( inside( lod.bounds, [ 40, 0, -500 ], r ) ).toBe( true );
    expect( inside( lod.bounds, [ 0, 0, -500 ], r ) ).toBe( true );
    expect( lod.bounds.radius ).toBeLessThan( 21 + r );
} );


test( "a LodNode's bounds match an unhooked twin while its group's vertex hook is removed, set again and given a margin, and the instances move", () => {
    const { scene, viewer } = createScene();
    const hooked = lodWithGroup( scene, true );
    const twin = lodWithGroup( scene, false );
    const moveBoth = x => {
        for ( const { group } of [ hooked, twin ] ) group.setInstanceTransform( 0, translation( x, 0, -500 ) );
    };
    const expectSameBounds = () => {
        nextFrame( scene, viewer );
        const a = hooked.lod.bounds, b = twin.lod.bounds;
        for ( let k = 0; k < 3; ++k ) expect( a.center[k] ).toBeCloseTo( b.center[k], 9 );
        expect( a.radius ).toBeCloseTo( b.radius, 9 );
    };

    expectSameBounds();
    setPartHooks( hooked.group, null );
    moveBoth( 40 );
    expectSameBounds();

    setPartHooks( hooked.group, vertexHook() );
    moveBoth( 0 );
    expectSameBounds();
    for ( const { group } of [ hooked, twin ] ) group.setBoundsMargin( 2 );
    moveBoth( -40 );
    expectSameBounds();
    expect( hooked.lod.bounds.radius ).toBeGreaterThan( 20 );
} );


test( "a LodNode adds its own margin to its bounds and measures its screen error with it", () => {
    const { scene, viewer } = createScene();
    const lod = new LodNode();
    const box = boxNode( scene );
    box.setBoundsMargin( 3 );
    lod.addLevel( box, 1 );
    lod.setBoundsMargin( 4 );
    lod.setLocalPosition( [ 0, 0, -500 ] );
    scene.addNode( lod );
    const r = scene.createBoxMesh().bounding_sphere.radius;

    nextFrame( scene, viewer );
    expect( lod.bounds.radius ).toBeCloseTo( r + 7, 9 );
    expect( lod.screen_error ).toBeCloseTo( 1 * K / ( 500 - ( r + 7 ) ), 9 );
    // レベルのノードの球には LodNode の余白を足さない
    expect( box.bounds.radius ).toBeCloseTo( r + 3, 9 );
} );


test( "a LodNode's bounds follow the scale of the world matrix of its levels", () => {
    const { scene, viewer } = createScene();
    const r = scene.createBoxMesh().bounding_sphere.radius;

    const meshes = new LodNode();
    const box = boxNode( scene );
    box.setLocalScale( [ 10, 10, 10 ] );
    meshes.addLevel( box, 0 );
    meshes.setLocalPosition( [ 0, 0, -500 ] );

    const groups = new LodNode();
    // 群の球は x = ±1 の箱を包む半径 1 + r の球
    const group = placedNode( scene, [ [ 1, 0, 0 ], [ -1, 0, 0 ] ] );
    group.setLocalScale( [ 10, 10, 10 ] );
    groups.addLevel( group, 0 );
    groups.setLocalPosition( [ 0, 0, -500 ] );

    scene.addNode( meshes );
    scene.addNode( groups );
    nextFrame( scene, viewer );
    expect( meshes.bounds.radius ).toBeCloseTo( 10 * r, 9 );
    expect( groups.bounds.radius ).toBeCloseTo( 10 * ( 1 + r ), 9 );
} );


test( "a plain node, a light, an invisible node and a node outside the last collection report no bounds, NaN and 0", () => {
    const { scene, viewer } = createScene();
    const parent = new Node();
    const child = boxNode( scene );
    child.setLocalPosition( [ 0, 0, -50 ] );
    parent.addChild( child );
    const lamp = new PointLight();
    const hidden = boxNode( scene );
    hidden.setVisible( false );
    const later = boxNode( scene );
    later.setLocalPosition( [ 0, 0, -50 ] );
    [ parent, lamp, hidden, later ].forEach( node => scene.addNode( node ) );

    const none = node => [ node.bounds, node.screen_error, node.view_mask ];
    expect( none( child ) ).toEqual( [ undefined, NaN, 0 ] );
    nextFrame( scene, viewer );
    for ( const node of [ parent, lamp, hidden ] ) {
        expect( none( node ) ).toEqual( [ undefined, NaN, 0 ] );
    }
    expect( later.view_mask ).toBe( 1 );

    // 次の収集で辿られなければ前の値は残さない
    later.setVisible( false );
    nextFrame( scene, viewer );
    expect( none( later ) ).toEqual( [ undefined, NaN, 0 ] );
    expect( child.view_mask ).toBe( 1 );
    scene.removeNode( parent );
    expect( none( child ) ).toEqual( [ undefined, NaN, 0 ] );
} );


test( "a camera change after a pick in the same frame makes an instanced node read back the new view mask, not the union with the pick's", () => {
    const run = ( pick_first ) => {
        const { scene, viewer } = createScene();
        const node = placedNode( scene, [ [ 0, 0, -100 ] ] );
        scene.addNode( node );
        viewer.frame_number = 1;
        if ( pick_first ) {
            scene.updateNodeFrame( createStage( viewer, "RID" ) );
            expect( node.view_mask ).toBe( 1 );
        }
        // 後ろを向くとインスタンスは主カメラに入らない
        GeoMath.rotation_matrix( [ 0, 1, 0 ], 180, viewer.camera.view_to_gocs );
        scene.updateNodeFrame( createStage( viewer ) );
        return node.view_mask;
    };
    expect( run( false ) ).toBe( 0 );
    expect( run( true ) ).toBe( 0 );
} );


// --- 小さいメッシュ -----------------------------------------------------

/** 投影した半径が pixels 画素になる距離に置いた単位箱 */
function boxOfPixels( scene, name, pixels )
{
    const node = boxNode( scene, name );
    const r = scene.createBoxMesh().bounding_sphere.radius;
    node.setLocalPosition( [ 0, 0, -( r * K / pixels + r ) ] );
    return node;
}


test( "a mesh node whose projected radius is within lod_factor pixels is not drawn by the main pass and counts as culled", () => {
    const { scene, viewer } = createScene();
    viewer.debug_stats = { num_scene_renderables_drawn: 0, num_scene_renderables_culled: 0 };
    const small = boxOfPixels( scene, "small", 0.5 );
    const large = boxOfPixels( scene, "large", 1.5 );
    scene.addNode( small );
    scene.addNode( large );

    expect( nextFrame( scene, viewer ).map( r => r.node.name ) ).toEqual( [ "large" ] );
    expect( small.screen_error ).toBeCloseTo( 0.5, 9 );
    expect( [ small.view_mask, large.view_mask ] ).toEqual( [ 0, 1 ] );
    expect( viewer.debug_stats ).toEqual( { num_scene_renderables_drawn: 1, num_scene_renderables_culled: 1 } );

    // ピックも主描画に従う
    const pushed = [];
    const rid = createStage( viewer, "RID" );
    rid.onPushPrimitive = ( primitive, node ) => pushed.push( node.name );
    scene._classify_renderables( rid, [], [], [] );
    expect( pushed ).toEqual( [ "large" ] );
} );


test( "lod_factor scales the size below which a mesh node is not drawn, and culling off draws it", () => {
    const { scene, viewer } = createScene();
    scene.addNode( boxOfPixels( scene, "small", 0.5 ) );
    scene.addNode( boxOfPixels( scene, "large", 1.5 ) );
    const drawn = () => nextFrame( scene, viewer ).map( r => r.node.name );

    scene.setLodFactor( 0.25 );
    expect( drawn() ).toEqual( [ "small", "large" ] );
    scene.setLodFactor( 2 );
    expect( drawn() ).toEqual( [] );
    scene.setCulling( false );
    expect( drawn() ).toEqual( [ "small", "large" ] );
} );


test( "a mesh node too small for the main pass casts no shadow either, so a mesh that vanishes leaves no shadow behind", () => {
    const { scene, viewer } = createScene();
    castShadows( viewer );
    // z = −3 は主カメラとカスケード 0 の中。半径 1.7 mm で ρ ≈ 0.29
    const tiny = boxNode( scene, "tiny" );
    tiny.setLocalScale( [ 0.002, 0.002, 0.002 ] );
    tiny.setLocalPosition( [ 0, 0, -3 ] );
    scene.addNode( tiny );

    expect( nextFrame( scene, viewer ) ).toEqual( [] );
    expect( tiny.screen_error ).toBeLessThan( 1 );
    expect( tiny.view_mask ).toBe( 0 );
    expect( scene.node_renderables.map( r => r.view_mask ) ).toEqual( [ 0 ] );

    // 閾値を下げて落ちなければ、主カメラとカスケード 0 の両方に入る
    scene.setLodFactor( 0.25 );
    expect( nextFrame( scene, viewer ).map( r => r.node.name ) ).toEqual( [ "tiny" ] );
    expect( tiny.view_mask ).toBe( 0b11 );
} );


// --- 余白 ---------------------------------------------------------------

test( "the margin enlarges the culling sphere of a mesh node", () => {
    const { scene, viewer } = createScene();
    const node = boxNode( scene );
    // 近面まで 4 m の外: 半径 √3/2 では外、余白 5 m を足すと中
    node.setLocalPosition( [ 0, 0, 3 ] );
    scene.addNode( node );
    expect( nextFrame( scene, viewer ) ).toEqual( [] );
    node.setBoundsMargin( 5 );
    expect( nextFrame( scene, viewer ).map( r => r.node.name ) ).toEqual( [ "box" ] );
    expect( node.bounds_margin ).toBe( 5 );
} );


test( "a mesh node with a vertex hook is never culled with margin 0, and is culled by its enlarged sphere with a margin", () => {
    const { scene, viewer } = createScene();
    const far = boxNode( scene, "far" );
    far.setMaterialHook( vertexHook() );
    far.setLocalPosition( [ 0, 0, 10 ] );   // 近面まで 11 m の外
    const near = boxNode( scene, "near" );
    near.setMaterialHook( vertexHook() );
    near.setLocalPosition( [ 0, 0, 3 ] );   // 近面まで 4 m の外
    scene.addNode( far );
    scene.addNode( near );

    expect( nextFrame( scene, viewer ).map( r => r.node.name ) ).toEqual( [ "far", "near" ] );

    far.setBoundsMargin( 5 );
    near.setBoundsMargin( 5 );
    expect( nextFrame( scene, viewer ).map( r => r.node.name ) ).toEqual( [ "near" ] );
    expect( far.bounds.radius ).toBeCloseTo( scene.createBoxMesh().bounding_sphere.radius + 5, 9 );
} );


test( "an instanced group with a vertex hook keeps every instance with margin 0, and culls each instance by its enlarged sphere with a margin", () => {
    const { scene, viewer } = createScene();
    const node = placedNode( scene, [ [ 0, 0, 10 ], [ 0, 0, 3 ], [ 0, 0, -50 ] ],
                             [ { mesh: scene.createBoxMesh(), material: new PbrMaterial(), material_hook: vertexHook() } ] );
    scene.addNode( node );

    const counts = () => nextFrame( scene, viewer ).map( r => r.instance_count );
    expect( counts() ).toEqual( [ 3 ] );
    expect( scene.node_renderables[0].bounding_sphere ).toBeUndefined();

    node.setBoundsMargin( 5 );
    expect( counts() ).toEqual( [ 2 ] );
    expect( scene.node_renderables[0].bounding_sphere ).toBeDefined();
} );


test( "a vertex hook on one part alone keeps every instance with margin 0, and culls each instance by the node's margin", () => {
    const { scene, viewer } = createScene();
    // z = 10 と z = 3 はカメラの後ろ (近面まで 11 m と 4 m の外)、z = −50 は主カメラの中
    const node = placedNode( scene, [ [ 0, 0, 10 ], [ 0, 0, 3 ], [ 0, 0, -50 ] ], [
        { mesh: scene.createBoxMesh(), material: new PbrMaterial() },
        { mesh: scene.createBoxMesh(), material: new PbrMaterial(), material_hook: vertexHook() },
    ] );
    scene.addNode( node );
    const counts = () => nextFrame( scene, viewer ).map( r => r.instance_count );

    expect( counts() ).toEqual( [ 3, 3 ] );
    expect( scene.node_renderables.map( r => r.bounding_sphere ) ).toEqual( [ undefined, undefined ] );
    // 群の全部がビューの外でも群として捨てない
    node.setCount( 1 );
    expect( counts() ).toEqual( [ 1, 1 ] );

    node.setCount( 3 );
    node.setBoundsMargin( 5 );
    expect( counts() ).toEqual( [ 2, 2 ] );
    expect( scene.node_renderables.every( r => r.bounding_sphere !== undefined ) ).toBe( true );
} );


test( "the margin enlarges the instance spheres of a group without a hook", () => {
    const { scene, viewer } = createScene();
    const node = placedNode( scene, [ [ 0, 0, 3 ], [ 0, 0, -50 ] ] );
    scene.addNode( node );
    const counts = () => nextFrame( scene, viewer ).map( r => r.instance_count );
    expect( counts() ).toEqual( [ 1 ] );
    // カメラも形も同じで余白だけが変わったフレームも詰め直す
    node.setBoundsMargin( 5 );
    expect( counts() ).toEqual( [ 2 ] );
} );


test.each( [ -1, NaN, Infinity, -Infinity ] )( "a margin of %s is kept as given and culls the mesh, LodNode and instanced nodes as a margin of 0", meters => {
    const { scene, viewer } = createScene();
    const r = scene.createBoxMesh().bounding_sphere.radius;
    const plain = boxNode( scene, "plain" );
    plain.setLocalPosition( [ 0, 0, -300 ] );
    const hooked = boxNode( scene, "hooked" );
    hooked.setMaterialHook( vertexHook() );
    hooked.setLocalPosition( [ 0, 0, 10 ] );   // 近面まで 11 m の外。余白 0 の頂点フックはカリングしない
    const lod = new LodNode();
    const level = boxNode( scene, "level" );
    level.setBoundsMargin( 3 );
    lod.addLevel( level, 1 );
    lod.setLocalPosition( [ 0, 0, -500 ] );
    const instanced = placedNode( scene, [ [ 0, 0, 3 ], [ 0, 0, -50 ] ] );
    for ( const node of [ plain, hooked, lod, instanced ] ) {
        node.setBoundsMargin( meters );
        scene.addNode( node );
    }

    const drawn = nextFrame( scene, viewer );
    expect( [ plain, hooked, lod, instanced ].map( node => node.bounds_margin ) ).toEqual( [ meters, meters, meters, meters ] );
    expect( plain.bounds.radius ).toBeCloseTo( r, 9 );
    expect( lod.bounds.radius ).toBeCloseTo( r + 3, 9 );
    expect( drawn.some( renderable => renderable.node === hooked ) ).toBe( true );
    expect( drawn.filter( renderable => renderable.node === instanced ).map( renderable => renderable.instance_count ) ).toEqual( [ 1 ] );
} );


test.each( [ "1", null, undefined ] )( "setBoundsMargin throws a TypeError on %p and keeps the margin", meters => {
    const node = new Node();
    node.setBoundsMargin( 2 );
    expect( () => node.setBoundsMargin( meters ) ).toThrow( TypeError );
    expect( node.bounds_margin ).toBe( 2 );
} );


test( "a node moved to another scene does not read back the values recorded in the previous scene", () => {
    const a = createScene();
    // メッシュは生成した WebGL 環境のシーンにしか置けない
    const b = createScene( a.scene.glenv );
    const node = boxNode( a.scene );
    node.setLocalPosition( [ 0, 0, -10 ] );
    a.scene.addNode( node );
    nextFrame( a.scene, a.viewer );
    expect( node.bounds ).toBeDefined();
    expect( node.view_mask ).not.toBe( 0 );

    // b を同じ回数だけ収集し、収集の番号を揃える
    nextFrame( b.scene, b.viewer );
    expect( b.scene.collect_serial ).toBe( a.scene.collect_serial );
    a.scene.removeNode( node );
    b.scene.addNode( node );
    expect( node.bounds ).toBeUndefined();
    expect( node.screen_error ).toBeNaN();
    expect( node.view_mask ).toBe( 0 );

    // b で収集すれば b の値になる
    nextFrame( b.scene, b.viewer );
    expect( node.bounds ).toBeDefined();
} );
