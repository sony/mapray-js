/**
 * データ (tileset / subtree / glTF) に書かれた URI の解決・正規化・許可判定
 *
 * 解決した URL は provider へ渡す値であり、循環検出・通知・glTF 外部参照の基準にも同じ値を使う。
 * 相対のまま返す URL は root tileset の URL からの相対参照で、provider がその URL に対して解く。
 */


/**
 * root tileset に書かれた URI の解決の基準
 *
 * root tileset の URL は provider だけが知るので、その中の URI は相対参照のまま provider へ渡す。
 */
export const ROOT_TILESET_BASE_URL = "";


/** 絶対 URI のスキーム (RFC 3986 3.1: ALPHA *( ALPHA / DIGIT / "+" / "-" / "." ) ":") */
const URI_SCHEME_PATTERN = /^([a-z][a-z0-9+.-]*):/i;

/** WHATWG URL が URL の前後から除く C0 制御文字と空白 */
// eslint-disable-next-line no-control-regex
const URL_SURROUNDING_SPACES = /^[\u0000-\u0020]+|[\u0000-\u0020]+$/g;

/** データ由来の URI で取得してよいスキーム。仕様 (URIs) が必須とするのは相対参照と data: で、他は任意 */
const ALLOWED_URI_SCHEMES = [ "data", "http", "https", "blob" ];


/**
 * データ (tileset / subtree / glTF) に書かれた URI を取得してよいか
 *
 * 相対参照 (スキーム無し。`//host/path` の network-path reference を含む) と、
 * `data:`・`http:`・`https:`・`blob:` だけを受ける。`file:`・`javascript:` 等は取得しない。
 * アプリが `Resource.setFilter` で絞る前の、SDK 側の最低線。
 */
export function isAllowedContentUri( uri: string ): boolean
{
    // WHATWG URL は先頭・末尾の C0 制御文字と空白を除き、タブと改行をどこでも消してからスキームを読む。同じ形にしてから判定する
    const cleaned = uri.charCodeAt( 0 ) <= 0x20 || uri.charCodeAt( uri.length - 1 ) <= 0x20 || /[\t\n\r]/.test( uri )
        ? uri.replace( URL_SURROUNDING_SPACES, "" ).replace( /[\t\n\r]/g, "" ) : uri;
    const match = URI_SCHEME_PATTERN.exec( cleaned );
    return match === null || ALLOWED_URI_SCHEMES.includes( match[1].toLowerCase() );
}


/**
 * `uri` を、`base_url` が指すファイルからの相対参照として解決する (RFC 3986 5.2)
 *
 * スキームを持つ URL になるものは `URL.href` の形にする。そうでないもの (`base_url` が相対) は
 * `.` / `..` を畳んだ相対参照を返す。root より上を指す先頭の `..` は provider が解くので残す。
 * `\` は `URL` と同じくパスの区切りとして扱う。パーセント符号化はしない。
 *
 * @param base_url  基準のファイルの URL ({@link ROOT_TILESET_BASE_URL} なら root tileset)
 * @param uri  データに書かれた URI
 */
export function resolveContentUri( base_url: string, uri: string ): string
{
    if ( URI_SCHEME_PATTERN.test( uri ) ) {
        return _toHref( uri ) ?? uri;
    }

    if ( URI_SCHEME_PATTERN.test( base_url ) ) {
        const href = _toHref( uri, base_url );
        if ( href !== undefined ) {
            return href;
        }
    }

    const base = _splitReference( base_url );
    const ref = _splitReference( uri );

    if ( ref.authority !== undefined ) {
        return ref.authority + _removeDotSegments( ref.path ) + ref.suffix;
    }

    const authority = base.authority ?? "";

    if ( ref.path === "" ) {
        // 同じ文書の中を指す参照 ("?q" / "#f")。クエリが無ければ基準のクエリを引き継ぐ
        const query = ref.suffix.startsWith( "?" ) ? "" : _queryOf( base.suffix );
        return authority + base.path + query + ref.suffix;
    }

    if ( ref.path.startsWith( "/" ) ) {
        return authority + _removeDotSegments( ref.path ) + ref.suffix;
    }

    const base_dir = base.path.slice( 0, base.path.lastIndexOf( "/" ) + 1 );
    const merged = authority !== "" && base_dir === "" ? "/" + ref.path : base_dir + ref.path;

    return authority + _removeDotSegments( merged ) + ref.suffix;
}


/**
 * root tileset からの相対参照として `uri` を正規化する
 *
 * `resolveContentUri( ROOT_TILESET_BASE_URL, uri )` と同じ。
 */
export function normalizeContentUri( uri: string ): string
{
    return resolveContentUri( ROOT_TILESET_BASE_URL, uri );
}


/**
 * implicit tiling のテンプレート URI の `{level}` `{x}` `{y}` `{z}` を埋める
 *
 * 展開してから解決する。先に解決すると絶対 URL の `{` が符号化されて変数が見つからなくなる。
 */
export function expandTemplateUri( template: string, level: number, coords: { x: number, y: number, z?: number } ): string
{
    // 変数は出現ごとに置換する。lib が es2017 なので replaceAll は使えない
    let uri = template.split( "{level}" ).join( level.toString() );
    uri = uri.split( "{x}" ).join( coords.x.toString() );
    uri = uri.split( "{y}" ).join( coords.y.toString() );
    if ( coords.z != undefined ) {
        uri = uri.split( "{z}" ).join( coords.z.toString() );
    }

    return uri;
}


function _toHref( uri: string, base?: string ): string | undefined
{
    try {
        return new URL( uri, base ).href;
    }
    catch ( _e ) {
        return undefined;
    }
}


/**
 * 相対参照を `//authority`・パス・クエリとフラグメント (`?...#...`) に分ける。パスの `\` は `/` にする
 */
function _splitReference( reference: string ): { authority?: string, path: string, suffix: string }
{
    const end = reference.search( /[?#]/ );
    const suffix = end < 0 ? "" : reference.slice( end );
    let path = ( end < 0 ? reference : reference.slice( 0, end ) ).replace( /\\/g, "/" );

    let authority: string | undefined;
    if ( path.startsWith( "//" ) ) {
        const slash = path.indexOf( "/", 2 );
        authority = slash < 0 ? path : path.slice( 0, slash );
        path = slash < 0 ? "" : path.slice( slash );
    }

    return { authority, path, suffix };
}


function _queryOf( suffix: string ): string
{
    if ( !suffix.startsWith( "?" ) ) {
        return "";
    }
    const hash = suffix.indexOf( "#" );
    return hash < 0 ? suffix : suffix.slice( 0, hash );
}


/**
 * パスの `.` / `..` を畳む (RFC 3986 5.2.4)
 *
 * 相対パスで畳めない先頭の `..` は残す (基準が相対なので、その先は provider が解く)。
 */
function _removeDotSegments( path: string ): string
{
    const is_absolute = path.startsWith( "/" );
    const segments = ( is_absolute ? path.slice( 1 ) : path ).split( "/" );
    const out: string[] = [];

    for ( let i = 0; i < segments.length; ++i ) {
        const segment = segments[i];

        if ( segment === "." || segment === ".." ) {
            if ( segment === ".." ) {
                if ( out.length > 0 && out[out.length - 1] !== ".." ) {
                    out.pop();
                }
                else if ( !is_absolute ) {
                    out.push( ".." );
                }
            }
            // 末尾の "a/." と "a/b/.." はディレクトリ "a/" を指す
            if ( i === segments.length - 1 ) {
                out.push( "" );
            }
            continue;
        }

        out.push( segment );
    }

    if ( is_absolute ) {
        // RFC 3986 5.2.4 の注: 畳んだ結果が "//" で始まると authority と読まれるので "/." を前に付ける
        const absolute = "/" + out.join( "/" );
        return absolute.startsWith( "//" ) ? "/." + absolute : absolute;
    }

    // 空は基準の文書そのもの、先頭の "x:" はスキーム (RFC 3986 4.2)、先頭の "/" はホスト基準の絶対パスと読まれるので "./" を前に付ける
    const relative = out.join( "/" );
    return ( path !== "" && relative === "" ) || out[0].includes( ":" ) || relative.startsWith( "/" ) ? "./" + relative : relative;
}
