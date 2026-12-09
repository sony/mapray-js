// 地表の基底タイルが読み込まれる前のフレームは、背景色で消してから描画を打ち切る。
// 消すコマンドを次のフレームまで残すと、表示済みのキャンバスのテクスチャを参照して WebGPU の送信が検証エラーになる。
import RenderStage from "../dist/es/RenderStage";
import Globe from "../dist/es/Globe";
import { createWebGPUDeviceStub, withWebGPUGlobals } from "./mocks/glenv-stub.js";


/**
 * 地表が読み込み中で、HDR を使わずキャンバスへ描くステージ
 *
 * `_render()` が打ち切りまでに触るものだけを持つ。RenderStage は Viewer と多くの部品から組み立てるので、
 * 公開の口 (Viewer の描画) からはこの分岐だけを取り出せない。
 */
function createLoadingStage( device )
{
    const stage = Object.assign( Object.create( RenderStage.prototype ), {
        _glenv: { device },
        _viewer: { atmosphere: null, getBackgroundColor: () => [ 0.25, 0.5, 0.75 ] },
        _skipped: [],
        _frame_buffer: null,
        _rendering_cancel: false,
        _globe: { status: Globe.Status.NOT_READY },
    } );
    Object.defineProperties( stage, {
        render_pass:    { value: device.canvas_render_pass },
        render_targets: { value: {} },
    } );
    stage.getRenderTarget = () => RenderStage.RenderTarget.SCENE;
    return stage;
}


test( "a frame cancelled before the globe is ready submits the clear of the canvas in the same frame", () => {
    withWebGPUGlobals( () => {
        const device = createWebGPUDeviceStub();
        createLoadingStage( device )._render();
        expect( device.device.submitted ).toHaveLength( 1 );
    } );
} );
