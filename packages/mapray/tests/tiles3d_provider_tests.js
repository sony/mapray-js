// tileset と content の取得 (Tiles3DProvider / StandardTiles3DProvider)

import Tiles3DProvider from "../dist/es/3dtiles/Tiles3DProvider";
import StandardTiles3DProvider from "../dist/es/3dtiles/StandardTiles3DProvider";
import Resource, { URLResource } from "../dist/es/Resource";
import { MaprayError, LogCode } from "../dist/es/MaprayError";


test( "Tiles3DProvider.isCloudInfo distinguishes cloud info from tile JSON", () => {
    expect( Tiles3DProvider.isCloudInfo( { url: "a", attributions: [] } ) ).toBe( true );
    expect( Tiles3DProvider.isCloudInfo( { asset: { version: "1.0" }, root: {} } ) ).toBe( false );
} );


test.each( [
    [ "a non-string url", { url: 5, attributions: [] } ],
    [ "non-array attributions", { url: "a", attributions: "b" } ],
] )( "Tiles3DProvider.isCloudInfo rejects cloud info with %s", ( _label, json ) => {
    expect( Tiles3DProvider.isCloudInfo( json ) ).toBe( false );
} );


test( "Tiles3DProvider defaults relative_content_path to true", async () => {
    const hook = {
        init: () => Promise.resolve( null ),
        requestContent: () => Promise.resolve( null ),
    };

    // 抽象クラスのため最小の具象クラスを作って検証する
    class TestProvider extends Tiles3DProvider {
        constructor( options ) { super( hook, options ); }
    }

    expect( new TestProvider().options.relative_content_path ).toBe( true );
    expect( new TestProvider( { relative_content_path: false } ).options.relative_content_path ).toBe( false );
} );


// Hook の約束は失敗で reject。原因の文は TileTree が "Failed to load tileset: ..." のログに入れる
test( "StandardTiles3DProvider.init rejects with the cause when the tileset request fails", async () => {
    class FailingResource extends Resource {
        async load() { throw new Error( "network error" ); }
    }
    const provider = new StandardTiles3DProvider( new FailingResource() );
    const error_spy = jest.spyOn( console, "error" ).mockImplementation( () => {} );
    try {
        await expect( provider.init() ).rejects.toThrow( "network error" );
        expect( error_spy ).not.toHaveBeenCalled();
    }
    finally {
        error_spy.mockRestore();
    }
} );


// シーンを外すと init 中のリクエストも中断される。中断は失敗ではないので null
test( "StandardTiles3DProvider.init resolves null when the request is aborted", async () => {
    class AbortingResource extends Resource {
        async load( options ) {
            options.signal.throwIfAborted();
            return {};
        }
    }
    const provider = new StandardTiles3DProvider( new AbortingResource() );
    const controller = new AbortController();
    controller.abort();

    await expect( provider.init( { signal: controller.signal } ) ).resolves.toBeNull();
} );


// シーンを外すと読み込み中のリクエストは中断される。中断を失敗として出すと、外すたびに大量に出る
test( "StandardTiles3DProvider.requestContent rejects on a failure and resolves null on an aborted request", async () => {
    class FailingResource extends Resource {
        async load() { return {}; }
        async _loadSubResource() { throw new Error( "signal is aborted without reason" ); }
    }
    const provider = new StandardTiles3DProvider( new FailingResource() );
    const error_spy = jest.spyOn( console, "error" ).mockImplementation( () => {} );
    try {
        const controller = new AbortController();
        controller.abort();
        expect( await provider.requestContent( "a.b3dm", "ARRAYBUFFER", { signal: controller.signal } ) ).toBeNull();

        await expect( provider.requestContent( "b.b3dm", "ARRAYBUFFER", { signal: new AbortController().signal } ) )
            .rejects.toThrow( "signal is aborted without reason" );
        expect( error_spy ).not.toHaveBeenCalled();
    }
    finally {
        error_spy.mockRestore();
    }
} );


test( "StandardTiles3DProvider.requestContent rejects with invalid_value for an unsupported content type", async () => {
    class OkResource extends Resource {
        async load() { return {}; }
        async _loadSubResource() { return new ArrayBuffer( 0 ); }
    }
    const provider = new StandardTiles3DProvider( new OkResource() );

    const error = await provider.requestContent( "x.b3dm", /** @type {any} */ ( "UNKNOWN" ) ).catch( e => e );
    expect( error ).toBeInstanceOf( MaprayError );
    expect( error.code ).toBe( LogCode.INVALID_VALUE );
    expect( error.message ).toBe( "unsupported content type: UNKNOWN" );
} );


// requestContent は AbortSignal を Resource へ渡す
test( "StandardTiles3DProvider.requestContent forwards AbortSignal to Resource", async () => {
    let seen_options;
    class SpyResource extends Resource {
        async load() { return {}; }
        async _loadSubResource( _url, options ) {
            seen_options = options;
            return new ArrayBuffer( 4 );
        }
    }

    const ac = new AbortController();
    const provider = new StandardTiles3DProvider( new SpyResource() );
    const result = await provider.requestContent( "tile.glb", "ARRAYBUFFER", { signal: ac.signal } );

    expect( result ).toBeInstanceOf( ArrayBuffer );
    expect( seen_options.signal ).toBe( ac.signal );
} );


test( "StandardTiles3DProvider.requestContent does not request a URL the resource filter rejects", async () => {
    const original_fetch = global.fetch;
    global.fetch = jest.fn( async () => ( { ok: true, arrayBuffer: async () => new ArrayBuffer( 4 ) } ) );
    try {
        const resource = new URLResource( "https://good.example/tileset.json" );
        resource.setFilter( "https://good.example/" );
        const provider = new StandardTiles3DProvider( resource );

        await expect( provider.requestContent( "https://evil.example/a.b3dm", "ARRAYBUFFER" ) )
            .rejects.toThrow( "Cannot load sub url: https://evil.example/a.b3dm" );
        expect( global.fetch ).not.toHaveBeenCalled();

        expect( await provider.requestContent( "https://good.example/b.b3dm", "ARRAYBUFFER" ) ).toBeInstanceOf( ArrayBuffer );
        expect( global.fetch.mock.calls.map( call => call[0] ) ).toEqual( [ "https://good.example/b.b3dm" ] );
    }
    finally {
        global.fetch = original_fetch;
    }
} );


// info.json の url へ差し替えた後も、アプリが setFilter で決めた読み込み先の制限を守る。
// 守らないと、信頼したサーバーの tileset が指す任意のホストへ、認証ヘッダ付きで要求が飛ぶ。
test( "StandardTiles3DProvider keeps the resource filter after following the url of the cloud info", async () => {
    const original_fetch = global.fetch;
    global.fetch = jest.fn( async ( url ) => ( {
        ok: true,
        json: async () => url.endsWith( "/info.json" ) ? { url: "https://good.example/tileset.json", attributions: [] } : { asset: { version: "1.0" }, root: {} },
        arrayBuffer: async () => new ArrayBuffer( 4 ),
    } ) );
    try {
        const resource = new URLResource( "https://good.example/info.json" );
        resource.setFilter( "https://good.example/" );
        const provider = new StandardTiles3DProvider( resource );
        await provider.init();

        await expect( provider.requestContent( "https://evil.example/evil.glb", "ARRAYBUFFER" ) )
            .rejects.toThrow( "Cannot load sub url: https://evil.example/evil.glb" );
        expect( global.fetch.mock.calls.map( call => call[0] ) ).toEqual( [ "https://good.example/info.json", "https://good.example/tileset.json" ] );
    }
    finally {
        global.fetch = original_fetch;
    }
} );


// removeScene の後に同じ provider でシーンを作り直すと init() がもう一度呼ばれる
test( "StandardTiles3DProvider.init reads the cloud info again and returns its attributions on a second call", async () => {
    const original_fetch = global.fetch;
    global.fetch = jest.fn( async ( url ) => ( {
        ok: true,
        json: async () => url.endsWith( "/info.json" ) ? { url: "data/tileset.json", attributions: [ "Cloud dataset" ] } : { asset: { version: "1.0" }, root: {} },
    } ) );
    try {
        const provider = new StandardTiles3DProvider( new URLResource( "https://host.example/info.json" ), { attributions: [ "App" ] } );
        const first = await provider.init();
        const second = await provider.init();

        expect( first.attributions ).toEqual( [ "App", "Cloud dataset" ] );
        expect( second.attributions ).toEqual( [ "App", "Cloud dataset" ] );
        expect( global.fetch.mock.calls.map( call => call[0] ) ).toEqual( [
            "https://host.example/info.json", "https://host.example/data/tileset.json",
            "https://host.example/info.json", "https://host.example/data/tileset.json",
        ] );
    }
    finally {
        global.fetch = original_fetch;
    }
} );


// 空・"?q"・"#f" の参照は root tileset の文書そのものを指す (RFC 3986 5.2.2)。ディレクトリと連結すると別のものを取る
test.each( [
    [ "?v=2",  "https://host.example/data/tileset.json?v=2" ],
    [ "",      "https://host.example/data/tileset.json?k=1" ],
    [ "#f",    "https://host.example/data/tileset.json?k=1#f" ],
] )( "StandardTiles3DProvider.requestContent resolves the reference '%s' against the root tileset document", async ( uri, expected ) => {
    const original = Object.getOwnPropertyDescriptor( global, "fetch" );
    const fetch = jest.fn().mockResolvedValue( { ok: true, json: () => Promise.resolve( {} ) } );
    Object.defineProperty( global, "fetch", { configurable: true, writable: true, value: fetch } );
    try {
        const provider = new StandardTiles3DProvider( new URLResource( "https://host.example/data/tileset.json?k=1" ) );
        await provider.requestContent( uri, "JSON" );
        expect( fetch ).toHaveBeenCalledWith( expected, expect.anything() );
    }
    finally {
        if ( original ) {
            Object.defineProperty( global, "fetch", original );
        }
        else {
            delete global.fetch;
        }
    }
} );
