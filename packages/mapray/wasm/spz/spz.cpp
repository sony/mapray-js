#include <emscripten.h>
#include <cstddef>
#include <cstdint>
#include <new>
#include "load-spz.h"
#include "splat-utils.h"
#include "splat-extensions.h"
#include "chunked-unpack.h"


namespace {

struct Decoder {
    spz::PackedGaussians   packed;
    spz::CoordinateSystem  from;
};

}


extern "C" {

/** SPZ を読む。読めないときは nullptr */
EMSCRIPTEN_KEEPALIVE Decoder*
spz_load( const uint8_t* data, size_t size )
{
    auto* decoder = new ( std::nothrow ) Decoder{ spz::loadSpzPacked( data, size, spz::UnpackOptions{} ), {} };
    if ( decoder == nullptr ) return nullptr;

    // loadSpzPacked は読めないときに点の数を 0 にする (SPZ は点が 0 のファイルを許さない)
    if ( decoder->packed.numPoints <= 0 ) {
        delete decoder;
        return nullptr;
    }
    decoder->from = spz::getPackedCoordinateSystem( decoder->packed.extensions );
    return decoder;
}


EMSCRIPTEN_KEEPALIVE int32_t
spz_num_points( const Decoder* decoder )
{
    return decoder->packed.numPoints;
}


EMSCRIPTEN_KEEPALIVE int32_t
spz_sh_degree( const Decoder* decoder )
{
    return decoder->packed.shDegree;
}


EMSCRIPTEN_KEEPALIVE int32_t
spz_antialiased( const Decoder* decoder )
{
    return decoder->packed.antialiased ? 1 : 0;
}


/**
 * 属性 `attribute` の `first` から `count` 個の点を座標系 `to` で `out` に展開する
 *
 * `attribute` と `to` は spz::SplatAttribute と spz::CoordinateSystem の値。失敗したら 0
 */
EMSCRIPTEN_KEEPALIVE int32_t
spz_unpack( Decoder* decoder, int32_t attribute, int32_t first, int32_t count, int32_t to, float* out )
{
    return spz::unpackChunk( decoder->packed, static_cast<spz::SplatAttribute>( attribute ), first, count, out,
                             decoder->from, static_cast<spz::CoordinateSystem>( to ) ) ? 1 : 0;
}


/** 展開し終えた属性の圧縮データを捨て、残りの展開中のメモリーを抑える */
EMSCRIPTEN_KEEPALIVE void
spz_release_attribute( Decoder* decoder, int32_t attribute )
{
    spz::releasePacked( decoder->packed, static_cast<spz::SplatAttribute>( attribute ) );
}


EMSCRIPTEN_KEEPALIVE void
spz_release( Decoder* decoder )
{
    delete decoder;
}

}
