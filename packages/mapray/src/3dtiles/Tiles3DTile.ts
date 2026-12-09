import Tiles3DContent from "./Tiles3DContent";
import Tiles3DMetadata from "./Tiles3DMetadata";
import Tiles3DTileset from "./Tiles3DTileset";


/**
 * 3D Tiles のタイル
 *
 * タイルツリー上の 1 タイルを表すインターフェース。
 *
 * @see {@link Tiles3DContent}
 */
interface Tiles3DTile {

    /**
     * 親タイル
     */
    readonly parent: Tiles3DTile | undefined;


    /**
     * 子タイル
     */
    readonly children: readonly Tiles3DTile[];


    /**
     * コンテンツ
     */
    readonly contents: readonly Tiles3DContent[];


    /**
     * このタイルを持つタイルセット
     */
    readonly tileset: Tiles3DTileset;


    /**
     * メタデータ
     */
    readonly metadata: Tiles3DMetadata | undefined;
}



export default Tiles3DTile;
