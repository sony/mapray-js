import RastermapTilesPolygonEntity from "../dist/es/RastermapTilesPolygonEntity";
import RastermapTilesPolygonAnimationEntity from "../dist/es/RastermapTilesPolygonAnimationEntity";
import AbstractRastermapTilesPolygonEntity from "../dist/es/AbstractRastermapTilesPolygonEntity";
import { createGLStub } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub } from "./mocks/glenv-stub.js";
import ImageProvider from "../dist/es/ImageProvider";
import AltitudeMode from "../dist/es/AltitudeMode";
import TileTextureCache from "../dist/es/TileTextureCache";
import { createViewStage, stageValuesOf } from "./helpers/stage_uniforms";
import RastermapTilesPolygonPipeline from "../dist/es/RastermapTilesPolygonPipeline";
import { SHARED_BLOCK_ENTRIES } from "../dist/es/StageBlocks";

const ColorTableMode = AbstractRastermapTilesPolygonEntity.ColorTableMode;


let original_get_context;
let put_pixels;

beforeEach( () => {
    // jest.setup.cjs のスタブは canvas を返さないので、テクスチャの元画像を作れない
    original_get_context = HTMLCanvasElement.prototype.getContext;
    put_pixels = [];
    HTMLCanvasElement.prototype.getContext = function ( context_id, ...args ) {
        if ( context_id !== "2d" ) return original_get_context.call( this, context_id, ...args );
        return {
            canvas: this,
            createImageData: ( w, h ) => ( { data: new Uint8ClampedArray( w * h * 4 ) } ),
            putImageData: image_data => { put_pixels.push( Array.from( image_data.data ) ); },
        };
    };
} );

afterEach( () => {
    HTMLCanvasElement.prototype.getContext = original_get_context;
} );


function newScene()
{
    const stub = createGLStub();
    return { stub, scene: { glenv: createGLEnvStub( stub ) } };
}


/** カラーテーブルのテクスチャに最後に設定した縮小フィルタ */
function lastMinFilter( stub )
{
    const gl = stub.gl;
    const calls = stub.of( "texParameteri" ).filter( c => c.args[1] === gl.TEXTURE_MIN_FILTER );
    return calls[calls.length - 1].args[2];
}


describe.each( [
    [ "RastermapTilesPolygonEntity",          RastermapTilesPolygonEntity ],
    [ "RastermapTilesPolygonAnimationEntity", RastermapTilesPolygonAnimationEntity ],
] )( "%s display settings", ( _name, EntityClass ) => {

    test( "grid is visible and alpha blending is disabled by default", () => {
        const { scene } = newScene();
        const entity = new EntityClass( scene );

        expect( entity.grid_visibility ).toBe( true );
        expect( entity.alpha_enabled ).toBe( false );
    } );


    test( "setGridVisibility reaches the material that draws the entity", () => {
        const { scene } = newScene();
        const entity = new EntityClass( scene );

        entity.setGridVisibility( false );

        expect( entity.grid_visibility ).toBe( false );
        expect( entity.getMaterial().gridVisibility ).toBe( false );

        entity.setGridVisibility( true );

        expect( entity.grid_visibility ).toBe( true );
        expect( entity.getMaterial().gridVisibility ).toBe( true );
    } );


    test( "setAlphaEnabled reaches the material that draws the entity", () => {
        const { scene } = newScene();
        const entity = new EntityClass( scene );

        entity.setAlphaEnabled( true );

        expect( entity.alpha_enabled ).toBe( true );
        expect( entity.getMaterial().alpha_enable ).toBe( true );

        entity.setAlphaEnabled( false );

        expect( entity.alpha_enabled ).toBe( false );
        expect( entity.getMaterial().alpha_enable ).toBe( false );
    } );


    test( "setColorTable passes the colors and the range to the material", () => {
        const { scene } = newScene();
        const entity = new EntityClass( scene );
        const colors = [ [ 0, 0, 1, 1 ], [ 1, 0, 0, 1 ] ];

        entity.setColorTable( colors, -10, 10, ColorTableMode.LINEAR );

        const material = entity.getMaterial();
        expect( material._color_table_min ).toBe( -10 );
        expect( material._color_table_max ).toBe( 10 );
        expect( put_pixels[put_pixels.length - 1] ).toEqual( [ 0, 0, 255, 255, 255, 0, 0, 255 ] );
    } );


    test( "setColorTable samples the table without interpolation in STEP mode", () => {
        const { stub, scene } = newScene();
        const entity = new EntityClass( scene );
        const colors = [ [ 0, 0, 1, 1 ], [ 1, 0, 0, 1 ] ];

        entity.setColorTable( colors, 0, 1, ColorTableMode.STEP );
        expect( lastMinFilter( stub ) ).toBe( stub.gl.NEAREST );

        entity.setColorTable( colors, 0, 1, ColorTableMode.LINEAR );
        expect( lastMinFilter( stub ) ).toBe( stub.gl.LINEAR );
    } );


    test( "setColorTable throws for an empty color list", () => {
        const { scene } = newScene();
        const entity = new EntityClass( scene );

        expect( () => entity.setColorTable( [], 0, 1, ColorTableMode.LINEAR ) ).toThrow( "colors must contain at least one color" );
    } );


    test( "setColorTable deletes the color table texture it replaces", () => {
        const { stub, scene } = newScene();
        const entity = new EntityClass( scene );
        const colors = [ [ 0, 0, 1, 1 ], [ 1, 0, 0, 1 ] ];

        entity.setColorTable( colors, 0, 1, ColorTableMode.LINEAR );
        entity.setColorTable( colors, 0, 1, ColorTableMode.STEP );

        const created = stub.of( "createTexture" ).map( c => c.result );
        expect( created.length ).toBe( 3 );
        expect( stub.of( "deleteTexture" ).map( c => c.args[0] ) ).toEqual( created.slice( 0, 2 ) );
    } );


    test( "dispose deletes the color table textures of the material", () => {
        const { stub, scene } = newScene();
        const entity = new EntityClass( scene );

        entity.setColorTable( [ [ 0, 0, 1, 1 ] ], 0, 1, ColorTableMode.LINEAR );
        entity.dispose();

        const created = stub.of( "createTexture" ).map( c => c.result );
        expect( stub.of( "deleteTexture" ).map( c => c.args[0] ) ).toEqual( created );
    } );


    test( "ColorTableMode is reachable from the concrete class", () => {
        expect( EntityClass.ColorTableMode ).toBe( ColorTableMode );
    } );
} );


test( "ColorTableMode has string values and cannot be modified", () => {
    expect( ColorTableMode ).toEqual( { LINEAR: "linear", STEP: "step" } );
    expect( Object.isFrozen( ColorTableMode ) ).toBe( true );
} );


function heightmapProvider()
{
    return new ImageProvider( {
        init: async () => ( {
            image_size: 256,
            zoom_level_range: new ImageProvider.Range( 0, 2 ),
            pixel_format: { type: "height", min_value: 0, max_value: 10 },
        } ),
        requestTile: () => new Promise( () => {} ),
    } );
}


function colormapProvider()
{
    return new ImageProvider( {
        init: async () => ( { image_size: 256, zoom_level_range: new ImageProvider.Range( 0, 2 ) } ),
        requestTile: () => new Promise( () => {} ),
    } );
}


/**
 * TileTextureCache の初期化と解放を差し替え、作られたキャッシュと解放されたキャッシュを記録する。
 * キャッシュ自身の解放 (テクスチャの削除と取り消し) は tile_texture_cache_tests.js が確かめる。
 */
function spyTileCaches( init = () => Promise.resolve() )
{
    const created = [];
    const disposed = [];
    jest.spyOn( TileTextureCache.prototype, "init" ).mockImplementation( function () { created.push( this ); return init(); } );
    jest.spyOn( TileTextureCache.prototype, "dispose" ).mockImplementation( function () { disposed.push( this ); } );
    return { created, disposed };
}


describe.each( [
    [ "RastermapTilesPolygonEntity", RastermapTilesPolygonEntity, async entity => {
        await entity.setBaseColormap( colormapProvider() );
        await entity.setColormap( colormapProvider() );
        await entity.setHeightmapMainSub( heightmapProvider(), heightmapProvider() );
    }, 4 ],
    [ "RastermapTilesPolygonAnimationEntity", RastermapTilesPolygonAnimationEntity, async entity => {
        await entity.setBaseColormap( colormapProvider() );
        await entity.setColormapFromTo( colormapProvider(), colormapProvider() );
        await entity.setHeightmapFromTo( heightmapProvider(), heightmapProvider(), heightmapProvider() );
    }, 6 ],
] )( "%s dispose", ( _name, EntityClass, setSources, num_caches ) => {

    afterEach( () => {
        jest.restoreAllMocks();
    } );


    test( "dispose releases the tile cache of every colormap and heightmap", async () => {
        const { scene } = newScene();
        const entity = new EntityClass( scene );
        const { created, disposed } = spyTileCaches();

        await setSources( entity );
        expect( created.length ).toBe( num_caches );
        expect( disposed.length ).toBe( 0 );

        entity.dispose();

        expect( new Set( disposed ) ).toEqual( new Set( created ) );
        expect( disposed.length ).toBe( num_caches );
    } );


    test( "a colormap that finishes loading after dispose is released and not kept", async () => {
        const { scene } = newScene();
        const entity = new EntityClass( scene );
        let finish;
        const { created, disposed } = spyTileCaches( () => new Promise( resolve => { finish = resolve; } ) );

        const loading = entity.setBaseColormap( colormapProvider() );
        entity.dispose();
        finish();
        await loading;

        expect( created.length ).toBe( 1 );
        expect( disposed ).toEqual( created );
        expect( entity._base_colormap ).toBeUndefined();
    } );
} );



// heightmap は表示色をほかの注記エンティティと同じ描画先の係数で変換する。大気のブロックの露出の逆数 (u_inv_ldr_exposure) は読まない
test( "the heightmap scene variant reads the view block, whose display_to_scene follows the stage's ldr_output", () => {
    expect( RastermapTilesPolygonPipeline.SCENE_DRAW_BINDINGS.entries ).toContain( SHARED_BLOCK_ENTRIES.view );
    expect( RastermapTilesPolygonPipeline.DRAW_UNIFORMS.get( "u_display_to_scene" ) ).toBeUndefined();
    const stage = createViewStage();
    for ( const ldr_output of [ false, true ] ) {
        stage.ldr_output = ldr_output;
        expect( stageValuesOf( stage, SHARED_BLOCK_ENTRIES.view ).u_display_to_scene ).toBe( ldr_output ? 1.0 : 0.125 );
    }
} );


describe.each( [
    [ "RastermapTilesPolygonEntity",          RastermapTilesPolygonEntity ],
    [ "RastermapTilesPolygonAnimationEntity", RastermapTilesPolygonAnimationEntity ],
] )( "%s altitude mode", ( _name, EntityClass ) => {

    test( "altitude_mode is CLAMP during and after construction", () => {
        const observed = [];
        class SubEntity extends EntityClass {
            createProducer() {
                observed.push( this.altitude_mode );
                return super.createProducer();
            }
        }
        const { scene } = newScene();
        const entity = new SubEntity( scene );

        expect( observed ).toEqual( [ AltitudeMode.CLAMP ] );
        expect( entity.altitude_mode ).toBe( AltitudeMode.CLAMP );
    } );


    test( "setAltitudeMode accepts CLAMP", () => {
        const { scene } = newScene();
        const entity = new EntityClass( scene );

        expect( () => entity.setAltitudeMode( AltitudeMode.CLAMP ) ).not.toThrow();
        expect( entity.altitude_mode ).toBe( AltitudeMode.CLAMP );
    } );


    test.each( [
        [ "ABSOLUTE", AltitudeMode.ABSOLUTE ],
        [ "RELATIVE", AltitudeMode.RELATIVE ],
    ] )( "setAltitudeMode rejects %s and keeps CLAMP", ( _mode_name, mode ) => {
        const { scene } = newScene();
        const entity = new EntityClass( scene );

        expect( () => entity.setAltitudeMode( mode ) ).toThrow( "altitude must be CLAMP" );
        expect( entity.altitude_mode ).toBe( AltitudeMode.CLAMP );
    } );
} );
