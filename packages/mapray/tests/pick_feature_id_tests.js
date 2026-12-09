// 32bit を下位バイトから RGBA8 へパックし r + g*256 + b*65536 + a*16777216 で戻す約束は、GLSL の符号化と復元が一致しないと成立しない。
// 散らして片方だけ変えると pick が黙って別の feature を返すため、1 モジュールに集める。

import { FEATURE_ID_FS_PREAMBLE, decodeFeatureId } from "../dist/es/PickFeatureId";


/** GLSL の mapray_encodeFeatureId() と同じ符号化 (テスト側の参照実装) */
function encodeFeatureId( id )
{
    return new Uint8Array( [
        id & 0xFF,
        ( id >>> 8 ) & 0xFF,
        ( id >>> 16 ) & 0xFF,
        ( id >>> 24 ) & 0xFF,
    ] );
}


test( "decodeFeatureId inverts the RGBA8 packing over the whole 32-bit range", () => {
    for ( const id of [ 0, 1, 255, 256, 65535, 65536, 0xFFFFFF, 0x01000000, 0xFFFFFFFF ] ) {
        const bytes = encodeFeatureId( id );
        expect( decodeFeatureId( bytes, 0 ) ).toBe( id );
    }
} );


test( "decodeFeatureId reads the pixel at the given byte offset", () => {
    const pixels = new Uint8Array( 12 );
    pixels.set( encodeFeatureId( 7 ), 0 );
    pixels.set( encodeFeatureId( 300 ), 4 );
    pixels.set( encodeFeatureId( 0xFFFFFFFF ), 8 );

    expect( decodeFeatureId( pixels, 0 ) ).toBe( 7 );
    expect( decodeFeatureId( pixels, 4 ) ).toBe( 300 );
    expect( decodeFeatureId( pixels, 8 ) ).toBe( 0xFFFFFFFF );
} );


test( "the shared fragment preamble defines the encoder with highp precision", () => {
    // 両方の RID frag がこの関数を呼ぶ。関数名か中身が変わったら両方が同時に変わる。
    expect( FEATURE_ID_FS_PREAMBLE ).toContain( "vec4 mapray_encodeFeatureId( float id )" );
    // 関数が要求する精度指定も同梱する (呼び出し側の frag には置かない)
    expect( FEATURE_ID_FS_PREAMBLE ).toContain( "precision highp float;" );
    expect( FEATURE_ID_FS_PREAMBLE ).toContain( "precision highp int;" );
} );


// highp float は float32 と同じ精度なので、2^23〜2^24 では id + 0.5 が丸めで 1 ずれる (Apple M3 の Metal と SwiftShader で確認)
test( "the encoder converts the id without adding 0.5, which rounds odd ids above 2^23 up by one", () => {
    expect( Math.fround( 8388609 + 0.5 ) ).toBe( 8388610 );
    expect( Math.fround( 16777215 + 0.5 ) ).toBe( 16777216 );

    const conversion = /uint i = (.*);/.exec( FEATURE_ID_FS_PREAMBLE )[1];
    expect( conversion ).toBe( "uint( round( id ) )" );
} );

