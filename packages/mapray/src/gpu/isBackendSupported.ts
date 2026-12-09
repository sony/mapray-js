/**
 * バックエンドが使えるか
 *
 * バックエンドで分岐する場所。デバイスを作る前に確かめる。
 *
 * @internal
 */

import Device from "./Device";
import WebGL2Device from "./webgl2/WebGL2Device";
import WebGPUDevice from "./webgpu/WebGPUDevice";


/**
 * `backend` のデバイスを作れそうか
 *
 * WebGPU はアダプタが取得できるか、WebGL2 はコンテキストが取れるかで答える。
 * `true` でもデバイスの取得が失敗することはある。
 *
 * @param backend - バックエンド
 */
export default async function isBackendSupported( backend: Device.Backend ): Promise<boolean>
{
    return backend === Device.Backend.WEBGPU ? await WebGPUDevice.hasAdapter()
                                              : WebGL2Device.isSupported();
}
