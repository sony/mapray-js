import PointCloudProvider from "./PointCloudProvider";
import GeoMath from "./GeoMath";
import Resource, { URLResource } from "./Resource";
import { cfa_assert } from "./util/assertion";
import { dropLogoDisplay } from "./Attribution";



class StandardPointCloudProvider extends PointCloudProvider {

    constructor( resource: Resource | StandardPointCloudProvider.ResourceInfo, option: StandardPointCloudProvider.Option = {} ) {
        super( new StandardPointCloudProvider.Hook( resource, option ), option );
    }

}



namespace StandardPointCloudProvider {



export class Hook implements PointCloudProvider.Hook {

    private _suffix: string;

    private _info_resource: Resource;

    private _resource!: Resource;

    /* init 後に確定する */
    private _format!: string;

    /**
     * resource 点群定義(json)リソース
     * @param resource リソース
     */
    constructor( resource: Resource | StandardPointCloudProvider.ResourceInfo, _option: StandardPointCloudProvider.Option = {} ) {
        this._suffix = ".xyz";
        if ( resource instanceof Resource ) {
            this._info_resource = resource;
        }
        else if ( resource.url ) {
            this._info_resource = new URLResource( resource.url, resource.option );
        }
        else {
            throw new Error( "unsupported resource" );
        }
    }


    private _createPath( level: number, x: number, y: number, z: number ) {
        return level + "/" + x + "/" + y + "/" + z + this._suffix;
    }


    async init(): Promise<PointCloudProvider.Info> {
        const infoOrCloudInfo = await this._info_resource.loadAsJson() as PointCloudProvider.Info | PointCloudProvider.CloudInfo;

        let info: PointCloudProvider.Info;
        if ( PointCloudProvider.isCloudInfo( infoOrCloudInfo ) ) {
            this._resource = this._info_resource.resolveResource( infoOrCloudInfo.url );
            info = { ...infoOrCloudInfo.fileinfo, attributions: infoOrCloudInfo.attributions };
        }
        else {
            info = infoOrCloudInfo;
            if ( info.url ) {
                this._resource = this._info_resource.resolveResource( info.url );
            }
            else {
                this._resource = this._info_resource;
            }
        }

        this._format = info.format;

        // logo_display は Mapray Cloud から読んだときだけ使う
        return this._info_resource.isFromMaprayCloud() ? info : { ...info, attributions: dropLogoDisplay( info.attributions ) };
    }


    async requestTile( level: number, x: number, y: number, z: number, options?: { signal?: AbortSignal } ): Promise<PointCloudProvider.Data> {
        const path = this._createPath( level, x, y, z );
        const buffer = await this._resource.loadSubResourceAsBinary( path, {
                signal: options?.signal,
        } );

        const { header, byteLength } = PointCloudProvider.readHeader( buffer );
        const body = PointCloudProvider.createBody( this._format, buffer, byteLength, header.numPoints );
        const metadata = header.numMeta > 0 ? new Float32Array( buffer, byteLength + body.byteLength ) : undefined;
        return { header, body, metadata };
    }


    toString() {
        return "StandardPointCloudProvider(" + this._resource.toString() + ")";
    }
}



export interface Option extends PointCloudProvider.Option {
}


export interface ResourceInfo {
    url: string;

    option?: Resource.Option;
}



export interface Task {
    id: number;

    abortController: AbortController;
}



} // namespace StandardPointCloudProvider


export default StandardPointCloudProvider;
