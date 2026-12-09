#include "../etc2/Encoder.hpp"
#include <boost/test/unit_test.hpp>
#include <algorithm>
#include <cstdint>
#include <cstdlib>

using etc2::Encoder;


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


/** @brief 5bit の基準色を 8bit に戻す (differential モードの RGB555)
 */
int
expand5( std::uint8_t v )
{
    return ( v >> 3 ) * 255 / 31;
}

} // namespace


BOOST_AUTO_TEST_SUITE( etc2_suite )


// 1 色の画像は differential モードの 1 ブロックになり、基準色は 555 量子化の範囲で元の色に戻る
BOOST_AUTO_TEST_CASE( single_color_block )
{
    Encoder enc( 4, 4 );
    fill( enc, 4, 4, 230, 77, 77 );

    BOOST_CHECK( !enc.has_alpha() );
    BOOST_CHECK_EQUAL( enc.encode( false, false ), 1 );
    BOOST_CHECK_EQUAL( enc.get_output_size(), 8u );

    const std::uint8_t* out = enc.get_output();
    BOOST_CHECK( out[3] & 0x02 );                       // diff bit
    BOOST_CHECK( std::abs( expand5( out[0] ) - 230 ) <= 8 );
    BOOST_CHECK( std::abs( expand5( out[1] ) - 77 ) <= 8 );
    BOOST_CHECK( std::abs( expand5( out[2] ) - 77 ) <= 8 );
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
