import Viewer from "../dist/es/Viewer";
import { withLogger } from "./helpers/logs";

test("the viewer advances the clock before callbacks and atmosphere or drawing", () => {
    const order = [];
    const stop = new Error("stop before WebGL");
    const scene = { updateGlobalClock: jest.fn(() => { order.push("clock"); }) };
    // There is no public single-frame API; call the real private frame method on
    // a minimal fake and stop at the atmosphere boundary before any WebGL access.
    // _updateFrame は Logger のフレーム境界を挟んで _drawFrame に描画を委ねるので、両方を本物にする。
    const viewer = withLogger( {
        _drawFrame: Viewer.prototype._drawFrame,
        _perf_monitor: {
            beginFrame() {},
            beginCpu() { order.push("atmosphere"); throw stop; },
        },
        _checkRenderingLost: () => false,
        _updateTime: () => 2.5,
        _requestNextFrame() {},
        _updateCanvasSize() {},
        _render_callback: { onUpdateFrameInner() { order.push("callback"); } },
        _glenv: { device: { lost: false, beginFrame() {} }, invalidateStateCache() {} },
        _scene: scene,
    } );
    expect(() => Viewer.prototype._updateFrame.call(viewer)).toThrow(stop);
    expect(scene.updateGlobalClock).toHaveBeenCalledTimes(1);
    expect(scene.updateGlobalClock).toHaveBeenCalledWith(2.5);
    expect(order).toEqual(["clock", "callback", "atmosphere"]);
});


// アプリの onUpdateFrame は GL を直接呼べる。大気の LUT から後の描画がずれたキャッシュでバインドを省かないようにする
test("the viewer discards the GL state cache after the app callback and before the atmosphere", () => {
    const order = [];
    const stop = new Error("stop before WebGL");
    const viewer = withLogger( {
        _drawFrame: Viewer.prototype._drawFrame,
        _perf_monitor: {
            beginFrame() {},
            beginCpu() { order.push("atmosphere"); throw stop; },
        },
        _checkRenderingLost: () => false,
        _updateTime: () => 2.5,
        _requestNextFrame() {},
        _updateCanvasSize() {},
        _render_callback: { onUpdateFrameInner() { order.push("callback"); } },
        _glenv: { device: { lost: false, beginFrame() {} }, invalidateStateCache() { order.push("discard"); } },
        _scene: { updateGlobalClock() {} },
    } );
    expect(() => Viewer.prototype._updateFrame.call(viewer)).toThrow(stop);
    expect(order).toEqual(["callback", "discard", "atmosphere"]);
});
