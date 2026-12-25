// BAKE エンティティ用の補助フレームバッファ (ground / structure / ground_and_structure)。
//
// 補助 FBO を読むのは BAKE エンティティだけで、確保・clear・コピーはどれも画面全体の
// コストになる。BAKE エンティティが居ない (または ENTITY が非表示の) フレームでは
// 1 枚も触らず、居るフレームでは必要なものだけを動かすことを、実物の
// SceneRenderStage をスタブ GL 上で 1 フレーム回して確かめる。
import { createGLStub, StubTexture, StubRenderbuffer, StubFramebuffer } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub } from "./mocks/glenv-stub.js";

// dist のコードは instanceof で GL オブジェクトの種別を判定する。
global.WebGLTexture      = StubTexture;
global.WebGLRenderbuffer = StubRenderbuffer;
global.WebGLFramebuffer  = StubFramebuffer;

// 地表断片の収集は Globe の四分木を要するので、断片の無い収集器に差し替える。
// 補助 FBO の判定は断片の有無に依らない。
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


const WIDTH  = 8;
const HEIGHT = 4;

const NO_BAKE = { ground: false, structure: false, ground_and_structure: false };
const ALL_BAKE = { ground: true, structure: true, ground_and_structure: true };


function createDepthFrameBuffer( glenv ) {
    return new FrameBuffer( glenv, WIDTH, HEIGHT, {
        color_containers: [ {
            type: FrameBuffer.ContainerType.TEXTURE,
            option: { format: TextureFormat.Format.RGBA8 },
        } ],
        depth_container: {
            type: FrameBuffer.ContainerType.TEXTURE,
            option: { format: TextureFormat.Format.DEPTH24_STENCIL8 },
        },
    } );
}


/**
 * SceneRenderStage が 1 フレームで触る Viewer / Scene のメンバだけを持つ偽物で組み立てる。
 *
 * @param bake                 Scene.usingBakeTarget() の戻り値
 * @param options.hdr          HDR パイプライン (トーンマップ前の FBO) 経由で描くか
 * @param options.vis_entity   ENTITY カテゴリの可視性
 */
function createStage( bake, { hdr = false, vis_entity = true } = {} ) {
    const stub = createGLStub();
    const glenv = createGLEnvStub( stub );

    const aux = {
        ground:               createDepthFrameBuffer( glenv ),
        structure:            createDepthFrameBuffer( glenv ),
        ground_and_structure: createDepthFrameBuffer( glenv ),
    };

    const scene = {
        frame_buffer_for_ground_texture:               aux.ground,
        frame_buffer_for_structure_texture:            aux.structure,
        frame_buffer_for_ground_and_structure_texture: aux.ground_and_structure,
        frame_buffer_for_scene_snapshot_hdr:           createDepthFrameBuffer( glenv ),
        frame_buffer_for_scene_snapshot_ldr:           createDepthFrameBuffer( glenv ),
        usingBakeTarget: () => bake,
        hasPostTonemapEntities: () => false,
        num_entities: 0,
        getFlakePrimitiveProducers: () => [],
        draw: () => {},
        draw_bake_entity: () => {},
        drawPbrMeshes: () => {},
        updateNodeFrame: () => {},
        registerEnvironmentTextureTo: () => {},
    };

    // 描画先は補助 FBO の数え方に混ざらないよう、数え始める前に確保しておく。
    // FrameBuffer は遅延確保で、targets を読むと確保される。
    const hdr_frame_buffer = hdr ? createDepthFrameBuffer( glenv ) : undefined;
    if ( hdr_frame_buffer ) glenv.webgl2_device.framebufferFor( hdr_frame_buffer.targets );

    const b3d_draw = jest.fn();

    const viewer = {
        glenv,
        camera: new Camera( { width: WIDTH, height: HEIGHT } ),
        scene,
        globe: {
            status: Globe.Status.READY,
            putNextEntityProducers: () => {},
            endFrame: () => {},
        },
        tile_texture_cache: { endFrame: () => {} },
        material_cache: {},
        frame_textures: new FrameTextures(),
        registerNoiseTextureTo: () => {},
        point_cloud_collection: { length: 0 },
        gaussian_splat_collection: { length: 0, resetDrawnCounts: () => {} },
        b3d_collection: { draw: b3d_draw, endFrame: () => {}, collectRenderSplats: () => {} },
        layers: { endFrame: () => {} },
        anchor_alpha: 1.0,
        debug_stats: undefined,
        performance_monitor: { gpu: { begin: () => {}, end: () => {} } },
        post_process_pipeline: hdr ? { enabled: true, hdr_frame_buffer, tonemap_exposure: 1.0 } : undefined,
        render_mode: Viewer.RenderMode.SURFACE,
        atmosphere: undefined,
        vectile_manager: undefined,
        getBackgroundColor: () => [ 0.1, 0.2, 0.3 ],
        getOmegaLimit: () => 0,
        getGroundOpacity: () => 1.0,
        getGroundBackSideVisibility: () => false,
        getGroundEdgeVisibility: () => false,
        // 点群は描画経路の組み立てが重いので非表示にする。B3D は b3d_collection.draw の
        // 呼び出し回数で structure への描画パスを数えるために表示する。
        getVisibility: category => (
            category === Viewer.Category.ENTITY ? vis_entity :
            category === Viewer.Category.POINT_CLOUD ? false :
            true
        ),
    };

    // 消去とコピーはデバイスへ渡す描画先で見分ける。depthAttachment() は確保を始めるので、確保済みの深度を直接比べる
    const clear = jest.spyOn( glenv.device, "clearTargets" );
    const copy  = jest.spyOn( glenv.device, "copyTargets" );
    const into  = ( spy, index, fb ) => ( {
        get count() {
            return spy.mock.calls.filter( args => fb._depth_container !== undefined
                                               && args[index].depth_stencil === fb._depth_container ).length;
        },
    } );
    const spies = {};
    for ( const [ name, fb ] of Object.entries( aux ) ) {
        spies[name] = {
            clear: into( clear, 1, fb ),
            copy:  into( copy, 1, fb ),
            bind:  jest.spyOn( fb, "bind" ),
        };
    }

    const stage = new RenderStage.SceneRenderStage( viewer );
    const framebuffers_before = stub.of( "createFramebuffer" ).length;

    return {
        render: () => stage.render(),
        spies,
        clear,
        copy,
        aux,
        hdr_frame_buffer,
        b3d_draw,
        allocatedFramebuffers: () => stub.of( "createFramebuffer" ).length - framebuffers_before,
    };
}


// HDR の描画先は _render() が束縛したまま返す (後段のポストプロセスが外す)。束縛状態は
// FrameBuffer のモジュール大域なので、render() が途中で投げた場合も含めて次のテストへ
// 持ち越さない。
afterEach( () => {
    FrameBuffer.getActiveFrameBuffer()?.unbind();
} );


describe.each( [ [ "canvas", false ], [ "HDR", true ] ] )( "%s output", ( _label, hdr ) => {

    test( "a frame without BAKE entities allocates no auxiliary framebuffer", () => {
        const { render, allocatedFramebuffers } = createStage( NO_BAKE, { hdr } );

        render();

        expect( allocatedFramebuffers() ).toBe( 0 );
    } );


    test( "a frame without BAKE entities neither clears nor copies into the auxiliary framebuffers", () => {
        const { render, spies } = createStage( NO_BAKE, { hdr } );

        render();

        for ( const spy of Object.values( spies ) ) {
            expect( spy.clear.count ).toBe( 0 );
            expect( spy.copy.count ).toBe( 0 );
        }
    } );


    test( "a frame without BAKE entities draws B3D only once (no structure pass)", () => {
        const { render, b3d_draw, spies } = createStage( NO_BAKE, { hdr } );

        render();

        expect( b3d_draw ).toHaveBeenCalledTimes( 1 );
        expect( spies.structure.bind ).not.toHaveBeenCalled();
    } );


    test( "a hidden ENTITY category leaves the auxiliary framebuffers untouched even with BAKE entities", () => {
        const { render, spies, b3d_draw, allocatedFramebuffers } = createStage( ALL_BAKE, { hdr, vis_entity: false } );

        render();

        expect( allocatedFramebuffers() ).toBe( 0 );
        for ( const spy of Object.values( spies ) ) {
            expect( spy.clear.count ).toBe( 0 );
            expect( spy.copy.count ).toBe( 0 );
            expect( spy.bind ).not.toHaveBeenCalled();
        }
        expect( b3d_draw ).toHaveBeenCalledTimes( 1 );
    } );


    // GROUND / STRUCTURE の BAKE は「地表だけ」と「structure (B3D・点群) だけ」の 2 枚を読む。
    test.each( [ "ground", "structure" ] )( "a %s BAKE entity clears structure, copies ground and draws the structure pass", target => {
        const { render, spies, b3d_draw } = createStage( { ...NO_BAKE, [target]: true }, { hdr } );

        render();

        expect( spies.structure.clear.count ).toBe( 1 );
        expect( spies.ground.copy.count ).toBe( 1 );
        expect( spies.structure.bind ).toHaveBeenCalledTimes( 1 );
        expect( b3d_draw ).toHaveBeenCalledTimes( 2 );
    } );


    // GpuLayer は structure パスに描かれない。フレームの中でレイヤーが呼ばれるのは 1 回
    test( "a structure BAKE frame draws B3D twice but encodes the GPU layers once, after the second B3D", () => {
        const { render, b3d_draw } = createStage( { ...NO_BAKE, structure: true }, { hdr } );
        const encode = jest.spyOn( RenderStage.prototype, "_encodeGpuLayers" );
        let encoded;
        try {
            render();
            render();
            encoded = encode.mock.invocationCallOrder;
        }
        finally {
            encode.mockRestore();
        }

        // 呼ばれるたびに、それより前に描いた B3D の数
        expect( b3d_draw ).toHaveBeenCalledTimes( 4 );
        expect( encoded.map( order => b3d_draw.mock.invocationCallOrder.filter( b => b < order ).length ) ).toEqual( [ 2, 4 ] );
    } );


    // HDR の描画先は PostProcessPipeline.beginScene が消す
    test( "the frame clears the canvas with the background color only without HDR", () => {
        const { render, clear } = createStage( NO_BAKE, { hdr } );

        render();

        const canvas = clear.mock.calls.filter( args => args[1].color === undefined && args[1].depth_stencil === undefined );
        expect( canvas.map( args => args.slice( 2 ) ) ).toEqual( hdr ? [] : [ [ [ 0.1, 0.2, 0.3, 1 ], 1 ] ] );
    } );


    test( "a ground BAKE entity copies only the depth of the scene draw target into the ground framebuffer", () => {
        const { render, copy, aux, hdr_frame_buffer } = createStage( { ...NO_BAKE, ground: true }, { hdr } );

        render();

        const calls = copy.mock.calls.filter( args => args[1].depth_stencil === aux.ground._depth_container );
        expect( calls ).toHaveLength( 1 );
        const [ source, , x, y, width, height, option ] = calls[0];
        // キャンバスへ描くときは空の組 (既定のフレームバッファ)
        expect( source.depth_stencil ).toBe( hdr ? hdr_frame_buffer.depthAttachment() : undefined );
        expect( [ x, y, width, height ] ).toEqual( [ 0, 0, WIDTH, HEIGHT ] );
        expect( option ).toEqual( { color: false, depth: true } );
    } );


    // ground と ground_and_structure は全面をコピーで埋めるので消さない。
    test.each( [ "ground", "structure" ] )( "a %s BAKE entity leaves the ground_and_structure framebuffer untouched", target => {
        const { render, spies, allocatedFramebuffers } = createStage( { ...NO_BAKE, [target]: true }, { hdr } );

        render();

        expect( spies.ground_and_structure.clear.count ).toBe( 0 );
        expect( spies.ground_and_structure.copy.count ).toBe( 0 );
        expect( spies.ground.clear.count ).toBe( 0 );
        expect( allocatedFramebuffers() ).toBe( 2 );
    } );


    test( "a ground_and_structure BAKE entity copies only into the ground_and_structure framebuffer", () => {
        const { render, spies, b3d_draw, allocatedFramebuffers } = createStage( { ...NO_BAKE, ground_and_structure: true }, { hdr } );

        render();

        expect( spies.ground_and_structure.copy.count ).toBe( 1 );
        expect( spies.ground_and_structure.clear.count ).toBe( 0 );
        expect( spies.ground.copy.count ).toBe( 0 );
        expect( spies.structure.clear.count ).toBe( 0 );
        expect( spies.structure.bind ).not.toHaveBeenCalled();
        expect( b3d_draw ).toHaveBeenCalledTimes( 1 );
        expect( allocatedFramebuffers() ).toBe( 1 );
    } );
} );
