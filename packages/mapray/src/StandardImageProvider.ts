import ImageProvider from "./ImageProvider";
import Resource, { URLResource } from "./Resource";
import CredentialMode from "./CredentialMode";
import GeoRegion from "./GeoRegion";
import { Attributions, dropLogoDisplay } from "./Attribution";
import { cfa_assert } from "./util/assertion";



class StandardImageProvider extends ImageProvider {

    constructor( data: StandardImageProvider.ResourceInfo | Resource ) {
        if ( data instanceof Resource ) {
            super( new StandardImageProvider.Hook( data ) );
        }
        else {
            super( new StandardImageProvider.Hook( data ) );
        }
    }

}



namespace StandardImageProvider {



/**
 * 標準地図画像プロバイダ
 *
 * 汎用的な地図画像プロバイダの実装である。
 * 構築子の引数に prefix, suffix, size, zmin, zmax を与えた場合、各メソッドの動作は以下のようになる。
 * ここで c1, c2, c3 は opts.coord_order の指定に従った第1、第2、第3の座標である。
 *
 * ```
 *   requestTile( z, x, y ) -> URL が prefix + c1 + '/' + c2 + '/' + c3 + suffix の画像を要求
 *   getImageSize()         -> size を返す
 *   getZoomLevelRange()    -> new ImageProvider.Range( zmin, zmax ) を返す
 * ```
 */
export class Hook implements ImageProvider.Hook {

    private _resource: Resource;


    private _format!: string;

    private _size!: number;

    private _min_level!: number;

    private _max_level!: number;

    private _bounds!: GeoRegion;

    private _coords_part!: OrderCoords;

    private _pixel_format!: ImageProvider.ColorPixelFormat | ImageProvider.HeightmapPixelFormat;

    private _initialized: boolean;

    private _tileRangeMap = new Map<number, TileRange>();

    private _attributions?: Attributions.Json = [];


    /**
     * @param resourceInfo リソースオプション
     */
    constructor( resourceInfo: StandardImageProvider.ResourceInfo );


    /**
     * @param resource リソースオブジェクト
     */
    constructor( resource: Resource );

    constructor( data: StandardImageProvider.ResourceInfo | Resource )
    {
        if ( data instanceof Resource ) {
            this._resource = data;
            this._initialized = false;
        }
        else {
            this._resource  = new URLResource( data.url, {
                transform: ( url: string, _type: any ) => ( {
                    url,
                    credentials: data.credentials,
                    headers: data.http_header,
                } ),
            } );

            this._format    = ( data.format ?? "png" ).replace( new RegExp( "^\\." ), "" );
            this._size      = data.size ?? 256;
            this._min_level = data.min_level;
            this._max_level = data.max_level;
            this._bounds = new GeoRegion();
            if ( data.bounds ) this._bounds.setRegion( data.bounds );
            else this._bounds.setWholeRegion();
            this._attributions = data.attributions;

            // タイル座標を並び替える関数
            let orderCoords: OrderCoords | null = null;
            if ( data && data.coord_order ) {
                if ( data.coord_order === StandardImageProvider.CoordOrder.ZYX ) {
                    orderCoords = function( z, x, y ) { return z + "/" + y + "/" + x; };
                }
                else if ( data.coord_order === StandardImageProvider.CoordOrder.XYZ ) {
                    orderCoords = function( z, x, y ) { return x + "/" + y + "/" + z; };
                }
            }
            const orderCoordsFixed = (
                orderCoords ||
                function( z, x, y ) { return z + "/" + x + "/" + y; } // その他の場合は既定値 COORD_ORDER_ZXY を使う
            );

            // XY 座標を変換する関数
            let convCoords: OrderCoords | null = null;
            if ( data && data.coord_system ) {
                if ( data.coord_system === StandardImageProvider.CoordSystem.LOWER_LEFT ) {
                    convCoords = function( z, x, y ) {
                        var size = Math.round( Math.pow( 2, z ) );
                        return orderCoordsFixed( z, x, size - y - 1 );
                    };
                }
            }
            if ( !convCoords ) {
                // その他の場合は既定値 UPPER_LEFT (無変換) を使う
                convCoords = orderCoordsFixed;
            }

            // 座標部分の URL を取得する関数
            this._coords_part = convCoords;

            this._pixel_format = data.pixel_format ?? { type: "color" };
            this._initialized = true;
        }
    }


    async init(): Promise<ImageProvider.Info> {
        if ( !this._initialized ) {
            const info = await this._resource.loadAsJson() as CloudInfoJson | ImageInfoJson | HeightmapInfoJson;
            // logo_display は Mapray Cloud から読んだときだけ使う
            this._attributions = this._resource.isFromMaprayCloud() ? info.attributions : dropLogoDisplay( info.attributions );
            if ( isCloudInfoJson( info ) ) {
                const availableTypes = info.statuses.reduce( ( flags, item ) => {
                    if ( item.status === "ready" ) {
                        flags[item.type] = true;
                    }
                    return flags;
                }, {} as {[key: string]: boolean } );
                if ( availableTypes.image ) {
                    this._resource = this._resource.resolveResource( info.url + ( info.url.endsWith( "/" ) ? "" : "/" ) + "image/" );
                    this._loadAsImage( info.image as ImageInfoJson );
                }
                else if ( availableTypes.heightmap ) {
                    this._resource = this._resource.resolveResource( info.url + ( info.url.endsWith( "/" ) ? "" : "/" ) + "heightmap/" );
                    this._loadAsHeightmap( info.heightmap as HeightmapInfoJson );
                }
                else {
                    console.log( "couldn't find available type", info.statuses );
                }
            }
            else if ( isHeightmapInfoJson( info ) ) {
                this._loadAsHeightmap( info );
            }
            else {
                this._loadAsImage( info );
            }
        }

        for ( let level = this._min_level; level <= this._max_level; level++ ) {
            const tileRange = this._calcTileCoordinatesRange( this._bounds, level );
            this._tileRangeMap.set( level, tileRange );
        }

        return {
            image_size: this._size,
            zoom_level_range: new ImageProvider.Range( this._min_level, this._max_level ),
            pixel_format: this._pixel_format,
            bounds: this._bounds,
            attributions: this._attributions
        };
    }


    private _calcTileCoordinatesRange( region: GeoRegion, level: number ): TileRange
    {
        const minPos = region.getPoint( 0, 0 );
        const maxPos = region.getPoint( 1, 1 );
        cfa_assert( minPos !== null );
        cfa_assert( maxPos !== null );
        const n = Math.pow( 2, level );
        return {
            xMin: Math.floor( n * ( ( minPos.longitude + 180 ) / 360 ) ),
            xMax: Math.floor( n * ( ( maxPos.longitude + 180 ) / 360 ) ),
            yMin: Math.floor( n * ( 1 - ( Math.log( Math.tan( maxPos.latitude * Math.PI / 180 ) + 1 / Math.cos( maxPos.latitude * Math.PI / 180 ) ) / Math.PI ) ) / 2 ),
            yMax: Math.floor( n * ( 1 - ( Math.log( Math.tan( minPos.latitude * Math.PI / 180 ) + 1 / Math.cos( minPos.latitude * Math.PI / 180 ) ) / Math.PI ) ) / 2 ),
        };
    }


    private _loadAsImage( info: ImageInfoJson ) {
        this._coords_part = ( z: number, x: number, y: number ) => { return z + "/" + x + "/" + y; };
        this._format = info.format;
        this._bounds = new GeoRegion();
        this._bounds.setRegion( info.bounds );
        this._min_level = info.minzoom;
        this._max_level = info.maxzoom;
        this._size = 256;
        this._pixel_format = { type: "color" };
    }


    private _loadAsHeightmap( info: HeightmapInfoJson ) {
        this._coords_part = ( z: number, x: number, y: number ) => { return z + "/" + x + "/" + y; };
        this._format = "png";
        this._bounds = new GeoRegion();
        this._bounds.setRegion( info.bounds );
        this._min_level = info.minzoom;
        this._max_level = info.maxzoom;
        this._size = 256;
        const bands = info.info.bands[0];
        this._pixel_format = {
            type: "height",
            offset: info.offset,
            resolution: info.resolution,
            no_data: bands.noDataValue,
            min_value: bands.metadata[""].STATISTICS_MINIMUM,
            max_value: bands.metadata[""].STATISTICS_MAXIMUM,
        };
    }


    /** @inheritDoc */
    async requestTile( z: number, x: number, y: number ): Promise<ImageProvider.SupportedImageTypes>
    {
        const tileRange = this._tileRangeMap.get( z );
        if ( !tileRange || x < tileRange.xMin || tileRange.xMax < x || y < tileRange.yMin || tileRange.yMax < y ) {
            return Promise.resolve( null );
        }

        const path = this._makePath( z, x, y );
        return await this._resource.loadSubResourceAsImage( path );
    }


    /** @inheritDoc */
    getImageSize(): number
    {
        return this._size;
    }


    /** @inheritDoc */
    getZoomLevelRange(): ImageProvider.Range
    {
        return new ImageProvider.Range( this._min_level, this._max_level );
    }


    /** @inheritDoc */
    getPixelFormat(): ImageProvider.ColorPixelFormat | ImageProvider.HeightmapPixelFormat
    {
        return this._pixel_format;
    }


    getBounds(): GeoRegion
    {
        return this._bounds;
    }


    /**
     * URL を作成
     */
    private _makePath( z: number, x: number, y: number ): string
    {
        return this._coords_part( z, x, y ) + "." + this._format;
    }

}



/**
 * @internal
 */
interface TileRange {
    xMin: number;
    xMax: number;
    yMin: number;
    yMax: number;
}



export interface ResourceInfo {

    /**
     * URL（先頭文字列）
     */
    url: string;

    /**
     * クレデンシャルモード
     */
    credentials?: CredentialMode;

    /**
     * HTTPヘッダ
     */
    http_header?: HeadersInit;

    /**
     * フォーマット（拡張子として利用されます）
     * @default "png"
     */
    format?: string;

    /**
     * 地図タイル画像の寸法
     * @default 256
     */
    size?: number;

    /*
     * 最小ズームレベル
     */
    min_level: number;

    /**
     * 最大ズームレベル
    */
    max_level: number;

    /**
     * バウンディングボックス
     */
    bounds?: GeoRegion.RegionData2D;

    /**
     * URL の座標順序
     */
    coord_order?: StandardImageProvider.CoordOrder;

    /**
     * タイル XY 座標系
     */
    coord_system?: StandardImageProvider.CoordSystem;


    /**
     * ピクセルフォーマット
     * @default ImageProvider.ColorPixelFormat
     */
    pixel_format?: ImageProvider.ColorPixelFormat | ImageProvider.HeightmapPixelFormat;


    /**
     * Attribution
     */
    attributions?: Attributions.Json;

}



/**
 * @summary URL 座標順序の列挙型
 * @desc
 * {@link mapray.StandardImageProvider} の構築子で opts.coord_order パラメータに指定する値の型である。
 * @enum {object}
 * @memberof mapray.StandardImageProvider
 * @constant
 */
export enum CoordOrder {
    /**
     * 座標順序 Z/X/Y (既定値)
     */
    ZXY,

    /**
     * 座標順序 Z/Y/X
     */
    ZYX,

    /**
     * 座標順序 Z/X/Y
     */
    XYZ,
}



/**
 * @summary タイル XY 座標系の列挙型
 * @desc
 * {@link mapray.StandardImageProvider} の構築子で opts.coord_system パラメータに指定する値の型である。
 * @enum {object}
 * @memberof mapray.StandardImageProvider
 * @constant
 */
export enum CoordSystem {
    /**
     * 原点:左上, X軸:右方向, Y軸:下方向 (既定値)
     */
    UPPER_LEFT,

    /**
     * 原点:左下, X軸:右方向, Y軸:上方向
     */
    LOWER_LEFT,
}



} // namespace StandardImageProvider



type OrderCoords = ( a: number, b: number, c: number ) => string;



interface Band {
    metadata: {
        "": {
            STATISTICS_MINIMUM: number;
            STATISTICS_MAXIMUM: number;
        };
    };
    noDataValue: number;
}

interface GdalInfo {
    bands: Band[];
}

interface HeightmapInfoJson {
    bounds: [ west: number, south: number, east: number, north: number ];
    minzoom: number;
    maxzoom: number;
    offset: number;
    resolution: number;
    info: GdalInfo;
    attributions?: Attributions.Json;
}

interface ImageInfoJson {
    bounds: [ west: number, south: number, east: number, north: number ];
    minzoom: number;
    maxzoom: number;
    format: "png" | "webp";
    attributions?: Attributions.Json;
}

interface StatusJson {
    type: "tiles" | "contour" | "info" | "heightmap" | "image";
    status: "before_queued" | "queued" | "processing" | "ready" | "error";
    error: string;
}

interface CloudInfoJson {
    url: string;
    statuses: StatusJson[];
    heightmap?: HeightmapInfoJson;
    image?: ImageInfoJson;
    attributions?: Attributions.Json;
}

function isCloudInfoJson( info: CloudInfoJson | ImageInfoJson | HeightmapInfoJson ): info is CloudInfoJson
{
    return "url" in info;
}

function isHeightmapInfoJson( info: ImageInfoJson | HeightmapInfoJson ): info is HeightmapInfoJson
{
    return "offset" in info && "resolution" in info;
}

export default StandardImageProvider;
