import PointCloud from "../dist/es/PointCloud";
import PointCloudProvider from "../dist/es/PointCloudProvider";
import { DIGITS_QUANTIZED_LENGTH, DIGITS_UNORM8 } from "./helpers/numeric";


// Box の生成は WebGL コンテキストとプロバイダを伴うため jsdom 上では現実的でない。
// getVertexPosition / getVertexColor が参照するのは本体のビューと復元パラメータだけなので、
// PointCloud.Box.prototype をプロトタイプに持つダミーで復元処理のみを検証する。

const STRIDE = PointCloudProvider.QUANTIZED_STRIDE;
const OFFSET = PointCloudProvider.QUANTIZED_OFFSET;
const GPU_OFFSET = PointCloudProvider.QUANTIZED_GPU_OFFSET;

const SIZE = 8;                          // level 28 の Box (size_of_level(28) = 2^3)
const SPAN = 2 * SIZE;                   // Box の一辺
const CENTER = [ 1000, 2000, 3000 ];
const MIN = [ CENTER[0] - SIZE, CENTER[1] - SIZE, CENTER[2] - SIZE ];   // gocs_min


function newQuantizedBody( records )
{
    const body = new Uint8Array( records.length * STRIDE );
    const view = new DataView( body.buffer );
    records.forEach( ( record, i ) => {
        const base = i * STRIDE;
        const position = record.position ?? [ 0, 0, 0 ];
        const color = record.color ?? [ 0, 0, 0 ];
        for ( let axis = 0; axis < 3; ++axis ) {
            view.setUint16( base + OFFSET.POSITION + axis * 2, position[axis], true );
            view.setUint8( base + OFFSET.COLOR + axis, color[axis] );
        }
        view.setUint8( base + OFFSET.INTENSITY, record.intensity ?? 0 );
    } );
    return body;
}


function newQuantizedBox( records )
{
    const box = Object.create( PointCloud.Box.prototype );
    const body = newQuantizedBody( records );
    box._vertex_view = new DataView( body.buffer, body.byteOffset, body.byteLength );
    box._vertex_origin = MIN;
    box._vertex_scale = SPAN;
    return box;
}


// 頂点属性の束縛どおりに読み、シェーダが受け取る値を組み立てる。
// a_position は UNSIGNED_SHORT x4、a_color は UNSIGNED_BYTE x4、どちらも normalized。
function shaderInputs( packed, vertexIndex )
{
    const view = new DataView( packed.buffer, packed.byteOffset, packed.byteLength );
    const base = vertexIndex * STRIDE;
    return {
        position: [ 0, 1, 2 ].map( axis => view.getUint16( base + GPU_OFFSET.POSITION + axis * 2, true ) / 65535 ),
        color:    [ 0, 1, 2 ].map( axis => view.getUint8( base + GPU_OFFSET.COLOR + axis ) / 255 ),
        intensity: view.getUint8( base + GPU_OFFSET.COLOR + 3 ) / 255,
    };
}


// 基準点は量子値 0 の完全一致で確かめ、スケール側は基準点からの差分で確かめる。
// GOCS の絶対座標は桁が大きく、絶対誤差では評価できないため。
function decodedOffset( box, vertexIndex )
{
    const dst = [ 0, 0, 0 ];
    box.getVertexPosition( vertexIndex, dst );
    return [ dst[0] - MIN[0], dst[1] - MIN[1], dst[2] - MIN[2] ];
}


function expectedOffset( quantized )
{
    return SPAN * quantized / 65535;
}


test( "getVertexPosition restores the box minimum for the quantized value 0", () => {
    const box = newQuantizedBox( [ { position: [ 0, 0, 0 ] } ] );
    const dst = [ 0, 0, 0 ];

    box.getVertexPosition( 0, dst );

    expect( dst ).toEqual( MIN );
} );


test( "getVertexPosition restores the box span for the quantized value 65535", () => {
    // 除数を 65536 にすると上端が Box の一辺に届かず、量子化 1 段分ずれる
    const box = newQuantizedBox( [ { position: [ 65535, 65535, 65535 ] } ] );

    const offset = decodedOffset( box, 0 );

    expect( offset[0] ).toBeCloseTo( SPAN, DIGITS_QUANTIZED_LENGTH );
    expect( offset[1] ).toBeCloseTo( SPAN, DIGITS_QUANTIZED_LENGTH );
    expect( offset[2] ).toBeCloseTo( SPAN, DIGITS_QUANTIZED_LENGTH );
} );


test( "getVertexPosition reads each axis from its own field", () => {
    const box = newQuantizedBox( [ { position: [ 0, 65535, 32768 ] } ] );

    const offset = decodedOffset( box, 0 );

    expect( offset[0] ).toBeCloseTo( expectedOffset( 0 ), DIGITS_QUANTIZED_LENGTH );
    expect( offset[1] ).toBeCloseTo( expectedOffset( 65535 ), DIGITS_QUANTIZED_LENGTH );
    expect( offset[2] ).toBeCloseTo( expectedOffset( 32768 ), DIGITS_QUANTIZED_LENGTH );
} );


test( "getVertexPosition reads the quantized position as little endian", () => {
    // バイト順を明示するため setUint16 を通さず直接置く
    const box = Object.create( PointCloud.Box.prototype );
    const view = new DataView( new ArrayBuffer( STRIDE ) );
    view.setUint8( OFFSET.POSITION,     0x02 );
    view.setUint8( OFFSET.POSITION + 1, 0x01 );
    box._vertex_view = view;
    box._vertex_origin = MIN;
    box._vertex_scale = SPAN;

    const offset = decodedOffset( box, 0 );

    expect( offset[0] ).toBeCloseTo( expectedOffset( 0x0102 ), DIGITS_QUANTIZED_LENGTH );
    expect( offset[0] ).not.toBeCloseTo( expectedOffset( 0x0201 ), DIGITS_QUANTIZED_LENGTH );
} );


test( "getVertexPosition advances by the record stride between vertices", () => {
    const box = newQuantizedBox( [
        { position: [ 0, 0, 0 ] },
        { position: [ 65535, 32768, 258 ] },
    ] );

    const offset = decodedOffset( box, 1 );

    expect( offset[0] ).toBeCloseTo( expectedOffset( 65535 ), DIGITS_QUANTIZED_LENGTH );
    expect( offset[1] ).toBeCloseTo( expectedOffset( 32768 ), DIGITS_QUANTIZED_LENGTH );
    expect( offset[2] ).toBeCloseTo( expectedOffset( 258 ), DIGITS_QUANTIZED_LENGTH );
} );


test( "getVertexColor restores the quantized color from the record", () => {
    const box = newQuantizedBox( [ { color: [ 0, 128, 255 ] } ] );
    const dst = [ -1, -1, -1 ];

    box.getVertexColor( 0, dst );

    expect( dst[0] ).toBeCloseTo( 0, DIGITS_UNORM8 );
    expect( dst[1] ).toBeCloseTo( 128 / 255, DIGITS_UNORM8 );
    expect( dst[2] ).toBeCloseTo( 1, DIGITS_UNORM8 );
} );


test( "getVertexPosition keeps using the box center for the raw format", () => {
    const box = Object.create( PointCloud.Box.prototype );
    box._vertex_view = undefined;
    box._vertex_values = new Float32Array( [ 1, -2, 3, 0.1, 0.2, 0.3 ] );
    box.gocs_center = CENTER;

    const dst = [ 0, 0, 0 ];
    box.getVertexPosition( 0, dst );

    expect( dst ).toEqual( [ CENTER[0] + 1, CENTER[1] - 2, CENTER[2] + 3 ] );
} );


test( "getVertexPosition maps the quantized range onto the box bounds", () => {
    // 基準点とスケールを実際の Box から組み立て、量子値の両端が Box の角に一致することを見る。
    // 座標が原点付近に来る索引を選び、GOCS の絶対値の大きさで精度が落ちるのを避ける。
    const box = new PointCloud.Box( undefined, 28, 134217727, 134217727, 134217727 );
    box._setupVertexDecode( true );

    const view = new DataView( new ArrayBuffer( 2 * STRIDE ) );
    for ( let axis = 0; axis < 3; ++axis ) {
        view.setUint16( OFFSET.POSITION + axis * 2, 0, true );
        view.setUint16( STRIDE + OFFSET.POSITION + axis * 2, 65535, true );
    }
    box._vertex_view = view;

    const lower = [ 0, 0, 0 ];
    const upper = [ 0, 0, 0 ];
    box.getVertexPosition( 0, lower );
    box.getVertexPosition( 1, upper );

    for ( let axis = 0; axis < 3; ++axis ) {
        expect( lower[axis] ).toBe( box.gocs_min[axis] );
        expect( upper[axis] ).toBeCloseTo( box.gocs_max[axis], DIGITS_QUANTIZED_LENGTH );
    }
} );


// 転送形式(getVertexPosition が読む)と頂点バッファのレイアウト(シェーダが読む)は
// 別々に定義されているので、片方だけ変えても壊れるように突き合わせる。
const CROSS_CHECK_RECORDS = [
    { position: [ 0, 65535, 32768 ], color: [ 10, 20, 30 ], intensity: 40 },
    { position: [ 1, 2, 258 ], color: [ 200, 100, 0 ], intensity: 255 },
];


test( "the packed vertex buffer yields the same position as getVertexPosition", () => {
    const box = newQuantizedBox( CROSS_CHECK_RECORDS );
    const packed = PointCloudProvider.packQuantizedForVertexBuffer(
        newQuantizedBody( CROSS_CHECK_RECORDS ), CROSS_CHECK_RECORDS.length );

    CROSS_CHECK_RECORDS.forEach( ( _, i ) => {
        const expected = [ 0, 0, 0 ];
        box.getVertexPosition( i, expected );

        // シェーダ側の復元は u_obj_to_clip に畳み込まれた origin と scale で行われる
        const decoded = shaderInputs( packed, i ).position;

        for ( let axis = 0; axis < 3; ++axis ) {
            expect( MIN[axis] + decoded[axis] * SPAN ).toBeCloseTo( expected[axis], DIGITS_QUANTIZED_LENGTH );
        }
    } );
} );


test( "the packed vertex buffer yields the same color as getVertexColor", () => {
    const box = newQuantizedBox( CROSS_CHECK_RECORDS );
    const packed = PointCloudProvider.packQuantizedForVertexBuffer(
        newQuantizedBody( CROSS_CHECK_RECORDS ), CROSS_CHECK_RECORDS.length );

    CROSS_CHECK_RECORDS.forEach( ( record, i ) => {
        const expected = [ 0, 0, 0 ];
        box.getVertexColor( i, expected );

        const decoded = shaderInputs( packed, i );

        for ( let axis = 0; axis < 3; ++axis ) {
            expect( decoded.color[axis] ).toBeCloseTo( expected[axis], DIGITS_UNORM8 );
        }
        expect( decoded.intensity ).toBeCloseTo( record.intensity / 255, DIGITS_UNORM8 );
    } );
} );
