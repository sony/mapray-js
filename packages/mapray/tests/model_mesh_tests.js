// Scene が生成したメッシュを、公開の ModelMesh のメンバーだけでノードに設定して描き、破棄する操作のテスト
//
// Scene が生成していないメッシュを設定したノードは描かれず、ログが 1 回だけ届くことも確かめる。
import { createGLStub, StubTexture, StubRenderbuffer, StubFramebuffer } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub } from "./mocks/glenv-stub.js";

global.WebGLTexture      = StubTexture;
global.WebGLRenderbuffer = StubRenderbuffer;
global.WebGLFramebuffer  = StubFramebuffer;

import GeoMath from "../dist/es/GeoMath";
import Scene from "../dist/es/Scene";
import MeshNode from "../dist/es/MeshNode";
import InstancedMeshNode from "../dist/es/InstancedMeshNode";
import LodNode from "../dist/es/LodNode";
import PbrMaterial from "../dist/es/PbrMaterial";
import { withLogger } from "./helpers/logs";


function createScene()
{
    const stub = createGLStub();
    const viewer = withLogger( {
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
    const scene = new Scene( viewer, createGLEnvStub( stub ) );
    const received = [];
    scene.viewer.addEventListenerForLog( info => { received.push( info ); } );
    return { scene, viewer, stub, received };
}


/** フレームを 1 つ進めて収集し、描くノードを返す */
function collect( scene, viewer )
{
    ++viewer.frame_number;
    scene.updateNodeFrame( {
        viewer,
        getRenderTarget: () => "SCENE",
        getVolumePlanes: () => [],
        gocs_to_view: GeoMath.setIdentity( GeoMath.createMatrix() ),
        view_to_gocs: GeoMath.setIdentity( GeoMath.createMatrix() ),
        onPushPrimitive() {},
    } );
    return scene._renderables.map( renderable => renderable.node );
}


/** ModelMesh の公開メンバーだけを持つ、アプリが自分で作ったオブジェクト */
const lookAlike = () => ( { dispose() {} } );


const summary = received => received.map( info => [ info.code, info.feature, info.target, info.level, info.source ] );


test( "a mesh from Scene.createMesh is drawn by a MeshNode and released through dispose", () => {
    const { scene, viewer, stub, received } = createScene();
    const mesh = scene.createMesh( { vtype: "P", vertices: [ 0, 0, 0,  1, 0, 0,  0, 1, 0 ] } );
    const node = new MeshNode( mesh, new PbrMaterial() );
    scene.addNode( node );

    expect( node.mesh ).toBe( mesh );
    expect( collect( scene, viewer ) ).toEqual( [ node ] );
    expect( received ).toEqual( [] );

    const before = stub.of( "deleteBuffer" ).length;
    mesh.dispose();
    // 頂点のバッファ 1 本 (インデックスは無い)
    expect( stub.of( "deleteBuffer" ).length - before ).toBe( 1 );
} );


test( "MeshNode rejects a mesh that no Scene method created at construction and setMesh", () => {
    const { scene, viewer } = createScene();
    const created = scene.createBoxMesh();
    const look_alike = lookAlike();

    expect( () => new MeshNode( look_alike, new PbrMaterial() ) ).toThrow( TypeError );

    const node = new MeshNode( created, new PbrMaterial() );
    scene.addNode( node );
    expect( () => node.setMesh( look_alike ) ).toThrow( TypeError );
    expect( node.mesh ).toBe( created );
    expect( collect( scene, viewer ) ).toEqual( [ node ] );
} );


test( "an InstancedMeshNode part with a look-alike mesh is rejected", () => {
    const { scene } = createScene();
    const node = new InstancedMeshNode( 1 );
    const material = new PbrMaterial();

    expect( () => node.addLevel( { geometric_error: 0, parts: [ { mesh: lookAlike(), material } ] } ) )
        .toThrow( "a mesh created by a Scene.create*Mesh() method" );
    node.addLevel( { geometric_error: 0, parts: [ { mesh: scene.createSphereMesh(), material } ] } );
    expect( node.levels.length ).toBe( 1 );
} );


// 別の Viewer の Scene が生成したメッシュは別の WebGL コンテキストのバッファを持ち、このシーンでは描けない
test( "Scene.addNode rejects a MeshNode whose mesh was created by another Viewer and leaves the tree unchanged", () => {
    const { scene, viewer } = createScene();
    const other = createScene().scene;
    const node = new MeshNode( other.createBoxMesh(), new PbrMaterial() );

    expect( () => scene.addNode( node ) ).toThrow( "another Viewer" );
    expect( node.parent ).toBe( null );
    expect( scene.root.children ).toEqual( [] );
    expect( collect( scene, viewer ) ).toEqual( [] );
} );


test( "attaching a detached subtree rejects a MeshNode deep inside whose mesh was created by another Viewer", () => {
    const { scene } = createScene();
    const other = createScene().scene;
    const group = new LodNode();
    group.addLevel( new MeshNode( other.createBoxMesh(), new PbrMaterial() ), 0 );

    expect( () => scene.addNode( group ) ).toThrow( "another Viewer" );
    expect( group.parent ).toBe( null );
    expect( scene.root.children ).toEqual( [] );
} );


test( "MeshNode.setMesh on an attached node rejects a mesh created by another Viewer and keeps the current mesh", () => {
    const { scene, viewer } = createScene();
    const other = createScene().scene;
    const created = scene.createBoxMesh();
    const node = new MeshNode( created, new PbrMaterial() );
    scene.addNode( node );

    expect( () => node.setMesh( other.createBoxMesh() ) ).toThrow( "another Viewer" );
    expect( node.mesh ).toBe( created );
    expect( collect( scene, viewer ) ).toEqual( [ node ] );

    const replacement = scene.createSphereMesh();
    node.setMesh( replacement );
    expect( node.mesh ).toBe( replacement );
} );


test( "Scene.addNode rejects an InstancedMeshNode with a part mesh created by another Viewer and leaves the tree unchanged", () => {
    const { scene } = createScene();
    const other = createScene().scene;
    const node = new InstancedMeshNode( 1 );
    node.addLevel( { geometric_error: 0, parts: [ { mesh: other.createBoxMesh(), material: new PbrMaterial() } ] } );

    expect( () => scene.addNode( node ) ).toThrow( "another Viewer" );
    expect( node.parent ).toBe( null );
    expect( scene.root.children ).toEqual( [] );
} );


test( "InstancedMeshNode.addLevel on an attached node rejects a part mesh created by another Viewer and adds no level", () => {
    const { scene } = createScene();
    const other = createScene().scene;
    const node = new InstancedMeshNode( 1 );
    const material = new PbrMaterial();
    scene.addNode( node );

    expect( () => node.addLevel( { geometric_error: 0, parts: [ { mesh: scene.createBoxMesh(), material },
                                                                { mesh: other.createBoxMesh(), material } ] } ) )
        .toThrow( "another Viewer" );
    expect( node.levels.length ).toBe( 0 );

    node.addLevel( { geometric_error: 0, parts: [ { mesh: scene.createBoxMesh(), material } ] } );
    expect( node.levels.length ).toBe( 1 );
} );
