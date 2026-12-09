// TextEntity が縁取りの幅だけテキスト画像の余白を確保し、quad の範囲もそれに合わせることを検証する。
// 縁取りのないテキストについては、余白を取らずにグリフの範囲どおりに配置することを検証する。
//
// Layout・LItem・RowLayout は本物を動かし、WebGL に触る Texture・Mesh・マテリアルだけを差し替える。
// Canvas 2D は描画呼び出しを記録するスタブにして、描画原点・canvas サイズ・quad の頂点を突き合わせる。
import TextEntity from "../dist/es/TextEntity";
import GeoPoint from "../dist/es/GeoPoint";
import { DIGITS_CANVAS_PIXEL } from "./helpers/numeric";
import { withLogger, collectLogs } from "./helpers/logs";

jest.mock( "../dist/es/Texture", () => {
    class Texture {
        constructor( glenv, canvas, opts ) { this.canvas = canvas; this.usage = opts.usage; }
        dispose() {}
    }
    Texture.Usage = { SIMPLETEXT: "SIMPLETEXT", TEXT: "TEXT" };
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


// 実装 (TextEntity.ts) の export 値と一致していること
const DEFAULT_TEXT_UPPER   = 1.1;
const DEFAULT_TEXT_LOWER   = 0.38;
const SAFETY_PIXEL_MARGIN  = 1;
const MAX_IMAGE_WIDTH      = 4096;

/** テキストの大きさ[px]。20 × DEFAULT_TEXT_UPPER は倍精度でもちょうど 22 になる */
const FONT_SIZE = 20;

const STROKE_WIDTH = 3;

/** テキストの範囲 (上) [px] */
const UPPER = FONT_SIZE * DEFAULT_TEXT_UPPER;

/** テキストの範囲 (下) [px] */
const LOWER = FONT_SIZE * DEFAULT_TEXT_LOWER;

// measureText が返すテキストの幅[px]
const TEXT_WIDTHS = {
    AB:   20.5,
    WIDE: 4088,  // 1 + 4088 + 2·3 + 1 = 4096 (縁取り 3 のとき MAX_IMAGE_WIDTH ちょうど)
    OVER: 4090,  // 1 + 4090 + 2·3 + 1 = 4098 だが、余白がなければ 1 + 4090 + 1 = 4092 で収まる
};

// RenderStage.RenderTarget は const enum で実体が dist に残らない (値はこの文字列)。
const SCENE_STAGE = { getRenderTarget: () => "SCENE" };

// Texture.Usage も const enum で、dist には次の文字列で埋め込まれる。
const TEXTURE_USAGE = { SIMPLETEXT: "@@_Usage.SIMPLETEXT", TEXT: "@@_Usage.TEXT" };

// texcoord から戻した canvas 座標は期待値から 1 ulp 程度ずれるので、大小の比較にも許容幅を持たせる
const TOL = 10 ** -DIGITS_CANVAS_PIXEL;


let original_get_context;

/** canvas → その canvas に対する描画呼び出しの記録 */
let draw_records;

beforeEach( () => {
    original_get_context = HTMLCanvasElement.prototype.getContext;
    draw_records = new Map();

    HTMLCanvasElement.prototype.getContext = function () {
        const record = { fill_texts: [], stroke_texts: [], fill_rects: [] };
        draw_records.set( this, record );
        return {
            canvas: this,
            measureText: text => ( { width: TEXT_WIDTHS[text] } ),
            fillText( text, x, y ) {
                record.fill_texts.push( { text, x, y } );
            },
            strokeText( text, x, y ) {
                record.stroke_texts.push( { text, x, y, line_width: this.lineWidth, line_join: this.lineJoin } );
            },
            fillRect( x, y, w, h ) {
                record.fill_rects.push( { x, y, w, h } );
            },
        };
    };
} );

afterEach( () => {
    HTMLCanvasElement.prototype.getContext = original_get_context;
} );


function newScene()
{
    const viewer = withLogger( { material_cache: {} } );
    // 幅の上限で取り消したテキストはログに出るので、出力を抑えるために受ける
    collectLogs( viewer );
    const glenv = { device: { limits: { max_texture_dimension_2d: 16384 } } };
    return { glenv, viewer, log( error, source ) { viewer.log( error, source ); } };
}


function newEntity()
{
    return new TextEntity( newScene() );
}


function newTextEntity( text, { font_size = FONT_SIZE, enable_stroke, stroke_width } = {} )
{
    const entity = newEntity();
    entity.setFontSize( font_size );
    if ( enable_stroke !== undefined ) entity.setEnableStroke( enable_stroke );
    if ( stroke_width  !== undefined ) entity.setStrokeLineWidth( stroke_width );
    entity.setText( text );
    entity.setPosition( new GeoPoint( 139.7, 35.6, 12 ) );
    return entity;
}


/** 基準シナリオ: "AB" を縁取り幅 3 で描く */
function newStrokedEntity( props = {} )
{
    return newTextEntity( "AB", { enable_stroke: true, stroke_width: STROKE_WIDTH, ...props } );
}


/**
 * SCENE 用の primitive を作らせ、テキスト画像の canvas・描画の記録・quad を返す
 *
 * テキストが取り消されて描くものがなければ null を返す。
 */
function render( entity )
{
    const [ primitive ] = entity.getPrimitiveProducer().getPrimitives( SCENE_STAGE );
    if ( primitive === undefined ) return null;
    const { canvas, usage } = primitive.properties.image;
    const { vtype, vertices, indices } = primitive.mesh.data;

    const stride = vtype.reduce( ( sum, attrib ) => sum + attrib.size, 0 );
    const attribStart = name => {
        let start = 0;
        for ( const attrib of vtype ) {
            if ( attrib.name === name ) return start;
            start += attrib.size;
        }
        throw new Error( `missing vertex attribute ${name}` );
    };
    const offset   = attribStart( "a_offset" );
    const texcoord = attribStart( "a_texcoord" );

    const vertex_count = vertices.length / stride;
    const corner = index => {
        const base = index * stride;
        return {
            ox: vertices[base + offset],
            oy: vertices[base + offset + 1],
            u:  vertices[base + texcoord],
            v:  vertices[base + texcoord + 1],
        };
    };
    const quads = [];
    for ( let q = 0; q < vertex_count / 4; ++q ) {
        quads.push( { lb: corner( 4 * q ), rb: corner( 4 * q + 1 ), lt: corner( 4 * q + 2 ), rt: corner( 4 * q + 3 ) } );
    }

    return { canvas, usage, draw: draw_records.get( canvas ), quads, vertex_count, indices };
}


function findByText( calls, text )
{
    return calls.find( call => call.text === text );
}


/** quad が参照する canvas 上の矩形 (y は下向き) */
function quadCanvasRect( quad, canvas )
{
    return {
        x0: quad.lb.u * canvas.width,
        x1: quad.rb.u * canvas.width,
        y0: ( 1 - quad.lt.v ) * canvas.height,
        y1: ( 1 - quad.lb.v ) * canvas.height,
    };
}


/** canvas の各辺から SAFETY_PIXEL_MARGIN だけ内側の矩形 */
function canvasRectInsideMargin( canvas )
{
    const m = SAFETY_PIXEL_MARGIN;
    return { x0: m, x1: canvas.width - m, y0: m, y1: canvas.height - m };
}


function fillRectBox( { x, y, w, h } )
{
    return { x0: x, x1: x + w, y0: y, y1: y + h };
}


/**
 * 原点 (x, y) から描いた幅 w のテキストの縁取りが届く範囲
 *
 * lineWidth = 2·sw の線が輪郭を中心に描かれ、lineJoin は round なので、グリフの範囲から外側へ sw まで届く。
 */
function strokeReach( x, y, w, sw )
{
    return { x0: x - sw, x1: x + w + sw, y0: y - UPPER - sw, y1: y + LOWER + sw };
}


/** 原点 (x, y) から描いた幅 w のテキストのグリフの範囲 */
function glyphBox( x, y, w )
{
    return { x0: x, x1: x + w, y0: y - UPPER, y1: y + LOWER };
}


/** a ≥ b */
function expectAtLeast( a, b )
{
    expect( a ).toBeGreaterThanOrEqual( b - TOL );
}


/** a ≤ b */
function expectAtMost( a, b )
{
    expect( a ).toBeLessThanOrEqual( b + TOL );
}


function expectRectContains( outer, inner )
{
    expectAtMost(  outer.x0, inner.x0 );
    expectAtLeast( outer.x1, inner.x1 );
    expectAtMost(  outer.y0, inner.y0 );
    expectAtLeast( outer.y1, inner.y1 );
}


describe( "TextEntity stroke padding", () => {

    test( "widens the quad horizontally by the stroke padding on both sides", () => {
        const { canvas, draw, quads: [ quad ] } = render( newStrokedEntity() );
        const rect   = quadCanvasRect( quad, canvas );
        const stroke = findByText( draw.stroke_texts, "AB" );

        // ±(20.5 + 2·3) / 2
        expect( [ quad.lb.ox, quad.rb.ox, quad.lt.ox, quad.rt.ox ] ).toEqual( [ -13.25, 13.25, -13.25, 13.25 ] );
        expect( rect.x0 ).toBeCloseTo( stroke.x - 3, DIGITS_CANVAS_PIXEL );
        expect( rect.x1 ).toBeCloseTo( stroke.x + 20.5 + 3, DIGITS_CANVAS_PIXEL );
    } );


    test( "extends the quad vertically by the stroke padding above and below", () => {
        const { canvas, draw, quads: [ quad ] } = render( newStrokedEntity() );
        const rect   = quadCanvasRect( quad, canvas );
        const stroke = findByText( draw.stroke_texts, "AB" );

        // 下 −(7.6 + 3)、上 22 + 3
        expect( quad.lb.oy ).toBeCloseTo( -10.6, DIGITS_CANVAS_PIXEL );
        expect( quad.rb.oy ).toBeCloseTo( -10.6, DIGITS_CANVAS_PIXEL );
        expect( quad.lt.oy ).toBeCloseTo( 25, DIGITS_CANVAS_PIXEL );
        expect( quad.rt.oy ).toBeCloseTo( 25, DIGITS_CANVAS_PIXEL );
        expect( rect.y0 ).toBeCloseTo( stroke.y - 22 - 3, DIGITS_CANVAS_PIXEL );
        expect( rect.y1 ).toBeCloseTo( stroke.y + 7.6 + 3, DIGITS_CANVAS_PIXEL );
    } );


    test( "keeps the stroke reach inside the canvas with the safety margin", () => {
        const { canvas, draw } = render( newStrokedEntity() );
        const stroke = findByText( draw.stroke_texts, "AB" );
        const fill   = findByText( draw.fill_texts, "AB" );

        expect( [ fill.x, fill.y ] ).toEqual( [ stroke.x, stroke.y ] );
        expectRectContains( canvasRectInsideMargin( canvas ), strokeReach( stroke.x, stroke.y, TEXT_WIDTHS.AB, STROKE_WIDTH ) );
    } );

} );


describe( "TextEntity stroke padding with a background", () => {

    test( "pads the background rectangle to cover the quad and the stroke reach", () => {
        const entity = newStrokedEntity();
        entity.setEnableBackground( true );
        const { canvas, draw, quads: [ quad ] } = render( entity );
        const stroke = findByText( draw.stroke_texts, "AB" );

        expect( draw.fill_rects ).toHaveLength( 1 );
        expectRectContains( fillRectBox( draw.fill_rects[0] ), quadCanvasRect( quad, canvas ) );
        expectRectContains( fillRectBox( draw.fill_rects[0] ), strokeReach( stroke.x, stroke.y, TEXT_WIDTHS.AB, STROKE_WIDTH ) );
    } );

} );


describe( "TextEntity stroke pad size", () => {

    test( "rounds a fractional stroke_width up to the stroke padding", () => {
        const { draw, quads: [ quad ] } = render( newStrokedEntity( { stroke_width: 2.25 } ) );
        const stroke = findByText( draw.stroke_texts, "AB" );

        // 余白は ceil(2.25) = 3 なので ±(20.5 + 2·3) / 2
        expect( [ quad.lb.ox, quad.rb.ox, quad.lt.ox, quad.rt.ox ] ).toEqual( [ -13.25, 13.25, -13.25, 13.25 ] );
        // 線幅は切り上げずに 2 × 2.25
        expect( stroke.line_width ).toBe( 4.5 );
    } );


    test( "does not pad when stroke is disabled even if stroke_width is set", () => {
        const entity = newTextEntity( "AB", { enable_stroke: false, stroke_width: STROKE_WIDTH } );
        const { draw, quads: [ quad ] } = render( entity );

        // ±20.5 / 2
        expect( [ quad.lb.ox, quad.rb.ox, quad.lt.ox, quad.rt.ox ] ).toEqual( [ -10.25, 10.25, -10.25, 10.25 ] );
        expect( draw.stroke_texts ).toHaveLength( 0 );
    } );


    test( "neither strokes nor pads a stroke_width of 0 even when stroke is enabled", () => {
        const { usage, draw, quads: [ quad ] } = render( newStrokedEntity( { stroke_width: 0 } ) );

        // ±20.5 / 2
        expect( [ quad.lb.ox, quad.rb.ox, quad.lt.ox, quad.rt.ox ] ).toEqual( [ -10.25, 10.25, -10.25, 10.25 ] );
        expect( draw.stroke_texts ).toHaveLength( 0 );
        expect( usage ).toBe( TEXTURE_USAGE.SIMPLETEXT );
    } );


    test( "strokes a positive stroke_width into a TEXT texture", () => {
        const { usage, draw } = render( newStrokedEntity() );

        expect( findByText( draw.stroke_texts, "AB" ).line_width ).toBe( 2 * STROKE_WIDTH );
        expect( usage ).toBe( TEXTURE_USAGE.TEXT );
    } );


    test( "strokes with round joins", () => {
        const { draw } = render( newStrokedEntity() );

        expect( findByText( draw.stroke_texts, "AB" ).line_join ).toBe( "round" );
    } );

} );


describe( "TextEntity layout without stroke", () => {

    test( "lays out an unstroked text without padding", () => {
        const entity = newTextEntity( "AB" );
        const { canvas, draw, quads: [ quad ] } = render( entity );
        const fill = findByText( draw.fill_texts, "AB" );
        const rect = quadCanvasRect( quad, canvas );
        const glyph = glyphBox( fill.x, fill.y, TEXT_WIDTHS.AB );

        // 1 + ceil(20.5) + 1、1 + ceil(22) + ceil(7.6) + 1
        expect( [ canvas.width, canvas.height ] ).toEqual( [ 23, 32 ] );
        // 左マージン 1、上マージン 1 にグリフの上側 ceil(22) を足した位置がベースライン
        expect( [ fill.x, fill.y ] ).toEqual( [ 1, 23 ] );
        // ±20.5 / 2
        expect( [ quad.lb.ox, quad.rb.ox, quad.lt.ox, quad.rt.ox ] ).toEqual( [ -10.25, 10.25, -10.25, 10.25 ] );
        expect( quad.lb.oy ).toBeCloseTo( -7.6, DIGITS_CANVAS_PIXEL );
        expect( quad.rb.oy ).toBeCloseTo( -7.6, DIGITS_CANVAS_PIXEL );
        expect( quad.lt.oy ).toBeCloseTo( 22, DIGITS_CANVAS_PIXEL );
        expect( quad.rt.oy ).toBeCloseTo( 22, DIGITS_CANVAS_PIXEL );
        expect( rect.x0 ).toBeCloseTo( glyph.x0, DIGITS_CANVAS_PIXEL );
        expect( rect.x1 ).toBeCloseTo( glyph.x1, DIGITS_CANVAS_PIXEL );
        expect( rect.y0 ).toBeCloseTo( glyph.y0, DIGITS_CANVAS_PIXEL );
        expect( rect.y1 ).toBeCloseTo( glyph.y1, DIGITS_CANVAS_PIXEL );
        expect( draw.stroke_texts ).toHaveLength( 0 );
    } );

} );


describe( "TextEntity stroke padding with a fractional upper extent", () => {

    test( "pads from the unrounded upper extent", () => {
        const entity = newTextEntity( "AB", { font_size: 16, enable_stroke: true, stroke_width: STROKE_WIDTH } );
        const { canvas, draw, quads: [ quad ] } = render( entity );
        const rect = quadCanvasRect( quad, canvas );
        const fill = findByText( draw.fill_texts, "AB" );

        // upper = 16 × 1.1 = 17.6、lower = 16 × 0.38 = 6.08
        // 下 −(6.08 + 3)、上 17.6 + 3
        expect( quad.lb.oy ).toBeCloseTo( -9.08, DIGITS_CANVAS_PIXEL );
        expect( quad.lt.oy ).toBeCloseTo( 20.6, DIGITS_CANVAS_PIXEL );
        expect( rect.y0 ).toBeCloseTo( fill.y - 20.6, DIGITS_CANVAS_PIXEL );
        expect( rect.y1 ).toBeCloseTo( fill.y + 9.08, DIGITS_CANVAS_PIXEL );
    } );

} );


describe( "TextEntity stroke padding at the maximum image width", () => {

    test( "places a text whose padded width exactly reaches MAX_IMAGE_WIDTH", () => {
        const entity = newTextEntity( "WIDE", { enable_stroke: true, stroke_width: STROKE_WIDTH } );
        const { canvas, draw } = render( entity );
        const stroke = findByText( draw.stroke_texts, "WIDE" );

        expect( canvas.width ).toBe( MAX_IMAGE_WIDTH );
        expectRectContains( canvasRectInsideMargin( canvas ), strokeReach( stroke.x, stroke.y, TEXT_WIDTHS.WIDE, STROKE_WIDTH ) );
    } );


    test( "cancels a text that exceeds MAX_IMAGE_WIDTH only with the stroke padding", () => {
        expect( render( newTextEntity( "OVER", { enable_stroke: true, stroke_width: STROKE_WIDTH } ) ) ).toBeNull();

        const { canvas, draw } = render( newTextEntity( "OVER" ) );
        expect( draw.fill_texts.map( f => f.text ) ).toEqual( [ "OVER" ] );
        expect( canvas.width ).toBe( 1 + TEXT_WIDTHS.OVER + 1 );
    } );

} );
