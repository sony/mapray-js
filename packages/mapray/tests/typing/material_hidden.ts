// 実行はされず、api_typing_tests.js が tsc で型定義だけからコンパイルが通ることを確認する。
// 利用者が自作のマテリアルを持ち込む口は、点群の PointCloudMaterial の継承のほかは型定義に出さない。

import mapray from "../../dist/es/@types/mapray";


/** エンティティのマテリアルは公開しない。公開に戻すと、この行の @ts-expect-error が使われずにエラーになる。 */
// @ts-expect-error
export type HiddenEntityMaterial = mapray.EntityMaterial;


/** 線エンティティの基底は getLineMaterial の実装を要求しない。公開に戻すと、抽象メンバーを実装していないエラーになる。 */
export class ProbeLineEntity extends mapray.AbstractLineEntity {}


/** 多角形エンティティの基底は getMaterial の実装を要求しない。公開に戻すと、抽象メンバーを実装していないエラーになる。 */
export class ProbePolygonEntity extends mapray.AbstractPolygonEntity {}


/** 線エンティティのオプションに、頂点属性の指定は無い。公開に戻すと、この行の @ts-expect-error が使われずにエラーになる。 */
export const marker_option: mapray.MarkerLineEntity.Option = {
    // @ts-expect-error
    attribute_info: [],
};


/** マテリアルの基底は型の名前だけを公開する。値として公開に戻すと、この行の @ts-expect-error が使われずにエラーになる。 */
// @ts-expect-error
export class ProbeMaterial extends mapray.Material {}


/** 型の名前は書ける (PointCloudMaterial.populateShaderHooks を上書きするときの戻り値の型)。 */
export type HookOption = mapray.Material.ShaderHookOption;


/** マテリアルの基底は作れない。値として公開に戻すと、この行の @ts-expect-error が使われずにエラーになる。 */
export function constructMaterial(): unknown
{
    // @ts-expect-error
    return new mapray.Material();
}


/** 点群の箱の収集と描画のクラスと、RenderStage の深度テクスチャは公開しない。公開に戻すと、その行の @ts-expect-error が使われずにエラーになる。 */
export function renderInternalsAreHidden( stage: mapray.RenderStage ): void
{
    // @ts-expect-error
    mapray.PointCloudBoxCollector;
    // @ts-expect-error
    mapray.PointCloudBoxRenderObject;
    // @ts-expect-error
    stage.ground_depth_texture;
    // @ts-expect-error
    stage.structure_depth_texture;
    // @ts-expect-error
    stage.ground_and_structure_depth_texture;
}
