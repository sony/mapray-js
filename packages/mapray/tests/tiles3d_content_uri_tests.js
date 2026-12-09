// content uri のスキームの制限・正規化・相対参照の解決 (ContentUri)

import { isAllowedContentUri, normalizeContentUri, resolveContentUri } from "../dist/es/3dtiles/ContentUri";
import { ROOT_TILESET_URL, resolveWithUrl } from "./helpers/tiles3d_url";


// 仕様 (URIs) は相対参照と埋め込みリソースを必須、他のスキームを任意とする。受けるのは相対参照と data:・http:・https:・blob: だけ
test( "isAllowedContentUri accepts relative references and the data/http/https/blob schemes only", () => {
    const allowed = [ "tiles/a.glb", "./a.glb", "../a.glb", "/abs/a.glb", "//host/path/a.glb", "a.glb?x=file:///etc", "a.glb#javascript:",
                      "data:application/octet-stream;base64,AA==", "DATA:model/gltf-binary;base64,AA==",
                      "http://example.com/a.glb", "HTTP://EXAMPLE.COM/a.glb", "https://example.com/a.glb", "Https://x/y",
                      "blob:https://example.com/5b0a-3c", "タイル🌏.glb", "", "tiles/a:b.glb", "1:x" ];
    for ( const uri of allowed ) {
        expect( [ uri, isAllowedContentUri( uri ) ] ).toEqual( [ uri, true ] );
    }
    const rejected = [ "file:///etc/passwd", "FILE:///etc/passwd", "javascript:alert(1)", "JAVASCRIPT:alert(1)", "ftp://host/a.glb",
                       "mailto:a@example.com", "chrome-extension://abc/a.glb", "about:blank", "ws://host/", "a:b/tile.glb",
                       "http+unix://x", "x-custom:anything", "c:/tiles/a.glb" ];
    for ( const uri of rejected ) {
        expect( [ uri, isAllowedContentUri( uri ) ] ).toEqual( [ uri, false ] );
    }
} );


// プロトコル相対の content uri はホストを持つので、パスの畳み込みでホストを消してはいけない
test( "normalizeContentUri keeps the host of a protocol-relative uri and folds only its path", () => {
    expect( normalizeContentUri( "//example.com/a/./b/../c.glb" ) ).toBe( "//example.com/a/c.glb" );
    expect( normalizeContentUri( "//example.com" ) ).toBe( "//example.com" );
    expect( normalizeContentUri( "/a/./b/../c.glb" ) ).toBe( "/a/c.glb" );
    expect( normalizeContentUri( "a/./b/../c.glb" ) ).toBe( "a/c.glb" );
} );


// RFC 3986 5.4 の参照の例。基準が相対パス (root tileset からの相対) でも、URL が解いたものと同じ資源を指す
test( "resolveContentUri addresses what URL addresses for the RFC 3986 examples against a relative base", () => {
    const references = [
        "g", "./g", "g/", "/g", "//g", "?y", "g?y", "#s", "g#s", "g?y#s", ";x", "g;x", "g;x?y#s", "", ".", "./", "..", "../",
        "../g", "../..", "../../", "../../g", "../../../g", "../../../../g", "/./g", "/../g", "g.", ".g", "g..", "..g",
        "./../g", "./g/.", "g/./h", "g/../h", "g;x=1/./y", "g;x=1/../y", "g?y/./x", "g?y/../x", "g#s/./x", "g#s/../x", "http:g",
        // 先頭のセグメントの ":" をスキームと読ませない
        "x/../https:/a", "../../../data:x",
    ];
    for ( const base of [ "b/c/d;p?q", "//host.example/b/c/d;p?q", "ext\\sub\\tileset.json" ] ) {
        expect( references.map( uri => [ base, uri, new URL( resolveContentUri( base, uri ), ROOT_TILESET_URL ).href ] ) )
            .toEqual( references.map( uri => [ base, uri, resolveWithUrl( [ base ], uri ) ] ) );
    }
    expect( resolveContentUri( "b/c/d;p?q", "../../../g" ) ).toBe( "../g" );
    expect( resolveContentUri( "b/c/d;p?q", "../.." ) ).toBe( "./" );
    expect( resolveContentUri( "", "x/../https:/a" ) ).toBe( "./https:/a" );
} );


// URL は先頭・末尾の C0 制御文字と空白を除き、タブと改行を消してからスキームを読む。判定も同じ形で行わないと file: が通る
test.each( [
    [ "a leading space",          " file:///tmp/a.bin" ],
    [ "a leading control char",   "\u0001file:///tmp/a.bin" ],
    [ "a tab inside the scheme",  "fi\tle:///tmp/a.bin" ],
    [ "a newline inside the scheme", "java\nscript:alert(1)" ],
] )( "isAllowedContentUri rejects a disallowed scheme hidden by %s", ( _label, uri ) => {
    expect( new URL( uri, ROOT_TILESET_URL ).protocol ).not.toMatch( /^https?:$/ );
    expect( isAllowedContentUri( uri ) ).toBe( false );
} );


test( "isAllowedContentUri accepts an allowed scheme with surrounding spaces", () => {
    expect( isAllowedContentUri( " https://a.example/b.glb " ) ).toBe( true );
} );


// ".." で消えたセグメントの後に空のセグメントが来ると、畳んだ結果が "/" や "//" で始まり、ホスト基準や別ホストになる
test.each( [
    [ "a/..//b.glb" ],
    [ "/a/..//other.example/b.glb" ],
    [ "a/..///other.example/b.glb" ],
] )( "normalizeContentUri keeps %s under the host and directory that URL resolves to", ( uri ) => {
    expect( new URL( normalizeContentUri( uri ), ROOT_TILESET_URL ).href ).toBe( resolveWithUrl( [], uri ) );
} );
