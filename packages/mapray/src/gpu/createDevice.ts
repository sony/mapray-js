/**
 * デバイスを作る
 *
 * バックエンドで分岐する場所。
 *
 * @internal
 */

import Device from "./Device";
import WebGL2Device from "./webgl2/WebGL2Device";
import WebGPUDevice from "./webgpu/WebGPUDevice";


/**
 * 指定されたアンチエイリアスから、デバイスに渡す方式を決める
 *
 * `"auto"` は、マルチサンプルが重い環境では FXAA、それ以外は MSAA にする。
 * - WebGPU: WebKit のブラウザはマルチサンプルの描画先でシェーダをサンプルごとに実行するので FXAA ({@link WebGPUDevice.presentsCanvasOnce})
 * - WebGL2: どの環境も MSAA。iPad (A16、iPadOS 27) の Safari で大気と HDR を有効にすると、FXAA では GPU が
 *   最も低いクロックのまま上がらず、1 フレームの GPU の処理が 2 倍ほど遅くなった (30 fps が 22 fps になった)。
 *   MSAA ではクロックが上がった。同じクロックなら FXAA のほうが軽いが、クロックはアプリから決められない
 *
 * WebKit の WebGPU では、`"msaa"` を指定しても FXAA になる。
 *
 * @param backend   - バックエンド
 * @param requested - 指定された方式
 */
export function resolveAntialias( backend: Device.Backend, requested: Device.Antialias | "auto" ): Device.Antialias
{
    if ( backend === Device.Backend.WEBGPU ) {
        if ( requested === "none" ) return "none";
        return ( requested === "fxaa" || WebGPUDevice.presentsCanvasOnce() ) ? "fxaa" : "msaa";
    }
    if ( requested === "auto" ) return "msaa";
    return requested;
}


/**
 * `canvas` に結び付いた `backend` のデバイスを作る
 *
 * WebGL2 は同期で作ったデバイスを返す。WebGPU はアダプタとデバイスの取得が非同期なので、取得を始める関数を返す
 * (呼ぶまで取得は始まらない)。
 *
 * @param backend - バックエンド
 * @param canvas  - レンダリングターゲットとするキャンバス
 * @param options - オプション
 *
 * @throws Error
 * WebGL2 が使えないとき。WebGPU が使えないときは、返した関数の `Promise` が例外で終わる
 */
export default function createDevice( backend: Device.Backend,
                                      canvas:  HTMLCanvasElement,
                                      options: Device.Option = {} ): Device | Device.Request
{
    return backend === Device.Backend.WEBGPU ? () => WebGPUDevice.create( canvas, options )
                                              : WebGL2Device.create( canvas, options );
}
