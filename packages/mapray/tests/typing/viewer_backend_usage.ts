// 実行はされず、api_typing_tests.js が tsc で型定義だけからコンパイルが通ることを確認する。
// 型エラーを期待する指示の行は、承認した形の外 (切り替え・"auto"・内部の対応表) が型定義に出ていないことを確かめる。

import mapray from "../../dist/es/@types/mapray";


/** Viewer.Option.backend の JSDoc どおり、WebGPU を指定して初期化の失敗を受け取る。 */
export async function openWithWebGPU( container: HTMLElement ): Promise<mapray.Viewer.Backend>
{
    const viewer = new mapray.Viewer( container, { backend: mapray.Viewer.Backend.WEBGPU } );
    try {
        await viewer.init_promise;
    }
    catch ( error ) {
        viewer.destroy();
    }
    const backend: mapray.Viewer.Backend = viewer.backend;
    return backend;
}


export function backendIsFixedAtConstruction( viewer: mapray.Viewer ): void
{
    // @ts-expect-error  構築後には切り替えない
    viewer.setBackend( mapray.Viewer.Backend.WEBGL2 );
    // @ts-expect-error  読み出し専用
    viewer.backend = mapray.Viewer.Backend.WEBGL2;
}


export function autoIsNotABackend( container: HTMLElement ): mapray.Viewer
{
    // @ts-expect-error  "auto" は無い
    return new mapray.Viewer( container, { backend: "auto" } );
}


export function deviceMappingIsHidden(): void
{
    // @ts-expect-error  gpu レイヤーへの対応表は内部のもの
    mapray.Viewer._toDeviceBackend;
}


/** WebGPU で読み込まれないメタデータの知らせから、どの点群かを受け取る。 */
export function pointCloudsWithoutMetadata( viewer: mapray.Viewer ): mapray.PointCloud[]
{
    const point_clouds: mapray.PointCloud[] = [];
    viewer.addEventListenerForLog( item => {
        if ( item.source === mapray.Viewer.LogSource.POINT_CLOUD && item.target instanceof mapray.PointCloud ) {
            point_clouds.push( item.target );
        }
    } );
    return point_clouds;
}


/** 点群が LogItem.target の型に含まれる (instanceof の絞り込みだけでは、含まれなくても通る)。 */
export function pointCloudIsALogTarget( point_cloud: mapray.PointCloud ): mapray.Viewer.LogItem["target"]
{
    return point_cloud;
}
