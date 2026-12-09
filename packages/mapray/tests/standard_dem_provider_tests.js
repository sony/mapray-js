import { URLResource } from "../dist/es/Resource";
import StandardDemProvider from "../dist/es/StandardDemProvider";


const INFO_URL = "https://example.com/dem/info.json";


describe( "StandardDemProvider constructor", () => {

    test( "throws a TypeError that points to info.json when { prefix } is given", () => {
        const create = () => new StandardDemProvider( { prefix: "https://example.com/dem/" } );
        expect( create ).toThrow( TypeError );
        expect( create ).toThrow( /info\.json/ );
    } );

    test( "accepts { url }", () => {
        expect( () => new StandardDemProvider( { url: INFO_URL } ) ).not.toThrow();
    } );

    test( "accepts a Resource", () => {
        expect( () => new StandardDemProvider( new URLResource( INFO_URL ) ) ).not.toThrow();
    } );

} );


describe( "StandardDemProvider requests with { url }", () => {

    let original_fetch;
    let requests;

    beforeEach( () => {
        original_fetch = global.fetch;
        requests = [];
        global.fetch = async ( url, init ) => {
            requests.push( { url, init } );
            return {
                ok:          true,
                statusText:  "OK",
                json:        async () => ( { version: "1.0" } ),
                arrayBuffer: async () => new ArrayBuffer( 0 ),
            };
        };
    } );

    afterEach( () => {
        global.fetch = original_fetch;
    } );

    async function requestInfoAndTile( resource_info ) {
        const provider = new StandardDemProvider( resource_info );
        await provider.init();
        await provider.requestTile( 1, 2, 3 );
    }

    test( "requests info.json and then the tile relative to it", async () => {
        await requestInfoAndTile( { url: INFO_URL } );
        expect( requests.map( r => r.url ) ).toEqual( [ INFO_URL, "https://example.com/dem/1/2/3.bin" ] );
    } );

    test( "sends the given credentials with info.json and tile requests", async () => {
        await requestInfoAndTile( { url: INFO_URL, credentials: "include" } );
        expect( requests.map( r => r.init.credentials ) ).toEqual( [ "include", "include" ] );
    } );

    test( "sends the given headers with info.json and tile requests", async () => {
        await requestInfoAndTile( { url: INFO_URL, headers: { "X-Test": "a" } } );
        expect( requests.map( r => r.init.headers ) ).toEqual( [ { "X-Test": "a" }, { "X-Test": "a" } ] );
    } );

    test( "uses OMIT when credentials are omitted", async () => {
        await requestInfoAndTile( { url: INFO_URL } );
        expect( requests.map( r => r.init.credentials ) ).toEqual( [ "omit", "omit" ] );
    } );

} );
