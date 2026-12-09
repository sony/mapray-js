// ImageIconEntity が 1 エンティティ = 1 画像 1 点として、位置・画像・大きさ・原点を自身に持つことを検証する。
// 描画に使う値は、内部の entry (entity.entries[0]) の getter から読む。
import ImageIconEntity from "../dist/es/ImageIconEntity";
import { ImageIconLoader } from "../dist/es/IconLoader";
import GeoPoint from "../dist/es/GeoPoint";
import AltitudeMode from "../dist/es/AltitudeMode";
import Dom from "../dist/es/util/Dom";
import * as animation from "../dist/es/animation/animation";
import { newFakeScene } from "./helpers/scene_v2";
import { collectLogs } from "./helpers/logs";

// 描画は対象外。エンティティの生成時に作る WebGL material だけを差し替える。
jest.mock( "../dist/es/ImageIconMaterial", () => jest.fn().mockImplementation( () => ( {} ) ) );


const URL_A = "https://example.invalid/a.png";
const URL_B = "https://example.invalid/b.png";


function newPosition()
{
    return new GeoPoint( 139.7, 35.6, 12 );
}


function regionPoints( region )
{
    return Array.from( region._point_array.subarray( 0, 2 * region._num_points ) );
}


function positionArray( position )
{
    return [ position.longitude, position.latitude, position.altitude ];
}


// checkToCreateRegions() は呼ぶとフラグを false に戻す
function takeNeedToCreateRegions( entity )
{
    return entity.getPrimitiveProducer().checkToCreateRegions();
}


function isDirty( entity )
{
    return entity.getPrimitiveProducer()._dirty;
}


function clearDirty( entity )
{
    entity.getPrimitiveProducer()._dirty = false;
}


function bindConstant( block, id, type_name, value )
{
    const type    = animation.Type.find( type_name );
    const updater = new animation.Updater();
    const curve   = new animation.ConstantCurve( type );
    curve.setConstantValue( value );
    block.bind( id, updater, curve );
    updater.update( animation.Time.fromNumber( 0 ) );
}


/**
 * iconLoader.load() が返すアイコンの代わり。
 * 読み込み完了のコールバックを保持し、finish() で成功、fail() で失敗として呼び出す。
 * 終わった後の onEnd() は IconLoaderItem と同じくその場で呼び出す。
 */
function newFakeIcon( url )
{
    return {
        url,
        width:  64,
        height: 32,
        status: "loading",
        callbacks: [],
        onEnd( callback ) {
            if ( this.status === "loading" ) this.callbacks.push( callback );
            else callback( this );
        },
        finish() { this._end( "loaded" ); },
        fail() { this._end( "aborted" ); },
        _end( status ) {
            this.status = status;
            this.callbacks.forEach( callback => callback( this ) );
            this.callbacks = [];
        },
        isLoaded() { return this.status === "loaded"; },
    };
}


let load_spy;

beforeEach( () => {
    // ImageIconLoader と同じく、同じローダーの同じ URL には同じアイコンを返す
    const loader_icons = new Map();
    load_spy = jest.spyOn( ImageIconLoader.prototype, "load" ).mockImplementation( function( resource ) {
        if ( !loader_icons.has( this ) ) loader_icons.set( this, new Map() );
        const icons = loader_icons.get( this );
        if ( !icons.has( resource.url ) ) icons.set( resource.url, newFakeIcon( resource.url ) );
        return icons.get( resource.url );
    } );
} );

afterEach( () => {
    load_spy.mockRestore();
} );


function lastIcon()
{
    return load_spy.mock.results[load_spy.mock.results.length - 1].value;
}


describe( "ImageIconEntity without a position and an image", () => {

    test( "has no position, no image, no bounds, no entry and an empty region", () => {
        const entity = new ImageIconEntity( newFakeScene() );

        expect( entity.getPosition( new GeoPoint() ) ).toBeNull();
        expect( entity.image ).toBeNull();
        expect( entity.getBounds().is_empty ).toBe( true );
        expect( entity.entries ).toHaveLength( 0 );

        const regions = entity.getPrimitiveProducer().createRegions();
        expect( regions ).toHaveLength( 1 );
        expect( regions[0]._num_points ).toBe( 0 );
    } );


    test( "accepts setters before the position and the image are set", () => {
        const entity = new ImageIconEntity( newFakeScene() );

        expect( () => {
            entity.setSize( [ 10, 20 ] );
            entity.setOrigin( [ 0, 1 ] );
        } ).not.toThrow();

        expect( entity.entries ).toHaveLength( 0 );
    } );


    test( "an altitude_mode set before the position does not throw", () => {
        const entity = new ImageIconEntity( newFakeScene() );

        expect( () => { entity.setAltitudeMode( AltitudeMode.CLAMP ); } ).not.toThrow();
        expect( () => entity.setPosition( newPosition() ) ).not.toThrow();
    } );

} );


describe( "ImageIconEntity entry creation", () => {

    // Scene v2 では位置を先に設定し、画像は読み込み後に設定するので、この状態を必ず通る
    test( "a position without an image has a region and bounds but no entry", () => {
        const entity = new ImageIconEntity( newFakeScene() );

        entity.setPosition( newPosition() );

        expect( entity.entries ).toHaveLength( 0 );
        expect( takeNeedToCreateRegions( entity ) ).toBe( true );
        expect( regionPoints( entity.getPrimitiveProducer().createRegions()[0] ) ).toEqual( [ 139.7, 35.6 ] );
        const bounds = entity.getBounds();
        expect( bounds.is_empty ).toBe( false );
        expect( positionArray( bounds.getSouthWest() ).slice( 0, 2 ) ).toEqual( [ 139.7, 35.6 ] );
    } );


    test( "an image without a position has no entry", () => {
        const entity = new ImageIconEntity( newFakeScene() );

        entity.setImage( URL_A );

        expect( entity.entries ).toHaveLength( 0 );
        expect( entity.getBounds().is_empty ).toBe( true );
    } );


    test.each( [
        [ "position first", e => { e.setPosition( newPosition() ); e.setImage( URL_A ); } ],
        [ "image first",    e => { e.setImage( URL_A ); e.setPosition( newPosition() ); } ],
    ] )( "the entry is created once both are set (%s)", ( _name, setup ) => {
        const entity = new ImageIconEntity( newFakeScene() );

        setup( entity );

        expect( entity.entries ).toHaveLength( 1 );
        expect( positionArray( entity.entries[0].getPosition() ) ).toEqual( [ 139.7, 35.6, 12 ] );
        expect( entity.entries[0].icon ).toBe( lastIcon() );
        expect( isDirty( entity ) ).toBe( true );
    } );

} );


describe( "ImageIconEntity.setImage", () => {

    test( "image returns the given value", () => {
        const entity = new ImageIconEntity( newFakeScene() );

        entity.setImage( URL_A );

        expect( entity.image ).toBe( URL_A );
        expect( load_spy ).toHaveBeenCalledTimes( 1 );
        expect( load_spy.mock.calls[0][0].url ).toBe( URL_A );
    } );


    test( "the same value neither loads nor marks dirty", () => {
        const entity = new ImageIconEntity( newFakeScene() );
        entity.setPosition( newPosition() );
        entity.setImage( URL_A );
        clearDirty( entity );

        entity.setImage( URL_A );

        expect( load_spy ).toHaveBeenCalledTimes( 1 );
        expect( isDirty( entity ) ).toBe( false );
    } );


    test( "another value while the previous image is still loading loads the new image, marks dirty and keeps the entry", () => {
        const entity = new ImageIconEntity( newFakeScene() );
        entity.setPosition( newPosition() );
        entity.setImage( URL_A );
        const entry = entity.entries[0];
        clearDirty( entity );

        entity.setImage( URL_B );

        expect( load_spy ).toHaveBeenCalledTimes( 2 );
        expect( entity.image ).toBe( URL_B );
        expect( isDirty( entity ) ).toBe( true );
        expect( entity.entries ).toEqual( [ entry ] );
        expect( entry.icon.url ).toBe( URL_B );
    } );


    test( "the end of loading marks dirty", () => {
        const entity = new ImageIconEntity( newFakeScene() );
        entity.setPosition( newPosition() );
        entity.setImage( URL_A );
        clearDirty( entity );

        lastIcon().finish();

        expect( isDirty( entity ) ).toBe( true );
    } );


    test( "an earlier image that finishes loading later neither marks dirty nor replaces the latest image", () => {
        const entity = new ImageIconEntity( newFakeScene() );
        entity.setPosition( newPosition() );
        entity.setImage( URL_A );
        const icon_a = lastIcon();
        entity.setImage( URL_B );
        const icon_b = lastIcon();
        icon_b.finish();
        clearDirty( entity );

        icon_a.finish();

        expect( isDirty( entity ) ).toBe( false );
        expect( entity.entries[0].icon ).toBe( icon_b );
    } );


    test( "the transform option is passed to the resource of a URL", () => {
        const transform = jest.fn();
        const entity = new ImageIconEntity( newFakeScene(), { transform } );

        entity.setImage( URL_A );

        expect( load_spy.mock.calls[0][0]._transform ).toBe( transform );
    } );


    test( "entities with different transform options do not share the image of the same URL", () => {
        const transform_a = jest.fn();
        const transform_b = jest.fn();
        const entity_a = new ImageIconEntity( newFakeScene(), { transform: transform_a } );
        const entity_b = new ImageIconEntity( newFakeScene(), { transform: transform_b } );
        const entity_c = new ImageIconEntity( newFakeScene(), { transform: transform_a } );
        const entity_d = new ImageIconEntity( newFakeScene() );

        entity_a.setImage( URL_A );
        entity_b.setImage( URL_A );
        entity_c.setImage( URL_A );
        entity_d.setImage( URL_A );

        expect( entity_b.icon ).not.toBe( entity_a.icon );
        expect( entity_d.icon ).not.toBe( entity_a.icon );
        expect( entity_c.icon ).toBe( entity_a.icon );
        expect( load_spy.mock.contexts[3] ).toBe( ImageIconEntity.iconLoader );
    } );


    test( "an element is loaded through its data URL and returned as is", () => {
        const to_base64 = jest.spyOn( Dom, "toBase64String" ).mockReturnValue( "data:image/png;base64,AAAA" );
        try {
            const entity = new ImageIconEntity( newFakeScene() );
            const canvas = document.createElement( "canvas" );

            entity.setImage( canvas );

            expect( to_base64 ).toHaveBeenCalledWith( canvas );
            expect( load_spy.mock.calls[0][0].url ).toBe( "data:image/png;base64,AAAA" );
            expect( entity.image ).toBe( canvas );
        }
        finally {
            to_base64.mockRestore();
        }
    } );



    test( "an element whose pixels cannot be read throws and keeps the displayed image", () => {
        const entity = new ImageIconEntity( newFakeScene() );
        entity.setPosition( newPosition() );
        entity.setImage( URL_A );
        const icon_a = lastIcon();
        clearDirty( entity );
        const canvas = document.createElement( "canvas" );
        const to_base64 = jest.spyOn( Dom, "toBase64String" ).mockImplementation( () => {
            throw new DOMException( "The canvas has been tainted by cross-origin data.", "SecurityError" );
        } );
        try {
            expect( () => entity.setImage( canvas ) ).toThrow( "tainted" );
        }
        finally {
            to_base64.mockRestore();
        }

        expect( entity.image ).toBe( URL_A );
        expect( load_spy ).toHaveBeenCalledTimes( 1 );
        expect( entity.entries ).toHaveLength( 1 );
        expect( entity.icon ).toBe( icon_a );
        expect( isDirty( entity ) ).toBe( false );
    } );

} );


describe( "ImageIconEntity.setImage while an image is displayed", () => {

    const URL_C = "https://example.invalid/c.png";


    function newDisplayedIcon()
    {
        const entity = new ImageIconEntity( newFakeScene() );
        entity.setPosition( newPosition() );
        entity.setImage( URL_A );
        lastIcon().finish();
        clearDirty( entity );
        return entity;
    }


    test( "keeps drawing the previous image until the new image is loaded", () => {
        const entity = newDisplayedIcon();
        const icon_a = entity.entries[0].icon;

        entity.setImage( URL_B );
        const icon_b = lastIcon();

        expect( entity.image ).toBe( URL_B );
        expect( entity.entries[0].icon ).toBe( icon_a );
        expect( isDirty( entity ) ).toBe( false );

        icon_b.finish();

        expect( entity.entries[0].icon ).toBe( icon_b );
        expect( isDirty( entity ) ).toBe( true );
    } );


    test( "setPosition while a new image loads draws the previous image at the new position", () => {
        const entity = newDisplayedIcon();
        const entry = entity.entries[0];
        const icon_a = entry.icon;
        entity.setImage( URL_B );

        entity.setPosition( new GeoPoint( 140.0, 36.0, 50 ) );

        expect( isDirty( entity ) ).toBe( true );
        expect( entity.entries ).toEqual( [ entry ] );
        expect( positionArray( entry.getPosition() ) ).toEqual( [ 140.0, 36.0, 50 ] );
        expect( entry.icon ).toBe( icon_a );
        expect( entry.isLoaded() ).toBe( true );
    } );


    test( "an image that is already loaded is drawn at once", () => {
        const entity = newDisplayedIcon();
        entity.setImage( URL_B );
        const icon_b = lastIcon();
        icon_b.finish();
        clearDirty( entity );

        entity.setImage( URL_A );

        expect( entity.entries[0].icon.url ).toBe( URL_A );
        expect( isDirty( entity ) ).toBe( true );
    } );


    test( "a superseded image that finishes first is not drawn", () => {
        const entity = newDisplayedIcon();
        const icon_a = entity.entries[0].icon;
        entity.setImage( URL_B );
        const icon_b = lastIcon();
        entity.setImage( URL_C );
        const icon_c = lastIcon();

        icon_b.finish();

        expect( entity.entries[0].icon ).toBe( icon_a );
        expect( isDirty( entity ) ).toBe( false );

        icon_c.finish();

        expect( entity.image ).toBe( URL_C );
        expect( entity.entries[0].icon ).toBe( icon_c );
    } );


    test( "a superseded image that finishes last does not replace the image set last", () => {
        const entity = newDisplayedIcon();
        entity.setImage( URL_B );
        const icon_b = lastIcon();
        entity.setImage( URL_C );
        const icon_c = lastIcon();
        icon_c.finish();
        clearDirty( entity );

        icon_b.finish();

        expect( entity.image ).toBe( URL_C );
        expect( entity.entries[0].icon ).toBe( icon_c );
        expect( isDirty( entity ) ).toBe( false );
    } );


    test( "setting the displayed image again while another image loads keeps it", () => {
        const entity = newDisplayedIcon();
        const icon_a = entity.entries[0].icon;
        entity.setImage( URL_B );
        const icon_b = lastIcon();

        entity.setImage( URL_A );
        icon_b.finish();

        expect( entity.image ).toBe( URL_A );
        expect( entity.entries[0].icon ).toBe( icon_a );
    } );


    test( "a new image that fails to load replaces the previous image and is not drawn", () => {
        const entity = newDisplayedIcon();
        // 読み込めなかったことのログをコンソールに出さないため
        collectLogs( entity.scene.viewer );
        entity.setImage( URL_B );
        const icon_b = lastIcon();

        icon_b.fail();

        expect( entity.entries[0].icon ).toBe( icon_b );
        expect( entity.entries[0].isLoaded() ).toBe( false );
        expect( isDirty( entity ) ).toBe( true );
    } );

} );


describe( "ImageIconEntity image logs", () => {

    test( "a load failure is logged once", () => {
        const entity = new ImageIconEntity( newFakeScene() );
        const logs = collectLogs( entity.scene.viewer );
        entity.setPosition( newPosition() );
        entity.setImage( URL_A );

        lastIcon().fail();

        expect( logs ).toHaveLength( 1 );
    } );


    test( "the same image set again before it fails is logged once", () => {
        const entity = new ImageIconEntity( newFakeScene() );
        const logs = collectLogs( entity.scene.viewer );
        entity.setPosition( newPosition() );
        entity.setImage( URL_A );
        const icon_a = lastIcon();
        entity.setImage( URL_B );
        entity.setImage( URL_A );

        icon_a.fail();

        expect( logs ).toHaveLength( 1 );
    } );


    test( "the same image set again before it fails while another image is displayed is logged once", () => {
        const entity = new ImageIconEntity( newFakeScene() );
        const logs = collectLogs( entity.scene.viewer );
        entity.setPosition( newPosition() );
        entity.setImage( "https://example.invalid/c.png" );
        lastIcon().finish();
        entity.setImage( URL_A );
        const icon_a = lastIcon();
        entity.setImage( URL_B );
        entity.setImage( URL_A );

        icon_a.fail();

        expect( logs ).toHaveLength( 1 );
    } );


    test( "an image switched before it fails to load is not logged", () => {
        const entity = new ImageIconEntity( newFakeScene() );
        const logs = collectLogs( entity.scene.viewer );
        entity.setPosition( newPosition() );
        entity.setImage( URL_A );
        const icon_a = lastIcon();
        entity.setImage( URL_B );

        icon_a.fail();

        expect( logs ).toHaveLength( 0 );
    } );


    test( "a failed image set again after another image is logged again", () => {
        const entity = new ImageIconEntity( newFakeScene() );
        const logs = collectLogs( entity.scene.viewer );
        entity.setPosition( newPosition() );
        entity.setImage( URL_A );
        lastIcon().fail();
        entity.setImage( URL_B );
        lastIcon().fail();

        entity.setImage( URL_A );

        expect( logs ).toHaveLength( 3 );
    } );


    test( "the same URL set twice adds no log", () => {
        const entity = new ImageIconEntity( newFakeScene() );
        const logs = collectLogs( entity.scene.viewer );
        entity.setPosition( newPosition() );
        entity.setImage( URL_A );
        lastIcon().fail();
        entity.setImage( URL_B );
        lastIcon().finish();

        entity.setImage( URL_B );
        entity.setImage( URL_A );
        entity.setImage( URL_A );

        expect( logs ).toHaveLength( 2 );
    } );


    test.each( [
        [ "an image element that has not been loaded", () => document.createElement( "img" ) ],
        [ "a URL without a slash",                     () => "a.png" ],
        [ "an empty URL",                              () => "" ],
    ] )( "%s throws without a log", ( _name, make ) => {
        const entity = new ImageIconEntity( newFakeScene() );
        const logs = collectLogs( entity.scene.viewer );

        expect( () => entity.setImage( make() ) ).toThrow();

        expect( entity.image ).toBeNull();
        expect( load_spy ).not.toHaveBeenCalled();
        expect( logs ).toHaveLength( 0 );
    } );


    test( "a load that fails after a value that throws is still logged", () => {
        const entity = new ImageIconEntity( newFakeScene() );
        const logs = collectLogs( entity.scene.viewer );
        entity.setPosition( newPosition() );
        entity.setImage( URL_A );
        const icon_a = lastIcon();
        expect( () => entity.setImage( "a.png" ) ).toThrow();

        icon_a.fail();

        expect( logs ).toHaveLength( 1 );
    } );

} );


describe( "ImageIconEntity._setImageResource", () => {

    /** 渡された Resource ごとに newFakeIcon を返すローダー。読み込み中の同じ Resource には同じアイコンを返す */
    function newLoader()
    {
        const icons = new Map();
        return {
            load: jest.fn( resource => {
                if ( !icons.has( resource ) || icons.get( resource ).status !== "loading" ) icons.set( resource, newFakeIcon( resource.url ) );
                return icons.get( resource );
            } ),
        };
    }


    function newResource( url )
    {
        return { url };
    }


    function newDisplayed( loader )
    {
        const entity = new ImageIconEntity( newFakeScene() );
        entity.setPosition( newPosition() );
        const icon = entity._setImageResource( URL_A, newResource( URL_A ), loader );
        icon.finish();
        clearDirty( entity );
        return { entity, icon };
    }


    test( "passes the resource to the given loader without making a data URL or using the page-wide loader", () => {
        const encode = jest.spyOn( Dom, "toBase64String" );
        try {
            const loader = newLoader();
            const resource = newResource( URL_A );
            const entity = new ImageIconEntity( newFakeScene() );
            entity.setPosition( newPosition() );

            const icon = entity._setImageResource( URL_A, resource, loader );

            expect( loader.load ).toHaveBeenCalledTimes( 1 );
            expect( loader.load.mock.calls[0][0] ).toBe( resource );
            expect( icon ).toBe( loader.load.mock.results[0].value );
            expect( entity.image ).toBe( URL_A );
            expect( entity.entries ).toHaveLength( 1 );
            expect( entity.entries[0].icon ).toBe( icon );
            expect( encode ).not.toHaveBeenCalled();
            expect( load_spy ).not.toHaveBeenCalled();
        } finally { encode.mockRestore(); }
    } );


    test( "the same image neither loads again nor marks dirty, and returns the icon of the image", () => {
        const loader = newLoader();
        const { entity } = newDisplayed( loader );
        const pending = entity._setImageResource( URL_B, newResource( URL_B ), loader );
        clearDirty( entity );

        expect( entity._setImageResource( URL_B, newResource( URL_B ), loader ) ).toBe( pending );
        expect( loader.load ).toHaveBeenCalledTimes( 2 );
        expect( isDirty( entity ) ).toBe( false );

        pending.finish();
        expect( entity._setImageResource( URL_B, newResource( URL_B ), loader ) ).toBe( pending );
        expect( loader.load ).toHaveBeenCalledTimes( 2 );
    } );


    test( "keeps drawing the previous image until the new image is loaded", () => {
        const loader = newLoader();
        const { entity, icon: icon_a } = newDisplayed( loader );

        const icon_b = entity._setImageResource( URL_B, newResource( URL_B ), loader );

        expect( entity.image ).toBe( URL_B );
        expect( entity.entries[0].icon ).toBe( icon_a );

        icon_b.finish();

        expect( entity.entries[0].icon ).toBe( icon_b );
        expect( isDirty( entity ) ).toBe( true );
    } );


    test( "only the image set last is drawn whichever load finishes first", () => {
        const loader = newLoader();
        const { entity, icon: icon_a } = newDisplayed( loader );
        const icon_b = entity._setImageResource( URL_B, newResource( URL_B ), loader );
        const icon_c = entity._setImageResource( "https://example.invalid/c.png", newResource( "https://example.invalid/c.png" ), loader );

        icon_b.finish();
        expect( entity.entries[0].icon ).toBe( icon_a );

        icon_c.finish();
        expect( entity.entries[0].icon ).toBe( icon_c );
    } );


    test( "an error instead of a resource shows nothing without loading and returns a failed icon with the error", () => {
        const loader = newLoader();
        const { entity } = newDisplayed( loader );
        // 読み込めなかったことのログをコンソールに出さないため
        collectLogs( entity.scene.viewer );
        const error = new Error( "Cannot resolve url" );

        const icon = entity._setImageResource( "./rejected.png", error, loader );

        expect( loader.load ).toHaveBeenCalledTimes( 1 );
        expect( icon.status ).toBe( "aborted" );
        expect( icon.error ).toBe( error );
        expect( entity.image ).toBe( "./rejected.png" );
        expect( entity.entries ).toHaveLength( 1 );
        expect( entity.entries[0].icon ).toBe( icon );
        expect( entity.entries[0].isLoaded() ).toBe( false );
    } );


    test( "images that fail to load are logged at each switch", () => {
        const loader = newLoader();
        const entity = new ImageIconEntity( newFakeScene() );
        const logs = collectLogs( entity.scene.viewer );
        entity.setPosition( newPosition() );

        entity._setImageResource( URL_A, newResource( URL_A ), loader ).fail();
        entity._setImageResource( URL_B, newResource( URL_B ), loader ).fail();
        entity._setImageResource( URL_A, newResource( URL_A ), loader ).fail();

        expect( logs ).toHaveLength( 3 );
    } );


    test( "errors instead of a resource are logged at each switch", () => {
        const loader = newLoader();
        const entity = new ImageIconEntity( newFakeScene() );
        const logs = collectLogs( entity.scene.viewer );
        entity.setPosition( newPosition() );

        entity._setImageResource( "./a.png", new Error( "Cannot resolve url" ), loader );
        entity._setImageResource( "./b.png", new Error( "Cannot resolve url" ), loader );
        entity._setImageResource( "./a.png", new Error( "Cannot resolve url" ), loader );

        expect( logs ).toHaveLength( 3 );
    } );


    test( "the same failed image set again adds no log", () => {
        const loader = newLoader();
        const entity = new ImageIconEntity( newFakeScene() );
        const logs = collectLogs( entity.scene.viewer );
        entity.setPosition( newPosition() );
        entity._setImageResource( URL_A, newResource( URL_A ), loader ).fail();

        entity._setImageResource( URL_A, newResource( URL_A ), loader );

        expect( logs ).toHaveLength( 1 );
    } );


    test( "the same image set again with the same loader before it fails is logged once", () => {
        const loader = newLoader();
        const entity = new ImageIconEntity( newFakeScene() );
        const logs = collectLogs( entity.scene.viewer );
        entity.setPosition( newPosition() );
        const icon_b = entity._setImageResource( URL_B, newResource( URL_B ), loader );
        entity._setImageResource( URL_B, newResource( URL_B ), loader );

        icon_b.fail();

        expect( logs ).toHaveLength( 1 );
    } );


    test( "an image set again while it is still loading is logged once when it fails", () => {
        const loader = newLoader();
        const { entity } = newDisplayed( loader );
        const logs = collectLogs( entity.scene.viewer );
        const resource_b = newResource( URL_B );
        const icon_b = entity._setImageResource( URL_B, resource_b, loader );
        entity._setImageResource( "https://example.invalid/c.png", newResource( "https://example.invalid/c.png" ), loader );
        entity._setImageResource( URL_B, resource_b, loader );

        icon_b.fail();

        expect( logs ).toHaveLength( 1 );
    } );


    test( "setImage with the image set by _setImageResource neither loads nor logs", async () => {
        const loader = newLoader();
        const entity = new ImageIconEntity( newFakeScene() );
        const logs = collectLogs( entity.scene.viewer );
        entity.setPosition( newPosition() );
        const icon = entity._setImageResource( "icon.png", newResource( "https://example.invalid/icon.png" ), loader );
        icon.finish();

        entity.setImage( entity.image );
        await Promise.resolve();

        expect( load_spy ).not.toHaveBeenCalled();
        expect( logs ).toHaveLength( 0 );
        expect( entity.entries[0].icon ).toBe( icon );
    } );


    test( "setImage after _setImageResource replaces the image", () => {
        const loader = newLoader();
        const { entity } = newDisplayed( loader );

        entity.setImage( URL_B );
        lastIcon().finish();

        expect( entity.image ).toBe( URL_B );
        expect( entity.entries[0].icon.url ).toBe( URL_B );
    } );


    test( "the same image set again after its load was discarded by a cancel is loaded again", () => {
        const loader = newLoader();
        const entity = new ImageIconEntity( newFakeScene() );
        entity.setPosition( newPosition() );
        entity._setImageResource( URL_A, newResource( URL_A ), loader, new ImageIconEntity.ImageUsage( () => true, () => false ) ).finish();

        const icon = entity._setImageResource( URL_A, newResource( URL_A ), loader );
        icon.finish();

        expect( loader.load ).toHaveBeenCalledTimes( 2 );
        expect( entity.entries[0].icon ).toBe( icon );
    } );


    test( "the same image set again after its pending load was discarded by a cancel is loaded again", () => {
        const loader = newLoader();
        const { entity } = newDisplayed( loader );
        entity._setImageResource( URL_B, newResource( URL_B ), loader, new ImageIconEntity.ImageUsage( () => true, () => false ) ).finish();

        const icon = entity._setImageResource( URL_B, newResource( URL_B ), loader );
        icon.finish();

        expect( loader.load ).toHaveBeenCalledTimes( 3 );
        expect( entity.entries[0].icon ).toBe( icon );
    } );


    test( "the same image set again after reloading a discarded image is not loaded again", () => {
        const loader = newLoader();
        const entity = new ImageIconEntity( newFakeScene() );
        entity.setPosition( newPosition() );
        entity._setImageResource( URL_A, newResource( URL_A ), loader, new ImageIconEntity.ImageUsage( () => true, () => false ) ).finish();
        const icon = entity._setImageResource( URL_A, newResource( URL_A ), loader );
        icon.finish();

        expect( entity._setImageResource( URL_A, newResource( URL_A ), loader ) ).toBe( icon );
        expect( loader.load ).toHaveBeenCalledTimes( 2 );
    } );


    test( "setImage with the image whose load was discarded by a cancel loads it again", () => {
        const loader = newLoader();
        const entity = new ImageIconEntity( newFakeScene() );
        entity.setPosition( newPosition() );
        entity._setImageResource( URL_A, newResource( URL_A ), loader, new ImageIconEntity.ImageUsage( () => true, () => false ) ).finish();

        entity.setImage( URL_A );
        lastIcon().finish();

        expect( load_spy ).toHaveBeenCalledTimes( 1 );
        expect( entity.entries[0].icon ).toBe( lastIcon() );
    } );


    test( "setImage with the same image after reloading a discarded image does not load again", () => {
        const loader = newLoader();
        const entity = new ImageIconEntity( newFakeScene() );
        entity.setPosition( newPosition() );
        entity._setImageResource( URL_A, newResource( URL_A ), loader, new ImageIconEntity.ImageUsage( () => true, () => false ) ).finish();
        entity.setImage( URL_A );
        lastIcon().finish();

        entity.setImage( URL_A );

        expect( load_spy ).toHaveBeenCalledTimes( 1 );
    } );


    // 同じローダーで読み込み中の画像は同じアイコンを返すので、1 つのアイコンに古い設定と新しい設定のコールバックが並ぶ
    describe( "the same loading image set again after another image", () => {

        const canceled = () => new ImageIconEntity.ImageUsage( () => true, () => false );


        test( "is shown when it loads even if its earlier set was canceled", () => {
            const loader = newLoader();
            const entity = new ImageIconEntity( newFakeScene() );
            entity.setPosition( newPosition() );
            const resource_a = newResource( URL_A );
            entity._setImageResource( URL_A, resource_a, loader, canceled() );
            entity._setImageResource( URL_B, newResource( URL_B ), loader );
            const icon_a = entity._setImageResource( URL_A, resource_a, loader );

            icon_a.finish();

            expect( entity.entries[0].icon ).toBe( icon_a );
        } );


        test( "replaces the shown image when it loads even if its earlier set was canceled", () => {
            const loader = newLoader();
            const { entity } = newDisplayed( loader );
            const resource_b = newResource( URL_B );
            entity._setImageResource( URL_B, resource_b, loader, canceled() );
            entity._setImageResource( "https://example.invalid/c.png", newResource( "https://example.invalid/c.png" ), loader );
            const icon_b = entity._setImageResource( URL_B, resource_b, loader );

            icon_b.finish();

            expect( entity.entries[0].icon ).toBe( icon_b );
        } );


        test( "with a usage that is not canceled is shown when it loads even if its earlier set was canceled", () => {
            const loader = newLoader();
            const entity = new ImageIconEntity( newFakeScene() );
            entity.setPosition( newPosition() );
            const resource_a = newResource( URL_A );
            entity._setImageResource( URL_A, resource_a, loader, canceled() );
            entity._setImageResource( URL_B, newResource( URL_B ), loader );
            const icon_a = entity._setImageResource( URL_A, resource_a, loader, new ImageIconEntity.ImageUsage( () => false, () => false ) );

            icon_a.finish();

            expect( entity.entries[0].icon ).toBe( icon_a );
        } );


        test( "by setImage is shown when it loads even if its earlier set through the page-wide loader was canceled", () => {
            const entity = new ImageIconEntity( newFakeScene() );
            entity.setPosition( newPosition() );
            entity._setImageResource( URL_A, newResource( URL_A ), ImageIconEntity.iconLoader, canceled() );
            entity.setImage( URL_B );
            entity.setImage( URL_A );
            const icon_a = lastIcon();

            icon_a.finish();

            expect( entity.entries[0].icon ).toBe( icon_a );
        } );


        test( "is not shown when its last set is canceled even if an earlier set was not", () => {
            const loader = newLoader();
            const { entity, icon: shown } = newDisplayed( loader );
            const resource_b = newResource( URL_B );
            entity._setImageResource( URL_B, resource_b, loader );
            entity._setImageResource( "https://example.invalid/c.png", newResource( "https://example.invalid/c.png" ), loader );
            const icon_b = entity._setImageResource( URL_B, resource_b, loader, canceled() );

            icon_b.finish();

            expect( entity.entries[0].icon ).toBe( shown );
        } );

    } );

} );


describe( "ImageIconEntity.ImageUsage", () => {

    test( "isCanceled keeps returning true without asking again once the check returns true", () => {
        const check = jest.fn().mockReturnValueOnce( true ).mockReturnValue( false );
        const usage = new ImageIconEntity.ImageUsage( check, () => false );

        expect( usage.isCanceled() ).toBe( true );
        expect( usage.isCanceled() ).toBe( true );
        expect( check ).toHaveBeenCalledTimes( 1 );
    } );

} );


describe( "ImageIconEntity.setPosition", () => {

    function newIcon()
    {
        const entity = new ImageIconEntity( newFakeScene() );
        entity.setImage( URL_A );
        return entity;
    }


    test( "first call requests regions containing the point", () => {
        const entity = newIcon();
        takeNeedToCreateRegions( entity );

        entity.setPosition( newPosition() );

        expect( takeNeedToCreateRegions( entity ) ).toBe( true );
        expect( isDirty( entity ) ).toBe( true );
        expect( regionPoints( entity.getPrimitiveProducer().createRegions()[0] ) ).toEqual( [ 139.7, 35.6 ] );
    } );


    // 2 回目以降の setPosition で領域を作り直さないのは既知の不具合で、ここでは今の挙動を固定する
    test( "second call with another value marks dirty without requesting regions", () => {
        const entity = newIcon();
        entity.setPosition( newPosition() );
        const entry = entity.entries[0];
        takeNeedToCreateRegions( entity );
        clearDirty( entity );

        entity.setPosition( new GeoPoint( 140.0, 36.0, 50 ) );

        expect( takeNeedToCreateRegions( entity ) ).toBe( false );
        expect( isDirty( entity ) ).toBe( true );
        expect( entity.entries ).toEqual( [ entry ] );
        expect( positionArray( entry.getPosition() ) ).toEqual( [ 140.0, 36.0, 50 ] );
    } );


    test( "an altitude-only change reaches the entry", () => {
        const entity = newIcon();
        entity.setPosition( newPosition() );
        clearDirty( entity );

        entity.setPosition( new GeoPoint( 139.7, 35.6, 99 ) );

        expect( isDirty( entity ) ).toBe( true );
        expect( positionArray( entity.entries[0].getPosition() ) ).toEqual( [ 139.7, 35.6, 99 ] );
    } );


    test( "the same value does nothing", () => {
        const entity = newIcon();
        entity.setPosition( newPosition() );
        takeNeedToCreateRegions( entity );
        clearDirty( entity );

        entity.setPosition( newPosition() );

        expect( isDirty( entity ) ).toBe( false );
        expect( takeNeedToCreateRegions( entity ) ).toBe( false );
    } );


    test( "copies the argument", () => {
        const entity = newIcon();
        const position = newPosition();

        entity.setPosition( position );
        position.longitude = 0;
        position.altitude  = 0;

        expect( positionArray( entity.getPosition( new GeoPoint() ) ) ).toEqual( [ 139.7, 35.6, 12 ] );
        expect( positionArray( entity.entries[0].getPosition() ) ).toEqual( [ 139.7, 35.6, 12 ] );
    } );

} );


describe( "ImageIconEntity size and origin", () => {

    function newIcon()
    {
        const entity = new ImageIconEntity( newFakeScene() );
        entity.setImage( URL_A );
        entity.setPosition( newPosition() );
        return entity;
    }


    test( "without setters the entry uses the image size and the default origin", () => {
        const entry = newIcon().entries[0];

        expect( Array.from( entry.getSize() ) ).toEqual( [ 64, 32 ] );
        expect( Array.from( entry.getOrigin() ) ).toEqual( Array.from( ImageIconEntity.DEFAULT_ORIGIN ) );
    } );


    test.each( [
        [ "setSize",   "getSize",   [ 10, 20 ] ],
        [ "setOrigin", "getOrigin", [ 0, 1 ] ],
    ] )( "%s marks dirty", ( setter, getter, value ) => {
        const entity = newIcon();
        clearDirty( entity );

        entity[setter]( value );

        expect( isDirty( entity ) ).toBe( true );
    } );


    test.each( [
        [ "setSize",   "getSize",   [ 10, 20 ] ],
        [ "setOrigin", "getOrigin", [ 0, 1 ] ],
    ] )( "%s reaches the entry", ( setter, getter, value ) => {
        const entity = newIcon();

        entity[setter]( value );

        expect( Array.from( entity.entries[0][getter]() ) ).toEqual( value );
    } );

} );


describe( "ImageIconEntity altitude_mode", () => {

    test.each( [
        [ "CLAMP",    "ABSOLUTE" ],
        [ "RELATIVE", "ABSOLUTE" ],
        [ "CLAMP",    "RELATIVE" ],
        [ "RELATIVE", "CLAMP" ],
        [ "ABSOLUTE", "CLAMP" ],
        [ "ABSOLUTE", "RELATIVE" ],
    ] )( "changing %s to %s after drawing marks dirty", ( from, to ) => {
        const entity = new ImageIconEntity( newFakeScene() );
        entity.setImage( URL_A );
        entity.setPosition( newPosition() );
        entity.setAltitudeMode( AltitudeMode[from] );
        clearDirty( entity );

        entity.setAltitudeMode( AltitudeMode[to] );

        expect( isDirty( entity ) ).toBe( true );
    } );


    test( "setting the same mode does not mark dirty", () => {
        const entity = new ImageIconEntity( newFakeScene() );
        entity.setImage( URL_A );
        entity.setPosition( newPosition() );
        entity.setAltitudeMode( AltitudeMode.CLAMP );
        clearDirty( entity );

        entity.setAltitudeMode( AltitudeMode.CLAMP );

        expect( isDirty( entity ) ).toBe( false );
    } );

} );


describe( "ImageIconEntity json", () => {

    test( "a single entry is drawn with the entry size and origin over the top-level values", () => {
        const json = {
            entries: [
                { image_src: URL_A, position: [ 139.7, 35.6, 10 ], size: [ 150, 100 ], origin: [ 0, 1 ], id: "x" },
            ],
            size:   [ 30, 30 ],
            origin: [ 0.5, 0.5 ],
        };
        const entity = new ImageIconEntity( newFakeScene(), { json } );

        expect( entity.image ).toBe( URL_A );
        expect( positionArray( entity.getPosition( new GeoPoint() ) ) ).toEqual( [ 139.7, 35.6, 10 ] );
        expect( entity.entries ).toHaveLength( 1 );
        expect( Array.from( entity.entries[0].getSize() ) ).toEqual( [ 150, 100 ] );
        expect( Array.from( entity.entries[0].getOrigin() ) ).toEqual( [ 0, 1 ] );
        expect( takeNeedToCreateRegions( entity ) ).toBe( true );
        expect( regionPoints( entity.getPrimitiveProducer().createRegions()[0] ) ).toEqual( [ 139.7, 35.6 ] );
    } );


    test( "the top-level size and origin are used when the entry has none", () => {
        const json = {
            entries: [ { image_src: URL_A, position: [ 139.7, 35.6, 10 ] } ],
            size:   [ 30, 40 ],
            origin: [ 0.25, 0.75 ],
        };
        const entity = new ImageIconEntity( newFakeScene(), { json } );

        expect( Array.from( entity.entries[0].getSize() ) ).toEqual( [ 30, 40 ] );
        expect( Array.from( entity.entries[0].getOrigin() ) ).toEqual( [ 0.25, 0.75 ] );
    } );


    test( "json does not call setSize and setOrigin overridden by a derived class", () => {
        class DerivedIcon extends ImageIconEntity {
            #calls = [];
            setSize( size ) { this.#calls.push( "size" ); super.setSize( size ); }
            setOrigin( origin ) { this.#calls.push( "origin" ); super.setOrigin( origin ); }
        }
        const json = {
            entries: [ { image_src: URL_A, position: [ 139.7, 35.6, 10 ], size: [ 150, 100 ], origin: [ 0, 1 ] } ],
            size:   [ 30, 40 ],
            origin: [ 0.25, 0.75 ],
        };

        const entity = new DerivedIcon( newFakeScene(), { json } );

        expect( Array.from( entity.entries[0].getSize() ) ).toEqual( [ 150, 100 ] );
        expect( Array.from( entity.entries[0].getOrigin() ) ).toEqual( [ 0, 1 ] );
    } );


    test( "only the last of several entries is used", () => {
        const json = {
            entries: [
                { image_src: URL_A, position: [ 139.7, 35.6, 10 ], size: [ 150, 100 ] },
                { image_src: URL_B, position: [ 139.9, 35.8, 30 ] },
            ],
        };
        const entity = new ImageIconEntity( newFakeScene(), { json } );

        expect( entity.entries ).toHaveLength( 1 );
        expect( entity.image ).toBe( URL_B );
        expect( positionArray( entity.getPosition( new GeoPoint() ) ) ).toEqual( [ 139.9, 35.8, 30 ] );
        expect( Array.from( entity.entries[0].getSize() ) ).toEqual( [ 64, 32 ] );
        expect( load_spy ).toHaveBeenCalledTimes( 1 );
    } );


    test.each( [
        [ "null",   null ],
        [ "a number", 5 ],
    ] )( "a last entry that is %s is ignored with one warning", ( _name, entry ) => {
        const scene = newFakeScene();
        const logs = collectLogs( scene.viewer );
        const entity = new ImageIconEntity( scene, { json: { entries: [ { image_src: URL_A, position: [ 139.7, 35.6, 10 ] }, entry ], size: [ 30, 40 ] } } );

        expect( entity.image ).toBeNull();
        expect( entity.getPosition( new GeoPoint() ) ).toBeNull();
        expect( Array.from( entity.parent_props.size ) ).toEqual( [ 30, 40 ] );
        expect( logs.map( item => [ item.level, item.code, item.source, item.feature ] ) ).toEqual( [ [ "warning", "invalid_value", "entity", "entries" ] ] );
        expect( logs[0].target ).toBe( entity );
    } );


    test( "an empty entries array leaves the position and the image unset", () => {
        const entity = new ImageIconEntity( newFakeScene(), { json: { entries: [], size: [ 30, 40 ] } } );

        expect( entity.entries ).toHaveLength( 0 );
        expect( entity.getPosition( new GeoPoint() ) ).toBeNull();
        expect( entity.image ).toBeNull();
        expect( Array.from( entity.parent_props.size ) ).toEqual( [ 30, 40 ] );
    } );


    test.each( [ Float64Array, Float32Array ] )( "an entry position given as a %p is used", Typed => {
        const json = { entries: [ { image_src: URL_A, position: Typed.from( [ 139.5, 35.5, 10 ] ) } ] };
        const entity = new ImageIconEntity( newFakeScene(), { json } );

        expect( positionArray( entity.getPosition( new GeoPoint() ) ) ).toEqual( Array.from( Typed.from( [ 139.5, 35.5, 10 ] ) ) );
        expect( entity.entries ).toHaveLength( 1 );
    } );


    test.each( [
        [ "without a position",         {},                      "position undefined of the entry is not an array; the entity is not drawn" ],
        [ "with an undefined position", { position: undefined }, "position undefined of the entry is not an array; the entity is not drawn" ],
        [ "with a null position",       { position: null },      "position null in json is not an array; it is ignored" ],
    ] )( "an entry %s loads with one warning and leaves the position unset", ( _name, position, message ) => {
        const json = { entries: [ { image_src: URL_A, size: [ 30, 40 ], origin: [ 0, 1 ], ...position } ] };
        const scene = newFakeScene();
        const logs = collectLogs( scene.viewer );
        let entity;

        expect( () => { entity = new ImageIconEntity( scene, { json } ); } ).not.toThrow();

        expect( entity.getPosition( new GeoPoint() ) ).toBeNull();
        expect( entity.image ).toBe( URL_A );
        expect( Array.from( entity.parent_props.size ) ).toEqual( [ 30, 40 ] );
        expect( Array.from( entity.parent_props.origin ) ).toEqual( [ 0, 1 ] );
        expect( logs.map( item => [ item.level, item.code, item.source, item.feature ] ) ).toEqual( [ [ "warning", "invalid_value", "entity", "position" ] ] );
        expect( logs[0].target ).toBe( entity );
        expect( logs[0].message ).toBe( message );
    } );


    test( "a missing position of an entry before the last one is ignored", () => {
        const scene = newFakeScene();
        const logs = collectLogs( scene.viewer );
        const entity = new ImageIconEntity( scene, { json: { entries: [ { image_src: URL_A }, { image_src: URL_B, position: [ 139.7, 35.6, 10 ] } ] } } );

        expect( entity.getPosition( new GeoPoint() ) ).not.toBeNull();
        expect( logs ).toEqual( [] );
    } );


    test( "a missing position of the last entry, which is the one used, logs a warning", () => {
        const scene = newFakeScene();
        const logs = collectLogs( scene.viewer );
        const entity = new ImageIconEntity( scene, { json: { entries: [ { image_src: URL_A, position: [ 139.7, 35.6, 10 ] }, { image_src: URL_B } ] } } );

        expect( entity.getPosition( new GeoPoint() ) ).toBeNull();
        expect( logs.map( item => [ item.level, item.code, item.source, item.feature ] ) ).toEqual( [ [ "warning", "invalid_value", "entity", "position" ] ] );
        expect( logs[0].target ).toBe( entity );
    } );


    test.each( [
        [ "without image_src",              {} ],
        [ "with an image_src without a slash", { image_src: "a.png" } ],
        [ "with an empty image_src",         { image_src: "" } ],
    ] )( "an entry %s logs a warning and leaves the image unset", ( _name, image ) => {
        const scene = newFakeScene();
        const logs = collectLogs( scene.viewer );
        const entity = new ImageIconEntity( scene, { json: { entries: [ { ...image, position: [ 139.7, 35.6, 10 ] } ] } } );

        expect( entity.image ).toBeNull();
        expect( load_spy ).not.toHaveBeenCalled();
        expect( logs ).toHaveLength( 1 );
        expect( logs[0].level ).toBe( "warning" );
        expect( logs[0].feature ).toBe( "image_src" );
        expect( logs[0].target ).toBe( entity );
    } );


    test( "an empty image_src logs an invalid_value warning without a url", () => {
        const scene = newFakeScene();
        const logs = collectLogs( scene.viewer );
        const entity = new ImageIconEntity( scene, { json: { entries: [ { image_src: "", position: [ 139.7, 35.6, 10 ] } ] } } );

        expect( logs.map( item => [ item.level, item.code, item.source, item.feature ] ) ).toEqual( [ [ "warning", "invalid_value", "entity", "image_src" ] ] );
        expect( logs[0].target ).toBe( entity );
        expect( logs[0].url ).toBeUndefined();
        expect( positionArray( entity.getPosition( new GeoPoint() ) ) ).toEqual( [ 139.7, 35.6, 10 ] );
    } );


    test.each( [
        [ "the top-level size",   { size: null },   {},                 "size" ],
        [ "the top-level origin", { origin: null }, {},                 "origin" ],
        [ "the entry size",       {},               { size: null },     "size" ],
        [ "the entry origin",     {},               { origin: null },   "origin" ],
        [ "the entry position",   {},               { position: null }, "position" ],
        [ "the entry image_src",  {},               { image_src: null }, "image_src" ],
        [ "the entry transform",  {},               { transform: null }, "transform" ],
    ] )( "a null value of %s is ignored with a warning", ( _name, top, entry, feature ) => {
        const scene = newFakeScene();
        const logs = collectLogs( scene.viewer );
        const json = { ...top, entries: [ { image_src: URL_A, position: [ 139.7, 35.6, 10 ], ...entry } ] };
        const entity = new ImageIconEntity( scene, { json } );

        expect( logs.map( item => [ item.level, item.code, item.source, item.feature ] ) ).toEqual( [ [ "warning", "invalid_value", "entity", feature ] ] );
        expect( logs[0].target ).toBe( entity );
        expect( logs[0].message ).toContain( feature + " null in json" );
    } );


    test( "a null entry size keeps the top-level size", () => {
        const scene = newFakeScene();
        collectLogs( scene.viewer );
        const json = { size: [ 30, 40 ], entries: [ { image_src: URL_A, position: [ 139.7, 35.6, 10 ], size: null } ] };
        const entity = new ImageIconEntity( scene, { json } );

        expect( Array.from( entity.entries[0].getSize() ) ).toEqual( [ 30, 40 ] );
    } );


    test( "the entry transform is used when the option has none", () => {
        const transform = jest.fn();
        const json = { entries: [ { image_src: URL_A, position: [ 139.7, 35.6, 10 ], transform } ] };

        new ImageIconEntity( newFakeScene(), { json } );

        expect( load_spy.mock.calls[0][0]._transform ).toBe( transform );
    } );


    test( "the option transform takes precedence over the entry transform", () => {
        const option_transform = jest.fn();
        const json = { entries: [ { image_src: URL_A, position: [ 139.7, 35.6, 10 ], transform: jest.fn() } ] };

        new ImageIconEntity( newFakeScene(), { json, transform: option_transform } );

        expect( load_spy.mock.calls[0][0]._transform ).toBe( option_transform );
    } );

} );


describe( "ImageIconEntity animation", () => {

    test( "supports position, size and image", () => {
        const entity = new ImageIconEntity( newFakeScene() );

        expect( entity.animation.enumSupportedParameters().map( p => p.id ) ).toEqual( [ "position", "size", "image" ] );
    } );


    test( "position bound on the entity updates the entity position", () => {
        const entity = new ImageIconEntity( newFakeScene() );
        entity.setImage( URL_A );

        bindConstant( entity.animation, "position", "vector3", [ 139.1, 35.2, 3 ] );

        expect( positionArray( entity.getPosition( new GeoPoint() ) ) ).toEqual( [ 139.1, 35.2, 3 ] );
        expect( entity.entries ).toHaveLength( 1 );
    } );


    test( "image bound on the entity sets the image", () => {
        const entity = new ImageIconEntity( newFakeScene() );

        bindConstant( entity.animation, "image", "string", URL_B );

        expect( entity.image ).toBe( URL_B );
        expect( load_spy.mock.calls[0][0].url ).toBe( URL_B );
    } );


    test( "size bound as a number sets both sizes", () => {
        const entity = new ImageIconEntity( newFakeScene() );

        bindConstant( entity.animation, "size", "number", 24 );

        expect( Array.from( entity.parent_props.size ) ).toEqual( [ 24, 24 ] );
    } );


    test( "recursive unbinding does not throw", () => {
        const entity = new ImageIconEntity( newFakeScene() );
        bindConstant( entity.animation, "position", "vector3", [ 139.1, 35.2, 3 ] );
        bindConstant( entity.animation, "image", "string", URL_A );

        expect( () => entity.animation.unbindAllRecursively() ).not.toThrow();
        expect( entity.animation.isBound( "position" ) ).toBe( false );
        expect( entity.animation.isBound( "image" ) ).toBe( false );
    } );

} );


describe( "ImageIconEntity removed API", () => {

    test.each( [ "addImageIcon", "num_entries", "getEntry", "getEntryById", "removeEntry" ] )( "%s is undefined", name => {
        expect( new ImageIconEntity( newFakeScene() )[name] ).toBeUndefined();
    } );

} );
