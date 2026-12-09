import B3dProvider from "./B3dProvider";
import Resource, { URLResource } from "./Resource";
import { dropLogoDisplay } from "./Attribution";

/**
 * 標準 B3D プロバイダ
 */
class StandardB3dProvider extends B3dProvider {

    /**
     * resource B3D定義(json)リソース。
     * @param {mapray.Resource} resource
     */
    constructor( resource: Resource | StandardB3dProvider.ResourceInfo ) {
        super( new StandardB3dProvider.Hook( resource ) );
    }
}



namespace StandardB3dProvider {



export interface ResourceInfo {
    url: string;

    option?: Resource.Option;
}



/**
 * 標準 B3D プロバイダフックの実装
 */
export class Hook implements B3dProvider.Hook {

    private _suffix: string;

    private _tile_index_resource: Resource;

    private _resource!: Resource;


    /**
     * resource B3D定義(json)リソース。
     * @param {mapray.Resource} resource
     */
    constructor( resource: Resource | StandardB3dProvider.ResourceInfo ) {
        this._suffix = ".bin";
        if ( resource instanceof Resource ) {
            this._tile_index_resource = resource;
        }
        else if ( resource.url ) {
            this._tile_index_resource = new URLResource( resource.url, resource.option );
        }
        else {
            throw new Error("unsupported resource");
        }
    }


    private _createTilePath( level: number, x: number, y: number, z: number ) {
        return level + "/" + x + "/" + y + "/" + z + this._suffix;
    }


    async init( options?: { signal?: AbortSignal } ): Promise<B3dProvider.Info>
    {
        const info = await this._tile_index_resource.loadAsJson( {
            signal: options?.signal
        } ) as B3dProvider.Info | B3dProvider.CloudInfo;

        // logo_display は Mapray Cloud から読んだときだけ使う
        const trusted = this._tile_index_resource.isFromMaprayCloud();
        if ( B3dProvider.isCloudInfo( info ) ) {
            this._resource = this._tile_index_resource.resolveResource( info.url );
            return { ...info.fileinfo, attributions: trusted ? info.attributions : dropLogoDisplay( info.attributions ) };
        }
        else {
            if ( info.url ) {
                this._resource = this._tile_index_resource.resolveResource( info.url );
            }
            else {
                this._resource = this._tile_index_resource;
            }
            return trusted ? info : { ...info, attributions: dropLogoDisplay( info.attributions ) };
        }
    }


    async requestTile( level: number, x: number, y: number, z: number, options?: { signal?: AbortSignal } ): Promise<ArrayBuffer>
    {
        return await this._resource.loadSubResourceAsBinary( this._createTilePath( level, x, y, z ), {
            signal: options?.signal
        })
    }

}



} // namespace StandardB3dProvider



export default StandardB3dProvider;
