// SceneLoader の model_register が glb リンクを ArrayBuffer として読み、
// gltf.Tool.load 境界へ渡すことを検証する (ModelAsset と同じ読み分け)。
import { createGLStub, StubTexture, StubRenderbuffer, StubFramebuffer } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub } from "./mocks/glenv-stub.js";

global.WebGLTexture      = StubTexture;
global.WebGLRenderbuffer = StubRenderbuffer;
global.WebGLFramebuffer  = StubFramebuffer;

// jest では実ローダが動かないので Tool.load 境界をスタブする (model_asset_tests と同じ)
jest.mock( "../dist/es/gltf/Tool.js", () => ( {
    __esModule: true,
    default: { load: jest.fn( async () => ( { scenes: [], default_scene_index: -1 } ) ) },
} ) );

import GltfTool from "../dist/es/gltf/Tool";
import Scene from "../dist/es/Scene";
import Resource, { URLResource } from "../dist/es/Resource";
import SceneLoader from "../dist/es/SceneLoader";


function createScene()
{
    const stub = createGLStub();
    const viewer = {
        camera: { canvas_size: { width: 4, height: 4 } },
        frame_number: 1,
        getElevation: () => 0,
        getVisibility: () => true,
    };
    return new Scene( viewer, createGLEnvStub( stub ) );
}


/** load に要求された Resource.Type を記録する URLResource */
class SpyURLResource extends URLResource {
    constructor( url, bodies ) { super( url ); this._bodies = bodies; this.types = []; }
    async load( options = {} ) {
        this.types.push( options.type );
        const body = this._bodies[options.type];
        if ( body instanceof Error ) throw body;
        return body;
    }
}


/** シーン JSON を返し、link の解決先に model_resource を返す */
class SceneResource extends Resource {
    constructor( json, model_resource ) { super(); this._json = json; this._model = model_resource; }
    async loadAsJson() { return this._json; }
    resolveResourceSupported() { return true; }
    resolveResource() { return this._model; }
}


function glbHeader()
{
    const glb = new ArrayBuffer( 16 );
    new DataView( glb ).setUint32( 0, 0x46546C67, true );  // "glTF"
    return glb;
}


test( "SceneLoader reads a .glb model link as binary and passes the ArrayBuffer to the gltf loader", async () => {
    const glb = glbHeader();
    const model = new SpyURLResource( "http://localhost/model.glb", { [Resource.Type.BINARY]: glb } );
    const resource = new SceneResource( { model_register: { m: { link: "model.glb" } } }, model );

    GltfTool.load.mockClear();
    const loader = new SceneLoader( createScene(), resource );
    await loader.load();

    expect( model.types ).toEqual( [ Resource.Type.BINARY ] );
    expect( GltfTool.load.mock.calls[0][0] ).toBe( glb );
    // GLB 内蔵画像 (bufferView) は ImageBitmap にデコードしないとテクスチャにならない
    expect( GltfTool.load.mock.calls[0][1].decode_buffer_view_image ).toBe( true );
    // 画像はバイト列で受けて Context で復号し、meshopt と KTX2 は復号器を渡す
    expect( GltfTool.load.mock.calls[0][1] ).toMatchObject( {
        image_type: Resource.Type.BINARY,
        meshopt_decoder: expect.anything(),
        ktx2_transcoder: expect.anything(),
        log: expect.any( Function ),
    } );
    expect( loader.getReference( "m" ) ).not.toBeNull();
} );


test( "SceneLoader still reads a .gltf model link as JSON", async () => {
    const json = { asset: { version: "2.0" } };
    const model = new SpyURLResource( "http://localhost/model.gltf", { [Resource.Type.JSON]: json } );
    const resource = new SceneResource( { model_register: { m: { link: "model.gltf" } } }, model );

    GltfTool.load.mockClear();
    await new SceneLoader( createScene(), resource ).load();

    expect( model.types ).toEqual( [ Resource.Type.JSON ] );
    expect( GltfTool.load.mock.calls[0][0] ).toBe( json );
} );
