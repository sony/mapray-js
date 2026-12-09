import DemProvider from "./DemProvider";
import CredentialMode from "./CredentialMode";
import Resource, { URLResource } from "./Resource";
import { dropLogoDisplay } from "./Attribution";



/**
 * 標準 DEM プロバイダ
 *
 * 汎用的な DEM プロバイダ実装です。
 */
class StandardDemProvider extends DemProvider {

    constructor( resource: Resource | StandardDemProvider.ResourceInfo )  {
        super( new StandardDemProvider.Hook( resource ) );
    }

}



namespace StandardDemProvider {



export class Hook implements DemProvider.Hook {

    private _tile_index_resource: Resource;

    private _resource: Resource | null;

    private _info!: DemProvider.Info;


    constructor( resource: Resource | StandardDemProvider.ResourceInfo )
    {
        // { prefix } 形式は url を持たず、そのままでは不正な URL を読みにいくため、移行先を示して止める
        if ( !( resource instanceof Resource ) && "prefix" in resource ) {
            throw new TypeError( "StandardDemProvider no longer accepts { prefix }; place an info.json next to the tiles and pass new URLResource( \".../info.json\" ), or pass cloudApi.getDefaultDemAsResource() for Mapray Cloud DEM" );
        }
        this._tile_index_resource = (resource instanceof Resource) ? resource : new URLResource( resource.url, {
            transform: url => ( { url, credentials: resource.credentials ?? CredentialMode.OMIT, headers: resource.headers } ),
        } );
        this._resource            = null;
    }


    async init( options?: { signal?: AbortSignal } ): Promise<Required<DemProvider.Info>>
    {
        const info = await this._tile_index_resource.loadAsJson( {
            signal: options?.signal
        } ) as DemProvider.CloudInfo | DemProvider.Info;
        if ( DemProvider.isCloudInfo( info ) ) {
            // cloud dataset
            this._resource = this._tile_index_resource.resolveResource( info.url );
            this._info     = { ...info.fileinfo, attributions: info.attributions }; // 旧フォーマットの場合、bbox以外はデフォルト値を設定
        }
        else {
            // 全世界 DEM or ローカルの DEM
            // 全世界 DEM のフォーマットの新旧の区別は Resource 作成部分( DefaultDemResource )で行い、json の内容を調整
            this._resource = this._tile_index_resource;
            this._info     = info;
        }
        // logo_display は Mapray Cloud から読んだときだけ使う
        if ( !this._tile_index_resource.isFromMaprayCloud() ) {
            this._info = { ...this._info, attributions: dropLogoDisplay( this._info.attributions ) };
        }

        return Promise.resolve( DemProvider.applyInfoWithDefaults( this._info ) );
    }


    async requestTile( z: number, x: number, y: number, options?: { signal: AbortSignal } ): Promise<ArrayBuffer>
    {
        if ( !this._resource ) {
            throw new Error( "StandardDemProvider is not initialized" );
        }
        return await this._resource.loadSubResourceAsBinary( z + "/" + x + "/" + y + StandardDemProvider.DEFAULT_SUFFIX, {
                signal: options?.signal,
        } );
    }

}



export const DEFAULT_SUFFIX = ".bin";



export interface ResourceInfo {

    /**
     */
    url: string;

    /**
     * info.json とタイルの要求に使うクレデンシャルモード
     *
     * @defaultValue {@link CredentialMode.OMIT}
     */
    credentials?: CredentialMode;

    /**
     * info.json とタイルの要求に追加するヘッダーの辞書
     */
    headers?: HeadersInit;
}



} // namespace StandardDemProvider



export default StandardDemProvider;
