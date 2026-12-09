// nodes も scenes も無く meshes だけがある glTF を ModelAsset で読むと、根の下が空のまま読み込みが成功していた
import fs from "fs";
import path from "path";
import { createGLStub, StubTexture, StubRenderbuffer, StubFramebuffer } from "./mocks/webgl2-stub.cjs";

global.WebGLTexture      = StubTexture;
global.WebGLRenderbuffer = StubRenderbuffer;
global.WebGLFramebuffer  = StubFramebuffer;

import Scene from "../dist/es/Scene";
import { URLResource } from "../dist/es/Resource";
import ModelAsset from "../dist/es/ModelAsset";
import MeshNode from "../dist/es/MeshNode";
import GeoMath from "../dist/es/GeoMath";
import { withLogger } from "./helpers/logs";
import { createGLEnvStub } from "./mocks/glenv-stub.js";


function createScene()
{
    const stub = createGLStub();
    const viewer = withLogger( {
        camera: { canvas_size: { width: 4, height: 4 } },
        frame_number: 1,
        getElevation: () => 0,
        getVisibility: () => true,
    } );
    const scene = new Scene( viewer, createGLEnvStub( stub ) );
    const received = [];
    scene.viewer.addEventListenerForLog( info => { received.push( info ); } );
    return { scene, received };
}


class MemoryURLResource extends URLResource {
    constructor( url, body ) { super( url ); this._body = body; }
    async load() { return this._body; }
}


/** browser-test の anim-boxes.gltf から scene・scenes・nodes と、ノードを指すアニメーションを除いたもの (メッシュ 2 つが残る) */
function meshesOnly()
{
    return JSON.parse( fs.readFileSync( path.resolve( __dirname, "meshes-only.gltf" ), "utf8" ) );
}


async function loadMeshesOnly()
{
    const { scene, received } = createScene();
    const asset = new ModelAsset( scene, new MemoryURLResource( "https://example.com/models/boxes.gltf", meshesOnly() ) );
    await asset.load();
    return { asset, received };
}


test( "each mesh of a glTF with only meshes becomes an untransformed MeshNode under the root", async () => {
    const { asset, received } = await loadMeshesOnly();
    const root = asset.createInstance();

    expect( root.children.length ).toBe( 2 );
    for ( const child of root.children ) {
        expect( Array.from( child.getLocalPosition( GeoMath.createVector3() ) ) ).toEqual( [ 0, 0, 0 ] );
        expect( child.children.length ).toBe( 1 );
        expect( child.children[0] ).toBeInstanceOf( MeshNode );
    }
    expect( received ).toEqual( [] );
} );


test( "createParts and createInstancedNode of a glTF with only meshes have one untransformed part per mesh", async () => {
    const { asset } = await loadMeshesOnly();
    const transforms = asset.createParts().map( part => Array.from( part.transform ) );

    expect( transforms ).toEqual( [ Array.from( GeoMath.setIdentity( GeoMath.createMatrix() ) ),
                                    Array.from( GeoMath.setIdentity( GeoMath.createMatrix() ) ) ] );
    expect( asset.createInstancedNode( 2 ).levels[0].parts.length ).toBe( 2 );
} );
