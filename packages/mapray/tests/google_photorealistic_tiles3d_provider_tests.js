import GooglePhotorealisticTiles3DProvider from "../dist/es/3dtiles/GooglePhotorealisticTiles3DProvider";
import { MaprayError, LogCode } from "../dist/es/MaprayError";


const API_KEY = "MY_API_KEY";


function jsonResponse( json ) {
    return { ok: true, json: async () => json };
}


function arrayBufferResponse( buffer ) {
    return { ok: true, arrayBuffer: async () => buffer };
}


/** reject の原因を MaprayError として取り出す */
async function rejectionOf( promise ) {
    const error = await promise.then( () => undefined, e => e );
    expect( error ).toBeInstanceOf( MaprayError );
    return error;
}


/** root.json の最小形。1 個目の子に content.uri (session 付き) を持たせる */
function rootTileJson( content_uri ) {
    return {
        asset: { version: "1.1" },
        geometricError: 1000,
        root: {
            boundingVolume: { box: [ 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1 ] },
            children: [ {
                boundingVolume: { box: [ 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1 ] },
                content: { uri: content_uri },
            } ],
        },
    };
}


let original_fetch;
beforeEach( () => { original_fetch = global.fetch; } );
afterEach( () => { global.fetch = original_fetch; } );


test( "init() requests root.json under tile.googleapis.com with the api key exactly once", async () => {
    const requested_urls = [];
    global.fetch = jest.fn( async ( url ) => {
        requested_urls.push( url );
        return jsonResponse( rootTileJson( "/v1/3dtiles/08B4/abc.glb?session=SESSION1" ) );
    } );

    const provider = new GooglePhotorealisticTiles3DProvider( { api_key: API_KEY } );
    const result = await provider.init();

    expect( result ).not.toBeNull();
    const url = new URL( requested_urls[0] );
    expect( url.origin ).toBe( "https://tile.googleapis.com" );
    expect( url.pathname ).toBe( "/v1/3dtiles/root.json" );
    expect( url.searchParams.getAll( "key" ) ).toEqual( [ API_KEY ] );
} );


test( "init() gives up with parse_error on a content_uri nested deeper than the node depth limit", async () => {
    // content.uri は 1000 段の入れ子の末端にだけある
    let node = { content: { uri: "/v1/3dtiles/08B4/abc.glb?session=SESSION1" } };
    for ( let i = 0; i < 1000; ++i ) {
        node = { children: [ node ] };
    }
    global.fetch = jest.fn( async () => jsonResponse( { asset: { version: "1.1" }, geometricError: 1000, root: node } ) );

    const provider = new GooglePhotorealisticTiles3DProvider( { api_key: API_KEY } );
    const error = await rejectionOf( provider.init() );
    expect( error.code ).toBe( LogCode.PARSE_ERROR );
    expect( error.message ).toBe( "root.json has no content uri to take the session from" );
} );


test( "init() rejects with parse_error when the root has no children", async () => {
    global.fetch = jest.fn( async () => jsonResponse( { asset: { version: "1.1" }, geometricError: 1000, root: {} } ) );

    const provider = new GooglePhotorealisticTiles3DProvider( { api_key: API_KEY } );
    const error = await rejectionOf( provider.init() );
    expect( error.code ).toBe( LogCode.PARSE_ERROR );
} );


test( "init() rejects with parse_error when the content uri in root.json has no session", async () => {
    global.fetch = jest.fn( async () => jsonResponse( rootTileJson( "/v1/3dtiles/08B4/abc.glb" ) ) );

    const provider = new GooglePhotorealisticTiles3DProvider( { api_key: API_KEY } );
    const error = await rejectionOf( provider.init() );
    expect( error.code ).toBe( LogCode.PARSE_ERROR );
    expect( error.message ).toBe( "the content uri in root.json has no session parameter" );
} );


// ログの url から key は除かれる (MaprayError.toLogItem) が、エラーそのものには要求した URL が載る
test( "init() rejects with fetch_error carrying the HTTP status when root.json cannot be fetched", async () => {
    global.fetch = jest.fn( async () => ( { ok: false, status: 403, statusText: "Forbidden" } ) );

    const provider = new GooglePhotorealisticTiles3DProvider( { api_key: API_KEY } );
    const error = await rejectionOf( provider.init() );
    expect( error.code ).toBe( LogCode.FETCH_ERROR );
    expect( error.message ).toBe( "HTTP 403 Forbidden: root.json" );
    expect( new URL( error.url ).pathname ).toBe( "/v1/3dtiles/root.json" );
} );


// シーンを外すと init 中のリクエストも中断される。中断は失敗ではないので null
test( "init() resolves null when the request is aborted", async () => {
    global.fetch = jest.fn( async ( _url, options ) => {
        options.signal.throwIfAborted();
        return jsonResponse( rootTileJson( "/v1/3dtiles/08B4/abc.glb?session=SESSION1" ) );
    } );
    const controller = new AbortController();
    controller.abort();

    const provider = new GooglePhotorealisticTiles3DProvider( { api_key: API_KEY } );
    expect( await provider.init( { signal: controller.signal } ) ).toBeNull();
} );


test( "requestContent appends session and key exactly once for a normal content_uri", async () => {
    global.fetch = jest.fn( async () => jsonResponse( rootTileJson( "/v1/3dtiles/08B4/abc.glb?session=SESSION1" ) ) );
    const provider = new GooglePhotorealisticTiles3DProvider( { api_key: API_KEY } );
    await provider.init();

    const requested_urls = [];
    global.fetch = jest.fn( async ( url ) => {
        requested_urls.push( url );
        return arrayBufferResponse( new ArrayBuffer( 4 ) );
    } );

    await provider.requestContent( "/v1/3dtiles/08C0/xyz.glb", "ARRAYBUFFER" );

    const url = new URL( requested_urls[0] );
    expect( url.origin ).toBe( "https://tile.googleapis.com" );
    expect( url.searchParams.getAll( "session" ) ).toEqual( [ "SESSION1" ] );
    expect( url.searchParams.getAll( "key" ) ).toEqual( [ API_KEY ] );
} );


// シーンを外すと読み込み中のリクエストは中断される。中断を失敗として出すと、外すたびに大量に出る
test( "requestContent rejects on a failure and resolves null on an aborted request", async () => {
    global.fetch = jest.fn( async () => jsonResponse( rootTileJson( "/v1/3dtiles/08B4/abc.glb?session=SESSION1" ) ) );
    const provider = new GooglePhotorealisticTiles3DProvider( { api_key: API_KEY } );
    await provider.init();

    global.fetch = jest.fn( async () => { throw new Error( "signal is aborted without reason" ); } );
    const error_spy = jest.spyOn( console, "error" ).mockImplementation( () => {} );
    try {
        const controller = new AbortController();
        controller.abort();
        expect( await provider.requestContent( "/v1/3dtiles/08C0/a.glb", "ARRAYBUFFER", { signal: controller.signal } ) ).toBeNull();

        await expect( provider.requestContent( "/v1/3dtiles/08C0/b.glb", "ARRAYBUFFER", { signal: new AbortController().signal } ) )
            .rejects.toThrow( "signal is aborted without reason" );
        expect( error_spy ).not.toHaveBeenCalled();
    }
    finally {
        error_spy.mockRestore();
    }
} );


test( "requestContent rejects with fetch_error carrying the HTTP status", async () => {
    global.fetch = jest.fn( async () => jsonResponse( rootTileJson( "/v1/3dtiles/08B4/abc.glb?session=SESSION1" ) ) );
    const provider = new GooglePhotorealisticTiles3DProvider( { api_key: API_KEY } );
    await provider.init();

    global.fetch = jest.fn( async () => ( { ok: false, status: 404, statusText: "Not Found" } ) );
    const error = await rejectionOf( provider.requestContent( "/v1/3dtiles/08C0/a.glb", "ARRAYBUFFER" ) );
    expect( error.code ).toBe( LogCode.FETCH_ERROR );
    expect( error.message ).toBe( "HTTP 404 Not Found" );
    expect( new URL( error.url ).pathname ).toBe( "/v1/3dtiles/08C0/a.glb" );
} );


test( "requestContent does not double-append session when the content_uri already has one", async () => {
    global.fetch = jest.fn( async () => jsonResponse( rootTileJson( "/v1/3dtiles/08B4/abc.glb?session=SESSION1" ) ) );
    const provider = new GooglePhotorealisticTiles3DProvider( { api_key: API_KEY } );
    await provider.init();

    const requested_urls = [];
    global.fetch = jest.fn( async ( url ) => {
        requested_urls.push( url );
        return arrayBufferResponse( new ArrayBuffer( 4 ) );
    } );

    await provider.requestContent( "/v1/3dtiles/08C0/xyz.glb?session=OTHER999", "ARRAYBUFFER" );

    const url = new URL( requested_urls[0] );
    expect( url.searchParams.getAll( "session" ) ).toEqual( [ "OTHER999" ] );
} );


test( "requestContent keeps the fetched origin on tile.googleapis.com when content_uri carries an \"@host\" fragment", async () => {
    global.fetch = jest.fn( async () => jsonResponse( rootTileJson( "/v1/3dtiles/08B4/abc.glb?session=SESSION1" ) ) );
    const provider = new GooglePhotorealisticTiles3DProvider( { api_key: API_KEY } );
    await provider.init();

    const requested_urls = [];
    global.fetch = jest.fn( async ( url ) => {
        requested_urls.push( url );
        return arrayBufferResponse( new ArrayBuffer( 4 ) );
    } );

    // "@evil.example" は URL 解決では path の一部になり、ホストは変わらない
    await provider.requestContent( "@evil.example/x", "ARRAYBUFFER" );

    expect( requested_urls ).toHaveLength( 1 );
    expect( new URL( requested_urls[0] ).origin ).toBe( "https://tile.googleapis.com" );
} );


test( "requestContent rejects a content_uri that resolves to a different origin and never fetches it", async () => {
    global.fetch = jest.fn( async () => jsonResponse( rootTileJson( "/v1/3dtiles/08B4/abc.glb?session=SESSION1" ) ) );
    const provider = new GooglePhotorealisticTiles3DProvider( { api_key: API_KEY } );
    await provider.init();

    global.fetch = jest.fn();

    const error = await rejectionOf( provider.requestContent( "https://evil.example/x?session=SESSION1", "ARRAYBUFFER" ) );

    expect( error.code ).toBe( LogCode.REJECTED_URL );
    expect( global.fetch ).not.toHaveBeenCalled();
} );


describe( "session renewal", () => {

    // 文書上、1 回の root 取得で少なくとも 3 時間はタイルを取れる。期限切れのセッションは 400 で返る
    const HOURS_3 = 3 * 60 * 60 * 1000;
    const START_TIME = 1700000000000;

    let now;
    let root_sessions;
    let valid_sessions;
    let requested_urls;

    beforeEach( () => {
        now = START_TIME;
        jest.spyOn( Date, "now" ).mockImplementation( () => now );
        root_sessions = [ "SESSION1", "SESSION2", "SESSION3" ];
        valid_sessions = new Set( [ "SESSION1" ] );
        requested_urls = [];
        global.fetch = jest.fn( async ( url_string ) => {
            requested_urls.push( url_string );
            const url = new URL( url_string );
            if ( url.pathname === "/v1/3dtiles/root.json" ) {
                const session = root_sessions.shift();
                return session ? jsonResponse( rootTileJson( `/v1/3dtiles/08B4/abc.glb?session=${session}` ) ) : { ok: false, status: 500, statusText: "Internal" };
            }
            return valid_sessions.has( url.searchParams.get( "session" ) ) ? arrayBufferResponse( new ArrayBuffer( 4 ) ) : { ok: false, status: 400, statusText: "Bad Request" };
        } );
    } );

    afterEach( () => {
        jest.restoreAllMocks();
    } );

    function rootRequestCount() {
        return requested_urls.filter( u => new URL( u ).pathname === "/v1/3dtiles/root.json" ).length;
    }

    async function createProvider() {
        const provider = new GooglePhotorealisticTiles3DProvider( { api_key: API_KEY } );
        await provider.init();
        return provider;
    }

    test( "requestContent fetches root.json again and retries with the new session after a 400 on an expired session", async () => {
        const provider = await createProvider();
        now = START_TIME + HOURS_3;
        valid_sessions = new Set( [ "SESSION2" ] );

        const result = await provider.requestContent( "/v1/3dtiles/08C0/xyz.glb", "ARRAYBUFFER" );

        expect( result ).toBeInstanceOf( ArrayBuffer );
        expect( rootRequestCount() ).toBe( 2 );
        expect( new URL( requested_urls.at( -1 ) ).searchParams.getAll( "session" ) ).toEqual( [ "SESSION2" ] );
    } );

    test( "requestContent replaces a retired session embedded in a content_uri with the current one", async () => {
        const provider = await createProvider();
        now = START_TIME + HOURS_3;
        valid_sessions = new Set( [ "SESSION2" ] );
        await provider.requestContent( "/v1/3dtiles/08C0/a.glb", "ARRAYBUFFER" );
        requested_urls = [];

        const result = await provider.requestContent( "/v1/3dtiles/08C0/b.glb?session=SESSION1", "ARRAYBUFFER" );

        expect( result ).toBeInstanceOf( ArrayBuffer );
        expect( requested_urls ).toHaveLength( 1 );
        expect( new URL( requested_urls[0] ).searchParams.getAll( "session" ) ).toEqual( [ "SESSION2" ] );
    } );

    test( "requestContent does not fetch root.json again on a 400 within three hours of the last root request", async () => {
        const provider = await createProvider();
        now = START_TIME + HOURS_3 - 1;
        valid_sessions = new Set();
        const error_spy = jest.spyOn( console, "error" ).mockImplementation( () => {} );

        const error = await rejectionOf( provider.requestContent( "/v1/3dtiles/08C0/xyz.glb", "ARRAYBUFFER" ) );
        expect( error.code ).toBe( LogCode.FETCH_ERROR );
        expect( error.message ).toBe( "HTTP 400 Bad Request" );
        expect( rootRequestCount() ).toBe( 1 );
        expect( error_spy ).not.toHaveBeenCalled();
    } );

    test( "requestContent retries only once when the 400 persists after renewing the session", async () => {
        const provider = await createProvider();
        now = START_TIME + HOURS_3;
        valid_sessions = new Set();

        await expect( provider.requestContent( "/v1/3dtiles/08C0/xyz.glb", "ARRAYBUFFER" ) ).rejects.toThrow( "HTTP 400 Bad Request" );
        // root.json 2 回 (init と取り直し) とタイル 2 回 (元の要求と再試行)
        expect( requested_urls ).toHaveLength( 4 );
        expect( rootRequestCount() ).toBe( 2 );
    } );

    test( "concurrent requests that receive a 400 share a single root.json request", async () => {
        const provider = await createProvider();
        now = START_TIME + HOURS_3;
        valid_sessions = new Set( [ "SESSION2" ] );

        const results = await Promise.all( [
            provider.requestContent( "/v1/3dtiles/08C0/a.glb", "ARRAYBUFFER" ),
            provider.requestContent( "/v1/3dtiles/08C0/b.glb", "ARRAYBUFFER" ),
            provider.requestContent( "/v1/3dtiles/08C0/c.glb", "ARRAYBUFFER" ),
        ] );

        expect( results.every( r => r instanceof ArrayBuffer ) ).toBe( true );
        expect( rootRequestCount() ).toBe( 2 );
    } );

    test( "a failed renewal is not attempted again for one minute", async () => {
        root_sessions = [ "SESSION1" ];
        const provider = await createProvider();
        now = START_TIME + HOURS_3;
        valid_sessions = new Set();
        // 取り直しの失敗は元の要求の失敗 (400) として届く
        const failing = ( uri ) => expect( provider.requestContent( uri, "ARRAYBUFFER" ) ).rejects.toThrow( "HTTP 400 Bad Request" );

        await failing( "/v1/3dtiles/08C0/a.glb" );
        now += 60 * 1000 - 1;
        await failing( "/v1/3dtiles/08C0/b.glb" );
        expect( rootRequestCount() ).toBe( 2 );

        now += 1;
        await failing( "/v1/3dtiles/08C0/c.glb" );
        expect( rootRequestCount() ).toBe( 3 );
    } );

} );


// ロゴはアプリが出典として渡す。Google のための API は持たない
test( "init() hands the attributions the application passes to the tile tree, with their logo", async () => {
    global.fetch = jest.fn( async () => jsonResponse( rootTileJson( "/v1/3dtiles/08B4/abc.glb?session=SESSION1" ) ) );
    const logo = { display: "Google Maps", logo: "https://example.com/google_maps_logo.svg", logo_display: { height: 16, margin: [ 1, 2, 3, 4 ] } };
    const attributions = [ logo ];
    const provider = new GooglePhotorealisticTiles3DProvider( { api_key: API_KEY }, { attributions } );

    // 渡した配列や出典を後から書き換えても、プロバイダの出典は変わらない (logo_display の中も)
    attributions.push( "added" );
    logo.display = "changed";
    logo.logo_display.height = 99;

    const result = await provider.init();
    logo.logo_display.margin[0] = 99;
    expect( result.attributions ).toEqual( [ { display: "Google Maps", logo: "https://example.com/google_maps_logo.svg", logo_display: { height: 16, margin: [ 1, 2, 3, 4 ] } } ] );
} );


test( "init() hands no attributions when the application passes none", async () => {
    global.fetch = jest.fn( async () => jsonResponse( rootTileJson( "/v1/3dtiles/08B4/abc.glb?session=SESSION1" ) ) );
    const result = await new GooglePhotorealisticTiles3DProvider( { api_key: API_KEY } ).init();
    expect( result.attributions ).toEqual( [] );
} );


// ロゴを表示するかはアプリの判断なので、渡さなくても何も言わない
test( "creating a provider without a logo does not warn", () => {
    const warn = jest.spyOn( console, "warn" ).mockImplementation( () => {} );
    try {
        new GooglePhotorealisticTiles3DProvider( { api_key: API_KEY } );
        expect( warn ).not.toHaveBeenCalled();
    }
    finally {
        warn.mockRestore();
    }
} );
