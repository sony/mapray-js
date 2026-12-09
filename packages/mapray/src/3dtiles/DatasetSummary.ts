import type Tiles3DScene from "./Tiles3DScene";
import type { Tiles3DLoadSink } from "./Tiles3DLoadContext";
import { LogSource, type MaprayError } from "../MaprayError";


/**
 * 読み込んだ範囲で分かったデータセットの性質 (テクスチャの寸法と tileset_info)。
 * 読み込みの協力クラスからの報告は Tiles3DScene が {@link Tiles3DLoadSink} として受けて転送する。
 * @internal
 */
class DatasetSummary implements Pick<Tiles3DLoadSink, "addTextureSizeInfo" | "initTilesetInfo" | "mergeExternalTilesetInfo"> {

    /** 読み込んだタイルに入っていたテクスチャの寸法。鍵は `"幅x高さ"` */
    private _texture_sizes: Map<string, number> = new Map();

    /** 読み込んだテクスチャのうち、上限を超えて縮小した枚数 */
    private _downscaled_count: number = 0;

    /** tileset.json を読み終えるまで undefined。外部 tileset を読むたびに合算する */
    private _tileset_info?: Tiles3DScene.TilesetInfo;


    /**
     * 観測したテクスチャの寸法の一覧 (枚数の多い順) と最大辺長
     */
    getTextureSizeInfo(): Tiles3DScene.TextureSizeInfo
    {
        let longest_side = 0;
        const sizes: Tiles3DScene.TextureSizeEntry[] = [];
        for ( const [ key, count ] of this._texture_sizes ) {
            const [ width, height ] = key.split( "x" ).map( Number );
            longest_side = Math.max( longest_side, width, height );
            sizes.push( { width, height, count } );
        }
        sizes.sort( ( a, b ) => b.count - a.count || b.width * b.height - a.width * a.height );
        return { sizes, longest_side, downscaled_count: this._downscaled_count };
    }


    addTextureSizeInfo( info: readonly Tiles3DLoadSink.TextureSize[] ): void
    {
        for ( const e of info ) {
            const key = `${e.source_width}x${e.source_height}`;
            this._texture_sizes.set( key, ( this._texture_sizes.get( key ) ?? 0 ) + 1 );
            if ( e.width < e.source_width || e.height < e.source_height ) {
                this._downscaled_count++;
            }
        }
    }


    /** tileset.json を読み終えるまで `undefined` */
    get tileset_info(): Readonly<Tiles3DScene.TilesetInfo> | undefined
    {
        return this._tileset_info;
    }


    initTilesetInfo( version: string, extensions_used: readonly string[], extensions_required: readonly string[],
                     unsupported: readonly MaprayError[] ): void
    {
        this._tileset_info = {
            version: version,
            extensions_used: Object.freeze( [ ...extensions_used ] ),
            extensions_required: Object.freeze( [ ...extensions_required ] ),
            unsupported: Object.freeze( unsupported.map( error => error.toLogItem( LogSource.TILES_3D ) ) ),
            external_tilesets: 0,
        };
    }


    mergeExternalTilesetInfo( extensions_used: readonly string[], extensions_required: readonly string[],
                              unsupported: readonly MaprayError[] ): void
    {
        if ( !this._tileset_info ) {
            // 外部 tileset は root の読み込み後にしか現れないはずだが、無い場合は何もしない
            return;
        }
        this._tileset_info = {
            version: this._tileset_info.version,
            extensions_used: Object.freeze( _unionStrings( this._tileset_info.extensions_used, extensions_used ) ),
            extensions_required: Object.freeze( _unionStrings( this._tileset_info.extensions_required, extensions_required ) ),
            unsupported: Object.freeze( [ ...this._tileset_info.unsupported, ...unsupported.map( error => error.toLogItem( LogSource.TILES_3D ) ) ] ),
            external_tilesets: this._tileset_info.external_tilesets + 1,
        };
    }

}


/**
 * 重複を除いた和集合 (順序は a → b の初出順)。{@link Tiles3DScene.TilesetInfo} の合算に使う。
 */
function _unionStrings( a: readonly string[], b: readonly string[] ): string[]
{
    return [ ...new Set( [ ...a, ...b ] ) ];
}



export default DatasetSummary;
