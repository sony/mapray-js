import { OJson } from "../util/json_type";
import { ProviderFactory } from "./ProviderFactory";
import { TileProvider } from "./TileProvider";
import { StandardTileProvider } from "./StandardTileProvider";
import { StandardSpriteProvider } from "./StandardSpriteProvider";
import { SpriteProvider } from "./SpriteProvider";
import Resource from "../Resource";
import { Attributions } from "../Attribution";
import { VectileDatasetResource } from "../cloud/CloudApiResource";


/**
 * {@link ProviderFactory} の標準実装
 *
 * コンストラクタで指定されたリソースに対し {@link Resource.resolveResource resolveResource()} を呼び出し、
 * その結果のリソースを元に StandardProvider を作成する。
 */
class StandardProviderFactory extends ProviderFactory {

    private _base_resource: Resource;
    private _create_metadata: ( source_id: string, source: OJson ) => TileProvider.MetaData;


    constructor( base_resource: Resource, options: StandardProviderFactory.Option = {} )
    {
        super();
        this._base_resource = base_resource;
        this._create_metadata = options.create_metadata ?? CREATE_DEFAULT_METADATA;
    }


    override createTileProvider( source_id: string, source: OJson ): TileProvider | null
    {
        const metadata = this._create_metadata( source_id, source );

        if ( !Array.isArray( source.tiles ) || typeof source.tiles[0] !== "string" ) {
            throw new Error( "Unsupported source: " + JSON.stringify( source ) );
        }

        const url_pattern = source.tiles[0];
        const is_mapray_cloud = url_pattern.startsWith( "https://api.mapray.com/vectile/" ); // ToDo: Remove after the bug is fixed
        let m;
        if ( m = STANDARD_TILE_URL_PATTERN.exec( url_pattern ) ) {
            const [ url, suffix ] = m.slice( 1 );
            let tile_suffix = suffix;
            if ( is_mapray_cloud ) {
                tile_suffix = ".mvt"; // ToDo: Remove after the bug is fixed
            }
            const resource = this._base_resource.resolveResource( url );
            return new StandardTileProvider( resource, { metadata, tile_suffix } );
        }
        else {
            const variables_start = ["{x}", "{y}", "{z}", "?", "#"].reduce<number | undefined>(( vs, key ) => {
                    const index = url_pattern.indexOf( key );
                    return index === -1 ? vs : !vs ? index : Math.min( index, vs );
            }, undefined);
            if ( !variables_start ) {
                throw new Error( "url_pattern doesnt contains {x}, {y} and {z}: " + url_pattern );
            }
            const index = url_pattern.lastIndexOf( "/", variables_start );
            if ( index === -1 ) {
                throw new Error( "Unsupported url_pattern: " + url_pattern );
            }
            const base_url_end = index + 1;
            const base_url = url_pattern.slice( 0, base_url_end );
            let tile_url_pattern = url_pattern.slice( base_url_end );
            if ( is_mapray_cloud && !tile_url_pattern.endsWith( ".mvt" ) ) {
                tile_url_pattern += ".mvt"; // ToDo: Remove after the bug is fixed
            }
            const resource = this._base_resource.resolveResource( base_url );
            return new StandardTileProvider( resource, { metadata, tile_url_pattern });
        }
    }


    override createSpriteProvider( location?: string ): SpriteProvider | null
    {
        if ( !location ) {
            return null;
        }
        return new StandardSpriteProvider( location );
    }
};



const STANDARD_TILE_URL_PATTERN = new RegExp( "^(.+)\\{z\\}/\\{x\\}/\\{y\\}(.*)$" ); // [...]{z}/{x}/{y}[...] : url, suffix


/**
 * Mapbox Style の Source 定義から標準のタイルメタ情報を生成
 */
function CREATE_DEFAULT_METADATA( source_id: string, source: OJson ): TileProvider.MetaData
{
    return {
        min_level: source.minzoom as number | undefined ?? 0,
        max_level: source.maxzoom as number | undefined ?? 22,
        attributions: source.attribution ? createAttributionsFromHtml( source.attribution as string ) : undefined,
    };
};


const HTML_LINK_PATTERN          = new RegExp("(.*)<a([^>]*)>([^<]*)</a>(.*)");                // [...]<a[...]>[...]</a>[...] : prev, attributes, inner, next
const HTML_LINK_HREF_PATTERN     = new RegExp(".*\\shref\\s*=\\s*('([^']+)'|\"([^\"]+)\").*"); // ... href = [["..."]|['...']] ...
const HTML_IMG_PATTERN           = new RegExp("(.*)<img([^>]*)/?\\s*>(.*)");                   // [...]<img[...]>[...] : prev, attributes, next
const HTML_IMG_SRC_PATTERN       = new RegExp(".*\\ssrc\\s*=\\s*('([^']+)'|\"([^\"]+)\").*");  // ... src = [["..."]|['...']] ... : src

/**
 * HTML で表現された著作権情報から Attributions オブジェクトを作成
 */
function createAttributionsFromHtml( attribution_html: string ): Attributions
{
    let display = attribution_html;
    let m;

    const imgs = [];
    // remove image tags
    while ( m = HTML_IMG_PATTERN.exec( display ) ) {
        let [ prev, attributes, next ] = m.slice( 1 );
        if ( m = HTML_IMG_SRC_PATTERN.exec(attributes) ) {
            const [ src_sq, src_dq ] = m.slice( 2 );
            imgs.push(src_sq ?? src_dq);
        }
        display = prev + next;
    }

    const links = [];
    // remove link tags
    while ( m = HTML_LINK_PATTERN.exec( display ) ) {
        let [ prev, attributes, inner, next ] = m.slice( 1 );
        if ( m = HTML_LINK_HREF_PATTERN.exec( attributes ) ) {
            const [ href_sq, href_dq ] = m.slice( 2 );
            links.push( href_sq ?? href_dq );
        }
        display = prev + inner + next;
    }

    const link = links[0];  // only use the first element
    const logo = imgs[0];   // only use the first element

    return Attributions.createFromJson([{ display, link, logo }]);
}



namespace StandardProviderFactory {


export interface Option
{
    /**
     * タイルのメタデータを生成する関数を指定します。
     */
    create_metadata?: ( source_id: string, source: OJson ) => TileProvider.MetaData;
}


} // namespace StandardProviderFactory


export { StandardProviderFactory, createAttributionsFromHtml };
