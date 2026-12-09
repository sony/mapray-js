import HTTP from "../HTTP";
import { Dataset, Dataset3D, PointCloudDataset, B3dDataset, DemDataset, Scene, VectileDataset, TilesetDataset } from "./CloudApiModel";
import Resource from "../Resource";
import SceneLoader from "../SceneLoader";
import { DatasetResource, DatasetFeaturesResource, Dataset3DResource, Dataset3DSceneResource, PointCloudDatasetResource, B3dDatasetResource, DemDatasetResource, DefaultDemResource, SceneResource, VectileDatasetResource, TilesetDatasetResource } from "./CloudApiResource";
import GeoJSON from "../GeoJSON";
import { cfa_assert } from "../util/assertion";
import { MAPRAY_JS_VERSION } from "../Version";



/**
 * Mapray Cloudへアクセスするためのクラスです。
 *
 * このクラスを利用するには事前にMapray Cloudアカウントを作成する必要があります。
 * [https://cloud.mapray.com](https://cloud.mapray.com/) からサインアップすることができます。
 *
 * 事前に下記の情報を調べておきます。
 *
 * - User ID:<br>
 *   Mapray Cloudの[ユーザー情報ページ](https://cloud.mapray.com/settings)から確認します。
 *   右上メニューのAccountメニューからこのページを開くことができます。
 *
 * - Token:<br>
 *   Mapray Cloudの[Tokenページ](https://cloud.mapray.com/dashboard)でトークンを作成します。
 *   上部のTokensタブからこのページを開くことができます。
 *
 * - データセット等のID:<br>
 *   Mapray Cloudへデータをアップロードし、そのデータを使用するには、[データセットページ](https://cloud.mapray.com/datasetslist)
 *   からGeoJsonやglTFデータをアップロードしておき、アップロードしたデータのIDを確認します。
 *
 * MaprayCloudバージョンごとに具象クラスが定義されています。
 * 利用するバージョンのクラスを利用します。
 *
 * | Version | Class           |
 * |---------|-----------------|
 * | v1      | {@link CloudApiV1 mapray.cloud.CloudApiV1} |
 * | v2      | {@link CloudApiV2 mapray.cloud.CloudApiV2} |
 *
 * MaprayCloudへアクセスする関数は下記のように分類されます。
 *
 * - `get***AsResource()`:<br>
 *     Maprayの各種ローダは、Resourceクラスを受け取るようになっています。{@link mapray.GeoJSONLoader}
 *
 * - `load***()`:<br>
 *    適切なクラスのインスタンスを返却します。
 *
 * - `get***()`:<br>
 *     最も低レベルのAPI呼び出しを行う。返却値はJSONです。
 */
abstract class CloudApi {

    public readonly version: string;
    public readonly basePath: string;
    public readonly allowedPaths?: string[];

    private _header_key: string;
    private _header_value: string;
    private _trusted_urls: string[];

    /**
     * @param version 
     * @param basePath 
     * @param header_key header key for cloud api
     * @param header_value header value for cloud api
     */
    constructor( version: string, basePath: string | undefined, header_key: string, header_value:string, allowedPaths?: string[] )
    {
        this.version = version;
        this.basePath = !basePath ? DEFAULT_BASE_PATH:
                        basePath.endsWith("/") ? basePath.slice(0, -1):
                        basePath;
        this.allowedPaths = allowedPaths;
        this._header_key = header_key;
        this._header_value = header_value;
        this._trusted_urls = [ this.basePath, ...( allowedPaths ?? MAPRAY_URLS ) ];
    }


    /**
     * url が basePath または allowedPaths (省略時は Mapray Cloud のホスト) の配下にあるかを判定します。
     * @internal
     */
    isTrustedUrl( url: string ): boolean
    {
        return this._trusted_urls.some( trusted_url => isUrlUnder( url, trusted_url ) );
    }


    // Dataset, 3DDataset, PointCloudDataset

    /**
     * データセットのリストを取得します。
     * ページごとにデータセットリストを取得します。
     *
     * @param page 取得する要素のページ番号
     * @param limit 1ページに含まれる要素数。最大100まで指定することができます。
     * @return データセットの配列
     */
    async loadDatasets( page: number = 1, limit: number = 5 ): Promise<Dataset[]>
    {
        const datasets_json = await this.getDatasets( page, limit );
        return datasets_json.map( (dataset_json: Dataset.Json) => Dataset.createFromJson( this, dataset_json ) );
    }

    /**
     * 指定したIDのデータセットを取得します。
     * @param datasetId データセットのID
     * @return データセット
     */
    async loadDataset( datasetId: string ): Promise<Dataset>
    {
        const dataset_json = await this.getDataset( datasetId );
        return Dataset.createFromJson( this, dataset_json );
    }

    /**
     * 3Dデータセットのリストを取得します。
     * ページごとにデータセットリストを取得します。
     * @param page 取得する要素のページ番号
     * @param limit 1ページに含まれる要素数。最大100まで指定することができます。
     * @return 3Dデータセットの配列
     */
    async load3DDatasets( page: number = 1, limit: number = 5 ): Promise<Dataset3D[]>
    {
        const datasets_json = await this.get3DDatasets( page, limit );
        return datasets_json.map( (dataset_json: Dataset3D.Json) => Dataset3D.createFromJson( this, dataset_json ) );
    }

    /**
     * 指定したIDの3Dデータセットを取得します。
     * @param datasetId
     * @return 3Dデータセット
     */
    async load3DDataset( datasetId: string ): Promise<Dataset3D>
    {
        const dataset_json = await this.get3DDataset( datasetId );
        return Dataset3D.createFromJson( this, dataset_json )
    }

    /**
     * 点群データセットのリストを取得します。
     * ページごとにデータセットリストを取得します。
     * @param page 取得する要素のページ番号
     * @param limit 1ページに含まれる要素数。最大100まで指定することができます。
     * @return 点群データセットの配列
     */
    async loadPointCloudDatasets( page: number = 1, limit: number = 5 )
    {
        const datasets_json = await this.getPointCloudDatasets( page, limit );
        return datasets_json.map( (dataset_json: PointCloudDataset.Json) => PointCloudDataset.createFromJson( this, dataset_json ) );
    }

    /**
     * 指定したIDの点群データセットを取得します。
     * @param datasetId データセットID
     * @return 点群データセット
     */
    async loadPointCloudDataset( datasetId: string )
    {
        const dataset_json = await this.getPointCloudDataset( datasetId );
        return PointCloudDataset.createFromJson( this, dataset_json );
    }

    /**
     * B3Dデータセットのリストを取得します。
     * ページごとにデータセットリストを取得します。
     * @param page 取得する要素のページ番号
     * @param limit 1ページに含まれる要素数。最大100まで指定することができます。
     * @return B3Dデータセットの配列
     */
    async loadB3dDatasets( page: number = 1, limit: number = 5 )
    {
        const datasets_json = await this.getB3dDatasets( page, limit );
        return datasets_json.map( (dataset_json: B3dDataset.Json) => B3dDataset.createFromJson( this, dataset_json ) );
    }

    /**
     * 指定したIDのB3Dデータセットを取得します。
     * @param datasetId データセットID
     * @return B3Dデータセット
     */
    async loadB3dDataset( datasetId: string )
    {
        const dataset_json = await this.getB3dDataset( datasetId );
        return B3dDataset.createFromJson( this, dataset_json );
    }

    /**
     * Demデータセットのリストを取得します。
     * ページごとにデータセットリストを取得します。
     * @param page 取得する要素のページ番号
     * @param limit 1ページに含まれる要素数。最大100まで指定することができます。
     * @return Demデータセットの配列
     */
    async loadDemDatasets( page: number = 1, limit: number = 5 )
    {
        const datasets_json = await this.getDemDatasets( page, limit );
        return datasets_json.map( (dataset_json: DemDataset.Json) => DemDataset.createFromJson( this, dataset_json ) );
    }

    /**
     * 指定したIDのDemデータセットを取得します。
     * @param datasetId データセットID
     * @return Demデータセット
     */
    async loadDemDataset( datasetId: string )
    {
        const dataset_json = await this.getDemDataset( datasetId );
        return DemDataset.createFromJson( this, dataset_json );
    }

    /**
     * シーンのリストを取得します。
     * ページごとにシーンリストを取得します。
     * 
     * CloudApiV2でのみ対応しています。
     * @param page 取得する要素のページ番号
     * @param limit 1ページに含まれる要素数。最大100まで指定することができます。
     * @return シーンの配列
     */
    async loadScenes( page: number = 1, limit: number = 5 ): Promise<Scene[]>
    {
        const scenes_json = await this.getScenes( page, limit );
        return scenes_json.map( (scene_json: Scene.Json) => Scene.createFromJson( this, scene_json ) );
    }

    /**
     * 指定したIDのシーンを取得します。
     * 
     * CloudApiV2でのみ対応しています。
     * @param sceneId シーンのID
     * @return シーン
     */
    async loadScene( sceneId: string ): Promise<Scene>
    {
        const scene_json = await this.getScene( sceneId );
        return Scene.createFromJson( this, scene_json );
    }

    /**
     * Vectileデータセットのリストを取得します。
     * ページごとにデータセットリストを取得します。
     * @param page 取得する要素のページ番号
     * @param limit 1ページに含まれる要素数。最大100まで指定することができます。
     * @return Vectileデータセットの配列
     */
    async loadVectileDatasets( page: number = 1, limit: number = 5 )
    {
        const datasets_json = await this.getVectileDatasets( page, limit );
        return datasets_json.map( (dataset_json: VectileDataset.Json) => VectileDataset.createFromJson( this, dataset_json ) );
    }

    /**
     * 指定したIDのVectileデータセットのスタイルリストを取得します。
     *
     * CloudApiV2でのみ対応しています。
     * @param datasetId データセットID
     * @return Vectileデータセットのスタイルリスト
     * @experimental
     */
    async loadVectileDatasetStyles( datasetId: string ): Promise<VectileDataset.Style[]>
    {
        const res = this.getVectileDatasetAsResource( datasetId );
        return await res.loadStyles();
    }

    /**
     * 指定したIDのVectileデータセットのメタデータを取得します。
     *
     * CloudApiV2でのみ対応しています。
     * @param datasetId データセットID
     * @return Vectileデータセットのメタデータ
     * @experimental
     */
    async loadVectileDatasetMetadata( datasetId: string ): Promise<VectileDataset.MetaData>
    {
        const res = this.getVectileDatasetAsResource( datasetId );
        return await res.loadMetadata();
    }

    /**
     * Tilesetデータセットのリストを取得します。
     * ページごとにデータセットリストを取得します。
     * @param page 取得する要素のページ番号
     * @param limit 1ページに含まれる要素数。最大100まで指定することができます。
     * @return Tilesetデータセットの配列
     */
    async loadTilesetDatasets( page: number = 1, limit: number = 5 )
    {
        const datasets_json = await this.getTilesetDatasets( page, limit );
        return datasets_json.map( (dataset_json: TilesetDataset.Json) => TilesetDataset.createFromJson( this, dataset_json ) );
    }

    /**
     * 指定したIDのTilesetデータセットを取得します。
     * @param datasetId データセットID
     * @return Tilesetデータセット
     */
    async loadTilesetDataset( datasetId: string )
    {
        const dataset_json = await this.getTilesetDataset( datasetId );
        return TilesetDataset.createFromJson( this, dataset_json );
    }


    // Resources

    /**
     * 指定したIDのデータセットをリソースとして取得します。
     * @param datasetId データセットID
     * @return データセットのリソース
     */
    getDatasetAsResource( datasetId: string ): DatasetResource
    {
        return new DatasetResource( this, datasetId );
    }

    /**
     * 指定したIDのデータセットを Feature リソースとして取得します。
     * @param datasetId データセットID
     * @return データセットの Feature リソース
     */
    getDatasetFeaturesAsResource( datasetId: string ): DatasetFeaturesResource
    {
        return new DatasetFeaturesResource( this, datasetId );
    }

    /**
     * 指定したIDの3Dデータセットをリソースとして取得します。
     * @param datasetId データセットID
     * @return 3Dデータセットのリソース
     */
    get3DDatasetAsResource( datasetId: string ): Dataset3DResource
    {
        return new Dataset3DResource( this, datasetId );
    }

    /**
     * 指定したIDの3Dデータセットのシーンファイルをリソースとして取得します。
     * @param datasetId データセットIDのリスト
     * @return 3Dデータセットのシーンファイルのリソース
     * @internal
     */
    get3DDatasetsSceneAsResource( datasetIds: string[] ): Dataset3DSceneResource
    {
        return new Dataset3DSceneResource( this, datasetIds );
    }

    /**
     * 指定したIDの点群データセットの定義ファイルをリソースとして取得します。
     * @param datasetId データセットID
     * @return 点群データのリソース
     */
    getPointCloudDatasetAsResource( datasetId: string ): PointCloudDatasetResource
    {
        return new PointCloudDatasetResource( this, datasetId );
    }

    /**
     * 指定したIDのB3Dデータセットの定義ファイルをリソースとして取得します。
     * @param datasetId データセットID
     * @return B3Dデータのリソース
     */
    getB3dDatasetAsResource( datasetId: string ): B3dDatasetResource
    {
        return new B3dDatasetResource( this, datasetId );
    }

    /**
     * 指定したIDのDemデータセットの定義ファイルをリソースとして取得します。
     * @param datasetId データセットID
     * @return Demデータのリソース
     */
    getDemDatasetAsResource( datasetId: string ): DemDatasetResource
    {
        return new DemDatasetResource( this, datasetId );
    }

    /**
     * デフォルトのDemデータをリソースとして取得します。
     *
     * `id` を省略すると対応している最新のDemデータを取得します。
     *
     * @param id データID
     * @return デフォルトDemデータのリソース
     */
    getDefaultDemAsResource( id?: string ): Resource
    {
        const demBasePath = this.basePath === DEFAULT_BASE_PATH ? DEFAULT_TILE_PATH : this.basePath;
        return new DefaultDemResource( this, demBasePath + "/dem/" + ( id ? id + "/" : "" ) );
    }

    /**
     * 指定したIDのシーンのシーンファイルをリソースとして取得します。
     * 
     * CloudApiV2でのみ対応しています。
     * @param sceneId シーンID
     * @return シーンのリソース
     */
     getSceneAsResource( sceneId: string ): SceneResource
     {
         return new SceneResource( this, sceneId );
     }

    /**
     * 指定したIDのVectileデータセットをリソースとして取得します。
     *
     * CloudApiV2でのみ対応しています。
     * @param datasetId データセットID
     * @return Vectileデータセットのリソース
     */
    getVectileDatasetAsResource( datasetId: string ): VectileDatasetResource
    {
        return new VectileDatasetResource( this, datasetId );
    }

    /**
     * 指定したIDのTilesetデータセットの定義ファイルをリソースとして取得します。
     * @param datasetId データセットID
     * @return Tilesetデータのリソース
     */
    getTilesetDatasetAsResource( datasetId: string ): TilesetDatasetResource
    {
        return new TilesetDatasetResource( this, datasetId );
    }


    // RestAPI

    /**
     * データセットリストを取得します
     * @param page 取得する要素のページ番号
     * @param limit 1ページに含まれる要素数。最大100まで指定することができます。
     */
    abstract getDatasets( page: number, limit: number ): Promise<Dataset.Json[]>;

    /**
     * 登録されているデータセットの数を取得します
     */
    abstract countDatasets(): Promise<Dataset.Count>;

    /**
     * データセットを取得します。
     * @param datasetId
     */
    abstract getDataset( datasetId: string ): Promise<Dataset.Json>;

    /**
     * @internal
     * データセットを作成します。
     * @param name 名前
     * @param description 説明
     */
    abstract createDataset( name: string, description: string ): Promise<Dataset.Json>;

    /**
     * @internal
     * データセットを削除します。
     */
    abstract deleteDataset( datasetId: string ): Promise<Dataset.Json>;

    /**
     * GeoJSONの内容を取得します。
     * @param datasetId データセットID
     */
    abstract getFeatures( datasetId: string ): Promise<GeoJSON.FeatureCollectionJson>;

    /**
     * @internal
     * GeoJSON要素をアップロード（挿入）します。
     * @param datasetId データセットID
     */
    abstract insertFeature( datasetId: string, feature: CloudApi.FeatureRequestJson ): Promise<GeoJSON.FeatureJson>;

    /**
     * @internal
     * GeoJSON要素を更新（上書き）します。
     * @param featureId GeoJSON要素ID
     * @param feature GeoJSON要素
     */
    abstract updateFeature( featureId: string, feature: GeoJSON.FeatureJson ): Promise<GeoJSON.FeatureJson>;

    /**
     * @internal
     * GeoJSON要素を削除します。
     * @param featureId GeoJSON要素ID
     */
     abstract deleteFeature( featureId: string ): Promise<GeoJSON.FeatureJson>;

    /**
     * 3Dデータセットのリストを取得します。
     * @param page 取得する要素のページ番号
     * @param limit 1ページに含まれる要素数。最大100まで指定することができます。
     */
    abstract get3DDatasets( page: number, limit: number ): Promise<Dataset3D.Json[]>;

    /**
     * 登録されている3Dデータセットの数を取得します
     */
    abstract count3DDatasets(): Promise<Dataset3D.Count>;

    /**
     * @internal
     * 3Dデータセットを作成します。
     * @param name 名前
     * @param description 説明
     * @param option
     */
    abstract create3DDataset( name: string, description: string, option: Dataset3D.RequestJson ): Promise<Dataset3D.Json>;

    /**
     * @internal
     * 3Dデータセットを更新します。
     * @param datasetId データセットId
     * @param name 名前
     * @param description 説明
     */
    abstract update3DDataset( datasetId: string, name: string, description: string, option: Dataset3D.RequestJson ): Promise<Dataset3D.Json>;

    /**
     * @internal
     * 3Dデータセットアップロード用URLを取得します。
     * @param datasetId データセットId
     */
    abstract create3DDatasetUploadUrl( datasetId: string, fileInfo: Dataset3D.UploadFileInfo[] ): Promise<Dataset3D.UploadUrlInfo[]>;

    /**
     * @internal
     * 3DデータセットのConvertを開始します。
     * @param datasetId データセットId
     */
    abstract convert3DDataset( datasetId: string ): Promise<Dataset3D.Json>;

    /**
     * @internal
     * 3DデータセットのConvertStatusを取得します。
     * @param datasetId データセットId
     */
    abstract retrieve3DDatasetConvertStatus( datasetId: string ): Promise<Dataset3D.Json>;

    /**
     * @internal
     * 3Dデータセット情報を取得します。
     * データセットが保持するデータにアクセスするには、get3DDatasetScene()を利用します。
     * @param datasetId データセットId
     */
    abstract get3DDataset( datasetId: string ): Promise<Dataset3D.Json>;

    /**
     * @internal
     * 3Dデータセットを削除します。
     * @param datasetId データセットId
     */
    abstract delete3DDataset( datasetId: string ): Promise<Dataset3D.Json>;

    /**
     * 3Dデータセットに含まれる scene情報 を取得します。
     * @param datasetIds
     * @return シーンファイルの実体
     */
    abstract get3DDatasetScene( datasetIds: string | string[] ): Promise<SceneLoader.SceneJson>;

    /**
     * 点群データセットリストを取得します。
     * @param page 取得する要素のページ番号
     * @param limit 1ページに含まれる要素数。最大100まで指定することができます。
     */
    abstract getPointCloudDatasets( page: number, limit: number ): Promise<PointCloudDataset.Json[]>;

    /**
     * 登録されている点群データセットの数を取得します
     */
    abstract countPointCloudDatasets(): Promise<PointCloudDataset.Count>;

    /**
     * 点群データセットを取得します。
     * @param datasetId データセットId
     */
    abstract getPointCloudDataset( datasetId: string ): Promise<PointCloudDataset.Json>;

     /**
     * B3Dデータセットリストを取得します。
     * @param page 取得する要素のページ番号
     * @param limit 1ページに含まれる要素数。最大100まで指定することができます。
     */
    abstract getB3dDatasets( page: number, limit: number ): Promise<B3dDataset.Json[]>;

    /**
     * 登録されているB3Dデータセットの数を取得します
     */
    abstract countB3dDatasets(): Promise<B3dDataset.Count>;

    /**
     * B3Dデータセットを取得します。
     * @param datasetId データセットId
     */
    abstract getB3dDataset( datasetId: string ): Promise<B3dDataset.Json>;

     /**
     * Demデータセットリストを取得します。
     * @param page 取得する要素のページ番号
     * @param limit 1ページに含まれる要素数。最大100まで指定することができます。
     */
    abstract getDemDatasets( page: number, limit: number ): Promise<DemDataset.Json[]>;

    /**
     * 登録されているDemデータセットの数を取得します
     */
    abstract countDemDatasets(): Promise<DemDataset.Count>;

    /**
     * Demデータセットを取得します。
     * @param datasetId データセットId
     */
    abstract getDemDataset( datasetId: string ): Promise<DemDataset.Json>;

    /**
     * シーンリストを取得します。
     * 
     * CloudApiV2でのみ対応しています。
     * @param page 取得する要素のページ番号
     * @param limit 1ページに含まれる要素数。最大100まで指定することができます。
     */
    abstract getScenes( page: number, limit: number ): Promise<Scene.Json[]>;

    /**
     * シーンを取得します。
     * 
     * CloudApiV2でのみ対応しています。
     * @param sceneId シーンId
     */
    abstract getScene( sceneId: string ): Promise<Scene.Json>;

    /**
     * シーンファイルを取得します。
     * 
     * CloudApiV2でのみ対応しています。
     * @param sceneId シーンId
     */
    abstract getSceneContent( sceneId: string ): Promise<SceneLoader.SceneJson>;

    /**
     * Vectileデータセットを取得します。
     *
     * CloudApiV2でのみ対応しています。
     * @param datasetId データセットId
     */
    abstract getVectileDataset( datasetId: string ): Promise<VectileDataset.Json>;


    /**
     * Vectileリストを取得します。
     *
     * CloudApiV2でのみ対応しています。
     * @param page 取得する要素のページ番号
     * @param limit 1ページに含まれる要素数。最大100まで指定することができます。
     */
    abstract getVectileDatasets( page: number, limit: number ): Promise<VectileDataset.Json[]>;

    /**
     * 登録されているVectileデータセットの数を取得します
     */
    abstract countVectileDatasets(): Promise<VectileDataset.Count>;

    /**
     * Tilesetデータセットを取得します。
     * @param datasetId データセットId
     */
    abstract getTilesetDataset( datasetId: string ): Promise<TilesetDataset.Json>;

    /**
     * Tilesetデータセットリストを取得します。
     * @param page 取得する要素のページ番号
     * @param limit 1ページに含まれる要素数。最大100まで指定することができます。
     */
    abstract getTilesetDatasets( page: number, limit: number ): Promise<TilesetDataset.Json[]>;

    /**
     * 登録されているTilesetデータセットの数を取得します
     */
    abstract countTilesetDatasets(): Promise<TilesetDataset.Count>;



    /**
     * 低レベルAPI。このクラスの別関数から呼び出される。
     */
    protected async get<T>( api: string, args: string[], query?: HTTP.Query, option={} ): Promise<T>
    {
        return await this.fetchAPI( HTTP.METHOD.GET, api, args, query, undefined, option );
    }

    /**
     * 低レベルAPI。このクラスの別関数から呼び出される。
     */
    protected async post<T>( api: string, args: string[], query?: HTTP.Query, body?: HTTP.Body, option={} ): Promise<T>
    {
        return await this.fetchAPI( HTTP.METHOD.POST, api, args, query, body, option );
    }

    /**
     * 低レベルAPI。このクラスの別関数から呼び出される。
     */
    protected async patch<T>( api: string, args: string[], query?: HTTP.Query, body?: HTTP.Body, option={} ): Promise<T>
    {
        return await this.fetchAPI( HTTP.METHOD.PATCH, api, args, query, body, option );
    }

    /**
     * 低レベルAPI。このクラスの別関数から呼び出される。
     */
    protected async put<T>( api: string, args: string[], query?: HTTP.Query, body?: HTTP.Body, option={} ): Promise<T>
    {
        return await this.fetchAPI( HTTP.METHOD.PUT, api, args, query, body, option );
    }

    /**
     * 低レベルAPI。このクラスの別関数から呼び出される。
     */
    protected async delete<T>( api: string, args: string[], query?: HTTP.Query, option={} ): Promise<T>
    {
        return await this.fetchAPI( HTTP.METHOD.DELETE, api, args, query, undefined, option );
    }

    /**
     * 低レベルAPI。このクラスの別関数から呼び出される。
     */
    protected async fetchAPI<T>( method: HTTP.METHOD, api: string, args: string[], query?: HTTP.Query, body?: HTTP.Body, option={} ): Promise<T>
    {
        const url = this.basePath + "/" + api + "/" + this.version + (args.length > 0 ? "/" + args.join("/") : "");
        const response = await this.fetch( method, url, query, body, option );
        return await response.json() as T;
    }


    /**
     * 低レベルAPI。このクラスの別関数および CloudApiResource から呼び出される。
     * @internal
     */
    async fetch( method: HTTP.METHOD, url: string, query?: HTTP.Query, body?: HTTP.Body, option: RequestInit = {} ): Promise<Response>
    {
        const headers = new Headers( option.headers );
        // シーンファイル等に書かれた任意の URL もこの経路で取得するため、トークンは信頼できる宛先にだけ送る。
        const trusted = this.isTrustedUrl( url );
        if ( trusted ) {
            headers.set( this._header_key, this._header_value );
            headers.set( "x-mapray-js-version", MAPRAY_JS_VERSION );
        }
        // fetch はリダイレクト先を検証せずにヘッダごと追従し、信頼できるホストにも別 origin へのリダイレクトがあるため、
        // トークンを付けたリクエストではリダイレクト自体を失敗させる。API は正規の応答としてリダイレクトを返さない。
        const init: RequestInit = trusted ? { ...option, headers, redirect: "error" } : { ...option, headers };

        let response;
        try {
            response = await HTTP.fetch( method, url, query, body, init );
        }
        catch( error: unknown ) {
            cfa_assert( error instanceof Error );
            if ( error instanceof HTTP.FetchError && error.response ) {
                let errorResponseJson;
                try {
                    errorResponseJson = await error.response.json();
                }
                catch( additionalError ) {
                    throw new CloudApiError( -1, "Failed to fetch", url, error.response, error );
                }
                throw new CloudApiError( errorResponseJson.code, errorResponseJson.error, url, error.response, error );
            }
            else {
                throw new CloudApiError( -1, "Failed to fetch", url, undefined, error );
            }
        }
        return response;
    }
}



namespace CloudApi {

export interface FeatureRequestJson {
}


export enum TokenType {
    /** api key */
    API_KEY      = "@@_CloudApi.TokenType.API_KEY",

    /** access token */
    ACCESS_TOKEN = "@@_CloudApi.TokenType.ACCESS_TOKEN",
}


} // namespace CloudApi



/**
 * CloudApiへのアクセスに関わるエラー
 */
class CloudApiError extends HTTP.FetchError {

    /** エラーコード */
    code: number;

    /** エラー名 */
    name: string;

    /** レスポンスオブジェクト */
    response?: Response;

    /** エラーの原因となったエラー */
    cause?: Error;

    constructor( code: number, message: string, url: string, response?: Response, cause?: Error )
    {
        super( message + " [" + code + "]", url );
        if ( Error.captureStackTrace ) {
            Error.captureStackTrace( this, CloudApiError );
        }
        this.name = "CloudApiError";
        this.code = code;
        this.response = response;
        this.cause = cause;
        if ( cause ) {
            this.stack += "\nCaused-By: " + cause.stack;
        }
    }
}


const DEFAULT_BASE_PATH = "https://cloud.mapray.com";
const DEFAULT_TILE_PATH = "https://tiles.mapray.com";
const MAPRAY_URLS = [ DEFAULT_BASE_PATH, "https://api.mapray.com", DEFAULT_TILE_PATH ];


/**
 * url が base_url と同じ origin で、そのパス配下にあるかを判定する。
 *
 * 文字列の前方一致では "https://cloud.mapray.com.example" のような別ホストや、
 * "https://cloud.mapray.com@example" のように userinfo を使った URL も通してしまう。
 */
function isUrlUnder( url: string, base_url: string ): boolean
{
    let target: URL;
    let base: URL;
    try {
        target = new URL( url );
        base = new URL( base_url );
    }
    catch {
        return false;
    }
    if ( target.origin !== base.origin ) return false;
    const base_dir = base.pathname.endsWith( "/" ) ? base.pathname : base.pathname + "/";
    return target.pathname === base.pathname || target.pathname.startsWith( base_dir );
}



export default CloudApi;
