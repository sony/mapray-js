#include "Encoder.hpp"
#include <string.h>     // stb_dxt.h は string.h を include せずに memcpy を使う
#define STB_DXT_IMPLEMENTATION
#define STB_DXT_STATIC
#include "stb_dxt.h"
#include <algorithm>
#include <cassert>


namespace bc1 {


Encoder::Encoder( int width, int height )
    : width_{ width },
      height_{ height },
      input_( static_cast<size_t>( width ) * height * 4 )
{
    assert( width >= 1 && height >= 1 );
}


bool
Encoder::has_alpha() const
{
    for ( size_t i = 3; i < input_.size(); i += 4 ) {
        if ( input_[i] != 255 ) {
            return true;
        }
    }
    return false;
}


Encoder::size_t
Encoder::block_bytes( int width, int height )
{
    return static_cast<size_t>( ( width + 3 ) / 4 ) * ( ( height + 3 ) / 4 ) * 8;
}


int
Encoder::encode( bool with_mips, bool high_quality )
{
    output_.clear();

    int w = width_;
    int h = height_;
    std::vector<std::uint8_t> level = input_;
    std::vector<std::uint8_t> next;
    int num_levels = 0;

    for (;;) {
        encode_level( level.data(), w, h, high_quality );
        ++num_levels;

        if ( !with_mips || ( w == 1 && h == 1 ) ) {
            break;
        }
        const int nw = std::max( 1, w / 2 );
        const int nh = std::max( 1, h / 2 );
        next.resize( static_cast<size_t>( nw ) * nh * 4 );
        downsample( level.data(), w, h, next.data(), nw, nh );
        level.swap( next );
        w = nw;
        h = nh;
    }

    return num_levels;
}


void
Encoder::encode_level( const std::uint8_t* rgba, int width, int height, bool high_quality )
{
    const size_t offset = output_.size();
    output_.resize( offset + block_bytes( width, height ) );
    std::uint8_t* dst = output_.data() + offset;

    const int mode = high_quality ? STB_DXT_HIGHQUAL : STB_DXT_NORMAL;
    std::uint8_t block[16 * 4];

    for ( int by = 0; by < height; by += 4 ) {
        for ( int bx = 0; bx < width; bx += 4 ) {
            // 端のブロックは縁の画素を繰り返して 4x4 に埋める
            for ( int y = 0; y < 4; ++y ) {
                const int sy = std::min( by + y, height - 1 );
                for ( int x = 0; x < 4; ++x ) {
                    const int sx = std::min( bx + x, width - 1 );
                    const std::uint8_t* p = rgba + ( static_cast<size_t>( sy ) * width + sx ) * 4;
                    std::uint8_t* q = block + ( y * 4 + x ) * 4;
                    q[0] = p[0]; q[1] = p[1]; q[2] = p[2]; q[3] = 255;
                }
            }
            stb_compress_dxt_block( dst, block, 0, mode );
            dst += 8;
        }
    }
}


void
Encoder::downsample( const std::uint8_t* src, int sw, int sh, std::uint8_t* dst, int dw, int dh )
{
    // 2x2 の箱平均 (奇数辺は端を繰り返す)。sRGB のまま平均する (generateMipmap と同じ扱い)
    for ( int y = 0; y < dh; ++y ) {
        const int y0 = std::min( y * 2, sh - 1 );
        const int y1 = std::min( y * 2 + 1, sh - 1 );
        for ( int x = 0; x < dw; ++x ) {
            const int x0 = std::min( x * 2, sw - 1 );
            const int x1 = std::min( x * 2 + 1, sw - 1 );
            const std::uint8_t* p00 = src + ( static_cast<size_t>( y0 ) * sw + x0 ) * 4;
            const std::uint8_t* p01 = src + ( static_cast<size_t>( y0 ) * sw + x1 ) * 4;
            const std::uint8_t* p10 = src + ( static_cast<size_t>( y1 ) * sw + x0 ) * 4;
            const std::uint8_t* p11 = src + ( static_cast<size_t>( y1 ) * sw + x1 ) * 4;
            std::uint8_t* q = dst + ( static_cast<size_t>( y ) * dw + x ) * 4;
            for ( int c = 0; c < 4; ++c ) {
                q[c] = static_cast<std::uint8_t>( ( p00[c] + p01[c] + p10[c] + p11[c] + 2 ) / 4 );
            }
        }
    }
}


} // namespace bc1
