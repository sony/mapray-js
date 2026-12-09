// Node.class_name / isClass のユニットテスト。
// 書き出しの一覧から Node の派生を機械的に列挙し、どのクラスも自分の名前を持つこと (付け忘れると親の名前になる) を確かめる。
import { StubTexture, StubRenderbuffer, StubFramebuffer } from "./mocks/webgl2-stub.cjs";

global.WebGLTexture      = StubTexture;
global.WebGLRenderbuffer = StubRenderbuffer;
global.WebGLFramebuffer  = StubFramebuffer;

import * as mapray from "../dist/es/index";


const NODE_CLASSES = Object.entries( mapray ).filter( ( [ , value ] ) =>
    typeof value === "function" && ( value === mapray.Node || value.prototype instanceof mapray.Node ) );

/** コンストラクタを呼ばずに、そのクラスのインスタンスと同じプロトタイプを持つオブジェクト (抽象クラスも扱える) */
const instanceOf = cls => Object.create( cls.prototype );


test( "every exported scene graph class reports its own exported name", () => {
    expect( NODE_CLASSES.map( ( [ name ] ) => name ).sort() ).toEqual( [
        "CameraNode", "DirectionalLight", "GeospatialAnchor", "InstancedMeshNode", "Light",
        "LodNode", "MeshNode", "Node", "PointLight", "SkinnedMeshNode", "SpotLight",
    ] );
    for ( const [ name, cls ] of NODE_CLASSES ) {
        expect( [ name, instanceOf( cls ).class_name ] ).toEqual( [ name, name ] );
    }
} );


test( "isClass is true for the class and its ancestors only", () => {
    const LINEAGE = {
        Node: [ "Node" ],
        GeospatialAnchor: [ "GeospatialAnchor", "Node" ],
        MeshNode: [ "MeshNode", "Node" ],
        SkinnedMeshNode: [ "SkinnedMeshNode", "MeshNode", "Node" ],
        InstancedMeshNode: [ "InstancedMeshNode", "Node" ],
        LodNode: [ "LodNode", "Node" ],
        Light: [ "Light", "Node" ],
        PointLight: [ "PointLight", "Light", "Node" ],
        SpotLight: [ "SpotLight", "Light", "Node" ],
        DirectionalLight: [ "DirectionalLight", "Light", "Node" ],
        CameraNode: [ "CameraNode", "Node" ],
    };
    const names = Object.keys( LINEAGE );
    for ( const [ name, cls ] of NODE_CLASSES ) {
        const node = instanceOf( cls );
        expect( [ name, names.filter( other => node.isClass( other ) ).sort() ] ).toEqual( [ name, [ ...LINEAGE[name] ].sort() ] );
    }
    expect( new mapray.Node().isClass( "Object" ) ).toBe( false );
} );


test( "an application subclass reports the nearest mapray class", () => {
    class Marker extends mapray.CameraNode {}
    const marker = new Marker();
    expect( marker.class_name ).toBe( "CameraNode" );
    expect( marker.isClass( "CameraNode" ) && marker.isClass( "Node" ) ).toBe( true );
    expect( marker.isClass( "Marker" ) ).toBe( false );
} );
