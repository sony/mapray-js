// Viewer.destroy が CSM 影の GPU リソースを解放し、GPU レイヤーを外すことのユニットテスト。
//
// 実 Viewer は WebGL コンテキストとキャンバスを要求するので、destroy が触る
// フィールドだけを Viewer.prototype 上に載せたスタブで呼ぶ。
import { createGLStub, StubTexture, StubRenderbuffer, StubFramebuffer } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub, createWebGPUDeviceStub } from "./mocks/glenv-stub.js";

global.WebGLTexture      = StubTexture;
global.WebGLRenderbuffer = StubRenderbuffer;
global.WebGLFramebuffer  = StubFramebuffer;

import Viewer from "../dist/es/Viewer";
import LightShadow from "../dist/es/LightShadow";
import ModelMaterial from "../dist/es/ModelMaterial";
import MaterialCache from "../dist/es/MaterialCache";
import Device from "../dist/es/gpu/Device";
import { withLogger, collectLogs } from "./helpers/logs";


function createViewerStub( light_shadow, depth_materials = {} )
{
    const noop = () => {};
    const viewer = Object.create( Viewer.prototype );

    viewer._is_destroyed = false;
    viewer._frame_req_id = 0;
    viewer._gpu_layers = [];
    viewer._gpu_layers_attached = new Set();
    viewer._gpu_layers_attaching = new Map();
    viewer._render_callback = { detach: noop };
    viewer._createRenderCallback = () => ( { detach: noop } );
    viewer._container_element = { removeChild: noop };
    viewer._canvas_element = {};
    viewer._vectile_manager = null;
    viewer._globe = { dispose: noop };
    viewer._tile_texture_cache = { dispose: noop };
    viewer._layers = { dispose: noop };
    viewer._b3d_collection = { clearScenes: noop };
    viewer._gaussian_splat_collection = { dispose: noop };
    viewer._scene = { cancelLoaders: noop, clearEntities: noop, dispose: noop };
    viewer._material_cache = new MaterialCache();
    viewer._logo_controller = { destroy: noop };
    viewer._attribution_controller = { destroy: noop };
    viewer._atmosphere = null;
    viewer._post_process_pipeline = null;
    viewer._perf_monitor = { dispose: noop };
    viewer._deleteLogoAttributionContainer = noop;
    viewer._postProcesses = [];

    viewer._light_shadow = light_shadow;
    viewer._shadow_depth_flake_material = depth_materials.flake ?? null;
    viewer._shadow_depth_materials = new Map( Object.entries( depth_materials.model_variants ?? {} ) );
    viewer._shadow_depth_of = new Map( depth_materials.of ?? [] );
    viewer._shadow_depth_of_entity = new Map();

    return viewer;
}


test( "destroy deletes the shadow map framebuffers and texture", () => {
    const stub = createGLStub();
    const light_shadow = new LightShadow( createGLEnvStub( stub ), 512 );
    // マップは受光側が最初に求めたときに作られる
    expect( light_shadow.shadow_map_gpu_texture ).toBeDefined();
    const framebuffers = stub.of( "createFramebuffer" ).map( c => c.result );
    const texture = stub.of( "createTexture" )[0].result;
    expect( framebuffers.length ).toBe( LightShadow.CASCADE_COUNT );
    stub.clear();

    const viewer = createViewerStub( light_shadow );
    viewer.destroy();

    expect( stub.of( "deleteFramebuffer" ).map( c => c.args[0] ) ).toEqual( framebuffers );
    expect( stub.of( "deleteTexture" ).map( c => c.args[0] ) ).toEqual( [ texture ] );
    expect( viewer.light_shadow ).toBeNull();
} );


test( "destroy disposes every interned depth-only material of the caster pass once and forgets them", () => {
    const flake = { dispose: jest.fn() };
    const plain = { dispose: jest.fn() }, skin = { dispose: jest.fn() }, hooked = { dispose: jest.fn() };
    const model_variants = { "": plain, "K": skin, "n1Hhook": hooked };
    const main = {};
    const viewer = createViewerStub( null, { flake, model_variants, of: [ [ main, hooked ] ] } );
    viewer.destroy();

    for ( const material of [ flake, plain, skin, hooked ] ) {
        expect( material.dispose ).toHaveBeenCalledTimes( 1 );
    }
    expect( viewer._shadow_depth_materials.size ).toBe( 0 );
    expect( viewer._shadow_depth_of.size ).toBe( 0 );
} );


test( "destroy disposes the ground materials of the material cache and the punctual grid once", () => {
    const names = [ "surface_material", "wireframe_material", "surface_pick_material", "surface_ground_space_material",
                    "surface_ground_atmosphere_material", "translucent_surface_material" ];
    const materials = Object.fromEntries( names.map( name => [ name, { dispose: jest.fn() } ] ) );
    const viewer = createViewerStub( null );
    Object.assign( viewer._material_cache, materials );
    const punctual_grid = { dispose: jest.fn() };
    viewer._punctual_grid = punctual_grid;
    viewer.destroy();

    for ( const name of names ) {
        expect( materials[name].dispose ).toHaveBeenCalledTimes( 1 );
    }
    expect( punctual_grid.dispose ).toHaveBeenCalledTimes( 1 );
    expect( viewer._punctual_grid ).toBeUndefined();
} );


test( "destroy calls onDetach once on every GPU layer that onAttach was called on", () => {
    const viewer = createViewerStub( null );
    viewer._glenv = { backend: Device.Backend.WEBGPU, has_device: true, device: createWebGPUDeviceStub() };
    viewer._init_promise = new Promise( () => {} );
    const calls = [];
    const layerOf = name => ( { onAttach: () => calls.push( `attach:${name}` ), onDraw() {}, onDetach: () => calls.push( `detach:${name}` ) } );
    viewer.addGpuLayer( layerOf( "a" ) );
    viewer.addGpuLayer( layerOf( "b" ) );
    expect( calls ).toEqual( [ "attach:a", "attach:b" ] );

    viewer.destroy();
    expect( calls.slice( 2 ).sort() ).toEqual( [ "detach:a", "detach:b" ] );
} );


test( "destroy logs an onDetach exception and still detaches the other layers and disposes the rest", () => {
    const viewer = withLogger( createViewerStub( null ) );
    const logs = collectLogs( viewer );
    viewer._glenv = { backend: Device.Backend.WEBGPU, has_device: true, device: createWebGPUDeviceStub() };
    viewer._init_promise = new Promise( () => {} );
    const calls = [];
    viewer._globe = { dispose: () => calls.push( "globe" ) };
    const a = { onDraw() {}, onDetach() { throw new Error( "a failed" ); } };
    const b = { onDraw() {}, onDetach: () => calls.push( "detach:b" ) };
    viewer.addGpuLayer( a );
    viewer.addGpuLayer( b );

    expect( () => viewer.destroy() ).not.toThrow();
    expect( calls ).toEqual( [ "detach:b", "globe" ] );
    expect( logs.map( ( { code, level, feature, target } ) => ( { code, level, feature, target } ) ) ).toEqual( [
        { code: "callback_error", level: "error", feature: "GpuLayer.onDetach()", target: a },
    ] );
} );


test( "removeGpuLayer removes the layer before rethrowing the onDetach exception", () => {
    const viewer = createViewerStub( null );
    viewer._glenv = { backend: Device.Backend.WEBGPU, has_device: true, device: createWebGPUDeviceStub() };
    viewer._init_promise = new Promise( () => {} );
    const a = { onDraw() {}, onDetach() { throw new Error( "a failed" ); } };
    viewer.addGpuLayer( a );
    expect( () => viewer.removeGpuLayer( a ) ).toThrow( "a failed" );
    expect( viewer.gpu_layers ).toEqual( [] );
} );


test( "disposing a ModelMaterial deletes its white texture with the program", () => {
    const stub = createGLStub();
    const material = new ModelMaterial( createGLEnvStub( stub ), { depth_only: true } );
    const textures = stub.of( "createTexture" ).map( c => c.result );
    expect( textures.length ).toBe( 1 );
    stub.clear();

    material.dispose();
    expect( stub.of( "deleteTexture" ).map( c => c.args[0] ) ).toEqual( textures );
    expect( stub.of( "deleteProgram" ).length ).toBeGreaterThan( 0 );
} );


test( "disposing a material deletes each of its programs once", () => {
    const stub = createGLStub();
    const material = new ModelMaterial( createGLEnvStub( stub ), { depth_only: true } );
    stub.clear();

    material.dispose();
    const deleted = stub.of( "deleteProgram" ).map( c => c.args[0] );
    expect( deleted.length ).toBeGreaterThan( 0 );
    expect( deleted ).toHaveLength( new Set( deleted ).size );
} );


test( "destroy can be retried if the render callback throws once", () => {
    const viewer = createViewerStub( null );
    const failure = new Error( "stop failed" );
    viewer._render_callback.detach = jest.fn().mockImplementationOnce( () => { throw failure; } );

    expect( () => viewer.destroy() ).toThrow( failure );
    viewer.destroy();

    expect( viewer._is_destroyed ).toBe( true );
} );
