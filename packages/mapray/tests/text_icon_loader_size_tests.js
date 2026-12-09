// TextIconLoader が上限を超える文字の画像を、canvas を作る前に断ることを検証する。
// 画像の大きさは measureText の結果で決まるので、font の px に比例する寸法を返す canvas に差し替える。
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


let TextIconLoader;
let IconLoaderItem;
let PinEntity;
let TextPinEntity;
let GeoPoint;
let Dom;

let original_get_context;

beforeAll( () => {
    // IconLoader は読み込み時に文字の計測用の context を作るので、読み込む前に差し替える
    original_get_context = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function () {
        return {
            canvas: this,
            font: "10px sans-serif",
            measureText() {
                const px = parseFloat( this.font );
                return { actualBoundingBoxLeft: 0, actualBoundingBoxRight: 0.6 * px, actualBoundingBoxAscent: 0.8 * px, actualBoundingBoxDescent: 0.2 * px };
            },
            fillText() {},
            fillRect() {},
            drawImage() {},
        };
    };
    ( { TextIconLoader, IconLoaderItem } = require( "../dist/es/IconLoader" ) );
    PinEntity     = require( "../dist/es/PinEntity" ).default;
    TextPinEntity = require( "../dist/es/TextPinEntity" ).default;
    GeoPoint      = require( "../dist/es/GeoPoint" ).default;
    Dom           = require( "../dist/es/util/Dom" ).default;
} );

afterAll( () => {
    HTMLCanvasElement.prototype.getContext = original_get_context;
} );


let create_canvas;

beforeEach( () => {
    create_canvas = jest.spyOn( Dom, "createCanvasContext" );
} );

afterEach( () => {
    create_canvas.mockRestore();
} );


function loadText( props )
{
    const item = new TextIconLoader( { retain: false } ).load( { text: "A", props } );
    return new Promise( resolve => item.onEnd( resolve ) );
}


function largestCanvasSide()
{
    return Math.max( 0, ...create_canvas.mock.calls.map( ( [ width, height ] ) => Math.max( width, height ) ) );
}


describe( "TextIconLoader image size", () => {

    test( "an image larger than max_image_size fails with exceeded_limit before the canvas is made", async () => {
        const item = await loadText( { font_family: "sans-serif", font_size: 1000000, max_image_size: 4096 } );

        expect( item.status ).toBe( IconLoaderItem.Status.ABORTED );
        expect( item.error.code ).toBe( "exceeded_limit" );
        expect( largestCanvasSide() ).toBeLessThanOrEqual( 4096 );
    } );


    test( "an image as large as max_image_size is made", async () => {
        // 30px の画像は 1 + 30 の 31 px 四方
        const item = await loadText( { font_family: "sans-serif", font_size: 30, max_image_size: 31 } );

        expect( item.status ).toBe( IconLoaderItem.Status.LOADED );
        expect( create_canvas ).toHaveBeenLastCalledWith( 31, 31 );
    } );

} );


describe( "TextPinEntity with a font size too large for the texture", () => {

    function newScene()
    {
        const viewer = withLogger( { material_cache: {}, getElevations() {} } );
        return {
            glenv: { context: { NEAREST: 0x2600, LINEAR: 0x2601 }, device: { limits: { max_texture_dimension_2d: 16384 } } },
            viewer,
            log( error, source ) { viewer.log( error, source ); },
        };
    }


    test( "logs an error and draws nothing without making a canvas larger than the limit", async () => {
        const load = jest.spyOn( PinEntity.TextPinEntry.textIconLoader, "load" );
        const entity = new TextPinEntity( newScene() );
        const logs = collectLogs( entity.scene.viewer );
        entity.setFontSize( 1000000 );
        entity.setText( "A" );
        entity.setPosition( new GeoPoint( 139.7, 35.6, 12 ) );
        await new Promise( resolve => load.mock.results[0].value.onEnd( resolve ) );
        load.mockRestore();

        expect( entity.getPrimitiveProducer().getPrimitives( { getRenderTarget: () => "SCENE" } ) ).toEqual( [] );
        expect( logs.map( item => [ item.level, item.feature, item.code ] ) ).toEqual( [ [ "error", "text", "exceeded_limit" ] ] );
        expect( largestCanvasSide() ).toBeLessThanOrEqual( PinEntity.MAX_IMAGE_WIDTH );
    } );

} );
