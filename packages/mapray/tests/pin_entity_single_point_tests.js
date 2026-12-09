// PinEntity・TextPinEntity・MakiPinEntity が 1 エンティティ = 1 ピン 1 点として、位置・内容・スタイルを自身に持つことを検証する。
// 描画に使う値は、内部の entry (entity.entries[0]) の getter から読む。
import PinEntity from "../dist/es/PinEntity";
import TextPinEntity from "../dist/es/TextPinEntity";
import MakiPinEntity from "../dist/es/MakiPinEntity";
import GeoPoint from "../dist/es/GeoPoint";
import AltitudeMode from "../dist/es/AltitudeMode";
import * as animation from "../dist/es/animation/animation";
import { newFakeScene } from "./helpers/scene_v2";
import { collectLogs } from "./helpers/logs";

// 描画は対象外。エンティティの生成時に作る WebGL material だけを差し替える。
jest.mock( "../dist/es/PinMaterial", () => jest.fn().mockImplementation( () => ( {} ) ) );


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
 * ローダーの load() が返すアイコンの代わり。
 * 読み込み完了のコールバックを保持し、finish() で成功、fail() で失敗として呼び出す。
 * 終わった後の onEnd() は IconLoaderItem と同じくその場で呼び出す。
 */
function newFakeIcon( key )
{
    return {
        key,
        width:  16,
        height: 16,
        is_scalable: false,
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


let text_load;
let maki_load;
let error_spy;

beforeEach( () => {
    text_load = jest.spyOn( PinEntity.TextPinEntry.textIconLoader, "load" ).mockImplementation( prop => newFakeIcon( prop ) );
    // makiIconLoader と同じく、同じ名前には同じアイコンを返す
    const maki_icons = new Map();
    maki_load = jest.spyOn( PinEntity.MakiIconPinEntry.makiIconLoader, "load" ).mockImplementation( id => {
        if ( !maki_icons.has( id ) ) maki_icons.set( id, newFakeIcon( id ) );
        return maki_icons.get( id );
    } );
    error_spy = jest.spyOn( console, "error" ).mockImplementation( () => {} );
} );

afterEach( () => {
    text_load.mockRestore();
    maki_load.mockRestore();
    error_spy.mockRestore();
} );


function lastResult( spy )
{
    return spy.mock.results[spy.mock.results.length - 1].value;
}


function lastTextIcon()
{
    return lastResult( text_load );
}


function lastMakiIcon()
{
    return lastResult( maki_load );
}


function newPlacedPin( cls = PinEntity )
{
    const entity = new cls( newFakeScene() );
    entity.setPosition( newPosition() );
    return entity;
}


function lastTextLoadArg()
{
    return text_load.mock.calls[text_load.mock.calls.length - 1][0];
}


describe( "PinEntity without a position", () => {

    test( "has no position, no bounds, no entry and an empty region", () => {
        const entity = new PinEntity( newFakeScene() );

        expect( entity.getPosition( new GeoPoint() ) ).toBeNull();
        expect( entity.getBounds().is_empty ).toBe( true );
        expect( entity.entries ).toHaveLength( 0 );

        const regions = entity.getPrimitiveProducer().createRegions();
        expect( regions ).toHaveLength( 1 );
        expect( regions[0]._num_points ).toBe( 0 );
    } );


    test( "accepts setters before the position is set without loading", () => {
        const entity = new PinEntity( newFakeScene() );

        expect( () => {
            entity.setSize( [ 10, 20 ] );
            entity.setFGColor( [ 1, 0, 0 ] );
            entity.setBGColor( [ 0, 1, 0 ] );
            entity.setBorderColor( [ 0, 0, 1 ] );
            entity.setBorderWidth( 2 );
        } ).not.toThrow();

        expect( entity.entries ).toHaveLength( 0 );
        expect( text_load ).not.toHaveBeenCalled();
        expect( maki_load ).not.toHaveBeenCalled();
    } );


    test( "an altitude_mode set before the position does not throw", () => {
        const entity = new PinEntity( newFakeScene() );

        expect( () => { entity.setAltitudeMode( AltitudeMode.CLAMP ); } ).not.toThrow();
        expect( () => entity.setPosition( newPosition() ) ).not.toThrow();
    } );

} );


describe( "PinEntity.setPosition", () => {

    test( "first call creates the entry and requests regions containing the point", () => {
        const entity = new PinEntity( newFakeScene() );
        takeNeedToCreateRegions( entity );

        entity.setPosition( newPosition() );

        expect( entity.entries ).toHaveLength( 1 );
        expect( takeNeedToCreateRegions( entity ) ).toBe( true );
        expect( isDirty( entity ) ).toBe( true );
        expect( regionPoints( entity.getPrimitiveProducer().createRegions()[0] ) ).toEqual( [ 139.7, 35.6 ] );
        expect( positionArray( entity.entries[0].getPosition() ) ).toEqual( [ 139.7, 35.6, 12 ] );
        const bounds = entity.getBounds();
        expect( bounds.is_empty ).toBe( false );
        expect( positionArray( bounds.getSouthWest() ).slice( 0, 2 ) ).toEqual( [ 139.7, 35.6 ] );
    } );


    // 2 回目以降の setPosition で領域を作り直さないのは既知の不具合で、ここでは今の挙動を固定する
    test( "second call with another value marks dirty without requesting regions or reloading", () => {
        const entity = newPlacedPin();
        const entry = entity.entries[0];
        takeNeedToCreateRegions( entity );
        clearDirty( entity );

        entity.setPosition( new GeoPoint( 140.0, 36.0, 50 ) );

        expect( takeNeedToCreateRegions( entity ) ).toBe( false );
        expect( isDirty( entity ) ).toBe( true );
        expect( entity.entries ).toEqual( [ entry ] );
        expect( positionArray( entry.getPosition() ) ).toEqual( [ 140.0, 36.0, 50 ] );
        expect( text_load ).toHaveBeenCalledTimes( 1 );
    } );


    test( "an altitude-only change reaches the entry", () => {
        const entity = newPlacedPin();
        clearDirty( entity );

        entity.setPosition( new GeoPoint( 139.7, 35.6, 99 ) );

        expect( isDirty( entity ) ).toBe( true );
        expect( positionArray( entity.entries[0].getPosition() ) ).toEqual( [ 139.7, 35.6, 99 ] );
    } );


    test( "the same value does nothing", () => {
        const entity = newPlacedPin();
        takeNeedToCreateRegions( entity );
        clearDirty( entity );

        entity.setPosition( newPosition() );

        expect( isDirty( entity ) ).toBe( false );
        expect( takeNeedToCreateRegions( entity ) ).toBe( false );
    } );


    test( "copies the argument", () => {
        const entity = new PinEntity( newFakeScene() );
        const position = newPosition();

        entity.setPosition( position );
        position.longitude = 0;
        position.altitude  = 0;

        expect( positionArray( entity.getPosition( new GeoPoint() ) ) ).toEqual( [ 139.7, 35.6, 12 ] );
        expect( positionArray( entity.entries[0].getPosition() ) ).toEqual( [ 139.7, 35.6, 12 ] );
    } );

} );


describe( "PinEntity as a circle-only pin", () => {

    test( "the entry draws an empty text with the default font", () => {
        const entity = newPlacedPin();

        expect( entity.entries[0] ).toBeInstanceOf( PinEntity.TextPinEntry );
        expect( text_load ).toHaveBeenCalledTimes( 1 );
        const prop = text_load.mock.calls[0][0];
        expect( prop.text ).toBe( "" );
        expect( prop.props.font_family ).toBe( PinEntity.DEFAULT_FONT_FAMILY );
        expect( prop.props.font_size ).toBe( PinEntity.DEFAULT_FONT_SIZE );
        expect( maki_load ).not.toHaveBeenCalled();
    } );


    test.each( [ "text", "setText", "maki_id", "setMakiId", "setFontFamily", "setFontSize" ] )( "%s is undefined", name => {
        expect( new PinEntity( newFakeScene() )[name] ).toBeUndefined();
    } );

} );


describe( "PinEntity drawing values", () => {

    test( "without setters the entry uses the defaults", () => {
        const entity = newPlacedPin();
        const entry = entity.entries[0];

        expect( entry.getSize() ).toBeNull();
        expect( Array.from( entry.getFgColor() ) ).toEqual( Array.from( PinEntity.DEFAULT_FG_COLOR ) );
        expect( Array.from( entry.getBgColor() ) ).toEqual( Array.from( PinEntity.DEFAULT_BG_COLOR ) );
        expect( Array.from( entry.getBorderColor() ) ).toEqual( Array.from( PinEntity.DEFAULT_BG_COLOR ) );
        expect( entry.getBorderWidth() ).toBe( PinEntity.DEFAULT_BORDER_WIDTH );
        expect( entry.font_family ).toBe( PinEntity.DEFAULT_FONT_FAMILY );
        expect( entry.font_size ).toBe( PinEntity.DEFAULT_FONT_SIZE );
    } );


    const f32 = values => Array.from( new Float32Array( values ) );

    const SETTER_CASES = [
        [ "setSize",        e => e.setSize( [ 10, 20 ] ),            entry => Array.from( entry.getSize() ),         [ 10, 20 ] ],
        [ "setFGColor",     e => e.setFGColor( [ 0.1, 0.2, 0.3 ] ),     entry => Array.from( entry.getFgColor() ),     f32( [ 0.1, 0.2, 0.3 ] ) ],
        [ "setBGColor",     e => e.setBGColor( [ 0.4, 0.5, 0.6 ] ),     entry => Array.from( entry.getBgColor() ),     f32( [ 0.4, 0.5, 0.6 ] ) ],
        [ "setBorderColor", e => e.setBorderColor( [ 0.7, 0.8, 0.9 ] ), entry => Array.from( entry.getBorderColor() ), f32( [ 0.7, 0.8, 0.9 ] ) ],
        [ "setBorderWidth", e => e.setBorderWidth( 3 ),                 entry => entry.getBorderWidth(),               3 ],
    ];

    test.each(
        [
            [ "PinEntity",     PinEntity ],
            [ "TextPinEntity", TextPinEntity ],
            [ "MakiPinEntity", MakiPinEntity ],
        ].flatMap( ( [ name, cls ] ) => SETTER_CASES.map( ( [ setter, set, read, expected ] ) => [ name, setter, cls, set, read, expected ] ) )
    )( "%s.%s reaches the entry and marks dirty", ( _name, _setter, cls, set, read, expected ) => {
        const entity = newPlacedPin( cls );
        clearDirty( entity );

        set( entity );

        expect( isDirty( entity ) ).toBe( true );
        expect( read( entity.entries[0] ) ).toEqual( expected );
    } );

} );


describe( "PinEntity altitude_mode", () => {

    test.each( [
        [ "CLAMP",    "ABSOLUTE" ],
        [ "RELATIVE", "ABSOLUTE" ],
        [ "CLAMP",    "RELATIVE" ],
        [ "RELATIVE", "CLAMP" ],
        [ "ABSOLUTE", "CLAMP" ],
        [ "ABSOLUTE", "RELATIVE" ],
    ] )( "changing %s to %s after drawing marks dirty", ( from, to ) => {
        const entity = newPlacedPin();
        entity.setAltitudeMode( AltitudeMode[from] );
        clearDirty( entity );

        entity.setAltitudeMode( AltitudeMode[to] );

        expect( isDirty( entity ) ).toBe( true );
    } );


    test( "setting the same mode does not mark dirty", () => {
        const entity = newPlacedPin();
        entity.setAltitudeMode( AltitudeMode.CLAMP );
        clearDirty( entity );

        entity.setAltitudeMode( AltitudeMode.CLAMP );

        expect( isDirty( entity ) ).toBe( false );
    } );

} );


describe( "PinEntity animation", () => {

    test( "supports position, fg_color, bg_color and size", () => {
        const entity = new PinEntity( newFakeScene() );

        expect( entity.animation.enumSupportedParameters().map( p => p.id ) )
            .toEqual( [ "position", "fg_color", "bg_color", "size" ] );
    } );


    test( "position bound on the entity sets the position and creates the entry", () => {
        const entity = new PinEntity( newFakeScene() );

        bindConstant( entity.animation, "position", "vector3", [ 139.1, 35.2, 3 ] );

        expect( positionArray( entity.getPosition( new GeoPoint() ) ) ).toEqual( [ 139.1, 35.2, 3 ] );
        expect( entity.entries ).toHaveLength( 1 );
    } );


    test( "size bound as a number sets both sizes", () => {
        const entity = new PinEntity( newFakeScene() );

        bindConstant( entity.animation, "size", "number", 24 );

        expect( Array.from( entity.parent_props.size ) ).toEqual( [ 24, 24 ] );
    } );


    test( "recursive unbinding does not throw", () => {
        const entity = new PinEntity( newFakeScene() );
        bindConstant( entity.animation, "position", "vector3", [ 139.1, 35.2, 3 ] );

        expect( () => entity.animation.unbindAllRecursively() ).not.toThrow();
        expect( entity.animation.isBound( "position" ) ).toBe( false );
    } );

} );


describe( "PinEntity removed API", () => {

    test.each( [ "addPin", "addTextPin", "addMakiIconPin", "num_entries", "getEntry", "getEntryById", "removeEntry" ] )( "%s is undefined", name => {
        expect( new PinEntity( newFakeScene() )[name] ).toBeUndefined();
    } );

} );


describe( "TextPinEntity", () => {

    test( "is a PinEntity with an empty text and no Maki icon API", () => {
        const entity = new TextPinEntity( newFakeScene() );

        expect( entity ).toBeInstanceOf( PinEntity );
        expect( entity.text ).toBe( "" );
        expect( entity.maki_id ).toBeUndefined();
        expect( entity.setMakiId ).toBeUndefined();
    } );


    test( "setText and the font setters before the position do not load", () => {
        const entity = new TextPinEntity( newFakeScene() );

        entity.setFontFamily( "Georgia" );
        entity.setFontSize( 30 );
        entity.setText( "A" );

        expect( entity.text ).toBe( "A" );
        expect( entity.entries ).toHaveLength( 0 );
        expect( text_load ).not.toHaveBeenCalled();
    } );


    test( "the first setPosition makes the image of the text set before", () => {
        const entity = new TextPinEntity( newFakeScene() );
        entity.setText( "A" );

        entity.setPosition( newPosition() );

        expect( entity.entries ).toHaveLength( 1 );
        expect( entity.entries[0] ).toBeInstanceOf( PinEntity.TextPinEntry );
        expect( text_load ).toHaveBeenCalledTimes( 1 );
        const prop = text_load.mock.calls[0][0];
        expect( prop.text ).toBe( "A" );
        expect( prop.props.font_family ).toBe( PinEntity.DEFAULT_FONT_FAMILY );
        expect( prop.props.font_size ).toBe( PinEntity.DEFAULT_FONT_SIZE );
        expect( prop.props.size ).toBeNull();
        expect( maki_load ).not.toHaveBeenCalled();
    } );


    test( "another text keeps the entry and shows the previous image until the new one is made", () => {
        const entity = newPlacedPin( TextPinEntity );
        entity.setText( "A" );
        const entry = entity.entries[0];
        const icon_a = lastTextIcon();
        icon_a.finish();

        entity.setText( "B" );

        expect( entity.entries ).toEqual( [ entry ] );
        expect( entry.icon ).toBe( icon_a );

        const icon_b = lastTextIcon();
        clearDirty( entity );
        icon_b.finish();

        expect( entry.icon ).toBe( icon_b );
        expect( isDirty( entity ) ).toBe( true );
    } );


    test( "a new text image that fails to be made replaces the previous image and is not drawn", () => {
        const entity = newPlacedPin( TextPinEntity );
        entity.setText( "A" );
        lastTextIcon().finish();
        entity.setText( "B" );
        const icon_b = lastTextIcon();
        const entry = entity.entries[0];
        clearDirty( entity );

        icon_b.fail();

        expect( entry.icon ).toBe( icon_b );
        expect( entry.isLoaded() ).toBe( false );
        expect( isDirty( entity ) ).toBe( true );
    } );


    test( "setText with the current value neither loads nor marks dirty", () => {
        const entity = newPlacedPin( TextPinEntity );
        entity.setText( "A" );
        const entry = entity.entries[0];
        const loads = text_load.mock.calls.length;
        clearDirty( entity );

        entity.setText( "A" );

        expect( text_load ).toHaveBeenCalledTimes( loads );
        expect( isDirty( entity ) ).toBe( false );
        expect( entity.entries ).toEqual( [ entry ] );
    } );


    test( "setText passes the size, font_family and font_size at that time to the loader", () => {
        const entity = newPlacedPin( TextPinEntity );
        entity.setSize( [ 30, 40 ] );
        entity.setFontFamily( "Georgia" );
        entity.setFontSize( 25 );

        entity.setText( "A" );

        const prop = lastTextLoadArg();
        expect( prop.text ).toBe( "A" );
        expect( Array.from( prop.props.size ) ).toEqual( [ 30, 40 ] );
        expect( prop.props.font_family ).toBe( "Georgia" );
        expect( prop.props.font_size ).toBe( 25 );
    } );


    // 作成済みの文字の画像に font 系の setter を反映しないのは JSDoc に書いた制約で、表示中の画像は変わらないので描画も作り直さない
    test.each( [
        [ "setFontSize",   e => e.setFontSize( 40 ) ],
        [ "setFontFamily", e => e.setFontFamily( "Georgia" ) ],
    ] )( "%s after the text image is made neither makes the image again nor marks dirty", ( _name, set ) => {
        const entity = newPlacedPin( TextPinEntity );
        entity.setText( "A" );
        const loads = text_load.mock.calls.length;
        clearDirty( entity );

        set( entity );

        expect( text_load ).toHaveBeenCalledTimes( loads );
        expect( isDirty( entity ) ).toBe( false );
    } );


    test( "the font setters reach the entry", () => {
        const entity = newPlacedPin( TextPinEntity );

        entity.setFontFamily( "Georgia" );
        entity.setFontSize( 30 );

        expect( entity.entries[0].font_family ).toBe( "Georgia" );
        expect( entity.entries[0].font_size ).toBe( 30 );
    } );


    test( "the end of loading a text image marks dirty", () => {
        const entity = newPlacedPin( TextPinEntity );
        entity.setText( "A" );
        clearDirty( entity );

        lastTextIcon().finish();

        expect( isDirty( entity ) ).toBe( true );
    } );


    test( "a text image already loaded when the entry is created is used", () => {
        const loaded = newFakeIcon( "loaded" );
        loaded.onEnd = function ( callback ) { callback( this ); };
        text_load.mockReturnValue( loaded );
        const entity = new TextPinEntity( newFakeScene() );
        entity.setText( "A" );

        entity.setPosition( newPosition() );

        expect( entity.entries[0].icon ).toBe( loaded );
    } );


    test( "a text image that finishes later than a newer text is not shown", () => {
        const entity = newPlacedPin( TextPinEntity );
        entity.setText( "A" );
        const icon_a = lastTextIcon();
        entity.setText( "B" );
        const icon_b = lastTextIcon();
        const entry = entity.entries[0];

        icon_b.finish();
        clearDirty( entity );
        icon_a.finish();

        expect( entity.text ).toBe( "B" );
        expect( entry.icon ).toBe( icon_b );
        expect( isDirty( entity ) ).toBe( false );
    } );


    test( "supports the PinEntity parameters and text", () => {
        const entity = new TextPinEntity( newFakeScene() );

        expect( entity.animation.enumSupportedParameters().map( p => p.id ) )
            .toEqual( [ "position", "fg_color", "bg_color", "size", "text" ] );
    } );


    test( "text bound on the entity sets the text", () => {
        const entity = newPlacedPin( TextPinEntity );

        bindConstant( entity.animation, "text", "string", "A" );

        expect( entity.text ).toBe( "A" );
        expect( lastTextLoadArg().text ).toBe( "A" );
    } );


    test( "recursive unbinding does not throw", () => {
        const entity = new TextPinEntity( newFakeScene() );
        bindConstant( entity.animation, "position", "vector3", [ 139.1, 35.2, 3 ] );
        bindConstant( entity.animation, "text", "string", "A" );

        expect( () => entity.animation.unbindAllRecursively() ).not.toThrow();
        expect( entity.animation.isBound( "position" ) ).toBe( false );
        expect( entity.animation.isBound( "text" ) ).toBe( false );
    } );

} );


describe( "MakiPinEntity", () => {

    test( "is a PinEntity with an empty maki_id and no text API", () => {
        const entity = new MakiPinEntity( newFakeScene() );

        expect( entity ).toBeInstanceOf( PinEntity );
        expect( entity.maki_id ).toBe( "" );
        expect( entity.text ).toBeUndefined();
        expect( entity.setText ).toBeUndefined();
        expect( entity.setFontFamily ).toBeUndefined();
        expect( entity.setFontSize ).toBeUndefined();
    } );


    test( "setMakiId before the position does not load and the first setPosition loads it once", () => {
        const entity = new MakiPinEntity( newFakeScene() );
        entity.setMakiId( "bus" );
        expect( maki_load ).not.toHaveBeenCalled();

        entity.setPosition( newPosition() );

        expect( entity.entries ).toHaveLength( 1 );
        expect( entity.entries[0] ).toBeInstanceOf( PinEntity.MakiIconPinEntry );
        expect( maki_load ).toHaveBeenCalledTimes( 1 );
        expect( maki_load ).toHaveBeenCalledWith( "bus" );
        expect( text_load ).not.toHaveBeenCalled();
    } );


    test( "another maki_id while the previous icon is still loading keeps the entry and switches to the new icon at once", () => {
        const entity = newPlacedPin( MakiPinEntity );
        entity.setMakiId( "bus" );
        const entry = entity.entries[0];

        entity.setMakiId( "car-15" );

        expect( entity.entries ).toEqual( [ entry ] );
        expect( entry.icon ).toBe( lastMakiIcon() );
        expect( entry.icon.key ).toBe( "car-15" );
    } );


    test( "setMakiId with the current value neither loads nor marks dirty", () => {
        const entity = newPlacedPin( MakiPinEntity );
        entity.setMakiId( "bus" );
        const loads = maki_load.mock.calls.length;
        clearDirty( entity );

        entity.setMakiId( "bus" );

        expect( maki_load ).toHaveBeenCalledTimes( loads );
        expect( isDirty( entity ) ).toBe( false );
    } );


    test( "the end of loading a Maki icon marks dirty", () => {
        const entity = newPlacedPin( MakiPinEntity );
        entity.setMakiId( "bus" );
        clearDirty( entity );

        lastMakiIcon().finish();

        expect( isDirty( entity ) ).toBe( true );
    } );


    test( "a Maki icon that finishes later than a newer maki_id is ignored", () => {
        const entity = newPlacedPin( MakiPinEntity );
        entity.setMakiId( "bus" );
        const icon_bus = lastMakiIcon();
        entity.setMakiId( "car-15" );
        const icon_car = lastMakiIcon();
        const entry = entity.entries[0];
        clearDirty( entity );

        icon_bus.finish();

        expect( entity.maki_id ).toBe( "car-15" );
        expect( entry.icon ).toBe( icon_car );
        expect( isDirty( entity ) ).toBe( false );

        icon_car.finish();

        expect( isDirty( entity ) ).toBe( true );
    } );


    test( "another maki_id keeps drawing the previous icon until the new icon is loaded", () => {
        const entity = newPlacedPin( MakiPinEntity );
        entity.setMakiId( "bus" );
        const icon_bus = lastMakiIcon();
        icon_bus.finish();
        const entry = entity.entries[0];

        entity.setMakiId( "car-15" );
        const icon_car = lastMakiIcon();

        expect( entity.maki_id ).toBe( "car-15" );
        expect( entry.icon ).toBe( icon_bus );
        expect( entry.isLoaded() ).toBe( true );

        clearDirty( entity );
        icon_car.finish();

        expect( entry.icon ).toBe( icon_car );
        expect( isDirty( entity ) ).toBe( true );
    } );


    test( "setPosition while a new Maki icon loads draws the previous icon at the new position", () => {
        const entity = newPlacedPin( MakiPinEntity );
        entity.setMakiId( "bus" );
        const icon_bus = lastMakiIcon();
        icon_bus.finish();
        const entry = entity.entries[0];
        entity.setMakiId( "car-15" );
        clearDirty( entity );

        entity.setPosition( new GeoPoint( 140.0, 36.0, 50 ) );

        expect( isDirty( entity ) ).toBe( true );
        expect( entity.entries ).toEqual( [ entry ] );
        expect( positionArray( entry.getPosition() ) ).toEqual( [ 140.0, 36.0, 50 ] );
        expect( entry.icon ).toBe( icon_bus );
        expect( entry.isLoaded() ).toBe( true );
    } );


    test( "a superseded Maki icon that finishes first is not drawn while the previous icon is displayed", () => {
        const entity = newPlacedPin( MakiPinEntity );
        entity.setMakiId( "bus" );
        const icon_bus = lastMakiIcon();
        icon_bus.finish();
        const entry = entity.entries[0];
        entity.setMakiId( "car-15" );
        const icon_car = lastMakiIcon();
        entity.setMakiId( "airport" );
        const icon_airport = lastMakiIcon();
        clearDirty( entity );

        icon_car.finish();

        expect( entry.icon ).toBe( icon_bus );
        expect( isDirty( entity ) ).toBe( false );

        icon_airport.finish();

        expect( entry.icon ).toBe( icon_airport );
        expect( isDirty( entity ) ).toBe( true );
    } );


    test( "a superseded Maki icon that finishes last does not replace the icon set last", () => {
        const entity = newPlacedPin( MakiPinEntity );
        entity.setMakiId( "bus" );
        lastMakiIcon().finish();
        const entry = entity.entries[0];
        entity.setMakiId( "car-15" );
        const icon_car = lastMakiIcon();
        entity.setMakiId( "airport" );
        const icon_airport = lastMakiIcon();
        icon_airport.finish();
        clearDirty( entity );

        icon_car.finish();

        expect( entity.maki_id ).toBe( "airport" );
        expect( entry.icon ).toBe( icon_airport );
        expect( isDirty( entity ) ).toBe( false );
    } );


    test( "setting the displayed maki_id again while another icon loads keeps it", () => {
        const entity = newPlacedPin( MakiPinEntity );
        entity.setMakiId( "bus" );
        const icon_bus = lastMakiIcon();
        icon_bus.finish();
        const entry = entity.entries[0];
        entity.setMakiId( "car-15" );
        const icon_car = lastMakiIcon();

        entity.setMakiId( "bus" );
        icon_car.finish();

        expect( entity.maki_id ).toBe( "bus" );
        expect( entry.icon ).toBe( icon_bus );
    } );


    test( "an empty maki_id while another icon loads removes the icon and ignores that load", () => {
        const entity = newPlacedPin( MakiPinEntity );
        entity.setMakiId( "bus" );
        lastMakiIcon().finish();
        const entry = entity.entries[0];
        entity.setMakiId( "car-15" );
        const icon_car = lastMakiIcon();

        entity.setMakiId( "" );
        icon_car.finish();

        expect( entry.icon ).toBeUndefined();
    } );


    test( "a new Maki icon that fails to load replaces the previous icon and is not drawn", () => {
        const entity = newPlacedPin( MakiPinEntity );
        entity.setMakiId( "bus" );
        lastMakiIcon().finish();
        const entry = entity.entries[0];
        entity.setMakiId( "car-15" );
        const icon_car = lastMakiIcon();
        clearDirty( entity );

        icon_car.fail();

        expect( entry.icon ).toBe( icon_car );
        expect( entry.isLoaded() ).toBe( false );
        expect( isDirty( entity ) ).toBe( true );
    } );


    test( "without a maki_id, setPosition requests nothing and nothing is drawn", () => {
        const entity = newPlacedPin( MakiPinEntity );

        expect( entity.entries ).toHaveLength( 1 );
        expect( entity.entries[0].icon ).toBeUndefined();
        expect( entity.entries[0].isLoaded() ).toBeFalsy();
        expect( maki_load ).not.toHaveBeenCalled();
        expect( text_load ).not.toHaveBeenCalled();
    } );


    test( "an empty maki_id after another one removes the icon and ignores the earlier load", () => {
        const entity = newPlacedPin( MakiPinEntity );
        entity.setMakiId( "bus" );
        const icon_bus = lastMakiIcon();
        clearDirty( entity );

        entity.setMakiId( "" );

        expect( entity.entries[0].icon ).toBeUndefined();
        expect( maki_load ).toHaveBeenCalledTimes( 1 );
        expect( isDirty( entity ) ).toBe( true );

        clearDirty( entity );
        icon_bus.finish();

        expect( isDirty( entity ) ).toBe( false );
    } );


    test( "supports the PinEntity parameters and maki_id", () => {
        const entity = new MakiPinEntity( newFakeScene() );

        expect( entity.animation.enumSupportedParameters().map( p => p.id ) )
            .toEqual( [ "position", "fg_color", "bg_color", "size", "maki_id" ] );
    } );


    test( "maki_id bound on the entity sets the Maki icon", () => {
        const entity = newPlacedPin( MakiPinEntity );

        bindConstant( entity.animation, "maki_id", "string", "bus" );

        expect( entity.maki_id ).toBe( "bus" );
        expect( maki_load ).toHaveBeenCalledWith( "bus" );
    } );

} );


describe( "PinEntity icon logs", () => {

    test( "a Maki icon that fails to load is logged once when the load ends", () => {
        const entity = newPlacedPin( MakiPinEntity );
        const logs = collectLogs( entity.scene.viewer );
        entity.setMakiId( "unknown" );

        lastMakiIcon().fail();

        expect( logs ).toHaveLength( 1 );
    } );


    test( "a Maki icon switched before it fails to load is not logged", () => {
        const entity = newPlacedPin( MakiPinEntity );
        const logs = collectLogs( entity.scene.viewer );
        entity.setMakiId( "unknown" );
        const icon_unknown = lastMakiIcon();
        entity.setMakiId( "bus" );

        icon_unknown.fail();

        expect( logs ).toHaveLength( 0 );
    } );


    test( "a maki_id set again before its icon fails to load is logged once", () => {
        const entity = newPlacedPin( MakiPinEntity );
        const logs = collectLogs( entity.scene.viewer );
        entity.setMakiId( "unknown" );
        const icon_unknown = lastMakiIcon();
        entity.setMakiId( "bus" );
        entity.setMakiId( "unknown" );

        icon_unknown.fail();

        expect( logs ).toHaveLength( 1 );
    } );


    test( "a maki_id set again before its icon fails to load while another icon is displayed is logged once", () => {
        const entity = newPlacedPin( MakiPinEntity );
        const logs = collectLogs( entity.scene.viewer );
        entity.setMakiId( "car" );
        lastMakiIcon().finish();
        entity.setMakiId( "unknown" );
        const icon_unknown = lastMakiIcon();
        entity.setMakiId( "bus" );
        entity.setMakiId( "unknown" );

        icon_unknown.fail();

        expect( logs ).toHaveLength( 1 );
    } );


    test( "a failed maki_id set again after a loaded one is logged again", () => {
        const entity = newPlacedPin( MakiPinEntity );
        const logs = collectLogs( entity.scene.viewer );
        entity.setMakiId( "unknown" );
        lastMakiIcon().fail();
        entity.setMakiId( "bus" );
        lastMakiIcon().finish();

        entity.setMakiId( "unknown" );

        expect( logs ).toHaveLength( 2 );
    } );


    test( "a text image that fails to be made is logged once when the load ends", () => {
        const entity = newPlacedPin( TextPinEntity );
        const logs = collectLogs( entity.scene.viewer );
        entity.setText( "A" );

        lastTextIcon().fail();

        expect( logs ).toHaveLength( 1 );
    } );

} );


describe( "PinEntity json", () => {

    test.each( [
        [ "PinEntity top-level size", PinEntity, "text", { size: null }, {}, "size" ],
        [ "PinEntity top-level fg_color", PinEntity, "text", { fg_color: null }, {}, "fg_color" ],
        [ "PinEntity top-level bg_color", PinEntity, "text", { bg_color: null }, {}, "bg_color" ],
        [ "PinEntity entry size", PinEntity, "text", {}, { size: null }, "size" ],
        [ "PinEntity entry fg_color", PinEntity, "text", {}, { fg_color: null }, "fg_color" ],
        [ "PinEntity entry bg_color", PinEntity, "text", {}, { bg_color: null }, "bg_color" ],
        [ "PinEntity entry border_color", PinEntity, "text", {}, { border_color: null }, "border_color" ],
        [ "PinEntity entry border_width", PinEntity, "text", {}, { border_width: null }, "border_width" ],
        [ "PinEntity entry position", PinEntity, "text", {}, { position: null }, "position" ],
        [ "TextPinEntity top-level font_family", TextPinEntity, "text", { font_family: null }, {}, "font_family" ],
        [ "TextPinEntity top-level font_size", TextPinEntity, "text", { font_size: null }, {}, "font_size" ],
        [ "TextPinEntity entry font_family", TextPinEntity, "text", {}, { font_family: null }, "font_family" ],
        [ "TextPinEntity entry font_size", TextPinEntity, "text", {}, { font_size: null }, "font_size" ],
        [ "TextPinEntity entry text", TextPinEntity, "text", {}, { text: null }, "text" ],
        [ "MakiPinEntity entry maki_id", MakiPinEntity, "icon", {}, { maki_id: null }, "maki_id" ],
    ] )( "%s that is null is ignored with a warning", ( _name, cls, type, top, entry, feature ) => {
        const scene = newFakeScene();
        const logs = collectLogs( scene.viewer );
        const json = { ...top, entries: [ { type, position: [ 139.7, 35.6, 10 ], ...entry } ] };
        const entity = new cls( scene, { json } );

        expect( logs.map( item => [ item.level, item.code, item.source, item.feature ] ) ).toEqual( [ [ "warning", "invalid_value", "entity", feature ] ] );
        expect( logs[0].target ).toBe( entity );
    } );


    test( "a null entry fg_color keeps the top-level fg_color", () => {
        const scene = newFakeScene();
        collectLogs( scene.viewer );
        const json = { fg_color: [ 1, 0, 0 ], entries: [ { type: "text", position: [ 139.7, 35.6, 10 ], fg_color: null } ] };
        const entity = new PinEntity( scene, { json } );

        expect( Array.from( entity.parent_props.fg_color ) ).toEqual( [ 1, 0, 0 ] );
    } );


    test.each( [
        [ "PinEntity",     PinEntity,     { type: "text", text: "A" } ],
        [ "TextPinEntity", TextPinEntity, { type: "text", text: "A" } ],
        [ "MakiPinEntity", MakiPinEntity, { type: "icon", maki_id: "bus" } ],
    ] )( "%s draws a single entry with the entry style over the top-level values", ( _name, cls, content ) => {
        const json = {
            entries: [ {
                ...content, position: [ 139.7, 35.6, 10 ], id: "x",
                size: [ 50, 60 ], fg_color: [ 0.1, 0.2, 0.3 ], bg_color: [ 0.4, 0.5, 0.6 ],
                border_color: [ 0.7, 0.8, 0.9 ], border_width: 2,
            } ],
            size: [ 30, 30 ], fg_color: [ 1, 1, 1 ], bg_color: [ 0, 0, 0 ],
        };
        const entity = new cls( newFakeScene(), { json } );

        expect( positionArray( entity.getPosition( new GeoPoint() ) ) ).toEqual( [ 139.7, 35.6, 10 ] );
        expect( entity.entries ).toHaveLength( 1 );
        const entry = entity.entries[0];
        expect( Array.from( entry.getSize() ) ).toEqual( [ 50, 60 ] );
        expect( Array.from( entry.getFgColor() ) ).toEqual( Array.from( new Float32Array( [ 0.1, 0.2, 0.3 ] ) ) );
        expect( Array.from( entry.getBgColor() ) ).toEqual( Array.from( new Float32Array( [ 0.4, 0.5, 0.6 ] ) ) );
        expect( Array.from( entry.getBorderColor() ) ).toEqual( Array.from( new Float32Array( [ 0.7, 0.8, 0.9 ] ) ) );
        expect( entry.getBorderWidth() ).toBe( 2 );
        expect( takeNeedToCreateRegions( entity ) ).toBe( true );
        expect( regionPoints( entity.getPrimitiveProducer().createRegions()[0] ) ).toEqual( [ 139.7, 35.6 ] );
    } );


    test( "a PinEntity subclass whose setters use its private fields is created from an entry with styles", () => {
        class MyPin extends PinEntity {
            #calls = [];
            get calls() { return this.#calls; }
            setSize( size ) { this.#calls.push( "setSize" ); super.setSize( size ); }
            setFGColor( color ) { this.#calls.push( "setFGColor" ); super.setFGColor( color ); }
            setBGColor( color ) { this.#calls.push( "setBGColor" ); super.setBGColor( color ); }
            setBorderColor( color ) { this.#calls.push( "setBorderColor" ); super.setBorderColor( color ); }
            setBorderWidth( width ) { this.#calls.push( "setBorderWidth" ); super.setBorderWidth( width ); }
        }
        const json = {
            entries: [ {
                type: "text", position: [ 139.7, 35.6, 10 ],
                size: 40, fg_color: [ 0.1, 0.2, 0.3 ], bg_color: [ 0.4, 0.5, 0.6 ],
                border_color: [ 0.7, 0.8, 0.9 ], border_width: 2,
            } ],
        };

        let entity;
        expect( () => { entity = new MyPin( newFakeScene(), { json } ); } ).not.toThrow();

        expect( entity.calls ).toEqual( [] );
        const entry = entity.entries[0];
        expect( Array.from( entry.getSize() ) ).toEqual( [ 40, 40 ] );
        expect( Array.from( entry.getFgColor() ) ).toEqual( Array.from( new Float32Array( [ 0.1, 0.2, 0.3 ] ) ) );
        expect( Array.from( entry.getBgColor() ) ).toEqual( Array.from( new Float32Array( [ 0.4, 0.5, 0.6 ] ) ) );
        expect( Array.from( entry.getBorderColor() ) ).toEqual( Array.from( new Float32Array( [ 0.7, 0.8, 0.9 ] ) ) );
        expect( entry.getBorderWidth() ).toBe( 2 );
    } );


    test.each( [
        [ "PinEntity",     Float64Array, PinEntity,     "text" ],
        [ "TextPinEntity", Float32Array, TextPinEntity, "text" ],
        [ "MakiPinEntity", Float64Array, MakiPinEntity, "icon" ],
    ] )( "%s uses an entry position given as a %p", ( _name, Typed, cls, type ) => {
        const position = Typed.from( [ 139.5, 35.5, 10 ] );
        const entity = new cls( newFakeScene(), { json: { entries: [ { type, position } ] } } );

        expect( positionArray( entity.getPosition( new GeoPoint() ) ) ).toEqual( Array.from( position ) );
        expect( entity.entries ).toHaveLength( 1 );
    } );


    const MISSING_POSITION = "position undefined of the entry is not an array; the entity is not drawn";
    const NULL_POSITION    = "position null in json is not an array; it is ignored";

    test.each( [
        [ "PinEntity",     "without a position",         PinEntity,     { type: "text", text: "A" },     {},                      MISSING_POSITION ],
        [ "TextPinEntity", "without a position",         TextPinEntity, { type: "text", text: "A" },     {},                      MISSING_POSITION ],
        [ "MakiPinEntity", "without a position",         MakiPinEntity, { type: "icon", maki_id: "bus" }, {},                      MISSING_POSITION ],
        [ "PinEntity",     "with an undefined position", PinEntity,     { type: "text", text: "A" },     { position: undefined }, MISSING_POSITION ],
        [ "TextPinEntity", "with an undefined position", TextPinEntity, { type: "text", text: "A" },     { position: undefined }, MISSING_POSITION ],
        [ "MakiPinEntity", "with an undefined position", MakiPinEntity, { type: "icon", maki_id: "bus" }, { position: undefined }, MISSING_POSITION ],
        [ "PinEntity",     "with a null position",       PinEntity,     { type: "text", text: "A" },     { position: null },      NULL_POSITION ],
        [ "TextPinEntity", "with a null position",       TextPinEntity, { type: "text", text: "A" },     { position: null },      NULL_POSITION ],
        [ "MakiPinEntity", "with a null position",       MakiPinEntity, { type: "icon", maki_id: "bus" }, { position: null },      NULL_POSITION ],
    ] )( "%s loads an entry %s with one warning and leaves the position unset", ( name, _case, cls, content, position, message ) => {
        const scene = newFakeScene();
        const logs = collectLogs( scene.viewer );
        let entity;
        const json = { entries: [ { ...content, size: 60, fg_color: [ 1, 0, 0 ], ...position } ] };

        expect( () => { entity = new cls( scene, { json } ); } ).not.toThrow();

        expect( entity.getPosition( new GeoPoint() ) ).toBeNull();
        expect( entity.entries ).toHaveLength( 0 );
        expect( Array.from( entity.parent_props.size ) ).toEqual( [ 60, 60 ] );
        expect( Array.from( entity.parent_props.fg_color ) ).toEqual( [ 1, 0, 0 ] );
        if ( name === "TextPinEntity" ) expect( entity.text ).toBe( "A" );
        if ( name === "MakiPinEntity" ) expect( entity.maki_id ).toBe( "bus" );
        expect( logs.map( item => [ item.level, item.code, item.source, item.feature ] ) ).toEqual( [ [ "warning", "invalid_value", "entity", "position" ] ] );
        expect( logs[0].target ).toBe( entity );
        expect( logs[0].message ).toBe( message );
    } );


    test.each( [
        [ "PinEntity",     PinEntity,     "text" ],
        [ "TextPinEntity", TextPinEntity, "text" ],
        [ "MakiPinEntity", MakiPinEntity, "icon" ],
    ] )( "%s ignores a missing position of an entry before the last one", ( _name, cls, type ) => {
        const scene = newFakeScene();
        const logs = collectLogs( scene.viewer );
        const entity = new cls( scene, { json: { entries: [ { type }, { type, position: [ 139.7, 35.6, 10 ] } ] } } );

        expect( entity.getPosition( new GeoPoint() ) ).not.toBeNull();
        expect( logs ).toEqual( [] );
    } );


    test.each( [
        [ "PinEntity",     PinEntity,     "text" ],
        [ "TextPinEntity", TextPinEntity, "text" ],
        [ "MakiPinEntity", MakiPinEntity, "icon" ],
    ] )( "%s logs a warning for a missing position of the last entry, which is the one used", ( _name, cls, type ) => {
        const scene = newFakeScene();
        const logs = collectLogs( scene.viewer );
        const entity = new cls( scene, { json: { entries: [ { type, position: [ 139.7, 35.6, 10 ] }, { type } ] } } );

        expect( entity.getPosition( new GeoPoint() ) ).toBeNull();
        expect( logs.map( item => [ item.level, item.code, item.source, item.feature ] ) ).toEqual( [ [ "warning", "invalid_value", "entity", "position" ] ] );
        expect( logs[0].target ).toBe( entity );
    } );


    test.each( [
        [ "PinEntity",     PinEntity,     "text" ],
        [ "TextPinEntity", TextPinEntity, "text" ],
        [ "MakiPinEntity", MakiPinEntity, "icon" ],
    ] )( "%s uses a numeric entry size for both sizes", ( _name, cls, type ) => {
        const json = { entries: [ { type, position: [ 139.7, 35.6, 10 ], size: 60 } ] };
        const entity = new cls( newFakeScene(), { json } );

        expect( Array.from( entity.entries[0].getSize() ) ).toEqual( [ 60, 60 ] );
    } );


    test.each( [
        [ "PinEntity",     PinEntity ],
        [ "TextPinEntity", TextPinEntity ],
        [ "MakiPinEntity", MakiPinEntity ],
    ] )( "%s with an empty entries array leaves the position unset and applies the top-level style", ( _name, cls ) => {
        const entity = new cls( newFakeScene(), { json: { entries: [], size: [ 30, 40 ] } } );

        expect( entity.entries ).toHaveLength( 0 );
        expect( entity.getPosition( new GeoPoint() ) ).toBeNull();
        expect( Array.from( entity.parent_props.size ) ).toEqual( [ 30, 40 ] );
        expect( text_load ).not.toHaveBeenCalled();
        expect( maki_load ).not.toHaveBeenCalled();
    } );


    test.each( [
        [ "PinEntity",     PinEntity,     "text" ],
        [ "TextPinEntity", TextPinEntity, "text" ],
        [ "MakiPinEntity", MakiPinEntity, "icon" ],
    ] )( "%s uses the last known entry when the last entry has an unknown type", ( _name, cls, type ) => {
        const json = {
            entries: [
                { type, position: [ 139.7, 35.6, 10 ] },
                { type: "image", position: [ 139.9, 35.8, 30 ] },
            ],
        };
        const entity = new cls( newFakeScene(), { json } );

        expect( positionArray( entity.getPosition( new GeoPoint() ) ) ).toEqual( [ 139.7, 35.6, 10 ] );
    } );


    test.each( [
        [ "PinEntity",     PinEntity,     "text" ],
        [ "TextPinEntity", TextPinEntity, "text" ],
        [ "MakiPinEntity", MakiPinEntity, "icon" ],
    ] )( "%s entry values can be overridden after loading", ( _name, cls, type ) => {
        const json = { entries: [ { type, position: [ 139.7, 35.6, 10 ], size: 60, fg_color: [ 1, 0, 0 ] } ] };
        const entity = new cls( newFakeScene(), { json } );

        entity.setSize( [ 20, 20 ] );
        entity.setFGColor( [ 0, 1, 0 ] );

        expect( Array.from( entity.entries[0].getSize() ) ).toEqual( [ 20, 20 ] );
        expect( Array.from( entity.entries[0].getFgColor() ) ).toEqual( [ 0, 1, 0 ] );
        expect( entity.getFGColor( [ 0, 0, 0 ] ) ).toEqual( [ 0, 1, 0 ] );
    } );


    test.each( [
        [ "PinEntity",     PinEntity ],
        [ "TextPinEntity", TextPinEntity ],
        [ "MakiPinEntity", MakiPinEntity ],
    ] )( "%s can be created without an option", ( _name, cls ) => {
        expect( () => new cls( newFakeScene() ) ).not.toThrow();
    } );


    test( "PinEntity uses the position and style of the last text or icon entry without reading the text or Maki icon", () => {
        const json = {
            entries: [
                { type: "text", text: "A", position: [ 139.7, 35.6, 10 ] },
                { type: "icon", maki_id: "bus", position: [ 139.9, 35.8, 30 ], size: 60 },
            ],
        };
        const entity = new PinEntity( newFakeScene(), { json } );

        expect( positionArray( entity.getPosition( new GeoPoint() ) ) ).toEqual( [ 139.9, 35.8, 30 ] );
        expect( Array.from( entity.entries[0].getSize() ) ).toEqual( [ 60, 60 ] );
        expect( text_load ).toHaveBeenCalledTimes( 1 );
        expect( text_load.mock.calls[0][0].text ).toBe( "" );
        expect( maki_load ).not.toHaveBeenCalled();
    } );


    test( "a subclass of PinEntity with its own field applies the json in the PinEntity constructor", () => {
        class UserPin extends PinEntity {
            label = "user";
        }
        const json = { entries: [ { type: "text", position: [ 139.7, 35.6, 10 ], size: 60 } ] };
        const entity = new UserPin( newFakeScene(), { json } );

        expect( entity.label ).toBe( "user" );
        expect( positionArray( entity.getPosition( new GeoPoint() ) ) ).toEqual( [ 139.7, 35.6, 10 ] );
        expect( entity.entries ).toHaveLength( 1 );
        expect( Array.from( entity.entries[0].getSize() ) ).toEqual( [ 60, 60 ] );
        expect( text_load ).toHaveBeenCalledTimes( 1 );
        expect( text_load.mock.calls[0][0].text ).toBe( "" );
    } );


    test( "TextPinEntity loads the text of the entry once", () => {
        const json = { entries: [ { type: "text", text: "A", position: [ 139.7, 35.6, 10 ] } ] };
        const entity = new TextPinEntity( newFakeScene(), { json } );

        expect( entity.text ).toBe( "A" );
        expect( text_load ).toHaveBeenCalledTimes( 1 );
        expect( text_load.mock.calls[0][0].text ).toBe( "A" );
    } );


    // 派生クラスのフィールドの初期化前に PinEntity のコンストラクタが位置を設定すると、未初期化の文字で画像を作り、文字が空の json ではそれが残る
    test( "TextPinEntity without a text loads an empty text once and never an undefined text", () => {
        const json = { entries: [ { type: "text", position: [ 139.7, 35.6, 10 ] } ] };
        const entity = new TextPinEntity( newFakeScene(), { json } );

        expect( entity.text ).toBe( "" );
        expect( text_load ).toHaveBeenCalledTimes( 1 );
        expect( text_load.mock.calls[0][0].text ).toBe( "" );
    } );


    test( "TextPinEntity passes the entry font over the top-level font to the text image", () => {
        const json = {
            entries: [ { type: "text", text: "A", position: [ 139.7, 35.6, 10 ], font_family: "Georgia", font_size: 25 } ],
            font_family: "Arial", font_size: 15,
        };
        new TextPinEntity( newFakeScene(), { json } );

        expect( text_load ).toHaveBeenCalledTimes( 1 );
        expect( text_load.mock.calls[0][0].props ).toMatchObject( { font_family: "Georgia", font_size: 25 } );
    } );


    test( "TextPinEntity passes the top-level font_family and font_size to the text image", () => {
        const json = {
            entries: [ { type: "text", text: "A", position: [ 139.7, 35.6, 10 ] } ],
            font_family: "Arial", font_size: 15,
        };
        new TextPinEntity( newFakeScene(), { json } );

        expect( text_load ).toHaveBeenCalledTimes( 1 );
        expect( text_load.mock.calls[0][0].props ).toMatchObject( { font_family: "Arial", font_size: 15 } );
    } );


    test( "TextPinEntity uses the last text entry and skips icon entries", () => {
        const json = {
            entries: [
                { type: "text", text: "A", position: [ 139.7, 35.6, 10 ] },
                { type: "icon", maki_id: "bus", position: [ 139.9, 35.8, 30 ] },
            ],
        };
        const entity = new TextPinEntity( newFakeScene(), { json } );

        expect( entity.text ).toBe( "A" );
        expect( positionArray( entity.getPosition( new GeoPoint() ) ) ).toEqual( [ 139.7, 35.6, 10 ] );
        expect( maki_load ).not.toHaveBeenCalled();
    } );


    test( "MakiPinEntity loads the maki_id of the entry once and never an undefined one", () => {
        const json = { entries: [ { type: "icon", maki_id: "bus", position: [ 139.7, 35.6, 10 ] } ] };
        const entity = new MakiPinEntity( newFakeScene(), { json } );

        expect( entity.maki_id ).toBe( "bus" );
        expect( maki_load ).toHaveBeenCalledTimes( 1 );
        expect( maki_load ).toHaveBeenCalledWith( "bus" );
    } );


    test( "MakiPinEntity without a maki_id requests nothing", () => {
        const json = { entries: [ { type: "icon", position: [ 139.7, 35.6, 10 ] } ] };
        const entity = new MakiPinEntity( newFakeScene(), { json } );

        expect( entity.maki_id ).toBe( "" );
        expect( positionArray( entity.getPosition( new GeoPoint() ) ) ).toEqual( [ 139.7, 35.6, 10 ] );
        expect( maki_load ).not.toHaveBeenCalled();
    } );


    test( "MakiPinEntity uses the last icon entry and skips text entries", () => {
        const json = {
            entries: [
                { type: "icon", maki_id: "bus", position: [ 139.7, 35.6, 10 ] },
                { type: "text", text: "B", position: [ 139.9, 35.8, 30 ] },
            ],
        };
        const entity = new MakiPinEntity( newFakeScene(), { json } );

        expect( entity.maki_id ).toBe( "bus" );
        expect( positionArray( entity.getPosition( new GeoPoint() ) ) ).toEqual( [ 139.7, 35.6, 10 ] );
        expect( text_load ).not.toHaveBeenCalled();
    } );

} );
