import TextEntity from "../dist/es/TextEntity";
import GeoPoint from "../dist/es/GeoPoint";


function newScene()
{
    // TextEntity の生成と setter だけに足りる偽の Scene。
    // PrimitiveProducer は描画の primitive を作るときにしか glenv を使わないので、ここでは参照されない。
    return {
        glenv: {},
    };
}


// TextEntity には色の公開 getter が無いので、描画に使う値を直接読む
function drawValues( entity )
{
    return entity.getDrawValues();
}


test( "TextEntity.setColor does not affect another instance", () => {
    const a = new TextEntity( newScene() );
    const b = new TextEntity( newScene() );

    a.setColor( [ 0.125, 0.25, 0.75 ] );
    b.setColor( [ 0.875, 0.5, 0.375 ] );

    expect( Array.from( drawValues( a ).color ) ).toEqual( [ 0.125, 0.25, 0.75, 1.0 ] );
    expect( Array.from( drawValues( b ).color ) ).toEqual( [ 0.875, 0.5, 0.375, 1.0 ] );
} );


test( "TextEntity.setStrokeColor does not affect another instance", () => {
    const a = new TextEntity( newScene() );
    const b = new TextEntity( newScene() );

    a.setStrokeColor( [ 0.125, 0.25, 0.75 ] );
    b.setStrokeColor( [ 0.875, 0.5, 0.375 ] );

    expect( Array.from( drawValues( a ).stroke_color ) ).toEqual( [ 0.125, 0.25, 0.75, 1.0 ] );
    expect( Array.from( drawValues( b ).stroke_color ) ).toEqual( [ 0.875, 0.5, 0.375, 1.0 ] );
} );


test( "TextEntity.setBackgroundColor does not affect another instance", () => {
    const a = new TextEntity( newScene() );
    const b = new TextEntity( newScene() );

    a.setBackgroundColor( [ 0.125, 0.25, 0.75 ] );
    b.setBackgroundColor( [ 0.875, 0.5, 0.375 ] );

    expect( Array.from( drawValues( a ).bg_color ) ).toEqual( [ 0.125, 0.25, 0.75, 1.0 ] );
    expect( Array.from( drawValues( b ).bg_color ) ).toEqual( [ 0.875, 0.5, 0.375, 1.0 ] );
} );


test( "TextEntity colors from json do not affect another instance", () => {
    const json_a = {
        entries: [],
        color:        [ 0.125, 0.25, 0.75 ],
        stroke_color: [ 0.375, 0.625, 0.875 ],
        bg_color:     [ 0.0625, 0.1875, 0.4375 ],
    };
    const json_b = {
        entries: [],
        color:        [ 0.875, 0.5, 0.375 ],
        stroke_color: [ 0.75, 0.25, 0.125 ],
        bg_color:     [ 0.9375, 0.8125, 0.5625 ],
    };

    const a = new TextEntity( newScene(), { json: json_a } );
    const b = new TextEntity( newScene(), { json: json_b } );

    expect( Array.from( drawValues( a ).color ) ).toEqual( [ 0.125, 0.25, 0.75, 1.0 ] );
    expect( Array.from( drawValues( a ).stroke_color ) ).toEqual( [ 0.375, 0.625, 0.875, 1.0 ] );
    expect( Array.from( drawValues( a ).bg_color ) ).toEqual( [ 0.0625, 0.1875, 0.4375, 1.0 ] );
    expect( Array.from( drawValues( b ).color ) ).toEqual( [ 0.875, 0.5, 0.375, 1.0 ] );
    expect( Array.from( drawValues( b ).stroke_color ) ).toEqual( [ 0.75, 0.25, 0.125, 1.0 ] );
    expect( Array.from( drawValues( b ).bg_color ) ).toEqual( [ 0.9375, 0.8125, 0.5625, 1.0 ] );
} );


test( "TextEntity.setColor leaves TextEntity.DEFAULT_COLOR unchanged", () => {
    const before = Array.from( TextEntity.DEFAULT_COLOR );

    const entity = new TextEntity( newScene() );
    entity.setColor( [ 0.125, 0.25, 0.75 ] );

    expect( Array.from( TextEntity.DEFAULT_COLOR ) ).toEqual( before );
} );


test( "TextEntity.setStrokeColor leaves TextEntity.DEFAULT_STROKE_COLOR unchanged", () => {
    const before = Array.from( TextEntity.DEFAULT_STROKE_COLOR );

    const entity = new TextEntity( newScene() );
    entity.setStrokeColor( [ 0.125, 0.25, 0.75 ] );

    expect( Array.from( TextEntity.DEFAULT_STROKE_COLOR ) ).toEqual( before );
} );


test( "TextEntity.setBackgroundColor leaves TextEntity.DEFAULT_BG_COLOR unchanged", () => {
    const before = Array.from( TextEntity.DEFAULT_BG_COLOR );

    const entity = new TextEntity( newScene() );
    entity.setBackgroundColor( [ 0.125, 0.25, 0.75 ] );

    expect( Array.from( TextEntity.DEFAULT_BG_COLOR ) ).toEqual( before );
} );


test( "TextEntity.setPixelOffset leaves TextEntity.DEFAULT_PIXEL_OFFSET unchanged", () => {
    const before = Array.from( TextEntity.DEFAULT_PIXEL_OFFSET );

    const entity = new TextEntity( newScene() );
    entity.setPixelOffset( [ 3, -7 ] );

    expect( Array.from( TextEntity.DEFAULT_PIXEL_OFFSET ) ).toEqual( before );
} );


// PrimitiveProducer を差し替えると、前の producer が作ったテクスチャとメッシュを誰も dispose しないので漏れる

function newPosition()
{
    return new GeoPoint( 139.7, 35.6, 12 );
}


test( "TextEntity.setPosition keeps the same PrimitiveProducer", () => {
    const entity   = new TextEntity( newScene() );
    const producer = entity.getPrimitiveProducer();
    expect( producer ).toBeInstanceOf( TextEntity.PrimitiveProducer );

    entity.setPosition( newPosition() );
    entity.setPosition( new GeoPoint( 140.0, 36.0, 50 ) );

    expect( entity.getPrimitiveProducer() ).toBe( producer );
} );


test( "TextEntity.setText keeps the same PrimitiveProducer", () => {
    const entity = new TextEntity( newScene() );
    entity.setPosition( newPosition() );
    const producer = entity.getPrimitiveProducer();
    expect( producer ).toBeInstanceOf( TextEntity.PrimitiveProducer );

    entity.setText( "text" );

    expect( entity.getPrimitiveProducer() ).toBe( producer );
} );


test( "TextEntity.setEnableStroke keeps the same PrimitiveProducer", () => {
    const entity = new TextEntity( newScene() );
    entity.setPosition( newPosition() );
    const producer = entity.getPrimitiveProducer();
    expect( producer ).toBeInstanceOf( TextEntity.PrimitiveProducer );

    entity.setEnableStroke( true );

    expect( entity.getPrimitiveProducer() ).toBe( producer );
} );


test( "TextEntity.setEnableBackground keeps the same PrimitiveProducer", () => {
    const entity = new TextEntity( newScene() );
    entity.setPosition( newPosition() );
    const producer = entity.getPrimitiveProducer();
    expect( producer ).toBeInstanceOf( TextEntity.PrimitiveProducer );

    entity.setEnableBackground( true );

    expect( entity.getPrimitiveProducer() ).toBe( producer );
} );
