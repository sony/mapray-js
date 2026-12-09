// 実行はされず、api_typing_tests.js が tsc で型定義だけからコンパイルが通ることを確認する。
// 型エラーを期待する指示の行は、内部の関数が型定義に出ていないことを確かめる (出ると指示が余ってエラーになる)。

import mapray from "../../dist/es/@types/mapray";


/** Viewer.device_capabilities と applyAutoDeviceProfile の JSDoc どおり、初期化の後に能力を読んでプロファイルを当てる。 */
export async function applySuggestedProfile( viewer: mapray.Viewer ): Promise<mapray.DeviceProfile.Tier>
{
    await viewer.init_promise;
    const caps = viewer.device_capabilities;
    if ( caps.features.tiles3d.status !== mapray.DeviceProfile.FeatureStatus.UNSUPPORTED ) {
        viewer.applyAutoDeviceProfile();
    }
    return caps.tier;
}


/** 能力の判定は WebGL2 のコンテキストを引数に取るので、アプリには見せない。 */
export function detectorsAreHidden(): void
{
    // @ts-expect-error  能力は Viewer.device_capabilities から読む
    mapray.DeviceProfile.detectCapabilities;
    // @ts-expect-error  自動判定のプロファイルは Viewer.applyAutoDeviceProfile で当てる
    mapray.DeviceProfile.autoDetect;
}
