import Resource, { URLResource } from "../dist/es/Resource";
import CredentialMode from "../dist/es/CredentialMode";


const imageUrl = "http://localhost/tiles/3/4/5.png";
const blobUrl = "blob:mock-image";
const originalFetch = Object.getOwnPropertyDescriptor( global, "fetch" );
const originalCreateObjectURL = Object.getOwnPropertyDescriptor( URL, "createObjectURL" );
const originalRevokeObjectURL = Object.getOwnPropertyDescriptor( URL, "revokeObjectURL" );


function restoreProperty( target, key, descriptor ) {
    if ( descriptor ) {
        Object.defineProperty( target, key, descriptor );
    }
    else {
        delete target[key];
    }
}


beforeEach( () => {
    Object.defineProperty( global, "fetch", {
        configurable: true,
        writable: true,
        value: jest.fn().mockResolvedValue( {
            ok: true,
            blob: jest.fn().mockResolvedValue( new Blob( [], { type: "image/png" } ) ),
        } ),
    } );
    Object.defineProperty( URL, "createObjectURL", {
        configurable: true,
        value: jest.fn().mockReturnValue( blobUrl ),
    } );
    Object.defineProperty( URL, "revokeObjectURL", {
        configurable: true,
        value: jest.fn(),
    } );
    jest.spyOn( global, "Image" ).mockImplementation( () => ( {
        get src() { return this.loadedUrl; },
        set src( value ) {
            this.loadedUrl = value;
            this.onload();
        },
    } ) );
} );


afterEach( () => {
    jest.restoreAllMocks();
    restoreProperty( global, "fetch", originalFetch );
    restoreProperty( URL, "createObjectURL", originalCreateObjectURL );
    restoreProperty( URL, "revokeObjectURL", originalRevokeObjectURL );
} );


describe( "URLResource image requests", () => {
    test.each( [
        [ "without headers", () => ( {} ) ],
        [ "with an empty header dictionary", () => ( { headers: {} } ) ],
        [ "with empty Headers", () => ( { headers: new Headers() } ) ],
        [ "with anonymous crossOrigin", () => ( { crossOrigin: "anonymous" } ) ],
        [ "with use-credentials crossOrigin", () => ( { crossOrigin: "use-credentials" } ) ],
    ] )( "URLResource omits credentials through fetch %s", async ( _label, makeOptions ) => {
        const resource = new URLResource( imageUrl, {
            transform: url => ( { url, credentials: CredentialMode.OMIT, ...makeOptions() } ),
        } );

        const image = await resource.loadAsImage();

        expect( fetch ).toHaveBeenCalledTimes( 1 );
        expect( fetch ).toHaveBeenCalledWith( imageUrl, expect.objectContaining( {
            method: "GET",
            credentials: "omit",
        } ) );
        expect( URL.createObjectURL ).toHaveBeenCalledWith( expect.any( Blob ) );
        expect( Image ).toHaveBeenCalledTimes( 1 );
        expect( image.src ).toBe( blobUrl );
        expect( URL.revokeObjectURL ).toHaveBeenCalledWith( blobUrl );
    } );

    test.each( [
        [ "subresources", resource => resource.loadSubResourceAsImage( "3/4/5.png" ) ],
        [ "resolved resources", resource => resource.resolveResource( "3/4/5.png" ).loadAsImage() ],
    ] )( "URLResource omits credentials for image %s", async ( _label, loadImage ) => {
        const resource = new URLResource( "http://localhost/tiles/", {
            transform: url => ( { url, credentials: CredentialMode.OMIT } ),
        } );

        const image = await loadImage( resource );

        expect( fetch ).toHaveBeenCalledTimes( 1 );
        expect( fetch ).toHaveBeenCalledWith( imageUrl, expect.objectContaining( {
            credentials: "omit",
        } ) );
        expect( image.src ).toBe( blobUrl );
    } );

    test.each( [
        [ "default credentials", undefined, undefined, undefined, "anonymous" ],
        [ "same-origin credentials", CredentialMode.SAME_ORIGIN, undefined, undefined, "anonymous" ],
        [ "include credentials", CredentialMode.INCLUDE, undefined, undefined, "use-credentials" ],
        [ "empty headers", undefined, {}, undefined, "anonymous" ],
        [ "empty Headers", undefined, new Headers(), undefined, "anonymous" ],
        [ "anonymous crossOrigin overriding include", CredentialMode.INCLUDE, undefined, "anonymous", "anonymous" ],
        [ "use-credentials crossOrigin overriding same-origin", CredentialMode.SAME_ORIGIN, undefined, "use-credentials", "use-credentials" ],
    ] )( "URLResource keeps the direct Image path for %s", async ( _label, credentials, headers, crossOrigin, expectedCrossOrigin ) => {
        const resource = new URLResource( imageUrl, {
            transform: url => ( { url, credentials, headers, crossOrigin } ),
        } );

        const image = await resource.loadAsImage();

        expect( fetch ).not.toHaveBeenCalled();
        expect( URL.createObjectURL ).not.toHaveBeenCalled();
        expect( Image ).toHaveBeenCalledTimes( 1 );
        expect( image.src ).toBe( imageUrl );
        expect( image.crossOrigin ).toBe( expectedCrossOrigin );
    } );

    test.each( [
        [ "default credentials", undefined, undefined, "same-origin" ],
        [ "same-origin credentials", CredentialMode.SAME_ORIGIN, undefined, "same-origin" ],
        [ "include credentials", CredentialMode.INCLUDE, undefined, "include" ],
        [ "omit credentials", CredentialMode.OMIT, undefined, "omit" ],
        [ "use-credentials crossOrigin", undefined, "use-credentials", "include" ],
        [ "anonymous crossOrigin", undefined, "anonymous", "same-origin" ],
        [ "explicit omit overriding use-credentials", CredentialMode.OMIT, "use-credentials", "omit" ],
        [ "explicit same-origin overriding use-credentials", CredentialMode.SAME_ORIGIN, "use-credentials", "same-origin" ],
        [ "explicit include overriding anonymous", CredentialMode.INCLUDE, "anonymous", "include" ],
    ] )( "URLResource preserves fetch behavior with headers and %s", async ( _label, credentials, crossOrigin, expectedCredentials ) => {
        const headers = { "X-Test": "image-request" };
        const resource = new URLResource( imageUrl, {
            transform: url => ( { url, credentials, headers, crossOrigin } ),
        } );

        const image = await resource.loadAsImage();

        expect( fetch ).toHaveBeenCalledTimes( 1 );
        expect( fetch ).toHaveBeenCalledWith( imageUrl, expect.objectContaining( {
            method: "GET",
            credentials: expectedCredentials,
            headers,
        } ) );
        expect( image.src ).toBe( blobUrl );
    } );

    test( "URLResource forwards nonempty Headers when omitting image credentials", async () => {
        const headers = new Headers( { "X-Test": "image-request" } );
        const resource = new URLResource( imageUrl, {
            transform: url => ( { url, credentials: CredentialMode.OMIT, headers } ),
        } );

        await resource.loadAsImage();

        expect( fetch ).toHaveBeenCalledWith( imageUrl, expect.objectContaining( {
            credentials: "omit",
            headers,
        } ) );
    } );

    test( "URLResource forwards the supplied abort signal for omitted image credentials", async () => {
        const controller = new AbortController();
        const resource = new URLResource( imageUrl, {
            transform: url => ( { url, credentials: CredentialMode.OMIT } ),
        } );

        await resource.loadAsImage( { signal: controller.signal } );

        expect( fetch ).toHaveBeenCalledWith( imageUrl, expect.objectContaining( {
            signal: controller.signal,
        } ) );
    } );

    test( "URLResource rejects failed image fetches without creating an Image", async () => {
        fetch.mockRejectedValue( new Error( "Network failure" ) );
        const resource = new URLResource( imageUrl, {
            transform: url => ( { url, credentials: CredentialMode.OMIT } ),
        } );

        await expect( resource.loadAsImage() ).rejects.toThrow( "Failed to fetch" );

        expect( Image ).not.toHaveBeenCalled();
    } );
} );


describe( "Resource sub-resource URL filter", () => {
    const BASE = "https://good.example/data/tileset.json";
    const ALLOWED = "https://good.example/data/a.bin";
    const REJECTED = "https://evil.example/a.bin";

    const LOADERS = [
        [ "loadSubResource", ( resource, url ) => resource.loadSubResource( url, { type: Resource.Type.BINARY } ) ],
        [ "loadSubResourceAsJson", ( resource, url ) => resource.loadSubResourceAsJson( url ) ],
        [ "loadSubResourceAsBinary", ( resource, url ) => resource.loadSubResourceAsBinary( url ) ],
        [ "loadSubResourceAsText", ( resource, url ) => resource.loadSubResourceAsText( url ) ],
        [ "loadSubResourceAsImage", ( resource, url ) => resource.loadSubResourceAsImage( url ) ],
    ];
    const FETCH_LOADERS = LOADERS.filter( ( [ name ] ) => name !== "loadSubResourceAsImage" );

    const FILTERS = [
        [ "a string prefix", "https://good.example/" ],
        [ "a RegExp", /^https:\/\/good\.example\// ],
        [ "a function", url => url.startsWith( "https://good.example/" ) ],
    ];

    function respondWithAnything() {
        fetch.mockResolvedValue( {
            ok: true,
            json: jest.fn().mockResolvedValue( {} ),
            text: jest.fn().mockResolvedValue( "" ),
            arrayBuffer: jest.fn().mockResolvedValue( new ArrayBuffer( 0 ) ),
            blob: jest.fn().mockResolvedValue( new Blob( [], { type: "image/png" } ) ),
        } );
    }

    /** 利用者が書く派生クラスの最小形。サブリソースの実取得だけを実装し、フィルタは自分で掛けない */
    class UserResource extends Resource {
        constructor() {
            super();
            this.requests = [];
        }
        async _loadSubResource( url, options ) {
            this.requests.push( { url, options } );
            return "loaded:" + url;
        }
    }


    /** フォールバック用: resolveResource() で受け取った url を覚えて自分を返す */
    class ResolvingResource extends Resource {
        constructor() {
            super();
            this.resolved = [];
        }
        async load() { return {}; }
        resolveResource( url ) {
            this.resolved.push( url );
            return this;
        }
    }

    /** document を一時的に無くして fn を実行する (Web Worker の環境。fetch は location.href を基準にする) */
    async function withoutDocument( fn ) {
        const descriptor = Object.getOwnPropertyDescriptor( globalThis, "document" );
        Object.defineProperty( globalThis, "document", { value: undefined, configurable: true } );
        try {
            await fn();
        }
        finally {
            if ( descriptor ) Object.defineProperty( globalThis, "document", descriptor );
            else delete globalThis.document;
        }
    }

    /** document.baseURI を一時的に差し替えて fn を実行する (fetch が相対参照の基準にする url) */
    async function withDocumentBase( base, fn ) {
        Object.defineProperty( document, "baseURI", { value: base, configurable: true } );
        try {
            await fn();
        }
        finally {
            delete document.baseURI;
        }
    }


    describe( "URLResource", () => {
        test.each( LOADERS )( "%s rejects a URL the filter rejects without requesting it", async ( _name, load ) => {
            respondWithAnything();
            const resource = new URLResource( BASE );
            resource.setFilter( "https://good.example/" );

            await expect( load( resource, REJECTED ) ).rejects.toThrow();

            expect( fetch ).not.toHaveBeenCalled();
            expect( Image ).not.toHaveBeenCalled();
        } );

        test.each( FETCH_LOADERS )( "%s requests a URL the filter allows", async ( _name, load ) => {
            respondWithAnything();
            const resource = new URLResource( BASE );
            resource.setFilter( "https://good.example/" );

            await load( resource, ALLOWED );

            expect( fetch ).toHaveBeenCalledTimes( 1 );
            expect( fetch.mock.calls[0][0] ).toBe( ALLOWED );
        } );

        // 基底 url が "https://" だと、安全な相対パス "evil.example/a.bin" が別のホストを指す
        test.each( [
            [ "a leading space", " https://good.example" ],
            [ "a leading tab", "\thttps://good.example" ],
            [ "a tab inside the scheme", "ht\ttps://good.example" ],
        ] )( "a URLResource of a bare host written with %s resolves relative paths inside that host", async ( _label, url ) => {
            respondWithAnything();
            const resource = new URLResource( url );
            resource.setFilter( "https://good.example/" );

            await resource.loadSubResourceAsBinary( "evil.example/a.bin" );

            expect( fetch.mock.calls.map( call => new URL( call[0] ).href ) ).toEqual( [ "https://good.example/evil.example/a.bin" ] );
        } );

        test( "a URLResource of a bare host resolves relative paths inside that host", async () => {
            respondWithAnything();
            const resource = new URLResource( "https://good.example" );
            resource.setFilter( "https://good.example/" );

            await resource.loadSubResourceAsBinary( "evil.example/a.bin" );

            expect( fetch.mock.calls.map( call => call[0] ) ).toEqual( [ "https://good.example/evil.example/a.bin" ] );
        } );

        test( "sub-resources are passed to transform with the spelling of the base URL", async () => {
            respondWithAnything();
            const base = "https://example.com/データ/";
            const transform = jest.fn( url => ( { url } ) );
            const resource = new URLResource( base + "tileset.json", { transform } );

            await resource.loadSubResourceAsBinary( "a.bin" );
            await resource.resolveResource( "b.json" ).load();

            expect( transform.mock.calls.map( call => call[0] ) ).toEqual( [ base + "a.bin", base + "b.json" ] );
        } );

        // URL パーサは http の `\` を `/` と読む。基底を `/` だけで切ると "https://good.example/" になり、data/ の外を要求する
        test( "a backslash in an http URL separates the base like a slash", async () => {
            respondWithAnything();
            const resource = new URLResource( "https://good.example/data/root.json" );
            resource.setFilter( "https://good.example/data/" );

            await resource.resolveResource( "https://good.example/data\\tileset.json" ).loadSubResourceAsBinary( "admin.bin" );

            expect( fetch.mock.calls.map( call => new URL( call[0] ).href ) ).toEqual( [ "https://good.example/data/admin.bin" ] );
        } );

        test.each( FILTERS )( "the filter given as %s decides absolute URLs", async ( _label, filter ) => {
            respondWithAnything();
            const resource = new URLResource( BASE );
            resource.setFilter( filter );

            await expect( resource.loadSubResourceAsJson( REJECTED ) ).rejects.toThrow();
            expect( fetch ).not.toHaveBeenCalled();

            await resource.loadSubResourceAsJson( ALLOWED );
            expect( fetch.mock.calls.map( call => call[0] ) ).toEqual( [ ALLOWED ] );
        } );

        test( "the default filter allows any absolute URL", async () => {
            respondWithAnything();
            const resource = new URLResource( BASE );

            await resource.loadSubResourceAsJson( REJECTED );

            expect( fetch.mock.calls.map( call => call[0] ) ).toEqual( [ REJECTED ] );
        } );
    } );


    // info.json などが指す先へ resolveResource() で差し替えたあとも、アプリが決めた読み込み先の制限を外さない
    describe( "resources created by URLResource.resolveResource", () => {
        test( "keep the filter of the original resource", async () => {
            respondWithAnything();
            const resource = new URLResource( BASE );
            resource.setFilter( "https://good.example/" );
            const resolved = resource.resolveResource( "https://good.example/other/tileset.json" );

            await expect( resolved.loadSubResourceAsBinary( REJECTED ) ).rejects.toThrow( REJECTED );

            expect( fetch ).not.toHaveBeenCalled();
        } );

        test( "still load a URL the filter allows", async () => {
            respondWithAnything();
            const resource = new URLResource( BASE );
            resource.setFilter( "https://good.example/" );
            const resolved = resource.resolveResource( "https://good.example/other/tileset.json" );

            await resolved.loadSubResourceAsBinary( ALLOWED );

            expect( fetch.mock.calls.map( call => call[0] ) ).toEqual( [ ALLOWED ] );
        } );

        test( "are not created for a URL that leaves the allowed folder with a parent segment", () => {
            const resource = new URLResource( BASE );
            resource.setFilter( "https://good.example/data/" );

            expect( () => resource.resolveResource( "https://good.example/data/../admin/" ) ).toThrow();
        } );

        // safeResolveResource は resolveResourceSupported で事前判定する。resolveResource と判定がずれると、
        // 同じホストの相対 url が作れなかったり、拒否した url がフォールバックに回らず例外になったりする
        // "https://good.example" の基底 url を "https://" にすると、"evil.example/a.bin" が安全な相対パスとして
        // フィルタを通らずに別ホストへ飛ぶ。継承した transform の認証ヘッダも一緒に送られる
        test.each( [
            [ "a bare host", "https://good.example" ],
            [ "a bare host with a query", "https://good.example?v=1" ],
        ] )( "created from %s keep relative paths inside that host", async ( _label, url ) => {
            respondWithAnything();
            const resource = new URLResource( BASE );
            resource.setFilter( "https://good.example/" );
            const resolved = resource.resolveResource( url );

            await resolved.loadSubResourceAsBinary( "evil.example/a.bin" );
            await resolved.loadSubResourceAsBinary( "a.bin" );

            expect( fetch.mock.calls.map( call => call[0] ) ).toEqual( [
                "https://good.example/evil.example/a.bin",
                "https://good.example/a.bin",
            ] );
        } );

        test( "safeResolveResource creates a resource for a relative URL inside the allowed host", () => {
            const resource = new URLResource( BASE );
            resource.setFilter( "https://good.example/" );

            const resolved = resource.safeResolveResource( "models/a.gltf" );

            expect( resolved ).toBeInstanceOf( URLResource );
            expect( resolved.url ).toBe( "https://good.example/data/models/a.gltf" );
        } );

        test( "safeResolveResource hands a URL that leaves the allowed folder to the fallback resource", () => {
            const resource = new URLResource( BASE );
            resource.setFilter( "https://good.example/data/" );
            const fallback = new ResolvingResource();
            resource.setFallbackResource( fallback );
            const url = "https://good.example/data/../admin/a.gltf";

            expect( resource.safeResolveResource( url ) ).toBe( fallback );
            expect( fallback.resolved ).toEqual( [ url ] );
        } );

        test( "safeResolveResource and safeResolveResourceRoute throw rejected_url for a URL the filter rejects without a fallback", () => {
            const resource = new URLResource( BASE );
            resource.setFilter( "https://good.example/data/" );
            const url = "https://good.example/admin/a.gltf";

            for ( const resolve of [ () => resource.safeResolveResource( url ), () => resource.safeResolveResourceRoute( url ) ] ) {
                expect( resolve ).toThrow( expect.objectContaining( { code: "rejected_url", message: "Cannot resolve url: " + url } ) );
            }
        } );

        test( "safeResolveResource and safeResolveResourceRoute throw rejected_url when the filter rejects the URL only on the second check", () => {
            const url = "https://good.example/data/models/a.gltf";

            for ( const resolve of [ resource => resource.safeResolveResource( url ), resource => resource.safeResolveResourceRoute( url ) ] ) {
                const resource = new URLResource( BASE );
                let checks = 0;
                resource.setFilter( () => ++checks === 1 );

                expect( () => resolve( resource ) ).toThrow( expect.objectContaining( { code: "rejected_url", message: "Cannot resolve url: " + url } ) );
            }
        } );

        test( "safeResolveResourceRoute tells whether the fallback resource resolved the URL", () => {
            const resource = new URLResource( BASE );
            resource.setFilter( "https://good.example/data/" );
            const fallback = new ResolvingResource();
            resource.setFallbackResource( fallback );

            const direct = resource.safeResolveResourceRoute( "models/a.gltf" );
            expect( [ direct.resource.url, direct.fallback ] ).toEqual( [ "https://good.example/data/models/a.gltf", false ] );
            expect( resource.safeResolveResourceRoute( "https://good.example/admin/a.gltf" ) ).toEqual( { resource: fallback, fallback: true } );
        } );

        test( "resolveResourceSupported judges the URL that the created resource would request", () => {
            const resource = new URLResource( BASE );
            resource.setFilter( "https://good.example/data/" );

            expect( resource.resolveResourceSupported( "models/a.gltf" ) ).toBe( true );
            expect( resource.resolveResourceSupported( "https://good.example/data/../admin/" ) ).toBe( false );
        } );

        test( "hand a URL the filter rejects to the fallback resource of the original resource", async () => {
            const resource = new URLResource( BASE );
            resource.setFilter( "https://good.example/" );
            const fallback = new UserResource();
            resource.setFallbackResource( fallback );
            const resolved = resource.resolveResource( "https://good.example/other/tileset.json" );

            await expect( resolved.loadSubResourceAsBinary( REJECTED ) ).resolves.toBe( "loaded:" + REJECTED );

            expect( fallback.requests.map( request => request.url ) ).toEqual( [ REJECTED ] );
        } );
    } );


    describe( "relative URLs", () => {
        test( "a URLResource loads a relative URL even when the filter rejects everything", async () => {
            respondWithAnything();
            const filter = jest.fn( () => false );
            const resource = new URLResource( BASE );
            resource.setFilter( filter );

            await resource.loadSubResourceAsJson( "sub/a.json" );

            expect( fetch.mock.calls.map( call => call[0] ) ).toEqual( [ "https://good.example/data/sub/a.json" ] );
            expect( filter ).not.toHaveBeenCalled();
        } );

        // 相対 url は、このリソースを基準に `..` を畳んだ絶対 url にしてからフィルタに渡す
        test.each( [
            [ "a root-relative path", "/a.json", "https://good.example/a.json" ],
            [ "a parent-relative path", "../a.json", "https://good.example/a.json" ],
            [ "a path with a parent segment in the middle", "sub/../../a.json", "https://good.example/a.json" ],
            [ "a protocol-relative URL", "//evil.example/a.json", "https://evil.example/a.json" ],
        ] )( "%s is not exempt and goes through the filter as an absolute URL", async ( _label, url, absolute ) => {
            respondWithAnything();
            const filter = jest.fn( () => false );
            const resource = new URLResource( BASE );
            resource.setFilter( filter );

            await expect( resource.loadSubResourceAsJson( url ) ).rejects.toThrow();

            expect( filter ).toHaveBeenCalledWith( absolute );
            expect( fetch ).not.toHaveBeenCalled();
        } );

        test( "a parent-relative path inside the allowed host passes a string filter", async () => {
            respondWithAnything();
            const resource = new URLResource( BASE );
            resource.setFilter( "https://good.example/" );

            await resource.loadSubResourceAsJson( "../textures/a.json" );

            expect( fetch ).toHaveBeenCalledTimes( 1 );
        } );

        test( "a parent-relative path that climbs out of the allowed folder is rejected", async () => {
            respondWithAnything();
            const resource = new URLResource( BASE );
            resource.setFilter( "https://good.example/data/" );

            await expect( resource.loadSubResourceAsJson( "../secret.json" ) ).rejects.toThrow();

            expect( fetch ).not.toHaveBeenCalled();
        } );

        // フィルタと読み込みで解決が違うと、フィルタを通った url と違う場所を読みに行く
        // URL パーサはタブを消し `%2e` を `.` と読むので、文字列に `..` が無くても基底の外へ出る。無条件許可の対象にしない
        test.each( [
            [ "a percent-encoded parent segment", "sub/%2e%2e/%2E%2E/admin/a.json" ],
            [ "a parent segment split by a tab", ".\t./admin/a.json" ],
        ] )( "%s is not exempt and is rejected when it leaves the allowed folder", async ( _label, url ) => {
            respondWithAnything();
            const resource = new URLResource( BASE );
            resource.setFilter( "https://good.example/data/" );

            await expect( resource.loadSubResourceAsJson( url ) ).rejects.toThrow();

            expect( fetch ).not.toHaveBeenCalled();
        } );

        // fetch は文書の基底 url を基準に解釈する。基底と同じスキームの "https:host/a" は相対参照になり、文書のホストへ行く
        test( "a scheme-only reference is judged by the URL fetch requests against the document base", async () => {
            respondWithAnything();
            const filter = jest.fn( () => false );
            const resource = new URLResource( BASE );
            resource.setFilter( filter );

            await withDocumentBase( "https://app.example/viewer/", async () => {
                await expect( resource.loadSubResourceAsJson( "https:good.example/data/a.bin" ) ).rejects.toThrow();
            } );

            expect( filter ).toHaveBeenCalledWith( "https://app.example/viewer/good.example/data/a.bin" );
            expect( fetch ).not.toHaveBeenCalled();
        } );

        // Web Worker には document が無い。fetch はワーカのスクリプトの url (location.href) を基準にする
        test( "a scheme-only reference is judged against location.href when there is no document", async () => {
            respondWithAnything();
            const filter = jest.fn( () => false );
            const resource = new URLResource( BASE );
            resource.setFilter( filter );

            await withoutDocument( async () => {
                // jsdom の location は http://localhost/ なので、同じスキームの http: で相対参照になる
                await expect( resource.loadSubResourceAsJson( "http:good.example/data/a.bin" ) ).rejects.toThrow();
            } );

            expect( filter ).toHaveBeenCalledWith( "http://localhost/good.example/data/a.bin" );
            expect( fetch ).not.toHaveBeenCalled();
        } );

        test( "a root-relative path with a backslash is judged by the URL that is actually requested", async () => {
            respondWithAnything();
            const resource = new URLResource( BASE );
            resource.setFilter( "https://good.example/data/" );

            await expect( resource.loadSubResourceAsJson( "/\\good.example/data/a.json" ) ).rejects.toThrow();

            expect( fetch ).not.toHaveBeenCalled();
        } );

        test( "a protocol-relative URL to another host is rejected by a string filter", async () => {
            respondWithAnything();
            const resource = new URLResource( BASE );
            resource.setFilter( "https://good.example/" );

            await expect( resource.loadSubResourceAsJson( "//evil.example/a.json" ) ).rejects.toThrow();

            expect( fetch ).not.toHaveBeenCalled();
        } );

        // fetch は `..` を畳んでから要求する。畳まずに比べると、許可したフォルダの外を読みに行く
        test( "an absolute URL with a parent segment is judged by the URL that is actually requested", async () => {
            respondWithAnything();
            const resource = new URLResource( BASE );
            resource.setFilter( "https://good.example/data/" );

            await expect( resource.loadSubResourceAsJson( "https://good.example/data/../admin/a.json" ) ).rejects.toThrow();

            expect( fetch ).not.toHaveBeenCalled();
        } );

        test( "an absolute URL reaches the filter normalized", async () => {
            respondWithAnything();
            const filter = jest.fn( () => false );
            const resource = new URLResource( BASE );
            resource.setFilter( filter );

            await expect( resource.loadSubResourceAsJson( "HTTPS://Good.Example/data/../a.json" ) ).rejects.toThrow();

            expect( filter ).toHaveBeenCalledWith( "https://good.example/a.json" );
        } );

        // ASCII のエスケープを戻すと、url を解析し直す関数のフィルタが "%2e%2e" を `..` と読み、fetch の要求先と違うパスを見る
        test.each( [
            [ "a double-encoded parent segment", "https://good.example/outside/%252e%252e/data/a.json" ],
            [ "an encoded slash", "https://good.example/data/a%2Fb.json" ],
            [ "an encoded backslash", "https://good.example/data/a%5Cb.json" ],
        ] )( "%s reaches the filter with its ASCII escapes kept", async ( _label, url ) => {
            respondWithAnything();
            const filter = jest.fn( () => false );
            const resource = new URLResource( BASE );
            resource.setFilter( filter );

            await expect( resource.loadSubResourceAsJson( url ) ).rejects.toThrow();

            expect( filter ).toHaveBeenCalledWith( url );
        } );

        test( "a path with non-ASCII characters reaches the filter decoded", async () => {
            respondWithAnything();
            const filter = jest.fn( () => false );
            const resource = new URLResource( BASE );
            resource.setFilter( filter );

            await expect( resource.loadSubResourceAsJson( "https://good.example/%E3%83%87%E3%83%BC%E3%82%BF/a.json" ) ).rejects.toThrow();

            expect( filter ).toHaveBeenCalledWith( "https://good.example/データ/a.json" );
        } );

        // 文字列のフィルタは、接頭辞も url と同じ規則で正規化してから比べる
        test.each( [
            [ "a decoded path", "https://good.example/データ/a.json" ],
            [ "an encoded path", "https://good.example/%E3%83%87%E3%83%BC%E3%82%BF/a.json" ],
        ] )( "%s passes a string filter written with the percent-encoded prefix", async ( _label, url ) => {
            respondWithAnything();
            const resource = new URLResource( BASE );
            resource.setFilter( "https://good.example/%E3%83%87%E3%83%BC%E3%82%BF/" );

            await resource.loadSubResourceAsJson( url );

            expect( fetch ).toHaveBeenCalledTimes( 1 );
        } );

        // フィルタと url を同じ書き方で書いたら通る。url だけを正規化すると、大文字のホスト・既定のポート・空白が一致しない
        test.each( [
            [ "an upper-case host", "https://GOOD.example/data/", "https://GOOD.example/data/a.json" ],
            [ "the default port", "https://good.example:443/data/", "https://good.example:443/data/a.json" ],
            [ "a space in the path", "https://good.example/my data/", "https://good.example/my data/a.json" ],
        ] )( "a string filter written with %s passes a URL written the same way", async ( _label, filter, url ) => {
            respondWithAnything();
            const resource = new URLResource( BASE );
            resource.setFilter( filter );

            await resource.loadSubResourceAsJson( url );

            expect( fetch ).toHaveBeenCalledTimes( 1 );
        } );

        // ホストだけの接頭辞は末尾に `/` が付く。付けずに前方一致で比べると、同じ名前で始まる別のホストや別のポートが通る
        test.each( [
            [ "a host that starts with the same name", "https://good.example.evil.example/a.json" ],
            [ "another port", "https://good.example:8080/a.json" ],
        ] )( "a string filter written as a bare host rejects %s", async ( _label, url ) => {
            respondWithAnything();
            const resource = new URLResource( BASE );
            resource.setFilter( "https://good.example" );

            await expect( resource.loadSubResourceAsJson( url ) ).rejects.toThrow();

            expect( fetch ).not.toHaveBeenCalled();
        } );

        // 自作の Resource は url を正規化せずにフィルタへ渡す。文字列のフィルタが url の側も正規化しないと一致しない
        test.each( [
            [ "an encoded non-ASCII prefix", "https://good.example/%E3%83%87%E3%83%BC%E3%82%BF/", "https://good.example/%E3%83%87%E3%83%BC%E3%82%BF/a.json" ],
            [ "a decoded non-ASCII prefix", "https://good.example/データ/", "https://good.example/%E3%83%87%E3%83%BC%E3%82%BF/a.json" ],
            [ "a lower-case host", "https://good.example/", "https://GOOD.example/a.json" ],
        ] )( "a string filter written with %s passes the same URL from a user-defined Resource", async ( _label, filter, url ) => {
            const resource = new UserResource();
            resource.setFilter( filter );

            await expect( resource.loadSubResourceAsText( url ) ).resolves.toBe( "loaded:" + url );
        } );

        test( "a string filter written as an encoded data URL passes the same data URL", async () => {
            respondWithAnything();
            const filter_text = "data:text/plain,%E3%81%82";
            const resource = new URLResource( BASE );
            resource.setFilter( filter_text );

            expect( resource.loadSubResourceSupported( filter_text ) ).toBe( true );
        } );

        test( "a path with non-ASCII characters still passes a filter written with them", async () => {
            respondWithAnything();
            const resource = new URLResource( BASE );
            resource.setFilter( "https://good.example/データ/" );

            await resource.loadSubResourceAsJson( "https://good.example/データ/a.json" );

            expect( fetch ).toHaveBeenCalledTimes( 1 );
        } );

        test( "a data URL reaches the filter unchanged", async () => {
            respondWithAnything();
            const filter = jest.fn( () => false );
            const resource = new URLResource( BASE );
            resource.setFilter( filter );
            const url = "data:application/json,{}";

            await expect( resource.loadSubResourceAsJson( url ) ).rejects.toThrow();

            expect( filter ).toHaveBeenCalledWith( url );
        } );

        test( "a user-defined Resource receives a relative URL even when the filter rejects everything", async () => {
            const resource = new UserResource();
            resource.setFilter( () => false );

            await expect( resource.loadSubResourceAsJson( "sub/a.json" ) ).resolves.toBe( "loaded:sub/a.json" );

            expect( resource.requests ).toEqual( [ { url: "sub/a.json", options: { type: Resource.Type.JSON } } ] );
        } );
    } );


    describe( "user-defined Resource implementing only _loadSubResource", () => {
        test.each( LOADERS )( "%s stops a URL the filter rejects before it reaches the subclass", async ( _name, load ) => {
            const resource = new UserResource();
            resource.setFilter( "https://good.example/" );

            await expect( load( resource, REJECTED ) ).rejects.toThrow( REJECTED );

            expect( resource.requests ).toEqual( [] );
        } );

        test.each( LOADERS )( "%s passes a URL the filter allows to the subclass", async ( _name, load ) => {
            const resource = new UserResource();
            resource.setFilter( "https://good.example/" );

            await expect( load( resource, ALLOWED ) ).resolves.toBe( "loaded:" + ALLOWED );

            expect( resource.requests.map( request => request.url ) ).toEqual( [ ALLOWED ] );
        } );

        test( "loadSubResource passes the options through unchanged", async () => {
            const resource = new UserResource();
            const signal = new AbortController().signal;

            await resource.loadSubResource( ALLOWED, { type: Resource.Type.TEXT, signal } );

            expect( resource.requests ).toEqual( [ { url: ALLOWED, options: { type: Resource.Type.TEXT, signal } } ] );
        } );

        test( "a subclass without _loadSubResource rejects an allowed URL as not supported", async () => {
            class LoadOnlyResource extends Resource {
                async load() { return {}; }
            }
            const resource = new LoadOnlyResource();

            await expect( resource.loadSubResourceAsJson( ALLOWED ) ).rejects.toThrow( "Not Supported" );
        } );

        test( "a rejected URL is handed to the fallback resource with its options", async () => {
            const resource = new UserResource();
            resource.setFilter( () => false );
            const fallback = new UserResource();
            resource.setFallbackResource( fallback );

            await expect( resource.loadSubResourceAsBinary( REJECTED ) ).resolves.toBe( "loaded:" + REJECTED );

            expect( resource.requests ).toEqual( [] );
            expect( fallback.requests ).toEqual( [ { url: REJECTED, options: { type: Resource.Type.BINARY } } ] );
        } );

        test( "the fallback resource applies its own filter", async () => {
            const resource = new UserResource();
            resource.setFilter( () => false );
            const fallback = new UserResource();
            fallback.setFilter( () => false );
            resource.setFallbackResource( fallback );

            await expect( resource.loadSubResourceAsBinary( REJECTED ) ).rejects.toThrow( REJECTED );

            expect( resource.requests ).toEqual( [] );
            expect( fallback.requests ).toEqual( [] );
        } );
    } );
} );
