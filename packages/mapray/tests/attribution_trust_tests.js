// データの中の出典のうち、画面の表示を変える logo_display は、アプリのコードと Mapray Cloud から来たものだけを使う

import CloudApi from "../dist/es/cloud/CloudApi";
import CloudApiV2 from "../dist/es/cloud/CloudApiV2";
import Resource, { URLResource } from "../dist/es/Resource";
import { DefaultDemResource } from "../dist/es/cloud/CloudApiResource";
import { Attribution, Attributions, dropLogoDisplay, copyAttributionSource } from "../dist/es/Attribution";
import StandardImageProvider from "../dist/es/StandardImageProvider";
import StandardDemProvider from "../dist/es/StandardDemProvider";
import StandardB3dProvider from "../dist/es/StandardB3dProvider";
import StandardPointCloudProvider from "../dist/es/StandardPointCloudProvider";
import StandardTiles3DProvider from "../dist/es/3dtiles/StandardTiles3DProvider";
import TileTree from "../dist/es/3dtiles/TileTree";
import { createSceneMock, flushMicrotasks } from "./helpers/tiles3d";


const LOGO_DISPLAY = { position: "top-left", height: 24, margin: [ 1, 2, 3, 4 ] };
const ATTRIBUTION = { display: "©Data", link: "https://example.com/", logo: "logo.svg", logo_display: LOGO_DISPLAY };


/** JSON を返すリソース。trusted で Mapray Cloud から読んだものとして振る舞う */
class JsonResource extends Resource {
    constructor( json, sub_json, trusted ) {
        super();
        this._json = json;
        this._sub_json = sub_json;
        this._trusted = trusted;
    }
    async load() { return this._json; }
    resolveResource() { return new JsonResource( this._sub_json, undefined, this._trusted ); }
    isFromMaprayCloud() { return this._trusted; }
}


function createApi( option = {} ) {
    return new CloudApiV2( { token: "mock-api-key", tokenType: CloudApi.TokenType.API_KEY, ...option } );
}


describe( "Resource.isFromMaprayCloud", () => {

    test( "is false for a resource that is not read through CloudApi", () => {
        expect( new URLResource( "https://cloud.mapray.com/a.json" ).isFromMaprayCloud() ).toBe( false );
    } );

    test( "is true for the dataset resources read through the CloudApi API", () => {
        const api = createApi();
        expect( api.getTilesetDatasetAsResource( "id" ).isFromMaprayCloud() ).toBe( true );
        expect( api.getDemDatasetAsResource( "id" ).isFromMaprayCloud() ).toBe( true );
        expect( api.getB3dDatasetAsResource( "id" ).isFromMaprayCloud() ).toBe( true );
        expect( api.getSceneAsResource( "id" ).isFromMaprayCloud() ).toBe( true );
    } );

    // CloudApi を通して読んでも、信頼する宛先の外の URL なら Mapray Cloud から来たものとはみなさない (トークンを送らないのと同じ判定)
    test( "follows CloudApi.isTrustedUrl for a resource read from a URL", () => {
        const api = createApi();
        expect( api.getDefaultDemAsResource().isFromMaprayCloud() ).toBe( true );
        expect( new DefaultDemResource( api, "https://tiles.mapray.com/other/" ).isFromMaprayCloud() ).toBe( true );
        expect( new DefaultDemResource( api, "https://example.com/data/" ).isFromMaprayCloud() ).toBe( false );
    } );

    test( "trusts the custom basePath and allowedPaths of the CloudApi", () => {
        const api = createApi( { basePath: "https://cloud.dev.example", allowedPaths: [ "https://tiles.dev.example/" ] } );
        expect( api.getTilesetDatasetAsResource( "id" ).isFromMaprayCloud() ).toBe( true );
        expect( new DefaultDemResource( api, "https://tiles.dev.example/a/" ).isFromMaprayCloud() ).toBe( true );
        expect( new DefaultDemResource( api, "https://tiles.mapray.com/a/" ).isFromMaprayCloud() ).toBe( false );
    } );

} );


test( "dropLogoDisplay removes logo_display and keeps the other fields of each attribution", () => {
    expect( dropLogoDisplay( [ ATTRIBUTION, { display: "©Plain" } ] ) ).toEqual( [
        { display: "©Data", link: "https://example.com/", logo: "logo.svg" },
        { display: "©Plain" },
    ] );
    expect( dropLogoDisplay( undefined ) ).toBeUndefined();
    // 渡した配列は書き換えない
    expect( ATTRIBUTION.logo_display ).toBe( LOGO_DISPLAY );
} );


test( "copyAttributionSource copies logo_display and its margin so that later changes do not reach the copy", () => {
    const source = { display: "©Data", logo: "logo.svg", logo_display: { height: 10, margin: [ 1, 2, 3, 4 ] } };
    const copy = copyAttributionSource( source );
    source.logo_display.height = 99;
    source.logo_display.margin[0] = 99;
    expect( copy ).toEqual( { display: "©Data", logo: "logo.svg", logo_display: { height: 10, margin: [ 1, 2, 3, 4 ] } } );
    expect( copyAttributionSource( "©Text" ) ).toBe( "©Text" );
} );


test.each( [
    [ "an object", { display: "Data" } ],
    [ "a string",  "©Text" ],
] )( "dropLogoDisplay returns %s that is not an array as it is", ( _label, value ) => {
    expect( dropLogoDisplay( value ) ).toBe( value );
} );


test( "dropLogoDisplay keeps an attribution that is not an object as it is", () => {
    expect( dropLogoDisplay( [ "©Text", null ] ) ).toEqual( [ "©Text", null ] );
} );


// データから来た JSON は形が合わないことがある。例外にせず、文字列でない項目は無いものとする
test.each( [
    [ "no display",        { link: "https://example.com/" }, "" ],
    [ "a null display",    { display: null },                 "" ],
    [ "a numeric display", { display: 1 },                    "" ],
    [ "null",              null,                              "" ],
    [ "a string",          "©Text",                           "" ],
] )( "Attribution.createFromJson makes an empty display text from %s", ( _label, json, display ) => {
    expect( Attribution.createFromJson( json ).display ).toBe( display );
} );


test( "Attribution.createFromJson ignores a link, a description and a logo that are not strings", () => {
    const attribution = Attribution.createFromJson( { display: "©Data", link: 1, description: {}, logo: [] } );
    expect( [ attribution.link, attribution.description, attribution.logo ] ).toEqual( [ undefined, undefined, undefined ] );
} );


test( "Attributions.createFromJson makes no attribution from a value that is not an array", () => {
    expect( Attributions.createFromJson( { display: "©Data" } ).length ).toBe( 0 );
} );


// データから来た logo_display は null などのこともある。例外にせず捨てる
test.each( [ null, "text", 1 ] )( "copyAttributionSource drops a logo_display that is not an object (%p)", ( logo_display ) => {
    expect( copyAttributionSource( { display: "©Data", logo_display } ) ).toEqual( { display: "©Data" } );
} );


describe.each( [
    {
        name: "StandardImageProvider",
        init: async resource => ( await new StandardImageProvider.Hook( resource ).init() ).attributions,
        json: attributions => ( { format: "png", bounds: [ -180, -85, 180, 85 ], minzoom: 0, maxzoom: 0, attributions } ),
    },
    {
        name: "StandardDemProvider (cloud dataset)",
        init: async resource => ( await new StandardDemProvider.Hook( resource ).init() ).attributions,
        json: attributions => ( { url: "dem/", fileinfo: {}, attributions } ),
    },
    {
        name: "StandardDemProvider",
        init: async resource => ( await new StandardDemProvider.Hook( resource ).init() ).attributions,
        json: attributions => ( { attributions } ),
    },
    {
        name: "StandardB3dProvider (cloud dataset)",
        init: async resource => ( await new StandardB3dProvider.Hook( resource ).init() ).attributions,
        json: attributions => ( { url: "b3d/", fileinfo: {}, attributions } ),
    },
    {
        name: "StandardB3dProvider",
        init: async resource => ( await new StandardB3dProvider.Hook( resource ).init() ).attributions,
        json: attributions => ( { attributions } ),
    },
    {
        name: "StandardPointCloudProvider (cloud dataset)",
        init: async resource => ( await new StandardPointCloudProvider.Hook( resource ).init() ).attributions,
        json: attributions => ( { url: "pc/", fileinfo: { format: "raw" }, attributions } ),
    },
    {
        name: "StandardPointCloudProvider",
        init: async resource => ( await new StandardPointCloudProvider.Hook( resource ).init() ).attributions,
        json: attributions => ( { format: "raw", attributions } ),
    },
] )( "$name", ( { init, json } ) => {

    test( "keeps logo_display in attributions read from Mapray Cloud", async () => {
        const attributions = await init( new JsonResource( json( [ ATTRIBUTION ] ), {}, true ) );
        expect( attributions[0].logo_display ).toEqual( LOGO_DISPLAY );
    } );

    test( "drops logo_display but keeps the text, link and logo of attributions read from another server", async () => {
        const attributions = await init( new JsonResource( json( [ ATTRIBUTION ] ), {}, false ) );
        expect( attributions ).toEqual( [ { display: "©Data", link: "https://example.com/", logo: "logo.svg" } ] );
    } );

} );


describe( "StandardTiles3DProvider", () => {

    const TILESET = { asset: { version: "1.0" }, geometricError: 1, root: { boundingVolume: { sphere: [ 0, 0, 0, 1 ] }, geometricError: 0 } };

    async function rootAttributions( provider ) {
        const tree = new TileTree( createSceneMock( undefined, { provider } ) );
        await flushMicrotasks();
        return tree.root_attributions;
    }

    test( "keeps logo_display of a mapray cloud dataset read from Mapray Cloud", async () => {
        const cloud_info = { url: "tileset.json", attributions: [ ATTRIBUTION ] };
        const [ root ] = await rootAttributions( new StandardTiles3DProvider( new JsonResource( cloud_info, TILESET, true ) ) );
        expect( root.logo_display ).toEqual( LOGO_DISPLAY );
    } );

    test( "drops logo_display of a dataset information read from another server", async () => {
        const cloud_info = { url: "tileset.json", attributions: [ ATTRIBUTION ] };
        const [ root ] = await rootAttributions( new StandardTiles3DProvider( new JsonResource( cloud_info, TILESET, false ) ) );
        expect( [ root.display, root.link, root.logo, root.logo_display ] ).toEqual( [ "©Data", "https://example.com/", "logo.svg", undefined ] );
    } );

    test( "loads a dataset information whose attribution has a null logo_display", async () => {
        const cloud_info = { url: "tileset.json", attributions: [ { display: "©Data", logo_display: null } ] };
        const [ root ] = await rootAttributions( new StandardTiles3DProvider( new JsonResource( cloud_info, TILESET, false ) ) );
        expect( root.display ).toBe( "©Data" );
    } );

    test( "keeps a string attribution of a dataset information read from another server", async () => {
        const cloud_info = { url: "tileset.json", attributions: [ "©Text" ] };
        const [ root ] = await rootAttributions( new StandardTiles3DProvider( new JsonResource( cloud_info, TILESET, false ) ) );
        expect( root.display ).toBe( "©Text" );
    } );

    test( "skips attributions of a dataset information that are neither strings nor objects", async () => {
        const cloud_info = { url: "tileset.json", attributions: [ null, 1, { display: "©Data" } ] };
        const roots = await rootAttributions( new StandardTiles3DProvider( new JsonResource( cloud_info, TILESET, false ) ) );
        expect( roots.map( root => root.display ) ).toEqual( [ "©Data" ] );
    } );

    test( "loads the tileset of a dataset information whose attributions is not an array", async () => {
        const cloud_info = { url: "tileset.json", attributions: { display: "©Data" } };
        const roots = await rootAttributions( new StandardTiles3DProvider( new JsonResource( cloud_info, TILESET, false ) ) );
        expect( roots ).toEqual( [] );
    } );

    test( "keeps logo_display that the application passes, even for a tileset on another server", async () => {
        const [ root ] = await rootAttributions( new StandardTiles3DProvider( new JsonResource( TILESET, undefined, false ), { attributions: [ ATTRIBUTION ] } ) );
        expect( root.logo_display ).toEqual( LOGO_DISPLAY );
    } );

    test( "is not affected by later changes to the logo_display the application passed", async () => {
        const attribution = { display: "©Data", logo: "logo.svg", logo_display: { height: 10, margin: [ 1, 2, 3, 4 ] } };
        const provider = new StandardTiles3DProvider( new JsonResource( TILESET, undefined, false ), { attributions: [ attribution ] } );
        attribution.logo_display.height = 99;
        attribution.logo_display.margin[0] = 99;
        const [ root ] = await rootAttributions( provider );
        expect( root.logo_display ).toEqual( { height: 10, margin: [ 1, 2, 3, 4 ] } );
    } );

} );


describe( "Attribution.logo_display from data", () => {

    test( "ignores fields of the wrong type instead of throwing", () => {
        const attribution = Attribution.createFromJson( { display: "P", logo: "logo.svg",
            logo_display: { position: "middle", height: "big", margin: null, show_text: "yes" } } );
        expect( attribution.logo_display ).toEqual( {} );
    } );

    test( "ignores a margin that is not four finite numbers and a height that is not positive", () => {
        expect( Attribution.createFromJson( { display: "P", logo_display: { margin: [ 1, 2, 3 ], height: 0 } } ).logo_display ).toEqual( {} );
        expect( Attribution.createFromJson( { display: "P", logo_display: { margin: [ 1, 2, 3, NaN ], height: -5 } } ).logo_display ).toEqual( {} );
    } );

    test( "raises a negative margin to zero", () => {
        expect( Attribution.createFromJson( { display: "P", logo_display: { margin: [ -9999, 2, -1, 4 ] } } ).logo_display )
            .toEqual( { margin: [ 0, 2, 0, 4 ] } );
    } );

    test( "returns a frozen logo_display so that it cannot change behind the hash", () => {
        const attribution = Attribution.createFromJson( { display: "P", logo_display: { height: 10, margin: [ 1, 2, 3, 4 ] } } );
        expect( Object.isFrozen( attribution.logo_display ) ).toBe( true );
        expect( Object.isFrozen( attribution.logo_display.margin ) ).toBe( true );
    } );

} );
