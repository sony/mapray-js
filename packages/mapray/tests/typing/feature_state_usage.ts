// 実行はされず、api_typing_tests.js が tsc で型定義だけからコンパイルが通ることを確認する。
// setFeatureState の第 1 引数が index.ts 未 export の具象クラスだと、pick が返す Tiles3DContent を渡せず `as any` が要る。

import mapray from "../../dist/es/@types/mapray";


/** Tiles3DScene.setFeatureState の JSDoc に載せている用法そのもの。 */
export function applyHoverState(
    viewer: mapray.Viewer,
    scene: mapray.Tiles3DScene,
    screen_position: mapray.Vector2,
): void
{
    scene.setStyle( { color: "${state.hover} === true ? color('yellow') : color('#8fb7d6')" } );

    const result = viewer.pick( screen_position );
    if ( result?.category === mapray.Viewer.Category.TILES_3D &&
         result.tile_content && result.tile_feature_id !== undefined ) {
        scene.setFeatureState( result.tile_content, result.tile_feature_id, { hover: true } );
    }
}


/** feature_id を `number | [number, number]` に広げると、この分割代入が壊れる (既存の公開 API の破壊)。 */
export function readB3dFeatureId( result: mapray.Viewer.B3dScenePickResult ): number
{
    if ( !result.feature_id ) {
        return 0;
    }
    const [ lo, hi ] = result.feature_id;
    return hi * 0x100000000 + lo;
}


/** 解除と一括クリアも同じ型で書ける。 */
export function clearHoverState(
    scene: mapray.Tiles3DScene,
    content: mapray.Tiles3DContent,
    feature_id: number,
): void
{
    scene.setFeatureState( content, feature_id, null );
    scene.clearFeatureStates();
}


/** b3d_scene の宣言型は B3dScene なので、3D Tiles のシーンを相乗りさせると下の代入が型エラーになる。 */
export function readPickedScene( result: mapray.Viewer.PickResult ): string
{
    if ( result.category === mapray.Viewer.Category.B3D_SCENE ) {
        const scene: mapray.B3dScene | undefined = result.b3d_scene;
        const tiles3d_scene_is_absent: undefined = result.tiles3d_scene;
        const tile_content_is_absent: undefined = result.tile_content;
        return "b3d";
    }

    if ( result.category === mapray.Viewer.Category.TILES_3D ) {
        const scene: mapray.Tiles3DScene | undefined = result.tiles3d_scene;
        const b3d_scene_is_absent: undefined = result.b3d_scene;
        const feature_id_is_absent: undefined = result.feature_id;
        return "tiles3d";
    }

    return "other";
}
