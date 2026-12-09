// PinEntity・TextPinEntity・MakiPinEntity の描画の準備で描画を壊す値だけを置き換える (位置が使えなければ描かない) こと、
// 読み込めなかった画像で例外を投げないことを検証する。
// ログは確かめず、出力を抑えるために受けるだけにする。
import PinEntity from "../dist/es/PinEntity";
import TextPinEntity from "../dist/es/TextPinEntity";
import MakiPinEntity from "../dist/es/MakiPinEntity";
import GeoPoint from "../dist/es/GeoPoint";
import { TextIconLoader } from "../dist/es/IconLoader";
import { withLogger, collectLogs } from "./helpers/logs";

jest.mock( "../dist/es/PinMaterial", () => jest.fn().mockImplementation( () => ( {} ) ) );

jest.mock( "../dist/es/Texture", () => {
    class Texture {
        constructor( glenv, canvas ) { this.canvas = canvas; }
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


// RenderStage.RenderTarget は const enum で実体が dist に残らない (値はこの文字列)。
const SCENE_STAGE = { getRenderTarget: () => "SCENE" };
const RID_STAGE   = { getRenderTarget: () => "RID" };

/** canvas が受け付けない font (この font の代入は無視する) */
let rejected_fonts = new Set();

let original_get_context;

beforeAll( () => {
    // font の判定に使う context は最初に作ったものを使い続けるので、最初から差し替えておく
    original_get_context = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function () {
        let font = "10px sans-serif";
        return {
            canvas: this,
            get font() { return font; },
            set font( value ) { if ( !rejected_fonts.has( value ) ) font = value; },
            fillRect() {},
            drawImage() {},
        };
    };
} );

afterAll( () => {
    HTMLCanvasElement.prototype.getContext = original_get_context;
} );


function newFakeIcon( key, width = 16, height = 16 )
{
    return {
        key,
        width,
        height,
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
        draw() {},
    };
}


let text_load;
let maki_load;
let maki_icons;

beforeEach( () => {
    max_texture_size = 16384;
    rejected_fonts = new Set();
    // 文字の画像はすぐにでき上がるものにする
    text_load = jest.spyOn( PinEntity.TextPinEntry.textIconLoader, "load" ).mockImplementation( prop => {
        const icon = newFakeIcon( prop );
        icon.finish();
        return icon;
    } );
    maki_icons = new Map();
    maki_load = jest.spyOn( PinEntity.MakiIconPinEntry.makiIconLoader, "load" ).mockImplementation( id => {
        if ( !maki_icons.has( id ) ) maki_icons.set( id, newFakeIcon( id ) );
        return maki_icons.get( id );
    } );
} );

afterEach( () => {
    text_load.mockRestore();
    maki_load.mockRestore();
} );


/** デバイスの上限 max_texture_dimension_2d */
let max_texture_size;

function newScene()
{
    const viewer = withLogger( { material_cache: {}, getElevations() {} } );
    // 描画を壊す値・読み込めなかった画像のログを受けて捨てる (出力を抑えるため)
    collectLogs( viewer );
    return {
        glenv: { context: { NEAREST: 0x2600, LINEAR: 0x2601 }, device: { get limits() { return { max_texture_dimension_2d: max_texture_size }; } } },
        viewer,
        log( error, source ) { viewer.log( error, source ); },
    };
}


function newPin( cls = PinEntity )
{
    const entity = new cls( newScene() );
    entity.setPosition( new GeoPoint( 139.7, 35.6, 12 ) );
    return entity;
}


function primitives( entity, stage = SCENE_STAGE )
{
    return entity.getPrimitiveProducer().getPrimitives( stage );
}


/** 描いたメッシュの頂点の属性 */
function vertexAttributes( entity )
{
    const [ primitive ] = primitives( entity );
    const { vtype, vertices } = primitive.mesh.data;
    const stride = vtype.reduce( ( sum, attrib ) => sum + attrib.size, 0 );
    const start = name => {
        let s = 0;
        for ( const attrib of vtype ) {
            if ( attrib.name === name ) return s;
            s += attrib.size;
        }
        throw new Error( name );
    };
    const attrib = ( name, size ) => Array.from( vertices.slice( start( name ), start( name ) + size ) );
    return {
        stride,
        count: vertices.length / stride,
        vertices,
        fg_color:     attrib( "a_fg_color", 3 ),
        bg_color:     attrib( "a_bg_color", 3 ),
        border_color: attrib( "a_border_color", 3 ),
        edge_dist:    vertices[start( "a_edge_dist" )],
    };
}


/** 頂点の並びが壊れていない */
function expectWellFormedMesh( entity )
{
    const { stride, vertices } = vertexAttributes( entity );
    expect( vertices.length % stride ).toBe( 0 );
    expect( vertices.every( Number.isFinite ) ).toBe( true );
}


describe( "PinEntity setters", () => {

    test.each( [
        [ "setSize",        [ NaN, 1 ] ],
        [ "setFGColor",     [ 1, NaN, 2 ] ],
        [ "setBGColor",     [ Infinity, 0, 0 ] ],
        [ "setBorderColor", [ 1, NaN, 2 ] ],
        [ "setBorderWidth", NaN ],
        [ "setPosition",    new GeoPoint( NaN, 0, 0 ) ],
    ] )( "%s(%p) does not throw, and drawing does not throw", ( setter, value ) => {
        const entity = newPin();
        expect( () => { entity[setter]( value ); entity[setter]( value ); } ).not.toThrow();
        expect( () => primitives( entity ) ).not.toThrow();
    } );


    test.each( [ "getFGColor", "getBGColor", "getBorderColor" ] )( "%s writes the color into dst and returns dst", getter => {
        const entity = newPin();
        entity.setFGColor( [ 1, 0, 0 ] );
        entity.setBGColor( [ 0, 1, 0 ] );
        entity.setBorderColor( [ 0, 0, 1 ] );
        const expected = { getFGColor: [ 1, 0, 0 ], getBGColor: [ 0, 1, 0 ], getBorderColor: [ 0, 0, 1 ] }[getter];
        const dst = [ 9, 9, 9 ];

        expect( entity[getter]( dst ) ).toBe( dst );
        expect( dst ).toEqual( expected );

        dst[0] = 0.5;
        expect( entity[getter]( [ 0, 0, 0 ] ) ).toEqual( expected );
    } );


    test( "color getters write the default colors when unset, and the background color for the border", () => {
        const entity = newPin();

        expect( entity.getFGColor( [ 0, 0, 0 ] ) ).toEqual( Array.from( PinEntity.DEFAULT_FG_COLOR ) );
        expect( entity.getBGColor( [ 0, 0, 0 ] ) ).toEqual( Array.from( PinEntity.DEFAULT_BG_COLOR ) );
        expect( entity.getBorderColor( [ 0, 0, 0 ] ) ).toEqual( Array.from( PinEntity.DEFAULT_BG_COLOR ) );

        entity.setBGColor( [ 0, 0, 1 ] );
        expect( entity.getBorderColor( [ 0, 0, 0 ] ) ).toEqual( [ 0, 0, 1 ] );
    } );


    test.each( [
        [ "setSize",        [ 0.1, 0.3 ] ],
        [ "setFGColor",     [ 0.1, 0.2, 0.3 ] ],
        [ "setBGColor",     [ 0.1, 0.2, 0.3 ] ],
        [ "setBorderColor", [ 0.1, 0.2, 0.3 ] ],
    ] )( "%s with the same value that float32 cannot represent does not mark dirty", ( setter, value ) => {
        const entity = newPin();
        entity[setter]( value );
        primitives( entity );

        entity[setter]( value );

        expect( entity.getPrimitiveProducer()._dirty ).toBe( false );
    } );

} );


describe( "PinEntity values that would break drawing are replaced", () => {

    test.each( [
        [ "setFGColor", "fg_color", PinEntity.DEFAULT_FG_COLOR ],
        [ "setBGColor", "bg_color", PinEntity.DEFAULT_BG_COLOR ],
    ] )( "%s with a NaN draws the default color", ( setter, attrib, default_color ) => {
        const entity = newPin();
        entity[setter]( [ 1, NaN, 0 ] );

        expectWellFormedMesh( entity );
        expect( vertexAttributes( entity )[attrib] ).toEqual( Array.from( default_color ) );
    } );


    test.each( [ "setFGColor", "setBGColor", "setBorderColor" ] )( "%s with a Float32Array of 4 elements draws the first 3 without breaking the mesh", setter => {
        const entity = newPin();
        entity[setter]( Float32Array.from( [ 1, 0, 0, 1 ] ) );

        expectWellFormedMesh( entity );
    } );


    test( "setSize with a Float32Array of 3 elements keeps only 2 elements", () => {
        const entity = newPin();
        entity.setSize( Float32Array.from( [ 30, 20, 9 ] ) );

        expect( Array.from( entity.parent_props.size ) ).toEqual( [ 30, 20 ] );
    } );


    test( "a border color with a NaN draws the background color", () => {
        const entity = newPin();
        entity.setBGColor( [ 0, 0, 1 ] );
        entity.setBorderColor( [ NaN, 0, 0 ] );

        expect( vertexAttributes( entity ).border_color ).toEqual( [ 0, 0, 1 ] );
    } );


    test( "setBorderWidth with a NaN draws a well-formed mesh", () => {
        const entity = newPin();
        entity.setBorderWidth( NaN );

        expectWellFormedMesh( entity );
    } );


    test( "a NaN border width draws the default border width", () => {
        const entity = newPin();
        entity.setBorderWidth( NaN );

        expect( vertexAttributes( entity ).edge_dist ).toBe( 0 - PinEntity.DEFAULT_BORDER_WIDTH );
    } );


    test.each( [ [ [ NaN, 10 ] ], [ [ -1, 10 ] ], [ [ 1e40, 10 ] ] ] )( "size %p is drawn in the size for the content", size => {
        const reference = newPin();
        const entity = newPin();
        entity.setSize( size );

        expect( entity.entries[0].getSize() ).toBeNull();
        expect( vertexAttributes( entity ).vertices ).toEqual( vertexAttributes( reference ).vertices );
    } );


    test( "size given as one Float64Array rewritten each time changes each time", () => {
        const entity = newPin();
        const size = new Float64Array( 2 );
        for ( const value of [ 10, 20, 30 ] ) {
            size[0] = value;
            size[1] = value;
            entity.setSize( size );
            expect( Array.from( entity.entries[0].getSize() ) ).toEqual( [ value, value ] );
        }
    } );

} );


describe( "PinEntity logs of values that cannot be drawn", () => {

    function summary( logs )
    {
        return logs.map( item => [ item.level, item.source, item.feature ] );
    }


    test( "each value is logged once with its setter as the feature when drawn, not when set", () => {
        const entity = newPin();
        const logs = collectLogs( entity.scene.viewer );
        entity.setSize( [ NaN, 10 ] );
        entity.setFGColor( [ NaN, 0, 0 ] );
        entity.setBGColor( [ 0, Infinity, 0 ] );
        entity.setBorderColor( [ 0, 0, NaN ] );
        entity.setBorderWidth( NaN );
        expect( logs ).toHaveLength( 0 );

        primitives( entity );
        entity.setPosition( new GeoPoint( 139.8, 35.6, 12 ) );
        primitives( entity );

        expect( summary( logs ) ).toEqual( [
            [ "warning", "entity", "PinEntity.setSize()" ],
            [ "warning", "entity", "PinEntity.setFGColor()" ],
            [ "warning", "entity", "PinEntity.setBGColor()" ],
            [ "warning", "entity", "PinEntity.setBorderColor()" ],
            [ "warning", "entity", "PinEntity.setBorderWidth()" ],
        ] );
    } );


    test( "a border width is logged again after a usable one is drawn", () => {
        const entity = newPin();
        const logs = collectLogs( entity.scene.viewer );
        entity.setBorderWidth( NaN );
        primitives( entity );
        entity.setBorderWidth( 2 );
        primitives( entity );
        entity.setBorderWidth( Infinity );
        primitives( entity );

        expect( logs ).toHaveLength( 2 );
    } );


    test( "a font that canvas does not accept is logged when drawn, not when the text is made", () => {
        rejected_fonts.add( "30px bad" );
        rejected_fonts.add( "30px 'bad'" );
        const entity = new TextPinEntity( newScene() );
        const logs = collectLogs( entity.scene.viewer );
        entity.setFontFamily( "bad" );
        entity.setFontSize( 30 );
        entity.setText( "A" );
        entity.setPosition( new GeoPoint( 139.7, 35.6, 12 ) );
        expect( logs ).toHaveLength( 0 );

        primitives( entity );

        expect( summary( logs ) ).toEqual( [ [ "warning", "entity", "TextPinEntity font" ] ] );
    } );


    describe( "a font that canvas does not accept for a text that is still being made", () => {

        let pending_icons;

        beforeEach( () => {
            pending_icons = new Map();
            text_load.mockImplementation( prop => {
                const icon = newFakeIcon( prop );
                if ( prop.text.startsWith( "pending" ) ) pending_icons.set( prop.text, icon );
                else icon.finish();
                return icon;
            } );
            rejected_fonts.add( "30px bad" );
            rejected_fonts.add( "30px 'bad'" );
        } );


        function newShownPin()
        {
            const entity = new TextPinEntity( newScene() );
            const logs = collectLogs( entity.scene.viewer );
            entity.setFontSize( 30 );
            entity.setText( "A" );
            entity.setPosition( new GeoPoint( 139.7, 35.6, 12 ) );
            primitives( entity );
            return { entity, logs };
        }


        test( "is logged when the text is shown, not before", () => {
            const { entity, logs } = newShownPin();
            entity.setFontFamily( "bad" );
            entity.setText( "pending B" );

            primitives( entity );
            expect( logs ).toHaveLength( 0 );

            pending_icons.get( "pending B" ).finish();
            primitives( entity );
            expect( summary( logs ) ).toEqual( [ [ "warning", "entity", "TextPinEntity font" ] ] );
        } );


        test( "is not logged when the text is replaced before it is shown", () => {
            const { entity, logs } = newShownPin();
            entity.setFontFamily( "bad" );
            entity.setText( "pending B" );
            primitives( entity );

            entity.setFontFamily( "serif" );
            entity.setText( "C" );
            primitives( entity );
            pending_icons.get( "pending B" ).finish();
            primitives( entity );

            expect( logs ).toHaveLength( 0 );
        } );


        test( "is not logged again while a text in the default font stays shown", () => {
            const entity = new TextPinEntity( newScene() );
            const logs = collectLogs( entity.scene.viewer );
            entity.setFontFamily( "bad" );
            entity.setFontSize( 30 );
            entity.setText( "A" );
            entity.setPosition( new GeoPoint( 139.7, 35.6, 12 ) );
            primitives( entity );
            expect( logs ).toHaveLength( 1 );

            entity.setFontFamily( "serif" );
            entity.setText( "pending B" );
            primitives( entity );
            entity.setFontFamily( "bad" );
            entity.setText( "pending C" );
            primitives( entity );
            pending_icons.get( "pending B" ).finish();
            primitives( entity );
            pending_icons.get( "pending C" ).finish();
            primitives( entity );

            expect( logs ).toHaveLength( 1 );
        } );

    } );


    test.each( [ 0, -1, NaN, 1e-46 ] )( "a font size %p is logged with setFontSize() as the feature when drawn", font_size => {
        const entity = new TextPinEntity( newScene() );
        const logs = collectLogs( entity.scene.viewer );
        entity.setFontSize( font_size );
        entity.setText( "A" );
        entity.setPosition( new GeoPoint( 139.7, 35.6, 12 ) );
        expect( logs ).toHaveLength( 0 );

        primitives( entity );

        expect( summary( logs ) ).toEqual( [ [ "warning", "entity", "TextPinEntity.setFontSize()" ] ] );
    } );


    test( "a font size of a text whose image cannot be made is not logged", () => {
        text_load.mockImplementation( prop => {
            const icon = newFakeIcon( prop );
            icon.fail();
            return icon;
        } );
        const entity = new TextPinEntity( newScene() );
        const logs = collectLogs( entity.scene.viewer );
        entity.setFontSize( 0 );
        entity.setText( "A" );
        entity.setPosition( new GeoPoint( 139.7, 35.6, 12 ) );

        expect( primitives( entity ) ).toEqual( [] );
        expect( summary( logs ) ).toEqual( [ [ "error", "entity", "text" ] ] );
    } );


    test( "a font size of a text pin over the device texture limit is not logged, and is logged when it fits", () => {
        max_texture_size = 100;
        text_load.mockImplementation( prop => {
            const icon = newFakeIcon( prop, 16, prop.text === "TALL" ? 200 : 16 );
            icon.finish();
            return icon;
        } );
        const entity = new TextPinEntity( newScene() );
        const logs = collectLogs( entity.scene.viewer );
        entity.setFontSize( 0 );
        entity.setText( "TALL" );
        entity.setPosition( new GeoPoint( 139.7, 35.6, 12 ) );

        expect( primitives( entity ) ).toEqual( [] );
        expect( summary( logs ) ).toEqual( [ [ "error", "entity", "PinEntity texture size" ] ] );

        entity.setText( "A" );
        expect( primitives( entity ) ).toHaveLength( 1 );
        expect( summary( logs ) ).toEqual( [
            [ "error", "entity", "PinEntity texture size" ],
            [ "warning", "entity", "TextPinEntity.setFontSize()" ],
        ] );
    } );


    test( "a positive font size that canvas rounds to 0 is logged as such", () => {
        const entity = new TextPinEntity( newScene() );
        const logs = collectLogs( entity.scene.viewer );
        entity.setFontSize( 1e-46 );
        entity.setText( "A" );
        entity.setPosition( new GeoPoint( 139.7, 35.6, 12 ) );

        primitives( entity );

        expect( logs ).toHaveLength( 1 );
        expect( logs[0].message ).toContain( "1e-46, which canvas rounds to 0" );
    } );


    test( "an empty font family is logged with setFontFamily() as the feature when drawn", () => {
        const entity = new TextPinEntity( newScene() );
        const logs = collectLogs( entity.scene.viewer );
        entity.setFontFamily( "" );
        entity.setText( "A" );
        entity.setPosition( new GeoPoint( 139.7, 35.6, 12 ) );
        expect( logs ).toHaveLength( 0 );

        primitives( entity );

        expect( summary( logs ) ).toEqual( [ [ "warning", "entity", "TextPinEntity.setFontFamily()" ] ] );
    } );


    test( "a font family set after the text is made is not logged until a text is made with it", () => {
        const entity = new TextPinEntity( newScene() );
        const logs = collectLogs( entity.scene.viewer );
        entity.setFontFamily( "Arial" );
        entity.setText( "A" );
        entity.setPosition( new GeoPoint( 139.7, 35.6, 12 ) );
        primitives( entity );

        entity.setFontFamily( "" );
        primitives( entity );
        expect( logs ).toHaveLength( 0 );

        entity.setText( "B" );
        primitives( entity );
        expect( summary( logs ) ).toEqual( [ [ "warning", "entity", "TextPinEntity.setFontFamily()" ] ] );

        entity.setFontFamily( "Arial" );
        primitives( entity );
        expect( logs ).toHaveLength( 1 );
    } );


    test( "a font size set after the text is made is not logged until a text is made with it", () => {
        const entity = new TextPinEntity( newScene() );
        const logs = collectLogs( entity.scene.viewer );
        entity.setFontSize( 30 );
        entity.setText( "A" );
        entity.setPosition( new GeoPoint( 139.7, 35.6, 12 ) );
        primitives( entity );

        entity.setFontSize( 0 );
        primitives( entity );
        expect( logs ).toHaveLength( 0 );

        entity.setText( "B" );
        primitives( entity );
        expect( summary( logs ) ).toEqual( [ [ "warning", "entity", "TextPinEntity.setFontSize()" ] ] );
    } );


    test( "a replaced font size stays logged until a text is made with a usable one", () => {
        const entity = new TextPinEntity( newScene() );
        const logs = collectLogs( entity.scene.viewer );
        entity.setFontSize( 0 );
        entity.setText( "A" );
        entity.setPosition( new GeoPoint( 139.7, 35.6, 12 ) );
        primitives( entity );

        entity.setFontSize( 24 );
        primitives( entity );
        entity.setFontSize( -5 );
        primitives( entity );
        expect( logs ).toHaveLength( 1 );

        entity.setFontSize( 24 );
        entity.setText( "B" );
        primitives( entity );
        entity.setFontSize( -5 );
        entity.setText( "C" );
        primitives( entity );
        expect( logs ).toHaveLength( 2 );
    } );


    describe( "a font size of a text that is still being made", () => {

        let pending_icons;

        beforeEach( () => {
            pending_icons = new Map();
            text_load.mockImplementation( prop => {
                const icon = newFakeIcon( prop );
                if ( prop.text.startsWith( "pending" ) ) pending_icons.set( prop.text, icon );
                else icon.finish();
                return icon;
            } );
        } );


        function newShownPin()
        {
            const entity = new TextPinEntity( newScene() );
            const logs = collectLogs( entity.scene.viewer );
            entity.setFontSize( 30 );
            entity.setText( "A" );
            entity.setPosition( new GeoPoint( 139.7, 35.6, 12 ) );
            primitives( entity );
            return { entity, logs };
        }


        test( "is logged when the text is shown, not before", () => {
            const { entity, logs } = newShownPin();
            entity.setFontSize( 0 );
            entity.setText( "pending B" );

            primitives( entity );
            expect( logs ).toHaveLength( 0 );

            pending_icons.get( "pending B" ).finish();
            primitives( entity );
            expect( summary( logs ) ).toEqual( [ [ "warning", "entity", "TextPinEntity.setFontSize()" ] ] );
        } );


        test( "is not logged when the text is replaced before it is shown", () => {
            const { entity, logs } = newShownPin();
            entity.setFontSize( 0 );
            entity.setText( "pending B" );
            primitives( entity );

            entity.setFontSize( 30 );
            entity.setText( "C" );
            primitives( entity );
            pending_icons.get( "pending B" ).finish();
            primitives( entity );

            expect( logs ).toHaveLength( 0 );
        } );


        test( "is not logged again while a text in the default size stays shown", () => {
            const entity = new TextPinEntity( newScene() );
            const logs = collectLogs( entity.scene.viewer );
            entity.setFontSize( 0 );
            entity.setText( "A" );
            entity.setPosition( new GeoPoint( 139.7, 35.6, 12 ) );
            primitives( entity );
            expect( logs ).toHaveLength( 1 );

            entity.setFontSize( 30 );
            entity.setText( "pending B" );
            primitives( entity );
            entity.setFontSize( -5 );
            entity.setText( "pending C" );
            primitives( entity );
            pending_icons.get( "pending B" ).finish();
            primitives( entity );
            pending_icons.get( "pending C" ).finish();
            primitives( entity );

            expect( logs ).toHaveLength( 1 );
        } );

    } );


    describe( "a font family of a text that is still being made", () => {

        let pending_icons;

        beforeEach( () => {
            pending_icons = new Map();
            text_load.mockImplementation( prop => {
                const icon = newFakeIcon( prop );
                if ( prop.text.startsWith( "pending" ) ) pending_icons.set( prop.text, icon );
                else icon.finish();
                return icon;
            } );
        } );


        function newShownPin()
        {
            const entity = new TextPinEntity( newScene() );
            const logs = collectLogs( entity.scene.viewer );
            entity.setFontFamily( "Georgia" );
            entity.setText( "A" );
            entity.setPosition( new GeoPoint( 139.7, 35.6, 12 ) );
            primitives( entity );
            return { entity, logs };
        }


        test( "is logged when the text is shown, not before", () => {
            const { entity, logs } = newShownPin();
            entity.setFontFamily( "" );
            entity.setText( "pending B" );

            primitives( entity );
            expect( logs ).toHaveLength( 0 );

            pending_icons.get( "pending B" ).finish();
            primitives( entity );
            expect( summary( logs ) ).toEqual( [ [ "warning", "entity", "TextPinEntity.setFontFamily()" ] ] );
        } );


        test( "is not logged when the text is replaced before it is shown", () => {
            const { entity, logs } = newShownPin();
            entity.setFontFamily( "" );
            entity.setText( "pending B" );
            primitives( entity );

            entity.setFontFamily( "Georgia" );
            entity.setText( "C" );
            primitives( entity );
            pending_icons.get( "pending B" ).finish();
            primitives( entity );

            expect( logs ).toHaveLength( 0 );
        } );


        test( "is not logged again while a text in the default font family stays shown", () => {
            const entity = new TextPinEntity( newScene() );
            const logs = collectLogs( entity.scene.viewer );
            entity.setFontFamily( "" );
            entity.setText( "A" );
            entity.setPosition( new GeoPoint( 139.7, 35.6, 12 ) );
            primitives( entity );
            expect( logs ).toHaveLength( 1 );

            entity.setFontFamily( "Georgia" );
            entity.setText( "pending B" );
            primitives( entity );
            entity.setFontFamily( "" );
            entity.setText( "pending C" );
            primitives( entity );
            pending_icons.get( "pending B" ).finish();
            primitives( entity );
            pending_icons.get( "pending C" ).finish();
            primitives( entity );

            expect( logs ).toHaveLength( 1 );
        } );

    } );


    test( "only the position is logged while the position cannot be drawn", () => {
        const entity = newPin();
        const logs = collectLogs( entity.scene.viewer );
        entity.setBorderWidth( NaN );
        entity.setPosition( new GeoPoint( NaN, 0, 0 ) );

        primitives( entity );

        expect( summary( logs ) ).toEqual( [ [ "error", "entity", "AbstractPointEntity.setPosition()" ] ] );
    } );

} );


describe( "PinEntity position and width", () => {

    test( "a position that cannot be drawn draws nothing for SCENE and RID", () => {
        const entity = newPin();
        expect( primitives( entity ) ).toHaveLength( 1 );

        entity.setPosition( new GeoPoint( 139.7, NaN, 0 ) );

        expect( primitives( entity, SCENE_STAGE ) ).toEqual( [] );
        expect( primitives( entity, RID_STAGE ) ).toEqual( [] );
        expect( entity.getBounds().is_empty ).toBe( true );
    } );


    test( "a pin wider than the texture limit draws nothing, and draws again when it fits", () => {
        const entity = newPin( MakiPinEntity );
        maki_icons.set( "wide", newFakeIcon( "wide", 5000, 16 ) );
        entity.setMakiId( "wide" );
        maki_icons.get( "wide" ).finish();

        expect( primitives( entity, SCENE_STAGE ) ).toEqual( [] );
        expect( primitives( entity, RID_STAGE ) ).toEqual( [] );

        entity.setMakiId( "bus" );
        maki_icons.get( "bus" ).finish();
        expect( primitives( entity ) ).toHaveLength( 1 );
    } );


    test( "a pin taller than the device texture limit draws nothing with one error until it fits", () => {
        max_texture_size = 100;
        const entity = newPin( MakiPinEntity );
        const logs = collectLogs( entity.scene.viewer );
        maki_icons.set( "tall", newFakeIcon( "tall", 16, 200 ) );
        entity.setMakiId( "tall" );
        maki_icons.get( "tall" ).finish();

        expect( primitives( entity, SCENE_STAGE ) ).toEqual( [] );
        expect( primitives( entity, RID_STAGE ) ).toEqual( [] );
        expect( logs.map( item => [ item.level, item.code, item.source, item.feature ] ) ).toEqual( [ [ "error", "exceeded_limit", "entity", "PinEntity texture size" ] ] );
        expect( logs[0].message ).toBe( "the texture size of the pin is 18x202 pixels, more than the device limit 100; the entity is not drawn" );

        entity.setMakiId( "bus" );
        maki_icons.get( "bus" ).finish();
        expect( primitives( entity ) ).toHaveLength( 1 );
        expect( logs ).toHaveLength( 1 );

        entity.setMakiId( "tall" );
        primitives( entity );
        expect( logs ).toHaveLength( 2 );
    } );


    test( "a text pin wider than a small device texture limit draws nothing with one error", () => {
        max_texture_size = 17;
        const entity = newPin( TextPinEntity );
        const logs = collectLogs( entity.scene.viewer );
        entity.setText( "A" );

        expect( primitives( entity ) ).toEqual( [] );
        expect( logs.map( item => [ item.level, item.code, item.feature ] ) ).toEqual( [ [ "error", "exceeded_limit", "PinEntity texture size" ] ] );
        expect( logs[0].message ).toBe( "the texture size of the pin is 18x18 pixels, more than the device limit 17; the entity is not drawn" );
    } );


    test.each( [
        [ "width",  16, 10 ],
        [ "height", 10, 16 ],
    ] )( "a pin whose texture %s equals the device limit is drawn without a log", ( _name, width, height ) => {
        max_texture_size = 18;
        const entity = newPin( MakiPinEntity );
        const logs = collectLogs( entity.scene.viewer );
        maki_icons.set( "icon", newFakeIcon( "icon", width, height ) );
        entity.setMakiId( "icon" );
        maki_icons.get( "icon" ).finish();

        const [ primitive ] = primitives( entity );
        expect( primitive ).toBeDefined();
        expect( logs ).toEqual( [] );
        const canvas = primitive.properties.image.canvas;
        expect( Math.max( canvas.width, canvas.height ) ).toBe( 18 );
    } );


    test( "a scalable Maki icon in a size above the device texture limit draws nothing", () => {
        const entity = newPin( MakiPinEntity );
        const icon = newFakeIcon( "bus" );
        icon.is_scalable = true;
        maki_icons.set( "bus", icon );
        entity.setMakiId( "bus" );
        icon.finish();
        expect( primitives( entity ) ).toHaveLength( 1 );

        entity.setSize( [ 20, 30000 ] );

        expect( primitives( entity ) ).toEqual( [] );

        entity.setSize( [ 20, 30 ] );

        expect( primitives( entity ) ).toHaveLength( 1 );
    } );


    test( "alternating between the width limit and the device size limit logs each change", () => {
        max_texture_size = 100;
        const entity = newPin( MakiPinEntity );
        const logs = collectLogs( entity.scene.viewer );
        maki_icons.set( "wide", newFakeIcon( "wide", 5000, 16 ) );
        maki_icons.set( "tall", newFakeIcon( "tall", 16, 200 ) );
        maki_icons.get( "wide" ).finish();
        maki_icons.get( "tall" ).finish();

        for ( const id of [ "wide", "tall", "wide", "tall" ] ) {
            entity.setMakiId( id );
            primitives( entity );
        }

        expect( logs.map( item => item.feature ) ).toEqual( [
            "PinEntity texture width",
            "PinEntity texture size",
            "PinEntity texture width",
            "PinEntity texture size",
        ] );
    } );

} );


describe( "TextPinEntity font", () => {

    function lastTextProps()
    {
        return text_load.mock.calls[text_load.mock.calls.length - 1][0];
    }


    test( "a font that canvas does not accept makes the text with the default font family and size", () => {
        rejected_fonts.add( "30px bad" );
        rejected_fonts.add( "30px 'bad'" );
        const entity = new TextPinEntity( newScene() );
        entity.setFontFamily( "bad" );
        entity.setFontSize( 30 );
        entity.setText( "A" );

        entity.setPosition( new GeoPoint( 139.7, 35.6, 12 ) );

        expect( lastTextProps().props.font_family ).toBe( PinEntity.DEFAULT_FONT_FAMILY );
        expect( lastTextProps().props.font_size ).toBe( PinEntity.DEFAULT_FONT_SIZE );
        expect( primitives( entity ) ).toHaveLength( 1 );
    } );


    test( "a font that canvas accepts is used as given", () => {
        const entity = new TextPinEntity( newScene() );
        entity.setFontFamily( "serif" );
        entity.setFontSize( 24 );

        entity.setPosition( new GeoPoint( 139.7, 35.6, 12 ) );

        expect( lastTextProps().props.font_family ).toBe( "serif" );
        expect( lastTextProps().props.font_size ).toBe( 24 );
    } );


    // 1e-46 は単精度で 0 になり、canvas は 0px として受け付けて何も描かない
    test.each( [ NaN, 0, -1, Infinity, 1e-46 ] )( "a font size %p that is not a finite number greater than 0 in single precision makes the text in the default size", font_size => {
        const entity = new TextPinEntity( newScene() );
        entity.setFontSize( font_size );
        entity.setText( "A" );

        entity.setPosition( new GeoPoint( 139.7, 35.6, 12 ) );

        expect( lastTextProps().props.font_size ).toBe( PinEntity.DEFAULT_FONT_SIZE );
        expect( primitives( entity ) ).toHaveLength( 1 );
    } );


    test( "an empty font family makes the text in the default font family", () => {
        const entity = new TextPinEntity( newScene() );
        entity.setFontFamily( "" );
        entity.setText( "A" );

        entity.setPosition( new GeoPoint( 139.7, 35.6, 12 ) );

        expect( lastTextProps().props.font_family ).toBe( PinEntity.DEFAULT_FONT_FAMILY );
        expect( primitives( entity ) ).toHaveLength( 1 );
    } );


    test( "a font family \"Arial\" makes the text in Arial", () => {
        const entity = new TextPinEntity( newScene() );
        entity.setFontFamily( "Arial" );
        entity.setText( "A" );

        entity.setPosition( new GeoPoint( 139.7, 35.6, 12 ) );

        expect( lastTextProps().props.font_family ).toBe( "Arial" );
    } );


    test.each( [ "sans-serif", "serif", "Noto Sans JP" ] )( "a font family %p that canvas accepts without quotes is given without quotes", font_family => {
        expect( TextIconLoader.getFont( { font_family, font_size: 20 } ) ).toBe( "20px " + font_family );
    } );


    test( "a font family that canvas does not accept without quotes is given in quotes", () => {
        rejected_fonts.add( "20px M PLUS 1p" );

        expect( TextIconLoader.getFont( { font_family: "M PLUS 1p", font_size: 20 } ) ).toBe( "20px 'M PLUS 1p'" );
    } );


    test.each( [ "Arial, sans-serif", "/ 40px serif", "serif/2" ] )( "a font family %p is given in quotes as one font name", font_family => {
        expect( TextIconLoader.getFont( { font_family, font_size: 20 } ) ).toBe( "20px '" + font_family + "'" );
    } );


    test( "the default font that replaces a font canvas does not accept is the generic sans-serif", () => {
        rejected_fonts.add( "30px bad" );
        rejected_fonts.add( "30px 'bad'" );
        const entity = new TextPinEntity( newScene() );
        const logs = collectLogs( entity.scene.viewer );
        entity.setFontFamily( "bad" );
        entity.setFontSize( 30 );
        entity.setText( "A" );
        entity.setPosition( new GeoPoint( 139.7, 35.6, 12 ) );

        primitives( entity );

        expect( logs[0].message ).toContain( JSON.stringify( PinEntity.DEFAULT_FONT_SIZE + "px sans-serif" ) );
    } );

} );


describe( "Pin images while the next one loads", () => {

    test( "a Maki pin keeps the mesh of the shown icon until the next icon loads", () => {
        const entity = newPin( MakiPinEntity );
        entity.setMakiId( "bus" );
        maki_icons.get( "bus" ).finish();
        const [ shown ] = primitives( entity );
        const mesh = shown.mesh;

        entity.setMakiId( "car" );

        expect( primitives( entity ) ).toEqual( [ shown ] );
        expect( shown.mesh ).toBe( mesh );

        maki_icons.get( "car" ).finish();

        expect( primitives( entity ) ).toEqual( [ shown ] );
        expect( shown.mesh ).not.toBe( mesh );
    } );


    test( "a Maki pin set to \"\" stops drawing at once", () => {
        const entity = newPin( MakiPinEntity );
        entity.setMakiId( "bus" );
        maki_icons.get( "bus" ).finish();
        expect( primitives( entity ) ).toHaveLength( 1 );

        entity.setMakiId( "" );

        expect( primitives( entity ) ).toEqual( [] );
    } );


    test( "a text pin keeps the mesh of the shown text until the next text is made", () => {
        const pending = [];
        text_load.mockImplementation( prop => {
            const icon = newFakeIcon( prop );
            pending.push( icon );
            return icon;
        } );
        const entity = newPin( TextPinEntity );
        entity.setText( "A" );
        pending.forEach( icon => icon.finish() );
        const [ shown ] = primitives( entity );
        const mesh = shown.mesh;

        entity.setText( "B" );

        expect( primitives( entity ) ).toEqual( [ shown ] );
        expect( shown.mesh ).toBe( mesh );

        pending[pending.length - 1].finish();

        expect( primitives( entity ) ).toEqual( [ shown ] );
        expect( shown.mesh ).not.toBe( mesh );
    } );

} );


describe( "Pin images that fail", () => {

    test( "a Maki icon that fails to load draws nothing and does not throw", () => {
        const entity = newPin( MakiPinEntity );
        entity.setMakiId( "missing" );

        expect( () => maki_icons.get( "missing" ).fail() ).not.toThrow();
        expect( primitives( entity ) ).toEqual( [] );
    } );


    test( "a superseded Maki icon that fails later does not change the drawing", () => {
        const entity = newPin( MakiPinEntity );
        entity.setMakiId( "bus" );
        maki_icons.get( "bus" ).finish();
        entity.setMakiId( "missing" );
        entity.setMakiId( "bus" );

        maki_icons.get( "missing" ).fail();

        expect( primitives( entity ) ).toHaveLength( 1 );
    } );

} );
