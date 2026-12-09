// 点群マテリアルの、GL を直接呼ぶ描画がステージごとの uniform ブロックの値を送る回数を検証する。
//
// 大気 LUT 3 枚の bind と約 20 個の uniform は box に依存しない。box ごとに
// 送り直すと box 数に比例した GL 呼び出しになる。
// パス内 1 回に集約されていること、そして「1 回」を守るガードが
// パス境界・シェーダ variant 切替・ステージか ldr_output の切替では正しく破棄されることを確かめる。
import { createGLStub, StubTexture, StubRenderbuffer, StubFramebuffer } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub } from "./mocks/glenv-stub.js";

global.WebGLTexture      = StubTexture;
global.WebGLRenderbuffer = StubRenderbuffer;
global.WebGLFramebuffer  = StubFramebuffer;

import PointCloudMaterial from "../dist/es/PointCloudMaterial";
import PointCloudPipeline from "../dist/es/PointCloudPipeline";
import { LDR_OUTPUT_BLOCK } from "../dist/es/AtmosphereUniforms";
import PointCloud from "../dist/es/PointCloud";
import PointCloudProvider from "../dist/es/PointCloudProvider";
import FrameTextures from "../dist/es/FrameTextures";
import { attachStageUniforms } from "./helpers/stage_uniforms";
import { AtmosphereLightingMode } from "../dist/es/AtmosphereLighting";
import PointCloudBoxRenderObject from "../dist/es/PointCloudBoxRenderObject";
import GeoMath from "../dist/es/GeoMath";
import { withLogger, collectLogs } from "./helpers/logs";

// RenderStage.RenderTarget は const enum で実体が dist に残らない (値はこの文字列)。
const RENDER_TARGET_SCENE = "SCENE";
const RENDER_TARGET_RID   = "RID";


function createViewer( extra = {}, stub_options = {} ) {
    const stub = createGLStub( stub_options );
    const viewer = {
        glenv: createGLEnvStub( stub, extra ),
        atmosphere: undefined,
        sun: { sun_direction: [ 0.0, 0.0, 1.0 ] },
        moon: undefined,
        canvas_element: { width: 8, height: 4 },
    };
    return { stub, viewer };
}


function createStage( viewer, target = RENDER_TARGET_SCENE ) {
    const view_to_gocs = new Float64Array( 16 );
    view_to_gocs[0] = view_to_gocs[5] = view_to_gocs[10] = view_to_gocs[15] = 1.0;
    return attachStageUniforms( {
        viewer,
        view_to_gocs,
        ldr_output: false,
        frame_textures: new FrameTextures(),
        getRenderTarget: () => target,
    } ).stage;
}


/** ステージごとの値を送った回数。送るたびに LUT を 1 回バインドし直す */
function spySends()
{
    return jest.spyOn( FrameTextures.prototype, "bindImmediate" );
}


afterEach( () => {
    jest.restoreAllMocks();
} );


/** 指定のライティングモードを持つ点群の box を作る */
function createBox( lighting_mode = AtmosphereLightingMode.SIMPLE, has_extra_vertex_buffers = false ) {
    const owner = {
        getPointShape: () => PointCloud.PointShapeType.CIRCLE,
        getDebugPlugin: () => undefined,
        get atmosphere_lighting_mode() { return lighting_mode; },
    };
    // raw フォーマットの箱: 頂点座標の基準点は箱の中心、スケール 1
    return { owner, gocs_center: [ 0.0, 0.0, 0.0 ], vertex_origin: [ 0.0, 0.0, 0.0 ], vertex_scale: 1,
             is_quantized: false, has_extra_vertex_buffers };
}


/** 動的バッファの領域。0 で埋めた新品を返す */
function createAllocation( format ) {
    const f32 = new Float32Array( format.byte_size / 4 );
    return { page: {}, byte_offset: 0, f32, i32: new Int32Array( f32.buffer ), generation: 0 };
}


/** box を n 個ぶん、GL を直接呼ぶ描画と同じ順序 (variant 解決 → プログラムの切り替え → bindProgram → uniform) で流す */
function drawBoxes( material, stage, boxes ) {
    for ( const box of boxes ) {
        material.updatePointCloudMaterial( stage, box );
        material.useImmediateShader();
        material.bindProgram();
        material.setParameters( stage, box );
    }
}


test( "frame-invariant uniforms are bound once per pass, not once per box", () => {
    const { viewer } = createViewer();
    const material = new PointCloudMaterial( viewer, {} );
    const spy = spySends();
    const stage = createStage( viewer );

    material.invalidateFrameParameters();
    drawBoxes( material, stage, [ createBox(), createBox(), createBox(), createBox() ] );

    expect( spy ).toHaveBeenCalledTimes( 1 );
} );


test( "each pass rebinds them, because texture units are global GL state", () => {
    const { viewer } = createViewer();
    const material = new PointCloudMaterial( viewer, {} );
    const spy = spySends();
    // structure FBO パスと本パスは同じ stage オブジェクトで 2 回走る。その間に
    // 地表・B3D が同じ texture unit を別のテクスチャで上書きする。
    const stage = createStage( viewer );
    const boxes = [ createBox(), createBox(), createBox() ];

    material.invalidateFrameParameters();
    drawBoxes( material, stage, boxes );
    material.invalidateFrameParameters();
    drawBoxes( material, stage, boxes );

    expect( spy ).toHaveBeenCalledTimes( 2 );
} );


test( "a new stage rebinds them even without an explicit invalidation", () => {
    const { viewer } = createViewer();
    const material = new PointCloudMaterial( viewer, {} );
    const spy = spySends();

    drawBoxes( material, createStage( viewer ), [ createBox(), createBox() ] );
    drawBoxes( material, createStage( viewer ), [ createBox(), createBox() ] );

    expect( spy ).toHaveBeenCalledTimes( 2 );
} );


test( "turning ldr_output on in the middle of a stage rebinds them with the values of that ldr_output", () => {
    const { viewer } = createViewer();
    const material = new PointCloudMaterial( viewer, {} );
    const spy = spySends();
    const sent = jest.spyOn( material, "sendPackedUniforms" );
    const stage = createStage( viewer );

    material.invalidateFrameParameters();
    drawBoxes( material, stage, [ createBox(), createBox() ] );
    stage.ldr_output = true;
    drawBoxes( material, stage, [ createBox(), createBox() ] );

    expect( spy ).toHaveBeenCalledTimes( 2 );
    const ldr = sent.mock.calls.filter( ( [ format ] ) => format === LDR_OUTPUT_BLOCK ).map( ( [ , , i32 ] ) => i32[LDR_OUTPUT_BLOCK.get( "u_ldr_output" ).byte_offset >> 2] );
    expect( ldr ).toEqual( [ 0, 1 ] );
} );


test( "switching shader variant rebinds them, since uniforms live per program", () => {
    const { viewer } = createViewer();
    const material = new PointCloudMaterial( viewer, {} );
    const spy = spySends();
    const stage = createStage( viewer );

    material.invalidateFrameParameters();
    drawBoxes( material, stage, [
        createBox( AtmosphereLightingMode.SIMPLE ),
        createBox( AtmosphereLightingMode.SIMPLE ),
        createBox( AtmosphereLightingMode.PHYSICAL ),  // 別プログラムへ切替
        createBox( AtmosphereLightingMode.PHYSICAL ),
    ] );

    expect( spy ).toHaveBeenCalledTimes( 2 );
} );


test( "the RID pass never binds the atmosphere uniforms", () => {
    const { viewer } = createViewer();
    const material = new PointCloudMaterial( viewer, {} );
    const spy = spySends();
    const stage = createStage( viewer, RENDER_TARGET_RID );

    material.invalidateFrameParameters();
    drawBoxes( material, stage, [ createBox(), createBox() ] );

    expect( spy ).not.toHaveBeenCalled();
} );


// WebGPU のパイプラインは作成時に頂点レイアウトと uniform ブロックの配置が決まる。
// 実行時の追加を要求する API は例外を投げる。
test( "parameters cannot be added at run time on WebGPU", () => {
    const { viewer } = createViewer( { backend: "webgpu" } );
    const material = new PointCloudMaterial( viewer, {} );

    expect( () => material.registerUniform( { name: "u_extra", type: "float", value: 1.0 } ) )
        .toThrow( /registerUniform is not available on the WebGPU backend/ );
    expect( () => material.registerVertexAttribute( { name: "a_extra", type: "vec3" } ) )
        .toThrow( /registerVertexAttribute is not available on the WebGPU backend/ );
} );


// WebGPU のマテリアルは GL のテクスチャユニットを持たない。アプリが内蔵のマテリアルにテクスチャを渡すと、上と同じ例外にする
test( "textures cannot be bound by the application on WebGPU", () => {
    const { viewer } = createViewer( { backend: "webgpu" } );
    const material = new PointCloudMaterial( viewer, {} );

    expect( () => material.bindTexture2D( 3, new StubTexture() ) )
        .toThrow( /bindTexture2D is not available on the WebGPU backend/ );
    expect( () => material.bindTexture3D( 3, new StubTexture() ) )
        .toThrow( /bindTexture3D is not available on the WebGPU backend/ );
} );


test( "textures are bound by the application on WebGL2", () => {
    const { stub, viewer } = createViewer();
    const material = new PointCloudMaterial( viewer, {} );
    const texture_2d = new StubTexture(), texture_3d = new StubTexture();

    material.bindTexture2D( 3, texture_2d );
    material.bindTexture3D( 4, texture_3d );

    const bound = stub.calls.filter( c => c.name === "bindTexture" ).map( c => c.args );
    expect( bound ).toEqual( [ [ stub.gl.TEXTURE_2D, texture_2d ], [ stub.gl.TEXTURE_3D, texture_3d ] ] );
} );


// 実行時に追加した uniform と頂点属性はマテリアル自身の GLSL プログラムでだけ使える。
// WebGL2 ではディスクリプタを返さず、WebGL を直接呼ぶ描画に切り替える。
test( "a material with registerUniform returns no descriptor", () => {
    const { viewer } = createViewer();
    const material = new PointCloudMaterial( viewer, {} );
    const stage = createStage( viewer );
    const pass = {}, render_state = {};

    // 登録が無ければディスクリプタを返す。これを確かめないと下の期待値は何も証明しない
    material.updatePointCloudMaterial( stage, createBox() );
    expect( material.pipelineOption( pass, render_state ) ).not.toBeNull();

    material.registerUniform( { name: "u_extra", type: "float", value: 1.0 } );
    material.updatePointCloudMaterial( stage, createBox() );
    expect( material.pipelineOption( pass, render_state ) ).toBeNull();
} );


test( "a box with extra vertex buffers returns no descriptor", () => {
    const { viewer } = createViewer();
    const material = new PointCloudMaterial( viewer, {} );
    const stage = createStage( viewer );
    const pass = {}, render_state = {};

    material.updatePointCloudMaterial( stage, createBox() );
    expect( material.pipelineOption( pass, render_state ) ).not.toBeNull();

    material.updatePointCloudMaterial( stage, createBox( AtmosphereLightingMode.SIMPLE, true ) );
    expect( material.pipelineOption( pass, render_state ) ).toBeNull();
} );


// 記録中はステージごとのブロックをパスの記録 (DrawRecorder) がバインドするので、マテリアルは値を送らず LUT もバインドしない。
// 記録先は描画ごとのブロックだけで、ステージごとのブロックへ送ると記録先が無く例外になる。
test( "the material sends no stage values while recording", () => {
    const { viewer } = createViewer();
    const material = new PointCloudMaterial( viewer, {} );
    const spy = spySends();
    const stage = createStage( viewer );

    material.invalidateFrameParameters();
    for ( const box of [ createBox(), createBox() ] ) {
        material.updatePointCloudMaterial( stage, box );
        material.beginRecording( new Map( [
            [ PointCloudPipeline.DRAW_UNIFORMS, createAllocation( PointCloudPipeline.DRAW_UNIFORMS ) ],
        ] ) );
        expect( () => material.setParameters( stage, box ) ).not.toThrow();
        material.endRecording();
    }

    expect( spy ).not.toHaveBeenCalled();
} );


// 記録中の直接 setter は例外になる。RID も sendUniforms を通すこと
test( "setRenderId writes to the recording target", () => {
    const { viewer } = createViewer();
    const material = new PointCloudMaterial( viewer, {} );
    const stage = createStage( viewer, RENDER_TARGET_RID );
    const box = createBox();

    material.updatePointCloudMaterial( stage, box );
    const draw = createAllocation( PointCloudPipeline.DRAW_UNIFORMS );
    material.beginRecording( new Map( [ [ PointCloudPipeline.DRAW_UNIFORMS, draw ] ] ) );
    material.setRenderId( 0xFFFF );
    material.endRecording();

    const u_rid = PointCloudPipeline.DRAW_UNIFORMS.require( "u_rid" );
    const at = u_rid.byte_offset / 4;
    expect( [ draw.f32[at], draw.f32[at + 1], draw.f32[at + 2], draw.f32[at + 3] ] )
        .toEqual( [ 1.0, 1.0, 1.0, 1.0 ] );
} );


/** GLSL が参照する `MAPRAY_*` の名前のうち、同じソースで `#define` していないもの */
function undefinedShaderConstants( glsl ) {
    const code = glsl.replace( /\/\/.*$/gm, "" );
    const defined = new Set( [ ...code.matchAll( /^\s*#\s*define\s+(MAPRAY_\w+)/gm ) ].map( m => m[1] ) );
    const used = code.split( "\n" ).filter( line => !/^\s*#/.test( line ) )
        .flatMap( line => [ ...line.matchAll( /\bMAPRAY_\w+/g ) ].map( m => m[0] ) );
    return [ ...new Set( used ) ].filter( name => !defined.has( name ) );
}


// ディスクリプタの GLSL は Shader を通らないので、定数のプリアンブルはディスクリプタが差し込む。無いと WebGL2 でコンパイルが通らない
test.each( [
    [ "SCENE", AtmosphereLightingMode.PHYSICAL ],
    [ "SCENE", AtmosphereLightingMode.SIMPLE ],
    [ "SCENE", AtmosphereLightingMode.OFF ],
    [ "RID",   AtmosphereLightingMode.PHYSICAL ],
] )( "the %s point cloud descriptor (%s) defines every shader constant it uses", ( target, mode ) => {
    const { viewer } = createViewer();
    const material = new PointCloudMaterial( viewer, {} );
    const stage = createStage( viewer, target === "RID" ? RENDER_TARGET_RID : RENDER_TARGET_SCENE );
    material.updatePointCloudMaterial( stage, createBox( mode ) );
    const option = material.pipelineOption( {}, {} );
    expect( option ).not.toBeNull();
    expect( undefinedShaderConstants( option.shader.vertex_glsl ) ).toEqual( [] );
    expect( undefinedShaderConstants( option.shader.fragment_glsl ) ).toEqual( [] );
} );


/**
 * アプリが継承したマテリアルの形
 *
 * 箱 1 個の内側の点を描かず (`getVisibility` の上書き)、SCENE では範囲の点に色を混ぜる。
 * uniform は `registerUniform` を使わず、`setDebugBoundsParameter` の中で名前で送る。
 */
class AppPointCloudMaterial extends PointCloudMaterial {

    constructor( viewer ) { super( viewer, {} ); }

    getShaderId( stage, box ) { return super.getShaderId( stage, box ) + "-clip1-inside"; }

    populateShaderHooks( stage, box ) {
        const hooks = super.populateShaderHooks( stage, box );
        if ( stage.getRenderTarget() === RENDER_TARGET_SCENE ) {
            hooks.push( {
                name: "location-highlight",
                vs_decl: "uniform mat4 u_highlight_area;\nuniform float u_highlight_strength;\nout float v_highlight;",
                vs_injects: { main: { postamble: "v_highlight = u_highlight_strength;" } },
                fs_decl: "uniform vec3 u_highlight_color;\nin float v_highlight;",
                fs_injects: { main: { postamble: "o_color.rgb = mix( o_color.rgb, u_highlight_color, v_highlight );" } },
            } );
        }
        hooks.push( {
            name: "clip-box",
            vs_decl: "uniform mat4 u_clip_box_0;",
            vs_injects: { getVisibility: { override: [
                "vec3 p = ( u_clip_box_0 * vec4( a_position.xyz, 1.0 ) ).xyz;",
                "if ( all( lessThanEqual( abs( p ), vec3( 1.0 ) ) ) ) return 0.0;",
                "return 1.0;",
            ].join( "\n" ) } },
        } );
        return hooks;
    }

    setDebugBoundsParameter( stage, obj_to_clip, center, scale = 1 ) {
        const result = super.setDebugBoundsParameter( stage, obj_to_clip, center, scale );
        const matrix = new Float32Array( 16 );
        matrix[0] = matrix[5] = matrix[10] = matrix[15] = 1.0;
        this.setMatrix( "u_clip_box_0", matrix );
        if ( stage.getRenderTarget() === RENDER_TARGET_SCENE ) {
            this.setFloat( "u_highlight_strength", 0.35 );
            this.setMatrix( "u_highlight_area", matrix );
            this.setVector3( "u_highlight_color", [ 1.0, 0.0, 0.0 ] );
        }
        return result;
    }
}


// フックと名前で送る uniform はマテリアル自身の GLSL プログラムにしか届かないので、GL を直接呼ぶ描画で描く
test( "a material subclassed by the application returns no descriptor on WebGL2", () => {
    const { viewer } = createViewer();
    const stage = createStage( viewer );
    const pass = {}, render_state = {};

    // 内蔵のマテリアルはディスクリプタを返す。これを確かめないと下の期待値は何も証明しない
    const builtin = new PointCloudMaterial( viewer, {} );
    builtin.updatePointCloudMaterial( stage, createBox() );
    expect( builtin.pipelineOption( pass, render_state ) ).not.toBeNull();

    const material = new AppPointCloudMaterial( viewer );
    material.updatePointCloudMaterial( stage, createBox() );
    expect( material.pipelineOption( pass, render_state ) ).toBeNull();
    expect( material.computePipelineOptions() ).toBeNull();
} );


test( "a material subclassed by the application sends its uniforms by name on WebGL2", () => {
    const { stub, viewer } = createViewer( {}, { resolve_uniforms: true } );
    const stage = createStage( viewer );
    const box = createBox();
    const material = new AppPointCloudMaterial( viewer );

    material.updatePointCloudMaterial( stage, box );
    material.useImmediateShader();
    material.bindProgram();
    expect( () => material.setDebugBoundsParameter( stage, new Float64Array( 16 ), [ 0.0, 0.0, 0.0 ], 1 ) )
        .not.toThrow();

    const declared = stub.declaredUniformNames();
    const assigned = stub.assignedUniformNames();
    for ( const name of [ "u_clip_box_0", "u_highlight_area", "u_highlight_strength", "u_highlight_color" ] ) {
        expect( declared ).toContain( name );
        expect( assigned ).toContain( name );
    }
} );


test( "a built-in material compiles no GL program for a box it draws with the descriptor", () => {
    const { stub, viewer } = createViewer();
    const material = new PointCloudMaterial( viewer, {} );

    material.updatePointCloudMaterial( createStage( viewer ), createBox() );

    expect( material.pipelineOption( {}, {} ) ).not.toBeNull();
    expect( stub.of( "shaderSource" ) ).toEqual( [] );
} );


test( "a box with extra vertex buffers after a box of the same variant drawn with the descriptor gets its GL program once", () => {
    const { stub, viewer } = createViewer();
    const material = new PointCloudMaterial( viewer, {} );
    const stage = createStage( viewer );
    // メタデータ付きの点群では、内蔵の PointCloud が箱ごとに頂点バッファを足す。足していない箱が先に来ることがある
    material.updatePointCloudMaterial( stage, createBox() );
    expect( material.pipelineOption( {}, {} ) ).not.toBeNull();

    for ( let i = 0; i < 2; ++i ) {
        material.updatePointCloudMaterial( stage, createBox( AtmosphereLightingMode.SIMPLE, true ) );
        expect( material.pipelineOption( {}, {} ) ).toBeNull();
        material.useImmediateShader();
        material.bindProgram();
        expect( () => material.setParameters( stage, createBox( AtmosphereLightingMode.SIMPLE, true ) ) ).not.toThrow();
    }
    expect( stub.of( "shaderSource" ) ).toHaveLength( 2 );
} );


test( "a material subclassed by the application cannot be set to a point cloud on WebGPU", () => {
    const { viewer } = createViewer( { backend: "webgpu" } );
    const scene = { glenv: viewer.glenv, viewer };
    const builtin = new PointCloudMaterial( viewer, {} );
    const material = new AppPointCloudMaterial( viewer );
    const message = /a PointCloudMaterial subclass defined by the application is not available on the WebGPU backend/;
    // 設定を通してしまったときの `_attach` が読み込みに進まないよう、初期化が終わらないプロバイダにする
    const createProvider = () => new PointCloudProvider( { init: () => new Promise( () => {} ) } );

    const point_cloud = new PointCloud( scene, { provider: createProvider(), material: builtin } );
    expect( () => point_cloud.setMaterial( material ) ).toThrow( message );
    expect( point_cloud.getMaterial() ).toBe( builtin );
    expect( () => new PointCloud( scene, { provider: createProvider(), material } ) ).toThrow( message );
} );


/** 初期化が終わらないプロバイダの点群 (読み込みに進まない) */
function createIdlePointCloud()
{
    const { viewer } = createViewer();
    return new PointCloud( { glenv: viewer.glenv, viewer },
        { provider: new PointCloudProvider( { init: () => new Promise( () => {} ) } ), material: new PointCloudMaterial( viewer, {} ) } );
}


test( "a new point cloud has an identity matrix, so its boxes can go to the compute raster", () => {
    expect( createIdlePointCloud().isMatrixIdentity() ).toBe( true );
} );


test( "a point cloud with a translated matrix is not identity until the identity is set again", () => {
    // compute ラスタは点群の行列を掛けずに投影するので、単位行列でない点群はクワッド描画経路で描く
    const point_cloud = createIdlePointCloud();
    const moved = GeoMath.setIdentity( GeoMath.createMatrix() );
    moved[12] = 10;
    point_cloud.setMatrix( moved );
    expect( point_cloud.isMatrixIdentity() ).toBe( false );
    point_cloud.setMatrix( GeoMath.setIdentity( GeoMath.createMatrix() ) );
    expect( point_cloud.isMatrixIdentity() ).toBe( true );
} );


/**
 * アプリの点群のマテリアルが失敗しても、ほかの描画が続くことを確かめる場
 *
 * `BROKEN_GLSL` を含むシェーダだけ、コンパイルに失敗する GL スタブを使う。点群は GL を直接呼んで描く。
 */
function createFailureScene() {
    const stub = createGLStub();
    stub.gl.getShaderParameter = shader =>
        !stub.of( "shaderSource" ).some( call => call.args[0] === shader && call.args[1].includes( "BROKEN_GLSL" ) );
    const viewer = withLogger( {
        glenv: createGLEnvStub( stub ),
        atmosphere: undefined,
        sun: { sun_direction: [ 0.0, 0.0, 1.0 ] },
        moon: undefined,
        canvas_element: { width: 8, height: 4 },
        point_cloud_point_count: 0,
        point_cloud_compute_enabled: false,
        point_cloud_draw_counts: { encoded: 0, immediate: 0 },
    } );
    const logs = collectLogs( viewer );
    const stage = Object.assign( createStage( viewer ), {
        glenv: viewer.glenv,
        noteSkippedTarget() {},
        withLegacyState: body => viewer.glenv.withLegacyState( body ),
    } );
    // 初期化を終えないプロバイダ。setMaterial の `_attach` が読み込みに進まない
    const createPointCloud = material => new PointCloud( { glenv: viewer.glenv, viewer },
        { provider: new PointCloudProvider( { init: () => new Promise( () => {} ) } ), material } );
    const draw = point_cloud => {
        const box = { ...createBox(), owner: point_cloud, status: PointCloud.Box.Status.LOADED, vertex_length: 4, vertex_attribs: {} };
        const ro = new PointCloudBoxRenderObject( box, 0, 1 );
        ro.setWholeRegion( 1 );
        ro.draw( stage, GeoMath.setIdentity( GeoMath.createMatrix() ) );
    };
    return { stub, viewer, logs, createPointCloud, draw };
}


/** GLSL がコンパイルできないフックを追加した、アプリのマテリアル */
class BrokenGlslMaterial extends AppPointCloudMaterial {
    getShaderId( stage, box ) { return super.getShaderId( stage, box ) + "-broken"; }
    populateShaderHooks( stage, box ) {
        return [ ...super.populateShaderHooks( stage, box ), { name: "broken", vs_decl: "uniform float BROKEN_GLSL" } ];
    }
}


/** 描くたびに上書きした updatePointCloudMaterial が例外を投げる、アプリのマテリアル */
class ThrowingMaterial extends AppPointCloudMaterial {
    updatePointCloudMaterial() { throw new Error( "app bug" ); }
}


const logSummary = logs => logs.map( item => [ item.code, item.level, item.source, item.feature ] );


test( "an application material whose GLSL does not compile is logged once and the point clouds after it are still drawn", () => {
    const { stub, viewer, logs, createPointCloud, draw } = createFailureScene();
    const broken = createPointCloud( new BrokenGlslMaterial( viewer ) );
    const good = createPointCloud( new AppPointCloudMaterial( viewer ) );

    for ( let frame = 0; frame < 3; ++frame ) {
        expect( () => { draw( broken ); draw( good ); } ).not.toThrow();
    }

    expect( stub.of( "drawArrays" ) ).toHaveLength( 3 );
    expect( logSummary( logs ) ).toEqual( [ [ "shader_error", "error", "point_cloud", "PointCloudMaterial" ] ] );
    expect( logs[0].target ).toBe( broken );
    expect( logs[0].message ).toMatch( /BrokenGlslMaterial cannot compile its GLSL/ );
    // 失敗したシェーダを毎フレーム作り直さない
    const broken_sources = stub.of( "shaderSource" ).filter( call => call.args[1].includes( "BROKEN_GLSL" ) );
    expect( broken_sources ).toHaveLength( 1 );

    broken.setMaterial( new AppPointCloudMaterial( viewer ) );
    draw( broken );
    expect( stub.of( "drawArrays" ) ).toHaveLength( 4 );
} );


test( "an application material that throws while drawing is logged once as callback_error and is not called again", () => {
    const { stub, viewer, logs, createPointCloud, draw } = createFailureScene();
    const material = new ThrowingMaterial( viewer );
    const spy = jest.spyOn( material, "updatePointCloudMaterial" );
    const throwing = createPointCloud( material );
    const good = createPointCloud( new AppPointCloudMaterial( viewer ) );

    for ( let frame = 0; frame < 3; ++frame ) {
        expect( () => { draw( throwing ); draw( good ); } ).not.toThrow();
    }

    expect( stub.of( "drawArrays" ) ).toHaveLength( 3 );
    expect( spy ).toHaveBeenCalledTimes( 1 );
    expect( logSummary( logs ) ).toEqual( [ [ "callback_error", "error", "point_cloud", "PointCloudMaterial" ] ] );
    expect( logs[0].message ).toMatch( /ThrowingMaterial threw an exception while drawing: app bug/ );
} );


test( "an on_attach callback that throws is logged as callback_error on the point cloud", async () => {
    const { viewer, logs, createPointCloud } = createFailureScene();
    const point_cloud = createPointCloud( new AppPointCloudMaterial( viewer ) );

    point_cloud.setMaterial( new PointCloudMaterial( viewer, { on_attach: () => { throw new Error( "attach bug" ); } } ) );
    await new Promise( resolve => setTimeout( resolve, 0 ) );

    expect( logSummary( logs ) ).toEqual( [ [ "callback_error", "warning", "point_cloud", "on_attach" ] ] );
    expect( logs[0].target ).toBe( point_cloud );
    expect( logs[0].message ).toMatch( /attach bug/ );
} );


test( "an empty point cloud parent can load without a GPU buffer and expose its child", async () => {
    const createBuffer = jest.fn( () => { throw new Error( "a zero-byte buffer cannot be allocated" ); } );
    const owner = {
        provider: {
            isReady: () => true,
            requestTile: async () => ({
                header: { childFlags: 0x80, indices: new Uint32Array( 8 ) },
                body: new Float32Array(),
            }),
            getInfo: () => ({ format: "raw" }),
            getMetadata: () => undefined,
        },
        glenv: { device: { createBuffer } },
        notifyEvent: () => {},
    };
    const box = PointCloud.Box.createRoot( owner );

    await box.load();

    expect( box.newChildAt( 0, 0, 0 ) ).toBeDefined();
    expect( createBuffer ).not.toHaveBeenCalled();
} );
