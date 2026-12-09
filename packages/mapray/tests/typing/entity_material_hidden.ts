// 実行はされず、api_typing_tests.js が tsc で型定義だけからコンパイルが通ることを確認する。
// 利用者がエンティティに自作のマテリアルを持ち込む口は、型定義に出さない。

import mapray from "../../dist/es/@types/mapray";


/** エンティティのマテリアルは公開しない。公開に戻すと、この行の @ts-expect-error が使われずにエラーになる。 */
// @ts-expect-error
export type HiddenEntityMaterial = mapray.EntityMaterial;


/** 線エンティティの基底は getLineMaterial の実装を要求しない。公開に戻すと、抽象メンバーを実装していないエラーになる。 */
export class ProbeLineEntity extends mapray.AbstractLineEntity {}


/** 多角形エンティティの基底は getMaterial の実装を要求しない。公開に戻すと、抽象メンバーを実装していないエラーになる。 */
export class ProbePolygonEntity extends mapray.AbstractPolygonEntity {}


/** 線エンティティの頂点属性の型は公開しない。公開に戻すと、この行の @ts-expect-error が使われずにエラーになる。 */
// @ts-expect-error
export type HiddenAttributeInfo = mapray.AbstractLineEntity.AttributeInfo;


/** 線エンティティのオプションに、頂点属性の指定は無い。公開に戻すと、この行の @ts-expect-error が使われずにエラーになる。 */
export const marker_option: mapray.MarkerLineEntity.Option = {
    // @ts-expect-error
    attribute_info: [],
};
