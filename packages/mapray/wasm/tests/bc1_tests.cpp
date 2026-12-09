#include "../bc1/Encoder.hpp"
#include <boost/test/unit_test.hpp>
#include <algorithm>
#include <cstdint>
#include <cstdlib>

using bc1::Encoder;


namespace {

/** @brief 画像全体を 1 色で塗る
 */
void
fill( Encoder& enc, int width, int height, std::uint8_t r, std::uint8_t g, std::uint8_t b, std::uint8_t a = 255 )
{
    std::uint8_t* p = enc.get_input();
    for ( int i = 0; i < width * height; ++i ) {
        p[i * 4] = r; p[i * 4 + 1] = g; p[i * 4 + 2] = b; p[i * 4 + 3] = a;
    }
}


/** @brief RGB565 の端点 1 個を 8bit に戻す
 */
void
decode565( std::uint16_t c, int& r, int& g, int& b )
{
    r = ( ( c >> 11 ) & 31 ) * 255 / 31;
    g = ( ( c >>  5 ) & 63 ) * 255 / 63;
    b = (   c         & 31 ) * 255 / 31;
}

} // namespace


BOOST_AUTO_TEST_SUITE( bc1_suite )


// 1 色の画像は 1 ブロックに収まり、各画素を復号すると 565 量子化の範囲で元の色に戻る。
// stb_dxt は単色を補間色で表し、端点は元の色を挟む 2 色になりうるので、復号した色で比べる
BOOST_AUTO_TEST_CASE( single_color_block )
{
    Encoder enc( 4, 4 );
    fill( enc, 4, 4, 230, 77, 77 );

    BOOST_CHECK( !enc.has_alpha() );
    BOOST_CHECK_EQUAL( enc.encode( false, false ), 1 );
    BOOST_CHECK_EQUAL( enc.get_output_size(), 8u );

    const std::uint8_t* out = enc.get_output();
    const std::uint16_t c0 = static_cast<std::uint16_t>( out[0] | ( out[1] << 8 ) );
    const std::uint16_t c1 = static_cast<std::uint16_t>( out[2] | ( out[3] << 8 ) );
    int e[2][3];
    decode565( c0, e[0][0], e[0][1], e[0][2] );
    decode565( c1, e[1][0], e[1][1], e[1][2] );

    const std::uint32_t selectors = out[4] | ( out[5] << 8 ) | ( out[6] << 16 ) | ( static_cast<std::uint32_t>( out[7] ) << 24 );
    const int expected[3] = { 230, 77, 77 };
    for ( int i = 0; i < 16; ++i ) {
        const int s = ( selectors >> ( 2 * i ) ) & 3;
        for ( int ch = 0; ch < 3; ++ch ) {
            // BC1 の 4 色モード (c0 > c1) と 3 色モード (c0 <= c1) の補間
            int v;
            if ( s == 0 )        v = e[0][ch];
            else if ( s == 1 )   v = e[1][ch];
            else if ( c0 > c1 )  v = s == 2 ? ( 2 * e[0][ch] + e[1][ch] ) / 3 : ( e[0][ch] + 2 * e[1][ch] ) / 3;
            else                 v = s == 2 ? ( e[0][ch] + e[1][ch] ) / 2 : 0;
            BOOST_CHECK( std::abs( v - expected[ch] ) <= 4 );
        }
    }
}


// ミップマップは 1x1 まで。各 level は 4x4 ブロック単位で 8 バイト
BOOST_AUTO_TEST_CASE( mip_chain_sizes )
{
    Encoder enc( 8, 6 );
    fill( enc, 8, 6, 10, 20, 30 );

    BOOST_CHECK_EQUAL( enc.encode( true, false ), 4 );   // 8x6, 4x3, 2x1, 1x1
    BOOST_CHECK_EQUAL( enc.get_output_size(), ( 2 * 2 + 1 * 1 + 1 * 1 + 1 * 1 ) * 8u );
}


// 端の不完全なブロックは縁を繰り返すので、1 色の画像なら全ブロックが同じ
BOOST_AUTO_TEST_CASE( partial_edge_blocks )
{
    Encoder enc( 5, 5 );
    fill( enc, 5, 5, 100, 150, 200 );

    BOOST_CHECK_EQUAL( enc.encode( false, false ), 1 );
    BOOST_REQUIRE_EQUAL( enc.get_output_size(), 4u * 8u );
    const std::uint8_t* out = enc.get_output();
    for ( int i = 1; i < 4; ++i ) {
        BOOST_CHECK( std::equal( out, out + 8, out + i * 8 ) );
    }
}


// 255 未満のアルファがあれば圧縮しない判断に使える
BOOST_AUTO_TEST_CASE( alpha_detection )
{
    Encoder enc( 4, 4 );
    fill( enc, 4, 4, 1, 2, 3, 255 );
    BOOST_CHECK( !enc.has_alpha() );

    enc.get_input()[7] = 254;    // 2 画素目のアルファ
    BOOST_CHECK( enc.has_alpha() );
}


BOOST_AUTO_TEST_SUITE_END()
