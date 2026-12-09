import { TileJson } from "./Tiles3DTypes";
import { CONTENT_FORMATS_SUPPORTED, MESH_FORMATS_SUPPORTED, MeshFileType, ContentFileType } from "./Tiles3DSupport";

export type { MeshFileType, ContentFileType };

/** 対応表の本体は `Tiles3DSupport.ts` の `CONTENT_FORMATS_SUPPORTED` */
export const SUPPORTED_CONTENT_FILE: readonly ContentFileType[] = CONTENT_FORMATS_SUPPORTED;

/** 対応表の本体は `Tiles3DSupport.ts` の `MESH_FORMATS_SUPPORTED` */
export const SUPPORTED_MESH_FILE: readonly MeshFileType[] = MESH_FORMATS_SUPPORTED;


export interface ValidateResult {
    format_error: string[];

    unsupported_file: string[];
}


export function validateTiles3DJson( json: TileJson ): ValidateResult
{
    const validate_result: ValidateResult = {
        format_error: [],
        unsupported_file: []
    };
    let num_missing_geometric_error = 0;

    // 深さ優先の前順 (根、子を先頭から)
    const stack = [ json.root ];
    while ( stack.length > 0 ) {
        const node = stack.pop() as TileJson.Node;
        _validateNode( node, validate_result );
        if ( !_hasGeometricError( node ) ) {
            ++num_missing_geometric_error;
        }
        stack.push( ...[ ...( node.children ?? [] ) ].reverse() );
    }

    // 通知は理由コード・feature・URL で重複を除くので、tileset と tile の欠落を 1 件にまとめる
    const missing_on: string[] = [];
    if ( !_hasGeometricError( json ) ) {
        missing_on.push( "the tileset" );
    }
    if ( num_missing_geometric_error > 0 ) {
        missing_on.push( num_missing_geometric_error + " tile(s)" );
    }
    if ( missing_on.length > 0 ) {
        validate_result.format_error.push( "geometricError is missing on " + missing_on.join( " and on " ) );
    }

    return validate_result;
}


function _hasGeometricError( json: { geometricError?: number } ): boolean
{
    // null も Tiles3DNode では 0 になるので欠落として数える
    return json.geometricError !== undefined && json.geometricError !== null;
}


/**
 * 3D Tiles Node 検証 (結果は validate_result へ足す)
 */
function _validateNode( node: TileJson.Node, validate_result: ValidateResult ): void
{
    const contents = node.content ? [node.content] : ( node.contents ?? [] );
    for ( const content of contents ) {
        const uri = content.uri ?? content.url ?? "";
        const file_type = _getContentFileType( uri );
        // 3D Tiles の形式の拡張子でなければ、形式は取得後に中身で決まる (RequestManager)
        if ( file_type && KNOWN_CONTENT_FILE.includes( file_type as ContentFileType ) ) {
            const result = SUPPORTED_CONTENT_FILE.find( ( value ) => {
                return value === file_type;
            } );

            if ( result === undefined ) {
                validate_result.unsupported_file.push( uri );
            }
        }
    }
}


/** 3D Tiles の仕様が定める content 形式の拡張子 (対応の有無を問わない) */
const KNOWN_CONTENT_FILE: readonly ContentFileType[] = [ "json", "glb", "gltf", "b3dm", "i3dm", "pnts", "cmpt" ];


/**
 * uri の拡張子が 3D Tiles の content 形式のどれかか (対応の有無を問わない)
 */
export function isKnownContentFileType( uri: string ): boolean
{
    const file_type = _getContentFileType( uri );
    return file_type !== undefined && KNOWN_CONTENT_FILE.includes( file_type as ContentFileType );
}


/**
 * @returns uri の拡張子 (小文字)。無ければ undefined
 */
function _getContentFileType( uri: string )
{
    // Tiles3DNodeContent._setContentType と同じく、クエリ/ハッシュを除き大文字小文字を区別しない
    const name = uri.split( "?" )[0].split( "#" )[0].split( "/" ).pop() ?? "";
    const dot = name.lastIndexOf( "." );
    return dot < 0 ? undefined : name.slice( dot + 1 ).toLowerCase();
}
