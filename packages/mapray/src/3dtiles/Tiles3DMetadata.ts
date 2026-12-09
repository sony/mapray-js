
/**
 * 3D Tiles のメタデータ
 *
 * タイル・コンテンツ・グループに付与されたメタデータ (3D Tiles 1.1 Metadata) を表す。
 * `properties` の内容は `class` が定義するプロパティ名をキーに持つ。
 *
 * @see {@link Tiles3DTile.metadata}
 * @see {@link Tiles3DContent.metadata}
 */
export interface Tiles3DMetadata {
    /** このメタデータのクラス定義 */
    readonly class: Tiles3DMetadata.Class;

    /** プロパティ値 (キーはクラスが定義するプロパティ名)。tileset.json で省略されていれば undefined */
    readonly properties?: Readonly<Record<string, unknown>>;
}



export namespace Tiles3DMetadata {



/**
 * メタデータのクラス定義
 *
 * tileset.json の `schema.classes` の 1 要素に対応する。どのフィールドも tileset.json で省略できる。
 */
export interface Class {
    /** クラス名 */
    readonly name?: string;

    /** クラスの説明 */
    readonly description?: string;

    /** プロパティの定義 (キーはプロパティ名) */
    readonly properties?: Readonly<Record<string, unknown>>;
}



} // namespace Tiles3DMetadata



export default Tiles3DMetadata;
