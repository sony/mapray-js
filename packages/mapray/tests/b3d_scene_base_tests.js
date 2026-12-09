// B3dSceneBase が両形式に共通で持つ実装 (イベント登録・可視性)

import B3dScene from "../dist/es/B3dScene";
import Tiles3DScene from "../dist/es/3dtiles/Tiles3DScene";
import Viewer from "../dist/es/Viewer";
import { MaprayError } from "../dist/es/MaprayError";
import RenderStage from "../dist/es/RenderStage";
import { createGLStub } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub } from "./mocks/glenv-stub.js";
import { createStageMock } from "./helpers/tiles3d";
import { withLogger } from "./helpers/logs";


/** wasm 初期化に入らない B3dScene */
function createB3dScene()
{
    const owner = { viewer: { glenv: {}, scene: { punctual_ready: false } }, getWasmModule: () => null };
    return new B3dScene( owner, {} );
}


/** tileset.json の読み込みが終わらない Tiles3DScene */
function createTiles3DScene()
{
    const stub = createGLStub();
    const viewer = withLogger( { glenv: createGLEnvStub( stub ), atmosphere: undefined, attribution_controller: {}, getVisibility: () => true,
                                        scene: { punctual_ready: false } } );
    const owner = { viewer, shader_cache: {} };
    const provider = { init: () => new Promise( () => {} ) };
    return new Tiles3DScene( owner, provider, { getThreadCount: () => 1 } );
}


const SCENE_FACTORIES = [
    [ "B3dScene",     createB3dScene ],
    [ "Tiles3DScene", createTiles3DScene ],
];


test.each( SCENE_FACTORIES )( "%s passes each scene event to its listener with the payload unwrapped", ( name, createScene ) => {
    const scene = createScene();
    const calls = [];
    scene.addEventListenerForUpdateAttributions( attributions => { calls.push( [ "updateAttributions", attributions ] ); } );
    scene.addEventListenerForMeshLoaded( ( meshes, metadata ) => { calls.push( [ "meshLoaded", meshes, metadata ] ); } );
    scene.addEventListenerForMeshUnloaded( meshes => { calls.push( [ "meshUnloaded", meshes ] ); } );

    const meshes = [ { num_vertices: 3 } ];
    const metadata = { level: 1 };
    scene._event_emitter.emit( "updateAttributions", { attributions: [ "Data A" ] } );
    scene._event_emitter.emit( "meshLoaded", { meshes, metadata } );
    scene._event_emitter.emit( "meshUnloaded", { meshes } );

    expect( calls ).toEqual( [
        [ "updateAttributions", [ "Data A" ] ],
        [ "meshLoaded", meshes, metadata ],
        [ "meshUnloaded", meshes ],
    ] );
} );


test( "Tiles3DScene delivers mesh events from its own emit sites and load errors to the viewer", () => {
    const scene = createTiles3DScene();
    const calls = [];
    scene.addEventListenerForMeshLoaded( ( meshes, metadata ) => { calls.push( [ "meshLoaded", meshes, metadata ] ); } );
    scene.addEventListenerForMeshUnloaded( meshes => { calls.push( [ "meshUnloaded", meshes ] ); } );
    scene._owner.viewer.addEventListenerForLog( info => { calls.push( [ "error", info.code, info.target ] ); } );

    const meshes = [ { num_vertices: 3 } ];
    scene.addLoadMesh( meshes, { level: 2 } );
    scene.removeLoadMesh( meshes );
    scene.log( new MaprayError( Viewer.LogCode.FETCH_ERROR, "fetch failed", { url: "https://example.com/a.glb" } ) );

    expect( calls ).toEqual( [
        [ "meshLoaded", meshes, { level: 2 } ],
        [ "meshUnloaded", meshes ],
        [ "error", Viewer.LogCode.FETCH_ERROR, scene ],
    ] );
} );


test.each( SCENE_FACTORIES )( "%s starts visible and follows setVisibility", ( name, createScene ) => {
    const scene = createScene();
    expect( scene.visibility ).toBe( true );

    scene.setVisibility( false );
    expect( scene.visibility ).toBe( false );

    scene.setVisibility( true );
    expect( scene.visibility ).toBe( true );
} );


test( "Tiles3DScene is not displayed while its visibility is off", () => {
    const scene = createTiles3DScene();
    expect( scene.isDisplayed() ).toBe( true );

    scene.setVisibility( false );
    expect( scene.isDisplayed() ).toBe( false );
    expect( scene.getRayIntersection( {}, 1 ) ).toBeNull();
} );


test( "Tiles3DScene draws nothing while its visibility is off and draws again once it is back on", () => {
    const scene = createTiles3DScene();
    const drawn = [];
    scene._tile_tree.update = () => {};
    scene._renderer.draw = () => { drawn.push( scene.visibility ); };
    const stage = { ...createStageMock( [ 1, 2, 3 ] ), getRenderTarget: () => RenderStage.RenderTarget.SCENE };

    scene.setVisibility( false );
    scene.draw( stage );
    expect( drawn ).toEqual( [] );

    scene.setVisibility( true );
    scene.draw( stage );
    expect( drawn ).toEqual( [ true ] );
} );


test( "B3dScene reports initializing until its tree is ready or cancelled; Tiles3DScene counts it in getNumRequested instead", () => {
    const b3d = createB3dScene();
    expect( b3d.isInitializing() ).toBe( true );
    expect( b3d.getNumRequested() ).toBe( 0 );
    b3d.cancel();
    expect( b3d.isInitializing() ).toBe( false );

    expect( createTiles3DScene().isInitializing() ).toBe( false );
} );
