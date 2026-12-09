// PostProcessPipeline のパス構成をスタブ GL 上で検証する。
//
// 検証の主眼は「エンティティをトーンマップ後に描く」経路:
//   - LDR FBO は entity pass を渡したときだけ確保される (渡さなければトーンマップが
//     キャンバスへ直接出力し、固定費を払わない)
//   - トーンマップ → エンティティ → キャンバス転送 の順に走る
//   - LDR FBO は HDR FBO の深度レンダーバッファを共有する
//   - 深度の破棄宣言 (invalidateFramebuffer) は深度の最後の読み手より後に出る
//   - リサイズ・無効化で LDR FBO が解放され、次回に張り直される
import { createGLStub, StubTexture, StubRenderbuffer, StubFramebuffer } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub } from "./mocks/glenv-stub.js";

global.WebGLTexture      = StubTexture;
global.WebGLRenderbuffer = StubRenderbuffer;
global.WebGLFramebuffer  = StubFramebuffer;

import fs from "fs";
import path from "path";
import PostProcessPipeline from "../dist/es/PostProcessPipeline";
import PostProcessQuad from "../dist/es/PostProcessQuad";
import FrameBuffer from "../dist/es/FrameBuffer";
import PickTool from "../dist/es/PickTool";
import TextureFormat from "../dist/es/gpu/TextureFormat";
import { WebGPUDevice } from "../dist/es/gpu/webgpu/index";

const WIDTH = 8;
const HEIGHT = 4;


/**
 * 品質プリセットを省略したときは "low" にし、デバイスのアンチエイリアスの方式を "none" にする。
 * このファイルの多くのテストはトーンマップ後の LDR 経路そのものを見ており、
 * MSAA が入ると FBO の構成が変わって主題がぼやけるため。アンチエイリアスの
 * 違いは専用の describe で方式と品質プリセットを明示して確かめる。
 *
 * @param antialias - デバイスのアンチエイリアスの方式。省略すると、品質プリセットが medium か high なら "msaa"、それ以外は "none"
 */
function createPipeline( options, stub_options, antialias ) {
    const stub = createGLStub( stub_options );
    // GLEnv のうち Material が使うのは context と頂点属性の有効化のみ。
    const glenv = createGLEnvStub( stub );
    const wants_msaa = options?.quality_preset === "medium" || options?.quality_preset === "high";
    Object.defineProperty( glenv.device, "antialias", { value: antialias ?? ( wants_msaa ? "msaa" : "none" ) } );
    const pipeline = new PostProcessPipeline(
        glenv, WIDTH, HEIGHT, { quality_preset: "low", ...options } );
    return { stub, glenv, pipeline };
}


/**
 * WebGPU のバックエンドを名乗るパイプライン
 *
 * サンプル数の丸めだけを見るので、描画はしない (GL スタブのままで足りる)。
 */
function createWebGPUPipeline( options ) {
    const stub = createGLStub();
    const glenv = createGLEnvStub( stub, { backend: "webgpu" } );
    // 丸めはデバイスの能力なので、WebGPU の規則をスタブのデバイスへ被せる
    Object.defineProperty( glenv.device, "quantizeSampleCount",
                           { value: WebGPUDevice.prototype.quantizeSampleCount } );
    return new PostProcessPipeline(
        glenv, WIDTH, HEIGHT, { quality_preset: "low", ...options } );
}


/**
 * 1 フレーム分を回す。RenderStage が行うのと同じく HDR FBO をバインドしてから
 * endScene に入る (endScene 内の unbind が対応するため)。
 */
function renderFrame( pipeline, entity_pass ) {
    pipeline.beginScene();
    pipeline.hdr_frame_buffer.bind();
    pipeline.endScene( entity_pass );
}


/** 呼び出し記録を「フレームバッファのバインド」「描画」「印」の列に畳む */
function toEventSequence( stub ) {
    const events = [];
    let bound = "initial";
    for ( const call of stub.calls ) {
        if ( call.name === "bindFramebuffer" ) {
            // READ_FRAMEBUFFER / DRAW_FRAMEBUFFER への bind は blit 用で、
            // 描画先は変えない。
            if ( call.args[0] !== stub.gl.FRAMEBUFFER ) continue;
            bound = call.args[1] === null ? "canvas" : call.args[1];
        }
        else if ( call.name === "blitFramebuffer" ) {
            events.push( { type: "blit", mask: call.args[8] } );
        }
        else if ( call.name === "drawElements" ) {
            events.push( { type: "draw", target: bound } );
        }
        else if ( call.name === "markEntityPass" ) {
            events.push( { type: "entity", target: bound } );
        }
        else if ( call.name === "invalidateFramebuffer" ) {
            events.push( { type: "invalidate", target: bound, attachments: call.args[1] } );
        }
    }
    return events;
}


function createdFramebuffers( stub ) {
    return stub.of( "createFramebuffer" ).map( c => c.result );
}


/** エンティティ描画中にバインドされていたフレームバッファ = LDR FBO */
function ldrTargetOf( stub ) {
    const entity = toEventSequence( stub ).find( e => e.type === "entity" );
    return entity ? entity.target : undefined;
}


afterEach( () => {
    // FrameBuffer はバインド中フレームバッファをモジュール変数で持つため、
    // テスト間に持ち越さない (持ち越すと次の bind が "already bound" で落ちる)。
    const active = FrameBuffer.getActiveFrameBuffer();
    if ( active ) active.unbind();
} );


describe( "PostProcessPipeline: LDR FBO allocation conditions", () => {

    test( "a frame without an entity pass does not create the LDR FBO", () => {
        const { stub, pipeline } = createPipeline();
        renderFrame( pipeline );
        const before = createdFramebuffers( stub ).length;

        stub.clear();
        renderFrame( pipeline );

        expect( before ).toBeGreaterThan( 0 );              // HDR / bloom は確保済み
        expect( createdFramebuffers( stub ) ).toHaveLength( 0 );  // 追加確保なし
    } );


    test( "a frame with an entity pass allocates exactly one LDR FBO and reuses it", () => {
        const { stub, pipeline } = createPipeline();
        renderFrame( pipeline );  // HDR / bloom を確保させておく

        stub.clear();
        renderFrame( pipeline, () => {} );
        expect( createdFramebuffers( stub ) ).toHaveLength( 1 );

        // 2 フレーム目はサイズも深度も変わらないので使い回す
        stub.clear();
        renderFrame( pipeline, () => {} );
        expect( createdFramebuffers( stub ) ).toHaveLength( 0 );
    } );


    test( "the LDR FBO shares the HDR FBO depth-stencil renderbuffer", () => {
        const { stub, pipeline } = createPipeline();
        renderFrame( pipeline );
        const hdr_depth = pipeline.hdr_frame_buffer.depthAttachment().handle;
        expect( hdr_depth ).toBeInstanceOf( StubRenderbuffer );

        stub.clear();
        renderFrame( pipeline, () => {} );

        const attach = stub.of( "framebufferRenderbuffer" );
        expect( attach ).toHaveLength( 1 );
        expect( attach[0].args[3] ).toBe( hdr_depth );
        // ステンシルごと共有しないと、クランプ用ポリゴンのステンシルテストが
        // LDR パスで効かなくなる。
        expect( attach[0].args[1] ).toBe( stub.gl.DEPTH_STENCIL_ATTACHMENT );
    } );

} );


describe( "PostProcessPipeline: depth buffer format", () => {

    // 深度は 24bit + ステンシル 8bit。深度の精度は DEPTH_COMPONENT24 と同じで、
    //   - クランプ用ポリゴンのステンシルテストが働く
    //   - ground / structure FBO (DEPTH24_STENCIL8) への深度 blit で形式が一致する
    test( "the HDR FBO depth is DEPTH24_STENCIL8 attached to DEPTH_STENCIL_ATTACHMENT", () => {
        const { stub, pipeline } = createPipeline();
        renderFrame( pipeline );

        const storage = stub.of( "renderbufferStorage" )
            .filter( c => c.args[1] === stub.gl.DEPTH24_STENCIL8 );
        expect( storage ).toHaveLength( 1 );
        expect( storage ).not.toContainEqual(
            expect.objectContaining( { args: expect.arrayContaining( [ stub.gl.DEPTH_COMPONENT24 ] ) } ) );

        const attach = stub.of( "framebufferRenderbuffer" )
            .filter( c => c.args[3] === pipeline.hdr_frame_buffer.depthAttachment().handle );
        expect( attach ).toHaveLength( 1 );
        expect( attach[0].args[1] ).toBe( stub.gl.DEPTH_STENCIL_ATTACHMENT );
    } );


    // エンティティを描いたフレームは、LDR のカラーをキャンバスへの転送で読み終わる。次のフレームはトーンマップが全画面を上書きする
    test( "with an entity pass the LDR color is invalidated after the last draw to the canvas", () => {
        const { stub, pipeline } = createPipeline();
        renderFrame( pipeline );

        stub.clear();
        renderFrame( pipeline, () => { stub.gl.markEntityPass(); } );

        const events = toEventSequence( stub );
        const present = events.map( e => e.type === "draw" && e.target === "canvas" ).lastIndexOf( true );
        expect( present ).toBeGreaterThanOrEqual( 0 );
        const after = events.slice( present + 1 ).filter( e => e.type === "invalidate" );
        expect( after ).toHaveLength( 1 );
        expect( after[0].target ).toBe( ldrTargetOf( stub ) );
        expect( after[0].attachments ).toEqual( [ stub.gl.COLOR_ATTACHMENT0 ] );
    } );


    test( "the depth invalidation targets DEPTH_STENCIL_ATTACHMENT", () => {
        const { stub, pipeline } = createPipeline();
        renderFrame( pipeline );

        stub.clear();
        renderFrame( pipeline );

        const invalidated = stub.of( "invalidateFramebuffer" )
            .filter( c => c.args[1].includes( stub.gl.DEPTH_STENCIL_ATTACHMENT ) );
        expect( invalidated ).toHaveLength( 1 );
        // 深度のみを指した破棄宣言は残っていない (D24S8 では片側だけを捨てられない)
        expect( stub.of( "invalidateFramebuffer" )
            .some( c => c.args[1].includes( stub.gl.DEPTH_ATTACHMENT ) ) ).toBe( false );
    } );

} );


describe( "PostProcessPipeline: cancelled frames", () => {

    // RenderStage は rendering_cancel / globe 未 READY / 0 サイズ canvas のとき
    // HDR FBO を bind する前に return する。beginScene と endScene だけが走る形。
    test( "endScene does not throw when the HDR FBO was never bound", () => {
        const { pipeline } = createPipeline();
        pipeline.beginScene();

        expect( () => pipeline.endScene() ).not.toThrow();
        expect( FrameBuffer.getActiveFrameBuffer() ).toBeUndefined();
    } );


    test( "endScene still unbinds the HDR FBO after a bound frame", () => {
        const { pipeline } = createPipeline();
        renderFrame( pipeline );

        // 上のガードが「常に unbind しない」へ倒れていないことの対。
        expect( FrameBuffer.getActiveFrameBuffer() ).toBeUndefined();
    } );

} );


describe( "PostProcessPipeline: pass order", () => {

    test( "passes run in the order tonemap, entity, canvas copy", () => {
        const { stub, pipeline } = createPipeline();
        renderFrame( pipeline );

        stub.clear();
        renderFrame( pipeline, () => { stub.gl.markEntityPass(); } );

        const events = toEventSequence( stub );
        const ldr_fbo = createdFramebuffers( stub )[0];

        const entity_index = events.findIndex( e => e.type === "entity" );
        expect( entity_index ).toBeGreaterThanOrEqual( 0 );

        // エンティティの直前の描画 = トーンマップ。LDR FBO を対象にしている。
        const tonemap = [...events.slice( 0, entity_index )].reverse().find( e => e.type === "draw" );
        expect( tonemap.target ).toBe( ldr_fbo );

        // エンティティ描画中も LDR FBO がバインドされている。
        expect( events[entity_index].target ).toBe( ldr_fbo );

        // 最後の描画 = キャンバスへの転送。
        const last_draw = [...events].reverse().find( e => e.type === "draw" );
        expect( last_draw.target ).toBe( "canvas" );
        expect( events.indexOf( last_draw ) ).toBeGreaterThan( entity_index );
    } );


    test( "with an entity pass the depth invalidation comes after the entity draw", () => {
        const { stub, pipeline } = createPipeline();
        renderFrame( pipeline );

        stub.clear();
        renderFrame( pipeline, () => { stub.gl.markEntityPass(); } );

        const events = toEventSequence( stub );
        const depth_attachment = stub.gl.DEPTH_STENCIL_ATTACHMENT;
        const entity_index = events.findIndex( e => e.type === "entity" );
        const depth_invalidate_indices = events
            .map( ( e, i ) => ( e.type === "invalidate" && e.attachments.includes( depth_attachment ) ? i : -1 ) )
            .filter( i => i >= 0 );

        expect( depth_invalidate_indices ).toHaveLength( 1 );
        expect( depth_invalidate_indices[0] ).toBeGreaterThan( entity_index );
    } );


    test( "without an entity pass the tonemap draws directly to the canvas", () => {
        const { stub, pipeline } = createPipeline();
        renderFrame( pipeline );

        stub.clear();
        renderFrame( pipeline );

        const events = toEventSequence( stub );
        const last_draw = [...events].reverse().find( e => e.type === "draw" );
        expect( last_draw.target ).toBe( "canvas" );
        expect( events.some( e => e.type === "entity" ) ).toBe( false );
    } );

} );


describe( "PostProcessPipeline: LDR FBO resize handling", () => {

    test( "resize releases the LDR FBO and the next frame recreates it at the new size", () => {
        const { stub, pipeline } = createPipeline();
        renderFrame( pipeline );
        renderFrame( pipeline, () => { stub.gl.markEntityPass(); } );
        const first_ldr = ldrTargetOf( stub );
        expect( first_ldr ).toBeInstanceOf( StubFramebuffer );

        stub.clear();
        pipeline.resize( WIDTH * 2, HEIGHT * 2 );
        expect( stub.of( "deleteFramebuffer" ).map( c => c.args[0] ) ).toContain( first_ldr );

        stub.clear();
        renderFrame( pipeline, () => { stub.gl.markEntityPass(); } );
        expect( ldrTargetOf( stub ) ).not.toBe( first_ldr );

        // 表示色のテクスチャ (RGBA8 = LDR FBO と FXAA の入力) は新サイズで確保し直される
        const ldr_alloc = stub.of( "texStorage2D" ).filter( c => c.args[2] === stub.gl.RGBA8 );
        expect( ldr_alloc.length ).toBeGreaterThan( 0 );
        for ( const call of ldr_alloc ) {
            expect( call.args[3] ).toBe( WIDTH * 2 );
            expect( call.args[4] ).toBe( HEIGHT * 2 );
        }
    } );


    test( "resize to the same size does not recreate the LDR FBO", () => {
        const { stub, pipeline } = createPipeline();
        renderFrame( pipeline );
        renderFrame( pipeline, () => { stub.gl.markEntityPass(); } );
        const ldr = ldrTargetOf( stub );
        expect( ldr ).toBeInstanceOf( StubFramebuffer );

        stub.clear();
        pipeline.resize( WIDTH, HEIGHT );
        renderFrame( pipeline, () => { stub.gl.markEntityPass(); } );
        expect( createdFramebuffers( stub ) ).toHaveLength( 0 );
        expect( ldrTargetOf( stub ) ).toBe( ldr );
    } );


    test( "setEnabled(false) also releases the LDR FBO", () => {
        const { stub, pipeline } = createPipeline();
        renderFrame( pipeline );
        renderFrame( pipeline, () => { stub.gl.markEntityPass(); } );
        const ldr = ldrTargetOf( stub );
        expect( ldr ).toBeInstanceOf( StubFramebuffer );

        stub.clear();
        pipeline.setEnabled( false );
        expect( stub.of( "deleteFramebuffer" ).map( c => c.args[0] ) ).toContain( ldr );
    } );


    // 遅延エンティティが一時的に消えただけで作り直さないよう、猶予の間は持ち続ける。
    test( "releases the LDR FBO after a run of frames without an entity pass and keeps it during the grace period", () => {
        const { stub, pipeline } = createPipeline();
        const N = PostProcessPipeline.LDR_RELEASE_UNUSED_FRAMES;
        renderFrame( pipeline, () => { stub.gl.markEntityPass(); } );
        const ldr = ldrTargetOf( stub );
        expect( ldr ).toBeInstanceOf( StubFramebuffer );

        stub.clear();
        for ( let i = 0; i < N - 1; ++i ) renderFrame( pipeline );
        expect( stub.of( "deleteFramebuffer" ).map( c => c.args[0] ) ).not.toContain( ldr );

        // 猶予内に戻ったら同じ FBO を使い、数え直す
        renderFrame( pipeline, () => { stub.gl.markEntityPass(); } );
        expect( ldrTargetOf( stub ) ).toBe( ldr );
        for ( let i = 0; i < N - 1; ++i ) renderFrame( pipeline );
        expect( stub.of( "deleteFramebuffer" ).map( c => c.args[0] ) ).not.toContain( ldr );

        renderFrame( pipeline );
        expect( stub.of( "deleteFramebuffer" ).map( c => c.args[0] ) ).toContain( ldr );
    } );

} );


describe( "PostProcessPipeline: auto exposure FBOs", () => {

    test.each( [
        [ "setEnabled(false)",              p => p.setEnabled( false ) ],
        [ "setAutoExposureEnabled(false)",  p => p.setAutoExposureEnabled( false ) ],
    ] )( "%s releases the auto exposure FBOs and re-enabling recreates them", ( _label, disable ) => {
        const { stub, pipeline } = createPipeline();
        pipeline.setAutoExposureEnabled( true );
        renderFrame( pipeline );
        expect( pipeline._ae_fbos ).toBeDefined();

        stub.clear();
        disable( pipeline );
        expect( pipeline._ae_fbos ).toBeUndefined();
        expect( pipeline._ae_adapt_fbos ).toBeUndefined();
        expect( stub.of( "deleteFramebuffer" ).length ).toBeGreaterThanOrEqual( 6 );

        pipeline.setEnabled( true );
        pipeline.setAutoExposureEnabled( true );
        stub.clear();
        renderFrame( pipeline );
        expect( pipeline._ae_fbos ).toBeDefined();
        // 縮小の 4 段 (64/16/4/1) と平滑の 2 枚を GL で作り直す。
        expect( stub.of( "createFramebuffer" ).length ).toBeGreaterThanOrEqual( 6 );
    } );

    test( "restarts adaptation after setEnabled(false) instead of adapting from the last time", () => {
        const { pipeline } = createPipeline();
        pipeline.setAutoExposureEnabled( true );
        renderFrame( pipeline );
        expect( pipeline._ae_last_ms ).not.toBeNull();
        pipeline.setEnabled( false );
        expect( pipeline._ae_last_ms ).toBeNull();
    } );

} );


// --- アンチエイリアス ---------------------------------------------------------
//
// 品質プリセットが決めるのは bloom / shafts だけでなく AA の種類でもある。
// high・medium = MSAA (使えない環境では FXAA) / low・minimal = なし。
// bloom は経路の確認を邪魔するので、以下では bloom_intensity: 0 で落とす。

const NO_BLOOM = { bloom_intensity: 0.0 };

/** 描画イベントだけを取り出す */
function drawsOf( stub ) {
    return toEventSequence( stub ).filter( e => e.type === "draw" );
}


/**
 * blitFramebuffer 実行時点の READ / DRAW のバインドを再生する。
 * gl.FRAMEBUFFER への bind は READ と DRAW の両方を書き換える。
 */
function blitBindings( stub ) {
    const gl = stub.gl;
    let read = null, draw = null;
    const out = [];
    for ( const call of stub.calls ) {
        if ( call.name === "bindFramebuffer" ) {
            const [ target, fb ] = call.args;
            if ( target === gl.FRAMEBUFFER ) { read = fb; draw = fb; }
            else if ( target === gl.READ_FRAMEBUFFER ) read = fb;
            else if ( target === gl.DRAW_FRAMEBUFFER ) draw = fb;
        }
        else if ( call.name === "blitFramebuffer" ) {
            out.push( { read, draw, mask: call.args[8] } );
        }
    }
    return out;
}


describe( "PostProcessPipeline: quality preset to AA mapping", () => {

    // 方式が MSAA なら、品質プリセットはサンプル数だけを決める。指定しない low と minimal は 2
    test.each( [
        [ "minimal", 2 ],
        [ "low",     2 ],
        [ "medium",  2 ],
        [ "high",    4 ],
    ] )( "with the msaa method, quality_preset %s uses MSAA with %i samples", ( quality_preset, samples ) => {
        const { pipeline } = createPipeline( { quality_preset }, undefined, "msaa" );
        expect( pipeline.antialias_mode ).toBe( "msaa" );
        expect( pipeline.antialias_samples ).toBe( samples );
    } );


    // FXAA はキャンバスへ写すときにデバイスが掛けるので、ここでは掛けない。マルチサンプルに対応しなくても通知しない
    test.each( [
        [ "fxaa", "minimal" ], [ "fxaa", "low" ], [ "fxaa", "medium" ], [ "fxaa", "high" ],
        [ "none", "minimal" ], [ "none", "low" ], [ "none", "medium" ], [ "none", "high" ],
    ] )( "with the %s method, quality_preset %s adds no antialiasing and reports nothing", ( antialias, quality_preset ) => {
        const reported = [];
        const { pipeline } = createPipeline( { quality_preset, log: error => { reported.push( error ); } }, { fp16_samples: 0 }, antialias );
        expect( pipeline.antialias_mode ).toBe( "none" );
        expect( pipeline.antialias_samples ).toBe( 0 );
        expect( reported ).toEqual( [] );
    } );


    test( "sample count is min(preset request, MAX_SAMPLES, RGBA16F supported samples)", () => {
        const high = { quality_preset: "high" };
        const medium = { quality_preset: "medium" };
        expect( createPipeline( high, { max_samples: 8 } ).pipeline.antialias_samples ).toBe( 4 );
        expect( createPipeline( high, { max_samples: 2 } ).pipeline.antialias_samples ).toBe( 2 );
        expect( createPipeline( high, { max_samples: 8, fp16_samples: 2 } ).pipeline.antialias_samples ).toBe( 2 );
        // medium は実行環境に余裕があっても 2 を超えない
        expect( createPipeline( medium, { max_samples: 8 } ).pipeline.antialias_samples ).toBe( 2 );
        expect( createPipeline( medium, { max_samples: 8, fp16_samples: 4 } ).pipeline.antialias_samples ).toBe( 2 );
    } );


    // FXAA への縮退は medium / high に共通。
    test.each( [ "medium", "high" ] )(
        "%s falls back to FXAA and reports it once when RGBA16F multisampling is unsupported", quality_preset => {
        const reported = [];
        const { pipeline } = createPipeline( { quality_preset, log: error => { reported.push( error.toLogItem( "rendering" ) ); } },
                                             { fp16_samples: 0 } );
        expect( pipeline.antialias_mode ).toBe( "fxaa" );
        expect( pipeline.antialias_samples ).toBe( 0 );
        expect( pipeline.antialias_mode ).toBe( "fxaa" );   // 何度読んでも通知は増えない
        expect( reported.map( info => [ info.code, info.feature, info.target, info.level, info.source ] ) ).toEqual( [
            [ "missing_capability", "MSAA", undefined, "warning", "rendering" ],
        ] );
        expect( reported[0].message ).toMatch( /multisample/ );
    } );


    test( "low and minimal stay without AA and do not report when multisampling is unsupported", () => {
        const reported = [];
        for ( const quality_preset of [ "low", "minimal" ] ) {
            const { pipeline } = createPipeline( { quality_preset, log: error => { reported.push( error ); } },
                                                 { fp16_samples: 0 } );
            expect( pipeline.antialias_mode ).toBe( "none" );
        }
        expect( reported ).toEqual( [] );
    } );

} );


describe( "PostProcessPipeline: no AA (low / minimal)", () => {

    test( "the tonemap draws directly to the canvas with no AA pass added", () => {
        const { stub, pipeline } = createPipeline( { ...NO_BLOOM, quality_preset: "low" } );
        renderFrame( pipeline );

        stub.clear();
        renderFrame( pipeline );

        const draws = drawsOf( stub );
        expect( draws ).toHaveLength( 1 );
        expect( draws[0].target ).toBe( "canvas" );
        expect( toEventSequence( stub ).some( e => e.type === "blit" ) ).toBe( false );
    } );


    test( "the scene FBO is not multisampled", () => {
        const { stub, pipeline } = createPipeline( { quality_preset: "low" } );
        renderFrame( pipeline );
        expect( stub.of( "renderbufferStorageMultisample" ) ).toHaveLength( 0 );
        expect( pipeline.hdr_frame_buffer.samples ).toBe( 0 );
    } );

} );


// FXAA へ縮退した環境 (RGBA16F のマルチサンプル非対応) の経路。
describe( "PostProcessPipeline: FXAA (fallback when multisampling is unsupported)", () => {

    const NO_MULTISAMPLE = { fp16_samples: 0 };

    beforeEach( () => { jest.spyOn( console, "warn" ).mockImplementation( () => {} ); } );
    afterEach( () => { jest.restoreAllMocks(); } );

    test( "the tonemap renders to an intermediate FBO and FXAA draws to the canvas", () => {
        const { stub, pipeline } = createPipeline( { ...NO_BLOOM, quality_preset: "medium" }, NO_MULTISAMPLE );
        renderFrame( pipeline );
        expect( pipeline.antialias_mode ).toBe( "fxaa" );

        stub.clear();
        renderFrame( pipeline );

        const draws = drawsOf( stub );
        expect( draws ).toHaveLength( 2 );
        expect( draws[0].target ).not.toBe( "canvas" );   // トーンマップ → FXAA 入力
        expect( draws[1].target ).toBe( "canvas" );       // FXAA → キャンバス
        // MSAA ではないので解決の blit は出ない
        expect( toEventSequence( stub ).some( e => e.type === "blit" ) ).toBe( false );
    } );


    test( "FXAA runs before the entity draw and outputs to the entity LDR FBO", () => {
        const { stub, pipeline } = createPipeline( { ...NO_BLOOM, quality_preset: "medium" }, NO_MULTISAMPLE );
        renderFrame( pipeline );

        stub.clear();
        renderFrame( pipeline, () => { stub.gl.markEntityPass(); } );

        const events = toEventSequence( stub );
        const entity_index = events.findIndex( e => e.type === "entity" );
        const draw_indices = events
            .map( ( e, i ) => ( e.type === "draw" ? i : -1 ) ).filter( i => i >= 0 );

        // トーンマップ・FXAA の 2 描画がエンティティより前、転送が後
        expect( draw_indices.filter( i => i < entity_index ) ).toHaveLength( 2 );
        // FXAA の出力先はエンティティを描く LDR FBO
        expect( events[draw_indices[1]].target ).toBe( events[entity_index].target );
        expect( draw_indices[draw_indices.length - 1] ).toBeGreaterThan( entity_index );
    } );

} );


describe( "PostProcessPipeline: MSAA (medium / high)", () => {

    const HIGH = { ...NO_BLOOM, quality_preset: "high" };
    const MEDIUM = { ...NO_BLOOM, quality_preset: "medium" };

    test( "the scene FBO uses multisampled renderbuffers for both color and depth", () => {
        const { stub, pipeline } = createPipeline( HIGH );
        renderFrame( pipeline );

        expect( pipeline.hdr_frame_buffer.samples ).toBe( 4 );
        const ms = stub.of( "renderbufferStorageMultisample" );
        const formats = ms.map( c => c.args[2] );
        expect( formats ).toContain( stub.gl.RGBA16F );
        expect( formats ).toContain( stub.gl.DEPTH24_STENCIL8 );
        for ( const call of ms ) expect( call.args[1] ).toBe( 4 );
        // マルチサンプルテクスチャは存在しないので、色はテクスチャで確保しない
        expect( stub.of( "renderbufferStorage" ) ).toHaveLength( 0 );
    } );


    test( "color is resolved to single-sample before post-processing reads it", () => {
        const { stub, pipeline } = createPipeline( HIGH );
        renderFrame( pipeline );

        stub.clear();
        renderFrame( pipeline );

        const events = toEventSequence( stub );
        const blit_index = events.findIndex( e => e.type === "blit" );
        const first_draw = events.findIndex( e => e.type === "draw" );
        expect( blit_index ).toBeGreaterThanOrEqual( 0 );
        expect( events[blit_index].mask ).toBe( stub.gl.COLOR_BUFFER_BIT );
        expect( blit_index ).toBeLessThan( first_draw );
    } );


    // FrameBuffer の遅延生成は gl.FRAMEBUFFER を bind する = READ と DRAW を
    // 両方書き換える。bind の途中でハンドルを初めて取り出すと、解決の読み出し元が
    // 既定フレームバッファ (MSAA のキャンバス) に戻り blit が
    // INVALID_OPERATION になり、1 フレーム目だけ絵が壊れる。
    test( "the resolve blit uses the correct READ / DRAW bindings from the first frame", () => {
        const { stub, glenv, pipeline } = createPipeline( HIGH );
        // 1 フレーム目。_hdr_fbo はこのフレームの解決で初めて実体化する。
        renderFrame( pipeline );

        const scene_fb = glenv.webgl2_device.framebufferFor( pipeline.hdr_frame_buffer.targets );
        const blits = blitBindings( stub );
        expect( blits ).toHaveLength( 1 );
        expect( blits[0].read ).toBe( scene_fb );
        expect( blits[0].draw ).not.toBeNull();
        expect( blits[0].draw ).not.toBe( scene_fb );
    } );


    test( "entities draw into a multisampled LDR FBO that is resolved before the canvas copy", () => {
        const { stub, pipeline } = createPipeline( HIGH );
        renderFrame( pipeline );

        stub.clear();
        renderFrame( pipeline, () => { stub.gl.markEntityPass(); } );

        const events = toEventSequence( stub );
        const entity_index = events.findIndex( e => e.type === "entity" );
        const blits = events.map( ( e, i ) => ( e.type === "blit" ? i : -1 ) ).filter( i => i >= 0 );
        const last_draw = events.length - 1 - [...events].reverse().findIndex( e => e.type === "draw" );

        // シーンの解決 (エンティティより前) と LDR の解決 (エンティティより後)
        expect( blits ).toHaveLength( 2 );
        expect( blits[0] ).toBeLessThan( entity_index );
        expect( blits[1] ).toBeGreaterThan( entity_index );
        expect( blits[1] ).toBeLessThan( last_draw );
        expect( events[last_draw].target ).toBe( "canvas" );

        // エンティティの描画先はマルチサンプルの LDR。色は RGBA8 で確保される。
        const ms_ldr = stub.of( "renderbufferStorageMultisample" )
            .filter( c => c.args[2] === stub.gl.RGBA8 );
        expect( ms_ldr ).toHaveLength( 1 );
        expect( ms_ldr[0].args[1] ).toBe( 4 );
    } );


    test( "medium also uses MSAA with 2 samples", () => {
        const { stub, pipeline } = createPipeline( MEDIUM );
        renderFrame( pipeline );

        expect( pipeline.antialias_mode ).toBe( "msaa" );
        expect( pipeline.hdr_frame_buffer.samples ).toBe( 2 );
        const ms = stub.of( "renderbufferStorageMultisample" );
        expect( ms.length ).toBeGreaterThan( 0 );
        for ( const call of ms ) expect( call.args[1] ).toBe( 2 );
        // MSAA なので FXAA のパスは無く、解決の blit が出る
        expect( drawsOf( stub ) ).toHaveLength( 1 );
        expect( toEventSequence( stub ).some( e => e.type === "blit" ) ).toBe( true );
    } );


    // WebGPU が保証するサンプル数は 1 と 4 だけ。medium の 2 は切り捨てて MSAA を捨てず、4 へ切り上げる
    test( "WebGPU rounds the medium preset's 2 samples up to 4", () => {
        const pipeline = createWebGPUPipeline( MEDIUM );
        expect( pipeline.antialias_mode ).toBe( "msaa" );
        expect( pipeline.antialias_samples ).toBe( 4 );
    } );


    test( "WebGPU keeps 4 samples for the high preset", () => {
        const pipeline = createWebGPUPipeline( HIGH );
        expect( pipeline.antialias_mode ).toBe( "msaa" );
        expect( pipeline.antialias_samples ).toBe( 4 );
    } );


    test( "WebGL2 keeps 2 samples for the medium preset", () => {
        const { pipeline } = createPipeline( MEDIUM );
        expect( pipeline.antialias_mode ).toBe( "msaa" );
        expect( pipeline.antialias_samples ).toBe( 2 );
    } );


    // 方式は品質プリセットで変わらない。low はサンプル数を指定しないので 2 になる
    test( "switching the quality preset from high to low keeps MSAA and rebuilds the scene FBO with 2 samples", () => {
        const { pipeline } = createPipeline( HIGH );
        renderFrame( pipeline );
        const scene4 = pipeline.hdr_frame_buffer;
        expect( scene4.samples ).toBe( 4 );

        pipeline.setQualityPreset( "low" );
        renderFrame( pipeline );

        expect( pipeline.antialias_mode ).toBe( "msaa" );
        expect( pipeline.hdr_frame_buffer ).not.toBe( scene4 );
        expect( pipeline.hdr_frame_buffer.samples ).toBe( 2 );
    } );


    // AA の種類は同じ msaa のままサンプル数だけが変わる。FBO を張り直さないと
    // high の 4 サンプルのまま medium を描いてしまう。
    test( "switching from high to medium rebuilds the scene FBO even though only the sample count changes", () => {
        const { stub, pipeline } = createPipeline( HIGH );
        renderFrame( pipeline );
        const scene4 = pipeline.hdr_frame_buffer;
        expect( scene4.samples ).toBe( 4 );

        stub.clear();
        pipeline.setQualityPreset( "medium" );
        renderFrame( pipeline );

        expect( pipeline.antialias_mode ).toBe( "msaa" );
        expect( pipeline.hdr_frame_buffer ).not.toBe( scene4 );
        expect( pipeline.hdr_frame_buffer.samples ).toBe( 2 );
        for ( const call of stub.of( "renderbufferStorageMultisample" ) ) {
            expect( call.args[1] ).toBe( 2 );
        }
    } );

} );


// --- bloom / sun shafts 中間 FBO の遅延確保 -------------------------
//
// bloom_extract / bloom_blur / sun_shafts (半解像度 RGBA16F ×3) は、対応する
// 機能が実際に有効なとき (品質プリセット × bloom_intensity / sun_shafts_enabled)
// だけ確保し、無効化されたら解放する。scene/hdr FBO のように aa_mode の変化を
// 経由せず、機能の ON/OFF だけで確保/解放が追随することが眼目。

const HALF_W = WIDTH / 2;
const HALF_H = HEIGHT / 2;

/**
 * ガウス方式の bloom で作る。この節は抽出 + 水平ぼかしの半解像度 2 枚という構成を
 * 見ているので、既定 (compact) に頼らずガウスを明示する。
 */
function createGaussianBloomPipeline( options, stub_options ) {
    const r = createPipeline( options, stub_options );
    r.pipeline.setBloomMode( "compact" );
    return r;
}

/** このタイミングで新規に確保された半解像度 RGBA16F テクスチャの数。 */
function newHalfResBloomTextures( stub ) {
    return stub.of( "texStorage2D" )
        .filter( c => c.args[2] === stub.gl.RGBA16F && c.args[3] === HALF_W && c.args[4] === HALF_H )
        .length;
}


describe( "PostProcessPipeline: intermediate FBO allocation rules", () => {

    test.each( [
        // [ label, options, sun_visible, 実際に確保される半解像度 RGBA16F 枚数 ]
        [ "low: quality disables both bloom and shafts",
            { quality_preset: "low" }, false, 0 ],
        [ "low: quality wins even with shafts enabled",
            { quality_preset: "low", sun_shafts_enabled: true }, true, 0 ],
        [ "medium default (shafts off): only the 2 bloom textures (extract+blur)",
            { quality_preset: "medium" }, false, 2 ],
        [ "medium: bloom_intensity 0 allocates none",
            { quality_preset: "medium", bloom_intensity: 0.0 }, false, 0 ],
        [ "medium: shafts enabled allocates 3 (extract+blur+shafts)",
            { quality_preset: "medium", sun_shafts_enabled: true }, true, 3 ],
        [ "medium: bloom 0 with shafts only allocates 2 (extract+shafts)",
            { quality_preset: "medium", bloom_intensity: 0.0, sun_shafts_enabled: true }, true, 2 ],
        [ "medium: shafts enabled but sun invisible allocates none (bloom also disabled)",
            { quality_preset: "medium", bloom_intensity: 0.0, sun_shafts_enabled: true }, false, 0 ],
        [ "high: allocates the same as medium",
            { quality_preset: "high" }, false, 2 ],
    ] )( "%s", ( _label, options, sun_visible, expected ) => {
        const { stub, pipeline } = createGaussianBloomPipeline( options );
        pipeline.setSunScreenPosition( 0.5, 0.5, sun_visible );
        renderFrame( pipeline );
        expect( newHalfResBloomTextures( stub ) ).toBe( expected );
    } );

} );


describe( "PostProcessPipeline: bloom/shafts reallocation on ON-OFF-ON", () => {

    test( "disabling sun shafts releases only the shafts FBO and re-enabling recreates it", () => {
        const { stub, pipeline } = createGaussianBloomPipeline( { quality_preset: "medium", sun_shafts_enabled: true } );
        pipeline.setSunScreenPosition( 0.5, 0.5, true );

        // ON: shafts 込みで 3 枚確保・初期化
        renderFrame( pipeline );
        expect( newHalfResBloomTextures( stub ) ).toBe( 3 );

        // OFF: shafts 用だけ解放。bloom (extract/blur) は使用中なので保持する。
        stub.clear();
        pipeline.setSunShaftsEnabled( false );
        renderFrame( pipeline );
        expect( stub.of( "deleteFramebuffer" ) ).toHaveLength( 1 );
        expect( stub.of( "deleteTexture" ) ).toHaveLength( 1 );
        expect( stub.of( "createFramebuffer" ) ).toHaveLength( 0 );  // bloom は使い回すので再確保なし

        // ON: 解放した shafts 用だけを新規に張り直す
        stub.clear();
        pipeline.setSunShaftsEnabled( true );
        renderFrame( pipeline );
        expect( newHalfResBloomTextures( stub ) ).toBe( 1 );
        expect( stub.of( "createFramebuffer" ) ).toHaveLength( 1 );
    } );


    test( "toggling bloom_intensity to 0 and back releases and reallocates the 2 bloom FBOs", () => {
        const { stub, pipeline } = createGaussianBloomPipeline( { quality_preset: "medium" } );  // bloom_intensity 既定 0.02

        renderFrame( pipeline );
        expect( newHalfResBloomTextures( stub ) ).toBe( 2 );

        stub.clear();
        pipeline.setBloomIntensity( 0.0 );
        renderFrame( pipeline );
        expect( stub.of( "deleteFramebuffer" ) ).toHaveLength( 2 );
        expect( stub.of( "deleteTexture" ) ).toHaveLength( 2 );

        stub.clear();
        pipeline.setBloomIntensity( 0.5 );
        renderFrame( pipeline );
        expect( newHalfResBloomTextures( stub ) ).toBe( 2 );
    } );


    test( "resize while shafts are off does not throw and the active bloom FBOs follow the new size", () => {
        const { stub, pipeline } = createGaussianBloomPipeline( { quality_preset: "medium", sun_shafts_enabled: true } );
        pipeline.setSunScreenPosition( 0.5, 0.5, true );
        renderFrame( pipeline );

        pipeline.setSunShaftsEnabled( false );
        renderFrame( pipeline );  // shafts 用 FBO は null に戻っている

        // shafts 用が null の状態で resize が非 null アサーションのままだと例外になる。
        expect( () => pipeline.resize( WIDTH * 2, HEIGHT * 2 ) ).not.toThrow();

        stub.clear();
        renderFrame( pipeline );
        const bloom_texs = stub.of( "texStorage2D" )
            .filter( c => c.args[2] === stub.gl.RGBA16F && c.args[3] === WIDTH && c.args[4] === HEIGHT );
        // 新しい半解像度 (WIDTH*2/2, HEIGHT*2/2) = (WIDTH, HEIGHT) で extract/blur を確保し直す
        expect( bloom_texs ).toHaveLength( 2 );
    } );


    test( "re-enabling shafts after a resize while off recreates the shafts FBO at the new size", () => {
        const { stub, pipeline } = createGaussianBloomPipeline( { quality_preset: "medium", sun_shafts_enabled: true } );
        pipeline.setSunScreenPosition( 0.5, 0.5, true );
        renderFrame( pipeline );

        pipeline.setSunShaftsEnabled( false );
        renderFrame( pipeline );

        pipeline.resize( WIDTH * 2, HEIGHT * 2 );
        renderFrame( pipeline );  // bloom (extract/blur) を新サイズで落ち着かせておく

        stub.clear();
        pipeline.setSunShaftsEnabled( true );
        renderFrame( pipeline );

        // 新しい半解像度 (WIDTH*2/2, HEIGHT*2/2) = (WIDTH, HEIGHT) で 1 枚だけ新規確保
        const shafts_texs = stub.of( "texStorage2D" )
            .filter( c => c.args[2] === stub.gl.RGBA16F && c.args[3] === WIDTH && c.args[4] === HEIGHT );
        expect( shafts_texs ).toHaveLength( 1 );
    } );

} );

describe( "PostProcessPipeline: mip-chain bloom (wide)", () => {

    // 8x4 の画面では 2 段目で 1x1 に届き、段数の上限が効かない。上限を踏む大きさで別に作る。
    const createLargePipeline = () => {
        const stub = createGLStub();
        const glenv = createGLEnvStub( stub );
        const pipeline = new PostProcessPipeline( glenv, 512, 256, { quality_preset: "medium" } );
        return { stub, pipeline };
    };

    /** 半解像度 (half_w) より小さい RGBA16F テクスチャの寸法の列。 */
    const mipSizes = ( stub, half_w = HALF_W ) => stub.of( "texStorage2D" )
        .filter( c => c.args[2] === stub.gl.RGBA16F && c.args[3] < half_w )
        .map( c => [ c.args[3], c.args[4] ] );

    // 段ごとに描画パスの固定費があるので、既定でここを踏まないことを段の FBO を
    // 確保しないことで見る。
    test( "the default compact bloom does not allocate lower mip levels", () => {
        const { stub, pipeline } = createPipeline( { quality_preset: "medium" } );
        expect( pipeline.bloom_mode ).toBe( "compact" );
        renderFrame( pipeline );
        expect( mipSizes( stub ) ).toEqual( [] );
        // 抽出と水平ぼかしの 2 枚
        expect( newHalfResBloomTextures( stub ) ).toBe( 2 );
    } );

    test( "switching to wide allocates halving mip levels and releases the compact blur FBO", () => {
        const { stub, pipeline } = createPipeline( { quality_preset: "medium" } );
        renderFrame( pipeline );

        stub.clear();
        pipeline.setBloomMode( "wide" );
        renderFrame( pipeline );
        // 半解像度 4x2 から 1/2 ずつ、1x1 で打ち切る。
        expect( mipSizes( stub ) ).toEqual( [ [ 2, 1 ], [ 1, 1 ] ] );
        expect( stub.of( "deleteFramebuffer" ) ).toHaveLength( 1 );
    } );

    test( "wide bloom caps the lower mip levels at 5 below half resolution", () => {
        const { stub, pipeline } = createLargePipeline();
        pipeline.setBloomMode( "wide" );
        renderFrame( pipeline );
        // 半解像度 256x128 を 1 段目として全 6 段。
        expect( mipSizes( stub, 256 ) ).toEqual( [ [ 128, 64 ], [ 64, 32 ], [ 32, 16 ], [ 16, 8 ], [ 8, 4 ] ] );
    } );

    test( "switching back to compact releases the mip levels and reallocates the horizontal blur FBO", () => {
        const { stub, pipeline } = createPipeline( { quality_preset: "medium" } );
        pipeline.setBloomMode( "wide" );
        renderFrame( pipeline );

        stub.clear();
        pipeline.setBloomMode( "compact" );
        renderFrame( pipeline );
        expect( stub.of( "deleteFramebuffer" ) ).toHaveLength( 2 );
        expect( newHalfResBloomTextures( stub ) ).toBe( 1 );
    } );

    // 描くプログラムはパイプラインが持つので、マテリアルのプログラムではなく、フラグメントステージの
    // ソースで参照する。下りと上りを表す式はそれぞれのシェーダにしか無い。
    const programsLinkedWith = ( stub, marker ) => {
        const shaders = new Set( stub.of( "shaderSource" )
            .filter( c => c.args[1].includes( marker ) ).map( c => c.args[0] ) );
        return new Set( stub.of( "attachShader" )
            .filter( c => shaders.has( c.args[1] ) ).map( c => c.args[0] ) );
    };

    test( "upsample passes use additive blending while downsample and later passes do not blend", () => {
        const { stub, pipeline } = createLargePipeline();
        pipeline.setBloomMode( "wide" );
        renderFrame( pipeline );
        const up   = programsLinkedWith( stub, "s * ( 1.0 / 16.0 )" );
        const down = programsLinkedWith( stub, "( a + c + g + i ) * 0.03125" );
        // 呼び出しの列を順に追い、描画ごとにそのときのブレンドの状態を記録する。
        // レンダーステートのトラッカーはブレンド係数を blendFuncSeparate で出す (色の 2 つを見る)。
        let program = null, blend = false, func = null;
        const draws = [];
        for ( const c of stub.calls ) {
            if ( c.name === "useProgram" ) program = c.args[0];
            else if ( c.name === "enable"  && c.args[0] === stub.gl.BLEND ) blend = true;
            else if ( c.name === "disable" && c.args[0] === stub.gl.BLEND ) blend = false;
            else if ( c.name === "blendFunc" || c.name === "blendFuncSeparate" ) func = [ c.args[0], c.args[1] ];
            else if ( c.name === "drawElements" ) draws.push( { program, blend, func } );
        }
        const ups   = draws.filter( d => up.has( d.program ) );
        const downs = draws.filter( d => down.has( d.program ) );
        // 6 段の連鎖を下りで 5 回、上りで 5 回たどる。
        expect( downs ).toHaveLength( 5 );
        expect( ups ).toHaveLength( 5 );
        for ( const d of downs ) expect( d.blend ).toBe( false );
        for ( const d of ups )   expect( [ d.blend, d.func ] ).toEqual( [ true, [ stub.gl.ONE, stub.gl.ONE ] ] );
        const after_up = draws.slice( draws.lastIndexOf( ups[ups.length - 1] ) + 1 );
        expect( after_up.length ).toBeGreaterThan( 0 );
        for ( const d of after_up ) expect( d.blend ).toBe( false );
    } );

} );

describe( "PostProcessPipeline: FBO reuse across quality preset switches", () => {

    /** RGBA16F をフル解像度で確保した回数 = HDR / シーン FBO の新規確保数 */
    function fullResHdrTextures( stub ) {
        return stub.of( "texStorage2D" )
            .filter( c => c.args[2] === stub.gl.RGBA16F && c.args[3] === WIDTH && c.args[4] === HEIGHT );
    }

    function fullResHdrRenderbuffers( stub ) {
        return stub.of( "renderbufferStorageMultisample" )
            .filter( c => c.args[2] === stub.gl.RGBA16F && c.args[3] === WIDTH && c.args[4] === HEIGHT );
    }


    test( "medium to high rebuilds only the multisampled scene FBO", () => {
        const { stub, pipeline } = createPipeline( { quality_preset: "medium", bloom_intensity: 0.5 } );
        renderFrame( pipeline );

        stub.clear();
        pipeline.setQualityPreset( "high" );
        renderFrame( pipeline );

        // 解決先の HDR FBO は単一サンプル・深度なしで MSAA のサンプル数に依存しない。
        // サイズも変わっていないので確保し直さない。
        expect( fullResHdrTextures( stub ) ).toHaveLength( 0 );
        // シーン側はサンプル数が 2 → 4 に変わるので張り直す (これは避けられない)。
        const ms = fullResHdrRenderbuffers( stub );
        expect( ms ).toHaveLength( 1 );
        expect( ms[0].args[1] ).toBe( 4 );
        // bloom の半解像度 FBO は AA 非依存。どちらのプリセットでも使うので維持する。
        const half_w = WIDTH / 2, half_h = HEIGHT / 2;
        const bloom_texs = stub.of( "texStorage2D" )
            .filter( c => c.args[2] === stub.gl.RGBA16F && c.args[3] === half_w && c.args[4] === half_h );
        expect( bloom_texs ).toHaveLength( 0 );
    } );


    test( "high to medium also keeps the HDR FBO", () => {
        const { stub, pipeline } = createPipeline( { quality_preset: "high" } );
        renderFrame( pipeline );

        stub.clear();
        pipeline.setQualityPreset( "medium" );
        renderFrame( pipeline );

        expect( fullResHdrTextures( stub ) ).toHaveLength( 0 );
        expect( fullResHdrRenderbuffers( stub )[0].args[1] ).toBe( 2 );
    } );


    test( "high to low rebuilds the scene FBO because the sample count changes", () => {
        const { pipeline } = createPipeline( { quality_preset: "high" } );
        renderFrame( pipeline );
        const scene4 = pipeline.hdr_frame_buffer;

        pipeline.setQualityPreset( "low" );
        renderFrame( pipeline );

        // 方式は MSAA のままで、サンプル数が 4 から 2 に変わる。シーンの FBO は使い回せない
        expect( pipeline.hdr_frame_buffer ).not.toBe( scene4 );
        expect( pipeline.hdr_frame_buffer.samples ).toBe( 2 );
    } );

} );


describe( "PostProcessPipeline: sun shafts weight clamping (07-5a)", () => {

    test( "the default sun shafts weight is 0.78", () => {
        const { pipeline } = createPipeline();
        expect( pipeline.sun_shafts_weight ).toBeCloseTo( 0.78 );
    } );


    test( "a negative sun shafts weight is clamped to 0", () => {
        const { pipeline } = createPipeline();
        pipeline.setSunShaftsWeight( -1.0 );
        expect( pipeline.sun_shafts_weight ).toBe( 0.0 );
    } );

} );


describe( "PostProcessPipeline: combining scene exposure and tonemap exposure", () => {

    test( "scene exposure and effective exposure default to the reference value", () => {
        const { pipeline } = createPipeline();
        expect( pipeline.scene_exposure ).toBeCloseTo( 10.0 );
        expect( pipeline.effective_exposure ).toBeCloseTo( 10.0 );
    } );


    test( "effective exposure is the product of user exposure and scene exposure", () => {
        const { pipeline } = createPipeline( { exposure: 1.5 } );
        pipeline.setSceneExposure( 14.0 );
        expect( pipeline.effective_exposure ).toBeCloseTo( 21.0 );
    } );


    test( "scene exposure below 0.01 is clamped", () => {
        const { pipeline } = createPipeline();
        pipeline.setSceneExposure( 0.0 );
        expect( pipeline.scene_exposure ).toBeCloseTo( 0.01 );
    } );

} );


describe( "PostProcessPipeline: sun shafts gain", () => {

    // 蓄積は base(1) + Σ weight·decay^i。fp16 に収めるためこの値で割って保存し、
    // 合成時に掛け戻す。
    test( "sun_shafts_gain with the default weight / decay is 1 + w(1-d^32)/(1-d)", () => {
        const { pipeline } = createPipeline();
        const w = 0.78, d = 0.71, n = 32;
        expect( pipeline.sun_shafts_gain )
            .toBeCloseTo( 1.0 + w * ( 1.0 - Math.pow( d, n ) ) / ( 1.0 - d ), 5 );
    } );


    test( "sun_shafts_gain is 1 when weight is 0", () => {
        const { pipeline } = createPipeline( { sun_shafts_weight: 0.0 } );
        expect( pipeline.sun_shafts_gain ).toBeCloseTo( 1.0 );
    } );


    test( "sun_shafts_gain with decay 1.0 is capped at SAMPLES times the weight", () => {
        const { pipeline } = createPipeline( { sun_shafts_decay: 1.0, sun_shafts_weight: 2.0 } );
        expect( pipeline.sun_shafts_gain )
            .toBeCloseTo( 1.0 + 2.0 * PostProcessPipeline.SUN_SHAFTS_SAMPLES );
    } );

} );


describe( "PostProcessPipeline: sun shafts gain bounds the accumulation", () => {

    // サンプル数は TS の定数とシェーダの const で二重に書かれている
    // (uniform で渡していない)。片方だけ変えると fp16 に収める前提が崩れて
    // inf が bloom / FXAA へ伝播するので、シェーダ側を読んで突き合わせる。
    const SHAFTS_SHADER = path.join( __dirname, "..", "src", "shader", "sun_shafts.frag" );

    // サンプル数は ShaderConstants.SUN_SHAFTS_SAMPLES の 1 箇所で、シェーダへは MAPRAY_SUN_SHAFTS_SAMPLES で入る。
    function shaderSampleCount() {
        const source = fs.readFileSync( SHAFTS_SHADER, "utf8" );
        expect( source ).toMatch( /for \( int i = 0; i < MAPRAY_SUN_SHAFTS_SAMPLES; /);
        const lc = fs.readFileSync( path.join( __dirname, "..", "src", "ShaderConstants.ts" ), "utf8" );
        const match = lc.match( /export const SUN_SHAFTS_SAMPLES = (\d+);/ );
        expect( match ).not.toBeNull();
        return Number( match[1] );
    }

    /**
     * sun_shafts.frag の蓄積をそのまま再現する。入力はすべて 1 (取り得る最大) とし、
     * 位相補正 pow(decay, ign) は 1 以下なので最悪ケースの ign=0 を使う。
     */
    function simulateAccumulation( weight, decay, samples ) {
        let illumination_decay = 1.0;
        let rays = 0.0;
        for ( let i = 0; i < samples; ++i ) {
            rays += illumination_decay * weight;
            illumination_decay *= decay;
        }
        return 1.0 + rays;   // base + rays
    }

    const COMBOS = [];
    for ( const weight of [ 0.0, 0.78, 1.5, 3.0 ] ) {
        for ( const decay of [ 0.0, 0.5, 0.71, 0.99, 1.0 ] ) {
            COMBOS.push( [ weight, decay ] );
        }
    }

    test( "SUN_SHAFTS_SAMPLES matches the SAMPLES const in the shader", () => {
        expect( PostProcessPipeline.SUN_SHAFTS_SAMPLES ).toBe( shaderSampleCount() );
    } );


    test.each( COMBOS )( "sun_shafts_gain matches the shader loop for weight %p / decay %p", ( weight, decay ) => {
        const { pipeline } = createPipeline( { sun_shafts_weight: weight, sun_shafts_decay: decay } );
        const expected = simulateAccumulation( weight, decay, shaderSampleCount() );
        expect( pipeline.sun_shafts_gain ).toBeCloseTo( expected, 6 );
        expect( Number.isFinite( pipeline.sun_shafts_gain ) ).toBe( true );
        expect( pipeline.sun_shafts_gain ).toBeGreaterThanOrEqual( 1.0 );
    } );


    // 実際に 1 フレーム回して、指定した material の setFloat に渡った値を集める。
    function recordFloatUniforms( pipeline, names ) {
        const uniforms = new Map();
        for ( const name of names ) {
            const material = pipeline[name];
            const original = material.sendUniforms.bind( material );
            material.sendUniforms = ( format, values ) => {
                for ( const key of Object.keys( values ) ) {
                    uniforms.set( name + "." + key, values[key] );
                }
                original( format, values );
            };
        }
        renderFrame( pipeline );
        return uniforms;
    }


    // 光芒パスは 1/gain を掛けて保存し、合成側が intensity*gain を掛けて戻す。
    // どちらか片方だけ変えると光芒の明るさが gain の分 (既定で 3.69 倍) ずれる。
    // 光芒の入力は bloom 抽出なので、抽出の BLOOM_STORAGE_SCALE も合成側が戻す。
    test( "the sun shafts pass 1/gain and the composite gain cancel out", () => {
        const INTENSITY = 0.3;
        const { pipeline } = createPipeline( {
            quality_preset: "high",
            sun_shafts_enabled: true,
            sun_shafts_intensity: INTENSITY,
            sun_shafts_weight: 2.5,
            sun_shafts_decay: 0.93,
        } );
        pipeline.setSunScreenPosition( 0.5, 0.5, true );

        const uniforms = recordFloatUniforms( pipeline,
            [ "_bloom_extract_material", "_sun_shafts_material", "_tonemap_material" ] );

        const storage   = uniforms.get( "_bloom_extract_material.u_output_scale" );
        const inv_gain  = uniforms.get( "_sun_shafts_material.u_inv_gain" );
        const composite = uniforms.get( "_tonemap_material.u_shafts_intensity" );
        expect( storage ).toBeDefined();
        expect( inv_gain ).toBeDefined();
        expect( composite ).toBeDefined();
        // 蓄積の上界 (gain) で割るので、入力が fp16 に収まれば蓄積も収まる。
        expect( inv_gain ).toBeCloseTo( 1.0 / pipeline.sun_shafts_gain, 12 );
        expect( storage * inv_gain * composite ).toBeCloseTo( INTENSITY, 12 );
    } );


    // ミップ連鎖の上りは加算ブレンドなので、最上段には全段の和が残る。抽出で段数以上に縮める。
    test( "bloom extract scale is undone at composite and keeps the mip chain sum within fp16", () => {
        const INTENSITY = 0.3;
        const { pipeline } = createPipeline( { quality_preset: "high", bloom_intensity: INTENSITY } );
        pipeline.setBloomMode( "wide" );

        const uniforms = recordFloatUniforms( pipeline, [ "_bloom_extract_material", "_tonemap_material" ] );

        const storage   = uniforms.get( "_bloom_extract_material.u_output_scale" );
        const composite = uniforms.get( "_tonemap_material.u_bloom_intensity" );
        expect( storage ).toBe( PostProcessPipeline.BLOOM_STORAGE_SCALE );
        expect( storage * PostProcessPipeline.BLOOM_MIP_LEVELS ).toBeLessThanOrEqual( 1.0 );
        // 2 の冪なら掛けて戻しても丸め以外で値が変わらない。
        expect( Number.isInteger( Math.log2( 1.0 / storage ) ) ).toBe( true );
        expect( pipeline._bloom_mip_fbos.length ).toBeGreaterThan( 0 );
        expect( storage * composite ).toBeCloseTo( INTENSITY * pipeline._bloom_normalization, 12 );
    } );

} );


describe( "PostProcessPipeline: sun screen position passed to sun shafts", () => {

    // sun_shafts.frag は mediump なので、発散した座標を向きを保って縮めることを見る。
    test( "setSunScreenPosition clamps a distant sun position while keeping its direction", () => {
        const { pipeline } = createPipeline( {} );
        const LIMIT = PostProcessPipeline.SUN_SCREEN_POS_LIMIT;

        pipeline.setSunScreenPosition( 0.5 + 3.0e6, 0.5 - 1.5e6, true );
        expect( pipeline._sun_screen_pos_x - 0.5 ).toBeCloseTo( LIMIT, 9 );
        expect( pipeline._sun_screen_pos_y - 0.5 ).toBeCloseTo( -LIMIT / 2, 9 );
        expect( LIMIT ).toBeLessThan( 65504 / 2 );
    } );


    test( "setSunScreenPosition keeps an in-range sun position unchanged", () => {
        const { pipeline } = createPipeline( {} );

        pipeline.setSunScreenPosition( 1.7, -0.4, true );
        expect( pipeline._sun_screen_pos_x ).toBe( 1.7 );
        expect( pipeline._sun_screen_pos_y ).toBe( -0.4 );
    } );

} );


describe( "FrameBuffer: lazy creation preserves the caller's bindings", () => {

    // 実機と同じく READ と DRAW を別々に持ち、FRAMEBUFFER への bind は両方を書き換える。
    function trackBindings( stub ) {
        const gl = stub.gl;
        const state = { read: null, draw: null, texture: null, renderbuffer: null };
        const record_fb = gl.bindFramebuffer;
        gl.bindFramebuffer = ( target, fb ) => {
            record_fb( target, fb );
            if ( target !== gl.DRAW_FRAMEBUFFER ) state.read = fb;
            if ( target !== gl.READ_FRAMEBUFFER ) state.draw = fb;
        };
        const record_tex = gl.bindTexture;
        gl.bindTexture = ( target, tex ) => { record_tex( target, tex ); state.texture = tex; };
        const record_rb = gl.bindRenderbuffer;
        gl.bindRenderbuffer = ( target, rb ) => { record_rb( target, rb ); state.renderbuffer = rb; };
        gl.getParameter = pname => (
            pname === gl.READ_FRAMEBUFFER_BINDING ? state.read :
            pname === gl.DRAW_FRAMEBUFFER_BINDING || pname === gl.FRAMEBUFFER_BINDING ? state.draw :
            pname === gl.TEXTURE_BINDING_2D ? state.texture :
            pname === gl.RENDERBUFFER_BINDING ? state.renderbuffer : 0
        );
        return state;
    }

    test( "lazy creation restores the framebuffer bound before it", () => {
        const stub = createGLStub();
        const gl = stub.gl;
        const state = trackBindings( stub );
        const glenv = createGLEnvStub( stub );
        const caller = new StubFramebuffer();
        glenv.webgl2_device.framebuffers.push( caller );

        const lazy = new FrameBuffer( glenv, WIDTH, HEIGHT, {} );
        const created = glenv.webgl2_device.framebufferFor( lazy.targets );

        expect( stub.of( "bindFramebuffer" ).some( c => c.args[1] === created ) ).toBe( true );
        expect( state.read ).toBe( caller );
        expect( state.draw ).toBe( caller );
    } );

    test( "lazy creation with attachments leaves the caller's texture unit and renderbuffer binding alone", () => {
        const stub = createGLStub();
        const gl = stub.gl;
        const state = trackBindings( stub );
        // 作成はアップロード用の作業ユニットへ結ぶので、呼び出し側のユニットの束縛は変わらない
        const per_unit = new Map();
        let active = gl.TEXTURE0;
        const record_active = gl.activeTexture;
        gl.activeTexture = unit => { record_active( unit ); active = unit; };
        const record_tex = gl.bindTexture;
        gl.bindTexture = ( target, tex ) => { record_tex( target, tex ); per_unit.set( active, tex ); };
        const caller_texture = new StubTexture();
        const caller_renderbuffer = new StubRenderbuffer();
        gl.bindTexture( gl.TEXTURE_2D, caller_texture );
        gl.bindRenderbuffer( gl.RENDERBUFFER, caller_renderbuffer );

        const glenv = createGLEnvStub( stub );
        glenv.webgl2_device.framebufferFor( new FrameBuffer( glenv, WIDTH, HEIGHT, {
            color_containers: [ { type: FrameBuffer.ContainerType.TEXTURE, option: { format: TextureFormat.Format.RGBA8 } } ],
            depth_container:  { type: FrameBuffer.ContainerType.RENDER_BUFFER, option: { format: TextureFormat.Format.DEPTH24 } },
        } ).targets );

        expect( stub.of( "createTexture" ) ).toHaveLength( 1 );
        expect( stub.of( "createRenderbuffer" ) ).toHaveLength( 1 );
        expect( per_unit.get( gl.TEXTURE0 ) ).toBe( caller_texture );
        expect( state.renderbuffer ).toBe( caller_renderbuffer );
    } );

    test( "lazy creation restores separately bound READ and DRAW framebuffers", () => {
        const stub = createGLStub();
        const gl = stub.gl;
        const state = trackBindings( stub );
        const source = new StubFramebuffer();
        const target = new StubFramebuffer();
        gl.bindFramebuffer( gl.READ_FRAMEBUFFER, source );
        gl.bindFramebuffer( gl.DRAW_FRAMEBUFFER, target );

        const glenv = createGLEnvStub( stub );
        glenv.webgl2_device.framebufferFor( new FrameBuffer( glenv, WIDTH, HEIGHT, {} ).targets );

        expect( state.read ).toBe( source );
        expect( state.draw ).toBe( target );
    } );

    test( "a failed lazy creation still restores the previously bound framebuffer", () => {
        const stub = createGLStub();
        const gl = stub.gl;
        const state = trackBindings( stub );
        gl.checkFramebufferStatus = () => 0;   // 不完全
        const glenv = createGLEnvStub( stub );
        const caller = new StubFramebuffer();
        glenv.webgl2_device.framebuffers.push( caller );

        const lazy = new FrameBuffer( glenv, WIDTH, HEIGHT, {} );
        expect( () => glenv.webgl2_device.framebufferFor( lazy.targets ) ).toThrow();

        expect( state.read ).toBe( caller );
        expect( state.draw ).toBe( caller );
    } );

    test( "a failed lazy creation deletes the partial FBO so retries do not leak", () => {
        const stub = createGLStub();
        const gl = stub.gl;
        trackBindings( stub );
        gl.checkFramebufferStatus = () => 0;   // 不完全
        const glenv = createGLEnvStub( stub );
        const lazy = new FrameBuffer( glenv, WIDTH, HEIGHT, {} );

        expect( () => glenv.webgl2_device.framebufferFor( lazy.targets ) ).toThrow();
        expect( () => glenv.webgl2_device.framebufferFor( lazy.targets ) ).toThrow();

        const created = stub.of( "createFramebuffer" ).map( c => c.result );
        const deleted = stub.of( "deleteFramebuffer" ).map( c => c.args[0] );
        expect( created ).toHaveLength( 2 );
        for ( const fb of created ) expect( deleted ).toContain( fb );
    } );

    test( "a failure while creating attachments deletes the attachments already created", () => {
        const stub = createGLStub();
        const gl = stub.gl;
        trackBindings( stub );
        // 1 枚目は作れるが、2 枚目 (マルチサンプルのテクスチャ) で例外になる。
        const glenv = createGLEnvStub( stub );
        const lazy = new FrameBuffer( glenv, WIDTH, HEIGHT, {
            samples: 4,
            color_containers: [
                { type: FrameBuffer.ContainerType.RENDER_BUFFER, option: { format: TextureFormat.Format.RGBA8 } },
                { type: FrameBuffer.ContainerType.TEXTURE, option: { format: TextureFormat.Format.RGBA8 } },
            ],
        } );

        expect( () => glenv.webgl2_device.framebufferFor( lazy.targets ) ).toThrow();

        const made = stub.of( "createRenderbuffer" ).map( c => c.result );
        expect( made ).toHaveLength( 1 );
        expect( stub.of( "deleteRenderbuffer" ).map( c => c.args[0] ) ).toContain( made[0] );
    } );

    // 不完全な組は、最初のパスを待たずに確保の時点で分かり、作ったものは全部消える
    test.each( [
        [ "the first read of targets", fb => fb.targets ],
        [ "bind",                      fb => fb.bind() ],
    ] )( "an incomplete set of attachments throws at %s and leaves no attachment or framebuffer", ( _name, use ) => {
        const stub = createGLStub();
        const gl = stub.gl;
        trackBindings( stub );
        gl.checkFramebufferStatus = () => 0;   // 不完全
        const fb = new FrameBuffer( createGLEnvStub( stub ), WIDTH, HEIGHT, {
            color_containers: [ { type: FrameBuffer.ContainerType.TEXTURE, option: { format: TextureFormat.Format.RGBA8 } } ],
            depth_container:  { type: FrameBuffer.ContainerType.RENDER_BUFFER, option: { format: TextureFormat.Format.DEPTH24 } },
        } );

        expect( () => use( fb ) ).toThrow( /incomplete/ );

        const kept = ( create, remove ) => {
            const deleted = stub.of( remove ).map( c => c.args[0] );
            return stub.of( create ).map( c => c.result ).filter( made => !deleted.includes( made ) );
        };
        expect( stub.of( "createTexture" ) ).toHaveLength( 1 );
        expect( stub.of( "createRenderbuffer" ) ).toHaveLength( 1 );
        expect( kept( "createTexture", "deleteTexture" ) ).toEqual( [] );
        expect( kept( "createRenderbuffer", "deleteRenderbuffer" ) ).toEqual( [] );
        expect( kept( "createFramebuffer", "deleteFramebuffer" ) ).toEqual( [] );
        expect( FrameBuffer.getActiveFrameBuffer() ).toBeUndefined();
    } );

} );


describe( "FrameBuffer: dithering of the passes drawing into it", () => {

    test( "the pass dithers unless the framebuffer turns it off", () => {
        const glenv = createGLEnvStub( createGLStub() );
        const color = { type: FrameBuffer.ContainerType.TEXTURE, option: { format: TextureFormat.Format.RGBA8 } };

        expect( new FrameBuffer( glenv, WIDTH, HEIGHT, { color_containers: [ color ] } ).render_pass.dither ).toBe( true );
        expect( new FrameBuffer( glenv, WIDTH, HEIGHT, { color_containers: [ color ], dither: false } ).render_pass.dither )
            .toBe( false );
    } );

    // ピックの間に開くパスは、どれもこのどれかへ描く
    test( "every framebuffer of the pick tool turns dithering off", () => {
        const tool = new PickTool( createGLEnvStub( createGLStub() ) );
        const framebuffers = [ tool.getFrameBuffer(), tool._depth_to_color_frame_buffer,
                               tool.frame_buffer_for_ground_texture, tool.frame_buffer_for_structure_texture,
                               tool.frame_buffer_for_ground_and_structure_texture ];

        expect( framebuffers.map( fb => fb.render_pass.dither ) ).toEqual( [ false, false, false, false, false ] );
    } );

} );


describe( "PostProcessPipeline.readLinearPixels", () => {

    // 読み出しの型を決めるのは、デバイスが取得した拡張から作る features
    function createReadablePipeline( glenv_extensions ) {
        const stub = createGLStub();
        const glenv = createGLEnvStub( stub, glenv_extensions );
        const pipeline = new PostProcessPipeline( glenv, WIDTH, HEIGHT, { quality_preset: "low" } );
        renderFrame( pipeline );
        return { stub, pipeline };
    }

    test( "it reads FLOAT directly when EXT_color_buffer_float is available", () => {
        const { stub, pipeline } = createReadablePipeline( { EXT_color_buffer_float: {}, EXT_color_buffer_half_float: null } );
        const gl = stub.gl;
        gl.readPixels = jest.fn( ( x, y, w, h, format, type, dst ) => { dst.fill( 0.25 ); } );

        const dst = new Float32Array( 4 );
        expect( pipeline.readLinearPixels( 0, 0, 1, 1, dst ) ).toBe( dst );

        expect( gl.readPixels.mock.calls[0][5] ).toBe( gl.FLOAT );
        expect( Array.from( dst ) ).toEqual( [ 0.25, 0.25, 0.25, 0.25 ] );
    } );

    test( "it binds back the framebuffer that the device had bound", () => {
        const { stub, pipeline } = createReadablePipeline( { EXT_color_buffer_float: {}, EXT_color_buffer_half_float: null } );
        const gl = stub.gl;
        const state = { read: null, draw: null };
        const record_fb = gl.bindFramebuffer;
        gl.bindFramebuffer = ( target, fb ) => {
            record_fb( target, fb );
            if ( target !== gl.DRAW_FRAMEBUFFER ) state.read = fb;
            if ( target !== gl.READ_FRAMEBUFFER ) state.draw = fb;
        };
        gl.readPixels = jest.fn();
        const framebuffers = pipeline._glenv.webgl2_device.framebuffers;
        const outer = new StubFramebuffer();
        framebuffers.push( outer );

        pipeline.readLinearPixels( 0, 0, 1, 1, new Float32Array( 4 ) );

        expect( gl.readPixels ).toHaveBeenCalledTimes( 1 );
        expect( state.read ).toBe( outer );
        expect( state.draw ).toBe( outer );
        framebuffers.pop();
    } );

    // readPixels の y は下端から数え、1 行目は下端の行 (OpenGL ES 3.0 4.3.2)。readLinearPixels も同じ並びで返す
    test( "it reads the rows from the bottom edge and keeps them bottom first", () => {
        const { stub, pipeline } = createReadablePipeline( { EXT_color_buffer_float: {}, EXT_color_buffer_half_float: null } );
        const gl = stub.gl;
        gl.readPixels = jest.fn( ( x, y, w, h, format, type, dst ) => {
            for ( let row = 0; row < h; ++row ) dst.fill( y + row, row * w * 4, ( row + 1 ) * w * 4 );
        } );

        const dst = new Float32Array( 2 * 4 );
        pipeline.readLinearPixels( 0, 0, 1, 2, dst );

        expect( gl.readPixels.mock.calls[0].slice( 0, 4 ) ).toEqual( [ 0, 0, 1, 2 ] );
        expect( Array.from( dst ) ).toEqual( [ 0, 0, 0, 0, 1, 1, 1, 1 ] );
    } );

    test( "it reads HALF_FLOAT and converts to float when only EXT_color_buffer_half_float is available", () => {
        const { stub, pipeline } = createReadablePipeline( { EXT_color_buffer_float: null, EXT_color_buffer_half_float: {} } );
        const gl = stub.gl;
        // 1.0, 0.5, -2.0, 65504 (fp16 の最大値)
        gl.readPixels = jest.fn( ( x, y, w, h, format, type, dst ) => { dst.set( [ 0x3C00, 0x3800, 0xC000, 0x7BFF ] ); } );

        const dst = new Float32Array( 4 );
        expect( pipeline.readLinearPixels( 0, 0, 1, 1, dst ) ).toBe( dst );

        expect( gl.readPixels.mock.calls[0][5] ).toBe( gl.HALF_FLOAT );
        expect( gl.readPixels.mock.calls[0][6] ).toBeInstanceOf( Uint16Array );
        expect( Array.from( dst ) ).toEqual( [ 1, 0.5, -2, 65504 ] );
    } );

    test( "the half float conversion handles zero, a subnormal value, infinity and NaN", () => {
        const { stub, pipeline } = createReadablePipeline( { EXT_color_buffer_float: null, EXT_color_buffer_half_float: {} } );
        stub.gl.readPixels = jest.fn( ( x, y, w, h, format, type, dst ) => { dst.set( [ 0x0000, 0x0001, 0x7C00, 0x7E00 ] ); } );

        const dst = new Float32Array( 4 );
        pipeline.readLinearPixels( 0, 0, 1, 1, dst );

        expect( dst[0] ).toBe( 0 );
        expect( dst[1] ).toBe( 2 ** -24 );
        expect( dst[2] ).toBe( Infinity );
        expect( dst[3] ).toBeNaN();
    } );

} );


// --- フルスクリーンクアッドの頂点とインデックス ------------------------------------------

describe( "PostProcessQuad.QuadGeometry: the quad buffers", () => {

    test( "construct a quad geometry, emit it directly and through a QuadDrawSource and destroy it, and check its three buffers are created once, drawn as 6 indices and destroyed once", () => {
        const created = [];
        const device = {
            createBuffer: ( byte_size, usage ) => {
                const buffer = { byte_size, usage, data: null, destroyed: 0,
                                 write( data ) { this.data = Array.from( data ); },
                                 destroy() { ++this.destroyed; } };
                created.push( buffer );
                return buffer;
            },
        };
        const log = [];
        const encoder = {
            setVertexBuffer: ( slot, buffer ) => log.push( [ "vertex", slot, created.indexOf( buffer ) ] ),
            setIndexBuffer: buffer => log.push( [ "index", created.indexOf( buffer ) ] ),
            drawIndexed: count => log.push( [ "draw", count ] ),
        };

        const quad = new PostProcessQuad.QuadGeometry( device );
        const draw = new PostProcessQuad.QuadDrawSource( quad );
        draw.send = () => log.push( [ "send" ] );
        quad.emit( encoder );
        draw.record();
        draw.emit( encoder );
        quad.destroy();

        expect( created.map( b => b.data ) ).toEqual( [
            [ -1, 1, -1, -1, 1, -1, 1, 1 ],
            [ 0, 1, 0, 0, 1, 0, 1, 1 ],
            [ 0, 1, 2, 0, 2, 3 ],
        ] );
        const once = [ [ "vertex", 0, 0 ], [ "vertex", 1, 1 ], [ "index", 2 ], [ "draw", 6 ] ];
        expect( log ).toEqual( [ ...once, [ "send" ], ...once ] );
        expect( created.map( b => b.destroyed ) ).toEqual( [ 1, 1, 1 ] );
    } );

} );
