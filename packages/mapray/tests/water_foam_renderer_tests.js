// WaterFoamRenderer の書き込み先 (ping-pong の 2 枚) の入れ替えと解放をスタブ GL 上で検証する。
//
// 泡は前フレームの結果を読みながら書くので、書き込み先が毎フレーム入れ替わらないと
// 履歴が常に空になり、砕波の跡が残らない。入れ替えは描画内容と独立なので、
// どの ExtraTexture を bind するかだけを見る。
import { createGLStub, StubTexture, StubRenderbuffer, StubFramebuffer } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub } from "./mocks/glenv-stub.js";

global.WebGLTexture      = StubTexture;
global.WebGLRenderbuffer = StubRenderbuffer;
global.WebGLFramebuffer  = StubFramebuffer;

import WaterFoamRenderer from "../dist/es/WaterFoamRenderer";
import Viewer from "../dist/es/Viewer";
import FrameBuffer from "../dist/es/FrameBuffer";
import Device from "../dist/es/gpu/Device";
import { BindGroupLayout, RenderPipeline, UniformBufferFormat, UniformFormat } from "../dist/es/gpu/index";


const SETUP = { patch_size: 300, center: [ 12, 34 ], align_origin: [ 1, 2, 3 ] };

const START_SEC = 5.0;


function createPrepareViewer() {
    const stub = createGLStub();
    return { stub, viewer: { glenv: createGLEnvStub( stub ) } };
}


/** renderPrepare を呼び、それが cache に入れた書き込み先を返す。 */
function prepare( fr, viewer ) {
    fr.renderPrepare( viewer );
    return fr.extra_texture_cache.get( viewer.glenv );
}


/**
 * Viewer._extra_render を流せるだけのフェイク viewer。
 *
 * 追加パスを呼ぶ順 (isInvisible → isSkipFrame → renderPrepare →
 * before/extra/afterExtraRender) は Viewer が決めており、テスト内に
 * 駆動ループを書くとその写しになる。そのため本物の _extra_render を呼び、それが読む
 * private (_extra_renderers) をここで生やす。
 */
function createExtraRenderViewer( renderer, getTime ) {
    const stub = createGLStub();
    const viewer = {
        glenv: createGLEnvStub( stub ),
        _extra_renderers: [ renderer ],
        water_resource: { getElapsedTimeSec: getTime },
        // SURFACE 以外では beforeExtraRender が書き込み先を bind せず、extraRender が何もしない。
        render_mode: Viewer.RenderMode.SURFACE,
    };
    return { stub, viewer };
}


/**
 * dt 秒ずつ進めて setup を積んだフレームを回し、各フレームの書き込み先 (cache の
 * color texture) を返す。render が呼ばれるたびに、そのとき bind されている
 * framebuffer と、前フレームの結果として読む texture を bound / prev に積む。
 */
function createFrameDriver() {
    const fr = new WaterFoamRenderer( 256 );
    let t = START_SEC;
    const { stub, viewer } = createExtraRenderViewer( fr, () => t );
    const bound = [];
    const prev = [];
    // 本物の render は泡の更新シェーダーを作る。シェーダーはスタブでは検証できず、
    // 書き込み先の入れ替えは描画内容と独立なので差し替える。
    // FrameBuffer は作成時にも bind するので、bind 先は render 時点の最後の bind で見る。
    fr.render = jest.fn( () => {
        const binds = stub.of( "bindFramebuffer" ).filter( c => c.args[0] === stub.gl.FRAMEBUFFER );
        bound.push( binds[binds.length - 1].args[1] );
        prev.push( fr._prevTexture( viewer.glenv ) );
    } );
    const frame = ( dt, with_setup = true ) => {
        if ( with_setup ) fr.setup( SETUP );
        t += dt;
        Viewer.prototype._extra_render.call( viewer );
        return fr.getExtraTexture( viewer.glenv );
    };
    return { fr, viewer, frame, bound, prev, stub };
}


/** スタブの呼び出し記録から、各 framebuffer に COLOR_ATTACHMENT0 として付けた texture を引く。 */
function colorAttachments( stub ) {
    const attachments = new Map();
    let current = null;
    for ( const c of stub.calls ) {
        if ( c.name === "bindFramebuffer" && c.args[0] === stub.gl.FRAMEBUFFER ) current = c.args[1];
        if ( c.name === "framebufferTexture2D" && c.args[1] === stub.gl.COLOR_ATTACHMENT0 ) attachments.set( current, c.args[3] );
    }
    return attachments;
}


describe( "WaterFoamRenderer: renderPrepare swaps the write target", () => {

    test( "renderPrepare alternates between two ExtraTextures", () => {
        const { viewer } = createPrepareViewer();
        const fr = new WaterFoamRenderer( 256 );
        const t0 = prepare( fr, viewer );
        const t1 = prepare( fr, viewer );
        const t2 = prepare( fr, viewer );
        expect( t1 ).not.toBe( t0 );
        expect( t2 ).toBe( t0 );
    } );

    test( "getExtraTexture returns the color texture of the target renderPrepare cached", () => {
        const { viewer } = createPrepareViewer();
        const fr = new WaterFoamRenderer( 256 );
        for ( let i = 0; i < 3; ++i ) {
            const target = prepare( fr, viewer );
            expect( fr.getExtraTexture( viewer.glenv ) ).toBe( target.getColorTexture() );
        }
    } );

    // FrameBuffer は bind か color texture の取得で初めて createFramebuffer する。
    // getExtraTexture で触れておかないと、正しい実装でも生成数が 0 になる。
    test( "renderPrepare creates the two framebuffers once and reuses them", () => {
        const { stub, viewer } = createPrepareViewer();
        const fr = new WaterFoamRenderer( 256 );
        for ( let i = 0; i < 4; ++i ) {
            fr.renderPrepare( viewer );
            fr.getExtraTexture( viewer.glenv );
        }
        expect( stub.of( "createFramebuffer" ).length ).toBe( 2 );
    } );

    test( "setExtraTextureSize discards the pair and the next renderPrepare uses a new target of the new size", () => {
        const { viewer } = createPrepareViewer();
        const fr = new WaterFoamRenderer( 256 );
        const a = prepare( fr, viewer );
        const b = prepare( fr, viewer );
        fr.setExtraTextureSize( 512, 512 );
        const c = prepare( fr, viewer );
        expect( c ).not.toBe( a );
        expect( c ).not.toBe( b );
        expect( c._tex_width ).toBe( 512 );
    } );

} );


describe( "WaterFoamRenderer: swapping during Viewer extra rendering", () => {

    test( "the bound write target alternates on every rendered frame", () => {
        const { fr, frame, bound, stub } = createFrameDriver();
        const targets = [ frame( 0.1 ), frame( 0.1 ), frame( 0.1 ), frame( 0.1 ) ];
        expect( targets[0] ).not.toBeNull();
        expect( targets[1] ).not.toBe( targets[0] );
        expect( targets[2] ).toBe( targets[0] );
        expect( targets[3] ).toBe( targets[1] );
        expect( fr.render ).toHaveBeenCalledTimes( 4 );
        expect( bound[0] ).toBeInstanceOf( StubFramebuffer );
        expect( bound[1] ).toBeInstanceOf( StubFramebuffer );
        expect( bound[1] ).not.toBe( bound[0] );
        expect( bound[2] ).toBe( bound[0] );
        expect( bound[3] ).toBe( bound[1] );
        // 交互に使っていても、履歴として読む側を bind していればフィードバックループになる。
        const attachments = colorAttachments( stub );
        for ( let i = 0; i < 4; ++i ) {
            expect( attachments.get( bound[i] ) ).toBe( targets[i].handle );
        }
    } );

    // 書き込み先を同時に読むとフィードバックループになり、履歴としても意味を持たない。
    test( "each frame reads the previous frame's write target as its history", () => {
        const { frame, prev } = createFrameDriver();
        const targets = [ frame( 0.1 ), frame( 0.1 ), frame( 0.1 ), frame( 0.1 ) ];
        for ( let i = 0; i < 4; ++i ) {
            expect( prev[i] ).not.toBe( targets[i] );
        }
        for ( let i = 1; i < 4; ++i ) {
            expect( prev[i] ).toBe( targets[i - 1] );
        }
    } );

    test( "a frame without setup neither swaps the write target nor renders", () => {
        const { fr, frame } = createFrameDriver();
        let last;
        for ( let i = 0; i < 4; ++i ) last = frame( 0.1 );
        const skipped = frame( 0.1, false );
        expect( skipped ).toBe( last );
        expect( fr.render ).toHaveBeenCalledTimes( 4 );
    } );

} );


describe( "WaterFoamRenderer: releasing targets", () => {

    // FrameBuffer は初期化前なら dispose で何もしないので、2 枚とも getExtraTexture で
    // 初期化してから解放を数える。
    test( "releaseTargets deletes both framebuffers of the ping-pong pair", () => {
        const { stub, viewer } = createPrepareViewer();
        const fr = new WaterFoamRenderer( 256 );
        fr.setup( SETUP );
        fr.renderPrepare( viewer );
        fr.getExtraTexture( viewer.glenv );
        fr.renderPrepare( viewer );
        fr.getExtraTexture( viewer.glenv );
        const before = stub.of( "deleteFramebuffer" ).length;
        fr.releaseTargets();
        expect( stub.of( "deleteFramebuffer" ).length - before ).toBe( 2 );
    } );

} );


// ここから下は、描画 1 回がエンコードする操作の列と、履歴として読むテクスチャを固定する。
// 上の describe と違い render を差し替えず、マテリアルとメッシュをスタブにして本物の render を通す。
const DRAW = new UniformBufferFormat( [ new UniformFormat( "u_dt", UniformBufferFormat.UniformType.FLOAT ) ] );

const OPTION = { bind_group_layouts: [
    new BindGroupLayout( 0, [
        { name: "u_draw", binding: 0, format: DRAW, kind: BindGroupLayout.Kind.UNIFORM_BUFFER, has_dynamic_offset: true },
    ] ),
    new BindGroupLayout( 1, [
        ...BindGroupLayout.texturePair( "u_prev", 0, { visibility: BindGroupLayout.Visibility.FRAGMENT } ),
    ] ),
] };

const PREV_UNIT = RenderPipeline.textureUnits( OPTION.bind_group_layouts ).get( "u_prev" );


function createEncodeGLEnv( log )
{
    const page = {};
    let next_offset = 0;
    return {
        backend: Device.Backend.WEBGL2,
        device: {
            dynamic_buffers: {
                alloc: byte_size => ( { page, byte_offset: ( next_offset += 256 ) - 256, byte_size } ),
                flush: () => log.push( [ "flush" ] ),
            },
            clearTargets: () => log.push( [ "clear" ] ),
            beginRenderPass: () => {
                log.push( [ "begin" ] );
                return {
                    setPipeline: () => {},
                    setBindGroup: ( index, group ) => log.push( [ "setBindGroup", index, group ] ),
                    end: () => log.push( [ "end" ] ),
                };
            },
            submit: () => log.push( [ "submit" ] ),
            getPipeline: () => ( {} ),
            createBindGroup: ( layout, resources ) => ( { layout, resources: { ...resources } } ),
            fillBindGroupResources: () => {},
            getBindGroup: ( layout, resources ) => ( { layout, resources: { ...resources } } ),
        },
    };
}


/** 前フレームの泡を {@link PREV_UNIT} へバインドするマテリアル */
function createPrevMaterial()
{
    let textures = new Map();
    return {
        draw_uniforms: DRAW,
        pipelineOption: () => OPTION,
        isPipelineReady: () => true,
        samplerOf: () => null,
        beginRecording() { textures = new Map(); },
        endRecording: () => textures,
        setParameters() {},
        bindNoise() {},
        bindPrev( texture ) { textures.set( PREV_UNIT, texture ); },
    };
}


const RENDER_SETUP = {
    center: [ 0, 0 ],
    patch_size: 64,
    wave: { time: 1.0 },
    basis: {},
    flow: [ 0, 0 ],
    slope: 0, crest: 0, group: 0, life: 1, rise: 1,
    shore: undefined,
    noise_texture: null,
};


test( "the second rendered frame binds the first frame's write target as its history and check the second binds the first frame's history texture", () => {
    const log = [];
    const glenv = createEncodeGLEnv( log );
    const viewer = { glenv };
    const renderer = new WaterFoamRenderer( 8 );
    const written = [ { name: "foam 0" }, { name: "foam 1" } ];
    renderer._pair.set( glenv, written.map( texture => ( { getColorTexture: () => texture } ) ) );
    renderer._mesh = { resolveOption: declared => declared, encode: () => log.push( [ "draw" ] ) };
    renderer._material = createPrevMaterial();

    const target = {
        _initialize() {},
        _glenv: { device: { backend: Device.Backend.WEBGPU } },
        render_pass: {},
        targets: {},
    };
    const frames = [];
    for ( let frame = 0; frame < 2; ++frame ) {
        // renderPrepare と同じく書き込み先を入れ替える
        renderer._write_index = frame;
        log.length = 0;
        FrameBuffer.prototype.bind.call( target );
        try {
            renderer.render( viewer, { ...RENDER_SETUP, wave: { time: 1.0 + frame * 0.05 } } );
        }
        finally {
            FrameBuffer.prototype.unbind.call( target );
        }
        frames.push( log.slice() );
    }

    for ( const frame of frames ) {
        expect( frame.map( ( [ op ] ) => op ) ).toEqual( [ "clear", "begin", "setBindGroup", "setBindGroup", "draw", "flush", "end", "submit" ] );
    }
    const history = frames.map( frame => frame.find( ( [ op, index ] ) => op === "setBindGroup" && index === 1 )[2].resources.u_prev );
    // 1 フレーム目は書き込み先 0 の相方 (1) を読み、2 フレーム目は 1 フレーム目に書いた 0 を読む
    expect( history ).toEqual( [ written[1], written[0] ] );
    expect( history[1] ).toBe( written[0] );
} );
