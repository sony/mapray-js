// TextEntity が 1 エンティティ = 1 点として、位置・テキスト・スタイルを自身に持つことを検証する。
// 描画に使う値は、内部の entry (entity.entries[0]) の getter から読む。
import TextEntity from "../dist/es/TextEntity";
import GeoPoint from "../dist/es/GeoPoint";
import AltitudeMode from "../dist/es/AltitudeMode";
import * as animation from "../dist/es/animation/animation";
import { TEXT_ENTRY_GETTERS } from "./helpers/text_entry";


function newScene()
{
    // 以下のテストは primitive を作らないので、glenv は参照されない
    return {
        glenv: {},
    };
}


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


function getPosition( entity )
{
    return entity.getPosition( new GeoPoint() );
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


function entryValues( entry )
{
    return {
        text:              entry.getText(),
        size:              entry.getSize(),
        font:              entry.getFont(),
        color:             Array.from( entry.getColor() ),
        stroke_color:      Array.from( entry.getStrokeColor() ),
        stroke_width:      entry.getStrokeWidth(),
        enable_stroke:     entry.getEnableStroke(),
        bg_color:          Array.from( entry.getBgColor() ),
        enable_background: entry.getEnableBackground(),
        pixel_offset:      Array.from( entry.getPixelOffset() ),
        position:          positionArray( entry.getPosition() ),
    };
}


describe( "TextEntity without a position", () => {

    test( "has no position, no bounds, no entry and an empty region", () => {
        const entity = new TextEntity( newScene() );

        const dst = new GeoPoint( 1, 2, 3 );
        expect( entity.getPosition( dst ) ).toBeNull();
        expect( positionArray( dst ) ).toEqual( [ 1, 2, 3 ] );
        expect( entity.getBounds().is_empty ).toBe( true );
        expect( entity.entries ).toHaveLength( 0 );

        const regions = entity.getPrimitiveProducer().createRegions();
        expect( regions ).toHaveLength( 1 );
        expect( regions[0]._num_points ).toBe( 0 );
    } );


    test( "accepts setters before the position is set", () => {
        const entity = new TextEntity( newScene() );

        expect( () => {
            entity.setText( "text" );
            entity.setFontSize( 30 );
            entity.setColor( [ 1, 0, 0 ] );
            entity.setEnableStroke( true );
            entity.setEnableBackground( true );
            entity.setPixelOffset( [ 1, 2 ] );
        } ).not.toThrow();

        expect( entity.text ).toBe( "text" );
        expect( entity.entries ).toHaveLength( 0 );
    } );


    test( "text defaults to an empty string", () => {
        expect( new TextEntity( newScene() ).text ).toBe( "" );
    } );


} );


describe( "TextEntity.setPosition", () => {

    test( "first call creates the entry and requests regions containing the point", () => {
        const entity = new TextEntity( newScene() );
        takeNeedToCreateRegions( entity );

        entity.setPosition( newPosition() );

        expect( positionArray( getPosition( entity ) ) ).toEqual( [ 139.7, 35.6, 12 ] );
        expect( entity.entries ).toHaveLength( 1 );
        expect( takeNeedToCreateRegions( entity ) ).toBe( true );
        expect( isDirty( entity ) ).toBe( true );

        const regions = entity.getPrimitiveProducer().createRegions();
        expect( regionPoints( regions[0] ) ).toEqual( [ 139.7, 35.6 ] );

        const bounds = entity.getBounds();
        expect( bounds.is_empty ).toBe( false );
        expect( positionArray( bounds.getSouthWest() ).slice( 0, 2 ) ).toEqual( [ 139.7, 35.6 ] );
        expect( positionArray( bounds.getNorthEast() ).slice( 0, 2 ) ).toEqual( [ 139.7, 35.6 ] );
    } );


    // 2 回目以降の setPosition で領域を作り直さないのは既知の不具合で、ここでは今の挙動を固定する
    test( "second call with another value marks dirty without requesting regions", () => {
        const entity = new TextEntity( newScene() );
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
        const entity = new TextEntity( newScene() );
        entity.setPosition( newPosition() );
        clearDirty( entity );

        entity.setPosition( new GeoPoint( 139.7, 35.6, 99 ) );

        expect( isDirty( entity ) ).toBe( true );
        expect( positionArray( entity.entries[0].getPosition() ) ).toEqual( [ 139.7, 35.6, 99 ] );
    } );


    test( "the same value does nothing", () => {
        const entity = new TextEntity( newScene() );
        entity.setPosition( newPosition() );
        takeNeedToCreateRegions( entity );
        clearDirty( entity );

        entity.setPosition( newPosition() );

        expect( isDirty( entity ) ).toBe( false );
        expect( takeNeedToCreateRegions( entity ) ).toBe( false );
    } );


    test( "keeps its own copy, so changing the argument afterwards does not move the entity", () => {
        const entity = new TextEntity( newScene() );
        const position = newPosition();

        entity.setPosition( position );
        position.longitude = 0;
        position.altitude  = 0;

        expect( positionArray( getPosition( entity ) ) ).toEqual( [ 139.7, 35.6, 12 ] );
        expect( positionArray( entity.entries[0].getPosition() ) ).toEqual( [ 139.7, 35.6, 12 ] );
    } );


    test( "getPosition writes into and returns dst, and changing dst does not move the entity", () => {
        const entity = new TextEntity( newScene() );
        entity.setPosition( newPosition() );
        clearDirty( entity );

        const dst = new GeoPoint();
        expect( entity.getPosition( dst ) ).toBe( dst );
        expect( positionArray( dst ) ).toEqual( [ 139.7, 35.6, 12 ] );

        dst.setFromArray( [ 1, 2, 3 ] );

        expect( positionArray( getPosition( entity ) ) ).toEqual( [ 139.7, 35.6, 12 ] );
        expect( positionArray( entity.entries[0].getPosition() ) ).toEqual( [ 139.7, 35.6, 12 ] );
        const bounds = entity.getBounds();
        expect( positionArray( bounds.getSouthWest() ).slice( 0, 2 ) ).toEqual( [ 139.7, 35.6 ] );
        expect( positionArray( bounds.getNorthEast() ).slice( 0, 2 ) ).toEqual( [ 139.7, 35.6 ] );
        expect( isDirty( entity ) ).toBe( false );
    } );


    test( "an altitude_mode set before the position does not throw", () => {
        const entity = new TextEntity( newScene() );

        expect( () => { entity.setAltitudeMode( AltitudeMode.CLAMP ); } ).not.toThrow();
        expect( () => entity.setPosition( newPosition() ) ).not.toThrow();
    } );

} );


describe( "TextEntity.setText", () => {

    test( "updates the text drawn by the entry and marks dirty only when it changes", () => {
        const entity = new TextEntity( newScene() );
        entity.setPosition( newPosition() );
        entity.setText( "a" );
        clearDirty( entity );

        entity.setText( "a" );
        expect( isDirty( entity ) ).toBe( false );

        entity.setText( "b" );
        expect( isDirty( entity ) ).toBe( true );
        expect( entity.text ).toBe( "b" );
        expect( entity.entries[0].getText() ).toBe( "b" );
    } );

} );


describe( "TextEntity color setters", () => {

    const color_setters = [
        [ "setColor",           "color" ],
        [ "setStrokeColor",     "stroke_color" ],
        [ "setBackgroundColor", "bg_color" ],
    ];

    test.each( color_setters )( "%s applies an alpha-only change and marks dirty", ( setter, property ) => {
        const entity = new TextEntity( newScene() );
        entity.setPosition( newPosition() );
        // 縁を描かないと縁の色は描く画像を変えない
        entity.setEnableStroke( true );
        entity[setter]( [ 1, 0, 0 ] );
        clearDirty( entity );

        entity[setter]( [ 1, 0, 0, 0.5 ] );

        expect( isDirty( entity ) ).toBe( true );
        expect( Array.from( entity.entries[0][ TEXT_ENTRY_GETTERS[property] ]() ) ).toEqual( [ 1, 0, 0, 0.5 ] );
    } );


    test.each( color_setters )( "%s stores an RGBA value unchanged", ( setter, property ) => {
        const entity = new TextEntity( newScene() );
        entity.setPosition( newPosition() );

        entity[setter]( [ 0.5, 0.5, 0.5, 0.5 ] );

        expect( Array.from( entity.entries[0][ TEXT_ENTRY_GETTERS[property] ]() ) ).toEqual( [ 0.5, 0.5, 0.5, 0.5 ] );
    } );


    test.each( color_setters )( "%s with an RGB value resets the alpha to one", ( setter, property ) => {
        const entity = new TextEntity( newScene() );
        entity.setPosition( newPosition() );
        entity[setter]( [ 1, 0, 0, 0.5 ] );

        entity[setter]( [ 1, 0, 0 ] );

        expect( Array.from( entity.entries[0][ TEXT_ENTRY_GETTERS[property] ]() ) ).toEqual( [ 1, 0, 0, 1 ] );
    } );


    test.each( color_setters )( "%s does not mark dirty when the same RGBA is set again", ( setter ) => {
        const entity = new TextEntity( newScene() );
        entity.setPosition( newPosition() );
        entity[setter]( [ 0.2, 0.4, 0.6, 0.5 ] );
        clearDirty( entity );

        entity[setter]( [ 0.2, 0.4, 0.6, 0.5 ] );

        expect( isDirty( entity ) ).toBe( false );
    } );

} );


describe( "TextEntity setter order", () => {

    const setters = [
        e => e.setText( "label" ),
        e => e.setFontStyle( "italic" ),
        e => e.setFontWeight( "bold" ),
        e => e.setFontSize( 30 ),
        e => e.setFontFamily( "serif" ),
        e => e.setColor( [ 1, 0, 0 ] ),
        e => e.setStrokeColor( [ 0, 1, 0 ] ),
        e => e.setStrokeLineWidth( 2 ),
        e => e.setEnableStroke( true ),
        e => e.setBackgroundColor( [ 0, 0, 1 ] ),
        e => e.setEnableBackground( true ),
        e => e.setPixelOffset( [ 3, 4 ] ),
    ];

    test( "the entry reads the same values whether setters run before or after setPosition", () => {
        const before = new TextEntity( newScene() );
        setters.forEach( set => set( before ) );
        before.setPosition( newPosition() );

        const after = new TextEntity( newScene() );
        after.setPosition( newPosition() );
        setters.slice().reverse().forEach( set => set( after ) );

        expect( entryValues( after.entries[0] ) ).toEqual( entryValues( before.entries[0] ) );
        expect( entryValues( before.entries[0] ) ).toEqual( {
            text:              "label",
            size:              30,
            font:              "italic normal bold 30px serif",
            color:             [ 1, 0, 0, 1 ],
            stroke_color:      [ 0, 1, 0, 1 ],
            stroke_width:      2,
            enable_stroke:     true,
            bg_color:          [ 0, 0, 1, 1 ],
            enable_background: true,
            pixel_offset:      [ 3, 4 ],
            position:          [ 139.7, 35.6, 12 ],
        } );
    } );


    test( "an entity without setters draws the default values", () => {
        const entity = new TextEntity( newScene() );
        entity.setPosition( newPosition() );

        expect( entryValues( entity.entries[0] ) ).toEqual( {
            text:              "",
            size:              TextEntity.DEFAULT_FONT_SIZE,
            font:              "normal normal normal " + TextEntity.DEFAULT_FONT_SIZE + "px " + TextEntity.DEFAULT_FONT_FAMILY,
            color:             Array.from( TextEntity.DEFAULT_COLOR ),
            stroke_color:      Array.from( TextEntity.DEFAULT_STROKE_COLOR ),
            stroke_width:      TextEntity.DEFAULT_STROKE_WIDTH,
            enable_stroke:     false,
            bg_color:          Array.from( TextEntity.DEFAULT_BG_COLOR ),
            enable_background: false,
            pixel_offset:      Array.from( TextEntity.DEFAULT_PIXEL_OFFSET ),
            position:          [ 139.7, 35.6, 12 ],
        } );
    } );

} );


describe( "TextEntity json", () => {

    test( "a single entry is drawn with the entry style over the top-level style", () => {
        const json = {
            entries: [
                { text: "A", position: [ 139.7, 35.6, 10 ], font_size: 30, color: [ 1, 0, 0 ], pixel_offset: [ 5, 6 ], id: "x" },
            ],
            font_size:    12,
            font_family:  "serif",
            color:        [ 0, 0, 1 ],
            stroke_width: 0.75,
            enable_bg:    true,
        };
        const entity = new TextEntity( newScene(), { json } );

        expect( entity.text ).toBe( "A" );
        expect( positionArray( getPosition( entity ) ) ).toEqual( [ 139.7, 35.6, 10 ] );
        expect( entity.entries ).toHaveLength( 1 );
        const entry = entity.entries[0];
        expect( entry.getSize() ).toBe( 30 );
        expect( entry.getFont() ).toBe( "normal normal normal 30px serif" );
        expect( Array.from( entry.getColor() ) ).toEqual( [ 1, 0, 0, 1 ] );
        expect( entry.getStrokeWidth() ).toBe( 0.75 );
        expect( entry.getEnableBackground() ).toBe( true );
        expect( Array.from( entry.getPixelOffset() ) ).toEqual( [ 5, 6 ] );
        expect( takeNeedToCreateRegions( entity ) ).toBe( true );
        expect( regionPoints( entity.getPrimitiveProducer().createRegions()[0] ) ).toEqual( [ 139.7, 35.6 ] );
    } );


    test( "zero and false in the entry are applied instead of falling back to the top-level values", () => {
        const json = {
            entries: [
                { text: "A", position: [ 139.7, 35.6, 10 ], stroke_width: 0, enable_stroke: false },
            ],
            stroke_width:  3,
            enable_stroke: true,
        };
        const entity = new TextEntity( newScene(), { json } );

        expect( entity.entries[0].getStrokeWidth() ).toBe( 0 );
        expect( entity.entries[0].getEnableStroke() ).toBe( false );
    } );


    test.each( [ "color", "stroke_color", "bg_color" ] )( "an entry %s with alpha is stored unchanged", property => {
        const json = {
            entries: [
                { text: "A", position: [ 139.7, 35.6, 10 ], [property]: [ 0.5, 0.5, 0.5, 0.5 ] },
            ],
        };
        const entity = new TextEntity( newScene(), { json } );

        expect( Array.from( entity.entries[0][ TEXT_ENTRY_GETTERS[property] ]() ) ).toEqual( [ 0.5, 0.5, 0.5, 0.5 ] );
    } );


    test.each( [ "color", "stroke_color", "bg_color" ] )( "an entry %s that differs from the top-level value only in alpha is applied", property => {
        const json = {
            entries: [
                { text: "A", position: [ 139.7, 35.6, 10 ], [property]: [ 1, 0, 0, 0.5 ] },
            ],
            [property]: [ 1, 0, 0 ],
        };
        const entity = new TextEntity( newScene(), { json } );

        expect( Array.from( entity.entries[0][ TEXT_ENTRY_GETTERS[property] ]() ) ).toEqual( [ 1, 0, 0, 0.5 ] );
    } );


    test( "the entry enable_bg is not applied", () => {
        const json = {
            entries: [
                { text: "A", position: [ 139.7, 35.6, 10 ], enable_bg: true },
            ],
        };
        const entity = new TextEntity( newScene(), { json } );

        expect( entity.entries[0].getEnableBackground() ).toBe( false );
    } );


    test( "only the last of several entries is used", () => {
        const json = {
            entries: [
                { text: "A", position: [ 139.7, 35.6, 10 ], font_size: 30 },
                { text: "B", position: [ 139.8, 35.7, 20 ], color: [ 1, 0, 0 ] },
                { text: "C", position: [ 139.9, 35.8, 30 ] },
            ],
        };
        const entity = new TextEntity( newScene(), { json } );

        expect( entity.entries ).toHaveLength( 1 );
        expect( entity.text ).toBe( "C" );
        expect( positionArray( getPosition( entity ) ) ).toEqual( [ 139.9, 35.8, 30 ] );
        expect( entity.entries[0].getSize() ).toBe( TextEntity.DEFAULT_FONT_SIZE );
        expect( Array.from( entity.entries[0].getColor() ) ).toEqual( Array.from( TextEntity.DEFAULT_COLOR ) );
    } );


    test( "a subclass whose setters read its own private fields can be created from json", () => {
        // 派生クラスの private フィールドは super() から戻るまで初期化されないので、
        // json の処理中に override した setter が呼ばれると TypeError になる
        class SubText extends TextEntity {
            #calls = 0;
            setText( text ) { this.#calls++; super.setText( text ); }
            setPosition( position ) { this.#calls++; super.setPosition( position ); }
            setFontStyle( style ) { this.#calls++; super.setFontStyle( style ); }
            setFontWeight( weight ) { this.#calls++; super.setFontWeight( weight ); }
            setFontSize( size ) { this.#calls++; super.setFontSize( size ); }
            setFontFamily( family ) { this.#calls++; super.setFontFamily( family ); }
            setColor( color ) { this.#calls++; super.setColor( color ); }
            setStrokeColor( color ) { this.#calls++; super.setStrokeColor( color ); }
            setStrokeLineWidth( width ) { this.#calls++; super.setStrokeLineWidth( width ); }
            setEnableStroke( enable ) { this.#calls++; super.setEnableStroke( enable ); }
            setBackgroundColor( color ) { this.#calls++; super.setBackgroundColor( color ); }
            setEnableBackground( enable ) { this.#calls++; super.setEnableBackground( enable ); }
            setPixelOffset( offset ) { this.#calls++; super.setPixelOffset( offset ); }
            get calls() { return this.#calls; }
        }
        const style = {
            font_style: "italic", font_weight: "bold", font_size: 30, font_family: "serif",
            color: [ 1, 0, 0 ], stroke_color: [ 0, 1, 0 ], stroke_width: 2, enable_stroke: true,
            bg_color: [ 0, 0, 1 ], pixel_offset: [ 5, 6 ],
        };
        const json = { ...style, enable_bg: true, entries: [ { text: "A", position: [ 139.7, 35.6, 10 ], ...style } ] };

        let entity;
        expect( () => { entity = new SubText( newScene(), { json } ); } ).not.toThrow();

        expect( entity.calls ).toBe( 0 );
        expect( entity.text ).toBe( "A" );
        expect( positionArray( getPosition( entity ) ) ).toEqual( [ 139.7, 35.6, 10 ] );
        const entry = entity.entries[0];
        expect( entry.getFont() ).toBe( "italic normal bold 30px serif" );
        expect( Array.from( entry.getColor() ) ).toEqual( [ 1, 0, 0, 1 ] );
        expect( Array.from( entry.getStrokeColor() ) ).toEqual( [ 0, 1, 0, 1 ] );
        expect( entry.getStrokeWidth() ).toBe( 2 );
        expect( entry.getEnableStroke() ).toBe( true );
        expect( Array.from( entry.getBgColor() ) ).toEqual( [ 0, 0, 1, 1 ] );
        expect( entry.getEnableBackground() ).toBe( true );
        expect( Array.from( entry.getPixelOffset() ) ).toEqual( [ 5, 6 ] );
    } );


    test( "an empty entries array creates no entry and applies the top-level style", () => {
        const entity = new TextEntity( newScene(), { json: { entries: [], font_size: 20 } } );

        expect( entity.entries ).toHaveLength( 0 );
        expect( getPosition( entity ) ).toBeNull();
        expect( entity.text_parent_props.font_size ).toBe( 20 );
    } );

} );


describe( "TextEntity animation", () => {

    test( "supports position, the style parameters and text", () => {
        const entity = new TextEntity( newScene() );
        const ids = entity.animation.enumSupportedParameters().map( p => p.id );

        expect( ids ).toEqual( [
            "position",
            "font_style", "font_weight", "font_size", "color", "stroke_color", "stroke_width",
            "text",
        ] );
    } );


    test( "position bound on the entity updates the entity position", () => {
        const entity = new TextEntity( newScene() );

        bindConstant( entity.animation, "position", "vector3", [ 139.1, 35.2, 3 ] );

        expect( positionArray( getPosition( entity ) ) ).toEqual( [ 139.1, 35.2, 3 ] );
        expect( entity.entries ).toHaveLength( 1 );
    } );


    test( "text bound on the entity updates the entity text", () => {
        const entity = new TextEntity( newScene() );

        bindConstant( entity.animation, "text", "string", "animated" );

        expect( entity.text ).toBe( "animated" );
    } );


    test( "recursive unbinding does not throw", () => {
        const entity = new TextEntity( newScene() );
        bindConstant( entity.animation, "position", "vector3", [ 139.1, 35.2, 3 ] );

        expect( () => entity.animation.unbindAllRecursively() ).not.toThrow();
        expect( entity.animation.isBound( "position" ) ).toBe( false );
    } );

} );


describe( "TextEntity removed API", () => {

    test.each( [ "addText", "num_entries", "getEntry", "getEntryById", "removeEntry" ] )( "%s is undefined", name => {
        expect( new TextEntity( newScene() )[name] ).toBeUndefined();
    } );

} );
