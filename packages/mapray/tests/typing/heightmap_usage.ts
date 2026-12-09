// 実行はされず、api_typing_tests.js が tsc で型定義だけからコンパイルが通ることを確認する。
// heightmap の表示設定は GLEnv を渡さずにエンティティだけで書ける。

import mapray from "../../dist/es/@types/mapray";


/** examples/heightmap の用法そのもの。 */
export function setUpContour( viewer: mapray.Viewer, colors: mapray.Vector4[] ): mapray.RastermapTilesPolygonEntity
{
    const entity = new mapray.RastermapTilesPolygonEntity( viewer.scene );
    entity.setColorTable( colors, 0.0, 400.0, mapray.RastermapTilesPolygonEntity.ColorTableMode.LINEAR );
    entity.setGridVisibility( false );
    entity.setAlphaEnabled( true );
    return entity;
}


/** モードは型として基底の namespace から書ける。 */
export function switchMode( entity: mapray.AbstractRastermapTilesPolygonEntity, step: boolean, colors: mapray.Vector4[] ): boolean
{
    const mode: mapray.AbstractRastermapTilesPolygonEntity.ColorTableMode = step
        ? mapray.AbstractRastermapTilesPolygonEntity.ColorTableMode.STEP
        : "linear";
    entity.setColorTable( colors, -10.0, 10.0, mode );
    return entity.grid_visibility && entity.alpha_enabled;
}


/** 材質は公開しない。公開に戻すと、この行の @ts-expect-error が使われずにエラーになる。 */
// @ts-expect-error
export type HiddenMaterial = mapray.RastermapTilesPolygonMaterial;


/** アニメーションのエンティティも同じ口を持つ。 */
export function setUpAnimation( viewer: mapray.Viewer ): void
{
    const entity = new mapray.RastermapTilesPolygonAnimationEntity( viewer.scene );
    entity.setGridVisibility( true );
    entity.setAlphaEnabled( false );
}
