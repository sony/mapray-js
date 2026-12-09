/** 認証情報が含まれやすいクエリパラメータ名 (GooglePhotorealisticTiles3DProvider の key / session 等) */
const CREDENTIAL_QUERY_PARAMS = [ "key", "session", "token", "access_token", "access-token", "signature", "sig", "api_key", "apikey", "password", "client_secret", "auth" ];

/** 署名付き URL (AWS / Google Cloud) はパラメータ名が `X-Amz-Signature` `X-Goog-Credential` のようにプレフィックスで揃うため、プレフィックスで判定する */
const CREDENTIAL_QUERY_PREFIXES = [ "x-amz-", "x-goog-" ];


/**
 * ログ・通知用の URL から userinfo、クエリパラメータ、およびフラグメント内の認証情報 (クレデンシャル) を除去する
 *
 * フラグメントは OAuth の `#access_token=…` のように認証情報を含む場合があるため、クエリと同様に処理する。
 * `?a=1?key=S` の 2 つ目の `?` もサーバによっては区切り文字として解釈されるため、`&` と同様の区切りとみなす。
 */
export function sanitizeUrlForNotification( url: string | undefined ): string | undefined
{
    if ( url === undefined ) {
        return undefined;
    }
    let href: string;
    try {
        const parsed = new URL( url );
        parsed.username = "";
        parsed.password = "";
        href = parsed.href;
    }
    catch {
        href = url.replace( /^((?:[a-z][a-z0-9+.-]*:)?\/\/)[^\s/?#]*@/i, "$1" );
    }
    const h = href.indexOf( "#" );
    const q = href.indexOf( "?" );
    const end = h >= 0 ? h : href.length;
    const query_start = ( q >= 0 && q < end ) ? q : end;
    const base = href.slice( 0, query_start );
    const query = query_start < end ? removeCredentialParams( href.slice( query_start + 1, end ) ) : null;
    const hash = h >= 0 ? removeCredentialParams( href.slice( h + 1 ) ) : null;
    return base + ( query !== null ? "?" + query : "" ) + ( hash !== null ? "#" + hash : "" );
}


/**
 * `&` または `?` で区切られた `name=value` の列から、認証情報に該当するパラメータを除去する。すべて除去された場合は null を返す
 */
function removeCredentialParams( params: string ): string | null
{
    const tokens = params.split( /([&?])/ );
    let result: string | null = null;
    for ( let i = 0; i < tokens.length; i += 2 ) {
        const pair = tokens[i];
        if ( isCredentialQueryName( decodeQueryComponent( pair.split( "=" )[0] ) ) ) {
            continue;
        }
        result = result === null ? pair : result + tokens[i - 1] + pair;
    }
    return result;
}



/**
 * 通知やログメッセージ内に埋め込まれた URL から、userinfo、クエリパラメータ、およびフラグメント内の認証情報を除去する
 *
 * 空白区切りのトークンのうち `?` または `#` を含むものを URL とみなす。`<url>: <原因>` のように末尾に付く句読点は URL に含めない。
 */
export function sanitizeTextForNotification( text: string ): string
{
    // クエリを持たない URL の userinfo は後段の置換対象外となるため、先に除去する
    return text.replace( /((?:\b[a-z][a-z0-9+.-]*:)?\/\/)[^\s/?#]*@/gi, "$1" )
               .replace( /[^\s?#]*[?#]\S*?(?=[:,;.)\]]*(?:\s|$))/g, word => sanitizeUrlForNotification( word ) ?? word );
}

/** `%74oken` は `token` にデコードされてサーバに届き、大文字・小文字を区別しないサーバもあるため、デコードおよび小文字化して判定する */
function isCredentialQueryName( name: string ): boolean
{
    const lower = name.toLowerCase();
    return CREDENTIAL_QUERY_PARAMS.includes( lower ) || CREDENTIAL_QUERY_PREFIXES.some( prefix => lower.startsWith( prefix ) );
}


function decodeQueryComponent( component: string ): string
{
    try {
        return decodeURIComponent( component.replace( /\+/g, " " ) );
    }
    catch {
        return component;
    }
}
