// 実行はされず、api_typing_tests.js が tsc で型定義だけからコンパイルが通ることを確認する。
// 型エラーを期待する指示の行は、内部のクラスのメンバーやオプションが型定義に出ていないことを確かめる (出ると指示が余ってエラーになる)。

import mapray from "../../dist/es/@types/mapray";


/** Scene.createTexture の JSDoc どおり、色のテクスチャを sRGB で作って材質に設定する。 */
export function setBaseColorImage(
    scene: mapray.Scene,
    material: mapray.PbrMaterial,
    image: HTMLImageElement,
): mapray.ModelTexture
{
    const texture = scene.createTexture( image, { srgb: true } );
    material.setBaseColorTexture( { texture } );
    return texture;
}


/** flip_y: false で作ったテクスチャの部分更新と、大きさ・破棄。 */
export function updateAndDispose( scene: mapray.Scene, pixels: Uint8Array ): number
{
    const texture = scene.createTexture( { data: pixels, width: 2, height: 2 }, { flip_y: false } );
    texture.updateSubImage( 0, 0, 1, 1, pixels.subarray( 0, 4 ) );
    const bytes = texture.byte_size;
    texture.dispose();
    return bytes;
}


/** GL の資源と内部のオプションは型定義から見えない。 */
export function internalsAreHidden( scene: mapray.Scene, material: mapray.PbrMaterial, image: HTMLImageElement ): void
{
    const texture = scene.createTexture( image );
    // @ts-expect-error  GL のテクスチャのハンドルは公開しない
    texture.handle;
    // @ts-expect-error  材質から取り出したテクスチャでも同じ
    material.base_color_texture?.texture.handle;
    // @ts-expect-error  大きさは読み出しだけ
    texture.byte_size = 0;
    // @ts-expect-error  GL の定数で指定するフィルタは渡せない
    scene.createTexture( image, { mag_filter: 0x2600 } );
    // @ts-expect-error  内部の用途の指定は渡せない
    scene.createTexture( image, { usage: "@@_Usage.ICON" } );
}
