// WaterBakeRenderer の書き込みの間引き (isSkipFrame) と、失敗したときの停止をスタブ GL 上で検証する。
import { createGLStub, StubTexture, StubRenderbuffer, StubFramebuffer } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub } from "./mocks/glenv-stub.js";

global.WebGLTexture      = StubTexture;
global.WebGLRenderbuffer = StubRenderbuffer;
global.WebGLFramebuffer  = StubFramebuffer;

import Viewer from "../dist/es/Viewer";
import WaterBakeRenderer from "../dist/es/WaterBakeRenderer";
import { ExtraTexture } from "../dist/es/ExtraRenderer";


const BAKE_INTERVAL_SEC = 0.1;

const START_SEC = 5.0;

const SETUP = { patch_size: 300, center: [ 12, 34 ], align_origin: [ 1, 2, 3 ] };


/** 基底の振る舞いだけを見るための最小の派生。render は呼ばれた回数を数える。 */
class TestBakeRenderer extends WaterBakeRenderer {

    constructor()
    {
        super( 64, 64, 0, BAKE_INTERVAL_SEC );
        this.renders = 0;
        this.fail = false;
        this.mark_valid = true;
    }

    renderPrepare( viewer )
    {
        if ( !this.extra_texture_cache.has( viewer.glenv ) ) {
            const w = this.getExtraTextureWidth();
            const h = this.getExtraTextureHeight();
            this.extra_texture_cache.set( viewer.glenv, new ExtraTexture( w, h, viewer.glenv ) );
        }
    }

    render()
    {
        ++this.renders;
        if ( this.fail ) {
            throw new Error( "bake failed" );
        }
        // _valid は派生が書き込み済みを報せる protected メンバ。
        if ( this.mark_valid ) {
            this._valid = true;
        }
    }

    get bake_name() { return "test bake"; }

    disposeOwned() {}

}


/**
 * Viewer._extra_render を動かすための最小の viewer。
 *
 * 追加パスを呼ぶ順 (isInvisible → isSkipFrame → renderPrepare →
 * before/extra/afterExtraRender) は Viewer が決めており、テスト内に駆動ループを書くと
 * その写しになる。そのため本物の _extra_render を呼び、それが読む private
 * (_extra_renderers) だけを持たせる。
 */
function createExtraRenderViewer( renderer, getTime )
{
    return {
        glenv: createGLEnvStub( createGLStub() ),
        _extra_renderers: [ renderer ],
        water_resource: { getElapsedTimeSec: getTime },
        // SURFACE 以外では beforeExtraRender が FBO を bind せず、extraRender が何もしない。
        render_mode: Viewer.RenderMode.SURFACE,
    };
}


function createHarness()
{
    const renderer = new TestBakeRenderer();
    const clock = { t: START_SEC };
    const viewer = createExtraRenderViewer( renderer, () => clock.t );

    /** 1 フレーム進める。with_setup が false なら設定を積まない (水面が描かれなかったフレーム)。 */
    const frame = ( dt, with_setup = true ) => {
        if ( with_setup ) {
            renderer.setup( SETUP );
        }
        clock.t += dt;
        Viewer.prototype._extra_render.call( viewer );
    };

    return { renderer, viewer, clock, frame };
}


describe( "WaterBakeRenderer: frame skipping", () => {

    test( "nothing is baked while no setup has been given", () => {
        const { renderer, frame } = createHarness();
        frame( 0.5, false );
        expect( renderer.isInvisible() ).toBe( true );
        expect( renderer.renders ).toBe( 0 );
    } );

    test( "the first frame with a setup bakes even before the interval elapses", () => {
        const { renderer, frame } = createHarness();
        frame( 0.01 );
        expect( renderer.renders ).toBe( 1 );
    } );

    test( "a frame without a fresh setup does not bake even after the interval", () => {
        const { renderer, frame } = createHarness();
        frame( 0.01 );
        frame( 0.5, false );
        expect( renderer.renders ).toBe( 1 );
    } );

    test( "after a successful bake the next bake waits for the interval", () => {
        const { renderer, frame } = createHarness();
        frame( 0.01 );
        // 前回の書き込みからの経過は 0.03, 0.06, 0.09 (間隔 0.1 s 未満), 0.12 s。
        const counts = [];
        for ( let i = 0; i < 4; ++i ) {
            frame( 0.03 );
            counts.push( renderer.renders );
        }
        expect( counts ).toEqual( [ 1, 1, 1, 2 ] );
    } );

    // 間隔 0.25 s は 2 進で割り切れるので、経過がちょうど間隔に等しくなる。
    test( "an elapsed time exactly equal to the interval bakes", () => {
        const { renderer, frame } = createHarness();
        renderer.setBakeHz( 4 );
        frame( 0.25 );
        frame( 0.25 );
        expect( renderer.renders ).toBe( 2 );
    } );

    test( "a clock that goes backwards bakes again immediately", () => {
        const { renderer, frame } = createHarness();
        frame( 0.01 );
        frame( -1.0 );
        expect( renderer.renders ).toBe( 2 );
    } );

    test( "a renderer that has not produced a valid result yet bakes every frame", () => {
        const { renderer, frame } = createHarness();
        renderer.mark_valid = false;
        for ( let i = 0; i < 4; ++i ) {
            frame( 0.01 );
        }
        expect( renderer.renders ).toBe( 4 );
    } );

} );


describe( "WaterBakeRenderer: failure handling", () => {

    let error_spy;

    beforeEach( () => {
        error_spy = jest.spyOn( console, "error" ).mockImplementation( () => {} );
    } );

    afterEach( () => {
        error_spy.mockRestore();
    } );


    test( "a throwing bake is swallowed, reported once and marks the renderer failed", () => {
        const { renderer, viewer, frame } = createHarness();
        renderer.fail = true;
        expect( () => frame( 0.01 ) ).not.toThrow();
        expect( renderer.renders ).toBe( 1 );
        expect( renderer.failed ).toBe( true );
        expect( renderer.getBakedTexture( viewer.glenv ) ).toBeNull();
        expect( error_spy ).toHaveBeenCalledTimes( 1 );
    } );

    test( "a bake that fails after a successful one stops serving the earlier texture", () => {
        const { renderer, viewer, frame } = createHarness();
        frame( 0.01 );
        expect( renderer.getBakedTexture( viewer.glenv ) ).not.toBeNull();

        renderer.fail = true;
        frame( 0.5 );
        expect( renderer.renders ).toBe( 2 );
        expect( renderer.failed ).toBe( true );
        expect( renderer.getBakedTexture( viewer.glenv ) ).toBeNull();
    } );

    test( "a failed renderer does not bake again", () => {
        const { renderer, frame } = createHarness();
        renderer.fail = true;
        frame( 0.01 );
        renderer.fail = false;
        frame( 0.5 );
        frame( 0.5 );
        expect( renderer.renders ).toBe( 1 );
        expect( renderer.failed ).toBe( true );
        expect( error_spy ).toHaveBeenCalledTimes( 1 );
    } );

    test( "dispose clears the failure so that the next setup bakes at once", () => {
        const { renderer, viewer, frame } = createHarness();
        renderer.fail = true;
        frame( 0.01 );
        renderer.fail = false;

        renderer.dispose();
        expect( renderer.failed ).toBe( false );
        expect( renderer.isInvisible() ).toBe( true );

        // 時刻を止めても、作り直した直後は 1 回書き込む。
        frame( 0.0 );
        expect( renderer.renders ).toBe( 2 );
        expect( renderer.getBakedTexture( viewer.glenv ) ).not.toBeNull();
    } );

} );


describe( "WaterBakeRenderer: clearing the setup", () => {

    test( "setup( undefined ) hides the baked texture and makes the renderer invisible", () => {
        const { renderer, viewer, frame } = createHarness();
        frame( 0.01 );
        expect( renderer.getBakedTexture( viewer.glenv ) ).not.toBeNull();

        renderer.setup( undefined );
        expect( renderer.getBakedTexture( viewer.glenv ) ).toBeNull();
        expect( renderer.isInvisible() ).toBe( true );
    } );

} );
