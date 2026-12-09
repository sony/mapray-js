import { B3dDataset, Dataset, Dataset3D, DemDataset, PointCloudDataset, Scene, VectileDataset, TilesetDataset } from "./CloudApiModel";
import SceneLoader from "../SceneLoader";
import GeoJSON from "../GeoJSON";
import CloudApi from "./CloudApi";


/**
 * Version 1 で CloudApi へ接続するためのクラスです。
 * 使い方は継承元クラスの説明も参照。
 *
 * ```ts
 * const cloudApi = new mapray.cloud.CloudApiV1({
 *         userId: "...",
 *         token: "...",
 * });
 *
 * const datasets = await cloudApi.getDatasets();
 * // ...
 * ```
 */
class CloudApiV1 extends CloudApi {

    private _user_id: string;

    constructor( option: CloudApiV1.Option )
    {
        super( 'v1', option.basePath, 'x-api-key', option.token );
        this._user_id = option.userId;
    }


    // RestAPI

    /**
     * データセットリストを取得します
     * @param page 取得する要素のページ番号
     * @param limit 1ページに含まれる要素数。最大100まで指定することができます。
     */
    override async getDatasets( page: number = 1, limit: number = 5 ): Promise<Dataset.Json[]>
    {
        return await this.get<Dataset.Json[]>( "datasets", [ this._user_id ], { page, limit } );
    }

    /**
     * 登録されているデータセットの数を取得します
     */
    override async countDatasets(): Promise<Dataset.Count>
    {
        return await this.get<Dataset.Count>( "datasets", [ this._user_id, "count" ] );
    }

    /**
     * データセットを取得します。
     * @param datasetId
     */
    override async getDataset( datasetId: string ): Promise<Dataset.Json>
    {
        return await this.get<Dataset.Json>( "datasets", [ this._user_id, datasetId ], undefined );
    }

    /**
     * @internal
     * データセットを作成します。
     * @param name 名前
     * @param description 説明
     */
    override async createDataset( name: string, description: string ): Promise<Dataset.Json>
    {
        return await this.post<Dataset.Json>( "datasets", [ this._user_id ], undefined, { name, description, srid: 4326, geoid: "EGM96_15" } );
    }

    /**
     * @internal
     * データセットを削除します。
     */
    override async deleteDataset( datasetId: string ): Promise<Dataset.Json>
    {
        return await this.delete<Dataset.Json>( "datasets", [ this._user_id, datasetId ] );
    }

    /**
     * GeoJSONの内容を取得します。
     * @param datasetId データセットID
     */
    override async getFeatures( datasetId: string ): Promise<GeoJSON.FeatureCollectionJson>
    {
        return await this.get<GeoJSON.FeatureCollectionJson>( "datasets", [ this._user_id, datasetId, "features" ] );
    }

    /**
     * @internal
     * GeoJSON要素をアップロード（挿入）します。
     * @param datasetId データセットID
     */
    override async insertFeature( datasetId: string, feature: CloudApi.FeatureRequestJson ): Promise<GeoJSON.FeatureJson>
    {
        return await this.post<GeoJSON.FeatureJson>( "datasets", [ this._user_id, datasetId, "features" ], undefined, feature );
    }

    /**
     * @internal
     * GeoJSON要素を更新（上書き）します。
     * @param featureId GeoJSON要素ID
     * @param feature GeoJSON要素
     */
    override async updateFeature( featureId: string, feature: GeoJSON.FeatureJson ): Promise<GeoJSON.FeatureJson>
    {
        return await this.patch<GeoJSON.FeatureJson>( "datasets", [ this._user_id, "features", featureId ], undefined, feature );
    }

    /**
     * @internal
     * GeoJSON要素を削除します。
     * @param featureId GeoJSON要素ID
     */
    override async deleteFeature( featureId: string ): Promise<GeoJSON.FeatureJson>
    {
        return await this.delete<GeoJSON.FeatureJson>( "datasets", [ this._user_id, "features", featureId ] );
    }

    /**
     * 3Dデータセットのリストを取得します。
     * @param page 取得する要素のページ番号
     * @param limit 1ページに含まれる要素数。最大100まで指定することができます。
     */
    override async get3DDatasets( page: number = 1, limit: number = 5 ): Promise<Dataset3D.Json[]>
    {
        return await this.get<Dataset3D.Json[]>( "3ddatasets", [ this._user_id ], { page, limit } );
    }

    /**
     * 登録されている3Dデータセットの数を取得します
     */
    override async count3DDatasets(): Promise<Dataset3D.Count>
    {
        return await this.get<Dataset3D.Count>( "3ddatasets", [ this._user_id, "count" ] );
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
        return await this.post<Dataset3D.Json>( "3ddatasets", [ this._user_id ], undefined, body );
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
        return await this.patch<Dataset3D.Json>( "3ddatasets", [ this._user_id, datasetId ], undefined, body );
    }

    /**
     * @internal
     * 3Dデータセットアップロード用URLを取得します。
     * @param datasetId データセットId
     */
    override async create3DDatasetUploadUrl( datasetId: string, fileInfo: Dataset3D.UploadFileInfo[] ): Promise<Dataset3D.UploadUrlInfo[]>
    {
        return await this.post<Dataset3D.UploadUrlInfo[]>( "3ddatasets", [ this._user_id, "uploads", datasetId ], undefined, fileInfo );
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
        return await this.get<Dataset3D.Json>( "3ddatasets", [ this._user_id, datasetId ], undefined );
    }

    /**
     * @internal
     * 3Dデータセットを削除します。
     * @param datasetId データセットId
     */
    override async delete3DDataset( datasetId: string ): Promise<Dataset3D.Json>
    {
        return await this.delete<Dataset3D.Json>( "3ddatasets", [ this._user_id, datasetId ] );
    }

    /**
     * 3Dデータセットに含まれる scene情報 を取得します。
     * @param datasetIds
     * @return シーンファイルの実体
     */
    override async get3DDatasetScene( datasetIds: string | string[] ): Promise<SceneLoader.SceneJson>
    {
        const datasetIdsText = Array.isArray(datasetIds) ? datasetIds.join(",") : datasetIds;
        const response = await this.get<SceneLoader.SceneJson>( "3ddatasets", [ "scene", this._user_id ], { "3ddatasets_ids": datasetIdsText } );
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
        return await this.get<PointCloudDataset.Json[]>( "pcdatasets", [ this._user_id ], { page, limit } );
    }

    /**
     * 登録されている点群データセットの数を取得します
     */
    override async countPointCloudDatasets(): Promise<PointCloudDataset.Count>
    {
        return await this.get<PointCloudDataset.Count>( "pcdatasets", [ this._user_id, "count" ] );
    }

    /**
     * 点群データセットを取得します。
     * @param datasetId データセットId
     */
    override async getPointCloudDataset( datasetId: string ): Promise<PointCloudDataset.Json>
    {
        return await this.get<PointCloudDataset.Json>( "pcdatasets", [ this._user_id, datasetId ] );
    }

    /**
     * B3Dデータセットリストを取得します。
     * @param page 取得する要素のページ番号
     * @param limit 1ページに含まれる要素数。最大100まで指定することができます。
     */
    override async getB3dDatasets( page: number = 1, limit: number = 5 ): Promise<B3dDataset.Json[]>
    {
        return await this.get<B3dDataset.Json[]>( "b3ddatasets", [ this._user_id ], { page, limit } );
    }

    /**
     * 登録されているB3Dデータセットの数を取得します
     */
    override async countB3dDatasets(): Promise<B3dDataset.Count>
    {
        return await this.get<B3dDataset.Count>( "b3ddatasets", [ this._user_id, "count" ] );
    }

    /**
     * B3Dデータセットを取得します。
     * @param datasetId データセットId
     */
    override async getB3dDataset( datasetId: string ): Promise<B3dDataset.Json>
    {
        return await this.get<B3dDataset.Json>( "b3ddatasets", [ this._user_id, datasetId ] );
    }

    /**
     * Demデータセットリストを取得します。
     * @param page 取得する要素のページ番号
     * @param limit 1ページに含まれる要素数。最大100まで指定することができます。
     */
    override async getDemDatasets( page: number = 1, limit: number = 5 ): Promise<DemDataset.Json[]>
    {
        throw new Error("getDemDatasets is not supported in CloudApiV1");
    }

    /**
     * 登録されているDemデータセットの数を取得します
     */
    override async countDemDatasets(): Promise<DemDataset.Count>
    {
        return await this.get<DemDataset.Count>( "demdatasets", [ this._user_id, "count" ] );
    }

    /**
     * Demデータセットを取得します。
     * @param datasetId データセットId
     */
    override async getDemDataset( datasetId: string ): Promise<DemDataset.Json>
    {
        throw new Error("getDemDataset is not supported in CloudApiV1");
    }

    /**
     * @hidden CloudApiV1では非対応
     * シーンリストを取得します。
     * @param page 取得する要素のページ番号
     * @param limit 1ページに含まれる要素数。最大100まで指定することができます。
     */
    override async getScenes( page: number = 1, limit: number = 5 ): Promise<Scene.Json[]>
    {
        throw new Error("getScenes is not supported in CloudApiV1");
    }

    /**
     * @hidden CloudApiV1では非対応
     * シーンを取得します。
     * @param sceneId シーンId
     */
    override async getScene( sceneId: string ): Promise<Scene.Json>
    {
        throw new Error("getScene is not supported in CloudApiV1");
    }

    /**
     * @hidden CloudApiV1では非対応
     * シーンファイルを取得します。
     * @param sceneId シーンId
     */
    override async getSceneContent( sceneId: string ): Promise<SceneLoader.SceneJson>
    {
        throw new Error("getSceneContent is not supported in CloudApiV1");
    }

    /**
     * @hidden CloudApiV1では非対応
     * Vectileデータセットを取得します。
     * @param datasetId データセットId
     */
    override async getVectileDataset( datasetId: string ): Promise<VectileDataset.Json>
    {
        throw new Error("getVectile is not supported in CloudApiV1");
    }

    /**
     * @hidden CloudApiV1では非対応
     * Vectileデータセットリストを取得します。
     * @param page 取得する要素のページ番号
     * @param limit 1ページに含まれる要素数。最大100まで指定することができます。
     */
    override async getVectileDatasets( page: number, limit: number ): Promise<VectileDataset.Json[]>
    {
        throw new Error("Internal Error: This API is not supported.");
    }

    /**
     * 登録されているVectileデータセットの数を取得します
     */
    override async countVectileDatasets(): Promise<VectileDataset.Count>
    {
        throw new Error("Internal Error: This API is not supported.");
    }

    /**
     * Tilesetデータセットを取得します。
     * @param datasetId データセットId
     */
    override async getTilesetDataset( datasetId: string ): Promise<TilesetDataset.Json>
    {
        throw new Error("Internal Error: This API is not supported.");
    }

    /**
     * Tilesetデータセットリストを取得します。
     * @param page 取得する要素のページ番号
     * @param limit 1ページに含まれる要素数。最大100まで指定することができます。
     */
    override async getTilesetDatasets( page: number = 1, limit: number = 5 ): Promise<TilesetDataset.Json[]>
    {
        throw new Error("Internal Error: This API is not supported.");
    }

    /**
     * 登録されているTilesetデータセットの数を取得します
     */
    override async countTilesetDatasets(): Promise<TilesetDataset.Count>
    {
        throw new Error("Internal Error: This API is not supported.");
    }
}



namespace CloudApiV1 {

export interface Option {
    /** Mapray CloudのURLを指定します。通常は省略します。 */
    basePath?: string;

    /** Mapray Cloud アカウントの User ID を指定します。 */
    userId: string;

    /** Mapray Cloud で生成した Token を指定します。 */
    token: string;
}

} // namespace CloudApiV1



export default CloudApiV1;
