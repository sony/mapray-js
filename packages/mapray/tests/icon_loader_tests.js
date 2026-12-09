// IconLoaderItem.startLoading() が読み込みを一度だけ始め、結果を onEnd() と status・error だけで伝えること、画像以外の読み込み結果を失敗にすること、
// IconLoader が読み込み中のアイコンを共有し、retain: false なら読み終えたアイコンを、retain_failed: false なら失敗したアイコンを保持しないこと、
// TextIconLoader が document.fonts の FontFace やその status が変わる前に作った画像を共有しないことを検証する。
// jest は未処理の reject があるとテストを失敗にするので、読み込みの終了後に settle() してから終わるテストは、未処理の reject が無いことも確かめている。
import IconLoader, { IconLoaderItem, ImageIconLoaderItem, TextIconLoader } from "../dist/es/IconLoader";
import Resource from "../dist/es/Resource";
import PinEntity from "../dist/es/PinEntity";


class FailingItem extends IconLoaderItem {
    constructor( error ) {
        super();
        this.failure = error;
        this.load_count = 0;
    }
    async doLoad() {
        this.load_count++;
        await Promise.resolve();
        throw this.failure;
    }
    draw() {}
}


class SucceedingItem extends IconLoaderItem {
    constructor() {
        super();
        this.load_count = 0;
    }
    async doLoad() {
        this.load_count++;
        await Promise.resolve();
        return { is_scalable: false, width: 3, height: 2 };
    }
    draw() {}
}


class ThrowingItem extends IconLoaderItem {
    constructor( error ) {
        super();
        this.failure = error;
    }
    doLoad() {
        throw this.failure;
    }
    draw() {}
}


class ItemLoader extends IconLoader {
    constructor( createItem ) {
        super();
        this.createItem = createItem;
    }
    doCreate() {
        return this.createItem();
    }
    getKey( prop ) {
        return prop;
    }
}


/** onEnd() のコールバックが呼ばれるまで待ち、呼ばれた時点の status と error を返す */
function waitForEnd( item )
{
    return new Promise( resolve => {
        item.onEnd( ended => resolve( { status: ended.status, error: ended.error } ) );
    } );
}


/** 未処理の reject が報告されるまで待つ */
function settle()
{
    return new Promise( resolve => setTimeout( resolve, 0 ) );
}


test( "startLoading returns nothing", async () => {
    const item = new SucceedingItem();

    expect( item.startLoading() ).toBeUndefined();
    expect( item.status ).toBe( IconLoaderItem.Status.LOADING );
    await settle();
} );


test( "a successful load is reported through onEnd with LOADED and no error", async () => {
    const item = new SucceedingItem();
    const ended = waitForEnd( item );

    item.startLoading();

    expect( await ended ).toEqual( { status: IconLoaderItem.Status.LOADED, error: undefined } );
    expect( item.isLoaded() ).toBe( true );
    expect( item.width ).toBe( 3 );
    expect( item.height ).toBe( 2 );
    await settle();
} );


test( "a failed load is reported through onEnd with ABORTED and the error", async () => {
    const error = new Error( "404" );
    const item = new FailingItem( error );
    const ended = waitForEnd( item );

    item.startLoading();

    expect( await ended ).toEqual( { status: IconLoaderItem.Status.ABORTED, error } );
    expect( item.isLoaded() ).toBe( false );
    await settle();
} );


test( "doLoad throwing synchronously is reported as a failed load", async () => {
    const error = new Error( "sync" );
    const item = new ThrowingItem( error );
    const ended = waitForEnd( item );

    expect( () => item.startLoading() ).not.toThrow();

    expect( await ended ).toEqual( { status: IconLoaderItem.Status.ABORTED, error } );
    await settle();
} );


test.each( [
    [ "succeeds", () => new SucceedingItem() ],
    [ "fails", () => new FailingItem( new Error( "404" ) ) ],
] )( "repeated startLoading calls load once when the icon %s", async ( _name, createItem ) => {
    const item = createItem();
    const ended = jest.fn();
    item.onEnd( ended );

    item.startLoading();
    item.startLoading();
    await waitForEnd( item );
    item.startLoading();
    await settle();

    expect( item.load_count ).toBe( 1 );
    expect( ended ).toHaveBeenCalledTimes( 1 );
    expect( ended ).toHaveBeenCalledWith( item );
} );


test( "onEnd registered after the load ended is called at once", async () => {
    const error = new Error( "404" );
    const item = new FailingItem( error );
    item.startLoading();
    await waitForEnd( item );

    const seen = [];
    item.onEnd( ended => seen.push( { status: ended.status, error: ended.error } ) );

    expect( seen ).toEqual( [ { status: IconLoaderItem.Status.ABORTED, error } ] );
} );


test( "IconLoader.load() starts loading once and shares the item for the same key", async () => {
    const error = new Error( "404" );
    const loader = new ItemLoader( () => new FailingItem( error ) );

    const icon = loader.load( "a" );
    expect( loader.load( "a" ) ).toBe( icon );
    const ended = await waitForEnd( icon );
    expect( loader.load( "a" ) ).toBe( icon );
    await settle();

    expect( ended ).toEqual( { status: IconLoaderItem.Status.ABORTED, error } );
    expect( icon.load_count ).toBe( 1 );
} );


describe( "an exception thrown by an onEnd callback", () => {

    let scheduled;

    beforeEach( () => {
        scheduled = [];
        jest.spyOn( globalThis, "setTimeout" ).mockImplementation( func => { scheduled.push( func ); return 0; } );
    } );

    afterEach( () => {
        jest.restoreAllMocks();
    } );


    test.each( [
        [ "succeeds", () => new SucceedingItem() ],
        [ "fails", () => new FailingItem( new Error( "404" ) ) ],
    ] )( "is reported as an uncaught exception without skipping the other callbacks when the icon %s", async ( _name, createItem ) => {
        const thrown = new Error( "callback" );
        const item = createItem();
        const after = jest.fn();
        item.onEnd( () => { throw thrown; } );
        item.onEnd( after );
        const ended = waitForEnd( item );

        item.startLoading();
        await ended;

        expect( after ).toHaveBeenCalledTimes( 1 );
        expect( scheduled ).toHaveLength( 1 );
        expect( () => scheduled[0]() ).toThrow( thrown );
    } );


    test( "registered after the load ended is thrown to the caller of onEnd", async () => {
        const thrown = new Error( "callback" );
        const item = new SucceedingItem();
        item.startLoading();
        await waitForEnd( item );

        expect( () => item.onEnd( () => { throw thrown; } ) ).toThrow( thrown );
        expect( scheduled ).toEqual( [] );
    } );

} );


test( "an item that has not failed has no error", () => {
    expect( new FailingItem( new Error( "x" ) ).error ).toBeUndefined();
} );


test( "createAborted makes an item that has already failed with the error", () => {
    const error = new Error( "rejected by the filter" );
    const item = IconLoaderItem.createAborted( error );
    const ended = jest.fn();

    item.onEnd( ended );

    expect( item.status ).toBe( IconLoaderItem.Status.ABORTED );
    expect( item.isLoaded() ).toBe( false );
    expect( item.error ).toBe( error );
    expect( ended ).toHaveBeenCalledWith( item );
} );


test( "startLoading of an item made by createAborted does nothing and onEnd reports ABORTED with its error", async () => {
    const error = new Error( "x" );
    const item = IconLoaderItem.createAborted( error );
    const doLoad = jest.spyOn( item, "doLoad" );
    const seen = [];

    expect( item.startLoading() ).toBeUndefined();
    item.onEnd( ended => seen.push( { status: ended.status, error: ended.error } ) );
    await settle();

    expect( doLoad ).not.toHaveBeenCalled();
    expect( seen ).toEqual( [ { status: IconLoaderItem.Status.ABORTED, error } ] );
} );


describe( "IconLoader cache", () => {

    /** prop.fail が真なら失敗し、それ以外は成功する。finish() で読み込みを終える */
    class DeferredItem extends IconLoaderItem {
        constructor( prop ) {
            super();
            this.prop = prop;
            this.load_count = 0;
            this._done = new Promise( resolve => { this.finish = resolve; } );
        }
        async doLoad() {
            this.load_count++;
            await this._done;
            if ( this.prop.fail ) throw new Error( "failed: " + this.prop.key );
            return { is_scalable: false, width: 1, height: 1 };
        }
        draw() {}
    }

    class Loader extends IconLoader {
        doCreate( prop ) { return new DeferredItem( prop ); }
        getKey( prop ) { return prop.key; }
    }


    test.each( [ [ "by default", undefined ], [ "with retain: false", { retain: false } ] ] )( "shares an item that is loading %s", ( _name, options ) => {
        const loader = new Loader( options );

        const first = loader.load( { key: "a" } );

        expect( loader.load( { key: "a" } ) ).toBe( first );
        expect( first.load_count ).toBe( 1 );
    } );


    test( "keeps loaded and failed items by default", async () => {
        const loader = new Loader();
        const loaded = loader.load( { key: "a" } );
        const failed = loader.load( { key: "b", fail: true } );
        loaded.finish();
        failed.finish();
        await waitForEnd( loaded );
        await waitForEnd( failed );

        expect( loader.load( { key: "a" } ) ).toBe( loaded );
        expect( loader.load( { key: "b" } ) ).toBe( failed );
    } );


    test.each( [ [ "loaded", false ], [ "failed", true ] ] )( "with retain: false, a %s item is not reused and the next request loads again", async ( _name, fail ) => {
        const loader = new Loader( { retain: false } );
        const first = loader.load( { key: "a", fail } );
        first.finish();
        await waitForEnd( first );

        const second = loader.load( { key: "a" } );

        expect( second ).not.toBe( first );
        expect( second.load_count ).toBe( 1 );
    } );


    test( "with retain_failed: false, a failed item is not reused and the next request loads again", async () => {
        const loader = new Loader( { retain_failed: false } );
        const failed = loader.load( { key: "a", fail: true } );
        failed.finish();
        await waitForEnd( failed );
        await settle();

        const retried = loader.load( { key: "a" } );

        expect( retried ).not.toBe( failed );
        expect( retried.load_count ).toBe( 1 );
    } );


    test( "with retain_failed: false, a loaded item is kept even when another item fails", async () => {
        const loader = new Loader( { retain_failed: false } );
        const loaded = loader.load( { key: "a" } );
        loaded.finish();
        await waitForEnd( loaded );
        const failed = loader.load( { key: "b", fail: true } );
        failed.finish();
        await waitForEnd( failed );
        await settle();

        expect( loader.load( { key: "a" } ) ).toBe( loaded );
    } );


    test( "with retain: false, concurrent requests of an item that fails leave no unhandled rejection", async () => {
        const loader = new Loader( { retain: false } );
        const items = [ 0, 1, 2 ].map( () => loader.load( { key: "a", fail: true } ) );
        items[0].finish();
        await waitForEnd( items[0] );
        await settle();

        expect( new Set( items ).size ).toBe( 1 );
        expect( items[0].status ).toBe( IconLoaderItem.Status.ABORTED );
    } );


    test( "with retain: false, an item that ends after clearCache() leaves the item made after it shared", async () => {
        const loader = new Loader( { retain: false } );
        const old_item = loader.load( { key: "a" } );
        loader.clearCache();
        const new_item = loader.load( { key: "a" } );

        old_item.finish();
        await waitForEnd( old_item );

        expect( loader.load( { key: "a" } ) ).toBe( new_item );
    } );

} );


test.each( [ [ "JSON", { image: "a.png" } ], [ "a string", "a.png" ] ] )( "an image item whose resource returns %s fails and draws nothing", async ( _name, value ) => {
    class JsonResource extends Resource {
        async load() { return value; }
    }
    const item = new ImageIconLoaderItem( new JsonResource() );
    const context = { drawImage: jest.fn( () => { throw new TypeError( "not an image" ); } ) };

    item.startLoading();
    await waitForEnd( item );

    expect( item.status ).toBe( IconLoaderItem.Status.ABORTED );
    expect( () => item.draw( context, 0, 0, 10, 10 ) ).not.toThrow();
    expect( context.drawImage ).not.toHaveBeenCalled();
} );


describe( "TextIconLoader and the state of document.fonts", () => {

    /** 作った画像の数を数える TextIconLoader。画像はすぐにでき上がる */
    class CountingTextLoader extends TextIconLoader {
        constructor() {
            super();
            this.created = [];
        }
        doCreate( props ) {
            this.created.push( props.text );
            return new SucceedingItem();
        }
    }

    /** document.fonts の代わり。faces の FontFace を順に列挙する */
    let faces;

    function newFace( status = "loaded" ) {
        return { status };
    }

    function textProps( text ) {
        return { text, props: { font_family: "Noto Sans JP", font_size: 16 } };
    }

    beforeEach( () => {
        faces = [ newFace() ];
        Object.defineProperty( document, "fonts", {
            configurable: true,
            get: () => ( { forEach: callback => faces.forEach( face => callback( face, face ) ), get size() { return faces.length; } } ),
        } );
    } );

    afterEach( () => {
        delete document.fonts;
    } );


    test( "texts switched back and forth while the fonts stay the same are made once each", async () => {
        const loader = new CountingTextLoader();

        for ( const text of [ "A", "B", "A", "B" ] ) {
            await waitForEnd( loader.load( textProps( text ) ) );
        }

        expect( loader.created ).toEqual( [ "A", "B" ] );
    } );


    test.each( [ [ "made", true ], [ "being made", false ] ] )( "a text %s before a font face is added in the same task is not shared after it", async ( _name, wait ) => {
        const loader = new CountingTextLoader();
        const before = loader.load( textProps( "A" ) );
        if ( wait ) await waitForEnd( before );

        faces.push( newFace() );
        const after = loader.load( textProps( "A" ) );

        expect( after ).not.toBe( before );
        expect( loader.created ).toEqual( [ "A", "A" ] );
        await settle();
    } );


    test( "a text being made before a font face is replaced in the same task is not shared after it", async () => {
        const loader = new CountingTextLoader();
        const before = loader.load( textProps( "A" ) );

        faces[0] = newFace();
        const after = loader.load( textProps( "A" ) );

        expect( after ).not.toBe( before );
        expect( loader.created ).toEqual( [ "A", "A" ] );
        await settle();
    } );


    test.each( [ [ "removed", () => faces.pop() ], [ "replaced", () => { faces[0] = newFace(); } ], [ "loaded", () => { faces[0].status = "loaded"; } ] ] )( "a text made before a font face is %s is not shared after it", async ( _name, change ) => {
        faces[0].status = "loading";
        const loader = new CountingTextLoader();
        const before = loader.load( textProps( "A" ) );
        await waitForEnd( before );

        change();

        expect( loader.load( textProps( "A" ) ) ).not.toBe( before );
        await settle();
    } );


    test( "the loader of text pins keeps a finished text while the fonts stay the same", async () => {
        const loader = PinEntity.TextPinEntry.textIconLoader;
        const doCreate = jest.spyOn( loader, "doCreate" ).mockImplementation( () => new SucceedingItem() );
        try {
            const first = loader.load( textProps( "A" ) );
            await waitForEnd( first );

            expect( loader.load( textProps( "A" ) ) ).toBe( first );
            expect( doCreate ).toHaveBeenCalledTimes( 1 );
        }
        finally {
            doCreate.mockRestore();
        }
    } );


    test( "the loader of text pins makes a text again after it failed while the fonts stay the same", async () => {
        const loader = PinEntity.TextPinEntry.textIconLoader;
        const doCreate = jest.spyOn( loader, "doCreate" )
            .mockImplementationOnce( () => new ThrowingItem( new Error( "no canvas context" ) ) )
            .mockImplementation( () => new SucceedingItem() );
        try {
            const failed = loader.load( textProps( "F" ) );
            expect( ( await waitForEnd( failed ) ).status ).toBe( IconLoaderItem.Status.ABORTED );

            const retried = loader.load( textProps( "F" ) );
            expect( retried ).not.toBe( failed );
            expect( ( await waitForEnd( retried ) ).status ).toBe( IconLoaderItem.Status.LOADED );
            expect( doCreate ).toHaveBeenCalledTimes( 2 );
        }
        finally {
            doCreate.mockRestore();
        }
    } );


    test( "texts are shared when document.fonts is not available", async () => {
        delete document.fonts;
        const loader = new CountingTextLoader();

        for ( const text of [ "A", "B", "A" ] ) {
            await waitForEnd( loader.load( textProps( text ) ) );
        }

        expect( loader.created ).toEqual( [ "A", "B" ] );
    } );

} );
