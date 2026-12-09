import { B3dDataset, Dataset, Dataset3D, DemDataset, PointCloudDataset, Scene, VectileDataset, TilesetDataset } from "./CloudApiModel";
import SceneLoader from "../SceneLoader";
import GeoJSON from "../GeoJSON";
import CloudApi from "./CloudApi";


/**
 * Version 2 で CloudApi へ接続するためのクラスです。
 * 使い方は継承元クラスの説明も参照。
 *
 * ```ts
 * const cloudApi = new mapray.cloud.CloudApiV2({
 *         tokenType: CloudApi.TokenType.API_KEY,
 *         token: "...",
 * });
 *
 * const cloudApi = new mapray.cloud.CloudApiV2( "..." );
 *
 * const datasets = await cloudApi.getDatasets();
 * // ...
 * ```
 */
class CloudApiV2 extends CloudApi {

    /**
     * 簡易呼び出しコンストラクタ
     *
     * アクセストークンかAPIキーを指定してオブジェクトを生成します。
     * {@link CloudApiV2.Option.tokenType|tokenType} は自動的に識別され、 {@link CloudApiV2.Option.basePath|basePath} はデフォルト値となります。
     * @experimental
     *
     * @param token アクセストークンかAPIキー
     */
    constructor( token: string );

    /**
     * オプションを指定してオブジェクトを生成
     * @param option オプション
     */
    constructor( option: CloudApiV2.Option );

    constructor( arg: string | CloudApiV2.Option )
    {
        const isArgOption = typeof arg !== "string";
        const option: CloudApiV2.Option = (
            isArgOption ? arg :
            { // arg is token
                tokenType: arg.startsWith( "oat." ) ? CloudApi.TokenType.ACCESS_TOKEN : CloudApi.TokenType.API_KEY,
                token: arg,
            }
        );
        super( 'v2', option.basePath,
            option.tokenType === CloudApi.TokenType.API_KEY ? 'x-api-key' : 'Authorization',
            option.tokenType === CloudApi.TokenType.API_KEY ? option.token : 'Bearer ' + option.token,
            option.allowedPaths,
        );
    }


    // RestAPI

    /**
     * データセットリストを取得します
     * @param page 取得する要素のページ番号
     * @param limit 1ページに含まれる要素数。最大100まで指定することができます。
     */
    override async getDatasets( page: number = 1, limit: number = 5 ): Promise<Dataset.Json[]>
    {
        return await this.get<Dataset.Json[]>( "datasets", [], { page, limit } );
    }

    /**
     * 登録されているデータセットの数を取得します
     */
    override async countDatasets(): Promise<Dataset.Count>
    {
        return await this.get<Dataset.Count>( "datasets", [ "count" ] );
    }

    /**
     * データセットを取得します。
     * @param datasetId
     */
    override async getDataset( datasetId: string ): Promise<Dataset.Json>
    {
        return await this.get<Dataset.Json>( "datasets", [ datasetId ], undefined );
    }

    /**
     * @internal
     * データセットを作成します。
     * @param name 名前
     * @param description 説明
     */
    override async createDataset( name: string, description: string ): Promise<Dataset.Json>
    {
        return await this.post<Dataset.Json>( "datasets", [], undefined, { name, description, srid: 4326, geoid: "EGM96_15" } );
    }

    /**
     * @internal
     * データセットを削除します。
     */
    override async deleteDataset( datasetId: string ): Promise<Dataset.Json>
    {
        return await this.delete<Dataset.Json>( "datasets", [ datasetId ] );
    }

    /**
     * GeoJSONの内容を取得します。
     * @param datasetId データセットID
     */
    override async getFeatures( datasetId: string ): Promise<GeoJSON.FeatureCollectionJson>
    {
        return await this.get<GeoJSON.FeatureCollectionJson>( "datasets", [ datasetId, "features" ] );
    }

    /**
     * @internal
     * GeoJSON要素をアップロード（挿入）します。
     * @param datasetId データセットID
     */
    override async insertFeature( datasetId: string, feature: CloudApi.FeatureRequestJson ): Promise<GeoJSON.FeatureJson>
    {
        return await this.post<GeoJSON.FeatureJson>( "datasets", [ datasetId, "features" ], undefined, feature );
    }

    /**
     * @internal
     * GeoJSON要素を更新（上書き）します。
     * @param featureId GeoJSON要素ID
     * @param feature GeoJSON要素
     */
    override async updateFeature( featureId: string, feature: GeoJSON.FeatureJson ): Promise<GeoJSON.FeatureJson>
    {
        return await this.patch<GeoJSON.FeatureJson>( "datasets", [ "features", featureId ], undefined, feature );
    }

    /**
     * @internal
     * GeoJSON要素を削除します。
     * @param featureId GeoJSON要素ID
     */
    override async deleteFeature( featureId: string ): Promise<GeoJSON.FeatureJson>
    {
        return await this.delete<GeoJSON.FeatureJson>( "datasets", [ "features", featureId ] );
    }

    /**
     * 3Dデータセットのリストを取得します。
     * @param page 取得する要素のページ番号
     * @param limit 1ページに含まれる要素数。最大100まで指定することができます。
     */
    override async get3DDatasets( page: number = 1, limit: number = 5 ): Promise<Dataset3D.Json[]>
    {
        return await this.get<Dataset3D.Json[]>( "3ddatasets", [ ], { page, limit } );
    }

    /**
     * 登録されている3Dデータセットの数を取得します
     */
    override async count3DDatasets(): Promise<Dataset3D.Count>
    {
        return await this.get<Dataset3D.Count>( "3ddatasets", [ "count" ] );
    }

    /**
     * @internal
     * 3Dデータセットを作成します。
     * @param name 名前
     * @param description 説明
     * @param option
     */
    override async create3DDataset( name: string, description: string, option: Dataset3D.RequestJson ): Promise<Dataset3D.Json>
    {
        const body = {
            name,
            description,
            path: option.path,
            srid: option.srid,
            x: option.x,
            y: option.y,
            z: option.z,
            src_file_type: option.src_file_type,
            dst_file_type: option.dst_file_type,
            extensions: option.extensions
        };
        return await this.post<Dataset3D.Json>( "3ddatasets", [ ], undefined, body );
    }

    /**
     * @internal
     * 3Dデータセットを更新します。
     * @param datasetId データセットId
     * @param name 名前
     * @param description 説明
     */
    override async update3DDataset( datasetId: string, name: string, description: string, option: Dataset3D.RequestJson ): Promise<Dataset3D.Json>
    {
        const body = {
            name,
            description,
            path: option.path,
            srid: option.srid,
            x: option.x,
            y: option.y,
            z: option.z,
            src_file_type: option.src_file_type,
            dst_file_type: option.dst_file_type,
            extensions: option.extensions
        };
        return await this.patch<Dataset3D.Json>( "3ddatasets", [ datasetId ], undefined, body );
    }

    /**
     * @internal
     * 3Dデータセットアップロード用URLを取得します。
     * @param datasetId データセットId
     */
    override async create3DDatasetUploadUrl( datasetId: string, fileInfo: Dataset3D.UploadFileInfo[] ): Promise<Dataset3D.UploadUrlInfo[]>
    {
        return await this.post<Dataset3D.UploadUrlInfo[]>( "3ddatasets", [ "uploads", datasetId ], undefined, fileInfo );
    }

    /**
     * @internal
     * 3DデータセットのConvertを開始します。
     * @param datasetId データセットId
     */
    override async convert3DDataset( datasetId: string ): Promise<Dataset3D.Json>
    {
        return await this.post<Dataset3D.Json>( "3ddatasets", [ "convert", datasetId ], undefined );
    }

    /**
     * @internal
     * 3DデータセットのConvertStatusを取得します。
     * @param datasetId データセットId
     */
    override async retrieve3DDatasetConvertStatus( datasetId: string ): Promise<Dataset3D.Json>
    {
        return await this.get<Dataset3D.Json>( "3ddatasets", [ "convert/status", datasetId ], undefined );
    }

    /**
     * @internal
     * 3Dデータセット情報を取得します。
     * データセットが保持するデータにアクセスするには、get3DDatasetScene()を利用します。
     * @param datasetId データセットId
     */
    override async get3DDataset( datasetId: string ): Promise<Dataset3D.Json>
    {
        return await this.get<Dataset3D.Json>( "3ddatasets", [ datasetId ], undefined );
    }

    /**
     * @internal
     * 3Dデータセットを削除します。
     * @param datasetId データセットId
     */
    override async delete3DDataset( datasetId: string ): Promise<Dataset3D.Json>
    {
        return await this.delete<Dataset3D.Json>( "3ddatasets", [ datasetId ] );
    }

    /**
     * 3Dデータセットに含まれる scene情報 を取得します。
     * @param datasetIds
     * @return シーンファイルの実体
     */
    override async get3DDatasetScene( datasetIds: string | string[] ): Promise<SceneLoader.SceneJson>
    {
        const datasetIdsText = Array.isArray(datasetIds) ? datasetIds.join(",") : datasetIds;
        const response = await this.get<SceneLoader.SceneJson>( "3ddatasets", [ "scene" ], { "3ddatasets_ids": datasetIdsText } );
        ( response.entity_list as ( SceneLoader.EntityJson & { index?: number | string } )[] ).forEach( entity => {
                const indexStr = String( entity.index );
                const index = parseInt( indexStr );
                if ( index.toString() !== indexStr ) {
                    throw new Error("Internal Error: ID couldn't be convert to 'number'");
                }
                entity.index = index;
        });
        return response;
    }

    /**
     * 点群データセットリストを取得します。
     * @param page 取得する要素のページ番号
     * @param limit 1ページに含まれる要素数。最大100まで指定することができます。
     */
    override async getPointCloudDatasets( page: number = 1, limit: number = 5 ): Promise<PointCloudDataset.Json[]>
    {
        return await this.get<PointCloudDataset.Json[]>( "pcdatasets", [ ], { page, limit } );
    }

    /**
     * 登録されている点群データセットの数を取得します
     */
    override async countPointCloudDatasets(): Promise<PointCloudDataset.Count>
    {
        return await this.get<PointCloudDataset.Count>( "pcdatasets", [ "count" ] );
    }

    /**
     * 点群データセットを取得します。
     * @param datasetId データセットId
     */
    override async getPointCloudDataset( datasetId: string ): Promise<PointCloudDataset.Json>
    {
        return await this.get<PointCloudDataset.Json>( "pcdatasets", [ datasetId ] );
    }

    /**
     * B3Dデータセットリストを取得します。
     * @param page 取得する要素のページ番号
     * @param limit 1ページに含まれる要素数。最大100まで指定することができます。
     */
    override async getB3dDatasets( page: number = 1, limit: number = 5 ): Promise<B3dDataset.Json[]>
    {
        return await this.get<B3dDataset.Json[]>( "b3ddatasets", [ ], { page, limit } );
    }

    /**
     * 登録されているB3Dデータセットの数を取得します
     */
    override async countB3dDatasets(): Promise<B3dDataset.Count>
    {
        return await this.get<B3dDataset.Count>( "b3ddatasets", [ "count" ] );
    }

    /**
     * B3Dデータセットを取得します。
     * @param datasetId データセットId
     */
    override async getB3dDataset( datasetId: string ): Promise<B3dDataset.Json>
    {
        return await this.get<B3dDataset.Json>( "b3ddatasets", [ datasetId ] );
    }

    /**
     * Demデータセットリストを取得します。
     * @param page 取得する要素のページ番号
     * @param limit 1ページに含まれる要素数。最大100まで指定することができます。
     */
    override async getDemDatasets( page: number = 1, limit: number = 5 ): Promise<DemDataset.Json[]>
    {
        return await this.get<DemDataset.Json[]>( "demdatasets", [ ], { page, limit } );
    }

    /**
     * 登録されているDemデータセットの数を取得します
     */
    override async countDemDatasets(): Promise<DemDataset.Count>
    {
        return await this.get<DemDataset.Count>( "demdatasets", [ "count" ] );
    }

    /**
     * Demデータセットを取得します。
     * @param datasetId データセットId
     */
    override async getDemDataset( datasetId: string ): Promise<DemDataset.Json>
    {
        return await this.get<DemDataset.Json>( "demdatasets", [ datasetId ] );
    }

    /**
     * シーンリストを取得します。
     * @param page 取得する要素のページ番号
     * @param limit 1ページに含まれる要素数。最大100まで指定することができます。
     */
    override async getScenes( page: number = 1, limit: number = 5 ): Promise<Scene.Json[]>
    {
        return await this.get<Scene.Json[]>( "scenes", [ ], { page, limit } );
    }

    /**
     * シーンを取得します。
     * @param sceneId シーンId
     */
    override async getScene( sceneId: string ): Promise<Scene.Json>
    {
        const response = await this.get<Scene.Json>( "scenes", [ sceneId ] );
        response.scene_file.position = [
            response.position.x,
            response.position.y,
            response.position.z,
        ];
        return response;
    }

    /**
     * シーンファイルを取得します。
     * @param sceneId シーンId
     */
    override async getSceneContent( sceneId: string ): Promise<SceneLoader.SceneJson>
    {
        return ( await this.getScene( sceneId ) ).scene_file;
    }

    /**
     * Vectileデータセットリストを取得します。
     * @param page 取得する要素のページ番号
     * @param limit 1ページに含まれる要素数。最大100まで指定することができます。
     */
    override async getVectileDatasets( page: number = 1, limit: number = 5 ): Promise<VectileDataset.Json[]>
    {
        return await this.get<VectileDataset.Json[]>( "vectiledatasets", [ ], { page, limit } );
    }

    /**
     * 登録されているVectileデータセットの数を取得します
     */
    override async countVectileDatasets(): Promise<VectileDataset.Count>
    {
        return await this.get<VectileDataset.Count>( "vectiledatasets", [ "count" ] );
    }

    /**
     * Vectileデータセットを取得します。
     * @param datasetId データセットId
     */
    override async getVectileDataset( datasetId: string ): Promise<VectileDataset.Json>
    {
        return await this.get<VectileDataset.Json>( "vectiledatasets", [ datasetId ] );
    }

    /**
     * @internal
     * Tilesetデータセット情報を取得します。
     * @param datasetId データセットId
     */
    override async getTilesetDataset( datasetId: string ): Promise<TilesetDataset.Json>
    {
        return await this.get<TilesetDataset.Json>( "tilesetdatasets", [ datasetId ], undefined );
    }

    /**
     * Tilesetデータセットリストを取得します。
     * @param page 取得する要素のページ番号
     * @param limit 1ページに含まれる要素数。最大100まで指定することができます。
     */
    override async getTilesetDatasets( page: number = 1, limit: number = 5 ): Promise<TilesetDataset.Json[]>
    {
        return await this.get<TilesetDataset.Json[]>( "tilesetdatasets", [ ], { page, limit } );
    }

    /**
     * 登録されているTilesetデータセットの数を取得します
     */
    override async countTilesetDatasets(): Promise<TilesetDataset.Count>
    {
        return await this.get<TilesetDataset.Count>( "tilesetdatasets", [ "count" ] );
    }
}



namespace CloudApiV2 {

export interface Option {
    /** Mapray CloudのURLを指定します。通常は省略します。 */
    basePath?: string;

    /**
     * basePath 以外にトークンを送り、リソースの参照を許可する URL。
     * origin が一致し、パスがその配下にある URL だけが対象になる。省略時は Mapray Cloud のホスト。
     * @internal
     */
    allowedPaths?: string[];

    /** Mapray Cloud で生成した Token を指定します。 */
    token: string;

    /** Token の種別( API_KEY / ACCESS_TOKEN )を指定します。 */
    tokenType: CloudApi.TokenType;
}

} // namespace CloudApi.CloudApiV2



export default CloudApiV2;
