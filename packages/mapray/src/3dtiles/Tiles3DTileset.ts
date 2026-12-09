import { TileJson } from "./Tiles3DTypes";
import Tiles3DMetadata from "./Tiles3DMetadata";


/**
 * 3D Tiles のタイルセット
 *
 * tileset.json 1 つ分の情報 (properties・メタデータ・メタデータのクラス定義・グループ) を保持する。
 * 外部タイルセットを参照する場合はタイルセット毎に生成される。
 *
 * 外部タイルセットのメタデータのクラスは、ルートのタイルセットの `schema` から引く。
 *
 * @see {@link Tiles3DTile.tileset}
 */
class Tiles3DTileset {

    private _properties?: Record<string, unknown>;

    private _metadata?: Tiles3DMetadata;

    private _metadata_group: Array<Tiles3DMetadata | undefined>;

    private _metadata_classes: Map<string, Tiles3DMetadata.Class>;


    /**
     * @param tile  tileset.json の内容
     * @param parent  `tile` が外部タイルセットのとき、それを参照するタイルのタイルセット
     * @internal
     */
    constructor( tile: TileJson, parent?: Tiles3DTileset )
    {
        this._metadata_group = [];

        if ( parent ) {
            // 仕様: 外部タイルセットのクラスはルートの schema にも定義されていなければならない
            this._metadata_classes = parent._metadata_classes;
        }
        else {
            this._metadata_classes = new Map();

            const classes = tile.schema?.classes;

            if ( classes ) {
                const keys = Object.keys( classes );
                for ( const key of keys ) {
                    this._metadata_classes.set( key, classes[key] );
                }
            }
        }

        if ( tile.groups ) {
            // content.group は配列の添字なので、無効な group も位置を詰めずに残す
            for ( const group of tile.groups ) {
                this._metadata_group.push( this.createMetadata( group ) );
            }
        }

        this._properties = tile.properties;

        if ( tile.metadata ) {
            this._metadata = this.createMetadata( tile.metadata );
        }
    }


    /**
     * tileset.json の `properties`
     *
     * 定義が無い場合は `undefined` になる。
     */
    get properties(): Readonly<Record<string, unknown>> | undefined
    {
        return this._properties;
    }


    /**
     * グループメタデータを取得
     *
     * @param group_index  tileset.json の `groups` 内の位置
     */
    getGroupMetadata( group_index: number ): Tiles3DMetadata | undefined
    {
        return this._metadata_group[group_index];
    }


    /**
     * タイルセット自身のメタデータ
     */
    get metadata(): Tiles3DMetadata | undefined
    {
        return this._metadata;
    }


    /**
     * メタデータのクラス定義を名前で取得
     *
     * @param name  `schema.classes` のキー
     */
    getMetadataClass( name: string ): Tiles3DMetadata.Class | undefined
    {
        return this._metadata_classes.get( name );
    }


    /**
     * tileset.json の metadata をクラス定義と組にする
     *
     * クラスを解決できない metadata は undefined にする。
     *
     * @internal
     */
    createMetadata( metadata: TileJson.Metadata ): Tiles3DMetadata | undefined
    {
        const metadata_class = this._metadata_classes.get( metadata.class );
        if ( !metadata_class ) {
            return;
        }

        return { class: metadata_class, properties: metadata.properties };
    }

}



export default Tiles3DTileset;
