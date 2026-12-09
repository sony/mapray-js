// 3D Tiles の単体テストが URI の解決を URL と照らすときに使う基準の URL


/** 相対参照を `URL` で解いて比べるときの、root tileset の仮の場所 */
export const ROOT_TILESET_URL = "https://root.example/data/root/tileset.json";


/**
 * `uri` を、`base_uris` を root tileset から順に辿ったファイルに書かれたものとして URL (RFC 3986 5.2 の相対参照の解決) で解いた href
 */
export function resolveWithUrl( base_uris, uri )
{
    let base = ROOT_TILESET_URL;
    for ( const base_uri of base_uris ) {
        base = new URL( base_uri, base ).href;
    }
    return new URL( uri, base ).href;
}
