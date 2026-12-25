// アプリが継承した点群のマテリアルが描画で失敗しても、フレームの残りの描画が続くこと。
//
// 実物の SceneRenderStage をスタブ GL 上で 1 フレームずつ回す。点群の箱の収集は四分木を要するので、
// 用意した箱を返すコレクタに差し替える。点群の後に描くエンティティは scene.draw の呼び出しで数える。
import { createGLStub, StubTexture, StubRenderbuffer, StubFramebuffer } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub } from "./mocks/glenv-stub.js";

global.WebGLTexture      = StubTexture;
global.WebGLRenderbuffer = StubRenderbuffer;
global.WebGLFramebuffer  = StubFramebuffer;

jest.mock( "../dist/es/FlakeCollector", () => ( {
    __esModule: true,
    default: class { traverse() { return []; } },
} ) );

import RenderStage from "../dist/es/RenderStage";
import FrameBuffer from "../dist/es/FrameBuffer";
import TextureFormat from "../dist/es/gpu/TextureFormat";
import Camera from "../dist/es/Camera";
import Globe from "../dist/es/Globe";
import Viewer from "../dist/es/Viewer";
import FrameTextures from "../dist/es/FrameTextures";
import PointCloud from "../dist/es/PointCloud";
import PointCloudProvider from "../dist/es/PointCloudProvider";
import PointCloudMaterial from "../dist/es/PointCloudMaterial";
import PointCloudBoxCollector from "../dist/es/PointCloudBoxCollector";
import PointCloudBoxRenderObject from "../dist/es/PointCloudBoxRenderObject";
import { withLogger, collectLogs } from "./helpers/logs";


const WIDTH  = 8;
const HEIGHT = 4;


/** GLSL がコンパイルできないフックを追加した、アプリのマテリアル */
class BrokenGlslMaterial extends PointCloudMaterial {
    constructor( viewer ) { super( viewer, {} ); }
    getShaderId( stage, box ) { return super.getShaderId( stage, box ) + "-broken"; }
    populateShaderHooks( stage, box ) {
        return [ ...super.populateShaderHooks( stage, box ), { name: "broken", vs_decl: "uniform float BROKEN_GLSL" } ];
    }
}


/** フックを足さない、アプリのマテリアル (GL を直接呼んで描く) */
class AppMaterial extends PointCloudMaterial {
    constructor( viewer ) { super( viewer, {} ); }
    getShaderId( stage, box ) { return super.getShaderId( stage, box ) + "-app"; }
}


function createDepthFrameBuffer( glenv ) {
    return new FrameBuffer( glenv, WIDTH, HEIGHT, {
        color_containers: [ { type: FrameBuffer.ContainerType.TEXTURE, option: { format: TextureFormat.Format.RGBA8 } } ],
        depth_container: { type: FrameBuffer.ContainerType.TEXTURE, option: { format: TextureFormat.Format.DEPTH24_STENCIL8 } },
    } );
}


function createFrame() {
    const stub = createGLStub();
    // BROKEN_GLSL を含むシェーダだけコンパイルに失敗する
    stub.gl.getShaderParameter = shader =>
        !stub.of( "shaderSource" ).some( call => call.args[0] === shader && call.args[1].includes( "BROKEN_GLSL" ) );
    const glenv = createGLEnvStub( stub );

    const entity_draw = jest.fn();
    const scene = {
        frame_buffer_for_ground_texture:               createDepthFrameBuffer( glenv ),
        frame_buffer_for_structure_texture:            createDepthFrameBuffer( glenv ),
        frame_buffer_for_ground_and_structure_texture: createDepthFrameBuffer( glenv ),
        frame_buffer_for_scene_snapshot_hdr:           createDepthFrameBuffer( glenv ),
        frame_buffer_for_scene_snapshot_ldr:           createDepthFrameBuffer( glenv ),
        usingBakeTarget: () => ( { ground: false, structure: false, ground_and_structure: false } ),
        hasPostTonemapEntities: () => false,
        num_entities: 0,
        getFlakePrimitiveProducers: () => [],
        draw: entity_draw,
        draw_bake_entity: () => {},
        drawPbrMeshes: () => {},
        updateNodeFrame: () => {},
        registerEnvironmentTextureTo: () => {},
    };

    const point_clouds = [];
    const viewer = withLogger( {
        glenv,
        camera: new Camera( { width: WIDTH, height: HEIGHT } ),
        scene,
        globe: { status: Globe.Status.READY, putNextEntityProducers: () => {}, endFrame: () => {} },
        tile_texture_cache: { endFrame: () => {} },
        material_cache: {},
        frame_textures: new FrameTextures(),
        registerNoiseTextureTo: () => {},
        point_cloud_collection: { get length() { return point_clouds.length; }, get: i => point_clouds[i] },
        point_cloud_point_count: 0,
        point_cloud_compute_enabled: false,
        point_cloud_draw_counts: { encoded: 0, immediate: 0 },
        b3d_collection: { draw: () => {}, endFrame: () => {}, collectRenderSplats: () => {} },
        gaussian_splat_collection: { length: 0, resetDrawnCounts: () => {} },
        layers: { endFrame: () => {} },
        anchor_alpha: 1.0,
        debug_stats: undefined,
        performance_monitor: { gpu: { begin: () => {}, end: () => {} } },
        post_process_pipeline: undefined,
        render_mode: Viewer.RenderMode.SURFACE,
        atmosphere: undefined,
        sun: { sun_direction: [ 0.0, 0.0, 1.0 ] },
        moon: undefined,
        canvas_element: { width: WIDTH, height: HEIGHT },
        vectile_manager: undefined,
        getBackgroundColor: () => [ 0.1, 0.2, 0.3 ],
        getOmegaLimit: () => 0,
        getGroundOpacity: () => 1.0,
        getGroundBackSideVisibility: () => false,
        getGroundEdgeVisibility: () => false,
        getVisibility: () => true,
    } );
    const logs = collectLogs( viewer );

    // 点群ごとに、読み込み済みの箱を 1 つ返す
    const boxes = new Map();
    jest.spyOn( PointCloudBoxCollector.prototype, "traverse" ).mockImplementation( point_cloud => {
        return { load_boxes: [], visible_boxes: [ boxes.get( point_cloud ) ] };
    } );
    const addPointCloud = material => {
        const point_cloud = new PointCloud( { glenv, viewer },
            { provider: new PointCloudProvider( { init: () => new Promise( () => {} ) } ), material } );
        const box = { owner: point_cloud, status: PointCloud.Box.Status.LOADED, vertex_length: 4, vertex_attribs: {},
                      gocs_center: [ 0, 0, 0 ], vertex_origin: [ 0, 0, 0 ], vertex_scale: 1, is_quantized: false,
                      has_extra_vertex_buffers: false };
        const ro = new PointCloudBoxRenderObject( box, 0, 1 );
        ro.setWholeRegion( 1 );
        boxes.set( point_cloud, ro );
        point_clouds.push( point_cloud );
        return point_cloud;
    };

    return {
        viewer, stub, logs, entity_draw, addPointCloud,
        render: () => new RenderStage.SceneRenderStage( viewer ).render(),
    };
}


afterEach( () => {
    jest.restoreAllMocks();
    FrameBuffer.getActiveFrameBuffer()?.unbind();
} );


test( "a point cloud whose application material does not compile is logged once and the rest of every frame is drawn", () => {
    const { viewer, stub, logs, entity_draw, addPointCloud, render } = createFrame();
    const broken = addPointCloud( new BrokenGlslMaterial( viewer ) );
    addPointCloud( new AppMaterial( viewer ) );

    for ( let frame = 0; frame < 3; ++frame ) {
        expect( () => render() ).not.toThrow();
    }

    // 後ろの点群とエンティティは毎フレーム描かれる
    expect( stub.of( "drawArrays" ) ).toHaveLength( 3 );
    expect( entity_draw ).toHaveBeenCalledTimes( 3 );
    expect( logs.map( item => [ item.code, item.level, item.source, item.target ] ) )
        .toEqual( [ [ "shader_error", "error", "point_cloud", broken ] ] );
} );
