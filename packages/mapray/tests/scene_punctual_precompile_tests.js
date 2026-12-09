// Scene が受光する材質の variant を先行コンパイルする契機のユニットテスト。
// 最初のライトが来たフレームで variant を一斉にコンパイルすると描画が数フレーム止まるので、
// Scene はライトの接続時と局所光源の品質を off から戻したときに先にコンパイルする。
// 呼ばれた回数は、Scene が委譲する B3dCollection と地表の材質の呼び出しで数える。
import { createGLStub, StubTexture, StubRenderbuffer, StubFramebuffer } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub } from "./mocks/glenv-stub.js";

global.WebGLTexture      = StubTexture;
global.WebGLRenderbuffer = StubRenderbuffer;
global.WebGLFramebuffer  = StubFramebuffer;

import B3dMaterial from "../dist/es/B3dMaterial";
import Mesh from "../dist/es/Mesh";
import MeshBuffer from "../dist/es/MeshBuffer";
import { RenderPass, RenderState, TextureFormat } from "../dist/es/gpu/index";
import Node from "../dist/es/Node";
import PointLight from "../dist/es/PointLight";
import Scene from "../dist/es/Scene";


function createScene()
{
    const stub = createGLStub();
    const b3d_precompile = jest.fn();
    const surface_precompile = jest.fn();
    const viewer = {
        camera: { canvas_size: { width: 4, height: 4 } },
        b3d_collection: { precompilePunctualVariants: b3d_precompile },
        material_cache: { surface_material: { getPunctualVariant: surface_precompile } },
    };
    const scene = new Scene( viewer, createGLEnvStub( stub ) );
    const group = new Node();
    scene.addNode( group );
    return { scene, group, b3d_precompile, surface_precompile };
}


test( "the first light connected to a scene precompiles the punctual variants once and later lights do not", () => {
    const { group, b3d_precompile, surface_precompile } = createScene();
    expect( b3d_precompile ).not.toHaveBeenCalled();

    group.addChild( new PointLight() );
    expect( b3d_precompile ).toHaveBeenCalledTimes( 1 );
    expect( surface_precompile ).toHaveBeenCalledTimes( 1 );

    group.addChild( new PointLight() );
    expect( b3d_precompile ).toHaveBeenCalledTimes( 1 );
    expect( surface_precompile ).toHaveBeenCalledTimes( 1 );
} );


test( "a light connected again after every light was removed precompiles the punctual variants again", () => {
    const { group, b3d_precompile } = createScene();
    const light = new PointLight();
    group.addChild( light );
    group.removeChild( light );
    expect( b3d_precompile ).toHaveBeenCalledTimes( 1 );

    group.addChild( light );
    expect( b3d_precompile ).toHaveBeenCalledTimes( 2 );
} );


test( "a light connected while the punctual quality is off precompiles nothing until the quality is turned on", () => {
    const { scene, group, b3d_precompile } = createScene();
    scene.setPunctualQuality( "off" );

    group.addChild( new PointLight() );
    expect( b3d_precompile ).not.toHaveBeenCalled();

    scene.setPunctualQuality( "standard" );
    expect( b3d_precompile ).toHaveBeenCalledTimes( 1 );

    // 同じ品質を設定し直してもコンパイルし直さない
    scene.setPunctualQuality( "standard" );
    expect( b3d_precompile ).toHaveBeenCalledTimes( 1 );
} );


test( "a scene whose ground does not receive punctual lights precompiles only the model and B3D variants", () => {
    const { scene, group, b3d_precompile, surface_precompile } = createScene();
    scene.setGroundPunctualEnabled( false );

    group.addChild( new PointLight() );
    expect( b3d_precompile ).toHaveBeenCalledTimes( 1 );
    expect( surface_precompile ).not.toHaveBeenCalled();
} );



test( "attaching the first light creates the B3D pipeline reused by the next draw", () => {
    const { group, scene } = createScene();
    const glenv = scene.glenv;
    const device = glenv.device;
    const create_pipeline = jest.spyOn( device, "createPipeline" );
    const pass = new RenderPass( { color: [ { format: TextureFormat.Format.RGBA8 } ] } );
    const state = new RenderState( {} );
    const initializer = new Mesh.Initializer( Mesh.DrawMode.TRIANGLES, 3 );
    const positions = new MeshBuffer( glenv, new Uint16Array( [ 10, 10, 20, 90, 10, 20, 10, 90, 20 ] ) );
    initializer.addAttribute( "a_position", positions, 3, Mesh.ComponentType.UNSIGNED_SHORT, { normalized: true } );
    const mesh = new Mesh( glenv, initializer );
    const base = new B3dMaterial( glenv, {} );
    base.setMeshContents( mesh );
    device.getPipeline( mesh.resolveOption( base.pipelineOption( pass, state ) ) );

    group.addChild( new PointLight() );
    expect( create_pipeline ).toHaveBeenCalledTimes( 2 );
    const prepared = create_pipeline.mock.results[1].value;

    const lit = new B3dMaterial( glenv, { use_punctual_grid: true } );
    lit.setMeshContents( mesh );
    expect( device.getPipeline( mesh.resolveOption( lit.pipelineOption( pass, state ) ) ) ).toBe( prepared );
    expect( create_pipeline ).toHaveBeenCalledTimes( 2 );
} );
