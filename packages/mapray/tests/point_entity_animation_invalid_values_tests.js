// TextEntity の font_style・font_weight と ImageIconEntity の image のアニメーションで、setter が受け付けない値を読み飛ばし、
// 同じ Updater の後続のトラックが更新され続けることを検証する。
import TextEntity from "../dist/es/TextEntity";
import ImageIconEntity from "../dist/es/ImageIconEntity";
import * as animation from "../dist/es/animation/animation";
import { newFakeScene } from "./helpers/scene_v2";
import { collectLogs } from "./helpers/logs";

// 描画は対象外。エンティティの生成時に作る WebGL material だけを差し替える。
jest.mock( "../dist/es/ImageIconMaterial", () => jest.fn().mockImplementation( () => ( {} ) ) );


const { Type, Time, Updater, KFStepCurve, ConstantCurve } = animation;


function stepCurve( values )
{
    const keyframes = [];
    values.forEach( ( value, index ) => { keyframes.push( Time.fromNumber( index ), value ); } );
    return new KFStepCurve( Type.find( "string" ), keyframes );
}


function constantCurve( value )
{
    const curve = new ConstantCurve( Type.find( "string" ) );
    curve.setConstantValue( value );
    return curve;
}


function logFields( logs )
{
    return logs.map( item => [ item.level, item.code, item.source, item.feature ] );
}


let load_spy;

beforeEach( () => {
    load_spy = jest.spyOn( ImageIconEntity.iconLoader, "load" ).mockImplementation( resource => ( {
        url: resource.url,
        status: "loading",
        onEnd() {},
        isLoaded() { return false; },
    } ) );
} );

afterEach( () => {
    load_spy.mockRestore();
} );


describe.each( [
    [ "font_style",  "TextEntity.setFontStyle()",  "italic", "normal", "normal, italic, oblique" ],
    [ "font_weight", "TextEntity.setFontWeight()", "bold",   "normal", "normal, bold" ],
] )( "TextEntity %s animation with a value outside the enumeration", ( id, feature, valid, initial, allowed ) => {

    test( "is skipped with one warning while the later text track keeps updating", () => {
        const scene = newFakeScene();
        const entity = new TextEntity( scene );
        const logs = collectLogs( scene.viewer );
        const updater = new Updater();
        entity.animation.bind( id, updater, stepCurve( [ valid, "400", "600", valid, "400" ] ) );
        entity.animation.bind( "text", updater, stepCurve( [ "a", "b", "c", "d", "e" ] ) );

        updater.update( Time.fromNumber( 0 ) );
        expect( entity.text_parent_props[id] ).toBe( valid );
        expect( logs ).toHaveLength( 0 );

        // 1 回目の無効な値は 1 回だけログに出し、値を変えない
        entity.setText( "x" );
        expect( () => updater.update( Time.fromNumber( 1 ) ) ).not.toThrow();
        expect( entity.text ).toBe( "b" );
        expect( entity.text_parent_props[id] ).toBe( valid );
        expect( logFields( logs ) ).toEqual( [ [ "warning", "invalid_value", "entity", feature ] ] );
        expect( logs[0].target ).toBe( entity );
        expect( logs[0].message ).toBe( "the " + id + " animation value \"400\" is not one of " + allowed + "; it is ignored" );

        // 無効な値が続く間は出さない
        expect( () => updater.update( Time.fromNumber( 2 ) ) ).not.toThrow();
        expect( entity.text ).toBe( "c" );
        expect( entity.text_parent_props[id] ).toBe( valid );
        expect( logs ).toHaveLength( 1 );

        // 有効な値を挟んで戻ったら、また出す
        entity.setFontStyle( "oblique" );
        entity.setFontWeight( "normal" );
        updater.update( Time.fromNumber( 3 ) );
        expect( entity.text ).toBe( "d" );
        expect( entity.text_parent_props[id] ).toBe( valid );
        expect( logs ).toHaveLength( 1 );

        expect( () => updater.update( Time.fromNumber( 4 ) ) ).not.toThrow();
        expect( entity.text ).toBe( "e" );
        expect( entity.text_parent_props[id] ).toBe( valid );
        expect( logFields( logs ) ).toEqual( [ [ "warning", "invalid_value", "entity", feature ], [ "warning", "invalid_value", "entity", feature ] ] );
        expect( logs[1].target ).toBe( entity );
    } );


    test( "the same invalid value bound again is not logged again", () => {
        const scene = newFakeScene();
        const entity = new TextEntity( scene );
        const logs = collectLogs( scene.viewer );
        const updater = new Updater();

        entity.animation.bind( id, updater, constantCurve( "400" ) );
        updater.update( Time.fromNumber( 0 ) );
        entity.animation.unbind( id );
        entity.animation.bind( id, updater, constantCurve( "400" ) );
        expect( () => updater.update( Time.fromNumber( 1 ) ) ).not.toThrow();

        expect( entity.text_parent_props[id] ).toBe( initial );
        expect( logs ).toHaveLength( 1 );
    } );


    test( "the public setter still throws a RangeError", () => {
        const entity = new TextEntity( newFakeScene() );
        const setter = id === "font_style" ? "setFontStyle" : "setFontWeight";

        expect( () => entity[setter]( "400" ) ).toThrow( RangeError );
    } );

} );


describe( "ImageIconEntity image animation with a URL that setImage rejects", () => {

    const URL_A = "https://example.invalid/a.png";
    const URL_B = "https://example.invalid/b.png";

    test( "is skipped with one warning while the later size track keeps updating", () => {
        const scene = newFakeScene();
        const entity = new ImageIconEntity( scene );
        const logs = collectLogs( scene.viewer );
        const updater = new Updater();
        const size = new KFStepCurve( Type.find( "number" ), [ 0, 10, 1, 11, 2, 12, 3, 13, 4, 14 ].map( ( v, i ) => i % 2 === 0 ? Time.fromNumber( v ) : v ) );
        entity.animation.bind( "image", updater, stepCurve( [ URL_A, "icon.png", "other.png", URL_B, "icon.png" ] ) );
        entity.animation.bind( "size", updater, size );

        updater.update( Time.fromNumber( 0 ) );
        expect( entity.image ).toBe( URL_A );
        expect( logs ).toHaveLength( 0 );

        expect( () => updater.update( Time.fromNumber( 1 ) ) ).not.toThrow();
        expect( Array.from( entity.parent_props.size ) ).toEqual( [ 11, 11 ] );
        expect( entity.image ).toBe( URL_A );
        expect( logFields( logs ) ).toEqual( [ [ "warning", "unsupported_feature", "entity", "ImageIconEntity.setImage()" ] ] );
        expect( logs[0].target ).toBe( entity );
        expect( logs[0].url ).toBe( "icon.png" );
        expect( logs[0].message ).toMatch( /^the image URL "icon\.png" is not supported \(.*\); give a URL that contains "\/", such as "\.\/icon\.png"; the image animation value is ignored$/ );

        expect( () => updater.update( Time.fromNumber( 2 ) ) ).not.toThrow();
        expect( Array.from( entity.parent_props.size ) ).toEqual( [ 12, 12 ] );
        expect( entity.image ).toBe( URL_A );
        expect( logs ).toHaveLength( 1 );

        updater.update( Time.fromNumber( 3 ) );
        expect( entity.image ).toBe( URL_B );
        expect( logs ).toHaveLength( 1 );

        expect( () => updater.update( Time.fromNumber( 4 ) ) ).not.toThrow();
        expect( Array.from( entity.parent_props.size ) ).toEqual( [ 14, 14 ] );
        expect( entity.image ).toBe( URL_B );
        expect( logFields( logs ) ).toEqual( [
            [ "warning", "unsupported_feature", "entity", "ImageIconEntity.setImage()" ],
            [ "warning", "unsupported_feature", "entity", "ImageIconEntity.setImage()" ],
        ] );
        expect( logs[1].url ).toBe( "icon.png" );
    } );


    test( "the same rejected URL bound again is not logged again", () => {
        const scene = newFakeScene();
        const entity = new ImageIconEntity( scene );
        const logs = collectLogs( scene.viewer );
        const updater = new Updater();

        entity.animation.bind( "image", updater, constantCurve( "icon.png" ) );
        updater.update( Time.fromNumber( 0 ) );
        entity.animation.unbind( "image" );
        entity.animation.bind( "image", updater, constantCurve( "icon.png" ) );
        expect( () => updater.update( Time.fromNumber( 1 ) ) ).not.toThrow();

        expect( entity.image ).toBeNull();
        expect( logs ).toHaveLength( 1 );
    } );


    test( "an empty URL is skipped with one invalid_value warning without a url", () => {
        const scene = newFakeScene();
        const entity = new ImageIconEntity( scene );
        const logs = collectLogs( scene.viewer );
        const updater = new Updater();
        const size = new KFStepCurve( Type.find( "number" ), [ Time.fromNumber( 0 ), 10, Time.fromNumber( 1 ), 11 ] );
        entity.animation.bind( "image", updater, stepCurve( [ URL_A, "" ] ) );
        entity.animation.bind( "size", updater, size );

        updater.update( Time.fromNumber( 0 ) );
        expect( () => updater.update( Time.fromNumber( 1 ) ) ).not.toThrow();

        expect( entity.image ).toBe( URL_A );
        expect( Array.from( entity.parent_props.size ) ).toEqual( [ 11, 11 ] );
        expect( logFields( logs ) ).toEqual( [ [ "warning", "invalid_value", "entity", "ImageIconEntity.setImage()" ] ] );
        expect( logs[0].url ).toBeUndefined();
        expect( logs[0].message ).toBe( "the image URL is empty; give a URL such as \"./icon.png\"; the image animation value is ignored" );
    } );


    test( "an error that setImage does not document is not caught", () => {
        const entity = new ImageIconEntity( newFakeScene() );
        const updater = new Updater();
        load_spy.mockImplementation( () => { throw new TypeError( "unexpected" ); } );

        entity.animation.bind( "image", updater, constantCurve( URL_A ) );

        expect( () => updater.update( Time.fromNumber( 0 ) ) ).toThrow( TypeError );
    } );

} );
