/**
 * glTF が付けた url をモデルの URL で解決する。url の無い問題にはモデルの URL を付ける
 *
 * glTF の中の要素を指す url は `#/materials/5` のような JSON ポインタの断片で届く。
 * `base` が相対 URL だと `URL()` を作れないので、断片はモデルの URL に繋いで、どのモデルの問題かが分かる形にする。
 */
export function resolveGltfUrl( url: string | undefined, base: string | undefined ): string | undefined
{
    if ( url === undefined || base === undefined ) {
        return url ?? base;
    }
    try {
        return new URL( url, base ).href;
    }
    catch ( _e ) {
        return url.startsWith( "#" ) ? base.replace( /#.*$/, "" ) + url : url;
    }
}
