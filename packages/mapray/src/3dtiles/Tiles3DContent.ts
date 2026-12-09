import Tiles3DTile from "./Tiles3DTile";
import Tiles3DMetadata from "./Tiles3DMetadata";
import type Tiles3DStyle from "./style/Tiles3DStyle";


/**
 * 3D Tiles のタイルコンテンツ
 *
 * タイルが参照するコンテンツ (メッシュまたは外部タイルセット) を表すインターフェース。
 *
 * @see {@link Tiles3DTile}
 */
interface Tiles3DContent {

    /**
     * コンテンツ URI
     */
    readonly uri: string;


    /**
     * 著作権表示の文字列
     */
    readonly attribution: string;


    /**
     * このコンテンツを持つタイル
     */
    readonly tile: Tiles3DTile;


    /**
     * このコンテンツが属するグループのメタデータ
     */
    readonly group_metadata: Tiles3DMetadata | undefined;


    /**
     * b3dm の Batch Table JSON (3D Tiles 1.0)
     *
     * 持たない場合は `undefined` になる。
     */
    readonly batch_table: object | undefined;


    /**
     * b3dm の Batch Table バイナリ本体 (3D Tiles 1.0)
     *
     * 持たない場合は `undefined` になる。
     */
    readonly batch_table_binary: ArrayBuffer | undefined;


    /**
     * feature ID からプロパティを取得
     *
     * EXT_structural_metadata があればそちらから、無ければ b3dm の Batch Table
     * (JSON の列配列、または binary body を指す列) から解決する。
     *
     * 値の型は {@link Tiles3DStyle.Value}。VEC2・VEC3・VEC4 の値は数値の配列で返る。
     * 戻り値をそのまま {@link Tiles3DStyle.evaluate} に渡すと、VEC の値は描画のときと同じくベクトルとして評価される。
     * アプリケーションが作った数値の配列を渡したときは、ベクトルではなく配列として評価される。
     * 戻り値のオブジェクトは呼び出しごとに新しく作るが、VEC 以外の配列やオブジェクトの値は複製しないので、書き換えると元のデータも書き換わる。
     *
     * @param feature_id  pick 結果・_BATCHID・_FEATURE_ID_* のいずれかで得た feature ID
     */
    getFeatureProperties( feature_id: number ): Record<string, Tiles3DStyle.Value> | undefined;


    /**
     * コンテンツ単位のメタデータ
     */
    readonly metadata: Tiles3DMetadata | undefined;

}



export default Tiles3DContent;
