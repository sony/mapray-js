import CloudApi from "./CloudApi";
import GeoPoint from "../GeoPoint";
import SceneLoader from "../SceneLoader";
import { Attributions } from "../Attribution";


/**
 * データセットを表現する抽象クラス
 */
class AbstractDataset {

    private _api: CloudApi;

    private _id!: string;

    private _owner_id!: string;

    private _name!: string;

    private _description!: string;

    private _created_at!: Date;

    private _updated_at!: Date;

    private _attributions: Attributions;


    /**
     * @param api
     */
    constructor( api: CloudApi ) {
        this._api = api;
        this._attributions = new Attributions();
    }

    /**
     * データセットのidを取得
     */
    getId(): string {
        return this._id;
    }

    /**
     * オーナーのidを取得
     */
    getOwnerId(): string {
        return this._owner_id;
    }

    /**
     * 名前を取得
     */
    getName(): string {
        return this._name;
    }

    /**
     * 説明を取得
     */
    getDescription(): string {
        return this._description;
    }

    /**
     * 作成日時を取得
     */
    getCreatedAt(): Date {
        return this._created_at;
    }

    /**
     * 更新日時を取得
     */
    getUpdatedAt(): Date {
        return this._updated_at;
    }

    /**
     * 著作権情報を取得
     */
    getAttributions(): Attributions {
        return this._attributions;
    }

    /**
     * @param json サーバから返却されたjson
     */
    protected _restoreFromJson( json: AbstractDataset.Json ) {
        this._id = json.id;
        this._owner_id = json.owner_id;
        this._name = json.name;
        this._description = json.description;
        this._created_at = new Date(json.created_at);
        this._updated_at = new Date(json.updated_at);
        this._attributions = Attributions.createFromJson( json.attributions );
    }
}



namespace AbstractDataset {


export interface Json {
    id: string;
    owner_id: string;
    name: string;
    description: string;
    created_at: string;
    updated_at: string;
    attributions: Attributions.Json;
}

export interface Count {
    /**
     * データセット数
     */
    count: number;
}

} // namespace AbstractDataset



/**
 * データセットを表現するクラス
 */
class Dataset extends AbstractDataset {

    /**
     * @param api
     */
    private constructor( api: CloudApi ) {
        super( api );
    }

    /**
     * @internal
     * @param api
     * @param json サーバから返却されたjson
     */
    static createFromJson( api: CloudApi, json: Dataset.Json ): Dataset {
        const dataset = new Dataset( api );
        dataset._restoreFromJson( json );
        return dataset;
    }
}



namespace Dataset {


export interface Json extends AbstractDataset.Json {
}

export interface Count extends AbstractDataset.Count {
}

} // namespace Dataset



/**
 * 3Dデータセットを表現するクラス
 */
class Dataset3D extends AbstractDataset {

    private _url!: string;

    private _scene_id!: string;

    private _path!: string;

    private _srid!: string;

    private _origin!: GeoPoint;

    private _src_file_type!: string;

    private _dst_file_type!: string;

    private _extensions!: Dataset3D.Extensions | null;

    /**
     * @param api
     */
    private constructor( api: CloudApi ) {
        super( api );
    }

    /**
     * 原点位置
     */
    getOrigin(): GeoPoint {
        return this._origin;
    }

    /**
     * モデルが公開されているURL
     */
    getUrl(): string {
        return this._url;
    }

    /**
     * シーンID
     */
    getSceneId(): string {
        return this._scene_id;
    }

    /**
     * Path
     */
    getPath(): string {
        return this._path;
    }

    /**
     * SRID
     */
    getSRID(): string {
        return this._srid;
    }

    /**
     * ソースファイルの形式
     */
     getSrcFileType(): string {
        return this._src_file_type;
    }

    /**
     * 変換後ファイルの形式
     */
     getDstFileType(): string {
        return this._dst_file_type;
    }

    /**
     * 拡張指定
     */
     getExtensions(): object {
        // obj 以外のデータセットでは null が入るが、公開 API の戻り値の型を変えないため object として返す。
        return this._extensions as object;
    }


    protected override _restoreFromJson( json: Dataset3D.Json ) {
        super._restoreFromJson( json );
        this._url = json.url;
        this._scene_id = json.scene_id;
        this._path = json.path;
        // サーバは数値で返すが、getSRID() は文字列を返す公開 API なので変換する。
        this._srid = String( json.srid );
        const [ x, y, z ] = json.transform.position;
        this._origin = new GeoPoint( x, y, z );
        this._src_file_type = json.src_format;
        this._dst_file_type = json.format;
        this._extensions = json.extensions;
    }

    /**
     * @internal
     * @param api
     * @param json サーバから返却されたjson
     */
    static createFromJson( api: CloudApi, json: Dataset3D.Json ) {
        const dataset = new Dataset3D( api );
        dataset._restoreFromJson( json );
        return dataset;
    }
}



namespace Dataset3D {


export interface RequestJson {
    /**
     * glTFファイルのパスを指定します（アップロードする際はディレクトリを指定するため、ディレクトリルートからのglTFファイルへのパスを指定します）
     */
    path: string;

    /**
     * 現在は4326（WGS 84）を指定します
     */
    srid: number;

    /**
     * 経度
     */
    x: number;

    /**
     * 緯度
     */
    y: number;

    /**
     * 高さ
     */
    z: number;

    /**
     * アップロードするファイル種類 ("glTF"等) を指定します
     */
    src_file_type: string;

    /**
     * "glTF"を指定します
     */
    dst_file_type: string;

    /**
     * 拡張指定
     */
    extensions: Extensions;
}


/**
 * 拡張指定 ("shadeless", "origin-center")
 */
export interface Extensions {
    [name: string]: boolean;
}


export interface Json extends AbstractDataset.Json {
    /**
     * データのURL
     */
    url: string;

    /**
     * シーンID
     */
    scene_id: string;

    path: string;

    srid: number;

    /**
     * アップロードされたファイルの種類
     */
    src_format: string;

    /**
     * 変換後ファイルの種類
     */
    format: string;

    transform: Transform;

    /**
     * obj 以外では null
     */
    extensions: Extensions | null;
}


export interface Transform {
    position: [ x: number, y: number, z: number ];
    heading: number;
    tilt: number;
    roll: number;
    scale: [ x: number, y: number, z: number ];
}


export interface UploadFileInfo {
    /**
     * ファイル名
     */
    filename: string;

    /**
     * ファイルサイズ (バイト)
     */
    size: number;
}


export interface UploadUrlInfo {
    /**
     * ファイル名
     */
    filename: string;

    /**
     * アップロード先の署名付きURL
     */
    url: string;

    /**
     * アップロード時に付けるヘッダ
     */
    headers: { [name: string]: string };
}


export interface Count extends AbstractDataset.Count {
}

} // namespace Dataset3D



/**
 * 点群データセットを表現するクラス
 */
class PointCloudDataset extends AbstractDataset {

    private _url?: string;

    private _bounding_box?: GeoJson.BBox3d;

    private _content_root?: string;

    private _format?: string;

    /**
     * @param api
     */
    constructor( api: CloudApi ) {
        super( api );
    }

    /**
     * 点群ファイルが公開されているURLを取得
     */
    getUrl() {
        return this._url;
    }

    /**
     * 点群のバウンディングボックスを取得
     */
    getBoundingBox(): GeoJson.BBox3d | undefined {
        return this._bounding_box;
    }

    /**
     * 1レベルに1ボックスしか存在しないボックスの中で最も高いレベルのボックス。
     * （点群に含まれる全ての点を包含するボックスの中で最も高いレベルのボックス）
     */
    getContentRoot(): string | undefined {
        return this._content_root;
    }

    /**
     * フォーマット（現在はrawのみ対応）
     */
    getFormat(): string | undefined {
        return this._format;
    }

    /**
     * @param json サーバから返却されたJson
     */
    protected override _restoreFromJson( json: PointCloudDataset.Json ) {
        super._restoreFromJson( json );
        this._url = json.url;
        if ( !json.fileinfo ) {
            return;
        }
        const bbox = json.fileinfo.bbox;
        this._bounding_box = (
            GeoJson.isBBox3d(bbox) ? bbox:
            [ bbox[0], bbox[1], 0, bbox[2], bbox[3], 0, ]
        );
        this._content_root = Array.isArray(json.fileinfo.content_root) ? json.fileinfo.content_root.join("/") : json.fileinfo.content_root;
        this._format = json.fileinfo.format;
    }

    /**
     * @internal
     * @param api
     * @param json サーバから返却されたjson
     */
    static createFromJson( api: CloudApi, json: PointCloudDataset.Json ): PointCloudDataset {
        const dataset = new PointCloudDataset( api );
        dataset._restoreFromJson( json );
        return dataset;
    }
}



namespace PointCloudDataset {

export interface Json extends AbstractDataset.Json {
    url?: string;
    /**
     * 変換が完了するまでは null
     */
    fileinfo: PointCloudDataset.FileInfo | null;
}

export interface FileInfo {
    bbox: GeoJson.BBox;
    content_root: [ level: number, x: number, y: number, z: number ];
    format: string;
}

export interface Count extends AbstractDataset.Count {
}

} // namespace PointCloudDataset



/**
 * B3Dデータセットを表現するクラス
 */
class B3dDataset extends AbstractDataset {

    private _url?: string;

    private _format!: number;

    private _tile_format!: number;

    private _rho!: number;

    private _transform!: B3dDataset.Transform;

    /**
     * @param api
     */
    constructor( api: CloudApi ) {
        super( api );
    }

    /**
     * B3Dファイルが公開されているURLを取得
     */
    getUrl() {
        return this._url;
    }

    /**
     * B3Dのファイル形式を取得
     */
    getFormat(): number {
        return this._format;
    }

    /**
     * B3Dのタイルフォーマット形式を取得
     */
    getTileFormat(): number {
        return this._tile_format;
    }

    /**
     * B3Dのタイルの分割レベルを取得
     */
    getRHO(): number {
        return this._rho;
    }

    /**
     * A0CS から GOCS へのアフィン変換行列 (列優先、倍精度) を取得
     */
    getTransform(): B3dDataset.Transform {
        return this._transform;
    }

    /**
     * @param json サーバから返却されたJson
     */
    protected override _restoreFromJson( json: B3dDataset.Json ) {
        super._restoreFromJson( json );
        this._url = json.url;
        this._format = json.fileinfo.format;
        this._tile_format = json.fileinfo.tile_format;
        this._rho = json.fileinfo.rho;
        this._transform = json.fileinfo.transform;
    }

    /**
     * @internal
     * @param api
     * @param json サーバから返却されたjson
     */
    static createFromJson( api: CloudApi, json: B3dDataset.Json ): B3dDataset {
        const dataset = new B3dDataset( api );
        dataset._restoreFromJson( json );
        return dataset;
    }
}



namespace B3dDataset {

export interface Json extends AbstractDataset.Json {
    url?: string;
    fileinfo: B3dDataset.FileInfo;
}

export interface FileInfo {
    format: number;
    tile_format: number;
    rho: number;
    transform: Transform;
}

export interface Count extends AbstractDataset.Count {
}

export type Transform = [
    number, number, number, number,
    number, number, number, number,
    number, number, number, number,
    number, number, number, number,
]; // affine transform matrix

} // namespace B3dDataset



class DemDataset extends AbstractDataset {

    /**
     * @param api
     */
    constructor( api: CloudApi ) {
        super( api );
    }

    /**
     * @internal
     * @param api
     * @param json サーバから返却されたjson
     */
    static createFromJson( api: CloudApi, json: DemDataset.Json ) {
        const dataset = new DemDataset( api );
        dataset._restoreFromJson( json );
        return dataset;
    }
}



namespace DemDataset {


export interface RequestJson extends AbstractDataset.Json {
}


export interface Json extends RequestJson {
}


export interface Count extends AbstractDataset.Count {
}


} // namespace DemDataset



namespace GeoJson {


export function isBBox3d(arg: BBox): arg is BBox3d {
    return arg.length === 6;
}

export type BBox2d = [
    minLng: number, minLat: number,
    maxLng: number, maxLat: number,
];


export type BBox3d = [
    minLng: number, minLat: number, minAlt: number,
    maxLng: number, maxLat: number, maxAlt: number,
];


export type BBox = BBox2d | BBox3d;



} // namespace GeoJson



/**
 * シーンを表現するクラス
 */
class Scene extends AbstractDataset {
    private _x!: number;

    private _y!: number;

    private _z!: number;

    /**
     * @param api
     */
    private constructor( api: CloudApi ) {
        super( api );
    }

    /**
     * @param json サーバから返却されたJson
     */
    protected override _restoreFromJson( json: Scene.Json ) {
        super._restoreFromJson( json );
        this._x = json.position.x;
        this._y = json.position.y;
        this._z = json.position.z;
    }

    /**
     * @internal
     * @param api
     * @param json サーバから返却されたjson
     */
    static createFromJson( api: CloudApi, json: Scene.Json ) : Scene {
        const dataset = new Scene( api );
        dataset._restoreFromJson( json );
        return dataset;
    }
}


namespace Scene {

export interface Json extends AbstractDataset.Json {
    position: {
        x: number;
        y: number;
        z: number;
    };

    scene_file: SceneLoader.SceneJson;
}

} // namespace Scene



/**
 * Vectile を表現するクラス
 */
class VectileDataset extends AbstractDataset {

    private _layer_name!: string;

    private _min_zoom!: number;

    private _max_zoom?: number;

    private _url!: string;


    /**
     * レイヤ名
     */
    getLayerName(): string
    {
        return this._layer_name;
    }


    /**
     * モデルが公開されているURL
     */
    getUrl(): string
    {
        return this._url;
    }


    /**
     * @param json サーバから返却されたJson
     */
     protected override _restoreFromJson( json: VectileDataset.Json ) {
         super._restoreFromJson( json );
         this._layer_name = json.layer_name;
         this._min_zoom = json.min_zoom;
         this._max_zoom = json.max_zoom ?? undefined;
         this._url = json.url;
     }


    /**
     * @internal
     * @param api
     * @param json サーバから返却されたjson
     */
    static createFromJson( api: CloudApi, json: VectileDataset.Json ) {
        const dataset = new VectileDataset( api );
        dataset._restoreFromJson( json );
        return dataset;
    }

}


namespace VectileDataset {


export interface Json extends AbstractDataset.Json {
    layer_name: string;
    min_zoom: number;
    max_zoom: number | null;
    url: string;
}


export interface Count extends AbstractDataset.Count {
}


/**
 * スタイルエントリ
 */
export interface Style {
    name: string;
}


/**
 * Vectileメタデータ
 * @experimental
 */
export interface MetaData {

    /**
     * 含まれるレイヤ情報のリスト
     */
    vector_layers: {
        /**
         * レイヤId
         */
        id: string,

        /**
         * タイルの最大ズーム
         */
        maxzoom: number,

        /**
         * タイルの最小ズーム
         */
        minzoom: number,

        /**
         * 説明
         */
        description: string,

        /**
         * レイヤに含まれるプロパティ
         */
        fields: {
            [key: string]: string;
        }
    }[]

}


} // namespace VectileDataset


/**
 * Tilesetデータセットを表現するクラス
 */
class TilesetDataset extends AbstractDataset {

    private _url!: string;

    private _statuses!: TilesetDataset.Status[];

    private _info?: TilesetDataset.TilesetInfo;

    private _heightmap?: TilesetDataset.HeightmapJson;

    private _image?: TilesetDataset.ImageJson;

    private _cs_map?: TilesetDataset.CsMapJson;

    /**
     * @param api
     */
    private constructor( api: CloudApi ) {
        super( api );
    }


    /**
     * 各コンバート処理のステータス
     */
    getStatuses() {
        return this._statuses;
    }

    /**
     * info
     */
    getInfo() {
        return this._info;
    }

    /**
     * heightmap
     */
    getHeightmap() {
        return this._heightmap;
    }

    /**
     * image
     */
    getImage() {
        return this._image;
    }

    /**
     * CS立体図
     */
    getCsMap() {
        return this._cs_map;
    }

    /**
     * モデルが公開されているURL
     */
    getUrl(): string {
        return this._url;
    }

    /**
     * @param json サーバから返却されたJson
     */
     protected override _restoreFromJson( json: TilesetDataset.Json ) {

        super._restoreFromJson( json );

        this._url = json.url;
        this._statuses = json.statuses;
        this._info = json.info;
        this._heightmap = json.heightmap;
        this._image = json.image;
        this._cs_map = json.cs_map;
    }

    /**
     * @internal
     * @param api
     * @param json サーバから返却されたjson
     */
    static createFromJson( api: CloudApi, json: TilesetDataset.Json ) {
        const dataset = new TilesetDataset( api );
        dataset._restoreFromJson( json );
        return dataset;
    }
}


namespace TilesetDataset {


export interface Json extends AbstractDataset.Json {
    /**
     * データのURL
     */
    url: string;

    statuses: TilesetDataset.Status[];

    info?: TilesetDataset.TilesetInfo;

    heightmap?: TilesetDataset.HeightmapJson;

    image?: TilesetDataset.ImageJson;

    cs_map?: TilesetDataset.CsMapJson;
}

export interface Status {
    /**
     * "info" / "heightmap" / "image" / "cs_map"。変換前は ""。
     */
    type: string;
    status: string;
    error: string;
}


export interface TilesetInfo {
    description?: string;
    driverShortName?: string;
    driverLongName?: string;
    files?: string[];
    size?: number[];
    coordinateSystem?: CoordinateSystem;
    geoTransform?: number[];
    metadata?: object;
    cornerCoordinates?: CornerCoordinates;
    wgs84Extent?: Wgs84Extent;
    bands?: Band[];
}

export interface TilesetHeightmapOption {
    resolution?: number;
    offset?: number;
    geoidgrids?: string;
}

export interface HeightmapJson extends TilesetHeightmapOption {
    info?: TilesetInfo;
    bounds: [ west: number, south: number, east: number, north: number ] | null;
    minzoom: number;
    maxzoom: number;
}

export interface TilesetImageOption {
    format: string;
    webp_quality?: number;
    webp_lossless?: boolean;
}

export interface ImageJson extends TilesetImageOption {
    bounds: [ west: number, south: number, east: number, north: number ] | null;
    minzoom: number;
    maxzoom: number;
}

export interface CsMapJson {
    /**
     * 変換前は null
     */
    layers: CsMapLayers | null;
    bounds: [ west: number, south: number, east: number, north: number ] | null;
    minzoom: number;
    maxzoom: number;
}

/**
 * レイヤ名ごとのタイルURL。現在のサーバは elevation / slope / curvature を返す。
 */
export interface CsMapLayers {
    [name: string]: CsMapLayer[];
}

export interface CsMapLayer {
    url: string;
}

export interface CoordinateSystem {
    wkt?: string;
    dataAxisToSRSAxisMapping?: number[];
}

export interface CornerCoordinates {
    upperLeft?: number[];
    lowerLeft?: number[];
    upperRight?: number[];
    lowerRight?: number[];
    center?: number[];
}

export interface Wgs84Extent {
    type?: string;
    coordinates?: number[][][];
}

export interface Band {
    band?: number;
    block?: number[];
    type?: string;
    colorInterpretation?: string;
    noDataValue?: number;
    overviews?: Overviews[];
    unit?: string;
    metadata?: object;
    maximum?: number;
    minimum?: number;
    mean?: number;
    stdDev?: number;
}

export interface Overviews {
    size?: number[];
}

export interface Count extends AbstractDataset.Count {
}

} // namespace TilesetDataset



export { AbstractDataset, Dataset, Dataset3D, PointCloudDataset, B3dDataset, DemDataset, Scene, VectileDataset, TilesetDataset };
