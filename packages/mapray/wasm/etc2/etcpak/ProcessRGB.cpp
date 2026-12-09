#include <array>
#include <string.h>
#include <limits>

#include "ForceInline.hpp"
#include "Math.hpp"
#include "ProcessCommon.hpp"
#include "ProcessRGB.hpp"
#include "Tables.hpp"
#include "Vector.hpp"



#ifndef _bswap
#  define _bswap(x) __builtin_bswap32(x)
#  define _bswap64(x) __builtin_bswap64(x)
#endif

static const uint32_t MaxError = 1065369600; // ((38+76+14) * 255)^2
// common T-/H-mode table
static uint8_t tableTH[8] = { 3, 6, 11, 16, 23, 32, 41, 64 };

// thresholds for the early compression-mode decision scheme
// default: 0.03, 0.09, and 0.38
float ecmd_threshold[3] = { 0.03f, 0.09f, 0.38f };

static const uint8_t ModeUndecided = 0;
static const uint8_t ModePlanar = 0x1;
static const uint8_t ModeTH = 0x2;

const unsigned int R = 2;
const unsigned int G = 1;
const unsigned int B = 0;

struct Luma
{
    uint8_t max = 0, min = 255, maxIdx = 0, minIdx = 0;
    uint8_t val[16];
};



namespace
{
static etcpak_force_inline uint8_t clamp( uint8_t min, int16_t val, uint8_t max )
{
    return val < min ? min : ( val > max ? max : val );
}

static etcpak_force_inline uint8_t clampMin( uint8_t min, int16_t val )
{
    return val < min ? min : val;
}

static etcpak_force_inline uint8_t clampMax( int16_t val, uint8_t max )
{
    return val > max ? max : val;
}

// slightly faster than std::sort
static void insertionSort( uint8_t* arr1, uint8_t* arr2 )
{
    for( uint8_t i = 1; i < 16; ++i )
    {
        uint8_t value = arr1[i];
        uint8_t hole = i;

        for( ; hole > 0 && value < arr1[hole - 1]; --hole )
        {
            arr1[hole] = arr1[hole - 1];
            arr2[hole] = arr2[hole - 1];
        }
        arr1[hole] = value;
        arr2[hole] = i;
    }
}

//converts indices from  |a0|a1|e0|e1|i0|i1|m0|m1|b0|b1|f0|f1|j0|j1|n0|n1|c0|c1|g0|g1|k0|k1|o0|o1|d0|d1|h0|h1|l0|l1|p0|p1| previously used by T- and H-modes
//                     into  |p0|o0|n0|m0|l0|k0|j0|i0|h0|g0|f0|e0|d0|c0|b0|a0|p1|o1|n1|m1|l1|k1|j1|i1|h1|g1|f1|e1|d1|c1|b1|a1| which should be used for all modes.
// NO WARRANTY --- SEE STATEMENT IN TOP OF FILE (C) Ericsson AB 2005-2013. All Rights Reserved.
static etcpak_force_inline int indexConversion( int pixelIndices )
{
    int correctIndices = 0;
    int LSB[4][4];
    int MSB[4][4];
    int shift = 0;
    for( int y = 3; y >= 0; y-- )
    {
        for( int x = 3; x >= 0; x-- )
        {
            LSB[x][y] = ( pixelIndices >> shift ) & 1;
            shift++;
            MSB[x][y] = ( pixelIndices >> shift ) & 1;
            shift++;
        }
    }
    shift = 0;
    for( int x = 0; x < 4; x++ )
    {
        for( int y = 0; y < 4; y++ )
        {
            correctIndices |= ( LSB[x][y] << shift );
            correctIndices |= ( MSB[x][y] << ( 16 + shift ) );
            shift++;
        }
    }
    return correctIndices;
}

// Swapping two RGB-colors
// NO WARRANTY --- SEE STATEMENT IN TOP OF FILE (C) Ericsson AB 2005-2013. All Rights Reserved.
static etcpak_force_inline void swapColors( uint8_t( colors )[2][3] )
{
    uint8_t temp = colors[0][R];
    colors[0][R] = colors[1][R];
    colors[1][R] = temp;

    temp = colors[0][G];
    colors[0][G] = colors[1][G];
    colors[1][G] = temp;

    temp = colors[0][B];
    colors[0][B] = colors[1][B];
    colors[1][B] = temp;
}


// calculates quantized colors for T or H modes
void compressColor( uint8_t( currColor )[2][3], uint8_t( quantColor )[2][3], bool t_mode )
{
    if( t_mode )
    {
        quantColor[0][R] = clampMax( 15 * ( currColor[0][R] + 8 ) / 255, 15 );
        quantColor[0][G] = clampMax( 15 * ( currColor[0][G] + 8 ) / 255, 15 );
        quantColor[0][B] = clampMax( 15 * ( currColor[0][B] + 8 ) / 255, 15 );
    }
    else // clamped to [1,14] to get a wider range
    {
        quantColor[0][R] = clamp( 1, 15 * ( currColor[0][R] + 8 ) / 255, 14 );
        quantColor[0][G] = clamp( 1, 15 * ( currColor[0][G] + 8 ) / 255, 14 );
        quantColor[0][B] = clamp( 1, 15 * ( currColor[0][B] + 8 ) / 255, 14 );
    }

    // clamped to [1,14] to get a wider range
    quantColor[1][R] = clamp( 1, 15 * ( currColor[1][R] + 8 ) / 255, 14 );
    quantColor[1][G] = clamp( 1, 15 * ( currColor[1][G] + 8 ) / 255, 14 );
    quantColor[1][B] = clamp( 1, 15 * ( currColor[1][B] + 8 ) / 255, 14 );
}

// three decoding functions come from ETCPACK v2.74 and are slightly changed.
static etcpak_force_inline void decompressColor( uint8_t( colorsRGB444 )[2][3], uint8_t( colors )[2][3] )
{
    // The color should be retrieved as:
    //
    // c = round(255/(r_bits^2-1))*comp_color
    //
    // This is similar to bit replication
    //
    // Note -- this code only work for bit replication from 4 bits and up --- 3 bits needs
    // two copy operations.
    colors[0][R] = ( colorsRGB444[0][R] << 4 ) | colorsRGB444[0][R];
    colors[0][G] = ( colorsRGB444[0][G] << 4 ) | colorsRGB444[0][G];
    colors[0][B] = ( colorsRGB444[0][B] << 4 ) | colorsRGB444[0][B];
    colors[1][R] = ( colorsRGB444[1][R] << 4 ) | colorsRGB444[1][R];
    colors[1][G] = ( colorsRGB444[1][G] << 4 ) | colorsRGB444[1][G];
    colors[1][B] = ( colorsRGB444[1][B] << 4 ) | colorsRGB444[1][B];
}

// calculates the paint colors from the block colors
// using a distance d and one of the H- or T-patterns.
static void calculatePaintColors59T( uint8_t d, uint8_t( colors )[2][3], uint8_t( pColors )[4][3] )
{
    //////////////////////////////////////////////
    //
    //		C3      C1		C4----C1---C2
    //		|		|			  |
    //		|		|			  |
    //		|-------|			  |
    //		|		|			  |
    //		|		|			  |
    //		C4      C2			  C3
    //
    //////////////////////////////////////////////

    // C4
    pColors[3][R] = clampMin( 0, colors[1][R] - tableTH[d] );
    pColors[3][G] = clampMin( 0, colors[1][G] - tableTH[d] );
    pColors[3][B] = clampMin( 0, colors[1][B] - tableTH[d] );

    // C3
    pColors[0][R] = colors[0][R];
    pColors[0][G] = colors[0][G];
    pColors[0][B] = colors[0][B];
    // C2
    pColors[1][R] = clampMax( colors[1][R] + tableTH[d], 255 );
    pColors[1][G] = clampMax( colors[1][G] + tableTH[d], 255 );
    pColors[1][B] = clampMax( colors[1][B] + tableTH[d], 255 );
    // C1
    pColors[2][R] = colors[1][R];
    pColors[2][G] = colors[1][G];
    pColors[2][B] = colors[1][B];
}

static void calculatePaintColors58H( uint8_t d, uint8_t( colors )[2][3], uint8_t( pColors )[4][3] )
{
    pColors[3][R] = clampMin( 0, colors[1][R] - tableTH[d] );
    pColors[3][G] = clampMin( 0, colors[1][G] - tableTH[d] );
    pColors[3][B] = clampMin( 0, colors[1][B] - tableTH[d] );

    // C1
    pColors[0][R] = clampMax( colors[0][R] + tableTH[d], 255 );
    pColors[0][G] = clampMax( colors[0][G] + tableTH[d], 255 );
    pColors[0][B] = clampMax( colors[0][B] + tableTH[d], 255 );
    // C2
    pColors[1][R] = clampMin( 0, colors[0][R] - tableTH[d] );
    pColors[1][G] = clampMin( 0, colors[0][G] - tableTH[d] );
    pColors[1][B] = clampMin( 0, colors[0][B] - tableTH[d] );
    // C3
    pColors[2][R] = clampMax( colors[1][R] + tableTH[d], 255 );
    pColors[2][G] = clampMax( colors[1][G] + tableTH[d], 255 );
    pColors[2][B] = clampMax( colors[1][B] + tableTH[d], 255 );
}


typedef std::array<uint16_t, 4> v4i;


static etcpak_force_inline void Average( const uint8_t* data, v4i* a )
{
    uint32_t r[4];
    uint32_t g[4];
    uint32_t b[4];

    memset(r, 0, sizeof(r));
    memset(g, 0, sizeof(g));
    memset(b, 0, sizeof(b));

    for( int j=0; j<4; j++ )
    {
        for( int i=0; i<4; i++ )
        {
            int index = (j & 2) + (i >> 1);
            b[index] += *data++;
            g[index] += *data++;
            r[index] += *data++;
            data++;
        }
    }

    a[0] = v4i{ uint16_t( (r[2] + r[3] + 4) / 8 ), uint16_t( (g[2] + g[3] + 4) / 8 ), uint16_t( (b[2] + b[3] + 4) / 8 ), 0};
    a[1] = v4i{ uint16_t( (r[0] + r[1] + 4) / 8 ), uint16_t( (g[0] + g[1] + 4) / 8 ), uint16_t( (b[0] + b[1] + 4) / 8 ), 0};
    a[2] = v4i{ uint16_t( (r[1] + r[3] + 4) / 8 ), uint16_t( (g[1] + g[3] + 4) / 8 ), uint16_t( (b[1] + b[3] + 4) / 8 ), 0};
    a[3] = v4i{ uint16_t( (r[0] + r[2] + 4) / 8 ), uint16_t( (g[0] + g[2] + 4) / 8 ), uint16_t( (b[0] + b[2] + 4) / 8 ), 0};
}

static etcpak_force_inline void CalcErrorBlock( const uint8_t* data, unsigned int err[4][4] )
{
    unsigned int terr[4][4];

    memset(terr, 0, 16 * sizeof(unsigned int));

    for( int j=0; j<4; j++ )
    {
        for( int i=0; i<4; i++ )
        {
            int index = (j & 2) + (i >> 1);
            unsigned int d = *data++;
            terr[index][0] += d;
            d = *data++;
            terr[index][1] += d;
            d = *data++;
            terr[index][2] += d;
            data++;
        }
    }

    for( int i=0; i<3; i++ )
    {
        err[0][i] = terr[2][i] + terr[3][i];
        err[1][i] = terr[0][i] + terr[1][i];
        err[2][i] = terr[1][i] + terr[3][i];
        err[3][i] = terr[0][i] + terr[2][i];
    }
    for( int i=0; i<4; i++ )
    {
        err[i][3] = 0;
    }
}

static etcpak_force_inline unsigned int CalcError( const unsigned int block[4], const v4i& average )
{
    unsigned int err = 0x3FFFFFFF; // Big value to prevent negative values, but small enough to prevent overflow
    err -= block[0] * 2 * average[2];
    err -= block[1] * 2 * average[1];
    err -= block[2] * 2 * average[0];
    err += 8 * ( sq( average[0] ) + sq( average[1] ) + sq( average[2] ) );
    return err;
}

static etcpak_force_inline void ProcessAverages( v4i* a )
{
    for( int i=0; i<2; i++ )
    {
        for( int j=0; j<3; j++ )
        {
            int32_t c1 = mul8bit( a[i*2+1][j], 31 );
            int32_t c2 = mul8bit( a[i*2][j], 31 );

            int32_t diff = c2 - c1;
            if( diff > 3 ) diff = 3;
            else if( diff < -4 ) diff = -4;

            int32_t co = c1 + diff;

            a[5+i*2][j] = ( c1 << 3 ) | ( c1 >> 2 );
            a[4+i*2][j] = ( co << 3 ) | ( co >> 2 );
        }
    }

    for( int i=0; i<4; i++ )
    {
        a[i][0] = g_avg2[mul8bit( a[i][0], 15 )];
        a[i][1] = g_avg2[mul8bit( a[i][1], 15 )];
        a[i][2] = g_avg2[mul8bit( a[i][2], 15 )];
    }
}

static etcpak_force_inline void EncodeAverages( uint64_t& _d, const v4i* a, size_t idx )
{
    auto d = _d;
    d |= ( idx << 24 );
    size_t base = idx << 1;

    if( ( idx & 0x2 ) == 0 )
    {
        for( int i=0; i<3; i++ )
        {
            d |= uint64_t( a[base+0][i] >> 4 ) << ( i*8 );
            d |= uint64_t( a[base+1][i] >> 4 ) << ( i*8 + 4 );
        }
    }
    else
    {
        for( int i=0; i<3; i++ )
        {
            d |= uint64_t( a[base+1][i] & 0xF8 ) << ( i*8 );
            int32_t c = ( ( a[base+0][i] & 0xF8 ) - ( a[base+1][i] & 0xF8 ) ) >> 3;
            c &= ~0xFFFFFFF8;
            d |= ((uint64_t)c) << ( i*8 );
        }
    }
    _d = d;
}

static etcpak_force_inline uint64_t CheckSolid( const uint8_t* src )
{
    const uint8_t* ptr = src + 4;
    for( int i=1; i<16; i++ )
    {
        if( memcmp( src, ptr, 4 ) != 0 )
        {
            return 0;
        }
        ptr += 4;
    }
    return 0x02000000 |
        ( (unsigned int)( src[0] & 0xF8 ) << 16 ) |
        ( (unsigned int)( src[1] & 0xF8 ) << 8 ) |
        ( (unsigned int)( src[2] & 0xF8 ) );
}

static etcpak_force_inline void PrepareAverages( v4i a[8], const uint8_t* src, unsigned int err[4] )
{
    Average( src, a );
    ProcessAverages( a );

    unsigned int errblock[4][4];
    CalcErrorBlock( src, errblock );

    for( int i=0; i<4; i++ )
    {
        err[i/2] += CalcError( errblock[i], a[i] );
        err[2+i/2] += CalcError( errblock[i], a[i+4] );
    }
}

static etcpak_force_inline void FindBestFit( uint64_t terr[2][8], uint16_t tsel[16][8], v4i a[8], const uint32_t* id, const uint8_t* data )
{
    for( size_t i=0; i<16; i++ )
    {
        uint16_t* sel = tsel[i];
        unsigned int bid = id[i];
        uint64_t* ter = terr[bid%2];

        uint8_t b = *data++;
        uint8_t g = *data++;
        uint8_t r = *data++;
        data++;

        int dr = a[bid][0] - r;
        int dg = a[bid][1] - g;
        int db = a[bid][2] - b;

        int pix = dr * 77 + dg * 151 + db * 28;

        for( int t=0; t<8; t++ )
        {
            const int64_t* tab = g_table256[t];
            unsigned int idx = 0;
            uint64_t err = sq( tab[0] + pix );
            for( int j=1; j<4; j++ )
            {
                uint64_t local = sq( tab[j] + pix );
                if( local < err )
                {
                    err = local;
                    idx = j;
                }
            }
            *sel++ = idx;
            *ter++ += err;
        }
    }
}


static etcpak_force_inline uint8_t convert6(float f)
{
    int i = (std::min(std::max(static_cast<int>(f), 0), 1023) - 15) >> 1;
    return (i + 11 - ((i + 11) >> 7) - ((i + 4) >> 7)) >> 3;
}

static etcpak_force_inline uint8_t convert7(float f)
{
    int i = (std::min(std::max(static_cast<int>(f), 0), 1023) - 15) >> 1;
    return (i + 9 - ((i + 9) >> 8) - ((i + 6) >> 8)) >> 2;
}

static etcpak_force_inline std::pair<uint64_t, uint64_t> Planar( const uint8_t* src, const uint8_t mode, bool useHeuristics )
{
    int32_t r = 0;
    int32_t g = 0;
    int32_t b = 0;

    for( int i = 0; i < 16; ++i )
    {
        b += src[i * 4 + 0];
        g += src[i * 4 + 1];
        r += src[i * 4 + 2];
    }

    int32_t difRyz = 0;
    int32_t difGyz = 0;
    int32_t difByz = 0;
    int32_t difRxz = 0;
    int32_t difGxz = 0;
    int32_t difBxz = 0;

    const int32_t scaling[] = { -255, -85, 85, 255 };

    for (int i = 0; i < 16; ++i)
    {
        int32_t difB = (static_cast<int>(src[i * 4 + 0]) << 4) - b;
        int32_t difG = (static_cast<int>(src[i * 4 + 1]) << 4) - g;
        int32_t difR = (static_cast<int>(src[i * 4 + 2]) << 4) - r;

        difRyz += difR * scaling[i % 4];
        difGyz += difG * scaling[i % 4];
        difByz += difB * scaling[i % 4];

        difRxz += difR * scaling[i / 4];
        difGxz += difG * scaling[i / 4];
        difBxz += difB * scaling[i / 4];
    }

    const float scale = -4.0f / ((255 * 255 * 8.0f + 85 * 85 * 8.0f) * 16.0f);

    float aR = difRxz * scale;
    float aG = difGxz * scale;
    float aB = difBxz * scale;

    float bR = difRyz * scale;
    float bG = difGyz * scale;
    float bB = difByz * scale;

    float dR = r * (4.0f / 16.0f);
    float dG = g * (4.0f / 16.0f);
    float dB = b * (4.0f / 16.0f);

    // calculating the three colors RGBO, RGBH, and RGBV.  RGB = df - af * x - bf * y;
    float cofR = std::fma(aR,  255.0f, std::fma(bR,  255.0f, dR));
    float cofG = std::fma(aG,  255.0f, std::fma(bG,  255.0f, dG));
    float cofB = std::fma(aB,  255.0f, std::fma(bB,  255.0f, dB));
    float chfR = std::fma(aR, -425.0f, std::fma(bR,  255.0f, dR));
    float chfG = std::fma(aG, -425.0f, std::fma(bG,  255.0f, dG));
    float chfB = std::fma(aB, -425.0f, std::fma(bB,  255.0f, dB));
    float cvfR = std::fma(aR,  255.0f, std::fma(bR, -425.0f, dR));
    float cvfG = std::fma(aG,  255.0f, std::fma(bG, -425.0f, dG));
    float cvfB = std::fma(aB,  255.0f, std::fma(bB, -425.0f, dB));

    // convert to r6g7b6
    int32_t coR = convert6(cofR);
    int32_t coG = convert7(cofG);
    int32_t coB = convert6(cofB);
    int32_t chR = convert6(chfR);
    int32_t chG = convert7(chfG);
    int32_t chB = convert6(chfB);
    int32_t cvR = convert6(cvfR);
    int32_t cvG = convert7(cvfG);
    int32_t cvB = convert6(cvfB);

    // Error calculation
    uint64_t error = 0;
    if( ModePlanar != mode && useHeuristics )
    {
        auto ro0 = coR;
        auto go0 = coG;
        auto bo0 = coB;
        auto ro1 = ( ro0 >> 4 ) | ( ro0 << 2 );
        auto go1 = ( go0 >> 6 ) | ( go0 << 1 );
        auto bo1 = ( bo0 >> 4 ) | ( bo0 << 2 );
        auto ro2 = ( ro1 << 2 ) + 2;
        auto go2 = ( go1 << 2 ) + 2;
        auto bo2 = ( bo1 << 2 ) + 2;

        auto rh0 = chR;
        auto gh0 = chG;
        auto bh0 = chB;
        auto rh1 = ( rh0 >> 4 ) | ( rh0 << 2 );
        auto gh1 = ( gh0 >> 6 ) | ( gh0 << 1 );
        auto bh1 = ( bh0 >> 4 ) | ( bh0 << 2 );

        auto rh2 = rh1 - ro1;
        auto gh2 = gh1 - go1;
        auto bh2 = bh1 - bo1;

        auto rv0 = cvR;
        auto gv0 = cvG;
        auto bv0 = cvB;
        auto rv1 = ( rv0 >> 4 ) | ( rv0 << 2 );
        auto gv1 = ( gv0 >> 6 ) | ( gv0 << 1 );
        auto bv1 = ( bv0 >> 4 ) | ( bv0 << 2 );

        auto rv2 = rv1 - ro1;
        auto gv2 = gv1 - go1;
        auto bv2 = bv1 - bo1;
        for( int i = 0; i < 16; ++i )
        {
            int32_t cR = clampu8( ( rh2 * ( i / 4 ) + rv2 * ( i % 4 ) + ro2 ) >> 2 );
            int32_t cG = clampu8( ( gh2 * ( i / 4 ) + gv2 * ( i % 4 ) + go2 ) >> 2 );
            int32_t cB = clampu8( ( bh2 * ( i / 4 ) + bv2 * ( i % 4 ) + bo2 ) >> 2 );

            int32_t difB = static_cast<int>( src[i * 4 + 0] ) - cB;
            int32_t difG = static_cast<int>( src[i * 4 + 1] ) - cG;
            int32_t difR = static_cast<int>( src[i * 4 + 2] ) - cR;

            int32_t dif = difR * 38 + difG * 76 + difB * 14;

            error += dif * dif;
        }
    }

    /**/
    uint32_t rgbv = cvB | ( cvG << 6 ) | ( cvR << 13 );
    uint32_t rgbh = chB | ( chG << 6 ) | ( chR << 13 );
    uint32_t hi = rgbv | ( ( rgbh & 0x1FFF ) << 19 );
    uint32_t lo = ( chR & 0x1 ) | 0x2 | ( ( chR << 1 ) & 0x7C );
    lo |= ( ( coB & 0x07 ) << 7 ) | ( ( coB & 0x18 ) << 8 ) | ( ( coB & 0x20 ) << 11 );
    lo |= ( ( coG & 0x3F ) << 17 ) | ( ( coG & 0x40 ) << 18 );
    lo |= coR << 25;

    const auto idx = ( coR & 0x20 ) | ( ( coG & 0x20 ) >> 1 ) | ( ( coB & 0x1E ) >> 1 );

    lo |= g_flags[idx];

    uint64_t result = static_cast<uint32_t>( _bswap( lo ) );
    result |= static_cast<uint64_t>( static_cast<uint32_t>( _bswap( hi ) ) ) << 32;

    return std::make_pair( result, error );
}


uint32_t calculateErrorTH( bool tMode, uint8_t* src, uint8_t( colorsRGB444 )[2][3], uint8_t& dist, uint32_t& pixIndices, uint8_t startDist )
{
    uint32_t blockErr = 0, bestBlockErr = MaxError;

    uint32_t pixColors;
    uint8_t possibleColors[4][3];
    uint8_t colors[2][3];

    decompressColor( colorsRGB444, colors );


    // test distances
    for( uint8_t d = startDist; d < 8; ++d )
    {
        if( d >= 2 && dist == d - 2 ) break;

        blockErr = 0;
        pixColors = 0;

        if( tMode )
        {
            calculatePaintColors59T( d, colors, possibleColors );
        }
        else
        {
            calculatePaintColors58H( d, colors, possibleColors );
        }

        for( size_t y = 0; y < 4; ++y )
        {
            for( size_t x = 0; x < 4; ++x )
            {
                uint32_t bestPixErr = MaxError;
                pixColors <<= 2; // Make room for next value

                // Loop possible block colors
                for( uint8_t c = 0; c < 4; ++c )
                {
                    int diff[3];
                    diff[R] = src[4 * ( x * 4 + y ) + R] - possibleColors[c][R];
                    diff[G] = src[4 * ( x * 4 + y ) + G] - possibleColors[c][G];
                    diff[B] = src[4 * ( x * 4 + y ) + B] - possibleColors[c][B];

                    const uint32_t err = 38 * abs( diff[R] ) + 76 * abs( diff[G] ) + 14 * abs( diff[B] );
                    uint32_t pixErr = err * err;

                    // Choose best error
                    if( pixErr < bestPixErr )
                    {
                        bestPixErr = pixErr;
                        pixColors ^= ( pixColors & 3 ); // Reset the two first bits
                        pixColors |= c;
                    }
                }
                blockErr += bestPixErr;
            }
        }

        if( blockErr < bestBlockErr )
        {
            bestBlockErr = blockErr;
            dist = d;
            pixIndices = pixColors;
        }
    }

    return bestBlockErr;
}


// main T-/H-mode compression function
uint32_t compressBlockTH( uint8_t *src, Luma& l, uint32_t& compressed1, uint32_t& compressed2, bool &tMode )
{
    uint8_t* luma = l.val;

    uint8_t pixIdx[16] = { 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15 };

    // 1) sorts the pairs of (luma, pix_idx)
    insertionSort( luma, pixIdx );

    // 2) finds the min (left+right)
    uint8_t minSumRangeIdx = 0;
    uint16_t minSumRangeValue;
    uint16_t sum;
    static const uint8_t diffBonus[15] = {8, 4, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2, 4, 8};
    const int16_t temp = luma[15] - luma[0];

    minSumRangeValue = luma[15] - luma[1] + diffBonus[0];
    for( uint8_t i = 1; i < 14; i++ )
    {
        sum = temp - luma[i+1] + luma[i] + diffBonus[i];
        if( minSumRangeValue > sum )
        {
            minSumRangeValue = sum;
            minSumRangeIdx = i;
        }
    }

    sum = luma[14] - luma[0] + diffBonus[14];
    if( minSumRangeValue > sum )
    {
        minSumRangeValue = sum;
        minSumRangeIdx = 14;
    }
    uint8_t lRange, rRange;

    lRange = luma[minSumRangeIdx] - luma[0];
    rRange = luma[15] - luma[minSumRangeIdx + 1];

    // 3) sets a proper mode
    bool swap = false;
    if( lRange >= rRange )
    {
        if( lRange >= rRange * 2 )
        {
            swap = true;
            tMode = true;
        }
    }
    else
    {
        if( lRange * 2 <= rRange ) tMode = true;
    }
    // 4) calculates the two base colors
    uint8_t rangeIdx[4] = { pixIdx[0], pixIdx[minSumRangeIdx], pixIdx[minSumRangeIdx + 1], pixIdx[15] };

    uint16_t r[4], g[4], b[4];
    for( uint8_t i = 0; i < 4; ++i )
    {
        uint8_t idx = rangeIdx[i] * 4;
        b[i] = src[idx];
        g[i] = src[idx + 1];
        r[i] = src[idx + 2];
    }

    uint8_t mid_rgb[2][3];
    if( swap )
    {
        mid_rgb[1][B] = ( b[0] + b[1] ) / 2;
        mid_rgb[1][G] = ( g[0] + g[1] ) / 2;
        mid_rgb[1][R] = ( r[0] + r[1] ) / 2;

        uint16_t sum_rgb[3] = { 0, 0, 0 };
        for( uint8_t i = minSumRangeIdx + 1; i < 16; i++ )
        {
            uint8_t idx = pixIdx[i] * 4;
            sum_rgb[B] += src[idx];
            sum_rgb[G] += src[idx + 1];
            sum_rgb[R] += src[idx + 2];
        }
        const uint8_t temp = 15 - minSumRangeIdx;
        mid_rgb[0][B] = sum_rgb[B] / temp;
        mid_rgb[0][G] = sum_rgb[G] / temp;
        mid_rgb[0][R] = sum_rgb[R] / temp;
    }
    else
    {
        mid_rgb[0][B] = (b[0] + b[1]) / 2;
        mid_rgb[0][G] = (g[0] + g[1]) / 2;
        mid_rgb[0][R] = (r[0] + r[1]) / 2;
        if( tMode )
        {
            uint16_t sum_rgb[3] = { 0, 0, 0 };
            for( uint8_t i = minSumRangeIdx + 1; i < 16; i++ )
            {
                uint8_t idx = pixIdx[i] * 4;
                sum_rgb[B] += src[idx];
                sum_rgb[G] += src[idx + 1];
                sum_rgb[R] += src[idx + 2];
            }
            const uint8_t temp = 15 - minSumRangeIdx;
            mid_rgb[1][B] = sum_rgb[B] / temp;
            mid_rgb[1][G] = sum_rgb[G] / temp;
            mid_rgb[1][R] = sum_rgb[R] / temp;
        }
        else
        {
            mid_rgb[1][B] = (b[2] + b[3]) / 2;
            mid_rgb[1][G] = (g[2] + g[3]) / 2;
            mid_rgb[1][R] = (r[2] + r[3]) / 2;
        }
    }

    // 5) sets the start distance index
    uint32_t startDistCandidate;
    uint32_t avgDist;
    if( tMode )
    {
        if( swap )
        {
            avgDist = ( b[1] - b[0] + g[1] - g[0] + r[1] - r[0] ) / 6;
        }
        else
        {
            avgDist = ( b[3] - b[2] + g[3] - g[2] + r[3] - r[2] ) / 6;
        }
    }
    else
    {
        avgDist = ( b[1] - b[0] + g[1] - g[0] + r[1] - r[0] + b[3] - b[2] + g[3] - g[2] + r[3] - r[2] ) / 12;
    }

    if( avgDist <= 16)
    {
        startDistCandidate = 0;
    }
    else if( avgDist <= 23 )
    {
        startDistCandidate = 1;
    }
    else if( avgDist <= 32 )
    {
        startDistCandidate = 2;
    }
    else if( avgDist <= 41 )
    {
        startDistCandidate = 3;
    }
    else
    {
        startDistCandidate = 4;
    }

    uint32_t bestErr = MaxError;
    uint32_t bestPixIndices;
    uint8_t bestDist = 10;
    uint8_t colorsRGB444[2][3];
    compressColor( mid_rgb, colorsRGB444, tMode );
    compressed1 = 0;

    // 6) finds the best candidate with the lowest error
    // Scalar ver
    bestErr = calculateErrorTH( tMode, src, colorsRGB444, bestDist, bestPixIndices, startDistCandidate );

    // 7) outputs the final T or H block
    if( tMode )
    {
        // Put the compress params into the compression block
        compressed1 |= ( colorsRGB444[0][R] & 0xf ) << 23;
        compressed1 |= ( colorsRGB444[0][G] & 0xf ) << 19;
        compressed1 |= ( colorsRGB444[0][B] ) << 15;
        compressed1 |= ( colorsRGB444[1][R] ) << 11;
        compressed1 |= ( colorsRGB444[1][G] ) << 7;
        compressed1 |= ( colorsRGB444[1][B] ) << 3;
        compressed1 |= bestDist & 0x7;
    }
    else
    {
        int bestRGB444ColPacked[2];
        bestRGB444ColPacked[0] = (colorsRGB444[0][R] << 8) + (colorsRGB444[0][G] << 4) + colorsRGB444[0][B];
        bestRGB444ColPacked[1] = (colorsRGB444[1][R] << 8) + (colorsRGB444[1][G] << 4) + colorsRGB444[1][B];
        if( ( bestRGB444ColPacked[0] >= bestRGB444ColPacked[1] ) ^ ( ( bestDist & 1 ) == 1 ) )
        {
            swapColors( colorsRGB444 );
            // Reshuffle pixel indices to to exchange C1 with C3, and C2 with C4
            bestPixIndices = ( 0x55555555 & bestPixIndices ) | ( 0xaaaaaaaa & ( ~bestPixIndices ) );
        }

        // Put the compress params into the compression block
        compressed1 |= ( colorsRGB444[0][R] & 0xf ) << 22;
        compressed1 |= ( colorsRGB444[0][G] & 0xf ) << 18;
        compressed1 |= ( colorsRGB444[0][B] & 0xf ) << 14;
        compressed1 |= ( colorsRGB444[1][R] & 0xf ) << 10;
        compressed1 |= ( colorsRGB444[1][G] & 0xf ) << 6;
        compressed1 |= ( colorsRGB444[1][B] & 0xf ) << 2;
        compressed1 |= ( bestDist >> 1 ) & 0x3;
    }

    bestPixIndices = indexConversion( bestPixIndices );
    compressed2 = 0;
    compressed2 = ( compressed2 & ~( ( 0x2 << 31 ) - 1 ) ) | ( bestPixIndices & ( ( 2 << 31 ) - 1 ) );

    return bestErr;
}
//#endif

template<class T, class S>
static etcpak_force_inline uint64_t EncodeSelectors( uint64_t d, const T terr[2][8], const S tsel[16][8], const uint32_t* id, const uint64_t value, const uint64_t error)
{
    size_t tidx[2];
    tidx[0] = GetLeastError( terr[0], 8 );
    tidx[1] = GetLeastError( terr[1], 8 );

    if ((terr[0][tidx[0]] + terr[1][tidx[1]]) >= error)
    {
        return value;
    }

    d |= tidx[0] << 26;
    d |= tidx[1] << 29;
    for( int i=0; i<16; i++ )
    {
        uint64_t t = tsel[i][tidx[id[i]%2]];
        d |= ( t & 0x1 ) << ( i + 32 );
        d |= ( t & 0x2 ) << ( i + 47 );
    }

    return FixByteOrder(d);
}

}



// During search it is not convenient to store the bits the way they are stored in the
// file format. Hence, after search, it is converted to this format.
// NO WARRANTY --- SEE STATEMENT IN TOP OF FILE (C) Ericsson AB 2005-2013. All Rights Reserved.
static inline void stuff59bits( unsigned int thumbT59W1, unsigned int thumbT59W2, unsigned int& thumbTW1, unsigned int& thumbTW2 )
{
    // Put bits in twotimer configuration for 59 (red overflows)
    //
    // Go from this bit layout:
    //
    //     |63 62 61 60 59|58 57 56 55|54 53 52 51|50 49 48 47|46 45 44 43|42 41 40 39|38 37 36 35|34 33 32|
    //     |----empty-----|---red 0---|--green 0--|--blue 0---|---red 1---|--green 1--|--blue 1---|--dist--|
    //
    //     |31 30 29 28 27 26 25 24 23 22 21 20 19 18 17 16 15 14 13 12 11 10 09 08 07 06 05 04 03 02 01 00|
    //     |----------------------------------------index bits---------------------------------------------|
    //
    //
    //  To this:
    //
    //      63 62 61 60 59 58 57 56 55 54 53 52 51 50 49 48 47 46 45 44 43 42 41 40 39 38 37 36 35 34 33 32
    //      -----------------------------------------------------------------------------------------------
    //     |// // //|R0a  |//|R0b  |G0         |B0         |R1         |G1         |B1          |da  |df|db|
    //      -----------------------------------------------------------------------------------------------
    //
    //     |31 30 29 28 27 26 25 24 23 22 21 20 19 18 17 16 15 14 13 12 11 10 09 08 07 06 05 04 03 02 01 00|
    //     |----------------------------------------index bits---------------------------------------------|
    //
    //      63 62 61 60 59 58 57 56 55 54 53 52 51 50 49 48 47 46 45 44 43 42 41 40 39 38 37 36 35 34 33 32
    //      -----------------------------------------------------------------------------------------------
    //     | base col1    | dcol 2 | base col1    | dcol 2 | base col 1   | dcol 2 | table  | table  |df|fp|
    //     | R1' (5 bits) | dR2    | G1' (5 bits) | dG2    | B1' (5 bits) | dB2    | cw 1   | cw 2   |bt|bt|
    //      ------------------------------------------------------------------------------------------------

    uint8_t R0a;
    uint8_t bit, a, b, c, d, bits;

    R0a = ( thumbT59W1 >> 25 ) & 0x3;

    // Fix middle part
    thumbTW1 = thumbT59W1 << 1;
    // Fix R0a (top two bits of R0)
    thumbTW1 = ( thumbTW1 & ~( 0x3 << 27 ) ) | ( ( R0a & 0x3 ) << 27 );
    // Fix db (lowest bit of d)
    thumbTW1 = ( thumbTW1 & ~0x1 ) | ( thumbT59W1 & 0x1 );

    // Make sure that red overflows:
    a = ( thumbTW1 >> 28 ) & 0x1;
    b = ( thumbTW1 >> 27 ) & 0x1;
    c = ( thumbTW1 >> 25 ) & 0x1;
    d = ( thumbTW1 >> 24 ) & 0x1;

    // The following bit abcd bit sequences should be padded with ones: 0111, 1010, 1011, 1101, 1110, 1111
    // The following logical expression checks for the presence of any of those:
    bit = ( a & c ) | ( !a & b & c & d ) | ( a & b & !c & d );
    bits = 0xf * bit;
    thumbTW1 = ( thumbTW1 & ~( 0x7 << 29 ) ) | ( bits & 0x7 ) << 29;
    thumbTW1 = ( thumbTW1 & ~( 0x1 << 26 ) ) | ( !bit & 0x1 ) << 26;

    // Set diffbit
    thumbTW1 = ( thumbTW1 & ~0x2 ) | 0x2;
    thumbTW2 = thumbT59W2;
}

// During search it is not convenient to store the bits the way they are stored in the
// file format. Hence, after search, it is converted to this format.
// NO WARRANTY --- SEE STATEMENT IN TOP OF FILE (C) Ericsson AB 2005-2013. All Rights Reserved.
static inline void stuff58bits( unsigned int thumbH58W1, unsigned int thumbH58W2, unsigned int& thumbHW1, unsigned int& thumbHW2 )
{
    // Put bits in twotimer configuration for 58 (red doesn't overflow, green does)
    //
    // Go from this bit layout:
    //
    //
    //     |63 62 61 60 59 58|57 56 55 54|53 52 51 50|49 48 47 46|45 44 43 42|41 40 39 38|37 36 35 34|33 32|
    //     |-------empty-----|---red 0---|--green 0--|--blue 0---|---red 1---|--green 1--|--blue 1---|d2 d1|
    //
    //     |31 30 29 28 27 26 25 24 23 22 21 20 19 18 17 16 15 14 13 12 11 10 09 08 07 06 05 04 03 02 01 00|
    //     |---------------------------------------index bits----------------------------------------------|
    //
    //  To this:
    //
    //      63 62 61 60 59 58 57 56 55 54 53 52 51 50 49 48 47 46 45 44 43 42 41 40 39 38 37 36 35 34 33 32
    //      -----------------------------------------------------------------------------------------------
    //     |//|R0         |G0      |// // //|G0|B0|//|B0b     |R1         |G1         |B0         |d2|df|d1|
    //      -----------------------------------------------------------------------------------------------
    //
    //     |31 30 29 28 27 26 25 24 23 22 21 20 19 18 17 16 15 14 13 12 11 10 09 08 07 06 05 04 03 02 01 00|
    //     |---------------------------------------index bits----------------------------------------------|
    //
    //      63 62 61 60 59 58 57 56 55 54 53 52 51 50 49 48 47 46 45 44 43 42 41 40 39 38 37 36 35 34 33 32
    //      -----------------------------------------------------------------------------------------------
    //     | base col1    | dcol 2 | base col1    | dcol 2 | base col 1   | dcol 2 | table  | table  |df|fp|
    //     | R1' (5 bits) | dR2    | G1' (5 bits) | dG2    | B1' (5 bits) | dB2    | cw 1   | cw 2   |bt|bt|
    //      -----------------------------------------------------------------------------------------------
    //
    //
    // Thus, what we are really doing is going from this bit layout:
    //
    //
    //     |63 62 61 60 59 58|57 56 55 54 53 52 51|50 49|48 47 46 45 44 43 42 41 40 39 38 37 36 35 34 33|32   |
    //     |-------empty-----|part0---------------|part1|part2------------------------------------------|part3|
    //
    //  To this:
    //
    //      63 62 61 60 59 58 57 56 55 54 53 52 51 50 49 48 47 46 45 44 43 42 41 40 39 38 37 36 35 34 33 32
    //      --------------------------------------------------------------------------------------------------|
    //     |//|part0               |// // //|part1|//|part2                                          |df|part3|
    //      --------------------------------------------------------------------------------------------------|

    unsigned int part0, part1, part2, part3;
    uint8_t bit, a, b, c, d, bits;

    // move parts
    part0 = ( thumbH58W1 >> 19 ) & 0x7f;
    part1 = ( thumbH58W1 >> 17 ) & 0x3;
    part2 = ( thumbH58W1 >> 1 ) & 0xffff;
    part3 = thumbH58W1 & 0x1;
    thumbHW1 = 0;
    thumbHW1 = ( thumbHW1 & ~( 0x7f << 24 ) ) | ( ( part0 & 0x7f ) << 24 );
    thumbHW1 = ( thumbHW1 & ~( 0x3 << 19 ) ) | ( ( part1 & 0x3 ) << 19 );
    thumbHW1 = ( thumbHW1 & ~( 0xffff << 2 ) ) | ( ( part2 & 0xffff ) << 2 );
    thumbHW1 = ( thumbHW1 & ~0x1 ) | ( part3 & 0x1 );

    // Make sure that red does not overflow:
    bit = ( thumbHW1 >> 30 ) & 0x1;
    thumbHW1 = ( thumbHW1 & ~( 0x1 << 31 ) ) | ( ( !bit & 0x1 ) << 31 );

    // Make sure that green overflows:
    a = ( thumbHW1 >> 20 ) & 0x1;
    b = ( thumbHW1 >> 19 ) & 0x1;
    c = ( thumbHW1 >> 17 ) & 0x1;
    d = ( thumbHW1 >> 16 ) & 0x1;
    // The following bit abcd bit sequences should be padded with ones: 0111, 1010, 1011, 1101, 1110, 1111
    // The following logical expression checks for the presence of any of those:
    bit = ( a & c ) | ( !a & b & c & d ) | ( a & b & !c & d );
    bits = 0xf * bit;
    thumbHW1 = ( thumbHW1 & ~( 0x7 << 21 ) ) | ( ( bits & 0x7 ) << 21 );
    thumbHW1 = ( thumbHW1 & ~( 0x1 << 18 ) ) | ( ( !bit & 0x1 ) << 18 );

    // Set diffbit
    thumbHW1 = ( thumbHW1 & ~0x2 ) | 0x2;
    thumbHW2 = thumbH58W2;
}


static etcpak_force_inline void CalculateLuma( const uint8_t* src, Luma& luma )
{
    for( int i = 0; i < 16; ++i )
    {
        luma.val[i] = ( src[i * 4 + 2] * 76 + src[i * 4 + 1] * 150 + src[i * 4] * 28 ) / 254; // luma calculation
        if( luma.min > luma.val[i] )
        {
            luma.min = luma.val[i];
            luma.minIdx = i;
        }
        if( luma.max < luma.val[i] )
        {
            luma.max = luma.val[i];
            luma.maxIdx = i;
        }
    }
}

static etcpak_force_inline uint8_t SelectModeETC2( const Luma& luma )
{
    const float lumaRange = ( luma.max - luma.min ) * ( 1.f / 255.f );
    // filters a very-low-contrast block
    if( lumaRange <= ecmd_threshold[0] )
    {
        return ModePlanar;
    }
    // checks whether a pair of the corner pixels in a block has the min/max luma values;
    // if so, the ETC2 planar mode is enabled, and otherwise, the ETC1 mode is enabled
    else if( lumaRange <= ecmd_threshold[1] )
    {
        // check whether a pair of the corner pixels in a block has the min/max luma values;
        // if so, the ETC2 planar mode is enabled.
        if( ( luma.minIdx == 0 && luma.maxIdx == 15 ) ||
            ( luma.minIdx == 15 && luma.maxIdx == 0 ) ||
            ( luma.minIdx == 3 && luma.maxIdx == 12 ) ||
            ( luma.minIdx == 12 && luma.maxIdx == 3 ) )
        {
            return ModePlanar;
        }
    }
    // filters a high-contrast block for checking both ETC1 mode and the ETC2 T/H mode
    else if( lumaRange >= ecmd_threshold[2] )
    {
        return ModeTH;
    }
    return ModeUndecided;
}

static etcpak_force_inline uint64_t ProcessRGB_ETC2( const uint8_t* src, bool useHeuristics )
{
    uint64_t d = CheckSolid( src );
    if (d != 0) return d;

    uint8_t mode = ModeUndecided;
    Luma luma;
    if( useHeuristics )
    {
        CalculateLuma( src, luma );
        mode = SelectModeETC2( luma );
    }
    auto result = Planar( src, mode, useHeuristics );
    if( result.second == 0 ) return result.first;

    v4i a[8];
    unsigned int err[4] = {};
    PrepareAverages( a, src, err );
    size_t idx = GetLeastError( err, 4 );
    EncodeAverages( d, a, idx );

    uint64_t terr[2][8] = {};
    uint16_t tsel[16][8];
    auto id = g_id[idx];
    FindBestFit( terr, tsel, a, id, src );

    if( useHeuristics )
    {
        if( mode == ModeTH )
        {
            uint32_t compressed[4] = { 0, 0, 0, 0 };
            bool tMode = false;

            result.second = compressBlockTH( (uint8_t*)src, luma, compressed[0], compressed[1], tMode );
            if( tMode )
            {
                stuff59bits( compressed[0], compressed[1], compressed[2], compressed[3] );
            }
            else
            {
                stuff58bits( compressed[0], compressed[1], compressed[2], compressed[3] );
            }

            result.first = (uint32_t)_bswap( compressed[2] );
            result.first |= static_cast<uint64_t>( _bswap( compressed[3] ) ) << 32;
        }
        else
        {
            result.first = 0;
            result.second = MaxError;
        }
    }

    return EncodeSelectors( d, terr, tsel, id, result.first, result.second );
}

void CompressEtc2Rgb( const uint32_t* src, uint64_t* dst, uint32_t blocks, size_t width, bool useHeuristics )
{
    int w = 0;
    uint32_t buf[4*4];
    do
    {
        auto ptr = buf;
        for( int x=0; x<4; x++ )
        {
            *ptr++ = *src;
            src += width;
            *ptr++ = *src;
            src += width;
            *ptr++ = *src;
            src += width;
            *ptr++ = *src;
            src -= width * 3 - 1;
        }
        if( ++w == width/4 )
        {
            src += width * 3;
            w = 0;
        }
        *dst++ = ProcessRGB_ETC2( (uint8_t*)buf, useHeuristics );
    }
    while( --blocks );
}
