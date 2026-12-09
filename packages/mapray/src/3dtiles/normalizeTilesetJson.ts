import { TileJson } from "./Tiles3DTypes";
import { Tiles3DNode } from "./Tiles3DNode";


/**
 * tileset JSON を 1.0/1.1 互換のために正規化する。
 *
 * - 3D Tiles 1.0 の content.url を content.uri へ写す
 * - uri が無い content は空文字にする
 * - それ以外の構造フィールドは変更しない
 */
export function normalizeTilesetJson( json: TileJson ): TileJson
{
    _normalizeNode( json.root, 0 );
    return json;
}


function _normalizeNode( node: TileJson.Node, depth: number ): void
{
    if ( node.content ) {
        _normalizeContent( node.content );
    }

    if ( node.contents ) {
        for ( const content of node.contents ) {
            _normalizeContent( content );
        }
    }

    // ノード構築と同じ深さで打ち切る。ここはまだ検証前の生 JSON を辿るので、
    // 上限が無いと Tiles3DNode に届く前にスタックが溢れる。
    if ( node.children && depth < Tiles3DNode.MAX_NODE_DEPTH ) {
        for ( const child of node.children ) {
            _normalizeNode( child, depth + 1 );
        }
    }
}


function _normalizeContent( content: TileJson.Content ): void
{
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const c = content as any;
    if ( ( c.uri === undefined || c.uri === "" ) && typeof c.url === "string" ) {
        c.uri = c.url;
    }
    if ( c.uri === undefined ) {
        c.uri = "";
    }
}
