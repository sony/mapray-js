// Scene からエンティティが外れるとき、Visualizer へ必ず伝わることを検証する。
//
// 伝わらないと Visualizer が抱えた GPU リソース (水面の汀線マップ・泡・
// コースティクス・不透明シーンのスナップショット) を誰も解放しない。
import { createGLStub, StubTexture, StubRenderbuffer, StubFramebuffer } from "./mocks/webgl2-stub.cjs";
import RenderStage from "../dist/es/RenderStage";
import { createGLEnvStub } from "./mocks/glenv-stub.js";

global.WebGLTexture      = StubTexture;
global.WebGLRenderbuffer = StubRenderbuffer;
global.WebGLFramebuffer  = StubFramebuffer;

import Scene from "../dist/es/Scene";
import RenderState from "../dist/es/gpu/RenderState";
import GeoMath from "../dist/es/GeoMath";
import Primitive from "../dist/es/Primitive";
import PathEntity from "../dist/es/PathEntity";
import Resource from "../dist/es/Resource";
import RGBELoader from "../dist/es/RGBELoader";
import { MIN_INFLUENCE_DISTANCE_M } from "../dist/es/PunctualGrid";
import { withLogger } from "./helpers/logs";
import AbstractPolygonEntity from "../dist/es/AbstractPolygonEntity";
import WaterPolygonEntity from "../dist/es/WaterPolygonEntity";
import WaterPolygonEntityVisualizer from "../dist/es/WaterPolygonEntityVisualizer";


function newScene( viewer_props = {} )
{
    const stub  = createGLStub();
    const glenv = createGLEnvStub( stub );
    const viewer = withLogger( { glenv, camera: { canvas_size: { width: 8, height: 4 } }, material_cache: {}, ...viewer_props } );
    return new Scene( viewer, glenv );
}


test( "Scene.removeEntity detaches the entity", () => {
    const scene = newScene();
    const entity = new PathEntity( scene );
    scene.addEntity( entity );
    expect( entity.isAttached() ).toBe( true );

    scene.removeEntity( entity );
    expect( entity.isAttached() ).toBe( false );
    expect( scene.num_entities ).toBe( 0 );
} );


test( "Scene.clearEntities detaches every entity", () => {
    const scene = newScene();
    const entities = [ new PathEntity( scene ), new PathEntity( scene ), new PathEntity( scene ) ];
    for ( const entity of entities ) {
        scene.addEntity( entity );
    }
    expect( scene.num_entities ).toBe( 3 );

    scene.clearEntities();
    expect( scene.num_entities ).toBe( 0 );
    for ( const entity of entities ) {
        expect( entity.isAttached() ).toBe( false );
    }
} );


describe( "a water polygon leaving the scene detaches from its visualizer", () => {

    // メッシュの作成は GL に触る。公開 API からは避けられないので、ここだけ差し替える
    beforeEach( () => {
        jest.spyOn( AbstractPolygonEntity.PrimitiveProducer.prototype, "_updatePrimitiveMesh" ).mockImplementation( () => {} );
    } );
    afterEach( () => {
        jest.restoreAllMocks();
    } );

    // Visualizer は isAttached() が真の水面しか後始末しない。外れた後に伝えると、
    // 汀線マップや泡の描画が残る。
    function setupSharedWater()
    {
        // 水面は泡の描画を追加レンダラーとして登録する
        const scene = newScene( { addExtraRenderer: () => {}, removeExtraRenderer: () => {} } );
        const vis   = new WaterPolygonEntityVisualizer();
        const waters = [ 0, 1 ].map( () => {
            const water = new WaterPolygonEntity( scene );
            water.addOuterBoundary( [ 139.7, 35.6, 1,  139.8, 35.6, 1,  139.8, 35.7, 1 ] );
            water.setVisualizer( vis );
            scene.addEntity( water );
            return water;
        } );

        const attached_while_notified = [];
        const onDetach = vis.onDetach.bind( vis );
        jest.spyOn( vis, "onDetach" ).mockImplementation( water => {
            attached_while_notified.push( water.isAttached() );
            return onDetach( water );
        } );

        return { scene, vis, waters, attached_while_notified };
    }


    test( "Scene.removeEntity unregisters only the removed water", () => {
        const { scene, vis, waters: [ removed, kept ], attached_while_notified } = setupSharedWater();
        expect( vis._entities ).toEqual( [ removed, kept ] );

        scene.removeEntity( removed );

        expect( attached_while_notified ).toEqual( [ true ] );
        expect( removed.isAttached() ).toBe( false );
        expect( kept.isAttached() ).toBe( true );
        expect( vis._entities ).toEqual( [ kept ] );
        expect( vis._water_polygon_centers.has( removed ) ).toBe( false );
        expect( vis._water_polygon_centers.has( kept ) ).toBe( true );
    } );


    test( "Scene.clearEntities unregisters every water", () => {
        const { scene, vis, waters, attached_while_notified } = setupSharedWater();

        scene.clearEntities();

        expect( attached_while_notified ).toEqual( [ true, true ] );
        for ( const water of waters ) {
            expect( water.isAttached() ).toBe( false );
            expect( vis._water_polygon_centers.has( water ) ).toBe( false );
        }
        expect( vis._entities ).toEqual( [] );
    } );

} );


// 水面が読む「描き終えた不透明シーン」の写しは、他の不透明物の後・水面の前に
// 1 回だけ取る。この順が崩れると反射が 1 フレーム古い絵になる。ソースの並びを
// 見る形では、写しを囲む条件を成り立たなくするだけで通ってしまうので、実際に
// 呼ばれた順を記録して見る。
function fakeEntity( scene, opts )
{
    const draws = opts.draws;
    // 半透明のリストには木の Renderable も混ざり、Scene は Primitive かどうかで描き分ける
    const primitive = Object.assign( Object.create( Primitive.prototype ), {
        isVisible:     () => true,
        isTranslucent: () => !!opts.translucent,
        // 下のステージのモックの encodeOrSkipPrimitive が描いた順に記録する
        record:        () => draws.push( opts.name ),
    } );
    return {
        scene,
        visibility:  true,
        render_type: 0,                       // Entity.RenderType.NORMAL
        anchor_mode: false,
        z_index:     0,
        scene_referred:       !!opts.scene_referred,
        needs_scene_snapshot: !!opts.snapshot,
        isPickable:            () => true,
        getPrimitiveProducer:  () => ( { getPrimitives:   () => [ primitive ],
                                         needsElevation: () => false } ),
        onAttach: () => {},
        onDetach: () => {},
    };
}


test( "the scene snapshot is taken once, after other opaque entities and before the water", () => {
    const stub  = createGLStub();
    const glenv = createGLEnvStub( stub );
    const viewer = withLogger( {
        glenv,
        camera: { canvas_size: { width: 8, height: 4 } },
        // _prepare_entities が読む。標高を要らないエンティティしか入れないので
        // 更新フラグは false で足りる。
        globe: { dem_area_updated: false },
        // drawPbrMeshes がエンティティ (ENTITY) と木 (NODE) の可視性を読む
        getVisibility: () => true,
    } );
    const scene = new Scene( viewer, glenv );
    const draws = [];

    // 追加順を正解と逆にして、順序がバケツで決まることを確かめる。
    scene.addEntity( fakeEntity( scene, { name: "glass", scene_referred: true,
                                          translucent: true, draws } ) );
    scene.addEntity( fakeEntity( scene, { name: "water", snapshot: true,
                                          scene_referred: true, draws } ) );
    scene.addEntity( fakeEntity( scene, { name: "model", scene_referred: true, draws } ) );
    // 表示色のエンティティはこのパスでは描かれない。
    scene.addEntity( fakeEntity( scene, { name: "label", draws } ) );

    const stage = {
        glenv: scene.glenv,
        getRenderTarget:      () => "SCENE",
        encodeOrSkipPrimitive: primitive => primitive.record(),
        encodeOpaquePrimitives: RenderStage.prototype.encodeOpaquePrimitives,
        drawPendingGaussianSplats: () => {},
        onPushPrimitive:      () => {},
        captureSceneSnapshot: () => draws.push( "snapshot" ),
        beginSnapshotMipmaps: () => draws.push( "mipmaps" ),
    };
    scene.drawPbrMeshes( stage );

    // 不透明 → 写し → 写しを読む面 → 半透明。label は入らない。透過の Renderable が無ければミップマップも作らない。
    expect( draws ).toEqual( [ "model", "snapshot", "water", "glass" ] );
} );


// モデルと水面の不透明の面に付けるマークは、積む描画のレンダーステートが運ぶ。生の GL は呼ばない
test( "on WebGL2 drawPbrMeshes marks the opaque faces through the render state and issues no raw GL", () => {
    const stub  = createGLStub();
    const glenv = createGLEnvStub( stub );
    const viewer = withLogger( {
        glenv,
        camera: { canvas_size: { width: 8, height: 4 } },
        globe: { dem_area_updated: false },
        getVisibility: () => true,
    } );
    const scene = new Scene( viewer, glenv );
    const draws = [];
    scene.addEntity( fakeEntity( scene, { name: "glass", scene_referred: true, translucent: true, draws } ) );
    scene.addEntity( fakeEntity( scene, { name: "model", scene_referred: true, draws } ) );

    const states = {};
    const stage = {
        glenv: scene.glenv,
        getRenderTarget:       () => "SCENE",
        encodeOrSkipPrimitive: ( primitive, state ) => { primitive.record(); states[draws[draws.length - 1]] = state; },
        encodeOpaquePrimitives: RenderStage.prototype.encodeOpaquePrimitives,
        drawPendingGaussianSplats: () => {},
        onPushPrimitive:       () => {},
        captureSceneSnapshot:  () => {},
    };
    stub.clear();
    scene.drawPbrMeshes( stage );

    expect( draws ).toEqual( [ "model", "glass" ] );
    expect( stub.names() ).toEqual( [] );
    const mark = states.model.stencil;
    expect( mark.front.pass_op ).toBe( RenderState.StencilOp.REPLACE );
    expect( mark.back.pass_op ).toBe( RenderState.StencilOp.REPLACE );
    expect( [ mark.reference, mark.write_mask ] ).toEqual( [ Scene.SCENE_REFERRED_STENCIL_BIT, Scene.SCENE_REFERRED_STENCIL_BIT ] );
    expect( states.model.depth_write ).toBe( true );
    // 半透明は後ろの BAKE が透けて見えるようマークを付けない
    expect( states.glass.stencil ).toBeNull();
} );


// 数えたステンシルの下位ビットは、色を塗る描画の ZERO が 0 へ戻す。後始末のクリアは無い
test.each( [ [ "SCENE", true ], [ "RID", false ] ] )(
    "draw_with_stencil counts, then paints and zeroes the counted low bits through the render states (%s)", ( target, blends ) => {
    const stub  = createGLStub();
    const glenv = createGLEnvStub( stub );
    const scene = new Scene( withLogger( { glenv, camera: { canvas_size: { width: 8, height: 4 } } } ), glenv );
    const calls = [];
    const stage = {
        getRenderTarget:       () => target,
        encodeOrSkipPrimitive: ( primitive, state ) => calls.push( [ primitive, state ] ),
        encodeOpaquePrimitives: RenderStage.prototype.encodeOpaquePrimitives,
        drawPendingGaussianSplats: () => {},
    };
    const a = {}, b = {};
    stub.clear();
    scene.draw_with_stencil( stage, [ a, b ] );

    expect( stub.names() ).toEqual( [] );
    expect( calls.map( ( [ p ] ) => p ) ).toEqual( [ a, b, a, b ] );
    const [ setup, color ] = [ calls[0][1], calls[2][1] ];
    expect( calls[1][1] ).toBe( setup );
    expect( calls[3][1] ).toBe( color );
    expect( setup.color_write ).toBe( false );
    expect( setup.stencil.write_mask ).toBe( 0x7f );
    expect( [ setup.stencil.front.depth_fail_op, setup.stencil.back.depth_fail_op ] )
        .toEqual( [ RenderState.StencilOp.DECREMENT_WRAP, RenderState.StencilOp.INCREMENT_WRAP ] );
    const Z = RenderState.StencilOp.ZERO;
    for ( const face of [ color.stencil.front, color.stencil.back ] ) {
        expect( face.compare ).toBe( RenderState.CompareFunc.NOT_EQUAL );
        expect( [ face.fail_op, face.depth_fail_op, face.pass_op ] ).toEqual( [ Z, Z, Z ] );
    }
    expect( [ color.stencil.reference, color.stencil.read_mask, color.stencil.write_mask ] ).toEqual( [ 0, 0x0f, 0x7f ] );
    expect( color.depth_test ).toBe( false );
    expect( color.cull ).toBe( RenderState.CullMode.NONE );
    expect( color.blend !== null ).toBe( blends );
} );


// WebGPU では、ディスクリプタを持たないマテリアルのプリミティブは描かずに名前を残し、
// 生の GL (ステンシルのマークなど) も出さない
test( "on WebGPU the entity primitives without a pipeline are noted and not drawn, and no raw GL is issued", () => {
    const stub  = createGLStub();
    const glenv = createGLEnvStub( stub, { backend: "webgpu" } );
    const viewer = withLogger( {
        glenv,
        camera: { canvas_size: { width: 8, height: 4 } },
        globe: { dem_area_updated: false },
        getVisibility: () => true,
    } );
    const scene = new Scene( viewer, glenv );
    const draws = [];
    scene.addEntity( fakeEntity( scene, { name: "glass", scene_referred: true, translucent: true, draws } ) );
    scene.addEntity( fakeEntity( scene, { name: "water", snapshot: true, scene_referred: true, draws } ) );
    scene.addEntity( fakeEntity( scene, { name: "model", scene_referred: true, draws } ) );

    const skipped = [];
    const stage = {
        glenv: scene.glenv,
        getRenderTarget:       () => "SCENE",
        onPushPrimitive:       () => {},
        captureSceneSnapshot:  () => {},
        // ディスクリプタを持つマテリアルが無いので、RenderStage は描かずに名前を残す
        encodeOrSkipPrimitive: primitive => skipped.push( primitive ),
        encodeOpaquePrimitives: RenderStage.prototype.encodeOpaquePrimitives,
        drawPendingGaussianSplats: () => {},
    };
    stub.clear();
    scene.drawPbrMeshes( stage );

    expect( draws ).toEqual( [] );
    expect( skipped ).toHaveLength( 3 );
    expect( stub.names() ).toEqual( [] );
} );


test( "transmissive node renderables are drawn after the water with the snapshot mipmaps, before the translucent ones", () => {
    const stub  = createGLStub();
    const glenv = createGLEnvStub( stub );
    const viewer = withLogger( {
        glenv,
        camera: { canvas_size: { width: 8, height: 4 } },
        globe: { dem_area_updated: false },
        getVisibility: () => true,
    } );
    const scene = new Scene( viewer, glenv );
    const draws = [];
    scene.addEntity( fakeEntity( scene, { name: "water", snapshot: true, scene_referred: true, draws } ) );

    // 木の Renderable (境界球なし、主カメラのビューに入るもの)
    const material = ( name ) => ( { selectDrawMaterial() { return this; }, name } );
    const renderable = ( name, flags ) => ( {
        mesh: {}, material: { double_sided: false }, world_matrix: GeoMath.setIdentity( GeoMath.createMatrix() ),
        bounding_sphere: undefined, blend: false, transmission: false, node: {}, model_material: material( name ), rid_material: material( name ), sort_z: 0, view_mask: 1, ...flags,
    } );
    scene._renderables.push( renderable( "glass", { transmission: true } ), renderable( "opaque", {} ), renderable( "fog", { blend: true } ) );

    const stage = {
        glenv: scene.glenv,
        getRenderTarget:      () => "SCENE",
        encodeOrSkipPrimitive: primitive => primitive.record(),
        encodeOpaquePrimitives: RenderStage.prototype.encodeOpaquePrimitives,
        drawPendingGaussianSplats: () => {},
        encodeRenderable( _pass, material ) { draws.push( material.name ); return true; },
        gocs_to_view:         GeoMath.setIdentity( GeoMath.createMatrix() ),
        getVolumePlanes:      () => [],
        onPushPrimitive:      () => {},
        captureSceneSnapshot: () => draws.push( "snapshot" ),
        beginSnapshotMipmaps: () => draws.push( "mipmaps" ),
    };
    scene._draw_primitive_lists( stage, { opaque: [], snapshot: [], translucent: [], anchor: {} }, [], [] );
    expect( draws ).toEqual( [] );

    draws.length = 0;
    scene.drawPbrMeshes( stage );
    expect( draws ).toEqual( [ "opaque", "snapshot", "water", "mipmaps", "glass", "fog" ] );

    // 水面が無くてもガラスがあればコピーを取る
    scene.removeEntity( scene.getEntity( 0 ) );
    draws.length = 0;
    scene.drawPbrMeshes( stage );
    expect( draws ).toEqual( [ "opaque", "snapshot", "mipmaps", "glass", "fog" ] );
} );


// トーンマップ後のエンティティ用パスは、そこで描くものが無ければ起動しない。
// 水面と 3D モデルはトーンマップ前に描くので、それだけなら全画面のパスが空回りする。
test( "only entities drawn after the tonemap ask for the post-tonemap pass", () => {
    const scene = newScene();
    const draws = [];
    scene.addEntity( fakeEntity( scene, { name: "water", scene_referred: true, snapshot: true, draws } ) );
    scene.addEntity( fakeEntity( scene, { name: "model", scene_referred: true, draws } ) );
    expect( scene.hasPostTonemapEntities() ).toBe( false );

    const label = fakeEntity( scene, { name: "label", draws } );
    scene.addEntity( label );
    expect( scene.hasPostTonemapEntities() ).toBe( true );

    // 見えないものは描かれない。
    label.visibility = false;
    expect( scene.hasPostTonemapEntities() ).toBe( false );

    // 物理輝度の面でも BAKE はトーンマップ後に重ねる。
    const baked = fakeEntity( scene, { name: "baked", scene_referred: true, draws } );
    baked.render_type = 1;                    // Entity.RenderType.BAKE
    scene.addEntity( baked );
    expect( scene.hasPostTonemapEntities() ).toBe( true );
} );


test( "no snapshot is taken when no entity reads it", () => {
    const stub  = createGLStub();
    const glenv = createGLEnvStub( stub );
    const viewer = withLogger( { glenv, camera: { canvas_size: { width: 8, height: 4 } }, globe: { dem_area_updated: false },
                     getVisibility: () => true } );
    const scene = new Scene( viewer, glenv );
    const draws = [];
    scene.addEntity( fakeEntity( scene, { name: "water", scene_referred: true, snapshot: false, draws } ) );
    scene.addEntity( fakeEntity( scene, { name: "model", scene_referred: true, draws } ) );

    const stage = {
        glenv: scene.glenv,
        getRenderTarget:      () => "SCENE",
        encodeOrSkipPrimitive: primitive => primitive.record(),
        encodeOpaquePrimitives: RenderStage.prototype.encodeOpaquePrimitives,
        drawPendingGaussianSplats: () => {},
        onPushPrimitive:      () => {},
        captureSceneSnapshot: () => draws.push( "snapshot" ),
    };
    scene.drawPbrMeshes( stage );
    expect( draws ).not.toContain( "snapshot" );
    expect( draws ).toEqual( expect.arrayContaining( [ "water", "model" ] ) );
} );


test( "Scene.punctual_distance defaults to 200 and setPunctualDistance overrides it", () => {
    const scene = newScene();
    expect( scene.punctual_distance ).toBe( 200 );
    scene.setPunctualDistance( 500 );
    expect( scene.punctual_distance ).toBe( 500 );
} );


test.each( [ 0, -1, NaN, Infinity ] )( "Scene.setPunctualDistance keeps %s as given", v => {
    const scene = newScene();
    scene.setPunctualDistance( v );
    expect( scene.punctual_distance ).toBe( v );
} );


test.each( [ undefined, null, "500" ] )( "Scene.setPunctualDistance throws a TypeError on %p and keeps the distance", v => {
    const scene = newScene();
    expect( () => scene.setPunctualDistance( v ) ).toThrow( TypeError );
    expect( scene.punctual_distance ).toBe( 200 );
} );


test.each( [ "high", undefined, null ] )( "Scene.setPbrQuality throws on %s and keeps the quality", quality => {
    const scene = newScene();
    scene.setPbrQuality( "standard" );
    expect( () => scene.setPbrQuality( quality ) ).toThrow( "unknown PBR quality: " + String( quality ) );
    expect( scene.pbr_quality ).toBe( "standard" );
} );


test.each( [ "low", undefined, null ] )( "Scene.setPunctualQuality throws on %s and keeps the quality", quality => {
    const scene = newScene();
    scene.setPunctualQuality( "off" );
    expect( () => scene.setPunctualQuality( quality ) ).toThrow( "unknown punctual quality: " + String( quality ) );
    expect( scene.punctual_quality ).toBe( "off" );
} );


test( "Scene.setPunctualDistance keeps the first slice depth and values just above it", () => {
    const scene = newScene();
    scene.setPunctualDistance( MIN_INFLUENCE_DISTANCE_M );
    expect( scene.punctual_distance ).toBe( MIN_INFLUENCE_DISTANCE_M );
    scene.setPunctualDistance( MIN_INFLUENCE_DISTANCE_M + 0.001 );
    expect( scene.punctual_distance ).toBe( MIN_INFLUENCE_DISTANCE_M + 0.001 );
} );


test( "Scene.ground_punctual_enabled defaults to true and setGroundPunctualEnabled overrides it", () => {
    const scene = newScene();
    expect( scene.ground_punctual_enabled ).toBe( true );
    scene.setGroundPunctualEnabled( false );
    expect( scene.ground_punctual_enabled ).toBe( false );
} );


test( "Scene.ground_light_receive_mask defaults to every light channel", () => {
    expect( newScene().ground_light_receive_mask ).toBe( 0xFFFFFFFF );
} );


test.each( [
    [ -1, 0xFFFFFFFF ],
    [ 0b10, 0b10 ],
] )( "Scene.setGroundLightReceiveMask(%p) stores the mask as unsigned %p", ( mask, expected ) => {
    const scene = newScene();
    scene.setGroundLightReceiveMask( mask );
    expect( scene.ground_light_receive_mask ).toBe( expected );
} );


function fakeSurfaceMaterial()
{
    return { variant_requests: 0, getPunctualVariant() { ++this.variant_requests; return this; } };
}


test( "re-enabling ground lighting while lights are connected precompiles the cached ground variants", () => {
    const scene = newScene();
    scene.setGroundPunctualEnabled( false );
    // ライトが 1 灯つながった状態 (Light._setScene を通すとモデル・B3D の先行コンパイルも走るため直接置く)
    scene._num_connected_lights = 1;
    const cached = [ "surface_material", "surface_ground_space_material", "surface_ground_atmosphere_material", "translucent_surface_material" ];
    for ( const key of cached ) scene.viewer.material_cache[key] = fakeSurfaceMaterial();

    scene.setGroundPunctualEnabled( true );

    expect( cached.map( key => scene.viewer.material_cache[key].variant_requests ) ).toEqual( [ 1, 1, 1, 1 ] );
} );


test( "enabling ground lighting without connected lights compiles no ground variant", () => {
    const scene = newScene();
    scene.setGroundPunctualEnabled( false );
    scene.viewer.material_cache.surface_material = fakeSurfaceMaterial();

    scene.setGroundPunctualEnabled( true );

    expect( scene.viewer.material_cache.surface_material.variant_requests ).toBe( 0 );
} );


class StubResource extends Resource {
    constructor() { super(); }
}

function stubHdrLoad( width, height, gate )
{
    const loads = { count: 0 };
    jest.spyOn( RGBELoader.prototype, "_load" ).mockImplementation( function () {
        loads.count++;
        return ( gate || Promise.resolve() ).then( () => {
            this._onData( { width, height, byte_buffer: new Uint8Array( 4 ) } );
        } );
    } );
    return loads;
}

function newSceneWithFakeGenerator()
{
    const scene = newScene();
    const registered = new Set();
    const fires = { count: 0 };
    scene._environment_map_generator = {
        checkEnvironmentMap: id => registered.has( id ),
        fromHDRImage: id => { fires.count++; registered.add( id ); },
    };
    return { scene, fires };
}

test( "Scene.loadEnvironmentMap rejects an HDR that is not 1024x512", async () => {
    const log = jest.spyOn( console, "log" ).mockImplementation( () => {} );
    const warn = jest.spyOn( console, "warn" ).mockImplementation( () => {} );
    stubHdrLoad( 512, 256 );
    const { scene, fires } = newSceneWithFakeGenerator();
    await expect( scene.loadEnvironmentMap( "a", new StubResource() ) ).rejects.toThrow( "1024" );
    expect( fires.count ).toBe( 0 );
    // reported once by Scene; the rejection of the same problem is not reported or logged again
    expect( warn.mock.calls ).toEqual( [ [ "mapray: HDR image 'a' must be 1024×512 (got 512×256)" ] ] );
    expect( log ).not.toHaveBeenCalled();
    jest.restoreAllMocks();
} );

test( "Scene.loadEnvironmentMap shares one load between concurrent calls for the same id", async () => {
    let release;
    const gate = new Promise( r => { release = r; } );
    const loads = stubHdrLoad( 1024, 512, gate );
    const { scene, fires } = newSceneWithFakeGenerator();
    const p1 = scene.loadEnvironmentMap( "a", new StubResource() );
    const p2 = scene.loadEnvironmentMap( "a", new StubResource() );
    expect( p2 ).toBe( p1 );
    release();
    await Promise.all( [ p1, p2 ] );
    expect( loads.count ).toBe( 1 );
    expect( fires.count ).toBe( 1 );
    expect( scene._env_map_loading.size ).toBe( 0 );
    jest.restoreAllMocks();
} );


test( "Scene.setEnvironmentMap selects and clears a registered IBL environment map", () => {
    const { scene } = newSceneWithFakeGenerator();
    scene._environment_map_generator.checkEnvironmentMap = id => id === "studio";
    expect( scene.environment_map ).toBeNull();
    scene.setEnvironmentMap( "studio" );
    expect( scene.environment_map ).toBe( "studio" );
    scene.setEnvironmentMap( null );
    expect( scene.environment_map ).toBeNull();
} );


test( "Scene.setEnvironmentMap accepts an id that is still loading", async () => {
    let release;
    const gate = new Promise( r => { release = r; } );
    stubHdrLoad( 1024, 512, gate );
    const { scene } = newSceneWithFakeGenerator();
    const loading = scene.loadEnvironmentMap( "a", new StubResource() );
    scene.setEnvironmentMap( "a" );
    expect( scene.environment_map ).toBe( "a" );
    release();
    await loading;
    jest.restoreAllMocks();
} );


test( "Scene.setEnvironmentMap throws for an id that is neither registered nor loading and keeps the selection", () => {
    const { scene } = newSceneWithFakeGenerator();
    scene._environment_map_generator.checkEnvironmentMap = id => id === "studio";
    scene._environment_map_generator.isAtmosphereDrivenBake = () => false;
    scene.setEnvironmentMap( "studio" );
    expect( () => scene.setEnvironmentMap( "no-such-env" ) ).toThrow( "no-such-env" );
    expect( scene.environment_map ).toBe( "studio" );
} );


test( "Scene.loadEnvironmentMap throws before returning a promise when the id is already registered", () => {
    const { scene, fires } = newSceneWithFakeGenerator();
    scene._environment_map_generator.checkEnvironmentMap = id => id === "a";
    expect( () => scene.loadEnvironmentMap( "a", new StubResource() ) ).toThrow( "already registered" );
    expect( fires.count ).toBe( 0 );
    expect( scene._env_map_loading.size ).toBe( 0 );
} );


function newSceneWithAtmosphereBakeSpy()
{
    const scene = newScene();
    const atmosphere = {};
    scene.viewer.atmosphere = atmosphere;
    const calls = [];
    scene._environment_map_generator = {
        enableAtmosphereDrivenBake: ( id, atm, stride ) => calls.push( [ "enable", id, atm, stride ] ),
        disableAtmosphereDrivenBake: id => calls.push( [ "disable", id ] ),
    };
    return { scene, atmosphere, calls };
}


test( "Scene.enableAtmosphereDrivenEnvironmentMap bakes the viewer's atmosphere at the given interval", () => {
    const { scene, atmosphere, calls } = newSceneWithAtmosphereBakeSpy();
    scene.enableAtmosphereDrivenEnvironmentMap( "sky", 30 );
    expect( calls ).toEqual( [ [ "enable", "sky", atmosphere, 30 ] ] );
} );


test( "Scene.enableAtmosphereDrivenEnvironmentMap throws when the viewer has no atmosphere", () => {
    const scene = newScene();
    expect( () => scene.enableAtmosphereDrivenEnvironmentMap( "sky", 1 ) ).toThrow( "atmosphere" );
    expect( scene._environment_map_generator ).toBeUndefined();
} );


test( "Scene.disableAtmosphereDrivenEnvironmentMap stops re-baking the id", () => {
    const { scene, calls } = newSceneWithAtmosphereBakeSpy();
    scene.disableAtmosphereDrivenEnvironmentMap( "sky" );
    expect( calls ).toEqual( [ [ "disable", "sky" ] ] );
} );


test( "Scene.disableAtmosphereDrivenEnvironmentMap builds no generator when none exists", () => {
    const scene = newScene();
    scene.disableAtmosphereDrivenEnvironmentMap( "sky" );
    expect( scene._environment_map_generator ).toBeUndefined();
} );


test( "Scene.dispose releases the environment map generator", () => {
    const scene = newScene();
    const dispose = jest.fn();
    scene._environment_map_generator = { dispose };
    scene.dispose();
    expect( dispose ).toHaveBeenCalledTimes( 1 );
    expect( scene._environment_map_generator ).toBeUndefined();
} );


test( "Scene.dispose disposes the interned model programs", () => {
    const scene = newScene();
    const program = { dispose: jest.fn() };
    scene.resource_cache.internProgram( "key", () => program );
    scene.dispose();
    expect( program.dispose ).toHaveBeenCalledTimes( 1 );
} );


test( "Scene.hasEnvironmentMap is false for an unregistered id and builds no generator", () => {
    const scene = newScene();
    expect( () => scene.setEnvironmentMap( "no-such-env" ) ).toThrow();
    expect( scene.hasEnvironmentMap( "no-such-env" ) ).toBe( false );
    expect( scene._environment_map_generator ).toBeUndefined();
} );


test( "Scene draws anchor primitives in ascending numeric z_index order", () => {
    const scene = newScene();
    const drawn = [];
    const prim = ( z_index ) => ( { sort_z: 1, z_index } );
    // 辞書順なら 10, 2, -1 の並びになる添字を混ぜる
    const map = { 10: [ prim( 10 ) ], 2: [ prim( 2 ) ], "-1": [ prim( -1 ) ] };
    const stage = { getRenderTarget: () => null, setTranslucentMode: () => {},
                    encodeOrSkipPrimitive: primitive => drawn.push( primitive.z_index ),
                    encodeOpaquePrimitives: RenderStage.prototype.encodeOpaquePrimitives,
                    drawPendingGaussianSplats: () => {},
                    encodeRenderable: () => false };

    scene._draw_anchor_primitives( stage, map );

    // 各 z_index は半透明パス・不透明パスの 2 回描かれる
    expect( drawn ).toEqual( [ -1, -1, 2, 2, 10, 10 ] );
} );
