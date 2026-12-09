// TextEntity の setter が数値の範囲外・NaN・Infinity を検査せずに保持し、描画の準備で描画を壊す値だけを既定値に置き換える
// (位置が使えなければ描かない) ことと、描画の準備で出すログを検証する。
//
// Layout・LItem・RowLayout は本物を動かし、WebGL に触る Texture・Mesh・マテリアルだけを差し替える。
import TextEntity from "../dist/es/TextEntity";
import GeoPoint from "../dist/es/GeoPoint";
import AltitudeMode from "../dist/es/AltitudeMode";
import TextMaterial from "../dist/es/TextMaterial";
import SimpleTextMaterial from "../dist/es/SimpleTextMaterial";
import Texture from "../dist/es/Texture";
import { withLogger, collectLogs } from "./helpers/logs";
import { TEXT_ENTRY_GETTERS } from "./helpers/text_entry";

jest.mock( "../dist/es/Texture", () => {
    class Texture {
        constructor( glenv, canvas ) { this.canvas = canvas; Texture.created++; }
        dispose() {}
    }
    Texture.Usage = { SIMPLETEXT: "SIMPLETEXT", TEXT: "TEXT" };
    Texture.created = 0;
    return { __esModule: true, default: Texture };
} );

jest.mock( "../dist/es/Mesh", () => {
    class Mesh {
        constructor( glenv, data ) { this.data = data; }
        dispose() {}
    }
    return { __esModule: true, default: Mesh };
} );

jest.mock( "../dist/es/TextMaterial", () => ( { __esModule: true, default: class TextMaterial {} } ) );
jest.mock( "../dist/es/SimpleTextMaterial", () => ( { __esModule: true, default: class SimpleTextMaterial {} } ) );


// RenderStage.RenderTarget は const enum で実体が dist に残らない (値はこの文字列)。
const SCENE_STAGE = { getRenderTarget: () => "SCENE" };
const RID_STAGE   = { getRenderTarget: () => "RID" };

const WIDE_TEXT = "WIDE";

/** 描画に使った font と文字 */
let fill_texts;

/** 縁を描いた文字 */
let stroke_texts;

/** canvas が受け付けない font (この font の代入は無視する) */
let rejected_fonts;

let original_get_context;

/** デバイスの上限 max_texture_dimension_2d */
let max_texture_size;

/** canvas が既定の形に直列化して読み戻す font (実際のブラウザは既定値の normal や 400 を省く) */
const SERIALIZED_FONTS = new Map( [
    [ "italic normal bold 16px sans-serif", "italic bold 16px sans-serif" ],
] );

beforeEach( () => {
    original_get_context = HTMLCanvasElement.prototype.getContext;
    fill_texts = [];
    stroke_texts = [];
    rejected_fonts = new Set();
    max_texture_size = 16384;

    HTMLCanvasElement.prototype.getContext = function () {
        let font = "10px sans-serif";
        return {
            canvas: this,
            get font() { return font; },
            set font( value ) { if ( !rejected_fonts.has( value ) ) font = SERIALIZED_FONTS.get( value ) ?? value; },
            measureText: text => ( { width: text === WIDE_TEXT ? 5000 : 10 } ),
            fillText( text ) { fill_texts.push( { text, font } ); },
            strokeText( text ) { stroke_texts.push( text ); },
            fillRect() {},
        };
    };
} );

afterEach( () => {
    HTMLCanvasElement.prototype.getContext = original_get_context;
} );


function newScene()
{
    const viewer = withLogger( { material_cache: {}, getElevations() {} } );
    // 描画を壊す値のログを、出力を抑えるために受ける
    collectLogs( viewer );
    const glenv = { device: { get limits() { return { max_texture_dimension_2d: max_texture_size }; } } };
    return { glenv, viewer, log( error, source ) { viewer.log( error, source ); } };
}


function newEntity()
{
    return newLoggedEntity().entity;
}


function newLoggedEntity()
{
    const scene  = newScene();
    const logs   = collectLogs( scene.viewer );
    const entity = new TextEntity( scene );
    entity.setText( "A" );
    entity.setPosition( new GeoPoint( 139.7, 35.6, 12 ) );
    return { entity, logs };
}


function logSummary( logs )
{
    return logs.map( item => [ item.level, item.code, item.source, item.feature ] );
}


function primitives( entity, stage = SCENE_STAGE )
{
    return entity.getPrimitiveProducer().getPrimitives( stage );
}


/** 描き直させる */
function markDirty( entity )
{
    entity.getPrimitiveProducer().onChangeParentProperty();
}


describe( "TextEntity setters copy the given values", () => {

    test( "a typed array rewritten and passed again changes the value", () => {
        const entity = newEntity();
        const offset = new Float64Array( [ 1, 2 ] );
        entity.setPixelOffset( offset );
        expect( Array.from( entity.entries[0].getPixelOffset() ) ).toEqual( [ 1, 2 ] );

        offset[0] = 5;
        entity.setPixelOffset( offset );

        expect( Array.from( entity.entries[0].getPixelOffset() ) ).toEqual( [ 5, 2 ] );
    } );


    test( "an alpha-only change of the color is applied", () => {
        const entity = newEntity();
        entity.setColor( [ 1, 0, 0 ] );
        entity.setColor( [ 1, 0, 0, 0.5 ] );
        expect( Array.from( entity.entries[0].getColor() ) ).toEqual( [ 1, 0, 0, 0.5 ] );
    } );

} );


describe( "TextEntity position that cannot be drawn", () => {

    test.each( [
        [ "a NaN longitude",       new GeoPoint( NaN, 35.6, 0 ) ],
        [ "an infinite latitude",  new GeoPoint( 139.7, Infinity, 0 ) ],
        [ "a NaN altitude",        new GeoPoint( 139.7, 35.6, NaN ) ],
    ] )( "%s draws nothing for SCENE and RID and gives empty bounds", ( name, position ) => {
        const entity = newEntity();
        primitives( entity );

        entity.setPosition( position );

        expect( primitives( entity, SCENE_STAGE ) ).toEqual( [] );
        expect( primitives( entity, RID_STAGE ) ).toEqual( [] );
        expect( entity.getBounds().is_empty ).toBe( true );
    } );


    test( "a valid position after an invalid one requests the regions and draws", () => {
        const entity = new TextEntity( newScene() );
        entity.setText( "A" );
        const producer = entity.getPrimitiveProducer();
        producer.checkToCreateRegions();

        entity.setPosition( new GeoPoint( NaN, 35.6, 12 ) );
        producer.checkToCreateRegions();
        expect( producer.createRegions()[0]._num_points ).toBe( 0 );
        expect( primitives( entity ) ).toEqual( [] );

        expect( () => entity.setPosition( new GeoPoint( 139.7, 35.6, 12 ) ) ).not.toThrow();

        expect( producer.checkToCreateRegions() ).toBe( true );
        expect( producer.createRegions()[0]._num_points ).toBe( 1 );
        expect( primitives( entity ) ).toHaveLength( 1 );
        expect( primitives( entity, RID_STAGE ) ).toHaveLength( 1 );
    } );

} );


describe( "TextEntity values that would break drawing are replaced", () => {

    test.each( [ NaN, -1, Infinity ] )( "font size %p is drawn with the default size", size => {
        const entity = newEntity();
        entity.setFontSize( size );

        expect( primitives( entity ) ).toHaveLength( 1 );
        expect( entity.entries[0].getSize() ).toBe( TextEntity.DEFAULT_FONT_SIZE );
        expect( fill_texts[0].font ).toBe( "normal normal normal " + TextEntity.DEFAULT_FONT_SIZE + "px sans-serif" );
    } );


    test.each( [
        [ "setColor",           "color",        TextEntity.DEFAULT_COLOR ],
        [ "setStrokeColor",     "stroke_color", TextEntity.DEFAULT_STROKE_COLOR ],
        [ "setBackgroundColor", "bg_color",     TextEntity.DEFAULT_BG_COLOR ],
    ] )( "%s with an unusable value draws the default color", ( setter, property, default_color ) => {
        for ( const value of [ [ 1, 0, NaN ], [ Infinity, 0, 0 ], [ 1, 0, 0, NaN ], [ 1e40, 0, 0 ] ] ) {
            const entity = newEntity();
            entity.setEnableStroke( true );
            entity.setEnableBackground( true );
            entity[setter]( value );

            expect( primitives( entity ) ).toHaveLength( 1 );
            expect( Array.from( entity.entries[0][ TEXT_ENTRY_GETTERS[property] ]() ) ).toEqual( Array.from( default_color ) );
        }
    } );


    test.each( [
        [ "setColor",           "color",        "DEFAULT_COLOR",        [ NaN, 0, 0 ] ],
        [ "setStrokeColor",     "stroke_color", "DEFAULT_STROKE_COLOR", [ NaN, 0, 0 ] ],
        [ "setBackgroundColor", "bg_color",     "DEFAULT_BG_COLOR",     [ NaN, 0, 0 ] ],
        [ "setPixelOffset",     "pixel_offset", "DEFAULT_PIXEL_OFFSET", [ NaN, 0 ] ],
    ] )( "%s with an unusable value is drawn with the initial default even after the application rewrites the public default", ( setter, property, default_name, value ) => {
        const default_value = TextEntity[default_name];
        const initial = Array.from( default_value );
        const entity = newEntity();
        entity.setEnableStroke( true );
        entity.setEnableBackground( true );
        entity[setter]( value );

        try {
            default_value[0] = 0.25;
            expect( primitives( entity ) ).toHaveLength( 1 );
            expect( Array.from( entity.entries[0][ TEXT_ENTRY_GETTERS[property] ]() ) ).toEqual( initial );
        }
        finally {
            default_value[0] = initial[0];
        }
    } );


    test( "a simple text with an unusable color puts the default color into the vertices", () => {
        const entity = newEntity();
        entity.setColor( [ NaN, 0, 0 ] );

        const [ primitive ] = primitives( entity );
        const { vtype, vertices } = primitive.mesh.data;
        const stride = vtype.reduce( ( sum, attrib ) => sum + attrib.size, 0 );
        expect( vertices.length % stride ).toBe( 0 );
        expect( vertices.every( Number.isFinite ) ).toBe( true );
    } );


    test( "a color and a pixel offset that overflow float32 put finite float32 values into the vertices", () => {
        const entity = newEntity();
        entity.setColor( [ 1e40, 0, 0 ] );
        entity.setPixelOffset( [ 0, -1e40 ] );

        const [ primitive ] = primitives( entity );
        expect( Array.from( new Float32Array( primitive.mesh.data.vertices ) ).every( Number.isFinite ) ).toBe( true );
    } );


    test.each( [ [ [ 1, NaN ] ], [ [ Infinity, 0 ] ], [ [ 1e40, 0 ] ] ] )( "pixel offset %p is drawn at [0, 0]", offset => {
        const entity = newEntity();
        entity.setPixelOffset( offset );

        expect( primitives( entity ) ).toHaveLength( 1 );
        expect( Array.from( entity.entries[0].getPixelOffset() ) ).toEqual( [ 0, 0 ] );
    } );


    test( "a font that canvas does not accept is drawn with the default style, weight and family", () => {
        rejected_fonts.add( "normal normal normal 20px 'bad" );
        const entity = newEntity();
        entity.setFontSize( 20 );
        entity.setFontFamily( "'bad" );

        expect( primitives( entity ) ).toHaveLength( 1 );
        expect( entity.entries[0].getFont() ).toBe( "normal normal normal 20px sans-serif" );
        expect( fill_texts[0].font ).toBe( "normal normal normal 20px sans-serif" );
    } );


    test( "a font that canvas accepts is used as built even when canvas serializes it in a shorter form", () => {
        const entity = newEntity();
        entity.setFontStyle( "italic" );
        entity.setFontWeight( "bold" );

        expect( primitives( entity ) ).toHaveLength( 1 );
        expect( entity.entries[0].getFont() ).toBe( "italic normal bold 16px sans-serif" );
    } );


    test( "drawing again after a dirty flag does not throw", () => {
        const entity = newEntity();
        entity.setFontSize( NaN );
        entity.setColor( [ NaN, 0, 0 ] );
        entity.setPixelOffset( [ NaN, 0 ] );
        primitives( entity );
        markDirty( entity );

        expect( () => primitives( entity ) ).not.toThrow();
        expect( primitives( entity ) ).toHaveLength( 1 );
    } );

} );


describe( "TextEntity values that are drawn as they are", () => {

    test( "font size 0 is kept", () => {
        const entity = newEntity();
        entity.setFontSize( 0 );

        expect( primitives( entity ) ).toHaveLength( 1 );
        expect( entity.entries[0].getSize() ).toBe( 0 );
    } );


    test.each( [ NaN, -1, Infinity, -Infinity ] )( "stroke width %p draws the stroke with the default width", width => {
        const entity = newEntity();
        entity.setEnableStroke( true );
        entity.setStrokeLineWidth( width );

        expect( primitives( entity ) ).toHaveLength( 1 );
        expect( entity.entries[0].getStrokeWidth() ).toBe( TextEntity.DEFAULT_STROKE_WIDTH );
        expect( entity.entries[0].getEnableStroke() ).toBe( true );
        expect( fill_texts ).toHaveLength( 1 );
        expect( stroke_texts ).toHaveLength( 1 );
    } );


    test( "an unusable stroke width is logged once until a usable one is drawn", () => {
        const entity = newEntity();
        const logs = collectLogs( entity.scene.viewer );
        const summary = () => logs.map( item => [ item.code, item.level, item.source, item.feature, item.target ] );
        const warning = [ "invalid_value", "warning", "entity", "TextEntity.setStrokeLineWidth()", entity ];
        entity.setEnableStroke( true );

        entity.setStrokeLineWidth( -1 );
        primitives( entity );
        expect( summary() ).toEqual( [ warning ] );
        expect( logs[0].message ).toContain( String( TextEntity.DEFAULT_STROKE_WIDTH ) );

        entity.setStrokeLineWidth( NaN );
        primitives( entity );
        expect( summary() ).toEqual( [ warning ] );

        entity.setStrokeLineWidth( 2 );
        primitives( entity );
        expect( summary() ).toEqual( [ warning ] );

        entity.setStrokeLineWidth( -Infinity );
        primitives( entity );
        expect( summary() ).toEqual( [ warning, warning ] );
    } );


    test.each( [ 0, 3 ] )( "stroke width %p is used as it is without a log", width => {
        const { entity, logs } = newLoggedEntity();
        entity.setEnableStroke( true );
        entity.setStrokeLineWidth( width );

        expect( primitives( entity ) ).toHaveLength( 1 );
        expect( entity.entries[0].getStrokeWidth() ).toBe( width );
        expect( logs ).toHaveLength( 0 );
    } );


    test( "a positive stroke width that rounds to 0 in the canvas line width is kept and not stroked", () => {
        const { entity, logs } = newLoggedEntity();
        entity.setEnableStroke( true );
        entity.setStrokeLineWidth( 1e-46 );

        expect( primitives( entity ) ).toHaveLength( 1 );
        expect( entity.text_parent_props.stroke_width ).toBe( 1e-46 );
        expect( entity.entries[0].getStrokeWidth() ).toBe( 1e-46 );
        expect( entity.entries[0].getEnableStroke() ).toBe( false );
        expect( stroke_texts ).toHaveLength( 0 );
        expect( logs ).toHaveLength( 0 );
    } );


    test( "the smallest stroke width whose canvas line width stays positive in float32 is stroked", () => {
        const entity = newEntity();
        entity.setEnableStroke( true );
        entity.setStrokeLineWidth( 1e-45 );

        expect( primitives( entity ) ).toHaveLength( 1 );
        expect( entity.entries[0].getEnableStroke() ).toBe( true );
        expect( stroke_texts ).toHaveLength( 1 );
    } );


    test( "a stroke width that rounds to 0 in float32 is stroked when its canvas line width does not", () => {
        const entity = newEntity();
        entity.setEnableStroke( true );
        entity.setStrokeLineWidth( 5e-46 );

        expect( primitives( entity ) ).toHaveLength( 1 );
        expect( entity.entries[0].getEnableStroke() ).toBe( true );
        expect( stroke_texts ).toHaveLength( 1 );
    } );

} );


describe( "TextEntity stroke changes that do not change the drawn image", () => {

    /** 描画データを作り、その Texture と Mesh を返す */
    function drawn( entity )
    {
        const [ primitive ] = primitives( entity );
        return { image: primitive.properties.image, mesh: primitive.mesh };
    }


    test.each( [
        [ "enabled with width 0",  true,  0 ],
        [ "disabled",              false, 2 ],
        [ "disabled with width 0", false, 0 ],
    ] )( "a stroke %s reuses the texture and the mesh when the stroke color changes", ( _name, enable, width ) => {
        const entity = newEntity();
        entity.setEnableStroke( enable );
        entity.setStrokeLineWidth( width );
        const before = drawn( entity );
        const texture_count = Texture.created;

        entity.setStrokeColor( [ 1, 0, 0 ] );

        expect( drawn( entity ) ).toEqual( before );
        expect( drawn( entity ).mesh ).toBe( before.mesh );
        expect( Texture.created ).toBe( texture_count );
        expect( Array.from( entity.entries[0].getStrokeColor() ) ).toEqual( [ 1, 0, 0, 1 ] );
    } );


    test.each( [ 0, 1e-46 ] )( "enabling or disabling a stroke of width %p reuses the texture and the mesh", width => {
        const entity = newEntity();
        entity.setStrokeLineWidth( width );
        const before = drawn( entity );
        const texture_count = Texture.created;

        entity.setEnableStroke( true );
        expect( drawn( entity ).mesh ).toBe( before.mesh );
        expect( entity.text_parent_props.enable_stroke ).toBe( true );

        entity.setEnableStroke( false );
        expect( drawn( entity ).mesh ).toBe( before.mesh );
        expect( Texture.created ).toBe( texture_count );
    } );


    test( "changing the stroke width of a disabled stroke reuses the texture and the mesh", () => {
        const entity = newEntity();
        const before = drawn( entity );

        entity.setStrokeLineWidth( 3 );

        expect( drawn( entity ).mesh ).toBe( before.mesh );
        expect( entity.entries[0].getStrokeWidth() ).toBe( 3 );
    } );


    test( "a stroke that becomes drawn or stops being drawn rebuilds the texture and the mesh", () => {
        const entity = newEntity();
        entity.setEnableStroke( true );
        entity.setStrokeLineWidth( 0 );
        const no_stroke = drawn( entity );

        entity.setStrokeLineWidth( 2 );
        const stroked = drawn( entity );
        expect( stroked.mesh ).not.toBe( no_stroke.mesh );
        expect( stroke_texts ).toHaveLength( 1 );

        entity.setStrokeLineWidth( 0 );
        expect( drawn( entity ).mesh ).not.toBe( stroked.mesh );
        expect( stroke_texts ).toHaveLength( 1 );
    } );


    test( "changing the color of a drawn stroke rebuilds the texture and the mesh", () => {
        const entity = newEntity();
        entity.setEnableStroke( true );
        entity.setStrokeLineWidth( 2 );
        const before = drawn( entity );

        entity.setStrokeColor( [ 1, 0, 0 ] );

        expect( drawn( entity ).mesh ).not.toBe( before.mesh );
        expect( stroke_texts ).toHaveLength( 2 );
    } );


    test( "a stroke color that cannot be drawn reuses the texture and the mesh while the stroke is not drawn", () => {
        const entity = newEntity();
        const before = drawn( entity );

        entity.setStrokeColor( [ NaN, 0, 0 ] );

        expect( drawn( entity ).mesh ).toBe( before.mesh );
    } );


    test( "a text color change of a drawn stroke rebuilds, and the stroke stops being drawn after it", () => {
        const entity = newEntity();
        entity.setEnableStroke( true );
        entity.setStrokeLineWidth( 2 );
        const stroked = drawn( entity );

        entity.setColor( [ 1, 0, 0 ] );
        const recolored = drawn( entity );
        expect( recolored.mesh ).not.toBe( stroked.mesh );

        entity.setStrokeLineWidth( 0 );
        expect( drawn( entity ).mesh ).not.toBe( recolored.mesh );
        expect( stroke_texts ).toHaveLength( 2 );
    } );


    test.each( [ NaN, -1 ] )( "setting the same stroke width %p again reuses the texture and the mesh", width => {
        const entity = newEntity();
        entity.setEnableStroke( true );
        entity.setStrokeLineWidth( width );
        const before = drawn( entity );
        const texture_count = Texture.created;

        entity.setStrokeLineWidth( width );

        expect( drawn( entity ).mesh ).toBe( before.mesh );
        expect( Texture.created ).toBe( texture_count );
    } );


    test( "setting the font size NaN again reuses the texture and the mesh", () => {
        const entity = newEntity();
        entity.setFontSize( NaN );
        const before = drawn( entity );
        const texture_count = Texture.created;

        entity.setFontSize( NaN );

        expect( drawn( entity ).mesh ).toBe( before.mesh );
        expect( Texture.created ).toBe( texture_count );
    } );


    test( "setting a stroke width of -0 after 0 reuses the texture and the mesh", () => {
        const entity = newEntity();
        entity.setEnableStroke( true );
        entity.setStrokeLineWidth( 0 );
        const before = drawn( entity );

        entity.setStrokeLineWidth( -0 );

        expect( drawn( entity ).mesh ).toBe( before.mesh );
    } );


    test( "a stroke change with a pending rebuild still rebuilds", () => {
        const entity = newEntity();
        const before = drawn( entity );

        entity.setText( "B" );
        entity.setStrokeColor( [ 1, 0, 0 ] );

        expect( drawn( entity ).mesh ).not.toBe( before.mesh );
        expect( fill_texts.at( -1 ).text ).toBe( "B" );
    } );

} );


describe( "TextEntity wider than the texture limit", () => {

    test( "draws nothing for SCENE and RID, and draws again when the text fits", () => {
        const entity = newEntity();
        expect( primitives( entity ) ).toHaveLength( 1 );
        expect( primitives( entity, RID_STAGE ) ).toHaveLength( 1 );

        entity.setText( WIDE_TEXT );
        expect( primitives( entity, SCENE_STAGE ) ).toEqual( [] );
        expect( primitives( entity, RID_STAGE ) ).toEqual( [] );

        entity.setText( "A" );
        expect( primitives( entity, SCENE_STAGE ) ).toHaveLength( 1 );
        expect( primitives( entity, RID_STAGE ) ).toHaveLength( 1 );
    } );

} );


describe( "TextEntity background", () => {

    test.each( [
        [ 0.5, "translucent", true ],
        [ 1,   "opaque",      false ],
    ] )( "a background with alpha %p is drawn in the %s pass", ( alpha, _pass, translucent ) => {
        const { default: ActualTextMaterial } = jest.requireActual( "../dist/es/TextMaterial" );
        const entity = newEntity();
        entity.setEnableBackground( true );
        entity.setBackgroundColor( [ 0.4, 0.4, 0.4, alpha ] );

        const [ primitive ] = primitives( entity );
        expect( primitive.material ).toBeInstanceOf( TextMaterial );
        expect( ActualTextMaterial.prototype.isTranslucent.call( primitive.material, SCENE_STAGE, primitive ) ).toBe( translucent );
    } );

    test.each( [ 0.5, 1 ] )( "a background with alpha %p is drawn in the opaque pass for picking, which writes the depth", alpha => {
        const { default: ActualTextMaterial } = jest.requireActual( "../dist/es/TextMaterial" );
        const entity = newEntity();
        entity.setEnableBackground( true );
        entity.setBackgroundColor( [ 0.4, 0.4, 0.4, alpha ] );

        const [ primitive ] = primitives( entity, RID_STAGE );
        expect( primitive.material ).toBeInstanceOf( TextMaterial );
        expect( ActualTextMaterial.prototype.isTranslucent.call( primitive.material, RID_STAGE, primitive ) ).toBe( false );
    } );

} );


describe( "TextEntity without background", () => {

    test.each( [
        [ "plain",       false, SimpleTextMaterial, "../dist/es/SimpleTextMaterial" ],
        [ "stroke-only", true,  TextMaterial,       "../dist/es/TextMaterial" ],
    ] )( "%s text is drawn in the translucent pass and picked in the opaque pass, which writes the depth",
         ( _name, stroke, material_class, material_path ) => {
        const { default: ActualMaterial } = jest.requireActual( material_path );
        const entity = newEntity();
        entity.setEnableStroke( stroke );

        const [ primitive ] = primitives( entity );
        expect( primitive.material ).toBeInstanceOf( material_class );
        expect( ActualMaterial.prototype.isTranslucent.call( primitive.material, SCENE_STAGE, primitive ) ).toBe( true );

        const [ pick_primitive ] = primitives( entity, RID_STAGE );
        expect( pick_primitive.material ).toBeInstanceOf( material_class );
        expect( ActualMaterial.prototype.isTranslucent.call( pick_primitive.material, RID_STAGE, pick_primitive ) ).toBe( false );
    } );

} );


describe( "TextEntity setters that take an enumerated value", () => {

    test.each( [
        [ "setAltitudeMode", "altitude_mode", AltitudeMode.RELATIVE, [ 3, -1, 0.5, "clamp", undefined, Object.create( null ) ] ],
        [ "setFontStyle",    "font_style",    "italic",              [ "bold", "", null, 1, Symbol( "s" ) ] ],
        [ "setFontWeight",   "font_weight",   "bold",                [ "400", "italic", null, 700, Symbol( "s" ) ] ],
    ] )( "%s throws RangeError for a value outside the enumeration and keeps the previous value", ( setter, property, valid, invalids ) => {
        const entity = newEntity();
        entity[setter]( valid );
        primitives( entity );
        const read = () => property === "altitude_mode" ? entity.altitude_mode : entity.text_parent_props[property];

        for ( const value of invalids ) {
            expect( () => entity[setter]( value ) ).toThrow( RangeError );
            expect( read() ).toBe( valid );
            expect( entity.getPrimitiveProducer()._dirty ).toBe( false );
        }
    } );

} );


describe( "TextEntity json", () => {

    test( "entries that is not an array creates an entity without a text and a position", () => {
        let entity;
        expect( () => { entity = new TextEntity( newScene(), { json: { entries: "x", font_size: 20 } } ); } ).not.toThrow();
        expect( entity.getPosition( new GeoPoint() ) ).toBeNull();
        expect( entity.entries ).toHaveLength( 0 );
    } );


    test.each( [
        [ "without a position",         {} ],
        [ "with an undefined position", { position: undefined } ],
    ] )( "an entry %s is loaded with a warning and is not drawn", ( _name, position ) => {
        const scene = newScene();
        const logs  = collectLogs( scene.viewer );
        let entity;
        const json = { font_size: 20, entries: [ { text: "A", color: [ 1, 0, 0 ], ...position } ] };

        expect( () => { entity = new TextEntity( scene, { json } ); } ).not.toThrow();

        expect( entity.getPosition( new GeoPoint() ) ).toBeNull();
        expect( entity.text ).toBe( "A" );
        expect( entity.text_parent_props.font_size ).toBe( 20 );
        expect( Array.from( entity.text_parent_props.color ) ).toEqual( [ 1, 0, 0, 1 ] );
        expect( nullWarnings( logs ) ).toEqual( [ [ "warning", "invalid_value", "entity", "position", entity ] ] );
        expect( logs[0].message ).toBe( "position undefined of the entry is not an array; the entity is not drawn" );
        expect( primitives( entity, SCENE_STAGE ) ).toEqual( [] );
        expect( primitives( entity, RID_STAGE ) ).toEqual( [] );
    } );


    test.each( [ Float64Array, Float32Array ] )( "an entry position given as a %p is drawn at that position", array_type => {
        const entity = new TextEntity( newScene(), { json: { entries: [ { text: "A", position: new array_type( [ 139.5, 35.5, 12 ] ) } ] } } );
        const position = entity.getPosition( new GeoPoint() );

        expect( [ position.longitude, position.latitude, position.altitude ] ).toEqual( [ 139.5, 35.5, 12 ] );
        expect( primitives( entity ) ).toHaveLength( 1 );
    } );


    test( "an entry whose position is null is loaded without a position and logged once", () => {
        const scene = newScene();
        const logs  = collectLogs( scene.viewer );
        let entity;
        expect( () => { entity = new TextEntity( scene, { json: { entries: [ { text: "A", position: null } ] } } ); } ).not.toThrow();
        expect( entity.getPosition( new GeoPoint() ) ).toBeNull();
        expect( primitives( entity ) ).toEqual( [] );
        expect( nullWarnings( logs ) ).toEqual( [ [ "warning", "invalid_value", "entity", "position", entity ] ] );
        expect( logs[0].message ).toBe( "position null in json is not an array; it is ignored" );
    } );


    test( "only the last entry, which is the one used, is checked for a position and a text", () => {
        const scene = newScene();
        const logs  = collectLogs( scene.viewer );
        const entity = new TextEntity( scene, { json: { entries: [ { font_size: 30 }, { text: "B", position: [ 139.7, 35.6, 12 ] } ] } } );

        expect( entity.text ).toBe( "B" );
        expect( entity.getPosition( new GeoPoint() ) ).not.toBeNull();
        expect( logs ).toEqual( [] );

        const scene2 = newScene();
        const logs2  = collectLogs( scene2.viewer );
        const entity2 = new TextEntity( scene2, { json: { entries: [ { text: "A", position: [ 139.7, 35.6, 12 ] }, { text: "B" } ] } } );

        expect( entity2.getPosition( new GeoPoint() ) ).toBeNull();
        expect( nullWarnings( logs2 ) ).toEqual( [ [ "warning", "invalid_value", "entity", "position", entity2 ] ] );
    } );


    test.each( [
        [ "without a text",         {} ],
        [ "with an undefined text", { text: undefined } ],
    ] )( "an entry %s keeps the empty text with a warning", ( _name, text ) => {
        const scene = newScene();
        const logs  = collectLogs( scene.viewer );
        let entity;
        const json = { font_size: 20, entries: [ { position: [ 139.7, 35.6, 12 ], ...text } ] };

        expect( () => { entity = new TextEntity( scene, { json } ); } ).not.toThrow();

        expect( entity.text ).toBe( "" );
        expect( entity.text_parent_props.font_size ).toBe( 20 );
        expect( entity.getPosition( new GeoPoint() ) ).not.toBeNull();
        expect( nullWarnings( logs ) ).toEqual( [ [ "warning", "invalid_value", "entity", "text", entity ] ] );
        expect( logs[0].message ).toBe( "text undefined of the entry is not a string; the text is empty" );
        primitives( entity );
        expect( fill_texts.map( item => item.text ) ).not.toContain( "undefined" );
    } );


    test( "a null entry is ignored with a single warning and the top-level style is kept", () => {
        const scene = newScene();
        const logs  = collectLogs( scene.viewer );
        let entity;
        expect( () => { entity = new TextEntity( scene, { json: { font_size: 20, entries: [ null ] } } ); } ).not.toThrow();

        expect( entity.text ).toBe( "" );
        expect( entity.getPosition( new GeoPoint() ) ).toBeNull();
        expect( entity.entries ).toHaveLength( 0 );
        expect( entity.text_parent_props.font_size ).toBe( 20 );
        expect( nullWarnings( logs ) ).toEqual( [ [ "warning", "invalid_value", "entity", "entries", entity ] ] );
        expect( logs[0].message ).toBe( "entries[0] null in json is not an object; it is ignored" );
        expect( primitives( entity ) ).toEqual( [] );
    } );


    test( "an entry without a text and a position logs a warning for each", () => {
        const scene = newScene();
        const logs  = collectLogs( scene.viewer );
        const entity = new TextEntity( scene, { json: { entries: [ {} ] } } );

        expect( nullWarnings( logs ) ).toEqual( [
            [ "warning", "invalid_value", "entity", "text", entity ],
            [ "warning", "invalid_value", "entity", "position", entity ],
        ] );
    } );


    // json のキー、json に書く使える値、その値が反映されたかを読む関数
    const STYLE_KEYS = [
        [ "font_style",    "italic",             e => e.text_parent_props.font_style ],
        [ "font_weight",   "bold",               e => e.text_parent_props.font_weight ],
        [ "font_size",     20,                   e => e.text_parent_props.font_size ],
        [ "font_family",   "serif",              e => e.text_parent_props.font_family ],
        [ "color",         [ 1, 0, 0, 1 ],       e => Array.from( e.text_parent_props.color ) ],
        [ "stroke_color",  [ 0, 1, 0, 1 ],       e => Array.from( e.text_parent_props.stroke_color ) ],
        [ "stroke_width",  2,                    e => e.text_parent_props.stroke_width ],
        [ "enable_stroke", true,                 e => e.text_parent_props.enable_stroke ],
        [ "bg_color",      [ 0, 0, 1, 1 ],       e => Array.from( e.text_parent_props.bg_color ) ],
        [ "pixel_offset",  [ 3, 4 ],             e => Array.from( e.text_parent_props.pixel_offset ) ],
    ];

    function nullWarnings( logs )
    {
        return logs.map( item => [ item.level, item.code, item.source, item.feature, item.target ] );
    }


    test.each( STYLE_KEYS )( "a null %s at the top level is ignored with a warning and the default is kept", ( key, value, read ) => {
        const scene = newScene();
        const logs  = collectLogs( scene.viewer );
        const reference = new TextEntity( newScene() );
        let entity;
        const json = { [key]: null, enable_bg: true, entries: [ { text: "A", position: [ 139.7, 35.6, 12 ] } ] };

        expect( () => { entity = new TextEntity( scene, { json } ); } ).not.toThrow();

        expect( read( entity ) ).toEqual( read( reference ) );
        expect( entity.text_parent_props.enable_bg ).toBe( true );
        expect( entity.text ).toBe( "A" );
        expect( nullWarnings( logs ) ).toEqual( [ [ "warning", "invalid_value", "entity", key, entity ] ] );
        expect( primitives( entity ) ).toHaveLength( 1 );
    } );


    test.each( STYLE_KEYS )( "a null %s in the entry is ignored with a warning and the top-level value is kept", ( key, value, read ) => {
        const scene = newScene();
        const logs  = collectLogs( scene.viewer );
        let entity;
        const json = { [key]: value, entries: [ { text: "A", position: [ 139.7, 35.6, 12 ], [key]: null } ] };

        expect( () => { entity = new TextEntity( scene, { json } ); } ).not.toThrow();

        expect( read( entity ) ).toEqual( value );
        expect( nullWarnings( logs ) ).toEqual( [ [ "warning", "invalid_value", "entity", key, entity ] ] );
        expect( primitives( entity ) ).toHaveLength( 1 );
    } );


    test.each( [
        [ "enable_bg", { enable_bg: null, font_size: 20, entries: [ { text: "A", position: [ 139.7, 35.6, 12 ] } ] } ],
        [ "text",      { font_size: 20, entries: [ { text: null, position: [ 139.7, 35.6, 12 ] } ] } ],
        [ "position",  { font_size: 20, entries: [ { text: "A", position: null } ] } ],
    ] )( "a null %s is ignored with a warning", ( key, json ) => {
        const scene = newScene();
        const logs  = collectLogs( scene.viewer );
        let entity;

        expect( () => { entity = new TextEntity( scene, { json } ); } ).not.toThrow();

        expect( entity.text_parent_props.font_size ).toBe( 20 );
        expect( entity.text_parent_props.enable_bg ).toBe( false );
        expect( entity.text ).toBe( key === "text" ? "" : "A" );
        expect( entity.getPosition( new GeoPoint() ) === null ).toBe( key === "position" );
        expect( nullWarnings( logs ) ).toEqual( [ [ "warning", "invalid_value", "entity", key, entity ] ] );
    } );


    test( "a font_style or font_weight outside the enumeration is ignored without throwing", () => {
        let entity;
        const json = { font_style: "bold", font_weight: "400", entries: [ { text: "A", position: [ 139.7, 35.6, 12 ], font_weight: 700 } ] };
        expect( () => { entity = new TextEntity( newScene(), { json } ); } ).not.toThrow();
        expect( entity.text_parent_props.font_style ).toBe( "normal" );
        expect( entity.text_parent_props.font_weight ).toBe( "normal" );
    } );

} );


describe( "TextEntity logs of the values that cannot be drawn", () => {

    test( "a font size is logged once per bad value until a usable one is drawn", () => {
        const { entity, logs } = newLoggedEntity();

        entity.setFontSize( NaN );
        primitives( entity );
        markDirty( entity );
        primitives( entity );
        entity.setFontSize( -1 );
        primitives( entity );
        expect( logSummary( logs ) ).toEqual( [ [ "warning", "invalid_value", "entity", "TextEntity.setFontSize()" ] ] );
        expect( logs[0].target ).toBe( entity );

        entity.setFontSize( 20 );
        primitives( entity );
        entity.setFontSize( -1 );
        primitives( entity );
        expect( logs ).toHaveLength( 2 );
    } );


    test.each( [ NaN, -1 ] )( "a stroke width %p is logged once with setStrokeLineWidth() as the feature until a usable one is drawn", width => {
        const { entity, logs } = newLoggedEntity();
        entity.setEnableStroke( true );

        entity.setStrokeLineWidth( width );
        primitives( entity );
        markDirty( entity );
        primitives( entity );
        expect( logSummary( logs ) ).toEqual( [ [ "warning", "invalid_value", "entity", "TextEntity.setStrokeLineWidth()" ] ] );

        entity.setStrokeLineWidth( 0 );
        primitives( entity );
        entity.setStrokeLineWidth( width );
        primitives( entity );
        expect( logs ).toHaveLength( 2 );
    } );


    test.each( [ NaN, -1 ] )( "a stroke width %p of a disabled stroke is not logged", width => {
        const { entity, logs } = newLoggedEntity();

        entity.setStrokeLineWidth( width );
        primitives( entity );

        expect( logs ).toHaveLength( 0 );
    } );


    test( "an unusable stroke width is logged when the stroke is enabled, and once while it stays unusable", () => {
        const { entity, logs } = newLoggedEntity();
        entity.setStrokeLineWidth( -1 );
        primitives( entity );
        expect( logs ).toHaveLength( 0 );

        entity.setEnableStroke( true );
        primitives( entity );
        expect( logSummary( logs ) ).toEqual( [ [ "warning", "invalid_value", "entity", "TextEntity.setStrokeLineWidth()" ] ] );

        entity.setEnableStroke( false );
        primitives( entity );
        entity.setEnableStroke( true );
        primitives( entity );
        expect( logs ).toHaveLength( 1 );
    } );


    test( "an unusable stroke width set after a usable one is logged when the stroke is enabled", () => {
        const { entity, logs } = newLoggedEntity();
        entity.setEnableStroke( true );
        entity.setStrokeLineWidth( -1 );
        primitives( entity );
        entity.setEnableStroke( false );
        entity.setStrokeLineWidth( 2 );
        primitives( entity );
        entity.setStrokeLineWidth( NaN );
        primitives( entity );
        expect( logs ).toHaveLength( 1 );

        entity.setEnableStroke( true );
        primitives( entity );
        expect( logs ).toHaveLength( 2 );
    } );


    test.each( [
        [ -1,       "-1, which canvas cannot draw; "        + TextEntity.DEFAULT_STROKE_WIDTH + " is used instead" ],
        [ NaN,      "NaN, which rendering cannot compute; " + TextEntity.DEFAULT_STROKE_WIDTH + " is used instead" ],
        [ 1e39,     "1e+39, which rendering cannot compute; " + TextEntity.DEFAULT_STROKE_WIDTH + " is used instead" ],
        [ 1e40,     "1e+40, which rendering cannot compute; " + TextEntity.DEFAULT_STROKE_WIDTH + " is used instead" ],
    ] )( "a stroke width %p is logged with the reason it is replaced", ( width, tail ) => {
        const { entity, logs } = newLoggedEntity();
        entity.setEnableStroke( true );
        entity.setStrokeLineWidth( width );

        primitives( entity );

        expect( logs.map( item => item.message ) ).toEqual( [ "the stroke width is " + tail ] );
        expect( entity.entries[0].getStrokeWidth() ).toBe( TextEntity.DEFAULT_STROKE_WIDTH );
    } );


    test.each( [
        [ "setColor",           [ NaN, 0, 0 ], "TextEntity.setColor()" ],
        [ "setStrokeColor",     [ NaN, 0, 0 ], "TextEntity.setStrokeColor()" ],
        [ "setBackgroundColor", [ NaN, 0, 0 ], "TextEntity.setBackgroundColor()" ],
        [ "setPixelOffset",     [ NaN, 0 ],    "TextEntity.setPixelOffset()" ],
        [ "setColor",           [ 1e40, 0, 0 ], "TextEntity.setColor()" ],
        [ "setPixelOffset",     [ 1e40, 0 ],   "TextEntity.setPixelOffset()" ],
    ] )( "%s with a value that cannot be drawn is logged with the setter as the feature", ( setter, value, feature ) => {
        const { entity, logs } = newLoggedEntity();
        entity.setEnableStroke( true );

        entity[setter]( value );
        primitives( entity );

        expect( logSummary( logs ) ).toEqual( [ [ "warning", "invalid_value", "entity", feature ] ] );
    } );


    test.each( [
        [ "disabled",              false, 2 ],
        [ "enabled with width 0",  true,  0 ],
    ] )( "a stroke color that cannot be drawn is not logged while the stroke is %s", ( _name, enable, width ) => {
        const { entity, logs } = newLoggedEntity();
        entity.setEnableStroke( enable );
        entity.setStrokeLineWidth( width );

        entity.setStrokeColor( [ NaN, 0, 0 ] );
        primitives( entity );

        expect( logs ).toHaveLength( 0 );
    } );


    test( "an unusable stroke color is logged when the stroke is enabled, and once while it stays unusable", () => {
        const { entity, logs } = newLoggedEntity();
        entity.setStrokeColor( [ NaN, 0, 0 ] );
        primitives( entity );
        expect( logs ).toHaveLength( 0 );

        entity.setEnableStroke( true );
        primitives( entity );
        expect( logSummary( logs ) ).toEqual( [ [ "warning", "invalid_value", "entity", "TextEntity.setStrokeColor()" ] ] );

        entity.setEnableStroke( false );
        primitives( entity );
        entity.setEnableStroke( true );
        primitives( entity );
        expect( logs ).toHaveLength( 1 );
    } );


    test( "an unusable stroke color set after a usable one is logged when the stroke is enabled", () => {
        const { entity, logs } = newLoggedEntity();
        entity.setEnableStroke( true );
        entity.setStrokeColor( [ NaN, 0, 0 ] );
        primitives( entity );
        entity.setEnableStroke( false );
        entity.setStrokeColor( [ 1, 0, 0 ] );
        primitives( entity );
        entity.setStrokeColor( [ NaN, 0, 0 ] );
        primitives( entity );
        expect( logs ).toHaveLength( 1 );

        entity.setEnableStroke( true );
        primitives( entity );
        expect( logs ).toHaveLength( 2 );
    } );


    test( "a font that canvas does not accept is logged with the font as the feature", () => {
        rejected_fonts.add( "normal normal normal 16px 'bad" );
        const { entity, logs } = newLoggedEntity();

        entity.setFontFamily( "'bad" );
        primitives( entity );

        expect( logSummary( logs ) ).toEqual( [ [ "warning", "invalid_value", "entity", "TextEntity font" ] ] );
    } );


    test( "a position that cannot be drawn is logged as an error, and the other values are not logged", () => {
        const { entity, logs } = newLoggedEntity();

        entity.setFontSize( NaN );
        entity.setPosition( new GeoPoint( NaN, 35.6, 12 ) );
        primitives( entity );

        expect( logSummary( logs ) ).toEqual( [ [ "error", "invalid_value", "entity", "AbstractPointEntity.setPosition()" ] ] );
    } );


    test( "drawing only usable values allocates no record of logged values", () => {
        const { entity, logs } = newLoggedEntity();
        entity.setEnableStroke( true );

        primitives( entity );

        expect( logs ).toEqual( [] );
        expect( entity._reported_render_values ).toBeUndefined();
    } );


    test( "setters alone do not log", () => {
        const { entity, logs } = newLoggedEntity();

        entity.setFontSize( NaN );
        entity.setColor( [ NaN, 0, 0 ] );
        entity.setPosition( new GeoPoint( NaN, 35.6, 12 ) );

        expect( logs ).toEqual( [] );
    } );


    test( "a text wider than the texture limit is logged as an error", () => {
        const { entity, logs } = newLoggedEntity();

        entity.setText( WIDE_TEXT );
        primitives( entity );

        expect( logSummary( logs ) ).toEqual( [ [ "error", "exceeded_limit", "entity", "TextEntity texture width" ] ] );
    } );


    test( "a text taller than the device texture limit is not uploaded and is logged as an error once until it fits", () => {
        max_texture_size = 100;
        const { entity, logs } = newLoggedEntity();
        const texture_count = Texture.created;

        entity.setFontSize( 200 );
        expect( primitives( entity ) ).toEqual( [] );
        expect( primitives( entity, RID_STAGE ) ).toEqual( [] );
        markDirty( entity );
        primitives( entity );

        expect( Texture.created ).toBe( texture_count );
        expect( logSummary( logs ) ).toEqual( [ [ "error", "exceeded_limit", "entity", "TextEntity texture size" ] ] );
        expect( logs[0].message ).toBe( "the texture size of the text is 12x299 pixels, more than the device limit 100; the entity is not drawn" );

        entity.setFontSize( 16 );
        expect( primitives( entity ) ).toHaveLength( 1 );
        entity.setFontSize( 200 );
        primitives( entity );
        expect( logs ).toHaveLength( 2 );
    } );


    test( "a text wider than a small device texture limit is not uploaded and is logged as an error", () => {
        max_texture_size = 11;
        const { entity, logs } = newLoggedEntity();
        const texture_count = Texture.created;

        entity.setFontSize( 1 );
        expect( primitives( entity ) ).toEqual( [] );

        expect( Texture.created ).toBe( texture_count );
        expect( logSummary( logs ) ).toEqual( [ [ "error", "exceeded_limit", "entity", "TextEntity texture size" ] ] );
        expect( logs[0].message ).toBe( "the texture size of the text is 12x5 pixels, more than the device limit 11; the entity is not drawn" );
    } );


    test.each( [
        [ "width",  12, 1 ],
        [ "height", 27, 16 ],
    ] )( "a texture whose %s equals the device limit is drawn without a log", ( _name, limit, font_size ) => {
        max_texture_size = limit;
        const { entity, logs } = newLoggedEntity();

        entity.setFontSize( font_size );

        expect( primitives( entity ) ).toHaveLength( 1 );
        expect( logs ).toEqual( [] );
        expect( Math.max( primitives( entity )[0].properties.image.canvas.width, primitives( entity )[0].properties.image.canvas.height ) ).toBe( limit );
    } );


    test( "alternating between the width limit and the device size limit logs each change", () => {
        max_texture_size = 100;
        const { entity, logs } = newLoggedEntity();

        entity.setText( WIDE_TEXT );
        primitives( entity );
        entity.setText( "A" );
        entity.setFontSize( 200 );
        primitives( entity );
        entity.setText( WIDE_TEXT );
        primitives( entity );
        entity.setText( "A" );
        primitives( entity );

        expect( logSummary( logs ).map( item => item[3] ) ).toEqual( [
            "TextEntity texture width",
            "TextEntity texture size",
            "TextEntity texture width",
            "TextEntity texture size",
        ] );
    } );

} );
