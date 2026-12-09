// ImageIconEntity の setImage が読み込みの準備ができない画像で状態を変えずに例外を投げること、
// 描画の準備で描画を壊す値だけを置き換える (位置が使えなければ描かない) ことを検証する。
// ログは確かめず、出力を抑えるために受けるだけにする。
import ImageIconEntity from "../dist/es/ImageIconEntity";
import GeoPoint from "../dist/es/GeoPoint";
import Dom from "../dist/es/util/Dom";
import { MaprayError } from "../dist/es/MaprayError";
import * as animation from "../dist/es/animation/animation";
import { withLogger, collectLogs } from "./helpers/logs";

jest.mock( "../dist/es/ImageIconMaterial", () => jest.fn().mockImplementation( () => ( {} ) ) );

jest.mock( "../dist/es/Texture", () => {
    class Texture {
        constructor( glenv, canvas, opts ) { this.canvas = canvas; this.opts = opts; }
        dispose() {}
    }
    Texture.Usage = { ICON: "ICON" };
    return { __esModule: true, default: Texture };
} );

jest.mock( "../dist/es/Mesh", () => {
    class Mesh {
        constructor( glenv, data ) { this.data = data; }
        dispose() {}
    }
    return { __esModule: true, default: Mesh };
} );


const URL_A = "https://example.invalid/a.png";
const URL_B = "https://example.invalid/b.png";

// RenderStage.RenderTarget は const enum で実体が dist に残らない (値はこの文字列)。
const SCENE_STAGE = { getRenderTarget: () => "SCENE" };
const RID_STAGE   = { getRenderTarget: () => "RID" };


function newFakeIcon( url, width = 64, height = 32 )
{
    return {
        url,
        width,
        height,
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
        draw() {},
    };
}


let load_spy;
let icons;

/** デバイスの上限 max_texture_dimension_2d */
let max_texture_size;

beforeEach( () => {
    icons = new Map();
    max_texture_size = 16384;
    load_spy = jest.spyOn( ImageIconEntity.iconLoader, "load" ).mockImplementation( resource => {
        if ( !icons.has( resource.url ) ) icons.set( resource.url, newFakeIcon( resource.url ) );
        return icons.get( resource.url );
    } );
} );

afterEach( () => {
    load_spy.mockRestore();
} );


function newScene()
{
    const viewer = withLogger( { material_cache: {}, getElevations() {} } );
    // 描画を壊す値・表示できない画像のログを受けて捨てる (出力を抑えるため)
    collectLogs( viewer );
    return {
        glenv: { context: { NEAREST: 0x2600, LINEAR: 0x2601 }, device: { get limits() { return { max_texture_dimension_2d: max_texture_size }; } } },
        viewer,
        log( error, source ) { viewer.log( error, source ); },
    };
}


function newEntity( opts )
{
    const entity = new ImageIconEntity( newScene(), opts );
    entity.setPosition( new GeoPoint( 139.7, 35.6, 12 ) );
    entity.setImage( URL_A );
    icons.get( URL_A ).finish();
    return entity;
}


function primitives( entity, stage = SCENE_STAGE )
{
    return entity.getPrimitiveProducer().getPrimitives( stage );
}


/** 描いた quad の a_offset (左上, 左下, 右下, 右上) */
function quadOffsets( entity )
{
    const [ primitive ] = primitives( entity );
    const vertices = primitive.mesh.data.vertices;
    const offsets = [];
    for ( let i = 0; i < 4; ++i ) {
        offsets.push( [ vertices[7 * i + 3], vertices[7 * i + 4] ] );
    }
    return offsets;
}


/** 大きさと原点の要素を Float32Array に入れて計算した quad の a_offset */
function expectedOffsets( size, origin = [ 0.5, 0.5 ] )
{
    const s = Float32Array.from( size );
    const o = Float32Array.from( origin );
    return [
        [ -o[0] * s[0], o[1] * s[1] ],
        [ -o[0] * s[0], -( 1 - o[1] ) * s[1] ],
        [ ( 1 - o[0] ) * s[0], -( 1 - o[1] ) * s[1] ],
        [ ( 1 - o[0] ) * s[0], o[1] * s[1] ],
    ];
}


describe( "ImageIconEntity.setImage with a value it cannot load", () => {

    function withToBase64( impl, body )
    {
        const spy = jest.spyOn( Dom, "toBase64String" ).mockImplementation( impl );
        try {
            body();
        }
        finally {
            spy.mockRestore();
        }
    }


    /** 表示中の画像と、その描画を変えていないこと */
    function expectUnchanged( entity, icon )
    {
        expect( entity.image ).toBe( URL_A );
        expect( entity.icon ).toBe( icon );
        expect( primitives( entity ) ).toHaveLength( 1 );
    }


    test( "a URL without a slash throws and keeps the image", () => {
        const entity = newEntity();
        const icon = entity.icon;
        primitives( entity );

        expect( () => entity.setImage( "icon.png" ) ).toThrow( /"\/"/ );

        expectUnchanged( entity, icon );
        expect( entity.getPrimitiveProducer()._dirty ).toBe( false );
        expect( load_spy ).toHaveBeenCalledTimes( 1 );
    } );


    test( "an empty URL throws an invalid_value error and keeps the image", () => {
        const entity = newEntity();
        const icon = entity.icon;
        primitives( entity );

        let error;
        try {
            entity.setImage( "" );
        }
        catch ( e ) {
            error = e;
        }

        expect( error ).toBeInstanceOf( MaprayError );
        expect( error.code ).toBe( "invalid_value" );
        expectUnchanged( entity, icon );
        expect( entity.getPrimitiveProducer()._dirty ).toBe( false );
        expect( load_spy ).toHaveBeenCalledTimes( 1 );
    } );


    test( "a canvas whose pixels cannot be read throws and keeps the image", () => {
        const entity = newEntity();
        const icon = entity.icon;
        const canvas = document.createElement( "canvas" );

        withToBase64( () => { throw new DOMException( "tainted", "SecurityError" ); }, () => {
            expect( () => entity.setImage( canvas ) ).toThrow( "tainted" );
        } );

        expectUnchanged( entity, icon );
    } );


    test( "an element without pixels throws and keeps the image", () => {
        const entity = newEntity();
        const icon = entity.icon;
        const canvas = document.createElement( "canvas" );

        withToBase64( () => "data:,", () => {
            expect( () => entity.setImage( canvas ) ).toThrow( /no pixels/ );
        } );

        expectUnchanged( entity, icon );
    } );


    test( "an image element that has not been loaded throws, and the same element is shown when set again after loading", () => {
        const entity = newEntity();
        const icon = entity.icon;
        const img = document.createElement( "img" );

        expect( () => entity.setImage( img ) ).toThrow( /has not been loaded/ );
        expectUnchanged( entity, icon );

        Object.defineProperty( img, "naturalWidth", { value: 16 } );
        withToBase64( () => "data:image/png;base64,BBBB", () => {
            entity.setImage( img );
        } );
        icons.get( "data:image/png;base64,BBBB" ).finish();

        expect( entity.image ).toBe( img );
        expect( load_spy ).toHaveBeenCalledTimes( 2 );
        expect( primitives( entity ) ).toHaveLength( 1 );
    } );


    test( "an image element that has a size but is still loading throws, and the same element is shown when set again after loading", () => {
        const entity = newEntity();
        const icon = entity.icon;
        const img = document.createElement( "img" );
        Object.defineProperty( img, "naturalWidth", { value: 16 } );
        let complete = false;
        Object.defineProperty( img, "complete", { get: () => complete } );
        const to_base64 = jest.fn( () => "data:image/png;base64,CCCC" );

        withToBase64( to_base64, () => {
            expect( () => entity.setImage( img ) ).toThrow( /has not been loaded/ );
        } );
        expectUnchanged( entity, icon );
        expect( to_base64 ).not.toHaveBeenCalled();

        complete = true;
        withToBase64( to_base64, () => {
            entity.setImage( img );
        } );
        icons.get( "data:image/png;base64,CCCC" ).finish();

        expect( entity.image ).toBe( img );
        expect( load_spy ).toHaveBeenCalledTimes( 2 );
        expect( primitives( entity ) ).toHaveLength( 1 );
    } );


    test( "a value that throws while another image loads does not stop the switch to that image", () => {
        const entity = newEntity();
        entity.setImage( URL_B );
        const icon_b = icons.get( URL_B );

        expect( () => entity.setImage( "icon.png" ) ).toThrow();
        icon_b.finish();

        expect( entity.image ).toBe( URL_B );
        expect( entity.icon ).toBe( icon_b );
        expect( primitives( entity ) ).toHaveLength( 1 );
    } );

} );


describe( "ImageIconEntity image loading", () => {

    test( "a superseded image that fails later does not change the drawing", () => {
        const entity = newEntity();
        entity.setImage( URL_B );
        const icon_b = icons.get( URL_B );
        entity.setImage( URL_A );

        icon_b.fail();

        expect( primitives( entity ) ).toHaveLength( 1 );
    } );


    test( "an image that has already failed can be set from json without throwing", () => {
        const failed = newFakeIcon( URL_B );
        failed.fail();
        icons.set( URL_B, failed );

        expect( () => new ImageIconEntity( newScene(), { json: { entries: [ { image_src: URL_B, position: [ 139.7, 35.6, 0 ] } ] } } ) ).not.toThrow();
    } );

} );


describe( "ImageIconEntity size and origin", () => {

    test.each( [ "setSize", "setOrigin" ].flatMap( setter =>
        [ [ NaN, 1 ], [ Infinity, 1 ], [ -1, 1 ] ].map( value => [ setter, value ] )
    ) )( "%s( %p ) does not throw when set or drawn", ( setter, value ) => {
        const entity = newEntity();
        expect( () => { entity[setter]( value ); entity[setter]( value ); } ).not.toThrow();
        expect( () => primitives( entity ) ).not.toThrow();
    } );


    test.each( [
        [ "[NaN, 10]",  [ NaN, 10 ] ],
        [ "[-1, 10]",   [ -1, 10 ] ],
        [ "[1e40, 10]", [ 1e40, 10 ] ],
    ] )( "size %s is drawn in the size of the image", ( name, size ) => {
        const entity = newEntity();
        entity.setSize( size );

        expect( Array.from( entity.entries[0].getSize() ) ).toEqual( [ 64, 32 ] );
        expect( quadOffsets( entity ) ).toEqual( expectedOffsets( [ 64, 32 ] ) );
    } );


    test( "without size the entry returns the same image size each time", () => {
        const entry = newEntity().entries[0];

        const size = entry.getSize();

        expect( Array.from( size ) ).toEqual( [ 64, 32 ] );
        expect( entry.getSize() ).toBe( size );
    } );


    test( "size [0, 0] is drawn as it is", () => {
        const entity = newEntity();
        entity.setSize( [ 0, 0 ] );

        expect( Array.from( entity.entries[0].getSize() ) ).toEqual( [ 0, 0 ] );
    } );


    test( "size is drawn with the same numbers as the Float32Array conversion", () => {
        const entity = newEntity();
        entity.setSize( [ 32.1, 16 ] );

        expect( quadOffsets( entity ) ).toEqual( expectedOffsets( [ 32.1, 16 ] ) );
    } );


    test.each( [ [ "setSize", "size" ], [ "setOrigin", "origin" ] ] )( "%s with a longer Float32Array keeps only 2 elements", ( setter, prop ) => {
        const entity = newEntity();
        entity[setter]( Float32Array.from( [ 0.25, 0.75, 9 ] ) );

        expect( Array.from( entity.parent_props[prop] ) ).toEqual( [ 0.25, 0.75 ] );
    } );


    test.each( [ "setSize", "setOrigin" ] )( "%s with the same value that float32 cannot represent does not mark dirty", setter => {
        const entity = newEntity();
        entity[setter]( [ 0.1, 0.3 ] );
        primitives( entity );

        entity[setter]( [ 0.1, 0.3 ] );

        expect( entity.getPrimitiveProducer()._dirty ).toBe( false );
    } );


    test( "origin with a NaN is drawn with the default origin", () => {
        const entity = newEntity();
        entity.setOrigin( [ NaN, 0 ] );

        expect( Array.from( entity.entries[0].getOrigin() ) ).toEqual( Array.from( ImageIconEntity.DEFAULT_ORIGIN ) );
    } );


    test( "size given as one Float64Array rewritten each time changes the drawn size each time", () => {
        const entity = newEntity();
        const size = new Float64Array( 2 );
        for ( const value of [ 10, 20, 30 ] ) {
            size[0] = value;
            size[1] = value;
            entity.setSize( size );
            expect( Array.from( entity.entries[0].getSize() ) ).toEqual( [ value, value ] );
        }
    } );


    test( "size bound to an animation as a number changes each time", () => {
        const entity = newEntity();
        const type    = animation.Type.find( "number" );
        const updater = new animation.Updater();
        const curve   = new animation.KFLinearCurve( type );
        curve.setKeyFrames( [ animation.Time.fromNumber( 0 ), 10, animation.Time.fromNumber( 1 ), 20 ] );
        entity.animation.bind( "size", updater, curve );

        updater.update( animation.Time.fromNumber( 0 ) );
        expect( Array.from( entity.entries[0].getSize() ) ).toEqual( [ 10, 10 ] );
        updater.update( animation.Time.fromNumber( 1 ) );
        expect( Array.from( entity.entries[0].getSize() ) ).toEqual( [ 20, 20 ] );
    } );

} );


describe( "ImageIconEntity options that would break drawing", () => {

    test( "a NaN alpha_clip_threshold is drawn with the default threshold", () => {
        const entity = newEntity( { alpha_clip_threshold: NaN } );

        const [ primitive ] = primitives( entity );

        expect( primitive.properties.alpha_clip_threshold ).toBe( ImageIconEntity.DEFAULT_ALPHA_CLIP_THRESHOLD );
    } );


    test( "mask_color_normalized is copied, so rewriting the given array does not change the mask color", () => {
        const color = [ 1, 0, 0 ];
        const entity = newEntity( { mask_color_normalized: color } );
        color[0] = NaN;

        const [ primitive ] = primitives( entity );

        expect( Array.from( primitive.properties.mask_color ) ).toEqual( [ 1, 0, 0 ] );
    } );


    test( "a mask color with a NaN is drawn without a mask color", () => {
        const entity = newEntity( { mask_color_normalized: [ NaN, 0, 0 ] } );

        const [ primitive ] = primitives( entity );

        expect( primitive.properties.mask_color ).toBeUndefined();
    } );


    test( "a mask color with a NaN uses the same texture filters as no mask color", () => {
        const [ without_mask ] = primitives( newEntity() );
        const [ invalid_mask ] = primitives( newEntity( { mask_color_normalized: [ NaN, 0, 0 ] } ) );

        const { mag_filter, min_filter } = invalid_mask.properties.image.opts;
        expect( { mag_filter, min_filter } ).toEqual( {
            mag_filter: without_mask.properties.image.opts.mag_filter,
            min_filter: without_mask.properties.image.opts.min_filter,
        } );
    } );

} );


describe( "ImageIconEntity logs of values that cannot be drawn", () => {

    function newLoggedEntity( opts )
    {
        const entity = newEntity( opts );
        return { entity, logs: collectLogs( entity.scene.viewer ) };
    }


    function summary( logs )
    {
        return logs.map( item => [ item.level, item.source, item.feature ] );
    }


    test( "each value is logged once with its feature when drawn, not when set", () => {
        const { entity, logs } = newLoggedEntity( { alpha_clip_threshold: NaN, mask_color_normalized: [ NaN, 0, 0 ] } );
        entity.setSize( [ NaN, 10 ] );
        entity.setOrigin( [ 0, NaN ] );
        expect( logs ).toHaveLength( 0 );

        primitives( entity );
        entity.setPosition( new GeoPoint( 139.8, 35.6, 12 ) );
        primitives( entity );

        expect( summary( logs ) ).toEqual( [
            [ "warning", "entity", "ImageIconEntity.setSize()" ],
            [ "warning", "entity", "ImageIconEntity.setOrigin()" ],
            [ "warning", "entity", "ImageIconEntity.Option.alpha_clip_threshold" ],
            [ "warning", "entity", "ImageIconEntity.Option.mask_color_normalized" ],
        ] );
    } );


    test( "a size is logged again after a usable size is drawn", () => {
        const { entity, logs } = newLoggedEntity();
        entity.setSize( [ NaN, 10 ] );
        primitives( entity );
        entity.setSize( [ -1, 10 ] );
        primitives( entity );
        expect( logs ).toHaveLength( 1 );

        entity.setSize( [ 10, 10 ] );
        primitives( entity );
        entity.setSize( [ -1, 10 ] );
        primitives( entity );

        expect( logs ).toHaveLength( 2 );
    } );


    test( "only the position is logged while the position cannot be drawn", () => {
        const { entity, logs } = newLoggedEntity( { alpha_clip_threshold: NaN } );
        entity.setSize( [ NaN, 10 ] );
        entity.setPosition( new GeoPoint( NaN, 0, 0 ) );

        primitives( entity );

        expect( summary( logs ) ).toEqual( [ [ "error", "entity", "AbstractPointEntity.setPosition()" ] ] );
    } );

} );


describe( "ImageIconEntity position and width", () => {

    test( "a position that cannot be drawn draws nothing for SCENE and RID", () => {
        const entity = newEntity();
        entity.setPosition( new GeoPoint( NaN, 0, 0 ) );

        expect( primitives( entity, SCENE_STAGE ) ).toEqual( [] );
        expect( primitives( entity, RID_STAGE ) ).toEqual( [] );

        entity.setPosition( new GeoPoint( 139.7, 35.6, 0 ) );
        expect( primitives( entity ) ).toHaveLength( 1 );
    } );


    test( "an image wider than the texture limit draws nothing, and draws again when it fits", () => {
        const entity = newEntity();
        entity.setSize( [ 5000, 10 ] );

        expect( primitives( entity, SCENE_STAGE ) ).toEqual( [] );
        expect( primitives( entity, RID_STAGE ) ).toEqual( [] );

        entity.setSize( [ 50, 10 ] );
        expect( primitives( entity ) ).toHaveLength( 1 );
    } );


    test( "the widest image that fits is drawn inside a one-pixel margin of the texture", () => {
        const entity = newEntity();
        const icon = icons.get( URL_A );
        icon.draw = jest.fn();
        entity.setSize( [ 4093.5, 20.25 ] );

        const create_context = jest.spyOn( Dom, "createCanvasContext" ).mockImplementation( ( width, height ) => ( { canvas: { width, height } } ) );
        let primitive;
        try {
            [ primitive ] = primitives( entity );
        }
        finally {
            create_context.mockRestore();
        }

        const canvas = primitive.properties.image.canvas;
        expect( [ canvas.width, canvas.height ] ).toEqual( [ 4096, 23 ] );
        expect( icon.draw.mock.calls.map( call => call.slice( 1 ) ) ).toEqual( [ [ 1, 1, 4093.5, 20.25 ] ] );
        const vertices = primitive.mesh.data.vertices;
        const texcoords = [ 0, 1, 2, 3 ].map( i => [ vertices[7 * i + 5], vertices[7 * i + 6] ] );
        expect( texcoords ).toEqual( [
            [ 1 / 4096, 1 - 1 / 23 ],
            [ 1 / 4096, 1 - ( 1 + 20.25 ) / 23 ],
            [ ( 1 + 4093.5 ) / 4096, 1 - ( 1 + 20.25 ) / 23 ],
            [ ( 1 + 4093.5 ) / 4096, 1 - 1 / 23 ],
        ] );
        expect( vertices ).toHaveLength( 28 );
        expect( primitive.mesh.data.indices ).toEqual( [ 0, 1, 2, 0, 2, 3 ] );
    } );


    test( "an image too wide to fit inside the one-pixel margin of the texture draws nothing", () => {
        const entity = newEntity();
        entity.setSize( [ 4094.5, 20 ] );

        expect( primitives( entity ) ).toEqual( [] );
    } );

} );


describe( "ImageIconEntity texture size limits", () => {

    function newLoggedEntity()
    {
        const entity = newEntity();
        return { entity, logs: collectLogs( entity.scene.viewer ) };
    }


    function summary( logs )
    {
        return logs.map( item => [ item.level, item.code, item.source, item.feature ] );
    }


    /** 描き直させる */
    function markDirty( entity )
    {
        entity.getPrimitiveProducer().onChangeParentProperty();
    }


    test( "an image wider than the texture limit is logged as an error", () => {
        const { entity, logs } = newLoggedEntity();
        entity.setSize( [ 5000, 10 ] );
        primitives( entity );

        expect( summary( logs ) ).toEqual( [ [ "error", "exceeded_limit", "entity", "ImageIconEntity texture width" ] ] );
        expect( logs[0].message ).toBe( "the texture width of the icon is 5002 pixels, more than the limit 4096; the entity is not drawn" );
    } );


    test( "an image taller than the device texture limit is not drawn and is logged as an error once until it fits", () => {
        const { entity, logs } = newLoggedEntity();
        const create_context = jest.spyOn( Dom, "createCanvasContext" );
        try {
            entity.setSize( [ 10, 20000 ] );
            expect( primitives( entity, SCENE_STAGE ) ).toEqual( [] );
            expect( primitives( entity, RID_STAGE ) ).toEqual( [] );
            markDirty( entity );
            primitives( entity );

            expect( create_context ).not.toHaveBeenCalled();
        }
        finally {
            create_context.mockRestore();
        }
        expect( summary( logs ) ).toEqual( [ [ "error", "exceeded_limit", "entity", "ImageIconEntity texture size" ] ] );
        expect( logs[0].message ).toBe( "the texture size of the icon is 12x20002 pixels, more than the device limit 16384; the entity is not drawn" );

        entity.setSize( [ 10, 20 ] );
        expect( primitives( entity ) ).toHaveLength( 1 );
        entity.setSize( [ 10, 20000 ] );
        primitives( entity );
        expect( logs ).toHaveLength( 2 );
    } );


    test( "an image wider than a device limit below 4096 is logged with the device limit", () => {
        max_texture_size = 100;
        const { entity, logs } = newLoggedEntity();
        entity.setSize( [ 200, 10 ] );

        expect( primitives( entity ) ).toEqual( [] );
        expect( summary( logs ) ).toEqual( [ [ "error", "exceeded_limit", "entity", "ImageIconEntity texture size" ] ] );
        expect( logs[0].message ).toBe( "the texture size of the icon is 202x12 pixels, more than the device limit 100; the entity is not drawn" );
    } );


    test.each( [
        [ "width",  [ 98, 10 ] ],
        [ "height", [ 10, 98 ] ],
    ] )( "a texture whose %s equals the device limit is drawn without a log", ( _name, size ) => {
        max_texture_size = 100;
        const { entity, logs } = newLoggedEntity();
        entity.setSize( size );

        expect( primitives( entity ) ).toHaveLength( 1 );
        expect( logs ).toEqual( [] );
    } );


    test( "switching between the width limit and the device limit logs each again", () => {
        max_texture_size = 100;
        const { entity, logs } = newLoggedEntity();

        entity.setSize( [ 10, 200 ] );
        primitives( entity );
        entity.setSize( [ 5000, 10 ] );
        primitives( entity );
        entity.setSize( [ 10, 200 ] );
        primitives( entity );

        expect( summary( logs ).map( item => item[3] ) ).toEqual( [
            "ImageIconEntity texture size",
            "ImageIconEntity texture width",
            "ImageIconEntity texture size",
        ] );
    } );

} );
