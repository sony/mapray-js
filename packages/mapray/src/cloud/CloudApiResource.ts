import HTTP from "../HTTP";
import Dom from "../util/Dom";
import SceneLoader from "../SceneLoader";
import Resource, { URLResource } from "../Resource";
import CloudApi from "./CloudApi";
import { AbstractDataset, Dataset, Dataset3D, B3dDataset, DemDataset, PointCloudDataset, VectileDataset, TilesetDataset } from "./CloudApiModel";



/**
 * データセットの updated_at を、サブリソース取得時のクエリパラメータへ変換する。
 */
function createUpdatedAtQuery( updated_at: string | undefined ): HTTP.Query | undefined
{
    if ( updated_at === undefined ) return undefined;
    const time = toUpdatedAtTime( updated_at );
    // 解釈できない表現でもキャッシュ回避自体は成立するため、そのまま値として使う。
    return { updated_at: time !== undefined ? new Date( time ).toISOString() : updated_at };
}


/**
 * updated_at をエポックミリ秒に変換する。解釈できない場合は undefined。
 */
function toUpdatedAtTime( updated_at: string | undefined ): number | undefined
{
    if ( updated_at === undefined ) return undefined;
    const time = new Date( updated_at ).getTime();
    return isNaN( time ) ? undefined : time;
}


/**
 * 最も新しい updated_at を返す。
 */
function latestUpdatedAt( updated_at_list: ( string | undefined )[] ): string | undefined
{
    let latest: string | undefined;
    let latest_time = -Infinity;
    for ( const updated_at of updated_at_list ) {
        if ( updated_at === undefined ) continue;
        const time = toUpdatedAtTime( updated_at ) ?? -Infinity;
        if ( latest === undefined || time > latest_time ) {
            latest = updated_at;
            latest_time = time;
        }
    }
    return latest;
}



/**
 * @internal
 * Resource read through CloudApi.
 */
class ApiResource extends Resource {

    protected _api: CloudApi;

    constructor( api: CloudApi ) {
        super();
        this._api = api;
        this.setFilter( url => api.isTrustedUrl( url ) );
    }
}



/**
 * @internal
 * Resource whose body is the CloudApi response under basePath.
 */
class ApiResponseResource extends ApiResource {

    /**
     * @internal
     */
    override isFromMaprayCloud(): boolean
    {
        return this._api.isTrustedUrl( this._api.basePath );
    }
}



/**
 * @internal
 * Mapray Cloudに登録されたデータにおいて、URLアクセスを要するリソースを表現する。
 *
 * - index.htmlのように基準となるファイルを指定し、そのファイルからの相対パスでサブリソースへアクセスする。<br>
 *    コンストラクタで基準となるファイルを指定し、load()はこのファイルを読み込む。
 *    loadSubResource( sub_url )は、sub_urlが相対パスの場合は基準となるファイルからの相対パスとして解釈される。
 *
 * - ルートパスを指定し配下のリソースへアクセスする。<br>
 *    コンストラクタで基準となるURLを指定する。この時、URLは必ず/で終了する必要があり、load()は動作が定義されない。
 *    loadSubResource( sub_url )は、sub_urlが相対パスの場合は基準となるURLからの相対パスとして解釈される。
 *
 */
class ApiUrlResource extends ApiResource {

    private _url: string;

    private _base_url: string;

    private _queryParams: HTTP.Query | undefined;

    /**
     * @param api
     * @param url
     * @param queryParams load()・loadSubResource() および resolveResource() で
     *                    生成した Resource にも引き継がれるクエリパラメータ。
     */
    constructor( api: CloudApi, url: string, queryParams?: HTTP.Query ) {
        const index = url.lastIndexOf( "/" );
        if ( index === -1 ) throw new Error( "invalid url" );
        super( api );
        this._url = url;
        this._base_url = url.slice( 0, index + 1 );
        this._queryParams = queryParams;
    }


    /**
     * @internal
     */
    override isFromMaprayCloud(): boolean
    {
        return this._api.isTrustedUrl( this._url );
    }


    /**
     * @param options
     */
    override async load( options: Resource.Option = {} ) {
        const response = await this._api.fetch( HTTP.METHOD.GET, this._url, this._queryParams );
        return (
          options.type === Resource.Type.JSON ? await response.json():
          options.type === Resource.Type.TEXT ? await response.text():
          options.type === Resource.Type.BINARY ? await response.arrayBuffer():
          options.type === Resource.Type.IMAGE  ? await Dom.loadImage( await response.blob() ):
          response
        );
    }

    /**
     * サブリソース（sub_url）へのアクセスをサポートするかを判定する。
     * @param sub_url
     */
    override loadSubResourceSupported( sub_url: string ): boolean {
        // 基底はフィルタに解決前の url を渡すが、isTrustedUrl は絶対 URL しか判定できず、
        // 信頼済みホストの配下に解決される "../a.bin" や "/3d/a.bin" まで拒否してしまう。そのため解決してから掛ける。
        // data: はネットワークに出ないので通す。
        return Dom.isSafeRelativeUrl( sub_url ) || /^data:/i.test( sub_url ) ||
               this._filter( Dom.resolveUrl( this._base_url, sub_url ) );
    }

    /**
     * リソースにアクセスする。sub_urlは相対・絶対の両方に対応。
     * @param sub_url
     */
    protected override async _loadSubResource( sub_url: string, options: Resource.Option ) {
        const url = Dom.resolveUrl( this._base_url, sub_url );
        const response = await this._api.fetch( HTTP.METHOD.GET, url, this._queryParams );
        return (
            options.type === Resource.Type.JSON ? await response.json():
            options.type === Resource.Type.TEXT ? await response.text():
            options.type === Resource.Type.BINARY ? await response.arrayBuffer():
            options.type === Resource.Type.IMAGE  ? await Dom.loadImage( await response.blob() ):
            response
        );
    }

    /**
     * 関連するデータへのリソースを生成する。sub_urlは相対・絶対の両方に対応。
     * @param sub_url
     */
    override resolveResource( sub_url: string ): Resource {
        const url = Dom.resolveUrl( this._base_url, sub_url );
        if ( !this.resolveResourceSupported( url ) && !this.loadSubResourceSupported( sub_url ) ) {
            throw new Error( "Cannot resolve sub url: " + sub_url );
        }
        return new ApiUrlResource( this._api, url, this._queryParams );
    }

}



/**
 * @internal
 * Mapray Cloudに登録されたデータセットを表現する抽象クラス。
 */
export abstract class AbstractDatasetResource<T extends AbstractDataset, J> extends ApiResponseResource {

    protected _datasetId: string;

    constructor( api: CloudApi, datasetId: string ) {
        super( api );
        this._datasetId = datasetId;
    }

    /**
     * データセットJsonを読み込む
     */
    abstract load(): Promise<J>;

    /**
     * データセットオブジェクトを読み込む
     */
    abstract loadDataset(): Promise<T>;
}



/**
 * @internal
 * Mapray Cloudに登録されたDatasetを表現するリソース。
 */
export class DatasetResource extends AbstractDatasetResource<Dataset, Dataset.Json> {

    override async load() {
        return await this._api.getDataset( this._datasetId );
    }

    override async loadDataset() {
        return Dataset.createFromJson( this._api, await this.load() );
    }

    resolveFeaturesResource(): DatasetFeaturesResource {
        return new DatasetFeaturesResource( this._api, this._datasetId );
    }
}



/**
 * @internal
 * Mapray Cloud に登録された Dataset の Feature list を表現するリソース。
 */
export class DatasetFeaturesResource extends ApiResponseResource {

    private _datasetId: string;

    constructor( api: CloudApi, datasetId: string ) {
        super( api );
        this._datasetId = datasetId;
    }

    /**
     * @return データ (GeoJSON)
     */
    override async load() {
        return await this._api.getFeatures( this._datasetId );
    }
}



/**
 * @internal
 * Mapray Cloud に登録された 3DDataset のシーンを表現するリソース。
 */
export class Dataset3DSceneResource extends ApiResponseResource {

    private _datasetIds: string[];

    private _updatedAt: string | undefined;

    /**
     * @param api
     * @param datasetIds データセットのid。複数指定する場合は配列を指定する。
     * @param updated_at 既知であればデータセットの updated_at。未指定なら load() 時に取得する。
     */
    constructor( api: CloudApi, datasetIds: string | string[], updated_at?: string ) {
        super( api );
        this._datasetIds = Array.isArray( datasetIds ) ? datasetIds : [ datasetIds ];
        this._updatedAt = updated_at;
    }

    override async load() {
        // シーン取得APIは updated_at を返さないため、データセット側から取得する。
        // resolveResource() はモデルの属するデータセットを判別できないので、
        // 複数指定時は最新の updated_at を全モデル共通で使う。
        const [ scene ] = await Promise.all([
            this._api.get3DDatasetScene( this._datasetIds ),
            ( async () => {
                if ( this._updatedAt !== undefined ) return;
                const datasets = await Promise.all(
                    this._datasetIds.map( id => this._api.get3DDataset( id ) )
                );
                this._updatedAt = latestUpdatedAt( datasets.map( dataset => dataset.updated_at ) );
            } )(),
        ]);
        return scene;
    }

    /**
     * シーンファイルに含まれるモデル及びモデルに関連づけられたリソースへアクセス際に利用されるResource。
     * @param sub_url モデルURL
     */
    override resolveResource( sub_url: string ): Resource {
        return new ApiUrlResource( this._api, sub_url, createUpdatedAtQuery( this._updatedAt ) );
    }
}


/**
 * Mapray Cloud に登録された 3D Dataset を表現するリソース。
 */
export class Dataset3DResource extends AbstractDatasetResource<Dataset3D, Dataset3D.Json> {

    private _updatedAt: string | undefined;

    override async load() {
        const json = await this._api.get3DDataset( this._datasetId );
        this._updatedAt = json.updated_at;
        return json;
    }

    override async loadDataset()
    {
        return Dataset3D.createFromJson( this._api, await this.load() );
    }

    /**
     * シーンファイルに含まれるモデル及びモデルに関連づけられたリソースへアクセス際に利用されるResource。
     * @param sub_url モデルURL
     */
    override resolveResource( sub_url: string ): Resource {
        return new ApiUrlResource( this._api, sub_url, createUpdatedAtQuery( this._updatedAt ) );
    }

    resolveSceneResource(): Dataset3DSceneResource {
        return new Dataset3DSceneResource( this._api, this._datasetId, this._updatedAt );
    }

}


/**
 * @internal
 * Mapray Cloudに登録されたPoint Cloud Datasetを表現するリソース。
 */
export class PointCloudDatasetResource extends ApiResponseResource {

    private _datasetId: string;

    private _updatedAt: string | undefined;

    /**
     * @param api
     * @param datasetId データセットのid
     */
    constructor( api: CloudApi, datasetId: string ) {
        super( api );
        this._datasetId = datasetId;
    }

    override async load(): Promise<PointCloudDataset.Json> {
        const json = await this._api.getPointCloudDataset( this._datasetId );
        this._updatedAt = json.updated_at;
        return json;
    }

    /**
     * @param sub_url 点群が公開されているURLへアクセスするためのResource。
     * @return 点群ファイルリソース
     */
    override resolveResource( sub_url: string ): Resource {
        return new ApiUrlResource( this._api, sub_url, createUpdatedAtQuery( this._updatedAt ) );
    }
}


/**
 * @internal
 * Mapray Cloudに登録されたB3D Datasetを表現するリソース。
 */
export class B3dDatasetResource extends ApiResponseResource {

    private _datasetId: string;

    private _updatedAt: string | undefined;

    /**
     * @param api
     * @param datasetId データセットのid
     */
    constructor( api: CloudApi, datasetId: string ) {
        super( api );
        this._datasetId = datasetId;
    }

    override async load(): Promise<B3dDataset.Json> {
        const json = await this._api.getB3dDataset( this._datasetId );
        this._updatedAt = json.updated_at;
        return json;
    }

    /**
     * @param sub_url B3Dが公開されているURLへアクセスするためのResource。
     * @return B3Dファイルリソース
     */
    override resolveResource( sub_url: string ): Resource {
        return new ApiUrlResource( this._api, sub_url, createUpdatedAtQuery( this._updatedAt ) );
    }
}


/**
 * @internal
 * Mapray Cloudに登録された Dem Dataset を表現するリソース。
 */
export class DemDatasetResource extends ApiResponseResource {

    private _datasetId: string;

    private _updatedAt: string | undefined;

    /**
     * @param api
     * @param datasetId データセットのid
     */
    constructor( api: CloudApi, datasetId: string ) {
        super( api );
        this._datasetId = datasetId;
    }

    override async load(): Promise<DemDataset.Json> {
        const json = await this._api.getDemDataset( this._datasetId );
        this._updatedAt = json.updated_at;
        return json;
    }

    /**
     * @param sub_url Demが公開されているURLへアクセスするためのResource。
     * @return Demファイルリソース
     */
    override resolveResource( sub_url: string ): Resource {
        return new ApiUrlResource( this._api, sub_url, createUpdatedAtQuery( this._updatedAt ) );
    }
}


/**
 * @internal
 * Mapray Cloud で配信される標準Demタイル。
 */
export class DefaultDemResource extends ApiUrlResource {
    constructor( api: CloudApi, url: string ) {
        super( api, url );
    }

    override async load(): Promise<object> {
        try {
            return await this.loadSubResourceAsJson( "info.json" );
        }
        catch ( err ) {
            // info.json を持たない版の Dem ではサーバが 404 を返すため、その版の情報で補う。
            if ( !( err instanceof HTTP.FetchError && err.response?.status === 404 ) ) {
                throw err;
            }
            return {
                version: "0.0",
                contains_nan: false,
                bbox: [-180, -90, 180, 90],
                attributions: [
                    {
                        display: "国土地理院",
                        link: "https://www.gsi.go.jp/kiban/index.html",
                        description: "測量法に基づく国土地理院長承認（複製）H30JHf626",
                        logo: "https://resource.mapray.com/third-party/gsi/logo-s.png"
                    },
                    {
                        display: "JAXA",
                        link: "http://www.jaxa.jp/",
                        logo: "https://resource.mapray.com/third-party/jaxa/logo-s.jpg"
                    }
                ]
            };
        }
    }
}


/**
 * @internal
 * Mapray Cloudに登録されたSceneを表現するリソース。
 */
export class SceneResource extends ApiResponseResource {

    private _sceneId: string;

    private _updatedAt: string | undefined;

    /**
     * @param api CloudApi
     * @param sceneId シーンのid
     */
    constructor( api: CloudApi, sceneId: string ) {
        super( api );
        this._sceneId = sceneId;
    }

    override async load(): Promise<SceneLoader.SceneJson> {
        // updated_at はシーンファイル側ではなくシーンのメタデータに含まれる。
        const json = await this._api.getScene( this._sceneId );
        this._updatedAt = json.updated_at;
        return json.scene_file;
    }

    /**
     * シーンファイルに含まれるモデル及びモデルに関連づけられたリソースへアクセス際に利用されるResource。
     * @param sub_url モデルURL
     */
    override resolveResource( sub_url: string ): Resource {
        return new ApiUrlResource( this._api, sub_url, createUpdatedAtQuery( this._updatedAt ) );
    }
}


/**
 * @internal
 * Mapray Cloudに登録されたVectile Datasetを表現するリソース。
 */
export class VectileDatasetResource extends AbstractDatasetResource<VectileDataset, VectileDataset.Json> {

    private _updatedAt: string | undefined;

    /**
     * @param api CloudApi
     * @param datasetId データセットのid
     */
    constructor( api: CloudApi, datasetId: string ) {
        super( api, datasetId );
    }

    override async load(): Promise<VectileDataset.Json> {
        const json = await this._api.getVectileDataset( this._datasetId );
        this._updatedAt = json.updated_at;
        return json;
    }

    override async loadDataset()
    {
        return VectileDataset.createFromJson( this._api, await this.load() );
    }

    async loadDataRoot(): Promise<Resource>
    {
        const dataset = await this.loadDataset();
        return this.resolveResource( dataset.getUrl() );
    }

    async loadStyles(): Promise<VectileDataset.Style[]>
    {
        const dataRoot = await this.loadDataRoot();
        return await dataRoot.loadSubResourceAsJson( "style" ) as VectileDataset.Style[];
    }

    async loadMetadata(): Promise<VectileDataset.MetaData>
    {
        const dataRoot = await this.loadDataRoot();
        return await dataRoot.loadSubResourceAsJson( "mvt/metadata.json" ) as VectileDataset.MetaData;
    }

    /**
     * Vectileが公開されているURLへアクセスするためのResource。
     * @param sub_url URL
     * @return Vectileファイルリソース
     */
    override resolveResource( sub_url: string ): Resource {
        return new ApiUrlResource( this._api, sub_url, createUpdatedAtQuery( this._updatedAt ) );
    }
}


/**
 * @internal
 * Mapray Cloudに登録されたTileset Datasetを表現するリソース。
 */
export class TilesetDatasetResource extends ApiResponseResource {

    private _datasetId: string;

    private _updatedAt: string | undefined;

    /**
     * @param api
     * @param datasetId データセットのid
     */
    constructor( api: CloudApi, datasetId: string ) {
        super( api );
        this._datasetId = datasetId;
    }

    override async load(): Promise<TilesetDataset.Json> {
        const json = await this._api.getTilesetDataset( this._datasetId );
        this._updatedAt = json.updated_at;
        return json;
    }

    /**
     * @param sub_url Imageが公開されているURLへアクセスするためのResource。
     * @return Imageファイルリソース
     */
    override resolveResource( sub_url: string ): Resource {
        return new ApiUrlResource( this._api, sub_url, createUpdatedAtQuery( this._updatedAt ) );
    }
}

